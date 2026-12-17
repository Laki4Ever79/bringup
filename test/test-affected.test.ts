// npm run test:affected (scripts/test-affected.ts): which tests a change touches.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { affectedTests, importGraph } from "../scripts/test-affected.ts"

function repo(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "affected-"))
	for (const [p, text] of Object.entries(files)) {
		mkdirSync(join(root, p, ".."), { recursive: true })
		writeFileSync(join(root, p), text)
	}
	return root
}

// Fixture sources, spelled so this file's own import scan doesn't read them as imports of the real repo.
const F = "fr" + "om"
const root = repo({
	"src/mcu/solver.ts": "export const s = 1\n",
	"src/mcu/select.ts": `import { s } ${F} "./solver.ts"\nexport const r = s\n`,
	"src/codegen/circuit.ts": `import {\n  s,\n} ${F} "../mcu/solver.ts"\nexport const c = s\n`,
	"src/board.ts": `import { c } ${F} "./codegen/circuit.ts"\nexport const b = c\n`,
	"src/types.ts": "export type T = number\n",
	"test/solver.test.ts": `import { s } ${F} "../src/mcu/solver.ts"\nimport type { T } ${F} "../src/types.ts"\n`,
	"test/select.test.ts": `import { r } ${F} "../src/mcu/select.ts"\n`,
	"test/circuit.test.ts": `const m = await imp${"ort"}("../src/codegen/circuit.ts")\n`,
	"test/board.test.ts": `import { b } ${F} "../src/board.ts"\n`,
	"test/board-build.int.test.ts": "// builds boards from files read at run time\n",
})
const graph = importGraph(root)
const names = (t: string[]) => t.map((f) => f.slice(5, -8))

test("a change runs the tests that import it and those of the modules beside it that use it", () => {
	// circuit.ts imports the solver from another directory: its tests come with --wide.
	assert.deepEqual(names(affectedTests(["src/mcu/solver.ts"], graph, root, 1, {})), ["select", "solver"])
	assert.deepEqual(names(affectedTests(["src/mcu/solver.ts"], graph, root, 2, {})), ["circuit", "select", "solver"])
})

test("the hand list covers what imports can't show, for the file and the modules that import it", () => {
	const hand = { "src/codegen/circuit.ts": ["board-build.int"] }
	assert.deepEqual(names(affectedTests(["src/codegen/circuit.ts"], graph, root, 1, hand)), ["board-build.int", "circuit"])
	assert.ok(names(affectedTests(["src/mcu/solver.ts"], graph, root, 1, hand)).includes("board-build.int"))
})

test("type-only imports don't count; --wide and --deep follow longer chains", () => {
	assert.deepEqual(affectedTests(["src/types.ts"], graph, root), [])
	assert.ok(!names(affectedTests(["src/mcu/solver.ts"], graph, root, 1, {})).includes("board"))
	assert.ok(names(affectedTests(["src/mcu/solver.ts"], graph, root, Infinity, {})).includes("board"))
})

test("a changed test runs itself", () => {
	assert.deepEqual(names(affectedTests(["test/board.test.ts"], graph, root, 1, {})), ["board"])
})

// A doc a test reads by name (readFileSync of docs/x.md) is reached by no import, so a docs-only change ran none of its
// tests: 26bebe65 reworded docs/shop-keys.md and left nexar.test red on adopt (lead-2, 8 Dec 2026). Every such read in
// the real tests must be in the hand list.
test("every docs file a test reads by name selects that test", async () => {
	const { readdirSync, readFileSync } = await import("node:fs")
	const { HAND } = await import("../scripts/test-affected.ts")
	const ROOT = join(import.meta.dirname, "..")
	const READ = /readFileSync|new URL|resolve\(|join\(/
	const NAMED = [/["'`](?:\.\.\/)?docs\/([\w./-]+\.md)["'`]/g, /["'`]docs["'`]\s*,\s*["'`]([\w.-]+\.md)["'`]/g]
	const missing: string[] = []
	for (const f of readdirSync(join(ROOT, "test")).filter((n) => n.endsWith(".test.ts"))) {
		for (const line of readFileSync(join(ROOT, "test", f), "utf8").split("\n")) {
			if (!READ.test(line)) continue
			for (const re of NAMED) for (const m of line.matchAll(re)) {
				const doc = `docs/${m[1]}`
				if (/(^|\/)(zz-|x\.md|a\.md)/.test(doc)) continue // fixtures a test writes itself
				if (!affectedTests([doc], new Map(), ROOT, 1, HAND).includes(`test/${f}`)) missing.push(`${doc} → test/${f}`)
			}
		}
	}
	assert.deepEqual([...new Set(missing)], [])
})

// lead-2, 9 Dec 2026: a catalog data file is read at run time, so no import reaches its tests; the hand list maps each
// catalog/*.json to every test that names it, and this keeps it so (a change to the parts catalog listed 27 tests and missed some).
test("every test that names a catalog data file is in that file's hand-list entry", async () => {
	const { readdirSync, readFileSync } = await import("node:fs")
	const { HAND } = await import("../scripts/test-affected.ts")
	const root = join(import.meta.dirname, "..")
	const tests = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.ts"))
	const missing: string[] = []
	for (const data of readdirSync(join(root, "catalog")).filter((f) => f.endsWith(".json"))) {
		const listed = HAND[`catalog/${data}`] ?? []
		for (const t of tests) {
			const name = t.slice(0, -".test.ts".length)
			if (readFileSync(join(root, "test", t), "utf8").includes(data) && !listed.includes(name)) missing.push(`catalog/${data}: ${name}`)
		}
	}
	assert.deepEqual(missing, [])
})

// lead-2, 9 Dec 2026: a gate never falls through to the whole suite. `tsx --test` with an empty file list runs every
// test; --run (npm run test:light) with nothing selected refuses and exits non-zero instead.
test("--run with no files selected refuses and exits 2; it never runs the whole suite", async () => {
	const { emptyRunRefusal } = await import("../scripts/test-affected.ts")
	assert.match(emptyRunRefusal([], false)!, /^no files selected: nothing run/)
	assert.match(emptyRunRefusal(["test/board.int.test.ts"], false)!, /^no light files selected/)
	assert.equal(emptyRunRefusal(["test/board.int.test.ts"], true), null)
	assert.equal(emptyRunRefusal(["test/cost.test.ts"], false), null)
	// The CLI itself, on a changed path no test covers: refused before any test starts.
	const { spawnSync } = await import("node:child_process")
	const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/test-affected.ts", "--run", "no-such-dir/nothing-covers-this.txt"], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "" } })
	assert.equal(r.status, 2, r.stderr)
	assert.match(r.stderr, /no files selected: nothing run/)
	assert.doesNotMatch(r.stdout + r.stderr, /test files: \d+ passed/)
})
