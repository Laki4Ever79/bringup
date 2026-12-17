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
		// lead-6, 7 Dec 2026: Avnet's legal notices bar scraping and deep links; Samtec's website terms bar any link without
		// its written consent (samtec.com and its subdomains, suddendocs.samtec.com included).
		"avnet.com", "samtec.com",
		// lead-6, 7 Dec 2026 (helper reads): their site terms bar links, deep links, copying or automated reads.
		"3dprintingcanada.com", "aifitlab.com", "mantech.co.za", "manuals.plus", "maritex.eu", "minebeamitsumi.com", "semitec-global.com",
		// Makers' own documentation (lead-3's reads, 8 Dec 2026): AOS's terms ("All links to the Site must be approved in writing
		// by AOS", except a text link to its home page); ROHM's ("we be contacted when linking"; "As a rule, the link should
		// point to the ROHM website home page"). Their datasheets are named without a link (src/tools/cite.ts).
		"aosmd.com", "rohm.com",
		// lead-6's verdicts, 8 Dec 2026: Raspberry Pi (its linking rules contradict themselves, and it bars commercial use,
		// mining and scraping), ST (no "linked to another URL" without written permission, no automated access), Diodes (its
		// robots file bars AI agents; terms unread), Samsung Electro-Mechanics (no use of its information "for profit-making
		// purposes"; lead-2 rules on figures from its component library).
		"raspberrypi.com", "st.com", "diodes.com", "samsungsem.com",
		// lead-6, 8 Dec 2026: Kramp held, read as forbidden: its sales terms (art. 11) bar passing on "any offers" without
		// written consent, and it is a dealer shop (account prices, ex VAT).
		"kramp.com",
	].map((h) => [h, FORBID_WHY]),
)
// Design-data sources held the same way (the user, 7 Dec 2026, relayed by lead-2: EasyEDA "Stop now, same rule"): EasyEDA's
// footprint API (LCSC/JLCPCB's) is never fetched; a learned part gets a KiCad library footprint or none, saying why.
export const FOOTPRINT_HELD_WHY = "footprint source not permitted yet (LCSC/EasyEDA asked)"
export const TERMS_HELD_SOURCES: Record<string, string> = { "easyeda.com": FOOTPRINT_HELD_WHY }
export const TERMS_UNREAD_SHOPS: Record<string, string> = Object.fromEntries(
	[
		"mouser.*", "botland.store", "boltdepot.com", "openbuildspartstore.com", "ifuturetech.org",
		// lead-6, 7 Dec 2026: the terms page didn't load for the reader (not worked around).
		"iso.org",
		"farnell.com", "tme.com", "core-electronics.com.au", "robotshop.com",
	].map((h) => [h, UNREAD_WHY]),
)
// The allow-list (lead-6's audit C1, 7 Dec 2026: "unclear counts as no"): a host the catalog may link, with the read that
// cleared it. Each entry is a site and its subdomains. A catalog host that is neither here nor held waits for a read
// (test/catalog-held.test.ts pins those by name until lead-6's verdicts and lead-2's ruling on makers' datasheet hosts).
export const TERMS_READ_OK: Record<string, string> = {
	"lcsc.com": "silent, low confidence (lead-6's sweeps, 6 and 7 Dec 2026)",
	"adafruit.com": "silent, read in full (lead-6, 7 Dec 2026)",
	"reichelt.com": "silent (lead-6, 7 Dec 2026)",
	"robotdigg.com": "silent, sales terms only (lead-6, 7 Dec 2026)",
	"accu.co.uk": "silent, but its server refuses automated readers: no automated reads (lead-6, 7 Dec 2026)",
	"pololu.com": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"gobilda.com": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"servocity.com": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"kamami.pl": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"khkgears.us": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"smbbearings.com": "read as silent (lead-6, 7 Dec 2026, test/shop-terms.test.ts)",
	"olimex.com": "silent (lead-6's sweep, 6 Dec 2026)",
	"omc-stepperonline.com": "silent (lead-6's sweep, 6 Dec 2026)",
	"gensace.de": "silent (lead-6's sweep, 6 Dec 2026)",
	// A maker's own documentation host, in the user's "allow, then read all" class (lead-2, 8 Dec 2026).
	"china-amass.com": "no terms page found, 8 Dec 2026 (robots.txt: Allow /; only a copyright line)",
	"aliseoperations.com": "silent (lead-6's sweep, 6 Dec 2026)",
	"fastenersuperstore.com": "silent (lead-6's sweep, 6 Dec 2026)",
	// lead-3's reads, 8 Dec 2026 (agent-mesh/out/terms-reads-2026-12-08), released by lead-2: sales terms only.
	"opencircuit.shop": "silent, consumer sales terms only (lead-3, 8 Dec 2026)",
	"mechatronics.com": "silent: /legal/ holds no terms of use, only a company note; its home-page footer links only Purchase Order and Sales Order terms (B2B, not read) and a privacy policy, no Terms of Use; if one appears, that page decides; sells through distributors, no web shop (lead-3, 8 Dec 2026; lead-6 accepted)",
	"berrybase.de": "silent, sales terms for consumers and businesses only (lead-3, 8 Dec 2026)",
	"exp-tech.de": "silent, sales terms only (lead-3, 8 Dec 2026); it sells to businesses only (its AGB exclude consumers, § 13 BGB), so its prices are not a hobby buyer's",
	"melopero.com": "silent (lead-6's sweep, 6 Dec 2026)",
	"3djake.com": "silent (lead-6's sweep, 6 Dec 2026)",
	"kjell.com": "silent, sale terms only (lead-6, 7 Dec 2026, helper read)",
	"hc-maschinentechnik.de": "silent, sale terms only (lead-6, 7 Dec 2026, helper read)",
	"123-3d.co.uk": "silent, sale terms only (lead-6, 7 Dec 2026, helper read)",
	"gotron.be": "silent, sale terms only (lead-6, 7 Dec 2026, helper read)",
	"bondtech.se": "silent, sale terms and imprint only (lead-6, 7 Dec 2026, helper read)",
	"feetechrc.com": "no terms of use published (lead-6, 7 Dec 2026, helper read)",
	"meanwell.com": "no terms of use published (lead-6, 7 Dec 2026, helper read)",
	// lead-6, 7 Dec 2026, on the non-maker hosts: "links only, no automated reads beyond one dated read per figure".
	"s3.amazonaws.com/www.motionusa.com": "silent: motionusa.com publishes no terms of use; this bucket only, never all of s3.amazonaws.com (lead-6, 7 Dec 2026, helper read)",
	"eurobot.org": "silent: legal notice is ownership and contact only (lead-6, 7 Dec 2026, helper read)",
	"energystar.gov": "not read; US government site (lead-6's judgement, 7 Dec 2026)",
	"reprap.org": "not read; no commercial site (lead-6's judgement, 7 Dec 2026)",
	"people.ece.cornell.edu": "not read; no commercial site, a course page: a weak source for a rating (lead-6's judgement, 7 Dec 2026)",
	"servodatabase.com": "no terms of use published; an aggregator, never the source where a maker's page exists (lead-6, 7 Dec 2026, helper read)",
	// Makers' own documentation hosts (the user, 8 Dec 2026, relayed by lead-2: "Allow, then read all"), each read once by
	// lead-3 on 8 Dec 2026.
	"espressif.com": "terms of use, 'Linking to Us': links allowed when fair, without implied endorsement, from a site owned by you",
	"nvidia.com": "terms of service: no clause against links or reads; it may end any link",
	"tente.com": "terms of use cover its CAD data only; a copyright line against reprinting; nothing on links",
	"wch-ic.com": "no terms page found",
	"radxa.com": "no terms page found",
	// lead-6's verdicts, 8 Dec 2026.
	"nxp.com": "terms of use: it 'encourages others to link to our URL'; no NXP mark as the link; content reuse personal and non-commercial only (link, don't copy) (lead-6)",
	"analog.com": "no site terms of use; the Legal page lists IP and sale terms, the copyright notice says nothing on links: silent (lead-6)",
	"sensirion.com": "no site terms of use under /legal-notice (privacy, tag disclaimer, cookies, sale terms): silent (lead-6)",
}
// Link only (lead-6, 8 Dec 2026): a plain text link is allowed, but nothing fetches the page, ever: not the learner, a live
// price or a datasheet read (fetchRefused). A figure from such a sheet comes from a copy an allowed host serves, or a
// person's read. TI's links are typed from a document number (ti.com/lit/ds/symlink/<part>.pdf), never gathered by browsing.
export const LINK_ONLY_WHY = "link only: its terms allow a link but no automated read"
export const TERMS_LINK_ONLY: Record<string, string> = {
	"ti.com": "terms of use §8 Linking: plain text links naming the site or Texas Instruments Incorporated, not resulting from automated gathering; robots and data mining barred (lead-6)",
	// lead-3's read, 9 Dec 2026 (robots.txt "Allow: /"; terms of use read 18:47 UTC, copy in agent-mesh/out/richtek-terms-2026-12-09):
	// silent on links to the site, as intel.com's (lead-6: link only); framing barred (k), any robot or automatic device to
	// retrieve, index, scrape or gather its content barred (m).
	"richtek.com": "terms of use: silent on links to the site; framing (k) and any robot, spider or automatic device to retrieve, index, scrape or gather its content (m) barred (lead-3, 9 Dec 2026, as intel.com)",
	"intel.com": "terms of use §4.1.14: nothing against links; automated searches, bots, link checkers and scraping need written permission (lead-6)",
	"asus.com": "its site notice bars data mining and robots; silent on links (lead-6)",
	"jst-mfg.com": "no terms or policy link on its English home page; its robots file unread: link only until it is read (lead-6)",
	"github.com": "links yes, a repo file read one at a time, never bulk (acceptable-use §4, §6, §9); copying follows the repo's licence (lead-6, 7 Dec 2026, helper read)",
	"ubuntu.com": "silent on links and automated access; copy nothing from it (lead-6, 7 Dec 2026, helper read)",
	// AliExpress: regional hosts and short links (a.aliexpress.com, s.click.aliexpress.com) are covered as subdomains.
	"aliexpress.com": "\"LINK ONLY, and nothing of the listing stored\": its terms (updated 26 Aug 2026, effective 26 Sep 2026) bar copying or re-publishing listings and systematic retrieval by robots, and its robots file disallows product paths for every agent; a bare link only, no title, price, seller or picture (lead-6, 8 Dec 2026)",
	"aliexpress.us": "\"LINK ONLY, and nothing of the listing stored\": its terms (updated 26 Aug 2026, effective 26 Sep 2026) bar copying or re-publishing listings and systematic retrieval by robots, and its robots file disallows product paths for every agent; a bare link only, no title, price, seller or picture (lead-6, 8 Dec 2026)",
	"pimoroni.com": "its terms of service bar spidering, crawling and scraping and exploiting any portion of the Service without written permission; its llms.txt lets agents read only with Web Bot Auth, which we don't do; nothing against a plain link (lead-6, 8 Dec 2026)",
	"aliexpress.ru": "\"LINK ONLY, and nothing of the listing stored\": its terms (updated 26 Aug 2026, effective 26 Sep 2026) bar copying or re-publishing listings and systematic retrieval by robots, and its robots file disallows product paths for every agent; a bare link only, no title, price, seller or picture (lead-6, 8 Dec 2026)",
}
// Makers' documentation hosts allowed now and still to be read (the user's "Allow, then read all", 8 Dec 2026): each one's
// links stay, and it leaves this list for TERMS_READ_OK, or for the held lists if its terms forbid links. Unclear ones wait
// for lead-6's verdict. test/catalog-held.test.ts counts this list down.
export const MAKER_DOCS_PENDING: Record<string, string> = {
	// Emptied by lead-6's verdicts, 8 Dec 2026.
}
// Whether a URL is on a maker's documentation host allowed while its terms wait for a read.
export const makerDocsPending = (url: string): boolean => {
	const h = host(url)
	return !!h && termsForbid(url) === null && Object.keys(MAKER_DOCS_PENDING).some((k) => h === k || h.endsWith(`.${k}`))
}
// An entry is a host and its subdomains, or a host with a path ("s3.amazonaws.com/www.motionusa.com": that bucket only).
const allowed = (url: string, h: string) =>
	[...Object.keys(TERMS_READ_OK), ...Object.keys(TERMS_LINK_ONLY)].some((k) => {
		const [kh, ...kp] = k.split("/")
		if (!(h === kh || h.endsWith(`.${kh}`))) return false
		if (!kp.length) return true
		const path = new URL(url).pathname
		return path === `/${kp.join("/")}` || path.startsWith(`/${kp.join("/")}/`)
	})
