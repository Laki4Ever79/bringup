// A part's own pin capacitor sits beside its pin when the part is on the generator's own land pattern (lead-2, 10 Dec
// 2026): the logger's AHT20 (aht20_dfn6) had no known pads in the first layout, so its 10 uF went beside the part's
// centre, 4.27 mm from VDD in a straight line (inside the 5 mm bound, so no retry), and tscircuit routed 5.9-28 mm at
// every width from 45 to 70 mm (lead-5's board-build.int).
import assert from "node:assert/strict"
import { test } from "node:test"
import { LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { footprintFor, layoutBoard, padOffset } from "../src/codegen/circuit.ts"
import { fixtureContract } from "./fixture.ts"

// An 0603's pads are 0.75 mm either side of its centre, along x at rotation 0.
const capPad = (b: { x: number; y: number; rotation: number }, pin: 1 | 2) => {
	const t = (b.rotation * Math.PI) / 180
	const k = pin === 1 ? -0.75 : 0.75
	return { x: b.x + k * Math.cos(t), y: b.y + k * Math.sin(t) }
}

test("the AHT20's 10 uF sits beside its VDD pad at every logger width from 45 to 70 mm, its pin 1 within 3 mm of the pad", () => {
	for (const width of [45, 50, 55, 60, 65, 70]) {
		const s = fixtureContract()
		s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN), outline: { ...LOGGER_DESIGN.outline, widthMm: width } }
		const parts = layoutBoard(s).parts
		const u2 = parts.find((b) => b.ref === "U2")!
		const c5 = parts.find((b) => b.ref === "C5")!
		const aht = s.values.parts!.find((p) => p.ref === "U2")!
		const vdd = padOffset(footprintFor(aht), aht.pins.indexOf("VDD") + 1, u2.rotation)!
		const pad = { x: u2.x + vdd.x, y: u2.y + vdd.y }
		const near = Math.min(...([1, 2] as const).map((k) => Math.hypot(capPad(c5, k).x - pad.x, capPad(c5, k).y - pad.y)))
		assert.ok(near <= 3, `${width} mm: C5 at (${c5.x}, ${c5.y}) rot ${c5.rotation}, ${near.toFixed(2)} mm from VDD at (${pad.x}, ${pad.y})`)
	}
})
