import { resolveProvider } from "./inference/providers.ts"
import type { ArtifactKind } from "./events.ts"
import {
	defineRuntime,
	RuntimeState,
	type InferenceInput,
	type InferenceRunnerConfig,
	type InterceptionHandler,
	type Participant,
	type SemanticEvent,
} from "@mozaik-ai/core"
import { ApprovalRegistry } from "./approvals.ts"
import type { Artifacts } from "./contract/consistency.ts"
import { DesignContract } from "./contract/contract.ts"
import type { GroundingFinding } from "./contract/grounding.ts"
import type { LibraryContext } from "./contract/library-check.ts"
import type { AgentRole, FieldName } from "./contract/types.ts"
import { makeEvent, type ReviewFinding, type ReviewVerdict } from "./events.ts"
import { Outbox } from "./outbox.ts"
import { Steering } from "./runner/steer.ts"
import { SteerGate } from "./runner/steer-gate.ts"

// How long an owner has to decide a held change: 2 min, 5 on the Claude subscription, whose turns take about 20 s each
// (its second rover run, 15 Nov: two proposals timed out undecided and the run ended with their violations open).
export const APPROVAL_TIMEOUT_MS = resolveProvider()?.protocol === "claude-code" ? 300_000 : 120_000

export class BringupState extends RuntimeState {
	readonly contract = new DesignContract()
	// Why the run stopped before its design could settle (the model provider's limit), or null.
	stopped: string | null = null
	// Ends the run now with a reason (run.ts sets it): an agent that halted twice (common.ts), like the provider's limit.
	onStop: ((reason: string) => void) | null = null
	// The run stopped unsettled because it needs a person (agents/loops.ts: a loop the one try didn't break; run.ts: the
	// --max-cost cap), in plain words; null otherwise. The consistency participant sets onNeedsYou: it ends the run so.
	needsYou: string | null = null
	// sticky: it stays for the run (the --max-cost stop): a change request is answered with it, not run.
	onNeedsYou: ((summary: string, sticky?: boolean) => void) | null = null
	// One line per loop the run stopped on, for the report (agents/loops.ts loopLine: grep "^Loop: ").
	readonly loops: string[] = []
	// How many times each agent halted in this run (common.ts: restarted once, then the run ends).
	halts = new Map<string, number>()
	readonly artifacts: Artifacts = {}
	// Per artifact: the versions of its input fields it was last built from.
	readonly artifactInputs: Partial<Record<ArtifactKind, Partial<Record<FieldName, number>>>> = {}
	// Per artifact with derived inputs (builders.ts BUILD_DERIVED): the key it was last built from, and how to compute it
	// now. A derived change alone (the CNC drivers' context from the cnc field) left the board "current" and the run
	// ended on the board built before it (CNC mock 10, 26 Nov 2026).
	readonly artifactDerived: Partial<Record<ArtifactKind, { built: string; now: () => string }>> = {}
	readonly roles = new Map<string, AgentRole>()
	readonly approvals = new ApprovalRegistry()
	// The engineer request being forwarded right now (run.ts), so the turn it starts can name it as its cause.
	currentRequest: { id: string; text: string } | null = null
	// When on, every held change also needs the human engineer's approval (dashboard or decisions.jsonl).
	engineerApproval = false
	engineerTimeoutMs = 600_000
	// Set by the grounding check: settling then waits until it has grounded the current parts and pins.
	groundingEnabled = false
	groundedVersions: { parts: number; pins: number } | null = null
	// Per artifact: the error of its last build, if that build failed.
	readonly artifactFailures: Partial<Record<ArtifactKind, string>> = {}
	// The run's team part library and its catalog (run.ts), for the library checks (contract/library-check.ts); null
	// without one.
	library: LibraryContext | null = null
	// How the design's cost is priced (src/tools/cost.ts): the shops' own pages in a live run, the catalog's dated
	// listed prices in a mock run (run.ts sets it as the BOM's).
	pricing: { live: boolean; fetch?: typeof fetch } = { live: false }
	// The grounding check's latest findings: part pins and pin assignments that no datasheet source backs.
	groundingFindings: GroundingFinding[] = []
	// The brief review gate (set up by runDesign). round counts reviews started; results holds each verdict.
	review: {
		enabled: boolean
		maxRounds: number
		round: number
		results: { revision: number; round: number; verdict: ReviewVerdict; findings: ReviewFinding[] }[]
		missingVerdict: boolean
	} = { enabled: false, maxRounds: 1, round: 0, results: [], missingVerdict: false }

