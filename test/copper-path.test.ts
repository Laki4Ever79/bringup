// The physical copper between a pin and its capacitor (BRI-179): walked on the routed board, not read off what tscircuit
// charged to the trace.
import assert from "node:assert/strict"
import { test } from "node:test"
import { copperPathMm, readCopper } from "../src/tools/copper-path.ts"

const pad = (n: string, x: number, y: number, layers = '"F.Cu" "F.Paste" "F.Mask"') => `(pad "${n}" smd rect (at ${x} ${y}) (size 0.5 0.6) (layers ${layers}))`
const fp = (ref: string, x: number, y: number, rot: number, pads: string) =>
	`(footprint "x" (layer "F.Cu") (at ${x} ${y} ${rot}) (property "Reference" "${ref}" (at 0 0 0) (layer "F.SilkS")) ${pads})`
const seg = (x1: number, y1: number, x2: number, y2: number, layer = "F.Cu") => `(segment (start ${x1} ${y1}) (end ${x2} ${y2}) (width 0.15) (layer "${layer}") (net 1))`
const via = (x: number, y: number) => `(via (at ${x} ${y}) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))`
const board = (...items: string[]) => `(kicad_pcb (version 20240108) ${items.join(" ")})`

test("a straight track from the pin's pad to the capacitor's: its length", () => {
	const c = readCopper(board(fp("U6", 10, 10, 0, pad("8", 1, 0)), fp("C8", 10, 14, 0, pad("1", 1, 0)), seg(11, 10, 11, 14)))
	assert.equal(copperPathMm(c, "U6.8", "C8.1")!.toFixed(2), "4.00")
})

test("a detour through two vias and the bottom layer counts every millimetre; the shorter of two routes wins", () => {
	const items = [fp("U6", 0, 0, 0, pad("8", 0, 0)), fp("C8", 0, 4, 0, pad("1", 0, 0))]
	const detour = [seg(0, 0, 10, 0), via(10, 0), seg(10, 0, 10, 4, "B.Cu"), via(10, 4), seg(10, 4, 0, 4)]
	assert.equal(copperPathMm(readCopper(board(...items, ...detour)), "U6.8", "C8.1")!.toFixed(2), "24.00")
	assert.equal(copperPathMm(readCopper(board(...items, ...detour, seg(0, 0, 0, 4))), "U6.8", "C8.1")!.toFixed(2), "4.00")
})

test("a track that ends on the middle of another joins it there (a T), and a footprint's turn moves its pads", () => {
	// U6 turned 90°: its pad at local (2, 0) lands at (0, -2) in KiCad's frame (y down, counter-clockwise).
	const c = readCopper(board(fp("U6", 0, 0, 90, pad("8", 2, 0)), fp("C8", 6, 3, 0, pad("1", 0, 0)), seg(0, -2, 6, -2), seg(6, 3, 6, -2)))
	assert.equal(copperPathMm(c, "U6.8", "C8.1")!.toFixed(2), "11.00")
	const t = readCopper(board(fp("U6", 0, 0, 0, pad("8", 0, 0)), fp("C8", 3, 2, 0, pad("1", 0, 0)), seg(0, 0, 6, 0), seg(3, 0, 3, 2)))
	assert.equal(copperPathMm(t, "U6.8", "C8.1")!.toFixed(2), "5.00", "3 mm along to the T, 2 mm down")
})

test("pads joined by no track (only a pour, or nothing): null, not a length", () => {
	const c = readCopper(board(fp("U6", 0, 0, 0, pad("6", 0, 0)), fp("C8", 0, 4, 0, pad("2", 0, 0))))
	assert.equal(copperPathMm(c, "U6.6", "C8.2"), null)
	assert.equal(copperPathMm(c, "U6.99", "C8.2"), null, "a pad the board doesn't have")
})

