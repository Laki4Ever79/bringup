// A stepper machine's whole parts list (the user, 30 Nov 2026: "cnc machines are missing hardware parts in the parts
// list. Shouldn't we include all the mechanics, all the parts that need printing, all the bearings, screws, linear rails
// or whatever are user's preferences if there are any or we do deciding for them"). Every bought part a mill or a printer
// needs, from its contract's cnc field and catalog/mechanics.json: the steppers, each axis's drive (lead screw, nut,
// coupler and end supports, or belt, pulley and idler), the rails cut to length, the frame's extrusion cut list with its
// brackets, T-nuts and screws, the motor and rail screws, and the machine's own parts (spindle and e-stop, or hotend,
// heated bed and fans) and brick.
//
// Who chose each line: the design (a contract field: the motor, screw, rail, spindle), the brief (its summary names
// it: "2040 extrusion"), or Bringup by default, with the one-line reason. Quantities that come from the frame's shape
// (the cut list, the bracket count, belt lengths) are ESTIMATES for the generic frame below, and say so.
//
// The best pick and its alternatives (the user, 30 Nov 2026: "flag to user that E3D is the optimal choice but that we can
// order an alternative right away or wait for them to be in stock"): candidates of a kind that pass the design's numbers,
// ranked by how well they meet them, then catalog order. Nothing about shops or affiliate tags enters the ranking (the
// user: "definitely don't to commision over function"); robot-parts.ts checkRobotParts then checks stock on the best and,
// when it can't be had, on the alternatives, and says what each gives up.
import type { ContractSnapshot } from "../contract/types.ts"
import { readFileSync } from "node:fs"
import { brickPick, sustainedA, type MachinePart, type MechCatalog, type PlugFamily, type PowerBrickPart } from "../mechanics/catalog.ts"
import { hotendMinWatts, isPrint, type CncAxis, type CncSpec, type PrintSpec } from "./types.ts"
import { listedUnavailable, USD_PER, type BuyLink, type RobotPartLine } from "../tools/robot-parts.ts"
import { everyListing } from "../tools/shop-terms.ts"
import { lcscListedPrice } from "../tools/lcsc-read.ts"
import { BED_TCO_HOLD_MARGIN_C, pickBedCutoff } from "./print-checks.ts"
import { DEFAULT_REPEAT_MM, machinePrintedParts, PRINTED_CLAMP_MM, toolMmOf } from "../printer/printed-parts.ts"

type WithBuy = { mpn: string; buy?: BuyLink[]; kind?: string; [k: string]: unknown }
const r1 = (n: number) => Math.round(n * 10) / 10

// The generic frame (an ESTIMATE, labelled in every line it sizes): a base rectangle of the footprint, two uprights of
// the frame's height and a beam across their tops (a mill's gantry, a printer's X carriage beam), one bracket per joint
// face (two on a 20x40 profile).
const FRAME_PIECES = (w: number, d: number, h: number, profile: [number, number]) => [
	{ lengthMm: w, qty: 2, what: "base front and back" },
	{ lengthMm: d - 2 * profile[0], qty: 2, what: "base sides, between the front and back" },
	{ lengthMm: h, qty: 2, what: "uprights" },
	{ lengthMm: w, qty: 1, what: "beam across the uprights" },
]
// Joints: the base's 4 corners, each upright on the base, the beam on each upright.
const FRAME_JOINTS = 4 + 2 + 2
// Belt length per belt axis: twice the travel plus the carriage and both pulleys' wrap (100 mm), an ESTIMATE.
const BELT_EXTRA_MM = 100
// The rail's block plus 10 mm at each end past the travel (HIWIN's end distance), so the block never leaves the rail.
const RAIL_END_MM = 10
// The T-slot an M5 frame screw goes into, for its length (lead-2, 7 Dec 2026: "screw length from the clamped stack plus
// the nut's engagement"). Misumi's 2014 catalog, read by hand 7 Dec 2026: p2_529 (HFS5-2020: lip 2, cavity 4, core 8, so
// the slot is 6 deep) and p2_557 (5-series drop-in nuts PACK-HNTP/HNTA: 3.2 thick at the thread). RobotDigg publishes no
// drawing: its profile is assumed equal to Misumi HFS5. marginMm keeps the tip off the core (our assumption); a screw
// with under 2/3 of the nut's thread engaged is flagged (lead-2's ruling).
export const SLOT = {
	lipMm: 2,
	depthMm: 6,
	nutMm: 3.2,
	marginMm: 0.5,
	minEngage: 2 / 3,
	basis: "RobotDigg profile assumed equal to Misumi HFS5 (catalog p2_529, nuts p2_557)",
} as const
// Lengths a frame screw might come in, for naming one the catalog doesn't stock yet.
const M5_LENGTHS = [6, 8, 10, 12, 14, 16, 18, 20, 25, 30]
// The longest screw whose tip stays off the slot's core, from what's stocked (else the standard length, unstocked).
export function slotScrew(clampedMm: number, stocked: number[]): { lengthMm: number; intoMm: number; engageMm: number; low: boolean; stocked: boolean } {
	const ceiling = clampedMm + SLOT.depthMm - SLOT.marginMm
	const pick = (ls: number[]) => ls.filter((l) => l <= ceiling + 1e-9 && l - clampedMm > SLOT.lipMm).sort((x, y) => y - x)[0]
	const inStock = pick(stocked)
	const lengthMm = inStock ?? pick(M5_LENGTHS) ?? Math.floor(ceiling)
	const intoMm = Math.round((lengthMm - clampedMm) * 10) / 10
	const engageMm = Math.round(Math.max(0, Math.min(SLOT.nutMm, intoMm - SLOT.lipMm)) * 10) / 10
	return { lengthMm, intoMm, engageMm, low: engageMm < SLOT.nutMm * SLOT.minEngage, stocked: inStock !== undefined }
}

// NEMA 17's face: four M3 screws.
const MOTOR_SCREWS = 4
// The printer's filament: 1.75 mm (every hotend in catalog/mechanics.json is a 1.75 mm one).
export const FILAMENT_MM = 1.75

