// A design's bought-parts cost in words (BRI-141): one source for the run report, the agents' notes and Studio's page,
// so every number reaches the reader with its caveats (lead-3's display rules, audited by lead-6): a total always with
// its "plus N unpriced" and its tax-basis subtotals; a before → after only when both sides leave the same lines unpriced.

const r2 = (n) => Math.round(n * 100) / 100
const usd = (n) => `$${n.toFixed(2)}`

// The priced lines' subtotal per tax basis, when the total isn't all incl. VAT: "$1.00 incl. VAT (1 lines) + …", or "".
export function taxBasis(lines) {
	const priced = (lines ?? []).filter((l) => l.lineUsd !== null && l.lineUsd !== undefined)
	// The total mixes tax bases (lead-6's re-audit R1): each basis's own subtotal, so none is summed silently.
	const sub = (pick, name) => {
		const ls = priced.filter(pick)
		return ls.length ? `${usd(r2(ls.reduce((n, l) => n + l.lineUsd, 0)))} ${name} (${ls.length} line${ls.length === 1 ? "" : "s"})` : ""
	}
	const mixed = new Set(priced.map((l) => l.vat ?? "unknown")).size > 1
	return priced.length && (mixed || priced.some((l) => l.vat !== "inc"))
		? [sub((l) => l.vat === "inc", "incl. VAT"), sub((l) => l.vat === "ex", "before VAT/sales tax"), sub((l) => !l.vat, "tax not stated")].filter(Boolean).join(" + ")
		: ""
}

// The whole cost in one line (src/tools/cost.ts Cost), e.g. "$606.76 for 24 of 25 lines (…), plus 1 unpriced: stepper; …".
export function costText(c) {
	// Printed lines priced from a listed filament spool count too (BRI-144).
	const printed = c.lines.filter((l) => l.source === "filament" && l.lineUsd !== null).length
	const n = c.verified + c.listed + printed
	const how = [c.verified ? `${c.verified} checked on the shops' pages` : "", c.listed ? `${c.listed} from the catalog's listed prices` : "", printed ? `${printed} printed, from a listed filament spool` : ""].filter(Boolean).join(", ")
	const head = c.totalUsd === null ? "no price for any line" : `${usd(c.totalUsd)} for ${n} of ${c.lines.length} lines (${how}${c.estimated ? `; ${c.estimated} at an estimated exchange rate` : ""})`
	const un = c.unpriced.length ? `, plus ${c.unpriced.length} unpriced: ${[...new Set(c.unpriced.map((u) => u.item))].join(", ")}` : ""
	const tb = taxBasis(c.lines)
	const tax = tb ? `; by tax basis: ${tb}` : ""
	const fx = c.estimated && c.rates ? `; rates ${c.rates.source.startsWith("ECB") ? "ECB" : "fallback table, ECB"} ${c.rates.date}` : ""
	// Board parts, JLCPCB's fees and the bought parts, each its own subtotal (lead-2: one total, each part of it stated).
	const priced = c.lines.filter((l) => l.lineUsd !== null && l.lineUsd !== undefined)
	const part = (group, name) => {
		const ls = priced.filter((l) => costGroup(l) === group)
		return ls.length ? `${name} ${usd(r2(ls.reduce((n, l) => n + l.lineUsd, 0)))}` : ""
	}
	const split = priced.some((l) => isBoardLine(l) || l.supplier === "JLCPCB")
		? ` = ${COST_GROUPS.map((g) => part(g.id, g.name)).filter(Boolean).join(" + ")}`
		: ""
	// JLCPCB's fees held (its terms forbid automated use, BRI-147 G3): the total says it leaves out the board's making
	// (lead-6's G3 audit M1), so it never reads as the whole machine's cost.
	const jlcHeld = c.lines.some((l) => l.supplier === "JLCPCB" && (l.lineUsd === null || l.lineUsd === undefined) && /shop terms forbid/.test(l.why ?? ""))
	const fab = jlcHeld ? "; JLCPCB's fabrication, assembly and its own part prices are not included: its quote at upload gives them" : ""
	const sup = c.support === "pending" ? ", plus the support parts the board generator adds when the board is built" : ""
	// Shop prices are the goods only (lead-6's BRI-147 audit M1: a shop abroad adds postage and import VAT/duty, which on
	// cheap parts can exceed them): said beside every total that has bought lines, naming their shops.
	const shops = [...new Set(priced.filter((l) => costGroup(l) !== "fees" && l.supplier).map((l) => l.supplier))].sort()
	const ship = shops.length ? `; shipping and import taxes not included (parts from ${shops.join(", ")})` : ""
	return `${head}${split}${un}${sup}${fab}; ${c.live ? `checked ${c.checkedAt.slice(0, 10)}` : "listed prices, not checked live"}${tax}${fx}${ship}`
}

