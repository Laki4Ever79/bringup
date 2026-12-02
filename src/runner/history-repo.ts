import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, unlinkSync } from "node:fs"
import { blockingCount, warningCount } from "../contract/violations.js"
import { basename, dirname, join, sep } from "node:path"
import { createHuman, type Human } from "@mozaik-ai/core"
import { PRODUCT } from "../brand/names.js"
import { makeEvent } from "../events.ts"
import { emit } from "../runtime.ts"
import { findSecrets } from "../security/scrub.ts"
import { commitPaths, ensureRepo, git as gitCmd, gitTimedOut, hasGit as gitOnMachine } from "./git.ts"
import { rippleMessage } from "./linked.ts"
import { changeRipples, type TraceEvent } from "./ripple.ts"

// The run's own history: <out>/history, a local git repo with one commit per settled revision. It holds a curated tree,
// the design's sources and specs, never builds, renders or STEP files, so a diff between two revisions reads as what
// changed in the design. No git on the machine: the run goes on without history.

export const HISTORY_DIR = "history"
export const MAX_HISTORY_FILE = 2 * 1024 * 1024
// Every git command the history runs has this ceiling; past it the commit is skipped as "failed: git timed out".
export const HISTORY_GIT_TIMEOUT_MS = 30_000

const TOP_FILES = ["contract.json", "brief.md", "parts.md", "report.md", "fab/bom.csv", "fab/cpl.csv"]
const SOURCE_NAME = [/\.circuit\.tsx$/, /\.kicad_sch$/, /\.kicad_pcb$/, /^spec\.json$/, /\.py$/, /^platformio\.ini$/]
// Domains whose plain .json files are their spec (the simulations' courses and setups).
const JSON_DOMAINS = new Set(["armsim", "cncsim", "drive"])
const GENERATED = /\.(step|stl|png|jpg|gif|webm|elf|bin)$/i
const SKIP_DIRS = new Set([".pio", "node_modules", ".git"])
const SIM_KINDS = ["drive", "armsim", "cncsim"]

// link: a symlink, file or folder alike, is never followed: it could pull in files from outside the run folder.
export type SkipWhy = "secret" | "too big" | "generated" | "link"
export interface HistoryTree {
	// Paths relative to the run folder (board/rev-4/board.kicad_pcb).
	files: string[]
	skipped: { path: string; why: SkipWhy }[]
}

// What a path is, never following a link: "file", "dir", "link", or null when it isn't there.
function kind(p: string): "file" | "dir" | "link" | null {
	try {
		const s = lstatSync(p)
		return s.isSymbolicLink() ? "link" : s.isFile() ? "file" : s.isDirectory() ? "dir" : null
	} catch {
		return null
	}
}

// The first symlink on the way from root to rel (a top file inside a linked fab/ folder), or null.
function linkOnPath(root: string, rel: string): string | null {
	const parts = rel.split("/")
	for (let i = 1; i <= parts.length; i++) if (kind(join(root, ...parts.slice(0, i))) === "link") return parts.slice(0, i).join("/")
	return null
}

// Second guard: the file's real path stays inside the run folder.
function inside(root: string, rel: string): boolean {
	try {
		const base = realpathSync(root)
		return realpathSync(join(root, rel)).startsWith(base + sep)
	} catch {
		return false
	}
}

// Files under root/rel; links are listed apart and never followed.
function walk(root: string, rel: string, out: string[], links: string[]): void {
	let entries
	try {
		entries = readdirSync(join(root, rel), { withFileTypes: true })
	} catch {
		return
	}
	for (const e of entries) {
		const r = rel ? `${rel}/${e.name}` : e.name
		if (e.isSymbolicLink()) links.push(r)
		else if (e.isDirectory()) {
			if (!SKIP_DIRS.has(e.name)) walk(root, r, out, links)
		} else if (e.isFile()) out.push(r)
	}
}

// The newest real rev-N folder with N <= revision (or null), and the linked rev folders passed over.
function newestRev(domainDir: string, revision: number): { rev: string | null; links: string[] } {
	let best = -1
	const links: string[] = []
	for (const name of readdirSync(domainDir)) {
		const m = /^rev-(\d+)$/.exec(name)
		if (!m || Number(m[1]) > revision) continue
		const k = kind(join(domainDir, name))
		if (k === "link") links.push(name)
		else if (k === "dir" && Number(m[1]) > best) best = Number(m[1])
	}
	return { rev: best < 0 ? null : `rev-${best}`, links }
}

