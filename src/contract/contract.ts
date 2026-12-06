import { boardAssemblyShapeError } from "../mechanics/assembly.ts"
import { mechanicsShapeError, motionShapeError } from "../mechanics/shape.ts"
import { armShapeError, armTargetsShapeError } from "../arm/shape.ts"
import { cncShapeError, cncTargetsShapeError } from "../cnc/shape.ts"
import { isDeepStrictEqual } from "node:util"
import { linksShapeError } from "./links.ts"
import { caseShapeError } from "./case.ts"
import { connectivityShapeError } from "./connectivity.ts"
import { sizeReasonError } from "./space.ts"
import { CONNECTOR_KIND, FOOTPRINT_NAME, LCSC_NUMBER, NET_NAME, ONE_LINE_TEXT, PART_REF, PIN_NAME, RAIL_NAME, shown } from "./names.ts"
import { costShapeError } from "../tools/cost.ts"
import { ENCLOSURE_MODES, FIELDS, OWNERS, PART_ROLES, SIGNAL_PATTERN, type ContractSnapshot, type ContractValues, type FieldName, type Proposal, type ProposalResult } from "./types.ts"

// A vetted part as the catalog lists it; footprint and pins are optional so a test can give just the MPN.
export interface CatalogEntry {
	role: string
	mpn: string
	lcsc: string | null
	footprint?: string
	pins?: string[]
	// Why the team's part library bans it (parts-search.ts loadCatalog banned "keep"): taken, never offered as an option.
	teamBanned?: string
}

// Single source of truth for the design. Each field has one owning role and a version;
// a write must name the version it was based on, so concurrent writers can't silently overwrite each other.
export class DesignContract {
	private values: Partial<ContractValues> = {}
	private versions = Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<FieldName, number>
	private rev = 0
	private catalog: CatalogEntry[] | null = null
	// Per field, its version before the last amend (a proposal on that version still applies: see propose).
	private amendedFrom: Partial<Record<FieldName, number>> = {}
	// Every revision as it was applied, so diffs between revisions can be shown after the fact.
	private history: ContractSnapshot[] = []
	// Why no change is taken now (the run's revision budget is spent and its builds are finishing), or null.
	private frozen: string | null = null
	freeze(reason: string): void {
		this.frozen = reason
	}
	thaw(): void {
		this.frozen = null
	}

	// With a catalog set, every part must be a catalog part (matched by MPN, case-insensitive), so a model
	// can't keep proposing parts nobody vetted; the refusal lists the catalog's options for that role.
	setCatalog(catalog: CatalogEntry[]): void {
		this.catalog = catalog
	}

	// A catalog part's identity is the catalog's: its MPN spelling, LCSC number, footprint and pin names are
	// filled in from the entry, whatever the agent typed. Hand-typed pin names ("1" for pin1, RXD0 on the module)
	// were the commonest grounding finding in real runs, and each fix rewrote the whole parts list.
	// A team's part library keys (teamPreferred, teamAlternates, teamBanned: the catalog's, for the agents and the library
	// checks, which read the catalog entry) never enter the contract, so never contract.json (S30).
	private canonical<F extends FieldName>(field: F, value: ContractValues[F]): ContractValues[F] {
		if (field !== "parts" || !Array.isArray(value)) return value
		const parts = (value as ContractValues["parts"]).map(withoutTeamKeys)
		if (!this.catalog) return parts as ContractValues[F]
		const catalog = this.catalog
		return parts.map((part) => {
			const same = catalog.filter((c) => c.mpn.toLowerCase() === part.mpn.toLowerCase())
			const entry = same.find((c) => c.role === part.role) ?? same[0]
			if (!entry) return part
			return {
				...part,
				mpn: entry.mpn,
				lcsc: entry.lcsc ?? part.lcsc,
				...(entry.footprint ? { footprint: entry.footprint } : {}),
				...(entry.pins && entry.pins.length > 0 ? { pins: [...entry.pins] } : {}),
			}
		}) as ContractValues[F]
	}

	get revision(): number {
		return this.rev
	}

	get<F extends FieldName>(field: F): ContractValues[F] | undefined {
		const value = this.values[field]
		return value === undefined ? undefined : structuredClone(value)
	}

	version(field: FieldName): number {
		return this.versions[field]
	}

	snapshotAt(revision: number): ContractSnapshot | undefined {
		const s = this.history[revision - 1]
		return s === undefined ? undefined : structuredClone(s)
	}

