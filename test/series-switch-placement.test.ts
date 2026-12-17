// Real CNC run 3 (28 Nov 2026): the e-stop MOSFET Q2 (VMOT in, VMOT_SW out) and the buck U10 (VIN on VMOT) sat at the
// board's centre while the jack J2 feeding VMOT sat in a corner. On the power layer (In2) VMOT fell into three islands
// (necks 12, 1 and 6 mm) across VMOT_SW's drivers, VMOT_SW narrowed to 2 mm, and the architect grew the board twice for
// nothing. A series power switch now goes beside the connector that feeds it, with its input rail's parts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { boardLayers, forgetLayerShortfall, layoutBoard, powerPlaneRegions, recordLayerShortfall, supplyOnlyWidths, supplyWidths } from "../src/codegen/circuit.ts"
import { supplyWiring } from "../src/contract/consistency.ts"

const run3 = () => {
	const s = JSON.parse(readFileSync(new URL("./fixtures/cnc3-real-rev28.json", import.meta.url), "utf8"))
	return { ...s, values: { ...s.values, outline: { ...s.values.outline, layers: 4 } } }
}

test("the switch and the input rail's buck sit beside the jack that feeds them", () => {
	const parts = layoutBoard(run3()).parts
	const at = (ref: string) => parts.find((p) => p.ref === ref)!
	const near = (a: string, b: string) => Math.hypot(at(a).x - at(b).x, at(a).y - at(b).y)
	assert.ok(near("Q2", "J2") < 15, `Q2 is ${near("Q2", "J2").toFixed(1)} mm from J2`)
	assert.ok(near("U10", "J2") < 15, `U10 is ${near("U10", "J2").toFixed(1)} mm from J2`)
})

test("each motor rail is one region of the power layer, wide enough for its peak", () => {
	const s = run3()
	const regions = powerPlaneRegions(s)
	for (const net of ["VMOT", "VMOT_SW"]) {
		const mine = regions.filter((r) => r.net === net)
		assert.equal(mine.length, 1, `${net} in ${mine.length} pieces`)
		assert.ok(mine[0].neckMm >= supplyOnlyWidths(s).get(net)!, `${net} neck ${mine[0].neckMm} mm`)
		// The spindle's 3.13 A on top (BRI-186) needs more than VMOT's In2 neck: never silent, a warning naming the net, the
		// need and the neck (lead-2, 10 Dec 2026).
		if (mine[0].neckMm < supplyWidths(s).get(net)!) {
			const w = supplyWiring(s).find((v) => v.kind === "track-width-narrow" && v.message.startsWith(`${net} carries `))
			assert.ok(w, `${net} neck ${mine[0].neckMm} mm under ${supplyWidths(s).get(net)} mm, not named`)
			assert.equal(w.severity, "warn")
			assert.match(w.message, new RegExp(`needs ${supplyWidths(s).get(net)} mm .* narrows to ${mine[0].neckMm} mm between `))
		}
	}
})

// The printer mock (lead-3, 30 Nov 2026): put on the jack's own spot, the e-stop Q2 had the jack's TVS D2 and bulk C2
// land between it and the drivers, so Q2's drain was a VMOT_SW island inside VMOT on In2 at 100×80, 110×85 and 120×90
// ("a larger board won't help"). The switch now sits a step toward the centre, its input rail's parts at the jack.
test("the printer's switched motor rail is one region of the power layer at any board size", () => {
	const s0 = JSON.parse(readFileSync(new URL("./fixtures/printer-mock-rev11.json", import.meta.url), "utf8"))
	for (const [w, h] of [[100, 80], [110, 85], [120, 90]]) {
		const s = { ...s0, values: { ...s0.values, outline: { ...s0.values.outline, widthMm: w, heightMm: h, layers: 4 } } }
		const regions = powerPlaneRegions(s)
		for (const net of ["VMOT", "VMOT_SW"]) assert.equal(regions.filter((r) => r.net === net).length, 1, `${net} at ${w}×${h}`)
	}
})

