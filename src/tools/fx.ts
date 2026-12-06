// Exchange rates for pricing (BRI-141 audit PR5): the European Central Bank's daily reference rates, dated, read once a
// day in a live run (cached under .cache/fx/), else the dated table below. Every converted price is an estimate (a
// card or the shop converts at its own rate); the total names the rates' date and source.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export interface Rates {
	date: string // the reference rates' own date (ECB publishes on working days)
	source: "ECB" | "ECB (cached)" | "fallback table"
	usdPer: Record<string, number> // US dollars per unit of each currency
}

export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
const ROOT = resolve(import.meta.dirname, "../..")

// From ECB's reference rates of 3 Dec 2026 (EUR 1 = USD 1.0827, GBP 0.83400, PLN 4.4325, CHF 0.9187, ...): USD per unit.
export function usdPerFromEcb(perEur: Record<string, number>): Record<string, number> {
	const usd = perEur.USD
	const out: Record<string, number> = { USD: 1, EUR: Math.round(usd * 1e4) / 1e4 }
	for (const [c, r] of Object.entries(perEur)) if (c !== "USD" && r > 0) out[c] = Math.round((usd / r) * 1e4) / 1e4
	return out
}
const ECB_2026_12_03 = { USD: 1.0827, GBP: 0.834, PLN: 4.4325, CHF: 0.9187, CAD: 1.5439, AUD: 1.6363, JPY: 173.61, CNY: 7.2094, SEK: 11.2225, DKK: 7.4733, CZK: 24.331, NOK: 10.677, HUF: 369.48, RON: 5.342 }
export const FALLBACK_RATES: Rates = { date: "2026-12-03", source: "fallback table", usdPer: usdPerFromEcb(ECB_2026_12_03) }

// ECB's daily XML: <Cube time='YYYY-MM-DD'> holding <Cube currency='USD' rate='1.0827'/>, per euro.
export function parseEcb(xml: string): Rates | null {
	const date = /<Cube time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1]
	const perEur: Record<string, number> = {}
	for (const m of xml.matchAll(/<Cube currency=['"]([A-Z]{3})['"] rate=['"]([\d.]+)['"]/g)) perEur[m[1]] = Number(m[2])
	return date && perEur.USD ? { date, source: "ECB", usdPer: usdPerFromEcb(perEur) } : null
}

// Today's ECB rates: the cached copy for today, else one fetch, else the newest cached copy, else the fallback table.
// A network error never fails a run.
export async function ecbRates(opts: { fetch?: typeof fetch; now?: () => Date; cacheDir?: string } = {}): Promise<Rates> {
	const dir = opts.cacheDir ?? join(ROOT, ".cache", "fx")
	const today = (opts.now ?? (() => new Date()))().toISOString().slice(0, 10)
	const file = join(dir, `${today}.xml`)
	const cached = (f: string) => {
		try {
			return parseEcb(readFileSync(f, "utf8"))
		} catch {
			return null
		}
	}
	const hit = cached(file)
	if (hit) return { ...hit, source: "ECB (cached)" }
	try {
		const res = await (opts.fetch ?? fetch)(ECB_URL, { signal: AbortSignal.timeout(10_000) })
		const xml = res.ok ? await res.text() : ""
		const r = parseEcb(xml)
		if (r) {
			mkdirSync(dir, { recursive: true })
			writeFileSync(file, xml)
			return r
		}
	} catch {
		// offline: below
	}
	return FALLBACK_RATES
}

// The rates this process prices with: the fallback table until a live run sets today's (run.ts).
let current: Rates = FALLBACK_RATES
export const currentRates = (): Rates => current
export function setRates(r: Rates): void {
	current = r
}
