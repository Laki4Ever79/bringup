// The local move for pin capacitors out of reach (movedFarCaps, 2-3 Dec 2026): only the far capacitors move, by the
// placer's own gaps, and the move is quick. The real CNC (cnc3-real rev 28) leaves 7 capacitor ends past tscircuit's
// bound on its first layout; the layout with parts placed by their pads moved 44 of its 96 parts and stopped its
// routing. With the chip gap to every part the rover's IMU capacitor went 0.55 mm off U6 and routed 9-58 mm against its
// 5 mm bound; a check that re-derived the contract at every spot took 225 s a layout and 4 hours of board-pass planning.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { layoutBoard, movedFarCaps, reachesOn } from "../src/codegen/circuit.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const fixture = (f: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", f), "utf8")) as ContractSnapshot
const far = (s: ContractSnapshot, parts: Parameters<typeof reachesOn>[1]) => reachesOn(s, parts).filter((c) => c.straightMm > c.bound - 0.05)
const gap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => Math.max(Math.abs(a.x - b.x) - (a.w + b.w) / 2, Math.abs(a.y - b.y) - (a.h + b.h) / 2)

test("the real CNC: the local move fixes what it can in well under 2 s, moving only capacitors, each the parts' gap off its neighbours", () => {
	const s = fixture("cnc3-real-rev28.json")
	const first = layoutBoard(s, { pinPadRefs: [] })
	// 6 ends (7 before the spindle driver's input pull-down, P1, 4 Dec 2026, moved the first layout; the same two left far).
	assert.equal(far(s, first.parts).length, 6)
	const t = performance.now()
	const l = movedFarCaps(s, first)
	const ms = performance.now() - t
	assert.ok(ms < 2000, `the move took ${ms.toFixed(0)} ms`)
	assert.ok(l)
	const before = new Map(first.parts.map((b) => [b.ref, b]))
	const moved = l.parts.filter((b) => { const a = before.get(b.ref)!; return a.x !== b.x || a.y !== b.y || a.rotation !== b.rotation })
	assert.ok(moved.length <= 4 && moved.every((b) => /^C\d/.test(b.ref)), moved.map((b) => b.ref).join(","))
	const mcu = s.values.parts!.find((p) => p.role === "mcu")?.ref
	for (const b of moved)
		for (const o of l.parts)
			if (o.ref !== b.ref && o.ref !== mcu) assert.ok(gap(b, o) >= 1.5 - 1e-9, `${b.ref} ${gap(b, o).toFixed(2)} mm off ${o.ref}`)
	// Known: C31 (wedged between Q2 and J2) and C40 have no free spot in reach.
	assert.deepEqual([...new Set(far(s, l.parts).map((c) => c.cap))].sort(), ["C31", "C40"])
})

test("the rover at 49×29: its IMU capacitor isn't hugged against the IMU (the default layout leaves none far)", () => {
	const s = fixture("rover-nofr-49x29-rev13.json")
	const l = layoutBoard(s)
	assert.deepEqual(far(s, l.parts), [])
	const [u6, c8] = ["U6", "C8"].map((r) => l.parts.find((b) => b.ref === r)!)
	assert.ok(gap(c8, u6) >= 1.5 - 1e-9, `C8 ${gap(c8, u6).toFixed(2)} mm off U6`)
})

test("the real CNC: the capacitors the local move leaves far go in reach with their own chips placed by their pads, moving a fifth of the parts", () => {
	const s = fixture("cnc3-real-rev28.json")
	const local = movedFarCaps(s, layoutBoard(s, { pinPadRefs: [] }))!
	const l = layoutBoard(s)
	assert.equal(l.parts.length, local.parts.length)
	assert.deepEqual(far(s, l.parts).map((c) => `${c.cap} ${c.straightMm.toFixed(2)}`), [])
	// Q2 and U10 by their pads, not all seven pad-placed parts (which moved 45 of 96 and stopped the routing).
	const at = new Map(local.parts.map((b) => [b.ref, b]))
	const moved = l.parts.filter((b) => { const a = at.get(b.ref)!; return a.x !== b.x || a.y !== b.y || a.rotation !== b.rotation })
	assert.ok(moved.length <= 20, `${moved.length} parts moved: ${moved.map((b) => b.ref).join(",")}`)
})
