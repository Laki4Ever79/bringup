// test:affected --run runs each file in its own process under a wall-clock limit (scripts/test-affected.ts): a file that
// never exits is killed and reported by name instead of holding the machine (a 3 h 44 min gate, 1 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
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

// A heavy run in a worktree without .venv and tools linked "passed" with every firmware build skipped ("pio not
// found"; lead-5's slot, 8 Dec 2026). In the heavy slot a toolchain skip is a failure that names the missing link; a
// plain run may still skip. Other skips (slow, Wokwi off) stay skips.
test("in the heavy slot, a test skipped for a missing toolchain fails its file and says what's missing", { timeout: 60_000 }, async () => {
	const d = tempDir()
	writeFileSync(join(d, "fw.int.test.ts"), `import { test } from "node:test"\ntest("builds", { skip: "pio not found" }, () => {})\ntest("other", () => {})\n`)
	writeFileSync(join(d, "slow.int.test.ts"), `import { test } from "node:test"\ntest("slow one", { skip: "slow: runs in npm run test:slow" }, () => {})\n`)
	let text = ""
	const heavy = await runTestFiles(["fw.int.test.ts", "slow.int.test.ts"], { cwd: d, concurrency: 2, toolchainSkipFails: true, log: (s) => (text += s) })
	assert.deepEqual(heavy, { passed: ["slow.int.test.ts"], failed: ["fw.int.test.ts"], timedOut: [] })
	assert.match(text, /✖ fw\.int\.test\.ts: skipped for a missing toolchain, which fails in the heavy slot: pio not found/)
	const plain = await runTestFiles(["fw.int.test.ts"], { cwd: d, concurrency: 1, log: () => {} })
	assert.deepEqual(plain.passed, ["fw.int.test.ts"], "a plain run may still skip")
	// What's missing at the repo root, by name.
	assert.deepEqual(testAffected.missingToolchain(d), [".venv (PlatformIO, the Python tools)", "tools (QEMU, grblHAL, FluidNC, Freerouting)"])
	assert.deepEqual(testAffected.toolchainSkips("﹣ a (1ms) # needs PlatformIO, QEMU and .venv with MuJoCo\n﹣ b (1ms) # Wokwi excluded for now (the user, 15 Nov)\n﹣ c (2ms) # tools/qemu not installed\n"), ["needs PlatformIO, QEMU and .venv with MuJoCo", "tools/qemu not installed"])
})

