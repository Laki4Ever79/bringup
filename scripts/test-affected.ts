// npm run test:affected [-- <file>…] [--run [--heavy]] [--wide | --deep] [--base <ref>]
// The test files a change touches: the tests that import a changed file, plus a hand list for what imports can't show
// (integration tests that build boards or firmware from files read at run time, data and templates). --wide also takes
// tests one module further away, --deep every chain (shared modules reach most of the suite that way). Type-only
// imports don't count: `npm run typecheck` covers those. With no files it takes the change against the base branch
// (default adopt) plus uncommitted and untracked work. --run runs the list, 3 files at a time as the full suite does
// (agent tests time out under more contention), each file under a time limit; .int and .mock files only with --heavy
// (the heavy slot's work), otherwise they are listed as not run.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

// What imports can't show: a changed path (prefix) → test files that exercise it at run time.
export const HAND: Record<string, string[]> = {
	"src/codegen/circuit.ts": ["board-build.int", "space", "debug-port", "en-reset", "bringup-pads", "bench-manifest", "usb-wake", "circuit-codegen"],
	"src/tools/board.ts": ["board-build.int"],
	// The OS smoke runs only in CI; its fixture's drift from the code went unseen for five days (BRI-165). The test spawns
	// bin/bringup-mcp.js, so the add command, its words and the bin aren't in its import graph.
	"scripts/ci-smoke.mjs": ["ci-smoke-fixture", "mcp-gate-light"],
	"src/setup/clients.ts": ["ci-smoke-fixture", "mcp-gate-light"],
	"src/brand/": ["ci-smoke-fixture", "mcp-gate-light"],
	"bin/": ["ci-smoke-fixture", "mcp-gate-light"],
	"src/mcp/": ["mcp-gate-light"],
	"src/connector/": ["ci-smoke-fixture", "mcp-gate-light"],
	// The parts list reaches bom.json through src/agents/bom.ts, two imports from the test (the fasteners merge, 16 Nov
	// 2026: bom.test went untested and failed on adopt).
	"src/tools/robot-parts.ts": ["bom", "robot-parts"],
	"catalog/mcu/": ["mcu-profile", "mcu-solver", "mcu-board", "mcu-select", "mcu-pins", "mcu-crystal", "mcu-firmware", "mcu-firmware.int"],
	"catalog/parts.json": ["parts-search", "catalog-facts", "bom", "part-roles", "footprint-clearance", "footprint-size"],
	"templates/fw/": ["firmware.int", "mcu-firmware.int", "mcu-firmware-vendors.int", "firmware-codegen"],
	"templates/wokwi/": ["wokwi", "wokwi.int"],
	"templates/fw-arm/": ["arm-firmware", "arm-acceptance.int"],
	// The arm acceptance runs the bridge as a process.
	"py/mech/arm_drive.py": ["arm-acceptance.int"],
	"src/dashboard/": ["dashboard", "system-page"],
	// The live simulation session runs py/mech/live.py as a process; the mission-control panel is loaded by the page.
	"py/mech/live.py": ["sim-session.int"],
	"src/dashboard/sim-panel.js": ["sim-panel"],
	// The run page reaches the robot view (world3d.js, ses.js) at run time, not by import.
	"src/dashboard/page.html": ["robot-view.browser", "dashboard-ui-cleanup"],
	"src/dashboard/world3d.js": ["robot-view.browser"],
	"src/dashboard/ses.js": ["dashboard-ui-cleanup", "robot-view.browser"],
	"examples/": ["starters", "examples"],
	// A bought compute board is read from its module record at run time (src/system/bought.ts).
	"catalog/modules/": ["modules", "system-bought", "compute-checks", "carrier", "system-facts", "compute-view.browser"],
	// The compute checks read the bought regulators and packs at run time.
	"catalog/mechanics.json": ["compute-checks", "system-bought", "bom", "robot-parts", "mech-catalog", "mech-chassis", "mech-checks", "cnc-catalog", "cnc-contract"],
	"src/tools/renode.ts": ["mcu-sim", "mcu-system-link.int"],
	"src/system/linktest.ts": ["system-link.int", "mcu-system-link.int", "linktest-i2c.int", "linktest-usb.int"],
}

