// The circuit board's own cost lines for the design's cost field (BRI-141, lead-2 4 Dec: the cost field is the design's
// whole cost): one line per LCSC part at JLCPCB's assembly price for the boards JLCPCB assembles, and JLCPCB's fees.
// Prices: live from the JLCPCB parts library (lookupLcsc) when asked, else catalog/board-prices.json's dated listing.
// The fees are jlcEstimate's (JLCPCB's published price rules), shipping and tax excluded; JLCPCB's quote is the real number.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import { boardLayers } from "../contract/space.ts"
import { csvRows, JLC, jlcEstimate, thtJointRate } from "../package/jlc.ts"
import { existsSync } from "node:fs"
import { lookupLcsc } from "./parts-search.ts"
import type { CostLine } from "./cost.ts"

const ROOT = join(import.meta.dirname, "..", "..")
// One part as its JLCPCB page lists it (catalog/board-prices.json): price ladder, minimum order, attrition, class, mount.
export interface Listed { mpn: string; class: "basic" | "preferred" | "extended"; mount: "smt" | "tht"; minQty: number; attrition: number; ladder: { from: number; to: number | null; usd: number }[] }

// What JLCPCB orders for a part: the parts on the assembled boards plus its attrition, at least its minimum order; the
// unit price is the ladder's step for that count (lead-6, 4 Dec: the minimum order and breaks, as R5 showed).
export function orderOf(l: Listed, need: number): { count: number; unitUsd: number | null } {
	const count = Math.max(l.minQty, need + l.attrition)
	const step = l.ladder.find((x) => count >= x.from && (x.to === null || x.to < 0 || count <= x.to)) ?? l.ladder.at(-1)
	return { count, unitUsd: step?.usd ?? null }
}
interface BoardPrices { checkedAt: string; source: string; parts: Record<string, Listed> }
let prices: BoardPrices | null = null
export function boardPrices(root = ROOT): BoardPrices {
	if (!prices || root !== ROOT) {
		try { prices = JSON.parse(readFileSync(join(root, "catalog", "board-prices.json"), "utf8")) as BoardPrices }
		catch { prices = { checkedAt: "", source: "", parts: {} } }
	}
	return prices
}

const r2 = (n: number) => Math.round(n * 100) / 100
const PART_URL = (lcsc: string) => `https://jlcpcb.com/partdetail/${lcsc}`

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

// Live reads first (jlcsearch, when asked), then the lines from them and the dated listing.
export async function boardCostLines(s: ContractSnapshot, opts: { live: boolean; fetch?: typeof fetch; root?: string }): Promise<CostLine[]> {
	const live = new Map<string, Awaited<ReturnType<typeof lookupLcsc>>>()
	if (opts.live) for (const p of boardPartGroups(s)) live.set(p.lcsc, await lookupLcsc(p.lcsc, { fetch: opts.fetch }))
	return boardLines(s, opts.live ? live : null, opts.root)
}

