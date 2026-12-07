// `npx bringup-mcp add <client>`: Bringup's MCP server in another client's config (Claude Desktop, Cursor, VS Code,
// Windsurf), the way that client reads it. Clients with their own `mcp add` (Claude Code, Codex CLI, Gemini CLI) are
// added by running that command, at user scope so it works in every folder (--print shows it instead). The entry is
// merged into the client's user config in place (src/setup/json-edit.ts): every other byte stays as it was, the write is
// atomic, and the first time the original is saved beside it as <file>.bringup-<date>.bak, never overwritten. A file
// that isn't plain JSON (VS Code allows comments), or that a rewrite would change (a key twice, a number a JSON reader
// changes, a servers key that isn't an object), is left alone, the snippet printed instead.
//
// Public, in the engine.
import { spawn } from "node:child_process"
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { PRODUCT } from "../brand/names.js"
import { CONFIG_EDIT_MAX, JsonEditRefused, setMember, writeFileAtomic } from "./json-edit.ts"

// The order a person is offered them in (`connect`'s question).
export const CLIENTS = ["claude-code", "cursor", "vscode", "windsurf", "claude-desktop", "codex", "gemini"] as const
export type Client = (typeof CLIENTS)[number]
// Clients that add servers with their own command; the others read a JSON file we write.
export const CLI_CLIENTS = ["claude-code", "codex", "gemini"] as const
export type CliClient = (typeof CLI_CLIENTS)[number]
export type JsonClient = Exclude<Client, CliClient>
export const isCliClient = (c: Client): c is CliClient => (CLI_CLIENTS as readonly string[]).includes(c)
export const CLIENT_NAMES: Record<Client, string> = { "claude-code": "Claude Code", cursor: "Cursor", vscode: "VS Code", windsurf: "Windsurf", "claude-desktop": "Claude Desktop", codex: "Codex CLI", gemini: "Gemini CLI" }

export const SERVER_NAME = "bringup"

// The command a client starts. Windows: through cmd for every client, since one that starts programs without a shell
// can't start npx (npx.cmd there) directly; the OS smoke test starts each entry that way (VS Code's plain npx didn't).
export function entry(client: Client, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
	const win = platform === "win32"
	const run = win ? { command: "cmd", args: ["/c", "npx", "-y", "bringup-mcp"] } : { command: "npx", args: ["-y", "bringup-mcp"] }
	return client === "vscode" ? { type: "stdio", ...run } : run
}

