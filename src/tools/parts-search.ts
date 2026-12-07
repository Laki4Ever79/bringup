import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Part } from "../contract/types.ts"
import { readLearned, toCatalogPart } from "../learn/catalog.ts"
import { bannedMatch, type Library } from "../parts-library/library.ts"
import { termsForbid } from "./shop-terms.ts"

// Exact LCSC lookup: /api/search?q=C<number> returns that one part, including zero and unknown stock.
// Free-text search there ranks loosely, so the agents only ever look up parts that are already in the catalog.
export const JLCSEARCH = "https://jlcsearch.tscircuit.com"
const TIMEOUT_MS = 5000
const ROOT = resolve(import.meta.dirname, "../..")

interface Live {
	stock: number | null
	priceUsd: number | null
	inStock: boolean | null
	// JLCPCB's part class: a basic or preferred part loads with no feeder fee; any other is "extended".
	basic?: boolean
	preferred?: boolean
	// LCSC's own listing, read from its product page: what it sells the part in and at.
	listing?: LcscListing
}
// A part as LCSC's product page lists it (catalog/lcsc-prices.json, or read live): the least it sells (minQty), the step it
// sells in above that (multiple), and its US dollar price ladder (each step from that count up).
export interface LcscListing { mpn?: string; minQty: number; multiple: number; ladder: { from: number; usd: number }[]; stockAtRead?: number | null }

// iqUa: an LDO's typical quiescent current in µA. sleepUa: an MCU's typical deep-sleep current in µA, the lowest
// sleep current a design can claim. power.ts uses both for battery life. flashMb and notes: facts the reviewer is
// shown about a part, e.g. that an MCU module's flash can hold the reading history.
// teamPreferred, teamAlternates and teamBanned come from a team's part library (src/parts-library): the team prefers the
// part, the MPNs it names as its swaps, and why the team bans it (only with loadCatalog's banned: "keep"). They are never
// "preferred": Live.preferred is JLCPCB's class, set only by a live lookup.
export type CatalogPart = Omit<Part, "ref"> & { ref?: string; iqUa?: number; sleepUa?: number; flashMb?: number; notes?: string; teamPreferred?: true; teamAlternates?: string[]; teamBanned?: string } & Live

const UNKNOWN: Live = { stock: null, priceUsd: null, inStock: null }

// Successful lookups only, so a part that failed once is tried again on the next search. Keyed by fetch so an
// injected fetch never sees another one's answers.
const cache = new WeakMap<typeof fetch, Map<string, Live>>()

// A part's catalog entry: the one with its mpn and its role, else the first with its mpn. One mpn can sit in the catalog
// under two roles with different pins (the JST PH 2-pin as a motor plug, pins 1 and 2, and as the battery plug, VBAT and
// GND, since e22dd9c): by mpn alone the rover's motor plugs were checked against the battery's pins, and the mock rover
// stopped settling (17 Nov 2026).
export function catalogEntry<T extends { mpn: string; role?: string }>(catalog: T[], part: { mpn: string; role?: string }): T | undefined {
	const same = catalog.filter((c) => c.mpn.toUpperCase() === part.mpn.toUpperCase())
	return same.find((c) => c.role === part.role) ?? same[0]
}

