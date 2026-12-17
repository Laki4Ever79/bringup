// No browser wanted (BRINGUP_NO_BROWSER=1, BROWSER=true): nothing opens, and login takes the code as without a display
// (one headless path, lead-2). The PKCE loopback login (loopback.ts) is covered end to end with the opener stubbed.
import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { linkHere } from "../src/connector/cli.ts"
import { loopbackLogin } from "../src/connector/loopback.ts"
import { noBrowser, openInBrowser, readToken } from "../src/connector/login.ts"
import { NO_DISPLAY, studioLogin } from "../src/connector/studio-login.ts"
import { tempDir } from "./helpers.ts"

// Openers that only leave a mark, first on PATH: whether anything tried to open a tab.
function fakeOpeners(): { dir: string; mark: string } {
	const dir = join(tempDir(), "bin")
	mkdirSync(dir)
	const mark = join(dir, "opened")
	for (const name of ["xdg-open", "open"]) {
		writeFileSync(join(dir, name), `#!/bin/sh\necho "$@" >> '${mark}'\n`)
		chmodSync(join(dir, name), 0o755)
	}
	return { dir, mark }
}

function withEnv(vars: Record<string, string>): () => void {
	const old: Record<string, string | undefined> = {}
	for (const [k, v] of Object.entries(vars)) {
		old[k] = process.env[k]
		process.env[k] = v
	}
	return () => {
		for (const [k, v] of Object.entries(old)) {
			if (v === undefined) delete process.env[k]
			else process.env[k] = v
		}
	}
}

test("noBrowser: BRINGUP_NO_BROWSER (not empty, not 0) or a BROWSER that opens nothing", () => {
	assert.equal(noBrowser({}), false)
	assert.equal(noBrowser({ BRINGUP_NO_BROWSER: "1" }), true)
	assert.equal(noBrowser({ BRINGUP_NO_BROWSER: "yes" }), true)
	assert.equal(noBrowser({ BRINGUP_NO_BROWSER: "0" }), false)
	assert.equal(noBrowser({ BRINGUP_NO_BROWSER: "" }), false)
	for (const b of ["true", "TRUE", "none", ":", " true "]) assert.equal(noBrowser({ BROWSER: b }), true, b)
	for (const b of ["firefox", "", "/usr/bin/true-ish"]) assert.equal(noBrowser({ BROWSER: b }), false, b)
})

test("openInBrowser tries nothing when no browser is wanted, and says so", { skip: process.platform === "win32" }, async () => {
	const { dir, mark } = fakeOpeners()
	const restore = withEnv({ PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` })
	try {
		assert.equal(openInBrowser("https://studio.example/link/x", { BROWSER: "true" }), false)
		assert.equal(openInBrowser("https://studio.example/link/x", { BRINGUP_NO_BROWSER: "1" }), false)
		assert.equal(openInBrowser("file:///etc/passwd", {}), false, "only http(s)")
		await new Promise((r) => setTimeout(r, 300))
		assert.equal(existsSync(mark), false, "no opener ran")
	} finally {
		restore()
	}
})

test("login on a desktop with BRINGUP_NO_BROWSER=1 takes the code, as without a display; the loopback never starts", async () => {
	const restore = withEnv({ BRINGUP_NO_BROWSER: "1", DISPLAY: ":0" })
	try {
		let loopback = false
		const r = await linkHere("https://studio.example", () => {}, {
			loopback: async () => { loopback = true; return { account: "x" } },
			code: async (_url, open) => { open("https://studio.example/pair"); return { account: "by-code" } },
		})
		assert.equal(r.account, "by-code")
		assert.equal(loopback, false)
	} finally {
		restore()
	}
})

// The real Studio server's version of this test is private (test/login-loopback-studio.test.ts, it needs cloud/);
// this file ships in the public repo, so here Studio is a fake that speaks the same link routes (BRI-169), the way
// scripts/ci-smoke.mjs's fake does.
const FAKE_TOKEN = "fake-studio-token-0123456789abcdefghijkl"
const FAKE_CODE = "fake-link-code-0000000001"
function fakeStudio(): Promise<{ url: string; tokenAsks: { pkce: boolean }[]; close: () => Promise<void> }> {
	const links = new Map<string, { port: number; state: string; challenge: string }>()
	const tokenAsks: { pkce: boolean }[] = []
	const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
	const server = createServer(async (req, res) => {
		let body = ""
		for await (const c of req) body += c
		const path = req.url ?? ""
		if (path === "/api/connector/link") {
			const b = JSON.parse(body || "{}")
			const id = randomBytes(24).toString("base64url")
			links.set(id, b)
			return json(res, 200, { id })
		}
		// The page the browser opens: the person approves, and Studio sends the browser back to the machine's listener.
		if (path.startsWith("/link/")) {
			const l = links.get(decodeURIComponent(path.slice("/link/".length).split("?")[0]))
			if (!l) return res.writeHead(404).end()
			return res.writeHead(303, { location: `http://127.0.0.1:${l.port}/callback?state=${encodeURIComponent(l.state)}&code=${FAKE_CODE}` }).end()
		}
		if (path === "/api/connector/link/token") {
			const b = JSON.parse(body || "{}")
			const l = links.get(b.id)
			const pkce = !!l && typeof b.verifier === "string" && createHash("sha256").update(b.verifier).digest("base64url") === l.challenge
			tokenAsks.push({ pkce })
			if (!pkce || b.code !== FAKE_CODE) return json(res, 400, { error: "this link doesn't match" })
			links.delete(b.id)
			return json(res, 200, { token: FAKE_TOKEN, account: "acct-fake", login: "owner" })
		}
		if (path === "/api/connector/link/cancel") return json(res, 200, {})
		return res.writeHead(404).end()
	})
	return new Promise((ok) => server.listen(0, "127.0.0.1", () => {
		const { port } = server.address() as AddressInfo
		ok({ url: `http://127.0.0.1:${port}`, tokenAsks, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) })
	}))
}

