// A switching regulator's inductor and its switch pin (BRI-189, lead-2, 10 Dec 2026): nothing measured them, and the
// printer's L1 sat 17.0 mm from its buck U8 in slot 8 and 43.1 mm in slot 10, every check clear.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { blindPadOwners, blindPadReasons, CAP_REACH_MARGIN_MM, fuseStubGaps, INDUCTOR_REACH_MM, inductorReaches, layoutBoard, movedFarInductors, reachesOn } from "../src/codegen/circuit.ts"
import { switchingInductorsFar } from "../src/contract/switching-caps.ts"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS, PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { fixtureContract } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as ContractSnapshot
const machine = (design: typeof CNC_DESIGN, cnc: unknown, cncTargets: unknown) => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...design, cncTargets, cnc } } as typeof b
	return { ...s0, values: { ...s0.values, parts: completePowerTree(design.parts!, undefined, s0).parts } } as typeof b
}
const reach = (s: ContractSnapshot) => Object.fromEntries(inductorReaches(s, layoutBoard(s).parts).map((r) => [`${r.inductor}-${r.chip}.${r.pin}`, +r.mm.toFixed(1)]))

test("a switcher whose inductor the generator adds is a blind pad owner: its switch pin's pad is what the inductor goes beside", () => {
	const s = fixture("cnc3-real-rev28.json")
	assert.ok(blindPadOwners(s).includes("U10"), blindPadOwners(s).join(","))
})

