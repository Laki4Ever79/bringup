// A 3D printer's own checks (docs/printer.md gap 9, src/cnc/print-checks.ts): one test per check, a passing value and a
// failing one, the warnings that never block, the scripted printer's expected findings (the three role-based ones lead-4's
// board work clears), and a mill that sees no change.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { cncChecks } from "../src/cnc/checks.ts"
import { PRINTER_ROLES, adcCountsPerC, bedHeatUpS, ntcOf, printChecks } from "../src/cnc/print-checks.ts"
import { cncShapeError } from "../src/cnc/shape.ts"
import { blocking } from "../src/contract/consistency.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
import type { ContractValues, Part } from "../src/contract/types.ts"
import type { PrintSpec } from "../src/cnc/types.ts"

const cat = defaultCheckCatalog()!
const P = PRINTER_MACHINE as PrintSpec
const run = (cnc: PrintSpec, parts: Part[] | undefined = PRINTER_DESIGN.parts, c: typeof cat = cat) => cncChecks({ ...PRINTER_DESIGN, parts, cnc, cncTargets: PRINT_TARGETS } as ContractValues, c)
const msgs = (v: { message: string }[], re: RegExp) => v.map((x) => x.message).filter((m) => re.test(m))
const part = (ref: string, role: string, mpn: string, footprint: string, pins = ["S", "G", "D"], nets?: Record<string, string>): Part => ({ ref, role, mpn, lcsc: null, footprint, pins, reason: "test", ...(nets ? { nets } : {}) }) as unknown as Part
// The gate driver the spindle uses (catalog/parts.json SN74AHCT1G125DBVR): a heater's gate at the logic 5 V.
// It counts for a switch only when its output reaches that switch's gate net.
const GATE = part("U20", "heater-gate-driver", "SN74AHCT1G125DBVR", "sot23_5_dbv", ["OE", "A", "GND", "Y", "VCC"], { Y: "@HEATER_GATE" })
const warns = <V extends { severity?: string }>(v: V[]) => v.filter((x) => x.severity === "warn")
const AO4468 = (ref: string, role: string, nets?: Record<string, string>) => part(ref, role, "AO4468", "so8_aos", ["S", "G", "D", "D_2"], nets)
const withParts = (...extra: Part[]) => [...PRINTER_DESIGN.parts!, ...extra]

test("the scripted printer shows exactly the three role-based findings lead-4's board parts clear", () => {
	const v = run(P)
	assert.deepEqual(v.map((x) => x.kind), ["print-heater", "print-heater", "print-heater"])
	assert.match(v[0].message, /role heater-hotend/)
	assert.match(v[1].message, /role heater-bed/)
	assert.match(v[2].message, /role bed-power-plug/)
	assert.deepEqual(PRINTER_ROLES, { hotendSwitch: "heater-hotend", bedSwitch: "heater-bed", bedPlug: "bed-power-plug", gateDriver: "heater-gate-driver" })
})

test("1. thermal runaway must be on for both heaters", () => {
	assert.deepEqual(msgs(run(P), /thermal-runaway/), [])
	assert.match(msgs(run({ ...P, safety: { ...P.safety!, thermalRunaway: { hotend: true, bed: false } } }), /thermal-runaway/)[0], /must be on for both heaters/)
	const { safety: _s, ...none } = P
	assert.match(msgs(run(none as PrintSpec), /thermal-runaway/)[0], /not set/)
	assert.equal(cncShapeError(none), null, "left out, the check names it, not the shape")
	assert.match(cncShapeError({ ...P, safety: { thermalRunaway: { hotend: "yes" } } })!, /its safety is wrong/)
})

