// A bought line's price (BRI-141, the user: "Those pricings should be correct, very robustly"): the quantity break for
// the count bought, never a range's low end; packs rounded up; a per-length price times the cut; a price outside its
// item's range left out of the total; money to the cent, in the shop's currency and in USD.
import { test } from "node:test"
import assert from "node:assert/strict"
import { offerUnitPrice, readOffer, type Offer } from "../src/tools/offers.ts"
import { linePrice, USD_PER, type BuyLink, type RobotPartLine } from "../src/tools/robot-parts.ts"
import type { Bounds } from "../src/tools/price-bounds.ts"

const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", offers: o })}</script>`
// Ooznest's M5 drop-in nut page as it publishes it (4 Dec 2026): eight quantity breaks, lowPrice the 500+ one.
const TIERS = [[1, 9, "0.22"], [10, 24, "0.20"], [25, 49, "0.18"], [50, 99, "0.17"], [100, 249, "0.13"], [250, 499, "0.11"], [500, 999, "0.08"], [1000, null, "0.07"]] as const
const tnutPage = ld({ "@type": "AggregateOffer", availability: "https://schema.org/InStock", priceCurrency: "GBP", lowPrice: "0.07", highPrice: "0.22", offerCount: 8, offers: TIERS.map(([min, max, price]) => ({ "@type": "Offer", price, eligibleQuantity: { minValue: min, ...(max ? { maxValue: max } : {}) } })) })
// Ooznest's cut-to-size 20x20 extrusion: GBP per 0.10 m, with breaks by the number of pieces.
const extrusionPage = ld({ "@type": "AggregateOffer", priceCurrency: "GBP", lowPrice: "0.65", highPrice: "0.92", offers: [[1, 9, "0.92"], [10, 24, "0.88"]].map(([min, max, price]) => ({ "@type": "Offer", price, eligibleQuantity: { minValue: min, maxValue: max }, priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency: "GBP", referenceQuantity: { value: "0.10", unitCode: "MTR" } } })) })
const line = (item: string, qty: number, extra: Partial<RobotPartLine> = {}) => ({ item, mpn: "X", qty, packs: qty, buy: [], ...extra }) as RobotPartLine
const NO_BOUNDS = null

test("an AggregateOffer's lowPrice is never the price: the page's quantity breaks are read, the first is the unit price", () => {
	const o = readOffer(tnutPage)!
	assert.equal(o.price, 0.22)
	assert.equal(o.tiers!.length, 8)
	assert.deepEqual([1, 9, 10, 28, 499, 500, 5000].map((n) => offerUnitPrice(o, n)), [0.22, 0.22, 0.2, 0.18, 0.11, 0.08, 0.07])
	// Variants at different prices with no breaks: no price for ours.
	const range = readOffer(ld({ "@type": "AggregateOffer", priceCurrency: "USD", lowPrice: "5", highPrice: "9" }))!
	assert.equal(range.price, null)
	assert.deepEqual(range.range, { low: 5, high: 9 })
	const two = readOffer(ld([{ "@type": "Offer", price: "5", priceCurrency: "USD" }, { "@type": "Offer", price: "9", priceCurrency: "USD" }]))!
	assert.equal(two.price, null, "two offers at different prices: no price taken")
	assert.equal(readOffer(ld([{ "@type": "Offer", price: "5", priceCurrency: "USD" }, { "@type": "Offer", price: "5", priceCurrency: "USD" }]))!.price, 5)
})

test("28 T-nuts sold singly: 28 × the 25-49 break (0.18 GBP), in GBP and USD to the cent, the rate an estimate", () => {
	const p = linePrice(line("t-nut", 28), { supplier: "Ooznest", url: "u", packQty: 1 }, readOffer(tnutPage), NO_BOUNDS)
	assert.deepEqual([p.packs, p.shopPrice, p.source, p.estimatedRate], [28, { price: 0.18, currency: "GBP" }, "live", true])
	assert.equal(p.unitUsd, Math.round(0.18 * USD_PER.GBP * 100) / 100)
	assert.equal(p.lineUsd, Math.round(0.18 * USD_PER.GBP * 28 * 100) / 100)
	assert.equal(p.lineUsd, 6.54) // at ECB's 3 Dec 2026 rate, 1.2982
	assert.match(p.basis, /^28 × piece at £0\.18 \(its price for 28\)$/)
})

