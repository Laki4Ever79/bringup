// The recorded runs the page's tests read. One durable home for them: the main checkout's out/fixtures
// (agent-mesh/out/fixtures/<name>, gitignored), shared by every worktree; BRINGUP_FIXTURES points elsewhere. A checkout
// without that folder falls back to its own out/. A missing run's skip reason names how to get it back.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")

// How each run was made, to record it again if every copy is lost (scripted runs are free but build boards: ask for the
// heavy slot first). system-real-5 and 20261109-080450 were real-model runs: they can't be re-recorded for free, keep their copies.
export const RECORDED: Record<string, string> = {
	"system-real-5": "a real-model system run (9 Nov): not re-recordable for free; restore a copy",
	"robot-2": "npm run bringup -- system briefs/systems/rover-climate.json --mock --out <fixtures>/robot-2",
	"logger-single": "npm run bringup -- briefs/beacon.md --mock --out <fixtures>/logger-single",
	"rover-fresh": "npm run bringup -- briefs/rover.md --mock --out <fixtures>/rover-fresh",
	"20261120-235130": "npm run bringup -- briefs/rover.md --mock --out <fixtures>/20261120-235130 (with its drive simulation and ROS package)",
	"20261109-080450": "a real-model logger run (9 Nov): not re-recordable for free; restore a copy",
	"20261120-220257": "npm run bringup -- briefs/eurobot-base.md --mock --out <fixtures>/20261120-220257",
	"20261127-030850": "npm run bringup -- briefs/eurobot-base.md --mock --out <fixtures>/20261127-030850 (with its drives)",
	"rover-narrower-20261122-212038": "npm run bringup -- briefs/rover.md --mock --change \"make it narrower\" --out <fixtures>/rover-narrower-20261122-212038",
}

function mainCheckout(): string | null {
	try {
		return dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: ROOT, encoding: "utf8" }).trim())
	} catch { return null }
}

// The folder that holds the recorded runs (a hub's outRoot): the fixtures folder when there is one, else this
// checkout's out/.
export const FIXTURES = process.env.BRINGUP_FIXTURES ?? join(mainCheckout() ?? ROOT, "out", "fixtures")
export const RECORDED_OUT = existsSync(FIXTURES) ? FIXTURES : join(ROOT, "out")

// One run's folder, or null when it isn't recorded here.
export function recordedRun(name: string, file = ""): string | null {
	const dir = join(RECORDED_OUT, name)
	return existsSync(join(dir, file)) ? dir : null
}

// The skip reason for a test whose run is missing: where it was looked for, and how to get it.
export function noRecorded(name: string): string {
	return `no recorded ${name} in ${RECORDED_OUT}: copy it there from a checkout that has it (rsync -a out/${name}/ ${FIXTURES}/${name}/), or ${(RECORDED[name] ?? "record it again").replace("<fixtures>", FIXTURES)}`
}
