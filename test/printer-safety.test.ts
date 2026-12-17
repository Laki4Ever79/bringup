// lead-6's safety review of the printer (BRI-118, 4 Dec 2026), one test per finding: P1 the gate drivers' inputs held low
// with no firmware running, P2 the MCU opens the heaters' supply on kill, P3 each thermistor on its own Marlin type, P4 the
// heaters' top temperatures bounded, P5 the hotend plug's current checked.
import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { generatedNets, supportParts } from "../src/codegen/circuit.ts"
import { cncChecks as allCncChecks } from "../src/cnc/checks.ts"
import { isInputHold } from "../src/cnc/input-checks.ts"
import { cncShapeError } from "../src/cnc/shape.ts"
import { marlinConfig } from "../src/printer/marlin.ts"
import { marlinThermistor } from "../src/printer/thermistors.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import type { ContractSnapshot, ContractValues, Part } from "../src/contract/types.ts"
import type { PrintSpec } from "../src/cnc/types.ts"
// The input checks (BRI-145) hold every machine until the catalog has an audited input fuse; test/input-checks.test.ts
// judges them, so this file's cases set them aside.
const cncChecks = (...a: Parameters<typeof allCncChecks>) => allCncChecks(...a).filter((v) => !isInputHold(v))

const snap = (values: object) => ({ revision: 1, values }) as unknown as ContractSnapshot
const printer = (parts = PRINTER_DESIGN.parts!, cnc: PrintSpec = PRINTER_MACHINE as PrintSpec) => snap({ ...PRINTER_DESIGN, parts, cnc, cncTargets: PRINT_TARGETS })
const pulledDown = (s: ContractSnapshot, ref: string, pin: string) =>
	supportParts(s).some((sp) => sp.spec.kind === "resistor" && "ref" in sp.a && sp.a.ref === ref && sp.a.pin === pin && "net" in sp.b && sp.b.net === "GND")

test("P1: every 5 V gate driver's input is pulled down, so a floating MCU pin can't switch a heater or the spindle on", () => {
	const s = printer()
	for (const ref of PRINTER_DESIGN.parts!.filter((p) => p.role === "heater-gate-driver").map((p) => p.ref)) assert.ok(pulledDown(s, ref, "A"), `${ref}.A`)
	const cnc = snap({ ...CNC_DESIGN, cnc: CNC_MACHINE })
	const spindle = CNC_DESIGN.parts!.find((p) => p.role === "spindle-driver")!
	assert.ok(pulledDown(cnc, spindle.ref, "A"), `${spindle.ref}.A`)
})

