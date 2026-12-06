import { baseRunMs, buildGraceMs, runDeadline } from "./runner/run-time.ts"
import { ecbRates, FALLBACK_RATES, setRates } from "./tools/fx.ts"
import { readBrief } from "./brief-file.ts"
import { sweepStaleTemp } from "./tmp.ts"
import { modelLimitOf } from "./inference/limit.ts"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, basename } from "node:path"
import { fileURLToPath } from "node:url"
import { OWNERS, type ContractSnapshot, type FieldName } from "./contract/types.ts"
import { blocking, checkConsistency, type Violation } from "./contract/consistency.ts"
import { createChangeDesk } from "./change-control.ts"
import { BuildLock, buildsInFlight, createBoardBuilder, createArmBuilder, createArmSimBuilder, createCncSimBuilder, createMachineFwBuilder, createChassisBuilder, createDriveBuilder, createEnclosureBuilder, createFirmwareBuilder, createTestkitBuilder } from "./agents/builders.ts"
import { createConsistencyParticipant, MAX_REVISIONS, type Settlement } from "./agents/consistency.ts"
import { createGroundingCheck } from "./agents/grounding-check.ts"
import { createBomWriter } from "./agents/bom.ts"
import { createArchitectAgent, createCaseAgent, createMechanicsAgent, createConnectivityAgent, createFirmwareReviewer, createMlAgent, createPartsAgent, createTestAgent } from "./agents/roles.ts"
import { createBriefReviewer, MAX_REVIEW_ROUNDS } from "./agents/reviewer.ts"
import type { Script } from "./inference/scripted-runner.ts"
import { inferenceConfig } from "./inference/models.ts"
import { mockScripts } from "./inference/scripts.ts"
import { heldBy, writeReport } from "./report.ts"
import { createEmulatorCheck, emulatorEnabled } from "./agents/emulator.ts"
import { appendRequest, watchRequests } from "./runner/requests.ts"
import { createRippleRecorder } from "./runner/ripple.ts"
import { createHistoryRecorder } from "./runner/history-repo.ts"
import { createFileSync } from "./runner/file-sync.ts"
import { createLinkedSync } from "./runner/linked.ts"
import { watchDecisions } from "./runner/decisions.ts"
import { createSteerDesk } from "./runner/steer-run.ts"
import { steerTools } from "./runner/steer-tools.ts"
import { loadCatalog } from "./tools/parts-search.ts"
import { discoverLibrary, libraryLine, readLibrary, type Library, type LibraryFound } from "./parts-library/library.ts"
import { createEngineer } from "./agents/engineer.ts"
import { startCloudSession } from "./runner/cloud.ts"
import { createActivityParticipant } from "./agents/activity.ts"
import { APPROVAL_TIMEOUT_MS, BringupState, emit, join as joinRuntime, sendMessage, startRuntime } from "./runtime.ts"
import { makeEvent } from "./events.ts"
import { detectEnvironment, type Env } from "./tools/env.ts"
import { BUILDER_TOOLS, createStubBuilders, missingBuilders } from "./tools/stubs.ts"
import { createBench, type Bench, type BenchOptions } from "./agents/bench.ts"
import type { Bridge, BridgeHello } from "./tools/bench-bridge.ts"
import { appendUsage, readSpend } from "./inference/usage.ts"
import { RunCostCap } from "./inference/run-cap.ts"
import { recordRun, runSource } from "./modules/library.ts"
import { rosAfterRun } from "./ros/after-run.ts"
import { runScorecardCourse, SCORECARD_FILE, wantsScorecard } from "./tools/drive.ts"
import { mcuProfileOf } from "./mcu/profile.ts"

