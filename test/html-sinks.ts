// A small scanner for the page code's HTML templates (no parser dependency): finds every template literal in the
// dashboard's .js files and the <script> blocks of its .html pages, and every `${…}` interpolation in a template that
// builds markup or is written straight into innerHTML / outerHTML / insertAdjacentHTML. Used by
// test/html-escape-lint.test.ts, which fails on an interpolation that isn't escaped (S0 of the 30 Nov 2026 audit).

export type Interp = { text: string; start: number; line: number; nested: Template[] }
export type Template = { start: number; end: number; line: number; quasis: string[]; exprs: Interp[]; sink: boolean }

const WORD_BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "void", "delete", "new", "else", "do", "yield", "await", "instanceof"])

export type Spans = { strings: [number, number][]; comments: [number, number][] }
export function scanTemplates(src: string, lineOf: (i: number) => number, spans?: Spans): Template[] {
	const all: Template[] = []
	let i = 0
	// Returns the index just past the code region (at endCh, not consumed), collecting the templates met on the way.
	const code = (endCh: string | null, out: Template[]): void => {
		let depth = 0
		let prev = "" // last significant char, or a word
		while (i < src.length) {
			const c = src[i]
			if (c === "/" && src[i + 1] === "/") { const b = i; while (i < src.length && src[i] !== "\n") i++; spans?.comments.push([b, i]); continue }
			if (c === "/" && src[i + 1] === "*") { const b = i; const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 2; spans?.comments.push([b, i]); continue }
			if (/\s/.test(c)) { i++; continue }
			if (c === '"' || c === "'") { const b = i; i++; while (i < src.length && src[i] !== c) { if (src[i] === "\\") i++; if (src[i] === "\n") break; i++ } i++; spans?.strings.push([b, i]); prev = "a"; continue }
			if (c === "`") { const t = template(); out.push(t); prev = "a"; continue }
			if (c === "/") {
				const regexOk = prev === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || WORD_BEFORE_REGEX.has(prev)
				if (regexOk) {
					const b = i
					i++
					let cls = false
					while (i < src.length) { const d = src[i]; if (d === "\\") { i += 2; continue } if (d === "[") cls = true; else if (d === "]") cls = false; else if (d === "/" && !cls) break; else if (d === "\n") break; i++ }
					i++
					while (/[a-z]/i.test(src[i] ?? "")) i++
					spans?.comments.push([b, i])
					prev = "a"
					continue
				}
			}
			if (/[\w$]/.test(c)) { let j = i; while (j < src.length && /[\w$]/.test(src[j])) j++; prev = src.slice(i, j); i = j; continue }
			if (c === "{" || c === "(" || c === "[") depth++
			if (c === "}" || c === ")" || c === "]") {
				if (depth === 0 && endCh !== null && c === endCh) return
				depth--
			}
			prev = c
			i++
		}
	}
	const template = (): Template => {
		const start = i
		const before = src.slice(Math.max(0, start - 200), start)
		const sink = /(?:innerHTML|outerHTML)\s*\+?=\s*$|(?:insertAdjacentHTML|setHtml)\(\s*["'][\w-]+["']\s*,\s*$/.test(before)
		const t: Template = { start, end: start, line: lineOf(start), quasis: [], exprs: [], sink }
		all.push(t)
		i++
		let q = ""
		while (i < src.length) {
			const c = src[i]
			if (c === "\\") { q += src.slice(i, i + 2); i += 2; continue }
			if (c === "`") { i++; break }
			if (c === "$" && src[i + 1] === "{") {
				t.quasis.push(q); q = ""
				i += 2
				const s = i
				const nested: Template[] = []
				code("}", nested)
				t.exprs.push({ text: src.slice(s, i), start: s, line: lineOf(s), nested: nested.filter((n) => n.start >= s) })
				i++
				continue
			}
			q += c
			i++
		}
		t.quasis.push(q)
		t.end = i
		return t
	}
	code(null, [])
	return all
}

/** The JS of a file: a .js file whole, an .html page's <script> blocks (other text blanked, so offsets and lines stay). */
export function jsOf(path: string, text: string): string {
	if (!path.endsWith(".html")) return text
	let out = ""
	let at = 0
	const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
	for (let m; (m = re.exec(text)); ) {
		const bodyStart = m.index + m[0].indexOf(">") + 1
		out += text.slice(at, bodyStart).replace(/[^\n]/g, " ")
		out += m[1]
		at = bodyStart + m[1].length
	}
	return out + text.slice(at).replace(/[^\n]/g, " ")
}

export const lineIndex = (text: string) => {
	const starts = [0]
	for (let k = 0; k < text.length; k++) if (text[k] === "\n") starts.push(k + 1)
	return (i: number) => {
		let lo = 0, hi = starts.length - 1
		while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= i) lo = mid; else hi = mid - 1 }
		return lo + 1
	}
}


