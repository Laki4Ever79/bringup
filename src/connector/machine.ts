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
import { STUDIO } from "../brand/names.js"
import { randomBytes } from "node:crypto"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { continueSeed } from "../runner/continue.ts"
import { ASK_SYSTEMS, callModel, type AskPrompt } from "../runner/ask.ts"
import { approveCommand, takeAsk, takeBuildYes, takeRealRun, YES_TTL_MS } from "./spend.ts"
import { recordRunPlan } from "../runner/plan-actual.ts"
import type { RunProcessArgs } from "../runner/spawn-run.ts"
import { approveRunPlan, estimateLine, makeRunPlan, markPlanStarted, pendingPlan, plainLine, planMode, planText, readRunPlan, shownText, subjectHash, type PlanMode } from "../system/plan-gate.ts"
import { providerProblem, resolveProvider } from "../inference/providers.ts"
import { specErrors, type SystemSpec } from "../system/spec.ts"
import { BOARD_NAME } from "../contract/names.ts"
import { envPath } from "../env/paths.ts"

// Where this machine's runs go, as the MCP server keeps them: a git checkout's out/, an npm install's ~/.bringup/runs;
// BRINGUP_OUT overrides both.
export function runsRoot(): string {
	const root = fileURLToPath(new URL("../..", import.meta.url))
	return envPath("BRINGUP_OUT") ?? (existsSync(join(root, ".git")) ? join(root, "out") : join(homedir(), ".bringup", "runs"))
}

export const TEXT_MAX = 2_000
export const BRIEF_MAX = 20_000
export const SPEC_MAX = 200_000
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export type MachineCommand =
	| { id: string; kind: "continue"; account: string; runId: string; rev?: number; text: string; mock?: boolean; planId?: string }
	| { id: string; kind: "new"; account: string; brief: string; mock?: boolean; planId?: string }
	| { id: string; kind: "plan"; account: string; for: "continue"; runId: string; rev?: number; text: string }
	| { id: string; kind: "plan"; account: string; for: "new"; brief: string }
	| { id: string; kind: "system"; account: string; spec: unknown; briefs?: Record<string, unknown>; hardware?: boolean; review?: boolean; mock?: boolean; planId?: string }
	| { id: string; kind: "plan"; account: string; for: "system"; spec: unknown; briefs?: Record<string, unknown> }
	| { id: string; kind: "ask"; account: string; prompt: string; system?: string }

export type MachineReply =
	| { commandId: string; status: "planned"; planId: string; plan: string; estimate: unknown; questions: unknown }
	| { commandId: string; status: "started"; runId: string; parentRunId?: string; parentRevision?: number }
	| { commandId: string; status: "ended"; runId: string; settled: boolean; code: number }
	| { commandId: string; status: "refused"; reason: string; needsYes?: NeedsYes }
	| { commandId: string; status: "answered"; text: string }

// A real start waiting for the person's yes on this machine (spend.ts): what Studio shows beside its Start button.
// mock: the start the yes is for is a free draft (true) or a real-model run (false); Studio's "I said yes" sends that same
// mode back with the plan id, and the listener refuses a start whose mode isn't its plan's (S37 review I3).
export interface NeedsYes { planId: string; mock: boolean; title: string; change?: string; brief?: { head: string[]; chars: number }; estimate: string; command: string }
const needsYesOf = (plan: { id: string; mode?: PlanMode; title: string; change?: string; changeChars?: number; briefHead?: string[]; briefChars?: number; estimate: { minutes: [number, number] | null; usd: [number, number] | null }; provider: string | null }): NeedsYes => ({
	planId: plan.id,
	mock: planMode(plan) === "mock",
	title: plainLine(plan.title, 120),
	...(plan.change ? { change: shownText(plainLine(plan.change, TEXT_MAX), plan.changeChars ?? plan.change.length) } : {}),
	...(plan.briefHead?.length ? { brief: { head: plan.briefHead.map((l) => plainLine(l, 200)), chars: plan.briefChars ?? 0 } } : {}),
	estimate: estimateLine(plan),
	command: approveCommand(plan.id),
})

