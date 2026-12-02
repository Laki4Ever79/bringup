// `bringup login` (Task 3 of the Studio plan): pairs this machine with a Oposum Studio account by a device code, like
// GitHub's CLI: the CLI asks the server for a code, the person opens the URL it prints and approves, and the CLI stores
// the token it gets in ~/.bringup/studio.json (mode 0600). The token is never printed or logged.
//
// Public, in the engine: never imports src/dashboard or cloud/.
import { STUDIO } from "../brand/names.js"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { homedir, hostname } from "node:os"
import { dirname, join } from "node:path"

// Studio's address. No public domain is settled yet (26 Nov 2026), so there is no default: a guessed domain could send
// someone's pairing to a server that isn't ours. BRINGUP_STUDIO_URL or `bringup login --url` names it.
export const STUDIO_URL: string | null = process.env.BRINGUP_STUDIO_URL ?? null

export const tokenPath = (): string => process.env.BRINGUP_STUDIO_TOKEN_FILE ?? join(homedir(), ".bringup", "studio.json")

export interface StudioToken {
	url: string
	token: string
	account: string
}

// Where a token may go: Studio over https, or plain http only on this machine (a local Studio). Anything else would
// send the token unencrypted, readable on the way (BRI-82).
export function secureStudioUrl(url: string): boolean {
	let u: URL
	try { u = new URL(url) } catch { return false }
	const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]"
	return (u.protocol === "https:" || (u.protocol === "http:" && local)) && !u.username && !u.password
}

// The stored token, or null. One saved for a plain-http Studio elsewhere (before logins required https) is never used:
// every sender reads the token through here.
export function readToken(path = tokenPath()): StudioToken | null {
	try {
		const t = JSON.parse(readFileSync(path, "utf8")) as StudioToken
		return typeof t.url === "string" && typeof t.token === "string" && t.token && secureStudioUrl(t.url) ? t : null
	} catch {
		return null
	}
}

export function saveToken(t: StudioToken, path = tokenPath()): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
	writeFileSync(path, JSON.stringify(t), { mode: 0o600 })
	chmodSync(path, 0o600) // a file that existed keeps its old mode through writeFileSync
}

// Asks Studio to cancel this machine's token (BRI-77). True when Studio confirms it (or no longer knows the token);
// false when Studio can't be reached, so the person is told to remove the machine on the account page instead.
export async function revokeToken(t: StudioToken, f: typeof fetch = fetch): Promise<boolean> {
	if (!secureStudioUrl(t.url)) return false
	try {
		const r = await f(`${t.url.replace(/\/+$/, "")}/api/connector/logout`, { method: "POST", headers: { authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(10_000) })
		return r.ok || r.status === 401
	} catch {
		return false
	}
}

export function logout(path = tokenPath()): boolean {
	if (!existsSync(path)) return false
	rmSync(path)
	return true
}

interface Pairing {
	deviceCode: string
	userCode: string
	verifyUrl: string
	intervalS: number
	expiresInS?: number
}

// Asks for a device code, shows where to approve it, polls until approved, denied or expired, and stores the token.
export async function login(url: string, open: (u: string) => void, opts: { fetch?: typeof fetch; path?: string; say?: (m: string) => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ account: string }> {
	const f = opts.fetch ?? fetch
	const say = opts.say ?? ((m: string) => console.log(m))
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
	const base = url.replace(/\/+$/, "")
	if (!secureStudioUrl(base)) throw new Error(`${STUDIO} must be reached over https (plain http only on this machine), so the token can't be read on the way: ${base}`)
	const post = async (path: string, body: object) => {
		const res = await f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch((e: unknown) => {
			throw new Error(`couldn't reach ${STUDIO} at ${base} (${e instanceof Error ? e.message : String(e)}): check the address and your connection`)
		})
		return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
	}
	// The machine's name and system for Studio's machine picker, nothing else (the joint spec 2026-11-28).
	const start = await post("/api/connector/pair", { machine: { name: hostname(), platform: process.platform, arch: process.arch } })
	if (start.status !== 200) throw new Error(`${STUDIO} at ${base} didn't start a pairing (HTTP ${start.status})`)
	const p = start.body as unknown as Pairing
	// Where to approve: built here from --url and a code of the expected shape, never the server's own link (audit S21:
	// a hostile or spoofed server could hand any URL, even a file or a command line, to the browser opener).
	const code = typeof p.userCode === "string" && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(p.userCode) ? p.userCode : null
	if (!code || typeof p.deviceCode !== "string") throw new Error(`${STUDIO} at ${base} answered a pairing this version doesn't understand`)
	const verify = approvalUrl(base, code)
	say(`Open ${verify ?? `${base}/pair`} and enter the code ${code} to connect this machine to ${STUDIO}.`)
	if (verify) open(verify)
	else say(`(Not opened by itself: ${base} isn't https. Open it yourself only if you trust it.)`)
	const deadline = Date.now() + (p.expiresInS ?? 600) * 1000
	while (Date.now() < deadline) {
		await sleep(Math.max(1, p.intervalS) * 1000)
		const r = await post("/api/connector/pair/poll", { deviceCode: p.deviceCode })
		if (r.status === 200 && typeof r.body.token === "string") {
			saveToken({ url: base, token: r.body.token, account: String(r.body.account ?? "") }, opts.path)
			return { account: String(r.body.account ?? "") }
		}
		if (r.status === 202 || r.body.pending) continue
		// Studio's rate limit (many machines behind one address): wait a little longer and ask again.
		if (r.status === 429) { await sleep(5000); continue }
		throw new Error(`${STUDIO} refused the pairing: ${String(r.body.error ?? `HTTP ${r.status}`)}`)
	}
	throw new Error(`the pairing code expired before it was approved: run \`npx -y bringup-mcp login --url ${base}\` again`)
}

// The approval page on Studio itself, for the browser: https (or http on this machine, for a local Studio). Null when
// --url is something else.
export function approvalUrl(base: string, code: string): string | null {
	if (!secureStudioUrl(base)) return null
	const u = new URL(base)
	// The code is typed on the page, never carried in the link (audit S15); it is checked here only for its shape.
	void code
	return new URL("/pair", u.origin).href
}

// Opens the approval page in the person's browser when one can be found (xdg-open, open, start); otherwise the printed
// URL is enough. Best effort: never throws.
// Only an http(s) URL; on Windows through rundll32's URL handler, not cmd (cmd re-parses &, ^ and | in the URL).
export function openInBrowser(url: string): void {
	let ok = false
	try { ok = ["https:", "http:"].includes(new URL(url).protocol) } catch {}
	if (!ok) return
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open"
	const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url]
	try {
		spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref()
	} catch {
		// no opener: the URL was printed
	}
}
