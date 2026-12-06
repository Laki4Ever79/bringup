import { HOTEND_MAX_C, BED_MAX_C } from "../printer/thermistors.ts"
import { CNC_AXES } from "./types.ts"

// The shapes the contract accepts for cncTargets and cnc (contract.ts shapeError): what an agent must write.
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const num = (v: unknown, min = -Infinity) => typeof v === "number" && Number.isFinite(v) && v >= min
const pos = (v: unknown) => num(v) && (v as number) > 0
const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(pos)
const str = (v: unknown) => typeof v === "string" && v !== ""

export const CNC_TARGETS_SHAPE =
	'cncTargets must be {travelMm: {x, y, z} > 0 (the work area or build volume), footprintMm: [width, depth] > 0 (the most the frame may take), rapidMmMin > 0, repeatMm > 0, and either a mill\'s {process: "mill" (or left out), feedMmMin > 0, cut: {material, depthMm > 0, toolMm > 0} (one pass), spindleW > 0 (at most)} or a 3D printer\'s {process: "print", nozzleMm > 0, hotendC > 0, bedC > 0, materials: [names], printMmS > 0}} (mm)'

export function cncTargetsShapeError(v: unknown): string | null {
	if (!obj(v) || !obj(v.travelMm)) return CNC_TARGETS_SHAPE
	const t = v.travelMm
	const base = pos(t.x) && pos(t.y) && pos(t.z) && pair(v.footprintMm) && pos(v.rapidMmMin) && pos(v.repeatMm)
	if (!base) return CNC_TARGETS_SHAPE
	if (v.process === "print") return pos(v.nozzleMm) && pos(v.hotendC) && pos(v.bedC) && Array.isArray(v.materials) && v.materials.length > 0 && v.materials.every(str) && pos(v.printMmS) ? null : CNC_TARGETS_SHAPE
	if (v.process !== undefined && v.process !== "mill") return `${CNC_TARGETS_SHAPE}; process must be "mill" or "print"`
	const c = v.cut
	return obj(c) && pos(v.feedMmMin) && str(c.material) && pos(c.depthMm) && pos(c.toolMm) && pos(v.spindleW) ? null : CNC_TARGETS_SHAPE
}

export const CNC_SHAPE = `cnc (a stepper machine: a CNC router, engraver or 3D printer) must be {axes: exactly ${CNC_AXES.length} in this order: ${CNC_AXES.join(", ")}, each {name, motor (catalog/mechanics.json steppers mpn), motors: 1|2 (2: a gantry driven at both ends), screw (driveTrain lead screw mpn) or belt: {pitchMm > 0, pulleyTeeth > 0} (a printer's X and Y), rail (rails mpn), travelMm > 0, homeAt: "min"|"max", driver: {currentA > 0 (RMS), microsteps (1..256, a power of 2), uartAddr (0..3, unique)}, accelMmS2? (> 0, a printer's acceleration on the axis; 1000 when left out)}, input: {kind: "dc-brick" (a desktop brick, the default: no mains wiring) | "enclosed-psu" (an enclosed 24 V supply on screw terminals, its mains wired by the builder: only when the brief says the builder wires mains, asks for the cheapest build, or its budget needs the saving), volts, amps}, frame: {footprintMm: [width, depth], heightMm}, boards: [{name, at: {xMm, yMm}, rotDeg: 0|90|180|270}], and either a mill's {process: "mill" (or left out), spindle: {part (spindles mpn), volts > 0, watts > 0}, estop (safety mpn), firmware: "fluidnc"|"grblhal"} or a 3D printer's {process: "print", hotend: {heater, watts > 0 (the most it may draw), maxC (150..300 °C), thermistor (a Marlin-known 100k NTC: B3950, EPCOS, Semitec 104GT, Hisense B4100), heatUpS? (seconds to the print temperature, only when the brief states one), flowMm3S? (melt rate, only when stated)}, bed: {heater, watts > 0, volts > 0 (24 V or less: nothing on mains), maxC (40..120 °C), sizeMm: [w, d], thermistor}, extruder: {motor, stepsPerMm > 0, driver: {currentA, microsteps, uartAddr}}, fans: {hotend, part}, safety: {thermalRunaway: {hotend: true, bed: true} (the firmware's thermal-runaway protection, required on both heaters), hotendFanOnAboveC (the hotend fan turns on above this, at most 50 °C)}, estop? (optional), firmware: "marlin"}}; partPicks? (either process): {item: catalog mpn}, another catalog part for a parts-list item (pulley, idler, end support, belt, rail, extrusion, corner bracket, hotend, heated bed, extruder drive) that meets the design, when a cost check asks (mm)`

