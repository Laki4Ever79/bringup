// Sign in to Studio from inside the AI agent (the MCP's studio_login; the user, via cad, 3 Dec 2026: "MCP users told
// about Studio, after a seamless login"). The loopback link only (loopback.ts, RFC 8252 with PKCE): a browser window
// opens on this machine, the person approves there signed in as themselves, and Studio sends that browser back to this
// machine. No code, address with a secret, or token ever passes through the agent (lead-6's S40: what an agent can read,
// a prompt-injected agent can send out). Without a display: refused, pointing to `connect` in the person's own terminal;
// never a device code from here. The flow runs in the MCP server's background; each call answers at once.
import { SITE_STUDIO, STUDIO } from "../brand/names.js"
import { openInBrowser, PUBLIC_NOTICE, readToken, STUDIO_URL, tokenPath } from "./login.ts"
import { hasDisplay, LoopbackTimeout, loopbackLogin } from "./loopback.ts"
import { printable } from "./safe-text.ts"

export type LoginStatus =
	| { status: "linked"; account: string; url: string }
	| { status: "waiting"; notice: string; url: string }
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

export async function studioLogin(d: LoginDeps = {}): Promise<LoginStatus> {
	const now = d.now ?? Date.now
	const url = studioUrl(d.tokenFile)
	if (pending && sameUrl(pending.url, url)) return { status: "waiting", notice: PUBLIC_NOTICE, url }
	// Already linked to this Studio (a browser-approved link on this machine, by any door): say so, never the token.
	const token = readToken(d.tokenFile ?? tokenPath())
	if (token && sameUrl(token.url, url)) return { status: "linked", account: token.account, url }
	if (lastError && sameUrl(lastError.url, url) && now() - lastError.at < RETRY_FLOOR_MS) return { status: "failed", error: lastError.error, url }
	if (!(d.display ?? hasDisplay)()) return { status: "failed", error: NO_DISPLAY, url }
	const mine = { url }
	pending = mine
	lastError = null
	const link = d.link ?? loopbackLogin
	let started: (ok: boolean) => void = () => {}
	const opened = new Promise<boolean>((r) => (started = r))
	void link(url, d.open ?? openInBrowser, { say: () => started(true), ...(d.tokenFile ? { path: d.tokenFile } : {}) })
		.then(({ account }) => d.onLinked?.(account))
		.catch((e: unknown) => {
			// loopback.ts's own words, printable and short; they never carry the token or a code. No approve came back:
			// never a code from here, the person runs connect themselves.
			const error = e instanceof LoopbackTimeout ? `the approve didn't come back to this machine; ask your user to run \`npx -y bringup-mcp connect\` themselves` : printable(e instanceof Error ? e.message : String(e), 300) || "the link failed"
			lastError = { url, error, at: now() }
			started(false)
		})
		.finally(() => {
			if (pending === mine) pending = null
		})
	// Answer once the window is opening (or the start failed): the notice, and nothing to copy.
	if (!(await opened)) return { status: "failed", error: (lastError as { error: string } | null)?.error ?? "the link failed", url }
	return { status: "waiting", notice: PUBLIC_NOTICE, url }
}

// The words the agent shows its user, the notice first.
export function loginText(s: LoginStatus): string {
	if (s.status === "linked") return `This machine is linked to ${STUDIO} (${s.url})${s.account ? ` as ${s.account}` : ""}. Designs it builds show up there as they go.`
	if (s.status === "failed") return `Linking this machine to ${STUDIO} didn't work: ${s.error}`
	return `${s.notice}\n\nA browser window opened on this machine: your user approves the link there, signed in to ${STUDIO} as themselves. Call studio_login again afterwards to check.`
}

// Tests only: forget the link state between cases.
export function resetLoginState(): void {
	pending = null
	lastError = null
}
