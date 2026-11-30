// A part with no spot at its rotation is tried turned before it is left out (30 Nov 2026). The free-tier rover's run at
// 48×29 mm (board-pass rover-nofr on d1bcf652, rev 13): the regulator's box grew to TI's land pattern, the battery plug
// moved below the middle, and the IMU (U6, LGA-14), its pin capacitors reserved below it, found no spot on any pin-pad
// layout; the plain layouts leave C8 6.36 mm off its pad. The run ended unsettled. Turned, its capacitors go above.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { boardParts, layoutBoard, unreachableCaps } from "../src/codegen/circuit.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const s = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/rover-nofr-48x29-rev13.json"), "utf8")) as ContractSnapshot

test("the rover's IMU, with no spot upright on the 48×29 pin-pad layout, is placed turned with its capacitors in reach", () => {
	const opts = { ldoFromUsbMm: 8, pinPads: true }
	const L = layoutBoard(s, opts)
	assert.equal(L.parts.length, boardParts(s).length, "every part placed")
	const u6 = L.parts.find((p) => p.ref === "U6")!
	assert.notEqual(u6.rotation, 0, "placed turned")
	assert.deepEqual(unreachableCaps(s, opts), [])
})

test("a part that fits upright stays upright: the plain layout is as before", () => {
	const L = layoutBoard(s, { ldoFromUsbMm: 8 })
	assert.equal(L.parts.find((p) => p.ref === "U6")!.rotation, 0)
})
