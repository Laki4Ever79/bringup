// One current model (BRI-186, lead-2, 10 Dec 2026): the track widths, pours, track-width checks and the connector check
// read one function (circuit.ts netCurrents). Before, the widths had their own model without the spindle and the stepper
// coils: the mill's SPINDLE_N (3.13 A) and its coils (1.2 A) were routed at the default track, and the spindle's current
// reached neither VMOT_SW nor the brick's input.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { heaterNetAmps, netCurrents, routedWidths, seriesLinks, supplyWidths, wideTracks } from "../src/codegen/circuit.ts"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS } from "../src/inference/scripts.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { narrowNets, netCopper } from "../src/tools/track-widths.ts"
import { fixtureContract } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const mill = () => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...CNC_DESIGN, cncTargets: CNC_TARGETS, cnc: CNC_MACHINE } } as typeof b
	return { ...s0, values: { ...s0.values, parts: completePowerTree(CNC_DESIGN.parts!, undefined, s0).parts } } as typeof b
}
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as ContractSnapshot

test("the mill: the spindle's current through its switch onto SPINDLE_SHUNT, summed onto VMOT_SW, VMOT and the brick's input", () => {
	const s = mill()
	const sp = (s.values.cnc as unknown as { spindle: { watts: number; volts: number } }).spindle
	const spindle = sp.watts / sp.volts
	const links = seriesLinks(s).map((l) => `${l.to}<-${l.from} ${l.how}`)
	for (const l of ["SPINDLE_SHUNT<-SPINDLE_N switch", "VMOT_SW<-SPINDLE_N load", "VMOT<-VMOT_SW switch", "VIN_RAW<-VMOT fuse"]) assert.ok(links.includes(l), `${l} in ${links.join(", ")}`)
	const c = netCurrents(s)
	assert.equal(c.get("SPINDLE_N")!.amps, spindle)
	assert.equal(c.get("SPINDLE_SHUNT")!.amps, spindle)
	assert.match(c.get("SPINDLE_SHUNT")!.what, /the spindle's 75 W at 24 V, through the switch Q\d+/)
	const rail = (s.values.rails ?? []).find((r) => r.name === "VMOT")!.loadMa / 1000
	for (const n of ["VMOT_SW", "VMOT", "VIN_RAW"]) assert.equal(c.get(n)!.amps.toFixed(3), (rail + spindle).toFixed(3), n)
	// Every one of those nets gets its IPC-2221 width, the coils too.
	const w = supplyWidths(s)
	assert.equal(w.get("SPINDLE_N"), 1.45)
	assert.equal(w.get("SPINDLE_SHUNT"), 1.45)
	assert.equal(w.get("VMOT_SW"), 2.2)
	for (const n of ["X_A1", "Y1_B2", "Z_A2"]) assert.equal(w.get(n), 0.4, n)
})

test("a width over a track's limit is no clamp: the mill's wide nets are routed by Freerouting at their widths", () => {
	const s = mill()
	const wide = new Map(wideTracks(s))
	for (const n of ["VMOT_SW", "SPINDLE_N", "SPINDLE_SHUNT"]) assert.equal(wide.get(n), supplyWidths(s).get(n), n)
	assert.equal(routedWidths(s, true).get("VMOT_SW"), 2.2)
})

test("an older printer whose heater plugs carry no plus net still puts the heaters' current on their supply", () => {
	const s = fixture("printer-mock-rev11.json")
	const heat = heaterNetAmps(s)
	const amps = netCurrents(s)
	// Rev 11: the heaters' 7.92 A and the motors' 1.1 A on VMOT_SW and the brick's rail, as before the one model.
	assert.equal(heat.get("VMOT_SW")!.toFixed(3), "9.017")
	assert.equal(heat.get("VMOT")!.toFixed(3), "9.017")
	assert.match(amps.get("VMOT_SW")!.what, /on its supply VMOT_SW/)
})

const seg = (x0: number, y0: number, x1: number, y1: number, w: number) => `  (segment (start ${x0} ${y0}) (end ${x1} ${y1}) (width ${w}) (layer "F.Cu") (net 1) (uuid "u"))`
const pcb = (segs: string[]) => [`(kicad_pcb`, `  (net 0 "")`, `  (net 1 "X_A1")`, ...segs, `)`].join("\n")

test("a coil's width is judged on its track away from the pads: necks into the QFN and the plug pass, a narrow run doesn't", () => {
	const need = new Map([["X_A1", 0.4]])
	// 0.6 mm at 0.25 out of the TMC2209's QFN pad, 3 mm at width, 0.6 mm at 0.25 into the plug: 1.2 of 4.2 mm narrow.
	const necked = netCopper(pcb([seg(0, 0, 0.6, 0, 0.25), seg(0.6, 0, 3.6, 0, 0.4), seg(3.6, 0, 4.2, 0, 0.25)]), need)
	assert.equal(necked[0].neckMm.toFixed(1), "1.2")
	assert.deepEqual(narrowNets(necked), [])
	// The same narrow pieces in the middle of the run are no necks.
	const middle = netCopper(pcb([seg(0, 0, 1.5, 0, 0.4), seg(1.5, 0, 2.7, 0, 0.25), seg(2.7, 0, 4.2, 0, 0.4)]), need)
	assert.equal(middle[0].neckMm, 0)
	assert.equal(narrowNets(middle)[0]?.net, "X_A1")
	// All of it at 0.25.
	assert.equal(narrowNets(netCopper(pcb([seg(0, 0, 4.2, 0, 0.25)]), need))[0]?.net, "X_A1")
})

// Bigger 2-layer first (the user's choice, 11 Dec 2026, BRI-186): the CNC's minimum grows for its wide rails' lanes, as
// before; once a 2-layer build has fallen short (board.ts onFour records it), its rails ride In2 and its compact board is
// the one without lanes: 82x67 (adopt built it on 4 layers at 83x66).
test("the CNC fixture grows for its lanes on 2 layers, and comes back to 82x67 once a 2-layer build was measured short", async () => {
	const { compactOutline, minimumBoard } = await import("../src/contract/space.ts")
	const { forgetLayerShortfall, recordLayerShortfall } = await import("../src/codegen/circuit.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/cnc-81x66.json", import.meta.url), "utf8"))
	assert.equal(minimumBoard(s)?.limitedBy, "rail-copper")
	assert.deepEqual(compactOutline(s), { widthMm: 88, heightMm: 72 })
	recordLayerShortfall(s, "the board didn't route on 2 layers (test)")
	try {
		assert.notEqual(minimumBoard(s)?.limitedBy, "rail-copper")
		// Placement-limited: 82x67, the compact size board-pass's header names (adopt's cnc built 4L at 83x66, the same area).
		assert.deepEqual(compactOutline(s), { widthMm: 82, heightMm: 67 })
	} finally {
		forgetLayerShortfall(s)
	}
})

