// A switch with the same case label twice runs only the first: the second handler is dead code that looks alive. It
// happened on the design page (Task 5 of the team part library: a new `case "design.settled"` shadowed the real one, so
// no page ever registered a settle). This lint scans every switch in the pages, the engine and Studio for a repeated
// label at its own level (a nested switch is checked on its own).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")

export function duplicateCases(text: string): { line: number; label: string; first: number }[] {
	const out: { line: number; label: string; first: number }[] = []
	for (const m of text.matchAll(/\bswitch\s*\(/g)) {
		let i = text.indexOf("{", m.index)
		if (i < 0) continue
		let depth = 0
		const labels = new Map<string, number>()
		for (; i < text.length; i++) {
			const c = text[i]
			if (c === "{") depth++
			else if (c === "}") { depth--; if (depth === 0) break }
			else if (depth === 1 && text.startsWith("case ", i) && /[\s;{}:]/.test(text[i - 1])) {
				const label = text.slice(i + 5, text.indexOf(":", i)).trim()
				const line = text.slice(0, i).split("\n").length
				const first = labels.get(label)
				if (first !== undefined) out.push({ line, label, first })
				else labels.set(label, line)
			}
		}
	}
	return out
}

test("the lint finds a repeated case label, at its own level only", () => {
	assert.deepEqual(duplicateCases('switch (t) {\n case "a": x(); break\n case "b": case "a": y()\n}').map((d) => d.label), ['"a"'])
	assert.deepEqual(duplicateCases('switch (t) {\n case "a": switch (u) { case "a": break }\n break\n case "b": break\n}'), [])
})

test("no switch in the pages, the engine or Studio repeats a case label", () => {
	const files = ["src", "cloud"].flatMap((d) => readdirSync(join(ROOT, d), { recursive: true }).map(String).filter((f) => /\.(js|ts|html)$/.test(f)).map((f) => join(ROOT, d, f)))
	const found = files.flatMap((f) => duplicateCases(readFileSync(f, "utf8")).map((d) => `${relative(ROOT, f)}:${d.line} case ${d.label} again (first at line ${d.first})`))
	assert.deepEqual(found, [])
})
