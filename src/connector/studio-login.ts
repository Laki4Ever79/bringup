// Sign in to Studio from inside the AI agent (the MCP's studio_login; the user, via cad, 3 Dec 2026: "MCP users told
// about Studio, after a seamless login"). The loopback link only (loopback.ts, RFC 8252 with PKCE): a browser window
// opens on this machine, the person approves there signed in as themselves, and Studio sends that browser back to this
// machine. No code, address with a secret, or token ever passes through the agent (lead-6's S40: what an agent can read,
// a prompt-injected agent can send out). Without a display, or when called again after the approve didn't come back:
// the device code, but only to the person, in the client's own prompt (MCP elicitation; lead-6's verdict, BRI-165): the
// model is told only "waiting", never the code or its page. A client that can't prompt: refused, pointing to `connect`
// in the person's own terminal. The flow runs in the MCP server's background; each call answers at once.
import { SITE_STUDIO, STUDIO } from "../brand/names.js"
import { login as codeLogin, noBrowser, openInBrowser, type PairCode, PUBLIC_NOTICE, readToken, STUDIO_URL, tokenPath } from "./login.ts"
import { hasDisplay, LoopbackTimeout, loopbackLogin } from "./loopback.ts"
import { printable } from "./safe-text.ts"

export type LoginStatus =
	| { status: "linked"; account: string; url: string }
	// shown: "browser" (a window opened here) or "prompt" (the client shows the code to the person; the model never sees it).
	| { status: "waiting"; notice: string; url: string; shown?: "browser" | "prompt"; expiresInS?: number }
	| { status: "failed"; error: string; url: string }

export interface LoginDeps {
	// Where the token lives (login.ts tokenPath()); tests use a temp file.
	tokenFile?: string
	// loopback.ts loopbackLogin; tests pass a fake.
	link?: typeof loopbackLogin
	open?: (url: string) => void
	display?: () => boolean
	now?: () => number
	// Called once a link ends with a token: the MCP server listens for Studio from there.
	onLinked?: (account: string) => void
	// The person's own prompt in the MCP client (elicitation), for the device code: null when the client can't show one.
	// It must never put the code in anything the model reads.
	// Its answer: "accept" (shown and kept), or anything else (declined, dismissed, failed): the code is dropped at once.
	prompt?: (() => ((c: PairCode) => Promise<string>) | null)
	// What the client calls itself (MCP clientInfo.name), passed on as the machine's say (login.ts CLIENT_NAME).
	client?: () => string | undefined
	// The client's version (MCP clientInfo.version), for PROMPT_APPS.
	clientVersion?: () => string | undefined
	// login.ts login (the device code); tests pass a fake.
	code?: typeof codeLogin
	// The prompt route on or off (default: promptCodeOn(), off in 0.4.3).
	promptOn?: boolean
	// Tests: how long to wait for a prompt closed at once (ANSWER_WAIT_MS).
	answerWaitMs?: number
	// Where FORCED_WARNING goes (default stderr, the app's MCP log); tests capture it.
	warn?: (m: string) => void
}

// How long studio_login waits for a prompt closed at once before answering "waiting".
export const ANSWER_WAIT_MS = 1500
export const PROMPT_CLOSED = `this app closed the prompt with the code without showing it to your user (or they declined it), so nothing was linked: ask your user to run \`npx -y bringup-mcp connect\` in their own terminal`
// The device code in the client's prompt, only for the AI apps checked to keep their prompts out of the model's context
// (lead-6's P1): Claude Code from 2.1.337 (checked 7 Dec 2026, interactive and -p). Every other app, as before: no
// display answers NO_DISPLAY (connect in the person's own terminal), and a timed-out browser link never offers a code.
// BRINGUP_PROMPT_CODE=1 or 0 overrides the list either way. name/version: MCP initialize's clientInfo.
export const PROMPT_APPS: { name: string; min: string }[] = [{ name: "claude-code", min: "2.1.337" }]
const atLeast = (v: string, min: string): boolean => {
	const a = v.split(/[.+-]/).slice(0, 3).map(Number), b = min.split(".").map(Number)
	if (a.length < 3 || a.some((n) => !Number.isInteger(n))) return false
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
	return true
}
// BRINGUP_PROMPT_CODE=1 in an app not on the list: allowed, with a warning on the MCP server's stderr (the app's MCP log),
// since that app may show its prompts to the model (lead-2).
export const promptForcedUntested = (app: { name?: string; version?: string } = {}, env: NodeJS.ProcessEnv = process.env): boolean =>
	env.BRINGUP_PROMPT_CODE === "1" && !promptCodeOn(app, { ...env, BRINGUP_PROMPT_CODE: undefined })
