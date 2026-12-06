// The design's cost (BRI-141, the user: "Those pricings should be correct, very robustly. IT is very important to be
// right"; "that must be done by the oposum agent, mandatorily"; "not done after job is done. It should be important
// piece of the puzzle"). A contract field the parts agent owns: it proposes `cost` and code fills every number from the
// bought lines the design has now (the catalog's links, the shop's page in a live run, the line math in robot-parts.ts),
// so no model ever types a price. The checks below hold the run until the cost is current for the design and sound:
// a design whose parts changed, a line whose sum doesn't add up, a price outside its kind's range, a part that can't be
// bought or a total over the brief's budget wakes its owner mid-run, like any other violation.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import type { AgentRole, FieldName } from "../contract/types.ts"
import { loadMechCatalog, type MechCatalog } from "../mechanics/catalog.ts"
import { pickOptions } from "../cnc/parts-list.ts"
import { currentRates, type Rates } from "./fx.ts"
import { boardBasisKey, boardCostLines, boardLines, boardPartGroups, boardPrices, orderOf, SUPPORT_ITEM, supportLines } from "./board-cost.ts"
import { checkRobotParts, lineUsdOf, listedUnavailable, robotPartLines, USD_PER, type BuyLink, type RobotPartCheck, type RobotPartLine } from "./robot-parts.ts"

export interface CostLine {
	item: string
	mpn: string
	qty: number
	packs: number
	cutMm?: number
	supplier: string | null
	url: string | null
	shopPrice: { price: number; currency: string } | null // one pack's (or cut piece's) price as the shop states it
	unitUsd: number | null
	lineUsd: number | null // null: unpriced (why says why)
	source: "live" | "listed" | "filament" | "none" // filament: a printed part, priced from its filament's listed spool
	estimatedRate: boolean
	rate?: number // USD per unit of the shop's currency it was converted at (an estimate unless USD)
	vat?: "inc" | "ex" // the price's tax basis (absent: the shop doesn't say)
	vatAdded?: { country: string; rate: number } // the buyer's VAT added (a shop in their own country, ex VAT)
	basis: string // how lineUsd was computed
	status: string // the shop's stock answer, or "not checked"
	why?: string // why this choice, or why it's unpriced or untrusted
	// A printed part (BRI-144, shared with cad): made "printed", its mpn the catalog's filament entry, shopPrice that
	// filament's spool price, and lineUsd = spool price x grams / spoolG at its rate (checked to the cent like a bought line).
	recheck?: string // live and listed prices differ by more than 5 %: re-check the page (a warning)
	made?: "bought" | "printed" // absent: bought
	material?: string // e.g. "PETG", "ASA"
	grams?: number
	spoolG?: number // the filament listing's spool weight the price is for
	printHours?: number
	alternative?: { made: "bought" | "printed"; lineUsd: number | null; basis: string; mpn?: string }
}

export interface Cost {
	basis: string // the bought lines it was priced for (costBasis): a design that changed them makes it stale
	live: boolean // the shops' own pages were asked (else the catalog's dated listed prices)
	checkedAt: string // ISO time
	lines: CostLine[]
	totalUsd: number | null // the priced lines' sum, to the cent
	verified: number // lines priced from the shop's page
	listed: number // lines priced from the catalog's listed price
	estimated: number // priced lines converted at an estimated exchange rate
	unpriced: { item: string; mpn: string; why: string }[]
	rates?: { date: string; source: Rates["source"] } // the exchange rates it converted at (tools/fx.ts)
	printed?: { grams: number; hours: number; usd: number } // the printed lines' sums (BRI-144)
	allBoughtUsd?: number | null // the total with every printed line bought instead ("No printer? Buy these instead (+$X)")
	// The board generator's support parts (fab BOM): "pending" until a board is built, then "priced" with their lines.
	support?: "pending" | "priced"
}

const ROOT = resolve(import.meta.dirname, "../..")
let boardParts: unknown[] | null = null
const BOARD_PARTS = (): unknown[] => (boardParts ??= JSON.parse(readFileSync(join(ROOT, "catalog/parts.json"), "utf8")) as unknown[])
const r2 = (n: number) => Math.round(n * 100) / 100
const withVat = (usd: number, added?: { rate: number }) => (added ? r2(usd * (1 + added.rate)) : usd)
const MACHINE = (c: ContractSnapshot) => Boolean(c.values.mechanics || c.values.arm || c.values.cnc)

