// The design's cost (BRI-141, the user: "Those pricings should be correct, very robustly. IT is very important to be
// right"; "that must be done by the oposum agent, mandatorily"; "not done after job is done. It should be important
// piece of the puzzle"). A contract field the parts agent owns: it proposes `cost` and code fills every number from the
// bought lines the design has now (the catalog's links, the shop's page in a live run, the line math in robot-parts.ts),
// so no model ever types a price. The checks below hold the run until the cost is current for the design and sound:
// a design whose parts changed, a line whose sum doesn't add up, a price outside its kind's range, a part that can't be
// bought or a total over the brief's budget wakes its owner mid-run, like any other violation.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { ContractSnapshot, Part } from "../contract/types.ts"
import { brickJackFor } from "../cnc/wiring-auto.ts"
import type { AgentRole, FieldName } from "../contract/types.ts"
import { loadMechCatalog, type MechCatalog } from "../mechanics/catalog.ts"
import { cncPartLines, FILAMENT_MM, pickOptions } from "../cnc/parts-list.ts"
import { DEFAULT_REPEAT_MM, machinePrintedParts, toolMmOf } from "../printer/printed-parts.ts"
import { currentRates, type Rates } from "./fx.ts"
import { boardBasisKey, boardCostLines, boardLines, boardPartGroups, boardPrices, fabBomMismatch, mergeFabRefs, orderOf, PART_URL, SUPPORT_ITEM, supportLines } from "./board-cost.ts"
import { lcscListedPrice } from "./lcsc-read.ts"
import { isBoardLine, supportUnpriced, SUPPORT_UNPRICED } from "../timeline/cost-words.js"
import { EU, type ShipFact } from "./buyer.ts"
import type { Lifecycle } from "../contract/part-unverified.ts"
import { checkRobotParts, lineUsdOf, listedUnavailable, partGaps, robotPartLines, unpricedWhy, USD_PER, VAT_RATES, type BuyLink, type PassedOver, type RobotPartCheck, type RobotPartLine } from "./robot-parts.ts"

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
	// A VAT-inclusive EU price: its VAT and the price without it, which a buyer outside the EU pays (exportVatNote).
	vatNote?: string
	// The fab BOM names this design part by other references than the contract's: not merged (board-cost.ts mergeFabRefs).
	bomNote?: string
	basis: string // how lineUsd was computed
	status: string // the shop's stock answer, or "not checked"
	refused?: string // the shop refused this run's check of its page (401, 403, 429 or a bot check): its reason, e.g. "HTTP 403"
	why?: string // why this choice, or why it's unpriced or untrusted
	// What to ask for at any shop, and what to check on its listing (the catalog's orderSpec): the order checklist prints it
	// for a part bought elsewhere (lead-5, 8 Dec 2026).
	orderSpec?: string
	// The chosen shop's delivery to the buyer's country (buyer.ts shipFact: catalog/shops.json, read from the shop's own page):
	// the order checklist prints its text (lead-5, 8 Dec 2026). Never in the total.
	ship?: ShipFact
	// When the chosen shop sends it, in its words with the read's date (robot-parts.ts deliveryWords): shown next to the price.
	delivery?: string
	// A cheaper listing of the same part, passed over as unavailable (robot-parts.ts withPassedOver): said with the gap.
	passedOver?: PassedOver
	// Dear for its kind (robot-parts.ts linePrice): said on the line and in the summary, kept in the total.
	outlier?: string
	// The maker's lifecycle mark on a board part (catalog/parts.json lifecycle): the order checklist says it before payment.
	lifecycle?: Lifecycle
	// A printed part (BRI-144, shared with cad): made "printed", its mpn the catalog's filament entry, shopPrice that
	// filament's spool price, and lineUsd = spool price x grams / spoolG at its rate (checked to the cent like a bought line).
	recheck?: string // live and listed prices differ by more than 5 %: re-check the page (a warning)
	made?: "bought" | "printed" // absent: bought
	material?: string // e.g. "PETG", "ASA"
	grams?: number
	spoolG?: number // the filament listing's spool weight the price is for
	printHours?: number
	alternative?: { made: "bought" | "printed"; lineUsd: number | null; basis: string; mpn?: string }
	spoolRest?: boolean // the rest of a material's whole spools (its parts' lines plus this make the spools' price)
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
	unpriced: { item: string; mpn: string; why: string; gap?: true }[]
	rates?: { date: string; source: Rates["source"] } // the exchange rates it converted at (tools/fx.ts)
	printed?: { grams: number; hours: number; usd: number; printOnly: string[] } // the printed lines' sums (BRI-144), whole spools; printOnly: parts with no bought equivalent
	allBoughtUsd?: number | null // the total with every printed part bought instead ("No printer? Buy these instead (+$X)"); null while one has no bought equivalent or price
	// The board generator's support parts (fab BOM): "pending" until a board is built, then "priced" with their lines;
	// "unbuilt": the run's folder has no fab/bom.csv (its board didn't build), so they are not in the total, and the total
	// counts them with the unpriced lines (lead-2, 9 Dec 2026: a short total can't pass for a full one).
	support?: "pending" | "priced" | "unbuilt"
	// Which design the total belongs to (lead-2, 10 Dec 2026: "The user should never have to wonder which design a total
	// belongs to"): the contract revision it priced, and the built board revision and size whose fab BOM it counted.
	pricedFrom?: PricedFrom
}
export interface PricedFrom {
	revision: number
	board?: { rev: number; widthMm: number | null; heightMm: number | null }
}

