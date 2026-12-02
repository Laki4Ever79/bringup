// The run's history (src/runner/history-repo.ts): a curated tree of sources and specs, one structured commit per
// settled revision, and no failure when the machine has no git.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { git, hasGit } from "../src/runner/git.ts"
import { commitHistory, historyMessage, historyTree } from "../src/runner/history-repo.ts"
import { tempDir } from "./helpers.ts"

const put = (root: string, path: string, body: string | Buffer = "x\n") => {
	mkdirSync(dirname(join(root, path)), { recursive: true })
	writeFileSync(join(root, path), body)
}
const ev = (type: string, payload: unknown, at = "2026-10-31T12:00:00.000Z") => ({ at, type, payload })

function fixture(): string {
	const out = tempDir()
	put(out, "contract.json", "{}\n")
	put(out, "brief.md", "a sensor\n")
	put(out, "report.md", "# report\n")
	put(out, "fab/bom.csv", "ref,mpn\n")
	put(out, "trace.jsonl", "{}\n")
	put(out, "board/rev-2/board.kicad_pcb", "(kicad_pcb old)\n")
	put(out, "board/rev-4/board.kicad_pcb", "(kicad_pcb new)\n")
	put(out, "board/rev-4/board.circuit.tsx", "export default 1\n")
	put(out, "board/rev-4/board.png", "png")
	put(out, "board/rev-4/huge.kicad_sch", Buffer.alloc(3 * 1024 * 1024, 32))
	put(out, "board/rev-5/board.kicad_pcb", "(kicad_pcb future)\n")
	put(out, "enclosure/rev-3/case.py", "print(1)\n")
	put(out, "enclosure/rev-3/case.step", "step")
	put(out, "firmware/rev-4/platformio.ini", "[env]\n")
	put(out, "firmware/rev-4/src/main.cpp", "int main() {}\n")
	put(out, "firmware/rev-4/.pio/build/firmware.elf", "elf")
	put(out, "drive/rev-4/course.json", "{}\n")
	put(out, "board/board.png", "png")
	return out
}

test("the tree holds the contract, the brief, the report and the newest source of each domain, never builds, renders or STEP", () => {
	const out = fixture()
	const t = historyTree(out, 4)
	assert.deepEqual(t.files.sort(), [
		"board/rev-4/board.circuit.tsx",
		"board/rev-4/board.kicad_pcb",
		"brief.md",
		"contract.json",
		"drive/rev-4/course.json",
		"enclosure/rev-3/case.py",
		"fab/bom.csv",
		"firmware/rev-4/platformio.ini",
		"firmware/rev-4/src/main.cpp",
		"report.md",
	])
	const why = Object.fromEntries(t.skipped.map((s) => [s.path, s.why]))
	assert.equal(why["board/rev-4/board.png"], "generated")
	assert.equal(why["enclosure/rev-3/case.step"], "generated")
	assert.equal(why["board/rev-4/huge.kicad_sch"], "too big")
	assert.ok(!t.files.includes("board/rev-2/board.kicad_pcb"))
	assert.ok(!t.files.some((f) => f.includes(".pio")))
})

test("a .env and a file holding an API key are skipped as secrets", () => {
	const out = fixture()
	put(out, "firmware/rev-4/.env", "WIFI=1\n")
	put(out, "firmware/rev-4/src/keys.h", `#define KEY "sk-${"a".repeat(40)}"\n`)
	const t = historyTree(out, 4)
	const why = Object.fromEntries(t.skipped.map((s) => [s.path, s.why]))
	assert.equal(why["firmware/rev-4/.env"], "secret")
	assert.equal(why["firmware/rev-4/src/keys.h"], "secret")
	assert.ok(!t.files.includes("firmware/rev-4/src/keys.h"))
	assert.ok(t.files.includes("firmware/rev-4/src/main.cpp"))
})

