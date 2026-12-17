// The board manifest (engineer, 13 Nov 2026): bench.json, written with every design, so a person or a bench tool can
// bring the board up without asking anyone: the target chip and how to flash it, each rail's expected voltage and
// current, each bottom pad's net and place, each signal's pin, the I2C devices that should answer, and the bring-up
// steps in a safe order. Plain JSON in an open schema ("bringup-bench/1"): any tool may read it, ours included
// (the hw_agent board manifest has the same parts). bringup.md is the same, for a person.
import { PRODUCT } from "../brand/names.js"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { bringupPads, debugPort, netName, padNumberOf, recoveryPads, TC2030, testPoints, type TestPoint } from "../codegen/circuit.ts"
import { mcuProfileOf } from "../mcu/profile.ts"
import { envFor } from "../mcu/firmware.ts"
import { loadCatalog } from "../tools/parts-search.ts"
import type { ContractSnapshot } from "./types.ts"

export interface BenchPad {
	ref: string
	net: string
	kind: "bringup" | "recovery" | "test"
	side: "bottom"
	// From the board's bottom-left corner, top view.
	xMm: number
	yMm: number
}

export interface BenchStep {
	id: string
	what: string
	pass: string
	pad?: string
}

export interface BenchManifest {
	schema: "bringup-bench/1"
	board: { summary: string; revision: number; widthMm: number; heightMm: number }
	target: { mcu: string; family: string | null; programming: string | null; flash: string; console: string; boot: { pin: string; level: "low" | "high" } | null }
	rails: { name: string; net: string; expectV: number; tolV: number; maxMa: number; averageMa: number | null; pad: string | null }[]
	pads: BenchPad[]
	signals: { net: string; gpio: number; part: string; role: string | null; pad: string | null }[]
	expect: { i2c: { ref: string; mpn: string; address: string }[] }
	// The debug footprint on the underside (codegen/circuit.ts debugPort): its centre, and what each pin carries
	// (net null: unconnected, or straight to an MCU pad that has no net, named in pad).
	debug: { footprint: string; standard: string; side: "bottom"; xMm: number; yMm: number; rotation: number; pins: { pin: number; name: string; net: string | null; pad: string | null }[] } | null
	bringup: BenchStep[]
}

// A linear regulator's output tolerance: the RT9080's is ±2 %, the usual LDO's ±1-3 %; ±3 % covers them (assumption,
// not one datasheet's number). A battery rail is judged by its range instead.
const RAIL_TOL = 0.03
const catalog = loadCatalog(resolve(import.meta.dirname, "../.."))
const hex = (a: number) => `0x${a.toString(16).padStart(2, "0")}`
// The bought modules a board cables to (catalog/mechanics.json sensors): a breakout's own I2C address.
const MECH_SENSORS = (JSON.parse(readFileSync(resolve(import.meta.dirname, "../../catalog/mechanics.json"), "utf8")) as { sensors?: { mpn: string; chip?: string; i2cAddress?: number }[] }).sensors ?? []

export function benchPads(s: ContractSnapshot): BenchPad[] {
	const tag = (kind: BenchPad["kind"]) => (p: TestPoint): BenchPad => ({ ref: p.ref, net: p.net, kind, side: "bottom", xMm: p.xMm, yMm: p.yMm })
	return [...testPoints(s).placed.map(tag("test")), ...recoveryPads(s).placed.map(tag("recovery")), ...bringupPads(s).placed.map(tag("bringup"))]
}

