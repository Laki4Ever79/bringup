// Shops whose own terms forbid what Bringup does with a catalog link: reading its price or stock automatically, deep
// linking to a product page, or using its listings commercially without written consent. Their links are dropped when
// the catalog loads (src/mechanics/catalog.ts loadMechCatalog), so no check, price, parts list or page ever touches the
// shop: a part with no other shop is listed unpriced, saying why. Not the same as offers.ts UNREADABLE_SHOPS (shops
// that refuse or can't answer an automated read, whose links stay).
// The user, 5 Dec 2026 (relayed by lead-2), on Ooznest's terms: "Move to allowed shops (Recommended)".
export const TERMS_FORBID_SHOPS: Record<string, string> = {
	"ooznest.co.uk": "its terms forbid automated use (crawling, deep links and commercial use without written consent)",
}

const host = (url: string): string => {
	try {
		return new URL(url).hostname.replace(/^www\./, "")
	} catch {
		return ""
	}
}
export const termsForbid = (url: string): string | null => TERMS_FORBID_SHOPS[host(url)] ?? null
const LINK_IN_TEXT = new RegExp(`\\s*\\(?https?://(?:www\\.)?(?:${Object.keys(TERMS_FORBID_SHOPS).map((h) => h.replace(/\./g, "\\.")).join("|")})[^\\s),]*\\)?`, "g")

// Why each part lost every shop link, by mpn (filled as the catalog loads): the line's unpriced reason.
const withheld = new Map<string, string>()
export const withheldWhy = (mpn: string): string | null => withheld.get(mpn) ?? null

type Link = { url?: string; supplier?: string }
// Drops forbidden links everywhere in a loaded catalog, in place: any object's buy list (alternatives included), and any
// other url to such a shop (a citation's source.url: the citation keeps its "where" text, without the deep link).
export function dropForbiddenLinks<T>(cat: T): T {
	const walk = (x: unknown): void => {
		if (Array.isArray(x)) return x.forEach(walk)
		if (!x || typeof x !== "object") return
		const o = x as { buy?: Link[]; mpn?: string }
		if (Array.isArray(o.buy)) {
			const gone = o.buy.filter((b) => b.url && termsForbid(b.url))
			if (gone.length) {
				o.buy = o.buy.filter((b) => !(b.url && termsForbid(b.url)))
				if (!o.buy.length && o.mpn) withheld.set(o.mpn, `unpriced: ${gone[0].supplier ?? host(gone[0].url!)}'s terms forbid automated use (no price read, no link), and the catalog has no other shop for it yet`)
			}
		}
		const u = x as Record<string, unknown>
		if (typeof u.url === "string" && termsForbid(u.url)) delete u.url
		// A deep link inside prose (a note naming an alternative): the link goes, the words stay.
		for (const [k, v] of Object.entries(u)) if (typeof v === "string" && k !== "url") u[k] = v.replace(LINK_IN_TEXT, "")
		for (const v of Object.values(x)) walk(v)
	}
	walk(cat)
	return cat
}
