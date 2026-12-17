// A fake LCSC product page (https://www.lcsc.com/product-detail/C<n>.html), the way a live lookup reads it while jlcsearch
// is held (src/tools/parts-search.ts, BRI-147 G3): the part's object with its stock, minimum, step and USD ladder. A part
// the table doesn't hold gets LCSC's "Page Not Found" page (no product on it). Every URL asked is pushed to calls.
export type FakeLcscPart = { stock: number | null; price: number | null; minQty?: number; multiple?: number }

export const lcscPage = (lcsc: string, p: FakeLcscPart) =>
	`<html>"productCode":"${lcsc}","productModel":"x","split":${p.multiple ?? 1},"minBuyNumber":${p.minQty ?? 1},${p.stock === null ? "" : `"stockNumber":${p.stock},`}"productPriceList":[${p.price === null ? "" : `{"ladder":${p.minQty ?? 1},"usdPrice":${p.price}}`}],"end":1</html>`

export function fakeLcsc(table: Record<string, FakeLcscPart>, calls: string[] = []): typeof fetch {
	return (async (input: string | URL | Request) => {
		const url = String(input instanceof Request ? input.url : input)
		calls.push(url)
		// A robots file, as LCSC serves one (an HTML answer here counts as "robots unknown" and no page would be read).
		if (/\/robots\.txt$/.test(url)) return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } })
		const c = /\/product-detail\/(C\d+)\.html$/.exec(url)?.[1]
		const hit = c ? table[c] : undefined
		return new Response(hit ? lcscPage(c!, hit) : "<title>Page Not Found | LCSC</title>", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
}
