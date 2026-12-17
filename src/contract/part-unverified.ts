import { readFileSync } from "node:fs"
import { withSourceNote } from "../tools/cite.ts"
import { fieldWords } from "./field-words.ts"
import { DETAILS } from "../timeline/failure-line.js"

// A catalog part's fact that no maker document confirms yet (catalog/parts.json "unverified": { field: why }): a
// design that uses the part gets a warning naming it, never a hold (lead-2, 7 Dec 2026, on the XT60's polarity: "label
// it 'unverified by the maker: EasyEDA only' now, as a warning on any design that uses the XT60 (not a hold)"). The
// real guard for such a fact is a check in the design itself (BRI-151's reverse-polarity protection, for polarity).

// A figure marked unsourced in its catalog source ({unsourced: true}, lead-6's sweep, 7 Dec 2026: only a held page gave
// it) is the same kind of fact: the same warning, through the same field (lead-2, 7 Dec 2026: "warn, by reusing the XT60
// 'unverified' field and the part-unverified warning, not a second mechanism ... only when a design actually uses that
// figure"). A design uses a part's figures when the part is on its board or in its bought-parts list.
type Source = { where?: string; unsourced?: boolean }
export type Lifecycle = { status: "NRND" | "EOL"; variant?: string; maker?: string; recommended?: string[]; url: string; where: string }
type Entry = { mpn: string; lcsc?: string; unverified?: Record<string, string>; source?: Record<string, Source> | unknown; lifecycle?: Lifecycle }
export function unverifiedOf(e: Entry | undefined): Record<string, string> {
	const out: Record<string, string> = { ...(e?.unverified ?? {}) }
	const src = e?.source
	if (src && typeof src === "object" && !Array.isArray(src))
		for (const [field, s] of Object.entries(src as Record<string, Source>))
			// The XT60's pins are its polarity, already named in its unverified map.
			if (s?.unsourced === true && !(field in out) && !(field === "pins" && "polarity" in out)) out[field] = `unsourced (${(s.where ?? "").replace(/^unsourced(?: estimate)?:\s*/, "")})`
	return out
}
let rows: Entry[] | null = null
const catalog = (): Entry[] => (rows ??= JSON.parse(readFileSync(new URL("../../catalog/parts.json", import.meta.url), "utf8")) as Entry[])

export interface UnverifiedViolation {
	kind: "part-unverified"
	message: string
	fields: ["parts"]
	affects: []
	severity: "warn"
}

export function unverifiedPartChecks(parts: readonly { ref: string; mpn: string; lcsc?: string | null }[], cat: readonly Entry[] = catalog()): UnverifiedViolation[] {
	const out: UnverifiedViolation[] = []
	for (const p of parts) {
		const e = cat.find((x) => (p.lcsc && x.lcsc === p.lcsc) || x.mpn.toLowerCase() === p.mpn.toLowerCase())
		for (const [field, why] of Object.entries(unverifiedOf(e)))
			// A reason that names its own check (the XT60's "check the moulded + before soldering") keeps it, without the general one.
			out.push({ kind: "part-unverified", message: `${p.ref} ${p.mpn}: its ${fieldWords(field)} is ${why}${/; check /.test(why) ? "" : "; check it on the part before power"}`, fields: ["parts"], affects: [], severity: "warn" })
	}
	return out
}

