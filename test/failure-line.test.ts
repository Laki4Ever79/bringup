// A build failure in one line keeps its reason (cad's no-Freerouting rover mock, 9 Dec 2026: the report's "Held by" said
// "board build failed: tscircuit build failed (exit 1):" and nothing after the colon).
import { test } from "node:test"
import assert from "node:assert/strict"
import { failureLine } from "../src/timeline/failure-line.js"
import { stepOfEvent } from "../src/timeline/progress.js"
import { artifactLine } from "../src/agents/reviewer.ts"

const ROUTED = "tscircuit build failed (exit 1):\nthe board failed to route: 2 connection(s) left unconnected"

test("a header line ending in a colon is joined with the first real line after it; a full first line stays as it is", () => {
	assert.equal(failureLine(ROUTED), "tscircuit build failed (exit 1): the board failed to route: 2 connection(s) left unconnected")
	assert.equal(failureLine("tscircuit build failed (exit 1):\n\n  full log: /x/build.log\n  U3: pad off board"), "tscircuit build failed (exit 1): U3: pad off board")
	assert.equal(failureLine("tscircuit build failed (exit 1):"), "tscircuit build failed (exit 1)")
	assert.equal(failureLine("DSN export failed: boom\nmore"), "DSN export failed: boom")
	assert.equal(failureLine(new Error(ROUTED)), `Error: ${failureLine(ROUTED)}`)
	assert.equal(failureLine(undefined), "")
})

test("the reviewer's artifact line and the progress chip carry the routing reason", () => {
	assert.match(artifactLine("board", undefined, ROUTED, undefined, {}, 19), /build FAILED: tscircuit build failed \(exit 1\): the board failed to route: 2 connection/)
	assert.match(stepOfEvent({ type: "artifact.failed", payload: { kind: "board", revision: 19, error: ROUTED } })!.detail!, /failed to route: 2 connection/)
})

// The page's "Why it stopped" (lead-2, 10 Dec 2026): the printer's heater-stack hold in plain words, naming what the nets
// carry; a larger board only when the failure names one; the agents' line under "Details: ".
test("a heater-stack failure in plain words, the technical line kept as its details", async () => {
	const { plainFailure, DETAILS } = await import("../src/timeline/failure-line.js")
	const held = "Freerouting's layout of the heater stack (BED_N, BED_P, VHEAT_SW, VMOT, VIN_RAW) didn't build"
	assert.equal(plainFailure(held), `The board's high-current wiring (heated bed, heater switch, motor supply and power input) couldn't be routed on this board. ${DETAILS}${held}`)
	assert.doesNotMatch(plainFailure(held), /larger/)
	const sized = "Freerouting's layout of the heater stack (BED_N, VMOT) could not route at 83×67 mm: 165 connected pins; next size 99×80 mm\nmore"
	assert.match(plainFailure(sized), /^The board's high-current wiring \(heated bed and motor supply\) couldn't be routed on this board at 83×67 mm\. The router names a larger size that may fit it: 99×80 mm\. Details: /)
	assert.equal(plainFailure(ROUTED), failureLine(ROUTED), "any other failure: the one line as before")
})

test("the warnings and failures a settled design stands on: the check before the last settle, builds still failed", async () => {
	const { checkAtSettle, failedBuilds } = await import("../src/contract/violations.js")
	const ev = (type: string, payload: unknown) => ({ type, payload })
	const events = [
		ev("artifact.failed", { kind: "firmware", revision: 2, error: "x" }), ev("artifact.ready", { kind: "firmware", revision: 3 }),
		ev("consistency.checked", { revision: 3, violations: [] }), ev("artifact.failed", { kind: "board", revision: 3, error: "held" }),
		ev("consistency.checked", { revision: 4, violations: [{ kind: "w", message: "m", severity: "warn" }] }), ev("design.settled", { settled: false, revision: 4 }),
		ev("consistency.checked", { revision: 5, violations: [] }),
	]
	assert.equal(checkAtSettle(events)!.revision, 4)
	assert.deepEqual(failedBuilds(events).map((f) => f.kind), ["board"], "a build that failed, then built, isn't listed")
	assert.equal(checkAtSettle([]), null)
})
