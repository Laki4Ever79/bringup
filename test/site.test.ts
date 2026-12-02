// oposum.dev's static page (site/): no outside scripts or styles (its CSP is 'self' only), every file it names is there,
// the two commands appear exactly as a reader copies them, and the names are today's (src/brand/names.js).
// Reads site/ and the public names module only, so it runs in the public repo too (scripts/publish-public.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULT_PRODUCT, SITE_STUDIO } from "../src/brand/names.js"

const SITE = new URL("../site/", import.meta.url).pathname
const html = readFileSync(join(SITE, "index.html"), "utf8")
const css = readFileSync(join(SITE, "site.css"), "utf8")
const isExternal = (u: string) => /^(https?:)?\/\//i.test(u)
const attrs = (re: RegExp, s: string) => [...s.matchAll(re)].map((m) => m[1])
// The text a reader sees: tags dropped (a command's tokens sit in spans so they wrap at spaces only), entities decoded.
const text = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")

test("site/index.html loads no script or style from another origin, and has none inline", () => {
	const scripts = attrs(/<script\b[^>]*\bsrc="([^"]+)"/gi, html)
	assert.ok(scripts.length > 0)
	for (const s of scripts) assert.ok(!isExternal(s), `external script ${s}`)
	for (const l of attrs(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*href="([^"]+)"/gi, html)) assert.ok(!isExternal(l), `external style or preload ${l}`)
	assert.equal(/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(html), false, "an inline script")
	assert.equal(/<style\b/i.test(html), false, "an inline <style>")
	assert.equal(/\sstyle="/i.test(html), false, "a style attribute")
	assert.equal(/\son[a-z]+="/i.test(html), false, "an inline event handler")
	for (const u of attrs(/url\(\s*["']?([^"')]+)/g, css)) assert.ok(!isExternal(u), `external url() in site.css: ${u}`)
	assert.equal(/@import/.test(css), false)
})

test("every local file the page and its stylesheet name exists", () => {
	const local = [
		...attrs(/\b(?:src|href)="([^"]+)"/gi, html).filter((u) => !isExternal(u) && !u.startsWith("#") && !u.startsWith("mailto:") && u !== "/"),
		...attrs(/url\(\s*["']?([^"')]+)/g, css),
	]
	assert.ok(local.length > 15, `only ${local.length} local references found`)
	for (const u of local) assert.ok(existsSync(join(SITE, u.replace(/^\//, "").split(/[?#]/)[0])), `missing ${u}`)
	// The preview image is absolute (link previews need it), but it is this site's own file.
	const og = /<meta property="og:image" content="https:\/\/oposum\.dev\/([^"]+)"/.exec(html)
	assert.ok(og, "og:image on oposum.dev")
	assert.ok(existsSync(join(SITE, og[1])), `missing ${og[1]}`)
	for (const f of ["BigShouldersDisplay", "InstrumentSans", "JetBrainsMono", "Outfit"]) assert.ok(existsSync(join(SITE, "fonts", `OFL-${f}.txt`)), `font licence for ${f}`)
	assert.ok(existsSync(join(SITE, "Caddyfile.snippet")))
})

test("the one connect command, the by-hand one and the repository are on the page verbatim", () => {
	const page = text(html)
	assert.ok(page.includes(`npx -y bringup-mcp connect --url ${SITE_STUDIO}`))
	assert.ok(page.includes("claude mcp add --scope user bringup -- npx -y bringup-mcp"))
	assert.ok(html.includes('href="https://github.com/Laki4Ever79/bringup"'))
	// The command sits in its own <code> with a Copy button pointing at it.
	for (const id of ["cmd-connect"]) {
		assert.ok(html.includes(`id="${id}"`))
		assert.ok(html.includes(`data-copy="${id}"`))
	}
})

test("the page uses today's names, never the internal \"Bringup Studio\"", () => {
	assert.equal(/Bringup\s+Studio/i.test(text(html)), false)
	assert.equal(/Bringup\s+Studio/i.test(html.replace(/<!--[\s\S]*?-->/g, "")), false)
	assert.ok(text(html).includes(`${DEFAULT_PRODUCT} Studio`))
	assert.match(html, /<!--[\s\S]*src\/brand\/names\.js[\s\S]*-->/, "a comment pointing at the names module")
})
