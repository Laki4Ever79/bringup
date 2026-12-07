// `npx bringup-mcp add <client>` (src/setup/clients.ts): each client's config file per OS, the entry merged beside the
// servers already there, the original kept once as <file>.bringup-<date>.bak, a file with comments (or values a rewrite
// would change) left alone, the file's own formatting kept, the write atomic, the same entry twice changes nothing.
import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, lstatSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { addClient, configPath, entry, isolatedClientEnv, snippet } from "../src/setup/clients.ts"
import { scanJson, setMember, writeFileAtomic } from "../src/setup/json-edit.ts"
import { tempDir } from "./helpers.ts"

test("each client's user config, per OS", () => {
	const env = { HOME: "/h", USERPROFILE: "C:\\Users\\u", APPDATA: "C:\\Users\\u\\AppData\\Roaming" }
	assert.equal(configPath("claude-desktop", "darwin", env).path, join("/h", "Library", "Application Support", "Claude", "claude_desktop_config.json"))
	assert.equal(configPath("claude-desktop", "win32", env).path, join(env.APPDATA, "Claude", "claude_desktop_config.json"))
	assert.equal(configPath("vscode", "linux", env).path, join("/h", ".config", "Code", "User", "mcp.json"))
	assert.equal(configPath("vscode", "linux", env).key, "servers")
	assert.equal(configPath("cursor", "darwin", env).path, join("/h", ".cursor", "mcp.json"))
	assert.equal(configPath("windsurf", "linux", env).path, join("/h", ".codeium", "windsurf", "mcp_config.json"))
	// Windows: through cmd, VS Code too.
	assert.deepEqual(entry("cursor", "win32"), { command: "cmd", args: ["/c", "npx", "-y", "bringup-mcp"] })
	assert.deepEqual(entry("vscode", "win32"), { type: "stdio", command: "cmd", args: ["/c", "npx", "-y", "bringup-mcp"] })
	assert.deepEqual(JSON.parse(snippet("windsurf", "linux")), { mcpServers: { bringup: { command: "npx", args: ["-y", "bringup-mcp"] } } })
})

test("add: merged beside the other servers, the old file kept, twice is once, comments left alone", () => {
	const home = tempDir()
	const env = isolatedClientEnv(home)
	// A config that doesn't exist yet is made.
	const fresh = addClient("windsurf", { platform: "linux", env })
	assert.equal(fresh.written, true)
	assert.deepEqual(JSON.parse(readFileSync(fresh.path!, "utf8")).mcpServers.bringup, { command: "npx", args: ["-y", "bringup-mcp"] })
	assert.deepEqual(readdirSync(dirname(fresh.path!)).filter((f) => f.endsWith(".bak")), [])
	// One with other servers and settings keeps them, and its old text is saved.
	const { path } = configPath("claude-desktop", "linux", env)
	mkdirSync(join(path, ".."), { recursive: true })
	const before = JSON.stringify({ globalShortcut: "Ctrl+Space", mcpServers: { other: { command: "other-mcp" } } })
	writeFileSync(path, before)
	const r = addClient("claude-desktop", { platform: "linux", env })
	assert.equal(r.written, true)
	const after = JSON.parse(readFileSync(path, "utf8"))
	assert.equal(after.globalShortcut, "Ctrl+Space")
	assert.deepEqual(Object.keys(after.mcpServers), ["other", "bringup"])
	const baks = readdirSync(dirname(path)).filter((f) => f.endsWith(".bak"))
	assert.equal(baks.length, 1)
	assert.match(baks[0], /^claude_desktop_config\.json\.bringup-\d{4}-\d{2}-\d{2}\.bak$/)
	assert.equal(readFileSync(join(dirname(path), baks[0]), "utf8"), before)
	assert.match(r.message, /the original is kept as .*\.bringup-\d{4}-\d{2}-\d{2}\.bak/)
	// The same entry again: nothing written.
	assert.equal(addClient("claude-desktop", { platform: "linux", env }).written, false)
	// VS Code's mcp.json with a comment: not plain JSON, so untouched; the snippet is printed.
	const vs = configPath("vscode", "linux", env).path
	mkdirSync(join(vs, ".."), { recursive: true })
	writeFileSync(vs, '{\n  // mine\n  "servers": {}\n}\n')
	const c = addClient("vscode", { platform: "linux", env })
	assert.equal(c.written, false)
	assert.equal(readFileSync(vs, "utf8"), '{\n  // mine\n  "servers": {}\n}\n')
	assert.match(c.message, /"servers"[\s\S]*"bringup"[\s\S]*"type": "stdio"/)
	// --print only shows; Claude Code gets its own command.
	assert.equal(addClient("cursor", { platform: "linux", env, printOnly: true }).written, false)
	assert.ok(!existsSync(configPath("cursor", "linux", env).path))
	assert.match(addClient("claude-code").message, /claude mcp add --scope user bringup -- npx -y bringup-mcp/)
})

