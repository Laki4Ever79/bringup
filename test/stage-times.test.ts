import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { freeroutingPhases, StageTimes, stageTable, sumStages, type BoardTiming } from "../src/tools/stage-times.ts"
import { repeatResult, runResult, stagesText, type PassResult } from "../scripts/board-pass.ts"

test("a build's stages add up with their counts; what no stage covers is other; Freerouting's first reason is kept", async () => {
	const t = new StageTimes()
	t.add("tscircuit build", 1000)
	t.add("tscircuit build", 500)
	t.add("drc", 200)
	assert.equal(await t.time("export", async () => 7), 7)
	await assert.rejects(t.time("freerouting", async () => { throw new Error("no route") }))
	t.decide("2 tscircuit layouts not clean")
	t.decide("the cap")
	t.layout({ n: 1, router: "tscircuit", layers: 2, ms: 1500, result: "3 faults" })
	const j = t.toJSON()
	assert.deepEqual(j.stages["tscircuit build"], { ms: 1500, n: 2 })
	assert.equal(j.stages.freerouting.n, 1, "a stage that threw is still timed")
	assert.equal(j.freerouting?.reason, "2 tscircuit layouts not clean")
	assert.equal(j.layouts.length, 1)
	// The stages are timed apart from the build's own clock, so other is what is left of it, never below 0.
	assert.ok(j.stages.other.ms >= 0)
})

test("stages over several builds sum; the table is in build order, before → after with the change", () => {
	const a: BoardTiming = { totalMs: 3000, layouts: [], stages: { "tscircuit build": { ms: 2000, n: 2 }, drc: { ms: 1000, n: 1 } } }
	const b: BoardTiming = { totalMs: 1000, layouts: [], stages: { "tscircuit build": { ms: 1000, n: 1 } } }
	const sum = sumStages([a, b, null])
	assert.deepEqual(sum, { "tscircuit build": { ms: 3000, n: 3 }, drc: { ms: 1000, n: 1 } })
	const text = stageTable({ "tscircuit build": { ms: 2500, n: 2 } }, { ...sum, "waiting for the build lock": { ms: 400, n: 1 } })
	const rows = text.split("\n").slice(2)
	assert.deepEqual(rows, [
		"| tscircuit build | 2.5 s (×2) | 3.0 s (×3) | +0.5 |",
		"| drc | - | 1.0 s | - |",
		"| waiting for the build lock | - | 0.4 s | - |",
	])
})