// Static imports and re-exports (group 1 set: type-only) and dynamic import()s of relative paths.
const STATIC = /\b(?:import|export)\s+(type\s+)?(?:[\w*{}\s,]+?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']/g
const DYNAMIC = /\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']/g

function walk(dir: string, out: string[] = []): string[] {
	if (!existsSync(dir)) return out
	for (const name of readdirSync(dir)) {
		if (name === "node_modules" || name.startsWith(".")) continue
		const p = join(dir, name)
		if (statSync(p).isDirectory()) walk(p, out)
		else if (/\.(m?ts|tsx)$/.test(name)) out.push(p)
	}
	return out
}

// file (repo-relative) → the repo-relative files it imports.
export function importGraph(root: string, dirs = ["src", "test", "scripts", "perf"]): Map<string, string[]> {
	const graph = new Map<string, string[]>()
	for (const abs of dirs.flatMap((d) => walk(join(root, d)))) {
		const deps: string[] = []
		const text = readFileSync(abs, "utf8")
		const specs = [...[...text.matchAll(STATIC)].filter((m) => !m[1]).map((m) => m[2]), ...[...text.matchAll(DYNAMIC)].map((m) => m[1])]
		for (const spec of specs) {
			const target = resolve(dirname(abs), spec)
			const hit = [target, `${target}.ts`, join(target, "index.ts")].find((p) => existsSync(p) && statSync(p).isFile())
			if (hit) deps.push(relative(root, hit))
		}
		graph.set(relative(root, abs), deps)
	}
	return graph
}

const isTest = (f: string) => /^test\/.*\.test\.ts$/.test(f)
const testFile = (name: string) => `test/${name}.test.ts`

// The test files reached from the changed files; sorted, existing only. A changed file's tests are the tests that
// import it, and the tests of the modules in its directory that import it directly (select.ts uses solver.ts:
// mcu-select tests both); not src/ itself, where main.ts imports everything.
// The hand list applies to the changed file and to every module that imports it (pins.ts → circuit.ts → board
// tests). depth 2 (--wide) takes the tests of every importing module; Infinity (--deep) follows every chain, which
// for shared modules (types, pin names) is most of the suite.
export function affectedTests(changed: string[], graph: Map<string, string[]>, root: string, depth = 1, hand = HAND): string[] {
	const importers = new Map<string, string[]>()
	for (const [file, deps] of graph) for (const d of deps) importers.set(d, [...(importers.get(d) ?? []), file])
	const of = (f: string) => importers.get(f) ?? []
	const tests = new Set<string>()
	const addHand = (f: string) => {
		for (const [prefix, names] of Object.entries(hand)) if (f === prefix || (prefix.endsWith("/") && f.startsWith(prefix))) names.forEach((n) => tests.add(testFile(n)))
	}
	for (const origin of changed) {
		if (isTest(origin)) tests.add(origin)
		addHand(origin)
		// Modules whose tests count: the file, its direct importers in its directory, and with depth ≥ 2 every importer.
		const reach = new Map<string, number>([[origin, 0]])
		const queue = [origin]
		while (queue.length) {
			const f = queue.shift()!
			const d = reach.get(f)!
			for (const imp of of(f)) {
				if (isTest(imp) || reach.has(imp)) continue
				if (d === 0) addHand(imp)
				const beside = d === 0 && dirname(origin) !== "src" && dirname(imp) === dirname(origin)
				if (beside || d + 1 < depth) { reach.set(imp, d + 1); queue.push(imp) }
			}
		}
		for (const f of reach.keys()) for (const imp of of(f)) if (isTest(imp)) tests.add(imp)
	}
	return [...tests].filter((t) => existsSync(join(root, t))).sort()
}

function changedFiles(root: string, base: string): string[] {
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)
	return [...new Set([...git("diff", "--name-only", `${base}...HEAD`), ...git("diff", "--name-only", "HEAD"), ...git("ls-files", "--others", "--exclude-standard")])]
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const root = resolve(dirname(new URL(import.meta.url).pathname), "..")
	const args = process.argv.slice(2)
	const run = args.includes("--run")
	const bi = args.indexOf("--base")
	const base = bi >= 0 ? args[bi + 1] : "adopt"
	const files = args.filter((a, i) => !a.startsWith("--") && (bi < 0 || i !== bi + 1))
	const changed = files.length ? files.map((f) => relative(root, resolve(f))) : changedFiles(root, base)
	const tests = affectedTests(changed, importGraph(root), root, args.includes("--deep") ? Infinity : args.includes("--wide") ? 2 : 1)
	const unit = tests.filter((t) => !/\.(int|browser|mock)\.test\.ts$/.test(t))
	const slow = tests.filter((t) => !unit.includes(t))
	console.error(`${changed.length} changed file(s) → ${unit.length} unit + ${slow.length} integration/browser test file(s)`)
	for (const t of tests) console.log(t)
	if (run && tests.length) {
		// Heavy files (board and firmware builds, simulators, mock runs) start only with --heavy, in the session's heavy
		// slot: a bare --run pulled three firmware .int files into a shared machine outside the slot (1 Dec 2026). Without
		// it they are listed, not run, and the slow unit tests (BRINGUP_SLOW) stay skipped too.
		const heavyOk = args.includes("--heavy")
		const { light, heavy } = splitHeavy(tests)
		if (heavy.length && !heavyOk) console.error(`needs the heavy slot, not run (run them with --heavy in your slot):\n${heavy.map((t) => `  ${t}`).join("\n")}`)
		const toRun = heavyOk ? tests : light
		// BRINGUP_TEST_CONCURRENCY: fewer files at once when the machine is shared (several sessions' builds, 16 Nov 2026).
		const concurrency = Math.max(1, Number(process.env.BRINGUP_TEST_CONCURRENCY) || 3)
		const r = toRun.length ? await runTestFiles(toRun, { cwd: root, concurrency, env: { ...(heavyOk ? { BRINGUP_SLOW: "1" } : {}), MOZAIK_CREDENTIALS_FILE: "/dev/null", MOZAIK_API_KEY: "" } }) : { failed: [], timedOut: [] }
		process.exit(r.failed.length || r.timedOut.length ? 1 : 0)
	}
}

