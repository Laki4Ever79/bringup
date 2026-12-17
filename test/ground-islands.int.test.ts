// The no-Freerouting rover's ground (lead-2, 9 Dec 2026), on its rev-19 board as tscircuit routed it (cad's
// rover-cad-75e33464-nofr: 2 unconnected, both top-layer ground pour islands round the ESP32-C3's GND pads). Real copper
// first: the stitch gives the island under the module its vias (Espressif: solid ground under the module, stitched to the
// plane); only a sliver with no via spot at all, reaching only the module's own GND pads, is joined through the module.
import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, readFileSync, writeFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { join } from "node:path"
import { ROOT } from "../src/run.ts"
import { detectEnvironment } from "../src/tools/env.ts"
import { groundStep } from "../src/tools/freerouting.ts"
import { internalPadGroups, islandLines, markInternalPads, moduleOnlyIslands } from "../src/tools/internal-pads.ts"
import { judgeGroundEnds } from "../src/tools/copper-path.ts"
import { runDrc } from "../src/tools/drc.ts"
import { tempDir } from "./helpers.ts"

const env = await detectEnvironment(ROOT)
const DATA = join(ROOT, "test/data/rover-nofr-r19")

test("rev-19: the island under the module gets its vias, only U1.14's sliver is joined through U1, and nothing is left unconnected", { skip: !env.kicad && "the kicad docker image is missing", timeout: 300_000 }, async () => {
	const dir = tempDir()
	writeFileSync(join(dir, "board.kicad_pcb"), gunzipSync(readFileSync(join(DATA, "board.kicad_pcb.gz"))))
	copyFileSync(join(DATA, "board.kicad_pro"), join(dir, "board.kicad_pro"))
	const before = await runDrc(env, dir, "board.kicad_pcb", "board.kicad_pro", [])
	assert.equal(before?.unconnected, 2, "the board as the mock left it")

	const ground = await groundStep(ROOT, dir, "board.kicad_pcb", true)
	assert.ok(ground, "the ground step ran")
	assert.ok(ground.vias >= 20, `stitch vias: ${ground.vias}`)
	const underModule = ground.islands.find((i) => i.layer === "F.Cu" && i.pads.includes("U1.36"))!
	assert.ok(underModule.areaMm2 > 50 && underModule.vias >= 10, JSON.stringify(underModule))

	const groups = internalPadGroups(JSON.parse(readFileSync(join(DATA, "internal-pads.json"), "utf8")).elements)
	const lone = moduleOnlyIslands(ground.islands, groups)
	assert.deepEqual([...lone].map(([ref, is]) => [ref, is.map((i) => i.pads)]), [["U1", [["U1.14"]]]])
	assert.ok(lone.get("U1")![0].areaMm2 < 2)
	assert.match(islandLines(lone)[0], /^joined through U1's internal GND only: no via spot \(F\.Cu, [\d.]+ mm² at U1\.14\)$/)

	// The pour network (lead-2, 10 Dec 2026): the stitched piece under the module is one network with the bottom pour;
	// U1.14's sliver, with no via, is its own. A GND end from the sliver is "apart", one across the main pour "joined".
	// The main pour: the largest GND piece on a layer other than the module's F.Cu (B.Cu, or In1 on a 4-layer board).
	const bottom = ground.islands.filter((i) => i.net === "GND" && i.layer !== "F.Cu").sort((a, b) => b.areaMm2 - a.areaMm2)[0]
	assert.ok(bottom, `a GND piece off F.Cu: ${JSON.stringify(ground.islands.map((i) => [i.layer, i.areaMm2, i.joined]))}`)
	assert.equal(underModule.joined, bottom.joined, "the piece under the module joins the bottom pour through its stitch vias")
	assert.notEqual(lone.get("U1")![0].joined, bottom.joined, "U1.14's sliver is joined only inside U1")
	const cap = underModule.pads.find((p) => !p.startsWith("U1."))
	const end = (pin: string, to: string) => ({ label: `${pin} to ${to}`, mm: 6, bound: 5, ground: true, pin, cap: to })
	const judged = judgeGroundEnds([end("U1.14", "U1.36"), end("U1.36", cap ?? "U1.36")], ground.islands)
	assert.deepEqual(judged.map((j) => j.pour), ["apart", "joined"], JSON.stringify(cap))

	writeFileSync(join(dir, "board.kicad_pcb"), markInternalPads(readFileSync(join(dir, "board.kicad_pcb"), "utf8"), new Map([["U1", groups.get("U1")!]])))
	const after = await runDrc(env, dir, "board.kicad_pcb", "board.kicad_pro", [])
	assert.equal(after?.unconnected, 0)
	assert.equal(after?.errors, before?.errors, "no new DRC errors")
})