test("login on a desktop: the PKCE loopback end to end through linkHere against a fake Studio, the opener stubbed (no tab), the token saved", { skip: process.platform === "win32" }, async () => {
	const s = await fakeStudio()
	const { dir, mark } = fakeOpeners()
	const file = join(tempDir(), "studio.json")
	const restore = withEnv({ BRINGUP_STUDIO_TOKEN_FILE: file, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` })
	try {
		let browser: Promise<void> = Promise.resolve()
		// The browser on this machine: opens the page it is given and follows Studio's redirect back to the listener.
		const opener = (link: string) => {
			browser = (async () => {
				assert.equal(new URL(link).origin, new URL(s.url).origin, "the page is on Studio's own address")
				const a = await fetch(link, { redirect: "manual" })
				assert.equal(a.status, 303)
				const back = new URL(a.headers.get("location")!)
				assert.equal(back.hostname, "127.0.0.1")
				await fetch(back)
			})()
		}
		const said: string[] = []
		const r = await linkHere(s.url, (m) => said.push(m), {
			display: () => true,
			loopback: (url, _open, opts) => loopbackLogin(url, opener, { ...opts, waitMs: 20_000 }),
			code: async () => assert.fail("the loopback finished it"),
		})
		await browser
		assert.ok(!said.some((m) => /[A-Z0-9]{4}-[A-Z0-9]{4}/.test(m)), "no code to type is said")
		assert.deepEqual(s.tokenAsks, [{ pkce: true }], "one token ask, with the verifier matching the challenge")
		const t = readToken(file)!
		assert.ok(t && t.url === s.url && t.account === "acct-fake" && t.account === r.account)
		assert.equal(r.login, "owner")
		await new Promise((res) => setTimeout(res, 300))
		assert.equal(existsSync(mark), false, "no opener ran")
	} finally {
		restore()
		await s.close()
	}
})

test("studio_login on a desktop with BROWSER=true: nothing would open, so it asks for connect in a terminal; no link starts", async () => {
	const restore = withEnv({ DISPLAY: ":0", BROWSER: "true", BRINGUP_STUDIO_URL: "https://studio.example" })
	try {
		let linked = false
		const r = await studioLogin({ tokenFile: join(tempDir(), "s.json"), promptOn: false, link: async () => { linked = true; return { account: "x" } } })
		assert.equal(r.status, "failed")
		assert.equal((r as { error: string }).error, NO_DISPLAY)
		assert.equal(linked, false)
	} finally {
		restore()
	}
})
