// Before an npm or MCP Registry publish: check the exact package npm would upload, unpacked, for anything personal or
// secret, and that the release's version is consistent. Read-only: it never publishes, bumps or commits.
//
//   npx tsx scripts/release-check.ts            the package as it stands (exit 1 on any finding)
//   npx tsx scripts/release-check.ts --json     the same, as JSON
// A reviewed false positive goes into scripts/release-allow.json ({file, what, sha, why}); the sha is printed with it.
//
// What it checks:
//   1. Version: package.json, server.json (and its package entry) agree; that version is not on npm yet; CHANGELOG.md
//      has a dated heading for it (not "unreleased").
//   2. Files: nothing from publish-public's private roots, no .env (other than .env.example), keys, certificates,
//      databases, firmware images or archives; the package stays under a size limit.
//   3. Secrets: the engine's own scanner (src/security/scrub.ts findSecrets) over every file, archives included.
//   4. Personal information: this machine's home path, user name and host name; the git user email of this checkout
//      and of the global config; any e-mail address outside a short allow list; a private repository's name.
// Findings name the file, the line and the kind, never the matched value.
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs"
import { homedir, hostname, tmpdir, userInfo } from "node:os"
import { join, relative } from "node:path"
import { findSecrets } from "../src/security/scrub.ts"
import { PRIVATE_ROOTS, PUBLIC_EMAIL } from "./publish-public.ts"

export interface Finding { check: string; file?: string; line?: number; what: string; sha?: string }

