// The history recorder (src/runner/history-repo.ts createHistoryRecorder): it joins every run and commits each settled
// revision into <out>/history, driven here through the runtime the way a run drives it.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHuman } from "@mozaik-ai/core"
import { git } from "../src/runner/git.ts"
import { createHistoryRecorder, type HistoryRecorder } from "../src/runner/history-repo.ts"
import { BringupState, emit, join as joinRt, startRuntime } from "../src/runtime.ts"
import { makeEvent } from "../src/events.ts"
import { recorder, tempDir, waitFor } from "./helpers.ts"

const put = (root: string, path: string, body = "x\n") => {
	mkdirSync(dirname(join(root, path)), { recursive: true })
	writeFileSync(join(root, path), body)
}

function start(out: string, deps?: Parameters<typeof createHistoryRecorder>[1]) {
	startRuntime(new BringupState(out), undefined, null)
	const events = recorder()
	const sender = createHuman({ name: "sender", capabilities: [], handlers: [] })
	joinRt(sender)
	const history: HistoryRecorder = createHistoryRecorder(out, deps)
	joinRt(history)
	const id = sender.getId()
	const send = (type: string, payload: object) => emit(makeEvent(type as never, id, payload as never), id)
	send("run.started", { review: true, engineerApproval: false, noHardware: true, bench: false })
	return { events, send, history }
}

test("the recorder commits once per settled revision and emits history.committed", async () => {
	const out = tempDir()
	const { events, send } = start(out)
	put(out, "contract.json", '{"revision":3}\n')
	put(out, "board/rev-3/board.kicad_pcb", "(kicad_pcb 3)\n")
	send("contract.changed", { field: "parts", version: 1, revision: 3, by: "parts" })
	send("design.settled", { revision: 3, settled: true })
	// An unsettled end commits nothing.
	send("design.settled", { revision: 3, settled: false })
	send("change.requested", { id: "req-1", text: "make it 40 mm wide" })
	put(out, "contract.json", '{"revision":5}\n')
	put(out, "board/rev-5/board.kicad_pcb", "(kicad_pcb 5)\n")
	send("contract.changed", { field: "board", version: 2, revision: 5, by: "architect" })
	send("design.settled", { revision: 5, settled: true })
	await waitFor(() => events.filter((e) => e.type === "history.committed").length >= 2)
	const committed = events.filter((e) => e.type === "history.committed").map((e) => e.payload as { revision: number; sha: string })
	assert.deepEqual(committed.map((c) => c.revision), [3, 5])
	assert.equal(events.filter((e) => e.type === "history.skipped").length, 0)
	const log = git(join(out, "history"), ["log", "--format=%H %s"]).trim().split("\n")
	assert.equal(log.length, 2)
	assert.equal(log[0].split(" ")[0], committed[1].sha)
	assert.match(log[0], /rev 5: make it 40 mm wide$/)
	assert.match(log[1], /rev 3: the design from the brief$/)
	assert.equal(git(join(out, "history"), ["show", "HEAD:board/board.kicad_pcb"]), "(kicad_pcb 5)\n")
})

test("no git: history.skipped once, and the run's other participants are unaffected", async () => {
	const out = tempDir()
	const { events, send } = start(out, { hasGit: () => false })
	const other: string[] = []
	joinRt(createHuman({ name: "other", capabilities: [], handlers: [{ specification: { isSatisfiedBy: () => true } as never, processor: { apply: ({ event }) => void other.push(event.type) } }] }))
	put(out, "contract.json", "{}\n")
	send("design.settled", { revision: 2, settled: true })
	send("design.settled", { revision: 4, settled: true })
	send("agent.halted", { agentId: "x", error: "marker" })
	await waitFor(() => other.includes("agent.halted") && events.some((e) => e.type === "history.skipped"))
	// Both settles' commits are deferred a tick: let the second one run, so a second skip would show.
	await new Promise((r) => setTimeout(r, 50))
	const skipped = events.filter((e) => e.type === "history.skipped").map((e) => e.payload)
	assert.deepEqual(skipped, [{ revision: 2, why: "no git" }])
	assert.equal(events.filter((e) => e.type === "history.committed").length, 0)
	assert.equal(other.filter((t) => t === "design.settled").length, 2)
})

