// Live price, availability and lead time for a bought part from the shop's own product page: the schema.org Offer
// (JSON-LD) that shops publish for search engines. One reader for every shop that publishes one, so a robot's parts
// list doesn't depend on one supplier's API or key. A shop that refuses automated requests, or publishes no Offer, is
// reported as unchecked: Bringup never fills in a price or a lead time a shop didn't state.
import { fetchRefused } from "./shop-terms.ts"
import { hostRefused, noteRefused, refusalOf } from "./refused-hosts.ts"
import { gatedFetch, readRefused } from "./gated-fetch.ts"
import { pace, robotsFor, robotsVerdict, USER_AGENT } from "./robots.ts"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export type Availability = "in stock" | "out of stock" | "backorder" | "pre-order" | "discontinued" | "unknown"

export interface Offer {
	// The price of one unit at the smallest quantity the page sells (the first tier's), never a range's low end: an
	// AggregateOffer's lowPrice is its biggest quantity break (Ooznest's T-nut: 0.07 GBP at 500+ against 0.22 for 1-9,
	// BRI-141), or the cheapest of several variants. null when the page states no single price.
	price: number | null
	currency: string | null
	// Quantity breaks as the page states them (schema.org eligibleQuantity), lowest quantity first: the price for a count
	// is its tier's (offerUnitPrice).
	tiers?: { min: number; max: number | null; price: number }[]
	// The price is per this much length (UnitPriceSpecification referenceQuantity: Ooznest's cut-to-size extrusion is
	// priced per 0.10 m), not per piece: a line prices it by its cut length.
	perLengthMm?: number
	// Different prices for different variants (sizes, colours) with no way to tell ours: no price is taken from it.
	range?: { low: number; high: number }
	availability: Availability
	// Days until it ships, only when the shop states it (deliveryLeadTime, or shippingDetails' handling time).
	leadDays: number | null
	// The variant the page's offer is for, when it names one (JSON-LD sku): a page that sells several variants under one
	// URL prices only its first (RobotDigg), so a link to another variant must not take that price (BRI-147).
	sku?: string
	// Every variant's own price as the page states it (RobotDigg's spec table: SKU and price in cents), in the offer's
	// currency: a link names its variant (BuyLink.variant) and takes that one's price.
	variants?: { sku: string; price: number }[]
}

export interface OfferCheck {
	url: string
	status: "live" | "refused" | "no offer data" | "offline"
	offer: Offer | null
	checkedAt: string
	note: string
}

const TIMEOUT_MS = 8000

// Shops measured not to answer the check (scripts/check-shop-links.ts, 26 Nov 2026), by host: the live check never
// asks them (one request per part, to a shop that answers), and every bought part in the catalog needs a link
// elsewhere (test/catalog-shops.test.ts). A shop that refuses stays refused: no user-agent tricks, another shop instead.
export const UNREADABLE_SHOPS: Record<string, string> = {
	"pololu.com": "refuses automated reads (HTTP 403)",
	// lead-6's terms read, 7 Dec 2026: sales terms only (silent), but 403 to plain automated readers; its prices are read by
	// hand in a browser and dated in the catalog, never fetched.
	"accu.co.uk": "refuses automated reads (HTTP 403); its prices are read by hand and dated",
	"gobilda.com": "refuses automated reads (HTTP 403)",
	// Measured 26 Nov 2026 with checkOffer: both refused the automated check.
	"digikey.co.uk": "refuses automated reads (measured 26 Nov 2026)",
	"servocity.com": "refuses automated reads (measured 26 Nov 2026)",
	"botland.store": "refuses automated reads (HTTP 403)",
	"gensace.de": "refuses automated reads (HTTP 403)",
	"ifuturetech.org": "refuses automated reads (HTTP 403)",
	"mouser.com": "refuses automated reads (HTTP 403)",
	"core-electronics.com.au": "refuses automated reads (HTTP 403)",
	"robotshop.com": "refuses automated reads (HTTP 403)",
	"au.rs-online.com": "refuses automated reads (HTTP 403)",
	"eckstein-shop.de": "refuses automated reads (HTTP 403)",
	"exp-tech.de": "refuses automated reads (HTTP 429)",
	"kamami.pl": "refuses automated reads (a bot check, HTTP 403; measured 8 Dec 2026)",
	// Read live on 26 Nov 2026; its robots.txt answers HTTP 403 since (measured 8 Dec 2026): what the catalog cites from it was read before.
	"fastenersuperstore.com": "refuses automated reads (robots.txt HTTP 403; measured 8 Dec 2026)",
	// lead-2, 8 Dec 2026: held as unreadable, not forbidden: their robots.txt never answered (15 s), so not read, and
	// unclear counts as no. The terms snippets are search results, not reads.
	"arrow.com": "no automated reads: robots.txt timed out (measured 8 Dec 2026); a search snippet of its terms says users 'may not use any robot, spider, other automatic device' to monitor or copy the site without permission",
	"farnell.com": "no automated reads: robots.txt timed out (measured 8 Dec 2026); a search snippet of its terms of access allows use 'for personal use or internal business use' only",
	// lead-2, 8 Dec 2026: "Treat today's bot-check answer as no; retry ONE robots.txt check tomorrow. If it's still a page,
	// datasheet.lcsc.com goes into UNREADABLE_SHOPS (dated)". Checked once on 9 Dec 2026: its robots.txt still answers a web
	// page (a script sending the reader to www.lcsc.com), not a robots file. LCSC's datasheet copies: what the catalog
	// cites from them was read before; no hand reads by the sessions.
	"datasheet.lcsc.com": "no automated reads: robots.txt answers a web page, not a robots file (a bot check; measured 8 and 9 Dec 2026)",
	"catalog.khkgears.us": "publishes no price or stock",
	"mcmaster.com": "publishes no price or stock",
	"artekit.eu": "publishes no price or stock",
	"abra-electronics.com": "publishes no price or stock",
	"robotgear.com.au": "publishes no price or stock",
	"smbbearings.com": "the catalog's link is a datasheet PDF, not a shop page",
}
export const shopHost = (url: string): string => {
	try {
		return new URL(url).hostname.replace(/^www\./, "")
	} catch {
		return url
	}
}
export const readableShop = (url: string): boolean => !(shopHost(url) in UNREADABLE_SHOPS)

