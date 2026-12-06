import { afterEach, test } from "node:test"
import { createHuman, SemanticEvent } from "@mozaik-ai/core"
import assert from "node:assert/strict"
import { BringupState, emit, join, startRuntime } from "../src/runtime.ts"
import { BUILD_REQUIRES, createBuilder } from "../src/agents/builders.ts"
import { createConsistencyParticipant, FROZEN_REASON } from "../src/agents/consistency.ts"
import { createChangeDesk } from "../src/change-control.ts"
import { makeEvent } from "../src/events.ts"
import { CORE_FIELDS, type ContractValues, type FieldName } from "../src/contract/types.ts"
import { fixtureArtifacts, fixtureContract } from "./fixture.ts"
import { recorder, tempDir, waitFor } from "./helpers.ts"

afterEach(() => new Promise((r) => setTimeout(r, 100)))

function setup(opts: { maxRevisions?: number; breakFirmware?: boolean; requires?: boolean; keepRunning?: boolean } = {}) {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: { settled: boolean; revision: number }[] = []
	join(createConsistencyParticipant({ quietMs: 50, maxRevisions: opts.maxRevisions ?? 25, keepRunning: opts.keepRunning, onSettled: (r) => settled.push(r) }))
	const a = fixtureArtifacts()
	if (opts.breakFirmware) a.firmware!.pins.I2C_SDA = 7
	const requires = (kind: keyof typeof BUILD_REQUIRES) => (opts.requires ? { requires: BUILD_REQUIRES[kind] } : {})
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], ...requires("board"), build: async ({ revision }) => ({ ...a.board!, revision }) }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], ...requires("enclosure"), build: async ({ revision }) => ({ ...a.enclosure!, revision }) }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], ...requires("firmware"), build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const write = (field: FieldName, value: unknown) => {
		const r = state.contract.propose({ field, value: value as ContractValues[FieldName], by: field === "parts" || field === "cost" ? "parts" : "architect", baseVersion: state.contract.version(field) })
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by: "architect" }), desk.getId())
	}
	const writeAll = () => {
		const v = fixtureContract().values
		for (const f of CORE_FIELDS) write(f, v[f])
		// Priced, as the parts agent does once the parts are in (pricing is mandatory in every design run).
		write("cost", v.cost)
	}
	return { state, events, settled, write, writeAll }
}

test("settles once every artifact is current and consistent", async () => {
	const t = setup()
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	assert.deepEqual(t.settled, [{ settled: true, revision: 7 }])
	assert.ok(t.events.some((e) => e.type === "design.settled"))
})

test("reports an unsettled design when it is quiet but inconsistent", async () => {
	const t = setup({ breakFirmware: true })
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	assert.equal(t.settled[0].settled, false)
	const checked = t.events.filter((e) => e.type === "consistency.checked").at(-1)!.payload as { violations: { kind: string }[] }
	assert.deepEqual(checked.violations.map((v) => v.kind), ["pin-mismatch"])
})

test("does not settle while a change request is open", async () => {
	const t = setup()
	t.state.approvals.open("pins", "firmware")
	t.writeAll()
	await new Promise((r) => setTimeout(r, 300))
	assert.deepEqual(t.settled, [])
})

test("stops after too many revisions: the contract freezes, the builds of the last revision finish, then it ends", async () => {
	const t = setup({ maxRevisions: 3 })
	const v = fixtureContract().values
	const refused: string[] = []
	for (const f of CORE_FIELDS) {
		try {
			t.write(f, v[f])
		} catch (e) {
			refused.push(f)
		}
	}
	// Revision 4 crossed the cap of 3: every later write is refused with the reason.
	assert.ok(refused.length > 0, "writes after the cap were taken")
	assert.equal(t.state.contract.revision, 4)
	const r = t.state.contract.propose({ field: "outline", value: { widthMm: 70, heightMm: 30, thicknessMm: 1.6 }, by: "architect", baseVersion: t.state.contract.version("outline") })
	assert.deepEqual(r, { status: "invalid", reason: FROZEN_REASON })
	await waitFor(() => t.settled.length > 0)
	assert.equal(t.settled[0].settled, false)
	// The violations seen while draining wake no agent.
	assert.ok(t.events.some((e) => e.type === "consistency.checked" && (e as { payload?: { draining?: boolean } }).payload?.draining === true))
})

