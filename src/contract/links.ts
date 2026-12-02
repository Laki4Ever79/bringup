// A board's side of its links to other boards (docs/system.md): the shape the integrator writes, and the board-level
// checks that wake this board's own agents. The checks between boards live in src/system/checks.ts.
import type { AgentRole, BoardLink, ContractSnapshot, FieldName, LinkPin } from "./types.ts"
import { FREE_GPIOS, isLinkKind, LINK_KINDS, PERIPHERALS_FREE, type Peripheral } from "./link-kinds.ts"
import { mcuProfileOf } from "../mcu/profile.ts"
import { freeGpios, peripheralsFree } from "../mcu/solver.ts"
import { BOARD_NAME, C_IDENT, EDGES, FIELD_TYPES, LINK_ID, MESSAGE_HASH, PART_REF, shown } from "./names.ts"

export const LINK_CONNECTOR = { mpn: "SM04B-SRSS-TB(LF)(SN)", lcsc: "C160404", footprint: "jst4_sh", pins: ["GND", "VCC", "IO1", "IO2"] }
export const I2C_ON = { SDA: "IO1", SCL: "IO2" } as const
// A CAN link's transceiver (TI SN65HVD230, 3.3 V, up to 1 Mbit/s; SLOS346O Pin Functions p5): D is the controller's
// TX in, R its RX out, CANH and CANL to the connector's IO1 and IO2, RS to GND for high-speed mode, Vref left open.
export const CAN_TRANSCEIVER = { mpn: "SN65HVD230DR", lcsc: "C12084", footprint: "soic8_w6.95mm_p1.27mm_pl1.55mm_pw0.6mm", pins: ["D", "GND", "VCC", "R", "Vref", "CANL", "CANH", "RS"] }
export const CAN_ON = { CANH: "IO1", CANL: "IO2" } as const
// Named after the bus when the link is a segment of one (a middle board's two segments share one transceiver and one
// controller: the same nets and pins), else after the link.
// A message's Cyphal subject-ID: its definition hash folded into the unregulated range 0..6143 (Cyphal v1.0 §2.1.2.2;
// 6144 and up are reserved for fixed and regulated IDs). The spec check names two messages on one bus that land on one.
export const CYPHAL_SUBJECTS = 6144
export function cyphalSubject(hash: string): number {
	return parseInt(hash.slice(0, 8), 16) % CYPHAL_SUBJECTS
}

export const canName = (l: BoardLink) => l.can?.bus ?? l.id
export const canSignals = (l: BoardLink) => ({ tx: `${canName(l)}_CAN_TX`, rx: `${canName(l)}_CAN_RX`, h: `${canName(l)}_CANH`, l: `${canName(l)}_CANL` })
export const canTransceiver = (s: ContractSnapshot) => (s.values.parts ?? []).find((p) => p.role === "can-transceiver")
export const other = (p: LinkPin): LinkPin => (p === "IO1" ? "IO2" : "IO1")
export const uartSignals = (l: BoardLink) => ({ tx: `${l.id}_TX`, rx: `${l.id}_RX` })
export const linksOf = (s: ContractSnapshot): BoardLink[] => s.values.links ?? []

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x)

