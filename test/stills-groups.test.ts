// py/stills.py --groups reads a groups.json from a run folder that can come from someone else (the S38 class): a step's
// name becomes a PNG's file name and each listed file is read. A step name is a plain name; a listed file is a bare
// file name whose real path (symlinks followed) stays inside the folder. Anything else is refused with a clear message
// and nothing is written. Runs the script on temp copies with bad entries (no picture is drawn).
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "./helpers.ts"

const ROOT = join(import.meta.dirname, "..")
const PY = join(ROOT, ".venv", "bin", "python")

function folder(steps: unknown, setup: (dir: string) => void = () => {}) {
	const box = tempDir()
	const src = join(box, "posed")
	const out = join(box, "out")
	mkdirSync(src)
	writeFileSync(join(box, "secret.stl"), "solid x\nendsolid x\n")
	setup(src)
	writeFileSync(join(src, "groups.json"), JSON.stringify({ steps, floorZ: 0 }))
	return { box, src, out }
}

// One Python process for every case (build123d loads once): stills.file_groups on each, then one run of the script for
// its exit code and message.
const CHECK = String.raw`
import json, sys
sys.path.insert(0, sys.argv[1])
import stills
for src in sys.argv[2:]:
    try:
        stills.file_groups(__import__("pathlib").Path(src))
        print("ACCEPTED")
    except stills.GroupsError as e:
        print("REFUSED " + str(e))
`

test("stills.py --groups refuses a step name or a listed file that leaves its folder", { skip: existsSync(PY) ? false : "no .venv python" }, () => {
	const cases: [string, unknown, RegExp, ((dir: string) => void)?][] = [
		["a step name with a path", [{ name: "../../escape", files: [] }], /a step name is letters, digits, _ and -/],
		["a step name with a slash", [{ name: "a/b", files: [] }], /a step name is/],
		["a parent file", [{ name: "base", files: [["../secret.stl", "printed"]] }], /a file is a plain file name in its folder/],
		["an absolute file", [{ name: "base", files: [["/etc/passwd", "printed"]] }], /a file is a plain file name/],
		["a symlink out of the folder", [{ name: "base", files: [["link.stl", "printed"]] }], /leads outside its folder/, (dir) => symlinkSync(join(dir, "..", "secret.stl"), join(dir, "link.stl"))],
	]
	const dirs = cases.map(([, steps, , setup]) => folder(steps, setup))
	const r = spawnSync(PY, ["-c", CHECK, join(ROOT, "py"), ...dirs.map((d) => d.src)], { encoding: "utf8", timeout: 120_000 })
	const lines = r.stdout.trim().split("\n")
	assert.equal(lines.length, cases.length, r.stderr)
	cases.forEach(([what, , re], i) => assert.match(lines[i], new RegExp(`^REFUSED .*${re.source}`), what))
	// The script itself: exit 2, the message, nothing written anywhere.
	const one = dirs[2]
	const cli = spawnSync(PY, [join(ROOT, "py", "stills.py"), "--groups", one.src, one.out], { encoding: "utf8", timeout: 120_000 })
	assert.equal(cli.status, 2, cli.stderr)
	assert.match(cli.stderr, /stills\.py: groups\.json lists .*a file is a plain file name/)
	assert.ok(!existsSync(one.out))
	assert.deepEqual(readdirSync(one.box).sort(), ["posed", "secret.stl"])
})
