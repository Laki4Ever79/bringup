// S16 at the source: the files a run writes name its own files run-relative and never the machine's home folder,
// user or host (report.md, interface.json/.md, fab/README.txt, ros/ros.json, the CNC simulation's Renode files).
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { writeInterface, writeReport } from "../src/report.ts"
import { BringupState } from "../src/runtime.ts"
import type { Env } from "../src/tools/env.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
import { kicadProjectLine } from "../src/tools/fab.ts"
import { rosSummary } from "../src/ros/after-run.ts"
import { ADC_PY, cncSimRepl, cncSimScript, cncSimPlan } from "../src/tools/cnc-sim.ts"
import { fixtureContract } from "./fixture.ts"
import { tempDir } from "./helpers.ts"

let home = ""
const saved: Record<string, string | undefined> = {}
before(() => {
	home = join(tempDir(), "home", "fakeuser")
	mkdirSync(join(home, ".config"), { recursive: true })
	for (const k of ["HOME", "USER", "HOSTNAME", "XDG_CONFIG_HOME"]) saved[k] = process.env[k]
	Object.assign(process.env, { HOME: home, USER: "fakeuser", HOSTNAME: "fakehost-7410", XDG_CONFIG_HOME: join(home, ".config") })
})
after(() => {
	for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v))
})

const noMachine = (text: string, outDir: string) => {
	for (const leak of [home, outDir, "fakeuser", "fakehost", "/home/"]) assert.ok(!text.includes(leak), `${leak} in:\n${text}`)
}

test("report.md: the trajectory and the artifacts are run-relative, the tools' paths under ~", () => {
	const s = new BringupState(tempDir())
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(ROVER_BOARD)))) (s.contract as any).values[k] = v
	s.artifacts.drive = { revision: 5, dir: join(s.outDir, "drive", "rev-5"), result: "pass", reason: "every segment passed", segments: [], peakA: 0.41, topSpeedMps: 0.3, closestWallMm: 160 }
	const env: Env = { root: join(home, "bringup"), tsci: join(home, "bringup/tools/node/node_modules/.bin/tsci"), kicad: "docker", python: join(home, "bringup/.venv/bin/python"), pio: join(home, "bringup/.venv/bin/pio") }
	const r = readFileSync(writeReport(s.outDir, s, env, true, { noHardware: true }), "utf8")
	assert.match(r, /trajectory in drive\/rev-5\/trajectory\.json/)
	assert.match(r, /tscircuit: ~\/bringup\/tools\/node/)
	noMachine(r, s.outDir)
})

test("interface.json and interface.md: the board's STEP model is named run-relative", () => {
	const out = tempDir()
	const s = fixtureContract()
	writeInterface(out, s, join(out, "board", "rev-3", "board.step"))
	const json = readFileSync(join(out, "interface.json"), "utf8"), md = readFileSync(join(out, "interface.md"), "utf8")
	assert.equal(JSON.parse(json).boardStep, "board/rev-3/board.step")
	assert.match(md, /board\/rev-3\/board\.step/)
	noMachine(json + md, out)
})

test("fab/README.txt: the KiCad project is named inside its board revision, never by its absolute path", () => {
	const dir = join(home, "runs", "r1", "board", "rev-4")
	const line = kicadProjectLine({ dir, pcbPath: join(dir, "board", "kicad", "board.kicad_pcb"), revision: 4 })
	assert.equal(line, "KiCad project: board/kicad/board.kicad_pcb in board revision 4's folder (board/rev-4)")
	noMachine(line, dir)
})

test("ros/ros.json: each result's bag is run-relative", () => {
	const out = join(home, "runs", "r1")
	const summary = rosSummary(out, 2, [{ backend: "mock", pass: true, checks: [], bag: join(out, "ros", "accept", "bag-mock"), log: "x" }])
	assert.equal(summary.results[0].bag, "ros/accept/bag-mock")
	noMachine(JSON.stringify(summary), out)
})

test("the CNC simulation's Renode files: the ADC model inline, every file named relative to the scenario's folder", () => {
	const repl = cncSimRepl()
	assert.ok(repl.includes(ADC_PY.trim().split("\n")[0]), "the ADC model is inline")
	assert.doesNotMatch(repl, /filename:/)
	assert.match(repl, /script: '''/)
	const plan = cncSimPlan(fixtureCnc(), [400, 400, 400], null)
	const script = cncSimScript({ repl: "cnc.repl", elf: "firmware.elf", uart: "uart.txt", settings: ["$22=1"], plan })
	assert.match(script, /LoadPlatformDescription @cnc\.repl/)
	assert.match(script, /LoadELF @firmware\.elf/)
	assert.match(script, /CreateFileBackend @uart\.txt/)
})

// cncSimPlan reads the pins only; any contract with none gives an empty plan, which is all the script needs here.
function fixtureCnc() {
	return fixtureContract()
}
