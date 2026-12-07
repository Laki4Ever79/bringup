// The circuit board's own cost lines for the design's cost field (BRI-141, lead-2 4 Dec: the cost field is the design's
// whole cost): one line per LCSC part for the boards that get assembled, and JLCPCB's fees.
// Parts: LCSC's price (its product page: least it sells, the step above that, the US dollar ladder), live when asked, else
// catalog/lcsc-prices.json's dated listing. JLCPCB's own part pages, its mirror jlcsearch and its published fees aren't
// used while their terms forbid automated use (tools/shop-terms.ts; the user's BRI-147 G3 decision, 7 Dec 2026: "We should
// stop using what we are forbidden to"): the fee lines stay, unpriced, and JLCPCB's quote at upload gives them.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import { boardLayers } from "../contract/space.ts"
import { csvRows, JLC, jlcEstimate } from "../package/jlc.ts"
import { existsSync } from "node:fs"
import { lookupLcsc, type LcscListing } from "./parts-search.ts"
import type { CostLine } from "./cost.ts"

const ROOT = join(import.meta.dirname, "..", "..")
export type Listed = LcscListing

// What LCSC sells for a need: at least its minimum, in its steps above that; the unit price is the ladder's step for that
// count (the last step it reaches).
export function orderOf(l: Listed, need: number): { count: number; unitUsd: number | null } {
	const count = Math.max(l.minQty, Math.ceil(need / l.multiple) * l.multiple)
	const step = [...l.ladder].sort((a, b) => a.from - b.from).filter((x) => x.from <= count).at(-1) ?? null
	return { count, unitUsd: step?.usd ?? null }
}
// notListed: parts LCSC doesn't list, as found on a dated read (not a part still to read).
interface BoardPrices { checkedAt: string; source: string; parts: Record<string, Listed>; notListed?: Record<string, { checked: string }> }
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
		if (!p.lcsc) continue
		const e = g.get(p.lcsc) ?? { lcsc: p.lcsc, mpn: p.mpn, refs: [], pins: 0 }
		e.refs.push(p.ref)
		e.pins += p.pins?.length ?? 0
		g.set(p.lcsc, e)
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
export async function boardCostLines(s: ContractSnapshot, opts: { live: boolean; fetch?: typeof fetch; root?: string }): Promise<CostLine[]> {
	const live = new Map<string, Awaited<ReturnType<typeof lookupLcsc>>>()
	if (opts.live) for (const p of boardPartGroups(s)) live.set(p.lcsc, await lookupLcsc(p.lcsc, { fetch: opts.fetch }))
	return boardLines(s, opts.live ? live : null, opts.root)
}

// The listing's stock in words: out of stock, fewer than the order, or thin (under five orders' worth) at the read.
const stockWords = (stock: number, qty: number, day: string) =>
	stock === 0 ? `out of stock at LCSC's read ${day}` : stock < qty ? `only ${stock} in stock at LCSC's read ${day}, ${qty} needed` : stock < 5 * qty ? `${stock} in stock at LCSC's read ${day}: thin` : `${stock} in stock at LCSC's read ${day}`
// One part's line at LCSC: the live listing when read, else the dated one; none, unpriced.
function partLine(item: string, mpn: string, lcsc: string, refs: string[], listed: BoardPrices, live: Awaited<ReturnType<typeof lookupLcsc>> | null, lead: string): CostLine {
	const need = refs.length * JLC.assembled
	const l = live?.listing ?? listed.parts[lcsc] ?? null
	const source: CostLine["source"] = l === null ? "none" : live?.listing ? "live" : "listed"
	const order = l ? orderOf(l, need) : null
	const unit = order?.unitUsd ?? null
	const qty = order?.count ?? need
	const raised = l && qty > need ? `, raised to LCSC's ${qty === l.minQty ? `minimum of ${l.minQty}` : `steps of ${l.multiple}`}` : ""
	return {
		item, mpn: `${mpn} (${lcsc})`, qty, packs: qty, supplier: "LCSC", url: PART_URL(lcsc),
		shopPrice: unit === null ? null : { price: unit, currency: "USD" }, unitUsd: unit, lineUsd: unit === null ? null : r2(unit * qty),
		source, estimatedRate: false, vat: "ex",
		basis: `${lead}LCSC's price for ${qty}: ${refs.length} on each of ${JLC.assembled} assembled boards (${refs.join(", ")})${raised}${source === "listed" ? `, from the part's LCSC page read ${listed.checkedAt}` : source === "live" ? ", read live from its LCSC page" : ""}`,
		// The stock LCSC showed on the listing's read day (lead-6's G3 audit M2): none, or fewer than five orders' worth, said.
		status: live ? (live.stock === null ? "stock not known" : `${live.stock} in stock`) : typeof l?.stockAtRead === "number" ? stockWords(l.stockAtRead, qty, listed.checkedAt) : "not checked",
		...(unit === null ? { why: listed.notListed?.[lcsc] ? `not listed at LCSC at the read ${listed.notListed[lcsc].checked}` : "no LCSC price read yet for this part" } : {}),
	}
}

// The board's lines from live reads (null: listed prices only, no network) and the dated listing; synchronous.
export function boardLines(s: ContractSnapshot, liveReads: Map<string, Awaited<ReturnType<typeof lookupLcsc>>> | null, root?: string): CostLine[] {
	const groups = boardPartGroups(s)
	if (!groups.length) return []
	const listed = boardPrices(root)
	const lines: CostLine[] = groups.map((p) => partLine("board part", p.mpn, p.lcsc, p.refs, listed, liveReads?.get(p.lcsc) ?? null, ""))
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
		lines.push(partLine(SUPPORT_ITEM, comment, lcsc, refs.split(/[ ,]+/).filter(Boolean), listed, null, "added by the board generator; "))
	}
	return lines
}
