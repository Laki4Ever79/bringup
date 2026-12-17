// The build package's totals (README and parts.md) say what they leave out: JLCPCB's held fees, and how many lines have no
// price (lead-6's BRI-147 G3 audit: "show the count of unpriced lines beside it, every time").
import { test } from "node:test"
import assert from "node:assert/strict"
import { jlcEstimate, jlcFeeCell, readme, swapLine, type PackageResult } from "../src/package/build.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { tempDir } from "./helpers.ts"

test("the README's total with JLCPCB held: board parts at LCSC list prices, JLCPCB's fees not included, and the unpriced count", () => {
	const jlc = jlcEstimate({ widthMm: 80, heightMm: 60 }, 100, [], 10)
	assert.ok(jlc.held, "JLCPCB is held (BRI-147 G3)")
	const r: PackageResult = { dir: tempDir(), jlc, boardUsd: 12.5, robotUsd: 30, missing: [], outOfStock: [], unpriced: ["hotend E3D V6 (not checked)", "SHT40-AD1B-R2 (C2909890)"], findings: [] }
	const s = { revision: 3, versions: {}, values: { requirements: { summary: "a test design" } } } as unknown as ContractSnapshot
	const md = readme(s, r, true, [], true)
	assert.match(md, /\*\*Total: \$42\.50\*\* = board parts at LCSC list prices \(an estimate\) \$12\.50 \+ robot parts \$30\.00\. JLCPCB's fabrication, assembly and its own part prices are not included: its quote at upload gives them\. Shipping/)
	assert.match(md, /; plus 2 unpriced line\(s\), listed under "Not priced"\./)
	assert.match(md, /## Not priced \(check by hand\)\n\n- hotend E3D V6/)
})

// lead-2, 8 Dec 2026: "No dollar figure shown anywhere while JLCPCB is held; basic-over-extended stays as a rule".
test("parts.md with JLCPCB held: an extended part's fee cell and a swap's saving name the rule, never a dollar figure", () => {
	assert.equal(jlcFeeCell(true, "extended", true), "a feeder fee (JLCPCB's quote)")
	assert.equal(jlcFeeCell(false, "basic", true), "none")
	assert.match(jlcFeeCell(true, "extended", false), /^\$\d+(\.\d+)? feeder$/, "unheld: the fee again")
	const w = { ref: "R8", from: "0402WGF6802TCE", to: "0402WGF1002TCE", toLcsc: "C25744", why: "basic: loads free" }
	assert.equal(swapLine({ ...w, savesUsd: null }), "- **R8: 0402WGF6802TCE → 0402WGF1002TCE (C25744)**, saves one extended part's feeder fee: basic: loads free")
	assert.doesNotMatch(swapLine({ ...w, savesUsd: null }), /\$/)
	assert.match(swapLine({ ...w, savesUsd: 3.07 }), /saves \$3\.07:/)
})

test("parts.md marks a board part its maker no longer recommends, beside it and in one line under the table (U1, lead-2 8 Dec 2026)", async () => {
	const { lifecycleMark, lifecycleMd } = await import("../src/package/build.ts")
	const parts = [{ mpn: "ESP32-C3-MINI-1", lcsc: "C2838502", refs: ["U1"] }, { mpn: "AHT20", lcsc: "C2757850", refs: ["U2"] }]
	assert.equal(lifecycleMark(parts[0]), " (NRND: see below)")
	assert.equal(lifecycleMark(parts[1]), "")
	const md = lifecycleMd(parts)
	assert.equal(md.length, 2)
	assert.match(md[1], /^U1 ESP32-C3-MINI-1-N4: Espressif marks ESP32-C3-MINI-1-N4 not recommended for new designs \(NRND\); recommended: ESP32-C3-MINI-1-N4X, ESP32-C3-MINI-1-H4X \(ESP32-C3-MINI-1 & MINI-1U datasheet v2\.2, Table 1-1, read 8 Dec 2026: .*\): https:\/\/documentation\.espressif\.com\/esp32-c3-mini-1_datasheet_en\.pdf\. A notice: it is still sold, order it as designed\.$/)
})
