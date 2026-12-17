import { readFileSync } from "node:fs"
import { dropForbiddenLinks } from "../tools/shop-terms.ts"
import { join } from "node:path"

// Bought drive parts (catalog/mechanics.json). Every number a check uses carries its source: the datasheet or the
// seller's spec table, and where on it. Board parts (the motor driver, the distance sensor) stay in parts.json.

export type Cite = { url: string; where: string }
type Sourced = { mpn: string; source: Record<string, Cite> }

export interface MotorPart extends Sourced {
	ratedV: number
	noLoadRpm: number
	stallTorqueNm: number
	stallA: number
	noLoadA: number
	gearRatio: number
	bodyMm: [number, number, number]
	shaftMm: number
	massG: number
	// A quadrature encoder on the motor shaft (counts per motor revolution, both edges of both channels), its supply range
	// and its plug's pin order.
	encoder?: { cpr: number; minV: number; maxV: number; pullupOhm: number; connector: string; pins: string[] }
}
export interface WheelPart extends Sourced {
	diameterMm: number
	widthMm: number
	shaftMm: number
	massG: number
	tread: "rubber" | "plastic"
}
export interface CasterPart extends Sourced {
	wheelMm: number
	heightMm: number
	swivel: true
	holesMm: [number, number][]
	massG: number
	// A stem caster (a furniture caster's blind hole, no plate): holesMm is empty and the chassis prints a riser with a
	// peg of this bore (riser.ts).
	socket?: { boreMm: number }
}
export interface BatteryPack extends Sourced {
	cells: 1 | 2
	nominalV: number
	fullV: number
	cutoffV: number
	mAh: number
	maxContA: number
	peakA: number
	internalOhm?: number
	internalOhmEstimate?: boolean // no datasheet states it: the value is reasoned, and reports say so
	sizeMm: [number, number, number]
	massG: number
	// Lithium chemistry, whether the pack carries its maker's protection circuit (BMS), and whether it is a manufacturer's
	// cased battery product (a power-tool, laptop or USB power-bank battery): Eurobot's F.4.b exempts LiFePO4 and a
	// maker's BMS in its own solid case; any other lithium pack lives in a certified fireproof bag with a homologated charger.
	chemistry?: "LiPo" | "Li-ion" | "LiFePO4" | "NiMH"
	bms?: boolean
	manufacturerCase?: boolean
	notes?: string
}
// A bought step-down module (no board circuit): it feeds a computer such as a Raspberry Pi 5 from a 2S pack.
// The catalog's 6 V motors on a 2S pack (8.4 V full) exceed the mech-voltage check's 1.3x limit (7.8 V): a 2S robot
// needs a motor duty limit or 12 V motors.
export interface RegulatorPart extends Sourced {
	outV: number
	maxA: number
	inMinV: number
	inMaxV: number
	efficiency: number
	sizeMm: [number, number, number]
	massG: number
	notes?: string
}
// A distance sensor on a small breakout, mounted upright at the chassis front and cabled to the board: the VL53L0X
// looks out of the top of its package, so on a flat board it would see the ceiling.
export interface SensorModule extends Sourced {
	chip: string
	rangeMm: number
	fovDeg: number
	updateMs: number
	i2cAddress: number
	sizeMm: [number, number, number]
	massG: number
	connector: string
	// The breakout's mounting holes from its centre (along its width, along its height), and the screw they take.
	mountHolesMm?: [number, number][]
	mountScrewMm?: number
}
// A bought safety part (catalog safety): an emergency stop button standing through a panel, its contact rated for the
// motors' current (DC13, an inductive load) and voltage, with the minimum load it switches reliably.
export interface SafetyPart extends Sourced {
	kind: "estop"
	colour: string
	contacts: "NC" | "NO"
	headMm: number
	aboveMm: number
	belowMm: number
	bodyMm: number
	panelHoleMm: number
	panelMinMm: number
	panelMaxMm: number
	ratedDcV: number
	dcInductiveA: number
	dcResistiveA: number
	minLoadMa: number
	minLoadV: number
	massG: number
	notes?: string
}
export interface HardwarePart {
	mpn: string
	kind: "screw" | "nut" | "insert" | "bearing" | "rod" | "standoff"
	threadMm: number // the metric thread's nominal diameter (M2 → 2)
	lengthMm?: number
	pitchMm?: number
	heightMm?: number
	acrossFlatsMm?: number
	selfTapping?: boolean // cuts its own thread in a printed pilot hole
	buy?: { supplier: string; url: string; packQty?: number }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
	source: Record<string, { url: string; where: string }>
}

