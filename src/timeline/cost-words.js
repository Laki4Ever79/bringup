import { catalogWords } from "./selector-words.js"

// A design's bought-parts cost in words (BRI-141): one source for the run report, the agents' notes and Studio's page,
// so every number reaches the reader with its caveats (lead-3's display rules, audited by lead-6): a total always with
// its "plus N unpriced" and its tax-basis subtotals; a before → after only when both sides leave the same lines unpriced.

const r2 = (n) => Math.round(n * 100) / 100
// What a board part at 0 stock at LCSC means for the order, in one sentence: the order checklist's NOT IN STOCK line
// (tools/fab.ts notOrderableLines) and the cost card's board line both say it from here (lead-2, 10 Dec 2026).
export const RESTOCK_WORDS = "JLCPCB can't place it until restocked: solder it by hand or order it to JLCPCB's parts stock"
// The restock sentence for a board line's stock words ("out of stock at LCSC, read 2026-12-10"); "" for any other.
export const restockWords = (status) => (/^out of stock at LCSC\b/.test(String(status ?? "")) ? RESTOCK_WORDS : "")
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
	// Mixed bases are said as such, each with its count, and never converted into one another (lead-2, 8 Dec 2026).
	return priced.length && (mixed || priced.some((l) => l.vat !== "inc"))
		? (mixed ? "mixed, not converted: " : "") + [sub((l) => l.vat === "inc", "incl. VAT"), sub((l) => l.vat === "ex", "before VAT/sales tax"), sub((l) => !l.vat, "tax not stated")].filter(Boolean).join(" + ")
		: ""
}

// Which design a total belongs to (lead-2, 10 Dec 2026): one line for a buy list's head, Studio's cost card and the
// order zip's README, in the README's own words: "Priced from design rev 14 (board files from rev 13, 44×30 mm)", or
// "Priced from design rev 9 (no board built yet: its support parts aren't counted)"; "" for a cost from before this.
export function pricedFromText(c) {
	const p = c?.pricedFrom
	if (!p) return ""
	const b = p.board
	const size = b && b.widthMm !== null && b.heightMm !== null ? `, ${b.widthMm}×${b.heightMm} mm` : ""
	return `Priced from design rev ${p.revision} (${b ? `board files from rev ${b.rev}${size}` : "no board built yet: its support parts aren't counted"})`
}

