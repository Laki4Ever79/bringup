import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { ARTIFACTS_OF } from "../src/agents/loops.ts"

// The guard that ties loops.ts ARTIFACTS_OF to the checks (review R3-M1): a finding is unknown while its own artifacts
// are behind, so a check that reads an artifact must list it there. This scans checkConsistency (src/contract/
// consistency.ts) statement by statement: every artifact a statement reads (a.board, a?.enclosure, or a variable taken
// from one) must be in the entry of every kind the statement produces, directly (kind: "...") or through a check it
// calls with that artifact as an argument (its kinds read from the check's own source). A check added later that reads
// an artifact fails here until it is mapped.

const ROOT = resolve(import.meta.dirname, "..")
const SRC = readFileSync(join(ROOT, "src/contract/consistency.ts"), "utf8")

// Every function body in the engine's sources, by name, for a called check's kinds.
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []))
const bodies = new Map<string, string>()
for (const f of sources(join(ROOT, "src"))) {
	const text = readFileSync(f, "utf8")
	for (const m of text.matchAll(/^(?:export )?function (\w+)\([\s\S]*?^}/gm)) bodies.set(m[1], m[0])
}
const kindsIn = (text: string) => [...text.matchAll(/kind: "([a-z0-9-]+)"/g)].map((m) => m[1])
const kindsOf = (fn: string) => kindsIn(bodies.get(fn) ?? "")

const ART = /\ba\??\.(\w+)/g

function statements(): string[] {
	const body = bodies.get("checkConsistency")
	assert.ok(body, "checkConsistency found")
	const out: string[] = []
	for (const line of body.split("\n").slice(1, -1)) {
		if (/^\t\/\//.test(line) || !line.trim()) continue
		// A new top-level statement starts at one tab; closing braces and deeper lines belong to the one before.
		if (/^\t[^\t}\)\]]/.test(line) || !out.length) out.push(line)
		else out[out.length - 1] += "\n" + line
	}
	return out
}

test("every kind a check makes from a built artifact lists that artifact in ARTIFACTS_OF", () => {
	const vars = new Map<string, string[]>()
	const missing: string[] = []
	for (const st of statements()) {
		const decl = /^\tconst (\w+) = (.*)/.exec(st)
		const reads = (text: string) => [...new Set([...[...text.matchAll(ART)].map((m) => m[1]), ...[...vars].filter(([name]) => new RegExp(`\\b${name}\\b`).test(text)).flatMap(([, arts]) => arts)])]
		if (decl && reads(decl[2]).length) {
			vars.set(decl[1], reads(decl[2]))
			continue
		}
		const arts = reads(st)
		const need = (kind: string, from: string[], where: string) => {
			const have = ARTIFACTS_OF[kind] ?? []
			for (const art of from) if (!have.includes(art)) missing.push(`${kind} reads ${art} (${where})`)
		}
		// Kinds written in the statement itself read every artifact the statement reads.
		for (const kind of kindsIn(st)) need(kind, arts, st.split("\n")[0].trim().slice(0, 60))
		// A called check reads the artifacts passed to it.
		for (const call of st.matchAll(/\b(\w+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
			const passed = reads(call[2])
			if (passed.length) for (const kind of kindsOf(call[1])) need(kind, passed, `${call[1]}()`)
		}
	}
	assert.deepEqual([...new Set(missing)], [])
})

test("the guard sees the checks: it finds artifact reads and the kinds behind them", () => {
	const all = statements().join("\n")
	for (const art of ["board", "enclosure", "firmware", "chassis"]) assert.ok(new RegExp(`\\ba\\??\\.${art}\\b`).test(all), art)
	assert.ok(kindsOf("boardMountChecks").includes("board-mount-mismatch"))
	assert.ok(kindsOf("fixtureChecks").includes("fixture-mismatch"))
})
