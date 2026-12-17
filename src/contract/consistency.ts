import { join } from "node:path"
import { switchingCapsFar, switchingInductorsFar } from "./switching-caps.ts"
import { DETAILS } from "../timeline/failure-line.js"
// A long decoupling path in a newcomer's words (lead-2, 10 Dec 2026): which capacitor, which pin, how far against how far
// it should be, why it matters and what to do. The label is the check's ".U2 > .VDD to .C9 > .pin1".
export function decouplingPlain(label: string, mm: number, bound: number, ground = false): string {
	const m = /^\.([\w-]+) > \.([\w+-]+) to \.([\w-]+) > \.[\w+-]+$/.exec(label)
	const cap = m ? `Capacitor ${m[3]}` : "A decoupling capacitor", pin = m ? `${m[1]}'s ${m[2]} pin` : "its pin"
	if (ground) return `${cap}'s ground end is ${mm.toFixed(1)} mm of track from ${pin}, with no ground pour joining them; it should be within ${bound} mm. The longer return path filters the supply less well: check it in KiCad before ordering.`
	return `${cap} is ${mm.toFixed(1)} mm of copper from ${pin}; it should be within ${bound} mm. The longer path filters that pin's supply less well: check it in KiCad before ordering.`
}
import { readFileSync } from "node:fs"
import type { ArmDriveArtifact, DriveArtifact } from "../tools/drive.ts"
import type { CncSimArtifact } from "../tools/cnc-sim.ts"
import type { MachineFwArtifact } from "../tools/machine-fw.ts"
import { armBuildChecks, type ArmArtifact } from "../tools/arm.ts"
import { rosBuiltChecks } from "../ros/checks.ts"
import { boardMountChecks, chassisPrintChecks, interferenceChecks, packOnStandoffs, type ChassisArtifact, type Interference } from "../tools/chassis.ts"
import { hardwareChecks, unsourcedPartChecks } from "../tools/robot-parts.ts"
import { costChecks, type CostViolationKind } from "../tools/cost.ts"
import { defaultCheckCatalog, mechanicsChecks, type MechViolation } from "../mechanics/checks.ts"
import { byMpn } from "../mechanics/catalog.ts"
import { drivenWheels, packOhm } from "../mechanics/model.ts"
import { motionBriefChecks } from "../mechanics/brief.ts"
import { mustHaveChecks } from "./must-haves.ts"
import { connectorCurrentChecks } from "./connector-current.ts"
import { dutyCycleCheckLines, estimatePower } from "./power.ts"
import { linkChecks, type LinkViolation } from "./links.ts"
import { powerTree, VIN_OR_NET, connectorAlongMm, connectorBoxes, connectorExtents, downloadStrap, generatedNets, netName, planeAllocation, supplyWidths, supplyOnlyWidths, supplyNets, netCurrents, heaterStack, HEATER_STACK, stackBridged, MIC_PORT, moduleBlocked, partPads, recoveryBootPin, recoveryPads, sharesBootPin, supportParts, usbWake } from "../codegen/circuit.ts"
import { mcuCurrents, regulatorRating } from "./power.ts"
import { armPowerChecks } from "./power-auto.ts"
import { DEFAULT_PERIOD_S, HISTORY_CAPACITY_BYTES, HISTORY_RECORD_BYTES, sensorDriver } from "../codegen/firmware.ts"
import { enclosureMode, type AgentRole, type Connector, type ContractSnapshot, type ContractValues, type FieldName } from "./types.ts"
import { modelChecks, type ModelViolation } from "./model.ts"
import { fixtureChecks, testChecks, type TestViolation } from "./testkit.ts"
import { builtFeatureChecks, caseChecks, MIN_WALL_MM, SLOT_MARGIN_MM, type BuiltFeature, type CaseViolation } from "./case.ts"
import type { CaseFeature, Part } from "./types.ts"
import { blockedPins, spaceChecks, switchingRoom, type SpaceViolation } from "./space.ts"
import { connectivityChecks, radioPeakMa, type ConnectivityViolation } from "./connectivity.ts"
import type { TestPoint } from "../codegen/circuit.ts"
import { mcuPinName } from "../mcu/pins.ts"
import { libraryFindings, type LibraryContext } from "./library-check.ts"
import { openViolations } from "./violations.js"
import { briefQuoteChecks, type BriefQuoteViolation } from "./brief-quote.ts"
import { unverifiedPartChecks } from "./part-unverified.ts"

export interface BoardArtifact {
	revision: number
	dir: string
	pcbPath: string
	stepPath: string | null
	renderPath: string | null
	widthMm: number
	heightMm: number
	// net name -> "REF.pinName" entries
	nets: Record<string, string[]>
	// KiCad design-rule check against the fab's rules (null when KiCad could not run).
	drc?: import("../tools/drc.ts").DrcSummary | null
	// The wide nets routed thinner than they need over more than the neck-downs into pins (track-widths.ts).
	narrowNets?: import("../tools/track-widths.ts").NetCopper[]
	// The bounded pin-to-capacitor traces whose copper runs past their bound, measured on the board (copper-path.ts).
	longCapPaths?: import("../tools/copper-path.ts").CapPath[]
	// 4 on a board whose wide rails ride a power layer (circuit.ts boardLayers), and why: the estimate or a measured
	// shortfall at 2 layers.
	layers?: 2 | 4
	layersReason?: { by: "estimate" | "measured"; detail: string }
	// The JLC/PCBWay fab package (gerbers.zip, bom.csv, cpl.csv, README.txt), or why it could not be exported.
	// Best-effort: a failed export never fails the board build.
	fabDir?: string
	fabError?: string
	// Drilled mounting holes, from the board's bottom-left corner (read from tscircuit's circuit.json).
	holes?: { xMm: number; yMm: number; diameterMm: number }[]
	// What was placed, by reference designator (circuit.json): the MPN (null when the board has none) and the pins.
	parts?: Record<string, { mpn: string | null; pins: string[] }>
	// Where each part's centre was placed, from the board's bottom-left corner (circuit.json).
	placements?: Record<string, { xMm: number; yMm: number }>
	// The debug footprint (codegen/circuit.ts debugPort) was in the contract but the board only built without it.
	debugPortDropped?: string
	// How many layouts the build tried before this one (each a full tscircuit build): the cost of the size.
	layoutsTried?: number
	// Who routed it: tscircuit (unset) or Freerouting, when no tscircuit layout routed (src/tools/freerouting.ts).
	routedBy?: "freerouting"
	// Where the build's time went, stage by stage, each layout tried, and why it went to Freerouting (stage-times.ts).
	timing?: import("../tools/stage-times.ts").BoardTiming
}

export interface PrintCheck {
	ok: boolean
	issues: string[]
}

export interface EnclosureArtifact {
	revision: number
	stlPath: string
	stepPath: string
	cutouts: { ref: string; edge: Connector["edge"]; offsetMm: number; widthMm: number; heightMm: number; zMm?: number }[]
	// Measured from the built case, from the board's bottom-left corner; holeMm is the screw pilot hole.
	standoffs?: { xMm: number; yMm: number; holeMm: number }[]
	lidStlPath?: string
	lidStepPath?: string
	printCheck?: PrintCheck
	// Slot vents in the lid, one per sensor, measured from the built lid: centre from the board's bottom-left corner and
	// the grille's size. Absent on cases built before vents existed.
	vents?: { ref: string; xMm: number; yMm: number; widthMm: number; heightMm: number }[]
	// Openings through the floor under bottom-port microphones, measured from the built case.
	ports?: { ref: string; xMm: number; yMm: number; diameterMm: number }[]
	// The case field's features as built, each measured on the solid (contract/case.ts BuiltFeature).
	features?: BuiltFeature[]
	// The case field's features the build was given: the built ones are compared only while these are current.
	featuresAsked?: CaseFeature[]
}

export interface FirmwareArtifact {
	revision: number
	ok: boolean
	pins: Record<string, number>
	// The sensor driver compiled in (SENSOR_* in pins.h), null for none; absent on artifacts that don't record it.
	sensor?: string | null
	log: string
	// The motor and sensor drivers run on the host against simulated chips after a good build (tools/driver-tests.ts):
	// ok null when they couldn't run (no host compiler); absent on artifacts from before they existed.
	driverTests?: { ok: boolean | null; drivers: string[]; passed: number; failed: { name: string; message: string }[]; skipped?: string }
}

// The production-test kit (contract field test): the plan, the bed-of-nails fixture and the factory-test firmware,
// built together from one revision.
export interface TestkitArtifact {
	revision: number
	dir: string
	// The probes the fixture has, where the board generator put each test pad.
	probes: TestPoint[]
	planPath: string
	fixtureStlPath: string | null
	fixtureStepPath: string | null
	// The factory-test firmware (env esp32c3_test): compiled against this revision's pins.h.
	firmware: { ok: boolean; log: string; pins: Record<string, number> }
	// What py/fixture.py found wrong with the fixture it built (a blocked probe hole), or why it wasn't built.
	fixtureIssues: string[]
}

export interface Artifacts {
	board?: BoardArtifact
	enclosure?: EnclosureArtifact
	firmware?: FirmwareArtifact
	testkit?: TestkitArtifact
	chassis?: ChassisArtifact
	drive?: DriveArtifact
	arm?: ArmArtifact & { revision?: number; stub?: true }
	armsim?: ArmDriveArtifact & { stub?: true }
	cncsim?: CncSimArtifact
	machinefw?: MachineFwArtifact
}

// The pins whose part isn't in the parts list yet: the architect writes the pins first (as told), and the parts agent
// may not have added the part they land on (the real rover, run 4, 15 Nov 2026: I2C_SDA on JT1.IO1 before JT1 existed).
export function pinPartsMissing(s: ContractSnapshot): { signal: string; ref: string; pin: string }[] {
	const refs = new Set((s.values.parts ?? []).map((p) => p.ref))
	return (s.values.pins ?? []).filter((p) => !refs.has(p.partRef)).map((p) => ({ signal: p.signal, ref: p.partRef, pin: p.partPin }))
}
// Pins written before the parts list has an MCU to put them on.
export function pinsWithoutMcu(s: ContractSnapshot): boolean {
	return (s.values.pins ?? []).length > 0 && !(s.values.parts ?? []).some((p) => p.role === "mcu")
}
// A build that stopped because the contract isn't complete yet: no design problem beyond the violation that names it,
// so it wakes no owner (src/agents/roles.ts); the build runs again when the contract changes.
export const WAITING_ON_CONTRACT = /^waiting on the contract:/