export function linksShapeError(value: unknown): string | null {
	const shape = "links must be an array of {id, kind: \"uart\"|\"i2c\"|\"can\", peer, connector, supply: \"none\"|\"out\"|\"in\", baud and txOn (uart), i2c {role, address?, pullups, khz} (i2c), can {kbps, terminate} (can), messages?}"
	if (!Array.isArray(value)) return shape
	// The names and numbers that reach link.h as code (S37): the same rules as the system spec's (contract/names.ts).
	const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0
	const addr = (v: unknown) => Number.isInteger(v) && (v as number) >= 0x08 && (v as number) <= 0x77
	for (const l of value) {
		if (!isObj(l) || typeof l.id !== "string" || typeof l.peer !== "string" || typeof l.connector !== "string" || !isLinkKind(l.kind) || !["none", "out", "in"].includes(l.supply as string)) return shape
		if (!LINK_ID.test(l.id)) return `links: a link id is upper case letters and digits (at most 16), e.g. L1, not ${shown(l.id)}`
		if (!BOARD_NAME.test(l.peer)) return `links: ${l.id}'s peer is a board's name (letters, digits, - and _), not ${shown(l.peer)}`
		if (!PART_REF.test(l.connector)) return `links: ${l.id}'s connector is a part's ref, e.g. J3, not ${shown(l.connector)}`
		if (l.edge !== undefined && !(EDGES as readonly unknown[]).includes(l.edge)) return `links: ${l.id}'s edge is one of ${EDGES.join(", ")}`
		if (l.kind === "uart" && !(Number.isInteger(l.baud) && num(l.baud) && (l.txOn === "IO1" || l.txOn === "IO2"))) return `links: ${l.id} is a UART link: it needs baud and txOn ("IO1" or "IO2"), baud a whole number`
		if (l.kind === "can" && !(isObj(l.can) && num(l.can.kbps) && typeof l.can.terminate === "boolean")) return `links: ${l.id} is a CAN link: it needs can {kbps, terminate}`
		if (l.kind === "can" && isObj(l.can) && ((l.can.bus !== undefined && !(typeof l.can.bus === "string" && C_IDENT.test(l.can.bus))) || (l.can.node !== undefined && !(Number.isInteger(l.can.node) && (l.can.node as number) >= 0 && (l.can.node as number) <= 127))))
			return `links: ${l.id}: can.bus is named like a C identifier and can.node is a node-ID from 0 to 127`
		if (l.kind === "i2c") {
			const b = l.i2c
			if (!isObj(b) || !["controller", "target"].includes(b.role as string) || typeof b.pullups !== "boolean" || !num(b.khz)) return `links: ${l.id} is an I2C link: it needs i2c {role: "controller"|"target", address (a target's 7-bit address), pullups, khz}`
			if (b.role === "target" && !addr(b.address)) return `links: ${l.id}: a target needs a 7-bit address from 0x08 to 0x77`
			if ((b.address !== undefined && !addr(b.address)) || (b.peerAddress !== undefined && !addr(b.peerAddress))) return `links: ${l.id}: an I2C address is a 7-bit address from 0x08 to 0x77`
		}
		if (l.messages === undefined) continue
		if (!Array.isArray(l.messages)) return `links: ${l.id}'s messages must be a list`
		for (const m of l.messages) {
			if (!isObj(m) || typeof m.name !== "string" || !C_IDENT.test(m.name)) return `links: ${l.id}: a message name is a C identifier (letters, digits and _, at most 32), not ${shown(isObj(m) ? m.name : m)}`
			if (m.dir !== "send" && m.dir !== "receive") return `links: ${l.id}: message ${m.name}'s dir is "send" or "receive"`
			if (typeof m.hash !== "string" || !MESSAGE_HASH.test(m.hash)) return `links: ${l.id}: message ${m.name}'s hash is its definition's hex hash`
			if (!Array.isArray(m.fields) || !m.fields.every((f) => isObj(f) && typeof f.name === "string" && C_IDENT.test(f.name) && (FIELD_TYPES as readonly unknown[]).includes(f.type)))
				return `links: ${l.id}: message ${m.name}'s fields are {name: a C identifier, type: ${FIELD_TYPES.join("|")}}`
		}
	}
	return null
}

export type LinkViolationKind = "link-connector-missing" | "link-unwired" | "link-supply-conflict" | "link-budget" | "link-edge"
export interface LinkViolation {
	kind: LinkViolationKind
	message: string
	fields: FieldName[]
	affects: AgentRole[]
}

