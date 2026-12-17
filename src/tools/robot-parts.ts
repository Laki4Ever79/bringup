// A robot's bought mechanical parts, the parts list beside the boards' (agents/bom.ts): the motors, wheels, caster,
// battery and distance sensor the contract's mechanics name, how many of each, where to buy them (catalog/
// mechanics.json "buy") and, in a live run, each shop's own price, stock and lead time (offers.ts). Only what a shop
// states is used: a shop that refuses or publishes nothing leaves that line "not checked", named in the summary.
import { currentRates, FALLBACK_RATES } from "./fx.ts"
import { byMpn, loadMechCatalog, type MechCatalog } from "../mechanics/catalog.ts"
import type { ContractSnapshot } from "../contract/types.ts"
import type { ArmSpec } from "../arm/types.ts"
import { loadCatalog } from "./parts-search.ts"
import { withheldWhy } from "./shop-terms.ts"
import { unsourcedBoughtChecks } from "../contract/part-unverified.ts"
import { checkOffer, offerUnitPrice, readableShop, shopHost, UNREADABLE_SHOPS, type Offer, type OfferCheck } from "./offers.ts"
import { kindOfItem, loadBounds, withArticle, type Bounds } from "./price-bounds.ts"
import { boardScrew, chassisSpec, CRADLE_WALL_MM, robotCables, type ChassisSpec } from "./chassis.ts"
import { defaultCheckCatalog } from "../mechanics/checks.ts"
import { withAssembly } from "../mechanics/assembly.ts"
import type { HardwarePart } from "../mechanics/catalog.ts"
import { resolve } from "node:path"
import { cncListGaps, cncPartLines, type Alternative } from "../cnc/parts-list.ts"
import { buyerCountry, hostOf, linksForBuyer, shipFact, type Buyer, type ShipFact } from "./buyer.ts"

const ROOT = resolve(import.meta.dirname, "../..")

export interface BuyLink {
	supplier: string
	url: string
	packQty?: number // parts in one pack (wheels come in pairs); 1 when absent
	// What the shop's price buys (BRI-141: explicit, never guessed from the page): one piece, one pack of packQty, or a
	// length of stock cut to the line's cutMm (Ooznest's extrusion: GBP per 100 mm). Absent: a piece, or a pack when
	// packQty > 1.
	// A cut part: the price is for lengthMm; when the shop's page gives its own formula, a cut costs that price for the
	// first lengthMm plus (cut - lengthMm) x restPerMm (inc. tax as the price is), else pro rata (BRI-141 audit PR4: Ooznest
	// charges (L - 100) x 0.0077 GBP/mm ex VAT on top of the first 100 mm).
	per?: "piece" | "pack" | { lengthMm: number; restPerMm?: number }
	// The shop's SKU for our variant when one page sells several (RobotDigg: 2020AP-300 to -600 on one URL, BRI-147): the
	// live price is that variant's from the page's variant table, never the page's first-variant offer.
	variant?: string
	// The shop's price as read on its page on a date, for a shop whose page publishes no offer data (or blocks a check):
	// used only when the live check gives no price, and labelled "listed" with its date.
	// stock: what the page said on `checked` when it wasn't in stock (BRI-141 audit PR6); shipsFrom: a date the shop
	// states it dispatches from (Olimex over the holidays).
	listed?: { price: number; currency: string; checked: string; note?: string; tiers?: { min: number; max: number | null; price: number }[]; stock?: "out of stock" | "backorder" | "discontinued"; shipsFrom?: string; vat?: "inc" | "ex"; vatCountry?: string; delivery?: string; outlier?: string }
	// outlier: the catalog's own caution on a listing read right but dear for its kind (a pack count to check before ordering):
	// said on the line, and the listing never shapes its kind's price range (price-bounds.ts).
	// delivery: the shop's own words on when it sends the part, as read on `checked` ("in its external warehouse, delivered in
	// 5 to 7 days"): said next to the line's price, so the user sees why a listing was picked (lead-2, 9 Dec 2026).
	// vatCountry: the country whose VAT a "vat: inc" price holds (a shop selling from it), for the export note (cost.ts).
}

// VAT a shop adds when it sells inside the buyer's own country (BRI-141 audit PR2): standard rates, as of 4 Dec 2026.
export const VAT_RATES: Record<string, number> = { GB: 0.2, DE: 0.19, FR: 0.2, NL: 0.21, IT: 0.22, ES: 0.21, AT: 0.2, BE: 0.21, PL: 0.23, CZ: 0.21, BG: 0.2, RS: 0.2, SE: 0.25, DK: 0.25, FI: 0.255, IE: 0.23, PT: 0.23 }

// A link the catalog lists as not to be had (out of stock, back-ordered, discontinued) on its checked date.
// How far a live price may move from the catalog's listed one before the line is flagged for a re-check.
export const LISTED_GAP = 0.05
export const listedUnavailable = (b: BuyLink) => Boolean(b.listed?.stock)
// Currency to USD for listed prices: ESTIMATES (the rate moves), named in each line's note.
// Every currency a catalog shop answers in needs a rate here (test/catalog-shops.test.ts reads catalog/shop-links.json):
// PLN for Kamami (26 Nov 2026).
// The dated fallback rates (tools/fx.ts: ECB's of 3 Dec 2026), for ranking and bounds; prices convert at the run's
// current rates (currentRates: today's ECB rates in a live run).
export const USD_PER: Record<string, number> = FALLBACK_RATES.usdPer

const SYMBOL: Record<string, string> = { GBP: "£", EUR: "€" }
// A price as the shop states it: £19.20, €12.50, or 99.20 PLN.
// exact: the price as the shop states it, to its 4 decimals (LCSC's $0.6261 a piece), not rounded to cents.
export const money = (price: number, currency: string, exact = false) => {
	const n = exact ? String(Math.round(price * 1e4) / 1e4) : price.toFixed(2)
	return SYMBOL[currency] ? `${SYMBOL[currency]}${n}` : `${n} ${currency}`
}
// Whether a shop's piece price is stated below the cent (LCSC's ladders: $0.6261): kept as stated, never rounded to cents.
export const subCent = (price: number) => Math.round(price * 100) / 100 !== Math.round(price * 1e4) / 1e4

export interface RobotPartLine {
	item: "motor" | "wheel" | "caster" | "battery" | "distance sensor" | "board screw" | "caster screw" | "caster nut" | "sensor screw" | "sensor nut" | "motor bracket" | "clamp screw" | "sensor cable" | "motor lead" | "power supply" | "mains inlet" | "mains fuse" | "input fuse" | "earth lug" | "servo" | "power brick" | DriveTrainItem | CncItem
	mpn: string
	qty: number
	packs: number // packs to buy at the first link's pack size
	buy: BuyLink[]
	// A piece's length when the part is bought cut to length (extrusion, belt): a per-length price applies to it.
	cutMm?: number
	// A machine's lines (src/cnc/parts-list.ts) say who chose the part and why, and list the alternatives that pass the same
	// checks, best first; a rover's and an arm's leave these out.
	why?: string
	chosen?: "design" | "brief" | "default"
	covers?: string
	alternatives?: Alternative[]
	// What to buy at any shop and what to check on its listing (catalog orderSpec): shown when no shop may be linked.
	orderSpec?: string
}

