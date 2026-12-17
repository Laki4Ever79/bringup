import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runDesign } from "../src/run.ts"
import { checkConsistency } from "../src/contract/consistency.ts"
import { DesignContract } from "../src/contract/contract.ts"
import { minimumBoard, placesAll, SIZE_REASONS, SLACK_LIMIT, spaceChecks, spaceFactLines } from "../src/contract/space.ts"
import { minCaseHeight } from "../src/contract/case.ts"
import { BEACON_DESIGN, LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { recoveryPads } from "../src/codegen/circuit.ts"
import { connectorsAt } from "../src/contract/space.ts"
import { fixtureContract } from "./fixture.ts"
import { tempDir } from "./helpers.ts"

// The scripted logger, without the brief's size as its reason: what the rules judge on their own.
const logger = () => {
	const s = fixtureContract()
	const { sizeReason: _r, ...outline } = structuredClone(LOGGER_DESIGN.outline)
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN), outline }
	return s
}

test("the logger's smallest board, by placement: every part fits on 34×27 mm, under the 70% density ceiling", () => {
	const min = minimumBoard(logger())!
	// The module's antenna hangs past the edge, so only its pad area takes board space.
	// 31×28 (868 mm²) since its regulator and charger sit on TI's SOT-23-5 lands, 4.2 × 3.4 mm (29 Nov 2026; was 32×27);
	// 32×27 (864 mm²) once a part a layout leaves without a spot is placed again ahead of the others (layoutUncached);
	// 33×26 (858 mm²) once such a part is also tried turned (30 Nov 2026); 34×27 (918 mm²) with the AHT20's 10 uF and
	// the C3's GPIO2 strap pull-up added (BRI-173 audit, 8 Dec 2026).
	assert.deepEqual([min.widthMm, min.heightMm, min.areaMm2, min.limitedBy], [34, 27, 918, "placement"])
	assert.ok(min.courtyardMm2 / min.areaMm2 < 0.7, `${min.courtyardMm2} mm² of courtyards`)
	// 33×26 no longer holds it: its 0402s at the edge are judged by their pads (copperExtent, 17 Nov 2026).
	assert.ok(placesAll(logger(), 34, 27))
	assert.ok(!placesAll(logger(), 33, 25), "33×25 held every part before the EN reset RC and the debug footprint (13 Nov)")
	// 30×27 held every part before the USB-sense divider (two 0402s by the module, 9 Nov).
	assert.ok(!placesAll(logger(), 30, 27))
})