// The board revision a fab BOM belongs to: its path (…/board/rev-13/fab/bom.csv → 13), else the fab package's own
// README.txt beside it ("Oposum fab package: board revision 13, …", the run's top-level fab/ copy), or null.
export function boardRevOf(fabBom: string): number | null {
	const m = /(?:^|[\\/])rev-(\d+)(?:[\\/])/.exec(fabBom)
	if (m) return Number(m[1])
	const readme = join(dirname(fabBom), "README.txt")
	const r = existsSync(readme) ? /board revision (\d+)/.exec(readFileSync(readme, "utf8")) : null
	return r ? Number(r[1]) : null
}

// What a cost was priced from: the snapshot's revision; the board's, when its fab BOM was counted.
export function pricedFrom(s: ContractSnapshot, fabBom?: string): PricedFrom {
	const rev = fabBom && existsSync(fabBom) ? boardRevOf(fabBom) : null
	const o = s.values.outline as { widthMm?: number; heightMm?: number } | undefined
	return { revision: s.revision, ...(rev !== null ? { board: { rev, widthMm: o?.widthMm ?? null, heightMm: o?.heightMm ?? null } } : {}) }
}

const ROOT = resolve(import.meta.dirname, "../..")
let boardParts: unknown[] | null = null
const BOARD_PARTS = (): unknown[] => (boardParts ??= JSON.parse(readFileSync(join(ROOT, "catalog/parts.json"), "utf8")) as unknown[])
const r2 = (n: number) => Math.round(n * 100) / 100
const withVat = (usd: number, added?: { rate: number }) => (added ? r2(usd * (1 + added.rate)) : usd)
const MACHINE = (c: ContractSnapshot) => Boolean(c.values.mechanics || c.values.arm || c.values.cnc)

// What a cost was priced for: each bought line's item, part, count and cut. Prices aren't in it (a live price moving
// isn't the design changing).
export function costBasis(lines: RobotPartLine[], s?: ContractSnapshot, cat?: MechCatalog): string {
	// The board's parts and size too (board-cost.ts): the cost is the design's whole cost.
	// A printer's printed parts too (BRI-144): one turning bought, or changing material, is the design changing.
	const printed = s ? printedParts(s, cat ?? loadMechCatalog(ROOT)).map((p) => `printed|${p.name}|${p.material}|${p.qty}`) : []
	const key = [...lines.map((l) => `${l.item}|${l.mpn}|${l.qty}|${l.cutMm ?? ""}`), ...printed, ...(s ? [boardBasisKey(s)] : [])].join("\n")
	return createHash("sha256").update(key).digest("hex").slice(0, 16)
}

