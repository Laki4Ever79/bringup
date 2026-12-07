// A printer's own printed parts, RepRap style (the user, 4 Dec 2026: "I like the reprep's approach where they 3D print
// the 3D printer parts"; BRI-144, plan agreed with lead-2). Printed is the default wherever a part meets its function;
// the bought part stays listed as the alternative ("No printer? Buy these instead").
//
// Each part is checked like any other requirement:
// - heat: its service temperature (its hottest neighbour: a motor's case, the hotend's heatsink; ESTIMATES, labelled)
//   against its material's heat-deflection temperature less HEAT_MARGIN_C. PETG first; ASA only where PETG fails; the
//   bought part where both fail.
// - stiffness: a load-bearing part as a cantilever of its thinnest section, δ = F·L³ / (3·E·I). The load that changes
//   during a print (the moving mass × the axis's acceleration) bends it at most half the machine's repeatability; the
//   steady load (a belt's tension, a weight, preload) shifts it once, which homing absorbs, so it only has to stay
//   within STATIC_LIMIT_MM (the belt keeps its tension).
// - one material where it can be: a build that would need ASA for a single part buys that part instead (lead-2).
//
// Stays metal, never in this list: the 2020 frame, rails, the Z lead screw, pulleys, bearings, fasteners (stiffness and
// wear a print can't give), the bed plate and its Y carriage (under a 100-110 °C bed, above every common filament's HDT,
// and it must stay flat), the hotend, the steppers, the brick and the board. The board's enclosure is the enclosure
// path's (src/tools/enclosure.ts), not this list.
import type { MechCatalog, StepperPart } from "../mechanics/catalog.ts"
import { PRINT_ACCEL_MM_S2 } from "../cnc/print-checks.ts"
import { isPrint, type CncSpec, type PrintSpec } from "../cnc/types.ts"
import { CLAMP_BACK_MM, CLAMP_H_MM, CLAMPED_MM, MILL_RIB_MM, motorFace, motorMountShape, RIB_T_MM, spindleClampShape, type Shape } from "./shapes.ts"
import { gramsOf, hoursOf, plasticMm3 } from "./print-mass.ts"
import { ACCEL_MM_S2, MOVING_KG } from "../cnc/checks.ts"

export type Material = "PETG" | "ASA"
// Heat-deflection temperature at 0.45 MPa and Young's modulus, from typical filament data sheets (ESTIMATES: brands
// differ by ±5 °C and ±15 %). E is knocked down by PRINT_E_FACTOR for a part printed with 3 walls and 40 % infill.
export const MATERIALS: Record<Material, { hdtC: number; eMpa: number }> = {
	PETG: { hdtC: 70, eMpa: 2100 },
	ASA: { hdtC: 95, eMpa: 2000 },
}
export const HEAT_MARGIN_C = 15
export const PRINT_E_FACTOR = 0.6
export const AMBIENT_C = 25
// A NEMA 17's case rise at its rated current (ESTIMATE: 40-50 °C is typical on data sheets), scaled by (I / rated)².
export const MOTOR_RISE_AT_RATED_C = 45
// The hotend's heatsink with its fan on (ESTIMATE): held near the fan's switch-on temperature.
export const HEATSINK_FALLBACK_C = 50
// A GT2 6 mm belt's working tension (ESTIMATE, a common setting), N.
export const BELT_TENSION_N = 20
// The hotend's mass with its heatsink and fans (ESTIMATE), kg.
export const HOTEND_KG = 0.1
// The most a steady load may bend a part (ESTIMATE: a belt mount moving more slackens the belt), mm.
export const STATIC_LIMIT_MM = 0.2
// The repeatability a printer is held to when its targets name none (cncTargets.repeatMm), mm.
export const DEFAULT_REPEAT_MM = 0.05

