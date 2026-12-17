import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadSpec, missingPaths } from "../src/system/spec.ts"
import { runSystem } from "../src/system/run.ts"
import { tempDir } from "./helpers.ts"

// 8 Dec walk: a system spec copied outside examples/ left its relative briefs unresolved; the mock sat 25 minutes with
// empty board folders. A missing brief (or run folder) fails at once, naming the path.
test("a system spec's missing brief or run folder is named before anything starts", async () => {
	const dir = tempDir()
	writeFileSync(join(dir, "here.md"), "a board")
	mkdirSync(join(dir, "old-run"))
	writeFileSync(join(dir, "system.json"), JSON.stringify({ name: "s", boards: [{ name: "main", brief: "here.md" }, { name: "arm", brief: "briefs/arm.md" }, { name: "io", run: "runs/io" }, { name: "old", run: "old-run" }], links: [] }))
	const spec = loadSpec(join(dir, "system.json"))
	assert.deepEqual(missingPaths(spec), [`board arm: its brief ${join(dir, "briefs/arm.md")} doesn't exist`, `board io: its run folder ${join(dir, "runs/io")} doesn't exist`])
	// The real start (no injected one): it fails before any board process or folder.
	await assert.rejects(runSystem({ spec, outDir: join(dir, "out"), mock: true }), /board arm: its brief .*briefs\/arm\.md doesn't exist/)
	assert.equal(existsSync(join(dir, "out")), false)
})
