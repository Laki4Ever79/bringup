// A fuse part's LCSC number is the part it names (lead-3's read, lead-2, 10 Dec 2026): the input fuse 0997020.WXN carried
// C5249699, which LCSC lists as the Keystone 3568 holder, so the board's BOM ordered a holder under the fuse's name. Each
// fuse and holder the catalog lists is checked against LCSC's own record (test/fixtures/lcsc-fuse-reads-2026-12-10.json):
// a new fuse needs a read before it passes.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { bomCsv, notOrderableLines } from "../src/tools/fab.ts"
import { boardParts, solderedAs } from "../src/codegen/circuit.ts"
import { boardPartGroups } from "../src/tools/board-cost.ts"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS } from "../src/inference/scripts.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { fixtureContract } from "./fixture.ts"

type Entry = { role: string; mpn: string; lcsc?: string | null; holder?: { mpn: string; maker?: string; lcsc?: string }; plugIn?: { mpn: string; lcsc?: string } }
const catalog = (JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as Entry[]).filter((e) => /fuse/.test(e.role))
const reads = JSON.parse(readFileSync(new URL("./fixtures/lcsc-fuse-reads-2026-12-10.json", import.meta.url), "utf8")) as Record<string, { model: string }>
const model = (lcsc: string | null | undefined) => (lcsc ? reads[lcsc]?.model : undefined)

test("every fuse in the catalog names what its LCSC number is: a plain fuse its own model, a plug-in fuse its holder's and its own", () => {
	assert.ok(catalog.length >= 4, "the input, bed and branch fuses")
	for (const e of catalog) {
		if (e.holder) {
			// What JLCPCB solders (the entry's LCSC number) is the holder; the fuse itself is the plug-in line.
			assert.equal(e.lcsc, e.holder.lcsc, `${e.mpn}: its LCSC number is its holder's`)
			assert.equal(model(e.holder.lcsc), e.holder.mpn, `${e.mpn}: ${e.holder.lcsc} is ${model(e.holder.lcsc) ?? "unread"}, not the holder ${e.holder.mpn}`)
			assert.ok(e.plugIn, `${e.mpn}: a fuse in a holder is a bought line of its own`)
			assert.equal(e.plugIn!.mpn, e.mpn)
			assert.equal(model(e.plugIn!.lcsc), e.mpn, `${e.mpn}: ${e.plugIn!.lcsc} is ${model(e.plugIn!.lcsc) ?? "unread"}`)
		} else assert.equal(model(e.lcsc), e.mpn, `${e.mpn}: ${e.lcsc} is ${model(e.lcsc) ?? "unread"}`)
	}
})

test("the board's BOM and its cost name the input fuse's holder, Keystone 3568 (C5249699), never the fuse under the holder's number", () => {
	assert.deepEqual(solderedAs({ mpn: "0997020.WXN", lcsc: "C5249699" }), { mpn: "Keystone 3568", lcsc: "C5249699" })
	assert.deepEqual(solderedAs({ mpn: "0451.800MRL", lcsc: "C187556" }), { mpn: "0451.800MRL", lcsc: "C187556" })
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...CNC_DESIGN, cncTargets: CNC_TARGETS, cnc: CNC_MACHINE } } as typeof b
	const s = { ...s0, values: { ...s0.values, parts: completePowerTree(CNC_DESIGN.parts!, undefined, s0).parts } } as typeof b
	const f2 = boardParts(s).find((p) => p.ref === "F2")!
	assert.deepEqual([f2.mpn, f2.lcsc], ["Keystone 3568", "C5249699"])
	const row = bomCsv(boardParts(s)).split("\n").find((l) => l.includes("C5249699"))!
	assert.match(row, /^"Keystone 3568","F2",/)
	assert.ok(!bomCsv(boardParts(s)).includes("0997020.WXN"), "the fuse is not soldered: it is a bought line (parts-list plugIn)")
	assert.deepEqual(boardPartGroups(s).filter((g) => g.lcsc === "C5249699").map((g) => g.mpn), ["Keystone 3568"])
})

test("a soldered part listed at 0 in stock says so in the order checklist, the part kept: the input fuse's holder at lead-3's read (lead-2, 10 Dec 2026)", () => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...CNC_DESIGN, cncTargets: CNC_TARGETS, cnc: CNC_MACHINE } } as typeof b
	const s = { ...s0, values: { ...s0.values, parts: completePowerTree(CNC_DESIGN.parts!, undefined, s0).parts } } as typeof b
	const lines = notOrderableLines(s)
	assert.ok(lines.includes("  [ ] NOT IN STOCK: F2 holder Keystone 3568 (C5249699): 0 in stock at LCSC on 2026-12-10; JLCPCB can't place it until restocked: solder it by hand or order it to JLCPCB's parts stock"), lines.join("\n"))
	// One line for it, and none for the fuses read in stock or the parts with no dated read.
	assert.equal(lines.filter((l) => /NOT IN STOCK/.test(l)).length, 1)
	assert.ok(!lines.some((l) => /BLOCKS THE ORDER: F2/.test(l)), "listed at LCSC: not a blocked order")
})
