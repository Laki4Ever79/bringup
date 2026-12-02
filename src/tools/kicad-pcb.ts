// Reading a kicad_pcb in the engine: its footprints, the board outline's box and the bodies' keepout rule areas
// (moved from the page's close-up, 1 Dec 2026, so the public engine's copper test reads boards without the page).
import { BODY_KEEPOUT } from "./drc.ts"

// One footprint of a kicad_pcb: its reference, library name, placement and the 3D model files it names.
export interface KicadFootprint {
	ref: string
	name: string
	x: number
	y: number
	models: string[]
}

type Sx = string | Sx[]

// A kicad_pcb as nested lists of atoms (quoted strings unquoted). Both writers' layouts read alike this way: KiCad's
// own (tabs, quoted layers, `(footprint "name"` on one line) and older tscircuit exports (spaces, bare layers, the name
// on the next line).
export function parseSexpr(text: string): Sx[] {
	const root: Sx[] = []
	const stack: Sx[][] = [root]
	const re = /\(|\)|"((?:[^"\\]|\\.)*)"|[^\s()"]+/g
	for (let m = re.exec(text); m; m = re.exec(text)) {
		const top = stack[stack.length - 1]
		if (m[0] === "(") {
			const list: Sx[] = []
			top.push(list)
			stack.push(list)
		} else if (m[0] === ")") {
			if (stack.length > 1) stack.pop()
		} else top.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[0])
	}
	return root
}

const kids = (n: Sx[], head: string) => n.filter((c): c is Sx[] => Array.isArray(c) && c[0] === head)

// The footprints and the board outline's box of a kicad_pcb.
export function readKicadPcb(text: string): { footprints: KicadFootprint[]; outline: { x0: number; y0: number; x1: number; y1: number } | null; bodyZones: { layers: string[]; pts: [number, number][] }[] } {
	const top = parseSexpr(text)
	const pcb = (top.find((n) => Array.isArray(n) && n[0] === "kicad_pcb") as Sx[] | undefined) ?? []
	const footprints: KicadFootprint[] = kids(pcb, "footprint").map((f) => {
		const at = kids(f, "at")[0]
		const prop = kids(f, "property").find((p) => p[1] === "Reference")
		const text = kids(f, "fp_text").find((p) => p[1] === "reference")
		return {
			name: typeof f[1] === "string" ? f[1] : "",
			ref: String((prop?.[2] ?? text?.[2] ?? "") as string),
			x: Number(at?.[1] ?? 0),
			y: Number(at?.[2] ?? 0),
			models: kids(f, "model").map((m) => String(m[1])),
		}
	})
	const xs: number[] = [], ys: number[] = []
	const points = (n: Sx[]) => {
		for (const c of n) {
			if (!Array.isArray(c)) continue
			if (["start", "end", "mid", "center", "xy"].includes(c[0] as string)) {
				xs.push(Number(c[1]))
				ys.push(Number(c[2]))
			} else if (c[0] === "pts") points(c)
		}
	}
	for (const n of pcb) if (Array.isArray(n) && /^gr_(line|rect|arc|poly|circle)$/.test(String(n[0])) && kids(n, "layer").some((l) => l[1] === "Edge.Cuts")) points(n)
	const outline = xs.length ? { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } : null
	// The bodies' keepout rule areas (KiCad frame), one per layer.
	const bodyZones = kids(pcb, "zone").filter((z) => kids(z, "name").some((n) => n[1] === BODY_KEEPOUT)).map((z) => ({
		layers: [...kids(z, "layer").map((l) => String(l[1])), ...kids(z, "layers").flatMap((l) => l.slice(1).map(String))],
		pts: kids(kids(z, "polygon")[0] ?? [], "pts").flatMap((p) => kids(p, "xy").map((q): [number, number] => [Number(q[1]), Number(q[2])])),
	}))
	return { footprints, outline, bodyZones }
}

// Whether a point is inside a polygon (even-odd). src/dashboard/board-closeup.js has its own copy for the browser.
export function pointInPoly(x: number, y: number, pts: [number, number][]): boolean {
	let inside = false
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i], [xj, yj] = pts[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
	}
	return inside
}
