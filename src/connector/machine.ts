// The machine listener (docs/superpowers/specs/2026-11-28-studio-agentic-editing-design.md, part 1): Studio's commands
// for this machine, not for one live run: continue an ended design, start a new one, or plan a real-model run first. Each
// run it starts is an ordinary local run (as start_design and continue_design start them), streamed by the per-run
// connector under its own id, with parent.json naming the run it came from. Every command gets exactly one reply
// (planned, started or refused; ended later for a run it started), never silence.
//
// Safety: commands only for this token's account; a runId names a folder directly in the runs folder (no path, no
// shell); text and brief go to the run as data; mock unless the command says otherwise, and a real run only on a plan
// this machine made for exactly that subject.
//
// Public, in the engine: never imports src/dashboard or cloud/.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { continueSeed } from "../runner/continue.ts"
import { recordRunPlan } from "../runner/plan-actual.ts"
import type { RunProcessArgs } from "../runner/spawn-run.ts"
import { approveRunPlan, makeRunPlan, planText, readRunPlan, subjectHash } from "../system/plan-gate.ts"
import { providerProblem } from "../inference/providers.ts"

// Where this machine's runs go, as the MCP server keeps them: a git checkout's out/, an npm install's ~/.bringup/runs;
// BRINGUP_OUT overrides both.
export function runsRoot(): string {
	const root = fileURLToPath(new URL("../..", import.meta.url))
	return process.env.BRINGUP_OUT ?? (existsSync(join(root, ".git")) ? join(root, "out") : join(homedir(), ".bringup", "runs"))
}

export const TEXT_MAX = 2_000
export const BRIEF_MAX = 20_000
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export type MachineCommand =
	| { id: string; kind: "continue"; account: string; runId: string; rev?: number; text: string; mock?: boolean; planId?: string }
	| { id: string; kind: "new"; account: string; brief: string; mock?: boolean; planId?: string }
	| { id: string; kind: "plan"; account: string; for: "continue"; runId: string; rev?: number; text: string }
	| { id: string; kind: "plan"; account: string; for: "new"; brief: string }

export type MachineReply =
	| { commandId: string; status: "planned"; planId: string; plan: string; estimate: unknown; questions: unknown }
	| { commandId: string; status: "started"; runId: string; parentRunId?: string; parentRevision?: number }
	| { commandId: string; status: "ended"; runId: string; settled: boolean; code: number }
	| { commandId: string; status: "refused"; reason: string }

export interface MachineContext {
	account: string
	outRoot: string
	launch: (args: RunProcessArgs) => { done: Promise<{ code: number }> }
	env?: Record<string, string | undefined>
	reply: (r: MachineReply) => void
}

// The run this listener started that is still running, if any (one at a time per machine).
let running: { runId: string } | null = null
export const runningRun = (): { runId: string } | null => running

export function newRunId(now = new Date()): string {
	return `${now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-")}-${randomBytes(3).toString("hex")}`
}

// What a real run's plan is for: a new design's brief, or the parent's brief with the change asked for, so a plan made
// for one change can't start another.
function subjectOf(c: { brief: string } | { parentBrief: string; text: string }): string {
	return "brief" in c ? c.brief : `${c.parentBrief}\n\nChange request: ${c.text}`
}

// The parent of a continue: its folder, the seed's revision and brief; or why it can't be.
function parentOf(ctx: MachineContext, runId: string, rev?: number): { dir: string; revision: number; brief: string } | { refused: string } {
	if (!RUN_ID.test(runId) || runId === "." || runId === "..") return { refused: `"${runId.slice(0, 60)}" isn't a run id` }
	const dir = join(ctx.outRoot, runId)
	if (!existsSync(join(dir, "contract.json"))) return { refused: `run ${runId} isn't on this machine (not in its runs folder)` }
	if (rev !== undefined && (!Number.isInteger(rev) || rev < 0)) return { refused: `revision ${rev} isn't a revision number` }
	const seed = continueSeed(dir, rev)
	if ("error" in seed) return { refused: seed.error }
	const brief = existsSync(join(dir, "brief.md")) ? readFileSync(join(dir, "brief.md"), "utf8") : ""
	return { dir, revision: seed.contract.revision, brief }
}

const empty = (s: unknown, max: number, what: string): string | null => (typeof s !== "string" || !s.trim() ? `the ${what} is empty` : s.length > max ? `the ${what} is over ${max} characters` : null)

