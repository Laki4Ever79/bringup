// Real CNC run 3 (28 Nov 2026): the e-stop MOSFET Q2 (VMOT in, VMOT_SW out) and the buck U10 (VIN on VMOT) sat at the
// board's centre while the jack J2 feeding VMOT sat in a corner. On the power layer (In2) VMOT fell into three islands
// (necks 12, 1 and 6 mm) across VMOT_SW's drivers, VMOT_SW narrowed to 2 mm, and the architect grew the board twice for
// nothing. A series power switch now goes beside the connector that feeds it, with its input rail's parts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { forgetLayerShortfall, layoutBoard, powerPlaneRegions, recordLayerShortfall, supplyWidths } from "../src/codegen/circuit.ts"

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
		assert.ok(mine[0].neckMm >= supplyWidths(s).get(net)!, `${net} neck ${mine[0].neckMm} mm`)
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
// came back in all three real builds. The measured layer count is part of the layout's cache key.
test("a layout made before the board was measured to need 4 layers isn't reused for the 4-layer build", () => {
	const s0 = JSON.parse(readFileSync(new URL("./fixtures/printer-mock-rev11.json", import.meta.url), "utf8"))
	const s = { ...s0, values: { ...s0.values, outline: { ...s0.values.outline, widthMm: 100, heightMm: 80, layers: undefined } } }
	const onTwo = layoutBoard(s).parts.find((p) => p.ref === "Q2")!
	recordLayerShortfall(s, "the board didn't route on 2 layers (test)")
	try {
		const onFour = layoutBoard(s).parts.find((p) => p.ref === "Q2")!
		assert.notDeepEqual([onFour.x, onFour.y], [onTwo.x, onTwo.y], "re-laid out once measured")
		const regions = powerPlaneRegions(s)
		for (const net of ["VMOT", "VMOT_SW"]) assert.equal(regions.filter((r) => r.net === net).length, 1, net)
	} finally {
		forgetLayerShortfall(s)
	}
})
