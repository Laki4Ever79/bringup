import { SemanticEvent } from "@mozaik-ai/core"
import type { PartNeed } from "./learn/types.ts"
import type { Violation } from "./contract/consistency.ts"
import type { GroundingFinding } from "./contract/grounding.ts"
import type { DrcSummary } from "./tools/drc.ts"
import type { AgentRole, FieldName } from "./contract/types.ts"

export type ArtifactKind = "board" | "enclosure" | "firmware" | "testkit" | "chassis" | "drive" | "arm" | "armsim" | "cncsim" | "machinefw"

export interface ReviewFinding {
	severity: "blocker" | "major" | "minor"
	fields: FieldName[]
	issue: string
	suggestion: string
}

export type ReviewVerdict = "pass" | "fail"

// "fake" and "replay" are badged on the dashboard and never propose to the contract.
export type BenchSourceName = "real" | "fake" | "replay"

// One point of the bench's live stream: a meter sample (mA) or a DUT telemetry line (IMU, tilt, LED).
export interface BenchSample {
	at: number
	mA?: number
	ax?: number
	ay?: number
	az?: number
	tilt?: number
	tC?: number
	led?: number
	// 1 while the board is being shaken (firmware fcb507c): its LED then blinks red, else green.
	shake?: number
}

export interface BenchCheck {
	name: "boot" | "imu" | "led" | "blink" | "battery"
	pass: boolean
	detail: string
	// Not checked because the part isn't on this bench (a bare S3 has no IMU): neutral, never a failure.
	skipped?: true
}

// What woke the agent whose write this is: the turn's trigger (src/agents/common.ts startTurn), or for a held
// change the approval it was written under.
export interface FileSource {
	kind: "file"
	path: string
	revision: number
	items: string[]
}

export type Cause =
	| { kind: "brief" }
	| { kind: "request"; id: string; text: string }
	| { kind: "violation"; revision: number; items: { kind: string; message: string }[] }
	| { kind: "grounding"; revision: number; items: { kind: string; partRef: string; detail: string }[] }
	| { kind: "review"; revision: number; items: { severity: string; fields: string[]; issue: string }[] }
	| { kind: "build-failed"; artifact: string; revision: number; error: string }
	| { kind: "field-changed"; fields: string[] }
	| { kind: "approval"; proposalId: string; approvedBy: string[]; reason: string }
	| { kind: "measurement"; revision: number; detail: string }