// A VAT-inclusive price from a shop selling from an EU country (the listing's vatCountry): its VAT said, and the price
// without it, what a buyer outside the EU pays when the shop exports (lead-2, 9 Dec 2026, BerryBase's wheel for a buyer in
// Serbia). The total is not changed: it keeps the shop's price, and its tax basis stays "mixed, not converted".
const VAT_COUNTRY: Record<string, string> = { DE: "Germany", FR: "France", NL: "the Netherlands", IT: "Italy", ES: "Spain", AT: "Austria", BE: "Belgium", PL: "Poland", CZ: "Czechia", BG: "Bulgaria", SE: "Sweden", DK: "Denmark", FI: "Finland", IE: "Ireland", PT: "Portugal" }
const SYMBOL: Record<string, string> = { EUR: "€", GBP: "£" }
export function exportVatNote(c: { vat?: "inc" | "ex"; vatCountry?: string; shopPrice?: { price: number; currency: string } | null; packs: number }): { vatNote: string } | Record<string, never> {
	const cc = c.vatCountry
	const rate = cc ? VAT_RATES[cc] : undefined
	if (c.vat !== "inc" || !cc || !EU.includes(cc) || rate === undefined || !VAT_COUNTRY[cc] || !c.shopPrice) return {}
	const ex = Math.round(((c.shopPrice.price * c.packs) / (1 + rate)) * 100) / 100
	const money = SYMBOL[c.shopPrice.currency] ? `${SYMBOL[c.shopPrice.currency]}${ex.toFixed(2)}` : `${ex.toFixed(2)} ${c.shopPrice.currency}`
	// The rate is the shop's country's standard rate, assumed (the page says "incl. VAT", not the rate), and a shop may not
	// deduct VAT on export: both said (lead-6's audit, 9 Dec 2026).
	return { vatNote: `incl. VAT; VAT rate assumed from the shop's country (${Math.round(rate * 1000) / 10} %, ${VAT_COUNTRY[cc]}); about ${money} if the shop deducts VAT on export, not confirmed` }
}

// A refusal's reason in a check's note (offers.ts): "refused the automated check (HTTP 403)" the first time, "refused by
// the shop earlier in this run (HTTP 403, 15:40 UTC)" after.
const refusedWhy = (note: string): string | undefined =>
	/refused by the shop: \S+ refused the automated check \(([^)]+)\)/.exec(note)?.[1] ?? /refused by the shop earlier in this run \((.+), \d{2}:\d{2} UTC\)/.exec(note)?.[1]
export function costLine(c: RobotPartCheck): CostLine {
	const priced = c.lineUsd !== null
	const refused = refusedWhy(c.note ?? "")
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
		...(priced ? exportVatNote(c) : {}),
		...(c.recheck ? { recheck: c.recheck } : {}),
		...(priced && c.vatAdded ? { vatAdded: c.vatAdded } : {}),
		status: c.status,
		...(refused ? { refused } : {}),
		...(!priced || c.priceProblem ? { why: unpricedWhy(c) } : {}),
		...(c.orderSpec ? { orderSpec: c.orderSpec } : {}),
		...(c.ship ? { ship: c.ship } : {}),
		...(c.delivery ? { delivery: c.delivery } : {}),
		...(c.outlier ? { outlier: c.outlier } : {}),
		...(c.passedOver ? { passedOver: c.passedOver } : {}),
	}
}

// The design's cost now: every design with parts has one (lead-2, 5 Dec: the user ruled pricing mandatory in every design
// run), a bare board's too (its LCSC parts and JLCPCB's fees). Null only for a design with no parts at all yet.
// fabBom: the built board's fab/bom.csv; its support parts (the board generator's own) are priced in with the rest.
export async function priceDesign(s: ContractSnapshot, opts: { live: boolean; fetch?: typeof fetch; now?: () => Date; cat?: MechCatalog; gentle?: boolean; fabBom?: string }): Promise<Cost | null> {
	const lines = robotPartLines(s, opts.cat ?? loadMechCatalog(ROOT))
	if (!lines.length && !boardPartGroups(s).length) return null
	const r = lines.length ? await checkRobotParts(lines, { live: opts.live, fetch: opts.fetch, now: opts.now, gentle: opts.gentle }) : { lines: [] as RobotPartCheck[] }
	// The bought parts, then the circuit board's parts and JLCPCB's fees (lead-2, 4 Dec: the design's whole cost).
	const cat = opts.cat ?? loadMechCatalog(ROOT)
	const cost = assembleCost(s, lines, [...r.lines.map(costLine), ...printedCostLines(s, cat), ...(await boardCostLines(s, { live: opts.live, fetch: opts.fetch, gentle: opts.gentle }))], opts.live, opts.now, cat)
	const priced = cost && opts.fabBom ? withSupportParts(cost, s, opts.fabBom) : cost
	return priced && { ...priced, pricedFrom: pricedFrom(s, opts.fabBom) }
}

// A printer's own printed parts (BRI-144), the ones whose checks pass.
function printedParts(s: ContractSnapshot, cat: MechCatalog) {
	const spec = s.values.cnc
	if (!spec) return []
	return machinePrintedParts(spec, cat, s.values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(s.values.cncTargets)).filter((p) => p.made === "printed")
}

