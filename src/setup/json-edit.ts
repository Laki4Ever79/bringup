// A client's JSON config changed in place: one member set inside one object, every other byte of the file as it was
// (its indentation, line endings, number spellings, key order). Used by `add` and `connect` (src/setup/clients.ts) so
// writing Oposum's entry never rewrites the person's other settings (audit S36c).
//
// Public, in the engine.
import { randomBytes } from "node:crypto"
import { closeSync, existsSync, fchmodSync, fchownSync, fsyncSync, lstatSync, openSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs"
import { basename, dirname, join } from "node:path"

// A parsed value with where it sits in the text ([start, end)).
type Node =
	| { kind: "object"; start: number; end: number; members: { key: string; value: Node }[] }
	| { kind: "array"; start: number; end: number; items: Node[] }
	| { kind: "scalar"; start: number; end: number }

// Why a file can't be changed safely: not strict JSON (comments, a byte-order mark, cut off), or a value a JSON reader
// would change (a key twice, a number past what a double holds exactly).
export class JsonEditRefused extends Error {}

const WS = new Set([" ", "\t", "\n", "\r"])
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const HEX4 = /^[0-9a-fA-F]{4}$/
// The largest config edited in place; a bigger one is left alone, the entry printed (MCP configs are a few KB).
export const CONFIG_EDIT_MAX = 4 * 1024 * 1024

// Strict JSON, with the places of every value; throws JsonEditRefused. Strings are scanned by a loop (a regex over a
// string of megabytes overflowed the stack); nesting, the only recursion, is capped at 200 levels.
export function scanJson(text: string): Node {
	let i = 0
	const ws = () => {
		while (i < text.length && WS.has(text[i])) i++
	}
	const fail = (why: string): never => {
		throw new JsonEditRefused(why)
	}
	const string = (): string => {
		const start = i
		i++ // the opening quote
		for (;;) {
			if (i >= text.length) fail("not plain JSON: a string isn't closed")
			const c = text.charCodeAt(i)
			if (c === 0x22) break
			if (c < 0x20) fail(`not plain JSON at character ${i + 1}`)
			if (c === 0x5c) {
				const e = text[i + 1]
				if (e === "u") {
					if (!HEX4.test(text.slice(i + 2, i + 6))) fail(`not plain JSON at character ${i + 1}`)
					i += 6
				} else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2
				else fail(`not plain JSON at character ${i + 1}`)
			} else i++
		}
		i++ // the closing quote
		return JSON.parse(text.slice(start, i)) as string
	}
	const value = (depth: number): Node => {
		if (depth > 200) fail("nested too deep")
		ws()
		const start = i
		const c = text[i]
		if (c === "{") {
			i++
			const members: { key: string; value: Node }[] = []
			const seen = new Set<string>()
			ws()
			if (text[i] === "}") return i++, { kind: "object", start, end: i, members }
			for (;;) {
				ws()
				if (text[i] !== '"') fail(`not plain JSON at character ${i + 1}`)
				const key = string()
				if (seen.has(key)) fail(`the key ${JSON.stringify(key).slice(0, 60)} appears twice in one object`)
				seen.add(key)
				ws()
				if (text[i] !== ":") fail(`not plain JSON at character ${i + 1}`)
				i++
				members.push({ key, value: value(depth + 1) })
				ws()
				if (text[i] === ",") { i++; continue }
				if (text[i] === "}") return i++, { kind: "object", start, end: i, members }
				fail(`not plain JSON at character ${i + 1}`)
			}
		}
		if (c === "[") {
			i++
			const items: Node[] = []
			ws()
			if (text[i] === "]") return i++, { kind: "array", start, end: i, items }
			for (;;) {
				items.push(value(depth + 1))
				ws()
				if (text[i] === ",") { i++; continue }
				if (text[i] === "]") return i++, { kind: "array", start, end: i, items }
				fail(`not plain JSON at character ${i + 1}`)
			}
		}
		if (c === '"') return string(), { kind: "scalar", start, end: i }
		for (const w of ["true", "false", "null"]) if (text.startsWith(w, i)) return (i += w.length), { kind: "scalar", start, end: i }
		NUMBER.lastIndex = i
		const m = NUMBER.exec(text)
		if (!m) fail(`not plain JSON at character ${i + 1}`)
		const lex = m![0], n = Number(lex)
		if (!Number.isFinite(n)) fail(`the number ${lex.slice(0, 40)} is beyond what a JSON reader keeps`)
		if (/^-?\d+$/.test(lex) && !Number.isSafeInteger(n)) fail(`the integer ${lex.slice(0, 40)} is past 2^53, where a JSON reader changes it`)
		i += lex.length
		return { kind: "scalar", start, end: i }
	}
	const root = value(0)
	ws()
	if (i !== text.length) fail(`not plain JSON at character ${i + 1}`)
	return root
}

// The file's own style: its line ending, its indent unit, and whether it is on one line.
function styleOf(text: string): { eol: string; unit: string; oneLine: boolean } {
	const eol = text.includes("\r\n") ? "\r\n" : "\n"
	const oneLine = !text.trim().includes("\n")
	const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  "
	return { eol, unit, oneLine }
}

// The text with obj.members[key] set to v (added last when absent), every other byte unchanged. path: the keys from the
// root to the object to change; a missing object on the way is added holding the rest. Throws JsonEditRefused when the
// file isn't strict JSON, holds a value a reader would change, or something on the path isn't an object.
export function setMember(text: string, path: string[], v: unknown): string {
	if (text.length > CONFIG_EDIT_MAX) throw new JsonEditRefused(`it is over ${CONFIG_EDIT_MAX / 1048576} MB, more than this edits in place`)
	const root = scanJson(text)
	const { eol, unit, oneLine } = styleOf(text)
	const fmt = (x: unknown, depth: number) => (oneLine ? JSON.stringify(x) : JSON.stringify(x, null, unit).split("\n").join(eol + unit.repeat(depth)))
	const member = (k: string, x: unknown, depth: number) => `${JSON.stringify(k)}${oneLine ? ":" : ": "}${fmt(x, depth)}`
	let at: Node = root
	let depth = 0
	let want: unknown = v
	let key = path[path.length - 1]
	if (at.kind !== "object") throw new JsonEditRefused("the file isn't a JSON object")
	for (let p = 0; p < path.length - 1; p++) {
		const m: { key: string; value: Node } | undefined = (at as Extract<Node, { kind: "object" }>).members.find((x) => x.key === path[p])
		if (!m) {
			// Add the rest of the path as one new member here.
			want = path.slice(p + 1).reduceRight<unknown>((acc, k) => ({ [k]: acc }), v)
			key = path[p]
			break
		}
		if (m.value.kind !== "object") throw new JsonEditRefused(`"${path[p]}" isn't an object`)
		at = m.value
		depth++
	}
	const obj = at as Extract<Node, { kind: "object" }>
	const existing = obj.members.find((x) => x.key === key)
	let out: string
	if (existing) out = text.slice(0, existing.value.start) + fmt(want, depth + 1) + text.slice(existing.value.end)
	else if (!obj.members.length) {
		const body = oneLine ? `{${member(key, want, depth + 1)}}` : `{${eol}${unit.repeat(depth + 1)}${member(key, want, depth + 1)}${eol}${unit.repeat(depth)}}`
		out = text.slice(0, obj.start) + body + text.slice(obj.end)
	} else {
		const last = obj.members[obj.members.length - 1].value.end
		out = text.slice(0, last) + (oneLine ? `,${member(key, want, depth + 1)}` : `,${eol}${unit.repeat(depth + 1)}${member(key, want, depth + 1)}`) + text.slice(last)
	}
	// What a reader gets must be exactly the old values with this one member set.
	const expected = JSON.parse(text) as Record<string, unknown>
	let o = expected as Record<string, unknown>
	for (let p = 0; p < path.length - 1; p++) {
		if (!o[path[p]] || typeof o[path[p]] !== "object") o[path[p]] = {}
		o = o[path[p]] as Record<string, unknown>
	}
	o[path[path.length - 1]] = v
	if (JSON.stringify(JSON.parse(out)) !== JSON.stringify(expected)) throw new JsonEditRefused("the change would touch other values")
	return out
}

// Written whole or not at all: a temp file in the same folder, flushed to disk, then renamed over the file. A symlinked
// file stays a link (its target is replaced); the file's mode is kept, and its owner and group where this user may set
// them (a no-op as the owner; as another user, e.g. root, the original owner). Extended ACLs aren't copied: a config
// carrying them gets the folder's defaults. beforeRename: tests make the write fail there.
export function writeFileAtomic(path: string, data: string, o: { beforeRename?: (tmp: string) => void } = {}): void {
	const target = existsSync(path) && lstatSync(path).isSymbolicLink() ? realpathSync(path) : path
	const had = existsSync(target)
	const dir = dirname(target)
	const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`)
	let fd: number | null = null
	try {
		fd = openSync(tmp, "wx", had ? 0o600 : 0o666)
		if (had) {
			const st = statSync(target)
			fchmodSync(fd, st.mode & 0o7777)
			if (process.platform !== "win32") try { fchownSync(fd, st.uid, st.gid) } catch {}
		}
		writeSync(fd, data)
		fsyncSync(fd)
		closeSync(fd)
		fd = null
		o.beforeRename?.(tmp)
		renameSync(tmp, target)
	} catch (e) {
		if (fd !== null) try { closeSync(fd) } catch {}
		rmSync(tmp, { force: true })
		throw e
	}
	try {
		const d = openSync(dir, "r")
		try { fsyncSync(d) } finally { closeSync(d) }
	} catch {
		// a folder can't be flushed everywhere (Windows): the rename is done
	}
}
