// BRI-141 phase 2b, the user's "Offer both": a printer on an enclosed 24 V supply instead of the desktop brick. Its
// parts (the supply, a fused switched inlet, fuses, earth lugs), the board's screw terminal, the guide's mains steps,
// and only when the brief allows it (mains wiring named, the cheapest build, or a budget the saving is needed for).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cncPartLines, MAINS_SAFETY } from "../src/cnc/parts-list.ts"
import { brickJackFor } from "../src/cnc/wiring-auto.ts"
import { cncShapeError } from "../src/cnc/shape.ts"
import { costChecks, priceDesign } from "../src/tools/cost.ts"
import { assemblyOrder } from "../src/package/build.ts"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const root = join(import.meta.dirname, "..")
const cat = loadMechCatalog(root)
const parts = JSON.parse(readFileSync(join(root, "catalog/parts.json"), "utf8"))
const snap = (kind: "dc-brick" | "enclosed-psu", summary?: string, budgetUsd?: number) =>
	({ values: { ...PRINTER_DESIGN, requirements: { ...PRINTER_DESIGN.requirements!, ...(summary ? { summary } : {}), ...(budgetUsd ? { budgetUsd } : {}) }, cnc: { ...PRINTER_MACHINE, input: { ...PRINTER_MACHINE.input, kind } } } }) as unknown as ContractSnapshot
const NOW = () => new Date("2026-12-04T12:00:00Z")
const checked = async (s: ContractSnapshot) => {
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	return costChecks({ ...s, values: { ...s.values, cost } } as ContractSnapshot, { now: NOW }).filter((v) => v.severity !== "warn").map((v) => v.kind)
}

test("the brick stays the default: its plug header, no mains lines", () => {
	const s = snap("dc-brick")
	assert.equal(brickJackFor(s, parts), "DLL-5566-6A")
	assert.deepEqual(cncPartLines(s, cat).filter((l) => /power|mains|earth/.test(l.item)).map((l) => l.item), ["power brick"])
})

test("an enclosed supply: the LRS-350-24 on the board's 17 A screw terminal, a fused switched inlet, a spare fuse, two earth lugs, the safety note on its line", () => {
	const s = snap("enclosed-psu")
	assert.equal(cncShapeError(s.values.cnc), null)
	assert.equal(brickJackFor(s, parts), "KF301-5.0-2P")
	const ls = cncPartLines(s, cat).filter((l) => /power|mains|earth/.test(l.item))
	assert.deepEqual(ls.map((l) => [l.item, l.qty]), [["power supply", 1], ["mains inlet", 1], ["mains fuse", 2], ["earth lug", 2]])
	assert.match(ls[0].mpn, /LRS-350-24/)
	assert.ok(ls[0].why.includes(MAINS_SAFETY))
	const guide = assemblyOrder(s, [])
	assert.match(guide, /Unplugged: wire the inlet's L and N .* earth .* FG terminal and to the frame/)
	assert.match(guide, /set the supply's 115\/230 V switch/)
	assert.doesNotMatch(assemblyOrder(snap("dc-brick"), []), /inlet/)
})

test("chosen only when the brief allows it: a plain brief holds it for the mechanics agent; 'cheapest' or mains wiring named lets it through", async () => {
	assert.ok((await checked(snap("enclosed-psu"))).includes("supply-choice"))
	assert.ok(!(await checked(snap("enclosed-psu", "A 3D printer, the cheapest build possible"))).includes("supply-choice"))
	assert.ok(!(await checked(snap("enclosed-psu", "A 3D printer; I'm comfortable wiring mains"))).includes("supply-choice"))
	// A budget the brick fits: held (the saving isn't needed).
	assert.ok((await checked(snap("enclosed-psu", undefined, 5000))).includes("supply-choice"))
	assert.ok(!(await checked(snap("dc-brick"))).includes("supply-choice"))
})

test("the KF301 screw terminal has routed once (4 Dec 2026: the CNC fixture with it as J2, 4 layers, DRC 0/0), so no enclosed-supply design carries the never-routed warning", async () => {
	assert.equal(parts.find((p: { mpn: string }) => p.mpn === "KF301-5.0-2P").routed, true)
	const s = snap("enclosed-psu", "the cheapest build")
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	assert.ok(!costChecks({ ...s, values: { ...s.values, cost } } as ContractSnapshot, { now: NOW }).some((v) => /never been routed/.test(v.message)))
})

test("the enclosed supply's wires need the board's screw terminal: a brick's header as the input is a finding for the parts agent, the KF301 isn't", async () => {
	const s = snap("enclosed-psu", "the cheapest build")
	const withJ2 = (j2: Record<string, unknown>) => ({ ...s, values: { ...s.values, parts: [...((s.values.parts ?? []) as { ref: string }[]).filter((p) => p.ref !== "J2"), j2] } }) as unknown as ContractSnapshot
	const kinds = async (c: ContractSnapshot) => (await checked(c))
	const header = { ref: "J2", role: "connector", mpn: "DLL-5566-6A", lcsc: "C22365701", footprint: "dll5566-6a", pins: ["VIN", "VIN_2", "VIN_3", "GND", "GND_2", "GND_3"] }
	const v = costChecks({ ...withJ2(header), values: { ...withJ2(header).values, cost: (await priceDesign(withJ2(header), { live: false, now: NOW }))! } } as ContractSnapshot, { now: NOW }).find((x) => x.kind === "supply-terminal")
	assert.deepEqual(v?.affects, ["parts"])
	assert.match(v!.message, /J2 is DLL-5566-6A; make it KF301-5.0-2P \(pins VIN, GND/)
	const screw = { ref: "J2", role: "connector", mpn: "KF301-5.0-2P", lcsc: "C474881", footprint: "pinrow2_p5_id1.2_od2.6", pins: ["VIN", "GND"] }
	assert.ok(!(await kinds(withJ2(screw))).includes("supply-terminal"))
})
