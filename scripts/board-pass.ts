// The measured pass for a board change (lead-2, 27 Nov 2026: "make that pass one command … so every future board change
// is measured the same way"). Six cases, one at a time (each wants the machine to itself):
//   cnc        the CNC controller (test/fixtures/cnc-81x66.json), a contract build at its compact size (82×67 mm)
//   cnc-tight  the same at the fixture's own 81×66 mm, 1 mm below its minimum (82×65): placement under pressure. Not in
//              the default set (about 20 min); --only cnc-tight

//   arm        the arm controller, 4 layers (test/fixtures/arm-mock-rev14.json), a contract build
//   rover      a mock rover run (briefs/rover.md --mock), Freerouting on
//   rover-nofr the same without Freerouting (BRINGUP_FREEROUTING=off, BRINGUP_TOOLCHAIN=local): the free tier's and CI's path
//   repeat49   the free-tier rover's 49×29 contract (test/fixtures/rover-nofr-49x29-rev13.json) built 3 times without
//              Freerouting: does tscircuit give the same answer each time? (lead-2, 27 Nov 2026: the same contract built
//              in three saved runs and failed in three)
//   cnc3-real  real CNC run 3's final contract (test/fixtures/cnc3-real-rev28.json), a contract build that must route
//              on 4 layers with 0 DRC errors and 0 unconnected, before or no before (lead-2, 29 Nov 2026: "so this
//              topology can't regress": VMOT split by VMOT_SW on In2 refused it 15 times until 7d5648eb). Needs
//              Freerouting, so it is not in the CI job (no Freerouting there).
// For each: the verdict, the time, the board builds (failed), DRC errors / unconnected, the warnings by type and the
// silkscreen count. Saved as JSON; with --before <file> the table is before → after.
// And where the time went (lead-2, 1 Dec 2026: "every future speed question needs it"): each case's stages added up over
// its builds (plan layouts, tscircuit builds, body keepouts, Freerouting, fix-ups, export, DRC, waiting for the build
// lock), each layout tried and why the search went to Freerouting, tabled before → after per case.
//
//   npm run board-pass -- [--only cnc,arm] [--before out/board-pass/<earlier>.json] [--force]
//                         [--save <file>] [--fail-on-regression] [--keep]   (CI: .github/workflows/board-pass.yml)
//
// It refuses to start while another board build runs on this machine (a tsci build or a Freerouting container): two
// builds at once slow each other and the times mean nothing. --force starts anyway.
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { join, resolve } from "node:path"
import { connectorsOntoEdges } from "../src/contract/consistency.ts"
import { compactOutline, placesAll, resized } from "../src/contract/space.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { buildBoard } from "../src/tools/board.ts"
import { readTiming, stageTable, sumStages, type BoardTiming, type StageTime } from "../src/tools/stage-times.ts"
import { detectEnvironment } from "../src/tools/env.ts"

export interface PassResult {
	case: string
	verdict: string
	seconds: number
	builds: number
	failed: number
	errors: number | null
	unconnected: number | null
	byType: Record<string, number>
	silk: number
	// The size built, when not the fixture's own: below its minimum the fixture is built at compactOutline.
	sizeMm?: string
	// Each build's stages added up, and each build's own timing (its layouts, why it went to Freerouting).
	stages?: Record<string, StageTime>
	timings?: BoardTiming[]
	// A 2-layer build that fell short and was built on 4 (board.ts onFour): the case is built again at its size without lanes.
	measured4L?: boolean
}

const ROOT = resolve(import.meta.dirname, "..")
const CASES = ["cnc", "arm", "rover", "rover-nofr", "repeat49", "cnc3-real", "cnc-tight"] as const
// The default set: cnc-tight only on --only (a build that often can't place everything; about 20 min).
const DEFAULT_CASES = CASES.filter((c) => c !== "cnc-tight")
// Built at the fixture's own size even below its minimum.
const TIGHT = new Set(["cnc-tight"])
const CONTRACTS: Record<string, string> = { cnc: "test/fixtures/cnc-81x66.json", "cnc-tight": "test/fixtures/cnc-81x66.json", arm: "test/fixtures/arm-mock-rev14.json", repeat49: "test/fixtures/rover-nofr-49x29-rev13.json", "cnc3-real": "test/fixtures/cnc3-real-rev28.json" }
// A case's fixed bar, checked on every pass whatever before says (a regression when missed).
export const EXPECT: Record<string, { verdict: RegExp; text: string }> = { "cnc3-real": { verdict: /^ROUTED.* 4L$/, text: "ROUTED on 4 layers, DRC 0/0" } }
const REPEATS = 3

