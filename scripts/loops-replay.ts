// Replays saved runs' traces through the loop detector (src/agents/loops.ts), offline and free, to tune STALL_REVISIONS.
// Reads <run>/trace.jsonl and usage.jsonl only; writes nothing (the table goes to stdout).
//
//   nice -n 19 npx tsx scripts/loops-replay.ts <runs dir> [--n 3,4,5,6] [--check]
//
// (or BRINGUP_REAL_RUNS=<runs dir>). --check exits 1 unless, at the chosen N, every run that settled gets no try and no
// stop and the review's false loops (CHECKS below) get no try; it asserts on the runs judged exactly and lists the
// approximate ones apart.
//
// It judges through the engine's own judging point (loops.ts RevisionJudge), fed the way the consistency participant
// feeds it: every report; after each build event, the same report again with the builds' state; after a burst of
// contract changes (consecutive in the trace), one check at the burst's revision, which ends the revision before it;
// the trace's end is the run going quiet. A finding is unknown while its own artifact (loops.ts ARTIFACTS_OF) is behind.
// What a trace can't give exactly, and so how a replay may differ from the engine (printed with the table):
//  - Whether each artifact was current: from the trace's build events (artifact.ready/failed, by revision) against the
//    contract changes to each kind's inputs (contract/builds.js). A kind the run never built counts as current, and
//    derived build keys (a board's chassis-driven inputs) aren't in the trace. A run without build events is marked
//    "approximate"; "not approximate" still carries these two caveats.
//  - Bursts: the engine checks once after the events delivered together; the trace shows them in order, so consecutive
//    contract changes (agent activity aside) stand for one burst.
//
// Per run: the revisions it used, whether it settled, and for each N the first try and the stop the detector would have
// made, with the revisions after that stop and the spend after it (only where the run recorded a spend). A replay can't
// show what the try would have changed (the agents never got it), so a stop here is the latest the run would have
// stopped if the try did nothing.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { LoopDetector, loopLine, refsOf, RevisionJudge, STALL_REVISIONS, type LoopAction, type LoopViolation } from "../src/agents/loops.ts"
import { BUILDS } from "../src/contract/builds.js"
import type { AgentRole, FieldName } from "../src/contract/types.ts"

interface Ev { at: string; type: string; payload?: any }

const readJsonl = (p: string): any[] => {
	if (!existsSync(p)) return []
	return readFileSync(p, "utf8").split("\n").flatMap((l) => {
		if (!l.trim()) return []
		try { return [JSON.parse(l)] } catch { return [] }
	})
}

export interface Act { action: "try" | "stop"; type: string; kind?: string; subject?: string; revision: number; line: string }
export interface Replay {
	revisions: number
	settled: boolean | null
	// No build events in the run: judged less exactly than the engine would.
	approximate: boolean
	// "recorded": usage.jsonl has priced calls; "zero": calls priced at $0 (the Claude subscription); "none": no usage.jsonl.
	spend: "recorded" | "zero" | "none"
	usd: number
	apiUsd: number
	byN: Record<number, { acts: Act[]; stop: { revision: number; line: string; savedRevisions: number; savedUsd: number | null } | null }>
}

// The review's false loops (2 Dec 2026): different findings of one kind read as one violation coming back. None may get
// a try.
export const CHECKS: { run: string; kind: string; subject?: string }[] = [
	{ run: "cc-eurobot-21", kind: "mech-fit" },
	{ run: "cc-eurobot-14", kind: "mech-wiring" },
	{ run: "cc-rover-8", kind: "mech-fit" },
	{ run: "real-rover-10", kind: "mech-wiring", subject: "JT1" },
]