// A page's answer is kept this long (offline ones aren't kept): the parts list is rewritten on every parts or
// mechanics change, and a shop shouldn't see a request for each. Keyed by fetch, so an injected fetch never sees
// another one's answers.
const CACHE_MS = 30 * 60_000
const cache = new WeakMap<typeof fetch, Map<string, OfferCheck>>()

function availabilityOf(v: unknown): Availability {
	const s = String(v ?? "").replace(/^https?:\/\/schema\.org\//i, "").toLowerCase()
	if (s === "instock" || s === "limitedavailability" || s === "instoreonly" || s === "onlineonly") return "in stock"
	if (s === "outofstock" || s === "soldout") return "out of stock"
	if (s === "backorder") return "backorder"
	if (s === "preorder" || s === "presale") return "pre-order"
	if (s === "discontinued") return "discontinued"
	return "unknown"
}

// UN/CEFACT unit codes schema.org uses for durations: DAY, WEE (week), HUR (hour); "d" is common in the wild.
function toDays(value: unknown, unit: unknown): number | null {
	const n = Number(value)
	if (!Number.isFinite(n)) return null
	const u = String(unit ?? "DAY").toUpperCase()
	if (u === "DAY" || u === "D") return n
	if (u === "WEE" || u === "WK") return n * 7
	if (u === "HUR" || u === "H") return Math.ceil(n / 24)
	return null
}

function leadDaysOf(o: Record<string, any>): number | null {
	const lead = o.deliveryLeadTime
	if (lead && typeof lead === "object") return toDays(lead.maxValue ?? lead.value, lead.unitCode)
	const ship = Array.isArray(o.shippingDetails) ? o.shippingDetails[0] : o.shippingDetails
	const h = ship?.deliveryTime?.handlingTime
	if (h && typeof h === "object") return toDays(h.maxValue ?? h.value ?? h.minValue, h.unitCode)
	return null
}

const num = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null)
// A UnitPriceSpecification's reference length in mm (MTR, CMT, MMT), or null for a per-piece price.
function perLengthOf(spec: unknown): number | null {
	const specs = Array.isArray(spec) ? spec : spec ? [spec] : []
	for (const sp of specs as Record<string, any>[]) {
		const q = sp?.referenceQuantity
		const v = num(q?.value), unit = String(q?.unitCode ?? "").toUpperCase()
		const mm = unit === "MTR" ? 1000 : unit === "CMT" ? 10 : unit === "MMT" ? 1 : null
		if (v !== null && v > 0 && mm !== null) return v * mm
	}
	return null
}