// One command: its reply now, and for a started run its "ended" reply later. Never throws.
export function handleCommand(c: MachineCommand, ctx: MachineContext): void {
	const refuse = (reason: string) => ctx.reply({ commandId: c.id, status: "refused", reason })
	try {
		if (c.account !== ctx.account) return refuse(`this machine is logged in as ${ctx.account || "another account"}, not the account that sent this`)
		const env = ctx.env ?? process.env
		// The subject (and, for a continue, its parent) for either a plan or a start.
		let parent: { dir: string; revision: number; brief: string } | null = null
		let subject: string
		const isContinue = c.kind === "continue" || (c.kind === "plan" && c.for === "continue")
		if (isContinue) {
			const cc = c as { runId: string; rev?: number; text: string }
			const bad = empty(cc.text, TEXT_MAX, "change request")
			if (bad) return refuse(bad)
			const p = parentOf(ctx, cc.runId, cc.rev)
			if ("refused" in p) return refuse(p.refused)
			parent = p
			subject = subjectOf({ parentBrief: p.brief, text: cc.text })
		} else {
			const bad = empty((c as { brief: string }).brief, BRIEF_MAX, "brief")
			if (bad) return refuse(bad)
			subject = subjectOf({ brief: (c as { brief: string }).brief })
		}
		if (c.kind === "plan") {
			// Free: plain code, no model call. The plan stays in this machine's plan store, for the start to name.
			const plan = makeRunPlan({ brief: parent ? parent.brief : (c as { brief: string }).brief }, ctx.outRoot, env, new Date(), subject)
			return ctx.reply({ commandId: c.id, status: "planned", planId: plan.id, plan: planText(plan), estimate: plan.estimate, questions: plan.questions })
		}
		if (running) return refuse(`busy: run ${running.runId} is still running on this machine`)
		const mock = c.mock !== false
		let planEnv: Record<string, string> = {}
		if (!mock) {
			const problem = providerProblem(env)
			if (problem) return refuse(`no real-model provider on this machine: ${problem}`)
			const plan = c.planId ? readRunPlan(c.planId) : null
			if (!plan || plan.subjectHash !== subjectHash(subject)) return refuse("a real run needs a plan this machine made for exactly this change, approved in Studio")
			approveRunPlan(plan.id)
			planEnv = { BRINGUP_PLAN_APPROVED: plan.id }
		}
		const runId = newRunId()
		const outDir = join(ctx.outRoot, runId)
		mkdirSync(outDir, { recursive: true })
		if (parent) writeFileSync(join(outDir, "parent.json"), JSON.stringify({ runId: (c as { runId: string }).runId, revision: parent.revision, request: (c as { text: string }).text }, null, 1))
		if (!mock) recordRunPlan(outDir, planEnv.BRINGUP_PLAN_APPROVED)
		const args: RunProcessArgs = parent
			? { briefPath: "continue", mock, outDir, extraArgs: ["--from", parent.dir, "--rev", String(parent.revision), "--change", (c as { text: string }).text], env: planEnv }
			: (() => {
					const briefPath = join(outDir, "brief.md")
					const brief = (c as { brief: string }).brief
					writeFileSync(briefPath, brief.endsWith("\n") ? brief : brief + "\n")
					return { briefPath, mock, outDir, env: planEnv }
				})()
		running = { runId }
		const run = ctx.launch(args)
		ctx.reply({ commandId: c.id, status: "started", runId, ...(parent ? { parentRunId: (c as { runId: string }).runId, parentRevision: parent.revision } : {}) })
		void run.done.then(
			({ code }) => {
				running = null
				ctx.reply({ commandId: c.id, status: "ended", runId, settled: code === 0, code })
			},
			() => {
				running = null
				ctx.reply({ commandId: c.id, status: "ended", runId, settled: false, code: 1 })
			},
		)
	} catch (e) {
		refuse(`couldn't start: ${e instanceof Error ? e.message : String(e)}`)
	}
}

// One listener per machine: a lock file with its pid in the tools home. A stale one (its process gone) is taken over.
export function takeListenerLock(home: string, pid = process.pid): boolean {
	const lock = join(home, "studio-listener.lock")
	if (existsSync(lock)) {
		const other = Number(readFileSync(lock, "utf8").trim())
		if (other && other !== pid && alive(other)) return false
	}
	mkdirSync(home, { recursive: true })
	writeFileSync(lock, String(pid))
	return true
}
export function releaseListenerLock(home: string, pid = process.pid): void {
	const lock = join(home, "studio-listener.lock")
	if (existsSync(lock) && Number(readFileSync(lock, "utf8").trim()) === pid) rmSync(lock, { force: true })
}
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM"
	}
}

// Command ids already applied (the last 1000 and the last id), so a restart never runs one twice.
const APPLIED = "studio-commands.json"
function readApplied(home: string): { ids: string[]; last: string | null } {
	try {
		return JSON.parse(readFileSync(join(home, APPLIED), "utf8"))
	} catch {
		return { ids: [], last: null }
	}
}