// A plain run (no --stay) writes report.md and fab/ only at its very end, after the settle's commit: runDesign then calls
// finalCommit, and the history's HEAD holds the report. A settle that changed nothing emits no trace line.
test("a plain run's report, written after the settle, ends up in the history's HEAD tree as 'final files'", async () => {
	const out = tempDir()
	const { events, send, history } = start(out)
	put(out, "contract.json", '{"revision":4}\n')
	put(out, "board/rev-4/board.kicad_pcb", "(kicad_pcb 4)\n")
	send("contract.changed", { field: "parts", version: 1, revision: 4, by: "parts" })
	send("design.settled", { revision: 4, settled: true })
	await waitFor(() => events.some((e) => e.type === "history.committed"))
	// runDesign's writeOutputs at the end of the run.
	put(out, "report.md", "# report rev 4\n")
	put(out, "fab/bom.csv", "ref,mpn\n")
	await history.finalCommit()
	const repo = join(out, "history")
	assert.equal(git(repo, ["show", "HEAD:report.md"]), "# report rev 4\n")
	assert.equal(git(repo, ["show", "HEAD:fab/bom.csv"]), "ref,mpn\n")
	const head = git(repo, ["log", "-1", "--format=%B"])
	assert.match(head, /^\S+ rev 4: final files\n/)
	assert.match(head, /^Bringup-Revision: 4$/m)
	assert.match(head, /^Bringup-Checks: /m)
	assert.equal(git(repo, ["rev-list", "--count", "HEAD"]).trim(), "2")
	assert.deepEqual(events.filter((e) => e.type === "history.committed").map((e) => (e.payload as { revision: number }).revision), [4, 4])
	assert.equal(events.filter((e) => e.type === "history.skipped").length, 0)
	// Nothing new since: the final commit is a no-op, and the same files settling again emit nothing.
	await history.finalCommit()
	send("design.settled", { revision: 4, settled: true })
	await history.finalCommit()
	assert.equal(git(repo, ["rev-list", "--count", "HEAD"]).trim(), "2")
	assert.equal(events.filter((e) => e.type === "history.committed").length, 2)
	assert.equal(events.filter((e) => e.type === "history.skipped").length, 0)
})

// Review fix round 1: a throw while committing or emitting must neither crash the run (an uncaught exception in the
// deferred commit) nor leave finalCommit waiting forever.
test("an emit that throws doesn't crash the run, becomes history.skipped 'failed', and doesn't hang finalCommit", async () => {
	const out = tempDir()
	const sent: { type: string; payload: unknown }[] = []
	const throwing = ((event: { type: string; payload: unknown }) => {
		if (event.type === "history.committed") throw new Error("outbox not initialized")
		sent.push({ type: event.type, payload: event.payload })
	}) as never
	const uncaught: unknown[] = []
	const onUncaught = (e: unknown) => uncaught.push(e)
	process.on("uncaughtException", onUncaught)
	try {
		const { send, history } = start(out, { emit: throwing })
		put(out, "contract.json", "{}\n")
		send("design.settled", { revision: 2, settled: true })
		await history.finalCommit()
		assert.deepEqual(sent, [{ type: "history.skipped", payload: { revision: 2, why: "failed: outbox not initialized" } }])
		// The commit itself was made; only saying so failed.
		assert.equal(git(join(out, "history"), ["rev-list", "--count", "HEAD"]).trim(), "1")
	} finally {
		process.off("uncaughtException", onUncaught)
	}
	assert.deepEqual(uncaught, [])
})

test("an emit that always throws, even for the skip, still lets finalCommit resolve", async () => {
	const out = tempDir()
	const { send, history } = start(out, { emit: (() => { throw new Error("gone") }) as never })
	put(out, "contract.json", "{}\n")
	send("design.settled", { revision: 3, settled: true })
	// The settle's deferred commit first (its emit throws, twice), then the report the final commit carries.
	await history.finalCommit()
	assert.equal(git(join(out, "history"), ["rev-list", "--count", "HEAD"]).trim(), "1")
	put(out, "report.md", "# r\n")
	// The final commit throws emitting too: it resolves, it doesn't reject.
	await history.finalCommit()
	assert.equal(git(join(out, "history"), ["rev-list", "--count", "HEAD"]).trim(), "2")
})

test("a git command past its timeout is skipped as 'failed: git timed out'", async () => {
	const { commitHistory } = await import("../src/runner/history-repo.ts")
	const out = tempDir()
	put(out, "contract.json", "{}\n")
	assert.deepEqual(commitHistory(out, 1, [], { gitTimeoutMs: 1 }), { skipped: "failed: git timed out" })
})