test("28 T-nuts in packs of 10: 3 packs at the pack price, never 2.8", () => {
	const p = linePrice(line("t-nut", 28), { supplier: "S", url: "u", packQty: 10, listed: { price: 2.5, currency: "USD", checked: "2026-12-04" } }, null, NO_BOUNDS)
	assert.deepEqual([p.packs, p.unitUsd, p.lineUsd, p.source, p.estimatedRate], [3, 2.5, 7.5, "listed", false])
	assert.equal(p.basis, "3 × pack of 10 at 2.50 USD")
})

test("cut-to-length: 3 × 400 mm at 0.92 GBP per 100 mm is 3 × 3.68 GBP; the page's per-piece price is never taken per length", () => {
	const link: BuyLink = { supplier: "Ooznest", url: "u", packQty: 1, per: { lengthMm: 100 } }
	const p = linePrice(line("extrusion", 3, { cutMm: 400 }), link, readOffer(extrusionPage), NO_BOUNDS)
	assert.deepEqual([p.packs, p.shopPrice], [3, { price: 3.68, currency: "GBP" }])
	assert.equal(p.lineUsd, Math.round(0.92 * 4 * USD_PER.GBP * 3 * 100) / 100)
	assert.equal(p.basis, "3 × 400 mm at £0.92 per 100 mm (its price for 3)")
	// A cut pays its length pro rata (Ooznest's formula: base plus the rest per mm at the same rate): 360 mm is 3.31 GBP.
	assert.equal(linePrice(line("extrusion", 1, { cutMm: 360 }), link, readOffer(extrusionPage), NO_BOUNDS).shopPrice!.price, 3.31)
	// The shop's own formula when the catalog states it (BRI-141 audit PR4, Ooznest): the first 100 mm at the break's
	// price, the rest at 0.0077 GBP/mm ex VAT x 1.2: 400 mm is 0.92 + 300 x 0.00924 = 3.692, so 3.69 GBP a piece.
	const formula = linePrice(line("extrusion", 3, { cutMm: 400 }), { ...link, per: { lengthMm: 100, restPerMm: 0.00924 } }, readOffer(extrusionPage), NO_BOUNDS)
	assert.deepEqual(formula.shopPrice, { price: 3.69, currency: "GBP" })
	assert.equal(formula.lineUsd, Math.round(3.69 * 3 * USD_PER.GBP * 100) / 100)
	assert.match(formula.basis, /^3 × 400 mm at £0\.92 for the first 100 mm \+ 0\.00924 GBP\/mm \(the shop's formula\)/)
	// The page per length, the catalog per piece: no price, said why.
	const wrong = linePrice(line("extrusion", 3, { cutMm: 400 }), { supplier: "Ooznest", url: "u", packQty: 1 }, readOffer(extrusionPage), NO_BOUNDS)
	assert.equal(wrong.lineUsd, null)
	assert.match(wrong.problem!, /per 100 mm of length; the catalog's rule is per piece/)
	// No cut length on a per-length part: no price.
	assert.match(linePrice(line("extrusion", 3), link, readOffer(extrusionPage), NO_BOUNDS).problem!, /states no cut length/)
})

test("a page with a variant range falls back to the catalog's dated listed price and says so", () => {
	const o: Offer = { price: null, currency: "USD", availability: "in stock", leadDays: null, range: { low: 5, high: 9 } }
	const p = linePrice(line("coupler", 2), { supplier: "S", url: "u", listed: { price: 4.95, currency: "USD", checked: "2026-12-04" } }, o, NO_BOUNDS)
	assert.deepEqual([p.lineUsd, p.source], [9.9, "listed"])
	assert.match(p.problem!, /5–9 USD across its variants/)
})

test("a unit price outside its item's catalog range is left out of the total, with the range named", () => {
	const bounds: Bounds = { catalogSha: "x", spread: 4, items: { rail: { min: 8, max: 150, per: "piece", from: 2 }, extrusion: { min: 2, max: 45, per: "metre", from: 1 } } }
	const rail = linePrice(line("rail", 3), { supplier: "S", url: "u", listed: { price: 361.5, currency: "GBP", checked: "2026-12-04" } }, null, bounds)
	assert.equal(rail.lineUsd, null)
	assert.match(rail.problem!, /^\$469\.30 a piece is outside \$8–\$150 for a rail \(the catalog's 2 listings × 4\)/)
	// Per metre: 0.65 GBP for a 400 mm piece read per piece is $2.06 a metre, inside; the same per 0.1 m is $8.26 a metre.
	const ok = linePrice(line("extrusion", 1, { cutMm: 400 }), { supplier: "S", url: "u", per: { lengthMm: 100 }, listed: { price: 0.65, currency: "GBP", checked: "d" } }, null, bounds)
	assert.equal(ok.lineUsd, Math.round(0.65 * 4 * USD_PER.GBP * 100) / 100)
	const low = linePrice(line("extrusion", 1, { cutMm: 1000 }), { supplier: "S", url: "u", per: { lengthMm: 1000 }, listed: { price: 0.65, currency: "GBP", checked: "d" } }, null, bounds)
	assert.equal(low.lineUsd, null, "65p a metre for aluminium extrusion is a misread")
})

// RobotDigg sells several variants on one page; its JSON-LD offer is the first variant's, and its spec table (in the
// page's script) has each variant's SKU and price in cents (BRI-147, read 7 Dec 2026).
const variantPage = (table: boolean) =>
	`<html>${ld({ "@type": "Offer", url: "https://www.robotdigg.com/product/225", priceCurrency: "USD", price: "320.00", availability: "https://schema.org/InStock" }).replace('"@type":"Product"', '"@type":"Product","sku":"2020AP"')}` +
	(table ? `<script>var specs=[{"id":"1","fdProductId":"225","fdNumber":"2020AP","fdPrice":"32000","fdSize":"100 meters"},{"id":"2","fdProductId":"225","fdNumber":"2020AP-600","fdPrice":"200","fdSize":"600mm"}]</script>` : "") +
	"</html>"
const rdLink: BuyLink = { supplier: "RobotDigg", url: "https://www.robotdigg.com/product/225", packQty: 1, variant: "2020AP-600", listed: { price: 2, currency: "USD", checked: "2026-12-07" } }

test("a page that sells several variants: our variant's price from its table, never the page's first-variant offer", () => {
	const o = readOffer(variantPage(true))!
	assert.equal(o.sku, "2020AP")
	assert.deepEqual(o.variants, [{ sku: "2020AP", price: 320 }, { sku: "2020AP-600", price: 2 }])
	const p = linePrice(line("extrusion", 3, { cutMm: 450 }), rdLink, o, NO_BOUNDS)
	assert.equal(p.source, "live")
	assert.equal(p.lineUsd, 6)
	assert.match(p.basis, /^3 × piece at \$?2\.00/)
	// No table and the offer names another variant: the dated listed price, with the reason.
	const bare = linePrice(line("extrusion", 3, { cutMm: 450 }), rdLink, readOffer(variantPage(false)), NO_BOUNDS)
	assert.equal(bare.source, "listed")
	assert.match(bare.problem ?? "", /the page's price is for its variant 2020AP, not ours \(2020AP-600\)/)
	// A link that names no variant on a page with several prices takes none of them.
	const none = linePrice(line("extrusion", 3, { cutMm: 450 }), { ...rdLink, variant: undefined, listed: undefined }, o, NO_BOUNDS)
	assert.equal(none.lineUsd, null)
	assert.match(none.problem ?? "", /2 variants at different prices and the catalog names none/)
})