function offerOf(o: Record<string, any>): Offer | null {
	const currency = o.priceCurrency ?? o.priceSpecification?.priceCurrency ?? null
	const base = { currency, availability: availabilityOf(o.availability), leadDays: leadDaysOf(o) }
	if (o["@type"] === "AggregateOffer" || (Array.isArray(o["@type"]) && o["@type"].includes("AggregateOffer"))) {
		// Its own offers, when it lists them: quantity breaks (each with eligibleQuantity) give the tiers.
		const kids = (Array.isArray(o.offers) ? o.offers : o.offers ? [o.offers] : []) as Record<string, any>[]
		const tiers = kids
			.map((k) => ({ min: num(k.eligibleQuantity?.minValue) ?? (k.eligibleQuantity ? 1 : null), max: num(k.eligibleQuantity?.maxValue), price: num(k.price ?? k.priceSpecification?.price), per: perLengthOf(k.priceSpecification) }))
			.filter((t): t is { min: number; max: number | null; price: number; per: number | null } => t.min !== null && t.price !== null)
			.sort((a, b) => a.min - b.min)
		if (tiers.length && tiers.length === kids.length) {
			const pers = new Set(tiers.map((t) => t.per))
			if (pers.size > 1) return { ...base, price: null, range: { low: Math.min(...tiers.map((t) => t.price)), high: Math.max(...tiers.map((t) => t.price)) } }
			const per = tiers[0].per
			return { ...base, price: tiers[0].price, tiers: tiers.map(({ min, max, price }) => ({ min, max, price })), ...(per !== null ? { perLengthMm: per } : {}) }
		}
		// No tiers: one price only when low and high agree (a single price); a range of variants is no price for ours.
		const low = num(o.lowPrice), high = num(o.highPrice), price = num(o.price)
		if (low !== null && high !== null && low !== high) return { ...base, price: null, range: { low, high } }
		const one = low ?? high ?? price
		const per = perLengthOf(o.priceSpecification)
		return { ...base, price: one, ...(per !== null ? { perLengthMm: per } : {}) }
	}
	const price = num(o.price ?? o.priceSpecification?.price)
	const per = perLengthOf(o.priceSpecification)
	return { ...base, price, ...(per !== null ? { perLengthMm: per } : {}) }
}

// The unit price for a count: its quantity break's when the page states breaks, else the one price.
export function offerUnitPrice(o: Offer, count: number): number | null {
	if (o.price === null) return null
	if (!o.tiers?.length) return o.price
	const t = o.tiers.find((x) => count >= x.min && (x.max === null || count <= x.max)) ?? (count < o.tiers[0].min ? o.tiers[0] : o.tiers.at(-1)!)
	return t.price
}

// A page with no JSON-LD Offer may still state its price in Open Graph product tags (product:price:amount and
// :currency, as Shopify shops do: The Pi Hut, 26 Nov 2026) and sometimes its stock (product:availability or
// og:availability). Only what the tags state: no availability tag leaves the stock unknown.
function metaOffer(html: string): Offer | null {
	const meta = (name: string): string | null => {
		for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
			const tag = m[0]
			const key = /\b(?:property|name)=["']([^"']+)["']/i.exec(tag)?.[1]
			if (key?.toLowerCase() !== name) continue
			const v = /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1]
			if (v !== undefined) return v
		}
		return null
	}
	const raw = meta("product:price:amount") ?? meta("og:price:amount")
	const price = raw === null || raw.trim() === "" ? NaN : Number(raw.replace(/,/g, ""))
	if (!Number.isFinite(price)) return null
	const avail = meta("product:availability") ?? meta("og:availability")
	const a = avail === null ? "unknown" : availabilityOf(avail.replace(/[\s_-]/g, ""))
	return { price, currency: meta("product:price:currency") ?? meta("og:price:currency"), availability: a, leadDays: null }
}

