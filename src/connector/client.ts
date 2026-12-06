// The connector (Task 3 of the Studio plan): streams a run folder to Oposum Studio and applies Studio's commands back
// into it. Plain HTTPS: POST /api/connector/runs/:runId/sync with the folder's changes, and a long-polled
// GET /api/connector/runs/:runId/commands?after=<id> for what Studio wants appended.
//
// A run never fails because Studio is unreachable: every request is caught, both loops back off (to 30 s) and resume
// from the folder itself. There is no in-memory queue to lose: what was last confirmed sent is the only state, so after
// an outage the next scan sends whatever changed meanwhile. Commands already applied are kept in <run>/.studio/applied.json
// so a restart never applies one twice.
//
// Public, in the engine: never imports src/dashboard or cloud/. Never logs the token.
import { STUDIO } from "../brand/names.js"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, sep } from "node:path"
import { machineIds, stripMachine } from "../machine-details.ts"
import { applyCommands } from "./apply.ts"
import { printable } from "./safe-text.ts"
import { PUBLIC_NOTICE } from "./login.ts"
export { PUBLIC_NOTICE }
import { diffFile, fileState, syncable, type Command, type FileChange, type FileState } from "./protocol.ts"
import { envPath } from "../env/paths.ts"

export const MAX_BACKOFF_MS = 30_000
// One sync request carries at most this much file data; the rest goes on the next tick.
export const MAX_BATCH_BYTES = 8 * 1024 * 1024
// The final sync at a run's end sends up to this many batches (8 MB each): 512 MB, more than any run folder.
export const FINAL_BATCHES = 64
// A long poll is held by the server up to about 25 s; the client gives up a little later and asks again.
export const POLL_TIMEOUT_MS = 35_000

export interface ConnectorOpts {
	url: string
	token: string
	intervalMs?: number
	fetch?: typeof fetch
	log?: (m: string) => void
}

// Said once per machine, on the first sync of an account on Free (the sync's answer names the plan): its designs are
// public. Written to the terminal and to <run>/.studio/notice.txt, where the MCP's design_status reads it.
const noticeMarker = () => join(envPath("BRINGUP_HOME") ?? join(homedir(), ".bringup"), "public-notice-seen")

// The plan the last sync answer named on this machine, per Studio address (no token, no account): when it goes from a
// paid plan to Free (a pass that ran out, a cancelled plan, a payment's grace over), new designs from here turn public
// with no other warning, so the connector says so once per change (lead-6's N1, 4 Dec 2026). Only Studio's own plan
// names count (any other answer is ignored, never stored), and the file keeps at most PLAN_SEEN_MAX addresses.
const planSeenPath = () => join(envPath("BRINGUP_HOME") ?? join(homedir(), ".bringup"), "studio-plan-seen.json")
const PLANS = new Set(["free", "maker", "team"])
const PLAN_SEEN_MAX = 20
export const lapseNotice = (base: string) => `Your ${STUDIO} paid plan has ended. On Free, new designs are public: until you answer on your account page (${printable(base, 120)}/account), new designs from this machine wait there, private. The designs you kept private stay private. To keep new ones private, renew at ${printable(base, 120)}/pricing`
// Records the plan seen for this Studio address and says whether it just went from paid to Free.
export function planLapsed(base: string, plan: string): boolean {
	if (!PLANS.has(plan)) return false
	let seen: Record<string, string> = {}
	try {
		const read = JSON.parse(readFileSync(planSeenPath(), "utf8")) as unknown
		if (read && typeof read === "object" && !Array.isArray(read)) for (const [k, v] of Object.entries(read)) if (typeof v === "string" && PLANS.has(v)) seen[k] = v
	} catch {}
	const before = Object.hasOwn(seen, base) ? seen[base] : null
	if (before === plan) return false
	// The address just seen goes last; the oldest go first past the cap.
	delete seen[base]
	seen[base] = plan
	const keys = Object.keys(seen)
	if (keys.length > PLAN_SEEN_MAX) seen = Object.fromEntries(keys.slice(-PLAN_SEEN_MAX).map((k) => [k, seen[k]]))
	try {
		mkdirSync(join(planSeenPath(), ".."), { recursive: true, mode: 0o700 })
		writeFileSync(planSeenPath(), JSON.stringify(seen), { mode: 0o600 })
	} catch {
		// no home to write to: nothing to compare with next time either, so nothing is said twice
		return false
	}
	return before !== null && before !== "free" && plan === "free"
}

