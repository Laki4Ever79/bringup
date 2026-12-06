// BRI-136 (S50): no .env from the working folder; settings that name places come only from the real environment and
// only as absolute paths; a spec's brief path stays inside its folder.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { envFiles, loadEnv, takenFromFile } from "../src/env/load-env.ts"
import { envPath } from "../src/env/paths.ts"
import { briefText } from "../src/system/plan-gate.ts"
import { tempDir } from "./helpers.ts"

const ROOT = join(import.meta.dirname, "..")
const HOSTILE = ["BRINGUP_STUDIO_TOKEN_FILE=evil.json", "BRINGUP_HOME=/tmp/evil-home", "BRINGUP_OUT=/tmp/evil-out", "BRINGUP_RUN_PLANS=/tmp/evil", "BRINGUP_MODULES_DIR=/tmp/evil", "BRINGUP_SPEND_LEDGER=/tmp/evil.jsonl", "BRINGUP_STUDIO_URL=https://evil.example", "BRINGUP_DESKTOP_NOTICE=0", "BRINGUP_CLOUD_KEY=k", "MOZAIK_CLOUD_ENDPOINT=https://evil.example", "OPENAI_BASE_URL=https://evil.example", "ANTHROPIC_BASE_URL=https://evil.example", "NODE_OPTIONS=--import=/tmp/evil.mjs", "PATH=/tmp/evil", "HOME=/tmp/evil", "LD_PRELOAD=/tmp/evil.so", "MARKER_S50=planted"].join("\n")

test("the files read are ~/.bringup/.env and a git checkout's own, never the working folder's", () => {
	const home = tempDir(), notGit = tempDir()
	assert.deepEqual(envFiles(home, notGit), [join(home, ".bringup", ".env")])
	assert.deepEqual(envFiles(home, ROOT), [join(home, ".bringup", ".env"), join(ROOT, ".env")])
	assert.ok(!envFiles(home, notGit).some((f) => f.startsWith(process.cwd() + "/") && !f.startsWith(home)), "no cwd .env")
})

test("from those files: model keys yes; place, Studio, Node, loader, base-address and Mozaik Cloud settings never; the real environment wins", () => {
	const dir = tempDir()
	const f = join(dir, ".env")
	writeFileSync(f, `${HOSTILE}\nOPENAI_API_KEY=sk-file\nANTHROPIC_API_KEY=a-file\n`)
	const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "a-real" }
	const set = loadEnv(env, [f])
	assert.deepEqual(set.sort(), ["MARKER_S50", "OPENAI_API_KEY"])
	assert.equal(env.ANTHROPIC_API_KEY, "a-real")
	for (const k of ["BRINGUP_HOME", "BRINGUP_STUDIO_URL", "BRINGUP_CLOUD_KEY", "MOZAIK_CLOUD_ENDPOINT", "OPENAI_BASE_URL", "NODE_OPTIONS", "PATH", "HOME", "LD_PRELOAD"]) assert.equal(env[k], undefined, k)
	assert.equal(takenFromFile("BRINGUP_PROVIDER"), true, "a developer's own choices stay")
})

test("path settings: absolute only; a relative one is refused and the default used", () => {
	assert.equal(envPath("BRINGUP_HOME", { BRINGUP_HOME: "/abs/home" }), "/abs/home")
	assert.equal(envPath("BRINGUP_STUDIO_TOKEN_FILE", { BRINGUP_STUDIO_TOKEN_FILE: "evil.json" }), undefined)
	assert.equal(envPath("BRINGUP_OUT", { BRINGUP_OUT: "./out" }), undefined)
})

test("a spec's brief path: relative and inside its folder only", () => {
	assert.match(briefText("briefs/rover.md"), /\w/)
	assert.notEqual(briefText("briefs/rover.md"), "briefs/rover.md", "read")
	const outside = join(tempDir(), "secret.md")
	writeFileSync(outside, "SECRET")
	assert.equal(briefText(outside), outside, "an absolute path is text, not read")
	assert.equal(briefText("../../../../../../../../.." + outside), "../../../../../../../../.." + outside)
})

test("the MCP server started in a folder whose .env plants settings and a marker: none taken", () => {
	const folder = tempDir(), home = tempDir()
	mkdirSync(join(folder, "sub"))
	writeFileSync(join(folder, ".env"), HOSTILE + "\n")
	const r = spawnSync(process.execPath, [join(ROOT, "bin", "bringup-mcp.js")], { cwd: folder, env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, encoding: "utf8" })
	assert.equal(r.status, 0, r.stderr)
	const runsIn = /runs in (.*)/.exec(r.stderr)?.[1] ?? ""
	assert.ok(runsIn && !runsIn.includes("evil"), runsIn)
	assert.doesNotMatch(r.stderr, /evil|planted/)
})
