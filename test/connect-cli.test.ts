// `npx -y bringup-mcp connect` (src/connector/connect.ts): login, then the agents, then the board tools, each skipped
// when already done, then the listener. Everything outside is a fake: login, the client CLIs (the runner), the tools
// install, the terminal and the listener; client configs live in an isolated temp home (isolatedClientEnv).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectCommand, type ConnectDeps, pickClients, readChoices } from "../src/connector/connect.ts"
import { addCli, cliAddCommand, configPath, detectClients, hasBringup, isolatedClientEnv, realRunner, whichPath, type Client, type RunResult } from "../src/setup/clients.ts"
import { tempDir } from "./helpers.ts"

const URL_ = "https://studio.example"

function harness(o: { token?: boolean; tokenUrl?: string; detect?: Client[]; board?: boolean; tty?: boolean; answers?: string[]; claudeHas?: boolean; addOut?: RunResult } = {}) {
	const home = tempDir()
	const env = isolatedClientEnv(home)
	const events: string[] = []
	const asked: string[] = []
	const out: string[] = []
	const calls: string[][] = []
	const answers = [...(o.answers ?? [])]
	let board = o.board ?? false
	const d: ConnectDeps = {
		say: { out: (m) => out.push(m), err: (m) => out.push(`ERR ${m}`) },
		defaultUrl: null,
		readToken: () => (o.token ? { url: o.tokenUrl ?? URL_, token: "t", account: "newbie" } : null),
		login: async (u) => (events.push(`login ${u}`), { account: "newbie" }),
		tty: o.tty ?? false,
		ask: async (q) => (asked.push(q), answers.shift() ?? ""),
		env,
		platform: "linux",
		run: async (cmd, args) => {
			calls.push([cmd, ...args])
			events.push(`client ${cmd}`)
			return o.addOut ?? { code: 0, stdout: "added", stderr: "" }
		},
		detect: () => o.detect ?? [],
		boardInstalled: () => board,
		installBoard: async () => (events.push("tools"), (board = true)),
		listen: async () => (events.push("listen"), 0),
		choicesFile: join(home, "bringup-home", "connect-choices.json"),
	}
	// Claude Code's user-scope entry: the top-level mcpServers of ~/.claude.json (CLAUDE_CONFIG_DIR is the temp home).
	if (o.claudeHas) writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { bringup: { command: "npx" } } }))
	const setBoard = (v: boolean) => (board = v)
	const answer = (...a: string[]) => answers.push(...a)
	const reset = () => { events.length = 0; asked.length = 0; out.length = 0; calls.length = 0 }
	return { d, home, env, events, asked, out, calls, setBoard, answer, reset }
}

test("order: login, then the agents, then the board tools, then listening", async () => {
	const h = harness({ detect: ["claude-code", "cursor"], tty: true, answers: ["", "y"] })
	assert.equal(await connectCommand(["--url", URL_], h.d), 0)
	assert.deepEqual(h.events, [`login ${URL_}`, "client claude", "tools", "listen"])
	// Cursor's file was written in the temp home.
	assert.ok(JSON.parse(readFileSync(configPath("cursor", "linux", h.env).path, "utf8")).mcpServers.bringup)
	assert.match(h.asked[0], /Add Oposum to: 1\) Claude Code 2\) Cursor  \[Enter = all listed, numbers like 1,3, or n for none\]/)
	assert.match(h.asked[1], /Download the board tools now \(~1 GB, about half a minute\)\? \[Y\/n\]/)
	assert.match(h.out.join("\n"), /Open your AI agent and ask it for a design/)
})

test("Claude Code: added at user scope with its own command; \"already exists\" is success", async () => {
	assert.deepEqual(cliAddCommand("claude-code"), { cmd: "claude", args: ["mcp", "add", "--scope", "user", "bringup", "--", "npx", "-y", "bringup-mcp"] })
	assert.deepEqual(cliAddCommand("codex"), { cmd: "codex", args: ["mcp", "add", "bringup", "--", "npx", "-y", "bringup-mcp"] })
	assert.deepEqual(cliAddCommand("gemini"), { cmd: "gemini", args: ["mcp", "add", "--scope", "user", "bringup", "npx", "--", "-y", "bringup-mcp"] })
	const h = harness({ token: true, board: true, detect: ["claude-code"], addOut: { code: 1, stdout: "", stderr: "MCP server bringup already exists in user config" } })
	assert.equal(await connectCommand(["--no-listen", "--yes"], h.d), 0)
	assert.deepEqual(h.calls, [["claude", "mcp", "add", "--scope", "user", "bringup", "--", "npx", "-y", "bringup-mcp"]])
	assert.doesNotMatch(h.out.join("\n"), /ERR/)
})

