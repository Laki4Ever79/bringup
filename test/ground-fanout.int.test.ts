import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "../src/run.ts"
import { detectEnvironment, KICAD_IMAGE } from "../src/tools/env.ts"
import { mount } from "../src/tools/mount.ts"
import { run } from "../src/tools/exec.ts"
import { tempDir } from "./helpers.ts"
import { ROUTE, stackShortfall } from "../src/tools/freerouting.ts"

const env = await detectEnvironment(ROOT)
const uid = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
const kicad = (dir: string, script: string) => run("docker", ["run", "--rm", "-u", uid, "-e", "HOME=/tmp", "-v", mount(dir, "/w"), "-w", "/w", KICAD_IMAGE, "sh", "-c", script], { timeoutMs: 280_000 })
const fixture = () => {
	const dir = tempDir()
	cpSync(join(ROOT, "test/data/body-sht40"), dir, { recursive: true })
	for (const f of ["py/freeroute.py", "test/data/four-layer-gnd.py", "test/data/drop-check.py", "test/data/stack-row.py", "test/data/stack-vias.py"]) copyFileSync(join(ROOT, f), join(dir, f.split("/").at(-1)!))
	return dir
}
const rules = [ROUTE.trackMm, ROUTE.clearanceMm, ROUTE.viaMm, ROUTE.drillMm, ROUTE.edgeMm].join(" ")

// Ground's fan-out is ours, before Freerouting (lead-2, 2 Dec 2026): on 4 layers every ground surface pad gets its
// locked via to the In1 plane in the DSN step, the step says how many it reached, and the plane DSN turns In1 off for
// tracks so no signal cuts the plane in pieces (cnc3-real, 2 Dec 2026).
test("4 layers: every ground pad gets its locked via before routing, and the plane DSN keeps tracks off In1", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	const r = await kicad(dir, [
		"python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb",
		"cp four.kicad_pcb tracks.kicad_pcb",
		`BRINGUP_GND_PLANE=1 python3 freeroute.py dsn four.kicad_pcb plane.dsn ${rules}`,
		`python3 freeroute.py dsn tracks.kicad_pcb tracks.dsn ${rules}`,
	].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	const pads = Number(/ground surface pads (\d+)/.exec(r.stdout)?.[1])
	assert.ok(pads > 0, r.stdout)
	const fan = [...r.stdout.matchAll(/ground fan-out: (\d+) of (\d+) surface pads/g)].map((m) => [Number(m[1]), Number(m[2])])
	assert.deepEqual(fan, [[pads, pads], [pads, pads]], r.stdout)
	// The vias are in the board file, locked, one per pad (the session import keeps locked copper).
	const board = readFileSync(join(dir, "four.kicad_pcb"), "utf8")
	const lockedVias = [...board.matchAll(/\(via\b[\s\S]*?\n\t\)/g)].filter((m) => /\(locked yes\)|\(via locked/.test(m[0])).length
	assert.equal(lockedVias, pads)
	// Only the plane pass turns In1 off for tracks.
	assert.match(readFileSync(join(dir, "plane.dsn"), "utf8"), /\(autoroute_settings \(layer_rule In1\.Cu \(active off\)\)\)/)
	assert.doesNotMatch(readFileSync(join(dir, "tracks.dsn"), "utf8"), /layer_rule In1\.Cu/)
})

test("2 layers: no fan-out, no layer rule", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	const r = await kicad(dir, `BRINGUP_GND_PLANE=1 python3 freeroute.py dsn board.kicad_pcb b.dsn ${rules}`)
	assert.equal(r.code, 0, r.stderr)
	assert.doesNotMatch(r.stdout, /ground fan-out/)
	assert.doesNotMatch(readFileSync(join(dir, "b.dsn"), "utf8"), /layer_rule/)
})

test("drop(): zones removed, collected, and the board's lists and a reload still work", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	const r = await kicad(dir, "python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb && python3 drop-check.py four.kicad_pcb dropped.kicad_pcb")
	assert.equal(r.code, 0, r.stderr)
	const m = /dropped (\d+) zones left (\d+) pads (\d+) footprints again (\d+)/.exec(r.stdout)
	assert.ok(m, r.stdout)
	assert.ok(Number(m[1]) >= 1)
	assert.equal(Number(m[2]), 0)
	assert.ok(Number(m[3]) > 0 && Number(m[4]) > 0)
})

