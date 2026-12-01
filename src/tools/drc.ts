import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { kicadCli, type Env } from "./env.ts"
import { collidingLabelFootprints, collidingReferences } from "./silk.ts"

// JLCPCB's standard 2-layer capabilities, so the check says whether a fab can actually make the board
// (KiCad's own defaults are stricter than any fab and would flag every tscircuit board).
export const FAB_RULES = { name: "JLCPCB 2-layer", minTrackMm: 0.1, minClearanceMm: 0.1, minViaDiameterMm: 0.4, minViaDrillMm: 0.2, minAnnularMm: 0.1, minHoleClearanceMm: 0.2, minHoleToHoleMm: 0.25, minEdgeClearanceMm: 0.3 }

export interface BodyCopper { items: number; parts: { ref: string; mpn: string; role?: string }[] }
// The KiCad rule area a body's keepout is drawn as (py/freeroute.py BODY): no tracks, vias or pour under the body, pads
// allowed. It stays on the board; the close-up reads it back.
export const BODY_KEEPOUT = "bringup-body-keepout"

// The free tier's warning, where the user looks (the report's board section, the fab checklist the build guide reads,
// run_summary): lead-2, 30 Nov 2026.
export function bodyCopperNote(b: BodyCopper): string {
	const parts = b.parts.map((p) => `${p.ref} ${p.mpn.split("-")[0]}`).join(", ")
	const warm = b.parts.some((p) => p.role === "sensor") ? "; its readings may run warm" : ""
	return `${parts}: copper runs under the ${b.parts.length === 1 && b.parts[0].role === "sensor" ? "sensor" : "part"}, which its datasheet forbids${warm}. Install Docker so Freerouting can keep it clear, or check before ordering`
}

export interface DrcSummary {
	rules: string
	errors: number
	warnings: number
	unconnected: number
	byType: Record<string, number>
	firstError: string | null
	// Errors whose items all belong to one part, by ref: the part's own land pattern against the fab's generic rule
	// (e.g. a USB-C receptacle's GND pads 0.17 mm from its own locating holes), not the layout. Still errors.
	ownFootprint?: Record<string, number>
	// Reference designators the silkscreen checks found colliding (silk.ts): the build hides them and checks again.
	silkRefs?: string[]
	// Footprints whose pin labels collide on the silkscreen (silk.ts): alternated, then moved to the assembly drawing.
	labelRefs?: string[]
	// Tracks and vias in a body's keepout (the SHT40's) waived to warnings: the free tier, where no router keeps out
	// (board.ts waiveBodyCopper). The parts with such a keepout on the board, for the user's note (bodyCopperNote).
	bodyCopper?: BodyCopper
	// The custom rules this check relied on (vendorLandPatternRules), so a clean result says what made it clean.
	exemptions?: string[]
}

// A USB-C receptacle's vendor land pattern (e.g. TYPE-C-31-M-12) puts its GND pads 0.17 mm from its own plastic
// locating holes (NPTH), under JLCPCB's generic 0.2 mm hole clearance; JLCPCB fabs these footprints as they are.
// One KiCad rule per connector, scoped to pad ↔ NPTH pairs inside that footprint; 0.2 mm stays everywhere else.
export const VENDOR_HOLE_CLEARANCE_MM = 0.15
const exemption = (ref: string) => `USB-C vendor land pattern (${ref}): pad ↔ its own locating hole ≥ ${VENDOR_HOLE_CLEARANCE_MM} mm`

export function vendorLandPatternRules(refs: string[]): string {
	if (refs.length === 0) return ""
	const rules = refs.map((ref) => `(rule "${exemption(ref)}"
	(constraint hole_clearance (min ${VENDOR_HOLE_CLEARANCE_MM}mm))
	(condition "A.memberOfFootprint('${ref}') && B.memberOfFootprint('${ref}') && (A.Pad_Type == 'NPTH, mechanical' || B.Pad_Type == 'NPTH, mechanical')"))`)
	return ["(version 1)", ...rules].join("\n") + "\n"
}

// The fab's rules into the KiCad project, and the vendor land pattern rules into a .kicad_dru beside it (KiCad reads
// <project>.kicad_dru). Returns the rules applied, for the summary.
export function writeFabRules(workDir: string, proRel: string, usbRefs: string[]): string[] {
	const proPath = join(workDir, proRel)
	try {
		writeFileSync(proPath, JSON.stringify(applyFabRules(JSON.parse(readFileSync(proPath, "utf8"))), null, 2))
	} catch {
		// No project file: KiCad falls back to its defaults; the summary still reports what it finds.
	}
	if (usbRefs.length === 0) return []
	writeFileSync(proPath.replace(/\.kicad_pro$/, ".kicad_dru"), vendorLandPatternRules(usbRefs))
	return usbRefs.map(exemption)
}

