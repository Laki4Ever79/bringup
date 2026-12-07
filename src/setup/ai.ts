// `npx -y bringup-mcp ai [choice]` (BRI-140): choose this machine's AI, the welcome page's "Choose your AI" step.
// A key is typed (hidden) into this terminal, checked with one free request (the provider's model list: no tokens, no
// cost) and saved in ~/.bringup/.env (the only .env Oposum reads, BRI-136), readable by this user only. It never goes to
// Studio: the machine tells Studio only which provider it would use (connector/machine.ts aiState). Never on the command
// line either (shell history): typed at the prompt, or piped in.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { PROVIDERS } from "../inference/providers.ts"

// The choices the welcome page names, with the free request that proves a key works.
const CHECKS: Record<string, (key: string) => [string, Record<string, string>]> = {
	anthropic: (k) => ["https://api.anthropic.com/v1/models", { "x-api-key": k, "anthropic-version": "2023-06-01" }],
	openai: (k) => ["https://api.openai.com/v1/models", { authorization: `Bearer ${k}` }],
	gemini: (k) => ["https://generativelanguage.googleapis.com/v1beta/models", { "x-goog-api-key": k }],
	openrouter: (k) => ["https://openrouter.ai/api/v1/key", { authorization: `Bearer ${k}` }],
	mistral: (k) => ["https://api.mistral.ai/v1/models", { authorization: `Bearer ${k}` }],
}
const ALIASES: Record<string, string> = { claude: "claude-code", "claude-code": "claude-code", ollama: "ollama", lmstudio: "lmstudio" }

// The one-line installer's AI menu (BRI-140, cloud/installer.ts), in this order: the choices `ai` takes, as the menu
// labels them. One table, so the licence ruling (BRI-148) changes one place. The Claude login (claude-code) stays off
// the menu until that ruling; `ai claude-code` itself is unchanged.
export const INSTALL_AI_CHOICES: readonly string[] = ["anthropic", "openai", "gemini", "openrouter", "mistral", "ollama", "lmstudio"]
export const installChoiceLabel = (id: string): string => {
	const p = PROVIDERS[id]
	if (!p) throw new Error(`no provider "${id}"`)
	return p.keyVar ? `${p.label} (your API key)` : p.label
}

// A key is one line of printable ASCII with no spaces: nothing else can reach the .env file (no line breaks, no quotes).
// A word that could be a key typed on the command line: long, no spaces, more than letters and dashes.
const looksLikeKey = (a: string) => a.length >= 16 && /^\S+$/.test(a) && !/^[a-z-]+$/.test(a)
export const goodKey = (k: string): boolean => /^[\x21-\x7e]{16,512}$/.test(k) && !/["'`$\\#=]/.test(k)

export function envPath(home = homedir()): string {
	return join(home, ".bringup", ".env")
}

// Sets the names in ~/.bringup/.env, keeping its other lines; the folder and file are this user's only.
// Refused (K3): ~/.bringup or its .env as a symlink (the key would be written wherever it points). Written to a new
// file at mode 600 first, then renamed over the old one (K4): never a moment with the key in a file others can read.
// `drop`: names to remove (`shops remove`).
export function saveEnv(values: Record<string, string>, home = homedir(), drop: string[] = []): string {
	const file = envPath(home), dir = join(home, ".bringup")
	mkdirSync(dir, { recursive: true, mode: 0o700 })
	for (const p of [dir, file]) if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`${p} is a symbolic link: not writing a key through it. Replace it with a plain ${p === dir ? "folder" : "file"} and run this again.`)
	const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => ![...Object.keys(values), ...drop].some((k) => new RegExp(`^\\s*(export\\s+)?${k}\\s*=`).test(l))) : []
	while (lines.length && lines[lines.length - 1] === "") lines.pop()
	for (const [k, v] of Object.entries(values)) lines.push(`${k}=${v}`)
	const tmp = join(dir, `.env.${randomBytes(6).toString("hex")}.tmp`)
	try {
		writeFileSync(tmp, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" })
		chmodSync(tmp, 0o600)
		renameSync(tmp, file)
	} catch (e) {
		rmSync(tmp, { force: true })
		throw e
	}
	return file
}

export async function checkKey(provider: string, key: string, f: typeof fetch = fetch): Promise<"ok" | "rejected" | "unreachable"> {
	const c = CHECKS[provider]
	if (!c) return "unreachable"
	const [url, headers] = c(key)
	try {
		// redirect "error" (K5): the key goes to the provider's own address and nowhere it might send us on.
		const r = await f(url, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) })
		await r.body?.cancel()
		return r.ok ? "ok" : r.status === 401 || r.status === 403 || r.status === 400 ? "rejected" : "unreachable"
	} catch {
		return "unreachable"
	}
}

