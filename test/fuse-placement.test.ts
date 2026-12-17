// A series fuse sits at its entry (lead-2, 10 Dec 2026): the input fuse F2 beside the brick's jack J2, a branch fuse
// beside its plug, so the stub between them (VIN_RAW, HOTEND_F, FAN_F, BED_P: fuseStubs) is a few mm of copper. Slot 9's
// mocks had F2's IN pad 12.6 mm from J2's on both machines: VIN_RAW, the machine's whole current, on 12 mm of track.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { fuseStubGaps, layoutBoard } from "../src/codegen/circuit.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { fixtureContract } from "./fixture.ts"

const machine = (design: typeof CNC_DESIGN, cnc: unknown, cncTargets: unknown) => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...design, cncTargets, cnc } } as typeof b
	const s1 = { ...s0, values: { ...s0.values, parts: completePowerTree(design.parts!, undefined, s0).parts } } as typeof b
	return { ...s1, values: { ...s1.values, outline: { ...s1.values.outline!, layers: 4 as const } } } as typeof b
}
// The bound, from the parts (fuseStubGaps): the plug's stub pad to the edge of its box (courtyard), the fuse's the same, the
// two boxes touching, and FUSE_PLACE_SLACK_MM. The mock's Mini-Fit J2 (VIN 3.0 mm in from its box) and the Keystone 3568
// holder F2 (IN 2.0 mm in): 7.5 mm.
const stubGaps = (s: ReturnType<typeof machine>) => fuseStubGaps(s, layoutBoard(s).parts)

test("each fuse sits at its plug: the stub's pads no further apart than the two parts' insets allow, on the mill and the printer", () => {
	for (const [name, s] of [["mill", machine(CNC_DESIGN, CNC_MACHINE, CNC_TARGETS)], ["printer", machine(PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS)]] as const) {
		const g = stubGaps(s)
		console.log(name, JSON.stringify([...g]))
		assert.ok(g.has("VIN_RAW"), name)
		for (const [n, { gap, bound }] of g) assert.ok(gap <= bound, `${name}: ${n}'s pads ${gap} mm apart, over ${bound} mm`)
	}
})
