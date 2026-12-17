// One source of truth for a part's latest LCSC read (lead-2, 9 Dec 2026): the dated listing (catalog/lcsc-prices.json)
// and the catalog's lcscCheck (catalog/parts.json) disagreed on the SHT40's date, so the cost card and the order README
// named different reads. Both surfaces, and what is offered as a choice, now show the newest.
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { boardLines } from "../src/tools/board-cost.ts"
import { notOrderableLines } from "../src/tools/fab.ts"
import { latestLcscRead, newestRead } from "../src/tools/lcsc-read.ts"
import { loadCatalog, notOrderable } from "../src/tools/parts-search.ts"
import { fixtureContract } from "./fixture.ts"

const ROOT = resolve(import.meta.dirname, "..")
type Entry = { mpn: string; lcsc?: string; lcscCheck?: unknown }
// A root whose catalog has the given edits: the listing's file and the catalog's checks.
function rootWith(edit: (prices: any, parts: Entry[]) => void): string {
	const dir = mkdtempSync(join(tmpdir(), "lcsc-read-"))
	cpSync(join(ROOT, "catalog"), join(dir, "catalog"), { recursive: true })
	const prices = JSON.parse(readFileSync(join(dir, "catalog/lcsc-prices.json"), "utf8"))
	const parts = JSON.parse(readFileSync(join(dir, "catalog/parts.json"), "utf8")) as Entry[]
	edit(prices, parts)
	writeFileSync(join(dir, "catalog/lcsc-prices.json"), JSON.stringify(prices))
	writeFileSync(join(dir, "catalog/parts.json"), JSON.stringify(parts))
	return dir
}
const line = (root: string, lcsc: string) => boardLines(fixtureContract(), null, root).find((l) => l.mpn.endsWith(`(${lcsc})`))!

test("the newest read wins; on the same day, a page found gone wins over one found listed", () => {
	const listed = { checked: "2026-12-07", found: true, stock: 10, where: "a" }
	const gone = { checked: "2026-12-09", found: false, stock: null, where: "b" }
	assert.equal(newestRead([listed, gone]), gone)
	assert.equal(newestRead([{ ...gone, checked: "2026-12-06" }, listed]), listed)
	assert.equal(newestRead([listed, { ...gone, checked: "2026-12-07" }])?.found, false)
	assert.equal(newestRead([]), null)
})

test("two disagreeing dates: the cost card and the order README both name the newer read (the SHT40, listing 7 Dec, catalog 9 Dec)", () => {
	const root = rootWith((_prices, parts) => {
		const sht = parts.find((p) => p.lcsc === "C2909890")!
		sht.lcscCheck = { checked: "2026-12-09", found: false, where: "LCSC product page C2909890: Page Not Found" }
	})
	const cost = line(root, "C2909890")
	assert.equal(cost.lineUsd, null)
	assert.equal(cost.why, "not listed at LCSC at the read 2026-12-09")
	assert.equal(cost.status, "not listed at LCSC, read 2026-12-09")
	const [blocker] = notOrderableLines(fixtureContract(), root)
	assert.match(blocker, /BLOCKS THE ORDER: U\d+ SHT40-AD1B-R2 \(C2909890\).*, checked 2026-12-09\)/)
	assert.doesNotMatch(cost.why + cost.status + blocker, /2026-12-0[78]/)
})

test("a newer listing over an older 'not found' check: priced, its stock in words with the newer date, no blocker, offered again", () => {
	const root = rootWith((prices) => {
		prices.parts.C2909890 = { mpn: "SHT40-AD1B-R2", minQty: 1, multiple: 1, ladder: [{ from: 1, usd: 0.9 }], stockAtRead: 5000, checked: "2026-12-10" }
	})
	const cost = line(root, "C2909890")
	assert.equal(typeof cost.lineUsd, "number")
	assert.equal(cost.status, "in stock at LCSC, read 2026-12-10")
	assert.equal(cost.why, undefined)
	assert.deepEqual(notOrderableLines(fixtureContract(), root), [])
	const sht = loadCatalog(root).find((p) => p.lcsc === "C2909890")!
	assert.equal(notOrderable(sht, root), false)
	assert.equal(latestLcscRead("C2909890", sht.lcscCheck, root)?.checked, "2026-12-10")
})

