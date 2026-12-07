import { assemblyOrder } from "../src/package/build.ts"
import { spawnSync } from "node:child_process"
// BRI-144: a printer's printed parts, RepRap style: printed by default, the material by the heat check, the bought part
// where a print can't meet the function, one material where it can be.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildCncPrinted } from "../src/tools/cnc-printed.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { choosePrinted, deflectionMm, machinePrintedParts, printerPrintedParts, shapeOf, SHAPE_TOLERANCE, toolMmOf, type PrintedPartSpec } from "../src/printer/printed-parts.ts"
import type { CncSpec, PrintSpec } from "../src/cnc/types.ts"
import { cncPartLines } from "../src/cnc/parts-list.ts"
import { costChecks, costText, priceDesign } from "../src/tools/cost.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import type { MechCatalog } from "../src/mechanics/catalog.ts"

const cat = loadMechCatalog(process.cwd())

// Printed only once the parts list has what they hold: a drive gear and idler bearing, a priced 608ZZ line.
const NEEDS = ["extruder-body", "z-top-support"]

test("the scripted printer prints its parts in PETG, each within its heat and stiffness limits", () => {
	const parts = printerPrintedParts(PRINTER_MACHINE as PrintSpec, cat, PRINT_TARGETS.repeatMm)
	console.log(parts.map((p) => `${p.name} ×${p.qty}: ${p.made} ${p.material ?? ""} ${p.serviceC} °C${p.deflectionMm !== undefined ? ` ${p.deflectionMm} mm` : ""}${p.grams ? ` ${p.grams} g` : ""}`).join("\n"))
	assert.ok(parts.length >= 10)
	for (const p of parts) {
		if (NEEDS.includes(p.name)) {
			assert.equal(p.made, "bought")
			assert.match(p.why, /^bought: .*(catalog|parts list)/)
			continue
		}
		assert.ok(p.grams! > 0 && p.printHours! > 0, `${p.name}: ${p.grams} g, ${p.printHours} h`)
		assert.equal(p.made, "printed", `${p.name}: ${p.why}`)
		assert.equal(p.material, "PETG", `${p.name}: ${p.why}`)
		assert.ok(p.serviceC <= 55, `${p.name} at ${p.serviceC} °C`)
		if (p.deflectionMm !== undefined) assert.ok(p.deflectionMm <= PRINT_TARGETS.repeatMm / 2, `${p.name} bends ${p.deflectionMm} mm`)
	}
})

const part = (name: string, serviceC: number, beam?: PrintedPartSpec["beam"]): PrintedPartSpec => ({ name, qty: 1, replaces: "x", heatFrom: "a motor", serviceC, ...(beam ? { beam } : {}) })

test("a part too hot for PETG goes ASA when others need ASA too, and a lone ASA part is bought to keep one material", () => {
	const two = choosePrinted([part("a", 65), part("b", 70), part("c", 25)], 0.05)
	assert.deepEqual(two.map((p) => p.material), ["ASA", "ASA", "PETG"])
	const one = choosePrinted([part("a", 65), part("c", 25)], 0.05)
	assert.equal(one[0].made, "bought")
	assert.match(one[0].why, /one material/)
	assert.equal(one[1].material, "PETG")
})

test("a part too hot for ASA, or too bendy, is bought and says why", () => {
	const [hot] = choosePrinted([part("hot", 90)], 0.05)
	assert.equal(hot.made, "bought")
	assert.match(hot.why, /PETG: .* over 55 °C.*ASA: .* over 80 °C/)
	const beam = { lengthMm: 60, widthMm: 10, thickMm: 2, dynamicN: 20, staticN: 0, load: "a test load" }
	assert.ok(deflectionMm(beam, "PETG", 20) > 0.025)
	const [bendy] = choosePrinted([part("bendy", 25, beam)], 0.05)
	assert.equal(bendy.made, "bought")
	assert.match(bendy.why, /bends .* as the head accelerates, over 0.025 mm/)
	const [slack] = choosePrinted([part("slack", 25, { ...beam, dynamicN: 0, staticN: 20 })], 0.05)
	assert.match(slack.why, /steady load .* over 0.2 mm/)
})