// What a cost was priced for: each bought line's item, part, count and cut. Prices aren't in it (a live price moving
// isn't the design changing).
export function costBasis(lines: RobotPartLine[], s?: ContractSnapshot): string {
	// The board's parts and size too (board-cost.ts): the cost is the design's whole cost.
	const key = [...lines.map((l) => `${l.item}|${l.mpn}|${l.qty}|${l.cutMm ?? ""}`), ...(s ? [boardBasisKey(s)] : [])].join("\n")
	return createHash("sha256").update(key).digest("hex").slice(0, 16)
}

function costLine(c: RobotPartCheck): CostLine {
	const priced = c.lineUsd !== null
	return {
		item: c.item,
		mpn: c.mpn,
		qty: c.qty,
		packs: c.packs,
		...(c.cutMm ? { cutMm: c.cutMm } : {}),
		supplier: c.supplier,
		url: c.url,
		shopPrice: priced ? (c.shopPrice ?? (c.unitUsd !== null ? { price: c.unitUsd, currency: "USD" } : null)) : null,
		unitUsd: priced ? c.unitUsd : null,
		lineUsd: c.lineUsd,
		source: priced ? (c.priceSource ?? "live") : "none",
		estimatedRate: priced && Boolean(c.estimatedRate),
		...(priced && c.shopPrice && currentRates().usdPer[c.shopPrice.currency] !== undefined ? { rate: currentRates().usdPer[c.shopPrice.currency] } : {}),
		basis: c.priceBasis ?? (priced ? "" : "no price"),
		...(priced && c.vat ? { vat: c.vat } : {}),
		...(c.recheck ? { recheck: c.recheck } : {}),
		...(priced && c.vatAdded ? { vatAdded: c.vatAdded } : {}),
		status: c.status,
		...(!priced || c.priceProblem ? { why: c.priceProblem ?? (c.url ? "the shop states no price" : "no shop in the catalog") } : {}),
	}
}

// The design's cost now: every design with parts has one (lead-2, 5 Dec: the user ruled pricing mandatory in every design
// run), a bare board's too (its LCSC parts and JLCPCB's fees). Null only for a design with no parts at all yet.
export async function priceDesign(s: ContractSnapshot, opts: { live: boolean; fetch?: typeof fetch; now?: () => Date; cat?: MechCatalog; gentle?: boolean }): Promise<Cost | null> {
	const lines = robotPartLines(s, opts.cat ?? loadMechCatalog(ROOT))
	if (!lines.length && !boardPartGroups(s).length) return null
	const r = lines.length ? await checkRobotParts(lines, { live: opts.live, fetch: opts.fetch, now: opts.now, gentle: opts.gentle }) : { lines: [] as RobotPartCheck[] }
	// The bought parts, then the circuit board's parts and JLCPCB's fees (lead-2, 4 Dec: the design's whole cost).
	return assembleCost(s, lines, [...r.lines.map(costLine), ...(await boardCostLines(s, { live: opts.live, fetch: opts.fetch }))], opts.live, opts.now)
}

// A bare board's cost from the dated listing, synchronously (no bought parts, no network): what a settled bare board's
// contract holds after its parts agent priced it offline (the test fixture's, so tests of other rules see a priced design).
export function priceBoardListed(s: ContractSnapshot, now?: () => Date): Cost | null {
	if (MACHINE(s) || !boardPartGroups(s).length) return null
	return assembleCost(s, [], boardLines(s, null), false, now)
}

function assembleCost(s: ContractSnapshot, lines: RobotPartLine[], cl: CostLine[], live: boolean, now?: () => Date): Cost {
	const priced = cl.filter((l) => l.lineUsd !== null)
	return {
		basis: costBasis(lines, s),
		live,
		checkedAt: (now ?? (() => new Date()))().toISOString(),
		lines: cl,
		totalUsd: priced.length ? r2(priced.reduce((n, l) => n + l.lineUsd!, 0)) : null,
		verified: priced.filter((l) => l.source === "live").length,
		listed: priced.filter((l) => l.source === "listed").length,
		estimated: priced.filter((l) => l.estimatedRate).length,
		unpriced: cl.filter((l) => l.lineUsd === null).map((l) => ({ item: l.item, mpn: l.mpn, why: l.why ?? "no price" })),
		rates: { date: currentRates().date, source: currentRates().source },
		...(cl.some((l) => l.supplier === "JLCPCB assembly") ? { support: "pending" as const } : {}),
	}
}