export interface Payloads {
	// The run's options, first thing, so a dashboard can show what is switched off.
	"run.started": { review: boolean; engineerApproval: boolean; noHardware: boolean; bench: boolean; stay?: boolean; mock?: boolean }
	// Once per run, when a team's part library (oposum-library/) was found: where, at which git commit, and how it read.
	// found: which of --library, the brief's folder, the cwd or the run's out folder located it.
	"library.used": { dir: string; commit: string | null; dirty: boolean; preferred: number; banned: number; problems: number; problemList: { file: string; line: number; why: string }[]; found: "flag" | "brief" | "cwd" | "out" }
	"run.ended": { settled: boolean; revision: number; needsYou?: string }
	// An engineer change request (requests.jsonl, line N = req-N) as it is forwarded to the agents.
	// source: the request came from a saved file (runner/file-sync.ts): its path in the out dir, the contract revision
	// it was generated at, and the mapped differences.
	"change.requested": { id: string; text: string; source?: FileSource }
	// A saved file that did not become a change request: an edit with no contract field, or a save against an older
	// revision than the design is at. Never dropped silently.
	// A drift entry (runner/drift.ts) settled by an action: reverted to the generated file, or adopted as request requestId.
	"drift.resolved": { id: string; status: "adopted" | "reverted"; requestId?: string }
	// A linked git working copy (runner/linked.ts): attached, and each settled revision committed there.
	"linked.attached": { dir: string }
	"linked.committed": { commit: string; revision: number; subject: string; files: string[] }
	"file.drift": { path: string; savedRevision: number; designRevision: number; reason: "not-in-contract" | "stale"; items: string[]; message: string }
	// reason, before, after and cause: why the field changed (older traces have only field, version, revision, by).
	"contract.changed": { field: FieldName; version: number; revision: number; by: AgentRole; reason?: string; before?: unknown; after?: unknown; cause?: Cause }
	// warning: what the change does beyond its field, shown to the engineer who must confirm it (a case change that
	// changes the PCB, contract/case.ts boardChangeWarning).
	"change.proposed": { proposalId: string; field: FieldName; by: AgentRole; reason: string; needsEngineer: boolean; warning?: string; predicted?: string[] }
	// A change to another agent's field that the checks refused before its owner was asked: it would raise a violation
	// in the owner's own care (src/contract/predict.ts).
	"change.refused": { field: FieldName; by: AgentRole; owner: AgentRole; reason: string }
	// The final outcome of a held change (votes are change.decided), timeouts included.
	"change.resolved": { proposalId: string; approved: boolean; reason: string; decidedBy: string[] }
	"change.decided": { proposalId: string; approved: boolean; by: AgentRole; reason: string }
	// drc: the board build's KiCad DRC against the fab's rules, when it ran.
	// skipped: the design has no such artifact (no case: requirements.enclosure "none" or "own"); nothing was built.
	"artifact.ready": { kind: ArtifactKind; revision: number; drc?: DrcSummary; skipped?: string; ms?: number; waitMs?: number }
	"artifact.failed": { kind: ArtifactKind; revision: number; error: string; ms?: number; waitMs?: number }
	// The newest compiled firmware booted in Espressif's QEMU (agents/emulator.ts). bootRevision is the contract
	// revision the firmware printed on serial, null if it never got that far. Not an artifact: it never blocks settling.
	// backend: which simulator ran it (Espressif's QEMU boots it; Wokwi, on demand, is reported in simulation.json).
	"firmware.booted": { revision: number; booted: boolean; bootRevision: number | null; serialTail: string; backend?: "qemu" | "wokwi" | "renode" }
	// draining: the revision budget is spent, the contract takes no more changes and the builds are finishing; the
	// violations are recorded for the report and the dashboard, and wake no agent.
	"consistency.checked": { revision: number; violations: Violation[]; draining?: boolean }
	"grounding.checked": { revision: number; findings: GroundingFinding[] }
	// The design is consistent and quiet; the brief reviewer judges it before it settles.
	"design.ready": { revision: number; round: number }
	"review.completed": { revision: number; verdict: ReviewVerdict; findings: ReviewFinding[] }
	// needsYou: it ended unsettled because it needs a person (a loop the one try didn't break, the --max-cost cap): what
	// to decide, in plain words.
	"design.settled": { revision: number; settled: boolean; needsYou?: string }
	// The one try to break a loop (agents/loops.ts): the "loop" violation the owners get in the consistency report.
	"consistency.loop": { revision: number; loop: "flip-flop" | "stall"; violation: Violation }
	// The run's history (src/runner/history-repo.ts): a settled revision committed into <out>/history, or why not ("no git",
	// once per run; "nothing changed"; "failed: <why>"). History never fails a run.
	"history.committed": { revision: number; sha: string }
	"history.skipped": { revision: number; why: string }
	"agent.halted": { agentId: string; error: string }
	// Steering (runner/steer.ts): the engineer paused the run, or resumed it with the edits it applied (each sent as an
	// engineer change, edit-N, like a typed request).
	"run.paused": { at: string }
	"run.resumed": { at: string; applied: { id: string; requestId: string; summary: string; decision?: "mine" | "fix" }[]; dropped: string[] }
	// One agent or builder paused, resumed, stopped (its step in flight ends at its next step) or redone (its last step
	// runs again).
	"agent.steered": { agent: string; action: "pause" | "resume" | "stop" | "redo" }
	// An edit made while paused, checked: ok, or what it breaks and whether a fix is suggested.
	"edit.verified": { id: string; ok: boolean; broke: string[]; fix: string | null }
	// The live hardware bench (agents/bench.ts, docs/design/bench.md). Post-settle: none of these hold up settling.
	"bench.connected": { source: BenchSourceName; ports: { dut: string | null; fixture: string | null; telemetry: string | null }; meter: boolean }
	"bench.flashing": { revision: number; stage: "build" | "connect" | "write" | "boot"; pct: number }
	// The bench needs the person at the desk (factory firmware: hold BOOT, tap RST; or a silent new firmware: tap RST),
	// then whether they did it ("done") or nobody did within the bridge's 180 s ("timeout").
	"bench.instruction": { revision: number | null; action: string; text: string; state: "waiting" | "done" | "timeout" }
	"bench.flashed": { revision: number; ok: boolean; stage?: string; ms: number; error?: string; simulated?: boolean }
	// Batched every 250 ms; revision is the firmware revision the board last booted (null before a boot).
	"bench.telemetry": { revision: number | null; source: BenchSourceName; samples: BenchSample[] }
	// rail is null when no single rail can be the one that feeds the MCU; the bench then proposes nothing.
	"bench.measured": {
		revision: number
		rail: string | null
		cycles: number
		awakeMs: number
		chargeUc: number
		floorMa: number
		averageMa: number
		estimateMa: number | null
		sleepUa: number
		source: BenchSourceName
		// Battery life with the measured average in place of the rail's, and what it is computed from.
		days: number | null
		targetDays: number | null
		capacityMah: number | null
		regulatorIqUa: number
	}
	// The LED periods measured from live telemetry (bench/blink.ts) against the contract's behavior; null: not enough
	// clean toggles (tiltBlinkMs: the board was never tilted past expected.tiltDeg).
	"bench.blink": { revision: number; source: BenchSourceName; blinkMs: number | null; tiltBlinkMs: number | null; expected: { blinkMs: number; tiltBlinkMs: number; tiltDeg: number }; pass: boolean; detail: string }
	"bench.verdict": { revision: number; pass: boolean; source: BenchSourceName; checks: BenchCheck[] }
	// The part learner at plan time (src/learn/runtime.ts): a part the plan needs, and what came of learning it.
	"part.needed": { need: PartNeed }
	"part.learned": { need: string; mpn: string; reused: boolean }
	"part.unavailable": { need: string; reasons: { mpn: string; reason: string }[] }
	// What an agent is doing right now, from Mozaik's loop events (agents/activity.ts). For the dashboard lanes.
	"agent.activity": {
		agentId: string
		role: AgentRole
		name: string
		phase: "turn" | "thinking" | "tool" | "tool-result" | "answer" | "held" | "released"
		text: string
		at: string
	}
}

export type EventType = keyof Payloads

export function makeEvent<T extends EventType>(type: T, producerId: string, payload: Payloads[T]): SemanticEvent<T, Payloads[T]> {
	return SemanticEvent.create(type, producerId, payload)
}

// Narrowing helper for situation specifications.
export function isEvent<T extends EventType>(event: SemanticEvent, type: T): event is SemanticEvent<T, Payloads[T]> {
	return event.type === type
}
