import { bodyCopperNote } from "./tools/drc.ts"
import { catalogWords, selectorWords } from "./timeline/selector-words.js"
import { PRODUCT } from "./brand/names.js"
import { planVsActual, planVsActualText } from "./runner/plan-actual.ts"
import { standardsSection } from "./contract/standards.ts"
import { BUILD_INPUTS } from "./agents/builders.ts"
import { antennaLine } from "./contract/antenna.ts"
import { robotRuntime } from "./agents/design-facts.ts"
import { rosSection } from "./ros/report.ts"
import type { RobotParts } from "./tools/robot-parts.ts"
import { readBrief } from "./brief-file.ts"
import type { DriveArtifact } from "./tools/drive.ts"
import { caseOuter } from "./contract/case.ts"
import { enclosureMode, type ContractSnapshot, type Part } from "./contract/types.ts"
import { mcuProfileOf } from "./mcu/profile.ts"
import { interfaceMarkdown, mechanicalInterface } from "./contract/interface.ts"
import { benchManifest, bringupMarkdown } from "./contract/manifest.ts"
import { addedForYouSection } from "./contract/added.ts"
import { compactOutline, minimumBoard, sizeOf } from "./contract/space.ts"
import { complianceItems } from "./contract/compliance.ts"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import type { StockSuggestion } from "./tools/sourcing.ts"
import { dirname, join } from "node:path"
import { machineIds, stripMachineText } from "./machine-details.ts"
import { blockingCount, warningCount } from "./contract/violations.js"
import { blocking, checkConsistency, type EnclosureArtifact } from "./contract/consistency.ts"
import { batteryLifeSummary, estimatePower } from "./contract/power.ts"
import type { BringupState } from "./runtime.ts"
import { describeEnv, firmwareSimBackend, type Env } from "./tools/env.ts"
import { EXPECTED_LINE } from "./tools/wokwi.ts"
import { isStub } from "./tools/stubs.ts"
import type { Payloads } from "./events.ts"
import { bringupSection } from "./bench/report.ts"
import { armSection, armSimSection, mechanicsSection } from "./mechanics/report.ts"
import { changeRipples, readTrace } from "./runner/ripple.ts"
import { mcuPinName } from "./mcu/pins.ts"
import { simBackendFor } from "./mcu/sim.ts"
import { cncSimLines } from "./tools/cnc-sim.ts"
import { machineFwLines } from "./tools/machine-fw.ts"

function counts(tracePath: string): Record<string, number> {
	const c: Record<string, number> = {}
	if (!existsSync(tracePath)) return c
	for (const line of readFileSync(tracePath, "utf8").trim().split("\n")) {
		if (!line) continue
		const { type, payload } = JSON.parse(line) as { type: string; payload: { approved?: boolean; violations?: unknown[] } }
		c[type] = (c[type] ?? 0) + 1
		if (type === "change.resolved") c[payload.approved ? "approved" : "rejected"] = (c[payload.approved ? "approved" : "rejected"] ?? 0) + 1
		if (type === "consistency.checked") {
			// Only the blocking ones are violations; a team library's warnings are counted apart (contract/violations.js).
			c.violationsSeen = (c.violationsSeen ?? 0) + blockingCount(payload.violations as { severity?: string }[])
			c.warningsSeen = (c.warningsSeen ?? 0) + warningCount(payload.violations as { severity?: string }[])
		}
	}
	return c
}

const INSTALL = {
	// The pinned installs (src/setup/domains.ts): one command per domain from npm or npx, or npm run setup in a clone.
	tsci: { tool: "tscircuit", install: "npx bringup-mcp setup board (or npm run setup in a clone)" },
	kicad: { tool: "KiCad 10", install: "docker pull kicad/kicad:10.0 (optional: the board's pictures come from tscircuit without it)" },
	python: { tool: "python with build123d", install: "npx bringup-mcp setup case (or npm run setup in a clone)" },
	pio: { tool: "PlatformIO", install: "npx bringup-mcp setup firmware (or npm run setup in a clone)" },
} as const

// The hardware tools this machine lacks, in the order the README installs them.
export function missingTools(env: Env): { tool: string; install: string }[] {
	return (Object.keys(INSTALL) as (keyof typeof INSTALL)[]).filter((k) => !env[k]).map((k) => INSTALL[k])
}