// The cost with the board generator's support parts from a built board's fab BOM (for the guide and the Ready chapter,
// which have the run's folder): the lines added and the sums redone. Unchanged without a fab BOM or board lines.
export function withSupportParts(c: Cost, s: ContractSnapshot, fabBom: string): Cost {
	if (c.support !== "pending") return c
	const extra = supportLines(s, fabBom)
	if (!extra) return c
	const lines = [...c.lines, ...extra]
	const priced = lines.filter((l) => l.lineUsd !== null)
	return {
		...c,
		lines,
		totalUsd: priced.length ? r2(priced.reduce((n, l) => n + l.lineUsd!, 0)) : null,
		listed: c.listed + extra.filter((l) => l.lineUsd !== null).length,
		unpriced: [...c.unpriced, ...extra.filter((l) => l.lineUsd === null).map((l) => ({ item: l.item, mpn: l.mpn, why: l.why ?? "no price" }))],
		support: "priced",
	}
}

// "$421.03 for 22 of 25 lines (22 from the catalog's listed prices; 16 at an estimated exchange rate), plus 3
// unpriced: stepper, hotend, power brick; checked 2026-12-04" (or "listed prices, not checked live").
// In words: src/timeline/cost-words.js, shared with the run report and Studio's page.
export { costText } from "../timeline/cost-words.js"

export function costShapeError(v: unknown): string | null {
	const shape = "cost is written by code: propose it with any value (e.g. {}) and the contract tools price the design's bought parts"
	if (typeof v !== "object" || v === null) return shape
	const c = v as Partial<Cost>
	const ok =
		typeof c.basis === "string" &&
		typeof c.live === "boolean" &&
		typeof c.checkedAt === "string" &&
		Array.isArray(c.lines) &&
		c.lines.every((l) => typeof l?.item === "string" && typeof l.mpn === "string" && Number.isFinite(l.qty) && Number.isFinite(l.packs) && (l.lineUsd === null || Number.isFinite(l.lineUsd))) &&
		(c.totalUsd === null || Number.isFinite(c.totalUsd)) &&
		Array.isArray(c.unpriced)
	return ok ? null : shape
}

export type CostViolationKind = "cost-stale" | "price-math" | "price-listing" | "price-outlier" | "price-unavailable" | "over-budget" | "part-pick" | "supply-choice" | "supply-terminal" | "price-recheck"
export interface CostViolation {
	kind: CostViolationKind
	message: string
	fields: FieldName[]
	affects: AgentRole[]
	severity?: "warn" // reported, never holds the design (nothing an agent can change fixes it)
}

// A live price older than this is stale: shops change prices and stock (the cost is re-checked, not trusted).
export const COST_MAX_AGE_MS = 24 * 3600 * 1000
const FIX_COST = "propose_contract_change with field cost (any value, e.g. {}): the contract tools price the design's bought parts in code"

// What the enclosed supply saves against the desktop brick (BRI-141 phase 2b), from the catalog's listed prices: the
// brick's line against the supply's, its inlet, fuses and earth lugs. null: either side has a line without a listed price.
const POWER_ITEMS = new Set(["power brick", "power supply", "mains inlet", "mains fuse", "earth lug"])
export function supplySavingUsd(c: ContractSnapshot, cat: MechCatalog): number | null {
	const m = c.values.cnc
	if (!m) return null
	const side = (kind: "dc-brick" | "enclosed-psu"): number | null => {
		const lines = robotPartLines({ ...c, values: { ...c.values, cnc: { ...m, input: { ...m.input, kind } } } } as ContractSnapshot, cat).filter((l) => POWER_ITEMS.has(l.item))
		let usd = 0
		for (const l of lines) {
			const b = l.buy.find((x) => x.listed && !listedUnavailable(x)) ?? l.buy.find((x) => x.listed)
			const rate = b?.listed ? USD_PER[b.listed.currency] : undefined
			if (!b?.listed || rate === undefined) return null
			usd += lineUsdOf(b.listed.price, l.packs, rate)
		}
		return lines.length ? usd : null
	}
	const brick = side("dc-brick"), psu = side("enclosed-psu")
	return brick === null || psu === null ? null : r2(brick - psu)
}
// The brief allows the enclosed supply: it says the builder wires mains, or asks for the cheapest build.
export const MAINS_OK = /\bmains\b|\bcheapest\b|\blowest[- ]cost\b|as cheap as possible/i

