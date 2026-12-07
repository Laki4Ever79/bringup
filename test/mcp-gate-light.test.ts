// The MCP gate's light part at every adopt push (lead-2, 7 Dec 2026: "breakage should be caught at adopt, not at
// publish"; the user: "mcp must never be broken on main"). scripts/mcp-gate.ts runs the whole newcomer path before a
// publish; this runs its quick steps through test:affected whenever the connector, the setup, the product's names or
// the bin change: `add` into each MCP client, the server each entry starts answering tools/list, and login. No design.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"

const BIN = join(process.cwd(), "bin/bringup-mcp.js")
const sandbox = () => {
	const out = mkdtempSync(join(tmpdir(), "mcp-gate-light-"))
	const home = join(out, "home")
	// Every config location in the temp home (isolatedClientEnv), the Studio token in the temp folder, no display (so login
	// takes the device code, as on a remote shell), no model key (mock only).
	const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: join(home, ".config"), BRINGUP_CONFIG_SANDBOX: home, BRINGUP_STUDIO_TOKEN_FILE: join(out, "studio.json"), DISPLAY: "", WAYLAND_DISPLAY: "", BROWSER: "true", MOZAIK_CREDENTIALS_FILE: "/dev/null", MOZAIK_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" }
	return { out, home, env }
}

// The MCP server as a client starts it: initialize, then tools/list; the number of tools, or null when it never answered.
function toolsList(env: NodeJS.ProcessEnv): Promise<number | null> {
	const p = spawn(process.execPath, [BIN], { env, stdio: ["pipe", "pipe", "ignore"] })
	return new Promise((ok) => {
		let buf = ""
		const done = (n: number | null) => (clearTimeout(timer), p.kill(), ok(n))
		const timer = setTimeout(() => done(null), 60_000)
		p.stdout.on("data", (d) => {
			buf += d
			const line = buf.split("\n").find((x) => x.includes('"id":2'))
			if (line) done(JSON.parse(line).result?.tools?.length ?? 0)
		})
		p.on("error", () => done(null))
		for (const msg of [{ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gate", version: "0" } } }, { method: "notifications/initialized" }, { id: 2, method: "tools/list", params: {} }]) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n")
	})
}

test("add writes a working entry into each MCP client, and the server answers tools/list", async () => {
	const { home, env } = sandbox()
	for (const client of ["claude-desktop", "cursor", "vscode", "windsurf"]) {
		const r = spawnSync(process.execPath, [BIN, "add", client], { env, encoding: "utf8", timeout: 120_000 })
		const said = `${r.stdout ?? ""}`
		assert.equal(r.status, 0, `add ${client}: ${said}${r.stderr ?? ""}`)
		const path = / added in (.+?);/.exec(said)?.[1]
		assert.ok(path && path.startsWith(home), `add ${client} named no config in the sandbox: ${said.trim()}`)
		const cfg = JSON.parse(readFileSync(path, "utf8"))
		const e = (cfg.mcpServers ?? cfg.servers)?.bringup
		assert.ok(e?.command, `${client}: no bringup entry in ${path}`)
		assert.match(`${e.command} ${e.args.join(" ")}`, /\bbringup-mcp\b/, `${client}: the entry doesn't start bringup-mcp`)
	}
	// The entry runs `npx -y bringup-mcp` (the published package); here this tree's own bin answers in its place.
	const tools = await toolsList(env)
	assert.ok(tools && tools > 0, `the MCP server answered tools/list with ${tools} tools`)
})

test("login links this machine to Studio by the device code and saves the token", async () => {
	const { out, env } = sandbox()
	const TOKEN = "gate-light-token-0123456789abcdefghijklm"
	let polls = 0
	const server = createServer((req, res) => {
		const json = (code: number, body: object) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body))
		req.resume()
		req.on("end", () => {
			if (req.url === "/api/connector/pair") return json(200, { deviceCode: "gate-light-device-0001", userCode: "GATE-0001", verifyUrl: "unused", intervalS: 1, expiresInS: 60 })
			if (req.url === "/api/connector/pair/poll") return ++polls < 2 ? json(202, { pending: true }) : json(200, { token: TOKEN, account: "gate" })
			json(404, {})
		})
	}).listen(0, "127.0.0.1")
	await new Promise((r) => server.on("listening", r))
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	const r = await new Promise<{ code: number | null; said: string }>((ok) => {
		const p = spawn(process.execPath, [BIN, "login", "--url", url], { env, stdio: ["ignore", "pipe", "pipe"] })
		let said = ""
		p.stdout.on("data", (d) => (said += d))
		p.stderr.on("data", (d) => (said += d))
		const timer = setTimeout(() => (p.kill(), ok({ code: null, said })), 60_000)
		p.on("exit", (code) => (clearTimeout(timer), ok({ code, said })))
	})
	server.close()
	assert.equal(r.code, 0, `login: ${r.said.trim()}`)
	assert.equal(JSON.parse(readFileSync(join(out, "studio.json"), "utf8")).account, "gate")
})
