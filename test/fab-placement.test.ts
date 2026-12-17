// The fab README lists each part whose orientation matters, with its CPL rotation and the mark to match in JLC's
// placement preview (BRI-173, 8 Dec 2026): resistors, unpolarised capacitors and test pads are left out.
import assert from "node:assert/strict"
import test from "node:test"
import { placementChecks } from "../src/tools/fab.ts"

const cpl = `Designator,Mid X,Mid Y,Layer,Rotation
U1,100mm,-95mm,Top,90
J1,80mm,-90mm,Top,180
J2,120mm,-90mm,Top,0
D1,95mm,-100mm,Top,270
U4,105mm,-98mm,Top,0
R1,90mm,-99mm,Top,0
C1,84mm,-93mm,Top,0
TP1,115.24mm,-94.92mm,Bottom,0
`
const parts = [
	{ ref: "U1", mpn: "ESP32-C3-MINI-1", footprint: "esp32_c3_mini_1" },
	{ ref: "J1", mpn: "TYPE-C-31-M-12", footprint: "usbcmidmount" },
	{ ref: "J2", mpn: "S2B-PH-K-S(LF)(SN)", footprint: "jst2_ph" },
	{ ref: "D1", mpn: "KT-0603R", footprint: "0603" },
	{ ref: "U4", mpn: "TP4054-42-SOT25R", footprint: "sot23_5_dbv" },
	{ ref: "R1", mpn: "0402WGF1002TCE", footprint: "0402" },
	{ ref: "C1", mpn: "CL10A106KP8NNNC", footprint: "0603" },
	{ ref: "TP1", mpn: "", footprint: "testpad" },
]

test("the oriented parts, each with its rotation and the mark to check; resistors, ceramic capacitors and pads left out", () => {
	const c = placementChecks(cpl, parts)
	assert.deepEqual(c.map((l) => l.split(" ")[0]), ["U1", "J1", "J2", "D1", "U4"])
	assert.match(c[0], /^U1 ESP32-C3-MINI-1 \(rotation 90°, top\): the antenna end/)
	assert.match(c[1], /plug opening faces the board edge/)
	assert.match(c[2], /housing's opening faces/)
	assert.match(c[3], /rotation 270°.*cathode/)
	assert.match(c[4], /pin 1 .* silkscreen's pin-1 dot/)
})

test("a part missing from the CPL (not placed by JLC) gets no line; an empty CPL gives none", () => {
	assert.deepEqual(placementChecks("Designator,Mid X,Mid Y,Layer,Rotation\n", parts), [])
})