// The cost's three groups (src/tools/cost.ts priceDesign): the circuit board's parts (at LCSC), JLCPCB's
// fees, and the parts bought elsewhere (the robot's motors, battery, screws…).
export const COST_GROUPS = [
	{ id: "board", name: "board parts at LCSC list prices (an estimate)" },
	{ id: "fees", name: "JLCPCB fees (estimate, shipping excluded)" },
	{ id: "bought", name: "bought parts" },
]
// A board part's line: at LCSC since 7 Dec 2026 (BRI-147 G3), at "JLCPCB assembly" in runs before.
export const isBoardLine = (l) => l.item === "board part" || l.item === "board support part" || l.supplier === "JLCPCB assembly"
export const costGroup = (l) => (isBoardLine(l) ? "board" : l.supplier === "JLCPCB" ? "fees" : "bought")

// One bought line in words, for the list under the total: "motor lead ×2: $1.41 (tax not stated)", or
// "motor ×2: unpriced, the shop states no price". The listed lines add up to the total, line by line.
export function costLineText(l) {
	const what = isBoardLine(l) ? `${l.mpn} ×${l.qty}` : l.supplier === "JLCPCB" ? l.item : `${l.item} ×${l.qty}`
	if (l.lineUsd === null || l.lineUsd === undefined) return `${what}: unpriced, ${l.why ?? "no price"}`
	const tax = l.vat === "inc" ? "incl. VAT" : l.vat === "ex" ? "before VAT/sales tax" : "tax not stated"
	return `${what}: ${usd(l.lineUsd)} (${tax}${l.status === "estimate" ? ", estimate" : l.source === "live" ? "" : ", listed"}${l.estimatedRate ? ", estimated rate" : ""})`
}

// A board part's line in the cost (its JLCPCB-assembly line: "MPN (LCSC)"), by LCSC number, else by MPN; null when the
// cost has none for it. Parts sharing an MPN share one line (JLCPCB orders them together).
export function boardLineFor(cost, part) {
	if (!cost?.lines || !part) return null
	const board = cost.lines.filter(isBoardLine)
	return (part.lcsc ? board.find((l) => l.mpn.includes(`(${part.lcsc})`)) : null) ?? board.find((l) => l.mpn === part.mpn || l.mpn.startsWith(`${part.mpn} (`)) ?? null
}

// The bought parts' total before and after a change request (ripples.json cost), e.g. "$606.76 → $525.37 (−$81.39)".
export function costCell(c) {
	if (!c || (c.beforeUsd === null && c.afterUsd === null)) return "not priced"
	// Different lines unpriced on each side: the totals cover different parts, so no difference is given (lead-2: R2's trap).
	const bu = c.beforeUnpriced ?? [], au = c.afterUnpriced ?? []
	if (c.beforeUsd !== null && c.afterUsd !== null && bu.join("\n") !== au.join("\n"))
		return `${usd(c.beforeUsd)} (${bu.length} unpriced) → ${usd(c.afterUsd)} (${au.length} unpriced): not comparable until priced`
	if (c.beforeUsd === null || c.afterUsd === null) return `${c.beforeUsd === null ? "not priced" : usd(c.beforeUsd)} → ${c.afterUsd === null ? "not priced" : usd(c.afterUsd)}`
	const d = Math.round((c.afterUsd - c.beforeUsd) * 100) / 100
	const un = au.length ? `, ${au.length} unpriced on both` : ""
	return d === 0 ? `${usd(c.afterUsd)} (unchanged${un})` : `${usd(c.beforeUsd)} → ${usd(c.afterUsd)} (${d > 0 ? "+" : "−"}${usd(Math.abs(d))}${un})`
}