// The build tries 2 layers first and measures the need for 4 outside the contract (recordLayerShortfall): the layout made
// on 2 layers (no power layer, nothing to check) was cached and reused for the 4-layer build, so the printer's island
// came back in all three real builds. The measured layer count is part of the layout's cache key. A printer with a heater
// stack is on 4 layers from its estimate since 3 Dec 2026 (boardLayers), so the CNC, estimated at 2, shows it now.
test("a layout made before the board was measured to need 4 layers isn't reused for the 4-layer build", () => {
	const p0 = JSON.parse(readFileSync(new URL("./fixtures/printer-mock-rev11.json", import.meta.url), "utf8"))
	const printer = { ...p0, values: { ...p0.values, outline: { ...p0.values.outline, widthMm: 100, heightMm: 80, layers: undefined } } }
	assert.equal(boardLayers(printer).layers, 4, "the printer's heater stack puts it on 4 layers before any build")
	const s0 = JSON.parse(readFileSync(new URL("./fixtures/cnc-81x66.json", import.meta.url), "utf8"))
	// With its 75 W spindle's current on VMOT_SW (BRI-186) the CNC's lanes sit at the 15 % line and estimate 4 layers before
	// any layout; a 5 W spindle keeps it a 2-layer board, which this test needs.
	const s = { ...s0, values: { ...s0.values, cnc: { ...s0.values.cnc, spindle: { ...s0.values.cnc.spindle, watts: 5 } }, outline: { ...s0.values.outline, layers: undefined } } }
	assert.equal(boardLayers(s).layers, 2)
	// The whole layout, not one part: which parts move depends on the board (Q2 stayed put once the spindle driver's input
	// got its pull-down, 4 Dec 2026).
	const at = (l: ReturnType<typeof layoutBoard>) => l.parts.map((p) => `${p.ref}@${p.x},${p.y}`).join(" ")
	const onTwo = at(layoutBoard(s))
	recordLayerShortfall(s, "the board didn't route on 2 layers (test)")
	try {
		assert.notEqual(at(layoutBoard(s)), onTwo, "re-laid out once measured")
		const regions = powerPlaneRegions(s)
		for (const net of ["VMOT", "VMOT_SW"]) assert.equal(regions.filter((r) => r.net === net).length, 1, net)
	} finally {
		forgetLayerShortfall(s)
	}
})

test("printer mock 3 at 100×80: the e-stop's way out kept clear of the heater switch's parts, every power rail whole on In2", async () => {
	// The brick's J2 in a corner: the heater switch Q7 with its fuse and plugs, and the buck U8 behind them, landed beside the
	// e-stop Q2's drain, and VMOT_SW was an island of In2 in every layout of printer mock 3 (4 Dec 2026).
	const { layoutBoard, powerPlaneRegions } = await import("../src/codegen/circuit.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/printer-mock3-rev11.json", import.meta.url), "utf8"))
	const l = layoutBoard(s)
	const regions = powerPlaneRegions(s, new Map(l.parts.map((b) => [b.ref, b])), l.antennaZone ?? null)
	for (const net of ["VMOT", "VMOT_SW", "BED_P", "BED_N", "VHEAT_SW", "HOTEND_N"]) assert.equal(regions.filter((r) => r.net === net).length, 1, net)
	assert.ok(!l.parts.some((b) => b.ref.startsWith("~")), "no keep box left among the parts")
	// The keep box comes out of the middle of the placed list: the placer's fit index is rebuilt, or the parts placed after
	// it overlap (printer mock 4, 4 Dec 2026: D8 on Q3, Q4 on JX2, 18 box overlaps).
	const over = l.parts.flatMap((a, i) => l.parts.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.01).map((b) => `${a.ref}/${b.ref}`))
	assert.deepEqual(over, [])
})
