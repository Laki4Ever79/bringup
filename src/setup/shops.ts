// `bringup-mcp shops`: the user's own distributor API keys (the user's shop plan, part 2: "customers add their own shop
// API keys, like their AI key"). Same safety as `ai`: typed at a hidden prompt, never taken from the command line, saved
// in ~/.bringup/.env (mode 600, src/setup/ai.ts saveEnv), never sent to Studio. With a key, that distributor's live
// price and stock are read from its official API on this machine only: its terms don't let the answer be stored, put in
// a database or shown to others (see KEYED_DISTRIBUTORS in src/learn/distributors.ts), so nothing a keyed API says goes
// into run files or to Studio until the distributor approves (lead-2, 7 Dec 2026).
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { digikey, mouser, wipeNexarCache } from "../learn/distributors.ts"
import { envPath, goodKey, readSecret, saveEnv } from "./ai.ts"
import { SHOP_MPN, shopPricer } from "./shop-prices.ts"

export interface Shop {
	label: string
	// The .env names and what the distributor calls each value.
	vars: [string, string][]
	// Where to get a key, said before the prompt.
	signup: string
	// Its terms, in one line, so the user knows where the figures go.
	rule: string
	// The API terms the user accepts as the licensee, said before the key is asked for (lead-6, N1).
	terms?: string
}

export const SHOPS: Record<string, Shop> = {
	digikey: {
		label: "DigiKey",
		vars: [["DIGIKEY_CLIENT_ID", "Client ID"], ["DIGIKEY_CLIENT_SECRET", "Client Secret"]],
		signup: "https://developer.digikey.com/ : sign in, create an organisation and a Production app with Product Information, then copy its Client ID and Client Secret",
		rule: "Your agreement with DigiKey applies: we show its figures on this machine only, named as DigiKey's, and don't save them, send them to Studio or give them to the AI",
	},
	nexar: {
		label: "Nexar (Octopart)",
		vars: [["NEXAR_CLIENT_ID", "Client ID"], ["NEXAR_CLIENT_SECRET", "Client Secret"]],
		signup: "https://portal.nexar.com/ : sign up, create an app with the Supply scope, then copy its Client ID and Client Secret (the free plan has a small monthly part quota)",
		terms: "https://nexar.com/api/legal",
		rule: "Your agreement with Nexar applies: we show its figures on this machine only, with the part's Octopart link, keep each answer here at most 24 hours (~/.bringup/cache) and don't send them to Studio or give them to the AI",
	},
	mouser: {
		label: "Mouser",
		vars: [["MOUSER_API_KEY", "Search API key"]],
		signup: "https://www.mouser.com/api-hub/ : sign in to My Mouser and request a Search API key (Mouser emails it)",
		rule: "Your agreement with Mouser applies: we read its figures live on this machine only, named as Mouser's, and don't save them, send them to Studio or give them to the AI",
	},
}

// A test part every distributor lists: one lookup, one request against the user's quota.
export const TEST_MPN = "NE555P"

function savedNames(home: string): Set<string> {
	const file = envPath(home)
	if (!existsSync(file)) return new Set()
	return new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*\S/.exec(l)?.[1]).filter((n): n is string => Boolean(n)))
}

function savedEnv(home: string): Record<string, string> {
	const file = envPath(home)
	if (!existsSync(file)) return {}
	const env: Record<string, string> = {}
	for (const l of readFileSync(file, "utf8").split(/\r?\n/)) {
		const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l)
		// One matching pair of quotes around a hand-edited value is not part of it (lead-6, K3).
		if (m) env[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2")
	}
	return env
}

