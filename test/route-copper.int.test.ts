import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, cpSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "../src/run.ts"
import { detectEnvironment, KICAD_IMAGE } from "../src/tools/env.ts"
import { mount } from "../src/tools/mount.ts"
import { run } from "../src/tools/exec.ts"
import { tempDir } from "./helpers.ts"
import { netCopper } from "../src/tools/track-widths.ts"
import { ROUTE } from "../src/tools/freerouting.ts"
import { pointInPoly, readKicadPcb } from "../src/tools/kicad-pcb.ts"
import { writeFileSync } from "node:fs"

const env = await detectEnvironment(ROOT)
const uid = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`

// The arm board (25 Nov 2026) came back from Freerouting with 499 "zone clearance 0.15 mm, actual 0" errors: the pours
// were handed to Freerouting as planes and routed over, but their fill was the one tscircuit drew before any track, and
// nothing refilled it. freeroute.py now refills after the session import; this checks that step on a board whose pour
// was filled before a track of another net crossed it.
test("a pour filled before the routing is refilled around the new track: its zone clearance errors go", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = tempDir()
	cpSync(join(ROOT, "test/data/drc-j1"), dir, { recursive: true })
	copyFileSync(join(ROOT, "test/data/stale-pour.py"), join(dir, "stale-pour.py"))
	copyFileSync(join(ROOT, "py/freeroute.py"), join(dir, "freeroute.py"))
	const script = [
		"python3 stale-pour.py board.kicad_pcb stale.kicad_pcb",
		"python3 freeroute.py refill stale.kicad_pcb fixed.kicad_pcb",
		"for b in stale fixed; do cp board.kicad_pro $b.kicad_pro; kicad-cli pcb drc --format json -o $b.json $b.kicad_pcb >/dev/null; done",
	].join(" && ")
	const r = await run("docker", ["run", "--rm", "-u", uid, "-e", "HOME=/tmp", "-v", mount(dir, "/w"), "-w", "/w", KICAD_IMAGE, "sh", "-c", script], { timeoutMs: 280_000 })
	assert.equal(r.code, 0, r.stderr)
	const zoneClearance = (b: string) => (JSON.parse(readFileSync(join(dir, `${b}.json`), "utf8")).violations as { description: string }[]).filter((v) => /zone clearance/.test(v.description)).length
	assert.ok(zoneClearance("stale") >= 1, "the stale board shows the bug")
	assert.equal(zoneClearance("fixed"), 0)
})

// Option c (lead-2, 26 Nov 2026): a rail routed at the default track is widened afterwards where clearance allows. On the
// logger board (DRC-clean), VBUS asked for 1 mm: where there is room it widens, none of it crosses another net's clearance.
test("a wide net is widened after routing where there is room, never into another net's clearance", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = tempDir()
	cpSync(join(ROOT, "test/data/drc-j1"), dir, { recursive: true })
	copyFileSync(join(ROOT, "py/freeroute.py"), join(dir, "freeroute.py"))
	writeFileSync(join(dir, "widths.json"), JSON.stringify({ VBUS: 1 }))
	const script = [
		"python3 freeroute.py widen board.kicad_pcb wide.kicad_pcb widths.json 0.15 0.35",
		"cp board.kicad_pro wide.kicad_pro",
		"kicad-cli pcb drc --format json -o wide.json wide.kicad_pcb >/dev/null",
	].join(" && ")
	const r = await run("docker", ["run", "--rm", "-u", uid, "-e", "HOME=/tmp", "-v", mount(dir, "/w"), "-w", "/w", KICAD_IMAGE, "sh", "-c", script], { timeoutMs: 280_000 })
	assert.equal(r.code, 0, r.stderr)
	// Wider than the routed 0.2 mm where there was room (the small logger has little room for a full 1 mm).
	const before = netCopper(readFileSync(join(dir, "board.kicad_pcb"), "utf8"), new Map([["VBUS", 0.25]]))[0]
	const after = netCopper(readFileSync(join(dir, "wide.kicad_pcb"), "utf8"), new Map([["VBUS", 0.25]]))[0]
	assert.equal(before.atWidthMm, 0)
	assert.ok(after.atWidthMm > 0, JSON.stringify(after))
	assert.ok(Math.abs(after.totalMm - before.totalMm) < 0.01, "the same track, only wider")
	const v = JSON.parse(readFileSync(join(dir, "wide.json"), "utf8")).violations as { type: string; items: { description: string }[] }[]
	assert.equal(v.filter((x) => x.type === "clearance").length, 0)
	// Nor into a hole's clearance (J1's unplated locating holes sit by VBUS).
	assert.equal(v.filter((x) => x.type === "hole_clearance" && x.items.some((i) => /\[VBUS\]/.test(i.description))).length, 0)
})

// "No copper under the sensor other than at the pin pads" (SHT4x datasheet V7.3, Figure 17; the catalog's keepout). The
// rover's board at 50×30 (board-pass, 30 Nov 2026), routed by tscircuit before the rule: 5 tracks under U2 on F.Cu, 1 on
// B.Cu, and the GND pour on B.Cu under the body. freeroute.py bodies puts the keepout on the board: the DRC names each
// of those tracks and nothing else, and the pour is cut out of it.
test("a body's keepout: the DRC flags each track under the SHT40 and nothing else, and the pour is cut out", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = tempDir()
	cpSync(join(ROOT, "test/data/body-sht40"), dir, { recursive: true })
	copyFileSync(join(ROOT, "py/freeroute.py"), join(dir, "freeroute.py"))
	copyFileSync(join(ROOT, "test/data/body-fill.py"), join(dir, "body-fill.py"))
	writeFileSync(join(dir, "bodies.json"), JSON.stringify({ U2: [1.5, 1.5] }))
	const script = [
		"python3 body-fill.py board.kicad_pcb",
		`python3 freeroute.py bodies board.kicad_pcb body.kicad_pcb bodies.json ${ROUTE.trackMm} ${ROUTE.clearanceMm}`,
		// A tighter-spaced rule set than ours: wider tracks and clearance, so wider ways out.
		"python3 freeroute.py bodies board.kicad_pcb wide.kicad_pcb bodies.json 0.25 0.2",
		"python3 body-fill.py body.kicad_pcb",
		"cp board.kicad_pro body.kicad_pro && cp board.kicad_dru body.kicad_dru",
		"kicad-cli pcb drc --format json --severity-all -o before.json board.kicad_pcb >/dev/null",
		"kicad-cli pcb drc --format json --severity-all -o body.json body.kicad_pcb >/dev/null",
	].join(" && ")
	const r = await run("docker", ["run", "--rm", "-u", uid, "-e", "HOME=/tmp", "-v", mount(dir, "/w"), "-w", "/w", KICAD_IMAGE, "sh", "-c", script], { timeoutMs: 280_000 })
	assert.equal(r.code, 0, r.stderr)
	assert.match(r.stdout, /body keepouts \['U2'\] escape 0\.550 mm/)
	assert.match(r.stdout, /body keepouts \['U2'\] escape 0\.700 mm/)
	// Each pad's ways out, measured on the saved rule area: the gaps in it just inside the body's edges on the pads' layer.
	// The SHT40's pads (y ±0.4, x ±0.7) cross the side edges and sit 0.2 mm from the top and bottom ones, so each escapes
	// both ways (lead-2, 30 Nov 2026): along a side edge one gap per pad from its escape's inner edge to the corner
	// (0.75 - 0.4 + escape / 2), along the top and bottom two at the corners (0.75 - 0.7 + escape / 2), and the strip
	// between the pads closed.
	const ways = (b: string, along: "side" | "end") => {
		const z = readKicadPcb(readFileSync(join(dir, `${b}.kicad_pcb`), "utf8")).bodyZones.find((x) => x.layers.includes("F.Cu"))!
		const xs = z.pts.map((q) => q[0]), ys = z.pts.map((q) => q[1])
		const out: number[] = []
		const lines = along === "side" ? [Math.min(...xs) + 0.01, Math.max(...xs) - 0.01] : [Math.min(...ys) + 0.01, Math.max(...ys) - 0.01]
		const [lo, hi] = along === "side" ? [Math.min(...ys), Math.max(...ys)] : [Math.min(...xs), Math.max(...xs)]
		for (const c of lines) {
			let run = 0
			for (let t = lo; t <= hi + 1e-9; t += 0.005) {
				if (!(along === "side" ? pointInPoly(c, t, z.pts) : pointInPoly(t, c, z.pts))) run += 0.005
				else if (run) { out.push(+run.toFixed(2)); run = 0 }
			}
			if (run) out.push(+run.toFixed(2))
		}
		return out
	}
	for (const [b, escape] of [["body", 0.55], ["wide", 0.7]] as const) {
		const side = ways(b, "side"), end = ways(b, "end")
		assert.deepEqual(side.map((w) => Math.abs(w - (0.35 + escape / 2)) < 0.02), [true, true, true, true], `${b}: side ways ${side}`)
		assert.deepEqual(end.map((w) => Math.abs(w - (0.05 + escape / 2)) < 0.02), [true, true, true, true], `${b}: top and bottom ways ${end}`)
	}
	assert.match(r.stdout, /areas 2 layers \['B\.Cu', 'F\.Cu'\] fill 0\b/)
	const v = (b: string) => JSON.parse(readFileSync(join(dir, `${b}.json`), "utf8")).violations as { type: string; items: { description: string }[] }[]
	assert.equal(v("before").length, 0, "the board was DRC-clean without the rule")
	const after = v("body")
	assert.deepEqual([...new Set(after.map((x) => x.type))], ["items_not_allowed"])
	assert.deepEqual(after.map((x) => x.items[0].description.replace(/, length.*/, "")).sort(), ["Track [I2C_SDA] on B.Cu", "Track [I2C_SDA] on F.Cu", "Track [I2C_SDA] on F.Cu", "Track [V3V3] on F.Cu", "Track [V3V3] on F.Cu", "Track [V3V3] on F.Cu"])
})
