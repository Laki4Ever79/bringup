// `bringup-mcp shops`: the user's own distributor keys. Asked at a hidden prompt, checked with one lookup at the
// distributor's own address, saved in ~/.bringup/.env (mode 600, other lines kept); a refused key saves nothing; a key on
// the command line is refused; list never shows a key; remove forgets it; Studio learns nothing of them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { shopsCli, TEST_MPN } from "../src/setup/shops.ts"
import { aiState } from "../src/connector/machine.ts"
import { tempDir } from "./helpers.ts"

const ID = "dkClientId0123456789abcdef", SECRET = "dkSecret0123456789abcdefXYZ", MOUSER = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"
type Seen = { url: string; body?: string; redirect?: string }
function fakeApis(o: { tokenStatus?: number; mouserErrors?: boolean } = {}) {
	const seen: Seen[] = []
	const f = (async (url: string, init?: RequestInit) => {
		seen.push({ url: String(url), body: init?.body ? String(init.body) : undefined, redirect: init?.redirect })
		if (String(url).startsWith("https://api.digikey.com/v1/oauth2/token")) return new Response(JSON.stringify(o.tokenStatus && o.tokenStatus !== 200 ? {} : { access_token: "t", expires_in: 600 }), { status: o.tokenStatus ?? 200 })
		if (String(url).startsWith("https://api.digikey.com/products/v4/search/")) return new Response("{}", { status: 404 })
		if (String(url).startsWith("https://api.mouser.com/")) return new Response(JSON.stringify(o.mouserErrors ? { Errors: [{ Message: "Invalid unique identifier." }] } : { Errors: [], SearchResults: { Parts: [] } }), { status: 200 })
		return new Response("", { status: 500 })
	}) as typeof fetch
	return { f, seen }
}
const answers = (...a: string[]) => { let i = 0; return async () => a[i++] ?? "" }

test("shops add digikey: two values at the hidden prompt, checked at DigiKey's own address, saved mode 600, other lines kept", async () => {
	const home = tempDir()
	mkdirSync(join(home, ".bringup"))
	writeFileSync(join(home, ".bringup", ".env"), "BRINGUP_AI=openai\nOPENAI_API_KEY=old\n")
	const api = fakeApis(), said: string[] = []
	assert.equal(await shopsCli(["add", "digikey"], { home, fetch: api.f, out: (s) => said.push(s), secret: answers(` ${ID}\n`, SECRET) }), 0)
	const env = readFileSync(join(home, ".bringup", ".env"), "utf8")
	assert.match(env, new RegExp(`^DIGIKEY_CLIENT_ID=${ID}$`, "m"))
	assert.match(env, new RegExp(`^DIGIKEY_CLIENT_SECRET=${SECRET}$`, "m"))
	assert.match(env, /^OPENAI_API_KEY=old$/m)
	assert.equal(statSync(join(home, ".bringup", ".env")).mode & 0o777, 0o600)
	assert.ok(api.seen.every((s) => s.url.startsWith("https://api.digikey.com/") && s.redirect === "error"), "only DigiKey's address, no redirects")
	assert.ok(!said.join("\n").includes(ID) && !said.join("\n").includes(SECRET), "the key is never said back")
	assert.match(said.join("\n"), /Your agreement with DigiKey applies: we show its figures on this machine only/)
	assert.equal(aiState({ OPENAI_API_KEY: "sk-x", BRINGUP_AI: "openai", DIGIKEY_CLIENT_ID: ID, DIGIKEY_CLIENT_SECRET: SECRET }), "openai", "Studio learns only the AI")
})

test("shops add mouser: a refused key (200 with Errors) saves nothing; an accepted one is saved", async () => {
	const home = tempDir(), said: string[] = []
	assert.equal(await shopsCli(["add", "mouser"], { home, fetch: fakeApis({ mouserErrors: true }).f, out: (s) => said.push(s), secret: answers(MOUSER) }), 1)
	assert.match(said.join("\n"), /refused that key\. Nothing was saved/)
	assert.throws(() => readFileSync(join(home, ".bringup", ".env")))
	const api = fakeApis()
	assert.equal(await shopsCli(["add", "mouser"], { home, fetch: api.f, out: () => {}, secret: answers(MOUSER) }), 0)
	assert.match(readFileSync(join(home, ".bringup", ".env"), "utf8"), new RegExp(`^MOUSER_API_KEY=${MOUSER}$`, "m"))
	assert.ok(api.seen[0].body?.includes(TEST_MPN))
})

test("shops add digikey: a refused client (token 401) saves nothing", async () => {
	const home = tempDir(), said: string[] = []
	assert.equal(await shopsCli(["add", "digikey"], { home, fetch: fakeApis({ tokenStatus: 401 }).f, out: (s) => said.push(s), secret: answers(ID, SECRET) }), 1)
	assert.match(said.join("\n"), /refused that key/)
})

test("shops: a key on the command line is refused and never saved; list shows only set/no key; remove forgets it", async () => {
	const home = tempDir(), said: string[] = []
	assert.equal(await shopsCli(["add", "mouser", MOUSER], { home, fetch: fakeApis().f, out: (s) => said.push(s) }), 2)
	assert.match(said.join("\n"), /shell's history/)
	assert.ok(!said.join("\n").includes(MOUSER))
	await shopsCli(["add", "mouser"], { home, fetch: fakeApis().f, out: () => {}, secret: answers(MOUSER) })
	const list: string[] = []
	assert.equal(await shopsCli([], { home, out: (s) => list.push(s) }), 0)
	assert.match(list.join("\n"), /Mouser\s+key set/)
	assert.match(list.join("\n"), /DigiKey\s+no key/)
	assert.ok(!list.join("\n").includes(MOUSER))
	assert.equal(await shopsCli(["remove", "mouser"], { home, out: () => {} }), 0)
	assert.doesNotMatch(readFileSync(join(home, ".bringup", ".env"), "utf8"), /MOUSER_API_KEY/)
	assert.equal(await shopsCli(["add", "octopus"], { home, out: () => {} }), 2)
})

test("shops test: one lookup with the saved key", async () => {
	const home = tempDir()
	await shopsCli(["add", "mouser"], { home, fetch: fakeApis().f, out: () => {}, secret: answers(MOUSER) })
	const api = fakeApis(), said: string[] = []
	assert.equal(await shopsCli(["test", "mouser"], { home, fetch: api.f, out: (s) => said.push(s) }), 0)
	assert.equal(api.seen.length, 1)
	assert.match(said.join("\n"), /the key works/)
	assert.equal(await shopsCli(["test", "digikey"], { home, out: (s) => said.push(s) }), 1)
})

test("shops test: a hand-edited KEY=\"value\" line is read without its quotes (lead-6, K3)", async () => {
	const home = tempDir()
	mkdirSync(join(home, ".bringup"))
	writeFileSync(join(home, ".bringup", ".env"), `MOUSER_API_KEY="${MOUSER}"\n`)
	const api = fakeApis()
	assert.equal(await shopsCli(["test", "mouser"], { home, fetch: api.f, out: () => {} }), 0)
	assert.ok(api.seen[0].url.endsWith(`apiKey=${encodeURIComponent(MOUSER)}`))
})