test("a board over the limit with no reason wakes the architect; a recorded reason, or a compact board, doesn't", () => {
	const s = logger()
	assert.equal(s.values.outline!.sizeReason, undefined)
	const v = spaceChecks(s)
	assert.deepEqual(v.map((x) => [x.kind, x.affects[0]]), [["space-slack", "architect"]])
	assert.match(v[0].message, /50×30 mm \(1500 mm²\), 63% over the smallest it can be \(918 mm²/)
	s.values.outline = { ...s.values.outline!, sizeReason: { kind: "engineer-size", detail: "the housing takes exactly 50 × 30 mm" } }
	s.values.requirements = { ...s.values.requirements!, size: { widthMm: 50, heightMm: 30, exact: true } }
	assert.deepEqual(spaceChecks(s), [])
	const compact = logger()
	// The smallest itself (34×27, 918 mm²): placement isn't monotonic, so 33×28 (924 mm²) leaves the AHT20's 10 uF no spot.
	compact.values.outline = { ...compact.values.outline!, widthMm: 34, heightMm: 27 }
	compact.values.connectors = connectorsAt(logger(), 34, 27)
	assert.deepEqual(spaceChecks(compact), [])
})

test("a size the brief gives as \"about\" is a limit: it keeps no extra room, and the board must fit within it", () => {
	const s = logger()
	s.values.outline = { ...s.values.outline!, sizeReason: { kind: "engineer-size", detail: "the brief asks for about 50 × 30 mm" } }
	// No requirements.size: the reason's own words say it's a limit.
	const { size: _z, ...req } = s.values.requirements!
	s.values.requirements = req
	assert.match(spaceChecks(s)[0]?.message ?? "", /63% over .* is a limit, not a reason for extra room/)
	// With requirements.size exact false, the same.
	s.values.requirements = { ...req, size: { widthMm: 50, heightMm: 30, exact: false } }
	assert.equal(spaceChecks(s).length, 1)
	// Compact and within the limit: nothing to fix.
	s.values.connectors = connectorsAt(s, 34, 27)
	s.values.outline = { ...s.values.outline!, widthMm: 34, heightMm: 27 }
	assert.deepEqual(spaceChecks(s), [])
	// Over the limit, turned either way: a violation even when compact.
	s.values.requirements = { ...req, size: { widthMm: 30, heightMm: 25, exact: false } }
	assert.match(spaceChecks(s)[0]?.message ?? "", /over the engineer's limit of 30×25 mm/)
	s.values.requirements = { ...req, size: { widthMm: 27, heightMm: 34, exact: false } }
	assert.deepEqual(spaceChecks(s), [])
})

test("the smallest board leaves room for the pads it must have: the recovery pads of a deep-sleeping board", () => {
	// The beacon compacted to 37×25 mm left its BOOT and GND pads no spot (scripted system run, 13 Nov 2026).
	const s = fixtureContract()
	const { sizeReason: _r, ...outline } = structuredClone(BEACON_DESIGN.outline)
	s.values = { ...s.values, ...structuredClone(BEACON_DESIGN), outline }
	const min = minimumBoard(s)!
	const at = { ...s, values: { ...s.values, outline: { ...outline, widthMm: min.widthMm, heightMm: min.heightMm }, connectors: connectorsAt(s, min.widthMm, min.heightMm) } }
	assert.ok(recoveryPads(at).placed.length === 2, `${min.widthMm}×${min.heightMm}: ${recoveryPads(at).unplaced.join(", ")}`)
	for (const shape of min.shapes) {
		const t = { ...s, values: { ...s.values, outline: { ...outline, widthMm: shape.widthMm, heightMm: shape.heightMm }, connectors: connectorsAt(s, shape.widthMm, shape.heightMm) } }
		assert.deepEqual(recoveryPads(t).unplaced, [], `${shape.widthMm}×${shape.heightMm}`)
	}
})

test("a board too small for what it carries is a violation for the architect, with the size that holds everything", () => {
	const s = logger()
	s.values.outline = { ...s.values.outline!, widthMm: 30, heightMm: 22 }
	s.values.connectors = connectorsAt(s, 30, 22)
	const v = spaceChecks(s)
	assert.deepEqual(v.map((x) => [x.kind, x.affects[0]]), [["space-room", "architect"]])
	assert.match(v[0].message, /30×22 mm board has no spot for .*the smallest board that holds everything is \d+ mm²/)
	// The minimum is found above the board's own size when that size holds too little.
	const min = minimumBoard(s)!
	assert.ok(min.widthMm * min.heightMm > 30 * 22)
	assert.ok(placesAll(s, min.widthMm, min.heightMm))
})

test("the case body follows the same rule: its contents' height plus 15%, or a reason", () => {
	const s = fixtureContract()
	s.values.case = { wallMm: 2, heightMm: 20, features: [] }
	assert.equal(minCaseHeight(s), 13.6)
	assert.deepEqual(spaceChecks(s).map((x) => [x.kind, x.affects[0]]), [["space-slack", "enclosure"]])
	s.values.case = { ...s.values.case, sizeReason: { kind: "usability", detail: "room for a coin cell holder later" } }
	assert.deepEqual(spaceChecks(s), [])
	// A wall hole needs its wall: a 12.2 mm gland raises what the contents need, so 19 mm is no longer slack.
	s.values.case = { wallMm: 2, heightMm: 19, features: [{ id: "g", kind: "hole", edge: "right", offsetMm: 15, diameterMm: 12.2 }] }
	assert.equal(minCaseHeight(s), 18.2)
	assert.deepEqual(spaceChecks(s), [])
})

test("the contract takes only a listed reason, with what it is in this design", () => {
	const c = new DesignContract()
	const o = { widthMm: 50, heightMm: 30, thicknessMm: 1.6 }
	for (const kind of Object.keys(SIZE_REASONS)) assert.equal(c.validate({ field: "outline", value: { ...o, sizeReason: { kind, detail: "x" } } as never, by: "architect" }), null, kind)
	assert.ok(c.validate({ field: "outline", value: { ...o, sizeReason: { kind: "looks nice", detail: "x" } } as never, by: "architect" }))
	assert.ok(c.validate({ field: "outline", value: { ...o, sizeReason: { kind: "usability", detail: " " } } as never, by: "architect" }))
	assert.ok(c.validate({ field: "case", value: { wallMm: 2, heightMm: 14, features: [], sizeReason: { kind: "bigger" } } as never, by: "enclosure" }))
})

test("the design facts give every designer the minimum, the slack, the limit, the reasons and the priority order", () => {
	const s = logger()
	s.values.outline = { ...s.values.outline!, sizeReason: { kind: "engineer-size", detail: "the housing takes exactly 50 × 30 mm" } }
	const lines = spaceFactLines(s).join("\n")
	assert.match(lines, /the smallest it can be is 918 mm²/)
	assert.match(lines, /slack 63%, limit 15%, over it for a recorded reason: engineer-size/)
	assert.match(lines, /Priority when rules conflict: safety and manufacturability, the engineer's own words, function, usability, compactness, cost/)
	for (const k of Object.keys(SIZE_REASONS)) assert.ok(lines.includes(k), k)
})

test("the logger brief's \"about 50 × 30 mm\" is a limit: the scripted run ends compact, within it", { timeout: 120_000 }, async () => {
	const out = tempDir()
	const r = await runDesign({ brief: readFileSync("briefs/logger.md", "utf8"), mock: true, noHardware: true, review: false, outDir: out })
	assert.equal(r.settled, true)
	assert.deepEqual(r.violations, [])
	const contract = JSON.parse(readFileSync(join(out, "contract.json"), "utf8"))
	const { widthMm: w, heightMm: h, sizeReason } = contract.values.outline
	assert.equal(sizeReason, undefined)
	assert.ok(w <= 50 && h <= 30, `${w}×${h}`)
	assert.ok(w * h <= minimumBoard(contract)!.areaMm2 * (1 + SLACK_LIMIT), `${w}×${h}`)	// Every run writes the board manifest beside the report, for the bench.
	const bench = JSON.parse(readFileSync(join(out, "bench.json"), "utf8"))
	assert.equal(bench.schema, "bringup-bench/1")
	assert.deepEqual([bench.board.widthMm, bench.board.heightMm], [w, h])
	assert.match(readFileSync(join(out, "bringup.md"), "utf8"), /# Bring-up/)
})

test("a brief that sets no size gets a compact board: the architect shrinks it to the minimum", { timeout: 120_000 }, async () => {
	const out = tempDir()
	const brief = readFileSync("briefs/logger.md", "utf8").replace(/^.*\d+\s*×\s*\d+\s*mm.*$/m, "")
	assert.ok(!/\d+\s*[×x]\s*\d+\s*mm/.test(brief), "the size line is gone")
	const r = await runDesign({ brief, mock: true, noHardware: true, review: false, outDir: out })
	assert.equal(r.settled, true)
	assert.deepEqual(r.violations, [])
	const contract = JSON.parse(readFileSync(join(out, "contract.json"), "utf8"))
	const { widthMm: w, heightMm: h, sizeReason } = contract.values.outline
	assert.equal(sizeReason, undefined)
	// Within the limit of the smallest board, and of those shapes the one nearest the original proportions, not a strip.
	const min = minimumBoard(contract)!
	assert.ok(w * h <= min.areaMm2 * (1 + SLACK_LIMIT), `${w}×${h}`)
	assert.ok(w / h >= 1 && w / h < 2.2, `${w}×${h}`)
	assert.ok(placesAll(contract, w, h))
	// The connector moved with the edge it is on: J1 keeps its place halfway up the left edge.
	assert.equal(contract.values.connectors[0].offsetMm, h / 2)
	const trace = readFileSync(join(out, "trace.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
	assert.ok(trace.some((e) => e.type === "consistency.checked" && e.payload.violations.some((v: { kind: string }) => v.kind === "space-slack")))
	assert.deepEqual(checkConsistency(contract, {}).filter((v) => v.kind === "space-slack"), [])
})

test("a half-written design is not judged: the minimum needs the connectors, rails and pins", () => {
	const s = logger()
	delete s.values.pins
	assert.deepEqual(spaceChecks(s), [])
})

test("a board the router can't finish reaches the architect with the router's words, and is answered like a failed DRC", async () => {
	const { buildErrors } = await import("../src/tools/board.ts")
	const log = "Building board.circuit.tsx...\nU1 has no pin with requires_ground=true\nPort pin1 on J1 is missing a trace\nPort pin2 on J1 is missing a trace\nCircuits  0 passed 1 failed"
	assert.match(buildErrors(log), /Port pin1 on J1 is missing a trace/)
})

test("the router's give-up lines don't hide a more specific cause", async () => {
	const { buildErrors } = await import("../src/tools/board.ts")
	const log = "Port pin1 on J1 is missing a trace\nVia hole at (-21.24mm, 2.40mm) overlaps SMD pad J1.pin6\nCircuits  0 passed 1 failed"
	assert.equal(buildErrors(log), "Via hole at (-21.24mm, 2.40mm) overlaps SMD pad J1.pin6\nCircuits  0 passed 1 failed")
})

test("a board that fails KiCad's DRC wakes the architect, but only the board built at the size the contract has now", async () => {
	const { fixtureArtifacts } = await import("./fixture.ts")
	const c = fixtureContract()
	const a = fixtureArtifacts()
	const drc = { rules: "JLCPCB 2-layer", errors: 2, warnings: 0, unconnected: 0, byType: { hole_clearance: 2 }, firstError: "Hole clearance violation (actual 0.1412 mm)" }
	a.board = { ...a.board!, drc }
	const v = checkConsistency(c, a).filter((x) => x.kind === "drc-errors")
	assert.deepEqual(v.map((x) => x.affects), [["architect"]])
	assert.match(v[0].message, /the 50×30 mm board \(rev 6\) fails JLCPCB 2-layer: 2 error\(s\), 0 unconnected; first: Hole clearance violation/)
	// The contract moved on (the architect widened it): the old board is a rebuild under way, not a new failure.
	c.values.outline = { ...c.values.outline!, widthMm: 52 }
	assert.deepEqual(checkConsistency(c, a).filter((x) => x.kind === "drc-errors"), [])
	// Clean, or a stub (no DRC): nothing.
	assert.deepEqual(checkConsistency(fixtureContract(), fixtureArtifacts()).filter((x) => x.kind === "drc-errors"), [])
})

test("the scripted architect answers a failed DRC by widening the board 2 mm, with the failed build as its reason", async () => {
	const { mockScripts } = await import("../src/inference/scripts.ts")
	const { UserMessageItem } = await import("@mozaik-ai/core")
	const { startRuntime, state } = await import("../src/runtime.ts")
	const { BringupState } = await import("../src/runtime.ts")
	const { inferenceConfig } = await import("../src/inference/models.ts")
	const st = new BringupState(tempDir(), 1000)
	startRuntime(st, inferenceConfig(true, {}), join(tempDir(), "trace.jsonl"))
	const c = fixtureContract()
	for (const f of ["requirements", "outline", "connectors", "rails", "parts", "pins"] as const) st.contract.propose({ field: f, value: c.values[f] as never, by: f === "parts" ? "parts" : "architect", baseVersion: 0 })
	const msg = "Consistency violations for you at revision 7:\n- drc-errors: the 50×30 mm board (rev 6) fails JLCPCB 2-layer: 2 error(s), 0 unconnected; first: Hole clearance violation (actual 0.1412 mm). Give the router room"
	const out = mockScripts()["mock-architect"]([UserMessageItem.create(msg)])
	const call = JSON.parse((out[0] as unknown as { args: string }).args)
	assert.equal(call.field, "outline")
	assert.equal(call.value.widthMm, 52)
	assert.deepEqual(call.value.sizeReason, { kind: "routing", detail: "the 50×30 mm board (rev 6) failed KiCad DRC: Hole clearance violation (actual 0.1412 mm)" })
	void state
})

test("what counts as the board running out of room: unrouted pins, no spot for a part; not a via dropped on a pad", async () => {
	const { ROUTING_FAILURE } = await import("../src/contract/space.ts")
	for (const line of ["Port pin1 on J1 is missing a trace", "tscircuit build failed: no room on the board for C3 at 35×25 mm"])
		assert.match(line, ROUTING_FAILURE)
	// The router's own quirk, never the size (29 Nov 2026): the build slides the via off or tries the next layout.
	assert.doesNotMatch("Via hole at (5.91mm, -3.87mm) overlaps SMD pad U1.GPIO9 at (6.20mm, -4.00mm)", ROUTING_FAILURE)
	// The router's port warning shows on clean builds too (15 Nov): never the cause (test/board-errors.test.ts).
	assert.doesNotMatch("Could not save autorouting paths for subcircuit_source_group_0: Routes contain a junction or endpoint that cannot select a unique PCB port", ROUTING_FAILURE)
	assert.doesNotMatch("Unknown footprint 'sot99' for U3", ROUTING_FAILURE)
})

// A size that failed to route is measured evidence: the smallest board never offers it, or anything inside it, again
// (the backlog's routing-aware smallest board, 15 Nov 2026).
test("a board size that failed to route is never offered as the smallest board again", async () => {
	const { recordRoutingFailure, routingFailures } = await import("../src/contract/space.ts")
	const s0 = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/cc-rover-60x21-rev17.json"), "utf8"))
	const before = minimumBoard(s0)!
	assert.ok(before.widthMm <= 60 && before.heightMm <= 21, `${before.widthMm}×${before.heightMm}`)
	recordRoutingFailure(s0, 60, 21)
	assert.deepEqual(routingFailures(s0), [{ widthMm: 60, heightMm: 21 }])
	const after = minimumBoard(s0)!
	assert.ok(!(after.widthMm <= 60 && after.heightMm <= 21), `${after.widthMm}×${after.heightMm} sits inside the failed 60×21`)
	assert.ok(after.shapes.every((x) => !(x.widthMm <= 60 && x.heightMm <= 21)))
	assert.ok(after.failed?.some((f) => f.widthMm === 60 && f.heightMm === 21))
	assert.match(spaceFactLines(s0).join("\n"), /outside 60×21 mm, which was built and failed to route/)
	// Another design (a part changed) starts clean.
	const other = { ...s0, values: { ...s0.values, parts: s0.values.parts.slice(0, -1) } }
	assert.deepEqual(routingFailures(other), [])
})

test("the smallest board follows a production test added later: every size it offers places the test pads too", () => {
	// The minimum was cached on parts, connectors, pins and rails alone: after "add a production test fixture" the outline
	// guard refused 35×30 as having no spot while offering 35×30 among the sizes that place (8 Dec 2026).
	const s = logger()
	const before = minimumBoard(s)!
	const t = structuredClone(s)
	t.values.test = { points: ["I2C_SDA", "I2C_SCL", "BUTTON", "STATUS_LED", "GND", "3V3", "VBAT"], awakeMaxMa: 240, sleepMaxUa: 18 } as never
	const after = minimumBoard(t)!
	assert.notEqual(after, before, "recomputed, not the cached minimum")
	for (const sh of after.shapes) assert.ok(placesAll(t, sh.widthMm, sh.heightMm), `${sh.widthMm}×${sh.heightMm} places with the test pads`)
})