test("2. each heater's switch: current within 70 %, specified at its gate drive, its junction from the catalog's RthJA", () => {
	// The AO4468 (catalog: 8.5 A, 23 mΩ at VGS 4.5 V, 75 °C/W) straight from the MCU's 3.3 V GPIO: not specified there.
	const direct = msgs(run(P, withParts(AO4468("Q10", "heater-hotend"))), /hotend heater/)
	assert.equal(direct.length, 1)
	assert.match(direct[0], /not specified at 3.3 V gate drive: its RDS\(on\) is given at 4.5 V/)
	// Behind the 5 V gate driver it passes for the hotend: 1.67 A, Tj = 40 + 1.67² × 0.023 × 1.5 × 75 ≈ 47 °C.
	assert.deepEqual(msgs(run(P, withParts(GATE, AO4468("Q10", "heater-hotend", { G: "HEATER_GATE" }))), /hotend heater/), [])
	// A driver on the board whose output doesn't reach this gate doesn't count: the gate is a GPIO's.
	assert.match(msgs(run(P, withParts(GATE, AO4468("Q10", "heater-hotend", { G: "HOTEND_PWM" }))), /hotend heater/)[0], /not specified at 3.3 V gate drive/)
	// Through the driver's catalog gate resistor (Y to @SPINDLE_GATE) it reaches a gate on that net.
	assert.deepEqual(msgs(run(P, withParts(part("U20", "heater-gate-driver", "SN74AHCT1G125DBVR", "sot23_5_dbv", ["OE", "A", "GND", "Y", "VCC"]), AO4468("Q10", "heater-hotend", { G: "SPINDLE_GATE" }))), /hotend heater/), [])
	// The same SOIC-8 on the bed fails twice: 6.25 A over 5.95 A, and Tj = 40 + 6.25² × 0.023 × 1.5 × 75 ≈ 141 °C.
	const bed = msgs(run(P, withParts(GATE, AO4468("Q11", "heater-bed", { G: "HEATER_GATE" }))), /bed heater/)
	assert.equal(bed.length, 2)
	assert.match(bed[0], /draws 6.25 A .* over 70 % of Q11 AO4468's 8.5 A continuous \(5.95 A\)/)
	assert.match(bed[1], /dissipates 1.35 W .* 75 °C\/W RthJA \(catalog\) its junction reaches about 141 °C .* over 110 °C/)
	// No RthJA in the catalog: the package bound, said so; a TDSON-8 (SuperSO8) counts as a PowerPAK/DFN.
	const c = { ...cat, boardParts: [...cat.boardParts, { mpn: "TEST-FET", role: "mosfet", footprint: "so8", idA: 30, rdsOnMohm: 40, rdsOnAtVgs: 2.5 }, { mpn: "TEST-TDSON", role: "mosfet", footprint: "PG-TDSON-8", idA: 30, rdsOnMohm: 10, rdsOnAtVgs: 2.5 }] }
	assert.match(msgs(run(P, withParts(part("Q11", "heater-bed", "TEST-FET", "so8")), c), /bed heater's switch/)[0], /dissipates 2.34 W .* over the ~1 W a SOIC-8 .* the package bound, as the catalog has no RthJA/)
	assert.deepEqual(msgs(run(P, withParts(part("Q11", "heater-bed", "TEST-TDSON", "PG-TDSON-8")), c), /bed heater/), [], "0.59 W hot in a 2 W package")
	assert.match(msgs(run(P, withParts(part("Q11", "heater-bed", "NOT-IN-CATALOG", "so8")), c), /bed heater's switch/)[0], /no catalog entry/)
})

test("3. the bed's plug per contact: the catalog's per-contact rating times the contacts the bed's current flows on", () => {
	const two = ["POS", "NEG"]
	assert.deepEqual(msgs(run(P, withParts(part("J9", "bed-power-plug", "KF128R-5.08-2P", "pinrow2_p5.08mm", two))), /plug/), [], "6.25 A on a 24 A two-pin terminal")
	const mini = ["VIN", "VIN_2", "VIN_3", "GND", "GND_2", "GND_3"]
	const dll = (nets?: Record<string, string>) => part("J9", "bed-power-plug", "DLL-5566-6A", "dll5566-6a", mini, nets)
	const at = (watts: number, ...extra: Part[]) => msgs(run({ ...P, bed: { ...P.bed, watts } }, withParts(...extra)), /plug/)
	// The DLL-5566-6A: 9 A per contact (catalog). Untraced (no heater-bed MOSFET yet): one pair assumed, 6.3 A at 70 %.
	assert.deepEqual(at(150, dll()), [])
	assert.match(at(160, dll())[0], /draws 6.67 A .* through one contact a side \(assumed: no heater-bed MOSFET yet\) of J9 DLL-5566-6A, rated 9 A per contact: over 70 % of 9 A/)
	// Low-side switched: supply on the VMOT rail, return on the MOSFET's drain net. Two contacts a side: 12.6 A at 70 %.
	const fet = AO4468("Q11", "heater-bed", { D: "BED_N", D_2: "BED_N" })
	assert.deepEqual(at(160, fet, dll({ VIN: "VMOT", VIN_2: "VMOT", GND: "BED_N", GND_2: "BED_N" })), [])
	// The reviewer's case: three supply contacts, the return on one (GND_2 and GND_3 only join ground): a 300 W bed fails.
	const one = at(300, fet, dll({ VIN: "VMOT", VIN_2: "VMOT", VIN_3: "VMOT", GND: "@BED_N" }))
	assert.equal(one.length, 1)
	assert.match(one[0], /draws 12.5 A .* through 3 supply and 1 return contact \(its nets\), so 1 a side of J9 DLL-5566-6A, rated 9 A per contact: over 70 % of 9 A/)
	// A plug pin on another net (a thermistor's) isn't counted as the bed's supply: two VMOT contacts are two.
	assert.deepEqual(at(160, fet, dll({ VIN: "TH_BED", VIN_2: "VMOT", VIN_3: "VMOT", GND: "BED_N", GND_2: "BED_N" })), [])
	// The MOSFET's drain not on the plug: untraced, one pair, said so.
	assert.match(at(160, fet, dll({ VIN: "VMOT", VIN_2: "VMOT", GND: "GND" }))[0], /assumed: none of its pins is on Q11's drain net \(BED_N\)/)
	const c = { ...cat, boardParts: [...cat.boardParts, { mpn: "TINY-PLUG", role: "connector", ratedA: 3 }, { mpn: "NO-RATING", role: "connector" }, { mpn: "MULTI-AGG", role: "connector", ratedA: 27 }] }
	assert.match(msgs(run(P, withParts(part("J9", "bed-power-plug", "TINY-PLUG", "x", two)), c), /plug/)[0], /rated 3 A per contact: over 70 % of 3 A/)
	assert.match(msgs(run(P, withParts(part("J9", "bed-power-plug", "NO-RATING", "x", two)), c), /plug/)[0], /unknown rating/)
	// A multi-pin plug with only an aggregate rating can't be judged per contact.
	assert.match(msgs(run(P, withParts(part("J9", "bed-power-plug", "MULTI-AGG", "x", mini)), c), /plug/)[0], /no per-contact current rating \(ratedAPerContact\)/)
})

test("4. the brick's budget counts the extruder's motor and the fans; a 170 W bed is over the 280 W brick", () => {
	assert.deepEqual(msgs(run(P), /brick/), [])
	const over = msgs(run({ ...P, bed: { ...P.bed, watts: 170 } }), /brick/)
	assert.equal(over.length, 1)
	assert.match(over[0], /the motors \(23 W\), the heaters \(210 W\), the fans \(5.6 W, estimate\) and the logic \(5 W\) at once need 304 W/)
})

test("5. the bed's heat-up: 153 s (2.5 min) for the scripted 150 W bed; a 20 W bed is a warning, never a block", () => {
	assert.equal(Math.round(bedHeatUpS(P.bed, 90).s), 153)
	assert.deepEqual(msgs(run(P), /takes about/), [])
	const v = run({ ...P, bed: { ...P.bed, watts: 20 } }).filter((x) => /takes about/.test(x.message))
	assert.equal(v.length, 1)
	assert.equal(v[0].severity, "warn")
	assert.match(v[0].message, /estimate/)
	assert.deepEqual(blocking(v as never), [])
	assert.deepEqual(v[0].affects, [], "a warning wakes nobody")
})

test("6. the moving bed against Y's motor through its pulley", () => {
	assert.deepEqual(msgs(run(P), /moving bed/), [], "1000 mm/s² by default")
	const fast = { ...P, axes: P.axes.map((a) => (a.name === "y" ? { ...a, accelMmS2: 200_000 } : a)) }
	assert.match(msgs(run(fast), /moving bed/)[0], /at 200000 mm\/s² on Y needs .* through its 20-tooth pulley \(radius 6.37 mm\)/)
	// The generic axis check leaves Y's acceleration to this one on a printer (not the mill's 3 kg gantry at 500 mm/s²).
	assert.deepEqual(msgs(run(fast), /the Y motor pulls/), [])
	assert.match(cncShapeError({ ...P, axes: P.axes.map((a) => (a.name === "y" ? { ...a, accelMmS2: -1 } : a)) })!, /axis y is wrong/)
})

test("7. the thermistor's ADC counts per °C: 3.12 at 260 °C passes, a warning under 3, a violation under 1", () => {
	assert.equal(Math.round(adcCountsPerC(260) * 100) / 100, 3.12)
	assert.deepEqual(msgs(run(P), /counts per °C/), [])
	const warm = run({ ...P, hotend: { ...P.hotend, maxC: 270 } }).filter((x) => /counts per °C/.test(x.message))
	assert.deepEqual(warm.map((x) => x.severity), ["warn"])
	assert.deepEqual(warm[0].affects, [], "a warning wakes nobody")
	assert.match(warm[0].message, /Beta model, estimate/)
	const hot = run({ ...P, hotend: { ...P.hotend, maxC: 400 } }).filter((x) => /counts per °C/.test(x.message))
	assert.deepEqual(hot.map((x) => x.severity), [undefined])
	assert.match(hot[0].message, /under 1/)
	// "3950K" is a B value, not 3.95 MΩ; a PT1000 or a thermocouple isn't modelled as an NTC (no finding).
	assert.deepEqual(ntcOf("100k NTC 3950K"), { r25: 100_000, beta: 3950, assumed: false })
	assert.equal(ntcOf("NTC 3950K")!.r25, 100_000)
	assert.equal(ntcOf("PT1000"), null)
	assert.deepEqual(msgs(run({ ...P, hotend: { ...P.hotend, maxC: 400, thermistor: "PT1000" } }), /counts per °C/), [])
})

test("8. the hotend fan turns on at 50 °C or lower; 51-60 °C a warning; missing or over 60 °C a violation", () => {
	const mid = run({ ...P, safety: { ...P.safety!, hotendFanOnAboveC: 55 } }).filter((x) => /hotend fan/.test(x.message))
	assert.deepEqual(mid.map((x) => [x.severity, x.affects]), [["warn", []]])
	assert.deepEqual(msgs(run(P), /hotend fan/), [])
	assert.match(msgs(run({ ...P, safety: { ...P.safety!, hotendFanOnAboveC: 65 } }), /hotend fan/)[0], /65 °C, over the 60 °C limit/)
	assert.match(msgs(run({ ...P, safety: { thermalRunaway: { hotend: true, bed: true } } }), /hotend fan/)[0], /not set/)
})

test("9. a mains bed is refused by the shape", () => {
	assert.equal(cncShapeError(P), null)
	assert.match(cncShapeError({ ...P, bed: { ...P.bed, volts: 230 } })!, /nothing on mains/)
})

test("10. the bed is 150 W everywhere: the scripted printer's watts, and its name no longer reads as 180", () => {
	assert.equal(P.bed.watts, 150)
	assert.match(P.bed.heater, /150W/)
})

test("every warning-level printer finding wakes nobody (affects: [])", () => {
	const all = run({ ...P, bed: { ...P.bed, watts: 20 }, hotend: { ...P.hotend, maxC: 270 }, safety: { ...P.safety!, hotendFanOnAboveC: 55 } })
	const w = warns(all)
	assert.equal(w.length, 3, "heat-up, ADC and the fan")
	for (const x of w) assert.deepEqual(x.affects, [], x.message)
})

test("a mill sees no change: no print findings, and the scripted CNC still has none", () => {
	assert.deepEqual(printChecks({ ...CNC_DESIGN, cnc: CNC_MACHINE, cncTargets: CNC_TARGETS } as ContractValues, cat), [])
	assert.deepEqual(cncChecks({ ...CNC_DESIGN, cnc: CNC_MACHINE, cncTargets: CNC_TARGETS } as ContractValues, cat), [])
})
