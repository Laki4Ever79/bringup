import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { boardParts, bringupPads, circuitFromContract, debugPort, recoveryPads, testPoints } from "../src/codegen/circuit.ts"
import { checkConsistency } from "../src/contract/consistency.ts"
import { partsFromCircuitJson } from "../src/tools/board-nets.ts"
import { readBoardEdits } from "../src/tools/kicad-read.ts"
import { buildBoard } from "../src/tools/board.ts"
import { detectEnvironment } from "../src/tools/env.ts"
import { fixtureContract } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { tempDir } from "./helpers.ts"

const KICAD_IMAGE = "kicad/kicad:10.0"
const PATH = [fileURLToPath(new URL("../tools/node/node_modules/.bin", import.meta.url)), process.env.PATH].join(delimiter)
const hasTsci = spawnSync("tsci", ["--version"], { env: { ...process.env, PATH } }).status === 0
const hasKicad = spawnSync("docker", ["image", "inspect", KICAD_IMAGE], { stdio: "ignore" }).status === 0
const env = await detectEnvironment(fileURLToPath(new URL("..", import.meta.url)))
// The board as a run builds it (buildBoard: its layouts, the via fix-ups, KiCad's DRC), not one raw tscircuit build:
// a raw build failed whenever tscircuit's router dropped a via on a pad, which the board build slides off or retries
// (the SHT40's 0.5 mm VSS pad on the 50×30 fixture, 29 Nov 2026).
async function built(s: ContractSnapshot) {
	const board = await buildBoard(env, tempDir(), s, s.revision)
	const elements = JSON.parse(readFileSync(join(board.dir, "dist/board/circuit.json"), "utf8"))
	return { board, elements }
}

test("board builds and passes consistency", { skip: !(hasTsci && hasKicad && env.tsci && env.kicad) && "tsci or the kicad docker image is missing", timeout: 600_000 }, async () => {
	const s = fixtureContract()
	const { board, elements } = await built(s)
	const pcbPath = board.pcbPath
	assert.ok(existsSync(pcbPath))
	// Routed: by tscircuit (its traces in circuit.json) or by Freerouting (its tracks in the kicad_pcb only).
	assert.ok(elements.some((e: any) => e.type === "pcb_trace") || /\(segment\b/.test(readFileSync(pcbPath, "utf8")), "the router produced no traces")
	// KiCad loaded the exported board and checked it (its DRC with the fab's rules: clean).
	assert.ok(board.drc, "KiCad's DRC ran")
	assert.equal(board.drc!.errors + board.drc!.unconnected, 0, board.drc!.firstError ?? "")
	assert.deepEqual(partsFromCircuitJson(elements), board.parts)
	// The real build carries each part's MPN, so the part check compares MPNs rather than skipping them.
	for (const p of s.values.parts!) assert.equal(board.parts?.[p.ref]?.mpn, p.mpn, p.ref)
	assertRoundTrip(s, readFileSync(pcbPath, "utf8"))
	const kinds = checkConsistency(s, { board }).map((v) => v.kind)
	assert.ok(!kinds.includes("net-missing"), `violations: ${kinds}`)
	assert.ok(!kinds.includes("outline-mismatch"), `violations: ${kinds}`)
	assert.ok(!kinds.includes("part-mismatch"), `violations: ${kinds}`)
})

// The contract's outline and connectors survive the trip contract → codegen → tscircuit → .kicad_pcb → readBoardEdits.
function assertRoundTrip(s: ContractSnapshot, pcbText: string) {
	const edits = readBoardEdits(pcbText)
	const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= 0.1, `${what}: read ${a}, contract ${b}`)
	near(edits.outline.widthMm, s.values.outline!.widthMm, "width")
	near(edits.outline.heightMm, s.values.outline!.heightMm, "height")
	for (const c of s.values.connectors!) {
		const read = edits.connectors.find((e) => e.ref === c.ref)
		assert.equal(read?.edge, c.edge, c.ref)
		near(read!.offsetMm, c.offsetMm, `${c.ref} offset`)
	}
}

