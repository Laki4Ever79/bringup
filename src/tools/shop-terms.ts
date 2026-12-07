// Shops Bringup doesn't use automatically: their links are dropped when the catalog loads (src/mechanics/catalog.ts
// loadMechCatalog), so no check, price, parts list or page touches the shop, and offers.ts never requests one; a part with no
// other shop is listed unpriced, saying why. The catalog file keeps the links and citations as provenance (never fetched),
// so a shop comes back by moving off these lists. Not the same as offers.ts UNREADABLE_SHOPS (shops that refuse or can't
// answer an automated read, whose links stay).
// The user, 7 Dec 2026 (relayed by lead-2, BRI-147 G3): "yes, go with option 1 for the 16 shops. We should stop using what
// we are forbidden to and we should start requesting access and contacting potential partners". The shops are lead-6's
// 6 Dec sweep (ops/oposum-studio-security-audit-2026-11-30.md, "FORBIDDEN BY A CLAUSE"), plus Bulk-Man 3D (7 Dec).
export const FORBID_WHY = "shop terms forbid automated use; access requested"
// The user's standing rule, unclear counts as no: a shop whose terms lead-6 hasn't read (or couldn't) is held the same way,
// and released when they are read (lead-2, 7 Dec 2026: Reichelt, goBILDA, ServoCity, Pololu, Kamami, KHK and SMB Bearings
// read as silent and released; Mouser's website is held, its API is the route).
export const UNREAD_WHY = "shop terms not yet read"
// Each entry is a site and its subdomains; "digikey.*" and "mouser.*" are every country site.
export const TERMS_FORBID_SHOPS: Record<string, string> = Object.fromEntries(
	[
		"ooznest.co.uk", "thepihut.com", "digikey.*", "e3d-online.com", "prusa3d.com", "matterhackers.com", "sainsmart.com",
		"franksfasteners.co.uk", "mcmaster.com", "mwcomponents.com", "artekit.eu", "elecrow.com", "rapidonline.com", "dfrobot.com",
		"jlcpcb.com", "jlcsearch.tscircuit.com", "bulkman3d.com",
	].map((h) => [h, FORBID_WHY]),
)
export const TERMS_UNREAD_SHOPS: Record<string, string> = Object.fromEntries(
	["mouser.*", "botland.store", "boltdepot.com", "openbuildspartstore.com", "ifuturetech.org"].map((h) => [h, UNREAD_WHY]),
)
const HELD: [RegExp, string][] = Object.entries({ ...TERMS_FORBID_SHOPS, ...TERMS_UNREAD_SHOPS }).map(([h, why]) => [
	new RegExp(`(^|\\.)${h.replace(/\./g, "\\.").replace("\\.*", "\\.[a-z.]+")}$`),
	why,
])

const host = (url: string): string => {
	try {
		return new URL(url).hostname.replace(/^www\./, "")
	} catch {
		return ""
	}
}
// Why Bringup doesn't use this link (its shop's terms forbid it, or aren't read yet); null: the shop is usable.
export const termsForbid = (url: string): string | null => {
	const h = host(url)
	return h ? (HELD.find(([re]) => re.test(h))?.[1] ?? null) : null
}
const LINK_IN_TEXT = /\s*\(?https?:\/\/[^\s),]+\)?/g

// Why each part lost every shop link, by mpn (filled as the catalog loads): the line's unpriced reason.
const withheld = new Map<string, string>()
export const withheldWhy = (mpn: string): string | null => withheld.get(mpn) ?? null

type Link = { url?: string; supplier?: string }
// A part's held links, kept on it out of sight (not enumerable: no page, JSON, line or total sees them), only to know that
// a shop sells it, so its missing price doesn't change the design (cnc/parts-list.ts rankCandidates, pickOptions; lead-2,
// 7 Dec 2026: parts are chosen by fit). Their prices and stock are never read (lead-6's G3 audit).
const HELD_BUY = "heldBuy"
export const everyListing = <L>(p: { buy?: L[] }): L[] => [...(p.buy ?? []), ...(((p as Record<string, unknown>)[HELD_BUY] as L[] | undefined) ?? [])]
// Drops held shops' links everywhere in a loaded catalog, in place: any object's buy list (alternatives included), and a
// link inside prose (a note naming another shop). A citation's source.url stays: provenance, shown, never fetched (lead-2,
// 7 Dec 2026, BRI-147 G3: "Citations ... stay as provenance, but no live fetch"; learn/docs.ts and offers.ts never fetch a
// held site).
export function dropForbiddenLinks<T>(cat: T): T {
	const walk = (x: unknown): void => {
		if (Array.isArray(x)) return x.forEach(walk)
		if (!x || typeof x !== "object") return
		const o = x as { buy?: Link[]; mpn?: string }
		if (Array.isArray(o.buy)) {
			const gone = o.buy.filter((b) => b.url && termsForbid(b.url))
			if (gone.length) {
				Object.defineProperty(o, HELD_BUY, { value: gone, enumerable: false, configurable: true })
				o.buy = o.buy.filter((b) => !(b.url && termsForbid(b.url)))
				if (!o.buy.length && o.mpn) withheld.set(o.mpn, `unpriced: ${termsForbid(gone[0].url!)} (${gone[0].supplier ?? host(gone[0].url!)}: no price read, no link), and the catalog has no other usable shop for it yet`)
			}
		}
		const u = x as Record<string, unknown>
		// A deep link inside prose (a note naming an alternative): the link goes, the words stay.
		for (const [k, v] of Object.entries(u)) if (typeof v === "string" && k !== "url") u[k] = v.replace(LINK_IN_TEXT, (m) => (termsForbid(m.trim().replace(/^\(|\)$/g, "")) ? "" : m))
		for (const v of Object.values(x)) walk(v)
	}
	walk(cat)
	return cat
}
