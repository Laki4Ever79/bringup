import { execFile } from "node:child_process"
import { fetchRefused, termsCleared } from "../tools/shop-terms.ts"
import { pace, robotsFor, robotsVerdict, USER_AGENT } from "../tools/robots.ts"
import { gatedFetch } from "../tools/gated-fetch.ts"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import type { Word } from "./locate.ts"
import type { LearnedDoc, SourceRef } from "./types.ts"

const run = promisify(execFile)

// Datasheets and drawings, fetched once and kept in a local cache (.cache/learn/, gitignored: they are the
// manufacturers' copyright). Pages are read with poppler (pdfinfo, pdftotext, pdftoppm).
export interface DocStore {
	fetch(url: string, kind: LearnedDoc["kind"]): Promise<LearnedDoc | { error: string }>
	path(doc: LearnedDoc): string
	renderPage(doc: LearnedDoc, page: number, dpi?: number): Promise<Buffer>
	// The page's text, or only the text inside a region (page fractions [x, y, w, h] from the top left). "" when the
	// page (or region) has no text layer: an image-only page.
	textIn(doc: LearnedDoc, page: number, region?: SourceRef["region"]): Promise<string>
	// The page's words with their boxes (page fractions from the top left), [] for an image-only page.
	words(doc: LearnedDoc, page: number): Promise<Word[]>
}

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")

const MAX_BYTES = 30 * 1024 * 1024
const TIMEOUT_MS = 30_000

// The read queue (lead-2, 8 Dec 2026): every maker host the store reads before anyone has read its terms, so "read all"
// stays true as new makers appear. One entry per host: when it was first read, and the datasheet that was.
export const RESERVED_HOST = /(^|\.)(invalid|test|example|localhost)$/i
export const PLAN_UNREAD_FILE = "unread-makers.json"
export const UNREAD_HOSTS_FILE = ".cache/learn/unread-hosts.json"
export type UnreadHost = { firstAt: string; url: string }
export const readUnread = (file: string): Record<string, UnreadHost> => {
	try {
		return JSON.parse(readFileSync(file, "utf8"))
	} catch {
		return {}
	}
}
export const unreadHosts = (root: string): Record<string, UnreadHost> => readUnread(join(root, UNREAD_HOSTS_FILE))
// Adds a host to a queue file once (its first read kept). Local only: on a customer's machine it is their data, never sent.
export function recordUnread(file: string, host: string, url: string): void {
	const queue = readUnread(file)
	if (host in queue) return
	queue[host] = { firstAt: new Date().toISOString(), url }
	mkdirSync(dirname(file), { recursive: true })
	writeFileSync(file, JSON.stringify(queue, null, "\t") + "\n")
}