export const silkOf = (byType: Record<string, number>) => Object.entries(byType).filter(([k]) => k.startsWith("silk")).reduce((t, [, n]) => t + n, 0)

// A contract's board, built as scripts/board.ts does.
// A fixture's size goes stale when its design changes after it was saved (lead-2, 30 Nov 2026: cnc-81x66 sat 1 mm under
// its minimum of 82×65 once parts were added, and 30 of its 32 layouts left a header out). Below its minimum (not every
// part placed at its own size) it is built at compactOutline, the size a run's architect would be asked for.
export function sizedFixture(s: ContractSnapshot, tight = false): { s: ContractSnapshot; sizeMm?: string } {
	const o = s.values.outline
	if (tight || !o || placesAll(s, o.widthMm, o.heightMm)) return { s }
	const c = compactOutline(s)
	return c ? { s: resized(s, c.widthMm, c.heightMm), sizeMm: `${c.widthMm}×${c.heightMm}` } : { s }
}

// A case's build folder is kept when its build isn't clean (lead-2, 10 Dec 2026): before, every contract case's folder
// went at its end, and the cnc's hole_clearance in cad's gnd-islands slot couldn't be traced to its board. A measured
// build's folder stays until it is reported; a clean one goes, as before.
// --keep: every case's folder stays, routed ones too (to compare two branches' routes: track length, vias, rail widths).
let keepAll = false
export const keepsFolder = (r: PassResult): boolean => keepAll || !(r.verdict.startsWith("ROUTED") && r.errors === 0 && r.unconnected === 0)
export function keepOrRemove(dir: string, r: PassResult | null, keepAs?: string): string | null {
	const kept = keepAs && (!r || keepsFolder(r)) && existsSync(dir) ? keepAs : null
	if (kept) cpSync(dir, kept, { recursive: true })
	rmSync(dir, { recursive: true, force: true })
	return kept
}
async function contractCase(name: string, keepAs?: string): Promise<PassResult> {
	const sized = sizedFixture(JSON.parse(readFileSync(join(ROOT, CONTRACTS[name]), "utf8")) as ContractSnapshot, TIGHT.has(name))
	const s = sized.s
	// Connectors packed onto the edges as a run does before its build (scripts/board.ts the same).
	const packed = connectorsOntoEdges(s)
	if (packed) s.values.connectors = packed
	const env = await detectEnvironment(ROOT)
	const dir = mkdtempSync(join(tmpdir(), "bringup-board-pass-"))
	const t0 = Date.now()
	const timed = (r: PassResult): PassResult => {
		const t = readTiming(join(dir, "timing.json"))
		return t ? { ...r, stages: sumStages([t]), timings: [t] } : r
	}
	let r: PassResult | null = null
	try {
		r = timed(await contractBuild(name, env, dir, s, sized, t0))
		// As a run does (lead-2, 11 Dec 2026, the user's "bigger 2-layer first"): a 2-layer build that fell short was built on
		// 4 at the grown size; its board comes back to the size without lanes (space.ts minimumBoard, "measured") and is built
		// there. The first build's time and builds count in the case's.
		const c = rebuildSize(name, s, sized, r)
		const o = s.values.outline
		if (c && o) {
			const first = r
			const s2 = resized(s, c.widthMm, c.heightMm)
			const repacked = connectorsOntoEdges(s2)
			if (repacked) s2.values.connectors = repacked
			const t1 = readTiming(join(dir, "timing.json"))
			rmSync(dir, { recursive: true, force: true })
			const again = timed(await contractBuild(name, env, dir, s2, { sizeMm: `${c.widthMm}×${c.heightMm}` }, t0))
			const ts = [...(t1 ? [t1] : []), ...(again.timings ?? [])]
			console.log(`  measured on 4 layers at ${o.widthMm}×${o.heightMm} (${first.builds} builds): built again at ${c.widthMm}×${c.heightMm}`)
			r = { ...again, builds: first.builds + again.builds, ...(ts.length ? { stages: sumStages(ts), timings: ts } : {}) }
		}
		return r
	} finally {
		const kept = keepOrRemove(dir, r, keepAs)
		if (kept) console.log(`  kept: ${kept}`)
	}
}
// The size a measured-onto-4-layers case is built again at, or null. Only a case board-pass sized itself (sizedFixture:
// below its minimum, at compactOutline): a fixture at its own size is a run's settled outline (the arm at 80x59 and
// cnc3-real at 140x100 went to 63x60 and 57x73 when every case was rebuilt, 12 Dec 2026).
export function rebuildSize(name: string, s: ContractSnapshot, sized: { sizeMm?: string }, r: Pick<PassResult, "measured4L">): { widthMm: number; heightMm: number } | null {
	const o = s.values.outline
	if (TIGHT.has(name) || !sized.sizeMm || !r.measured4L || !o) return null
	const c = compactOutline(s)
	return c && c.widthMm * c.heightMm < o.widthMm * o.heightMm ? c : null
}
async function contractBuild(name: string, env: Awaited<ReturnType<typeof detectEnvironment>>, dir: string, s: ContractSnapshot, sized: { sizeMm?: string }, t0: number): Promise<PassResult> {
	try {
		const b = await buildBoard(env, dir, s, s.revision ?? 1)
		const byType = b.drc?.byType ?? {}
		const clean = b.drc && b.drc.errors === 0 && b.drc.unconnected === 0
		return { case: name, measured4L: b.layers === 4 && b.layersReason?.by === "measured", verdict: clean ? `ROUTED${b.routedBy ? ` (${b.routedBy})` : ""}${b.layers === 4 ? " 4L" : ""}` : "DRC errors", seconds: Math.round((Date.now() - t0) / 1000), builds: b.layoutsTried ?? 1, failed: 0, errors: b.drc?.errors ?? null, unconnected: b.drc?.unconnected ?? null, byType, silk: silkOf(byType), ...(sized.sizeMm ? { sizeMm: sized.sizeMm } : {}) }
	} catch (e) {
		return { case: name, verdict: `FAILED: ${String(e).split("\n")[0].slice(0, 80)}`, seconds: Math.round((Date.now() - t0) / 1000), builds: 0, failed: 1, errors: null, unconnected: null, byType: {}, silk: 0, ...(sized.sizeMm ? { sizeMm: sized.sizeMm } : {}) }
	}
}

