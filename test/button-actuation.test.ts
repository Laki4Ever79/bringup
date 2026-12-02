// A button's opening faces the way it is pressed (lead-2, 1 Dec 2026): a top-pressed switch behind a side opening
// can't be pressed; a side-pressed one needs its edge (and the case's flexure key, py/enclosure.py).
import { test } from "node:test"
import assert from "node:assert/strict"
import { buttonActuationChecks } from "../src/contract/consistency.ts"
import { LOGGER_WAKE_DESIGN } from "../src/inference/scripts.ts"
import { sidePress } from "../src/tools/enclosure.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const snap = (values: unknown): ContractSnapshot => ({ values, versions: {} }) as unknown as ContractSnapshot
const withSw1 = (patch: Record<string, unknown>) => ({ ...LOGGER_WAKE_DESIGN, parts: LOGGER_WAKE_DESIGN.parts.map((p) => (p.ref === "SW1" ? { ...p, ...patch } : p)) })

test("the side switch on an edge is right; a top switch on an edge, or a side switch off it, is a violation", () => {
	assert.equal(LOGGER_WAKE_DESIGN.parts.find((p) => p.ref === "SW1")!.mpn, "TS-1086S-B3")
	assert.deepEqual(buttonActuationChecks(snap(LOGGER_WAKE_DESIGN)), [])
	const top = buttonActuationChecks(snap(withSw1({ mpn: "TS-1187A-B-A-B", lcsc: "C318884", footprint: "ts1187a" })))
	assert.equal(top.length, 1)
	assert.match(top[0].message, /pressed from the top, but its opening is in the case's bottom wall/)
	assert.deepEqual(top[0].affects, ["parts"])
	const off = buttonActuationChecks(snap({ ...LOGGER_WAKE_DESIGN, connectors: LOGGER_WAKE_DESIGN.connectors.filter((k) => k.ref !== "SW1") }))
	assert.equal(off.length, 1)
	assert.match(off[0].message, /pressed from the side, so it needs an edge/)
	// A bare board (no case) isn't judged.
	assert.deepEqual(buttonActuationChecks(snap({ ...withSw1({ mpn: "TS-1187A-B-A-B" }), requirements: { ...LOGGER_WAKE_DESIGN.requirements, enclosure: "none" } })), [])
})

test("the case spec gets the side switch's key for its flexure key, not a top switch's", () => {
	assert.deepEqual(sidePress("TS-1086S-B3"), { keyZMm: 0.9, keyWidthMm: 2.3, travelMm: 0.25 })
	assert.equal(sidePress("TS-1187A-B-A-B"), null)
	assert.equal(sidePress(undefined), null)
})