export function replayRun(dir: string, ns: number[]): Replay {
	const trace = readJsonl(join(dir, "trace.jsonl")) as Ev[]
	const usage = readJsonl(join(dir, "usage.jsonl")) as { at: string; usd: number | null; apiUsd?: number | null }[]
	const revisions = trace.reduce((m, e) => (e.type === "contract.changed" ? Math.max(m, e.payload.revision) : m), 0)
	const settledEv = trace.findLast((e) => e.type === "design.settled")
	const sum = (rs: typeof usage, k: "usd" | "apiUsd") => rs.reduce((t, r) => t + (typeof r[k] === "number" ? (r[k] as number) : 0), 0)
	const spend: Replay["spend"] = !existsSync(join(dir, "usage.jsonl")) ? "none" : usage.some((r) => typeof r.usd === "number" && r.usd > 0) ? "recorded" : "zero"
	const buildEvents = trace.filter((e) => e.type === "artifact.ready" || e.type === "artifact.failed")
	const approximate = buildEvents.length === 0
	// The kinds this run ever built: one it never built had nothing to build (or no builder) and never holds a judgement.
	const everBuilt = new Set(buildEvents.map((e) => e.payload.kind as string))
	const byN: Replay["byN"] = {}
	for (const n of ns) {
		const judge = new RevisionJudge(new LoopDetector({ stallN: n }))
		const acts: Act[] = []
		let stop: Replay["byN"][number]["stop"] = null
		const version: Partial<Record<FieldName, number>> = {}
		const inputChanged: Record<string, number> = {}
		const built: Record<string, number> = {}
		// What the participant records per artifact at each check (consistency.ts), from the trace.
		const builtNow = () =>
			Object.fromEntries(
				(Object.entries(BUILDS) as [string, { inputs: readonly string[]; requires: readonly string[]; optional?: string }][]).map(([kind, b]) => {
					if (!everBuilt.has(kind)) return [kind, true]
					if (b.optional && !version[b.optional as FieldName]) return [kind, true]
					if (built[kind] === undefined) return [kind, b.requires.some((f) => !version[f as FieldName])]
					return [kind, built[kind] >= (inputChanged[kind] ?? 0)]
				}),
			) as Record<string, boolean>
		let last: { revision: number; violations: LoopViolation[] } | null = null
		// A burst of contract changes (consecutive in the trace) the engine checks once, after it, at the burst's revision.
		let burst: number | null = null
		const take = (a: LoopAction | null, at: string) => {
			if (!a || stop) return
			const line = loopLine(a.loop, a.loop.revision)
			acts.push({ action: a.action, type: a.loop.type, ...(a.loop.type === "flip-flop" ? { kind: a.loop.kind, subject: a.loop.subject } : {}), revision: a.loop.revision, line })
			if (a.action === "stop") stop = { revision: a.loop.revision, line, savedRevisions: revisions - a.loop.revision, savedUsd: spend === "recorded" ? sum(usage.filter((r) => r.at > at), "usd") : null }
		}
		const report = (e: Ev) => {
			if (!last) return
			const b = builtNow()
			take(judge.report({ revision: last.revision, violations: last.violations, current: (a) => b[a] ?? true }), e.at)
		}
		// The engine's deferred check after a burst: the findings so far, now at the burst's revision (when they changed,
		// the trace's own report for that revision follows and replaces them).
		const afterBurst = (e: Ev) => {
			if (burst === null || !last) return
			last = { revision: burst, violations: last.violations }
			burst = null
			report(e)
		}
		for (const e of trace) {
			if (stop) break
			const p = e.payload ?? {}
			if (e.type !== "contract.changed" && e.type !== "agent.activity") afterBurst(e)
			if (e.type === "contract.changed") {
				version[p.field as FieldName] = p.version
				for (const [kind, b] of Object.entries(BUILDS) as [string, { inputs: readonly string[] }][]) if (b.inputs.includes(p.field)) inputChanged[kind] = p.revision
				judge.detector.change({ field: p.field as FieldName, by: p.by as AgentRole, revision: p.revision, reason: p.reason })
				burst = p.revision
			}
			if (e.type === "artifact.ready" || e.type === "artifact.failed") {
				built[p.kind] = Math.max(built[p.kind] ?? 0, p.revision)
				// The engine checks again after every build: the same findings, the builds' new state.
				report(e)
			}
			if (e.type === "consistency.checked" && !p.draining) {
				last = { revision: p.revision, violations: p.violations as LoopViolation[] }
				report(e)
			}
		}
		if (trace.length) afterBurst(trace.at(-1)!)
		take(judge.quiet(), trace.at(-1)?.at ?? "")
		byN[n] = { acts, stop }
	}
	return { revisions, settled: settledEv ? Boolean(settledEv.payload.settled) : null, approximate, spend, usd: sum(usage, "usd"), apiUsd: sum(usage, "apiUsd"), byN }
}

// The kinds whose messages, in these runs, name no ref or net: identified by their wording with the numbers out.
export function shapeKinds(dirs: string[]): string[] {
	const kinds = new Set<string>()
	for (const dir of dirs) for (const e of readJsonl(join(dir, "trace.jsonl")) as Ev[]) if (e.type === "consistency.checked") for (const v of e.payload.violations as LoopViolation[]) if (refsOf(v).length === 0) kinds.add(v.kind)
	return [...kinds].sort()
}

