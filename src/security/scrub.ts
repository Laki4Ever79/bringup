// Secret scan: before a design is served publicly, find keys, private keys, .env files and Wi-Fi passwords in its files.
import { closeSync, openSync, readSync, statSync } from "node:fs"
import { StringDecoder } from "node:string_decoder"
import { gunzipSync, inflateRawSync } from "node:zlib"
import { basename, extname, join } from "node:path"
import { isSecretFileName } from "../connector/protocol.ts"

export interface SecretHit {
	path: string
	line: number
	kind: SecretKind
	// A hit inside a zip or tar member (path `<archive>!<member>`): the synced file it is in, which is what holds the design.
	file?: string
}

export type SecretKind =
	| "api-key"
	| "openai-key"
	| "anthropic-admin-key"
	| "digitalocean-token"
	| "github-pat"
	| "google-api-key"
	| "stripe-key"
	| "polar-token"
	| "npm-token"
	| "slack-webhook"
	| "huggingface-token"
	| "groq-key"
	| "replicate-token"
	| "sendgrid-key"
	| "gitlab-pat"
	| "tailscale-key"
	| "openrouter-key"
	| "telegram-bot-token"
	| "discord-bot-token"
	| "jwt"
	| "putty-key"
	| "auth-header"
	| "generic-secret"
	| "private-key"
	| "env-file"
	| "wifi-password"
	| "password"
	| "secret-file"
	| "unreadable"
	// A gzip that unpacks past GZ_MAX_OUT, or past GZ_RATIO times its own size: not unpacked, so it can't be cleared.
	| "too-large"
	// The file holds MAX_FILE_VALUES secret-looking values: the generic rule stopped there, so the file can't be cleared.
	| "scan-limit"

// Provider formats, most specific first; the first match on a line gives the hit's kind. The shapes follow the public
// token formats of each provider and the gitleaks rule set (https://github.com/gitleaks/gitleaks, MIT licence,
// Copyright (c) 2019 Zachary Rice; permission notice: the MIT licence's "Software is provided as is" terms apply to the ported ideas); the patterns here are re-written for line scanning, not copied verbatim.
// Wokwi CLI tokens have no documented format in this repo (the tests use a made-up value), so they rely on the generic rule.
const KEYS: [SecretKind, RegExp][] = [
	["anthropic-admin-key", /sk-ant-admin[\w-]{10,}/],
	["api-key", /sk-ant-[\w-]{20,}/],
	["openai-key", /sk-(?:proj|svcacct)-[\w-]{20,}/],
	["api-key", /sk-[A-Za-z0-9]{20,}/],
	["api-key", /gh[pousr]_[A-Za-z0-9]{30,}/],
	["api-key", /AKIA[0-9A-Z]{16}/],
	["api-key", /xox[bpas]-[\w-]{10,}/],
	["digitalocean-token", /do[por]_v1_[a-f0-9]{64}/],
	["github-pat", /github_pat_[A-Za-z0-9_]{82}/],
	["google-api-key", /AIza[\w-]{35}/],
	["stripe-key", /[rs]k_live_[A-Za-z0-9]{10,}/],
	["polar-token", /polar_[a-z]{2,4}_[A-Za-z0-9]{20,}/],
	["npm-token", /npm_[A-Za-z0-9]{36}/],
	// hf_ + 34 or more letters or digits (a longer future format too), word-bounded: hf_model, hf_token_path are code.
	["huggingface-token", /\bhf_[A-Za-z0-9]{34,}\b/],
	["groq-key", /gsk_[A-Za-z0-9]{52}/],
	["replicate-token", /r8_[A-Za-z0-9]{37}/],
	["sendgrid-key", /SG\.[\w-]{22}\.[\w-]{43}/],
	["gitlab-pat", /glpat-[\w-]{20}/],
	["tailscale-key", /tskey-[a-z]{3,10}-[A-Za-z0-9]{8,}(?:-[A-Za-z0-9]{16,})?/],
	["openrouter-key", /sk-or-v1-[a-f0-9]{64}/],
	["telegram-bot-token", /\d{8,10}:[A-Za-z0-9_-]{35}(?![\w-])/],
	["discord-bot-token", /[MNO][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,38}/],
	["jwt", /(?<![\w-])eyJ[A-Za-z0-9_-]{10,500}\.eyJ[A-Za-z0-9_-]{10,500}\.[A-Za-z0-9_-]{10,500}/],
	["putty-key", /PuTTY-User-Key-File-\d:/],
	["slack-webhook", /hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/],
]
// A secret-looking name assigned a long value: env, JSON, YAML or a C #define. Every quantifier is bounded and the rule runs
// only in a window of about 350 characters after each name hit, so no input can make it slow.
const NAME_HIT = /key|token|secret|password/gi
// Name hits whose value has been extracted and judged; hits with no assignment after them cost almost nothing and are not counted.
const MAX_VALUES = 500
// The same cap per FILE (audit S17-R5: 10 MB of key=<value> lines took ~1 s of scan). Only plausible values count, as per
// line, so decoys that could never pass can't use it up; past it the generic rule stops for the rest of that file, and the
// provider and password rules go on.
export const MAX_FILE_VALUES = 10_000
// After the name: up to 40 more name characters, an optional quote, then `=` or `:` (or whitespace before a QUOTED value,
// for `#define API_KEY "..."`; a bare `#define A B` is code). The value stops at whitespace or a quote.
const TAIL = /([\w.-]{0,40})["']?\s{0,20}(?:[:=]\s{0,20}["']?|\s{1,20}["'])([^\s"'`]{20,300})/y
const DOTTED_PATH = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+){2,}$/
// Template and code forms, anchored at the start of the value (a real password may contain $ ( < anywhere else).
const TEMPLATE = /^(?:\$\{[^}]*\}$|\$\([^)]*\)$|\$(?:[A-Z_][A-Z0-9_]*|[a-z_][a-z0-9_]*)$|<.*>$|process\.env|os\.environ|import\.meta\.env|\.\.\.)/
const PLACEHOLDER_WORD = /your|changeme|change_me|example|placeholder|redacted|dummy|sample|x{3,}|\*+/gi
// Names that hold identifiers, not secrets (tscircuit's "subcircuit_connectivity_map_key").
const NOT_SECRET_NAME = /_(?:map|connectivity)_key$/i
// Code, not a password: an identifier chain with a call or index (`le64toh(cmd->rand_val);`, `a.b.c[3]`), after any opening
// brackets. Applied only to weak values (no uppercase letter, or entropy under 4), so `Ab1(abc...)` stays a finding.
const CODE_VALUE = /^[A-Za-z_][\w.>-]*(?:[()[\]].*)?;?$/
const HEX_SECRET_NAME = /secret|token|password|api_?key|enc|sign|private|auth|master|session|cookie|jwt|key$/i
const ID_NAME = /(?:_id|\bid|uuid|guid|sha\d*|hash|commit|rev)$/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE36 = /^[a-z0-9_]{20,}$/
const HEX_PLAIN_NAME = /(?:_id|sha|hash|commit|rev)$/i

function entropy(v: string): number {
	const n = new Map<string, number>()
	for (const c of v) n.set(c, (n.get(c) ?? 0) + 1)
	let h = 0
	for (const k of n.values()) h -= (k / v.length) * Math.log2(k / v.length)
	return h
}

// Share of the value made of placeholder words: "changeme-changeme-1" is a placeholder, "Yo4urSampleX9kQ2mZ7vB3nT" is not.
function placeholderShare(v: string): number {
	let n = 0
	for (const m of v.matchAll(PLACEHOLDER_WORD)) n += m[0].length
	return n / v.length
}

