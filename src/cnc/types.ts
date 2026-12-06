import type { Mechanics } from "../mechanics/types.ts"

// A stepper machine (docs/cnc.md, docs/printer.md): a CNC that mills or a 3D printer that prints, one path (lead-2, 29
// Nov 2026: option b, "process" says which; every mill-only or print-only check tests it, never the parts). Two contract
// fields, like the arm's. `cncTargets` holds the brief's
// targets (owned by the architect); `cnc` the axes, spindle, homing and supply that meet them (owned by the mechanics
// agent). A CNC design has no `mechanics` or `arm` field, so the rover's and the arm's checks stay out of it.
// Frame: origin at the work area's front-left corner on the bed's top, +x right, +y back, z up; millimetres.

export type CncAxisName = "x" | "y" | "z"
export const CNC_AXES: readonly CncAxisName[] = ["x", "y", "z"]

// travelMm: the work area (each axis's travel); footprintMm: the most the frame may take on the desk, [width, depth];
// rapidMmMin and feedMmMin: the fastest move and the cutting feed; cut: the design cut (one pass), which the axes' thrust
// and the spindle's power must meet; spindleW: the spindle's power, at most; repeatMm: positioning repeatability.
// Shared by both processes.
interface TargetsBase {
	travelMm: { x: number; y: number; z: number }
	footprintMm: [number, number]
	rapidMmMin: number
	repeatMm: number
}
export interface MillTargets extends TargetsBase {
	process?: "mill"
	feedMmMin: number
	cut: { material: string; depthMm: number; toolMm: number }
	spindleW: number
}
// A printer's (briefs/printer.md): the nozzle, the hotend's and the bed's top temperatures, the materials, the print
// speed (mm/s, as printers state it).
export interface PrintTargets extends TargetsBase {
	process: "print"
	nozzleMm: number
	hotendC: number
	bedC: number
	materials: string[]
	printMmS: number
}
export type CncTargets = MillTargets | PrintTargets
export const isPrint = (v: { process?: string } | undefined | null): boolean => v?.process === "print"

// One axis: its motor (catalog/mechanics.json steppers mpn; motors: 2 for a gantry driven at both ends), lead screw
// (driveTrain mpn) and rails (rails mpn), the travel it gives, which end it homes at, and its driver's settings (the
// driver chip itself is a board part with role "stepper-driver"; uartAddr: its address on the drivers' UART, 0..3).
// screw (driveTrain lead screw mpn) or belt (a printer's X and Y: GT2 pitch and the motor pulley's teeth): one of the two.
export interface CncAxis {
	name: CncAxisName
	motor: string
	motors: 1 | 2
	screw?: string
	belt?: { pitchMm: number; pulleyTeeth: number }
	rail: string
	travelMm: number
	homeAt: "min" | "max"
	driver: { currentA: number; microsteps: number; uartAddr: number }
	// A printer's acceleration on this axis, mm/s² (Marlin's DEFAULT_MAX_ACCELERATION; the printer checks take 1000 when
	// it is left out). A mill's checks use their own estimate (ACCEL_MM_S2) and never read it.
	accelMmS2?: number
}

interface SpecBase {
	// The mechanics agent's own picks, {item: catalog mpn} (BRI-141: a part over budget or out of stock); the parts list
	// takes one only when it meets the design (src/cnc/parts-list.ts).
	partPicks?: Record<string, string>
	// Exactly CNC_AXES, in that order.
	axes: CncAxis[]
	// The machine's power input: a mains DC brick.
	// The supply (BRI-141 phase 2b, the user's "Offer both"): "dc-brick", a desktop brick on a DC plug (the default: no
	// mains wiring), or "enclosed-psu", an enclosed supply (LRS-350-24 class) on screw terminals, its mains side wired by the
	// builder from a fused, switched IEC inlet with the frame earthed. Only when the brief says the builder wires mains,
	// asks for the cheapest build, or its budget needs the saving (checks.ts supplyChoiceChecks).
	input: { kind: "dc-brick" | "enclosed-psu"; volts: number; amps: number }
	// The frame on the desk: [width, depth] and height, mm.
	frame: { footprintMm: [number, number]; heightMm: number }
	// The controller's board(s) and where they sit on the frame.
	boards: Mechanics["chassis"]["boards"]
}
export interface MillSpec extends SpecBase {
	process?: "mill"
	// The spindle (catalog spindles mpn), on the supply's volts, switched and speed-controlled by the board.
	spindle: { part: string; volts: number; watts: number }
	// The emergency stop (catalog safety mpn), cutting the motors' and the spindle's supply in hardware.
	estop: string
	// The motion firmware the board's pin map configures.
	firmware: "fluidnc" | "grblhal"
}
// A printer: the hotend (its heater cartridge, watts and top temperature), the heated bed (24 V only: nothing on mains),
// the extruder's motor and driver (a fourth stepper, its steps per mm), the two fans, and Marlin.
// The least heater power a stated hotend target needs. ESTIMATES, not measured: a hotend's block, nozzle and cartridge
// take ~12 J/K and lose ~8 W at print temperature; melting filament takes ~0.4 W per mm³/s (PLA: 1.24 g/cm³ × ~1.8 J/(g·K)
// × ~180 K). So 200 °C in 90 s needs ~8 + 12 × 175 / 90 ≈ 31 W.
export const HOTEND_J_PER_K = 12, HOTEND_LOSS_W = 8, MELT_W_PER_MM3S = 0.4
export function hotendMinWatts(h: { heatUpS?: number; flowMm3S?: number }, printC: number, roomC = 25): number {
	const heat = h.heatUpS ? HOTEND_LOSS_W + (HOTEND_J_PER_K * (printC - roomC)) / h.heatUpS : 0
	const melt = h.flowMm3S ? HOTEND_LOSS_W + MELT_W_PER_MM3S * h.flowMm3S : 0
	return Math.ceil(Math.max(heat, melt))
}
export interface PrintSpec extends SpecBase {
	process: "print"
	// watts: the heater power the supply and the board's switch are sized for (the most the hotend may draw). heatUpS /
	// flowMm3S: a stated target (seconds from room temperature to the print temperature; melt rate). Without one the
	// hotend picked is the cheapest meeting maxC and the volts (BRI-141 phase 2b); with one, the cheapest that also meets it.
	hotend: { heater: string; watts: number; maxC: number; thermistor: string; heatUpS?: number; flowMm3S?: number }
	bed: { heater: string; watts: number; volts: number; maxC: number; sizeMm: [number, number]; thermistor: string }
	extruder: { motor: string; stepsPerMm: number; driver: { currentA: number; microsteps: number; uartAddr: number } }
	fans: { hotend: string; part: string }
	// The firmware's safety settings (docs/printer.md gap 9), which Marlin's Configuration.h is written from:
	// thermalRunaway → THERMAL_PROTECTION_HOTENDS / THERMAL_PROTECTION_BED (both must be on: src/cnc/print-checks.ts);
	// hotendFanOnAboveC → EXTRUDER_AUTO_FAN_TEMPERATURE (at most 50 °C is the design value, over 60 °C a violation).
	// Optional in the shape so that a printer without it gets a check that names it, not a shape error.
	safety?: { thermalRunaway: { hotend: boolean; bed: boolean }; hotendFanOnAboveC?: number }
	estop?: string
	firmware: "marlin"
}
export type CncSpec = MillSpec | PrintSpec
