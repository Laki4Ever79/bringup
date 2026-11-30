// The MuJoCo model is built from a design's spec.json (py/mech/model.py), and Studio's server simulation runs anyone's
// public design: the MJCF must carry escaped values only. A hostile spec (an XML-breaking value, an <include> of a local
// file, a ../ mesh path) is refused; a real rover's spec still builds. Runs the model builder with the repo's .venv.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { chassisSpec } from "../src/tools/chassis.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const ROOT = resolve(import.meta.dirname, "..")
const python = join(ROOT, ".venv/bin/python")
const skip = existsSync(python) ? false : "needs .venv with mujoco"

// Builds the model (and, with `course`, live.py's course from a scenario) from JSON on stdin: "ok", "refused: <why>"
// (model.py's own check, UnsafeSpec), or "error: …" (anything else, MuJoCo's parser included: not a refusal).
const SCRIPT = `
import json, sys
from mech.model import build_model, UnsafeSpec
from mech.live import course_xml
job = json.load(sys.stdin)
try:
    xml = ""
    if job.get("scenario"):
        sc = job["scenario"]
        xml, _ = course_xml(sc["room"], sc.get("obstacles", []), sc.get("stepMm", 0))
    build_model(job["spec"], job.get("course", xml))
    print("ok")
except UnsafeSpec as e:
    print("refused: " + str(e))
except Exception as e:
    print("error: " + type(e).__name__ + ": " + str(e))
`
function build(job: Record<string, unknown>): string {
	const r = spawnSync(python, ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, "py"))})\n${SCRIPT}`], { input: JSON.stringify(job), encoding: "utf8", timeout: 60_000 })
	return (r.stdout.trim() || r.stderr.trim().split("\n").pop()) ?? ""
}
const spec = () => JSON.parse(JSON.stringify(chassisSpec({ revision: 1, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as ContractSnapshot)!))

test("a real rover's spec builds; hostile values and file references are refused", { skip, timeout: 120_000 }, () => {
	assert.equal(build({ spec: spec() }), "ok")
	// An XML-breaking value where a number belongs: an <include> of a local file smuggled through casterMu.
	const inc = spec()
	inc.estimates.casterMu = '0.02 0.001 0.0001"/></body><include file="/etc/passwd"/><body name="x"><geom size="1'
	assert.match(build({ spec: inc }), /^refused: .*casterMu/)
	for (const [path, v] of [["estimates.floorMu", "1e999"], ["massG", "NaN"], ["drive.trackMm", null], ["estimates.floorMu", Infinity], ["drive.wheelDiameterMm", true]] as const) {
		const s = spec()
		const keys = path.split(".")
		let o = s
		for (const k of keys.slice(0, -1)) o = o[k]
		o[keys[keys.length - 1]] = v
		assert.match(build({ spec: s }), /^refused: /, `${path} = ${String(v)}`)
	}
	// Course XML naming a file: an include, a ../ mesh, a meshdir.
	for (const course of ['<include file="/etc/passwd"/>', '<geom type="mesh" mesh="m"/><asset><mesh name="m" file="../../secret.stl"/></asset>', '<compiler meshdir="/"/>', '<geom name="a&quot; b" type="box" size="1 1 1"/>'])
		assert.match(build({ spec: spec(), course }), /^refused: /, course)
	// A scenario's obstacle (a reader drives the server's simulation): numbers only.
	const room = { x0: -1, x1: 1.5, y0: -1, y1: 1 }
	assert.equal(build({ spec: spec(), scenario: { room, obstacles: [{ x: 0.5, y: 0, hx: 0.05, hy: 0.05 }] } }), "ok")
	assert.match(build({ spec: spec(), scenario: { room, obstacles: [{ x: '0" /><include file="/etc/passwd"/><geom pos="0', y: 0, hx: 0.05, hy: 0.05 }] } }), /^refused: /)
	assert.match(build({ spec: spec(), scenario: { room: { ...room, x1: "1.5" }, obstacles: [] } }), /^refused: /)
})
