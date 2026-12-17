// lead-6's review of the gentle reads (8 Dec 2026): "when a product page (not robots) answers with a bot check or 403 ...
// Stop reading that host for the rest of the run after the first such answer, and say so on the line ("refused by the
// shop")". src/tools/refused-hosts.ts, used by gentle-get.ts and offers.ts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkOffer } from "../src/tools/offers.ts"
import { lookupLcsc } from "../src/tools/parts-search.ts"
import { refusalOf, RUN_MS } from "../src/tools/refused-hosts.ts"

const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html" } })

test("what counts as a refusal: 401, 403, 429 or a bot check's title; not a 404, a server error or a page with a captcha widget", () => {
	assert.equal(refusalOf(403, null), "HTTP 403")
	assert.equal(refusalOf(429, null), "HTTP 429")
	assert.equal(refusalOf(200, "<html><head><title>Just a moment...</title></head></html>"), "a bot check, HTTP 200")
	assert.equal(refusalOf(404, null), null)
	assert.equal(refusalOf(500, null), null)
	assert.equal(refusalOf(200, `<html><head><title>Caster 40 mm | Shop</title><script src="https://www.google.com/recaptcha/api.js"></script></head><body>captcha</body></html>`), null)
})

test("the shops' offer check: after a 403 on one page, the shop's other pages aren't asked this run, and the lines say so; another shop still is", async () => {
	const asked: string[] = []
	const f = (async (input: string | URL | Request) => {
		const url = String(input)
		asked.push(url)
		if (url.includes("reichelt.com")) return html("no", 403)
		return html(`<html><script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"2.50","priceCurrency":"EUR","availability":"https://schema.org/InStock"}}</script></html>`)
	}) as typeof fetch
	const t0 = new Date("2026-12-09T15:40:00Z")
	const now = () => t0
	const a = await checkOffer("https://www.reichelt.com/p/a", { fetch: f, now, gentle: false })
	assert.equal(a.status, "refused")
	assert.match(a.note, /^not checked: refused by the shop: reichelt\.com refused the automated check \(HTTP 403\); not asked again in this run$/)
	const b = await checkOffer("https://www.reichelt.com/p/b", { fetch: f, now, gentle: false })
	assert.equal(b.status, "refused")
	assert.equal(b.note, "not checked: reichelt.com refused by the shop earlier in this run (HTTP 403, 15:40 UTC), so not asked again")
	const other = await checkOffer("https://www.berrybase.de/p/c", { fetch: f, now, gentle: false })
	assert.equal(other.status, "live")
	assert.deepEqual(asked, ["https://www.reichelt.com/p/a", "https://www.berrybase.de/p/c"], "page b was never requested")
	// After the run's memory has lapsed the shop is asked again.
	await checkOffer("https://www.reichelt.com/p/b", { fetch: f, now: () => new Date(t0.getTime() + RUN_MS), gentle: false })
	assert.equal(asked.at(-1), "https://www.reichelt.com/p/b")
})

test("LCSC through the gentle path: a bot check on one product page, and no other LCSC page is read this run", async () => {
	const asked: string[] = []
	const f = (async (input: string | URL | Request) => {
		asked.push(String(input))
		return html("<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>")
	}) as typeof fetch
	assert.deepEqual(await lookupLcsc("C1001", { fetch: f, gentle: false }), { stock: null, priceUsd: null, inStock: null })
	assert.deepEqual(await lookupLcsc("C1002", { fetch: f, gentle: false }), { stock: null, priceUsd: null, inStock: null })
	assert.deepEqual(asked, ["https://www.lcsc.com/product-detail/C1001.html"], "C1002's page was never requested")
})

// 9 Dec Studio walk (lead-5): the refusal stayed in the parts check's note; the design's cost line (Studio's cost card)
// said only "listed". It carries the refusal's reason now.
test("a shop's refusal reaches the design's cost line, the first time and when not asked again", async () => {
	const { costLine } = await import("../src/tools/cost.ts")
	const base = { item: "battery", mpn: "ADAFRUIT-2011", qty: 1, packs: 1, supplier: "Adafruit", url: "https://www.adafruit.com/product/2011", unitUsd: 12.5, lineUsd: 12.5, priceSource: "listed", status: "not checked", leadDays: null, checkedAt: null } as never
	const first = costLine({ ...(base as object), note: "not checked: refused by the shop: www.adafruit.com refused the automated check (HTTP 403); not asked again in this run · listed 12.5 USD on 2026-12-01" } as never)
	assert.equal(first.refused, "HTTP 403")
	const later = costLine({ ...(base as object), note: "not checked: www.adafruit.com refused by the shop earlier in this run (a bot check, HTTP 200, 15:40 UTC), so not asked again" } as never)
	assert.equal(later.refused, "a bot check, HTTP 200")
	assert.equal(costLine({ ...(base as object), note: "not checked live (mock run)" } as never).refused, undefined)
})
