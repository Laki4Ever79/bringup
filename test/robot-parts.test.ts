// The robot's bought mechanical parts (motors, wheels, caster, battery, distance sensor) in the parts list with where
// to buy each, and live price, stock and lead time where the shop states them (src/tools/robot-parts.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkRobotParts, robotPartLines, robotPartNotes, unpricedWhy, type BuyLink, type RobotPartCheck } from "../src/tools/robot-parts.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"

const rover = (): ContractSnapshot => ({ revision: 3, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) })

test("an unpriced line says what happened: no shop, an unread page (a mock, a refused read), a carton, or a read page that stated no price (lead-2, 8 Dec 2026)", () => {
	const base = { item: "motor", mpn: "M", qty: 2, packs: 2, status: "not checked", supplier: "S", url: "https://shop.example/p", unitUsd: null, lineUsd: null, leadDays: null, checkedAt: null, note: "" } as unknown as RobotPartCheck
	assert.equal(unpricedWhy({ ...base, url: null }), "no shop in the catalog")
	assert.match(unpricedWhy(base), /^no price read yet: the page wasn't read live/)
	assert.equal(unpricedWhy({ ...base, note: "not checked: shop.example: its robots.txt answered HTTP 403 · x" }), "no price read: shop.example: its robots.txt answered HTTP 403")
	assert.equal(unpricedWhy({ ...base, status: "in stock", unitUsd: 108.09, note: "… · sold only by the carton of 3000 ($108.09): buy a small pack locally" }), "sold only by the carton of 3000: buy a small pack locally")
	assert.equal(unpricedWhy({ ...base, status: "in stock" }), "the shop states no price")
	assert.equal(unpricedWhy({ ...base, priceProblem: "held" }), "held")
})
// The rover on a plate caster (the 38 mm TENTE screwed through the plate, its 50.5 mm plate), for the caster's screws
// and nuts: rover-1's Stylea (9 Dec 2026) is a stem caster on a printed riser, with nothing to screw.
const plateCasterRover = (): ContractSnapshot => {
	const s = rover()
	s.values.mechanics!.drive.caster = "TENTE 1430POI038P60-46x38 swivel caster 38 mm"
	s.values.mechanics!.chassis.clearanceMm = 50.5
	return s
}
const offerPage = (price: number, availability: string, extra: object = {}) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", offers: { "@type": "Offer", price, priceCurrency: "USD", availability, ...extra } })}</script>`

test("the rover's parts list has two motors, a pair of wheels, a caster, the battery and the distance sensor", () => {
	const lines = robotPartLines(rover())
	const by = (item: string) => lines.find((l) => l.item === item)!
	assert.deepEqual(lines.map((l) => l.item), ["motor", "wheel", "caster", "battery", "distance sensor", "board screw", "sensor screw", "sensor nut", "sensor cable", "motor lead", "clamp screw"])
	assert.equal(by("motor").mpn, "POLOLU-2367 100:1 MP 6V")
	assert.equal(by("motor").qty, 2)
	// Wheels are sold in pairs: two wheels are one pack.
	assert.equal(by("wheel").qty, 2)
	assert.equal(by("wheel").packs, 1)
	assert.equal(by("battery").qty, 1)
	assert.ok(by("motor").buy.length > 0 && by("motor").buy.every((b) => b.url.startsWith("https://")))
})

test("a robot with no mechanics has no robot parts", () => {
	const s = rover()
	delete (s.values as { mechanics?: unknown }).mechanics
	assert.deepEqual(robotPartLines(s), [])
})

test("a mock run asks no shop: lines with a dated listed price in the catalog are priced from it and say so; the rest are counted unpriced", async () => {
	const r = await checkRobotParts(robotPartLines(rover()), { live: false })
	// Nothing is read live; a line's dated listed price may still say it was out of stock on its checked date (PR6).
	assert.ok(r.lines.every((l) => l.status === "not checked" || (l.priceSource === "listed" && l.status === "out of stock" && /out of stock at .* on \d{4}-\d{2}-\d{2}/.test(l.note))))
	// The caster the rover uses (TENTE, an industrial part) has no shop link; the rest would be checked in a live run.
	// A part whose only shops are held (tools/shop-terms.ts, BRI-147 G3) says why it is unpriced.
	assert.ok(r.lines.every((l) => /^(not checked live \(mock run\)|no shop in the catalog|unpriced: shop terms forbid automated use; access requested)/.test(l.note)), r.lines.map((l) => l.note).join("\n"))
	const listed = r.lines.filter((l) => l.priceSource === "listed")
	assert.ok(listed.length > 0 && listed.every((l) => l.lineUsd !== null && /listed [\d.]+ [A-Z]{3} on \d{4}-\d{2}-\d{2}/.test(l.note)))
	assert.equal(r.knownUsd, Math.round(listed.reduce((n, l) => n + l.lineUsd!, 0) * 100) / 100)
	assert.equal(r.priceCheck!.unpriced.length, r.lines.length - listed.length)
	assert.match(r.summary, new RegExp(`^11 robot parts · \\$${r.knownUsd!.toFixed(2).replace(".", "\\.")} for ${listed.length} of 11 lines \\(${listed.length} from the catalog's listed prices.*plus ${11 - listed.length} unpriced: .*; not checked live \\(mock run\\)$`))
})

test("live: a shop's price, stock and lead time are used; a refusing shop is named and not priced", async () => {
	const asked: string[] = []
	const shops: typeof fetch = (async (url: string) => {
		asked.push(url)
		if (url.includes("pololu.com")) return new Response("denied", { status: 403 })
		if (url.includes("adafruit.com/product/2011")) return new Response(offerPage(12.5, "http://schema.org/OutOfStock"), { status: 200 })
		return new Response(offerPage(14.95, "http://schema.org/InStock", { deliveryLeadTime: { value: 3, unitCode: "DAY" } }), { status: 200 })
	}) as unknown as typeof fetch
	const r = await checkRobotParts(robotPartLines(rover()).slice(0, 5), { live: true, gentle: false, fetch: shops, now: () => new Date("2026-11-15T12:00:00Z") })
	const by = (item: string) => r.lines.find((l) => l.item === item)!
	// Pololu refuses automated reads (UNREADABLE_SHOPS): it isn't asked at all, nor The Pi Hut (its terms forbid automated
	// use, BRI-147 G3). The motor is priced at its readable shop, Opencircuit (terms read silent, lead-3, 8 Dec 2026).
	assert.ok(!asked.some((u) => u.includes("pololu.com") || u.includes("thepihut.com")), asked.join(" "))
	assert.ok(asked.some((u) => u.includes("opencircuit.shop")), asked.join(" "))
	assert.equal(by("motor").supplier, "Opencircuit")
	assert.notEqual(by("motor").lineUsd, null)
	assert.equal(by("battery").status, "out of stock")
	assert.equal(by("distance sensor").status, "in stock")
	assert.equal(by("distance sensor").leadDays, 3)
	assert.equal(by("distance sensor").lineUsd, 14.95)
	assert.equal(r.warn, true)
	assert.match(r.summary, /out of stock: battery/)
	// The wheels too: past Pololu, at their readable shop, BerryBase (terms read silent, lead-3, 8 Dec 2026), one pack of 2.
	assert.ok(asked.some((u) => u.includes("berrybase.de")), asked.join(" "))
	assert.equal(by("wheel").supplier, "BerryBase")
	assert.equal(by("wheel").lineUsd, 14.95)
	assert.match(r.summary, /not checked: caster/)
	assert.match(by("caster").note, /no shop in the catalog/)
	// Only what shops stated is added up, and the summary says how much is left out.
	// Two motors at Opencircuit's stated 14.95, the wheels' pack 14.95, the distance sensor's 14.95 and the battery's 12.50.
	assert.equal(r.knownUsd, Math.round((2 * 14.95 + 14.95 + 14.95 + 12.5) * 100) / 100)
	assert.match(r.summary, /\$72\.30 for 4 of 5 lines/)
	assert.match(r.summary, /longest stated lead time 3 days/)
})

test("a part with no shop link in the catalog says so instead of failing", async () => {
	const lines = robotPartLines(rover())
	const caster = lines.find((l) => l.item === "caster")!
	const r = await checkRobotParts([{ ...caster, buy: [] }], { live: true, gentle: false, fetch: (async () => { throw new Error("no fetch expected") }) as unknown as typeof fetch })
	assert.equal(r.lines[0].status, "not checked")
	assert.match(r.lines[0].note, /no shop in the catalog/)
})

// The user, 15 Nov 2026: "add to the parts list the items like nuts, bolts, bearings, threaded inserts, metal rods,...
// whatever can't be printed or ordered by the PCB provider". The rover's fasteners, counted from the chassis it gets.
test("the rover's fasteners are in the parts list, counted from its chassis: a screw per board hole, a screw and a nut per caster hole", async () => {
	const { chassisSpec } = await import("../src/tools/chassis.ts")
	const s = plateCasterRover()
	const spec = chassisSpec(s)!
	const lines = robotPartLines(s)
	const by = (item: string) => lines.find((l) => l.item === item)
	const boardHoles = spec.boards.reduce((n, b) => n + b.holes.length, 0)
	// A screw per board hole and the battery strap's two (py/chassis.py strap).
	assert.equal(by("board screw")?.qty, boardHoles + 2)
	assert.match(by("board screw")!.mpn, /^M2x8 self-tapping/)
	assert.equal(by("caster screw")?.qty, spec.caster!.holesMm.length)
	assert.match(by("caster screw")!.mpn, /^M4x10/)
	assert.equal(by("caster nut")?.qty, spec.caster!.holesMm.length)
	// The board screw's only shop (Elecrow) is held (BRI-147 G3): no link. The caster's M4 screw and nut: goBILDA's 25-packs
	// (read 7 Dec 2026), beside the held MW Components and Frank's Fasteners.
	assert.deepEqual(by("board screw")?.buy, [])
	for (const item of ["caster screw", "caster nut"]) {
		assert.deepEqual(by(item)!.buy.map((b) => [b.supplier, b.packQty]), [["goBILDA", 25]], item)
		assert.equal(by(item)!.packs, 1, item)
	}
})

test("what the design doesn't fasten yet is named, not left out", () => {
	const notes = robotPartNotes(rover())
	// The sensor's breakout is screwed to its bracket (below) and the battery strapped (py/chassis.py strap): neither is named.
	assert.ok(!notes.some((n) => /sensor bracket|battery/.test(n)), notes.join("\n"))
})

// The breakout's own holes (Adafruit's fab print: four at 0.80" × 0.50", M2.5) through the printed bracket, a machine
// screw and a nut in each, 15 Nov 2026. Before, the parts list said the bracket had no screw holes.
test("the distance sensor's breakout is screwed to its bracket: an M2.5 screw and nut per hole that lands above the plate", async () => {
	const { chassisSpec, SENSOR_HOLE_MM, sensorHoles } = await import("../src/tools/chassis.ts")
	const s = rover()
	const spec = chassisSpec(s)!
	assert.ok(spec.sensor.holes.length >= 2, JSON.stringify(spec.sensor))
	assert.equal(spec.sensor.holeDiaMm, SENSOR_HOLE_MM)
	// Four holes 20.32 mm apart across the robot, 12.7 mm up.
	const ys = [...new Set(spec.sensor.holes.map((h) => h.yMm))].sort((a, b) => a - b)
	assert.ok(Math.abs(ys[1] - ys[0] - 20.32) < 1e-6, ys.join(","))
	const lines = robotPartLines(s)
	const by = (item: string) => lines.find((l) => l.item === item)
	assert.equal(by("sensor screw")?.qty, spec.sensor.holes.length)
	assert.match(by("sensor screw")!.mpn, /^M2.5x8 pan head machine screw/)
	assert.equal(by("sensor nut")?.qty, spec.sensor.holes.length)
	// A breakout mounted low: its lower pair would sit in the plate, so only the upper pair is drilled.
	const low = sensorHoles({ mountHolesMm: [[-10.16, -6.35], [10.16, -6.35], [-10.16, 6.35], [10.16, 6.35]] }, { yMm: 0, zMm: 50.5 + 8.9 }, { thicknessMm: 3, clearanceMm: 50.5 })
	assert.deepEqual(low.map((h) => h.zMm), [15.25, 15.25])
	// A sensor whose catalog entry has no holes keeps the note.
	assert.deepEqual(sensorHoles({}, { yMm: 0, zMm: 60 }, { thicknessMm: 3, clearanceMm: 50.5 }), [])
})

test("each fastener fits its hole: the board's screw passes the board hole, the caster's screw its hole", async () => {
	const { hardwareFit } = await import("../src/tools/robot-parts.ts")
	assert.deepEqual(hardwareFit(rover()), [])
	const s = plateCasterRover()
	// A caster whose holes are too small for its M4 screw.
	const { chassisSpec } = await import("../src/tools/chassis.ts")
	const spec = chassisSpec(s)!
	assert.match(hardwareFit(s, { ...spec, caster: { ...spec.caster!, holeDiaMm: 3.4 } }).join(" "), /caster hole 3\.4 mm is smaller than the M4 screw/)
})

test("a fastener that doesn't fit its hole is a violation for the mechanics engineer", async () => {
	const { checkConsistency } = await import("../src/contract/consistency.ts")
	const { hardwareChecks } = await import("../src/tools/robot-parts.ts")
	const { chassisSpec } = await import("../src/tools/chassis.ts")
	assert.ok(!checkConsistency(rover(), {}).some((v) => v.kind === "hardware-misfit"))
	const spec = chassisSpec(plateCasterRover())!
	const v = hardwareChecks(plateCasterRover(), { ...spec, caster: { ...spec.caster!, holeDiaMm: 3.4 } })
	assert.equal(v.length, 1)
	assert.equal(v[0].kind, "hardware-misfit")
	assert.deepEqual(v[0].affects, ["mechanics"])
	assert.match(v[0].message, /caster hole 3\.4 mm is smaller than the M4 screw/)
})

// The robot's cables (16 Nov 2026): measured along the chassis from the board's plug, plus slack, and the shortest catalog
// cable that reaches: before, the parts list said cables weren't listed yet.
test("the sensor's STEMMA QT cable and each motor's leads, by length from the chassis", async () => {
	const { chassisSpec, robotCables } = await import("../src/tools/chassis.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const s = rover()
	const cables = robotCables(s, chassisSpec(s)!, loadMechCatalog(new URL("..", import.meta.url).pathname).cables ?? [])
	const sensor = cables.find((c) => c.what === "distance sensor")!
	assert.equal(sensor.kind, "stemma-qt")
	assert.ok(sensor.cable && sensor.cable.lengthMm >= sensor.needMm, JSON.stringify(sensor))
	const motors = cables.filter((c) => c.kind === "jst-ph-2-leads")
	assert.equal(motors.length, 2)
	assert.deepEqual(motors.map((c) => c.from).sort(), ["JM1", "JM2"].filter((r) => s.values.parts!.some((p) => p.ref === r)).length === 2 ? ["JM1", "JM2"] : motors.map((c) => c.from).sort())
	for (const c of motors) assert.ok(c.cable && c.cable.lengthMm >= c.needMm, JSON.stringify(c))
	// No catalog cable that long: the parts list says so instead of listing a short one.
	const none = robotCables(s, chassisSpec(s)!, [])
	assert.ok(none.every((c) => c.cable === null))
	assert.ok(robotPartNotes(s).every((n) => !/cables \(motor leads/.test(n)))
})

// Bought drive-train parts (mechanics.driveTrain, catalog driveTrain) are parts to buy too, 16 Nov 2026: each that names
// an mpn is a line, counted by mpn, with the catalog's shop link; a mesh or a part without an mpn (printed) is not.
test("the drive train's bought parts are parts-list lines, counted by mpn", () => {
	const s = rover()
	s.values.mechanics!.driveTrain = [
		{ id: "s1", kind: "shaft", diameterMm: 8, lengthMm: 60 },
		{ id: "p1", kind: "pulley", pitchMm: 2, teeth: 20, boreMm: 5, shaft: "s1", mpn: "ADAFRUIT-1251" },
		{ id: "p2", kind: "pulley", pitchMm: 2, teeth: 20, boreMm: 5, shaft: "s1", mpn: "ADAFRUIT-1251" },
		{ id: "b1", kind: "belt", pitchMm: 2, teeth: 44, pulleys: ["p1", "p2"], centreMm: 24, tensionTravelMm: 2, mpn: "GOBILDA-3423-0006-0088" },
		{ id: "br1", kind: "bearing", boreMm: 8, outerMm: 22, shaft: "s1", seatMm: 22.1, mpn: "608ZZ" },
		{ id: "br2", kind: "bearing", boreMm: 8, outerMm: 22, shaft: "s1", seatMm: 22.1, mpn: "608ZZ" },
		{ id: "g1", kind: "gear", module: 1, teeth: 20, boreMm: 5, shaft: "s1" },
		{ id: "g2", kind: "gear", module: 1, teeth: 20, boreMm: 5, shaft: "s1" },
		{ id: "m1", kind: "mesh", gears: ["g1", "g2"], centreMm: 20 },
	]
	const dt = robotPartLines(s).filter((l) => ["pulley", "belt", "bearing", "gear", "shaft"].includes(l.item))
	assert.deepEqual(dt.map((l) => [l.item, l.mpn, l.qty]), [["pulley", "ADAFRUIT-1251 GT2 pulley 20T 5 mm bore", 2], ["belt", "GOBILDA-3423-0006-0088 GT2 belt 44T closed", 1], ["bearing", "608ZZ bearing 8x22x7 mm (SMB Bearings)", 2]])
	assert.ok(dt.every((l) => l.buy.length > 0 && l.buy[0].url.startsWith("https://")))
	// Today's direct-drive rover has none.
	assert.ok(!robotPartLines(rover()).some((l) => ["pulley", "belt", "bearing"].includes(l.item)))
})

test("a part whose only shop refuses automated reads isn't asked; the line says so", async () => {
	const lines = robotPartLines(rover())
	const caster = lines.find((l) => l.item === "caster")!
	const r = await checkRobotParts([{ ...caster, buy: [{ supplier: "Botland", url: "https://botland.store/x/7292-caster.html" }] }], { live: true, gentle: false, fetch: (async () => { throw new Error("no fetch expected") }) as unknown as typeof fetch })
	assert.equal(r.lines[0].status, "not checked")
	assert.match(r.lines[0].note, /not checked: botland\.store refuses automated reads \(HTTP 403\), and the catalog has no other shop for it/)
})

test("an arm's bought parts: its servos, one line per model, with the catalog's readable shops", async () => {
	const { ARM } = await import("./arm-contract.test.ts")
	const { fixtureContract } = await import("./fixture.ts")
	const base = fixtureContract()
	const lines = robotPartLines({ ...base, values: { ...base.values, mechanics: undefined, arm: ARM } })
	// Three MG996R (base yaw, shoulder, elbow) and three SG90 (wrist pitch, wrist roll, gripper), and a brick line: with no
	// input jack in the design, no brick is picked (its plug can't be matched), only named.
	assert.deepEqual(lines.map((l) => [l.item, l.mpn, l.qty]), [["servo", "MG996R", 3], ["servo", "SG90", 3], ["power brick", "12 V 3 A DC brick, the plug the board's input jack takes", 1]])
	// Their only shop (The Pi Hut) is held (BRI-147 G3): no link, and the line says why.
	const { withheldWhy } = await import("../src/tools/shop-terms.ts")
	assert.ok(lines.slice(0, 2).every((l) => l.buy.length === 0 && /^unpriced: shop terms forbid automated use; access requested \(The Pi Hut/.test(withheldWhy(l.mpn) ?? "")))
	const r = await checkRobotParts(lines, { live: false })
	assert.match(r.summary, /3 robot parts · no price for any line, plus 3 unpriced: servo, power brick; not checked live \(mock run\)/)
	// A rover with an arm on it: both sets of lines.
	const rover = robotPartLines(base)
	const both = robotPartLines({ ...base, values: { ...base.values, arm: ARM } })
	assert.deepEqual(both.map((l) => l.item), [...rover.map((l) => l.item), "servo", "servo", "power brick"])
})

test("an arm's brick fits the board's jack: a 5.5 x 2.1 mm plug never goes to the 2.5 mm DC-091-A250", async () => {
	const { ARM } = await import("./arm-contract.test.ts")
	const { armPartLines } = await import("../src/tools/robot-parts.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const cat = loadMechCatalog(".")
	const jack = { mpn: "DC-091-A250", plugMm: [5.5, 2.5] as [number, number] }
	// The catalog's 12 V bricks (Adafruit 352, Mean Well GST60A12) both have 2.1 mm plugs: neither is picked.
	assert.ok((cat.powerBricks ?? []).some((b) => b.volts === 12 && b.amps >= 3 && b.plugMm?.[1] === 2.1))
	assert.equal(armPartLines(ARM, cat, jack).at(-1)!.mpn, "12 V 3 A DC brick, 5.5 x 2.5 mm plug (the board's DC-091-A250)")
	// A brick with the jack's plug is picked; one a little off the input's voltage too (within 0.25 V), not one 0.5 V off.
	const fits = { mpn: "TEST 12V 4A 2.5", volts: 12, amps: 4, plug: "5.5 x 2.5 mm", plugMm: [5.5, 2.5] as [number, number], mains: "", buy: [{ supplier: "x", url: "https://example.com/p" }], source: {} }
	assert.equal(armPartLines(ARM, { ...cat, powerBricks: [...(cat.powerBricks ?? []), fits] }, jack).at(-1)!.mpn, "TEST 12V 4A 2.5")
	assert.equal(armPartLines({ ...ARM, input: { kind: "dc-brick", volts: 11.5, amps: 3 } }, { ...cat, powerBricks: [fits] }, jack).at(-1)!.buy.length, 0)
	// The jack comes from the design's parts: the board catalog's plugMm for DC-091-A250.
	const { inputJack } = await import("../src/tools/robot-parts.ts")
	const { fixtureContract } = await import("./fixture.ts")
	const base = fixtureContract()
	assert.deepEqual(inputJack({ ...base, values: { ...base.values, parts: [...(base.values.parts ?? []), { ref: "J9", mpn: "DC-091-A250", role: "connector" } as never] } }), jack)
})

test("of the bricks that fit, the smallest is bought; on a tie in amps the nearest voltage, then catalog order", async () => {
	const { ARM } = await import("./arm-contract.test.ts")
	const { armPartLines } = await import("../src/tools/robot-parts.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const cat = loadMechCatalog(".")
	const jack = { mpn: "DC-091-A250", plugMm: [5.5, 2.5] as [number, number] }
	const brick = (mpn: string, volts: number, amps: number) => ({ mpn, volts, amps, plug: "5.5 x 2.5 mm", plugMm: [5.5, 2.5] as [number, number], mains: "", buy: [{ supplier: "x", url: "https://example.com/p" }], source: {} })
	const pick = (...bricks: ReturnType<typeof brick>[]) => armPartLines(ARM, { ...cat, powerBricks: bricks }, jack).at(-1)!.mpn
	// The 160 W one listed first, the 60 W one after: the 3 A arm gets the 60 W.
	assert.equal(pick(brick("BIG 12V 13A", 12, 13.3), brick("SMALL 12V 5A", 12, 5)), "SMALL 12V 5A")
	// Same amps: the one nearer the input's 12 V (12.1 V beats 11.8 V, both within the tolerance).
	assert.equal(pick(brick("LOW 11.8V 5A", 11.8, 5), brick("HIGH 12.1V 5A", 12.1, 5)), "HIGH 12.1V 5A")
	// A full tie: the catalog's order.
	assert.equal(pick(brick("FIRST 12V 5A", 12, 5), brick("SECOND 12V 5A", 12, 5)), "FIRST 12V 5A")
})

test("a brick's maximum output: nominal times its stated tolerance, unknown when the maker states none", async () => {
	const { brickMaxV, loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	assert.equal(brickMaxV({ volts: 20, tolerancePct: 5 }), 21)
	assert.equal(brickMaxV({ volts: 12 }), null)
	const mw = (loadMechCatalog(".").powerBricks ?? []).find((b) => b.mpn.startsWith("MEANWELL-GST60A12"))!
	assert.equal(brickMaxV(mw), 12.36)
})

test("a shop that quotes in pounds: priced at the estimated rate, the shop's own price kept beside it", async () => {
	const { USD_PER } = await import("../src/tools/robot-parts.ts")
	const { boughtPartsMd } = await import("../src/package/build.ts")
	const gbp: typeof fetch = (async () => new Response(`<meta property="product:price:amount" content="9.00"><meta property="product:price:currency" content="GBP">`, { status: 200 })) as unknown as typeof fetch
	const line = { item: "servo" as const, mpn: "MG996R", qty: 2, packs: 2, buy: [{ supplier: "A UK shop", url: "https://123-3d.co.uk/products/x" }] }
	const r = await checkRobotParts([line], { live: true, gentle: false, fetch: gbp })
	const l = r.lines[0]
	assert.equal(l.unitUsd, Math.round(9 * USD_PER.GBP * 100) / 100)
	// The line is the shop's own total (2 × £9.00) converted, not the rounded unit doubled (BRI-141).
	assert.equal(l.lineUsd, Math.round(18 * USD_PER.GBP * 100) / 100)
	assert.deepEqual(l.shopPrice, { price: 9, currency: "GBP" })
	assert.match(l.note, /£9\.00 ≈ \$11\.68 each, estimated exchange rate/)
	assert.match(boughtPartsMd(r).join("\n"), /\| \$23\.37 \(£18\.00, estimated rate\) \|/)
	// A currency without a rate stays unpriced and says so.
	const pln: typeof fetch = (async () => new Response(`<meta property="product:price:amount" content="99.20"><meta property="product:price:currency" content="BRL">`, { status: 200 })) as unknown as typeof fetch
	const p = (await checkRobotParts([{ ...line, buy: [{ supplier: "A Swiss shop", url: "https://kjell.com/x" }] }], { live: true, gentle: false, fetch: pln })).lines[0]
	assert.equal(p.lineUsd, null)
	assert.match(p.note, /99\.2 BRL: no exchange rate for it/)
})

test("the scripted arm buys the Mean Well GST120A20: 20 V 6 A, its P1M plug fits the DC-091-A250, its tolerance is the input's", async () => {
	const { ARM_SPEC } = await import("../src/inference/scripts.ts")
	const { armPartLines } = await import("../src/tools/robot-parts.ts")
	const { brickMaxV, loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const cat = loadMechCatalog(".")
	const brick = armPartLines(ARM_SPEC, cat, { mpn: "DC-091-A250", plugMm: [5.5, 2.5] }).at(-1)!
	assert.equal(brick.mpn, "MEANWELL-GST120A20-P1M 20V 6A 120W power supply")
	assert.ok(brick.buy.length > 0)
	// The arm's input names the brick it was sized for, with that brick's tolerance (the TVS is picked for its maximum).
	const entry = (cat.powerBricks ?? []).find((b) => b.mpn === brick.mpn)!
	assert.equal(ARM_SPEC.input.mpn, entry.mpn)
	assert.equal(ARM_SPEC.input.tolerancePct, entry.tolerancePct)
	assert.equal(brickMaxV(entry), 21)
})

// BRI-173 (8 Dec 2026): the rover's caster, board screws and motor leads have no shop we may link (Botland unread,
// Elecrow and Artekit forbid one), so a builder couldn't complete the order. Each line now says what to buy at any shop
// and what to check on the listing, in our own words.
test("a rover's lines with no linkable shop say what to buy anywhere and what to check on the listing", async () => {
	const r = await checkRobotParts(robotPartLines(rover()), { live: false })
	const by = (item: string) => r.lines.find((l) => l.item === item)
	for (const [item, words] of [["caster", /buy at any shop: a swivel furniture castor with twin 40 mm wheels.*no plate: the chassis prints a riser.*Check on the listing: the overall height/], ["motor lead", /buy at any shop: a 2-pin JST PH lead \(2\.0 mm pitch\)/], ["board screw", /buy at any shop: M2 x 8 mm self-tapping screws.*not a machine-thread M2/]] as const) {
		const l = by(item)
		assert.ok(l, `a ${item} line`)
		assert.equal(l.buy.length, 0, `${item}: no linkable shop`)
		assert.match(l.note, words, item)
		assert.equal(l.lineUsd, null)
	}
})

// lead-2, 8 Dec 2026: the STEMMA QT cable's out-of-stock state is a notice on its line, never a swap (stock never flips a
// part; the cable is chosen by length).
test("the 200 mm STEMMA QT cable out of stock: a notice on its own line, still priced, no other cable put in", async () => {
	const cat = loadMechCatalog(".")
	const c = (cat.cables ?? []).find((x) => x.mpn.startsWith("ADAFRUIT-4401"))!
	const buy = c.buy as BuyLink[]
	assert.equal(buy[0].listed?.stock, "out of stock")
	const l = (await checkRobotParts([{ item: "sensor cable", mpn: c.mpn, qty: 1, packs: 1, buy: [buy[0]] }], { live: false })).lines[0]
	assert.equal(l.mpn, c.mpn)
	assert.equal(l.status, "out of stock")
	assert.equal(l.lineUsd, 1.25)
	assert.match(l.note, /out of stock at Adafruit on 2026-12-08/)
	assert.equal(l.orderNow, undefined)
})

// lead-2, 9 Dec 2026: the same part from another allowed shop (Opencircuit lists Adafruit 4401 and Pololu 1430 by model,
// read 9 Dec 2026), so the rover's list buys the SAME cable and wheel where they are in stock, never another part.
test("the same 200 mm cable and 80x10 mm wheel are bought from Opencircuit while the first shops are out", async () => {
	const cat = loadMechCatalog(".")
	for (const [item, list, prefix, part] of [["sensor cable", cat.cables, "ADAFRUIT-4401", "4401"], ["wheel", cat.wheels, "POLOLU-1430", "1430"]] as const) {
		const p = (list ?? []).find((x) => x.mpn.startsWith(prefix))!
		const buy = (p as { buy?: BuyLink[] }).buy!
		const oc = buy.find((b) => b.supplier === "Opencircuit")!
		assert.equal((oc as { listing?: { part?: string } }).listing?.part, part)
		assert.equal(oc.listed?.checked, "2026-12-09")
		const l = (await checkRobotParts([{ item, mpn: p.mpn, qty: 1, packs: 1, buy }], { live: false })).lines[0]
		assert.equal(l.mpn, p.mpn, `${item}: the same part`)
		assert.equal(l.supplier, "Opencircuit", `${item}: bought where it is in stock`)
		assert.notEqual(l.status, "out of stock")
	}
})

// lead-2, 9 Dec 2026: the delivery time next to the price, never a bare "in stock" offline, and the cheaper listing of the
// same part that's out of stock kept in view with the gap; both the shops' listed prices, not landed costs.
test("the Opencircuit wheel line says when it's delivered and names BerryBase's cheaper out-of-stock pair with the gap", async () => {
	const { costLineText } = await import("../src/timeline/cost-words.js")
	const cat = loadMechCatalog(".")
	const w = (cat.wheels ?? []).find((x) => x.mpn.startsWith("POLOLU-1430"))!
	const buy = (w as { buy?: BuyLink[] }).buy!
	const l = (await checkRobotParts([{ item: "wheel", mpn: w.mpn, qty: 2, packs: 1, buy }], { live: false })).lines[0]
	assert.equal(l.supplier, "Opencircuit")
	assert.equal(l.status, "not checked")
	assert.equal(l.delivery, "available from its external warehouse, delivered in 5–7 days (Opencircuit, 2026-12-09)")
	assert.equal(l.passedOver?.supplier, "BerryBase")
	assert.equal(l.passedOver?.status, "out of stock")
	const text = costLineText({ ...l, source: "listed" } as never)
	assert.match(text, /delivered in 5–7 days/)
	// Like with like (lead-2, 9 Dec 2026): BerryBase's incl.-VAT pair taken out at Germany's assumed 19 %.
	assert.equal(l.passedOver?.exUsd, Math.round((l.passedOver!.lineUsd / 1.19) * 100) / 100)
	assert.equal(l.passedOver?.gapUsd, Math.round((l.lineUsd! - l.passedOver!.exUsd!) * 100) / 100)
	assert.match(text, /cheaper at BerryBase: \$6\.01 ex VAT \(\$7\.15 incl\. VAT\), but out of stock there on 2026-12-10: \$6\.12 more here, both ex VAT \(assumed 19 % DE VAT\); listed prices, not landed costs/)
	assert.doesNotMatch(text, /in stock\b(?! there)/)
})

// lead-2, 9 Dec 2026: with no known rate for the VAT-inclusive side, no gap at all: "not comparable", no number.
test("a passed-over listing whose VAT can't be taken out is named as not comparable, with no gap", async () => {
	const { costLineText } = await import("../src/timeline/cost-words.js")
	const buy: BuyLink[] = [
		{ supplier: "Nowhere Shop", url: "https://example.org/a", packQty: 1, listed: { price: 1, currency: "USD", checked: "2026-12-09", vat: "inc", stock: "out of stock" } } as BuyLink,
		{ supplier: "Other Shop", url: "https://example.org/b", packQty: 1, listed: { price: 3, currency: "USD", checked: "2026-12-09", vat: "ex" } } as BuyLink,
	]
	const l = (await checkRobotParts([{ item: "sensor cable", mpn: "TEST-CABLE", qty: 1, packs: 1, buy }], { live: false })).lines[0]
	assert.equal(l.supplier, "Other Shop")
	assert.equal(l.passedOver?.gapUsd, null)
	assert.equal(l.passedOver?.notComparable, "one price includes VAT")
	const text = costLineText({ ...l, source: "listed" } as never)
	assert.match(text, /also listed at Nowhere Shop: \$1\.00 \(incl\. VAT\), out of stock there on 2026-12-09; not comparable: one price includes VAT/)
	assert.doesNotMatch(text, /more here/)
})