// Each client's user config file and the key its servers sit under. env: HOME, USERPROFILE and APPDATA as the OS gives
// them (tests point them at a temp folder).
export function configPath(client: JsonClient, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { path: string; key: "mcpServers" | "servers" } {
	const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || homedir()
	const appData = env.APPDATA || join(home, "AppData", "Roaming")
	const support = join(home, "Library", "Application Support")
	const config = env.XDG_CONFIG_HOME || join(home, ".config")
	switch (client) {
		case "claude-desktop":
			// Linux: Anthropic ships no Claude Desktop; community builds read ~/.config/Claude.
			return { path: join(platform === "darwin" ? support : platform === "win32" ? appData : config, "Claude", "claude_desktop_config.json"), key: "mcpServers" }
		case "vscode":
			return { path: join(platform === "darwin" ? support : platform === "win32" ? appData : config, "Code", "User", "mcp.json"), key: "servers" }
		case "cursor":
			return { path: join(home, ".cursor", "mcp.json"), key: "mcpServers" }
		case "windsurf":
			return { path: join(home, ".codeium", "windsurf", "mcp_config.json"), key: "mcpServers" }
	}
}

// The snippet as the client's file would hold it (for the docs and for a file that can't be merged).
export function snippet(client: JsonClient, platform: NodeJS.Platform = process.platform): string {
	return JSON.stringify({ [configPath(client, platform).key]: { [SERVER_NAME]: entry(client, platform) } }, null, 2)
}

// Tests and scripts: an env whose every per-user config location (HOME, USERPROFILE, APPDATA, XDG_CONFIG_HOME) lies in
// dir, with BRINGUP_CONFIG_SANDBOX=dir so add refuses any path outside it (27 Nov 2026: a check that set only HOME wrote
// into the user's real Claude Desktop and VS Code configs through XDG_CONFIG_HOME).
export function isolatedClientEnv(dir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return { ...base, HOME: dir, USERPROFILE: dir, APPDATA: join(dir, "AppData", "Roaming"), XDG_CONFIG_HOME: join(dir, ".config"), CODEX_HOME: join(dir, ".codex"), CLAUDE_CONFIG_DIR: dir, BRINGUP_CONFIG_SANDBOX: dir }
}

// With BRINGUP_CONFIG_SANDBOX set, a config path outside it is refused before anything is read or written.
// The path as given and the file a write would really land in (through symlinks, a dangling one too) must both lie
// inside it: a link in the sandbox pointing at a real config outside is refused.
export function sandboxProblem(path: string, env: NodeJS.ProcessEnv): string | null {
	const box = env.BRINGUP_CONFIG_SANDBOX
	if (!box) return null
	const inside = (root: string, p: string) => {
		const rel = relative(root, p)
		return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
	}
	const realBox = realTarget(box)
	if (inside(resolve(box), resolve(path)) && inside(realBox, realTarget(path))) return null
	return `${path} lies outside BRINGUP_CONFIG_SANDBOX (${box}), itself or through a link: refused, nothing written`
}

// Where a write to path lands: symlinks followed (a dangling one by its link text), and for a file not there yet the
// nearest existing folder's real path with the rest of the name.
export function realTarget(path: string): string {
	let cur = resolve(path)
	const rest: string[] = []
	for (let hops = 0; hops < 64; hops++) {
		let st: ReturnType<typeof lstatSync> | null = null
		try {
			st = lstatSync(cur)
		} catch {}
		if (st?.isSymbolicLink()) {
			cur = resolve(dirname(cur), readlinkSync(cur))
			continue
		}
		if (st) return join(realpathSync(cur), ...rest)
		const parent = dirname(cur)
		if (parent === cur) break
		rest.unshift(basename(cur))
		cur = parent
	}
	return join(cur, ...rest)
}

export interface AddResult {
	written: boolean
	// Oposum was there already (nothing to write): counts as done, like written.
	already?: boolean
	path?: string
	message: string
}

// beforeRename: tests make the write fail just before the file is replaced.
export function addClient(client: Client, opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; printOnly?: boolean; beforeRename?: (tmp: string) => void } = {}): AddResult {
	const platform = opts.platform ?? process.platform
	if (isCliClient(client)) return { written: false, message: `${CLIENT_NAMES[client]} adds servers itself:\n\n  ${cliAddLine(client, platform)}\n` }
	const env = opts.env ?? process.env
	const { path, key } = configPath(client, platform, env)
	const outside = sandboxProblem(path, env)
	if (outside) throw new Error(outside)
	const show = `${path}:\n\n${snippet(client, platform)}\n`
	if (opts.printOnly) return { written: false, path, message: `Add this to ${show}` }
	const byHand = (why: string) => ({ written: false, path, message: `${path} ${why}, so it was left as it is. Add this to it by hand:\n\n${snippet(client, platform)}\n` })
	const want = entry(client, platform)
	let link: ReturnType<typeof lstatSync> | null = null
	try {
		link = lstatSync(path)
	} catch {}
	// A link to nothing: writing would replace the link with a file (or create a file where the link points); neither is
	// ours to decide.
	if (link?.isSymbolicLink() && !existsSync(path)) return byHand("is a link to a file that isn't there")
	// Hard links: replacing the file (the atomic rename) would leave the other names with the old text, and writing in
	// place would give up the all-or-nothing write that every name shares; refused, as rare as it is.
	if (link && statSync(path).nlink > 1) return byHand("has other hard links (one file under several names)")
	const had = existsSync(path)
	if (had && statSync(path).size > CONFIG_EDIT_MAX) return byHand(`is over ${CONFIG_EDIT_MAX / 1048576} MB, more than ${SERVER_NAME} edits in place`)
	const text = had ? readFileSync(path, "utf8") : ""
	let next: string
	let replaced = false
	if (!text.trim()) next = JSON.stringify({ [key]: { [SERVER_NAME]: want } }, null, 2) + "\n"
	else {
		let config: Record<string, unknown>
		try {
			config = JSON.parse(text) as Record<string, unknown>
		} catch {
			return byHand("isn't plain JSON (comments?)")
		}
		if (!config || typeof config !== "object" || Array.isArray(config)) return byHand("isn't a JSON object")
		const servers = config[key]
		if (servers !== undefined && (!servers || typeof servers !== "object" || Array.isArray(servers))) return byHand(`has a "${key}" that isn't an object`)
		if (JSON.stringify((servers as Record<string, unknown> | undefined)?.[SERVER_NAME]) === JSON.stringify(want)) return { written: false, already: true, path, message: `${client}: ${PRODUCT} is already in ${path}` }
		replaced = Boolean(servers && SERVER_NAME in servers)
		try {
			next = setMember(text, [key, SERVER_NAME], want)
		} catch (e) {
			if (e instanceof JsonEditRefused) return byHand(`can't be changed without changing other values in it (${e.message})`)
			throw e
		}
	}
	// Read-only means "leave it": a file the person made read-only (no write bit, or not writable by this user), or a
	// folder this user can't write a new file into. The rename would otherwise replace it regardless of its mode.
	if (!writable(path, had)) return byHand(had ? "is read-only" : "would go in a folder this user can't write to")
	const backup = had ? firstBackup(path) : null
	mkdirSync(dirname(path), { recursive: true })
	try {
		writeFileAtomic(path, next, { beforeRename: opts.beforeRename })
	} catch (e) {
		// Windows: an app holding its config open can refuse the replace (EPERM, EBUSY); the old file is whole.
		const code = (e as NodeJS.ErrnoException).code
		if (code === "EPERM" || code === "EBUSY" || code === "EACCES") return byHand(`couldn't be replaced (${code}: is the app holding it open?)`)
		throw e
	}
	return { written: true, path, message: `${client}: ${PRODUCT} ${replaced ? "updated" : "added"} in ${path}${backup ? ` (the original is kept as ${backup})` : ""}; restart ${client === "vscode" ? "VS Code's MCP servers (MCP: List Servers)" : "the app"} to load it` }
}

