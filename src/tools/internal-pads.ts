// A module's ground islands (BRI-179 follow-up, 9 Dec 2026). A radio module's GND pads are one net inside the module
// (circuit.ts moduleGroundJoin: tscircuit internallyConnectedPins), so tscircuit routes none of them to each other, and
// the top-layer ground pour round them is cut into islands. cad's no-Freerouting AHT20 rover (rover-cad-75e33464-nofr)
// failed all seven layouts on them: "Zone [GND] on F.Cu / Zone [GND] on F.Cu", 1-5 per layout, nothing else unconnected.
// The cure is real copper first (lead-2): the board's ground pads stitched to the plane (freerouting.ts groundStep; on
// rev-19 the 88 mm² island under the module took 24 vias, as Espressif's layout guide asks: solid ground under the module,
// stitched to the plane). Only a piece of pour with no via spot at all and reaching only one module's internally joined
// pads (rev-19's 0.7 mm² at U1.14, between NC pins at 0.8 mm pitch) is joined through the module's own ground: KiCad 10's
// jumper pad groups say what tscircuit was told, and the build log names each such island.
import type { PourIsland } from "./freerouting.ts"

interface Element { type: string; [k: string]: unknown }

// Each part's groups of internally joined pads, by reference and pad number, from tscircuit's circuit.json
// (source_component.internally_connected_source_port_ids; a source_port's pin_number is the footprint's pad number,
// each pad keeps its datasheet number: circuit.ts moduleGroundJoin).
export function internalPadGroups(elements: Element[]): Map<string, string[][]> {
	const ports = new Map(elements.filter((e) => e.type === "source_port").map((e) => [e.source_port_id as string, e]))
	const out = new Map<string, string[][]>()
	for (const c of elements) {
		const groups = c.type === "source_component" ? (c.internally_connected_source_port_ids as string[][] | undefined) : undefined
		if (!groups?.length || typeof c.name !== "string") continue
		const pads = groups.map((g) => g.map((id) => ports.get(id)?.pin_number).filter((n): n is number | string => n !== undefined && n !== null).map(String)).filter((g) => g.length > 1)
		if (pads.length) out.set(c.name, pads)
	}
	return out
}

// The islands with no via of their own that reach only one part's internally joined pads: the fallback's, by part. An
// island with a via, or reaching another part's pad (its track may join it), is left to the DRC.
export function moduleOnlyIslands(islands: PourIsland[], groups: Map<string, string[][]>): Map<string, PourIsland[]> {
	const out = new Map<string, PourIsland[]>()
	for (const i of islands) {
		if (i.vias > 0 || !i.pads.length) continue
		const refs = new Set(i.pads.map((p) => p.slice(0, p.lastIndexOf("."))))
		if (refs.size !== 1) continue
		const ref = [...refs][0]
		const group = groups.get(ref)?.find((g) => i.pads.every((p) => g.includes(p.slice(ref.length + 1))))
		if (!group) continue
		out.set(ref, [...(out.get(ref) ?? []), i])
	}
	return out
}

// The build log's line for each: "joined through U1's internal GND only: no via spot (F.Cu, 0.7 mm² at U1.14)".
export const islandLines = (by: Map<string, PourIsland[]>): string[] =>
	[...by].flatMap(([ref, is]) => is.map((i) => `joined through ${ref}'s internal ${i.net} only: no via spot (${i.layer}, ${i.areaMm2} mm² at ${i.pads.join(", ")})`))

// The board with each such footprint's jumper_pad_groups written in, before its Reference property (a footprint that
// already has groups is left as it is).
export function markInternalPads(pcb: string, groups: Map<string, string[][]>): string {
	let out = pcb
	for (const [ref, gs] of groups) {
		const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
		const at = out.search(new RegExp(`\\(property "Reference" "${esc}"`))
		if (at < 0) continue
		const start = out.lastIndexOf("(footprint", at)
		if (start < 0 || out.slice(start, at).includes("(jumper_pad_groups")) continue
		const indent = /\n([ \t]*)$/.exec(out.slice(0, at))?.[1] ?? "    "
		const line = `(jumper_pad_groups ${gs.map((g) => `(${g.map((n) => JSON.stringify(n)).join(" ")})`).join(" ")})\n${indent}`
		out = out.slice(0, at) + line + out.slice(at)
	}
	return out
}