// One lookup with the given values: "ok" when the API answered (found the part or not), "rejected" when it refused
// the key, "unreachable" otherwise. The key goes only to the distributor's own API address.
export async function checkShop(id: string, env: Record<string, string>, f: typeof fetch = fetch): Promise<"ok" | "rejected" | "unreachable"> {
	let status = 0
	const watch: typeof fetch = async (input, init) => {
		const r = await f(input, { ...init, redirect: "error" })
		status = r.status
		return r
	}
	try {
		if (id === "digikey") {
			// The token call succeeding is the key working; the lookup may then find the part or not.
			await digikey(env, watch)!.lookup(TEST_MPN)
			return status === 401 || status === 403 ? "rejected" : "ok"
		}
		if (id === "nexar") {
			// A working key gets a token; a part search would spend the user's monthly quota, so none is made.
			const r = await watch("https://identity.nexar.com/connect/token", { method: "POST", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: env.NEXAR_CLIENT_ID, client_secret: env.NEXAR_CLIENT_SECRET, grant_type: "client_credentials", scope: "supply.domain" }).toString() })
			return r.ok ? "ok" : r.status === 400 || r.status === 401 || r.status === 403 ? "rejected" : "unreachable"
		}
		if (id === "mouser") {
			const r = await watch(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(env.MOUSER_API_KEY)}`, { method: "POST", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ SearchByPartRequest: { mouserPartNumber: TEST_MPN, partSearchOptions: "Exact" } }) })
			// Mouser answers a bad key with 200 and an Errors list.
			const b = (await r.json().catch(() => ({}))) as { Errors?: { Message?: string }[] }
			if (r.ok && b.Errors?.length) return "rejected"
		} else return "unreachable"
	} catch (e) {
		if (/token: HTTP (400|401|403)/.test((e as Error).message)) return "rejected"
		return status === 401 || status === 403 ? "rejected" : "unreachable"
	}
	return status >= 200 && status < 300 ? "ok" : status === 401 || status === 403 ? "rejected" : "unreachable"
}

const USAGE = `Your own distributor API keys (they stay on this machine, in ~/.bringup/.env):

  npx -y bringup-mcp shops                 which shops have a key (never the key itself)
  npx -y bringup-mcp shops add digikey     add a key: asked for at a hidden prompt, checked with one lookup
  npx -y bringup-mcp shops add mouser
  npx -y bringup-mcp shops add nexar       Octopart's data, kept here at most 24 hours
  npx -y bringup-mcp shops price <part>    live price and stock at each shop you have a key for
  npx -y bringup-mcp shops test <shop>     one lookup of ${TEST_MPN} (one request against your quota)
  npx -y bringup-mcp shops remove <shop>   forget the key

With a key, parts sold there show that shop's live price and stock on this machine, named as the shop's. Their terms
don't allow keeping or sharing what the API answers, so these figures are not saved in the design or sent to Studio.`

export async function shopsCli(argv: string[], o: { home?: string; fetch?: typeof fetch; out?: (s: string) => void; secret?: (prompt: string) => Promise<string> } = {}): Promise<number> {
	const out = o.out ?? ((s: string) => console.log(s))
	const home = o.home ?? homedir()
	const [cmd, shopArg, ...rest] = argv
	// A key on the command line: never used or said back; it's in the shell's history now.
	if (argv.some((a) => goodKey(a) && /\d/.test(a) && a.length >= 20)) {
		out("That looks like a key: it's in your shell's history now. Revoke it at the distributor, make a new one, and run the command without the key: it asks for it at a hidden prompt. Nothing was saved.")
		return 2
	}
	if (!cmd || cmd === "list") {
		const names = savedNames(home)
		for (const [id, s] of Object.entries(SHOPS)) out(`${s.label.padEnd(8)} ${s.vars.every(([v]) => names.has(v)) ? "key set" : "no key"}   (${id})`)
		return 0
	}
	if (cmd === "--help" || cmd === "-h" || cmd === "help") return out(USAGE), 0
	const shop = SHOPS[shopArg?.toLowerCase() ?? ""]
	// `shops price <part number>`: every keyed shop's live answer, printed here and kept nowhere.
	if (cmd === "price") {
		const mpn = shopArg ?? ""
		if (!SHOP_MPN.test(mpn) || rest.length) return out(USAGE), 2
		const pricer = shopPricer(savedEnv(home), o.fetch, { cacheDir: join(home, ".bringup", "cache") })
		if (!pricer.shops.length) return out("No shop keys yet: npx -y bringup-mcp shops add digikey (or mouser)."), 1
		for (const p of await pricer.prices(mpn)) out(`${p.label.padEnd(8)} ${p.found ? `${p.priceUsd === null ? "price not stated" : `$${p.priceUsd}`}, ${p.stock === null ? "stock not stated" : `${p.stock} in stock`}${p.url ? `  ${p.url}` : ""}` : p.skipped === "no answer" ? "no answer from the shop (try later)" : p.skipped ? `not asked (${p.skipped})` : "not listed"}${p.note ? ` (${p.note})` : ""}  (from your ${p.label} API key, ${p.at})`)
		return 0
	}
	if (!["add", "test", "remove"].includes(cmd) || !shop || rest.length) return out(`${shopArg && !shop ? `"${shopArg}" isn't one of the shops.\n\n` : ""}${USAGE}`), 2
	const id = shopArg.toLowerCase()
	if (cmd === "remove") {
		try { saveEnv({}, home, shop.vars.map(([v]) => v)) } catch (e) { return out(`Nothing was changed: ${(e as Error).message}`), 1 }
		if (id === "nexar") wipeNexarCache(join(home, ".bringup", "cache"))
		return out(`${shop.label}'s key is removed from this machine.`), 0
	}
	if (cmd === "test") {
		const env = savedEnv(home)
		if (!shop.vars.every(([v]) => env[v])) return out(`No ${shop.label} key yet: npx -y bringup-mcp shops add ${id}`), 1
		const r = await checkShop(id, env, o.fetch)
		out(r === "ok" ? `${shop.label} answered: the key works.` : r === "rejected" ? `${shop.label} refused the key: add it again (npx -y bringup-mcp shops add ${id}).` : `Couldn't reach ${shop.label} (offline?): try again later.`)
		return r === "ok" ? 0 : 1
	}
	out(`Get it at ${shop.signup}.`)
	if (shop.terms) out(`The key is yours, under ${shop.label.split(" ")[0]}'s terms, which you accept with the shop: ${shop.terms}`)
	const values: Record<string, string> = {}
	for (const [v, what] of shop.vars) {
		const k = (await (o.secret ?? readSecret)(`${shop.label} ${what}: `)).trim()
		if (!goodKey(k)) return out(`That doesn't look like a ${what} (one line, no spaces). Nothing was saved; copy it again and rerun.`), 1
		values[v] = k
	}
	const checked = await checkShop(id, values, o.fetch)
	if (checked === "rejected") return out(`${shop.label} refused that key. Nothing was saved: check you copied all of it.`), 1
	let file: string
	try { file = saveEnv(values, home) } catch (e) { return out(`Nothing was saved: ${(e as Error).message}`), 1 }
	out(`${checked === "ok" ? "The key works." : `Couldn't reach ${shop.label} to check the key (offline?); saved anyway.`} Saved in ${file} (only you can read it). ${shop.rule}.`)
	return 0
}