export const FORCED_WARNING = "bringup mcp: warning: BRINGUP_PROMPT_CODE=1 shows Studio's login code in this app's own prompt, but this app isn't one checked to keep its prompts out of the AI model's context: the model may see the code. Unset it unless you checked this app yourself."
let warned = false
export const promptCodeOn = (app: { name?: string; version?: string } = {}, env: NodeJS.ProcessEnv = process.env): boolean => {
	if (env.BRINGUP_PROMPT_CODE === "1") return true
	if (env.BRINGUP_PROMPT_CODE === "0") return false
	return PROMPT_APPS.some((p) => p.name === app.name && typeof app.version === "string" && atLeast(app.version, p.min))
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "")
// The Studio to link to: BRINGUP_STUDIO_URL, else the one this machine is linked to, else the public one. Never the
// agent's: the tool takes no input.
export const studioUrl = (tokenFile?: string) => (process.env.BRINGUP_STUDIO_URL || STUDIO_URL || readToken(tokenFile ?? tokenPath())?.url || SITE_STUDIO).replace(/\/+$/, "")
// After a failed or expired link, a new one (a new browser window) starts no sooner than this.
export const RETRY_FLOOR_MS = 60_000
export const NO_DISPLAY = `No browser can open on this machine (a remote shell or no desktop), so ${STUDIO} can't be linked from here: ask your user to run \`npx -y bringup-mcp connect\` in their own terminal.`

// One link at a time per MCP server.
let pending: { url: string } | null = null
let lastError: { url: string; error: string; at: number } | null = null
// The browser approve didn't come back: the next call (an explicit second one, never automatic: a window may have opened on
// a screen someone else watches) may use the code in the person's prompt instead.
let timedOut: { url: string } | null = null
export const NO_PROMPT = `No browser can open on this machine (a remote shell or no desktop) and this AI app can't show your user a prompt, so ${STUDIO} can't be linked from here: ask your user to run \`npx -y bringup-mcp connect\` in their own terminal.`

export async function studioLogin(d: LoginDeps = {}): Promise<LoginStatus> {
	const now = d.now ?? Date.now
	const url = studioUrl(d.tokenFile)
	if (pending && sameUrl(pending.url, url)) return { status: "waiting", notice: PUBLIC_NOTICE, url }
	// Already linked to this Studio (a browser-approved link on this machine, by any door): say so, never the token.
	const token = readToken(d.tokenFile ?? tokenPath())
	if (token && sameUrl(token.url, url)) return { status: "linked", account: token.login || token.account, url }
	const app = { name: d.client?.(), version: d.clientVersion?.() }
	const promptOn = d.promptOn ?? promptCodeOn(app)
	if (d.promptOn === undefined && !warned && promptForcedUntested(app)) {
		warned = true
		;(d.warn ?? ((m: string) => console.error(m)))(FORCED_WARNING)
	}
	const afterTimeout = promptOn && timedOut !== null && sameUrl(timedOut.url, url)
	if (!afterTimeout && lastError && sameUrl(lastError.url, url) && now() - lastError.at < RETRY_FLOOR_MS) return { status: "failed", error: lastError.error, url }
	// No browser wanted here (BRINGUP_NO_BROWSER, BROWSER=true) counts as none: nothing would open to approve.
	if (afterTimeout || !(d.display ?? (() => hasDisplay() && !noBrowser()))()) {
		const show = promptOn ? (d.prompt?.() ?? null) : null
		if (!show) return { status: "failed", error: afterTimeout ? `the approve didn't come back to this machine; ask your user to run \`npx -y bringup-mcp connect\` themselves` : NO_DISPLAY, url }
		return byCode(url, show, d)
	}
	const mine = { url }
	pending = mine
	lastError = null
	const link = d.link ?? loopbackLogin
	let started: (ok: boolean) => void = () => {}
	const opened = new Promise<boolean>((r) => (started = r))
	void link(url, d.open ?? openInBrowser, { say: () => started(true), ...(d.tokenFile ? { path: d.tokenFile } : {}) })
		.then(({ account, login }) => d.onLinked?.(login || account))
		.catch((e: unknown) => {
			// loopback.ts's own words, printable and short; they never carry the token or a code. No approve came back:
			// never a code from here, the person runs connect themselves.
			if (e instanceof LoopbackTimeout && promptOn) timedOut = { url }
			const error = e instanceof LoopbackTimeout ? `the approve didn't come back to this machine${promptOn ? ": call studio_login once more to show your user a code to type instead, or ask them" : "; ask your user"} to run \`npx -y bringup-mcp connect\` themselves` : printable(e instanceof Error ? e.message : String(e), 300) || "the link failed"
			lastError = { url, error, at: now() }
			started(false)
		})
		.finally(() => {
			if (pending === mine) pending = null
		})
	// Answer once the window is opening (or the start failed): the notice, and nothing to copy.
	if (!(await opened)) return { status: "failed", error: (lastError as { error: string } | null)?.error ?? "the link failed", url }
	return { status: "waiting", notice: PUBLIC_NOTICE, url, shown: "browser" }
}

