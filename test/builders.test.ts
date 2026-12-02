import { test } from "node:test"
import assert from "node:assert/strict"
import { BringupState, emit, join, startRuntime } from "../src/runtime.ts"
import { BUILD_INPUTS, createBuilder, driveSummary } from "../src/agents/builders.ts"
import { checkConsistency } from "../src/contract/consistency.ts"
import { stubBoard, stubEnclosure } from "../src/tools/stubs.ts"
import { createChangeDesk } from "../src/change-control.ts"
import { makeEvent } from "../src/events.ts"
import { fixtureArtifacts, fixtureContract } from "./fixture.ts"
import { MIC_PART } from "../src/inference/scripts.ts"
import { recorder, tempDir, waitFor } from "./helpers.ts"

function setup(build: (revision: number) => Promise<unknown>) {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const builds: number[] = []
	join(
		createBuilder({
			kind: "enclosure",
			inputs: ["outline", "connectors"],
			build: async ({ revision }) => {
				builds.push(revision)
				return (await build(revision)) as never
			},
		}),
	)
	// Applies a real change to the contract, then announces it the way the contract tools do.
	const change = (field: "outline" | "pins") => {
		const value = field === "outline" ? { widthMm: 50, heightMm: 30, thicknessMm: 1.6 } : []
		const r = state.contract.propose({ field, value, by: "architect", baseVersion: state.contract.version(field) } as never)
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by: "architect" }), desk.getId())
	}
	return { state, events, builds, change }
}

// A build's payload without its duration and its wait for the build lock (both vary run to run), each a time ≥ 0 and
// the wait part of the duration; the duration itself is checked once below.
const noMs = (p: unknown) => {
	const { ms, waitMs, ...rest } = p as { ms?: number; waitMs?: number }
	assert.ok(ms === undefined || (Number.isFinite(ms) && ms >= 0), `ms: ${ms}`)
	assert.ok(waitMs === undefined || (Number.isFinite(waitMs) && waitMs >= 0 && (ms === undefined || waitMs <= ms)), `waitMs: ${waitMs}`)
	return rest
}

test("builder rebuilds when one of its inputs changes", async () => {
	const t = setup(async (revision) => ({ ...fixtureArtifacts().enclosure!, revision }))
	t.change("outline")
	await waitFor(() => t.events.some((e) => e.type === "artifact.ready"))
	assert.deepEqual(t.builds, [1])
	assert.equal(t.state.artifacts.enclosure?.revision, 1)
	assert.deepEqual(noMs(t.events.find((e) => e.type === "artifact.ready")!.payload), { kind: "enclosure", revision: 1 })
})

test("builder ignores fields it does not depend on", async () => {
	const t = setup(async (revision) => ({ ...fixtureArtifacts().enclosure!, revision }))
	t.change("pins")
	await new Promise((r) => setTimeout(r, 50))
	assert.deepEqual(t.builds, [])
})

test("a failed build is reported, not thrown", async () => {
	const t = setup(async () => {
		throw new Error("tool exploded")
	})
	t.change("outline")
	await waitFor(() => t.events.some((e) => e.type === "artifact.failed"))
	const failed = t.events.find((e) => e.type === "artifact.failed")!.payload as { error: string; revision: number }
	assert.equal(failed.revision, 1)
	assert.match(failed.error, /tool exploded/)
	assert.equal(t.state.artifacts.enclosure, undefined)
})

test("a build that reports failure is stored and announced as failed", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	join(
		createBuilder({
			kind: "firmware",
			inputs: ["pins"],
			build: async ({ revision }) => ({ revision, ok: false, pins: {}, log: "static assertion failed" }),
			failure: (a) => (a.ok ? null : a.log),
		}),
	)
	const r = state.contract.propose({ field: "pins", value: [], by: "architect", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "pins", version: 1, revision: r.revision, by: "architect" }), desk.getId())
	await waitFor(() => events.some((e) => e.type === "artifact.failed"))
	assert.equal(state.artifacts.firmware?.ok, false)
	assert.match((events.find((e) => e.type === "artifact.failed")!.payload as { error: string }).error, /static assertion/)
})

test("artifacts record the input versions they were built from", async () => {
	const t = setup(async (revision) => ({ ...fixtureArtifacts().enclosure!, revision }))
	t.change("outline")
	await waitFor(() => t.events.some((e) => e.type === "artifact.ready"))
	assert.deepEqual(t.state.artifactInputs.enclosure, { outline: 1, connectors: 0 })
})