test("a supply pin's capacitor over its bound in copper is reported, report-only for now: it wakes no agent and doesn't hold the design; a GND end isn't listed", async () => {
	const { checkConsistency, blocking } = await import("../src/contract/consistency.ts")
	const { fixtureArtifacts, fixtureContract } = await import("./fixture.ts")
	const a = fixtureArtifacts()
	a.board = { ...a.board!, longCapPaths: [
		{ label: ".U6 > .VDD to .C8 > .pin1", mm: 7.4, bound: 5, ground: false },
		{ label: ".U6 > .GND to .C9 > .pin2", mm: 5.23, bound: 5, ground: true },
	] }
	const v = checkConsistency(fixtureContract(), a).filter((x) => x.kind === "decoupling-copper-long")
	assert.equal(v.length, 1)
	// Plain first, the measurement under "Details: " (lead-2, 10 Dec 2026); no ticket numbers in what a person reads.
	assert.match(v[0].message, /^Capacitor C8 is 7\.4 mm of copper from U6's VDD pin; it should be within 5 mm\. .*check it in KiCad before ordering\. Details: U6 pin VDD to C8 pin 1: 7\.40 mm of copper on the rev \d+ board, over its 5 mm bound/)
	assert.doesNotMatch(v[0].message, /BRI-|Report-only/)
	assert.deepEqual(v[0].affects, [], "the board agent can't shorten it yet: as a violation it rebuilt the same board until the run ended unsettled")
	assert.equal(v[0].severity, "warn")
	assert.equal(blocking(v).length, 0)
})

// A GND end's length counts tracks only; over its bound it is excused only where the pour network joins its pads
// (lead-2, 10 Dec 2026): pieces joined through their vias count, a lone sliver joined only inside a part doesn't.
test("a GND end over its bound: joined when one pour network reaches both pads (a via-joined piece too), apart on a lone sliver or no pour, unread without the pour", async () => {
	const { judgeGroundEnds } = await import("../src/tools/copper-path.ts")
	const gnd = { label: ".U6 > .GND to .C9 > .pin2", mm: 5.41, bound: 5, ground: true, pin: "U6.6", cap: "C9.2" }
	const vdd = { label: ".U6 > .VDDIO to .C9 > .pin1", mm: 12.54, bound: 5, ground: false, pin: "U6.5", cap: "C9.1" }
	const piece = (layer: string, joined: number, vias: number, pads: string[]) => ({ net: "GND", layer, areaMm2: 10, vias, pads, joined })
	const main = [piece("F.Cu", 0, 12, ["U6.6", "C9.2", "U1.1"]), piece("B.Cu", 0, 30, [])]
	assert.equal(judgeGroundEnds([gnd], main)[0].pour, "joined", "both pads on the main pour")
	const viaJoined = [piece("F.Cu", 0, 2, ["U6.6"]), piece("B.Cu", 0, 30, []), piece("F.Cu", 0, 1, ["C9.2"])]
	assert.equal(judgeGroundEnds([gnd], viaJoined)[0].pour, "joined", "two F.Cu pieces joined through their vias to the B.Cu pour")
	const sliver = [piece("F.Cu", 0, 12, ["C9.2", "U1.1"]), piece("B.Cu", 0, 30, []), piece("F.Cu", 3, 0, ["U6.6", "U6.12"])]
	assert.equal(judgeGroundEnds([gnd], sliver)[0].pour, "apart", "U6's GND pad on a piece with no via: joined only inside U6")
	assert.equal(judgeGroundEnds([gnd], [piece("F.Cu", 0, 12, ["C9.2"])])[0].pour, "apart", "no pour reaches U6.6")
	assert.equal(judgeGroundEnds([gnd], null)[0].pour, "unread")
	assert.deepEqual(judgeGroundEnds([vdd], sliver)[0], vdd, "a supply end is left as it is")
})

test("a GND end the pour doesn't join warns (report-only); one it joins doesn't", async () => {
	const { checkConsistency, blocking } = await import("../src/contract/consistency.ts")
	const { fixtureArtifacts, fixtureContract } = await import("./fixture.ts")
	const a = fixtureArtifacts()
	a.board = { ...a.board!, longCapPaths: [
		{ label: ".U6 > .GND to .C9 > .pin2", mm: 5.41, bound: 5, ground: true, pour: "apart" },
		{ label: ".U6 > .GND to .C8 > .pin2", mm: 5.2, bound: 5, ground: true, pour: "joined" },
		{ label: ".U5 > .GND to .C6 > .pin2", mm: 5.3, bound: 5, ground: true, pour: "unread" },
	] }
	const v = checkConsistency(fixtureContract(), a).filter((x) => x.kind === "decoupling-copper-long")
	assert.equal(v.length, 1)
	assert.match(v[0].message, /^Capacitor C9's ground end is 5\.4 mm of track from U6's GND pin, with no ground pour joining them; it should be within 5 mm\./)
	assert.match(v[0].message, /Details: U6 pin GND to C9 pin 2: 5\.41 mm of track on the rev \d+ board, over its 5 mm bound, and no piece of ground pour joins the two pads/)
	assert.equal(v[0].severity, "warn")
	assert.equal(blocking(v).length, 0)
})

test("report.md notes a GND end the pour joins, or whose pour wasn't read, with its track-only mm; not one that warns", async () => {
	const { groundEndNotes } = await import("../src/report.ts")
	const lines = groundEndNotes([
		{ label: ".U6 > .GND to .C9 > .pin2", mm: 5.41, bound: 5, ground: true, pour: "joined" },
		{ label: ".U5 > .GND to .C6 > .pin2", mm: 5.3, bound: 5, ground: true, pour: "unread" },
		{ label: ".U6 > .GND to .C8 > .pin2", mm: 6, bound: 5, ground: true, pour: "apart" },
		{ label: ".U6 > .VDD to .C8 > .pin1", mm: 7, bound: 5, ground: false },
	])
	assert.deepEqual(lines, [
		"- Note: U6 pin GND to C9 pin 2: 5.41 mm of track, over its 5 mm bound; the ground pour joins the two pads, so the return runs through the pour",
		"- Note: U5 pin GND to C6 pin 2: 5.30 mm of track, over its 5 mm bound; the ground pour wasn't read on this machine (no KiCad), so the pour's join is unchecked",
	])
	assert.deepEqual(groundEndNotes(undefined), [])
})
