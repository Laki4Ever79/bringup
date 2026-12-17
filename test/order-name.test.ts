// Order-facing outputs name the variant LCSC sells; the design keeps the family name (lead-2 and lead-6, 7 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import { orderName } from "../src/tools/order-name.ts"
import { bomCsv } from "../src/tools/fab.ts"

test("the order name: LCSC's model when it is the design's MPN plus a variant suffix, else the design's MPN", () => {
	assert.equal(orderName("ESP32-C3-MINI-1", "C2838502"), "ESP32-C3-MINI-1-N4")
	assert.equal(orderName("ESP32-S3-MINI-1", "C2913206"), "ESP32-S3-MINI-1-N8")
	assert.equal(orderName("TMC2209-LA", "C465949"), "TMC2209-LA", "no model recorded: unchanged")
	// The recorded model only: never LCSC's longer name by prefix, never another part's (lead-2, 10 Dec 2026).
	assert.equal(orderName("PART-A", "C1", { C1: { mpn: "PART-A", model: "PART-A-X" } }), "PART-A-X")
	assert.equal(orderName("PART-B", "C1", { C1: { mpn: "PART-A", model: "PART-A-X" } }), "PART-B", "another part at that number: unchanged")
	assert.equal(orderName("PART-A", undefined), "PART-A")
	assert.equal(orderName("PART-A", null), "PART-A")
})

test("JLC's bom.csv orders the module by its variant; the designators and LCSC number unchanged", () => {
	const csv = bomCsv([{ ref: "U1", mpn: "ESP32-C3-MINI-1", lcsc: "C2838502", footprint: "esp32_c3_mini_1" } as never])
	assert.match(csv, /^"ESP32-C3-MINI-1-N4","U1","esp32_c3_mini_1","C2838502"$/m)
})