// A stepper machine's lines (src/cnc/parts-list.ts).
export type CncItem = "stepper" | "end support" | "idler" | "rail" | "extrusion" | "corner bracket" | "t-nut" | "frame screw" | "motor screw" | "rail screw" | "spindle" | "e-stop" | "clamp screw" | "clamp nut" | "hotend" | "heated bed" | "fan" | "extruder drive" | "bed thermal cutoff" | "idler axle" | "idler nut" | "spindle clamp"

export type RobotLineStatus = "in stock" | "out of stock" | "backorder" | "pre-order" | "discontinued" | "stock unknown" | "not checked"

export interface RobotPartCheck extends RobotPartLine {
	status: RobotLineStatus
	supplier: string | null
	url: string | null
	unitUsd: number | null // one pack's price in USD: the shop's own, or converted from its currency at USD_PER (an ESTIMATE)
	shopPrice?: { price: number; currency: string } | null // the shop's price when it isn't in USD, as the shop states it
	lineUsd: number | null // unitUsd × packs
	priceBasis?: string // how lineUsd was computed (linePrice)
	priceSource?: "live" | "listed" // the page's offer, or the catalog's dated listed price
	estimatedRate?: boolean // converted from the shop's currency at USD_PER
	priceProblem?: string // why the price isn't trusted (left out of the total), or a page that disagreed with the catalog's rule
	vat?: "inc" | "ex" // the price's tax basis as the shop states it (absent: the shop doesn't say)
	vatCountry?: string // the country whose VAT an "inc" price holds (the listing's vatCountry)
	recheck?: string // the live price is more than LISTED_GAP from the listed one: why to re-check it
	vatAdded?: { country: string; rate: number } // the buyer's VAT added to an ex-VAT price from a shop in their own country
	leadDays: number | null
	checkedAt: string | null
	note: string
	// When the chosen shop sends it, in its own words with the read's date (deliveryWords): the listing's, or a live page's
	// lead time. Absent when the shop doesn't say.
	delivery?: string
	// A cheaper listing of the SAME part passed over because its shop listed it unavailable (withPassedOver): kept in view
	// with the price gap, so the user can wait for it instead (lead-2, 9 Dec 2026).
	passedOver?: PassedOver
	// Dear for its kind (linePrice outlier): said on the line and in the total's summary, kept in the total.
	outlier?: string
	// When the best pick can't be had now (out of stock, on backorder, discontinued) and an alternative can: order it now
	// or wait (the user, 30 Nov 2026). Each alternative's own check, in rank order.
	alternativeChecks?: (RobotPartCheck & { gives: string })[]
	orderNow?: RobotPartCheck & { gives: string }
	// The chosen shop's delivery to the buyer (tools/buyer.ts), when the buyer's country is known.
	ship?: ShipFact
}

export interface RobotParts {
	lines: RobotPartCheck[]
	knownUsd: number | null // the sum of the lines a shop priced; null when none was
	// What the total is made of (BRI-141): printed beside it everywhere it shows.
	priceCheck?: PriceCheck
	// The same sum with each line that can't be had now replaced by its in-stock alternative (absent when none is).
	orderNowUsd?: number | null
	// Who the shops were picked for, and each shop the list orders from with its delivery to them (tools/buyer.ts).
	buyer?: Buyer
	shipping?: (ShipFact & { lines: number })[]
	warn: boolean // a line is out of stock, discontinued or on backorder
	summary: string
	live: boolean
	// What the design doesn't fasten yet (robotPartNotes); bom.ts adds them.
	notes?: string[]
}

type WithBuy = { mpn: string; buy?: BuyLink[]; orderSpec?: string }

// A bought drive-train part's line name, by its kind (mechanics.driveTrain, drivetrain.ts). A mesh is a pairing, not
// a part.
const DRIVE_TRAIN_ITEM = { shaft: "shaft", gear: "gear", pulley: "pulley", belt: "belt", sprocket: "sprocket", chain: "chain", bearing: "bearing", coupler: "coupler", leadscrew: "lead screw", leadnut: "lead nut" } as const
type DriveTrainItem = (typeof DRIVE_TRAIN_ITEM)[keyof typeof DRIVE_TRAIN_ITEM]

// An arm's bought parts (values.arm, src/arm/types.ts): its servos, one line per model, counted over the joints and
// the gripper (three MG996R and three SG90 for the phase-1 arm), and the mains brick for its DC input: the catalog's
// first brick at the input's voltage with at least its current. Each servo's horns and screws come in its box, and each
// joint turns on its servo's own bearing (py/arm.py), so there are no separate horns or bearings to buy. Its printed
// parts are the package's printed/.
// The board's DC input jack: the design's part whose board-catalog entry names the plug it takes (plugMm, a barrel), or
// the connector family it mates with (mates: a 280 W brick's Mini-Fit 2x3 header).
export type InputJack = { mpn: string; plugMm?: [number, number]; mates?: string }
export function inputJack(s: ContractSnapshot): InputJack | null {
	const board = loadCatalog(ROOT) as unknown as { mpn: string; plugMm?: [number, number]; mates?: string }[]
	for (const p of s.values.parts ?? []) {
		const c = board.find((x) => x.mpn === p.mpn)
		if (c?.plugMm) return { mpn: p.mpn, plugMm: c.plugMm }
		if (c?.mates) return { mpn: p.mpn, mates: c.mates }
	}
	return null
}

// A brick's nominal voltage may differ from the input's by this much (a 19 V brick for a 19.5 V input would not).
export const BRICK_VOLTS_TOL = 0.25

export function armPartLines(arm: ArmSpec, cat: MechCatalog = loadMechCatalog(ROOT), jack: InputJack | null = null): RobotPartLine[] {
	const count = new Map<string, number>()
	for (const mpn of [...arm.joints.map((j) => j.servo), arm.gripper.servo]) count.set(mpn, (count.get(mpn) ?? 0) + 1)
	const servos = [...count].map(([mpn, qty]) => {
		const part = byMpn((cat.servos ?? []) as never[], mpn) as WithBuy | undefined
		const buy = part?.buy ?? []
		return { item: "servo" as const, mpn: part?.mpn ?? mpn, qty, packs: Math.ceil(qty / (buy[0]?.packQty ?? 1)), buy } as RobotPartLine
	})
	const want = arm.input
	// The brick: the input's voltage (within BRICK_VOLTS_TOL), at least its current, and the plug the board's jack takes
	// (its catalog plugMm), so a 5.5 x 2.1 mm plug never goes to a 2.5 mm jack. Without a known jack, no brick is picked.
	// Of those, the smallest (a 160 W brick for a 3 A arm only when nothing smaller fits); on a tie in amps the one nearest
	// the input's voltage, then catalog order (Array.prototype.sort is stable).
	const plugOk = (b: { plugMm?: [number, number]; mates?: string }) => jack !== null && (jack.plugMm && b.plugMm ? b.plugMm[0] === jack.plugMm[0] && b.plugMm[1] === jack.plugMm[1] : !!jack.mates && b.mates === jack.mates)
	const brick = want.kind === "dc-brick" ? (cat.powerBricks ?? []).filter((b) => Math.abs(b.volts - want.volts) <= BRICK_VOLTS_TOL && b.amps >= want.amps && plugOk(b)).sort((a, b) => a.amps - b.amps || Math.abs(a.volts - want.volts) - Math.abs(b.volts - want.volts))[0] : undefined
	// No brick in the catalog fits: the line names what to buy, with no shop link (the parts list says so).
	const plug = jack ? `${jack.plugMm ? `${jack.plugMm[0]} x ${jack.plugMm[1]} mm` : jack.mates} plug (the board's ${jack.mpn})` : "the plug the board's input jack takes"
	const brickLine: RobotPartLine = brick ? { item: "power brick", mpn: brick.mpn, qty: 1, packs: 1, buy: brick.buy ?? [] } : { item: "power brick", mpn: `${want.volts} V ${want.amps} A DC brick, ${plug}`, qty: 1, packs: 1, buy: [] }
	return [...servos, brickLine]
}