// Every Offer in the page's JSON-LD (inside a Product, a @graph or a list). One priced offer, or several at the same
// price: that one, in stock first. Several at different prices are variants (or sellers) we can't tell apart: no price,
// the range kept (BRI-141: the cheapest variant was taken for ours). null when the page has none.
export function readOffer(html: string): Offer | null {
	const offers: Offer[] = []
	const skus: string[] = []
	const visit = (node: unknown): void => {
		if (Array.isArray(node)) return node.forEach(visit)
		if (!node || typeof node !== "object") return
		const n = node as Record<string, any>
		const type = Array.isArray(n["@type"]) ? n["@type"] : [n["@type"]]
		if (type.includes("Offer") || type.includes("AggregateOffer")) {
			const o = offerOf(n)
			if (o) offers.push(o)
			if (typeof n.sku === "string") skus.push(n.sku)
			return
		}
		if (type.includes("Product") && typeof n.sku === "string" && n.offers) skus.push(n.sku)
		if (n.offers) visit(n.offers)
		if (n["@graph"]) visit(n["@graph"])
	}
	for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
		try {
			visit(JSON.parse(m[1]))
		} catch {
			// A broken block: skip it; the page's other blocks may still hold the Offer.
		}
	}
	if (!offers.length) return metaOffer(html)
	const priced = offers.filter((o) => o.price !== null)
	if (!priced.length) return offers.find((o) => o.range) ?? offers[0]
	const prices = new Set(priced.map((o) => o.price))
	const best = priced.sort((a, b) => Number(b.availability === "in stock") - Number(a.availability === "in stock"))[0]
	if (prices.size > 1) return { ...best, price: null, tiers: undefined, range: { low: Math.min(...priced.map((o) => o.price!)), high: Math.max(...priced.map((o) => o.price!)) } }
	const variants = variantTable(html)
	return { ...best, ...(new Set(skus).size === 1 ? { sku: skus[0] } : {}), ...(variants.length ? { variants } : {}) }
}

// RobotDigg's spec table (in the page's script, one object per variant): {"fdNumber":"2020AP-600","fdPrice":"200",...},
// the price in US cents (its JSON-LD offer, the first variant's, says 320.00 for fdPrice 32000). Each SKU once.
function variantTable(html: string): { sku: string; price: number }[] {
	const out = new Map<string, number>()
	for (const m of html.matchAll(/\{"id":"\d+","fdProductId":"\d+"[^{}]*\}/g)) {
		try {
			const v = JSON.parse(m[0]) as { fdNumber?: string; fdPrice?: string }
			const cents = Number(v.fdPrice)
			if (v.fdNumber && Number.isFinite(cents) && !out.has(v.fdNumber)) out.set(v.fdNumber, cents / 100)
		} catch {
			// A broken object: skip it.
		}
	}
	return [...out].map(([sku, price]) => ({ sku, price }))
}

// One product page, fetched once, as our own bot (robots.ts USER_AGENT, no browser disguise); a shop that refuses it is
// reported as refused, "not checked".
// Gently (tools/robots.ts), always unless a test says gentle: false by name (lead-6 G2): the shop's robots.txt first
// (an answer that isn't a robots file means no automated reads), then at a human pace per shop.
// A page read once is kept on disk for a day (DISK_DAY_MS), so repeated runs read each part's page at most once a day:
// on the real network by default (cacheDir: null turns it off), in a test only with its own cacheDir.
export async function checkOffer(url: string, opts: { fetch?: typeof fetch; now?: () => Date; timeoutMs?: number; gentle?: boolean; sleep?: (ms: number) => Promise<void>; clock?: () => number; cacheDir?: string | null } = {}): Promise<OfferCheck> {
	const f = opts.fetch ?? fetch
	const at = (opts.now ?? (() => new Date()))()
	// A shop whose terms forbid automated use, or allow only a link, is never requested, whoever asks (tools/shop-terms.ts
	// fetchRefused).
	// The offer path is allow-listed too (lead-2, 8 Dec 2026): a shop's terms are read before its prices are.
	const forbid = readRefused(url)
	if (forbid) return { url, status: "refused", offer: null, checkedAt: at.toISOString(), note: `not checked: ${shopHost(url)}: ${forbid}` }
	if (!cache.has(f)) cache.set(f, new Map())
	const kept = cache.get(f)!.get(url)
	if (kept && at.getTime() - Date.parse(kept.checkedAt) < CACHE_MS) return kept
	const dir = opts.cacheDir === undefined ? (opts.fetch ? null : defaultCacheDir()) : opts.cacheDir
	const onDisk = dir ? diskGet(dir, url, at.getTime()) : null
	if (onDisk) return onDisk
	// One read per page however many lines or runs ask at once (RobotDigg's six extrusion lengths share a URL): a
	// check already on its way is awaited, not repeated (lead-6's BRI-147 audit).
	if (!inFlight.has(f)) inFlight.set(f, new Map())
	const going = inFlight.get(f)!.get(url)
	if (going) return going
	const earlier = hostRefused(f, url, at.getTime())
	if (earlier) return { url, status: "refused", offer: null, checkedAt: at.toISOString(), note: `not checked: ${shopHost(url)} ${earlier}` }
	const p = readOnce(url, f, at, dir, opts)
	inFlight.get(f)!.set(url, p)
	try {
		return await p
	} finally {
		inFlight.get(f)!.delete(url)
	}
}
const inFlight = new WeakMap<typeof fetch, Map<string, Promise<OfferCheck>>>()

