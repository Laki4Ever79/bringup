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
		assert.equal(robotsVerdict(r, "https://pololu.com/product/1").allowed, false)
	}
	assert.equal(classifyRobots(200, "text/plain", ROBOTS).kind, "rules")
	assert.equal(classifyRobots(200, "text/plain", "").kind, "rules", "an empty robots file: no rules")
})

test("the rules: the longest match wins, Allow wins a tie, * and $ work, Crawl-delay above the pace wins", () => {
	const r = classifyRobots(200, "text/plain", ROBOTS)
	const v = (path: string) => robotsVerdict(r, `https://pololu.com${path}`)
	assert.equal(v("/product/m5-bolt").allowed, true)
	assert.equal(v("/checkout/cart").allowed, false)
	assert.equal(v("/checkout/help").allowed, true)
	assert.equal(v("/checkout/help/more").allowed, false)
	assert.equal(v("/category/bolts?sort=price").allowed, false)
	assert.equal(v("/product/m5-bolt").delayMs, 10_000)
	assert.equal(robotsVerdict(classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n"), "https://pololu.com/a").delayMs, PACE_MS)
	// A group naming our token exactly beats "*"; a prefix of it ("bringup") names someone else (lead-6 G5).
	const ours = classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n\nUser-agent: Bringup-parts-check\nDisallow: /\n")
	assert.equal(robotsVerdict(ours, "https://pololu.com/product/1").allowed, false)
	const prefix = classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n\nUser-agent: bringup\nDisallow: /\n")
	assert.equal(robotsVerdict(prefix, "https://pololu.com/product/1").allowed, true)
	// Two groups for the same agent are merged.
	const split = classifyRobots(200, "text/plain", "User-agent: *\nDisallow: /a\n\nUser-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /b\n")
	assert.equal(robotsVerdict(split, "https://pololu.com/a/1").allowed, false)
	assert.equal(robotsVerdict(split, "https://pololu.com/b/1").allowed, false)
	assert.equal(robotsVerdict(split, "https://pololu.com/c/1").allowed, true)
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
	assert.equal((await checkOffer("https://pololu.com/product/1", opts(ok.f))).status, "live")
	assert.equal((await checkOffer("https://pololu.com/product/2", opts(ok.f))).status, "live")
	const no = await checkOffer("https://pololu.com/checkout/cart", opts(ok.f))
	assert.equal(no.status, "refused")
	assert.match(no.note, /disallows this page/)
	assert.deepEqual(ok.asked, ["https://pololu.com/robots.txt", "https://pololu.com/product/1", "https://pololu.com/product/2"])
	assert.deepEqual(slept, [10_000], "the second read waited the shop's Crawl-delay")
	// A bot check where robots.txt should be: no product page is ever requested.
	const wall = shop({ status: 200, type: "text/html", body: "<!doctype html><html>Just a moment...</html>" })
	const r = await checkOffer("https://analog.com/product/1", opts(wall.f))
	assert.equal(r.status, "refused")
	assert.match(r.note, /unknown, so no automated reads/)
	assert.deepEqual(wall.asked, ["https://analog.com/robots.txt"])
	// No robots file at all (404): read, at the human pace.
	const bare = shop({ status: 404, type: "text/html", body: "" })
	assert.equal((await checkOffer("https://sensirion.com/p/1", opts(bare.f))).status, "live")
})

test("our own bot name and a page saying what it does, no browser disguise (lead-6 G1)", async () => {
	assert.equal(USER_AGENT, "Oposum-parts-check/1.0 (+https://oposum.dev/parts-check)")
	assert.doesNotMatch(USER_AGENT, /Mozilla|X11/)
	const agents: string[] = []
	const f = (async (_u: string | URL, init?: RequestInit) => {
		agents.push(String((init?.headers as Record<string, string>)["User-Agent"]))
		return new Response("", { status: 404 })
	}) as unknown as typeof fetch
	await checkOffer("https://nxp.com/p/1", { fetch: f, gentle: true, sleep: async () => {}, clock: () => 0 })
	assert.deepEqual(agents, [USER_AGENT, USER_AGENT], "robots.txt and the page")
	const doc = readFileSync(join(import.meta.dirname, "..", "docs", "parts-check.md"), "utf8")
	assert.match(doc, /User-agent: Oposum-parts-check/)
	// A shop that opted out under the old name stays opted out.
	assert.equal(robotsVerdict(classifyRobots(200, "text/plain", "User-agent: *\nDisallow:\n\nUser-agent: Bringup-parts-check\nDisallow: /\n"), "https://nxp.com/p/1").allowed, false)
})

test("two checks of one shop at once take consecutive slots: the slot is reserved before the wait (lead-6 G4)", async () => {
	let t = 0
	const waits: number[] = []
	const f = (async () => new Response("", { status: 404 })) as unknown as typeof fetch
	const opts = { fetch: f, gentle: true, clock: () => t, sleep: async (ms: number) => { waits.push(ms) } }
	await Promise.all([checkOffer("https://lcsc.com/p/1", opts), checkOffer("https://lcsc.com/p/2", opts), checkOffer("https://lcsc.com/p/3", opts)])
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
		assert.equal((await checkOffer("https://adafruit.com/p/1", { ...base, fetch: f, now: day(8) })).status, "live")
		// A new run (another fetch: the in-memory cache is empty), 10 hours later: from disk, dated as first read.
		const again = await checkOffer("https://adafruit.com/p/1", { ...base, fetch: f.bind(null) as typeof fetch, now: day(18) })
		assert.equal(reads, 1)
		assert.equal(again.checkedAt, day(8)().toISOString())
		// After a day: read again.
		await checkOffer("https://adafruit.com/p/1", { ...base, fetch: f.bind(null) as typeof fetch, now: () => new Date(Date.UTC(2026, 11, 7, 9)) })
		assert.equal(reads, 2)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("a Disallow matches whatever the case, an Allow only exactly (lead-2, 8 Dec 2026: when in doubt we read less)", () => {
	// Mean Well's robots file disallows /upload; its spec sheets sit under /Upload/PDF/.
	const mw = classifyRobots(200, "text/plain", "User-agent: *\nDisallow: /upload\n")
	assert.equal(robotsVerdict(mw, "https://www.meanwell.com/Upload/PDF/LRS-350/LRS-350-SPEC.PDF").allowed, false)
	assert.equal(robotsVerdict(mw, "https://www.meanwell.com/upload/x.pdf").allowed, false)
	assert.equal(robotsVerdict(mw, "https://www.meanwell.com/Products.aspx").allowed, true)
	// A lower-case Allow doesn't open an upper-case path under a Disallow.
	const shop = classifyRobots(200, "text/plain", "User-agent: *\nDisallow: /Private\nAllow: /private/open\n")
	assert.equal(robotsVerdict(shop, "https://shop.example/Private/open/1").allowed, false)
	assert.equal(robotsVerdict(shop, "https://shop.example/private/open/1").allowed, true)
})

test("LCSC's product page is read under our bot's name, never a browser's (lookupLcsc sent \"Mozilla/5.0\" from 077f196d to 8 Dec 2026)", async () => {
	const { lookupLcsc } = await import("../src/tools/parts-search.ts")
	const { USER_AGENT } = await import("../src/tools/robots.ts")
	const seen: string[] = []
	const f = (async (_u: string, init?: RequestInit) => {
		seen.push(new Headers(init?.headers).get("user-agent") ?? "")
		return new Response("<html></html>", { status: 200 })
	}) as typeof fetch
	await lookupLcsc("C2838502", { fetch: f }).catch(() => null)
	assert.ok(seen.length > 0)
	assert.ok(seen.every((u) => u === USER_AGENT), seen.join(" | "))
})
