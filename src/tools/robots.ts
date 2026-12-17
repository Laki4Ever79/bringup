import { DEFAULT_PRODUCT, OLD_PRODUCT } from "../brand/names.js"
// Reading a shop's pages gently: robots.txt always obeyed, one read per part at a human pace, never a bulk crawl.
// The user, 6 Dec 2026 (relayed by lead-2), on shops whose terms are silent about automated use: "Allowed, gently
// (Recommended)". lead-6's rule for the robots answer: a robots.txt that isn't a robots file (an HTML page, a bot check,
// a 403 or any other refusal) means unknown, so no automated reads; a plain 404 (or 410) means the shop sets no rules.

// Who we are, honestly (lead-6 G1): our own token and a page saying what the check does and how a shop opts out. No
// browser disguise; a shop that refuses it is reported "not checked".
// The token is the product's fixed name (src/brand/names: DEFAULT_PRODUCT, not the white-label override), so a shop's
// opt-out keeps matching; rules a shop wrote for the old name are still obeyed (OLD_BOT_TOKEN).
export const BOT_TOKEN = `${DEFAULT_PRODUCT}-parts-check`
export const OLD_BOT_TOKEN = `${OLD_PRODUCT}-parts-check`
// The info page is our own address, which redirects to Studio's docs page (cloud/Caddyfile), so the link a shop sees
// stays the same if the page moves.
export const BOT_INFO_URL = "https://oposum.dev/parts-check"
export const USER_AGENT = `${BOT_TOKEN}/1.0 (+${BOT_INFO_URL})`
// The least time between two reads of one shop: a person opening product pages, not a crawler. A robots.txt
// Crawl-delay above it wins.
export const PACE_MS = 3_000

export type RobotsRules = { kind: "rules"; groups: { agents: string[]; allow: string[]; disallow: string[]; delayS: number | null }[] } | { kind: "none" } | { kind: "unknown"; why: string }

