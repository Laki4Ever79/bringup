// The circuit board in the design's cost (BRI-141, lead-2 4 Dec: the cost field is the design's whole cost): each LCSC
// part at JLCPCB's assembly price for the assembled boards, from the dated listing offline, and JLCPCB's fees.
import { test } from "node:test"
import assert from "node:assert/strict"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { costChecks, costText, priceDesign, type Cost } from "../src/tools/cost.ts"
import { boardPartGroups, boardPrices, orderOf } from "../src/tools/board-cost.ts"
import { JLC } from "../src/package/build.ts"

const NOW = () => new Date("2026-12-04T12:00:00Z")
const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE) => ({ values: { ...d, cnc: m } }) as unknown as ContractSnapshot
const withCost = (c: ContractSnapshot, cost: Cost) => ({ ...c, values: { ...c.values, cost } }) as ContractSnapshot
const blocking = (c: ContractSnapshot) => costChecks(c, { now: NOW }).filter((v) => v.severity !== "warn")

for (const [name, s] of [["printer", snap(PRINTER_DESIGN, PRINTER_MACHINE)], ["mill", snap(CNC_DESIGN, CNC_MACHINE)]] as const)
	test(`the ${name}'s cost holds every board part at JLCPCB's listed price for the assembled boards, the fees, and passes its own checks`, async () => {
		const cost = (await priceDesign(s, { live: false, now: NOW }))!
		const board = cost.lines.filter((l) => l.supplier === "JLCPCB assembly")
		const groups = boardPartGroups(s)
		assert.equal(board.length, groups.length)
		for (const g of groups) {
			const l = board.find((x) => x.mpn === `${g.mpn} (${g.lcsc})`)!
			const listed = boardPrices().parts[g.lcsc]
			const want = listed ? orderOf(listed, g.refs.length * JLC.assembled) : { count: g.refs.length * JLC.assembled, unitUsd: null }
			assert.deepEqual([l.qty, l.unitUsd], [want.count, want.unitUsd], `${g.lcsc}: JLCPCB's order and its ladder step`)
			assert.match(l.basis, /JLCPCB assembly price/)
		}
		assert.ok(cost.lines.some((l) => l.item === "assembly setup" && l.lineUsd === JLC.setupUsd))
		assert.deepEqual(blocking(withCost(s, cost)), [])
		assert.match(costText(cost), /= board parts \$[\d.]+ \+ JLCPCB fees \(estimate, shipping excluded\) \$[\d.]+ \+ bought parts \$[\d.]+/)
	})

test("a board line priced off its dated listing, or at another page, holds the cost; a board part change makes it stale", async () => {
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const i = cost.lines.findIndex((l) => l.supplier === "JLCPCB assembly" && l.source === "listed")
	const cheap = structuredClone(cost)
	cheap.lines[i] = { ...cheap.lines[i], unitUsd: 0.0001, shopPrice: { price: 0.0001, currency: "USD" }, lineUsd: 0 }
	cheap.totalUsd = Math.round(cheap.lines.reduce((n, l) => n + (l.lineUsd ?? 0), 0) * 100) / 100
	assert.ok(blocking(withCost(s, cheap)).some((v) => v.kind === "price-listing" && /dated JLCPCB listing/.test(v.message)))
	const moved = structuredClone(cost)
	moved.lines[i] = { ...moved.lines[i], url: "https://example.com/cheap" }
	assert.ok(blocking(withCost(s, moved)).some((v) => v.kind === "price-listing"))
	const fewer = { ...s, values: { ...s.values, parts: s.values.parts!.slice(1) } } as ContractSnapshot
	assert.ok(blocking(withCost(fewer, cost)).some((v) => v.kind === "cost-stale"))
})

