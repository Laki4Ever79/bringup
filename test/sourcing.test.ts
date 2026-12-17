import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createBomWriter, type Bom } from "../src/agents/bom.ts"
import { createChangeDesk } from "../src/change-control.ts"
import { makeEvent } from "../src/events.ts"
import { LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { BringupState, emit, join as joinRuntime, startRuntime } from "../src/runtime.ts"
import { alternativesFor, orderReadiness, parseSwap, pinList, sourcesFor, stockSuggestion, swapEffects, swapRequest } from "../src/tools/sourcing.ts"
import { sensorDriver } from "../src/codegen/firmware.ts"
import { sourcingLine } from "../src/report.ts"
import { loadCatalog } from "../src/tools/parts-search.ts"
import { tempDir, waitFor } from "./helpers.ts"
import { fakeLcsc } from "./lcsc-fake.ts"

afterEach(() => new Promise((r) => setTimeout(r, 100)))
const root = resolve(import.meta.dirname, "..")

test("sources: LCSC with live data, Digi-Key and Mouser as unchecked search links", () => {
	const s = sourcesFor({ mpn: "S2B-PH-K-S(LF)(SN)", lcsc: "C173752" }, { stock: 198123, priceUsd: 0.0397 })
	assert.deepEqual(s.map((x) => x.supplier), ["LCSC/JLCPCB", "Digi-Key", "Mouser"])
	assert.deepEqual(s[0], { supplier: "LCSC/JLCPCB", url: "https://www.lcsc.com/product-detail/C173752.html", stock: 198123, priceUsd: 0.0397 })
	assert.equal(s[1].url, "https://www.digikey.com/en/products/result?keywords=S2B-PH-K-S(LF)(SN)".replace("(LF)(SN)", encodeURIComponent("(LF)(SN)")))
	for (const other of s.slice(1)) {
		assert.deepEqual([other.stock, other.priceUsd, other.note], [null, null, "search link, not checked"], "never invent another supplier's data")
	}
	for (const x of s) assert.match(x.url, /^https:\/\//)
})

test("sources: a part without a valid LCSC number gets an LCSC search link instead", () => {
	for (const lcsc of [null, "C000000x", "javascript:alert(1)"]) {
		const [l] = sourcesFor({ mpn: "HEADER-1X02", lcsc }, undefined)
		assert.deepEqual(l, { supplier: "LCSC/JLCPCB", url: "https://www.lcsc.com/search?q=HEADER-1X02", stock: null, priceUsd: null, note: "no LCSC number: search link, not checked" })
	}
})

test("alternatives: other catalog parts with the same role, with live data, never the part itself", () => {
	const catalog = [
		{ role: "ldo", mpn: "AP2112K-3.3TRG1", lcsc: "C51118", footprint: "sot23_5", pins: [], stock: 5000, priceUsd: 0.1, inStock: true },
		{ role: "ldo", mpn: "XC6206P332MR-G", lcsc: "C5446", footprint: "sot23", pins: [], stock: 530418, priceUsd: 0.148, inStock: true },
		{ role: "led", mpn: "KT-0603R", lcsc: "C2286", footprint: "0603", pins: [], stock: 0, priceUsd: 0.01, inStock: false },
	]
	assert.deepEqual(alternativesFor({ mpn: "XC6206P332MR-G", role: "ldo" }, catalog), [{ mpn: "AP2112K-3.3TRG1", lcsc: "C51118", stock: 5000, priceUsd: 0.1, inStock: true }])
	assert.deepEqual(alternativesFor({ mpn: "KT-0603R", role: "led" }, catalog), [])
})

test("readiness separates listed, stock confirmed, stock unknown, out of stock, not listed and not checked", () => {
	const item = (ref: string, lcsc: string | null, stock: number | null, priceUsd: number | null) => ({ ref, lcsc, stock, priceUsd, inStock: stock === null ? null : stock > 0 })
	const r = orderReadiness([
		item("U1", "C2838502", 22598, 3.05),
		item("U3", "C5446", null, 0.148),
		item("U4", "C32574", null, 0.15),
		item("D1", "C2286", 0, 0.01),
		item("J9", null, null, null),
		item("R1", "C11702", null, null),
	])
	assert.deepEqual(r.counts, { listed: 4, stockConfirmed: 1, stockUnknown: 2, outOfStock: 1, notListed: 1, notChecked: 1 })
	assert.deepEqual(r.lines, [
		{ ref: "U1", status: "stock confirmed" },
		{ ref: "U3", status: "stock unknown" },
		{ ref: "U4", status: "stock unknown" },
		{ ref: "D1", status: "out of stock" },
		{ ref: "J9", status: "not listed" },
		{ ref: "R1", status: "not checked" },
	])
	assert.equal(r.warn, true, "amber: an out-of-stock or unlisted line")
	assert.equal(
		r.summary,
		"4/6 listed at LCSC/JLCPCB · 1 stock confirmed · 2 stock unknown (jlcsearch returned none) · 1 out of stock (D1) · 1 not listed (J9: no LCSC number) · 1 not checked (R1: no live data)",
	)
})

test("unknown stock alone is not a warning (7a's 2/18)", () => {
	const item = (ref: string, stock: number | null) => ({ ref, lcsc: "C5446", stock, priceUsd: 0.1, inStock: stock === null ? null : stock > 0 })
	const r = orderReadiness([item("U1", 5), item("U2", 7), ...Array.from({ length: 16 }, (_, i) => item(`R${i + 1}`, null))])
	assert.equal(r.warn, false)
	assert.equal(r.summary, "18/18 listed at LCSC/JLCPCB · 2 stock confirmed · 16 stock unknown (jlcsearch returned none)")
})

test("bom.json carries sources, alternatives and the order readiness", async () => {
	const prices: Record<string, { stock: number; price: number }> = { C2838502: { stock: 22598, price: 3.05 }, C5446: { stock: 530418, price: 0.148 } }
	// Each part's LCSC page (jlcsearch is held, BRI-147 G3).
	const f = fakeLcsc(prices)
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const desk = createChangeDesk()
	joinRuntime(desk)
	joinRuntime(createBomWriter({ gentle: false, fetch: f, debounceMs: 20, root }))
	const r = state.contract.propose({ field: "parts", value: LOGGER_DESIGN.parts, by: "parts", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "parts", version: r.version, revision: r.revision, by: "parts" }), desk.getId())
	const path = join(state.outDir, "bom.json")
	await waitFor(() => existsSync(path))
	const bom = JSON.parse(readFileSync(path, "utf8")) as Bom
	const u1 = bom.items.find((i) => i.ref === "U1")!
	assert.deepEqual(u1.sources![0], { supplier: "LCSC/JLCPCB", url: "https://www.lcsc.com/product-detail/C2838502.html", stock: 22598, priceUsd: 3.05 })
	const u3 = bom.items.find((i) => i.ref === "U3")!
	assert.ok(u3.alternatives!.some((a) => a.mpn === "XC6206P332MR-G" && a.stock === 530418), "the low-Iq LDO is offered with its live stock")
	assert.equal(bom.readiness!.total, LOGGER_DESIGN.parts.length)
	assert.equal(bom.readiness!.counts.stockConfirmed, 1, "only U1 has known stock in the fake table")
	assert.equal(bom.readiness!.counts.notChecked, LOGGER_DESIGN.parts.length - 1, "the fake table returns nothing for the rest")
	assert.equal(bom.readiness!.warn, false)
})

test("whenIdle waits for a pending or running bom.json write", async () => {
	const slow = (async () => { await new Promise((r) => setTimeout(r, 300)); return new Response(JSON.stringify({ components: [] })) }) as typeof fetch
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const desk = createChangeDesk()
	joinRuntime(desk)
	const writer = createBomWriter({ gentle: false, fetch: slow, debounceMs: 50, root })
	joinRuntime(writer)
	assert.equal(writer.idle, true)
	const r = state.contract.propose({ field: "parts", value: LOGGER_DESIGN.parts, by: "parts", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "parts", version: r.version, revision: r.revision, by: "parts" }), desk.getId())
	assert.equal(writer.idle, false, "a debounced write is pending")
	await writer.whenIdle(10_000)
	assert.ok(existsSync(join(state.outDir, "bom.json")), "the write finished before whenIdle resolved")
	assert.equal(writer.idle, true)
})

