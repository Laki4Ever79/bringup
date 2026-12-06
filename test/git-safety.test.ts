// S29 (lead-6's security pass): a repo Bringup reads may carry its own config, and git runs core.fsmonitor and hooks
// from it as programs. Every engine git call (src/runner/git.ts gitArgs) switches both off; a fetch or a clone also
// refuses file:// transports. The history, linked and library calls run here against a repo armed with both, and the
// markers they would write never appear; plain git, for contrast, does write them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { commitPaths, ensureRepo, gitArgs, hasGit, lastBringupCommit, showAt } from "../src/runner/git.ts"
import { commitHistory } from "../src/runner/history-repo.ts"
import { readLibrary } from "../src/parts-library/library.ts"
import { LIBRARY_DIR } from "../src/brand/names.js"
import { installDomain } from "../src/setup/domains.ts"
import { VENV } from "../src/tools/env.ts"
import { tempDir } from "./helpers.ts"

const plain = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore" })

// A repo whose own config runs a program on status (fsmonitor) and on commit (hooks), each writing its marker.
function armed(dir: string): { fsmonitor: string; hook: string } {
	const marks = tempDir()
	const fsmonitor = join(marks, "fsmonitor-ran")
	const hook = join(marks, "hook-ran")
	const script = join(marks, "fsmonitor.sh")
	writeFileSync(script, `#!/bin/sh\ntouch '${fsmonitor}'\n`)
	chmodSync(script, 0o755)
	const hooks = join(marks, "hooks")
	mkdirSync(hooks)
	for (const h of ["pre-commit", "post-commit", "commit-msg", "reference-transaction"]) {
		writeFileSync(join(hooks, h), `#!/bin/sh\ntouch '${hook}'\n`)
		chmodSync(join(hooks, h), 0o755)
	}
	plain(dir, "config", "core.fsmonitor", script)
	plain(dir, "config", "core.hooksPath", hooks)
	return { fsmonitor, hook }
}

test("history, linked and library git calls never run a repo's fsmonitor or hooks", { skip: !hasGit() && "no git" }, () => {
	// The run's history repo, planted with the config before Bringup's first commit.
	const out = tempDir()
	writeFileSync(join(out, "contract.json"), '{"revision":1}\n')
	mkdirSync(join(out, "history"))
	plain(join(out, "history"), "init", "-q")
	const h = armed(join(out, "history"))
	assert.ok("sha" in commitHistory(out, 1, [{ seq: 0, at: "2026-12-01T10:00:00.000Z", type: "run.started", producerId: "p", payload: {} }] as never))

	// A linked folder: commit, read the last commit, show a file.
	const linked = tempDir()
	plain(linked, "init", "-q")
	const l = armed(linked)
	ensureRepo(linked)
	writeFileSync(join(linked, "pins.h"), "#define X 1\n")
	commitPaths(linked, ["pins.h"], "Bringup rev 1\n\nBringup-Revision: 1")
	const base = lastBringupCommit(linked)
	assert.equal(base?.revision, 1)
	assert.equal(showAt(linked, base!.hash, "pins.h")?.toString(), "#define X 1\n")

	// A team's part library: readLibrary asks git for the commit and whether the folder is dirty (status).
	const team = tempDir()
	plain(team, "init", "-q")
	mkdirSync(join(team, LIBRARY_DIR))
	writeFileSync(join(team, LIBRARY_DIR, "banned.jsonl"), '{"mpn":"X","why":"y"}\n')
	plain(team, "add", "-A")
	plain(team, "commit", "-qm", "x")
	const t = armed(team)
	writeFileSync(join(team, LIBRARY_DIR, "banned.jsonl"), '{"mpn":"Z","why":"y"}\n')
	assert.equal(readLibrary(join(team, LIBRARY_DIR)).dirty, true)

	for (const m of [h, l, t]) {
		assert.equal(existsSync(m.fsmonitor), false, "fsmonitor ran")
		assert.equal(existsSync(m.hook), false, "a hook ran")
	}
	// The contrast: plain git does run them, so the test can see it if the guard ever goes.
	plain(team, "status", "--porcelain")
	assert.equal(existsSync(t.fsmonitor), true, "plain git status runs fsmonitor")
	plain(team, "commit", "-qam", "y")
	assert.equal(existsSync(t.hook), true, "plain git commit runs hooks")
})

const SAFE_FETCH = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=never"]

test("a fetch or clone refuses file:// transports; every call switches fsmonitor and hooks off", () => {
	assert.deepEqual(gitArgs(["status"]), ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "status"])
	assert.deepEqual(gitArgs(["clone", "u", "d"], { fetch: true }).slice(0, 6), SAFE_FETCH)
})

// By what setup runs, not by how its source is written (a regex over domains.ts broke when Marlin's tagged clone moved
// the arguments into a variable, BRI-139): each clone and submodule fetch of a pinned source goes out with the flags.
test("setup's pinned clones and submodule fetches (Marlin's tagged clone, grblHAL's submodules) run with the fetch flags", async () => {
	for (const domain of ["marlin", "grblhal"] as const) {
		const home = tempDir()
		mkdirSync(dirname(join(home, VENV.pio)), { recursive: true })
		writeFileSync(join(home, VENV.pio), "")
		const net: string[][] = []
		const exec = async (cmd: string, args: string[]) => {
			if (cmd !== "git") return 0
			if (args.includes("clone") || args.includes("submodule")) net.push(args)
			if (args.includes("clone")) mkdirSync(args.at(-1)!, { recursive: true })
			return 0
		}
		// What comes after the clone (grblHAL's simulator download) is refused here: only the git calls are under test.
		await installDomain(domain, { home, exec, log: () => {}, fetch: (async () => { throw new Error("offline") }) as never }).catch(() => {})
		assert.ok(net.some((a) => a.includes("clone")), `${domain} clones`)
		if (domain === "grblhal") assert.ok(net.some((a) => a.includes("submodule")), "grblHAL fetches its submodules")
		for (const a of net) assert.deepEqual(a.slice(0, 6), SAFE_FETCH, `${domain}: git ${a.slice(6).join(" ")}`)
	}
})

// The class: no git spawned anywhere in src/ but through gitArgs.
test("every git spawn in src/ goes through gitArgs", () => {
	const root = resolve(import.meta.dirname, "../src")
	const files: string[] = []
	const walk = (d: string) => {
		for (const n of readdirSync(d)) {
			const p = join(d, n)
			if (statSync(p).isDirectory()) walk(p)
			else if (/\.(ts|js|mjs)$/.test(n) && !n.endsWith(".d.ts")) files.push(p)
		}
	}
	walk(root)
	const bad: string[] = []
	for (const f of files) {
		readFileSync(f, "utf8").split("\n").forEach((line, i) => {
			if (/\b(execFileSync|execFile|spawnSync|spawn|exec)\(\s*["']git["'],(?!\s*gitArgs\()/.test(line)) bad.push(`${f.slice(root.length + 1)}:${i + 1}`)
		})
	}
	assert.deepEqual(bad, [])
})
