// Every start control in Bringup Studio goes through one start path (src/dashboard/studio-command.js, to the user's
// machine), never the hub's own start routes, which say "this dashboard can't start runs" in Studio (the user hit it on
// the plan page's Build and Free, 29 Nov). This walks every page file: each one that POSTs to a start route must also
// take the Studio path; and the plan panel's two choices are wired to it.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

const DIR = join(import.meta.dirname, "../src/dashboard")
// The hub's start routes (src/dashboard/server.ts: startRun, continueRun, startSystem, a plan's build).
const START = /fetch\(\s*[`"]\/api\/(runs|systems)[`"]\s*,\s*\{\s*method:\s*"POST"|\/continue`\s*,\s*\{\s*method:\s*"POST"|\/build`\s*,\s*\{\s*method:\s*"POST"/

test("every page that starts a run has the Studio path (studio-command.js) beside it", () => {
	const files = readdirSync(DIR).filter((f) => /\.(html|js)$/.test(f) && f !== "studio-command.js")
	const starters = files.filter((f) => START.test(readFileSync(join(DIR, f), "utf8")))
	assert.ok(starters.length >= 5, `found the start controls: ${starters.join(", ")}`)
	// continue-panel.js is the machine's own hub panel: page.html mounts studio-command.js instead in Studio.
	const studioPath = (f: string) => /studio-command\.js/.test(readFileSync(join(DIR, f), "utf8"))
	const missing = starters.filter((f) => !studioPath(f) && !(f === "continue-panel.js" && studioPath("page.html")))
	assert.deepEqual(missing, [], `start controls without the Studio path: ${missing.join(", ")}`)
})

test("the plan panel's Free draft and Real AI models go to the machine in Studio, and say what each costs", () => {
	const src = readFileSync(join(DIR, "plan-panel.js"), "utf8")
	assert.match(src, /if \(STUDIO\) \{[\s\S]*?\$\("free"\)\.dataset\.cmd = "mock"[\s\S]*?\$\("go"\)\.dataset\.cmd = "plan"[\s\S]*?mountStudioCommand/)
	assert.doesNotMatch(src, /id="change-free"/, "no second 'scripted (free)' switch")
	assert.doesNotMatch(src, /cost unknown/)
})
