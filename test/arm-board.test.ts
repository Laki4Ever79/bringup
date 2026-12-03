// Arm task 6 (board): the servo plugs and their figure. Review Focus 4 (lead decision, 25 Nov 2026): the PZ254V (3 A)
// carrying an MG996R at stall at the arm's 6 V rail (2.5 A, 3.1 A with CONNECTOR_HEADROOM) is a figure, not a violation,
// and the figure's note names the servo's own lead as the real limit.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { loadMechCatalog, servoAt } from "../src/mechanics/catalog.ts"
import { armPlugFigures, SERVO_LEAD_NOTE } from "../src/arm/plugs.ts"

const root = new URL("..", import.meta.url).pathname
const servos = loadMechCatalog(root).servos ?? []
const boardCat = JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; ratedA?: number; source?: Record<string, { url: string; where: string }> }[]
const pz = boardCat.find((p) => p.mpn === "PZ254V-11-03P")!

test("MG996R plug: a figure, no violation, note names the lead", () => {
	const mg = servos.find((s) => s.mpn === "MG996R")!
	const at = servoAt(mg, 6)
	assert.ok(!("error" in at))
	assert.equal(at.stallA, 2.5)
	const { figures, violations } = armPlugFigures([{ ref: "JV2", plug: pz, servo: mg, railV: 6 }])
	assert.equal(figures.length, 1)
	assert.equal(figures[0].value, "2.5 A")
	assert.equal(figures[0].ok, false) // 3.1 A asked of a 3 A plug: under the headroom
	assert.ok(figures[0].note?.includes(SERVO_LEAD_NOTE))
	assert.ok(figures[0].sources?.some((x) => x.field === "ratedA") && figures[0].sources?.some((x) => x.field === "stallA" && x.mpn === "MG996R"))
	assert.deepEqual(violations, [])
})

test("a servo drawing more than the plug's plain rating is a violation", () => {
	const mg = servos.find((s) => s.mpn === "MG996R")!
	const { violations } = armPlugFigures([{ ref: "JV1", plug: { ...pz, ratedA: 2 }, servo: mg, railV: 6 }])
	assert.match(violations[0]?.message ?? "", /JV1 PZ254V-11-03P is rated 2 A but one MG996R at stall draws 2.5 A at 6 V/)
})

// A test arm board (test/fixtures/arm-board-test.json, built from run 21's Eurobot parts: the S3, PCA9685, AP63205, LDO
// and SY8368A, with six PZ254V plugs, a second SY8368A and the brick jack): what circuit.ts wires for values.arm.
const armBoard = () => JSON.parse(readFileSync(new URL("./fixtures/arm-board-test.json", import.meta.url), "utf8"))

test("arm board: 6 servo plugs on PCA9685 LED0..5", async () => {
	const { generatedNets } = await import("../src/codegen/circuit.ts")
	const s = armBoard()
	const n = generatedNets(s)
	const chans = [...s.values.arm.joints.map((j: { channel: number }) => j.channel), s.values.arm.gripper.channel]
	assert.deepEqual(chans, [0, 1, 2, 3, 4, 5])
	chans.forEach((ch: number, i: number) => assert.deepEqual(n.get(`SERVO_CH${ch}`), [`U6.LED${ch}`, `JV${i + 1}.SIG`]))
	// Every plug's +V on exactly one servo rail; no plug on the rover's 5 V servo net.
	const onRail = (ref: string) => ["VSERVO1", "VSERVO2", "VSERVO3"].filter((r) => n.get(r)?.includes(`${ref}.V5`))
	for (let i = 1; i <= 6; i++) assert.equal(onRail(`JV${i}`).length, 1, `JV${i}`)
	assert.equal(n.get("SERVO_5V"), undefined)
})