// A part its maker marks not recommended for new designs (NRND) or end of life (EOL), from the maker's own document
// (catalog/parts.json "lifecycle"): a notice on every design that uses it, never a hold and never a swap; whether a
// recommended variant fits is a separate question, decided by the datasheet (lead-2, 8 Dec 2026, on the C3-MINI-1-N4).
export interface LifecycleViolation {
	kind: "part-lifecycle"
	message: string
	fields: ["parts"]
	affects: []
	severity: "warn"
}
// The part's lifecycle record by its LCSC number or MPN (lead-2, 8 Dec 2026: "(b), plus one line in parts.md beside the
// part ... No contract warn for now"): read by the order checklist (the board cost line's lifecycle) and parts.md.
export function lifecycleOf(p: { mpn: string; lcsc?: string | null }, cat: readonly Entry[] = catalog()): Lifecycle | undefined {
	return cat.find((x) => (p.lcsc && x.lcsc === p.lcsc) || x.mpn.toLowerCase() === p.mpn.toLowerCase())?.lifecycle
}
// One line for a reader: "Espressif marks ESP32-C3-MINI-1-N4 NRND (not recommended for new designs); recommended:
// ESP32-C3-MINI-1-N4X, ESP32-C3-MINI-1-H4X (… Table 1-1 …): <url>".
export function lifecycleText(l: Lifecycle, mpn?: string): string {
	const rec = l.recommended?.length ? `; recommended: ${l.recommended.join(", ")}` : ""
	return `${l.maker ?? "Its maker"} marks ${l.variant ?? mpn ?? "it"} ${LIFECYCLE_WORDS[l.status]}${rec} (${withSourceNote(l.where, l.url)}): ${l.url}`
}
const LIFECYCLE_WORDS = { NRND: "not recommended for new designs (NRND)", EOL: "at end of life (EOL)" } as const
export function lifecyclePartChecks(parts: readonly { ref: string; mpn: string; lcsc?: string | null }[], cat: readonly Entry[] = catalog()): LifecycleViolation[] {
	const out: LifecycleViolation[] = []
	for (const p of parts) {
		const l = cat.find((x) => (p.lcsc && x.lcsc === p.lcsc) || x.mpn.toLowerCase() === p.mpn.toLowerCase())?.lifecycle
		if (l) out.push({ kind: "part-lifecycle", message: `${p.ref} ${l.variant ?? p.mpn}: its maker marks it ${LIFECYCLE_WORDS[l.status]} (${withSourceNote(l.where, l.url)}; ${l.url}); a notice: it is still sold, order it as designed`, fields: ["parts"], affects: [], severity: "warn" })
	}
	return out
}

// The bought parts' unsourced figures (catalog/mechanics.json): one warning per part the design's parts list names, listing
// its unsourced fields, never a hold.
type Warn = { kind: "part-unverified"; message: string; fields: ["mechanics"]; affects: []; severity: "warn"; sources?: { mpn: string; field: string; url: string; where: string }[] }
// A size that only the part's name or a standard number gives (an M4 screw's 0.7 mm pitch "per ISO 261, not read"): open,
// but not for a reason peculiar to the part. Folded into one line per design, its list in sources, so the parts open for a
// real reason (the XT60's current, the DS3218MG's figures) stand apart (lead-6, 7 Dec 2026: "One line per design for
// standard-dimension figures, with the count ... The folded line must still open to the list").
export const STANDARD_ONLY = /^unsourced \((?:standard dimension per |the part's own designation)/
export function unsourcedBoughtChecks(lines: readonly { item: string; mpn: string }[], entries: readonly Entry[]): Warn[] {
	const seen = new Set<string>()
	const out: Warn[] = []
	const folded: NonNullable<Warn["sources"]> = []
	const foldedParts = new Set<string>()
	for (const l of lines) {
		if (seen.has(l.mpn)) continue
		seen.add(l.mpn)
		const e = entries.find((x) => x.mpn === l.mpn)
		const u = unverifiedOf(e ? { ...e, unverified: undefined } : undefined)
		const fields = Object.keys(u).filter((f) => {
			if (!STANDARD_ONLY.test(u[f])) return true
			folded.push({ mpn: l.mpn, field: f, url: "", where: u[f] })
			foldedParts.add(l.mpn)
			return false
		})
		// Fields with the same reason share it: "threadMm, lengthMm: unsourced (…)".
		const byWhy = new Map<string, string[]>()
		for (const f of fields) byWhy.set(u[f], [...(byWhy.get(u[f]) ?? []), f])
		const said = [...byWhy].map(([why, fs]) => `${fs.map(fieldWords).join(", ")}: ${why}`).join("; ")
		if (fields.length) out.push({ kind: "part-unverified", message: `${l.item} ${l.mpn}: ${said}; check against the part or a maker's sheet before relying on ${fields.length > 1 ? "them" : "it"}`, fields: ["mechanics"], affects: [], severity: "warn" })
	}
	if (folded.length)
		// The list is in the message too: reports show a violation's message, not its sources.
		out.push({ kind: "part-unverified", message: `${folded.length} size${folded.length > 1 ? "s" : ""} of ${foldedParts.size} screw${foldedParts.size > 1 ? "s and nuts" : " or nut"} come only from the part's name or its ISO/DIN number, not read from a maker's page: check them on the parts before you rely on them. ${DETAILS}${[...foldedParts].map((m) => `${m} (${folded.filter((f) => f.mpn === m).map((f) => fieldWords(f.field)).join(", ")})`).join("; ")}`, fields: ["mechanics"], affects: [], severity: "warn", sources: folded })
	return out
}
