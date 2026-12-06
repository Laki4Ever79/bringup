// Shops read gently (src/tools/robots.ts). The user, 6 Dec 2026 (relayed by lead-2): "Allowed, gently (Recommended)";
// lead-6's rule: a robots.txt answer that isn't a robots file means unknown, so no automated reads; a plain 404 means none.
import { test } from "node:test"
import assert from "node:assert/strict"
import { classifyRobots, PACE_MS, robotsVerdict, USER_AGENT } from "../src/tools/robots.ts"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkOffer } from "../src/tools/offers.ts"

const ROBOTS = `# a shop's rules
User-agent: *
Disallow: /checkout
Disallow: /*?sort=
Allow: /checkout/help$
Crawl-delay: 10

User-agent: BadBot
Disallow: /
`

test("lead-6's rule: a 404 is no rules; a web page, a bot check, a 403 or a 5xx is unknown, so no reads", () => {
	assert.equal(classifyRobots(404, "text/html", "").kind, "none")
	assert.equal(classifyRobots(410, "", "").kind, "none")
	for (const [status, type, body] of [
		[200, "text/html; charset=utf-8", "<!doctype html><html><body>Just a moment...</body></html>"],
		[200, "text/plain", "<html><body>Checking your browser</body></html>"],
		[200, "text/plain", "Please enable JavaScript and cookies to continue"],
		[403, "text/plain", ""],
		[503, "text/plain", ""],
	] as const) {
		const r = classifyRobots(status, type, body)
		assert.equal(r.kind, "unknown", `${status} ${type}`)
		assert.equal(robotsVerdict(r, "https://shop.example/product/1").allowed, false)
	}
	assert.equal(classifyRobots(200, "text/plain", ROBOTS).kind, "rules")
	assert.equal(classifyRobots(200, "text/plain", "").kind, "rules", "an empty robots file: no rules")
})

