// The scripted 3D printer (src/inference/scripts.ts PRINTER_DESIGN, docs/printer.md gap 3): the printer brief routes to
// it, its machine passes the stepper-machine shape as a print process, and the CNC's spindle chain is gone.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS, scriptedDesignFor } from "../src/inference/scripts.ts"
import { cncShapeError, cncTargetsShapeError } from "../src/cnc/shape.ts"
import { designKind } from "../src/contract/design-kind.ts"

test("the printer brief gets the printer's design: STM32F411, no spindle chain, X Y Z and E pins", () => {
	const d = scriptedDesignFor(readFileSync(resolve(import.meta.dirname, "..", "briefs", "printer.md"), "utf8"))
	assert.equal(d, PRINTER_DESIGN)
	assert.equal(d.parts!.find((p) => p.role === "mcu")!.mpn, "STM32F411CEU6")
	assert.deepEqual(d.parts!.filter((p) => ["spindle-driver", "mosfet", "current-sense"].includes(p.role ?? "")), [])
	const sig = d.pins!.map((p) => p.signal)
	for (const s of ["X_STEP", "Y_STEP", "Z_STEP", "E_STEP", "E_DIR"]) assert.ok(sig.includes(s), s)
	assert.ok(!sig.some((s) => s.startsWith("SPINDLE_") || /^Y[12]_/.test(s)))
	assert.equal(cncShapeError(PRINTER_MACHINE), null)
	assert.equal(cncTargetsShapeError(PRINT_TARGETS), null)
	assert.equal(designKind({ cnc: PRINTER_MACHINE }), "printer")
})

test("the printer's power: a 280 W brick it can buy, on a Mini-Fit header, and a bed the brick carries", async () => {
	const { cncChecks } = await import("../src/cnc/checks.ts")
	const { isInputHold } = await import("../src/cnc/input-checks.ts")
	const { defaultCheckCatalog } = await import("../src/mechanics/checks.ts")
	const { ownFootprint } = await import("../src/codegen/circuit.ts")
	const cat = defaultCheckCatalog()!
	const found = cncChecks({ ...PRINTER_DESIGN, cnc: PRINTER_MACHINE, cncTargets: PRINT_TARGETS } as never, cat).filter((v) => !isInputHold(v)).map((v) => v.message)
	// Before: "a 24 V brick of at least 12.8 A" (the first printer mock); no desktop brick that big exists.
	assert.deepEqual(found.filter((m) => /brick/.test(m)), [])
	const jack = PRINTER_DESIGN.parts!.find((p) => p.ref === "J2")!
	assert.equal(jack.mpn, "DLL-5566-6A")
	assert.ok(!PRINTER_DESIGN.parts!.some((p) => p.mpn === "DC-091-A250"))
	assert.equal(PRINTER_DESIGN.rails!.find((r) => r.name === "VMOT")!.regulatorMaxMa, 11670)
	// The header's land pattern: six plated holes, 4.2 mm pitch, rows 5.5 mm apart (JLCPCB's footprint).
	const fp = ownFootprint("dll5566-6a")!
	assert.equal(fp.match(/<platedhole /g)!.length, 6)
	assert.match(fp, /pcbX="-4.2mm" pcbY="2.75mm"/)
})

test("a brick with a Mini-Fit plug goes to a board whose header mates with it, never to a barrel jack", async () => {
	const { armPartLines } = await import("../src/tools/robot-parts.ts")
	const { ARM_SPEC } = await import("../src/inference/scripts.ts")
	const { loadMechCatalog } = await import("../src/mechanics/catalog.ts")
	const cat = loadMechCatalog(resolve(import.meta.dirname, ".."))
	const want = { ...ARM_SPEC, input: { kind: "dc-brick" as const, volts: 24, amps: 10 } }
	assert.equal(armPartLines(want, cat, { mpn: "DLL-5566-6A", mates: "mini-fit-2x3" }).at(-1)!.mpn, "MEANWELL-GST280A24-C6P 24V 11.67A 280W power supply")
	assert.match(armPartLines(want, cat, { mpn: "DC-091-A250", plugMm: [5.5, 2.5] }).at(-1)!.mpn, /^24 V 10 A DC brick, 5.5 x 2.5 mm plug/)
})

