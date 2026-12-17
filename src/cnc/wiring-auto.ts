// A CNC board's fixed wiring, decided in code (docs/cnc.md gap 2): the nets every CNC controller's parts take the same
// way, so an agent only picks the parts and the pins. Before this, the scripted design wrote each of them by hand, and
// leaving one out was silent or nearly: no 24 V on the jack, an e-stop that can never trip, a driver UART that never
// reads back, or a bare "connected to nothing" with no hint which net (gap 2 probe, 27 Nov 2026). Only a missing net is
// filled; one the agent wrote stays. Pure: the contract tools apply it on every CNC parts, pins, rails or cnc write.
//   - the brick's jack (board.ts isBrickJack): its VIN pins on the motors' rail (the rail at the brick's volts), its GND
//     pins (the barrel's sleeve) on GND; with an input fuse (role input-fuse, BRI-145) the jack's VIN pins on their own
//     net (VIN_RAW), the fuse's IN legs on it and its OUT legs on the motors' rail;
//   - each stepper plug (4 pins A1 A2 B1 B2) on the next driver's outputs, motors in cncMotors' order (X, Y1, Y2, Z);
//   - the spindle's MOSFET (role mosfet, beside a spindle-driver): G on the gate, D on the spindle's minus lead, S on the
//     current shunt when the board senses the spindle's current, else on GND;
//   - the spindle's terminal (2 pins POS NEG): POS on the e-stop's switched rail (or the motor rail without one), NEG on
//     the MOSFET's drain;
//   - the e-stop's plug (role estop): LOOP on the e-stop switch's gate loop;
//   - a printer's heater switches (roles heater-hotend, heater-bed): G on the heater's gate, D on its minus lead, S on GND;
//     the hotend's plug (role hotend-plug) and the bed's (role bed-power-plug, two contacts a side) between the heaters'
//     rail and that lead; each fan's plug (role fan, the hotend's fan first) between the rail and its switch's drain;
//   - the drivers' UART TX resistor (the part at the far end of STEPPER_UART_TX): its other pin on the line.
import type { ContractSnapshot, Part } from "../contract/types.ts"
import { BED_P_NET, cncMotors, FANS, fanSupplyRail, HEATERS, heaterSupplyRail, isBrickJack, motorSupplyRail, switchedRail } from "./board.ts"
import { motorLabels } from "./signal-ends.ts"
import { brickPick, repoMechCatalog, supplyOf, sustainedA, type MechCatalog } from "../mechanics/catalog.ts"
import { RATING_MARGIN } from "./print-checks.ts"

const same = (pins: string[], want: string[]) => pins.length === want.length && want.every((p) => pins.includes(p))

