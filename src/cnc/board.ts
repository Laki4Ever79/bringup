import type { ContractSnapshot, Part } from "../contract/types.ts"
import { COMPUTE, resolveEnd, type ChipCtx, type ChipJob, type Spec } from "../codegen/chip-support.ts"
import { CNC_AXES } from "./types.ts"

// The CNC's stepper drivers on the board (docs/cnc.md gap 5): each driver's context for its catalog entry's wiring
// (catalog/parts.json TMC2209-LA "nets"/"support", src/codegen/chip-support.ts), and its sense resistors.
// circuit.ts registers stepperDriverCtx (registerChipContext); this module doesn't import circuit.ts.

// The drivers in the parts list's order drive the machine's motors in axis order, a gantry axis's two in turn:
// X, Y1, Y2, Z for the scripted CNC. Each motor's plug is a contract part whose pins put A1/A2/B1/B2 on the nets
// "<MOTOR>_A1"… the driver's outputs share ("@" nets).
// A machine's brick jack, whichever plug its brick has: a connector with a VIN pin (the DC-091-A250 barrel jack, 8 A; the
// DLL-5566-6A Mini-Fit 2x3 header for a brick past that, the printer's 11.67 A). Code that found the jack by the barrel
// jack's MPN lost the printer's header (its first full mock, 30 Nov 2026: J2 came back a DC-091-A250).
export const isBrickJack = (p: Part) => p.role === "connector" && p.pins.includes("VIN")
// The net the brick feeds: its jack's VIN net, followed through the input fuse when one sits behind the jack (BRI-145:
// the jack's VIN on its own net, the fuse's OUT on the supply rail). Code that wired from the jack's VIN as if it were the
// rail lost the logic's 5 V, the spindle buffer and the e-stop switch once the fuse went in.
export function brickRail(parts: Part[]): string | undefined {
	const vin = parts.find(isBrickJack)?.nets?.VIN
	const fuse = vin ? parts.find((p) => p.role === "input-fuse" && Object.entries(p.nets ?? {}).some(([pin, n]) => /^IN(_\d+)?$/.test(pin) && n === vin)) : undefined
	return fuse?.nets?.OUT ?? vin
}

export function cncMotors(s: ContractSnapshot): { label: string; axis: string; currentA: number; addr: number }[] {
	const m = s.values.cnc
	if (!m) return []
	const used = new Set(m.axes.map((a) => a.driver.uartAddr))
	const free = [0, 1, 2, 3].filter((a) => !used.has(a))
	const out: { label: string; axis: string; currentA: number; addr: number }[] = []
	for (const name of CNC_AXES) {
		const a = m.axes.find((x) => x.name === name)
		if (!a) continue
		for (let k = 0; k < a.motors; k++)
			out.push({ label: `${name.toUpperCase()}${a.motors > 1 ? k + 1 : ""}`, axis: name, currentA: a.driver.currentA, addr: k === 0 ? a.driver.uartAddr : (free.shift() ?? -1) })
	}
	// A printer's extruder: the last driver, at its own current and UART address (signals.ts motorLabels: E).
	if (m.process === "print" && m.extruder) out.push({ label: "E", axis: "e", currentA: m.extruder.driver.currentA, addr: m.extruder.driver.uartAddr })
	return out
}

// The net the motors' supply is on: the contract's rail at the brick's volts (as circuit.ts netName names it).
export function motorSupplyRail(s: ContractSnapshot): string | null {
	const v = s.values.cnc?.input.volts
	const r = v === undefined ? undefined : (s.values.rails ?? []).find((x) => Math.abs(x.voltageV - v) < 0.5)
	return r ? (/^\d/.test(r.name) ? `V${r.name}` : r.name) : null
}

