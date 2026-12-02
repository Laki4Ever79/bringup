import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { createHuman } from "@mozaik-ai/core"
import { BringupState, emit, join, startRuntime } from "../src/runtime.ts"
import { createBuilder } from "../src/agents/builders.ts"
import { checkRuns, createConsistencyParticipant, NEEDS_YOU_REASON, type Settlement } from "../src/agents/consistency.ts"
import { recipients } from "../src/agents/recipients.ts"
import { createChangeDesk } from "../src/change-control.ts"
import { isEvent, makeEvent } from "../src/events.ts"
import { CORE_FIELDS, type AgentRole, type ContractValues, type FieldName, type PinAssignment } from "../src/contract/types.ts"
import type { Violation } from "../src/contract/consistency.ts"
import { writeReport } from "../src/report.ts"
import { readFileSync } from "node:fs"
import { fixtureArtifacts, fixtureContract } from "./fixture.ts"
import { recorder, tempDir, waitFor } from "./helpers.ts"

afterEach(() => new Promise((r) => setTimeout(r, 100)))

// A scripted run where two agents undo each other's fix: the architect keeps moving I2C_SDA to GPIO10 (its "fix"), the
// firmware agent keeps moving it back to GPIO8 (the firmware drives it there: pin-mismatch, addressed to it once the
// firmware is rebuilt). heedsLoop: the architect reads the try ("loop", addressed to it) and stops moving it.
function run(o: { heedsLoop: boolean }) {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 80, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	// The board's nets follow the contract's pins, so the only disagreement is the firmware's (it always drives GPIO8).
	const nets = (pins: PinAssignment[]) => ({ ...a.board!.nets, ...Object.fromEntries(pins.map((p) => [p.signal, [`U1.GPIO${p.gpio}`, `${p.partRef}.${p.partPin}`]])) })
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision, snapshot }) => ({ ...a.board!, revision, nets: nets(snapshot.values.pins ?? []) }) }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision }) => ({ ...a.enclosure!, revision }) }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const write = (field: FieldName, value: unknown, by: AgentRole) => {
		const r = state.contract.propose({ field, value: value as ContractValues[FieldName], by, ...(by !== "architect" && field === "pins" ? { approvedBy: "architect" as const } : {}), baseVersion: state.contract.version(field) })
		if (r.status !== "applied") return r.status
		emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by }), desk.getId())
		return r.status
	}
	const sdaOn = (gpio: number) => fixtureContract().values.pins!.map((p) => (p.signal === "I2C_SDA" ? { ...p, gpio } : p))
	let heard = false
	const fixed = new Set<number>()
	join(createHuman({
		name: "agents",
		capabilities: [],
		handlers: [{
			specification: { isSatisfiedBy: () => true } as never,
			processor: {
				apply: ({ event }) => {
					// The firmware agent: a pin-mismatch addressed to it, once per revision, moves SDA back to GPIO8.
					if (isEvent(event, "consistency.checked")) {
						const vs = event.payload.violations as Violation[]
						if (vs.some((v) => v.kind === "loop" && recipients(v).includes("architect"))) heard = true
						if (vs.some((v) => v.kind === "pin-mismatch" && recipients(v).includes("firmware")) && !fixed.has(event.payload.revision)) {
							fixed.add(event.payload.revision)
							setImmediate(() => write("pins", sdaOn(8), "firmware"))
						}
					}
					// The architect: every pins change the firmware agent makes, it moves SDA to GPIO10 again.
					// (After a short turn: the judge's try, from the next deferred check, reaches it first, as a model's turn would.)
					if (isEvent(event, "contract.changed") && event.payload.by === "firmware" && event.payload.field === "pins") setTimeout(() => { if (!(o.heedsLoop && heard)) write("pins", sdaOn(10), "architect") }, 20)
				},
			},
		}],
	}))
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) write(f, v[f], f === "parts" ? "parts" : "architect")
	// The architect's first move.
	write("pins", sdaOn(10), "architect")
	return { state, events, settled }
}