// Each printed part as a cost line: its grams of the catalog's listed spool of its material (spool price × grams /
// spoolG at the currency's rate), and the bought part it stands in for as the alternative where the list has one. Then,
// per material, the rest of the whole spools a buyer pays for (spoolRest), so the total is what is spent (lead-6, M1).
export function printedCostLines(s: ContractSnapshot, cat: MechCatalog): CostLine[] {
	const parts = printedParts(s, cat)
	if (!parts.length) return []
	const all = cncPartLines(s, cat, null, { allBought: true })
	const now = cncPartLines(s, cat)
	// What a line of bought parts costs at its first listed, available link (null: no such link or no rate).
	const listedUsd = (l: { buy: BuyLink[]; packs: number } | undefined) => {
		const b = l?.buy.find((x) => x.listed && !listedUnavailable(x))
		const rate = b?.listed ? USD_PER[b.listed.currency] : undefined
		return { b, usd: b?.listed && rate !== undefined ? lineUsdOf(b.listed.price, l!.packs, rate) : null }
	}
	// The cheapest listed spool per gram of the material, for the printer's filament diameter (lead-6, L2).
	const spoolOf = (material: string) => {
		const ok = (cat.filaments ?? []).filter((f) => f.material === material && f.filamentMm === FILAMENT_MM)
		const priced = ok.flatMap((f) => {
			const link = f.buy?.find((b) => b.listed && !b.listed.stock)
			const rate = link?.listed ? USD_PER[link.listed.currency] : undefined
			return link?.listed ? [{ f, link, listed: link.listed, rate, perG: rate !== undefined ? (link.listed.price * rate) / f.spoolG : Infinity }] : []
		})
		return { any: ok[0], best: priced.sort((a, b) => a.perG - b.perG)[0] }
	}
	const lines: CostLine[] = parts.map((p) => {
		const { any, best } = spoolOf(p.material!)
		const grams = p.grams ?? 0
		const lineUsd = best && best.rate !== undefined && p.grams !== undefined ? r2(r2((best.listed.price * grams) / best.f.spoolG) * best.rate) : null
		// The bought alternative: the all-bought line less what the list buys now (lead-6, L1: whole packs on both sides).
		const full = all.find((l) => l.item === p.replaces)
		const fullUsd = listedUsd(full), nowUsd = listedUsd(now.find((l) => l.item === p.replaces))
		// Parts standing in for the same bought item (the X/Y and Z motor mounts): its difference counted once, on the first.
		const first = parts.find((x) => x.replaces === p.replaces)!
		const alternative: CostLine["alternative"] = !full
			? { made: "bought", lineUsd: null, basis: `no bought ${p.replaces} in the catalog: print it, or have it printed` }
			: first !== p
				? { made: "bought", mpn: full.mpn, lineUsd: fullUsd.usd === null ? null : 0, basis: `counted with ${first.name} (one ${p.replaces} line)` }
				: { made: "bought", mpn: full.mpn, lineUsd: fullUsd.usd === null ? null : r2(fullUsd.usd - (nowUsd.usd ?? 0)), basis: fullUsd.b?.listed ? `the ${p.replaces} line bought whole at ${fullUsd.b.listed.price} ${fullUsd.b.listed.currency} per pack of ${fullUsd.b.packQty ?? 1} at ${fullUsd.b.supplier} (listed ${fullUsd.b.listed.checked}), less what the list buys now` : "no listed price" }
		const why = lineUsd !== null ? undefined : p.grams === undefined ? `its shape isn't known (the motor's face or the spindle's body isn't in the catalog), so its grams aren't either` : !any ? `no ${p.material} ${FILAMENT_MM} mm filament listing in the catalog` : !best ? `${any.mpn} has no listed price` : `${best.f.mpn} is priced in ${best.listed.currency}, which has no exchange rate`
		return {
			item: p.name,
			mpn: (best?.f ?? any)?.mpn ?? `${p.material} filament`,
			qty: p.qty,
			packs: 1,
			supplier: best?.link.supplier ?? null,
			url: best?.link.url ?? null,
			shopPrice: best ? { price: best.listed.price, currency: best.listed.currency } : null,
			unitUsd: null,
			lineUsd,
			source: lineUsd === null ? "none" : "filament",
			estimatedRate: lineUsd !== null && best!.listed.currency !== "USD",
			...(lineUsd !== null ? { rate: best!.rate } : {}),
			basis: lineUsd === null ? "no price" : `${grams} g of a ${best!.f.spoolG} g spool at ${best!.listed.price} ${best!.listed.currency} (listed ${best!.listed.checked}); grams an estimate from the part's solid`,
			status: "not checked", // a dated listing, not asked live (lead-6, L3)
			...(best?.listed.vat ? { vat: best.listed.vat } : {}),
			...(why ? { why } : {}),
			made: "printed",
			material: p.material,
			grams,
			...(best ? { spoolG: best.f.spoolG } : {}),
			...(p.printHours !== undefined ? { printHours: p.printHours } : {}),
			alternative,
		}
	})
	// The rest of each material's whole spools: spools = ceil(grams / spoolG), its dollars less the parts' shares.
	for (const material of [...new Set(lines.map((l) => l.material!))]) {
		const mine = lines.filter((l) => l.material === material)
		const first = mine[0]
		if (mine.some((l) => l.lineUsd === null) || !first.shopPrice || first.rate === undefined || !first.spoolG) continue
		const used = mine.reduce((n, l) => n + (l.grams ?? 0), 0)
		const spools = Math.max(1, Math.ceil(used / first.spoolG))
		const spoolsUsd = lineUsdOf(first.shopPrice.price, spools, first.rate)
		lines.push({
			...first,
			item: `${material} filament, rest of the spool${spools > 1 ? "s" : ""}`,
			qty: spools,
			packs: spools,
			lineUsd: r2(spoolsUsd - mine.reduce((n, l) => n + l.lineUsd!, 0)),
			basis: `${spools} × ${first.shopPrice.price} ${first.shopPrice.currency} spool${spools > 1 ? "s" : ""} ($${spoolsUsd.toFixed(2)}) less the ${used} g the parts use: the filament left over`,
			grams: spools * first.spoolG - used,
			spoolRest: true,
			alternative: undefined,
			printHours: undefined,
		})
	}
	return lines
}

