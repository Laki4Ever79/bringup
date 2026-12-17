// The board manifest (engineer, 13 Nov 2026, "do B"): every design writes bench.json, what a person or a bench tool
// needs to bring the board up without asking: the target and how to flash it, each rail's expected voltage and current,
// each pad's net and place, each signal's pin, the I2C addresses that should answer, and the bring-up steps in order.
import { test } from "node:test"
import assert from "node:assert/strict"
import { benchManifest, bringupMarkdown } from "../src/contract/manifest.ts"
import { bringupPads, recoveryPads } from "../src/codegen/circuit.ts"
import { LOGGER_DESIGN, STM32_LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { fixtureContract } from "./fixture.ts"

const design = (d: typeof LOGGER_DESIGN) => {
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(d) }
	return s
}

test("the manifest names the target, how it is flashed, and where its console is", () => {
	const m = benchManifest(design(LOGGER_DESIGN))!
	assert.equal(m.schema, "bringup-bench/1")
	assert.equal(m.target.mcu, "ESP32-C3-MINI-1")
	assert.equal(m.target.programming, "usb-serial-jtag")
	assert.match(m.target.flash, /pio run .* -t upload/)
	assert.deepEqual(m.target.boot, { pin: "GPIO9", level: "low" })
	const st = benchManifest(design(STM32_LOGGER_DESIGN))!
	assert.equal(st.target.programming, "swd")
})

test("each rail has its expected voltage, tolerance and current, and the pad to measure it on", () => {
	const s = design(LOGGER_DESIGN)
	const m = benchManifest(s)!
	const r = m.rails.find((x) => x.name === "3V3")!
	assert.equal(r.expectV, 3.3)
	assert.ok(r.tolV > 0 && r.tolV <= 0.15)
	assert.equal(r.maxMa, LOGGER_DESIGN.rails[0].loadMa)
	assert.equal(r.pad, bringupPads(s).placed.find((p) => p.net === "V3V3")?.ref)
})

test("every bottom pad is listed with its net, kind and place; signals with their pin and part", () => {
	const s = design(LOGGER_DESIGN)
	const m = benchManifest(s)!
	const all = [...recoveryPads(s).placed, ...bringupPads(s).placed]
	assert.equal(m.pads.length, all.length)
	assert.ok(m.pads.some((p) => p.kind === "recovery" && p.net === "GND"))
	assert.ok(m.pads.every((p) => p.side === "bottom" && p.xMm > 0 && p.yMm > 0))
	const sda = m.signals.find((x) => x.net === "I2C_SDA")!
	assert.equal(sda.gpio, 8)
	assert.equal(sda.part, "U2.SDA")
})

