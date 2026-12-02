// The oposum-library/ file formats: pure line parsing, no fs, so Studio can import it too.
//   preferred.jsonl  {role, mpn, lcsc?, footprint, pins[], note?, alternates?[]}, sorted by role then MPN
//   banned.jsonl     {mpn?, pattern?, why}: exactly one of mpn or pattern; a pattern is a glob with * only
//   rules.json       {minPassive?, suppliers?, offLibrary?} (offLibrary defaults to "warn")
// A bad line never stops a run: it becomes a Problem and is skipped.

export interface LibPart {
	role: string
	mpn: string
	lcsc?: string
	footprint: string
	pins: string[]
	note?: string
	alternates?: string[]
}
export interface Ban {
	mpn?: string
	pattern?: string
	why: string
}
export type Passive = "0201" | "0402" | "0603" | "0805"
export interface Rules {
	minPassive?: Passive
	suppliers?: string[]
	offLibrary: "warn" | "block"
}
export interface Problem {
	file: string
	line: number
	why: string
}

export const MAX_FILE_BYTES = 2 * 1024 * 1024
export const MAX_LINE_BYTES = 8 * 1024
export const MAX_ENTRIES = 5000
export const DEFAULT_RULES: Rules = { offLibrary: "warn" }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0
const isStrs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string")