test("a build that fails before it starts is reported as failed", async () => {
	const { writeFileSync } = await import("node:fs")
	const { join: joinPath } = await import("node:path")
	const root = tempDir()
	const outFile = joinPath(root, "not-a-dir")
	writeFileSync(outFile, "")
	const state = new BringupState(outFile)
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	join(createBuilder({ kind: "enclosure", inputs: ["outline"], build: async ({ revision }) => ({ ...fixtureArtifacts().enclosure!, revision }) }))
	const r = state.contract.propose({ field: "outline", value: { widthMm: 50, heightMm: 30, thicknessMm: 1.6 }, by: "architect", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "outline", version: 1, revision: r.revision, by: "architect" }), desk.getId())
	await waitFor(() => events.some((e) => e.type === "artifact.failed"))
	assert.ok(state.artifactInputs.enclosure, "inputs recorded so settling can proceed")
})

test("a builder with required inputs skips silently until they all exist", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const builds: number[] = []
	join(
		createBuilder({
			kind: "board",
			inputs: ["parts", "pins", "outline", "connectors"],
			requires: ["outline", "parts", "pins"],
			build: async ({ revision }) => {
				builds.push(revision)
				return { ...fixtureArtifacts().board!, revision }
			},
		}),
	)
	const v = fixtureContract().values
	const write = (field: "parts" | "pins" | "outline") => {
		const r = state.contract.propose({ field, value: v[field]!, by: field === "parts" ? "parts" : "architect", baseVersion: state.contract.version(field) } as never)
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field, version: r.version, revision: r.revision, by: "architect" }), desk.getId())
	}
	write("parts")
	write("pins")
	await new Promise((r) => setTimeout(r, 100))
	assert.deepEqual(builds, [])
	assert.ok(!events.some((e) => e.type === "artifact.failed" || e.type === "artifact.ready"))
	assert.equal(state.artifactInputs.board, undefined, "a skip records no inputs, so the board is not current")
	write("outline")
	await waitFor(() => events.some((e) => e.type === "artifact.ready"))
	assert.deepEqual(builds, [3])
})

test("a board build's KiCad DRC summary rides on its artifact.ready, for the dashboard's DRC pill", async () => {
	const { createBuilder: make } = await import("../src/agents/builders.ts")
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const drc = { rules: "JLCPCB 2-layer", errors: 2, warnings: 0, unconnected: 1, byType: { clearance: 2 }, firstError: "Clearance" }
	join(make({ kind: "board", inputs: ["outline"], build: async ({ revision }) => ({ ...fixtureArtifacts().board!, revision, drc }) as never }))
	const r = state.contract.propose({ field: "outline", value: { widthMm: 50, heightMm: 30, thicknessMm: 1.6 }, by: "architect", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "outline", version: r.version, revision: r.revision, by: "architect" }), desk.getId())
	await waitFor(() => events.some((e) => e.type === "artifact.ready"))
	assert.deepEqual(noMs(events.find((e) => e.type === "artifact.ready")!.payload), { kind: "board", revision: 1, drc })
})

test("stubs report the board's mounting holes and the case's standoffs from the same contract", () => {
	const s = fixtureContract()
	const dir = tempDir()
	const board = stubBoard(s, 1, dir)
	const enclosure = stubEnclosure(s, 1, dir)
	assert.equal(board.holes!.length, 4)
	assert.deepEqual(enclosure.standoffs!.map((p) => [p.xMm, p.yMm]), board.holes!.map((h) => [h.xMm, h.yMm]))
	assert.deepEqual(checkConsistency(s, { board, enclosure }).filter((v) => v.kind === "standoff-mismatch"), [])
})

test("stubs put a vent over each sensor where the board places it, and none without a sensor", () => {
	const s = fixtureContract()
	const dir = tempDir()
	const board = stubBoard(s, 1, dir)
	const enclosure = stubEnclosure(s, 1, dir)
	assert.deepEqual(enclosure.vents!.map((v) => [v.ref, v.xMm, v.yMm]), [["U2", board.placements!.U2.xMm, board.placements!.U2.yMm]])
	assert.deepEqual(checkConsistency(s, { board, enclosure }), [])
	s.values.parts = s.values.parts!.filter((p) => p.role !== "sensor")
	assert.deepEqual(stubEnclosure(s, 1, dir).vents, [])
})