export interface Alternative {
	mpn: string
	buy: BuyLink[]
	gives: string // what it gives up against the best pick, in one line
}
export interface MachineLine extends RobotPartLine {
	why: string
	chosen: "design" | "brief" | "default"
	covers?: string // the contract field this line stands for (the coverage check reads it)
	alternatives?: Alternative[]
	// The mechanics agent picked another part for this line (cnc.partPicks) that doesn't meet the design: not taken.
	pickRefused?: string
}

// A kind's candidates that meet `ok`, best first (BRI-141): function, then price, then catalog order. `score` lower is
// better (how far from the design's numbers); among parts that fit equally, the one with the lower dated listed price
// (a part with none after those with one). A discontinued part is never a candidate. Affiliate tags are never an input.
// A part whose only listings are at held shops (tools/shop-terms.ts) has a price we may not use, and its missing price
// must not change the design either (lead-2 and lead-6, 7 Dec 2026: parts are chosen by fit): among equal fits it keeps
// its own place in the catalog's order, and the priced parts fill the other places cheapest first. No held shop's price
// or stock is read for this.
export function rankCandidates<T extends WithBuy>(list: T[], ok: (p: T) => boolean, score: (p: T) => number = () => 0): T[] {
	const price = (p: T) => listedUsd(p) ?? Infinity
	// Among equal fits, a part some shop has before one every shop lists as unavailable (BRI-141 audit PR6).
	const gone = (p: T) => ((p.buy ?? []).length && (p.buy ?? []).every((b) => listedUnavailable(b)) ? 1 : 0)
	const heldOnly = (p: T) => listedUsd(p) === null && everyListing(p).length > (p.buy ?? []).length
	const fit = list
		.map((p, i) => ({ p, i }))
		.filter(({ p }) => !p.discontinued && ok(p))
		.sort((a, b) => score(a.p) - score(b.p) || gone(a.p) - gone(b.p) || a.i - b.i)
	const out: T[] = []
	for (let k = 0; k < fit.length; ) {
		let e = k
		while (e < fit.length && score(fit[e].p) === score(fit[k].p) && gone(fit[e].p) === gone(fit[k].p)) e++
		const group = fit.slice(k, e)
		const others = group.filter((x) => !heldOnly(x.p)).sort((a, b) => price(a.p) - price(b.p) || a.i - b.i)
		for (const x of group) out.push(heldOnly(x.p) ? x.p : others.shift()!.p)
		k = e
	}
	return out
}

// A part's lowest dated listed price for one unit (a piece, a pack, or its per-length unit), in USD at the estimated
// rates; null when no link lists one. Only for ranking parts that fit equally: totals come from linePrice.
// A held shop's listing (tools/shop-terms.ts) never counts: its price isn't ours to use.
export function listedUsd(p: WithBuy): number | null {
	const usd = (p.buy ?? []).flatMap((b) => (b.listed && USD_PER[b.listed.currency] ? [b.listed.price * USD_PER[b.listed.currency]] : []))
	return usd.length ? Math.min(...usd) : null
}

