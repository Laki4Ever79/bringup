import type { ContractValues, Part } from "../contract/types.ts"
import type { MechCatalog } from "../mechanics/catalog.ts"
import type { MechViolation } from "../mechanics/checks.ts"
import { isPrint, type PrintSpec, type PrintTargets } from "./types.ts"
import { BELT_EFF, SCREW_EFF, TORQUE_MARGIN, pulloutAt } from "./checks.ts"

// A 3D printer's own checks (docs/printer.md gap 9), plain code, run only for a print process (cnc.process "print"): a
// mill never reaches them. Each states its numbers and its source; an estimate says so.

// The board parts a printer's heaters need, found by role: the handshake with the board work (docs/printer.md gaps 5 and
// 10, lead-4). Each heater's switch is a logic-level N-MOSFET (low side); the bed's power comes in on its own plug.
// A heater's gate is driven by the MCU's 3.3 V GPIO, or by a gate driver (role heater-gate-driver, e.g. the spindle's
// SN74AHCT1G125 buffer on the logic 5 V) when the board has one: the MOSFET's RDS(on) must be specified at that drive.
export const PRINTER_ROLES = { hotendSwitch: "heater-hotend", bedSwitch: "heater-bed", bedPlug: "bed-power-plug", gateDriver: "heater-gate-driver" } as const
export const MCU_GATE_V = 3.3
export const DRIVER_GATE_V = 5

// The share of a part's continuous rating a heater may draw (estimate: a common derating for a part that runs warm for
// hours).
export const RATING_MARGIN = 0.7
// What a package can dissipate on a hobby board's copper without a heatsink, W: ESTIMATES (each maker's figure depends on
// the copper area; these are the usual 1 in² 2 oz figures, rounded down). Matched on the part's package or footprint.
export const PACKAGE_MAX_W: { match: RegExp; name: string; watts: number }[] = [
	{ match: /powerpak|dfn|pdfn|qfn|lfpak|so-?8-?fl|tdson|\bson-?8/i, name: "PowerPAK/DFN", watts: 2 },
	{ match: /to-?252|dpak/i, name: "TO-252 (DPAK)", watts: 2.5 },
	{ match: /so-?8|soic/i, name: "SOIC-8", watts: 1 },
]
// A heater switch's junction (estimate), when the catalog gives its RthJA: Tj = ambient + I²·RDS(on)·hot factor·RthJA,
// an enclosed printer's electronics at 40 °C, RDS(on) ~1.5× its 25 °C figure at Tj ~100 °C (the usual normalised-RDS(on)
// curve of a trench MOSFET), and a junction limit kept well under the 150 °C maximum for a part that runs for hours.
// Without RthJA the package bounds above are the fallback.
export const SWITCH_AMBIENT_C = 40
export const RDS_HOT_FACTOR = 1.5
export const SWITCH_TJ_MAX_C = 110
// The bed's heat-up (estimate): an aluminium plate of the bed's size, this thick, from the room's temperature; aluminium's
// density and specific heat (textbook figures for 6061: 2.70 g/cm³, ~900 J/kg·K); the heater losing this share of its power at the top temperature (losses linear in the
// temperature rise). Over the warning time it is a warning, never a block.
export const BED_PLATE_MM = 3
export const ALU_KG_MM3 = 2.7e-6
export const ALU_J_KGK = 900
export const ROOM_C = 20
export const BED_LOSS_AT_TOP = 0.5
export const BED_HEAT_WARN_S = 600
// The bed's moving mass besides its plate (estimate: the carriage plate, its wheels or bearings, the springs and the
// print sheet), kg, and the Y acceleration when the contract gives none (Marlin's usual default for a bed-slinger).
export const BED_CARRIAGE_KG = 0.5
export const PRINT_ACCEL_MM_S2 = 1000
// The thermistor's input (docs/printer.md gap 6): a 100 kΩ NTC, B 3950 (the brief's), on a 4.7 kΩ pull-up to 3.3 V,
// read by a 12-bit ADC (the STM32F411's). Counts per °C at the top temperature: under 1 is a violation (the firmware
// can't tell 1 °C apart), under 3 a warning (noise eats the resolution).
export const NTC_R25_OHM = 100_000
export const NTC_BETA = 3950
export const NTC_PULLUP_OHM = 4700
export const ADC_FULL_SCALE = 4095
export const ADC_MIN_COUNTS_PER_C = 1
export const ADC_WARN_COUNTS_PER_C = 3
// The hotend fan: on above this temperature at the latest (the brief: "whenever the hotend is hot"; docs/printer.md gap 7
// says 50 °C, Marlin's EXTRUDER_AUTO_FAN_TEMPERATURE default); over the limit is a violation.
export const HOTEND_FAN_ON_C = 50
export const HOTEND_FAN_MAX_C = 60

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d