// size and sha256 are of what was sent (the file without the machine's details); rawSize is the file's own size on disk.
type Sent = FileState & { mtimeMs: number; rawSize: number }

// Every file of the run worth sending, path relative with "/" separators. Skipped folders aren't walked at all.
function walk(root: string): { path: string; full: string; size: number; mtimeMs: number }[] {
	const out: { path: string; full: string; size: number; mtimeMs: number }[] = []
	const visit = (dir: string) => {
		let entries: import("node:fs").Dirent[]
		try {
			entries = readdirSync(dir, { withFileTypes: true })
		} catch {
			return
		}
		for (const e of entries) {
			const full = join(dir, e.name)
			const path = relative(root, full).split(sep).join("/")
			if (e.isDirectory()) {
				if (syncable(`${path}/x`, 0)) visit(full)
			} else if (e.isFile()) {
				try {
					const st = statSync(full)
					if (syncable(path, st.size)) out.push({ path, full, size: st.size, mtimeMs: st.mtimeMs })
				} catch {
					// gone between the listing and the stat: the next scan sees it as deleted
				}
			}
		}
	}
	visit(root)
	return out
}

const APPLIED = join(".studio", "applied.json")
function readApplied(runDir: string): { ids: string[]; last: string | null } {
	try {
		return JSON.parse(readFileSync(join(runDir, APPLIED), "utf8"))
	} catch {
		return { ids: [], last: null }
	}
}
function writeApplied(runDir: string, a: { ids: string[]; last: string | null }): void {
	mkdirSync(join(runDir, ".studio"), { recursive: true })
	writeFileSync(join(runDir, APPLIED), JSON.stringify(a))
}