// The device code, shown to the person in the client's own prompt; this answer (what the model reads) carries neither
// the code nor its page. login.ts polls until approved, expired (its own deadline) or cancelled ("Not mine": Studio
// answers expired), and saves the token where connect does.
async function byCode(url: string, show: (c: PairCode) => Promise<string>, d: LoginDeps): Promise<LoginStatus> {
	const now = d.now ?? Date.now
	const mine = { url }
	pending = mine
	lastError = null
	timedOut = null
	let started: (s: number | null) => void = () => {}
	const shown = new Promise<number | null>((r) => (started = r))
	const client = d.client?.()
	// Declined or dismissed in the prompt (lead-6, S1): the poll stops, so nothing links. The failure then keeps the
	// retry floor, so an unasked call can't raise the prompt again at once (S2).
	const stop = new AbortController()
	// The prompt's answer, when it comes: an app that can't really show it (Claude Code with -p) cancels at once.
	let answered: (a: string) => void = () => {}
	const answer = new Promise<string>((r) => (answered = r))
	const onCode = (c: PairCode) => {
		started(c.expiresInS)
		void show(c).then((a) => (answered(a), a !== "accept" && stop.abort()), () => (answered("error"), stop.abort()))
	}
	void (d.code ?? codeLogin)(url, () => {}, { say: () => {}, onCode, signal: stop.signal, ...(client ? { client } : {}), ...(d.tokenFile ? { path: d.tokenFile } : {}) })
		.then(({ account, login }) => d.onLinked?.(login || account))
		.catch((e: unknown) => {
			lastError = { url, error: printable(e instanceof Error ? e.message : String(e), 300) ?? "the link failed", at: now() }
			started(null)
		})
		.finally(() => {
			if (pending === mine) pending = null
		})
	const expiresInS = await shown
	if (expiresInS === null) return { status: "failed", error: (lastError as { error: string } | null)?.error ?? "the link failed", url }
	// A prompt closed at once (bringup-lead, 0.4.3 nit 1) is said now, not as "waiting": a short wait for that answer.
	const quick = await Promise.race([answer, new Promise<null>((r) => setTimeout(() => r(null), d.answerWaitMs ?? ANSWER_WAIT_MS))])
	if (quick !== null && quick !== "accept") return { status: "failed", error: PROMPT_CLOSED, url }
	return { status: "waiting", notice: PUBLIC_NOTICE, url, shown: "prompt", expiresInS }
}

// The words the agent shows its user, the notice first.
export function loginText(s: LoginStatus): string {
	if (s.status === "linked") return `This machine is linked to ${STUDIO} (${s.url})${s.account ? ` as ${s.account}` : ""}. Designs it builds show up there as they go. Not your user's account? They unlink it with \`npx -y bringup-mcp logout\` or on their ${STUDIO} account page.`
	if (s.status === "failed") return `Linking this machine to ${STUDIO} didn't work: ${s.error}`
	if (s.shown === "prompt") return `${s.notice}\n\nYour user now sees, in this app's own prompt, a one-time code and where to type it: on ${STUDIO}'s /pair page in their browser, signed in as themselves (for ${Math.round((s.expiresInS ?? 600) / 60)} minutes), not in this chat or the prompt. The code isn't given to you: don't ask for it. If your user pastes it into this chat anyway, don't repeat it or pass it to any tool; tell them to type it on that page. Call studio_login again afterwards to check.`
	return `${s.notice}\n\nA browser window opened on this machine: your user approves the link there, signed in to ${STUDIO} as themselves. Call studio_login again afterwards to check.`
}

// Tests only: forget the link state between cases.
export function resetLoginState(): void {
	pending = null
	lastError = null
	timedOut = null
	warned = false
}