const changeEvents = () => [
	ev("run.started", {}),
	ev("consistency.checked", { revision: 3, violations: [] }),
	ev("change.requested", { id: "req-1", text: "make the board 40 mm wide" }, "2026-10-31T12:00:01.000Z"),
	ev("contract.changed", { field: "outline", version: 2, revision: 4, by: "architect" }, "2026-10-31T12:00:02.000Z"),
	ev("contract.changed", { field: "connectors", version: 2, revision: 5, by: "enclosure" }, "2026-10-31T12:00:03.000Z"),
	ev("consistency.checked", { revision: 5, violations: [{ rule: "a" }, { rule: "b" }] }, "2026-10-31T12:00:04.000Z"),
	ev("artifact.ready", { kind: "board", revision: 5, drc: { errors: 0, warnings: 2 } }, "2026-10-31T12:00:05.000Z"),
	ev("artifact.ready", { kind: "drive", revision: 5, drive: { result: "pass" } }, "2026-10-31T12:00:06.000Z"),
]

test("the message carries the request, the fields and the check trailers", () => {
	const m = historyMessage(changeEvents(), 5)
	const lines = m.split("\n")
	assert.equal(lines[0], "Oposum rev 5: make the board 40 mm wide")
	assert.equal(lines[1], "")
	assert.match(m, /^Fields: outline, connectors$/m)
	assert.ok(
		m.endsWith(
			"\n\nBringup-Revision: 5\nBringup-Request: req-1\nBringup-Source: typed\nBringup-Fields: outline, connectors\nBringup-Checks: violations=2; warnings=0; drc=0; sim=pass",
		),
		m,
	)
	// One set of trailers only: rippleMessage's own are replaced, not repeated.
	assert.equal(m.match(/^Bringup-Revision:/gm)?.length, 1)
	const brief = historyMessage([ev("run.started", {}), ev("contract.changed", { field: "parts", version: 1, revision: 1, by: "parts" })], 1)
	assert.equal(brief.split("\n")[0], "Oposum rev 1: the design from the brief")
	assert.match(brief, /\nBringup-Revision: 1\nBringup-Source: brief\nBringup-Fields: parts\nBringup-Checks: violations=none; warnings=none; drc=none; sim=none$/)
})

test('two revisions give two commits; an unchanged tree gives "nothing changed"', { skip: !hasGit() && "no git" }, () => {
	const out = fixture()
	const first = commitHistory(out, 4, [ev("run.started", {})])
	assert.ok("sha" in first, JSON.stringify(first))
	assert.deepEqual(commitHistory(out, 4, [ev("run.started", {})]), { skipped: "nothing changed" })
	const second = commitHistory(out, 5, changeEvents())
	assert.ok("sha" in second, JSON.stringify(second))
	const repo = join(out, "history")
	assert.deepEqual(git(repo, ["log", "--format=%s"]).trim().split("\n"), ["Oposum rev 5: make the board 40 mm wide", "Oposum rev 4: the design from the brief"])
	assert.equal(git(repo, ["log", "-1", "--format=%an <%ae>"]).trim(), "Oposum <bringup@localhost>")
	// The rev-N folder is dropped: the board keeps one path, and rev 5's board replaced rev 4's.
	assert.equal(git(repo, ["show", "HEAD:board/board.kicad_pcb"]), "(kicad_pcb future)\n")
	assert.ok(!git(repo, ["ls-files"]).includes("board.png"))
})

test("a file the design no longer has leaves the next commit", { skip: !hasGit() && "no git" }, () => {
	const out = fixture()
	assert.ok("sha" in commitHistory(out, 4, []))
	put(out, "enclosure/rev-5/case.step", "step only")
	assert.ok("sha" in commitHistory(out, 5, []))
	assert.ok(!git(join(out, "history"), ["ls-files"]).includes("enclosure/case.py"))
})

test("without git the commit is skipped, not thrown", () => {
	const out = fixture()
	assert.deepEqual(commitHistory(out, 4, [], { hasGit: () => false }), { skipped: "no git" })
})

// Fix round 1: nothing outside the run folder enters the history through a symlink.
const outside = () => {
	const dir = tempDir()
	put(dir, "notes.md", "private notes outside\n")
	put(dir, "board.kicad_pcb", "(kicad_pcb outside)\n")
	put(dir, "a.py", "print('outside')\n")
	return dir
}

