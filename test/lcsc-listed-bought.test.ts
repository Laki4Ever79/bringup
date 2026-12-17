// A bought line sold at LCSC is priced from LCSC's dated listing, catalog/lcsc-prices.json (lead-3's offline check of
// bri189, lead-2, 10 Dec 2026): the mill's and printer's plug-in fuse 0997020.WXN (C207028) came out "no price read yet"
// though the listing had it at $0.6261 for 1, read 2026-12-10. Any bought LCSC link with no listing of its own, through
// the same model rule as the board's lines; a link whose listing names another model stays unpriced.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { checkRobotParts, robotPartLines } from "../src/tools/robot-parts.ts"
import type { MachineLine } from "../src/cnc/parts-list.ts"
import { lcscListedPrice } from "../src/tools/lcsc-read.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { tempDir } from "./helpers.ts"

const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE) => ({ values: { ...d, cnc: m } }) as unknown as ContractSnapshot
const URL_FUSE = "https://www.lcsc.com/product-detail/Automotive-Fuses_Littelfuse-0997020-WXN_C207028.html"

test("the bought input fuse 0997020.WXN prices at $0.63 on both machines, listed and dated 2026-12-10", async () => {
	for (const [name, s] of [["mill", snap(CNC_DESIGN, CNC_MACHINE)], ["printer", snap(PRINTER_DESIGN, PRINTER_MACHINE)]] as const) {
		const line = (robotPartLines(s) as MachineLine[]).find((l) => l.item === "input fuse")!
		assert.ok(line, `${name} has its input fuse line`)
		assert.deepEqual({ price: line.buy[0].listed?.price, checked: line.buy[0].listed?.checked, per: line.buy[0].per }, { price: 0.6261, checked: "2026-12-10", per: "piece" }, name)
		const r = await checkRobotParts([line], { live: false })
		const c = r.lines[0]
		assert.equal(c.priceSource, "listed", name)
		assert.equal(c.lineUsd?.toFixed(2), "0.63", `${name}: ${c.lineUsd} (${c.priceProblem ?? c.status})`)
	}
})

test("lcscListedPrice: the C-number from the link, the model rule, LCSC's minimum and steps, the ladder's step for that count", () => {
	const root = tempDir()
	mkdirSync(join(root, "catalog"), { recursive: true })
	writeFileSync(
		join(root, "catalog", "lcsc-prices.json"),
		JSON.stringify({
			checkedAt: "2026-12-01",
			parts: {
				C207028: { mpn: "0997020.WXN", minQty: 1, multiple: 1, ladder: [{ from: 1, usd: 0.6261 }, { from: 10, usd: 0.5118 }], checked: "2026-12-10" },
				// A second bought part, sold in fives: 3 wanted is 5 bought, at the 5-step price, dated by the file's checkedAt.
				C999001: { mpn: "TEST-PART-1", minQty: 5, multiple: 5, ladder: [{ from: 5, usd: 0.2 }, { from: 50, usd: 0.15 }] },
			},
		}),
	)
	assert.deepEqual(lcscListedPrice(URL_FUSE, "0997020.WXN", 1, root), { price: 0.6261, currency: "USD", checked: "2026-12-10", tiers: [{ min: 1, max: 9, price: 0.6261 }, { min: 10, max: null, price: 0.5118 }], count: 1 })
	assert.equal(lcscListedPrice(URL_FUSE, "0997020.WXN", 12, root)?.price, 0.5118)
	assert.deepEqual(lcscListedPrice("https://www.lcsc.com/product-detail/C999001.html", "TEST-PART-1", 3, root), { price: 0.2, currency: "USD", checked: "2026-12-01", tiers: [{ min: 5, max: 49, price: 0.2 }, { min: 50, max: null, price: 0.15 }], count: 5 })
	// Another model under that number: no price (held, as the board's lines are).
	assert.equal(lcscListedPrice(URL_FUSE, "0997015.WXN", 1, root), null)
	// No C-number in the link, or none in the listing: no price.
	assert.equal(lcscListedPrice("https://www.lcsc.com/search?q=fuse", "0997020.WXN", 1, root), null)
	assert.equal(lcscListedPrice("https://www.lcsc.com/product-detail/C123.html", "X", 1, root), null)
})

// lead-2, 10 Dec 2026: a piece keeps the precision the shop states (LCSC's $0.6261), and only the line rounds to the cent:
// 100 × $0.6261 is $62.61, not 100 × $0.63 = $63.00. A shop that states whole cents is priced exactly as before.
test("a bought line keeps the shop's stated piece price: 100 × $0.6261 is $62.61; a whole-cent price is unchanged", async () => {
	const line = (price: number, currency: string, qty: number) =>
		({ item: "input fuse", mpn: "0997020.WXN", qty, packs: qty, buy: [{ supplier: "LCSC", url: URL_FUSE, per: "piece", listed: { price, currency, checked: "2026-12-10" } }] }) as unknown as MachineLine
	const sub = (await checkRobotParts([line(0.6261, "USD", 100)], { live: false })).lines[0]
	assert.equal(sub.lineUsd, 62.61)
	assert.equal(sub.unitUsd, 0.6261)
	assert.match(sub.priceBasis ?? "", /100 × piece at 0\.6261 USD/)
	const one = (await checkRobotParts([line(0.6261, "USD", 1)], { live: false })).lines[0]
	assert.equal(one.lineUsd, 0.63, "one piece: the line still rounds to the cent")
	const cents = (await checkRobotParts([line(0.5, "USD", 100)], { live: false })).lines[0]
	assert.deepEqual([cents.lineUsd, cents.unitUsd], [50, 0.5])
	assert.match(cents.priceBasis ?? "", /100 × piece at 0\.50 USD/, "whole cents: the words as before")
})

// lead-2, 10 Dec 2026 (lead-5's printer walk): the bought input fuse read "tax not stated" while every LCSC board line said
// "before VAT/sales tax". A bought line priced from LCSC carries LCSC's tax basis from the same place the board's lines
// take it: catalog/lcsc-prices.json's vat.
test("a bought LCSC line carries LCSC's tax basis, the board's LCSC lines' own, from catalog/lcsc-prices.json", async () => {
	const { readFileSync } = await import("node:fs")
	const { priceDesign } = await import("../src/tools/cost.ts")
	const fileVat = (JSON.parse(readFileSync(join(import.meta.dirname, "..", "catalog", "lcsc-prices.json"), "utf8")) as { vat?: string }).vat
	assert.equal(fileVat, "ex", "LCSC's ladder is before tax and shipping (the file's note)")
	for (const [name, s] of [["mill", snap(CNC_DESIGN, CNC_MACHINE)], ["printer", snap(PRINTER_DESIGN, PRINTER_MACHINE)]] as const) {
		const cost = (await priceDesign(s, { live: false }))!
		const fuse = cost.lines.find((l) => l.item === "input fuse")!
		assert.equal(fuse.vat, fileVat, `${name}: the bought fuse's basis`)
		const board = cost.lines.filter((l) => l.supplier === "LCSC" && l.item !== "input fuse" && l.lineUsd !== null)
		assert.ok(board.length > 0)
		for (const l of board) assert.equal(l.vat, fileVat, `${name}: ${l.mpn}`)
	}
})
