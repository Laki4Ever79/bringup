import { gentleGet } from "../tools/gentle-get.ts"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import { usageRecord, type UsageRecord } from "../inference/usage.ts"
import { JLCSEARCH } from "../tools/parts-search.ts"
import { termsForbid } from "../tools/shop-terms.ts"
import { mpnKey } from "./catalog.ts"
import { BudgetExhausted, estimateUsd, type Budget } from "./budget.ts"
import type { DocStore } from "./docs.ts"
import { MODELS_LEARN } from "./reader.ts"
import type { LearnedDoc, Listing } from "./types.ts"

// Where a part can be bought, behind one interface: LCSC/JLCPCB (no key; what the board assembler stocks), DigiKey and
// Mouser (official APIs, with keys the user registers), and the manufacturer's own datasheet found by web search for
// parts no distributor API lists. The user, 12 Nov: "we should be able to take any part from digikey, or whatever
// provider".
export interface Distributor {
	name: string
	lookup(mpn: string): Promise<Listing | null>
}

const TIMEOUT_MS = 10_000

// Same part number: case-insensitive, ignoring an ordering suffix after "#" ("#PBF") or a trailing "-TR".
export function sameMpn(a: string, b: string): boolean {
	return mpnKey(a) === mpnKey(b)
}

// jlcsearch (the same index parts-search.ts uses): an MPN query; only an exact MPN counts, because its free-text
// ranking is loose. It has no datasheet link, so an LCSC part's datasheet comes from another listing or webFind.
export function lcsc(fetchImpl: typeof fetch): Distributor {
	return {
		name: "lcsc",
		async lookup(mpn) {
			// jlcsearch's terms forbid automated use (tools/shop-terms.ts, BRI-147 G3): never asked while they do.
			if (termsForbid(JLCSEARCH)) return null
			const got = await gentleGet(`${JLCSEARCH}/api/search?q=${encodeURIComponent(mpn)}&limit=10`, { fetch: fetchImpl, timeoutMs: TIMEOUT_MS, accept: "application/json" })
			if ("refused" in got || !got.res.ok) return null
			const res = got.res
			const body = (await res.json()) as { components?: { lcsc: number; mfr?: string; package?: string; description?: string; stock?: number | null; price?: number | null }[] }
			const hit = body.components?.find((c) => c.mfr && sameMpn(c.mfr, mpn))
			if (!hit) return null
			return {
				distributor: "lcsc",
				mpn: hit.mfr!,
				sku: `C${hit.lcsc}`,
				stock: typeof hit.stock === "number" ? hit.stock : null,
				priceUsd: typeof hit.price === "number" ? hit.price : null,
				assemblerStocked: true,
				productUrl: `https://www.lcsc.com/product-detail/C${hit.lcsc}.html`,
				...(hit.package ? { package: hit.package } : {}),
				...(hit.description ? { description: hit.description } : {}),
			}
		},
	}
}