const isSource = (domain: string, inRev: string) => {
	const name = basename(inRev)
	return SOURCE_NAME.some((re) => re.test(name)) || inRev.startsWith("src/") || (JSON_DOMAINS.has(domain) && name.endsWith(".json"))
}

export function historyTree(outDir: string, revision: number): HistoryTree {
	const skipped: HistoryTree["skipped"] = []
	const candidates: string[] = []
	const consider = (path: string) => {
		if (basename(path).startsWith(".env")) return skipped.push({ path, why: "secret" })
		const link = linkOnPath(outDir, path)
		if (link || !inside(outDir, path)) return skipped.push({ path: link ?? path, why: "link" })
		if (lstatSync(join(outDir, path)).size > MAX_HISTORY_FILE) return skipped.push({ path, why: "too big" })
		candidates.push(path)
	}
	for (const f of TOP_FILES) if (kind(join(outDir, f)) !== null || linkOnPath(outDir, f)) consider(f)
	let domains: string[] = []
	try {
		domains = readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== HISTORY_DIR && !SKIP_DIRS.has(e.name)).map((e) => e.name)
	} catch {
		domains = []
	}
	for (const domain of domains.sort()) {
		const { rev, links: revLinks } = newestRev(join(outDir, domain), revision)
		for (const l of revLinks) skipped.push({ path: `${domain}/${l}`, why: "link" })
		if (!rev) continue
		const inRev: string[] = []
		const links: string[] = []
		walk(join(outDir, domain, rev), "", inRev, links)
		for (const l of links.sort()) skipped.push({ path: `${domain}/${rev}/${l}`, why: "link" })
		for (const f of inRev.sort()) {
			const path = `${domain}/${rev}/${f}`
			if (basename(f).startsWith(".env")) skipped.push({ path, why: "secret" })
			else if (GENERATED.test(f)) skipped.push({ path, why: "generated" })
			else if (isSource(domain, f)) consider(path)
		}
	}
	const secret = new Set(findSecrets(outDir, candidates, { firstPerFile: true }).map((h) => h.file ?? h.path))
	for (const p of candidates) if (secret.has(p)) skipped.push({ path: p, why: "secret" })
	return { files: candidates.filter((p) => !secret.has(p)), skipped }
}

