// The physical copper path between two pads of a routed board (BRI-179, 8 Dec 2026). tscircuit's own length check
// sums the copper it charged to a trace, and it charges a net's copper to the first trace touching an end: on the
// free-tier rover a 3.3 mm gap from the IMU's VDD to its capacitor read 32-54 mm, and changing only which trace is
// charged could as well hide a real detour. This walks the board itself: tracks, arcs, vias and pads, as KiCad has them,
// and gives the shortest run of track from one pad to the other. Pours are not walked: a pad joined to the other only
// through a pour has no track path (null), and the check leaves it to DRC's connectivity.
import type { ContractSnapshot } from "../contract/types.ts"
import { boundedCapPads } from "../codegen/circuit.ts"
import { parseSexpr } from "./kicad-pcb.ts"
import type { PourIsland } from "./freerouting.ts"

type Sx = string | Sx[]
const kids = (n: Sx[], head: string) => n.filter((c): c is Sx[] => Array.isArray(c) && c[0] === head)
const num = (n: Sx[] | undefined, i: number) => Number(n?.[i] ?? 0)

interface Pad { ref: string; pad: string; x: number; y: number; hw: number; hh: number; layers: string[] }
interface Seg { a: [number, number]; b: [number, number]; w: number; layer: string }
interface Via { x: number; y: number; r: number }

export interface Copper { pads: Pad[]; segs: Seg[]; vias: Via[] }

const COPPER = (l: string) => /\.Cu$/.test(l)
const padLayers = (ls: string[]) => ls.flatMap((l) => (l === "*.Cu" || l === "F&B.Cu" ? ["F.Cu", "B.Cu", "In1.Cu", "In2.Cu"] : COPPER(l) ? [l] : []))

// The copper of a kicad_pcb: every footprint pad (board frame), track, arc (as two chords) and via.
export function readCopper(text: string): Copper {
	const top = parseSexpr(text)
	const pcb = (top.find((n) => Array.isArray(n) && n[0] === "kicad_pcb") as Sx[] | undefined) ?? []
	const pads: Pad[] = []
	for (const f of kids(pcb, "footprint")) {
		const at = kids(f, "at")[0]
		const [fx, fy, frot] = [num(at, 1), num(at, 2), num(at, 3)]
		const ref = String(kids(f, "property").find((p) => p[1] === "Reference")?.[2] ?? kids(f, "fp_text").find((p) => p[1] === "reference")?.[2] ?? "")
		for (const p of kids(f, "pad")) {
			const pat = kids(p, "at")[0]
			const size = kids(p, "size")[0]
			const [px, py] = [num(pat, 1), num(pat, 2)]
			// KiCad turns a footprint counter-clockwise on screen with y down: x' = x cos + y sin, y' = -x sin + y cos.
			const t = (frot * Math.PI) / 180
			const x = fx + px * Math.cos(t) + py * Math.sin(t)
			const y = fy - px * Math.sin(t) + py * Math.cos(t)
			const turn = ((Math.round(pat?.[3] !== undefined ? num(pat, 3) : frot) % 180) + 180) % 180 === 90
			const [w, h] = [num(size, 1), num(size, 2)]
			pads.push({ ref, pad: String(p[1]), x, y, hw: (turn ? h : w) / 2, hh: (turn ? w : h) / 2, layers: padLayers(kids(p, "layers").flatMap((l) => l.slice(1).map(String))) })
		}
	}
	const segs: Seg[] = []
	for (const s of kids(pcb, "segment")) {
		const [st, en] = [kids(s, "start")[0], kids(s, "end")[0]]
		segs.push({ a: [num(st, 1), num(st, 2)], b: [num(en, 1), num(en, 2)], w: num(kids(s, "width")[0], 1), layer: String(kids(s, "layer")[0]?.[1] ?? "") })
	}
	for (const s of kids(pcb, "arc")) {
		const [st, md, en] = [kids(s, "start")[0], kids(s, "mid")[0], kids(s, "end")[0]]
		const [w, layer] = [num(kids(s, "width")[0], 1), String(kids(s, "layer")[0]?.[1] ?? "")]
		segs.push({ a: [num(st, 1), num(st, 2)], b: [num(md, 1), num(md, 2)], w, layer }, { a: [num(md, 1), num(md, 2)], b: [num(en, 1), num(en, 2)], w, layer })
	}
	const vias: Via[] = kids(pcb, "via").map((v) => ({ x: num(kids(v, "at")[0], 1), y: num(kids(v, "at")[0], 2), r: num(kids(v, "size")[0], 1) / 2 }))
	return { pads, segs, vias }
}

