// A part's reason without the brief's words (the user, 30 Nov 2026, option "A": "strip brief quotes from part reasons;
// the promise holds except the title"). The agents and the scripted designs now write reasons in their own words; this
// is the backstop for reasons written before that (and for a model that quotes anyway): cloud/reader.ts shows a
// reader's copy through it, the MCP tools read reasons back through it, and the brief-quote check (consistency.ts)
// notes each reason that still quotes, without blocking anything.

import type { AgentRole, ContractSnapshot, FieldName } from "./types.ts"

// What withoutBriefQuote strips: a "Brief: …" clause anywhere, "the brief:" and "Brief (nice to have):" too. This is the
// reader's privacy backstop (cloud/reader.ts scrubReason) and must strip at least what it always has (as at 709352df):
// "(brief: …)", ", the brief: \"…\"", "per the brief: \"…\"", "— Brief: \"…\"" all go. Never narrow it.
const STRIP = /(?:\b(?:from\s+)?the\s+)?\bbrief(?:\s*\([^)]*\))?\s*:\s*/i
// What quotesBrief (the warning) detects: the same clause, only where a clause starts (the reason's start or after a
// ";", ":" or "."), so "In brief: …", plain English, isn't noted. A narrower detector only means fewer warnings.
const BRIEF = /(?<=^\s*|[;:.]\s*)(?:(?:from\s+)?the\s+)?brief(?:\s*\([^)]*\))?\s*:\s*/i
// "Brief says …", "the brief asks …" at a clause start: the brief named as the source (examples/logger's sizeReason:
// "Brief says the board should be about 50 × 30 mm …"). The check notes it; withoutBriefQuote leaves it, having no
// clause of its own to drop.
const BRIEF_SAYS = /(?<=^\s*|[;:.]\s*)(?:the\s+)?brief\s+(?:says|asks|wants|requires|states|calls)\b/i

// Each "Brief: …" clause goes, a quoted one ('Brief: "…": why') leaving its why, an unquoted one to the clause's end
// (the next ";"); null when nothing else is left.
export function withoutBriefQuote(reason: string): string | null {
	let out = reason
	for (let m = STRIP.exec(out); m; m = STRIP.exec(out)) {
		const head = out.slice(0, m.index).replace(/[\s;,:]+$/, "")
		let rest = out.slice(m.index + m[0].length)
		if (rest.startsWith('"')) {
			const end = rest.indexOf('"', 1)
			rest = end < 0 ? "" : rest.slice(end + 1)
		} else {
			const end = rest.indexOf(";")
			rest = end < 0 ? "" : rest.slice(end + 1)
		}
		rest = rest.replace(/^[\s;,:]+/, "")
		out = head && rest ? `${head}; ${rest}` : head || rest
	}
	out = out.trim()
	return out ? out : null
}

// A part with its reason through withoutBriefQuote; a reason that was only a quote is removed.
function partOut(p: unknown): unknown {
	if (!p || typeof p !== "object" || Array.isArray(p) || typeof (p as { reason?: unknown }).reason !== "string") return p
	const { reason, ...rest } = p as { reason: string }
	const r = withoutBriefQuote(reason)
	return r === null ? rest : { ...rest, reason: r }
}

// The part reasons in a value (a contract or a snapshot: every "parts" list at any depth), without their brief quotes,
// and a board's or case's sizeReason detail that names the brief made neutral (sizeReasonOut, any "outline" or "case").
// Only parts' reasons: a proposal's or a decision's own reason, a drive verdict's, are left as written. The MCP tools
// read contracts back through it (src/mcp/server.ts), so a design made before the agents stopped quoting reads back
// without them; the files on disk stay as they were written.
export function briefQuotesOut(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(briefQuotesOut)
	if (!v || typeof v !== "object") return v
	const out: Record<string, unknown> = {}
	for (const [k, x] of Object.entries(v)) out[k] = k === "parts" && Array.isArray(x) ? x.map((p) => briefQuotesOut(partOut(p))) : briefQuotesOut(sizeReasonOut(k, x))
	return out
}