test("a listed, priced part whose newer check found its page gone: unpriced and blocking, on both surfaces", () => {
	const root = rootWith((_prices, parts) => {
		const ldo = parts.find((p) => p.lcsc === "C841192")!
		ldo.lcscCheck = { checked: "2026-12-09", found: false, where: "LCSC product page C841192: Page Not Found" }
	})
	const before = line(ROOT, "C841192")
	assert.equal(typeof before.lineUsd, "number", "priced from the 7 Dec listing")
	const cost = line(root, "C841192")
	assert.equal(cost.lineUsd, null)
	assert.equal(cost.status, "not listed at LCSC, read 2026-12-09")
	assert.ok(notOrderableLines(fixtureContract(), root).some((l) => /RT9080-33GJ5 \(C841192\).*, checked 2026-12-09\)/.test(l)))
	assert.equal(notOrderable(loadCatalog(root).find((p) => p.lcsc === "C841192")!, root), true)
})

test("filter(notOrderable) still works: the index a filter passes is never taken for a root", () => {
	assert.deepEqual(loadCatalog(ROOT).filter(notOrderable).map((p) => p.mpn).sort(), ["SHT40-AD1B-R2", "SHTC3-TR-2.5KS"])
})

// lead-6's audit of 4138d4c5 (9 Dec 2026).
test("A: a live read that brought nothing (failed, refused, bot check) doesn't price a part whose newest read found its page gone", () => {
	const root = rootWith((_prices, parts) => {
		parts.find((p) => p.lcsc === "C841192")!.lcscCheck = { checked: "2026-12-09", found: false, where: "LCSC product page C841192: Page Not Found" }
	})
	const unknown = { stock: null, priceUsd: null, inStock: null }
	const cost = boardLines(fixtureContract(), new Map([["C841192", unknown]]) as any, root).find((l) => l.mpn.endsWith("(C841192)"))!
	assert.equal(cost.lineUsd, null)
	assert.equal(cost.status, "not listed at LCSC, read 2026-12-09")
	assert.equal(cost.why, "not listed at LCSC at the read 2026-12-09")
})

test("B: a timestamp counts as its day (a same-day 'gone' still wins), and an undated read is never the newest", () => {
	const found = { checked: "2026-12-08T15:06:17Z", found: true, stock: 10, where: "a" }
	const gone = { checked: "2026-12-08", found: false, stock: null, where: "b" }
	assert.equal(newestRead([found, gone]), gone)
	const undated = { checked: undefined as unknown as string, found: true, stock: 5, where: "c" }
	assert.equal(newestRead([undated, gone]), gone)
	assert.equal(newestRead([gone, undated]), gone)
	assert.equal(newestRead([{ ...undated, checked: "yesterday" }]), null)
})

test("D: stock from a newer catalog check over an older listing's price: the line says both dates", () => {
	const root = rootWith((_prices, parts) => {
		parts.find((p) => p.lcsc === "C841192")!.lcscCheck = { checked: "2026-12-09", found: true, stock: 90000, where: "LCSC product page C841192: listed" }
	})
	const cost = line(root, "C841192")
	assert.equal(typeof cost.lineUsd, "number")
	assert.equal(cost.status, "in stock at LCSC, read 2026-12-09; price from LCSC's read 2026-12-07")
})