// The whole cost in one line (src/tools/cost.ts Cost), e.g. "$606.76 for 24 of 26 lines (…), plus 2 unpriced: stepper,
// SHT40-AD1B-R2 (C2909890); …".
function costTextRaw(c) {
	// Printed lines priced from a listed filament spool count too (BRI-144).
	const printed = c.lines.filter((l) => l.source === "filament" && l.lineUsd !== null).length
	const n = c.verified + c.listed + printed
	const how = [c.verified ? `${c.verified} checked on the shops' pages` : "", c.listed ? `${c.listed} from the catalog's listed prices` : "", printed ? `${printed} printed, from a listed filament spool` : ""].filter(Boolean).join(", ")
	const head = c.totalUsd === null ? "no price for any line" : `${usd(c.totalUsd)} for ${n} of ${c.lines.length} lines (${how}${c.estimated ? `; ${c.estimated} at an estimated exchange rate` : ""})`
	// Each unpriced line by what it is: a bought part by its item ("stepper"), a board part by its MPN and LCSC number
	// ("SHT40-AD1B-R2 (C2909890)"), never the bare "board part" for all of them (lead-2, 7 Dec 2026).
	// The board generator's support parts not in the total are an unpriced entry of the cost's own data (cost.ts
	// supportUnpriced); a cost saved before that marker gets it here from its support status.
	const unpriced = withSupportMarker(c)
	const un = unpriced.length ? `, plus ${unpriced.length} unpriced: ${[...new Set(unpriced.map(unpricedName))].join(", ")}` : ""
	// Lines dear for their kind (robot-parts.ts linePrice outlier), named next to the total they are in.
	const dear = c.lines.filter((l) => l.outlier && typeof l.lineUsd === "number")
	const odd = dear.length ? `; ${dear.length} price${dear.length === 1 ? "" : "s"} an outlier for ${dear.length === 1 ? "its" : "their"} kind, in the total: ${dear.map((l) => `${l.item} ${usd(l.lineUsd)}`).join(", ")} (a local hardware shop sells these for cents)` : ""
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
	// Shop prices are the goods only (lead-6's BRI-147 audit M1: a shop abroad adds postage and import VAT/duty, which on
	// cheap parts can exceed them): said beside every total that has bought lines, naming their shops.
	const shops = [...new Set(priced.filter((l) => costGroup(l) !== "fees" && l.supplier).map((l) => l.supplier))].sort()
	// Not a landed cost: a buyer outside the shop's country pays import VAT and duty on top (lead-2, lead-6, 8 Dec 2026).
	const ship = shops.length ? `; not a landed cost: shipping, import VAT and duty not included (parts from ${shops.join(", ")})` : ""
	return `${head}${split}${un}${odd}${fab}; ${c.live ? `checked ${c.checkedAt.slice(0, 10)}` : "listed prices, not checked live"}${tax}${fx}${ship}`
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
// An unpriced line's name in the total's "plus N unpriced: …": a board part's MPN (with its LCSC number), else its item.
export const unpricedName = (u) => (u.item === SUPPORT_UNPRICED || u.gap ? `${u.item} ${u.why}` : isBoardLine(u) && u.mpn ? u.mpn : u.item)

// The board generator's support parts while they are not in the total: an unpriced entry of their own in cost.unpriced, so
// a short total can't pass for a full one wherever completeness is judged (its count, a report, an MCP client; lead-6's
// audit of a62edd94, 9 Dec 2026). "pending": the run's board isn't built yet; "unbuilt": the run's folder has no
// fab/bom.csv (its board didn't build).
export const SUPPORT_UNPRICED = "board support parts"
export const SUPPORT_WHY = { pending: "not counted until the board is built (no fab BOM yet)", unbuilt: "not counted: the board didn't build (no fab BOM)" }
export const supportUnpriced = (status) => ({ item: SUPPORT_UNPRICED, mpn: "", why: SUPPORT_WHY[status] })
// The cost's unpriced entries with the support marker its status asks for (a cost saved before the marker has none).
export function withSupportMarker(c) {
	const rest = (c.unpriced ?? []).filter((u) => u.item !== SUPPORT_UNPRICED)
	return SUPPORT_WHY[c.support] ? [...rest, supportUnpriced(c.support)] : rest
}
export const costGroup = (l) => (isBoardLine(l) ? "board" : l.supplier === "JLCPCB" ? "fees" : "bought")

// One bought line in words, for the list under the total: "motor lead ×2: $1.41 (tax not stated)", or
// "motor ×2: unpriced, the shop states no price". The listed lines add up to the total, line by line.
const SHOP_SYMBOL = { EUR: "€", GBP: "£", USD: "$" }
// rates (the cost's, optional): a line converted from another currency states the shop's sum, the rate and its date
// ("€55.50 at 1.0827 USD/EUR, ECB 2026-12-03, an estimate"; lead-2, 8 Dec 2026).
function costLineTextRaw(l, rates) {
	const what = isBoardLine(l) ? `${l.mpn} ×${l.qty}` : l.supplier === "JLCPCB" ? l.item : `${l.item} ×${l.qty}`
	// A held shop's reason starts with "unpriced:" itself (src/tools/shop-terms.ts): said once, not "unpriced, unpriced: …".
	// A board part LCSC no longer lists: what to do comes with it (JLCPCB places only what LCSC sells).
	const gone = isBoardLine(l) && /^not listed at LCSC/.test(l.why ?? "") ? ". JLCPCB can't place it: swap it for an orderable part before you order" : ""
	if (l.lineUsd === null || l.lineUsd === undefined) return `${what}: unpriced, ${(l.why ?? "no price").replace(/^unpriced:\s*/, "")}${gone}`
	const tax = l.vat === "inc" ? (l.vatNote ?? "incl. VAT") : l.vat === "ex" ? "before VAT/sales tax" : "tax not stated"
	const sp = l.shopPrice
	const conv = l.estimatedRate && sp && l.rate
		? `, ${SHOP_SYMBOL[sp.currency] ?? ""}${(Math.round(sp.price * (l.packs ?? 1) * 100) / 100).toFixed(2)}${SHOP_SYMBOL[sp.currency] ? "" : ` ${sp.currency}`} at ${l.rate} USD/${sp.currency}${rates ? `, ${rates.source.startsWith("ECB") ? "ECB" : "ECB via the fallback table"} ${rates.date}` : ""}, an estimate`
		: l.estimatedRate ? ", estimated rate" : ""
	// Priced but not buyable now (out of stock, back-ordered, discontinued): said on the line, not only in the checks.
	const stock = ["out of stock", "backorder", "discontinued"].includes(l.status) ? `; ${l.status} at ${l.supplier ?? "its shop"}` : ""
	// A board part's stock in words with its read's date (board-cost.ts stockWords), so "fewer than the 10 needed" and
	// how old the read is show on the card too (9 Dec Studio walk); a line never read says nothing.
	const read = isBoardLine(l) && /, read \d{4}-\d{2}-\d{2}/.test(l.status ?? "") ? `; ${l.status}${restockWords(l.status) ? `; ${restockWords(l.status)}` : ""}` : ""
	// The shop refused today's check of its page (offers.ts, refused-hosts.ts): the price is its listed one.
	const refused = l.refused ? `; ${l.supplier ?? "the shop"} refused today's check of its page (${l.refused}): check the price there before you buy` : ""
	const bom = l.bomNote ? `; ${l.bomNote}` : ""
	// When the shop sends it (lead-2, 9 Dec 2026): next to the price, so the user sees why this listing was picked.
	const delivery = l.delivery ? `; ${l.delivery}` : ""
	const passed = passedOverText(l)
	// Dear for its kind (lead-2, 9 Dec 2026: "show it, flagged"): next to the price, kept in the total.
	const outlier = l.outlier && typeof l.lineUsd === "number" ? `; ${l.outlier}` : ""
	return `${what}: ${usd(l.lineUsd)} (${tax}${l.status === "estimate" ? ", estimate" : l.source === "live" ? "" : ", listed"}${conv}${outlier}${stock}${delivery}${passed ? `; ${passed}` : ""}${read}${refused}${bom})`
}

// The cheaper listing of the same part passed over as unavailable (robot-parts.ts withPassedOver), with the gap; both are
// the shops' listed prices, neither a landed cost (lead-2, 9 Dec 2026). "" when there's none.
export function passedOverText(l) {
	const p = l.passedOver
	if (!p || typeof l.lineUsd !== "number") return ""
	const tax = (v) => (v === "inc" ? "incl. VAT" : v === "ex" ? "ex VAT" : "tax not stated")
	// Like with like only (lead-2, 9 Dec 2026): both sides ex VAT, an assumed rate said; else no number at all.
	if (typeof p.gapUsd !== "number") return `also listed at ${p.supplier}: ${usd(p.lineUsd)} (${tax(p.vat)}), ${p.status} there on ${p.checked}; not comparable: ${p.notComparable ?? "one price includes VAT"}`
	const theirs = p.vat === "inc" && typeof p.exUsd === "number" ? `${usd(p.exUsd)} ex VAT (${usd(p.lineUsd)} incl. VAT)` : `${usd(p.lineUsd)} ex VAT`
	return `cheaper at ${p.supplier}: ${theirs}, but ${p.status} there on ${p.checked}: ${usd(p.gapUsd)} more here, both ex VAT${p.assumed ? ` (${p.assumed})` : ""}; listed prices, not landed costs`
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

// The cost a page shows: the build guide's (the run's cost with its fab BOM taken in, cost.ts runCost) when it is for the
// contract's revision, else the contract's own; so the parts card and the guide never give two totals (lead-2, 9 Dec 2026).
export function shownCost(contract, guide) {
	return guide?.cost && guide.revision === contract?.revision ? guide.cost : (contract?.values?.cost ?? null)
}

// What the card, the report and the buy list show, in a buyer's words: a reason that names a catalog file says "the
// catalog" (catalogWords; rover-1 walk, 10 Dec 2026).
export function costText(c) { return catalogWords(costTextRaw(c)) }
export function costLineText(l, rates) { return catalogWords(costLineTextRaw(l, rates)) }
