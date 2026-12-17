// The placer's cost, held so it can't creep back (lead-2, 3 Dec 2026). The printer mock's checks ran past 20 minutes:
// the size search (space.ts minimumBoard) laid the board out a few hundred times, about 60 heights each with its own
// binary search, and every layout ran the series-switch check, which laid the whole board out again for its layer
// count. Counted in placer runs (circuit.ts layoutRuns), which a busy machine doesn't change; the times are loose
// ceilings on top.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { layerDecisions, layoutBoard, layoutRuns } from "../src/codegen/circuit.ts"
import { minimumBoard } from "../src/contract/space.ts"
import { completePowerTree } from "../src/contract/power-auto.ts"
import { PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { fixtureContract } from "./fixture.ts"
import { slow } from "./helpers.ts"

const printer = () => {
	const b = fixtureContract()
	const s0 = { ...b, values: { ...b.values, ...PRINTER_DESIGN, cncTargets: PRINT_TARGETS, cnc: PRINTER_MACHINE } } as typeof b
	return { ...s0, values: { ...s0.values, parts: completePowerTree(PRINTER_DESIGN.parts!, undefined, s0).parts } } as typeof b
}
const runs = <T>(f: () => T): { out: T; n: number; ms: number } => {
	layoutRuns.n = 0
	const t = Date.now()
	const out = f()
	return { out, n: layoutRuns.n, ms: Date.now() - t }
}

test("one layout of the CNC fixture: a dozen placer runs, not the switch check's second board", () => {
	const s = JSON.parse(readFileSync(new URL("./fixtures/cnc-81x66.json", import.meta.url), "utf8")) as ContractSnapshot
	layerDecisions.n = 0
	const r = runs(() => layoutBoard(s))
	// The layer count by the wide rails' lanes decided once, from the first layout, and held for every candidate (BRI-186):
	// with the spindle's current on VMOT_SW the lanes sit at the 15 % line, and judged per candidate 15 of 19 said 4 layers
	// and 4 said 2, each 4-layer verdict paying the switch's stepped layout (40 placer runs).
	assert.equal(layerDecisions.n, 1)
	// 12 on 3 Dec 2026 (the far capacitors' moves and the switch's step included); 3.9 s on an idle laptop, 5.3 s before.
	// The placer runs are the cost, counted; no millisecond bound (it fails on a busy machine, lead-2 9 Dec 2026).
	assert.ok(r.n <= 15, `${r.n} placer runs (${r.ms} ms)`)
})

test("the CNC fixture's size search: a staircase of heights asking for placement only", { skip: slow }, () => {
	const s = JSON.parse(readFileSync(new URL("./fixtures/cnc-81x66.json", import.meta.url), "utf8")) as ContractSnapshot
	const r = runs(() => minimumBoard({ ...s, values: { ...s.values, outline: { ...s.values.outline!, widthMm: s.values.outline!.widthMm + 1 } } }))
	assert.ok(r.out)
	// 62 placer runs and 19-24 s on 3 Dec 2026 (a millimetre wider than the fixture's board, so it has a size to find). The scripted printer's search was 390 runs and 332 s with the full layout at
	// every size, 126-162 runs and 53-86 s now; before the staircase, every height from the board's own down to 10 mm ran
	// its own binary search from 10 mm.
	assert.ok(r.n <= 80, `${r.n} placer runs for the search (${r.ms} ms)`)
})

test("the printer's size search: a staircase of heights, not a binary search from 10 mm at each", { skip: slow }, () => {
	const s = printer()
	const one = runs(() => layoutBoard(s))
	const r = runs(() => minimumBoard({ ...s, values: { ...s.values, outline: { ...s.values.outline!, widthMm: s.values.outline!.widthMm + 1 } } }))
	assert.ok(r.out)
	// On 4 layers by its stack: no lanes beside the parts (limitedBy "rail-copper" grew it to 94x68).
	assert.notEqual(r.out!.limitedBy, "rail-copper")
	// 28 heights, 75 sizes asked, 126-162 placer runs on 3 Dec 2026 (placement only: the size search's question). With the
	// full layout at every size it was 390 runs and 332 s, and before the staircase a few hundred sizes on top.
	assert.ok(r.n <= 200, `${r.n} placer runs for the search, ${one.n} for one layout (${r.ms} ms)`)
})