export interface MachineContext {
	account: string
	outRoot: string
	launch: (args: RunProcessArgs) => { done: Promise<{ code: number }> }
	env?: Record<string, string | undefined>
	reply: (r: MachineReply) => void
	// The model behind an "ask" (tests inject one); by default this machine's own provider (runner/ask.ts callModel).
	ask?: (p: AskPrompt) => Promise<string>
	// This machine's own spending limits for Studio (spend.ts; the listener's is <home>/studio-spend.json). Without it,
	// nothing that spends (a real run, an Ask) goes ahead.
	spendFile: string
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

// A question from Studio for this machine's own AI (a reader's, or a Free owner's): answered with this machine's key or
// subscription, never Studio's.
async function handleAsk(c: Extract<MachineCommand, { kind: "ask" }>, ctx: MachineContext, env: Record<string, string | undefined>, refuse: (reason: string) => void): Promise<void> {
	try {
		const bad = empty(c.prompt, 60_000, "question")
		if (bad) return refuse(bad)
		// The system prompt is one of this machine's own (the owner's or a reader's Ask), never Studio's text, and Asks a
		// day are capped here (spend.ts; no file yet: the default 40): Studio's session can't make this machine's model a
		// free endpoint.
		if (!ctx.spendFile) return refuse("this machine has no spending limits set up for Studio")
		const may = takeAsk(ctx.spendFile)
		if (!may.ok) return refuse(may.reason)
		const p: AskPrompt = { system: ASK_SYSTEMS.find((s) => s === c.system) ?? ASK_SYSTEMS[0], user: c.prompt }
		const text = await (ctx.ask ?? ((q: AskPrompt) => callModel(q, env)))(p)
		ctx.reply({ commandId: c.id, status: "answered", text })
	} catch (error) {
		refuse((error as Error).message || "the model call failed")
	}
}

// A system from Studio's plan page (lead-5, 29 Nov 2026): the spec as the hub's buildSpec(plan) writes it, its designed
// boards' briefs by board name. Checked before anything is written: the spec's own rules (specErrors), plain board
// names, each brief a relative .md path inside the run folder with its text given, a board from an existing run one
// of this machine's runs. Its plan's subject is the spec and the briefs together, so a plan made for one set of briefs
// can't start another.
const BRIEF_PATH = /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md$/
type SystemReady = { spec: SystemSpec; files: Record<string, string>; subject: string }
function systemOf(ctx: MachineContext, c: { spec: unknown; briefs?: Record<string, unknown> }): SystemReady | { refused: string } {
	const text = (() => { try { return JSON.stringify(c.spec) ?? "" } catch { return "" } })()
	if (!text || text === "null" || !c.spec || typeof c.spec !== "object") return { refused: "the system spec is empty" }
	if (text.length > SPEC_MAX) return { refused: `the system spec is over ${SPEC_MAX} characters` }
	const spec = structuredClone(c.spec) as SystemSpec
	if (!Array.isArray(spec.boards) || !spec.boards.length) return { refused: "the system spec has no boards" }
	if (spec.links === undefined) spec.links = []
	if (!Array.isArray(spec.links)) return { refused: "the system spec's links must be a list" }
	const bad = spec.boards.find((b) => typeof b?.name !== "string" || !BOARD_NAME.test(b.name))
	if (bad) return { refused: `"${String(bad?.name).slice(0, 40)}" isn't a board name (letters, digits, - and _)` }
	const errors = specErrors(spec)
	if (errors.length) return { refused: `the system spec can't be used: ${errors.slice(0, 3).join("; ")}` }
	const briefs = c.briefs ?? {}
	const files: Record<string, string> = {}
	for (const b of spec.boards) {
		if (b.brief !== undefined) {
			if (!BRIEF_PATH.test(b.brief)) return { refused: `board ${b.name}: its brief must be a .md file in the run's folder, not "${b.brief.slice(0, 60)}"` }
			const t = briefs[b.name]
			const why = empty(t, BRIEF_MAX, `brief of board ${b.name}`)
			if (why) return { refused: why }
			files[b.brief] = t as string
		}
		if (b.run !== undefined) {
			if (!RUN_ID.test(b.run) || !existsSync(join(ctx.outRoot, b.run, "contract.json"))) return { refused: `board ${b.name}: run ${String(b.run).slice(0, 60)} isn't on this machine (not in its runs folder)` }
			b.run = join(ctx.outRoot, b.run)
		}
	}
	const subject = `${text}\n\nBriefs: ${JSON.stringify(Object.keys(files).sort().map((f) => [f, files[f]]))}`
	return { spec, files, subject }
}

const empty = (s: unknown, max: number, what: string): string | null => (typeof s !== "string" || !s.trim() ? `the ${what} is empty` : s.length > max ? `the ${what} is over ${max} characters` : null)

// One command: its reply now, and for a started run its "ended" reply later. Never throws.
export function handleCommand(c: MachineCommand, ctx: MachineContext): void {
	const refuse = (reason: string) => ctx.reply({ commandId: c.id, status: "refused", reason })
	try {
		if (c.account !== ctx.account) return refuse(`this machine is logged in as ${ctx.account || "another account"}, not the account that sent this`)
		const env = ctx.env ?? process.env
		if (c.kind === "ask") return void handleAsk(c, ctx, env, refuse)
		if (c.kind === "system" || (c.kind === "plan" && c.for === "system")) return handleSystem(c as SystemCommand, ctx, env, refuse)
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
			const plan = makeRunPlan({ brief: parent ? parent.brief : (c as { brief: string }).brief }, ctx.outRoot, env, new Date(), subject, parent ? { change: (c as { text: string }).text } : { draft: true })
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
			if (planMode(plan) !== "real") return refuse(`plan ${plan.id} is a free draft's: a yes for a free draft never starts a real-model run`)
			// Studio's approval isn't enough: this machine's own setting and daily cap decide (spend.ts).
			const may = ctx.spendFile ? takeRealRun(ctx.spendFile, plan.id) : { ok: false as const, reason: "this machine has no spending limits set up for Studio" }
			if (!may.ok) return void ctx.reply({ commandId: c.id, status: "refused", reason: may.reason, ...("needsYes" in may && may.needsYes ? { needsYes: needsYesOf(plan) } : {}) })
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

type SystemCommand = Extract<MachineCommand, { kind: "system" }> | Extract<MachineCommand, { for: "system" }>
// A system: its plan (free), or its start, as the hub's startSystemAt starts one (main.ts system <spec> …).
function handleSystem(c: SystemCommand, ctx: MachineContext, env: Record<string, string | undefined>, refuse: (r: string) => void): void {
	const ready = systemOf(ctx, c)
	if ("refused" in ready) return refuse(ready.refused)
	const briefTexts = Object.values(ready.files)
	if (c.kind === "plan") {
		const plan = makeRunPlan({ system: ready.spec, briefs: briefTexts }, ctx.outRoot, env, new Date(), ready.subject)
		return ctx.reply({ commandId: c.id, status: "planned", planId: plan.id, plan: planText(plan), estimate: plan.estimate, questions: plan.questions })
	}
	if (running) return refuse(`busy: run ${running.runId} is still running on this machine`)
	const mock = c.mock !== false
	let planId: string | null = null
	// A mock system spends nothing but still builds firmware from what Studio sent (each board's link.h compiles in a mock
	// too, S37): like a real start, it needs a plan this machine made for exactly this system and the person's yes here.
	// Without a plan, one is made now (free), and the refusal names it for the yes.
	// The plan is a free draft's (mode "mock"): a real plan's id is never used here, so a real run's yes is never spent on a
	// mock. A retry without an id reuses the pending free-draft plan for this system, so tries don't pile up plan files.
	let mockPlan: string | null = null
	if (mock) {
		const given = c.planId ? readRunPlan(c.planId) : null
		const plan = (given && given.subjectHash === subjectHash(ready.subject) && planMode(given) === "mock" ? given : null) ?? pendingPlan(ready.subject, "mock", YES_TTL_MS) ?? makeRunPlan({ system: ready.spec, briefs: briefTexts }, ctx.outRoot, env, new Date(), ready.subject, { mode: "mock" })
		const may = ctx.spendFile ? takeBuildYes(ctx.spendFile, plan.id) : { ok: false as const, reason: "this machine has no spending limits set up for Studio", needsYes: undefined }
		if (!may.ok) return void ctx.reply({ commandId: c.id, status: "refused", reason: may.reason, ...(may.needsYes ? { needsYes: needsYesOf(plan) } : {}) })
		mockPlan = plan.id
	}
	if (!mock) {
		const problem = providerProblem(env)
		if (problem) return refuse(`no real-model provider on this machine: ${problem}`)
		const plan = c.planId ? readRunPlan(c.planId) : null
		if (!plan || plan.subjectHash !== subjectHash(ready.subject)) return refuse("a real run needs a plan this machine made for exactly this system, approved in Studio")
		if (planMode(plan) !== "real") return refuse(`plan ${plan.id} is a free draft's: a yes for a free draft never starts a real-model run`)
		const may = ctx.spendFile ? takeRealRun(ctx.spendFile, plan.id) : { ok: false as const, reason: "this machine has no spending limits set up for Studio" }
		if (!may.ok) return void ctx.reply({ commandId: c.id, status: "refused", reason: may.reason, ...("needsYes" in may && may.needsYes ? { needsYes: needsYesOf(plan) } : {}) })
		planId = approveRunPlan(plan.id)!.id
	}
	const runId = `system-${newRunId()}`
	const outDir = join(ctx.outRoot, runId)
	mkdirSync(outDir, { recursive: true })
	const specPath = join(outDir, "spec.json")
	writeFileSync(specPath, JSON.stringify(ready.spec, null, "\t"))
	for (const [rel, text] of Object.entries(ready.files)) {
		const f = join(outDir, rel)
		mkdirSync(join(f, ".."), { recursive: true })
		writeFileSync(f, text.endsWith("\n") ? text : text + "\n")
	}
	if (planId) recordRunPlan(outDir, planId)
	if (mockPlan) markPlanStarted(mockPlan)
	// The launcher puts briefPath after main.ts: "system", then the spec and the system's own flags.
	const extraArgs = [specPath, "--stay", ...(mock ? ["--mock"] : []), ...(c.hardware ? [] : ["--no-hardware"]), ...(c.review ? [] : ["--no-review"]), ...(planId ? ["--plan", planId] : [])]
	running = { runId }
	const run = ctx.launch({ briefPath: "system", mock: false, outDir, extraArgs })
	ctx.reply({ commandId: c.id, status: "started", runId })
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
// The live process holding the listener lock (an agent's MCP server, or another `listen`), or null.
export function listenerHolder(home: string): number | null {
	try {
		const other = Number(readFileSync(join(home, "studio-listener.lock"), "utf8").trim())
		return other && other !== process.pid && alive(other) ? other : null
	} catch {
		return null
	}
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
	// The port of this machine's local hub (sim-cache.ts startLocalSim), told to Studio on every poll: Studio's page then
	// opens the simulation here, with a ticket, before its own server's daily allowance.
	simPort?: number
	// Studio refused the token (HTTP 401: revoked, or the account gone): the listener stops by itself and says so here.
	onRevoked?: () => void
	// This machine's AI as Studio's welcome page shows it (BRI-140): a provider id, or "none". Asked on every poll, so a
	// key saved while connect runs (npx -y bringup-mcp ai) shows up. Never a key; the CLI passes aiState() below.
	ai?: () => string
}

// The provider this machine would run with, or "none" (only the id: the key never leaves the machine).
export function aiState(env: NodeJS.ProcessEnv = process.env): string {
	return providerProblem(env) ? "none" : (resolveProvider(env)?.id ?? "none")
}

// Studio's wire format (lead-5's server, 29 Nov 2026): a command's fields under body, the revision as revision, and a
// plan's subject told by its fields (a runId: a continue); a reply as { id, state, ... }.
export function fromWire(w: unknown): MachineCommand {
	const x = (w ?? {}) as { id?: string; kind?: string; account?: string; body?: Record<string, unknown> }
	const b = x.body ?? (x as Record<string, unknown>)
	const common = { id: String(x.id ?? ""), account: String(x.account ?? ""), ...(b.mock === false ? { mock: false } : {}), ...(typeof b.planId === "string" ? { planId: b.planId } : {}) }
	const rev = typeof b.revision === "number" ? b.revision : typeof b.rev === "number" ? b.rev : undefined
	const cont = { runId: String(b.runId ?? ""), ...(rev !== undefined ? { rev } : {}), text: String(b.text ?? "") }
	if (x.kind === "ask") return { id: common.id, account: common.account, kind: "ask", prompt: String(b.prompt ?? ""), ...(typeof b.system === "string" ? { system: b.system } : {}) }
	if (x.kind === "continue") return { ...common, kind: "continue", ...cont }
	const briefs = b.briefs && typeof b.briefs === "object" ? { briefs: b.briefs as Record<string, unknown> } : {}
	if (x.kind === "system") return { ...common, kind: "system", spec: b.system ?? b.spec, ...briefs, ...(b.hardware === true ? { hardware: true } : {}), ...(b.review === true ? { review: true } : {}) }
	if (x.kind === "plan" && (b.system !== undefined || b.spec !== undefined)) return { id: common.id, account: common.account, kind: "plan", for: "system", spec: b.system ?? b.spec, ...briefs }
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
	const ctx: MachineContext = { account: o.account, outRoot: o.outRoot, launch: o.launch, spendFile: join(o.home, "studio-spend.json"), reply: (r) => (pending.push(r), (sending = sending.then(send))) }
	let revoked = false
	const loop = (async () => {
		let fails = 0
		while (!stopped) {
			try {
				const q = applied.last ? `?after=${encodeURIComponent(applied.last)}` : ""
				const res = await f(`${base}/api/connector/machine/commands${q}`, { headers: { ...headers, ...(o.simPort ? { "x-bringup-sim-port": String(o.simPort) } : {}), ...(o.ai ? { "x-bringup-ai": o.ai() } : {}) }, signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(35_000)]) })
				if (res.status === 401) {
					stopped = true
					revoked = true
					break
				}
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
		if (revoked) {
			releaseListenerLock(o.home)
			listening = false
			o.log?.(`${STUDIO} no longer accepts this machine's link (revoked or signed out): stopped listening. Link it again to resume.`)
			o.onRevoked?.()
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
