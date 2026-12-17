// Every live read of a shop's page goes through the gentle path (src/tools/gentle-get.ts, or the offer check's own in
// offers.ts): terms, robots.txt, a human pace, our bot's name (lead-2, 8 Dec 2026, after lookupLcsc was found reading LCSC
// as "Mozilla/5.0" with no robots check since 077f196d, shipped in 0.4.3).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { lookupLcsc } from "../src/tools/parts-search.ts"
import { USER_AGENT } from "../src/tools/robots.ts"

const ROOT = join(import.meta.dirname, "..")
const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n)
		return n === "node_modules" ? [] : statSync(p).isDirectory() ? files(p) : /\.(ts|js|mjs|cjs|sh)$/.test(n) ? [p] : []
	})
// The files in src/ and scripts/ allowed to reach the network at all, each with its reason (lead-6's review of f1524b78:
// a URL in a variable passes any host grep, so the list is of FILES; a new network call anywhere else fails here).
const NETWORK_FILES: Record<string, string> = {
	"src/tools/gentle-get.ts": "the gentle path: terms, robots.txt, pace, our name",
	"src/tools/gated-fetch.ts": "the gentle path's request: the terms gate on every redirect hop",
	"src/tools/robots.ts": "the gentle path's robots.txt read",
	"src/learn/docs.ts": "the datasheet store: the terms gate, robots.txt and pace on its own",
	"src/setup/shops.ts": "distributor APIs with the user's key (their API terms; hosts checked below)",
	"src/learn/distributors.ts": "distributor APIs with the user's key (their API terms; hosts checked below)",
	"src/learn/reader.ts": "the model provider's API (the user's key)",
	"src/learn/runtime.ts": "the model provider's API (the user's key)",
	"src/runner/ask.ts": "the model provider's API (the user's key)",
	"src/setup/ai.ts": "the model provider's API, to check the user's key",
	"src/setup/domains.ts": "pinned tool downloads the user's setup asks for (uv from github.com, checksummed)",
	"src/setup/cli.ts": "pinned tool downloads the user's setup asks for (checksummed)",
	"src/setup/setup.ts": "pinned tool downloads the user's setup asks for (curl, checksummed)",
	"src/ros/provision.ts": "a ROS install script for the user's own machine (apt and GitHub releases)",
	"src/connector/client.ts": "the user's own Studio host",
	"src/connector/login.ts": "the user's own Studio host",
	"src/connector/loopback.ts": "the user's own Studio host",
	"src/connector/machine.ts": "the user's own Studio host",
	"src/connector/sim-cache.ts": "the user's own Studio host",
	"scripts/adopt-boards.ts": "a developer script: pinned Arduino core source files from raw.githubusercontent.com",
	"scripts/pin-node.ts": "a developer script: nodejs.org's checksum list",
	"scripts/billing-walk.ts": "a developer script: a local test server",
	"scripts/ci-smoke.mjs": "CI: 127.0.0.1",
	"scripts/ci-installers.ts": "CI: our own installer",
	"scripts/install.sh": "our own installer, run by the user",
	"scripts/record-footage.ts": "a developer script: a browser on our local dashboard",
}
// The distributor API files may name only these hosts in a request (lead-6: a page read added there would pass otherwise).
const API_HOSTS = new Set(["api.digikey.com", "api.mouser.com", "api.nexar.com", "identity.nexar.com", "api.openai.com"])
// Ways out: fetch under any name, Node's http(s) clients, undici, curl or wget, a browser's goto.
const OUT = [
	/(?<![.\w])fetch\s*\(/,
	/\bfetchImpl\s*\(/,
	/\.fetchImpl\s*\(/,
	/(?:await|return)\s+f\s*\(\s*[^)\s]/,
	/\bhttps?\.(?:request|get)\s*\(/,
	/from\s+["'](?:node:)?https?["']/,
	/\bundici\b/,
	/\b(?:curl|wget)\s+-/,
	/\.goto\s*\(/,
]
const code = (l: string) => !/^\s*(\/\/|\*|#)/.test(l)
const networkLines = (p: string) =>
	readFileSync(p, "utf8")
		.split("\n")
		.flatMap((l, i) => (code(l) && OUT.some((r) => r.test(l)) ? [{ n: i + 1, l }] : []))

test("only the listed files in src/ and scripts/ reach the network; each says why", () => {
	const bad: string[] = []
	for (const p of [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts"))]) {
		const rel = relative(ROOT, p).replaceAll("\\", "/")
		if (NETWORK_FILES[rel]) continue
		// The dashboard's browser code talks to its own server; a node:http server (createServer) is not a request.
		if (rel.startsWith("src/dashboard/") && rel.endsWith(".js")) continue
		for (const { n, l } of networkLines(p)) if (!/createServer|type IncomingMessage|import type/.test(l)) bad.push(`${rel}:${n}: ${l.trim().slice(0, 120)}`)
	}
	assert.deepEqual(bad, [])
})

test("the distributor API files request only the API hosts", () => {
	const bad: string[] = []
	for (const rel of ["src/setup/shops.ts", "src/learn/distributors.ts"])
		for (const { n, l } of networkLines(join(ROOT, rel)))
			for (const m of l.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) if (!API_HOSTS.has(m[1].toLowerCase())) bad.push(`${rel}:${n}: ${m[1]}`)
	assert.deepEqual(bad, [])
})

test("the guard sees a URL held in a variable, Node's https, curl and a browser", () => {
	for (const l of ["const r = await fetch(url)", "return f(link.url)", "await deps.fetchImpl(u)", "https.get(u, cb)", 'import { request } from "node:https"', "execSync(`curl -fsSL ${u}`)", "await page.goto(u)"]) assert.ok(OUT.some((r) => r.test(l)), l)
	for (const l of ["await deps.store.fetch(url)", "const f = opts.fetch ?? fetch", "return await f()"]) assert.ok(!OUT.some((r) => r.test(l)), l)
})

test("no server code or script sends a browser's name", () => {
	const bad = [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts"))]
		.filter((p) => !(relative(ROOT, p).startsWith("src/dashboard/") && p.endsWith(".js")))
		.flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (code(l) && /["'`][^"'`]*\b(?:Mozilla|Chrome|Safari)\/[\d.]/.test(l) ? [`${relative(ROOT, p)}:${i + 1}`] : [])))
	assert.deepEqual(bad, [])
})

test("gentle: false is ignored with the real fetch: robots.txt is still asked (lead-6's G1)", async () => {
	const real = globalThis.fetch
	const asked: string[] = []
	globalThis.fetch = (async (input: string | URL | Request) => {
		asked.push(String(input))
		return new Response("<html>Checking your browser…</html>", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	try {
		const live = await lookupLcsc("C2838502", { gentle: false, cacheDir: null })
		assert.deepEqual(live, { stock: null, priceUsd: null, inStock: null })
	} finally {
		globalThis.fetch = real
	}
	assert.deepEqual(asked, ["https://www.lcsc.com/robots.txt"])
})

test("the day's cache: an entry of the wrong shape, or from the future, is a miss, never a price", async () => {
	const dir = mkdtempSync(join(tmpdir(), "lcsc-cache-"))
	const now = Date.parse("2026-12-08T12:00:00Z")
	writeFileSync(join(dir, "lcsc-lookups.json"), JSON.stringify({ C1: { at: now - 1000, value: { stock: "lots", priceUsd: 0.01, inStock: true } }, C2: { at: now + 3600_000, value: { stock: 5, priceUsd: 0.01, inStock: true } }, C3: { at: now - 1000, value: { stock: 5, priceUsd: 0.02, inStock: true } }, C4: { at: now - 1000, value: { stock: 5, priceUsd: 0.02, inStock: true, readAt: "today" } } }))
	const asked: string[] = []
	const refusing = (async (input: string | URL | Request) => {
		asked.push(String(input))
		return new Response("<html>bot check</html>", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	assert.deepEqual(await lookupLcsc("C1", { fetch: refusing, cacheDir: dir, now: () => now }), { stock: null, priceUsd: null, inStock: null })
	assert.deepEqual(await lookupLcsc("C2", { fetch: refusing, cacheDir: dir, now: () => now }), { stock: null, priceUsd: null, inStock: null })
	// An entry kept before values carried their read time is dated by the time it was kept; a read time that isn't one is a miss.
	assert.deepEqual(await lookupLcsc("C3", { fetch: refusing, cacheDir: dir, now: () => now }), { stock: 5, priceUsd: 0.02, inStock: true, readAt: now - 1000 })
	assert.deepEqual(await lookupLcsc("C4", { fetch: refusing, cacheDir: dir, now: () => now }), { stock: null, priceUsd: null, inStock: null })
	assert.ok(asked.length > 0 && asked.every((u) => u.endsWith("/robots.txt")))
})

test("an LCSC lookup asks robots.txt first, under our bot's name, and reads nothing when the answer isn't a robots file", async () => {
	const asked: { url: string; ua: string | null }[] = []
	const botCheck = (async (input: string | URL | Request, init?: RequestInit) => {
		asked.push({ url: String(input), ua: new Headers(init?.headers).get("user-agent") })
		return new Response("<html>Checking your browser…</html>", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	const live = await lookupLcsc("C2838502", { fetch: botCheck })
	assert.deepEqual(live, { stock: null, priceUsd: null, inStock: null })
	assert.deepEqual(asked.map((a) => a.url), ["https://www.lcsc.com/robots.txt"])
	assert.ok(asked.every((a) => a.ua === USER_AGENT), JSON.stringify(asked))
})

test("an allowed LCSC lookup reads the product page once, under our bot's name, after robots.txt", async () => {
	const asked: { url: string; ua: string | null }[] = []
	const shop = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input)
		asked.push({ url, ua: new Headers(init?.headers).get("user-agent") })
		if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } })
		return new Response(`<html>"productCode":"C2838502","productModel":"ESP32-C3-MINI-1-N4","split":1,"minBuyNumber":1,"stockNumber":5171,"productPriceList":[{"ladder":1,"usdPrice":3.1567}],"end":1</html>`, { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	const live = await lookupLcsc("C2838502", { fetch: shop })
	assert.equal(live.stock, 5171)
	assert.deepEqual(asked.map((a) => a.url), ["https://www.lcsc.com/robots.txt", "https://www.lcsc.com/product-detail/C2838502.html"])
	assert.ok(asked.every((a) => a.ua === USER_AGENT), JSON.stringify(asked))
})

// lead-2, 9 Dec 2026 (BRI-176): one search per shop per part; the same search again is refused before any request.
test("a shop's search runs once per set of words in a run; a second, in any form, is refused without a request", async () => {
	const { gentleGet, searchKey } = await import("../src/tools/gentle-get.ts")
	assert.equal(searchKey("https://opencircuit.shop/search?q=pololu+1430"), "opencircuit.shop 1430 pololu")
	assert.equal(searchKey("https://opencircuit.shop/search/pololu%201430"), "opencircuit.shop 1430 pololu")
	assert.equal(searchKey("https://www.melopero.com/?s=Pololu+1430&post_type=product"), "melopero.com 1430 pololu")
	assert.equal(searchKey("https://www.gotron.be/catalogsearch/result/?q=pololu+1430"), "gotron.be 1430 pololu")
	assert.equal(searchKey("https://opencircuit.shop/product/pololu-wheel-80-10mm-pair-black"), null)
	let asked = 0
	const f = (async () => {
		asked++
		return new Response("<html>results</html>", { status: 200, headers: { "content-type": "text/html" } })
	}) as unknown as typeof fetch
	const url = "https://opencircuit.shop/search?q=pololu+1430"
	const first = await gentleGet(url, { fetch: f, gentle: false })
	assert.ok("res" in first, "the first search is read")
	assert.equal(asked, 1)
	const again = await gentleGet("https://opencircuit.shop/search/Pololu%201430", { fetch: f, gentle: false })
	assert.ok("refused" in again && /already searched opencircuit.shop/.test(again.refused))
	assert.equal(asked, 1, "the repeat was never requested")
	const other = await gentleGet("https://opencircuit.shop/search?q=adafruit+4401", { fetch: f, gentle: false })
	assert.ok("res" in other, "another part's search is its own")
	assert.equal(asked, 2)
})