// With a team library (src/parts-library): its banned parts are dropped, and its preferred parts come first, ahead of the
// hand catalog's, so each role's first choice is the team's. A preferred entry on an MPN the hand catalog also holds keeps
// the hand entry's fields (pins, ratings) and gains teamPreferred (and teamAlternates). Without a library the output is
// what it always was. banned: "keep" keeps a banned part, marked teamBanned with the library's why: the contract still
// takes it and grounding still knows it, so the library check (contract/library-check.ts) can name it and block, rather
// than the contract refusing it as "not in the catalog". Whatever offers parts to choose from drops them (the default).
export function loadCatalog(root: string, library?: Library | null, opts: { banned?: "drop" | "keep" } = {}): CatalogPart[] {
	const entries = JSON.parse(readFileSync(join(root, "catalog/parts.json"), "utf8")) as CatalogPart[]
	// Then the parts Bringup learned by itself (catalog/learned/); a hand entry wins on the same MPN.
	const hand = new Set(entries.map((e) => e.mpn))
	const learned = readLearned(root).filter((p) => !hand.has(p.mpn)).map(toCatalogPart)
	const base = [...entries, ...learned].map((e) => ({ ...e, ...UNKNOWN }))
	if (!library) return base
	const banOf = (mpn: string) => library.banned.find((b) => bannedMatch(b, mpn))
	const keep = opts.banned === "keep"
	const mark = (p: CatalogPart): CatalogPart => {
		const b = banOf(p.mpn)
		return b ? { ...p, teamBanned: b.why } : p
	}
	const kept = keep ? base.map(mark) : base.filter((p) => !banOf(p.mpn))
	const lib = keep ? library.preferred : library.preferred.filter((p) => !banOf(p.mpn))
	const merged = new Set<CatalogPart>()
	const firsts = lib.map((l): CatalogPart => {
		const team = { teamPreferred: true as const, ...(l.alternates?.length ? { teamAlternates: [...l.alternates] } : {}) }
		const mine = (p: CatalogPart) => !merged.has(p) && p.mpn.toUpperCase() === l.mpn.toUpperCase()
		const same = kept.find((p) => mine(p) && p.role === l.role) ?? kept.find(mine)
		if (same) {
			merged.add(same)
			return { ...same, ...team }
		}
		return mark({ role: l.role, mpn: l.mpn, lcsc: l.lcsc ?? null, footprint: l.footprint, pins: l.pins, ...(l.note ? { notes: l.note } : {}), ...UNKNOWN, ...team })
	})
	return [...firsts, ...kept.filter((p) => !merged.has(p))]
}

// A part's stock from its LCSC product page: the page embeds every listed product's stockNumber; the part's own sits
// in its object, after its "productCode" and before the next product's. null when the page holds no number for it.
export function stockFromLcscPage(html: string, lcsc: string): number | null {
	const own = lcscOwn(html, lcsc)
	const m = own && /"stockNumber":(\d+)/.exec(own)
	return m ? Number(m[1]) : null
}
// The part's own object: from its productCode to the next product's.
function lcscOwn(html: string, lcsc: string): string | null {
	const at = html.indexOf(`"productCode":"${lcsc}"`)
	if (at < 0) return null
	const next = html.indexOf(`"productCode":"`, at + 1)
	return html.slice(at, next < 0 ? at + 4000 : next)
}
// The part's listing from its LCSC product page: minBuyNumber, split (the step) and productPriceList (ladder, usdPrice).
// null when the page doesn't hold all three for it.
export function listingFromLcscPage(html: string, lcsc: string): LcscListing | null {
	const own = lcscOwn(html, lcsc)
	if (!own) return null
	const min = /"minBuyNumber":(\d+)/.exec(own)
	const split = /"split":(\d+)/.exec(own)
	const list = /"productPriceList":(\[[^\]]*\])/.exec(own)
	if (!min || !split || !list) return null
	try {
		const ladder = (JSON.parse(list[1]) as { ladder: number; usdPrice: number }[]).map((p) => ({ from: p.ladder, usd: p.usdPrice }))
		if (!ladder.length || ladder.some((p) => !(p.from > 0) || !(p.usd > 0))) return null
		const model = /"productModel":"([^"]*)"/.exec(own)
		return { ...(model ? { mpn: model[1] } : {}), minQty: Number(min[1]), multiple: Math.max(1, Number(split[1])), ladder }
	} catch {
		return null
	}
}
// Gently: LCSC's pages one at a time, a second apart (a run's part search asks for many at once); an injected fetch isn't spaced.
const LCSC_GAP_MS = 1000
let lcscTurn: Promise<void> = Promise.resolve()
const lcscSlot = (): Promise<void> => {
	const mine = lcscTurn.then(() => new Promise<void>((r) => setTimeout(r, LCSC_GAP_MS)))
	const go = lcscTurn
	lcscTurn = mine
	return go
}
async function lcscPage(lcsc: string, f: typeof fetch, timeoutMs: number): Promise<{ stock: number | null; listing: LcscListing | null }> {
	try {
		if (f === globalThis.fetch) await lcscSlot()
		const res = await f(`https://www.lcsc.com/product-detail/${encodeURIComponent(lcsc)}.html`, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "Mozilla/5.0" } })
		if (!res.ok) return { stock: null, listing: null }
		const html = await res.text()
		return { stock: stockFromLcscPage(html, lcsc), listing: listingFromLcscPage(html, lcsc) }
	} catch {
		return { stock: null, listing: null }
	}
}