const d = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1])
// Where on a segment a point lies (0..1) and how far from it.
function onSeg(p: [number, number], s: Seg): { t: number; dist: number } {
	const [dx, dy] = [s.b[0] - s.a[0], s.b[1] - s.a[1]]
	const len2 = dx * dx + dy * dy
	const t = len2 ? Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / len2)) : 0
	return { t, dist: d(p, [s.a[0] + t * dx, s.a[1] + t * dy]) }
}

// The shortest track run (mm) from pad `from` to pad `to` ("U6.8", "C8.1"), or null when no track joins them.
export function copperPathMm(c: Copper, from: string, to: string): number | null {
	const find = (key: string) => {
		const [ref, pad] = [key.slice(0, key.lastIndexOf(".")), key.slice(key.lastIndexOf(".") + 1)]
		return c.pads.filter((p) => p.ref === ref && p.pad === pad)
	}
	const [A, B] = [find(from), find(to)]
	if (!A.length || !B.length) return null
	// Nodes: each segment end, each via, each pad. Edges: along a segment (split where another's end or a via sits on
	// it), between a segment end and the pad or via it lies on (0), and between coincident ends of one layer (0).
	const nodes: { id: number; layer: string | null; p: [number, number] }[] = []
	const adj: [number, number][][] = []
	const node = (layer: string | null, p: [number, number]) => { nodes.push({ id: nodes.length, layer, p }); adj.push([]); return nodes.length - 1 }
	const edge = (i: number, j: number, w: number) => { adj[i].push([j, w]); adj[j].push([i, w]) }
	const ends = c.segs.map((s) => [node(s.layer, s.a), node(s.layer, s.b)] as const)
	const viaIds = c.vias.map((v) => node(null, [v.x, v.y]))
	const padIds = new Map<Pad, number>(c.pads.filter((p) => A.includes(p) || B.includes(p)).map((p) => [p, node(null, [p.x, p.y])]))
	const inPad = (p: Pad, q: [number, number], layer: string, slack: number) => p.layers.includes(layer) && Math.abs(q[0] - p.x) <= p.hw + slack && Math.abs(q[1] - p.y) <= p.hh + slack
	c.segs.forEach((s, i) => {
		// Points along this segment where other copper joins it: ends of the same layer's segments, and vias.
		const stops: { t: number; id: number }[] = [{ t: 0, id: ends[i][0] }, { t: 1, id: ends[i][1] }]
		c.segs.forEach((o, j) => {
			if (j === i || o.layer !== s.layer) return
			for (const k of [0, 1] as const) {
				const q = k ? o.b : o.a
				const at = onSeg(q, s)
				if (at.dist <= (s.w + o.w) / 2 * 0.5 + 1e-6) stops.push({ t: at.t, id: ends[j][k] })
			}
		})
		c.vias.forEach((v, k) => { const at = onSeg([v.x, v.y], s); if (at.dist <= v.r) stops.push({ t: at.t, id: viaIds[k] }) })
		for (const [p, id] of padIds) for (const k of [0, 1] as const) if (inPad(p, k ? s.b : s.a, s.layer, s.w / 2)) edge(ends[i][k], id, 0)
		stops.sort((x, y) => x.t - y.t)
		const len = d(s.a, s.b)
		for (let k = 1; k < stops.length; k++) edge(stops[k - 1].id, stops[k].id, (stops[k].t - stops[k - 1].t) * len)
	})
	// Dijkstra from every pad of `from` to any pad of `to`.
	const dist = new Array(nodes.length).fill(Infinity)
	const done = new Array(nodes.length).fill(false)
	for (const p of A) dist[padIds.get(p)!] = 0
	const goal = new Set(B.map((p) => padIds.get(p)!))
	for (;;) {
		let u = -1
		for (let i = 0; i < nodes.length; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i
		if (u < 0) return null
		if (goal.has(u)) return dist[u]
		done[u] = true
		for (const [v, w] of adj[u]) if (dist[u] + w < dist[v]) dist[v] = dist[u] + w
	}
}

// pin and cap: the two pads ("U6.6", "C9.2"). pour, a GND end's only: "joined" when one pour network (pieces joined
// by vias) reaches both pads, "apart" when none does, "unread" when the pour wasn't read (no KiCad Python).
export interface CapPath { label: string; mm: number | null; bound: number; ground: boolean; pin?: string; cap?: string; pour?: "joined" | "apart" | "unread" }
// Every bounded pin-to-capacitor trace measured on the routed board (kicad_pcb text), and those over their bound.
export function capPathsOnBoard(s: ContractSnapshot, board: string | Copper): { all: CapPath[]; long: CapPath[] } {
	const c = typeof board === "string" ? readCopper(board) : board
	const all = boundedCapPads(s).map((b) => ({ label: b.label, mm: copperPathMm(c, b.pin, b.cap), bound: b.bound, ground: b.ground, pin: b.pin, cap: b.cap }))
	return { all, long: all.filter((p) => p.mm !== null && p.mm > p.bound + 1e-6) }
}

// A GND end's length counts tracks only (pours aren't walked), so over its bound it is excused only where the pour
// network itself joins its two pads (lead-2, 10 Dec 2026): pieces of pour joined through their vias count; a piece that
// reaches the pair only through a part's internal join (a module's lone sliver), or no piece at all, doesn't.
// islands null: the pour wasn't read.
export function judgeGroundEnds(paths: CapPath[], islands: PourIsland[] | null): CapPath[] {
	const networks = (pad: string) => new Set((islands ?? []).flatMap((i, k) => (i.pads.includes(pad) ? [`${i.net}#${i.joined ?? `piece${k}`}`] : [])))
	return paths.map((p) => {
		if (!p.ground) return p
		if (!islands || !p.pin || !p.cap) return { ...p, pour: "unread" as const }
		const at = networks(p.cap)
		return { ...p, pour: [...networks(p.pin)].some((n) => at.has(n)) ? ("joined" as const) : ("apart" as const) }
	})
}

// The same copper from tscircuit's circuit.json: its routed traces (wire points, a layer change at a via point) and
// pcb_vias, and each pad under the KiCad name it exports to (component name, pin number). It reads a layout tscircuit
// refused before exporting it.
type El = Record<string, any>
const LAYER: Record<string, string> = { top: "F.Cu", bottom: "B.Cu", inner1: "In1.Cu", inner2: "In2.Cu" }
export function copperFromCircuitJson(elements: El[]): Copper {
	const byId = (type: string, key: string) => new Map(elements.filter((e) => e.type === type).map((e) => [e[key], e]))
	const ports = byId("pcb_port", "pcb_port_id"), sports = byId("source_port", "source_port_id"), comps = byId("source_component", "source_component_id")
	const name = (pcbPortId: string | undefined) => {
		const sp = sports.get(ports.get(pcbPortId)?.source_port_id)
		const comp = comps.get(sp?.source_component_id)
		return sp && comp && sp.pin_number !== undefined ? { ref: String(comp.name), pad: String(sp.pin_number) } : null
	}
	const pads: Pad[] = []
	for (const e of elements) {
		if (e.type === "pcb_smtpad") {
			const n = name(e.pcb_port_id)
			const [w, h] = e.shape === "circle" ? [e.radius * 2, e.radius * 2] : [e.width ?? 0, e.height ?? 0]
			const turn = Math.round(((e.ccw_rotation ?? 0) % 180 + 180) % 180) === 90
			if (n) pads.push({ ...n, x: e.x, y: e.y, hw: (turn ? h : w) / 2, hh: (turn ? w : h) / 2, layers: [LAYER[e.layer] ?? e.layer] })
		} else if (e.type === "pcb_plated_hole") {
			const n = name(e.pcb_port_id)
			const r = Math.max(e.outer_diameter ?? 0, e.rect_pad_width ?? 0, e.outer_width ?? 0) / 2
			if (n) pads.push({ ...n, x: e.x, y: e.y, hw: r, hh: Math.max(r, (e.rect_pad_height ?? e.outer_height ?? 0) / 2), layers: (e.layers ?? []).map((l: string) => LAYER[l] ?? l) })
		}
	}
	const segs: Seg[] = []
	const vias: Via[] = elements.filter((e) => e.type === "pcb_via").map((e) => ({ x: e.x, y: e.y, r: (e.outer_diameter ?? 0.6) / 2 }))
	for (const t of elements.filter((e) => e.type === "pcb_trace")) {
		const r: El[] = t.route ?? []
		for (let i = 1; i < r.length; i++) {
			const [a, b] = [r[i - 1], r[i]]
			if (a.route_type === "via") vias.push({ x: a.x, y: a.y, r: 0.3 })
			if (a.route_type !== "wire" || b.route_type !== "wire" || a.layer !== b.layer) continue
			segs.push({ a: [a.x, a.y], b: [b.x, b.y], w: a.width ?? 0.15, layer: LAYER[a.layer] ?? a.layer })
		}
	}
	return { pads, segs, vias }
}