// The spindle's gate driver (the SN74AHCT1G125, role spindle-driver): VCC on the logic 5 V (logic5V: circuit.ts hands
// the power tree's step-down net), OE on GND until the emergency stop cuts it (gap 7), the flyback's cathode on the
// motor rail (the brick's net). Null when the board has no motor rail yet.
export function spindleDriverCtx(s: ContractSnapshot, part: Part, logic5V: string): ChipCtx | null {
	if (part.role !== "spindle-driver") return null
	const motor = switchedRail(s) ?? motorSupplyRail(s) ?? brickRail(s.values.parts ?? [])
	// With the e-stop switch, the stop also disables the buffer (OE high: Y off, the gate's pull-down holds the spindle off).
	return motor ? { in: logic5V, oe: hasEstopSwitch(s) ? "@ESTOP_TRIP" : "GND", motor: `@${motor}`, gate: "@SPINDLE_GATE", load: "@SPINDLE_N" } : null
}

// A 3D printer's heaters and fans (docs/printer.md gaps 5-7): each heater switched low side by a MOSFET (role heater-hotend
// or heater-bed) whose gate a 5 V buffer drives (role heater-gate-driver, the spindle's SN74AHCT1G125: its gate resistor
// and pull-down come from its catalog entry, on this context's gate net); each fan by a small MOSFET (role fan-switch)
// straight from a GPIO, its flyback across the fan. Which heater or fan a part serves is the MCU signal on its input:
// HOTEND_PWM / BED_PWM on a driver's A, FAN_HOTEND / FAN_PART on a fan switch's G. The heaters and fans hang off the
// e-stop's switched rail when the board has one (a stop cuts the heat too), else the motors' rail.
export const HEATERS = [
	{ role: "heater-hotend", pwm: "HOTEND_PWM", gate: "HOTEND_GATE", drain: "HOTEND_N" },
	{ role: "heater-bed", pwm: "BED_PWM", gate: "BED_GATE", drain: "BED_N" },
] as const
export const FANS = [
	{ pwm: "FAN_HOTEND", drain: "FAN_HOTEND_N" },
	{ pwm: "FAN_PART", drain: "FAN_PART_N" },
] as const
// The heaters' supply: their own e-stop-controlled switch's VHEAT_SW when the board has one (role heater-supply-switch), else
// the motors' switched rail. One P-FET can't carry both: the scripted printer's heaters, motors and fans draw ~9.2 A, over
// 70 % of an SOIC-8 P-FET's 12.8 A (TA 70 °C) and ~111 °C at its junction; the heaters alone (7.9 A) pass (lead-4, 2 Dec 2026).
export const VHEAT_SW_NET = "VHEAT_SW"
export const hasHeaterSupplySwitch = (s: ContractSnapshot) => (s.values.parts ?? []).some((p) => p.role === "heater-supply-switch")
export const heaterSupplyRail = (s: ContractSnapshot): string | null => (hasHeaterSupplySwitch(s) && motorSupplyRail(s) ? VHEAT_SW_NET : (switchedRail(s) ?? motorSupplyRail(s)))
// The heaters' switch: the e-stop switch's circuit (its gate divider through the same NC loop), from the brick's rail to VHEAT_SW.
// Its divider's bottom (en) goes through the heaters' enable switch when the board has one, so the MCU can open it too.
export function heaterSupplySwitchCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "heater-supply-switch") return null
	const vm = motorSupplyRail(s)
	return vm ? { in: vm, out: VHEAT_SW_NET, en: hasHeaterEnable(s) ? `@${HEAT_EN_D_NET}` : "@ESTOP_LOOP" } : null
}
// The heaters' enable (lead-6's safety review P2, 4 Dec 2026): the hand e-stop alone could cut a heater whose MOSFET failed
// short; the firmware's kill only stopped driving the gate. A small N-FET (role heater-enable, the AO3400A) sits in the
// heaters' supply switch's gate loop, between its divider's bottom and the e-stop's NC loop, its gate on the MCU's HEAT_EN
// with a pull-down: off in reset, the bootloader or while flashing, so the heaters' supply is off until the firmware runs,
// and Marlin's kill (PSU_CONTROL, PS_ON_PIN on HEAT_EN: MarlinCore.cpp minkill() calls powerManager.power_off()) opens it.
export const HEAT_EN_SIGNAL = "HEAT_EN"
// The bed's plus side after its on-board fuse (role bed-fuse, between the heaters' supply and the bed plug's P contacts).
export const BED_P_NET = "BED_P"
export const hasBedFuse = (s: ContractSnapshot) => (s.values.parts ?? []).some((p) => p.role === "bed-fuse")
export const HEAT_EN_D_NET = "HEAT_EN_D"
export const hasHeaterEnable = (s: ContractSnapshot) => (s.values.parts ?? []).some((p) => p.role === "heater-enable")
// The enable's source on ground (lead-6's P6, 4 Dec 2026): on the e-stop's loop, which an open e-stop pulls to about
// 23.5 V through the switches' gate dividers, the AO3400A's gate saw about -23.5 V against its +-12 V. The e-stop's hold
// on the heaters' supply goes through a second AO3400A instead (role heater-interlock), stacked above it in the same gate
// loop: its gate from the e-stop-switched motor rail VMOT_SW (200k over the 100k pull-down: 8 V at 24 V), so pressing the
// e-stop (or the bed's thermal cutoff opening the loop) turns the motors' switch off, VMOT_SW falls and the interlock opens
// the heaters' supply switch's gate loop. Both sources sit at ground or below their gate: no gate past its rating.
export const HEAT_EN_M_NET = "HEAT_EN_M"
export const hasHeaterInterlock = (s: ContractSnapshot) => (s.values.parts ?? []).some((p) => p.role === "heater-interlock")
export function heaterEnableCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "heater-enable" || !hasHeaterSupplySwitch(s)) return null
	return { load: hasHeaterInterlock(s) ? `@${HEAT_EN_M_NET}` : `@${HEAT_EN_D_NET}`, source: "GND" }
}
export function heaterInterlockCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "heater-interlock" || !hasHeaterSupplySwitch(s) || !hasEstopSwitch(s)) return null
	return { load: `@${HEAT_EN_D_NET}`, source: `@${HEAT_EN_M_NET}`, gateFrom: `@${VMOT_SW_NET}`, hold: "S" }
}
// The MCU signal on a part's pin (the contract's pin map).
const signalOn = (s: ContractSnapshot, ref: string, pin: string) => (s.values.pins ?? []).find((p) => p.partRef === ref && p.partPin === pin)?.signal
export function heaterDriverCtx(s: ContractSnapshot, part: Part, logic5V: string): ChipCtx | null {
	if (part.role !== "heater-gate-driver") return null
	const h = HEATERS.find((x) => x.pwm === signalOn(s, part.ref, "A"))
	return h ? { in: logic5V, oe: hasEstopSwitch(s) ? "@ESTOP_TRIP" : "GND", gate: `@${h.gate}` } : null
}
// The fans: on the motors' switched rail (a few hundred mA; the heaters' switch carries the heaters alone).
export const fanSupplyRail = (s: ContractSnapshot): string | null => switchedRail(s) ?? motorSupplyRail(s)
export function fanSwitchCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "fan-switch") return null
	const f = FANS.find((x) => x.pwm === signalOn(s, part.ref, "G"))
	const rail = fanSupplyRail(s)
	return f && rail ? { load: `@${f.drain}`, supply: `@${rail}`, source: "GND" } : null
}