	// A design continued from an ended run (bringup continue, continue_design): the contract as that run left it, or as
	// it was at an earlier revision. Revisions go on from there; snapshotAt has only this one before them.
	restore(s: ContractSnapshot): void {
		s = structuredClone(s)
		if (Array.isArray(s.values.parts)) s.values.parts = s.values.parts.map(withoutTeamKeys)
		this.values = structuredClone(s.values)
		this.versions = { ...this.versions, ...structuredClone(s.versions) }
		this.rev = s.revision
		this.amendedFrom = {}
		this.history = []
		this.history[s.revision - 1] = structuredClone(s)
	}

	snapshot(): ContractSnapshot {
		return structuredClone({ revision: this.rev, values: this.values, versions: this.versions })
	}

	// Every check on the value itself: its shape, the bench's scope, catalog-only parts, and pins that name the
	// peripheral (not the MCU) with valid signal names. propose refuses what this refuses; change control calls it
	// before holding a change, so an owner is never asked to approve a value the contract would refuse.
	validate<F extends FieldName>(p: Pick<Proposal<F>, "field" | "value" | "by">): string | null {
		const shape = shapeError(p.field, p.value)
		if (shape) return shape
		if (p.by === "bench") {
			const scope = benchScopeError(p.field, this.values.rails, p.value)
			if (scope) return scope
		}
		if (p.field === "parts" && this.catalog) {
			const known = new Set(this.catalog.map((c) => c.mpn.toLowerCase()))
			const unknown = (p.value as ContractValues["parts"]).filter((part) => !known.has(part.mpn.toLowerCase()))
			if (unknown.length > 0) {
				const options = (role: string) =>
					this.catalog!.filter((c) => c.role === role && c.teamBanned === undefined).map((c) => `${c.mpn} (${c.lcsc ?? "no LCSC"})`).join(", ") || "none in the catalog"
				return `only catalog parts are allowed: ${unknown.map((u) => `${u.ref} ${u.mpn} is not in the catalog; options for role ${u.role}: ${options(u.role)}`).join("; ")}`
			}
			// A catalog part written without the pins its entry lists can't be wired, and chip support threw on it (real CNC
			// run 4, 29 Nov 2026: U7, the enable gate, with pins [], halted the architect). Checked after membership, and only
			// against the catalog: a part the catalog lists no pins for is left as written.
			const byMpn = new Map(this.catalog.map((c) => [c.mpn.toLowerCase(), c]))
			const noPins = (p.value as ContractValues["parts"]).filter((part) => part.pins.length === 0 && ((byMpn.get(part.mpn.toLowerCase()) as { pins?: string[] } | undefined)?.pins?.length ?? 0) > 0)
			if (noPins.length) return `every part needs its pins (names, as its catalog entry lists them): ${noPins.map((part) => `${part.ref} (${part.mpn}) has none; its catalog pins are ${((byMpn.get(part.mpn.toLowerCase()) as { pins?: string[] }).pins ?? []).join(", ")}`).join("; ")}`
		}
		if (p.field === "pins") {
			const mcus = new Set((this.values.parts ?? []).filter((part) => part.role === "mcu").map((part) => part.ref))
			const onMcu = (p.value as ContractValues["pins"]).filter((pin) => mcus.has(pin.partRef))
			if (onMcu.length > 0) {
				return `partRef must be the part the GPIO connects to, not the MCU: ${onMcu.map((pin) => `${pin.signal} → ${pin.partRef}`).join(", ")}. Add the peripheral part first if it is missing.`
			}
			const bad = (p.value as ContractValues["pins"]).filter((pin) => !SIGNAL_PATTERN.test(pin.signal)).map((pin) => pin.signal)
			if (bad.length > 0) return `signal names must match ${SIGNAL_PATTERN}: ${bad.join(", ")}`
			// One GPIO, one signal. The same signal on several parts is a shared bus (I2C_SDA to two sensors) and fine; two
			// different signals on one GPIO short them together (a hand edit while paused, 25 Nov 2026, went through).
			const onGpio = new Map<string, Set<string>>()
			for (const pin of p.value as ContractValues["pins"]) {
				if (pin.gpio === undefined || pin.gpio === null) continue
				const k = String(pin.gpio)
				onGpio.set(k, (onGpio.get(k) ?? new Set()).add(pin.signal))
			}
			const clash = [...onGpio].filter(([, s]) => s.size > 1)
			if (clash.length > 0) return `each GPIO carries one signal: ${clash.map(([g, s]) => `GPIO ${g} has ${[...s].join(" and ")}`).join("; ")}. Move one of them to a free GPIO.`
		}
		return null
	}