export interface RunOptions {
	brief: string
	mock: boolean
	outDir: string
	approvalTimeoutMs?: number
	maxRevisions?: number
	// --max-cost <usd>: the run's own spend cap (inference/run-cap.ts); a model call that would pass it stops the run as
	// "needs you". Unset: no cap but the machine-wide one (spend.ts).
	maxCostUsd?: number
	timeoutMs?: number
	env?: Env
	// Derive board, enclosure and firmware from the contract instead of running the hardware tools.
	noHardware?: boolean
	// Skip the scorecard course (lap and go-to) a gyro-less encoder rover drives after each settle (--no-scorecard).
	noScorecard?: boolean
	// Build what this machine's tools allow and derive the rest from the contract (a fresh install with only the board
	// tools still gets a real board: setup streamlining, 26 Nov 2026).
	stubMissing?: boolean
	// The LLM brief reviewer gates settling (default on); maxReviewRounds is how many fix rounds it may ask for.
	review?: boolean
	// Every held change also needs the human engineer (votes arrive in <outDir>/decisions.jsonl).
	engineerApproval?: boolean
	maxReviewRounds?: number
	// Mock model scripts, for tests; defaults to mockScripts().
	scripts?: Record<string, Script>
	// The live hardware bench (--bench): bring-up is a post-settle phase. The run stays alive after the first settle
	// until `until` resolves (Ctrl-C), re-settling and rewriting the report after every later change.
	bench?: {
		open: () => Promise<{ bridge: Bridge; hello: BridgeHello }>
		until: Promise<void>
		timings?: Pick<BenchOptions, "windowMs" | "liveCheckMs" | "bootTimeoutMs" | "batchMs" | "blinkWaitMs">
	}
	// Engineer change requests sent one at a time: the first once the design has settled, each next one once it has
	// settled again (or after changeTimeoutMs, for a request that changed nothing). The run ends after the last.
	changes?: string[]
	changeTimeoutMs?: number
	// A pause after each settle before the next scripted change goes out, so the settled design can be seen first.
	changeDelayMs?: number
	// After settling (and after any scripted changes), keep taking change requests and re-settling until `until`
	// (the dashboard's Stop, Ctrl-C). Without it the run ends at its first settle, as the CLI judge path expects.
	stay?: { until: Promise<void> }
	// A git working copy the engineer owns (runner/linked.ts): each settled revision is committed there, and edits to
	// it sync back. Without it, a staying run can still be linked later with `bringup link <run> <dir>`.
	link?: string
	// A team's part library (src/parts-library): --library's folder, and the brief's folder, where the search for one
	// starts. The cwd and the out folder are tried after them (discoverLibrary). A board in a system gets --library.
	library?: string
	briefDir?: string
	// Continue a design (bringup continue, continue_design): start from this contract, from the run in `from`, instead of
	// drafting from the brief. The builders rebuild from it, the checks run, and the design settles again before taking
	// change requests.
	seed?: { contract: ContractSnapshot; from: string }
	// Injected fetch for bom.json's live stock lookups (tests).
	bomFetch?: typeof fetch
}

export interface RunResult {
	settled: boolean
	// What else held an unsettled design (report.ts heldBy): grounding findings, failed or unfinished builds, approvals.
	held?: string[]
	// Stopped unsettled because it needs a person (agents/loops.ts, --max-cost): what to decide.
	needsYou?: string
	outDir: string
	revision: number
	violations: Violation[]
	reportPath: string
}

export const ROOT = fileURLToPath(new URL("..", import.meta.url))

// How long, after settling, the report waits for a QEMU boot still in flight.
const EMULATOR_GRACE_MS = 30_000
// How long, after settling, the run waits for bom.json's live stock lookups to finish.
const BOM_GRACE_MS = 15_000
// How long a scripted change request may take to re-settle the design before the next one is sent anyway.
const CHANGE_TIMEOUT_MS = 20 * 60_000

// A scripted change needs a whole design to ripple through: one that settled, or at least got to the brief review
// (real runs usually end with review findings open). A run stuck before that (real-11: pins never written) ends.
export function changesMayStart(first: Settlement, reviewRound: number): boolean {
	return first.settled || reviewRound > 0
}

