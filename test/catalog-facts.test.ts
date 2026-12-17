import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { partFactsSection } from "../src/agents/reviewer.ts"
import { CONTRACT_SHAPES } from "../src/agents/roles.ts"
import { BEACON_DESIGN, LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { loadCatalog } from "../src/tools/parts-search.ts"
import { fixtureContract } from "./fixture.ts"

const catalog = loadCatalog(resolve(import.meta.dirname, ".."))

// Real run 10's reviewer blocked "no nonvolatile storage for history": the contract names the module, not its flash.
test("every MCU module in the catalog states its on-module flash and that it can hold history", () => {
	const mcus = catalog.filter((p) => p.role === "mcu")
	assert.ok(mcus.length > 0)
	for (const m of mcus) {
		assert.equal(typeof m.flashMb, "number", `${m.mpn} has no flashMb`)
		assert.match(m.notes ?? "", /flash/i, `${m.mpn} notes don't mention its flash`)
		assert.match(m.notes ?? "", /history/i, `${m.mpn} notes don't say it can store history`)
	}
	assert.equal(catalog.find((p) => p.mpn === "ESP32-C3-MINI-1")!.flashMb, 4, "datasheet v2.2 Table 1-1: 4 MB Quad SPI")
})

test("the reviewer sees the catalog's facts about the contract's parts", () => {
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	const text = partFactsSection(s).join("\n")
	assert.match(text, /^## Part facts \(from the catalog\)$/m)
	assert.match(text, /^- U1 ESP32-C3-MINI-1: 4 MB on-module flash; .*history.*NVS.*LittleFS/m)
	assert.match(text, /^- U3 RT9080-33GJ5: /m)
	assert.doesNotMatch(text, /^- D1 /m, "parts without catalog notes are not listed")
})

test("the agents are told the module's flash stores the history", () => {
	assert.match(CONTRACT_SHAPES, /4 MB on-module flash/)
	assert.match(CONTRACT_SHAPES, /history/)
})

// Real runs 15 and 16: "shows charging state" was a review blocker though D2 lights from the charger's CHRG pin.
test("the reviewer learns from the generated wiring that a charge LED shows charging state in hardware", () => {
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	const text = partFactsSection(s).join("\n")
	assert.match(text, /^- D2 KT-0603R \(charge-led\): anode on VBUS, cathode through R\d+ 1k to U4 CHRG \(TP4054-42-SOT25R\)\. CHRG pulls low while the cell charges, so D2 shows charging state in hardware, with no firmware\.$/m)
	const without = fixtureContract()
	without.values = { ...without.values, ...structuredClone(LOGGER_DESIGN) }
	without.values.parts = without.values.parts!.filter((p) => p.role !== "charge-led")
	assert.doesNotMatch(partFactsSection(without).join("\n"), /charge-led/)
})

test("the reviewer learns what the product firmware does on each reading, from the template's own defines", async () => {
	const { firmwareFacts } = await import("../src/agents/reviewer.ts")
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	s.values.requirements = { ...s.values.requirements!, dutyCycle: { activeMs: 100, periodS: 300, sleepUa: 5 } }
	const text = firmwareFacts(s).join("\n")
	assert.match(text, /^- Firmware \(product build of templates\/fw\): on each wake it reads the sensor, stores the reading in a ring buffer on the module's flash \(LittleFS, the last 8640 readings: 30 days at 300 s \(the template's default; the contract has no historyDays\)\), blinks the status LED 20 ms \(a double blink if the sensor fails\), then advertises over BLE for 70 ms \(activeMs minus the reading\), then deep-sleeps 300 s \(requirements\.dutyCycle\.periodS\)\. The behavior field/m)
	assert.match(text, /^- Firmware BLE: a GATT service with the latest reading, the history count and the history read newest first in chunks of 100 records; a phone that connects keeps the device awake until it disconnects or 30 s pass\.$/m)
})