// A bought motor mount (Pololu's micro metal gearmotor bracket): which motor body it fits, how far its mounting face is
// from the motor's axis, and its two holes (across the motor, holeFromGearboxFaceMm behind the gearbox's face).
export interface MotorMountPart extends Sourced {
	kind: "bracket"
	perPack: number
	// The motor cross-section it clamps (width, height): any length (a longer gearbox, an encoder on the back).
	fitsCrossSectionMm: [number, number]
	axleFromFaceMm: number
	holeSpacingMm: number
	holeDiaMm: number
	holeFromGearboxFaceMm: number
	screws: string
	buy?: { supplier: string; url: string; packQty?: number }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
}

// A bought cable: a STEMMA QT (JST SH 4-pin both ends) or a JST PH 2-pin plug with bare leads (a motor's).
export interface CablePart extends Sourced {
	kind: "stemma-qt" | "jst-ph-2-leads"
	lengthMm: number
	awg?: number
	buy?: { supplier: string; url: string; packQty?: number }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
}

// A bought servo (an arm's joints): a hobby PWM servo or a serial bus servo. Torque, current and speed per supply voltage,
// as the datasheet lists them (ascending v); servoAt reads them at the arm's rail. estimates: the keys no primary source
// gives (the hobby servos' ear holes, a stall current sellers disagree on): reports say so.
// A mains power brick (an arm's DC input, ArmSpec.input): its output and plug; the arm's board takes the plug.
export interface PowerBrickPart extends Sourced {
	mpn: string
	volts: number
	amps: number
	plug: string
	// [outer, inner] diameter of the barrel plug, mm: it must match the board's jack (its catalog plugMm).
	plugMm?: [number, number]
	// A plug that isn't a barrel (a 280 W brick's Mini-Fit 2x3): the connector family; the board's header names the same.
	mates?: string
	// The output's tolerance, %, set-up, line and load together (the maker's datasheet); unknown when the maker doesn't
	// publish it. brickMaxV is what the board's input must stand.
	tolerancePct?: number
	mains: string
	// An enclosed supply (LRS-350 class): +V/-V on screw terminals, its mains side wired by the builder. Absent: a desktop
	// brick on a DC plug (plugMm or mates).
	terminals?: "screw"
	// Its overload protection, [min, max] % of rated output power, and how it acts (the maker's datasheet; BRI-145): up to
	// max % it can deliver continuously (hiccup starts above), so the board's input is sized for amps × max %.
	overloadPct?: [number, number]
	overloadMode?: "hiccup" | "constant-current" | "shutdown"
	// The most its own output plug or adapter carries, A, when the maker states it (the GST160A's P1M adapter: 7.5 A).
	plugMaxA?: number
	// Where plugMm's [outer, pin] each come from: "maker" (its datasheet or drawing) or "listing" (a shop's page only);
	// missing counts as listing (the input check holds a listing-only pin; lead-6's N4).
	plugMmFrom?: ("maker" | "listing")[]
	// Its short-circuit output current, A, when the maker states it: what an input fuse must break (lead-6's J4).
	shortCircuitA?: number
	buy?: { supplier: string; url: string; packQty?: number }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
}

// The most a supply delivers continuously, A: its rating times the top of its datasheet overload range (hiccup only starts
// above it; BRI-145, lead-6). Null without an overload range on record.
export const sustainedA = (b: PowerBrickPart) => (b.overloadPct ? (b.amps * b.overloadPct[1]) / 100 : null)
// The catalog supply a design's input names: the parts list's pick (its volts, at least its amps, the smallest), by kind
// (an enclosed supply's screw terminals or a brick's plug).
export function supplyOf(input: { volts: number; amps: number; kind?: string } | undefined, mech: Pick<MechCatalog, "powerBricks"> | undefined): PowerBrickPart | undefined {
	if (!input) return undefined
	return (mech?.powerBricks ?? []).filter((b) => Math.abs(b.volts - input.volts) <= 0.25 && b.amps >= input.amps && (input.kind === "enclosed-psu") === (b.terminals === "screw")).sort((a, b) => a.amps - b.amps)[0]
}

export interface ServoPart extends Sourced {
	control: "pwm" | "ttl-bus"
	minV: number
	maxV: number
	stallNm: { v: number; nm: number }[]
	stallA: { v: number; a: number }[]
	secPer60: { v: number; s: number }[] // no-load speed
	rangeDeg: number
	pulseUs?: [number, number] // pwm: the pulse for 0 and rangeDeg
	massG: number
	bodyMm: [number, number, number]
	earsMm: number // over the mounting ears (a bus servo with none: its body length)
	holesMm: [number, number][] // mounting holes from the output shaft's axis, along the body and across it
	holeDiaMm: number
	spline: string // "25T" etc.
	estimates?: string[]
	buy?: { supplier: string; url: string; packQty?: number }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
}

