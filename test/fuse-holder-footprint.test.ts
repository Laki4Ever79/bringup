// The input fuse holder's footprint (Keystone 3568, catalog/footprints/keystone3568.json; BRI-145, lead-6 6 Dec 2026): each
// clip's two legs are one net (IN, IN_2 at one end; OUT, OUT_2 at the other), so the fuse is in the circuit. A swapped pairing
// would put IN and OUT on one clip: the copper would bridge the fuse and every check would still pass.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const fp = JSON.parse(readFileSync(new URL("../catalog/footprints/keystone3568.json", import.meta.url), "utf8")) as { pads: { pin: number; x: number; y: number }[] }
const parts = JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; footprint?: string; pins?: string[] }[]
const entry = parts.find((p) => p.footprint === "keystone3568")!
const pad = (name: string) => fp.pads.find((p) => p.pin === entry.pins!.indexOf(name) + 1)!
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

test("each clip's two legs carry one net: IN and IN_2 3.40 mm apart across the holder, OUT and OUT_2 likewise (Keystone p. 42, .134 [3.40])", () => {
	assert.deepEqual(entry.pins, ["IN", "IN_2", "OUT", "OUT_2"])
	for (const [a, b] of [["IN", "IN_2"], ["OUT", "OUT_2"]]) {
		assert.ok(Math.abs(pad(a).x - pad(b).x) < 0.01, `${a} and ${b} on one clip: the same x`)
		assert.ok(Math.abs(dist(pad(a), pad(b)) - 3.4) <= 0.05, `${a}-${b} ${dist(pad(a), pad(b))} mm`)
	}
})

test("the two clips 9.9 mm apart along the holder (.390 [9.9]), and no IN leg nearer an OUT leg than that", () => {
	assert.ok(Math.abs(Math.abs(pad("IN").x - pad("OUT").x) - 9.9) <= 0.05)
	for (const i of ["IN", "IN_2"]) for (const o of ["OUT", "OUT_2"]) assert.ok(dist(pad(i), pad(o)) >= 9.9 - 0.05, `${i}-${o} ${dist(pad(i), pad(o))} mm`)
})