test("the sandbox: every client's config inside the isolated env's dir on every OS; a path outside it is refused, nothing written", () => {
	const home = tempDir()
	const env = isolatedClientEnv(home)
	for (const platform of ["linux", "darwin", "win32"] as const)
		for (const client of ["claude-desktop", "cursor", "vscode", "windsurf"] as const)
			assert.ok(configPath(client, platform, env).path.startsWith(home), `${client} on ${platform}: ${configPath(client, platform, env).path}`)
	// The env that caused it: HOME in the sandbox, XDG_CONFIG_HOME still the real one.
	const leaky = { ...env, XDG_CONFIG_HOME: join(tempDir(), "real-config") }
	assert.throws(() => addClient("vscode", { platform: "linux", env: leaky }), /outside BRINGUP_CONFIG_SANDBOX/)
	assert.ok(!existsSync(join(leaky.XDG_CONFIG_HOME, "Code")))
})

// A JSON client's config in the isolated home, with this text.
function seeded(text: string) {
	const env = isolatedClientEnv(tempDir())
	const { path } = configPath("cursor", "linux", env)
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, text)
	return { env, path, add: () => addClient("cursor", { platform: "linux", env }), baks: () => readdirSync(dirname(path)).filter((f) => f.endsWith(".bak")).sort() }
}

test("S36c: the person's own .bak and the first backup are never overwritten; the oldest original survives", () => {
	const s = seeded('{"mcpServers":{"other":{"command":"o"}}}')
	writeFileSync(`${s.path}.bak`, "MY OWN BACKUP")
	const original = readFileSync(s.path, "utf8")
	assert.equal(s.add().written, true)
	assert.equal(readFileSync(`${s.path}.bak`, "utf8"), "MY OWN BACKUP", "their .bak untouched")
	const [first] = s.baks().filter((f) => f.includes(".bringup-"))
	assert.equal(readFileSync(join(dirname(s.path), first), "utf8"), original)
	// A second write (the entry changed): no second backup, the first one still the original.
	const edited = readFileSync(s.path, "utf8").replace('"bringup":{"command":"npx"', '"bringup":{"command":"old"')
	writeFileSync(s.path, edited)
	const r = s.add()
	assert.equal(r.written, true)
	assert.doesNotMatch(r.message, /original is kept/)
	assert.deepEqual(s.baks().filter((f) => f.includes(".bringup-")), [first])
	assert.equal(readFileSync(join(dirname(s.path), first), "utf8"), original)
	// A mode-600 config stays 600.
	chmodSync(s.path, 0o600)
	writeFileSync(s.path, edited)
	s.add()
	assert.equal(statSync(s.path).mode & 0o777, 0o600)
})