// Whether a body is a robots file: only blank lines, comments and field: value lines.
const ROBOTS_LINE = /^\s*(#.*)?$|^\s*[A-Za-z-]+\s*:/
export function parseRobots(body: string): RobotsRules {
	const groups: Extract<RobotsRules, { kind: "rules" }>["groups"] = []
	let current: (typeof groups)[number] | null = null
	let lastWasAgent = false
	for (const raw of body.split(/\r?\n/)) {
		const line = raw.replace(/#.*/, "").trim()
		if (!line) continue
		const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line)
		if (!m) continue
		const field = m[1].toLowerCase()
		const value = m[2].trim()
		if (field === "user-agent") {
			if (!current || !lastWasAgent) {
				current = { agents: [], allow: [], disallow: [], delayS: null }
				groups.push(current)
			}
			current.agents.push(value.toLowerCase())
			lastWasAgent = true
			continue
		}
		lastWasAgent = false
		if (!current) continue
		if (field === "allow" && value) current.allow.push(value)
		if (field === "disallow" && value) current.disallow.push(value)
		if (field === "crawl-delay" && Number.isFinite(Number(value))) current.delayS = Number(value)
	}
	return { kind: "rules", groups }
}

// What a robots.txt request's answer means (lead-6's rule).
export function classifyRobots(status: number, contentType: string, body: string): RobotsRules {
	if (status === 404 || status === 410) return { kind: "none" }
	if (status < 200 || status >= 300) return { kind: "unknown", why: `its robots.txt answered HTTP ${status}` }
	if (/html/i.test(contentType) || /<html|<!doctype|<body/i.test(body.slice(0, 2000))) return { kind: "unknown", why: "its robots.txt answered with a web page (a bot check?), not a robots file" }
	if (!body.split(/\r?\n/).every((l) => ROBOTS_LINE.test(l))) return { kind: "unknown", why: "its robots.txt isn't a robots file" }
	return parseRobots(body)
}

// The rules that apply to us (lead-6 G5): every group naming our token exactly, merged; else every "*" group, merged.
function groupFor(r: Extract<RobotsRules, { kind: "rules" }>) {
	const merge = (gs: typeof r.groups) => (gs.length ? { agents: gs.flatMap((g) => g.agents), allow: gs.flatMap((g) => g.allow), disallow: gs.flatMap((g) => g.disallow), delayS: gs.reduce<number | null>((d, g) => (g.delayS === null ? d : Math.max(d ?? 0, g.delayS)), null) } : null)
	return merge(r.groups.filter((g) => g.agents.includes(BOT_TOKEN.toLowerCase()) || g.agents.includes(OLD_BOT_TOKEN.toLowerCase()))) ?? merge(r.groups.filter((g) => g.agents.includes("*")))
}

// A robots path pattern ("*" any run, a trailing "$" the end) against a path with its query. ignoreCase: a Disallow is
// matched whatever the case (lead-2, 8 Dec 2026: "when in doubt we read less"), since many servers treat /Upload and
// /upload as one page (Mean Well's "Disallow: /upload" over its /Upload/PDF/ sheets); an Allow stays exact, so a
// lower-case Allow never opens an upper-case path RFC 9309 would keep closed.
function matches(pattern: string, path: string, ignoreCase = false): boolean {
	const end = pattern.endsWith("$")
	const body = (end ? pattern.slice(0, -1) : pattern).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")
	return new RegExp(`^${body}${end ? "$" : ""}`, ignoreCase ? "i" : "").test(path)
}

// Whether a URL may be read, and the pace for its shop. The longest matching rule wins; Allow wins a tie.
export function robotsVerdict(r: RobotsRules, url: string): { allowed: boolean; why: string; delayMs: number } {
	if (r.kind === "none") return { allowed: true, why: "the shop sets no robots rules", delayMs: PACE_MS }
	if (r.kind === "unknown") return { allowed: false, why: `${r.why}: unknown, so no automated reads`, delayMs: PACE_MS }
	const g = groupFor(r)
	const delayMs = Math.max(PACE_MS, (g?.delayS ?? 0) * 1000)
	if (!g) return { allowed: true, why: "no robots rule names us or all bots", delayMs }
	const u = new URL(url)
	const path = `${u.pathname}${u.search}`
	const best = (list: string[], ignoreCase: boolean) => Math.max(-1, ...list.filter((p) => matches(p, path, ignoreCase)).map((p) => p.length))
	const allow = best(g.allow, false)
	const disallow = best(g.disallow, true)
	return disallow > allow ? { allowed: false, why: "its robots.txt disallows this page", delayMs } : { allowed: true, why: "robots.txt allows it", delayMs }
}

// Each shop's robots answer, read once a day per fetch (tests inject their own), and its last read time.
const DAY_MS = 24 * 3600_000
const robotsCache = new WeakMap<typeof fetch, Map<string, { at: number; rules: RobotsRules }>>()
const lastRead = new WeakMap<typeof fetch, Map<string, number>>()

export async function robotsFor(url: string, f: typeof fetch, now: number, timeoutMs: number): Promise<RobotsRules> {
	const origin = new URL(url).origin
	if (!robotsCache.has(f)) robotsCache.set(f, new Map())
	const kept = robotsCache.get(f)!.get(origin)
	if (kept && now - kept.at < DAY_MS) return kept.rules
	let rules: RobotsRules
	try {
		const res = await f(`${origin}/robots.txt`, { headers: { "User-Agent": USER_AGENT, Accept: "text/plain" }, signal: AbortSignal.timeout(timeoutMs) })
		rules = classifyRobots(res.status, res.headers.get("content-type") ?? "", res.status >= 200 && res.status < 300 ? await res.text() : "")
	} catch (e) {
		// Unreachable: not kept, so the next check asks again.
		return { kind: "unknown", why: `its robots.txt couldn't be read (${e instanceof Error ? e.message : String(e)})` }
	}
	robotsCache.get(f)!.set(origin, { at: now, rules })
	return rules
}

// Takes the shop's next read slot, at least delayMs after the one before, and waits for it. The slot is reserved before
// the wait (lead-6 G4), so two checks of one shop running at once never read it together.
export async function pace(url: string, f: typeof fetch, delayMs: number, sleep: (ms: number) => Promise<void>, clock: () => number): Promise<void> {
	const host = new URL(url).host
	if (!lastRead.has(f)) lastRead.set(f, new Map())
	const m = lastRead.get(f)!
	const now = clock()
	const slot = Math.max(now, (m.get(host) ?? -Infinity) + delayMs)
	m.set(host, slot)
	if (slot > now) await sleep(slot - now)
}