test("two agents undoing each other's fix: one consistency.loop try, then the run stops as needs you, with one Loop line", async () => {
	const t = run({ heedsLoop: false })
	await waitFor(() => t.settled.length > 0, 20_000)
	const loops = t.events.filter((e) => e.type === "consistency.loop")
	assert.equal(loops.length, 1)
	const tried = (loops[0].payload as { violation: Violation }).violation
	assert.equal(tried.kind, "loop")
	assert.deepEqual([...tried.affects].sort(), ["architect", "firmware"])
	assert.match(tried.message, /pin-mismatch on I2C_SDA keeps coming back/)
	assert.equal(t.settled.length, 1)
	assert.equal(t.settled[0].settled, false)
	assert.match(t.settled[0].needsYou ?? "", /pin-mismatch on I2C_SDA keeps coming back: the pins change by firmware .* clears it and the pins change by architect .* brings it back/)
	const ev = t.events.find((e) => e.type === "design.settled")!.payload as { needsYou?: string }
	assert.equal(ev.needsYou, t.settled[0].needsYou)
	// The contract takes no more changes until the engineer asks for one.
	assert.deepEqual(t.state.contract.propose({ field: "pins", value: fixtureContract().values.pins!, by: "architect", baseVersion: t.state.contract.version("pins") }), { status: "invalid", reason: NEEDS_YOU_REASON })
	assert.equal(t.state.loops.length, 1)
	assert.match(t.state.loops[0], /^Loop: pin-mismatch on I2C_SDA: firmware@r\d+ vs architect@r\d+ \(stopped at r\d+\)$/)
	const path = writeReport(t.state.outDir, t.state, { tools: {} } as never, false, { noHardware: true })
	const report = readFileSync(path, "utf8")
	assert.equal(report.split("\n").filter((l) => l.startsWith("Loop: ")).length, 1)
	assert.match(report, /^Status: UNSETTLED — needs you: pin-mismatch on I2C_SDA keeps coming back/m)
})

test("the same loop broken after the one try: the run settles, with no stop and no Loop line", async () => {
	const t = run({ heedsLoop: true })
	await waitFor(() => t.settled.length > 0, 20_000)
	assert.equal(t.events.filter((e) => e.type === "consistency.loop").length, 1)
	assert.deepEqual(t.settled.map((s) => [s.settled, s.needsYou]), [[true, undefined]])
	assert.equal(t.state.loops.length, 0)
	assert.equal(t.state.needsYou, null)
})

test("the --max-cost stop: the run ends unsettled as needs you, with the cap's reason", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 50, onSettled: (s) => settled.push(s) }))
	state.onNeedsYou!("spend cap reached at $1.20 of $1.00")
	await waitFor(() => settled.length > 0)
	assert.deepEqual(settled, [{ settled: false, revision: 0, needsYou: "spend cap reached at $1.20 of $1.00" }])
	assert.equal((events.find((e) => e.type === "design.settled")!.payload as { needsYou?: string }).needsYou, "spend cap reached at $1.20 of $1.00")
})

test("a violation that shows before a revision's rebuild and clears after it (a flicker) never counts: no try", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 80, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision }) => ({ ...a.board!, revision }) }))
	// The case follows the connectors, but slowly: until it is rebuilt, its cutout is where the connector was.
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision, snapshot }) => {
		await new Promise((r) => setTimeout(r, 40))
		return { ...a.enclosure!, revision, cutouts: (snapshot.values.connectors ?? []).map((c) => ({ ref: c.ref, edge: c.edge, offsetMm: c.offsetMm, widthMm: c.widthMm, heightMm: c.heightMm })) }
	} }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const write = (field: FieldName, value: unknown) => {
		const r = state.contract.propose({ field, value: value as ContractValues[FieldName], by: field === "parts" ? "parts" : "architect", baseVersion: state.contract.version(field) })
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by: field === "parts" ? "parts" : "architect" }), desk.getId())
	}
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) write(f, v[f])
	await waitFor(() => state.artifacts.enclosure?.revision === state.contract.revision)
	// The architect moves J1 back and forth, one revision at a time, each after the case has caught up (and before the
	// design goes quiet).
	const flickers = () => events.filter((e) => e.type === "consistency.checked" && (e.payload as { violations: Violation[] }).violations.some((x) => x.kind === "cutout-misaligned")).length
	for (let i = 0; i < 6; i++) {
		write("connectors", v.connectors!.map((c) => ({ ...c, offsetMm: i % 2 ? 15 : 20 })))
		await waitFor(() => state.artifacts.enclosure?.revision === state.contract.revision)
		await new Promise((r) => setTimeout(r, 10))
	}
	assert.deepEqual(settled, [], "still designing")
	assert.ok(flickers() >= 4, `the case's cutout was seen out of place before each rebuild (${flickers()} reports)`)
	assert.equal(events.filter((e) => e.type === "consistency.loop").length, 0)
	assert.equal(state.needsYou, null)
})

