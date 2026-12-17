import { copyFileSync, existsSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { KICAD_IMAGE, toolAt } from "./env.ts"
import { mount } from "./mount.ts"
import { run, type RunResult } from "./exec.ts"
import { nativeKicad } from "./kicad-native.ts"
import { dockerBuildsWork, imagePresent } from "./toolchain.ts"
import { dockerRun } from "./containers.ts"
import { FAB_RULES } from "./drc.ts"

// Freerouting for a board tscircuit placed but couldn't route (crowded boards: run 9's 58×22 rover, where no tscircuit
// layout routed with the debug footprint; 16 Nov 2026, measured: Freerouting routes it with 0 DRC errors and 0
// unconnected under the JLCPCB rules, the footprint kept). KiCad's board → Specctra DSN (the fab's track, clearance and
// via, and keep-outs along the edge, which Freerouting honours) → Freerouting (headless, Java 25 in a container: the
// jar needs class file 69) → its session back into the board, the keep-outs removed.
export const FREEROUTING_JAR = "tools/freerouting-2.5.0.jar"
export const JAVA_IMAGE = "eclipse-temurin:25-jre"
// The portable Java `setup routing` puts into the tools home (src/setup/domains.ts installRouting): Adoptium's Temurin 25
// JRE, so Freerouting needs no Docker. macOS's archive keeps its JRE in Contents/Home.
export const JRE_DIR = "tools/jre-25"
export const jreJava = (platform: NodeJS.Platform = process.platform): string => `${JRE_DIR}/${platform === "darwin" ? "Contents/Home/" : ""}bin/java${platform === "win32" ? ".exe" : ""}`
// The jar, in the checkout's tools/ or the tools home's.
export const freeroutingJar = (root: string): string | null => toolAt(root, FREEROUTING_JAR)
export const portableJava = (root: string): string | null => toolAt(root, jreJava())
// Left by `setup routing` when the portable Java didn't start and Docker's Java image stands in for it.
export const JAVA_DOCKER_MARK = "tools/java-in-docker"
export const ROUTE = { trackMm: 0.2, clearanceMm: 0.15, viaMm: 0.45, drillMm: 0.25, edgeMm: FAB_RULES.minEdgeClearanceMm + 0.05, passes: 20 }

const uid = () => `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
const docker = (args: string[], timeoutMs: number): Promise<RunResult> => dockerRun("freerouting", ["-u", uid(), "-e", "HOME=/tmp", ...args], timeoutMs)

// Routes work/<pcbRel> in place. Returns null when it routed every connection, else why not. widths: the track width a
// net needs over the fab's default (a rail's IPC-2221 width, circuit.ts routedWidths): Freerouting routes it at the
// default, then freeroute.py widens it where clearance allows (thin only into fine-pitch pins; track-widths.ts judges).
// Whether this machine can run Freerouting (its jar in tools/, and not switched off): without it the board build skips
// the layouts it would route there, and the 4-layer retry on a trace-bound failure (board.ts).
export const freeroutingAvailable = (root: string): boolean => process.env.BRINGUP_FREEROUTING !== "off" && freeroutingJar(root) !== null
// Everything Freerouting's path runs on: the jar, a Java (the portable one, else Docker's image) and KiCad 10's pcbnew for
// the DSN and SES steps (this machine's KiCad 10, else the kicad/kicad:10.0 image). A jar alone failed at the DSN step.
export async function routingReady(root: string): Promise<boolean> {
	if (!freeroutingAvailable(root)) return false
	const docker = dockerBuildsWork()
	const java = portableJava(root) !== null || (docker && (await imagePresent(JAVA_IMAGE)))
	if (!java) return false
	return (await nativeKicad()).ok || (docker && (await imagePresent(KICAD_IMAGE)))
}
// KiCad's Python on freeroute.py in work: this machine's KiCad 10 when it has one (kicad-native.ts), else the image.
async function pcbnewStep(work: string, args: string[], timeoutMs: number, env: Record<string, string> = {}): Promise<RunResult> {
	const k = await nativeKicad()
	if (k.ok) return run(k.python, ["freeroute.py", ...args], { cwd: work, timeoutMs, env })
	return docker([...Object.entries(env).flatMap(([n, v]) => ["-e", `${n}=${v}`]), "-v", mount(work, "/w"), "-w", "/w", KICAD_IMAGE, "python3", "freeroute.py", ...args], timeoutMs)
}
// Freerouting's jar (copied into work) on the portable Java, else in Docker's Java image.
async function javaStep(root: string, work: string, args: string[], timeoutMs: number): Promise<RunResult> {
	const java = portableJava(root)
	if (java) return run(java, ["-jar", "freerouting.jar", ...args], { cwd: work, timeoutMs })
	return docker(["-v", mount(work, "/w"), "-w", "/w", JAVA_IMAGE, "java", "-jar", "freerouting.jar", ...args], timeoutMs)
}
// The jar missing, not switched off on purpose (BRINGUP_FREEROUTING=off is the intended no-Freerouting path).
export const freeroutingMissing = (root: string): boolean => process.env.BRINGUP_FREEROUTING !== "off" && freeroutingJar(root) === null
// A routing failure on a machine whose Freerouting jar is missing leads with that (lead-2, 9 Dec 2026: cad lost a heavy
// pass to "4 connection(s) left unconnected", the missing router said nowhere). The first line is what the report and
// the run's log show; the build's own lines follow, unchanged.
export function leadWithMissingRouter(root: string, error: unknown): unknown {
	if (!(error instanceof Error) || !freeroutingMissing(root) || error.message.startsWith(FREEROUTING_MISSING)) return error
	if (!/left unconnected|unrouted|skipped|could not route|didn't finish|out of reach|exceeding the [\d.]+ ?mm maximum|maximum length/i.test(error.message)) return error
	return new Error(`${FREEROUTING_MISSING}\n${error.message.replace(`\nFreerouting's layout: ${FREEROUTING_MISSING}`, "")}`)
}
// What the board needed and the one-line way out, for a build that ends without Freerouting (the free tier, an npx install:
// Freerouting runs with Docker and its jar, which a git checkout's `npm run setup` installs; a local route through
// tscircuit's own DSN left 54 connections unrouted on a board KiCad's DSN routes fully, 28 Nov 2026, so it isn't offered).
export const FREEROUTING_MISSING = `this board needed Freerouting (tscircuit's router left connections unrouted at this size), which isn't on this machine: install it once with \`npx bringup-mcp setup routing\` (its jar, a Java and KiCad 10: your own KiCad 10, else Docker; a git checkout's \`npm run setup\` installs it too), or accept a larger board (a change request such as "make the board 4 mm wider")`
// A printer's heater and bed nets on 4 layers (circuit.ts heaterStack) carry their current on copper only the Freerouting
// path lays (the B.Cu corridor and drain pours, stitched to In2): tscircuit's router has no such step, so without the jar
// the board is not built at all, rather than built without that copper (lead-2, 3 Dec 2026).
export const heaterStackNeedsFreerouting = (nets: string[]): string => `the heater and bed copper of this printer (${nets.join(", ")}) needs the Freerouting router, which isn't on this machine; without that copper the board would overheat, so it wasn't built. Install Freerouting once with \`npx bringup-mcp setup routing\` (its jar, a Java and KiCad 10: your own KiCad 10, else Docker; a git checkout's \`npm run setup\` installs it too), then build again`
export async function freeroute(root: string, work: string, pcbRel: string, widths: Map<string, number> = new Map(), fourLayers = false, stack: HeaterStackNet[] = []): Promise<string | null> {
	// BRINGUP_FREEROUTING=off: as if the jar weren't there (the free tier's and CI's path), so a checkout that has it can
	// measure that path too (scripts/board-pass.ts). A jar without a Java or KiCad 10 to run its steps is missing too.
	if (!(await routingReady(root))) return FREEROUTING_MISSING
	const jar = freeroutingJar(root)!
	copyFileSync(resolve(root, "py/freeroute.py"), join(work, "freeroute.py"))
	copyFileSync(jar, join(work, "freerouting.jar"))
	const r = ROUTE
	const wide = [...widths].filter(([, w]) => w > r.trackMm)
	if (wide.length) writeFileSync(join(work, "widths.json"), JSON.stringify(Object.fromEntries(wide)))
	// A printer's heater nets on 4 layers (circuit.ts heaterStack): the DSN step keeps other tracks off their corridors, the
	// ses step pours them and places their vias (freeroute.py stack_copper).
	if (fourLayers && stack.length) writeFileSync(join(work, "stack.json"), JSON.stringify(Object.fromEntries(stack.map((h) => [h.net, { widthMm: h.widthMm, vias: h.vias, viaPitchMm: h.viaPitchMm, refs: h.refs, rowVias: h.rowVias }]))))
	// One pass: the DSN (ground routed, or on a 4-layer board with ground left to its In1 plane: plane), Freerouting,
	// and its count of unrouted connections: "incomplete connections: N" while routing, "the board has N unrouted
	// connection(s)" when it stops short (Freerouting 2.5, the arm board, 26 Nov 2026). The DSN step also gives every
	// ground pad of a 4-layer board its via to In1 before routing (freeroute.py dsn) and says how many it reached.
	const exportDsn = async (plane: boolean, tag: string): Promise<{ fannedAll: boolean } | string> => {
		const dsn = await pcbnewStep(work, ["dsn", pcbRel, `board${tag}.dsn`, ...[r.trackMm, r.clearanceMm, r.viaMm, r.drillMm, r.edgeMm].map(String)], 180_000, plane ? { BRINGUP_GND_PLANE: "1" } : {})
		writeFileSync(join(work, `dsn${tag}.log`), dsn.stdout + "\n" + dsn.stderr)
		if (dsn.code !== 0 || !existsSync(join(work, `board${tag}.dsn`))) return `DSN export failed: ${tail(dsn)}`
		const fan = /ground fan-out: (\d+) of (\d+) surface pads/.exec(dsn.stdout)
		return { fannedAll: !!fan && fan[1] === fan[2] }
	}
	const route = async (tag: string): Promise<{ fr: RunResult; incomplete: number } | string> => {
		const fr = await javaStep(root, work, ["-de", `board${tag}.dsn`, "-do", `board${tag}.ses`, "--gui.enabled=false", "-mp", String(r.passes)], 900_000)
		writeFileSync(join(work, `freerouting-pass${tag || "-tracks"}.log`), fr.stdout + "\n" + fr.stderr)
		if (fr.code !== 0 || !existsSync(join(work, `board${tag}.ses`))) return `Freerouting failed: ${tail(fr)}`
		const last = [...(fr.stdout + fr.stderr).matchAll(/incomplete connections: (\d+)|the board has (\d+) unrouted connection/g)].map((m) => [m[0], m[1] ?? m[2]]).at(-1)
		return { fr, incomplete: last ? Number(last[1]) : NaN }
	}
	const pass = async (plane: boolean, tag: string) => {
		const d = await exportDsn(plane, tag)
		return typeof d === "string" ? d : route(tag)
	}
	let fr: RunResult
	let incomplete: number
	// Every ground pad given its via before routing (lead-2, 2 Dec 2026): ground is the plane's, so the pass that routes
	// it as tracks is time spent for nothing (cnc3-real: 77 s, GND alone 18 unrouted); the plane pass goes first and
	// alone. The plane DSN is exported first (seconds) to learn that; with any pad left the order is as before.
	const planeDsn = fourLayers ? await exportDsn(true, "-plane") : null
	if (planeDsn && typeof planeDsn !== "string" && planeDsn.fannedAll) {
		const plane = await route("-plane")
		if (typeof plane === "string") return plane
		;({ fr, incomplete } = plane)
		for (const ext of ["dsn", "ses"]) copyFileSync(join(work, `board-plane.${ext}`), join(work, `board.${ext}`))
	} else {
		const first = await pass(false, "")
		if (typeof first === "string") return first
		;({ fr, incomplete } = first)
		// A 4-layer board Freerouting couldn't finish with ground as tracks: again with ground left to its In1 plane
		// (stitch joins its pads), kept when it leaves fewer unrouted. lead-3's 100x80 CNC (rev 9): 25 unrouted with ground
		// routed, every signal routed without it. Only as the fallback: on the arm, which routes with ground, the plane pass
		// left 3 small ground pads unjoined.
		if (fourLayers && incomplete !== 0) {
			const plane = typeof planeDsn === "string" || !planeDsn ? await pass(true, "-plane") : await route("-plane")
			if (typeof plane !== "string" && (Number.isNaN(incomplete) || plane.incomplete < incomplete)) {
				;({ fr, incomplete } = plane)
				for (const ext of ["dsn", "ses"]) copyFileSync(join(work, `board-plane.${ext}`), join(work, `board.${ext}`))
			}
		}
	}
	// The board the session goes into, kept beside it (a failed layout's files are copied out: board.ts).
	copyFileSync(join(work, pcbRel), join(work, "pre-ses.kicad_pcb"))
	const ses = await pcbnewStep(work, ["ses", pcbRel, "board.ses", pcbRel, ...(wide.length ? ["widths.json", String(r.clearanceMm), String(r.edgeMm)] : [])], 300_000)
	writeFileSync(join(work, "ses.log"), ses.stdout + "\n" + ses.stderr)
	if (ses.code !== 0) return `SES import failed (exit ${ses.code}): ${tail(ses)}`
	const short = stackShortfall(ses.stdout)
	if (short) return short
	// Its whole output beside the board (freerouting.log), and its last lines in the reason when it gave no count.
	writeFileSync(join(work, "freerouting.log"), fr.stdout + "\n" + fr.stderr)
	// Freerouting's open connections that the copper laid after it joins (the heater stack's corridors, the plane stitches)
	// are not open: KiCad's count on the finished board decides (printer mock 8, 5 Dec 2026: Freerouting 2, KiCad 0).
	// Only provisionally: the build's DRC must also find no short, no clearance error and nothing unconnected on the finished
	// board (kicadJoinedRefused, board.ts), so a pour can't hide a short (lead-2, 5 Dec 2026). The marker carries the
	// reason the layout fails with otherwise.
	if (incomplete !== 0 && sesUnconnected(ses.stdout) === 0) {
		writeFileSync(join(work, KICAD_JOINED), `Freerouting left ${Number.isNaN(incomplete) ? "an unknown number of" : incomplete} connection(s) unrouted`)
		return null
	}
	return incomplete === 0 ? null : Number.isNaN(incomplete) ? `Freerouting gave no count of unrouted connections; its last lines: ${(fr.stdout + "\n" + fr.stderr).trim().split("\n").slice(-4).join(" | ")}` : `Freerouting left ${incomplete} connection(s) unrouted`
}

// Freerouting's own count overruled by KiCad's (freeroute): the file, in the build's folder, holds Freerouting's reason.
export const KICAD_JOINED = "kicad-joined.txt"
// That overrule holds only when the build's DRC finds no short, no clearance error and nothing unconnected (a pour can't
// hide a short): null, or why it doesn't.
export function kicadJoinedRefused(drc: { unconnected: number; byType: Record<string, number> } | null): string | null {
	if (!drc) return "KiCad's DRC didn't run to confirm the copper laid after it joined them"
	const bad = [drc.unconnected ? `${drc.unconnected} unconnected` : "", ...["shorting_items", "clearance"].map((k) => (drc.byType[k] ? `${drc.byType[k]} ${k}` : ""))].filter(Boolean)
	return bad.length ? `KiCad's DRC on the finished board found ${bad.join(", ")}` : null
}

// KiCad's count of unconnected items on the board after the session import and the copper laid after it (freeroute.py ses),
// null when the step didn't print one.
export function sesUnconnected(out: string): number | null {
	const m = /unconnected after the copper: (\d+)/.exec(out)
	return m ? Number(m[1]) : null
}

// The last lines that say something: KiCad's image-handler "Debug:" lines come after a Python traceback (run 7, 2 Dec 2026).
export interface HeaterStackNet { net: string; amps: number; widthMm: number; vias: number; viaPitchMm?: number; refs?: string[]; rowVias?: Record<string, number> }
// The heater stack's vias against their need (lead-2, 3 Dec 2026: blocking on a printer): along each corridor and in each
// MOSFET's drain array, one 0.45/0.25 mm via per 0.9 A. A shortfall fails the layout, as an unrouted connection does.
export function stackShortfall(out: string): string | null {
	const short: string[] = []
	for (const m of out.matchAll(/heater stack (\S+): [\d.]+ mm corridor, (\d+) vias along it(?: \([^)]*\))?, drain vias (.*), need (\d+) each/g)) {
		const need = Number(m[4])
		if (Number(m[2]) < need) short.push(`${m[1]} has ${m[2]} of ${need} vias between its B.Cu pour and In2 (in its piece of In2 with the fewest)`)
		for (const d of m[3] === "none" ? [] : m[3].split(", ")) {
			// "Q7 6/9": a series switch's row with its own need (rowVias); "Q4 7": the net's.
			const [ref, got] = d.split(" ")
			const [n, own] = got.split("/")
			const want = own === undefined ? need : Number(own)
			if (Number(n) < want) short.push(`${m[1]} has ${n} of ${want} vias at ${ref}'s pads`)
		}
	}
	return short.length ? `the heater stack is short of vias: ${short.join("; ")}` : null
}

const tail = (r: RunResult) => (r.stderr || r.stdout).trim().split("\n").filter((l) => !/: Debug: /.test(l) && !/^swig\/python detected/.test(l)).slice(-2).join(" ")

// A rule area with no copper under each part's body (freeroute.py bodies: {ref: [length, width] mm}), the pours cut out
// of it, in work/<pcbRel> in place. Each pad keeps a way out to the body's edge as wide as a track and its clearance on
// both sides, by the rules the board is routed with (ROUTE, as the DSN sets them) or its own if wider. Best effort: without Docker there is no KiCad to check it either.
export async function bodyKeepouts(root: string, work: string, pcbRel: string, sizes: Record<string, [number, number]>): Promise<boolean> {
	copyFileSync(resolve(root, "py/freeroute.py"), join(work, "freeroute.py"))
	writeFileSync(join(work, "bodies.json"), JSON.stringify(sizes))
	const r = await pcbnewStep(work, ["bodies", pcbRel, pcbRel, "bodies.json", String(ROUTE.trackMm), String(ROUTE.clearanceMm)], 120_000)
	return r.code === 0
}

// The ground pour's pieces on each copper layer (freeroute.py islands): the vias of its net inside each, the pads it
// reaches ("U1.14"), and joined: the same number on every piece of one pour network (pieces joined by a via or a
// through-hole pad, not by a track or a part's internal join).
export interface PourIsland { net: string; layer: string; areaMm2: number; vias: number; pads: string[]; joined?: number }
// A board tscircuit routed, its ground stitched (lead-2, 9 Dec 2026): each ground pad of a board with an inner plane gets
// its via where one fits (freeroute.py stitch, as Freerouting's boards get), the pours are filled, and the islands
// read back, in work/<pcbRel> in place. stitch false: only filled and read (a Freerouting board, stitched in its ses step).
// Null without KiCad's Python (no Docker image and no local KiCad: no DRC either).
export async function groundStep(root: string, work: string, pcbRel: string, stitch: boolean): Promise<{ vias: number; islands: PourIsland[] } | null> {
	copyFileSync(resolve(root, "py/freeroute.py"), join(work, "freeroute.py"))
	const r = await pcbnewStep(work, ["ground", pcbRel, pcbRel, String(ROUTE.clearanceMm), String(ROUTE.edgeMm), stitch ? "1" : "0"], 180_000)
	const line = r.stdout.split("\n").find((l) => l.startsWith("ISLANDS "))
	if (r.code !== 0 || !line) return null
	return { vias: Number(/stitch vias (\d+)/.exec(r.stdout)?.[1] ?? 0), islands: JSON.parse(line.slice("ISLANDS ".length)) as PourIsland[] }
}