export function cncShapeError(v: unknown): string | null {
	if (!obj(v) || !Array.isArray(v.axes) || !obj(v.input) || !obj(v.frame) || !Array.isArray(v.boards)) return CNC_SHAPE
	const print = v.process === "print"
	if (v.process !== undefined && v.process !== "mill" && !print) return `${CNC_SHAPE}; process must be "mill" or "print"`
	const names = v.axes.map((a) => (obj(a) ? a.name : undefined))
	if (names.length !== CNC_AXES.length || names.some((n, i) => n !== CNC_AXES[i])) return `${CNC_SHAPE}; its axes are ${names.join(", ")}`
	for (const a of v.axes as Record<string, unknown>[]) {
		const d = a.driver
		const micro = obj(d) && Number.isInteger(d.microsteps) && (d.microsteps as number) >= 1 && (d.microsteps as number) <= 256 && ((d.microsteps as number) & ((d.microsteps as number) - 1)) === 0
		const ok = str(a.motor) && (a.motors === 1 || a.motors === 2) && (str(a.screw) || (obj(a.belt) && pos(a.belt.pitchMm) && pos(a.belt.pulleyTeeth))) && str(a.rail) && pos(a.travelMm) && (a.homeAt === "min" || a.homeAt === "max") && obj(d) && pos(d.currentA) && micro && Number.isInteger(d.uartAddr) && (d.uartAddr as number) >= 0 && (d.uartAddr as number) <= 3
		if (!ok || (a.accelMmS2 !== undefined && !pos(a.accelMmS2))) return `${CNC_SHAPE}; axis ${a.name} is wrong`
	}
	// The extruder's driver shares the drivers' UART: its address is one of theirs.
	const ex = print && obj(v.extruder) ? v.extruder : null
	const addrs = [...(v.axes as { driver: { uartAddr: number } }[]).map((a) => a.driver.uartAddr), ...(ex && obj(ex.driver) ? [ex.driver.uartAddr as number] : [])]
	if (new Set(addrs).size !== addrs.length) return `${CNC_SHAPE}; two drivers share a UART address (${addrs.join(", ")})`
	if (print) {
		const h = v.hotend, b = v.bed, f = v.fans
		if (!(obj(h) && str(h.heater) && pos(h.watts) && pos(h.maxC) && str(h.thermistor) && (h.heatUpS === undefined || pos(h.heatUpS)) && (h.flowMm3S === undefined || pos(h.flowMm3S)))) return `${CNC_SHAPE}; its hotend is wrong`
		// lead-6's P4: the top temperatures within what the heaters, thermistors and firmware are built for.
		if ((h.maxC as number) < HOTEND_MAX_C.min || (h.maxC as number) > HOTEND_MAX_C.max) return `${CNC_SHAPE}; its hotend's maxC is ${h.maxC} °C, outside ${HOTEND_MAX_C.min}-${HOTEND_MAX_C.max} °C`
		if (!(obj(b) && str(b.heater) && pos(b.watts) && pos(b.volts) && pos(b.maxC) && pair(b.sizeMm) && str(b.thermistor))) return `${CNC_SHAPE}; its bed is wrong`
		if ((b.maxC as number) < BED_MAX_C.min || (b.maxC as number) > BED_MAX_C.max) return `${CNC_SHAPE}; its bed's maxC is ${b.maxC} °C, outside ${BED_MAX_C.min}-${BED_MAX_C.max} °C`
		if ((b.volts as number) > 48) return `${CNC_SHAPE}; its bed runs on ${b.volts} V: a printer's bed here is low voltage (24 V), nothing on mains`
		if (!(ex && str(ex.motor) && pos(ex.stepsPerMm) && obj(ex.driver) && pos(ex.driver.currentA))) return `${CNC_SHAPE}; its extruder is wrong`
		if (!(obj(f) && str(f.hotend) && str(f.part))) return `${CNC_SHAPE}; its fans are wrong`
		// Left out, the printer checks name it; written, it must be well formed.
		const s = v.safety, r = obj(s) ? s.thermalRunaway : undefined
		if (s !== undefined && !(obj(s) && obj(r) && typeof r.hotend === "boolean" && typeof r.bed === "boolean" && (s.hotendFanOnAboveC === undefined || pos(s.hotendFanOnAboveC)))) return `${CNC_SHAPE}; its safety is wrong`
	} else {
		const s = v.spindle
		if (!(obj(s) && str(s.part) && pos(s.volts) && pos(s.watts))) return `${CNC_SHAPE}; its spindle is wrong`
		if (!str(v.estop)) return `${CNC_SHAPE}; it needs an estop`
	}
	const i = v.input
	if (!((i.kind === "dc-brick" || i.kind === "enclosed-psu") && pos(i.volts) && pos(i.amps))) return `${CNC_SHAPE}; its input is wrong`
	const f = v.frame
	if (!(pair(f.footprintMm) && pos(f.heightMm))) return `${CNC_SHAPE}; its frame is wrong`
	const at = (p: unknown) => obj(p) && num(p.xMm) && num(p.yMm)
	if (!v.boards.every((x) => obj(x) && typeof x.name === "string" && at(x.at) && [0, 90, 180, 270].includes(x.rotDeg as number))) return `${CNC_SHAPE}; its boards are wrong`
	// The mechanics agent's own picks (BRI-141: over budget, out of stock): {item: catalog mpn}; the parts list takes a
	// pick only when it meets the design (src/cnc/parts-list.ts).
	if (v.partPicks !== undefined && !(obj(v.partPicks) && Object.values(v.partPicks).every((m) => str(m)))) return `${CNC_SHAPE}; partPicks must be {item: catalog mpn}, e.g. {"heated bed": "<mpn>"}`
	if (print ? v.firmware !== "marlin" : v.firmware !== "fluidnc" && v.firmware !== "grblhal") return `${CNC_SHAPE}; firmware must be ${print ? '"marlin" for a printer' : '"fluidnc" or "grblhal" for a mill'}`
	return null
}
