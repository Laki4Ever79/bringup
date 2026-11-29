// Real CNC run 3 (28 Nov 2026): the e-stop MOSFET Q2 (VMOT in, VMOT_SW out) and the buck U10 (VIN on VMOT) sat at the
// board's centre while the jack J2 feeding VMOT sat in a corner. On the power layer (In2) VMOT fell into three islands
// (necks 12, 1 and 6 mm) across VMOT_SW's drivers, VMOT_SW narrowed to 2 mm, and the architect grew the board twice for
// nothing. A series power switch now goes beside the connector that feeds it, with its input rail's parts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { layoutBoard, powerPlaneRegions, supplyWidths } from "../src/codegen/circuit.ts"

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