// A size reason's detail names the brief as its source when it quotes it (quotesBrief), or says "Brief says/asks …",
// "the brief wants …" or "… as the brief asks" anywhere: a size detail is short, a paraphrase plus a size
// (examples/logger: "Brief says the board should be about 50 × 30 mm so …"), with no clause withoutBriefQuote could drop.
const BRIEF_SIZE = /\b(?:the\s+)?brief\s+(?:says|asks|wants|requires|states|calls)\b|\bas\s+(?:the\s+)?brief\s+(?:says|asks|wants|requires|states)\b/i
export const sizeDetailQuotesBrief = (detail: string, briefText?: string): boolean => quotesBrief(detail, briefText) || BRIEF_SIZE.test(detail)

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
// The neutral detail built from the field's own size: a board's width × height, a case's height; null when it has none.
export function neutralSizeDetail(field: string, value: unknown): string | null {
	if (!value || typeof value !== "object") return null
	const v = value as { widthMm?: unknown; heightMm?: unknown }
	if (field === "outline" && num(v.widthMm) && num(v.heightMm)) return `Held at ${v.widthMm} × ${v.heightMm} mm.`
	if (field === "case" && num(v.heightMm)) return `Held at ${v.heightMm} mm tall.`
	return null
}

// A board's (field "outline") or case's (field "case") value with a sizeReason.detail that names the brief replaced by
// the neutral one (neutralSizeDetail), its kind kept; without a size, the detail goes. Anything else as it is. Readers
// get it (cloud/reader.ts) and the MCP read-back (briefQuotesOut, eventBriefQuotesOut); the files stay as written.
export function sizeReasonOut<T>(field: string, value: T, briefText?: string): T {
	if ((field !== "outline" && field !== "case") || !value || typeof value !== "object" || Array.isArray(value)) return value
	const r = (value as { sizeReason?: unknown }).sizeReason
	if (!r || typeof r !== "object" || Array.isArray(r)) return value
	const { detail, ...kept } = r as { detail?: unknown }
	if (typeof detail !== "string" || !sizeDetailQuotesBrief(detail, briefText)) return value
	const n = neutralSizeDetail(field, value)
	return { ...value, sizeReason: n === null ? kept : { ...kept, detail: n } }
}

// A trace event with its part reasons out: the parts lists it carries, and a parts change's before and after (the
// parts themselves, contract.changed with field "parts"); an outline or case change's size detail too.
export function eventBriefQuotesOut<E>(e: E): E {
	const out = briefQuotesOut(e) as { payload?: { field?: unknown; before?: unknown; after?: unknown } }
	const p = out.payload
	if (p && p.field === "parts") for (const k of ["before", "after"] as const) if (Array.isArray(p[k])) p[k] = (p[k] as unknown[]).map(partOut)
	// A board's or case's change: its sizeReason's detail, as in a contract.
	if (p && typeof p.field === "string") for (const k of ["before", "after"] as const) if (k in p) p[k] = sizeReasonOut(p.field, p[k])
	return out as E
}

// The words of a text, lower-cased, punctuation and quote marks dropped ("±0.2 °C" keeps "±0.2").
const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}±.%°µΩ-]+/u).map((w) => w.replace(/^[.\-]+|[.\-]+$/g, "")).filter(Boolean)

