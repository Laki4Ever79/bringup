// The design's cost field and its checks (BRI-141): priced in code from the bought lines, held until it is current for
// the design, adds up to the cent, sells the catalog's own part, can be bought and is in budget.
import { test } from "node:test"
import assert from "node:assert/strict"
import { costBasis, costChecks, costShapeError, costText, priceDesign, type Cost } from "../src/tools/cost.ts"
import { robotPartLines } from "../src/tools/robot-parts.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { fixtureContract, unpricedFixture } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { join } from "node:path"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
const roverSnap = (): ContractSnapshot => ({ revision: 3, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) })

const NOW = () => new Date("2026-12-04T12:00:00Z")
const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE, extra: Record<string, unknown> = {}) => ({ values: { ...d, cnc: m, ...extra } }) as unknown as ContractSnapshot
const printer = snap(PRINTER_DESIGN, PRINTER_MACHINE)
// The findings that hold the run (warnings are reported and never hold it).
const blocking = (c: ContractSnapshot) => costChecks(c, { now: NOW }).filter((v) => v.severity !== "warn")
const kinds = (c: ContractSnapshot) => blocking(c).map((v) => v.kind)
const withCost = (c: ContractSnapshot, cost: Cost, extra: Record<string, unknown> = {}) => ({ ...c, values: { ...c.values, cost, ...extra } }) as ContractSnapshot

test("a bare board without a cost is held too (pricing is mandatory in every design run); a machine without one is held, the parts agent woken", () => {
	assert.deepEqual(kinds(unpricedFixture()), ["cost-stale"])
	const v = costChecks(printer, { now: NOW })
	assert.deepEqual(v.map((x) => [x.kind, x.affects]), [["cost-stale", ["parts"]]])
	assert.match(v[0].message, /no cost yet: propose_contract_change with field cost/)
})

test("priced in code from the catalog's listed prices (a mock run): every line's sum to the cent, the total its lines', no violation", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	assert.equal(costShapeError(cost), null)
	assert.equal(cost.basis, costBasis(robotPartLines(printer), printer))
	assert.equal(cost.totalUsd, Math.round(cost.lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0) * 100) / 100)
	assert.equal(cost.verified, 0)
	// The printer's printed parts are priced from a listed filament spool (BRI-144).
	const printed = cost.lines.filter((l) => l.source === "filament").length
	assert.ok(printed > 0)
	// The unpriced lines, and the marker for the board's support parts (not a line: counted while they are missing).
	const marker = cost.unpriced.filter((u) => u.item === "board support parts")
	assert.equal(marker.length, 1)
	assert.equal(cost.listed + printed + cost.unpriced.length - marker.length, cost.lines.length)
	assert.match(costText(cost), /^\$\d+\.\d{2} for \d+ of \d+ lines \(\d+ from the catalog's listed prices, \d+ printed, from a listed filament spool; \d+ at an estimated exchange rate\) = board parts at LCSC list prices \(an estimate\) \$[\d.]+ \+ bought parts \$[\d.]+, plus \d+ unpriced: .*; listed prices, not checked live; by tax basis: mixed, not converted: \$[\d.]+ incl\. VAT \(\d+ lines?\) \+ \$[\d.]+ before VAT\/sales tax \(\d+ lines?\) \+ \$[\d.]+ tax not stated \(\d+ lines?\); rates fallback table, ECB 2026-12-03; not a landed cost: shipping, import VAT and duty not included \(parts from [^)]+\)$/)
	assert.deepEqual(kinds(withCost(printer, cost)), [])
})

test("held again when the design's bought parts change, when a sum is off by a cent, or a live check is over a day old", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const bigger = snap(PRINTER_DESIGN, { ...PRINTER_MACHINE, axes: PRINTER_MACHINE.axes.map((a) => ({ ...a, travelMm: a.travelMm + 50 })) } as typeof PRINTER_MACHINE)
	assert.deepEqual(kinds(withCost(bigger, cost)), ["cost-stale"])
	const i = cost.lines.findIndex((l) => l.lineUsd !== null)
	const off = { ...cost, lines: cost.lines.map((l, j) => (j === i ? { ...l, lineUsd: l.lineUsd! + 0.02 } : l)) }
	assert.deepEqual(kinds(withCost(printer, off)), ["price-math", "price-math"], "the line and then the total")
	assert.deepEqual(kinds(withCost(printer, { ...cost, live: true, checkedAt: "2026-12-02T12:00:00Z" })), ["cost-stale"])
})

