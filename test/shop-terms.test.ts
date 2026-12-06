// Shops whose terms forbid automated use (src/tools/shop-terms.ts): nothing Bringup loads, checks or prints touches them.
// The user, 5 Dec 2026, on Ooznest's terms (relayed by lead-2): "Move to allowed shops (Recommended)".
import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { readFileSync } from "node:fs"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { checkOffer } from "../src/tools/offers.ts"
import { TERMS_FORBID_SHOPS, withheldWhy } from "../src/tools/shop-terms.ts"
import { priceDesign } from "../src/tools/cost.ts"
import { PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { fixtureContract } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const ROOT = resolve(import.meta.dirname, "..")

test("a forbidden shop's links, citations and in-text links are gone from the loaded catalog; its only-shop parts say why", () => {
	const raw = readFileSync(resolve(ROOT, "catalog/mechanics.json"), "utf8")
	const loaded = JSON.stringify(loadMechCatalog(ROOT))
	for (const h of Object.keys(TERMS_FORBID_SHOPS)) {
		assert.ok(raw.includes(h), `${h} is still in the file (the record stays until the parts move to allowed shops)`)
		assert.ok(!loaded.includes(h), `${h} appears in the loaded catalog`)
	}
	// Ooznest's 14 listings: each part that had no other shop.
	const mpns = [...loaded.matchAll(/"mpn":"([^"]+)"/g)].map((m) => m[1]).filter((m) => withheldWhy(m))
	assert.equal(new Set(mpns).size, 14)
	assert.match(withheldWhy("M5 hex nut (DIN 934 / ISO 4032)")!, /^unpriced: Ooznest's terms forbid automated use/)
})

test("the live check never requests a forbidden shop, whoever asks", async () => {
	let calls = 0
	const spy = (async () => {
		calls++
		return new Response("", { status: 200 })
	}) as unknown as typeof fetch
	const r = await checkOffer("https://ooznest.co.uk/product/m5-hexagon-full-nut-din-934-a2-stainless-steel/", { fetch: spy })
	assert.equal(calls, 0)
	assert.equal(r.status, "refused")
	assert.match(r.note, /terms forbid automated use/)
})

test("the printer's cost: Ooznest's parts are unpriced with the reason, never priced from its listings", async () => {
	const s = fixtureContract() as ContractSnapshot
	s.values = { ...s.values, ...structuredClone(PRINTER_DESIGN), cnc: structuredClone(PRINTER_MACHINE) } as never
	const cost = (await priceDesign(s, { live: false, now: () => new Date("2026-12-06T12:00:00Z") }))!
	const held = cost.lines.filter((l) => /terms forbid automated use/.test(l.why ?? ""))
	assert.ok(held.length >= 5, `${held.length} lines`)
	for (const l of held) {
		assert.equal(l.lineUsd, null)
		assert.ok(!l.url || !/ooznest/.test(l.url))
	}
	assert.ok(cost.lines.every((l) => !/ooznest\.co\.uk/.test(JSON.stringify(l))))
})
