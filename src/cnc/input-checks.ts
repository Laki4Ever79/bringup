// A machine's input and branch protection (BRI-145; lead-6's printer-safety review of d3e05155 and the rule lead-2 and
// lead-6 agreed, 5 Dec 2026), for every machine with a brick or an enclosed supply. Every finding holds the design:
// an honest "held" beats a quiet pass (lead-2).
//
// The supply limits itself: its overload protection (the maker's datasheet, catalog powerBricks overloadPct) lets it
// deliver up to amps × the range's MAXIMUM % continuously; hiccup only starts above that (lead-6: size for it as a
// continuous current, from the datasheet's range only, never a measured sample). A fuse that opens below the supply's
// minimum limit can't also carry the machine's normal draw on these bricks (GST280A: ≥ 15.56 A against 12.25 A;
// GST160A: ≥ 8.9 A against 7.0 A), so the input is judged like this:
//   - the supply: in the catalog, with its overload range; its own plug or adapter rated for its sustained limit (the
//     GST160A's P1M adapter, 7.5 A max, under its 10 A);
//   - the input connector (isBrickJack): present (lead-6's I2), rated at least the sustained limit and the input fuse,
//     and the worst normal draw within the plugs' RATING_MARGIN;
//   - the input fuse (role input-fuse), required on top (lead-2: users swap bricks; a bigger supply with no hiccup
//     limit, or a brick whose limiter fails, meets only the fuse): time-lag (the bulk capacitors' inrush), carrying the
//     worst normal draw at FUSE_DERATE of its rating, no more than FUSE_OVER_LIMIT × the sustained limit, at most the
//     connector's rating, rated 1.25 × the input's volts DC, its breaking capacity stated; in series (lead-6's I1): its
//     IN on the connector's VIN net, its OUT on the machine's supply rail, and the two nets apart, so everything the
//     board puts on the supply rail (TVS, bulk capacitors, switches) sits behind it.
//   - each branch to a thin-wire plug (the hotend's, the fans'; PS2): its plus net fed through a fuse (role
//     branch-fuse) no larger than the plug's contact rating, carrying its draw at FUSE_DERATE.
// Not judged here: the board's supply copper for the sustained limit and the fuse (BRI-145 step 3, a board change),
// the fuse's pre-arcing current against the copper and connector for its clearing time (lead-6 audits each pairing),
// and the generated netlist's own order (the contract's nets are judged; codegen puts the TVS and bulk capacitors on
// the supply rail by name).
import type { ContractValues, Part } from "../contract/types.ts"
import type { MechViolation } from "../mechanics/checks.ts"
import { brickPick, supplyOf, sustainedA, type MechCatalog, type PlugFamily } from "../mechanics/catalog.ts"
import { heaterSupplyRail, isBrickJack, motorSupplyRail, switchedRail } from "./board.ts"
import { isPrint, type PrintSpec } from "./types.ts"
import { motorsPeakA } from "../codegen/circuit.ts"
import { RATING_MARGIN } from "./print-checks.ts"

export const INPUT_FUSE_ROLE = "input-fuse"
export const BRANCH_FUSE_ROLE = "branch-fuse"
// A fuse's continuous current as a share of its rating (lead-6: about 75 %).
export const FUSE_DERATE = 0.75
// Its DC voltage rating over the input's (lead-6: "24 V with margin"; 32 V fuses on a 24 V brick).
export const FUSE_VOLT_MARGIN = 1.25
// "Just above" the supply's sustained limit (lead-2): the input fuse at most this times it, so the copper sized for the
// fuse stays near what the supply itself can push.
export const FUSE_OVER_LIMIT = 1.5

// resettable: a PTC entered by its hold current (ratedA); it trips at tripA, about twice that, and lets up to tripA flow
// for a long time, so a PTC is judged against a contact by its trip current (lead-6's J3).
type Entry = { mpn: string; ratedA?: number; ratedDcV?: number; breakingA?: number; timeLag?: boolean; resettable?: boolean; tripA?: number }
const round = (x: number) => Math.round(x * 100) / 100
const netOf = (p: Part, pin: string) => p.nets?.[pin]?.replace(/^@/, "")

