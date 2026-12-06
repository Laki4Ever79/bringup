// The servos' Pololu D36V50F5 module sits off the board (footprint audit, 1 Dec 2026: it had been drawn as a 4-pin
// header, where the real module is 25.4 mm square on 2x6 holes). The board carries its wiring: two KF301 screw terminals
// (the module's input, and its 5 V back) and a 1x2 header for EN, as one part with the module's role, so the power
// checks still see the servo supply.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { boardParts, circuitFromContract, D36V50_OFFBOARD_FOOTPRINT, generatedNets, layoutBoard, MOTOR_VM_NET, ownFootprint, SERVO_5V_NET, THROUGH_HOLE_FOOTPRINT } from "../src/codegen/circuit.ts"
import type { ContractSnapshot, Part } from "../src/contract/types.ts"

const root = join(import.meta.dirname, "..")
const catalog = JSON.parse(readFileSync(join(root, "catalog/parts.json"), "utf8")) as (Part & { lcsc: string | null; notes: string; body: number[] })[]
const entry = catalog.find((p) => p.mpn === "POLOLU-4091 D36V50F5")!

test("the catalog's module: wired off the board through two screw terminals and an EN header", () => {
	assert.equal(entry.footprint, D36V50_OFFBOARD_FOOTPRINT)
	assert.deepEqual(entry.pins, ["VIN", "GND", "VOUT", "GND_2", "EN", "GND_3"])
	assert.deepEqual(entry.body, [21, 12.1, 10])
	assert.match(entry.notes, /OFF the board/)
	assert.ok(THROUGH_HOLE_FOOTPRINT.test(D36V50_OFFBOARD_FOOTPRINT), "nothing goes on the underside below its holes")
	// The KF301's rating (17 A, its catalog entry) covers the module's 5.5 A out and its input at 80 % from 5.5 V.
	// Its ratedA once the connector-current check adds it (lead-3's 4a), its notes until then.
	const kf = catalog.find((p) => p.mpn === "KF301-5.0-2P")! as (typeof catalog)[number] & { ratedA?: number }
	const rated = kf.ratedA ?? Number(/(\d+) A \//.exec(kf.notes)?.[1])
	assert.equal(rated, 17)
	assert.ok((5 * 5.5) / (0.8 * 5.5) < rated)
})

test("its land pattern: two 5.0 mm terminals in a row, the 2.54 mm EN header below", () => {
	const fp = ownFootprint(D36V50_OFFBOARD_FOOTPRINT)!
	assert.equal(fp.match(/<platedhole /g)!.length, 6)
	for (const x of ["-8", "-3", "3", "8"]) assert.match(fp, new RegExp(`pcbX="${x}mm" pcbY="2.25mm" holeDiameter="1.2mm" outerDiameter="2.6mm"`))
	for (const x of ["-1.27", "1.27"]) assert.match(fp, new RegExp(`pcbX="${x}mm" pcbY="-4.75mm" holeDiameter="1mm" outerDiameter="1.7mm"`))
})

test("on the Eurobot board (mock rev 8 at 70x45, U9 as the catalog now has it): wired, laid out and written", () => {
	const s = JSON.parse(readFileSync(join(root, "test/fixtures/mock-eurobot-rev8.json"), "utf8")) as ContractSnapshot
	const { notes: _n, ...part } = entry
	s.values.parts = s.values.parts!.map((p) => (p.ref === "U9" ? ({ ...part, ref: "U9" } as Part) : p))
	// The run's 60x40 left U9 out with the old 4-pin header too; at 70x45 both place every part.
	s.values.outline = { ...s.values.outline!, widthMm: 70, heightMm: 45 }
	const nets = generatedNets(s)
	assert.ok(nets.get(SERVO_5V_NET)!.includes("U9.VOUT"))
	assert.ok(nets.get("VBAT")!.includes("U9.VIN"))
	for (const pin of ["GND", "GND_2", "GND_3"]) assert.ok(nets.get("GND")!.includes(`U9.${pin}`), pin)
	assert.ok(nets.get(MOTOR_VM_NET)!.includes("U9.EN"), "EN on the emergency stop's switched rail")
	const l = layoutBoard(s)
	assert.equal(l.parts.length, boardParts(s).length, "every part placed")
	const u9 = l.parts.find((b) => b.ref === "U9")!
	assert.deepEqual([u9.w, u9.h].sort((a, b) => a - b), [12.1, 21])
	assert.match(circuitFromContract(s), /name="U9"[^\n]*<platedhole portHints=\{\["pin6"\]\}/)
})
