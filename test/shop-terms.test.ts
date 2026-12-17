// Shops whose terms forbid automated use, or aren't read yet (src/tools/shop-terms.ts): nothing Bringup loads, checks or
// prints touches them. The user, 5 Dec 2026, on Ooznest's terms (relayed by lead-2): "Move to allowed shops (Recommended)";
// 7 Dec 2026 (BRI-147 G3, relayed by lead-2): "yes, go with option 1 for the 16 shops. We should stop using what we are
// forbidden to and we should start requesting access and contacting potential partners".
import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { readFileSync } from "node:fs"
import { loadMechCatalog } from "../src/mechanics/catalog.ts"
import { checkOffer } from "../src/tools/offers.ts"
import { FORBID_WHY, TERMS_FORBID_SHOPS, TERMS_UNREAD_SHOPS, UNREAD_WHY, dropForbiddenLinks, termsForbid, withheldWhy } from "../src/tools/shop-terms.ts"
import { priceDesign } from "../src/tools/cost.ts"
import { PRINTER_DESIGN, PRINTER_MACHINE } from "../src/inference/scripts.ts"
import { fixtureContract } from "./fixture.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const ROOT = resolve(import.meta.dirname, "..")

test("a held shop's links, citations and in-text links are gone from the loaded catalog; its only-shop parts say why", () => {
	// BRI-147: Ooznest's 14 parts moved to shops whose terms allow it (RobotDigg, Accu), so the file no longer names it.
	assert.ok(!readFileSync(resolve(ROOT, "catalog/mechanics.json"), "utf8").includes("ooznest.co.uk"))
	// The other held shops stay in the file (back when access is granted), never as a buy link or a link in prose in what
	// loads; a citation's url (a "url" field) stays as provenance.
	const urls: string[] = []
	const walk = (x: unknown): void => {
		if (Array.isArray(x)) return x.forEach(walk)
		if (!x || typeof x !== "object") return
		for (const [k, v] of Object.entries(x)) {
			if (k === "buy" && Array.isArray(v)) urls.push(...v.map((b: { url?: string }) => b.url ?? ""))
			if (typeof v === "string" && k !== "url") urls.push(...(v.match(/https?:\/\/[^\s),]+/g) ?? []))
			else walk(v)
		}
	}
	walk(loadMechCatalog(ROOT))
	assert.ok(urls.length > 80, "the walk sees the catalog's links")
	assert.deepEqual(urls.filter((u) => termsForbid(u)), [])
	// The guard still holds for any listing that comes back: a link, a citation and an in-text link to the shop go.
	const cat = dropForbiddenLinks({
		hardware: [
			{ mpn: "test-only nut", buy: [{ supplier: "Ooznest", url: "https://ooznest.co.uk/product/x/" }], source: { threadMm: { url: "https://ooznest.co.uk/product/x/", where: "spec" } }, notes: "also at Ooznest (https://ooznest.co.uk/product/y/)." },
			{ mpn: "test-only screw", buy: [{ supplier: "Ooznest", url: "https://ooznest.co.uk/product/z/" }, { supplier: "RobotDigg", url: "https://www.robotdigg.com/product/706" }] },
		],
	})
	// The buy links and the in-prose link go; the citation keeps its url (provenance, never fetched).
	assert.deepEqual(cat.hardware.map((h) => h.buy.map((x) => x.supplier)), [[], ["RobotDigg"]])
	assert.equal(cat.hardware[0].source?.threadMm.url, "https://ooznest.co.uk/product/x/")
	assert.equal(withheldWhy("test-only nut"), `unpriced: ${FORBID_WHY} (Ooznest: no price read, no link), and the catalog has no other usable shop for it yet`)
	assert.equal(withheldWhy("test-only screw"), null, "a part with another shop keeps it")
	assert.equal(cat.hardware[0].notes, "also at Ooznest.")
})

