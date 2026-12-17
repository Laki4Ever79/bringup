import { fetchRefused, termsCleared } from "./shop-terms.ts"

// A request that may only land on a host whose terms allow an automated read (lead-6, 8 Dec 2026, R2, N1, N2):
// - the first URL is off the deny-list (fetchRefused); with allowListed it must also be on the allow-list (termsCleared):
//   lead-6's N1, ruled by lead-2 (8 Dec 2026) for the offer path only; the datasheet path stays deny-listed (the user's
//   "Allow, then read all"), reading an unread maker host gently and queueing it for a terms read (learn/docs.ts);
// - redirects are followed by hand, each hop through fetchRefused before it is requested (shops redirect to their own
//   CDNs, so later hops are deny-listed only);
// - with sameSite, a redirect may not leave the first URL's site: the robots file and pacing were taken for that site;
// - only http and https are ever requested.
// Used by the two paths that request a catalog or learned URL: the datasheet store (learn/docs.ts) and the offer check
// (tools/offers.ts).
export const MAX_HOPS = 5

export type Gated = { res: Response; url: string } | { refused: string; url: string }

export const NOT_READ_WHY = "its terms are not read yet (not on the allow-list)"

// The first URL's gate: why it may not be read, or null.
export const readRefused = (url: string): string | null => fetchRefused(url) ?? (termsCleared(url) ? null : NOT_READ_WHY)

// A host's site: its last two labels, or three under a short second-level label (shop.co.uk, not co.uk).
export const siteOf = (host: string): string => {
	const l = host.toLowerCase().replace(/\.$/, "").split(".")
	return l.slice(l.length >= 3 && l[l.length - 2].length <= 3 && l[l.length - 1].length === 2 ? -3 : -2).join(".")
}

export async function gatedFetch(f: typeof fetch, url: string, init: RequestInit = {}, opts: { sameSite?: boolean; allowListed?: boolean } = {}): Promise<Gated> {
	let at = url
	const first = opts.allowListed ? readRefused(url) : fetchRefused(url)
	if (first) return { refused: first, url }
	const site = siteOf(new URL(url).hostname)
	for (let hop = 0; hop <= MAX_HOPS; hop++) {
		const u = new URL(at)
		if (u.protocol !== "https:" && u.protocol !== "http:") return { refused: `not http(s): ${u.protocol}`, url: at }
		if (hop > 0) {
			const why = fetchRefused(at)
			if (why) return { refused: why, url: at }
			if (opts.sameSite && siteOf(u.hostname) !== site) return { refused: `another site than ${site}, whose robots file was the one read`, url: at }
		}
		const res = await f(at, { ...init, redirect: "manual" })
		const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null
		if (!next) return { res, url: at }
		at = new URL(next, at).toString()
	}
	return { refused: `more than ${MAX_HOPS} redirects`, url: at }
}