// lead-2, 9 Dec 2026: tests never see the user's caches. Every runner hands its test files a fresh XDG_CACHE_HOME (the
// LCSC day cache lives under it and can mark a part not orderable).
test("a runner's test file sees a fresh temp XDG_CACHE_HOME, never the user's; npm test and test:slow set one too", { timeout: 60_000 }, async () => {
	const { readFileSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const d = tempDir()
	writeFileSync(join(d, "xdg.test.ts"), `import { test } from "node:test"\nimport assert from "node:assert/strict"\ntest("xdg", () => { const x = process.env.XDG_CACHE_HOME ?? ""; assert.ok(x.startsWith(${JSON.stringify(tmpdir())}) && x.includes("bringup-test-cache-"), x) })\n`)
	const saved = process.env.XDG_CACHE_HOME
	process.env.XDG_CACHE_HOME = join(d, "users-cache")
	try {
		let text = ""
		const r = await runTestFiles(["xdg.test.ts"], { cwd: d, concurrency: 1, log: (s) => (text += s) })
		assert.deepEqual(r.passed, ["xdg.test.ts"], text)
	} finally {
		if (saved === undefined) delete process.env.XDG_CACHE_HOME
		else process.env.XDG_CACHE_HOME = saved
	}
	const root = join(import.meta.dirname, "..")
	assert.match(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.test, /^XDG_CACHE_HOME=\$\(mktemp -d\) /)
	assert.match(readFileSync(join(root, "scripts/test-slow.ts"), "utf8"), /\.\.\.isolatedCacheEnv\(\)/)
})

// lead-2, 9 Dec 2026: 20 browser files skipped with "no Playwright Chromium" under an isolated HOME, and the run read
// green. A browser file that skips for a missing browser fails its run; the runner finds the login user's browsers.
test("a browser file skipped for no Playwright Chromium fails its run; the runner points Playwright at the user's cache", { timeout: 60_000 }, async () => {
	const d = tempDir()
	writeFileSync(join(d, "page.browser.test.ts"), `import { test } from "node:test"\ntest("walks the page", { skip: "no Playwright Chromium" }, () => {})\n`)
	writeFileSync(join(d, "norun.browser.test.ts"), `import { test } from "node:test"\ntest("walks a run", { skip: "no recorded run rover-fresh" }, () => {})\n`)
	let text = ""
	const r = await runTestFiles(["page.browser.test.ts", "norun.browser.test.ts"], { cwd: d, concurrency: 2, log: (s) => (text += s) })
	assert.deepEqual(r, { passed: ["norun.browser.test.ts"], failed: ["page.browser.test.ts"], timedOut: [] })
	assert.match(text, /✖ page\.browser\.test\.ts: skipped for a missing toolchain, which fails a browser file's run: no Playwright Chromium/)
	const home = tempDir()
	assert.deepEqual(testAffected.playwrightEnv({}, home), {}, "no cache there: nothing set")
	mkdirSync(join(home, ".cache", "ms-playwright"), { recursive: true })
	assert.deepEqual(testAffected.playwrightEnv({}, home), { PLAYWRIGHT_BROWSERS_PATH: join(home, ".cache", "ms-playwright") })
	assert.deepEqual(testAffected.playwrightEnv({ PLAYWRIGHT_BROWSERS_PATH: "/x" }, home), {}, "a caller's own setting stands")
})

// lead-3, 10 Dec 2026: the command line sat mid-file and awaited the run before `const TOOLCHAIN_SKIP` was initialized,
// so every heavy or browser --run crashed after its first file, and no test ran the command line itself. This one runs
// the real script, as a process, on a copy with two browser files: one skips for no Playwright Chromium (the path that
// crashed), one passes. It must reach the result: the skip fails its file, the summary prints, exit 1.
test("the real command line runs browser files to the end: a Playwright skip fails its file, the summary prints", { timeout: 120_000 }, () => {
	const repo = join(import.meta.dirname, "..")
	const d = tempDir()
	mkdirSync(join(d, "scripts"))
	mkdirSync(join(d, "test"))
	copyFileSync(join(repo, "scripts", "test-affected.ts"), join(d, "scripts", "test-affected.ts"))
	symlinkSync(join(repo, "node_modules"), join(d, "node_modules"))
	writeFileSync(join(d, "package.json"), JSON.stringify({ type: "module" }))
	writeFileSync(join(d, "test", "page.browser.test.ts"), `import { test } from "node:test"\ntest("walks the page", { skip: "no Playwright Chromium" }, () => {})\n`)
	writeFileSync(join(d, "test", "ok.browser.test.ts"), `import { test } from "node:test"\ntest("fine", () => {})\n`)
	const r = spawnSync(process.execPath, ["--import", "tsx", join(d, "scripts", "test-affected.ts"), "--run", "test/page.browser.test.ts", "test/ok.browser.test.ts"],
		{ cwd: d, encoding: "utf8", timeout: 100_000, env: { ...process.env, BRINGUP_TEST_CONCURRENCY: "1" } })
	const out = `${r.stdout}${r.stderr}`
	assert.doesNotMatch(out, /ReferenceError|before initialization/, out)
	assert.match(out, /✖ test\/page\.browser\.test\.ts: skipped for a missing toolchain/, out)
	assert.match(out, /test files: 1 passed, 1 failed/, out)
	assert.equal(r.status, 1, out)
})

// lead-2, 10 Dec 2026: lead-5's CHANGELOG.md-only commit selected 522 unit files. `npm run test:light` with no --base
// compared it with the local adopt branch, 261 commits stale, so every merged change since counted as changed. This runs
// the real command line, as a process, on a repo whose local adopt is stale and whose private/adopt is current: with no
// --base it compares with private/adopt, and the changelog-only change selects no test.
test("with no --base the command line compares with private/adopt, not a stale local adopt", { timeout: 120_000 }, () => {
	const repo = join(import.meta.dirname, "..")
	const d = tempDir()
	const git = (...a: string[]) => {
		const r = spawnSync("git", a, { cwd: d, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
		assert.equal(r.status, 0, r.stderr)
	}
	mkdirSync(join(d, "scripts"))
	mkdirSync(join(d, "src"))
	mkdirSync(join(d, "test"))
	copyFileSync(join(repo, "scripts", "test-affected.ts"), join(d, "scripts", "test-affected.ts"))
	writeFileSync(join(d, "package.json"), JSON.stringify({ type: "module" }))
	writeFileSync(join(d, ".gitignore"), "node_modules\n")
	writeFileSync(join(d, "CHANGELOG.md"), "# Changelog\n")
	git("init", "-q", "-b", "adopt")
	git("add", "-A")
	git("commit", "-q", "-m", "old")
	// Others' work merged since the local adopt was last moved: a module and its test.
	writeFileSync(join(d, "src", "mod.ts"), "export const x = 1\n")
	writeFileSync(join(d, "test", "mod.test.ts"), `import { test } from "node:test"\nimport { x } from "../src/mod.ts"\ntest("x", () => void x)\n`)
	git("checkout", "-q", "-b", "work")
	git("add", "-A")
	git("commit", "-q", "-m", "merged by others")
	git("update-ref", "refs/remotes/private/adopt", "HEAD")
	writeFileSync(join(d, "CHANGELOG.md"), "# Changelog\n\n## 0.4.4\n")
	git("commit", "-q", "-am", "changelog only")
	symlinkSync(join(repo, "node_modules"), join(d, "node_modules"))
	const run = (...a: string[]) => {
		const r = spawnSync(process.execPath, ["--import", "tsx", join(d, "scripts", "test-affected.ts"), "--unit", ...a], { cwd: d, encoding: "utf8", timeout: 100_000 })
		return `${r.stdout}${r.stderr}`
	}
	const out = run()
	assert.match(out, /^1 changed file\(s\) vs private\/adopt \(1 commit\(s\) ahead\) → 0 unit \+ 0 integration\/browser test file\(s\)$/m, out)
	// The stale branch, named, still shows what it compares: the merged module's test, and how far back it reaches.
	const stale = run("--base", "adopt")
	assert.match(stale, /^3 changed file\(s\) vs adopt \(2 commit\(s\) ahead\) → 1 unit/m, stale)
	// Someone pushed after this branch was rebased: HEAD is no longer on top of the base tip, and the line says so.
	git("checkout", "-q", "-b", "later", "private/adopt")
	writeFileSync(join(d, "later.md"), "pushed by another session\n")
	git("add", "later.md")
	git("commit", "-q", "-m", "pushed later")
	git("update-ref", "refs/remotes/private/adopt", "HEAD")
	git("checkout", "-q", "work")
	const behind = run()
	assert.match(behind, /^1 changed file\(s\) vs private\/adopt \(1 commit\(s\) ahead, 1 behind\) → 0 unit/m, behind)
})

// lead-2, 10 Dec 2026: 131c8de0 added tests that read catalog files by name with no hand-list entry, and the check that
// catches that (test/test-affected.test.ts) wasn't selected for a change to tests only. Through the real command line:
// any changed test file brings the hand-list check along; a change with no test file doesn't.
test("the command line selects the hand-list check whenever a test file changes", { timeout: 120_000 }, () => {
	const repo = join(import.meta.dirname, "..")
	const d = tempDir()
	mkdirSync(join(d, "scripts"))
	mkdirSync(join(d, "src"))
	mkdirSync(join(d, "test"))
	copyFileSync(join(repo, "scripts", "test-affected.ts"), join(d, "scripts", "test-affected.ts"))
	symlinkSync(join(repo, "node_modules"), join(d, "node_modules"))
	writeFileSync(join(d, "package.json"), JSON.stringify({ type: "module" }))
	writeFileSync(join(d, "src", "mod.ts"), "export const x = 1\n")
	writeFileSync(join(d, "test", "test-affected.test.ts"), `import { test } from "node:test"\ntest("hand list", () => {})\n`)
	writeFileSync(join(d, "test", "reads-catalog.test.ts"), `import { test } from "node:test"\ntest("reads catalog/x.json", () => {})\n`)
	const list = (...files: string[]) => {
		const r = spawnSync(process.execPath, ["--import", "tsx", join(d, "scripts", "test-affected.ts"), ...files], { cwd: d, encoding: "utf8", timeout: 100_000 })
		return r.stdout.split("\n").filter(Boolean)
	}
	assert.deepEqual(list("test/reads-catalog.test.ts"), ["test/reads-catalog.test.ts", "test/test-affected.test.ts"])
	assert.deepEqual(list("src/mod.ts"), [], "no test file changed: the check isn't added")
})
