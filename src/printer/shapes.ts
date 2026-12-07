// The solids of py/cnc_printed.py's parametric parts (a motor mount for any stepper face, a spindle clamp for any body),
// worked out from the same dimensions: volume and surface, for the cost's grams without building the STLs (BRI-144).
// test/printer-printed-parts.test.ts builds the scripted printer's and mill's parts and holds these within
// SHAPE_TOLERANCE of build123d's own numbers. Keep the constants in step with py/cnc_printed.py.
import type { MechCatalog } from "../mechanics/catalog.ts"
import type { CncSpec } from "../cnc/types.ts"

const MARGIN = 4.0, SCREW_CLEAR = 0.4, PILOT_CLEAR = 0.5, BORE_CLEAR = 0.3, M5_HOLE = 5.0 + SCREW_CLEAR
const CLAMP_WALL = 6.0, SLIT = 2.0
// The spindle clamp's height and a mill's motor-mount ribs (py/cnc_printed.py CLAMP_H, RIB_T, ribMm): what passes the
// cut check (src/printer/printed-parts.ts).
export const CLAMP_H_MM = 55.0, RIB_T_MM = 5.0, MILL_RIB_MM = 15.0
const CLAMP_H = CLAMP_H_MM
// Plastic under an M5 head into a T-nut (an M5x10 at full engagement), the head's seat, and the clamp's back wall under
// its heads (an M5x12): py/cnc_printed.py CLAMPED, HEAD_SEAT, the clamp's 6.7.
export const CLAMPED_MM = 4.7, CLAMP_BACK_MM = 6.7
const HEAD_SEAT = 5.0

export interface Shape { volumeMm3: number; areaMm2: number }
export interface MotorFace { frameMm: number; holeSpacingMm: number; holeThreadMm: number; pilotMm: number }

// The machine's motor face, from its first axis' stepper (what py/cnc_printed.py's motor mount is drawn for).
export function motorFace(spec: CncSpec, cat: MechCatalog): MotorFace | null {
	const st = (cat.steppers ?? []).find((s) => s.mpn === spec.axes[0]?.motor) as unknown as Record<string, number> | undefined
	return st && ["frameMm", "holeSpacingMm", "holeThreadMm", "pilotMm"].every((k) => typeof st[k] === "number") ? { frameMm: st.frameMm, holeSpacingMm: st.holeSpacingMm, holeThreadMm: st.holeThreadMm, pilotMm: st.pilotMm } : null
}

// A through hole of radius r in a wall t thick: the solid it takes out, and what it does to the surface.
const hole = (r: number, t: number): Shape => ({ volumeMm3: -Math.PI * r * r * t, areaMm2: 2 * Math.PI * r * t - 2 * Math.PI * r * r })
// A head's seat d deep round an M5 hole: the ring of plastic it takes out, its wall added (its floor replaces the face).
const seat = (d: number): Shape => ({ volumeMm3: -Math.PI * (HEAD_SEAT ** 2 - (M5_HOLE / 2) ** 2) * d, areaMm2: 2 * Math.PI * HEAD_SEAT * d - 2 * Math.PI * (M5_HOLE / 2) * d })
const box = (a: number, b: number, c: number): Shape => ({ volumeMm3: a * b * c, areaMm2: 2 * (a * b + b * c + a * c) })
const sum = (...s: Shape[]): Shape => ({ volumeMm3: s.reduce((n, x) => n + x.volumeMm3, 0), areaMm2: s.reduce((n, x) => n + x.areaMm2, 0) })

// The face plate (the motor's pilot and four screws through it) on a foot (two M5 into the frame's T-nuts); a mill's two
// ribs down the plate's edges, standing on the foot.
export function motorMountShape(f: MotorFace, plateMm: number, ribMm = 0): Shape {
	const t = plateMm, side = f.frameMm + 2 * MARGIN, footD = 20 + t
	const touch: Shape = { volumeMm3: 0, areaMm2: -2 * side * t } // the face stands on the foot
	// Each rib: its box, less the faces it shares with the plate (RIB_T × side) and the foot (RIB_T × rib).
	const rib: Shape = { volumeMm3: RIB_T_MM * ribMm * side, areaMm2: 2 * (RIB_T_MM * ribMm + ribMm * side + RIB_T_MM * side) - 2 * RIB_T_MM * side - 2 * RIB_T_MM * ribMm }
	return sum(...(ribMm ? [rib, rib] : []), box(side, t, side), hole((f.pilotMm + PILOT_CLEAR) / 2, t), ...Array(4).fill(hole((f.holeThreadMm + SCREW_CLEAR) / 2, t)), box(side, footD, t), ...Array(2).fill(hole(M5_HOLE / 2, t)), ...(t > CLAMPED_MM ? Array(2).fill(seat(t - CLAMPED_MM)) : []), touch)
}

// The split block round the spindle's body: its bore, the slit, two M5 across the ears, two M5 into the frame.
export function spindleClampShape(bodyDiaMm: number): Shape {
	const bore = bodyDiaMm + BORE_CLEAR, outer = bore + 2 * CLAMP_WALL, long = outer + 16
	const slitLen = long / 2 - Math.max(outer / 4, bore / 2)
	const slit: Shape = { volumeMm3: -SLIT * slitLen * CLAMP_H, areaMm2: 2 * slitLen * CLAMP_H - 2 * SLIT * slitLen }
	const wall = long / 2 - bore / 2
	// Each back screw: its hole through CLAMP_BACK_MM, its head's counterbore the rest of the wall to the bore (a full
	// cylinder of the seat's radius there, the hole inside it).
	const back: Shape = { volumeMm3: -Math.PI * HEAD_SEAT ** 2 * (wall - CLAMP_BACK_MM), areaMm2: 2 * Math.PI * HEAD_SEAT * (wall - CLAMP_BACK_MM) - Math.PI * (M5_HOLE / 2) ** 2 }
	return sum(box(outer, long, CLAMP_H), hole(bore / 2, CLAMP_H), slit, hole(M5_HOLE / 2, outer - SLIT), hole(M5_HOLE / 2, outer - SLIT), ...Array(2).fill(hole(M5_HOLE / 2, CLAMP_BACK_MM)), back, back)
}