// DigiKey Product Information v4 (developer.digikey.com): a client-credentials token, then product details by part
// number. Endpoint and field names as documented there; not yet exercised against the live API (needs the user's
// keys). DIGIKEY_CLIENT_ID and DIGIKEY_CLIENT_SECRET.
export function digikey(env: Record<string, string | undefined>, fetchImpl: typeof fetch): Distributor | null {
	const id = env.DIGIKEY_CLIENT_ID?.trim()
	const secret = env.DIGIKEY_CLIENT_SECRET?.trim()
	if (!id || !secret) return null
	let token: { value: string; until: number } | null = null
	const auth = async () => {
		if (token && token.until > Date.now()) return token.value
		const res = await fetchImpl("https://api.digikey.com/v1/oauth2/token", {
			method: "POST",
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials" }).toString(),
		})
		const b = (await res.json()) as { access_token?: string; expires_in?: number }
		if (!res.ok || !b.access_token) throw new Error(`digikey token: HTTP ${res.status}`)
		token = { value: b.access_token, until: Date.now() + Math.max(60, (b.expires_in ?? 600) - 60) * 1000 }
		return token.value
	}
	return {
		name: "digikey",
		async lookup(mpn) {
			const res = await fetchImpl(`https://api.digikey.com/products/v4/search/${encodeURIComponent(mpn)}/productdetails`, {
				signal: AbortSignal.timeout(TIMEOUT_MS),
				headers: { authorization: `Bearer ${await auth()}`, "X-DIGIKEY-Client-Id": id },
			})
			// Not found is null; any other failure is no answer, never "not listed" (lead-6, F1).
			if (res.status === 404) return null
			if (!res.ok) throw new Error(`digikey: HTTP ${res.status}`)
			const p = ((await res.json()) as { Product?: { ManufacturerProductNumber?: string; Manufacturer?: { Name?: string }; QuantityAvailable?: number; UnitPrice?: number; DatasheetUrl?: string; PhotoUrl?: string; ProductUrl?: string } }).Product
			if (!p?.ManufacturerProductNumber || !sameMpn(p.ManufacturerProductNumber, mpn)) return null
			return {
				distributor: "digikey",
				mpn: p.ManufacturerProductNumber,
				manufacturer: p.Manufacturer?.Name,
				stock: typeof p.QuantityAvailable === "number" ? p.QuantityAvailable : null,
				priceUsd: typeof p.UnitPrice === "number" ? p.UnitPrice : null,
				assemblerStocked: false,
				datasheetUrl: p.DatasheetUrl?.replace(/^\/\//, "https://"),
				photoUrl: p.PhotoUrl,
				productUrl: p.ProductUrl,
			}
		},
	}
}

// Mouser Search API v1, part-number search (mouser.com/api-search). Field names as documented there; not yet
// exercised against the live API (needs the user's key). MOUSER_API_KEY.
export function mouser(env: Record<string, string | undefined>, fetchImpl: typeof fetch): Distributor | null {
	const key = env.MOUSER_API_KEY?.trim()
	if (!key) return null
	return {
		name: "mouser",
		async lookup(mpn) {
			const res = await fetchImpl(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(key)}`, {
				method: "POST",
				signal: AbortSignal.timeout(TIMEOUT_MS),
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ SearchByPartRequest: { mouserPartNumber: mpn, partSearchOptions: "Exact" } }),
			})
			if (!res.ok) throw new Error(`mouser: HTTP ${res.status}`)
			type Part = { ManufacturerPartNumber?: string; Manufacturer?: string; MouserPartNumber?: string; AvailabilityInStock?: string; PriceBreaks?: { Quantity?: number; Price?: string }[]; DataSheetUrl?: string; ImagePath?: string; ProductDetailUrl?: string }
			const body = (await res.json()) as { Errors?: { Message?: string }[]; SearchResults?: { Parts?: Part[] } }
			// Mouser answers a refused key or a spent quota with 200 and an Errors list.
			// The shop's own error text is never carried (lead-6): it only decides "no answer".
			if (body.Errors?.length) throw new Error("mouser: error answer")
			const parts = body.SearchResults?.Parts ?? []
			const p = parts.find((x) => x.ManufacturerPartNumber && sameMpn(x.ManufacturerPartNumber, mpn))
			if (!p) return null
			const price = Number((p.PriceBreaks?.[0]?.Price ?? "").replace(/[^0-9.,]/g, "").replace(",", "."))
			const stock = Number((p.AvailabilityInStock ?? "").replace(/\D/g, ""))
			return {
				distributor: "mouser",
				mpn: p.ManufacturerPartNumber!,
				manufacturer: p.Manufacturer,
				sku: p.MouserPartNumber,
				stock: p.AvailabilityInStock ? stock : null,
				priceUsd: Number.isFinite(price) && price > 0 ? price : null,
				assemblerStocked: false,
				datasheetUrl: p.DataSheetUrl || undefined,
				photoUrl: p.ImagePath || undefined,
				productUrl: p.ProductDetailUrl || undefined,
			}
		},
	}
}

// Nexar (Octopart's supply API), with the user's own key: NEXAR_CLIENT_ID and NEXAR_CLIENT_SECRET (an app at
// portal.nexar.com with the Supply scope). Its terms (nexar.com/api/legal): §1.4 link each part to its Octopart page;
// §1.2(vi) keep nothing longer than 24 hours; §1.6 no historical trends. So: the Octopart link is the listing's link,
// and one answer per part is cached on this machine (~/.bringup/cache/nexar.json, only the user can read it) for less
// than a day, which also spares the user's monthly part quota. Not yet exercised against the live API (needs a key).
export const NEXAR_CACHE_MS = 23 * 3600 * 1000
// Removing the key erases what was kept under it (§9.2).
export const wipeNexarCache = (cacheDir: string) => rmSync(join(cacheDir, "nexar.json"), { force: true })
const NEXAR_QUERY = `query ($q: String!) { supSearchMpn(q: $q, limit: 3) { results { part { mpn manufacturer { name } octopartUrl
  sellers(authorizedOnly: true) { company { name } offers { inventoryLevel prices { quantity price currency } } } } } } }`
type NexarPart = { mpn?: string; manufacturer?: { name?: string }; octopartUrl?: string; sellers?: { company?: { name?: string }; offers?: { inventoryLevel?: number; prices?: { quantity?: number; price?: number; currency?: string }[] }[] }[] }
type Entries = Record<string, { at: number; listing: Listing | null }>
// The cache belongs to one Nexar app (its client id, hashed): another key's licence doesn't cover it (lead-6).
type Cached = { client: string; parts: Entries }

export function nexar(env: Record<string, string | undefined>, fetchImpl: typeof fetch, o: { cacheDir?: string; now?: () => number } = {}): (Distributor & { readAt(mpn: string): number | null }) | null {
	const id = env.NEXAR_CLIENT_ID?.trim()
	const secret = env.NEXAR_CLIENT_SECRET?.trim()
	if (!id || !secret) return null
	const now = o.now ?? Date.now
	const file = o.cacheDir ? join(o.cacheDir, "nexar.json") : null
	const client = createHash("sha256").update(id).digest("hex").slice(0, 16)
	const fresh = (e: Entries): Entries => Object.fromEntries(Object.entries(e).filter(([, v]) => now() - v.at < NEXAR_CACHE_MS))
	const save = (e: Entries) => {
		if (!file) return
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
		writeFileSync(file, JSON.stringify({ client, parts: fresh(e) } satisfies Cached), { mode: 0o600 })
		chmodSync(file, 0o600)
	}
	// Expiry is physical (§1.2(vi), lead-6 F2): whatever load drops is rewritten off the disk at once, and every start
	// (hub, `shops price`) loads once. A cache this tool isn't running to prune can't be helped by its code.
	const load = (): Entries => {
		if (!file || !existsSync(file)) return {}
		let c: Partial<Cached> = {}
		try { c = JSON.parse(readFileSync(file, "utf8")) as Cached } catch { /* unreadable: replaced below */ }
		const all = c.client === client && c.parts && typeof c.parts === "object" ? c.parts : {}
		const kept = fresh(all)
		if (c.client !== client || Object.keys(kept).length !== Object.keys(all).length) save(kept)
		return kept
	}
	load()
	let token: { value: string; until: number } | null = null
	const auth = async () => {
		if (token && token.until > Date.now()) return token.value
		const res = await fetchImpl("https://identity.nexar.com/connect/token", {
			method: "POST",
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials", scope: "supply.domain" }).toString(),
		})
		const b = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
		if (!res.ok || !b.access_token) throw new Error(`nexar token: HTTP ${res.status}`)
		token = { value: b.access_token, until: Date.now() + Math.max(60, (b.expires_in ?? 3600) - 60) * 1000 }
		return token.value
	}
	const key = (mpn: string) => mpn.toUpperCase()
	return {
		name: "nexar",
		readAt: (mpn) => load()[key(mpn)]?.at ?? null,
		async lookup(mpn) {
			const cache = load()
			const hit = cache[key(mpn)]
			if (hit) return hit.listing
			const res = await fetchImpl("https://api.nexar.com/graphql", {
				method: "POST",
				signal: AbortSignal.timeout(TIMEOUT_MS),
				headers: { "content-type": "application/json", authorization: `Bearer ${await auth()}` },
				body: JSON.stringify({ query: NEXAR_QUERY, variables: { q: mpn } }),
			})
			if (!res.ok) throw new Error(`nexar: HTTP ${res.status}`)
			// GraphQL answers 200 with an errors list for a spent quota, a bad scope or a bad query: that is no answer, not
			// "not listed", and nothing is cached (lead-6 F1).
			const body = (await res.json().catch(() => ({}))) as { errors?: { message?: string }[]; data?: { supSearchMpn?: { results?: { part?: NexarPart }[] } } }
			// The shop's own error text is never carried (lead-6): it only decides "no answer".
			if (body.errors?.length || !body.data?.supSearchMpn) throw new Error("nexar: error answer")
			const results = body.data.supSearchMpn.results ?? []
			const p = results.map((r) => r.part).find((x): x is NexarPart => Boolean(x?.mpn && sameMpn(x.mpn, mpn)))
			let listing: Listing | null = null
			if (p) {
				const offers = (p.sellers ?? []).flatMap((s) => s.offers ?? [])
				// The one-off price in US dollars: the lowest quantity-1 USD break across sellers (other currencies aren't
				// converted here). Stock: all sellers' together.
				const ones = offers.flatMap((f) => (f.prices ?? []).filter((x) => x.quantity === 1 && x.currency === "USD" && typeof x.price === "number").map((x) => x.price!))
				const stocks = offers.map((f) => f.inventoryLevel).filter((n): n is number => typeof n === "number" && n >= 0)
				listing = {
					distributor: "nexar",
					mpn: p.mpn!,
					manufacturer: p.manufacturer?.name,
					stock: stocks.length ? stocks.reduce((a, b) => a + b, 0) : null,
					priceUsd: ones.length ? Math.min(...ones) : null,
					assemblerStocked: false,
					// Every line showing Nexar data links to Octopart (§1.4): the part's page, else its Octopart search.
					productUrl: p.octopartUrl?.startsWith("https://octopart.com/") ? p.octopartUrl : `https://octopart.com/search?q=${encodeURIComponent(p.mpn!)}`,
					// No datasheet or image links: nothing of Nexar's is re-hosted or passed on.
				}
			}
			cache[key(mpn)] = { at: now(), listing }
			save(cache)
			return listing
		},
	}
}