// The parts the mechanics name, in build order. A part the catalog doesn't have is listed with no shop link (the
// mech-fit check names it to the mechanics engineer).
export function robotPartLines(s: ContractSnapshot, cat: MechCatalog = loadMechCatalog(ROOT)): RobotPartLine[] {
	const m = s.values.mechanics
	// Whatever the design has: a mobile robot's mechanics, an arm, or both (an arm on a rover), or a stepper machine's.
	const arm = s.values.arm ? armPartLines(s.values.arm, cat, inputJack(s)) : []
	if (s.values.cnc) return [...cncPartLines(s, cat, inputJack(s)), ...arm]
	if (!m) return arm
	const line = (item: RobotPartLine["item"], list: WithBuy[], mpn: string | undefined, qty: number): RobotPartLine | null => {
		if (!mpn) return null
		const part = byMpn(list as never[], mpn) as WithBuy | undefined
		const buy = part?.buy ?? []
		const pack = buy[0]?.packQty ?? 1
		return { item, mpn: part?.mpn ?? mpn, qty, packs: Math.ceil(qty / pack), buy, ...(part?.orderSpec ? { orderSpec: part.orderSpec } : {}) }
	}
	const drive = m.drive as { kind?: string; motor?: string; wheel?: string; caster?: string }
	// The fasteners, counted from the chassis the robot gets (chassis.ts): a screw per board hole, the board's own (the
	// case's M2 self-tapping screw into the standoff's pilot), and a machine screw and a nut per caster hole.
	const spec = chassisSpec(s)
	const hw = (cat.hardware ?? []) as (HardwarePart & WithBuy)[]
	// The board screws by thread: each board's hole picks its own (a Raspberry Pi's Ø2.7 mm takes M2.5, the designed
	// boards' M2). A HAT on spacers has no holes on the plate, so no screws here.
	const boardThreads = new Map<number, number>()
	for (const b of spec?.boards ?? []) {
		// The chassis' own choice (boardScrew), which drilled the standoff's pilot for it: one chooser, so the parts list
		// never names a screw the standoff wasn't made for (a ROCK 5B's Ø3.5 mm holes: M2.5, not an M3 the catalog lacks).
		const t = boardScrew(b.screwHoleMm ?? spec!.boardScrew.boardHoleMm).threadMm
		boardThreads.set(t, (boardThreads.get(t) ?? 0) + b.holes.length)
	}
	// The battery strap's two M2 self-tapping screws (py/chassis.py strap), the board screw's kind.
	if (spec) boardThreads.set(2, (boardThreads.get(2) ?? 0) + 2)
	const boardScrews = [...boardThreads].filter(([, n]) => n > 0).map(([t, n]) => ({ n, part: hw.find((h) => h.kind === "screw" && h.selfTapping && h.threadMm === t) }))
	const casterScrew = spec?.caster && hw.find((h) => h.kind === "screw" && !h.selfTapping && h.threadMm === screwFor(spec.caster!.holeDiaMm))
	const casterNut = casterScrew && hw.find((h) => h.kind === "nut" && h.threadMm === casterScrew.threadMm)
	// The distance sensor's breakout: a machine screw and a nut through each bracket hole (chassis.ts sensorHoles).
	const sensorHoleCount = spec?.sensor.holes.length ?? 0
	const sensorScrew = sensorHoleCount ? hw.find((h) => h.kind === "screw" && !h.selfTapping && h.threadMm === screwFor(spec!.sensor.holeDiaMm)) : undefined
	const sensorNut = sensorScrew && hw.find((h) => h.kind === "nut" && h.threadMm === sensorScrew.threadMm)
	const casterHoles = spec?.caster ? spec.caster.holesMm.length : 0
	// The cables, by length from the chassis (chassis.ts robotCables).
	const cables = spec ? robotCables(s, spec, cat.cables ?? []) : []
	const cableLine = (item: RobotPartLine["item"], kind: string) => {
		const got = cables.filter((c) => c.kind === kind && c.cable)
		return got.length ? line(item, (cat.cables ?? []) as WithBuy[], got.reduce((a, c) => (c.cable!.lengthMm > a.cable!.lengthMm ? c : a)).cable!.mpn, got.length) : null
	}
	// How the motors are held (chassis.ts motorMount): a bought bracket each (screws and nuts come with it), or a printed
	// clamp held by two of the board's M2 self-tapping screws.
	const bracketMotors = (spec?.motors ?? []).filter((x) => x.mount.kind === "bracket")
	const bracketMpn = bracketMotors[0]?.mount.kind === "bracket" ? bracketMotors[0].mount.mpn : undefined
	const clampScrews = (spec?.motors ?? []).reduce((n, x) => n + (x.mount.kind === "clamp" ? x.mount.screwHoles.length : 0), 0)
	const clampScrew = clampScrews ? hw.find((h) => h.kind === "screw" && h.selfTapping && h.threadMm === 2) : undefined
	// The bought drive-train parts: each one that names an mpn, counted by mpn (two 608ZZ bearings are one line of 2).
	// One without an mpn is printed or not chosen yet, and the drive-train checks speak for it.
	const driveTrain = new Map<string, { item: DriveTrainItem; n: number }>()
	for (const d of m.driveTrain ?? []) {
		if (d.kind === "mesh" || !d.mpn) continue
		const got = driveTrain.get(d.mpn)
		driveTrain.set(d.mpn, { item: DRIVE_TRAIN_ITEM[d.kind], n: (got?.n ?? 0) + 1 })
	}
	return [
		// A skid-steer rover: four motors and wheels, no caster.
		line("motor", cat.motors as WithBuy[], drive.motor, drive.kind === "skid4" ? 4 : 2),
		line("wheel", cat.wheels as WithBuy[], drive.wheel, drive.kind === "skid4" ? 4 : 2),
		drive.kind === "skid4" ? null : line("caster", cat.casters as WithBuy[], drive.caster, 1),
		line("battery", cat.batteries as WithBuy[], m.battery?.pack, 1),
		line("distance sensor", cat.sensors as WithBuy[], m.sensor?.module, 1),
		...boardScrews.map((x) => (x.part ? line("board screw", hw, x.part.mpn, x.n) : null)),
		casterScrew && casterHoles ? line("caster screw", hw, casterScrew.mpn, casterHoles) : null,
		casterNut && casterHoles ? line("caster nut", hw, casterNut.mpn, casterHoles) : null,
		sensorScrew ? line("sensor screw", hw, sensorScrew.mpn, sensorHoleCount) : null,
		sensorNut ? line("sensor nut", hw, sensorNut.mpn, sensorHoleCount) : null,
		cableLine("sensor cable", "stemma-qt"),
		cableLine("motor lead", "jst-ph-2-leads"),
		bracketMpn ? line("motor bracket", (cat.motorMounts ?? []) as WithBuy[], bracketMpn, bracketMotors.length) : null,
		clampScrew ? line("clamp screw", hw, clampScrew.mpn, clampScrews) : null,
		...[...driveTrain].map(([mpn, x]) => line(x.item, (cat.driveTrain ?? []) as WithBuy[], mpn, x.n)),
		...arm,
	].filter((l): l is RobotPartLine => l !== null)
}