test("a mock run's stages come from each revision's timing.json and its builds' waits for the build lock", () => {
	const dir = mkdtempSync(join(tmpdir(), "board-pass-stages-"))
	try {
		writeFileSync(join(dir, "report.md"), "Status: settled at contract revision 11\n")
		const ev = (type: string, payload: object) => JSON.stringify({ type, payload })
		writeFileSync(join(dir, "trace.jsonl"), [
			ev("artifact.ready", { kind: "board", revision: 6, ms: 40000, waitMs: 5000, drc: { errors: 0, unconnected: 0, byType: {} } }),
			ev("artifact.ready", { kind: "board", revision: 11, ms: 60000, drc: { errors: 0, unconnected: 0, byType: {} } }),
		].join("\n") + "\n")
		const timing = (ms: number, reason?: string): BoardTiming => ({ totalMs: ms, stages: { "tscircuit build": { ms, n: 1 } }, layouts: [{ n: 1, router: "tscircuit", layers: 2, ms, result: "clean" }], ...(reason ? { freerouting: { reason, atMs: 100 } } : {}) })
		for (const [rev, t] of [[6, timing(35000)], [11, timing(60000, "every layout leaves a pin capacitor out of reach")]] as const) {
			mkdirSync(join(dir, "board", `rev-${rev}`), { recursive: true })
			writeFileSync(join(dir, "board", `rev-${rev}`, "timing.json"), JSON.stringify(t))
		}
		const r = runResult("rover", dir, 999)
		assert.deepEqual(r.stages, { "tscircuit build": { ms: 95000, n: 2 }, "waiting for the build lock": { ms: 5000, n: 1 } })
		assert.equal(r.timings?.length, 2)
		const text = stagesText([r])
		assert.match(text, /^rover:/)
		assert.match(text, /build 2 \(60\.0 s\): 1\. tscircuit 60\.0 s clean · to Freerouting at 0\.1 s: every layout leaves a pin capacitor out of reach/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("repeated builds keep every try's timing, and a case without stage times prints none", () => {
	const t: BoardTiming = { totalMs: 1000, layouts: [], stages: { drc: { ms: 1000, n: 1 } } }
	const run = (timings?: BoardTiming[]): PassResult => ({ case: "repeat49", verdict: "ROUTED", seconds: 1, builds: 1, failed: 0, errors: 0, unconnected: 0, byType: {}, silk: 0, ...(timings ? { timings } : {}) })
	const r = repeatResult("repeat49", [run([t]), run([t]), run([t])])
	assert.deepEqual(r.stages, { drc: { ms: 3000, n: 3 } })
	assert.equal(stagesText([repeatResult("repeat49", [run(), run()])]), "")
})

test("Freerouting's fanout, routing and optimizer come from its log, with their passes, as parts of freerouting not counted again", () => {
	// Lines as Freerouting 2.5 wrote them on the rover (1 Dec 2026), shortened.
	const log = [
		"INFO   [CAB067] Fanout stage completed: started with 119 total SMD pins, completed in 3.87 seconds, escaped pins: 117/119 (98.3%)",
		"INFO   [CAB067] Auto-routing pass #1 on board '9ed9' was completed in 3.20 seconds with score 847.22 (11 unrouted and 0 violations)",
		"INFO   [CAB067] Auto-routing pass #2 on board '266b' was completed in 1.32 seconds with score 902.78 (7 unrouted and 0 violations)",
		"INFO   [CAB067] Auto-routing stage completed: started with 96 unrouted nets, completed in 10.31 seconds, final score: 1000.00",
		"INFO   [CAB067] Optimizer pass #1 on board '4b13' was completed in 8.87 seconds with the score of 337.32 (0 unrouted and 0 violations).",
		"INFO   [CAB067] Optimizer pass #1: optimizer score 324.24 -> 337.32 (IMPROVED, 4.0336%), router score: 1000.00",
		"INFO   [CAB067] Optimizer pass #2 on board '9ced' was completed in 5.26 seconds with the score of 346.65 (0 unrouted and 0 violations).",
		"INFO   [CAB067] Optimization stage completed:. Baseline router score: 1000.00, baseline optimizer score: 324.24, final router score: 1000.00, final optimizer score: 380.88, completed in 50.54 seconds, using 478.02 total CPU seconds",
	].join("\n")
	assert.deepEqual(freeroutingPhases(log), [
		["freerouting · fanout", { ms: 3870, n: 1 }],
		["freerouting · routing", { ms: 10310, n: 2 }],
		["freerouting · optimizer", { ms: 50540, n: 2 }],
	])
	assert.deepEqual(freeroutingPhases("Freerouting failed to start"), [])
	const t = new StageTimes()
	t.add("freerouting", 70000)
	for (const [k, s] of freeroutingPhases(log)) t.add(k, s.ms, s.n)
	const j = t.toJSON()
	assert.equal(j.stages["freerouting · optimizer"].n, 2)
	// other is the build's clock less the stages, the phases not subtracted twice: 70 s of stages in a build of a few ms.
	assert.equal(j.stages.other.ms, 0)
	const rows = stageTable(undefined, j.stages).split("\n").slice(2).map((r) => r.split(" | ")[0])
	assert.deepEqual(rows, ["| freerouting", "| freerouting · fanout", "| freerouting · routing", "| freerouting · optimizer", "| other"])
})

test("a build the machine slept through says how long it slept; its stages leave the sleep out", (t) => {
	// cad's CNC pass, 1 Dec 2026: the laptop suspended for 7131 s and a 2-layer tscircuit build read 7212 s.
	const st = new StageTimes()
	st.add("tscircuit build", 81_000)
	const real = Date.now
	t.mock.method(Date, "now", () => real() + 7_131_000)
	const j = st.toJSON()
	assert.ok(j.sleptMs! >= 7_130_000 && j.sleptMs! <= 7_132_000, String(j.sleptMs))
	assert.ok(j.totalMs < 1000, "the build's own time is the monotonic clock's")
	t.mock.restoreAll()
	assert.equal(new StageTimes().toJSON().sleptMs, undefined, "no sleep, no field")
	const run: PassResult = { case: "cnc", verdict: "ROUTED", seconds: 8648, builds: 1, failed: 0, errors: 0, unconnected: 0, byType: {}, silk: 0, stages: j.stages, timings: [j] }
	assert.match(stagesText([run]), /build 1: the machine slept 713\d s during it/)
})
