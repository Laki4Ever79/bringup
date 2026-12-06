// The machine parts' catalog as a price source (BRI-141): every link names the listing it sells (the entry's own maker
// and part, or a part meeting the entry's standard), says how it is sold (piece, pack, per length), and dates its
// listed price with the page's quantity breaks; the bounds file is the one this catalog gives; and the printer's and
// mill's lists pick no discontinued part and no placeholder.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BOUNDS_FILE, computeBounds, USD_PER as BOUNDS_USD_PER } from "../src/tools/price-bounds.ts"
import { USD_PER } from "../src/tools/robot-parts.ts"
import { cncPartLines } from "../src/cnc/parts-list.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { CNC_DESIGN, CNC_MACHINE, PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const root = join(import.meta.dirname, "..")
const text = readFileSync(join(root, "catalog/mechanics.json"), "utf8")
const cat = JSON.parse(text) as Record<string, unknown>
type Link = { supplier: string; url: string; packQty?: number; per?: unknown; listing?: { maker: string; part?: string; standard?: string }; listed?: { price: number; currency: string; checked: string; tiers?: { min: number; max: number | null; price: number }[] } }
type Entry = { mpn: string; kind?: string; maker?: string; part?: string; standard?: string; discontinued?: unknown; buy?: Link[] }
const MACHINE_LISTS = ["machine", "driveTrain", "hardware", "steppers", "spindles", "powerBricks", "safety"]
const entries = MACHINE_LISTS.flatMap((k) => ((cat[k] as Entry[]) ?? []).map((e) => ({ list: k, e })))
// The machine parts the printer and mill pick (the robot lists' own entries are audited separately: BRI-141 is the machines').
const picked = new Set<string>()
const snap = (d: typeof CNC_DESIGN, m: typeof CNC_MACHINE) => ({ values: { ...d, cnc: m } }) as unknown as ContractSnapshot
const mech = loadMechCatalog(root)
const lists = { printer: cncPartLines(snap(PRINTER_DESIGN, PRINTER_MACHINE), mech), mill: cncPartLines(snap(CNC_DESIGN, CNC_MACHINE), mech) }
for (const ls of Object.values(lists)) for (const l of ls) picked.add(l.mpn)

test("catalog/price-bounds.json is the one this catalog gives (run scripts/price-bounds.ts after a price change), at the same exchange rates", () => {
	assert.deepEqual(JSON.parse(readFileSync(join(root, BOUNDS_FILE), "utf8")), computeBounds(text))
	assert.deepEqual(BOUNDS_USD_PER, USD_PER)
})

test("every picked machine part's link names its listing: the entry's maker and part, or the standard it meets", () => {
	const bad: string[] = []
	for (const { list, e } of entries) {
		if (!picked.has(e.mpn)) continue
		for (const b of e.buy ?? []) {
			const L = b.listing
			if (!L) bad.push(`${list} ${e.mpn}: ${b.supplier} link has no listing`)
			else if (e.standard ? L.standard !== e.standard : L.maker !== e.maker || L.part !== e.part) bad.push(`${list} ${e.mpn}: ${b.supplier} sells ${L.maker} ${L.part ?? L.standard}, the entry is ${e.maker} ${e.part ?? e.standard}`)
		}
	}
	assert.deepEqual(bad, [])
})

test("every picked machine part's link says how it is sold and dates its listed price; quantity breaks start at 1, follow on and agree with it", () => {
	const bad: string[] = []
	for (const { list, e } of entries) {
		if (!picked.has(e.mpn)) continue
		for (const b of e.buy ?? []) {
			const at = `${list} ${e.mpn} (${b.supplier})`
			if (!(Number.isInteger(b.packQty) && b.packQty! >= 1)) bad.push(`${at}: no packQty`)
			if (!b.listed) continue // a page that refused the check: unpriced, counted in the total's "plus N unpriced"
			if (!/^\d{4}-\d{2}-\d{2}$/.test(b.listed.checked)) bad.push(`${at}: listed price not dated`)
			if (!(b.listed.currency in USD_PER)) bad.push(`${at}: no exchange rate for ${b.listed.currency}`)
			const t = b.listed.tiers
			if (!t) continue
			if (t[0].min !== 1 || t[0].price !== b.listed.price) bad.push(`${at}: first break isn't 1 at the listed price`)
			t.forEach((x, i) => {
				if (i && x.min !== (t[i - 1].max ?? NaN) + 1) bad.push(`${at}: break ${i} doesn't follow on`)
				if (i && x.price > t[i - 1].price) bad.push(`${at}: break ${i} dearer than the one before`)
			})
			if (t[t.length - 1].max !== null) bad.push(`${at}: last break isn't open-ended`)
		}
	}
	assert.deepEqual(bad, [])
})

test("the printer's and mill's lists pick no discontinued part and no placeholder", () => {
	const gone = new Set(entries.filter(({ e }) => e.discontinued).map(({ e }) => e.mpn))
	assert.ok(gone.size > 0, "the catalog keeps a discontinued part (Adafruit 1251) so this test means something")
	for (const [name, ls] of Object.entries(lists)) {
		assert.deepEqual(ls.filter((l) => gone.has(l.mpn)).map((l) => l.mpn), [], `${name} picks a discontinued part`)
		assert.deepEqual(ls.filter((l) => /not in the catalog yet/.test(l.mpn)).map((l) => l.mpn), [], `${name} has a placeholder line`)
	}
	// Ooznest's pulley is cheaper, but its shop's terms forbid automated use, so it has no price or link: goBILDA's wins.
	assert.ok(lists.printer.some((l) => l.item === "pulley" && /GOBILDA-3422/.test(l.mpn)), "the cheapest buyable pulley that fits: goBILDA's")
})