// What a machine says about itself when it pairs (Studio's machine picker): its name and system, nothing else.
export const machineInfo = () => ({ name: hostname(), platform: process.platform, arch: process.arch })

export interface ListenerOpts {
	url: string
	token: string
	account: string
	home: string
	outRoot: string
	launch: MachineContext["launch"]
	fetch?: typeof fetch
	log?: (m: string) => void
	intervalMs?: number
}

// Studio's wire format (lead-5's server, 29 Nov 2026): a command's fields under body, the revision as revision, and a
// plan's subject told by its fields (a runId: a continue); a reply as { id, state, ... }.
export function fromWire(w: unknown): MachineCommand {
	const x = (w ?? {}) as { id?: string; kind?: string; account?: string; body?: Record<string, unknown> }
	const b = x.body ?? (x as Record<string, unknown>)
	const common = { id: String(x.id ?? ""), account: String(x.account ?? ""), ...(b.mock === false ? { mock: false } : {}), ...(typeof b.planId === "string" ? { planId: b.planId } : {}) }
	const rev = typeof b.revision === "number" ? b.revision : typeof b.rev === "number" ? b.rev : undefined
	const cont = { runId: String(b.runId ?? ""), ...(rev !== undefined ? { rev } : {}), text: String(b.text ?? "") }
	if (x.kind === "continue") return { ...common, kind: "continue", ...cont }
	if (x.kind === "plan") return typeof b.runId === "string" ? { ...common, kind: "plan", for: "continue", ...cont } : { ...common, kind: "plan", for: "new", brief: String(b.brief ?? "") }
	return { ...common, kind: "new", brief: String(b.brief ?? "") }
}
export function toWire(r: MachineReply): Record<string, unknown> {
	const { commandId, status, ...rest } = r
	return { id: commandId, state: status, ...rest }
}

// Polls Studio's machine channel and runs each command once; null when another listener holds the lock.
let listening = false
export function startMachineListener(o: ListenerOpts): { stop(): Promise<void> } | null {
	// One per process too (the lock holds this pid, so a second listener here would pass it).
	if (listening || !takeListenerLock(o.home)) {
		o.log?.("another process on this machine is listening for Studio's commands; this one isn't")
		return null
	}
	listening = true
	const f = o.fetch ?? fetch
	const base = o.url.replace(/\/+$/, "")
	const headers = { authorization: `Bearer ${o.token}`, "content-type": "application/json" }
	const interval = o.intervalMs ?? 1000
	const applied = readApplied(o.home)
	const seen = new Set(applied.ids)
	let stopped = false
	const cancel = new AbortController()
	const pending: MachineReply[] = []
	const send = async () => {
		while (pending.length && !stopped) {
			try {
				const res = await f(`${base}/api/connector/machine/replies`, { method: "POST", headers, body: JSON.stringify(toWire(pending[0])), signal: AbortSignal.timeout(20_000) })
				if (!res.ok) throw new Error(`HTTP ${res.status}`)
				pending.shift()
			} catch {
				await new Promise((r) => setTimeout(r, interval * 5))
			}
		}
	}
	let sending: Promise<void> = Promise.resolve()
	const ctx: MachineContext = { account: o.account, outRoot: o.outRoot, launch: o.launch, reply: (r) => (pending.push(r), (sending = sending.then(send))) }
	const loop = (async () => {
		let fails = 0
		while (!stopped) {
			try {
				const q = applied.last ? `?after=${encodeURIComponent(applied.last)}` : ""
				const res = await f(`${base}/api/connector/machine/commands${q}`, { headers, signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(35_000)]) })
				if (!res.ok) throw new Error(`HTTP ${res.status}`)
				const { commands } = (await res.json()) as { commands?: unknown[] }
				for (const c of (commands ?? []).map(fromWire)) {
					if (seen.has(c.id)) continue
					seen.add(c.id)
					applied.ids = [...seen].slice(-1000)
					applied.last = c.id
					writeFileSync(join(o.home, APPLIED), JSON.stringify(applied))
					handleCommand(c, ctx)
				}
				fails = 0
				if (!commands?.length) await new Promise((r) => setTimeout(r, interval))
			} catch {
				if (stopped) break
				await new Promise((r) => setTimeout(r, Math.min(30_000, interval * 2 ** Math.min(++fails, 10))))
			}
		}
	})()
	return {
		async stop() {
			stopped = true
			cancel.abort()
			await loop
			releaseListenerLock(o.home)
			listening = false
		},
	}
}