// The fixed-shape parts' solids (volume, surface), measured on py/cnc_printed.py's build of the scripted printer
// (build123d's exact numbers, 7 Dec 2026): the cost prices from these without building the STLs, and a test rebuilds the
// parts and holds them within SHAPE_TOLERANCE. The motor mounts and the spindle clamp follow their motor and spindle
// (shapes.ts). The 20-series frame sets these; another frame re-measures.
export const PRINTED_SHAPE: Record<string, Shape> = {
	"corner-bracket": { volumeMm3: 3351, areaMm2: 2225 },
	"idler-mount": { volumeMm3: 6322, areaMm2: 3483 },
	"x-carriage": { volumeMm3: 12737, areaMm2: 6134 },
	"extruder-body": { volumeMm3: 31850, areaMm2: 9545 },
	"z-top-support": { volumeMm3: 5229, areaMm2: 3485 },
	"endstop-holder": { volumeMm3: 1735, areaMm2: 1361 },
	"foot": { volumeMm3: 4000, areaMm2: 1859 },
	"cable-clip": { volumeMm3: 281, areaMm2: 447 },
}
export const SHAPE_TOLERANCE = 0.05
// The plastic under each printed part's M5 heads into a T-nut, mm (py/cnc_printed.py CLAMPED and the clamp's back wall):
// the one source lead-3's screw-length rule reads. 4.7 takes an M5x10 and 6.7 an M5x12 at full engagement.
export const PRINTED_CLAMP_MM: Record<string, number> = {
	"xy-motor-mount": CLAMPED_MM, "z-motor-mount": CLAMPED_MM, "motor-mount": CLAMPED_MM, "idler-mount": CLAMPED_MM,
	"endstop-holder": CLAMPED_MM, "corner-bracket": CLAMPED_MM, foot: CLAMPED_MM, "spindle-clamp": CLAMP_BACK_MM,
}
// A printer's motor plates are 6 mm (the stiffness check), a mill's 5 (py/cnc_printed.py PLATE_T).
export const PRINTER_PLATE_MM = 6, MILL_PLATE_MM = 5
// An air-cooled DC spindle's body in a long cut (ESTIMATE: warm to the hand, below 50 °C on maker sheets).
export const SPINDLE_BODY_C = 45

// A mill's printed parts under the cut (lead-2's item a, 7 Dec 2026): the deflection at the tool against TOOL_LIMIT_FRAC of
// the repeatability, PETG only (the cited data below is PETG's).
// The cutting force: the most the spindle's power can push at the tool's edge, Sandvik Coromant's milling formulas
// (cdn.sandvik.coromant.com .../formulas-and-deinitions-for-milling-metric-enu.pdf: torque Mc = Pc × 30 × 10³ / (π × n),
// Nm with Pc in kW and n in rpm), so Fc = 2 × Mc / Dc. An upper bound: a cut can't push harder than the spindle drives it.
// The power is the firmware's cap when the board sets one (spindleMaxW, BRI-145), else the spindle's maker
// rating, or, where the catalog's watts are an estimate, the larger of it and SPINDLE_PROXY_W.
export const SPINDLE_PROXY_W = 180 // a 775-class motor's power, lead-2's proxy (LABELLED: no maker rating; the GS-775MR's catalog 75 W is an estimate too)
export const DEFAULT_TOOL_MM = 3.175 // a 1/8" end mill when the brief names no tool
// From the spindle body's front end (where the clamp sits, flush) to the tool's tip: the ER11 nut and the tool's stick-out
// (ESTIMATE: ~15 mm nut and shaft, ~15 mm tool out of the collet).
export const TOOL_REACH_MM = 30
// The tolerance at the tool: half the repeatability, as the printer's moving-load rule (OURS, not a standard).
export const TOOL_LIMIT_FRAC = 0.5
// PETG for a part that carries the cut, each figure with its source:
// - eMpa: 3DJAKE easyPETG's Technical Data Sheet (v1.0, 01.10.2024, https://3d.nice-cdn.com/upload/file/3DJake_easyPETG.pdf):
//   flexural E-modulus 2190 MPa, ISO 178. The sheet states no print orientation, so it is taken as along the layers (X-Y).
// - zOverXy: across the layers, from Polymaker PolyLite PETG's TDS (V5.2, ISO 527, 2 shells, 100 % infill, 240 °C):
//   Young's modulus Z 1087 ± 79 MPa over X-Y 1472 ± 270 MPa. 3DJAKE gives no Z figure.
// - creep: total over instant strain, Stankevics et al., "Viscoelastic Creep of 3D-Printed PETG Samples", Polymers 2025,
//   17(15), 2075 (doi 10.3390/polym17152075), §4.3: at 50 % of the strength "the creep strain is equal to roughly 5 % of the
//   sample elastic strain" in 5 h, "in 20 h, this strain had doubled", so 1.10 after a 20 h job; at 21 °C. Neither maker
//   sheet gives creep. A part warmer than room (a motor's case) creeps more than this: said in its why.
export const PETG_CUT = { eMpa: 2190, zOverXy: 1087 / 1472, creep: 1.1, creepC: 21 }

