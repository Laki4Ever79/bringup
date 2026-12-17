// The parts JLCPCB doesn't assemble are listed plainly in parts.md, with a shop, a price estimate and why (lead-2,
// 3 Dec 2026), and a part the catalog has no shop for still gets its line instead of blocking the package.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { handParts, handPartsMd, type HandEntry } from "../src/package/hand-parts.ts"
import type { Part } from "../src/contract/types.ts"

const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, "../catalog/parts.json"), "utf8")) as HandEntry[]
const part = (ref: string, mpn: string, lcsc: string | null) => ({ ref, role: "connector", mpn, lcsc, footprint: "x", pins: [] }) as unknown as Part

test("the Pi 5 carrier's header: hand-soldered THT, its LCSC link (other distributors wait for a terms read), $6.02 each from LCSC's own page with its stock that day; an unknown part still listed", () => {
	const lines = handParts([part("J1", "ESQ-120-14-G-D", null), part("J2", "KF301-5.0-2P", "C474881"), part("U9", "NO-SUCH-PART", null), part("U10", "NO-SUCH-PART", null)], catalog)
	assert.deepEqual(lines.map((l) => [l.refs, l.mpn]), [[["J1"], "ESQ-120-14-G-D"], [["U9", "U10"], "NO-SUCH-PART"]], "only the parts without an LCSC number, one line per MPN")
	const md = handPartsMd(lines).join("\n")
	assert.match(md, /### Soldered by hand \(JLCPCB doesn't assemble these/)
	assert.match(md, /\*\*J1 ESQ-120-14-G-D\*\* × 1: \[LCSC C3321118\]\(https:\/\/www\.lcsc\.com\/product-detail\/C3321118\.html\); also sold by Samtec\/Avnet \(no link: their terms forbid it\); about \$6\.02 each \(an estimate: LCSC's page, one read 7 Dec 2026: .+0 in stock that day\)/)
	assert.doesNotMatch(md, /avnet\.com|samtec\.com|jlcsearch/i, "named, never linked")
	assert.match(md, /Hand-solder, THT: the socket sits on the board's underside/)
	assert.match(md, /\*\*U9, U10 NO-SUCH-PART\*\* × 2: no shop in the catalog yet: search the part number; price unknown/)
	assert.deepEqual(handPartsMd([]), [])
})