// board: the built board, when there is one: a debug footprint it was built without (debugPortDropped) isn't listed.
// firmwareEnvs: the build environments of the design's own firmware (its platformio.ini), when it has been written.
export function benchManifest(s: ContractSnapshot, board?: { debugPortDropped?: string } | null, firmwareEnvs: string[] = [], firmwareDir = "firmware"): BenchManifest | null {
	const { outline, parts = [], pins = [], rails = [], requirements } = s.values
	if (!outline) return null
	const prof = mcuProfileOf(parts)
	const mcu = parts.find((p) => p.role === "mcu")
	const pads = benchPads(s)
	const padOn = (...nets: string[]) => pads.find((p) => nets.includes(p.net))?.ref ?? null
	const env = prof ? envFor(prof) : null
	const usbConsole = prof?.programming.method === "usb-serial-jtag" || prof?.programming.method === "uf2"
	const target: BenchManifest["target"] = {
		mcu: mcu?.mpn ?? "unknown",
		family: prof?.family ?? null,
		programming: prof?.programming.method ?? null,
		flash: `pio run -d ${firmwareDir}${env ? ` -e ${env}` : ""} -t upload`,
		console: usbConsole ? "USB serial (CDC) on the board's USB-C" : prof?.console ? `${prof.console.instance} on ${prof.console.tx} (TX), ${prof.console.rx} (RX)` : "none known",
		boot: prof?.boot.pin && prof.boot.level ? { pin: prof.boot.pin, level: prof.boot.level } : null,
	}
	const railRows: BenchManifest["rails"] = rails.map((r) => ({
		name: r.name,
		net: netName(r.name),
		expectV: r.voltageV,
		tolV: +(r.voltageV * RAIL_TOL).toFixed(3),
		maxMa: r.loadMa,
		averageMa: r.averageMa ?? null,
		pad: padOn(netName(r.name), r.name),
	}))
	const signals = pins.map((p) => ({ net: p.signal, gpio: p.gpio, part: `${p.partRef}.${p.partPin}`, role: parts.find((x) => x.ref === p.partRef)?.role ?? null, pad: padOn(p.signal) }))
	const i2c = parts.flatMap((p) => {
		const a = (catalog.find((c) => c.mpn.toUpperCase() === p.mpn.toUpperCase()) as { i2cAddress?: number } | undefined)?.i2cAddress
		return a === undefined ? [] : [{ ref: p.ref, mpn: p.mpn, address: hex(a) }]
	})
	const gnd = padOn("GND")
	const battery = parts.some((p) => p.role === "battery")
	// With the battery unplugged its rail isn't driven (or only by a charger with no cell, which reads nothing useful): it
	// is checked in the battery steps, not with the USB rails (rover-1 walk, 8 Dec 2026: "VBAT 3.59–3.81 V" on USB alone).
	const batteryRail = (name: string) => battery && /^V?BAT/i.test(name)
	const steps: BenchStep[] = [
		{ id: "look", what: "look the board over: every part placed, the right way round (pin 1, the LEDs, the USB-C shell soldered)", pass: "nothing missing, bridged or tombstoned" },
		...railRows.map((r) => ({ id: `short-${r.name}`, what: `unpowered: resistance from ${r.name} to GND`, pass: "more than 100 Ω (a short reads near 0)", pad: r.pad ?? undefined })),
	]
	// One "short" step id for the order: the first rail's, renamed, so tools can find it.
	if (steps[1]) steps[1] = { ...steps[1], id: "short" }
	else steps.push({ id: "short", what: "unpowered: resistance from the supply to GND", pass: "more than 100 Ω" })
	steps.push({ id: "power", what: `power from USB through a current-limited supply or a USB meter${battery ? ", battery unplugged" : ""}`, pass: `under ${Math.max(50, Math.round(railRows.reduce((a, r) => a + r.maxMa, 0) / 4))} mA before any firmware runs; nothing warm` })
	for (const r of railRows.filter((x) => !batteryRail(x.name))) steps.push({ id: `rail-${r.name}`, what: `${r.name} rail${gnd ? ` (ground on ${gnd})` : ""}`, pass: `${(r.expectV - r.tolV).toFixed(2)}–${(r.expectV + r.tolV).toFixed(2)} V`, pad: r.pad ?? undefined })
	// Where the boot strap can be reached: a pad on its own net, or on the signal its GPIO carries (the rover's GPIO9 is
	// I2C_SCL, on TP5: rover-1 walk, 8 Dec 2026), else the recovery pads.
	const bootGpio = Number(/(\d+)$/.exec(target.boot?.pin ?? "")?.[1])
	const bootSignal = signals.find((x) => x.gpio === bootGpio && Number.isInteger(bootGpio))
	const bootPad = padOn(target.boot?.pin ?? "", "BOOT") ?? (bootSignal?.pad ? `${bootSignal.pad}, ${bootSignal.net}` : null)
	// A strap shared with the I2C bus: a target cut off mid-read can hold SDA low until it sees 9 clocks, which no reset
	// clears; only taking all power away does (cad, 8 Dec 2026).
	const busStrap = /I2C/i.test(bootSignal?.net ?? "") && i2c.length ? `; if download boot still won't start, unplug USB${battery ? " and the battery" : ""}, then try again` : ""
	const bootWhere = (bootPad ? ` (on ${bootPad})` : pads.some((p) => p.kind === "recovery") ? " (short the recovery pads)" : "") + busStrap
	steps.push({ id: "flash", what: `flash the product firmware: ${target.flash}`, pass: `the upload verifies${target.boot ? `; if the chip doesn't answer, hold ${target.boot.pin} ${target.boot.level} at reset${bootWhere}` : ""}` })
	const dp = board?.debugPortDropped ? null : debugPort(s).placed
	const debug: BenchManifest["debug"] = dp && {
		footprint: TC2030.footprint,
		standard: dp.pinout.standard,
		side: "bottom",
		xMm: dp.xMm,
		yMm: dp.yMm,
		rotation: dp.rotation,
		pins: dp.pads.map((p) => ({ pin: p.pin, name: p.name, net: p.end && "net" in p.end ? p.end.net : null, pad: p.end && "pin" in p.end ? `${p.end.ref}.${p.end.pin}` : null })),
	}
	// esptool enters the downloader on its own only when the cable's BOOT pin reaches the chip's boot strap.
	const bootWired = Boolean(debug?.pins.find((p) => p.name === "BOOT" && (p.net || p.pad)))
	const uart = `, UART download: 3V3, TXD0, EN, RXD0, GND, BOOT; ${bootWired ? "esptool resets and enters the downloader on its own" : `BOOT isn't wired on this board, so esptool can reset the chip but not pick the downloader: hold ${target.boot ? `${target.boot.pin} ${target.boot.level}` : "the boot pin"} at reset`}`
	if (debug) steps.push({ id: "debug-cable", what: `optional: a ${TC2030.footprint} cable on JD1 (underside${debug.standard === "tc2030-swd" ? ", SWD: any CMSIS-DAP or ST-LINK probe" : uart})`, pass: debug.standard === "tc2030-swd" ? "the probe reads the chip's ID" : "esptool reads the chip's MAC" })
	steps.push({ id: "console", what: `open the console: ${target.console}`, pass: "the firmware prints its start-up lines" })
	// A bought breakout cabled to a board connector (mechanics.sensor) answers on the same bus once plugged in: scanned
	// bare first, then with it (rover-1 walk: the VL53L0X on JT1 had no step and the scan said "nowhere else").
	const cabled = s.values.mechanics?.sensor
	const module = cabled && MECH_SENSORS.find((m) => m.mpn === cabled.module)
	const moduleAt = module?.i2cAddress === undefined ? null : hex(module.i2cAddress)
	if (i2c.length) steps.push({ id: "i2c-scan", what: `scan the I2C bus${cabled ? `, nothing plugged into ${cabled.connector}` : ""}`, pass: `answers at ${i2c.map((d) => `${d.address} (${d.ref} ${d.mpn})`).join(", ")} and nowhere else` })
	if (cabled && moduleAt) steps.push({ id: "i2c-module", what: `power off, plug the ${cabled.module} into ${cabled.connector}, power on and scan again`, pass: `${moduleAt} (${module!.chip ?? cabled.module}) answers too; nothing else changes` })
	for (const sg of signals.filter((x) => x.role === "led")) steps.push({ id: `led-${sg.net}`, what: `${sg.net} lights ${sg.part.split(".")[0]}`, pass: "it blinks as the firmware says", pad: sg.pad ?? undefined })
	if (battery) {
		// Before the pack goes in: its plug against the board's, with a meter (packs with the same plug disagree on which
		// side is +; rover-1 walk, 8 Dec 2026). The catalog's own polarity note when it has one (the XT60's).
		const plug = parts.find((p) => p.role === "battery")!
		const entry = catalog.find((c) => c.mpn.toUpperCase() === plug.mpn.toUpperCase()) as { unverified?: Record<string, string> } | undefined
		// The pads from the design's own part, by codegen's rule (circuit.ts padNumberOf), never fixed text: an XT60's VBAT
		// is its pad 2, a JST PH's its pad 1. No number when the rule doesn't give one.
		const vbatPin = padNumberOf(plug, "VBAT"), gndPin = padNumberOf(plug, "GND")
		const note = entry?.unverified?.polarity ? `; ${plug.ref} ${plug.mpn}'s polarity is ${entry.unverified.polarity}` : ""
		steps.push({
			id: "battery-polarity",
			what: `battery still unplugged: put a meter on the battery's own plug, red probe on the contact that meets ${plug.ref}${vbatPin ? ` pin ${vbatPin}` : "'s +"} (VBAT), black on the one that meets ${gndPin ? `pin ${gndPin}` : "its −"} (GND); hold the plug beside ${plug.ref} the way it goes in to see which contact meets which pin${note}`,
			pass: "a positive reading, the pack's voltage; a negative one means this pack is wired the other way round: don't plug it in",
		})
		const charger = parts.some((p) => p.role === "charger")
		steps.push({ id: "battery", what: `plug the battery in${charger ? ", USB still in" : ""}`, pass: charger ? "the charge light comes on; VBAT rises toward 4.2 V" : "VBAT reads the pack's voltage, as on its plug", pad: padOn("VBAT") ?? undefined })
	}
	// The motors, from the firmware's own bench build when it has one (templates/fw-rover bench_motor, docs/bench-motor.md):
	// a board with a motor driver otherwise reached a first drive with no step that turns a wheel (rover-1 walk).
	const driver = parts.find((p) => p.role === "motor-driver")
	if (driver && firmwareEnvs.includes("bench_motor")) steps.push({
		id: "motor",
		what: `wheels off the table${battery ? ", battery in" : ""}: flash the motor bench test, pio run -d ${firmwareDir} -e bench_motor -t upload, and open the console; it first runs each motor forward, then back (D lines), then steps ${driver.ref}'s first motor through duty 0.2 to 1.0`,
		pass: "on each D line the named wheel turns, and on fwd each wheel turns the way that drives the robot forward (if one turns backwards, swap its motor leads); then that wheel turns faster at each step and the console prints a B line per step, then B end; flash the product firmware again after",
	})
	return {
		schema: "bringup-bench/1",
		board: { summary: requirements?.summary ?? "", revision: s.revision, widthMm: outline.widthMm, heightMm: outline.heightMm },
		target,
		rails: railRows,
		pads,
		signals,
		expect: { i2c },
		debug,
		bringup: steps,
	}
}

export function bringupMarkdown(m: BenchManifest): string {
	return [
		`# Bring-up, design revision ${m.board.revision}`,
		"",
		`${m.board.summary} · ${m.board.widthMm}×${m.board.heightMm} mm · ${m.target.mcu}. Generated by ${PRODUCT} from the design; bench.json has the same, for tools.`,
		"",
		"## Pads (bottom side, from the board's bottom-left corner, top view)",
		"",
		"| Pad | Net | Kind | x mm | y mm |",
		"| --- | --- | --- | --- | --- |",
		...m.pads.map((p) => `| ${p.ref} | ${p.net} | ${p.kind} | ${p.xMm} | ${p.yMm} |`),
		"",
		...(m.debug ? [`## Debug footprint: ${m.debug.footprint}, ${m.debug.standard}`, "", `Underside, centred at x ${m.debug.xMm} mm, y ${m.debug.yMm} mm${m.debug.rotation ? `, turned ${m.debug.rotation}°` : ""}. Nothing is fitted: the cable's pins press on bare pads.`, "", "| Pin | Name | Net | Pad |", "| --- | --- | --- | --- |", ...m.debug.pins.map((p) => `| ${p.pin} | ${p.name} | ${p.net ?? ""} | ${p.pad ?? (p.net ? "" : "not connected")} |`), ""] : []),
		"## Steps",
		"",
		"| # | What | Pass | Pad |",
		"| --- | --- | --- | --- |",
		...m.bringup.map((x, i) => `| ${i + 1} | ${x.what} | ${x.pass} | ${x.pad ?? ""} |`),
		"",
		`Rail tolerance is ±${RAIL_TOL * 100} % (a typical regulator's, an assumption). Flash: \`${m.target.flash}\`. Console: ${m.target.console}.`,
		"",
	].join("\n")
}
