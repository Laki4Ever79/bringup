// A stem caster's printed riser (BRI-173, 9 Dec 2026). A furniture caster has no plate: its housing takes a stem in a
// blind hole (catalog socket.boreMm). The chassis prints a round boss down from the plate's underside to the caster's
// top, with a peg the caster pushes onto, so the plate can sit where the motors need it while the caster is shorter
// (rover-1's 5 mm edge: TENTE's 50 g Stylea, 35 mm tall, under a 47 mm plate). The boss is the caster's housing's
// footprint plus a wall; the peg is the bore, pushed in (a drop of glue keeps it when the rover is lifted).
import { est } from "./estimates.ts"
import type { CasterPart } from "./catalog.ts"

export const RISER_WALL_MM = 4
// How deep the peg goes into the caster's blind hole: no maker page gives the bore's depth, so the peg stays short.
export const RISER_PEG_MM = 10

export interface CasterRiser {
	heightMm: number // plate underside to the caster's top
	bossMm: number // the boss' diameter
	pegMm: number // the peg's diameter (the caster's bore)
	pegLenMm: number
	massG: number // the boss and peg in PLA, solid
}

// The riser a caster needs under a plate clearanceMm off the floor: null for a plate caster (screwed straight to the
// plate), and for a stem caster too tall for that plate (the level check says so).
export function casterRiser(caster: Pick<CasterPart, "heightMm" | "socket">, clearanceMm: number): CasterRiser | null {
	if (!caster.socket) return null
	const heightMm = Math.round((clearanceMm - caster.heightMm) * 10) / 10
	if (heightMm < 0) return null
	const bossMm = caster.socket.boreMm + 2 * RISER_WALL_MM
	const mm3 = (Math.PI / 4) * (bossMm ** 2 * heightMm + caster.socket.boreMm ** 2 * RISER_PEG_MM)
	return { heightMm, bossMm, pegMm: caster.socket.boreMm, pegLenMm: RISER_PEG_MM, massG: Math.round(((mm3 * est("plaDensityGcm3")) / 1000) * 10) / 10 }
}

// The plate's height for a caster: a plate caster's own height; a stem caster's riser makes up the difference to the
// lowest plate the motors' mounts allow (axleLevelMm, the caller's: the wheel's radius, half the motor's body and a
// cradle's wall), rounded up to 0.5 mm, and never under the caster itself.
export function plateClearanceMm(caster: Pick<CasterPart, "heightMm" | "socket">, axleLevelMm: number): number {
	if (!caster.socket) return caster.heightMm
	return Math.max(caster.heightMm, Math.ceil(axleLevelMm * 2) / 2)
}

// The bending stress at the riser's weakest section, in MPa: the edge pushes the caster back at the floor with
// pushN; the peg bends at its root (lever: the caster's height), the boss at the plate (lever: the whole clearance).
// A round section's stress is M·32/(π·d³).
export function riserStressMPa(r: CasterRiser, casterHeightMm: number, pushN: number): number {
	const s = (leverMm: number, dMm: number) => (pushN * leverMm * 32) / (Math.PI * dMm ** 3)
	return Math.max(s(casterHeightMm, r.pegMm), s(casterHeightMm + r.heightMm, r.bossMm))
}