test("the held shops: the 6 Dec sweep's 16 that forbid, Bulk-Man 3D, Avnet and Samtec, the 7 helper reads that forbid (lead-6, 7 Dec), six makers' documentation hosts (AOS, ROHM, Raspberry Pi, ST, Diodes, Samsung SEM; 8 Dec), Kramp (lead-6, 8 Dec), and the 11 whose terms aren't read; the released ones are usable", () => {
	assert.equal(Object.keys(TERMS_FORBID_SHOPS).length, 33)
	assert.equal(termsForbid("https://www.kramp.com/shop-ie/en/p/x"), FORBID_WHY)
	// lead-3's reads, 8 Dec 2026: silent, released (exp-tech.de sells to businesses only; noted, not used for prices).
	for (const u of ["https://opencircuit.shop/product/x", "https://exp-tech.de/en/products/x"]) assert.equal(termsForbid(u), null, u)
	for (const u of ["https://thepihut.com/x", "https://www.digikey.co.uk/x", "https://digikey.at/x", "https://www.e3d-online.com/x", "https://www.prusa3d.com/x", "https://www.matterhackers.com/x", "https://www.sainsmart.com/x", "https://franksfasteners.co.uk/x", "https://www.mcmaster.com/x", "https://www.mwcomponents.com/x", "https://www.artekit.eu/x", "https://www.elecrow.com/m2-screw-8mm.html", "https://www.rapidonline.com/x", "https://www.dfrobot.com/x", "https://jlcpcb.com/partdetail/C1", "https://jlcsearch.tscircuit.com/api/search", "https://ooznest.co.uk/x", "https://bulkman3d.com/x", "https://www.avnet.com/americas/product/samtec/esq-120-14-g-d/evolve-4342327/", "https://www.samtec.com/products/esq", "https://suddendocs.samtec.com/catalog_english/esq_th.pdf", "https://3dprintingcanada.com/x", "https://aifitlab.com/x", "https://www.mantech.co.za/x", "https://manuals.plus/x", "https://www.maritex.eu/x", "https://minebeamitsumi.com/x", "https://www.semitec-global.com/x", "https://www.aosmd.com/pdfs/datasheet/AO4468.pdf", "https://fscdn.rohm.com/x.pdf"])
		assert.equal(termsForbid(u), FORBID_WHY, u)
	assert.deepEqual(Object.keys(TERMS_UNREAD_SHOPS).sort(), ["boltdepot.com", "botland.store", "core-electronics.com.au", "farnell.com", "ifuturetech.org", "iso.org", "mouser.*", "openbuildspartstore.com", "robotshop.com", "tme.com"])
	for (const u of ["https://www.mouser.com/x", "https://www.mouser.de/x", "https://eu.mouser.com/x", "https://botland.store/x", "https://www.ifuturetech.org/x", "https://uk.farnell.com/x", "https://www.tme.com/x", "https://cdn.robotshop.com/x"]) assert.equal(termsForbid(u), UNREAD_WHY, u)
	// Read as silent (lead-6, 7 Dec 2026): allowed, gently.
	for (const u of ["https://www.pololu.com/x", "https://www.gobilda.com/x", "https://www.servocity.com/x", "https://www.reichelt.com/x", "https://kamami.pl/x", "https://catalog.khkgears.us/x", "https://www.smbbearings.com/x", "https://www.lcsc.com/x", "https://www.adafruit.com/x", "https://tscircuit.com/x", "https://notdigikey.com/x", "https://www.feetechrc.com/x", "https://www.bondtech.se/x", "https://www.meanwell.com/x"])
		assert.equal(termsForbid(u), null, u)
	// An unread shop's only link: the part is unpriced with that reason.
	dropForbiddenLinks({ hardware: [{ mpn: "test-only cable", buy: [{ supplier: "Mouser", url: "https://www.mouser.com/ProductDetail/x" }] }] })
	assert.match(withheldWhy("test-only cable")!, /^unpriced: shop terms not yet read \(Mouser/)
})

test("jlcsearch is never asked: a board part's live price and stock come from its LCSC page (BRI-147 G3)", async () => {
	const { lookupLcsc } = await import("../src/tools/parts-search.ts")
	const { lcsc } = await import("../src/learn/distributors.ts")
	const asked: string[] = []
	const page = `x"productCode":"C25744","productModel":"0402WGF1002TCE","split":10,"minBuyNumber":10,"stockNumber":12345,"productPriceList":[{"ladder":10,"usdPrice":0.0012},{"ladder":100,"usdPrice":0.0008}],"y`
	const spy = (async (url: string) => {
		asked.push(String(url))
		return new Response(page, { status: 200 })
	}) as unknown as typeof fetch
	const live = await lookupLcsc("C25744", { gentle: false, fetch: spy })
	assert.deepEqual(asked, ["https://www.lcsc.com/product-detail/C25744.html"])
	assert.equal(live.stock, 12345)
	assert.deepEqual(live.listing, { mpn: "0402WGF1002TCE", minQty: 10, multiple: 10, ladder: [{ from: 10, usd: 0.0012 }, { from: 100, usd: 0.0008 }] })
	assert.equal(await lcsc(spy).lookup("0402WGF1002TCE"), null)
	assert.equal(asked.length, 1, "the MPN search (jlcsearch) isn't asked")
})

test("the live check never requests a forbidden shop, whoever asks", async () => {
	let calls = 0
	const spy = (async () => {
		calls++
		return new Response("", { status: 200 })
	}) as unknown as typeof fetch
	const r = await checkOffer("https://ooznest.co.uk/product/m5-hexagon-full-nut-din-934-a2-stainless-steel/", { fetch: spy })
	assert.equal(calls, 0)
	assert.equal(r.status, "refused")
	assert.match(r.note, /terms forbid automated use/)
})

test("the printer's cost: the parts Ooznest had are priced at allowed shops, nothing from a held shop (BRI-147)", async () => {
	const s = fixtureContract() as ContractSnapshot
	s.values = { ...s.values, ...structuredClone(PRINTER_DESIGN), cnc: structuredClone(PRINTER_MACHINE) } as never
	const cost = (await priceDesign(s, { live: false, now: () => new Date("2026-12-07T12:00:00Z") }))!
	assert.ok(cost.lines.every((l) => !/ooznest/i.test(JSON.stringify(l))))
	assert.ok(cost.lines.every((l) => !l.url || !termsForbid(l.url)), "no line links a held shop")
	assert.ok(cost.lines.filter((l) => l.lineUsd !== null).every((l) => !/thepihut|digikey|e3d-online|prusa3d|matterhackers|jlcpcb|mouser/i.test(`${l.url} ${l.basis}`)), "no priced line from a held shop")
	// The corner brackets are printed (BRI-144): their bought alternative is RobotDigg's.
	const cb = cost.lines.find((l) => l.item === "corner-bracket" && l.made === "printed")
	assert.ok(cb?.alternative?.lineUsd != null && /robotdigg/i.test(cb.alternative.basis), JSON.stringify(cb?.alternative))
	const moved = ["extrusion", "t-nut", "belt", "idler", "pulley", "frame screw", "motor screw", "rail screw"]
	for (const item of moved) {
		const ls = cost.lines.filter((l) => l.item === item)
		assert.ok(ls.length, `no ${item} line`)
		for (const l of ls) assert.ok(l.lineUsd !== null && /robotdigg|accu/.test(l.url ?? ""), `${item}: ${l.mpn} ${l.url} ${l.lineUsd}`)
	}
})