// The metric screw a clearance hole is for: the largest M size whose screw passes it (M2 2.2 mm, M2.5 2.7, M3 3.2,
// M4 4.2-4.5, M5 5.3).
const M_SIZES = [2, 2.5, 3, 4, 5, 6]
function screwFor(holeMm: number): number {
	return [...M_SIZES].reverse().find((d) => d < holeMm) ?? M_SIZES[0]
}

// The bought parts the buy list can't name, each as an unpriced entry (gap: the words are its item and why), so a list
// with lines left out never passes for a whole one (lead-2, 9 Dec 2026: cad's rover lost its six screw, nut and cable
// lines without a word because its caster wasn't in adopt's catalog). Every path where robotPartLines drops a line
// because a lookup found nothing: a rover's chassis that can't be laid out (chassisSpec null: then every fastener and
// cable goes), each screw, nut or cable the catalog doesn't stock, and a stepper machine's fields with no line (cncListGaps).
export type PartGap = { item: string; mpn: string; why: string; gap: true }
export function partGaps(s: ContractSnapshot, cat: MechCatalog = loadMechCatalog(ROOT)): PartGap[] {
	const gap = (item: string, why: string): PartGap => ({ item, mpn: "", why, gap: true })
	if (s.values.cnc) return cncListGaps(s, cncPartLines(s, cat, inputJack(s))).map((g) => gap("machine part", `not listed: ${g.replace(/^the parts list has no line for /, "no line for ")}`))
	const m = s.values.mechanics
	if (!m) return []
	const spec = chassisSpec(s)
	if (!spec) {
		// Why chassisSpec gave nothing: what it looks up, said by name (chassis.ts chassisSpec).
		const mech = withAssembly(s.values)
		const cc = defaultCheckCatalog()?.mech
		const drive = (mech ?? m).drive as { kind?: string; motor?: string; wheel?: string; caster?: string }
		const missing = !cc ? ["the mechanics catalog"] : [
			["motor", cc.motors, drive.motor],
			["wheel", cc.wheels, drive.wheel],
			...(drive.kind === "skid4" ? [] : [["caster", cc.casters, drive.caster]]),
			["battery", cc.batteries, (mech ?? m).battery?.pack],
			["distance sensor", cc.sensors ?? [], (mech ?? m).sensor?.module],
		].filter(([, list, mpn]) => !mpn || !byMpn(list as never[], mpn as string)).map(([what, , mpn]) => (mpn ? `the ${what} ${mpn}` : `a ${what}`))
		const why = !s.values.motion ? "the design has no motion values yet" : missing.length ? `${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} in the catalog` : "the chassis can't be laid out"
		return [gap("chassis hardware (screws, nuts, cables)", `not listed: ${why}, so the chassis isn't laid out and its fasteners and cables aren't counted`)]
	}
	const hw = (cat.hardware ?? []) as HardwarePart[]
	const out: PartGap[] = []
	const threads = new Set([...(spec.boards ?? []).filter((b) => b.holes.length).map((b) => boardScrew(b.screwHoleMm ?? spec.boardScrew.boardHoleMm).threadMm), 2])
	for (const t of threads) if (!hw.some((h) => h.kind === "screw" && h.selfTapping && h.threadMm === t)) out.push(gap("board screw", `not listed: the catalog has no M${t} self-tapping screw`))
	const machine = (what: string, holeMm: number, holes: number) => {
		if (!holes) return
		const t = screwFor(holeMm)
		if (!hw.some((h) => h.kind === "screw" && !h.selfTapping && h.threadMm === t)) out.push(gap(`${what} screw`, `not listed: the catalog has no M${t} machine screw`))
		else if (!hw.some((h) => h.kind === "nut" && h.threadMm === t)) out.push(gap(`${what} nut`, `not listed: the catalog has no M${t} nut`))
	}
	if (spec.caster) machine("caster", spec.caster.holeDiaMm, spec.caster.holesMm.length)
	machine("sensor", spec.sensor.holeDiaMm, spec.sensor.holes.length)
	if (spec.motors.some((x) => x.mount.kind === "clamp" && x.mount.screwHoles.length) && !hw.some((h) => h.kind === "screw" && h.selfTapping && h.threadMm === 2)) out.push(gap("clamp screw", "not listed: the catalog has no M2 self-tapping screw"))
	for (const c of robotCables(s, spec, cat.cables ?? [])) if (!c.cable) out.push(gap(c.kind === "stemma-qt" ? "sensor cable" : "motor lead", `not listed: the ${c.what}'s cable from ${c.from} needs ${c.needMm} mm, longer than any in the catalog`))
	return out
}

// What the design doesn't fasten yet, said in the parts list instead of left out (the printed chassis holds these by
// shape alone today, py/chassis.py).
export function robotPartNotes(s: ContractSnapshot): string[] {
	if (!s.values.mechanics) return []
	return [
		...(chassisSpec(s)?.sensor.holes.length ? [] : ["the sensor bracket: no screw holes for the distance sensor's breakout (its catalog entry has no mounting holes, or none lands above the plate)"]),
		...((chassisSpec(s)?.motors ?? []).some((x) => x.mount.kind === "cradle-too-shallow") ? ["the motors: the printed cradle can't hold them at the design's axle height, and no bought bracket fits (the hardware check says what to change)"] : []),
		...(chassisSpec(s)?.beacon ? ["the beacon support's mast sections: a spigot into the section below and a socket on the plate, no glue or screw listed yet; its top's Velcro (hook side, Eurobot F.6) isn't in the parts list"] : []),
		...(() => {
			const spec = chassisSpec(s)
			const cables = spec ? robotCables(s, spec, loadMechCatalog(ROOT).cables ?? []) : []
			const short = cables.filter((c) => !c.cable).map((c) => `the ${c.what}'s cable from ${c.from} needs ${c.needMm} mm, longer than any in catalog/mechanics.json cables`)
			const leads = cables.filter((c) => c.kind === "jst-ph-2-leads").length
			if (spec && leads < spec.motors.length) short.push(`${spec.motors.length - leads} of the motors ha${spec.motors.length - leads === 1 ? "s" : "ve"} no 2-pin plug on the board for ${spec.motors.length - leads === 1 ? "its" : "their"} leads`)
			return cables.length ? short : ["cables: the chassis has no main board placed, so no cable is measured"]
		})(),
	]
}