test("already logged in to the same Studio: login skipped; another Studio logs in again", async () => {
	const same = harness({ token: true, detect: ["cursor"], board: false })
	await connectCommand(["--url", `${URL_}/`, "--no-tools", "--no-listen"], same.d)
	assert.ok(!same.events.some((e) => e.startsWith("login")))
	assert.match(same.out.join("\n"), /already connected to .* as newbie/)
	const other = harness({ token: true, tokenUrl: "https://other.example", board: true })
	await connectCommand(["--url", URL_, "--no-listen"], other.d)
	assert.deepEqual(other.events, [`login ${URL_}`])
})

test("--clients picks exactly those, --yes takes every one found and the tools, --no-tools skips them", async () => {
	const h = harness({ token: true, detect: ["claude-code", "cursor", "windsurf"], tty: true })
	assert.equal(await connectCommand(["--clients=windsurf", "--no-tools", "--no-listen"], h.d), 0)
	assert.deepEqual(h.asked, [])
	assert.ok(existsSync(configPath("windsurf", "linux", h.env).path))
	assert.ok(!existsSync(configPath("cursor", "linux", h.env).path))
	assert.ok(!h.events.includes("client claude") && !h.events.includes("tools"))
	assert.match(h.out.join("\n"), /npx -y bringup-mcp setup board/)
	assert.equal(await connectCommand(["--clients", "nope"], h.d), 2)

	const y = harness({ token: true, detect: ["claude-code", "cursor"], tty: true })
	assert.equal(await connectCommand(["--yes", "--no-listen"], y.d), 0)
	assert.deepEqual(y.asked, [])
	assert.deepEqual(y.events, ["client claude", "tools"])
	assert.ok(existsSync(configPath("cursor", "linux", y.env).path))
})

test("no terminal and no flag: no agent is changed (what --yes would add is said), no download; login and listening go ahead", async () => {
	const h = harness({ detect: ["claude-code", "cursor", "vscode"], tty: false })
	assert.equal(await connectCommand(["--url", URL_], h.d), 0)
	assert.deepEqual(h.asked, [])
	assert.ok(!existsSync(configPath("cursor", "linux", h.env).path) && !existsSync(configPath("vscode", "linux", h.env).path), "no config written")
	assert.deepEqual(h.calls, [], "no agent CLI run")
	assert.deepEqual(h.events, [`login ${URL_}`, "listen"])
	const said = h.out.join("\n")
	assert.match(said, /no terminal to ask on, so no AI agent was changed\. Oposum would go into: Claude Code, Cursor, VS Code; add them with --yes \(every agent found\) or --clients=claude-code,cursor,vscode/)
	assert.match(said, /npx -y bringup-mcp setup board/)
	assert.ok(!existsSync(h.d.choicesFile!), "nothing remembered: asked again next time")
	// The flags still add without a terminal.
	h.reset()
	assert.equal(await connectCommand(["--url", URL_, "--clients=cursor", "--no-listen"], h.d), 0)
	assert.ok(existsSync(configPath("cursor", "linux", h.env).path))
	assert.ok(!existsSync(configPath("vscode", "linux", h.env).path))
	h.reset()
	assert.equal(await connectCommand(["--url", URL_, "--yes", "--no-tools", "--no-listen"], h.d), 0)
	assert.ok(existsSync(configPath("vscode", "linux", h.env).path))
	assert.deepEqual(h.calls.map((c) => c[0]), ["claude"])
})

