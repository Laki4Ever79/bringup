// Every bought part in catalog/mechanics.json (motors, wheels, casters, batteries, servos, cables, hardware…) has a shop
// link the live price check can read: a host not in UNREADABLE_SHOPS (src/tools/offers.ts, measured by
// scripts/check-shop-links.ts). Before 26 Nov 2026, 18 of the catalog's 49 links answered and the rover's motors and
// wheels always showed "not checked".
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { readableShop, shopHost } from "../src/tools/offers.ts"

// Parts no readable shop was found for yet (26 Nov 2026), each with where it was looked for. Shrink this list; a part
// that gains a readable link must leave it (the test says so).
const NO_READABLE_SHOP_YET: Record<string, string> = {
	"POLOLU-5139 100:1 MP 6V 12 CPR encoder": "The Pi Hut and Melopero don't list it; RobotShop and Core Electronics refuse; Robot Gear publishes no price",
	"POLOLU-5219 150:1 HPCB 12V 12 CPR encoder": "The Pi Hut, Melopero and Kamami don't list it; RobotShop and Core Electronics refuse",
	"POLOLU-3041 100:1 HPCB 12V": "Pololu refuses automated reads (HTTP 403); Kamami's bot check refuses too (HTTP 403, 8 Dec 2026); no way round either (lead-2)",
	"TENTE 1430POI038P60-46x38 swivel caster 38 mm":"RS (au) refuses; Kramp's and TENTE's own product pages answer 404",
	"TENTE 5920PJI040L51-10 Stylea swivel castor 40 mm": "no cleared shop sells it: lead-3's search (9 Dec 2026) found only RS Components, whose terms are unread; TENTE's own page lists no price. The user buys it by its orderSpec",
	"BOTLAND-7292 swivel caster 25 mm": "only Botland, which refuses",
	"IFUTURETECH 1in castor wheel": "only iFutureTech, which refuses",
	"GENSACE-GEA22002S20X6 2S 2200 mAh 20C LiPo XT60": "only Gensace, which refuses",
	"GOBILDA-3423-0006-0088 GT2 belt 44T closed": "only goBILDA, which refuses",
	"GOBILDA-3501-0804-0200 lead screw 8 mm lead 200 mm": "only goBILDA, which refuses",
	"GOBILDA-3505-0804-3216 lead screw pattern nut 8 mm lead": "only goBILDA, which refuses",
	"KHK-SSA1-20J8 spur gear module 1 20T 8 mm bore": "only KHK, which publishes no price",
	"KHK-SSA1-40J8 spur gear module 1 40T 8 mm bore": "only KHK, which publishes no price",
	"608ZZ bearing 8x22x7 mm (SMB Bearings)": "the link is SMB's datasheet PDF, not a shop page",
	"M5x60 socket head cap screw (ISO 4762)": "only Accu, which refuses automated readers: its price is read by hand and dated (lead-6, 7 Dec 2026)",
	"M5x12 socket head cap screw, full thread (ISO 4762)": "only Accu, which refuses automated readers: its price is read by hand and dated (lead-6, 7 Dec 2026)",
	"M5x30 socket head cap screw (ISO 4762)": "only Accu, which refuses automated readers: its price is read by hand and dated (lead-6, 7 Dec 2026)",
	"M5x8 button head socket screw (ISO 7380)": "only Accu, which refuses automated readers: its price is read by hand and dated (lead-6, 7 Dec 2026)",
	"IEC C14 inlet, switched, 5x20 mm fuse holder": "4 Dec 2026: DigiKey, Mouser, RS, Bürklin refuse automated reads; LCSC's Delta 10C2 page doesn't confirm the switch and fuse holder",
	"M4 ring terminal 1.5-2.5 mm²": "4 Dec 2026: no readable listing names an M4 ring for 1.5-2.5 mm² (LCSC's TE blue rings are 5 mm studs)",
	"ARTEKIT JST PH 2-pin cable 300 mm": "only Artekit, which publishes no price",
	"M2.5x8 thread-forming pan head screw (for plastic)": "only McMaster-Carr, which publishes no price",
	// The CNC's (26 Nov 2026, checkOffer on each): RobotShop, ServoCity and goBILDA refuse; DigiKey refuses.
	"GOBILDA-3501-0804-0300 lead screw 8 mm lead 300 mm": "RobotShop (ServoCity listing), servocity.com and gobilda.com all refuse",
	"GOBILDA-3501-0804-0400 lead screw 8 mm lead 400 mm": "RobotShop (ServoCity listing), servocity.com and gobilda.com all refuse",
	"GOBILDA-3422-0005-0020 GT2 pinion pulley 20T 5 mm bore": "servocity.com refuses the check; its listed price was read by hand on 4 Dec 2026 (the Ooznest pulley is the pick)",
	"HIWIN MGN12H": "no shop link yet: HIWIN's catalog (via Motion USA) has the numbers but no price",
	"MEANWELL-GST160A24-R7B 24V 6.67A 160W power supply + P1M quick adapter": "DigiKey refuses; Mouser not checked yet",
}