export interface PrintedPartSpec {
	name: string
	qty: number
	replaces: string // the bought part it stands in for (its parts-list item), the alternative
	heatFrom: string // its hottest neighbour, in words
	serviceC: number
	// What printing it still needs that the parts list doesn't have yet: the part is bought until it does.
	needs?: string
	// A check its job needs that isn't modelled yet: said in its why and the package's findings, never passed silently.
	unchecked?: string
	// A mill's part under the cut: its compliance at the tool (mm per N, times E in MPa, so δ = forceN × compliance / E),
	// the force, which way its loaded section's layers run (as printed) and the model in words.
	cut?: { forceN: number; staticN?: number; compliance: number; layers: "X-Y" | "Z"; printed: string; model: string; load: string }
	// Load-bearing parts: the cantilever (length L, section b × h, mm), the load that changes during a print and the
	// steady one (N); absent when it carries none.
	beam?: { lengthMm: number; widthMm: number; thickMm: number; dynamicN: number; staticN: number; load: string }
}
export interface PrintedPart extends PrintedPartSpec {
	made: "printed" | "bought"
	material?: Material
	deflectionMm?: number
	why: string
	grams?: number // all qty pieces, in its material (an estimate, print-mass.ts)
	printHours?: number
}

const r2 = (n: number) => Math.round(n * 100) / 100
const r3 = (n: number) => Math.round(n * 1000) / 1000

export function motorCaseC(motor: StepperPart | undefined, runA: number): number {
	if (!motor) return AMBIENT_C + MOTOR_RISE_AT_RATED_C
	return Math.round(AMBIENT_C + MOTOR_RISE_AT_RATED_C * Math.min(1, (runA / motor.ratedA) ** 2))
}

export function deflectionMm(beam: NonNullable<PrintedPartSpec["beam"]>, m: Material, loadN: number): number {
	const e = MATERIALS[m].eMpa * PRINT_E_FACTOR
	const i = (beam.widthMm * beam.thickMm ** 3) / 12
	return (loadN * beam.lengthMm ** 3) / (3 * e * i)
}