// In a --mock run the reviewer, the field owners and the agents follow scripts: say so wherever a line reads like a judgement.
function reviewSection(s: BringupState, mock: boolean): string[] {
	const r = s.review
	if (!r.enabled) return ["Brief review: skipped (--no-review).", ""]
	const last = r.results.at(-1)
	const n = r.results.length
	const head = last
		? `Verdict: ${last.verdict}${mock ? " (scripted reviewer, not a model verdict)" : ""} after ${n} review${n === 1 ? "" : "s"} (at most ${r.maxRounds} fix round${r.maxRounds === 1 ? "" : "s"}).`
		: r.missingVerdict
			? "No verdict: the reviewer ended its turn without submitting a review, so the design settled on the deterministic checks alone."
			: "No verdict: the design never reached the reviewer (it did not become consistent and quiet)."
	const rounds = r.results.map((x) => [
		`- Review ${x.round} of revision ${x.revision}: ${x.verdict}${mock ? " (scripted)" : ""}`,
		...x.findings.map((f) => `  - ${f.severity} (${f.fields.join(", ") || "general"}): ${f.issue} Suggestion: ${f.suggestion}`),
	])
	return ["## Brief review", "", head, ...rounds.flat(), ""]
}

// The last firmware.booted event in the trace, as one report line.
// The on-demand Wokwi simulation (`bringup simulate`, tools/wokwi.ts), or why it can't run on this machine.
export function simulationLine(outDir: string, env: Env): string {
	const label = "- Firmware simulation (Wokwi):"
	const path = join(outDir, "simulation.json")
	if (existsSync(path)) {
		const r = JSON.parse(readFileSync(path, "utf8")) as { ran: boolean; passed?: boolean; revision: number; reason?: string }
		if (!r.ran) return `${label} not run (${r.reason})`
		return r.passed ? `${label} rev ${r.revision} passed: ${EXPECTED_LINE} from the simulated sensor, and a history slot stored` : `${label} rev ${r.revision} FAILED: the firmware did not print ${EXPECTED_LINE} and store it`
	}
	if (firmwareSimBackend(env) !== "wokwi") return `${label} not run (${env.wokwiToken ? "wokwi-cli is not installed in tools/wokwi-cli" : "no WOKWI_CLI_TOKEN in .env"}; optional, see docs/details.md)`
	return `${label} not run yet (npm run bringup -- simulate <run>)`
}

function bootLine(tracePath: string, env: Env, noHardware: boolean, robot = false, drive?: DriveArtifact, parts?: Part[]): string {
	// The simulator that boots this chip (its profile): QEMU for the ESP32-C3, Renode for STM32 and nRF52.
	const boots = existsSync(tracePath)
		? readFileSync(tracePath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; payload: Payloads["firmware.booted"] }).filter((e) => e.type === "firmware.booted")
		: []
	const last = boots.at(-1)?.payload
	const chip = mcuProfileOf(parts)
	const want = chip ? simBackendFor(chip, { ...env, wokwi: null }) : null
	const sim = last?.backend === "renode" || chip?.sim.backend === "renode" ? "Renode" : chip && chip.sim.backend === null ? "none" : "QEMU"
	const label = `- Firmware boot (${sim}):`
	if (noHardware) return `${label} not run (--no-hardware)`
	// A robot's boot proof is its simulated drive: the simulation build booted in QEMU and answered the control loop.
	if (robot) {
		if (!drive) return `${label} not proven: no simulated drive yet`
		if (drive.result === "not run") return `${label} not proven: the simulated drive didn't run (${drive.reason})`
		return `${label} proven by the simulated drive (the simulation build boots in QEMU and runs the control loop; see Mechanics)`
	}
	if (!last && !env.qemu && !env.renode) return `${label} not run (QEMU not installed; see docs/details.md)`
	// A chip no simulator models, or whose simulator isn't installed here: the emulator check skips it and says why.
	if (!last && want && !want.backend) return `${label} not run (${want.reason})`
	if (!last) return `${label} not run (no firmware compiled)`
	// QEMU emulates no I2C device, so the firmware's sensor read always fails there; say so, so it isn't read as a bug.
	const sensorNote = /SENSOR FAIL/.test(last.serialTail) ? `; SENSOR FAIL is expected: ${sim} emulates no I2C sensor` : ""
	if (last.booted) return `${label} booted, printed revision ${last.bootRevision}${sensorNote}`
	return `${label} did NOT boot (firmware rev ${last.revision}): ${last.serialTail.trim().split("\n").at(-1) ?? ""}`
}