// A list of {v, value} points read at v: linear between the listed voltages, the nearest end beyond them.
function atV<T extends { v: number }>(pts: T[], v: number, get: (p: T) => number): number {
	const s = [...pts].sort((a, b) => a.v - b.v)
	if (v <= s[0].v) return get(s[0])
	for (let i = 1; i < s.length; i++)
		if (v <= s[i].v) return get(s[i - 1]) + ((get(s[i]) - get(s[i - 1])) * (v - s[i - 1].v)) / (s[i].v - s[i - 1].v)
	return get(s[s.length - 1])
}

// The servo at its supply voltage: stall torque (N·m), stall current (A) and no-load speed (deg/s). Outside the servo's
// rated range it refuses (an SG90 on a 7.4 V rail burns out), naming the servo and its range.
export function servoAt(p: ServoPart, v: number): { stallNm: number; stallA: number; degPerS: number } | { error: string } {
	if (!(v >= p.minV - 1e-9 && v <= p.maxV + 1e-9)) return { error: `${p.mpn} is rated ${p.minV}–${p.maxV} V, not ${v} V` }
	return { stallNm: atV(p.stallNm, v, (x) => x.nm), stallA: atV(p.stallA, v, (x) => x.a), degPerS: 60 / atV(p.secPer60, v, (x) => x.s) }
}

export interface MechCatalog {
	sensors: SensorModule[]
	motors: MotorPart[]
	wheels: WheelPart[]
	casters: CasterPart[]
	batteries: BatteryPack[]
	regulators?: RegulatorPart[]
	// Bought fasteners and the like (robot-parts.ts lists them, counted from the chassis): screws, nuts.
	hardware?: HardwarePart[]
	// Bought drive-train parts (drivetrain.ts): pulleys, belts and the like, each number sourced; a design's
	// mechanics.driveTrain names them by mpn and copies their numbers.
	driveTrain?: (Sourced & { kind: string; [k: string]: unknown })[]
	// Bought cables (chassis.ts robotCables).
	cables?: CablePart[]
	// Bought motor mounts (chassis.ts motorMount).
	motorMounts?: MotorMountPart[]
	// Emergency stop buttons and the like (safety.ts).
	safety?: SafetyPart[]
	// An enclosed supply's mains side (BRI-141 phase 2b): the fused, switched IEC inlet, its fuses, the earth lug.
	mains?: { mpn: string; kind: string; buy?: unknown[]; note?: string; maker?: string; part?: string; standard?: string }[]
	// Servos for an arm's joints (src/arm).
	servos?: ServoPart[]
	powerBricks?: PowerBrickPart[]
	// A CNC's axes and spindle (src/cnc): stepper motors, linear rails, spindles.
	steppers?: StepperPart[]
	rails?: RailPart[]
	spindles?: SpindlePart[]
	// A stepper machine's other bought parts (src/cnc/parts-list.ts): frame extrusion, brackets, T-nuts, lead-screw end
	// supports, open belt, idlers, rail lengths, and a printer's hotend, heated bed, thermistor and fans.
	machine?: MachinePart[]
	// A 3D printer bed's one-shot thermal cutoffs (print-checks.ts pickBedCutoff): off the board, on the bed.
	thermalCutoffs?: ThermalCutoffPart[]
	// Filament spools for printed parts (BRI-144): a printed line is priced as spool price x grams / spoolG.
	filaments?: FilamentPart[]
}

// A filament spool: its material, the spool's weight the listed price is for, and its diameter.
export interface FilamentPart extends Sourced {
	material: "PETG" | "ASA" | "PLA"
	spoolG: number
	filamentMm: number
	gtin13?: string // the spool's EAN, a second identifier (lead-2)
	buy?: { supplier: string; url: string; packQty?: number; listed?: { price: number; currency: string; checked: string; stock?: string; vat?: "inc" | "ex" } }[]
	// What to buy at any shop, in our own words, and what to check on its listing: for a part whose shops we may not link
	// or read (BRI-173, 8 Dec 2026: the rover's caster, screws and leads; AliExpress is link-only, nothing of a listing kept).
	orderSpec?: string
}

// A machine part's kind and its numbers (each sourced, like every catalog value): what parts-list.ts filters by.
export interface MachinePart extends Sourced {
	kind: "extrusion" | "corner-bracket" | "t-nut" | "end-support" | "belt-open" | "idler" | "rail-length" | "hotend" | "heated-bed" | "thermistor" | "fan-axial" | "fan-blower" | "extruder-drive"
	notes?: string
	[k: string]: unknown
}


