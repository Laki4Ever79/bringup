// The circuit board's own cost lines for the design's cost field (BRI-141, lead-2 4 Dec: the cost field is the design's
// whole cost): one line per LCSC part for the boards that get assembled, and JLCPCB's fees.
// Parts: LCSC's price (its product page: least it sells, the step above that, the US dollar ladder), live when asked, else
// catalog/lcsc-prices.json's dated listing. JLCPCB's own part pages, its mirror jlcsearch and its published fees aren't
// used while their terms forbid automated use (tools/shop-terms.ts; the user's BRI-147 G3 decision, 7 Dec 2026: "We should
// stop using what we are forbidden to"): the fee lines stay, unpriced, and JLCPCB's quote at upload gives them.
import { modelMatches, modelMismatchWhy } from "./lcsc-model.ts"
import { readFileSync } from "node:fs"
import { orderName } from "./order-name.ts"
import { join } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import { boardLayers } from "../contract/space.ts"
import { solderedAs } from "../codegen/circuit.ts"
import { csvRows, JLC, jlcEstimate } from "../package/jlc.ts"
import { existsSync } from "node:fs"
import { loadCatalog, lookupLcsc, type LcscListing } from "./parts-search.ts"
import { latestLcscRead, type LcscRead } from "./lcsc-read.ts"
import type { CostLine } from "./cost.ts"
import { lifecycleOf } from "../contract/part-unverified.ts"

const ROOT = join(import.meta.dirname, "..", "..")
// checked: the day this entry was read, when not the file's checkedAt (a part added later, one read).
export type Listed = LcscListing & { checked?: string }

// What LCSC sells for a need: at least its minimum, in its steps above that; the unit price is the ladder's step for that
// count (the last step it reaches).
export function orderOf(l: Listed, need: number): { count: number; unitUsd: number | null } {
	const count = Math.max(l.minQty, Math.ceil(need / l.multiple) * l.multiple)
	const step = [...l.ladder].sort((a, b) => a.from - b.from).filter((x) => x.from <= count).at(-1) ?? null
	return { count, unitUsd: step?.usd ?? null }
}
// notListed: parts LCSC doesn't list, as found on a dated read (not a part still to read).
// The file is written by hand. checkedAt is the date of every listed part with no `checked` of its own: never bump it when
// only some parts were re-read; a part read again gets its own `checked` (lead-6's audit C, 9 Dec 2026: a bumped
// checkedAt would make every undated old listing look newer than a catalog check that found its page gone). Read once
// per process here and in lcsc-read.ts: an edit takes effect when the hub restarts.
// vat: LCSC's prices' tax basis, stated once in the file (its ladder is before tax and shipping): every LCSC line's.
interface BoardPrices { checkedAt: string; source: string; vat?: "inc" | "ex"; parts: Record<string, Listed>; notListed?: Record<string, { checked: string }> }
let prices: BoardPrices | null = null
export function boardPrices(root = ROOT): BoardPrices {
	if (!prices || root !== ROOT) {
		try { prices = JSON.parse(readFileSync(join(root, "catalog", "lcsc-prices.json"), "utf8")) as BoardPrices }
		catch { prices = { checkedAt: "", source: "", parts: {} } }
	}
	return prices
}

const r2 = (n: number) => Math.round(n * 100) / 100
export const PART_URL = (lcsc: string) => `https://www.lcsc.com/product-detail/${lcsc}.html`

// The design's LCSC parts grouped by part (a resistor used 4 times is one line of 4 per board).
export function boardPartGroups(s: ContractSnapshot): { lcsc: string; mpn: string; refs: string[]; pins: number }[] {
	const g = new Map<string, { lcsc: string; mpn: string; refs: string[]; pins: number }>()
	for (const p of (s.values.parts ?? []) as { ref: string; mpn: string; lcsc?: string; pins?: string[] }[]) {
		// What JLCPCB solders: a plug-in fuse's holder, under the holder's own name (solderedAs).
		const { mpn, lcsc } = solderedAs(p)
		if (!lcsc) continue
		const e = g.get(lcsc) ?? { lcsc, mpn, refs: [], pins: 0 }
		e.refs.push(p.ref)
		e.pins += p.pins?.length ?? 0
		g.set(lcsc, e)
	}
	return [...g.values()]
}

// JLCPCB's bare-board price tier: one fixed price for 2-layer boards up to 100 x 100 mm, a quote for the rest. The
// board's exact size changes no price inside a tier.
export const pcbTier = (s: ContractSnapshot) => {
	const o = s.values.outline
	if (!o) return "none"
	return boardLayers(s).layers !== 4 && o.widthMm <= JLC.pcbMaxMm && o.heightMm <= JLC.pcbMaxMm ? `fixed-${JLC.pcbMaxMm}` : "quote"
}

