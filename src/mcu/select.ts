import { loadProfiles, type McuProfile, type MotionFirmware } from "./profile.ts"
import { solvePins, type Need } from "./solver.ts"

// Choosing the MCU on equal terms (docs/mcu.md, Choosing a chip): every profile is put through the same tests: can it
// carry the design's pins and peripherals (the solver), does it have the radio, can Bringup build its board, and then a
// score from the same figures for each (sleep current on a battery, price, stock, a simulator for it). No vendor is
// preferred; every term is stated with its number, so an agent and an engineer can see why one ranks above another.

export interface McuRequest {
	needs: Need[]
	radio?: ("ble" | "wifi")[]
	battery?: boolean
	// The design is a CNC motion controller: the chip must run grblHAL or FluidNC upstream (profile.motion); a firmware
	// name requires that one.
	motion?: boolean | MotionFirmware
}
export interface Ranked {
	id: string
	mpn: string
	fits: boolean // pins, peripherals, radio and (when asked) motion firmware
	buildable: boolean // Bringup can generate its board today
	score: number
	why: string[]
}

// Score weights (points; higher ranks first). Chosen so one term rarely outweighs fitting at all: a battery design loses
// 1 point per µA of sleep current (capped at 40), any design 5 points per USD at 100 pcs, 10 for an unknown price, and
// gains 10 when a simulator boots its firmware. A radio the design doesn't use costs 5 (certification and current for
// nothing). Stock is a notice on the line, never a score term (lead-2, 8 Dec 2026: "One read of stock must not flip a
// design's chip").
export const WEIGHTS = { sleepPerUa: 1, sleepCap: 40, perUsd: 5, unknownPrice: 10, simulator: 10, unusedRadio: 5 }

export function stockOf(p: McuProfile): number | null {
	const m = /([\d,]+) in stock/.exec(p.priceUsd?.source ?? "")
	if (m) return Number(m[1].replace(/,/g, ""))
	return /no stock shown/.test(p.priceUsd?.source ?? "") ? 0 : null
}

export function rankMcus(req: McuRequest, profiles: McuProfile[] = loadProfiles()): Ranked[] {
	const out = profiles.map((p) => {
		const why: string[] = []
		const solved = solvePins(p, req.needs)
		const missingRadio = (req.radio ?? []).filter((r) => !p.radio.includes(r))
		if (!solved.ok) why.push(`pins: ${solved.reason}`)
		else why.push(`pins: all ${req.needs.length} needs fit`)
		if (missingRadio.length) why.push(`radio: no ${missingRadio.join("/")}`)
		const noMotion = motionShortfall(p, req.motion)
		if (noMotion) why.push(`motion: ${noMotion}`)
		else if (req.motion) why.push(`motion: runs ${p.motion!.firmware.join(", ")}${p.motion!.fpu ? " (FPU)" : ""}`)
		if (!p.board.supported) why.push(`board: ${p.board.reason ?? "not generated yet"}`)
		let score = 100
		if (req.battery) {
			const pts = Math.min(WEIGHTS.sleepCap, p.currents.sleepUa * WEIGHTS.sleepPerUa)
			score -= pts
			why.push(`sleep ${p.currents.sleepUa} µA: -${+pts.toFixed(1)}`)
		}
		if (p.priceUsd) {
			const pts = p.priceUsd.usd * WEIGHTS.perUsd
			score -= pts
			why.push(`price $${p.priceUsd.usd} @${p.priceUsd.qty}: -${+pts.toFixed(1)}`)
		} else {
			score -= WEIGHTS.unknownPrice
			why.push(`price unknown: -${WEIGHTS.unknownPrice}`)
		}
		const stock = stockOf(p)
		if (stock !== null && stock < 100) why.push(`stock ${stock} at the last read: a notice, not scored`)
		if (p.sim.backend) {
			score += WEIGHTS.simulator
			why.push(`simulator ${p.sim.backend}: +${WEIGHTS.simulator}`)
		}
		if (p.radio.length && !(req.radio ?? []).length) {
			score -= WEIGHTS.unusedRadio
			why.push(`radio unused: -${WEIGHTS.unusedRadio}`)
		}
		return { id: p.id, mpn: p.mpn, fits: solved.ok && missingRadio.length === 0 && !noMotion, buildable: p.board.supported, score: +score.toFixed(1), why }
	})
	const tier = (r: Ranked) => (r.fits && r.buildable ? 0 : r.fits ? 1 : 2)
	return out.sort((a, b) => tier(a) - tier(b) || b.score - a.score || a.id.localeCompare(b.id))
}

// Why a chip can't be the design's motion controller, or null when it can (or none is asked for).
function motionShortfall(p: McuProfile, want: McuRequest["motion"]): string | null {
	if (!want) return null
	if (!p.motion) return "no CNC motion firmware (grblHAL, FluidNC) runs on it: a helper board at most"
	if (want !== true && !p.motion.firmware.includes(want)) return `no ${want} (runs ${p.motion.firmware.join(", ")})`
	return null
}
