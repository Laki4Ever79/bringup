// The Chromium the browser tests drive. Its own module, not test/helpers.ts: nearly every test imports helpers, so a
// change there selects the whole unit suite in test:affected.
import { existsSync, readdirSync } from "node:fs"
import { userInfo } from "node:os"
import { join as joinPath } from "node:path"
// The Chromium the browser tests drive (BRI-188, lead-2, 10 Dec 2026): the newest chromium-* build installed, looked for
// in PLAYWRIGHT_BROWSERS_PATH, then in the login user's own cache (from the password database, so a test run that moves
// HOME can't hide it). We use the build that is installed, on purpose: Playwright 1.65 expects chromium-1254 and only
// chromium-1208 is here, and nothing is downloaded. Each of the 35 browser files had its own copy that looked only under
// homedir(), so an isolated HOME made every one of them skip with "no Playwright Chromium".
export function chromiumBuild(env: Record<string, string | undefined> = process.env, userHome = userInfo().homedir): { exe: string; build: string } | null {
	const roots = [env.PLAYWRIGHT_BROWSERS_PATH, joinPath(userHome, ".cache", "ms-playwright")].filter((r): r is string => !!r && existsSync(r))
	for (const root of roots) {
		const builds = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
		for (const build of builds) {
			const exe = joinPath(root, build, "chrome-linux64", "chrome")
			if (existsSync(exe)) return { exe, build }
		}
	}
	return null
}

let said = false
// The browser tests' Chromium executable, or null (their skip reason then says "no Playwright Chromium"). Says once per
// file which build it found and where.
export function chromiumPath(): string | null {
	const c = chromiumBuild()
	if (c && !said) {
		said = true
		console.error(`browser tests: ${c.build} (${c.exe})`)
	}
	return c?.exe ?? null
}