// The whole run's time limit: the design's (runner/run-time.ts baseRunMs: 30 min, 60 on the Claude subscription,
// BRINGUP_TIMEOUT_MIN), plus one change timeout per scripted change request. A build still running then is waited for
// (runDeadline, buildGraceMs).
export function runTimeoutMs(opts: Pick<RunOptions, "timeoutMs" | "changes" | "changeTimeoutMs">, env: Record<string, string | undefined> = process.env): number {
	return opts.timeoutMs ?? baseRunMs(env) + (opts.changes ?? []).length * (opts.changeTimeoutMs ?? CHANGE_TIMEOUT_MS)
}

const MAX_PROBLEM_LIST = 50
// The run's library.used event: which team part library it reads, at which commit, how it was found.
export function announceLibrary(library: Library, found: LibraryFound, producerId: string): void {
	emit(makeEvent("library.used", producerId, { dir: library.dir, commit: library.commit, dirty: library.dirty, preferred: library.preferred.length, banned: library.banned.length, problems: library.problems.length, problemList: library.problems.slice(0, MAX_PROBLEM_LIST), found }), producerId)
}

// Runs one design from a brief until the consistency participant reports design.settled.
// Everything after sendMessage is event-driven; this function only waits for the outcome.
export async function runDesign(opts: RunOptions): Promise<RunResult> {
	// Temp folders a killed earlier run left behind (src/tmp.ts).
	sweepStaleTemp()
	mkdirSync(opts.outDir, { recursive: true })
	writeFileSync(join(opts.outDir, "brief.md"), opts.brief)
	const env = opts.env ?? (await detectEnvironment(ROOT))
	const state = new BringupState(opts.outDir, opts.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS)
	state.engineerApproval = opts.engineerApproval ?? false
	const found = discoverLibrary({ flag: opts.library, briefDir: opts.briefDir, cwd: process.cwd(), outDir: opts.outDir })
	const library = found ? readLibrary(found.dir) : null
	if (library && found) {
		console.log(libraryLine(library, found.found))
		// Every problem, at run start: one in banned.jsonl blocks the design (library-check.ts), so it must be seen.
		for (const p of library.problems) console.log(`  ${p.file} line ${p.line}: ${p.why}${p.file === "banned.jsonl" ? " (blocks: bans must be read in full)" : ""}`)
	}
	// The contract keeps the library's banned parts (marked), so one written anyway is named and blocked by the library
	// check (contract/library-check.ts) rather than refused as "not in the catalog"; the choosers (search_parts, the
	// BOM's swaps) never offer them.
	const catalog = loadCatalog(ROOT, library, { banned: "keep" })
	state.contract.setCatalog(catalog)
	state.library = library ? { library, catalog } : null
	state.review.enabled = opts.review ?? true
	state.review.maxRounds = opts.maxReviewRounds ?? MAX_REVIEW_ROUNDS
	if (opts.seed) {
		state.contract.restore(opts.seed.contract)
		writeFileSync(join(opts.outDir, "continued-from.json"), JSON.stringify({ from: opts.seed.from, revision: opts.seed.contract.revision }, null, 2))
	}
	// The provider's limit stops the run at once, with the reason, instead of letting the silenced agents "settle".
	let stopOnLimit: (s: Settlement) => void = () => {}
	const limitHit = new Promise<Settlement>((r) => (stopOnLimit = r))
	const onFailure = (model: string, error: string) => {
		console.error(`[bringup] ${model} inference failed: ${error}`)
		const limit = modelLimitOf(error)
		if (limit && !state.stopped) {
			state.stopped = `the model provider's limit was reached: ${limit}`
			console.error(`[bringup] stopping the run: ${state.stopped}`)
			stopOnLimit({ settled: false, revision: state.contract.revision })
		}
	}
	state.onStop = (reason) => {
		if (state.stopped) return
		state.stopped = reason
		console.error(`[bringup] stopping the run: ${reason}`)
		stopOnLimit({ settled: false, revision: state.contract.revision })
	}
	const costCap = opts.maxCostUsd !== undefined ? new RunCostCap(opts.maxCostUsd, (reason) => {
		console.error(`[bringup] stopping the run: ${reason}`)
		if (state.onNeedsYou) state.onNeedsYou(reason, true)
		else state.needsYou = reason
	}, (({ usd, unknownCalls }) => ({ usd: usd ?? 0, unknownCalls }))(readSpend(opts.outDir))) : null
	startRuntime(state, inferenceConfig(opts.mock, opts.scripts ?? mockScripts(), onFailure, (r) => (appendUsage(opts.outDir, r), costCap?.record(r)), costCap ? (model) => costCap.gate(model) : undefined), join(opts.outDir, "trace.jsonl"))

	// First, so the one Cloud session sees every participant join and every event (null without a key).
	const cloud = startCloudSession(() => state.getParticipants())
	if (cloud) joinRuntime(cloud.participant)
	joinRuntime(createActivityParticipant())
	// Keeps <outDir>/ripples.json current once a change request arrives.
	joinRuntime(createRippleRecorder(opts.outDir))
	// Commits each settled revision into <outDir>/history, a local git repo (none without git; the run goes on).
	const history = createHistoryRecorder(opts.outDir)
	joinRuntime(history)

	let resolveSettled: (s: Settlement) => void = () => {}
	const settledPromise = new Promise<Settlement>((r) => (resolveSettled = r))
	// The newest settlement; with --bench the design can settle again after the first.
	let latest: Settlement | null = null
	const writeOutputs = (settled: boolean) => {
		writeFileSync(join(opts.outDir, "contract.json"), JSON.stringify(state.contract.snapshot(), null, 2))
		// What this run showed about the modules it used (src/modules/library.ts), for the module library. Not from the
		// test suite (node --test sets NODE_TEST_CONTEXT), so tests never write a machine's evidence.
		if (!process.env.NODE_TEST_CONTEXT && !process.env.BRINGUP_NO_EVIDENCE)
			((src) => recordRun(env.root, state.contract.snapshot().values, state.artifacts, `${opts.mock ? "scripted " : ""}${src.run}`, state.contract.revision, undefined, state.artifactFailures as Partial<Record<string, string>>, { design: src.design, ...(src.starter ? { starter: src.starter } : {}) }))(runSource(opts.outDir))
		return writeReport(opts.outDir, state, env, settled, { noHardware: opts.noHardware ?? false, bench: Boolean(opts.bench), mock: opts.mock })
	}
	// Scripted change requests (--change): each goes out through requests.jsonl, like one from the CLI or the MCP.
	const changes = [...(opts.changes ?? [])]
	let changesDone: () => void = () => {}
	const allChanged = new Promise<void>((r) => (changesDone = r))
	let changeTimer: NodeJS.Timeout | null = null
	const nextChange = () => {
		if (changeTimer) clearTimeout(changeTimer)
		const text = changes.shift()
		if (text === undefined) return changesDone()
		appendRequest(opts.outDir, text)
		// A request the agents can't map to a field changes nothing, so the design never settles again: move on.
		changeTimer = setTimeout(nextChange, opts.changeTimeoutMs ?? CHANGE_TIMEOUT_MS)
	}
	const scripted = changes.length > 0
	const afterSettle = () => {
		if (changeTimer) clearTimeout(changeTimer)
		changeTimer = setTimeout(nextChange, opts.changeDelayMs ?? 0)
	}
	// The scorecard course (tools/drive.ts runScorecardCourse): once per settle, on the settled drive (a gyro-less encoder
	// rover's that passed), unless that drive already has one. One at a time, in the background; the run waits for it
	// before its report. About 1-2 min of QEMU per accepted change, not per rebuild.
	let scoring: Promise<void> | null = null
	const scoreSettled = () => {
		const d = state.artifacts.drive
		if (opts.noScorecard || opts.noHardware || scoring || !env.pio || !env.python || !wantsScorecard(d) || existsSync(join(d.dir, SCORECARD_FILE))) return
		if (!existsSync(join(d.dir, "fw")) || !existsSync(join(d.dir, "spec.json"))) return
		const machine = mcuProfileOf(state.contract.snapshot().values.parts)?.sim.machine ?? "esp32c3"
		scoring = runScorecardCourse({ root: env.root, python: env.python, pio: env.pio, fwDir: join(d.dir, "fw"), spec: JSON.parse(readFileSync(join(d.dir, "spec.json"), "utf8")), outDir: d.dir, machine }, d)
			.then((sc) => console.log(`bringup: scorecard for drive rev ${sc.revision}: go-to ${sc.goto.missMm ?? "?"} mm, lap ${sc.lap.missMm ?? "?"} mm`))
			.catch((e) => console.warn(`bringup: the scorecard course didn't run: ${e instanceof Error ? e.message : e}`))
			.finally(() => {
				scoring = null
				// A settle that came while this one drove: its drive gets its own course now.
				if ((latest as Settlement | null)?.settled) scoreSettled()
			})
	}
	const onSettled = (s: Settlement) => {
		if (s.settled) scoreSettled()
		const first = latest === null
		latest = s
		if (opts.bench || scripted || opts.stay) writeOutputs(s.settled)
		if (first) resolveSettled(s)
		if (!scripted) return
		if (first && !changesMayStart(s, state.review.round)) {
			console.warn("bringup: the design never got consistent, so the scripted change requests are not sent")
			changes.length = 0
			return nextChange()
		}
		afterSettle()
	}

	joinRuntime(createChangeDesk())
	joinRuntime(createConsistencyParticipant({ quietMs: 1500, maxRevisions: opts.maxRevisions ?? MAX_REVISIONS, keepRunning: Boolean(opts.bench) || scripted || Boolean(opts.stay), onSettled }))
	let bench: Bench | null = null
	if (opts.bench) {
		bench = createBench({ ...(await opts.bench.open()), ...opts.bench.timings })
		joinRuntime(bench)
	}
	// One PlatformIO build at a time: two at once (the app firmware's and FluidNC's) share ~/.platformio's package handling,
	// and the second failed installing its libraries (TMCStepper) before compiling anything (the CNC's FluidNC mock, 28
	// Nov 2026: 7.8 s; alone it installs and builds). Every builder whose tools include pio (BUILDER_TOOLS) takes this lock.
	const pioLock = new BuildLock()
	const lockFor = (kind: string) => (BUILDER_TOOLS[kind]?.includes("pio") ? pioLock : undefined)
	const real = { board: () => createBoardBuilder(env, lockFor("board")), enclosure: () => createEnclosureBuilder(env, lockFor("enclosure")), firmware: () => createFirmwareBuilder(env, lockFor("firmware")), testkit: () => createTestkitBuilder(env, lockFor("testkit")), chassis: () => createChassisBuilder(env, lockFor("chassis")), drive: () => createDriveBuilder(env, lockFor("drive")), arm: () => createArmBuilder(env, lockFor("arm")), armsim: () => createArmSimBuilder(env, lockFor("armsim")), cncsim: () => createCncSimBuilder(env, lockFor("cncsim")), machinefw: () => createMachineFwBuilder(env, lockFor("machinefw")) }
	const stubbed = opts.noHardware ? Object.keys(real) : opts.stubMissing ? missingBuilders(env) : []
	const builders = [...Object.entries(real).filter(([k]) => !stubbed.includes(k)).map(([, make]) => make()), ...(stubbed.length ? createStubBuilders(undefined, stubbed) : [])]
	for (const b of builders) joinRuntime(b)
	// A run that stays up syncs edits to its generated files back into the design (runner/file-sync.ts).
	const files = opts.stay || opts.bench ? createFileSync({ outDir: opts.outDir }) : null
	if (files) joinRuntime(files)
	// Once a folder is linked, it is the one place edits sync from: the per-revision watcher above stops.
	const linked = opts.stay || opts.bench ? createLinkedSync({ outDir: opts.outDir, linkDir: opts.link, onAttach: () => files?.close() }) : null
	if (linked) joinRuntime(linked)
	// Boots each new compiled firmware in QEMU when it is installed; never holds up settling.
	const emulator = emulatorEnabled(env, opts.noHardware ?? false) ? createEmulatorCheck(env) : null
	if (emulator) joinRuntime(emulator)
	joinRuntime(createGroundingCheck(env, library))
	const bom = createBomWriter({ root: env.root, fetch: opts.bomFetch, live: !opts.mock || opts.bomFetch !== undefined, library })
	state.pricing = { live: !opts.mock || opts.bomFetch !== undefined, fetch: opts.bomFetch }
	// Today's ECB rates in a live run (cached for the day; offline, the dated fallback table): every converted price says
	// which (tools/fx.ts).
	setRates(state.pricing.live ? await ecbRates({ fetch: opts.bomFetch }) : FALLBACK_RATES)
	joinRuntime(bom)
	createArchitectAgent({ mock: opts.mock })
	createPartsAgent({ mock: opts.mock, library })
	createMlAgent({ mock: opts.mock })
	createTestAgent({ mock: opts.mock })
	createCaseAgent({ mock: opts.mock })
	// Joins every run; it wakes only when motion targets make the design a robot.
	createMechanicsAgent({ mock: opts.mock })
	createConnectivityAgent({ mock: opts.mock })
	createFirmwareReviewer({ mock: opts.mock })
	if (state.review.enabled) createBriefReviewer({ mock: opts.mock, env })
	const engineer = createEngineer()
	joinRuntime(engineer)
	// Pause, edit, verify, resume; pause, stop or redo one agent (runner/steer.ts), from <outDir>/steer.jsonl.
	const steerDesk = createSteerDesk({ outDir: opts.outDir, tools: opts.noHardware ? null : steerTools(env) })
	joinRuntime(steerDesk)

	if (library && found) announceLibrary(library, found.found, engineer.getId())
	emit(makeEvent("run.started", engineer.getId(), { review: state.review.enabled, engineerApproval: state.engineerApproval, noHardware: opts.noHardware ?? false, bench: Boolean(opts.bench), stay: Boolean(opts.stay), mock: opts.mock }), engineer.getId())
	if (opts.seed) {
		// The continued design as its fields' changes, so every builder builds it and the checks look at it; no agent is
		// asked to draft it again.
		const s = state.contract.snapshot()
		const reason = `continued from ${opts.seed.from} at revision ${s.revision}`
		for (const field of Object.keys(s.values) as FieldName[])
			emit(makeEvent("contract.changed", engineer.getId(), { field, version: s.versions[field], revision: s.revision, by: OWNERS[field], reason, after: s.values[field] }), engineer.getId())
	} else sendMessage(opts.brief, engineer.getId())
	// Mid-run change requests (tsx src/request.ts, MCP request_change) arrive as further engineer messages.
	let requestCount = 0
	const requests = watchRequests(opts.outDir, (r) => {
		const request = { id: `req-${++requestCount}`, text: r.text, ...(r.source ? { source: r.source } : {}) }
		emit(makeEvent("change.requested", engineer.getId(), request), engineer.getId())
		// A system of boards hands this board its links (docs/system.md): the integrator owns the field, so it is written
		// as it is, and this board's own agents follow it through the checks it wakes, like any other change.
		if (r.links || r.assembly) {
			const handed: [FieldName, unknown][] = []
			if (r.links) handed.push(["links", r.links])
			if (r.assembly) handed.push(["assembly", r.assembly])
			for (const [field, value] of handed) {
				const before = state.contract.get(field) ?? null
				const result = state.contract.propose({ field, value, by: "integrator", baseVersion: state.contract.version(field) } as never)
				if (result.status === "applied") emit(makeEvent("contract.changed", engineer.getId(), { field, version: result.version, revision: result.revision, by: "integrator", reason: r.text, before, after: value, cause: { kind: "request", id: request.id, text: r.text } }), engineer.getId())
				else if (result.status !== "unchanged") console.error(`[system] ${field} not applied: ${JSON.stringify(result)}`)
			}
			return
		}
		state.currentRequest = request
		sendMessage(r.text, engineer.getId())
	})
	// The engineer's Approve/Reject votes on held changes (dashboard, or appended by hand).
	const decisions = watchDecisions(opts.outDir, (d) => engineer.decide(d))

	const timeoutMs = runTimeoutMs(opts)
	// An explicit timeout (tests, a system's board runs) is exact; otherwise a build in flight at the cap is waited for.
	const graceMs = opts.timeoutMs !== undefined ? 0 : buildGraceMs()
	const deadline = runDeadline(timeoutMs, graceMs, () => [...buildsInFlight.keys()], (kinds) => console.log(`bringup: the run's ${Math.round(timeoutMs / 60_000)} min are up while the ${kinds.join(" and ")} build${kinds.length > 1 ? "s are" : " is"} still running: waiting for ${kinds.length > 1 ? "them" : "it"}, up to ${Math.round(graceMs / 60_000)} min more`)).then((): Settlement => ({ settled: false, revision: state.contract.revision }))
	const outcome = await Promise.race([settledPromise, deadline, limitHit])
	// Scripted changes, until the last one has settled or the run's time is up.
	if (scripted) await Promise.race([allChanged, deadline])
	if (changeTimer) clearTimeout(changeTimer)
	// Bring-up: change requests keep arriving and the bench keeps flashing until the engineer stops the run.
	if (opts.bench) await opts.bench.until
	// A run that stays up: change requests keep arriving and re-settling the design until it is stopped.
	if (opts.stay) await opts.stay.until
	// The page closes its composer on this: nobody is taking change requests any more.
	files?.close()
	linked?.close()
	steerDesk.close()
	emit(makeEvent("run.ended", engineer.getId(), { settled: (latest as Settlement | null)?.settled ?? outcome.settled, revision: state.contract.revision, ...(state.needsYou && !((latest as Settlement | null)?.settled ?? outcome.settled) ? { needsYou: state.needsYou } : {}) }), engineer.getId())
	requests.close()
	decisions.close()
	await bench?.close()
	await cloud?.end()
	// The design has settled; give a boot that is still running a moment to finish, so the report can include it.
	await Promise.all([emulator?.whenIdle(EMULATOR_GRACE_MS), bom.whenIdle(BOM_GRACE_MS)])
	// The scorecard course still driving: its lap and go-to belong in this run's files.
	await scoring
	// A robot's ROS 2 package, tested on mock hardware and on its own firmware in QEMU (src/ros/after-run.ts).
	await rosAfterRun(env, opts.outDir, state.contract.snapshot(), state.artifacts)
	const settled = (latest as Settlement | null)?.settled ?? outcome.settled
	const reportPath = writeOutputs(settled)
	// The report and fab/ are written after the settle's commit on a run that ends: the last settled revision once more.
	await history.finalCommit()
	return {
		settled,
		outDir: opts.outDir,
		revision: state.contract.revision,
		// The ones that hold the design; the report lists the warnings too.
		violations: blocking(checkConsistency(state.contract.snapshot(), state.artifacts, readBrief(opts.outDir), { library: state.library })),
		held: settled ? [] : heldBy(state),
		...(state.needsYou && !settled ? { needsYou: state.needsYou } : {}),
		reportPath,
	}
}
