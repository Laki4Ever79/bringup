// The scripted printer's heater current on 4 layers (docs/printer.md gap 10; lead-2, 3 Dec 2026): each heater net a B.Cu
// pour over its region of In2, sized together at a 20 °C rise on 1 oz outer and 0.5 oz inner copper, with one via per
// 0.9 A between them and in each MOSFET's drain array.
import { test } from "node:test"
import assert from "node:assert/strict"
import { PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { boardLayers, heaterNetAmps, heaterStack, stackBridged, ipc2221WidthMm, planeNeed, stackWidthMm, supplyWidths } from "../src/codegen/circuit.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { FREEROUTING_JAR, stackShortfall } from "../src/tools/freerouting.ts"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { buildBoard } from "../src/tools/board.ts"
import { markingTsci, slow, tempDir } from "./helpers.ts"
import { fixtureContract } from "./fixture.ts"

const printer = () => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...PRINTER_DESIGN, cncTargets: PRINT_TARGETS, cnc: PRINTER_MACHINE } } as typeof b
	return { ...s0, values: { ...s0.values, parts: completePowerTree(PRINTER_DESIGN.parts!, undefined, s0).parts } } as typeof b
}

test("the stack's width: outer and inner copper together at 20 °C, narrower than a 10 °C outer track", () => {
	// 1 oz outer + 0.5 oz inner, IPC-2221 outer k 0.048 and inner k 0.024.
	assert.equal(stackWidthMm(6.25), 1.75)
	assert.equal(stackWidthMm(7.92), 2.4)
	assert.equal(stackWidthMm(9.02), 2.85)
	assert.ok(stackWidthMm(6.25) < ipc2221WidthMm(6.25))
	// 1 oz inner carries more: narrower.
	assert.ok(stackWidthMm(6.25, { riseC: 20, outerOz: 1, innerOz: 1 }) < stackWidthMm(6.25))
})

test("the scripted printer: 4 layers, its bed, heater supply and brick rail on the stack, the hotend's small current not", () => {
	const s = printer()
	assert.equal(boardLayers(s).layers, 4)
	// Whatever the lanes: the stack is sized for 4 layers (lead-2, 3 Dec 2026), so a compact printer isn't put on 2.
	assert.match(boardLayers(s).reason!.detail, /^the heater\/bed stack needs In2: BED_N 6.25 A, BED_P 6.25 A, VHEAT_SW 7.92 A, VMOT 9.02 A/)
	assert.equal(boardLayers({ ...s, values: { ...s.values, outline: { ...s.values.outline!, widthMm: 200, heightMm: 200 } } }).layers, 4)
	const amps = heaterNetAmps(s)
	assert.equal(amps.get("BED_N"), 6.25)
	assert.ok(Math.abs(amps.get("HOTEND_N")! - 40 / 24) < 1e-9)
	assert.deepEqual(heaterStack(s).map((h) => [h.net, h.widthMm, h.vias]), [["BED_N", 1.75, 7], ["BED_P", 1.75, 7], ["VHEAT_SW", 2.4, 9], ["VMOT", 2.85, 11], ["VIN_RAW", 2.85, 11]])
	// VIN_RAW, from the brick's jack to the input fuse F2, carries VMOT's whole current (BRI-145, lead-6's F5).
	// The regions of In2 keep the stack's width, not the 10 °C track's; the other rails keep theirs.
	const need = planeNeed(s)
	assert.equal(need.get("BED_N"), 1.75)
	assert.equal(need.get("VMOT_SW"), supplyWidths(s).get("VMOT_SW"))
})

test("a board with no heaters has no heater stack", () => {
	const b = fixtureContract()
	assert.deepEqual(heaterStack(b), [])
	assert.equal(heaterNetAmps(b).size, 0)
})

