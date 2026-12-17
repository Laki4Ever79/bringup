// The circuit board in the design's cost (BRI-141, lead-2 4 Dec: the cost field is the design's whole cost): each LCSC
// part at LCSC's price for the assembled boards, from the dated listing offline, and JLCPCB's fees, unpriced while its
// terms forbid automated use (the user's BRI-147 G3 decision, 7 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { costChecks, costText, priceDesign, type Cost, type CostLine } from "../src/tools/cost.ts"
import { boardPartGroups, boardPrices, orderOf } from "../src/tools/board-cost.ts"
import { JLC } from "../src/package/build.ts"
import { FORBID_WHY } from "../src/tools/shop-terms.ts"

const NOW = () => new Date("2026-12-04T12:00:00Z")
const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE) => ({ values: { ...d, cnc: m } }) as unknown as ContractSnapshot
const withCost = (c: ContractSnapshot, cost: Cost) => ({ ...c, values: { ...c.values, cost } }) as ContractSnapshot
const blocking = (c: ContractSnapshot) => costChecks(c, { now: NOW }).filter((v) => v.severity !== "warn")

for (const [name, s] of [["printer", snap(PRINTER_DESIGN, PRINTER_MACHINE)], ["mill", snap(CNC_DESIGN, CNC_MACHINE)]] as const)
	test(`the ${name}'s cost holds every board part at LCSC's listed price for the assembled boards, JLCPCB's fees unpriced, and passes its own checks`, async () => {
		const cost = (await priceDesign(s, { live: false, now: NOW }))!
		const board = cost.lines.filter((l) => l.item === "board part")
		const groups = boardPartGroups(s)
		assert.equal(board.length, groups.length)
		for (const g of groups) {
			const l = board.find((x) => x.mpn === `${g.mpn} (${g.lcsc})`)!
			const listed = boardPrices().parts[g.lcsc]
			const want = listed ? orderOf(listed, g.refs.length * JLC.assembled) : { count: g.refs.length * JLC.assembled, unitUsd: null }
			assert.deepEqual([l.qty, l.unitUsd], [want.count, want.unitUsd], `${g.lcsc}: LCSC's order and its ladder step`)
			assert.equal(l.supplier, "LCSC")
			const read = boardPrices().parts[g.lcsc]?.stockAtRead
			// The stock's words carry the day of the part's own read (its listing's, else the file's), not a fixed day: a
			// re-read moves it (C44479, read again 10 Dec 2026).
			const day = (boardPrices().parts[g.lcsc] as { checked?: string } | undefined)?.checked ?? boardPrices().checkedAt
			if (typeof read === "number") assert.match(l.status, new RegExp(`^${read === 0 ? "out of stock at LCSC" : read < l.qty ? `fewer than the ${l.qty} needed at LCSC` : read < 5 * l.qty ? "low at LCSC: under 5 orders' worth" : "in stock at LCSC"}, read ${day}$`))
			assert.equal(l.url, `https://www.lcsc.com/product-detail/${g.lcsc}.html`)
			assert.match(l.basis, /LCSC's price for/)
		}
		const fees = cost.lines.filter((l) => l.supplier === "JLCPCB")
		assert.deepEqual(fees.map((l) => l.item), ["bare boards", "assembly setup", "stencil", "solder joints", "part loading"])
		assert.ok(fees.every((l) => l.lineUsd === null && l.url === null && l.why === FORBID_WHY))
		assert.deepEqual(blocking(withCost(s, cost)), [])
		assert.match(costText(cost), /= board parts at LCSC list prices \(an estimate\) \$[\d.]+ \+ bought parts \$[\d.]+/)
		assert.match(costText(cost), /; JLCPCB's fabrication, assembly and its own part prices are not included: its quote at upload gives them;/)
		assert.match(costText(cost), /unpriced: .*bare boards, assembly setup, stencil, solder joints, part loading/)
	})

test("a board line priced off its dated listing, or at another page, holds the cost; a board part change makes it stale", async () => {
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const i = cost.lines.findIndex((l) => l.item === "board part" && l.source === "listed")
	const cheap = structuredClone(cost)
	cheap.lines[i] = { ...cheap.lines[i], unitUsd: 0.0001, shopPrice: { price: 0.0001, currency: "USD" }, lineUsd: 0 }
	cheap.totalUsd = Math.round(cheap.lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0) * 100) / 100
	assert.ok(blocking(withCost(s, cheap)).some((v) => v.kind === "price-listing" && /dated LCSC listing/.test(v.message)))
	const moved = structuredClone(cost)
	moved.lines[i] = { ...moved.lines[i], url: "https://example.com/cheap" }
	assert.ok(blocking(withCost(s, moved)).some((v) => v.kind === "price-listing"))
	const fewer = { ...s, values: { ...s.values, parts: s.values.parts!.slice(1) } } as ContractSnapshot
	assert.ok(blocking(withCost(fewer, cost)).some((v) => v.kind === "cost-stale"))
})

test("the generator's support parts: a caveat until the board is built, then its fab BOM's extra parts at the same LCSC basis", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { withSupportParts } = await import("../src/tools/cost.ts")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.equal(cost.support, "pending")
	// Counted with the unpriced lines, so a short total can't pass for a full one (lead-2, 9 Dec 2026).
	assert.deepEqual(cost.unpriced.at(-1), { item: "board support parts", mpn: "", why: "not counted until the board is built (no fab BOM yet)" }, "in the data, not only the words")
	assert.match(costText(cost), new RegExp(`plus ${cost.unpriced.length} unpriced: .*board support parts not counted until the board is built \\(no fab BOM yet\\)`))
	const own = new Set(boardPartGroups(s).map((p) => p.lcsc))
	const extra = Object.entries(boardPrices().parts).find(([k]) => !own.has(k))!
	const dir = mkdtempSync(join(tmpdir(), "bringup-support-"))
	try {
		const bom = join(dir, "bom.csv")
		// No fab BOM in the run's folder: the board didn't build, and the total says what it lacks.
		const unbuilt = withSupportParts(cost, s, bom)
		assert.equal(unbuilt.support, "unbuilt")
		assert.equal(unbuilt.totalUsd, cost.totalUsd)
		assert.equal(unbuilt.unpriced.length, cost.unpriced.length, "the marker replaced, not added twice")
		assert.deepEqual(unbuilt.unpriced.at(-1), { item: "board support parts", mpn: "", why: "not counted: the board didn't build (no fab BOM)" })
		assert.match(costText(unbuilt), new RegExp(`plus ${unbuilt.unpriced.length} unpriced: .*board support parts not counted: the board didn't build \\(no fab BOM\\)`))
		const mine = boardPartGroups(s)[0]
		writeFileSync(bom, `Comment,Designator,Footprint,LCSC\n${mine.mpn},"${mine.refs.join(",")}",x,${mine.lcsc}\n${extra[1].mpn},"R90,R91,R92",0402,${extra[0]}\nMYSTERY,"C99",0402,C1\n`)
		const all = withSupportParts(cost, s, bom)
		assert.equal(all.support, "priced")
		const sup = all.lines.filter((l) => l.item === "board support part")
		const o = orderOf(extra[1], 6)
		assert.deepEqual(sup.map((l) => [l.mpn, l.qty, l.lineUsd]), [[`${extra[1].mpn} (${extra[0]})`, o.count, Math.round(o.unitUsd! * o.count * 100) / 100], ["MYSTERY (C1)", 2, null]])
		assert.equal(sup[1].why, "no LCSC price read yet for this part")
		assert.match(sup[0].basis, /added by the board generator/)
		assert.equal(all.totalUsd, Math.round((cost.totalUsd! + sup[0].lineUsd!) * 100) / 100)
		assert.doesNotMatch(costText(all), /when the board is built/)
		assert.match(costText(all), /unpriced: .*MYSTERY \(C1\)/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("LCSC's listing: at least its minimum, in its steps above that, at the ladder's step for that count", () => {
	const l = { minQty: 100, multiple: 100, ladder: [{ from: 100, usd: 0.0078 }, { from: 1000, usd: 0.0059 }] }
	assert.deepEqual(orderOf(l, 2), { count: 100, unitUsd: 0.0078 })
	assert.deepEqual(orderOf(l, 101), { count: 200, unitUsd: 0.0078 })
	assert.deepEqual(orderOf(l, 1000), { count: 1000, unitUsd: 0.0059 })
	assert.deepEqual(orderOf({ minQty: 1, multiple: 1, ladder: [{ from: 1, usd: 0.4675 }, { from: 10, usd: 0.37 }] }, 2), { count: 2, unitUsd: 0.4675 })
	// The SHT40 (C2909890): LCSC doesn't list Sensirion's part (lead-6, 7 Dec 2026), so its line says so.
	assert.equal(boardPrices().notListed?.C2909890?.checked, "2026-12-07")
	// Every listed part is consistent: its ladder starts at its minimum, which is a whole number of its steps.
	const p = boardPrices()
	assert.equal(p.checkedAt, "2026-12-07")
	for (const [c, x] of Object.entries(p.parts)) {
		assert.equal(x.ladder[0].from, x.minQty, c)
		assert.equal(x.minQty % x.multiple, 0, c)
		assert.ok(x.ladder.every((s, i) => s.usd > 0 && (i === 0 || s.from > x.ladder[i - 1].from)), c)
	}
})

test("a bare board has a cost too (pricing is mandatory in every design run): missing until priced, then its parts and JLCPCB's fees (unpriced)", async () => {
	const { unpricedFixture } = await import("./fixture.ts")
	const s = unpricedFixture() as ContractSnapshot
	assert.ok(!s.values.mechanics && !s.values.arm && !s.values.cnc && boardPartGroups(s).length > 0, "a plain board with LCSC parts")
	const missing = blocking(s)
	assert.deepEqual(missing.map((v) => v.kind), ["cost-stale"])
	assert.match(missing[0].message, /board parts and no cost yet/)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.ok(cost.lines.length > 0 && cost.lines.every((l) => l.supplier === "LCSC" || l.supplier === "JLCPCB"))
	assert.deepEqual(blocking(withCost(s, cost)), [])
	assert.match(costText(cost), /= board parts at LCSC list prices \(an estimate\) \$[\d.]+/)
	// No parts at all: nothing to price yet, nothing held.
	const empty = { ...s, values: { ...s.values, parts: [] } } as ContractSnapshot
	assert.equal(await priceDesign(empty, { live: false, now: NOW }), null)
	assert.deepEqual(blocking(empty), [])
})

test("the board's size makes the cost stale only across JLCPCB's price tier: a free-tier retry that grows the board 1 mm doesn't (rover-nofr)", async () => {
	const { fixtureContract } = await import("./fixture.ts")
	const s = fixtureContract() as ContractSnapshot
	const o = s.values.outline!
	assert.ok(o.widthMm < 99 && o.heightMm < 99, "the fixture fits the 100 mm tier")
	assert.deepEqual(blocking(s), [], "priced and current")
	const sized = (w: number, h: number) => ({ ...s, values: { ...s.values, outline: { ...o, widthMm: w, heightMm: h } } }) as ContractSnapshot
	// 1 mm wider, and again: same price, the cost stays current.
	assert.deepEqual(blocking(sized(o.widthMm + 1, o.heightMm)), [])
	assert.deepEqual(blocking(sized(o.widthMm + 2, o.heightMm + 1)), [])
	// Past 100 mm the bare boards have no fixed price: the cost is stale until priced again, then unpriced at a quote.
	const big = sized(120, o.heightMm)
	assert.deepEqual(blocking(big).map((v) => v.kind), ["cost-stale"])
	const cost = (await priceDesign(big, { live: false, now: NOW }))!
	assert.equal(cost.lines.find((l) => l.item === "bare boards")!.lineUsd, null)
	assert.deepEqual(blocking(withCost(big, cost)), [])
	// 2 -> 4 layers leaves the fixed tier: stale (lead-2).
	const four = { ...s, values: { ...s.values, outline: { ...o, layers: 4 } } } as ContractSnapshot
	assert.deepEqual(blocking(four).map((v) => v.kind), ["cost-stale"])
	// One more of a part already on the board (its quantity): stale.
	const p0 = s.values.parts!.find((p) => p.lcsc)!
	const more = { ...s, values: { ...s.values, parts: [...s.values.parts!, { ...p0, ref: "R99" }] } } as ContractSnapshot
	assert.deepEqual(blocking(more).map((v) => v.kind), ["cost-stale"])
})

test("after the board is built, the cost matches its fab BOM line for line: a part the BOM orders and the cost lacks is a stale cost, pricing again with the BOM fills it, a priced part the BOM lacks is a warning (lead-2, 8 Dec 2026)", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const groups = boardPartGroups(s)
	const own = new Set(groups.map((p) => p.lcsc))
	const extra = Object.entries(boardPrices().parts).find(([k]) => !own.has(k))!
	const dir = mkdtempSync(join(tmpdir(), "bringup-fabmatch-"))
	try {
		const fabBom = join(dir, "bom.csv")
		const rows = groups.map((p) => `${p.mpn},"${p.refs.join(",")}",x,${p.lcsc}`)
		writeFileSync(fabBom, `Comment,Designator,Footprint,LCSC\n${rows.join("\n")}\n100nF,"C90,C91,C92,C93",0402,${extra[0]}\n`)
		const stale = costChecks(withCost(s, cost), { now: NOW, fabBom }).filter((v) => v.kind === "cost-stale")
		assert.equal(stale.length, 1)
		assert.match(stale[0].message, new RegExp(`doesn't match the built board's parts list \\(fab/bom\\.csv\\): 100nF \\(${extra[0]}\\) x ${4 * JLC.assembled}: no cost line`))
		// Pricing again with the board's fab BOM takes the support part in, and the check is quiet.
		const filled = (await priceDesign(s, { live: false, now: NOW, fabBom }))!
		assert.equal(filled.support, "priced")
		assert.ok(filled.lines.some((l) => l.item === "board support part" && l.mpn.endsWith(`(${extra[0]})`)))
		assert.deepEqual(costChecks(withCost(s, filled), { now: NOW, fabBom }).filter((v) => v.kind === "cost-stale" || v.kind === "price-listing"), [])
		// A board part the built board lacks (the BOM without the first group): said, not held on.
		writeFileSync(fabBom, `Comment,Designator,Footprint,LCSC\n${rows.slice(1).join("\n")}\n100nF,"C90,C91,C92,C93",0402,${extra[0]}\n`)
		const w = costChecks(withCost(s, filled), { now: NOW, fabBom }).filter((v) => v.kind === "price-listing")
		assert.equal(w.length, 1)
		assert.equal(w[0].severity, "warn")
		assert.match(w[0].message, new RegExp(`\\(${groups[0].lcsc}\\)`))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("the cost is matched only against this revision's fab BOM: not a stale board's, and not the last good board a failed build left behind (rover mock without Freerouting, 8 Dec 2026: U6 added, its builds failed, the old BOM warned)", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { BringupState } = await import("../src/runtime.ts")
	const { currentFabBom } = await import("../src/contract/consistency.ts")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const groups = boardPartGroups(s)
	const dir = mkdtempSync(join(tmpdir(), "bringup-fabstale-"))
	try {
		// The old board's BOM: built before the first part group was added.
		writeFileSync(join(dir, "bom.csv"), `Comment,Designator,Footprint,LCSC\n${groups.slice(1).map((p) => `${p.mpn},"${p.refs.join(",")}",x,${p.lcsc}`).join("\n")}\n`)
		const board = { fabDir: dir } as never
		const fabKinds = (o: { boardStale?: boolean; boardFailed?: boolean }) =>
			costChecks(withCost(s, cost), { now: NOW, fabBom: currentFabBom({ board }, o) }).filter((v) => /fab\/bom\.csv|built board's parts list/.test(v.message)).map((v) => v.kind)
		assert.deepEqual(fabKinds({}), ["price-listing"], "a current board's BOM is compared")
		assert.deepEqual(fabKinds({ boardStale: true }), [])
		assert.deepEqual(fabKinds({ boardFailed: true }), [], "a failed build's leftover board is not this revision's")

		// The same test where pricing takes the BOM (contract-tools.ts): the run state's currentFabBom.
		const st = new BringupState(dir)
		;(st.artifacts as Record<string, unknown>).board = { fabDir: dir }
		assert.equal(st.currentFabBom(), undefined, "no inputs recorded: not built")
		st.artifactInputs.board = { parts: 0 }
		assert.equal(st.currentFabBom(), join(dir, "bom.csv"))
		st.artifactFailures.board = "tscircuit build failed"
		assert.equal(st.currentFabBom(), undefined, "the latest build failed")
		delete st.artifactFailures.board
		st.artifactInputs.board = { parts: 1 }
		assert.equal(st.currentFabBom(), undefined, "built from another parts version")
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("a board part its maker marks NRND says so on its cost line and in words, never as a contract warning (U1's C3-MINI-1-N4, lead-2 8 Dec 2026)", async () => {
	const { boardLines } = await import("../src/tools/board-cost.ts")
	const { lifecycleText } = await import("../src/contract/part-unverified.ts")
	const { ROVER_BOARD } = await import("../src/inference/scripts.ts")
	const rover = { revision: 3, versions: {}, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as unknown as ContractSnapshot
	const lines = boardLines(rover, null)
	const u1 = lines.find((l) => l.mpn.includes("C2838502"))!
	assert.equal(u1.lifecycle?.status, "NRND")
	assert.deepEqual(u1.lifecycle?.recommended, ["ESP32-C3-MINI-1-N4X", "ESP32-C3-MINI-1-H4X"])
	assert.equal(lines.filter((l) => l.lifecycle).length, 1)
	assert.equal(lifecycleText(u1.lifecycle!), "Espressif marks ESP32-C3-MINI-1-N4 not recommended for new designs (NRND); recommended: ESP32-C3-MINI-1-N4X, ESP32-C3-MINI-1-H4X (ESP32-C3-MINI-1 & MINI-1U datasheet v2.2, Table 1-1, read 8 Dec 2026: -N4 NRND, chip revision v0.4; -N4X and -H4X Recommended, revision v1.1): https://documentation.espressif.com/esp32-c3-mini-1_datasheet_en.pdf")
})

// lead-2, 8 Dec 2026, ruling (b): a contract's cost lines carry stock in words with the read's date, never a count, so a
// stock read never changes the contract (cad's audit found "658900 in stock at LCSC's read 2026-12-08" in a stored line).
test("no cost line's status carries a stock count: words and the read's date only, offline and live", async () => {
	const { stockWords } = await import("../src/tools/board-cost.ts")
	assert.deepEqual([stockWords(0, 10, "2026-12-08"), stockWords(4, 10, "2026-12-08"), stockWords(40, 10, "2026-12-08"), stockWords(658900, 100, "2026-12-08"), stockWords(5171, 2, null)], [
		"out of stock at LCSC, read 2026-12-08",
		"fewer than the 10 needed at LCSC, read 2026-12-08",
		"low at LCSC: under 5 orders' worth, read 2026-12-08",
		"in stock at LCSC, read 2026-12-08",
		"in stock at LCSC, read live",
	])
	const { ROVER_BOARD } = await import("../src/inference/scripts.ts")
	const rover = { revision: 3, versions: {}, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as unknown as ContractSnapshot
	const offline = (await priceDesign(rover, { live: false, now: NOW }))!
	const shop = (async (input: string | URL | Request) => {
		const url = String(input)
		if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } })
		const c = /product-detail\/(C\d+)\.html$/.exec(url)?.[1]
		return new Response(c ? `<html>"productCode":"${c}","productModel":"x","split":1,"minBuyNumber":1,"stockNumber":658900,"productPriceList":[{"ladder":1,"usdPrice":0.5}],"end":1</html>` : "", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	const live = (await priceDesign(rover, { live: true, now: NOW, fetch: shop, gentle: false }))!
	const counted = [...offline.lines, ...live.lines].filter((l) => /\d{2,}/.test(l.status.replace(/\d{4}-\d{2}-\d{2}( \d{2}:\d{2} UTC)?/g, "")) && /stock/.test(l.status))
	assert.deepEqual(counted.map((l) => `${l.item} ${l.mpn}: ${l.status}`), [])
	assert.ok(live.lines.some((l) => /^in stock at LCSC, read \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/.test(l.status)), "the live read is in words too, with its time")
})

// lead-6's review of the gentle reads, 8 Dec 2026: "anything shown as "live" stock or price should show that time, since
// after this change "live" can be 24 h old". A read kept in the day cache comes back with the time it was made.
test("a cached live read shows the time it was read, not 'live'", async () => {
	const { mkdtempSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { lookupLcsc } = await import("../src/tools/parts-search.ts")
	const { readTime } = await import("../src/tools/board-cost.ts")
	const dir = mkdtempSync(join(tmpdir(), "bringup-readat-"))
	let reads = 0
	const shop = (async (input: string | URL | Request) => {
		const url = String(input)
		if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } })
		reads++
		const c = /product-detail\/(C\d+)\.html$/.exec(url)?.[1]
		return new Response(c ? `<html>"productCode":"${c}","productModel":"x","split":1,"minBuyNumber":1,"stockNumber":900,"productPriceList":[{"ladder":1,"usdPrice":0.5}],"end":1</html>` : "", { status: 200, headers: { "content-type": "text/html" } })
	}) as typeof fetch
	const t0 = Date.parse("2026-12-09T08:05:00Z")
	const first = await lookupLcsc("C967633", { fetch: shop, gentle: false, cacheDir: dir, now: () => t0 })
	assert.equal(first.readAt, t0)
	// Ten hours later, from the disk (another fetch, so no memory hit): the same answer, still dated 08:05.
	const later = await lookupLcsc("C967633", { fetch: (async (i: string | URL | Request) => shop(i)) as typeof fetch, gentle: false, cacheDir: dir, now: () => t0 + 10 * 3600_000 })
	assert.equal(reads, 1, "read once")
	assert.equal(later.readAt, t0)
	assert.equal(readTime(later.readAt), "2026-12-09 08:05 UTC")
	assert.equal(readTime(undefined), null)
})

test("a design part the board generator also places: its line takes the fab BOM's references, counted and named, and fabBomMismatch catches the line that lacked them", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { withSupportParts } = await import("../src/tools/cost.ts")
	const { fabBomMismatch } = await import("../src/tools/board-cost.ts")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	// A part whose order is exactly what its references need, so one more reference makes the order short (the AHT20's
	// 10 uF on the design's own C19702, BRI-173).
	const g = boardPartGroups(s).find((p) => {
		const l = boardPrices().parts[p.lcsc]
		return l && orderOf(l, p.refs.length * JLC.assembled).count === p.refs.length * JLC.assembled
	})!
	const dir = mkdtempSync(join(tmpdir(), "bringup-support-"))
	try {
		const bom = join(dir, "bom.csv")
		const rows = boardPartGroups(s).map((p) => `${p.mpn},"${[...p.refs, ...(p.lcsc === g.lcsc ? ["X90"] : [])].join(",")}",x,${p.lcsc}`)
		writeFileSync(bom, `Comment,Designator,Footprint,LCSC\n${rows.join("\n")}\n`)
		assert.deepEqual(fabBomMismatch(cost.lines, bom)!.missing, [`${g.mpn} (${g.lcsc}): ${g.refs.length * JLC.assembled} priced, the board needs ${(g.refs.length + 1) * JLC.assembled}`])
		const all = withSupportParts(cost, s, bom)
		const l = all.lines.find((x) => x.item === "board part" && x.mpn.endsWith(`(${g.lcsc})`))!
		const want = orderOf(boardPrices().parts[g.lcsc], (g.refs.length + 1) * JLC.assembled)
		assert.deepEqual([l.qty, l.unitUsd], [want.count, want.unitUsd])
		assert.match(l.basis, new RegExp(`^with the board generator's X90 \\(the same part\\); LCSC's price for ${want.count}: ${g.refs.length + 1} on each of ${JLC.assembled} assembled boards \\(${[...g.refs, "X90"].join(", ")}\\)`))
		assert.equal(all.lines.filter((x) => x.mpn.endsWith(`(${g.lcsc})`)).length, 1, "one line for the part, no support line")
		assert.deepEqual(fabBomMismatch(all.lines, bom)!.missing, [])
		const priced = all.lines.filter((x) => x.lineUsd !== null)
		assert.equal(all.totalUsd, Math.round(priced.reduce((n, x) => n + x.lineUsd!, 0) * 100) / 100)
		assert.equal(all.listed, priced.filter((x) => x.source === "listed").length)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("a VAT-inclusive EU price says its VAT and the price without it for a buyer outside the EU; the total keeps the shop's price", async () => {
	const { exportVatNote } = await import("../src/tools/cost.ts")
	const { costLineText } = await import("../src/timeline/cost-words.js")
	// BerryBase's wheels, a pair at EUR 6.60 incl. VAT, the rate assumed from the shop's country (lead-6's wording, 9 Dec 2026).
	const note = exportVatNote({ vat: "inc", vatCountry: "DE", shopPrice: { price: 6.6, currency: "EUR" }, packs: 1 })
	assert.deepEqual(note, { vatNote: "incl. VAT; VAT rate assumed from the shop's country (19 %, Germany); about €5.55 if the shop deducts VAT on export, not confirmed" })
	assert.deepEqual(exportVatNote({ vat: "ex", vatCountry: "DE", shopPrice: { price: 6.6, currency: "EUR" }, packs: 1 }), {})
	assert.deepEqual(exportVatNote({ vat: "inc", shopPrice: { price: 6.6, currency: "EUR" }, packs: 1 }), {}, "no country: no claim")
	assert.deepEqual(exportVatNote({ vat: "inc", vatCountry: "GB", shopPrice: { price: 6.6, currency: "GBP" }, packs: 1 }), {}, "outside the EU")
	const line: CostLine = { item: "wheel", mpn: "POLOLU-1430", qty: 2, packs: 1, supplier: "BerryBase", url: null, shopPrice: { price: 6.6, currency: "EUR" }, unitUsd: 7.15, lineUsd: 7.15, source: "listed", estimatedRate: true, rate: 1.0827, vat: "inc", ...note, basis: "", status: "out of stock" }
	assert.equal(costLineText(line), "wheel ×2: $7.15 (incl. VAT; VAT rate assumed from the shop's country (19 %, Germany); about €5.55 if the shop deducts VAT on export, not confirmed, listed, €6.60 at 1.0827 USD/EUR, an estimate; out of stock at BerryBase)")
})

test("a cost whose board's support parts aren't counted is never complete: its unpriced data, its words, Studio's page and the guide all say so", async () => {
	const { mkdtempSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { withSupportParts } = await import("../src/tools/cost.ts")
	const { withSupportMarker } = await import("../src/timeline/cost-words.js")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const dir = mkdtempSync(join(tmpdir(), "bringup-support-"))
	try {
		const unbuilt = withSupportParts(cost, s, join(dir, "bom.csv"))
		for (const c of [cost, unbuilt]) {
			// Every surface judges by the cost's own unpriced data (Studio's page and the guide through costText, the
			// report's ripple cells and an MCP client by the array): the marker is in it.
			assert.ok(c.unpriced.some((u) => u.item === "board support parts"), `${c.support}: marked in cost.unpriced`)
			assert.ok(c.unpriced.length > 0)
			assert.match(costText(c), /board support parts not counted/)
		}
		// Even every other line priced: a no-fab-BOM cost still has one unpriced entry.
		const allPriced = { ...unbuilt, unpriced: unbuilt.unpriced.filter((u) => u.item === "board support parts") }
		assert.equal(allPriced.unpriced.length, 1)
		assert.match(costText(allPriced), /plus 1 unpriced: board support parts not counted: the board didn't build \(no fab BOM\)/)
		// A cost saved before the marker existed gets it from its support status.
		const old = { ...cost, unpriced: cost.unpriced.filter((u) => u.item !== "board support parts") }
		assert.equal(withSupportMarker(old).length, cost.unpriced.length)
		assert.match(costText(old), /board support parts not counted until the board is built/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("the fab BOM naming a design part by other references is flagged, never added; a merge over a live price says the live read's count", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { mergeFabRefs } = await import("../src/tools/board-cost.ts")
	const { costLineText } = await import("../src/timeline/cost-words.js")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const g = boardPartGroups(s)[0]
	const dir = mkdtempSync(join(tmpdir(), "bringup-support-"))
	try {
		const bom = join(dir, "bom.csv")
		// The design's refs renamed on the board (U1 -> U91 and one more): nothing merged, the line flags it.
		const renamed = [...g.refs.map((r) => `${r}9`), "X90"]
		writeFileSync(bom, `Comment,Designator,Footprint,LCSC\n${g.mpn},"${renamed.join(",")}",x,${g.lcsc}\n`)
		const merged = mergeFabRefs(cost.lines, s, bom)
		const was = cost.lines.find((x) => x.mpn.endsWith(`(${g.lcsc})`))!
		const now = merged.find((x) => x.mpn.endsWith(`(${g.lcsc})`))!
		assert.deepEqual([now.qty, now.lineUsd], [was.qty, was.lineUsd], "not added: no double count")
		assert.equal(now.bomNote, `the fab BOM lists ${renamed.join(", ")} for this part, not the design's ${g.refs.join(", ")}: not merged, check the board's bom.csv`)
		assert.match(costLineText(now), /not merged, check the board's bom\.csv\)$/)
		// A live-priced line the merge prices again from the listing says so.
		writeFileSync(bom, `Comment,Designator,Footprint,LCSC\n${g.mpn},"${[...g.refs, "X90"].join(",")}",x,${g.lcsc}\n`)
		const live = cost.lines.map((x) => (x === was ? { ...x, source: "live" as const } : x))
		const again = mergeFabRefs(live, s, bom).find((x) => x.mpn.endsWith(`(${g.lcsc})`))!
		assert.match(again.basis, new RegExp(`^with the board generator's X90 \\(the same part\\); listed price, the live read was for ${was.qty}; `))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