test("already set up: no prompt, no output, straight to listening (0.3.0's connect)", async () => {
	const h = harness({ token: true, board: true, detect: ["claude-code", "cursor"], claudeHas: true, tty: true })
	mkdirSync(join(configPath("cursor", "linux", h.env).path, ".."), { recursive: true })
	writeFileSync(configPath("cursor", "linux", h.env).path, JSON.stringify({ mcpServers: { bringup: { command: "npx" } } }))
	assert.equal(await connectCommand([], h.d), 0)
	assert.deepEqual(h.asked, [])
	assert.deepEqual(h.out, [])
	assert.deepEqual(h.events, ["listen"])
	// The checks read files only: no client CLI started (`claude mcp get` would start Oposum's own server).
	assert.deepEqual(h.calls, [])
})

test("partly set up: only the missing steps run, and only the clients missing it are offered", async () => {
	const h = harness({ token: true, board: true, detect: ["claude-code", "cursor"], claudeHas: true, tty: true, answers: [""] })
	await connectCommand(["--no-listen"], h.d)
	assert.equal(h.asked.length, 1)
	assert.match(h.asked[0], /Add Oposum to: 1\) Cursor  \[/)
	assert.deepEqual(h.events, [])
	assert.ok(existsSync(configPath("cursor", "linux", h.env).path))
	assert.match(h.out.join("\n"), /board tools are already installed/)
})

test("the answers: Enter all, numbers, n none; a bad answer asks again", async () => {
	const offered: Client[] = ["claude-code", "cursor", "vscode"]
	assert.deepEqual(pickClients("", offered), offered)
	assert.deepEqual(pickClients("1,3", offered), ["claude-code", "vscode"])
	assert.deepEqual(pickClients("n", offered), [])
	assert.equal(pickClients("7", offered), null)
	const h = harness({ token: true, board: true, detect: ["cursor", "windsurf"], tty: true, answers: ["9", "2"] })
	await connectCommand(["--no-listen"], h.d)
	assert.equal(h.asked.length, 2)
	assert.ok(existsSync(configPath("windsurf", "linux", h.env).path) && !existsSync(configPath("cursor", "linux", h.env).path))
})

test("the sandbox refuses a real client CLI; detection and checks read only the temp home", async () => {
	const home = tempDir()
	const env = isolatedClientEnv(home)
	await assert.rejects(realRunner(env)("claude", ["mcp", "add", "--scope", "user", "bringup", "--", "npx", "-y", "bringup-mcp"]), /BRINGUP_CONFIG_SANDBOX is set: refused/)
	// `add claude-code` with the sandbox's real runner: refused, exit 1, nothing started.
	const said: string[] = []
	const prev = process.env.BRINGUP_CONFIG_SANDBOX
	process.env.BRINGUP_CONFIG_SANDBOX = home
	try {
		assert.equal(await addCli(["claude-code"], { out: (m) => said.push(m), err: (m) => said.push(m) }, realRunner(env)), 1)
	} finally {
		if (prev === undefined) delete process.env.BRINGUP_CONFIG_SANDBOX
		else process.env.BRINGUP_CONFIG_SANDBOX = prev
	}
	assert.match(said.join("\n"), /refused/)
	// --print only shows the command.
	said.length = 0
	assert.equal(await addCli(["gemini", "--print"], { out: (m) => said.push(m), err: (m) => said.push(m) }, realRunner(env)), 0)
	assert.match(said.join("\n"), /gemini mcp add --scope user bringup npx -- -y bringup-mcp/)
	// Detection: config folders in the temp home, PATH through the given lookup.
	assert.deepEqual(detectClients({ env, platform: "linux", onPath: () => false }), [])
	mkdirSync(join(home, ".cursor"), { recursive: true })
	mkdirSync(join(home, ".codeium", "windsurf"), { recursive: true })
	assert.deepEqual(detectClients({ env, platform: "linux", onPath: (c) => c === "codex" }), ["cursor", "windsurf", "codex"])
	// Codex and Gemini: their own files in the temp home.
	assert.equal(await hasBringup("codex", { env, platform: "linux" }), false)
	mkdirSync(join(home, ".codex"), { recursive: true })
	writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.bringup]\ncommand = "npx"\n')
	assert.equal(await hasBringup("codex", { env, platform: "linux" }), true)
	mkdirSync(join(home, ".gemini"), { recursive: true })
	writeFileSync(join(home, ".gemini", "settings.json"), JSON.stringify({ mcpServers: { bringup: {} } }))
	assert.equal(await hasBringup("gemini", { env, platform: "linux" }), true)
})

