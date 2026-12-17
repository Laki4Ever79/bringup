// A series switch's direction (BRI-118, lead-2, 10 Dec 2026). On the CNC mock of slot 13 (fixture cnc-mock13-fuse: the
// input fuse F2 between the jack's VIN_RAW and VMOT) the e-stop Q2 came out VMOT_SW to VMOT: the spindle's screw terminal
// J3 (POS on VMOT_SW, NEG on SPINDLE_N) counted as a supply bringing VMOT_SW in. Q2 was placed by J3, not behind F2, and
// VMOT fell into 2 pieces on In2. The part says its own direction first (a P-MOSFET from its source to its drain, a fuse
// from IN to OUT); only a supply's plug, its other pins on ground, brings a rail in.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { seriesSwitches } from "../src/codegen/circuit.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const mock = (): ContractSnapshot => JSON.parse(readFileSync(new URL("./fixtures/cnc-mock13-fuse.json", import.meta.url), "utf8"))
const dir = (s: ContractSnapshot, ref: string) => {
	const x = seriesSwitches(s).switches.find((w) => w.ref === ref)
	return x ? `${x.input} -> ${x.output}` : "none"
}

test("the CNC's e-stop Q2 (a P-MOSFET) runs from its source on VMOT to its drain on VMOT_SW, behind the input fuse", () => {
	const s = mock()
	assert.equal(dir(s, "F2"), "VIN_RAW -> VMOT")
	assert.equal(dir(s, "Q2"), "VMOT -> VMOT_SW")
})

test("a load's plug no longer brings its rail in: the spindle terminal J3 (NEG on SPINDLE_N) supplies nothing", () => {
	assert.deepEqual([...seriesSwitches(mock()).supplies].sort(), ["VIN_RAW"])
})

test("a supply's plug still brings its rail in: the same J3 with its NEG on ground supplies VMOT_SW", () => {
	const s = mock()
	const parts = (s.values.parts ?? []).map((p) => (p.ref === "J3" ? { ...p, nets: { ...p.nets, NEG: "GND" } } : p))
	assert.deepEqual([...seriesSwitches({ ...s, values: { ...s.values, parts } }).supplies].sort(), ["VIN_RAW", "VMOT_SW"])
	// Q2 still says its own direction from its pins.
	assert.equal(dir({ ...s, values: { ...s.values, parts } }, "Q2"), "VMOT -> VMOT_SW")
})