type Part = { mpn: string; buy?: { url?: string | null; heldHost?: string }[] }
const catalog = JSON.parse(readFileSync("catalog/mechanics.json", "utf8")) as Record<string, unknown>
const parts = Object.entries(catalog).flatMap(([section, v]) => (Array.isArray(v) ? (v as Part[]).map((p) => ({ section, ...p })) : []))

test("every bought part has a shop link the live price check can read", () => {
	assert.ok(parts.length > 40, `${parts.length}`)
	const missing = parts.filter((p) => !(p.buy ?? []).some((b) => b.url && readableShop(b.url)))
	// A part whose other listings are on held shops (heldHost: their terms forbid automated use, lead-6's sweep, 7 Dec 2026)
	// is explained by those terms: the runtime drops those links (src/tools/shop-terms.ts).
	const heldOnly = (p: Part) => (p.buy ?? []).some((b) => b.heldHost)
	const unexplained = missing.filter((p) => !(p.mpn in NO_READABLE_SHOP_YET) && !heldOnly(p))
	assert.deepEqual(
		unexplained.map((p) => `${p.section}: ${p.mpn} (${(p.buy ?? []).map((b) => (b.url ? shopHost(b.url) : "no url")).join(", ") || "no link"})`),
		[],
		"add a shop that answers the check (scripts/check-shop-links.ts measures one)",
	)
	// A part that has a readable link now leaves the waiting list.
	const fixed = Object.keys(NO_READABLE_SHOP_YET).filter((m) => !missing.some((p) => p.mpn === m))
	assert.deepEqual(fixed, [], "these parts have a readable link now: take them off NO_READABLE_SHOP_YET")
})

test("every shop link is a product page, never a shop's home page", () => {
	const bare = parts.flatMap((p) => (p.buy ?? []).filter((b) => b.url && new URL(b.url).pathname.replace(/\/$/, "") === "").map(() => p.mpn))
	assert.deepEqual(bare, [])
})

test("every currency a catalog shop answers in has a USD_PER rate (catalog/shop-links.json, the last measurement)", async () => {
	const { USD_PER } = await import("../src/tools/robot-parts.ts")
	const m = JSON.parse(readFileSync("catalog/shop-links.json", "utf8")) as { measured: string; currencies: string[]; rows: { currency: string | null }[] }
	assert.ok(m.currencies.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(m.measured))
	// The list agrees with its rows, and each currency converts (else its lines would say "not converted").
	assert.deepEqual(m.currencies, [...new Set(m.rows.flatMap((r) => (r.currency ? [r.currency] : [])))].sort())
	assert.deepEqual(m.currencies.filter((c) => !(c in USD_PER)), [], "add a USD_PER rate (an estimate) for these")
})

// The cost check compares a link's listing with the part it prices (cost.ts, price-listing): the entry's standard, else
// its maker and part. An entry a listing can't be compared with holds every run that prices it (7 Dec 2026: Adafruit's
// 9 robot entries had listings but no maker or part, and the rover mock stopped settling).
test("every link's listing names the part its entry is: the same standard, or the same maker and part", () => {
	const cat = JSON.parse(readFileSync(new URL("../catalog/mechanics.json", import.meta.url), "utf8")) as Record<string, unknown>
	const bad: string[] = []
	for (const [list, parts] of Object.entries(cat)) {
		if (!Array.isArray(parts)) continue
		for (const e of parts as { mpn: string; maker?: string; part?: string; standard?: string; buy?: { url: string; listing?: { maker?: string; part?: string; standard?: string } }[] }[])
			for (const b of e.buy ?? []) {
				const L = b.listing
				if (!L) continue
				const same = e.standard ? L.standard === e.standard : Boolean(e.maker) && L.maker === e.maker && L.part === e.part
				if (!same) bad.push(`${list}: ${e.mpn} (${b.url}): listing ${L.maker ?? ""} ${L.part ?? L.standard ?? ""} vs entry ${e.standard ?? `${e.maker ?? "no maker"} ${e.part ?? "no part"}`}`)
			}
	}
	assert.deepEqual(bad, [])
})
