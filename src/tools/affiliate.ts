// Affiliate tags on shop links (the user, 30 Nov 2026: "We should do affiliate links, right? We should get a cut", then
// "yes, add it to the backlog and build the tag field"; docs/backlog.md). The catalog keeps plain URLs; a link gets its
// shop's tag only when a parts list is shown, and only from the user's own settings file, so the public repo never holds
// an ID and a fork never earns on ours. Parts are chosen by fit before any link is attached: this file only rewrites a
// URL that was already picked, and never ranks anything.
//
// ~/.bringup/affiliate.json (env.ts bringupHome; empty or missing: no tags):
//   { "enabled": true, "hosts": { "amazon.com": { "tag": "yourid-20" }, "aliexpress.com": { "aff_fcid": "..." } } }
// Each host's entry is the query parameters its programme asks for; a host matches itself and its subdomains
// (www.amazon.com, de.aliexpress.com). An empty value is left off, so a shop with no ID yet gets a plain link.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { bringupHome } from "./env.ts"

export interface AffiliateTags {
	enabled: boolean
	hosts: Record<string, Record<string, string>>
}

export const NO_TAGS: AffiliateTags = { enabled: false, hosts: {} }

export function loadAffiliateTags(home = bringupHome()): AffiliateTags {
	const file = join(home, "affiliate.json")
	if (!existsSync(file)) return NO_TAGS
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<AffiliateTags>
		const hosts = raw.hosts && typeof raw.hosts === "object" ? raw.hosts : {}
		return { enabled: raw.enabled !== false, hosts: Object.fromEntries(Object.entries(hosts).filter(([, v]) => v && typeof v === "object")) }
	} catch {
		// A broken file never breaks a parts list: plain links.
		return NO_TAGS
	}
}

const hostMatches = (host: string, want: string) => host === want || host.endsWith(`.${want}`)

// The URL with its shop's tag, or as it was (no settings, switched off, another shop, no ID yet, not a URL).
export function tagged(url: string, tags: AffiliateTags = loadAffiliateTags()): string {
	if (!tags.enabled) return url
	let u: URL
	try {
		u = new URL(url)
	} catch {
		return url
	}
	const entry = Object.entries(tags.hosts).find(([h]) => hostMatches(u.hostname.toLowerCase(), h.toLowerCase()))?.[1]
	const params = Object.entries(entry ?? {}).filter(([, v]) => typeof v === "string" && v.trim() !== "")
	if (!params.length) return url
	for (const [k, v] of params) u.searchParams.set(k, v)
	return u.toString()
}

// A URL as a markdown link's target: "(", ")" and spaces percent-encoded, so a URL holding them (a shop path
// like ".../S2B-XH-A(LF)(SN)", lead-6 note d) can't end the link early or open text the reader filter never checked.
export const mdUrl = (url: string) => url.replace(/[() ]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : "%20"))

// A shop link as a reader of someone else's design gets it (S54): no query and no fragment, so no tag of any programme
// (the tags' names are in the owner's own settings, never known here). The catalog's buy links carry none of their own
// (test/affiliate.test.ts checks every catalog), so nothing else is lost. Not a URL: as it was.
export function untagged(url: string): string {
	try {
		const u = new URL(url)
		if (u.protocol !== "https:" && u.protocol !== "http:") return url
		u.search = ""
		u.hash = ""
		return u.toString()
	} catch {
		return url
	}
}
// Every markdown link's URL in a line, untagged.
export const untaggedMd = (line: string) => line.replace(/\]\((https?:\/\/[^)\s]+)\)/g, (_, u: string) => `](${untagged(u)})`)

// The line the programmes ask for, shown wherever a tagged link is (null when none is).
export const AFFILIATE_DISCLOSURE = "Some shop links here are affiliate links: we may earn a small commission, at no cost to you. Parts are chosen by fit, never by commission."
export const disclosureFor = (urls: (string | null | undefined)[], tags: AffiliateTags = loadAffiliateTags()): string | null =>
	urls.some((u) => !!u && tagged(u, tags) !== u) ? AFFILIATE_DISCLOSURE : null
