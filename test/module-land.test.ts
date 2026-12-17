// The ESP32 modules' land patterns and ground (BRI-173, the rover's pre-order audit, 8 Dec 2026). The C3-MINI-1's pads
// were offsets read off the datasheet figure, 0.3 mm out; only pad 1 was on GND, the other GND pads and the thermal pad
// on no net; a 2-layer board routed by tscircuit had no ground pour; and the TC2030's BOOT pin reached GPIO9 only on a
// deep-sleeping design. The pads are now Espressif's own footprints (kicad-libraries, read 8 Dec 2026).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { boardPours, bringupPads, circuitFromContract, debugPinout, downloadStrap, layoutBoard, MODULES, supportParts } from "../src/codegen/circuit.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as ContractSnapshot
const at = (m: string, pin: number) => MODULES[m].pads().filter((p) => p.pin === pin)

test("the C3-MINI-1's pads are Espressif's footprint: columns at ±5.9, rows at -7.6 and 2.2, corners at ±5.95", () => {
	assert.deepEqual(at("esp32_c3_mini_1", 1), [{ pin: 1, x: -5.9, y: 1.3, w: 0.8, h: 0.4 }])
	assert.deepEqual(at("esp32_c3_mini_1", 24), [{ pin: 24, x: 4.8, y: -7.6, w: 0.4, h: 0.8 }])
	assert.deepEqual(at("esp32_c3_mini_1", 35), [{ pin: 35, x: 5.9, y: 1.3, w: 0.8, h: 0.4 }])
	assert.deepEqual(at("esp32_c3_mini_1", 48), [{ pin: 48, x: -4.8, y: 2.2, w: 0.4, h: 0.8 }])
	assert.deepEqual(at("esp32_c3_mini_1", 51), [{ pin: 51, x: 5.95, y: -7.65, w: 0.7, h: 0.7 }])
	assert.equal(MODULES.esp32_c3_mini_1.padAreaTop, 2.9, "Espressif's antenna keep-out starts 2.9 mm above the centre")
})

test("a thermal pad is one copper square without paste, and the maker's nine paste windows on it", () => {
	const c3 = at("esp32_c3_mini_1", 49)
	assert.deepEqual(c3[0], { pin: 49, x: 0, y: -2.7, w: 5.4, h: 5.4, paste: false })
	assert.equal(c3.length, 10)
	assert.deepEqual(c3.slice(1).map((p) => [p.x, p.y]).sort(), [-1.975, 0, 1.975].flatMap((x) => [-4.675, -2.7, -0.725].map((y) => [x, y])).sort())
	assert.ok(c3.slice(1).every((p) => p.w === 1.45 && p.h === 1.45 && p.paste === undefined))
	const s3 = at("esp32_s3_mini_1", 61)
	assert.deepEqual(s3[0], { pin: 61, x: 0, y: -2.55, w: 4.5, h: 4.5, paste: false })
	assert.ok(s3.slice(1).every((p) => p.w === 1.2), "the S3's 1.2 mm squares")
})

test("the S3-MINI-1's pad field sits 7.7 mm above the body's bottom edge (the figure and Espressif's footprint)", () => {
	assert.deepEqual(at("esp32_s3_mini_1", 1), [{ pin: 1, x: -7, y: 3.4, w: 0.8, h: 0.4 }])
	assert.deepEqual(at("esp32_s3_mini_1", 63), [{ pin: 63, x: -7, y: -9.55, w: 0.8, h: 0.8 }])
	assert.equal(MODULES.esp32_s3_mini_1.padAreaTop, 5.15, "the antenna keep-out from 7.7 mm above the field's centre")
})

