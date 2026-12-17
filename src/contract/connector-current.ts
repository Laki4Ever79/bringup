// Every connector on a power net against the current it carries (lead-2, 1 Dec 2026: "a general power-connector current
// check"): per net, the catalog's rating times the contacts the connector puts on that net, at least the net's
// worst-case current. Before, three checks each did one case: the robot's plugs (src/mechanics/checks.ts, 17 Nov), the
// printer's bed plug (src/cnc/print-checks.ts) and an arm's brick jack (src/contract/power-auto.ts). Other connectors on
// a rail were never checked.
//
// The rating, from catalog/parts.json (each with its datasheet in source):
// - ratedAPerContact: one contact's rating. A net on n of the connector's pins carries n times it (Mini-Fit's three +V
//   and three -V contacts).
// - else ratedA: what one circuit of the connector carries, whatever pins it lands on (a barrel jack's sleeve has four
//   pads but one contact; a two-pin plug's one contact a side).
//
// The net's current: circuit.ts netCurrents, the one current model the track widths read too (BRI-186): rails' peak
// loads (with an arm's generated rails), a DC motor's stall at the pack's full voltage, a stepper's coil current, a
// heater's or the spindle's own current, each summed onto the nets its path crosses (its plug's plus side, its switch, the
// e-stop switch, the fuses). A connector's ground pins carry the return of everything it brings in on its other nets.
import { readFileSync } from "node:fs"
import { generatedNets, netCurrents, type NetCurrent } from "../codegen/circuit.ts"
import { isBrickJack } from "../cnc/board.ts"
import { isMotorPlug } from "../mechanics/refs.ts"
import type { Violation } from "./consistency.ts"
import { RATING_MARGIN } from "./ratings.ts"
import type { ContractSnapshot, Part } from "./types.ts"

interface RatedEntry { mpn: string; ratedA?: number; ratedAPerContact?: number; source?: Record<string, { url: string; where: string }> }

const CATALOG = JSON.parse(readFileSync(new URL("../../catalog/parts.json", import.meta.url), "utf8")) as RatedEntry[] | { parts: RatedEntry[] }
const entries = (): RatedEntry[] => (Array.isArray(CATALOG) ? CATALOG : CATALOG.parts)

// Parts that are connectors: what a cable plugs into on the board.
export const CONNECTOR_ROLES = new Set(["connector", "battery", "estop", "servo", "limit-switch", "usb-c"])

const r2 = (x: number) => Math.round(x * 100) / 100

// What a connector carries on a net it puts `contacts` of its pins on, amps, and the rating it came from; undefined when
// the catalog has no rating for it.
export function contactCapacity(mpn: string, contacts: number): { amps: number; how: string; source?: { url: string; where: string } } | undefined {
	const e = entries().find((x) => x.mpn === mpn)
	if (!e) return undefined
	if (typeof e.ratedAPerContact === "number") return { amps: e.ratedAPerContact * contacts, how: `${e.ratedAPerContact} A per contact x ${contacts}`, source: e.source?.ratedAPerContact ?? e.source?.ratedA }
	if (typeof e.ratedA === "number") return { amps: e.ratedA, how: `${e.ratedA} A rated`, source: e.source?.ratedA }
	return undefined
}

// The parts a check of their own rates from the load they carry, better than a rail's whole budget: a servo plug carries
// one servo (src/arm/plugs.ts, src/mechanics/checks.ts: its stall, though the rail feeds them all), and a robot's
// battery, e-stop and motor plugs the pack's peak and motors at stall (src/mechanics/checks.ts); an arm's brick jack the
// brick's current with headroom (src/contract/power-auto.ts).
export const ownCheck = (s: ContractSnapshot) => (p: Part) =>
	p.role === "servo" || (Boolean(s.values.mechanics) && (p.role === "battery" || p.role === "estop" || isMotorPlug(p))) || (Boolean(s.values.arm) && isBrickJack(p))

// The general check: every other connector.
export function connectorCurrentChecks(s: ContractSnapshot, covered: (p: Part) => boolean = ownCheck(s)): Violation[] {
	const parts = s.values.parts ?? []
	const currents = netCurrents(s)
	if (!currents.size) return []
	const nets = generatedNets(s)
	const out: Violation[] = []
	for (const p of parts) {
		if (!CONNECTOR_ROLES.has(p.role) || covered(p)) continue
		// The connector's pins per net, from the board's own netlist.
		const onNet = new Map<string, number>()
		for (const [net, members] of nets) {
			const n = members.filter((m) => m.startsWith(`${p.ref}.`)).length
			if (n) onNet.set(net, n)
		}
		const loads: [string, number, NetCurrent][] = []
		let returnA = 0
		for (const [net, n] of onNet) {
			if (net === "GND") continue
			const c = currents.get(net)
			if (!c) continue
			loads.push([net, n, c])
			returnA += c.amps
		}
		if (onNet.has("GND") && returnA > 0) loads.push(["GND", onNet.get("GND")!, { amps: returnA, what: `the return of its ${loads.map(([net]) => net).join(" and ")}` }])
		for (const [net, n, c] of loads) {
			if (c.amps < 0.01) continue
			const cap = contactCapacity(p.mpn, n)
			if (!cap) {
				out.push({ kind: "connector-current", severity: "warn", message: `${p.ref} ${p.mpn} carries ${r2(c.amps)} A on ${net} (${c.what}), but its current rating isn't in the catalog yet: check the connector's datasheet rating before power`, fields: ["parts"], affects: ["parts"] })
				continue
			}
			// Over RATING_MARGIN of the rating: a warning (reported, wakes nobody); over the rating itself: a violation.
			if (c.amps <= cap.amps + 1e-9) {
				if (c.amps > RATING_MARGIN * cap.amps + 1e-9)
					out.push({
						kind: "connector-current",
						severity: "warn",
						message: `${p.ref} ${p.mpn} carries ${r2(c.amps)} A on ${net} (${c.what}) through ${n} contact${n > 1 ? "s" : ""}: ${Math.round((c.amps / cap.amps) * 100)} % of its ${r2(cap.amps)} A (${cap.how}), over the ${RATING_MARGIN * 100} % a connector should carry for hours: it runs warm; a connector with more contacts or a higher rating has margin`,
						fields: ["parts"],
						affects: ["parts"],
						...(cap.source ? { sources: [{ mpn: p.mpn, field: "ratedA", url: cap.source.url, where: cap.source.where }] } : {}),
					})
				continue
			}
			out.push({
				kind: "connector-current",
				message: `${p.ref} ${p.mpn} carries ${r2(c.amps)} A on ${net} (${c.what}) through ${n} contact${n > 1 ? "s" : ""}, over its ${r2(cap.amps)} A (${cap.how}): a connector rated for it, or more of its contacts on ${net}`,
				fields: ["parts"],
				affects: ["parts"],
				...(cap.source ? { sources: [{ mpn: p.mpn, field: "ratedA", url: cap.source.url, where: cap.source.where }] } : {}),
			})
		}
	}
	return out
}