// Caps outrank inductors (lead-2, 10 Dec 2026): an explicit exception to "no inductor farther". With its switches'
// capacitors given their room (the ~cap: keeps), every capacitor is in reach (5 far before) and L1 went 29.0 -> 45.8 mm
// from U8's SW (24.9 on cad's 354847c1, without the fuses). movedFarInductors finds no spot in reach: each one round U8
// is taken by F2, F1, Q7, J5 or D2. The far inductor is the warning that names it.
test("the scripted printer: every capacitor in reach and every fuse at its plug; L1 at most 45.8 mm from U8's SW (caps outrank inductors, lead-2, 10 Dec 2026) and warned by name and mm", () => {
	const s = machine(PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS)
	const l = layoutBoard(s)
	const r = reach(s)
	assert.ok(r["L1-U8.SW"] <= 45.8 + 0.5, JSON.stringify(r))
	assert.deepEqual(reachesOn(s, l.parts).filter((c) => c.straightMm > c.bound + CAP_REACH_MARGIN_MM).map((c) => c.label), [])
	const w = switchingInductorsFar(s)
	assert.deepEqual(w.map((v) => v.message.split(/[ ,]/)[0]), r["L1-U8.SW"] > INDUCTOR_REACH_MM ? ["L1"] : [])
	// In a newcomer's words first, the measurement under "Details:"; no larger board promised (lead-2, 10 Dec 2026).
	if (w.length) assert.match(w[0].message, /^L1, the coil of (step-down|step-up|servo supply|switching) regulator U8, sits \d+\.\d mm from the chip's switch pin; it should be within 10 mm\. The long copper between them can cause electrical noise\. Details: L1 to U8\.SW is \d+\.\d mm pad to pad/)
	if (w.length) assert.doesNotMatch(w[0].message, /larger/)
	const stubs = fuseStubGaps(s, l.parts)
	for (const [n, g] of stubs) assert.ok(g.gap <= g.bound, `${n} ${g.gap} over ${g.bound}`)
})

test("the scripted mill: L1 beside U11's SW through the inductor-room layout (25.2 mm on the plain layout; 9.7 on cad's design without the fuse), no capacitor out of reach but C37 (BRI-118), no inductor warning", () => {
	const s = machine(CNC_DESIGN, CNC_MACHINE, CNC_TARGETS)
	const l = layoutBoard(s)
	const r = Object.fromEntries(inductorReaches(s, l.parts).map((x) => [`${x.inductor}-${x.chip}.${x.pin}`, x.mm]))
	assert.ok(r["L1-U11.SW"] <= 4.5, JSON.stringify(r))
	// No capacitor out of reach but one explicit exception (lead-2, 10 Dec 2026, BRI-118): with the e-stop Q2 turned the right
	// way (VMOT to VMOT_SW, behind the input fuse F2), the current sense U10's VS capacitor C37 is 7.9 mm from its pin against
	// 5 mm, a warning (decoupling copper), not a hold. The layout that brings it in moved 44 parts against the far-capacitor
	// move's 37; a crowded owner moving with its own capacitors (movedFarOwner) is the follow-up. Any other far capacitor fails.
	const far = reachesOn(s, l.parts).filter((c) => c.straightMm > c.bound + CAP_REACH_MARGIN_MM)
	assert.deepEqual(far.map((c) => c.label), [".U10 > .VS to .C37 > .pin1"])
	assert.ok(far[0].straightMm <= 8.5, `C37 ${far[0].straightMm.toFixed(1)} mm from U10.VS`)
	assert.deepEqual(switchingInductorsFar(s), [])
	// 25.2 -> 4.0 since Q2 sits behind F2 (BRI-118; 22.2 -> 3.9 with Q2 turned round by the spindle terminal J3).
	assert.match(blindPadReasons.get([...blindPadReasons.keys()].at(-1)!) ?? "", /inductor room: kept; L1 25\.2 -> 4\.0 mm/)
})

test("cnc3-real: L1 beside U10's SW (10.9 mm on cad's layout, 354847c1)", () => {
	const r = reach(fixture("cnc3-real-rev28.json"))
	assert.ok(r["L1-U10.SW"] <= 4.5, JSON.stringify(r))
})

test("the arm: no inductor farther than cad's layout had it, and each one past the bound is a warning naming it, never a hold", () => {
	const s = fixture("arm-mock-rev14.json")
	const r = reach(s)
	// cad's layout (2fe811f6): L1 12.6, L2 11.2, L3 27.9, L4 41.0. The blind owners' layout took L4 to 3.9 and L3 to
	// 45.0; a sum of distances alone kept it.
	for (const [k, was] of [["L1-U8.SW", 12.6], ["L2-U9.SW", 11.2], ["L3-U10.SW", 27.9], ["L4-U11.SW", 41.0]] as const) assert.ok(r[k] <= was + 0.5, `${k} ${r[k]} mm, was ${was}`)
	const w = switchingInductorsFar(s)
	assert.deepEqual(w.map((v) => v.message.split(/[ ,]/)[0]).sort(), Object.entries(r).filter(([, mm]) => mm > INDUCTOR_REACH_MM).map(([k]) => k.split("-")[0]).sort())
	for (const v of w) {
		assert.equal(v.severity, "warn")
		assert.deepEqual(v.affects, [])
		assert.match(v.message, /Details: L\d to U\d+\.SW is \d+\.\d mm pad to pad on the board's layout, past 10 mm/)
	}
})

test("movedFarInductors: a switcher's inductor sent far from its SW pad comes back within reach alone, no capacitor going far (BRI-189, lead-2)", () => {
	const s = machine(CNC_DESIGN, CNC_MACHINE, CNC_TARGETS)
	const l = layoutBoard(s)
	const L = l.parts.find((b) => b.ref === "L1")!
	const U = l.parts.find((b) => b.ref === "U11")!
	const o = s.values.outline!
	const free = (x: number, y: number) =>
		Math.abs(x) + L.w / 2 <= o.widthMm / 2 - 1 && Math.abs(y) + L.h / 2 <= o.heightMm / 2 - 1 && l.parts.every((b) => b.ref === "L1" || Math.max(Math.abs(x - b.x) - (L.w + b.w) / 2, Math.abs(y - b.y) - (L.h + b.h) / 2) >= 1)
	let spot: { x: number; y: number } | undefined
	for (let x = -o.widthMm / 2; x <= o.widthMm / 2 && !spot; x += 0.5) for (let y = -o.heightMm / 2; y <= o.heightMm / 2 && !spot; y += 0.5) if (Math.hypot(x - U.x, y - U.y) > 25 && free(x, y)) spot = { x, y }
	assert.ok(spot, "a free spot far from U11")
	const far = { ...l, parts: l.parts.map((b) => (b.ref === "L1" ? { ...b, ...spot! } : b)) }
	assert.ok(inductorReaches(s, far.parts).find((r) => r.inductor === "L1")!.mm > INDUCTOR_REACH_MM)
	const capsFar = (ps: typeof l.parts) => reachesOn(s, ps).filter((c) => c.straightMm > c.bound + CAP_REACH_MARGIN_MM).map((c) => c.label)
	const back = movedFarInductors(s, far)!
	assert.ok(back, "moved")
	assert.ok(inductorReaches(s, back.parts).find((r) => r.inductor === "L1")!.mm <= INDUCTOR_REACH_MM)
	assert.deepEqual(back.parts.filter((b) => { const a = far.parts.find((x) => x.ref === b.ref)!; return a.x !== b.x || a.y !== b.y || a.rotation !== b.rotation }).map((b) => b.ref), ["L1"])
	assert.deepEqual(capsFar(back.parts).filter((c) => !capsFar(far.parts).includes(c)), [])
	// Nothing to move: null.
	assert.equal(movedFarInductors(s, l), null)
})
