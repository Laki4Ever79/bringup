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
	{ mpn: "IN-20T", ratedA: 20, ratedDcV: 32, breakingA: 1000, timeLag: true, mustOpenA: 27, maxOpenS: 600, i2t: 380 },
	{ mpn: "IN-20F", ratedA: 20, ratedDcV: 32, breakingA: 1000, timeLag: false, mustOpenA: 27, maxOpenS: 600, i2t: 380 },
	{ mpn: "IN-30T", ratedA: 30, ratedDcV: 32, breakingA: 1000, timeLag: true, mustOpenA: 40.5, maxOpenS: 600, i2t: 1130 },
	{ mpn: "IN-NOBREAK", ratedA: 20, ratedDcV: 32, timeLag: true, mustOpenA: 27, i2t: 380 },
	{ mpn: "IN-NOOPEN", ratedA: 20, ratedDcV: 32, breakingA: 1000, i2t: 380 },
	{ mpn: "IN-WEAKHOLDER", ratedA: 20, ratedDcV: 32, breakingA: 1000, mustOpenA: 27, maxOpenS: 600, i2t: 380, holder: { mpn: "H-20", ratedA: 20 } },
	{ mpn: "BR-2.5", ratedA: 2.5, ratedDcV: 32, mustOpenA: 3, breakingA: 10000, coldMohm: 28.6 },
	{ mpn: "BR-1", ratedA: 1, ratedDcV: 32, mustOpenA: 2, breakingA: 300, coldMohm: 304.6 },
	{ mpn: "BR-5", ratedA: 5, ratedDcV: 32, mustOpenA: 10, breakingA: 10000, coldMohm: 12.5 },
	{ mpn: "BR-2.5-LATE", ratedA: 2.5, ratedDcV: 32, mustOpenA: 5, breakingA: 10000, coldMohm: 28.6 },
	{ mpn: "BR-2.5-WEAK", ratedA: 2.5, ratedDcV: 32, mustOpenA: 3, breakingA: 300, coldMohm: 28.6 },
	{ mpn: "BR-2.5-NOOPEN", ratedA: 2.5, ratedDcV: 32, breakingA: 10000, coldMohm: 28.6 },
	{ mpn: "PTC-1.5", ratedA: 1.5, tripA: 3.5, resettable: true, ratedDcV: 32 },
	{ mpn: "PTC-NOTRIP", ratedA: 1, resettable: true, ratedDcV: 32 },
	{ mpn: "IN-20-LOWBREAK", ratedA: 20, ratedDcV: 32, breakingA: 10, timeLag: true },
	{ mpn: "IN-PTC", ratedA: 20, ratedDcV: 32, breakingA: 1000, timeLag: true, resettable: true, tripA: 40 },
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
	assert.match(m[0], /^input protection: the machine's input has no fuse\. .* rated at least 15\.56 A .* at most 23\.63 A \(just above the supply's 15\.75 A sustained limit\), no more than the connector's 27 A, 30 V DC or more/)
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
	// Speed is information only (lead-6, 6 Dec 2026): a fast-acting fuse is judged by its I²t, not held for its speed.
	assert.ok(!msgs(protectedPrinter("IN-20F")).some((x) => /fast-acting/.test(x)))
	assert.ok(msgs(protectedPrinter("IN-NOOPEN")).some((x) => /F2 \(IN-NOOPEN\) has no current it is sure to open at \(mustOpenA/.test(x)))
	assert.ok(msgs(protectedPrinter("IN-WEAKHOLDER")).some((x) => /F2 \(IN-WEAKHOLDER\)'s holder H-20 is rated 20 A, under the 27 A the fuse may pass/.test(x)))
	assert.ok(msgs(protectedPrinter("IN-NOBREAK")).some((x) => /F2 \(IN-NOBREAK\) has no breaking capacity \(breakingA\)/.test(x)))
	const big = msgs(protectedPrinter("IN-30T"))
	assert.ok(big.some((x) => /F2 \(IN-30T\), 30 A, is over 1\.5 × the supply's 15\.75 A sustained limit/.test(x)), big.join("\n"))
	assert.ok(big.some((x) => /J2 \(DLL-5566-6A\) is rated 27 A, under the input fuse's 40\.5 A, where its sheet first promises it opens \(within 600 s\)/.test(x)), big.join("\n"))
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
	assert.ok(msgs(v).some((x) => /^branch protection: the branch fuse F3 \(BR-5\) on HOTEND_F is sure to open only at 10 A \(rated 5 A\).*over J4 .*'s 3 A contact/.test(x)))
})

test("no input connector, or a supply with no overload data on record, is held, not passed (lead-6's I2)", () => {
	const nojack = { ...printer, parts: printer.parts.filter((p: Part) => !p.pins.includes("VIN") || p.role !== "connector") }
	assert.ok(msgs(nojack).some((x) => /an input \(the 24 V 11\.67 A brick\) but no input connector/.test(x)))
	const odd = { ...printer, cnc: { ...printer.cnc, input: { ...printer.cnc.input, amps: 13 } } }
	assert.ok(msgs(odd).some((x) => /the 24 V 13 A brick isn't in catalog\/mechanics\.json/.test(x)))
	const nodata = { ...cat, mech: { ...cat.mech, powerBricks: cat.mech.powerBricks!.map((b) => ({ ...b, overloadPct: undefined })) } }
	assert.ok(inputChecks(printer, nodata).some((x) => /GST280A24.* has no overload range on record/.test(x.message)))
})

// lead-6's audit of 6eb798e8 (5 Dec 2026): J1-J4.
test("J1: a part straight on the connector's VIN net, ahead of a fuse placed right, is held", () => {
	const v = protectedPrinter("IN-20T", [part("D9", "tvs", "SMBJ28A", { A: "GND", K: "VIN_RAW" })])
	assert.ok(msgs(v).some((x) => /^input protection: D9 is on J2's VIN net VIN_RAW, ahead of the input fuse F2: .* move it to the supply rail VMOT/.test(x)), msgs(v).join("\n"))
})

test("J2: with no supply rail at the input's volts, the fuse can't be judged in series: held", () => {
	const v = { ...protectedPrinter(), rails: (printer.rails ?? []).filter((r: { voltageV: number }) => Math.abs(r.voltageV - 24) >= 0.5) }
	assert.ok(msgs(v).some((x) => /F2 \(IN-20T\) can't be judged in series: the machine has no supply rail at 24 V/.test(x)))
})

test("J3: a resettable fuse is judged by its trip current; an input fuse must not be resettable", () => {
	const ptc = protectedPrinter()
	ptc.parts = ptc.parts.map((p: Part) => (p.ref === "F4" ? { ...p, mpn: "PTC-1.5" } : p))
	assert.ok(msgs(ptc).some((x) => /F4 \(PTC-1\.5\) on FAN_F trips at 3\.5 A \(a resettable fuse, held 1\.5 A\), over JF1 .*'s 3 A contact/.test(x)), msgs(ptc).join("\n"))
	const notrip = protectedPrinter()
	notrip.parts = notrip.parts.map((p: Part) => (p.ref === "F4" ? { ...p, mpn: "PTC-NOTRIP" } : p))
	assert.ok(msgs(notrip).some((x) => /F4 \(PTC-NOTRIP\) on FAN_F has no trip current \(tripA\)/.test(x)))
	assert.ok(msgs(protectedPrinter("IN-PTC")).some((x) => /F2 \(IN-PTC\) is resettable: an input fuse must open and stay open/.test(x)))
})

test("J4: an input fuse that can't break the supply's sustained limit, and a branch fuse fed from no supply rail, are held", () => {
	assert.ok(msgs(protectedPrinter("IN-20-LOWBREAK")).some((x) => /F2 \(IN-20-LOWBREAK\) breaks 10 A, under the 15\.75 A sustained limit of MEANWELL-GST280A24/.test(x)))
	const v = protectedPrinter()
	v.parts = v.parts.map((p: Part) => (p.ref === "F3" ? { ...p, nets: { IN: "@SOME_SIGNAL", OUT: "@HOTEND_F" } } : p))
	assert.ok(msgs(v).some((x) => /F3 \(BR-2\.5\) on HOTEND_F takes its IN from SOME_SIGNAL, not a supply rail/.test(x)), msgs(v).join("\n"))
})

test("the supply's plug must mate the input connector (lead-6, 6 Dec 2026): the brick bought is the one whose plug the connector takes; a connector no brick mates, or one with no family on record, is held", () => {
	assert.ok(!msgs(printer).some((x) => /mate/.test(x)))
	assert.ok(!msgs(cnc).some((x) => /mate/.test(x)))
	// A 6.67 A input on the Mini-Fit header buys the GST280A24-C6P (brickPick, by the header's plug): it mates.
	const header = { ...printer, cnc: { ...printer.cnc, input: { ...printer.cnc.input, amps: 6.67 } } }
	assert.ok(!msgs(header).some((x) => /mate/.test(x)), msgs(header).join("\n"))
	// A connector no catalog brick mates: the plug-blind pick (the GST160A's barrel) named against it.
	const xt = { ...cat, boardParts: (cat.boardParts as { mpn: string }[]).map((e) => (e.mpn === "DLL-5566-6A" ? { ...e, mates: "XT60" } : e)) }
	const m = inputChecks(header, xt).map((v) => v.message)
	assert.ok(m.some((x) => /GST160A24.*'s plug \(barrel 5\.5 x 2\.5 mm\) doesn't mate the input connector J2 \(DLL-5566-6A, XT60\)/.test(x)), m.join("\n"))
	const unknown = { ...cat, boardParts: (cat.boardParts as { mpn: string; mates?: string }[]).map((e) => (e.mpn === "DLL-5566-6A" ? { ...e, mates: undefined } : e)) }
	assert.ok(inputChecks(printer, unknown).some((v) => /can't tell whether .*GST280A24.* mates the input connector J2 \(DLL-5566-6A\): the connector's plug family isn't in the catalog/.test(v.message)))
})

test("a barrel's plug size: the pin from the maker's drawing passes, the listing-only outer diameter is one warning; a listing-only pin holds", () => {
	const w = inputChecks(cnc, cat).filter((v) => v.severity === "warn").map((v) => v.message)
	assert.ok(w.some((x) => /J2 \(DC-091-A250\) is a 5\.5 x 2\.5 mm barrel: its 2\.5 mm pin from the maker's drawing, its 5\.5 mm outer diameter from a distributor listing only/.test(x)), w.join("\n"))
	const listed = { ...cat, boardParts: (cat.boardParts as { mpn: string }[]).map((e) => (e.mpn === "DC-091-A250" ? { ...e, plugMmFrom: undefined } : e)) }
	assert.ok(inputChecks(cnc, listed).some((v) => !v.severity && /J2 \(DC-091-A250\): its 2\.5 mm pin size isn't from a maker's document/.test(v.message)))
})

// lead-6's re-test of 4e279866 (6 Dec 2026): N1, N2, N4.
test("N4: the brick's own plug size by its source too: a listing-only pin holds", () => {
	const listed = { ...cat, mech: { ...cat.mech, powerBricks: cat.mech.powerBricks!.map((b) => (/GST160A24/.test(b.mpn) ? { ...b, plugMmFrom: undefined } : b)) } }
	assert.ok(inputChecks(cnc, listed).some((v) => !v.severity && /GST160A24.*'s plug: its 2\.5 mm pin size isn't from a maker's document/.test(v.message)))
	assert.ok(!inputChecks(cnc, cat).some((v) => /GST160A24.*'s plug: its/.test(v.message)), "Mean Well's sheet gives both")
})

test("N1: a branch fuse fed from a logic rail is held; N2: a part bridging a supply rail onto the fused net is held", () => {
	const logic = protectedPrinter()
	logic.parts = logic.parts.map((p: Part) => (p.ref === "F4" ? { ...p, nets: { IN: "@V5", OUT: "@FAN_F" } } : p))
	assert.ok(msgs(logic).some((x) => /F4 \(BR-1\) on FAN_F takes its IN from V5, not a supply rail/.test(x)), msgs(logic).join("\n"))
	const bypass = protectedPrinter("IN-20T", [part("R99", "resistor", "0R", { A: "@VMOT_SW", B: "@FAN_F" })])
	assert.ok(msgs(bypass).some((x) => /^branch protection: R99 bridges a supply rail onto FAN_F, around the branch fuse F4/.test(x)), msgs(bypass).join("\n"))
	assert.deepEqual(msgs(protectedPrinter()), [])
})

test("the audited input fuse (Littelfuse 0997020.WXN in a Keystone 3568, lead-6 6 Dec 2026), wired IN/IN_2 on VIN_RAW and OUT/OUT_2 on VMOT, passes; the header's nominal 27 A gets one warning", () => {
	const v = protectedPrinter()
	v.parts = v.parts.map((p: Part) => (p.ref === "F2" ? part("F2", INPUT_FUSE_ROLE, "0997020.WXN", { IN: "VIN_RAW", IN_2: "VIN_RAW", OUT: "VMOT", OUT_2: "VMOT" }) : p))
	assert.deepEqual(msgs(v), [])
	const w = inputChecks(v, cat).filter((x) => x.severity === "warn").map((x) => x.message)
	assert.ok(w.some((x) => /J2 \(DLL-5566-6A\) is rated 27 A as 3 contacts × 9 A nominal; .* may let up to 27 A through it for up to 600 s/.test(x)), w.join("\n"))
	// One leg on another net: not in series.
	const split = { ...v, parts: v.parts.map((p: Part) => (p.ref === "F2" ? { ...p, nets: { ...p.nets, OUT_2: "ELSEWHERE" } } : p)) }
	assert.ok(msgs(split).some((x) => /F2 \(0997020\.WXN\) isn't in series/.test(x)))
})

test("a branch fuse (lead-6's B1, B2, 7 Dec 2026): judged at the current it is sure to open at, and its breaking capacity against a short fed by the bulk capacitors through its own resistance", () => {
	const with3 = (mpn: string) => { const v = protectedPrinter(); v.parts = v.parts.map((p: Part) => (p.ref === "F3" ? { ...p, mpn } : p)); return msgs(v) }
	assert.deepEqual(msgs(protectedPrinter()), [])
	assert.ok(with3("BR-2.5-LATE").some((x) => /F3 \(BR-2\.5-LATE\) on HOTEND_F is sure to open only at 5 A \(rated 2\.5 A\).*over J4 .*'s 3 A contact/.test(x)), with3("BR-2.5-LATE").join("\n"))
	assert.ok(with3("BR-2.5-WEAK").some((x) => /breaks 300 A, under the 1049 A a short on HOTEND_F can draw \(30 V over its 28\.6 mΩ/.test(x)), with3("BR-2.5-WEAK").join("\n"))
	assert.ok(with3("BR-2.5-NOOPEN").some((x) => /has no current it is sure to open at \(mustOpenA/.test(x)))
})