test("arm board: each rail's TPS54560 from the brick jack, wired and supported from its catalog entry (chip-support.ts)", async () => {
	const { generatedNets, supportParts, powerTree } = await import("../src/codegen/circuit.ts")
	const { armRails } = await import("../src/contract/arm-rails.ts")
	const s = armBoard()
	const n = generatedNets(s)
	const rails = armRails(s)!
	assert.deepEqual(rails.map((r) => r.supplyRef), ["U7", "U8", "U10"])
	// Its entry's nets: VIN on the brick, SW on its own switch node, both grounds; EN open (its pull-up enables it).
	for (const u of ["U7", "U8", "U10"]) {
		assert.ok(n.get("VIN_BRICK")!.includes(`${u}.VIN`), u)
		assert.deepEqual([n.get(`${u}_SW`)?.includes(`${u}.SW`), n.get("GND")!.includes(`${u}.GND_2`)], [true, true], u)
		assert.ok(![...n.values()].some((e) => e.includes(`${u}.EN`)), `${u}.EN open`)
	}
	assert.ok(n.get("VIN_BRICK")!.includes("J10.VIN"))
	assert.equal(n.get("VIN_BRICK")!.length, new Set(n.get("VIN_BRICK")).size, "each pin once")
	assert.equal(powerTree(s)?.buck?.ref, "U9")
	assert.ok(n.get("VIN_BRICK")!.includes("U9.VIN"), "the logic's buck from the jack")
	const sp = supportParts(s)
	const of = (u: string) => sp.filter((x) => x.near === u)
	for (const [u, rail] of [["U7", "VSERVO1"], ["U8", "VSERVO2"], ["U10", "VSERVO3"]] as const) {
		const parts = of(u)
		// The divider from the rail to FB: 33k/5.1k (5.98 V) of JLCPCB's basic resistors.
		const top = parts.find((x) => x.spec.kind === "resistor" && "net" in x.a && x.a.net === rail)!
		assert.deepEqual([top.spec.value, top.b], ["33k", { ref: u, pin: "FB" }], u)
		// The catch Schottky from the switch node to ground (pad 1 the cathode), the inductor on to the rail.
		const d = parts.find((x) => x.spec.mpn === "SS56(SMB)")!
		assert.deepEqual([d.a, d.b], [{ net: `${u}_SW` }, { net: "GND" }])
		assert.deepEqual([parts.find((x) => x.spec.kind === "inductor")!.b], [{ net: rail }])
		assert.equal(parts.find((x) => x.job.includes("RT resistor"))!.spec.value, "200k")
		assert.equal(parts.filter((x) => x.job.includes("output capacitor")).length, 5)
	}
	const ceramics = sp.filter((x) => x.spec.kind === "capacitor" && "net" in x.a && x.a.net === "VIN_BRICK" && x.spec.value === "10uF")
	assert.equal(ceramics.length, 8) // two per TPS54560, two for the LMR16010 (the logic's step-down)
	for (const c of ceramics) assert.equal(c.spec.mpn, "CL31A106KBHNNNE")
})

test("arm board input protection: SMBJ20A cathode on the brick net, 100 uF electrolytic + on it, both beside the jack", async () => {
	const { supportParts, generatedNets } = await import("../src/codegen/circuit.ts")
	const s = armBoard()
	const sp = supportParts(s)
	const tvs = sp.find((x) => x.spec.mpn === "SMBJ22A")!
	const elec = sp.find((x) => x.spec.mpn === "EEEFK1V101P")!
	for (const x of [tvs, elec]) {
		assert.deepEqual([x.a, x.b, x.near], [{ net: "VIN_BRICK" }, { net: "GND" }, "J10"])
		assert.deepEqual(x.pins, ["pin1", "pin2"]) // pad 1: the TVS's cathode band, the electrolytic's +
	}
	assert.ok(generatedNets(s).get("VIN_BRICK")!.includes(`${tvs.ref}.pin1`))
})

