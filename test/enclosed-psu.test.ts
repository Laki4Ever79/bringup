// BRI-141 phase 2b, the user's "Offer both": a printer on an enclosed 24 V supply instead of the desktop brick. Its
// parts (the supply, a fused switched inlet, fuses, earth lugs), the board's screw terminal, the guide's mains steps,
// and only when the brief allows it (mains wiring named, the cheapest build, or a budget the saving is needed for).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cncPartLines, MAINS_SAFETY } from "../src/cnc/parts-list.ts"
import { brickJackFor } from "../src/cnc/wiring-auto.ts"
import { inputChecks } from "../src/cnc/input-checks.ts"
import { defaultCheckCatalog } from "../src/mechanics/checks.ts"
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
const KF301 = { ref: "J2", role: "connector", mpn: "KF301-5.0-2P", lcsc: "C474881", footprint: "pinrow2_p5_id1.2_od2.6", pins: ["VIN", "GND"] }
const KF7620 = { ref: "J2", role: "connector", mpn: "KF7620-7.62-2P", lcsc: "C475104", footprint: "pinrow2_p7.62_id1.8_od3.2", pins: ["VIN", "GND"] }
const checked = async (s: ContractSnapshot) => {
	const cost = (await priceDesign(s, { live: false, now: NOW }))!
	return costChecks({ ...s, values: { ...s.values, cost } } as ContractSnapshot, { now: NOW }).filter((v) => v.severity !== "warn").map((v) => v.kind)
}

test("the brick stays the default: its plug header, no mains lines", () => {
	const s = snap("dc-brick")
	assert.equal(brickJackFor(s, parts), "DLL-5566-6A")
	assert.deepEqual(cncPartLines(s, cat).filter((l) => /power|mains|earth/.test(l.item)).map((l) => l.item), ["power brick"])
})

