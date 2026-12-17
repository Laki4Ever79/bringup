// BRI-188 (lead-2, 10 Dec 2026): the browser tests find the installed Chromium build even when a test run moves HOME.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"
import { tempDir } from "./helpers.ts"
import { chromiumBuild } from "./chromium.ts"

function install(root: string, build: string): string {
	const dir = join(root, build, "chrome-linux64")
	mkdirSync(dir, { recursive: true })
	writeFileSync(join(dir, "chrome"), "")
	return join(dir, "chrome")
}

test("the newest installed chromium-* build: PLAYWRIGHT_BROWSERS_PATH first, then the login user's cache; none: null", () => {
	const home = tempDir()
	const cache = join(home, ".cache", "ms-playwright")
	assert.equal(chromiumBuild({}, home), null, "nothing installed")
	install(cache, "chromium-999")
	const newest = install(cache, "chromium-1208")
	mkdirSync(join(cache, "chromium-1254"), { recursive: true }) // a build folder without its executable doesn't count
	assert.deepEqual(chromiumBuild({}, home), { exe: newest, build: "chromium-1208" })
	const other = tempDir()
	const set = install(other, "chromium-1100")
	assert.deepEqual(chromiumBuild({ PLAYWRIGHT_BROWSERS_PATH: other }, home), { exe: set, build: "chromium-1100" }, "the set path is looked at first")
	assert.deepEqual(chromiumBuild({ PLAYWRIGHT_BROWSERS_PATH: tempDir() }, home), { exe: newest, build: "chromium-1208" }, "an empty set path falls back to the user's cache")
})

test("an isolated HOME doesn't move where the browser is looked for: the user's home comes from the password database", () => {
	const saved = process.env.HOME
	process.env.HOME = tempDir()
	try {
		assert.deepEqual(chromiumBuild({}), chromiumBuild({}, userInfo().homedir))
	} finally {
		process.env.HOME = saved
	}
})
