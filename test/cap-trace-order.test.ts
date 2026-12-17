// A capacitor's bounded traces are written after the nets' traces, and a bounded trace's ground end isn't held by
// tscircuit (BRI-179, 9 Dec 2026). tscircuit charges a net's routed copper to the first trace written that touches it: the
// 49x29 rover's IMU VDD to C8, 3.4 mm of copper, was charged 17.5 mm against its 5 mm and every 49x29 build was refused.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { circuitFromContract } from "../src/codegen/circuit.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as ContractSnapshot

test("every net's traces come before the capacitors' bounded traces", () => {
	const code = circuitFromContract(fixture("rover-nofr-49x29-rev13.json"))
	const lines = code.split("\n")
	const lastNet = lines.findLastIndex((l) => /<trace .*to="net\./.test(l))
	const bounded = lines.findIndex((l) => /<trace .*from="\.U6 > \.VDD" to="\.C8 > \.pin1"/.test(l))
	assert.ok(lastNet >= 0 && bounded > lastNet, `rail trace at line ${lastNet}, bounded trace at ${bounded}`)
	assert.match(code, /from="\.U6 > \.VDD" to="net\.V3V3"/, "the pin keeps its own rail trace")
})

test("both ends of a bounded trace carry the board's diagonal: tscircuit holds neither, the copper check reports them (lead-2, 9 Dec 2026)", () => {
	const s = fixture("rover-nofr-49x29-rev13.json")
	const diag = Math.ceil(Math.hypot(s.values.outline!.widthMm, s.values.outline!.heightMm))
	const code = circuitFromContract(s)
	assert.match(code, new RegExp(`from="\\.U6 > \\.GND" to="\\.C8 > \\.pin2" maxLength=\\{${diag}\\}`))
	assert.match(code, new RegExp(`from="\\.U6 > \\.VDD" to="\\.C8 > \\.pin1" maxLength=\\{${diag}\\}`), "the supply end too")
	assert.ok(!/<trace [^\n]*to="\.C\d+ > \.pin\d"(?![^\n]*maxLength)/.test(code.split("\n").filter((l) => /from="\.U\d+ > /.test(l)).join("\n")), "no pin-to-capacitor trace is left to the capacitor's bound")
	assert.match(code, /name="C8"[^\n]*maxDecouplingTraceLength=\{5\}/)
})
