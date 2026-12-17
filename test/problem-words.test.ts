import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { PROBLEM, problemWords } from "../src/timeline/problems.js"

// A gallery reader's timeline read "revision 13: price unavailable" (rover-1 kit walk, 8 Dec 2026): a reader gets a
// check's kind without its message (cloud/reader.ts), and a cost kind with no words fell back to its slug, read as a
// fault. Every cost kind has plain words; an out-of-stock part says what it is and what to do.
test("every cost check's kind has a reader's plain words", () => {
	const src = readFileSync(join(import.meta.dirname, "../src/tools/cost.ts"), "utf8")
	const kinds = [.../export type CostViolationKind = ([^\n]+)/.exec(src)![1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1])
	assert.ok(kinds.length >= 8, kinds.join(" "))
	const missing = kinds.filter((k) => !(k in PROBLEM))
	assert.deepEqual(missing, [], `no plain words for: ${missing.join(", ")}`)
	assert.match(problemWords("price-unavailable"), /out of stock at its shop for now: order it when it's back/)
	for (const k of kinds) assert.doesNotMatch(problemWords(k), /\b(unavailable|stale|math|recheck)\b/, `${k}: ${problemWords(k)}`)
})

// A held design's "Why it stopped" (lead-2, 11 Dec 2026): each hold opens with its kind in plain words, the agents' own
// instruction folded under it. Every kind rover-1's recorded run held on, and the machines' holds, have words of their
// own (not the slug with spaces), with no field name or tool name in them.
test("the holds a rover-1 or machine run shows have plain words of their own", async () => {
	const { PROBLEM, problemWords } = await import("../src/timeline/problems.js")
	const rover1 = ["mech-fit", "plug-without-edge", "rail-missing", "cost-stale", "space-slack", "board-mount-mismatch", "pin-mismatch", "outline-mismatch", "net-missing", "part-mismatch"]
	const machines = ["cnc-supply", "cnc-fit", "print-heater", "print-thermal", "switching-cap-far", "track-width-narrow", "space-room"]
	for (const k of [...rover1, ...machines]) {
		assert.ok(Object.hasOwn(PROBLEM, k), `${k} has no plain words`)
		assert.doesNotMatch(problemWords(k), /\b[a-z]+[A-Z]\w*|_|propose|contract/, `${k}: ${problemWords(k)}`)
	}
})