// board-pass rebuilds only a case it sized itself (lead-2, 12 Dec 2026): a fixture at its own size is a run's outline.
test("board-pass: a fixture built at its own size is never rebuilt smaller, measured onto 4 layers or not", async () => {
	const { rebuildSize } = await import("../scripts/board-pass.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/arm-mock-rev14.json", import.meta.url), "utf8"))
	assert.equal(rebuildSize("arm", s, {}, { measured4L: true }), null)
	assert.equal(rebuildSize("cnc", s, { sizeMm: "88×72" }, { measured4L: false }), null)
	assert.equal(rebuildSize("cnc-tight", s, { sizeMm: "81×66" }, { measured4L: true }), null)
})

// A load's own nets narrow on the routed board warn; a supply net still holds (lead-2, 12 Dec 2026).
test("a coil or spindle net narrower than its width is a named warning; a supply net's is a hold", async () => {
	const { checkConsistency } = await import("../src/contract/consistency.ts")
	const { stubBoard } = await import("../src/tools/stubs.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/cnc-81x66.json", import.meta.url), "utf8"))
	const o = s.values.outline
	const board = { ...stubBoard(s, 9, ""), widthMm: o.widthMm, heightMm: o.heightMm, narrowNets: [
		{ net: "X_A1", needMm: 0.4, totalMm: 68, atWidthMm: 25, neckMm: 0 },
		{ net: "SPINDLE_N", needMm: 1.45, totalMm: 96, atWidthMm: 12, neckMm: 0 },
		{ net: "VMOT_SW", needMm: 2.2, totalMm: 159, atWidthMm: 41, neckMm: 0 },
	] }
	const v = checkConsistency(s, { board } as never, "").filter((x) => x.kind === "track-width-narrow" && /^(Track )?(X_A1|SPINDLE_N|VMOT_SW)\b/.test(x.message))
	const by = (n: string) => v.find((x) => x.message.includes(`${n} `))!
	for (const n of ["X_A1", "SPINDLE_N"]) {
		assert.equal(by(n).severity, "warn", n)
		assert.match(by(n).message, new RegExp(`^Track ${n} should be [\\d.]+ mm wide .* check these track widths in KiCad before ordering`))
	}
	assert.notEqual(by("VMOT_SW").severity, "warn")
	assert.deepEqual(by("VMOT_SW").affects, ["architect"])
})
