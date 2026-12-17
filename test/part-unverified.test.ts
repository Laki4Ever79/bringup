// A catalog fact no maker document marks outright is a warning on any design that uses the part, never a hold (lead-2, 7 Dec
// 2026). The XT60's polarity: read from Amass's catalogue drawing and KiCad's footprint, not a marked pinout (lead-2, 8 Dec
// 2026: "polarity from the maker's catalogue drawing ...; check the moulded + before soldering").
import { test } from "node:test"
import assert from "node:assert/strict"
import { unsourcedBoughtChecks, unverifiedPartChecks } from "../src/contract/part-unverified.ts"
import { blocking } from "../src/contract/consistency.ts"

test("the XT60's polarity: a warning naming the part, the fact, where it comes from and its own check; a part without one gets none", () => {
	const v = unverifiedPartChecks([{ ref: "J1", mpn: "XT60PW-M", lcsc: "C98732" }, { ref: "U1", mpn: "ESP32-C3-MINI-1", lcsc: "C2838502" }])
	assert.equal(v.length, 1, "polarity only: the current rating is Amass's own")
	assert.equal(v[0].severity, "warn")
	assert.equal(v[0].message, "J1 XT60PW-M: its polarity is from the maker's catalogue drawing (+ on the right, seen from above with the opening facing away); check the moulded + before soldering")
	assert.deepEqual(blocking(v), [], "never holds the design")
})

// lead-2, 7 Dec 2026: an unsourced figure warns "by reusing the XT60 'unverified' field and the part-unverified warning,
// not a second mechanism ... only when a design actually uses that figure".
test("a bought part's unsourced figures: one warning per part the design lists, each field with its reason; sourced parts none", () => {
	const entries = [
		{ mpn: "SCREW", source: { threadMm: { where: "unsourced: standard dimension per ISO 4762, not read", unsourced: true }, lengthMm: { where: "unsourced: standard dimension per ISO 4762, not read", unsourced: true } } },
		{ mpn: "SERVO", source: { massG: { url: "https://example.com/s", where: "p. 1" } } },
	]
	const v = unsourcedBoughtChecks([{ item: "caster screw", mpn: "SCREW" }, { item: "caster screw", mpn: "SCREW" }, { item: "servo", mpn: "SERVO" }, { item: "x", mpn: "NOT-IN-CATALOG" }], entries)
	assert.equal(v.length, 1)
	assert.equal(v[0].message, "2 sizes of 1 screw or nut come only from the part's name or its ISO/DIN number, not read from a maker's page: check them on the parts before you rely on them. Details: SCREW (thread size, length)")
	assert.deepEqual(v[0].sources!.map((x) => `${x.mpn} ${x.field}`), ["SCREW threadMm", "SCREW lengthMm"])
	assert.deepEqual(blocking(v), [])
})

test("standard-only sizes fold into one line per design; a part open for its own reason keeps its own line", () => {
	const std = { where: "unsourced: standard dimension per ISO 261 (M4 coarse: pitch 0.7 mm), not read from the standard", unsourced: true }
	const entries = [
		{ mpn: "SCREW", source: { pitchMm: std } },
		{ mpn: "NUT", source: { heightMm: std, acrossFlatsMm: std } },
		{ mpn: "SERVO", source: { stallNm: { where: "unsourced: only a reseller's page gave it", unsourced: true } } },
	]
	const v = unsourcedBoughtChecks([{ item: "screw", mpn: "SCREW" }, { item: "nut", mpn: "NUT" }, { item: "servo", mpn: "SERVO" }], entries)
	assert.deepEqual(v.map((x) => x.message), [
		"servo SERVO: stall torque: unsourced (only a reseller's page gave it); check against the part or a maker's sheet before relying on it",
		"3 sizes of 2 screws and nuts come only from the part's name or its ISO/DIN number, not read from a maker's page: check them on the parts before you rely on them. Details: SCREW (thread pitch); NUT (height, width across flats)",
	])
	assert.equal(v[1].sources!.length, 3)
})

test("the XT60's ratings from Amass: 80 V from its sheet (a maker figure wins over TME's 500 V), 35 A from its catalogue and sheet (over TME's 30 A)", async () => {
	const { readFileSync } = await import("node:fs")
	const x = (JSON.parse(readFileSync(new URL("../catalog/parts.json", import.meta.url), "utf8")) as { mpn: string; ratedA?: number; ratedV?: number; source: Record<string, { where: string }> }[]).find((p) => p.mpn === "XT60PW-M")!
	assert.deepEqual([x.ratedA, x.ratedV], [35, 80])
	assert.match(x.source.ratedA.where, /p\. 17: XT60PW-M is item XT60PW-M30\.G\.Y, the XT60PW current rating 35A MAX/)
	assert.match(x.source.ratedV.where, /p\. 2, 3\. Technical Specifications: Rated Voltage 80V DC/)
})
