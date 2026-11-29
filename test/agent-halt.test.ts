// A halted agent is restarted once with its error; halting again ends the run with "<agent> stopped: <reason>" instead
// of idling to the time cap (src/agents/common.ts; real CNC run 4, 29 Nov 2026: the architect halted at 17:02 and the
// run sat 40 minutes). A halt arrives as Mozaik reports a crashed loop: agent.halted with agentId "unknown", while the
// agent's turn is in flight (here, on a tool that waits).
import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { FunctionCallOutputItem, ModelMessageItem } from "@mozaik-ai/core"
import { BringupState, emit, startRuntime } from "../src/runtime.ts"
import { makeEvent } from "../src/events.ts"
import { inferenceConfig } from "../src/inference/models.ts"
import { toolCall, type Script } from "../src/inference/scripted-runner.ts"
import { createRoleAgent, startTurn } from "../src/agents/common.ts"
import { tempDir, waitFor } from "./helpers.ts"

afterEach(() => new Promise((r) => setTimeout(r, 200)))

function setup() {
	const state = new BringupState(tempDir(), 3000)
	let stoppedWith: string | null = null
	state.onStop = (r) => (stoppedWith = r)
	const firsts: string[] = []
	// Each turn calls "wait" (which never returns, so the turn stays in flight) and then answers.
	const script: Script = (items) => {
		const last = items.at(-1)
		if (last instanceof FunctionCallOutputItem) return [ModelMessageItem.rehydrate({ text: "done" })]
		firsts.push(JSON.stringify(last).slice(0, 300))
		return [toolCall("wait", {})]
	}
	startRuntime(state, inferenceConfig(true, { "mock-architect": script }), null)
	const wait = { type: "function", name: "wait", description: "waits", parameters: { type: "object", properties: {}, additionalProperties: false }, invoke: () => new Promise(() => {}) }
	const architect = createRoleAgent({ role: "architect", instruction: "x", handlers: [], tools: [wait as never], mock: true })
	const halt = (error: string) => emit(makeEvent("agent.halted", architect.getId(), { agentId: "unknown", error }), architect.getId())
	return { state, architect, firsts, halt, stopped: () => stoppedWith }
}

test("halted twice: restarted once with its error, then the run stops with the reason", async () => {
	const t = setup()
	startTurn(t.architect, "design it")
	await waitFor(() => t.firsts.length === 1)
	t.halt("chip support: boom 1")
	await waitFor(() => t.firsts.length === 2)
	assert.match(t.firsts[1], /Your last turn stopped on an error inside Bringup: chip support: boom 1/)
	assert.equal(t.stopped(), null)
	t.halt("chip support: boom 2")
	await waitFor(() => t.stopped() !== null)
	assert.match(t.stopped()!, /^architect stopped: chip support: boom 2/)
})

test("halted once: restarted, and the run goes on", async () => {
	const t = setup()
	startTurn(t.architect, "design it")
	await waitFor(() => t.firsts.length === 1)
	t.halt("boom once")
	await waitFor(() => t.firsts.length === 2)
	await new Promise((r) => setTimeout(r, 300))
	assert.equal(t.stopped(), null)
	assert.equal(t.state.halts.get(t.architect.getId()), 1)
})
