// BRI-145 (lead-6's printer-safety review, the rule lead-2 and lead-6 agreed, 5 Dec 2026): a machine's input judged
// against what its supply delivers continuously (its datasheet overload range's top), an input fuse required on top, in
// series behind the connector, and a fuse of its own for each thin-wire branch (the hotend's plug, the fans').
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { inputChecks, isInputHold, peakLoadA, worstDrawA, INPUT_FUSE_ROLE, BRANCH_FUSE_ROLE } from "../src/cnc/input-checks.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
import type { Part } from "../src/contract/types.ts"

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")).values
const printer = fixture("printer-mock6-rev13.json")
const cnc = fixture("cnc-81x66.json")
const base = defaultCheckCatalog()!
const boardParts = base.boardParts as object[]
// Fuses the tests name (the catalog has none until lead-6 audits real ones).
const FUSES = [
	{ mpn: "IN-20T", ratedA: 20, ratedDcV: 32, breakingA: 1000, timeLag: true },
	{ mpn: "IN-20F", ratedA: 20, ratedDcV: 32, breakingA: 1000, timeLag: false },
	{ mpn: "IN-30T", ratedA: 30, ratedDcV: 32, breakingA: 1000, timeLag: true },
	{ mpn: "IN-NOBREAK", ratedA: 20, ratedDcV: 32, timeLag: true },
	{ mpn: "BR-2.5", ratedA: 2.5, ratedDcV: 32 },
	{ mpn: "BR-1", ratedA: 1, ratedDcV: 32 },
	{ mpn: "BR-5", ratedA: 5, ratedDcV: 32 },
]
const cat = { ...base, boardParts: [...boardParts, ...FUSES] }
const msgs = (values: object) => inputChecks(values, cat).filter((v) => !v.severity).map((v) => v.message)
const part = (ref: string, role: string, mpn: string, nets: Record<string, string>): Part => ({ ref, role, mpn, footprint: "x", pins: Object.keys(nets), nets }) as Part

// The printer protected as the rule asks: J2's VIN on its own net, F2 into the supply rail, the hotend and fans each
// behind a fuse of their own.
const rewire = (p: Part): Part =>
	p.ref === "J2" ? { ...p, nets: Object.fromEntries(Object.entries(p.nets!).map(([k, v]) => [k, /^VIN/.test(k) ? "VIN_RAW" : v])) }
	: p.role === "hotend-plug" ? { ...p, nets: { ...p.nets, POS: "@HOTEND_F" } }
	: p.role === "fan" ? { ...p, nets: { ...p.nets, POS: "@FAN_F" } }
	: p
const protectedPrinter = (fuse = "IN-20T", extra: Part[] = []) => ({
	...printer,
	parts: [
		...printer.parts.map(rewire),
		part("F2", INPUT_FUSE_ROLE, fuse, { IN: "VIN_RAW", OUT: "VMOT" }),
		part("F3", BRANCH_FUSE_ROLE, "BR-2.5", { IN: "@VHEAT_SW", OUT: "@HOTEND_F" }),
		part("F4", BRANCH_FUSE_ROLE, "BR-1", { IN: "@VMOT_SW", OUT: "@FAN_F" }),
		...extra,
	],
})