// The CNC's emergency stop (gap 7): a high-side P-FET (role estop-switch) between the brick's motor rail and VMOT_SW, its
// gate held on only through the e-stop's NC loop. The drivers and the spindle are fed from VMOT_SW; the logic's step-down
// stays on the unswitched rail.
export const VMOT_SW_NET = "VMOT_SW"
export const hasEstopSwitch = (s: ContractSnapshot) => (s.values.parts ?? []).some((p) => p.role === "estop-switch")
export const switchedRail = (s: ContractSnapshot) => (hasEstopSwitch(s) && motorSupplyRail(s) ? VMOT_SW_NET : null)
export function estopSwitchCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "estop-switch") return null
	const vm = motorSupplyRail(s)
	return vm ? { in: vm, out: VMOT_SW_NET } : null
}
// The enable gate (OR) and a limit switch's plug: their nets are fixed in their catalog entries; they only need a context.
export const fixedCtx = (role: string) => (_s: ContractSnapshot, part: Part): ChipCtx | null => (part.role === role ? {} : null)

export function stepperDriverCtx(s: ContractSnapshot, part: Part): ChipCtx | null {
	if (part.role !== "stepper-driver") return null
	const drivers = (s.values.parts ?? []).filter((p) => p.role === "stepper-driver")
	const motor = cncMotors(s)[drivers.indexOf(part)]
	const vm = motorSupplyRail(s)
	if (!motor || !vm || motor.addr < 0) return null
	const bit = (b: number) => (motor.addr & b ? "rail:3V3" : "GND")
	// With the e-stop's enable gate, every driver's ENN is its output (STEPPERS_ENN); without it the MCU's pins drive ENN.
	const enn = (s.values.parts ?? []).some((p) => p.role === "enable-gate") ? { enn: "@STEPPERS_ENN" } : {}
	return { in: switchedRail(s) ?? vm, ...enn, ms1: bit(1), ms2: bit(2), oa1: `@${motor.label}_A1`, oa2: `@${motor.label}_A2`, ob1: `@${motor.label}_B1`, ob2: `@${motor.label}_B2`, currentA: motor.currentA }
}