test("S36c: a config a rewrite would change is left alone, with the entry printed to add by hand", () => {
	for (const [text, why] of [
		['{"id": 9007199254740993, "mcpServers": {}}', /past 2\^53/],
		['{"big": 1e400, "mcpServers": {}}', /beyond what a JSON reader keeps/],
		['{"theme": "dark", "theme": "light", "mcpServers": {}}', /appears twice/],
		['{"mcpServers": {"a": {"x": 1, "x": 2}}}', /appears twice/],
		['{"mcpServers": ["not", "an", "object"]}', /"mcpServers" that isn't an object/],
		['{"mcpServers": "a string"}', /"mcpServers" that isn't an object/],
	] as const) {
		const s = seeded(text)
		const r = s.add()
		assert.equal(r.written, false, text)
		assert.equal(readFileSync(s.path, "utf8"), text, `${text}: untouched`)
		assert.match(r.message, why, text)
		assert.match(r.message, /Add this to it by hand:[\s\S]*"mcpServers"[\s\S]*"bringup"/)
		assert.deepEqual(s.baks(), [], "and no backup made")
	}
})

test("S36c: the file keeps its own style: tabs, CRLF, number spellings, key order; only the entry is added", () => {
	const tabs = '{\r\n\t"zoom": 1.50,\r\n\t"exp": 1E3,\r\n\t"mcpServers": {\r\n\t\t"other": { "command": "o", "args": [] }\r\n\t},\r\n\t"last": "\\u00e9"\r\n}\r\n'
	const s = seeded(tabs)
	assert.equal(s.add().written, true)
	const after = readFileSync(s.path, "utf8")
	assert.equal(after, '{\r\n\t"zoom": 1.50,\r\n\t"exp": 1E3,\r\n\t"mcpServers": {\r\n\t\t"other": { "command": "o", "args": [] },\r\n\t\t"bringup": {\r\n\t\t\t"command": "npx",\r\n\t\t\t"args": [\r\n\t\t\t\t"-y",\r\n\t\t\t\t"bringup-mcp"\r\n\t\t\t]\r\n\t\t}\r\n\t},\r\n\t"last": "\\u00e9"\r\n}\r\n')
	// Four spaces, no servers key yet: added last, at that indent.
	const four = seeded('{\n    "theme": "dark"\n}\n')
	four.add()
	assert.equal(readFileSync(four.path, "utf8"), '{\n    "theme": "dark",\n    "mcpServers": {\n        "bringup": {\n            "command": "npx",\n            "args": [\n                "-y",\n                "bringup-mcp"\n            ]\n        }\n    }\n}\n')
	// An empty servers object on one line stays one line.
	const one = seeded('{"mcpServers":{}}')
	one.add()
	assert.equal(readFileSync(one.path, "utf8"), '{"mcpServers":{"bringup":{"command":"npx","args":["-y","bringup-mcp"]}}}')
	// An old entry is replaced where it is.
	assert.equal(setMember('{"mcpServers": {"bringup": {"command": "old"}, "z": 1}}', ["mcpServers", "bringup"], { command: "new" }), '{"mcpServers": {"bringup": {"command":"new"}, "z": 1}}')
})

test("S36c: the write is atomic: a failure before the rename leaves the old file whole and no temp file; a symlink stays a link", () => {
	const s = seeded('{"mcpServers": {"other": {"command": "o"}}}')
	const before = readFileSync(s.path, "utf8")
	assert.throws(() => writeFileAtomic(s.path, "{ partial", { beforeRename: () => { throw new Error("disk full (simulated)") } }), /disk full/)
	assert.equal(readFileSync(s.path, "utf8"), before)
	assert.deepEqual(readdirSync(dirname(s.path)).filter((f) => f.endsWith(".tmp")), [], "no temp file left")
	// Through addClient: the config is a link to a file elsewhere in the home; it stays a link, its target gets the entry.
	const env = isolatedClientEnv(tempDir())
	const { path } = configPath("windsurf", "linux", env)
	mkdirSync(dirname(path), { recursive: true })
	const real = join(env.HOME!, "dotfiles-windsurf.json")
	writeFileSync(real, '{"mcpServers": {}}')
	symlinkSync(real, path)
	assert.equal(addClient("windsurf", { platform: "linux", env }).written, true)
	assert.ok(lstatSync(path).isSymbolicLink())
	assert.ok(JSON.parse(readFileSync(real, "utf8")).mcpServers.bringup)
})

test("S36c: the sandbox follows links; a dangling link, a hard-linked file and a replace the OS refuses are left alone, the entry printed", () => {
	// A link inside the sandbox to a file outside it: refused, the outside file untouched.
	const env = isolatedClientEnv(tempDir())
	const { path } = configPath("cursor", "linux", env)
	mkdirSync(dirname(path), { recursive: true })
	const outside = join(tempDir(), "someone-elses-mcp.json")
	writeFileSync(outside, '{"mcpServers": {}}')
	symlinkSync(outside, path)
	assert.throws(() => addClient("cursor", { platform: "linux", env }), /outside BRINGUP_CONFIG_SANDBOX/)
	assert.equal(readFileSync(outside, "utf8"), '{"mcpServers": {}}')
	// A link to a folder outside, with the config not there yet: refused too.
	const env2 = isolatedClientEnv(tempDir())
	const elsewhere = tempDir()
	symlinkSync(elsewhere, join(env2.HOME!, ".cursor"))
	assert.throws(() => addClient("cursor", { platform: "linux", env: env2 }), /outside BRINGUP_CONFIG_SANDBOX/)
	assert.deepEqual(readdirSync(elsewhere), [])
	// A dangling link stays a link; nothing is written.
	const env3 = isolatedClientEnv(tempDir())
	const p3 = configPath("windsurf", "linux", env3).path
	mkdirSync(dirname(p3), { recursive: true })
	symlinkSync(join(env3.HOME!, "gone.json"), p3)
	const d = addClient("windsurf", { platform: "linux", env: env3 })
	assert.equal(d.written, false)
	assert.match(d.message, /link to a file that isn't there[\s\S]*Add this to it by hand/)
	assert.ok(lstatSync(p3).isSymbolicLink())
	assert.equal(existsSync(join(env3.HOME!, "gone.json")), false)
	// A hard-linked config: both names keep the same, untouched text.
	const s = seeded('{"mcpServers": {}}')
	const twin = join(dirname(s.path), "twin.json")
	linkSync(s.path, twin)
	const h = s.add()
	assert.equal(h.written, false)
	assert.match(h.message, /other hard links/)
	assert.equal(readFileSync(twin, "utf8"), '{"mcpServers": {}}')
	assert.equal(readFileSync(s.path, "utf8"), '{"mcpServers": {}}')
	// The OS refuses the replace (Windows, the app holding it open): the old file whole, the entry printed, no temp file.
	const w = seeded('{"mcpServers": {}}')
	const busy = Object.assign(new Error("resource busy or locked"), { code: "EBUSY" })
	const r = addClient("cursor", { platform: "linux", env: w.env, beforeRename: () => { throw busy } })
	assert.equal(r.written, false)
	assert.match(r.message, /couldn't be replaced \(EBUSY[\s\S]*Add this to it by hand/)
	assert.equal(readFileSync(w.path, "utf8"), '{"mcpServers": {}}')
	assert.deepEqual(readdirSync(dirname(w.path)).filter((f) => f.endsWith(".tmp")), [])
	// The owner is kept (as its owner, a no-op).
	const o = seeded('{"mcpServers": {}}')
	const uid = statSync(o.path).uid
	assert.equal(o.add().written, true)
	assert.equal(statSync(o.path).uid, uid)
})

test("S36d: a read-only config (or folder) is left alone with the entry printed; a config over 4 MB too, and the editor reads 8 MB without overflowing", () => {
	const ro = seeded('{"mcpServers": {}}')
	chmodSync(ro.path, 0o400)
	const r = ro.add()
	assert.equal(r.written, false)
	assert.match(r.message, /is read-only, so it was left as it is[\s\S]*Add this to it by hand/)
	assert.equal(readFileSync(ro.path, "utf8"), '{"mcpServers": {}}')
	assert.equal(statSync(ro.path).mode & 0o777, 0o400)
	assert.deepEqual(ro.baks(), [], "no backup either")
	// A new config in a folder this user can't write to.
	const env = isolatedClientEnv(tempDir())
	const dir = dirname(configPath("cursor", "linux", env).path)
	mkdirSync(dir, { recursive: true })
	chmodSync(dir, 0o500)
	try {
		const n = addClient("cursor", { platform: "linux", env })
		if (process.getuid?.() !== 0) {
			assert.equal(n.written, false)
			assert.match(n.message, /folder this user can't write to/)
		}
	} finally {
		chmodSync(dir, 0o700)
	}
	// 8 MB: a long string value, as a generated config might hold.
	const big = JSON.stringify({ blob: "x".repeat(8 * 1024 * 1024), mcpServers: {} })
	const b = seeded(big)
	const br = b.add()
	assert.equal(br.written, false)
	assert.match(br.message, /over 4 MB/)
	assert.equal(statSync(b.path).size, big.length)
	assert.equal(scanJson(big).kind, "object", "the scanner itself reads 8 MB without overflowing the stack")
	assert.match(setMember(JSON.stringify({ blob: "x".repeat(3 * 1024 * 1024), mcpServers: {} }), ["mcpServers", "bringup"], { command: "npx" }), /"bringup":\{"command":"npx"\}/)
})

test("a CLI client that isn't installed: said plainly, with the line to run later (BRI-165 walk)", async () => {
	const { addCliClient } = await import("../src/setup/clients.ts")
	await assert.rejects(addCliClient("codex", async () => ({ code: 127, stdout: "", stderr: "codex isn't on PATH" }), "linux"), (e: Error) => {
		assert.match(e.message, /^Codex CLI isn't installed here \(no `codex` on PATH\)\. Install it first, or add Oposum to it later with: codex mcp add bringup -- npx -y bringup-mcp$/)
		assert.doesNotMatch(e.message, /exited 127/)
		return true
	})
})
