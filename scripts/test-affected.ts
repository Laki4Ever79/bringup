// npm run test:affected [-- <file>…] [--run [--heavy]] [--wide | --deep] [--base <ref>, default private/adopt, else adopt]
// The test files a change touches: the tests that import a changed file, plus a hand list for what imports can't show
// (integration tests that build boards or firmware from files read at run time, data and templates). --wide also takes
// tests one module further away, --deep every chain (shared modules reach most of the suite that way). Type-only
// imports don't count: `npm run typecheck` covers those. With no files it takes the change against the base branch
// (default adopt) plus uncommitted and untracked work. --run runs the list, 3 files at a time as the full suite does
// (agent tests time out under more contention), each file under a time limit; .int and .mock files only with --heavy
// (the heavy slot's work), otherwise they are listed as not run.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { dirname, join, relative, resolve } from "node:path"

// What imports can't show: a changed path (prefix) → test files that exercise it at run time.
export const HAND: Record<string, string[]> = {
	"src/codegen/circuit.ts": ["board-build.int", "space", "debug-port", "en-reset", "bringup-pads", "bench-manifest", "usb-wake", "circuit-codegen"],
	"src/tools/board.ts": ["board-build.int"],
	// agent-wake reads every check's `affects: […]` literal under src at run time: a check that changes who it wakes is in
	// no import graph of it (411588d5 left adopt red on decoupling-copper-long → board, 9 Dec 2026).
	"src/": ["agent-wake"],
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
	// Read at run time by name (briefs, catalog data, py scripts, templates, cloud assets), so no import reaches them:
	// each maps to the tests that name it (lead-2's sweep, 8 Dec 2026). Not mapped: briefs/logger.md (39 tests).
	"briefs/arm.md": ["arm-brief"],
	"briefs/beacon.md": ["agents-scripted", "emulator.int", "firmware.int", "plans-api", "public", "system-page"],
	"briefs/blinky.md": ["demo"],
	"briefs/cnc-fluidnc.md": ["cnc-fluidnc"],
	"briefs/cnc.md": ["cnc-contract"],
	"briefs/eurobot-base.md": ["dashboard-docs", "eurobot-rules", "eurobot-starter"],
	"briefs/logger-bare.md": ["enclosure-modes"],
	"briefs/rover-4wd.md": ["skid4"],
	"briefs/rover-pi.md": ["rover-pi"],
	"briefs/rover.md": ["brief-quote", "change-guard", "change-predict", "cloud", "env-load", "mech-agent", "mech-brief", "robot-runtime-facts", "rover-pi", "skid4", "starters", "steer", "system-bought"],
	"briefs/rpi-5-carrier.md": ["carrier", "rover-pi", "starters", "supply-wiring"],
	"briefs/systems/": ["can-bus", "generated-code-markers", "linktest-usb.int", "mcu-system-link.int", "rover-pi", "spec-names-gate", "starters", "system-link.int", "system-page", "system-robot.int", "system"],
	"catalog/footprints/": ["dc-input", "fw-licence"],
	"catalog/price-bounds.json": ["machine-catalog-prices", "line-price"],
	"catalog/rules/": ["eurobot-rules"],
	"catalog/shop-links.json": ["catalog-shops"],
	"catalog/shops.json": ["buyer", "catalog-shops", "cost"],
	"cloud/deploy-remote.sh": ["deploy-remote", "deploy-script"],
	"cloud/deploy.sh": ["deploy-remote", "deploy-script"],
	"cloud/licences/": ["studio-licence"],
	"cloud/node-pin.json": ["installer"],
	"fixtures/bench/": ["bench-py.int"],
	"py/arm.py": ["arm-build.int", "examples"],
	"py/arm_pictures.py": ["arm-build.int"],
	"py/bench.py": ["bench-bridge-client", "bench-open", "bench-py.int"],
	"py/bench_system.py": ["bench-plan"],
	"py/card_picture.py": ["studio-gallery"],
	"py/chassis.py": ["board-screws", "case-refs", "eurobot-starter", "mcp", "mech-chassis", "robot-parts"],
	"py/enclosure.py": ["button-actuation", "case-refs", "enclosure.int", "setup-domains"],
	"py/freeroute.py": ["body-keepout", "ground-fanout.int", "route-copper.int"],
	"py/mech/": ["arm-acceptance.int", "drive-view", "mech-chassis", "mech-mjcf", "sim-scenario", "sim-session.int"],
	"py/quantize.py": ["quantize.int", "verify-model"],
	"py/stills.py": ["arm-build.int", "assembly-stills.int", "stills-groups"],
	"py/benchlib/": ["bench-bridge"],
	"py/tests/": ["bench-bridge"],
	"templates/drivers/": ["driver-host"],
	"templates/fw-rover/": ["bench-commands", "goto-point", "mech-firmware", "opponent-hold", "pca9685", "qemu-target", "rover-firmware-facts", "setup", "status-led", "toolchain"],
	// The kind files are read at run time (src/learn/kinds.ts loadKinds), so no import reaches them.
	// catalog/*.json: every test that names the file is listed (test/test-affected.test.ts keeps it so; lead-2, 9 Dec 2026,
	// after a parts.json change listed 27 tests and missed some that read it).
	"catalog/kinds/": ["learn-kinds", "learn-extract", "learn-runtime", "learn-rule", "learn-learner"],
	// Every test that prices a board from LCSC's dated listing reads this file at run time, not by import (lead-3, 10 Dec
	// 2026: a catalog change selected only lcsc-read, while 11 more tests price from it).
	"catalog/lcsc-prices.json": ["lcsc-read", "board-cost", "build-guide", "cnc-estop", "enclosed-psu", "cost", "mcp", "part-gaps", "printer-printed-parts", "line-price", "datasheet-host-refused", "shop-terms", "lcsc-listed-bought"],
	"catalog/parts.json": ["parts-search", "catalog-facts", "bom", "part-roles", "footprint-clearance", "footprint-size", "learn-kinds", "aht20", "arm-board", "connector-ratings", "d36v50-offboard", "datasheet-host-refused", "dc-input", "enclosed-psu", "footprint-sizes", "hand-parts", "lcsc-read", "learn-catalog", "linktest-can.int", "mcu-firmware.int", "mech-catalog", "part-bodies", "part-unverified", "parts-library", "printer-checks", "printer-printed-parts", "reader-warnings", "studio-reader", "system-mech-i2c", "xt60-polarity", "selector-words", "fuse-holder-footprint", "fuse-lcsc-model", "role-held-has-part", "buyer-words"],
	"templates/fw/": ["firmware.int", "mcu-firmware.int", "mcu-firmware-vendors.int", "firmware-codegen"],
	"templates/wokwi/": ["wokwi", "wokwi.int"],
	"templates/fw-arm/": ["arm-firmware", "arm-acceptance.int"],
	// The arm acceptance runs the bridge as a process.
	"py/mech/arm_drive.py": ["arm-acceptance.int"],
	// html-escape-lint reads every page file by path, so no import edge reaches it (it sat red on adopt, 9 Dec 2026).
	"src/dashboard/": ["dashboard", "system-page", "html-escape-lint"],
	// The live simulation session runs py/mech/live.py as a process; the mission-control panel is loaded by the page.
	"py/mech/live.py": ["sim-session.int"],
	// The printed parts' build and assembly check (BRI-150, BRI-170) run as a process from these tests.
	"py/cnc_printed.py": ["printer-printed-parts"],
	"py/test_cnc_fit.py": ["printer-printed-parts"],
	"src/dashboard/sim-panel.js": ["sim-panel"],
	// The run page reaches the robot view (world3d.js, ses.js) at run time, not by import.
	"src/dashboard/page.html": ["robot-view.browser", "dashboard-ui-cleanup"],
	"src/dashboard/world3d.js": ["robot-view.browser"],
	"src/dashboard/ses.js": ["dashboard-ui-cleanup", "robot-view.browser"],
	"examples/": ["starters", "examples"],
	// A bought compute board is read from its module record at run time (src/system/bought.ts).
	"catalog/modules/": ["modules", "system-bought", "compute-checks", "carrier", "system-facts", "compute-view.browser"],
	// The compute checks read the bought regulators and packs at run time.
	"catalog/mechanics.json": ["compute-checks", "system-bought", "bom", "robot-parts", "mech-catalog", "mech-chassis", "mech-checks", "cnc-catalog", "cnc-contract", "arm-contract", "build-package", "catalog-shops", "drivetrain", "estop", "machine-catalog-prices", "shop-terms", "stall-sag", "system-mech-i2c",
		// Tests that price a recorded design from the catalog (97805819 left build-guide red: it wasn't listed here).
		"build-guide", "board-cost", "buyer", "catalog-held", "cnc-parts-list", "cost", "cost-words", "line-price", "order", "part-gaps", "printer-printed-parts", "sourcing", "studio-reader", "buyer-words", "selector-words"],
	"src/tools/renode.ts": ["mcu-sim", "mcu-system-link.int"],
	"src/system/linktest.ts": ["system-link.int", "mcu-system-link.int", "linktest-i2c.int", "linktest-usb.int"],
	// Docs a test reads by name (test-affected.test.ts keeps this complete): a docs-only change ran none of them, and
	// 26bebe65's shop-keys.md wording left nexar.test red on adopt (8 Dec 2026). The docs pages serve the real folder.
	"docs/": ["studio-docs-public", "studio-built-docs", "dashboard-docs"],
	"docs/shop-keys.md": ["nexar"],
	"docs/parts-check.md": ["robots"],
	"docs/details.md": ["setup"],
	"docs/studio-guide.md": ["studio-guide"],
	"README.md": ["setup"],
	// Read by name (lead-3, 10 Dec 2026): the shops' recorded search forms.
	"catalog/shop-search.json": ["shop-search"],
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
	// A new or changed test may read a catalog file by name, which no import shows, so the hand-list check runs with every
	// change to a test (lead-2, 10 Dec 2026: 131c8de0's buyer-words and selector-words named catalog files with no hand-list
	// entry, and the check that says so wasn't selected, so adopt went red unseen). It takes well under a second.
	if (changed.some(isTest)) tests.add(HAND_CHECK)
	return [...tests].filter((t) => existsSync(join(root, t))).sort()
}
export const HAND_CHECK = "test/test-affected.test.ts"

