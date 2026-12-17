// The ESP32-C3's GPIO2 is pulled up (BRI-173 audit, 8 Dec 2026): it selects no boot mode, but Espressif's module datasheet
// (v2.2, Table 4-3 note 2) recommends pulling it up "due to glitches", and it floats by default (Table 4-1).
import assert from "node:assert/strict"
import test from "node:test"
import { supportParts } from "../src/codegen/circuit.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"

const rover = () => ({ revision: 3, versions: {} as never, values: structuredClone(ROVER_BOARD) }) as never

test("an ESP32-C3 board pulls GPIO2 up to 3V3 with 10k, on the pin when the design leaves it free", () => {
	const r = supportParts(rover()).filter((p) => /GPIO2 pull-up/.test(p.job))
	assert.equal(r.length, 1)
	assert.deepEqual([r[0].a, r[0].b, r[0].spec.value], [{ ref: "U1", pin: "GPIO2" }, { net: "V3V3" }, "10k"])
})

test("not when GPIO2 drives an LED (the pull-up would light it in deep sleep)", () => {
	const s = rover() as { values: typeof ROVER_BOARD }
	const led = s.values.parts.find((p) => p.role === "led")
	if (!led) return
	s.values.pins = [...s.values.pins.filter((p) => p.gpio !== 2), { signal: "LED", gpio: 2, partRef: led.ref, partPin: led.pins[0] }] as never
	assert.equal(supportParts(s as never).filter((p) => /GPIO2 pull-up/.test(p.job)).length, 0)
})
