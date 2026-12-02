import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { mustHaveChecks, mustHaveLines, mustHavesFromBrief } from "../src/contract/must-haves.ts"
import { checkConsistency } from "../src/contract/consistency.ts"
import { BEACON_DESIGN, LOGGER_DESIGN, LOGGER_WAKE_DESIGN, scriptedDesignFor } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const brief = (name: string) => readFileSync(join(import.meta.dirname, "..", "briefs", name), "utf8")
const snap = (values: unknown): ContractSnapshot => ({ values, versions: {} }) as unknown as ContractSnapshot
const asks = (b: string) => mustHavesFromBrief(b).map((m) => m.what)

test("only the Must have section counts, wrapped bullets joined, markdown removed", () => {
	const b = "# Brief\n## Must have\n- **One button**, reachable\n  through the case.\n- USB-C.\n## Out of scope\n- A display.\n"
	assert.deepEqual(mustHaveLines(b), ["One button, reachable through the case.", "USB-C."])
	assert.deepEqual(asks(b), ["a button", "a USB-C port"])
})

test("the repo's briefs: what each must-have list asks a part for", () => {
	assert.deepEqual(asks(brief("logger.md")), ["a temperature and humidity sensor", "a USB-C port", "a status LED", "a button"])
	assert.deepEqual(asks(brief("logger-stm32.md")), ["a temperature and humidity sensor", "a USB-C port", "a status LED"])
	// The CNC's emergency stop button is its own part (role estop), not "a button".
	assert.deepEqual(asks(brief("cnc.md")), ["an emergency stop", "a USB-C port"])
	// The carrier is cabled to the robot's USB-C hub: no USB-C port on the carrier.
	assert.deepEqual(asks(brief("rpi-5-carrier.md")), [])
})

test("a logger without the brief's button is a violation for the architect; with SW1 it passes", () => {
	const v = mustHaveChecks(snap(LOGGER_DESIGN), brief("logger.md"))
	assert.equal(v.length, 1)
	assert.equal(v[0].kind, "brief-must-have")
	assert.match(v[0].message, /One button, reachable through the case.*asks for a button/)
	assert.deepEqual(v[0].affects, ["architect"])
	assert.deepEqual(mustHaveChecks(snap(LOGGER_WAKE_DESIGN), brief("logger.md")), [])
	// checkConsistency carries it (the consistency agent and the reviewer both read it there).
	assert.ok(checkConsistency(snap(LOGGER_DESIGN), {}, brief("logger.md"), { quick: true }).some((x) => x.kind === "brief-must-have"))
	// No brief, or an empty design: nothing to check.
	assert.deepEqual(mustHaveChecks(snap(LOGGER_DESIGN), ""), [])
	assert.deepEqual(mustHaveChecks(snap({ ...LOGGER_DESIGN, parts: [] }), brief("logger.md")), [])
})

test("the scripted architect gives the logger brief its wake button, and the beacon stays the beacon", () => {
	const d = scriptedDesignFor(brief("logger.md"))
	assert.equal(d, LOGGER_WAKE_DESIGN)
	assert.ok(d.parts.some((p) => p.ref === "SW1" && p.role === "button"))
	assert.ok(d.connectors.some((c) => c.ref === "SW1" && c.kind === "button"))
	assert.ok(d.pins.some((p) => p.signal === "BUTTON" && p.partRef === "SW1"))
	assert.equal(new Set(d.parts.map((p) => p.ref)).size, d.parts.length)
	assert.equal(scriptedDesignFor(brief("logger-stm32.md")).parts.some((p) => p.role === "button"), false)
	assert.equal(scriptedDesignFor(brief("beacon.md")), BEACON_DESIGN)
})
