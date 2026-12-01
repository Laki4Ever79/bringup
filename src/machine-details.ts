// The machine's own details kept out of files that leave it (S16): a published design's files carried the author's home
// folder, user name and host name (report.md's trajectory path, fab/README.txt, the CNC simulation's Renode files, ROS
// launch logs). Writers call stripMachineText on what they write; the connector calls stripMachine on every text file
// before it goes to Studio, as a backstop for writers nobody has fixed yet.
//
// What changes, and only in these shapes, so a design's own words are never touched:
// - the run folder's own path becomes run-relative ("drive/rev-2/x.json");
// - the home folder becomes "~" (as written, JSON-escaped, Windows in any case and with either separator, and as a
//   dashed folder name: "-home-<user>-…", Claude Code's scratchpad);
// - the user name inside a home-shaped path ("/home/<user>/", "/Users/<user>/", "C:\Users\<user>\") and in
//   "<user>@<host>" becomes "user";
// - the host name in "<user>@<host>" and in ROS's log folder names ("-<host>-<pid>") becomes "host"; a bare host name
//   only in a log, report.md or trace.jsonl (isLogLike), never in source or config.
// A common word (DENY: ubuntu, raspberrypi, dev, …) is never taken for a user or host name, and a top-level folder
// (/root, /tmp, /) never for a home. A file with a NUL byte in its first 8 KB is binary and is left alone.
//
// Public, in the engine: no imports from src/dashboard or cloud/.
import { realpathSync } from "node:fs"
import { homedir, hostname, userInfo } from "node:os"
import { resolve } from "node:path"

export interface MachineIds {
	runDirs: string[]
	homes: string[]
	users: string[]
	hosts: string[]
}

// Names that are also ordinary words in design files (a PlatformIO platform, /dev/tty…, a Docker base image).
const DENY = new Set(["ubuntu", "debian", "raspberrypi", "pi", "dev", "admin", "root", "user", "test", "build", "src", "opt", "tmp", "node", "localhost", "host", "home", "users"])
const safe = <T>(f: () => T): T | undefined => {
	try {
		return f()
	} catch {
		return undefined
	}
}
const real = (p: string) => safe(() => realpathSync(p))
const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x !== ""))]
const trimSep = (p: string) => p.replace(/[/\\]+$/, "")
const isWin = (p: string) => /^[A-Za-z]:[\\/]/.test(p)
// A home worth rewriting has at least two segments (/home/x, C:\Users\x): /root, /tmp and / are system folders.
const deepEnough = (p: string) => p.split(/[\\/]+/).filter((s) => s && !/^[A-Za-z]:$/.test(s)).length >= 2
const nameOk = (n: string, min: number) => n.length >= min && !DENY.has(n.toLowerCase()) && !/[/\\\s@]/.test(n)

// This machine's details: from the environment (HOME/USERPROFILE, USER/USERNAME/LOGNAME, HOSTNAME/COMPUTERNAME) and the
// OS's own answers, each path with its real path.
export function machineIds(runDir?: string, env: NodeJS.ProcessEnv = process.env): MachineIds {
	const paths = (xs: (string | undefined)[]) => uniq(uniq(xs).flatMap((p) => [p, real(p)]).map((p) => (p ? trimSep(p) : p)))
	return {
		runDirs: runDir ? paths([runDir, resolve(runDir)]).filter(deepEnough) : [],
		homes: paths([env.HOME, env.USERPROFILE, homedir()]).filter(deepEnough),
		users: uniq([env.USER, env.USERNAME, env.LOGNAME, safe(() => userInfo().username)]).filter((u) => nameOk(u, 2)),
		hosts: uniq([env.HOSTNAME, env.COMPUTERNAME, safe(() => hostname())]).filter((h) => nameOk(h, 3)),
	}
}

// Logs and the run's narrative files: where a bare host name is the machine's, not a design's word.
export const isLogLike = (path: string) => /\.log(\.\d+|\.gz)?$/i.test(path) || /(^|\/)(report\.md|trace\.jsonl)$/i.test(path)

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
// A path as a regex source matching it as written and JSON-escaped ("\\" for "\", "\/" for "/"); a Windows path with
// either separator.
function pathRe(p: string): string {
	const segs = p.split(/[\\/]+/)
	const sep = isWin(p) ? "(?:\\\\{1,2}|\\\\?/)" : "(?:/|\\\\/)"
	return segs.map(esc).join(sep)
}
const longestFirst = (xs: string[]) => [...xs].sort((a, b) => b.length - a.length)
// The home folder as a folder name, "/" turned to "-" (Claude Code's scratchpad, /tmp/claude-1000/-home-<user>-…/).
const slugs = (ids: MachineIds) => ids.homes.map((h) => h.replace(/[/\\:]+/g, "-")).filter((h) => h.startsWith("-") && h.length > 6)
const NAME_CHAR = "A-Za-z0-9_.-"

