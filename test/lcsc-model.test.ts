// lead-2, 10 Dec 2026: C5249699 was on record as the 0997020.WXN fuse and its LCSC page names model 3568, the holder. A
// board line is priced only when LCSC's model is our part: the same name, or a passive's value code.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { modelMatches } from "../src/tools/lcsc-model.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

test("LCSC's model names our part: the same MPN, a variant of it, or a passive's value code", () => {
	// From the 10 Dec reads of the mill's and printer's parts, and the catalog.
	const same: [string, string][] = [
		["LMR16010PDDAR", "LMR16010PDDAR"], ["SS56", "SS56(SMB)"], ["ESP32-C3-MINI-1-N4", "ESP32-C3-MINI-1-N4"], ["B2B-XH-A(LF)(SN)", "B2B-XH-A(LF)(SN)"], ["B2B-XH-A", "B2B-XH-A(LF)(SN)"], ["TPS62162", "TPS62162-TR"],
		["4.7uF", "CL05A475MP5NRNC"], ["10uF", "CL31A106KBHNNNE"], ["22nF", "0402B223K500NT"], ["1nF", "CL10B102KB8NNNC"], ["47nF", "CL10B473KB8NNNC"],
		["22uF", "CL21A226MAQNNNE"], ["100uF", "EEEFK1V101P"], ["15uH", "MDA7030-150M"],
		["0.15", "1206W4F150LT5E"], ["120", "0402WGF1200TCE"], ["0.01", "VMS-R010-1.0-U"], ["1k", "1206W4F1001T5E"], ["1.2k", "1206W4F1201T5E"],
		["47k", "0402WGF4702TCE"], ["15k", "0402WGF1502TCE"], ["12k", "0402WGF1202TCE"], ["2.2k", "0402WGF2201TCE"], ["51k", "0402WGF5102TCE"], ["100k", "0402WGF1003TCE"],
	]
	for (const [ours, model] of same) assert.ok(modelMatches(ours, model), `${ours} is ${model}`)
	// lead-4, 10 Dec: F2's soldered part is named with its maker; the fuse it holds is not the holder.
	assert.ok(modelMatches("Keystone 3568", "3568"))
	assert.equal(modelMatches("Keystone 3568", "0997020.WXN"), false)
	// Another part at our number: never ours.
	// lead-2, 10 Dec 2026: a variant suffix is another part, only a package or packaging suffix may differ.
	assert.equal(modelMatches("ESP32-C3-MINI-1-N4", "ESP32-C3-MINI-1-N4X"), false, "NRND -N4 is not the recommended -N4X (BRI-178)")
	assert.equal(modelMatches("ESP32-C3-MINI-1-N4", "ESP32-C3-MINI-1-H4"), false)
	assert.equal(modelMatches("AHT20", "AHT20-F"), false)
	assert.equal(modelMatches("ESP32-C3-MINI-1", "ESP32-C3-MINI-1-N4"), false, "we name the full part")
	assert.equal(modelMatches("0997020.WXN", "3568"), false, "the fuse is not its holder")
	assert.equal(modelMatches("JST-PH-2", "B2B-XH-A(LF)(SN)"), false, "a JST PH plug is not an XH one (real-5's design, 31 Oct)")
	assert.equal(modelMatches("47k", "0402WGF4701TCE"), false, "4.7 kΩ is not 47 kΩ")
	assert.equal(modelMatches("100nF", "CL10A475KO8NNNC"), false, "4.7 µF is not 100 nF")
	// A listing with no model on record: nothing to compare.
	assert.ok(modelMatches("anything", undefined))
})

test("a board line whose LCSC listing names another model is held unpriced with the reason; the matching one is priced", async () => {
	const { supportLines } = await import("../src/tools/board-cost.ts")
	const d = mkdtempSync(join(tmpdir(), "lcsc-model-"))
	try {
		const fab = join(d, "bom.csv")
		// C25741 is LCSC's 0402WGF1003TCE (100 kΩ): once as our 100k, once named as a fuse.
		writeFileSync(fab, `Comment,Designator,Footprint,LCSC\n100k,"R1,R2",0402,C25741\n0997020.WXN,"F1",x,C8598\n`)
		const s = { revision: 1, versions: {}, values: { parts: [] } } as unknown as ContractSnapshot
		const lines = supportLines(s, fab)!
		const ok = lines.find((l) => l.mpn.includes("C25741"))!
		assert.ok(ok.lineUsd! > 0, "100k at the 100 kΩ listing is priced")
		const held = lines.find((l) => l.mpn.includes("C8598"))!
		assert.equal(held.lineUsd, null)
		assert.equal(held.unitUsd, null)
		assert.equal(held.why, "LCSC's page for C8598 names model B5819W SL, not 0997020.WXN: held until the part and its LCSC number agree")
	} finally {
		rmSync(d, { recursive: true, force: true })
	}
})

// lead-2, 10 Dec 2026: the ESP32 modules are named by family ("the family name stays the identity", 7 Dec) and ordered by
// the model the catalog records (lcscModel): the rover's U1 and an S3 design's MCU are priced; a family-named part with no
// recorded model, matched only by prefix, is held.
test("a family-named MCU with its recorded orderable model is priced; without one, a prefix match is held", async () => {
	const { boardLines, supportLines } = await import("../src/tools/board-cost.ts")
	const { ROVER_BOARD, ARM_BOARD } = (await import("../src/inference/scripts.ts")) as Record<string, unknown>
	for (const [name, board, lcsc, model] of [["rover", ROVER_BOARD, "C2838502", "ESP32-C3-MINI-1-N4"], ["arm (S3)", ARM_BOARD, "C2913206", "ESP32-S3-MINI-1-N8"]] as const) {
		assert.ok(board, `${name}: the scripted design`)
		const s = { revision: 1, versions: {}, values: JSON.parse(JSON.stringify(board)) } as unknown as ContractSnapshot
		const mcu = boardLines(s, null).find((l) => l.mpn.includes(lcsc))!
		assert.equal(mcu.mpn, `${model} (${lcsc})`)
		assert.ok(mcu.lineUsd! > 0, `${name}'s MCU is priced`)
	}
	const d = mkdtempSync(join(tmpdir(), "lcsc-model-"))
	try {
		const fab = join(d, "bom.csv")
		// C2838502 is LCSC's ESP32-C3-MINI-1-N4; a part named only by a shorter family name, with no recorded model, is held.
		writeFileSync(fab, `Comment,Designator,Footprint,LCSC\nESP32-C3-MINI,"U9",x,C2838502\n`)
		const held = supportLines({ revision: 1, versions: {}, values: { parts: [] } } as unknown as ContractSnapshot, fab)![0]
		assert.equal(held.lineUsd, null)
		assert.equal(held.why, "LCSC's page for C2838502 names model ESP32-C3-MINI-1-N4, not ESP32-C3-MINI: held until the part and its LCSC number agree")
	} finally {
		rmSync(d, { recursive: true, force: true })
	}
})