// What this board must do for each of its links: the connector as a part on an edge, the UART signals on its IO pins,
// an I2C bus for an I2C link, and no regulator of its own when the link powers it.
export function linkChecks(s: ContractSnapshot): LinkViolation[] {
	const { parts = [], connectors = [], pins = [], rails = [] } = s.values
	const out: LinkViolation[] = []
	// Only once the board is drafted (an MCU and its pins): links handed to an empty contract woke the part selector and
	// the architect before they had read the brief, and they started from the connector alone (real system run, 9 Nov).
	if (!parts.some((p) => p.role === "mcu") || s.values.pins === undefined) return out
	out.push(...linkBudget(s))
	for (const l of linksOf(s)) {
		const part = parts.find((p) => p.ref === l.connector)
		const what = `link ${l.id} to ${l.peer} (${l.kind.toUpperCase()})`
		if (!part || part.mpn !== LINK_CONNECTOR.mpn)
			out.push({ kind: "link-connector-missing", message: `${what} needs its connector: a part ${l.connector}, role connector, ${LINK_CONNECTOR.mpn} (catalog, JST SH 4-pin)${part ? `; ${l.connector} is ${part.mpn}` : ""}`, fields: ["parts"], affects: ["parts"] })
		else if (!connectors.some((k) => k.ref === l.connector))
			out.push({ kind: "link-connector-missing", message: `${what}: ${l.connector} is not on an edge: list it in connectors (kind "header", ${l.edge ? `on the ${l.edge} edge, ` : ""}about 5.8 × 3 mm), so the cable can leave the board and the case`, fields: ["connectors"], affects: ["architect"] })
		// The system runs the cable out of one edge (robot direction, 14 Nov 2026: a board edited on its own stays plug and
		// play with the rest): the connector on another edge means another cable route to the peer, a system change.
		const on = connectors.find((k) => k.ref === l.connector)
		if (on && l.edge && on.edge !== l.edge)
			out.push({ kind: "link-edge", message: `${what}: ${l.connector} is on the ${on.edge} edge, but the system runs ${l.id}'s cable to ${l.peer} out of the ${l.edge} edge: put ${l.connector} back on the ${l.edge} edge (anywhere along it), or change the link's edge in the system, which reroutes the cable to ${l.peer}`, fields: ["connectors"], affects: ["architect"] })
		if (l.kind === "uart" && l.txOn) {
			const { tx, rx } = uartSignals(l)
			const want = [
				{ signal: tx, partPin: l.txOn },
				{ signal: rx, partPin: other(l.txOn) },
			]
			const wrong = want.filter((w) => !pins.some((p) => p.signal === w.signal && p.partRef === l.connector && p.partPin === w.partPin))
			if (wrong.length)
				out.push({ kind: "link-unwired", message: `${what}: assign ${wrong.map((w) => `${w.signal} to ${l.connector}.${w.partPin}`).join(" and ")} on free GPIOs (the system crosses TX and RX between the boards; a straight cable joins them)`, fields: ["pins"], affects: ["architect"] })
		}
		if (l.kind === "can") {
			const t = canTransceiver(s)
			if (!t || t.mpn !== CAN_TRANSCEIVER.mpn) out.push({ kind: "link-connector-missing", message: `${what} needs its transceiver: a part role can-transceiver, ${CAN_TRANSCEIVER.mpn} (catalog, TI 3.3 V CAN transceiver)${t ? `; ${t.ref} is ${t.mpn}` : ""}. The board generator wires its bus side, its supply and RS`, fields: ["parts"], affects: ["parts"] })
			else {
				const { tx, rx } = canSignals(l)
				const want = [{ signal: tx, partPin: "D" }, { signal: rx, partPin: "R" }]
				const wrong = want.filter((w) => !pins.some((p) => p.signal === w.signal && p.partRef === t.ref && p.partPin === w.partPin))
				if (wrong.length) out.push({ kind: "link-unwired", message: `${what}: assign ${wrong.map((w) => `${w.signal} to ${t.ref}.${w.partPin}`).join(" and ")} on free GPIOs the chip's CAN controller can use (its TX to the transceiver's D, its RX from R)`, fields: ["pins"], affects: ["architect"] })
			}
		}
		if (l.kind === "i2c" && !(pins.some((p) => p.signal === "I2C_SDA") && pins.some((p) => p.signal === "I2C_SCL")))
			out.push({ kind: "link-unwired", message: `${what}: the board has no I2C bus. Assign I2C_SDA and I2C_SCL (to ${l.connector}.IO1 and .IO2 if nothing else is on the bus); the board generator wires the connector to them`, fields: ["pins"], affects: ["architect"] })
		const regulated = rails.some((r) => r.name === "3V3") && parts.some((p) => p.role === "ldo")
		if (l.supply === "in" && regulated)
			out.push({ kind: "link-supply-conflict", message: `${what} powers this board from ${l.peer}'s 3V3, but the board has its own regulator on 3V3: two supplies would fight. Remove the regulator (and what feeds it), or the system powers it its own way`, fields: ["parts", "rails"], affects: ["architect"] })
	}
	return out
}

// For the board's agents and its reviewer: what each link asks of this board, in words.
export function linkFactLines(s: ContractSnapshot): string[] {
	const links = linksOf(s)
	if (links.length === 0) return []
	return [
		"",
		"## Links to other boards (from the system of boards; the integrator owns this field, you follow it)",
		"- These are the engineer's requirements, from the system spec: they amend this board's brief. The link connector, its place on the edge and its opening in the case are wanted, not extras to justify against the brief (real system run 3: a reviewer blocked them as unjustified).",
		...links.map((l) => {
			const power = l.supply === "out" ? `this board's 3V3 powers ${l.peer} through VCC` : l.supply === "in" ? `this board runs from ${l.peer}'s 3V3 through VCC (no regulator of its own)` : "VCC unconnected: each board has its own supply. The board generator connects pin 2 to nothing on either board (its pad has no trace) and the cable leaves that wire out (cable.md), so power on it, from a mis-plugged cable or a Qwiic/STEMMA QT device, reaches nothing: no cross-powering. The connector is the JST SH family Qwiic uses, but this is not a Qwiic port (cable.md says so)"
			const proto =
				l.kind === "can"
					? `CAN at ${l.can?.kbps} kbit/s through a ${CAN_TRANSCEIVER.mpn} transceiver (assign ${canSignals(l).tx} to its D and ${canSignals(l).rx} to its R, on GPIOs the chip's CAN controller can use); CANH on ${l.connector}.IO1, CANL on .IO2 (the generator wires them)${l.can?.terminate ? ", 120 Ω across them on this board (it is a bus end)" : ""}`
					: l.kind === "uart"
					? `UART at ${l.baud} baud: ${uartSignals(l).tx} on ${l.connector}.${l.txOn}, ${uartSignals(l).rx} on ${l.connector}.${other(l.txOn!)} (assign both to free GPIOs)`
					: `I2C at ${l.i2c?.khz} kHz on the board's own bus (I2C_SDA on IO1, I2C_SCL on IO2; the generator wires the connector), this board the ${l.i2c?.role}${l.i2c?.address !== undefined ? ` at 0x${l.i2c.address.toString(16)}` : ""}, ${l.i2c?.pullups ? "fitting the bus pull-ups" : "without pull-ups (the other board fits them)"}`
			const msgs = (l.messages ?? []).map((m) => `${m.dir === "send" ? "sends" : "receives"} ${m.name} (${m.fields.map((f) => `${f.name}:${f.type}`).join(", ")})`).join("; ")
			return `- ${l.id} to ${l.peer} on ${l.connector} (${LINK_CONNECTOR.mpn}, JST SH 4-pin: 1 GND, 2 VCC, 3 IO1, 4 IO2${l.edge ? `, on the ${l.edge} edge` : ""}): ${proto}; ${power}${msgs ? `; ${msgs}` : ""}.`
		}),
	]
}