test("the I2C devices that should answer, from the catalog, and the bring-up steps in a safe order", () => {
	const m = benchManifest(design(LOGGER_DESIGN))!
	assert.deepEqual(m.expect.i2c, [{ ref: "U2", mpn: "AHT20", address: "0x38" }])
	const ids = m.bringup.map((x) => x.id)
	// No power before the rails are checked for a short; flashing only after the rails are right.
	assert.ok(ids.indexOf("short") < ids.indexOf("power"))
	assert.ok(ids.indexOf("rail-3V3") < ids.indexOf("flash"))
	assert.ok(ids.indexOf("flash") < ids.indexOf("i2c-scan"))
	const md = bringupMarkdown(m)
	assert.match(md, /# Bring-up/)
	assert.match(md, /0x38/)
	assert.match(md, /\| TP\d \| V3V3 \|/)
})

test("no outline, no manifest", () => {
	const s = fixtureContract()
	delete s.values.outline
	assert.equal(benchManifest(s), null)
})

// The rover-1 walk, 8 Dec 2026: the battery went in with no check of its lead; VBAT was "measured" on USB alone (the
// charger with no cell); the Tag-Connect step promised an automatic downloader with its BOOT pin unwired.
test("a battery design: the pack's polarity is checked with a meter before it goes in, and VBAT isn't a USB rail check", () => {
	const m = benchManifest(design(LOGGER_DESIGN))!
	const ids = m.bringup.map((s) => s.id)
	assert.ok(!ids.includes("rail-VBAT"), ids.join(" "))
	const pol = m.bringup.find((s) => s.id === "battery-polarity")!
	assert.ok(ids.indexOf("battery-polarity") === ids.indexOf("battery") - 1, "right before the battery goes in")
	assert.match(pol.what, /J2 pin 1 \(VBAT\).*pin 2 \(GND\)/)
	assert.match(pol.pass, /negative .* don't plug it in/)
	const md = bringupMarkdown(m)
	assert.match(md, /battery still unplugged: put a meter/)
	const dbg = m.bringup.find((s) => s.id === "debug-cable")
	if (dbg && m.debug?.standard !== "tc2030-swd") {
		const boot = m.debug!.pins.find((p) => p.name === "BOOT")
		assert.equal(/enters the downloader on its own/.test(dbg.what), Boolean(boot?.net || boot?.pad))
	}
})

// lead-2, 8 Dec: the polarity step's pin numbers come from the design's own part by codegen's pad rule, never fixed
// text. cc-rover-9's built board: J2 S2B-PH pad 1 is VBAT (the square pad), pad 2 GND. The XT60's VBAT is pad 2.
test("the battery-polarity step names each plug's own VBAT and GND pads: JST PH pad 1, XT60 pad 2", () => {
	const jst = benchManifest(design(LOGGER_DESIGN))!.bringup.find((x) => x.id === "battery-polarity")!
	assert.match(jst.what, /meets J2 pin 1 \(VBAT\), black on the one that meets pin 2 \(GND\)/)
	const d = structuredClone(LOGGER_DESIGN)
	const j2 = d.parts.find((p) => p.ref === "J2")!
	Object.assign(j2, { mpn: "XT60PW-M", lcsc: "C98732", footprint: "xt60pw_m", pins: ["GND", "VBAT"] })
	const xt = benchManifest(design(d))!.bringup.find((x) => x.id === "battery-polarity")!
	assert.match(xt.what, /meets J2 pin 2 \(VBAT\), black on the one that meets pin 1 \(GND\)/)
	assert.match(xt.what, /polarity is from the maker's catalogue drawing .*moulded \+/, "the catalog's own polarity note")
	// A plug whose pads the rule can't number: no number at all, never a guessed one.
	Object.assign(j2, { pins: ["VBAT", "VBAT", "GND"] })
	const odd = benchManifest(design(d))!.bringup.find((x) => x.id === "battery-polarity")!
	assert.doesNotMatch(odd.what, /pin \d \(VBAT\)/)
	assert.match(odd.what, /J2's \+ \(VBAT\)/)
})

// The rover-1 walk (lead-2 8 Dec): the steps come from the design's own data, not rover text. The boot strap's pad is
// the pad on the signal its GPIO carries (GPIO9 is I2C_SCL here); a breakout cabled to a board connector gets its own
// scan step at its catalog address; a motor driver gets the firmware's bench_motor build when the firmware has it.
test("the boot hint names the pad its GPIO's signal is on", () => {
	const m = benchManifest(design(LOGGER_DESIGN))!
	const scl = m.pads.find((p) => p.net === "I2C_SCL")
	const flash = m.bringup.find((x) => x.id === "flash")!
	assert.ok(scl, "the logger has a bring-up pad on I2C_SCL")
	assert.match(flash.pass, new RegExp(`hold GPIO9 low at reset \\(on ${scl.ref}, I2C_SCL\\)`))
	// The strap shares the I2C bus: a stuck target needs all power off, not a reset (cad).
	assert.match(flash.pass, /if download boot still won't start, unplug USB and the battery, then try again$/)
})

test("a breakout cabled to a board connector: the bare scan first, then a scan with it plugged in at its own address", () => {
	const d = { ...structuredClone(LOGGER_DESIGN), parts: [...structuredClone(LOGGER_DESIGN.parts), { ref: "JT1", role: "connector", mpn: "SM04B-SRSS-TB(LF)(SN)", lcsc: "C160404", footprint: "jst4_sh", pins: ["GND", "VCC", "IO1", "IO2"] }] }
	const s = design(d as typeof LOGGER_DESIGN)
	s.values.mechanics = { sensor: { module: "ADAFRUIT-3317 VL53L0X breakout (STEMMA QT)", at: { xMm: 0, yMm: 0, zMm: 0 }, connector: "JT1" } } as never
	const steps = benchManifest(s)!.bringup
	const ids = steps.map((x) => x.id)
	assert.match(steps.find((x) => x.id === "i2c-scan")!.what, /nothing plugged into JT1/)
	const mod = steps.find((x) => x.id === "i2c-module")!
	assert.equal(ids.indexOf("i2c-module"), ids.indexOf("i2c-scan") + 1)
	assert.match(mod.what, /plug the ADAFRUIT-3317 VL53L0X breakout \(STEMMA QT\) into JT1/)
	assert.match(mod.pass, /^0x29 \(VL53L0X\) answers too/)
	assert.ok(!benchManifest(design(LOGGER_DESIGN))!.bringup.some((x) => x.id === "i2c-module"), "none without a cabled module")
})

test("a motor driver gets the firmware's motor bench step, only when the firmware has that build", () => {
	const d = { ...structuredClone(LOGGER_DESIGN), parts: [...structuredClone(LOGGER_DESIGN.parts), { ref: "U5", role: "motor-driver", mpn: "DRV8833PWPR", lcsc: "C50506", footprint: "htssop16", pins: ["AOUT1"] }] }
	const s = design(d as typeof LOGGER_DESIGN)
	const steps = benchManifest(s, null, ["esp32c3", "native", "bench_motor"])!.bringup
	const motor = steps.find((x) => x.id === "motor")!
	assert.match(motor.what, /pio run -d firmware -e bench_motor -t upload/)
	assert.match(motor.what, /U5's first motor/)
	assert.equal(steps.at(-1)!.id, "motor", "last, after the battery")
	assert.ok(!benchManifest(s, null, ["esp32c3"])!.bringup.some((x) => x.id === "motor"), "no bench build, no step")
})

// The build kit and a run keep the firmware in firmware/rev-N (rover-1 kit walk, 8 Dec 2026): bringup.md's commands
// said `-d firmware`, which has no platformio.ini there, while the kit's README said firmware/rev-13.
test("bringup.md's firmware commands name the folder the firmware is in", () => {
	const d = { ...structuredClone(LOGGER_DESIGN), parts: [...structuredClone(LOGGER_DESIGN.parts), { ref: "U5", role: "motor-driver", mpn: "DRV8833PWPR", lcsc: "C50506", footprint: "htssop16", pins: ["AOUT1"] }] }
	const m = benchManifest(design(d as typeof LOGGER_DESIGN), null, ["esp32c3", "bench_motor"], "firmware/rev-13")!
	assert.match(m.target.flash, /^pio run -d firmware\/rev-13 -e \w+ -t upload$/)
	assert.match(m.bringup.find((x) => x.id === "motor")!.what, /pio run -d firmware\/rev-13 -e bench_motor -t upload/)
	assert.ok(!/-d firmware /.test(bringupMarkdown(m)), "no command names the bare firmware folder")
})
