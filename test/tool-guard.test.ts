// A tool that throws doesn't halt its agent (src/agents/common.ts guardTool), and a part with no pins is refused at the
// contract (real CNC run 4, 29 Nov 2026: U7 with pins [] made chip support throw inside the architect's tool call; the
// architect halted and the run idled 40 minutes to its cap).
import { test } from "node:test"
import assert from "node:assert/strict"
import { guardTool } from "../src/agents/common.ts"
import { BringupState } from "../src/runtime.ts"
import { OWNERS } from "../src/contract/types.ts"
import { fixtureContract } from "./fixture.ts"
import { tempDir } from "./helpers.ts"

test("a throwing tool returns its error to the agent instead of throwing", async () => {
	const t = guardTool({ type: "function", name: "boom", description: "", parameters: {}, invoke: async () => { throw new Error('chip support: "VCC" is no end and no pin of U7 ()') } } as never) as { invoke: (a: unknown) => Promise<{ status: string; error: string }> }
	const r = await t.invoke({})
	assert.equal(r.status, "error")
	assert.match(r.error, /couldn't process this call: chip support: "VCC" is no end and no pin of U7 \(\)\. Nothing was changed/)
	const ok = guardTool({ type: "function", name: "fine", description: "", parameters: {}, invoke: async () => 42 } as never) as { invoke: (a: unknown) => Promise<number> }
	assert.equal(await ok.invoke({}), 42)
})

test("a part with no pins is refused with the part named", () => {
	const state = new BringupState(tempDir(), 3000)
	const b = fixtureContract()
	const parts = [...b.values.parts!, { ref: "U7", role: "enable-gate", mpn: "SN74LVC1G32DBVR", lcsc: "C19829663", footprint: "sot23_5", pins: [] }]
	const r = state.contract.propose({ field: "parts", value: parts as never, by: OWNERS.parts, baseVersion: 0 })
	assert.notEqual(r.status, "applied")
	assert.match(JSON.stringify(r), /every part needs its pins .* U7 \(SN74LVC1G32DBVR\) has none/)
})