// A finished mock run's numbers: the verdict from its report, the board builds from its trace (artifact.ready /
// artifact.failed of kind board, each with its ms), the last built board's DRC.
export function runResult(name: string, out: string, wallSeconds: number): PassResult {
	const report = existsSync(join(out, "report.md")) ? readFileSync(join(out, "report.md"), "utf8") : ""
	const status = /^Status: (.*)$/m.exec(report)?.[1] ?? "no report"
	const violations = /^Violations: (\d+)/m.exec(report)?.[1]
	const events = existsSync(join(out, "trace.jsonl")) ? readFileSync(join(out, "trace.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
	const boards = events.filter((e) => (e.type === "artifact.ready" || e.type === "artifact.failed") && e.payload?.kind === "board")
	const last = [...boards].reverse().find((e) => e.type === "artifact.ready" && e.payload.drc)
	const byType: Record<string, number> = last?.payload.drc.byType ?? {}
	const settled = /^settled at contract revision (\d+)/.exec(status)
	// Each revision's board folder keeps its build's timing.json; the time each build waited for the build lock is on its event.
	const boardDir = join(out, "board")
	const timings = (existsSync(boardDir) ? readdirSync(boardDir).filter((d) => /^rev-\d+$/.test(d)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))) : []).map((d) => readTiming(join(boardDir, d, "timing.json"))).filter((t): t is BoardTiming => t !== null)
	const waits = boards.map((e) => e.payload.waitMs ?? 0).filter((ms: number) => ms > 0)
	const stages = sumStages(timings)
	if (waits.length) stages["waiting for the build lock"] = { ms: waits.reduce((t: number, ms: number) => t + ms, 0), n: waits.length }
	return {
		case: name,
		verdict: settled ? `settled r${settled[1]}${violations && violations !== "0" ? `, ${violations} violations` : ""}` : status.slice(0, 60),
		seconds: Math.round(boards.reduce((t, e) => t + (e.payload.ms ?? 0), 0) / 1000) || wallSeconds,
		builds: boards.length,
		failed: boards.filter((e) => e.type === "artifact.failed").length,
		errors: last?.payload.drc.errors ?? null,
		unconnected: last?.payload.drc.unconnected ?? null,
		byType,
		silk: silkOf(byType),
		...(timings.length ? { stages, timings } : {}),
	}
}

function roverCase(name: string, out: string): PassResult {
	const env = { ...process.env, ...(name === "rover-nofr" ? { BRINGUP_FREEROUTING: "off", BRINGUP_TOOLCHAIN: "local" } : {}) }
	const t0 = Date.now()
	const r = spawnSync("npx", ["tsx", "src/main.ts", "briefs/rover.md", "--mock", "--no-cloud", "--out", out], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 1 << 28 })
	writeFileSync(`${out}.log`, `${r.stdout ?? ""}${r.stderr ?? ""}`)
	return runResult(name, out, Math.round((Date.now() - t0) / 1000))
}