// Markup: a tag, an entity, or an attribute (name="…") in the template's fixed text.
export const isMarkup = (t: Template) => /<\/?[a-zA-Z!]|&[#\w]+;|(^|\s)[\w:-]+="/.test(t.quasis.join(""))


// ── One file, analysed ─────────────────────────────────────────────────────────────────────────────────────────────
// The rule (S0 follow-ups, 30 Nov 2026): markup is built with html`…`, which escapes every value that isn't SafeHtml,
// so trust follows the value. What the lint tracks, by name within a file (and across files for exported builders):
// which functions return markup, which variables hold it, which arrays hold it, which functions return a URL, and
// which names are constants.

export type Finding = { file: string; line: number; expr: string; start: number; end: number; why: string }
export type Allowed = (masked: string) => boolean

export const URL_ATTR = /(?:^|[\s"'])(?:href|src|action|formaction|xlink:href)\s*=\s*["']?$/i
const URL_BASE = ["safeHref", "pageHref", "fileUrl", "encodeURIComponent"]
const MARK_CALLS = ["joinHtml", "raw", "linkHtml"]
const STRING_METHODS = ["replace", "replaceAll", "slice", "substring", "substr", "trim", "trimStart", "trimEnd", "split", "includes", "startsWith", "endsWith", "indexOf", "lastIndexOf", "concat", "toLowerCase", "toUpperCase", "match", "matchAll", "padStart", "padEnd", "charAt", "at", "search", "localeCompare", "normalize", "repeat"]

// Whether a template is html`…` (the tag right before its backtick).
export const isHtml = (js: string, t: Template) => /(?:^|[^\w$.])html\s*$/.test(js.slice(Math.max(0, t.start - 12), t.start))
// Any tag at all (html`…`, css`…`, String.raw`…`).
const isTagged = (js: string, t: Template) => /[\w$)\]]\s*$/.test(js.slice(Math.max(0, t.start - 30), t.start)) && !/(?:^|[^\w$])(return|typeof|in|of|case|else|do|yield|await|void|delete|new|throw)\s*$/.test(js.slice(Math.max(0, t.start - 30), t.start))

type Const = { kind: "literal" | "object"; nullProto: boolean }

export class FileInfo {
	js: string
	all: Template[]
	spans: Spans = { strings: [], comments: [] }
	code: Uint8Array
	lineOf: (i: number) => number
	tAt = new Map<number, Template>()
	tEndAt = new Map<number, Template>()
	sAt = new Map<number, number>()
	sEndAt = new Map<number, number>()
	cAt = new Map<number, number>()
	cEndAt = new Map<number, number>()
	depth: Int32Array
	fns = new Set<string>()
	vars = new Set<string>()
	arrays = new Set<string>()
	urlFns = new Set<string>()
	consts = new Map<string, Const>()
	imports = new Map<string, { from: string; name: string }>()
	exportsHtml = new Set<string>()
	constCache = new Map<string, Const | null>()

	constructor(public file: string, text: string) {
		this.js = jsOf(file, text)
		const js = this.js
		this.lineOf = lineIndex(js)
		this.all = scanTemplates(js, this.lineOf, this.spans)
		for (const t of this.all) { this.tAt.set(t.start, t); this.tEndAt.set(t.end - 1, t) }
		for (const [a, b] of this.spans.strings) { this.sAt.set(a, b); this.sEndAt.set(b - 1, a) }
		for (const [a, b] of this.spans.comments) { this.cAt.set(a, b); this.cEndAt.set(b - 1, a) }
		this.code = new Uint8Array(js.length + 1).fill(1)
		for (const [a, b] of [...this.spans.strings, ...this.spans.comments]) this.code.fill(0, a, b)
		for (const t of [...this.all].sort((a, b) => a.start - b.start)) { this.code.fill(0, t.start, t.end); for (const x of t.exprs) this.code.fill(1, x.start, x.start + x.text.length) }
		// Brace depth at each position (code only), for "module level".
		this.depth = new Int32Array(js.length + 1)
		let d = 0
		for (let k = 0; k < js.length; k++) { this.depth[k] = d; if (!this.code[k]) continue; const c = js[k]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d = Math.max(0, d - 1) }
		for (const m of js.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](?:\.\/|\/)([\w-]+\.js)["']/g)) {
			for (const part of m[1].split(",")) { const [name, as] = part.trim().split(/\s+as\s+/); if (name) this.imports.set((as ?? name).trim(), { from: m[2], name: name.trim() }) }
		}
	}

	// Skip a template, string, comment or regex starting at k (forward): the index of its last char, or k.
	skipFwd(k: number): number {
		const t = this.tAt.get(k); if (t) return t.end - 1
		const s = this.sAt.get(k); if (s !== undefined) return s - 1
		const c = this.cAt.get(k); if (c !== undefined) return c - 1
		return k
	}
	skipBack(k: number): number {
		const t = this.tEndAt.get(k); if (t) return t.start
		const s = this.sEndAt.get(k); if (s !== undefined) return s
		const c = this.cEndAt.get(k); if (c !== undefined) return c
		return k
	}
	matchParen(open: number): number {
		let d = 0
		for (let k = open; k < this.js.length; k++) {
			k = this.skipFwd(k)
			const c = this.js[k]
			if ("([{".includes(c)) d++
			else if (")]}".includes(c) && --d === 0) return k
		}
		return -1
	}
	// The span [from, to) where `name`, used at `at`, lives: the innermost enclosing { } block that declares it (const,
	// let or var at the block's own level, destructured too, or a parameter of the function the block is the body of).
	// Undeclared: the whole file. A shadowing declaration in a nested block stays in the span, so it errs to flagging.
	scopeOf(at: number, name: string): [number, number] {
		const js = this.js
		const id = name.replace(/\$/g, "\\$")
		const word = new RegExp(String.raw`(^|[^\w$])${id}($|[^\w$])`)
		for (let k = at - 1; k >= 0; k--) {
			k = this.skipBack(k)
			if (js[k] !== "{" || !this.code[k] || this.depth[k] >= this.depth[at]) continue
			const close = this.matchParen(k)
			if (close < at) continue
			const own = this.depth[k] + 1
			for (const m of js.slice(k + 1, close).matchAll(/(^|[^\w$.])(?:const|let|var)\s*([{[]?)/g)) {
				const d = k + 1 + m.index! + m[1].length
				if (!this.code[d] || this.depth[d] !== own) continue
				const after = d + m[0].length - m[1].length
				const names = m[2] ? this.mask(after - 1, this.matchParen(after - 1) + 1) : this.mask(after, this.exprEnd(after, ";"))
				if (m[2] ? word.test(names) : splitTop(names, /^,/).some((decl) => new RegExp(String.raw`^\s*${id}\s*(=|$)`).test(decl))) return [k, close + 1]
			}
			// The block is a function body: its parameters, in (…) => {, function f(…) {, or a single x => {.
			const head = js.slice(Math.max(0, k - 300), k)
			const arrow1 = new RegExp(String.raw`(^|[^\w$])${id}\s*=>\s*$`).test(head)
			const pm = /\)\s*(=>)?\s*$/.exec(head)
			if (arrow1) return [k, close + 1]
			if (pm) {
				const shut = k - head.length + pm.index
				let open = -1
				for (let j = shut - 1, d = 0; j >= 0; j--) { j = this.skipBack(j); if (js[j] === ")") d++; else if (js[j] === "(") { if (d === 0) { open = j; break } d-- } }
				const isFn = open >= 0 && (pm[1] || /(^|[^\w$.])function\b[\s\w$*]*$|(^|[^\w$.])(?!if$|for$|while$|switch$|catch$)[\w$]+\s*$/.test(js.slice(Math.max(0, open - 60), open)))
				if (isFn && splitTop(this.mask(open + 1, shut), /^,/).some((p) => new RegExp(String.raw`^\s*(\.\.\.)?${id}\s*(=|$)`).test(p) || (/^[{[]/.test(p.trim()) && word.test(p)))) return [k, close + 1]
			}
		}
		return [0, js.length]
	}
	// The masked text of [a, b): html`…` as H, other templates as T, strings as S, comments and regexes dropped.
	mask(a: number, b: number): string {
		let out = ""
		for (let k = a; k < b; k++) {
			const t = this.tAt.get(k)
			if (t) { if (isHtml(this.js, t) && out.endsWith("html")) out = out.slice(0, -4) + "H"; else out += "T"; k = t.end - 1; continue }
			const s = this.sAt.get(k); if (s !== undefined) { out += "S"; k = s - 1; continue }
			const c = this.cAt.get(k); if (c !== undefined) { out += " "; k = c - 1; continue }
			out += this.js[k]
		}
		return out.replace(/\s+/g, " ").trim()
	}
	// The end of the expression starting at `from` (a ; or a statement's newline at depth 0, or an unmatched closer).
	exprEnd(from: number, stopAt = ",;"): number {
		let d = 0
		for (let k = from; k < this.js.length; k++) {
			k = this.skipFwd(k)
			const c = this.js[k]
			if ("([{".includes(c)) d++
			else if (")]}".includes(c)) { if (d === 0) return k; d-- }
			else if (d === 0 && stopAt.includes(c)) return k
			else if (d === 0 && c === "\n") {
				const before = this.js.slice(Math.max(from, k - 40), k).replace(/\s+$/, "")
				const after = this.js.slice(k + 1, k + 40).replace(/^\s+/, "")
				if (!/[+\-*/%&|?:=,(.[]$|=>$/.test(before) && !/^([+\-*/%&|?:.)\]]|=>)/.test(after) && !/^\?\?/.test(after)) return k
			}
		}
		return this.js.length
	}
	// The bounds of a + operand left of position p (the + itself) and right of it.
	operandLeft(p: number): number {
		let d = 0, k = p - 1
		for (; k >= 0; k--) {
			k = this.skipBack(k)
			const c = this.js[k]
			if (")]}".includes(c)) d++
			else if ("([{".includes(c)) { if (d === 0) break; d-- }
			else if (d === 0) {
				if (",;?:+-".includes(c) && !(c === "-" && this.js[k - 1] === "-")) break
				if (c === "=" && !"=!<>".includes(this.js[k - 1]) && this.js[k + 1] !== "=") break
				if ((c === "&" && this.js[k - 1] === "&") || (c === "|" && this.js[k - 1] === "|") || (c === "?" && this.js[k - 1] === "?") || (c === ">" && this.js[k - 1] === "=")) break
				if (c === "\n" && !/^\s*[.?]/.test(this.js.slice(k + 1, p))) break
				if (/[^\w$](return|throw|case)$/.test(" " + this.js.slice(Math.max(0, k - 6), k + 1))) break
			}
		}
		return k + 1
	}
	operandRight(p: number): number {
		let d = 0, k = p + 1
		for (; k < this.js.length; k++) {
			k = this.skipFwd(k)
			const c = this.js[k]
			if ("([{".includes(c)) d++
			else if (")]}".includes(c)) { if (d === 0) break; d-- }
			else if (d === 0) {
				if (",;?:+".includes(c)) break
				if (c === "-" && this.js[k + 1] !== "-") break
				if (c === "=" && this.js[k + 1] !== "=" ) { if (this.js[k - 1] !== "!" && this.js[k - 1] !== "=") break }
				if ((c === "&" && this.js[k + 1] === "&") || (c === "|" && this.js[k + 1] === "|")) break
				if (c === "\n" && !/^\s*[.?]/.test(this.js.slice(k + 1, k + 40))) break
			}
		}
		return k
	}
	// The receiver of a method call at the "." at `dot`: back over a member/call chain.
	receiverStart(dot: number): number {
		let k = dot - 1
		for (;;) {
			while (k >= 0 && /\s/.test(this.js[k])) k--
			const c = this.js[k]
			if (this.tEndAt.has(k)) { k = this.tEndAt.get(k)!.start - 1; if (this.js.slice(k - 3, k + 1) === "html") k -= 4; continue }
			if (this.sEndAt.has(k)) { k = this.sEndAt.get(k)! - 1; continue }
			if (c === ")" || c === "]") {
				let d = 0
				for (; k >= 0; k--) { k = this.skipBack(k); const ch = this.js[k]; if (ch === ")" || ch === "]") d++; else if (ch === "(" || ch === "[") { if (--d === 0) break } }
				const opener = this.js[k]
				k--
				while (k >= 0 && /\s/.test(this.js[k])) k--
				if (opener === "(" && !/[\w$)\]]/.test(this.js[k] ?? "")) return k + 1
				if (opener === "[" && !/[\w$)\].]/.test(this.js[k] ?? "")) return k + 1
				continue
			}
			if (/[\w$]/.test(c ?? "")) {
				while (k >= 0 && /[\w$]/.test(this.js[k])) k--
				if (this.js[k] === ".") { k -= this.js[k - 1] === "?" ? 2 : 1; continue }
				return k + 1
			}
			return k + 1
		}
	}
}

