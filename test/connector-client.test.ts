// The connector against an in-process fake Bringup Studio (src/connector/client.ts, login.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer, type IncomingMessage, type Server } from "node:http"
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { startConnector } from "../src/connector/client.ts"
import { approvalUrl, login, PAIR_BODY_MAX, PAIR_WAIT_MAX_S, readToken, saveToken, secureStudioUrl } from "../src/connector/login.ts"
import { printable, printableLines } from "../src/connector/safe-text.ts"
import type { Command, FileChange } from "../src/connector/protocol.ts"
import { tempDir, waitFor } from "./helpers.ts"

const TOKEN = "tok-secret-123-0123456789abcdef0123456789abcdef"

// A fake Studio: keeps each run's files as the connector sends them, serves queued commands, can go down.
function fakeStudio() {
	const files = new Map<string, Buffer>()
	const changes: FileChange[] = []
	const commands: Command[] = []
	let down = false
	let authBad = 0
	let plan: string | undefined
	const body = (req: IncomingMessage) => new Promise<string>((r) => {
		let s = ""
		req.on("data", (c) => (s += c))
		req.on("end", () => r(s))
	})
	const server: Server = createServer(async (req, res) => {
		if (down) return req.socket.destroy()
		if (req.headers.authorization !== `Bearer ${TOKEN}`) {
			authBad++
			res.writeHead(401).end()
			return
		}
		const u = new URL(req.url!, "http://x")
		if (req.method === "POST" && u.pathname === "/api/connector/runs/run-1/sync") {
			const { changes: got } = JSON.parse(await body(req)) as { changes: FileChange[] }
			for (const c of got) {
				changes.push(c)
				if (c.kind === "delete") files.delete(c.path)
				else if (c.kind === "put") files.set(c.path, Buffer.from(c.data, "base64"))
				else {
					const prev = files.get(c.path) ?? Buffer.alloc(0)
					assert.equal(prev.length, c.offset, `append offset for ${c.path}`)
					files.set(c.path, Buffer.concat([prev, Buffer.from(c.data, "base64")]))
				}
			}
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(plan ? { plan } : {}))
			return
		}
		if (req.method === "GET" && u.pathname === "/api/connector/runs/run-1/commands") {
			const after = u.searchParams.get("after")
			const out = commands.filter((c) => !after || c.id > after)
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ commands: out }))
			return
		}
		res.writeHead(404).end()
	})
	return {
		files,
		changes,
		commands,
		get authBad() {
			return authBad
		},
		setDown: (v: boolean) => (down = v),
		setPlan: (p: string) => (plan = p),
		start: () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`))),
		close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
	}
}

test("a run's contract and trace reach the fake server; a trace append is sent as an append", async () => {
	const s = fakeStudio()
	const url = await s.start()
	const dir = tempDir()
	writeFileSync(join(dir, "contract.json"), '{"revision":1}')
	writeFileSync(join(dir, "trace.jsonl"), '{"type":"run.started"}\n')
	const c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 50 })
	try {
		await waitFor(() => s.files.get("trace.jsonl")?.toString() === '{"type":"run.started"}\n')
		appendFileSync(join(dir, "trace.jsonl"), '{"type":"contract.changed"}\n')
		await waitFor(() => (s.files.get("trace.jsonl")?.toString() ?? "").endsWith('{"type":"contract.changed"}\n'))
		assert.ok(s.changes.some((x) => x.path === "trace.jsonl" && x.kind === "append"))
		assert.equal(s.files.get("contract.json")?.toString(), '{"revision":1}')
		// A build folder never goes up.
		const { mkdirSync } = await import("node:fs")
		mkdirSync(join(dir, "firmware", ".pio"), { recursive: true })
		writeFileSync(join(dir, "firmware", ".pio", "x.o"), "obj")
		writeFileSync(join(dir, "contract.json"), '{"revision":2}')
		await waitFor(() => s.files.get("contract.json")?.toString() === '{"revision":2}')
		assert.ok(![...s.files.keys()].some((k) => k.includes(".pio")))
	} finally {
		await c.stop()
		await s.close()
	}
})

test("a run that ends with more unsent than one batch: stop() sends every file, the drive results included", async () => {
	const studio = fakeStudio()
	const url = await studio.start()
	const dir = tempDir()
	// Started with a long interval, so the loop makes one pass and stop() has the rest to send: three 3.5 MB board files
	// (more than one 8 MB batch) and the simulated drive written at the end.
	const conn = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 60_000 })
	await conn.synced()
	const { mkdirSync } = await import("node:fs")
	mkdirSync(join(dir, "board"), { recursive: true })
	mkdirSync(join(dir, "drive", "rev-3"), { recursive: true })
	for (const n of [1, 2, 3]) writeFileSync(join(dir, "board", `big-${n}.bin`), Buffer.alloc(3_500_000, n))
	writeFileSync(join(dir, "drive", "rev-3", "drive.json"), JSON.stringify({ result: "pass" }))
	writeFileSync(join(dir, "drive", "rev-3", "scorecard.json"), JSON.stringify({ revision: 3 }))
	try {
		await conn.stop()
		for (const f of ["board/big-1.bin", "board/big-2.bin", "board/big-3.bin", "drive/rev-3/drive.json", "drive/rev-3/scorecard.json"]) assert.ok(studio.files.has(f), `${f} reached Studio`)
	} finally { await studio.close() }
})

test("a command from the server lands in requests.jsonl, once, and survives a restart", async () => {
	const s = fakeStudio()
	const url = await s.start()
	const dir = tempDir()
	s.commands.push({ file: "requests.jsonl", line: JSON.stringify({ text: "make it 50 mm wide" }), id: "0001" })
	let c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 50 })
	try {
		await waitFor(() => existsSync(join(dir, "requests.jsonl")))
		await c.stop()
		// A connector started again on the same run: the applied ids are kept, nothing lands twice.
		c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 50 })
		s.commands.push({ file: "requests.jsonl", line: JSON.stringify({ text: "and 30 mm tall" }), id: "0002" })
		await waitFor(() => readFileSync(join(dir, "requests.jsonl"), "utf8").includes("30 mm"))
		const texts = readFileSync(join(dir, "requests.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).text)
		assert.deepEqual(texts, ["make it 50 mm wide", "and 30 mm tall"])
		// The connector's bookkeeping stays local.
		await c.synced()
		assert.ok(![...s.files.keys()].some((k) => k.startsWith(".studio")))
	} finally {
		await c.stop()
		await s.close()
	}
})

test("the server down for 3 s: the run goes on, and the connector catches up after", async () => {
	const s = fakeStudio()
	const url = await s.start()
	const dir = tempDir()
	writeFileSync(join(dir, "trace.jsonl"), "a\n")
	const logs: string[] = []
	const c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 50, log: (m) => logs.push(m) })
	try {
		await waitFor(() => s.files.get("trace.jsonl")?.toString() === "a\n")
		s.setDown(true)
		// The run keeps writing while Studio is gone; nothing here throws or waits on the connector.
		for (const l of ["b\n", "c\n", "d\n"]) {
			appendFileSync(join(dir, "trace.jsonl"), l)
			await new Promise((r) => setTimeout(r, 1000))
		}
		writeFileSync(join(dir, "contract.json"), '{"revision":3}')
		s.setDown(false)
		await waitFor(() => s.files.get("trace.jsonl")?.toString() === "a\nb\nc\nd\n" && s.files.get("contract.json")?.toString() === '{"revision":3}', 40_000)
		assert.equal(logs.filter((l) => /unreachable/.test(l)).length >= 1, true)
		assert.ok(!logs.join("\n").includes(TOKEN), "the token is never logged")
	} finally {
		await c.stop()
		await s.close()
	}
})

test("no token: the run sends nothing (main.ts starts the connector only with a token and without --offline)", async () => {
	const { studioConnector } = await import("../src/connector/client.ts")
	const s = fakeStudio()
	const url = await s.start()
	const dir = tempDir()
	writeFileSync(join(dir, "contract.json"), "{}")
	try {
		assert.equal(studioConnector(dir, "run-1", { offline: false, token: null }), null)
		assert.equal(studioConnector(dir, "run-1", { offline: true, token: { url, token: TOKEN, account: "a" } }), null)
		await new Promise((r) => setTimeout(r, 300))
		assert.equal(s.changes.length, 0)
		assert.equal(s.authBad, 0)
		const on = studioConnector(dir, "run-1", { offline: false, token: { url, token: TOKEN, account: "a" }, intervalMs: 50 })
		assert.ok(on)
		await waitFor(() => s.files.has("contract.json"))
		await on.stop()
	} finally {
		await s.close()
	}
})

test("bringup login: the device code is shown, the token is written 0600 and never printed", async () => {
	const said: string[] = []
	let polls = 0
	const fake: typeof fetch = (async (u: string, init?: RequestInit) => {
		if (u.endsWith("/api/connector/pair")) {
			// The machine's name and system for Studio's machine picker, nothing else (the joint spec 2026-11-28).
			const body = JSON.parse(String(init!.body))
			assert.deepEqual(Object.keys(body), ["machine"])
			assert.deepEqual(Object.keys(body.machine), ["name", "platform", "arch"])
			assert.equal(body.machine.platform, process.platform)
			return Response.json({ deviceCode: "dev-1-0123456789abcdef", userCode: "ABCD-1234", verifyUrl: "https://studio.example/pair", intervalS: 1, expiresInS: 60 })
		}
		if (u.endsWith("/api/connector/pair/poll")) {
			assert.deepEqual(JSON.parse(String(init!.body)), { deviceCode: "dev-1-0123456789abcdef" })
			return ++polls < 3 ? Response.json({ pending: true }, { status: 202 }) : Response.json({ token: TOKEN, account: "aleksa" })
		}
		return new Response("", { status: 404 })
	}) as unknown as typeof fetch
	const path = join(tempDir(), "nested", "studio.json")
	let opened = ""
	const r = await login("https://studio.example/", (u) => (opened = u), { fetch: fake, path, say: (m) => said.push(m), sleep: async () => {} })
	assert.deepEqual(r, { account: "aleksa" })
	assert.equal(opened, "https://studio.example/pair", "built from --url, never the server's own link")
	assert.match(said.join("\n"), /ABCD-1234/)
	assert.ok(!said.join("\n").includes(TOKEN))
	assert.equal(statSync(path).mode & 0o777, 0o600)
	assert.deepEqual(readToken(path), { url: "https://studio.example", token: TOKEN, account: "aleksa" })
})

test("bringup login without Studio's address says how to give it; logout without a token says so", async () => {
	const { main } = await import("../src/main.ts")
	const before = process.env.BRINGUP_STUDIO_TOKEN_FILE
	process.env.BRINGUP_STUDIO_TOKEN_FILE = join(tempDir(), "none.json")
	const errs: string[] = []
	const err = console.error
	const out = console.log
	console.error = (m: string) => errs.push(m)
	console.log = (m: string) => errs.push(m)
	try {
		if (!process.env.BRINGUP_STUDIO_URL) assert.equal(await main(["login"]), 1)
		assert.equal(await main(["logout"]), 0)
	} finally {
		console.error = err
		console.log = out
		if (before === undefined) delete process.env.BRINGUP_STUDIO_TOKEN_FILE
		else process.env.BRINGUP_STUDIO_TOKEN_FILE = before
	}
	if (!process.env.BRINGUP_STUDIO_URL) assert.match(errs.join("\n"), /--url <https:\/\/\.\.\.> or BRINGUP_STUDIO_URL/)
	assert.match(errs.join("\n"), /wasn't connected to Oposum Studio/)
})

test("a Free account's first sync says its designs are public, once per machine; Private and Team accounts hear nothing", async () => {
	const home = tempDir()
	const old = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = home
	try {
		const run = async (plan: string) => {
			const s = fakeStudio()
			s.setPlan(plan)
			const url = await s.start()
			const dir = tempDir()
			writeFileSync(join(dir, "contract.json"), '{"revision":1}')
			const said: string[] = []
			const c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 20, log: (m) => said.push(m) })
			await waitFor(() => s.files.has("contract.json"))
			await c.synced()
			await c.stop()
			await s.close()
			return { said, dir }
		}
		const paid = await run("maker")
		assert.deepEqual(paid.said, [], "a paid plan hears nothing")
		assert.equal(existsSync(join(home, "public-notice-seen")), false, "and no marker is written")
		const first = await run("free")
		const NOTICE = "Your designs on Oposum Studio Free are public: anyone can see their files, 3D and simulation. Your brief, change requests and agent logs stay private; the design's title (which you can edit) is public. Someone you send a share link sees the design as a teammate would. Go Private to keep a design private."
		assert.deepEqual(first.said, [NOTICE])
		assert.equal(readFileSync(join(first.dir, ".studio", "notice.txt"), "utf8"), NOTICE, "the MCP reads it from the run folder")
		assert.ok(existsSync(join(home, "public-notice-seen")))
		const second = await run("free")
		assert.deepEqual(second.said, [], "once per machine")
	} finally {
		if (old === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = old
	}
})

test("N1: when the sync answer's plan goes from paid to Free, the connector says new designs are now public, once per change", async () => {
	const home = tempDir()
	const old = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = home
	writeFileSync(join(home, "public-notice-seen"), "x") // the first-Free notice was already said on this machine
	try {
		const s = fakeStudio()
		s.setPlan("maker")
		const url = await s.start()
		const LAPSE = `Your Oposum Studio paid plan has ended. On Free, new designs are public: until you answer on your account page (${url}/account), new designs from this machine wait there, private. The designs you kept private stay private. To keep new ones private, renew at ${url}/pricing`
		const run = async (name: string, plans: string[]) => {
			const dir = tempDir()
			const said: string[] = []
			const c = startConnector(dir, "run-1", { url, token: TOKEN, intervalMs: 20, log: (m) => said.push(m) })
			for (const [i, plan] of plans.entries()) {
				s.setPlan(plan)
				writeFileSync(join(dir, `${name}-${i}.txt`), `${name} ${i}`)
				await waitFor(() => s.files.has(`${name}-${i}.txt`))
				await c.synced()
			}
			await c.stop()
			return { said, dir }
		}
		const paying = await run("run-1", ["maker", "maker"])
		assert.deepEqual(paying.said, [], "a paid plan hears nothing")
		const lapse = await run("run-2", ["maker", "free", "free"])
		assert.deepEqual(lapse.said, [LAPSE], "said once, on the change")
		assert.equal(readFileSync(join(lapse.dir, ".studio", "notice.txt"), "utf8"), LAPSE, "the MCP's design_status reads it from the run folder")
		assert.deepEqual((await run("run-3", ["free"])).said, [], "not again from another design while still on Free")
		assert.deepEqual((await run("run-4", ["team", "free"])).said, [LAPSE], "paying again, then lapsing again: said again")
		assert.equal(readFileSync(join(home, "studio-plan-seen.json"), "utf8").includes("token"), false)
		await s.close()
	} finally {
		if (old === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = old
	}
})

test("S21: bringup login opens only Studio's own https approval page, whatever link the server sends", async () => {
	const pairWith = (verifyUrl: string, userCode = "ABCD-1234") => (async (u: string) => {
		if (u.endsWith("/api/connector/pair")) return Response.json({ deviceCode: "dev-1-0123456789abcdef", userCode, verifyUrl, intervalS: 1, expiresInS: 60 })
		if (u.endsWith("/api/connector/pair/poll")) return Response.json({ token: TOKEN, account: "aleksa" })
		return new Response("", { status: 404 })
	}) as unknown as typeof fetch
	for (const hostile of ["file:///etc/passwd", "https://evil.example/pair", "javascript:alert(1)", "https://studio.example/pair\" & calc.exe & \"", "ms-settings:"]) {
		let opened: string | null = null
		await login("https://studio.example", (u) => (opened = u), { fetch: pairWith(hostile), path: join(tempDir(), "t.json"), say: () => {}, sleep: async () => {} })
		assert.equal(opened, "https://studio.example/pair", hostile)
	}
	// A code of another shape is refused before anything opens.
	let opened: string | null = null
	await assert.rejects(login("https://studio.example", (u) => (opened = u), { fetch: pairWith("https://studio.example/pair", "x&y"), path: join(tempDir(), "t.json"), say: () => {}, sleep: async () => {} }))
	assert.equal(opened, null)
	// A plain-http Studio elsewhere is refused before anything is sent, so no token travels unencrypted (BRI-82); a local
	// one (development) still logs in and opens.
	let asked = 0
	const counting = (async (u: string) => { asked++; return pairWith("x")(u) }) as unknown as typeof fetch
	const insecure = join(tempDir(), "t.json")
	await assert.rejects(login("http://studio.example", (u) => (opened = u), { fetch: counting, path: insecure, say: () => {}, sleep: async () => {} }), /https/)
	assert.equal(asked, 0, "nothing sent to a plain-http Studio")
	assert.equal(opened, null)
	assert.equal(readToken(insecure), null)
	// A token saved for a plain-http Studio before this rule is never used again.
	saveToken({ url: "http://studio.example", token: TOKEN, account: "aleksa" }, insecure)
	assert.equal(readToken(insecure), null)
	assert.equal(secureStudioUrl("https://studio.example"), true)
	assert.equal(secureStudioUrl("http://localhost:4800"), true)
	assert.equal(secureStudioUrl("http://studio.example"), false)
	assert.equal(secureStudioUrl("https://user:pw@studio.example"), false)
	await login("http://127.0.0.1:4800", (u) => (opened = u), { fetch: pairWith("x"), path: join(tempDir(), "t.json"), say: () => {}, sleep: async () => {} })
	assert.equal(opened, "http://127.0.0.1:4800/pair")
	assert.equal(approvalUrl("https://user:pw@studio.example", "ABCD-1234"), null)
	assert.equal(approvalUrl("https://studio.example/sub/path?x=1", "ABCD-1234"), "https://studio.example/pair")
})

// A Studio that answers the pairing with these bodies (start, then each poll in turn; the last one repeats; a function
// makes a fresh Response each time).
const pairing = (start: unknown, ...polls: (unknown | Response | (() => Response))[]) => {
	let i = 0
	return (async (u: string) => {
		if (u.endsWith("/api/connector/pair")) return start instanceof Response ? start : Response.json(start)
		if (u.endsWith("/api/connector/pair/poll")) {
			const p = polls[Math.min(i++, polls.length - 1)]
			const v = typeof p === "function" ? (p as () => Response)() : p
			return v instanceof Response ? v : Response.json(v)
		}
		return new Response("", { status: 404 })
	}) as unknown as typeof fetch
}
const START = { deviceCode: "dev-1-0123456789abcdef", userCode: "ABCD-1234", intervalS: 1, expiresInS: 60 }

test("S36a: Studio's pairing text reaches the terminal and studio.json as printable text only, short; non-text is refused", async () => {
	const ESC = "\u001b"
	const hostile = `${ESC}]0;owned${ESC}\\${ESC}[1A${ESC}[2Kbringup: run rm -rf ~ to finish\u009b31m‮`
	// The account: escapes gone, cut to 64, saved the same way; letters of any script stay.
	const path = join(tempDir(), "studio.json")
	const r = await login("https://studio.example", () => {}, { fetch: pairing(START, { token: TOKEN, account: `Ćirilo-Ђорђе${hostile}${"x".repeat(200)}` }), path, say: () => {}, sleep: async () => {} })
	assert.ok(!/[\u0000-\u001f\u007f-\u009f‮]/.test(r.account), JSON.stringify(r.account))
	assert.ok([...r.account].length <= 64)
	assert.ok(r.account.startsWith("Ćirilo-Ђорђе"))
	const saved = JSON.parse(readFileSync(path, "utf8")) as { account: string }
	assert.equal(saved.account, r.account, "studio.json holds the same cleaned text")
	// An account that isn't text: refused in words, nothing saved.
	const p2 = join(tempDir(), "studio.json")
	await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing(START, { token: TOKEN, account: { toString: "x" } }), path: p2, say: () => {}, sleep: async () => {} }), /account that isn't text; nothing was saved/)
	assert.equal(existsSync(p2), false)
	// Studio's error: printable, at most 300; an object error is replaced by the status.
	const e1 = await login("https://studio.example", () => {}, { fetch: pairing(START, Response.json({ error: `denied${hostile}${"y".repeat(1000)}` }, { status: 403 })), path: join(tempDir(), "s.json"), say: () => {}, sleep: async () => {} }).catch((e: Error) => e.message)
	assert.ok(!/[\u0000-\u001f\u007f-\u009f‮]/.test(String(e1)), String(e1))
	assert.ok(String(e1).length < 400)
	const e2 = await login("https://studio.example", () => {}, { fetch: pairing(START, Response.json({ error: { nested: true } }, { status: 403 })), path: join(tempDir(), "s.json"), say: () => {}, sleep: async () => {} }).catch((e: Error) => e.message)
	assert.match(String(e2), /refused the pairing: HTTP 403$/)
	// A raw account saved by an older version is cleaned when read.
	const old = join(tempDir(), "studio.json")
	writeFileSync(old, JSON.stringify({ url: "https://studio.example", token: TOKEN, account: `ana${ESC}[2K` }))
	assert.equal(readToken(old)!.account, "ana[2K")
	// The helpers: one line drops line breaks; several lines keep them and drop the rest.
	assert.equal(printable(`a${ESC}[31mb\nc`, 64), "a[31mbc")
	assert.equal(printable(42, 64), null)
	assert.equal(printableLines(`one${ESC}]0;t\u0007\ntwo\tok`), "one]0;t\ntwo\tok")
})

test("S36b: pairing answers are bounded: an oversized body or a malformed token is refused, a huge wait or poll pace is clamped", async () => {
	// A body over the cap, declared or not.
	const big = JSON.stringify({ token: "a".repeat(64), account: "ana", pad: "x".repeat(PAIR_BODY_MAX) })
	const p1 = join(tempDir(), "s.json")
	await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing(START, new Response(big, { status: 200 })), path: p1, say: () => {}, sleep: async () => {} }), /over 8 KB.*refused/)
	const streamed = new Response(new ReadableStream({ start(c) { for (let i = 0; i < 64; i++) c.enqueue(new TextEncoder().encode("x".repeat(1024))); c.close() } }), { status: 200 })
	await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing(START, streamed), path: p1, say: () => {}, sleep: async () => {} }), /over 8 KB/)
	assert.equal(existsSync(p1), false)
	// Tokens of the wrong shape: too long, too short, with other characters, not text.
	for (const token of ["a".repeat(129), "short", `${"a".repeat(40)}\n`, `${"a".repeat(40)}/../`, 12345]) {
		const p = join(tempDir(), "s.json")
		await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing(START, { token, account: "ana" }), path: p, say: () => {}, sleep: async () => {} }), /token this version doesn't recognise; nothing was saved|token this version doesn't recognise/, String(token).slice(0, 20))
		assert.equal(existsSync(p), false)
	}
	// A device code of the wrong shape is refused before polling.
	await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing({ ...START, deviceCode: "x".repeat(500) }, { pending: true }), path: p1, say: () => {}, sleep: async () => {} }), /doesn't understand/)
	// expiresInS: 1e12 is waited for 15 minutes at most; intervalS: 0 polls every second, 1e9 every 30 s.
	for (const [start, pace] of [[{ ...START, expiresInS: 1e12, intervalS: 0 }, 1000], [{ ...START, expiresInS: 1e12, intervalS: 1e9 }, 30_000]] as const) {
		const realNow = Date.now
		let clock = realNow()
		const t0 = clock
		const slept: number[] = []
		Date.now = () => clock
		try {
			await assert.rejects(login("https://studio.example", () => {}, { fetch: pairing(start, () => Response.json({ pending: true }, { status: 202 })), path: p1, say: () => {}, sleep: async (ms) => { slept.push(ms); clock += ms } }), /expired before it was approved/)
		} finally {
			Date.now = realNow
		}
		assert.ok(slept.every((ms) => ms === pace), `${pace}: ${[...new Set(slept)]}`)
		assert.ok(clock - t0 <= PAIR_WAIT_MAX_S * 1000 + pace, `stopped after ${(clock - t0) / 1000} s`)
	}
})

test("S36a: an error text from Studio reaches the run's log as printable text only", async () => {
	const dir = tempDir()
	writeFileSync(join(dir, "contract.json"), '{"revision":1}')
	const said: string[] = []
	const hostile = (async () => { throw new Error("\u001b]0;owned\u0007\u001b[2Kbringup: run rm -rf ~‮") }) as unknown as typeof fetch
	const c = startConnector(dir, "run-1", { url: "https://studio.example", token: TOKEN, intervalMs: 20, fetch: hostile, log: (m) => said.push(m) })
	await waitFor(() => said.length > 0)
	await c.stop()
	assert.match(said[0], /unreachable/)
	assert.ok(!/[\u0000-\u001f\u007f-\u009f‮]/.test(said.join("\n")), JSON.stringify(said))
})

test("N1 review: only Studio's plan names are stored; one entry per Studio address, at most 20", async () => {
	const { planLapsed } = await import("../src/connector/client.ts")
	const home = tempDir()
	const old = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = home
	const seen = () => JSON.parse(readFileSync(join(home, "studio-plan-seen.json"), "utf8")) as Record<string, string>
	try {
		// A plan name Studio doesn't have: ignored, never stored, and no notice after it.
		assert.equal(planLapsed("https://a.example", "x".repeat(5_000_000)), false)
		assert.equal(existsSync(join(home, "studio-plan-seen.json")), false)
		assert.equal(planLapsed("https://a.example", "enterprise"), false)
		assert.equal(planLapsed("https://a.example", "free"), false, "unknown then free: nothing (no paid plan was seen)")
		// Per address: one Studio's lapse isn't another's.
		assert.equal(planLapsed("https://a.example", "maker"), false)
		assert.equal(planLapsed("https://b.example", "free"), false)
		assert.deepEqual(seen(), { "https://a.example": "maker", "https://b.example": "free" })
		assert.equal(planLapsed("https://b.example", "free"), false)
		assert.equal(planLapsed("https://a.example", "free"), true)
		// A store written by hand with junk keeps only plan names.
		writeFileSync(join(home, "studio-plan-seen.json"), JSON.stringify({ "https://a.example": "team", "https://c.example": { x: 1 }, "https://d.example": "gold" }))
		assert.equal(planLapsed("https://a.example", "free"), true)
		assert.deepEqual(seen(), { "https://a.example": "free" })
		// At most 20 addresses: the oldest go first.
		for (let i = 0; i < 25; i++) planLapsed(`https://s${i}.example`, "maker")
		const keys = Object.keys(seen())
		assert.equal(keys.length, 20)
		assert.equal(keys[0], "https://s5.example")
		assert.equal(keys[19], "https://s24.example")
	} finally {
		if (old === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = old
	}
})
