// The buyer's country picks the shops and the parts list shows delivery (src/tools/buyer.ts; the user, 30 Nov 2026:
// "make them input their country", "Shipping cost should definitely be shown"). Shops here are fixtures; the part a line
// names never changes with the country.
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { buyerCountry, linksForBuyer, sameCustoms, shipFact, type ShopFacts } from "../src/tools/buyer.ts"
import { checkRobotParts, type RobotPartLine } from "../src/tools/robot-parts.ts"
import { deliveryMd } from "../src/package/build.ts"
import { tempDir } from "./helpers.ts"

const shops: ShopFacts[] = [
	{ host: "uk.example", name: "UKShop", shipsFrom: [{ country: "GB" }], shipsTo: { worldwide: true }, costs: [{ to: "GB", amount: 4, currency: "GBP" }, { to: "EU", amount: 12, currency: "GBP" }, { to: "worldwide", amount: 20, currency: "GBP" }] },
	{ host: "eu.example", name: "EUShop", shipsFrom: [{ country: "BG" }], shipsTo: { only: ["EU"] }, costs: [{ to: "EU", amount: 6, currency: "EUR", freeOver: { amount: 100, currency: "EUR" } }] },
	{ host: "us.example", name: "USShop", shipsFrom: [{ country: "US" }], shipsTo: { worldwide: true, excludes: ["RU"] }, costs: [{ to: "US", amount: 5, currency: "USD" }, { to: "worldwide", amount: 30, currency: "USD", from: true }] },
]
const toUsd = (a: number, c: string) => a * ({ USD: 1, EUR: 1.08, GBP: 1.27 } as Record<string, number>)[c]
const links = [{ supplier: "UKShop", url: "https://uk.example/p" }, { supplier: "EUShop", url: "https://eu.example/p" }, { supplier: "USShop", url: "https://www.us.example/p" }]
const order = (cc: string) => linksForBuyer(links, cc, toUsd, shops).map((b) => b.supplier)

test("the country: BRINGUP_COUNTRY, then ~/.bringup/buyer.json, never guessed from the system's language (S55); unknown says so", () => {
	const home = tempDir()
	assert.deepEqual(buyerCountry(home, { BRINGUP_COUNTRY: "de" }), { country: "DE", from: "setting" })
	writeFileSync(join(home, "buyer.json"), JSON.stringify({ country: "rs" }))
	assert.deepEqual(buyerCountry(home, {}), { country: "RS", from: "file" })
	const none = tempDir()
	assert.deepEqual(buyerCountry(none, { LANG: "de_DE.UTF-8", LC_ALL: "sr_RS.UTF-8" }), { country: null, from: "unknown" }, "the system's language is no guess")
})

test("each line's shops for the buyer: ships there, inside their customs area, then the cheaper stated delivery", () => {
	assert.deepEqual(order("DE"), ["EUShop", "UKShop", "USShop"], "inside the EU: no customs border, 6 EUR")
	assert.deepEqual(order("GB"), ["UKShop", "USShop", "EUShop"], "the EU shop doesn't ship to the UK: last, kept so the list can say so")
	assert.deepEqual(order("US"), ["USShop", "UKShop", "EUShop"])
	assert.deepEqual(order("RS"), ["UKShop", "USShop", "EUShop"], "Serbia: both cross customs; 20 GBP ($25) before 30 USD")
	assert.deepEqual(linksForBuyer(links, null, toUsd, shops), links, "no country: the catalog's order")
	assert.ok(sameCustoms("DE", "BG") && !sameCustoms("GB", "DE") && !sameCustoms("RS", "DE"))
})

