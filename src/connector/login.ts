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
import { printable } from "./safe-text.ts"
import { envPath } from "../env/paths.ts"

// Studio's address. No public domain is settled yet (26 Nov 2026), so there is no default: a guessed domain could send
// someone's pairing to a server that isn't ours. BRINGUP_STUDIO_URL or `bringup login --url` names it.
// Said on every door that links a machine (connect, login, the MCP's studio_login), before the address to approve at
// (lead-2, 3 Dec 2026), and again once per machine on the first sync on Free (client.ts): its designs are public.
export const PUBLIC_NOTICE = `Your designs on ${STUDIO} Free are public: anyone can see their files, 3D and simulation. Your brief, change requests and agent logs stay private; the design's title (which you can edit) is public. Someone you send a share link sees the design as a teammate would. Go Private to keep a design private.`

export const STUDIO_URL: string | null = process.env.BRINGUP_STUDIO_URL ?? null

export const tokenPath = (): string => envPath("BRINGUP_STUDIO_TOKEN_FILE") ?? join(homedir(), ".bringup", "studio.json")

export interface StudioToken {
	url: string
	token: string
	account: string
	// The account's GitHub login, as the person knows themselves (shown in "linked"); the id above is the account.
	login?: string
}

// Studio's answers to a pairing are a few hundred bytes; anything over this is refused unread (audit S36b).
export const PAIR_BODY_MAX = 8 * 1024
// A token as Studio issues them (32 random bytes as hex today; room for another URL-safe shape of a sane length).
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/
export const DEVICE_CODE_SHAPE = /^[A-Za-z0-9_-]{16,128}$/
// The account's name or id as shown and saved, and Studio's error text as shown: printable only, this long at most.
export const ACCOUNT_MAX = 64
export const ERROR_MAX = 300
// How long a pairing is waited for (Studio says 10 minutes; never more than this whatever it says), and the poll's pace.
export const PAIR_WAIT_MAX_S = 15 * 60
export const PAIR_WAIT_DEFAULT_S = 10 * 60
export const POLL_MIN_S = 1
export const POLL_MAX_S = 30
export const clampWait = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, PAIR_WAIT_MAX_S) : PAIR_WAIT_DEFAULT_S)
export const clampPoll = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(POLL_MAX_S, Math.max(POLL_MIN_S, v)) : 3)
// The account as it may be printed and saved: text, printable only, at most ACCOUNT_MAX; "" for none. null: not text.
export const safeAccount = (v: unknown): string | null => (v === undefined || v === null ? "" : printable(v, ACCOUNT_MAX))

// A body read with a byte cap: the declared length first, then a counter while reading. Throws past max.
export async function cappedJson(res: Response, max: number, what: string): Promise<Record<string, unknown>> {
	const declared = Number(res.headers.get("content-length"))
	const tooBig = () => new Error(`${what}'s answer is over ${Math.round(max / 1024)} KB, more than a pairing needs: refused`)
	if (Number.isFinite(declared) && declared > max) {
		await res.body?.cancel().catch(() => {})
		throw tooBig()
	}
	if (!res.body) return {}
	const reader = res.body.getReader()
	const parts: Uint8Array[] = []
	let n = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		n += value.byteLength
		if (n > max) {
			await reader.cancel().catch(() => {})
			throw tooBig()
		}
		parts.push(value)
	}
	try {
		const v = JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
	} catch {
		return {}
	}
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
		// The account is shown in messages: an older file's (saved raw) is cleaned on the way in.
		return typeof t.url === "string" && typeof t.token === "string" && t.token && secureStudioUrl(t.url) ? { ...t, account: safeAccount(t.account) ?? "", ...(safeAccount(t.login) ? { login: safeAccount(t.login)! } : {}) } : null
	} catch {
		return null
	}
}