// Each fastener fits the hole it goes in: a machine screw passes its clearance hole, the board's screw the board's hole.
export function hardwareFit(s: ContractSnapshot, spec: ChassisSpec | null = chassisSpec(s), cat: MechCatalog = loadMechCatalog(ROOT)): string[] {
	if (!spec) return []
	const out: string[] = []
	const lines = robotPartLines(s, cat)
	const thread = (item: string) => (cat.hardware ?? []).find((h) => h.mpn === lines.find((l) => l.item === item)?.mpn)?.threadMm
	const caster = thread("caster screw")
	if (caster !== undefined && spec.caster && spec.caster.holeDiaMm <= caster) out.push(`caster hole ${spec.caster.holeDiaMm} mm is smaller than the M${caster} screw`)
	// A motor nothing can hold at the design's axle height: the printed cradle needs its wall above the motor.
	for (const x of spec.motors) if (x.mount.kind === "cradle-too-shallow") out.push(`the ${x.side} motor's axle is ${x.axleDropMm} mm under the plate, but the printed cradle needs ${x.mount.needMm} mm (its ${CRADLE_WALL_MM} mm wall above the motor) and no bracket in catalog/mechanics.json motorMounts fits the motor at that height: raise the plate (clearanceMm) by ${+(x.mount.needMm - x.axleDropMm).toFixed(1)} mm or choose a motor a bracket fits`)
	const sensorT = thread("sensor screw")
	if (sensorT !== undefined && spec.sensor.holeDiaMm <= sensorT) out.push(`sensor bracket hole ${spec.sensor.holeDiaMm} mm is smaller than the M${sensorT} screw`)
	// Each board's screw (by its hole) against its hole and its standoff's pilot; a thread the catalog has no screw for is
	// said too, not left off the list.
	const threads = new Set(lines.filter((l) => l.item === "board screw").map((l) => (cat.hardware ?? []).find((h) => h.mpn === l.mpn)?.threadMm))
	for (const b of spec.boards.filter((x) => x.holes.length)) {
		const hole = b.screwHoleMm ?? spec.boardScrew.boardHoleMm, pilot = b.pilotMm ?? spec.boardScrew.pilotMm
		const t = boardScrew(hole).threadMm
		if (!threads.has(t)) { out.push(`${b.name}: no M${t} self-tapping screw in catalog/mechanics.json hardware for its ${hole} mm holes`); continue }
		if (hole <= t) out.push(`${b.name}: board hole ${hole} mm is smaller than the M${t} screw`)
		if (pilot >= t) out.push(`${b.name}: the standoff's ${pilot} mm pilot leaves the M${t} self-tapping screw nothing to cut`)
	}
	return out
}

// A bulk carton: far more parts than a robot build needs at a price that would distort its total (Fastener SuperStore's
// 3,000 screws for $108.09). A big cheap pack (Elecrow's 200 M2 screws for $2) is still a hobby buy.
const BULK_PACK = 100, BULK_USD = 20
const isBulk = (link: BuyLink, usd: number) => (link.packQty ?? 1) > BULK_PACK && usd > BULK_USD
// A line in USD from the shop's own price per pack (or cut piece), as linePrice computes it and the cost check repeats it.
export const lineUsdOf = (shopEach: number, packs: number, rate: number) => Math.round(Math.round(shopEach * packs * 100) / 100 * rate * 100) / 100

export interface LinePrice {
	packs: number // what the price is multiplied by: packs bought, or pieces cut
	shopPrice: { price: number; currency: string } | null // one pack's (or cut piece's) price as the shop states it
	unitUsd: number | null // the same in USD (converted at USD_PER: an ESTIMATE when not USD)
	lineUsd: number | null // unitUsd × packs; null when the price can't be trusted (problem says why)
	source: "live" | "listed" | null
	estimatedRate: boolean
	basis: string // how the line was computed, for the parts list
	problem: string | null
	// A fastener dear for its kind (over SPREAD × its typical piece price, price-bounds.ts) or a listing the catalog marks:
	// said on the line and kept in the total.
	outlier?: string
}

// One line's price from its link's explicit rule (BuyLink.per) and the page's offer, else the catalog's listed price:
// the quantity break for the count bought, a per-length price times the cut, never a range's low end (BRI-141). A unit
// price outside its item's range (tools/price-bounds.ts, from the catalog's own spread) is left out of the total.
export function linePrice(l: RobotPartLine, link: BuyLink, offer: Offer | null, bounds: Bounds | null = loadBounds()): LinePrice {
	const rule = link.per ?? ((link.packQty ?? 1) > 1 ? "pack" : "piece")
	const byLength = typeof rule === "object"
	const packs = byLength ? l.qty : Math.ceil(l.qty / (link.packQty ?? 1))
	const none = (problem: string | null): LinePrice => ({ packs, shopPrice: null, unitUsd: null, lineUsd: null, source: null, estimatedRate: false, basis: "no price", problem })
	if (byLength && !l.cutMm) return none(`the shop prices it per ${rule.lengthMm} mm of length and the line states no cut length`)
	// The page's offer when it states one price under our rule; else the catalog's listed price (dated).
	let problem: string | null = null
	let src: { price: number; currency: string; tiers?: { min: number; max: number | null; price: number }[]; source: "live" | "listed" } | null = null
	// Our variant's price on a page that sells several: from its variant table, or its offer when that names our SKU.
	if (offer && link.variant) {
		const v = offer.variants?.find((x) => x.sku === link.variant)
		if (v) offer = { ...offer, price: v.price, tiers: undefined, range: undefined }
		else if (offer.sku !== link.variant) {
			problem = `the page's price is for ${offer.sku ? `its variant ${offer.sku}` : "a variant it doesn't name"}, not ours (${link.variant})`
			offer = null
		}
	} else if (offer?.variants && new Set(offer.variants.map((x) => x.price)).size > 1) {
		problem = `the page sells ${offer.variants.length} variants at different prices and the catalog names none of them`
		offer = null
	}
	if (offer && offer.price !== null) {
		const pagePer = offer.perLengthMm ?? null
		if (byLength && pagePer !== rule.lengthMm) problem = pagePer === null ? `the page's price isn't per length; the catalog's rule is per ${rule.lengthMm} mm` : `the page prices per ${pagePer} mm; the catalog's rule is per ${rule.lengthMm} mm`
		else if (!byLength && pagePer !== null) problem = `the page prices per ${pagePer} mm of length; the catalog's rule is per ${rule}`
		else src = { price: offer.price, currency: (offer.currency ?? "USD").toUpperCase(), tiers: offer.tiers, source: "live" }
	} else if (offer?.range) problem = `the page shows ${offer.range.low}–${offer.range.high}${offer.currency ? ` ${offer.currency}` : ""} across its variants; ours can't be told`
	if (!src && link.listed) src = { price: link.listed.price, currency: link.listed.currency.toUpperCase(), tiers: link.listed.tiers, source: "listed" }
	if (!src) return none(problem)
	const count = byLength ? l.qty : packs
	const unit = offerUnitPrice({ price: src.price, currency: src.currency, availability: "unknown", leadDays: null, tiers: src.tiers }, count)!
	// A cut piece: the page's own formula when the catalog states it (restPerMm), else its length pro rata.
	const each = !byLength ? unit : rule.restPerMm !== undefined ? unit + (l.cutMm! - rule.lengthMm) * rule.restPerMm : (unit * l.cutMm!) / rule.lengthMm
	// A piece costs what the shop states, to the shop's own precision (LCSC prices pieces in hundredths of a cent: lead-2,
	// 10 Dec 2026: 100 × $0.6261 is $62.61, not $63.00); a computed cut length rounds to the cent the shop charges.
	const exact = !byLength && subCent(each)
	const shopPrice = { price: exact ? Math.round(each * 1e4) / 1e4 : Math.round(each * 100) / 100, currency: src.currency }
	const rate = currentRates().usdPer[src.currency]
	if (rate === undefined) return { ...none(`${src.price} ${src.currency}: no exchange rate for it`), shopPrice, source: src.source }
	// Each piece at the shop's stated price (a cut piece in whole pence/cents), the line rounded to the cent; USD at the rate.
	// The cost check repeats exactly this (src/tools/cost.ts).
	const unitUsd = exact ? Math.round(shopPrice.price * rate * 1e4) / 1e4 : Math.round(shopPrice.price * rate * 100) / 100
	const lineUsd = lineUsdOf(shopPrice.price, packs, rate)
	const tierNote = src.tiers && src.tiers.length > 1 ? ` (its price for ${count})` : ""
	const basis = byLength
		? rule.restPerMm !== undefined
			? `${l.qty} × ${l.cutMm} mm at ${money(unit, src.currency)} for the first ${rule.lengthMm} mm + ${rule.restPerMm} ${src.currency}/mm (the shop's formula)${tierNote}`
			: `${l.qty} × ${l.cutMm} mm at ${money(unit, src.currency)} per ${rule.lengthMm} mm${tierNote}`
		: `${packs} × ${rule === "pack" ? `pack of ${link.packQty}` : "piece"} at ${money(unit, src.currency, exact)}${tierNote}`
	const estimatedRate = src.currency !== "USD"
	const b = bounds?.items[l.item]
	let outlier: string | undefined
	if (b) {
		const v = b.per === "metre" ? (l.cutMm ? (unitUsd / l.cutMm) * 1000 : null) : unitUsd / (rule === "pack" ? link.packQty ?? 1 : 1)
		// Held, never dropped: the line stays in the cost as unpriced with this reason, counted and named beside the total
		// (lead-2, 9 Dec 2026: "price held: $X a piece is outside … (N× its kind's typical $T), likely a misread").
		if (v !== null && (v < b.min || v > b.max)) {
			const r = b.typical ? v / b.typical : null
			const vsTypical = r !== null ? `${r >= 1 ? `${Math.round(r)}×` : `1/${Math.round(1 / r)} of`} its kind's typical $${b.typical!.toFixed(2)}` : `the catalog's ${b.from} listing${b.from > 1 ? "s" : ""} × ${bounds!.spread}`
			return { packs, shopPrice, unitUsd, lineUsd: null, source: src.source, estimatedRate, basis, problem: `price held: $${v.toFixed(2)} a ${b.per} is outside $${b.min}–$${b.max} for ${withArticle(l.item)} (${vsTypical}), likely a misread: check the page; left out of the total` }
		}
		if (v !== null && b.typical !== undefined && v > b.typical * bounds!.spread)
			outlier = `an outlier for its kind: $${v.toFixed(2)} a piece, against a typical $${b.typical.toFixed(2)} for ${withArticle(kindOfItem(l.item))} in the catalog; a local hardware shop sells these for cents`
	}
	const marked = src.source === "listed" ? link.listed?.outlier : undefined
	if (marked) outlier = outlier ? `${outlier}; ${marked}` : marked
	return { packs, shopPrice, unitUsd, lineUsd, source: src.source, estimatedRate, basis, problem: src.source === "listed" ? problem : null, ...(outlier ? { outlier } : {}) }
}

