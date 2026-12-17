// Nexar (Octopart's API) with the user's own key: live price and stock on this machine, the Octopart link shown (Nexar's
// terms §1.4), and a cache in ~/.bringup/cache kept at most 24 hours (§1.2(vi)), latest answer only (§1.6: no history).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, statSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { distributorsFrom, keepableListing, nexar, NEXAR_CACHE_MS } from "../src/learn/distributors.ts"
import { shopPricer } from "../src/setup/shop-prices.ts"
import { shopsCli, SHOPS } from "../src/setup/shops.ts"

const KEYS = { NEXAR_CLIENT_ID: "nxClientId0123456789abcdef", NEXAR_CLIENT_SECRET: "nxSecret0123456789abcdefXYZ" }
const PART = { mpn: "NE555P", manufacturer: { name: "Texas Instruments" }, octopartUrl: "https://octopart.com/ne555p-texas+instruments-379609", sellers: [
	{ company: { name: "DigiKey" }, offers: [{ inventoryLevel: 1200, prices: [{ quantity: 10, price: 0.3, currency: "USD" }, { quantity: 1, price: 0.42, currency: "USD" }] }] },
	{ company: { name: "Farnell" }, offers: [{ inventoryLevel: 300, prices: [{ quantity: 1, price: 0.39, currency: "EUR" }] }] },
	{ company: { name: "Mouser" }, offers: [{ inventoryLevel: 50, prices: [{ quantity: 1, price: 0.45, currency: "USD" }] }] },
] }
function fakeNexar(part: unknown = PART, graphqlBody?: unknown) {
	const calls: string[] = []
	const f = (async (url: string, init?: RequestInit) => {
		calls.push(String(url))
		if (String(url) === "https://identity.nexar.com/connect/token") {
			assert.match(String(init?.body), /grant_type=client_credentials/)
			return new Response(JSON.stringify({ access_token: "t", expires_in: 86400 }))
		}
		if (String(url) === "https://api.nexar.com/graphql") {
			assert.equal((init?.headers as Record<string, string>).authorization, "Bearer t")
			const q = JSON.parse(String(init?.body))
			assert.equal(typeof q.variables.q, "string")
			assert.doesNotMatch(q.query, /datasheet|image|document/i, "no datasheets or images asked for")
			return new Response(JSON.stringify(graphqlBody ?? { data: { supSearchMpn: { results: part ? [{ part }] : [] } } }))
		}
		return new Response("", { status: 404 })
	}) as typeof fetch
	return { f, calls, api: () => calls.filter((c) => c.includes("graphql")).length }
}

test("nexar: no key, no shop; a lookup gives the lowest one-off USD price, stock across sellers and the Octopart link", async () => {
	assert.equal(nexar({}, fetch), null)
	const n = fakeNexar()
	const l = await nexar(KEYS, n.f, { cacheDir: mkdtempSync(join(tmpdir(), "nx-")) })!.lookup("NE555P")
	assert.equal(l?.distributor, "nexar")
	assert.equal(l?.priceUsd, 0.42, "the quantity-1 USD price; a EUR offer isn't converted")
	assert.equal(l?.stock, 1550)
	assert.equal(l?.productUrl, PART.octopartUrl, "Nexar §1.4: link to the part's Octopart page")
	assert.equal(await nexar(KEYS, fakeNexar(null).f, { cacheDir: mkdtempSync(join(tmpdir(), "nx-")) })!.lookup("NE555P"), null)
})

test("nexar cache: a repeat within 24 h asks Nexar nothing; past 24 h it asks again and keeps only the latest; file only the user reads", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nx-"))
	let clock = Date.parse("2026-12-07T10:00:00Z")
	const n = fakeNexar()
	const shop = nexar(KEYS, n.f, { cacheDir: dir, now: () => clock })!
	await shop.lookup("NE555P")
	clock += NEXAR_CACHE_MS - 60_000
	assert.equal((await shop.lookup("NE555P"))?.priceUsd, 0.42)
	assert.equal(n.api(), 1, "served from the cache")
	assert.ok(NEXAR_CACHE_MS <= 24 * 3600 * 1000)
	clock += 120_000
	await shop.lookup("NE555P")
	assert.equal(n.api(), 2, "too old: asked again")
	const file = join(dir, "nexar.json")
	assert.equal(statSync(file).mode & 0o777, 0o600)
	const kept = JSON.parse(readFileSync(file, "utf8")).parts
	assert.equal(Object.keys(kept).length, 1, "one entry per part: the latest answer, no history")
	clock += NEXAR_CACHE_MS + 1
	await nexar(KEYS, fakeNexar(null).f, { cacheDir: dir, now: () => clock })!.lookup("OTHER1")
	assert.ok(!("NE555P" in JSON.parse(readFileSync(file, "utf8")).parts), "expired entries are dropped on the next write")
})