// The files that need the heavy slot: integration tests (they build boards and firmware, run simulators) and mock runs.
export function splitHeavy(tests: string[]): { light: string[]; heavy: string[] } {
	const heavy = tests.filter((t) => /\.(int|mock)\.test\.ts$/.test(t))
	return { light: tests.filter((t) => !heavy.includes(t)), heavy }
}

// Each test file in its own process with a wall-clock limit, `concurrency` at a time: a file over its limit is killed
// (its whole process group) and reported as timed out by name. One file that never exited (a scripted run that never
// settled kept board-move.test.ts alive) held a session's gate, and the machine, for 3 h 44 min (1 Dec 2026).
// Limits: BRINGUP_TEST_FILE_MIN (default 15) for a unit file, BRINGUP_SLOW_TEST_FILE_MIN (default 60) for an
// .int/.browser/.mock one, minutes.
export function fileLimitMs(file: string, env: Record<string, string | undefined> = process.env): number {
	const slow = /\.(int|browser|mock)\.test\.ts$/.test(file)
	const min = Number(slow ? env.BRINGUP_SLOW_TEST_FILE_MIN : env.BRINGUP_TEST_FILE_MIN) || (slow ? 60 : 15)
	return min * 60_000
}
export async function runTestFiles(files: string[], o: { cwd: string; concurrency: number; env?: Record<string, string>; limitMs?: (file: string) => number; log?: (s: string) => void }): Promise<{ passed: string[]; failed: string[]; timedOut: string[] }> {
	const log = o.log ?? ((t: string) => process.stdout.write(t))
	const out = { passed: [] as string[], failed: [] as string[], timedOut: [] as string[] }
	const queue = [...files]
	const one = (file: string) => new Promise<void>((done) => {
		// tsx by its own path (found from this repo, whatever the cwd), and without NODE_TEST_CONTEXT: a file started from
		// inside a test run would report to that run instead of exiting with its own result.
		const env: Record<string, string | undefined> = { ...process.env, ...o.env }
		delete env.NODE_TEST_CONTEXT
		const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--test", file], { cwd: o.cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env })
		let text = ""
		child.stdout!.on("data", (d) => (text += d))
		child.stderr!.on("data", (d) => (text += d))
		let late = false
		const timer = setTimeout(() => { late = true; try { process.kill(-child.pid!, "SIGKILL") } catch {} }, (o.limitMs ?? fileLimitMs)(file))
		child.on("close", (code) => {
			clearTimeout(timer)
			const limit = Math.round((o.limitMs ?? fileLimitMs)(file) / 60_000 * 10) / 10
			log(`${text}${late ? `✖ ${file}: timed out after ${limit} min (killed)\n` : ""}`)
			;(late ? out.timedOut : code === 0 ? out.passed : out.failed).push(file)
			done()
		})
	})
	await Promise.all(Array.from({ length: Math.min(o.concurrency, files.length) }, async () => { for (let f = queue.shift(); f; f = queue.shift()) await one(f) }))
	log(`\ntest files: ${out.passed.length} passed, ${out.failed.length} failed${out.failed.length ? ` (${out.failed.join(", ")})` : ""}, ${out.timedOut.length} timed out${out.timedOut.length ? ` (${out.timedOut.join(", ")})` : ""}\n`)
	return out
}
