// No fetch path reads a link-only or held host (lead-6, 8 Dec 2026: "have the test prove no fetch path (learner, live price
// or datasheet read) accepts a link-only or held host"). The two paths that request a catalog or learned URL are the
// datasheet store (learn/docs.ts, which the learner and the distributors' datasheet reads go through) and the offer check
// (tools/offers.ts, every live price and stock read). Each is handed a fetch that fails the test if it is ever called.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createDocStore, unreadHosts } from "../src/learn/docs.ts"
import { checkOffer } from "../src/tools/offers.ts"
import { gatedFetch, NOT_READ_WHY, siteOf } from "../src/tools/gated-fetch.ts"
import { fetchRefused, LINK_ONLY_WHY, TERMS_LINK_ONLY, termsCleared, termsForbid } from "../src/tools/shop-terms.ts"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "./helpers.ts"

const LINK_ONLY = ["https://www.ti.com/lit/ds/symlink/drv8833.pdf", "https://www.intel.com/content/x.pdf", "https://dlcdnwebimgs.asus.com/x.pdf", "https://www.jst-mfg.com/product/pdf/eng/ePH.pdf", "https://github.com/TheRobotStudio/SO-ARM100", "https://ubuntu.com/x"]
const HELD = ["https://datasheets.raspberrypi.com/rpi5/raspberry-pi-5-mechanical-drawing.pdf", "https://www.st.com/resource/en/datasheet/vl53l0x.pdf", "https://www.diodes.com/assets/Datasheets/AP2112.pdf", "https://product.samsungsem.com/mlcc/CL05A105KA5NQN.do", "https://www.aosmd.com/pdfs/datasheet/AO4468.pdf", "https://fscdn.rohm.com/x.pdf", "https://thepihut.com/x", "https://jlcpcb.com/x"]
const never: typeof fetch = async (u) => assert.fail(`fetched ${String(u)}`)

test("a link-only host may be linked, never read; a held one neither", () => {
	assert.deepEqual(Object.keys(TERMS_LINK_ONLY).sort(), ["aliexpress.com", "aliexpress.ru", "aliexpress.us", "asus.com", "github.com", "intel.com", "jst-mfg.com", "pimoroni.com", "richtek.com", "ti.com", "ubuntu.com"])
	for (const u of LINK_ONLY) {
		assert.equal(termsForbid(u), null, u)
		assert.equal(termsCleared(u), true, `${u}: a link is allowed`)
		assert.equal(fetchRefused(u), LINK_ONLY_WHY, u)
	}
	for (const u of HELD) assert.ok(fetchRefused(u) && termsForbid(u), u)
	assert.equal(fetchRefused("https://www.pololu.com/product/2367"), null, "a cleared shop is read (gently)")
})

test("the datasheet store refuses every link-only and held URL without a request", async () => {
	const store = createDocStore(tempDir(), never)
	for (const u of [...LINK_ONLY, ...HELD]) {
		const r = await store.fetch(u, "datasheet")
		assert.ok("error" in r && /not fetched: /.test(r.error), `${u}: ${JSON.stringify(r)}`)
	}
})

test("the live offer check refuses every link-only and held URL without a request", async () => {
	for (const u of [...LINK_ONLY, ...HELD]) {
		const r = await checkOffer(u, { fetch: never, cacheDir: null, gentle: false })
		assert.equal(r.status, "refused", u)
		assert.equal(r.offer, null)
	}
})

