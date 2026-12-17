// A stepper machine's whole parts list (src/cnc/parts-list.ts; the user, 30 Nov 2026: "cnc machines are missing hardware
// parts in the parts list"). Before: robotPartLines returned nothing for a CNC or a printer, so parts.md listed no
// mechanics. After: every contract field has its line, who chose each part says why, and the best pick's alternatives
// say what they give up. The ranking never sees a shop or an affiliate tag ("definitely don't to commision over
// function").
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { robotPartLines, checkRobotParts } from "../src/tools/robot-parts.ts"
import { cncListGaps, cncPartLines, rankCandidates, type MachineLine } from "../src/cnc/parts-list.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { boughtPartsMd } from "../src/package/build.ts"
import { loadAffiliateTags, NO_TAGS } from "../src/tools/affiliate.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { tempDir } from "./helpers.ts"

const root = join(import.meta.dirname, "..")
const cat = loadMechCatalog(root)
const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE, summary?: string) => ({ values: { ...d, ...(summary ? { requirements: { ...d.requirements!, summary } } : {}), cnc: m } }) as unknown as ContractSnapshot
const mill = snap(CNC_DESIGN, CNC_MACHINE)
const printer = snap(PRINTER_DESIGN, PRINTER_MACHINE)
const find = (ls: MachineLine[], item: string) => ls.filter((l) => l.item === item)

test("the mill's list: four steppers, each screw with its nut, coupler and two end supports, rails cut to the travel, the frame, its fasteners, the spindle, e-stop and brick; nothing dropped", () => {
	const ls = robotPartLines(mill) as MachineLine[]
	assert.deepEqual(cncListGaps(mill, ls), [])
	assert.equal(find(ls, "stepper")[0].qty, 4, "X, Y twice (a gantry), Z")
	assert.deepEqual(find(ls, "lead screw").map((l) => l.qty), [1, 2, 1])
	assert.equal(find(ls, "lead nut")[0].qty, 4)
	assert.equal(find(ls, "coupler")[0].qty, 4)
	assert.equal(find(ls, "end support")[0].qty, 8)
	const rail = find(ls, "rail")[0]
	assert.equal(rail.qty, 4)
	assert.match(rail.why, /cut to X 366 mm, Y 2 × 266 mm, Z 116 mm/)
	assert.match(rail.why, /generic MGN12 rail from another maker/, "a rail from another maker than the design's says so")
	assert.equal(find(ls, "motor screw")[0].qty, 16, "four per NEMA 17")
	assert.ok(find(ls, "extrusion").every((l) => /2040/.test(l.mpn) && l.chosen === "default" && /chosen for you: 2040/.test(l.why)))
	assert.equal(find(ls, "spindle")[0].mpn, "Genmitsu GS-775MR")
	assert.match(find(ls, "power brick")[0].mpn, /GST280A24-C6P/, "BRI-145 (a): the printer's brick, its Mini-Fit plug on the 27 A header")
	assert.equal(find(ls, "hotend").length, 0)
})

test("the printer's list: belts, pulleys and idlers on X and Y, a screw on Z, the extruder's motor, hotend, bed, fans and the 280 W brick", () => {
	const ls = robotPartLines(printer) as MachineLine[]
	assert.deepEqual(cncListGaps(printer, ls), [])
	assert.equal(find(ls, "stepper")[0].qty, 4, "X, Y, Z and the extruder")
	assert.equal(find(ls, "pulley")[0].qty, 2)
	assert.equal(find(ls, "idler")[0].qty, 2)
	assert.match(find(ls, "belt")[0].mpn, /1\.1 m$/)
	assert.equal(find(ls, "lead screw").length, 1)
	assert.equal(find(ls, "spindle").length, 0)
	assert.match(find(ls, "heated bed")[0].mpn, /MK52/)
	assert.equal(find(ls, "fan").length, 2)
	// The bed's thermal cutoff (the user's decision, 4 Dec 2026): the catalog's pick for a 90 °C bed, with its wiring note.
	const tco = find(ls, "bed thermal cutoff")
	assert.equal(tco.length, 1)
	assert.equal(tco[0].mpn, "Cantherm SDF DF128S")
	assert.match(tco[0].buy[0].url, /C17314340/)
	assert.match(tco[0].why, /bed's underside.*in series with the e-stop button's normally-closed contact/)
	assert.equal(find(robotPartLines(mill) as MachineLine[], "bed thermal cutoff").length, 0, "a mill has none")
	assert.match(find(ls, "power brick")[0].mpn, /GST280A24/)
	assert.ok(find(ls, "extrusion").every((l) => /2020/.test(l.mpn)))
})