// A bare board's cost from the dated listing, synchronously (no bought parts, no network): what a settled bare board's
// contract holds after its parts agent priced it offline (the test fixture's, so tests of other rules see a priced design).
export function priceBoardListed(s: ContractSnapshot, now?: () => Date): Cost | null {
	if (MACHINE(s) || !boardPartGroups(s).length) return null
	return assembleCost(s, [], boardLines(s, null), false, now)
}

function assembleCost(s: ContractSnapshot, lines: RobotPartLine[], cl: CostLine[], live: boolean, now?: () => Date, cat?: MechCatalog): Cost {
	const priced = cl.filter((l) => l.lineUsd !== null)
	return {
		basis: costBasis(lines, s, cat),
		live,
		checkedAt: (now ?? (() => new Date()))().toISOString(),
		lines: cl,
		totalUsd: priced.length ? r2(priced.reduce((n, l) => n + l.lineUsd!, 0)) : null,
		verified: priced.filter((l) => l.source === "live").length,
		listed: priced.filter((l) => l.source === "listed").length,
		estimated: priced.filter((l) => l.estimatedRate).length,
		// A bought part the list couldn't name (partGaps) is unpriced too: a short list can't pass for a whole one.
		unpriced: [...cl.filter((l) => l.lineUsd === null).map((l) => ({ item: l.item, mpn: l.mpn, why: l.why ?? "no price" })), ...partGaps(s, cat ?? loadMechCatalog(ROOT)), ...(cl.some(isBoardLine) ? [supportUnpriced("pending")] : [])],
		rates: { date: currentRates().date, source: currentRates().source },
		...printedSums(cl, priced.length ? r2(priced.reduce((n, l) => n + l.lineUsd!, 0)) : null),
		...(cl.some(isBoardLine) ? { support: "pending" as const } : {}),
	}
}

// The printed lines' grams, hours and filament dollars, and the total with each one that has a bought part bought
// instead ("No printer? Buy these instead (+$X)"); null when a bought alternative has no price.
function printedSums(cl: CostLine[], total: number | null): Pick<Cost, "printed" | "allBoughtUsd"> {
	const printed = cl.filter((l) => l.made === "printed")
	if (!printed.length) return {}
	const parts = printed.filter((l) => !l.spoolRest)
	// Parts nobody sells: a buyer with no printer has them printed (lead-6, M2), so no all-bought total is claimed.
	const printOnly = parts.filter((l) => !l.alternative?.mpn).map((l) => l.item)
	const allBoughtUsd = total === null || printOnly.length || printed.some((l) => l.lineUsd === null) || parts.some((l) => l.alternative!.lineUsd === null) ? null : r2(total - printed.reduce((n, l) => n + l.lineUsd!, 0) + parts.reduce((n, l) => n + l.alternative!.lineUsd!, 0))
	return {
		printed: { grams: parts.reduce((n, l) => n + (l.grams ?? 0), 0), hours: Math.round(parts.reduce((n, l) => n + (l.printHours ?? 0), 0) * 10) / 10, usd: r2(printed.reduce((n, l) => n + (l.lineUsd ?? 0), 0)), printOnly },
		allBoughtUsd,
	}
}