// Real run 17's review blocked on sensor accuracy and on "no USB-UART bridge for flashing": both are datasheet facts.
test("the reviewer gets each sensor's datasheet accuracy and the module's native USB flashing", () => {
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	const text = partFactsSection(s).join("\n")
	assert.match(text, /^- U1 ESP32-C3-MINI-1: .*USB Serial\/JTAG .*GPIO18 \(USB_D-\) and GPIO19 \(USB_D\+\).*no USB-UART bridge/m)
	assert.match(text, /^- U2 AHT20: .*typical accuracy ±2 %RH \(Table 1\) and ±0\.3 °C/m)
	const shtc3 = catalog.find((p) => p.mpn === "SHTC3-TR-2.5KS")!
	assert.match(shtc3.notes ?? "", /^typical accuracy ±2 %RH and ±0\.2 °C/)
})

test("the firmware fact says behavior only drives the bench build", async () => {
	const { firmwareFacts } = await import("../src/agents/reviewer.ts")
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	assert.match(firmwareFacts(s).join("\n"), /The behavior field \(blinkMs, tiltBlinkMs, tiltDeg\) only drives the bench build; the product build ignores it\./)
})

test("the firmware fact's history depth follows the contract's historyDays", async () => {
	const { firmwareFacts } = await import("../src/agents/reviewer.ts")
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(LOGGER_DESIGN) }
	s.values.requirements = { ...s.values.requirements!, historyDays: 180, dutyCycle: { activeMs: 100, periodS: 300, sleepUa: 5 } }
	assert.match(firmwareFacts(s).join("\n"), /the last 51840 readings: 180 days at 300 s \(requirements\.historyDays\)/)
})

// Real add-sensor run: the reviewer was told a sensorless beacon "reads the sensor" each wake, and blocked on it.
test("without I2C sensor pins the firmware fact says it reads nothing and keeps no history", async () => {
	const { firmwareFacts } = await import("../src/agents/reviewer.ts")
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(BEACON_DESIGN) }
	const text = firmwareFacts(s).join("\n")
	assert.doesNotMatch(text, /reads the sensor|ring buffer/)
	assert.match(text, /^- Firmware \(product build of templates\/fw\): the design has no sensor \(no I2C_SDA\/I2C_SCL pins\), so on each wake it reads nothing and stores nothing: it blinks the status LED 20 ms, then advertises over BLE for 300 ms \(activeMs minus the reading\), then deep-sleeps 60 s/m)
	assert.match(text, /latest reading reads 0xFFFFFFFE \("no sensor"\) and the history stays empty/)
})

test("the firmware fact names the wake button: a BUTTON pin on GPIO0..5 wakes it early; any other name or GPIO does not", async () => {
	const { firmwareFacts } = await import("../src/agents/reviewer.ts")
	const s = fixtureContract()
	s.values = { ...s.values, ...structuredClone(BEACON_DESIGN) }
	assert.match(firmwareFacts(s).join("\n"), /^- Firmware button: BUTTON on GPIO3 wakes it from deep sleep early \(pressed = low, to GND\), so a phone can connect at once: it takes a reading, blinks, and stays visible over BLE for 30 s \(not just the reading's burst\), or until a phone that connects disconnects\.$/m)
	s.values.pins = [{ signal: "BUTTON_WAKE", gpio: 9, partRef: "SW1", partPin: "A" }]
	assert.match(firmwareFacts(s).join("\n"), /^- Firmware button: the firmware wakes on a pin named exactly BUTTON on GPIO0\.\.5 \(the ESP32-C3's deep-sleep wake pins\); this design has none, so no button wakes it\.$/m)
})

test("the agents are told how the firmware recognises a wake button: signal BUTTON on GPIO0..5", () => {
	assert.match(CONTRACT_SHAPES, /signal BUTTON on one of GPIO0\.\.5/)
})

test("every catalog pin name is a plain identifier: tscircuit can address it as a port", async () => {
	// The spindle terminal's "M+"/"M-" broke the selector ".J3 > .M+": tscircuit gave J3 no ports and every CNC board build
	// failed, 2 and 4 layers alike (CNC mock 12, 27 Nov 2026).
	const { readFileSync } = await import("node:fs")
	const parts = JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; pins?: string[] }[]
	const bad = parts.flatMap((p) => (p.pins ?? []).filter((x) => !/^[A-Za-z0-9_]+$/.test(x)).map((x) => `${p.mpn}: ${x}`))
	assert.deepEqual(bad, [])
})
