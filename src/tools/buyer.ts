// The buyer's country picks the shops (the user, 30 Nov 2026: "maybe we should make them input their country so we know
// what links/stores to look at as some don't ship to certain places or have very expensive shipping", then "Shipping
// cost should definitely be shown"). It picks among the shops that sell the part the checks already chose; it never
// changes the part (the user: "definitely don't to commision over function": the same holds for shipping).
//
// The country: BRINGUP_COUNTRY, else ~/.bringup/buyer.json {"country": "DE"}; never guessed (S55: a guess from the
// system's language was written into the design's synced files and shown to every reader of a public design, and on Studio
// it was the server's). With neither, no country: neutral delivery words. The parts list says where the country came from. Each shop's facts (catalog/shops.json): where it ships from and to, its stated delivery costs, each with
// the page it was read from.
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { bringupHome } from "./env.ts"
import type { BuyLink } from "./robot-parts.ts"

export interface Buyer { country: string | null; from: "setting" | "file" | "unknown" }

const CC = /^[A-Z]{2}$/
export function buyerCountry(home = bringupHome(), env = process.env): Buyer {
	const set = env.BRINGUP_COUNTRY?.trim().toUpperCase()
	if (set && CC.test(set)) return { country: set, from: "setting" }
	const file = join(home, "buyer.json")
	if (existsSync(file)) {
		try {
			const c = String((JSON.parse(readFileSync(file, "utf8")) as { country?: string }).country ?? "").trim().toUpperCase()
			if (CC.test(c)) return { country: c, from: "file" }
		} catch {
			// A broken file: no country.
		}
	}
	return { country: null, from: "unknown" }
}

// Customs areas: a parcel inside one crosses no customs border (the EU's 27, which share a customs union; the rest
// each their own here, an approximation: Monaco, the Channel Islands and the like are left out).
export const EU = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]
const area = (cc: string) => (EU.includes(cc) ? "EU" : cc === "UK" ? "GB" : cc)
export const sameCustoms = (a: string, b: string) => area(a) === area(b)

export interface ShopFacts {
	host: string
	name: string
	shipsFrom: { country: string; serves?: string | string[] }[]
	// maybeOthers: the page lists these countries but hints at more ("Rest of World at checkout", or a list we inferred):
	// a country off the list is unknown, never "doesn't ship".
	shipsTo: { worldwide?: boolean; only?: string[]; excludes?: string[]; maybeOthers?: boolean }
	costs: { to: string; amount?: number; currency?: string; from?: boolean; freeOver?: { amount: number; currency: string }; note?: string }[]
	dutiesNote?: string
	source?: Record<string, { url: string; where: string }>
	notes?: string
	checked?: string
}

const ROOT = resolve(import.meta.dirname, "../..")
let cached: ShopFacts[] | null = null
export function loadShops(root = ROOT): ShopFacts[] {
	if (root === ROOT && cached) return cached
	const file = join(root, "catalog", "shops.json")
	const list = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { shops: ShopFacts[] }).shops : []
	if (root === ROOT) cached = list
	return list
}

export const hostOf = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, "")
	} catch {
		return ""
	}
}
// A shop's facts by a link's host: DigiKey's country sites (digikey.at, .co.uk) are one shop, digikey.com.
export function shopFor(url: string, shops: ShopFacts[] = loadShops()): ShopFacts | undefined {
	const h = hostOf(url)
	const brand = h.split(".").slice(-2)[0]
	return shops.find((s) => s.host === h) ?? shops.find((s) => s.host.split(".").slice(-2)[0] === brand && ["digikey", "mouser", "rs-online"].includes(brand))
}

// A region name a shop's page uses, against a country code.
const inRegion = (cc: string, r: string) => {
	const R = r.toUpperCase()
	return R === cc || (R === "EU" && EU.includes(cc)) || (R === "EEA" && (EU.includes(cc) || ["IS", "LI", "NO"].includes(cc))) || (R === "UK" && cc === "GB") || R === "WORLDWIDE" || R === "INTERNATIONAL" || R === "REST OF WORLD" || R === "ROW"
}