// A part's catalog entry: the contract part's mpn in catalog/parts.json.
type BoardEntry = { mpn: string; role?: string; footprint?: string; package?: string; [k: string]: unknown }
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

// The thermistor named in the contract ("100k NTC 3950"): its R25 and B, or the brief's when the name gives none. R25 is
// at most three digits before the k ("3950K" is a B value, not 3.95 MΩ). Null for a sensor that isn't an NTC (a PT100 or
// PT1000, a thermocouple): its input is a different circuit, not modelled here.
export const NOT_NTC = /\bpt-?100|\bpt-?1000|thermocouple|type[- ]?k\b|max318/i
export function ntcOf(name: string): { r25: number; beta: number; assumed: boolean } | null {
	if (NOT_NTC.test(name)) return null
	const k = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*k(?!\d)/i.exec(name), b = /\bB?\s*(3\d{3}|4\d{3})\s*K?\b/.exec(name)
	return { r25: k ? Number(k[1]) * 1000 : NTC_R25_OHM, beta: b ? Number(b[1]) : NTC_BETA, assumed: !k || !b }
}
// ADC counts per °C at a temperature (the Beta model; the pull-up to the ADC's reference, so the reference cancels).
export function adcCountsPerC(tempC: number, ntc: { r25: number; beta: number } = { r25: NTC_R25_OHM, beta: NTC_BETA }, pullup = NTC_PULLUP_OHM): number {
	const T = tempC + 273.15
	const r = ntc.r25 * Math.exp(ntc.beta * (1 / T - 1 / 298.15))
	const dRdT = (r * ntc.beta) / T ** 2
	return (ADC_FULL_SCALE * pullup * dRdT) / (r + pullup) ** 2
}
// The bed's time from the room to its top temperature, s (estimate): m·c·dT/dt = P − k·(T − room), k set so the loss is
// BED_LOSS_AT_TOP of P at the top: t = (m·c / k)·ln(1 / (1 − loss)).
export function bedHeatUpS(bed: PrintSpec["bed"], topC: number): { s: number; massKg: number } {
	const massKg = bed.sizeMm[0] * bed.sizeMm[1] * BED_PLATE_MM * ALU_KG_MM3
	const rise = topC - ROOM_C
	if (rise <= 0) return { s: 0, massKg }
	const k = (BED_LOSS_AT_TOP * bed.watts) / rise
	return { s: ((massKg * ALU_J_KGK) / k) * Math.log(1 / (1 - BED_LOSS_AT_TOP)), massKg }
}
// A part's dissipation bound by its package, from the catalog's package or the footprint's name.
export function packageMaxW(entry: BoardEntry, footprint?: string): { name: string; watts: number } | null {
	for (const text of [entry.package, entry.footprint, footprint]) {
		const hit = typeof text === "string" ? PACKAGE_MAX_W.find((p) => p.match.test(text)) : undefined
		if (hit) return hit
	}
	return null
}