// lead-6's R1: a copy stored before its host was held is not served, and its entry leaves the index.
test("a stored copy from a now-held or link-only host is not served, and leaves the index", async () => {
	const root = tempDir()
	const dir = join(root, ".cache/learn")
	mkdirSync(dir, { recursive: true })
	const u = "https://www.st.com/resource/en/datasheet/vl53l0x.pdf"
	const ok = "https://www.pololu.com/file/0J1487/x.pdf"
	const doc = (url: string, sha256: string) => ({ id: sha256.slice(0, 12), url, sha256, pages: 1, fetchedAt: "2026-11-09T00:00:00Z", kind: "datasheet" })
	writeFileSync(join(dir, "a".repeat(64) + ".pdf"), "%PDF-1.4")
	writeFileSync(join(dir, "b".repeat(64) + ".pdf"), "%PDF-1.4")
	writeFileSync(join(dir, "urls.json"), JSON.stringify({ [u]: doc(u, "a".repeat(64)), [ok]: doc(ok, "b".repeat(64)) }))
	const store = createDocStore(root, never)
	const r = await store.fetch(u, "datasheet")
	assert.ok("error" in r && /not fetched: /.test(r.error))
	assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, "urls.json"), "utf8"))), [ok], "the held entry is dropped, the cleared one kept")
	const kept = await store.fetch(ok, "datasheet")
	assert.ok(!("error" in kept), "a cleared host's stored copy is still served")
})

// lead-6's R2: a cleared URL that redirects to a held or link-only host is not followed there.
test("a redirect to a held or link-only host is refused before that host is requested, on both paths", async () => {
	const asked: string[] = []
	const hop = (to: string): typeof fetch => async (u) => {
		asked.push(String(u))
		if (String(u).includes("pololu.com")) return new Response(null, { status: 302, headers: { location: to } })
		return assert.fail(`followed to ${String(u)}`)
	}
	for (const to of ["https://www.ti.com/lit/ds/symlink/drv8833.pdf", "https://datasheets.raspberrypi.com/x.pdf"]) {
		const r = await createDocStore(tempDir(), hop(to)).fetch("https://www.pololu.com/file/x.pdf", "datasheet")
		assert.ok("error" in r && r.error.includes(`redirected to ${to}`), JSON.stringify(r))
		const o = await checkOffer("https://www.pololu.com/product/2367", { fetch: hop(to), cacheDir: null, gentle: false })
		assert.equal(o.status, "refused")
		assert.match(o.note, /redirects to /)
	}
	assert.ok(asked.every((u) => u.includes("pololu.com")), asked.join(", "))
})

// lead-6's N2 and scheme note: the offer path stays on the site whose robots file it read; nothing but http(s) is asked.
test("an offer redirect to another site, or to a non-http scheme, is refused before it is requested", async () => {
	const asked: string[] = []
	const hop = (to: string): typeof fetch => async (u) => {
		asked.push(String(u))
		if (String(u).endsWith("/product/2367")) return new Response(null, { status: 301, headers: { location: to } })
		return new Response("<html></html>", { status: 200 })
	}
	const other = await checkOffer("https://www.pololu.com/product/2367", { fetch: hop("https://www.adafruit.com/product/1"), cacheDir: null, gentle: false })
	assert.equal(other.status, "refused")
	assert.match(other.note, /another site than pololu\.com/)
	const file = await checkOffer("https://www.pololu.com/product/2367", { fetch: hop("file:///etc/passwd"), cacheDir: null, gentle: false })
	assert.equal(file.status, "refused")
	assert.match(file.note, /not http\(s\)/)
	const cdn = await checkOffer("https://www.pololu.com/product/2367", { fetch: hop("https://a.pololu-files.com/x"), cacheDir: null, gentle: false })
	assert.equal(cdn.status, "refused", "another registrable domain is another site")
	const same = await checkOffer("https://www.pololu.com/product/2367", { fetch: hop("https://pololu.com/product/2367/"), cacheDir: null, gentle: false })
	assert.notEqual(same.status, "refused", "the same site is followed")
	assert.ok(!asked.some((u) => /adafruit|passwd|pololu-files/.test(u)), asked.join(", "))
	assert.equal(siteOf("shop.co.uk"), "shop.co.uk")
	assert.equal(siteOf("www.ooznest.co.uk"), "ooznest.co.uk")
	assert.equal(siteOf("cdn.shopify.com"), "shopify.com")
})

