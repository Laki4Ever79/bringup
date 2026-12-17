// The board's parts JLCPCB doesn't assemble (no LCSC number on the part: a through-hole socket under the board, a
// module bought whole), each with where to buy it, a unit price estimate and why it is soldered by hand, from its
// catalog entry (lead-2, 3 Dec 2026: "the parts list must say so plainly ... so a JLC order doesn't silently miss it").
// A part the catalog gives no shop for says so: it never blocks the package.
import type { Part } from "../contract/types.ts"

export interface HandBuy { supplier: string; url: string; note?: string }
// soldBy: other sellers named without a link or a read: their terms forbid it (lead-6's verdicts in src/tools/shop-terms.ts).
export interface HandEntry { mpn: string; buy?: HandBuy[]; soldBy?: string[]; priceUsdEstimate?: number; hand?: string; source?: Record<string, { url: string; where: string }> }
export interface HandLine { refs: string[]; mpn: string; hand: string | null; buy: HandBuy[]; soldBy: string[]; priceUsd: number | null; priceSource: string | null }

export function handParts(parts: Part[], catalog: HandEntry[]): HandLine[] {
	const out = new Map<string, HandLine>()
	for (const p of parts) {
		if (p.lcsc) continue
		const line = out.get(p.mpn)
		if (line) {
			line.refs.push(p.ref)
			continue
		}
		const e = catalog.find((c) => c.mpn === p.mpn)
		out.set(p.mpn, { refs: [p.ref], mpn: p.mpn, hand: e?.hand ?? null, buy: e?.buy ?? [], soldBy: e?.soldBy ?? [], priceUsd: typeof e?.priceUsdEstimate === "number" ? e.priceUsdEstimate : null, priceSource: e?.source?.priceUsdEstimate?.where ?? null })
	}
	return [...out.values()]
}

// parts.md's lines for them: one bullet per part.
export function handPartsMd(lines: HandLine[]): string[] {
	if (!lines.length) return []
	return [
		"",
		"### Soldered by hand (JLCPCB doesn't assemble these: buy them with the other parts)",
		"",
		...lines.map((l) => {
			const shops = l.buy.length ? l.buy.map((b) => `[${b.supplier}${b.note ? ` ${b.note}` : ""}](${b.url})`).join(" or ") : "no shop in the catalog yet: search the part number"
			const price = l.priceUsd !== null ? `about $${l.priceUsd.toFixed(2)} each (an estimate${l.priceSource ? `: ${l.priceSource}` : ""})` : "price unknown"
			const also = l.soldBy.length ? `; also sold by ${l.soldBy.join("/")} (no link: their terms forbid it)` : ""
			return `- **${l.refs.join(", ")} ${l.mpn}** × ${l.refs.length}: ${shops}${also}; ${price}${l.hand ? `. ${l.hand}` : ""}`
		}),
	]
}