// Whether a config may be written: the file itself (its write bits, and this user's access), or for a new file the
// nearest folder that exists (mkdir makes the rest inside it).
function writable(path: string, had: boolean): boolean {
	try {
		if (had) {
			if ((statSync(path).mode & 0o222) === 0) return false
			accessSync(path, constants.W_OK)
			return true
		}
		let dir = dirname(resolve(path))
		while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
		accessSync(dir, constants.W_OK)
		return true
	} catch {
		return false
	}
}

// The original file, saved once beside it as <file>.bringup-<date>.bak: when such a backup exists already (an earlier
// write), it is kept and nothing is copied, so the oldest original survives; the person's own .bak is never touched.
// Returns the new backup's path, or null when one was there.
export function firstBackup(path: string, now = new Date()): string | null {
	const prefix = `${basename(path)}.bringup-`
	try {
		if (readdirSync(dirname(path)).some((f) => f.startsWith(prefix) && f.endsWith(".bak"))) return null
	} catch {}
	const bak = `${path}.bringup-${now.toISOString().slice(0, 10)}.bak`
	copyFileSync(path, bak, constants.COPYFILE_EXCL)
	return bak
}

// A client CLI's run: its exit code and what it printed. Injectable, so tests never start a real client.
export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (cmd: string, args: string[]) => Promise<RunResult>

// The real runner: the program found on PATH (its absolute path, so a same-named file in the current folder never runs
// instead), stopped after timeoutMs. With BRINGUP_CONFIG_SANDBOX set it refuses, the way addClient refuses a path
// outside the sandbox: a real `claude mcp add` would write the person's own ~/.claude.json whatever HOME says.
export function realRunner(env: NodeJS.ProcessEnv = process.env, o: { platform?: NodeJS.Platform; timeoutMs?: number } = {}): Runner {
	const platform = o.platform ?? process.platform
	return (cmd, args) => {
		if (env.BRINGUP_CONFIG_SANDBOX) return Promise.reject(new Error(`BRINGUP_CONFIG_SANDBOX is set: refused to start the real ${cmd} (${cmd} ${args.join(" ")})`))
		const exe = whichPath(cmd, env, platform)
		if (!exe) return Promise.resolve({ code: 127, stdout: "", stderr: `${cmd} isn't on PATH` })
		return new Promise((done) => {
			let stdout = "", stderr = ""
			// Windows: the CLIs are .cmd shims, which only start through cmd.exe; one command line of the quoted absolute
			// path and our own constant arguments (no spaces, no shell characters).
			const p = platform === "win32"
				? spawn(`"${exe}" ${args.join(" ")}`, { env, shell: true, stdio: ["ignore", "pipe", "pipe"] })
				: spawn(exe, args, { env, stdio: ["ignore", "pipe", "pipe"] })
			// The timeout stops the whole tree: on Windows the shell's child (the agent CLI) too, which killing cmd.exe alone
			// would leave running.
			const ms = o.timeoutMs ?? 60_000
			let timedOut = false
			const timer = setTimeout(() => {
				timedOut = true
				if (platform === "win32" && p.pid) spawn("taskkill", ["/T", "/F", "/PID", String(p.pid)], { stdio: "ignore" }).on("error", () => p.kill())
				else p.kill("SIGKILL")
			}, ms)
			p.stdout.on("data", (c) => (stdout += c))
			p.stderr.on("data", (c) => (stderr += c))
			p.on("error", (e) => (clearTimeout(timer), done({ code: 127, stdout, stderr: stderr + e.message })))
			p.on("close", (code) => (clearTimeout(timer), done({ code: timedOut ? 124 : (code ?? 1), stdout, stderr: timedOut ? `${stderr}${cmd} didn't finish within ${Math.round(ms / 1000)} s, stopped` : stderr })))
		})
	}
}