// Where a tree file lives in the history repo: the rev-N folder dropped, so each file keeps one path across revisions.
export const historyPath = (path: string) => path.replace(/^([^/]+)\/rev-\d+\//, "$1/")

// The checks the revision settled with: violations, the board's DRC errors and the simulations' verdict.
function checksTrailer(events: TraceEvent[]): string {
	const checked = events.findLast((e) => e.type === "consistency.checked")
	// Only what holds the design; a team library's warnings are counted apart (contract/violations.js).
	const violations = checked ? String(blockingCount(checked.payload.violations)) : "none"
	const warnings = checked ? String(warningCount(checked.payload.violations)) : "none"
	const board = events.findLast((e) => e.type === "artifact.ready" && e.payload.kind === "board" && e.payload.drc)
	const drc = board ? String(board.payload.drc.errors) : "none"
	const results = SIM_KINDS.map((kind) => {
		const last = events.findLast((e) => (e.type === "artifact.ready" || e.type === "artifact.failed") && e.payload.kind === kind)
		if (!last) return null
		return last.type === "artifact.failed" ? "fail" : last.payload[kind]?.result
	})
	const sim = results.includes("fail") ? "fail" : results.includes("pass") ? "pass" : "none"
	return `Bringup-Checks: violations=${violations}; warnings=${warnings}; drc=${drc}; sim=${sim}`
}

// final: the run's last commit, after its report and fab files were written (same revision, same trailers).
export function historyMessage(events: TraceEvent[], revision: number, opts: { final?: boolean } = {}): string {
	const request = events.findLast((e) => e.type === "change.requested")
	const last = changeRipples(events).at(-1)
	const subject = `${PRODUCT} rev ${revision}: ${opts.final ? "final files" : request ? (last?.text ?? request.payload.text) : "the design from the brief"}`
	// rippleMessage's body: everything between its subject and its trailers.
	const ripple = rippleMessage(events, revision).split("\n")
	const end = ripple.findIndex((l, i) => i > 0 && l.startsWith("Bringup-"))
	const body = ripple.slice(2, end < 0 ? undefined : end)
	while (body.length && body.at(-1) === "") body.pop()
	const fields = request
		? (last?.fieldsChanged ?? [])
		: [...new Set(events.filter((e) => e.type === "contract.changed").map((e) => String(e.payload.field)))]
	const source = !request ? "brief" : request.payload.source?.kind === "file" ? "file" : "typed"
	const trailers = [
		`Bringup-Revision: ${revision}`,
		...(request ? [`Bringup-Request: ${request.payload.id}`] : []),
		`Bringup-Source: ${source}`,
		`Bringup-Fields: ${fields.join(", ") || "none"}`,
		checksTrailer(events),
	]
	return [subject, "", ...body, "", ...trailers].join("\n")
}

// A lock older than this is left over from a killed run (SIGKILL, a crash): the history's commits run one at a time and
// take well under a second each, so no live commit holds one that long.
export const STALE_LOCK_MS = 60_000

// history/.git/index.lock left by a killed commit blocks every later one ("Unable to create … index.lock: File exists").
// The history repo is Bringup's own, so a stale one is removed: only that path, only a plain file, only inside a real
// .git folder, never through a link.
function clearStaleLock(repo: string, now = Date.now()): void {
	if (kind(join(repo, ".git")) !== "dir") return
	const lock = join(repo, ".git", "index.lock")
	try {
		const st = lstatSync(lock)
		if (st.isFile() && !st.isSymbolicLink() && now - st.mtimeMs > STALE_LOCK_MS) unlinkSync(lock)
	} catch {
		// no lock, or it went away meanwhile
	}
}

// Why a step failed, in git's own words, from its stderr: the last "fatal:"/"error:" line (git follows a stale index.lock's
// fatal line with hint lines such as "remove the file manually to continue."), else the last non-empty line, else the
// error's first line; ~200 chars.
export function failureReason(e: unknown): string {
	const stderr = (e as { stderr?: unknown } | null)?.stderr
	const text = stderr == null ? "" : Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr)
	const lines = text.split("\n").map((l) => l.trim()).filter(Boolean)
	const line = lines.findLast((l) => /^(fatal|error):/i.test(l)) ?? lines.at(-1)
	return (line ?? (e instanceof Error ? e.message : String(e)).split("\n")[0]).slice(0, 200)
}

// Never throws: no git gives "no git", a clean tree "nothing changed", and any other error (disk, permissions, git
// refusing) "failed: <why>", so a run never fails over its history.
export function commitHistory(
	outDir: string,
	revision: number,
	events: TraceEvent[],
	deps: { hasGit?: () => boolean; final?: boolean; gitTimeoutMs?: number } = {},
): { sha: string } | { skipped: "no git" | "nothing changed" | `failed: ${string}` } {
	const opts = { timeoutMs: deps.gitTimeoutMs ?? HISTORY_GIT_TIMEOUT_MS }
	const git = (dir: string, args: string[]) => gitCmd(dir, args, undefined, opts)
	try {
		if (!(deps.hasGit ?? gitOnMachine)()) return { skipped: "no git" }
		const repo = join(outDir, HISTORY_DIR)
		if (kind(repo) === "link") return { skipped: "failed: the history folder is a link" }
		mkdirSync(repo, { recursive: true })
		ensureRepo(repo, opts)
		clearStaleLock(repo)
		const tree = historyTree(outDir, revision)
		const want = new Map(tree.files.map((f) => [historyPath(f), f]))
		for (const [dest, src] of want) {
			// Checked again right before the copy: still a plain file inside the run folder.
			if (kind(join(outDir, src)) !== "file" || linkOnPath(outDir, src) || !inside(outDir, src)) {
				want.delete(dest)
				continue
			}
			mkdirSync(dirname(join(repo, dest)), { recursive: true })
			copyFileSync(join(outDir, src), join(repo, dest))
		}
		// Files the design no longer has leave the history's next commit too.
		const tracked = git(repo, ["ls-files", "-z"]).split("\0").filter(Boolean)
		const gone = tracked.filter((p) => !want.has(p))
		for (const p of gone) rmSync(join(repo, p), { force: true })
		const paths = [...want.keys(), ...gone]
		if (paths.length === 0) return { skipped: "nothing changed" }
		if (git(repo, ["status", "--porcelain", "--", ...paths]).trim() === "") return { skipped: "nothing changed" }
		return { sha: commitPaths(repo, paths, historyMessage(events, revision, { final: deps.final }), PRODUCT, opts) }
	} catch (e) {
		if (gitTimedOut(e)) return { skipped: "failed: git timed out" }
		return { skipped: `failed: ${failureReason(e)}` }
	}
}