// The printer's printed parts, from its contract and the catalog's numbers.
export function printerPartSpecs(spec: PrintSpec, cat: MechCatalog): PrintedPartSpec[] {
	const steppers = (cat.steppers ?? []) as StepperPart[]
	const axis = (n: string) => spec.axes.find((a) => a.name === n)
	const caseOf = (mpn: string | undefined, a: number) => motorCaseC(steppers.find((s) => s.mpn === mpn), a)
	const x = axis("x"), y = axis("y"), z = axis("z")
	const accel = (a: typeof x) => a?.accelMmS2 ?? PRINT_ACCEL_MM_S2
	const eMotor = steppers.find((s) => s.mpn === spec.extruder.motor)
	const headKg = HOTEND_KG + (eMotor?.massG ?? 280) / 1000
	const heatsinkC = spec.safety?.hotendFanOnAboveC ?? HEATSINK_FALLBACK_C
	const xyMotorC = Math.max(caseOf(x?.motor, x?.driver.currentA ?? 0), caseOf(y?.motor, y?.driver.currentA ?? 0))
	const beltAxes = spec.axes.filter((a) => a.belt).length
	const zMotors = z?.motors ?? 1
	return [
		{ name: "corner-bracket", qty: 8, replaces: "corner bracket", heatFrom: "room air", serviceC: AMBIENT_C, beam: { lengthMm: 20, widthMm: 20, thickMm: 5, dynamicN: r2(headKg * accel(x) / 1000), staticN: 5, load: "the head's inertia on X; 5 N of frame preload (estimate)" } },
		{ name: "idler-mount", qty: beltAxes, replaces: "idler bracket", heatFrom: "room air", serviceC: AMBIENT_C, beam: { lengthMm: 15, widthMm: 20, thickMm: 6, dynamicN: r2(headKg * accel(x) / 1000), staticN: 2 * BELT_TENSION_N, load: `the head's inertia; both belt runs at ${BELT_TENSION_N} N (estimate)` } },
		{ name: "xy-motor-mount", qty: beltAxes, replaces: "motor bracket", heatFrom: "the X/Y motor's case", serviceC: xyMotorC, beam: { lengthMm: 25, widthMm: 50, thickMm: 6, dynamicN: r2(headKg * accel(x) / 1000), staticN: 2 * BELT_TENSION_N, load: `the head's inertia; the belt's pull, both runs at ${BELT_TENSION_N} N (estimate)` } },
		{ name: "x-carriage", qty: 1, replaces: "carriage plate", heatFrom: "the hotend's heatsink", serviceC: heatsinkC, beam: { lengthMm: 30, widthMm: 40, thickMm: 6, dynamicN: r2(headKg * accel(x) / 1000), staticN: r2(headKg * 9.81), load: `the head (${r2(headKg)} kg, estimate) at ${accel(x)} mm/s² on X; its weight` } },
		{ name: "extruder-body", qty: 1, replaces: "extruder drive", heatFrom: "the extruder motor's case", serviceC: caseOf(spec.extruder.motor, spec.extruder.driver.currentA), needs: "its drive gear and idler bearing aren't in the catalog yet, so the complete bought extruder drive stays" },
		{ name: "z-motor-mount", qty: zMotors, replaces: "motor bracket", heatFrom: "the Z motor's case", serviceC: caseOf(z?.motor, z?.driver.currentA ?? 0), beam: { lengthMm: 25, widthMm: 50, thickMm: 6, dynamicN: 0, staticN: r2(((eMotor?.massG ?? 280) / 1000 + headKg) * 9.81 / zMotors), load: "the X gantry's weight on the screw (estimate)" } },
		{ name: "z-top-support", qty: zMotors, replaces: "end support", heatFrom: "room air", serviceC: AMBIENT_C, needs: "the 608ZZ bearing it holds has no priced line in the parts list yet, so the bought end support (bearing included) stays" },
		{ name: "endstop-holder", qty: spec.axes.length, replaces: "endstop bracket", heatFrom: "room air", serviceC: AMBIENT_C },
		{ name: "foot", qty: 4, replaces: "rubber foot", heatFrom: "room air", serviceC: AMBIENT_C },
		{ name: "cable-clip", qty: 10, replaces: "cable clip", heatFrom: "room air", serviceC: AMBIENT_C },
	]
}

// Each part's material, or bought, by the heat and stiffness checks, then the one-material rule.
// The deflection at the tool of a part carrying the cut, printed in PETG (PETG_CUT's sources, PRINT_E_FACTOR's walls and
// infill), and the words for its why.
export function cutDeflection(cut: NonNullable<PrintedPartSpec["cut"]>): { mm: number; eMpa: number } {
	const eMpa = PETG_CUT.eMpa * (cut.layers === "Z" ? PETG_CUT.zOverXy : 1) * PRINT_E_FACTOR / PETG_CUT.creep
	return { mm: (cut.forceN * cut.compliance) / eMpa, eMpa }
}

