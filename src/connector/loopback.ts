// Linking this machine through a browser on it (RFC 8252, with PKCE): no code ever shown to anyone. A one-shot listener on
// 127.0.0.1 waits for Studio to send the approving browser back with a one-time code; only this process holds the
// verifier the code must be traded with. An approve made in any other browser lands on that browser's own machine, where
// nothing waits. Used by the MCP's studio_login (always) and by connect and login where a browser can open (login.ts);
// a person in a terminal without one keeps the device code.
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { hostname } from "node:os"
import { STUDIO } from "../brand/names.js"
import { cappedJson, confirmToken, PAIR_BODY_MAX, PUBLIC_NOTICE, safeAccount, saveToken, secureStudioUrl, TOKEN_SHAPE } from "./login.ts"
import { printable } from "./safe-text.ts"

// Whether a browser can open on this machine: a desktop session (Linux: an X or Wayland display), not a remote shell.
export function hasDisplay(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
	if (platform === "linux" || platform === "freebsd" || platform === "openbsd") return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY)
	return !(env.SSH_CONNECTION || env.SSH_TTY)
}

export const LINK_ID_SHAPE = /^[A-Za-z0-9_-]{32}$/
// How long the approve may take to come back before giving up: a browser that never reached this machine (a blocked
// local-network request, no browser at all) shows as this. A person at a terminal then gets the device code (cli.ts).
// As long as Studio keeps the request (cloud/store.ts PAIRING_MS): a newcomer signing in to GitHub for the first time
// (the browser's own prompts, the GitHub sign-in, authorizing the app) can take longer than 3 minutes (4 Dec walk).
export const LOOPBACK_WAIT_MS = 10 * 60_000
// No approve came back to this machine in time (not a refusal): the one case a terminal falls back on.
export class LoopbackTimeout extends Error {}
const DONE_PAGE = (ok: boolean) => `<!doctype html><meta charset="utf-8"><title>${STUDIO}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1>${ok ? "This machine is linked" : "Not linked"}</h1><p>${ok ? "You can close this tab and go back to your AI agent." : "That answer doesn't belong to this link request. Ask your agent to link again."}</p>`

export interface LoopbackOpts {
	fetch?: typeof fetch
	path?: string
	say?: (m: string) => void
	// How long to wait for the approve (LOOPBACK_WAIT_MS by default).
	waitMs?: number
}

export async function loopbackLogin(url: string, open: (u: string) => void, opts: LoopbackOpts = {}): Promise<{ account: string; login?: string }> {
	const f = opts.fetch ?? fetch
	const say = opts.say ?? ((m: string) => console.log(m))
	const base = url.replace(/\/+$/, "")
	if (!secureStudioUrl(base)) throw new Error(`${STUDIO} must be reached over https (plain http only on this machine), so the token can't be read on the way: ${base}`)
	const verifier = randomBytes(32).toString("base64url")
	const challenge = createHash("sha256").update(verifier).digest("base64url")
	const state = randomBytes(24).toString("base64url")
	let answer: (code: string | null) => void = () => {}
	const called = new Promise<string | null>((r) => (answer = r))
	// One request is all it takes: the right path and state, else refused and the wait goes on (a stray hit can't end it).
	const server = createServer((req, res) => {
		const u = new URL(req.url ?? "/", "http://127.0.0.1")
		const code = u.searchParams.get("code")
		const ok = req.method === "GET" && u.pathname === "/callback" && u.searchParams.get("state") === state && typeof code === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(code)
		res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
		res.end(DONE_PAGE(ok))
		if (ok) answer(code)
	})
	await new Promise<void>((r, no) => server.once("error", no).listen(0, "127.0.0.1", () => r()))
	const port = (server.address() as { port: number }).port
	const timer = setTimeout(() => answer(null), opts.waitMs ?? LOOPBACK_WAIT_MS)
	try {
		const post = async (path: string, body: object) => {
			const res = await f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch((e: unknown) => {
				throw new Error(`couldn't reach ${STUDIO} at ${base} (${e instanceof Error ? e.message : String(e)}): check the address and your connection`)
			})
			return { status: res.status, body: await cappedJson(res, PAIR_BODY_MAX, `${STUDIO} at ${base}`) }
		}
		const start = await post("/api/connector/link", { machine: { name: hostname(), platform: process.platform, arch: process.arch }, port, state, challenge })
		const id = start.body.id
		if (start.status !== 200 || typeof id !== "string" || !LINK_ID_SHAPE.test(id)) throw new Error(`${STUDIO} at ${base} didn't start a link (HTTP ${start.status}${typeof start.body.error === "string" ? `: ${printable(start.body.error, 200)}` : ""})`)
		say(PUBLIC_NOTICE)
		say(`A browser window opened on this machine at ${STUDIO}: approve the link there, signed in as you. If none opened, run \`npx -y bringup-mcp connect\` in your own terminal instead.`)
		// The page is built here from the address and an id of the expected shape (audit S21), never a link from Studio.
		open(new URL(`/link/${id}`, new URL(base).origin).href)
		const code = await called
		if (!code) {
			// Studio forgets the request, so its page says "expired: run the command again", never a dead Approve.
			await post("/api/connector/link/cancel", { id, state }).catch(() => {})
			throw new LoopbackTimeout(`the approve didn't come back to this machine within ${Math.max(1, Math.round((opts.waitMs ?? LOOPBACK_WAIT_MS) / 60_000))} minutes`)
		}
		const r = await post("/api/connector/link/token", { id, code, verifier })
		if (r.status !== 200) throw new Error(`${STUDIO} refused the link: ${printable(r.body.error, 300) || `HTTP ${r.status}`}`)
		if (typeof r.body.token !== "string" || !TOKEN_SHAPE.test(r.body.token)) throw new Error(`${STUDIO} at ${base} sent a token this version doesn't recognise; nothing was saved`)
		const account = safeAccount(r.body.account)
		if (account === null) throw new Error(`${STUDIO} at ${base} sent an account that isn't text; nothing was saved`)
		// Who the machine is linked to, as the person knows themselves (their GitHub login); the id stays the account.
		const login = safeAccount(r.body.login) || undefined
		saveToken({ url: base, token: r.body.token, account, ...(login ? { login } : {}) }, opts.path)
		await confirmToken({ url: base, token: r.body.token, account }, f)
		return { account, ...(login ? { login } : {}) }
	} finally {
		clearTimeout(timer)
		server.close()
	}
}