test("a line priced at a link that isn't the catalog's for its part, a part that can't be bought, a price outside its range", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	// A part the catalog has others for (the pulley), so a missing one wakes the mechanics agent to pick another.
	const i = cost.lines.findIndex((l) => l.item === "pulley" && l.lineUsd !== null)
	const at = (patch: Partial<Cost["lines"][number]>) => withCost(printer, { ...cost, lines: cost.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
	assert.deepEqual(kinds(at({ url: "https://www.123-3d.co.uk/HIWIN-MGNR12R-linear-slider-rail-400mm-i4105.html" })), ["price-listing"])
	const gone = blocking(at({ status: "discontinued" }))
	assert.deepEqual(gone.map((v) => [v.kind, v.affects]), [["price-unavailable", ["mechanics"]]])
	assert.deepEqual(kinds(at({ lineUsd: null, why: "$459.11 a piece is outside $6.75–$108 for a rail (the catalog's 1 listing × 4)" })).filter((k) => k !== "price-math"), ["price-outlier"])
})

test("over the brief's budget: the mechanics agent is woken with the dearest lines first", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const c = withCost(printer, cost, { requirements: { ...PRINTER_DESIGN.requirements!, budgetUsd: 300 } })
	const v = blocking(c)
	assert.deepEqual(v.map((x) => [x.kind, x.affects]), [["over-budget", ["mechanics"]]])
	const dearest = [...cost.lines].filter((l) => l.lineUsd !== null).sort((a, b) => b.lineUsd! - a.lineUsd!)[0]
	assert.match(v[0].message, new RegExp(`over the brief's \\$300\\.00 by \\$${(cost.totalUsd! - 300).toFixed(2)}.*The dearest: ${dearest.item}`))
	assert.deepEqual(kinds(withCost(printer, cost, { requirements: { ...PRINTER_DESIGN.requirements!, budgetUsd: 2000 } })), [])
})

test("the mill too", async () => {
	const mill = snap(CNC_DESIGN, CNC_MACHINE)
	const cost = (await priceDesign(mill, { live: false, now: NOW }))!
	assert.ok(cost.totalUsd! > 0)
	assert.deepEqual(kinds(withCost(mill, cost)), [])
})

