import { termsForbid, UNREAD_WHY } from "./shop-terms.ts"
import { shopHost, UNREADABLE_SHOPS } from "./offers.ts"

// A source link to a host that now refuses automated reads (offers.ts UNREADABLE_SHOPS: a 403, a bot check, a robots.txt
// that never answers): what was cited from it was read before, and every surface that shows the link says so (lead-2,
// 9 Dec 2026, after datasheet.lcsc.com joined the list). Hosts listed for another reason (they publish no price) get none.
// hosts: the list, a test's own in place of the real one.
const REFUSES = /refuses automated reads|no automated reads/
export function sourceNote(url: string | null | undefined, hosts: Record<string, string> = UNREADABLE_SHOPS): string | null {
	if (!url || !/^https?:\/\//.test(url)) return null
	const host = shopHost(url)
	const why = hosts[host]
	return why && REFUSES.test(why) ? `read before ${host} refused automated reads: ${why}` : null
}
// A citation's where with that note, unless it already says it (the catalog's "before the host refused automated reads").
export function withSourceNote(where: string, url: string | null | undefined, hosts?: Record<string, string>): string {
	const note = sourceNote(url, hosts)
	return note && !/before the host refused automated reads/.test(where) ? `${where}; ${note}` : where
}

// A citation without a link (lead-6, 7 Dec 2026, on Samtec: "a rating is a fact about the part. Stating it and naming the
// document it came from copies nothing and links nothing"). Everywhere else a URL stays required (the catalog-wide test,
// test/catalog-held.test.ts). Three forms, each checkable without the URL:
//   a maker's document, named in full (its revision, date or sheet number), where its site's terms forbid a link:
//     "Samtec catalog F-226 (Rev 16JUN26), Specifications: '…'; read 3 Dec 2026 (no link: samtec.com's terms forbid one)"
//   a held site's own page, where that site is itself the source (the maker's product page, a shop's delivery page):
//     "E3D's page 'V6 All-Metal HotEnd', …; read 30 Nov 2026 (no link: e3d-online.com's terms forbid one)"
//   The read date says "recorded <date>" where only the commit that stored the figure dates it (lead-6, C4).
// A standard's number alone is memory with a label (lead-6, C2): a dimension "per ISO 4032, not read from the standard" is
// marked unsourced.
// A figure nobody can source without a held page is marked {unsourced: true} instead, its reason in `where`.

export const noLink = (host: string) => `(no link: ${host}'s terms ${termsForbid(`https://${host}/`) === UNREAD_WHY ? "not yet read" : "forbid one"})`

const TAIL = String.raw`; (?:read|recorded) \d{1,2} [A-Z][a-z]{2} \d{4} \(no link: ([a-z0-9-]+(?:\.[a-z0-9-]+)+)'s terms (?:forbid one|not yet read)\)$`
const DOCUMENT = new RegExp(String.raw`^\S.*\((?:Rev|dated|sheet) [^)]+\).*` + TAIL)
const PAGE = new RegExp(String.raw`^\S.*?'s page '[^']+'.*` + TAIL)

// A published standard named in full (lead-2, 8 Dec 2026: a chip case's size from its case-size standard, not a maker's
// page): the standard's own designation first, what it gives, and the read date. A standard has no link to give.
const STANDARD = new RegExp(String.raw`^(?:IPC|EIA|IEC|JEDEC|JIS)[- ][A-Z0-9][\w.-]*\b.*; (?:read|recorded) \d{1,2} [A-Z][a-z]{2} \d{4} \(a standard, named\)`)
export const standardCitation = (text: string | null | undefined): boolean => STANDARD.test(text ?? "")

// The held host a named citation gives, or null when the text isn't one in full form or its host isn't held.
export function namedCitationHost(text: string | null | undefined): string | null {
	const m = DOCUMENT.exec(text ?? "") ?? PAGE.exec(text ?? "")
	if (!m) return null
	return termsForbid(`https://${m[1]}/`) ? m[1] : null
}

// A figure's citation is in order: a URL not on a held site with where on it, a citation without a link in a full form,
// or marked unsourced with its reason (test/catalog-held.test.ts lists those by name).
export function citationOk(src: { url?: string; where?: string; unsourced?: boolean } | null | undefined): boolean {
	if (!src || typeof src.where !== "string" || !src.where) return false
	if (src.url) return termsForbid(src.url) === null
	return namedCitationHost(src.where) !== null || standardCitation(src.where) || (src.unsourced === true && /^unsourced/.test(src.where))
}
