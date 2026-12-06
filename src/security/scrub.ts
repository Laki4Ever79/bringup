// Secret scan: before a design is served publicly, find keys, private keys, .env files and Wi-Fi passwords in its files.
import { createHash } from "node:crypto"
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs"
import { isAscii } from "node:buffer"
import { StringDecoder } from "node:string_decoder"
import * as zlib from "node:zlib"
import { constants as zc, gunzipSync, inflateRawSync } from "node:zlib"
import { extname, join } from "node:path"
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
// Next to an underscore (re-review R-M1), hf_ and its tail must look random, not like an identifier: a lower-case letter,
// and either a digit with an upper-case letter or two places where two upper-case letters meet. A random 34-character
// token fails that about once in 400,000; CamelCase (load_hf_AutoModel…Weights), all lower case and lower-case hex
// with digits (cache/hf_<hex>_model) pass. An acronym run (hf_HTTPConnection…) is held.
function hfToken(m: RegExpMatchArray, text: string): boolean {
	const at = m.index ?? 0
	if (text[at - 1] !== "_" && text[at + m[0].length] !== "_") return true
	const t = m[0].slice(3)
	if (!/[a-z]/.test(t)) return false
	if (/\d/.test(t) && /[A-Z]/.test(t)) return true
	return (t.match(/[A-Z](?=[A-Z])/g)?.length ?? 0) >= 2
}
// The provider rules, most specific first, each with its gate: where every match of the rule can be found, its prefix
// and as many token characters as the rule needs at least (a key has a minimum length), in the rule's own classes, so a
// gate tried inside a run of other text fails at the first character the rule couldn't take (fix round 1, C1). A gate is
// a necessary condition, never a filter of its own: a line with no gate position can't match a rule.
// Two rules are found by the separator their tokens need instead, so a run of digits or of M, N, O isn't tried at every
// character: a Telegram token by its ":" (8 to 10 digits before it), a Discord token by its first "." (24 to 26 characters
// after the token's start); `back` lists where the rule can start, counted back from the gate's position.
type Judge = (m: RegExpMatchArray, text: string) => boolean
const KEYS: [kind: SecretKind, re: RegExp, gate: string, judge?: Judge, back?: number[]][] = [
	["anthropic-admin-key", /sk-ant-admin[\w-]{10,}/, String.raw`sk-ant-[\w-]{15}`],
	["api-key", /sk-ant-[\w-]{20,}/, String.raw`sk-ant-[\w-]{15}`],
	["openai-key", /sk-(?:proj|svcacct)-[\w-]{20,}/, String.raw`sk-(?:proj|svcacct)-[\w-]{20}`],
	["api-key", /sk-[A-Za-z0-9]{20,}/, String.raw`sk-[A-Za-z0-9]{20}`],
	["api-key", /gh[pousr]_[A-Za-z0-9]{30,}/, String.raw`gh[pousr]_[A-Za-z0-9]{30}`],
	["api-key", /AKIA[0-9A-Z]{16}/, String.raw`AKIA[0-9A-Z]{16}`],
	["api-key", /xox[bpas]-[\w-]{10,}/, String.raw`xox[bpas]-[\w-]{10}`],
	["digitalocean-token", /do[por]_v1_[a-f0-9]{64}/, String.raw`do[por]_v1_[a-f0-9]{64}`],
	["github-pat", /github_pat_[A-Za-z0-9_]{82}/, String.raw`github_pat_[A-Za-z0-9_]{82}`],
	["google-api-key", /AIza[\w-]{35}/, String.raw`AIza[\w-]{35}`],
	["stripe-key", /[rs]k_live_[A-Za-z0-9]{10,}/, String.raw`[rs]k_live_[A-Za-z0-9]{10}`],
	["polar-token", /polar_[a-z]{2,4}_[A-Za-z0-9]{20,}/, String.raw`polar_[a-z]{2,4}_[A-Za-z0-9]{20}`],
	["npm-token", /npm_[A-Za-z0-9]{36}/, String.raw`npm_[A-Za-z0-9]{36}`],
	// hf_ + 34 or more letters or digits (a longer future format too), bounded by anything but a letter or digit (an
	// underscore counts as a boundary: TOKEN_hf_<34>, hf_<34>_old): hf_model, hf_token_path are code. Next to an
	// underscore, hfToken judges the tail (review M5, re-review R-M1).
	["huggingface-token", /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{34,}(?![A-Za-z0-9])/, String.raw`(?<![A-Za-z0-9])hf_[A-Za-z0-9]{34}`, hfToken],
	["groq-key", /gsk_[A-Za-z0-9]{52}/, String.raw`gsk_[A-Za-z0-9]{52}`],
	["replicate-token", /r8_[A-Za-z0-9]{37}/, String.raw`r8_[A-Za-z0-9]{37}`],
	["sendgrid-key", /SG\.[\w-]{22}\.[\w-]{43}/, String.raw`SG\.[\w-]{22}\.`],
	["gitlab-pat", /glpat-[\w-]{20}/, String.raw`glpat-[\w-]{20}`],
	["tailscale-key", /tskey-[a-z]{3,10}-[A-Za-z0-9]{8,}(?:-[A-Za-z0-9]{16,})?/, String.raw`tskey-[a-z]{3,10}-[A-Za-z0-9]{8}`],
	["openrouter-key", /sk-or-v1-[a-f0-9]{64}/, String.raw`sk-or-v1-[a-f0-9]{64}`],
	["telegram-bot-token", /\d{8,10}:[A-Za-z0-9_-]{35}(?![\w-])/, String.raw`(?<=\d{8}):[A-Za-z0-9_-]{35}`, undefined, [8, 9, 10]],
	["discord-bot-token", /[MNO][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,38}/, String.raw`(?<=[MNO][A-Za-z\d_-]{23,25})\.[A-Za-z\d_-]{6}\.`, undefined, [24, 25, 26]],
	["jwt", /(?<![\w-])eyJ[A-Za-z0-9_-]{10,500}\.eyJ[A-Za-z0-9_-]{10,500}\.[A-Za-z0-9_-]{10,500}/, String.raw`(?<![\w-])eyJ[A-Za-z0-9_-]{10}`],
	["putty-key", /PuTTY-User-Key-File-\d:/, String.raw`PuTTY-User-Key-File-\d:`],
	["slack-webhook", /hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/, String.raw`hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]`],
]
// Audit S33: a line of just "sk-" or "eyJ" passed the hint and then ran every rule (and the hf_ rule built a global
// pattern per line): 270-390 ms per MB, ten times anything else. Now the rules are compiled once, as sticky patterns,
// and one pass of GATE finds the positions where some rule could start (each gate zero-width, so no position is
// skipped, a gsk_ hiding an sk_live_ included). At each, only the rules whose gate matched there run, anchored there.
// No two gates can match at one position (they differ in their first characters, or, for the sk- rules, in what
// follows "sk-"), so the first alternative never hides another. The kind is still the first rule in KEYS order that
// matches anywhere in the line.
const STICKY = KEYS.map(([, re]) => new RegExp(re.source, "y"))
const GATES = [...new Set(KEYS.map((k) => k[2]))]
const GATE_RULES = GATES.map((g) => KEYS.flatMap((k, i) => (k[2] === g ? [i] : [])))
const [P_BIT, G_BIT, W_BIT, K_BIT, U_BIT, A_BIT] = [1, 2, 4, 8, 16, 32]
const GATE = new RegExp(`(?=${GATES.map((g) => `(${g})`).join("|")})`, "g")
// Whether a line has any gate position (the provider family's hint).
const GATE_ANY = new RegExp(GATES.join("|"))
// The first provider rule a line matches; a rule with a judge is held only for a match the judge accepts.
function providerKey(text: string): SecretKind | undefined {
	let best = KEYS.length
	GATE.lastIndex = 0
	for (let m = GATE.exec(text); m && best > 0; m = GATE.exec(text)) {
		GATE.lastIndex = m.index + 1
		WORK.hits++
		let g = 0
		while (m[g + 1] === undefined) g++
		best = rulesAt(text, m.index, g, best)
	}
	return best < KEYS.length ? KEYS[best][0] : undefined
}
// The first of gate g's rules (before `best`, in KEYS order) that matches at `pos` (or, for a rule found by its
// separator, at one of the starts `back` lists), or `best`.
function rulesAt(text: string, pos: number, g: number, best: number): number {
	for (const i of GATE_RULES[g]) {
		if (i >= best) break
		const re = STICKY[i]
		const judge = KEYS[i][3]
		for (const back of KEYS[i][4] ?? [0]) {
			if (pos - back < 0) continue
			re.lastIndex = pos - back
			const hit = re.exec(text)
			if (hit && (!judge || judge(hit, text))) return i
		}
	}
	return best
}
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
// The assignment after a name (TAIL): up to where its value starts, the value's 20 characters only looked at (fix round
// 2, R-I2): reading the value in the pattern (`([^\s"'`]{20,300})`) read up to 300 characters at every name, so a line
// dense in names read each stretch again for every name in it. That group was greedy and only needed 20 characters to
// succeed, so this matches exactly where it did, and the value is then cut from the line: to its first space, quote or
// backtick (found once per stretch), at most 300.
const TAIL_HEAD = /([\w.-]{0,40})["']?\s{0,20}(?:[:=]\s{0,20}["']?|\s{1,20}["'])(?=[^\s"'`]{20})/y
const VALUE_END = /[\s"'`]/g
// A value plausible() or HEX32 can take has a digit, or is 32 or more hex characters: found once per stretch too.
const DIGIT_G = /\d/g
// A name character ([\w.-]) and a hex digit, by code: the generic rule looks at a few per name.
const isNameCode = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 45
const isHexCode = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
// Whether text[from, to) is 32 or more hex digits (HEX32): stops at the first that isn't.
function hexRun(text: string, from: number, to: number): boolean {
	if (to - from < 32) return false
	for (let i = from; i < to; i++) if (!isHexCode(text.charCodeAt(i))) return false
	return true
}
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
const DIGIT = /\d/, LOWER = /[a-z]/, UPPER = /[A-Z]/, NON_ALNUM = /[^A-Za-z0-9]/, DIGITS = /\d/g
function plausible(v: string): boolean {
	if (BASE36.test(v)) return (v.match(DIGITS)?.length ?? 0) >= 4
	return DIGIT.test(v) && +LOWER.test(v) + +UPPER.test(v) + +DIGIT.test(v) + +NON_ALNUM.test(v) >= 3
}

// file: what is left of the file's MAX_FILE_VALUES, counted down here.
const NAME_CHAR = /[\w.-]/
const NOT_NAME_CHAR = /[^\w.-]/g
const G_STOP = /[:="']/g
// TAIL's ':', '=' or quote: 40 name characters, a quote, then 20 and 20 spaces.
const TAIL_REACH = 40 + 1 + 40
const HEX32 = /^[0-9a-fA-F]{32,}$/
function genericSecret(text: string, file: { values: number }): boolean {
	NAME_HIT.lastIndex = 0
	let hits = 0
	// Where TAIL can match (fix round 1, C1: a line of key_key_key… or "password password … =" tried TAIL at every name):
	// its ':', '=' or quote is at most TAIL_REACH characters after the name, and it takes at most 40 name characters, so a
	// name with no such character within reach, or more than 40 name characters after it, can't match. Then the names
	// up to where one could are skipped at once, so a stretch of the line costs one search, whatever its names.
	let runEnd = -1, stop = -1, valueEnd = -1, digitAt = -1
	for (let m = NAME_HIT.exec(text); m && hits < MAX_VALUES && file.values > 0; m = NAME_HIT.exec(text)) {
		WORK.hits++
		const p = m.index + m[0].length
		if (p > stop) {
			G_STOP.lastIndex = p
			stop = G_STOP.exec(text)?.index ?? Infinity
		}
		if (stop - p > TAIL_REACH) {
			if (stop === Infinity) break
			NAME_HIT.lastIndex = Math.max(NAME_HIT.lastIndex, stop - TAIL_REACH - 8)
			continue
		}
		if (p >= runEnd) {
			// Mostly the next character ends the run ("key=…"): looked at directly before a search.
			let e = p
			while (e < text.length && e - p <= 40 && isNameCode(text.charCodeAt(e))) e++
			if (e - p <= 40) runEnd = e
			else {
				NOT_NAME_CHAR.lastIndex = e
				runEnd = NOT_NAME_CHAR.exec(text)?.index ?? text.length
			}
		}
		if (runEnd - p > 40) {
			NAME_HIT.lastIndex = Math.max(NAME_HIT.lastIndex, runEnd - 40 - 8)
			continue
		}
		TAIL_HEAD.lastIndex = p
		const t = TAIL_HEAD.exec(text)
		if (!t) continue
		const v0 = TAIL_HEAD.lastIndex
		if (v0 >= valueEnd) {
			VALUE_END.lastIndex = v0
			valueEnd = VALUE_END.exec(text)?.index ?? text.length
		}
		const v1 = Math.min(valueEnd, v0 + 300)
		// No digit in the value and not 32 hex characters: plausible() and HEX32 both refuse it, unread.
		if (v0 >= digitAt) {
			DIGIT_G.lastIndex = v0
			digitAt = DIGIT_G.exec(text)?.index ?? Infinity
		}
		if (digitAt >= v1 && !hexRun(text, v0, v1)) continue
		const value = text.slice(v0, v1)
		WORK.judged += value.length
		let start = m.index
		while (start > 0 && m.index - start < 40 && NAME_CHAR.test(text[start - 1])) start--
		if (!plausible(value) && !HEX32.test(value)) continue
		hits++
		file.values--
		if (looksSecret(text.slice(start, m.index + m[0].length) + t[1], value)) return true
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
// A name's last part over both separators: an archive member written on Windows is `src\\.env`.
const leaf = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
function langOf(path: string): Lang {
	const base = leaf(path).toLowerCase()
	const ext = extname(base)
	if (CODE_EXT.has(ext)) return "code"
	if (ext === ".py") return "py"
	if (SCRIPT_EXT.has(ext)) return "script"
	if (CONFIG_EXT.has(ext) || base === ".env" || base.startsWith(".env.")) return "config"
	return "other"
}
// A password word where wholeWord can accept it: not after a letter, or (camelCase, wifiPassword) a capital after a
// lower-case letter, so a run like "pskpskpsk" isn't a hit at every word (fix round 1, C1). Case-insensitive by hand:
// the camelCase test needs the real case.
const ci = (w: string) => [...w].map((c) => `[${c.toUpperCase()}${c}]`).join("")
const PW_NAME = new RegExp(`(?:(?<![A-Za-z])|(?<=[a-z])(?=[A-Z]))(?:${ci("pass")}(?:${ci("word")}|${ci("wd")}|${ci("phrase")})?|${ci("psk")})`, "g")
// After the name: more identifier, an optional `[]`, up to two words (`PROGMEM`, `const`), then `=` or `:`; or (group 2, only
// valid for `#define NAME "value"`) whitespace before a quote.
const PW_TAIL = /([A-Za-z0-9_.]{0,40})["']?(?:\[\w{0,10}\])?(?:\s{1,20}\w{1,12}){0,2}\s{0,20}(?:[:=]{1,2}\s{0,20}|(\s{1,20})(?=\\?["']))/y
// How far after the name PW_TAIL's ':', '=' or quote can be: 40 name characters, a quote, "[" and 10 and "]", two words
// of 20 spaces and 12 characters, 20 spaces, 20 more before a quote, a backslash.
const PW_TAIL_REACH = 40 + 1 + 12 + 2 * 32 + 20 + 20 + 1
const PW_STOP = /[:="']/g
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
// Whether stripComments walks the line (it has a comment's first character); STRIP_WALK_SHARE: the walk's cost per
// character, as a share of a judged character's.
const stripWalks = (text: string, lang: Lang) => lang !== "config" && (text.includes("/") || (lang === "py" && text.includes("#")))
export const STRIP_WALK_SHARE = 3
function stripComments(text: string, lang: Lang): string {
	// Nothing to strip without a comment's first character (the loop below would copy the line as it is).
	if (!stripWalks(text, lang)) return text
	// What is kept is copied a stretch at a time, never a character at a time (S33-R1: a long line of many "/" cost
	// about ten times plain text through per-character string building).
	let out = ""
	let start = 0
	let i = 0
	let q = ""
	const py = lang === "py"
	while (i < text.length) {
		const c = text[i]
		if (q) {
			if (c === "\\" && i + 1 < text.length) i += 2
			else {
				if (c === q) q = ""
				i++
			}
		} else if (c === '"' || c === "'") {
			q = c
			i++
		} else if (c === "/" && text[i + 1] === "*") {
			const e = text.indexOf("*/", i + 2)
			if (e < 0) break
			out += text.slice(start, i) + " "
			i = e + 2
			start = i
		} else if (c === "/" && text[i + 1] === "/" && (i === 0 || text[i - 1] !== ":")) break
		else if (c === "#" && py) break
		else i++
	}
	return out + text.slice(start, i)
}
// The value after `=`/`:`: a quoted string (also C-escaped `\"..\"` from -D flags), or, in config files, the rest of the
// line minus a ` #` / ` ;` comment.
const PW_QUOTED = /^\\?(["'])([^"'\n]{0,200}?)\\?\1/
const PW_REST = /^([^\s"'#;].{0,199})/
const PW_COMMENT = /\s[#;]/
function pwValue(text: string, from: number, lang: Lang): { v: string; quoted: boolean } | undefined {
	const q = PW_QUOTED.exec(text.slice(from, from + 220))
	if (q) return { v: q[2], quoted: true }
	if (lang !== "config") return undefined
	const rest = PW_REST.exec(text.slice(from, from + 220))
	if (!rest) return undefined
	const cut = rest[1].search(PW_COMMENT) // a comment needs a space before it, so `hun#ter22` stays whole
	return { v: (cut < 0 ? rest[1] : rest[1].slice(0, cut)).trim(), quoted: false }
}
// Whether an identifier holds a password word (WIFI_PASS, wifiPassword, password; not compass, bypass, passed).
function hasPwWord(id: string): boolean {
	PW_NAME.lastIndex = 0
	for (let m = PW_NAME.exec(id); m; m = PW_NAME.exec(id)) if (wholeWord(id, m.index, m[0])) return true
	return false
}
// The hot paths' small patterns, compiled once (audit S33: a regex literal in a function is a new object each call).
const LETTER = /[A-Za-z]/
const LOWER_OR_DIGIT = /[a-z0-9]/
function wholeWord(text: string, index: number, word: string): boolean {
	const prev = index > 0 ? text[index - 1] : ""
	const next = text[index + word.length] ?? ""
	const upper = word === word.toUpperCase()
	if (LETTER.test(prev) && !(word[0] === word[0].toUpperCase() && LOWER_OR_DIGIT.test(prev) && !upper)) return false
	if (LETTER.test(next) && !(!upper && next === next.toUpperCase())) return false
	return true
}
const WIFI_CALL = /WiFi\.(?:begin|softAP)\(\s{0,10}(?:"[^"]{0,64}"|[\w.>-]{1,64}(?:\(\))?)\s{0,10},\s{0,10}"([^"]{0,200})"/
// Arduino storage: doc["password"] = "x", config["pass"] = "x", prefs.putString("wifi_pass", "x"), prefs.putBytes("psk", "x", n).
const INDEX_ASSIGN = /\[\s{0,5}["']([\w.-]{1,40})["']\s{0,5}\]\s{0,5}=\s{0,5}["']([^"']{0,200})["']/
const PUT_CALL = /\.put(?:String|Bytes|Chars)?\(\s{0,5}"([\w.-]{1,40})"\s{0,5},\s{0,5}"([^"]{0,200})"/
const COPY_CALL = /\b(?:strcpy|strncpy|strlcpy|memcpy|sprintf|snprintf)\(\s{0,10}(?:\(\s{0,5}[\w\s*]{1,20}\)\s{0,5})?&?([\w.>[\]-]{1,60})\s{0,10},\s{0,10}(?:\d{1,5}\s{0,10},\s{0,10})?"([^"]{0,200})"/
const QUOTE_CHAR = /["']/
const LAST_WORD = /[A-Za-z][a-z]*$|[A-Z]+$/
const PW_WORD_END = /^(?:word|wd|phrase)$/
const PW_FLAG = /--(?:auth|authorization|pass|passwd|password|psk|passphrase)=\\?["']?([^\s"'\\]{4,200})/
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
	WORK.hinted++
	const text = stripComments(raw, lang)
	// A comment taken off is a pass over the line's characters. A line the stripper walked and kept whole (a long line
	// of "/", S33-R1) still cost that walk: about a third of a judged character each (measured, scrub-cost).
	if (text !== raw) WORK.judged += raw.length
	else if (stripWalks(raw, lang)) WORK.judged += Math.ceil(raw.length / STRIP_WALK_SHARE)
	// WiFi.begin("ssid", "password"), WiFi.begin(ssid, "password"), WiFi.softAP("ap", "password"): the second literal.
	// Each pattern below only where its literal part is (a cheap includes): a hinted line pays for the ones it can match.
	const wb = text.includes("WiFi.") ? WIFI_CALL.exec(text) : null
	if (wb && !pwPlaceholder(wb[1], true)) return true
	// strcpy(password, "..."), memcpy(psk, "...", n): a literal copied into a password-named variable.
	const cp = text.includes("(") ? COPY_CALL.exec(text) : null
	if (cp && hasPwWord(cp[1]) && !pwPlaceholder(cp[2], true)) return true
	for (const [re, lit] of [[INDEX_ASSIGN, "["], [PUT_CALL, ".put"]] as const) {
		const st = text.includes(lit) ? re.exec(text) : null
		if (st && hasPwWord(st[1]) && !pwPlaceholder(st[2], true)) return true
	}
	const au = text.includes("--") ? PW_FLAG.exec(text) : null
	if (au && !pwPlaceholder(au[1], false)) return true
	PW_NAME.lastIndex = 0
	// PW_TAIL reaches its ':', '=' or quote within PW_TAIL_REACH characters of the name, so a name whose next such
	// character is farther can't match (fix round 1, C1: a line of "psk psk … =" ran PW_TAIL at every word). The next
	// one is found once per stretch of the line, not once per name.
	let next = -1, names = 0
	for (let m = PW_NAME.exec(text); m; m = PW_NAME.exec(text)) {
		WORK.hits++
		names++
		const p = m.index + m[0].length
		if (p > next) {
			PW_STOP.lastIndex = p
			next = PW_STOP.exec(text)?.index ?? Infinity
		}
		if (next - p > PW_TAIL_REACH) {
			// The rest of the line searched for a ':', '=' or quote: charged as its characters judged.
			if (next === Infinity) { WORK.judged += text.length - p; break }
			PW_NAME.lastIndex = Math.max(PW_NAME.lastIndex, next - PW_TAIL_REACH - 10)
			continue
		}
		// A name inside a longer word (passes, bypass) is looked at around it: measured about a tail's work.
		if (!wholeWord(text, m.index, m[0])) { WORK.tails++; continue }
		PW_TAIL.lastIndex = p
		WORK.tails++
		const t = PW_TAIL.exec(text)
		if (!t) continue
		// A tail that matched is read again (its last word, the quote after it), its name part once more: charged by
		// their characters.
		WORK.judged += t[0].length + t[1].length
		// `name "value"` (no = or :) is an assignment only in `#define NAME "value"`; elsewhere it is prose or a call.
		// C has no quoted names: `ok ? "PASS" : "FAIL"` is a ternary of strings.
		if (lang === "code" && QUOTE_CHAR.test(text[m.index + m[0].length + t[1].length] ?? "")) continue
		if (t[2] && !DEFINE_BEFORE.test(text.slice(Math.max(0, m.index - 80), m.index))) continue
		const lastWord = t[1] ? (t[1].match(LAST_WORD)?.[0] ?? "").toLowerCase() : ""
		if (t[1] && PW_NOT_VALUE.test(lastWord) && !PW_WORD_END.test(lastWord)) continue
		const val = pwValue(text, PW_TAIL.lastIndex, lang)
		// The value is read from the rest of the line (up to a comment or its end): charged by those characters.
		WORK.judged += text.length - PW_TAIL.lastIndex
		if (val && !(isScript(lang) && prose(val.v, m[0], t[1], text, m.index)) && !pwPlaceholder(val.v, val.quoted)) return true
	}
	// No name at all (the word was inside another one, bypass): the whole line was searched for one, about a tail's work.
	if (!names) WORK.tails++
	return false
}
// user:password@host in a URL, unless the password is a placeholder.
// S33-R1: found by "://" first, each separator tried once (as the Telegram and Discord rules do): a scheme of 2 to 11
// characters ([a-z][a-z0-9+.-]{1,10}) ends at it, then user:password@host from just after it. The regex alone retried
// every start inside the scheme against 64 + 64 characters with no `@` (about ten times plain text). Each separator
// tried is charged URL_TRY_JUDGED (WORK.judged), so a line of many is charged what it costs.
const URL_AFTER = /[^\s:/@"'`<>]{1,64}:([^\s/@"'`<>]{3,64})@[\w.-]/y
// One separator tried, in judged characters: the user:password@host attempt reads at most 64 + 1 + 64 + 2 characters
// once (no retried starts); measured at about a sixth of that in judged characters' cost (test/scrub-cost).
export const URL_TRY_JUDGED = 22
const SCHEME_CHAR = /[A-Za-z0-9+.-]/
const SCHEME_FIRST = /[A-Za-z]/
function urlCreds(text: string): boolean {
	if (!text.includes("://")) return false
	let found = 0
	for (let i = text.indexOf("://"); i >= 0 && found < 20; i = text.indexOf("://", i + 3)) {
		// The scheme: the letters, digits and + . - just before "://", at most 11; one of them, at least 2 back from the
		// separator, must be a letter for a scheme to start there.
		let s = i
		while (s > 0 && i - s < 11 && SCHEME_CHAR.test(text[s - 1])) s--
		let letter = false
		for (let k = s; k <= i - 2 && !letter; k++) letter = SCHEME_FIRST.test(text[k])
		if (!letter) continue
		WORK.judged += URL_TRY_JUDGED
		URL_AFTER.lastIndex = i + 3
		const m = URL_AFTER.exec(text)
		if (!m) continue
		found++
		if (!pwPlaceholder(m[1], false) && !/^(?:pass|password|secret|user|username|token)$/i.test(m[1])) return true
	}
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

// Which families of rules a line can reach (audit S33: a line of just "sk-" or "key" passed a hint of bare words and
// then ran every rule, ten times the cost of plain text). Each check is a necessary condition of its rules, in a superset
// of their classes and case, never a filter of its own, and each costs one pass over the line at most, however dense the
// line is in the words it looks for (fix round 1, C1: a hint with a 160-character tail restarted at every "psk" of a
// line of them cost 49 times plain text):
// P a provider rule's gate (GATE_ANY);
// G a generic name (key, token, secret, password) with one of `: = " '` somewhere after it: TAIL needs one;
// W a password name (pass, psk), --auth or WiFi.begin/softAP with one of `= : , " '` somewhere after it: every password
//   rule needs one. No distance limit, so a comment between the name and its value doesn't hide it (round 1, I1);
// K the header PRIVATE_KEY needs; U a URL with a user and a ':' (urlCreds); A an Authorization header with its scheme,
//   or setAuthorization( (authHeader).
// The first name in a line tells: a name followed by such a character anywhere means the first name is too.
const G_WORD = /key|token|secret|password/i
const W_WORD = /pass|psk|--auth|WiFi\.(?:begin|softAP)/i
const G_AFTER = /[:="']/g
const W_AFTER = /[=:,"']/g
const U_HINT = new RegExp(String.raw`:\/\/[^\s:/@"'` + "`" + String.raw`<>]{1,64}:`)
const A_HINT = new RegExp(String.raw`authorization(?:["'` + "`" + String.raw`]?\s{0,5}[:=]|["'` + "`" + String.raw`]\s{0,5},)[\s"'` + "`" + String.raw`(]{0,12}(?:bearer|basic|token)\s|setAuthorization\(`, "i")
// One cheap test that almost every ordinary line fails: the gates (group 1) and the families' words (group 2), each a
// literal or a gate that fails at the first character its rule couldn't take.
const WORDS = String.raw`key|token|secret|pass|psk|--auth|WiFi\.(?:begin|softAP)|PRIVATE KEY|:\/\/|authorization`
const ANY_HINT = new RegExp(`(${GATES.join("|")})|(${WORDS})`, "i")
const ANY_WORD = new RegExp(WORDS, "gi")
// G, W and U need one of these after their word (G and W as above; U the ':' after the user), so a line whose first
// word has none after it can't reach them. K and A are checked before that (fix round 2, R-I1: setAuthorization with a
// token in backticks needs none of them, and was let through). The backtick is in the set too, so it is a superset of
// every quote the rules take.
const ANY_AFTER = /[:=,"'`]/g
const after = (re: RegExp, text: string, from: number) => {
	re.lastIndex = from
	return re.test(text)
}
// The shortest line each family's rules can hold: W 8 (`psk=abcd`, a value of 4), U 12 (`ab://u:pwd@h`), P 13 (eyJ and
// 10), G 24 (a name, '=' and 20), K and A 27 (the PEM header; `setAuthorization("u","abcd")`). A shorter line is a
// plain one, however many hint words it holds.
// Each family is set only on a line long enough for its rules (S34-R1: a G or U line under its minimum ran the rules,
// and was charged a candidate's work, for nothing they could hold: short key lines cost 17-19 times their bytes).
const MIN_LINE = 8, MIN_P = 13, MIN_U = 12, MIN_G = 24, MIN_A = 27
function families(text: string): number {
	if (text.length < MIN_LINE) return 0
	const m = ANY_HINT.exec(text)
	if (!m) return 0
	WORK.hinted++
	let bits = text.length >= MIN_P && GATE_ANY.test(text) ? P_BIT : 0
	// The first word and where it ends ("://" holds a ':' of its own).
	let end: number
	if (m[2] !== undefined) end = m.index + m[2].length
	else {
		ANY_WORD.lastIndex = m.index
		const w = ANY_WORD.exec(text)
		if (!w) return bits
		end = w.index + w[0].length
	}
	if (text.length >= MIN_A) {
		if (text.includes("PRIVATE KEY")) bits |= K_BIT
		if (A_HINT.test(text)) bits |= A_BIT
	}
	if (!after(ANY_AFTER, text, end)) return bits
	const g = text.length >= MIN_G ? text.search(G_WORD) : -1
	if (g >= 0 && after(G_AFTER, text, g)) bits |= G_BIT
	const w = text.search(W_WORD)
	if (w >= 0 && after(W_AFTER, text, w)) bits |= W_BIT
	if (text.length >= MIN_U && text.includes("://") && U_HINT.test(text)) bits |= U_BIT
	return bits
}
// A binary's strings run only the provider rules: their gates, as one test.
const PROVIDER_HINT = new RegExp(GATES.join("|"))

function scanLine(path: string, line: number, text: string, hits: SecretHit[], lang: Lang, file: { values: number }): void {
	const before = hits.length
	const f = families(text)
	if (!f) return
	// A candidate is a line the rules run on. A line only the password family reaches is charged what passwordRule does
	// on it (its entry covers WIFI's one pass too), or in a file of no type, where that rule returns at once, WIFI's pass
	// as a hit (S34-R1: a candidate's 120 charged short config lines 2-3 times their time).
	if (f & ~W_BIT) WORK.candidates++
	else if (lang === "other" || COMMENT_LINE.test(text)) WORK.hits++
	const key = f & P_BIT ? providerKey(text) : undefined
	if (key) hits.push({ path, line, kind: key })
	else if (f & A_BIT && authHeader(text)) hits.push({ path, line, kind: "auth-header" })
	else if (f & G_BIT && file.values > 0) {
		if (genericSecret(text, file)) hits.push({ path, line, kind: "generic-secret" })
		// The cap reached on this line: the rest of the file isn't judged by the generic rule, so it holds the design.
		else if (file.values <= 0) hits.push({ path, line, kind: "scan-limit" })
	}
	if (f & K_BIT && PRIVATE_KEY.test(text)) hits.push({ path, line, kind: "private-key" })
	const wifi = f & W_BIT ? WIFI.exec(text) : null
	if (wifi && !pwPlaceholder(wifi[3], true)) hits.push({ path, line, kind: "wifi-password" })
	else if (hits.length === before) {
		// A hit is charged one tail more (its value's checks, and the hit kept): a file of such lines read whole (no first-
		// hit stop) is then charged at least its time.
		if ((f & W_BIT && passwordRule(text, lang)) || (f & U_BIT && urlCreds(text))) { WORK.tails++; hits.push({ path, line, kind: "password" }) }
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
		// Its size, so a file read whole (one the scan opens up) is read into one buffer, not chunks joined (memory).
		scanChunks(path, langOf(path), chunks(), hits, firstPerFile, fstatSync(fd).size)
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
/** A decode that ended held (past its cap, or broken) after spending up to `n` bytes of output: counted as scan work and
 * taken from the pool at that (audit S34 review C1: a held decode counted as nothing let a file of a thousand of them
 * cost the measure seconds while it was charged its size). */
function spentOnHold(n: number, pool: { left: number } | undefined): void {
	WORK.bytes += n
	if (pool) pool.left = Math.max(0, pool.left - n)
	overCap()
}
// What the inflated file may be at most: the gzip trailer's ISIZE (the uncompressed size mod 2^32), checked against the
// caps. The inflate is held to exactly that, so a trailer that lies small can't buy more work than it is charged for.
// The decoder's output buffer for a decode whose size is known beforehand (a gzip's trailer, a zip member's or a zstd
// frame's declared size): one buffer of that size, not 16 KB pieces joined at the end, which held the output twice at
// its peak (memory, scan-memory brief). The output and the caps are the same: maxOutputLength still bounds it. Only
// where the size is within the ratio caps (a .blend's frames are not: a tiny one may declare 64 MB, so it isn't used).
const exactChunk = (n: number) => Math.max(n, 64)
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
		return { out: gunzipSync(whole, { maxOutputLength: Math.max(limit, 1), chunkSize: exactChunk(limit) }) }
	} catch (e) {
		// More than the trailer said (a trailer that lies, or several members): too large to check within what it was
		// charged. A *.gz that won't inflate: unreadable. A file that only looked like a gzip is read as what it is.
		// A failed inflate's work is counted at its limit (audit S34 review C1): the work it was allowed to spend.
		if (e instanceof RangeError) return (spentOnHold(limit, undefined), { held: "too-large" })
		return gzName(name) ? { held: "unreadable" } : null
	}
}
// Brotli (.br) and zlib streams (audit, forty-ninth pass: a key in either passed). Read within a gzip's caps: brotli
// and zlib have no size trailer, so each inflates to at most what a gzip of its size may (gzipAllowance), taken from an
// archive's pool as a gzip's trailer size is. Brotli has no magic: by name only (.br), held "unreadable" when it won't
// decode. A zlib stream by name (.zz) or by its header (78 01, 78 5E, 78 9C or 78 DA: CM 8, a 32 KB window, no preset
// dictionary, FCHECK); by the header alone it is zlib only when its first 4 KB inflate cleanly (zlibStream): about one
// in 31 files that start with 0x78 has a valid header, and a binary is never held for it (200,000 random 4 KB bodies
// behind each header: none passed). Inflating past the cap is "too-large"; a .zz that won't inflate "unreadable".
export const brName = (n: string) => /\.br$/i.test(n)
const zzName = (n: string) => /\.zz$/i.test(n)
const zlibHeader = (b: Buffer) => b.length >= 2 && b[0] === 0x78 && (b[1] & 0x20) === 0 && ((b[0] << 8) | b[1]) % 31 === 0
const ZLIB_PROBE = 4096
/** Whether bytes that start with a zlib header are a zlib stream: `head` is its first bytes (`all`: the whole file).
 * A whole file of at most ZLIB_PROBE bytes must inflate completely; a longer one's first ZLIB_PROBE bytes must inflate
 * without an error to at least 16 bytes. */
function zlibStream(head: Buffer, all: boolean): boolean {
	if (!zlibHeader(head)) return false
	try {
		if (all && head.length <= ZLIB_PROBE) return zlib.inflateSync(head, { maxOutputLength: 64 * 1024 }).length > 0
		return zlib.inflateSync(head.subarray(0, ZLIB_PROBE), { finishFlush: zc.Z_SYNC_FLUSH, maxOutputLength: 64 * 1024 }).length >= 16
	} catch (e) {
		return e instanceof RangeError
	}
}
/** A brotli file's content within the caps, or { held }. */
// Inside an archive each is decoded to at most what is left of the pool, and takes what it made (round 4: reserving the
// whole allowance beforehand held a small .br once a git pack had used part of the pool).
export function inflateBrotli(whole: Buffer, pool?: { left: number }): { out: Buffer } | { held: "too-large" | "unreadable" } {
	const limit = Math.min(gzipAllowance(whole.length), pool?.left ?? Infinity)
	if (limit <= 0) return { held: "too-large" }
	try {
		const out = zlib.brotliDecompressSync(whole, { maxOutputLength: limit })
		if (pool) pool.left -= out.length
		return { out }
	} catch (e) {
		spentOnHold(limit, pool)
		return { held: e instanceof RangeError ? "too-large" : "unreadable" }
	}
}
/** A zlib stream's content within the caps, { held }, or null when it isn't one after all (read as what it is). */
export function inflateZlib(whole: Buffer, name: string, pool?: { left: number }): { out: Buffer } | { held: "too-large" | "unreadable" } | null {
	if (!zzName(name) && !zlibStream(whole, true)) return null
	const limit = Math.min(gzipAllowance(whole.length), pool?.left ?? Infinity)
	if (limit <= 0) return { held: "too-large" }
	try {
		const out = zlib.inflateSync(whole, { maxOutputLength: limit })
		if (pool) pool.left -= out.length
		return { out }
	} catch (e) {
		spentOnHold(limit, pool)
		if (e instanceof RangeError) return { held: "too-large" }
		// Its first 4 KB inflated, so it is zlib; cut or broken further on: its content can't be cleared.
		return { held: "unreadable" }
	}
}
/** What a brotli or zlib file will likely inflate to, for the budget's charge beforehand (fix round 1, I2: a tiny .br
 * that inflates to a megabyte was charged its compressed size): its first ZLIB_PROBE bytes inflated (to at most
 * 64 KB; past it, or a broken start, the gzip allowance), scaled to its size and capped at the allowance. Bounded work
 * on Studio's main thread: one 4 KB probe per such file. */
export function inflatedEstimate(head: Buffer, size: number, brotli: boolean): number {
	const allowance = gzipAllowance(size)
	const prefix = head.subarray(0, ZLIB_PROBE)
	try {
		const opts = { maxOutputLength: 64 * 1024, finishFlush: brotli ? zc.BROTLI_OPERATION_FLUSH : zc.Z_SYNC_FLUSH }
		const out = brotli ? zlib.brotliDecompressSync(prefix, opts) : zlib.inflateSync(prefix, opts)
		return Math.min(allowance, Math.ceil((out.length * size) / Math.max(1, prefix.length)))
	} catch {
		return allowance
	}
}
/** Whether the scan reads a file as brotli or zlib (by name, or a zlib stream by its first bytes; `all`: `head` is the
 * whole file). */
const looksBrotliOrZlib = (name: string, head: Buffer, all: boolean) => brName(name) || zzName(name) || zlibStream(head, all)

// ---- Git objects --------------------------------------------------------------------------------------------------
// A project folder packed with its .git (lead-2's ruling on S33-R2): the sync never uploads .git from disk, but an
// archive is served whole, and git history is where old keys stay. So .git inside an archive is read, never skipped:
// - a loose object (.git/objects/xx/…) is a zlib stream of "<type> <size>\0<content>": inflated as any zlib stream, and
//   its content read without that header (gitObjectBody), so a blob is read as the text it is;
// - a pack (.git/objects/pack/*.pack, found by its "PACK" magic and version) is walked entry by entry, each entry
//   inflated to exactly its declared size; then every delta is resolved against its base (OFS_DELTA: an earlier entry
//   of the same pack; REF_DELTA: an object of the same pack by its id), chains at most GIT_MAX_CHAIN deep, every copy
//   checked against the base and the result against its declared size. Every object, whole or resolved, is read; a
//   blob under each name its trees give it (one per kind of file), so a committed .ini is read as an .ini. Held "unreadable": a cut or corrupt pack (its trailing SHA-1 doesn't match), a delta whose base isn't in
//   the pack (a thin pack), a chain too deep, a copy out of range, a size that doesn't match; "too-large": past a cap.
//   Every inflated entry and every resolved object counts against the caps (GZ_MAX_OUT each; in all, what a gzip of the
//   pack's size may inflate to and the archive's pool), which also bounds what is kept in memory while resolving. The
//   owner is told to take the .git folder out of the archive (cloud/onboarding.ts GIT_IN_ARCHIVE);
// - the rest (.idx, config, packed-refs, hooks) is read as any file: config can hold credentials in its remote URLs.
// Besides its bytes (charged as they are scanned), each entry costs an inflate call and a scan of its own (measured,
// review M1: about 15 µs an object in a pack of 4,000 tiny blobs, some 1,300 bytes of plain prose at the same moment),
// and each delta's resolve about 4 µs more: charged GIT_OBJECT_BYTES and GIT_DELTA_BYTES of scan work, so a pack of many
// tiny objects or deltas is charged about what it costs (test/scrub-cost.test.ts).
const GIT_PACK_MAX_OBJECTS = 20_000
const GIT_OBJECT_BYTES = 1536
const GIT_DELTA_BYTES = 384
// git's largest depth in common use (`git repack --depth=250`; its default is 50, review M2). Depth costs only memory
// along a chain, already bounded by the caps: each entry is resolved once, from its base's cached result.
const GIT_MAX_CHAIN = 250
const GIT_TYPES = ["", "commit", "tree", "blob", "tag"]
const gitPackMagic = (b: Buffer) => b.length >= 12 && b.readUInt32BE(0) === 0x5041434b && (b.readUInt32BE(4) === 2 || b.readUInt32BE(4) === 3)
/** Where a git pack starts in a file that isn't one from its first byte (S34 low): a git bundle (a text header of
 * refs, a blank line, then the pack) or a pack behind a few junk bytes. Candidates are bounded: a bundle has one, right
 * after its header (within PACK_BUNDLE_HEAD); otherwise at most PACK_CANDIDATES pack signatures within the first
 * PACK_SNIFF bytes (what the cost estimate and the scan both see of a file's head). A candidate is a pack only when its
 * trailer's SHA-1 proves it, so a binary that merely holds "PACK" stays what it was; each proof hashes the rest of the
 * file and is charged as that much scan work (the upfront measure counts it). null: no pack proved out. */
const PACK_SNIFF = 512
const PACK_CANDIDATES = 4
const PACK_BUNDLE_HEAD = 1024 * 1024
const bundleHeader = (b: Buffer) => b.length >= 16 && /^# v[23] git bundle\n$/.test(b.toString("latin1", 0, 16))
function junkPackStarts(head: Buffer): number[] {
	const out: number[] = []
	const end = Math.min(head.length, PACK_SNIFF)
	for (let k = head.indexOf("PACK", 1, "latin1"); k > 0 && k + 12 <= end && out.length < PACK_CANDIDATES; k = head.indexOf("PACK", k + 1, "latin1"))
		if (gitPackMagic(head.subarray(k, k + 12))) out.push(k)
	return out
}
const embedsPack = (head: Buffer) => bundleHeader(head) || junkPackStarts(head).length > 0
function embeddedPack(whole: Buffer): number | null {
	let starts: number[]
	if (bundleHeader(whole)) {
		const blank = whole.subarray(0, PACK_BUNDLE_HEAD).indexOf("\n\n", 0, "latin1")
		starts = blank < 0 ? [] : [blank + 2]
	} else starts = junkPackStarts(whole)
	for (const k of starts) {
		if (whole.length - k < 32 || !gitPackMagic(whole.subarray(k, k + 12))) continue
		WORK.bytes += whole.length - k
		overCap()
		const end = whole.length - 20
		if (createHash("sha1").update(whole.subarray(k, end)).digest().equals(whole.subarray(end))) return k
	}
	return null
}
/** A git object's content without its "<type> <size>\0" header, when `out` is exactly one (a loose object inflated);
 * otherwise `out` as it is. */
function gitObjectBody(out: Buffer): Buffer {
	const m = /^(?:blob|commit|tree|tag) (\d{1,10})\0/.exec(out.toString("latin1", 0, 20))
	return m && out.length - m[0].length === Number(m[1]) ? out.subarray(m[0].length) : out
}
// Blob ids to their file names, one per kind of file (langOf).
type TreeNames = Map<string, Map<Lang, string>>
/** A tree's entries ("<mode> <name>\0" and a 20-byte id) added to `names`: each file's name (not a folder, 40000, or a
 * submodule, 160000) under its blob's id, one per kind of file. A tree that doesn't parse adds what it had so far. */
function treeNames(t: Buffer, names: TreeNames): void {
	for (let q = 0; q < t.length; ) {
		const sp = t.indexOf(0x20, q), nul = sp < 0 ? -1 : t.indexOf(0, sp)
		if (sp < 0 || nul < 0 || nul + 21 > t.length) return
		const mode = t.toString("latin1", q, sp), leafName = t.toString("utf8", sp + 1, nul)
		if (mode !== "40000" && mode !== "160000") {
			const id = t.toString("hex", nul + 1, nul + 21)
			let m = names.get(id)
			if (!m) names.set(id, (m = new Map()))
			const lang = langOf(leafName)
			if (!m.has(lang)) m.set(lang, leafName)
		}
		q = nul + 21
	}
}
/** The names a git blob is read under: the ones its trees give it, or, for a blob no tree names (a dangling blob, or a
 * loose one whose tree isn't in the archive; S34 low), one of each kind of text file the rules tell apart, so every rule
 * that needs a file type applies as it would to some named file. The extra reads are scan work like any other: the
 * upfront measure (measureFile) adds up every piece, so they are charged before the scan. A blob that is itself
 * something the scan opens up (a committed archive or compressed file) is read once, under `fallback`, as before. */
// Each kind's name follows a NUL, which no real member name carries (badMemberName), so a hit from these reads is told
// apart and its path says why it was checked this way (UNNAMED_NOTE).
const UNNAMED_KINDS = ["\0unnamed.c", "\0unnamed.js", "\0unnamed.py", "\0unnamed.ini"]
const UNNAMED_NOTE = " (an unreferenced git object with no file name, checked as every kind of text file)"
// Each read past a blob's first has a fixed cost on top of its bytes and lines (setting up the leaf's scan): charged
// GIT_READ_BYTES of scan work, so a pack of many tiny unnamed blobs is charged about what it costs (scrub-cost.test.ts).
const GIT_READ_BYTES = 1024
function blobNames(names: string[] | undefined, fallback: string, data: Buffer): string[] {
	const out = names?.length ? names : !data.length || opensUp(fallback, data.subarray(0, ZLIB_PROBE), data.length <= ZLIB_PROBE) ? [fallback] : UNNAMED_KINDS.map((k) => fallback + k)
	WORK.bytes += (out.length - 1) * GIT_READ_BYTES
	return out
}
// A loose object's id, from its path in an archive (.git/objects/xx/<38 hex digits>).
const looseId = (path: string) => { const m = /(?:^|\/)\.git\/objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(path); return m ? m[1] + m[2] : null }
// What an archive's walk for loose trees may read and inflate in all (looseTreeNames): bounded like a listing's peeks.
const LOOSE_TREES_TOTAL = 8 * 1024 * 1024
/** The file names an archive's loose trees give its loose blobs, by blob id, so a loose blob is read as the file it is
 * (round 4). Each loose object's first bytes are inflated to see its type; a tree is inflated whole and walked. Within
 * LOOSE_TREES_TOTAL read and inflated (charged as scan work); past it, or for an object that won't inflate, nothing is
 * named (those blobs are read as each kind of text file, blobNames, and the object is still read and held as before). */
function looseTreeNames(members: Member[], whole: Buffer): Map<string, string[]> {
	const names: TreeNames = new Map()
	let left = LOOSE_TREES_TOTAL
	for (const m of members) {
		if (!looseId(m.name) || m.size > left) continue
		const raw = whole.subarray(m.at, m.at + m.size)
		left -= raw.length
		try {
			const z = m.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(m.usize, left)) })
			left -= m.method === 0 ? 0 : z.length
			const head = zlib.inflateSync(z.subarray(0, 64), { finishFlush: zc.Z_SYNC_FLUSH, maxOutputLength: 64 * 1024 })
			if (head.toString("latin1", 0, 5) !== "tree ") continue
			const t = zlib.inflateSync(z, { maxOutputLength: Math.max(1, Math.min(GZ_MAX_OUT, left)) })
			left -= t.length
			WORK.bytes += raw.length + t.length
			overCap()
			const body = gitObjectBody(t)
			if (body !== t) treeNames(body, names)
		} catch (e) {
			// A stop at the file's work cap ends the file at once (review M1); won't inflate, or past what is left: names
			// nothing.
			if (e instanceof OverWorkCap) throw e
		}
	}
	return new Map([...names].map(([id, m]) => [id, [...m.values()]]))
}
const gitId = (type: number, content: Buffer) => createHash("sha1").update(`${GIT_TYPES[type]} ${content.length}\0`).update(content).digest("hex")
/** A delta applied to its base (git's pack format: the base's and the result's sizes, then copy and insert ops), or
 * null when it doesn't fit: a base of another size, a copy out of the base's range, a reserved op, a result of another
 * size. `room`: the most the result may be (the caps). */
function applyGitDelta(base: Buffer, delta: Buffer, room: number): Buffer | "too-large" | null {
	let p = 0
	const varint = (): number | null => {
		let n = 0
		for (let shift = 0; ; shift += 7) {
			if (p >= delta.length || shift > 28) return null
			const c = delta[p++]
			n += (c & 0x7f) * 2 ** shift
			if (!(c & 0x80)) return n
		}
	}
	const from = varint(), size = varint()
	if (from === null || size === null || from !== base.length) return null
	if (size > room) return "too-large"
	const out = Buffer.allocUnsafe(size)
	let o = 0
	while (p < delta.length) {
		const c = delta[p++]
		if (c & 0x80) {
			let off = 0, len = 0
			for (let i = 0; i < 4; i++) if (c & (1 << i)) { if (p >= delta.length) return null; off += delta[p++] * 2 ** (8 * i) }
			for (let i = 0; i < 3; i++) if (c & (0x10 << i)) { if (p >= delta.length) return null; len += delta[p++] * 2 ** (8 * i) }
			if (len === 0) len = 0x10000
			if (off + len > base.length || o + len > size) return null
			base.copy(out, o, off, off + len)
			o += len
		} else if (c) {
			if (p + c > delta.length || o + c > size) return null
			delta.copy(out, o, p, p + c)
			p += c
			o += c
		} else return null
	}
	return o === size ? out : null
}
/** A git pack's objects within the caps, deltas resolved (see above), or { held }: "unreadable" for what can't be
 * checked (a cut or corrupt pack, a thin pack, a chain too deep, a delta that doesn't fit its base), "too-large" past a
 * cap. `pool`: inside an archive, what is left of its inflate budget. */
export function gitPackObjects(whole: Buffer, pool?: { left: number }): { objects: { data: Buffer; names: string[]; isBlob: boolean }[] } | { held: "too-large" | "unreadable" } {
	const unreadable = { held: "unreadable" as const }, tooLarge = { held: "too-large" as const }
	const count = whole.readUInt32BE(8)
	if (count > GIT_PACK_MAX_OBJECTS) return tooLarge
	// The trailer: a SHA-1 of everything before it (SHA-256 repositories' packs are not read: unreadable).
	const end = whole.length - 20
	if (end < 12 || !createHash("sha1").update(whole.subarray(0, end)).digest().equals(whole.subarray(end))) return unreadable
	let left = Math.min(gzipAllowance(whole.length), pool?.left ?? Infinity)
	const take = (n: number) => {
		if (n > GZ_MAX_OUT || n > left) return false
		left -= n
		if (pool) pool.left -= n
		return true
	}
	// Each entry: its type (a delta takes its base's), its content (a delta's until resolved), its chain depth, and a
	// delta's base: an entry's index (OFS_DELTA) or an object id (REF_DELTA).
	interface Entry { type: number; data: Buffer; depth: number; baseIndex?: number; baseId?: string }
	const entries: Entry[] = []
	const indexAt = new Map<number, number>()
	let p = 12
	for (let i = 0; i < count; i++) {
		if (p >= end) return unreadable
		const at = p
		let c = whole[p++]
		const type = (c >> 4) & 7
		let size = c & 15
		for (let shift = 4; c & 0x80; shift += 7) {
			if (p >= end || shift > 32) return unreadable
			c = whole[p++]
			size += (c & 0x7f) * 2 ** shift
		}
		const e: Entry = { type, data: Buffer.alloc(0), depth: 0 }
		if (type === 6) {
			// OFS_DELTA: the base's distance back, in git's offset encoding; an earlier entry's start.
			if (p >= end) return unreadable
			c = whole[p++]
			let back = c & 0x7f
			while (c & 0x80) {
				if (p >= end || back > 2 ** 40) return unreadable
				c = whole[p++]
				back = (back + 1) * 128 + (c & 0x7f)
			}
			const b = indexAt.get(at - back)
			if (b === undefined) return unreadable
			e.baseIndex = b
		} else if (type === 7) {
			if (p + 20 > end) return unreadable
			e.baseId = whole.toString("hex", p, p + 20)
			p += 20
		} else if (type < 1 || type > 4) return unreadable
		if (!take(size)) return tooLarge
		WORK.bytes += GIT_OBJECT_BYTES
		overCap()
		try {
			const r = zlib.inflateSync(whole.subarray(p, end), { info: true, maxOutputLength: Math.max(size, 1) }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
			if (r.buffer.length !== size) return (WORK.bytes += size, unreadable)
			e.data = r.buffer
			p += r.engine.bytesWritten
		} catch {
			// Past its declared size, or a broken stream: its work counted at its size (review C1).
			WORK.bytes += size
			return unreadable
		}
		indexAt.set(at, entries.length)
		entries.push(e)
	}
	if (p !== end) return unreadable
	// Resolved in waves from the whole objects: each object resolved wakes the deltas waiting on it (by index and by id),
	// so every entry is resolved once, in any order the pack keeps them. A delta left waiting has no base in the pack.
	const byIndex = new Map<number, number[]>(), byId = new Map<string, number[]>()
	const wait = <K>(m: Map<K, number[]>, k: K, i: number) => { const l = m.get(k); if (l) l.push(i); else m.set(k, [i]) }
	const ready: number[] = []
	let waiting = 0
	entries.forEach((e, i) => {
		if (e.baseIndex !== undefined) wait(byIndex, e.baseIndex, i)
		else if (e.baseId !== undefined) wait(byId, e.baseId, i)
		else return void ready.push(i)
		waiting++
	})
	// An id's waiting list is taken once, by the first object with that id (review I1: a list kept and walked again for
	// every later object with the same id made duplicates quadratic); a later duplicate costs one hash and wakes nothing.
	const wake = (base: Entry, list: number[] | undefined): Held | null => {
		if (!list) return null
		for (const d of list) {
			const e = entries[d]
			if (base.depth + 1 > GIT_MAX_CHAIN) return unreadable
			WORK.bytes += GIT_DELTA_BYTES
			overCap()
			const out = applyGitDelta(base.data, e.data, Math.min(GZ_MAX_OUT, left))
			if (out === null) return unreadable
			if (out === "too-large" || !take(out.length)) return tooLarge
			Object.assign(e, { type: base.type, data: out, depth: base.depth + 1, baseIndex: undefined, baseId: undefined })
			waiting--
			ready.push(d)
		}
		return null
	}
	const ids = new Map<number, string>()
	while (ready.length) {
		const i = ready.pop()!
		const base = entries[i]
		const byOffset = byIndex.get(i)
		byIndex.delete(i)
		const held = wake(base, byOffset)
		if (held) return held
		if (!waiting || !byId.size) continue
		const id = gitId(base.type, base.data)
		ids.set(i, id)
		const list = byId.get(id)
		byId.delete(id)
		const held2 = wake(base, list)
		if (held2) return held2
	}
	if (waiting) return unreadable
	// Each blob read under the names its trees give it (review M3: history read as a file of no type missed the rules
	// that need one, a password in a committed .ini), one name per kind of file the scan tells apart (langOf), so a
	// blob is read at most once per kind. Trees are walked entry by entry ("<mode> <name>\0" and a 20-byte id); one that
	// doesn't parse names nothing (it is still read as a binary). A blob no tree names is read as each kind of text file
	// (blobNames).
	const names: TreeNames = new Map()
	for (const e of entries) if (e.type === 2) treeNames(e.data, names)
	return {
		objects: entries.map((e, i) => {
			const named = e.type === 3 && names.size ? names.get(ids.get(i) ?? gitId(e.type, e.data)) : undefined
			return { data: e.data, names: named ? [...named.values()] : [], isBlob: e.type === 3 }
		}),
	}
}

// What a listing may inflate only to see deflated streams' first bytes (inflateHead): PEEK_OUT per stream, PEEK_TOTAL in
// all (input read and output made both count), and at most PEEK_CALLS inflate calls (review M1: streams of empty blocks
// make nothing, so output alone didn't bound them), so the cost of a zip of 2000 members, listed on Studio's main
// thread (scanCost), stays small. Past either, the rest are charged as if compressed.
const PEEK_OUT = 20 * 1024
const PEEK_TOTAL = 8 * 1024 * 1024
const PEEK_CALLS = 2048
// The prefix of a deflated stream inflateHead reads at most.
const PEEK_IN = 4096
/** The first `want` bytes a deflate stream (raw, or a gzip with `gzip`) of `size` bytes inflates to, from `prefix` (its
 * first PEEK_IN bytes or all of it). null when they can't be had cheaply: a prefix that inflates past PEEK_OUT, the
 * listing's PEEK_TOTAL spent, or a broken stream. The caller then assumes the worst (charges as if it were compressed). */
function inflateHead(prefix: Buffer, size: number, gzip: boolean, want: number, peek: { left: number; calls?: number }): Buffer | null {
	const max = Math.min(PEEK_OUT, peek.left)
	if (max < want) return null
	const at = (k: number): Buffer | "big" | null => {
		if ((peek.calls = (peek.calls ?? 0) + 1) > PEEK_CALLS) return null
		peek.left -= Math.min(k, prefix.length)
		try {
			const out = (gzip ? gunzipSync : inflateRawSync)(prefix.subarray(0, k), { finishFlush: zc.Z_SYNC_FLUSH, maxOutputLength: max })
			peek.left -= out.length
			return out
		} catch (e) {
			if (!(e instanceof RangeError)) return null
			peek.left -= max
			return "big"
		}
	}
	// A growing prefix until `want` bytes come out (1 KB gets past any dynamic Huffman header). A prefix that inflates past
	// PEEK_OUT (zeros, repeated lines) is halved until it doesn't; 16 bytes never can (deflate inflates at most 1032 to 1).
	let k = 0
	let out: Buffer | "big" | null = Buffer.alloc(0)
	for (const n of [128, 1024, PEEK_IN]) {
		if (out === null || out === "big" || out.length >= want || size <= k) break
		out = at((k = n))
	}
	while (out === "big" && k > 16) out = at((k = Math.max(16, k >> 1)))
	if (out === null || out === "big") return null
	return out.length >= want || size <= k ? out.subarray(0, want) : null
}

/** Whether a file's name or first bytes say it is a gzip (as the scan decides). */
export const looksGzip = (name: string, head: Buffer) => gzName(name) || gzipHeader(head)

// ---- Other compressed formats -------------------------------------------------------------------------------------
// zstd is read where Node can (zlib.zstdDecompressSync, Node 23.8 and later; the engine's floor is Node 22). xz, bzip2,
// 7z, rar, lz4 and compress (.Z) can't be read without a dependency, so they are held "unreadable", by their first
// bytes or their name, inside an archive too (audit S32: a backup.tar.xz holding a .env passed as a binary's strings).
// The zstd reader the scan uses; undefined where Node has none (a zstd file is then held). Not exported (review M7): only
// withoutZstd turns it off, for one synchronous call.
const ZSTD: { decompress?: (b: Buffer, o: { maxOutputLength: number; chunkSize?: number }) => Buffer } = {
	decompress: typeof (zlib as Partial<typeof zlib>).zstdDecompressSync === "function" ? (b, o) => zlib.zstdDecompressSync(b, o) : undefined,
}
/** Runs `f` as a Node without zstd would (tests of that path); zstd is back when it returns. */
export function withoutZstd<T>(f: () => T): T {
	const keep = ZSTD.decompress
	ZSTD.decompress = undefined
	try {
		return f()
	} finally {
		ZSTD.decompress = keep
	}
}
const HELD_MAGIC = [
	[0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], // xz
	[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
	[0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], // rar (4 and 5)
	[0x04, 0x22, 0x4d, 0x18], // lz4 frame
	[0x02, 0x21, 0x4c, 0x18], // lz4 legacy
	[0x4c, 0x5a, 0x49, 0x50], // lzip "LZIP"
	[0x89, 0x4c, 0x5a, 0x4f, 0x00, 0x0d, 0x0a, 0x1a, 0x0a], // lzop
	[0x4d, 0x53, 0x43, 0x46, 0x00, 0x00, 0x00, 0x00], // cab "MSCF"
].map((m) => Buffer.from(m))
// bzip2: "BZh", the block size (a digit 1-9), then a block's magic (pi's digits) or the end-of-stream one (an empty
// stream); "BZh1 is the bzip2 header" in a text file is text (review M6).
const bzip2Magic = (b: Buffer) => b.length >= 10 && b.toString("latin1", 0, 3) === "BZh" && b[3] >= 0x31 && b[3] <= 0x39 && (b.readUIntBE(4, 6) === 0x314159265359 || b.readUIntBE(4, 6) === 0x177245385090)
// compress (.Z): 1F 9D, then a flags byte: two reserved bits clear and 9 to 16 bits per code.
const compressMagic = (b: Buffer) => b.length >= 3 && b[0] === 0x1f && b[1] === 0x9d && (b[2] & 0x60) === 0 && (b[2] & 0x1f) >= 9 && (b[2] & 0x1f) <= 16
// lzma-alone (.lzma): 5D, a power-of-two dictionary size, then the size or eight FF bytes for "unknown".
const lzmaMagic = (b: Buffer) => b.length >= 13 && b[0] === 0x5d && (b.readUInt32LE(1) & (b.readUInt32LE(1) - 1)) === 0 && b.readUInt32LE(1) >= 4096 && (b.readUInt32LE(9) === 0xffffffff ? b.readUInt32LE(5) === 0xffffffff : b.readUInt16LE(11) === 0)
// GNU tar writes --lzip, --lzma and --lzop too (review M4); .zz is a zlib stream (pigz -z).
const heldName = (n: string) => /\.(?:xz|txz|bz2|tbz2|7z|rar|lz4|lzma|tlz|lz|lzo|cab)$/i.test(n) || /\.Z$/.test(n)
const zstdMagic = (b: Buffer) => b.length >= 4 && b.readUInt32LE(0) === 0xfd2fb528
const zstdName = (n: string) => /\.(?:zst|tzst)$/i.test(n)
// Blender 3.0 and later saves a .blend (and its .blend1 backups) zstd-compressed.
const blendName = (n: string) => /\.blend\d*$/i.test(n)
/** A compressed file the scan reads as zstd, or holds; null for anything else. Without zstd, a .blend that starts with
 * the zstd magic is read as a binary's strings, as it was before zstd was read (the one gap left: its content isn't seen). */
function packedKind(name: string, head: Buffer): "zstd" | "held" | null {
	if (zstdMagic(head) || zstdName(name)) {
		if (!ZSTD.decompress && blendName(name) && zstdMagic(head)) return null
		return ZSTD.decompress ? "zstd" : "held"
	}
	if (heldName(name) || bzip2Magic(head) || compressMagic(head) || lzmaMagic(head) || HELD_MAGIC.some((m) => head.length >= m.length && head.subarray(0, m.length).equals(m))) return "held"
	return null
}
// The name a zstd file's content is read under: .tzst is a tar, .zst is dropped, a .blend stays.
const zstdInner = (n: string) => (/\.tzst$/i.test(n) ? `${n.slice(0, -5)}.tar` : /\.zst$/i.test(n) ? n.slice(0, -4) : n)
// A zstd stream's frames walked at most this many blocks (each at least 3 bytes), and this many frames (each inflated by
// a call of its own): past either, unreadable. Blender writes one frame per megabyte or so.
const ZSTD_MAX_BLOCKS = 1 << 20
const ZSTD_MAX_FRAMES = 1024
interface ZstdFrame { at: number; end: number; size: number | null }
/** A zstd stream's frames walked to its end (RFC 8878): each data frame's bytes and declared content size (null when it
 * doesn't declare one), their total (null when one doesn't), and where the first block ends; undefined when they don't
 * parse to exactly its end. A cut stream inflates to what it has, without an error, so this is what tells it apart.
 * Skippable frames (Blender's seek table) are stepped over. */
function zstdFrames(b: Buffer): { frames: ZstdFrame[]; total: number | null; firstBlockEnd: number } | undefined {
	let p = 0, blocks = 0, firstBlockEnd = 0
	let total: number | null = 0
	const frames: ZstdFrame[] = []
	if (b.length === 0) return undefined
	while (p < b.length) {
		if (p + 8 > b.length) return undefined
		const magic = b.readUInt32LE(p)
		if (magic >>> 4 === 0x184d2a5) {
			p += 8 + b.readUInt32LE(p + 4)
			if (p > b.length) return undefined
			continue
		}
		if (magic !== 0xfd2fb528 || frames.length >= ZSTD_MAX_FRAMES) return undefined
		const at = p
		const fhd = b[p + 4]
		if (fhd & 0x08) return undefined // reserved bit
		const fcsFlag = fhd >> 6, single = (fhd >> 5) & 1
		p += 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3]
		const fcsLen = fcsFlag === 0 ? single : [0, 2, 4, 8][fcsFlag]
		if (p + fcsLen > b.length) return undefined
		const fcs = fcsLen === 0 ? null : fcsLen === 1 ? b[p] : fcsLen === 2 ? b.readUInt16LE(p) + 256 : fcsLen === 4 ? b.readUInt32LE(p) : Number(b.readBigUInt64LE(p))
		p += fcsLen
		for (;;) {
			if (++blocks > ZSTD_MAX_BLOCKS || p + 3 > b.length) return undefined
			const h = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)
			const type = (h >> 1) & 3
			if (type === 3) return undefined
			p += 3 + (type === 1 ? 1 : h >>> 3)
			if (p > b.length) return undefined
			if (!firstBlockEnd) firstBlockEnd = p
			if (h & 1) break
		}
		if ((fhd >> 2) & 1) p += 4 // content checksum
		if (p > b.length) return undefined
		frames.push({ at, end: p, size: fcs })
		total = total === null || fcs === null ? null : total + fcs
	}
	return { frames, total, firstBlockEnd }
}
/** A zstd file's content within a gzip's caps: the total its frames declare is checked against GZ_MAX_OUT and GZ_RATIO
 * times its size and the output must be exactly that; a stream that doesn't declare it is held to its allowance (what a
 * gzip of its size may inflate to). Past a cap "too-large"; cut, broken, or without zstd "unreadable". `pool`: inside an
 * archive, what is left of its inflate budget, as for a gzip. */
export function inflateZstd(whole: Buffer, pool?: { left: number }): { out: Buffer } | { held: "too-large" | "unreadable" } {
	const decompress = ZSTD.decompress
	const frames = zstdFrames(whole)
	if (!decompress || !frames) return { held: "unreadable" }
	const declared = frames.total
	if (declared !== null && (declared > GZ_MAX_OUT || declared > Math.max(GZ_RATIO * whole.length, GZ_RATIO_FLOOR) || (pool && declared > pool.left))) return { held: "too-large" }
	let left = declared ?? Math.min(gzipAllowance(whole.length), pool ? pool.left : Infinity)
	// Frame by frame: Node's zstdDecompressSync stops at the end of the first frame, so a key in a later one would pass.
	const parts: Buffer[] = []
	try {
		for (const f of frames.frames) {
			// A frame that declares more than is left is held before anything is allocated (S42: with another frame that
			// declares no size, the total is unknown, so only this check stops a 25 KB file from allocating hundreds of MB).
			if (f.size !== null && f.size > left) return (spentOnHold(parts.reduce((a, b) => a + b.length, 0), pool), { held: "too-large" })
			const limit = Math.min(f.size ?? left, left)
			const out = decompress(whole.subarray(f.at, f.end), { maxOutputLength: Math.max(limit, 1), chunkSize: f.size === null ? undefined : exactChunk(limit) })
			if ((f.size !== null && out.length !== f.size) || out.length > left) return (spentOnHold(out.length + parts.reduce((a, b) => a + b.length, 0), pool), { held: f.size === null ? "too-large" : "unreadable" })
			left -= out.length
			parts.push(out)
		}
	} catch (e) {
		spentOnHold(Math.min(declared ?? Infinity, gzipAllowance(whole.length), pool ? pool.left : Infinity), pool)
		return { held: e instanceof RangeError ? "too-large" : "unreadable" }
	}
	// One frame (the usual case): its output as it is, not copied (Buffer.concat always copies).
	const out = parts.length === 1 ? parts[0] : Buffer.concat(parts)
	parts.length = 0
	if (pool) pool.left -= out.length
	return { out }
}

/** What a zstd .blend (Blender 3.0+ saves them compressed) may inflate to at most, its own cap: the same as an
 * archive's total. Real ones inflate to 6 to 10 times their size, past a gzip's 16 MB from about 2.7 MB on (review I2).
 * Past it "too-large"; the owner is told to save it without compression. */
export const BLEND_MAX_OUT = 64 * 1024 * 1024 // = ARCHIVE_MAX_OUT, which is declared below
// A real .blend's header: BLENDER, the pointer size (_ 32-bit, - 64-bit), the endianness (v little, V big) and a 3-digit
// version; or Blender 4.x's BLENDER17-01v and a 4-digit version.
const BLENDER_HEADER = /^BLENDER(?:[_-][vV]\d{3}|\d\d-\d\d[vV]\d{4})/
/** Whether inflated content is a real Blender file: its header, and not an archive (re-review R-I1: a tar whose first
 * member is named BLENDER-v300 starts with the same bytes; it is read as a tar). */
function blenderContent(b: Buffer): boolean {
	return BLENDER_HEADER.test(b.toString("latin1", 0, 17)) && !zipMagic(b) && !tarMagic(b) && !(b.length >= 512 && tarHeaderAt(b, 0)) && !tarWithin(b)
}
/** A zstd .blend's content, frame by frame and never joined, so memory stays the file plus one frame's output; held to
 * BLEND_MAX_OUT in all (its declared total, or what comes out), each declared frame to exactly its size. null when it
 * isn't a .blend's content (its first frame doesn't start with BLENDER): read as any zstd file. `ended` says, once the
 * frames are read to the end, whether a later frame failed (that is a hold). */
function blendFrames(whole: Buffer): { held: "too-large" | "unreadable" } | { frames: Generator<Buffer>; ended: { held?: "too-large" | "unreadable" } } | null {
	const decompress = ZSTD.decompress
	const fr = zstdFrames(whole)
	if (!decompress || !fr || !fr.frames.length) return null
	if (fr.total !== null && fr.total > BLEND_MAX_OUT) return { held: "too-large" }
	let left = fr.total ?? BLEND_MAX_OUT
	const one = (f: ZstdFrame): Buffer | { held: "too-large" | "unreadable" } => {
		// As in inflateZstd (S42): a frame declaring more than is left is held before anything is allocated.
		if (f.size !== null && f.size > left) return (spentOnHold(0, undefined), { held: "too-large" })
		try {
			const out = decompress(whole.subarray(f.at, f.end), { maxOutputLength: Math.max(Math.min(f.size ?? left, left), 1) })
			if ((f.size !== null && out.length !== f.size) || out.length > left) return (spentOnHold(out.length, undefined), { held: f.size === null ? "too-large" : "unreadable" })
			left -= out.length
			return out
		} catch (e) {
			spentOnHold(Math.min(f.size ?? left, left), undefined)
			return { held: e instanceof RangeError ? "too-large" : "unreadable" }
		}
	}
	const first = one(fr.frames[0])
	if (!Buffer.isBuffer(first)) return first
	if (!blenderContent(first)) return null
	const ended: { held?: "too-large" | "unreadable" } = {}
	const frames = (function* () {
		yield first
		for (const f of fr.frames.slice(1)) {
			const out = one(f)
			if (!Buffer.isBuffer(out)) return void (ended.held = out.held)
			yield out
		}
	})()
	return { frames, ended }
}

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
// A 512-byte tar header at `at` whose checksum matches (ustar or not): its checksum field octal digits (spaces and NULs
// around them), equal to the sum of the block's bytes with that field read as spaces. A zero block has no digit there.
function tarHeaderAt(b: Buffer, at: number): boolean {
	let digit = false
	for (let i = at + 148; i < at + 156; i++) {
		const c = b[i]
		if (c >= 0x30 && c <= 0x37) digit = true
		else if (c !== 0x20 && c !== 0) return false
	}
	if (!digit) return false
	let sum = 0
	for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : b[at + i]
	return tarNumber(b, at + 148, 8) === sum
}
// GNU tar skips a garbage block and extracts what follows (audit S32, low 2), so a valid header at any 512-aligned
// block within a file's first TAR_SNIFF bytes makes it a tar, whatever its name and first block.
const TAR_SNIFF = 1024 * 1024
// Only blocks with the ustar magic are summed, found by a native search (review M2: summing every block cost up to
// 2 ms per megabyte on Studio's main thread); a v7 tar behind garbage is left to the backlog with headers past 1 MB.
const USTAR = Buffer.from("ustar")
function tarWithin(b: Buffer): boolean {
	const end = Math.min(b.length, TAR_SNIFF)
	for (let i = b.indexOf(USTAR, 257); i >= 0 && i + 5 <= end; i = b.indexOf(USTAR, i + 1)) {
		const at = i - 257
		if (at % 512 === 0 && at + 512 <= end && tarHeaderAt(b, at)) return true
	}
	return false
}
/** A zip (by name or the PK\x03\x04 local-header magic) or a tar (by name, `ustar` at offset 257 of the first header, or
 * a valid header at any 512-aligned block of the first TAR_SNIFF bytes: `head` should hold that much). */
export function archiveKind(name: string, head: Buffer): ArchiveKind | null {
	if (zipName(name) || zipMagic(head)) return "zip"
	if (tarName(name) || tarMagic(head) || tarWithin(head)) return "tar"
	return null
}
// A member name that would land outside the folder it is unpacked into, or can't be a path.
const badMemberName = (n: string) => n === "" || n.includes("\0") || /^[\\/]/.test(n) || /^[A-Za-z]:/.test(n) || n.split(/[\\/]/).includes("..")
// A member the scan will inflate again (and charge for): a gzip, or a zstd where Node reads it.
const gzMember = (name: string, head: Buffer) => gzName(name) || /\.tgz$/i.test(name) || gzipHeader(head) || brName(name) || zzName(name) || zlibHeader(head) || gitPackMagic(head) || embedsPack(head) || (!!ZSTD.decompress && (zstdName(name) || zstdMagic(head)))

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
	const peek = { left: PEEK_TOTAL }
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
		// Whether it will be inflated again as a gzip: by its name, or by its first bytes, stored or (audit S32: a .docx's
		// image1.emz, a logo.svgz) inflated from the start of its deflate stream. Bytes that can't be seen cheaply are
		// charged as if they were a gzip; the scan holds it to that.
		// Its first PACK_SNIFF bytes at most: what a git bundle's header or a pack behind junk needs (embedsPack).
		const head = method === 0 ? read(at, Math.min(PACK_SNIFF, csize)) : usize < 12 ? Buffer.alloc(0) : inflateHead(read(at, Math.min(csize, PEEK_IN)), csize, false, Math.min(usize, PACK_SNIFF), peek)
		const gz = head === null || gzMember(name, head)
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

const ZERO_BLOCK = Buffer.alloc(512)
// What a reference to a buffer that is done with is set to, so it can be freed.
const EMPTY = Buffer.alloc(0)
// The offset of the first block from `off` on that isn't all zeros (or the end): read a megabyte at a time and compared
// a whole block at once, so a tar of 31 MB of zero blocks costs milliseconds (audit S32, low 4).
function skipZeroBlocks(read: Reader, off: number, size: number): number {
	while (off + 512 <= size) {
		const b = read(off, Math.min(size - off, TAR_SNIFF) & ~511)
		let i = 0
		while (i + 512 <= b.length && b.subarray(i, i + 512).equals(ZERO_BLOCK)) i += 512
		off += i
		if (i < b.length || b.length === 0) return off
	}
	return off
}

// null: not a tar at all (its first header's checksum fails, it has no ustar magic, its name isn't a tar's and no
// other block of its first TAR_SNIFF bytes is a valid header), read as what it is.
function tarListing(read: Reader, size: number, name: string): Listing | Held | null {
	const unreadable: Held = { held: "unreadable" }
	const members: Member[] = []
	let count = 0, headers = 0, gzAllow = 0
	let longName: string | null = null
	for (let off = 0; off + 512 <= size; ) {
		const h = read(off, 512)
		if (h.length < 512) return unreadable
		// A zero block ends a tar (tar writes two), but the walk goes on: `cat a.tar b.tar` is read by GNU tar -i, and
		// whatever follows the end is read too (the whole-content pass reads every byte anyway).
		if (h.equals(ZERO_BLOCK)) { off = skipZeroBlocks(read, off + 512, size); continue }
		if (++headers > TAR_MAX_HEADERS) return { held: "too-large" }
		let sum = 0
		for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]
		// A garbage first block of a file named as a tar, or followed by a valid header: GNU tar skips it, so the scan can't
		// pass it as something else.
		if (tarNumber(h, 148, 8) !== sum) return headers === 1 && !tarMagic(h) && !tarName(name) && !tarWithin(read(0, Math.min(size, TAR_SNIFF))) ? null : unreadable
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
		const member = longName ?? (prefix ? `${prefix}/${cString(h, 0, 100)}` : cString(h, 0, 100))
		longName = null
		if (++count > ARCHIVE_MAX_MEMBERS) return { held: "too-large" }
		if (badMemberName(member)) return unreadable
		if (type === "0" || type === "\0" || type === "7") {
			const gz = gzMember(member, read(at, Math.min(PACK_SNIFF, len)))
			if (gz) gzAllow += gzipAllowance(len)
			members.push({ name: member, at, size: len, usize: len, method: 0, gz })
		} else if (type === "5" || type === "1" || type === "2" || type === "3" || type === "4" || type === "6") {
			// Folders, links and devices: nothing to read; one that says it holds data is not what it claims.
			if (len) return unreadable
		} else return unreadable
	}
	return { kind: "tar", members, budget: Math.min(ARCHIVE_MAX_OUT, gzAllow) }
}

const listArchive = (kind: ArchiveKind, read: Reader, size: number, name: string): Listing | Held | null => (kind === "zip" ? zipListing(read, size) : tarListing(read, size, name))

// One member's bytes: stored as they are, deflate inflated to exactly its declared size (taken from the archive's
// budget). Fewer or more bytes than declared: "unreadable".
function memberBytes(m: Member, whole: Buffer, pool: { left: number }): { out: Buffer } | Held {
	const raw = whole.subarray(m.at, m.at + m.size)
	if (raw.length !== m.size) return { held: "unreadable" }
	if (m.method === 0) return { out: raw }
	if (m.usize > pool.left) return { held: "too-large" }
	pool.left -= m.usize
	try {
		const out = inflateRawSync(raw, { maxOutputLength: Math.max(m.usize, 1), chunkSize: exactChunk(m.usize) })
		return out.length === m.usize ? { out } : (spentOnHold(out.length, undefined), { held: "unreadable" })
	} catch {
		spentOnHold(m.usize, undefined)
		return { held: "unreadable" }
	}
}

/** One file the scan reads inside another: `sub` is "" for the file itself or "!<member>"; `name` decides its language
 * (a gzip's name without .gz, a member's own name). whole: the bytes of a file already opened up, read again after what
 * came out of it (skipped once something in it is held); strings: read only as a binary's strings, whatever they are. */
export type Piece =
	| { sub: string; name: string; data: Buffer; whole?: true; strings?: true }
	| { sub: string; held: "too-large" | "unreadable" }
	// A zstd .blend's content, one frame's output at a time (blendFrames); `ended.held` once read to the end: a hold.
	| { sub: string; name: string; frames: Generator<Buffer>; ended: { held?: "too-large" | "unreadable" } }
// outer: a member of an archive that came out of a gzip (gzipped is then the archive's, not its own): a brotli or zlib
// member, or a git pack, is still inflated once, from the archive's pool. What comes out of that is not inflated again.
// git: what came out of git's own storage (a loose object, a pack entry, a resolved delta) is being read. That storage is
// not a compression the user added (S33-R2, round 4): a blob from it is read as the same file on its own would be (a
// committed .br, .gz, .zip or .tar opened once), within the archive's pool, and the nesting rule applies from there. Once
// only: git storage inside that is a compression layer like any other.
// names: a loose object's file names, from a tree that is another loose object of the same archive (looseTreeNames).
interface Depth { gzipped: boolean; inArchive: boolean; pool?: { left: number }; outer?: boolean; git?: true; names?: string[] }
/** Where a blob out of git storage is read from: as a file on its own, within the archive's pool (a top-level pack or
 * loose object gets an archive's). Inside storage already read once, as any member out of a compression. */
const gitDepth = (d: Depth & { pool: { left: number } }): Depth => (d.git ? { ...d, gzipped: true, outer: false, names: undefined } : { gzipped: false, inArchive: false, pool: d.pool, git: true })
// Memory: a buffer that is done with is let go before what comes next is read (the compressed input once it is inflated
// and nothing reads it again, an inflated content once its pieces are read), so a decode's peak is its output plus one
// piece's scan, not every layer at once. `whole` may come in a box (`{ b }`) the caller empties, so the caller's own
// reference doesn't keep it.
function* unpack(input: Buffer | { b: Buffer | null }, name: string, d: Depth, sub: string): Generator<Piece> {
	let whole = Buffer.isBuffer(input) ? input : input.b!
	if (!Buffer.isBuffer(input)) input.b = null
	// A gzip inside a gzip: not inflated again, and not passed as clean.
	if (d.gzipped && isGzip(whole)) return yield { sub, held: "unreadable" }
	if (!d.gzipped && (gzName(name) || gzipHeader(whole))) {
		const r = inflateGzip(whole, name, d.pool)
		if (r && "held" in r) return yield { sub, held: r.held }
		if (r) {
			// Nothing reads the gzip's own bytes again: only its content is read on.
			whole = EMPTY
			const box: { b: Buffer | null } = { b: r.out }
			r.out = EMPTY
			return yield* unpack(box, gzName(name) ? name.slice(0, -3) : name, { ...d, gzipped: true, outer: false }, sub)
		}
		// Began with the gzip magic but isn't one: read as what it is.
		return yield { sub, name, data: whole }
	}
	// Brotli and zlib: inflated once, as a gzip is (a second inflate is not done, and not passed as clean).
	if (whole.length && looksBrotliOrZlib(name, whole, true)) {
		// Out of a gzip: held, as a gzip in a gzip is, except a member of a .tar.gz (a web bundle's precompressed .br
		// assets, fix round 1, M1; a project's .git objects, S33-R2), read from the archive's pool like any member.
		if (d.gzipped && !(d.outer && d.pool)) return yield { sub, held: "unreadable" }
		if (brName(name)) {
			const r = inflateBrotli(whole, d.pool)
			if ("held" in r) return yield { sub, held: r.held }
			whole = EMPTY
			const box: { b: Buffer | null } = { b: r.out }
			r.out = EMPTY
			return yield* unpack(box, name.slice(0, -3), { ...d, gzipped: true, outer: false }, sub)
		}
		// Its own allowance within the outer pool, shared with what a git object in it holds (as a pack's is).
		const own = { left: Math.min(gzipAllowance(whole.length), d.pool?.left ?? Infinity) }
		const start = own.left
		const r = inflateZlib(whole, name, own)
		if (r && "held" in r) return yield { sub, held: r.held }
		if (r) {
			// A git loose object: its content, without the object header, read as a file on its own (gitDepth), under the
			// names its tree gives it when the archive has that tree.
			let out = r.out
			r.out = EMPTY
			let body = gitObjectBody(out)
			if (body !== out) {
				const inner = gitDepth({ ...d, pool: own })
				for (const n of out.toString("latin1", 0, 5) === "blob " ? blobNames(d.names, name, body) : [name]) yield* unpack(body, n, inner, sub)
				if (d.pool) d.pool.left -= start - own.left
			} else {
				if (d.pool) d.pool.left -= start - own.left
				// The content let go before the zlib's own bytes are read as strings below.
				const box: { b: Buffer | null } = { b: body }
				out = body = EMPTY
				yield* unpack(box, zzName(name) ? name.slice(0, -3) : name, { ...d, gzipped: true, outer: false, names: undefined }, sub)
			}
			out = body = EMPTY
			// Then its own bytes as a binary's strings: zlib ignores what follows its stream, yet it is in the served file.
			return yield { sub, name, data: whole, whole: true, strings: true }
		}
	}
	// A git bundle, or a pack behind junk bytes: the pack read as a pack, then what comes before it as a binary's strings.
	// When no pack proves out, the file is read below as it was before.
	if (!gitPackMagic(whole) && embedsPack(whole.subarray(0, PACK_SNIFF))) {
		const k = embeddedPack(whole)
		if (k !== null) {
			yield* unpack(whole.subarray(k), name, d, sub)
			return yield { sub, name, data: whole.subarray(0, k), whole: true, strings: true }
		}
	}
	// A git pack: its whole objects, each inflated once (as a zlib member is), then its own bytes as a binary's strings.
	if (gitPackMagic(whole)) {
		if (d.gzipped && !(d.outer && d.pool)) return yield { sub, held: "unreadable" }
		// The pack's own allowance (a gzip's of its size, within what is left of the outer pool), shared by its objects and
		// by everything found in them (a committed zip): never a fresh pool of its own.
		const own = { left: Math.min(gzipAllowance(whole.length), d.pool?.left ?? Infinity) }
		const start = own.left
		const inner = gitDepth({ ...d, pool: own })
		const r = gitPackObjects(whole, own)
		// A pack that ends held: the outer pool is debited what it inflated and resolved first (review C1).
		if ("held" in r) {
			if (d.pool) d.pool.left -= start - own.left
			return yield { sub, held: r.held }
		}
		// A blob under each name its trees give it (one per kind of file), else under the pack's.
		for (const o of r.objects) for (const n of o.isBlob ? blobNames(o.names, name, o.data) : [name]) yield* unpack(o.data, n, inner, sub)
		if (d.pool) d.pool.left -= start - own.left
		return yield { sub, name, data: whole, whole: true, strings: true }
	}
	// An empty file is clean whatever its name.
	const packed = whole.length ? packedKind(name, whole) : null
	if (packed === "held") return yield { sub, held: "unreadable" }
	if (packed === "zstd") {
		// Inflated once, as a gzip is: a zstd out of a gzip or zstd (or a .tar.gz's member) is not inflated again.
		if (d.gzipped) return yield { sub, held: "unreadable" }
		// A .blend synced as itself gets its own cap and is read frame by frame; one inside an archive takes the archive's
		// pool and a gzip's caps, as any zstd member.
		const blend = blendName(name) && !d.inArchive && !d.pool ? blendFrames(whole) : null
		if (blend && "held" in blend) return yield { sub, held: blend.held }
		if (blend) {
			yield { sub, name, frames: blend.frames, ended: blend.ended }
			return yield { sub, name, data: whole, whole: true, strings: true }
		}
		const r = inflateZstd(whole, d.pool)
		if ("held" in r) return yield { sub, held: r.held }
		// The content let go before the zstd's own bytes are read as strings below.
		const box: { b: Buffer | null } = { b: r.out }
		r.out = EMPTY
		yield* unpack(box, zstdInner(name), { ...d, gzipped: true, outer: false }, sub)
		// Then its own bytes, as a binary's strings (review I1): a skippable frame's payload is never inflated, yet it is in
		// the served file in the clear.
		return yield { sub, name, data: whole, whole: true, strings: true }
	}
	const kind = whole.length ? archiveKind(name, whole) : null
	if (kind) {
		if (d.inArchive || (kind === "zip" && d.gzipped)) return yield { sub, held: "unreadable" }
		const list = listArchive(kind, (at, len) => whole.subarray(at, at + len), whole.length, name)
		if (list && "held" in list) return yield { sub, held: list.held }
		if (list) {
			// An archive out of git storage (a committed zip) takes its budget from the outer archive's pool.
			const start = Math.min(list.budget, d.pool?.left ?? Infinity)
			const pool = { left: start }
			const loose = looseTreeNames(list.members, whole)
			for (const m of list.members) {
				const r = memberBytes(m, whole, pool)
				if ("held" in r) yield { sub: `${sub}!${m.name}`, held: r.held }
				else yield* unpack(r.out, m.name, { gzipped: d.gzipped, inArchive: true, pool, outer: d.gzipped, git: d.git, names: loose.get(looseId(m.name) ?? "") }, `${sub}!${m.name}`)
			}
			if (d.pool) d.pool.left -= start - pool.left
			// Then the archive's whole content, as it was read before members were opened (for a .tar.gz, the inflated
			// tar): what no member covers (headers, link targets, pax records, padding, bytes past the end) is never read
			// less than before. whole: the scan may skip it once a member is held.
			return yield { sub, name, data: whole, whole: true }
		}
	}
	yield { sub, name, data: whole }
}
/** Whether the scan opens a file up (a gzip, a zstd, a zip or a tar, by name or first bytes; or a compressed format it
 * holds) instead of reading it as it is. */
export const opensUp = (name: string, head: Buffer, all = false) => looksGzip(name, head) || looksBrotliOrZlib(name, head, all) || gitPackMagic(head) || embedsPack(head) || packedKind(name, head) !== null || archiveKind(name, head) !== null
/** What the scan reads inside a file it opens up (opensUp): a gzip's content, each zip or tar member (a gzip member
 * inflated once), or { held } past a cap or where it can't be read. Shared with the gallery packer's gate. */
export const fileContents = (whole: Buffer, name: string): Generator<Piece> => unpack(whole, name, { gzipped: false, inArchive: false }, "")

/** The bytes a file costs the per-account scan budget (cloud/store.ts scanBudget): its size, or for a gzip the size it
 * inflates to (its trailer's ISIZE, which the scan holds it to), when it will be inflated; for a zip its members'
 * declared sizes and for a tar its own size, each plus what its gzip members may inflate to (the archive's budget, which
 * the scan holds it to). */
// out.decodes: whether the scan opens the file up (opensUp), so what it decodes to is measured before it is scanned
// (audit S34): a plain file costs its size, nothing to measure.
export function scanCost(full: string, size: number, out?: { decodes: boolean }): number {
	if (out) out.decodes = false
	// Under a gzip's 18 bytes nothing inflates far, except brotli (14 bytes of it make 8 MB): a .br is always probed.
	if (size < 18 && !brName(full)) return size
	let fd: number | null = null
	try {
		fd = openSync(full, "r")
		const f = fd
		const read: Reader = (at, len) => { const b = Buffer.allocUnsafe(Math.max(0, len)); return b.subarray(0, len > 0 ? readSync(f, b, 0, len, at) : 0) }
		// 512 bytes, and the first TAR_SNIFF only when they are a zero block (review M2: a megabyte read of every file cost
		// about 0.25 ms each on Studio's main thread). A tar the walk opens after leading zero blocks is read twice and
		// charged so; one behind a garbage first block is held "unreadable" unread, so charging its size is enough.
		const first = read(0, Math.min(size, 512))
		const head = first.length === 512 && first.equals(ZERO_BLOCK) ? read(0, Math.min(size, TAR_SNIFF)) : first
		if (out) out.decodes = opensUp(full, zlibHeader(head) ? read(0, Math.min(size, ZLIB_PROBE)) : head, size <= Math.max(head.length, ZLIB_PROBE))
		if (gzName(full) || gzipHeader(head)) {
			const limit = gzipLimit(size, read(size - 4, 4).readUInt32LE(0))
			if (limit === null) return size
			// A gzip that holds a tar is read twice: its members, then its whole content. By its name (.tar.gz, .tgz), or
			// (audit S32, low 5) by its first block inflated: a tar header, or zeros the walk skips; charged twice too when
			// that block can't be seen cheaply.
			const tarByName = /\.(?:tar\.gz|tgz)$/i.test(full)
			const block = tarByName ? null : inflateHead(read(0, Math.min(size, PEEK_IN)), size, true, 512, { left: PEEK_TOTAL })
			const twice = tarByName || block === null || (block.length === 512 && (tarHeaderAt(block, 0) || block.equals(ZERO_BLOCK)))
			return Math.max(size, limit) * (twice ? 2 : 1)
		}
		// Brotli or zlib: no size trailer says what it inflates to, so beforehand what its first 4 KB say it will
		// (inflatedEstimate; a zlib's own bytes once more, read again as strings); what it really decodes to (a tar inside
		// too) is then measured by the worker and charged before the scan (measureSecrets, cloud/store.ts). Charging the cap here (a gzip's
		// allowance, 1 MB at least) would make a site's hundred small precompressed .br assets cost minutes of budget.
		const probe = zlibHeader(head) || brName(full) ? read(0, Math.min(size, ZLIB_PROBE)) : head
		if (size <= GZ_MAX_IN && looksBrotliOrZlib(full, probe, size <= ZLIB_PROBE)) {
			const out = inflatedEstimate(probe, size, brName(full))
			return brName(full) ? Math.max(size, out) : Math.max(size, out) + size
		}
		const packed = packedKind(full, head)
		if (packed === "held" || (packed === "zstd" && size > GZ_MAX_IN)) return size
		if (packed === "zstd") {
			const whole = read(0, size)
			const frames = zstdFrames(whole)
			if (!frames) return size
			const declared = frames.total
			// Its first block inflated (a block inflates to at most 128 KB): a .blend's content, or a tar.
			let block: Buffer | null = null
			try { block = ZSTD.decompress!(whole.subarray(0, frames.firstBlockEnd), { maxOutputLength: 256 * 1024 }) } catch {}
			// A .blend: at its cap, whatever its first block says, and its own bytes once more (re-review R-I2: the scan
			// decides "Blender" from the whole first frame, so a first block without BLENDER bought 60 MB of scan for
			// nothing). Overcharges a real one; past the cap declared, it is held without being inflated.
			if (blendName(full)) return declared !== null && declared > BLEND_MAX_OUT ? size : BLEND_MAX_OUT + size
			if (declared !== null && (declared > GZ_MAX_OUT || declared > Math.max(GZ_RATIO * size, GZ_RATIO_FLOOR))) return size
			// What it is held to, and (as for a gzip) twice when it holds a tar: by its name, or by its first block;
			// charged twice when that block is short of 512 bytes.
			const limit = declared ?? gzipAllowance(size)
			const tarByName = tarName(zstdInner(full))
			const twice = tarByName || block === null || (block.length < 512 ? declared === null || declared > block.length : tarHeaderAt(block, 0) || block.subarray(0, 512).equals(ZERO_BLOCK))
			// Plus its own bytes, read once more as strings.
			return Math.max(size, limit) * (twice ? 2 : 1) + size
		}
		const kind = archiveKind(full, head)
		if (!kind || size > GZ_MAX_IN) return size
		const list = listArchive(kind, read, size, full)
		if (!list || "held" in list) return size
		// The whole content is read once, and the members besides: a zip's inflated, a tar's stored in it.
		return (kind === "zip" ? size : 2 * size) + list.budget
	} catch {
		return size
	} finally {
		if (fd !== null) closeSync(fd)
	}
}

// The size of the pieces the text and strings scans are fed (CHUNK, as files are read and decoded content cut). Tests
// set another (withScanChunk): a small one puts many chunk boundaries through every line and run, Infinity feeds a
// file's bytes as one piece (a whole scan). What a file is (UTF-16, binary, opened up) is still decided on its first
// CHUNK, so only the scan's own carry across boundaries is exercised. Findings must not depend on it (parity gate,
// test/scan-parity.test.ts).
const SCAN = { chunk: CHUNK }
/** Runs `f` with the text and strings scans fed pieces of `n` bytes (Infinity: each file's bytes whole). */
export function withScanChunk<T>(n: number, f: () => T): T {
	const keep = SCAN.chunk
	SCAN.chunk = n
	try {
		return f()
	} finally {
		SCAN.chunk = keep
	}
}
// The chunks as read, re-cut to SCAN.chunk: as they are at CHUNK (production), joined at Infinity. A piece is used
// before the next is read (a file's read buffer is reused).
function* fed(chunks: Iterable<Buffer>): Generator<Buffer> {
	const n = SCAN.chunk
	if (n === CHUNK) return yield* chunks
	if (n === Infinity) {
		const all: Buffer[] = []
		for (const b of chunks) all.push(Buffer.from(b))
		return yield Buffer.concat(all)
	}
	for (const b of chunks) for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n)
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
	const base = leaf(name)
	if (base === ".env" || base.startsWith(".env.")) hits.push({ path, line: 1, kind: "env-file" })
	if (isSecretFileName(base) || (gzName(base) && isSecretFileName(base.slice(0, -3)))) hits.push({ path, line: 1, kind: "secret-file" })
}

// A gzip, zip or tar (opensUp) is read whole (up to GZ_MAX_IN) and each piece in it scanned as its own file; any other
// file is streamed.
// sizeHint: the file's size, when known: a file read whole is copied into one buffer of that size as it is read (the
// chunks and their join held it twice); a file that turns out longer falls back to joining its chunks.
function scanChunks(path: string, lang: Lang, chunks: Iterator<Buffer>, hits: SecretHit[], firstPerFile: boolean, sizeHint?: number): void {
	const head = chunks.next()
	const first = head.done ? Buffer.alloc(0) : head.value
	// A compressed format the scan can't read: held at once, unread.
	if (first.length && packedKind(path, first) === "held") return void hits.push({ path, line: 0, kind: "unreadable" })
	if (opensUp(path, first, first.length < CHUNK)) {
		const parts = [Buffer.from(first)]
		let size = first.length
		// One buffer of the file's size, filled as it is read (null once the file is longer than it said).
		let into = sizeHint !== undefined && sizeHint > first.length && sizeHint <= GZ_MAX_IN ? Buffer.allocUnsafe(sizeHint) : null
		if (into) parts[0].copy(into, 0)
		for (let c = chunks.next(); !c.done; c = chunks.next()) {
			size += c.value.length
			if (size > GZ_MAX_IN) return void hits.push({ path, line: 0, kind: "too-large" })
			if (into && size <= into.length) c.value.copy(into, size - c.value.length)
			else {
				if (into) parts.splice(0, parts.length, Buffer.from(into.subarray(0, size - c.value.length)))
				into = null
				parts.push(Buffer.from(c.value))
			}
		}
		if (into) parts.splice(0, parts.length, into.subarray(0, size))
		into = null
		// The file whole, then its chunks let go; unpack takes the only reference to it (the box), so once it has inflated
		// a gzip or brotli nothing keeps the compressed bytes.
		const box: { b: Buffer | null } = { b: parts.length === 1 ? parts[0] : Buffer.concat(parts) }
		parts.length = 0
		const before = hits.length
		// One MAX_FILE_VALUES count for the whole file, shared by its members (audit S32, low 4): 200 members of 9,990
		// values each are held as soon as the same text as one file is.
		const values = { values: MAX_FILE_VALUES }
		// The same bytes read again under another name (a git blob under each kind of file, blobNames): its values were
		// counted once already, and a hit it gives that is already listed (same path, line and kind) is the same hit.
		const read = new WeakSet<Buffer>()
		const key = (h: SecretHit) => `${h.path}\0${h.line}\0${h.kind}`
		for (const p of unpack(box, path, { gzipped: false, inArchive: false }, "")) {
			const at = path + p.sub + ("name" in p && p.name?.includes("\0unnamed.") ? UNNAMED_NOTE : "")
			if (p.sub) nameHits(at, p.sub.slice(1), hits)
			if ("held" in p) hits.push({ path: at, line: 0, kind: p.held })
			else if ("frames" in p) {
				const f = p.frames.next()
				scanLeaf(at, langOf(p.name), f.done ? Buffer.alloc(0) : f.value, p.frames, hits, firstPerFile, values, true)
				if (p.ended.held) hits.push({ path: at, line: 0, kind: p.ended.held })
			} else if (p.whole && hits.length > before) continue // already held by what came out of it
			else if (p.strings) scanStrings(at, fed(bufferChunks(p.data)), hits, firstPerFile)
			else {
				const again = read.has(p.data)
				read.add(p.data)
				const it = bufferChunks(p.data)
				const f = it.next()
				if (!again) scanLeaf(at, langOf(p.name), f.done ? Buffer.alloc(0) : f.value, it, hits, firstPerFile, values, true)
				else {
					const more: SecretHit[] = []
					scanLeaf(at, langOf(p.name), f.done ? Buffer.alloc(0) : f.value, it, more, firstPerFile, { values: values.values }, true)
					const listed = new Set(hits.slice(before).map(key))
					for (const h of more) if (!listed.has(key(h))) { listed.add(key(h)); hits.push(h) }
				}
			}
			if (firstPerFile && hits.length > before) return
		}
		return
	}
	scanLeaf(path, lang, first, chunks, hits, firstPerFile)
}

// One file's bytes as they are: UTF-16 text, a binary's strings, or text.
// values: what is left of the synced file's MAX_FILE_VALUES (shared by an archive's members); a new count by default.
// stable: the chunks' bytes stay as they are while the file is read (a decoded content's pieces, not a reused read buffer),
// so the text scan may keep a view on them instead of a copy (scanText).
function scanLeaf(path: string, lang: Lang, first: Buffer, chunks: Iterator<Buffer>, hits: SecretHit[], firstPerFile: boolean, values = { values: MAX_FILE_VALUES }, stable = false): void {
	const utf16 = utf16Of(first)
	const rest = (): Generator<Buffer> =>
		fed(
			(function* (): Generator<Buffer> {
				yield first
				for (let c = chunks.next(); !c.done; c = chunks.next()) yield c.value
			})(),
		)
	if (utf16) return scanText(path, lang, rest(), hits, firstPerFile, utf16, values)
	if (first.subarray(0, 8192).includes(0)) return scanStrings(path, rest(), hits, firstPerFile)
	scanText(path, lang, rest(), hits, firstPerFile, "utf8", values, stable)
}

function scanText(path: string, lang: Lang, chunks: Iterable<Buffer>, hits: SecretHit[], firstPerFile: boolean, enc: "utf8" | "le" | "be", file: { values: number }, stable = false): void {
	const decoder = new StringDecoder(enc === "utf8" ? "utf8" : "utf16le")
	let odd: Buffer | null = null // UTF-16BE: a chunk's last byte, waiting for its pair
	// The line not ended yet, as the pieces it came in (memory, scan-memory brief): a long line (a 16 MB line of a
	// decoded stream) used to be joined to each new chunk and split again, a copy of the whole line per chunk (+120 MB
	// at its peak); now it is joined once, when its end comes. The lines, their numbers and the work counted (WORK.lines,
	// and overCap at the same points) are exactly what splitting carry + text on /\r?\n/ gave.
	let pending: string[] = []
	// Or, over stable bytes of UTF-8 text, the line not ended yet as a view on them when it is ASCII (then its bytes are its
	// characters), decoded once when it ends: a 16 MB line of a decoded stream costs one string of it, not its chunks'
	// strings and their join besides. Only while `pending` is empty, and the decoder holds no bytes of a character (clean:
	// the last byte it was given was ASCII).
	let view: { ab: ArrayBufferLike; start: number; end: number } | null = null
	let clean = true
	const viewText = (v: { ab: ArrayBufferLike; start: number }, end: number) => Buffer.from(v.ab, v.start, end - v.start).toString("latin1")
	let line = 1
	let start = true
	for (let b of chunks) {
		WORK.bytes += b.length
		if (enc === "be") {
			if (odd) b = Buffer.concat([odd, b])
			odd = b.length % 2 ? Buffer.from(b.subarray(b.length - 1)) : null
			b = Buffer.from(b.subarray(0, b.length - (b.length % 2))).swap16()
		}
		// asc: the chunk's characters are its bytes, one each. joins: it goes on right where the view ends.
		const asc = enc === "utf8" && stable && clean && isAscii(b)
		const joins = asc && view !== null && view.ab === b.buffer && view.end === b.byteOffset
		const nlByte = asc ? b.indexOf(10) : -1
		if (asc && nlByte < 0 && (joins || (view === null && !pending.length))) {
			if (view) view.end += b.length
			else view = { ab: b.buffer, start: b.byteOffset, end: b.byteOffset + b.length }
			if (b.length) start = false
			overCap()
			continue
		}
		// The line so far up to this chunk's first "\n", when the view reaches it; otherwise the view becomes a piece.
		let head: string | undefined
		if (view) {
			if (joins) head = viewText(view, b.byteOffset + nlByte)
			else pending.push(viewText(view, view.end))
			view = null
		}
		if (enc === "utf8" && b.length) clean = b[b.length - 1] < 0x80
		let text = decoder.write(b)
		if (start && text) {
			if (enc !== "utf8" && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
			start = false
		}
		const nl = text.indexOf("\n")
		if (nl < 0) {
			if (text) pending.push(text)
			overCap()
			continue
		}
		let count = 1
		for (let i = text.indexOf("\n", nl + 1); i >= 0; i = text.indexOf("\n", i + 1)) count++
		WORK.lines += count
		overCap()
		// A line ends at a "\n", a "\r" before it taken off (as /\r?\n/ does, also when the "\r" ended the last chunk).
		const cut = (s: string) => (s.charCodeAt(s.length - 1) === 13 ? s.slice(0, -1) : s)
		if (head === undefined) pending.push(text.slice(0, nl))
		let first: string | undefined = cut(head ?? (pending.length === 1 ? pending[0] : pending.join("")))
		pending = []
		let from = nl + 1
		for (let k = 0; k < count; k++) {
			let l: string
			if (first !== undefined) {
				l = first
				first = undefined
			} else {
				const i = text.indexOf("\n", from)
				l = cut(text.slice(from, i))
				from = i + 1
			}
			scanLine(path, line++, l, hits, lang, file)
			if (firstPerFile && hits.length) return
			if ((k & 1023) === 1023) overCap()
		}
		// The rest after the last "\n": a view when the chunk is ASCII (its character offsets are its byte offsets).
		if (from < text.length) {
			if (asc) view = { ab: b.buffer, start: b.byteOffset + from, end: b.byteOffset + b.length }
			else pending.push(text.slice(from))
		}
	}
	if (view) pending.push(viewText(view, view.end))
	pending.push(decoder.end())
	scanLine(path, line, pending.join(""), hits, lang, file)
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
// A long run's parts start STRING_STEP apart, as they always have (STRING_MAX less the 1024 they overlapped by), so the
// parts and the hits' numbers in a run stay where they were; each part reaches STRING_OVERLAP past the next one's start
// (STRING_PART). A piece of the carry starts STRING_CARRY_OVERLAP before the last one's end (scanStrings).
const STRING_STEP = STRING_MAX - 1024
const STRING_CARRY_OVERLAP = 2 * 1024

// ---- How far a strings rule reaches (scan-memory brief) -------------------------------------------------------------
// A run longer than STRING_MAX is judged in parts that overlap (scanStrings), so a match is seen whole only when the
// overlap is at least the longest stretch any strings rule needs: its span. Derived from the rules' own patterns, never a
// guessed number: the most characters a match can take, its lookarounds' context included, except at its end, where a
// match cut short still matches (`sk-` and 20 characters is a key however long the key goes on), so the last element
// counts its fewest repetitions and a trailing optional part none. An unbounded repeat anywhere else (`+` between two
// literals) is Infinity: no overlap covers it. The text rules need none of this: each reads one line, and the scan carries
// a line that isn't ended yet whole into the next chunk (scanText).
interface Reach { min: number; max: number; witness: number; look?: true }
/** The span of a pattern (see above): { max, witness }, `witness` what the overlap must cover. Understands what the
 * scan's patterns use: literals, escapes, classes, groups, lookarounds, alternation, ?, *, + and {m}, {m,}, {m,n}. */
export function patternSpan(source: string): { max: number; witness: number } {
	let i = 0
	const alt = (): Reach => {
		const alts: Reach[] = [seq()]
		while (source[i] === "|") {
			i++
			alts.push(seq())
		}
		return { min: Math.min(...alts.map((a) => a.min)), max: Math.max(...alts.map((a) => a.max)), witness: Math.max(...alts.map((a) => a.witness)) }
	}
	const atom = (): Reach => {
		const c = source[i++]
		if (c === "\\") {
			const e = source[i++]
			if (e === "b" || e === "B") return { min: 0, max: 0, witness: 0 }
			if (e === "u") i += 4
			else if (e === "x") i += 2
			return { min: 1, max: 1, witness: 1 }
		}
		if (c === "[") {
			while (source[i] !== "]") i += source[i] === "\\" ? 2 : 1
			i++
			return { min: 1, max: 1, witness: 1 }
		}
		if (c === "^" || c === "$") return { min: 0, max: 0, witness: 0 }
		if (c !== "(") return { min: 1, max: 1, witness: 1 }
		let look = false
		if (source.startsWith("?:", i)) i += 2
		else if (source.startsWith("?=", i) || source.startsWith("?!", i)) (i += 2), (look = true)
		else if (source.startsWith("?<=", i) || source.startsWith("?<!", i)) (i += 3), (look = true)
		else if (source.startsWith("?<", i)) i = source.indexOf(">", i) + 1
		const inner = alt()
		if (source[i++] !== ")") throw new Error(`patternSpan: unbalanced group in ${source}`)
		// A lookaround matches nothing, but the characters it looks at are context the overlap must hold too.
		return look ? { min: 0, max: inner.max, witness: inner.max, look: true } : inner
	}
	const quantifier = (): [number, number] => {
		const c = source[i]
		let q: [number, number] = [1, 1]
		if (c === "?") q = [0, 1]
		else if (c === "*") q = [0, Infinity]
		else if (c === "+") q = [1, Infinity]
		else if (c === "{") {
			const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i))
			if (!m) return q
			i += m[0].length - 1
			q = [Number(m[1]), m[2] === undefined ? Number(m[1]) : m[3] === "" ? Infinity : Number(m[3])]
		} else return q
		i++
		if (source[i] === "?") i++ // lazy: the same reach
		return q
	}
	const seq = (): Reach => {
		const els: Reach[] = []
		while (i < source.length && source[i] !== "|" && source[i] !== ")") {
			const a = atom()
			const [lo, hi] = quantifier()
			const times = (n: number, k: number) => (n === 0 || k === 0 ? 0 : n * k)
			// As the last element: its first lo - 1 repeats whole, the last one cut short (none when lo is 0).
			els.push({ min: times(lo, a.min), max: times(hi, a.max), witness: lo === 0 ? 0 : times(lo - 1, a.max) + a.witness, look: a.look })
		}
		const max = els.reduce((n, e) => n + e.max, 0)
		// From the end: lookarounds counted whole, optional parts dropped, then the last element that must match cut short.
		let witness = 0, k = els.length - 1
		for (; k >= 0 && (els[k].look || els[k].min === 0); k--) if (els[k].look) witness += els[k].max
		if (k >= 0) witness += els[k].witness
		for (let j = 0; j < k; j++) witness += els[j].max
		return { min: els.reduce((n, e) => n + e.min, 0), max, witness }
	}
	const r = alt()
	if (i !== source.length) throw new Error(`patternSpan: stopped at ${i} of ${source}`)
	return { max: r.max, witness: r.witness }
}
/** The rules the strings scan runs (scanStrings: the provider rules and the private-key rule), each with its span. */
export const STRINGS_RULES: { kind: SecretKind; source: string }[] = [...KEYS.map(([kind, re]) => ({ kind, source: re.source })), { kind: "private-key", source: BIN_PRIVATE_KEY.source }]
// The one rule with an unbounded repeat in its middle: a Slack webhook's two ids (`[A-Z0-9]+` each). Real ones are 9 to 11
// characters; no finite overlap covers the pattern as written, and narrowing it would change what it holds.
export const STRINGS_UNBOUNDED: SecretKind[] = ["slack-webhook"]
/** The overlap between the parts a long run is judged in: the longest span of a strings rule, the unbounded one aside. */
export const STRING_OVERLAP = Math.max(...STRINGS_RULES.filter((r) => !STRINGS_UNBOUNDED.includes(r.kind)).map((r) => patternSpan(r.source).witness))
// Never shorter than the parts were (STRING_MAX).
const STRING_PART = Math.max(STRING_MAX, STRING_STEP + STRING_OVERLAP)
/** The strings scan's overlaps, for the test that holds them to the rules' spans (test/scan-overlap.test.ts). */
export const STRING_OVERLAPS = { part: STRING_PART - STRING_STEP, carry: STRING_CARRY_OVERLAP }
// Streamed: the bytes after the chunk's last byte that is neither printable nor NUL may still be a run going on in the
// next chunk (ASCII or UTF-16LE), so they wait; a piece longer than 2 × STRING_MAX is judged in parts that overlap by
// STRING_CARRY_OVERLAP, and a run longer than STRING_MAX in parts that overlap by STRING_OVERLAP (each at least the
// longest span of a strings rule, the overlap test holds them to it), so no key is cut in two and memory stays bounded.
// (Until the scan-memory brief a run's parts overlapped by 1024, short of the private-key rule's 1361 and a JWT's 1019
// plus context: a key with long header lines across a part's end in a run past 64 KB could be missed.)
function scanStrings(path: string, chunks: Iterable<Buffer>, hits: SecretHit[], firstPerFile: boolean): void {
	let n = 0
	const judge = (s: string): boolean => {
		n++
		WORK.lines++
		overCap()
		if (PROVIDER_HINT.test(s)) {
			WORK.candidates++
			const key = providerKey(s)
			if (key) hits.push({ path, line: n, kind: key })
		}
		if (BIN_PRIVATE_KEY.test(s)) hits.push({ path, line: n, kind: "private-key" })
		return firstPerFile && hits.length > 0
	}
	const judgeRuns = (piece: string): boolean => {
		for (const r of printableRuns(piece))
			for (let i = 0; ; i += STRING_STEP) {
				if (judge(r.slice(i, i + STRING_PART))) return true
				if (i + STRING_MAX >= r.length) break
			}
		return false
	}
	let carry = ""
	for (const b of chunks) {
		WORK.bytes += b.length
		const s = carry + b.toString("latin1")
		let end = s.length
		while (end > 0 && (printable(s.charCodeAt(end - 1)) || s.charCodeAt(end - 1) === 0)) end--
		if (judgeRuns(s.slice(0, end))) return
		carry = s.slice(end)
		while (carry.length > 2 * STRING_MAX) {
			if (judgeRuns(carry.slice(0, 2 * STRING_MAX))) return
			carry = carry.slice(2 * STRING_MAX - STRING_CARRY_OVERLAP)
		}
	}
	judgeRuns(carry)
}

// The matcher's work (audit S33, target 2): bytes read by the rules (what came out of a gzip, zstd or archive member
// too), lines and strings judged, candidates (lines past ANY_HINT, strings past PROVIDER_HINT), which run rules, and
// hits (gate positions and name words a rule was tried at: a dense line costs per hit, fix round 1), and hinted lines
// (past ANY_HINT, whose families are then checked, fix round 1), and the characters of the values the generic rule judged
// (each read once per name it is judged for, fix round 2).
export interface ScanWork { bytes: number; lines: number; hinted: number; candidates: number; hits: number; judged: number; tails: number }
const WORK: ScanWork = { bytes: 0, lines: 0, hinted: 0, candidates: 0, hits: 0, judged: 0, tails: 0 }
// What one line, one candidate and one hit cost, in bytes of plain text scanned at the same moment (measured, see
// test/scrub-cost.test.ts): a 2-byte line costs the scan about 3 times what its bytes do; a candidate line that runs
// its rules and is clean (a near-miss) 60 to 170 bytes' worth, by its rules: 120, so none is charged much under its cost
// (an under-charge is what S33 was) and a cheap one at most about 3 times over; a hit 10 to 20 (20: a line dense in
// names, each tried, is then charged about its time); a line past the hint whose families are then checked (a line of
// just "key") about 16; a value character the generic rule judged (plausible, then looksSecret: a few passes) about 3.
export const WORK_LINE_BYTES = 6
export const WORK_CANDIDATE_BYTES = 120
export const WORK_HIT_BYTES = 20
export const WORK_HINTED_BYTES = 16
export const WORK_JUDGED_BYTES = 3
// A line only the password rule runs on (S34-R1) is charged what that rule does on it, not a candidate's 120: its entry
// (comments stripped, the call patterns' literals looked for: as a hinted line, WORK_HINTED_BYTES), each name it finds
// (WORK_HIT_BYTES), each tail it tries after a name (WORK_TAIL_BYTES), and each value it reads (WORK_JUDGED_BYTES a
// character). Measured against prose at the same moment: a tail tried costs 35-50 bytes' worth.
export const WORK_TAIL_BYTES = 44
// The rate a batch that fails or times out is charged its worker time at (fix round 2, R-M1: one figure measured on the
// development laptop overcharged an honest batch on a slower server several times). Each scan worker measures it once
// at its start, on its own machine (measurePlainRate), within these bounds so a start under load can't set an absurd
// figure; until then the lower bound is used.
export const PLAIN_RATE_MIN = 4 * 1024
export const PLAIN_RATE_MAX = 64 * 1024
const CALIBRATION = Buffer.from("the board holds a sensor and a small regulator near the edge of the case\n".repeat(7000))
/** Bytes of plain text the scan reads per millisecond on this machine: the best of three scans of a fixed 0.5 MB buffer
 * of prose, through the same text path every file takes, clamped to [PLAIN_RATE_MIN, PLAIN_RATE_MAX]. About 15-60 ms. */
export function measurePlainRate(): number {
	let best = Infinity
	for (let i = 0; i < 3; i++) {
		const t = performance.now()
		scanChunks("calibration.txt", "other", [CALIBRATION][Symbol.iterator](), [], true)
		best = Math.min(best, performance.now() - t)
	}
	return Math.min(PLAIN_RATE_MAX, Math.max(PLAIN_RATE_MIN, CALIBRATION.length / Math.max(best, 0.01)))
}
/** The scan's work in plain-text bytes: what the per-account budget is charged for it after the fact (cloud/store.ts). */
export const workUnits = (w: ScanWork) => w.bytes + WORK_LINE_BYTES * w.lines + WORK_HINTED_BYTES * w.hinted + WORK_CANDIDATE_BYTES * w.candidates + WORK_HIT_BYTES * w.hits + WORK_JUDGED_BYTES * w.judged + WORK_TAIL_BYTES * w.tails
// One shared scan budget per synced file (audit S34, lead-2's ruling): what the file decodes to at every depth (archive,
// pack, a zip committed in it, its members) is measured before the scan (measureSecrets: inflating to count is several
// times cheaper than the rules), the store charges that total up front, and only then is the file scanned. While it is
// scanned, its work may not pass WORK_CAP_RATIO times that total (WORK_CAP_FLOOR at least): past it, the file is held
// "too-large" and the batch goes on (a backstop: no file's real work can run far past what was charged before it).
// A file whose measured total passes FILE_SCAN_MAX is "too-large" without being scanned. FILE_SCAN_MAX is the most
// scanCost charges any file: a tar of GZ_MAX_IN read twice, and its compressed members' ARCHIVE_MAX_OUT.
export const FILE_SCAN_MAX = 2 * GZ_MAX_IN + ARCHIVE_MAX_OUT
// Measured on honest files (lead-6's 18 git repositories in four archive kinds, the gallery's 7,240 files, this repo's
// src and test): work at most 3 times the measured total (p99 1.4 for files past 64 KB); synthetic short-line shapes
// 2 to 19. 16 leaves honest files five times room.
export const WORK_CAP_RATIO = 16
export const WORK_CAP_FLOOR = 256 * 1024
/** A file's work cap from its measured total; a negative total (MEASURE_TOO_LARGE, MEASURE_FAILED) passes through: the
 * file is held unread ("too-large", "unreadable"). */
export const workCap = (total: number) => (total < 0 ? total : Math.max(total * WORK_CAP_RATIO, WORK_CAP_FLOOR))
class OverWorkCap extends Error {}
const CAP = { at: Infinity }
function overCap(): void {
	if (CAP.at !== Infinity && workUnits(WORK) > CAP.at) throw new OverWorkCap("past the file's work cap")
}
/** What each file decodes to in all, in bytes the scan will read (every piece at every depth, a pack's per-object
 * charges, and each decode that ended held at the work it was allowed), without running any rule: the first files of
 * `files` whose totals together reach `limit` (one at least; the rest are left for the next batch).
 * - A file's measure stops at its first held piece (review C1): the scan holds the file there too, so going on would
 *   only cost. Its total is what was spent up to that point.
 * - MEASURE_TOO_LARGE (-1): past FILE_SCAN_MAX (held "too-large", charged FILE_SCAN_MAX).
 * - MEASURE_FAILED (-2): the measure couldn't finish (review M2): held "unreadable", charged its estimate at least.
 * - A file that is gone or a directory: 0 (the scan skips it too). */
export const MEASURE_TOO_LARGE = -1
export const MEASURE_FAILED = -2
export function measureSecrets(root: string, files: string[], limit = Infinity): number[] {
	const totals: number[] = []
	let sum = 0
	for (const path of files) {
		if (totals.length && sum >= limit) break
		const t = measureFile(join(root, path), path)
		totals.push(t)
		sum += t < 0 ? FILE_SCAN_MAX : t
	}
	return totals
}
function measureFile(full: string, path: string): number {
	let size: number
	try {
		const st = statSync(full)
		if (st.isDirectory()) return 0
		size = st.size
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" ? 0 : MEASURE_FAILED
	}
	let fd: number | null = null
	const before = WORK.bytes
	try {
		fd = openSync(full, "r")
		const head = Buffer.allocUnsafe(Math.min(size, CHUNK))
		const first = head.subarray(0, readSync(fd, head, 0, head.length, 0))
		if (!first.length || packedKind(path, first) === "held" || !opensUp(path, first, size < CHUNK)) return size
		if (size > GZ_MAX_IN) return size
		const whole = Buffer.allocUnsafe(size)
		const got = readSync(fd, whole, 0, size, 0)
		let total = 0
		const spent = () => total + WORK.bytes - before
		for (const p of fileContents(whole.subarray(0, got), path)) {
			if ("held" in p) break
			if ("frames" in p) {
				for (const f of p.frames) { total += f.length; if (spent() > FILE_SCAN_MAX) return MEASURE_TOO_LARGE }
				if (p.ended.held) break
			} else total += p.data.length
			if (spent() > FILE_SCAN_MAX) return MEASURE_TOO_LARGE
		}
		return spent() > FILE_SCAN_MAX ? MEASURE_TOO_LARGE : Math.max(size, spent())
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" ? 0 : MEASURE_FAILED
	} finally {
		WORK.bytes = before
		if (fd !== null) closeSync(fd)
	}
}
const addWork = (to: ScanWork, from: ScanWork) => {
	to.bytes += from.bytes
	to.lines += from.lines
	to.hinted += from.hinted
	to.candidates += from.candidates
	to.hits += from.hits
	to.judged += from.judged
	to.tails += from.tails
}

/** `files` are paths relative to `root`; hits are sorted by path, then line. A gone entry or a directory is skipped (it
 * will not be served); an existing file that cannot be read gives an "unreadable" hit at line 0, so the scan fails closed.
 * `opts.work`, when given, gets the scan's work (workUnits' terms) added to it; `opts.onFile` is told the work so far
 * after each file (the scan worker reports it, so a batch that fails or times out is still charged what it did). */
type FindOpts = { firstPerFile?: boolean; work?: ScanWork; onFile?: (work: ScanWork) => void; caps?: number[] }
/** The parity gate's hook (test/scan-parity.test.ts): while `sizes` holds chunk sizes, every findSecrets call is run again
 * fed at each (withScanChunk) and throws when any hit (path, line, kind, file) differs from the call's own. The call's
 * work, onFile and result are its own run's. Empty in production. */
export const SCAN_PARITY: { sizes: number[] } = { sizes: [] }
export function findSecrets(root: string, files: string[], opts: FindOpts = {}): SecretHit[] {
	const hits = findSecretsOnce(root, files, opts)
	if (!SCAN_PARITY.sizes.length) return hits
	const keep = { ...WORK }
	const show = (h: SecretHit[]) => JSON.stringify(h.map((x) => [x.path, x.line, x.kind, x.file ?? null]))
	for (const n of SCAN_PARITY.sizes) {
		const again = withScanChunk(n, () => findSecretsOnce(root, files, { firstPerFile: opts.firstPerFile, caps: opts.caps }))
		if (show(again) !== show(hits)) throw new Error(`scan parity: fed in ${n}-byte chunks, the scan found ${show(again)}; at ${CHUNK}: ${show(hits)}`)
	}
	Object.assign(WORK, keep)
	return hits
}
function findSecretsOnce(root: string, files: string[], opts: FindOpts): SecretHit[] {
	WORK.bytes = WORK.lines = WORK.hinted = WORK.candidates = WORK.hits = WORK.judged = WORK.tails = 0
	const hits: SecretHit[] = []
	for (const [index, path] of files.entries()) {
		// caps: each file's work cap (workCap of its measured total); a negative one is held unread: MEASURE_FAILED
		// "unreadable", anything else "too-large".
		const cap = opts.caps?.[index]
		if (cap !== undefined && !(cap >= 0)) {
			hits.push({ path, line: 0, kind: cap === MEASURE_FAILED ? "unreadable" : "too-large" })
			opts.onFile?.({ ...WORK })
			continue
		}
		// firstPerFile: each file gets its own list, and its scan stops at its first hit (the store keeps only that one).
		const own: SecretHit[] = opts.firstPerFile ? [] : hits
		const full = join(root, path)
		const base = leaf(path)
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
		CAP.at = cap === undefined ? Infinity : workUnits(WORK) + cap
		try {
			if (!opts.firstPerFile || !own.length) scanFile(path, full, own, opts.firstPerFile)
		} catch (e) {
			if (e instanceof OverWorkCap) own.push({ path, line: 0, kind: "too-large" })
			else if ((e as NodeJS.ErrnoException).code !== "ENOENT") own.push({ path, line: 0, kind: "unreadable" })
		} finally {
			CAP.at = Infinity
		}
		// A member's hit names the synced file too: the store keeps hits per file.
		for (const h of own.slice(mark)) if (h.path !== path && h.path.startsWith(`${path}!`)) h.file = path
		if (own !== hits) hits.push(...own.slice(0, 1))
		opts.onFile?.({ ...WORK })
	}
	if (opts.work) addWork(opts.work, WORK)
	return hits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
}