function looksSecret(name: string, v: string): boolean {
	if (/keywords?$/i.test(name)) return false // a search term (a shop link's ?keywords=POLOLU-2843…), not a key
	if (ID_NAME.test(name)) return false // a UUID or hash under keyring_id, key_uuid, token_hash... names an object, it is not the secret
	// A .NET strong name's PublicKeyToken=<16 hex> (assembly references in .config, .csproj, and SharePoint's customXml in
	// every .docx that went through it) is public by design, never a secret. Exactly that name and 16 hex characters,
	// ending the value or followed by a quote or a closing tag (`</Assembly>`); anything else glued on is judged.
	if (/(?:^|[^A-Za-z])PublicKeyToken$/.test(name) && /^[0-9a-fA-F]{16}(?:$|["']|<\/)/.test(v)) return false
	if (UUID.test(v)) return HEX_SECRET_NAME.test(name)
	if (NOT_SECRET_NAME.test(name) && !/[A-Z]/.test(v)) return false // identifier names; a mixed-case value is not an identifier
	if (TEMPLATE.test(v) || KNOWN_PLACEHOLDERS.has(v) || placeholderShare(v) > 0.5) return false
	// A long hex value is a secret only next to a secret name; git ids, hashes and checksums keep their own names.
	if (/^[0-9a-fA-F]{32,}$/.test(v)) return HEX_SECRET_NAME.test(name) && !HEX_PLAIN_NAME.test(name)
	// A lowercase+digit token (base36) has only two classes; under a secret-looking name, 20+ chars with 4+ digits is enough.
	if (BASE36.test(v) && (v.match(/\d/g)?.length ?? 0) >= 4) return HEX_SECRET_NAME.test(name) && !HEX_PLAIN_NAME.test(name)
	// a.b.c identifiers and class paths (com.st.stm32cube.ide...) have only short words; a Discord-style token or JWT has a 20+ character mixed-case segment with a digit.
	if (DOTTED_PATH.test(v) && !v.startsWith("eyJ") && !v.split(".").some((x) => x.length >= 20 && /[a-z]/.test(x) && /[A-Z]/.test(x) && /\d/.test(x))) return false
	// A dot does not count as a symbol (it separates words); a real random token of 20+ characters almost always has a digit,
	// which is what tells it from a long CamelCase or snake_case identifier.
	const classes = +/[a-z]/.test(v) + +/[A-Z]/.test(v) + +/\d/.test(v) + +/[+\/=_~-]/.test(v)
	if (classes < 3 || !/\d/.test(v)) return false
	// Call and JSON-ish forms are rejected only when the value is weak, so a password that happens to start with [ or contain ( survives.
	const h = entropy(v)
	if (h < 3.5) return false
	// Weak values: an identifier-like token (lowercase, digits, `_` only) needs entropy 4.0; code-looking text needs an uppercase letter and 4.0.
	if (!/[A-Z]/.test(v) && /^[a-z0-9_]+$/.test(v) && h < 4) return false
	if ((!/[A-Z]/.test(v) || h < 4) && CODE_VALUE.test(v.replace(/^[([{]+/, ""))) return false
	return true
}

// Cheap pre-judgment: only values that could pass (a digit and 3 classes) count toward the per-line cap, so decoys cannot use it up.
function plausible(v: string): boolean {
	if (BASE36.test(v)) return (v.match(/\d/g)?.length ?? 0) >= 4
	return /\d/.test(v) && +/[a-z]/.test(v) + +/[A-Z]/.test(v) + +/\d/.test(v) + +/[^A-Za-z0-9]/.test(v) >= 3
}

// file: what is left of the file's MAX_FILE_VALUES, counted down here.
function genericSecret(text: string, file: { values: number }): boolean {
	NAME_HIT.lastIndex = 0
	let hits = 0
	for (let m = NAME_HIT.exec(text); m && hits < MAX_VALUES && file.values > 0; m = NAME_HIT.exec(text)) {
		let start = m.index
		while (start > 0 && m.index - start < 40 && /[\w.-]/.test(text[start - 1])) start--
		TAIL.lastIndex = m.index + m[0].length
		const t = TAIL.exec(text)
		if (!t) continue
		if (!plausible(t[2]) && !/^[0-9a-fA-F]{32,}$/.test(t[2])) continue
		hits++
		file.values--
		if (looksSecret(text.slice(start, m.index + m[0].length) + t[1], t[2])) return true
	}
	return false
}

// ---- Firmware and config passwords -------------------------------------------------------------------------------
// In C/C++/.ino, JSON/Python/JS, INI, YAML, .properties and .env files a quoted value of 4+ characters under a name with a
// password word in it (PASS, PASSWORD, PASSWD, PASSPHRASE, PSK as a whole word or camelCase part: WIFI_PASS, wifiPassword,
// .password, pass) is held, whatever its entropy: firmware passwords are short ("hunter22"). Placeholders are exempt. Every
// quantifier is bounded, and a name hit costs a constant amount of work.
const CODE_EXT = new Set([".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".hh", ".ino", ".pde", ".inc", ".ipp"])
const SCRIPT_EXT = new Set([".json", ".js", ".mjs", ".cjs", ".ts"])
const CONFIG_EXT = new Set([".ini", ".yaml", ".yml", ".properties", ".env", ".cfg", ".conf", ".toml"])
type Lang = "code" | "script" | "py" | "config" | "other"
function langOf(path: string): Lang {
	const base = basename(path).toLowerCase()
	const ext = extname(base)
	if (CODE_EXT.has(ext)) return "code"
	if (ext === ".py") return "py"
	if (SCRIPT_EXT.has(ext)) return "script"
	if (CONFIG_EXT.has(ext) || base === ".env" || base.startsWith(".env.")) return "config"
	return "other"
}
const PW_NAME = /pass(?:word|wd|phrase)?|psk/gi
// After the name: more identifier, an optional `[]`, up to two words (`PROGMEM`, `const`), then `=` or `:`; or (group 2, only
// valid for `#define NAME "value"`) whitespace before a quote.
const PW_TAIL = /([A-Za-z0-9_.]{0,40})["']?(?:\[\w{0,10}\])?(?:\s{1,20}\w{1,12}){0,2}\s{0,20}(?:[:=]{1,2}\s{0,20}|(\s{1,20})(?=\\?["']))/y
// A block-comment continuation or a config comment is prose, not an assignment.
const COMMENT_LINE = /^\s{0,200}(?:\*(?![\w(])|#(?!\s*define)|;)/
const DEFINE_BEFORE = /(?:^|\s)#\s{0,5}define\s{1,5}\w{0,40}$/
// Last word of the identifier: a length, size, file or hash, not the password itself.
const PW_NOT_VALUE = /(?:len|length|size|max|min|hash|sha|id|file|path|prompt|label|field|type|flag|count|enabled|required|url|hint|policy|offset|index|idx)$/i
const PW_PLACEHOLDER_WORD = /your|my|enter|type|here|the|password|passwd|passphrase|changeme|change_me|example|placeholder|redacted|dummy|sample|secret|x{3,}|\*+/gi
const PW_WORDS = new Set(["password", "passwd", "passphrase", "pass", "secret", "pwd", "null", "none", "nil", "empty", "undefined", "redacted", "todo", "tbd", "true", "false", "n/a", "admin", "guest", "root", "user", "default"]) // the last five are upstream default logins, e.g. grblHAL webui strcpy(admin_password, "admin")
// A placeholder is what tells the engineer to fill something in. "password123" and "MyPassword1" are real passwords.
function pwPlaceholder(v: string, quoted: boolean): boolean {
	if (v.length < 4) return true
	if (PW_WORDS.has(v.toLowerCase()) || KNOWN_PLACEHOLDERS.has(v)) return true
	if (/^(.)\1+$/.test(v) || /^[*#.x-]+$/i.test(v)) return true // 0000, ********, ----
	if (!quoted && (/^[A-Z_][A-Z0-9_]*$/.test(v) || /^!\w/.test(v))) return true // macro name; YAML tag (!secret x) // an unquoted macro name; a quoted "HUNTER22" is a password
	if (TEMPLATE.test(v) || /\$\{|%[sdi]|%\(\w+\)s|^@\w+@$|\{\{|\}\}|^<.*>$/.test(v)) return true
	let n = 0
	for (const m of v.matchAll(PW_PLACEHOLDER_WORD)) n += m[0].length
	const share = n / v.length
	// your-password, enter_password_here: separated words, mostly placeholder words. changeme: all placeholder, no digit.
	if (/[-_ .]/.test(v) && share > 0.5) return true
	return share >= 0.9 && !/\d/.test(v)
}
// Comments removed, so code after `/* x */` is judged and a commented-out assignment is not. A `/*` that never closes
// takes the rest of the line (a multi-line comment starts there).
function stripComments(text: string, lang: Lang): string {
	if (lang === "config") return text
	let out = ""
	let i = 0
	let q = ""
	while (i < text.length) {
		const c = text[i]
		if (q) {
			out += c
			if (c === "\\" && i + 1 < text.length) out += text[++i]
			else if (c === q) q = ""
			i++
		} else if (c === '"' || c === "'") {
			q = c
			out += c
			i++
		} else if (c === "/" && text[i + 1] === "*") {
			const e = text.indexOf("*/", i + 2)
			if (e < 0) break
			out += " "
			i = e + 2
		} else if (c === "/" && text[i + 1] === "/" && (i === 0 || text[i - 1] !== ":")) break
		else if (c === "#" && lang === "py") break
		else {
			out += c
			i++
		}
	}
	return out
}
// The value after `=`/`:`: a quoted string (also C-escaped `\"..\"` from -D flags), or, in config files, the rest of the
// line minus a ` #` / ` ;` comment.
function pwValue(text: string, from: number, lang: Lang): { v: string; quoted: boolean } | undefined {
	const q = /^\\?(["'])([^"'\n]{0,200}?)\\?\1/.exec(text.slice(from, from + 220))
	if (q) return { v: q[2], quoted: true }
	if (lang !== "config") return undefined
	const rest = /^([^\s"'#;].{0,199})/.exec(text.slice(from, from + 220))
	if (!rest) return undefined
	const cut = rest[1].search(/\s[#;]/) // a comment needs a space before it, so `hun#ter22` stays whole
	return { v: (cut < 0 ? rest[1] : rest[1].slice(0, cut)).trim(), quoted: false }
}
// Whether an identifier holds a password word (WIFI_PASS, wifiPassword, password; not compass, bypass, passed).
function hasPwWord(id: string): boolean {
	PW_NAME.lastIndex = 0
	for (let m = PW_NAME.exec(id); m; m = PW_NAME.exec(id)) if (wholeWord(id, m.index, m[0])) return true
	return false
}
function wholeWord(text: string, index: number, word: string): boolean {
	const prev = index > 0 ? text[index - 1] : ""
	const next = text[index + word.length] ?? ""
	const upper = word === word.toUpperCase()
	if (/[A-Za-z]/.test(prev) && !(word[0] === word[0].toUpperCase() && /[a-z0-9]/.test(prev) && !upper)) return false
	if (/[A-Za-z]/.test(next) && !(!upper && next === next.toUpperCase())) return false
	return true
}
const WIFI_CALL = /WiFi\.(?:begin|softAP)\(\s{0,10}(?:"[^"]{0,64}"|[\w.>-]{1,64}(?:\(\))?)\s{0,10},\s{0,10}"([^"]{0,200})"/
// Arduino storage: doc["password"] = "x", config["pass"] = "x", prefs.putString("wifi_pass", "x"), prefs.putBytes("psk", "x", n).
const INDEX_ASSIGN = /\[\s{0,5}["']([\w.-]{1,40})["']\s{0,5}\]\s{0,5}=\s{0,5}["']([^"']{0,200})["']/
const PUT_CALL = /\.put(?:String|Bytes|Chars)?\(\s{0,5}"([\w.-]{1,40})"\s{0,5},\s{0,5}"([^"]{0,200})"/
const COPY_CALL = /\b(?:strcpy|strncpy|strlcpy|memcpy|sprintf|snprintf)\(\s{0,10}(?:\(\s{0,5}[\w\s*]{1,20}\)\s{0,5})?&?([\w.>[\]-]{1,60})\s{0,10},\s{0,10}(?:\d{1,5}\s{0,10},\s{0,10})?"([^"]{0,200})"/
function isScript(lang: Lang): boolean {
	return lang === "script" || lang === "py"
}
// In JSON/Python/JS a value with spaces may be a test result or a measurement (bench.json: "pass": "4.85–5.15 V"), not a
// password. A bare key `pass`/`passed` is a test result, so any spaced value is prose; under a password name only a
// measurement (ends in a number and a unit) or a sentence of 5+ words is. "correct horse battery 9" is a passphrase.
function prose(v: string, word: string, tail: string, text: string, index: number): boolean {
	if (!/\s/.test(v)) return false
	const bareKey = /^pass$/i.test(word) && !tail && !/[\w.]$/.test(text.slice(Math.max(0, index - 1), index))
	if (bareKey) return true
	return /\d\s?[A-Za-zΩ%°]{1,4}$/.test(v) || v.split(/\s+/).length >= 5
}
function passwordRule(raw: string, lang: Lang): boolean {
	if (lang === "other" || COMMENT_LINE.test(raw)) return false
	const text = stripComments(raw, lang)
	// WiFi.begin("ssid", "password"), WiFi.begin(ssid, "password"), WiFi.softAP("ap", "password"): the second literal.
	const wb = WIFI_CALL.exec(text)
	if (wb && !pwPlaceholder(wb[1], true)) return true
	// strcpy(password, "..."), memcpy(psk, "...", n): a literal copied into a password-named variable.
	const cp = COPY_CALL.exec(text)
	if (cp && hasPwWord(cp[1]) && !pwPlaceholder(cp[2], true)) return true
	for (const re of [INDEX_ASSIGN, PUT_CALL]) {
		const st = re.exec(text)
		if (st && hasPwWord(st[1]) && !pwPlaceholder(st[2], true)) return true
	}
	const au = /--(?:auth|authorization|pass|passwd|password|psk|passphrase)=\\?["']?([^\s"'\\]{4,200})/.exec(text)
	if (au && !pwPlaceholder(au[1], false)) return true
	PW_NAME.lastIndex = 0
	for (let m = PW_NAME.exec(text); m; m = PW_NAME.exec(text)) {
		if (!wholeWord(text, m.index, m[0])) continue
		PW_TAIL.lastIndex = m.index + m[0].length
		const t = PW_TAIL.exec(text)
		if (!t) continue
		// `name "value"` (no = or :) is an assignment only in `#define NAME "value"`; elsewhere it is prose or a call.
		// C has no quoted names: `ok ? "PASS" : "FAIL"` is a ternary of strings.
		if (lang === "code" && /["']/.test(text[m.index + m[0].length + t[1].length] ?? "")) continue
		if (t[2] && !DEFINE_BEFORE.test(text.slice(Math.max(0, m.index - 80), m.index))) continue
		const lastWord = (t[1].match(/[A-Za-z][a-z]*$|[A-Z]+$/)?.[0] ?? "").toLowerCase()
		if (t[1] && PW_NOT_VALUE.test(lastWord) && !/^(?:word|wd|phrase)$/.test(lastWord)) continue
		const val = pwValue(text, PW_TAIL.lastIndex, lang)
		if (val && !(isScript(lang) && prose(val.v, m[0], t[1], text, m.index)) && !pwPlaceholder(val.v, val.quoted)) return true
	}
	return false
}
// user:password@host in a URL, unless the password is a placeholder.
const URL_CREDS = /[a-z][a-z0-9+.-]{1,10}:\/\/[^\s:/@"'`<>]{1,64}:([^\s/@"'`<>]{3,64})@[\w.-]/gi
function urlCreds(text: string): boolean {
	if (!text.includes("://")) return false
	URL_CREDS.lastIndex = 0
	for (let m = URL_CREDS.exec(text), n = 0; m && n < 20; m = URL_CREDS.exec(text), n++) if (!pwPlaceholder(m[1], false) && !/^(?:pass|password|secret|user|username|token)$/i.test(m[1])) return true
	return false
}
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/

// An HTTP Authorization header with its credential (audit S17-R4): `Authorization: Bearer <token>`, `Basic <base64>` or `token <value>`,
// as a header line, a JSON/YAML/dict value or a curl -H argument, the header name in any case. Held when the credential
// is 16+ characters and not a placeholder or template (`${TOKEN}`, `<token>`, `$TOKEN`, `{{token}}`, `xxx…`, a macro
// name); a value built in code (`"Bearer " + token`) stops at the quote, so it is never judged.
// Also the header split across two C/JS strings, as ESP32 HTTP code writes it (audit, thirty-fourth pass):
// `addHeader("Authorization", "Bearer <value>")`, setHeader, header(, `.set('Authorization', …)`, any quote kind; the
// comma counts only right after the name's closing quote, so prose ("Authorization, bearer …") is not read as a call.
// The `token` scheme (GitHub's `Authorization: token <value>`) is held like Bearer.
// No two neighbouring quantifiers share a character (review C1): ["'`]? then \s, [\s"'`] then a letter, \s then \S.
const AUTH_HEADER = /authorization(?:["'`]?\s{0,5}[:=]|["'`]\s{0,5},)[\s"'`(]{0,12}(?:bearer|basic|token)\s{1,5}([^\s"'`,;)}\]]{16,500})/gi
const AUTH_PLACEHOLDER_WORD = /your|my|insert|enter|here|token|api|key|access|auth|bearer|basic|secret|example|placeholder|value|x{3,}/gi
// ESP32 HTTPClient's `http.setAuthorization("<base64>")` and `setAuthorization("user", "pass")`. One literal followed by `)`
// is a ready-made token (the same 16+ and placeholder rules as AUTH_HEADER); two literals are a login, the second judged
// by the password rules. Each literal is bounded and stops at a quote, so a quote ends every quantifier's run.
const SET_AUTH_ONE = /setAuthorization\(\s{0,5}["'`]([^\s"'`,;)]{16,500})["'`]\s{0,5}\)/gi
const SET_AUTH_TWO = /setAuthorization\(\s{0,5}["'`][^"'`\n]{1,100}["'`]\s{0,5},\s{0,5}["'`]([^"'`\n]{4,200})["'`]/gi
function setAuthorization(text: string): boolean {
	if (!/setAuthorization/i.test(text)) return false
	SET_AUTH_ONE.lastIndex = 0
	for (let m = SET_AUTH_ONE.exec(text), n = 0; m && n < 20; m = SET_AUTH_ONE.exec(text), n++) {
		const v = m[1]
		if (/^[$%{<]|\$\{|\{\{/.test(v) || pwPlaceholder(v, false)) continue
		const words = [...v.matchAll(AUTH_PLACEHOLDER_WORD)].reduce((k, w) => k + w[0].length, 0)
		if (/[-_.]/.test(v) && words / v.length > 0.5) continue
		return true
	}
	SET_AUTH_TWO.lastIndex = 0
	for (let m = SET_AUTH_TWO.exec(text), n = 0; m && n < 20; m = SET_AUTH_TWO.exec(text), n++) if (!/^[$%{<]|\$\{|\{\{/.test(m[1]) && !pwPlaceholder(m[1], true)) return true
	return false
}
function authHeader(text: string): boolean {
	if (setAuthorization(text)) return true
	AUTH_HEADER.lastIndex = 0
	for (let m = AUTH_HEADER.exec(text), n = 0; m && n < 20; m = AUTH_HEADER.exec(text), n++) {
		const v = m[1]
		if (/^[$%{<]|\$\{|\{\{/.test(v) || pwPlaceholder(v, false)) continue
		// your-api-token-here, my_access_key: separated words, mostly placeholder words.
		const words = [...v.matchAll(AUTH_PLACEHOLDER_WORD)].reduce((n, w) => n + w[0].length, 0)
		if (/[-_.]/.test(v) && words / v.length > 0.5) continue
		return true
	}
	return false
}

const WIFI = /(WIFI|WLAN|AP)_?PASS(WORD)?\s{0,20}[=:]?\s{0,20}"([^"]+)"/i
// Upstream defaults that ship in vendored sources, not anyone's secret (grblHAL's driver_opts.h NETWORK_AP_PASSWORD).
export const KNOWN_PLACEHOLDERS = new Set(["grblHALpwd"])

const CHUNK = 1024 * 1024

// One cheap test that almost every ordinary line fails, so the provider and generic rules only run on candidates.
const PROVIDER_HINT = /hf_|gsk_|r8_|SG\.|glpat-|tskey-|eyJ|PuTTY|\d{8}:|[MNO][\w-]{23}\.|sk-|[rs]k_live_|gh[pousr]_|github_pat_|AKIA|xox[bpas]-|do[por]_v1_|AIza|polar_|npm_|hooks\.slack\.com/
const ANY_HINT = /WiFi\.(?:begin|softAP)|hf_|gsk_|r8_|SG\.|glpat-|tskey-|eyJ|PuTTY|\d{8}:|[MNO][\w-]{23}\.|:\/\/|--auth|psk|sk-|_live_|gh[pousr]_|github_pat_|AKIA|xox|_v1_|AIza|polar_|npm_|hooks\.slack|key|token|secret|password|PRIVATE|pass|PASS|authorization/i

function scanLine(path: string, line: number, text: string, hits: SecretHit[], lang: Lang, file: { values: number }): void {
	const before = hits.length
	if (!ANY_HINT.test(text)) return
	const key = PROVIDER_HINT.test(text) ? KEYS.find(([, r]) => r.test(text)) : undefined
	if (key) hits.push({ path, line, kind: key[0] })
	else if (/authorization/i.test(text) && authHeader(text)) hits.push({ path, line, kind: "auth-header" })
	else if (file.values > 0) {
		if (genericSecret(text, file)) hits.push({ path, line, kind: "generic-secret" })
		// The cap reached on this line: the rest of the file isn't judged by the generic rule, so it holds the design.
		else if (file.values <= 0) hits.push({ path, line, kind: "scan-limit" })
	}
	if (PRIVATE_KEY.test(text)) hits.push({ path, line, kind: "private-key" })
	const wifi = WIFI.exec(text)
	if (wifi && !pwPlaceholder(wifi[3], true)) hits.push({ path, line, kind: "wifi-password" })
	else if (hits.length === before) {
		if (passwordRule(text, lang) || urlCreds(text)) hits.push({ path, line, kind: "password" })
	}
}

// Reads in 1 MB chunks, carrying the partial last line over, so memory stays bounded and line numbers stay exact.
// firstPerFile: stop at the file's first hit (the store keeps only that one): a file of key lines can't build a huge list.
// What the file is decides how it is read (audit S17-R3, files once skipped as binary):
// - gzip (*.gz, or a gzip header): inflated to at most its trailer's size, GZ_MAX_OUT and GZ_RATIO times its own size,
//   and the result scanned under the name without .gz; past a cap is "too-large", a *.gz that won't inflate
//   "unreadable" (fail closed, never silently clean); a file that only starts with 1F 8B is read as what it is;
// - zip and tar (by name or magic; a .tar.gz or .tgz once inflated): each member scanned as its own file,
//   `<archive>!<member>`, by its own name, within the archive caps (ARCHIVE_MAX_MEMBERS, ARCHIVE_MAX_OUT, GZ_MAX_OUT per
//   member, GZ_RATIO), and then the whole content as before (its strings, or its text when it isn't a tar after all);
// - UTF-16 (a byte-order mark, or a NUL in every second byte of the first 4 KB: what PowerShell's `>` writes): decoded
//   and scanned as text, every rule;
// - any other file with a NUL in its first 8 KB (firmware images, pictures, models): only the provider rules and the
//   private-key rule (with the key's body, BIN_PRIVATE_KEY), over its printable ASCII runs of 8+ characters (the generic and password rules would hold random
//   bytes); a hit's "line" is the run's number, as `strings` would list it.
function scanFile(path: string, full: string, hits: SecretHit[], firstPerFile = false): void {
	const fd = openSync(full, "r")
	try {
		const buf = Buffer.alloc(CHUNK)
		const chunks = function* (): Generator<Buffer> {
			for (;;) {
				const n = readSync(fd, buf, 0, CHUNK, null)
				if (n === 0) return
				yield buf.subarray(0, n)
			}
		}
		scanChunks(path, langOf(path), chunks(), hits, firstPerFile)
	} finally {
		closeSync(fd)
	}
}

// A gzip file inflates to at most this much; more is "too-large" (fail closed: the design is held, the owner told why).
// It also bounds each zip member and each gzip inside an archive (ARCHIVE_MAX_OUT bounds their total).
export const GZ_MAX_OUT = 16 * 1024 * 1024
// And to at most GZ_RATIO times its own size, past GZ_RATIO_FLOOR: a small bomb can't cost many times what it is charged.
// The same holds for each zip member against its compressed size, and each gzip inside an archive.
export const GZ_RATIO = 100
const GZ_RATIO_FLOOR = 1024 * 1024
// The compressed file read whole before inflating it: the sync's own limit (protocol.ts MAX_FILE_BYTES). A zip or tar is
// read whole only below it too, so a worker's memory stays bounded.
const GZ_MAX_IN = 32 * 1024 * 1024
const gzName = (path: string) => /\.gz$/i.test(path)
const isGzip = (b: Buffer) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b
// A real gzip member header (RFC 1952): the magic, deflate (CM 8) and no reserved flag bits. A file that merely starts
// with 1F 8B fails this and is read as what it is.
const gzipHeader = (b: Buffer) => isGzip(b) && b.length >= 10 && b[2] === 8 && (b[3] & 0xe0) === 0
// What the inflated file may be at most: the gzip trailer's ISIZE (the uncompressed size mod 2^32), checked against the
// caps. The inflate is held to exactly that, so a trailer that lies small can't buy more work than it is charged for.
function gzipLimit(size: number, isize: number): number | null {
	if (isize > GZ_MAX_OUT || isize > Math.max(GZ_RATIO * size, GZ_RATIO_FLOOR)) return null
	return isize
}
// The most a gzip of `size` bytes may inflate to: what an archive is charged for each member that will be inflated.
const gzipAllowance = (size: number) => Math.min(GZ_MAX_OUT, Math.max(GZ_RATIO * size, GZ_RATIO_FLOOR))

/** A gzip's content within the caps; { held } when it is past them ("too-large") or a *.gz that won't inflate
 * ("unreadable"); null when it isn't a gzip after all (no .gz name, and it won't inflate). Shared with the gallery
 * packer's gate. `pool`: inside an archive, what is left of the archive's inflate budget; the trailer's size is taken
 * from it, and past it is "too-large". */
export function inflateGzip(whole: Buffer, name: string, pool?: { left: number }): { out: Buffer } | { held: "too-large" | "unreadable" } | null {
	const limit = whole.length >= 18 ? gzipLimit(whole.length, whole.readUInt32LE(whole.length - 4)) : 0
	if (limit === null || (pool && limit > pool.left)) return { held: "too-large" }
	if (pool) pool.left -= limit
	try {
		return { out: gunzipSync(whole, { maxOutputLength: Math.max(limit, 1) }) }
	} catch (e) {
		// More than the trailer said (a trailer that lies, or several members): too large to check within what it was
		// charged. A *.gz that won't inflate: unreadable. A file that only looked like a gzip is read as what it is.
		if (e instanceof RangeError) return { held: "too-large" }
		return gzName(name) ? { held: "unreadable" } : null
	}
}
/** Whether a file's name or first bytes say it is a gzip (as the scan decides). */
export const looksGzip = (name: string, head: Buffer) => gzName(name) || gzipHeader(head)

// ---- Zip and tar archives -----------------------------------------------------------------------------------------
// Each member is scanned as its own file, `<archive>!<member>`, by its own name. No dependency: a zip is read by its
// central directory (stored and deflate members only), a tar by its 512-byte headers (ustar, pax `path`, GNU long
// names). Anything the reader can't be sure of is "unreadable", anything past a cap "too-large": never silently clean.
// An archive inside an archive is not opened again (like a gzip inside a gzip); a member that is a gzip is inflated
// once, unless the archive itself came out of a gzip (a .tar.gz's members were inflated once already). A zip that came
// out of a gzip is "unreadable": its members would be a second inflate.
// At most this many members (files, folders and links): each costs a header and a scan's set-up, so a zip of a million
// empty files can't tie a worker up.
export const ARCHIVE_MAX_MEMBERS = 2000
// Tar headers read at most, the pax and long-name headers before each member included: bounds the walk of a tar of
// nothing but headers.
const TAR_MAX_HEADERS = 3 * ARCHIVE_MAX_MEMBERS
// A pax record or GNU long name read at most: a name is never this long, and the record is read whole.
const TAR_MAX_META = 64 * 1024
// The total inflated across one archive (zip members and gzip members): the CPU it costs is charged to the scan budget
// beforehand (scanCost). Members are inflated and scanned one at a time and dropped, but their buffers are external
// memory V8 frees lazily, so a worker's peak is bounded by about the file plus ARCHIVE_MAX_OUT (measured: +110 MB RSS
// for a zip of four 16 MB members), outside the worker's heap limit. 64 MB lets a zip of STEP models or a datasheet
// pack under the 32 MB sync limit through.
export const ARCHIVE_MAX_OUT = 64 * 1024 * 1024
// One member inflates to at most GZ_MAX_OUT (as one gzip does). Each zip
// member's ratio is at most GZ_RATIO past GZ_RATIO_FLOOR, as for a gzip, so a tiny bomb can't cost far more than its bytes.

type ArchiveKind = "zip" | "tar"
type Held = { held: "too-large" | "unreadable" }
// Bytes at an offset of the archive (fewer at its end): a slice of a buffer for the scan, file reads for scanCost.
type Reader = (at: number, len: number) => Buffer
// A member with data: where its data starts, its stored size, its size once inflated, and whether it will be inflated
// as a gzip (its name, or its first bytes when they are stored).
interface Member { name: string; at: number; size: number; usize: number; method: 0 | 8; gz: boolean }
// budget: the most the scan may inflate inside it (zip members and gzip members), which is what scanCost charges.
interface Listing { kind: ArchiveKind; members: Member[]; budget: number }

const zipName = (n: string) => /\.zip$/i.test(n)
const tarName = (n: string) => /\.(?:tar|tgz)$/i.test(n)
const zipMagic = (b: Buffer) => b.length >= 4 && b.readUInt32LE(0) === 0x04034b50
const tarMagic = (b: Buffer) => b.length >= 262 && b.toString("latin1", 257, 262) === "ustar"
/** A zip (by name or the PK\x03\x04 local-header magic) or a tar (by name, or `ustar` at offset 257 of the first header). */
export function archiveKind(name: string, head: Buffer): ArchiveKind | null {
	if (zipName(name) || zipMagic(head)) return "zip"
	if (tarName(name) || tarMagic(head)) return "tar"
	return null
}
// A member name that would land outside the folder it is unpacked into, or can't be a path.
const badMemberName = (n: string) => n === "" || n.includes("\0") || /^[\\/]/.test(n) || /^[A-Za-z]:/.test(n) || n.split(/[\\/]/).includes("..")
const gzMember = (name: string, head: Buffer) => gzName(name) || /\.tgz$/i.test(name) || gzipHeader(head)

function zipListing(read: Reader, size: number): Listing | Held {
	const unreadable: Held = { held: "unreadable" }
	// The end-of-central-directory record: 22 bytes and a comment of up to 64 KB, which must end the file exactly.
	const tailLen = Math.min(size, 22 + 0xffff)
	const tail = read(size - tailLen, tailLen)
	let eo = -1
	for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { eo = i; break }
	if (eo < 0) return unreadable
	const disk = tail.readUInt16LE(eo + 4), cdDisk = tail.readUInt16LE(eo + 6)
	const here = tail.readUInt16LE(eo + 8), count = tail.readUInt16LE(eo + 10)
	const cdSize = tail.readUInt32LE(eo + 12), cdAt = tail.readUInt32LE(eo + 16)
	// Split archives and Zip64 (its markers: 0xFFFF entries, 0xFFFFFFFF size or offset) are not read.
	if (disk || cdDisk || here !== count || count === 0xffff || cdSize === 0xffffffff || cdAt === 0xffffffff) return unreadable
	if (count > ARCHIVE_MAX_MEMBERS) return { held: "too-large" }
	const eocdAt = size - tailLen + eo
	if (cdAt + cdSize > eocdAt) return unreadable
	const cd = read(cdAt, cdSize)
	if (cd.length !== cdSize) return unreadable
	const members: Member[] = []
	let total = 0, gzAllow = 0
	for (let i = 0, p = 0; i < count; i++) {
		if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) return unreadable
		const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10)
		const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24)
		const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32)
		const lh = cd.readUInt32LE(p + 42)
		if (p + 46 + nl > cd.length) return unreadable
		const name = cd.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nl)
		p += 46 + nl + xl + cl
		// Encrypted (bit 0) or strongly encrypted (bit 6); a method other than stored or deflate; Zip64 sizes; a bad name.
		if (flags & 0x41 || (method !== 0 && method !== 8) || csize === 0xffffffff || usize === 0xffffffff || lh === 0xffffffff) return unreadable
		if (badMemberName(name)) return unreadable
		if (method === 0 && csize !== usize) return unreadable
		if (usize > GZ_MAX_OUT || usize > Math.max(GZ_RATIO * csize, GZ_RATIO_FLOOR)) return { held: "too-large" }
		// A folder carries no data; one that says it does is not what it claims.
		if (name.endsWith("/")) { if (usize || csize) return unreadable; continue }
		const local = read(lh, 30)
		if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50) return unreadable
		const at = lh + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
		if (at + csize > cdAt) return unreadable
		const gz = gzMember(name, method === 0 ? read(at, Math.min(10, csize)) : Buffer.alloc(0))
		total += usize
		if (total > ARCHIVE_MAX_OUT) return { held: "too-large" }
		if (gz) gzAllow += gzipAllowance(usize)
		members.push({ name, at, size: csize, usize, method: method as 0 | 8, gz })
	}
	return { kind: "zip", members, budget: Math.min(ARCHIVE_MAX_OUT, total + gzAllow) }
}

// A tar number field: octal digits, space- or NUL-ended. Base-256 sizes (files over 8 GB) are not read.
function tarNumber(h: Buffer, at: number, len: number): number {
	const s = h.toString("latin1", at, at + len).replace(/[\0 ]+$/, "").replace(/^ +/, "")
	return /^[0-7]{1,12}$/.test(s) ? parseInt(s, 8) : s === "" ? 0 : NaN
}
const cString = (b: Buffer, at: number, len: number) => { const s = b.subarray(at, at + len); const z = s.indexOf(0); return (z < 0 ? s : s.subarray(0, z)).toString("utf8") }
// A pax header's `path` (records "<len> <key>=<value>\n"); the other keys are skipped. undefined: a malformed record.
function paxPath(b: Buffer): string | null | undefined {
	let path: string | null = null
	for (let p = 0; p < b.length; ) {
		const sp = b.indexOf(0x20, p)
		if (sp < 0 || sp - p > 10) return undefined
		const len = Number(b.toString("latin1", p, sp))
		if (!Number.isInteger(len) || len <= sp - p + 1 || p + len > b.length || b[p + len - 1] !== 0x0a) return undefined
		const rec = b.toString("utf8", sp + 1, p + len - 1)
		const eq = rec.indexOf("=")
		if (eq < 0) return undefined
		if (rec.slice(0, eq) === "path") path = rec.slice(eq + 1)
		p += len
	}
	return path
}

// null: not a tar at all (its first header's checksum fails and it has no ustar magic), read as what it is.
function tarListing(read: Reader, size: number): Listing | Held | null {
	const unreadable: Held = { held: "unreadable" }
	const members: Member[] = []
	let count = 0, headers = 0, gzAllow = 0
	let longName: string | null = null
	for (let off = 0; off + 512 <= size; ) {
		const h = read(off, 512)
		if (h.length < 512) return unreadable
		// A zero block ends a tar (tar writes two), but the walk goes on: `cat a.tar b.tar` is read by GNU tar -i, and
		// whatever follows the end is read too (the whole-content pass reads every byte anyway).
		if (h.every((c) => c === 0)) { off += 512; continue }
		if (++headers > TAR_MAX_HEADERS) return { held: "too-large" }
		let sum = 0
		for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]
		if (tarNumber(h, 148, 8) !== sum) return headers === 1 && !tarMagic(h) ? null : unreadable
		const len = tarNumber(h, 124, 12)
		if (!Number.isFinite(len)) return unreadable
		const at = off + 512
		// A declared size past what is there.
		if (at + len > size) return unreadable
		off = at + Math.ceil(len / 512) * 512
		const type = String.fromCharCode(h[156])
		if (type === "x" || type === "L") {
			if (len > TAR_MAX_META) return unreadable
			const meta = read(at, len)
			const name = type === "L" ? cString(meta, 0, len) : paxPath(meta)
			if (name === undefined) return unreadable
			if (name !== null) longName = name
			continue
		}
		if (type === "g" || type === "K") continue
		// The name's prefix field is POSIX ustar's ("ustar\0"); old GNU tar ("ustar  ") keeps other fields there.
		const posix = h.toString("latin1", 257, 263) === "ustar\0"
		const prefix = posix ? cString(h, 345, 155) : ""
		const name = longName ?? (prefix ? `${prefix}/${cString(h, 0, 100)}` : cString(h, 0, 100))
		longName = null
		if (++count > ARCHIVE_MAX_MEMBERS) return { held: "too-large" }
		if (badMemberName(name)) return unreadable
		if (type === "0" || type === "\0" || type === "7") {
			const gz = gzMember(name, read(at, Math.min(10, len)))
			if (gz) gzAllow += gzipAllowance(len)
			members.push({ name, at, size: len, usize: len, method: 0, gz })
		} else if (type === "5" || type === "1" || type === "2" || type === "3" || type === "4" || type === "6") {
			// Folders, links and devices: nothing to read; one that says it holds data is not what it claims.
			if (len) return unreadable
		} else return unreadable
	}
	return { kind: "tar", members, budget: Math.min(ARCHIVE_MAX_OUT, gzAllow) }
}

const listArchive = (kind: ArchiveKind, read: Reader, size: number): Listing | Held | null => (kind === "zip" ? zipListing(read, size) : tarListing(read, size))

// One member's bytes: stored as they are, deflate inflated to exactly its declared size (taken from the archive's
// budget). Fewer or more bytes than declared: "unreadable".
function memberBytes(m: Member, whole: Buffer, pool: { left: number }): { out: Buffer } | Held {
	const raw = whole.subarray(m.at, m.at + m.size)
	if (raw.length !== m.size) return { held: "unreadable" }
	if (m.method === 0) return { out: raw }
	if (m.usize > pool.left) return { held: "too-large" }
	pool.left -= m.usize
	try {
		const out = inflateRawSync(raw, { maxOutputLength: Math.max(m.usize, 1) })
		return out.length === m.usize ? { out } : { held: "unreadable" }
	} catch {
		return { held: "unreadable" }
	}
}

/** One file the scan reads inside another: `sub` is "" for the file itself or "!<member>"; `name` decides its language
 * (a gzip's name without .gz, a member's own name). */
export type Piece = { sub: string; name: string; data: Buffer; whole?: true } | { sub: string; held: "too-large" | "unreadable" }
interface Depth { gzipped: boolean; inArchive: boolean; pool?: { left: number } }
function* unpack(whole: Buffer, name: string, d: Depth, sub: string): Generator<Piece> {
	// A gzip inside a gzip: not inflated again, and not passed as clean.
	if (d.gzipped && isGzip(whole)) return yield { sub, held: "unreadable" }
	if (!d.gzipped && (gzName(name) || gzipHeader(whole))) {
		const r = inflateGzip(whole, name, d.pool)
		if (r && "held" in r) return yield { sub, held: r.held }
		if (r) return yield* unpack(r.out, gzName(name) ? name.slice(0, -3) : name, { ...d, gzipped: true }, sub)
		// Began with the gzip magic but isn't one: read as what it is.
		return yield { sub, name, data: whole }
	}
	// An empty file is clean whatever its name.
	const kind = whole.length ? archiveKind(name, whole) : null
	if (kind) {
		if (d.inArchive || (kind === "zip" && d.gzipped)) return yield { sub, held: "unreadable" }
		const list = listArchive(kind, (at, len) => whole.subarray(at, at + len), whole.length)
		if (list && "held" in list) return yield { sub, held: list.held }
		if (list) {
			const pool = { left: list.budget }
			for (const m of list.members) {
				const r = memberBytes(m, whole, pool)
				if ("held" in r) yield { sub: `${sub}!${m.name}`, held: r.held }
				else yield* unpack(r.out, m.name, { gzipped: d.gzipped, inArchive: true, pool }, `${sub}!${m.name}`)
			}
			// Then the archive's whole content, as it was read before members were opened (for a .tar.gz, the inflated
			// tar): what no member covers (headers, link targets, pax records, padding, bytes past the end) is never read
			// less than before. whole: the scan may skip it once a member is held.
			return yield { sub, name, data: whole, whole: true }
		}
	}
	yield { sub, name, data: whole }
}
/** Whether the scan opens a file up (a gzip, a zip or a tar, by name or first bytes) instead of reading it as it is. */
export const opensUp = (name: string, head: Buffer) => looksGzip(name, head) || archiveKind(name, head) !== null
/** What the scan reads inside a file it opens up (opensUp): a gzip's content, each zip or tar member (a gzip member
 * inflated once), or { held } past a cap or where it can't be read. Shared with the gallery packer's gate. */
export const fileContents = (whole: Buffer, name: string): Generator<Piece> => unpack(whole, name, { gzipped: false, inArchive: false }, "")

/** The bytes a file costs the per-account scan budget (cloud/store.ts scanBudget): its size, or for a gzip the size it
 * inflates to (its trailer's ISIZE, which the scan holds it to), when it will be inflated; for a zip its members'
 * declared sizes and for a tar its own size, each plus what its gzip members may inflate to (the archive's budget, which
 * the scan holds it to). */
export function scanCost(full: string, size: number): number {
	if (size < 18) return size
	let fd: number | null = null
	try {
		fd = openSync(full, "r")
		const f = fd
		const read: Reader = (at, len) => { const b = Buffer.alloc(Math.max(0, len)); return b.subarray(0, len > 0 ? readSync(f, b, 0, len, at) : 0) }
		const head = read(0, 512)
		if (gzName(full) || gzipHeader(head)) {
			const limit = gzipLimit(size, read(size - 4, 4).readUInt32LE(0))
			// A .tar.gz or .tgz is read twice: its members, then its whole content.
			return limit === null ? size : Math.max(size, limit) * (/\.(?:tar\.gz|tgz)$/i.test(full) ? 2 : 1)
		}
		const kind = archiveKind(full, head)
		if (!kind || size > GZ_MAX_IN) return size
		const list = listArchive(kind, read, size)
		if (!list || "held" in list) return size
		// The whole content is read once, and the members besides: a zip's inflated, a tar's stored in it.
		return (kind === "zip" ? size : 2 * size) + list.budget
	} catch {
		return size
	} finally {
		if (fd !== null) closeSync(fd)
	}
}

function* bufferChunks(b: Buffer): Generator<Buffer> {
	for (let i = 0; i < b.length; i += CHUNK) yield b.subarray(i, i + CHUNK)
}

// UTF-16 by its byte-order mark, or by a NUL in every second byte (LE: the odd bytes; BE: the even ones) of the first
// 4 KB, with some other byte not NUL (a run of zeros is not text).
function utf16Of(b: Buffer): "le" | "be" | null {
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

// A member's own name as a synced file's would be judged: a .env, or a credential file (gzip'd too).
function nameHits(path: string, name: string, hits: SecretHit[]): void {
	const base = basename(name)
	if (base === ".env" || base.startsWith(".env.")) hits.push({ path, line: 1, kind: "env-file" })
	if (isSecretFileName(base) || (gzName(base) && isSecretFileName(base.slice(0, -3)))) hits.push({ path, line: 1, kind: "secret-file" })
}

// A gzip, zip or tar (opensUp) is read whole (up to GZ_MAX_IN) and each piece in it scanned as its own file; any other
// file is streamed.
function scanChunks(path: string, lang: Lang, chunks: Iterator<Buffer>, hits: SecretHit[], firstPerFile: boolean): void {
	const head = chunks.next()
	const first = head.done ? Buffer.alloc(0) : head.value
	if (opensUp(path, first)) {
		const parts = [Buffer.from(first)]
		let size = first.length
		for (let c = chunks.next(); !c.done; c = chunks.next()) {
			size += c.value.length
			if (size > GZ_MAX_IN) return void hits.push({ path, line: 0, kind: "too-large" })
			parts.push(Buffer.from(c.value))
		}
		const whole = Buffer.concat(parts)
		const before = hits.length
		for (const p of fileContents(whole, path)) {
			const at = path + p.sub
			if (p.sub) nameHits(at, p.sub.slice(1), hits)
			if ("held" in p) hits.push({ path: at, line: 0, kind: p.held })
			else if (p.whole && hits.length > before) break // already held by a member
			else {
				const it = bufferChunks(p.data)
				const f = it.next()
				scanLeaf(at, langOf(p.name), f.done ? Buffer.alloc(0) : f.value, it, hits, firstPerFile)
			}
			if (firstPerFile && hits.length > before) return
		}
		return
	}
	scanLeaf(path, lang, first, chunks, hits, firstPerFile)
}

// One file's bytes as they are: UTF-16 text, a binary's strings, or text.
function scanLeaf(path: string, lang: Lang, first: Buffer, chunks: Iterator<Buffer>, hits: SecretHit[], firstPerFile: boolean): void {
	const utf16 = utf16Of(first)
	const rest = function* (): Generator<Buffer> {
		yield first
		for (let c = chunks.next(); !c.done; c = chunks.next()) yield c.value
	}
	if (utf16) return scanText(path, lang, rest(), hits, firstPerFile, utf16)
	if (first.subarray(0, 8192).includes(0)) return scanStrings(path, rest(), hits, firstPerFile)
	scanText(path, lang, rest(), hits, firstPerFile, "utf8")
}

function scanText(path: string, lang: Lang, chunks: Iterable<Buffer>, hits: SecretHit[], firstPerFile: boolean, enc: "utf8" | "le" | "be"): void {
	const file = { values: MAX_FILE_VALUES }
	const decoder = new StringDecoder(enc === "utf8" ? "utf8" : "utf16le")
	let odd: Buffer | null = null // UTF-16BE: a chunk's last byte, waiting for its pair
	let carry = ""
	let line = 1
	let start = true
	for (let b of chunks) {
		if (enc === "be") {
			if (odd) b = Buffer.concat([odd, b])
			odd = b.length % 2 ? Buffer.from(b.subarray(b.length - 1)) : null
			b = Buffer.from(b.subarray(0, b.length - (b.length % 2))).swap16()
		}
		let text = decoder.write(b)
		if (start && text) {
			if (enc !== "utf8" && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
			start = false
		}
		const parts = (carry + text).split(/\r?\n/)
		carry = parts.pop()!
		for (const t of parts) {
			scanLine(path, line++, t, hits, lang, file)
			if (firstPerFile && hits.length) return
		}
	}
	scanLine(path, line, carry + decoder.end(), hits, lang, file)
}

// A binary's strings, as `strings` and `strings -el` list them: runs of printable ASCII (tab, CR, LF, space to ~), and
// the same characters stored as UTF-16LE (each followed by a NUL: Windows resources, a UTF-16 file without a byte-order
// mark that has a character past U+00FF). Line breaks count as printable, so a PEM block stays one run with its body.
const ASCII_RUNS = new Map<number, RegExp>()
const U16_RUNS = new Map<number, RegExp>()
const runRe = (cache: Map<number, RegExp>, min: number, u16: boolean) => {
	let re = cache.get(min)
	if (!re) cache.set(min, (re = new RegExp(u16 ? `(?:[\\t\\n\\r\\x20-\\x7e]\\x00){${min},}` : `[\\t\\n\\r\\x20-\\x7e]{${min},}`, "g")))
	re.lastIndex = 0
	return re
}
/** The printable runs of `min`+ characters in bytes read as latin1 (one character per byte): the ASCII runs, then the
 * UTF-16LE runs, decoded. Shared by the scan (scanStrings) and the gallery packer's gate (binaryLeaks). */
export function printableRuns(latin1: string, min = 8): string[] {
	const out: string[] = []
	for (const [re, u16] of [[runRe(ASCII_RUNS, min, false), false], [runRe(U16_RUNS, min, true), true]] as const)
		for (let m = re.exec(latin1); m; m = re.exec(latin1)) out.push(u16 ? m[0].replace(/\x00/g, "") : m[0])
	return out
}
const printable = (c: number) => c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0x7e)
// In a binary the PEM header alone is not a key: TLS libraries carry "-----BEGIN RSA PRIVATE KEY-----" as a parser
// constant (every ESP32 image with mbedTLS has four). A key has its base64 body after the header (and any Proc-Type
// lines), whatever its line breaks are stored as (a TLS key in a littlefs image's JSON config has "\n").
// A line break as stored: a real CR/LF, a space (a one-line PEM in an env value), or escaped once or twice as in JSON
// or a C string (\n, \\n, \u000a). In JSON the body's "/" may be written "\/".
// No two neighbouring parts may match the same character (review C1): a Proc-Type/DEK-Info value has no whitespace
// or backslash (4,ENCRYPTED; AES-128-CBC,<hex>), so it can't also be a break, and a crafted run of " a: b" can't make
// the engine try every split (it cost ~230 s per MB).
const PEM_BREAK = String.raw`(?:\\{1,2}[rn]|\\u000[aAdD]|[\r\n ])`
const BIN_PRIVATE_KEY = new RegExp(String.raw`-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----${PEM_BREAK}{1,8}(?:[\w-]{1,40}: [^\s\\]{0,200}${PEM_BREAK}{1,8}){0,4}(?:[A-Za-z0-9+=]|\\?\/){40}`)
const STRING_MAX = 64 * 1024
const STRING_OVERLAP = 1024
// Streamed: the bytes after the chunk's last byte that is neither printable nor NUL may still be a run going on in the
// next chunk (ASCII or UTF-16LE), so they wait; a piece longer than 2 × STRING_MAX is judged in parts that overlap by
// STRING_OVERLAP, so no key is cut in two and memory stays bounded.
function scanStrings(path: string, chunks: Iterable<Buffer>, hits: SecretHit[], firstPerFile: boolean): void {
	let n = 0
	const judge = (s: string): boolean => {
		n++
		if (PROVIDER_HINT.test(s)) {
			const key = KEYS.find(([, r]) => r.test(s))
			if (key) hits.push({ path, line: n, kind: key[0] })
		}
		if (BIN_PRIVATE_KEY.test(s)) hits.push({ path, line: n, kind: "private-key" })
		return firstPerFile && hits.length > 0
	}
	const judgeRuns = (piece: string): boolean => {
		for (const r of printableRuns(piece))
			for (let i = 0; ; i += STRING_MAX - STRING_OVERLAP) {
				if (judge(r.slice(i, i + STRING_MAX))) return true
				if (i + STRING_MAX >= r.length) break
			}
		return false
	}
	let carry = ""
	for (const b of chunks) {
		const s = carry + b.toString("latin1")
		let end = s.length
		while (end > 0 && (printable(s.charCodeAt(end - 1)) || s.charCodeAt(end - 1) === 0)) end--
		if (judgeRuns(s.slice(0, end))) return
		carry = s.slice(end)
		while (carry.length > 2 * STRING_MAX) {
			if (judgeRuns(carry.slice(0, 2 * STRING_MAX))) return
			carry = carry.slice(2 * STRING_MAX - 2 * STRING_OVERLAP)
		}
	}
	judgeRuns(carry)
}

/** `files` are paths relative to `root`; hits are sorted by path, then line. A gone entry or a directory is skipped (it
 * will not be served); an existing file that cannot be read gives an "unreadable" hit at line 0, so the scan fails closed. */
export function findSecrets(root: string, files: string[], opts: { firstPerFile?: boolean } = {}): SecretHit[] {
	const hits: SecretHit[] = []
	for (const path of files) {
		// firstPerFile: each file gets its own list, and its scan stops at its first hit (the store keeps only that one).
		const own: SecretHit[] = opts.firstPerFile ? [] : hits
		const full = join(root, path)
		const base = basename(path)
		try {
			if (statSync(full).isDirectory()) continue
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "ENOENT") continue
			hits.push({ path, line: 0, kind: "unreadable" })
			continue
		}
		// A .env is flagged by its name, on purpose, even when binary or unreadable.
		if (base === ".env" || base.startsWith(".env.")) own.push({ path, line: 1, kind: "env-file" })
		// Credential files (secrets.h, *.pem, id_rsa...) are never synced; an older row that has one is held. Gzip'd too.
		if (isSecretFileName(base) || (gzName(base) && isSecretFileName(base.slice(0, -3)))) own.push({ path, line: 1, kind: "secret-file" })
		const mark = own.length
		try {
			if (!opts.firstPerFile || !own.length) scanFile(path, full, own, opts.firstPerFile)
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") own.push({ path, line: 0, kind: "unreadable" })
		}
		// A member's hit names the synced file too: the store keeps hits per file.
		for (const h of own.slice(mark)) if (h.path !== path && h.path.startsWith(`${path}!`)) h.file = path
		if (own !== hits) hits.push(...own.slice(0, 1))
	}
	return hits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
}