// The files to slice and whether py/enclosure.py's print check passed them.
function printLines(e: EnclosureArtifact | undefined, stubbed: boolean): string[] {
	if (!e) return []
	if (stubbed || isStub(e) || !e.lidStlPath) return [`- Print files: none (--no-hardware: the enclosure was not built)`]
	const lines = [`- Print files: ${e.stlPath}, ${e.lidStlPath}`]
	const check = e.printCheck
	if (!check) return lines
	if (check.ok) {
		lines.push(`- Print check: ok (case open side up, lid plate down; ${e.standoffs?.length ?? 0} M2 standoffs for self-tapping screws)`)
	} else {
		lines.push(`- Print check: ${check.issues.length} issue(s)`, ...check.issues.map((i) => `  - ${i}`))
	}
	return lines
}

// The parts list's order-readiness summary (agents/bom.ts). "needs attention" only for out-of-stock or unlisted lines.
// Each out-of-stock line follows with what to do: other suppliers first, then the catalog's drop-in and what switching
// would change, as a change request the engineer can send. Nothing is sent for them.
// Single-quoted for a POSIX shell: the request carries part numbers from live supplier data.
const shellQuote = (x: string) => `'${x.replaceAll("'", `'\\''`)}'`

export function sourcingLine(bomPath: string): string {
	if (!existsSync(bomPath)) return "- Sourcing: no bom.json (no parts yet)"
	const bom = JSON.parse(readFileSync(bomPath, "utf8")) as { readiness?: { summary: string; warn: boolean }; items?: { ref: string; mpn: string; suggestion?: StockSuggestion }[] }
	const r = bom.readiness
	const lines = [r ? `- Sourcing: ${r.warn ? "needs attention: " : ""}${r.summary}` : "- Sourcing: bom.json has no readiness summary"]
	for (const i of bom.items ?? []) {
		const g = i.suggestion
		if (!g) continue
		lines.push(`  - ${i.ref} ${i.mpn} is out of stock at LCSC. Try ${g.elsewhere.map((x) => x.supplier).join(" or ") || "another supplier"} first (not checked here).`)
		if (g.alternative) lines.push(`    Or switch to ${g.alternative.mpn}${g.alternative.lcsc ? ` (${g.alternative.lcsc}, ${g.alternative.stock ?? "?"} in stock)` : ""}${g.alternative.changes?.length ? `: ${g.alternative.changes.join("; ")}` : ""}.`, `    To switch: \`npx tsx src/request.ts ${shellQuote(dirname(bomPath))} ${shellQuote(g.request ?? "")}\``)
		else lines.push("    No in-stock alternative in the catalog for this role.")
	}
	// A robot's bought mechanical parts (tools/robot-parts.ts): the summary, then each line that isn't in stock, with
	// the shop's answer or why it wasn't checked.
	const robot = (bom as { robot?: RobotParts }).robot
	if (robot) {
		// A stepper machine's lines say who chose each part (src/cnc/parts-list.ts): how many Bringup chose by default, and
		// the best picks that can't be had now with the alternative to order instead.
		const machine = robot.lines.some((l) => l.why)
		const byDefault = robot.lines.filter((l) => l.chosen === "default").length
		lines.push(`- ${machine ? "Machine" : "Robot"} parts: ${robot.warn ? "needs attention: " : ""}${robot.summary}${machine ? ` · ${byDefault} of ${robot.lines.length} chosen for you (parts.md says why)` : ""}`)
		for (const l of robot.lines.filter((x) => x.orderNow)) lines.push(`  - ${l.item} ${l.mpn}: ${l.status}; order now instead: ${l.orderNow!.mpn} (gives up: ${l.orderNow!.gives}), or wait`)
		if (robot.live) for (const l of robot.lines.filter((x) => x.status !== "in stock" && !x.orderNow)) lines.push(`  - ${l.item} (${l.mpn}): ${l.status === "not checked" ? l.note : `${l.status} · ${l.note}`}`)
		for (const n of robot.notes ?? []) lines.push(`  - Not fastened yet: ${n}`)
	}
	return lines.join("\n")
}