// What a CLI client starts: npx, or on Windows `cmd /c npx` (as entry() does for the JSON clients: a client that
// starts programs without a shell can't start npx.cmd).
const serverArgv = (platform: NodeJS.Platform) => (platform === "win32" ? ["cmd", "/c", "npx", "-y", "bringup-mcp"] : ["npx", "-y", "bringup-mcp"])

// Each CLI client's own command, at user scope (every folder, not just the one it was run in). Checked against each
// CLI's docs (2 Dec 2026): Claude Code `claude mcp add [options] <name> -- <command> [args...]`, --scope user;
// Codex `codex mcp add <name> -- <command>` (writes ~/.codex/config.toml, its only scope); Gemini
// `gemini mcp add [options] <name> <commandOrUrl> [args...]`, --scope user, args after -- (its -y is --yolo).
export function cliAddCommand(client: CliClient, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } {
	const [run, ...rest] = serverArgv(platform)
	switch (client) {
		case "claude-code":
			return { cmd: "claude", args: ["mcp", "add", "--scope", "user", SERVER_NAME, "--", run, ...rest] }
		case "codex":
			return { cmd: "codex", args: ["mcp", "add", SERVER_NAME, "--", run, ...rest] }
		case "gemini":
			return { cmd: "gemini", args: ["mcp", "add", "--scope", "user", SERVER_NAME, run, "--", ...rest] }
	}
}
export const cliAddLine = (client: CliClient, platform: NodeJS.Platform = process.platform): string => { const c = cliAddCommand(client, platform); return [c.cmd, ...c.args].join(" ") }

// A program's absolute path on PATH, or null (no spawn: the PATH folders are looked in).
export function whichPath(cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
	const exts = platform === "win32" ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""]
	for (const dir of (env.PATH || env.Path || "").split(platform === "win32" ? ";" : delimiter)) {
		if (!dir) continue
		for (const ext of exts) {
			try {
				if (statSync(join(dir, cmd + ext)).isFile()) return join(dir, cmd + ext)
			} catch {}
		}
	}
	return null
}
export const onPath = (cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean => whichPath(cmd, env, platform) !== null

const homeOf = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => (platform === "win32" ? env.USERPROFILE : env.HOME) || homedir()

// The MCP clients installed here: a CLI on PATH, or the app's config folder.
export function detectClients(o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; onPath?: (cmd: string) => boolean } = {}): Client[] {
	const env = o.env ?? process.env, platform = o.platform ?? process.platform
	const has = o.onPath ?? ((c: string) => onPath(c, env, platform))
	const home = homeOf(env, platform)
	const dirOf = (c: JsonClient) => dirname(configPath(c, platform, env).path)
	const found: Record<Client, boolean> = {
		"claude-code": has("claude"),
		codex: has("codex"),
		gemini: has("gemini"),
		cursor: existsSync(join(home, ".cursor")) || has("cursor"),
		vscode: existsSync(dirOf("vscode")) || has("code"),
		windsurf: existsSync(dirOf("windsurf")),
		"claude-desktop": existsSync(dirOf("claude-desktop")),
	}
	return CLIENTS.filter((c) => found[c])
}

