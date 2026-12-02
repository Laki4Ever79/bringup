import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

// The few git commands a linked folder needs, all local: init, add, commit, show, log. Never push, never touch
// remotes or config (the author is given per command), never rewrite history.

// Every git command the engine runs goes through gitArgs (S29, lead-6's security pass, 1 Dec 2026): a repo Bringup reads
// (a team's part library, a linked folder, the run's history, a clone) may carry its own config, and git runs
// core.fsmonitor and hooks from it as programs. They are switched off on every call; a call that can fetch or clone
// also refuses file:// transports (protocol.file.allow=never), so a submodule can't pull a local path in.
export const SAFE_GIT_CONFIG = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
export const FETCH_GIT_CONFIG = [...SAFE_GIT_CONFIG, "-c", "protocol.file.allow=never"]
export const gitArgs = (args: string[], o: { fetch?: boolean } = {}): string[] => [...(o.fetch ? FETCH_GIT_CONFIG : SAFE_GIT_CONFIG), ...args]
// git's own output for these args, run safely; throws as execFileSync does.
export const gitRun = (args: string[], opts: Parameters<typeof execFileSync>[2] = {}, o: { fetch?: boolean } = {}) => execFileSync("git", gitArgs(args, o), opts)

// The address stays bringup@localhost whatever the name: lastBringupCommit finds Bringup's commits by it.
const author = (name = "Bringup") => ["-c", `user.name=${name}`, "-c", "user.email=bringup@localhost", "-c", "commit.gpgsign=false"]

// timeoutMs: a ceiling for each git command (the run's history passes one: a stale index.lock or a slow hook must not
// block a run); none by default, as the linked folder always had.
export interface GitOptions {
	timeoutMs?: number
}

export function git(dir: string, args: string[], name?: string, opts: GitOptions = {}): string {
	return execFileSync("git", gitArgs(["-C", dir, ...author(name), ...args]), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) })
}

// Whether an error is a git command killed by its timeoutMs.
export const gitTimedOut = (e: unknown) => (e as { code?: string } | null)?.code === "ETIMEDOUT"

export function hasGit(): boolean {
	try {
		execFileSync("git", gitArgs(["--version"]), { stdio: "ignore" })
		return true
	} catch {
		return false
	}
}

// A repo of its own: the folder itself has .git (a folder inside some other repo gets its own, so Bringup never
// commits into the surrounding project).
export function ensureRepo(dir: string, opts: GitOptions = {}): void {
	if (!existsSync(join(dir, ".git"))) git(dir, ["init", "-q"], undefined, opts)
}

export interface BaseCommit {
	hash: string
	// The contract revision the commit was generated from (its Bringup-Revision trailer).
	revision: number
}

// The newest commit Bringup made: what it generated last, the base every edit is compared with.
export function lastBringupCommit(dir: string): BaseCommit | null {
	let out = ""
	try {
		out = git(dir, ["log", "-1", "--author=bringup@localhost", "--format=%H%n%B"])
	} catch {
		return null // no commits yet
	}
	const [hash, ...body] = out.trim().split("\n")
	const rev = /^Bringup-Revision: (\d+)$/m.exec(body.join("\n"))
	return hash && rev ? { hash, revision: Number(rev[1]) } : null
}

// A file's bytes at a commit, or null if it isn't there.
export function showAt(dir: string, commit: string, path: string): Buffer | null {
	try {
		return execFileSync("git", gitArgs(["-C", dir, "show", `${commit}:${path}`]), { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 })
	} catch {
		return null
	}
}

// Commits exactly these paths (never `add -A`: the user's other files, staged or not, are theirs). With no paths it
// still records the settled revision, as an empty commit made without touching the index.
// name: the author name (the address stays bringup@localhost).
export function commitPaths(dir: string, paths: string[], message: string, name?: string, opts: GitOptions = {}): string {
	const g = (args: string[], n?: string) => git(dir, args, n, opts)
	if (paths.length > 0) {
		g(["add", "--", ...paths])
		g(["commit", "-q", "--allow-empty", "--only", "-m", message, "--", ...paths], name)
		return g(["rev-parse", "HEAD"]).trim()
	}
	let parent: string | null = null
	try {
		parent = g(["rev-parse", "-q", "--verify", "HEAD"]).trim()
	} catch (e) {
		if (gitTimedOut(e)) throw e
		parent = null
	}
	const tree = parent ? g(["rev-parse", `${parent}^{tree}`]).trim() : g(["hash-object", "-t", "tree", "-w", "--stdin"]).trim()
	const commit = execFileSync("git", gitArgs(["-C", dir, ...author(name), "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"]), { input: message, encoding: "utf8", ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) }).trim()
	g(["update-ref", "HEAD", commit])
	return commit
}