test("a run writes bom.json before it returns, even with slow live lookups (7a's race)", { timeout: 60_000 }, async () => {
	const { runDesign, ROOT } = await import("../src/run.ts")
	const { mockScripts } = await import("../src/inference/scripts.ts")
	const slow = (async () => { await new Promise((r) => setTimeout(r, 400)); return new Response(JSON.stringify({ components: [] })) }) as typeof fetch
	const outDir = tempDir()
	await runDesign({ brief: readFileSync(join(ROOT, "briefs/logger.md"), "utf8"), mock: true, outDir, noHardware: true, review: false, timeoutMs: 50_000, scripts: mockScripts(), bomFetch: slow, env: { root: ROOT, tsci: null, kicad: null, python: null, pio: null } })
	assert.ok(existsSync(join(outDir, "bom.json")), "bom.json missing after the run returned")
	const bom = JSON.parse(readFileSync(join(outDir, "bom.json"), "utf8")) as Bom
	assert.ok(bom.readiness, "the final bom.json has the readiness summary")
})

test("without a lookup (mock run), a line with an LCSC number is at LCSC, and one without is still not listed", () => {
	const r = orderReadiness([
		{ ref: "U1", lcsc: "C2838502", stock: null, priceUsd: null, inStock: null },
		{ ref: "J9", lcsc: null, stock: null, priceUsd: null, inStock: null },
	], "mock run")
	assert.equal(r.summary, "1/2 at LCSC/JLCPCB · stock not checked (mock run) · 1 not listed (J9: no LCSC number)")
	assert.equal(r.warn, true, "a part with no LCSC number still needs attention")
})

