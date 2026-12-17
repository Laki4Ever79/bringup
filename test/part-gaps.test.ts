// A bought part the buy list can't name is an unpriced entry in the cost, never a line left out without a word (lead-2,
// 9 Dec 2026: cad's rover lost its six screw, nut and cable lines because its caster wasn't in adopt's catalog).
// One test per path where robotPartLines drops a line because a lookup found nothing (src/tools/robot-parts.ts partGaps).
import { test } from "node:test"
import assert from "node:assert/strict"
import { partGaps, robotPartLines } from "../src/tools/robot-parts.ts"
import { costText, priceDesign } from "../src/tools/cost.ts"
import { PRINTER_DESIGN, PRINTER_MACHINE, ROVER_BOARD } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { loadMechCatalog, type MechCatalog } from "../src/mechanics/catalog.ts"

const rover = (): ContractSnapshot => ({ revision: 3, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) })
const NOW = () => new Date("2026-12-09T12:00:00Z")
const cat = (): MechCatalog => JSON.parse(JSON.stringify(loadMechCatalog(process.cwd())))
const ASSEMBLY = ["board screw", "sensor screw", "sensor nut", "sensor cable", "motor lead"]
// The mock rover's stem caster pushes onto a printed riser's peg (src/mechanics/riser.ts): no caster screw or nut. A plate
// caster is screwed through the plate, so its screw and nut lines are checked on a rover with one.
const PLATE_CASTER = "TENTE 1430POI038P60-46x38 swivel caster 38 mm"
const plateRover = (): ContractSnapshot => {
	const s = rover()
	;(s.values.mechanics!.drive as { caster: string }).caster = PLATE_CASTER
	return s
}

test("the whole rover: no gaps, every fastener and cable on its own line", async () => {
	const s = rover()
	assert.deepEqual(partGaps(s), [])
	const items: string[] = robotPartLines(s).map((l) => l.item)
	for (const i of ASSEMBLY) assert.ok(items.includes(i), i)
	assert.ok(!items.includes("caster screw") && !items.includes("caster nut"), "a stem caster has no screws")
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.ok(!cost.unpriced.some((u) => u.gap))
	const plate = plateRover()
	assert.deepEqual(partGaps(plate), [])
	const plateItems: string[] = robotPartLines(plate).map((l) => l.item)
	for (const i of [...ASSEMBLY, "caster screw", "caster nut"]) assert.ok(plateItems.includes(i), `plate caster: ${i}`)
})

test("a rover whose caster isn't in the catalog: its chassis can't be laid out, and the cost says the fasteners and cables aren't counted, naming the caster", async () => {
	const s = rover()
	;(s.values.mechanics!.drive as { caster: string }).caster = "NO-SUCH caster 40 mm"
	const items: string[] = robotPartLines(s).map((l) => l.item)
	assert.ok(!ASSEMBLY.some((i) => items.includes(i)), "the chassis lines are gone (the case this guards)")
	const gaps = partGaps(s)
	assert.deepEqual(gaps, [{ item: "chassis hardware (screws, nuts, cables)", mpn: "", why: "not listed: the caster NO-SUCH caster 40 mm isn't in the catalog, so the chassis isn't laid out and its fasteners and cables aren't counted", gap: true }])
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.deepEqual(cost.unpriced.filter((u) => u.gap), gaps)
	assert.match(costText(cost), /chassis hardware \(screws, nuts, cables\) not listed: the caster NO-SUCH caster 40 mm isn't in the catalog/)
})

test("a rover with no motion values yet: the same entry, saying so", () => {
	const s = rover()
	delete (s.values as { motion?: unknown }).motion
	assert.match(partGaps(s)[0].why, /^not listed: the design has no motion values yet, so the chassis isn't laid out/)
})

test("a catalog with no nuts and no self-tapping screws: each missing screw and nut (the board's, the clamps', the caster's, the sensor's) is an unpriced entry, by size", async () => {
	const s = plateRover()
	const c = cat()
	c.hardware = (c.hardware ?? []).filter((h) => h.kind !== "nut" && !(h.kind === "screw" && h.selfTapping))
	const items = robotPartLines(s, c).map((l) => l.item)
	assert.ok(!items.includes("board screw") && !items.includes("caster nut") && !items.includes("sensor nut"), "those lines drop (the case this guards)")
	const gaps = partGaps(s, c)
	assert.deepEqual(gaps.map((g) => g.item).sort(), ["board screw", "caster nut", "clamp screw", "sensor nut"])
	assert.match(gaps.find((g) => g.item === "board screw")!.why, /^not listed: the catalog has no M2 self-tapping screw$/)
	assert.match(gaps.find((g) => g.item === "sensor nut")!.why, /^not listed: the catalog has no M2\.5 nut$/)
	const cost = (await priceDesign(s, { live: false, now: NOW, cat: c }))!
	assert.equal(cost.unpriced.filter((u) => u.gap).length, 4)
	assert.match(costText(cost), /board screw not listed: the catalog has no M2 self-tapping screw/)
})

test("a catalog with no cables long enough: each cable is an unpriced entry with the length it needs", () => {
	const s = rover()
	const c = cat()
	c.cables = []
	const items = robotPartLines(s, c).map((l) => l.item)
	assert.ok(!items.includes("sensor cable") && !items.includes("motor lead"), "the cable lines drop (the case this guards)")
	const gaps = partGaps(s, c)
	assert.ok(gaps.some((g) => g.item === "sensor cable" && /^not listed: the distance sensor's cable from \S+ needs \d+ mm, longer than any in the catalog$/.test(g.why)))
	assert.ok(gaps.filter((g) => g.item === "motor lead").length >= 2)
})

test("a stepper machine: its parts list covers every contract field (cncListGaps is wired in), and a hotend the catalog lacks stays a named, unpriced line", async () => {
	const s: ContractSnapshot = { revision: 1, versions: {} as never, values: { ...JSON.parse(JSON.stringify(PRINTER_DESIGN)), cnc: JSON.parse(JSON.stringify(PRINTER_MACHINE)) } }
	assert.deepEqual(partGaps(s), [])
	const c = cat()
	c.machine = (c.machine ?? []).filter((m) => m.kind !== "hotend")
	assert.deepEqual(partGaps(s, c), [], "the hotend line is there, by its spec")
	const cost = (await priceDesign(s, { live: false, now: NOW, cat: c }))!
	assert.ok(cost.unpriced.some((u) => u.item === "hotend" && /hotend to \d+ °C/.test(u.mpn)), "named by what to buy, unpriced")
})