// The board's lines from live reads (null: listed prices only, no network) and the dated listing; synchronous.
export function boardLines(s: ContractSnapshot, liveReads: Map<string, Awaited<ReturnType<typeof lookupLcsc>>> | null, root?: string): CostLine[] {
	const groups = boardPartGroups(s)
	if (!groups.length) return []
	const listed = boardPrices(root)
	const lines: CostLine[] = []
	const extended: string[] = []
	let smtJoints = 0, thtJoints = 0
	for (const p of groups) {
		const l = listed.parts[p.lcsc]
		const need = p.refs.length * JLC.assembled
		const order = l ? orderOf(l, need) : null
		// Live: jlcsearch's price, a mirror of JLCPCB's library that can be a few percent off (lead-6's audit B3); the order
		// count and class stay the JLCPCB page's (the mirror misread C32574's class: extended, not preferred).
		const live = liveReads?.get(p.lcsc) ?? null
		const unit = live?.priceUsd ?? order?.unitUsd ?? null
		const source: CostLine["source"] = live?.priceUsd != null ? "live" : order?.unitUsd != null ? "listed" : "none"
		const cls = l?.class ?? (typeof live?.basic === "boolean" ? (live.basic ? "basic" : live.preferred ? "preferred" : "extended") : undefined)
		if (cls === "extended") extended.push(`${p.mpn} (${p.lcsc})`)
		if (l?.mount === "tht") thtJoints += p.pins
		else smtJoints += p.pins
		const qty = order?.count ?? need
		lines.push({
			item: "board part",
			mpn: `${p.mpn} (${p.lcsc})`,
			qty,
			packs: qty,
			supplier: "JLCPCB assembly",
			url: PART_URL(p.lcsc),
			shopPrice: unit === null ? null : { price: unit, currency: "USD" },
			unitUsd: unit,
			lineUsd: unit === null ? null : r2(unit * qty),
			source,
			estimatedRate: false,
			vat: "ex",
			basis: `JLCPCB assembly price for ${qty}: ${p.refs.length} on each of ${JLC.assembled} assembled boards (${p.refs.join(", ")})${l ? `${l.attrition ? ` plus ${l.attrition} for loss` : ""}${l.minQty > need + l.attrition ? `, raised to the minimum order of ${l.minQty}` : ""}` : ""}${source === "listed" ? `, from the part's JLCPCB page ${listed.checkedAt}` : source === "live" ? ", jlcsearch (a mirror of JLCPCB's library) today" : ""}${l?.mount === "tht" ? "; through-hole, JLCPCB solders it by hand" : ""}`,
			status: live ? (live.stock === null ? "stock not known" : `${live.stock} in stock`) : "not checked",
			...(unit === null ? { why: "no JLCPCB price read yet for this part" } : cls ? { why: `${cls} part${cls === "extended" ? `: $${JLC.extendedUsd} feeder loading, in the fees` : ": loads free"}` } : {}),
		})
	}
	// JLCPCB's fees for this board (jlcEstimate: 5 bare boards, setup, stencil, solder joints, extended-part loading).
	const o = s.values.outline
	if (!o) return lines
	const est = jlcEstimate({ widthMm: o.widthMm, heightMm: o.heightMm, layers: boardLayers(s).layers }, smtJoints, extended, null, thtJoints)
	const fee = (item: string, usd: number | null, basis: string, why?: string): CostLine => ({
		item, mpn: "JLCPCB", qty: 1, packs: 1, supplier: "JLCPCB", url: "https://jlcpcb.com/help/article/pcb-assembly-price",
		shopPrice: usd === null ? null : { price: usd, currency: "USD" }, unitUsd: usd, lineUsd: usd, source: usd === null ? "none" : "listed",
		estimatedRate: false, vat: "ex", basis: `${basis}; JLCPCB's published prices (checked ${JLC.checked}), shipping and tax excluded`, status: "estimate", ...(why ? { why } : {}),
	})
	lines.push(
		fee("bare boards", est.pcbUsd, est.pcbUsd === null ? `5 boards (${o.widthMm} x ${o.heightMm} mm)` : `5 2-layer boards up to ${JLC.pcbMaxMm} x ${JLC.pcbMaxMm} mm (one price for any size in it)`, est.pcbUsd === null ? "JLCPCB publishes no fixed price for this board (4 layers or over 100 mm): its quote at upload gives it" : undefined),
		fee("assembly setup", est.setupUsd, "one-off setup fee"),
		fee("stencil", est.stencilUsd, "one stencil"),
		fee("solder joints", est.jointsUsd, `${smtJoints} SMT joints a board at $${JLC.jointUsd}${thtJoints ? ` and ${thtJoints} through-hole joints at $${thtJointRate(thtJoints * JLC.assembled)} (hand-soldered by JLCPCB)` : ""} (the parts' pins), on ${JLC.assembled} boards`),
		...(est.handLaborUsd ? [{ ...fee("hand-soldering labor", est.handLaborUsd, "JLCPCB's \"Hand-soldering Labor\""), basis: "JLCPCB's \"Hand-soldering Labor\": JLCPCB price page, read 4 Dec 2026; charged once per order with hand soldering (our reading of 'per order'); shipping and tax excluded" }] : []),
		...(extended.length ? [fee("extended part loading", est.extendedUsd, `${extended.length} extended parts at $${JLC.extendedUsd} each`)] : []),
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
		const r = refs.split(/[ ,]+/).filter(Boolean)
		const l = listed.parts[lcsc]
		const order = l ? orderOf(l, r.length * JLC.assembled) : null
		const unit = order?.unitUsd ?? null
		const qty = order?.count ?? r.length * JLC.assembled
		lines.push({
			item: SUPPORT_ITEM, mpn: `${comment} (${lcsc})`, qty, packs: qty, supplier: "JLCPCB assembly", url: PART_URL(lcsc),
			shopPrice: unit === null ? null : { price: unit, currency: "USD" }, unitUsd: unit, lineUsd: unit === null ? null : r2(unit * qty),
			source: unit === null ? "none" : "listed", estimatedRate: false, vat: "ex",
			basis: `added by the board generator; JLCPCB assembly price, ${r.length} on each of ${JLC.assembled} assembled boards (${r.join(", ")})${unit === null ? "" : `, listed ${listed.checkedAt}`}`,
			status: "not checked", ...(unit === null ? { why: "no JLCPCB price read yet for this part" } : {}),
		})
	}
	return lines
}