// Library text reaches agents' prompts and the violations they read, so every string is cleaned here, once: control
// characters and newlines become spaces. Names (mpn, pattern, role, alternates, lcsc) are at most NAME_MAX characters
// from NAME_CHARS, or the line is a problem; free text (why, note) is cut to TEXT_MAX. Empty after cleaning: a problem.
export const NAME_MAX = 64
export const TEXT_MAX = 200
export const MAX_SUPPLIERS = 20
const NAME_CHARS = /^[A-Za-z0-9._+\-/#*() ]+$/
// eslint-disable-next-line no-control-regex
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim()
// Free text also loses bidi controls (text that reads in another order than it runs) and backticks.
const text = (v: string) => oneLine(v.replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F`]/g, "")).slice(0, TEXT_MAX).trim()
// A cleaned name, or why it isn't one.
// Pins and footprints also take KiCad's overbar and bus notation (~RESET, ~{RESET}, D[0..7], GPIO9:BOOT, a=b, a,b).
const PIN_CHARS = /^[A-Za-z0-9._+\-/#*() ~{}[\]:,=]+$/
function name(v: unknown, field: string, chars: RegExp = NAME_CHARS): { ok: string } | { err: string } {
	if (typeof v !== "string") return { err: `${field} must be a non-empty string` }
	if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) return { err: `${field} holds a newline or control character` }
	const s = v.trim()
	if (!s) return { err: `${field} must be a non-empty string` }
	if (s.length > NAME_MAX) return { err: `${field} is over ${NAME_MAX} characters` }
	if (!chars.test(s)) return { err: `${field} may hold only letters, digits, spaces and . _ + - / # * ( )${chars === PIN_CHARS ? " ~ { } [ ] : , =" : ""}` }
	return { ok: s }
}

// A library file's bytes as text, whatever editor wrote it (S28: a ban that falls away silently is a ban not applied):
// a UTF-8 byte-order mark is dropped; UTF-16 is read by its byte-order mark, or by a NUL in every second byte of the
// first 4 KB (LE: the odd bytes; BE: the even ones) with some other byte not NUL, as src/security/scrub.ts does.
export function utf16Of(b: Uint8Array): "le" | "be" | null {
	if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return "le"
	if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return "be"
	const n = Math.min(b.length, 4096) & ~1
	if (n < 8) return null
	for (const [odd, enc] of [[1, "le"], [0, "be"]] as const) {
		let ok = true
		let other = false
		for (let i = 0; i < n && ok; i += 2) {
			if (b[i + odd] !== 0) ok = false
			else if (b[i + 1 - odd] !== 0) other = true
		}
		if (ok && other) return enc
	}
	return null
}
export function decodeText(b: Uint8Array): string {
	const enc = utf16Of(b)
	const text = new TextDecoder(enc === "le" ? "utf-16le" : enc === "be" ? "utf-16be" : "utf-8").decode(b)
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

// A problem's why is Studio's own fixed words (a field name, a rule, a limit), never the file's content: V8's JSON
// error quotes the line it failed on, so it is never passed on. The why reaches the owner's report, the console, the
// trace, Studio and a design's readers alike.
// Result of validating one parsed value: the entry, or why it is not one.
type Checked<T> = { ok: T } | { err: string }

export function checkPart(v: unknown): Checked<LibPart> {
	if (!isObj(v)) return { err: "not an object" }
	const role = name(v.role, "role")
	if ("err" in role) return role
	const mpn = name(v.mpn, "mpn")
	if ("err" in mpn) return mpn
	const footprint = name(v.footprint, "footprint", PIN_CHARS)
	if ("err" in footprint) return footprint
	if (!isStrs(v.pins)) return { err: "pins must be an array of strings" }
	const pins: string[] = []
	for (const x of v.pins) {
		const n = name(x, "pins", PIN_CHARS)
		if ("err" in n) return n
		pins.push(n.ok)
	}
	if (v.lcsc !== undefined && typeof v.lcsc !== "string") return { err: "lcsc must be a string" }
	if (v.note !== undefined && typeof v.note !== "string") return { err: "note must be a string" }
	if (v.alternates !== undefined && !isStrs(v.alternates)) return { err: "alternates must be an array of strings" }
	const p: LibPart = { role: role.ok, mpn: mpn.ok, footprint: footprint.ok, pins }
	if (v.lcsc !== undefined && (v.lcsc as string).trim() !== "") {
		const l = name(v.lcsc, "lcsc")
		if ("err" in l) return l
		p.lcsc = l.ok
	}
	if (v.note !== undefined) {
		const n = text(v.note as string)
		if (!n) return { err: "note is empty" }
		p.note = n
	}
	if (v.alternates !== undefined) {
		const alts: string[] = []
		for (const a of v.alternates as string[]) {
			const n = name(a, "alternates")
			if ("err" in n) return n
			alts.push(n.ok)
		}
		p.alternates = alts
	}
	return { ok: p }
}

export function checkBan(v: unknown): Checked<Ban> {
	if (!isObj(v)) return { err: "not an object" }
	if (!isStr(v.why)) return { err: "why must be a non-empty string" }
	const why = text(v.why)
	if (!why) return { err: "why is empty" }
	const hasMpn = v.mpn !== undefined
	const hasPattern = v.pattern !== undefined
	if (hasMpn === hasPattern) return { err: "exactly one of mpn or pattern is required" }
	const n = hasMpn ? name(v.mpn, "mpn") : name(v.pattern, "pattern")
	if ("err" in n) return n
	return { ok: hasMpn ? { mpn: n.ok, why } : { pattern: n.ok, why } }
}

const PASSIVES = ["0201", "0402", "0603", "0805"]
// rules.json is one object: bad fields are problems (line 1) and fall back to their defaults.
export function parseRules(text: string, file = "rules.json"): { rules: Rules; problems: Problem[] } {
	const rules: Rules = { ...DEFAULT_RULES }
	const problems: Problem[] = []
	const bad = (why: string) => problems.push({ file, line: 1, why })
	let v: unknown
	try {
		v = JSON.parse(text)
	} catch {
		bad("invalid JSON")
		return { rules, problems }
	}
	if (!isObj(v)) {
		bad("not an object")
		return { rules, problems }
	}
	if (v.minPassive !== undefined) {
		if (typeof v.minPassive === "string" && PASSIVES.includes(v.minPassive)) rules.minPassive = v.minPassive as Passive
		else bad(`minPassive must be one of ${PASSIVES.join(", ")}`)
	}
	if (v.suppliers !== undefined) {
		// At most MAX_SUPPLIERS names (the same charset and length as part names); a bad one is a problem and is skipped.
		if (isStrs(v.suppliers)) {
			const ok: string[] = []
			for (const x of v.suppliers) {
				const n = name(x, "suppliers")
				if ("err" in n) bad(n.err)
				else ok.push(n.ok)
			}
			if (ok.length > MAX_SUPPLIERS) bad(`more than ${MAX_SUPPLIERS} suppliers, the rest are ignored`)
			rules.suppliers = ok.slice(0, MAX_SUPPLIERS)
		} else bad("suppliers must be an array of strings")
	}
	if (v.offLibrary !== undefined) {
		if (v.offLibrary === "warn" || v.offLibrary === "block") rules.offLibrary = v.offLibrary
		else bad('offLibrary must be "warn" or "block"')
	}
	return { rules, problems }
}

// Parses a .jsonl text: each non-empty line is checked on its own; a bad one is a problem naming file and line.
// Caps: a line over MAX_LINE_BYTES is a problem; every non-empty line counts toward MAX_ENTRIES, valid or not, and
// parsing stops there with one problem; at most MAX_PROBLEMS problems are kept per file, then one summary.
export const MAX_PROBLEMS = 50
export function parseJsonl<T>(text: string, file: string, check: (v: unknown) => Checked<T>): { items: T[]; problems: Problem[] } {
	const items: T[] = []
	const problems: Problem[] = []
	let dropped = 0
	const note = (line: number, why: string) => {
		if (problems.length < MAX_PROBLEMS) problems.push({ file, line, why })
		else dropped++
	}
	const lines = text.split("\n")
	let seen = 0
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i]
		if (raw.trim() === "") continue
		const line = i + 1
		if (++seen > MAX_ENTRIES) {
			note(line, `more than ${MAX_ENTRIES} lines, the rest is ignored`)
			break
		}
		if (Buffer.byteLength(raw) > MAX_LINE_BYTES) {
			note(line, `line over ${MAX_LINE_BYTES} bytes, skipped`)
			continue
		}
		let v: unknown
		try {
			v = JSON.parse(raw)
		} catch {
			note(line, "invalid JSON")
			continue
		}
		const c = check(v)
		if ("ok" in c) items.push(c.ok)
		else note(line, c.err)
	}
	if (dropped > 0) problems.push({ file, line: 0, why: `…and ${dropped} more lines with problems` })
	return { items, problems }
}

