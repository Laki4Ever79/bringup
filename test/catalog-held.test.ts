// No URL on a held site anywhere in catalog/ (lead-6 and lead-2, 7 Dec 2026: "no URL on a held host anywhere in catalog/,
// source or buy, shown or not"). A figure is sourced by a non-held URL, by a citation without a link in one of
// src/tools/cite.ts's full forms, or it is marked unsourced with its reason; the unsourced ones are listed here by name
// so a new one is a visible change.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { MAKER_DOCS_PENDING, makerDocsPending, termsCleared, termsForbid } from "../src/tools/shop-terms.ts"
import { namedCitationHost } from "../src/tools/cite.ts"

const ROOT = new URL("../catalog/", import.meta.url).pathname
const files: string[] = []
const walk = (d: string) => {
	for (const f of readdirSync(d)) {
		const p = `${d}/${f}`
		if (statSync(p).isDirectory()) walk(p)
		else if (p.endsWith(".json")) files.push(p)
	}
}
walk(ROOT.replace(/\/$/, ""))

type Visit = (v: unknown, path: string[], entry: string) => void
const each = (fn: Visit) => {
	for (const f of files) {
		const rel = f.slice(f.indexOf("catalog/"))
		const go = (v: unknown, path: string[], entry: string): void => {
			fn(v, path, entry)
			if (Array.isArray(v)) v.forEach((x, i) => go(x, [...path, String(i)], entry))
			else if (v && typeof v === "object") {
				const o = v as Record<string, unknown>
				const id = typeof o.mpn === "string" ? o.mpn : typeof o.host === "string" ? o.host : entry
				for (const [k, x] of Object.entries(o)) go(x, [...path, k], id)
			}
		}
		go(JSON.parse(readFileSync(f, "utf8")), [rel], "")
	}
}

