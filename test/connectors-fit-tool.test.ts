// The contract tool fits what the architect proposes (rover run cc-rover-4, 15 Nov 2026: J1 at bottom@42 mm and JM2 at
// right@10 mm overlapped across a corner of the 54x24 mm board and stayed so for revisions), and an outline change takes
// the connectors with it (cc-rover-3: the 78x16 mm shrink left J5 1 mm past the edge).
import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { FunctionCallOutputItem, ModelMessageItem } from "@mozaik-ai/core"
import { BringupState, startRuntime } from "../src/runtime.ts"
import { inferenceConfig } from "../src/inference/models.ts"
import { toolCall, type Script } from "../src/inference/scripted-runner.ts"
import { createRoleAgent, startTurn } from "../src/agents/common.ts"
import { connectorClashes, connectorsOffEdge } from "../src/contract/consistency.ts"
import { OWNERS, type ContractSnapshot, type FieldName } from "../src/contract/types.ts"
import { tempDir, waitFor } from "./helpers.ts"

afterEach(() => new Promise((r) => setTimeout(r, 200)))

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as ContractSnapshot

function seeded(s: ContractSnapshot, skip: FieldName[]) {
	const state = new BringupState(tempDir(), 3000)
	for (const [field, value] of Object.entries(s.values) as [FieldName, never][]) {
		if (skip.includes(field) || value === undefined) continue
		const r = state.contract.propose({ field, value, by: OWNERS[field], baseVersion: 0 })
		assert.equal(r.status, "applied", `${field}: ${JSON.stringify(r)}`)
	}
	return state
}

const once = (call: ReturnType<typeof toolCall>): Script => (items) => (items.at(-1) instanceof FunctionCallOutputItem ? [ModelMessageItem.rehydrate({ text: "done" })] : [call])

test("connectors the architect proposes overlapping across a corner are applied moved apart", async () => {
	const s = fixture("cc-rover-4-54x24-rev40.json")
	const state = seeded(s, ["connectors"])
	startRuntime(state, inferenceConfig(true, { "mock-architect": once(toolCall("propose_contract_change", { field: "connectors", value: s.values.connectors, baseVersion: 0, reason: "run 4's connectors" })) }), null)
	const architect = createRoleAgent({ role: "architect", instruction: "x", handlers: [], mock: true })
	startTurn(architect, "place the connectors")
	await waitFor(() => state.contract.version("connectors") === 1)
	const now = state.contract.snapshot()
	assert.deepEqual(connectorClashes(now), [])
	assert.deepEqual(connectorsOffEdge(now), [])
})

test("an outline change carries its connectors in the same revision, each still on its edge", async () => {
	// cc-rover-3 shrinks 78×18 → 80×17 (78×16, its own size then, no longer places on today's code: the outline guard
	// refuses it; test/outline-guard.test.ts). 78×17 neither, since the DRV8833's box is its real pads and courtyard and
	// its pin capacitors sit 0.5 mm off it (29 Nov 2026): JT1 finds no spot; 80×17 is the minimum at that height. Packing
	// onto the edge is covered by the space-model test below.
	const s = fixture("cc-rover-3-78x16-rev25.json")
	const state = seeded({ ...s, values: { ...s.values, outline: { ...s.values.outline!, heightMm: 18 } } }, [])
	startRuntime(state, inferenceConfig(true, { "mock-architect": once(toolCall("propose_contract_change", { field: "outline", value: { ...s.values.outline, widthMm: 80, heightMm: 17 }, baseVersion: 1, reason: "shrink to 80x17" })) }), null)
	const architect = createRoleAgent({ role: "architect", instruction: "x", handlers: [], mock: true })
	startTurn(architect, "shrink the board")
	await waitFor(() => state.contract.version("connectors") === 2)
	const now = state.contract.snapshot()
	assert.equal(now.values.outline!.heightMm, 17)
	// One revision for both: the seed's last, plus the outline change that carried the connectors.
	assert.equal(now.revision, Object.keys(s.values).filter((f) => (s.values as Record<string, unknown>)[f] !== undefined).length + 1)
	assert.deepEqual(connectorsOffEdge(now), [])
	// J5 on the right edge, at the same place along it: scaled 18 → 17 mm, on the 0.5 mm grid.
	const was = s.values.connectors!.find((k) => k.ref === "J5")!.offsetMm
	assert.equal(now.values.connectors!.find((k) => k.ref === "J5")!.offsetMm, Math.round(((was * 17) / 18) * 2) / 2)
})