// The shortest run of the brief's words that counts as a quote, and how many of them must be plain prose words: a run
// that is mostly numbers, units, bus names and part numbers ("the 3.3 V rail for the ESP32-C3-MINI-1 module over
// USB-C", "Pull-up for the I2C bus, 4.7 kΩ per the I2C spec") is the shared vocabulary of the design, not a quote.
export const QUOTE_WORDS = 8
export const QUOTE_PROSE_WORDS = 6
const TECH = new Set(["mm", "cm", "mv", "ma", "mah", "mw", "khz", "mhz", "ghz", "hz", "ms", "us", "kb", "mb", "gb", "rh", "db", "nf", "uf", "pf", "ohm", "kohm", "kω", "kg", "usb", "usb-c", "ble", "spi", "uart", "gpio", "adc", "pwm", "ldo", "mcu", "pcb", "smd", "vdc", "vin", "vbus", "vbat"])
// A plain prose word: letters only, two or more, hyphenated parts and an apostrophe allowed ("li-ion", "pocket-sized",
// "room's"); not a unit, a bus or a connector name.
const prose = (w: string) => /^\p{L}{2,}(?:[-']\p{L}+)*$/u.test(w) && !TECH.has(w)

// The brief's runs of text a quote can span: its paragraphs, with hard-wrapped lines joined; a blank line, a heading or
// a bullet starts a new one (briefs/rover.md wraps mid-sentence at about 120 characters).
function briefRuns(briefText: string): string[] {
	const out: string[] = []
	for (const line of briefText.split("\n")) {
		const t = line.trim()
		if (!t) out.push("")
		else if (/^(?:#|[-*+]\s|\d+[.)]\s)/.test(t) || out.length === 0) out.push(t)
		else out[out.length - 1] = `${out[out.length - 1]} ${t}`
	}
	return out.filter(Boolean)
}

// True when the reason has a "Brief:" / "Brief (…):" clause or names the brief as its source ("Brief says …"), or
// (with the brief's text) carries a run of QUOTE_WORDS of the brief's words in order, at least QUOTE_PROSE_WORDS of them
// prose. Runs never cross the brief's paragraphs, headings or bullets; wrapped lines are joined.
export function quotesBrief(reason: string, briefText?: string): boolean {
	if (BRIEF.test(reason) || BRIEF_SAYS.test(reason)) return true
	if (!briefText) return false
	const r = words(reason)
	if (r.length < QUOTE_WORDS) return false
	const runs = new Set<string>()
	for (const part of briefRuns(briefText)) {
		const b = words(part)
		for (let i = 0; i + QUOTE_WORDS <= b.length; i++) {
			const run = b.slice(i, i + QUOTE_WORDS)
			if (run.filter(prose).length >= QUOTE_PROSE_WORDS) runs.add(run.join(" "))
		}
	}
	for (let i = 0; i + QUOTE_WORDS <= r.length; i++) if (runs.has(r.slice(i, i + QUOTE_WORDS).join(" "))) return true
	return false
}

// The check (lead-2, 1 Dec 2026: "only warns and never blocks a design"): each part whose reason quotes the brief, and
// a board's or case's sizeReason whose words do, as a warning. It holds nothing (settle, ordering, packaging, review,
// change control: every consumer filters through blocking()) and wakes nobody (affects: []); the report lists it under
// "Warnings" and the MCP status under warnings (contract/violations.js).
export function briefQuoteChecks(c: ContractSnapshot, brief = ""): BriefQuoteViolation[] {
	const b = brief || undefined
	const warn = (message: string, field: FieldName): BriefQuoteViolation => ({ kind: "brief-quote", message, fields: [field], affects: [], severity: "warn" })
	const out = (c.values.parts ?? []).filter((p) => typeof p.reason === "string" && quotesBrief(p.reason, b)).map((p) => warn(`${p.ref}'s note copies the brief's words instead of saying what the part does (a wording note for the agents; the design is unchanged)`, "parts"))
	const outline = c.values.outline?.sizeReason?.detail
	if (typeof outline === "string" && quotesBrief(outline, b)) out.push(warn("the board's size note copies the brief's words instead of saying why that size (a wording note for the agents; the design is unchanged)", "outline"))
	const body = c.values.case?.sizeReason?.detail
	if (typeof body === "string" && quotesBrief(body, b)) out.push(warn("the case's size note copies the brief's words instead of saying why that size (a wording note for the agents; the design is unchanged)", "case"))
	return out
}

export interface BriefQuoteViolation {
	kind: "brief-quote"
	message: string
	fields: FieldName[]
	affects: AgentRole[]
	severity: "warn"
}