test("hot-plug check: the brick at its maximum picks the TVS; the clamp at the estimated surge is held against the rail chip", async () => {
	const { armInrush, HOTPLUG_SURGE_A } = await import("../src/arm/inrush.ts")
	const { armInputTvs, tvsClampAt, brickMaxV } = await import("../src/arm/tvs.ts")
	const s = armBoard()
	// 19.5 V ±5 % (an estimate when the brick gives none) reaches 20.48 V: over the SMBJ20A's 20 V, so the SMBJ22A.
	assert.equal(brickMaxV(19.5), 20.48)
	assert.equal(armInputTvs(s.values.arm.input)?.mpn, "SMBJ22A")
	const r = armInrush(s)
	// Its clamp at 5 A (linear model): 26.9 + (35.5 - 26.9) x 5 / 16.9 = 29.44 V, over the SY8368A's 28 V.
	assert.ok(Math.abs(tvsClampAt(armInputTvs(s.values.arm.input)!, HOTPLUG_SURGE_A) - 29.44) < 0.01)
	assert.equal(r.figure?.value, "29.44 V (TVS rated clamp 35.5 V)")
	// One rule for every chip on the input (lead-2, 26 Nov 2026): rated over the TVS's clamp at its full pulse, 35.5 V.
	// The rail chips (TPS54560) and the logic's step-down (LMR16010, which replaced the AP63205's 32 V) are rated 65 V.
	assert.equal(r.figure?.ok, true)
	assert.match(r.figure?.limit ?? "", /at most 65 V/)
	assert.deepEqual(r.violations, [])
	// A 20 V brick at ±5 % (GST120A20): 21 V, still the SMBJ22A; a 24 V brick has no TVS that stays off.
	s.values.arm.input = { ...s.values.arm.input, volts: 20, tolerancePct: 5 }
	assert.equal(armInputTvs(s.values.arm.input)?.mpn, "SMBJ22A")
	s.values.arm.input = { ...s.values.arm.input, volts: 24 }
	assert.match(armInrush(s).violations[0]?.message ?? "", /over every input TVS's stand-off/)
})

test("every two-pad land pattern (inductors, the electrolytic) fits inside the box the placer keeps for it", async () => {
	const { INDUCTOR_FOOTPRINTS, footprintBox } = await import("../src/codegen/circuit.ts")
	for (const [name, f] of Object.entries(INDUCTOR_FOOTPRINTS)) {
		const [w, h] = footprintBox(name)
		assert.ok(2 * f.cx + f.padW <= w + 1e-9, `${name}: pads span ${2 * f.cx + f.padW} mm, box ${w} mm`)
		assert.ok(f.padH <= h && f.body[0] <= w && f.body[1] <= h, name)
	}
})

test("a SOT-23's pads and the generator's own lands are known to the reach check (tscircuit's own positions)", async () => {
	const { sotPinOffset, capsUnchecked } = await import("../src/codegen/circuit.ts")
	assert.deepEqual(sotPinOffset("sot23_6", 6), { x: 1.3, y: 0.95 })
	assert.deepEqual(sotPinOffset("sot23_5", 5), { x: 1.137, y: 0.95 })
	// The arm's chips (TPS54560 and LMR16010 on the DDA land, the IMU-less S3 board): no pin capacitor the check skips.
	const s = JSON.parse(readFileSync(new URL("./fixtures/arm-board-test.json", import.meta.url), "utf8"))
	assert.deepEqual(capsUnchecked(s), [])
})

// The arm's rails get their copper on 4 layers (arm task 6, option a; lead-2, 26 Nov 2026). On 2 layers they reached their
// IPC-2221 width on only 5-31 % of their track, at 62x47 and at 71x54. On 4 (ground on In1, each rail's region of In2,
// stitched to its pads; signals on all four layers): DRC 0 errors, 0 unconnected, consistency clean (npm run board --
// test/fixtures/arm-board-test.json, 26 Nov 2026, 135 s). What the build relies on is pinned here.
// With the rails in strips (30 Nov 2026) their lanes are shorter: 578 mm² of the 80x60 board (12 %) against 833 (17 %)
// placed by role, so the estimate keeps 2 layers; a 2-layer build left short goes to 4 as measured (boardLayers).
test("the arm board's rails, on 4 layers, each get their own region of the power layer, each wide enough", async () => {
	const { boardLayers, planeRails, powerPlaneRegions, supplyWidths } = await import("../src/codegen/circuit.ts")
	const s0 = JSON.parse(readFileSync(new URL("./fixtures/arm-board-test.json", import.meta.url), "utf8"))
	assert.equal(boardLayers(s0).layers, 2)
	const s = { ...s0, values: { ...s0.values, outline: { ...s0.values.outline, layers: 4 } } }
	assert.deepEqual(planeRails(s).sort(), ["VIN_BRICK", "VSERVO1", "VSERVO2", "VSERVO3"])
	const regions = powerPlaneRegions(s)
	assert.ok(regions.length >= 4)
	for (const r of regions.filter((x) => Number.isFinite(x.neckMm))) assert.ok(r.neckMm >= supplyWidths(s).get(r.net)!, r.net)
})

test("the pin-pad layouts (pinPads) come after every plain one, so a board that routed before keeps its first layout", async () => {
	const { withPinPadLayouts, layoutAttempts } = await import("../src/tools/board.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/arm-board-test.json", import.meta.url), "utf8"))
	const plain = layoutAttempts(s, [{}])
	const all = withPinPadLayouts(s, plain)
	assert.deepEqual(all.slice(0, plain.length), plain)
	// Since the reach-triggered layout (2 Dec 2026) the arm's plain layouts already place its pin parts by their pads,
	// so a pinPads try that lays out the same is dropped: the extras may be none, and any there are come last.
	assert.ok(all.slice(plain.length).every((p) => p.pinPads))
})

