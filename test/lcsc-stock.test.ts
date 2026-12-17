// jlcsearch stopped carrying stock (17 Nov 2026: null for every part, stock_checked_at 3 Nov), so every report said
// "stock unknown" (real run 20b: 16 lines). The stock is read from LCSC's own product page instead.
import { test } from "node:test"
import assert from "node:assert/strict"
import { lookupLcsc, stockFromLcscPage } from "../src/tools/parts-search.ts"

const page = `{"productCode":"C111","stockNumber":905},{"x":1,"productCode":"C15850","productModel":"CL21A106KAYNNNE","stockNumber":1621320},{"productCode":"C222","stockNumber":18880}`

test("the part's own stockNumber, not a neighbour's; none for a part the page doesn't list", () => {
	assert.equal(stockFromLcscPage(page, "C15850"), 1621320)
	assert.equal(stockFromLcscPage(page, "C999"), null)
})

test("a live lookup reads only LCSC's page while jlcsearch is held (BRI-147 G3): its stock; no price on a page without a ladder", async () => {
	const asked: string[] = []
	const fake = (async (url: string) => {
		asked.push(url)
		return new Response(page)
	}) as unknown as typeof fetch
	assert.deepEqual(await lookupLcsc("C15850", { gentle: false, fetch: fake, now: () => 1796828400000 }), { stock: 1621320, priceUsd: null, inStock: true, readAt: 1796828400000 })
	assert.deepEqual(asked, ["https://www.lcsc.com/product-detail/C15850.html"])
})
