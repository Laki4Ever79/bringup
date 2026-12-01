// tscircuit's router leaves a small pad by 0.05 mm and drops a via there, its hole over the pad: the SHT40's 0.5 mm VSS
// pad on the 50×30 fixture ("Via hole at (1.00mm, 12.40mm) overlaps SMD pad U2.VSS", 29 Nov 2026). tscircuit exits 1;
// the board build slides the via off its own net's pad, clear of other nets' copper, and fails the layout if one is
// still on a pad (KiCad's DRC doesn't flag a via in a pad of its own net, and it wicks the solder away at assembly).
import { test } from "node:test"
import assert from "node:assert/strict"
import { nudgeVias, viasInPads } from "../src/tools/via-edge.ts"
import { onlyViaOnPad, sizeFailure } from "../src/tools/board.ts"

const RULES = { edgeMm: 0.3, holeMm: 0.2, holeToHoleMm: 0.25 }
// The fixture's corner of the board: the SHT40 at (100, 88), its VSS pad (GND, net 6) 0.5 × 0.3 at (100.7, 87.6), the
// router's GND via 0.3 mm out on its track, and, when asked, VDD's track (net 7) running past just beside it.
const board = (opts: { viaNet?: number; vddTrack?: boolean } = {}) => `(kicad_pcb
  (gr_rect (start 75 73) (end 125 103) (layer "Edge.Cuts"))
  (footprint "tscircuit:SHT40" (layer "F.Cu") (at 100 88 0)
    (pad "4" smd rect (at 0.7 -0.4 0) (size 0.5 0.3) (layers F.Cu F.Paste F.Mask) (net 6 "GND"))
    (pad "3" smd rect (at 0.7 0.4 0) (size 0.5 0.3) (layers F.Cu F.Paste F.Mask) (net 7 "V3V3"))
  )
  (segment (start 100.7 87.6) (end 101.0 87.6) (width 0.15) (layer "F.Cu") (net 6))
  (via (at 101.0 87.6) (size 0.45) (drill 0.25) (layers F.Cu B.Cu) (net ${opts.viaNet ?? 6}))
  (segment (start 101.0 87.6) (end 106 87.6) (width 0.15) (layer "B.Cu") (net 6))
${opts.vddTrack ? `  (segment (start 100.88 88.4) (end 101.4 87.88) (width 0.15) (layer "F.Cu") (net 7))\n  (segment (start 101.4 87.88) (end 103 87.88) (width 0.15) (layer "F.Cu") (net 7))\n` : ""})`
const via = (pcb: string) => /\(via \(at ([\d.]+) ([\d.]+)\)/.exec(pcb)!.slice(1).map(Number)

test("a via on its own net's pad is found, and nudgeVias slides it off along its own track, the track's end with it", () => {
	assert.equal(viasInPads(board()).length, 1)
	const { pcb, moved } = nudgeVias(board(), RULES)
	assert.equal(moved.length, 1)
	assert.deepEqual(viasInPads(pcb), [])
	const [x, y] = via(pcb)
	assert.ok(x > 101.0 && Math.abs(y - 87.6) < 1e-6, `straight out along its track: (${x}, ${y})`)
	assert.ok(x - 100.95 >= 0.225, "its ring clears the pad's edge")
	// The top track from the pad and the bottom one onward both end on it still.
	assert.equal((pcb.match(new RegExp(`\\(start ${x} 87\\.6\\)|\\(end ${x} 87\\.6\\)`, "g")) ?? []).length, 2, pcb)
})

test("with another net's track beside it, the via goes to the nearest spot where it and its dragged tracks are clear", () => {
	const { pcb, moved } = nudgeVias(board({ vddTrack: true }), RULES)
	assert.equal(moved.length, 1)
	assert.deepEqual(viasInPads(pcb), [])
	const [x, y] = via(pcb)
	// Straight out it would land on VDD's track (the fixture's short, 29 Nov 2026): not there.
	const onVdd = Math.abs(y - 87.88) < 0.4 && x > 101.1 && x < 103
	assert.ok(!onVdd, `on VDD's track: (${x}, ${y})`)
})

test("a via on another net's pad is not moved: it is still found, and the layout fails", () => {
	const { pcb, moved } = nudgeVias(board({ viaNet: 9 }), RULES)
	assert.equal(moved.length, 0)
	assert.equal(viasInPads(pcb).length, 1)
})

// The rover's second layout (30 Nov 2026): tscircuit's router put a GND via with its ring exactly on the edge of the LDO's
// GND pad (gap 0, 0.22499999 by float), boxed in by VBAT's track. The nudge took it as clear (>= size / 2), viasInPads as
// on the pad (< size / 2), and the layout was refused. Both read a ring on the edge as off the pad now; one a hair over
// it is still slid off.
test("a via ring exactly on its pad's edge is off the pad for both the nudge and the refusal; a hair over is slid off", () => {
	const ldo = (x: number) => `(kicad_pcb
  (gr_rect (start 60 90) (end 110 120) (layer "Edge.Cuts"))
  (footprint "tscircuit:RT9080" (layer "F.Cu") (at 84 105 0)
    (pad "2" smd rect (at -1.3 0 0) (size 1.1 0.6) (layers F.Cu F.Paste F.Mask) (net 6 "GND"))
  )
  (segment (start 82.833962 105.133962) (end ${x} 105.133501) (width 0.15) (layer "F.Cu") (net 6))
  (via (at ${x} 105.133501) (size 0.45) (drill 0.25) (layers F.Cu B.Cu) (net 6))
  (segment (start ${x} 105.133501) (end ${x} 110) (width 0.15) (layer "B.Cu") (net 6))
)`
	assert.deepEqual(viasInPads(ldo(83.475)), [])
	assert.equal(nudgeVias(ldo(83.475), RULES).moved.length, 0)
	const over = ldo(83.45)
	assert.equal(viasInPads(over).length, 1)
	const { pcb, moved } = nudgeVias(over, RULES)
	assert.equal(moved.length, 1)
	assert.deepEqual(viasInPads(pcb), [])
})

test("a build that failed only on vias dropped on pads is not the board's size; a pin left unrouted is", () => {
	const via = "Via hole at (1.00mm, 12.40mm) overlaps SMD pad U2.VSS at (0.70mm, 12.40mm)"
	assert.equal(onlyViaOnPad([via]), true)
	assert.equal(onlyViaOnPad([via, "Port pin1 on J1 is missing a trace"]), false)
	assert.equal(onlyViaOnPad([]), false)
	assert.equal(sizeFailure(`tscircuit build failed (exit 1):\n${via}\nfull log: /tmp/x/build.log`), false)
	assert.equal(sizeFailure("tscircuit build failed (exit 1):\nPort pin1 on J1 is missing a trace\nfull log: /tmp/x/build.log"), true)
})

test("a slid via never lands in a keepout (the SHT40's body: no copper under the sensor), and with nowhere clear it stays and fails", async () => {
	const { keepoutBoxes } = await import("../src/tools/via-edge.ts")
	// Where it goes with nothing forbidden; then the same with a keepout over that spot (a sensor's body on the real
	// fixture: there every spot outward was blocked and it went back over the SHT40): it goes elsewhere, clear of it.
	const [fx, fy] = via(nudgeVias(board({ vddTrack: true }), RULES).pcb)
	const box = { minX: fx - 0.3, minY: fy - 0.3, maxX: fx + 0.3, maxY: fy + 0.3 }
	const kept = nudgeVias(board({ vddTrack: true }), { ...RULES, forbidden: [box] })
	const [kx, ky] = via(kept.pcb)
	const gap = Math.hypot(Math.max(0, box.minX - kx, kx - box.maxX), Math.max(0, box.minY - ky, ky - box.maxY))
	assert.ok(gap >= 0.225, `its ring in the keepout: (${kx}, ${ky})`)
	assert.deepEqual(viasInPads(kept.pcb), [])
	// A keepout zone as KiCad writes it is read back as its box.
	const zone = `(kicad_pcb (zone (net 0) (net_name "") (layers "F.Cu") (keepout (tracks not_allowed) (vias not_allowed) (copperpour not_allowed)) (polygon (pts (xy 99.65 87.25) (xy 100.35 87.25) (xy 100.35 88.75) (xy 99.65 88.75)))))`
	assert.deepEqual(keepoutBoxes(zone), [{ minX: 99.65, minY: 87.25, maxX: 100.35, maxY: 88.75 }])
	// Hemmed in on every side (the whole neighbourhood forbidden), the via stays on its pad and the layout fails.
	const boxed = nudgeVias(board(), { ...RULES, forbidden: [{ minX: 98, minY: 86, maxX: 100.95, maxY: 90 }, { minX: 100.95, minY: 86, maxX: 104, maxY: 90 }] })
	assert.equal(viasInPads(boxed.pcb).length, 1)
})

test("a build that failed only on vias on pads gets the 4-layer retry, not a bigger board", async () => {
	const { retryOnFour } = await import("../src/tools/board.ts")
	const msg = "tscircuit build failed (exit 1):\nVia hole at (1.00mm, 12.40mm) overlaps SMD pad U2.VSS at (0.70mm, 12.40mm)\nfull log: /tmp/x/build.log"
	assert.equal(retryOnFour(msg, false), true)
	assert.equal(sizeFailure(msg), false)
})

test("an SHT4x's body box is read from where its footprint sits: the via fix-ups keep vias out of it", async () => {
	const { bodyBox } = await import("../src/tools/via-edge.ts")
	const pcb = `(kicad_pcb (footprint "tscircuit:SHT40" (layer "F.Cu") (at 100 88 0) (property "Reference" "U2" (at 0 -3 0))))`
	assert.deepEqual(bodyBox(pcb, "U2", 1.5, 1.5), { minX: 99.25, minY: 87.25, maxX: 100.75, maxY: 88.75 })
	const turned = pcb.replace("(at 100 88 0)", "(at 100 88 90)")
	assert.deepEqual(bodyBox(turned, "U2", 2, 1), { minX: 99.5, minY: 87, maxX: 100.5, maxY: 89 })
	assert.equal(bodyBox(pcb, "U3", 1.5, 1.5), null)
	// From the catalog: the SHT40 has the keepout and its 1.5 mm body; the SHTC3, whose centre pad is soldered, has none.
	const { noCopperUnder } = await import("../src/codegen/circuit.ts")
	assert.deepEqual(noCopperUnder({ mpn: "SHT40-AD1B-R2" }), [1.5, 1.5])
	assert.equal(noCopperUnder({ mpn: "SHTC3-TR-2.5KS" }), null)
})

test("a via wholly inside a pad (a thermal pad's own) is neither moved nor refused; only one across a pad's edge is", () => {
	const ep = `(kicad_pcb
  (gr_rect (start 75 73) (end 125 103) (layer "Edge.Cuts"))
  (footprint "tscircuit:DRV8833" (layer "F.Cu") (at 100 88 0)
    (pad "17" smd rect (at 0 0 0) (size 2.31 2.46) (layers F.Cu F.Paste F.Mask) (net 6 "GND"))
  )
  (via (at 100.3 88.2) (size 0.45) (drill 0.25) (layers F.Cu B.Cu) (net 6))
)`
	const { moved } = nudgeVias(ep, RULES)
	assert.equal(moved.length, 0)
	assert.deepEqual(viasInPads(ep), [])
	// Inside an ordinary pad (a 1206's 1.6 × 1.0 mm, under 1.5 mm one way): via-in-pad without fill, refused.
	const pad1206 = ep.replace('(pad "17" smd rect (at 0 0 0) (size 2.31 2.46)', '(pad "1" smd rect (at 0 0 0) (size 1.6 1.0)').replace("(via (at 100.3 88.2)", "(via (at 100.2 88.1)")
	assert.equal(viasInPads(pad1206).length, 1)
})

test("Freerouting's board names its nets everywhere: the same via on its own net's pad slides off there too", () => {
	// KiCad 10's format, as Freerouting's board is written: (net "GND") on vias, tracks and pads alike.
	const named = board().replace(/\(net 6 "GND"\)/g, '(net "GND")').replace(/\(net 7 "V3V3"\)/g, '(net "V3V3")').replace(/\(net 6\)/g, '(net "GND")')
	assert.equal(viasInPads(named).length, 1)
	const { pcb, moved } = nudgeVias(named, RULES)
	assert.equal(moved.length, 1)
	assert.equal(moved[0].net, "GND")
	assert.deepEqual(viasInPads(pcb), [])
})