// The cost with the board generator's support parts from a built board's fab BOM (for the guide and the Ready chapter,
// which have the run's folder): the lines added and the sums redone. Unchanged without a fab BOM or board lines.
// The run's cost as every surface shows it (the parts card, the build guide, the order zip; lead-2, 9 Dec 2026, lead-5's
// Studio walk: the card said $120.27 for 35 lines with the support-parts caveat while the guide on the same page said
// $121.37 for 38 lines): the contract's cost with the run's fab/bom.csv taken in (withSupportParts). Null: no cost yet.
export function runCost(run: string, contract?: ContractSnapshot | null): Cost | null {
	const file = join(run, "contract.json")
	const c = contract ?? (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as ContractSnapshot) : null)
	const cost = (c?.values as { cost?: Cost } | undefined)?.cost
	const fab = join(run, "fab", "bom.csv")
	// What it was priced from: a saved contract without a revision (old test fixtures) says nothing rather than "rev undefined".
	return c && cost?.lines ? { ...withSupportParts(cost, c, fab), ...(typeof c.revision === "number" ? { pricedFrom: pricedFrom(c, fab) } : {}) } : null
}

// No fab BOM at that path: "unbuilt" (the run's board didn't build), and the total says its support parts are missing.
// A design part the generator also places gets the fab BOM's references on its own line (mergeFabRefs); the counts are
// redone from the lines.
export function withSupportParts(c: Cost, s: ContractSnapshot, fabBom: string): Cost {
	if (c.support !== "pending") return c
	if (!existsSync(fabBom)) return { ...c, support: "unbuilt", unpriced: [...c.unpriced.filter((u) => u.item !== SUPPORT_UNPRICED), supportUnpriced("unbuilt")] }
	const lines = [...mergeFabRefs(c.lines, s, fabBom), ...(supportLines(s, fabBom) ?? [])]
	const priced = lines.filter((l) => l.lineUsd !== null)
	const totalUsd = priced.length ? r2(priced.reduce((n, l) => n + l.lineUsd!, 0)) : null
	return {
		...c,
		lines,
		totalUsd,
		verified: priced.filter((l) => l.source === "live").length,
		listed: priced.filter((l) => l.source === "listed").length,
		estimated: priced.filter((l) => l.estimatedRate).length,
		// The list's gaps (partGaps) stay: they aren't lines, the fab BOM doesn't fill them.
		unpriced: [...lines.filter((l) => l.lineUsd === null).map((l) => ({ item: l.item, mpn: l.mpn, why: l.why ?? "no price" })), ...c.unpriced.filter((u) => u.gap)],
		...printedSums(lines, totalUsd),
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
const POWER_ITEMS = new Set(["power brick", "power supply", "mains inlet", "mains fuse", "input fuse", "earth lug"])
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

// boardParts: the board catalog (catalog/parts.json by default); a test passes its own to hold a terminal the catalog lacks.
// fabBom: the built board's fab/bom.csv, when it is the current revision's: the cost must match it line for line.
export function costChecks(c: ContractSnapshot, opts: { cat?: MechCatalog; now?: () => Date; boardParts?: unknown[]; fabBom?: string } = {}): CostViolation[] {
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
	if (cost.basis !== costBasis(lines, c, cat)) {
		parts("cost-stale", `the cost was priced for other bought parts than the design has now (its parts changed since): ${FIX_COST}`)
		return v
	}
	const now = (opts.now ?? (() => new Date()))().getTime()
	if (cost.live && now - Date.parse(cost.checkedAt) > COST_MAX_AGE_MS) parts("cost-stale", `the shops were asked ${cost.checkedAt.slice(0, 16).replace("T", " ")} UTC, over a day ago: ${FIX_COST}`)
	// The built board's parts, line for line (lead-2, 8 Dec 2026): a part the fab BOM orders and the cost leaves out is a
	// stale cost (pricing again takes the board's support parts in); a priced part the BOM lacks is said, never held on,
	// since pricing again can't remove it (the board is rebuilt from the parts, which clears it).
	const fab = opts.fabBom ? fabBomMismatch(cost.lines, opts.fabBom) : null
	if (fab?.missing.length) parts("cost-stale", `the cost doesn't match the built board's parts list (fab/bom.csv): ${fab.missing.join("; ")}: ${FIX_COST}`)
	if (fab?.extra.length) v.push({ kind: "price-listing", message: `the cost includes board parts the built board's parts list doesn't have (they're counted, but the board won't use them): ${fab.extra.join(", ")}`, fields: ["cost"], affects: [], severity: "warn" })

	// The sums, to the cent: each line the shop's price per pack (or cut piece) × packs, at its rate; the total the lines'.
	for (const l of cost.lines) {
		if (l.lineUsd === null) continue
		const shop = l.shopPrice
		const rate = shop ? (l.rate ?? (shop.currency === "USD" ? 1 : undefined)) : undefined
		if (!shop || rate === undefined) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} with no shop price or rate behind it: ${FIX_COST}`)
		else if (l.spoolRest) {
			const mine = cost.lines.filter((x) => x.made === "printed" && x.material === l.material)
			const spools = l.spoolG ? Math.max(1, Math.ceil(mine.filter((x) => !x.spoolRest).reduce((n, x) => n + (x.grams ?? 0), 0) / l.spoolG)) : 0
			const want = lineUsdOf(shop.price, spools, rate)
			const sum = r2(mine.reduce((n, x) => n + (x.lineUsd ?? 0), 0))
			if (l.packs !== spools || sum !== want) parts("price-math", `${l.item} (${l.mpn}): the ${l.material} lines come to $${sum.toFixed(2)}, not ${spools} whole spool${spools > 1 ? "s" : ""} at ${shop.price} ${shop.currency} ($${want.toFixed(2)}): ${FIX_COST}`)
		} else if (l.made === "printed") {
			const want = l.grams && l.spoolG ? r2(r2((shop.price * l.grams) / l.spoolG) * rate) : null
			if (l.lineUsd !== want) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} isn't ${l.grams ?? "?"} g of a ${l.spoolG ?? "?"} g spool at ${shop.price} ${shop.currency}${want === null ? "" : ` ($${want.toFixed(2)})`}: ${FIX_COST}`)
		} else if (l.lineUsd !== withVat(lineUsdOf(shop.price, l.packs, rate), l.vatAdded)) parts("price-math", `${l.item} (${l.mpn}): $${l.lineUsd.toFixed(2)} isn't ${l.packs} × ${shop.price} ${shop.currency} at ${rate}: $${lineUsdOf(shop.price, l.packs, rate).toFixed(2)}: ${FIX_COST}`)
	}
	const sum = r2(cost.lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0))
	const anyPriced = cost.lines.some((l) => l.lineUsd !== null)
	if ((anyPriced ? sum : null) !== cost.totalUsd) parts("price-math", `the total $${cost.totalUsd?.toFixed(2) ?? "none"} isn't its lines' sum $${sum.toFixed(2)}: ${FIX_COST}`)

	// Each priced line's shop sells the catalog's part: the link is one of the part's own, naming its maker and part
	// (or the standard a generic part meets).
	type Entry = { mpn?: string; maker?: string; part?: string; standard?: string; buy?: BuyLink[] }
	// And a board part's plug-in (catalog/parts.json plugIn: the fuse that plugs into the holder JLCPCB solders), bought
	// on its own line at the link the catalog gives it: priced from LCSC's dated listing, the input fuse 0997020.WXN was
	// held as "not one of the catalog's links" (lead-4, 10 Dec 2026).
	const plugIns = ((opts.boardParts ?? BOARD_PARTS()) as { plugIn?: { mpn?: string; maker?: string; url?: string } }[]).flatMap((b) =>
		b.plugIn?.mpn && b.plugIn.url ? [{ mpn: b.plugIn.mpn, maker: b.plugIn.maker, part: b.plugIn.mpn, buy: [{ supplier: "LCSC", url: b.plugIn.url } as BuyLink] }] : [],
	)
	const entries = [...Object.values(cat).flatMap((x) => (Array.isArray(x) ? (x as Entry[]) : [])), ...plugIns] as Entry[]
	// The board's lines: each a part the design's board has, at its LCSC page; a listed price is the dated listing's
	// (catalog/lcsc-prices.json). The fee lines are jlcEstimate's (unpriced while JLCPCB's terms forbid automated use).
	const boardLcsc = new Set(boardPartGroups(c).map((p) => p.lcsc))
	const listedBoard = boardPrices().parts
	for (const l of cost.lines) {
		if (!isBoardLine(l) || l.lineUsd === null) continue
		const lcsc = /\((C\d+)\)$/.exec(l.mpn)?.[1]
		if (!lcsc || (!boardLcsc.has(lcsc) && l.item !== SUPPORT_ITEM) || l.url !== PART_URL(lcsc)) parts("price-listing", `${l.item} (${l.mpn}) isn't one of the board's parts at its LCSC page: ${FIX_COST}`)
		else if (l.source === "listed") {
			const want = listedBoard[lcsc] ? orderOf(listedBoard[lcsc], l.qty) : null
			if (!want || want.count !== l.qty || want.unitUsd !== l.unitUsd) parts("price-listing", `${l.item} (${l.mpn}): ${l.qty} at $${l.unitUsd} isn't the dated LCSC listing's order (${want ? `${want.count} at $${want.unitUsd}` : "none"}): ${FIX_COST}`)
		}
	}
	for (const l of cost.lines) {
		if (l.lineUsd === null || !l.url || isBoardLine(l) || l.supplier === "JLCPCB") continue
		// A cut part's line names its cut after the catalog's mpn ("…, cut to 400 mm").
		const e = entries.find((x) => x.mpn === l.mpn || (x.mpn && l.mpn.startsWith(`${x.mpn}, `)))
		const link = e?.buy?.find((b) => b.url === l.url)
		if (!e || !link) {
			parts("price-listing", `${l.item} (${l.mpn}) is priced at ${l.url}, which isn't one of the catalog's links for it: ${FIX_COST}`)
			continue
		}
		// A bought line priced from the dated LCSC listing (parts-list.ts lineOf): the listing's count and piece price, through
		// the model rule (lcsc-read.ts lcscListedPrice), as the board's lines are checked above.
		if (l.source === "listed" && /lcsc\.com/i.test(l.url) && !(e.buy?.find((b) => b.url === l.url) as BuyLink | undefined)?.listed) {
			const want = lcscListedPrice(l.url, e.mpn ?? l.mpn, l.qty)
			if (!want || want.count !== l.packs || want.price !== l.shopPrice?.price) parts("price-listing", `${l.item} (${l.mpn}): ${l.packs} at $${l.shopPrice?.price} isn't the dated LCSC listing's order (${want ? `${want.count} at $${want.price}` : "none that matches the part"}): ${FIX_COST}`)
		}
		const L = (link as BuyLink & { listing?: { maker?: string; part?: string; standard?: string } }).listing
		if (L && (e.standard ? L.standard !== e.standard : L.maker !== e.maker || L.part !== e.part))
			v.push({ kind: "price-listing", message: `${l.item} (${l.mpn}): ${link.supplier}'s listing is ${L.maker} ${L.part ?? L.standard}, not the part chosen; the catalog's link is wrong (fix it in the catalog)`, fields: ["cost"], affects: [] })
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
		else v.push({ kind: "price-unavailable", message: `${at}, and no other catalog part meets the design: order it when it's back, or add a part to the catalog`, fields: ["cost"], affects: [], severity: "warn" })
	}

	// An enclosed supply's +V/-V wires go to a screw terminal on the board: its input connector (a VIN pin) must be the
	// catalog's screw terminal, not the brick's plug header or barrel jack (the scripted printer's J2 is the DLL-5566-6A).
	// The terminal is the one wiring-auto picks (brickJackFor: rated for the supply within the 70 % margin every plug gets,
	// the smallest that is); a screw terminal under that margin is not offered (the KF301's 16 A for the printer's
	// 11.67 A, 7 Dec 2026). A terminal that has never been routed on a board (catalog routed not true) is said on every
	// such design until a board build routes it once (lead-2, 4 Dec and 7 Dec: never claimed as building before then).
	if (c.values.cnc?.input.kind === "enclosed-psu") {
		const jack = (c.values.parts ?? []).find((p) => p.role === "connector" && p.pins.includes("VIN"))
		const board = (opts.boardParts ?? BOARD_PARTS()) as (Part & { terminal?: string; ratedA?: number; ratedV?: number; routed?: boolean })[]
		const pick = board.find((p) => p.mpn === brickJackFor(c, board) && p.terminal === "screw")
		if (jack && pick && jack.mpn !== pick.mpn)
			v.push({ kind: "supply-terminal", message: `the enclosed supply's wires need a screw terminal as the board's input: ${jack.ref} is ${jack.mpn}; make it ${pick.mpn} (pins VIN, GND; nets VIN VMOT, GND GND)`, fields: ["parts"], affects: ["parts"] })
		const on = board.find((p) => p.mpn === jack?.mpn && p.terminal === "screw")
		if (on && on.routed !== true)
			v.push({ kind: "supply-choice", message: `the enclosed supply's board terminal (${on.mpn}) has not been routed on a board yet: its pads are drawn from the maker's layout but no board build has proven them; run a board build before claiming this board builds`, fields: ["cnc"], affects: [], severity: "warn" })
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