// BRI-184 (lead-3, 9 Dec 2026): "a live "not found" from the cache should count as a read dated today". Only LCSC's
// real "Page Not Found" answer (read 9 Dec 2026 for C2909890: HTTP 200, that title, no record of the part) is kept as
// found: false; a bot check or a refusal stays unknown and is never kept (lead-6's audit A).
test("BRI-184: a live 'Page Not Found' kept today is the part's newest read: unpriced, blocking, not offered", async () => {
	const { lcscGone, lookupLcsc } = await import("../src/tools/parts-search.ts")
	const gonePage = `<html><head><title>Page Not Found | LCSC</title></head><body>"productCode":"C999","stockNumber":5</body></html>`
	assert.equal(lcscGone(gonePage, "C841192"), true)
	assert.equal(lcscGone(gonePage.replace("C999", "C841192"), "C841192"), false, "a page that carries the part's record is not gone")
	assert.equal(lcscGone("<html><title>Just a moment...</title>Checking your browser</html>", "C841192"), false, "a bot check is not 'not found'")

	const dir = mkdtempSync(join(tmpdir(), "lcsc-gone-"))
	const t = Date.parse("2026-12-10T09:30:00Z")
	const page = (body: string, status = 200) => (async () => new Response(body, { status, headers: { "content-type": "text/html" } })) as unknown as typeof fetch
	// A bot check and a 403: unknown, nothing kept.
	assert.deepEqual(await lookupLcsc("C841192", { fetch: page("<html><title>Just a moment...</title></html>"), gentle: false, cacheDir: dir, now: () => t }), { stock: null, priceUsd: null, inStock: null })
	assert.deepEqual(await lookupLcsc("C841192", { fetch: page("no", 403), gentle: false, cacheDir: dir, now: () => t }), { stock: null, priceUsd: null, inStock: null })
	assert.equal(latestLcscRead("C841192", null, ROOT, { dir, now: t })?.found, true, "still the 7 Dec listing")
	// LCSC's "Page Not Found": kept, dated by the read.
	assert.deepEqual(await lookupLcsc("C841192", { fetch: page(gonePage), gentle: false, cacheDir: dir, now: () => t }), { stock: null, priceUsd: null, inStock: null, found: false, readAt: t })
	const read = latestLcscRead("C841192", null, ROOT, { dir, now: t + 3600_000 })!
	assert.deepEqual([read.checked, read.found, read.where], ["2026-12-10", false, "LCSC product page C841192: Page Not Found (read live 2026-12-10 09:30 UTC)"])
	assert.equal(latestLcscRead("C841192", null, ROOT, null)?.found, true, "liveCache null leaves the cache out")

	// The surfaces read the user's cache: point it at this one, at today's date.
	const saved = process.env.XDG_CACHE_HOME
	const { mkdirSync } = await import("node:fs")
	const xdg = mkdtempSync(join(tmpdir(), "xdg-"))
	mkdirSync(join(xdg, "bringup"))
	const now = Date.now()
	writeFileSync(join(xdg, "bringup", "lcsc-lookups.json"), JSON.stringify({ C841192: { at: now - 60_000, value: { stock: null, priceUsd: null, inStock: null, found: false, readAt: now - 60_000 } } }))
	process.env.XDG_CACHE_HOME = xdg
	try {
		const today = new Date(now - 60_000).toISOString().slice(0, 10)
		const cost = line(ROOT, "C841192")
		assert.equal(cost.lineUsd, null, "the older listed price isn't used")
		assert.equal(cost.status, `not listed at LCSC, read ${today}`)
		assert.ok(notOrderableLines(fixtureContract(), ROOT).some((l) => l.includes("(C841192)") && l.includes(today)), "the order README's blocker names today")
		assert.equal(notOrderable(loadCatalog(ROOT).find((p) => p.lcsc === "C841192")!, ROOT), true)
	} finally {
		if (saved === undefined) delete process.env.XDG_CACHE_HOME
		else process.env.XDG_CACHE_HOME = saved
	}
})

// 9 Dec Studio walk (lead-5): a live "Page Not Found" reached the line only through the day's disk cache, so a run
// whose cache was off (an injected fetch, a cache that can't be written) priced the part from its old listing.
test("a live 'Page Not Found' in this run's reads makes the line unpriced and dated, cache or not", () => {
	const readAt = Date.parse("2026-12-10T09:30:00Z")
	const reads = new Map([["C841192", { stock: null, priceUsd: null, inStock: null, found: false as const, readAt }]])
	const line = boardLines(fixtureContract(), reads as never, ROOT).find((l) => l.mpn.includes("(C841192)"))!
	assert.equal(line.lineUsd, null)
	assert.equal(line.status, "not listed at LCSC, read 2026-12-10")
	assert.equal(line.why, "not listed at LCSC at the read 2026-12-10")
})