const MAX_PACKAGE_BYTES = 8 * 1024 * 1024
const FORBIDDEN_FILE = [
	{ re: /(^|\/)\.env(\.(?!example$)[^/]*)?$/, what: "an .env file" },
	{ re: /\.(pem|key|p12|pfx|jks|keystore|crt|cer)$/i, what: "a key or certificate file" },
	{ re: /(^|\/)(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$/, what: "an SSH key" },
	{ re: /\.(db|sqlite|sqlite3)$/i, what: "a database" },
	{ re: /\.(bin|elf|hex|uf2|dfu)$/i, what: "a firmware image" },
	{ re: /\.(zip|tar|tgz|gz|7z|rar|xz|bz2|zst)$/i, what: "an archive" },
	{ re: /(^|\/)(\.git|node_modules|\.cache|\.pio)\//, what: "a tool or cache folder" },
	{ re: /^catalog\/learned\//, what: "learned catalog data" },
]
// Addresses that may appear in a published file.
const EMAIL_ALLOW = [/@example\.invalid$/i, /@users\.noreply\.github\.com$/i, /^team@oposum\.dev$/i, /@example\.(com|org|net)$/i, /^noreply@/i, /^no-reply@/i, /@(apache|gnu|fsf|cern)\.(org|ch)$/i]
const PRIVATE_REPOS = ["bringup-dev"]
const TEXT = /\.(ts|mts|js|mjs|cjs|json|md|txt|py|h|hpp|c|cpp|ino|ini|yaml|yml|toml|tsx|html|css|svg|sh|cfg|csv|kicad_\w+|xml|example)$|(^|\/)(LICENSE|NOTICE|Dockerfile[^/]*)$/i

function sh(cmd: string, args: string[], cwd: string): string {
	return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}
function quiet(cmd: string, args: string[], cwd: string): string {
	try { return sh(cmd, args, cwd) } catch { return "" }
}
function walk(dir: string, out: string[] = [], base = dir): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name)
		if (statSync(p).isDirectory()) walk(p, out, base)
		else out.push(relative(base, p))
	}
	return out
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function versionFindings(root: string): Finding[] {
	const f: Finding[] = []
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string }
	const server = JSON.parse(readFileSync(join(root, "server.json"), "utf8")) as { version?: string; packages?: { identifier?: string; version?: string }[] }
	if (server.version !== pkg.version) f.push({ check: "version", file: "server.json", what: `version ${server.version} ≠ package.json ${pkg.version}` })
	for (const p of server.packages ?? []) if (p.identifier === pkg.name && p.version !== pkg.version) f.push({ check: "version", file: "server.json", what: `packages[${p.identifier}] ${p.version} ≠ ${pkg.version}` })
	const published = quiet("npm", ["view", `${pkg.name}@${pkg.version}`, "version"], root)
	if (published === pkg.version) f.push({ check: "version", what: `${pkg.name}@${pkg.version} is already on npm: bump the version` })
	let changelog = ""
	try { changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8") } catch { f.push({ check: "version", file: "CHANGELOG.md", what: "missing" }) }
	const heading = changelog.match(new RegExp(`^##\\s+${escape(pkg.version)}\\b(.*)$`, "m"))
	if (changelog && !heading) f.push({ check: "version", file: "CHANGELOG.md", what: `no "## ${pkg.version}" heading` })
	else if (heading && /unreleased/i.test(heading[1])) f.push({ check: "version", file: "CHANGELOG.md", what: `"## ${pkg.version}" still says unreleased: give it the release date` })
	return f
}

export function fileFindings(files: string[], sizes: Map<string, number>): Finding[] {
	const f: Finding[] = []
	for (const file of files) {
		const priv = PRIVATE_ROOTS.find((r) => (r.endsWith("/") ? file.startsWith(r) : file === r))
		if (priv && !file.startsWith("examples/learn/")) f.push({ check: "files", file, what: `under a private root (${priv})` })
		for (const { re, what } of FORBIDDEN_FILE) if (re.test(file)) f.push({ check: "files", file, what })
	}
	const total = [...sizes.values()].reduce((a, b) => a + b, 0)
	if (total > MAX_PACKAGE_BYTES) f.push({ check: "files", what: `unpacked size ${(total / 1e6).toFixed(1)} MB > ${MAX_PACKAGE_BYTES / 1e6} MB` })
	return f
}

// Symbolic links committed under the folders Studio serves files from (docs/, examples/): refused, as Studio would serve
// their targets (lead-6, 3 Dec 2026; the routes don't follow them either, src/tools/real-file.ts). `lsFiles` is
// `git ls-files -s` output: mode 120000 is a link.
export const SERVED_ROOTS = ["docs/", "examples/"]
export function linkFindings(lsFiles: string): Finding[] {
	return lsFiles
		.split("\n")
		.map((l) => /^120000 [0-9a-f]+ \d+\t(.+)$/.exec(l)?.[1])
		.filter((f): f is string => f !== undefined && SERVED_ROOTS.some((r) => f.startsWith(r)))
		.map((file) => ({ check: "files", file, what: "a symbolic link under a folder Studio serves" }))
}

// The personal values to look for, gathered from this machine. Never printed.
export function personalNeedles(root: string): { what: string; re: RegExp }[] {
	const n: { what: string; re: RegExp }[] = []
	const home = homedir()
	const user = userInfo().username
	if (home && home !== "/") n.push({ what: "this machine's home path", re: new RegExp(escape(home)) })
	if (user && user.length >= 3) n.push({ what: "this machine's user name in a path", re: new RegExp(`(/home/|/Users/|\\\\Users\\\\)${escape(user)}\\b`, "i") })
	n.push({ what: "a home path", re: /(^|[^\w])(\/home\/(?!robot\/|user\/|ubuntu\/)[a-z_][\w-]*\/|\/Users\/[A-Za-z][\w.-]*\/|C:\\\\Users\\\\[A-Za-z][\w.-]*\\\\)/ })
	const host = hostname()
	if (host && host.length >= 4 && !/^(localhost|ubuntu|debian)$/i.test(host)) n.push({ what: "this machine's host name", re: new RegExp(`\\b${escape(host)}\\b`, "i") })
	for (const email of new Set([quiet("git", ["config", "user.email"], root), quiet("git", ["config", "--global", "user.email"], root)].filter(Boolean)))
		if (email.toLowerCase() !== PUBLIC_EMAIL.toLowerCase()) n.push({ what: "a git user e-mail of this machine", re: new RegExp(escape(email), "i") })
	for (const repo of PRIVATE_REPOS) n.push({ what: "a private repository's name", re: new RegExp(`\\b${escape(repo)}\\b`) })
	return n
}

export function personalFindings(dir: string, files: string[], needles: { what: string; re: RegExp }[]): Finding[] {
	const f: Finding[] = []
	const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
	for (const file of files) {
		if (!TEXT.test(file)) continue
		const lines = readFileSync(join(dir, file), "utf8").split("\n")
		lines.forEach((text, i) => {
			for (const { what, re } of needles) if (re.test(text)) f.push({ check: "personal", file, line: i + 1, what })
			for (const m of text.matchAll(EMAIL)) {
				const addr = m[0]
				if (/\.(png|jpg|svg|js|ts|json)$/i.test(addr) || /^[^@]+@\d/.test(addr)) continue // asset@2x.png, pkg@1.2.3
				if (!EMAIL_ALLOW.some((a) => a.test(addr))) f.push({ check: "personal", file, line: i + 1, what: "an e-mail address outside the allow list" })
			}
		})
	}
	return f
}

// Reviewed false positives (scripts/release-allow.json): each entry is the file, the finding's kind and a hash of the
// trimmed line, so it survives the line moving but not the line changing. Add an entry only after reading the line.
export interface Allowed { file: string; what: string; sha: string; why: string }
export const lineSha = (text: string) => createHash("sha256").update(text.trim()).digest("hex").slice(0, 16)
function allowList(root: string): Allowed[] {
	const p = join(root, "scripts", "release-allow.json")
	return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Allowed[]) : []
}

