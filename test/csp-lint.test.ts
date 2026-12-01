// Item 6's lints: what Studio's script CSP (cloud/server.ts studioCsp) would block or silently bless, caught in the
// source. An inline handler attribute (onclick=, onerror=, onfocus=…) in a page template or a markup string never runs
// under the nonce policy; a script element made at runtime would run under 'strict-dynamic' whatever its source.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p] })
const dashboard = walk(join(ROOT, "src/dashboard")).filter((f) => /\.(js|ts|html)$/.test(f))
const cloud = readdirSync(join(ROOT, "cloud")).filter((n) => n.endsWith(".ts")).map((n) => join(ROOT, "cloud", n))
const lines = (f: string) => readFileSync(f, "utf8").split("\n").map((text, i) => ({ where: `${relative(ROOT, f)}:${i + 1}`, text }))

// Inside a tag: <tag … onx=. A property set in code (el.onclick = …) has no tag before it.
const HANDLER = /<[a-zA-Z][^<>]*\son[a-z]+\s*=/
// document.createElement("script") (or NS), or a .src set on a variable named for a script.
const SCRIPT_GADGET = /createElement(?:NS)?\([^)]*["'`]script["'`]|\b\w*[sS]cript\w*\.src\s*=(?!=)/

test("the lints' own rules catch what they are for", () => {
	for (const bad of ['a.outerHTML = html`<input readonly onfocus="this.select()">`', "<img src=x onerror='x()'>", '<div class="a" onclick=go()>']) assert.match(bad, HANDLER, bad)
	for (const ok of ["el.onclick = () => go()", "if (a < b) onload = 1", "<button data-on=\"x\">"]) assert.doesNotMatch(ok, HANDLER, ok)
	for (const bad of ['const s = document.createElement("script")', "document.createElementNS(NS, 'script')", "script.src = url", "newScript.src = u"]) assert.match(bad, SCRIPT_GADGET, bad)
	for (const ok of ['document.createElement("style")', "img.src = url", "script.src === x"]) assert.doesNotMatch(ok, SCRIPT_GADGET, ok)
})

test("no inline event handler attribute (on…=) in a page or a markup string: the CSP blocks it", () => {
	const bad = [...dashboard, ...cloud].flatMap(lines).filter((l) => HANDLER.test(l.text)).map((l) => `${l.where}: ${l.text.trim().slice(0, 140)}`)
	assert.deepEqual(bad, [])
})

test("no script element made at runtime in the pages: 'strict-dynamic' would run it", () => {
	const bad = dashboard.flatMap(lines).filter((l) => SCRIPT_GADGET.test(l.text)).map((l) => `${l.where}: ${l.text.trim().slice(0, 140)}`)
	assert.deepEqual(bad, [])
})