test("shops: Nexar is a shop with its terms named; the pricer shows it with its read time", async () => {
	assert.match(SHOPS.nexar.rule, /Nexar/)
	assert.match(SHOPS.nexar.rule, /24 hours/)
	assert.match(SHOPS.nexar.rule, /Octopart/)
	const said: string[] = []
	await shopsCli([], { home: mkdtempSync(join(tmpdir(), "home-")), out: (s) => said.push(s) })
	assert.match(said.join("\n"), /Nexar .*no key/)
	const n = fakeNexar()
	const p = shopPricer(KEYS, n.f, { cacheDir: mkdtempSync(join(tmpdir(), "nx-")) })
	assert.deepEqual(p.shops, ["nexar"])
	const [r] = await p.prices("NE555P")
	assert.equal(r.url, PART.octopartUrl)
	assert.equal(r.label, "Nexar (Octopart)")
	assert.ok(!existsSync(join(tmpdir(), "nexar.json")))
})

test("Nexar's terms (lead-2): Octopart link on every line, no datasheets or images, never in the learner or catalog, never to Studio", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nx-"))
	const noUrl = await nexar(KEYS, fakeNexar({ ...PART, octopartUrl: undefined }).f, { cacheDir: dir })!.lookup("NE555P")
	assert.equal(noUrl?.productUrl, "https://octopart.com/search?q=NE555P", "a part without its page still links to Octopart")
	const odd = await nexar(KEYS, fakeNexar({ ...PART, octopartUrl: "https://evil.example/x" }).f, { cacheDir: mkdtempSync(join(tmpdir(), "nx-")) })!.lookup("NE555P")
	assert.match(odd!.productUrl!, /^https:\/\/octopart\.com\//)
	assert.equal(noUrl?.datasheetUrl, undefined)
	assert.equal(noUrl?.photoUrl, undefined)
	// Never kept: the learner doesn't ask Nexar, and a Nexar listing is never kept in a learned part (the catalog).
	const n = fakeNexar()
	assert.ok(!distributorsFrom(KEYS, n.f).some((d) => d.name === "nexar"))
	assert.equal(keepableListing(noUrl!), false)
	// Never to Studio: Studio's hubs get no shop keys, and nothing in cloud/ or the run files names Nexar.
	const studio = readFileSync(new URL("../cloud/server.ts", import.meta.url), "utf8")
	assert.doesNotMatch(studio, /shopKeys|nexar/i)
	// Cached only under the user's own cache folder, never in the repo.
	const { execFileSync } = await import("node:child_process")
	assert.equal(execFileSync("git", ["ls-files", "*nexar.json"], { encoding: "utf8" }).trim(), "")
	assert.ok(existsSync(join(dir, "nexar.json")))
})