test("on every layout the build tries, the debug footprint's holes stay clear of the top parts (C2 sat on them on a pin-pad layout)", async () => {
	const { layoutBoard, debugPort } = await import("../src/codegen/circuit.ts")
	const { layoutAttempts, withPinPadLayouts } = await import("../src/tools/board.ts")
	const s = JSON.parse(readFileSync(new URL("./fixtures/arm-board-test.json", import.meta.url), "utf8"))
	for (const o of withPinPadLayouts(s, layoutAttempts(s, [{}]))) {
		const dp = debugPort(s, o).placed
		if (!dp) continue
		for (const b of layoutBoard(s, o).parts)
			for (const h of dp.holes) assert.ok(Math.abs(h.x - b.x) > b.w / 2 || Math.abs(h.y - b.y) > b.h / 2, `${JSON.stringify(o)}: JD1 hole at ${h.x},${h.y} inside ${b.ref}`)
	}
})

// The pads and the debug footprint go round the layout the board is built with, every option of it: they took only
// capsAlong and pinPads, so a layout with the LDO elsewhere (ldoFromUsbMm) was built with the default layout's debug spot,
// and the CNC's C17 sat over JD1's holes (30 Nov 2026: 14 of the CNC's 32 layouts, 24 of the rover mock's 48).
test("every layout the build tries is built with its own debug footprint spot", async () => {
	const { layoutBoard, debugPort, padOptsOf, LDO_FROM_USB_MM } = await import("../src/codegen/circuit.ts")
	const { layoutAttempts, withPinPadLayouts } = await import("../src/tools/board.ts")
	const attempts = [{ ldoFromUsbMm: LDO_FROM_USB_MM }, { ldoFromUsbMm: LDO_FROM_USB_MM, usbKeepouts: true }, ...[7, 9.5, 11].flatMap((ldoFromUsbMm) => [{ ldoFromUsbMm }, { ldoFromUsbMm, usbKeepouts: true }])]
	for (const file of ["cnc-81x66.json", "rover-mock-rev11.json"]) {
		const s = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8"))
		for (const o of withPinPadLayouts(s, layoutAttempts(s, attempts))) {
			const own = layoutBoard(s, o).debug
			const used = debugPort(s, padOptsOf(o)).placed
			assert.deepEqual(used && [used.x, used.y, used.rotation], own && [own.x, own.y, own.rotation], `${file} ${JSON.stringify(o)}`)
		}
	}
})

// The arm's rails in strips (layoutBoard): the brick's bus at the end away from the MCU, a column per servo rail (buck,
// inductor and output capacitors, plugs). Placed by role at the centre, the plugs sat in ref order across the board from
// their bucks and VSERVO1, VSERVO2 and VIN_BRICK each fell into 3 or 4 pieces on In2 at any size (gallery arm mock,
// 30 Nov 2026), which consistency reports as a placement fault no board size cures.
test("an arm's servo rails and the brick's rail each stay one piece on the power layer, at its size and larger", async () => {
	const { powerPlaneRegions } = await import("../src/codegen/circuit.ts")
	// arm-gallery-78x55-rev14: the gallery mock on 73b2ffa8 sized its board 78×55, where VSERVO3's output capacitor C31
	// found no room in its column and went to the far corner among VIN_BRICK's parts (UNSETTLED, 1 violation, 30 Nov
	// 2026): the output parts now stay in their column.
	for (const file of ["arm-board-test.json", "arm-mock-rev14.json", "arm-gallery-78x55-rev14.json"]) {
		const s0 = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8"))
		for (const [w, h] of [[76, 55], [78, 55], [80, 57], [88, 63]]) {
			const s = { ...s0, values: { ...s0.values, outline: { ...s0.values.outline, widthMm: w, heightMm: h, layers: 4 } } }
			const nets = powerPlaneRegions(s).map((r) => r.net)
			for (const net of ["VSERVO1", "VSERVO2", "VSERVO3", "VIN_BRICK"]) assert.equal(nets.filter((n) => n === net).length, 1, `${file} ${w}x${h}: ${net} in ${nets.filter((n) => n === net).length} pieces`)
		}
	}
})