// --no-hardware runs used to skip the microphone: the stub case had no ports field, so port-missing never ran.
test("stubs open the floor under each microphone where the board places it, and a stale case is caught", () => {
	const s = fixtureContract()
	const dir = tempDir()
	const stale = stubEnclosure(s, 1, dir)
	assert.deepEqual(stale.ports, [])
	s.values.parts = [...s.values.parts!, MIC_PART]
	const board = stubBoard(s, 2, dir)
	const enclosure = stubEnclosure(s, 2, dir)
	assert.ok(board.placements!.U5, "the stub board reports U5's placement")
	assert.deepEqual(enclosure.ports!.map((p) => p.ref), ["U5"])
	assert.deepEqual(checkConsistency(s, { board, enclosure }).filter((v) => v.kind === "port-missing"), [])
	const v = checkConsistency(s, { board, enclosure: stale }).filter((x) => x.kind === "port-missing")
	assert.deepEqual(v.map((x) => x.affects), [["enclosure"]])
})

// The Drive tile reads how the simulated drive went from artifact.ready (src/timeline/lanes.js).
test("a builder's summary rides on artifact.ready; the drive's says its result and the first failed segment", async () => {
	assert.deepEqual(driveSummary({ revision: 3, dir: "/d", result: "fail", reason: "x", segments: [{ name: "edge crossed", pass: false, detail: "" }, { name: "top speed", pass: false, detail: "" }] }), { result: "fail", failed: "edge crossed" })
	assert.deepEqual(driveSummary({ revision: 3, dir: "/d", result: "pass", reason: "", segments: [] }), { result: "pass" })
	assert.deepEqual(driveSummary({ revision: 3, dir: "/d", result: "not run", reason: "QEMU is not installed", segments: [] }), { result: "not run", reason: "QEMU is not installed" })
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	join(createBuilder({ kind: "enclosure", inputs: ["outline"], summary: () => ({ note: "hi" }), build: async ({ revision }) => ({ ...fixtureArtifacts().enclosure!, revision }) as never }))
	const r = state.contract.propose({ field: "outline", value: { widthMm: 50, heightMm: 30, thicknessMm: 1.6 }, by: "architect", baseVersion: 0 } as never)
	emit(makeEvent("contract.changed", desk.getId(), { field: "outline", version: (r as { version: number }).version, revision: (r as { revision: number }).revision, by: "architect" }), desk.getId())
	await waitFor(() => events.some((e) => e.type === "artifact.ready"))
	assert.deepEqual(noMs(events.find((e) => e.type === "artifact.ready")!.payload), { kind: "enclosure", revision: 1, enclosure: { note: "hi" } })
})

test("a re-sent assembly wakes the chassis and drive builders (a robot's body follows its siblings' built sizes)", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const desk = createChangeDesk()
	join(desk)
	const built: string[] = []
	for (const kind of ["chassis", "drive"] as const)
		join(createBuilder({ kind, inputs: BUILD_INPUTS[kind], build: async () => { built.push(kind); return {} as never } }))
	emit(makeEvent("contract.changed", desk.getId(), { field: "assembly", version: 2, revision: 7, by: "integrator" }), desk.getId())
	await waitFor(() => built.includes("chassis") && built.includes("drive"))
	assert.deepEqual([...built].sort(), ["chassis", "drive"])
})

// Rover run cc-rover-7 (16 Nov 2026): the parts agent reworded D1's reason, the board rebuilt for 26 minutes and the
// run's hour ran out waiting for it. A change that only rewrites a reason builds nothing new.
test("a change that only rewrites a reason reuses the last build for the new revision", async () => {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const events = recorder()
	const desk = createChangeDesk()
	join(desk)
	const builds: number[] = []
	join(createBuilder({ kind: "enclosure", inputs: ["parts"], build: async ({ revision }) => (builds.push(revision), { ...fixtureArtifacts().enclosure!, revision }) as never }))
	const part = (reason: string, mpn = "X") => [{ ref: "D1", role: "led", mpn, lcsc: null, footprint: "0603", pins: ["A", "K"], reason }]
	const change = (value: unknown) => {
		const r = state.contract.propose({ field: "parts", value, by: "parts", baseVersion: state.contract.version("parts") } as never)
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field: "parts", version: r.version, revision: r.revision, by: "parts" }), desk.getId())
	}
	const ready = () => events.filter((e) => e.type === "artifact.ready").map((e) => (e.payload as { revision: number }).revision)
	change(part("status LED"))
	await waitFor(() => ready().length === 1)
	change(part("status LED: blinks while driving"))
	await waitFor(() => ready().length === 2)
	assert.deepEqual(builds, [1], "no second build for a reworded reason")
	assert.deepEqual(ready(), [1, 2])
	assert.equal(state.artifactInputs.enclosure?.parts, 2, "the artifact counts as current for the new version")
	change(part("status LED: blinks while driving", "Y"))
	await waitFor(() => ready().length === 3)
	assert.deepEqual(builds, [1, 3], "a real change still builds")
})
