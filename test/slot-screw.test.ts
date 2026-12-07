// A frame screw's length from what it clamps into a T-slot (src/cnc/parts-list.ts SLOT, slotScrew; lead-2, 7 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { cncPartLines, SLOT, slotScrew } from "../src/cnc/parts-list.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { PRINTED_CLAMP_MM } from "../src/printer/printed-parts.ts"
import { fixtureContract } from "./fixture.ts"

const root = join(import.meta.dirname, "..")
const cat = loadMechCatalog(root)

test("the longest stocked screw whose tip stays off the slot's core; under 2/3 of the nut's thread is flagged", () => {
	// 4.7 mm (every printed part): an M5x10 reaches 5.3 mm, the whole 3.2 mm nut.
	assert.deepEqual(slotScrew(4.7, [8, 10, 30]), { lengthMm: 10, intoMm: 5.3, engageMm: 3.2, low: false, stocked: true })
	// The KP08's 5 mm foot: 3.0 of 3.2 mm, above the 2/3 line.
	assert.deepEqual(slotScrew(5, [8, 10]), { lengthMm: 10, intoMm: 5, engageMm: 3, low: false, stocked: true })
	// 6 mm: an M5x12 would reach 6, the core itself; the M5x10 engages 2 mm, under 2/3 of the nut.
	assert.deepEqual(slotScrew(6, [8, 10, 12]), { lengthMm: 10, intoMm: 4, engageMm: 2, low: true, stocked: true })
	// The spindle clamp's 6.7 mm back: an M5x12.
	assert.equal(slotScrew(PRINTED_CLAMP_MM["spindle-clamp"], [8, 10, 12]).lengthMm, 12)
	// Nothing stocked fits: the standard length is named, unstocked.
	assert.deepEqual(slotScrew(14, [8, 10]), { lengthMm: 18, intoMm: 4, engageMm: 2, low: true, stocked: false })
	// Never past the core: the tip's reach is at most the slot's depth less the margin.
	for (const t of [2, 3, 4.7, 5, 6, 6.7, 9, 14]) assert.ok(slotScrew(t, [6, 8, 10, 12, 16, 20]).intoMm <= SLOT.depthMm - SLOT.marginMm + 1e-9, String(t))
})

const machine = (d: object, m: object) => {
	const s = fixtureContract() as never as { values: Record<string, unknown> }
	s.values = { ...s.values, ...structuredClone(d), cnc: structuredClone(m) }
	return cncPartLines(s as never, cat)
}

for (const [name, d, m] of [["mill", CNC_DESIGN, CNC_MACHINE], ["printer", PRINTER_DESIGN, PRINTER_MACHINE]] as const) {
	test(`${name}: one frame screw per M5 T-nut, each length from what it clamps, saying how far it reaches`, () => {
		const lines = machine(d, m)
		const tnuts = lines.find((l) => l.item === "t-nut" && /M5/.test(l.mpn))!.qty
		const screws = lines.filter((l) => l.item === "frame screw")
		assert.equal(screws.reduce((n, l) => n + l.qty, 0), tnuts)
		for (const l of screws.filter((l) => !/bought corner fittings/.test(l.why))) {
			assert.match(l.why, /mm into the slot, [\d.]+ of the nut's 3\.2 mm thread/)
			assert.match(l.why, /RobotDigg profile assumed equal to Misumi HFS5/)
			assert.ok(l.buy.length > 0, `${l.mpn} has a shop`)
		}
	})
}

test("mill: the bought corner fittings keep their maker's M5x8 button head; the KP08 feet and printed mounts take M5x10, the spindle clamp M5x12", () => {
	const screws = machine(CNC_DESIGN, CNC_MACHINE).filter((l) => l.item === "frame screw")
	const by = (re: RegExp) => screws.find((l) => re.test(l.mpn))!
	assert.match(by(/^M5x8 button/).why, /bought corner fittings/)
	assert.match(by(/^M5x10/).why, /screw end supports' feet \(5 mm: 5 mm into the slot, 3 of the nut's 3\.2 mm thread\)/)
	assert.match(by(/^M5x12/).why, /spindle clamp's back \(6\.7 mm/)
	assert.equal(by(/^M5x12/).qty, 2)
})