export function saveToken(t: StudioToken, path = tokenPath()): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
	writeFileSync(path, JSON.stringify({ url: t.url, token: t.token, account: safeAccount(t.account) ?? "", ...(safeAccount(t.login) ? { login: safeAccount(t.login) } : {}) }), { mode: 0o600 })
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

// The first authenticated call after the token is saved (BRI-166): Studio marks the machine used, so its unused-machine
// reaper (30 days) never takes a machine that works. Best effort: a failure (an older Studio without the route, a network
// blip) never fails the login and never touches the saved token; Studio marks it on the machine's first real call.
export async function confirmToken(t: StudioToken, f: typeof fetch = fetch): Promise<boolean> {
	if (!secureStudioUrl(t.url)) return false
	try {
		const r = await f(`${t.url.replace(/\/+$/, "")}/api/connector/whoami`, { headers: { authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(10_000) })
		return r.ok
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
// The code for a person to type, handed to whoever shows it to them (the MCP's studio_login: the agent's client shows it in
// its own prompt, never the model; lead-6's S40). url: the page to type it on.
export interface PairCode { url: string; code: string; expiresInS: number }
// What the asking machine says about the program asking through it (the MCP client's own name): letters, digits, space
// and . _ ( ) -, at most 40; anything else is not sent. Studio shows it as the machine's say, never as fact.
export const CLIENT_NAME = /^[A-Za-z0-9 ._()-]{1,40}$/

export async function login(url: string, open: (u: string) => void, opts: { fetch?: typeof fetch; path?: string; say?: (m: string) => void; sleep?: (ms: number) => Promise<void>; onCode?: (c: PairCode) => void; client?: string; signal?: AbortSignal } = {}): Promise<{ account: string; login?: string }> {
	const f = opts.fetch ?? fetch
	const say = opts.say ?? ((m: string) => console.log(m))
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
	const base = url.replace(/\/+$/, "")
	if (!secureStudioUrl(base)) throw new Error(`${STUDIO} must be reached over https (plain http only on this machine), so the token can't be read on the way: ${base}`)
	const post = async (path: string, body: object) => {
		const res = await f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch((e: unknown) => {
			throw new Error(`couldn't reach ${STUDIO} at ${base} (${e instanceof Error ? e.message : String(e)}): check the address and your connection`)
		})
		return { status: res.status, body: await cappedJson(res, PAIR_BODY_MAX, `${STUDIO} at ${base}`) }
	}
	// The machine's name and system for Studio's machine picker, nothing else (the joint spec 2026-11-28).
	const start = await post("/api/connector/pair", { machine: { name: hostname(), platform: process.platform, arch: process.arch, ...(opts.client && CLIENT_NAME.test(opts.client) ? { client: opts.client } : {}) } })
	if (start.status !== 200) throw new Error(`${STUDIO} at ${base} didn't start a pairing (HTTP ${start.status})`)
	const p = start.body as unknown as Pairing
	// Where to approve: built here from --url and a code of the expected shape, never the server's own link (audit S21:
	// a hostile or spoofed server could hand any URL, even a file or a command line, to the browser opener).
	const code = typeof p.userCode === "string" && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(p.userCode) ? p.userCode : null
	if (!code || typeof p.deviceCode !== "string" || !DEVICE_CODE_SHAPE.test(p.deviceCode)) throw new Error(`${STUDIO} at ${base} answered a pairing this version doesn't understand`)
	const verify = approvalUrl(base, code)
	if (opts.onCode) opts.onCode({ url: verify ?? `${base}/pair`, code, expiresInS: clampWait(p.expiresInS) })
	else {
		// Before the address to approve at: what linking means on Free.
		say(PUBLIC_NOTICE)
		say(`Open ${verify ?? `${base}/pair`} and enter the code ${code} to connect this machine to ${STUDIO}.`)
		if (verify) open(verify)
		else say(`(Not opened by itself: ${base} isn't https. Open it yourself only if you trust it.)`)
	}
	// Declined or closed in the app's prompt: Studio drops the code at once, not at the next poll, which an app that exits
	// right after (Claude Code -p cancels the prompt and ends within seconds) never reaches (bringup-lead's P1, 0.4.3).
	let cancelled: Promise<unknown> | null = null
	const cancel = () => (cancelled ??= post("/api/connector/pair/cancel", { deviceCode: p.deviceCode }).catch(() => {}))
	if (opts.signal?.aborted) void cancel()
	else opts.signal?.addEventListener("abort", () => void cancel(), { once: true })
	// However long Studio says, never more than PAIR_WAIT_MAX_S; the poll every 1 to 30 s (audit S36b).
	const deadline = Date.now() + clampWait(p.expiresInS) * 1000
	const every = clampPoll(p.intervalS)
	while (Date.now() < deadline) {
		await sleep(every * 1000)
		// The person declined in their app's prompt (studio_login): stop asking, so an approval made anyway reaches nobody.
		if (opts.signal?.aborted) {
			// Studio drops the code and any device an approval made meanwhile, so nothing is left on the account.
			await cancel()
			throw new Error("your user declined the link in their app's prompt")
		}
		const r = await post("/api/connector/pair/poll", { deviceCode: p.deviceCode })
		if (r.status === 200 && r.body.token !== undefined) {
			if (typeof r.body.token !== "string" || !TOKEN_SHAPE.test(r.body.token)) throw new Error(`${STUDIO} at ${base} sent a token this version doesn't recognise (not 32 to 128 letters, digits, - or _); nothing was saved`)
			const account = safeAccount(r.body.account)
			if (account === null) throw new Error(`${STUDIO} at ${base} sent an account that isn't text; nothing was saved`)
			// Who the machine is linked to, as the person knows themselves (their GitHub login); the id stays the account.
		const login = safeAccount(r.body.login) || undefined
			// Declined in the app's prompt while this poll was on its way (BRI-167): Studio had already handed the token
			// out, so it is never saved, and Studio is asked to cancel it, leaving nothing linked to the account.
			if (opts.signal?.aborted) {
				// Tried twice (lead-6, BRI-166): a token whose cancel still fails is never used, and Studio removes it 30 days on.
				if (!(await revokeToken({ url: base, token: r.body.token, account }, f))) await revokeToken({ url: base, token: r.body.token, account }, f)
				throw new Error("your user declined the link in their app's prompt")
			}
		saveToken({ url: base, token: r.body.token, account, ...(login ? { login } : {}) }, opts.path)
			await confirmToken({ url: base, token: r.body.token, account }, f)
			return { account, ...(login ? { login } : {}) }
		}
		if (r.status === 202 || r.body.pending) continue
		// Studio's rate limit (many machines behind one address): wait a little longer and ask again.
		if (r.status === 429) { await sleep(5000); continue }
		// Studio's own words, printable only and short; anything but text is replaced by the status.
		throw new Error(`${STUDIO} refused the pairing: ${printable(r.body.error, ERROR_MAX) || `HTTP ${r.status}`}`)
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
// Returns false when nothing was tried: not an http(s) URL, or the person (or a test, CI) said no browser (login then
// takes the code, as without a display: cli.ts linkHere, studio-login.ts).
export function openInBrowser(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
	let ok = false
	try { ok = ["https:", "http:"].includes(new URL(url).protocol) } catch {}
	if (!ok || noBrowser(env)) return false
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open"
	const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url]
	try {
		spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref()
	} catch {
		// no opener: the URL was printed
	}
	return true
}

// No browser wanted here: BRINGUP_NO_BROWSER set (anything but "" or "0"), or BROWSER set to a command that opens
// nothing ("true", "none", ":"; the common way to stop tools opening tabs, also on CI and in the repo's tests).
export function noBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
	const no = env.BRINGUP_NO_BROWSER
	if (no !== undefined && no !== "" && no !== "0") return true
	return ["true", "none", ":"].includes((env.BROWSER ?? "").trim().toLowerCase())
}