// Distributors reached with the user's own API key. Their terms forbid keeping what they answer: DigiKey's API User
// Agreement §5.1(e) ("use the API ... to update or create your own database of information") and §3.2(iv) (no disclosure
// to third parties); Mouser's Search API terms (no storing or caching, lead-6's read, BRI-148 C7); Nexar's §1.2(vi) (not
// beyond 24 hours). So a learned part keeps none of their listings: they may inform this run, live, on this machine only.
export const KEYED_DISTRIBUTORS: ReadonlySet<string> = new Set(["digikey", "mouser", "nexar"])
export const keepableListing = (l: Listing): boolean => !KEYED_DISTRIBUTORS.has(l.distributor)

// The learner's distributors: only those whose answers we may keep and pass on. A keyed API (DigiKey, Mouser) is never
// one: its answer would reach the AI model's context (a third party) and the run's event log and transcript (run files),
// and fill learned fields (lead-6, K1). The user's keys price parts live on their own machine only (src/setup/shops.ts).
export function distributorsFrom(_env: Record<string, string | undefined>, fetchImpl: typeof fetch): Distributor[] {
	return [lcsc(fetchImpl)]
}

// Every distributor that answers; one that fails or times out just isn't in the list.
export async function findListings(mpn: string, ds: Distributor[]): Promise<Listing[]> {
	const all = await Promise.all(ds.map((d) => d.lookup(mpn).catch(() => null)))
	return all.filter((l): l is Listing => l !== null)
}

