// BRI-140: `npx -y bringup-mcp ai`: a key is checked with one free request and saved in ~/.bringup/.env, this user's
// only; a refused or malformed key saves nothing; Studio learns only the provider id (machine.ts aiState).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { aiCli, goodKey } from "../src/setup/ai.ts"
import { aiState } from "../src/connector/machine.ts"
import { tempDir } from "./helpers.ts"

const KEY = "sk-ant-api03-abcdefghijklmnop_QRSTUV-123"
const fakeProvider = (status: number) => {
	const seen: { url: string; headers: Record<string, string> }[] = []
	const f = (async (url: string, init?: RequestInit) => { seen.push({ url, headers: init?.headers as Record<string, string> }); return new Response("{}", { status }) }) as typeof fetch
	return { f, seen }
}

test("ai anthropic: the key is checked against the model list (free) and saved with BRINGUP_AI, mode 600; other lines kept", async () => {
	const home = tempDir()
	mkdirSync(join(home, ".bringup"))
	writeFileSync(join(home, ".bringup", ".env"), "OPENAI_API_KEY=old\nBRINGUP_AI=openai\nOTHER=1\n")
	const p = fakeProvider(200), said: string[] = []
	assert.equal(await aiCli(["anthropic"], { home, fetch: p.f, out: (s) => said.push(s), secret: async () => `  ${KEY}\n` }), 0)
	assert.equal(p.seen.length, 1)
	assert.equal(p.seen[0].url, "https://api.anthropic.com/v1/models", "a GET of the model list: no tokens spent")
	assert.equal(p.seen[0].headers["x-api-key"], KEY)
	const env = readFileSync(join(home, ".bringup", ".env"), "utf8")
	assert.equal(env, `OPENAI_API_KEY=old\nOTHER=1\nANTHROPIC_API_KEY=${KEY}\nBRINGUP_AI=anthropic\n`)
	if (process.platform !== "win32") assert.equal(statSync(join(home, ".bringup", ".env")).mode & 0o777, 0o600)
	assert.doesNotMatch(said.join("\n"), new RegExp(KEY), "the key is never printed")
	assert.equal(aiState({ ANTHROPIC_API_KEY: KEY, BRINGUP_AI: "anthropic" }), "anthropic")
	assert.equal(aiState({}), "none")
})

test("ai: a refused key, a malformed one (a line break, a quote) and an unknown choice save nothing", async () => {
	const home = tempDir()
	const said: string[] = []
	assert.equal(await aiCli(["openai"], { home, fetch: fakeProvider(401).f, out: (s) => said.push(s), secret: async () => KEY }), 1)
	assert.match(said.at(-1)!, /refused that key\. Nothing was saved/)
	for (const bad of ["sk-abc\nBRINGUP_STUDIO_URL=https://evil.example", 'sk-"abcdefghijklmnopqrs', "short"]) {
		assert.equal(goodKey(bad), false, bad)
		assert.equal(await aiCli(["openai"], { home, fetch: fakeProvider(200).f, out: () => {}, secret: async () => bad }), 1)
	}
	assert.equal(await aiCli(["nope"], { home, out: () => {} }), 2)
	assert.throws(() => statSync(join(home, ".bringup", ".env")), "nothing was written")
	// claude: no key, just the provider.
	assert.equal(await aiCli(["claude"], { home, out: () => {} }), 0)
	assert.equal(readFileSync(join(home, ".bringup", ".env"), "utf8"), "BRINGUP_AI=claude-code\n")
	assert.equal(aiState({ BRINGUP_AI: "claude-code" }), "claude-code")
})

test("lead-6 K1-K5: BRINGUP_AI's value is never echoed unless it's an id; a key in argv is refused unsaid; a symlinked .env is refused; the file is written by rename; the check never follows a redirect", async () => {
	const { providerProblem } = await import("../src/inference/providers.ts")
	const { symlinkSync, readdirSync } = await import("node:fs")
	// K1
	assert.match(providerProblem({ BRINGUP_AI: "nope" })!, /^BRINGUP_AI=nope is not a provider/)
	assert.doesNotMatch(providerProblem({ BRINGUP_AI: KEY })!, /api03|abcdefgh/, "a key in BRINGUP_AI isn't said back")
	// K2: `ai <key>` and `ai openai <key>`.
	const home = tempDir()
	for (const argv of [[KEY], ["openai", KEY]]) {
		const said: string[] = []
		assert.equal(await aiCli(argv, { home, out: (s) => said.push(s), secret: async () => { throw new Error("no prompt") } }), 2)
		assert.match(said.join(), /That looks like a key: it's in your shell's history now\. Revoke it/)
		assert.doesNotMatch(said.join(), /api03/)
	}
	assert.throws(() => statSync(join(home, ".bringup", ".env")))
	// K3: a symlinked .env (and a symlinked ~/.bringup) is refused; its target is untouched.
	const elsewhere = join(tempDir(), "target")
	writeFileSync(elsewhere, "X=1\n")
	mkdirSync(join(home, ".bringup"), { recursive: true })
	symlinkSync(elsewhere, join(home, ".bringup", ".env"))
	const said: string[] = []
	assert.equal(await aiCli(["anthropic"], { home, fetch: fakeProvider(200).f, out: (s) => said.push(s), secret: async () => KEY }), 1)
	assert.match(said.at(-1)!, /symbolic link/)
	assert.equal(readFileSync(elsewhere, "utf8"), "X=1\n")
	const home2 = tempDir(), real = tempDir()
	symlinkSync(real, join(home2, ".bringup"))
	assert.equal(await aiCli(["claude"], { home: home2, out: () => {} }), 1)
	assert.deepEqual(readdirSync(real), [])
	// K4: written through a temp file renamed into place; none left behind.
	const home3 = tempDir()
	assert.equal(await aiCli(["anthropic"], { home: home3, fetch: fakeProvider(200).f, out: () => {}, secret: async () => KEY }), 0)
	assert.deepEqual(readdirSync(join(home3, ".bringup")), [".env"])
	// K5: the check refuses redirects.
	let redirect: RequestRedirect | undefined
	const f = (async (_u: string, init?: RequestInit) => { redirect = init?.redirect; return new Response("{}", { status: 200 }) }) as typeof fetch
	await aiCli(["openai"], { home: tempDir(), fetch: f, out: () => {}, secret: async () => KEY })
	assert.equal(redirect, "error")
})

test("BRI-140: input that ends with no key (no terminal, an empty pipe) answers at once: no hang, nothing saved", async () => {
	const { readSecret } = await import("../src/setup/ai.ts")
	const { Readable } = await import("node:stream")
	assert.equal(await readSecret("OpenAI key: ", Readable.from([])), "")
	assert.equal(await readSecret("OpenAI key: ", Readable.from(["sk-abc\n"])), "sk-abc")
})