function fabSection(s: BringupState, stubbed: boolean): string[] {
	const b = s.artifacts.board
	const body = stubbed
		? ["Fab export: skipped (--no-hardware: there is no real board to fabricate)."]
		: b?.fabDir && existsSync(b.fabDir)
			? [
					`JLCPCB assembly package (PCBWay takes the same files) in ${b.fabDir}:`,
					...readdirSync(b.fabDir).sort().map((f) => `- ${f} (${statSync(join(b.fabDir!, f)).size} bytes)`),
					"",
					"Work through the checklist in README.txt before ordering.",
				]
			: b?.fabError
				? [`Fab export failed: ${failureLine(b.fabError)}`]
				: ["Fab export: no board was built."]
	return ["## Fabrication", "", ...body, ""]
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ")

// What the re-armed brief review did after a request had rippled, in words.
function followUps(f: { fieldsChanged: string[]; rounds: number }): string {
	if (f.rounds === 0) return "no review yet"
	const rounds = `${f.rounds} review round${f.rounds === 1 ? "" : "s"}`
	return `then ${rounds} changed ${f.fieldsChanged.join(", ") || "nothing"}`
}

// The bought parts' total before and after a request (BRI-141 phase 3): src/timeline/cost-words.js, shared with Studio.
import { costCell } from "./timeline/cost-words.js"
import { failureLine } from "./timeline/failure-line.js"
export { costCell }

// The engineer's mid-run change requests and what each one rippled through (the same rows as ripples.json).
export function changeRequestsSection(outDir: string): string[] {
	const ripples = changeRipples(readTrace(outDir))
	if (ripples.length === 0) return []
	return [
		`## Change requests`,
		``,
		...(ripples.some((r) => r.cost) ? [`| Request | Fields changed | Woken | Consistent again | After it | Bought parts |`, `|---|---|---|---|---|---|`] : [`| Request | Fields changed | Woken | Consistent again | After it |`, `|---|---|---|---|---|`]),
		...ripples.map((r) => {
			// A request that changed nothing says why when a proposal was refused (not done, not silently "settled").
			const why = r.refused?.length ? `: **not done**, refused: ${r.refused.map((x) => `${x.field} (${x.by}): ${x.reason}`).join("; ")}` : ""
			const again = r.durationMs !== null ? `${(r.durationMs / 1000).toFixed(1)} s` : r.fieldsChanged.length === 0 ? `nothing changed${why}` : "not reached"
			return `| ${cell(r.text)} | ${r.fieldsChanged.join(", ") || "none"} | ${r.woke.join(", ") || "none"} (${r.woke.length} of ${r.woke.length + r.checked.length + r.stayedIdle.length}${r.checked.length > 0 ? `; ${r.checked.length} more checked, no change: ${r.checked.join(", ")}` : ""}) | ${again} | ${followUps(r.reviewFollowUps)} |${ripples.some((x) => x.cost) ? ` ${costCell(r.cost)} |` : ""}`
		}),
		``,
	]
}

// The mechanical interface for the engineer's own housing (requirements.enclosure "own"): interface.md and
// interface.json beside the report. Returns the .md path, or null without an outline.
// The board's STEP model is named run-relative (S16: the engineer passes these files on).
export function writeInterface(outDir: string, s: ContractSnapshot, boardStep: string | null): string | null {
	const m = mechanicalInterface(s)
	if (!m) return null
	const ids = machineIds(outDir)
	const step = boardStep === null ? null : stripMachineText(boardStep, ids)
	writeFileSync(join(outDir, "interface.json"), stripMachineText(JSON.stringify({ ...m, boardStep: step }, null, 2), ids))
	writeFileSync(join(outDir, "interface.md"), stripMachineText(interfaceMarkdown(m, step), ids))
	return join(outDir, "interface.md")
}

// The build environments ([env:name]) of the firmware in dir: its own platformio.ini, or its newest rev-N's.
// The firmware's folder, relative to the run (firmware, or its newest firmware/rev-N), and that folder's [env:name]s:
// bringup.md's commands run from the run's folder or the build kit's, which keep the same layout.
export function firmwareIn(outDir: string): { dir: string; envs: string[] } {
	const dir = join(outDir, "firmware")
	const revs = existsSync(dir) ? readdirSync(dir).map((n) => /^rev-(\d+)$/.exec(n)?.[1]).filter((n): n is string => n !== undefined).map(Number).sort((a, b) => b - a) : []
	const rel = ["firmware", ...revs.map((r) => `firmware/rev-${r}`)].find((d) => existsSync(join(outDir, d, "platformio.ini")))
	return rel ? { dir: rel, envs: [...readFileSync(join(outDir, rel, "platformio.ini"), "utf8").matchAll(/^\[env:([\w-]+)\]/gm)].map((m) => m[1]) } : { dir: "firmware", envs: [] }
}

// The board manifest (bench.json) and its human version (bringup.md) beside the report. Returns the .md path.
export function writeBench(outDir: string, s: ContractSnapshot, board?: { debugPortDropped?: string } | null): string | null {
	const fw = firmwareIn(outDir)
	const m = benchManifest(s, board, fw.envs, fw.dir)
	if (!m) return null
	writeFileSync(join(outDir, "bench.json"), JSON.stringify(m, null, 2))
	writeFileSync(join(outDir, "bringup.md"), bringupMarkdown(m))
	return join(outDir, "bringup.md")
}

// What holds an unsettled design besides the consistency violations, so a report never says "UNSETTLED" with nothing
// named (the mock rover, 17 Nov 2026: UNSETTLED with 0 violations, held by two grounding findings nobody saw).
// A derived input changed since the build (runtime.ts artifactDerived: the CNC drivers' context from the cnc field).
const derivedStale = (s: BringupState, k: keyof typeof BUILD_INPUTS): boolean => {
	const d = s.artifactDerived[k]
	return !!d && d.now() !== d.built
}
// A consistency finding's report line, in buyer words (no catalog file paths; lead-2, 10 Dec 2026).
export const findingLine = (x: { kind: string; message: string }): string => `- ${x.kind}: ${catalogWords(x.message)}`
export function heldBy(s: BringupState): string[] {
	const snapshot = s.contract.snapshot()
	const blockers = (s.review.results.at(-1)?.findings ?? []).filter((f) => f.severity === "blocker")
	const stale = (Object.keys(BUILD_INPUTS) as (keyof typeof BUILD_INPUTS)[]).filter(
		(k) => s.artifactFailures[k] === undefined && BUILD_INPUTS[k].every((f) => snapshot.versions[f] > 0) && (BUILD_INPUTS[k].some((f) => (s.artifactInputs[k]?.[f] ?? 0) !== snapshot.versions[f]) || derivedStale(s, k)),
	)
	const open = s.approvals.openCount()
	return [
		...s.groundingFindings.map((f) => `grounding: ${f.partRef} ${f.kind}: ${f.detail}`),
		...Object.entries(s.artifactFailures).map(([k, e]) => `${k} build failed: ${failureLine(e)}`),
		...stale.map((k) => `${k}: not built at this revision (the run ended before its build finished)`),
		...(open > 0 ? [`${open} contract change${open === 1 ? "" : "s"} still waiting for approval`] : []),
		...blockers.map((f) => `review blocker: ${f.issue}`),
	]
}

export function writeReport(outDir: string, s: BringupState, env: Env, settled: boolean, opts: { noHardware?: boolean; bench?: boolean; mock?: boolean } = {}): string {
	const snapshot = s.contract.snapshot()
	const all = checkConsistency(snapshot, s.artifacts, readBrief(outDir), { library: s.library })
	// Warnings (a team library's off-library parts) are listed apart: they don't hold the design.
	const violations = blocking(all)
	const warnings = all.filter((x) => x.severity === "warn")
	const c = counts(join(outDir, "trace.jsonl"))
	const v = snapshot.values
	// With --no-hardware the tools are never used, so their absence is not news.
	const missing = opts.noHardware ? [] : missingTools(env)
	const status = settled ? "settled" : s.stopped ? `STOPPED (${s.stopped}); not a verdict on the design` : s.needsYou ? `UNSETTLED — needs you: ${s.needsYou}` : missing.length > 0 ? `UNSETTLED — missing tools: ${missing.map((m) => m.tool).join(", ")}` : "UNSETTLED"
	const stubbed = opts.noHardware || [s.artifacts.board, s.artifacts.enclosure, s.artifacts.firmware].some(isStub)
	const lines = [
		`# ${PRODUCT} report`,
		``,
		`Status: ${status} at contract revision ${snapshot.revision}`,
		// A board older than the contract's last board-input change: the run ended before its rebuild finished, so the
		// board findings below are about an old board (run cc-eurobot-17: built at rev 11, judged at rev 41).
		...(s.artifacts.board && s.artifacts.board.revision < snapshot.revision && (BUILD_INPUTS.board.some((f) => (s.artifactInputs.board?.[f] ?? 0) !== snapshot.versions[f]) || derivedStale(s, "board"))
			? [`Board: built at revision ${s.artifacts.board.revision}; the contract changed it after that and the run ended before the rebuild finished, so the board findings below are about that older board`]
			: []),
		...(opts.mock ? [`Models: mock (scripted agents: no model judged this design)`] : []),
		// One line per loop the run stopped on (agents/loops.ts), to collect across runs: grep "^Loop: ".
		...s.loops,
		`Violations: ${violations.length}`,
		...violations.map(findingLine),
		...(warnings.length ? [`Warnings (they don't hold the design): ${warnings.length}`, ...warnings.map(findingLine)] : []),
		...(settled || s.stopped ? [] : heldBy(s).length ? [`Held by (besides the violations): ${heldBy(s).length}`, ...heldBy(s).map((x) => `- ${x}`)] : []),
		``,
		...(missing.length > 0
			? [
					`## Missing tools`,
					``,
					`These builds could not run, so the design cannot settle on this machine. Install them (README, "Install"), or rerun with --no-hardware to stub the hardware:`,
					``,
					...missing.map((m) => `- ${m.tool}: \`${m.install}\``),
					``,
				]
			: []),
		...(stubbed ? [`Hardware stubbed (--no-hardware): board, enclosure and firmware were derived from the contract, not built.`, ``] : []),
		`## Design`,
		`- ${v.requirements?.summary ?? "?"}`,
		`- Board ${v.outline?.widthMm}×${v.outline?.heightMm} mm; connectors: ${(v.connectors ?? []).map((x) => `${x.ref} ${x.kind} on ${x.edge}`).join(", ") || "none"}`,
		`- Parts: ${(v.parts ?? []).map((p) => `${p.ref} ${p.mpn}${p.lcsc ? ` (${p.lcsc})` : ""}`).join(", ")}`,
		`- Pins: ${(v.pins ?? []).map((p) => `${p.signal}=${mcuPinName(v.parts, p.gpio)}→${p.partRef}.${p.partPin}`).join(", ")}`,
		...(() => {
			const min = v.outline ? minimumBoard(s.contract.snapshot()) : null
			if (!v.outline || !min) return []
			const slack = Math.round(((v.outline.widthMm * v.outline.heightMm) / min.areaMm2 - 1) * 100)
			// The brief's size given as a limit ("about 50 × 30 mm", requirements.size exact false): say the board keeps
			// within it, either way round, so a board smaller than the brief's number doesn't read as the brief ignored.
			const size = v.requirements?.size
			const [bw, bh] = [v.outline.widthMm, v.outline.heightMm]
			const within = size && ((bw <= size.widthMm && bh <= size.heightMm) || (bw <= size.heightMm && bh <= size.widthMm))
			const limit = size && !size.exact ? `; ${within ? "within" : "over"} your ${size.widthMm}×${size.heightMm} mm limit` : ""
			return [`- Space: board ${bw}×${bh} mm is ${slack}% over the smallest it can be (${min.areaMm2} mm², every part placed at ${sizeOf(compactOutline(s.contract.snapshot()), min)}, routing not proven at that size)${limit}${v.outline.sizeReason ? `; kept for a reason: ${v.outline.sizeReason.kind}, ${v.outline.sizeReason.detail}` : ""}`]
		})(),
		// The module's antenna and the board parts within Espressif's recommended clearance (advisory, contract/antenna.ts).
		...(() => {
			try {
				const line = antennaLine(snapshot)
				return line ? [line] : []
			} catch {
				return []
			}
		})(),
		...(() => {
			const items = complianceItems(snapshot)
			const open = items.filter((i) => i.status === "open")
			return [`- Compliance (not legal advice): ${items.filter((i) => i.status === "met").length} met, ${open.length} open (${open.map((i) => i.item).join("; ")}), ${items.filter((i) => i.status === "check").length} to check; compliance.md and sbom.cdx.json beside the firmware`]
		})(),
		...(enclosureMode(v) === "none" ? [`- Case: none, a bare board (requirements.enclosure "none")`] : enclosureMode(v) === "own" ? [`- Case: none of ours; it goes into the engineer's own housing (requirements.enclosure "own"): the mechanical interface is in interface.md`] : []),
		...(v.case && v.outline && enclosureMode(v) === "case" ? [`- Case: outer ${caseOuter(snapshot).widthMm}×${caseOuter(snapshot).heightMm}×${v.case.heightMm} mm, ${v.case.wallMm} mm walls; features: ${v.case.features.map((f) => `${f.id} (${f.kind}${f.kind === "text" ? ` "${f.text}"` : f.kind === "hole" ? ` ${f.diameterMm} mm on the ${f.edge}` : ""})`).join(", ") || "none"}`] : []),
		...(v.test ? [`- Production test: ${v.test.points.length} test pads (${v.test.points.join(", ")}); limits awake ≤ ${v.test.awakeMaxMa} mA, asleep ≤ ${v.test.sleepMaxUa} µA${s.artifacts.testkit ? `; kit in ${s.artifacts.testkit.dir} (test-plan.md, fixture.stl, factory-test firmware ${s.artifacts.testkit.firmware.ok ? "compiles" : "FAILS"})` : ""}`] : []),
		...(v.model ? [`- Model: ${v.model.task} (${v.model.sensor} at ${v.model.sampleRateHz} Hz, ${v.model.windowMs} ms window), weights ${v.model.weightsKb} KB, arena ${v.model.arenaKb} KB, ${v.model.quantization} ${v.model.runtime}, listening ${v.model.listening}`] : []),
		...(v.model?.data ? [`- Model data: ${v.model.data.status === "recorded" ? "recorded" : "NEEDED"} on sensor path ${v.model.data.pathHash} (rev ${v.model.data.revision})${v.model.data.status === "needed" ? ": the hardware moved under the model's training data; record it again with the data-collection firmware" : ""}`] : []),
		`- Rails (peak/rated): ${(v.rails ?? []).map((r) => `${r.name} ${r.loadMa}/${r.regulatorMaxMa} mA${r.averageMa !== undefined ? `, average ${r.averageMa} mA` : ""}`).join("; ")}`,
		// A robot's battery life is its runtime while driving (the same line the agents get: design-facts robotRuntime).
		robotRuntime(snapshot, [`- Estimated battery life: ${batteryLifeSummary(estimatePower(snapshot, existsSync(join(outDir, "brief.md")) ? readFileSync(join(outDir, "brief.md"), "utf8") : ""))}`])[0],
		``,
		...mechanicsSection(snapshot, s.artifacts.drive),
		...armSection(snapshot),
		...armSimSection(s.artifacts.armsim),
		...rosSection(outDir),
		...standardsSection(snapshot),
		...addedForYouSection(snapshot, existsSync(join(outDir, "brief.md")) ? readFileSync(join(outDir, "brief.md"), "utf8") : ""),
		...changeRequestsSection(outDir),
		...reviewSection(s, Boolean(opts.mock)),
		`## Artifacts`,
		`- Board: ${s.artifacts.board?.pcbPath ?? "not built"}${s.artifacts.board?.renderPath ? ` (render ${s.artifacts.board.renderPath})` : ""}`,
		...(s.artifacts.board?.routedBy === "freerouting" ? ["- Routed by Freerouting: no tscircuit layout routed at this size (src/tools/freerouting.ts)"] : []),
		...drcLines(s.artifacts.board?.drc),
		...groundEndNotes(s.artifacts.board?.longCapPaths),
		`- Bring-up: ${writeBench(outDir, snapshot, s.artifacts.board) ?? "not written (no outline yet)"} (bench.json beside it: pads, rails, flashing, expected I2C devices)`,
		...(s.artifacts.board?.debugPortDropped ? [`- Debug footprint: left off this board, ${s.artifacts.board.debugPortDropped}. A bigger board or fewer parts brings it back; requirements.debugPort false makes it explicit`] : []),
		enclosureMode(v) === "case" ? `- Enclosure: ${s.artifacts.enclosure?.stlPath ?? "not built"}` : `- Enclosure: none (requirements.enclosure "${enclosureMode(v)}")${enclosureMode(v) === "own" ? `; mechanical interface: ${writeInterface(outDir, snapshot, s.artifacts.board?.stepPath ?? null) ?? "not written (no outline yet)"}` : ""}`,
		...printLines(s.artifacts.enclosure, stubbed),
		`- ${v.cnc ? `${PRODUCT}'s app firmware (Arduino; not what the machine runs, see Machine firmware)` : "Firmware"}: ${!s.artifacts.firmware ? "not built" : isStub(s.artifacts.firmware) ? "stubbed (pins from the contract, not compiled)" : s.artifacts.firmware.ok ? "compiles" : "does NOT compile"}`,
		...(v.model?.sensor === "microphone" && s.artifacts.firmware && !isStub(s.artifacts.firmware) ? [`- Data-collection firmware: \`npm run bringup -- collect-firmware ${outDir}\` builds it for this design's sensor path (docs/edge-ai.md)`] : []),
		bootLine(join(outDir, "trace.jsonl"), env, stubbed, Boolean(v.mechanics && v.motion), s.artifacts.drive, v.parts),
		simulationLine(outDir, env),
		...machineFwLines(s.artifacts.machinefw),
		...cncSimLines(s.artifacts.cncsim),
		sourcingLine(join(outDir, "bom.json")),
		...Object.entries(s.artifactFailures).map(([k, e]) => `- ${k} failed: ${failureLine(e)}`),
		``,
		...fabSection(s, stubbed),
		...(opts.bench ? bringupSection(join(outDir, "trace.jsonl")) : []),
		`## Coordination`,
		`- Contract changes: ${c["contract.changed"] ?? 0}`,
		`- Change requests held by interception: ${c["change.proposed"] ?? 0} (approved ${c.approved ?? 0}, rejected ${c.rejected ?? 0}${opts.mock ? "; by scripted owners" : ""})`,
		`- Consistency checks: ${c["consistency.checked"] ?? 0}; violations caught along the way: ${c.violationsSeen ?? 0}`,
		...(c.warningsSeen ? [`- Team library warnings seen along the way: ${c.warningsSeen}`] : []),
		`- Artifacts built: ${c["artifact.ready"] ?? 0}; failed builds: ${c["artifact.failed"] ?? 0}; agent crashes: ${c["agent.halted"] ?? 0}`,
		``,
		...planSection(outDir),
		`## Environment`,
		"```",
		describeEnv(env),
		"```",
		``,
	]
	const path = join(outDir, "report.md")
	// The run's own files run-relative ("trajectory in drive/rev-5/trajectory.json"), the tools' paths under ~, never the
	// machine's user or host name: report.md is published with the design (S16).
	writeFileSync(path, stripMachineText(lines.join("\n"), machineIds(outDir), { log: true }))
	return path
}

// A capacitor's GND end over its bound in track that the pour joins (or whose pour wasn't read): a note, not a warning
// (judgeGroundEnds; lead-2, 10 Dec 2026). One the pour doesn't join is the decoupling-copper-long warning instead.
export function groundEndNotes(paths: { label: string; mm: number | null; bound: number; ground: boolean; pour?: string }[] | undefined): string[] {
	return (paths ?? [])
		.filter((c) => c.ground && c.mm !== null && c.pour !== "apart")
		.map((c) => `- Note: ${selectorWords(c.label)}: ${c.mm!.toFixed(2)} mm of track, over its ${c.bound} mm bound; ${c.pour === "joined" ? "the ground pour joins the two pads, so the return runs through the pour" : "the ground pour wasn't read on this machine (no KiCad), so the pour's join is unchecked"}`)
}

function drcLines(drc: import("./tools/drc.ts").DrcSummary | null | undefined): string[] {
	if (drc === undefined) return []
	if (drc === null) return ["- Design rules (KiCad): not checked (KiCad could not run)"]
	const types = Object.entries(drc.byType).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(", ")
	const own = Object.entries(drc.ownFootprint ?? {}).map(([ref, n]) => `${n === drc.errors ? `${n} of them` : n} inside ${ref}'s own footprint`)
	return [`- Design rules (KiCad, ${drc.rules}): ${drc.errors} errors, ${drc.warnings} warnings, ${drc.unconnected} unconnected${types ? ` (${types})` : ""}${own.length ? `; ${own.join(", ")} (its vendor land pattern against the fab's generic rule, not the layout)` : ""}${drc.exemptions?.length ? `; ${drc.exemptions.length} rule${drc.exemptions.length === 1 ? "" : "s"}: ${drc.exemptions.join("; ")}` : ""}`, ...(drc.bodyCopper ? [`- Warning: ${bodyCopperNote(drc.bodyCopper)} (${drc.bodyCopper.items} track or via item${drc.bodyCopper.items === 1 ? "" : "s"})`] : [])]
}
export const drcReportLinesForTest = drcLines

// A paid run's plan against what it took (runner/plan-actual.ts); nothing for a run without an approved plan.
function planSection(outDir: string): string[] {
	const v = planVsActual(outDir)
	return v ? [`## Plan and actual`, `- ${planVsActualText(v)}`, ...(v.planned.runTime ? [`- ${v.planned.runTime}`] : []), ``] : []
}
