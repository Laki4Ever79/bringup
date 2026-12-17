// Every connector on a power net against its net's worst-case current (src/contract/connector-current.ts; lead-2, 1 Dec
// 2026). Before, only a robot's plugs (test/connector-current.test.ts), the printer's bed plug and an arm's brick jack were
// rated; a CNC's stepper plugs, a printer's brick header or a board's USB-C never were.
import { test } from "node:test"
import assert from "node:assert/strict"
import { connectorCurrentChecks, contactCapacity } from "../src/contract/connector-current.ts"
import { netCurrents } from "../src/codegen/circuit.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const snap = (d: typeof CNC_DESIGN, cnc: unknown, rails?: { name: string; loadMa: number }[]) =>
	({ values: { ...d, cnc, ...(rails ? { rails: (d.rails ?? []).map((r) => ({ ...r, ...(rails.find((x) => x.name === r.name) ?? {}) })) } : {}) } }) as unknown as ContractSnapshot
const vmot = (d: typeof CNC_DESIGN) => (d.rails ?? []).find((r) => /^VMOT|^VIN/.test(r.name))!.name
const blocking = (s: ContractSnapshot) => connectorCurrentChecks(s).filter((v) => !v.severity)

test("the rating: per contact times the contacts on the net (Mini-Fit), else one circuit's rating whatever pads it has (a barrel jack's sleeve)", () => {
	assert.equal(contactCapacity("DLL-5566-6A", 3)!.amps, 27)
	assert.match(contactCapacity("DLL-5566-6A", 3)!.how, /9 A per contact x 3/)
	assert.equal(contactCapacity("DC-091-A250", 4)!.amps, 8, "four sleeve pads, one contact")
	assert.equal(contactCapacity("TYPE-C-31-M-12", 1)!.amps, 5)
	assert.equal(contactCapacity("ADAFRUIT-2223", 2), undefined, "Adafruit states no rating: unrated, said so")
	for (const mpn of ["B4B-XH-A(LF)(SN)", "KF301-5.0-2P", "KF128R-5.08-2P", "S2B-XH-A(LF)(SN)", "TYPE-C-31-M-12", "B2B-XH-A-R(LF)(SN)"]) assert.ok(contactCapacity(mpn, 1)!.source?.url, `${mpn}: the rating has its source`)
})

test("the printer's brick header: three +V contacts carry the motor rail; over 27 A it's a violation, on +V and on the return", () => {
	const rail = vmot(PRINTER_DESIGN)
	assert.deepEqual(blocking(snap(PRINTER_DESIGN, PRINTER_MACHINE, [{ name: rail, loadMa: 11670 }])), [])
	const over = blocking(snap(PRINTER_DESIGN, PRINTER_MACHINE, [{ name: rail, loadMa: 30000 }]))
	assert.equal(over.length, 2)
	// The header sits on VIN_RAW, ahead of the input fuse F2 (BRI-145): it carries the motor rail's current through the e-stop
	// switch and F2, and the heaters' 7.92 A on top (one current model, BRI-186: the connector check didn't know the heaters).
	assert.match(over[0].message, new RegExp(`DLL-5566-6A carries 37\\.92 A on VIN_RAW \\(the ${rail} rail's peak load \\(30000 mA, rails\\[\\]\\.loadMa\\), through the switch Q\\d+, through the fuse F2 \\+ the hotend's 40 W at 24 V, .* through 3 contacts, over its 27 A \\(9 A per contact x 3\\)`))
	assert.match(over[1].message, /on GND \(the return of its/)
	assert.equal(over[0].kind, "connector-current")
	// Over 70 % of the rating (RATING_MARGIN) but not over it: a warning, which holds nothing.
	const warm = connectorCurrentChecks(snap(PRINTER_DESIGN, PRINTER_MACHINE, [{ name: rail, loadMa: 12000 }]))
	assert.ok(warm.length === 2 && warm.every((v) => v.severity === "warn"))
	assert.match(warm[0].message, /carries 19\.92 A on \S+ .* through 3 contacts: 74 % of its 27 A \(9 A per contact x 3\), over the 70 % a connector should carry for hours/)
	assert.ok(over[0].sources?.[0].url)
})

test("a CNC: each stepper plug carries its coil current, under the JST XH's 3 A; the spindle's plug its watts over volts, a violation past the KF128R's 10 A (Kefa's UL figure, the lower of its two)", () => {
	const s = snap(CNC_DESIGN, CNC_MACHINE)
	const coil = CNC_MACHINE.axes.find((a) => a.name === "x")!.driver.currentA
	assert.equal(netCurrents(s).get("X_A1")?.amps, coil)
	assert.deepEqual(blocking(s), [])
	const sp = (CNC_MACHINE as unknown as { spindle: { volts: number; watts: number } }).spindle
	const big = { ...CNC_MACHINE, spindle: { ...sp, watts: sp.volts * 12 } }
	const v = blocking(snap(CNC_DESIGN, big))
	assert.ok(v.length >= 1, "the spindle plug's return")
	assert.match(v[0].message, /KF128R-5\.08-2P carries 12 A on \S+ \(the spindle's \d+ W at \d+ V\) through 1 contact, over its 10 A/)
})

test("a servo plug is left to its own check (one servo at stall), not the servo rail's whole budget", () => {
	const s = snap(CNC_DESIGN, CNC_MACHINE)
	const plug = { ref: "JV1", role: "servo", mpn: "PZ254V-11-03P", pins: ["SIG", "V5", "GND"] }
	const withServo = { values: { ...s.values, parts: [...(s.values.parts ?? []), plug], rails: [...(s.values.rails ?? []), { name: "VSERVO1", voltageV: 6, regulatorMaxMa: 5000, loadMa: 3200 }] } } as unknown as ContractSnapshot
	assert.ok(!connectorCurrentChecks(withServo).some((v) => v.message.includes("JV1")))
})

test("a chain of fuses carries the rail's current back to the input, whatever the parts' order (lead-6, 9 Dec 2026)", () => {
	const rail = vmot(PRINTER_DESIGN)
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE, [{ name: rail, loadMa: 30000 }])
	const f2 = s.values.parts!.find((p) => p.ref === "F2")!
	// F9 ahead of F2 in the parts list: VIN_PRE -> F9 -> VIN_RAW -> F2 -> the rail.
	const f9 = { ...f2, ref: "F9", nets: Object.fromEntries(f2.pins.map((pin) => [pin, /^IN/.test(pin) ? "@VIN_PRE" : "@VIN_RAW"])) }
	const chained = { ...s, values: { ...s.values, parts: [f9, ...s.values.parts!] } } as typeof s
	// The rail's 30 A and the heaters' 7.92 A (they hang off the same input: one current model, BRI-186).
	assert.equal(netCurrents(chained).get("VIN_PRE")?.amps.toFixed(2), "37.92")
	assert.match(netCurrents(chained).get("VIN_PRE")!.what, /through the fuse F2, through the fuse F9/)
})