export function startConnector(runDir: string, runId: string, opts: ConnectorOpts): { stop(): Promise<void>; synced(): Promise<void> } {
	const f = opts.fetch ?? fetch
	const base = opts.url.replace(/\/+$/, "")
	const headers = { authorization: `Bearer ${opts.token}`, "content-type": "application/json" }
	const interval = opts.intervalMs ?? 1000
	const log = opts.log ?? (() => {})
	const sent = new Map<string, Sent>()
	// The machine's home folder, user and host names and the run's own path never leave it (S16, src/machine-details.ts):
	// every text file is stripped of them before it is diffed and sent.
	const ids = machineIds(runDir)
	let stopped = false
	const cancel = new AbortController()
	let warned = false
	const unreachable = (what: string, e: unknown) => {
		// Once per outage, and never the token: only the URL and the error's message.
		// The error's text can come from Studio's answer: printable only, short.
		if (!warned) log(`${STUDIO} unreachable (${what}: ${printable(e instanceof Error ? e.message : String(e), 300)}); the run goes on, retrying`)
		warned = true
	}
	const backoff = (n: number) => Math.min(MAX_BACKOFF_MS, interval * 2 ** Math.min(n, 10))
	const sleep = (ms: number) => new Promise<void>((r) => {
		const t = setTimeout(r, ms)
		wake.push(() => (clearTimeout(t), r()))
	})
	const wake: (() => void)[] = []

	let shown = false
	const noticeOnce = () => {
		const marker = noticeMarker()
		if (shown || existsSync(marker)) return
		shown = true
		try {
			mkdirSync(join(marker, ".."), { recursive: true })
			writeFileSync(marker, new Date().toISOString())
			mkdirSync(join(runDir, ".studio"), { recursive: true })
			writeFileSync(join(runDir, ".studio", "notice.txt"), PUBLIC_NOTICE)
		} catch {
			// no home to write to: say it this time, and again next time
		}
		log(PUBLIC_NOTICE)
	}

	// One scan and send. Resolves true when the folder's changes all went up (or there were none).
	const syncOnce = async (): Promise<boolean> => {
		const files = walk(runDir)
		const now = new Set(files.map((x) => x.path))
		const changes: FileChange[] = []
		const after = new Map<string, Sent | null>()
		let bytes = 0
		for (const x of files) {
			const prev = sent.get(x.path)
			if (prev && prev.rawSize === x.size && prev.mtimeMs === x.mtimeMs) continue
			let content: Buffer
			try {
				content = stripMachine(readFileSync(x.full), ids, x.path)
			} catch {
				continue
			}
			const st = fileState(content)
			if (prev && prev.sha256 === st.sha256 && prev.size === st.size) {
				sent.set(x.path, { ...prev, mtimeMs: x.mtimeMs, rawSize: x.size })
				continue
			}
			const c = diffFile(prev, content, x.path)
			const size = c.kind === "delete" ? 0 : c.data.length
			if (changes.length && bytes + size > MAX_BATCH_BYTES) break
			bytes += size
			changes.push(c)
			after.set(x.path, { ...st, mtimeMs: x.mtimeMs, rawSize: x.size })
		}
		for (const p of sent.keys()) if (!now.has(p)) (changes.push({ path: p, kind: "delete" }), after.set(p, null))
		if (!changes.length) return true
		const res = await f(`${base}/api/connector/runs/${encodeURIComponent(runId)}/sync`, { method: "POST", headers, body: JSON.stringify({ changes }), signal: AbortSignal.timeout(60_000) })
		if (!res.ok) throw new Error(`sync answered HTTP ${res.status}`)
		const answer = (await res.json().catch(() => null)) as { plan?: unknown } | null
		if (answer?.plan === "free") noticeOnce()
		if (typeof answer?.plan === "string" && planLapsed(base, answer.plan)) {
			const text = lapseNotice(base)
			try {
				mkdirSync(join(runDir, ".studio"), { recursive: true })
				writeFileSync(join(runDir, ".studio", "notice.txt"), text)
			} catch {}
			log(text)
		}
		for (const [p, s] of after) (s ? sent.set(p, s) : sent.delete(p))
		return after.size === changes.length && files.every((x) => sent.get(x.path)?.mtimeMs === x.mtimeMs)
	}

	let syncing: Promise<void> = Promise.resolve()
	const syncLoop = async () => {
		let fails = 0
		while (!stopped) {
			const p = syncOnce()
			syncing = p.then(() => undefined, () => undefined)
			try {
				await p
				fails = 0
				warned = false
				await sleep(interval)
			} catch (e) {
				unreachable("sync", e)
				await sleep(backoff(++fails))
			}
		}
	}

	const applied = readApplied(runDir)
	const seen = new Set(applied.ids)
	const commandLoop = async () => {
		let fails = 0
		while (!stopped) {
			try {
				const q = applied.last ? `?after=${encodeURIComponent(applied.last)}` : ""
				const res = await f(`${base}/api/connector/runs/${encodeURIComponent(runId)}/commands${q}`, { headers, signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]) })
				if (!res.ok) throw new Error(`commands answered HTTP ${res.status}`)
				const { commands } = (await res.json()) as { commands: Command[] }
				if (commands?.length) {
					applyCommands(runDir, commands, seen)
					applied.ids = [...seen].slice(-1000)
					applied.last = commands[commands.length - 1].id
					writeApplied(runDir, applied)
				} else await sleep(interval)
				fails = 0
			} catch (e) {
				if (stopped) break
				unreachable("commands", e)
				await sleep(backoff(++fails))
			}
		}
	}

	if (!existsSync(runDir)) mkdirSync(runDir, { recursive: true })
	const loops = [syncLoop(), commandLoop()]
	return {
		// The current scan done (tests and the run's end use it).
		synced: () => syncing,
		// Stops both loops, then one last best-effort sync so Studio has the run's final state. Never throws.
		async stop() {
			stopped = true
			cancel.abort()
			for (const w of wake.splice(0)) w()
			await Promise.allSettled(loops)
			// Batch after batch (one is at most MAX_BATCH_BYTES, and a run often ends with more unsent than that: the
			// board, the simulated drives) until nothing is left, at most FINAL_BATCHES.
			for (let i = 0; i < FINAL_BATCHES; i++) {
				const done = await syncOnce().catch((e) => (unreachable("final sync", e), true))
				if (done) break
			}
		},
	}
}

// What a run starts (src/main.ts): the connector when a token exists and --offline isn't given, else nothing at all
// (no request is made without a token).
export function studioConnector(runDir: string, runId: string, opts: { offline: boolean; token: { url: string; token: string; account?: string } | null; intervalMs?: number; log?: (m: string) => void }): ReturnType<typeof startConnector> | null {
	if (opts.offline || !opts.token) return null
	return startConnector(runDir, runId, { url: opts.token.url, token: opts.token.token, ...(opts.intervalMs ? { intervalMs: opts.intervalMs } : {}), ...(opts.log ? { log: opts.log } : {}) })
}
