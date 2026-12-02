import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { FIRST_CALL_TOKENS, RunCostCap, RunCostCapReached } from "../src/inference/run-cap.ts"
import { costUsd, UsageRunner } from "../src/inference/usage.ts"
import { parseArgs } from "../src/main.ts"
import { tempDir } from "./helpers.ts"

const FIRST = costUsd("gpt-5.4", FIRST_CALL_TOKENS.input, 0, FIRST_CALL_TOKENS.output)!

test("--max-cost: the first call is gated too, on its model's price at the first-call size", () => {
	const reached: string[] = []
	assert.throws(() => new RunCostCap(FIRST / 2, (r) => reached.push(r)).gate("gpt-5.4"), RunCostCapReached)
	assert.equal(reached.length, 1)
	assert.doesNotThrow(() => new RunCostCap(FIRST * 1.01, () => {}).gate("gpt-5.4"))
})

test("--max-cost: calls in flight hold their estimate, so concurrent calls can't pass the cap together", () => {
	const reached: string[] = []
	const cap = new RunCostCap(1, (r) => reached.push(r))
	cap.record({ usd: 0.3 })
	// spent 0.30; each call is estimated at the dearest recent (0.30): two fit (0.90), a third would make 1.20.
	const a = cap.gate("gpt-5.4")
	cap.gate("gpt-5.4")
	assert.throws(() => cap.gate("gpt-5.4"), /spend cap reached at \$0\.30 of \$1\.00/)
	assert.deepEqual(reached, ["spend cap reached at $0.30 of $1.00"])
	// Once tripped it stays tripped, even after a call ends.
	a()
	assert.throws(() => cap.gate("gpt-5.4"), RunCostCapReached)
	assert.equal(reached.length, 1)
})

test("--max-cost: a released call frees its reservation; the estimate follows the recent calls", () => {
	const cap = new RunCostCap(1, () => {})
	cap.record({ usd: 0.3 })
	const a = cap.gate("gpt-5.4")
	const b = cap.gate("gpt-5.4")
	a()
	a()
	b()
	cap.record({ usd: 0.1 })
	assert.equal(cap.estimate("gpt-5.4"), 0.3)
	assert.doesNotThrow(() => cap.gate("gpt-5.4"))
})

test("--max-cost: an unpriced call counts as the dearest, never as free; a resumed run starts from what it spent", () => {
	const cap = new RunCostCap(1, () => {})
	cap.record({ usd: 0.3 })
	cap.record({ usd: null })
	assert.equal(cap.spent(), 0.6)
	const resumed = new RunCostCap(1, () => {}, { usd: 1.5 })
	assert.throws(() => resumed.gate("gpt-5.4"), /\$1\.50 of \$1\.00/)
})

test("--max-cost: the refused call never reaches the provider, and a fake spend stops the run on the next call", async () => {
	let called = 0
	const inner = { run: async () => { called++; return { items: [], tokenUsage: { inputTokens: 1_000_000, outputTokens: 0 } } }, stream: async function* () {} } as never
	const stops: string[] = []
	const cap = new RunCostCap(3, (r) => stops.push(r))
	// gpt-5.4 at $2.50 per million input tokens: the first call is $2.50, so a second (estimated at $2.50) would pass $3.
	const runner = new UsageRunner(inner, (r) => cap.record(r), "agents", (m) => cap.gate(m))
	await runner.run({ model: "gpt-5.4" } as never)
	assert.equal(called, 1)
	await assert.rejects(runner.run({ model: "gpt-5.4" } as never), RunCostCapReached)
	assert.equal(called, 1)
	assert.deepEqual(stops, ["spend cap reached at $2.50 of $3.00"])
})

test("--max-cost parses an amount in dollars; without it nothing changes", () => {
	const brief = join(tempDir(), "brief.md")
	writeFileSync(brief, "# a logger\n")
	const r = parseArgs([brief, "--max-cost", "2.5"])
	assert.ok(!("error" in r))
	assert.equal((r as { maxCostUsd?: number }).maxCostUsd, 2.5)
	assert.equal((r as { briefPath: string }).briefPath, brief)
	assert.equal("maxCostUsd" in (parseArgs([brief]) as object), false)
	assert.deepEqual(parseArgs([brief, "--max-cost", "0"]), { error: "--max-cost needs an amount in US dollars, more than 0" })
	assert.deepEqual(parseArgs([brief, "--max-cost"]), { error: "--max-cost needs an amount in US dollars, more than 0" })
})

test("--max-cost: a model with no known price is said once, not silently uncapped", () => {
	const said: string[] = []
	const cap = new RunCostCap(0.01, () => {}, { usd: 0 }, (m) => said.push(m))
	cap.gate("some-unpriced-model")
	cap.gate("some-unpriced-model")
	assert.equal(said.length, 1)
	assert.match(said[0], /some-unpriced-model has no known price/)
})
