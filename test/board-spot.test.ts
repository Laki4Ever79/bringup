// A board that grows after its chassis layout (the Eurobot mock without Freerouting, 3 Dec 2026: 65 -> 73 mm, its rear
// edge over the rear sticker panel and the frame, F.6 and a 34.4 mm³ clash) is placed again from its outline as it is
// now: the rules' placement (completeForRules) moves the board alone; the rest of the layout stays.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { laidOut } from "../src/mechanics/solve.ts"
import { defaultCheckCatalog, mechanicsChecks } from "../src/mechanics/checks.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const s = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/eurobot-nofr-73x43-rev17.json"), "utf8")) as ContractSnapshot
const rules = (c: ContractSnapshot) => mechanicsChecks(c).filter((v) => v.kind === "mech-rules")

test("the 73 mm board over the rear sticker panel moves forward alone, clear of it; the rest of the layout stays", () => {
	assert.match(rules(s).map((v) => v.message).join("\n"), /board main stands in front of the sticker panel on the rear/)
	const cat = defaultCheckCatalog()!
	const l = laidOut(s, s.values.mechanics!, cat)
	const m = l.mechanics
	assert.deepEqual(m.chassis.boards[0].at, { xMm: -85.5, yMm: 0 }, "its rear edge 6 mm in from the plate's: -128 + 6 + 73/2")
	assert.match(l.note!, /main to x -85\.5, y 0 mm/)
	assert.deepEqual(rules({ ...s, values: { ...s.values, mechanics: m } }), [])
	const was = s.values.mechanics!
	assert.deepEqual([m.chassis.plateMm, m.drive, m.battery], [was.chassis.plateMm, was.drive, was.battery], "plate, drive and battery as they were")
})

test("a layout that passes is kept as written", () => {
	const cat = defaultCheckCatalog()!
	const fixed = laidOut(s, s.values.mechanics!, cat).mechanics
	const again = laidOut({ ...s, values: { ...s.values, mechanics: fixed } }, fixed, cat)
	assert.equal(again.note, null)
	assert.deepEqual(again.mechanics, fixed)
})