test("the generator's support parts: a caveat until the board is built, then its fab BOM's extra parts at the same JLCPCB basis", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { withSupportParts } = await import("../src/tools/cost.ts")
	const s = snap(PRINTER_DESIGN, PRINTER_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.equal(cost.support, "pending")
	assert.match(costText(cost), /plus the support parts the board generator adds when the board is built/)
	const own = new Set(boardPartGroups(s).map((p) => p.lcsc))
	const extra = Object.entries(boardPrices().parts).find(([k]) => !own.has(k))!
	const dir = mkdtempSync(join(tmpdir(), "bringup-support-"))
	try {
		const bom = join(dir, "bom.csv")
		assert.equal(withSupportParts(cost, s, bom), cost, "no fab BOM: unchanged")
		const mine = boardPartGroups(s)[0]
		writeFileSync(bom, `Comment,Designator,Footprint,LCSC\n${mine.mpn},"${mine.refs.join(",")}",x,${mine.lcsc}\n${extra[1].mpn},"R90,R91,R92",0402,${extra[0]}\nMYSTERY,"C99",0402,C1\n`)
		const all = withSupportParts(cost, s, bom)
		assert.equal(all.support, "priced")
		const sup = all.lines.filter((l) => l.item === "board support part")
		const o = orderOf(extra[1], 6)
		assert.deepEqual(sup.map((l) => [l.mpn, l.qty, l.lineUsd]), [[`${extra[1].mpn} (${extra[0]})`, o.count, Math.round(o.unitUsd! * o.count * 100) / 100], ["MYSTERY (C1)", 2, null]])
		assert.match(sup[0].basis, /added by the board generator/)
		assert.equal(all.totalUsd, Math.round((cost.totalUsd! + sup[0].lineUsd!) * 100) / 100)
		assert.doesNotMatch(costText(all), /when the board is built/)
		assert.match(costText(all), /unpriced: .*board support part/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("lead-6's audit: JLCPCB's own page decides class, minimum order, attrition and through-hole joints (B1-B3)", async () => {
	const p = boardPrices()
	// B1: the TP4054 is extended on JLCPCB's page (the jlcsearch mirror said preferred): it pays the loading fee.
	assert.equal(p.parts.C32574.class, "extended")
	// A basic 0402 resistor: JLCPCB orders at least 20, plus its attrition, at the ladder's step for that count.
	const r = p.parts.C25744
	assert.equal(r.class, "basic")
	assert.deepEqual(orderOf(r, 2), { count: Math.max(r.minQty, 2 + r.attrition), unitUsd: r.ladder[0].usd })
	// B2: a through-hole part JLCPCB solders by hand: its joints at the through-hole rate, ten times an SMT joint.
	assert.equal(p.parts.C98732.mount, "tht")
	assert.equal(JLC.thtJointUsd, 0.0164)
	const s = snap(CNC_DESIGN, CNC_MACHINE)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	const joints = cost.lines.find((l) => l.item === "solder joints")!
	assert.match(joints.basis, /through-hole joints at \$0\.0164 \(hand-soldered by JLCPCB\)/)
	// One "Hand-soldering Labor" line per order with any hand-fitted part (lead-6, JLCPCB's price page 4 Dec).
	const labor = cost.lines.filter((l) => l.item === "hand-soldering labor")
	assert.deepEqual(labor.map((l) => l.lineUsd), [3.58])
	assert.match(labor[0].basis, /charged once per order with hand soldering \(our reading of 'per order'\)/)
	const { thtJointRate } = await import("../src/package/jlc.ts")
	assert.deepEqual([thtJointRate(100), thtJointRate(10001), thtJointRate(30001)], [0.0164, 0.015, 0.012])
	assert.match(joints.basis, /checked 2026-12-04/)
	const tht = cost.lines.filter((l) => l.supplier === "JLCPCB assembly" && p.parts[/\((C\d+)\)$/.exec(l.mpn)![1]]?.mount === "tht")
	assert.ok(tht.length > 0 && tht.every((l) => /JLCPCB solders it by hand/.test(l.basis)))
})

test("a bare board has a cost too (pricing is mandatory in every design run): missing until priced, then its parts and JLCPCB's fees", async () => {
	const { unpricedFixture } = await import("./fixture.ts")
	const s = unpricedFixture() as ContractSnapshot
	assert.ok(!s.values.mechanics && !s.values.arm && !s.values.cnc && boardPartGroups(s).length > 0, "a plain board with LCSC parts")
	const missing = blocking(s)
	assert.deepEqual(missing.map((v) => v.kind), ["cost-stale"])
	assert.match(missing[0].message, /board parts and no cost yet/)
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.ok(cost.lines.length > 0 && cost.lines.every((l) => l.supplier?.startsWith("JLCPCB")))
	assert.deepEqual(blocking(withCost(s, cost)), [])
	assert.match(costText(cost), /= board parts \$[\d.]+ \+ JLCPCB fees/)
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
	// The fixed-price line names the tier, which stays true while the board grows inside it.
	assert.match(s.values.cost!.lines.find((l) => l.item === "bare boards")!.basis!, /up to 100 x 100 mm/)
})