// One LCSC part's live stock and unit price, for a part the catalog may not list (a passive). jlcsearch's terms forbid
// automated use (tools/shop-terms.ts; the user's BRI-147 G3 decision, 7 Dec 2026), so while they do the part's own LCSC
// page is read instead (LCSC's terms say nothing against it; one page a part, kept for the run).
export const lookupLcsc = (lcsc: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}) => lookup(lcsc, opts.fetch ?? fetch, opts.timeoutMs ?? TIMEOUT_MS)
async function lookup(lcsc: string, f: typeof fetch, timeoutMs: number): Promise<Live> {
	const known = cache.get(f)?.get(lcsc)
	if (known) return known
	if (termsForbid(JLCSEARCH)) {
		const page = await lcscPage(lcsc, f, timeoutMs)
		const live: Live = { stock: page.stock, priceUsd: page.listing?.ladder[0].usd ?? null, inStock: page.stock === null ? null : page.stock > 0, ...(page.listing ? { listing: page.listing } : {}) }
		if (page.stock === null && !page.listing) return UNKNOWN
		if (!cache.has(f)) cache.set(f, new Map())
		cache.get(f)!.set(lcsc, live)
		return live
	}
	try {
		const url = `${JLCSEARCH}/api/search?q=${encodeURIComponent(lcsc)}&limit=1`
		const res = await f(url, { signal: AbortSignal.timeout(timeoutMs) })
		if (!res.ok) return UNKNOWN
		const body = (await res.json()) as { components?: { lcsc: number; stock: number | null; price: number | null; is_basic?: boolean; is_preferred?: boolean }[] }
		const hit = body.components?.find((c) => `C${c.lcsc}` === lcsc)
		if (!hit) return UNKNOWN
		// jlcsearch stopped carrying stock (17 Nov 2026: null for every part, stock_checked_at 3 Nov), so its "unknown" is
		// read from LCSC's own product page instead (the stockNumber beside the part's productCode).
		const stock = typeof hit.stock === "number" ? hit.stock : (await lcscPage(lcsc, f, timeoutMs)).stock
		const live: Live = { stock, priceUsd: typeof hit.price === "number" ? hit.price : null, inStock: stock === null ? null : stock > 0, ...(typeof hit.is_basic === "boolean" ? { basic: hit.is_basic, preferred: hit.is_preferred === true } : {}) }
		if (!cache.has(f)) cache.set(f, new Map())
		cache.get(f)!.set(lcsc, live)
		return live
	} catch {
		return UNKNOWN
	}
}

// Catalog parts for a role, with live stock and unit price (lookup: LCSC's page while jlcsearch is held). Never throws on the network:
// an offline run gets the catalog with nulls.
// With the run's team library: its banned parts are never offered, and its preferred parts come first for their role.
export async function searchParts(role: string, opts: { fetch?: typeof fetch; root?: string; timeoutMs?: number; library?: Library | null } = {}): Promise<CatalogPart[]> {
	const f = opts.fetch ?? fetch
	const parts = loadCatalog(opts.root ?? ROOT, opts.library).filter((p) => p.role === role)
	// JLCPCB basic and preferred parts first: they load with no feeder fee ($3.07 a unique extended part), the biggest
	// avoidable line in a small order (run 9's package: 8 extended parts, $24.56 of a $51.45 order). Stable otherwise.
	const found = await Promise.all(parts.map(async (p) => (p.lcsc ? { ...p, ...(await lookup(p.lcsc, f, opts.timeoutMs ?? TIMEOUT_MS)) } : p)))
	// Only among drop-ins (the same footprint and pins): a preferred STM32 doesn't go ahead of the ESP32-C3 module, a
	// different chip family; the catalog's order between them stands.
	const free = (p: (typeof found)[number]) => ("basic" in p && (p.basic || p.preferred) ? 0 : 1)
	const group = (p: (typeof found)[number]) => `${p.footprint}|${[...p.pins].sort().join(",")}`
	const firstOf = new Map<string, number>()
	found.forEach((p, i) => { if (!firstOf.has(group(p))) firstOf.set(group(p), i) })
	// The team's preferred parts lead whatever JLCPCB's class says: the library is the team's decision.
	const team = (p: (typeof found)[number]) => (p.teamPreferred ? 0 : 1)
	return found.map((p, i) => ({ p, i })).sort((a, b) => team(a.p) - team(b.p) || firstOf.get(group(a.p))! - firstOf.get(group(b.p))! || free(a.p) - free(b.p) || a.i - b.i).map((x) => x.p)
}
