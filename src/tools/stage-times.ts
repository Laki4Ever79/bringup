// Where a board build's time goes (lead-2, 1 Dec 2026: the rover took 142 s after the SHT40's body keepouts, 106-111 s
// before, and nothing said which stage grew). buildBoard fills one StageTimes and writes it beside the board as
// timing.json, failed builds too; board-pass sums them per case and tables them before → after.

import { existsSync, readFileSync } from "node:fs"

export interface StageTime {
	ms: number
	// How many times the stage ran (each tscircuit build, each DRC pass).
	n: number
}

// One layout tried: who routed it, on how many layers, how long the whole try took and how it ended.
export interface LayoutTime {
	n: number
	router: "tscircuit" | "freerouting"
	layers: 2 | 4
	ms: number
	result: string
}

export interface BoardTiming {
	totalMs: number
	// How long the machine slept (suspended) during the build: the stages are timed on a clock that stops then, the
	// build's own time limits likewise, so a build across a suspend isn't slow, only long by the wall clock (cad's CNC
	// pass, 1 Dec 2026: a 2-layer tscircuit build read 7212 s, 7131 s of it the laptop asleep).
	sleptMs?: number
	stages: Record<string, StageTime>
	layouts: LayoutTime[]
	// Why the search went to Freerouting, and how far into the build (unset: it never did).
	freerouting?: { reason: string; atMs: number }
}

// The stages in build order; "other" is what none of them covers (file copies, placement maths inside a layout).
// Freerouting's own phases, from its log, are parts of "freerouting" (its DSN export and SES import are the rest): the
// rover's +30% after the SHT40's body keepouts was its optimizer, 6 passes where it had taken 2 (1 Dec 2026).
export const STAGES = ["plan layouts", "tscircuit build", "body keepouts", "freerouting", "freerouting · fanout", "freerouting · routing", "freerouting · optimizer", "fix-ups", "ground", "export", "drc", "other"] as const
export type Stage = (typeof STAGES)[number]
// A part of a stage above it, not counted again in the total.
const isPart = (k: string) => k.includes(" · ")

// Freerouting's phases from its log ("Fanout stage completed: … completed in 3.87 seconds", likewise "Auto-routing
// stage" and "Optimization stage"), the optimizer's count its passes, the routing's its passes too (Freerouting 2.5).
export function freeroutingPhases(log: string): [Stage, StageTime][] {
	const secs = (re: RegExp) => { const m = log.match(re); return m ? Math.round(Number(m[1]) * 1000) : null }
	const count = (re: RegExp) => [...log.matchAll(re)].length
	const out: [Stage, StageTime][] = []
	const fanout = secs(/Fanout stage completed:.*?completed in ([\d.]+) seconds/)
	const routing = secs(/Auto-routing stage completed:.*?completed in ([\d.]+) seconds/)
	const optimizer = secs(/Optimization stage completed:.*?completed in ([\d.]+) seconds/)
	if (fanout !== null) out.push(["freerouting · fanout", { ms: fanout, n: 1 }])
	if (routing !== null) out.push(["freerouting · routing", { ms: routing, n: Math.max(1, count(/Auto-routing pass #\d+ .*?was completed/g)) }])
	if (optimizer !== null) out.push(["freerouting · optimizer", { ms: optimizer, n: Math.max(1, count(/Optimizer pass #\d+ .*?was completed/g)) }])
	return out
}

// The clock stages are timed on: monotonic, stopped while the machine sleeps (as the build's time limits are).
export const clock = (): number => performance.now()
// Under this much of the wall clock's lead counts as drift, not sleep.
const SLEEP_MIN_MS = 2000

export class StageTimes {
	private readonly t0 = clock()
	private readonly wall0 = Date.now()
	readonly stages: Record<string, StageTime> = {}
	readonly layouts: LayoutTime[] = []
	freerouting?: { reason: string; atMs: number }

	add(stage: Stage, ms: number, n = 1): void {
		const s = (this.stages[stage] ??= { ms: 0, n: 0 })
		s.ms += Math.round(ms)
		s.n += n
	}

	async time<T>(stage: Stage, f: () => Promise<T>): Promise<T> {
		const t = clock()
		try {
			return await f()
		} finally {
			this.add(stage, clock() - t)
		}
	}

	timeSync<T>(stage: Stage, f: () => T): T {
		const t = clock()
		try {
			return f()
		} finally {
			this.add(stage, clock() - t)
		}
	}

	layout(entry: LayoutTime): void {
		this.layouts.push({ ...entry, ms: Math.round(entry.ms) })
	}

	// The first reason only: the search goes to Freerouting once.
	decide(reason: string): void {
		this.freerouting ??= { reason, atMs: Math.round(clock() - this.t0) }
	}

	toJSON(): BoardTiming {
		const totalMs = Math.round(clock() - this.t0)
		const slept = Date.now() - this.wall0 - totalMs
		const counted = Object.entries(this.stages).filter(([k]) => k !== "other" && !isPart(k)).reduce((t, [, s]) => t + s.ms, 0)
		const stages = { ...this.stages, other: { ms: Math.max(0, totalMs - counted), n: 1 } }
		return { totalMs, stages, layouts: this.layouts, ...(this.freerouting ? { freerouting: this.freerouting } : {}), ...(slept >= SLEEP_MIN_MS ? { sleptMs: slept } : {}) }
	}
}

export const readTiming = (file: string): BoardTiming | null => {
	if (!existsSync(file)) return null
	try {
		return JSON.parse(readFileSync(file, "utf8")) as BoardTiming
	} catch {
		return null
	}
}

// Several builds' stages added up (a run's board rebuilt at each revision).
export function sumStages(timings: (BoardTiming | null | undefined)[]): Record<string, StageTime> {
	const out: Record<string, StageTime> = {}
	for (const t of timings) {
		for (const [k, s] of Object.entries(t?.stages ?? {})) {
			const o = (out[k] ??= { ms: 0, n: 0 })
			o.ms += s.ms
			o.n += s.n
		}
	}
	return out
}

const cell = (s: StageTime | undefined) => (s ? `${(s.ms / 1000).toFixed(1)} s${s.n > 1 ? ` (×${s.n})` : ""}` : "-")

// A case's stages before → after, in build order, then any stage only one side has; the change in seconds.
export function stageTable(before: Record<string, StageTime> | undefined, after: Record<string, StageTime>): string {
	const keys = [...STAGES.filter((k) => k in after || (before && k in before)), ...new Set([...Object.keys(after), ...Object.keys(before ?? {})].filter((k) => !(STAGES as readonly string[]).includes(k)))]
	const rows = keys.map((k) => {
		const a = after[k]
		const b = before?.[k]
		const d = b && a ? ((a.ms - b.ms) / 1000).toFixed(1) : ""
		return `| ${k} | ${cell(b)} | ${cell(a)} | ${!d ? "-" : d.startsWith("-") ? d : `+${d}`} |`
	})
	return ["| Stage | Before | After | Δ s |", "|---|---|---|---|", ...rows].join("\n")
}
