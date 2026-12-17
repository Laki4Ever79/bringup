// A mill's cutting force, one source for the axis torque check (src/cnc/checks.ts) and the printed parts' stiffness under
// the cut (src/printer/printed-parts.ts), so the two can't disagree (BRI-161, BRI-162).
//
// The upper bound: the most the spindle's power can push at the tool's edge, Sandvik Coromant's milling formulas
// (cdn.sandvik.coromant.com .../formulas-and-deinitions-for-milling-metric-enu.pdf: torque Mc = Pc × 30 × 10³ / (π × n),
// Nm with Pc in kW and n in rpm), so Fc = 2 × Mc / Dc. A cut can't push harder than the spindle drives it. The power is
// the firmware's cap when the board sets one (lead-4's spindleMaxW, BRI-145, passed in), else the spindle's maker rating,
// or, where the catalog's watts are an estimate, the larger of it and SPINDLE_PROXY_W.
//
// A material's own force where a source gives one, never more than the bound (lead-2, 7 Dec 2026: "use the smaller of
// the two"). Wood and wood panels from Goli et al., "Specific Cutting Forces of Isotropic and Orthotropic Engineered
// Wood Products by Round Shape Machining", Materials 2018 11(12) 2575 (doi 10.3390/ma11122575): the mean force per mm of
// edge width = Ks·h + Int, a sharp carbide edge at 25° rake. Every wood takes beech LVL's worst grain angle ("Ks from
// 6.61 N mm−2 to 51.04 N mm−2", "Int from 3.33 N mm−1 to 7.66 N mm−1", §3.2): a veneer laminate like plywood, but no
// plywood figure, and fitted on 0.041-0.091 mm chips, so a hobby cut's ~0.015 mm is an extrapolation (said). The edge's
// width is the depth of cut. The intercept dominates at small chips: 25 N for 3 mm of plywood at 600 mm/min, where the
// uncited kc 50 N/mm² before gave 2.25 N. A material with no cited figure (acrylic, aluminium until ISCAR's kc1 table is
// read) takes the bound, labelled: no hold, no silent skip.
import type { MechCatalog, SpindlePart } from "../mechanics/catalog.ts"

export const SPINDLE_PROXY_W = 180 // a 775-class motor's power, lead-2's proxy (LABELLED: no maker rating; the GS-775MR's catalog 75 W is an estimate too)
export const DEFAULT_TOOL_MM = 3.175 // a 1/8" end mill when the brief names no tool
export const FLUTES = 2 // the end mill's flutes (an estimate: the common 2-flute wood cutter)
export const WOOD_CUT = { ksNmm2: 51.04, intNmm: 7.66, fitChipMm: [0.041, 0.091] as const }
export const WOOD_MATERIALS = /\b(ply ?wood|wood|hardwood|softwood|mdf|hdf|lvl|osb|particle ?board|chip ?board|beech|birch|oak|pine|poplar|bamboo)\b/i

const r2 = (n: number) => Math.round(n * 100) / 100

// The spindle's power for the bound and its words.
export function spindleCutPower(sp: SpindlePart | undefined, capW?: number): { watts: number; words: string } {
	const capped = typeof capW === "number" && capW > 0
	const rated = !!sp && !(sp.estimates ?? []).includes("watts")
	const watts = capped ? capW : rated ? sp!.watts : Math.max(sp?.watts ?? 0, SPINDLE_PROXY_W)
	return { watts, words: `${watts} W (${capped ? "the firmware's current cap, spindleMaxW" : rated ? "the maker's rating" : watts === SPINDLE_PROXY_W ? "the 775-class proxy, labelled: no maker rating" : "the catalog's estimate"})` }
}

// The bound: the spindle's power at the tool's edge, N (Sandvik's torque line).
export function powerBoundN(watts: number, rpm: number, toolMm: number): number {
	return r2((2 * ((watts / 1000) * 30e3) / (Math.PI * rpm)) / (toolMm / 1000))
}

// The spindle at full power on the tool, with its words: what a printed part must hold (src/printer/printed-parts.ts).
export function fullPowerCut(cat: MechCatalog, spindlePart: string | undefined, toolMm = DEFAULT_TOOL_MM, capW?: number): { n: number; words: string } | null {
	const sp = (cat.spindles ?? []).find((s) => s.mpn === spindlePart)
	if (!sp?.noLoadRpm) return null
	const p = spindleCutPower(sp, capW)
	return { n: powerBoundN(p.watts, sp.noLoadRpm, toolMm), words: `${p.words} at ${sp.noLoadRpm} rpm on a ${toolMm} mm tool` }
}

// The brief's cut: its material's cited force at the brief's feed, never over the bound; the bound when none is cited.
export function cutForceN(material: string, feedMmMin: number, depthMm: number, sp: SpindlePart, toolMm: number, capW?: number): { n: number; source: string } {
	const chipMm = feedMmMin / sp.noLoadRpm / FLUTES // feed per tooth
	const p = spindleCutPower(sp, capW)
	const bound = powerBoundN(p.watts, sp.noLoadRpm, toolMm)
	const boundWords = `the upper bound from spindle power, ${p.words} at ${sp.noLoadRpm} rpm on a ${toolMm} mm tool (Sandvik Coromant's torque formula)`
	if (WOOD_MATERIALS.test(material)) {
		const n = r2((WOOD_CUT.ksNmm2 * chipMm + WOOD_CUT.intNmm) * depthMm)
		const cited = `${material} as beech LVL's worst grain (Goli et al., Materials 2018)${chipMm < WOOD_CUT.fitChipMm[0] ? `, a ${chipMm.toFixed(3)} mm chip below the fit's ${WOOD_CUT.fitChipMm[0]} mm (extrapolated)` : ""}`
		return n <= bound ? { n, source: cited } : { n: bound, source: `${boundWords}, under ${cited}'s ${n} N` }
	}
	return { n: bound, source: `${boundWords}; no cited cutting force for ${material}` }
}