test("Studio's wording for shop keys (step 4): a Docs page says what a key is, where it stays, how to add and remove it; Studio's parts popover points there", () => {
	const doc = readFileSync(new URL("../docs/shop-keys.md", import.meta.url), "utf8")
	assert.match(doc, /## What a key is/)
	assert.match(doc, /saved on your computer only, in `~\/\.bringup\/\.env`/)
	assert.match(doc, /never sent to Studio, never put in a design, and never given to the AI model/)
	for (const shop of ["digikey", "mouser", "nexar"]) assert.ok(doc.includes("# add one (or mouser, nexar), checked once") && SHOPS[shop], shop)
	assert.match(doc, /shops remove digikey/)
	assert.match(doc, /less than a day/)
	const page = readFileSync(new URL("../src/dashboard/page.html", import.meta.url), "utf8")
	assert.match(page, /if \(window\.BRINGUP_STUDIO\) row\.nextElementSibling.*href="\/docs\/shop-keys"/)
})

test("lead-6 F1: a shop that doesn't answer (GraphQL errors, HTTP 500, Mouser's Errors) is \"no answer\", never \"not listed\", and Nexar caches nothing", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nx-"))
	const spent = fakeNexar(PART, { errors: [{ message: "Quota exceeded" }], data: null })
	await assert.rejects(nexar(KEYS, spent.f, { cacheDir: dir })!.lookup("NE555P"), (e: Error) => e.message === "nexar: error answer", "the shop's own text isn't carried")
	assert.ok(!existsSync(join(dir, "nexar.json")) || Object.keys(JSON.parse(readFileSync(join(dir, "nexar.json"), "utf8")).parts).length === 0, "nothing cached")
	const [r] = await shopPricer(KEYS, spent.f, { cacheDir: dir, gapMs: 0 }).prices("NE555P")
	assert.equal(r.skipped, "no answer")
	assert.equal(r.found, false)
	const down = (async (url: string) => String(url).includes("oauth2/token") ? new Response(JSON.stringify({ access_token: "t", expires_in: 600 })) : String(url).includes("mouser") ? new Response(JSON.stringify({ Errors: [{ Message: "Invalid key" }] })) : new Response("", { status: 500 })) as typeof fetch
	const both = await shopPricer({ DIGIKEY_CLIENT_ID: "dkClientId0123456789abcdef", DIGIKEY_CLIENT_SECRET: "dkSecret0123456789abcdefXYZ", MOUSER_API_KEY: "0a1b2c3d-4e5f-6789-abcd-ef0123456789" }, down, { gapMs: 0 }).prices("NE555P")
	assert.deepEqual(both.map((x) => [x.shop, x.skipped]), [["digikey", "no answer"], ["mouser", "no answer"]])
	const said: string[] = []
	const home = mkdtempSync(join(tmpdir(), "home-"))
	const { mkdirSync, writeFileSync } = await import("node:fs")
	mkdirSync(join(home, ".bringup"))
	writeFileSync(join(home, ".bringup", ".env"), `NEXAR_CLIENT_ID=${KEYS.NEXAR_CLIENT_ID}\nNEXAR_CLIENT_SECRET=${KEYS.NEXAR_CLIENT_SECRET}\n`)
	await shopsCli(["price", "NE555P"], { home, fetch: spent.f, out: (x) => said.push(x) })
	assert.match(said.join("\n"), /no answer from the shop/)
	assert.doesNotMatch(said.join("\n"), /not listed/)
})

test("lead-6 F2 and §9.2: an expired answer leaves the disk at the next start without a lookup; removing the key or another app's key wipes the cache", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nx-"))
	let clock = Date.parse("2026-12-07T10:00:00Z")
	await nexar(KEYS, fakeNexar().f, { cacheDir: dir, now: () => clock })!.lookup("NE555P")
	const file = join(dir, "nexar.json")
	clock += NEXAR_CACHE_MS + 1
	nexar(KEYS, fakeNexar().f, { cacheDir: dir, now: () => clock })
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).parts, {}, "pruned on disk at start")
	clock = Date.parse("2026-12-07T10:00:00Z")
	await nexar(KEYS, fakeNexar().f, { cacheDir: dir, now: () => clock })!.lookup("NE555P")
	nexar({ ...KEYS, NEXAR_CLIENT_ID: "anotherClientId0123456789" }, fakeNexar().f, { cacheDir: dir, now: () => clock })
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).parts, {}, "another app's key: the old answers go")
	assert.doesNotMatch(readFileSync(file, "utf8"), /nxClientId|anotherClientId/, "the client id is stored only hashed")
	const home = mkdtempSync(join(tmpdir(), "home-"))
	const cache = join(home, ".bringup", "cache")
	await nexar(KEYS, fakeNexar().f, { cacheDir: cache })!.lookup("NE555P")
	assert.ok(existsSync(join(cache, "nexar.json")))
	await shopsCli(["remove", "nexar"], { home, out: () => {} })
	assert.ok(!existsSync(join(cache, "nexar.json")), "shops remove nexar erases the cache")
})

test("lead-6 label and N1: Nexar's row says it's across sellers; shops add nexar names Nexar's terms before asking for the key", async () => {
	const [r] = await shopPricer(KEYS, fakeNexar().f, { cacheDir: mkdtempSync(join(tmpdir(), "nx-")) }).prices("NE555P")
	assert.equal(r.note, "lowest authorised seller's price, stock across sellers")
	const said: string[] = []
	await shopsCli(["add", "nexar"], { home: mkdtempSync(join(tmpdir(), "home-")), fetch: fakeNexar().f, out: (x) => said.push(x), secret: async () => "" })
	assert.match(said.join("\n"), /The key is yours, under Nexar's terms, which you accept with the shop: https:\/\/nexar\.com\/api\/legal/)
})
