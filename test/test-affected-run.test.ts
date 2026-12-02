// test:affected --run runs each file in its own process under a wall-clock limit (scripts/test-affected.ts): a file that
// never exits is killed and reported by name instead of holding the machine (a 3 h 44 min gate, 1 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import * as testAffected from "../scripts/test-affected.ts"
import { fileLimitMs, runTestFiles } from "../scripts/test-affected.ts"
import { tempDir } from "./helpers.ts"

test("a passing, a failing and a never-ending file: each reported, the hung one killed at its limit", { timeout: 60_000 }, async () => {
	const d = tempDir()
	writeFileSync(join(d, "ok.test.ts"), `import { test } from "node:test"\ntest("fine", () => {})\n`)
	writeFileSync(join(d, "bad.test.ts"), `import { test } from "node:test"\nimport assert from "node:assert/strict"\ntest("broken", () => assert.equal(1, 2))\n`)
	// Its test passes, then the process never exits (a run left going), as board-move.test.ts did.
	writeFileSync(join(d, "hang.test.ts"), `import { test } from "node:test"\ntest("passes", () => {})\nsetInterval(() => {}, 1000)\n`)
	let text = ""
	const t0 = Date.now()
	const r = await runTestFiles(["ok.test.ts", "bad.test.ts", "hang.test.ts"], { cwd: d, concurrency: 3, limitMs: () => 4_000, log: (s) => (text += s) })
	assert.deepEqual(r, { passed: ["ok.test.ts"], failed: ["bad.test.ts"], timedOut: ["hang.test.ts"] })
	assert.ok(Date.now() - t0 < 30_000)
	assert.match(text, /✖ hang\.test\.ts: timed out after 0\.1 min \(killed\)/)
	assert.match(text, /test files: 1 passed, 1 failed \(bad\.test\.ts\), 1 timed out \(hang\.test\.ts\)/)
})

test("limits: 15 min for a unit file, 60 for an int/browser/mock one, either set by the environment", () => {
	assert.equal(fileLimitMs("test/a.test.ts", {}), 15 * 60_000)
	assert.equal(fileLimitMs("test/a.int.test.ts", {}), 60 * 60_000)
	assert.equal(fileLimitMs("test/a.browser.test.ts", { BRINGUP_SLOW_TEST_FILE_MIN: "90" }), 90 * 60_000)
	assert.equal(fileLimitMs("test/a.test.ts", { BRINGUP_TEST_FILE_MIN: "5" }), 5 * 60_000)
})

test("heavy files (.int, .mock) are split off: --run starts them only with --heavy", () => {
	const { splitHeavy } = testAffected
	assert.deepEqual(splitHeavy(["test/a.test.ts", "test/b.int.test.ts", "test/c.browser.test.ts", "test/d.mock.test.ts"]), { light: ["test/a.test.ts", "test/c.browser.test.ts"], heavy: ["test/b.int.test.ts", "test/d.mock.test.ts"] })
})