test("a spend-cap stop stays for the run: a later change request is answered with it, and the contract stays frozen", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 50, keepRunning: true, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision }) => ({ ...a.board!, revision }) }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision }) => ({ ...a.enclosure!, revision }) }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) {
		const r = state.contract.propose({ field: f, value: v[f] as never, by: f === "parts" ? "parts" : "architect", baseVersion: 0 })
		if (r.status === "applied") emit(makeEvent("contract.changed", desk.getId(), { field: f, version: r.version, revision: r.revision, by: f === "parts" ? "parts" : "architect" }), desk.getId())
	}
	await waitFor(() => settled.length > 0)
	assert.equal(settled[0].settled, true)
	state.onNeedsYou!("spend cap reached at $3.10 of $3.00", true)
	emit(makeEvent("change.requested", desk.getId(), { id: "req-1", text: "make it 40 mm wide" }), desk.getId())
	await waitFor(() => settled.length > 1)
	assert.equal(settled[1].settled, false)
	assert.match(settled[1].needsYou ?? "", /^spend cap reached at \$3\.10 of \$3\.00; this run takes no more changes/)
	assert.equal((events.filter((e) => e.type === "design.settled").at(-1)!.payload as { needsYou?: string }).needsYou, settled[1].needsYou)
	assert.equal(state.contract.propose({ field: "outline", value: { widthMm: 40, heightMm: 30, thicknessMm: 1.6 }, by: "architect", baseVersion: state.contract.version("outline") }).status, "invalid")
})

test("a needs-you stop lets the builds in flight finish before the run ends, as the revision cap does", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 30, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision }) => { await new Promise((r) => setTimeout(r, 300)); return { ...a.board!, revision } } }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision }) => ({ ...a.enclosure!, revision }) }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) {
		const r = state.contract.propose({ field: f, value: v[f] as never, by: f === "parts" ? "parts" : "architect", baseVersion: 0 })
		if (r.status === "applied") emit(makeEvent("contract.changed", desk.getId(), { field: f, version: r.version, revision: r.revision, by: f === "parts" ? "parts" : "architect" }), desk.getId())
	}
	await new Promise((r) => setTimeout(r, 50))
	state.onNeedsYou!("a loop the one try didn't break")
	await waitFor(() => settled.length > 0)
	const types = events.map((e) => e.type)
	assert.ok(types.lastIndexOf("artifact.ready") < types.indexOf("design.settled"), "the board's build finished first")
	assert.equal(state.artifacts.board?.revision, state.contract.revision)
	assert.deepEqual(settled, [{ settled: false, revision: state.contract.revision, needsYou: "a loop the one try didn't break" }])
})

test("a ping-pong on pins is judged every revision through its contract finding, even while the board never catches up", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 400, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	// A board build slower than the agents: every pins change lands before the last one's board is built.
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision }) => { await new Promise((r) => setTimeout(r, 150)); return { ...a.board!, revision } } }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision }) => ({ ...a.enclosure!, revision }) }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision }) }))
	const write = (value: unknown, by: AgentRole) => {
		const r = state.contract.propose({ field: "pins", value: value as ContractValues["pins"], by, ...(by !== "architect" ? { approvedBy: "architect" as const } : {}), baseVersion: state.contract.version("pins") })
		if (r.status === "applied") emit(makeEvent("contract.changed", desk.getId(), { field: "pins", version: r.version, revision: r.revision, by }), desk.getId())
		return r.status
	}
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) {
		const r = state.contract.propose({ field: f, value: v[f] as never, by: f === "parts" ? "parts" : "architect", baseVersion: 0 })
		if (r.status === "applied") emit(makeEvent("contract.changed", desk.getId(), { field: f, version: r.version, revision: r.revision, by: f === "parts" ? "parts" : "architect" }), desk.getId())
	}
	// The architect points SDA at U9 (a part that isn't there: pin-part-missing, a plain contract check); the parts
	// agent points it back at U2. Each move 40 ms after the last, well inside the board's 150 ms build.
	const toU9 = v.pins!.map((p) => (p.signal === "I2C_SDA" ? { ...p, partRef: "U9" } : p))
	for (let i = 0; i < 12 && settled.length === 0; i++) {
		await new Promise((r) => setTimeout(r, 40))
		write(i % 2 ? v.pins : toU9, i % 2 ? "parts" : "architect")
	}
	await waitFor(() => settled.length > 0, 20_000)
	assert.equal(events.filter((e) => e.type === "consistency.loop").length, 1)
	assert.equal(settled[0].settled, false)
	assert.match(settled[0].needsYou ?? "", /pin-part-missing on I2C_SDA, U9 keeps coming back/)
})

