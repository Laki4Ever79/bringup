// The AHT20 (Aosong, LCSC C2757850): the orderable temperature/humidity sensor since 8 Dec 2026, when LCSC's pages for the
// SHT40 (C2909890) and SHTC3 (C194656) were gone (BRI-173, the rover's first physical build). Its land pattern from its
// datasheet's package drawing, and a part LCSC no longer lists is never offered as a choice, and blocks the order.
import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { AHT20_FOOTPRINT, AHT20_LANDS, ownFootprint, padOffset } from "../src/codegen/circuit.ts"
import { pinsHeader, sensorDriver } from "../src/codegen/firmware.ts"
import { loadCatalog, notOrderable, searchParts } from "../src/tools/parts-search.ts"
import { BUILDABLE } from "../src/system/architect.ts"
import { notOrderableLines } from "../src/tools/fab.ts"
import { fixtureContract } from "./fixture.ts"

const ROOT = resolve(import.meta.dirname, "..")
const catalog = loadCatalog(ROOT)
const aht = catalog.find((p) => p.mpn === "AHT20")!

test("the AHT20 is in the catalog with its datasheet's pins, address and an LCSC check that found it", () => {
	assert.ok(aht, "AHT20 in catalog/parts.json")
	assert.equal(aht.role, "sensor")
	assert.equal(aht.lcsc, "C2757850")
	// Table 5 (top view): 1 NC, 2 VDD, 3 SCL, 4 SDA, 5 GND, 6 NC.
	assert.deepEqual(aht.pins, ["NC_1", "VDD", "SCL", "SDA", "GND", "NC_6"])
	assert.equal((aht as { i2cAddress?: number }).i2cAddress, 0x38)
	assert.equal(aht.lcscCheck?.found, true)
	assert.equal(sensorDriver("AHT20"), "AHT20")
	assert.equal(notOrderable(aht), false)
})

test("the AHT20's lands: its package pads (Figure 1) run 0.2 mm past the body, pins as Table 5 places them", () => {
	assert.equal(aht.footprint, AHT20_FOOTPRINT)
	// Pad centres 1.0 mm from the body's centre line and 1.0 mm pitch; the land's inner edge stays at the pad's (0.725),
	// its outer edge 0.2 mm past the 1.5 mm body side (1.7).
	for (const l of AHT20_LANDS) {
		assert.equal(+(Math.abs(l.x) - l.w / 2).toFixed(4), 0.725, `pin ${l.pin} inner edge`)
		assert.equal(+(Math.abs(l.x) + l.w / 2).toFixed(4), 1.7, `pin ${l.pin} outer edge`)
	}
	assert.deepEqual([1, 2, 3, 4, 5, 6].map((pin) => padOffset(AHT20_FOOTPRINT, pin, 0)), [
		{ x: -1.212, y: 1 }, { x: -1.212, y: 0 }, { x: -1.212, y: -1 }, { x: 1.212, y: -1 }, { x: 1.212, y: 0 }, { x: 1.212, y: 1 }, // 1.2125, as padOffset rounds it
	])
	const fp = ownFootprint(AHT20_FOOTPRINT) ?? ""
	assert.equal((fp.match(/<smtpad /g) ?? []).length, 6)
})

test("the AHT20's pins.h selects its driver", () => {
	const c = fixtureContract()
	c.values.parts = c.values.parts!.map((p) => (p.role === "sensor" ? { ...p, mpn: "AHT20", lcsc: "C2757850", footprint: AHT20_FOOTPRINT, pins: [...aht.pins] } : p))
	assert.match(pinsHeader(c), /^#define SENSOR_AHT20 1$/m)
})

test("a part LCSC no longer lists is never offered: not by the parts search, not in what boards can be made of", async () => {
	const gone = catalog.filter(notOrderable).map((p) => p.mpn)
	assert.deepEqual(gone.sort(), ["SHT40-AD1B-R2", "SHTC3-TR-2.5KS"])
	const offline = (async () => new Response("", { status: 404 })) as typeof fetch
	const sensors = (await searchParts("sensor", { fetch: offline, root: ROOT, timeoutMs: 50 })).map((p) => p.mpn)
	assert.ok(sensors.includes("AHT20"), sensors.join(", "))
	for (const mpn of gone) assert.ok(!sensors.includes(mpn), `${mpn} offered`)
	const line = BUILDABLE.split("\n").find((l) => l.startsWith("- sensor:")) ?? ""
	assert.match(line, /AHT20/)
	assert.doesNotMatch(line, /SHT40|SHTC3/)
	// Still known to the catalog: a design that already has one grounds, and its swap away is offered.
	assert.ok(catalog.some((p) => p.mpn === "SHT40-AD1B-R2"))
})

test("a design with a part LCSC no longer lists gets a checklist line that blocks the order; an orderable one gets none", () => {
	const sht = fixtureContract()
	assert.ok(sht.values.parts!.some((p) => p.mpn === "SHT40-AD1B-R2"), "the fixture's sensor is the SHT40")
	const [line, ...rest] = notOrderableLines(sht, ROOT)
	assert.equal(rest.length, 0)
	assert.match(line, /^  \[ \] BLOCKS THE ORDER: (U\d+) SHT40-AD1B-R2 \(C2909890\) is no longer sold at LCSC \(LCSC product page C2909890: Page Not Found, checked 2026-12-08\), so JLCPCB can't place it\. Swap \1 for an orderable part of its role before you order\.$/)
	const ok = fixtureContract()
	ok.values.parts = ok.values.parts!.map((p) => (p.role === "sensor" ? { ...p, mpn: "AHT20", lcsc: "C2757850", footprint: AHT20_FOOTPRINT, pins: [...aht.pins] } : p))
	assert.deepEqual(notOrderableLines(ok, ROOT), [])
})
