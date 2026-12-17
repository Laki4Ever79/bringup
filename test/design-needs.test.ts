// BRI-33: setup offers only what the user's own designs need (src/setup/design-needs.ts, domains.ts setupListing).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { designNeeds, needsOf } from "../src/setup/design-needs.ts"
import { setupCli, setupListing } from "../src/setup/domains.ts"
import { tempDir } from "./helpers.ts"

const run = (root: string, name: string, values: Record<string, unknown>, built: string[] = []) => {
	mkdirSync(join(root, name), { recursive: true })
	writeFileSync(join(root, name, "contract.json"), JSON.stringify({ revision: 1, values, versions: {} }))
	for (const f of built) {
		mkdirSync(join(root, name, f, ".."), { recursive: true })
		writeFileSync(join(root, name, f), "x")
	}
}

test("each kind of design needs its own domains: routing with its board (built or not), sim for a robot, a pack for its firmware", () => {
	const gadget = { pins: {}, outline: {}, parts: [] }
	assert.deepEqual(needsOf(gadget), ["board", "routing", "case", "firmware"], "a first board is routed on the best path too")
	assert.deepEqual(needsOf({ mechanics: {} }), ["case"], "no board, no routing")
	assert.deepEqual(needsOf({ ...gadget, motion: {} }), ["board", "routing", "case", "firmware", "sim"])
	assert.deepEqual(needsOf({ cnc: { process: "print", firmware: "marlin" } }), ["board", "routing", "case", "firmware", "marlin"])
	assert.deepEqual(needsOf({ cnc: { firmware: "fluidnc" } }), ["board", "routing", "case", "firmware", "fluidnc"])
	assert.deepEqual(needsOf({ cnc: { firmware: "something-else" } }), ["board", "routing", "case", "firmware"])
})

test("the runs folder is read once per design; a broken or missing contract is skipped, a missing folder is no designs", () => {
	assert.deepEqual(designNeeds(join(tempDir(), "nothing")), { designs: 0, needs: {} })
	const root = tempDir()
	run(root, "rover", { pins: {}, outline: {}, motion: {} })
	mkdirSync(join(root, "broken"))
	writeFileSync(join(root, "broken", "contract.json"), "{not json")
	mkdirSync(join(root, "no-contract"))
	writeFileSync(join(root, "notes.txt"), "")
	const r = designNeeds(root)
	assert.equal(r.designs, 1)
	assert.deepEqual(Object.keys(r.needs), ["board", "routing", "case", "firmware", "sim"])
	assert.equal(r.needs.sim, "rover", "it names a design that needs it")
})

test("the listing offers what the designs need: the board with its routing, no CNC pack without a CNC", () => {
	const home = tempDir(), root = tempDir()
	const none = setupListing(home, designNeeds(root))
	assert.match(none, /^No designs on this machine yet: a first design needs board, routing, case and firmware; sim is offered for a robot,/m)
	assert.match(none, /^Install:  npx bringup-mcp setup board routing case firmware /m)

	run(root, "bracket", { mechanics: {} })
	const one = setupListing(home, designNeeds(root))
	assert.match(one, /^Your 1 design on this machine need case; setup offers only those\.$/m)
	assert.match(one, /^Install:  npx bringup-mcp setup case$/m)
	assert.match(one, /^  routing .*\(offered with the board, for a design that has one\)$/m)
	assert.match(one, /^  sim .*\(offered for a robot\)$/m)
	assert.match(one, /^  marlin .*\(offered for a machine on it\)$/m)

	run(root, "printer", { cnc: { process: "print", firmware: "marlin" } })
	const two = setupListing(home, designNeeds(root))
	assert.match(two, /^Your 2 designs on this machine need board, routing, case, firmware and marlin;/m)
	assert.match(two, /^Install:  npx bringup-mcp setup board routing case firmware marlin /m)
	assert.doesNotMatch(two.match(/^Install: .*$/m)![0], /fluidnc|grblhal|sim/)
	assert.match(two, /^  marlin +not installed +~155 MB, ~30 s +a 3D printer's own Marlin firmware$/m)
})

test("installing the board offers routing with it, unless no design here has a board", async () => {
	const said: string[] = []
	const err = console.error, saved = { BRINGUP_OUT: process.env.BRINGUP_OUT, BRINGUP_HOME: process.env.BRINGUP_HOME }
	console.error = (m: string) => said.push(m)
	// The board "installed" already: installDomain sees its tsci and does nothing.
	const home = tempDir()
	mkdirSync(join(home, "tools", "node", "node_modules", ".bin"), { recursive: true })
	writeFileSync(join(home, "tools", "node", "node_modules", ".bin", process.platform === "win32" ? "tsci.cmd" : "tsci"), "")
	const root = tempDir()
	Object.assign(process.env, { BRINGUP_OUT: root, BRINGUP_HOME: home })
	try {
		run(root, "bracket", { mechanics: {} })
		assert.equal(await setupCli(["board"]), 0)
		assert.doesNotMatch(said.join("\n"), /^routing:/m)
		run(root, "gadget", { pins: {}, outline: {} })
		assert.equal(await setupCli(["board"]), 0)
		assert.match(said.join("\n"), /^routing: not installed\..*Install: npx bringup-mcp setup routing$/m)
	} finally {
		console.error = err
		for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]
		else process.env[k] = v
	}
})