// The heaters and motors at their peak together, A (a printer), before the supply's cap; null for a mill.
export function peakLoadA(values: Partial<ContractValues>): number | null {
	const m = values.cnc
	if (!m?.input || !isPrint(m)) return null
	const p = m as PrintSpec
	return p.hotend.watts / m.input.volts + p.bed.watts / p.bed.volts + (motorsPeakA({ values } as never) ?? 0)
}
// The worst current the machine draws in normal use, A: a printer's peak load, at most the supply's rating; a mill (its
// spindle's current isn't on record), the supply's rating.
export function worstDrawA(values: Partial<ContractValues>): number | null {
	const m = values.cnc
	if (!m?.input) return null
	const peak = peakLoadA(values)
	return peak === null ? m.input.amps : Math.min(m.input.amps, peak)
}
export function inputChecks(values: Partial<ContractValues>, cat?: { mech?: MechCatalog; boardParts?: unknown } | null): MechViolation[] {
	const m = values.cnc
	if (!m?.input || !values.parts) return []
	const catalog = (cat?.boardParts ?? []) as Entry[]
	const entryOf = (x: Part) => catalog.find((e) => e.mpn === x.mpn)
	const out: MechViolation[] = []
	const hold = (message: string) => out.push({ kind: "cnc-supply", message: `input protection: ${message}`, fields: ["parts"], affects: ["parts"] })
	const branch = (message: string) => out.push({ kind: "cnc-supply", message: `branch protection: ${message}`, fields: ["parts"], affects: ["parts"] })
	const draw = worstDrawA(values)!
	const peak = peakLoadA(values)
	if (peak !== null && peak > m.input.amps) out.push({ kind: "cnc-supply", message: `input protection: the heaters and motors at their peak together draw ${round(peak)} A, over the supply's ${m.input.amps} A rating; the supply's overload protection is what limits them (warning)`, fields: ["cnc"], affects: [], severity: "warn" })

	// The supply and its limit.
	const jackEntry = (() => {
		const j = values.parts.find(isBrickJack)
		return j ? (catalog.find((e) => e.mpn === j.mpn) as (Entry & PlugFamily) | undefined) : undefined
	})()
	// The brick the parts list buys (brickPick, by the connector's plug); else the plug-blind pick, so a plug that
	// doesn't mate is named below rather than as a missing supply.
	const supply = brickPick(m.input, cat?.mech, jackEntry ? { plugMm: jackEntry.plugMm, mates: jackEntry.mates } : null) ?? supplyOf(m.input, cat?.mech)
	const named = `the ${m.input.volts} V ${m.input.amps} A ${m.input.kind === "enclosed-psu" ? "supply" : "brick"}`
	const limit = supply ? sustainedA(supply) : null
	if (!supply) hold(`${named} isn't in catalog/mechanics.json (powerBricks), so its overload limit is unknown: add it with the datasheet's overload range (overloadPct)`)
	else if (limit === null) hold(`${supply.mpn} has no overload range on record (overloadPct, from its datasheet): what it can push into the board continuously is unknown`)
	else if (supply.plugMaxA !== undefined && supply.plugMaxA < limit) hold(`${supply.mpn}'s own plug is rated ${supply.plugMaxA} A, under the ${round(limit)} A it delivers continuously (${supply.amps} A × ${supply.overloadPct![1]} %, its overload limit): a supply whose plug carries its limit, or one with a lower limit`)

	// The input connector.
	const jack = values.parts.find(isBrickJack)
	// The supply's plug must mate with it (lead-6, 6 Dec 2026): both sides' family on record (mates, else a barrel's
	// diameters, else screw terminals) and the same; either missing holds.
	if (supply && jack) {
		const je = catalog.find((e) => e.mpn === jack.mpn) as (Entry & { mates?: string; plugMm?: number[]; terminal?: string }) | undefined
		const family = (x: { mates?: string; plugMm?: number[] } | undefined, screw: boolean) => (x?.mates ?? (x?.plugMm ? `barrel ${x.plugMm.join(" x ")} mm` : screw ? "screw terminals" : undefined))
		const plug = family(supply, supply.terminals === "screw"), socket = family(je, je?.terminal === "screw")
		if (!plug || !socket) hold(`can't tell whether ${supply.mpn}'s plug mates the input connector ${jack.ref} (${jack.mpn}): ${!plug ? "the supply's" : "the connector's"} plug family isn't in the catalog (mates, plugMm or screw terminals, from its datasheet)`)
		else if (plug !== socket) hold(`${supply.mpn}'s plug (${plug}) doesn't mate the input connector ${jack.ref} (${jack.mpn}, ${socket}): a connector that takes that plug, or a supply whose plug it takes`)
		// A barrel's dimensions each from a maker's document or only a listing (plugMmFrom [outer, pin]): the pin decides
		// a loose, arcing fit, so a listing-only pin holds; a listing-only outer diameter is said once (lead-6).
		else if (!supply.mates && supply.plugMm && je?.plugMm) {
			// Both sides (lead-6's N4): the connector's and the brick's own plug, each dimension by its source.
			const sides = [
				{ who: `the input connector ${jack.ref} (${jack.mpn})`, mm: je.plugMm, from: (je as { plugMmFrom?: string[] }).plugMmFrom ?? ["listing", "listing"] },
				{ who: `${supply.mpn}'s plug`, mm: supply.plugMm, from: supply.plugMmFrom ?? ["listing", "listing"] },
			]
			for (const s of sides) {
				if (s.from[1] !== "maker") hold(`${s.who}: its ${s.mm[1]} mm pin size isn't from a maker's document: a pin and plug that don't match seat loosely and arc; cite the maker's drawing (plugMmFrom)`)
				else if (s.from[0] !== "maker") out.push({ kind: "cnc-supply", message: `input protection: ${s.who} is a ${s.mm.join(" x ")} mm barrel: its ${s.mm[1]} mm pin from the maker's drawing, its ${s.mm[0]} mm outer diameter from a distributor listing only (warning)`, fields: ["parts"], affects: [], severity: "warn" })
			}
		}
	}
	const fuse = values.parts.find((p) => p.role === INPUT_FUSE_ROLE)
	const fe = fuse ? entryOf(fuse) : undefined
	const jackA = jack ? entryOf(jack)?.ratedA : undefined
	if (!jack) hold(`the machine has an input (${named}) but no input connector (a connector with a VIN pin): nothing to judge the input by`)
	else if (jackA === undefined) hold(`the input connector ${jack.ref} (${jack.mpn}) has no current rating (ratedA) in catalog/parts.json: add the datasheet's figure`)
	else {
		const need = Math.max(limit ?? m.input.amps, fe?.ratedA ?? 0)
		const why = fe?.ratedA !== undefined && fe.ratedA > (limit ?? m.input.amps) ? `the input fuse's ${fe.ratedA} A, the most it lets through indefinitely` : limit !== null ? `the ${round(limit)} A ${named} delivers continuously (its overload limit, ${supply!.overloadPct![1]} %)` : `${named}'s ${m.input.amps} A`
		if (jackA < need) hold(`the input connector ${jack.ref} (${jack.mpn}) is rated ${jackA} A, under ${why}: a connector rated ${round(need)} A or more`)
		if (draw > RATING_MARGIN * jackA) hold(`the input connector ${jack.ref} (${jack.mpn}, ${jackA} A) carries the machine's worst normal draw of ${round(draw)} A, over ${RATING_MARGIN * 100} % of its rating (${round(RATING_MARGIN * jackA)} A), the margin every plug gets: a connector rated ${round(draw / RATING_MARGIN)} A or more`)
	}

	// The input fuse, required on top of the supply's own limit.
	const want = `time-lag, rated at least ${round(draw / FUSE_DERATE)} A (the worst normal draw, ${round(draw)} A, at ${FUSE_DERATE * 100} % of its rating)${limit !== null ? ` and at most ${round(FUSE_OVER_LIMIT * limit)} A (just above the supply's ${round(limit)} A sustained limit)` : ""}${jackA !== undefined ? `, no more than the connector's ${jackA} A` : ""}, ${round(m.input.volts * FUSE_VOLT_MARGIN)} V DC or more, its breaking capacity stated`
	if (!fuse) hold(`the machine's input has no fuse. The supply's own overload limit protects the board only while it is that supply and its limiter works: users swap bricks. Add a fuse (role ${INPUT_FUSE_ROLE}) right behind the input connector, ahead of its TVS and bulk capacitor: ${want}`)
	else {
		const name = `the input fuse ${fuse.ref} (${fuse.mpn})`
		const missing = [fe?.ratedA === undefined && "current rating (ratedA)", fe?.ratedDcV === undefined && "DC voltage rating (ratedDcV)", fe?.breakingA === undefined && "breaking capacity (breakingA)", fe?.timeLag === undefined && "speed (timeLag)"].filter(Boolean)
		if (missing.length) hold(`${name} has no ${missing.join(", ")} in catalog/parts.json: add the datasheet's figures`)
		if (fe?.resettable) hold(`${name} is resettable: an input fuse must open and stay open (a PTC lets its trip current flow for a long time, lead-6's J3); a one-time time-lag fuse`)
		if (fe?.timeLag === false) hold(`${name} is fast-acting: the bulk capacitors' inrush at plug-in can open it; a time-lag fuse (${want})`)
		if (fe?.ratedA !== undefined) {
			if (draw > FUSE_DERATE * fe.ratedA) hold(`${name}, ${fe.ratedA} A, carries ${FUSE_DERATE * 100} % of its rating continuously (${round(FUSE_DERATE * fe.ratedA)} A), under the machine's worst normal draw of ${round(draw)} A: ${want}`)
			if (limit !== null && fe.ratedA > FUSE_OVER_LIMIT * limit) hold(`${name}, ${fe.ratedA} A, is over ${FUSE_OVER_LIMIT} × the supply's ${round(limit)} A sustained limit: the board's copper and connector would have to carry it. ${want}`)
		}
		// Its breaking capacity against what the supply can push into a short (lead-6's J4): the brick's short-circuit
		// current when its datasheet gives one, else its sustained limit (hiccup bounds it above that). The bulk
		// capacitors' discharge pulse adds to it and needs their ESR: lead-6 audits each pairing.
		const shortA = supply?.shortCircuitA ?? limit
		if (fe?.breakingA !== undefined && shortA !== null && fe.breakingA < shortA) hold(`${name} breaks ${fe.breakingA} A, under the ${round(shortA)} A ${supply?.shortCircuitA !== undefined ? "short-circuit current" : "sustained limit"} of ${supply!.mpn}: a fuse whose breaking capacity is at least that`)
		if (fe?.ratedDcV !== undefined && fe.ratedDcV < m.input.volts * FUSE_VOLT_MARGIN) hold(`${name} is rated ${fe.ratedDcV} V DC, under ${round(m.input.volts * FUSE_VOLT_MARGIN)} V (${named}'s volts with a ${round((FUSE_VOLT_MARGIN - 1) * 100)} % margin)`)
		// In series, first (lead-6's I1): a part tagged input-fuse on another branch protects nothing.
		const vin = jack ? [...new Set(jack.pins.filter((p) => /^VIN/.test(p)).map((p) => netOf(jack, p)))] : []
		const rail = motorSupplyRail({ values } as never)
		const fin = netOf(fuse, "IN"), fout = netOf(fuse, "OUT")
		// No supply rail to judge its OUT by (lead-6's J2): held, not passed.
		if (!rail) hold(`${name} can't be judged in series: the machine has no supply rail at ${m.input.volts} V in its rails`)
		else if (jack && (vin.length !== 1 || fin !== vin[0] || !fout || fout === fin || fout !== rail))
			hold(`${name} isn't in series right behind the input connector: its IN must be on ${jack.ref}'s VIN net alone (now ${vin.join(", ") || "none"}; the fuse's IN on ${fin ?? "nothing"}) and its OUT on the machine's supply rail ${rail} (now ${fout ?? "nothing"}), the two nets apart, so the TVS, bulk capacitors and switches on the rail sit behind it`)
		// Nothing else on the VIN net (lead-6's J1): a part wired straight to it bypasses a fuse placed right.
		else if (jack && vin.length === 1) {
			const bypass = values.parts.filter((p) => p !== jack && p.pins.some((pin) => netOf(p, pin) === vin[0] && !(p === fuse && pin === "IN"))).map((p) => p.ref)
			if (bypass.length) hold(`${bypass.join(", ")} ${bypass.length > 1 ? "are" : "is"} on ${jack.ref}'s VIN net ${vin[0]}, ahead of the input fuse ${fuse.ref}: only the connector and the fuse's IN belong there; move ${bypass.length > 1 ? "them" : "it"} to the supply rail ${rail}, behind the fuse`)
		}
	}

	// The thin-wire branches (PS2): the hotend's plug and the fans', each fed through its own fuse.
	const plugs = values.parts.filter((p) => p.role === "hotend-plug" || p.role === "fan")
	const byNet = new Map<string, Part[]>()
	for (const p of plugs) {
		const n = netOf(p, "POS")
		if (n) byNet.set(n, [...(byNet.get(n) ?? []), p])
	}
	for (const [net, on] of byNet) {
		const refs = on.map((p) => `${p.ref} (${p.mpn})`).join(", ")
		const contactA = Math.min(...on.map((p) => entryOf(p)?.ratedA ?? Infinity))
		const hot = on.find((p) => p.role === "hotend-plug")
		const loadA = hot && isPrint(m) ? (m as PrintSpec).hotend.watts / m.input.volts : 0
		const bf = values.parts.find((p) => p.role === BRANCH_FUSE_ROLE && netOf(p, "OUT") === net && netOf(p, "IN") !== net)
		// Its IN on a supply rail at the input's volts (lead-6's J4 and N1): the motor supply and its switched rails, not a
		// logic rail (a 3V3 or 5V feed isn't what these plugs run on).
		const snap = { values } as never
		const supplies = new Set([motorSupplyRail(snap), switchedRail(snap), heaterSupplyRail(snap)].filter(Boolean))
		const size = `no larger than ${Number.isFinite(contactA) ? `the plug's ${contactA} A contact` : "the plug's contact rating"}${loadA ? ` and at least ${round(loadA / FUSE_DERATE)} A (${round(loadA)} A at ${FUSE_DERATE * 100} %)` : ""}, ${round(m.input.volts * FUSE_VOLT_MARGIN)} V DC or more`
		if (!Number.isFinite(contactA)) branch(`${refs} on ${net} has no current rating (ratedA) in catalog/parts.json: add the datasheet's figure`)
		if (!bf) {
			branch(`${refs} on ${net}: a thin-wire plug fed with no fuse of its own; a lead shorted to the frame draws what the supply gives, past its contact's rating. Feed ${net} through a fuse (role ${BRANCH_FUSE_ROLE}, its OUT on ${net}): ${size}`)
			continue
		}
		const be = entryOf(bf)
		const name = `the branch fuse ${bf.ref} (${bf.mpn}) on ${net}`
		// Nothing else bridges a supply rail onto the fused net (lead-6's N2, the branch's J1): a jumper, a second fuse or a
		// switch there bypasses the fuse.
		const bridge = values.parts.filter((p) => p !== bf && !on.includes(p) && p.pins.some((pin) => netOf(p, pin) === net) && p.pins.some((pin) => supplies.has(netOf(p, pin)!))).map((p) => p.ref)
		if (bridge.length) branch(`${bridge.join(", ")} ${bridge.length > 1 ? "bridge" : "bridges"} a supply rail onto ${net}, around the branch fuse ${bf.ref}: only the fuse may feed it`)
		const bin = netOf(bf, "IN")
		if (!bin || !supplies.has(bin)) branch(`${name} takes its IN from ${bin ?? "nothing"}, not a supply rail (${[...supplies].join(", ")})`)
		if (be?.ratedA === undefined || be.ratedDcV === undefined || (be.resettable && be.tripA === undefined)) branch(`${name} has no ${be?.ratedA === undefined ? "current rating (ratedA)" : be.ratedDcV === undefined ? "DC voltage rating (ratedDcV)" : "trip current (tripA), a resettable fuse's"} in catalog/parts.json: add the datasheet's figures`)
		else {
			// A PTC lets up to its trip current flow for a long time (lead-6's J3): that, not its hold current, against the contact.
			const passA = be.resettable ? be.tripA! : be.ratedA
			if (passA > contactA) branch(`${name} ${be.resettable ? `trips at ${passA} A (a resettable fuse, held ${be.ratedA} A)` : `is rated ${passA} A`}, over ${refs}'s ${contactA} A contact: ${size}${be.resettable ? ", its trip current included" : ""}`)
			if (loadA > FUSE_DERATE * be.ratedA) branch(`${name} is rated ${be.ratedA} A: at ${FUSE_DERATE * 100} % it carries ${round(FUSE_DERATE * be.ratedA)} A, under the hotend's ${round(loadA)} A: ${size}`)
			if (be.ratedDcV < m.input.volts * FUSE_VOLT_MARGIN) branch(`${name} is rated ${be.ratedDcV} V DC, under ${round(m.input.volts * FUSE_VOLT_MARGIN)} V`)
		}
	}
	return out
}

// One of these checks' findings (tests that judge something else set them aside: test/input-checks.test.ts judges them).
export const isInputHold = (v: { message: string }) => /^(input|branch) protection: /.test(v.message)
