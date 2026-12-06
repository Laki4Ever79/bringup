// A switching regulator's own capacitors out of reach on the board's layout: a violation, not a trace length (lead-2,
// 2 Dec 2026: "an electrical fault (noise, ringing, a regulator that may not start), not a style issue"). The layout is
// the one the board is built from (layoutBoard: the first, the local move, the far capacitors' chips by their pads, then
// the layers and plane-pieces judge); a capacitor still far there has no layout that keeps it near, so the board needs
// room (a bigger outline, with its listed reason per the space rule) or another layer.
import type { ContractSnapshot } from "./types.ts"
import type { Violation } from "./consistency.ts"
import { CAP_REACH_MARGIN_MM, layoutBoard, reachesOn } from "../codegen/circuit.ts"

// The regulators' roles, and the pins whose capacitor carries the switching current or sets the loop: the bootstrap
// (BOOT, BST, CB), the switch node (SW, LX, PH) and the compensation (COMP).
const SWITCHER_ROLES = new Set(["buck", "boost", "servo-supply"])
const SWITCHING_PIN = /^(BOOT|BST|CB|SW|LX|PH|COMP)(_\d+)?$/

export function switchingCapsFar(c: ContractSnapshot): Violation[] {
	const parts = c.values.parts ?? []
	if (!c.values.outline || !parts.some((p) => SWITCHER_ROLES.has(p.role ?? ""))) return []
	const role = new Map(parts.map((p) => [p.ref, p.role ?? ""]))
	let far
	try {
		far = reachesOn(c, layoutBoard(c).parts).filter((r) => r.straightMm > r.bound + CAP_REACH_MARGIN_MM)
	} catch {
		return [] // a contract the placer can't lay out: other checks say why
	}
	const byCap = new Map<string, { chip: string; pins: string[]; mm: number; bound: number }>()
	for (const r of far) {
		const m = /^\.(\S+) > \.(\S+)$/.exec(r.to)
		if (!m || !SWITCHER_ROLES.has(role.get(m[1]) ?? "") || !SWITCHING_PIN.test(m[2])) continue
		const e = byCap.get(r.cap) ?? { chip: m[1], pins: [], mm: 0, bound: r.bound }
		if (!e.pins.includes(m[2])) e.pins.push(m[2])
		e.mm = Math.max(e.mm, r.straightMm)
		byCap.set(r.cap, e)
	}
	return [...byCap].map(([cap, e]) => ({
		kind: "switching-cap-far" as const,
		message: `${cap} (${e.chip}'s ${e.pins.join("–")} capacitor) is ${e.mm.toFixed(1)} mm from its pin on the board's layout, past its ${e.bound} mm reach: a switching regulator's capacitor far from its chip rings and may keep it from starting. Give the board room (a larger outline, with the reason listed) or another layer, so it sits beside ${e.chip}`,
		fields: ["outline"],
		affects: ["architect"],
	}))
}