test("the printer's printed parts are built as STL and STEP, one file each, every one fitting the bed with its walls", { skip: !existsSync(".venv/bin/python") && "needs the repo's .venv (build123d)" }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "bringup-printer-parts-"))
	try {
		const r = await buildCncPrinted(".venv/bin/python", process.cwd(), dir, { cnc: PRINTER_MACHINE, cncTargets: PRINT_TARGETS }, cat)
		assert.ok(r.ok, r.ok ? "" : r.reason)
		if (!r.ok) return
		const names = r.parts.map((p) => p.name)
		assert.deepEqual(names, ["corner-bracket", "idler-mount", "xy-motor-mount", "x-carriage", "z-motor-mount", "endstop-holder", "foot", "cable-clip"])
		assert.ok(!names.includes("motor-mount"), "a printer's motors get their own mounts, not the mill's generic one")
		for (const p of r.parts) assert.ok(p.print.ok, `${p.name}: ${p.print.issues.join("; ")}`)
		shapesMatch(dir, PRINTER_MACHINE)
		assert.equal(r.files.length, 2 * names.length)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

// The cost's grams come from shapeOf (the measured PRINTED_SHAPE, or shapes.ts' motor mount and spindle clamp): the
// build's own solids stay within SHAPE_TOLERANCE of it (re-measure, or fix shapes.ts, if not).
function shapesMatch(dir: string, spec: unknown) {
	const built = JSON.parse(readFileSync(join(dir, "cnc", "parts.json"), "utf8")) as { name: string; volumeMm3: number; areaMm2: number; fit?: { ok: boolean; issues: string[]; checked: number } }[]
	for (const b of built) {
		// The assembly check (BRI-150): every printed part with a screw or bought part on it is checked, and fits.
		assert.ok(b.fit && (b.fit.checked > 0 || b.name === "cable-clip"), `${b.name}: no assembly check`)
		assert.deepEqual(b.fit.issues, [], b.name)
		const want = shapeOf(b.name, spec as CncSpec, cat)
		assert.ok(want, `${b.name} has no shape`)
		for (const k of ["volumeMm3", "areaMm2"] as const) assert.ok(Math.abs(b[k] - want[k]) <= SHAPE_TOLERANCE * want[k], `${b.name} ${k}: built ${b[k]}, shapeOf ${Math.round(want[k])}`)
	}
}

// lead-2's item (a): a mill's printed mount and clamp under the cut. The scripted mill's GS-775MR has no maker power
// rating, so the cut is the 775-class proxy's 180 W at the tool's edge (Sandvik's torque formula). The ribbed mount and
// the 55 mm clamp at the body's front end pass; priced, built, their shapes matching the build.
test("the scripted mill's ribbed mount and tall clamp pass under the cut at the spindle's full power, priced, from shapes that match their build", { skip: !existsSync(".venv/bin/python") && "needs the repo's .venv (build123d)" }, async () => {
	const parts = machinePrintedParts(CNC_MACHINE as CncSpec, cat, CNC_TARGETS.repeatMm, toolMmOf(CNC_TARGETS))
	assert.deepEqual(parts.map((p) => [p.name, p.made, p.material]), [["motor-mount", "printed", "PETG"], ["spindle-clamp", "printed", "PETG"]], parts.map((p) => p.why).join("\n"))
	for (const p of parts) {
		assert.equal(p.unchecked, undefined, p.name)
		assert.ok(p.deflectionMm! <= CNC_TARGETS.repeatMm / 2, `${p.name}: ${p.deflectionMm}`)
		assert.match(p.why, /the tool moves [\d.]+ mm under the cut, within 0\.025 mm/, p.name)
		assert.match(p.why, /180 W \(the 775-class proxy, labelled: no maker rating\) at 20000 rpm on a 3\.175 mm tool; Sandvik/, p.name)
		assert.match(p.why, /printed .* \(it bends along the layers, X-Y\), E 1195 MPa .* creep ÷1\.1/, p.name)
		// Warmer than the creep data's 21 °C: said, not passed silently.
		assert.match(p.why, /NOT CHECKED: creep at \d+ °C/, p.name)
	}
	// Fc = 2 × Pc × 30e3 / (π n) / D: 180 W at 20000 rpm on 3.175 mm is 54.14 N.
	assert.match(parts[1].why, /54\.14 N/)
	assert.match(parts[0].why, /two 5 × 15 mm ribs/)
	const s = { values: { ...CNC_DESIGN, cnc: CNC_MACHINE, cncTargets: CNC_TARGETS } } as unknown as ContractSnapshot
	const cost = (await priceDesign(s, { live: false }))!
	const printed = cost.lines.filter((l) => l.made === "printed")
	assert.deepEqual(printed.filter((l) => !l.spoolRest).map((l) => l.item), ["motor-mount", "spindle-clamp"])
	assert.ok(printed.every((l) => l.lineUsd !== null && l.source === "filament"), JSON.stringify(printed.map((l) => l.why)))
	const ls = cncPartLines(s, cat)
	assert.equal(ls.find((x) => x.item === "clamp screw")!.qty, 2, "two M5x60 across the 55 mm clamp's slit")
	const dir = mkdtempSync(join(tmpdir(), "bringup-mill-parts-"))
	try {
		const r = await buildCncPrinted(".venv/bin/python", process.cwd(), dir, { cnc: CNC_MACHINE, cncTargets: CNC_TARGETS }, cat)
		assert.ok(r.ok, r.ok ? "" : r.reason)
		shapesMatch(dir, CNC_MACHINE)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

// A part whose cut check fails is bought, said with the numbers, keeps an unpriced bought line, and gets no STL: a test
// tool of 0.5 mm makes the same 180 W push 344 N at its edge.
test("a mill whose printed parts fail under the cut buys them, never passed silently", { skip: !existsSync(".venv/bin/python") && "needs the repo's .venv (build123d)" }, async () => {
	const targets = { ...CNC_TARGETS, cut: { ...(CNC_TARGETS as { cut: { material: string; depthMm: number; toolMm: number } }).cut, toolMm: 0.5 } } as typeof CNC_TARGETS
	const parts = machinePrintedParts(CNC_MACHINE as CncSpec, cat, CNC_TARGETS.repeatMm, 0.5)
	assert.deepEqual(parts.map((p) => [p.name, p.made]), [["motor-mount", "bought"], ["spindle-clamp", "bought"]])
	for (const p of parts) assert.match(p.why, /^bought: PETG: the tool moves [\d.]+ mm under the cut, over 0\.025 mm .*our tolerance\): use the bought or metal part.*; ASA: no cited modulus or creep data/, p.name)
	const s = { values: { ...CNC_DESIGN, cnc: CNC_MACHINE, cncTargets: targets } } as unknown as ContractSnapshot
	const ls = cncPartLines(s, cat)
	for (const item of ["motor bracket", "spindle clamp"]) {
		const l = ls.find((x) => x.item === item)
		assert.ok(l && l.buy.length === 0 && /no catalog listing yet/.test(l.mpn) && /^bought, not printed: .*use the bought or metal part/.test(l.why), `${item}: ${JSON.stringify(l)}`)
	}
	assert.equal(ls.find((x) => x.item === "motor bracket")!.qty, 4)
	assert.equal(ls.find((x) => x.item === "clamp screw"), undefined)
	const dir = mkdtempSync(join(tmpdir(), "bringup-mill-parts-"))
	try {
		const r = await buildCncPrinted(".venv/bin/python", process.cwd(), dir, { cnc: CNC_MACHINE, cncTargets: targets }, cat)
		assert.ok(r.ok && r.parts.length === 0 && r.files.length === 0, JSON.stringify(r))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("the cut check takes the firmware's spindle cap (spindleMaxW, BRI-145) over the proxy", () => {
	const parts = machinePrintedParts(CNC_MACHINE as CncSpec, cat, CNC_TARGETS.repeatMm, toolMmOf(CNC_TARGETS), 86)
	// 86 W at 20000 rpm on 3.175 mm: 25.87 N.
	for (const p of parts) assert.match(p.why, /25\.87 N \(86 W \(the firmware's current cap, spindleMaxW\)/, p.name)
	assert.ok(parts.every((p) => p.made === "printed"))
})

test("the cut check: within the tolerance prints, over it says 'use the bought or metal part', ASA is never passed on it", () => {
	const cut = (forceN: number, staticN?: number): PrintedPartSpec => ({ name: "m", qty: 1, replaces: "x", heatFrom: "room air", serviceC: 25, cut: { forceN, ...(staticN ? { staticN } : {}), compliance: 1, layers: "X-Y", printed: "flat", model: "a test beam", load: "a test load" } })
	// E = 2190 × 0.6 / 1.1 = 1194.5 MPa; δ = F × 1 / E: 25 N → 0.0209 mm, 40 N → 0.0335 mm against 0.025.
	const [ok, over] = choosePrinted([cut(25), cut(40)], 0.05)
	assert.equal(ok.made, "printed")
	assert.equal(ok.deflectionMm, 0.021)
	assert.equal(over.made, "bought")
	assert.match(over.why, /^bought: PETG: the tool moves 0\.033 mm under the cut, over 0\.025 mm .*use the bought or metal part.*; ASA: no cited modulus or creep data/)
	// A steady load past STATIC_LIMIT_MM (0.2 mm: 300 N → 0.25 mm) is bought too.
	assert.match(choosePrinted([cut(1, 300)], 0.05)[0].why, /bends 0\.251 mm under its steady 300 N, over 0\.2 mm: use the bought or metal part/)
	// Across the layers (Z) the same part is softer by Polymaker's Z / X-Y ratio.
	const z = choosePrinted([{ ...cut(25), cut: { ...cut(25).cut!, layers: "Z" } }], 0.05)[0]
	assert.equal(z.made, "bought")
})

// A test spool (not a real listing: lead-3 adds the catalog's own from an allowed shop).
const SPOOL = { mpn: "Test PETG 1.75 mm 1 kg", material: "PETG", spoolG: 1000, filamentMm: 1.75, source: {}, buy: [{ supplier: "Test shop", url: "https://example.com/petg", listed: { price: 20, currency: "USD", checked: "2026-12-07" } }] }
const printer = () => ({ values: { ...PRINTER_DESIGN, cnc: PRINTER_MACHINE, cncTargets: PRINT_TARGETS } }) as unknown as ContractSnapshot

test("a printer's printed parts are cost lines priced from their filament, whole spools in the total, the printed brackets off the bought list and the bought ones their alternative", async () => {
	const s = printer()
	// The catalog's bracket with a test listed price (its real shop is being replaced, BRI-147), and a cheaper 2.85 mm
	// spool the 1.75 mm printer must not take.
	const machine = (cat.machine ?? []).map((m) => (m.kind === "corner-bracket" ? { ...m, buy: [{ supplier: "Test shop", url: "https://example.com/bracket", listed: { price: 1.5, currency: "USD", checked: "2026-12-07" } }] } : m))
	const thick = { ...SPOOL, mpn: "Test PETG 2.85 mm 1 kg", filamentMm: 2.85, buy: [{ ...SPOOL.buy[0], url: "https://example.com/petg285", listed: { ...SPOOL.buy[0].listed, price: 5 } }] }
	const withSpool = { ...cat, machine, filaments: [thick, SPOOL] } as MechCatalog
	const all = cncPartLines(s, withSpool, null, { allBought: true })
	const brackets = all.find((l) => l.item === "corner bracket")!
	assert.equal(cncPartLines(s, withSpool).find((l) => l.item === "corner bracket"), undefined, "8 printed brackets cover the 2020 frame's 8 joints")
	const cost = (await priceDesign(s, { live: false, cat: withSpool }))!
	const printed = cost.lines.filter((l) => l.made === "printed")
	const parts = printed.filter((l) => !l.spoolRest)
	assert.equal(parts.length, 8)
	for (const l of parts) {
		assert.equal(l.source, "filament")
		assert.equal(l.mpn, SPOOL.mpn, "the 1.75 mm spool, not the cheaper 2.85 mm one")
		assert.equal(l.status, "not checked")
		assert.equal(l.lineUsd, Math.round(Math.round((20 * l.grams!) / 1000 * 100) / 100 * 100) / 100, l.item)
	}
	// The buyer pays for a whole spool: the parts' shares and the rest come to it.
	const rest = printed.find((l) => l.spoolRest)!
	assert.equal(rest.packs, 1)
	assert.equal(cost.printed!.usd, 20)
	const cb = parts.find((l) => l.item === "corner-bracket")!
	assert.equal(cb.alternative?.mpn, brackets.mpn)
	assert.equal(cb.alternative!.lineUsd, 12, "8 × $1.50")
	// Parts nobody sells: no all-bought total is claimed, and they are named.
	assert.equal(cost.allBoughtUsd, null)
	assert.deepEqual(cost.printed!.printOnly, ["idler-mount", "xy-motor-mount", "x-carriage", "z-motor-mount", "endstop-holder", "foot", "cable-clip"])
	console.log(`printed: ${cost.printed!.grams} g, ${cost.printed!.hours} h, $${cost.printed!.usd} (a whole spool); brackets bought $${cb.alternative!.lineUsd} vs printed $${cb.lineUsd}; total $${cost.totalUsd}`)
	// The checks hold the printed lines to the cent, like a bought line; one cent off is caught, on a part or the rest.
	const priced = { ...s, values: { ...s.values, cost } } as ContractSnapshot
	assert.deepEqual(costChecks(priced, { cat: withSpool }).filter((v) => v.kind === "price-math" || v.kind === "cost-stale" || v.kind === "price-listing"), [])
	for (const bad of [cb, rest]) {
		const off = { ...priced, values: { ...priced.values, cost: { ...cost, lines: cost.lines.map((l) => (l === bad ? { ...l, lineUsd: l.lineUsd! + 0.01 } : l)) } } } as ContractSnapshot
		assert.ok(costChecks(off, { cat: withSpool }).some((v) => v.kind === "price-math" && v.message.includes(bad.item)), bad.item)
	}
	assert.ok(costText(cost).length > 0)
})

test("without a filament listing, the printed parts are unpriced and say why", async () => {
	const cost = (await priceDesign(printer(), { live: false, cat: { ...cat, filaments: [] } as MechCatalog }))!
	const printed = cost.lines.filter((l) => l.made === "printed")
	assert.ok(printed.length > 0 && printed.every((l) => l.lineUsd === null && /no PETG 1.75 mm filament listing/.test(l.why ?? "")))
	assert.equal(cost.allBoughtUsd, null)
})

test("the assembly check catches the clashes found by hand: heads in the spindle's bore, under the endstop's upright, in the foot's counterbore, on the bracket's gusset (BRI-150)", { skip: !existsSync(".venv/bin/python") && "needs the repo's .venv (build123d)" }, () => {
	const r = spawnSync(".venv/bin/python", ["py/test_cnc_fit.py"], { encoding: "utf8", timeout: 300_000 })
	assert.equal(r.status, 0, r.stdout + r.stderr)
})

test("the build guide says which side of the printed mount the motor goes, the side the assembly check takes (BRI-150)", () => {
	const s = { values: { cnc: PRINTER_MACHINE } } as unknown as ContractSnapshot
	const guide = assemblyOrder(s, ["xy-motor-mount.stl", "z-motor-mount.stl", "foot.stl"])
	assert.match(guide, /Fit each stepper to its printed motor mount \(xy-motor-mount\.stl, z-motor-mount\.stl\).*away from the mount's foot/)
	assert.doesNotMatch(assemblyOrder(s, ["foot.stl"]), /printed motor mount/)
})