// Does a document name this part? Datasheets name the base part ("TPA2005D1") and list the orderable numbers
// ("TPA2005D1DGN") only in an ordering table, if at all: a word that is the MPN, or a long enough start of it (at
// least 6 characters and 60% of it), counts.
// Does a document name the part? Its whole text (the ordering table is usually near the end); local, so free.
export async function docNamesPart(mpn: string, doc: LearnedDoc, store: DocStore): Promise<boolean> {
	let text = ""
	for (let p = 1; p <= Math.min(60, doc.pages); p++) text += `${await store.textIn(doc, p)}\n`
	return namesPart(mpn, text)
}

export function namesPart(mpn: string, text: string): boolean {
	const want = mpnKey(mpn)
	const min = Math.max(6, Math.ceil(want.length * 0.6))
	for (const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9+._/-]*[A-Za-z0-9+]/g)) {
		const t = mpnKey(m[0])
		if (t === want || (t.length >= min && want.startsWith(t))) return true
	}
	return false
}

// OpenAI's web search tool is billed per search on top of tokens: an estimate, charged to the budget with every call.
export const SEARCH_FEE_USD = 0.01

export interface WebFindDeps {
	env: Record<string, string | undefined>
	fetchImpl: typeof fetch
	budget: Budget
	store: DocStore
	onUsage: (r: UsageRecord) => void
}

