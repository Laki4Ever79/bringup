// The total's "plus N unpriced: …" names each unpriced line by what it is (lead-2, 7 Dec 2026): a board part by its MPN
// and LCSC number, a bought part by its item; two unpriced board parts are two names, not one "board part".
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { costLineText, costText, unpricedName } from "../src/timeline/cost-words.js"

const line = (item: string, mpn: string, lineUsd: number | null, supplier: string | null = null) => ({ item, mpn, qty: 1, packs: 1, lineUsd, supplier, source: "listed", why: lineUsd === null ? "no price" : undefined })

test("unpriced board parts are named by MPN (with the LCSC number), bought parts by item", () => {
	const lines = [
		line("board part", "SHT40-AD1B-R2 (C2909890)", null, "LCSC"),
		line("board part", "ESP32-C3-MINI-1-N4 (C2838502)", null, "LCSC"),
		line("board part", "AP2112K-3.3TRG1 (C51118)", 0.12, "LCSC"),
		line("stepper", "17HS15-1504S1", null),
	]
	const cost = { basis: "listed", live: false, checkedAt: "2026-12-07T00:00:00Z", lines, totalUsd: 0.12, verified: 0, listed: 1, estimated: 0, unpriced: lines.filter((l) => l.lineUsd === null).map((l) => ({ item: l.item, mpn: l.mpn, why: "no price" })) }
	const t = costText(cost as unknown as Parameters<typeof costText>[0])
	assert.match(t, /plus 3 unpriced: SHT40-AD1B-R2 \(C2909890\), ESP32-C3-MINI-1-N4 \(C2838502\), stepper/)
	assert.doesNotMatch(t, /unpriced: [^;]*\bboard part\b/)
	assert.equal(unpricedName({ item: "stepper", mpn: "17HS15-1504S1" }), "stepper")
	assert.equal(unpricedName({ item: "board support part", mpn: "GRM188R61A106KE69D (C15525)" }), "GRM188R61A106KE69D (C15525)")
})

test("a held shop's line says unpriced once, not \"unpriced, unpriced: …\" (8 Dec walk)", () => {
	const held = { item: "t-nut", mpn: "x", qty: 58, lineUsd: null, supplier: null, source: "listed", status: "listed", vat: undefined, estimatedRate: undefined, why: "unpriced: Ooznest's terms forbid automated use (no price read, no link)" } as unknown as Parameters<typeof costLineText>[0]
	assert.equal(costLineText(held), "t-nut ×58: unpriced, Ooznest's terms forbid automated use (no price read, no link)")
	assert.equal(costLineText({ ...held, why: "the shop states no price" }), "t-nut ×58: unpriced, the shop states no price")
})

test("a line converted from another currency states the shop's sum, the rate and its date (lead-2, 8 Dec 2026)", () => {
	const motor = { item: "motor", mpn: "POLOLU-2367 100:1 MP 6V", qty: 2, packs: 2, lineUsd: 60.09, supplier: "Opencircuit", source: "listed", status: "not checked", vat: "ex", estimatedRate: true, rate: 1.0827, shopPrice: { price: 27.75, currency: "EUR" } } as unknown as Parameters<typeof costLineText>[0]
	assert.equal(costLineText(motor, { date: "2026-12-03", source: "fallback table" }), "motor ×2: $60.09 (before VAT/sales tax, listed, €55.50 at 1.0827 USD/EUR, ECB via the fallback table 2026-12-03, an estimate)")
	assert.equal(costLineText(motor), "motor ×2: $60.09 (before VAT/sales tax, listed, €55.50 at 1.0827 USD/EUR, an estimate)")
	// 2 × 27.75 = 55.50 EUR, × 1.0827 = 60.0899: the line is the shop's sum converted, not two rounded unit prices (60.08).
	assert.equal(Math.round(55.5 * 1.0827 * 100) / 100, 60.09)
})

test("a priced line the shop can't sell now says so on the line (BerryBase's 1430 wheels, out of stock, 8 Dec 2026)", () => {
	const wheel = { item: "wheel", mpn: "POLOLU-1430 wheel 80x10 mm", qty: 2, packs: 1, lineUsd: 7.15, supplier: "BerryBase", source: "listed", status: "out of stock", vat: "inc", estimatedRate: true, rate: 1.0827, shopPrice: { price: 6.6, currency: "EUR" } } as unknown as Parameters<typeof costLineText>[0]
	assert.equal(costLineText(wheel, { date: "2026-12-03", source: "fallback table" }), "wheel ×2: $7.15 (incl. VAT, listed, €6.60 at 1.0827 USD/EUR, ECB via the fallback table 2026-12-03, an estimate; out of stock at BerryBase)")
})

test("a total that mixes tax bases says so, with each basis's subtotal and count, never converted (lead-2, 8 Dec 2026)", async () => {
	const { taxBasis } = await import("../src/timeline/cost-words.js")
	const l = (lineUsd: number, vat?: "inc" | "ex") => ({ lineUsd, vat }) as never
	assert.equal(taxBasis([l(7.15, "inc"), l(60.09, "ex"), l(1, "ex")]), "mixed, not converted: $7.15 incl. VAT (1 line) + $61.09 before VAT/sales tax (2 lines)")
	assert.equal(taxBasis([l(60.09, "ex")]), "$60.09 before VAT/sales tax (1 line)")
	assert.equal(taxBasis([l(7.15, "inc")]), "")
})