// The default base: the branch pushes land on, private/adopt, before the local adopt branch (lead-2, 10 Dec 2026:
// lead-5's CHANGELOG.md-only 660869ea selected 522 unit files; `npm run test:light` with no --base compared it with the
// local adopt, 261 commits stale, so 415 files of other people's merged work counted as changed).
export const BASES = ["private/adopt", "adopt"]
export function defaultBase(root: string): string {
	for (const b of BASES) {
		try {
			execFileSync("git", ["rev-parse", "--verify", "--quiet", `${b}^{commit}`], { cwd: root, stdio: "ignore" })
			return b
		} catch {}
	}
	return "HEAD"
}

// Where HEAD stands against the base, for the summary line: commits ahead (a large number means a stale base, not a
// large change) and, when HEAD is not on top of the base tip, commits behind (lead-2, 10 Dec 2026: a session gating on
// an old base sees it). Read from the refs as they are: the script never fetches.
export function baseStanding(root: string, base: string): string {
	try {
		const [behind, ahead] = execFileSync("git", ["rev-list", "--left-right", "--count", `${base}...HEAD`], { cwd: root, encoding: "utf8" }).trim().split(/\s+/).map(Number)
		return behind ? `${ahead} commit(s) ahead, ${behind} behind` : `${ahead} commit(s) ahead`
	} catch {
		return "not comparable"
	}
}

