import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { gatedFetch, readRefused } from "./gated-fetch.ts"
import { pace, robotsFor, robotsVerdict, USER_AGENT } from "./robots.ts"
import { hostRefused, noteRefused, refusalOf } from "./refused-hosts.ts"

// Every live read of a shop's page goes through here (lead-2, 8 Dec 2026, after lookupLcsc was found reading LCSC as
// "Mozilla/5.0" with no robots check from users' machines since 077f196d): the terms gate first (gated-fetch.ts
// readRefused: forbidden, link-only or unread shops are never requested), then the shop's robots.txt (an answer that
// isn't a robots file means no automated reads), then a human pace per host (robots.ts pace: Crawl-delay or 3 s), then
// one request under our bot's own name (robots.ts USER_AGENT), its redirects followed by hand inside the same site.
// test/gentle-reads.test.ts fails on a fetch in src/ to a shop host that doesn't come through here or offers.ts.
// gentle: false (robots and pace skipped) only for a test that injects its own fetch, and says so by name: with the real
// fetch it is ignored (lead-6's G1, 8 Dec 2026), so no caller or passed-through option can turn robots off on the network.
export type GentleGot = { res: Response; url: string } | { refused: string; url: string }
export interface GentleOpts {
	fetch?: typeof fetch
	timeoutMs?: number
	gentle?: boolean
	now?: () => number
	sleep?: (ms: number) => Promise<void>
	clock?: () => number
	accept?: string
}
const TIMEOUT_MS = 15_000

// One search per shop per part (lead-2, 9 Dec 2026, BRI-176: lead-3 made 6 Opencircuit requests for two parts in two
// minutes: 2 guessed URLs that 404'd, 2 searches, 2 product pages). The way to a product page: its URL from the shop's
// sitemap, or ONE search, then one read of that page; never a guessed URL. Here: a search page (a /search path or a
// q, s, search, query or keyword parameter) is requested once per shop and set of words in a run (per fetch function,
// like refused-hosts.ts), so a repeat of the same search is refused before it is requested.
const SEARCH_KEYS = ["q", "s", "search", "query", "keyword", "keywords", "k"]
export function searchKey(url: string): string | null {
	let u: URL
	try {
		u = new URL(url)
	} catch {
		return null
	}
	const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(" ")
	const param = SEARCH_KEYS.map((k) => u.searchParams.get(k)).find((v) => v !== null && v.trim() !== "")
	const inPath = /\/(?:catalog)?search(?:\/(.*))?$/i.exec(u.pathname)
	if (param === undefined && !inPath) return null
	const terms = words(param ?? decodeURIComponent(inPath?.[1] ?? ""))
	return `${u.hostname.replace(/^www\./, "")} ${terms}`
}
const searched = new WeakMap<object, Set<string>>()

export async function gentleGet(url: string, opts: GentleOpts = {}): Promise<GentleGot> {
	const f = opts.fetch ?? fetch
	const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS
	const refused = readRefused(url)
	if (refused) return { refused, url }
	const earlier = hostRefused(f, url, (opts.now ?? Date.now)())
	if (earlier) return { refused: earlier, url }
	const sk = searchKey(url)
	if (sk) {
		const seen = searched.get(f) ?? new Set<string>()
		searched.set(f, seen)
		if (seen.has(sk)) return { refused: `already searched ${sk.split(" ")[0]} for "${sk.split(" ").slice(1).join(" ")}" in this run: read the product page the search found`, url }
		seen.add(sk)
	}
	const injected = opts.fetch !== undefined && opts.fetch !== globalThis.fetch
	if (opts.gentle !== false || !injected) {
		const v = robotsVerdict(await robotsFor(url, f, (opts.now ?? Date.now)(), timeoutMs), url)
		if (!v.allowed) return { refused: v.why, url }
		await pace(url, f, v.delayMs, opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), opts.clock ?? Date.now)
	}
	const got = await gatedFetch(f, url, { headers: { "User-Agent": USER_AGENT, Accept: opts.accept ?? "text/html" }, signal: AbortSignal.timeout(timeoutMs) }, { sameSite: true, allowListed: true })
	if ("refused" in got) return got
	// A refusal of the page itself (401, 403, 429 or a bot check in its place): remembered, so the shop isn't asked again
	// this run (refused-hosts.ts).
	const html = /html/i.test(got.res.headers.get("content-type") ?? "") ? await got.res.clone().text() : null
	const why = refusalOf(got.res.status, html)
	if (why) {
		noteRefused(f, url, why, (opts.now ?? Date.now)())
		return { refused: `refused by the shop (${why}); not asked again in this run`, url }
	}
	return got
}

// A result read once is kept on disk for a day, so repeated runs read each page at most once a day (the offer check's
// rule, offers.ts DISK_DAY_MS): on the real network by default, never for an injected fetch (a test passes its own dir).
export const DAY_MS = 24 * 3600_000
export const defaultCacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "bringup")
// valid: an entry that fails it (an old shape, a hand-damaged file) is a miss, never a value (lead-6, 8 Dec 2026).
export function dayCache<T>(dir: string | null, file: string, valid: (v: unknown) => v is T) {
	const path = dir ? join(dir, file) : null
	const read = (): Record<string, { at: number; value: T }> => {
		try {
			return path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, { at: number; value: T }>) : {}
		} catch {
			return {}
		}
	}
	// The value with the time it was kept (ms), so a reader can say how old a cached answer is.
	const entry = (key: string, now: number): { at: number; value: T } | null => {
		const hit = read()[key]
		return hit && typeof hit.at === "number" && now - hit.at < DAY_MS && now >= hit.at && valid(hit.value) ? { at: hit.at, value: hit.value } : null
	}
	return {
		get: (key: string, now: number): T | null => entry(key, now)?.value ?? null,
		entry,
		put(key: string, value: T, now: number): void {
			if (!path || !dir) return
			try {
				const all = read()
				for (const [k, e] of Object.entries(all)) if (!e || typeof e.at !== "number" || now - e.at >= DAY_MS) delete all[k]
				all[key] = { at: now, value }
				mkdirSync(dir, { recursive: true })
				writeFileSync(path, JSON.stringify(all))
			} catch {
				// A cache that can't be written only means the page is read again next run.
			}
		},
	}
}
