// A change request's bought parts before and after (BRI-141 phase 3): the ripple reads the cost field's priced totals from
// the trace, and the report's Change requests table shows them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { changeRipples, type TraceEvent } from "../src/runner/ripple.ts"
import { costCell } from "../src/report.ts"

const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 12, 0, s)).toISOString()
const cost = (s: number, totalUsd: number | null, unpriced: string[] = ["stepper"]): TraceEvent => ({ at: at(s), type: "contract.changed", payload: { field: "cost", version: s, revision: s, by: "parts", after: { totalUsd, unpriced: unpriced.map((item) => ({ item, mpn: item.toUpperCase(), why: "no readable listing" })) } } })

test("the cost before a request and once it is met; unchanged when the request moves no bought part; absent without a cost field", () => {
	const trace: TraceEvent[] = [
		{ at: at(0), type: "run.started", payload: {} },
		cost(1, 606.76),
		{ at: at(2), type: "change.requested", payload: { id: "c1", text: "use the enclosed supply" } },
		{ at: at(3), type: "contract.changed", payload: { field: "cnc", version: 2, revision: 3, by: "mechanics" } },
		cost(4, 525.37, ["stepper", "mains inlet", "earth lug"]),
		{ at: at(5), type: "change.requested", payload: { id: "c2", text: "blink faster" } },
		{ at: at(6), type: "contract.changed", payload: { field: "behavior", version: 1, revision: 6, by: "firmware" } },
	]
	const r = changeRipples(trace)
	assert.deepEqual(r.map((x) => [x.cost?.beforeUsd, x.cost?.afterUsd]), [[606.76, 525.37], [525.37, 525.37]])
	// The enclosed supply leaves its inlet and earth lugs unpriced: the totals cover different parts, no bare difference.
	assert.equal(costCell(r[0].cost), "$606.76 (1 unpriced) → $525.37 (3 unpriced): not comparable until priced")
	assert.equal(costCell(r[1].cost), "$525.37 (unchanged, 3 unpriced on both)")
	// The same lines unpriced on both sides: the difference is like for like.
	assert.equal(costCell({ beforeUsd: 606.76, afterUsd: 559.0, beforeUnpriced: ["stepper: STEPPER"], afterUnpriced: ["stepper: STEPPER"] }), "$606.76 → $559.00 (−$47.76, 1 unpriced on both)")
	assert.equal(changeRipples(trace.filter((e) => e.payload?.field !== "cost"))[0].cost, undefined)
})

test("the scripted architect reads a budget the brief states in dollars, and nothing else", async () => {
	const { budgetFromText } = await import("../src/inference/scripts.ts")
	assert.equal(budgetFromText("A desktop 3D printer, budget $400 for the parts"), 400)
	assert.equal(budgetFromText("keep it under $1,250"), 1250)
	assert.equal(budgetFromText("a $500 budget"), 500)
	assert.equal(budgetFromText("a 400 mm wide printer"), null)
	assert.equal(budgetFromText("budget 400 EUR"), null)
})
