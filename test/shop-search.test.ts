// catalog/shop-search.json: each recorded search is on a shop whose terms are cleared, and counts as a search under
// gentleGet's one-search rule (gentle-get.ts searchKey), so a second search for the same words in a run is refused.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { readRefused } from "../src/tools/gated-fetch.ts"
import { searchKey } from "../src/tools/gentle-get.ts"

const file = JSON.parse(readFileSync(join(import.meta.dirname, "..", "catalog", "shop-search.json"), "utf8")) as {
	shops: Record<string, { search: string | null; from: string; read: string }>
}

test("each recorded shop search is on its own cleared host and is one search for gentleGet", () => {
	assert.ok(Object.keys(file.shops).length > 0)
	for (const [host, s] of Object.entries(file.shops)) {
		assert.match(s.read, /^\d{4}-\d{2}-\d{2}$/, host)
		assert.ok(s.from.length > 10, `${host}: says where the form came from`)
		if (s.search === null) continue
		assert.ok(s.search.includes("{q}"), `${host}: has the {q} slot`)
		const url = s.search.replace("{q}", encodeURIComponent("Prusa MK52"))
		assert.equal(new URL(url).hostname.replace(/^www\./, ""), host, `${host}: the search is on that shop`)
		assert.equal(readRefused(url), null, `${host}: its terms are cleared`)
		assert.equal(searchKey(url), `${host} mk52 prusa`, `${host}: counted as one search`)
	}
})