// Reads one line; on a terminal, without echoing it.
// Input that ends with no line (no terminal, an empty pipe) answers "": the caller says no key was given, where before
// the process hung on the unanswered question and Node warned about an unsettled await (seen in BRI-140's real run).
export async function readSecret(prompt: string, input: NodeJS.ReadableStream = process.stdin): Promise<string> {
	const tty = input === process.stdin && Boolean(process.stdin.isTTY)
	const rl = createInterface({ input, output: process.stdout, terminal: tty })
	if (tty) (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => { if (s.includes(prompt)) process.stdout.write(prompt) }
	try {
		return await new Promise<string>((ok) => { rl.question(prompt, ok); rl.once("close", () => ok("")) })
	} finally {
		rl.close()
		if (tty) process.stdout.write("\n")
	}
}

const USAGE = `Choose this machine's AI (the key stays on this machine, in ~/.bringup/.env):

  npx -y bringup-mcp ai claude       you have Claude Pro or Max: use this machine's Claude Code login
  npx -y bringup-mcp ai anthropic    an Anthropic API key (console.anthropic.com)
  npx -y bringup-mcp ai openai       an OpenAI API key (platform.openai.com)
  npx -y bringup-mcp ai gemini       a Google Gemini API key (aistudio.google.com)
  npx -y bringup-mcp ai openrouter   an OpenRouter key (one key, many models)
  npx -y bringup-mcp ai ollama       a local model in Ollama (advanced)

It asks for the key (typing is hidden), checks it with one free request, and saves it.`

export async function aiCli(argv: string[], o: { home?: string; fetch?: typeof fetch; out?: (s: string) => void; secret?: (prompt: string) => Promise<string> } = {}): Promise<number> {
	const out = o.out ?? ((s: string) => console.log(s))
	const choice = argv[0]?.toLowerCase()
	// A key on the command line (K2): never said back, nor used; it's in the shell's history now.
	if (argv.some((a, i) => (i > 0 || !(a.toLowerCase() in PROVIDERS || a.toLowerCase() in ALIASES || a === "--help" || a === "-h")) && looksLikeKey(a))) {
		out("That looks like a key: it's in your shell's history now. Revoke it at your provider, make a new one, and run the command without the key: it asks for it at a hidden prompt. Nothing was saved.")
		return 2
	}
	if (argv.length > 1) return out(`Give only the choice; the key is asked for at a hidden prompt.\n\n${USAGE}`), 2
	if (!choice || choice === "--help" || choice === "-h") return out(USAGE), 0
	const local = ALIASES[choice]
	if (local) {
		let file: string
		try { file = saveEnv({ BRINGUP_AI: local }, o.home) } catch (e) { return out(`Nothing was saved: ${(e as Error).message}`), 1 }
		out(local === "claude-code"
			? `Saved: this machine uses your Claude login (${file}). If Claude Code isn't signed in yet, run \`claude\` once and sign in.`
			: `Saved: this machine uses ${PROVIDERS[local].label} (${file}). Start it before your first design.`)
		return 0
	}
	const p = PROVIDERS[choice]
	if (!p || !CHECKS[choice] || !p.keyVar) return out(`"${choice}" isn't one of the choices.\n\n${USAGE}`), 2
	if (p.signup) out(`Get a key at ${p.signup} (copy it whole), then paste it here.`)
	const key = (await (o.secret ?? readSecret)(`${p.label} key: `)).trim()
	if (!goodKey(key)) return out("That doesn't look like a key (it should be one line, no spaces). Nothing was saved; copy the key again and rerun."), 1
	const checked = await checkKey(choice, key, o.fetch)
	if (checked === "rejected") return out(`${p.label} refused that key. Nothing was saved: check you copied all of it, and that the account has credit.`), 1
	let file: string
	try { file = saveEnv({ [p.keyVar]: key, BRINGUP_AI: p.id }, o.home) } catch (e) { return out(`Nothing was saved: ${(e as Error).message}`), 1 }
	out(`${checked === "ok" ? "The key works." : "Couldn't reach the provider to check the key (offline?); saved anyway."} Saved in ${file} (only you can read it). Studio shows "AI ready" within a few seconds while connect runs.`)
	return 0
}