// A thermal cutoff (TCO): it opens for good at tripC (Tf); holdC (Th) is the most its spot may reach in normal use
// without drift. ratedDcV null: the maker gives no DC rating.
export interface ThermalCutoffPart extends Sourced {
	tripC: number
	holdC: number
	ratedA: number
	ratedAcV: number
	ratedDcV: number | null
	bodyMm: [number, number]
}

// A stepper motor: per-phase rating, and its pull-out torque by speed (from the maker's curve, at pulloutAt's supply).
export interface StepperPart extends Sourced {
	frame: string
	frameMm: number
	bodyMm: number
	shaftMm: number
	ratedA: number
	holdingNm: number
	stepDeg: number
	phaseOhm: number
	phaseMh: number
	massG: number
	pulloutNm: { rpm: number; nm: number }[]
	pulloutAt: { supplyV: number; peakA: number; driver: string }
	notes?: string
}

// A profile linear rail and its carriage: basic load ratings (N) and masses.
export interface RailPart extends Sourced {
	kind: "linear-rail"
	railWidthMm: number
	railHeightMm: number
	heightMm: number
	blockWidthMm: number
	blockLengthMm: number
	dynamicN: number
	staticN: number
	blockMassG: number
	railGPerM: number
}

// A DC spindle: its supply, speed and collet; watts/amps at rated load (often estimates: makers rarely state them).
export interface SpindlePart extends Sourced {
	volts: number
	noLoadRpm: number
	collet: string
	bodyDiaMm: number
	bodyLengthMm: number
	watts: number
	amps: number
	estimates?: string[]
	notes?: string
}

// The brick a design buys (BRI-145, one pick for the parts list and the input checks): the input's volts (±0.25 V), at
// least its amps, an enclosed supply on screw terminals or a brick whose plug the board's input connector takes (the
// same barrel diameters, or the same mates family); the smallest that fits. None without a known connector for a brick.
export type PlugFamily = { plugMm?: [number, number] | number[]; mates?: string }
export function brickPick(input: { volts: number; amps: number; kind?: string } | undefined, mech: Pick<MechCatalog, "powerBricks"> | undefined, jack: PlugFamily | null): PowerBrickPart | undefined {
	if (!input) return undefined
	const plugOk = (b: PlugFamily) => jack !== null && (jack.plugMm && b.plugMm ? b.plugMm[0] === jack.plugMm[0] && b.plugMm[1] === jack.plugMm[1] : !!jack.mates && b.mates === jack.mates)
	const kindOk = (b: PowerBrickPart) => (input.kind === "enclosed-psu" ? b.terminals === "screw" : !b.terminals && plugOk(b))
	return (mech?.powerBricks ?? []).filter((b) => Math.abs(b.volts - input.volts) <= 0.25 && b.amps >= input.amps && kindOk(b)).sort((a, b) => a.amps - b.amps)[0]
}

// The repo's own catalog, read once (code that picks parts without a catalog handed in: wiring-auto.ts brickJackFor).
let repoCatalog: MechCatalog | null = null
export const repoMechCatalog = (): MechCatalog => (repoCatalog ??= loadMechCatalog(join(import.meta.dirname, "../..")))

export function loadMechCatalog(root: string): MechCatalog {
	// Shops whose terms forbid automated use lose their links here, before anything reads them (tools/shop-terms.ts).
	return dropForbiddenLinks(JSON.parse(readFileSync(join(root, "catalog", "mechanics.json"), "utf8")) as MechCatalog)
}

// A catalog part by its mpn. The catalog's mpns carry a description after the part number ("POLOLU-2366 75:1 MP 6V");
// an agent naturally writes the part number alone ("POLOLU-2366"), so that names the part too when it names exactly
// one (real rover run 2, 15 Nov: every lookup of a correct part failed, and the run spent its revisions on it).
export const byMpn = <T extends { mpn: string }>(list: T[], mpn: string): T | undefined => {
	const exact = list.find((p) => p.mpn === mpn)
	if (exact || typeof mpn !== "string" || !mpn.trim()) return exact
	const key = mpn.trim().toLowerCase()
	const hits = list.filter((p) => p.mpn.toLowerCase().split(/\s+/)[0] === key || p.mpn.toLowerCase().startsWith(key + " "))
	return hits.length === 1 ? hits[0] : undefined
}

// The most a brick can put out: nominal × (1 + tolerance). Unknown tolerance: null, never a guess.
export const brickMaxV = (b: { volts: number; tolerancePct?: number }): number | null => (b.tolerancePct === undefined ? null : Math.round(b.volts * (1 + b.tolerancePct / 100) * 1000) / 1000)