test("does not settle until the grounding check has grounded the current parts and pins", async () => {
	const t = setup()
	t.state.groundingEnabled = true
	t.writeAll()
	await new Promise((r) => setTimeout(r, 300))
	assert.deepEqual(t.settled, [])
	t.state.groundedVersions = { parts: t.state.contract.version("parts"), pins: t.state.contract.version("pins") }
	// Any event re-runs the settle check; a real (different) outline write provides one.
	t.write("outline", { widthMm: 50, heightMm: 32, thicknessMm: 1.6 })
	await waitFor(() => t.settled.length > 0)
})

test("the revision budget restarts when a design reaches review", async () => {
	const t = setup({ maxRevisions: 8 })
	t.state.review.enabled = true
	t.writeAll()
	await waitFor(() => t.events.some((e) => e.type === "design.ready"))
	// A fix round after review: 4 more revisions would pass the absolute budget (6 + 4 > 8) but stay within it per round.
	// Requirements feed no builder or check, so the design stays consistent and only the budget is tested.
	for (const n of [1, 2, 3, 4]) t.write("requirements", { summary: `fix round ${n}`, peripherals: [], batteryLifeDays: 180 })
	await new Promise((r) => setTimeout(r, 200))
	assert.deepEqual(t.settled, [], "settled early on the absolute revision count")
})

test("waiting builders still settle once every field exists", async () => {
	const t = setup({ requires: true })
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	assert.deepEqual(t.settled, [{ settled: true, revision: 7 }])
	assert.ok(!t.events.some((e) => e.type === "artifact.failed"))
})

test("a quiet design missing a required field settles unsettled and names the field", async () => {
	const t = setup({ requires: true })
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) if (f !== "pins") t.write(f, v[f])
	await waitFor(() => t.settled.length > 0)
	assert.deepEqual(t.settled, [{ settled: false, revision: 5 }])
	assert.match(t.state.artifactFailures.board ?? "", /pins/)
	assert.match(t.state.artifactFailures.firmware ?? "", /pins/)
	assert.equal(t.state.artifactFailures.enclosure, undefined, "the enclosure has its inputs and was built")
	assert.ok(!t.events.some((e) => e.type === "artifact.failed"), "waiting is not a failed build")
})

test("a missing field does not end the run while an agent is still mid-turn", async () => {
	const t = setup({ requires: true })
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) if (f !== "pins") t.write(f, v[f])
	// An agent loop that has started and not answered yet (it may still write the pins).
	const agent = createHuman({ name: "architect-stand-in", capabilities: [], handlers: [] })
	join(agent)
	emit(SemanticEvent.create("message_received.started", agent.getId(), {}), agent.getId())
	await new Promise((r) => setTimeout(r, 300))
	assert.deepEqual(t.settled, [])
})

test("MAX_REVISIONS still ends a run with waiting builders", async () => {
	const t = setup({ requires: true, maxRevisions: 3 })
	const v = fixtureContract().values
	for (const f of ["requirements", "outline", "connectors", "rails"] as const) t.write(f, v[f])
	await waitFor(() => t.settled.length > 0)
	assert.equal(t.settled[0].settled, false)
})

test("a settled design stays settled when nothing changes, without keepRunning even after a change", async () => {
	const t = setup()
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	t.write("outline", { widthMm: 60, heightMm: 30, thicknessMm: 1.6 })
	await new Promise((r) => setTimeout(r, 300))
	assert.equal(t.settled.length, 1)
})