// A printer's heater net on 4 layers (lead-2, 3 Dec 2026): the DSN step's keep-outs on its corridor (B.Cu, In2) and drain
// row (F.Cu) are wire keep-outs only, so Freerouting's vias still cross; the ses step turns them into pours over the net's
// region of In2 and places the vias, and the board stays DRC-clean. Here on the test board's 3V3 net (U6 has a row of
// three of its pads, as a MOSFET's drains).
test("the heater stack: wire keep-outs in the DSN, then a B.Cu corridor pour, a drain pour and their vias, DRC-clean", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	copyFileSync(join(ROOT, "test/data/stack-check.py"), join(dir, "stack-check.py"))
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ V3V3: { widthMm: 1.5, vias: 3 } }))
	const r = await kicad(dir, [
		"python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb",
		"python3 stack-check.py four.kicad_pcb V3V3 stack.kicad_pcb",
		"cp board.kicad_pro stack.kicad_pro && cp board.kicad_dru stack.kicad_dru",
		"kicad-cli pcb drc --format json --severity-all -o drc.json stack.kicad_pcb >/dev/null",
	].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	const m = /heater stack V3V3: 1\.50 mm corridor, (\d+) vias along it \(the fewest over 1 pieces of In2\), drain vias (\S+) (\d+), need 3 each/.exec(r.stdout)
	assert.ok(m, r.stdout)
	assert.ok(Number(m[1]) >= 3)
	assert.equal(Number(m[3]), 3)
	assert.equal(stackShortfall(r.stdout), null)
	assert.match(r.stdout, /pours 2 layers \['B\.Cu', 'F\.Cu'\]/)
	assert.equal((JSON.parse(readFileSync(join(dir, "drc.json"), "utf8")).violations as unknown[]).length, 0)
})

// Printer mock 3 (4 Dec 2026): the heater MOSFETs' pad rows sit under the stack's F.Cu keep-out, joined by its pour after
// routing; left on their net in the DSN, Freerouting could never reach them (15 connections open on every pass) and every
// build ran to its 900 s cap. In the DSN copy they are netless; the board file keeps their net for the pour.
test("4 layers: a heater MOSFET's pad row is off its net in the DSN, the plug on the net still routed, the board keeps both", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ BED_N: { widthMm: 1.75, vias: 4, refs: ["Q99", "J99"] } }))
	const r = await kicad(dir, ["python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb", "python3 stack-row.py four.kicad_pcb stack.kicad_pcb", `python3 freeroute.py dsn stack.kicad_pcb s.dsn ${rules}`].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	const pins = /\(net "?BED_N"?\s+\(pins ([^)]*)\)/.exec(readFileSync(join(dir, "s.dsn"), "utf8"))?.[1].trim().split(/\s+/).sort()
	assert.deepEqual(pins, ["J99-1", "J99-2"])
	assert.equal((readFileSync(join(dir, "stack.kicad_pcb"), "utf8").match(/\(net \d+ "BED_N"\)|\(net "BED_N"\)/g) ?? []).length >= 6, true)
})

// Printer mock 5 (4 Dec 2026): the bed's plug and MOSFET side by side left BED_N's corridor too short for its vias on its
// centre line (5 and 4 of 7); the rest of its pour takes them on a grid.
test("a heater corridor too short for its vias on its centre line gets them across its pour", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ BED_N: { widthMm: 1.75, vias: 7, refs: ["Q99", "J99"] } }))
	const r = await kicad(dir, ["python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb", "python3 stack-row.py four.kicad_pcb stack.kicad_pcb", "python3 stack-vias.py stack.kicad_pcb"].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	const got = JSON.parse(/RESULT (.*)/.exec(r.stdout)![1]) as Record<string, [number, number]>
	assert.deepEqual(got.BED_N, [7, 7], r.stdout)
	// Q99's row, not a series switch here: filled to the net's need, its count printed alone.
	assert.match(r.stdout, /drain vias Q99 \d+, need 7 each/)
})

test("a series switch's row is filled to its own need and printed against it", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ BED_N: { widthMm: 1.75, vias: 7, refs: ["Q99", "J99"], rowVias: { Q99: 2 } } }))
	const r = await kicad(dir, ["python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb", "python3 stack-row.py four.kicad_pcb stack.kicad_pcb", "python3 stack-vias.py stack.kicad_pcb"].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	assert.match(r.stdout, /drain vias Q99 2\/2, need 7 each/)
})

// Printer mock 7 (5 Dec 2026): the heater switch Q7's 3-pad VMOT row fitted 6 of its 9 vias in its area; short, the area
// is extended once more, the same depth further out (this row: 7 in the first area, 12 with the second).
test("a row short of its vias in its area gets a second area beyond it", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = fixture()
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ BED_N: { widthMm: 1.75, vias: 7, refs: ["Q99", "J99"], rowVias: { Q99: 12 } } }))
	const r = await kicad(dir, ["python3 four-layer-gnd.py board.kicad_pcb four.kicad_pcb", "python3 stack-row.py four.kicad_pcb stack.kicad_pcb", "python3 stack-vias.py stack.kicad_pcb"].join(" && "))
	assert.equal(r.code, 0, r.stderr)
	assert.match(r.stdout, /drain vias Q99 12\/12, need 7 each/)
})