export function printChecks(values: Partial<ContractValues>, cat?: { mech: MechCatalog; boardParts?: unknown } | null): MechViolation[] {
	const m = values.cnc
	if (!m || !isPrint(m)) return []
	const p = m as PrintSpec
	const t = values.cncTargets && isPrint(values.cncTargets) ? (values.cncTargets as PrintTargets) : null
	const out: MechViolation[] = []
	const mech = (kind: MechViolation["kind"], message: string) => out.push({ kind, message, fields: ["cnc"], affects: ["mechanics"] })
	// A warning is reported and wakes nobody (as brief-quote's and library-check's): it never holds the design.
	const warn = (kind: MechViolation["kind"], message: string) => out.push({ kind, message, fields: ["cnc"], affects: [], severity: "warn" })

	// 1. Thermal runaway: Marlin's THERMAL_PROTECTION_HOTENDS and THERMAL_PROTECTION_BED are written from this field.
	const tr = p.safety?.thermalRunaway
	if (!(tr?.hotend === true && tr?.bed === true)) mech("print-safety", `thermal-runaway protection must be on for both heaters: set cnc.safety.thermalRunaway to {hotend: true, bed: true} (now ${tr ? `hotend ${tr.hotend}, bed ${tr.bed}` : "not set"}); the firmware cuts a heater whose temperature stops following its power, and no build may turn it off`)
	// 8. The hotend fan follows the hotend's temperature (Marlin's EXTRUDER_AUTO_FAN_TEMPERATURE).
	const fanC = p.safety?.hotendFanOnAboveC
	if (fanC !== undefined && fanC > HOTEND_FAN_ON_C && fanC <= HOTEND_FAN_MAX_C) warn("print-safety", `the hotend fan turns on at ${fanC} °C, over the ${HOTEND_FAN_ON_C} °C design value (Marlin's default) though within the ${HOTEND_FAN_MAX_C} °C limit (warning)`)
	if (fanC === undefined || fanC > HOTEND_FAN_MAX_C) mech("print-safety", `the hotend fan must turn on above the hotend's temperature, at ${HOTEND_FAN_ON_C} °C or lower: set cnc.safety.hotendFanOnAboveC (now ${fanC === undefined ? "not set" : `${fanC} °C, over the ${HOTEND_FAN_MAX_C} °C limit`}), or the heatsink heats up and the filament jams in the cold end`)

	// 7. The thermistors' resolution at each heater's top temperature.
	const hotC = Math.max(p.hotend.maxC, t?.hotendC ?? 0), bedC = Math.max(p.bed.maxC, t?.bedC ?? 0)
	for (const [name, therm, topC] of [["hotend", p.hotend.thermistor, hotC], ["bed", p.bed.thermistor, bedC]] as const) {
		const ntc = ntcOf(therm)
		if (!ntc) continue
		const cpc = adcCountsPerC(topC, ntc)
		const what = `the ${name}'s thermistor (${ntc.r25 / 1000} kΩ NTC, B ${ntc.beta}${ntc.assumed ? ": assumed, its name gives no R25 and B" : ""}) on a ${NTC_PULLUP_OHM / 1000} kΩ pull-up and a 12-bit ADC reads ${round(cpc)} counts per °C at ${topC} °C (Beta model, estimate)`
		if (cpc < ADC_MIN_COUNTS_PER_C) out.push({ kind: "print-thermal", message: `${what}: under ${ADC_MIN_COUNTS_PER_C}, so the firmware can't tell 1 °C apart there; a thermistor for high temperatures (a PT1000 or a 100 kΩ with a lower B) or a smaller pull-up`, fields: ["cnc"], affects: ["mechanics"] })
		else if (cpc < ADC_WARN_COUNTS_PER_C) warn("print-thermal", `${what}: under ${ADC_WARN_COUNTS_PER_C}, so a few counts of noise are a degree or more (warning)`)
	}

	// 5. The bed's heat-up time (a warning, never a block).
	const heat = bedHeatUpS(p.bed, bedC)
	if (heat.s > BED_HEAT_WARN_S) warn("print-thermal", `the ${p.bed.watts} W bed takes about ${round(heat.s / 60, 1)} min from ${ROOM_C} °C to ${bedC} °C (estimate: a ${p.bed.sizeMm[0]} × ${p.bed.sizeMm[1]} × ${BED_PLATE_MM} mm aluminium plate, ${round(heat.massKg)} kg, ${ALU_J_KGK} J/kg·K, ${BED_LOSS_AT_TOP * 100} % of its power lost at the top), over ${BED_HEAT_WARN_S / 60} min: more watts or a thinner plate (warning)`)

	// 6. The bed's moving mass against Y's acceleration and its motor's torque through the belt.
	const y = p.axes.find((a) => a.name === "y")
	const yMotor = y && cat ? cat.mech.steppers?.find((s) => s.mpn === y.motor) : undefined
	const screw = y?.screw && cat ? ((cat.mech.driveTrain ?? []).find((x) => x.mpn === y.screw) as unknown as { leadMm?: number } | undefined) : undefined
	const leadMm = y?.belt ? y.belt.pitchMm * y.belt.pulleyTeeth : screw?.leadMm
	if (y && yMotor && leadMm && t) {
		const accel = y.accelMmS2 ?? PRINT_ACCEL_MM_S2
		const kg = heat.massKg + BED_CARRIAGE_KG
		const forceN = kg * (accel / 1000)
		const eff = y.belt ? BELT_EFF : SCREW_EFF
		const needNm = (TORQUE_MARGIN * forceN * (leadMm / 1000)) / (2 * Math.PI * eff) / y.motors
		const rpm = t.rapidMmMin / leadMm
		const haveNm = pulloutAt(yMotor, rpm) * Math.min(1, (y.driver.currentA / yMotor.pulloutAt.peakA) * Math.SQRT2)
		const via = y.belt ? `its ${y.belt.pulleyTeeth}-tooth pulley (radius ${round(leadMm / (2 * Math.PI))} mm)` : `its ${leadMm} mm lead screw`
		if (haveNm < needNm) out.push({ kind: "cnc-axis", message: `the moving bed (${round(kg)} kg: the ${round(heat.massKg)} kg plate and a ${BED_CARRIAGE_KG} kg carriage, estimates) at ${accel} mm/s² on Y${y.accelMmS2 ? "" : " (the default; the contract gives none)"} needs ${needNm.toFixed(3)} N·m through ${via} (×${TORQUE_MARGIN}), but the Y motor ${yMotor.mpn} pulls ${haveNm.toFixed(3)} N·m at ${rpm.toFixed(0)} rpm and ${y.driver.currentA} A: a lower acceleration, more current, or a stronger motor`, fields: ["cnc"], affects: ["mechanics"] })
	}

	// 2 and 3. The heaters' switches and the bed's plug, by role, against their catalog ratings.
	if (!values.parts) return out
	const catalog = (cat?.boardParts ?? []) as BoardEntry[]
	const parts = values.parts
	const amps = (watts: number, volts: number) => watts / volts
	const heaters: [string, string, number, number][] = [
		[PRINTER_ROLES.hotendSwitch, "hotend", p.hotend.watts, m.input.volts],
		[PRINTER_ROLES.bedSwitch, "bed", p.bed.watts, p.bed.volts],
	]
	const board = (message: string) => out.push({ kind: "print-heater", message, fields: ["parts"], affects: ["parts"] })
	// A part pin's net: the contract part's nets, else a fixed net in its catalog entry ("$…" context nets aren't
	// traceable here); "@" (a named net) dropped, so "@BED_N" and "BED_N" are one net.
	const entryOf = (x: { mpn: string }) => catalog.find((e) => e.mpn === x.mpn)
	const netOf = (x: { mpn: string; nets?: Record<string, string> }, pin: string): string | undefined => {
		const fixed = (entryOf(x)?.nets as Record<string, unknown> | undefined)?.[pin]
		const n = x.nets?.[pin] ?? (typeof fixed === "string" && !fixed.startsWith("$") ? fixed : undefined)
		return n?.replace(/^@/, "")
	}
	const pinNets = (x: { mpn: string; pins: string[]; nets?: Record<string, string> }, re: RegExp) => new Set(x.pins.filter((pin) => re.test(pin)).map((pin) => netOf(x, pin)).filter((n): n is string => Boolean(n)))
	// What a gate driver's output reaches: its Y's net, or the net its catalog support puts behind Y (the gate resistor).
	const driverReach = (d: Part) => {
		const support = (entryOf(d)?.support ?? []) as { a?: string; b?: string }[]
		return new Set([netOf(d, "Y"), ...support.filter((e) => e.a === "Y" && typeof e.b === "string").map((e) => e.b!)].filter((n): n is string => Boolean(n)).map((n) => n.replace(/^@/, "")))
	}
	for (const [role, name, watts, volts] of heaters) {
		const I = amps(watts, volts)
		const part = parts.find((x) => x.role === role)
		if (!part) { board(`the printer's board is missing the ${name} heater's switch (role ${role}): a logic-level N-MOSFET on the low side of the ${watts} W ${name} heater (${round(I)} A at ${volts} V), rated for at least ${round(I / RATING_MARGIN)} A continuous`); continue }
		const entry = catalog.find((x) => x.mpn === part.mpn)
		const ratedA = num(entry?.idA) ?? num(entry?.contA)
		const rdsOhm = num(entry?.rdsOnMohm) !== undefined ? num(entry?.rdsOnMohm)! / 1000 : num(entry?.rdsOnOhm)
		if (!entry || ratedA === undefined || rdsOhm === undefined) { board(`the ${name} heater's switch ${part.ref} (${part.mpn}, role ${role}) has no ${!entry ? "catalog entry" : ratedA === undefined ? "continuous current rating (idA)" : "RDS(on) (rdsOnMohm)"} in catalog/parts.json, so its ${round(I)} A can't be checked: add the datasheet's figure`); continue }
		if (I > RATING_MARGIN * ratedA) board(`the ${name} heater draws ${round(I)} A (${watts} W / ${volts} V), over ${RATING_MARGIN * 100} % of ${part.ref} ${part.mpn}'s ${ratedA} A continuous (${round(RATING_MARGIN * ratedA)} A): a MOSFET rated ${round(I / RATING_MARGIN)} A or more`)
		// The gate drive: the MCU's GPIO, or the gate driver's output when the board has one (its catalog gateDriveV, or
		// the logic 5 V). The RDS(on) figure must be specified at or under it.
		// A gate driver counts for this switch only when its output reaches the switch's gate net; otherwise the gate is
		// taken as driven by an MCU GPIO.
		const gates = pinNets(part, /^G$/)
		const gd = parts.find((x) => x.role === PRINTER_ROLES.gateDriver && [...driverReach(x)].some((n) => gates.has(n)))
		const driveV = gd ? (num(catalog.find((x) => x.mpn === gd.mpn)?.gateDriveV) ?? DRIVER_GATE_V) : MCU_GATE_V
		const atV = num(entry.rdsOnAtVgs) === undefined ? undefined : Math.abs(num(entry.rdsOnAtVgs)!)
		const drive = gd ? `the ${driveV} V gate driver ${gd.ref}` : `the MCU's ${driveV} V GPIO`
		if (atV === undefined) { board(`the ${name} heater's switch ${part.ref} (${part.mpn}) has no gate voltage for its RDS(on) (rdsOnAtVgs) in catalog/parts.json, so it can't be shown to switch fully on from ${drive}: add the datasheet's figure`); continue }
		if (atV > driveV + 1e-9) { board(`the ${name} heater's switch ${part.ref} (${part.mpn}) is not specified at ${driveV} V gate drive: its RDS(on) is given at ${atV} V, and its gate is driven by ${drive}. A MOSFET specified at ${driveV} V or lower (logic level), or a gate driver (role ${PRINTER_ROLES.gateDriver}) to lift the gate`); continue }
		const hotOhm = rdsOhm * RDS_HOT_FACTOR
		const lossW = I ** 2 * hotOhm
		const loss = `${round(lossW)} W (${round(I)} A² × ${round(rdsOhm * 1000, 1)} mΩ × ${RDS_HOT_FACTOR} hot, estimate)`
		const rth = num(entry.rthJaCW)
		if (rth !== undefined) {
			const tj = SWITCH_AMBIENT_C + lossW * rth
			if (tj > SWITCH_TJ_MAX_C) board(`the ${name} heater's switch ${part.ref} (${part.mpn}) dissipates ${loss}: at its ${rth} °C/W RthJA (catalog) its junction reaches about ${Math.round(tj)} °C from ${SWITCH_AMBIENT_C} °C ambient (estimate), over ${SWITCH_TJ_MAX_C} °C for hours of printing: a lower RDS(on) or a package that sheds more heat`)
			continue
		}
		const pkg = packageMaxW(entry, part.footprint)
		if (!pkg) board(`the ${name} heater's switch ${part.ref} (${part.mpn}) dissipates ${loss}, but the catalog has no RthJA (rthJaCW) for it and its package (footprint ${part.footprint}) has no dissipation bound here (SOIC-8, PowerPAK/DFN, TO-252): add its RthJA or name its package`)
		else if (lossW > pkg.watts) board(`the ${name} heater's switch ${part.ref} (${part.mpn}) dissipates ${loss}, over the ~${pkg.watts} W a ${pkg.name} sheds on the board (estimate; the package bound, as the catalog has no RthJA for it): a lower RDS(on) or a bigger package`)
	}
	const bedI = amps(p.bed.watts, p.bed.volts)
	const plug = parts.find((x) => x.role === PRINTER_ROLES.bedPlug)
	if (!plug) board(`the printer's board is missing the bed's power plug (role ${PRINTER_ROLES.bedPlug}): a connector for the ${p.bed.watts} W bed's ${round(bedI)} A at ${p.bed.volts} V, rated for at least ${round(bedI / RATING_MARGIN)} A`)
	else {
		// Per contact: the catalog's ratedAPerContact, or a two-pin plug's ratedA (its one contact a side), times the
		// contacts a side the bed's current flows on. The bed is switched on its low side, so its supply side is the plug's
		// pins on the bed's supply rail (the rail at the bed's volts, or VMOT_SW behind an e-stop switch) and its return
		// side the plug's pins on the heater-bed MOSFET's drain net. Either side untraced: one pair, said so.
		const entry = entryOf(plug)
		const perA = num(entry?.ratedAPerContact) ?? (plug.pins.length <= 2 ? num(entry?.ratedA) : undefined)
		const rail = (values.rails ?? []).find((r) => Math.abs(r.voltageV - p.bed.volts) < 0.5)
		const supplyNets = new Set(rail ? [rail.name, `V${rail.name}`, "VMOT_SW"] : [])
		const fet = parts.find((x) => x.role === PRINTER_ROLES.bedSwitch)
		const drains = fet ? pinNets(fet, /^D(_\d+)?$/) : new Set<string>()
		const on = (nets: Set<string>) => plug.pins.filter((pin) => { const n = netOf(plug, pin); return n !== undefined && nets.has(n) }).length
		const plus = on(supplyNets), minus = on(drains)
		const traced = plus > 0 && minus > 0
		const pairs = traced ? Math.min(plus, minus) : 1
		const why = !rail ? `no ${p.bed.volts} V rail` : !fet ? "no heater-bed MOSFET yet" : !drains.size ? `${fet.ref}'s drain net isn't known` : plus === 0 ? `none of its pins is on the ${rail.name} rail` : `none of its pins is on ${fet.ref}'s drain net (${[...drains].join(", ")})`
		const used = traced ? `${plus} supply and ${minus} return contact${minus > 1 ? "s" : ""} (its nets), so ${pairs} a side` : `one contact a side (assumed: ${why})`
		if (perA === undefined) board(`the bed's power plug ${plug.ref} (${plug.mpn}) has no per-contact current rating (ratedAPerContact${plug.pins.length <= 2 ? " or ratedA" : ""}) in catalog/parts.json: the bed's ${round(bedI)} A against an unknown rating; add the datasheet's figure`)
		else if (bedI > RATING_MARGIN * perA * pairs) board(`the bed draws ${round(bedI)} A (${p.bed.watts} W / ${p.bed.volts} V) through ${used} of ${plug.ref} ${plug.mpn}, rated ${perA} A per contact: over ${RATING_MARGIN * 100} % of ${perA * pairs} A (${round(RATING_MARGIN * perA * pairs)} A). More contacts in parallel, or a plug rated ${round(bedI / RATING_MARGIN)} A per contact`)
	}
	return out
}