test("with keepRunning, a change after settling un-settles the design and it settles again at the new revision", async () => {
	const t = setup({ keepRunning: true })
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	await new Promise((r) => setTimeout(r, 200))
	assert.equal(t.settled.length, 1, "quiet: no second settle without a change")
	t.write("requirements", { ...fixtureContract().values.requirements!, summary: "BLE logger, now blue" })
	await waitFor(() => t.settled.length > 1)
	assert.deepEqual(t.settled, [{ settled: true, revision: 7 }, { settled: true, revision: 8 }])
	assert.equal(t.events.filter((e) => e.type === "design.settled").length, 2)
})

test("with keepRunning, a change held for approval after settling keeps the design unsettled until it is decided", async () => {
	const t = setup({ keepRunning: true })
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	const id = t.state.approvals.open("rails", "bench")
	emit(makeEvent("change.proposed", t.events[0].producerId, { proposalId: id, field: "rails", by: "bench", reason: "measured", needsEngineer: false }), t.events[0].producerId)
	await new Promise((r) => setTimeout(r, 300))
	assert.equal(t.settled.length, 1)
	t.state.approvals.resolve(id, { approved: false, by: "architect", reason: "no" })
	emit(makeEvent("change.resolved", t.events[0].producerId, { proposalId: id, approved: false, reason: "no", decidedBy: ["architect"] }), t.events[0].producerId)
	await waitFor(() => t.settled.length > 1)
	assert.equal(t.settled[1].revision, 7)
})

test("a steady stream of bench telemetry does not keep the design from going quiet and settling", async () => {
	const t = setup()
	const stream = setInterval(() => {
		const id = t.state.getParticipants()[0].getId()
		emit(makeEvent("bench.telemetry", id, { revision: null, source: "fake", samples: [{ at: Date.now(), mA: 6 }] }), id)
	}, 10)
	try {
		t.writeAll()
		await waitFor(() => t.settled.length > 0)
	} finally {
		clearInterval(stream)
	}
	assert.equal(t.settled[0].settled, true)
})

test("every revision's contract is kept as contracts/rev-N.json, so diffs can be shown after the fact", async () => {
	const { existsSync, readFileSync } = await import("node:fs")
	const { join: path } = await import("node:path")
	const t = setup()
	t.writeAll()
	await waitFor(() => t.settled.length > 0)
	for (let rev = 1; rev <= 6; rev++) {
		const file = path(t.state.outDir, "contracts", `rev-${rev}.json`)
		assert.ok(existsSync(file), file)
		assert.equal(JSON.parse(readFileSync(file, "utf8")).revision, rev)
	}
	const rev5 = JSON.parse(readFileSync(path(t.state.outDir, "contracts", "rev-5.json"), "utf8"))
	assert.equal(rev5.versions.pins, 0, "rev 5 is before the pins were written")
})

// A robot drafts its drive, chassis, driver and connectors after the board (real rover run 2, 15 Nov): 40 revisions.
test("a robot (motion set) gets the robot revision budget, not the board's", async () => {
	const { ROVER_MOTION } = await import("../src/inference/scripts.ts")
	const t = setup({ maxRevisions: 3 })
	t.write("motion", ROVER_MOTION)
	t.writeAll()
	await new Promise((r) => setTimeout(r, 300))
	// The board's cap would stop it at revision 4; a robot runs on (it may still end unsettled for other reasons:
	// this harness has no chassis or drive builder).
	assert.ok(t.settled.every((x) => x.revision > 4), JSON.stringify(t.settled))
})

test("quiet with a violation still open: its owners are reminded twice, then the run ends unsettled", async () => {
	const t = setup({ breakFirmware: true })
	t.writeAll()
	await waitFor(() => t.settled.length > 0, 10_000)
	assert.equal(t.settled[0].settled, false)
	const reports = t.events.filter((e) => e.type === "consistency.checked" && ((e.payload as { violations: { kind: string }[] }).violations ?? []).some((v) => v.kind === "pin-mismatch"))
	const last = reports.at(-1)!.payload as { revision: number }
	// The final revision's report went out three times: once, then REMIND_ROUNDS (2) reminders.
	assert.ok(reports.filter((e) => (e.payload as { revision: number }).revision === last.revision).length >= 3)
})
