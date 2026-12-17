// The motor bench firmware checks both motors' directions before anything else (BRI-173, lead-5, 8 Dec 2026: on the
// bench the motors' first turn was the first drive). The compile itself is mech-firmware.test.ts's slow test.
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

const src = readFileSync("templates/fw-rover/src/bench_motor.cpp", "utf8")

test("bench_motor runs the direction check (both sides, forward then back) before the duty steps, at start and on rerun", () => {
	assert.match(src, /for \(int side = 0; side < 2; side\+\+\)/)
	assert.match(src, /hw_motor\(side, 0\.5f \* dir\)/)
	assert.match(src, /"D %s %s\\n", names\[side\], dir > 0 \? "fwd" : "rev"/)
	const calls = [...src.matchAll(/run_directions\(\);\s*\n\s*run_steps\(\);/g)]
	assert.equal(calls.length, 2, "in setup and on a rerun")
})