// 9 Dec Studio walk (lead-5): the cost card showed a board part's price with no stock and no read date ("$5.90 (before
// VAT/sales tax)"), so "fewer than the 10 needed" never showed there; and a shop that refused today's check left only
// "listed". Each line now says what was read and when.
test("a board line says its stock and the read's date; a bought line says when its shop refused today's check", () => {
	const esp = { item: "board part", mpn: "ESP32-C3-MINI-1-N4 (C2838502)", qty: 2, packs: 2, lineUsd: 5.9, supplier: "LCSC", source: "live", status: "in stock at LCSC, read 2026-12-09 17:12 UTC", vat: "ex", estimatedRate: false } as unknown as Parameters<typeof costLineText>[0]
	assert.equal(costLineText(esp), "ESP32-C3-MINI-1-N4 (C2838502) ×2: $5.90 (before VAT/sales tax; in stock at LCSC, read 2026-12-09 17:12 UTC)")
	const ldo = { ...esp, mpn: "RT9080-33GJ5 (C841192)", qty: 10, lineUsd: 1.2, source: "listed", status: "fewer than the 10 needed at LCSC, read 2026-12-07" } as typeof esp
	assert.equal(costLineText(ldo), "RT9080-33GJ5 (C841192) ×10: $1.20 (before VAT/sales tax, listed; fewer than the 10 needed at LCSC, read 2026-12-07)")
	assert.equal(costLineText({ ...ldo, status: "not checked" }), "RT9080-33GJ5 (C841192) ×10: $1.20 (before VAT/sales tax, listed)", "no read, nothing said")
	assert.equal(costLineText({ ...ldo, lineUsd: null, status: "not listed at LCSC, read 2026-12-09", why: "not listed at LCSC at the read 2026-12-09" }), "RT9080-33GJ5 (C841192) ×10: unpriced, not listed at LCSC at the read 2026-12-09. JLCPCB can't place it: swap it for an orderable part before you order")
	const battery = { item: "battery", mpn: "ADAFRUIT-2011", qty: 1, packs: 1, lineUsd: 12.5, supplier: "Adafruit", source: "listed", status: "not checked", vat: "ex", estimatedRate: false, refused: "HTTP 403" } as unknown as Parameters<typeof costLineText>[0]
	assert.equal(costLineText(battery), "battery ×1: $12.50 (before VAT/sales tax, listed; Adafruit refused today's check of its page (HTTP 403): check the price there before you buy)")
})

// lead-2, 10 Dec 2026: a buy list says which design it was priced from, at the top.
test("a cost names the design it was priced from: contract revision, board revision and size", async () => {
	const { pricedFromText } = await import("../src/timeline/cost-words.js")
	const { boardRevOf, pricedFrom } = await import("../src/tools/cost.ts")
	assert.equal(pricedFromText({ pricedFrom: { revision: 14, board: { rev: 13, widthMm: 44, heightMm: 30 } } }), "Priced from design rev 14 (board files from rev 13, 44×30 mm)")
	assert.equal(pricedFromText({ pricedFrom: { revision: 9 } }), "Priced from design rev 9 (no board built yet: its support parts aren't counted)")
	assert.equal(pricedFromText({}), "", "a cost from before this was recorded says nothing")
	assert.equal(boardRevOf("/out/rover/board/rev-13/fab/bom.csv"), 13)
	assert.equal(boardRevOf("/out/rover/fab/bom.csv"), null)
	const d = mkdtempSync(join(tmpdir(), "priced-from-"))
	const fab = join(d, "board", "rev-13", "fab")
	mkdirSync(fab, { recursive: true })
	writeFileSync(join(fab, "bom.csv"), "Comment,Designator,Footprint,LCSC Part #\n")
	const snap = { revision: 14, values: { outline: { widthMm: 44, heightMm: 30, thicknessMm: 1.6 } }, versions: {} } as never
	assert.deepEqual(pricedFrom(snap, join(fab, "bom.csv")), { revision: 14, board: { rev: 13, widthMm: 44, heightMm: 30 } })
	assert.deepEqual(pricedFrom(snap, join(d, "board", "rev-14", "fab", "bom.csv")), { revision: 14 }, "a board that didn't build isn't named")
	assert.deepEqual(pricedFrom(snap), { revision: 14 })
	// The run's top-level fab/ copy: the revision from its README.
	mkdirSync(join(d, "fab"))
	writeFileSync(join(d, "fab", "bom.csv"), "Comment,Designator,Footprint,LCSC Part #\n")
	writeFileSync(join(d, "fab", "README.txt"), "Oposum fab package: board revision 13, JLCPCB assembly format\n")
	assert.equal(boardRevOf(join(d, "fab", "bom.csv")), 13)
})
