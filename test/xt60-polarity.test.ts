// The XT60's polarity as geometry, so an edit to its footprint or its pin list can't flip it silently (lead-2, 8 Dec 2026:
// "a test that pins our pad→net mapping against that geometry"). Amass's XT series catalogue (p. 17) and KiCad's official
// AMASS_XT60PW-M footprint both put "+" on the right, seen from above with the opening facing away.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { ownFootprint, XT60_FOOTPRINT } from "../src/codegen/circuit.ts"

type Hole = { pin: number; x: number; y: number }
const holes = (jsx: string): Hole[] =>
	[...jsx.matchAll(/portHints=\{\["pin(\d+)"\]\} pcbX="(-?[\d.]+)mm" pcbY="(-?[\d.]+)mm"/g)].map((m) => ({ pin: +m[1], x: +m[2], y: +m[3] }))

test("the XT60's VBAT pad is on the right, seen from above with the opening facing away, as Amass's catalogue and KiCad draw it", () => {
	const h = holes(ownFootprint(XT60_FOOTPRINT)!)
	const at = (pin: number) => h.find((x) => x.pin === pin)!
	const [c1, c2, p3, p4] = [at(1), at(2), at(3), at(4)]
	// The opening is on the pegs' side of the contacts (the contacts sit at the tail end, Amass's PCB LAYOUT).
	const contacts = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 }
	const pegs = { x: (p3.x + p4.x) / 2, y: (p3.y + p4.y) / 2 }
	const away = { x: pegs.x - contacts.x, y: pegs.y - contacts.y }
	// Seen from above (tscircuit's y up), "right" of a direction (dx, dy) is (dy, -dx).
	const right = { x: away.y, y: -away.x }
	const along = (c: Hole) => (c.x - contacts.x) * right.x + (c.y - contacts.y) * right.y
	const part = (JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; pins: string[] }[]).find((p) => p.mpn === "XT60PW-M")!
	const onRight = along(c1) > 0 ? 1 : 2
	assert.ok(Math.abs(along(c1) - along(c2)) > 7, "the two contacts 7.2 mm apart across the opening")
	assert.equal(part.pins[onRight - 1], "VBAT", `pin ${onRight} is on the right: it must be VBAT ("+")`)
	assert.equal(part.pins[2 - onRight], "GND")
})
