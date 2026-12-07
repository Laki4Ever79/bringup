// The sane price range for each bought item, from the catalog's own listed prices (BRI-141; lead-2, 4 Dec 2026: bounds
// "come from the catalog's own spread per item kind (stored and versioned), not hand constants in code"). A line whose
// unit price falls outside its item's range is a misread (a quantity break, a per-length price taken per piece, another
// product's page) and is left out of the total until it is looked at.
//
// catalog/price-bounds.json holds the ranges with the catalog digest they were made from; `npx tsx
// scripts/price-bounds.ts` rewrites it, and test/price-bounds.test.ts fails while it is out of date with the catalog.
import { FALLBACK_RATES } from "./fx.ts"
import { dropForbiddenLinks } from "./shop-terms.ts"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { BuyLink } from "./robot-parts.ts"

const ROOT = resolve(import.meta.dirname, "../..")
export const BOUNDS_FILE = "catalog/price-bounds.json"
// How far outside the catalog's own spread a price may fall: the catalog holds one or a few listings per item, and a
// cheap generic or a branded part may cost this much less or more.
export const SPREAD = 4
// Converted at the same estimated rates as the parts list (robot-parts.ts USD_PER), kept here so this file has no
// import cycle: test/price-bounds.test.ts checks the two agree.
export const USD_PER: Record<string, number> = FALLBACK_RATES.usdPer

export type BoundUnit = "piece" | "metre"
export interface Bound { min: number; max: number; per: BoundUnit; from: number }
export interface Bounds { catalogSha: string; spread: number; items: Record<string, Bound> }

// The parts list's item for each catalog list and kind (src/cnc/parts-list.ts, robot-parts.ts lines).
const ITEM_OF_KIND: Record<string, string[]> = {
	extrusion: ["extrusion"], "corner-bracket": ["corner bracket"], "t-nut": ["t-nut"], "end-support": ["end support"], "belt-open": ["belt"],
	idler: ["idler"], "rail-length": ["rail"], hotend: ["hotend"], "heated-bed": ["heated bed"], "fan-axial": ["fan"], "fan-blower": ["fan"],
	pulley: ["pulley"], leadscrew: ["lead screw"], leadnut: ["lead nut"], coupler: ["coupler"], estop: ["e-stop"], "thermal-cutoff": ["bed thermal cutoff"],
	screw: ["frame screw", "motor screw", "rail screw", "clamp screw", "idler axle"], nut: ["idler nut"], "extruder-drive": ["extruder drive"],
}
const ITEM_OF_LIST: Record<string, string> = { steppers: "stepper", spindles: "spindle", powerBricks: "power brick", filaments: "filament" }

type Entry = { kind?: string; buy?: BuyLink[] }

// One entry's price in USD for one piece, or one metre of a cut part, from its first link with a listed price.
export function unitUsdOf(e: Entry): { usd: number; per: BoundUnit } | null {
	for (const b of e.buy ?? []) {
		if (!b.listed) continue
		const rate = USD_PER[b.listed.currency.toUpperCase()]
		if (rate === undefined) continue
		const first = b.listed.tiers?.[0]?.price ?? b.listed.price
		const per = b.per ?? ((b.packQty ?? 1) > 1 ? "pack" : "piece")
		if (typeof per === "object") return { usd: (first * rate * 1000) / per.lengthMm, per: "metre" }
		return { usd: (first * rate) / (per === "pack" ? b.packQty ?? 1 : 1), per: "piece" }
	}
	return null
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16)

// The ranges from the catalog file's text: each item's listed unit prices, widened by SPREAD each way.
export function computeBounds(catalogText: string): Bounds {
	// A held shop's prices never shape a range (lead-6's G3 audit: their data doesn't work inside the product).
	const cat = dropForbiddenLinks(JSON.parse(catalogText) as Record<string, unknown>)
	const seen = new Map<string, { usd: number[]; per: BoundUnit }>()
	const add = (item: string, u: { usd: number; per: BoundUnit }) => {
		const s = seen.get(item) ?? { usd: [], per: u.per }
		if (s.per !== u.per) throw new Error(`${item}: priced both per piece and per metre in the catalog`)
		s.usd.push(u.usd)
		seen.set(item, s)
	}
	for (const [list, v] of Object.entries(cat)) {
		if (!Array.isArray(v)) continue
		for (const e of v as Entry[]) {
			const items = ITEM_OF_LIST[list] ? [ITEM_OF_LIST[list]] : e.kind ? ITEM_OF_KIND[e.kind] ?? [] : []
			const u = items.length ? unitUsdOf(e) : null
			if (u) for (const item of items) add(item, u)
		}
	}
	const r2 = (n: number) => Math.round(n * 100) / 100
	const items = Object.fromEntries([...seen].sort(([a], [b]) => a.localeCompare(b)).map(([item, s]) => [item, { min: r2(Math.min(...s.usd) / SPREAD), max: r2(Math.max(...s.usd) * SPREAD), per: s.per, from: s.usd.length }]))
	return { catalogSha: sha(catalogText), spread: SPREAD, items }
}

let cached: Bounds | null = null
export function loadBounds(root = ROOT): Bounds | null {
	if (root === ROOT && cached) return cached
	const f = join(root, BOUNDS_FILE)
	if (!existsSync(f)) return null
	const b = JSON.parse(readFileSync(f, "utf8")) as Bounds
	if (root === ROOT) cached = b
	return b
}