test("no URL on a held site anywhere in catalog/: sources, buy links and prose", () => {
	const held: string[] = []
	let urls = 0
	each((v, path, entry) => {
		if (typeof v !== "string") return
		for (const m of v.matchAll(/https?:\/\/[^\s"'),;]+/g)) {
			urls++
			if (termsForbid(m[0])) held.push(`${path[0]} ${entry} ${path.slice(1).filter((p) => !/^\d+$/.test(p)).join(".")}: ${m[0]}`)
		}
	})
	assert.ok(urls > 900, `${urls} URLs`)
	assert.deepEqual(held, [])
})

test("a held shop's listing keeps its host (heldHost), never its link; a source without a URL is named in full, a standard, or marked unsourced", () => {
	const unsourced: string[] = []
	each((v, path, entry) => {
		if (!v || typeof v !== "object" || Array.isArray(v)) return
		const o = v as { url?: unknown; where?: unknown; heldHost?: unknown; unsourced?: unknown }
		if (typeof o.heldHost === "string") {
			assert.ok(termsForbid(`https://${o.heldHost}/`), `${entry}: heldHost ${o.heldHost} isn't held`)
			assert.equal(o.url, undefined, `${entry}: a held listing with a URL`)
		}
		if (typeof o.where !== "string" || !("url" in o) || o.url) return
		if (o.unsourced === true) {
			assert.match(o.where, /^unsourced/, `${entry}: ${o.where}`)
			unsourced.push(`${entry} ${path.at(-1)}`)
		} else assert.ok(namedCitationHost(o.where), `${entry} ${path.at(-1)}: no URL, and not a full named citation or marked unsourced: ${o.where}`)
	})
	// Each needs a maker's sheet before it is sourced again (lead-6's case 3, 7 Dec 2026).
	assert.deepEqual(unsourced.sort(), [
		"DS3218MG bodyMm",
		"DS3218MG massG",
		"DS3218MG maxV",
		"DS3218MG minV",
		"DS3218MG pulseUs",
		"DS3218MG rangeDeg",
		"DS3218MG secPer60",
		"DS3218MG spline",
		"DS3218MG stallA",
		"DS3218MG stallNm",
		"Genmitsu GS-775MR amps",
		"Genmitsu GS-775MR watts",
		"M2.5x8 thread-forming pan head screw (for plastic) lengthMm",
		"M2.5x8 thread-forming pan head screw (for plastic) threadMm",
		"M2x8 self-tapping pan head screw (for plastic) lengthMm",
		"M2x8 self-tapping pan head screw (for plastic) threadMm",
		"M3x10 socket head cap screw, stainless (RobotDigg CH-M3*10SUS, pack of 20) pitchMm",
		"M3x8 socket head cap screw, stainless (RobotDigg CH-M3*8SUS, pack of 20) pitchMm",
		"M4 hex nut (DIN 934 / ISO 4032) heightMm",
		"M5x10 socket head cap screw, stainless (RobotDigg CH-M5*10SUS, pack of 20) pitchMm",
		"M5x8 socket head cap screw, stainless (RobotDigg CH-M5*8SUS, pack of 20) pitchMm",
	])
})

test("the named forms: full only, held hosts only; read or recorded dates; no standard by number alone", () => {
	assert.equal(namedCitationHost("E3D's page 'v6-all-metal-hotend', Input type options; read 26 Nov 2026 (no link: e3d-online.com's terms forbid one)"), "e3d-online.com")
	assert.equal(namedCitationHost("Botland's page '7292-caster', wheel ø25 mm; read 30 Nov 2026 (no link: botland.store's terms not yet read)"), "botland.store")
	assert.equal(namedCitationHost("Pololu's page '1430', Size 80 x 10 mm; read 7 Dec 2026 (no link: pololu.com's terms forbid one)"), null, "a site that allows links keeps its URL")
	assert.equal(namedCitationHost("E3D's page 'v6', 30 W (no link: e3d-online.com's terms forbid one)"), null, "no read date")
	assert.equal(namedCitationHost("Omron A22E datasheet (sheet A22E), p. 9 Ratings; recorded 26 Nov 2026 (no link: farnell.com's terms not yet read)"), "farnell.com")
	assert.equal(namedCitationHost("ISO 4032 / DIN 934, M4: width across flats s 7 mm"), null, "a standard's number alone is not a read (lead-6, C2)")
})

// The allow-list (lead-6's C1, 7 Dec 2026: "unclear counts as no"): every host the catalog links has a read behind it
// (TERMS_READ_OK), or is a maker's documentation host allowed while its read waits (the user, 8 Dec 2026: "Allow, then read
// all"; MAKER_DOCS_PENDING). The pending ones are named here, so the list only counts down: a host added to the catalog
// without a read fails, and so does one read without leaving the list.
const PENDING: string[] = []

test("every host the catalog links has a terms read behind it, or waits for one by name", () => {
	const waiting = new Set<string>()
	each((v) => {
		if (typeof v !== "string") return
		for (const m of v.matchAll(/https?:\/\/[^\s"'),;]+/g)) {
			if (termsCleared(m[0])) continue
			assert.ok(makerDocsPending(m[0]), `${m[0]}: neither read nor a maker's host pending a read`)
			const h = new URL(m[0]).hostname.replace(/^www\./, "")
			waiting.add(Object.keys(MAKER_DOCS_PENDING).find((k) => h === k || h.endsWith(`.${k}`))!)
		}
	})
	assert.deepEqual(Object.keys(MAKER_DOCS_PENDING).sort(), PENDING)
	assert.deepEqual([...waiting].sort(), PENDING, "a pending host the catalog no longer links leaves the list")
	// Held by clause, never cleared (lead-6 L1, 7 Dec 2026): no tscircuit.com page, not only jlcsearch.
	for (const u of ["https://jlcsearch.tscircuit.com/api/search", "https://tscircuit.com/docs", "https://jlcpcb.com/x", "https://www.mouser.com/x", "https://example.com/x"]) assert.equal(termsCleared(u), false, u)
	assert.equal(termsCleared("https://www.olimex.com/Products/x"), true)
	// A path entry clears that bucket only (lead-6, 7 Dec 2026).
	assert.equal(termsCleared("https://s3.amazonaws.com/www.motionusa.com/x.pdf"), true)
	assert.equal(termsCleared("https://s3.amazonaws.com/other-bucket/x.pdf"), false)
	assert.equal(termsCleared("https://s3.amazonaws.com/www.motionusa.com.evil/x.pdf"), false)
})
