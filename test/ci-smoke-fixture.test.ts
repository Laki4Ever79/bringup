// BRI-165: the OS smoke test (scripts/ci-smoke.mjs, CI only) fell out of step with the code it tests and stayed red for
// five days unseen: its fake Studio's token and device code were shorter than login.ts accepts (since the S-audit shapes),
// and its `add` check looked for "Bringup added in" after the rename to Oposum. This test runs locally with every push
// that touches the connector, the MCP setup or the smoke script, so the next drift fails here, not on a CI page.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEVICE_CODE_SHAPE, TOKEN_SHAPE } from "../src/connector/login.ts"

const smoke = readFileSync(join(process.cwd(), "scripts/ci-smoke.mjs"), "utf8")

test("the smoke's fake Studio hands out a token and device code login.ts accepts", () => {
	const token = /const TOKEN = "(.+?)"/.exec(smoke)?.[1]
	const device = /const DEVICE_CODE = "(.+?)"/.exec(smoke)?.[1]
	assert.ok(token && TOKEN_SHAPE.test(token), `the fake token ${token} doesn't fit TOKEN_SHAPE ${TOKEN_SHAPE}`)
	assert.ok(device && DEVICE_CODE_SHAPE.test(device), `the fake device code ${device} doesn't fit DEVICE_CODE_SHAPE ${DEVICE_CODE_SHAPE}`)
	assert.match(smoke, /deviceCode: DEVICE_CODE\b/)
})

test("the smoke's add check matches what `bringup-mcp add` really prints", () => {
	const re = new RegExp(/const m = \/(.+?)\/\.exec\(r\.stdout/.exec(smoke)![1])
	const home = mkdtempSync(join(tmpdir(), "smoke-fixture-"))
	const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: join(home, ".config"), BRINGUP_CONFIG_SANDBOX: home }
	const r = spawnSync(process.execPath, ["bin/bringup-mcp.js", "add", "cursor"], { env, encoding: "utf8", timeout: 120_000 })
	assert.equal(r.status, 0, r.stderr)
	const m = re.exec(r.stdout)
	assert.ok(m, `the smoke's regex ${re} misses add's output: ${r.stdout.trim()}`)
	assert.ok(m[1].startsWith(home), `add wrote outside the sandbox: ${m[1]}`)
})

test("the smoke's MCP client gives a tool call no more than a real client's 60 s", () => {
	const cap = /const CLIENT_TOOL_MS = ([\d_]+)/.exec(smoke)?.[1]
	assert.ok(cap && Number(cap.replace(/_/g, "")) <= 60_000, `CLIENT_TOOL_MS is ${cap}: a real MCP client gives up at 60 s`)
	assert.match(smoke, /Math\.min\(ms, CLIENT_TOOL_MS\)/, "every tools/call is capped, whatever a step asks")
})
