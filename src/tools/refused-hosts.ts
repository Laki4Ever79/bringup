// A shop that refuses a product page is not asked again in the same run (lead-6's review of the gentle reads, 8 Dec
// 2026: "when a product page (not robots) answers with a bot check or 403 ... Stop reading that host for the rest of the
// run after the first such answer, and say so on the line ("refused by the shop")"). Both live paths keep it here:
// gentle-get.ts (LCSC's pages, jlcsearch, the learner) and offers.ts (the shops' offer check).
// A run is a process here, so a long-lived hub would never ask again: the memory lasts RUN_MS, longer than any run
// (a mock rover takes about 6 min, a real run under an hour), and the shop is asked again after it. Keyed by fetch, as
// the page caches are, so an injected fetch never sees another one's refusals.
export const RUN_MS = 2 * 3600_000

const refused = new WeakMap<typeof fetch, Map<string, { at: number; why: string }>>()
const hostOf = (url: string): string => {
	try {
		return new URL(url).hostname.replace(/^www\./, "")
	} catch {
		return url
	}
}

// The words for a line whose shop refused earlier in the run, or null when it hasn't (or long enough ago).
export function hostRefused(f: typeof fetch, url: string, now: number): string | null {
	const h = hostOf(url)
	const r = refused.get(f)?.get(h)
	if (!r || now - r.at >= RUN_MS || now < r.at) return null
	return `refused by the shop earlier in this run (${r.why}, ${new Date(r.at).toISOString().slice(11, 16)} UTC), so not asked again`
}
export function noteRefused(f: typeof fetch, url: string, why: string, now: number): void {
	if (!refused.has(f)) refused.set(f, new Map())
	refused.get(f)!.set(hostOf(url), { at: now, why })
}

// A product page's answer that is a refusal: 401, 403 or 429, or a bot check served in place of the page (a challenge
// page's title; the page body is not searched, since product pages load captcha widgets for their forms). A 404 or a
// server error is not a refusal: another page of the shop may answer.
const BOT_TITLE = /<title>[^<]*(just a moment|attention required|access denied|checking your browser|are you a robot|security check|verify you are human|bot check)[^<]*<\/title>/i
export function refusalOf(status: number, html: string | null): string | null {
	if (status === 401 || status === 403 || status === 429) return `HTTP ${status}`
	if (html !== null && BOT_TITLE.test(html.slice(0, 20_000))) return `a bot check, HTTP ${status}`
	return null
}