// gentle: robots.txt obeyed and reads paced per host (tools/robots.ts); on by default on the real network, off only for an
// injected fetch (a test or the mock run), and always on for a host whose terms nobody has read.
export function createDocStore(root: string, fetchImpl: typeof fetch = fetch, opts: { gentle?: boolean; sleep?: (ms: number) => Promise<void>; clock?: () => number; onUnread?: (host: string, url: string) => void } = {}): DocStore {
	const dir = join(root, ".cache/learn")
	const indexFile = join(dir, "urls.json")
	const readIndex = (): Record<string, LearnedDoc> => {
		try {
			return JSON.parse(readFileSync(indexFile, "utf8"))
		} catch {
			return {}
		}
	}
	const writeIndex = (index: Record<string, LearnedDoc>) => {
		mkdirSync(dir, { recursive: true })
		const tmp = `${indexFile}.${process.pid}.tmp`
		writeFileSync(tmp, JSON.stringify(index, null, "\t"))
		renameSync(tmp, indexFile)
	}
	const path = (doc: LearnedDoc) => join(dir, `${doc.sha256}.pdf`)
	const sizes = new Map<string, { w: number; h: number }[]>()

	async function pageSizes(doc: LearnedDoc): Promise<{ w: number; h: number }[]> {
		const known = sizes.get(doc.sha256)
		if (known) return known
		const { stdout } = await run("pdfinfo", ["-f", "1", "-l", String(doc.pages), path(doc)])
		const out = [...stdout.matchAll(/^Page\s+(\d+) size:\s+([\d.]+) x ([\d.]+)/gm)].map((m) => ({ w: Number(m[2]), h: Number(m[3]) }))
		sizes.set(doc.sha256, out)
		return out
	}

	return {
		path,
		async fetch(url, kind) {
			// A site whose terms forbid automated use (or aren't read yet), or allow only a link, is never fetched
			// (tools/shop-terms.ts fetchRefused, BRI-147 G3; lead-6, 8 Dec 2026). The gate runs before the store: a copy
			// fetched before its host was held is not used either, and its entry leaves the index (lead-6's R1).
			const held = fetchRefused(url)
			if (held) {
				const index = readIndex()
				if (url in index) {
					delete index[url]
					writeIndex(index)
				}
				return { error: `${url}: not fetched: ${held}` }
			}
			const cached = readIndex()[url]
			if (cached && existsSync(path(cached))) return { ...cached, kind }
			// A maker host nobody has read the terms of is read the gentle way only, and joins the read queue (lead-2, 8 Dec
			// 2026, on the user's "Allow, then read all"); one read per datasheet is the store's own cache.
			// A reserved name (.invalid, .test, .example, localhost: RFC 6761) never resolves: a mock's, read without the robots
			// read, the pacing or the queue (lead-2, 8 Dec 2026: mocks don't get slower).
			const reserved = RESERVED_HOST.test(new URL(url).hostname)
			const unread = !reserved && !termsCleared(url)
			if (!reserved && (unread || (opts.gentle ?? fetchImpl === fetch))) {
				const v = robotsVerdict(await robotsFor(url, fetchImpl, Date.now(), TIMEOUT_MS), url)
				if (!v.allowed) return { error: `${url}: not fetched: ${v.why}` }
				await pace(url, fetchImpl, v.delayMs, opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), opts.clock ?? Date.now)
			}
			if (unread) {
				const host = new URL(url).hostname.replace(/^www\./, "")
				recordUnread(join(root, UNREAD_HOSTS_FILE), host, url)
				opts.onUnread?.(host, url)
			}
			let bytes: Buffer
			try {
				// Redirects followed by hand, each hop through the same gate (tools/gated-fetch.ts, lead-6's R2), as our own bot.
				const g = await gatedFetch(fetchImpl, url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) })
				if ("refused" in g) return { error: `${url}: not fetched: redirected to ${g.url}: ${g.refused}` }
				const res = g.res
				if (!res.ok) return { error: `${url}: HTTP ${res.status}` }
				const declared = Number(res.headers.get("content-length") ?? 0)
				if (declared > MAX_BYTES) return { error: `${url}: larger than ${MAX_BYTES / 1024 / 1024} MB` }
				bytes = Buffer.from(await res.arrayBuffer())
				if (bytes.length > MAX_BYTES) return { error: `${url}: larger than ${MAX_BYTES / 1024 / 1024} MB` }
				if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { error: `${url}: not a PDF (got ${res.headers.get("content-type") ?? "unknown type"})` }
			} catch (e) {
				return { error: `${url}: ${e instanceof Error ? e.message : e}` }
			}
			const sha256 = createHash("sha256").update(bytes).digest("hex")
			mkdirSync(dir, { recursive: true })
			const file = join(dir, `${sha256}.pdf`)
			if (!existsSync(file)) writeFileSync(file, bytes)
			let pages: number
			try {
				const { stdout } = await run("pdfinfo", [file])
				pages = Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1] ?? 0)
			} catch (e) {
				return { error: `${url}: unreadable PDF (${e instanceof Error ? e.message : e})` }
			}
			if (!pages) return { error: `${url}: a PDF with no pages` }
			const doc: LearnedDoc = { id: sha256.slice(0, 12), url, sha256, pages, fetchedAt: new Date().toISOString(), kind }
			const index = readIndex()
			index[url] = doc
			writeIndex(index)
			return doc
		},
		async renderPage(doc, page, dpi = 110) {
			const { stdout } = await run("pdftoppm", ["-png", "-r", String(dpi), "-f", String(page), "-l", String(page), "-singlefile", path(doc)], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })
			return stdout
		},
		async textIn(doc, page, region) {
			const args = ["-layout", "-f", String(page), "-l", String(page), "-r", "72"]
			if (region) {
				const size = (await pageSizes(doc))[page - 1] ?? { w: 612, h: 792 }
				const [x, y, w, h] = region
				// At 72 dpi pdftotext's crop box is in points.
				args.push("-x", String(Math.floor(x * size.w)), "-y", String(Math.floor(y * size.h)), "-W", String(Math.ceil(w * size.w)), "-H", String(Math.ceil(h * size.h)))
			}
			const { stdout } = await run("pdftotext", [...args, path(doc), "-"])
			return stdout.replace(/\f/g, "").trim()
		},
		async words(doc, page) {
			const { stdout } = await run("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), path(doc), "-"], { maxBuffer: 64 * 1024 * 1024 })
			const size = /<page width="([\d.]+)" height="([\d.]+)"/.exec(stdout)
			if (!size) return []
			const [w, h] = [Number(size[1]), Number(size[2])]
			return [...stdout.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => {
				const [x0, y0, x1, y1] = [1, 2, 3, 4].map((i) => Number(m[i]))
				return { text: unescape(m[5]), region: [x0 / w, y0 / h, (x1 - x0) / w, (y1 - y0) / h] as SourceRef["region"] }
			})
		},
	}
}

// For `npm run doctor`: are poppler's tools on PATH?
export async function popplerAvailable(): Promise<Record<"pdfinfo" | "pdftotext" | "pdftoppm", boolean>> {
	const has = async (cmd: string) =>
		run(cmd, ["-v"]).then(
			() => true,
			(e: { code?: string }) => e.code !== "ENOENT",
		)
	const [a, b, c] = await Promise.all([has("pdfinfo"), has("pdftotext"), has("pdftoppm")])
	return { pdfinfo: a, pdftotext: b, pdftoppm: c }
}
