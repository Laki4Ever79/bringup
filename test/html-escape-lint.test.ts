// S0 of the 30 Nov 2026 security audit: a design's own data (part names, versions, quantities, links, file names, the
// plan's title) reached innerHTML unescaped, so a hostile public design ran script in every reader's browser. The fix is
// a class: the pages build markup with html`…` (src/dashboard/safe-html.js), which escapes every value that isn't
// SafeHtml, so trust follows the value and never a variable's name. This test fails on markup built any other way, on a
// link attribute without a URL helper, on raw() of anything but a constant, and on the slips that would show markup as
// text (esc() or .join() or + around html``). The rule is in test/html-sinks.ts.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { findUnescaped } from "./html-sinks.ts"

const ROOT = join(import.meta.dirname, "..", "src", "dashboard")

// What stays outside the rule, each with its reason. An entry matches one interpolation (string literals shown as S,
// nested templates as T) or the text of one raw()/esc() call, in one file.
export const ALLOW: { file: string; expr: RegExp; why: string }[] = [
	{ file: "brand.js", expr: /^raw\(String\(markSvg\(\{ ink: PAPER, hole: INK \}\)\)\.replace\(/, why: "the favicon's inner mark, computed once at load from the page's own SVG (no data in it)" },
	{ file: "safe-html.js", expr: /^esc\(v\)\)/, why: "the helper itself: html`` escapes with it" },
]

const allowedIn = (file: string) => (e: string) => ALLOW.some((a) => a.file === file && a.expr.test(e))

const pageFiles = () => readdirSync(ROOT, { recursive: true }).map(String).filter((f) => /\.(js|html)$/.test(f)).sort()
// Every page module, so imports and exported builders resolve across files.
const texts = () => new Map(pageFiles().map((f) => [f, readFileSync(join(ROOT, f), "utf8")]))

test("the pages build every piece of markup with html``, links with URL helpers, raw() only of constants", () => {
	const all = texts()
	const found = pageFiles().flatMap((f) => findUnescaped(f, all.get(f)!, allowedIn(f), all))
	assert.deepEqual(found.map((x) => `src/dashboard/${x.file}:${x.line}  [${x.why}]  ${x.expr}`), [])
})

test("every allowlist entry is still used", () => {
	const unused = ALLOW.filter((a) => {
		let hit = false
		const all = texts()
		findUnescaped(a.file, all.get(a.file)!, (e) => { if (a.expr.test(e)) hit = true; return false }, all)
		return !hit
	})
	assert.deepEqual(unused.map((a) => `${a.file} ${a.expr}`), [])
})

test("the lint catches the audit's sinks and passes their fixes", () => {
	const why = (js: string) => findUnescaped("x.js", js).map((x) => x.why)
	// The audit's sinks, as they were: plain templates into innerHTML.
	assert.deepEqual(why("el.innerHTML = `<span class=\"v\">v${S.contract.versions[f]}</span>`"), ["markup not built with html``"])
	assert.deepEqual(why("el.insertAdjacentHTML(\"beforeend\", `${row.revision}`)"), ["markup not built with html``"])
	// Trust by name is gone: a raw value in a variable named like old trusted markup (body, items) is flagged when it
	// reaches a sink outside html``; inside html`` it is escaped at run time (test/safe-html.test.ts).
	assert.deepEqual(why("const body = data.name\nel.innerHTML = `<table>${body}</table>`"), ["markup not built with html``"])
	assert.deepEqual(why("const items = `${data.name}`\nel.innerHTML = items"), ["a sink is given items, a plain template with values: use html``"])
	assert.deepEqual(why("el.innerHTML = html`<b>x</b>` + data.name"), ["markup joined with +: it turns to text; build it with html``", "a sink given a + concatenation: build it with html``"])
	// esc() doesn't stop javascript:, so a link's value needs safeHref/pageHref/fileUrl.
	assert.deepEqual(findUnescaped("x.js", "el.innerHTML = html`<a href=\"${it.href}\">x</a><img src=\"${u}\"><form action='${x}'><button formaction=\"${y}\"><use xlink:href=\"${z}\"/>`").map((x) => x.expr), ["it.href", "u", "x", "y", "z"])
	assert.deepEqual(why("el.innerHTML = html`<a href=\"${pageHref(a)}\"><img src=\"${fileUrl(b, c)}\"><a href=\"/?run=${encodeURIComponent(r)}&x=${q}\">${it.qty}×`"), [])
	// raw() only of a string literal or a module-level const of literals; a [key] lookup only on a __proto__: null table.
	assert.deepEqual(why("const ICON = { __proto__: null, pause: '<svg/>' }\nconst CSS = `.a > b { c: 1 }`\nel.innerHTML = html`${raw(ICON.pause)}${raw(\"<i>studio</i>\")}${raw(ICON[k])}<style>${raw(CSS)}</style>`"), [])
	assert.deepEqual(why("const ICON = { pause: '<svg/>' }\nel.innerHTML = html`${raw(ICON[k])}`"), ["raw() of something that isn't a constant"], "a [key] lookup on an ordinary object can reach the prototype")
	assert.deepEqual(why("el.innerHTML = html`${raw(data.name)}`"), ["raw() of something that isn't a constant"])
	// The review's stored XSS: ACCESS is the page's access object, its held field names a synced file. ALL_CAPS isn't a constant.
	assert.deepEqual(why("const ACCESS = accessOf(window)\nb.innerHTML = html`(<b>${raw(ACCESS.held)}</b>)`"), ["raw() of something that isn't a constant"])
	// A link helper's alias is a link helper (file = fileUrl(base, …); src = file() plus an encoded query).
	assert.deepEqual(why("const file = (p) => fileUrl(base, p)\nconst src = (f) => `${file(f)}?v=${encodeURIComponent(at)}`\nel.innerHTML = html`<img src=\"${src(f)}\"><a href=\"${file(p)}\">x</a>`"), [])
	// Markup that turns to text: a plain template holding it, + with it, string methods on it, .join over it.
	assert.deepEqual(why("const row = (x) => html`<li>${x}</li>`\nconst t = `${row(1)} and more`"), ["a plain template holds markup: it turns to text; use html``"])
	assert.deepEqual(why("const row = html`<a>x</a>`\nconst all = row + (more ? html`<i>y</i>` : \"\")"), ["markup joined with +: it turns to text; build it with html``"])
	assert.deepEqual(why("const f = () => html`<b>x</b>`\nel.innerHTML = f().replace(\"a\", \"b\")"), [".replace() on markup (SafeHtml has no string methods)"])
	assert.deepEqual(why("const f = (x) => html`<b>${x}</b>`\nconst rows = xs.map(f)\nel.innerHTML = [...rows, ...more].join(\"\")\nel.innerHTML = ys.map((y) => { return html`<i>${y}</i>` }).join(\"\")"), ["a .join() of markup turns it to text: use joinHtml()", "a .join() of markup turns it to text: use joinHtml()"])
	// The slips that would show markup as text.
	assert.deepEqual(why("el.innerHTML = html`<b>${esc(x)}</b>${xs.map((x) => html`<i>${x}</i>`).join(\"\")}`"), ["esc() inside html`` escapes twice", "esc() outside a sink: let html`` escape it", "a .join() of markup shows as text: use joinHtml()"])
	assert.deepEqual(why("el.innerHTML = html`${joinHtml(xs.map((x) => html`<i>${x}</i>`))}${ok ? html`<b>${y}</b>` : \"\"}`"), [])
})

// A sink's variable is followed in the scope that declares it, not across the page: page.html had one
// el.innerHTML = text (html``-built) and five other functions' own text strings for textContent, all flagged (9 Dec 2026).
test("the lint follows a sink's variable within the scope that declares it", () => {
	const why = (js: string) => findUnescaped("x.js", js).map((x) => x.why)
	const sinkTo = "a sink is given text, a plain template with values: use html``"
	// The same name in two functions: one a sink of html``, one plain text for textContent. Nothing to flag.
	assert.deepEqual(why("function a(x) { const text = html`<b>${x}</b>`; el.innerHTML = text }\nfunction b(y) { const text = `${y} left`; el.textContent = text }"), [])
	// Destructured, as drawMachine does, and an arrow function next to it.
	assert.deepEqual(why("function a(m) {\n\tconst { cls, text } = line(m)\n\tel.innerHTML = text\n}\nconst b = (y) => {\n\tlet text\n\ttext = `${y} left`\n\tel.textContent = text\n}"), [])
	// A real sink is still caught: in its own function, through a let assigned later, from a nested callback, and at
	// module level from a function that assigns the module's variable.
	assert.deepEqual(why("function a(x) { const text = `${x} items`; el.innerHTML = text }\nfunction b(y) { const text = html`${y}`; el.innerHTML = text }"), [sinkTo])
	assert.deepEqual(why("function a(x) {\n\tlet text = \"\"\n\tif (x) text = `${x}!`\n\txs.forEach((y) => { text += `${y}` })\n\tel.innerHTML = text\n}"), [sinkTo, sinkTo])
	assert.deepEqual(why("let text = \"\"\nfunction set(x) { text = `${x}` }\nfunction draw() { el.innerHTML = text }"), [sinkTo])
	// A parameter is its function's own: a caller's same-named string elsewhere isn't it.
	assert.deepEqual(why("function draw(text) { el.innerHTML = text }\nfunction other(y) { const text = `${y}`; el.textContent = text }"), [])
})
