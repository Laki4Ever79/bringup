// Every connector's current rating from its maker's own sheet (lead-2, 7 Dec 2026, conn-current: "every connector's
// ratedA from the maker's sheet (the XT60 lesson: a maker figure wins over a listing)"), never a held listing.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { termsForbid } from "../src/tools/shop-terms.ts"
import { namedCitationHost } from "../src/tools/cite.ts"

type Entry = { mpn: string; role?: string; ratedA?: number; ratedAPerContact?: number; source?: Record<string, { url: string; where: string }> }
const catalog = JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as Entry[]
// Board-mounted plugs and terminals, by role. The Raspberry Pi stacking header (bought at Adafruit; Adafruit's page gives
// no current) is pi5-power's to settle.
const PLUG_ROLES = new Set(["connector", "battery", "usb-c", "estop", "start", "servo", "limit-switch", "thermistor", "fan", "hotend-plug", "bed-power-plug"])
const PENDING = new Set(["ADAFRUIT-2223"])

test("every connector's current rating cites a source, and none is a held listing (jlcpcb.com, jlcsearch)", () => {
	const plugs = catalog.filter((e) => PLUG_ROLES.has(e.role ?? "") && !PENDING.has(e.mpn))
	assert.ok(plugs.length >= 20, `${plugs.length} plugs`)
	for (const e of plugs) {
		const field = e.ratedAPerContact !== undefined ? "ratedAPerContact" : "ratedA"
		assert.ok(e[field] !== undefined, `${e.mpn}: no current rating`)
		const src = e.source?.[field]
		assert.ok(src, `${e.mpn}: ${field} has no source`)
		// A URL not on a held site, or (only where the maker's site is held) its document named in full.
		if (src.url) assert.equal(termsForbid(src.url), null, `${e.mpn}: ${field} cites a held source (${src.url})`)
		else assert.ok(namedCitationHost(src.where), `${e.mpn}: ${field} has neither a URL nor a full named citation: ${src.where}`)
	}
})

test("where a maker gives two ratings (UL and IEC), the lower is kept: Kefa's KF128R 10 A (not 24), KF301 16 A (not 17)", () => {
	const of = (mpn: string) => catalog.find((e) => e.mpn === mpn)!
	assert.equal(of("KF128R-5.08-2P").ratedA, 10)
	assert.match(of("KF128R-5.08-2P").source!.ratedA.where, /UL\/CUL .+ 10 A; IEC .+ 24 A/)
	assert.equal(of("KF301-5.0-2P").ratedA, 16)
	assert.equal(of("TYPE-C-31-M-12").ratedA, 5)
})

// The catalog-wide rule (a source without a URL is named in full, a standard, or marked unsourced) is test/catalog-held.test.ts.