const cat = (mpn: string) => loadCatalog(root).find((c) => c.mpn === mpn)!

test("what a swap changes comes from the catalog: SHT40 → SHTC3 changes the footprint (each on its own land pattern), re-orders pins, changes driver and address", () => {
	const fx = swapEffects(cat("SHT40-AD1B-R2"), cat("SHTC3-TR-2.5KS"), sensorDriver)
	assert.deepEqual(fx, ["footprint sht4x_dfn4 → shtc3_dfn4ep: the board is re-placed and re-routed", "same pin names in another order: the board wires them by name", "firmware driver SHT40 → SHTC3: pins.h selects it and the firmware rebuilds", "I2C address 0x44 → 0x70"])
	const ldo = swapEffects(cat("AP2112K-3.3TRG1"), cat("XC6206P332MR-G"), sensorDriver)
	assert.ok(ldo.some((x) => /sot23_5_dbv → sot23:/.test(x)), ldo.join(" | "))
	assert.ok(ldo.some((x) => /no EN, NC pins/.test(x)), ldo.join(" | "))
	assert.ok(ldo.some((x) => /quiescent current 55 → 1 µA/.test(x)))
})

test("out of stock: other suppliers first, then an in-stock drop-in and a request a person can send", () => {
	const sources = sourcesFor({ mpn: "SHT40-AD1B-R2", lcsc: "C2909890" }, { stock: 0, priceUsd: 0.5 })
	const alts = [{ mpn: "SHTC3-TR-2.5KS", lcsc: "C194656", stock: 1200, priceUsd: 0.4, inStock: true, changes: ["x"] }]
	const g = stockSuggestion({ ref: "U2", mpn: "SHT40-AD1B-R2" }, sources, alts)
	assert.deepEqual(g.elsewhere.map((x) => x.supplier), ["Digi-Key", "Mouser"])
	assert.equal(g.alternative?.mpn, "SHTC3-TR-2.5KS")
	assert.equal(g.request, "U2 SHT40-AD1B-R2 is out of stock at LCSC/JLCPCB: swap U2 for the SHTC3-TR-2.5KS (C194656) from the catalog")
	assert.deepEqual(parseSwap(g.request!), { ref: "U2", mpn: "SHTC3-TR-2.5KS" }, "the scripted parts agent reads the same words")
	assert.equal(stockSuggestion({ ref: "U2", mpn: "SHT40-AD1B-R2" }, sources, [{ ...alts[0], stock: 0, inStock: false }]).request, null, "no drop-in that is itself out of stock")
})

