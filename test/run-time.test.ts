// The run's time follows its builds (src/runner/run-time.ts): a build still running at the cap is waited for, up to the
// grace; the plan says both numbers. The CNC's full mock (27 Nov 2026) ended at its 30-min cap with the board build,
// about 26 min, still running.
import { test } from "node:test"
import assert from "node:assert/strict"
import { baseRunMs, buildGraceMs, runDeadline, runTimeText } from "../src/runner/run-time.ts"

test("the cap and the grace from the environment; the plan's line says both", () => {
	assert.equal(baseRunMs({}), 30 * 60_000)
	assert.equal(baseRunMs({ BRINGUP_PROVIDER: "claude-code" }), 60 * 60_000)
	assert.equal(buildGraceMs({}), 45 * 60_000)
	assert.equal(buildGraceMs({ BRINGUP_BUILD_GRACE_MIN: "0" }), 0)
	assert.equal(runTimeText({ BRINGUP_PROVIDER: "claude-code" }), "The run stops after about 60 min, or up to 105 min if a build (the board, firmware) is still finishing then.")
	assert.equal(runTimeText({ BRINGUP_BUILD_GRACE_MIN: "0" }), "The run stops after about 30 min.")
})

test("the deadline: at the cap with nothing building; after the build when one is running; never past the grace", async () => {
	const at = async (cap: number, grace: number, inFlight: () => string[]) => {
		const t0 = Date.now()
		let told: string[] | null = null
		await runDeadline(cap, grace, inFlight, (k) => (told = k), 5)
		return { ms: Date.now() - t0, told }
	}
	// The upper bounds are a plain sleep of the same length at the same moment plus room, not fixed milliseconds: timers
	// run late on a busy machine, the deadline's and the sleep's alike (lead-2, 9 Dec 2026).
	const slept = async (ms: number) => { const t = Date.now(); await new Promise((r) => setTimeout(r, ms)); return Date.now() - t }
	const idle = await at(30, 1000, () => [])
	assert.ok(idle.ms < (await slept(30)) + 170 && idle.told === null, `${idle.ms} ms: the cap, not the grace`)
	// The board finishes 100 ms after the cap: the deadline waits for it, and says so once.
	const t0 = Date.now()
	const done = await at(30, 1000, () => (Date.now() - t0 < 130 ? ["board"] : []))
	assert.ok(done.ms >= 125 && done.ms < (await slept(130)) + 270, String(done.ms))
	assert.deepEqual(done.told, ["board"])
	// A build that never ends: stopped at cap + grace.
	const stuck = await at(30, 100, () => ["board"])
	assert.ok(stuck.ms >= 125 && stuck.ms < (await slept(130)) + 270, String(stuck.ms))
})
