// Exchange rates (BRI-141 audit PR5): ECB's daily reference rates, dated, cached for the day, never failing a run.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { ecbRates, FALLBACK_RATES, parseEcb, usdPerFromEcb } from "../src/tools/fx.ts"

const XML = `<gesmes:Envelope><Cube><Cube time='2026-12-04'><Cube currency='USD' rate='1.0800'/><Cube currency='GBP' rate='0.8000'/><Cube currency='PLN' rate='4.5000'/></Cube></Cube></gesmes:Envelope>`
const NOW = () => new Date("2026-12-04T09:00:00Z")

test("ECB's rates are per euro: USD per unit is the dollar's rate over the currency's", () => {
	assert.deepEqual(parseEcb(XML), { date: "2026-12-04", source: "ECB", usdPer: { USD: 1, EUR: 1.08, GBP: 1.35, PLN: 0.24 } })
	assert.equal(parseEcb("<html>maintenance</html>"), null)
	assert.equal(FALLBACK_RATES.usdPer.GBP, usdPerFromEcb({ USD: 1.0827, GBP: 0.834 }).GBP)
	assert.equal(FALLBACK_RATES.usdPer.GBP, 1.2982)
})

test("fetched once a day and cached; offline, the dated fallback table; a refusing server never fails the run", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "bringup-fx-"))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	let calls = 0
	const ok = (async () => (calls++, new Response(XML, { status: 200 }))) as unknown as typeof fetch
	assert.equal((await ecbRates({ fetch: ok, now: NOW, cacheDir: dir })).source, "ECB")
	assert.equal((await ecbRates({ fetch: ok, now: NOW, cacheDir: dir })).source, "ECB (cached)")
	assert.equal(calls, 1)
	assert.deepEqual(readdirSync(dir), ["2026-12-04.xml"])
	const down = (async () => {
		throw new Error("offline")
	}) as unknown as typeof fetch
	assert.deepEqual(await ecbRates({ fetch: down, now: () => new Date("2026-12-05T09:00:00Z"), cacheDir: dir }), FALLBACK_RATES)
	assert.deepEqual(await ecbRates({ fetch: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch, now: () => new Date("2026-12-06T09:00:00Z"), cacheDir: dir }), FALLBACK_RATES)
})