export type ViolationKind =
	| CostViolationKind
	| "part-unverified"
	| "drc-errors"
	| "track-width-narrow"
	| "decoupling-copper-long"
	| "plane-rail-off"
	| "outline-mismatch"
	| "net-missing"
	| "plug-without-edge"
	| "supply-unwired"
	| "pin-unwired"
	| "pin-part-missing"
	| "pin-mismatch"
	| "cutout-missing"
	| "cutout-misaligned"
	| "standoff-mismatch"
	| "part-mismatch"
	| "rail-overload"
	| "regulator-overclaimed"
	| "machine-fw"
	| "firmware-build-failed"
	| "board-mount-mismatch"
	| "part-interference"
	| "print-check"
	| "ros-package"
	| "hardware-misfit"
	| "firmware-driver-test-failed"
	| "sensor-mismatch"
	| "history-overflow"
	| "vent-missing"
	| "port-missing"
	| "sensor-unwired"
	| "battery-short"
	| "part-unconnected"
	| "connector-without-part"
	| "boot-pin-taken"
	| "usb-wake-pin-taken"
	| "button-unreachable"
	| "button-actuation"
	| "brief-must-have"
	| "field-missing"
	| "connector-clash"
	| "connector-current"
	| "module-blocked"
	| "switching-cap-far"
	| "switching-inductor-far"
	| "download-pin-low"
	| "led-pin"
	| "rail-underrated"
	| "part-net-unknown"
	| "net-short"
	| "rail-missing"
	| "rail-battery-source"
	| "rail-headroom"
	| "rail-stall-sag"
	| "rail-unwired"
	| "rail-current-copper"
	| "pack-voltage"
	| "charger-pack"
	| "part-pinned-blocked"
	| "connector-off-edge"
	| "arm-supply"
	// The one try to break a loop (agents/loops.ts), addressed to the owners whose fixes undo each other.
	| "loop"
	| LibraryViolationKind
	| ModelViolation["kind"]
	| TestViolation["kind"]
	| CaseViolation["kind"]
	| SpaceViolation["kind"]
	| ConnectivityViolation["kind"]
	| LinkViolation["kind"]
	| MechViolation["kind"]
	| BriefQuoteViolation["kind"]

export interface Violation {
	kind: ViolationKind
	message: string
	fields: FieldName[]
	affects: AgentRole[]
	// The datasheet numbers the check used and where each was read (mechanics checks today).
	sources?: { mpn: string; field: string; url: string; where: string }[]
	// A built artifact that disagrees with the contract: the rebuild of this kind is what fixes it, so while that artifact
	// is behind the contract the violation wakes no agent. Once it's built for this revision and still disagrees, the
	// consistency participant hands it to an owner (src/agents/recipients.ts routeWaiting).
	waitsOn?: "board" | "firmware" | "chassis" | "enclosure" | "arm" | "armsim" | "cncsim" | "machinefw"
	// "warn": reported, never holds the design (it settles with it) and wakes nobody (a team library's off-library part
	// under the default rules: contract/library-check.ts). Absent: it blocks, as every other violation does.
	severity?: "warn"
	// The swap a team library's finding offers (library-banned, library-off-library under "block"), as data: an agent's
	// script takes it from here, never from the message text, which quotes the library's own words.
	swapTo?: { ref: string; mpn: string; lcsc: string | null }
}

// A team part library's findings (contract/library-check.ts).
export type LibraryViolationKind = "library-problem" | "library-off-library" | "library-banned" | "library-passive" | "library-supplier" | "library-no-allowed-part"

// The violations that hold a design: all but the warnings (the shared rule: contract/violations.js).
export const blocking = <V extends { severity?: "warn" }>(v: V[]): V[] => openViolations(v)

const OUTLINE_TOLERANCE_MM = 0.1
const CUTOUT_TOLERANCE_MM = 0.5
// A sensor counts as vented when its centre lies under the grille or within this distance of its edge.
const VENT_TOLERANCE_MM = 1
// A floor opening counts as under the sound hole when the hole is within its radius plus this.
const PORT_TOLERANCE_MM = 0.5
// An M2 screw through a 2.2 mm hole forgives about 0.3 mm of misplacement.
const STANDOFF_TOLERANCE_MM = 0.3
// A post within this distance of an unmatched hole is reported as that hole's post, moved.
const MOUNTING_PAIR_MM = 5

// Plain-code check of every artifact against the contract. Each rule runs only when its inputs exist,
// so a half-built design reports what is wrong so far rather than what is missing.
// brief: the product brief, for the battery capacity it states; without it, requirements.batteryMah.
// The built board's fab BOM, when the board is this revision's (a stale board's would compare old parts). A failed
// build leaves the last good board in place, built from older parts, so it counts as stale here (runtime.ts
// currentFabBom is the same test on the run state, for pricing).
export function currentFabBom(a: Artifacts, opts: { boardStale?: boolean; boardFailed?: boolean }): string | undefined {
	return a.board?.fabDir && !opts.boardStale && !opts.boardFailed ? join(a.board.fabDir, "bom.csv") : undefined
}