test("P2: the heaters' supply switch's gate loop runs through the MCU's enable switch, held off by a pull-down", () => {
	const s = printer()
	const en = PRINTER_DESIGN.parts!.find((p) => p.role === "heater-enable")!
	assert.equal(PRINTER_DESIGN.pins!.find((p) => p.signal === "HEAT_EN")?.partRef, en.ref)
	const nets = generatedNets(s)
	const has = (net: string, end: string) => (nets.get(net) ?? []).includes(end)
	// P6: the enable's source on ground; the interlock above it carries the e-stop's hold, gated from VMOT_SW.
	const lock = PRINTER_DESIGN.parts!.find((p) => p.role === "heater-interlock")!
	assert.ok(has("HEAT_EN_D", `${lock.ref}.D`), "interlock's drain on the divider's bottom")
	assert.ok(has("HEAT_EN_M", `${lock.ref}.S`) && has("HEAT_EN_M", `${en.ref}.D`), "the two stacked")
	assert.ok(has("GND", `${en.ref}.S`), "enable's source on ground")
	assert.ok(!(nets.get("ESTOP_LOOP") ?? []).some((e) => e.startsWith(`${en.ref}.`) || e.startsWith(`${lock.ref}.`)), "neither FET on the e-stop loop")
	const lockParts = supportParts(s).filter((sp) => sp.near === lock.ref)
	const ends = (sp: (typeof lockParts)[number]) => [sp.a, sp.b].map((e) => ("net" in e ? e.net : `${e.ref}.${e.pin}`)).sort()
	assert.ok(lockParts.some((sp) => /divider top/.test(sp.job) && sp.spec.value === "200k" && JSON.stringify(ends(sp)) === JSON.stringify([`${lock.ref}.G`, "VMOT_SW"].sort())), "200k from VMOT_SW")
	assert.ok(lockParts.some((sp) => /hold-down/.test(sp.job) && JSON.stringify(ends(sp)) === JSON.stringify(["GND", `${lock.ref}.S`].sort())), "source hold-down")
	assert.ok(pulledDown(s, en.ref, "G"), "gate pull-down")
	// The divider's bottom resistor ends on HEAT_EN_D, no longer straight on the loop.
	const sw = PRINTER_DESIGN.parts!.find((p) => p.role === "heater-supply-switch")!
	const bottom = supportParts(s).filter((sp) => sp.near === sw.ref && /divider bottom/.test(sp.job))
	assert.equal(bottom.length, 1)
	assert.deepEqual([bottom[0].a, bottom[0].b].filter((e) => "net" in e).map((e) => (e as { net: string }).net).sort(), ["HEAT_EN_D", `${sw.ref}_MID`].sort())
	// A fan switch (the same AO3400A) keeps its source on GND.
	const fan = PRINTER_DESIGN.parts!.find((p) => p.role === "fan-switch")!
	assert.ok(has("GND", `${fan.ref}.S`))
	// Marlin turns it on at boot and off on kill.
	const { edits } = marlinConfig(s, loadMechCatalog(resolve(import.meta.dirname, "..")))
	assert.equal(edits.find((e) => e.name === "PSU_CONTROL")?.value, true)
	assert.equal(edits.find((e) => e.name === "PSU_ACTIVE_STATE")?.value, "HIGH")
	// Without the enable switch, the check names it.
	const cat = defaultCheckCatalog()!
	const run = (parts: Part[]) => cncChecks({ ...PRINTER_DESIGN, parts, cnc: PRINTER_MACHINE, cncTargets: PRINT_TARGETS } as ContractValues, cat).map((v) => v.message)
	assert.deepEqual(run(PRINTER_DESIGN.parts!).filter((m) => /heater-enable|HEAT_EN/.test(m)), [])
	const missing = run(PRINTER_DESIGN.parts!.filter((p) => p.role !== "heater-enable")).filter((m) => /role heater-enable/.test(m))
	assert.equal(missing.length, 1)
	assert.match(missing[0], /only be opened by the hand e-stop/)
})