test("the hotend: the cheapest meeting the design's volts and top temperature when no target is stated (the 30 W V6, saying it heats slower), the 40 W Revo as its alternative; a stated heat-up target picks the Revo", async () => {
	// The V6 at 3DJake (read 7 Dec 2026; E3D's own shop is held, BRI-147 G3): the cheapest that fits, the Revo Six its
	// priced alternative.
	const hot = find(cncPartLines(printer, cat), "hotend")[0]
	assert.equal(hot.mpn, "E3D V6 1.75mm All-Metal HotEnd 24V")
	assert.deepEqual(hot.buy.map((b) => b.supplier), ["3DJake"])
	assert.match(hot.why, /the cheapest 24 V hotend to 260 °C \(the design states no heat-up or flow target\); 30 W: slower heat-up than 40 W/)
	assert.deepEqual(hot.alternatives?.map((a) => [a.mpn, a.buy.map((b) => b.supplier)]), [["E3D Revo Six 24V 40W", ["3DJake"]]])
	assert.match(hot.alternatives![0].gives, /a 40 W heater for 30 W \(faster heat-up\)/)
	const { hotendMinWatts } = await import("../src/cnc/types.ts")
	assert.equal(hotendMinWatts({ heatUpS: 60 }, 215), 46, "8 + 12 × 190 / 60: past both")
	assert.equal(hotendMinWatts({ heatUpS: 90 }, 215), 34, "8 + 12 × 190 / 90")
	const fast = snap(PRINTER_DESIGN, { ...PRINTER_MACHINE, hotend: { ...(PRINTER_MACHINE as { hotend: object }).hotend, heatUpS: 90 } } as typeof PRINTER_MACHINE)
	const rev = find(cncPartLines(fast, cat), "hotend")[0]
	assert.equal(rev.mpn, "E3D Revo Six 24V 40W")
	assert.match(rev.why, /meeting the design's \d+ °C in 90 s \(≥ \d+ W, an estimate\)/)
})

test("what the brief names wins: a mill whose summary says 2020 extrusion gets 2020, marked as the brief's choice", () => {
	const ls = cncPartLines(snap(CNC_DESIGN, CNC_MACHINE, "Desktop CNC router on 2020 extrusion"), cat)
	assert.ok(find(ls, "extrusion").every((l) => /2020/.test(l.mpn) && l.chosen === "brief" && /the brief names 2020/.test(l.why)))
})

test("the coverage check names a contract field whose line went missing", () => {
	const ls = cncPartLines(printer, cat).filter((l) => l.item !== "hotend" && l.item !== "spindle")
	assert.deepEqual(cncListGaps(printer, ls), ["the parts list has no line for cnc.hotend"])
})

test("commission never decides: the ranking takes no shop or tag, and an affiliate file changes only the links shown", () => {
	assert.equal(rankCandidates.length, 2, "the list and the design's test (and an optional score): nothing about shops or tags")
	const off = cncPartLines(printer, cat)
	const home = tempDir()
	mkdirSync(home, { recursive: true })
	writeFileSync(join(home, "affiliate.json"), JSON.stringify({ hosts: { "e3d-online.com": { aff: "x" }, "ooznest.co.uk": { aff: "y" } } }))
	const prev = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = home
	try {
		const tags = loadAffiliateTags()
		assert.ok(tags.enabled)
		const on = cncPartLines(printer, cat)
		assert.deepEqual(on, off, "the same parts, in the same order, with the same plain links")
		assert.equal(find(on, "hotend")[0].mpn, "E3D V6 1.75mm All-Metal HotEnd 24V")
	} finally {
		if (prev === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = prev
	}
})

const offerPage = (price: number, availability: string) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", offers: { "@type": "Offer", price, priceCurrency: "USD", availability } })}</script>`

test("the best pick out of stock: the alternative in stock is the one to order now, with both totals; parts.md says so", async () => {
	const best: MachineLine = { item: "hotend", mpn: "BEST", qty: 1, packs: 1, buy: [{ supplier: "ShopA", url: "https://reichelt.com/best" }], why: "w", chosen: "default", covers: "cnc.hotend", alternatives: [{ mpn: "ALT", buy: [{ supplier: "ShopB", url: "https://adafruit.com/alt" }], gives: "a 30 W heater" }] }
	const shops = (async (url: string) => new Response(url.includes("best") ? offerPage(60, "https://schema.org/OutOfStock") : offerPage(50, "https://schema.org/InStock"), { status: 200 })) as unknown as typeof fetch
	const r = await checkRobotParts([best], { live: true, gentle: false, fetch: shops, now: () => new Date("2026-11-30T12:00:00Z") })
	assert.equal(r.lines[0].mpn, "BEST", "the line stays the best pick: waiting stays an option")
	assert.equal(r.lines[0].status, "out of stock")
	assert.equal(r.lines[0].orderNow?.mpn, "ALT")
	assert.equal(r.orderNowUsd, 50)
	const md = boughtPartsMd(r, NO_TAGS).join("\n")
	assert.match(md, /\| ↳ order now instead \| ALT \| 1 \| \[ShopB\]\(https:\/\/adafruit\.com\/alt\) \| in stock \| \$50\.00 \| gives up: a 30 W heater; or wait for the BEST \|/)
	assert.match(md, /Order everything now .*: \$50\.00; or wait for the best picks: /)
	// In stock: no alternative is checked, nothing to choose.
	const fine = await checkRobotParts([best], { live: true, gentle: false, fetch: (async () => new Response(offerPage(60, "https://schema.org/InStock"), { status: 200 })) as unknown as typeof fetch })
	assert.equal(fine.lines[0].orderNow, undefined)
	assert.equal(fine.orderNowUsd, undefined)
})

test("the printed parts' input: a NEMA 17 mount per motor from the stepper's face, and a mill's spindle clamp from its body", async () => {
	const { cncPrintedInput } = await import("../src/tools/cnc-printed.ts")
	// The scripted mill's mount (ribbed) and clamp pass under the cut (src/printer/printed-parts.ts): built; a part that
	// fails (a test 0.5 mm tool) is bought and not built.
	const m = cncPrintedInput({ cnc: CNC_MACHINE, cncTargets: CNC_TARGETS }, cat)!
	assert.deepEqual(m.motor, { count: 4, frameMm: 42, holeSpacingMm: 31, holeThreadMm: 3, pilotMm: 22, ribMm: 15 })
	assert.deepEqual(m.spindle, { bodyDiaMm: 43 })
	assert.deepEqual(m.missing, [])
	const thin = cncPrintedInput({ cnc: CNC_MACHINE, cncTargets: { ...CNC_TARGETS, cut: { ...(CNC_TARGETS as { cut: object }).cut, toolMm: 0.5 } } as typeof CNC_TARGETS }, cat)!
	assert.equal(thin.motor, null)
	assert.equal(thin.spindle, null)
	const p = cncPrintedInput({ cnc: PRINTER_MACHINE }, cat)!
	assert.equal(p.motor!.count, 4, "X, Y, Z and the extruder")
	assert.equal(p.spindle, null)
	// Their feet are in the bought list: two M5 T-nuts per mount (the mill's 4 motors and its clamp).
	const ls = cncPartLines(mill, cat)
	assert.match(find(ls, "t-nut")[0].why, /4 motor mounts, the spindle clamp/)
	assert.equal(find(ls, "t-nut")[0].qty, 16 * 2 + 8 * 2 + 4 * 2 + 2)
})

test("a part sold only at a held shop keeps its place among equal fits; the priced ones fill the others cheapest first; no held price is read (lead-2 and lead-6, 7 Dec 2026)", async () => {
	const { dropForbiddenLinks } = await import("../src/tools/shop-terms.ts")
	const link = (url: string, price: number) => ({ supplier: "S", url, packQty: 1, listed: { price, currency: "USD", checked: "2026-12-07" } })
	const [a, b, c] = dropForbiddenLinks([
		{ mpn: "A", buy: [link("https://example.com/a", 9)] },
		// Held (its shop's terms forbid automated use), and the cheapest there: that price must not move it.
		{ mpn: "B", buy: [link("https://e3d-online.com/b", 1)] },
		{ mpn: "C", buy: [link("https://example.com/c", 5)] },
	])
	assert.deepEqual(b.buy, [], "the held link is gone from what loads")
	assert.deepEqual(rankCandidates([a, b, c], () => true).map((p) => p.mpn), ["C", "B", "A"], "B keeps its slot; C and A fill the rest cheapest first")
	assert.deepEqual(rankCandidates([b, a, c], () => true).map((p) => p.mpn), ["B", "C", "A"])
})

test("a plug-in input fuse (BRI-145): the board's holder is soldered by JLCPCB, the fuse itself is a line of the machine's parts", () => {
	const v = (printer as any).values
	const l = find(cncPartLines(printer, cat), "input fuse")
	assert.equal(l.length, 1)
	assert.equal(l[0].mpn, "0997020.WXN")
	assert.match(l[0].why, /^F2's fuse: .*Keystone 3568/)
	const bare = { values: { ...v, parts: v.parts.filter((p: any) => p.role !== "input-fuse") } } as unknown as ContractSnapshot
	assert.equal(find(cncPartLines(bare, cat), "input fuse").length, 0, "no fuse on the board, no line")
})