// Whether a ban covers an MPN: its mpn equal, or its pattern (a glob with * only) matching, case-insensitively.
// No regex is built from the pattern. The pattern splits at *: the first piece must be a prefix, the last a suffix,
// the middle ones found left to right by indexOf, so the time stays near-linear.
// Both sides are normalised first: NFKC (a fullwidth MPN is the same part), trimmed, every dash-like character a "-",
// case ignored, so a ban can't be stepped around by how an MPN was typed.
export const normMpn = (s: string) => s.normalize("NFKC").trim().replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, "-").toLowerCase()
export function bannedMatch(ban: Ban, mpn: string): boolean {
	const m = normMpn(mpn)
	if (ban.mpn !== undefined) return normMpn(ban.mpn) === m
	if (ban.pattern === undefined) return false
	const parts = normMpn(ban.pattern).split("*")
	if (parts.length === 1) return parts[0] === m
	const first = parts[0]
	const last = parts[parts.length - 1]
	if (first.length + last.length > m.length || !m.startsWith(first) || !m.endsWith(last)) return false
	let pos = first.length
	const end = m.length - last.length
	for (let i = 1; i < parts.length - 1; i++) {
		if (parts[i] === "") continue
		const at = m.indexOf(parts[i], pos)
		if (at < 0 || at + parts[i].length > end) return false
		pos = at + parts[i].length
	}
	return true
}
