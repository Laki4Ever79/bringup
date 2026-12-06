// The plan's free draft (src/system/plan-draft.ts; backlog "Show the solution before spending"): plain code only, every
// figure labelled a draft estimate, and nothing of it reaches what a paid run trusts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { approveRunPlan, makeRunPlan, paidStartRefusal, planText, readRunPlan, runPlansDir, type RunPlan } from "../src/system/plan-gate.ts"
import { boardDraft, DRAFT_LABEL, planDraft } from "../src/system/plan-draft.ts"
import { tempDir } from "./helpers.ts"

const brief = (f: string) => readFileSync(join(import.meta.dirname, "..", "briefs", f), "utf8")
function withHome(t: { after(fn: () => void): void }) {
	const home = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = tempDir()
	t.after(() => (home === undefined ? delete process.env.BRINGUP_HOME : (process.env.BRINGUP_HOME = home)))
}

test("a rover brief's draft: the reference rover's parts, a board floor and the robot's figures, from the brief's own limits", () => {
	const d = boardDraft("main", brief("rover.md"))
	assert.match(d.reference ?? "", /rover/)
	assert.ok(d.parts.some((p) => p.role === "motor-driver"), JSON.stringify(d.parts))
	assert.ok(d.boardMm && d.boardMm.widthMm > 10 && d.boardMm.heightMm > 10 && d.boardMm.areaMm2 > 100, JSON.stringify(d.boardMm))
	assert.ok(d.figures.length > 0)
	assert.ok(d.figures.some((f) => /Mass/.test(f.check)), JSON.stringify(d.figures.map((f) => f.check)))
})

test("machines get their own kind's reference; a brief no reference fits gets none, never the logger's parts", () => {
	assert.match(boardDraft("main", brief("cnc.md")).reference ?? "", /CNC/)
	assert.match(boardDraft("main", brief("printer.md")).reference ?? "", /3D printer/)
	assert.match(boardDraft("main", brief("logger.md")).reference ?? "", /logger/)
	// A HAT is its module's outline, not the parts' floor.
	const hat = boardDraft("main", brief("rpi-5-carrier.md"))
	assert.deepEqual([hat.boardMm?.widthMm, hat.boardMm?.heightMm, hat.boardMm?.exact], [85, 56, true])
	for (const b of [brief("blinky.md"), "# Brief: a plant waterer\nwaters a plant every morning", "", "x"]) {
		const d = boardDraft("main", b)
		assert.equal(d.reference, null, b.slice(0, 40))
		assert.deepEqual([d.parts, d.boardMm, d.figures], [[], null, []])
	}
})

test("the plan's text labels the draft as a draft before the run, and says when there is none", (t) => {
	withHome(t)
	const p = makeRunPlan({ brief: brief("rover.md") }, tempDir(), {}, new Date(), undefined, { draft: true })
	const text = planText(p)
	assert.match(text, new RegExp(`^${DRAFT_LABEL} \\(free \\(plain code, no model\\); the run's agents decide, so parts can change and the board can grow\\):$`, "m"))
	assert.match(text, /board: at least about \d+ × \d+ mm .*draft estimate\)/)
	assert.match(text, /robot figures \(draft estimates\):/)
	const none = makeRunPlan({ brief: "# Brief: a gadget\nsomething" }, tempDir(), {}, new Date(), undefined, { draft: true })
	assert.match(planText(none), /no reference design is close to this brief; the run chooses the parts and the board size/)
	// Only where a plan is shown: the start paths make plans without one.
	assert.equal(makeRunPlan({ brief: brief("rover.md") }, tempDir()).draft, undefined)
})

test("the draft never reaches what a paid run trusts: not saved, not read back, the gate unchanged", (t) => {
	withHome(t)
	const b = brief("rover.md")
	const withDraft = makeRunPlan({ brief: b }, tempDir(), {}, new Date(0), undefined, { draft: true })
	const without = makeRunPlan({ brief: b }, tempDir(), {}, new Date(0))
	assert.ok(withDraft.draft)
	// Every field but the id is the plan made without a draft.
	const strip = ({ id: _i, draft: _d, ...rest }: RunPlan) => rest
	assert.deepEqual(strip(withDraft), strip(without))
	// Not in the file, not read back.
	const file = join(runPlansDir(), `${withDraft.id}.json`)
	assert.doesNotMatch(readFileSync(file, "utf8"), /draft|reference/)
	assert.equal(readRunPlan(withDraft.id)!.draft, undefined)
	// A draft written into a plan file by hand is dropped on read.
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), draft: { boards: [{ reference: "planted" }] } }))
	assert.equal(readRunPlan(withDraft.id)!.draft, undefined)
	// The gate: unapproved refused, approved allowed, only for this brief: as without a draft.
	assert.match(paidStartRefusal(withDraft.id, b) ?? "", /isn't approved yet/)
	assert.equal(approveRunPlan(withDraft.id)!.draft, undefined)
	assert.equal(paidStartRefusal(withDraft.id, b), null)
	assert.match(paidStartRefusal(withDraft.id, b + " more") ?? "", /different brief/)
})

test("a system's draft names each board; numbered when the briefs can't be matched to boards", (t) => {
	withHome(t)
	const p = makeRunPlan({ system: { name: "s", boards: [{ name: "drive", brief: "r.md" }, { name: "head" }] }, briefs: [brief("rover.md")] }, tempDir(), {}, new Date(), "s", { draft: true })
	assert.deepEqual(p.draft!.boards.map((x) => x.board), ["drive"])
	const q = makeRunPlan({ system: { name: "s", boards: [{ name: "a", brief: "a.md" }] }, briefs: [brief("rover.md"), brief("logger.md")] }, tempDir(), {}, new Date(), "s2", { draft: true })
	assert.deepEqual(q.draft!.boards.map((x) => x.board), ["board 1", "board 2"])
	assert.ok(planDraft([]).ms >= 0)
})