// The basis key's board part: a change to the board's parts or to its price tier makes the cost stale. Not its exact
// size: a free-tier build that grows the board 1 mm after a failed route changes no price, and re-staling the cost on
// each try held the rover (board-pass rover-nofr, 5 Dec: "cost-stale on cost keeps coming back").
export const boardBasisKey = (s: ContractSnapshot) =>
	[...boardPartGroups(s).map((p) => `board|${p.lcsc}|${p.refs.length}`), `pcb|${pcbTier(s)}`].join("\n")

// Live reads first (LCSC's product pages, when asked), then the lines from them and the dated listing.
export async function boardCostLines(s: ContractSnapshot, opts: { live: boolean; fetch?: typeof fetch; root?: string; gentle?: boolean }): Promise<CostLine[]> {
	const live = new Map<string, Awaited<ReturnType<typeof lookupLcsc>>>()
	if (opts.live) for (const p of boardPartGroups(s)) live.set(p.lcsc, await lookupLcsc(p.lcsc, { fetch: opts.fetch, gentle: opts.gentle }))
	return boardLines(s, opts.live ? live : null, opts.root)
}

// The listing's stock in words, never its count (lead-2, 8 Dec 2026: "The contract holds design facts, and a stock read must
// never wake agents or add a revision"): out of stock, fewer than the order, low (under five orders' worth) or in stock,
// with the read's date. The count stays in catalog/lcsc-prices.json and bom.json; the order checklist reads it there.
// A live read's time in words, UTC to the minute ("2026-12-09 15:40 UTC"); null when the read carries none.
export const readTime = (readAt: number | undefined): string | null =>
	typeof readAt === "number" && Number.isFinite(readAt) ? `${new Date(readAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : null
export const stockWords = (stock: number, qty: number, day: string | null) => {
	const read = day ? `, read ${day}` : ", read live"
	return stock <= 0 ? `out of stock at LCSC${read}` : stock < qty ? `fewer than the ${qty} needed at LCSC${read}` : stock < 5 * qty ? `low at LCSC: under 5 orders' worth${read}` : `in stock at LCSC${read}`
}
// One part's line at LCSC: the live listing when read, else the dated one; none, unpriced.
const lifecycleField = (mpn: string, lcsc: string) => {
	const lifecycle = lifecycleOf({ mpn, lcsc })
	return lifecycle ? { lifecycle } : {}
}
// read: the part's newest dated LCSC read (lcsc-read.ts: the listing or the catalog's lcscCheck), the one the order README
// names too. Without a live read, its date is the date in the status's words; a newest read that found the page gone
// leaves the line unpriced, even if an older listing had a price.
// A live read counts only when it brought something (a listing or a stock number): a failed, refused or bot-checked read
// comes back as UNKNOWN, and the dated rule decides (lead-6's audit A, 9 Dec: else an old listing priced a part whose
// newest read found its page gone).
function partLine(item: string, mpn: string, lcsc: string, refs: string[], listed: BoardPrices, liveRead: Awaited<ReturnType<typeof lookupLcsc>> | null, lead: string, read: LcscRead | null = null): CostLine {
	const live = liveRead && (liveRead.listing || typeof liveRead.stock === "number") ? liveRead : null
	// This run's own "Page Not Found" is the newest read, whether or not the day's cache kept it (9 Dec Studio walk).
	if (liveRead?.found === false && typeof liveRead.readAt === "number") read = { checked: new Date(liveRead.readAt).toISOString().slice(0, 10), found: false, stock: null, where: `LCSC product page ${lcsc}: Page Not Found` }
	const need = refs.length * JLC.assembled
	const gone = !live && read?.found === false
	const found = live?.listing ?? (gone ? null : listed.parts[lcsc] ?? null)
	// The listing must be our part: LCSC's model on the page against our MPN or value (lcsc-model.ts; lead-2, 10 Dec 2026:
	// C5249699 was on record as a fuse and its page names the fuse's holder). Another part's price is never taken.
	const model = (found as { mpn?: string } | null)?.mpn
	const named = orderName(mpn, lcsc)
	const mismatch = found && !modelMatches(named, model) ? modelMismatchWhy(lcsc, model!, named) : null
	const l = mismatch ? null : found
	const source: CostLine["source"] = l === null ? "none" : live?.listing ? "live" : "listed"
	const order = l ? orderOf(l, need) : null
	const unit = order?.unitUsd ?? null
	const qty = order?.count ?? need
	const raised = l && qty > need ? `, raised to LCSC's ${qty === l.minQty ? `minimum of ${l.minQty}` : `steps of ${l.multiple}`}` : ""
	return {
		item, mpn: `${orderName(mpn, lcsc)} (${lcsc})`, qty, packs: qty, supplier: "LCSC", url: PART_URL(lcsc),
		shopPrice: unit === null ? null : { price: unit, currency: "USD" }, unitUsd: unit, lineUsd: unit === null ? null : r2(unit * qty),
		source, estimatedRate: false, ...(listed.vat ? { vat: listed.vat } : {}),
		basis: `${lead}LCSC's price for ${qty}: ${refs.length} on each of ${JLC.assembled} assembled boards (${refs.join(", ")})${raised}${source === "listed" ? `, from the part's LCSC page read ${(l as Listed).checked ?? listed.checkedAt}` : source === "live" ? `, read from its LCSC page ${readTime(live!.readAt) ?? "live"}` : ""}`,
		// The stock LCSC showed on the listing's read day (lead-6's G3 audit M2): none, or fewer than five orders' worth, said.
		// The stock's read and the price's read differ (a newer catalog check over an older listing): both dates said
		// (lead-6's audit D), so a price never borrows a newer date.
		status: live ? (live.stock === null ? "stock not known" : stockWords(live.stock, qty, readTime(live.readAt))) : gone ? `not listed at LCSC, read ${read!.checked}` : typeof read?.stock === "number" ? `${stockWords(read.stock, qty, read.checked)}${l && unit !== null && ((l as Listed).checked ?? listed.checkedAt) !== read.checked ? `; price from LCSC's read ${(l as Listed).checked ?? listed.checkedAt}` : ""}` : typeof l?.stockAtRead === "number" ? stockWords(l.stockAtRead, qty, (l as Listed).checked ?? listed.checkedAt) : "not checked",
		...(unit === null ? { why: mismatch ?? (gone ? `not listed at LCSC at the read ${read!.checked}` : "no LCSC price read yet for this part") } : {}),
		...lifecycleField(mpn, lcsc),
	}
}