// "Pad 5 [GND] of J1 on F.Cu", "NPTH pad of J1" → J1; a track or zone has no part.
const partOf = (item: { description?: string }) => /\bof ([A-Z]+\d+)\b/.exec(item.description ?? "")?.[1] ?? null

// Adds the fab's board rules and default net class to a KiCad project, keeping everything else.
export function applyFabRules(project: Record<string, any>): Record<string, any> {
	const p = structuredClone(project)
	p.board ??= {}
	p.board.design_settings ??= {}
	p.board.design_settings.rules = {
		...(p.board.design_settings.rules ?? {}),
		min_clearance: FAB_RULES.minClearanceMm,
		min_track_width: FAB_RULES.minTrackMm,
		min_via_diameter: FAB_RULES.minViaDiameterMm,
		min_via_annular_width: FAB_RULES.minAnnularMm,
		min_through_hole_diameter: FAB_RULES.minViaDrillMm,
		min_hole_clearance: FAB_RULES.minHoleClearanceMm,
		min_hole_to_hole: FAB_RULES.minHoleToHoleMm,
		min_copper_edge_clearance: FAB_RULES.minEdgeClearanceMm,
	}
	// Drills nearer each other than the fab's hole-to-hole minimum break into each other: an error, not KiCad's default
	// warning (run 17 rev 41 passed DRC 0 with three same-net via pairs 0.11-0.15 mm apart, 17 Nov 2026).
	// The footprints are embedded in the board (tscircuit writes them), so there is no library to check them against:
	// lib_footprint_issues ("doesn't include the footprint library 'tscircuit'", 46 on run 20b) says nothing about the board.
	p.board.design_settings.rule_severities = { ...(p.board.design_settings.rule_severities ?? {}), hole_to_hole: "error", lib_footprint_issues: "ignore", lib_footprint_mismatch: "ignore" }
	p.net_settings ??= {}
	const classes: any[] = (p.net_settings.classes ??= [])
	const def = classes.find((c) => c.name === "Default") ?? (classes.push({ name: "Default" }), classes.at(-1))
	Object.assign(def, { clearance: FAB_RULES.minClearanceMm, track_width: 0.15, via_diameter: 0.45, via_drill: 0.25 })
	return p
}

export function summarizeDrc(report: { violations?: { type: string; severity: string; description: string; items?: { description?: string }[] }[]; unconnected_items?: unknown[] }): DrcSummary {
	const v = report.violations ?? []
	const byType: Record<string, number> = {}
	for (const x of v) byType[x.type] = (byType[x.type] ?? 0) + 1
	const ownFootprint: Record<string, number> = {}
	for (const x of v) {
		if (x.severity !== "error" || !x.items?.length) continue
		const refs = new Set(x.items.map(partOf))
		const [ref] = refs
		if (refs.size === 1 && ref) ownFootprint[ref] = (ownFootprint[ref] ?? 0) + 1
	}
	return {
		rules: FAB_RULES.name,
		errors: v.filter((x) => x.severity === "error").length,
		warnings: v.filter((x) => x.severity === "warning").length,
		unconnected: (report.unconnected_items ?? []).length,
		byType,
		firstError: v.find((x) => x.severity === "error")?.description ?? null,
		silkRefs: collidingReferences(v),
		labelRefs: collidingLabelFootprints(v),
		ownFootprint,
	}
}

// Runs KiCad's design-rule check against the fab rules, with the vendor land pattern rule for the USB-C connectors
// named in usbRefs. Best-effort: returns null if KiCad can't run.
export async function runDrc(env: Env, workDir: string, pcbRel: string, proRel: string, usbRefs: string[] = []): Promise<DrcSummary | null> {
	const exemptions = writeFabRules(workDir, proRel, usbRefs)
	const r = await kicadCli(env, ["pcb", "drc", "--format", "json", "--severity-all", "-o", "drc.json", pcbRel], workDir, 180_000)
	try {
		// The same limits on a 4-layer board (JLCPCB's 4-layer minimums are no larger); named by its layer count.
		const fourLayer = /\(\d+ "In1\.Cu"/.test(readFileSync(join(workDir, pcbRel), "utf8"))
		const sum = summarizeDrc(JSON.parse(readFileSync(join(workDir, "drc.json"), "utf8")))
		return { ...sum, ...(fourLayer ? { rules: FAB_RULES.name.replace("2-layer", "4-layer") } : {}), exemptions }
	} catch {
		return r.code === 0 ? null : null
	}
}
