// A check whose fix needs a part role the catalog doesn't hold can never clear (lead-2, 9 Dec 2026): the input-fuse rule
// (1838938e) held every CNC and printer mock while catalog/parts.json had no input-fuse part, so the parts agent woke on
// it each round and had nothing to add. For each role an input or branch hold asks for, on each shipped machine design
// (the scripted mill and printer, the CNC fixture): the real catalog has a part of that role, and the design that uses
// it passes that role's checks.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { inputChecks, isInputHold, BRANCH_FUSE_ROLE, INPUT_FUSE_ROLE } from "../src/cnc/input-checks.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import type { ContractValues } from "../src/contract/types.ts"

const cat = defaultCheckCatalog()!
const catalog = cat.boardParts as { role: string; mpn: string }[]
const ROLES = [INPUT_FUSE_ROLE, BRANCH_FUSE_ROLE]
const designs: [string, Partial<ContractValues>][] = [
	["the scripted mill", { ...CNC_DESIGN, cnc: CNC_MACHINE } as Partial<ContractValues>],
	["the scripted printer", { ...PRINTER_DESIGN, cnc: PRINTER_MACHINE } as Partial<ContractValues>],
]
// The role a hold asks for: "Add a fuse (role input-fuse) ...", "... a fuse (role branch-fuse) ...".
const asked = (message: string) => ROLES.filter((r) => message.includes(`(role ${r})`))

for (const [name, values] of designs) {
	test(`${name}: every role an input or branch hold asks for has a catalog part, and the design using it isn't held for it`, () => {
		const roles = new Set<string>()
		// What a design without each role is held for: the roles its holds ask for.
		for (const r of ROLES) {
			const without = { ...values, parts: (values.parts ?? []).filter((p) => p.role !== r) }
			for (const v of inputChecks(without, cat).filter(isInputHold)) asked(v.message).forEach((x) => roles.add(x))
		}
		assert.ok(roles.has(INPUT_FUSE_ROLE), `${name} without its input fuse is held for one`)
		for (const r of roles) {
			assert.ok(catalog.some((e) => e.role === r), `catalog/parts.json has no part with role ${r}: a hold asking for it can never clear`)
			assert.ok((values.parts ?? []).some((p) => p.role === r && catalog.some((e) => e.mpn === p.mpn && e.role === r)), `${name} uses a catalog ${r}`)
		}
		const holds = inputChecks(values, cat).filter((v) => isInputHold(v) && !v.severity).map((v) => v.message)
		assert.deepEqual(holds.filter((m) => /fuse/i.test(m)), [], `${name} with its catalog fuses is held for none of them`)
	})
}

test("without the board's copper sized for it, the input fuse's sure-to-open current is a warning on both machines, never silence (lead-6's F3)", () => {
	for (const [name, values] of designs) {
		const w = inputChecks(values, cat).filter((v) => v.severity === "warn" && /supply copper behind F2/.test(v.message))
		assert.equal(w.length, 1, name)
		assert.match(w[0].message, /27 A the fuse may pass for up to 600 s/)
		assert.deepEqual(w[0].affects, [])
	}
})

test("a fuse's breaking capacity counts only at the DC voltage its sheet states it for (lead-6's C1): the fans' 0451.800MRL, 300 A at 32 V, passes on a 24 V printer and holds a 36 V one", () => {
	const printer = designs[1][1]
	const at = (volts: number) => inputChecks({ ...printer, cnc: { ...printer.cnc!, input: { ...printer.cnc!.input!, volts } } } as Partial<ContractValues>, cat).filter((v) => !v.severity && /breaking capacity, 300 A, is stated at 32 V DC/.test(v.message))
	assert.equal(at(24).length, 0, "24 V x 1.25 = 30 V, under 32 V")
	assert.equal(at(36).length, 1, "36 V x 1.25 = 45 V, over 32 V")
})

test("plug-in inrush against every fuse's I2t is one warning that names each fuse, never silence (lead-6's C2)", () => {
	const w = inputChecks(designs[1][1], cat).filter((v) => v.severity === "warn" && /plug-in inrush/.test(v.message))
	assert.equal(w.length, 1)
	assert.match(w[0].message, /F2 0997020\.WXN: 380 A²s, unstated/)
	assert.match(w[0].message, /0451\.800MRL: 0\.2654 A²s/)
	assert.match(w[0].message, /^Whether the fuses survive the surge when the supply is plugged in isn't checked yet\. .*don't fit a larger fuse\. Details: /)
	assert.deepEqual(w[0].affects, [])
})
