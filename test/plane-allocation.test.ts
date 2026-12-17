// Each rail's region of In2 whole, or the rail off the plane (lead-2, 10 Dec 2026): slot 10's CNC mock had VMOT in two
// pieces cut by VMOT_SW, after slots 8 and 9 had other rails cut; a placement change only moved which. On the pads of
// that board (test/fixtures/cnc-slot10-in2.json), the allocation must come out whole or take a rail off and say so.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { allocatePlane, offPlaneIn, offPlaneMarker, planeSplitPieces, type PlaneInputs } from "../src/codegen/circuit.ts"
import { planeRegions } from "../src/codegen/plane-regions.ts"

const fx = JSON.parse(readFileSync(new URL("./fixtures/cnc-slot10-in2.json", import.meta.url), "utf8")) as { widthMm: number; heightMm: number; rails: { net: string; points: { x: number; y: number }[] }[] }
const inputs = (): PlaneInputs => ({ widthMm: fx.widthMm, heightMm: fx.heightMm, rails: fx.rails.map((r) => ({ net: r.net, points: r.points.map(({ x, y }) => ({ x, y })) })), need: new Map([["VMOT", 0.35], ["VMOT_SW", 0.35]]), within: null })

test("slot 10's CNC In2: the plain allocation cuts VMOT in pieces (the hold slot 10 ended on)", () => {
	const p = inputs()
	const plain = planeRegions(p.widthMm, p.heightMm, p.rails)
	assert.ok(plain.filter((r) => r.net === "VMOT").length > 1, `VMOT in ${plain.filter((r) => r.net === "VMOT").length} piece(s)`)
})

test("slot 10's CNC In2: allocated, every rail left on the plane is whole, and a rail taken off is named with why", () => {
	const a = allocatePlane(inputs(), new Set())
	assert.equal(planeSplitPieces(a.regions), 0)
	for (const n of new Set(a.regions.map((r) => r.net))) assert.equal(a.regions.filter((r) => r.net === n).length, 1, n)
	for (const x of a.offPlane) {
		assert.ok(!a.regions.some((r) => r.net === x.net), `${x.net} is off and has no region`)
		assert.match(x.why, /fell into pieces/)
		assert.match(x.why, /0\.35 mm/)
	}
	console.log("off the plane:", JSON.stringify(a.offPlane.map((x) => x.net)), "regions:", JSON.stringify(a.regions.map((r) => [r.net, r.neckMm])))
	// Whole and wide enough: each region's neck takes its rail's 0.35 mm, so the neck check doesn't hold it either.
	for (const r of a.regions) assert.ok(r.neckMm >= 0.35, `${r.net} necks to ${r.neckMm} mm`)
	// The generated board's marker carries the decision to the build, which routes that rail as a track.
	const tsx = a.offPlane.map((x) => offPlaneMarker(x.net, x.why)).join("\n")
	assert.deepEqual(offPlaneIn(tsx), a.offPlane.map((x) => x.net))
})

test("a heater-stack net never comes off the plane: its split stays for the plane check to hold", () => {
	const a = allocatePlane(inputs(), new Set(["VMOT", "VMOT_SW"]))
	assert.deepEqual(a.offPlane, [])
})

test("a rail no shape keeps whole comes off the plane, the one with the least width needed: here A, cut by B's wall of pads", () => {
	// B's pads a wall across the board at x = 0, 1 mm apart; A's pads either side of it. No weight takes A across.
	const wall = Array.from({ length: 39 }, (_, k) => ({ x: 0, y: -19 + k }))
	const p: PlaneInputs = { widthMm: 60, heightMm: 40, rails: [{ net: "A", points: [{ x: -20, y: 0 }, { x: 20, y: 0 }] }, { net: "B", points: wall }], need: new Map([["A", 0.35], ["B", 0.8]]), within: null }
	assert.ok(planeSplitPieces(planeRegions(p.widthMm, p.heightMm, p.rails)) > 0)
	const a = allocatePlane(p, new Set())
	assert.deepEqual(a.offPlane.map((x) => x.net), ["A"])
	assert.match(a.offPlane[0].why, /^with its own region of In2, A fell into pieces there; it is routed on the outer layers at its full 0\.35 mm instead$/)
	assert.deepEqual(a.regions.map((r) => r.net), ["B"])
	// B a heater-stack net and A too: nothing comes off, the split stays for the plane check.
	assert.deepEqual(allocatePlane(p, new Set(["A", "B"])).offPlane, [])
})
