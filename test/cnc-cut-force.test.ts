// BRI-162: the cut's force per material (src/cnc/cut-force.ts), never over the spindle's power (lead-2's rule).
import { test } from "node:test"
import assert from "node:assert/strict"
import { cutForceN, fullPowerCut, powerBoundN } from "../src/cnc/cut-force.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"

const cat = loadMechCatalog(process.cwd())
const sp = cat.spindles!.find((s) => s.mpn === "Genmitsu GS-775MR")!

test("plywood takes Goli et al.'s beech LVL figure, labelled as extrapolated below the fit's chips", () => {
	// 600 mm/min, 20000 rpm, 2 flutes: 0.015 mm a tooth; (51.04 × 0.015 + 7.66) × 3 mm = 25.28 N.
	const c = cutForceN("plywood", 600, 3, sp, 3.175)
	assert.equal(c.n, 25.28)
	assert.match(c.source, /^plywood as beech LVL's worst grain \(Goli et al\., Materials 2018\), a 0\.015 mm chip below the fit's 0\.041 mm \(extrapolated\)$/)
	assert.match(cutForceN("MDF", 600, 3, sp, 3.175).source, /^MDF as beech LVL/)
})

test("a material with no cited figure takes the spindle's power bound; a cited one never exceeds it", () => {
	// Sandvik: Fc = 2 × Pc × 30e3 / (π n) / D; the GS-775MR's watts are an estimate, so the 180 W proxy: 54.14 N.
	assert.equal(powerBoundN(180, 20000, 3.175), 54.14)
	const a = cutForceN("acrylic", 600, 3, sp, 3.175)
	assert.equal(a.n, 54.14)
	assert.match(a.source, /the upper bound from spindle power, 180 W \(the 775-class proxy, labelled: no maker rating\) .*; no cited cutting force for acrylic$/)
	// The firmware's cap (lead-4's spindleMaxW): at 86 W the bound is 25.87 N, over plywood's 25.28, so plywood's stands;
	// at 50 W it is 15.04 N, and plywood's 25.28 gives way to it.
	assert.equal(cutForceN("plywood", 600, 3, sp, 3.175, 86).n, 25.28)
	const low = cutForceN("plywood", 600, 3, sp, 3.175, 50)
	assert.equal(low.n, 15.04)
	assert.match(low.source, /^the upper bound from spindle power, 50 W \(the firmware's current cap, spindleMaxW\).*, under plywood as beech LVL's worst grain .*'s 25\.28 N$/)
	assert.equal(fullPowerCut(cat, sp.mpn, 3.175)!.n, 54.14)
})
