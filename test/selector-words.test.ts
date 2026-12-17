// A tscircuit selector in words (src/timeline/selector-words.js), for the warnings a person reads (lead-5's order walk,
// 10 Dec 2026: "WARNING: .U6 > .VDDIO to .C9 > .pin1").
import assert from "node:assert/strict"
import test from "node:test"
import { catalogWords, hasCatalogPath, hasSelector, selectorWords, shownWords } from "../src/timeline/selector-words.js"
import { costLineText, costText } from "../src/timeline/cost-words.js"

test("a selector reads as a part and its pin; a net as its name; other text is left alone", () => {
	assert.equal(selectorWords(".U6 > .VDDIO to .C9 > .pin1"), "U6 pin VDDIO to C9 pin 1")
	assert.equal(selectorWords(".C29 > .pin2 to net.GND"), "C29 pin 2 to GND")
	assert.equal(selectorWords("WARNING: .U4 > .VCP to .C8 > .pin12: 5.33 mm"), "WARNING: U4 pin VCP to C8 pin 12: 5.33 mm")
	assert.equal(selectorWords(".Q7>.D to .J5 > .P"), "Q7 pin D to J5 pin P")
	for (const plain of ["U6 pin VDDIO to C9 pin 1", "rev 13. Shorten it in KiCad (move the capacitor).", "board/rev-14/board.kicad_pcb", "a 0.2 mm track > 0.15 mm", "network.json"]) assert.equal(selectorWords(plain), plain, plain)
	assert.equal(selectorWords(selectorWords(".U6 > .VDD")), "U6 pin VDD", "said twice is the same")
	assert.ok(hasSelector("x .U6 > .VDD y") && !hasSelector("U6 pin VDD") && !hasSelector("a > b"))
})

// A catalog file in words, for what a buyer reads (rover-1 walk, 10 Dec 2026: step 4 said "no shop link in
// catalog/mechanics.json").
test("a catalog file reads as 'the catalog'; other text is left alone", () => {
	assert.equal(catalogWords("no shop link in catalog/mechanics.json · buy at any shop: a castor"), "no shop in the catalog · buy at any shop: a castor")
	assert.equal(catalogWords("the input connector J1 has no current rating (ratedA) in catalog/parts.json: add the datasheet's figure"), "the input connector J1 has no current rating (ratedA) in the catalog: add the datasheet's figure")
	assert.equal(catalogWords("over the driver's 2 A continuous (catalog/parts.json): lower it"), "over the driver's 2 A continuous (the catalog): lower it")
	assert.equal(catalogWords("is in no catalog (catalog/learned/x.json)"), "is in no catalog (the catalog)")
	for (const plain of ["no shop in the catalog", "prices.json", "bom.csv and cpl.csv", "the catalog's listed prices"]) assert.equal(catalogWords(plain), plain, plain)
	assert.ok(hasCatalogPath("see catalog/parts.json") && !hasCatalogPath("the catalog"))
	assert.equal(shownWords("WARNING: .U6 > .VDDIO, catalog/parts.json"), "WARNING: U6 pin VDDIO, the catalog")
})

test("the card's words name no catalog file: a line's reason and the total's list", () => {
	const line = { item: "caster", mpn: "TENTE 40 mm", qty: 1, lineUsd: null, why: "unpriced: no shop link in catalog/mechanics.json" }
	assert.equal(costLineText(line as any), "caster ×1: unpriced, no shop in the catalog")
	const c = { lines: [line], verified: 0, listed: 0, estimated: 0, totalUsd: null }
	assert.ok(!hasCatalogPath(costText(c as any)), costText(c as any))
})