function fromCheck(l: RobotPartLine, link: BuyLink, c: OfferCheck): RobotPartCheck {
	const o = c.offer
	// Not checked live: the catalog's dated stock answer when it was one (out of stock, back-ordered, discontinued).
	const status: RobotLineStatus = c.status !== "live" ? (link.listed?.stock ?? "not checked") : o!.availability === "unknown" ? "stock unknown" : o!.availability
	const stockNote = c.status !== "live" && link.listed?.stock ? ` · ${link.listed.stock} at ${link.supplier} on ${link.listed.checked}` : ""
	const shipsNote = link.listed?.shipsFrom ? ` · ${link.supplier} ships from ${link.listed.shipsFrom}` : ""
	const p = linePrice(l, link, c.status === "live" ? o : null)
	const listedNote = p.source === "listed" ? ` · listed ${link.listed!.price} ${link.listed!.currency} on ${link.listed!.checked}${link.listed!.note ? `, ${link.listed!.note}` : ""}` : ""
	const bulk = p.unitUsd !== null && isBulk(link, p.unitUsd)
	// A live price more than LISTED_GAP from the catalog's listed one at the same count (BRI-141 audit PR1): kept, but
	// flagged for a re-check (a sale, a different variant or pack, a moved price) and the listing re-dated.
	const listedP = p.source === "live" && link.listed ? linePrice(l, link, null) : null
	const gap = listedP?.lineUsd && p.lineUsd !== null ? (p.lineUsd - listedP.lineUsd) / listedP.lineUsd : null
	const recheck = gap !== null && Math.abs(gap) > LISTED_GAP ? `the live price $${p.lineUsd!.toFixed(2)} is ${gap > 0 ? "+" : ""}${Math.round(gap * 100)}% from the $${listedP!.lineUsd!.toFixed(2)} listed on ${link.listed!.checked}: re-check the page and re-date the listing` : null
	const bulkNote = bulk ? ` · sold only by the carton of ${link.packQty} ($${p.unitUsd}): buy a small pack locally` : ""
	return {
		...l,
		packs: p.packs,
		status,
		supplier: link.supplier,
		url: link.url,
		unitUsd: p.unitUsd,
		shopPrice: p.shopPrice && p.shopPrice.currency !== "USD" ? p.shopPrice : null,
		// A shop that sells only bulk cartons (Fastener SuperStore: 3,000 screws for $108.09) prices a hobby build wrong:
		// such a line is left out of the total and says so (run 9's package, 16 Nov 2026: four M2.5 screws counted $432).
		lineUsd: bulk ? null : p.lineUsd,
		...(p.lineUsd !== null || p.shopPrice ? { priceBasis: p.basis } : {}),
		...(p.source ? { priceSource: p.source } : {}),
		...(p.estimatedRate && p.lineUsd !== null && !bulk ? { estimatedRate: true } : {}),
		...(p.problem ? { priceProblem: p.problem } : {}),
		...(link.listed?.vat ? { vat: link.listed.vat } : {}),
		...(link.listed?.vat === "inc" && link.listed.vatCountry ? { vatCountry: link.listed.vatCountry } : {}),
		...(recheck ? { recheck } : {}),
		...(p.outlier && p.lineUsd !== null && !bulk ? { outlier: p.outlier } : {}),
		leadDays: o?.leadDays ?? null,
		checkedAt: c.checkedAt,
		...deliveryWords(link, c.status === "live" ? (o?.leadDays ?? null) : null, c.checkedAt),
		note: c.note + (p.lineUsd !== null ? ` · ${p.basis}${p.estimatedRate ? ` ≈ $${p.unitUsd!.toFixed(2)} each, estimated exchange rate` : ""}` : "") + (p.problem ? ` · ${p.problem}` : "") + listedNote + bulkNote + stockNote + shipsNote,
	}
}

// When the chosen shop sends the part: a live page's stated lead time, else the listing's own words with their date.
export function deliveryWords(link: BuyLink, leadDays: number | null, checkedAt: string | null): { delivery?: string } {
	if (leadDays !== null) return { delivery: `ships in ${leadDays} day${leadDays === 1 ? "" : "s"} (${link.supplier}'s page${checkedAt ? `, ${checkedAt.slice(0, 10)}` : ""})` }
	const d = link.listed?.delivery
	return d ? { delivery: `${d} (${link.supplier}, ${link.listed!.checked})` } : {}
}