// ── What a masked expression is ─────────────────────────────────────────────────────────────────────────────────────
function leaves(e: string): string[] {
	e = e.trim()
	while (e.startsWith("(") && balancedCall(`f${e}`, ["f"])) e = e.slice(1, -1).trim()
	const alts = splitTop(e, /^(\|\||\?\?)/)
	if (alts.length > 1 && !alts.some((a) => topLevel(a, "?") > 0)) return alts.flatMap(leaves)
	const q = topLevel(e, "?")
	if (q > 0) { const rest = e.slice(q + 1), c = topLevelColon(rest); if (c > 0) return [...leaves(rest.slice(0, c)), ...leaves(rest.slice(c + 1))] }
	const and = splitTop(e, /^&&/)
	if (and.length > 1) return leaves(and.at(-1)!)
	return [e]
}
const callee = (leaf: string): string | null => {
	const m = /^(?:await\s+)?((?:[\w$]+\??\.)*([\w$]+))\s*\(/.exec(leaf)
	return m && balancedCall(`${m[1].replace(/\?\./g, ".")}${leaf.slice(m[0].length - 1)}`.replace(/^await\s+/, ""), [m[1].replace(/\?\./g, ".")]) ? m[2] : null
}

export class Project {
	files = new Map<string, FileInfo>()
	constructor(texts: Map<string, string>) {
		for (const [f, t] of texts) this.files.set(f, new FileInfo(f, t))
		// Fixpoint over every file: functions returning markup, variables and arrays holding it, URL functions.
		for (let round = 0; round < 6; round++) {
			let changed = false
			for (const fi of this.files.values()) if (this.learn(fi)) changed = true
			if (!changed) break
		}
	}
	// Is a name (called, in this file) a function returning markup?
	fnIsHtml(fi: FileInfo, name: string): boolean {
		if (fi.fns.has(name)) return true
		const imp = fi.imports.get(name)
		if (imp) return this.files.get(imp.from)?.fns.has(imp.name) ?? false
		// A member call (team.threadsHtml, PC.team.threadsHtml): an exported builder of any page module.
		return false
	}
	memberFnIsHtml(name: string): boolean { return [...this.files.values()].some((f) => f.exportsHtml.has(name)) }
	htmlish(fi: FileInfo, masked: string): boolean {
		return leaves(masked).some((l) => {
			if (/^H$/.test(l)) return true
			const c = callee(l)
			if (c) {
				if (MARK_CALLS.includes(c) && /^(joinHtml|raw|linkHtml)\(/.test(l)) return true
				if (/^[\w$]+\(/.test(l)) return this.fnIsHtml(fi, c)
				return this.memberFnIsHtml(c)
			}
			if (/^[\w$]+$/.test(l)) return fi.vars.has(l)
			return false
		})
	}
	urlish(fi: FileInfo, masked: string): boolean {
		const ls = leaves(masked)
		return ls.some((l) => l !== "S") && ls.every((l) => {
			if (l === "S") return true
			const c = callee(l)
			if (c && /^[\w$]+\(/.test(l)) return URL_BASE.includes(c) || fi.urlFns.has(c)
			return false
		})
	}
	// A body expression's leaves, for function definitions (arrow expression body, or each return in a block).
	bodies(fi: FileInfo, after: number): [number, number][] {
		const js = fi.js
		let k = after
		while (/\s/.test(js[k])) k++
		if (js[k] === "{") {
			const close = fi.matchParen(k)
			const out: [number, number][] = []
			for (const m of js.slice(k, close).matchAll(/(^|[^\w$.])return\b/g)) {
				const at = k + m.index! + m[0].length
				if (!fi.code[at - 1]) continue
				out.push([at, fi.exprEnd(at, ";")])
			}
			return out
		}
		return [[k, fi.exprEnd(k)]]
	}
	learn(fi: FileInfo): boolean {
		const js = fi.js
		const before = fi.fns.size + fi.vars.size + fi.arrays.size + fi.urlFns.size
		// Functions: const f = (…) => …, const f = x => …, function f(…) { … }.
		for (const m of js.matchAll(/(?:^|[^\w$.])(?:(export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\(|([\w$]+)\s*=>))|(?:^|[^\w$.])(export\s+)?(?:async\s+)?function\s+([\w$]+)\s*\(/g)) {
			const at = m.index! + m[0].length - 1
			if (!fi.code[at]) continue
			const name = m[2] ?? m[5]
			const exported = Boolean(m[1] ?? m[4])
			let bodyAt: number
			if (m[5]) { const close = fi.matchParen(at); bodyAt = close + 1 }
			else if (m[3]) bodyAt = at + 1 + (js.slice(at + 1).match(/^\s*=>/)?.[0].length ?? 0)
			else {
				const close = fi.matchParen(at)
				const arrow = /^\s*=>/.exec(js.slice(close + 1))
				if (!arrow) continue
				bodyAt = close + 1 + arrow[0].length
			}
			const bodies = this.bodies(fi, bodyAt)
			if (!bodies.length) continue
			const masks = bodies.map(([a, b]) => fi.mask(a, b))
			if (masks.some((x) => this.htmlish(fi, x))) { fi.fns.add(name); if (exported) fi.exportsHtml.add(name) }
			// A URL function: every return a URL helper, or a template that starts with one (src = (f) => `${file(f)}?v=…`).
			const urlTemplate = (a: number) => { const t = fi.tAt.get(a); return t && !isTagged(js, t) && t.quasis[0] === "" && t.exprs.length > 0 && this.urlish(fi, fi.mask(t.exprs[0].start, t.exprs[0].start + t.exprs[0].text.length)) && t.exprs.slice(1).every((x) => this.urlish(fi, fi.mask(x.start, x.start + x.text.length)) || /^encodeURIComponent\(/.test(x.text.trim())) }
			if (bodies.every(([a, b], i) => this.urlish(fi, masks[i]) || (urlTemplate(a) && fi.mask(a, b) === "T"))) fi.urlFns.add(name)
		}
		// Variables: const x = …, x = … (any assignment holding markup makes the name hold markup).
		for (const m of js.matchAll(/(?:^|[^\w$.])(?:(?:const|let|var)\s+)?([\w$]+)\s*=(?![=>])/g)) {
			const at = m.index! + m[0].length
			if (!fi.code[at - 1]) continue
			const name = m[1]
			if (["const", "let", "var", "return"].includes(name)) continue
			const end = fi.exprEnd(at)
			const masked = fi.mask(at, end)
			if (/^(\(|[\w$]+\s*=>|async\b|function\b)/.test(masked) && /=>|function/.test(masked.slice(0, 80))) continue
			if (this.htmlish(fi, masked)) fi.vars.add(name)
			// Arrays of markup: [H, …], x.map(cb returning markup), and .push(markup) below.
			if (masked.startsWith("[") && splitTop(masked.slice(1, -1), /^,/).some((el) => this.htmlish(fi, el))) fi.arrays.add(name)
			if (this.mapsToHtml(fi, at, end)) fi.arrays.add(name)
		}
		for (const m of js.matchAll(/(?:^|[^\w$.])([\w$]+)\.push\(/g)) {
			const open = m.index! + m[0].length - 1
			if (!fi.code[open]) continue
			const close = fi.matchParen(open)
			if (splitTop(fi.mask(open + 1, close), /^,/).some((el) => this.htmlish(fi, el))) fi.arrays.add(m[1])
		}
		return fi.fns.size + fi.vars.size + fi.arrays.size + fi.urlFns.size !== before
	}
	// Whether the expression [a, b) ends with .map(cb) (maybe then .filter/.slice/.reverse) where cb returns markup.
	mapsToHtml(fi: FileInfo, a: number, b: number): boolean {
		const js = fi.js
		let end = b
		while (end > a && /\s/.test(js[end - 1])) end--
		for (;;) {
			if (js[end - 1] !== ")") return false
			// find the matching (
			let d = 0, k = end - 1
			for (; k >= a; k--) { k = fi.skipBack(k); const c = js[k]; if (c === ")") d++; else if (c === "(" && --d === 0) break }
			const name = /\.([\w$]+)\s*$/.exec(js.slice(Math.max(a, k - 30), k))?.[1]
			if (name === "filter" || name === "slice" || name === "reverse" || name === "concat") { end = k - name.length - 1; while (end > a && /\s/.test(js[end - 1])) end--; continue }
			if (name !== "map" && name !== "flatMap") return false
			const arg = fi.mask(k + 1, end - 1)
			if (/^[\w$]+$/.test(arg)) return this.fnIsHtml(fi, arg)
			const arrow = /=>/.exec(js.slice(k + 1, end - 1))
			if (!arrow) return false
			return this.bodies(fi, k + 1 + arrow.index + 2).some(([p, q]) => this.htmlish(fi, fi.mask(p, q)))
		}
	}
	// raw()'s argument: a string literal, or a name (with .member or [key]) resolving to a module-level const that is a
	// literal or an object of literals; a [key] lookup needs the object made with __proto__: null.
	constOf(fi: FileInfo, name: string, seen = new Set<string>()): Const | null {
		const key = `${fi.file}:${name}`
		if (fi.constCache.has(key)) return fi.constCache.get(key)!
		if (seen.has(key)) return null
		seen.add(key)
		let out: Const | null = null
		const imp = fi.imports.get(name)
		if (imp) { const other = this.files.get(imp.from); out = other ? this.constOf(other, imp.name, seen) : null }
		else {
			// const NAME = … or const A = …, NAME = … (a line that declares with const), at module level.
			for (const m of fi.js.matchAll(new RegExp(String.raw`(?:(?:^|[^\w$.])(?:export\s+)?const\s+|,\s*)${name.replace(/\$/g, "\\$")}\s*=(?![=>])\s*`, "g"))) {
				const at = m.index! + m[0].length
				if (!fi.code[at - 1] || fi.depth[at] !== 0) continue
				if (!/const\s/.test(m[0]) && !/^\s*(export\s+)?const\s/.test(fi.js.slice(fi.js.lastIndexOf("\n", m.index!) + 1, m.index!))) continue
				out = this.constInit(fi, at, seen)
				break
			}
		}
		fi.constCache.set(key, out)
		return out
	}
	constInit(fi: FileInfo, at: number, seen: Set<string>): Const | null {
		const js = fi.js
		const t = fi.tAt.get(at)
		if (fi.sAt.has(at)) return { kind: "literal", nullProto: false }
		if (t) return !isTagged(js, t) && t.exprs.every((x) => { const e = x.text.trim(); return /^[\w$]+$/.test(e) && this.constOf(fi, e, seen)?.kind === "literal" }) ? { kind: "literal", nullProto: false } : null
		if (js[at] === "{") {
			const close = fi.matchParen(at)
			const body = js.slice(at + 1, close)
			let nullProto = false
			// Each value: a literal, a template of constants, or a nested object of literals.
			let k = at + 1
			const parts: [number, number][] = []
			let d = 0, from = k
			for (; k < close; k++) { k = fi.skipFwd(k); const c = js[k]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--; else if (d === 0 && c === ",") { parts.push([from, k]); from = k + 1 } }
			parts.push([from, close])
			for (const [a, b] of parts) {
				// The entry's text with comments blanked (same length, so offsets hold).
				let seg = ""
				for (let q = a; q < b; q++) { const ce = fi.cAt.get(q); if (ce !== undefined) { seg += " ".repeat(ce - q); q = ce - 1 } else seg += js[q] }
				if (!seg.trim()) continue
				const colon = /^\s*(?:[\w$]+|"[^"]*"|'[^']*'|\[[^\]]*\])\s*:\s*/.exec(seg)
				if (!colon) return null
				if (/^\s*__proto__\s*:\s*null\s*$/.test(seg)) { nullProto = true; continue }
				const v = a + colon[0].length
				const inner = this.constInit(fi, v, seen)
				if (!inner || fi.exprEnd(v) < b - (seg.length - seg.trimEnd().length)) { if (!inner) return null }
			}
			void body
			return { kind: "object", nullProto }
		}
		return null
	}
	rawOk(fi: FileInfo, arg: string, at: number): boolean {
		const js = fi.js
		const a = at
		if (fi.sAt.has(a) && fi.sAt.get(a) === a + arg.length) return true
		const m = /^([\w$]+)((?:\.[\w$]+)*)(\[[\w$.?]+\])?$/.exec(arg.trim())
		if (!m) return false
		const c = this.constOf(fi, m[1])
		if (!c) return false
		if (m[3]) return c.kind === "object" && c.nullProto
		void js
		return true
	}
}

/** Every finding in one file. `texts` is every page module (for imports and exported builders). */
const projects = new WeakMap<Map<string, string>, Project>()
export function findUnescaped(file: string, text: string, allowed: Allowed = () => false, texts?: Map<string, string>): Finding[] {
	let project = texts ? projects.get(texts) : undefined
	if (!project) { project = new Project(texts ?? new Map([[file, text]])); if (texts) projects.set(texts, project) }
	const fi = project.files.get(file) ?? new FileInfo(file, text)
	if (!project.files.has(file)) project.files.set(file, fi)
	return findIn(project, fi, allowed)
}

function findIn(project: Project, fi: FileInfo, allowed: Allowed): Finding[] {
	const { js, all, file } = fi
	const found: Finding[] = []
	const add = (start: number, end: number, why: string) => { if (!found.some((f) => (f.start === start && f.why === why) || (why.includes(".join()") && f.why.includes(".join()") && f.start < end && start < f.end))) found.push({ file, line: fi.lineOf(start), expr: js.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 160), start, end, why }) }
	const exprOf = (x: Interp) => fi.mask(x.start, x.start + x.text.length)

	for (const t of all) {
		const tagged = isHtml(js, t)
		if (!tagged && !isTagged(js, t) && (t.sink || isMarkup(t))) { add(t.start, Math.min(t.end, t.start + 80), "markup not built with html``"); continue }
		if (!tagged) {
			// A plain template holding markup: the markup becomes text (or, written to a sink, trusted by nothing).
			if (!isTagged(js, t)) for (const x of t.exprs) if (project.htmlish(fi, exprOf(x)) && !allowed(exprOf(x))) add(x.start, x.start + x.text.length, "a plain template holds markup: it turns to text; use html``")
			continue
		}
		t.exprs.forEach((x, k) => {
			const masked = exprOf(x)
			if (allowed(masked)) return
			if (URL_ATTR.test(t.quasis[k].slice(-40)) && !project.urlish(fi, masked)) return add(x.start, x.start + x.text.length, "a link's value needs safeHref/pageHref/fileUrl")
			if (/(^|[^\w$.])esc\(/.test(masked)) return add(x.start, x.start + x.text.length, "esc() inside html`` escapes twice")
			if (/\.join\([^()]*\)\s*$/.test(masked) && !/^joinHtml\(/.test(masked)) return add(x.start, x.start + x.text.length, "a .join() of markup shows as text: use joinHtml()")
		})
	}
	// + with markup on either side: the result is a plain string.
	for (let k = 0; k < js.length; k++) {
		if (!fi.code[k] || js[k] !== "+" || js[k + 1] === "+" || js[k - 1] === "+" || js[k + 1] === "=") continue
		let pk = k - 1
		while (pk >= 0 && /\s/.test(js[pk])) pk--
		const prev = js[pk] ?? ""
		if (/[=(,?:&|!+\-*/%<>{[]/.test(prev)) continue // unary
		const l = fi.operandLeft(k), r = fi.operandRight(k)
		const L = fi.mask(l, k), R = fi.mask(k + 1, r)
		if ((project.htmlish(fi, L) || project.htmlish(fi, R)) && !allowed(`${L} + ${R}`)) add(l, r, "markup joined with +: it turns to text; build it with html``")
	}
	// String methods and .join on markup (SafeHtml has none; a .join of SafeHtml items is text).
	for (const m of js.matchAll(/\.([\w$]+)\(/g)) {
		const dot = m.index!
		if (!fi.code[dot]) continue
		const method = m[1]
		if (!STRING_METHODS.includes(method) && method !== "join") continue
		const rs = fi.receiverStart(dot)
		const recv = fi.mask(rs, dot)
		if (method === "join") {
			const name = /^[\w$]+$/.test(recv) ? recv : null
			const element = (el: string) => { el = el.trim(); return el.startsWith("...") ? fi.arrays.has(el.slice(3).trim()) : project.htmlish(fi, el) }
			if ((name && fi.arrays.has(name)) || project.mapsToHtml(fi, rs, dot) || (recv.startsWith("[") && splitTop(recv.slice(1, -1), /^,/).some(element))) {
				if (!allowed(`${recv}.join`)) add(rs, fi.matchParen(dot + m[0].length - 1) + 1, "a .join() of markup turns it to text: use joinHtml()")
			}
			continue
		}
		if (project.htmlish(fi, recv) && !allowed(`${recv}.${method}`)) add(rs, dot + m[0].length, `.${method}() on markup (SafeHtml has no string methods)`)
	}
	// esc() outside a sink's own value: html`…` escapes, so an esc() string that reaches it is escaped twice.
	for (const m of js.matchAll(/(^|[^\w$.])esc\(/g)) {
		const at = m.index! + m[0].length - 4
		if (!fi.code[at] || /(innerHTML|outerHTML)\s*\+?=\s*$|insertAdjacentHTML\([^,]*,\s*$|say\(\s*$/.test(js.slice(Math.max(0, at - 40), at))) continue
		if (!allowed(js.slice(at, at + 60))) add(at, at + 40, "esc() outside a sink: let html`` escape it")
	}
	// raw() of anything but a constant.
	for (const m of js.matchAll(/(^|[^\w$.])raw\(/g)) {
		const open = m.index! + m[0].length - 1
		if (!fi.code[open]) continue
		const close = fi.matchParen(open)
		const arg = js.slice(open + 1, close)
		if (!project.rawOk(fi, arg, open + 1 + (arg.length - arg.trimStart().length)) && !allowed(`raw(${arg})`)) add(open - 3, close + 1, "raw() of something that isn't a constant")
	}
	// Sinks given a +, or a name holding a plain template with values.
	for (const m of js.matchAll(/\.(?:innerHTML|outerHTML)\s*\+?=(?!=)\s*|\.insertAdjacentHTML\(\s*["'][\w-]+["']\s*,\s*/g)) {
		const from = m.index! + m[0].length
		if (!fi.code[m.index!]) continue
		const end = fi.exprEnd(from, ";")
		let rhs = js.slice(from, end)
		if (m[0].startsWith(".insertAdjacentHTML")) rhs = rhs.replace(/\)\s*$/, "")
		const masked = fi.mask(from, from + rhs.length)
		if (splitTop(masked, /^\+(?!\+)/).length > 1 && !allowed(masked)) add(from, end, "a sink given a + concatenation: build it with html``")
		const name = /^\s*([\w$]+)\s*$/.exec(rhs)?.[1]
		if (name && !allowed(name)) for (const t of assignedTo(js, all, name, fi.scopeOf(m.index!, name))) if (!isTagged(js, t) && t.exprs.length) add(t.start, Math.min(t.end, t.start + 80), `a sink is given ${name}, a plain template with values: use html\`\``)
	}
	return found.sort((a, b) => a.start - b.start)
}

// ── Small expression helpers on masked text ────────────────────────────────────────────────────────────────────────
function balancedCall(e: string, names: string[]): boolean {
	const m = /^([\w$.]+)\s*\(/.exec(e)
	if (!m || !names.includes(m[1])) return false
	let d = 0
	for (let k = m[0].length - 1; k < e.length; k++) {
		if (e[k] === "(") d++
		else if (e[k] === ")") { d--; if (d === 0) return k === e.length - 1 }
	}
	return false
}
function splitTop(e: string, op: RegExp): string[] {
	const out: string[] = []
	let d = 0, from = 0
	for (let k = 0; k < e.length; k++) {
		const c = e[k]
		if ("([{".includes(c)) d++
		else if (")]}".includes(c)) d--
		else if (d === 0) { const m = op.exec(e.slice(k)); if (m) { out.push(e.slice(from, k)); k += m[0].length - 1; from = k + 1 } }
	}
	out.push(e.slice(from))
	return out
}
const topLevel = (e: string, ch: string): number => {
	let d = 0
	for (let k = 0; k < e.length; k++) {
		const c = e[k]
		if ("([{".includes(c)) d++
		else if (")]}".includes(c)) d--
		else if (d === 0 && c === ch && !(ch === "?" && (e[k + 1] === "?" || e[k + 1] === "." || e[k - 1] === "?"))) return k
	}
	return -1
}
const topLevelColon = (e: string): number => {
	let d = 0, q = 0
	for (let k = 0; k < e.length; k++) {
		const c = e[k]
		if ("([{".includes(c)) d++
		else if (")]}".includes(c)) d--
		else if (d === 0 && c === "?" && e[k + 1] !== "?" && e[k + 1] !== "." && e[k - 1] !== "?") q++
		else if (d === 0 && c === ":") { if (q === 0) return k; q-- }
	}
	return -1
}

// The templates on the right of `name = …` / `const name = …` (to the end of that statement): what the name holds.
// The templates assigned to `name` within [from, to): the scope that declares it (FileInfo.scopeOf).
function assignedTo(js: string, all: Template[], name: string, [lo, hi]: [number, number] = [0, js.length]): Template[] {
	const out: Template[] = []
	const re = new RegExp(String.raw`(?:^|[^\w$.])${name.replace(/\$/g, "\\$")}\s*\+?=(?![=>])`, "g")
	for (let m; (m = re.exec(js)); ) {
		if (m.index < lo || m.index >= hi) continue
		const from = m.index + m[0].length
		const end = statementEnd(js, all, from)
		out.push(...all.filter((t) => t.start >= from && t.start < end && !all.some((u) => u.start >= from && u.start < t.start && t.end <= u.end)))
	}
	return out
}
function statementEnd(js: string, all: Template[], from: number): number {
	let d = 0
	for (let k = from; k < js.length; k++) {
		const t = all.find((x) => x.start === k)
		if (t) { k = t.end - 1; continue }
		const c = js[k]
		if (c === '"' || c === "'") { k++; while (k < js.length && js[k] !== c && js[k] !== "\n") { if (js[k] === "\\") k++; k++ } continue }
		if ("([{".includes(c)) d++
		else if (")]}".includes(c)) { if (d === 0) return k; d-- }
		else if (d === 0 && c === ";") return k
		else if (d === 0 && c === "\n" && !/^\s*([?:+.|&,]|=>)/.test(js.slice(k + 1, k + 40)) && !/([?:+|&,=(]|=>)\s*$/.test(js.slice(Math.max(from, k - 40), k))) return k
	}
	return js.length
}