function changedFiles(root: string, base: string): string[] {
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)
	return [...new Set([...git("diff", "--name-only", `${base}...HEAD`), ...git("diff", "--name-only", "HEAD"), ...git("ls-files", "--others", "--exclude-standard")])]
}

// Why a --run has nothing to run, or null when it has files: no test file selected at all, or only heavy ones without
// --heavy. Exits non-zero, so a gate chained with && stops there.
export function emptyRunRefusal(tests: string[], heavyOk: boolean): string | null {
	if (!tests.length) return "no files selected: nothing run (an empty list never means the whole suite); name the files, or check --base"
	if (!heavyOk && !splitHeavy(tests).light.length) return "no light files selected: only heavy ones, which run with --heavy in your slot; nothing run"
	return null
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
// A skipped test's reason that means a missing toolchain (PlatformIO, QEMU, the .venv's tools, a firmware clone in
// tools/, KiCad, tscircuit), not a choice (slow, Wokwi off): its "﹣ name (… ms) # reason" line in the test output.
const TOOLCHAIN_SKIP = /\bpio\b|PlatformIO|QEMU|qemu|\.venv|tools\/|\bclone\b|KiCad|tscircuit|not installed|npm run doctor|Playwright/
export function toolchainSkips(text: string): string[] {
	return [...text.matchAll(/^\s*﹣ .*? # (.+)$/gm)].map((m) => m[1].trim()).filter((r) => TOOLCHAIN_SKIP.test(r))
}
// Where the browser tests find Chromium when a caller moved HOME (lead-3's slot run, 9 Dec 2026: an isolated HOME hid
// ~/.cache/ms-playwright and all 20 browser files skipped, which read as green): the login user's own cache, from the
// password database rather than HOME, unless PLAYWRIGHT_BROWSERS_PATH is already set.
export function playwrightEnv(env: Record<string, string | undefined> = process.env, userHome = userInfo().homedir): Record<string, string> {
	if (env.PLAYWRIGHT_BROWSERS_PATH) return {}
	const cache = join(userHome, ".cache", "ms-playwright")
	return existsSync(cache) ? { PLAYWRIGHT_BROWSERS_PATH: cache } : {}
}

// The toolchain links a worktree needs at its root for the heavy tests (they're symlinked from the main checkout).
export function missingToolchain(root: string): string[] {
	return [
		...(existsSync(join(root, ".venv", "bin", "pio")) ? [] : [".venv (PlatformIO, the Python tools)"]),
		...(existsSync(join(root, "tools")) ? [] : ["tools (QEMU, grblHAL, FluidNC, Freerouting)"]),
	]
}

// toolchainSkipFails: the heavy slot's run, where a test skipped for a missing toolchain fails its file (a run that
// skipped every firmware build looked green: lead-5, 8 Dec 2026). A plain run may still skip.
// Tests never see the user's caches (lead-2, 9 Dec 2026, the standing rule that tests isolate HOME/XDG): each run gets a
// fresh XDG_CACHE_HOME, so a live read the user's runs kept (parts-search.ts lookupLcsc's day cache, which lcsc-read.ts
// reads for a page found gone) never changes a test's answer. HOME stays: the toolchains (PlatformIO, Docker) live
// under it, and nothing on the cache path reads it once XDG_CACHE_HOME is set (gentle-get.ts defaultCacheDir).
// A test that wants a cache sets its own.
// A function declaration, hoisted: the script's main block above calls it before a const here would exist.
export function isolatedCacheEnv(): Record<string, string> {
	return { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "bringup-test-cache-")) }
}
export async function runTestFiles(files: string[], o: { cwd: string; concurrency: number; env?: Record<string, string>; limitMs?: (file: string) => number; log?: (s: string) => void; toolchainSkipFails?: boolean }): Promise<{ passed: string[]; failed: string[]; timedOut: string[] }> {
	const log = o.log ?? ((t: string) => process.stdout.write(t))
	const cacheEnv = isolatedCacheEnv()
	const out = { passed: [] as string[], failed: [] as string[], timedOut: [] as string[] }
	const queue = [...files]
	const one = (file: string) => new Promise<void>((done) => {
		// tsx by its own path (found from this repo, whatever the cwd), and without NODE_TEST_CONTEXT: a file started from
		// inside a test run would report to that run instead of exiting with its own result.
		const env: Record<string, string | undefined> = { ...process.env, ...playwrightEnv(), ...cacheEnv, ...o.env }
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
			// A browser file the runner was asked for never passes by skipping for a missing browser: it fails, in or out of
			// the slot (lead-2, 9 Dec 2026: "a heavy or slot run must fail, not skip, on a missing toolchain").
			const browser = /\.browser\.test\.ts$/.test(file)
			const toolSkips = o.toolchainSkipFails || browser ? [...new Set(toolchainSkips(text))] : []
			log(`${text}${late ? `✖ ${file}: timed out after ${limit} min (killed)\n` : ""}${toolSkips.length ? `✖ ${file}: skipped for a missing toolchain, which fails ${browser && !o.toolchainSkipFails ? "a browser file's run" : "in the heavy slot"}: ${toolSkips.join("; ")}\n` : ""}`)
			;(late ? out.timedOut : code === 0 && !toolSkips.length ? out.passed : out.failed).push(file)
			done()
		})
	})
	await Promise.all(Array.from({ length: Math.min(o.concurrency, files.length) }, async () => { for (let f = queue.shift(); f; f = queue.shift()) await one(f) }))
	log(`\ntest files: ${out.passed.length} passed, ${out.failed.length} failed${out.failed.length ? ` (${out.failed.join(", ")})` : ""}, ${out.timedOut.length} timed out${out.timedOut.length ? ` (${out.timedOut.join(", ")})` : ""}\n`)
	return out
}

