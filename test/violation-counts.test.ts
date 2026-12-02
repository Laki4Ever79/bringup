// A team library's warnings (severity "warn") are never counted as violations: one shared rule (src/contract/violations.js)
// for the history's trailer, the MCP status, the report and the dashboard. A design with only warnings shows 0.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { blockingCount, isBlocking, openViolations, warningCount } from "../src/contract/violations.js"
import { historyMessage } from "../src/runner/history-repo.ts"
import { writeReport } from "../src/report.ts"
import { BringupState } from "../src/runtime.ts"
import { DEFAULT_RULES } from "../src/parts-library/library.ts"
import { checkPills } from "../src/timeline/model.js"
import { applyLaneEvent, createLanes } from "../src/timeline/lanes.js"
import { statusLine } from "../src/timeline/ripple.js"
import { summarise } from "../src/mcp/server.ts"
import type { Env } from "../src/tools/env.ts"
import { fixtureContract } from "./fixture.ts"
import { tempDir } from "./helpers.ts"

const WARN = { kind: "library-off-library", message: "U2 (SHT40-AD1B-R2) isn't in your team library", fields: ["parts"], affects: [], severity: "warn" }
const at = "2026-12-01T10:00:00.000Z"
const ev = (seq: number, type: string, payload: unknown) => ({ seq, at, type, producerId: "p", payload })
const events = () => [ev(0, "run.started", {}), ev(1, "contract.changed", { field: "parts", version: 1, revision: 1, by: "parts" }), ev(2, "consistency.checked", { revision: 1, violations: [WARN] }), ev(3, "design.settled", { revision: 1, settled: true })]

test("the shared rule: a warning isn't blocking", () => {
	assert.equal(isBlocking(WARN), false)
	assert.equal(isBlocking({ kind: "x" }), true)
	assert.equal(blockingCount([WARN, { kind: "x" }]), 1)
	assert.equal(warningCount([WARN, { kind: "x" }]), 1)
	assert.deepEqual(openViolations(null), [])
})

test("history trailer: violations=0; warnings=1", () => {
	assert.match(historyMessage(events() as never, 1), /^Bringup-Checks: violations=0; warnings=1; drc=none; sim=none$/m)
})

test("MCP status: no open violations, the warning listed apart", () => {
	const s = summarise(events() as never)
	assert.deepEqual(s.violations, [])
	assert.equal(s.warnings.length, 1)
})

test("report: Violations: 0, the warning on its own line and none caught along the way", () => {
	const s = new BringupState(tempDir())
	s.contract.restore(fixtureContract())
	s.library = { library: { dir: "/lib", preferred: [{ role: "mcu", mpn: "ESP32-C3-MINI-1", footprint: "x", pins: [] }], banned: [], rules: { ...DEFAULT_RULES }, problems: [], commit: null, dirty: false }, catalog: [] }
	writeFileSync(join(s.outDir, "trace.jsonl"), events().map((e) => JSON.stringify(e)).join("\n") + "\n")
	const report = readFileSync(writeReport(s.outDir, s, { tsci: null, kicad: null, pio: null } as unknown as Env, true, { noHardware: true }), "utf8")
	assert.match(report, /^Violations: 0$/m)
	assert.match(report, /^Warnings \(they don't hold the design\): \d+$/m)
	assert.match(report, /violations caught along the way: 0$/m)
	assert.match(report, /^- Team library warnings seen along the way: 1$/m)
})

test("dashboard: the consistency pill and lane are ok, the status line has no mismatch", () => {
	const pill = checkPills(events()).find((p: { key: string }) => p.key === "consistency")
	assert.equal(pill.state, "ok")
	assert.equal(pill.count, 0)
	const lanes = createLanes()
	for (const e of events()) applyLaneEvent(lanes, e)
	assert.equal(lanes.consistency.status, "done")
	const line = statusLine({ ripple: null, violations: [WARN], settled: { revision: 1, settled: true }, revision: 1 })
	assert.doesNotMatch(JSON.stringify(line), /off-library|mismatch/)
	// The page's event list and module imports go through the shared module.
	const page = readFileSync(join(import.meta.dirname, "../src/dashboard/page.html"), "utf8")
	assert.match(page, /import \{ blockingCount, warningCount \} from "\/contract\/violations\.js"/)
	assert.match(page, /\$\{blockingCount\(p\.violations\)\} violation\(s\)/)
	// The dashboard serves the shared module to the page.
	assert.match(readFileSync(join(import.meta.dirname, "../src/dashboard/server.ts"), "utf8"), /ENGINE_MODULES = new Set\(\[[^\]]*"\/contract\/violations\.js"/)
})