// Sense resistors the board may take (1206, 1 %, 0.25 W; LCSC pages read 26 Nov 2026). C2941110 is 15 mΩ, not 150.
export const SENSE_RESISTORS: (Spec & { ohms: number; source: string })[] = [
	{ kind: "resistor", value: "0.15", ohms: 0.15, lcsc: "C37936", mpn: "1206W4F150LT5E", footprint: "1206", source: "https://jlcpcb.com/partdetail/C37936: 150 mΩ ±1 % 250 mW 1206 (UNI-ROYAL)" },
	{ kind: "resistor", value: "0.1", ohms: 0.1, lcsc: "C25334", mpn: "1206W4F100LT5E", footprint: "1206", source: "https://jlcpcb.com/partdetail/C25334: 100 mΩ ±1 % 250 mW 1206 (UNI-ROYAL)" },
]
// The TMC2209's full-scale RMS current with a sense resistor (datasheet rev 1.09 §9: I_RMS = (CS+1)/32 · V_FS/(R+20 mΩ)
// · 1/√2, CS 31, V_FS 325 mV).
export const tmc2209MaxRmsA = (ohms: number) => 0.325 / (ohms + 0.02) / Math.SQRT2
// The largest catalog sense resistor whose full scale still covers the run current (the finest current steps).
export function senseResistor(currentA: number): (typeof SENSE_RESISTORS)[number] | null {
	return [...SENSE_RESISTORS].sort((a, b) => b.ohms - a.ohms).find((r) => tmc2209MaxRmsA(r.ohms) >= currentA) ?? null
}

// { compute: "rsense" }, a: the sense pin, b: GND: the resistor for the context's run current (ctx.currentA).
COMPUTE.rsense = (e, chip, ctx): ChipJob[] => {
	const r = typeof ctx.currentA === "number" ? senseResistor(ctx.currentA) : null
	if (!r) throw new Error(`chip support: ${chip.ref}'s sense resistor needs ctx.currentA within the catalog's range (${ctx.currentA})`)
	const a = resolveEnd(e.a ?? "", chip, ctx), b = resolveEnd(e.b ?? "", chip, ctx)
	const { ohms: _o, source: _s, ...spec } = r
	return a && b ? [{ job: `${chip.ref} ${e.job} (${r.value} Ω: ${tmc2209MaxRmsA(r.ohms).toFixed(2)} A RMS full scale for ${ctx.currentA} A)`, spec, a, b, near: chip.ref, ...(e.bound ? { bound: e.bound } : {}) }] : []
}
