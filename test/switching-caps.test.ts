// A switching regulator's BOOT, SW and COMP capacitors out of reach on the board's layout (src/contract/switching-caps.ts,
// lead-2 2-3 Dec 2026): a violation naming the nearest outline that keeps them beside their pins, which the mock architect
// sets with sizeReason "switching-caps". The 78x55 gallery arm: no layout at that size keeps its 4 bucks' capacitors near
// without cutting the power plane (planePieces 0 → 4), and one more millimetre or a few on a side does.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { switchingCapsFar } from "../src/contract/switching-caps.ts"
import { resized, sizeReasonHolds, switchingRoom, SIZE_REASONS } from "../src/contract/space.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const fixture = (f: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", f), "utf8")) as ContractSnapshot

test("the 78x55 gallery arm: its bucks' SW, BOOT and COMP capacitors are named, and the nearest room keeps them by their pins", () => {
	const s = fixture("arm-gallery-78x55-rev14.json")
	const v = switchingCapsFar(s)
	assert.deepEqual(v.map((x) => x.message.split(" ")[0]).sort(), ["C15", "C18", "C25", "C28", "C35", "C38", "C8"])
	assert.ok(v.every((x) => x.kind === "switching-cap-far" && x.fields.includes("outline") && x.affects.includes("architect")))
	assert.match(v.find((x) => x.message.startsWith("C18"))!.message, /^C18 \(U9's BOOT–SW capacitor\) is [\d.]+ mm from its pin/)
	const room = switchingRoom(s, 78, 55)!
	assert.ok(room && room.widthMm * room.heightMm <= 83 * 55, JSON.stringify(room))
	assert.deepEqual(switchingCapsFar(resized(s, room.widthMm, room.heightMm)), [])
	assert.ok("switching-caps" in SIZE_REASONS)
	assert.equal(sizeReasonHolds(s, { kind: "switching-caps", detail: "x" }), true)
})

test("no switching regulator, or its capacitors in reach: nothing", () => {
	assert.deepEqual(switchingCapsFar(fixture("rover-nofr-49x29-rev13.json")), [])
	assert.deepEqual(switchingCapsFar(fixture("cnc3-real-rev28.json")), [])
})