test("a burst of revisions is checked in a batch after the handlers return, never inside contract.changed", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	recorder()
	const desk = createChangeDesk()
	join(desk)
	join(createConsistencyParticipant({ quietMs: 50, onSettled: () => {} }))
	const v = fixtureContract().values
	const before = checkRuns.count
	for (let i = 0; i < 10; i++) {
		const r = state.contract.propose({ field: "requirements", value: { summary: `burst ${i}`, peripherals: [], batteryLifeDays: 180 } as never, by: "architect", baseVersion: state.contract.version("requirements") })
		assert.equal(r.status, "applied")
		emit(makeEvent("contract.changed", desk.getId(), { field: "requirements", version: (r as { version: number }).version, revision: (r as { revision: number }).revision, by: "architect" }), desk.getId())
	}
	assert.equal(checkRuns.count, before, "no check ran while the events were delivered")
	await new Promise((r) => setImmediate(r))
	await new Promise((r) => setImmediate(r))
	assert.ok(checkRuns.count - before >= 1 && checkRuns.count - before <= 2, `${checkRuns.count - before} checks for 10 revisions`)
	void v
	// Let its quiet evaluation finish before the next test's runtime starts.
	await new Promise((r) => setTimeout(r, 200))
})

test("a ping-pong whose finding comes from the board is judged while an unrelated case build is still running", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const settled: Settlement[] = []
	join(createConsistencyParticipant({ quietMs: 400, onSettled: (s) => settled.push(s) }))
	const a = fixtureArtifacts()
	let caseBuilds = 0
	// The board always has SDA on GPIO8 (its built nets); the case takes 5 s, so after the first it's never current.
	join(createBuilder({ kind: "board", inputs: ["parts", "pins", "outline", "connectors"], build: async ({ revision }) => ({ ...a.board!, revision }) }))
	join(createBuilder({ kind: "enclosure", inputs: ["outline", "connectors"], build: async ({ revision }) => { if (caseBuilds++ > 0) await new Promise((r) => setTimeout(r, 5000)); return { ...a.enclosure!, revision } } }))
	join(createBuilder({ kind: "firmware", inputs: ["parts", "pins"], build: async ({ revision }) => ({ ...a.firmware!, revision, pins: Object.fromEntries((state.contract.snapshot().values.pins ?? []).map((p) => [p.signal, p.gpio])) }) }))
	const write = (field: FieldName, value: unknown, by: AgentRole) => {
		const r = state.contract.propose({ field, value: value as ContractValues[FieldName], by, ...(by !== "architect" && field === "pins" ? { approvedBy: "architect" as const } : {}), baseVersion: state.contract.version(field) })
		if (r.status === "applied") emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by }), desk.getId())
	}
	const v = fixtureContract().values
	for (const f of CORE_FIELDS) write(f, v[f], f === "parts" ? "parts" : "architect")
	await waitFor(() => state.artifacts.enclosure !== undefined)
	// The case starts its slow rebuild, and stays behind for the whole ping-pong.
	write("connectors", v.connectors!.map((c) => ({ ...c, offsetMm: 16 })), "architect")
	const sda = (gpio: number) => v.pins!.map((p) => (p.signal === "I2C_SDA" ? { ...p, gpio } : p))
	for (let i = 0; i < 10 && settled.length === 0; i++) {
		await waitFor(() => state.artifacts.board?.revision === state.contract.revision)
		await new Promise((r) => setTimeout(r, 30))
		write("pins", sda(i % 2 ? 8 : 10), i % 2 ? "firmware" : "architect")
	}
	await waitFor(() => settled.length > 0, 20_000)
	assert.equal(events.filter((e) => e.type === "consistency.loop").length, 1)
	assert.match(settled[0].needsYou ?? "", /^net-missing on I2C_SDA, U1 keeps coming back/)
	assert.equal(caseBuilds, 2, "the case's second build was still running")
})