	// Pause, stop and redo, of the run or of one agent (runner/steer.ts).
	readonly steer = new Steering()

	// The built board's fab/bom.csv when it is this revision's board: built from the contract's current inputs, and its
	// latest build didn't fail. A failed build keeps the last good board but records the new inputs (builders.ts), so the
	// cost was checked against a BOM from before U6 was added (rover mock without Freerouting, 8 Dec 2026).
	currentFabBom(): string | undefined {
		const fabDir = this.artifacts.board?.fabDir
		const inputs = this.artifactInputs.board
		const derived = this.artifactDerived.board
		if (!fabDir || !inputs || this.artifactFailures.board !== undefined) return undefined
		if (!Object.entries(inputs).every(([field, version]) => this.contract.version(field as FieldName) === version)) return undefined
		if (derived && derived.now() !== derived.built) return undefined
		return `${fabDir}/bom.csv`
	}

	constructor(
		readonly outDir: string,
		readonly approvalTimeoutMs: number = APPROVAL_TIMEOUT_MS,
	) {
		super()
		this.approvals.holdWhile = () => this.steer.anyHeld()
	}
}

type Runtime = ReturnType<typeof defineRuntime<BringupState>>

let current: Runtime | null = null
let outbox: Outbox | null = null

// A fresh Mozaik runtime per run. defineRuntime() allows one initializeRuntime per closure,
// so each run (and each test) gets its own closure.
export function startRuntime(state: BringupState, inferenceRunnerConfig: InferenceRunnerConfig | undefined, tracePath: string | null): Runtime {
	current = defineRuntime<BringupState>()
	current.initializeRuntime({ state, inferenceRunnerConfig })
	outbox = new Outbox((event, senderId) => current!.sendEvent(event, senderId), tracePath)
	return current
}

function rt(): Runtime {
	if (!current) throw new Error("runtime not started; call startRuntime first")
	return current
}

export function state(): BringupState {
	return rt().resolveRuntime().state
}

export function join(participant: Participant): void {
	rt().join(participant)
}

export function sendMessage(message: string, senderId: string): void {
	rt().sendMessage(message, senderId)
}

export function roleOf(participantId: string): AgentRole | undefined {
	return state().roles.get(participantId)
}

export function getOutbox(): Outbox {
	if (!outbox) throw new Error("outbox not initialized; call startRuntime first")
	return outbox
}

export function emit(event: SemanticEvent, senderId: string): void {
	getOutbox().emit(event, senderId)
}

let haltReporterInstalled = false

// Mozaik 4.1's runLoop does not catch loop errors (issue #114), so a crashed agent looks idle.
// Failures surface as unhandled rejections; report them as agent.halted events instead.
export function safeRunLoop(agentId: string, message: string, input: InferenceInput, handler?: InterceptionHandler, step?: { summary: string; redo: () => void }): void {
	if (!haltReporterInstalled) {
		haltReporterInstalled = true
		process.on("unhandledRejection", (reason) => {
			const error = reason instanceof Error ? reason.message : String(reason)
			console.error("[bringup] agent loop failed:", error)
			const reporter = current ? state().getParticipants()[0] : undefined
			if (reporter) emit(makeEvent("agent.halted", reporter.getId(), { agentId: "unknown", error }), reporter.getId())
		})
	}
	try {
		// Every loop goes through the steering gate: a paused or stopped agent waits or ends at its next step.
		const name = state().getParticipant(agentId)?.getManifest().name ?? agentId
		state().steer.register(name, "agent")
		rt().runLoop(agentId, message, input, new SteerGate(state().steer, name, handler, step))
	} catch (error) {
		emit(makeEvent("agent.halted", agentId, { agentId, error: String(error) }), agentId)
	}
}
