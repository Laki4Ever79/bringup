// A catalog part whose support list only joins its own pins and ground gets those parts on any design (BRI-173 audit,
// 8 Dec 2026): the rover's AHT20 was built without the 10 uF its datasheet asks for on VDD (Fig. 15 note 2), because catalog
// support was applied only to parts a design kind registered a context for.
import assert from "node:assert/strict"
import test from "node:test"
import { supportParts } from "../src/codegen/circuit.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"

test("the rover's AHT20 gets its datasheet's one 10 uF decoupling capacitor from VDD to GND, beside it", () => {
	const s = { revision: 3, versions: {} as never, values: structuredClone(ROVER_BOARD) } as never
	const u2 = supportParts(s).filter((p) => p.near === "U2" && p.spec.kind === "capacitor")
	assert.deepEqual(u2.map((p) => p.spec.value), ["10uF"])
	for (const p of u2) assert.deepEqual([p.a, p.b], [{ ref: "U2", pin: "VDD" }, { net: "GND" }])
})