test("the printer's board gets the jack its brick needs from code: the Mini-Fit header, all six pins wired, the logic fed from it; the CNC gets the same header (BRI-145: the GST280A24-C6P for both)", async () => {
	const { completeCncBoard } = await import("../src/cnc/wiring-auto.ts")
	const { completePowerTree } = await import("../src/contract/power-auto.ts")
	const { machineInput } = await import("../src/codegen/circuit.ts")
	const { loadCatalog } = await import("../src/tools/parts-search.ts")
	const { isBrickJack } = await import("../src/cnc/board.ts")
	const { fixtureContract } = await import("./fixture.ts")
	const { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS } = await import("../src/inference/scripts.ts")
	const catalog = loadCatalog(resolve(import.meta.dirname, "..")) as never
	const b = fixtureContract()
	const board = (design: typeof PRINTER_DESIGN, cnc: typeof PRINTER_MACHINE, targets: unknown) => {
		// What the scripted mock hands in: the design without its plugs (code adds them), as the first full mock did.
		const parts = design.parts!.filter((p) => !isBrickJack(p))
		const s = { ...b, values: { ...b.values, ...design, parts, cncTargets: targets, cnc } } as never as import("../src/contract/types.ts").ContractSnapshot
		const done = completeCncBoard(parts, s, catalog).parts
		const s2 = { ...s, values: { ...s.values, parts: done } }
		return { parts: completePowerTree(done, undefined, s2).parts, s: s2 }
	}
	// Before (first full printer mock, 30 Nov 2026): J2 came back a DC-091-A250, a barrel jack rated 8 A on an 11.67 A brick.
	const p = board(PRINTER_DESIGN, PRINTER_MACHINE, PRINT_TARGETS)
	const jack = p.parts.find(isBrickJack)!
	assert.equal(jack.mpn, "DLL-5566-6A")
	assert.deepEqual(jack.nets, { VIN: "@VIN_RAW", VIN_2: "@VIN_RAW", VIN_3: "@VIN_RAW", GND: "GND", GND_2: "GND", GND_3: "GND" })
	assert.equal(machineInput({ ...p.s, values: { ...p.s.values, parts: p.parts } })?.net, "VMOT")
	assert.ok(p.parts.some((x) => x.role === "buck"), "the logic's 5 V step-down from the brick")
	const c = board(CNC_DESIGN, CNC_MACHINE, CNC_TARGETS)
	assert.equal(c.parts.find(isBrickJack)!.mpn, "DLL-5566-6A")
})

test("the printer's e-stop switch turns off inside its avalanche rating at the 11.67 A brick (an estimate), and the CNC's still does", async () => {
	const { estopChecks, estopFigures } = await import("../src/cnc/estop.ts")
	const { defaultCheckCatalog } = await import("../src/mechanics/checks.ts")
	const { CNC_DESIGN, CNC_MACHINE } = await import("../src/inference/scripts.ts")
	const cat = defaultCheckCatalog()!
	const sw = (cat.boardParts as unknown as { mpn: string }[]).find((x) => x.mpn === "AO4407A")! as never
	// Before (first full printer mock, 30 Nov 2026): 100 nF Miller capacitor, 1.04 ms, 146.1 mJ over the 101 mJ.
	const p = estopFigures({ ...PRINTER_DESIGN, cnc: PRINTER_MACHINE }, sw)!
	assert.ok(p.offMj < 101 && p.offMj > 60, `printer ${p.offMj} mJ`)
	assert.ok(p.inrushA < PRINTER_MACHINE.input.amps, `inrush ${p.inrushA} A`)
	assert.deepEqual(estopChecks({ ...PRINTER_DESIGN, cnc: PRINTER_MACHINE }, cat).map((v) => v.message), [])
	assert.ok(estopFigures({ ...CNC_DESIGN, cnc: CNC_MACHINE }, sw)!.offMj < 50)
	// The heaters' own switch (AO4409, the same gate network) on the same NC loop: the contact carries both dividers.
	const one = p.loopMa.min
	const solo = estopChecks({ ...PRINTER_DESIGN, parts: PRINTER_DESIGN.parts!.filter((x) => x.role !== "heater-supply-switch"), cnc: PRINTER_MACHINE }, { ...cat, mech: { ...cat.mech, safety: cat.mech.safety!.map((x) => ({ ...x, minLoadMa: 2 * one - 1 })) } })
	assert.match(solo[0].message, new RegExp(`carries ${one} mA`))
	assert.deepEqual(estopChecks({ ...PRINTER_DESIGN, cnc: PRINTER_MACHINE }, { ...cat, mech: { ...cat.mech, safety: cat.mech.safety!.map((x) => ({ ...x, minLoadMa: 2 * one - 1 })) } }).map((v) => v.message), [], "both dividers count")
})