	propose<F extends FieldName>(p: Proposal<F>): ProposalResult {
		const owner = OWNERS[p.field]
		if (p.by !== owner && p.approvedBy !== owner) {
			return { status: "not-owner", owner }
		}
		if (this.frozen) return { status: "invalid", reason: this.frozen }
		const invalid = this.validate(p)
		if (invalid) return { status: "invalid", reason: invalid }
		p = { ...p, value: this.canonical(p.field, p.value) }
		if (isDeepStrictEqual(this.values[p.field], p.value)) {
			return { status: "unchanged", version: this.versions[p.field] }
		}
		// A field amended along with another change (amend) is not news to whoever read it just before: a proposal on the
		// version from before the amend still applies (the scripted logger re-proposed its connectors on the version it read
		// before its own outline change, and every retry came back stale).
		if (p.baseVersion !== this.versions[p.field] && p.baseVersion !== this.amendedFrom[p.field]) {
			return { status: "stale", current: this.versions[p.field] }
		}
		delete this.amendedFrom[p.field]
		this.values[p.field] = structuredClone(p.value)
		this.versions[p.field]++
		this.rev++
		this.history.push(structuredClone({ revision: this.rev, values: this.values, versions: this.versions }))
		return { status: "applied", version: this.versions[p.field], revision: this.rev }
	}

	// A field a change just applied carries along, written in that same revision (an outline's connectors, 17 Nov 2026:
	// in runs 19 and 19b each outline change cost a second revision for its connectors, 16 of the 40 on board size alone).
	// The same owner, validation and freeze rules as propose; no new revision, so nobody sees the half-done state.
	amend<F extends FieldName>(p: Omit<Proposal<F>, "baseVersion">): ProposalResult {
		const owner = OWNERS[p.field]
		if (p.by !== owner && p.approvedBy !== owner) return { status: "not-owner", owner }
		if (this.frozen) return { status: "invalid", reason: this.frozen }
		if (this.rev === 0) return { status: "invalid", reason: "nothing to amend: no revision yet" }
		const invalid = this.validate({ ...p, baseVersion: this.versions[p.field] } as Proposal<F>)
		if (invalid) return { status: "invalid", reason: invalid }
		const value = this.canonical(p.field, p.value)
		if (isDeepStrictEqual(this.values[p.field], value)) return { status: "unchanged", version: this.versions[p.field] }
		this.values[p.field] = structuredClone(value)
		this.amendedFrom[p.field] ??= this.versions[p.field]
		this.versions[p.field]++
		this.history[this.history.length - 1] = structuredClone({ revision: this.rev, values: this.values, versions: this.versions })
		return { status: "applied", version: this.versions[p.field], revision: this.rev }
	}
}

// A part without its team* keys (S30): every key starting with "team" is a team's part library's, never the design's.
function withoutTeamKeys<P extends object>(part: P): P {
	if (!part || typeof part !== "object" || !Object.keys(part).some((k) => k.startsWith("team"))) return part
	return Object.fromEntries(Object.entries(part).filter(([k]) => !k.startsWith("team"))) as P
}

const CONNECTOR_EDGES = ["left", "right", "top", "bottom"] as const
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v)
const isStr = (v: unknown) => typeof v === "string"
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

// The keys of a rail the bench may write: what it measured, and where the number came from.
const BENCH_RAIL_KEYS = new Set(["averageMa", "averageSource", "measuredRevision"])

// The bench proposes through change control like anyone else, but even an approved bench proposal may only
// write a measurement onto one existing rail: same rails, same order, nothing else changed.
function benchScopeError(field: FieldName, current: ContractValues["rails"] | undefined, value: unknown): string | null {
	if (field !== "rails") return `the bench may only change rails, not ${field}`
	const next = value as ContractValues["rails"]
	if (!current || current.length !== next.length) return "the bench may not add or remove rails"
	const without = (r: object) => Object.fromEntries(Object.entries(r).filter(([k]) => !BENCH_RAIL_KEYS.has(k)))
	const touched = next.filter((r, i) => !isDeepStrictEqual(without(r), without(current[i]))).map((r) => r.name)
	if (touched.length) return `the bench may only change averageMa, averageSource and measuredRevision; it changed other keys of ${touched.join(", ")}`
	const measured = next.filter((r, i) => !isDeepStrictEqual(r, current[i])).map((r) => r.name)
	return measured.length > 1 ? `the bench measures one rail at a time; it changed ${measured.join(", ")}` : null
}

