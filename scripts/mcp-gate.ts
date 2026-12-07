// The MCP must never be broken on main (the user, 7 Dec 2026: "mcp must never be broken on main. That is everything for
// us"). Before anything a user installs from goes out (publish-public's push to the public main, an npm publish), the
// exact tree is packed and installed into an empty folder as a user would, and the newcomer's MCP path runs on it:
// scripts/ci-smoke.mjs --packed, CI's packed job (add into Claude Desktop, Cursor, VS Code and Windsurf with each entry
// answering tools/list, the board, case and firmware tools set up into a temp home as a new user's, login against a fake Studio, a mock design with firmware, run_summary, get_pictures,
// export_package, the run streamed to Studio, Studio continuing a design here, logout). Any failed step refuses. There is
// no skip flag: the OS smoke test in CI found the last break five days late (BRI-165); this finds it before the push.
// --newcomer-only would use this machine's tools, which a developer keeps in the repo, not where a user's go: the
// first gate run built nothing. A heavy job (tool installs, a firmware and a board build, ~30 min): take the heavy slot.
//
//   npx tsx scripts/mcp-gate.ts [commit-ish, default HEAD]   # before npm publish, from the release worktree
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function mcpGate(rev = "HEAD"): void {
	const commit = execFileSync("git", ["rev-parse", "--verify", `${rev}^{commit}`], { encoding: "utf8" }).trim()
	const dir = mkdtempSync(join(tmpdir(), "bringup-mcp-gate-"))
	try {
		const tar = join(dir, "tree.tar")
		const tree = join(dir, "tree")
		execFileSync("git", ["archive", "-o", tar, commit])
		execFileSync("mkdir", [tree])
		execFileSync("tar", ["-xf", tar, "-C", tree])
		console.log(`MCP gate: ${commit.slice(0, 8)} packed and installed as a user would, the newcomer's MCP path on it`)
		// Mock only: no key reaches the run (money is holy).
		const r = spawnSync(process.execPath, ["scripts/ci-smoke.mjs", "--packed"], { cwd: tree, stdio: "inherit", env: { ...process.env, MOZAIK_CREDENTIALS_FILE: "/dev/null", MOZAIK_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GITHUB_STEP_SUMMARY: "" } })
		if (r.status !== 0) throw new Error(`refusing: the MCP gate failed on ${commit.slice(0, 8)} (the table above names the step). The MCP must never be broken on main: fix it, then publish.`)
		console.log(`MCP gate passed on ${commit.slice(0, 8)}`)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

if (import.meta.url === `file://${process.argv[1]}`) mcpGate(process.argv[2] ?? "HEAD")
