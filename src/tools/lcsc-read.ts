// A part's latest read at LCSC, one answer for every surface (lead-2, 9 Dec 2026). Two files record reads of LCSC's
// product pages: catalog/lcsc-prices.json (the dated listing: price ladder, stock at the read, and notListed for a page
// that was gone) and catalog/parts.json's lcscCheck (a catalog part's last check: found or not). They were written on
// different days, so the cost card said the SHT40 was "not listed at LCSC at the read 2026-12-07" while the order
// README's blocker said "checked 2026-12-08". Now the newest dated read wins everywhere: the cost line's status and
// why (board-cost.ts), the order's blocker (fab.ts) and what is offered as a choice (parts-search.ts notOrderable). On
// the same day, a read that found the page gone wins over one that found it listed: an order is the costlier mistake.
// A live read (today, board-cost's live path) is newer than both and is used as it is.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { dayCache, defaultCacheDir } from "./gentle-get.ts"
import { modelMatches } from "./lcsc-model.ts"

export interface LcscRead { checked: string; found: boolean; stock: number | null; where: string }
type Prices = { checkedAt?: string; vat?: "inc" | "ex"; parts?: Record<string, { mpn?: string; minQty?: number; multiple?: number; ladder?: { from: number; usd: number }[]; checked?: string; stockAtRead?: number }>; notListed?: Record<string, { checked: string; note?: string }> }
type Check = { checked: string; found: boolean; stock?: number | null; where: string }

const ROOT = join(import.meta.dirname, "..", "..")
// Read once per process (as board-cost.ts boardPrices): an edit to the file takes effect when the hub restarts.
const cache = new Map<string, Prices>()
function pricesAt(root: string): Prices {
	let p = cache.get(root)
	if (!p) {
		try { p = JSON.parse(readFileSync(join(root, "catalog", "lcsc-prices.json"), "utf8")) as Prices } catch { p = {} }
		cache.set(root, p)
	}
	return p
}

// The reads the dated listing holds for one LCSC number: listed (with its stock at the read) or not listed.
export function listingReads(lcsc: string, prices: Prices): LcscRead[] {
	const out: LcscRead[] = []
	const l = prices.parts?.[lcsc]
	const day = l?.checked ?? prices.checkedAt
	if (l && day) out.push({ checked: day, found: true, stock: typeof l.stockAtRead === "number" ? l.stockAtRead : null, where: `LCSC product page ${lcsc}: listed` })
	const n = prices.notListed?.[lcsc]
	if (n) out.push({ checked: n.checked, found: false, stock: null, where: `LCSC product page ${lcsc}: not listed${n.note ? ` (${n.note})` : ""}` })
	return out
}

// The newest of some reads, by day (a timestamp counts as its day, so a same-day "found gone" still wins); the same day:
// not found first. A read with no date, or one that isn't YYYY-MM-DD, is left out: it can't be shown to be newer
// (lead-6's audit B).
const dayOf = (checked: unknown) => (typeof checked === "string" ? /^\d{4}-\d{2}-\d{2}/.exec(checked)?.[0] ?? null : null)
export function newestRead(reads: LcscRead[]): LcscRead | null {
	const dated = reads.filter((r) => dayOf(r.checked)).map((r) => ({ r, day: dayOf(r.checked)! }))
	return dated.sort((a, b) => (a.day === b.day ? Number(a.r.found) - Number(b.r.found) : a.day < b.day ? 1 : -1))[0]?.r ?? null
}

// A live read kept in the day cache (parts-search.ts lookupLcsc) that found the part's page gone: a read dated the day it
// was made (BRI-184; lead-3, 9 Dec 2026: "a live "not found" from the cache should count as a read dated today"). Only
// found: false counts here: a live listing is used by the cost line as it is, and a failed read is never kept.
type Gone = { found: false; readAt?: number }
const isGone = (v: unknown): v is Gone => !!v && typeof v === "object" && (v as { found?: unknown }).found === false && ((v as { readAt?: unknown }).readAt === undefined || (typeof (v as { readAt?: unknown }).readAt === "number" && Number.isFinite((v as { readAt: number }).readAt)))
export type LiveCache = { dir: string | null; now: number }
export function liveGoneRead(lcsc: string, cache: LiveCache = { dir: defaultCacheDir(), now: Date.now() }): LcscRead | null {
	const hit = dayCache<Gone>(cache.dir, "lcsc-lookups.json", isGone).entry(lcsc, cache.now)
	if (!hit) return null
	const at = new Date(hit.value.readAt ?? hit.at).toISOString()
	return { checked: at.slice(0, 10), found: false, stock: null, where: `LCSC product page ${lcsc}: Page Not Found (read live ${at.slice(0, 16).replace("T", " ")} UTC)` }
}

// A part's latest LCSC read: the dated listing's, the catalog entry's check (its lcscCheck, when the caller has it) and a
// live "not found" kept today (liveCache: null leaves the cache out; the default is the user's cache, now).
export function latestLcscRead(lcsc: string | null | undefined, catalogCheck?: Check | null, root: string = ROOT, liveCache?: LiveCache | null): LcscRead | null {
	const reads = lcsc ? listingReads(lcsc, pricesAt(root)) : []
	if (catalogCheck) reads.push({ checked: catalogCheck.checked, found: catalogCheck.found, stock: catalogCheck.stock ?? null, where: catalogCheck.where })
	const live = lcsc && liveCache !== null ? liveGoneRead(lcsc, liveCache) : null
	if (live) reads.push(live)
	return newestRead(reads)
}

// A bought line's LCSC link priced from the dated listing (lead-3's offline check and lead-2, 10 Dec 2026: the mill's and
// printer's plug-in fuse 0997020.WXN, C207028, came out "no price read yet" though the listing had it): the C-number from
// the link's URL, the listing's model checked against the line's (modelMatches, as the board's lines are), and the
// price at the count LCSC sells for the need (its minimum, in its steps; the ladder's step for that count, as
// board-cost's orderOf). Null when the URL names no C-number, the listing has no ladder, or its model is another part.
// vat: the file's stated tax basis for LCSC's prices, the one the board's LCSC lines carry (lead-2, 10 Dec 2026).
export function lcscListedPrice(url: string, mpn: string, qty: number, root = ROOT): { price: number; currency: "USD"; checked: string; tiers: { min: number; max: number | null; price: number }[]; count: number; vat?: "inc" | "ex" } | null {
	const lcsc = /\b(C\d{3,})\b/.exec(url)?.[1] ?? /_(C\d{3,})\.html/.exec(url)?.[1]
	const prices = pricesAt(root)
	const l = lcsc ? prices.parts?.[lcsc] : undefined
	const day = l?.checked ?? prices.checkedAt
	if (!l?.ladder?.length || !day || !modelMatches(mpn, l.mpn)) return null
	const ladder = [...l.ladder].sort((a, b) => a.from - b.from)
	const [min, step] = [l.minQty ?? 1, l.multiple ?? 1]
	const count = Math.max(min, Math.ceil(qty / step) * step)
	const at = ladder.filter((x) => x.from <= count).at(-1)
	if (!at) return null
	return { price: at.usd, currency: "USD", checked: day, tiers: ladder.map((x, i) => ({ min: x.from, max: i + 1 < ladder.length ? ladder[i + 1].from - 1 : null, price: x.usd })), count, ...(prices.vat ? { vat: prices.vat } : {}) }
}