export function busy(): string[] {
	const procs = spawnSync("pgrep", ["-af", "tsci build|freerouting"], { encoding: "utf8" }).stdout.split("\n").filter((l) => l && !/pgrep|board-pass/.test(l))
	let containers: string[] = []
	try {
		containers = execFileSync("docker", ["ps", "--filter", "label=bringup.pid", "--format", "{{.Names}}"], { encoding: "utf8" }).split("\n").filter(Boolean)
	} catch {}
	return [...procs, ...containers]
}

const fmtTypes = (t: Record<string, number>) => Object.entries(t).sort().map(([k, n]) => `${k} ${n}`).join(", ") || "-"
const row = (r: PassResult | undefined) => (r ? `${r.verdict}${r.sizeMm ? ` at ${r.sizeMm}` : ""} · ${r.seconds} s · ${r.builds} builds${r.failed ? ` (${r.failed} failed)` : ""} · DRC ${r.errors ?? "?"}/${r.unconnected ?? "?"} · silk ${r.silk}` : "-")

// The table, before → after per case, then the warnings by type.
export function table(after: PassResult[], before: PassResult[] = []): string {
	const lines = ["| Case | Before | After |", "|---|---|---|"]
	for (const a of after) lines.push(`| ${a.case} | ${row(before.find((b) => b.case === a.case))} | ${row(a)} |`)
	lines.push("", "DRC by type (after; before in brackets):")
	for (const a of after) lines.push(`  ${a.case}: ${fmtTypes(a.byType)}${before.find((b) => b.case === a.case) ? ` [${fmtTypes(before.find((b) => b.case === a.case)!.byType)}]` : ""}`)
	return lines.join("\n")
}

// What got worse since before: a case that settled or routed and no longer does, DRC errors or unconnected more than
// before. A case missing from before is new, not a regression, unless it misses its EXPECT bar. A board time over SLOWER × before's is a warning only
// (slowdowns): shared CI runners vary, and lead-2 (27 Nov 2026): "a red badge nobody trusts is worse than none".
export const SLOWER = 1.25
const ok = (r: PassResult) => /^(settled|ROUTED)/.test(r.verdict)
export function regressions(after: PassResult[], before: PassResult[]): string[] {
	const out: string[] = []
	for (const a of after) {
		const want = EXPECT[a.case]
		if (want && !(want.verdict.test(a.verdict) && a.errors === 0 && a.unconnected === 0)) out.push(`${a.case}: expected ${want.text}, got ${a.verdict} · DRC ${a.errors ?? "?"}/${a.unconnected ?? "?"}`)
		const b = before.find((x) => x.case === a.case)
		if (!b) continue
		if (ok(b) && !ok(a)) out.push(`${a.case}: ${b.verdict} → ${a.verdict}`)
		if ((a.errors ?? 0) > (b.errors ?? 0)) out.push(`${a.case}: DRC errors ${b.errors ?? 0} → ${a.errors}`)
		if ((a.unconnected ?? 0) > (b.unconnected ?? 0)) out.push(`${a.case}: unconnected ${b.unconnected ?? 0} → ${a.unconnected}`)
	}
	return out
}
export function slowdowns(after: PassResult[], before: PassResult[]): string[] {
	return after.flatMap((a) => {
		const b = before.find((x) => x.case === a.case)
		return b && b.seconds > 0 && a.seconds > SLOWER * b.seconds ? [`${a.case}: ${b.seconds} s → ${a.seconds} s (over ${Math.round((SLOWER - 1) * 100)} % slower)`] : []
	})
}

// The same contract built REPEATS times without Freerouting: the verdict counts the builds that routed clean.
async function repeatCase(name: string, keepAs?: string): Promise<PassResult> {
	const was = process.env.BRINGUP_FREEROUTING
	process.env.BRINGUP_FREEROUTING = "off"
	try {
		const runs: PassResult[] = []
		for (let i = 0; i < REPEATS; i++) {
			const r = await contractCase(name, keepAs && `${keepAs}-try${i + 1}`)
			console.log(`  try ${i + 1}: ${row(r)}`)
			runs.push(r)
		}
		return repeatResult(name, runs)
	} finally {
		if (was === undefined) delete process.env.BRINGUP_FREEROUTING
		else process.env.BRINGUP_FREEROUTING = was
	}
}
export function repeatResult(name: string, runs: PassResult[]): PassResult {
	const clean = runs.filter((r) => r.verdict.startsWith("ROUTED") && r.errors === 0 && r.unconnected === 0)
	const last = runs[runs.length - 1]
	return { case: name, verdict: `${clean.length === runs.length ? "ROUTED" : clean.length ? "VARIES" : "FAILED"} ${clean.length}/${runs.length}`, seconds: runs.reduce((t, r) => t + r.seconds, 0), builds: runs.reduce((t, r) => t + r.builds, 0), failed: runs.length - clean.length, errors: last.errors, unconnected: last.unconnected, byType: last.byType, silk: last.silk, ...(runs.some((r) => r.timings) ? { stages: sumStages(runs.flatMap((r) => r.timings ?? [])), timings: runs.flatMap((r) => r.timings ?? []) } : {}) }
}