// The packed MCP server starts where a user starts it (BRI-137): from an empty folder, a fresh HOME, stdin closed (it
// ends when its client goes). It must say where it runs and exit 0. The dependencies are the checkout's own (linked in
// after the file checks), as npm would install them.
export function startFindings(dir: string, root: string): Finding[] {
	const empty = mkdtempSync(join(tmpdir(), "release-start-"))
	try {
		symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir")
		const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: empty, XDG_CONFIG_HOME: join(empty, ".config") }
		const r = spawnSync(process.execPath, [join(dir, "bin", "bringup-mcp.js")], { cwd: empty, env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, encoding: "utf8" })
		const said = /runs in /.test(r.stderr ?? "")
		if (r.status === 0 && said) return []
		const lines = (r.stderr ?? "").trim().split("\n")
		const tail = (lines.find((l) => /\b\w*Error\b/.test(l)) ?? lines.slice(-3).join(" | ")).slice(0, 300)
		return [{ check: "start", what: `the packed server started from an empty folder ${r.error ? `failed (${r.error.message})` : `exited ${r.status ?? r.signal}`}${said ? "" : ' without "runs in"'}: ${tail}` }]
	} finally {
		rmSync(empty, { recursive: true, force: true })
	}
}

export function releaseCheck(root: string): { files: number; bytes: number; findings: Finding[]; allowed: number } {
	const work = mkdtempSync(join(tmpdir(), "release-check-"))
	try {
		const tgz = sh("npm", ["pack", "--silent", "--pack-destination", work], root).split("\n").pop()!
		const out = join(work, "x")
		execFileSync("mkdir", ["-p", out])
		execFileSync("tar", ["-xzf", join(work, tgz), "-C", out])
		const dir = join(out, "package")
		const files = walk(dir).sort()
		const sizes = new Map(files.map((file) => [file, statSync(join(dir, file)).size]))
		const findings: Finding[] = [
			...versionFindings(root),
			...linkFindings(quiet("git", ["ls-files", "-s", "--", ...SERVED_ROOTS], root)),
			...fileFindings(files, sizes),
			...findSecrets(dir, files).map((h) => ({ check: "secrets", file: h.path, line: h.line, what: h.kind })),
			...personalFindings(dir, files, personalNeedles(root)),
			...startFindings(dir, root),
		]
		const allow = allowList(root)
		const lineOf = (x: Finding) => (x.file && x.line && TEXT.test(x.file) ? readFileSync(join(dir, x.file), "utf8").split("\n")[x.line - 1] ?? "" : "")
		for (const x of findings) x.sha = x.file && x.line ? lineSha(lineOf(x)) : undefined
		const kept = findings.filter((x) => !allow.some((a) => a.file === x.file && a.what === x.what && a.sha === x.sha))
		return { files: files.length, bytes: [...sizes.values()].reduce((a, b) => a + b, 0), findings: kept, allowed: findings.length - kept.length }
	} finally {
		rmSync(work, { recursive: true, force: true })
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const root = process.cwd()
	const r = releaseCheck(root)
	if (process.argv.includes("--json")) console.log(JSON.stringify(r, null, 2))
	else {
		console.log(`package: ${r.files} files, ${(r.bytes / 1e6).toFixed(1)} MB unpacked; ${r.allowed} reviewed false positive(s) allowed`)
		for (const check of ["version", "files", "secrets", "personal"]) {
			const mine = r.findings.filter((x) => x.check === check)
			console.log(`${mine.length ? "FAIL" : "ok  "} ${check}${mine.length ? ` (${mine.length})` : ""}`)
			for (const x of mine.slice(0, 40)) console.log(`     ${x.file ?? ""}${x.line ? `:${x.line}` : ""}  ${x.what}${x.sha ? `  [sha ${x.sha}]` : ""}`)
			if (mine.length > 40) console.log(`     … ${mine.length - 40} more`)
		}
	}
	process.exit(r.findings.length ? 1 : 0)
}
