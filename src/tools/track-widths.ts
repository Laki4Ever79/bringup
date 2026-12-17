// How much of each wide net's routed copper is at the width it needs (circuit.ts routedWidths): a rail that carries
// amps must not be routed at the fab's 0.2 mm default (Freerouting did exactly that before it was handed the widths,
// 26 Nov 2026). Freerouting narrows a wide track only to enter a pin (neck-down), so a short narrow piece at each pad is
// expected. The width is judged on the track away from the pads (lead-2, BRI-186, 10 Dec 2026: a stepper's coil at
// 0.4 mm enters the TMC2209's 0.25 mm QFN pads narrower): a neck is a narrow segment no longer than NECK_MAX_MM that ends
// the net's track (an end no other segment or via of the net shares: where it meets its pad), and of the rest, the share
// at width is what counts.
export interface NetCopper {
	net: string
	needMm: number
	// Track length in mm, all of it and the part at least needMm wide.
	totalMm: number
	atWidthMm: number
	// The narrow pieces at the track's ends (its neck-downs into pads), mm.
	neckMm: number
}

// The longest narrow piece at a track's end that is still a neck-down into its pad: an ESTIMATE (Freerouting's necks on the
// routed CNC and arm boards are a pad's length or so).
export const NECK_MAX_MM = 1.5

// The routed segments of a KiCad board (kicad_pcb text): (segment (start x y) (end x y) (width w) (layer …) (net n …)).
// KiCad 9/10 name the net by number in the segment and list the numbers' names at the top; older files by name.
export function netCopper(pcb: string, widths: Map<string, number>): NetCopper[] {
	const names = new Map<string, string>()
	for (const m of pcb.matchAll(/^\s*\(net (\d+) "([^"]*)"\)/gm)) names.set(m[1], m[2])
	const nameOf = (num?: string, name?: string) => (num !== undefined ? names.get(num) : name)
	const out = new Map<string, NetCopper>([...widths].map(([net, needMm]) => [net, { net, needMm, totalMm: 0, atWidthMm: 0, neckMm: 0 }]))
	const segs = new Map<string, { a: string; b: string; len: number; wide: boolean }[]>()
	const key = (x: string, y: string) => `${Number(x).toFixed(3)},${Number(y).toFixed(3)}`
	for (const m of pcb.matchAll(/\(segment\s+\(start ([-\d.]+) ([-\d.]+)\)\s+\(end ([-\d.]+) ([-\d.]+)\)\s+\(width ([\d.]+)\)[\s\S]*?\(net (?:(\d+)|"([^"]*)")/g)) {
		const net = nameOf(m[6], m[7])
		const row = net ? out.get(net) : undefined
		if (!row || !net) continue
		const len = Math.hypot(Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2]))
		const wide = Number(m[5]) + 1e-6 >= row.needMm
		row.totalMm += len
		if (wide) row.atWidthMm += len
		segs.set(net, [...(segs.get(net) ?? []), { a: key(m[1], m[2]), b: key(m[3], m[4]), len, wide }])
	}
	// A via joins its net's segments on each layer: its point is no end of the track.
	const vias = new Map<string, Set<string>>()
	for (const m of pcb.matchAll(/\(via\s[\s\S]*?\(at ([-\d.]+) ([-\d.]+)\)[\s\S]*?\(net (?:(\d+)|"([^"]*)")/g)) {
		const net = nameOf(m[3], m[4])
		if (net && out.has(net)) vias.set(net, (vias.get(net) ?? new Set()).add(key(m[1], m[2])))
	}
	for (const [net, list] of segs) {
		const seen = new Map<string, number>()
		for (const s of list) for (const p of [s.a, s.b]) seen.set(p, (seen.get(p) ?? 0) + 1)
		const end = (p: string) => seen.get(p) === 1 && !vias.get(net)?.has(p)
		out.get(net)!.neckMm = list.filter((s) => !s.wide && s.len <= NECK_MAX_MM && (end(s.a) || end(s.b))).reduce((t, s) => t + s.len, 0)
	}
	return [...out.values()]
}

// The share of a wide net's track away from its pads that may still be narrower: an ESTIMATE of what a short rail run
// leaves, to be tightened from routed boards.
export const NECKDOWN_SHARE_MAX = 0.25
export function narrowNets(rows: NetCopper[]): NetCopper[] {
	return rows.filter((r) => {
		const away = r.totalMm - r.neckMm
		return away > 0 && (away - r.atWidthMm) / away > NECKDOWN_SHARE_MAX
	})
}