test("listen runs no setup; with an agent's server already listening, connect/listen say so and exit 0", async () => {
	const { connectorCli } = await import("../src/connector/cli.ts")
	const dir = tempDir()
	const keep = { tok: process.env.BRINGUP_STUDIO_TOKEN_FILE, home: process.env.BRINGUP_HOME }
	process.env.BRINGUP_STUDIO_TOKEN_FILE = join(dir, "studio.json")
	process.env.BRINGUP_HOME = join(dir, "home")
	try {
		const said: string[] = []
		const asked: string[] = []
		const say = { out: (m: string) => said.push(m), err: (m: string) => said.push(m), ask: async (q: string) => (asked.push(q), ""), tty: true }
		// Not logged in: listen only says so, it never logs in, asks or adds anything.
		assert.equal(await connectorCli(["listen"], say), 1)
		assert.deepEqual(asked, [])
		assert.match(said.join("\n"), /not connected/)
		// Logged in, and a live process (this test's parent) holds the listener lock: already connected through it.
		writeFileSync(process.env.BRINGUP_STUDIO_TOKEN_FILE, JSON.stringify({ url: URL_, token: "t", account: "newbie" }))
		mkdirSync(process.env.BRINGUP_HOME, { recursive: true })
		writeFileSync(join(process.env.BRINGUP_HOME, "studio-listener.lock"), String(process.ppid))
		said.length = 0
		assert.equal(await connectorCli(["listen"], say), 0)
		assert.match(said.join("\n"), new RegExp(`already connected to .* through a running agent's Oposum server \\(process ${process.ppid}\\)`))
	} finally {
		for (const [k, v] of [["BRINGUP_STUDIO_TOKEN_FILE", keep.tok], ["BRINGUP_HOME", keep.home]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v
	}
})

test("Claude Code: only its user-scope entry counts; a local-scope one (the old docs' command) gets a user-scope add", async () => {
	const h = harness({ token: true, board: true, detect: ["claude-code"] })
	writeFileSync(join(h.home, ".claude.json"), JSON.stringify({ projects: { "/work/rover": { mcpServers: { bringup: { command: "npx" } } } } }))
	assert.equal(hasBringup("claude-code", { env: h.env, platform: "linux" }), false)
	assert.equal(await connectCommand(["--no-listen", "--yes"], h.d), 0)
	assert.deepEqual(h.events, ["client claude"])
	writeFileSync(join(h.home, ".claude.json"), JSON.stringify({ mcpServers: { bringup: {} } }))
	assert.equal(hasBringup("claude-code", { env: h.env, platform: "linux" }), true)
})

test("a config with comments: bringup in it counts as there; without it, it isn't reported as done", async () => {
	const h = harness({ token: true, board: true, detect: ["vscode"] })
	const vs = configPath("vscode", "linux", h.env).path
	mkdirSync(join(vs, ".."), { recursive: true })
	writeFileSync(vs, '{\n  // mine\n  "servers": {}\n}\n')
	assert.equal(await connectCommand(["--no-listen", "--yes"], h.d), 1, "the entry to add by hand was printed: not done")
	const said = h.out.join("\n")
	assert.match(said, /isn't plain JSON/)
	assert.doesNotMatch(said, /done: Oposum in VS Code/)
	writeFileSync(vs, '{\n  // mine\n  "servers": { "bringup": { "type": "stdio", "command": "npx" } }\n}\n')
	const again = harness({ token: true, board: true, detect: ["vscode"], tty: true })
	mkdirSync(join(configPath("vscode", "linux", again.env).path, ".."), { recursive: true })
	writeFileSync(configPath("vscode", "linux", again.env).path, readFileSync(vs, "utf8"))
	assert.equal(await connectCommand([], again.d), 0)
	assert.deepEqual(again.asked, [], "already there: no prompt")
	assert.deepEqual(again.out, [])
	assert.deepEqual(again.events, ["listen"])
})

test("a failed login still adds the agents and the tools, then exits 1 without listening", async () => {
	const h = harness({ detect: ["cursor"], tty: false })
	h.d.login = async () => { throw new Error("Studio unreachable") }
	assert.equal(await connectCommand(["--url", URL_, "--yes"], h.d), 1)
	assert.deepEqual(h.events, ["tools"])
	assert.ok(existsSync(configPath("cursor", "linux", h.env).path))
	assert.match(h.out.join("\n"), /login failed: Studio unreachable[\s\S]*Not listening for .*: the login failed/)
	assert.ok(!h.events.includes("listen"))
})

test("--url with no address is an error, never a silent fallback", async () => {
	for (const argv of [["--url"], ["--url", "--yes"], ["--url="]]) {
		const h = harness({ token: true, board: true })
		assert.equal(await connectCommand(argv, h.d), 2, argv.join(" "))
		assert.match(h.out.join("\n"), /--url needs Studio's address/)
		assert.deepEqual(h.events, [])
	}
})

// No import of the page (src/dashboard/) here, not even a dynamic one: this file ships in the public repo (BRI-169).
// That Studio's tabs say the same commands as the CLI is checked in test/connect-page-commands.test.ts (private).
test("Windows: the CLI agents start npx through cmd", () => {
	assert.deepEqual(cliAddCommand("claude-code", "win32").args.slice(-5), ["cmd", "/c", "npx", "-y", "bringup-mcp"])
	assert.deepEqual(cliAddCommand("gemini", "win32").args.slice(-6), ["cmd", "--", "/c", "npx", "-y", "bringup-mcp"])
})

test("the real runner: the program's absolute path from PATH, stopped after its timeout; missing is exit 127", { skip: process.platform === "win32" }, async () => {
	const env = { PATH: process.env.PATH ?? "" }
	assert.equal(whichPath("sh", env, "linux")?.endsWith("/sh"), true)
	const slow = await realRunner(env, { timeoutMs: 300 })("sleep", ["5"])
	assert.notEqual(slow.code, 0)
	assert.match(slow.stderr, /didn't finish within/)
	assert.equal((await realRunner(env)("no-such-agent-cli", ["mcp"])).code, 127)
})

test("a no to the board tools is remembered: not asked again, one quiet line at most; installing them clears it", async () => {
	const h = harness({ token: true, detect: ["cursor"], tty: true, answers: ["n"] })
	mkdirSync(join(configPath("cursor", "linux", h.env).path, ".."), { recursive: true })
	writeFileSync(configPath("cursor", "linux", h.env).path, JSON.stringify({ mcpServers: { bringup: {} } }))
	assert.equal(await connectCommand(["--no-listen"], h.d), 0)
	assert.equal(h.asked.length, 1)
	assert.deepEqual(readChoices(h.d.choicesFile), { declinedTools: true, declinedClients: [], handAdd: [] })
	// Next start: nothing else missing, so the quiet path: no prompt, no output, listening.
	h.reset()
	assert.equal(await connectCommand([], h.d), 0)
	assert.deepEqual([h.asked, h.out, h.events], [[], [], ["listen"]])
	// With something else to do, one line about the tools, still no question.
	h.reset()
	writeFileSync(configPath("cursor", "linux", h.env).path, "{}")
	assert.equal(await connectCommand(["--no-listen"], h.d), 0)
	assert.equal(h.asked.filter((q) => /board tools/.test(q)).length, 0)
	assert.equal(h.out.filter((l) => l === "bringup: board tools skipped earlier; `npx -y bringup-mcp setup board` adds them").length, 1)
	// setup board (the tools now installed) clears the no; so does --yes.
	h.reset()
	h.setBoard(true)
	await connectCommand(["--no-listen"], h.d)
	assert.ok(!readChoices(h.d.choicesFile).declinedTools)
	assert.ok(!existsSync(h.d.choicesFile!), "nothing left to remember: the file is gone")
	const y = harness({ token: true, tty: true, answers: ["n"] })
	await connectCommand(["--no-listen"], y.d)
	assert.equal(readChoices(y.d.choicesFile).declinedTools, true)
	y.reset()
	await connectCommand(["--yes", "--no-listen"], y.d)
	assert.deepEqual(y.events, ["tools"])
})

test("agents left out at the prompt are remembered; --clients= names them back, --yes clears every no", async () => {
	const h = harness({ token: true, board: true, detect: ["cursor", "windsurf", "vscode"], tty: true, answers: ["2"] })
	await connectCommand(["--no-listen"], h.d)
	assert.ok(existsSync(configPath("windsurf", "linux", h.env).path))
	assert.deepEqual(readChoices(h.d.choicesFile).declinedClients, ["cursor", "vscode"])
	// Next start: nothing offered, so the quiet path.
	h.reset()
	await connectCommand([], h.d)
	assert.deepEqual([h.asked, h.out, h.events], [[], [], ["listen"]])
	// --clients=cursor adds it and drops it from the record; vscode stays declined.
	h.reset()
	await connectCommand(["--clients=cursor", "--no-listen"], h.d)
	assert.ok(existsSync(configPath("cursor", "linux", h.env).path))
	assert.deepEqual(readChoices(h.d.choicesFile).declinedClients, ["vscode"])
	h.reset()
	await connectCommand(["--yes", "--no-listen"], h.d)
	assert.ok(existsSync(configPath("vscode", "linux", h.env).path))
	assert.ok(!existsSync(h.d.choicesFile!))
})

test("a config with comments and no entry: the hand-add printed once, then remembered", async () => {
	const h = harness({ token: true, board: true, detect: ["vscode"], tty: true, answers: [""] })
	const vs = configPath("vscode", "linux", h.env).path
	mkdirSync(join(vs, ".."), { recursive: true })
	writeFileSync(vs, '{\n  // mine\n  "servers": {}\n}\n')
	await connectCommand(["--no-listen"], h.d)
	assert.equal(h.out.filter((l) => /isn't plain JSON/.test(l)).length, 1)
	assert.deepEqual(readChoices(h.d.choicesFile).handAdd, ["vscode"])
	h.reset()
	assert.equal(await connectCommand([], h.d), 0)
	assert.deepEqual([h.out, h.events], [[], ["listen"]])
	// Added by hand later: the record is dropped.
	writeFileSync(vs, '{\n  // mine\n  "servers": { "bringup": {} }\n}\n')
	await connectCommand(["--no-listen"], h.d)
	assert.ok(!existsSync(h.d.choicesFile!))
})

test("with no terminal nothing is recorded: no answer is no no", async () => {
	const h = harness({ token: true, detect: ["cursor"], tty: false })
	await connectCommand(["--no-listen"], h.d)
	assert.ok(!existsSync(h.d.choicesFile!))
	h.reset()
	await connectCommand(["--no-listen"], h.d)
	assert.match(h.out.join("\n"), /board tools not downloaded \(no terminal to ask on\)/)
})

test("a config with comments: a commented-out entry doesn't count; ~/.claude.json that doesn't parse is unknown (offered)", () => {
	const home = tempDir()
	const env = isolatedClientEnv(home)
	const vs = configPath("vscode", "linux", env).path
	mkdirSync(join(vs, ".."), { recursive: true })
	writeFileSync(vs, '{\n  "servers": {\n    // "bringup": { "command": "npx" },\n    /* "bringup": {} */\n    "other": { "url": "https://x.example/mcp" }\n  }\n}\n')
	assert.equal(hasBringup("vscode", { env, platform: "linux" }), false)
	writeFileSync(vs, '{\n  // mine\n  "servers": { "bringup": { "url": "https://x.example//a" }, },\n}\n')
	assert.equal(hasBringup("vscode", { env, platform: "linux" }), true)
	// Mid-write, with a local-scope entry in its text: never matched as text, so Claude Code is offered.
	writeFileSync(join(home, ".claude.json"), '{"projects": {"/w": {"mcpServers": {"bringup": {}}}}, "mcpServers": {')
	assert.equal(hasBringup("claude-code", { env, platform: "linux" }), false)
})

test("an empty --clients= means no agents, said as such (not \"no AI agent found\")", async () => {
	// Not logged in yet, so the steps run (with nothing missing, --clients= alone is the quiet path: no output at all).
	const h = harness({ board: true, detect: ["cursor"], tty: true })
	assert.equal(await connectCommand(["--url", URL_, "--clients=", "--no-tools", "--no-listen"], h.d), 0)
	const said = h.out.join("\n")
	assert.match(said, /no AI agents \(--clients= names none\): Oposum isn't added to any/)
	assert.doesNotMatch(said, /no AI agent found/)
	assert.deepEqual(h.asked, [])
	assert.ok(!existsSync(configPath("cursor", "linux", h.env).path))
})
