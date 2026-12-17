import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { loadCatalog, searchParts } from "../src/tools/parts-search.ts"
import { DEFAULT_RULES, type Library } from "../src/parts-library/library.ts"
import { fakeLcsc } from "./lcsc-fake.ts"

const root = resolve(import.meta.dirname, "..")

// Answers each part's LCSC page from a table of lcsc -> {stock, price}: jlcsearch is held (BRI-147 G3), so a live
// lookup reads LCSC's own page.
const fakeFetch = fakeLcsc

test("catalog loads every vetted part with no live data yet", () => {
	const catalog = loadCatalog(root)
	assert.ok(catalog.some((p) => p.mpn === "ESP32-C3-MINI-1" && p.lcsc === "C2838502"))
	for (const p of catalog) assert.deepEqual([p.stock, p.priceUsd, p.inStock], [null, null, null])
})

test("search enriches the role's parts with live stock and price", async () => {
	const calls: string[] = []
	const parts = await searchParts("mcu", { root, gentle: false, fetch: fakeFetch({ C2838502: { stock: 22598, price: 3.05 } }, calls) })
	// Every MCU Bringup can build (docs/mcu.md); the ESP32-C3 is the one this fake knows.
	const esp = parts.find((p) => p.mpn === "ESP32-C3-MINI-1")!
	assert.deepEqual([esp.stock, esp.priceUsd, esp.inStock], [22598, 3.05, true])
	assert.ok(calls.includes("https://www.lcsc.com/product-detail/C2838502.html"))
	assert.ok(!calls.some((c) => /jlcsearch/.test(c)))
})

test("zero stock is reported as out of stock", async () => {
	const parts = await searchParts("ldo", { root, gentle: false, fetch: fakeFetch({ C51118: { stock: 0, price: 0.18 } }) })
	assert.deepEqual([parts[0].stock, parts[0].inStock], [0, false])
})

test("a part LCSC has no page for keeps nulls", async () => {
	// keep: the role's parts LCSC no longer lists too (catalog lcscCheck, 8 Dec 2026), as the BOM looks up a design's own.
	const parts = await searchParts("sensor", { root, gentle: false, fetch: fakeFetch({}), notOrderable: "keep" })
	assert.deepEqual(parts.map((p) => p.mpn), ["SHT40-AD1B-R2", "SHTC3-TR-2.5KS", "AHT20"])
	assert.deepEqual((await searchParts("sensor", { root, gentle: false, fetch: fakeFetch({}) })).map((p) => p.mpn), ["AHT20"], "what is offered as a choice")
	for (const p of parts) assert.deepEqual([p.stock, p.priceUsd, p.inStock], [null, null, null])
})

test("a failed fetch returns the catalog entries with nulls instead of throwing", async () => {
	const failing = (async () => { throw new TypeError("fetch failed") }) as typeof fetch
	const parts = await searchParts("led", { root, gentle: false, fetch: failing })
	assert.equal(parts[0].mpn, "KT-0603R")
	assert.deepEqual([parts[0].stock, parts[0].priceUsd, parts[0].inStock], [null, null, null])
})

test("a server error returns nulls", async () => {
	const broken = (async () => new Response("oops", { status: 502 })) as typeof fetch
	const parts = await searchParts("led", { root, gentle: false, fetch: broken })
	assert.equal(parts[0].stock, null)
})

test("a hung lookup times out to nulls", async () => {
	const hung = ((_: unknown, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch
	const start = Date.now()
	const parts = await searchParts("capacitor", { root, gentle: false, fetch: hung, timeoutMs: 50 })
	assert.equal(parts[0].stock, null)
	assert.ok(Date.now() - start < 2000)
})

test("an unknown role gives no parts", async () => {
	assert.deepEqual(await searchParts("flux-capacitor", { root, gentle: false, fetch: fakeFetch({}) }), [])
})

test("live lookups are cached for the process", async () => {
	const calls: string[] = []
	const resistors = loadCatalog(root).filter((p) => p.role === "resistor")
	const f = fakeFetch({ ...Object.fromEntries(resistors.map((p) => [p.lcsc!, { stock: 7, price: 0.001 }])), C25744: { stock: 5, price: 0.001 } }, calls)
	const first = await searchParts("resistor", { root, gentle: false, fetch: f })
	const again = await searchParts("resistor", { root, gentle: false, fetch: f })
	assert.equal(calls.length, first.length) // one lookup per catalog resistor, none repeated
	assert.equal(again.find((p) => p.lcsc === "C25744")?.stock, 5)
})

// A team library (src/parts-library) reaches the live search a real run's parts agent uses: its banned parts are never
// offered, and its preferred ones come first for their role, ahead of JLCPCB's basic parts.
const library = (preferred: { role: string; mpn: string }[], banned: { mpn?: string; pattern?: string; why: string }[] = []): Library => ({ dir: "/lib", preferred: preferred.map((p) => ({ footprint: "x", pins: [], ...p })), banned, rules: { ...DEFAULT_RULES }, problems: [], commit: null, dirty: false })

test("search never offers a part the team library bans", async () => {
	const all = await searchParts("sensor", { root, gentle: false, fetch: fakeFetch({}), notOrderable: "keep" })
	assert.ok(all.some((p) => p.mpn === "SHT40-AD1B-R2"))
	const parts = await searchParts("sensor", { root, gentle: false, fetch: fakeFetch({}), notOrderable: "keep", library: library([], [{ pattern: "SHT4*", why: "lead time" }]) })
	assert.deepEqual(parts.map((p) => p.mpn), all.map((p) => p.mpn).filter((m) => m !== "SHT40-AD1B-R2"))
})

test("search puts the team's preferred part first, ahead of the catalog's order", async () => {
	// JLCPCB's part class isn't read while its terms forbid it (BRI-147 G3); the team's choice still leads.
	const resistors = loadCatalog(root).filter((p) => p.role === "resistor" && p.footprint === "0402")
	const team = resistors.at(-1)!
	const basic = fakeLcsc(Object.fromEntries(resistors.map((p) => [p.lcsc!, { stock: 100, price: 1 }])))
	const plain = await searchParts("resistor", { root, gentle: false, fetch: basic })
	assert.notEqual(plain[0].mpn, team.mpn)
	const parts = await searchParts("resistor", { root, gentle: false, fetch: basic, library: library([{ role: "resistor", mpn: team.mpn }]) })
	assert.equal(parts[0].mpn, team.mpn)
	assert.equal(parts[0].teamPreferred, true)
})