test("the vias' shortfall fails the layout, by net and pad row", () => {
	const ok = "heater stack BED_N: 1.75 mm corridor, 12 vias along it, drain vias Q4 7, need 7 each\n"
	assert.equal(stackShortfall(ok), null)
	const short = stackShortfall(ok + "heater stack VHEAT_SW: 2.40 mm corridor, 5 vias along it (the fewest over 2 pieces of In2), drain vias Q7 6, need 9 each\n")
	assert.equal(short, "the heater stack is short of vias: VHEAT_SW has 5 of 9 vias between its B.Cu pour and In2 (in its piece of In2 with the fewest); VHEAT_SW has 6 of 9 vias at Q7's pads")
	assert.equal(stackShortfall("heater stack VMOT: 2.85 mm corridor, 20 vias along it, drain vias none, need 11 each"), null)
})

test("without Freerouting the printer's board is not built: no heater copper, a reason the user can act on", async () => {
	// The free path (no jar, as BRINGUP_FREEROUTING=off): it stops before any tscircuit build, naming the nets.
	const tsci = markingTsci()
	const env = { root: "/nonexistent", tsci: tsci.bin, kicad: null } as never
	await assert.rejects(buildBoard(env, tempDir(), printer(), 1), (e: Error) => {
		assert.match(e.message, /heater and bed copper of this printer \(BED_N, BED_P, VHEAT_SW, VMOT, VIN_RAW\) needs the Freerouting router/)
		assert.match(e.message, /would overheat/)
		assert.match(e.message, /npm run setup/)
		assert.match(e.message, /npx bringup-mcp setup routing`.*then build again$/)
		return true
	})
	assert.equal(tsci.ran(), false, "it ran tscircuit")
})

test("a stacked net in pieces of In2 is one conductor only when its B.Cu corridor brings all its vias to every piece", () => {
	const s = printer()
	const o = s.values.outline!
	const [w, h] = [o.widthMm / 2, o.heightMm / 2]
	const board = [{ x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h }]
	const corner = [{ x: w - 1, y: h - 1 }, { x: w, y: h - 1 }, { x: w, y: h }, { x: w - 1, y: h }]
	// VMOT: a corridor long enough for its 11 vias (the heater nets' parts now sit side by side, 4 Dec 2026: their short
	// corridors have room for fewer vias than they need, and their In2 regions are one piece, so they are never bridged).
	const piece = (outline: typeof board) => ({ net: "VMOT", outline, cells: 1, neckMm: 5 })
	// Each piece under the whole corridor: room for its vias in both.
	assert.ok(stackBridged(s, [piece(board), piece(board)]).has("VMOT"))
	// A piece the corridor never crosses has no path: still split. One piece alone is never in question.
	assert.ok(!stackBridged(s, [piece(board), piece(corner)]).has("VMOT"))
	assert.ok(!stackBridged(s, [piece(board)]).has("VMOT"))
})

test("with Freerouting the printer's board is Freerouting's or none: no tscircuit layout, which would lack the heater copper", { skip: slow }, async () => {
	// 44 s of layout planning (slow). The jar present, tsci absent: Freerouting's layout fails at once, and no tscircuit layout is tried in its place.
	const root = tempDir()
	mkdirSync(join(root, dirname(FREEROUTING_JAR)), { recursive: true })
	writeFileSync(join(root, FREEROUTING_JAR), "")
	const env = { root, tsci: "/nonexistent/tsci", kicad: null } as never
	const dir = tempDir()
	await assert.rejects(buildBoard(env, dir, printer(), 1), /Freerouting's layout of the heater stack \(BED_N, BED_P, VHEAT_SW, VMOT, VIN_RAW\) didn't build/)
	const timing = JSON.parse(readFileSync(join(dir, "timing.json"), "utf8"))
	const layouts = JSON.stringify(timing)
	assert.match(layouts, /the heater stack, laid only by Freerouting: BED_N 6.25 A on a 1.75 mm B.Cu corridor over In2, vias every 1.3 mm/)
	assert.doesNotMatch(layouts, /"router":"tscircuit"/)
})

test("each heater corridor joins only the parts that carry its current, not the net's capacitors, dividers or test pads", () => {
	const s = printer()
	const refs = Object.fromEntries(heaterStack(s).map((h) => [h.net, [...h.refs].sort()]))
	// Printer mock 1 (4 Dec 2026): VMOT's corridor over all 13 parts on the net walled B.Cu and In2 off, and Freerouting
	// timed out on both builds.
	// The input fuse F2 (VIN_RAW to VMOT) and the hotend's branch fuse F3 (VHEAT_SW to the hotend's terminal, BRI-145)
	// take the jack's and the plug's place on these nets: the corridor joins the fuse that passes the current.
	assert.deepEqual(refs.VMOT, ["F2", "Q2", "Q7"])
	assert.deepEqual(refs.VHEAT_SW, ["F1", "F3", "Q7"])
	assert.deepEqual(refs.BED_N, ["J5", "Q4"])
})

test("printer mock 2's 83x67 board: the next size from its pin density, and the bed's fuse, plug and MOSFET placed together", async () => {
	const { stackRetrySize, STACK_ROUTED_PINS_PER_CM2, layoutBoard, powerPlaneRegions } = await import("../src/codegen/circuit.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/printer-mock2-rev12.json", import.meta.url), "utf8"))
	const next = stackRetrySize(s)!
	// Mock 3 at 112×84 (1.75 per cm²): under the density, no size is named (a larger board won't help).
	assert.equal(stackRetrySize({ ...s, values: { ...s.values, outline: { ...s.values.outline, widthMm: 112, heightMm: 84 } } }), null)
	// 165 connected pins (ground's aside) on 83x67: 2.97 per cm², brought to 2.1.
	assert.deepEqual([next.widthMm, next.heightMm], [99, 80])
	assert.match(next.why, /165 connected pins, 2\.97 per cm²/)
	assert.ok((165 / (next.widthMm * next.heightMm)) * 100 <= STACK_ROUTED_PINS_PER_CM2)
	// BED_P (the fuse F1 to the plug J5) was 2 pieces of In2 with J5 and Q4 at the far edge (mock 2): one piece now.
	const l = layoutBoard(s)
	const regions = powerPlaneRegions(s, new Map(l.parts.map((b) => [b.ref, b])), l.antennaZone ?? null)
	// The heater rails. VMOT at this size (the printer starts at 100x80 since 4 Dec 2026): the e-stop's exit kept clear
	// costs it 2 pieces here, and the layout without that keep box places 2 parts fewer; every rail whole at 100x80 is
	// test/series-switch-placement.test.ts on printer mock 3's contract.
	for (const net of ["BED_P", "BED_N", "VHEAT_SW", "HOTEND_N"]) assert.equal(regions.filter((r) => r.net === net).length, 1, net)
	const at = (r: string) => l.parts.find((p) => p.ref === r)!
	assert.ok(Math.hypot(at("J5").x - at("F1").x, at("J5").y - at("F1").y) < 15, "the bed's plug beside its fuse")
})

test("printer mock 5: a heater board's routing room is a listed size reason, heater-stack, and holds only near its floor", async () => {
	// The parts placed on 73×77 (2.94 pins per cm²) and compacting took the board there from 100×80 (4 Dec 2026).
	const { spaceChecks, heaterRoom, sizeReasonHolds } = await import("../src/contract/space.ts")
	const { stackRoutedAreaMm2 } = await import("../src/codegen/circuit.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/printer-mock5-rev11.json", import.meta.url), "utf8"))
	assert.deepEqual(stackRoutedAreaMm2(s), { areaMm2: 7858, pins: 165 })
	// No reason: the slack is flagged, and the message names the room and the reason to record.
	const slack = spaceChecks(s).find((v) => v.kind === "space-slack")
	assert.match(slack!.message, /165 connected pins route in time on 4 layers at 2.1 per cm² at most, 7858 mm² \(e.g. 100×79 mm\): that room is a listed reason, sizeReason "heater-stack"/)
	assert.deepEqual(heaterRoom(s), { widthMm: 100, heightMm: 79, areaMm2: 7858, pins: 165 })
	// Recorded: it holds at 100×80, and no slack; at 120×96 it doesn't (that is slack again).
	const reason = { kind: "heater-stack" as const, detail: "165 connected pins at 2.1 per cm²" }
	const at = (w: number, h: number) => ({ ...s, values: { ...s.values, outline: { ...s.values.outline, widthMm: w, heightMm: h, sizeReason: reason } } })
	assert.ok(sizeReasonHolds(at(100, 80), reason))
	assert.deepEqual(spaceChecks(at(100, 80)).filter((v) => v.kind === "space-slack"), [])
	assert.ok(!sizeReasonHolds(at(120, 96), reason))
})

test("printer mock 6: a series switch's pad row needs vias for its own output's current, not the whole net's", async () => {
	// VMOT's 11 vias (heaters and motors) were asked of the heater switch Q7's source row (it passes the heaters' 7.92 A)
	// and the e-stop Q2's (the motors'): 6 and 9 fitted and the build failed (4 Dec 2026).
	const { heaterStack } = await import("../src/codegen/circuit.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/printer-mock6-rev13.json", import.meta.url), "utf8"))
	const vmot = heaterStack(s).find((h) => h.net === "VMOT")!
	assert.equal(vmot.vias, 11)
	assert.equal(vmot.rowVias.Q7, 9)
	// Q2: the motors' peak, (1.2 + 1.2 + 1.2 + 0.8) A RMS × √2 = 6.22 A (under the brick's 11.67 A), 7 vias; not the
	// rail's recorded 1100 mA, an average.
	const { motorsPeakA } = await import("../src/codegen/circuit.ts")
	assert.equal(Math.round(motorsPeakA(s)! * 100) / 100, 6.22)
	assert.equal(vmot.rowVias.Q2, 7)
	// The check reads each row against its own need ("Q7 6/9"), the others against the net's ("Q4 7").
	assert.equal(stackShortfall("heater stack VMOT: 2.85 mm corridor, 13 vias along it, drain vias Q7 9/9, Q2 3/3, need 11 each\n"), null)
	assert.match(stackShortfall("heater stack VMOT: 2.85 mm corridor, 13 vias along it, drain vias Q7 6/9, Q2 3/3, need 11 each\n")!, /VMOT has 6 of 9 vias at Q7's pads/)
})

// Printer mock 8 (5 Dec 2026): Freerouting left "2 unrouted", VMOT's three pieces the heater corridor joins after it;
// KiCad's count on the finished board (freeroute.py ses) is 0 and decides.
test("the ses step's KiCad count of unconnected items is read; absent, null", async () => {
	const { sesUnconnected } = await import("../src/tools/freerouting.ts")
	assert.equal(sesUnconnected("heater stack VMOT: 2.85 mm corridor, 13 vias along it\nunconnected after the copper: 0\n"), 0)
	assert.equal(sesUnconnected("unconnected after the copper: 3"), 3)
	assert.equal(sesUnconnected("heater stack VMOT: ..."), null)
})

// lead-2 (5 Dec 2026): KiCad's count overrules Freerouting's only with the DRC clean of shorts, clearance errors and
// unconnected items, so a pour can't hide a short. Mock 8's finished board: 0 errors, 0 unconnected.
test("Freerouting's count overruled only on a DRC with no short, clearance error or unconnected item", async () => {
	const { kicadJoinedRefused } = await import("../src/tools/freerouting.ts")
	assert.equal(kicadJoinedRefused({ unconnected: 0, byType: { via_dangling: 2, silk_overlap: 6 } }), null)
	assert.match(kicadJoinedRefused({ unconnected: 0, byType: { shorting_items: 1 } })!, /1 shorting_items/)
	assert.match(kicadJoinedRefused({ unconnected: 0, byType: { clearance: 3 } })!, /3 clearance/)
	assert.match(kicadJoinedRefused({ unconnected: 2, byType: {} })!, /2 unconnected/)
	assert.match(kicadJoinedRefused(null)!, /didn't run/)
})