test("an enclosed supply: the LRS-350-24 on the board's 30 A KF7620 screw terminal (the printer's 11.67 A needs 16.67 A at the 70 % margin), a fused switched inlet, a spare fuse, two earth lugs, the safety note on its line", () => {
	const s = snap("enclosed-psu")
	assert.equal(cncShapeError(s.values.cnc), null)
	assert.equal(brickJackFor(s, parts), "KF7620-7.62-2P")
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

test("a terminal not yet routed on a board would warn on every enclosed-supply design using it; the KF301 (4 Dec 2026) and the KF7620 (8 Dec 2026: the enclosed CNC fixture, 85x69 mm, 4 layers, DRC 0/0) are routed, so neither does", async () => {
	assert.equal(parts.find((p: { mpn: string }) => p.mpn === "KF301-5.0-2P").routed, true)
	assert.equal(parts.find((p: { mpn: string }) => p.mpn === "KF7620-7.62-2P").routed, true)
	const s = snap("enclosed-psu", "the cheapest build")
	const unrouted = async (j2: Record<string, unknown>) => {
		const c = { ...s, values: { ...s.values, parts: [...((s.values.parts ?? []) as { ref: string }[]).filter((p) => p.ref !== "J2"), j2] } } as unknown as ContractSnapshot
		const cost = (await priceDesign(c, { live: false, now: NOW }))!
		return costChecks({ ...c, values: { ...c.values, cost } } as ContractSnapshot, { now: NOW, boardParts }).filter((v) => /has not been routed on a board yet/.test(v.message))
	}
	let boardParts: unknown[] | undefined
	assert.deepEqual(await unrouted(KF7620), [])
	assert.deepEqual(await unrouted(KF301), [])
	// No catalog terminal is unrouted now, so a made-up one (in this test only, not the catalog) keeps the warning path
	// covered (lead-2, 8 Dec 2026): the KF7620 under another name, its routed flag off.
	const kf = parts.find((p: { mpn: string }) => p.mpn === "KF7620-7.62-2P")
	boardParts = [...parts, { ...kf, mpn: "TEST-UNROUTED-7.62-2P", routed: undefined }]
	const v = await unrouted({ ...KF7620, mpn: "TEST-UNROUTED-7.62-2P" })
	assert.equal(v.length, 1)
	assert.equal(v[0].severity, "warn")
	assert.match(v[0].message, /\(TEST-UNROUTED-7\.62-2P\) has not been routed on a board yet/)
})

test("the enclosed supply's wires need the board's screw terminal rated within the 70 % margin: a brick's header or the KF301 (16 A for 16.67 A) as the input is a finding for the parts agent, the KF7620 isn't", async () => {
	const s = snap("enclosed-psu", "the cheapest build")
	const withJ2 = (j2: Record<string, unknown>) => ({ ...s, values: { ...s.values, parts: [...((s.values.parts ?? []) as { ref: string }[]).filter((p) => p.ref !== "J2"), j2] } }) as unknown as ContractSnapshot
	const finding = async (c: ContractSnapshot) => costChecks({ ...c, values: { ...c.values, cost: (await priceDesign(c, { live: false, now: NOW }))! } } as ContractSnapshot, { now: NOW }).find((x) => x.kind === "supply-terminal")
	const header = { ref: "J2", role: "connector", mpn: "DLL-5566-6A", lcsc: "C22365701", footprint: "dll5566-6a", pins: ["VIN", "VIN_2", "VIN_3", "GND", "GND_2", "GND_3"] }
	const v = await finding(withJ2(header))
	assert.deepEqual(v?.affects, ["parts"])
	assert.match(v!.message, /J2 is DLL-5566-6A; make it KF7620-7\.62-2P \(pins VIN, GND/)
	assert.match((await finding(withJ2(KF301)))!.message, /J2 is KF301-5\.0-2P; make it KF7620-7\.62-2P/)
	assert.equal(await finding(withJ2(KF7620)), undefined)
})

test("the KF301 (16 A, Kefa's UL figure, the lower of its two) no longer takes the printer's enclosed supply: without the KF7620 it is the largest screw terminal left, and a KF301 input holds naming the 16.67 A it needs", () => {
	const s = snap("enclosed-psu")
	// With no screw terminal rated for it, the pick is the kind's largest, the KF301, never the barrel jack on a mains
	// supply (BRI-145, 173e9efe), and inputChecks holds it, naming the rating it needs (below): it never passes silently.
	assert.equal(brickJackFor(s, parts.filter((p: { mpn: string }) => p.mpn !== "KF7620-7.62-2P")), "KF301-5.0-2P")
	const values = { ...s.values, parts: [...(s.values.parts ?? []).filter((p) => p.ref !== "J2"), KF301] } as unknown as Parameters<typeof inputChecks>[0]
	const v = inputChecks(values, defaultCheckCatalog()).filter((x) => x.severity !== "warn" && /J2 \(KF301-5\.0-2P, 16 A\)/.test(x.message))
	assert.equal(v.length, 1)
	assert.match(v[0].message, /worst normal draw of 11\.67 A, over 70 % of its rating \(11\.2 A\).+a connector rated 16\.67 A or more/)
})

test("brickJackFor sizes each connector for the brick bought for it and the input fuse's mustOpenA (lead-6, 6 Dec 2026)", () => {
	const fused = snap("dc-brick")
	const s = { values: { ...fused.values, parts: (fused.values.parts ?? []).filter((p) => p.role !== "input-fuse") } } as ContractSnapshot
	const dll = parts.find((p: any) => p.mpn === "DLL-5566-6A")
	// A 20 A Mini-Fit header: it carries the GST280A's 15.75 A, so it is picked over the 27 A one with no fuse on the board...
	const mid = { ...dll, mpn: "MID-20A", ratedA: 20, ratedAPerContact: undefined }
	assert.equal(brickJackFor(s, [...parts, mid]), "MID-20A")
	// ...but not once the board's input fuse may pass 27 A for up to 600 s: inputChecks would hold it.
	assert.equal(brickJackFor(fused, [...parts, mid]), "DLL-5566-6A")
})