test("a shop's delivery to the buyer, in one line: from where, the cost to their zone, free-over, customs, or that it doesn't ship", () => {
	assert.equal(shipFact("https://eu.example/p", "DE", shops).text, "from BG; 6.00 EUR delivery; free over 100.00 EUR")
	assert.equal(shipFact("https://uk.example/p", "DE", shops).text, "from GB; 12.00 GBP delivery; crosses customs into DE: import VAT or duty may be due")
	assert.equal(shipFact("https://eu.example/p", "RS", shops).text, "doesn't ship to RS")
	assert.equal(shipFact("https://us.example/p", "RS", shops).text, "from US; from 30.00 USD delivery; crosses customs into RS: import VAT or duty may be due")
	assert.equal(shipFact("https://unknown.example/p", "RS", shops).ships, null)
})

test("the country changes the shop, never the part; parts.md shows delivery per shop, and a shop that doesn't ship", async () => {
	const line: RobotPartLine = { item: "idler", mpn: "IDLER-20T", qty: 2, packs: 2, buy: [{ supplier: "EUShop", url: "https://eu.example/p" }] }
	const both: RobotPartLine = { item: "fan", mpn: "FAN-4010", qty: 1, packs: 1, buy: links }
	// The shop facts come from catalog/shops.json in a real run; here the fixtures stand in through shipFact's default.
	const de = await checkRobotParts([line, both], { live: false, buyer: { country: "DE", from: "setting" } })
	const gb = await checkRobotParts([line, both], { live: false, buyer: { country: "GB", from: "setting" } })
	assert.deepEqual(de.lines.map((l) => l.mpn), gb.lines.map((l) => l.mpn), "the same parts for every buyer")
	const md = deliveryMd({ ...de, buyer: { country: "RS", from: "file" }, shipping: [{ ...shipFact("https://eu.example/p", "RS", shops), lines: 1 }, { ...shipFact("https://uk.example/p", "RS", shops), lines: 1 }] }).join("\n")
	assert.match(md, /### Delivery to RS \(from ~\/\.bringup\/buyer\.json\)/)
	assert.match(md, /\| UKShop \| 1 \| GB \| 20\.00 GBP \| yes: import VAT or duty may be due \|/)
	assert.match(md, /\| EUShop \| 1 \| BG \| \*\*doesn't ship here\*\* \|/)
	assert.match(md, /EUShop doesn't ship to RS, and the catalog has no other shop for its lines/)
	assert.match(deliveryMd({ ...de, buyer: { country: null, from: "unknown" } }).join("\n"), /set your country \(BRINGUP_COUNTRY=DE/)
})

test("the catalog's shops (read from their pages, 30 Nov 2026): DigiKey held (no rate stored), goBILDA from the US, a German buyer's stepper from the EU warehouse, a page that doesn't say counts as unknown", async () => {
	const { loadShops } = await import("../src/tools/buyer.ts")
	const real = loadShops()
	assert.ok(real.length >= 20)
	// DigiKey is held (its terms forbid automated use): its rate is no longer stored (lead-2, 7 Dec 2026), only why.
	assert.equal(shipFact("https://www.digikey.at/en/products/x", "DE", real).text, "from US; cost not stored: the shop's terms forbid automated use (lead-2, 7 Dec 2026); crosses customs into DE: import VAT or duty may be due (UPS delivers duty paid everywhere; FedEx and DHL depend on the country)")
	// goBILDA (read 7 Dec 2026): from the US, no international rate on its page, the buyer pays customs (lead-6's price check).
	assert.equal(shipFact("https://www.gobilda.com/x", "DE", real).text, "from US; delivery not included, cost at checkout (the page states no international rate); crosses customs into DE: import VAT or duty may be due (the buyer pays all customs, duty and import charges on delivery); the shop's page doesn't say whether it ships to DE")
	assert.equal(shipFact("https://www.omc-stepperonline.com/x", "DE", real).from, "DE")
	assert.equal(shipFact("https://www.omc-stepperonline.com/x", "DE", real).customs, false)
	assert.equal(shipFact("https://www.thepihut.com/x", "RS", real).ships, null, "the page lists GB, EU, US, CA and 'rest of world at checkout': unknown, not 'doesn't ship'")
	assert.equal(shipFact("https://catalog.khkgears.us/x", "RS", real).ships, false, "KHK serves the US, Canada and Mexico only")
})
