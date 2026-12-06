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
	const n = c.verified + c.listed
	const how = [c.verified ? `${c.verified} checked on the shops' pages` : "", c.listed ? `${c.listed} from the catalog's listed prices` : ""].filter(Boolean).join(", ")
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
	const split = priced.some((l) => l.supplier?.startsWith("JLCPCB"))
		? ` = ${COST_GROUPS.map((g) => part(g.id, g.name)).filter(Boolean).join(" + ")}`
		: ""
	const sup = c.support === "pending" ? ", plus the support parts the board generator adds when the board is built" : ""
	return `${head}${split}${un}${sup}; ${c.live ? `checked ${c.checkedAt.slice(0, 10)}` : "listed prices, not checked live"}${tax}${fx}`
}

// The cost's three groups (src/tools/cost.ts priceDesign): the circuit board's parts as JLCPCB assembles them, JLCPCB's
// fees, and the parts bought elsewhere (the robot's motors, battery, screws…).
export const COST_GROUPS = [
	{ id: "board", name: "board parts" },
	{ id: "fees", name: "JLCPCB fees (estimate, shipping excluded)" },
	{ id: "bought", name: "bought parts" },
]
export const costGroup = (l) => (l.supplier === "JLCPCB assembly" ? "board" : l.supplier === "JLCPCB" ? "fees" : "bought")

// One bought line in words, for the list under the total: "motor lead ×2: $1.41 (tax not stated)", or
// "motor ×2: unpriced, the shop states no price". The listed lines add up to the total, line by line.
export function costLineText(l) {
	const what = l.supplier === "JLCPCB assembly" ? `${l.mpn} ×${l.qty}` : l.supplier === "JLCPCB" ? l.item : `${l.item} ×${l.qty}`
	if (l.lineUsd === null || l.lineUsd === undefined) return `${what}: unpriced, ${l.why ?? "no price"}`
	const tax = l.vat === "inc" ? "incl. VAT" : l.vat === "ex" ? "before VAT/sales tax" : "tax not stated"
	return `${what}: ${usd(l.lineUsd)} (${tax}${l.status === "estimate" ? ", estimate" : l.source === "live" ? "" : ", listed"}${l.estimatedRate ? ", estimated rate" : ""})`
}

// A board part's line in the cost (its JLCPCB-assembly line: "MPN (LCSC)"), by LCSC number, else by MPN; null when the
// cost has none for it. Parts sharing an MPN share one line (JLCPCB orders them together).
export function boardLineFor(cost, part) {
	if (!cost?.lines || !part) return null
	const board = cost.lines.filter((l) => l.supplier === "JLCPCB assembly")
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