// The board's lines from live reads (null: listed prices only, no network) and the dated listing; synchronous.
export function boardLines(s: ContractSnapshot, liveReads: Map<string, Awaited<ReturnType<typeof lookupLcsc>>> | null, root?: string): CostLine[] {
	const groups = boardPartGroups(s)
	if (!groups.length) return []
	const listed = boardPrices(root)
	const r = root ?? ROOT
	const cat = loadCatalog(r)
	const readOf = (lcsc: string) => latestLcscRead(lcsc, cat.find((c) => c.lcsc === lcsc && c.lcscCheck)?.lcscCheck, r)
	const lines: CostLine[] = groups.map((p) => partLine("board part", p.mpn, p.lcsc, p.refs, listed, liveReads?.get(p.lcsc) ?? null, "", readOf(p.lcsc)))
	// JLCPCB's fees for this board: listed, so the total says what it leaves out; priced only when its terms allow it.
	const o = s.values.outline
	if (!o) return lines
	const smtJoints = groups.reduce((t, p) => t + p.pins, 0)
	const est = jlcEstimate({ widthMm: o.widthMm, heightMm: o.heightMm, layers: boardLayers(s).layers }, smtJoints, [], null, 0)
	const fee = (item: string, usd: number | null, basis: string, why?: string): CostLine => ({
		item, mpn: "JLCPCB", qty: 1, packs: 1, supplier: "JLCPCB", url: null,
		shopPrice: usd === null ? null : { price: usd, currency: "USD" }, unitUsd: usd, lineUsd: usd, source: usd === null ? "none" : "listed",
		estimatedRate: false, vat: "ex", basis: est.held ? `${basis}; JLCPCB's quote at upload gives it` : `${basis}; JLCPCB's published prices (checked ${JLC.checked}), shipping and tax excluded`, status: "estimate",
		...(est.held ? { why: est.held } : why ? { why } : {}),
	})
	lines.push(
		fee("bare boards", est.pcbUsd, `5 boards (${o.widthMm} x ${o.heightMm} mm)`, est.pcbUsd === null ? "JLCPCB publishes no fixed price for this board (4 layers or over 100 mm): its quote at upload gives it" : undefined),
		fee("assembly setup", est.setupUsd, "one-off setup fee"),
		fee("stencil", est.stencilUsd, "one stencil"),
		fee("solder joints", est.jointsUsd, `${smtJoints} joints a board (the parts' pins), on ${JLC.assembled} boards`),
		...(est.held ? [fee("part loading", null, "JLCPCB's loading fee for each part outside its basic library")] : []),
	)
	return lines
}