test("P3: each thermistor on its own Marlin type; one the firmware has no table for is refused", () => {
	assert.equal(marlinThermistor("100k NTC 3950")?.type, 11)
	assert.equal(marlinThermistor("100K B3950 NTC")?.type, 11)
	assert.equal(marlinThermistor("EPCOS B57560G104F")?.type, 1)
	assert.equal(marlinThermistor("ATC Semitec 104GT-2")?.type, 5)
	assert.equal(marlinThermistor("PT1000"), null)
	const mech = loadMechCatalog(resolve(import.meta.dirname, ".."))
	const { edits, problems } = marlinConfig(printer(), mech)
	assert.deepEqual(problems, [])
	assert.equal(edits.find((e) => e.name === "TEMP_SENSOR_0")?.value, "11")
	assert.equal(edits.find((e) => e.name === "TEMP_SENSOR_BED")?.value, "11")
	const P = PRINTER_MACHINE as PrintSpec
	const odd = { ...P, hotend: { ...P.hotend, thermistor: "PT1000" } }
	assert.match(marlinConfig(printer(undefined, odd), mech).problems.join(), /hotend's thermistor "PT1000" has no Marlin sensor type/)
	const found = cncChecks({ ...PRINTER_DESIGN, cnc: odd, cncTargets: PRINT_TARGETS } as ContractValues, defaultCheckCatalog()!).map((v) => v.message)
	assert.equal(found.filter((m) => /no Marlin sensor type/.test(m)).length, 1)
})

test("P4: the heaters' top temperatures are bounded by the shape", () => {
	const P = PRINTER_MACHINE as PrintSpec
	assert.equal(cncShapeError(P), null)
	assert.match(cncShapeError({ ...P, hotend: { ...P.hotend, maxC: 450 } })!, /hotend's maxC is 450 °C, outside 150-300/)
	assert.match(cncShapeError({ ...P, bed: { ...P.bed, maxC: 200 } })!, /bed's maxC is 200 °C, outside 40-120/)
})

test("P5: the hotend's plug is checked against its rating, as the bed's", () => {
	const P = PRINTER_MACHINE as PrintSpec
	const cat = defaultCheckCatalog()!
	const run = (cnc: PrintSpec) => cncChecks({ ...PRINTER_DESIGN, cnc, cncTargets: PRINT_TARGETS } as ContractValues, cat).map((v) => v.message).filter((m) => /hotend draws|hotend's plug/.test(m))
	assert.deepEqual(run(P), []) // 40 W / 24 V = 1.67 A on the screw terminal's 10 A (BRI-145: a 3 A XH can't be fused)
	assert.match(run({ ...P, hotend: { ...P.hotend, watts: 360 }, input: { ...P.input, volts: 12 } } as PrintSpec)[0], /hotend draws 30 A .* rated 10 A/)
})

test("the bed's thermal cutoff: picked from its top temperature with the maker's holding margin; none that fits is refused", async () => {
	const { pickBedCutoff, BED_TCO_HOLD_MARGIN_C } = await import("../src/cnc/print-checks.ts")
	const mech = loadMechCatalog(resolve(import.meta.dirname, ".."))
	const P = PRINTER_MACHINE as PrintSpec
	// The scripted 90 °C bed: holds at least 100 °C, so the SDF DF128S (Tf 128, Th 106), not the DC-rated 115 °C U2 (Th 85).
	const tco = pickBedCutoff(P.bed, mech.thermalCutoffs!)!
	assert.equal(tco.mpn, "Cantherm SDF DF128S")
	assert.ok(tco.holdC >= P.bed.maxC + BED_TCO_HOLD_MARGIN_C)
	const run = (cnc: PrintSpec) => cncChecks({ ...PRINTER_DESIGN, cnc, cncTargets: PRINT_TARGETS } as ContractValues, defaultCheckCatalog()!)
	const found = run(P)
	assert.deepEqual(found.filter((v) => /thermal cutoff/.test(v.message)).map((v) => v.message), [])
	// A 120 °C bed needs a TCO holding 130 °C: none in the catalog (the DF152S holds 128).
	const hot = run({ ...P, bed: { ...P.bed, maxC: 120 } }).map((v) => v.message).filter((m) => /no thermal cutoff/.test(m))
	assert.equal(hot.length, 1)
	assert.match(hot[0], /hold at least 130 °C/)
})

test("the bed's on-board fuse: between the heaters' supply and the plug's plus contacts, rated for the bed; missing is refused", () => {
	const s = printer()
	const nets = generatedNets(s)
	const fuse = PRINTER_DESIGN.parts!.find((p) => p.role === "bed-fuse")!
	assert.ok((nets.get("VHEAT_SW") ?? []).includes(`${fuse.ref}.IN`))
	assert.ok((nets.get("BED_P") ?? []).includes(`${fuse.ref}.OUT`))
	assert.ok((nets.get("BED_P") ?? []).includes("J5.P"))
	const cat = defaultCheckCatalog()!
	const run = (parts: Part[]) => cncChecks({ ...PRINTER_DESIGN, parts, cnc: PRINTER_MACHINE, cncTargets: PRINT_TARGETS } as ContractValues, cat).map((v) => v.message)
	assert.deepEqual(run(PRINTER_DESIGN.parts!).filter((m) => /fuse/.test(m) && !/thermal cutoff/.test(m)), [])
	assert.match(run(PRINTER_DESIGN.parts!.filter((p) => p.role !== "bed-fuse")).find((m) => /no fuse on the bed's supply/.test(m)) ?? "", /role bed-fuse/)
})

test("P6: no heater FET's gate past its rating; without the interlock, or on a brick that overdrives its gate, the check says so", () => {
	const cat = defaultCheckCatalog()!
	const run = (parts: Part[], volts = PRINTER_MACHINE.input.volts) => cncChecks({ ...PRINTER_DESIGN, parts, cnc: { ...PRINTER_MACHINE, input: { ...PRINTER_MACHINE.input, volts } }, cncTargets: PRINT_TARGETS } as ContractValues, cat).map((v) => v.message)
	assert.deepEqual(run(PRINTER_DESIGN.parts!).filter((m) => /interlock/.test(m)), [])
	assert.match(run(PRINTER_DESIGN.parts!.filter((p) => p.role !== "heater-interlock")).find((m) => /interlock/.test(m)) ?? "", /role heater-interlock/)
	// 36 V: 13.2 V on the gate, over 12.
	assert.match(run(PRINTER_DESIGN.parts!, 36).find((m) => /interlock .*gate sees/.test(m)) ?? "", /13\.2 V/)
})