// Where each case's time went, before → after, then its builds' layouts and why each went to Freerouting.
export function stagesText(after: PassResult[], before: PassResult[] = []): string {
	return after.filter((a) => a.stages).map((a) => {
		const b = before.find((x) => x.case === a.case)
		const builds = (a.timings ?? []).map((t, i) => `  build ${i + 1} (${(t.totalMs / 1000).toFixed(1)} s): ${t.layouts.map((l) => `${l.n}. ${l.router}${l.layers === 4 ? " 4L" : ""} ${(l.ms / 1000).toFixed(1)} s ${l.result}`).join("; ") || "no layout"}${t.freerouting ? ` · to Freerouting at ${(t.freerouting.atMs / 1000).toFixed(1)} s: ${t.freerouting.reason}` : ""}`)
		// A build the machine slept through: its stages leave the sleep out, the case's wall-clock seconds don't.
		const slept = (a.timings ?? []).flatMap((t, i) => (t.sleptMs ? [`  build ${i + 1}: the machine slept ${(t.sleptMs / 1000).toFixed(0)} s during it (not counted in its stages; the case's time above includes it)`] : []))
		return [`${a.case}:`, stageTable(b?.stages, a.stages!), ...builds, ...slept].join("\n")
	}).join("\n\n")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2)
	const val = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
	keepAll = args.includes("--keep")
	const only = val("--only")?.split(",") ?? [...DEFAULT_CASES]
	const unknown = only.filter((c) => !(CASES as readonly string[]).includes(c))
	if (unknown.length) throw new Error(`unknown case(s): ${unknown.join(", ")} (cases: ${CASES.join(", ")})`)
	const others = busy()
	if (others.length && !args.includes("--force")) {
		console.error(`another board build is running; its time and ours would both be wrong (--force to start anyway):\n  ${others.join("\n  ")}`)
		process.exit(3)
	}
	const before: PassResult[] = val("--before") ? JSON.parse(readFileSync(resolve(val("--before")!), "utf8")).results : []
	const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim()
	const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")
	const dir = join(ROOT, "out", "board-pass")
	mkdirSync(dir, { recursive: true })
	const results: PassResult[] = []
	for (const c of CASES.filter((x) => only.includes(x))) {
		console.log(`${c}…`)
		const r = c === "repeat49" ? await repeatCase(c, join(dir, `${stamp}-${head}-${c}`)) : c in CONTRACTS ? await contractCase(c, join(dir, `${stamp}-${head}-${c}`)) : roverCase(c, join(dir, `${stamp}-${head}-${c}`))
		console.log(`  ${row(r)}`)
		results.push(r)
	}
	// --save <file>: a fixed name as well (CI uploads it as the next run's before).
	const file = join(dir, `${stamp}-${head}.json`)
	const json = JSON.stringify({ commit: head, at: new Date().toISOString(), results }, null, "\t") + "\n"
	writeFileSync(file, json)
	if (val("--save")) writeFileSync(resolve(val("--save")!), json)
	const worse = regressions(results, before)
	const slow = slowdowns(results, before)
	const stageText = stagesText(results, before)
	const text = `${table(results, before)}${stageText ? `\n\nWhere the time went (stages over each case's builds; before has none when it predates stage times):\n\n${stageText}` : ""}\n\n${before.length || worse.length ? `${worse.length ? `Regressions:\n${worse.map((w) => `- ${w}`).join("\n")}` : "No regressions."}${slow.length ? `\n\nWarning, slower (not a failure: runner times vary):\n${slow.map((w) => `- ${w}`).join("\n")}` : ""}` : "No before to compare with: this result is the baseline."}`
	console.log(`\n${text}\n\nsaved: ${file}${readdirSync(dir).length > 40 ? " (out/board-pass holds over 40 entries: old ones may go)" : ""}`)
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Board pass (${head})\n\n${text}\n`)
	if (args.includes("--fail-on-regression") && worse.length) process.exitCode = 1
}