// Whether a URL's host has been read and found silent or allowing a link (false: held, or not yet read). A link-only host is
// cleared for a link, never for a read (fetchRefused).
export const termsCleared = (url: string): boolean => {
	const h = host(url)
	return !!h && termsForbid(url) === null && allowed(url, h)
}

const HELD: [RegExp, string][] = Object.entries({ ...TERMS_FORBID_SHOPS, ...TERMS_UNREAD_SHOPS, ...TERMS_HELD_SOURCES }).map(([h, why]) => [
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
const linkOnly = (url: string): boolean => {
	const h = host(url)
	return !!h && Object.keys(TERMS_LINK_ONLY).some((k) => !k.includes("/") && (h === k || h.endsWith(`.${k}`)))
}
// Why nothing may fetch this URL (held, or link only); null: an automated read may go ahead (gently, tools/robots.ts). The
// one gate for every path that requests a catalog or learned URL: learn/docs.ts (datasheets) and tools/offers.ts (prices).
export const fetchRefused = (url: string): string | null => termsForbid(url) ?? (linkOnly(url) ? LINK_ONLY_WHY : null)
// Why Bringup doesn't use this link (its shop's terms forbid it, or aren't read yet); null: the shop is usable.
export const termsForbid = (url: string): string | null => {
	const h = host(url)
	return h ? (HELD.find(([re]) => re.test(h))?.[1] ?? null) : null
}
const LINK_IN_TEXT = /\s*\(?https?:\/\/[^\s),]+\)?/g

// Why each part lost every shop link, by mpn (filled as the catalog loads): the line's unpriced reason.
const withheld = new Map<string, string>()
export const withheldWhy = (mpn: string): string | null => withheld.get(mpn) ?? null

// A held shop's listing carries heldHost in place of its URL (the catalog holds no link to a held site, lead-6, 7 Dec 2026).
type Link = { url?: string; heldHost?: string; supplier?: string }
const heldWhyOf = (b: Link): string | null => (b.url ? termsForbid(b.url) : b.heldHost ? termsForbid(`https://${b.heldHost}/`) : null)
// A part's held links, kept on it out of sight (not enumerable: no page, JSON, line or total sees them), only to know that
// a shop sells it, so its missing price doesn't change the design (cnc/parts-list.ts rankCandidates, pickOptions; lead-2,
// 7 Dec 2026: parts are chosen by fit). Their prices and stock are never read (lead-6's G3 audit).
const HELD_BUY = "heldBuy"
export const everyListing = <L>(p: { buy?: L[] }): L[] => [...(p.buy ?? []), ...(((p as Record<string, unknown>)[HELD_BUY] as L[] | undefined) ?? [])]
// Drops held shops' links everywhere in a loaded catalog, in place: any object's buy list (alternatives included), and a
// link inside prose (a note naming another shop). Since lead-6's sweep (7 Dec 2026) the catalog itself holds no held link
// (test/catalog-held.test.ts): a held listing keeps only its heldHost; this still guards learned or imported entries (lead-2,
// 7 Dec 2026, BRI-147 G3: "Citations ... stay as provenance, but no live fetch"; learn/docs.ts and offers.ts never fetch a
// held site).
export function dropForbiddenLinks<T>(cat: T): T {
	const walk = (x: unknown): void => {
		if (Array.isArray(x)) return x.forEach(walk)
		if (!x || typeof x !== "object") return
		const o = x as { buy?: Link[]; mpn?: string }
		if (Array.isArray(o.buy)) {
			const gone = o.buy.filter((b) => heldWhyOf(b))
			if (gone.length) {
				Object.defineProperty(o, HELD_BUY, { value: gone, enumerable: false, configurable: true })
				o.buy = o.buy.filter((b) => !heldWhyOf(b))
				if (!o.buy.length && o.mpn) withheld.set(o.mpn, `unpriced: ${heldWhyOf(gone[0])} (${gone[0].supplier ?? gone[0].heldHost ?? host(gone[0].url!)}: no price read, no link), and the catalog has no other usable shop for it yet`)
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