export function withCncWiring(parts: Part[], s: ContractSnapshot): { parts: Part[]; note: string | null } {
	const ctx: ContractSnapshot = { ...s, values: { ...s.values, parts } }
	const motorRail = motorSupplyRail(ctx)
	const spindleRail = switchedRail(ctx) ? `@${switchedRail(ctx)}` : motorRail
	const sensed = parts.some((p) => p.role === "current-sense")
	const spindleSwitch = parts.some((p) => p.role === "spindle-driver")
	const motors = cncMotors(ctx)
	const plugLabel = (p: Part) => /^@(.+)_A1$/.exec(p.nets?.A1 ?? "")?.[1]
	const freeLabels = motors.map((m) => m.label).filter((l) => !parts.some((p) => plugLabel(p) === l))
	const txEnd = (ctx.values.pins ?? []).find((p) => p.signal === "STEPPER_UART_TX")
	// A printer's heaters and fans (board.ts HEATERS, FANS), on the e-stop's switched rail when there is one.
	const heatRail = ctx.values.cnc?.process === "print" ? heaterSupplyRail(ctx) : null
	const bedFused = (ctx.values.parts ?? []).some((p) => p.role === "bed-fuse")
	const fanRail = ctx.values.cnc?.process === "print" ? fanSupplyRail(ctx) : null
	const fanPlugs = parts.filter((p) => p.role === "fan")
	const fused = parts.some((p) => p.role === "input-fuse")
	// Branch fuses (BRI-145), in the parts' order: the first feeds the hotend's plug (HOTEND_F, from the heaters' rail), the
	// next both fans' (FAN_F, from the fans' rail). Without one, the plug sits on its rail and inputChecks holds it.
	const branch = parts.filter((p) => p.role === "branch-fuse")
	const hotFuse = heatRail ? branch[0] : undefined
	const fanFuse = fanRail ? branch[heatRail ? 1 : 0] : undefined
	const filled: string[] = []
	const out = parts.map((p) => {
		const want: Record<string, string> = {}
		if (isBrickJack(p) && motorRail) for (const pin of p.pins) (/^VIN(_\d+)?$/.test(pin) ? (want[pin] = fused ? `@${VIN_RAW_NET}` : motorRail) : /^GND(_\d+)?$/.test(pin) ? (want[pin] = "GND") : null)
		else if (p.role === "input-fuse" && motorRail) for (const pin of p.pins) (/^IN(_\d+)?$/.test(pin) ? (want[pin] = `@${VIN_RAW_NET}`) : /^OUT(_\d+)?$/.test(pin) ? (want[pin] = motorRail) : null)
		else if (p.role === "connector" && same(p.pins, ["A1", "A2", "B1", "B2"]) && !plugLabel(p) && freeLabels.length) {
			const l = freeLabels.shift()!
			Object.assign(want, { A1: `@${l}_A1`, A2: `@${l}_A2`, B1: `@${l}_B1`, B2: `@${l}_B2` })
		} else if (p.role === "mosfet" && spindleSwitch)
			for (const pin of p.pins) want[pin] = /^G/.test(pin) ? "@SPINDLE_GATE" : /^D/.test(pin) ? "@SPINDLE_N" : sensed ? "@SPINDLE_SHUNT" : "GND"
		else if (p.role === "connector" && same(p.pins, ["POS", "NEG"]) && spindleSwitch && spindleRail) Object.assign(want, { POS: spindleRail, NEG: "@SPINDLE_N" })
		else if (p.role === "estop" && p.pins.includes("LOOP")) want.LOOP = "@ESTOP_LOOP"
		else if (heatRail && HEATERS.some((h) => h.role === p.role)) {
			const h = HEATERS.find((x) => x.role === p.role)!
			for (const pin of p.pins) want[pin] = /^G/.test(pin) ? `@${h.gate}` : /^D/.test(pin) ? `@${h.drain}` : "GND"
		} else if (heatRail && p.role === "hotend-plug") Object.assign(want, { POS: hotFuse ? `@${HOTEND_F_NET}` : `@${heatRail}`, NEG: "@HOTEND_N" })
		else if (p === hotFuse) Object.assign(want, { IN: `@${heatRail}`, OUT: `@${HOTEND_F_NET}` })
		else if (p === fanFuse) Object.assign(want, { IN: `@${fanRail}`, OUT: `@${FAN_F_NET}` })
		else if (heatRail && p.role === "bed-power-plug") for (const pin of p.pins) want[pin] = /^P/.test(pin) ? (bedFused ? `@${BED_P_NET}` : `@${heatRail}`) : "@BED_N"
		else if (heatRail && p.role === "bed-fuse") Object.assign(want, { IN: `@${heatRail}`, OUT: `@${BED_P_NET}` })
		else if (fanRail && p.role === "fan" && FANS[fanPlugs.indexOf(p)]) Object.assign(want, { POS: fanFuse ? `@${FAN_F_NET}` : `@${fanRail}`, NEG: `@${FANS[fanPlugs.indexOf(p)].drain}` })
		else if (txEnd && p.ref === txEnd.partRef && p.role === "resistor" && p.pins.length === 2) {
			const other = p.pins.find((x) => x !== txEnd.partPin)
			if (other) want[other] = "@STEPPER_UART"
		}
		const add = Object.fromEntries(Object.entries(want).filter(([pin]) => p.nets?.[pin] === undefined))
		if (!Object.keys(add).length) return p
		filled.push(`${p.ref} ${Object.entries(add).map(([pin, net]) => `${pin}→${net.replace(/^@/, "")}`).join(" ")}`)
		return { ...p, nets: { ...(p.nets ?? {}), ...add } }
	})
	return filled.length ? { parts: out, note: `the CNC's fixed wiring: ${filled.join("; ")}` } : { parts, note: null }
}