test("the rules: the longest match wins, Allow wins a tie, * and $ work, Crawl-delay above the pace wins", () => {
	const r = classifyRobots(200, "text/plain", ROBOTS)
	const v = (path: string) => robotsVerdict(r, `https://shop.example${path}`)
	assert.equal(v("/product/m5-bolt").allowed, true)
	assert.equal(v("/checkout/cart").allowed, false)
	assert.equal(v("/checkout/help").allowed, true)
	assert.equal(v("/checkout/help/more").allowed, false)
	assert.equal(v("/category/bolts?sort=price").allowed, false)
	assert.equal(v("/product/m5-bolt").delayMs, 10_000)
	assert.equal(robotsVerdict(classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n"), "https://shop.example/a").delayMs, PACE_MS)
	// A group naming our token exactly beats "*"; a prefix of it ("bringup") names someone else (lead-6 G5).
	const ours = classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n\nUser-agent: Bringup-parts-check\nDisallow: /\n")
	assert.equal(robotsVerdict(ours, "https://shop.example/product/1").allowed, false)
	const prefix = classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n\nUser-agent: bringup\nDisallow: /\n")
	assert.equal(robotsVerdict(prefix, "https://shop.example/product/1").allowed, true)
	// Two groups for the same agent are merged.
	const split = classifyRobots(200, "text/plain", "User-agent: *\nDisallow: /a\n\nUser-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /b\n")
	assert.equal(robotsVerdict(split, "https://shop.example/a/1").allowed, false)
	assert.equal(robotsVerdict(split, "https://shop.example/b/1").allowed, false)
	assert.equal(robotsVerdict(split, "https://shop.example/c/1").allowed, true)
})

function shop(robots: { status: number; type: string; body: string }) {
	const asked: string[] = []
	const f = (async (u: string | URL) => {
		const url = String(u)
		asked.push(url)
		if (url.endsWith("/robots.txt")) return new Response(robots.body, { status: robots.status, headers: { "content-type": robots.type } })
		const offer = { "@type": "Product", name: "bolt", offers: { "@type": "Offer", price: "0.20", priceCurrency: "GBP", availability: "https://schema.org/InStock" } }
		return new Response(`<html><script type="application/ld+json">${JSON.stringify(offer)}</script></html>`, { status: 200, headers: { "content-type": "text/html" } })
	}) as unknown as typeof fetch
	return { f, asked }
}

test("checkOffer: robots.txt read once per shop, a disallowed or unknown page never requested, reads paced per shop", async () => {
	let t = 0
	const slept: number[] = []
	const opts = (f: typeof fetch) => ({ fetch: f, gentle: true, clock: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms } })
	const ok = shop({ status: 200, type: "text/plain", body: ROBOTS })
	assert.equal((await checkOffer("https://shop.example/product/1", opts(ok.f))).status, "live")
	assert.equal((await checkOffer("https://shop.example/product/2", opts(ok.f))).status, "live")
	const no = await checkOffer("https://shop.example/checkout/cart", opts(ok.f))
	assert.equal(no.status, "refused")
	assert.match(no.note, /disallows this page/)
	assert.deepEqual(ok.asked, ["https://shop.example/robots.txt", "https://shop.example/product/1", "https://shop.example/product/2"])
	assert.deepEqual(slept, [10_000], "the second read waited the shop's Crawl-delay")
	// A bot check where robots.txt should be: no product page is ever requested.
	const wall = shop({ status: 200, type: "text/html", body: "<!doctype html><html>Just a moment...</html>" })
	const r = await checkOffer("https://wall.example/product/1", opts(wall.f))
	assert.equal(r.status, "refused")
	assert.match(r.note, /unknown, so no automated reads/)
	assert.deepEqual(wall.asked, ["https://wall.example/robots.txt"])
	// No robots file at all (404): read, at the human pace.
	const bare = shop({ status: 404, type: "text/html", body: "" })
	assert.equal((await checkOffer("https://bare.example/p/1", opts(bare.f))).status, "live")
})

test("our own bot name and a page saying what it does, no browser disguise (lead-6 G1)", async () => {
	assert.match(USER_AGENT, /^Bringup-parts-check\/1\.0 \(\+https:\/\/\S+parts-check\.md\)$/)
	assert.doesNotMatch(USER_AGENT, /Mozilla|X11/)
	const agents: string[] = []
	const f = (async (_u: string | URL, init?: RequestInit) => {
		agents.push(String((init?.headers as Record<string, string>)["User-Agent"]))
		return new Response("", { status: 404 })
	}) as unknown as typeof fetch
	await checkOffer("https://ua.example/p/1", { fetch: f, gentle: true, sleep: async () => {}, clock: () => 0 })
	assert.deepEqual(agents, [USER_AGENT, USER_AGENT], "robots.txt and the page")
	const doc = readFileSync(join(import.meta.dirname, "..", "docs", "parts-check.md"), "utf8")
	assert.match(doc, /User-agent: Bringup-parts-check/)
})

test("two checks of one shop at once take consecutive slots: the slot is reserved before the wait (lead-6 G4)", async () => {
	let t = 0
	const waits: number[] = []
	const f = (async () => new Response("", { status: 404 })) as unknown as typeof fetch
	const opts = { fetch: f, gentle: true, clock: () => t, sleep: async (ms: number) => { waits.push(ms) } }
	await Promise.all([checkOffer("https://pace.example/p/1", opts), checkOffer("https://pace.example/p/2", opts), checkOffer("https://pace.example/p/3", opts)])
	assert.deepEqual(waits.sort((a, b) => a - b), [PACE_MS, 2 * PACE_MS])
})

test("a page read once is kept on disk for a day: a second run doesn't read it again", async () => {
	const dir = mkdtempSync(join(tmpdir(), "bringup-offer-cache-"))
	try {
		let reads = 0
		const f = (async (u: string | URL) => {
			if (String(u).endsWith("/robots.txt")) return new Response("", { status: 404 })
			reads++
			const offer = { "@type": "Product", offers: { "@type": "Offer", price: "1.50", priceCurrency: "USD", availability: "InStock" } }
			return new Response(`<html><script type="application/ld+json">${JSON.stringify(offer)}</script></html>`, { status: 200 })
		}) as unknown as typeof fetch
		const day = (h: number) => () => new Date(Date.UTC(2026, 11, 6, h))
		const base = { gentle: true, cacheDir: dir, sleep: async () => {}, clock: () => 0 }
		assert.equal((await checkOffer("https://disk.example/p/1", { ...base, fetch: f, now: day(8) })).status, "live")
		// A new run (another fetch: the in-memory cache is empty), 10 hours later: from disk, dated as first read.
		const again = await checkOffer("https://disk.example/p/1", { ...base, fetch: f.bind(null) as typeof fetch, now: day(18) })
		assert.equal(reads, 1)
		assert.equal(again.checkedAt, day(8)().toISOString())
		// After a day: read again.
		await checkOffer("https://disk.example/p/1", { ...base, fetch: f.bind(null) as typeof fetch, now: () => new Date(Date.UTC(2026, 11, 7, 9)) })
		assert.equal(reads, 2)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