// The shape of a real mock run: LDO, USB-C on the bottom, a button on top, a status LED and 14 passives.
function busyContract() {
	const s = fixtureContract()
	s.values.parts = s.values.parts!.filter((p) => p.role !== "ldo")
	s.values.parts!.push({ ref: "U3", role: "ldo", mpn: "AP2112K-3.3TRG1", lcsc: "C51118", footprint: "sot23_5", pins: ["VIN", "GND", "EN", "NC", "VOUT"] })
	s.values.connectors = [
		{ ref: "J1", kind: "usb-c", edge: "bottom", offsetMm: 25, widthMm: 9, heightMm: 7 },
		{ ref: "SW1", kind: "button", edge: "top", offsetMm: 25, widthMm: 4, heightMm: 3 },
	]
	s.values.pins!.push({ signal: "STATUS_LED", gpio: 10, partRef: "D1", partPin: "A" })
	for (let i = 1; i <= 7; i++) {
		s.values.parts!.push({ ref: `R${i}`, role: "resistor", mpn: "0402WGF1001TCE", lcsc: "C11702", footprint: "0402", pins: ["pin1", "pin2"] })
		s.values.parts!.push({ ref: `C${i}`, role: "capacitor", mpn: "CL05B104KO5NNNC", lcsc: "C1525", footprint: "0402", pins: ["pin1", "pin2"] })
	}
	return s
}

test("busy mock-run contract: J1 on the bottom and SW1 on top read back from the .kicad_pcb", { skip: !hasTsci && "tsci is missing", timeout: 300_000 }, () => {
	const s = busyContract()
	const dir = tempDir()
	writeFileSync(join(dir, "board.circuit.tsx"), circuitFromContract(s))
	execFileSync("tsci", ["build", "board.circuit.tsx", "--kicad-project"], { cwd: dir, env: { ...process.env, PATH }, stdio: "pipe" })
	assertRoundTrip(s, readFileSync(join(dir, "dist/board/kicad/board.kicad_pcb"), "utf8"))
})

for (const [name, contract] of [["fixture", fixtureContract], ["busy mock-run contract", busyContract]] as const) {
	test(`${name}: built components don't overlap and stay on the board`, { skip: !(hasTsci && env.tsci && env.kicad) && "tsci or KiCad is missing", timeout: 600_000 }, async () => {
		const s = contract()
		const { board, elements } = await built(s)
		const names = new Map(elements.filter((e: any) => e.type === "source_component").map((e: any) => [e.source_component_id, e.name]))
		const boxes = elements.filter((e: any) => e.type === "pcb_component").map((c: any) => ({ ref: names.get(c.source_component_id), layer: c.layer ?? "top", x: c.center.x, y: c.center.y, w: c.width, h: c.height }))
		const { widthMm: w, heightMm: h } = s.values.outline!
		// The parts on top, and underneath the pads and the debug footprint (they share x/y with top parts by design).
		const underside = [...testPoints(s).placed, ...recoveryPads(s).placed, ...bringupPads(s).placed, ...(debugPort(s).placed ? [debugPort(s).placed!] : [])].map((p) => p.ref)
		assert.equal(boxes.length, boardParts(s).length + underside.length, "component count")
		assert.deepEqual(boxes.filter((b: any) => b.layer === "bottom").map((b: any) => b.ref).sort(), [...underside].sort(), "the underside items are on the bottom")
		for (const b of boxes) assert.ok(Math.abs(b.x) + b.w / 2 <= w / 2 && Math.abs(b.y) + b.h / 2 <= h / 2, `${b.ref} is outside the ${w}×${h} board`)
		for (let i = 0; i < boxes.length; i++) {
			for (let j = i + 1; j < boxes.length; j++) {
				const [a, b] = [boxes[i], boxes[j]]
				if (a.layer !== b.layer) continue
				const gap = Math.max(Math.abs(a.x - b.x) - (a.w + b.w) / 2, Math.abs(a.y - b.y) - (a.h + b.h) / 2)
				assert.ok(gap > 0, `${a.ref} overlaps ${b.ref}`)
			}
		}
		assert.ok(elements.some((e: any) => e.type === "pcb_trace") || /\(segment\b/.test(readFileSync(board.pcbPath, "utf8")), "the router produced no traces")
	})
}
