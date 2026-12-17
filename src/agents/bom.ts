import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createHuman, type Human } from "@mozaik-ai/core"
import { isEvent } from "../events.ts"
import { state } from "../runtime.ts"
import { when } from "../change-control.ts"
import { loadCatalog, notOrderable, searchParts } from "../tools/parts-search.ts"
import type { Library } from "../parts-library/library.ts"
import { alternativesFor, orderReadiness, sourcesFor, stockSuggestion, swapEffects, type Alternative, type Readiness, type Source, type StockSuggestion } from "../tools/sourcing.ts"
import { sensorDriver } from "../codegen/firmware.ts"
import { checkRobotParts, robotPartLines, robotPartNotes, type RobotParts } from "../tools/robot-parts.ts"

export interface BomItem {
	ref: string
	role: string
	mpn: string
	lcsc: string | null
	footprint: string
	stock: number | null
	priceUsd: number | null
	inStock: boolean | null
	grounded: boolean
	finding?: string
	// Where to buy it: LCSC with live data, other suppliers as unchecked search links (tools/sourcing.ts).
	sources?: Source[]
	// Other catalog parts with the same role, each with what switching to it would change.
	alternatives?: Alternative[]
	// Out of stock at LCSC: other suppliers first, then a drop-in from the catalog and a change request to send.
	suggestion?: StockSuggestion
}

export interface Bom {
	revision: number
	// Sum of the parts that could be priced; null when none could be (offline).
	totalUsd: number | null
	items: BomItem[]
	// Whether one LCSC/JLCPCB order covers every line, and why not.
	readiness?: Readiness
	// false in a mock run: stock and price were not looked up, so every line is "not checked".
	liveStock?: boolean
	// A robot's bought mechanical parts (motors, wheels, caster, battery, sensor), with each shop's own price, stock
	// and lead time in a live run (tools/robot-parts.ts). Absent for a design with no mechanics.
	robot?: RobotParts
	// Written with a team part library: every alternative from it is marked fromLibrary (a reader's copy drops them; a
	// bom.json of a library design without this mark is from before the marks, and a reader gets no alternatives).
	libraryMarked?: true
}

// A role's parts as swap candidates for one part: the alternates its library entry names, in their order, first; the
// rest as they come (searchParts and loadCatalog already put the team's preferred parts first).
export function teamFirst<T extends { mpn: string; teamAlternates?: string[] }>(part: { mpn: string }, roleParts: T[]): T[] {
	const alternates = roleParts.find((c) => c.mpn.toUpperCase() === part.mpn.toUpperCase())?.teamAlternates ?? []
	const rank = (c: T) => {
		const i = alternates.findIndex((a) => a.toUpperCase() === c.mpn.toUpperCase())
		return i < 0 ? alternates.length : i
	}
	return roleParts.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c)
}

// Plain-code participant behind the dashboard's parts panel: on a parts change or a grounding result it writes
// <outDir>/bom.json with live stock and price per part and whether the grounding check backs it. Writes are
// debounced and run off the event path, so the outbox never waits on the network.
export type BomWriter = Human & {
	readonly writes: number
	// No write pending (debounce timer) or running.
	readonly idle: boolean
	// Resolves once idle, or after timeoutMs. A run awaits it before exiting, or bom.json may never be written.
	whenIdle(timeoutMs: number): Promise<void>
}

// What the parts list is made from: the parts, and for a robot the mechanics and what its fasteners are counted from
// (the board's outline and connectors give its mounting holes; the motion targets let the chassis be specified).
const BOM_FIELDS: string[] = ["parts", "mechanics", "outline", "connectors", "motion"]