// quick: the board page's per-move check, which leaves out the smallest-board search (spaceChecks).
// whatIf (and quick): a hypothetical design (a swap tried, an edit checked, an experiment's arm): its cost isn't judged
// stale, since code prices the cost from the design once the change is applied (BRI-141; every design has a cost).
// opts.boardStale: the board artifact was built from older inputs than the contract's (the consistency participant knows
// from the build inputs). Its net findings are then judged against what the current contract generates.
// opts.library: the run's team part library (BringupState.library), whose findings join the rest (library-check.ts).
export function checkConsistency(c: ContractSnapshot, a: Artifacts, brief = "", opts: { quick?: boolean; whatIf?: boolean; boardStale?: boolean; boardFailed?: boolean; chassisStale?: boolean; armStale?: boolean; armsimStale?: boolean; cncsimStale?: boolean; machinefwStale?: boolean; library?: LibraryContext | null } = {}): Violation[] {
	const v: Violation[] = []
	v.push(...libraryFindings(c.values.parts ?? [], opts.library))
	// A part reason that quotes the brief (a warning: the reason should say what the part does; brief-quote.ts).
	v.push(...briefQuoteChecks(c, brief))
	v.push(...unverifiedPartChecks(c.values.parts ?? []))
	if (c.values.mechanics || c.values.arm || c.values.cnc) v.push(...unsourcedPartChecks(c))
	// A failed firmware-in-the-loop drive (docs/mechanics.md): the mechanics must change. "not run" (no QEMU, a stubbed
	// run) wakes nobody: the report says "not proven in simulation". Not the firmware reviewer: the rover's firmware is
	// generated from the contract, so its only lever was the pin map (real rover run 8, 15 Nov: it rewired pins on a
	// guess that the sensor was off the bus, and the next drive crawled at 0.09 m/s).
	if (a.drive?.result === "fail")
		v.push({ kind: "mech-drive", message: `the simulated drive failed: ${a.drive.reason}`, fields: ["mechanics"], affects: ["mechanics"] })
	v.push(...unconnectedParts(c), ...connectorsWithoutParts(c), ...plugsWithoutEdge(c), ...bootPinTaken(c), ...downloadPinLow(c), ...usbWakePinTaken(c), ...unreachableButtons(c), ...buttonActuationChecks(c), ...connectorClashes(c), ...connectorsOffEdge(c), ...pinnedBlocked(c), ...moduleEdgeBlocked(c), ...ledOnCathode(c), ...underratedRails(c), ...supplyWiring(c, { boardFailed: opts.boardFailed }), ...packVoltage(c), ...modelChecks(c), ...testChecks(c), ...fixtureChecks(c, a.board, a.testkit), ...caseChecks(c), ...builtFeatureChecks(c, a.enclosure), ...spaceChecks(c, opts), ...(opts.quick ? [] : switchingCapsWithRoom(c)), ...(opts.quick ? [] : switchingInductorsFar(c)), ...connectivityChecks(c), ...linkChecks(c), ...mechanicsChecks(c), ...connectorCurrentChecks(c), ...armPowerChecks(c), ...motionBriefChecks(c, brief), ...mustHaveChecks(c, brief))
	// A built chassis (not a stub) whose standoffs miss a board's mounting holes.
	// The chassis built for an older contract disagrees until it's rebuilt: addressed to nobody meanwhile, as net-missing
	// on a stale board (rover mock, 26 Nov 2026: it woke the mechanics agent at the revision before the rebuild).
	if (a.chassis && !a.chassis.stub) v.push(...boardMountChecks(c, a.chassis.mounts as { standoffHoles?: { xMm: number; yMm: number }[] } | null).map((x) => (opts.chassisStale || opts.boardStale ? { ...x, affects: [] } : x)))
	// The built chassis and the bought parts it carries share no volume (py/chassis.py interference: exact booleans).
	// The ROS package built with it: one URDF tree, physical inertials, the design's mass, wheels, limits and rate.
	if (a.chassis && !a.chassis.stub) for (const r of rosBuiltChecks(a.chassis.dir)) v.push({ kind: "ros-package", message: `the robot's ROS package (${r.kind}): ${r.message}`, fields: ["mechanics"], affects: ["mechanics"] })
	if (a.chassis && !a.chassis.stub) v.push(...chassisPrintChecks(a.chassis))
	// The built arm's sweep (its printed parts and servos through the poses armTargets asks for) and its print check. An
	// arm built for an older arm field waits for its rebuild, addressed to nobody, as the chassis's mounts do.
	if (a.arm && !a.arm.stub) v.push(...armBuildChecks(a.arm).map((x) => (opts.armStale ? { ...x, affects: [] as Violation["affects"], waitsOn: "arm" as const } : x)))
	// The simulated pick-and-place missed: the arm (its links, servos, joint limits) is the mechanics engineer's lever, as
	// the rover's failed drive is. A run of an older arm waits for the rerun.
	if (a.armsim?.result === "fail")
		v.push({ kind: "arm-sim", message: `the simulated pick-and-place failed: ${a.armsim.reason}${a.armsim.landed !== undefined ? ` (${a.armsim.landed} of ${a.armsim.attempts} landed${a.armsim.worstMm !== undefined ? `, worst ${a.armsim.worstMm} mm from the cup's centre` : ""})` : ""}`, fields: ["arm"], ...(opts.armsimStale ? { affects: [], waitsOn: "armsim" as const } : { affects: ["mechanics"] }) })
	// The simulated CNC failed a check (wrong steps, an alarm missing): its axes, drivers and settings (cnc) are the
	// mechanics engineer's lever. A run of an older design waits for the rerun.
	// The machine's own firmware doesn't build: its map or config comes from the pins and the machine (architect, mechanics).
	if (a.machinefw?.result === "failed")
		v.push({ kind: "machine-fw", message: `the machine's firmware (${a.machinefw.firmware === "fluidnc" ? "FluidNC" : a.machinefw.firmware === "marlin" ? "Marlin" : "grblHAL"}) doesn't build from this design: ${a.machinefw.reason}`, fields: ["pins", "cnc"], ...(opts.machinefwStale ? { affects: [], waitsOn: "machinefw" as const } : { affects: ["architect", "mechanics"] }) })
	if (a.cncsim?.result === "fail")
		v.push({ kind: "cnc-sim", message: `the simulated machine (grblHAL in Renode) failed: ${a.cncsim.reason}`, fields: ["cnc"], ...(opts.cncsimStale ? { affects: [], waitsOn: "cncsim" as const } : { affects: ["mechanics"] }) })
	// The case's own print check (py/enclosure.py print.json: thin walls, long bridges, overhangs, an open mesh, the lid's
	// fit), which before 22 Nov 2026 only the report showed: the design settled with a case that wouldn't print.
	if (a.enclosure?.printCheck && !a.enclosure.printCheck.ok)
		v.push({ kind: "print-check", message: `the case can't be printed as designed: ${a.enclosure.printCheck.issues.join("; ")}`, fields: ["case"], affects: ["enclosure"] })
	if (a.chassis && !a.chassis.stub) v.push(...interferenceChecks(a.chassis.mounts as { interference?: Interference } | null))
	// The pack clear of the boards' standoffs (the 2D fit check doesn't know the boards' holes).
	if (c.values.mechanics) v.push(...packOnStandoffs(c))
	// Every fastener in the robot's parts list fits the hole it goes through (tools/robot-parts.ts).
	if (c.values.mechanics) v.push(...hardwareChecks(c))
	// What the bought parts cost: current for the design, sums right, buyable, in budget (BRI-141).
	v.push(...costChecks(c, { fabBom: currentFabBom(a, opts) }).filter((x) => !((opts.quick || opts.whatIf) && x.kind === "cost-stale")))
	// Battery life, live: when even the contract's own stated averages (the optimistic figure) fall short of its
	// battery-life target, the design can't meet it; the architect hears it during design, not at the final review.
	const power = estimatePower(c, brief)
	if (power.days !== null && power.targetDays !== null && power.days < power.targetDays) {
		const check = dutyCycleCheckLines(power, c).find((l) => l.startsWith("- Average"))
		v.push({
			kind: "battery-short",
			message: `the stated rail averages give ${Math.round(power.days)} days of battery life, short of the ${power.targetDays}-day target${power.wifi ? `, with Wi-Fi uploads adding ${Number(power.wifi.averageMa.toPrecision(3))} mA (${power.wifi.how})` : ""}${check ? `; the duty-cycle check gives ${check.replace(/^- Average /, "an average of ")}` : ""}`,
			// Wi-Fi uploads are the connectivity engineer's lever (a longer upload period), as much as the architect's.
			fields: power.wifi ? ["requirements", "rails", "parts", "connectivity"] : ["requirements", "rails", "parts"],
			affects: power.wifi ? ["architect", "connectivity"] : ["architect"],
		})
	}
	const { outline, pins, parts, connectors, rails } = c.values

	// KiCad's DRC found errors, or nets left unrouted, on the board built at this size: the architect decides (the
	// engineer, 6 Nov 2026). A built board of another size is a rebuild under way, not this board's fault.
	const drc = a.board?.drc
	if (a.board && outline && drc && (drc.errors > 0 || drc.unconnected > 0) && Math.abs(a.board.widthMm - outline.widthMm) <= OUTLINE_TOLERANCE_MM && Math.abs(a.board.heightMm - outline.heightMm) <= OUTLINE_TOLERANCE_MM) {
		v.push({
			kind: "drc-errors",
			message: `the ${outline.widthMm}×${outline.heightMm} mm board (rev ${a.board.revision}) fails ${drc.rules}: ${drc.errors} error(s), ${drc.unconnected} unconnected${drc.firstError ? `; first: ${drc.firstError}` : ""}. Give the router room (a bigger board, with outline.sizeReason "routing" naming this build) or change what crowds it (connectors, pins)`,
			fields: ["outline", "connectors", "pins"],
			affects: ["architect"],
		})
	}
	// A load's own nets (the stepper coils, the spindle's) got widths with BRI-186 and the router doesn't hold them yet
	// through a driver's fan-out: named, a warning, until it does (lead-2, 12 Dec 2026). The supply nets still hold.
	const supply = a.board?.narrowNets?.length ? supplyNets(c) : new Set<string>()
	for (const n of a.board?.narrowNets ?? [])
		if (!supply.has(n.net))
			v.push({
				kind: "track-width-narrow",
				severity: "warn",
				message: `Track ${n.net} should be ${n.needMm} mm wide for its current, but only ${Math.round(n.atWidthMm)} of its ${Math.round(n.totalMm)} mm is that wide on the rev ${a.board!.revision} board: check these track widths in KiCad before ordering. Details: IPC-2221, 1 oz copper, 10 °C rise, an estimate; the router doesn't hold a load net's width through a driver's pins yet`,
				fields: [],
				affects: [],
			})
		else v.push({
			kind: "track-width-narrow",
			message: `${n.net} needs ${n.needMm} mm of 1 oz copper for its peak (IPC-2221, 10 °C rise, an estimate), but only ${Math.round(n.atWidthMm)} of its ${Math.round(n.totalMm)} mm of track on the rev ${a.board!.revision} board is that wide (narrower than the neck-downs into pins allow): give the router room for it (outline.sizeReason "routing"), or lower the rail's peak`,
			fields: ["outline", "rails"],
			affects: ["architect"],
		})
	// A supply pin's decoupling capacitor farther from it in copper than its bound, measured on the routed board
	// (copper-path.ts), whatever tscircuit charged the copper to (BRI-179, 8 Dec 2026). A GND end's length counts tracks
	// only, so it warns only when the pour network doesn't join its two pads either (judgeGroundEnds: "apart", a lone
	// sliver joined only inside a part, or no pour at all; lead-2, 10 Dec 2026). A GND end the pour joins, or one on a
	// board whose pour wasn't read, is a note in report.md's Artifacts (groundEndNotes), not a warning.
	// Report-only for now (a warning that wakes no agent; lead-2, 9 Dec 2026): the board agent has no fix for it yet, so
	// as a violation it only rebuilt the same board until the run ended unsettled (the FR rover's U6.VDD to C8, 7.56 mm;
	// the CNC's four TMC2209 VCP caps 4.67 mm from their pins). It blocks again once the placement keeps bounded caps
	// within reach and the stub retry draws the rest. The fab README's checklist carries each pair as a WARNING.
	for (const c of (a.board?.longCapPaths ?? []).filter((c) => !c.ground || c.pour === "apart"))
		v.push({
			kind: "decoupling-copper-long",
			message: `${decouplingPlain(c.label, c.mm!, c.bound, c.ground)} ${DETAILS}${c.ground
				? `${selectorWords(c.label)}: ${c.mm!.toFixed(2)} mm of track on the rev ${a.board!.revision} board, over its ${c.bound} mm bound, and no piece of ground pour joins the two pads (only a part's internal ground or nothing): the capacitor's return runs only through that loop.`
				: `${selectorWords(c.label)}: ${c.mm!.toFixed(2)} mm of copper on the rev ${a.board!.revision} board, over its ${c.bound} mm bound: the capacitor decouples the pin only through that loop.`}`,
			fields: ["outline"],
			affects: [],
			severity: "warn",
		})
	if (a.board && outline) {
		if (Math.abs(a.board.widthMm - outline.widthMm) > OUTLINE_TOLERANCE_MM || Math.abs(a.board.heightMm - outline.heightMm) > OUTLINE_TOLERANCE_MM) {
			v.push({
				kind: "outline-mismatch",
				message: `board is ${a.board.widthMm}×${a.board.heightMm} mm, contract says ${outline.widthMm}×${outline.heightMm} mm`,
				fields: ["outline"],
				affects: ["board"],
				waitsOn: "board",
			})
		}
	}

	// Pins join MCU pins to parts: with no MCU in the parts yet (real rover run 10, revisions 14-15: the architect wrote
	// the pins, the parts agent hadn't added the MCU), the board can't be drawn. The parts owner adds it.
	if (pinsWithoutMcu(c))
		v.push({ kind: "pin-part-missing", message: `the pins (${(pins ?? []).length}) join MCU pins to parts, but the parts list has no MCU (role mcu): add it to the parts`, fields: ["parts", "pins"], affects: ["parts"] })
	for (const m of pinPartsMissing(c))
		v.push({ kind: "pin-part-missing", message: `${m.signal} goes to ${m.ref}.${m.pin}, but there is no part ${m.ref}: add it to the parts (or point the pin at the part that is there)`, fields: ["parts", "pins"], affects: ["parts"] })
	const mcuRef = parts?.find((p) => p.role === "mcu")?.ref
	// A pin assignment joins an MCU pin to the part pin it drives; one on the MCU's own pin goes nowhere, and its net,
	// with one end, fails every board build (the real architect's rover, run 1, 15 Nov 2026: DIST_TRIG on U1.GPIO2).
	if (pins && mcuRef)
		for (const pin of pins.filter((p) => p.partRef === mcuRef))
			v.push({
				kind: "pin-unwired",
				message: `${pin.signal} is on ${mcuRef}.${pin.partPin} and goes nowhere: a pin assignment joins the MCU pin to the part pin it drives (partRef that part, partPin its pin). Add the part or a connector for it, or drop ${pin.signal}`,
				fields: ["pins"],
				affects: ["architect"],
			})
	if (a.board && pins && mcuRef) {
		for (const pin of pins) {
			const net = a.board.nets[pin.signal] ?? []
			const mcuEnd = `${mcuRef}.${mcuPinName(parts, pin.gpio)}`
			// On a USB-C connector the pin lands on numbered pads (J1.DN on pin9 and pin11): any of them counts.
			const pads = partPads(parts?.find((p) => p.ref === pin.partRef), pin.partPin).map((pad) => `${pin.partRef}.${pad}`)
			const missing = [...(net.includes(mcuEnd) ? [] : [mcuEnd]), ...(pads.some((end) => net.includes(end)) ? [] : [`${pin.partRef}.${pin.partPin}`])]
			if (missing.length > 0) {
				v.push({
					kind: "net-missing",
					message: `net ${pin.signal} does not connect ${missing.join(", ")}${opts.boardStale ? ` on the board built for revision ${a.board.revision} (being rebuilt)` : ""}`,
					fields: ["pins"],
					// A board built from older pins: the rebuild wires them; nobody is woken.
					affects: opts.boardStale ? [] : ["board"],
					waitsOn: "board",
				})
			}
		}
	}

	// Every supply pin of every part is on a net in the board that was built, read from the board itself rather than from the
	// generator, which could be wrong the same way (run cc-eurobot-16, 16 Nov 2026: 13 boards were built with no V3V3 net, so
	// U1.3V3 was on nothing, and the net check, comparing with the same generator, saw nothing missing).
	if (a.board?.parts) {
		const onNet = new Set(Object.values(a.board.nets).filter((ends) => ends.length >= 2).flat())
		// A link connector's VCC when its link carries no power (supply "none"): the generator leaves it on nothing on purpose,
		// so two boards' supplies never meet (the scripted logger and beacon over UART, 17 Nov 2026: every system run ended
		// unsettled on JL1.VCC).
		const unpoweredByDesign = new Set((c.values.links ?? []).filter((l) => l.supply === "none").map((l) => `${l.connector}.VCC`))
		const unpowered = Object.entries(a.board.parts).flatMap(([ref, part]) => part.pins.filter((pin) => SUPPLY_PIN.test(pin) && !onNet.has(`${ref}.${pin}`) && !unpoweredByDesign.has(`${ref}.${pin}`)).map((pin) => `${ref}.${pin}`))
		// A board built from older inputs: a pin the current contract wires (or a part it no longer has) is the rebuild's to
		// fix, not an agent's (real run 19b, 17 Nov 2026: the rev-10 board's JM2.VCC and JE1.VBAT, wired from rev 12 on, were
		// reported for 25 revisions while the next board built, and the architect rewrote the parts to "name" them).
		if (opts.boardStale) {
			let wired: Set<string> | null = null
			try {
				wired = new Set([...generatedNets(c).values()].filter((ends) => ends.length >= 2).flat())
			} catch {
				// a contract the generator can't wire yet: judged on the built board as before
			}
			const refs = new Set((parts ?? []).map((p) => p.ref))
			if (wired) for (let i = unpowered.length - 1; i >= 0; i--) if (wired.has(unpowered[i]) || !refs.has(unpowered[i].split(".")[0])) unpowered.splice(i, 1)
		}
		if (unpowered.length)
			v.push({
				kind: "supply-unwired",
				message: `the built board leaves ${unpowered.join(", ")} on no net: ${unpowered.length === 1 ? "that supply pin has" : "those supply pins have"} no power. The rails field names the rails the board generator wires (a 3V3 rail for the MCU and its sensors, VBAT for the cell): add the missing rail`,
				fields: ["rails"],
				affects: ["architect"],
			})
	}

	// The firmware is generated from the contract (pins.h), so a pin or sensor-driver mismatch only means it hasn't been
	// rebuilt yet: the builder fixes it, and no agent is woken (an agent would "fix" the contract to match a stale build).
	if (a.firmware && pins) {
		for (const pin of pins) {
			const built = a.firmware.pins[pin.signal]
			if (built !== pin.gpio) {
				v.push({
					kind: "pin-mismatch",
					message: `firmware drives ${pin.signal} on ${built == null ? "?" : mcuPinName(parts, built)}, contract says ${mcuPinName(parts, pin.gpio)}`,
					fields: ["pins"],
					affects: [],
					waitsOn: "firmware",
				})
			}
		}
	}

	const sensor = (c.values.parts ?? []).find((p) => p.role === "sensor")
	if (a.firmware && a.firmware.sensor !== undefined && sensor) {
		const wanted = sensorDriver(sensor.mpn)
		if (a.firmware.sensor !== wanted) {
			v.push({
				kind: "sensor-mismatch",
				message: `firmware reads the sensor with the ${a.firmware.sensor ?? "no"} driver, contract's ${sensor.ref} is ${sensor.mpn} (${wanted ?? "no driver"})`,
				fields: ["parts"],
				affects: [],
				waitsOn: "firmware",
			})
		}
	}

	// The history depth the architect claims has to fit the firmware's flash partition at the reading period.
	const historyDays = c.values.requirements?.historyDays
	if (a.firmware && historyDays !== undefined) {
		const periodS = c.values.requirements?.dutyCycle?.periodS ?? DEFAULT_PERIOD_S
		const bytes = Math.ceil((historyDays * 86400) / periodS) * HISTORY_RECORD_BYTES
		if (bytes > HISTORY_CAPACITY_BYTES) {
			const mb = (n: number) => `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)} MB`
			v.push({
				kind: "history-overflow",
				message: `requirements.historyDays: ${historyDays} days at ${periodS} s is ${mb(bytes)} of readings; the firmware's LittleFS partition holds ${mb(HISTORY_CAPACITY_BYTES)}`,
				fields: ["requirements"],
				affects: ["architect"],
			})
		}
	}

	if (a.firmware && !a.firmware.ok) {
		v.push({ kind: "firmware-build-failed", message: "firmware does not compile", fields: ["pins", "parts"], affects: ["firmware"] })
	}
	if (a.firmware?.ok && a.firmware.driverTests?.ok === false) {
		const f = a.firmware.driverTests.failed
		v.push({ kind: "firmware-driver-test-failed", message: `firmware drivers fail on the host: ${f.map((x) => (x.message ? `${x.name} (${x.message})` : x.name)).join("; ")}`, fields: ["parts", "pins"], affects: ["firmware"] })
	}

	if (a.enclosure && connectors) {
		for (const conn of connectors) {
			const cut = a.enclosure.cutouts.find((x) => x.ref === conn.ref)
			if (!cut) {
				v.push({ kind: "cutout-missing", message: `enclosure has no cutout for ${conn.ref}`, fields: ["connectors"], affects: ["enclosure"] })
			} else if (
				cut.edge !== conn.edge ||
				Math.abs(cut.offsetMm - conn.offsetMm) > CUTOUT_TOLERANCE_MM ||
				cut.widthMm < conn.widthMm ||
				cut.heightMm < conn.heightMm
			) {
				v.push({
					kind: "cutout-misaligned",
					message: `cutout for ${conn.ref} is ${cut.edge}@${cut.offsetMm} mm ${cut.widthMm}×${cut.heightMm}, connector is ${conn.edge}@${conn.offsetMm} mm ${conn.widthMm}×${conn.heightMm}`,
					fields: ["connectors"],
					affects: ["enclosure"],
				})
			}
		}
	}

	// A temperature/humidity sensor sealed in the case measures the box, not the room: each needs a vent over it. Where
	// the board placed the sensor is the truth when the board is built; without it, a vent named for the sensor counts.
	const vents = a.enclosure?.vents
	if (vents) {
		for (const sensor of (parts ?? []).filter((p) => p.role === "sensor")) {
			const vent = vents.find((x) => x.ref === sensor.ref)
			const at = a.board?.placements?.[sensor.ref]
			const covers = vent && (!at || (Math.abs(at.xMm - vent.xMm) <= vent.widthMm / 2 + VENT_TOLERANCE_MM && Math.abs(at.yMm - vent.yMm) <= vent.heightMm / 2 + VENT_TOLERANCE_MM))
			if (covers) continue
			const where = at ? ` at (${+at.xMm.toFixed(1)}, ${+at.yMm.toFixed(1)}) mm` : ""
			const nearest = vent ? `; its vent is at (${+vent.xMm.toFixed(1)}, ${+vent.yMm.toFixed(1)}) mm` : ""
			v.push({ kind: "vent-missing", message: `case has no vent over the sensor ${sensor.ref}${where}${nearest}`, fields: ["parts"], affects: ["enclosure"] })
		}
	}

	// A bottom-port microphone hears through the PCB: the case needs an opening under its sound hole, where the built
	// board put it.
	const ports = a.enclosure?.ports
	if (ports) {
		for (const mic of (parts ?? []).filter((p) => p.role === "microphone")) {
			const port = ports.find((x) => x.ref === mic.ref)
			const at = a.board?.placements?.[mic.ref]
			const hole = at && { x: at.xMm + MIC_PORT.x, y: at.yMm + MIC_PORT.y }
			const under = port && (!hole || Math.hypot(hole.x - port.xMm, hole.y - port.yMm) <= port.diameterMm / 2 + PORT_TOLERANCE_MM)
			if (under) continue
			const where = hole ? ` at (${+hole.x.toFixed(1)}, ${+hole.y.toFixed(1)}) mm` : ""
			v.push({ kind: "port-missing", message: `case has no opening under the microphone ${mic.ref}'s sound hole${where}${port ? `; its opening is at (${+port.xMm.toFixed(1)}, ${+port.yMm.toFixed(1)}) mm` : ""}`, fields: ["parts"], affects: ["enclosure"] })
		}
	}

	// The board sits on the case's standoffs: every hole needs a post under it, and every post a hole over it.
	const holes = a.board?.holes
	const posts = a.enclosure?.standoffs
	if (holes && posts && posts.length + holes.length > 0) {
		const near = (p: { xMm: number; yMm: number }, q: { xMm: number; yMm: number }) => Math.hypot(p.xMm - q.xMm, p.yMm - q.yMm) <= STANDOFF_TOLERANCE_MM
		const at = (p: { xMm: number; yMm: number }) => `(${+p.xMm.toFixed(2)}, ${+p.yMm.toFixed(2)}) mm`
		const lonePosts = posts.filter((p) => !holes.some((h) => near(p, h)))
		const mismatch = (message: string) => v.push({ kind: "standoff-mismatch", message, fields: ["outline", "connectors"], affects: ["enclosure"] })
		for (const h of holes.filter((h) => !posts.some((p) => near(p, h)))) {
			// A post that moved is one finding, not a lone hole plus a lone post.
			const dist = (p: { xMm: number; yMm: number }) => Math.hypot(p.xMm - h.xMm, p.yMm - h.yMm)
			const nearest = lonePosts.filter((p) => dist(p) <= MOUNTING_PAIR_MM).sort((p, q) => dist(p) - dist(q))[0]
			if (nearest) {
				lonePosts.splice(lonePosts.indexOf(nearest), 1)
				mismatch(`standoff at ${at(nearest)} is ${dist(nearest).toFixed(2)} mm off the board hole at ${at(h)}`)
			} else mismatch(`board hole at ${at(h)} has no standoff under it`)
		}
		for (const p of lonePosts) mismatch(`standoff at ${at(p)} has no board hole over it`)
	}

	// The board must carry the contract's parts list: every part placed, and the same part (by MPN) where it says.
	const placed = a.board?.parts
	if (placed && parts) {
		for (const p of parts) {
			const got = placed[p.ref]
			const message = !got
				? `board has no ${p.ref} (${p.mpn})`
				: got.mpn !== null && got.mpn.toLowerCase() !== p.mpn.toLowerCase()
					? `board places ${got.mpn} as ${p.ref}, contract says ${p.mpn}`
					: null
			if (message) v.push({ kind: "part-mismatch", message, fields: ["parts"], affects: ["board"], waitsOn: "board" })
		}
	}

	for (const rail of rails ?? []) {
		// The rating a rail claims is the architect's number; the regulator part has its own. A claim above the part's
		// rating made every load check below it meaningless (an XC6206 rated 200 mA could be written as 600).
		const ldo = parts?.find((p) => p.role === "ldo")
		const rating = ldo && Math.abs(rail.voltageV - 3.3) < 0.05 ? regulatorRating(ldo) : null
		if (rating && rail.regulatorMaxMa > rating.maxMa) {
			v.push({
				kind: "regulator-overclaimed",
				message: `${rail.name} claims a ${rail.regulatorMaxMa} mA regulator, but ${ldo!.ref} ${ldo!.mpn} is rated ${rating.maxMa} mA (${rating.source})`,
				fields: ["rails", "parts"],
				affects: ["architect"],
			})
		}
		if (rail.loadMa > rail.regulatorMaxMa) {
			v.push({
				kind: "rail-overload",
				message: `${rail.name} draws ${rail.loadMa} mA, regulator is rated ${rail.regulatorMaxMa} mA`,
				fields: ["rails", "parts"],
				affects: ["architect", "parts"],
			})
		}
	}

	// A sensor is only useful on its bus: each of its SDA/SCL pins needs a GPIO in the pins field. (A real run's review
	// removed the I2C pins, and the sensor part came back without them.)
	// Only once the pin map exists: before the architect has assigned any pins, nothing is "unwired" yet, and waking
	// the architect then would only interrupt its first design.
	for (const sensor of pins === undefined ? [] : (parts ?? []).filter((p) => p.role === "sensor")) {
		const unwired = ["SDA", "SCL"].filter((bus) => sensor.pins.includes(bus) && !(pins ?? []).some((p) => p.partRef === sensor.ref && p.partPin === bus))
		if (unwired.length > 0) v.push({ kind: "sensor-unwired", message: `sensor ${sensor.ref} (${sensor.mpn}) has no GPIO on ${unwired.join(", ")}`, fields: ["pins"], affects: ["architect"] })
	}


	// The board shrinks once, when what it carries is settled: while an open finding still asks for parts or connectors,
	// "too big" (space-slack on the outline) waits. Real run 20b compacted to 38×44 at rev 17, then JT1 (rev 18) and the
	// servo outputs (rev 25) arrived, and the outline chased them 6 more times. "Too small" (space-room) is never held.
	if (v.some((x) => x.kind !== "space-slack" && x.fields.some((f) => f === "parts" || f === "connectors")))
		return v.filter((x) => !(x.kind === "space-slack" && x.fields.includes("outline")))
	return v
}

// A connector that is nothing: no part of its ref, no contract pin on it, and no net the board generator wires to it.
// The board still places a footprint for it and the case cuts its opening, for nothing (real run 7 Nov: the button
// connector SW1 stayed after the button was dropped, and the case kept a hole for it). A connector the generator wires
// (USB-C J1 with no part entry) is not one of these.
export function connectorsWithoutParts(c: ContractSnapshot): Violation[] {
	const parts = c.values.parts ?? []
	if (parts.length === 0 || !c.values.pins?.length) return []
	const used = usedRefs(c)
	return (c.values.connectors ?? [])
		.filter((k) => !used.has(k.ref) && !parts.some((p) => p.ref === k.ref))
		.map((k) => ({
			kind: "connector-without-part" as const,
			message: `connector ${k.ref} (${k.kind ?? "connector"}, ${k.edge} edge) has no part, no pin and no generated wiring, but the board still places it and the case cuts an opening for it: add the part and its pin, or remove the connector`,
			fields: ["connectors", "parts"] as FieldName[],
			affects: ["architect", "parts"] as AgentRole[],
		}))
}

// The reverse, for the plug whose cable goes in sideways: a USB-C the connectors field places on no edge is put anywhere
// inside the board, where no cable reaches it (run cc-eurobot-17, 16 Nov 2026: no connectors field at all). A JST plug
// inside the board is fine, its cable comes from above (run 8's battery plug, reviewed and passed).
const PLUG_ROLES = new Set(["usb-c"])
export function plugsWithoutEdge(c: ContractSnapshot): Violation[] {
	const placed = new Set((c.values.connectors ?? []).map((k) => k.ref))
	const loose = (c.values.parts ?? []).filter((p) => PLUG_ROLES.has(p.role) && !placed.has(p.ref)).map((p) => p.ref)
	if (!loose.length) return []
	return [{
		kind: "plug-without-edge" as const,
		message: `${loose.join(", ")} ${loose.length === 1 ? "is a USB-C plug" : "are USB-C plugs"}, whose cable goes in from the side, but the connectors field places ${loose.length === 1 ? "it" : "them"} on no board edge, so the board would put ${loose.length === 1 ? "it" : "them"} inside where no cable reaches: add ${loose.length === 1 ? "it" : "each"} to connectors ({ref, kind, edge, offsetMm})`,
		fields: ["connectors"] as FieldName[],
		affects: ["architect"] as AgentRole[],
	}]
}

// A deep-sleeping design needs its MCU's boot pin free (an I2C line may share it): the board generator puts the recovery
// BOOT pad there, and a signal on it would also decide how the chip boots (real run 3, 7 Nov: no way to reflash a
// sleeping board). And the pads need room on the bottom.
export function bootPinTaken(c: ContractSnapshot): Violation[] {
	const boot = recoveryBootPin(c)
	const taken = boot ? (c.values.pins ?? []).filter((p) => p.gpio === boot.gpio && !sharesBootPin(p.signal)) : []
	if (!boot) return []
	const { unplaced } = taken.length === 0 && c.values.outline ? recoveryPads(c) : { unplaced: [] }
	if (unplaced.length > 0)
		return [
			{
				kind: "boot-pin-taken",
				message: `the recovery pads (${unplaced.join(", ")}) find no free spot on the bottom of the ${c.values.outline!.widthMm}×${c.values.outline!.heightMm} mm board, so a deep-sleeping board could not be reflashed: make the board larger or move parts`,
				fields: ["outline", "parts"],
				affects: ["architect"],
			},
		]
	if (taken.length === 0) return []
	return [
		{
			kind: "boot-pin-taken",
			message: `${boot.mcu.ref} ${boot.pin} is the boot strapping pin, held low at reset it starts the ROM downloader; the board generator puts the recovery BOOT pad there, since a deep-sleeping board has its USB off. It is assigned to ${taken.map((p) => `${p.signal} (${p.partRef}.${p.partPin})`).join(", ")}: move that to another GPIO (an I2C line, pulled up, may stay)`,
			fields: ["pins"],
			affects: ["architect"],
		},
	]
}

// Download boot needs the MCU's download strap (the ESP32-C3's GPIO8) high at reset; the generator pulls it up
// (circuit.ts downloadStrap). A signal that holds it low defeats the recovery pads: an LED (and the pull-up would light it
// through the LED all the time), or a line the generator pulls down.
// Only a deep-sleeping design is held for it (its recovery pads are its only way back): on another one the debug cable's
// BOOT pin (debugBootPin) is a convenience, and the generator pulls the strap up where nothing holds it low.
export function downloadPinLow(c: ContractSnapshot): Violation[] {
	if (!recoveryBootPin(c)) return []
	const strap = downloadStrap(c)
	const on = strap && (c.values.pins ?? []).find((p) => p.gpio === strap.gpio)
	if (!strap || !on) return []
	const part = (c.values.parts ?? []).find((p) => p.ref === on.partRef)
	const led = part && (part.role === "led" || part.role === "charge-led")
	const pulledDown = supportParts(c).some((sp) => sp.b && "net" in sp.b && sp.b.net === "GND" && "net" in sp.a && sp.a.net === on.signal)
	if (!led && !pulledDown) return []
	return [{
		kind: "download-pin-low",
		message: `${strap.mcu.ref} ${strap.pin} must read high at reset for the recovery pads to start the ROM downloader (ESP32-C3 TRM v1.4, Table 7.2-1), so the board generator pulls it up; it is assigned to ${on.signal} (${on.partRef}.${on.partPin}), ${led ? "an LED, which holds it low at reset (and the pull-up would light the LED through deep sleep)" : "a line the generator pulls down"}: move ${on.signal} to another GPIO. A button to GND, a UART line or an I2C line may stay`,
		fields: ["pins"],
		affects: ["architect"],
	}]
}

// USB wake needs a free deep-sleep wake pin for the VBUS sense (codegen/circuit.ts usbWake); without one, a sleeping
// board can't be reflashed with the cable alone.
export function usbWakePinTaken(c: ContractSnapshot): Violation[] {
	const wake = usbWake(c)
	if (!wake || wake.gpio !== null) return []
	return [
		{
			kind: "usb-wake-pin-taken",
			message: `USB wake needs one free deep-sleep wake pin for the VBUS sense (${wake.free.map((g) => `GPIO${g}`).join(", ")} on ${wake.mcu.ref}; GPIO2 is a strapping pin), and the pins use all of them: move a signal that doesn't wake the chip to another GPIO. Only the engineer may turn USB wake off (requirements.usbWake false); then reflashing a sleeping board needs the case open and the recovery pads`,
			fields: ["pins"],
			affects: ["architect"],
		},
	]
}

// The connector checks and the packer live in ./connectors.ts (space.ts uses the packer too, and importing this module
// from there made a cycle).
import { connectorClashes, connectorsOffEdge, connectorsOntoEdges } from "./connectors.ts"
import { withSourceNote } from "../tools/cite.ts"
import { selectorWords } from "../timeline/selector-words.js"
export { connectorClashes, connectorsOffEdge, connectorsOntoEdges }

// A part the engineer placed on the board page (Part.at) that doesn't fit there: the layout leaves it off rather than
// move it, so this tells the parts owner what is in the way. Placed by the engineer, so the fix is theirs to confirm:
// another spot, or the part in the way moved.
export function pinnedBlocked(c: ContractSnapshot): Violation[] {
	return blockedPins(c).map((b) => {
		const at = c.values.parts?.find((p) => p.ref === b.ref)?.at
		return {
			kind: "part-pinned-blocked" as const,
			message: `${b.ref} was placed at (${at?.xMm}, ${at?.yMm}) mm on the board page, but it doesn't fit there: ${b.why}. The layout leaves it off rather than move it: give it another spot (parts[].at) or drop the spot to let the layout choose`,
			fields: ["parts"] as FieldName[],
			affects: ["parts"] as AgentRole[],
		}
	})
}

// The module has no spot at its edge (moduleBlocked): told before any build, with what is in the way, so the architect
// moves a connector instead of growing the board.
export function moduleEdgeBlocked(c: ContractSnapshot): Violation[] {
	const m = moduleBlocked(c)
	if (!m || !c.values.outline) return []
	const conns = c.values.connectors ?? []
	const { widthMm: W, heightMm: H } = c.values.outline
	// For each connector in the way, the nearest offset on its edge that leaves the module a spot, found by trying them:
	// "move it along" alone left the beacon's SW1 at top@35–40 mm, still in the way, until the board grew (system run 5).
	const fix = (k: Connector): string => {
		const len = k.edge === "left" || k.edge === "right" ? H : W
		const fits: number[] = []
		for (let off = k.widthMm / 2 + 1; off <= len - k.widthMm / 2 - 1; off += 0.5) {
			const moved = conns.map((x) => (x.ref === k.ref ? { ...x, offsetMm: off } : x))
			if (!moduleBlocked({ ...c, values: { ...c.values, connectors: moved } })) fits.push(off)
		}
		if (fits.length === 0) return `${k.ref} (${k.edge}@${k.offsetMm} mm): no spot on the ${k.edge} edge clears it, so move it to another edge`
		const best = fits.reduce((a, b) => (Math.abs(b - k.offsetMm) < Math.abs(a - k.offsetMm) ? b : a))
		return `${k.ref} (${k.edge}@${k.offsetMm} mm): ${k.edge}@${best} mm is the nearest spot that clears it`
	}
	const inWay = m.blockers.map((r) => conns.find((x) => x.ref === r)!).filter(Boolean)
	const what = inWay.length > 0 ? `in the way: ${inWay.map(fix).join("; ")}. Move ${inWay.length > 1 ? "them" : "it"}` : "the mounting holes at its corners leave no room. Lengthen that edge"
	return [{
		kind: "module-blocked",
		message: `${m.ref} (the radio module) only goes at the ${m.edge} edge, opposite ${m.usbRef ? `USB-C ${m.usbRef}` : "the USB-C edge"}, its antenna past the edge: it needs ${m.needMm} mm of that ${m.edgeMm} mm edge clear, ${m.depthMm} mm deep; ${what} before making the board bigger`,
		fields: ["connectors", "outline"],
		affects: ["architect"],
	}]
}

// The switching capacitors out of reach, each with the nearest outline that keeps them by their pins (switchingRoom): what
// to set, with sizeReason "switching-caps" (the 78x55 gallery arm: 83x55 or 78x60, still 2 layers).
function switchingCapsWithRoom(c: ContractSnapshot): Violation[] {
	const far = switchingCapsFar(c)
	const o = c.values.outline
	if (!far.length || !o) return far
	const room = switchingRoom(c, o.widthMm, o.heightMm)
	const say = room ? ` At ${room.widthMm}×${room.heightMm} mm the layout keeps them beside their pins: set the outline to that, with sizeReason "switching-caps".` : ""
	return far.map((v) => ({ ...v, message: v.message + say }))
}

// A status LED's GPIO goes on its anode: the generator puts its resistor from the cathode to GND, so a GPIO on the
// cathode leaves the anode unconnected and the LED never lights (real system run 1, 9 Nov: STATUS_LED on D1.K).
export function ledOnCathode(c: ContractSnapshot): Violation[] {
	const parts = c.values.parts ?? []
	return (c.values.pins ?? [])
		.filter((p) => p.partPin === "K" && parts.some((x) => x.ref === p.partRef && x.role === "led"))
		.map((p) => ({ kind: "led-pin" as const, message: `${p.signal} drives ${p.partRef}'s cathode (K), but the board generator puts the LED's resistor from K to GND, so its anode is unconnected and it never lights: assign ${p.signal} to ${p.partRef}.A`, fields: ["pins"] as FieldName[], affects: ["architect"] as AgentRole[] }))
}

// A button someone has to press needs a way to reach it. In our case, that is an opening: the button listed in connectors
// on the edge it is pressed from, so the case cuts one (real run 5, 9 Nov: a wake button sealed inside a closed case,
// and the review passed it). A bare board needs nothing; in the engineer's own housing it is on the interface drawing.
export function unreachableButtons(c: ContractSnapshot): Violation[] {
	if (enclosureMode(c.values) !== "case") return []
	const listed = new Set((c.values.connectors ?? []).map((k) => k.ref))
	return (c.values.parts ?? [])
		.filter((p) => p.role === "button" && !listed.has(p.ref))
		.map((p) => ({
			kind: "button-unreachable" as const,
			message: `${p.ref} (${p.mpn}) is a button inside a closed case, with no opening to press it through: list it in connectors (kind "button", on the edge it is pressed from) so the case cuts one, or remove it if the brief doesn't need it`,
			fields: ["connectors", "parts"] as FieldName[],
			affects: ["architect"] as AgentRole[],
		}))
}

// A button pressed from the top (catalog actuation "top", the TS-1187A) can't be pressed through an edge opening, and one
// pressed from the side (the TS-1086S) only works at an edge, its key at the wall's flexure key (py/enclosure.py): a
// mismatch the reviewer can't pass (lead-2, 1 Dec 2026: the logger and beacon put a top-pressed switch behind a side
// opening). Only in a closed case; a part the catalog doesn't know is not judged.
let buttonActuation: Map<string, string> | null = null
export function buttonActuationChecks(c: ContractSnapshot): Violation[] {
	if (enclosureMode(c.values) !== "case") return []
	buttonActuation ??= new Map((JSON.parse(readFileSync(new URL("../../catalog/parts.json", import.meta.url), "utf8")) as { role?: string; mpn: string; actuation?: string }[]).filter((e) => e.role === "button" && e.actuation).map((e) => [e.mpn, e.actuation!]))
	const onEdge = new Set((c.values.connectors ?? []).filter((k) => k.kind === "button").map((k) => k.ref))
	const out: Violation[] = []
	for (const p of c.values.parts ?? []) {
		if (p.role !== "button") continue
		const how = buttonActuation.get(p.mpn)
		if (how === "top" && onEdge.has(p.ref))
			out.push({ kind: "button-actuation", message: `${p.ref} (${p.mpn}) is pressed from the top, but its opening is in the case's ${(c.values.connectors ?? []).find((k) => k.ref === p.ref)!.edge} wall, which can't reach it: use a side-pressed switch (TS-1086S-B3) for a button on an edge`, fields: ["parts"], affects: ["parts"] })
		if (how === "side" && !onEdge.has(p.ref))
			out.push({ kind: "button-actuation", message: `${p.ref} (${p.mpn}) is pressed from the side, so it needs an edge: list it in connectors (kind "button", on the edge it is pressed from), or use a top-pressed switch (TS-1187A-B-A-B) under the lid`, fields: ["connectors", "parts"], affects: ["architect"] })
	}
	return out
}

// Every ref something connects: a contract pin, a net the board generator wires, or a support part's end.
export function usedRefs(c: ContractSnapshot): Set<string> {
	const used = new Set<string>((c.values.pins ?? []).map((p) => p.partRef))
	for (const ends of generatedNets(c).values()) for (const end of ends) used.add(end.split(".")[0])
	for (const sp of supportParts(c)) {
		if (!sp.added) used.add(sp.ref)
		for (const end of [sp.a, sp.b]) if ("ref" in end) used.add((end as { ref: string }).ref)
	}
	return used
}

// A part in the list that nothing connects: no contract pin uses it and the board generator wires no net or support
// part to it. It would sit on the board doing nothing, e.g. a second LED meant to show charging state but given role
// "led" instead of "charge-led" (real beacon run K: the reviewer found CHRG unconnected at the final review).
export function unconnectedParts(c: ContractSnapshot): Violation[] {
	const parts = c.values.parts ?? []
	// Only once both lists exist: parts are usually written before the pins that use them.
	if (parts.length === 0 || !c.values.pins?.length) return []
	const used = usedRefs(c)
	const wanted = [...new Set(supportParts(c).map((sp) => `${sp.spec.value} ${sp.spec.lcsc}`))].join(", ")
	return parts
		.filter((p) => !used.has(p.ref))
		.map((p) => ({
			kind: "part-unconnected" as const,
			message: `${p.ref} ${p.mpn} (role ${p.role}) is connected to nothing: no contract pin uses it and the board generator wires nothing to it${p.role === "resistor" || p.role === "capacitor" ? ` (it adds its own passives and reuses a contract part only with the same LCSC number: ${wanted}); remove it or use one of those` : p.role === "led" ? "; a charging-state LED needs role charge-led" : ""}`,
			fields: ["parts", "pins"] as FieldName[],
			affects: ["architect"] as AgentRole[],
		}))
}

// The supply pins a board's generator can't wire, and rails it wires to nothing (the rpi-5 HAT, 15 Nov 2026: its 5V rail
// was declared, but the header's pins are numbered 1-40, so no pin was joined to it and the HAT fed the Pi nothing).
// - part-net-unknown: a Part.nets entry naming a pin the part lacks, or a rail the contract doesn't have.
// - rail-unwired: a rail nothing is on, one with only loads on it (nothing feeds it, BRI-181), or one with only its
//   source (nothing draws from it).
// - rail-current-copper: a second rail too wide for a track while the one top-layer pour is taken (two layers).
// boardFailed: the board's latest build failed (artifactFailures.board), so no layout exists to judge its plane widths.
// Parts that only draw from a rail: they never feed one. Anything else on a rail may (a regulator, battery, charger,
// power connector or header, bought module, switch, diode, a generated inductor), so the check refuses only a rail
// whose every part is one of these (BRI-181). A generated part (not in the contract) is a load when it is a resistor or
// capacitor (R…, C…: pull-ups, dividers, decoupling); a link connector the board feeds (supply "out") is a load too.
const LOAD_ROLES = new Set(["mcu", "sensor", "imu", "led", "charge-led", "button", "pwm-driver", "stepper-driver", "motor-driver", "servo", "usb-uart", "current-sense", "enable-gate", "limit-switch", "thermistor", "fan", "auto-reset", "spindle-driver", "heater-gate-driver", "resistor", "capacitor", "mic", "display"])
function feedsRail(ref: string, parts: Part[], sinks: Set<string>): boolean {
	const p = parts.find((x) => x.ref === ref)
	if (!p) return !/^(R|C|TP|TPR)\d/.test(ref)
	return !LOAD_ROLES.has(p.role.toLowerCase()) && !sinks.has(ref)
}

export function supplyWiring(c: ContractSnapshot, o: { boardFailed?: boolean } = {}): Violation[] {
	const { parts = [], rails = [] } = c.values
	// Parts on a supply pin (3V3, VDD, VCC) or a regulator with no 3V3 rail in the contract: the generator wires no supply
	// net at all, and the board's net check (built against the same generator) can't see it. Real run 16 (Eurobot, 16 Nov
	// 2026): rails arrived at revision 23; the board built at 22 had no V3V3 or MCU_EN net, and was taken as current.
	const supplied = parts.filter((p) => p.role !== "connector" && p.pins.some((x) => ["3V3", "VDD", "VCC"].includes(x)))
	if (parts.length && (supplied.length || parts.some((p) => p.role === "ldo")) && !rails.some((r) => r.name === "3V3"))
		return [{ kind: "rail-missing", message: `the contract has no 3V3 rail${rails.length ? ` (its rails: ${rails.map((r) => r.name).join(", ")})` : ""}, but ${supplied.slice(0, 4).map((p) => p.ref).join(", ")}${supplied.length > 4 ? ` and ${supplied.length - 4} more` : ""} ${supplied.length === 1 ? "runs" : "run"} from it: the board generator wires no supply net without it. Add rails: [{name: "3V3", voltageV: 3.3, regulatorMaxMa, loadMa}] (and VBAT for a battery)`, fields: ["rails", "parts"], affects: ["architect"] }]
	if (!parts.length || !rails.length) return []
	const v: Violation[] = [...powerTreeChecks(c), ...stallSagChecks(c)]
	const railNames = new Set(rails.map((r) => r.name))
	// An "@<name>" net must be one something else on the board is on too (a chip's catalog entry names it): else a typo.
	const generated = parts.some((p) => Object.values(p.nets ?? {}).some((n) => n.startsWith("@"))) ? generatedNets(c) : null
	const shared = (net: string, end: string) => (generated?.get(net) ?? []).some((e) => e !== end)
	for (const p of parts)
		for (const [pin, rail] of Object.entries(p.nets ?? {})) {
			const bad = !p.pins.includes(pin) ? `${p.ref} (${p.mpn}) has no pin "${pin}" (its pins: ${p.pins.join(", ")})` : rail.startsWith("@") ? (shared(rail.slice(1), `${p.ref}.${pin}`) ? null : `no other part is on the net "${rail.slice(1)}" (a chip's catalog entry names the nets it shares)`) : rail !== "GND" && !railNames.has(rail) ? `rail "${rail}" isn't in the contract's rails (${[...railNames].join(", ")})` : null
			if (bad) v.push({ kind: "part-net-unknown", message: `${p.ref}'s nets put pin ${pin} on ${rail}, but ${bad}: the board generator leaves that pin open`, fields: ["parts", "rails"], affects: ["architect"] })
		}
	const nets = generatedNets(c)
	// A pad on two nets joins them: two supplies shorted (USB 5 V onto a cell), or a rail onto a signal. Whatever put it
	// there, the board must never be built with it.
	const on = new Map<string, string[]>()
	for (const [net, ends] of nets) for (const e of new Set(ends)) on.set(e, [...(on.get(e) ?? []), net])
	for (const [end, ns] of on)
		if (ns.length > 1)
			v.push({ kind: "net-short", message: `${end} is on ${ns.join(" and ")}: that pad joins them, shorting ${ns.join(" to ")}. A pin takes one net: if two sources must feed it, add a power path (two Schottky diodes or a load switch, ORing them) and put the pin on its output; else drop it from one net${Object.entries(c.values.parts?.find((p) => p.ref === end.split(".")[0])?.nets ?? {}).some(([pin]) => pin === end.split(".")[1]) ? ` (the board generator wires ${end} itself: drop it from ${end.split(".")[0]}'s nets)` : ""}`, fields: ["parts", "rails"], affects: ["architect"] })
	const all = generatedNets(c, { all: true })
	const sinks = new Set((c.values.links ?? []).filter((l) => l.supply === "out").map((l) => l.connector))
	for (const r of rails) {
		const refs = [...new Set((all.get(netName(r.name)) ?? []).map((e) => e.split(".")[0]))]
		const head = `rail ${r.name} (${r.voltageV} V, ${r.loadMa} mA)`
		const loads = refs.filter((ref) => !feedsRail(ref, parts, sinks))
		if (!refs.length)
			v.push({ kind: "rail-unwired", message: `${head} reaches no part: nothing on the board is wired to it. A part whose supply pin isn't labelled ${r.name === "3V3" ? "3V3/VDD/VCC" : "by the rail"} (a numbered header pin, a power input) names it in its nets, e.g. { "2": "${r.name}" }`, fields: ["parts", "rails"], affects: ["architect"] })
		else if (loads.length === refs.length) {
			const named = loads.slice(0, 5).map((ref) => `${ref} (${parts.find((p) => p.ref === ref)?.role ?? (ref.startsWith("R") ? "resistor" : "capacitor")})`).join(", ")
			v.push({ kind: "rail-unwired", message: `${head} has no source: only loads are on it (${named}${loads.length > 5 ? ` and ${loads.length - 5} more` : ""}) and nothing feeds it. Add what supplies it: a regulator (role ldo${r.name === "3V3" ? ", e.g. RT9080-33GJ5" : ""}, or buck), the battery, or the connector or bought module it comes in on, naming the rail in its nets, e.g. { "VOUT": "${r.name}" }`, fields: ["parts", "rails"], affects: ["architect"] })
		} else if (refs.length < 2)
			v.push({ kind: "rail-unwired", message: `${head} is fed by ${refs[0]}, but nothing on the board draws from it: a part whose supply pin isn't labelled ${r.name === "3V3" ? "3V3/VDD/VCC" : "by the rail"} names it in its nets, e.g. { "2": "${r.name}" }; or drop the rail`, fields: ["parts", "rails"], affects: ["architect"] })
	}
	// A 4-layer board's rail on its power plane (In2): each region's narrowest passage between its pads must take the rail's
	// IPC-2221 width (lead-2, 26 Nov 2026: a rail whose pads sit far apart can get a thin region).
	// Not while the board doesn't build: the regions are those of a layout that failed (real CNC run 3, 27 Nov 2026: every
	// build failed placement, yet the plane check judged that layout, and the architect grew the board to 140×100 for
	// copper on a board that never existed).
	// A rail whose region is in more than one piece is split by another rail's region: that is where its parts sit, not
	// the board's size (real CNC run 3: VMOT in three islands across VMOT_SW, and the architect grew the board twice for
	// nothing). Said so once, instead of the neck; a narrower neck on a single region stays a room question.
	// The allocation that keeps each rail whole, a rail taken off the plane where none does (planeAllocation): said so,
	// report only; that rail is routed and judged as a track (board.ts).
	const plane = o.boardFailed ? { regions: [], offPlane: [] } : planeAllocation(c)
	const regions = plane.regions
	for (const x of plane.offPlane) v.push({ kind: "plane-rail-off", severity: "warn", fields: ["parts"], affects: [], message: `The ${x.net} supply runs as a wide track instead of on the board's power layer, so it takes routing room; the board still carries its full current. ${DETAILS}${x.net} is off the power layer (In2): ${x.why}` })
	// A stacked heater net in pieces that its B.Cu corridor joins, with its vias in each, is one conductor (stackBridged).
	const bridged = stackBridged(c, regions)
	const split = new Set(regions.filter((r, i) => regions.findIndex((x) => x.net === r.net) !== i).map((r) => r.net).filter((n) => !bridged.has(n)))
	for (const net of split) {
		const by = regions.filter((r) => r.net !== net).map((r) => r.net).filter((n, i, a) => a.indexOf(n) === i)
		v.push({ kind: "track-width-narrow", message: `${net} is split by ${by.join(" and ")} on the power layer (In2): its region falls into ${regions.filter((r) => r.net === net).length} separate pieces, so a larger board won't help. Move the parts on ${net} together (a switch between two rails beside the connector that feeds it)`, fields: ["parts"], affects: ["architect"] })
	}
	const stack = new Map(heaterStack(c).map((h) => [h.net, h]))
	for (const r of regions) {
		const h = stack.get(r.net)
		const need = h ? h.widthMm : supplyWidths(c).get(r.net)
		if (h && r.neckMm < h.widthMm && !split.has(r.net))
			v.push({ kind: "track-width-narrow", message: `${r.net} carries ${h.amps} A of heater current on its B.Cu pour and its region of In2 together, which need ${h.widthMm} mm (IPC-2221, ${HEATER_STACK.riseC} °C rise, ${HEATER_STACK.outerOz} oz outer and ${HEATER_STACK.innerOz} oz inner copper, an estimate), but the region narrows to ${r.neckMm} mm between its pads: move its parts closer together, or give the board room`, fields: ["outline", "parts"], affects: ["architect"] })
		else if (!h && need !== undefined && r.neckMm < need && !split.has(r.net)) {
			// Short even of the supply side's own current (rails, motors, heaters): the design waits, as before. Short only once a
			// switched load's current is on it too (the CNC spindle's 3.13 A on VMOT, BRI-186): named, a warning, never silent
			// (lead-2, 10 Dec 2026; the plane's 0.5 oz inner copper is judged at the outer width, an open question of its own).
			const base = supplyOnlyWidths(c).get(r.net) ?? 0
			const on = [...new Set((generatedNets(c).get(r.net) ?? []).map((e) => e.split(".")[0]))]
			const where = `between ${on.slice(0, 6).join(", ")}${on.length > 6 ? ` and ${on.length - 6} more` : ""}`
			const amps = netCurrents(c).get(r.net)
			if (r.neckMm < base)
				v.push({ kind: "track-width-narrow", message: `${r.net} needs ${need} mm of 1 oz copper for its peak (IPC-2221, 10 °C rise, an estimate), but its region of the power layer (In2) narrows to ${r.neckMm} mm between its pads: move its parts closer together, or give the board room`, fields: ["outline", "parts"], affects: ["architect"] })
			else
				v.push({ kind: "track-width-narrow", severity: "warn", message: `${r.net} carries ${amps ? Math.round(amps.amps * 100) / 100 : "?"} A with its switched loads (${amps?.what ?? "its loads"}), which needs ${need} mm of 1 oz copper (IPC-2221, 10 °C rise, an estimate), but its region of the power layer (In2) narrows to ${r.neckMm} mm ${where}: the supply's own ${base} mm fits; widen the neck or give the load's current another path`, fields: ["outline", "parts"], affects: ["architect"] })
		}
	}
	// A rail wider than a track reaching a pin (MAX_TRACK_MM) with the pour taken was a violation here (rail-current-copper);
	// since 26 Nov 2026 it is routed at its width by Freerouting, which necks it down at the pins (circuit.ts wideTracks),
	// and the routed board's copper is measured instead (board.ts, track-widths.ts: track-width-narrow).
	return v
}

// A robot's pack against what its board puts on VBAT (rover-pi, 15 Nov 2026: the main board kept the logger's 1-cell
// TP4054 and the RT9080, rated to 5.5 V, on a 2S pack's 8.4 V). Each part on VBAT whose catalog entry gives maxInV must
// take the pack's full voltage (pack-voltage); a charger must be for the pack's cell count (charger-pack). A part with
// no maxInV in the catalog isn't judged.
export function packVoltage(c: ContractSnapshot): Violation[] {
	const packMpn = c.values.mechanics?.battery?.pack
	const cat = packMpn ? defaultCheckCatalog() : null
	const pack = cat && packMpn ? byMpn(cat.mech.batteries, packMpn) : undefined
	if (!cat || !pack) return []
	const parts = c.values.parts ?? []
	const entry = (mpn: string) => {
		const e = (cat.boardParts as unknown as { mpn: string; maxInV?: number; maxInVSource?: string; cells?: number; floatV?: number; cellsSource?: string; source?: Record<string, { url: string; where: string }> }[]).find((x) => x.mpn.toUpperCase() === mpn.toUpperCase())
		// A part's source is a flat "<field>Source" line or its source map's entry ({url, where}).
		const map = e?.source?.maxInV
		return e && !e.maxInVSource && map ? { ...e, maxInVSource: `${map.url}, ${withSourceNote(map.where, map.url)}` } : e
	}
	const v: Violation[] = []
	const charger = parts.find((p) => p.role === "charger")
	const ch = charger ? entry(charger.mpn) : undefined
	if (charger && ch?.cells !== undefined && ch.cells !== pack.cells)
		v.push({ kind: "charger-pack", message: `${charger.ref} ${charger.mpn} charges ${ch.cells} cell${ch.cells > 1 ? "s" : ""} to ${ch.floatV ?? "?"} V (${ch.cellsSource ?? "catalog"}), but the robot's pack ${pack.mpn} is ${pack.cells}S (${pack.cutoffV}–${pack.fullV} V): it can't charge it and its BAT pin sees ${pack.fullV} V. ${pack.cells > 1 ? "A multi-cell pack charges off the board on a balance charger: drop the charger and its LED, and take the 3.3 V from USB (VBUS), not VBAT" : "Use a charger for this cell count"}`, fields: ["parts"], affects: ["parts"] })
	const onVbat = new Set((generatedNets(c).get("VBAT") ?? []).map((e) => e.split(".")[0]))
	for (const p of parts.filter((x) => onVbat.has(x.ref) && x.role !== "charger")) {
		const e = entry(p.mpn)
		if (e?.maxInV !== undefined && e.maxInV < pack.fullV)
			v.push({ kind: "pack-voltage", message: `${p.ref} ${p.mpn} (${p.role}) is on VBAT and takes at most ${e.maxInV} V (${e.maxInVSource ?? "catalog"}), but the robot's pack ${pack.mpn} reaches ${pack.fullV} V full${p.role === "ldo" ? ": feed it from USB (VBUS) or a 5 V rail, not the pack" : ": pick a part rated for the pack"}`, fields: ["parts"], affects: ["parts"] })
	}
	return v
}

// A 3.3 V rail whose peak is below what the MCU itself draws with its radio on (datasheet): the regulator would be
// sized for less than the chip needs (real beacon run M: 80 mA against the ESP32-C3's 84 mA receiving).
// The 3V3 rail's stated peak must cover the radio's transmit peak (connectivity.radio: Bluetooth LE or Wi-Fi), from the
// module's datasheet. Before, it was checked against the radio's receive current, since the chip datasheet gave no
// Bluetooth LE figure; the module datasheet v2.2 does, and transmitting at 0 dBm peaks at twice the receive current.
export function underratedRails(c: ContractSnapshot): Violation[] {
	const peak = radioPeakMa(c)
	if (!peak) return []
	return (c.values.rails ?? [])
		.filter((r) => Math.abs(r.voltageV - 3.3) < 0.05 && r.loadMa < peak.ma)
		.map((r) => ({
			kind: "rail-underrated" as const,
			message: `rail ${r.name} is sized for a ${r.loadMa} mA peak, below ${peak.ma} mA with ${peak.what} (${peak.source})`,
			fields: ["rails", "parts"] as FieldName[],
			affects: ["architect"] as AgentRole[],
		}))
}

// A pack with no charger on the board (charged off it) must still run the 3V3 rail: through the power tree (circuit.ts
// powerTree), the cell (an ideal diode on a 1S cell; a 5 V step-down and a Schottky on a pack over the LDO's maximum)
// and VBUS (a Schottky) into the LDO. Real run 16 (Eurobot, 16 Nov 2026): the LDO hung on VBUS alone, so on battery the
// 3V3 rail was dead. And the LDO's input on battery, at the pack's nominal voltage less the path's drop at the rail's
// load, must clear its 3.3 V plus dropout.
export function powerTreeChecks(c: ContractSnapshot): Violation[] {
	const parts = c.values.parts ?? []
	const ldo = parts.find((p) => p.role === "ldo")
	if (!ldo || !parts.some((p) => p.role === "battery") || parts.some((p) => p.role === "charger")) return []
	const cat = defaultCheckCatalog()
	type Entry = { mpn: string; role: string; maxInV?: number; dropoutMv?: number; dropoutAtMa?: number; vfV?: number; outV?: number; rOnOhm?: number }
	const list = (cat?.boardParts ?? []) as unknown as Entry[]
	const entry = (mpn: string) => list.find((x) => x.mpn === mpn)
	const byRole = (role: string) => list.find((x) => x.role === role)?.mpn
	const ldoE = entry(ldo.mpn)
	const pack = c.values.mechanics?.battery?.pack && cat ? byMpn(cat.mech.batteries, c.values.mechanics.battery.pack) : undefined
	const vbat = (c.values.rails ?? []).find((r) => r.name === "VBAT")?.voltageV
	const fullV = pack?.fullV ?? vbat, nominalV = pack?.nominalV ?? vbat
	const over = fullV !== undefined && ldoE?.maxInV !== undefined && fullV > ldoE.maxInV
	const tree = powerTree(c)
	const buck = parts.find((p) => p.role === "buck")
	const ideal = parts.some((p) => p.role === "ideal-diode")
	const schottkys = parts.filter((p) => p.role === "diode").length
	if (!tree || (over && !buck)) {
		// Free refs (the Eurobot base's U7 is its PCA9685), named in one parseable form: (role R, catalog M, refs A, B).
		const taken = new Set(parts.map((p) => p.ref))
		const free = (prefix: string, n: number) => {
			const out: string[] = []
			for (let i = prefix === "U" ? 7 : 10; out.length < n; i++) if (!taken.has(`${prefix}${i}`)) { out.push(`${prefix}${i}`); taken.add(`${prefix}${i}`) }
			return out
		}
		const want = (what: string, role: string, mpn: string | undefined, refs: string[], why: string) => `${what} (role ${role}, catalog ${mpn}, refs ${refs.join(", ")}): ${why}`
		const need = over
			? [...(!buck ? [want("a 5 V step-down", "buck", byRole("buck"), free("U", 1), `for the ${fullV} V pack, over the ${ldo.mpn}'s ${ldoE?.maxInV} V`)] : []), ...(schottkys < 2 ? [want(`${2 - schottkys} Schottky diode${schottkys === 0 ? "s" : ""}`, "diode", byRole("diode"), free("D", 2 - schottkys), "the first for the step-down's 5 V, the second for VBUS")] : [])]
			: [...(!ideal ? [want("an ideal diode for the cell", "ideal-diode", byRole("ideal-diode"), free("U", 1), "a Schottky's 0.3–0.6 V would leave the LDO short of input on a 1S cell")] : []), ...(schottkys < 1 ? [want("a Schottky diode for VBUS", "diode", byRole("diode"), free("D", 1), "VBUS into the same rail")] : [])]
		return [{ kind: "rail-battery-source", message: `the pack has no charger on this board, and nothing feeds the 3V3 rail from it: on battery alone ${ldo.ref} (${ldo.mpn}) has no input, so the MCU and everything on 3V3 are off. Add ${need.join(" and ")}: the board generator ORs the ${over ? "step-down's 5 V" : "cell"} and VBUS through them into ${ldo.ref}.VIN (net ${VIN_OR_NET})`, fields: ["parts"], affects: ["parts"] }]
	}
	// Headroom on battery: the path's input (the step-down's output, or the pack at its nominal voltage) less its drop at
	// the 3V3 rail's load, against 3.3 V plus the LDO's dropout scaled to that load (an estimate: dropout grows about
	// linearly with current in the datasheet's figures).
	const loadA = ((c.values.rails ?? []).find((r) => r.name === "3V3")?.loadMa ?? 300) / 1000
	const bE = entry(tree.battery.mpn)
	const drop = tree.battery.role === "ideal-diode" ? loadA * (bE?.rOnOhm ?? 0.1) : (bE?.vfV ?? 0.6)
	const into = tree.buck ? (entry(tree.buck.mpn)?.outV ?? 5) : nominalV
	const dropout = ((ldoE?.dropoutMv ?? 300) / 1000) * (ldoE?.dropoutAtMa ? Math.min(1, (loadA * 1000) / ldoE.dropoutAtMa) : 1)
	const need = 3.3 + dropout
	if (into !== undefined && into - drop < need)
		return [{ kind: "rail-headroom", message: `on battery the LDO gets about ${(into - drop).toFixed(2)} V (${tree.buck ? "the step-down's output" : `the pack's nominal ${into} V`} less ${tree.battery.ref}'s ${drop.toFixed(2)} V at ${Math.round(loadA * 1000)} mA), under the ${need.toFixed(2)} V its 3.3 V needs (output plus about ${Math.round(dropout * 1000)} mV dropout at that load): the 3V3 rail sags. ${tree.battery.role === "ideal-diode" ? "Charge the cell on the board (the charger's output feeds the LDO directly)" : `Use an ideal diode (role ideal-diode, catalog ${byRole("ideal-diode")}) instead of ${tree.battery.ref}`}`, fields: ["parts"], affects: ["parts"] }]
	return []
}
// A robot on one cell feeds its 3V3 LDO from the same cell as its motors. With every drive motor stalled (a wheel
// against a wall, a start uphill), the stall current through the cell's internal resistance (catalog internalOhm, an
// estimate where the pack's datasheet gives none) sags the cell, and the 3V3 rail with it: the rail, after the battery
// path's drop and the LDO's dropout, must stay at or above the MCU's minimum supply (catalog supplyMinV), or the MCU
// browns out and resets each time the robot stalls. Bulk capacitors only bridge PWM edges, not a sustained stall: two
// 22 uF at the LDO input changed nothing (backlog, 18 Nov 2026). At the cell's nominal voltage, as the headroom check.
export function stallSagChecks(c: ContractSnapshot): Violation[] {
	const v = c.values, parts = v.parts ?? []
	const ldo = parts.find((p) => p.role === "ldo"), mcu = parts.find((p) => p.role === "mcu")
	const cat = defaultCheckCatalog()
	if (!ldo || !mcu || !cat || !v.mechanics?.battery?.pack || !v.mechanics.drive?.motor || parts.some((p) => p.role === "buck")) return []
	const pack = byMpn(cat.mech.batteries, v.mechanics.battery.pack), motor = byMpn(cat.mech.motors, v.mechanics.drive.motor)
	if (!pack || !motor || (pack.cells ?? 1) !== 1 || !(motor.stallA > 0)) return []
	type Entry = { mpn: string; role: string; supplyMinV?: number; dropoutMv?: number; dropoutAtMa?: number; vfV?: number; rOnOhm?: number; rdsOnOhm?: number }
	const list = (cat.boardParts ?? []) as unknown as Entry[]
	const entry = (mpn: string) => list.find((x) => x.mpn === mpn)
	const ldoE = entry(ldo.mpn), driver = parts.find((p) => p.role === "motor-driver")
	const rint = packOhm(pack), estimated = pack.internalOhm === undefined || pack.internalOhmEstimate === true
	const n = drivenWheels(v.mechanics.drive)
	const rLoad = (motor.ratedV / motor.stallA + ((driver && entry(driver.mpn)?.rdsOnOhm) ?? 0)) / n
	const loadA = ((v.rails ?? []).find((r) => r.name === "3V3")?.loadMa ?? 300) / 1000
	const cellV = (pack.nominalV - rint * loadA) / (1 + rint / rLoad)
	const stallA = cellV / rLoad
	const tree = powerTree(c)
	const pathE = tree ? entry(tree.battery.mpn) : undefined
	const pathDrop = !tree ? 0 : tree.battery.role === "ideal-diode" ? loadA * (pathE?.rOnOhm ?? 0.1) : (pathE?.vfV ?? 0.6)
	const dropout = ((ldoE?.dropoutMv ?? 300) / 1000) * (ldoE?.dropoutAtMa ? Math.min(1, (loadA * 1000) / ldoE.dropoutAtMa) : 1)
	const rail = Math.min(3.3, cellV - pathDrop - dropout)
	const need = entry(mcu.mpn)?.supplyMinV ?? 3.0
	// Only what the stall adds: a rail already short with the motors idle is the headroom check's finding.
	const idle = Math.min(3.3, pack.nominalV - rint * loadA - pathDrop - dropout)
	if (rail >= need || idle < need) return []
	return [{ kind: "rail-stall-sag", message: `with ${n === 2 ? "both" : `all ${n}`} drive motors stalled (${motor.mpn}: ${motor.stallA} A at ${motor.ratedV} V, ${stallA.toFixed(2)} A together) the ${pack.mpn} sags from ${pack.nominalV} V to ${cellV.toFixed(2)} V through its ${Math.round(rint * 1000)} mOhm internal resistance${estimated ? " (an estimate: its datasheet gives none)" : ""}, leaving the 3V3 rail ${rail.toFixed(2)} V after ${pathDrop > 0 ? `${pathDrop.toFixed(2)} V of battery path and ` : ""}${Math.round(dropout * 1000)} mV of ${ldo.mpn} dropout: under the ${mcu.mpn}'s ${need} V minimum, so it resets whenever the robot stalls. Limit the motors' current (the driver's current-sense resistors), pick a lower-stall motor or a larger cell, or use a 2S pack with a step-down`, fields: ["parts"], affects: ["parts", "mechanics"] }]
}
// A part's supply pin by name: what must be on a powered net in any built board.
const SUPPLY_PIN = /^(3V3|VDD|VDDIO|AVDD|DVDD|VCC|VIN|VM|VBAT|V\+)$/