export function costChecks(c: ContractSnapshot, opts: { cat?: MechCatalog; now?: () => Date } = {}): CostViolation[] {
	// Every design with parts, a bare board's too (lead-2, 5 Dec: pricing is mandatory in every design run).
	const cat = opts.cat ?? loadMechCatalog(ROOT)
	const lines = MACHINE(c) ? robotPartLines(c, cat) : []
	const boardParts = boardPartGroups(c).length
	if (!lines.length && !boardParts) return []
	const cost = c.values.cost
	const v: CostViolation[] = []
	// The mechanics agent's picks the parts list couldn't take (cnc.partPicks): said, so it doesn't count on them.
	for (const l of lines as (RobotPartLine & { pickRefused?: string })[])
		if (l.pickRefused) v.push({ kind: "part-pick", message: `cnc.partPicks["${l.item}"]: ${l.pickRefused}, so the list keeps ${l.mpn}. Pick a catalog part that meets the design, or drop the pick`, fields: ["cnc"], affects: ["mechanics"] })
	const parts = (kind: CostViolationKind, message: string, affects: AgentRole[] = ["parts"]): void => void v.push({ kind, message, fields: ["cost"], affects })
	// The enclosed supply only when the brief allows it: it says the builder wires mains, asks for the cheapest build, or
	// its budget needs the saving (the user's "Offer both": the brick stays the default).
	const budget = c.values.requirements?.budgetUsd
	if (c.values.cnc?.input.kind === "enclosed-psu" && !MAINS_OK.test(c.values.requirements?.summary ?? "")) {
		const saving = supplySavingUsd(c, cat)
		const total = cost?.totalUsd ?? null
		const needed = budget !== undefined && total !== null && saving !== null && total + saving > budget
		if (!needed)
			v.push({
				kind: "supply-choice",
				message: `cnc.input is an enclosed supply, whose mains side the builder wires, but the brief doesn't say the builder wires mains or asks for the cheapest build${budget !== undefined ? `, and the desktop brick fits its $${budget.toFixed(2)} budget${total === null ? " (as far as is priced)" : ""}` : ""}: use kind "dc-brick" (the default)`,
				fields: ["cnc"],
				affects: ["mechanics"],
			})
	}
	if (!cost) {
		parts("cost-stale", `the design has ${[boardParts ? `${boardParts} board parts` : "", lines.length ? `${lines.length} bought parts` : ""].filter(Boolean).join(" and ")} and no cost yet: ${FIX_COST}`)
		return v
	}
	if (cost.basis !== costBasis(lines, c)) {
		parts("cost-stale", `the cost was priced for other bought parts than the design has now (its parts changed since): ${FIX_COST}`)
		return v
	}
	const now = (opts.now ?? (() => new Date()))().getTime()
	if (cost.live && now - Date.parse(cost.checkedAt) > COST_MAX_AGE_MS) parts("cost-stale", `the shops were asked ${cost.checkedAt.slice(0, 16).replace("T", " ")} UTC, over a day ago: ${FIX_COST}`)

	// The sums, to the cent: each line the shop's price per pack (or cut piece) × packs, at its rate; the total the lines'.
	for (const l of cost.lines) {
		if (l.lineUsd === null) continue
		const shop = l.shopPrice
		const rate = shop ? (l.rate ?? (shop.currency === "USD" ? 1 : undefined)) : undefined
		if (!shop || rate === undefined) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} with no shop price or rate behind it: ${FIX_COST}`)
		else if (l.made === "printed") {
			const want = l.grams && l.spoolG ? r2(r2((shop.price * l.grams) / l.spoolG) * rate) : null
			if (l.lineUsd !== want) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} isn't ${l.grams ?? "?"} g of a ${l.spoolG ?? "?"} g spool at ${shop.price} ${shop.currency}${want === null ? "" : ` ($${want.toFixed(2)})`}: ${FIX_COST}`)
		} else if (l.lineUsd !== withVat(lineUsdOf(shop.price, l.packs, rate), l.vatAdded)) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} isn't ${l.packs} × ${shop.price} ${shop.currency} at ${rate}: $${lineUsdOf(shop.price, l.packs, rate).toFixed(2)}: ${FIX_COST}`)
	}
	const sum = r2(cost.lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0))
	const anyPriced = cost.lines.some((l) => l.lineUsd !== null)
	if ((anyPriced ? sum : null) !== cost.totalUsd) parts("price-math", `the total $${cost.totalUsd?.toFixed(2) ?? "none"} isn't its lines' sum $${sum.toFixed(2)}: ${FIX_COST}`)

	// Each priced line's shop sells the catalog's part: the link is one of the part's own, naming its maker and part
	// (or the standard a generic part meets).
	const entries = Object.values(cat).flatMap((x) => (Array.isArray(x) ? (x as { mpn?: string; maker?: string; part?: string; standard?: string; buy?: BuyLink[] }[]) : []))
	// The board's lines: each a part the design's board has, at JLCPCB's page for it; a listed price is the dated
	// listing's (catalog/board-prices.json). The fee lines are jlcEstimate's, from JLCPCB's published prices.
	const boardLcsc = new Set(boardPartGroups(c).map((p) => p.lcsc))
	const listedBoard = boardPrices().parts
	for (const l of cost.lines) {
		if (l.supplier !== "JLCPCB assembly" || l.lineUsd === null) continue
		const lcsc = /\((C\d+)\)$/.exec(l.mpn)?.[1]
		if (!lcsc || (!boardLcsc.has(lcsc) && l.item !== SUPPORT_ITEM) || l.url !== `https://jlcpcb.com/partdetail/${lcsc}`) parts("price-listing", `${l.item} (${l.mpn}) isn't one of the board's parts at its JLCPCB page: ${FIX_COST}`)
		else if (l.source === "listed") {
			const want = listedBoard[lcsc] ? orderOf(listedBoard[lcsc], 0).count <= l.qty ? orderOf(listedBoard[lcsc], l.qty - listedBoard[lcsc].attrition) : null : null
			if (!want || want.count !== l.qty || want.unitUsd !== l.unitUsd) parts("price-listing", `${l.item} (${l.mpn}): ${l.qty} at $${l.unitUsd} isn't the dated JLCPCB listing's order (${want ? `${want.count} at $${want.unitUsd}` : "none"}): ${FIX_COST}`)
		}
	}
	for (const l of cost.lines) {
		if (l.lineUsd === null || !l.url || l.supplier === "JLCPCB assembly" || l.supplier === "JLCPCB") continue
		// A cut part's line names its cut after the catalog's mpn ("…, cut to 400 mm").
		const e = entries.find((x) => x.mpn === l.mpn || (x.mpn && l.mpn.startsWith(`${x.mpn}, `)))
		const link = e?.buy?.find((b) => b.url === l.url)
		if (!e || !link) {
			parts("price-listing", `${l.item} (${l.mpn}) is priced at ${l.url}, which isn't one of the catalog's links for it: ${FIX_COST}`)
			continue
		}
		const L = (link as BuyLink & { listing?: { maker?: string; part?: string; standard?: string } }).listing
		if (L && (e.standard ? L.standard !== e.standard : L.maker !== e.maker || L.part !== e.part))
			v.push({ kind: "price-listing", message: `${l.item} (${l.mpn}): ${link.supplier}'s listing is ${L.maker} ${L.part ?? L.standard}, not the part chosen; the catalog's link is wrong (fix catalog/mechanics.json)`, fields: ["cost"], affects: [] })
	}

	// A price outside its kind's range (price-bounds.ts) left the line out of the total: another part, or another shop.
	for (const l of cost.lines) if (l.why && /is outside \$/.test(l.why)) v.push({ kind: "price-outlier", message: `${l.item} (${l.mpn}): ${l.why}. Pick another part for it (cnc.partPicks / the mechanics field) or check the listing`, fields: ["cost", c.values.cnc ? "cnc" : "mechanics"], affects: ["mechanics"] })

	// A part that can't be bought now: the mechanics agent picks another when the catalog has one that meets the design;
	// with none, it is reported (order it when it's back) and doesn't hold the run, which no agent could then settle.
	for (const l of cost.lines) {
		if (l.status !== "discontinued" && l.status !== "out of stock" && l.status !== "backorder") continue
		const others = c.values.cnc ? pickOptions(c, cat, l.item).filter((o) => !l.mpn.startsWith(o.mpn)) : []
		const at = `${l.item} (${l.mpn}) is ${l.status} at ${l.supplier ?? "its shop"}`
		if (others.length) v.push({ kind: "price-unavailable", message: `${at}: pick another part that meets the design (cnc.partPicks: ${others.slice(0, 3).map((o) => o.mpn).join("; ")}), then the cost is priced again`, fields: ["cost", "cnc"], affects: ["mechanics"] })
		else v.push({ kind: "price-unavailable", message: `${at}, and no other catalog part meets the design: order it when it's back, or add a part to catalog/mechanics.json`, fields: ["cost"], affects: [], severity: "warn" })
	}

	// An enclosed supply's +V/-V wires go to a screw terminal on the board: its input connector (a VIN pin) must be the
	// catalog's screw terminal, not the brick's plug header or barrel jack (the scripted printer's J2 is the DLL-5566-6A).
	if (c.values.cnc?.input.kind === "enclosed-psu") {
		const jack = (c.values.parts ?? []).find((p) => p.role === "connector" && p.pins.includes("VIN"))
		const screw = (BOARD_PARTS() as { mpn: string; terminal?: string; ratedA?: number }[]).filter((p) => p.terminal === "screw" && (p.ratedA ?? 0) >= (c.values.cnc?.input.amps ?? Infinity))
		if (jack && screw.length && !screw.some((p) => p.mpn === jack.mpn))
			v.push({ kind: "supply-terminal", message: `the enclosed supply's wires need a screw terminal as the board's input: ${jack.ref} is ${jack.mpn}; make it ${screw[0].mpn} (pins VIN, GND; nets VIN VMOT, GND GND)`, fields: ["parts"], affects: ["parts"] })
	}

	// A live price far from the listed one: kept, said, never holding the run (the catalog's listing is re-checked by hand).
	for (const l of cost.lines) if (l.recheck) v.push({ kind: "price-recheck", message: `${l.item} (${l.mpn}) at ${l.supplier ?? "its shop"}: ${l.recheck}`, fields: ["cost"], affects: [], severity: "warn" })

	// Over the brief's budget: the dearest lines first (where a cheaper part saves most), and the enclosed supply's saving.
	if (budget && cost.totalUsd !== null && cost.totalUsd > budget) {
		const saving = c.values.cnc?.input.kind === "dc-brick" ? supplySavingUsd(c, cat) : null
		const psu = saving !== null && saving > 0 ? ` An enclosed 24 V supply instead of the desktop brick (cnc.input.kind "enclosed-psu") saves about $${saving.toFixed(2)}, but the builder wires its mains side (a fused, switched inlet, the frame earthed).` : ""
		const top = cost.lines.filter((l) => l.lineUsd !== null).sort((a, b) => b.lineUsd! - a.lineUsd!).slice(0, 4)
		v.push({
			kind: "over-budget",
			message: `the design comes to $${cost.totalUsd.toFixed(2)} (board, its JLCPCB fees and the bought parts), over the brief's $${budget.toFixed(2)} by $${(cost.totalUsd - budget).toFixed(2)}${cost.unpriced.length ? ` (and ${cost.unpriced.length} lines unpriced)` : ""}. The dearest: ${top.map((l) => `${l.item} ${l.mpn} $${l.lineUsd!.toFixed(2)}`).join(", ")}. Pick cheaper parts that still meet the design (cnc.partPicks / the mechanics field), or the architect raises the budget with the engineer`,
			fields: ["cost", "requirements", c.values.cnc ? "cnc" : "mechanics"],
			affects: ["mechanics"],
		})
	}
	return v
}