test("every GND pad of Table 3-1 joins the module's GND pad; the board pours ground on both sides of 2 layers", () => {
	const s = fixture("cc-rover9-58x22-rev23.json")
	const code = circuitFromContract(s)
	const join = code.match(/internallyConnectedPins=\{(\[\[[^\]]*\]\])\}/)
	assert.ok(join, "the module's ground pads are joined")
	const pins = (JSON.parse(join[1]) as string[][])[0]
	assert.deepEqual(pins, ["pin1", "pin2", "pin11", "pin14", ...Array.from({ length: 18 }, (_, i) => `pin${36 + i}`)])
	assert.match(code, /<smtpad portHints=\{\["pin49"\]\} pcbX="0mm" pcbY="-2.7mm" width="5.4mm" height="5.4mm" shape="rect" noSolderPaste \/>/)
	const pours = boardPours(s)
	assert.ok(pours.some((p) => p.net === "GND" && p.layer === "top") && pours.some((p) => p.net === "GND" && p.layer === "bottom"), JSON.stringify(pours))
	assert.match(code, /<copperpour connectsTo="net.GND" layer="top"/)
	assert.match(code, /<copperpour connectsTo="net.GND" layer="bottom"/)
})

test("a 4-layer board with the module pours ground on top too: tscircuit routes none of the joined GND pads", () => {
	// The 4-layer rover without Freerouting, 8 Dec 2026: 21 of the C3's GND pads unconnected, every layout "21 faults".
	const s = fixture("cc-rover9-58x22-rev23.json")
	s.values.outline = { ...s.values.outline!, layers: 4 }
	assert.ok(boardPours(s).some((p) => p.net === "GND" && p.layer === "top"), JSON.stringify(boardPours(s)))
	assert.match(circuitFromContract(s), /<copperpour connectsTo="net.GND" layer="top"/)
	const bare = structuredClone(s)
	bare.values.parts = bare.values.parts!.filter((p) => p.role !== "mcu")
	assert.ok(!boardPours(bare).some((p) => p.layer === "top"), "a 4-layer board without a module keeps its outer layers as before")
})

test("an always-on ESP32-C3 board's TC2030 BOOT pin reaches GPIO9, and GPIO8 is pulled up for download boot", () => {
	const s = fixture("cc-rover9-58x22-rev23.json")
	assert.ok(!s.values.requirements?.dutyCycle, "the rover doesn't deep-sleep")
	const boot = debugPinout(s)!.pins.find((p) => p.pin === 6)!
	assert.deepEqual(boot.end, { ref: "U1", pin: "GPIO9" })
	assert.equal(downloadStrap(s)?.pin, "GPIO8")
	assert.ok(supportParts(s).some((sp) => /GPIO8 pull-up/.test(sp.job)), "GPIO8 high at reset (Table 4-3: Joint Download Boot)")
	const taken = structuredClone(s)
	taken.values.pins = [...(taken.values.pins ?? []), { signal: "BUZZER", gpio: 9, partRef: "U1", partPin: "GPIO9" }]
	assert.equal(debugPinout(taken)!.pins.find((p) => p.pin === 6)!.end, null, "a pin another job holds stays off the cable")
})

test("the debug footprint and the bottom pads stay out of the module antenna's keep-out band", () => {
	// The arm, 8 Dec 2026: JD1 sat at (32, -10), inside the band beside the S3's antenna where the ground plane is
	// notched; its GND pad found no plane to stitch to and the board ended with 1 unconnected.
	const s = fixture("arm-mock-rev14.json")
	const l = layoutBoard(s)
	const z = l.antennaZone!
	assert.ok(z && l.debug, "the arm has an antenna band and a debug footprint")
	const clear = (b: { x: number; y: number; w: number; h: number }) => Math.abs(b.x - z.x) >= (b.w + z.w) / 2 || Math.abs(b.y - z.y) >= (b.h + z.h) / 2
	assert.ok(clear(l.debug), JSON.stringify(l.debug))
	for (const p of bringupPads(s).placed) assert.ok(clear({ x: p.x, y: p.y, w: 1, h: 1 }), JSON.stringify(p))
})