// The chip's budget (docs/system.md): each link takes a peripheral and GPIOs on this board, from the kind table. A link
// that is already wired needs no more pins; an I2C link shares the board's own bus, so it needs pins only while the
// board has no bus. Over budget names the links and what would fit.
export function linkBudget(s: ContractSnapshot): LinkViolation[] {
	const { parts = [], pins = [] } = s.values
	const links = linksOf(s).filter((l) => isLinkKind(l.kind))
	if (!links.length || !parts.some((p) => p.role === "mcu") || s.values.pins === undefined) return []
	const out: LinkViolation[] = []
	// The budget is the chip's (its profile); a part with no profile is the ESP32-C3 every board was before profiles.
	const profile = mcuProfileOf(parts)
	const chip = profile?.mpn ?? "ESP32-C3"
	const periphFree = profile ? peripheralsFree(profile) : PERIPHERALS_FREE
	const gpioFree = profile ? freeGpios(profile) : FREE_GPIOS
	const byPeripheral = new Map<Peripheral, string[]>()
	for (const l of links) {
		const p = LINK_KINDS[l.kind].peripheral
		// The segments of one CAN bus share the chip's one controller: counted once, by the bus.
		const use = l.kind === "can" && l.can?.bus ? `bus ${l.can.bus}` : l.id
		if (p !== "i2c" && !(byPeripheral.get(p) ?? []).includes(use)) byPeripheral.set(p, [...(byPeripheral.get(p) ?? []), use])
	}
	for (const [p, ids] of byPeripheral)
		if (ids.length > periphFree[p]) out.push({ kind: "link-budget", message: `${ids.join(", ")} all need this board's ${p}, but its ${chip} has ${periphFree[p]} free: the system must move all but ${periphFree[p]} to I2C (links share the board's one I2C bus)`, fields: ["links"], affects: ["integrator"] })
	const has = (signal: string) => pins.some((x) => x.signal === signal)
	const needs = links.flatMap((l) => {
		// Only the signals still missing cost a pin; an assigned one already sits on a used GPIO.
		const missing = (signals: string[]) => signals.filter((x) => !has(x)).length
		const n = l.kind === "i2c" ? missing(["I2C_SDA", "I2C_SCL"]) : l.kind === "uart" ? missing([uartSignals(l).tx, uartSignals(l).rx]) : l.kind === "can" ? missing([canSignals(l).tx, canSignals(l).rx]) : LINK_KINDS[l.kind].gpios
		return n ? [{ l, n }] : []
	})
	// Several I2C links on a board without a bus need one bus: count its pins once.
	const counted = needs.filter((x, i) => x.l.kind !== "i2c" || needs.findIndex((y) => y.l.kind === "i2c") === i)
	const need = counted.reduce((n, x) => n + x.n, 0)
	const used = new Set(pins.map((p) => p.gpio))
	const free = gpioFree.filter((g) => !used.has(g)).length
	if (need > free) {
		const each = counted.map((x) => `${x.l.id} ${LINK_KINDS[x.l.kind].label} ${x.n}`).join(", ")
		const movable = counted.filter((x) => x.l.kind !== "i2c").map((x) => x.l.id)
		out.push({ kind: "link-budget", message: `${counted.map((x) => x.l.id).join(", ")} need ${need} more GPIOs (${each}); ${free} are free on this board: ${movable.length ? `make ${movable.join(", ")} I2C (it shares the board's bus), or free pins` : "free pins"}`, fields: ["pins"], affects: ["architect"] })
	}
	return out
}
