// A net a fuse splits off a current path carries what crosses the fuse (BRI-145; lead-6's F5 and lead-2, 9 Dec 2026):
// slot 8's mocks routed VIN_RAW, between the brick's jack and the input fuse F2, at the fab's 0.2 mm with no width asked
// and no check, and the printer's HOTEND_F, between the branch fuse F3 and the hotend's plug, the same.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { fuseStubs, heaterNetAmps, heaterStack, MAX_TRACK_MM, netTraceWidths, planeRails, routedWidths, seriesLinks, flowCurrents, supplyWidths } from "../src/codegen/circuit.ts"
import { heaterStackNeedsFreerouting } from "../src/tools/freerouting.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { narrowNets, netCopper } from "../src/tools/track-widths.ts"
import { fixtureContract } from "./fixture.ts"

const machine = (design: typeof CNC_DESIGN, cnc: unknown, cncTargets: unknown) => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...design, cncTargets, cnc } } as typeof b
	return { ...s0, values: { ...s0.values, parts: completePowerTree(design.parts!, undefined, s0).parts } } as typeof b
}
const mill = () => machine(CNC_DESIGN, CNC_MACHINE, CNC_TARGETS)
// The mill with a 5 W spindle (0.21 A): VIN_RAW carries the motors' 1.1 A and it, a track's 0.45 mm. With the GS-775's 75 W
// (3.13 A, summed onto VMOT_SW, VMOT and VIN_RAW since BRI-186) it is 2.2 mm, too wide for a track, and keeps its region.
const smallSpindleMill = () => machine(CNC_DESIGN, { ...CNC_MACHINE, spindle: { ...(CNC_MACHINE as { spindle: object }).spindle, watts: 5 } } as typeof CNC_MACHINE, CNC_TARGETS)
const printer = () => machine(PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS)

test("the input fuse's IN net, VIN_RAW, is asked for the same width as VMOT, on the mill and the printer", () => {
	for (const s of [mill(), printer()]) {
		const w = supplyWidths(s)
		assert.ok(w.get("VMOT")! > 0.2)
		assert.equal(w.get("VIN_RAW"), w.get("VMOT"))
		assert.equal(routedWidths(s, true).get("VIN_RAW"), routedWidths(s, true).get("VMOT"))
	}
})

test("a narrow VIN_RAW is named by the track-width check, as VMOT would be", () => {
	const s = mill()
	const need = routedWidths(s, true)
	const pcb = `(kicad_pcb
		(net 1 "VIN_RAW")
		(net 2 "VMOT")
		(segment (start 0 0) (end 20 0) (width 0.2) (layer "F.Cu") (net 1))
		(segment (start 0 5) (end 20 5) (width ${need.get("VMOT")}) (layer "F.Cu") (net 2)))`
	assert.deepEqual(narrowNets(netCopper(pcb, need)).map((n) => n.net), ["VIN_RAW"])
})

test("the printer: VIN_RAW carries every heater and the motors, on the stack between the jack and F2; HOTEND_F the hotend's current", () => {
	const s = printer()
	const amps = heaterNetAmps(s)
	assert.equal(amps.get("VIN_RAW"), amps.get("VMOT"))
	assert.equal(amps.get("HOTEND_F"), amps.get("HOTEND_N"))
	const vin = heaterStack(s).find((h) => h.net === "VIN_RAW")!
	assert.deepEqual([...vin.refs].sort(), ["F2", "J2"])
	assert.ok(supplyWidths(s).get("HOTEND_F")! > 0.2)
})

test("the links come from the parts' pins, not a list of nets: each fuse IN from OUT, each two-terminal load minus to plus", () => {
	const links = seriesLinks(printer()).map((l) => `${l.to}<-${l.from} ${l.how} ${l.via}`)
	for (const l of ["VIN_RAW<-VMOT fuse F2", "VHEAT_SW<-HOTEND_F fuse F3", "VMOT_SW<-FAN_F fuse F4", "VHEAT_SW<-BED_P fuse F1", "HOTEND_F<-HOTEND_N load J4"]) assert.ok(links.includes(l), l)
	assert.ok(!links.some((l) => /GND/.test(l)), "never through ground")
})

test("a load carries only from its own minus net to its plus net, never a shared supply's figure onto its own net (lead-6's F6)", () => {
	const s = printer()
	// The hotend's plug straight on VHEAT_SW, no branch fuse: HOTEND_N stays the hotend's own current, not all the heaters'.
	const parts = s.values.parts!.filter((p) => p.ref !== "F3").map((p) => (p.ref === "J4" ? { ...p, nets: { ...p.nets, POS: "@VHEAT_SW" } } : p))
	const amps = heaterNetAmps({ ...s, values: { ...s.values, parts } })
	assert.equal(amps.get("HOTEND_N")!.toFixed(2), "1.67")
	assert.equal(amps.get("VHEAT_SW")!.toFixed(2), "7.92")
	// The fans' own nets take nothing from their supply.
	assert.deepEqual([...heaterNetAmps(s).keys()].filter((n) => /^FAN/.test(n)), [])
	assert.ok(!seriesLinks(s).some((l) => l.how === "load" && /_N$/.test(l.to)), "never into a minus net")
})