// A CNC board's plugs, decided by the machine (docs/cnc.md gap 2 parts probe, 27 Nov 2026: a design without its jack, a
// motor's plug, the spindle's terminal or a limit plug raised no violation, and a missing first limit plug moved every
// axis' limit onto the next one). The way an arm gets its servo plugs and jack (power-auto.ts armOutputs): the brick's
// jack, a plug per stepper motor, the spindle's terminal, the e-stop's plug and a limit plug per axis, from the
// catalog, under free refs; the agent's own stay. withCncWiring then puts each on its nets.
const BRICK_JACK = "DC-091-A250"
// The net between the brick's jack and the input fuse (BRI-145).
export const VIN_RAW_NET = "VIN_RAW"
// The hotend's and the fans' fused nets, behind their branch fuses (BRI-145).
export const HOTEND_F_NET = "HOTEND_F"
export const FAN_F_NET = "FAN_F"
// The brick's jack: the catalog's smallest-rated input connector (a VIN pin), at the input's volts, that carries what the
// supply can push through it (BRI-145, lead-2 and lead-6, 5 Dec 2026): its sustained overload limit (amps × the top of
// its datasheet overload range: the GST280A's 15.75 A, the GST160A's 10.01 A), and the brick's rating within the 70 %
// margin every plug gets (RATING_MARGIN). The DLL-5566-6A Mini-Fit header (3 × 9 A, 27 A) for both bricks today; the
// DC-091-A250 barrel jack (8 A) only for a brick under 5.6 A whose limit it carries. The barrel jack when the catalog
// lists no input or nothing rated for it (inputChecks then holds the design and names the rating it needs).
// An enclosed supply's: the catalog's screw terminal (terminal "screw") rated the same way (BRI-141 phase 2b).
// Each candidate is judged against the brick bought for it (brickPick: its plug family decides the brick; lead-6, 6 Dec
// 2026: sizing by the plug-blind supplyOf could pick a connector inputChecks then holds, as the GST160A's 10 A sized a
// header that carries the GST280A), and against what the board's input fuse may pass (its mustOpenA), as inputChecks does.
export function brickJackFor(s: ContractSnapshot, catalog: (Part & { ratedA?: number; ratedV?: number; terminal?: string; mustOpenA?: number; plugMm?: number[]; mates?: string })[], mech: Pick<MechCatalog, "powerBricks"> = repoMechCatalog()): string {
	const want = s.values.cnc?.input
	if (!want) return BRICK_JACK
	const screw = want.kind === "enclosed-psu"
	const fuse = (s.values.parts ?? []).find((p) => p.role === "input-fuse")
	const fuseA = (fuse && catalog.find((c) => c.mpn === fuse.mpn)?.mustOpenA) ?? 0
	const needA = (c: { plugMm?: number[]; mates?: string }) => {
		const supply = brickPick(want, mech, c) ?? supplyOf(want, mech)
		return Math.max((supply && sustainedA(supply)) ?? want.amps, want.amps / RATING_MARGIN, fuseA)
	}
	const kind = catalog.filter((c) => isBrickJack(c) && (c.terminal === "screw") === screw && (c.ratedV ?? 0) >= want.volts).sort((a, b) => (a.ratedA ?? 0) - (b.ratedA ?? 0))
	// Nothing rated for it: the kind's largest (an enclosed supply keeps a screw terminal, not the barrel jack), and
	// inputChecks holds the design naming the rating it needs.
	return (kind.find((c) => (c.ratedA ?? 0) >= needA(c)) ?? kind.at(-1))?.mpn ?? BRICK_JACK
}
const PLUGS: { mpn: string; prefix: string; has: (p: Part) => boolean; count: (s: ContractSnapshot) => number; why: string }[] = [
	{ mpn: BRICK_JACK, prefix: "J", has: isBrickJack, count: () => 1, why: "the brick's input jack: the machine's one supply" },
	{ mpn: "B4B-XH-A(LF)(SN)", prefix: "JX", has: (p) => p.role === "connector" && same(p.pins, ["A1", "A2", "B1", "B2"]), count: (s) => motorLabels(s.values.cnc).length, why: "a stepper motor's plug, on its driver's outputs" },
	{ mpn: "KF128R-5.08-2P", prefix: "J", has: (p) => p.role === "connector" && same(p.pins, ["POS", "NEG"]), count: (s) => (s.values.cnc && s.values.cnc.process !== "print" ? 1 : 0), why: "the spindle's screw terminal, its leads on the switched motor rail and the MOSFET" },
	{ mpn: "B2B-XH-A-R(LF)(SN)", prefix: "JE", has: (p) => p.role === "estop" && p.pins.includes("LOOP"), count: (s) => (s.values.cnc?.estop ? 1 : 0), why: "the emergency stop's plug: its NC contact holds the motor supply's switch on" },
	{ mpn: "S2B-XH-A(LF)(SN)", prefix: "JL", has: (p) => p.role === "limit-switch", count: (s) => s.values.cnc?.axes.length ?? 0, why: "an axis' limit switch plug, for homing and a hard stop" },
]
// A plug code adds for a CNC (one of PLUGS' kinds).
export const isCncPlug = (p: Part) => PLUGS.some((k) => k.has(p))
type CatalogEntry = Part & { lcsc?: string | null }
export function withCncPlugs(parts: Part[], s: ContractSnapshot, catalog: CatalogEntry[]): { parts: Part[]; note: string | null } {
	if (!s.values.cnc) return { parts, note: null }
	const taken = new Set(parts.map((p) => p.ref))
	const free = (prefix: string) => {
		let n = 1
		while (taken.has(`${prefix}${n}`)) n++
		taken.add(`${prefix}${n}`)
		return `${prefix}${n}`
	}
	const added: Part[] = []
	for (const plug of PLUGS) {
		const mpn = plug.mpn === BRICK_JACK ? brickJackFor(s, catalog) : plug.mpn
		const entry = catalog.find((c) => c.mpn === mpn)
		if (!entry) continue
		for (let n = parts.filter(plug.has).length; n < plug.count(s); n++) {
			added.push({ ref: free(plug.prefix), role: entry.role, mpn: entry.mpn, lcsc: entry.lcsc ?? "", footprint: entry.footprint, pins: entry.pins, reason: plug.why } as Part)
		}
	}
	if (!added.length) return { parts, note: null }
	return { parts: [...parts, ...added], note: `the CNC's plugs: added ${added.map((p) => `${p.ref} ${p.mpn}`).join(", ")}` }
}

// Both, plugs first so the wiring reaches the new ones: what the contract tools apply on a CNC's writes.
export function completeCncBoard(parts: Part[], s: ContractSnapshot, catalog: CatalogEntry[]): { parts: Part[]; note: string | null } {
	const a = withCncPlugs(parts, s, catalog)
	const b = withCncWiring(a.parts, s)
	const note = [a.note, b.note].filter(Boolean).join("; ")
	return note ? { parts: b.parts, note } : { parts, note: null }
}