type Rule = [RegExp, string | ((m: string, g1?: string) => string)]
function rules(ids: MachineIds, enc: (s: string) => string, log: boolean): Rule[] {
	const out: Rule[] = []
	const e = (s: string) => esc(enc(s))
	// The run folder first (it usually sits under the home): "<run>/x" → "x", the bare folder → ".".
	for (const d of longestFirst(ids.runDirs)) out.push([new RegExp(`${pathRe(enc(d))}(\\\\{1,2}/?|/|(?![${NAME_CHAR}]))`, isWin(d) ? "gi" : "g"), (_m, sep) => (sep ? "" : ".")])
	for (const h of longestFirst(ids.homes)) out.push([new RegExp(`${pathRe(enc(h))}(?![${NAME_CHAR}])`, isWin(h) ? "gi" : "g"), "~"])
	for (const h of longestFirst(slugs(ids))) out.push([new RegExp(`${e(h)}(?![A-Za-z0-9_.])`, "g"), "~"])
	for (const u of ids.users) {
		// Inside a home-shaped path, on any machine's layout.
		out.push([new RegExp(`((?:/|\\\\/)home(?:/|\\\\/)|/Users/|\\b[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/))${e(u)}(?![${NAME_CHAR}])`, "gi"), (_m, pre) => `${pre}user`])
		for (const h of ids.hosts) out.push([new RegExp(`(?<![${NAME_CHAR}])${e(u)}@${e(h)}(?![A-Za-z0-9])`, "g"), "user@host"])
		// S16-R1, outside paths, only where a key says it is the user's name and the value is exactly it: a JSON or dict
		// value of "user"/"username"/"owner"/"logname", an env dump's USER=, LOGNAME=, USERNAME= (any text file), and a
		// URL-encoded home path.
		out.push([new RegExp(`(["'](?:user|username|owner|logname)["']\\s*:\\s*["'])${e(u)}(?=["'])`, "gi"), (_m, pre) => `${pre}user`])
		out.push([new RegExp(`((?<![A-Za-z0-9_])(?:USER|LOGNAME|USERNAME)["']?\\s*[=:]\\s*["']?)${e(u)}(?![${NAME_CHAR}])`, "g"), (_m, pre) => `${pre}user`])
		out.push([new RegExp(`(%2F(?:home|Users)%2F)${e(u)}(?![${NAME_CHAR}])`, "gi"), (_m, pre) => `${pre}user`])
	}
	for (const h of ids.hosts) {
		// S16-R1: a hostname/host_name/HOSTNAME line's value (env dumps, yaml), in any text file.
		out.push([new RegExp(`((?<![A-Za-z0-9_])["']?(?:hostname|host_name)["']?\\s*[=:]\\s*["']?)${e(h)}(?![A-Za-z0-9])`, "gi"), (_m, pre) => `${pre}host`])
		// ROS's log folders: <date>-<host>-<pid>.
		out.push([new RegExp(`-${e(h)}-(?=\\d)`, "g"), "-host-"])
		if (log) out.push([new RegExp(`(?<![A-Za-z0-9])${e(h)}(?![A-Za-z0-9])`, "g"), "host"])
	}
	return out
}
// Cheap first look: a file holding none of these has nothing to strip. A path's last segment stands for its every
// spelling (Windows' case and separators, the JSON-escaped forms).
const needles = (ids: MachineIds) => [...[...ids.runDirs, ...ids.homes].map((p) => p.split(/[\\/]/).pop()!), ...ids.users, ...ids.hosts, ...slugs(ids)]
const hasAny = (has: (n: string) => boolean, ids: MachineIds) => needles(ids).some((n) => has(n) || has(n.toLowerCase()))

function apply(text: string, rs: Rule[]): string {
	let t = text
	for (const [re, to] of rs) t = typeof to === "string" ? t.replace(re, to) : t.replace(re, (m: string, g1?: unknown) => to(m, typeof g1 === "string" ? g1 : undefined))
	return t
}

// For a writer: the text it is about to write, without the machine's details. opts.log: the text is a log or the run's
// report, where a bare host name is the machine's.
export function stripMachineText(text: string, ids: MachineIds, opts: { log?: boolean } = {}): string {
	if (!hasAny((n) => text.includes(n), ids)) return text
	return apply(text, rules(ids, (s) => s, Boolean(opts.log)))
}

export const isBinary = (b: Buffer) => b.subarray(0, 8192).includes(0)

// For the connector: a run file's bytes (path relative to the run, "/" separators) without the machine's details. A
// binary file, or one with nothing to strip, comes back as the same Buffer. Matching works on the bytes (latin1 maps
// each byte to one character), so a file that isn't valid UTF-8 keeps every byte it doesn't change.
export function stripMachine(content: Buffer, ids: MachineIds, path: string): Buffer {
	if (isBinary(content) || !hasAny((n) => content.includes(n), ids)) return content
	const latin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1")
	const out = apply(content.toString("latin1"), rules(ids, latin1, isLogLike(path)))
	return Buffer.from(out, "latin1")
}