// Rejects values a model got structurally wrong, so a bad shape never reaches the checkers and builders.
export function shapeError(field: FieldName, value: unknown): string | null {
	const list = (check: (x: Record<string, unknown>) => boolean, what: string) =>
		Array.isArray(value) && value.every((x) => obj(x) && check(x)) ? null : `${field} must be an array of ${what}`
	switch (field) {
		case "requirements": {
			if (!(obj(value) && isStr(value.summary) && Array.isArray(value.peripherals))) return "requirements must be {summary, peripherals[], batteryLifeDays}"
			if (value.batteryMah !== undefined && !(isNum(value.batteryMah) && (value.batteryMah as number) > 0)) return "requirements.batteryMah must be a positive number of mAh"
			if (value.historyDays !== undefined && !(Number.isInteger(value.historyDays) && (value.historyDays as number) >= 1)) return "requirements.historyDays must be a whole number of days, at least 1"
			if (value.usbWake !== undefined && typeof value.usbWake !== "boolean") return "requirements.usbWake must be true or false"
			if (value.testPads !== undefined && typeof value.testPads !== "boolean") return "requirements.testPads must be true or false"
			if (value.debugPort !== undefined && typeof value.debugPort !== "boolean") return "requirements.debugPort must be true or false"
			if (value.budgetUsd !== undefined && !(isNum(value.budgetUsd) && (value.budgetUsd as number) > 0)) return "requirements.budgetUsd must be a positive number of US dollars (the most the bought parts may cost)"
			const z = value.size as Record<string, unknown> | undefined
			if (z !== undefined && !(obj(z) && isNum(z.widthMm) && isNum(z.heightMm) && (z.widthMm as number) > 0 && (z.heightMm as number) > 0 && typeof z.exact === "boolean"))
				return "requirements.size must be {widthMm, heightMm, exact: true|false}: exact only when the engineer needs that very size (an existing housing, a chassis); \"about\" or \"at most\" is a limit (exact false)"
			if (value.enclosure !== undefined && !(ENCLOSURE_MODES as readonly unknown[]).includes(value.enclosure)) return `requirements.enclosure must be one of ${ENCLOSURE_MODES.map((m) => `"${m}"`).join(", ")}`
			const d = value.dutyCycle
			if (d === undefined) return null
			const ok = obj(d) && isNum(d.activeMs) && isNum(d.periodS) && isNum(d.sleepUa) && (d.activeMs as number) > 0 && (d.periodS as number) > 0 && (d.sleepUa as number) >= 0
			return ok && (d.activeMs as number) <= (d.periodS as number) * 1000
				? null
				: "requirements.dutyCycle must be {activeMs > 0, periodS > 0, sleepUa >= 0} with activeMs no longer than the period"
		}
		case "outline":
			if (!(obj(value) && isNum(value.widthMm) && isNum(value.heightMm) && isNum(value.thicknessMm))) return "outline must be {widthMm, heightMm, thicknessMm} numbers, optional sizeReason"
			return sizeReasonError(value.sizeReason)
		case "connectors": {
			const shape = list((x) => isStr(x.ref) && isStr(x.edge) && isNum(x.offsetMm) && isNum(x.widthMm) && isNum(x.heightMm), "{ref, kind, edge, offsetMm, widthMm, heightMm}")
			if (shape) return shape
			// Every builder places a connector by its edge; an edge outside these four has no position at all.
			const badEdge = (value as { ref: string; edge: string }[]).filter((c) => !CONNECTOR_EDGES.includes(c.edge as never))
			if (badEdge.length) return `connector edge must be one of ${CONNECTOR_EDGES.map((e) => `"${e}"`).join(", ")}: ${badEdge.map((c) => `${shown(c.ref)} has ${shown(c.edge)}`).join(", ")}`
			const badRef = (value as { ref: string }[]).filter((c) => !PART_REF.test(c.ref))
			if (badRef.length) return `connector ref must be a reference designator (capitals, digits and _, e.g. J1): ${badRef.map((c) => shown(c.ref)).join(", ")}`
			const badKind = (value as { ref: string; kind?: unknown }[]).filter((c) => !(typeof c.kind === "string" && CONNECTOR_KIND.test(c.kind)))
			return badKind.length ? `connector kind must be lower-case letters, digits and - (e.g. "usb-c", "header"): ${badKind.map((c) => `${shown(c.ref)} has ${shown(c.kind)}`).join(", ")}` : null
		}
		case "rails": {
			const shape = list((x) => isStr(x.name) && isNum(x.voltageV) && isNum(x.regulatorMaxMa) && isNum(x.loadMa), "{name, voltageV, regulatorMaxMa, loadMa, averageMa?}")
			if (shape) return shape
			// A rail's name is a net name in every generated file (S41).
			const badName = (value as { name: string }[]).filter((r) => !RAIL_NAME.test(r.name))
			if (badName.length) return `rail name must be letters, digits and _ + . - (at most 32), e.g. 3V3 or VBAT: ${badName.map((r) => shown(r.name)).join(", ")}`
			const bad = (value as Record<string, unknown>[]).filter((r) => r.averageMa !== undefined && !(isNum(r.averageMa) && (r.averageMa as number) >= 0 && (r.averageMa as number) <= (r.loadMa as number)))
			if (bad.length) return `rail averageMa must be a number from 0 to the rail's loadMa (the peak); got ${bad.map((r) => `${r.name}: ${JSON.stringify(r.averageMa)}`).join(", ")}`
			const source = (value as Record<string, unknown>[]).filter(
				(r) => (r.averageSource !== undefined && r.averageSource !== "estimated" && r.averageSource !== "measured") || (r.measuredRevision !== undefined && !(Number.isInteger(r.measuredRevision) && (r.measuredRevision as number) >= 0)),
			)
			return source.length ? `rail averageSource must be "estimated" or "measured", and measuredRevision a revision number; got ${source.map((r) => r.name).join(", ")}` : null
		}
		case "parts": {
			const shape = list((x) => isStr(x.ref) && isStr(x.role) && isStr(x.mpn) && Array.isArray(x.pins), "{ref, role, mpn, lcsc, footprint, pins[]}")
			if (shape) return shape
			// A part's ref is a reference designator (U1, JD1): it names the part in every generated file (S37 review I1).
			const badRef = (value as { ref: string }[]).filter((p) => !PART_REF.test(p.ref))
			if (badRef.length) return `part ref must be a reference designator (capitals, digits and _, e.g. U1): ${badRef.map((p) => shown(p.ref)).join(", ")}`
			// Part numbers, values, footprints and LCSC numbers land in generated files: one printable line each (S41).
			const badText = (value as { ref: string; mpn: string; value?: unknown; footprint?: unknown; lcsc?: unknown }[]).filter(
				(p) => !ONE_LINE_TEXT.test(p.mpn) || (p.value !== undefined && !(typeof p.value === "string" && ONE_LINE_TEXT.test(p.value))) || (p.footprint !== undefined && !(typeof p.footprint === "string" && FOOTPRINT_NAME.test(p.footprint))) || (p.lcsc !== undefined && p.lcsc !== null && !(typeof p.lcsc === "string" && LCSC_NUMBER.test(p.lcsc))),
			)
			if (badText.length) return `part mpn and value must be one printable line (at most 160 characters), footprint one line with no space, quote or backslash, lcsc letters and digits: ${badText.map((p) => p.ref).join(", ")}`
			const badPin = (value as { ref: string; pins: unknown[] }[]).filter((p) => !p.pins.every((x) => typeof x === "string" && PIN_NAME.test(x)))
			if (badPin.length) return `part pin names are letters, digits and _ + . / - (at most 32): ${badPin.map((p) => p.ref).join(", ")}`
			const noReason = (value as { ref: string; reason?: unknown }[]).filter((p) => p.reason !== undefined && typeof p.reason !== "string")
			if (noReason.length) return `part reason must be a string: ${noReason.map((p) => p.ref).join(", ")}`
			const badNets = (value as { ref: string; nets?: unknown }[]).filter((p) => p.nets !== undefined && !(obj(p.nets) && Object.entries(p.nets).every(([pin, net]) => PIN_NAME.test(pin) && typeof net === "string" && NET_NAME.test(net))))
			if (badNets.length) return `part nets must map a pin to a rail name or "GND", e.g. { "2": "5V", "6": "GND" }: ${badNets.map((p) => p.ref).join(", ")}`
			const bad = (value as { ref: string; role: string }[]).filter((p) => !(PART_ROLES as readonly string[]).includes(p.role))
			return bad.length ? `part role must be one of ${PART_ROLES.join(", ")}; got ${bad.map((p) => `${p.ref}: "${p.role}"`).join(", ")}` : null
		}
		case "pins": {
			const shape = list((x) => isStr(x.signal) && isNum(x.gpio) && isStr(x.partRef) && isStr(x.partPin), "{signal, gpio, partRef, partPin}")
			if (shape) return shape
			// The patterns a live proposal holds them to, here too, so a contract read from disk meets them (S37 review I1).
			const bad = (value as { signal: string; partRef: string; partPin: string }[]).filter((p) => !SIGNAL_PATTERN.test(p.signal) || !PART_REF.test(p.partRef) || !PIN_NAME.test(p.partPin))
			return bad.length ? `signal names must match ${SIGNAL_PATTERN}, partRef be a reference designator and partPin a pin name: ${bad.map((p) => `${shown(p.signal)} on ${shown(p.partRef)}.${shown(p.partPin)}`).join(", ")}` : null
		}
		case "model": {
			const shape = 'model must be {task, sensor: "microphone"|"motion"|"camera", sampleRateHz, windowMs, channels, weightsKb, arenaKb, runtime, quantization: "int8"|"float32", listening: "always"|"on-wake"}, numbers positive'
			if (!obj(value)) return shape
			const ok =
				isStr(value.task) &&
				["microphone", "motion", "camera"].includes(value.sensor as string) &&
				["sampleRateHz", "windowMs", "channels", "weightsKb", "arenaKb"].every((k) => isNum(value[k]) && (value[k] as number) > 0) &&
				isStr(value.runtime) &&
				["int8", "float32"].includes(value.quantization as string) &&
				["always", "on-wake"].includes(value.listening as string)
			if (!ok) return shape
			const d = value.data
			if (d === undefined) return null
			return obj(d) && ["recorded", "needed"].includes(d.status as string) && isNum(d.revision) && isStr(d.pathHash) && obj(d.path)
				? null
				: `model.data must be {status: "recorded"|"needed", revision, pathHash, path}: the sensor path the training data was (or must be) recorded on`
		}
		case "test": {
			const shape = "test must be {points: net names (contract signals and GND, 3V3, VBUS, VBAT), awakeMaxMa, sleepMaxUa}, limits positive"
			if (!obj(value)) return shape
			const ok = Array.isArray(value.points) && value.points.length > 0 && value.points.every((x) => typeof x === "string" && NET_NAME.test(x)) && new Set(value.points).size === value.points.length && isNum(value.awakeMaxMa) && (value.awakeMaxMa as number) > 0 && isNum(value.sleepMaxUa) && (value.sleepMaxUa as number) > 0
			return ok ? null : shape
		}
		case "case":
			return caseShapeError(value)
		case "connectivity":
			return connectivityShapeError(value)
		case "links":
			return linksShapeError(value)
		case "motion":
			return motionShapeError(value)
		case "mechanics":
			return mechanicsShapeError(value)
		case "assembly":
			return boardAssemblyShapeError(value)
		case "armTargets":
			return armTargetsShapeError(value)
		case "arm":
			return armShapeError(value)
		case "cncTargets":
			return cncTargetsShapeError(value)
		case "cnc":
			return cncShapeError(value)
		case "cost":
			return costShapeError(value)
		case "behavior": {
			const shape = 'behavior must be exactly {blinkMs, tiltBlinkMs, tiltDeg}: numbers, blinkMs > 0, tiltBlinkMs > 0, tiltDeg from 0 to 90, e.g. {"blinkMs":1000,"tiltBlinkMs":200,"tiltDeg":20}. It sets only the status LED blink period and the tilt threshold'
			if (!obj(value)) return shape
			const extra = Object.keys(value).filter((k) => !["blinkMs", "tiltBlinkMs", "tiltDeg"].includes(k))
			if (extra.length > 0) return `${shape}; it has no ${extra.join(", ")}`
			const ok = isNum(value.blinkMs) && isNum(value.tiltBlinkMs) && isNum(value.tiltDeg)
			return ok && (value.blinkMs as number) > 0 && (value.tiltBlinkMs as number) > 0 && (value.tiltDeg as number) >= 0 && (value.tiltDeg as number) <= 90 ? null : shape
		}
	}
}