export const SUPPORT_ITEM = "board support part"
// The board generator's own parts (support resistors and capacitors in the fab BOM that the contract's parts don't
// list), at the same JLCPCB basis from the dated listing (lead-2: the total must hold them). Null: no fab BOM yet.
export function supportLines(s: ContractSnapshot, fabBom: string, root?: string): CostLine[] | null {
	if (!existsSync(fabBom)) return null
	const own = new Set(boardPartGroups(s).map((p) => p.lcsc))
	const listed = boardPrices(root)
	const lines: CostLine[] = []
	for (const [comment, refs, , lcsc] of csvRows(fabBom)) {
		if (!lcsc || own.has(lcsc)) continue
		lines.push(partLine(SUPPORT_ITEM, comment, lcsc, refs.split(/[ ,]+/).filter(Boolean), listed, null, "added by the board generator; ", latestLcscRead(lcsc, loadCatalog(root ?? ROOT).find((c) => c.lcsc === lcsc && c.lcscCheck)?.lcscCheck, root ?? ROOT)))
	}
	return lines
}

// A design part the board generator also places (a catalog support list asks for a part the design already has: the
// AHT20's 10 uF bulk capacitor is the design's own C19702, BRI-173): supportLines skips that LCSC number, so the design
// part's line takes the fab BOM's references for it, counted and named, priced again from the dated listing for the
// merged count (lead-2, 9 Dec 2026). A line the fab BOM adds nothing to stays as it was.
export function mergeFabRefs(lines: CostLine[], s: ContractSnapshot, fabBom: string, root?: string): CostLine[] {
	if (!existsSync(fabBom)) return lines
	const groups = new Map(boardPartGroups(s).map((p) => [p.lcsc, p]))
	const fab = new Map<string, string[]>()
	for (const [, refs, , lcsc] of csvRows(fabBom)) if (lcsc) fab.set(lcsc, [...(fab.get(lcsc) ?? []), ...refs.split(/[ ,]+/).filter(Boolean)])
	const listed = boardPrices(root)
	const r = root ?? ROOT
	const cat = loadCatalog(r)
	return lines.map((l) => {
		if (l.item !== "board part") return l
		const lcsc = /\((C\d+)\)$/.exec(l.mpn)?.[1]
		const g = lcsc ? groups.get(lcsc) : undefined
		const onFab = [...new Set(fab.get(lcsc!) ?? [])]
		if (!g || !onFab.length) return l
		// Matched by the contract's references (lead-6's audit, 9 Dec 2026): the fab BOM's row must hold every one of the
		// design's own; if it names them differently the counts can't be reconciled, so nothing is added (a double count
		// would make the total too high) and the line says so.
		const lost = g.refs.filter((x) => !onFab.includes(x))
		if (lost.length) return { ...l, bomNote: `the fab BOM lists ${onFab.join(", ")} for this part, not the design's ${lost.join(", ")}: not merged, check the board's bom.csv` }
		const added = onFab.filter((x) => !g.refs.includes(x))
		if (!added.length) return l
		const was = l.source === "live" ? `listed price, the live read was for ${l.qty}; ` : ""
		return partLine("board part", g.mpn, lcsc!, [...g.refs, ...added], listed, null, `with the board generator's ${added.join(", ")} (the same part); ${was}`, latestLcscRead(lcsc!, cat.find((c) => c.lcsc === lcsc && c.lcscCheck)?.lcscCheck, r))
	})
}

// The built board's fab BOM against the cost's LCSC lines, line for line (lead-2, 8 Dec 2026: a run's cost lacked the
// board generator's 100 nF, 2.2 uF and 10 nF that its fab/bom.csv had). Each BOM row needs a cost line for its LCSC part
// ordering at least its references on every assembled board ("missing"); a cost line for a part the BOM doesn't have is
// "extra". Null: no fab BOM yet.
export function fabBomMismatch(lines: CostLine[], fabBom: string): { missing: string[]; extra: string[] } | null {
	if (!existsSync(fabBom)) return null
	const byLcsc = new Map<string, CostLine>()
	for (const l of lines) {
		const lcsc = /\((C\d+)\)$/.exec(l.mpn)?.[1]
		if (lcsc && l.supplier === "LCSC") byLcsc.set(lcsc, l)
	}
	const missing: string[] = []
	const seen = new Set<string>()
	for (const [comment, refs, , lcsc] of csvRows(fabBom)) {
		if (!lcsc) continue
		seen.add(lcsc)
		const need = refs.split(/[ ,]+/).filter(Boolean).length * JLC.assembled
		const l = byLcsc.get(lcsc)
		if (!l) missing.push(`${comment} (${lcsc}) x ${need}: no cost line`)
		else if (l.qty < need) missing.push(`${comment} (${lcsc}): ${l.qty} priced, the board needs ${need}`)
	}
	const extra = [...byLcsc.keys()].filter((k) => !seen.has(k)).map((k) => byLcsc.get(k)!.mpn)
	return { missing, extra }
}