test("the printer's draw: heaters and motors' peak 14.14 A, over the brick, so the worst normal draw is its 11.67 A; a warning says so", () => {
	assert.equal(Math.round(peakLoadA(printer)! * 100) / 100, 14.14)
	assert.equal(worstDrawA(printer), 11.67)
	const w = inputChecks(printer, cat).filter((v) => v.severity === "warn")
	assert.equal(w.length, 1)
	assert.match(w[0].message, /14\.14 A, over the supply's 11\.67 A rating/)
})

test("today's printer is held: no input fuse; the hotend's and the fans' plugs with no fuse of their own; its 27 A header passes the GST280A's 15.75 A", () => {
	const m = msgs(printer)
	assert.equal(m.length, 3, m.join("\n"))
	assert.match(m[0], /^input protection: the machine's input has no fuse\. .* time-lag, rated at least 15\.56 A .* at most 23\.63 A \(just above the supply's 15\.75 A sustained limit\), no more than the connector's 27 A, 30 V DC or more/)
	assert.match(m[1], /^branch protection: J4 \(B2B-XH-A-E\(LF\)\(SN\)\) on VHEAT_SW: a thin-wire plug fed with no fuse of its own.* no larger than the plug's 3 A contact and at least 2\.22 A/)
	assert.match(m[2], /^branch protection: JF1 .*, JF2 .* on VMOT_SW: a thin-wire plug fed with no fuse/)
	assert.ok(inputChecks(printer, cat).every(isInputHold))
})

test("the CNC is held: its GST160A's 7.5 A adapter and its 8 A jack under the brick's 10 A sustained limit, the jack over the 70 % margin, no input fuse", () => {
	const m = msgs(cnc)
	assert.ok(m.some((x) => /GST160A24.*own plug is rated 7\.5 A, under the 10\.01 A it delivers continuously \(6\.67 A × 150 %/.test(x)), m.join("\n"))
	assert.ok(m.some((x) => /J2 \(DC-091-A250\) is rated 8 A, under the 10\.01 A .* delivers continuously/.test(x)), m.join("\n"))
	assert.ok(m.some((x) => /J2 \(DC-091-A250, 8 A\) carries the machine's worst normal draw of 6\.67 A, over 70 %/.test(x)), m.join("\n"))
	assert.ok(m.some((x) => /input has no fuse/.test(x)), m.join("\n"))
	assert.ok(!m.some((x) => /^branch protection/.test(x)), "a mill has no hotend or fan plugs")
})

test("the printer protected as the rule asks passes", () => {
	assert.deepEqual(msgs(protectedPrinter()), [])
})

test("each wrong input fuse is named: fast-acting, no breaking capacity, over 1.5 × the limit and the connector, not in series", () => {
	assert.ok(msgs(protectedPrinter("IN-20F")).some((x) => /F2 \(IN-20F\) is fast-acting/.test(x)))
	assert.ok(msgs(protectedPrinter("IN-NOBREAK")).some((x) => /F2 \(IN-NOBREAK\) has no breaking capacity \(breakingA\)/.test(x)))
	const big = msgs(protectedPrinter("IN-30T"))
	assert.ok(big.some((x) => /F2 \(IN-30T\), 30 A, is over 1\.5 × the supply's 15\.75 A sustained limit/.test(x)), big.join("\n"))
	assert.ok(big.some((x) => /J2 \(DLL-5566-6A\) is rated 27 A, under the input fuse's 30 A/.test(x)), big.join("\n"))
	// On a branch of its own (its OUT not the supply rail): a part tagged input-fuse protects nothing there.
	const off = protectedPrinter()
	off.parts = off.parts.map((p: Part) => (p.ref === "F2" ? { ...p, nets: { IN: "VIN_RAW", OUT: "SOMEWHERE" } } : p))
	assert.ok(msgs(off).some((x) => /F2 \(IN-20T\) isn't in series right behind the input connector: .* its OUT on the machine's supply rail VMOT \(now SOMEWHERE\)/.test(x)))
	// The connector still straight on the rail (today's wiring) with a fuse elsewhere: not in series either.
	const parallel = { ...printer, parts: [...printer.parts, part("F2", INPUT_FUSE_ROLE, "IN-20T", { IN: "VMOT", OUT: "VMOT" })] }
	assert.ok(msgs(parallel).some((x) => /isn't in series/.test(x)))
})

test("a branch fuse over its plug's contact is named", () => {
	const v = protectedPrinter()
	v.parts = v.parts.map((p: Part) => (p.ref === "F3" ? { ...p, mpn: "BR-5" } : p))
	assert.ok(msgs(v).some((x) => /^branch protection: the branch fuse F3 \(BR-5\) on HOTEND_F is rated 5 A, over J4 .*'s 3 A contact/.test(x)))
})

test("no input connector, or a supply with no overload data on record, is held, not passed (lead-6's I2)", () => {
	const nojack = { ...printer, parts: printer.parts.filter((p: Part) => !p.pins.includes("VIN") || p.role !== "connector") }
	assert.ok(msgs(nojack).some((x) => /an input \(the 24 V 11\.67 A brick\) but no input connector/.test(x)))
	const odd = { ...printer, cnc: { ...printer.cnc, input: { ...printer.cnc.input, amps: 13 } } }
	assert.ok(msgs(odd).some((x) => /the 24 V 13 A brick isn't in catalog\/mechanics\.json/.test(x)))
	const nodata = { ...cat, mech: { ...cat.mech, powerBricks: cat.mech.powerBricks!.map((b) => ({ ...b, overloadPct: undefined })) } }
	assert.ok(inputChecks(printer, nodata).some((x) => /GST280A24.* has no overload range on record/.test(x.message)))
})
