// Item 12: no write on the system page fails silently. Every POST fetch in system.html reads its answer's status
// (!r.ok, r.ok, r.status or refusalOf) within the lines after it, so a 401/402/403/409/5xx reaches the person.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const lines = readFileSync(resolve(import.meta.dirname, "../src/dashboard/system.html"), "utf8").split("\n")
test("every POST in the system page handles a refusal", () => {
	const posts = lines.map((text, i) => ({ text, i })).filter((l) => /fetch\(.*method:\s*"(POST|PUT|DELETE|PATCH)"/.test(l.text))
	assert.ok(posts.length >= 3, "the page's POSTs were found")
	const bad = posts.filter((p) => !lines.slice(p.i, p.i + 6).some((l) => /\b(!r\.ok|r\.ok|r\.status|refusalOf\(r\))/.test(l))).map((p) => `system.html:${p.i + 1}`)
	assert.deepEqual(bad, [])
})