async function readOnce(url: string, f: typeof fetch, at: Date, dir: string | null, opts: { timeoutMs?: number; gentle?: boolean; sleep?: (ms: number) => Promise<void>; clock?: () => number }): Promise<OfferCheck> {
	if (opts.gentle ?? true) {
		const v = robotsVerdict(await robotsFor(url, f, at.getTime(), opts.timeoutMs ?? TIMEOUT_MS), url)
		if (!v.allowed) return { url, status: "refused", offer: null, checkedAt: at.toISOString(), note: `not checked: ${shopHost(url)}: ${v.why}` }
		await pace(url, f, v.delayMs, opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), opts.clock ?? Date.now)
	}
	const result = await fetchOffer(url, f, at.toISOString(), opts.timeoutMs ?? TIMEOUT_MS)
	if (result.status !== "offline") {
		cache.get(f)!.set(url, result)
		if (dir) diskPut(dir, url, result)
	}
	return result
}

// The dated page cache on disk: one file, url -> the check, kept for a day.
export const DISK_DAY_MS = 24 * 3600_000
const defaultCacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "bringup")
const diskFile = (dir: string) => join(dir, "offer-checks.json")
function diskRead(dir: string): Record<string, OfferCheck> {
	try {
		return existsSync(diskFile(dir)) ? (JSON.parse(readFileSync(diskFile(dir), "utf8")) as Record<string, OfferCheck>) : {}
	} catch {
		return {}
	}
}
function diskGet(dir: string, url: string, now: number): OfferCheck | null {
	const c = diskRead(dir)[url]
	return c && now - Date.parse(c.checkedAt) < DISK_DAY_MS ? c : null
}
function diskPut(dir: string, url: string, c: OfferCheck): void {
	try {
		const all = diskRead(dir)
		const now = Date.parse(c.checkedAt)
		for (const [k, v] of Object.entries(all)) if (now - Date.parse(v.checkedAt) >= DISK_DAY_MS) delete all[k]
		all[url] = c
		mkdirSync(dir, { recursive: true })
		writeFileSync(diskFile(dir), JSON.stringify(all))
	} catch {
		// A cache that can't be written only costs a re-read.
	}
}

async function fetchOffer(url: string, f: typeof fetch, checkedAt: string, timeoutMs: number): Promise<OfferCheck> {
	const host = (() => {
		try {
			return new URL(url).hostname.replace(/^www\./, "")
		} catch {
			return url
		}
	})()
	try {
		// Redirects followed by hand, each hop through the terms gate (tools/gated-fetch.ts, lead-6's R2).
		const g = await gatedFetch(f, url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, signal: AbortSignal.timeout(timeoutMs) }, { sameSite: true, allowListed: true })
		if ("refused" in g) return { url, status: "refused", offer: null, checkedAt, note: `not checked: ${host} redirects to ${g.url}: ${g.refused}` }
		const res = g.res
		const html = res.ok ? await res.text() : null
		// A refusal (401, 403, 429 or a bot check in the page's place) is remembered for the run (refused-hosts.ts).
		const why = refusalOf(res.status, html)
		if (why) {
			noteRefused(f, url, why, Date.parse(checkedAt))
			return { url, status: "refused", offer: null, checkedAt, note: `not checked: refused by the shop: ${host} refused the automated check (${why}); not asked again in this run` }
		}
		if (!res.ok) return { url, status: "refused", offer: null, checkedAt, note: `not checked: ${host} refused the automated check (HTTP ${res.status})` }
		const offer = readOffer(html!)
		if (!offer) return { url, status: "no offer data", offer: null, checkedAt, note: `not checked: ${host} publishes no price or stock data on the page` }
		return { url, status: "live", offer, checkedAt, note: `${host}, checked ${checkedAt.slice(0, 16).replace("T", " ")} UTC` }
	} catch (e) {
		return { url, status: "offline", offer: null, checkedAt, note: `not checked: ${host} unreachable (${e instanceof Error ? e.message : String(e)})` }
	}
}