if (process.argv[1]?.endsWith("loops-replay.ts")) {
	const args = process.argv.slice(2)
	const nAt = args.indexOf("--n")
	const ns = nAt >= 0 ? args[nAt + 1].split(",").map(Number) : [3, 4, 5, 6]
	const root = args.find((a, i) => !a.startsWith("--") && !(nAt >= 0 && i === nAt + 1)) ?? process.env.BRINGUP_REAL_RUNS
	if (!root) {
		console.error("usage: loops-replay.ts <runs dir> [--n 3,4,5,6] [--check] (or BRINGUP_REAL_RUNS)")
		process.exit(2)
	}
	const runs = readdirSync(root).filter((r) => existsSync(join(root, r, "trace.jsonl"))).sort()
	const money = (x: number | null) => (x === null ? "n/a" : `$${x.toFixed(2)}`)
	console.log("Judged through loops.ts RevisionJudge, fed as the engine feeds it. From the trace (see the script's header): whether each artifact was current (build events against input changes; never-built kinds count as current, derived build keys aren't recorded), and bursts (consecutive contract changes). Runs marked approximate lack build events.\n")
	const head = ["run", "revs", "settled", "spend", ...ns.map((n) => `N=${n}: first try / stop (saved revs, $)`)]
	console.log(`| ${head.join(" | ")} |`)
	console.log(`|${head.map(() => "---").join("|")}|`)
	const totals = Object.fromEntries(ns.map((n) => [n, { stops: 0, settledStops: 0, settledTries: 0, revs: 0, usd: 0 }]))
	const lines: string[] = []
	const results = new Map<string, Replay>()
	for (const r of runs) {
		const x = replayRun(join(root, r), ns)
		results.set(r, x)
		const cells = ns.map((n) => {
			const b = x.byN[n]
			const t = totals[n]
			const tries = b.acts.filter((a) => a.action === "try")
			if (x.settled) t.settledTries += tries.length
			if (b.stop) {
				t.stops++
				if (x.settled) t.settledStops++
				t.revs += b.stop.savedRevisions
				t.usd += b.stop.savedUsd ?? 0
				lines.push(`${r} N=${n}: ${b.stop.line}`)
			}
			const first = tries[0] ? `${tries[0].type === "flip-flop" ? `flip ${tries[0].kind} on ${tries[0].subject}` : "stall"}@r${tries[0].revision}` : "-"
			return `${first} / ${b.stop ? `r${b.stop.revision} (${b.stop.savedRevisions}, ${money(b.stop.savedUsd)})` : "-"}`
		})
		const spend = x.spend === "recorded" ? money(x.usd) : x.spend === "zero" ? `$0, subscription (API price ${money(x.apiUsd)})` : "not recorded"
		console.log(`| ${r}${x.approximate ? " (approximate)" : ""} | ${x.revisions} | ${x.settled === null ? "no settle event" : x.settled ? "yes" : "no"} | ${spend} | ${cells.join(" | ")} |`)
	}
	console.log("")
	for (const n of ns) {
		const t = totals[n]
		console.log(`N=${n}: ${t.stops} stops (${t.settledStops} on runs that settled), ${t.settledTries} tries on runs that settled; ${t.revs} revisions after the stops; ${money(t.usd)} of recorded spend after them`)
	}
	console.log(`\nKinds identified by their wording (no ref or net in the message): ${shapeKinds(runs.map((r) => join(root, r))).join(", ")}`)
	console.log("")
	for (const l of lines) console.log(l)
	if (args.includes("--check")) {
		const n = STALL_REVISIONS
		const failures: string[] = []
		const approx = [...results].filter(([, x]) => x.approximate).map(([r]) => r)
		for (const [r, x] of results) if (!x.approximate && x.settled && x.byN[n]?.acts.length) failures.push(`${r} settled but gets ${x.byN[n].acts.map((a) => `${a.action}: ${a.line}`).join("; ")}`)
		for (const c of CHECKS) {
			const x = results.get(c.run)
			if (!x || x.approximate) continue
			const bad = (x.byN[n]?.acts ?? []).filter((a) => a.action === "try" && a.kind === c.kind && (!c.subject || a.subject === c.subject))
			if (bad.length) failures.push(`${c.run}: a try on ${c.kind}${c.subject ? ` on ${c.subject}` : ""}: ${bad[0].line}`)
		}
		console.log(`\nApproximate runs (not asserted): ${approx.length ? approx.join(", ") : "none"}`)
		console.log(failures.length ? `\nCHECK FAILED at N=${n}:\n${failures.join("\n")}` : `\nCHECK OK at N=${n}: no try and no stop on any run that settled; no try on the review's false loops`)
		process.exit(failures.length ? 1 : 0)
	}
}