test("the mechanics agent's picks (cnc.partPicks): taken when they meet the design, refused and said when they don't", async () => {
	const { cncPartLines, pickOptions } = await import("../src/cnc/parts-list.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const cat = loadMechCatalog(join(import.meta.dirname, ".."))
	const pulleys = pickOptions(printer, cat, "pulley")
	// RobotDigg's pulley (BRI-147, in place of Ooznest's) is the cheaper of the two that meet the design.
	assert.deepEqual(pulleys.map((p) => [p.mpn.split(" ")[0], p.buyable]), [["RobotDigg", true], ["GOBILDA-3422-0005-0020", true]], "the discontinued Adafruit 1251 isn't an option")
	const picked = snap(PRINTER_DESIGN, { ...PRINTER_MACHINE, partPicks: { pulley: "GOBILDA-3422-0005-0020 GT2 pinion pulley 20T 5 mm bore" } } as typeof PRINTER_MACHINE)
	assert.match(cncPartLines(picked, cat).find((l) => l.item === "pulley")!.mpn, /^GOBILDA-3422/)
	const wrong = snap(PRINTER_DESIGN, { ...PRINTER_MACHINE, partPicks: { "heated bed": "E3D V6 1.75mm All-Metal HotEnd 24V" } } as typeof PRINTER_MACHINE)
	assert.match(cncPartLines(wrong, cat).find((l) => l.item === "heated bed")!.mpn, /MK52/)
	const v = costChecks(wrong, { now: NOW }).filter((x) => x.kind === "part-pick")
	assert.deepEqual(v.map((x) => x.affects), [["mechanics"]])
	assert.match(v[0].message, /cnc\.partPicks\["heated bed"\]: E3D V6 .* isn't in the catalog for it, so the list keeps Prusa MK52/)
})

test("the scripted mechanics agent: a part that can't be bought gets the next catalog part that meets the design", async () => {
	const { costPicks } = await import("../src/inference/scripts.ts")
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const gone = withCost(printer, { ...cost, lines: cost.lines.map((l) => (l.item === "pulley" ? { ...l, status: "out of stock" } : l)) })
	// The list's pulley is RobotDigg's; when it can't be bought, the next one that meets the design is goBILDA's.
	assert.match(cost.lines.find((l) => l.item === "pulley")!.mpn, /^RobotDigg UM-GT2-20T-5mm/)
	assert.match(costPicks(gone, new Set(["price-unavailable"]))?.picks.pulley ?? "", /^GOBILDA-3422/)
	assert.equal(costPicks(withCost(printer, cost, { requirements: { ...PRINTER_DESIGN.requirements!, budgetUsd: 300 } }), new Set(["over-budget"])), null, "no cheaper part in the catalog meets the printer: nothing to pick")
})

test("a part every catalog shop lists as unavailable, with no other part that meets the design: reported, never holding the run", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const warn = costChecks(withCost(printer, cost), { now: NOW }).filter((v) => v.severity === "warn")
	assert.deepEqual(warn.map((v) => [v.kind, v.affects]), [["price-unavailable", []], ["price-unavailable", []]])
	assert.match(warn[0].message, /^bed thermal cutoff \(Cantherm SDF DF128S\) is out of stock at LCSC, and no other catalog part meets the design: order it when it's back/)
	assert.match(warn[1].message, /^e-stop \(OMRON A22E-M-01.*\) is out of stock at LCSC, and no other catalog part meets the design: order it when it's back/)
	// Still priced: the shop's listed price, its status beside it.
	assert.deepEqual(cost.lines.filter((l) => l.status !== "not checked" && l.status !== "estimate" && !/at LCSC(: [^,]*)?, read /.test(l.status)).map((l) => [l.item, l.status, l.lineUsd !== null]), [["bed thermal cutoff", "out of stock", true], ["e-stop", "out of stock", true]])
})

test("a printed part's line (BRI-144's shared shape): grams of its filament's listed spool, to the cent, else price-math", async () => {
	// The bought lines only: the design's own printed lines (and their rest of the spool) are left out.
	const all = (await priceDesign(printer, { live: false, now: NOW }))!
	const lines = all.lines.filter((l) => l.made !== "printed")
	const cost = { ...all, lines, totalUsd: Math.round(lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0) * 100) / 100 }
	// 85 g of a 1000 g PETG spool listed at 22.99 USD: 1.95.
	const line = { item: "x-idler-mount", mpn: "PETG filament 1.75 mm", qty: 1, packs: 1, supplier: null, url: null, shopPrice: { price: 22.99, currency: "USD" }, unitUsd: 1.95, lineUsd: 1.95, source: "filament" as const, estimatedRate: false, basis: "85 g of a 1000 g spool", status: "not checked", made: "printed" as const, material: "PETG", grams: 85, spoolG: 1000 }
	const add = (l: typeof line) => withCost(printer, { ...cost, lines: [...cost.lines, l], totalUsd: Math.round((cost.totalUsd! + l.lineUsd) * 100) / 100 })
	assert.deepEqual(kinds(add(line)), [])
	assert.deepEqual(kinds(add({ ...line, lineUsd: 2.5, unitUsd: 2.5 })), ["price-math"])
})

test("a live price more than 5% from the listed one (audit PR1): kept and flagged for a re-check, a warning that never holds the run", async () => {
	const { checkRobotParts } = await import("../src/tools/robot-parts.ts")
	const { readableShop } = await import("../src/tools/offers.ts")
	// A line whose first shop answers automated reads and has a dated listed price, on a page of its own (no variant).
	const pulley = robotPartLines(printer).filter((l) => l.buy[0] && readableShop(l.buy[0].url) && l.buy[0].listed && !l.buy[0].variant).slice(0, 1)
	assert.equal(pulley.length, 1)
	const link = pulley[0].buy[0]
	const page = (price: number) => async () => new Response(`<html><script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "pulley", offers: { "@type": "Offer", price: String(price), priceCurrency: link.listed!.currency, availability: "https://schema.org/InStock" } })}</script></html>`, { status: 200, headers: { "content-type": "text/html" } })
	const at = async (price: number) => (await checkRobotParts(pulley, { live: true, gentle: false, fetch: page(price) as unknown as typeof fetch, now: NOW })).lines[0]
	const same = await at(link.listed!.price)
	assert.equal(same.recheck, undefined)
	const dear = await at(Math.round(link.listed!.price * 1.2 * 100) / 100)
	assert.equal(dear.priceSource, "live")
	assert.match(dear.recheck ?? "", new RegExp(`is \\+20% from the \\$[\\d.]+ listed on ${link.listed!.checked}: re-check the page and re-date the listing`))
})

test("the total's tax bases, each its own subtotal (lead-6 re-audit R1): they add up to the total, none summed silently", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const subs = [...costText(cost).matchAll(/\$([\d.]+) (?:incl\. VAT|before VAT\/sales tax|tax not stated) \(\d+ lines?\)/g)].map((m) => Number(m[1]))
	assert.equal(subs.length, 3)
	assert.equal(Math.round(subs.reduce((n, x) => n + x, 0) * 100) / 100, cost.totalUsd)
})

test("the enclosed supply's saving isn't given while its inlet and earth lugs are unpriced (lead-6 re-audit R2)", async () => {
	const { supplySavingUsd } = await import("../src/tools/cost.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	assert.equal(supplySavingUsd(printer, loadMechCatalog(join(import.meta.dirname, ".."))), null)
	const over = withCost(printer, (await priceDesign(printer, { live: false, now: NOW }))!, { requirements: { ...PRINTER_DESIGN.requirements!, budgetUsd: 300 } })
	assert.doesNotMatch(blocking(over).find((v) => v.kind === "over-budget")!.message, /enclosed/)
})

test("beside the total: not a landed cost, shipping, import VAT and duty not included, naming the bought parts' shops (lead-6's BRI-147 audit M1)", async () => {
	const s = fixtureContract() as ContractSnapshot
	s.values = { ...s.values, ...structuredClone(PRINTER_DESIGN), cnc: structuredClone(PRINTER_MACHINE) } as never
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const m = /; not a landed cost: shipping, import VAT and duty not included \(parts from ([^)]+)\)$/.exec(costText(cost))
	assert.ok(m, costText(cost))
	assert.ok(m[1].split(", ").includes("RobotDigg"))
	assert.ok(!m[1].includes("JLCPCB"), "JLCPCB's fees say their own shipping")
})

test("a part bought elsewhere carries what to ask for (the catalog's orderSpec) onto its cost line, for the order checklist (lead-5, 8 Dec 2026)", async () => {
	const cost = (await priceDesign(printer, { live: false }))!
	const spec = (mpn: string) => cost.lines.find((l) => l.mpn.startsWith(mpn))?.orderSpec
	// The machine lines (parts-list.ts) pass it on too: an exact maker part says so, with what to check, never a lookalike.
	assert.match(spec("NMB 04010SS-24N-AT-00") ?? "", /^this exact part: NMB 04010SS-24N-AT-00\. Check on the listing: the full number/)
	assert.match(spec("Prusa MK52") ?? "", /^this exact part: Prusa Research MK52/)
	// A line with no spec in the catalog has none.
	assert.equal(cost.lines.find((l) => l.mpn.startsWith("Bondtech BMG"))?.orderSpec, undefined)
	// The rover's: its no-shop lines carry it from the catalog onto the cost line.
	const rover = (await priceDesign(roverSnap(), { live: false }))!
	const items = ["caster", "board screw", "sensor screw", "sensor nut", "motor lead"]
	for (const item of items) assert.ok(rover.lines.find((l) => l.item === item)?.orderSpec, item)
})

test("a shop's delivery facts (catalog/shops.json) ride on its line for the buyer's country, never in the total (Opencircuit to Serbia, read 8 Dec 2026)", async () => {
	const { checkRobotParts } = await import("../src/tools/robot-parts.ts")
	const lines = robotPartLines(roverSnap()).filter((l) => l.item === "motor")
	assert.ok(lines.length)
	const m = (await checkRobotParts(lines, { live: false, buyer: { country: "RS", from: "setting" } })).lines[0]
	assert.equal(m.supplier, "Opencircuit")
	assert.equal(m.ship?.text, "from NL; 16.95 EUR delivery; free over 250.00 EUR; crosses customs into RS: import VAT or duty may be due")
	assert.equal(m.ship?.source?.url, "https://opencircuit.shop/orderinginformation")
	// The cost line carries it for the order checklist; the total doesn't include it.
	const cost = (await priceDesign(roverSnap(), { live: false }))!
	const line = cost.lines.find((l) => l.item === "motor")!
	assert.equal(line.lineUsd, 60.09)
})

// lead-2, 10 Dec 2026: a bought line priced from the dated LCSC listing (the input fuse, C207028) is checked against that
// listing as the board's lines are: LCSC's order count and its piece price to the shop's precision ($0.6261).
test("a bought line priced from the dated LCSC listing is that listing's order: count and piece price", async () => {
	const cost = (await priceDesign(printer, { live: false, now: NOW }))!
	const i = cost.lines.findIndex((l) => l.item === "input fuse")
	assert.ok(i >= 0 && cost.lines[i].lineUsd === 0.63 && cost.lines[i].shopPrice?.price === 0.6261, JSON.stringify(cost.lines[i]))
	assert.deepEqual(kinds(withCost(printer, cost)), [], "as priced: no violation")
	// Two bought where the listing's order for one is one, the line's own arithmetic right (2 × $0.6261 = $1.25).
	const two = { ...cost, lines: cost.lines.map((l, j) => (j === i ? { ...l, packs: 2, lineUsd: 1.25 } : l)) }
	const total = Math.round(two.lines.reduce((s, l) => s + (l.lineUsd ?? 0), 0) * 100) / 100
	const v = blocking(withCost(printer, { ...two, totalUsd: total })).filter((x) => x.kind === "price-listing")
	assert.equal(v.length, 1, JSON.stringify(blocking(withCost(printer, { ...two, totalUsd: total }))))
	assert.match(v[0].message, /input fuse \(0997020\.WXN\): 2 at \$0\.6261 isn't the dated LCSC listing's order \(1 at \$0\.6261\)/)
})
