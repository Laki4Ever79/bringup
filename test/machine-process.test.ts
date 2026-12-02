// One stepper-machine path for a mill and a 3D printer (src/cnc/types.ts, lead-2's option b, 29 Nov 2026): the process
// decides which checks run, never the parts. A printer gets no spindle findings, a mill none about heaters; both shapes
// load, an old mill contract (no process) still does, and a mains bed is refused.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CNC_DESIGN, CNC_MACHINE, CNC_TARGETS } from "../src/inference/scripts.ts"
import { cncChecks } from "../src/cnc/checks.ts"
import { cncShapeError, cncTargetsShapeError } from "../src/cnc/shape.ts"
import { briefKind, designKind } from "../src/contract/design-kind.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
import type { ContractValues } from "../src/contract/types.ts"
import type { PrintSpec, PrintTargets } from "../src/cnc/types.ts"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const cat = defaultCheckCatalog()!
const belt = { pitchMm: 2, pulleyTeeth: 20 }
const { spindle: _s, estop: _e, firmware: _f, ...base } = CNC_MACHINE as typeof CNC_MACHINE & { spindle: unknown; estop: unknown }
export const PRINTER: PrintSpec = {
	...base,
	process: "print",
	axes: CNC_MACHINE.axes.map((a) => (a.name === "z" ? { ...a, motors: 1 } : { ...a, motors: 1, screw: undefined, belt })),
	hotend: { heater: "24V 40W cartridge", watts: 40, maxC: 260, thermistor: "100k NTC 3950" },
	bed: { heater: "24V 150W 180x180 bed", watts: 150, volts: 24, maxC: 90, sizeMm: [180, 180], thermistor: "100k NTC 3950" },
	extruder: { motor: "17HS15-1504S1", stepsPerMm: 415, driver: { currentA: 0.8, microsteps: 16, uartAddr: 3 } },
	fans: { hotend: "4010 24V", part: "5015 24V" },
	safety: { thermalRunaway: { hotend: true, bed: true }, hotendFanOnAboveC: 50 },
	firmware: "marlin",
}
export const PRINT_TARGETS: PrintTargets = { process: "print", travelMm: { x: 180, y: 180, z: 180 }, footprintMm: [400, 400], rapidMmMin: 9000, repeatMm: 0.05, nozzleMm: 0.4, hotendC: 260, bedC: 90, materials: ["PLA", "PETG"], printMmS: 60 }

test("a printer gets no spindle findings, and a mill none about heaters", () => {
	const print = cncChecks({ ...CNC_DESIGN, cnc: PRINTER, cncTargets: PRINT_TARGETS } as ContractValues, cat).map((v) => v.message)
	assert.deepEqual(print.filter((m) => /spindle/i.test(m)), [])
	const mill = cncChecks({ ...CNC_DESIGN, cnc: CNC_MACHINE, cncTargets: CNC_TARGETS } as ContractValues, cat).map((v) => v.message)
	assert.deepEqual(mill.filter((m) => /heater|hotend|\bbed\b/i.test(m)), [])
})

test("both shapes load, an old mill without process still does, and a mains bed is refused", () => {
	assert.equal(cncShapeError(PRINTER), null)
	assert.equal(cncTargetsShapeError(PRINT_TARGETS), null)
	assert.equal(cncShapeError(CNC_MACHINE), null)
	assert.equal(cncTargetsShapeError(CNC_TARGETS), null)
	assert.match(cncShapeError({ ...PRINTER, bed: { ...PRINTER.bed, volts: 230 } })!, /nothing on mains/)
	assert.match(cncShapeError({ ...PRINTER, firmware: "grblhal" })!, /"marlin" for a printer/)
	assert.match(cncShapeError({ ...PRINTER, extruder: { ...PRINTER.extruder, driver: { ...PRINTER.extruder.driver, uartAddr: 0 } } })!, /share a UART address/)
})

test("the kind: a printer by its process, and by the brief's words before any contract", () => {
	assert.equal(designKind({ cnc: PRINTER }), "printer")
	assert.equal(designKind({ cncTargets: PRINT_TARGETS }), "printer")
	assert.equal(designKind({ cnc: CNC_MACHINE }), "cnc")
	const brief = (b: string) => briefKind(readFileSync(resolve(import.meta.dirname, "..", "briefs", `${b}.md`), "utf8"))
	assert.deepEqual(["printer", "cnc", "cnc-fluidnc"].map(brief), ["printer", "cnc", "cnc"])
})