test("a symlinked brief.md that points outside is skipped, and its content is in no commit", { skip: !hasGit() && "no git" }, () => {
	const out = fixture()
	const far = outside()
	rmSync(join(out, "brief.md"))
	symlinkSync(join(far, "notes.md"), join(out, "brief.md"))
	const t = historyTree(out, 4)
	assert.ok(!t.files.includes("brief.md"))
	assert.deepEqual(t.skipped.find((s) => s.path === "brief.md"), { path: "brief.md", why: "link" })
	const r = commitHistory(out, 4, [])
	assert.ok("sha" in r, JSON.stringify(r))
	assert.ok(!git(join(out, "history"), ["log", "-p", "--all"]).includes("private notes outside"))
})

test("a symlinked rev-N folder is skipped; the newest real one is used", () => {
	const out = fixture()
	const far = outside()
	symlinkSync(far, join(out, "board", "rev-6"))
	const t = historyTree(out, 6)
	assert.ok(t.files.includes("board/rev-5/board.kicad_pcb"))
	assert.ok(!t.files.some((f) => f.startsWith("board/rev-6")))
	assert.deepEqual(t.skipped.find((s) => s.path === "board/rev-6"), { path: "board/rev-6", why: "link" })
})

test("a relative (..) or absolute link inside a rev folder is skipped as a link", () => {
	const out = fixture()
	const far = outside()
	symlinkSync("../../../../" + far.split("/").slice(-1)[0] + "/a.py", join(out, "enclosure", "rev-3", "rel.py"))
	symlinkSync(join(far, "a.py"), join(out, "enclosure", "rev-3", "abs.py"))
	symlinkSync(far, join(out, "firmware", "rev-4", "src", "lib"))
	const t = historyTree(out, 4)
	const why = Object.fromEntries(t.skipped.map((s) => [s.path, s.why]))
	assert.equal(why["enclosure/rev-3/rel.py"], "link")
	assert.equal(why["enclosure/rev-3/abs.py"], "link")
	assert.equal(why["firmware/rev-4/src/lib"], "link")
	assert.ok(!t.files.some((f) => /rel\.py|abs\.py|src\/lib/.test(f)))
})

test("the commit author is Oposum <bringup@localhost>", { skip: !hasGit() && "no git" }, () => {
	const out = fixture()
	assert.ok("sha" in commitHistory(out, 4, []))
	assert.equal(git(join(out, "history"), ["log", "-1", "--format=%an <%ae>"]).trim(), "Oposum <bringup@localhost>")
})

test("a git or disk failure returns a skip with the reason, never throws", { skip: !hasGit() && "no git" }, () => {
	const out = fixture()
	put(out, "history", "a file where the history folder should be\n")
	const r = commitHistory(out, 4, [])
	assert.ok("skipped" in r && r.skipped.startsWith("failed: "), JSON.stringify(r))
})

// A commit killed mid-way (SIGKILL, a crash) leaves history/.git/index.lock, and every later commit would fail on it.
test("a 2-minute-old index.lock is cleared and the commit succeeds", (t) => {
	if (!hasGit()) return t.skip("no git on this machine")
	const out = fixture()
	assert.ok("sha" in commitHistory(out, 4, []))
	const lock = join(out, "history", ".git", "index.lock")
	writeFileSync(lock, "")
	const old = (Date.now() - 120_000) / 1000
	utimesSync(lock, old, old)
	put(out, "contract.json", '{"revision":4}\n')
	const r = commitHistory(out, 4, [])
	assert.ok("sha" in r, JSON.stringify(r))
	assert.ok(!existsSync(lock))
})

test("a fresh index.lock is left alone, and the skip says why in git's own words", (t) => {
	if (!hasGit()) return t.skip("no git on this machine")
	const out = fixture()
	assert.ok("sha" in commitHistory(out, 4, []))
	const lock = join(out, "history", ".git", "index.lock")
	writeFileSync(lock, "")
	put(out, "contract.json", '{"revision":4}\n')
	const r = commitHistory(out, 4, [])
	assert.ok("skipped" in r)
	assert.match(r.skipped, /^failed: .*index\.lock.*/)
	assert.doesNotMatch(r.skipped, /^failed: Command failed/)
	assert.ok(r.skipped.length <= "failed: ".length + 200)
	assert.ok(existsSync(lock))
})
