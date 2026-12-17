// Live price and stock from the user's own distributor keys (`bringup-mcp shops`), for the local hub's "where to buy"
// panel only. Their terms keep the answer on this machine (src/learn/distributors.ts KEYED_DISTRIBUTORS): looked up when
// the user opens a part, shown to them with its source and time, never cached, stored, put in the design or a run's
// files, given to an agent or sent to Studio. Each shop's requests are spaced (DigiKey suspends an account for ten
// minutes when its per-second limit is passed; lead-6, K4).
import { join } from "node:path"
import { digikey, mouser, nexar, type Distributor } from "../learn/distributors.ts"
import { bringupHome } from "../tools/env.ts"
import { SHOPS } from "./shops.ts"

export interface ShopPrice {
	shop: string
	label: string
	found: boolean
	// Not asked: too many lookups waiting, or today's cap reached; or asked and the shop didn't answer (an error, a spent
	// quota): never shown as "not listed".
	skipped?: "busy" | "daily cap" | "no answer"
	// How to read the figures, when it isn't one seller's offer (Nexar: across sellers).
	note?: string
	priceUsd: number | null
	stock: number | null
	url: string | null
	// When the distributor answered (ISO time).
	at: string
}

export interface ShopPricer {
	shops: string[]
	prices(mpn: string): Promise<ShopPrice[]>
}

// A part number as the page sends it: letters, digits and the few marks part numbers use.
export const SHOP_MPN = /^[A-Za-z0-9][A-Za-z0-9.+#/_-]{0,63}$/

// Caps on what callers can spend of the user's own quota (lead-6, P2): at most MAX_WAITING lookups queued per shop, and
// DAILY_CAP lookups per shop per day (UTC), well under the shops' own daily limits (DigiKey and Mouser: 1,000 a day).
export const MAX_WAITING = 4
export const DAILY_CAP = 200

export function shopPricer(env: Record<string, string | undefined>, f: typeof fetch = fetch, o: { gapMs?: number; now?: () => Date; sleep?: (ms: number) => Promise<void>; maxWaiting?: number; dailyCap?: number; cacheDir?: string } = {}): ShopPricer {
	const gap = o.gapMs ?? 1000
	const maxWaiting = o.maxWaiting ?? MAX_WAITING, dailyCap = o.dailyCap ?? DAILY_CAP
	const waiting = new Map<string, number>()
	const used = new Map<string, { day: string; n: number }>()
	const now = o.now ?? (() => new Date())
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
	// Nexar's answers are cached under 24 h (its terms allow that; DigiKey's and Mouser's don't allow any).
	const nx = nexar(env, f, { cacheDir: o.cacheDir ?? join(bringupHome(), "cache"), now: () => now().getTime() })
	const ds = [digikey(env, f), mouser(env, f), nx].filter((d): d is Distributor => d !== null)
	// One queue per shop: each request starts at least `gap` after the one before it.
	const queue = new Map<string, Promise<unknown>>()
	const last = new Map<string, number>()
	const paced = <T>(shop: string, job: () => Promise<T>): Promise<T> => {
		const day = now().toISOString().slice(0, 10)
		const u = used.get(shop)?.day === day ? used.get(shop)! : { day, n: 0 }
		if ((waiting.get(shop) ?? 0) >= maxWaiting) return Promise.reject(new Error("busy"))
		if (u.n >= dailyCap) return Promise.reject(new Error("daily cap"))
		used.set(shop, { day, n: u.n + 1 })
		waiting.set(shop, (waiting.get(shop) ?? 0) + 1)
		const run = (queue.get(shop) ?? Promise.resolve()).catch(() => {}).then(async () => {
			const wait = (last.get(shop) ?? -Infinity) + gap - now().getTime()
			if (wait > 0) await sleep(wait)
			last.set(shop, now().getTime())
			return job()
		}).finally(() => waiting.set(shop, (waiting.get(shop) ?? 1) - 1))
		queue.set(shop, run)
		return run
	}
	return {
		shops: ds.map((d) => d.name),
		async prices(mpn) {
			if (!SHOP_MPN.test(mpn)) return []
			return Promise.all(ds.map(async (d) => {
				let skipped: ShopPrice["skipped"]
				const l = await paced(d.name, () => d.lookup(mpn)).catch((e: Error) => ((skipped = e.message === "busy" || e.message === "daily cap" ? e.message : "no answer"), null))
				return { ...(skipped ? { skipped } : {}), ...(d === nx ? { note: "lowest authorised seller's price, stock across sellers" } : {}), shop: d.name, label: SHOPS[d.name]?.label ?? d.name, found: Boolean(l), priceUsd: l?.priceUsd ?? null, stock: l?.stock ?? null, url: l?.productUrl ?? null, at: (d === nx && nx.readAt(mpn) !== null ? new Date(nx.readAt(mpn)!) : now()).toISOString() }
			}))
		},
	}
}