// Each line's links in order until one shop answers with an Offer; the first link's refusal is kept when none does.
async function checkLines(lines: RobotPartLine[], opts: { live: boolean; fetch?: typeof fetch; now?: () => Date; gentle?: boolean }): Promise<RobotPartCheck[]> {
	const checked: RobotPartCheck[] = []
	for (const l of lines) {
		const blank = { status: "not checked" as const, supplier: l.buy[0]?.supplier ?? null, url: l.buy[0]?.url ?? null, unitUsd: null, lineUsd: null, leadDays: null, checkedAt: null }
		if (!l.buy.length) {
			const withheld = withheldWhy(l.mpn)
			const anywhere = l.orderSpec ? ` · buy at any shop: ${l.orderSpec}` : ""
			checked.push({ ...l, ...blank, note: (withheld ?? "no shop in the catalog") + anywhere, ...(withheld ? { priceProblem: withheld + anywhere } : {}) })
			continue
		}
		// Not checked live (a mock run, offline): the catalog's dated listed price, through the same arithmetic (BRI-141).
		// The link to price from: one the catalog lists a price for and doesn't list as unavailable; else one with a price
		// though listed unavailable (its status says so, and the cost check reports it); else the first.
		if (!opts.live) {
			const link = l.buy.find((b) => b.listed && !listedUnavailable(b)) ?? l.buy.find((b) => b.listed) ?? l.buy[0]
			checked.push({ ...fromCheck(l, link, { url: link.url, status: "offline", offer: null, checkedAt: "", note: "not checked live (mock run)" }), checkedAt: null })
			continue
		}
		// The first link in stock wins; past an out-of-stock answer the next shop or alternative is tried (run 9's
		// package, 16 Nov 2026: the 200 mm STEMMA QT cable was out, the 300 mm one in stock). Else the first answer.
		let first: RobotPartCheck | null = null
		let answered: RobotPartCheck | null = null
		let found: RobotPartCheck | null = null
		// Shops measured not to answer (UNREADABLE_SHOPS) aren't asked: when no other link is left, the line says why.
		const askable = l.buy.filter((b) => readableShop(b.url))
		if (!askable.length) {
			const h = shopHost(l.buy[0].url)
			checked.push({ ...fromCheck(l, l.buy[0], { url: l.buy[0].url, status: "refused", offer: null, checkedAt: "", note: `not checked: ${h} ${UNREADABLE_SHOPS[h]}, and the catalog has no other shop for it` }), checkedAt: null })
			continue
		}
		for (const link of askable) {
			const c = fromCheck(l, link, await checkOffer(link.url, { fetch: opts.fetch, now: opts.now, gentle: opts.gentle }))
			first ??= c
			if (c.status !== "not checked") answered ??= c
			if (c.status === "in stock") {
				found = c
				break
			}
		}
		const pick = found ?? answered ?? first!
		checked.push(pick === first || !answered || pick === answered ? pick : { ...pick, note: `${pick.note} · ${first!.supplier}'s link: ${first!.status}` })
	}
	return checked.map((c, i) => withPassedOver(lines[i], c))
}

// gapUsd: the chosen line less this one, both ex VAT (a VAT-inclusive side taken out at its country's rate, said in
// assumed); null with notComparable when a side's VAT can't be taken out (lead-2, 9 Dec 2026: like with like, or no number).
export type PassedOver = { supplier: string; lineUsd: number; status: string; checked: string; vat?: "inc" | "ex"; exUsd?: number; gapUsd: number | null; assumed?: string; notComparable?: string }
// A line's price ex VAT: as is when the shop states ex VAT; an incl.-VAT price less its country's rate (VAT_RATES),
// labelled as assumed; null when the basis isn't stated or the country's rate isn't known.
function exVat(usd: number, vat: "inc" | "ex" | undefined, country: string | undefined): { usd: number; assumed?: string } | null {
	if (vat === "ex") return { usd }
	const rate = vat === "inc" && country ? VAT_RATES[country.toUpperCase()] : undefined
	if (rate === undefined) return null
	return { usd: Math.round((usd / (1 + rate)) * 100) / 100, assumed: `assumed ${Math.round(rate * 1000) / 10} % ${country!.toUpperCase()} VAT` }
}
// The cheapest listing of the same part that's cheaper than the chosen one but listed unavailable (out of stock,
// back-ordered, discontinued), with its dated status; none when the chosen line is the cheapest or unpriced. Compared ex
// VAT on both sides; when one side's VAT can't be taken out, it's named as not comparable, with no gap.
export function withPassedOver(l: RobotPartLine, c: RobotPartCheck): RobotPartCheck {
	if (c.lineUsd === null) return c
	const mine = exVat(c.lineUsd, c.vat, c.vatCountry)
	let best: (PassedOver & { cmp: number }) | null = null
	for (const b of l.buy) {
		if (b.url === c.url || !b.listed || !listedUnavailable(b)) continue
		const p = linePrice(l, b, null)
		if (p.lineUsd === null) continue
		const theirs = exVat(p.lineUsd, b.listed.vat, b.listed.vatCountry)
		const both = mine && theirs
		const cmp = both ? theirs.usd : p.lineUsd
		if (cmp >= (both ? mine.usd : c.lineUsd) || (best && best.cmp <= cmp)) continue
		const assumed = both ? [mine.assumed, theirs.assumed].filter(Boolean).join(", ") : ""
		best = {
			cmp,
			supplier: b.supplier,
			lineUsd: p.lineUsd,
			status: b.listed.stock!,
			checked: b.listed.checked,
			...(b.listed.vat ? { vat: b.listed.vat } : {}),
			...(both ? { exUsd: theirs.usd, gapUsd: Math.round((mine.usd - theirs.usd) * 100) / 100 } : { gapUsd: null, notComparable: c.vat && b.listed.vat ? "one price includes VAT" : "one price doesn't state its VAT basis" }),
			...(assumed ? { assumed } : {}),
		}
	}
	if (!best) return c
	const { cmp: _cmp, ...passedOver } = best
	return { ...c, passedOver }
}

// What a total is made of: lines priced from the shop's page today, from the catalog's dated listed price, converted at
// an estimated exchange rate, and the lines with no price (each named: never silently left out of the total).
export interface PriceCheck {
	live: boolean
	checkedAt: string
	lines: number
	verified: number // priced from the shop's own page today
	listed: number // priced from the catalog's listed price (dated)
	estimated: number // of the priced lines, converted from another currency at an estimated rate
	unpriced: { item: string; why: string }[]
	totalUsd: number | null
}

// Why a line has no price, saying what happened: no shop, a page read that stated none, a carton too big to count,
// or no read at all (a mock prices from the catalog's dated listings only; a refused page is never read). It said
// "the shop states no price" for all of these, unread pages included (lead-2, 8 Dec 2026).
export function unpricedWhy(c: RobotPartCheck): string {
	if (c.priceProblem) return c.priceProblem
	if (!c.url) return "no shop in the catalog"
	const carton = /sold only by the carton of (\d+)/.exec(c.note)?.[1]
	if (c.unitUsd !== null) return `sold only by the carton${carton ? ` of ${carton}` : ""}: buy a small pack locally`
	if (c.status !== "not checked") return "the shop states no price"
	const refused = /^not checked: (.*?)(?: · |$)/.exec(c.note)?.[1]
	return refused ? `no price read: ${refused}` : "no price read yet: the page wasn't read live and the catalog has no dated price for it"
}

export function priceCheckOf(checked: RobotPartCheck[], live: boolean, at: string): PriceCheck {
	const priced = checked.filter((c) => c.lineUsd !== null)
	return {
		live,
		checkedAt: at.slice(0, 10),
		lines: checked.length,
		verified: priced.filter((c) => c.priceSource === "live").length,
		listed: priced.filter((c) => c.priceSource === "listed").length,
		estimated: priced.filter((c) => c.estimatedRate).length,
		unpriced: checked.filter((c) => c.lineUsd === null).map((c) => ({ item: c.item, why: unpricedWhy(c) })),
		totalUsd: priced.length ? Math.round(priced.reduce((s, c) => s + c.lineUsd!, 0) * 100) / 100 : null,
	}
}

