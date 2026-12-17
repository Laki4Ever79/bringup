import assert from "node:assert/strict"
import { test } from "node:test"
import { readinessShort, safeUrl, sourcingRows } from "../src/timeline/model.js"

test("only absolute http(s) links reach an href", () => {
	assert.equal(safeUrl("https://www.lcsc.com/product-detail/C2838502.html"), "https://www.lcsc.com/product-detail/C2838502.html")
	assert.equal(safeUrl("javascript:alert(1)"), null)
	assert.equal(safeUrl("//evil.example/x"), null)
	assert.equal(safeUrl("data:text/html,hi"), null)
	assert.equal(safeUrl(undefined), null)
})

test("sources show live stock and price where known, 'not checked' otherwise, never a made-up number", () => {
	const item = {
		ref: "U1",
		mpn: "ESP32-C3-MINI-1",
		sources: [
			{ supplier: "LCSC/JLCPCB", url: "https://www.lcsc.com/product-detail/C2838502.html", stock: 22598, priceUsd: 3.05 },
			{ supplier: "Digi-Key", url: "https://www.digikey.com/en/products/result?keywords=ESP32-C3-MINI-1", stock: null, priceUsd: null, note: "search link, not checked" },
			{ supplier: "Mouser", url: "javascript:void(0)", stock: null, priceUsd: null },
		],
		alternatives: [{ mpn: "ESP32-C3-WROOM-02", lcsc: "C2934560", stock: 0, priceUsd: 2.8, inStock: false }, { mpn: "X", lcsc: null, stock: null, priceUsd: null, inStock: null }],
	}
	const r = sourcingRows(item)
	assert.deepEqual(r.sources.map((s: any) => [s.supplier, s.stock, s.price, s.url !== null]), [
		["LCSC/JLCPCB", "23k in stock", "$3.05", true],
		// A search link whose note says "not checked" says it once, in the note: its two columns stay empty.
		["Digi-Key", "", "", true],
		["Mouser", "not checked", "not checked", false],
	])
	assert.equal(r.sources[1].note, "search link, not checked")
	assert.deepEqual(r.alternatives.map((a: any) => [a.mpn, a.stock, a.price]), [["ESP32-C3-WROOM-02", "out of stock", "$2.80"], ["X", "not checked", "not checked"]])
	// A 48-pin switch written before the cap: six names and how many more.
	const many = sourcingRows({ ref: "U1", mpn: "A", alternatives: [{ mpn: "B", changes: [`no ${Array.from({ length: 48 }, (_, i) => `P${i}`).join(", ")} pins: pins assigned to them must move`, "sleep current 5 → 8 µA"] }] })
	assert.deepEqual(many.alternatives[0].changes, ["no P0, P1, P2, P3, P4, P5 and 42 more pins: pins assigned to them must move", "sleep current 5 → 8 µA"])
	assert.deepEqual(sourcingRows({ ref: "R1", mpn: "0402" }), { sources: [], alternatives: [], suggestion: null }, "older bom.json without sourcing")
})

test("a part's order status: amber only for out of stock or not listed, neutral when stock is unknown or not checked", async () => {
	const { readinessLine } = await import("../src/timeline/model.js")
	const readiness = { warn: true, lines: [{ ref: "U1", status: "stock unknown" }, { ref: "U2", status: "stock confirmed" }, { ref: "U4", status: "out of stock" }, { ref: "J2", status: "not listed" }, { ref: "R1", status: "not checked" }] }
	assert.deepEqual(readinessLine(readiness, "U1"), { status: "stock unknown", warn: false })
	assert.deepEqual(readinessLine(readiness, "U4"), { status: "out of stock", warn: true })
	assert.deepEqual(readinessLine(readiness, "J2"), { status: "not listed", warn: true })
	assert.deepEqual(readinessLine(readiness, "R1"), { status: "not checked", warn: false })
	assert.equal(readinessLine(readiness, "C9"), null)
	assert.equal(readinessLine(undefined, "U1"), null)
	assert.equal(readinessLine({ orderable: 2, total: 18, missing: [] }, "U1"), null, "the old shape has no lines")
})

test("the sourcing popover toggles: the same row closes it, another row switches, nothing (Esc, outside) closes", async () => {
	const { toggleOpen } = await import("../src/timeline/model.js")
	assert.equal(toggleOpen(null, "U1"), "U1")
	assert.equal(toggleOpen("U1", "U1"), null)
	assert.equal(toggleOpen("U1", "U2"), "U2")
	assert.equal(toggleOpen("U1", null), null)
})

test("the parts readiness line: just the listed count, plus what blocks the order when something does", () => {
	const ok = { supplier: "LCSC/JLCPCB", total: 18, counts: { listed: 18, stockConfirmed: 5, stockUnknown: 13, outOfStock: 0, notListed: 0, notChecked: 0 }, lines: [], warn: false, summary: "18/18 listed at LCSC/JLCPCB · 5 stock confirmed · 13 stock unknown (jlcsearch returned none)" }
	assert.equal(readinessShort(ok), "18/18 listed at LCSC/JLCPCB")
	const bad = { ...ok, counts: { ...ok.counts, listed: 17, outOfStock: 1, notListed: 1 }, warn: true, lines: [{ ref: "U2", status: "out of stock" }, { ref: "J3", status: "not listed" }] }
	assert.equal(readinessShort(bad), "17/18 listed at LCSC/JLCPCB · U2 out of stock · J3 not listed")
	assert.equal(readinessShort(null), "")
})

test("the readiness line when stock wasn't looked up (a scripted run): the parts with LCSC numbers, and that stock wasn't checked", () => {
	const mock = { supplier: "LCSC/JLCPCB", total: 18, counts: { listed: 0, stockConfirmed: 0, stockUnknown: 0, outOfStock: 0, notListed: 0, notChecked: 18 }, lines: [], warn: false, summary: "0/18 listed at LCSC/JLCPCB · 18 not checked: stock not looked up (mock run)" }
	assert.equal(readinessShort(mock), "18/18 at LCSC/JLCPCB · stock not checked")
	const some = { ...mock, counts: { ...mock.counts, listed: 15, notChecked: 2, notListed: 1 }, lines: [{ ref: "J3", status: "not listed" }] }
	assert.equal(readinessShort(some), "17/18 at LCSC/JLCPCB · 2 not checked · J3 not listed")
})
