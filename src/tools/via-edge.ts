// tscircuit's autorouter can drop a via closer to the board edge than the fab's copper-to-edge clearance (the rover at
// 42×29 mm with its motor driver turned, 15 Nov 2026: 0.287 mm against 0.3 mm). <board minBoardEdgeClearance> reaches
// the router, but the stage that places that via ignores it. So after routing, each such via is moved straight inward
// until its copper clears the edge, and the ends of its own net's traces that sat on it move with it. A move of a
// fraction of a millimetre; KiCad's DRC then checks the board as before, so a move that hits something else shows up
// there and the build keeps the layout with the fewest errors.

// A net, as the board names it: tscircuit's export numbers its vias' and tracks' nets ("(net 6)"), naming them only on
// the pads and the net list ("(net 6 \"GND\")"); Freerouting's board (KiCad 10's format) names them everywhere
// ("(net \"GND\")"). Read by name where the board gives one, so one rule matches both (29 Nov 2026: on a Freerouting
// board every via read as no net, so none was ever slid off a pad or in from the edge).
export type NetKey = number | string
export interface ViaMove {
	net: NetKey
	from: [number, number]
	to: [number, number]
}

const NUM = String.raw`(-?[\d.]+(?:e-?\d+)?)`
const SAME = 1e-4 // mm: a trace end on the via's centre, as the router writes it
const MARGIN = 0.01 // mm past the clearance, so float rounding can't leave it at 0.2999

// Every top-level block that starts with "(name": its text and where it is.
function blocks(pcb: string, name: string): { start: number; end: number; text: string }[] {
	const out: { start: number; end: number; text: string }[] = []
	const re = new RegExp(String.raw`\(${name}\b`, "g")
	for (let m = re.exec(pcb); m; m = re.exec(pcb)) {
		let depth = 0
		let i = m.index
		for (; i < pcb.length; i++) {
			if (pcb[i] === "(") depth++
			else if (pcb[i] === ")" && --depth === 0) break
		}
		out.push({ start: m.index, end: i + 1, text: pcb.slice(m.index, i + 1) })
		re.lastIndex = i + 1
	}
	return out
}