export function choosePrinted(specs: PrintedPartSpec[], repeatMm: number): PrintedPart[] {
	const limit = repeatMm / 2
	const toolLimit = repeatMm * TOOL_LIMIT_FRAC
	const pick = (p: PrintedPartSpec): PrintedPart => {
		if (p.needs) return { ...p, made: "bought", why: `bought: ${p.needs}` }
		const tried: string[] = []
		for (const m of ["PETG", "ASA"] as Material[]) {
			const maxC = MATERIALS[m].hdtC - HEAT_MARGIN_C
			if (p.serviceC > maxC) { tried.push(`${m}: ${p.heatFrom} at ${p.serviceC} °C is over ${maxC} °C (HDT ${MATERIALS[m].hdtC} − ${HEAT_MARGIN_C})`); continue }
			if (p.cut && m !== "PETG") { tried.push(`${m}: no cited modulus or creep data for the cut check`); continue }
			if (p.cut) {
				const { mm, eMpa } = cutDeflection(p.cut)
				const how = `${p.cut.load}; ${p.cut.model}, printed ${p.cut.printed} (it bends ${p.cut.layers === "Z" ? "across the layers, Z" : "along the layers, X-Y"}), E ${Math.round(eMpa)} MPa after walls/infill ×${PRINT_E_FACTOR} and creep ÷${PETG_CUT.creep}`
				if (mm > toolLimit) { tried.push(`${m}: the tool moves ${r3(mm)} mm under the cut, over ${r3(toolLimit)} mm (${TOOL_LIMIT_FRAC} × the ${repeatMm} mm repeatability, our tolerance): use the bought or metal part (${how})`); continue }
				const st = p.cut.staticN ? cutDeflection({ ...p.cut, forceN: p.cut.staticN }).mm : 0
				if (st > STATIC_LIMIT_MM) { tried.push(`${m}: bends ${r3(st)} mm under its steady ${p.cut.staticN} N, over ${STATIC_LIMIT_MM} mm: use the bought or metal part`); continue }
				const warm = p.serviceC > PETG_CUT.creepC + 10 ? [`NOT CHECKED: creep at ${p.serviceC} °C (the creep figure is at ${PETG_CUT.creepC} °C)`] : []
				return { ...p, made: "printed", material: m, deflectionMm: r3(mm), why: [...tried, `${m}: ${p.heatFrom} at ${p.serviceC} °C within ${maxC} °C; the tool moves ${r3(mm)} mm under the cut, within ${r3(toolLimit)} mm (${how}) (estimates)`, ...warm].join("; ") }
			}
			const d = p.beam ? deflectionMm(p.beam, m, p.beam.dynamicN) : undefined
			const ds = p.beam ? deflectionMm(p.beam, m, p.beam.staticN) : undefined
			if (d !== undefined && d > limit) { tried.push(`${m}: bends ${r3(d)} mm as the head accelerates, over ${r3(limit)} mm (half the ${repeatMm} mm repeatability)`); continue }
			if (ds !== undefined && ds > STATIC_LIMIT_MM) { tried.push(`${m}: bends ${r3(ds)} mm under its steady load (${p.beam!.load}), over ${STATIC_LIMIT_MM} mm`); continue }
			const bend = d !== undefined ? `; bends ${r3(d)} mm while moving (limit ${r3(limit)}) and ${r3(ds!)} mm steady (limit ${STATIC_LIMIT_MM})` : ""
			return { ...p, made: "printed", material: m, ...(d !== undefined ? { deflectionMm: r3(d) } : {}), why: [...tried, `${m}: ${p.heatFrom} at ${p.serviceC} °C within ${maxC} °C${bend} (estimates)`, ...(p.unchecked ? [`NOT CHECKED: ${p.unchecked}`] : [])].join("; ") }
		}
		return { ...p, made: "bought", why: `bought: ${tried.join("; ")}` }
	}
	const parts = specs.map(pick)
	const asa = parts.filter((p) => p.material === "ASA")
	if (asa.length === 1 && parts.some((p) => p.material === "PETG")) {
		const p = asa[0]
		Object.assign(p, { made: "bought", material: undefined, why: `bought, to keep the build to one material (PETG): only this part would need ASA. ${p.why}` })
	}
	return parts
}