// The drop-in offered is the AHT20 since 8 Dec 2026: LCSC no longer lists the SHTC3 (catalog lcscCheck), so it is never offered.
test("bom.json and the report name the out-of-stock line's options, and nothing is requested on their own", async () => {
	const f = fakeLcsc({ C2909890: { stock: 0, price: 0.5 }, C194656: { stock: 1200, price: 0.4 }, C2757850: { stock: 1200, price: 0.8 } })
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const desk = createChangeDesk()
	joinRuntime(desk)
	joinRuntime(createBomWriter({ gentle: false, fetch: f, debounceMs: 20, root }))
	// The logger as it was before 8 Dec, with the SHT40 at U2: the line that runs out and gets the AHT20 offered.
	const sht40 = { ref: "U2", role: "sensor", mpn: "SHT40-AD1B-R2", lcsc: "C2909890", footprint: "sht4x_dfn4", pins: ["SDA", "SCL", "VDD", "VSS"] }
	const r = state.contract.propose({ field: "parts", value: LOGGER_DESIGN.parts.map((p) => (p.ref === "U2" ? sht40 : p)), by: "parts", baseVersion: 0 })
	if (r.status !== "applied") throw new Error(r.status)
	emit(makeEvent("contract.changed", desk.getId(), { field: "parts", version: r.version, revision: r.revision, by: "parts" }), desk.getId())
	const path = join(state.outDir, "bom.json")
	await waitFor(() => existsSync(path))
	const bom = JSON.parse(readFileSync(path, "utf8")) as Bom
	const u2 = bom.items.find((i) => i.ref === "U2")!
	assert.equal(u2.suggestion?.alternative?.mpn, "AHT20")
	assert.ok(u2.suggestion!.alternative!.changes!.includes("I2C address 0x44 → 0x38"), u2.suggestion!.alternative!.changes!.join(" | "))
	assert.equal(bom.items.find((i) => i.ref === "U1")!.suggestion, undefined, "in-stock or unchecked lines get no suggestion")
	const line = sourcingLine(path)
	assert.match(line, /U2 SHT40-AD1B-R2 is out of stock at LCSC\. Try Digi-Key or Mouser first/)
	assert.match(line, /Or switch to AHT20 \(C2757850, 1200 in stock\): footprint sht4x_dfn4 → aht20_dfn6/)
	assert.match(line, /src\/request\.ts .* 'U2 SHT40-AD1B-R2 is out of stock/)
	assert.equal(existsSync(join(state.outDir, "requests.jsonl")), false, "the suggestion is never sent on its own")
})

test("the suggested drop-in is one the firmware can drive, when there is one", () => {
	const sources = sourcesFor({ mpn: "SHT40-AD1B-R2", lcsc: "C2909890" }, { stock: 0, priceUsd: 0.5 })
	const noDriver = { mpn: "BME280", lcsc: "C92489", stock: 900, priceUsd: 2, inStock: true, changes: ["no firmware driver for BME280: the firmware can't read it yet"] }
	const driven = { mpn: "SHTC3-TR-2.5KS", lcsc: "C194656", stock: 50, priceUsd: 0.4, inStock: true, changes: ["firmware driver SHT40 → SHTC3: pins.h selects it and the firmware rebuilds"] }
	assert.equal(stockSuggestion({ ref: "U2", mpn: "SHT40-AD1B-R2" }, sources, [noDriver, driven]).alternative?.mpn, "SHTC3-TR-2.5KS")
	assert.equal(stockSuggestion({ ref: "U2", mpn: "SHT40-AD1B-R2" }, sources, [noDriver]).alternative?.mpn, "BME280", "still offered when it is the only one")
})

test("a swap from the board page is one fixed sentence the parts agent can read back: the part, its number and the catalog part", () => {
	const text = swapRequest({ ref: "U2", mpn: "SHT40-AD1B-R2" }, { mpn: "SHTC3-TR-2.5KS", lcsc: "C194656" })
	assert.equal(text, "swap U2 SHT40-AD1B-R2 for the SHTC3-TR-2.5KS (C194656) from the catalog")
	assert.deepEqual(parseSwap(text), { ref: "U2", mpn: "SHTC3-TR-2.5KS" })
	assert.equal(swapRequest({ ref: "J3", mpn: "B2B-PH-K-S(LF)(SN)" }, { mpn: "SM04B-SRSS-TB(LF)(SN)", lcsc: null }), "swap J3 B2B-PH-K-S(LF)(SN) for the SM04B-SRSS-TB(LF)(SN) from the catalog")
	assert.deepEqual(parseSwap("swap J3 B2B-PH-K-S(LF)(SN) for the SM04B-SRSS-TB(LF)(SN) from the catalog"), { ref: "J3", mpn: "SM04B-SRSS-TB(LF)(SN)" })
	assert.equal(parseSwap("make it 40 mm wide"), null)
})

test("the report's sourcing lines include the robot's parts: the summary, then each line not in stock with why", () => {
	const dir = tempDir()
	const path = join(dir, "bom.json")
	const line = (item: string, status: string, note: string) => ({ item, mpn: `${item} part`, qty: 1, packs: 1, buy: [], status, supplier: null, url: null, unitUsd: null, lineUsd: null, leadDays: null, checkedAt: null, note })
	writeFileSync(path, JSON.stringify({ revision: 1, totalUsd: null, items: [], robot: { live: true, knownUsd: 14.95, warn: true, summary: "2 robot parts · out of stock: battery", lines: [line("battery", "out of stock", "adafruit.com, checked 2026-11-15 12:00 UTC"), line("motor", "not checked", "not checked: pololu.com refused the automated check (HTTP 403)"), line("distance sensor", "in stock", "adafruit.com")] } }))
	const text = sourcingLine(path)
	assert.match(text, /- Robot parts: needs attention: 2 robot parts · out of stock: battery/)
	assert.match(text, /  - battery \(battery part\): out of stock · adafruit\.com/)
	assert.match(text, /  - motor \(motor part\): not checked: pololu\.com refused the automated check \(HTTP 403\)/)
	assert.doesNotMatch(text, /distance sensor \(/)
	assert.doesNotMatch(text, /Not fastened yet/, "no notes, no line")
})

test("the report lists what the robot's design doesn't fasten yet", () => {
	const dir = tempDir()
	const path = join(dir, "bom.json")
	writeFileSync(path, JSON.stringify({ revision: 1, totalUsd: null, items: [], robot: { live: false, knownUsd: null, warn: false, summary: "10 robot parts · not checked (mock run)", lines: [], notes: ["the sensor bracket: no screw holes yet"] } }))
	assert.match(sourcingLine(path), /  - Not fastened yet: the sensor bracket: no screw holes yet/)
})

test("a switch's missing pins: six names and how many more, never a 48-pin list", () => {
	assert.equal(pinList(["A", "B"]), "A, B")
	assert.equal(pinList(["1", "2", "3", "4", "5", "6"]), "1, 2, 3, 4, 5, 6")
	assert.equal(pinList(Array.from({ length: 48 }, (_, i) => `P${i}`)), "P0, P1, P2, P3, P4, P5 and 42 more")
	const side = (mpn: string, pins: string[]) => ({ mpn, role: "mcu", footprint: mpn, pins, notes: "" })
	const fx = swapEffects(side("A", Array.from({ length: 10 }, (_, i) => `G${i}`)), side("B", []), () => null)
	assert.ok(fx.includes("no G0, G1, G2, G3, G4, G5 and 4 more pins: pins assigned to them must move"), fx.join(" | "))
})