// A plain-code participant that joins every run beside the ripple recorder: it records the events it sees and, on each
// design.settled that settled, commits that revision into <outDir>/history. No git: one history.skipped for the run,
// and the run goes on; a failed commit is reported each time it happens; "nothing changed" is not worth a trace line.
// finalCommit(): at the end of the run, after report.md and fab/ are written, the last settled revision once more
// ("<product> rev N: final files"); a no-op when the settle's commit already had everything.
export type HistoryRecorder = Human & { finalCommit: () => Promise<void> }

// deps.emit: the runtime's emit, replaced in tests. Nothing here may throw out of the recorder: a throw while committing or
// emitting becomes one history.skipped "failed: …", and a throw emitting that is only logged.
export function createHistoryRecorder(outDir: string, deps: { hasGit?: () => boolean; gitTimeoutMs?: number; emit?: typeof emit } = {}): HistoryRecorder {
	const send = deps.emit ?? emit
	const seen: TraceEvent[] = []
	let noGitSaid = false
	let lastSettled: number | null = null
	let pending: Promise<void> = Promise.resolve()
	const self = { id: "" }
	const commitOrThrow = (revision: number, events: TraceEvent[], final: boolean) => {
		const r = commitHistory(outDir, revision, events, { hasGit: deps.hasGit, gitTimeoutMs: deps.gitTimeoutMs, final })
		if ("sha" in r) return send(makeEvent("history.committed", self.id, { revision, sha: r.sha }), self.id)
		if (r.skipped === "nothing changed") return
		if (r.skipped === "no git") {
			if (noGitSaid) return
			noGitSaid = true
		}
		send(makeEvent("history.skipped", self.id, { revision, why: r.skipped }), self.id)
	}
	const commit = (revision: number, events: TraceEvent[], final: boolean) => {
		try {
			commitOrThrow(revision, events, final)
		} catch (e) {
			const why = `failed: ${failureReason(e)}`
			try {
				send(makeEvent("history.skipped", self.id, { revision, why }), self.id)
			} catch (again) {
				console.warn(`bringup: the run's history skipped rev ${revision} (${why}), and couldn't say so: ${again instanceof Error ? again.message : again}`)
			}
		}
	}
	const participant = createHuman({
		name: "history",
		capabilities: [],
		handlers: [
			{
				specification: { isSatisfiedBy: () => true } as never,
				processor: {
					apply: ({ event }) => {
						seen.push({ at: event.occurredAt.toISOString(), type: event.type, producerId: event.producerId, payload: event.payload })
						if (event.type !== "design.settled") return
						const { revision, settled } = event.payload as { revision: number; settled: boolean }
						if (settled !== true) return
						lastSettled = revision
						// After the settle's own synchronous work: run.ts's onSettled writes contract.json and report.md right
						// after design.settled on a run that stays up, and the commit should carry them.
						const events = [...seen]
						pending = pending.then(
							() =>
								new Promise<void>((done) =>
									setImmediate(() => {
										try {
											commit(revision, events, false)
										} finally {
											done()
										}
									}),
								),
						)
					},
				},
			},
		],
	})
	self.id = participant.getId()
	const finalCommit = async () => {
		try {
			await pending
			if (lastSettled !== null) commit(lastSettled, [...seen], true)
		} catch (e) {
			console.warn(`bringup: the run's final history commit didn't run: ${e instanceof Error ? e.message : e}`)
		}
	}
	return Object.assign(participant, { finalCommit })
}
