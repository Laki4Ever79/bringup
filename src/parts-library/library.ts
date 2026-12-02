import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { LIBRARY_DIR } from "../brand/names.js"
import { git } from "../runner/git.js"
import { type Ban, checkBan, checkPart, decodeText, DEFAULT_RULES, type LibPart, MAX_FILE_BYTES, parseJsonl, parseRules, type Problem, type Rules } from "./format.js"

export { bannedMatch, DEFAULT_RULES } from "./format.js"
export type { Ban, LibPart, Problem, Rules } from "./format.js"

export interface Library {
	dir: string
	preferred: LibPart[]
	banned: Ban[]
	rules: Rules
	problems: Problem[]
	// The git commit the folder is at, and whether it has uncommitted changes; null/false when there is no git.
	commit: string | null
	dirty: boolean
}

const GIT_TIMEOUT_MS = 5000
const isDir = (p: string) => {
	try {
		return statSync(p).isDirectory()
	} catch {
		return false
	}
}

// The library folder for a design: an explicit path wins (and must be a directory); else oposum-library/ in the
// design's folder or any parent, but only inside a git repository, up to its root (a .git folder or file). A folder
// outside any repo is checked alone, never its parents, so a library planted in /tmp or ~ is never picked up.
export function findLibrary(designDir: string, explicit?: string): string | null {
	if (explicit) return isDir(explicit) ? resolve(explicit) : null
	const start = resolve(designDir)
	let root: string | null = null
	for (let d = start; ; d = dirname(d)) {
		if (existsSync(join(d, ".git"))) {
			root = d
			break
		}
		if (dirname(d) === d) break
	}
	// A symlinked oposum-library/ is followed only while its real path stays inside the repo (or, outside any repo,
	// inside the start folder): a link out to /tmp or ~ is no team's library.
	const bound = realOrNull(root ?? start)
	const inside = (cand: string) => {
		const real = realOrNull(cand)
		return real !== null && bound !== null && within(real, bound)
	}
	const own = join(start, LIBRARY_DIR)
	if (!root) return isDir(own) && inside(own) ? own : null
	for (let d = start; ; d = dirname(d)) {
		const cand = join(d, LIBRARY_DIR)
		if (isDir(cand) && inside(cand)) return cand
		if (d === root || dirname(d) === d) return null
	}
}

const realOrNull = (p: string) => {
	try {
		return realpathSync(p)
	} catch {
		return null
	}
}
const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep)
// What a library's files may resolve into: the repo holding its real folder, or that folder itself outside any repo.
function boundaryOf(dir: string): string | null {
	const real = realOrNull(dir)
	if (!real) return null
	for (let d = real; ; d = dirname(d)) {
		if (existsSync(join(d, ".git"))) return d
		if (dirname(d) === d) return real
	}
}

// One file's text, or null (a missing file is fine; an over-size or unreadable one is a problem, never a throw).
function readCapped(dir: string, file: string, problems: Problem[], bound: string | null): string | null {
	const p = join(dir, file)
	try {
		const st = statSync(p)
		if (!st.isFile()) return null
		// A file linked out of the repo is never read (its target could be anything on the machine).
		const real = realpathSync(p)
		if (!bound || !within(real, bound)) {
			problems.push({ file, line: 1, why: "a link to a file outside the repo, not read" })
			return null
		}
		if (st.size > MAX_FILE_BYTES) {
			problems.push({ file, line: 1, why: `file over ${MAX_FILE_BYTES} bytes, ignored` })
			return null
		}
		return decodeText(readFileSync(p))
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") problems.push({ file, line: 1, why: `unreadable file (${String((e as NodeJS.ErrnoException).code ?? "error").replace(/[^A-Z0-9_]/g, "")})` })
		return null
	}
}

function gitState(dir: string): { commit: string | null; dirty: boolean } {
	const opts = { timeoutMs: GIT_TIMEOUT_MS }
	try {
		if (git(dir, ["rev-parse", "--is-inside-work-tree"], undefined, opts).trim() !== "true") return { commit: null, dirty: false }
	} catch {
		return { commit: null, dirty: false }
	}
	let commit: string | null = null
	try {
		commit = git(dir, ["rev-parse", "HEAD"], undefined, opts).trim() || null
	} catch {
		// a repo with no commit yet
	}
	let dirty = false
	try {
		dirty = git(dir, ["status", "--porcelain", "--", "."], undefined, opts).trim() !== ""
	} catch {
		// unknown: not dirty
	}
	return { commit, dirty }
}

export function readLibrary(dir: string): Library {
	const problems: Problem[] = []
	const bound = boundaryOf(dir)
	const pref = readCapped(dir, "preferred.jsonl", problems, bound)
	const ban = readCapped(dir, "banned.jsonl", problems, bound)
	const rul = readCapped(dir, "rules.json", problems, bound)
	const p = pref === null ? { items: [] as LibPart[], problems: [] } : parseJsonl(pref, "preferred.jsonl", checkPart)
	const b = ban === null ? { items: [] as Ban[], problems: [] } : parseJsonl(ban, "banned.jsonl", checkBan)
	const r = rul === null ? { rules: { ...DEFAULT_RULES }, problems: [] } : parseRules(rul)
	return { dir, preferred: p.items, banned: b.items, rules: r.rules, problems: [...problems, ...p.problems, ...b.problems, ...r.problems], ...gitState(dir) }
}

export type LibraryFound = "flag" | "brief" | "cwd" | "out"

// Where a run finds its library, first hit wins: --library, the brief's folder (walking up), the working directory
// (walking up), the run's output folder (walking up). Runs usually write outside the team's repo, so the brief's folder
// and the cwd come before the out folder. An explicit path that is not a folder finds nothing (main.ts refuses it earlier).
export function discoverLibrary(o: { flag?: string; briefDir?: string; cwd?: string; outDir?: string }): { dir: string; found: LibraryFound } | null {
	if (o.flag) {
		const d = findLibrary(o.flag, o.flag)
		return d ? { dir: d, found: "flag" } : null
	}
	for (const [found, from] of [["brief", o.briefDir], ["cwd", o.cwd], ["out", o.outDir]] as const) {
		const d = from ? findLibrary(from) : null
		if (d) return { dir: d, found }
	}
	return null
}

// The one console line a run prints for the library it uses, so a library found by walking up is never silent.
export const libraryLine = (lib: Pick<Library, "dir" | "commit">, found: LibraryFound) => `Part library: ${lib.dir} (found by ${found}, commit ${lib.commit ?? "none"})`