// The manufacturer's datasheet for exactly this MPN, found by a model with web search. A link counts only when the
// PDF behind it names the MPN in its first pages' text: the model's say-so is not enough.
// null: no key, nothing found; { missed }: what the search came back with when no link worked, for the reason shown.
export async function webFind(mpn: string, deps: WebFindDeps): Promise<Listing | { missed: string } | null> {
	const model = MODELS_LEARN.cheap
	const est = estimateUsd(model, 0, 800) + SEARCH_FEE_USD
	if (!deps.env.OPENAI_API_KEY) return null
	if (!deps.budget.reserve(est)) throw new BudgetExhausted(deps.budget.spent, deps.budget.cap)
	let text = ""
	let usd: number | null = null
	try {
		const res = await deps.fetchImpl("https://api.openai.com/v1/responses", {
			method: "POST",
			signal: AbortSignal.timeout(120_000),
			headers: { "content-type": "application/json", authorization: `Bearer ${deps.env.OPENAI_API_KEY}` },
			body: JSON.stringify({
				model,
				tools: [{ type: "web_search" }],
				max_output_tokens: 800,
				input: `Find the official datasheet PDF for the electronic part with manufacturer part number "${mpn}". Prefer the manufacturer's own site. Answer with the direct PDF URLs only, one per line, best first.`,
			}),
		})
		const body = (await res.json()) as { output_text?: string; output?: { content?: { text?: string }[] }[]; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } }
		const record = usageRecord(model, "part-learner", body.usage?.input_tokens, body.usage?.input_tokens_details?.cached_tokens, body.usage?.output_tokens)
		deps.onUsage(record)
		usd = record.usd === null ? null : record.usd + SEARCH_FEE_USD
		if (!res.ok) return null
		text = body.output_text ?? (body.output ?? []).flatMap((o) => o.content ?? []).map((c) => c.text ?? "").join("\n")
	} finally {
		deps.budget.settle(est, usd)
	}
	const urls = [...new Set(text.match(/https?:\/\/[^\s<>()"']+?\.pdf\b[^\s<>()"']*/gi) ?? [])].slice(0, 3)
	if (!urls.length) return { missed: "no PDF links" }
	let notPdf = 0
	for (const url of urls) {
		const doc = await deps.store.fetch(url, "datasheet")
		if ("error" in doc) {
			notPdf++
			continue
		}
		if (await docNamesPart(mpn, doc, deps.store)) return { distributor: "manufacturer", mpn, stock: null, priceUsd: null, assemblerStocked: false, datasheetUrl: url }
	}
	return { missed: `${urls.length} link${urls.length === 1 ? "" : "s"}${notPdf ? `, ${notPdf} not a readable PDF` : ""}${urls.length - notPdf ? `, ${urls.length - notPdf} not naming the part` : ""}` }
}