// A mill's printed parts (py/cnc_printed.py): a mount per motor and the spindle's clamp, each checked under the cut
// (cutDeflection) besides the heat check and the one-material rule.
// - motor-mount: the screw's thrust pushes the motor's face plate, a cantilever from its foot to the shaft (half the
//   plate's side, MILL_PLATE_MM thick, the plate's side wide): δ = F·L³ / (3·E·I), and the axis moves by δ. Printed face
//   down, so the plate bends along its layers (X-Y). The thrust: the cut, plus the axis's moving mass at its acceleration
//   (src/cnc/checks.ts' estimates), shared by the axis's motors, the worst axis; Z's weight is steady (STATIC_LIMIT_MM).
// - motor-mount, a mill's: two ribs down the plate's edges (MILL_RIB_MM deep, standing on the foot) make its section a
//   channel; plain, the 5 mm plate let the tool move 0.46 mm at the 180 W proxy (lead-2: "try the printed geometry that
//   passes" before buying).
// - spindle-clamp: the cut at the tool tilts the clamp about the frame: an end moment F·h on a beam from the back face to
//   the spindle's axis, two segments (the solid block behind the bore, then the two side walls), the clamp turning by
//   M·Σ(L/I)/E and the tool, h below its middle, moving h times that. Printed standing (the bore upright), the bending
//   stress runs along the beam, in the layers (X-Y). CLAMP_H_MM tall and flush with the body's front end: at 30 mm and
//   centred on the body it let the tool move 0.25 mm.
export const CLAMP_WALL_MM = 6, CLAMP_BACK_EXTRA_MM = 8, CLAMP_BORE_CLEAR_MM = 0.3, MOUNT_MARGIN_MM = 4
// A plate b × t with two ribs (w wide, d deep) along its edges on one side: the second moment about its own centroid.
export function ribbedI(b: number, t: number, w: number, d: number): number {
	const a1 = b * t, a2 = 2 * w * d, y1 = t / 2, y2 = t + d / 2
	const c = (a1 * y1 + a2 * y2) / (a1 + a2)
	return (b * t ** 3) / 12 + a1 * (y1 - c) ** 2 + (2 * w * d ** 3) / 12 + a2 * (y2 - c) ** 2
}
export function millPartSpecs(spec: CncSpec, cat: MechCatalog, toolMm = DEFAULT_TOOL_MM, capW?: number): PrintedPartSpec[] {
	const steppers = (cat.steppers ?? []) as StepperPart[]
	const motors = spec.axes.reduce((n, a) => n + a.motors, 0)
	const caseC = Math.max(...spec.axes.map((a) => motorCaseC(steppers.find((s) => s.mpn === a.motor), a.driver.currentA)))
	const mill = spec as Exclude<CncSpec, PrintSpec>
	const sp = (cat.spindles ?? []).find((s) => s.mpn === mill.spindle?.part)
	// The maker's rating when there is one; an estimate (the GS-775MR's 75 W) gives way to the proxy when that is larger.
	const rated = sp && !(sp.estimates ?? []).includes("watts")
	// The firmware's cap first (lead-4, BRI-145: spindleMaxW in src/cnc/stall.ts, the shaft power at the current cap, from
	// the board's spindle fuse and switch), passed in by the callers that have the snapshot, so this check and the supply's
	// can't disagree; absent while the board has none on record.
	const capped = typeof capW === "number" && capW > 0
	const watts = capped ? capW : rated ? sp.watts : Math.max(sp?.watts ?? 0, SPINDLE_PROXY_W)
	const rpm = sp?.noLoadRpm
	// Sandvik: Mc = Pc × 30 × 10³ / (π × n), Fc = 2 × Mc / Dc (Pc in kW, Dc in m).
	const cutN = rpm ? r2((2 * ((watts / 1000) * 30e3 / (Math.PI * rpm))) / (toolMm / 1000)) : undefined
	const powerWords = `${watts} W (${capped ? "the firmware's current cap, spindleMaxW" : rated ? "the maker's rating" : watts === SPINDLE_PROXY_W ? "the 775-class proxy, labelled: no maker rating" : "the catalog's estimate"}) at ${rpm} rpm on a ${toolMm} mm tool`
	const face = motorFace(spec, cat)
	let mountCut: PrintedPartSpec["cut"]
	if (cutN !== undefined && face) {
		// The cut and the inertia change during a job (against the tolerance); Z's weight is steady (homing takes it).
		const thrust = Math.max(...spec.axes.map((a) => (cutN + MOVING_KG[a.name] * ACCEL_MM_S2 / 1000) / a.motors))
		const z = spec.axes.find((a) => a.name === "z")
		const weightN = z ? r2(MOVING_KG.z * 9.81 / z.motors) : 0
		const side = face.frameMm + 2 * MOUNT_MARGIN_MM, L = side / 2
		const i = ribbedI(side, MILL_PLATE_MM, RIB_T_MM, MILL_RIB_MM)
		mountCut = { forceN: r2(thrust), ...(weightN ? { staticN: weightN } : {}), compliance: L ** 3 / (3 * i), layers: "X-Y", printed: "face down", model: `the face plate a cantilever ${r2(L)} mm from its foot, ${r2(side)} × ${MILL_PLATE_MM} mm with two ${RIB_T_MM} × ${MILL_RIB_MM} mm ribs down its edges (I ${Math.round(i)} mm⁴)`, load: `${r2(thrust)} N of screw thrust: the cut at the spindle's full power, ${cutN} N (${powerWords}; Sandvik Coromant's torque formula), plus the axis's inertia (estimates); Z's ${weightN} N weight steady` }
	}
	let clampCut: PrintedPartSpec["cut"]
	if (cutN !== undefined && sp?.bodyDiaMm) {
		const h = CLAMP_H_MM / 2 + TOOL_REACH_MM
		const bore = sp.bodyDiaMm + CLAMP_BORE_CLEAR_MM, outer = bore + 2 * CLAMP_WALL_MM
		const back = { L: CLAMP_WALL_MM + CLAMP_BACK_EXTRA_MM, I: (outer * CLAMP_H_MM ** 3) / 12 }
		const walls = { L: bore / 2, I: (2 * CLAMP_WALL_MM * CLAMP_H_MM ** 3) / 12 }
		clampCut = { forceN: cutN, compliance: h * h * (back.L / back.I + walls.L / walls.I), layers: "X-Y", printed: "standing, the bore upright", model: `the clamp (${CLAMP_H_MM} mm tall, flush with the body's front end) turned by the cut's moment with the tool ${r2(h)} mm below its middle (${TOOL_REACH_MM} mm beyond it, estimate): the solid block behind the bore, ${r2(back.L)} mm, then the two ${CLAMP_WALL_MM} mm side walls to the spindle's axis, ${r2(walls.L)} mm (conservative: the body inside the bore stiffens them)`, load: `the cut at the spindle's full power, ${cutN} N (${powerWords}; Sandvik Coromant's torque formula)` }
	}
	const noCut = (what: string) => `its stiffness under the cut (${what} unknown)`
	return [
		{ name: "motor-mount", qty: motors, replaces: "motor bracket", heatFrom: "the motors' cases", serviceC: caseC, ...(mountCut ? { cut: mountCut } : { unchecked: noCut("the spindle's speed or the motor's face") }) },
		{ name: "spindle-clamp", qty: 1, replaces: "spindle clamp", heatFrom: "the spindle's body (estimate)", serviceC: SPINDLE_BODY_C, ...(clampCut ? { cut: clampCut } : { unchecked: noCut("the spindle's speed or body") }) },
	]
}