// live: false (mock runs) takes the parts from the catalog without asking jlcsearch.
// library: the run's team part library. Its banned parts are never suggested as alternatives (live or not), and a
// part's own library alternates, then the team's preferred parts, come first among them.
export function createBomWriter(opts: { fetch?: typeof fetch; debounceMs?: number; root?: string; live?: boolean; library?: Library | null; gentle?: boolean } = {}): BomWriter {
	const live = opts.live ?? true
	const debounceMs = opts.debounceMs ?? 400
	let timer: NodeJS.Timeout | null = null
	let running: Promise<void> | null = null
	let again = false
	const counter = { writes: 0 }

	const write = async () => {
		const s = state()
		const snapshot = s.contract.snapshot()
		const parts = snapshot.values.parts ?? []
		const findings = s.groundingFindings
		const byRole = new Map<string, Awaited<ReturnType<typeof searchParts>>>()
		const catalog = loadCatalog(opts.root ?? process.cwd(), opts.library)
		for (const role of new Set(parts.map((p) => p.role)))
			byRole.set(role, live ? await searchParts(role, { fetch: opts.fetch, root: opts.root, library: opts.library, notOrderable: "keep", gentle: opts.gentle }) : catalog.filter((c) => c.role === role))
		// The contract's own part against a catalog part, by MPN: what a swap would change (null when either is unknown).
		const effects = (p: (typeof parts)[number]) => (to: string) => {
			// By MPN, case ignored, as alternativesFor and the power budget match.
			const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase()
			const target = catalog.find((c) => same(c.mpn, to))
			return target ? swapEffects({ ...p, ...catalog.find((c) => same(c.mpn, p.mpn)) }, target, sensorDriver) : null
		}
		const items: BomItem[] = parts.map((p) => {
			const hit = p.lcsc ? byRole.get(p.role)?.find((c) => c.lcsc === p.lcsc) : undefined
			const finding = findings.find((f) => f.partRef === p.ref)
			// The design's own part is looked up even when LCSC no longer lists it; it is never offered as an alternative.
			const roleParts = (byRole.get(p.role) ?? []).filter((c) => !notOrderable(c))
			const sources = sourcesFor(p, hit)
			const alternatives = alternativesFor(p, teamFirst(p, byRole.get(p.role) ?? []).filter((c) => !notOrderable(c)), effects(p), (byRole.get(p.role) ?? []).find((c) => c.mpn.toUpperCase() === p.mpn.toUpperCase())?.teamAlternates ?? [])
			const out = hit !== undefined && hit.stock !== null && (hit.inStock === false || hit.stock <= 0)
			return {
				ref: p.ref,
				role: p.role,
				mpn: p.mpn,
				lcsc: p.lcsc,
				footprint: p.footprint,
				stock: hit?.stock ?? null,
				priceUsd: hit?.priceUsd ?? null,
				inStock: hit?.inStock ?? null,
				grounded: !finding,
				...(finding ? { finding: finding.detail } : {}),
				sources,
				// The same per-role lookup feeds the alternatives, so they cost no extra requests.
				alternatives,
				...(out ? { suggestion: stockSuggestion(p, sources, alternatives) } : {}),
			}
		})
		const priced = items.filter((i) => i.priceUsd !== null)
		const bom: Bom = {
			revision: snapshot.revision,
			totalUsd: priced.length > 0 ? Math.round(priced.reduce((sum, i) => sum + i.priceUsd!, 0) * 1e4) / 1e4 : null,
			items,
			readiness: orderReadiness(items, live ? undefined : "mock run"),
			liveStock: live,
			...(opts.library ? { libraryMarked: true as const } : {}),
		}
		const robotLines = robotPartLines(snapshot)
		if (robotLines.length) bom.robot = { ...(await checkRobotParts(robotLines, { live, fetch: opts.fetch })), notes: robotPartNotes(snapshot) }
		// Write then rename, so the page never reads half a file.
		const path = join(s.outDir, "bom.json")
		writeFileSync(`${path}.tmp`, JSON.stringify(bom, null, 2))
		renameSync(`${path}.tmp`, path)
		counter.writes++
	}

	// One write at a time; a request during a write runs once more afterwards.
	const flush = () => {
		timer = null
		if (running) {
			again = true
			return
		}
		running = write()
			.catch((error) => console.error("[bom] write failed:", error instanceof Error ? error.message : error))
			.finally(() => {
				running = null
				if (again) {
					again = false
					flush()
				}
			})
	}
	const schedule = () => {
		if (timer) clearTimeout(timer)
		timer = setTimeout(flush, debounceMs)
	}

	const participant = createHuman({
		name: "bom",
		capabilities: [],
		handlers: [
			{
				specification: when(({ event }) => (isEvent(event, "contract.changed") && BOM_FIELDS.includes(event.payload.field)) || isEvent(event, "grounding.checked")),
				processor: { apply: () => schedule() },
			},
		],
	})
	const idle = () => timer === null && running === null
	Object.defineProperty(participant, "writes", { get: () => counter.writes })
	Object.defineProperty(participant, "idle", { get: idle })
	return Object.assign(participant, {
		async whenIdle(timeoutMs: number) {
			const end = Date.now() + timeoutMs
			while (!idle() && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
		},
	}) as BomWriter
}
