// A tool that throws doesn't halt its agent (src/agents/common.ts guardTool), and a part with no pins is refused at the
// contract (real CNC run 4, 29 Nov 2026: U7 with pins [] made chip support throw inside the architect's tool call; the
// architect halted and the run idled 40 minutes to its cap).
import { test } from "node:test"
import assert from "node:assert/strict"
import { guardTool } from "../src/agents/common.ts"
import { DesignContract } from "../src/contract/contract.ts"

test("a throwing tool returns its error to the agent instead of throwing", async () => {
	const t = guardTool({ type: "function", name: "boom", description: "", parameters: {}, invoke: async () => { throw new Error('chip support: "VCC" is no end and no pin of U7 ()') } } as never) as { invoke: (a: unknown) => Promise<{ status: string; error: string }> }
	const r = await t.invoke({})
	assert.equal(r.status, "error")
	assert.match(r.error, /couldn't process this call: chip support: "VCC" is no end and no pin of U7 \(\)\. Nothing was changed/)
	const ok = guardTool({ type: "function", name: "fine", description: "", parameters: {}, invoke: async () => 42 } as never) as { invoke: (a: unknown) => Promise<number> }
	assert.equal(await ok.invoke({}), 42)
})

test("a catalog part written without the pins its entry lists is refused with the part named; with its pins it applies", () => {
	const c = new DesignContract()
	c.setCatalog([{ role: "enable-gate", mpn: "SN74LVC1G32DBVR", lcsc: "C19829663", pins: ["A", "B", "GND", "Y", "VCC"] } as never])
	const gate = { ref: "U7", role: "enable-gate", mpn: "SN74LVC1G32DBVR", lcsc: "C19829663", footprint: "sot23_5", pins: [] as string[] }
	const r = c.propose({ field: "parts", value: [gate], by: "parts", baseVersion: 0 })
	assert.equal(r.status, "invalid")
	assert.match((r as { reason: string }).reason, /every part needs its pins .* U7 \(SN74LVC1G32DBVR\) has none; its catalog pins are A, B, GND, Y, VCC/)
	assert.equal(c.propose({ field: "parts", value: [{ ...gate, pins: ["A", "B", "GND", "Y", "VCC"] }], by: "parts", baseVersion: 0 }).status, "applied")
})