// A part's solid: the measured fixed shapes, or the motor mount and spindle clamp from their motor and spindle.
export function shapeOf(name: string, spec: CncSpec, cat: MechCatalog): Shape | null {
	if (PRINTED_SHAPE[name]) return PRINTED_SHAPE[name]
	if (/motor-mount$/.test(name)) {
		const face = motorFace(spec, cat)
		return face ? (isPrint(spec) ? motorMountShape(face, PRINTER_PLATE_MM) : motorMountShape(face, MILL_PLATE_MM, MILL_RIB_MM)) : null
	}
	if (name === "spindle-clamp" && !isPrint(spec)) {
		const sp = (cat.spindles ?? []).find((s) => s.mpn === (spec as Exclude<CncSpec, PrintSpec>).spindle.part)
		return sp?.bodyDiaMm ? spindleClampShape(sp.bodyDiaMm) : null
	}
	return null
}

const withGrams = (spec: CncSpec, cat: MechCatalog) => (p: PrintedPart): PrintedPart => {
	const shape = p.made === "printed" && p.material ? shapeOf(p.name, spec, cat) : null
	if (!shape) return p
	const plastic = plasticMm3(shape.volumeMm3, shape.areaMm2) * p.qty
	return { ...p, grams: Math.round(gramsOf(plastic, p.material!)), printHours: Math.round(hoursOf(plastic) * 10) / 10 }
}

export function printerPrintedParts(spec: PrintSpec, cat: MechCatalog, repeatMm: number): PrintedPart[] {
	return choosePrinted(printerPartSpecs(spec, cat), repeatMm).map(withGrams(spec, cat))
}

// Every stepper machine's printed parts (lead-6, 7 Dec: a mill's mounts and clamp are printed too): the printer's own
// list, or a mill's. A part whose shape isn't known (its motor's face or spindle's body missing) has no grams.
export function machinePrintedParts(spec: CncSpec, cat: MechCatalog, repeatMm: number, toolMm?: number, spindleCapW?: number): PrintedPart[] {
	if (isPrint(spec)) return printerPrintedParts(spec as PrintSpec, cat, repeatMm)
	return choosePrinted(millPartSpecs(spec, cat, toolMm, spindleCapW), repeatMm).map(withGrams(spec, cat))
}

// The brief's tool diameter, a mill's cncTargets.cut.toolMm (a printer has none).
export const toolMmOf = (t: unknown): number | undefined => (t as { cut?: { toolMm?: number } } | undefined)?.cut?.toolMm
