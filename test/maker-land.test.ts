import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { footprintBox, footprintFor, knowsFootprintSize, MAKER_LAND, makerLand } from "../src/codegen/circuit.ts"

// The C-class check (1 Dec 2026, ops/footprint-audit-2026-12-01/C-CLASS.md): tscircuit's generic strings drawn with
// each maker's own land pattern.

test("a recorded design's generic SMA and SMB parts are drawn with the makers' pads, and keep their boxes", () => {
	for (const [generic, box] of [["sma", [7, 3.5]], ["smb", [7.3, 4.5]]] as const) {
		const part = { ref: "D9", role: "diode", mpn: "NOT-IN-CATALOG", footprint: generic } as never
		assert.equal(footprintFor(part), MAKER_LAND[generic])
		assert.ok(knowsFootprintSize(generic), generic)
		assert.deepEqual(footprintBox(generic), box)
	}
	assert.equal(makerLand("0805"), "0805", "a string with no maker land is unchanged")
	// SOD-123 has JSCJ's land again (2 Dec 2026): ground's fan-out before Freerouting routes cnc3-real with it (docs/backlog.md).
	assert.equal(makerLand("sod123"), "sod123_p3.24mm_pl0.8mm_pw1mm")
	assert.deepEqual(footprintBox("sod123"), [4.4, 1.6])
})

test("catalog parts get their maker's land by part number, the two LQFP32 STM32s each their own datasheet's", () => {
	const fp = (mpn: string, role = "mcu") => footprintFor({ ref: "U1", role, mpn, footprint: "lqfp32_w7.05mm_h7.05mm_p0.8mm_pl1.475mm_pw0.55mm" } as never)
	assert.equal(fp("STM32G031K8T6"), "lqfp32_w7.6mm_h7.6mm_p0.8mm_pl1.2mm_pw0.45mm")
	assert.equal(fp("STM32L031K6T6"), "lqfp32_w7.5mm_h7.5mm_p0.8mm_pl1.2mm_pw0.5mm")
	assert.equal(fp("STM32F103C8T6"), "lqfp48_w7.5mm_h7.5mm_p0.5mm_pl1.2mm_pw0.3mm")
	assert.equal(fp("DRV8833PWPR", "motor-driver"), "tssop16_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm_thermalpad2.46mmx2.31mm")
	assert.equal(fp("PCA9685PW,118", "pwm-driver"), "tssop28_w4.5mm_p0.65mm_pl1.35mm_pw0.4mm")
})

// What tscircuit draws for each maker string: the pads and centres the makers give (the check's table).
const footprinter = join(import.meta.dirname, "..", "tools", "node", "node_modules", "@tscircuit", "footprinter", "dist", "index.js")
test("tscircuit draws each maker string with the maker's pads and row spacing", { skip: !existsSync(footprinter) && "tools/node footprinter missing" }, async () => {
	const { fp } = await import(footprinter)
	const r = (n: number) => Math.round(n * 1000) / 1000
	const land = (s: string) => {
		const pads = (fp.string(s).circuitJson() as { type: string; x: number; width: number; height: number }[]).filter((e) => e.type === "pcb_smtpad")
		const left = pads.reduce((a, b) => (b.x < a.x ? b : a))
		return { n: pads.length, size: [r(left.width), r(left.height)], c: r(-2 * left.x) }
	}
	const want: Record<string, { size: number[]; c: number }> = {
		"sma_p3.93mm_pl1.52mm_pw1.68mm": { size: [1.52, 1.68], c: 3.93 },
		"smb_p4.6mm_pl2.4mm_pw2.8mm": { size: [2.4, 2.8], c: 4.6 },
		"sod123_p3.24mm_pl0.8mm_pw1mm": { size: [0.8, 1], c: 3.24 },
		"tssop28_w4.5mm_p0.65mm_pl1.35mm_pw0.4mm": { size: [1.35, 0.4], c: 5.85 },
		"lqfp48_w7.5mm_h7.5mm_p0.5mm_pl1.2mm_pw0.3mm": { size: [1.2, 0.3], c: 8.5 },
		"lqfp64_w10.5mm_h10.5mm_p0.5mm_pl1.2mm_pw0.3mm": { size: [1.2, 0.3], c: 11.5 },
		"lqfp32_w7.6mm_h7.6mm_p0.8mm_pl1.2mm_pw0.45mm": { size: [1.2, 0.45], c: 8.6 },
		"lqfp32_w7.5mm_h7.5mm_p0.8mm_pl1.2mm_pw0.5mm": { size: [1.2, 0.5], c: 8.5 },
	}
	for (const [s, w] of Object.entries(want)) {
		const got = land(s)
		assert.deepEqual([got.size, got.c], [w.size, w.c], s)
	}
	const drv = (fp.string("tssop16_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm_thermalpad2.46mmx2.31mm").circuitJson() as { type: string; width: number; height: number }[]).filter((e) => e.type === "pcb_smtpad").find((p) => p.width > 2)
	assert.deepEqual([drv?.width, drv?.height], [2.46, 2.31], "the PowerPAD 2.46 mm across the rows")
})