// Real run 19b (Eurobot, 17 Nov 2026): the space check said "e.g. 48×29 mm" at rev 33, judging each size with the
// connectors at the same place along their edges, but the outline change left them where the 42×28 board had them, and
// at 48×29 U7 found no spot (revs 37-39). Now the outline change moves them as the check judged, in the same revision:
// rev 39's own minimum (52×25) then places, and builds (DRC 0, by hand 17 Nov). 48×25 since a part a layout leaves
// without a spot is placed again ahead of the others (the buck module U7, 29 Nov 2026): routed, DRC 0/0 (npm run board).
// 48×24 since such a part is also tried turned (30 Nov 2026; placement only, not routed). 47×26 since the JST SH plugs
// sit on JST's side-entry land pattern (1 Dec 2026), its body deeper than tscircuit's top-entry jst4_sh drew.
// 43×29 since an always-on ESP32-C3 board pulls GPIO8 up for its debug cable's download boot (R7), and the debug footprint
// and bottom pads keep out of the antenna's band, which yields to them past its 4 mm floor (BRI-173, 8 Dec 2026).
test("an outline change carries its connectors at the same place along their edges, as the space check judged the size", async () => {
	const { placesAll, minimumBoard } = await import("../src/contract/space.ts")
	const s = fixture("cc-eurobot19b-rev39.json")
	const m = minimumBoard(s)!
	assert.deepEqual([m.widthMm, m.heightMm], [43, 29])
	const state = seeded(s, [])
	const rev = state.contract.revision
	startRuntime(state, inferenceConfig(true, { "mock-architect": once(toolCall("propose_contract_change", { field: "outline", value: { ...s.values.outline, widthMm: 43, heightMm: 29 }, baseVersion: 1, reason: "the space check's minimum" })) }), null)
	const architect = createRoleAgent({ role: "architect", instruction: "x", handlers: [], mock: true })
	startTurn(architect, "resize the board")
	await waitFor(() => state.contract.version("connectors") === 2)
	const now = state.contract.snapshot()
	assert.equal(now.revision, rev + 1)
	assert.equal(placesAll(now, 43, 29), true)
	// The same change with the connectors left where they were didn't place at 52×25 (what the run did); it does since a
	// part a layout leaves without a spot (U7) is placed again ahead of the others (29 Nov 2026), so that is not asserted.
})

// The space model judges a size with the connectors where an outline change puts them: scaled along their edges and
// then packed onto them (17 Nov 2026; before, only scaled: cc-rover-3's shrink to 78×16 left J5 at right@12.5 in the model,
// 0.5 mm past its edge, where the contract moved it to 12).
test("the space model places the connectors where an outline change puts them, packed onto their edges", async () => {
	const { connectorsAt } = await import("../src/contract/space.ts")
	const s = fixture("cc-rover-3-78x16-rev25.json")
	const t = { ...s, values: { ...s.values, outline: { ...s.values.outline!, heightMm: 17 } } }
	const at = connectorsAt(t, 78, 16)
	assert.equal(at.find((k) => k.ref === "J5")!.offsetMm, 12)
	assert.deepEqual(connectorsOffEdge({ ...t, values: { ...t.values, outline: { ...t.values.outline!, heightMm: 16 }, connectors: at } }), [])
})