const packs = (qty: number, buy: BuyLink[] | undefined) => Math.ceil(qty / (buy?.[0]?.packQty ?? 1))
function lineOf(item: RobotPartLine["item"], part: WithBuy | undefined, fallbackMpn: string, qty: number, why: string, chosen: MachineLine["chosen"], covers?: string): MachineLine {
	// Each LCSC link with no listing of its own priced from the dated LCSC listing (lcscListedPrice): one source for LCSC
	// prices, the model rule as on the board's lines.
	const buy = ((part?.buy ?? []) as BuyLink[]).map((b) => {
		if (b.listed || !/lcsc\.com/i.test(b.url ?? "")) return b
		const l = lcscListedPrice(b.url!, part?.mpn ?? fallbackMpn, qty)
		return l ? { ...b, listed: { price: l.price, currency: l.currency, checked: l.checked, tiers: l.tiers, ...(l.vat ? { vat: l.vat } : {}) }, per: b.per ?? ("piece" as const) } : b
	})
	// LCSC sells at its minimum and in its multiple: the line buys that count, as the board's lines do (orderOf).
	const lcscCount = buy.length && !(part?.buy ?? [])[0]?.listed && /lcsc\.com/i.test(buy[0].url ?? "") ? lcscListedPrice(buy[0].url!, part?.mpn ?? fallbackMpn, qty)?.count : undefined
	return { item, mpn: part?.mpn ?? fallbackMpn, qty, packs: lcscCount ?? packs(qty, buy), buy, why, chosen, ...(covers ? { covers } : {}), ...(typeof part?.orderSpec === "string" ? { orderSpec: part.orderSpec } : {}) }
}
const BOARD_PARTS = JSON.parse(readFileSync(new URL("../../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; plugIn?: unknown }[]
const byMpn = <T extends { mpn: string }>(list: T[] | undefined, mpn: string | undefined) => (mpn ? (list ?? []).find((p) => p.mpn === mpn) : undefined)
const kinds = (cat: MechCatalog, kind: MachinePart["kind"]) => (cat.machine ?? []).filter((m) => m.kind === kind) as (MachinePart & WithBuy)[]
// Whether a length part can give a piece this long: a fixed stock length the shop sells (stockLengthMm: RobotDigg's 300 to
// 1200 mm extrusion, its 5 m belt roll; one piece per cut, the rest offcut), or a cut-to-size part within its limits.
const fitsLength = (p: Record<string, unknown>, mm: number) =>
	typeof p.stockLengthMm === "number" ? mm <= p.stockLengthMm : mm <= ((p.maxLengthMm as number | undefined) ?? Infinity) && mm >= ((p.minLengthMm as number | undefined) ?? 0)
const stockNote = (p: Record<string, unknown> | undefined, mm: number) => (typeof p?.stockLengthMm === "number" ? `; bought as a ${p.stockLengthMm} mm piece and cut to ${mm} mm` : "")

// The frame's extrusion: what the brief's summary names ("2040", "20x40"), else 2040 for a mill (stiffer under the cut's
// side load) and 2020 for a printer (no cutting load: lighter and cheaper).
function frameProfile(s: ContractSnapshot, spec: CncSpec): { profile: [number, number]; chosen: MachineLine["chosen"]; why: string } {
	const named = /\b(20)\s*[x×]?\s*(20|40)\b/i.exec(s.values.requirements?.summary ?? "")
	if (named) return { profile: [20, Number(named[2])], chosen: "brief", why: `the brief names ${named[1]}${named[2]} extrusion` }
	return isPrint(spec)
		? { profile: [20, 20], chosen: "default", why: "chosen for you: 2020, a printer's frame carries no cutting load" }
		: { profile: [20, 40], chosen: "default", why: "chosen for you: 2040, stiffer than 2020 under the cut's side load" }
}

// The brick: mechanics/catalog.ts brickPick, the same pick the input checks judge.
const brickFor = (spec: CncSpec, cat: MechCatalog, jack: PlugFamily | null) => brickPick(spec.input, cat, jack)

// The enclosed supply's safety note: on its line, in the wiring notes and the guide.
export const MAINS_SAFETY =
	"MAINS: wire it unplugged; set the supply's 115/230 V switch to your mains before first power-on; earth the frame and the supply's FG terminal to the inlet's earth; cover the supply's L/N terminals; if you are not sure, use the desktop brick instead"

// How many of a bought item a printer prints instead (BRI-144: printed-parts.ts, the parts whose checks pass).
export function printedQty(s: ContractSnapshot, cat: MechCatalog, item: string): number {
	const spec = s.values.cnc as CncSpec | undefined
	if (!spec) return 0
	return machinePrintedParts(spec, cat, s.values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(s.values.cncTargets)).filter((p) => p.made === "printed" && p.replaces === item).reduce((n, p) => n + p.qty, 0)
}

// The lines with every printed part bought instead (allBought): the cost's "No printer? Buy these instead".
export function cncPartLines(s: ContractSnapshot, cat: MechCatalog, jack: { plugMm?: [number, number]; mates?: string } | null = null, opts: { allBought?: boolean } = {}): MachineLine[] {
	const spec = s.values.cnc as CncSpec | undefined
	if (!spec) return []
	const out: MachineLine[] = []
	const add = (l: MachineLine | null) => l && l.qty > 0 && out.push(l)
	const drive = (cat.driveTrain ?? []) as WithBuy[]
	const hw = (cat.hardware ?? []) as unknown as (WithBuy & { kind: string; threadMm: number; lengthMm?: number })[]
	// The cheapest screw of the size; a head kind first when the part it goes into asks for one (the D2020CF corner fitting:
	// "M5*8 Button Socket Cap Screw is recommended", no drawing to say a cap head clears).
	const screw = (thread: number, length: number, head?: string) =>
		rankCandidates(hw.filter((h) => h.kind === "screw" && h.threadMm === thread && h.lengthMm === length && !h.selfTapping) as (typeof hw[number] & WithBuy)[], () => true, (h) => (head && (h as Record<string, unknown>).head !== head ? 1 : 0))[0]
	// The mechanics agent's picks (cnc.partPicks, BRI-141): a picked part goes first among those that meet the design;
	// a pick that doesn't meet it is never taken (the line's why says so).
	const picks = spec.partPicks ?? {}
	const refused: { item: string; why: string }[] = []
	const ranked = <T extends WithBuy>(item: string, list: T[], ok: (p: T) => boolean, score?: (p: T) => number): T[] => {
		const r = rankCandidates(list, ok, score)
		const want = picks[item]
		if (!want) return r
		const hit = r.find((p) => p.mpn === want)
		if (!hit) refused.push({ item, why: `${want} ${list.some((p) => p.mpn === want) ? "doesn't meet the design" : "isn't in the catalog for it"}` })
		return hit ? [hit, ...r.filter((p) => p !== hit)] : r
	}

	// Steppers: every axis's motors, and a printer's extruder.
	const motorCount = new Map<string, { n: number; axes: string[] }>()
	const motor = (mpn: string, n: number, axis: string) => {
		const m = motorCount.get(mpn) ?? { n: 0, axes: [] }
		motorCount.set(mpn, { n: m.n + n, axes: [...m.axes, n > 1 ? `${axis} ×${n}` : axis] })
	}
	for (const a of spec.axes) motor(a.motor, a.motors, a.name.toUpperCase())
	if (isPrint(spec)) motor((spec as PrintSpec).extruder.motor, 1, "E")
	for (const [mpn, m] of motorCount) add(lineOf("stepper", byMpn(cat.steppers, mpn) as WithBuy | undefined, mpn, m.n, `the design's motor (${m.axes.join(", ")})`, "design", "cnc.axes[].motor"))

	// Each axis's drive.
	let endSupports = 0
	let endSupportPart: (MachinePart & WithBuy) | undefined
	const beltAxes: { axis: CncAxis; lengthMm: number }[] = []
	for (const a of spec.axes) {
		if (a.screw) {
			const ls = byMpn(drive, a.screw)
			add(lineOf("lead screw", ls, a.screw, a.motors, `the design's ${a.name.toUpperCase()} screw`, "design", "cnc.axes[].screw"))
			const lead = ls?.leadMm, dia = ls?.diameterMm
			const nut = drive.find((d) => d.kind === "leadnut" && d.leadMm === lead && d.diameterMm === dia)
			add(lineOf("lead nut", nut, `lead nut for ${a.screw}`, a.motors, "chosen for you: the catalog's nut for that screw's lead and diameter", "default"))
			const coupler = drive.find((d) => d.kind === "coupler" && Array.isArray(d.boresMm) && (d.boresMm as number[]).includes(5) && (d.boresMm as number[]).includes(Number(dia)))
			add(lineOf("coupler", coupler, `5 mm to ${dia ?? "?"} mm coupler`, a.motors, "chosen for you: the motor's 5 mm shaft to the screw", "default"))
			endSupports += 2 * a.motors
		} else if (a.belt) {
			beltAxes.push({ axis: a, lengthMm: 2 * (a.travelMm + BELT_EXTRA_MM) })
			const pulley = ranked("pulley", drive as WithBuy[], (d) => d.kind === "pulley" && d.teeth === a.belt!.pulleyTeeth && d.pitchMm === a.belt!.pitchMm && d.boreMm === 5)[0]
			add(lineOf("pulley", pulley, `GT${a.belt.pitchMm} ${a.belt.pulleyTeeth}T pulley, 5 mm bore`, a.motors, `the design's ${a.belt.pulleyTeeth}-tooth pulley on the ${a.name.toUpperCase()} motor`, "design", "cnc.axes[].belt"))
			const idler = ranked("idler", kinds(cat, "idler"), (p) => p.pitchMm === a.belt!.pitchMm && p.boreMm === 5)[0]
			add(lineOf("idler", idler, `GT${a.belt.pitchMm} idler, 5 mm bore`, a.motors, "chosen for you: a toothed idler for the belt's far end", "default"))
		}
	}
	if (endSupports) {
		const es = ranked("end support", kinds(cat, "end-support"), (p) => p.boreMm === 8)[0]
		endSupportPart = es
		add(lineOf("end support", es, "8 mm lead-screw end support", endSupports, "chosen for you: a bearing block at each end of every screw (the motor end fixed by the coupler, the far end floating)", "default"))
	}
	if (beltAxes.length) {
		const total = beltAxes.reduce((n, b) => n + b.lengthMm * b.axis.motors, 0)
		const cutMm = Math.round(r1(total / 1000) * 1000)
		// The cheapest belt that gives the total in one piece: a roll at least that long, or a cut-to-size belt.
		const belt = ranked("belt", kinds(cat, "belt-open"), (p) => p.pitchMm === beltAxes[0].axis.belt!.pitchMm && p.widthMm === 6 && fitsLength(p, cutMm))[0]
		const roll = typeof belt?.stockLengthMm === "number" ? `one ${r1(belt.stockLengthMm / 1000)} m roll, cut to the lengths` : `${r1(total / 1000)} m cut to length`
		const l = lineOf("belt", belt, "GT2 6 mm open belt", 1, `the design's GT2 belts: ${beltAxes.map((b) => `${b.axis.name.toUpperCase()} ${b.lengthMm} mm`).join(", ")} (an estimate: twice the travel plus ${BELT_EXTRA_MM} mm); buy ${roll}`, "design", "cnc.axes[].belt")
		// Bought as one piece: cut to the total at a per-length price, or the shortest roll that holds it.
		add({ ...l, mpn: `${l.mpn}, ${r1(total / 1000)} m`, cutMm })
	}

	// Rails: one per driven side (a gantry driven at both ends has two), each the travel plus the block and both ends,
	// cut from the catalog's length.
	const railLines = new Map<string, { n: number; cuts: string[]; part?: WithBuy; rail: string }>()
	for (const a of spec.axes) {
		const railPart = byMpn(cat.rails, a.rail)
		const need = a.travelMm + (railPart?.blockLengthMm ?? 45) + 2 * RAIL_END_MM
		const len = ranked("rail", kinds(cat, "rail-length"), (p) => p.rail === a.rail && (p.lengthMm as number) >= need, (p) => p.lengthMm as number)[0]
		const key = len?.mpn ?? `${a.rail} rail, ${Math.ceil(need)} mm`
		const r = railLines.get(key) ?? { n: 0, cuts: [], part: len, rail: a.rail }
		railLines.set(key, { ...r, n: r.n + a.motors, cuts: [...r.cuts, `${a.name.toUpperCase()} ${a.motors > 1 ? `${a.motors} × ` : ""}${Math.ceil(need)} mm`] })
	}
	let railScrews = 0
	for (const [key, r] of railLines) {
		// A rail from another maker than the design's names it (Olimex's generic MGN12 for HIWIN's MGN12H: the same 45 × 27 ×
		// 13 mm block) and says so: the maker's preload and accuracy class aren't the design's.
		const generic = r.part && !String(r.part.mpn).includes(r.rail.split(" ")[0]) ? ` (a generic ${r.rail.split(" ").at(-1)!.replace(/H$/, "")} rail from another maker, its block the same size as the ${r.rail}'s: its preload and accuracy class aren't ${r.rail.split(" ")[0]}'s)` : ""
		add(lineOf("rail", r.part, key, r.n, `the design's ${r.rail} rail${generic}, with its block; cut to ${r.cuts.join(", ")} (travel + block + ${RAIL_END_MM} mm each end)`, "design", "cnc.axes[].rail"))
		const pitch = (r.part?.holePitchMm as number | undefined) ?? 25
		for (const c of r.cuts) {
			const m = /(?:(\d+) × )?(\d+) mm/.exec(c)!
			railScrews += (Number(m[1] ?? 1)) * (Math.floor((Number(m[2]) - 2 * RAIL_END_MM) / pitch) + 1)
		}
	}

	// The frame.
	const f = frameProfile(s, spec)
	const [w, d] = spec.frame.footprintMm
	const cuts = new Map<number, { qty: number; what: string[] }>()
	for (const piece of FRAME_PIECES(w, d, spec.frame.heightMm, f.profile)) {
		const c = cuts.get(piece.lengthMm) ?? { qty: 0, what: [] }
		cuts.set(piece.lengthMm, { qty: c.qty + piece.qty, what: [...c.what, piece.what] })
	}
	// One profile family for the whole frame (lead-6's BRI-147 audit L1: a shop's 300-600 mm V-slot and its 1-1.2 m
	// profile of another kind shouldn't meet in one frame): a family is one product page (its pieces share a profile and
	// finish), and the frame takes the cheapest family that holds every cut; per cut only when no family holds them all.
	const profiled = kinds(cat, "extrusion").filter((p) => Array.isArray(p.profileMm) && (p.profileMm as number[])[1] === f.profile[1])
	const familyOf = (p: WithBuy) => String((p as Record<string, unknown>).family ?? p.buy?.[0]?.url ?? p.mpn)
	const cheapestIn = (ps: (MachinePart & WithBuy)[], mm: number) => ranked("extrusion", ps, (p) => fitsLength(p, mm))[0]
	const families = [...new Set(profiled.map(familyOf))].map((k) => profiled.filter((p) => familyOf(p) === k))
	const whole = families
		.filter((ps) => [...cuts.keys()].every((mm) => cheapestIn(ps, mm)))
		.map((ps) => ({ ps, usd: [...cuts].reduce((n, [mm, c]) => n + (listedUsd(cheapestIn(ps, mm)!) ?? Infinity) * c.qty, 0) }))
		.sort((a, b) => a.usd - b.usd)[0]
	const longest = Math.max(0, ...profiled.map((p) => (typeof p.stockLengthMm === "number" ? p.stockLengthMm : ((p.maxLengthMm as number | undefined) ?? 0))))
	for (const [lengthMm, c] of cuts) {
		const ext = cheapestIn(whole?.ps ?? profiled, lengthMm)
		const mixed = !whole && ext ? "; no one product line holds every cut, so the frame mixes two (check the slot fits the same T-nuts)" : ""
		const none = ext ? "" : `; no catalog piece is ${lengthMm} mm or longer (the longest is ${longest} mm): unpriced`
		const l = lineOf("extrusion", ext, `${f.profile.join("")} extrusion`, c.qty, `${f.why}; ${c.what.join(" and ")} (the generic frame's cut list, an estimate)${stockNote(ext, lengthMm)}${mixed}${none}`, f.chosen, "cnc.frame")
		add({ ...l, mpn: `${l.mpn}, cut to ${lengthMm} mm`, cutMm: lengthMm })
	}
	const perJoint = f.profile[1] >= 40 ? 2 : 1
	const brackets = FRAME_JOINTS * perJoint
	// A printer prints its own corner brackets where they pass their checks (BRI-144): only the rest are bought.
	const bracketsBought = opts.allBought ? brackets : Math.max(0, brackets - printedQty(s, cat, "corner bracket"))
	add(lineOf("corner bracket", ranked("corner bracket", kinds(cat, "corner-bracket"), (p) => p.forProfileMm === 20 && p.screwThreadMm === 5)[0], "20-series corner bracket", bracketsBought, `chosen for you: ${perJoint} per frame joint, ${FRAME_JOINTS} joints (an estimate for the generic frame)${bracketsBought < brackets ? `; ${brackets - bracketsBought} printed instead` : ""}`, "default"))
	// The printed parts' feet (py/cnc_printed.py): two M5 into T-nuts per motor mount, and two for a mill's spindle clamp.
	const motorsAll = [...motorCount.values()].reduce((n, m) => n + m.n, 0)
	const printedFeet = 2 * motorsAll + (isPrint(spec) ? 0 : 2)
	// A printer's other printed parts on the frame (BRI-144, py/cnc_printed.py): two M5 per idler mount, one per endstop
	// holder (M5x8), one per foot (M5x10: its head sunk 5.5 mm in the foot's counterbore, 4.5 mm of plastic under it).
	const printedQ = (name: string) => (!opts.allBought ? machinePrintedParts(spec, cat, s.values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(s.values.cncTargets)).filter((p) => p.made === "printed" && p.name === name).reduce((n, p) => n + p.qty, 0) : 0)
	const idlerMounts = printedQ("idler-mount")
	const onFrame = 2 * idlerMounts + printedQ("endstop-holder")
	const feet = printedQ("foot")
	const tnutsFrame = brackets * 2 + endSupports * 2 + printedFeet + onFrame
	add(lineOf("t-nut", rankCandidates(kinds(cat, "t-nut"), (p) => p.threadMm === 5)[0], "M5 T-nut for 20-series", tnutsFrame + feet, `chosen for you: two per bracket, per screw end support and per printed mount (${motorsAll} motor mounts${isPrint(spec) ? "" : ", the spindle clamp"})${onFrame + feet ? `, ${onFrame + feet} for the printed idler mounts, endstop holders and feet` : ""}`, "default"))
	// One M5 per T-nut, its length from what it clamps (SLOT). The bought corner fitting takes its maker's M5x8 button head
	// (RobotDigg: "M5*8 Button Socket Cap Screw is recommended"); everything else by the slot rule.
	if (bracketsBought) add(lineOf("frame screw", screw(5, 8, "button"), "M5x8 button head screw", bracketsBought * 2, "chosen for you: one per T-nut of the bought corner fittings; a button head, as the fitting's maker recommends", "default"))
	const stockedM5 = [...new Set(hw.filter((h) => h.kind === "screw" && h.threadMm === 5 && !h.selfTapping).map((h) => h.lengthMm as number))]
	const groups: { what: string; qty: number; clampedMm: number }[] = [
		{ what: "printed corner brackets", qty: (brackets - bracketsBought) * 2, clampedMm: PRINTED_CLAMP_MM["corner-bracket"] },
		{ what: "screw end supports' feet", qty: endSupports * 2, clampedMm: (endSupportPart?.clampMm as number | undefined) ?? Number.NaN },
		{ what: "printed motor mounts", qty: 2 * motorsAll, clampedMm: PRINTED_CLAMP_MM["motor-mount"] },
		{ what: "the printed spindle clamp's back", qty: isPrint(spec) ? 0 : 2, clampedMm: PRINTED_CLAMP_MM["spindle-clamp"] },
		{ what: "printed idler mounts", qty: 2 * idlerMounts, clampedMm: PRINTED_CLAMP_MM["idler-mount"] },
		{ what: "printed endstop holders", qty: printedQ("endstop-holder"), clampedMm: PRINTED_CLAMP_MM["endstop-holder"] },
		{ what: "printed feet (up into the bottom rail)", qty: feet, clampedMm: PRINTED_CLAMP_MM.foot },
	]
	const byLength = new Map<number, { qty: number; parts: string[]; low: string[]; stocked: boolean; unknown: string[] }>()
	for (const g of groups.filter((g) => g.qty > 0)) {
		// A part whose clamped thickness no source gives: the length the bought fittings take, and the line says so.
		const known = Number.isFinite(g.clampedMm)
		const r = known ? slotScrew(g.clampedMm, stockedM5) : { lengthMm: 8, intoMm: Number.NaN, engageMm: Number.NaN, low: false, stocked: stockedM5.includes(8) }
		const e = byLength.get(r.lengthMm) ?? { qty: 0, parts: [], low: [], stocked: r.stocked, unknown: [] }
		e.qty += g.qty
		e.parts.push(known ? `${g.what} (${g.clampedMm} mm: ${r.intoMm} mm into the slot, ${r.engageMm} of the nut's ${SLOT.nutMm} mm thread)` : g.what)
		if (r.low) e.low.push(g.what)
		if (!known) e.unknown.push(g.what)
		byLength.set(r.lengthMm, e)
	}
	for (const [L, e] of [...byLength].sort((x, y) => x[0] - y[0])) {
		const flags = [
			e.low.length ? `; under ${Math.round(SLOT.minEngage * 100)} % of the nut's thread engaged for ${e.low.join(", ")}: thin the part or add a washer` : "",
			e.unknown.length ? `; no source gives the clamped thickness of ${e.unknown.join(", ")}, so its length isn't checked` : "",
			e.stocked ? "" : `; no M5x${L} in catalog/mechanics.json yet: unpriced`,
		].join("")
		add(lineOf("frame screw", e.stocked ? screw(5, L) : undefined, `M5x${L} screw`, e.qty, `chosen for you: one per T-nut through ${e.parts.join("; ")}; the longest stocked length whose tip stays ${SLOT.marginMm} mm off the slot's core (lip ${SLOT.lipMm}, slot ${SLOT.depthMm} deep, nut ${SLOT.nutMm}: ${SLOT.basis})${flags}`, "default"))
	}
	// Each printed idler mount's axle: an M5 bolt through the cheek (20 mm) and the idler's bore (about 9 mm), its nut beyond.
	if (idlerMounts) {
		add(lineOf("idler axle", screw(5, 30), "M5x30 screw", idlerMounts, "chosen for you: the idler's axle through the printed mount's cheek and its 5 mm bore", "default"))
		add(lineOf("idler nut", hw.find((h) => h.kind === "nut" && h.threadMm === 5), "M5 hex nut", idlerMounts, "chosen for you: the idler axle's nut", "default"))
	}
	add(lineOf("motor screw", screw(3, 10), "M3x10 socket head cap screw", MOTOR_SCREWS * motorsAll, "chosen for you: four per NEMA 17 face, through the printed motor mount's 5 mm plate", "default"))
	add(lineOf("rail screw", screw(3, 8), "M3x8 socket head cap screw", railScrews, "chosen for you: one per rail hole (25 mm pitch); into M3 T-nuts in the extrusion's slot", "default"))
	add(lineOf("t-nut", rankCandidates(kinds(cat, "t-nut"), (p) => p.threadMm === 3)[0], "M3 T-nut for 20-series", railScrews, "chosen for you: under each rail screw", "default"))

	// The machine's own parts.
	if (isPrint(spec)) {
		const p = spec as PrintSpec
		// The hotend that meets the design's heater: its volts, at least its top temperature; the closest heater watts first.
		// The hotend: the design's volts and top temperature, a heater the supply is sized for (≤ watts) and, only when the
		// design states a heat-up or flow target, the power that target needs; then the cheapest (BRI-141 phase 2b).
		const printC = (s.values as { cncTargets?: { hotendC?: number } }).cncTargets?.hotendC ?? p.hotend.maxC
		const minW = hotendMinWatts(p.hotend, printC)
		const target = [p.hotend.heatUpS ? `${printC} °C in ${p.hotend.heatUpS} s` : "", p.hotend.flowMm3S ? `${p.hotend.flowMm3S} mm³/s` : ""].filter(Boolean).join(" and ")
		const hotends = ranked("hotend", kinds(cat, "hotend"), (h) => h.volts === spec.input.volts && (h.maxC as number) >= p.hotend.maxC && (h.heaterW as number) <= p.hotend.watts && (h.heaterW as number) >= minW)
		const hw = hotends[0]?.heaterW as number | undefined
		const stronger = hotends.map((h) => h.heaterW as number).filter((w) => hw !== undefined && w > hw)
		// Its only shop held (tools/shop-terms.ts): first by fit in the catalog's order, its price not compared.
		const heldPick = hotends[0] && listedUsd(hotends[0]) === null && everyListing(hotends[0] as { buy?: BuyLink[] }).length > 0
		const hotWhy = `chosen for you: the ${heldPick ? "first" : "cheapest"} ${spec.input.volts} V hotend to ${p.hotend.maxC} °C${heldPick ? " in the catalog's order" : ""}${target ? ` meeting the design's ${target} (≥ ${minW} W, an estimate)` : " (the design states no heat-up or flow target)"}${heldPick ? " (its only shop's terms forbid automated use, so its price isn't compared)" : ""}${stronger.length ? `; ${hw} W: slower heat-up than ${Math.max(...stronger)} W` : ""}${hotends[0]?.thermistor ? `; its thermistor (${hotends[0].thermistor}) sets the firmware's table` : ""}`
		add(withAlternatives(lineOf("hotend", hotends[0], `${spec.input.volts} V hotend to ${p.hotend.maxC} °C, at most ${p.hotend.watts} W${target ? `, ${target}` : ""}`, 1, hotWhy, "default", "cnc.hotend"), hotends.slice(1), (alt) => gives(alt, hotends[0])))
		const beds = ranked("heated bed", kinds(cat, "heated-bed"), (b) => b.volts === p.bed.volts && (b.watts as number) <= p.bed.watts + 1e-9 && (b.sizeMm as number[])[0] >= p.bed.sizeMm[0] && (b.sizeMm as number[])[1] >= p.bed.sizeMm[1], (b) => (b.sizeMm as number[])[0] * (b.sizeMm as number[])[1])
		add(lineOf("heated bed", beds[0], `${p.bed.volts} V ${p.bed.watts} W bed, at least ${p.bed.sizeMm.join(" × ")} mm`, 1, `chosen for you: ${p.bed.volts} V, at most the design's ${p.bed.watts} W (the brick's budget), covering ${p.bed.sizeMm.join(" × ")} mm${beds[0] ? `; ${(beds[0].sizeMm as number[]).join(" × ")} mm` : ""}`, "default", "cnc.bed"))
		// The bed's thermal cutoff (the user's decision, 4 Dec 2026): off the board, wired by the user, so its line says how.
		const tco = pickBedCutoff(p.bed, cat.thermalCutoffs ?? [])
		add(lineOf("bed thermal cutoff", (tco ?? undefined) as WithBuy | undefined, `a one-shot thermal cutoff holding at least ${p.bed.maxC + BED_TCO_HOLD_MARGIN_C} °C (none in the catalog fits)`, 1, `chosen for you: ${tco ? `trips at ${tco.tripC} °C and holds ${tco.holdC} °C, over the bed's ${p.bed.maxC} °C top + ${BED_TCO_HOLD_MARGIN_C}` : `the bed's ${p.bed.maxC} °C top + ${BED_TCO_HOLD_MARGIN_C}`}. Bond it to the bed's underside (high-temperature tape or a clamp; never solder its leads near the body) and wire it in series with the e-stop button's normally-closed contact (the e-stop cable to JE1), not in a bed lead: it then breaks only the loop's milliamps, and an overheated bed opens the heaters' and the motors' supply even if the bed's MOSFET failed short`, "default"))
		add(lineOf("fan", rankCandidates(kinds(cat, "fan-axial"), (x) => x.volts === spec.input.volts)[0], p.fans.hotend, 1, `the design's hotend fan (${p.fans.hotend})`, "design", "cnc.fans.hotend"))
		add(lineOf("fan", rankCandidates(kinds(cat, "fan-blower"), (x) => x.volts === spec.input.volts)[0], p.fans.part, 1, `the design's part-cooling fan (${p.fans.part})`, "design", "cnc.fans.part"))
		add(lineOf("extruder drive", ranked("extruder drive", kinds(cat, "extruder-drive"), (x) => x.filamentMm === FILAMENT_MM && x.motor === "NEMA 17")[0], "a direct-drive extruder for NEMA 17", 1, "the extruder's gear and idler on its motor", "default", "cnc.extruder"))
		if (p.estop) add(lineOf("e-stop", byMpn(cat.safety, p.estop) as WithBuy | undefined, p.estop, 1, "the design's emergency stop", "design", "cnc.estop"))
	} else {
		const m = spec as Exclude<CncSpec, PrintSpec>
		add(lineOf("spindle", byMpn(cat.spindles, m.spindle.part) as WithBuy | undefined, m.spindle.part, 1, `the design's spindle (${m.spindle.watts} W at ${m.spindle.volts} V)`, "design", "cnc.spindle"))
		add(lineOf("e-stop", byMpn(cat.safety, m.estop) as WithBuy | undefined, m.estop, 1, "the design's emergency stop", "design", "cnc.estop"))
		if (printedQ("spindle-clamp")) {
			add(lineOf("clamp screw", screw(5, 60), "M5x60 socket head cap screw", 2, "chosen for you: two close the printed spindle clamp across its slit", "default"))
			add(lineOf("clamp nut", hw.find((h) => h.kind === "nut" && h.threadMm === 5), "M5 hex nut", 2, "chosen for you: the clamp screws' nuts", "default"))
		}
	}
	const brick = brickFor(spec, cat, jack)
	const plug = jack ? (jack.plugMm ? `${jack.plugMm[0]} x ${jack.plugMm[1]} mm plug` : `${jack.mates} plug`) : "the board's input plug"
	if (spec.input.kind === "enclosed-psu") {
		add(lineOf("power supply", brick as unknown as WithBuy | undefined, `${spec.input.volts} V ${spec.input.amps} A enclosed supply, screw terminals`, 1, `the design's ${spec.input.volts} V ${spec.input.amps} A input: an enclosed supply on the board's screw terminal, cheaper than a desktop brick but its mains side is wired by you. ${MAINS_SAFETY}`, "design", "cnc.input"))
		const mains = (kind: string) => (cat.mains ?? []).find((x) => x.kind === kind) as WithBuy | undefined
		add(lineOf("mains inlet", mains("iec-inlet-fused-switched"), "IEC C14 panel inlet with switch and 5x20 mm fuse holder", 1, "the supply's mains: switched and fused where the cord comes in, before anything else", "design", "cnc.input"))
		add(lineOf("mains fuse", mains("fuse-5x20-t"), "5x20 mm time-lag fuse T4A 250 V", 2, "the inlet's fuse (time-lag: the supply's inrush), and a spare", "design", "cnc.input"))
		add(lineOf("earth lug", mains("ring-terminal-m4"), "M4 ring terminal for 1.5-2.5 mm² wire", 2, "the protective earth: the inlet's earth to the supply's FG terminal and to the frame", "design", "cnc.input"))
	} else {
		// The board's input is sized for this brick's own overload limit (BRI-145, lead-6: the protection is a property of that
		// exact brick, so the parts list names it; lead-2: "use this brick, or any 24 V supply with overcurrent protection at
		// or below X A").
		const limit = brick ? sustainedA(brick as PowerBrickPart) : null
		const only = brick && limit !== null ? `. Use this brick, or any ${spec.input.volts} V supply whose overcurrent protection acts at or below ${Math.round(limit * 100) / 100} A: the board's input is sized for that; a bigger supply is stopped only by the board's input fuse` : ""
		add(lineOf("power brick", brick as unknown as WithBuy | undefined, `${spec.input.volts} V ${spec.input.amps} A DC brick, ${plug}`, 1, `the design's ${spec.input.volts} V ${spec.input.amps} A input, on the board's ${plug}${only}`, "design", "cnc.input"))
	}
	// A printed part its checks send back to bought (a mill's mount and clamp under the cut, lead-2's item a) keeps its
	// bought line: unpriced while the catalog lists none, never left off the list.
	for (const p of machinePrintedParts(spec, cat, s.values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(s.values.cncTargets)))
		if (p.made === "bought" && !out.some((l) => l.item === p.replaces)) add(lineOf(p.replaces as RobotPartLine["item"], undefined, `${p.replaces} for the ${p.name.replace(/-/g, " ")} (no catalog listing yet: unpriced)`, p.qty, `${p.why.replace(/^bought: /, "bought, not printed: ")}`, "default"))
	// A plug-in input fuse (BRI-145): JLCPCB solders its holder; the fuse itself is bought with the machine's parts and
	// pressed in at assembly. Unpriced until a permitted dated read gives it (lead-6's shop sweep).
	for (const f of (s.values.parts ?? []).filter((p) => p.role === "input-fuse")) {
		const plugIn = (BOARD_PARTS.find((c) => c.mpn === f.mpn)?.plugIn ?? null) as { mpn: string; maker?: string; url?: string; why?: string } | null
		if (plugIn) add(lineOf("input fuse", { mpn: plugIn.mpn, buy: plugIn.url ? [{ supplier: "LCSC", url: plugIn.url }] : [] }, plugIn.mpn, 1, `${f.ref}'s fuse: ${plugIn.why ?? "it plugs into the board's holder"}`, "design", "cnc.input"))
	}
	const lines = merged(out)
	for (const r of refused) {
		const l = lines.find((x) => x.item === r.item)
		if (l) l.pickRefused = r.why
	}
	return lines
}

// One line per part: the same part chosen the same way for several axes (the lead nut and coupler of each screw) adds up.
function merged(lines: MachineLine[]): MachineLine[] {
	const out: MachineLine[] = []
	for (const l of lines) {
		const same = out.find((o) => o.item === l.item && o.mpn === l.mpn && o.chosen === l.chosen && o.covers === l.covers && !o.alternatives && !l.alternatives)
		if (!same) out.push({ ...l })
		else {
			same.qty += l.qty
			same.packs = Math.ceil(same.qty / (same.buy[0]?.packQty ?? 1))
			if (!same.why.includes(l.why)) same.why = `${same.why}; ${l.why}`
		}
	}
	return out
}

// What an alternative hotend gives up against the best one, from their numbers.
function gives(alt: WithBuy, best: WithBuy | undefined): string {
	const out: string[] = []
	const aw = alt.heaterW as number, bw = best?.heaterW as number | undefined
	if (bw !== undefined && aw !== bw) out.push(`a ${aw} W heater for ${bw} W (${aw < bw ? "slower heat-up" : "faster heat-up"})`)
	if (best && alt.thermistor !== best.thermistor) out.push(`a different thermistor (${alt.thermistor}): the firmware's table follows it`)
	if (bw !== undefined && aw === bw && !out.length) out.push("the same numbers from another maker")
	return out.join("; ") || "nothing the design checks"
}
function withAlternatives(l: MachineLine, alts: WithBuy[], g: (a: WithBuy) => string): MachineLine {
	return alts.length ? { ...l, alternatives: alts.map((a) => ({ mpn: a.mpn, buy: (a.buy ?? []) as BuyLink[], gives: g(a) })) } : l
}

// The contract fields a stepper machine's parts list must stand for: a missing one means code dropped a part silently.
export function cncListGaps(s: ContractSnapshot, lines: MachineLine[]): string[] {
	const spec = s.values.cnc as CncSpec | undefined
	if (!spec) return []
	const want = ["cnc.axes[].motor", "cnc.axes[].rail", "cnc.frame", "cnc.input"]
	if (spec.axes.some((a) => a.screw)) want.push("cnc.axes[].screw")
	if (spec.axes.some((a) => a.belt)) want.push("cnc.axes[].belt")
	if (isPrint(spec)) want.push("cnc.hotend", "cnc.bed", "cnc.fans.hotend", "cnc.fans.part", "cnc.extruder", ...((spec as PrintSpec).estop ? ["cnc.estop"] : []))
	else want.push("cnc.spindle", "cnc.estop")
	const have = new Set(lines.map((l) => l.covers).filter(Boolean))
	return want.filter((f) => !have.has(f)).map((f) => `the parts list has no line for ${f}`)
}

// The parts the mechanics agent could pick for one line instead (cnc.partPicks): every catalog part the list takes
// for that item (meets the design), with its listed price, cheapest first. What the scripted mechanics agent answers
// over-budget and price-unavailable with; a model gets the same facts in the violation.
// The items cncPartLines ranks with ranked(): the ones a pick can change.
export const PICKABLE = new Set(["pulley", "idler", "end support", "belt", "rail", "extrusion", "corner bracket", "hotend", "heated bed", "extruder drive"])

// buyable: some shop sells it, a held one too (a part isn't swapped because its only shop's terms forbid our use; lead-2,
// 7 Dec 2026: "Buyable should mean in stock somewhere, not priced by us"). A held shop's stock isn't read, so its listing
// counts as a shop that sells it.
export function pickOptions(s: ContractSnapshot, cat: MechCatalog, item: string): { mpn: string; listedUsd: number | null; buyable: boolean }[] {
	const spec = s.values.cnc as CncSpec | undefined
	if (!spec) return []
	// Only an item the list ranks (PICKABLE) and buys as one part: "fan" is two parts (hotend fan, part blower), "t-nut" M5 and
	// M3, so a pick by item would be ambiguous there.
	if (!PICKABLE.has(item)) return []
	const now = cncPartLines(s, cat).filter((l) => l.item === item)
	if (new Set(now.map((l) => l.mpn.split(", ")[0])).size !== 1) return []
	const all = Object.values(cat).flatMap((x) => (Array.isArray(x) ? (x as WithBuy[]) : []))
	const out: { mpn: string; listedUsd: number | null; buyable: boolean }[] = []
	for (const p of all) {
		if (p.discontinued || out.some((o) => o.mpn === p.mpn)) continue
		const lines = cncPartLines({ ...s, values: { ...s.values, cnc: { ...spec, partPicks: { ...spec.partPicks, [item]: p.mpn } } } } as ContractSnapshot, cat)
		const l = lines.find((x) => x.item === item && !x.pickRefused)
		if (l && (l.mpn === p.mpn || l.mpn.startsWith(`${p.mpn}, `))) out.push({ mpn: p.mpn, listedUsd: listedUsd(p), buyable: everyListing(p as { buy?: BuyLink[] }).length > 0 })
	}
	return out.sort((a, b) => (a.listedUsd ?? Infinity) - (b.listedUsd ?? Infinity))
}