// The command line, last in the file: it awaits the run, so every declaration above must be initialized first (lead-3,
// 10 Dec 2026: in the middle of the file it reached toolchainSkips() before `const TOOLCHAIN_SKIP`, and every heavy
// or browser --run crashed after its first file with "Cannot access 'TOOLCHAIN_SKIP' before initialization").
if (import.meta.url === `file://${process.argv[1]}`) {
	const root = resolve(dirname(new URL(import.meta.url).pathname), "..")
	const args = process.argv.slice(2)
	const run = args.includes("--run")
	const bi = args.indexOf("--base")
	const base = bi >= 0 ? args[bi + 1] : defaultBase(root)
	const files = args.filter((a, i) => !a.startsWith("--") && (bi < 0 || i !== bi + 1))
	const changed = files.length ? files.map((f) => relative(root, resolve(f))) : changedFiles(root, base)
	const tests = affectedTests(changed, importGraph(root), root, args.includes("--deep") ? Infinity : args.includes("--wide") ? 2 : 1)
	const unit = tests.filter((t) => !/\.(int|browser|mock)\.test\.ts$/.test(t))
	const slow = tests.filter((t) => !unit.includes(t))
	const vs = files.length ? "" : ` vs ${base} (${baseStanding(root, base)})`
	console.error(`${changed.length} changed file(s)${vs} → ${unit.length} unit + ${slow.length} integration/browser test file(s)`)
	for (const t of tests) console.log(t)
	// --run with nothing to run says so and fails: it never falls through to the whole suite, the way `tsx --test` with an
	// empty file list does (lead-3, 9 Dec 2026: an empty list ran every unit test in another session's heavy slot).
	// --unit (npm run test:light): unit files only; browser files wait for a slot too (they start a browser and a hub).
	const unitOnly = args.includes("--unit")
	const refused = run ? emptyRunRefusal(unitOnly ? unit : tests, args.includes("--heavy")) : null
	if (refused) {
		console.error(refused)
		process.exit(2)
	}
	if (run && tests.length) {
		// Heavy files (board and firmware builds, simulators, mock runs) start only with --heavy, in the session's heavy
		// slot: a bare --run pulled three firmware .int files into a shared machine outside the slot (1 Dec 2026). Without
		// it they are listed, not run, and the slow unit tests (BRINGUP_SLOW) stay skipped too.
		const heavyOk = args.includes("--heavy")
		const { light, heavy } = splitHeavy(tests)
		if (heavy.length && !heavyOk) console.error(`needs the heavy slot, not run (run them with --heavy in your slot):\n${heavy.map((t) => `  ${t}`).join("\n")}`)
		if (unitOnly && light.length > unit.length) console.error(`browser files, not run with --unit (run them alone, niced, in a slot):\n${light.filter((t) => !unit.includes(t)).map((t) => `  ${t}`).join("\n")}`)
		const toRun = unitOnly ? unit : heavyOk ? tests : light
		// BRINGUP_TEST_CONCURRENCY: fewer files at once when the machine is shared (several sessions' builds, 16 Nov 2026).
		const concurrency = Math.max(1, Number(process.env.BRINGUP_TEST_CONCURRENCY) || 3)
		const runsHeavy = heavyOk && heavy.length > 0
		const missing = runsHeavy ? missingToolchain(root) : []
		if (missing.length) console.error(`the heavy tests need these at ${root}, missing (symlink them from the main checkout): ${missing.join(", ")}`)
		const r = toRun.length ? await runTestFiles(toRun, { cwd: root, concurrency, toolchainSkipFails: runsHeavy, env: { ...(heavyOk ? { BRINGUP_SLOW: "1" } : {}), MOZAIK_CREDENTIALS_FILE: "/dev/null", MOZAIK_API_KEY: "" } }) : { failed: [], timedOut: [] }
		process.exit(r.failed.length || r.timedOut.length ? 1 : 0)
	}
}