const point = (text: string, key: string): [number, number] | null => {
	const m = new RegExp(String.raw`\(${key} ${NUM} ${NUM}`).exec(text)
	return m ? [Number(m[1]), Number(m[2])] : null
}
const value = (text: string, key: string): number | null => {
	const m = new RegExp(String.raw`\(${key} ${NUM}\)`).exec(text)
	return m ? Number(m[1]) : null
}
const netNames = (pcb: string): Map<number, string> => new Map([...pcb.matchAll(/\(net (\d+) "([^"]*)"\)/g)].map((m) => [Number(m[1]), m[2]]))
function netOf(text: string, names: Map<number, string>): NetKey | null {
	const m = /\(net (?:(\d+)(?: "([^"]*)")?|"([^"]*)")\)/.exec(text)
	if (!m) return null
	if (m[3] !== undefined) return m[3]
	return m[2] ?? names.get(Number(m[1])) ?? Number(m[1])
}
const near = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < SAME && Math.abs(a[1] - b[1]) < SAME

// The board's outline as a box, from its Edge.Cuts lines and rectangles; null when it has none.
function outlineBox(pcb: string): { minX: number; minY: number; maxX: number; maxY: number } | null {
	const pts: [number, number][] = []
	for (const kind of ["gr_line", "gr_rect"])
		for (const b of blocks(pcb, kind)) {
			if (!/\(layer "?Edge\.Cuts"?\)/.test(b.text)) continue
			for (const key of ["start", "end"]) {
				const p = point(b.text, key)
				if (p) pts.push(p)
			}
		}
	if (pts.length < 2) return null
	const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
	return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6)

// The unplated holes (np_thru_hole pads: a debug plug's alignment holes, mounting holes) in board coordinates: the
// footprint's place plus the pad's, turned by the footprint's angle (KiCad: y down, angles counter-clockwise).
function unplatedHoles(pcb: string): { x: number; y: number; r: number }[] {
	const out: { x: number; y: number; r: number }[] = []
	for (const fp of blocks(pcb, "footprint")) {
		const at = new RegExp(String.raw`\(at ${NUM} ${NUM}(?: ${NUM})?\)`).exec(fp.text)
		if (!at) continue
		const [fx, fy, deg] = [Number(at[1]), Number(at[2]), Number(at[3] ?? 0)]
		const th = (deg * Math.PI) / 180
		for (const pad of blocks(fp.text, "pad")) {
			if (!/np_thru_hole/.test(pad.text)) continue
			const p = point(pad.text, "at"), drill = value(pad.text, "drill")
			if (!p || drill === null) continue
			out.push({ x: fx + p[0] * Math.cos(th) + p[1] * Math.sin(th), y: fy - p[0] * Math.sin(th) + p[1] * Math.cos(th), r: drill / 2 })
		}
	}
	return out
}

// Every pad's centre in board coordinates and the radius that covers it: a trace end on one isn't moved.
function padSpots(pcb: string): { x: number; y: number; r: number }[] {
	const out: { x: number; y: number; r: number }[] = []
	for (const fp of blocks(pcb, "footprint")) {
		const at = new RegExp(String.raw`\(at ${NUM} ${NUM}(?: ${NUM})?\)`).exec(fp.text)
		if (!at) continue
		const [fx, fy, deg] = [Number(at[1]), Number(at[2]), Number(at[3] ?? 0)]
		const th = (deg * Math.PI) / 180
		for (const pad of blocks(fp.text, "pad")) {
			const p = point(pad.text, "at"), size = point(pad.text, "size")
			if (!p || !size) continue
			out.push({ x: fx + p[0] * Math.cos(th) + p[1] * Math.sin(th), y: fy - p[0] * Math.sin(th) + p[1] * Math.cos(th), r: Math.hypot(size[0], size[1]) / 2 })
		}
	}
	return out
}

// Every pad with its net, in board coordinates: centre, half sizes and its angle (KiCad writes a pad's angle on the
// board, the footprint's included).
function netPads(pcb: string): { x: number; y: number; hw: number; hh: number; deg: number; net: NetKey; layers: string }[] {
	const out: { x: number; y: number; hw: number; hh: number; deg: number; net: NetKey; layers: string }[] = []
	const names = netNames(pcb)
	for (const fp of blocks(pcb, "footprint")) {
		const at = new RegExp(String.raw`\(at ${NUM} ${NUM}(?: ${NUM})?\)`).exec(fp.text)
		if (!at) continue
		const [fx, fy, fdeg] = [Number(at[1]), Number(at[2]), Number(at[3] ?? 0)]
		const th = (fdeg * Math.PI) / 180
		for (const pad of blocks(fp.text, "pad")) {
			const pa = new RegExp(String.raw`\(at ${NUM} ${NUM}(?: ${NUM})?\)`).exec(pad.text), size = point(pad.text, "size")
			const net = netOf(pad.text, names)
			if (!pa || !size) continue
			const [px, py] = [Number(pa[1]), Number(pa[2])]
			out.push({ x: fx + px * Math.cos(th) + py * Math.sin(th), y: fy - px * Math.sin(th) + py * Math.cos(th), hw: size[0] / 2, hh: size[1] / 2, deg: pa[3] !== undefined ? Number(pa[3]) : fdeg, net: net ?? -1, layers: /\(layers ([^)]*)\)/.exec(pad.text)?.[1] ?? "" })
		}
	}
	return out
}
// The routing keepouts' boxes (KiCad zones with a keepout: a sensor's body, the USB-C's locating holes, the debug
// footprint's inner gap), read before the board build strips them: no via slides into one.
export interface Box { minX: number; minY: number; maxX: number; maxY: number }
export function keepoutBoxes(pcb: string): Box[] {
	const out: Box[] = []
	for (const z of blocks(pcb, "zone")) {
		if (!/\(keepout\b/.test(z.text)) continue
		const xs: number[] = [], ys: number[] = []
		for (const m of z.text.matchAll(new RegExp(String.raw`\(xy ${NUM} ${NUM}\)`, "g"))) { xs.push(Number(m[1])); ys.push(Number(m[2])) }
		if (xs.length) out.push({ minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) })
	}
	return out
}
// A part's body, as a box round where its footprint sits on the board (KiCad's (at), turned by its angle), by its
// reference: length along the footprint's x, width along its y.
export function bodyBox(pcb: string, ref: string, lengthMm: number, widthMm: number): Box | null {
	for (const fp of blocks(pcb, "footprint")) {
		if (!new RegExp(String.raw`\(property "Reference" "${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(fp.text)) continue
		const at = new RegExp(String.raw`\(at ${NUM} ${NUM}(?: ${NUM})?\)`).exec(fp.text)
		if (!at) return null
		const [x, y] = [Number(at[1]), Number(at[2])]
		const turned = Math.abs(Number(at[3] ?? 0)) % 180 === 90
		const [hx, hy] = turned ? [widthMm / 2, lengthMm / 2] : [lengthMm / 2, widthMm / 2]
		return { minX: x - hx, minY: y - hy, maxX: x + hx, maxY: y + hy }
	}
	return null
}
const boxGap = (p: [number, number], b: Box) => Math.hypot(Math.max(0, b.minX - p[0], p[0] - b.maxX), Math.max(0, b.minY - p[1], p[1] - b.maxY))

// A via whose ring lies wholly inside a thermal or exposed pad (at least THERMAL_PAD_MM on both sides: a QFN's, the
// DRV8833's pin 17 to GND, an SO-8 PowerPAD's): placed there on purpose, as tscircuit's thermal pads take them. A via
// inside an ordinary pad (a 1206's, a connector's) is via-in-pad without fill: it wicks the solder, and JLC's standard
// process neither fills nor caps vias (lead-4, 29 Nov 2026), so it is slid off or refused like one across a pad's edge.
const THERMAL_PAD_MM = 1.5
function withinPad(p: [number, number], r: number, q: { x: number; y: number; hw: number; hh: number; deg: number }): boolean {
	if (2 * q.hw < THERMAL_PAD_MM || 2 * q.hh < THERMAL_PAD_MM) return false
	const t = (q.deg * Math.PI) / 180
	const dx = p[0] - q.x, dy = p[1] - q.y
	return Math.abs(dx * Math.cos(t) - dy * Math.sin(t)) + r <= q.hw + 1e-9 && Math.abs(dx * Math.sin(t) + dy * Math.cos(t)) + r <= q.hh + 1e-9
}
// How far a point is from a pad's rectangle (0 inside it).
function padGap(p: [number, number], q: { x: number; y: number; hw: number; hh: number; deg: number }): number {
	const t = (q.deg * Math.PI) / 180
	const dx = p[0] - q.x, dy = p[1] - q.y
	const u = Math.abs(dx * Math.cos(t) - dy * Math.sin(t)), v = Math.abs(dx * Math.sin(t) + dy * Math.cos(t))
	return Math.hypot(Math.max(0, u - q.hw), Math.max(0, v - q.hh))
}

// A via's ring over a pad's copper: one exactly on its edge (gap 0) is not. The nudge and viasInPads read it alike: before,
// a ring on the edge, 0.22499999 from it by float, was neither slid off (>= size / 2) nor let through (< size / 2), and
// refused the layout (tscircuit's router put the rover's GND via against U3's GND pad, its own check passing it, 30 Nov
// 2026).
const TOUCH_MM = 1e-6
const ringOverPad = (p: [number, number], size: number, q: { x: number; y: number; hw: number; hh: number; deg: number }) => padGap(p, q) < size / 2 - TOUCH_MM

// Two vias of one net whose drills are nearer than holeToHoleMm (the router drops them side by side: run 17 rev 41's VBAT
// and GND pairs 0.11-0.15 mm apart, under JLCPCB's 0.25 mm, where the drills can break into each other) are one via:
// the first is kept, the others are removed and their trace ends join it. Then every via whose copper is nearer an
// unplated hole than holeMm moves straight away from it, and every via nearer the outline than edgeMm inward, with its
// own net's trace ends on it. A via on a pad of its own net (tscircuit's router leaves a small pad by 0.05 mm and drops
// a via there, its hole over the pad: the SHT40's 0.5 mm VSS pad on the 50×30 fixture, "Via hole at (1.00mm, 12.40mm)
// overlaps SMD pad U2.VSS", 29 Nov 2026) first slides out along its own track, from that pad, until its copper clears
// the pad's edge: the connection is the same; a via on another net's pad is left for the DRC.
export function nudgeVias(pcb: string, rules: { edgeMm: number; holeMm: number; holeToHoleMm?: number; copperMm?: number; forbidden?: Box[] }): { pcb: string; moved: ViaMove[]; merged: ViaMove[] } {
	const box = outlineBox(pcb)
	if (!box) return { pcb, moved: [], merged: [] }
	const holes = unplatedHoles(pcb)
	const moved: ViaMove[] = []
	const edits: { start: number; end: number; text: string }[] = []
	const vias = blocks(pcb, "via")
	const names = netNames(pcb)
	// Which via each removed one joins (by index), and where the kept via ends up.
	const into = new Map<number, number>()
	if (rules.holeToHoleMm !== undefined) {
		const spec = vias.map((v) => ({ at: point(v.text, "at"), drill: value(v.text, "drill"), net: netOf(v.text, names) }))
		for (let i = 0; i < vias.length; i++) {
			const a = spec[i]
			if (into.has(i) || !a.at || a.drill === null || a.net === null) continue
			for (let j = i + 1; j < vias.length; j++) {
				const b = spec[j]
				if (into.has(j) || !b.at || b.drill === null || b.net !== a.net) continue
				if (Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) - a.drill / 2 - b.drill / 2 < rules.holeToHoleMm) into.set(j, i)
			}
		}
	}
	const finalAt = new Map<number, [number, number]>()
	const padsByNet = netPads(pcb)
	const forbidden = rules.forbidden ?? []
	const segs = blocks(pcb, "segment").map((b) => ({ a: point(b.text, "start"), b: point(b.text, "end"), net: netOf(b.text, names), w: value(b.text, "width") ?? 0, layer: /\(layer "?([^")]+)"?\)/.exec(b.text)?.[1] ?? "" }))
	const viaSpots = vias.map((v) => ({ at: point(v.text, "at"), r: (value(v.text, "size") ?? 0) / 2, net: netOf(v.text, names) }))
	// How far a point is from the nearest copper of another net: tracks (on the layer given, else either: a via spans
	// both), pads, vias.
	const otherCopperGap = (p: [number, number], net: NetKey, layer?: string): number => {
		let best = Infinity
		for (const g of segs) {
			if (g.net === net || !g.a || !g.b || (layer && g.layer !== layer)) continue
			const [dx, dy] = [g.b[0] - g.a[0], g.b[1] - g.a[1]]
			const l2 = dx * dx + dy * dy
			const t = l2 ? Math.max(0, Math.min(1, ((p[0] - g.a[0]) * dx + (p[1] - g.a[1]) * dy) / l2)) : 0
			best = Math.min(best, Math.hypot(p[0] - (g.a[0] + t * dx), p[1] - (g.a[1] + t * dy)) - g.w / 2)
		}
		for (const q of padsByNet) if (q.net !== net && (!layer || q.layers.includes(layer) || q.layers.includes("*.Cu"))) best = Math.min(best, padGap(p, q))
		for (const v of viaSpots) if (v.at && v.net !== net) best = Math.min(best, Math.hypot(p[0] - v.at[0], p[1] - v.at[1]) - v.r)
		return best
	}
	for (const [k, v] of vias.entries()) {
		if (into.has(k)) {
			edits.push({ start: v.start, end: v.end, text: "" })
			continue
		}
		const at = point(v.text, "at"), size = value(v.text, "size"), net = netOf(v.text, names)
		if (!at || size === null || net === null) continue
		finalAt.set(k, at)
		let [hx, hy] = at
		for (const q of padsByNet) {
			if (q.net !== net || !ringOverPad([hx, hy], size, q) || withinPad([hx, hy], size / 2, q)) continue
			// Along the track that leaves this pad for the via first, else straight away from the pad's centre; when that
			// runs into another net's copper, the nearest spot clear of it, in 45° steps round (the 50×30 fixture: straight
			// out, the GND via landed on VDD's track beside it).
			const from = segs.find((g) => g.net === net && g.a && g.b && ((near(g.b, at) && padGap(g.a, q) < 1e-3) || (near(g.a, at) && padGap(g.b, q) < 1e-3)))
			const o = from ? (near(from.b!, at) ? from.a! : from.b!) : ([q.x, q.y] as [number, number])
			const len = Math.hypot(hx - o[0], hy - o[1])
			const base = len < 1e-6 ? 0 : Math.atan2(hy - o[1], hx - o[0])
			const gapMm = rules.copperMm ?? 0.1
			// Its own net's tracks that end on it move with it: each, from its other end to the new spot, clear too.
			const dragged = segs.filter((g) => g.net === net && g.a && g.b && (near(g.a, at) || near(g.b, at))).map((g) => ({ end: near(g.a!, at) ? g.b! : g.a!, w: g.w, layer: g.layer }))
			const trackClear = (p: [number, number]) => dragged.every((g) => {
				const n = Math.max(1, Math.ceil(Math.hypot(p[0] - g.end[0], p[1] - g.end[1]) / 0.02))
				for (let i = 0; i <= n; i++) {
					const x: [number, number] = [g.end[0] + ((p[0] - g.end[0]) * i) / n, g.end[1] + ((p[1] - g.end[1]) * i) / n]
					if (otherCopperGap(x, net, g.layer) < g.w / 2 + gapMm + MARGIN || forbidden.some((b) => boxGap(x, b) < g.w / 2)) return false
				}
				return true
			})
			const clear = (p: [number, number]) => padGap(p, q) >= size / 2 + MARGIN && otherCopperGap(p, net) >= size / 2 + gapMm + MARGIN && forbidden.every((b) => boxGap(p, b) >= size / 2 + MARGIN) && trackClear(p)
			// Away from the part (within 90° of the track) before back over it: Sensirion wants no copper under its sensors.
			let spot: [number, number] | null = null
			for (const turns of [[0, 1, -1, 2, -2], [3, -3, 4]])
				for (let d = 0.01; d <= 1.5 && !spot; d += 0.01)
					for (const turn of turns) {
						const t = base + (turn * Math.PI) / 4
						const p: [number, number] = [at[0] + Math.cos(t) * d, at[1] + Math.sin(t) * d]
						if (clear(p)) { spot = p; break }
					}
			if (spot) [hx, hy] = spot
		}
		for (const h of holes) {
			const away = h.r + size / 2 + rules.holeMm + MARGIN
			const d = Math.hypot(hx - h.x, hy - h.y)
			if (d >= away || d < 1e-6) continue
			;[hx, hy] = [h.x + ((hx - h.x) / d) * away, h.y + ((hy - h.y) / d) * away]
		}
		const need = rules.edgeMm + size / 2 + MARGIN
		const x = Math.min(Math.max(hx, box.minX + need), box.maxX - need)
		const y = Math.min(Math.max(hy, box.minY + need), box.maxY - need)
		const keep = (a: number, b: number) => Math.abs(a - b) < 1e-9
		if (keep(x, at[0]) && keep(y, at[1])) continue
		finalAt.set(k, [x, y])
		moved.push({ net, from: at, to: [x, y] })
		edits.push({ start: v.start, end: v.end, text: v.text.replace(new RegExp(String.raw`\(at ${NUM} ${NUM}`), `(at ${fmt(x)} ${fmt(y)}`) })
	}
	// A removed via's trace ends go where the via it joined ends up.
	const merged: ViaMove[] = []
	for (const [j, i] of into) {
		const from = point(vias[j].text, "at"), to = finalAt.get(i), net = netOf(vias[j].text, names)
		if (from && to && net !== null) merged.push({ net, from, to })
	}
	// A trace's corner nearer the edge than the clearance (the router ignores it for traces too: the 64×25 rover's
	// JD1.pin2 trace ran along the edge, 0.25 mm off, 15 Nov 2026) moves inward by what's missing; every segment end of
	// that net at the same point moves the same way, so joints stay joined. Ends on a moved via follow the via.
	const segments = blocks(pcb, "segment")
	const pads = padSpots(pcb)
	const onPad = (p: [number, number]) => pads.some((q) => Math.hypot(p[0] - q.x, p[1] - q.y) <= q.r)
	const corner = new Map<string, [number, number]>()
	const keyOf = (net: NetKey, p: [number, number]) => `${net}|${p[0].toFixed(4)}|${p[1].toFixed(4)}`
	for (const s of segments) {
		const net = netOf(s.text, names), width = value(s.text, "width") ?? 0
		if (net === null) continue
		const need = rules.edgeMm + width / 2 + MARGIN
		for (const key of ["start", "end"]) {
			const p = point(s.text, key)
			if (!p || onPad(p)) continue
			const k = keyOf(net, p)
			const [x0, y0] = corner.get(k) ?? p
			corner.set(k, [Math.min(Math.max(x0, box.minX + need), box.maxX - need), Math.min(Math.max(y0, box.minY + need), box.maxY - need)])
		}
	}
	for (const s of segments) {
		const net = netOf(s.text, names)
		if (net === null) continue
		let text = s.text
		for (const key of ["start", "end"]) {
			const p = point(text, key)
			if (!p) continue
			const m = [...moved, ...merged].find((mv) => mv.net === net && near(mv.from, p))
			const to = m ? m.to : corner.get(keyOf(net, p))
			if (to && !near(to, p)) text = text.replace(new RegExp(String.raw`\(${key} ${NUM} ${NUM}`), `(${key} ${fmt(to[0])} ${fmt(to[1])}`)
		}
		// A trace that ran between two merged vias is now a point: removed.
		const [a, b] = [point(text, "start"), point(text, "end")]
		if (text !== s.text && a && b && near(a, b)) text = ""
		if (text !== s.text) edits.push({ start: s.start, end: s.end, text })
	}
	if (!edits.length) return { pcb, moved, merged }
	let out = ""
	let i = 0
	for (const e of edits.sort((a, b) => a.start - b.start)) {
		out += pcb.slice(i, e.start) + e.text
		i = e.end
	}
	return { pcb: out + pcb.slice(i), moved, merged }
}

// Every via still across an SMD pad's edge after nudgeVias (its ring over the pad's copper, any net; not a via wholly
// inside a pad, a thermal pad's own: withinPad): KiCad's DRC doesn't flag a
// via in a pad of its own net, and at assembly it wicks the pad's solder away (lead-4, 29 Nov 2026). The board build
// fails such a layout with tscircuit's own words, so the next layout is tried.
export function viasInPads(pcb: string): string[] {
	const pads = netPads(pcb).filter((q) => q.layers.includes("F.Cu") || q.layers.includes("B.Cu"))
	const out: string[] = []
	for (const v of blocks(pcb, "via")) {
		const at = point(v.text, "at"), size = value(v.text, "size")
		if (!at || size === null) continue
		const q = pads.find((p) => ringOverPad(at, size, p) && !withinPad(at, size / 2, p))
		if (q) out.push(`Via hole at (${fmt(at[0])}mm, ${fmt(at[1])}mm) overlaps SMD pad at (${fmt(q.x)}mm, ${fmt(q.y)}mm)`)
	}
	return out
}

// The edge rule alone (the board build applies both through nudgeVias).
export function nudgeEdgeVias(pcb: string, clearanceMm: number): { pcb: string; moved: ViaMove[]; merged: ViaMove[] } {
	return nudgeVias(pcb, { edgeMm: clearanceMm, holeMm: 0 })
}
