// A module's GND pads, joined inside it, told to KiCad (src/tools/internal-pads.ts). cad's no-Freerouting AHT20 rover
// (9 Dec 2026) failed every layout on top-layer ground pour islands that reached only the ESP32-C3's GND pads; with
// real copper first (ground-islands.int.test.ts), and a jumper pad group only for an island with no via that reaches only
// the module's own GND pads.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { internalPadGroups, islandLines, markInternalPads, moduleOnlyIslands } from "../src/tools/internal-pads.ts"
import { circuitFromContract } from "../src/codegen/circuit.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"

const fixture = JSON.parse(readFileSync("test/data/rover-nofr-r19/internal-pads.json", "utf8")) as { elements: { type: string }[] }
const GND = ["1", "2", "11", "14", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46", "47", "48", "49", "50", "51", "52", "53"]
const U1 = `  (footprint
    "tscircuit:ESP32-C3-MINI-1"
    (layer F.Cu)
    (at 123.6 100 270)
    (attr smd)
    (property "Reference" "U1"
      (at 0 -3 0)
    )
  )
  (footprint
    "tscircuit:R0402"
    (layer F.Cu)
    (property "Reference" "R1"
    )
  )
`

test("the ESP32-C3's GND pads, read from tscircuit's circuit.json, are one group by pad number", () => {
	assert.deepEqual([...internalPadGroups(fixture.elements)], [["U1", [GND]]])
	assert.deepEqual([...internalPadGroups([{ type: "source_component", name: "R1" }])], [])
})

test("the group is written into that footprint only, once, before its Reference", () => {
	const out = markInternalPads(U1, internalPadGroups(fixture.elements))
	assert.ok(out.includes(`    (attr smd)\n    (jumper_pad_groups (${GND.map((n) => `"${n}"`).join(" ")}))\n    (property "Reference" "U1"`), out)
	assert.equal(out.match(/jumper_pad_groups/g)?.length, 1)
	assert.equal(markInternalPads(out, internalPadGroups(fixture.elements)), out, "a second pass changes nothing")
	assert.equal(markInternalPads(U1, new Map([["U9", [["1", "2"]]]])), U1, "a part not on the board: nothing")
})

test("the rover's circuit still tells tscircuit the module's GND pads are joined inside it (the source of the groups)", () => {
	const tsx = circuitFromContract({ revision: 19, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) })
	assert.match(tsx, /internallyConnectedPins=\{\[\["pin1","pin2","pin11","pin14","pin36"/)
})

test("the fallback takes only an island with no via reaching one module's joined pads: not one with a via, a capacitor's, or a mix", () => {
	const groups = internalPadGroups(fixture.elements)
	const isl = (pads: string[], vias = 0, areaMm2 = 1) => ({ net: "GND", layer: "F.Cu", areaMm2, vias, pads })
	const lone = moduleOnlyIslands([isl(["U1.14"], 0, 0.7), isl(["U1.1", "U1.36"], 24, 88.5), isl(["C4.2"], 0, 2.7), isl(["U1.51", "C4.2"]), isl([], 0, 2.2), isl(["U1.3"])], groups)
	assert.deepEqual([...lone].map(([r, is]) => [r, is.map((i) => i.pads)]), [["U1", [["U1.14"]]]])
	assert.deepEqual(islandLines(lone), ["joined through U1's internal GND only: no via spot (F.Cu, 0.7 mm² at U1.14)"])
})