test("with allowListed, a first URL on a host nobody has read is refused; without it, only the deny-list applies", async () => {
	const ok: typeof fetch = async () => new Response("x", { status: 200 })
	const r = await gatedFetch(ok, "https://maker.example/sheet.pdf", {}, { allowListed: true })
	assert.ok("refused" in r && r.refused === NOT_READ_WHY)
	assert.ok("res" in (await gatedFetch(ok, "https://maker.example/sheet.pdf")))
	assert.ok("res" in (await gatedFetch(ok, "https://www.pololu.com/product/2367", {}, { allowListed: true })))
})

// lead-2's ruling (b), 8 Dec 2026: the offer path is allow-listed; the datasheet path reads an unread maker host gently
// (robots.txt, paced, our own bot name) and queues the host for a terms read.
test("an offer on a shop nobody has read is refused unrequested; a maker's datasheet on an unread host is read gently and queued", async () => {
	const o = await checkOffer("https://newshop.example/p/1", { fetch: never, cacheDir: null, gentle: false })
	assert.equal(o.status, "refused")
	assert.match(o.note, /not on the allow-list/)
	const asked: { url: string; ua: string | null }[] = []
	const f: typeof fetch = async (u, init) => {
		asked.push({ url: String(u), ua: new Headers(init?.headers).get("user-agent") })
		if (String(u).endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /private/\n", { status: 200, headers: { "content-type": "text/plain" } })
		return new Response("%PDF-1.4 not really", { status: 200, headers: { "content-type": "application/pdf" } })
	}
	const root = tempDir()
	const store = createDocStore(root, f, { sleep: async () => {} })
	await store.fetch("https://www.newmaker-parts.com/ds/part.pdf", "datasheet")
	assert.equal(asked[0].url, "https://www.newmaker-parts.com/robots.txt", "robots.txt first")
	assert.match(asked[1].ua ?? "", /^Oposum-parts-check\//, "as our own bot")
	assert.deepEqual(Object.keys(unreadHosts(root)), ["newmaker-parts.com"])
	const r = await store.fetch("https://www.newmaker-parts.com/private/x.pdf", "datasheet")
	assert.ok("error" in r && /robots/i.test(r.error), JSON.stringify(r))
	assert.equal(asked.filter((a) => a.url.endsWith("/private/x.pdf")).length, 0, "a disallowed datasheet is never requested")
	// A cleared maker with an injected fetch: no robots read, not queued.
	const root2 = tempDir()
	const seen: string[] = []
	await createDocStore(root2, async (u) => (seen.push(String(u)), new Response("x", { status: 404 }))).fetch("https://www.espressif.com/x.pdf", "datasheet")
	assert.deepEqual(seen, ["https://www.espressif.com/x.pdf"])
	assert.deepEqual(unreadHosts(root2), {})
	// A reserved name (a mock's) skips robots, pacing and the queue.
	const root3 = tempDir()
	const mock: string[] = []
	await createDocStore(root3, async (u) => (mock.push(String(u)), new Response("x", { status: 404 }))).fetch("https://example.invalid/learn/a.pdf", "datasheet")
	assert.deepEqual(mock, ["https://example.invalid/learn/a.pdf"])
	assert.deepEqual(unreadHosts(root3), {})
})

test("AliExpress, its regional hosts and short links: a plain link only, never fetched (lead-6, 8 Dec 2026)", () => {
	for (const u of ["https://www.aliexpress.com/item/1.html", "https://de.aliexpress.com/item/1.html", "https://a.aliexpress.com/_abc", "https://s.click.aliexpress.com/e/_abc", "https://aliexpress.us/item/1.html", "https://aliexpress.ru/item/1.html"]) {
		assert.equal(termsCleared(u), true, u)
		assert.equal(fetchRefused(u), LINK_ONLY_WHY, u)
	}
})