test("a fan plug on VMOT_SW: its return net never takes VMOT_SW's figure, whatever VMOT_SW carries (lead-2, 9 Dec 2026)", () => {
	const s = printer()
	// The fans' plugs moved onto VMOT_SW (no branch fuse), VMOT_SW carrying a heater-sized 9 A: the returns get no figure
	// from it (the fans' own current, tens of mA, is on no record), and VMOT_SW keeps its own.
	const parts = s.values.parts!.filter((p) => p.ref !== "F4").map((p) => (p.role === "fan" ? { ...p, nets: { ...p.nets, POS: "@VMOT_SW" } } : p))
	const t = { ...s, values: { ...s.values, parts } }
	const seed = (net: string, amps: number) => ({ nets: [net], amps, what: net, kind: "load" as const })
	const m = flowCurrents(t, [seed("VMOT_SW", 9)])
	assert.ok(![...m.keys()].some((n) => /^FAN/.test(n)), [...m.keys()].join(","))
	assert.equal(m.get("VMOT_SW")!.amps, 9)
	// A return with a figure of its own adds to its plus net (one supply carries the sum of what hangs off it: BRI-186,
	// lead-2, 10 Dec 2026), never the other way.
	const up = flowCurrents(t, [seed("VMOT_SW", 0.1), seed("FAN_PART_N", 0.2)])
	assert.equal(up.get("VMOT_SW")!.amps.toFixed(2), "0.30")
	assert.equal(up.get("FAN_PART_N")!.amps, 0.2)
})

test("a fuse stub a track can carry gets no region of In2 of its own; one too wide for a track keeps its region and its stack (slot 9, 10 Dec 2026)", () => {
	// The CNC on 4 layers: VIN_RAW, J2 to F2 and nothing else, 0.35 mm. Its own region cut VMOT_SW's in two (slot 9), and the
	// track under it stayed 0.2 mm: now it is a track at VMOT's width, which the track-width check judges.
	const m = smallSpindleMill()
	const cnc4 = { ...m, values: { ...m.values, outline: { ...m.values.outline!, layers: 4 as const } } }
	assert.deepEqual([...fuseStubs(cnc4)], ["VIN_RAW"])
	assert.ok(!planeRails(cnc4).includes("VIN_RAW"))
	assert.deepEqual(planeRails(cnc4).sort(), ["VMOT", "VMOT_SW"])
	assert.equal(routedWidths(cnc4, true).get("VIN_RAW"), 0.45)
	// The real spindle: VIN_RAW too wide for a track keeps its region.
	const full = { ...mill(), values: { ...mill().values, outline: { ...mill().values.outline!, layers: 4 as const } } }
	assert.ok(planeRails(full).includes("VIN_RAW") && routedWidths(full, true).get("VIN_RAW")! > MAX_TRACK_MM)
	// The printer: HOTEND_F (0.65 mm) is a track; VIN_RAW (6.25 mm as a track, 9 A) stays on In2 and in the heater stack (2.85 mm, B.Cu and In2), never a
	// thin track (lead-6, lead-2).
	const p = printer()
	assert.ok(fuseStubs(p).has("HOTEND_F") && fuseStubs(p).has("VIN_RAW"))
	assert.ok(!planeRails(p).includes("HOTEND_F"))
	assert.ok(planeRails(p).includes("VIN_RAW") && planeRails(p).includes("BED_P"))
	assert.equal(heaterStack(p).find((h) => h.net === "VIN_RAW")!.widthMm, 2.85)
	// A rail with any other part on it is no stub: VMOT_SW feeds the drivers.
	assert.ok(!fuseStubs(p).has("VMOT_SW") && !fuseStubs(p).has("VHEAT_SW"))
})

test("without Freerouting, a fuse stub past tscircuit's 1 mm cap ends in a hold that names it, never a silent 1 mm track (lead-6's N1, lead-2)", () => {
	// The printer: VIN_RAW (6.25 mm as a track) rides the heater stack, which board.ts refuses to build without the jar, and
	// the refusal lists it.
	const p = printer()
	const stack = heaterStack(p).map((h) => h.net)
	assert.ok(stack.includes("VIN_RAW"))
	assert.match(heaterStackNeedsFreerouting(stack), /\bVIN_RAW\b/)
	// A 2-layer board with no stack whose motor rail carries 5 A: VIN_RAW needs VMOT's width, over 1 mm; tscircuit is asked
	// for the 1 mm cap, and the track-width check, judging against the full need, names VIN_RAW on that copper.
	const m = smallSpindleMill()
	const rails = (m.values.rails ?? []).map((r) => (r.name === "VMOT" ? { ...r, loadMa: 5000 } : r))
	const hot = { ...m, values: { ...m.values, rails } }
	const need = routedWidths(hot, true)
	assert.ok(need.get("VIN_RAW")! > MAX_TRACK_MM, `VIN_RAW needs ${need.get("VIN_RAW")} mm`)
	assert.equal(netTraceWidths(hot).get("VIN_RAW"), MAX_TRACK_MM)
	assert.ok(!planeRails(hot).includes("VIN_RAW"))
	const pcb = `(kicad_pcb
		(net 1 "VIN_RAW")
		(segment (start 0 0) (end 20 0) (width ${MAX_TRACK_MM}) (layer "F.Cu") (net 1)))`
	assert.deepEqual(narrowNets(netCopper(pcb, need)).map((n) => n.net), ["VIN_RAW"])
})
