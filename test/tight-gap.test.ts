// The gap between parts as a build option (PlacementOptions.gapMm, 17 Nov 2026), for the tight-first experiment
// (backlog "Tighter part spacing, proven by the router"): the default 1.5 mm leaves every fixture's layout as it was;
// 1.0 mm places the logger on a smaller board. Whether those boards route is for the routed proof.
import { test } from "node:test"
import assert from "node:assert/strict"
import { boardParts, layoutBoard } from "../src/codegen/circuit.ts"
import { connectorsAt } from "../src/contract/space.ts"
import { LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { fixtureContract } from "./fixture.ts"

const logger = () => {
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	return s
}
const placesAt = (w: number, h: number, gapMm?: number) => {
	const s = logger()
	const t = { ...s, values: { ...s.values, outline: { ...s.values.outline!, widthMm: w, heightMm: h }, connectors: connectorsAt(s, w, h) } }
	return layoutBoard(t, gapMm === undefined ? {} : { gapMm }).parts.length >= boardParts(s).length
}

// 30×25 since a part with no spot is tried turned (30 Nov 2026); 31×25 since its regulator and charger sit on TI's SOT-23-5 lands (4.2 × 3.4 mm); 29×25 with only the SHT40 on
// its own 1.5 mm land pattern (29 Nov 2026); 31×25 since the small parts are kept off the edge by their pads
// (copperExtent, 3dd750f); 30×25 before.
// 33×25 since the AHT20's 10 uF and the C3's GPIO2 strap pull-up are added (BRI-173 audit, 8 Dec 2026).
test("a 1.0 mm gap places the logger on 33×25 mm, where the default 1.5 mm doesn't", () => {
	assert.equal(placesAt(33, 25, 1.0), true)
	assert.equal(placesAt(33, 25), false)
	assert.equal(placesAt(33, 25, 1.5), false)
	assert.equal(placesAt(32, 25, 1.0), false)
})

test("the default gap is the one every layout had: no option, 1.5 mm and none give the same placement", () => {
	const s = logger()
	assert.deepEqual(layoutBoard(s, { gapMm: 1.5 }).parts, layoutBoard(s).parts)
})