export interface ShipFact {
	shop: string
	host: string
	ships: boolean | null // null: the shop's page doesn't say, or the catalog has no facts for it
	from: string | null // the country it ships from to this buyer
	customs: boolean | null // crosses a customs border: import VAT or duty may be due
	cost: { amount: number; currency: string; from?: boolean } | null // the stated cost to this buyer's zone
	freeOver: { amount: number; currency: string } | null
	text: string // one line for the parts list
	source?: { url: string; where: string }
}

export function shipFact(url: string, country: string | null, shops: ShopFacts[] = loadShops()): ShipFact {
	const s = shopFor(url, shops)
	const host = hostOf(url)
	if (!s) return { shop: host, host, ships: null, from: null, customs: null, cost: null, freeOver: null, text: "shipping not in the catalog yet: see the shop's page" }
	const from = s.shipsFrom.find((w) => country && w.serves && (Array.isArray(w.serves) ? w.serves : [w.serves]).some((r) => inRegion(country, r)))?.country ?? s.shipsFrom[0]?.country ?? null
	const ships = !country ? null : s.shipsTo.excludes?.some((r) => inRegion(country, r)) ? false : s.shipsTo.worldwide ? true : s.shipsTo.only ? (s.shipsTo.only.some((r) => inRegion(country, r)) ? true : s.shipsTo.maybeOthers ? null : false) : null
	const customs = country && from ? !sameCustoms(country, from) : null
	// The cost line for this buyer: their own country or region first, then a worldwide line.
	const exact = s.costs.find((c) => country && c.to.toUpperCase() === country) ?? s.costs.find((c) => country && c.to.toUpperCase() !== "WORLDWIDE" && inRegion(country, c.to)) ?? s.costs.find((c) => country && inRegion(country, c.to))
	const cost = exact?.amount !== undefined && exact.currency ? { amount: exact.amount, currency: exact.currency, ...(exact.from ? { from: true } : {}) } : null
	const freeOver = exact?.freeOver ?? null
	const money = (a: number, c: string) => `${a.toFixed(2)} ${c}`
	const text =
		ships === false
			? `doesn't ship to ${country}`
			: [
					from ? `from ${from}` : null,
					cost ? `${cost.from ? "from " : ""}${money(cost.amount, cost.currency)} delivery` : exact?.note ? exact.note : "delivery cost at checkout",
					freeOver ? `free over ${money(freeOver.amount, freeOver.currency)}` : null,
					customs ? `crosses customs into ${country}: import VAT or duty may be due${s.dutiesNote ? ` (${s.dutiesNote})` : ""}` : null,
					ships === null && country ? `the shop's page doesn't say whether it ships to ${country}` : null,
				]
					.filter(Boolean)
					.join("; ")
	const src = s.source?.costs ?? s.source?.shipsTo
	return { shop: s.name, host: s.host, ships, from, customs, cost, freeOver, text, ...(src ? { source: src } : {}) }
}

// A line's shop links for this buyer: shops that ship there first (unknown next, a shop that doesn't ship there last,
// kept so the list can say so), then inside the buyer's customs area, then the lower stated delivery cost (in USD at the
// estimated rates), then the catalog's order. The part is never changed here.
export function linksForBuyer(buy: BuyLink[], country: string | null, toUsd: (amount: number, currency: string) => number | null, shops: ShopFacts[] = loadShops()): BuyLink[] {
	if (!country || buy.length < 2) return buy
	const rank = (b: BuyLink) => {
		const f = shipFact(b.url, country, shops)
		const usd = f.cost ? toUsd(f.cost.amount, f.cost.currency) : null
		return [f.ships === true ? 0 : f.ships === null ? 1 : 2, f.customs === false ? 0 : f.customs === null ? 1 : 2, usd ?? Infinity]
	}
	return buy
		.map((b, i) => ({ b, i, r: rank(b) }))
		.sort((x, y) => x.r[0] - y.r[0] || x.r[1] - y.r[1] || x.r[2] - y.r[2] || x.i - y.i)
		.map((x) => x.b)
}
