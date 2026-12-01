import { copyFileSync, existsSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { KICAD_IMAGE } from "./env.ts"
import { mount } from "./mount.ts"
import { type RunResult } from "./exec.ts"
import { dockerRun } from "./containers.ts"
import { FAB_RULES } from "./drc.ts"

// Freerouting for a board tscircuit placed but couldn't route (crowded boards: run 9's 58×22 rover, where no tscircuit
// layout routed with the debug footprint; 16 Nov 2026, measured: Freerouting routes it with 0 DRC errors and 0
// unconnected under the JLCPCB rules, the footprint kept). KiCad's board → Specctra DSN (the fab's track, clearance and
// via, and keep-outs along the edge, which Freerouting honours) → Freerouting (headless, Java 25 in a container: the
// jar needs class file 69) → its session back into the board, the keep-outs removed.
export const FREEROUTING_JAR = "tools/freerouting-2.5.0.jar"
export const JAVA_IMAGE = "eclipse-temurin:25-jre"
export const ROUTE = { trackMm: 0.2, clearanceMm: 0.15, viaMm: 0.45, drillMm: 0.25, edgeMm: FAB_RULES.minEdgeClearanceMm + 0.05, passes: 20 }

const uid = () => `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
const docker = (args: string[], timeoutMs: number): Promise<RunResult> => dockerRun("freerouting", ["-u", uid(), "-e", "HOME=/tmp", ...args], timeoutMs)

// Routes work/<pcbRel> in place. Returns null when it routed every connection, else why not. widths: the track width a
// net needs over the fab's default (a rail's IPC-2221 width, circuit.ts routedWidths): Freerouting routes it at the
// default, then freeroute.py widens it where clearance allows (thin only into fine-pitch pins; track-widths.ts judges).
// Whether this machine can run Freerouting (its jar in tools/, and not switched off): without it the board build skips
// the layouts it would route there, and the 4-layer retry on a trace-bound failure (board.ts).
export const freeroutingAvailable = (root: string): boolean => process.env.BRINGUP_FREEROUTING !== "off" && existsSync(resolve(root, FREEROUTING_JAR))
// What the board needed and the one-line way out, for a build that ends without Freerouting (the free tier, an npx install:
// Freerouting runs with Docker and its jar, which a git checkout's `npm run setup` installs; a local route through
// tscircuit's own DSN left 54 connections unrouted on a board KiCad's DSN routes fully, 28 Nov 2026, so it isn't offered).
export const FREEROUTING_MISSING = `this board needed Freerouting (tscircuit's router left connections unrouted at this size), which isn't on this machine (it runs with Docker and its jar, ${FREEROUTING_JAR}, from a git checkout's \`npm run setup\`): install Docker and rerun from a checkout, or accept a larger board (a change request such as "make the board 4 mm wider")`
export async function freeroute(root: string, work: string, pcbRel: string, widths: Map<string, number> = new Map(), fourLayers = false): Promise<string | null> {
	const jar = resolve(root, FREEROUTING_JAR)
	// BRINGUP_FREEROUTING=off: as if the jar weren't there (the free tier's and CI's path: `bringup setup board` installs no
	// Freerouting), so a checkout that has it can measure that path too (scripts/board-pass.ts).
	if (!freeroutingAvailable(root)) return FREEROUTING_MISSING
	copyFileSync(resolve(root, "py/freeroute.py"), join(work, "freeroute.py"))
	copyFileSync(jar, join(work, "freerouting.jar"))
	const v = ["-v", mount(work, "/w"), "-w", "/w"]
	const r = ROUTE
	const wide = [...widths].filter(([, w]) => w > r.trackMm)
	if (wide.length) writeFileSync(join(work, "widths.json"), JSON.stringify(Object.fromEntries(wide)))
	// One pass: the DSN (ground routed, or on a 4-layer board with ground left to its In1 plane: plane), Freerouting,
	// and its count of unrouted connections: "incomplete connections: N" while routing, "the board has N unrouted
	// connection(s)" when it stops short (Freerouting 2.5, the arm board, 26 Nov 2026).
	const pass = async (plane: boolean, tag: string): Promise<{ fr: RunResult; incomplete: number } | string> => {
		const env = plane ? ["-e", "BRINGUP_GND_PLANE=1"] : []
		const dsn = await docker([...env, ...v, KICAD_IMAGE, "python3", "freeroute.py", "dsn", pcbRel, `board${tag}.dsn`, ...[r.trackMm, r.clearanceMm, r.viaMm, r.drillMm, r.edgeMm].map(String)], 180_000)
		if (dsn.code !== 0 || !existsSync(join(work, `board${tag}.dsn`))) return `DSN export failed: ${tail(dsn)}`
		const fr = await docker([...v, JAVA_IMAGE, "java", "-jar", "freerouting.jar", "-de", `board${tag}.dsn`, "-do", `board${tag}.ses`, "--gui.enabled=false", "-mp", String(r.passes)], 900_000)
		if (fr.code !== 0 || !existsSync(join(work, `board${tag}.ses`))) return `Freerouting failed: ${tail(fr)}`
		const last = [...(fr.stdout + fr.stderr).matchAll(/incomplete connections: (\d+)|the board has (\d+) unrouted connection/g)].map((m) => [m[0], m[1] ?? m[2]]).at(-1)
		return { fr, incomplete: last ? Number(last[1]) : NaN }
	}
	const first = await pass(false, "")
	if (typeof first === "string") return first
	let { fr, incomplete } = first
	// A 4-layer board Freerouting couldn't finish with ground as tracks: again with ground left to its In1 plane (stitch
	// joins its pads), kept when it leaves fewer unrouted. lead-3's 100x80 CNC (rev 9): 25 unrouted with ground routed,
	// every signal routed without it. Only as the fallback: on the arm, which routes with ground, the plane pass left 3
	// small ground pads unjoined.
	if (fourLayers && incomplete !== 0) {
		const plane = await pass(true, "-plane")
		if (typeof plane !== "string" && (Number.isNaN(incomplete) || plane.incomplete < incomplete)) {
			;({ fr, incomplete } = plane)
			for (const ext of ["dsn", "ses"]) copyFileSync(join(work, `board-plane.${ext}`), join(work, `board.${ext}`))
		}
	}
	const ses = await docker([...v, KICAD_IMAGE, "python3", "freeroute.py", "ses", pcbRel, "board.ses", pcbRel, ...(wide.length ? ["widths.json", String(r.clearanceMm), String(r.edgeMm)] : [])], 300_000)
	if (ses.code !== 0) return `SES import failed: ${tail(ses)}`
	// Its whole output beside the board (freerouting.log), and its last lines in the reason when it gave no count.
	writeFileSync(join(work, "freerouting.log"), fr.stdout + "\n" + fr.stderr)
	return incomplete === 0 ? null : Number.isNaN(incomplete) ? `Freerouting gave no count of unrouted connections; its last lines: ${(fr.stdout + "\n" + fr.stderr).trim().split("\n").slice(-4).join(" | ")}` : `Freerouting left ${incomplete} connection(s) unrouted`
}

const tail = (r: RunResult) => (r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ")

// A rule area with no copper under each part's body (freeroute.py bodies: {ref: [length, width] mm}), the pours cut out
// of it, in work/<pcbRel> in place. Each pad keeps a way out to the body's edge as wide as a track and its clearance on
// both sides, by the rules the board is routed with (ROUTE, as the DSN sets them) or its own if wider. Best effort: without Docker there is no KiCad to check it either.
export async function bodyKeepouts(root: string, work: string, pcbRel: string, sizes: Record<string, [number, number]>): Promise<boolean> {
	copyFileSync(resolve(root, "py/freeroute.py"), join(work, "freeroute.py"))
	writeFileSync(join(work, "bodies.json"), JSON.stringify(sizes))
	const r = await docker(["-v", mount(work, "/w"), "-w", "/w", KICAD_IMAGE, "python3", "freeroute.py", "bodies", pcbRel, pcbRel, "bodies.json", String(ROUTE.trackMm), String(ROUTE.clearanceMm)], 120_000)
	return r.code === 0
}