// Whether a client already has the bringup entry, read from its files only (never by starting the client: `claude mcp
// get` health-checks, which starts Oposum's own server). Claude Code: the user-scope entry, the top-level mcpServers of
// ~/.claude.json (or $CLAUDE_CONFIG_DIR/.claude.json); a local- or project-scope entry is tied to one folder, so it
// doesn't count. Codex: ~/.codex/config.toml. Gemini: ~/.gemini/settings.json. The JSON clients: their config. A file
// that isn't plain JSON (VS Code allows comments) is read as text: "bringup" as a key counts.
export function hasBringup(client: Client, o: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): boolean {
	const env = o.env ?? process.env, platform = o.platform ?? process.platform
	const home = homeOf(env, platform)
	const read = (p: string) => { try { return readFileSync(p, "utf8") } catch { return null } }
	// textFallback: a file with comments (VS Code allows them) is read again without its comments; without it, a file
	// that doesn't parse is "unknown", so the agent is offered (adding is idempotent).
	const jsonHas = (p: string, key: string, textFallback = true) => {
		const text = read(p)
		if (text === null) return false
		const has = (t: string) => {
			const servers = (JSON.parse(t) as Record<string, Record<string, unknown>>)[key]
			return Boolean(servers && typeof servers === "object" && SERVER_NAME in servers)
		}
		try {
			return has(text)
		} catch {
			if (!textFallback) return false
			try {
				return has(withoutComments(text).replace(/,(\s*[}\]])/g, "$1"))
			} catch {
				return false
			}
		}
	}
	// Claude Code: never the text fallback (a read mid-write could match a local-scope entry under projects[…]).
	if (client === "claude-code") return jsonHas(join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"), "mcpServers", false)
	if (client === "codex") return /^\s*\[mcp_servers\.(?:bringup|"bringup")\]/m.test(read(join(env.CODEX_HOME || join(home, ".codex"), "config.toml")) ?? "")
	if (client === "gemini") return jsonHas(join(home, ".gemini", "settings.json"), "mcpServers")
	const { path, key } = configPath(client, platform, env)
	return jsonHas(path, key)
}

// JSON with // and /* */ comments removed (outside strings: "https://…" stays), for a config file that allows them.
export function withoutComments(text: string): string {
	let out = ""
	for (let i = 0; i < text.length; i++) {
		const c = text[i]
		if (c === '"') {
			let j = i + 1
			while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1
			out += text.slice(i, j + 1)
			i = j
		} else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++
			out += "\n"
		} else if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2)
			i = end < 0 ? text.length : end + 1
		} else out += c
	}
	return out
}

// Adds a CLI client through its own command. "Already exists" (Claude Code's answer for a name it has) is success.
export async function addCliClient(client: CliClient, run: Runner, platform: NodeJS.Platform = process.platform): Promise<AddResult> {
	const { cmd, args } = cliAddCommand(client, platform)
	const r = await run(cmd, args)
	if (r.code === 0) return { written: true, message: `${client}: ${PRODUCT} added (${cliAddLine(client, platform)})` }
	if (/already exists|already configured/i.test(r.stdout + r.stderr)) return { written: false, already: true, message: `${client}: ${PRODUCT} is already there` }
	// The client's own CLI isn't installed (BRI-165 walk: "exited 127: codex isn't on PATH" read as a crash).
	if (r.code === 127) throw new Error(`${CLIENT_NAMES[client]} isn't installed here (no \`${cmd}\` on PATH). Install it first, or add ${PRODUCT} to it later with: ${cliAddLine(client, platform)}`)
	throw new Error(`${cliAddLine(client, platform)} exited ${r.code}: ${(r.stderr || r.stdout).trim().split("\n").slice(-1)[0] ?? ""}`)
}

// argv after "add": a client and --print. CLI clients run their own command (--print shows it).
export async function addCli(argv: string[], say: { out: (m: string) => void; err: (m: string) => void } = { out: (m) => console.log(m), err: (m) => console.error(m) }, run: Runner = realRunner()): Promise<number> {
	const client = argv.find((a) => !a.startsWith("-"))
	if (!client || !(CLIENTS as readonly string[]).includes(client)) {
		say.err(`usage: npx bringup-mcp add <${CLIENTS.join("|")}> [--print]\n  puts ${PRODUCT}'s MCP server in that client (a config file is changed in place, its original kept once as <file>.bringup-<date>.bak; Claude Code, Codex and Gemini through their own mcp add); --print only shows it`)
		return client ? 2 : 0
	}
	try {
		const c = client as Client
		const r = isCliClient(c) && !argv.includes("--print") ? await addCliClient(c, run) : addClient(c, { printOnly: argv.includes("--print") })
		say.out(r.message)
		return 0
	} catch (e) {
		say.err(`bringup: ${(e as Error).message}`)
		return 1
	}
}