// "$X for 17 of 25 lines (12 checked on the shops' pages today, 5 from the catalog's listed prices; 6 at an estimated
// exchange rate), plus 8 unpriced: ...; checked 2026-12-04" or "... not checked live (mock run)".
export function priceCheckText(p: PriceCheck): string {
	const n = p.verified + p.listed
	const parts = [p.verified ? `${p.verified} checked on the shops' pages` : "", p.listed ? `${p.listed} from the catalog's listed prices` : ""].filter(Boolean).join(", ")
	const head = p.totalUsd === null ? "no price for any line" : `$${p.totalUsd.toFixed(2)} for ${n} of ${p.lines} lines (${parts}${p.estimated ? `; ${p.estimated} at an estimated exchange rate` : ""})`
	const un = p.unpriced.length ? `, plus ${p.unpriced.length} unpriced: ${[...new Set(p.unpriced.map((u) => u.item))].join(", ")}` : ""
	return `${head}${un}; ${p.live ? `checked ${p.checkedAt}` : "not checked live (mock run)"}`
}

// A line that can't be had now: out of stock, on backorder or discontinued.
const CANT_HAVE: RobotLineStatus[] = ["out of stock", "backorder", "discontinued"]

// Every line's stock and price, the best pick first. A line whose best pick can't be had now has its alternatives (best
// first, as parts-list.ts ranked them: never by shop or commission) checked too, and the first in stock is the one to
// order now, with what it gives up; the line itself stays the best pick, so waiting stays an option.
// gentle: false only in a test, by name (offers.ts checkOffer).
export async function checkRobotParts(lines: RobotPartLine[], opts: { live: boolean; fetch?: typeof fetch; now?: () => Date; buyer?: Buyer; gentle?: boolean }): Promise<RobotParts> {
	// The buyer's country orders each line's shops (ships there, no customs border, lower delivery cost, then the
	// catalog's order); the part itself stays the one the checks chose.
	const buyer = opts.buyer ?? buyerCountry()
	const fx = currentRates().usdPer
	const toUsd = (a: number, c: string) => (fx[c.toUpperCase()] ? a * fx[c.toUpperCase()] : null)
	lines = lines.map((l) => ({ ...l, buy: linksForBuyer(l.buy, buyer.country, toUsd), ...(l.alternatives ? { alternatives: l.alternatives.map((a) => ({ ...a, buy: linksForBuyer(a.buy, buyer.country, toUsd) })) } : {}) }))
	const checked = await checkLines(lines, opts)
	for (const [i, l] of lines.entries()) {
		if (!l.alternatives?.length || !opts.live || !CANT_HAVE.includes(checked[i].status)) continue
		const alts = await checkLines(l.alternatives.map((a) => ({ item: l.item, mpn: a.mpn, qty: l.qty, packs: Math.ceil(l.qty / (a.buy[0]?.packQty ?? 1)), buy: a.buy })), opts)
		const withGives = alts.map((c, j) => ({ ...c, gives: l.alternatives![j].gives }))
		const now = withGives.find((c) => c.status === "in stock")
		checked[i] = { ...checked[i], alternativeChecks: withGives, ...(now ? { orderNow: now } : {}) }
	}
	// Each line's shop's delivery to the buyer, and the shops the order goes to.
	if (buyer.country) for (const c of checked) {
		if (c.url) c.ship = shipFact(c.url, buyer.country)
		// An ex-VAT price from a shop selling inside the buyer's own country: the buyer pays its VAT on top.
		const rate = VAT_RATES[buyer.country]
		if (c.vat === "ex" && c.lineUsd !== null && rate !== undefined && c.ship?.from === buyer.country) {
			c.lineUsd = Math.round(c.lineUsd * (1 + rate) * 100) / 100
			c.vatAdded = { country: buyer.country, rate }
			c.vat = "inc"
			c.note += ` · ${buyer.country} VAT ${Math.round(rate * 1000) / 10}% added (the shop's price is ex VAT)`
		}
		if (c.orderNow?.url) c.orderNow = { ...c.orderNow, ship: shipFact(c.orderNow.url, buyer.country) }
	}
	const priced = checked.filter((c) => c.lineUsd !== null)
	const knownUsd = priced.length ? Math.round(priced.reduce((s, c) => s + c.lineUsd!, 0) * 100) / 100 : null
	const items = (st: RobotLineStatus[]) => checked.filter((c) => st.includes(c.status)).map((c) => c.item)
	const bad = items(["out of stock", "discontinued", "backorder"])
	const unchecked = items(["not checked"])
	const leads = checked.map((c) => c.leadDays).filter((d): d is number => d !== null)
	const noun = checked.some((c) => c.why) ? "machine parts" : "robot parts"
	const pc = priceCheckOf(checked, opts.live, (opts.now ?? (() => new Date()))().toISOString())
	const summary = !opts.live
		? `${checked.length} ${noun} · ${priceCheckText(pc)}`
		: [
				`${checked.length} ${noun}`,
				priceCheckText(pc),
				items(["in stock"]).length ? `${items(["in stock"]).length} in stock` : "",
				bad.length ? `out of stock: ${bad.join(", ")}` : "",
				unchecked.length ? `not checked: ${unchecked.join(", ")}` : "",
				leads.length ? `longest stated lead time ${Math.max(...leads)} days` : "no lead time stated",
			]
				.filter(Boolean)
				.join(" · ")
	const byShop = new Map<string, ShipFact & { lines: number }>()
	for (const c of checked) {
		if (!c.ship) continue
		const k = c.ship.host || hostOf(c.url ?? "")
		byShop.set(k, { ...c.ship, lines: (byShop.get(k)?.lines ?? 0) + 1 })
	}
	const swapped = checked.filter((c) => c.orderNow)
	const orderNowUsd = swapped.length ? Math.round(checked.reduce((n, c) => n + ((c.orderNow ?? c).lineUsd ?? 0), 0) * 100) / 100 : undefined
	return { lines: checked, knownUsd, priceCheck: pc, ...(orderNowUsd !== undefined ? { orderNowUsd } : {}), buyer, ...(byShop.size ? { shipping: [...byShop.values()] } : {}), warn: bad.length > 0, summary, live: opts.live }
}

// hardwareFit as violations: the mechanics engineer owns the parts the fasteners go through.
// The bought parts' unsourced figures, as warnings (contract/part-unverified.ts), for the parts this design's list names.
export function unsourcedPartChecks(s: ContractSnapshot, cat: MechCatalog = loadMechCatalog(ROOT)) {
	let lines: RobotPartLine[] = []
	try {
		lines = robotPartLines(s, cat)
	} catch {
		return []
	}
	const entries = Object.values(cat).flatMap((v) => (Array.isArray(v) ? (v as { mpn?: string }[]).filter((x) => typeof x?.mpn === "string") : [])) as { mpn: string }[]
	return unsourcedBoughtChecks(lines, entries)
}
export function hardwareChecks(s: ContractSnapshot, spec?: ChassisSpec | null, cat?: MechCatalog): { kind: "hardware-misfit"; message: string; fields: ["mechanics"]; affects: ["mechanics"] }[] {
	return hardwareFit(s, spec === undefined ? chassisSpec(s) : spec, cat).map((message) => ({ kind: "hardware-misfit" as const, message: `fastener doesn't fit: ${message}`, fields: ["mechanics"] as ["mechanics"], affects: ["mechanics"] as ["mechanics"] }))
}
