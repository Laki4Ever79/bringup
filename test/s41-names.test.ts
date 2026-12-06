// Contract text in generated files (lead-6's S41, 3 Dec 2026): a part number or rail name with a line break left a SPICE
// "*" comment and became deck lines. The general cause is closed where the text enters (shapeError, so a contract read
// from disk too), each generator writes it as one line again, ngspice runs with nothing to write or reach, and a CSV cell
// never starts a formula.
import { test } from "node:test"
import assert from "node:assert/strict"
import { shapeError } from "../src/contract/contract.ts"
import { powerDeck, spiceComment } from "../src/codegen/spice.ts"
import { ngspiceArgs } from "../src/tools/spice.ts"
import { bomCsv, cplCsv, csvCell } from "../src/tools/fab.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"

const MARK = "X\nMARK one\n* Y"
const part = (over: Record<string, unknown> = {}) => ({ ref: "U1", role: "ldo", mpn: "RT9080-33GJ5", lcsc: "C841192", footprint: "sot23_5_dbv", pins: ["VIN"], ...over })
const rail = (over: Record<string, unknown> = {}) => ({ name: "3V3", voltageV: 3.3, regulatorMaxMa: 600, loadMa: 200, ...over })

test("the name-like fields refuse line breaks and control characters where they enter", () => {
	assert.equal(shapeError("parts", [part()]), null)
	assert.equal(shapeError("parts", [part({ mpn: "POLOLU-2843 (6V), rev.2" })]), null, "the catalog's own shapes pass")
	// An adopted KiCad project's library-qualified footprints (src/adopt/contract.ts writes f.lib).
	for (const footprint of ["Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", "Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical", "MyLib:ESP32-WROOM-32E", "lib:TTGO_TDisplay"]) assert.equal(shapeError("parts", [part({ footprint, mpn: footprint })]), null, footprint)
	for (const bad of [{ mpn: MARK }, { mpn: "A\u2028B" }, { mpn: "x".repeat(161) }, { footprint: "Lib:Name with space" }, { footprint: 'Lib:"q"' }, { footprint: "Lib:a\\b" }, { footprint: "Lib:`x`" }, { value: "10k\r\n.control" }, { footprint: "sot23\n.end" }, { lcsc: "C1\n" }, { nets: { VIN: "3V3\nMARK" } }, { nets: { "V\nIN": "3V3" } }])
		assert.match(shapeError("parts", [part(bad)]) ?? "", /part (mpn|nets)/, JSON.stringify(bad))
	assert.equal(shapeError("parts", [part({ lcsc: "" })]), null, "an empty LCSC number, as a real-model run wrote")
	assert.equal(shapeError("rails", [rail()]), null)
	for (const name of [MARK, "3V3 out", "", "a".repeat(33)]) assert.match(shapeError("rails", [rail({ name })]) ?? "", /rail name/, JSON.stringify(name))
	const conn = (kind: unknown) => [{ ref: "J1", kind, edge: "left", offsetMm: 1, widthMm: 9, heightMm: 3 }]
	assert.equal(shapeError("connectors", conn("battery")), null, "a kind real runs use")
	assert.match(shapeError("connectors", conn("usb-c\n.control")) ?? "", /connector kind/)
	assert.match(shapeError("test", { points: ["3V3", MARK], awakeMaxMa: 100, sleepMaxUa: 50 }) ?? "", /test must be/)
})

test("the SPICE deck writes contract and catalog text as one comment line and numbers only as finite numbers", () => {
	// Straight past the checks (a deck built from a snapshot nobody checked): still one line each.
	const s = { revision: 4, versions: {}, values: { rails: [rail({ name: MARK })] } } as unknown as ContractSnapshot
	const deck = powerDeck(s, { name: "usb", vinV: 5 }, { mpn: `LDO${MARK}\n.control\nshell id\n.endc`, iqUa: 2, dropoutMv: 250, dropoutAtMa: 300, source: "catalog" })
	const lines = deck.split("\n")
	assert.ok(!lines.includes("MARK one"), "the marker never becomes a line of its own")
	assert.ok(!lines.some((l) => /^\.(control|endc)|^shell/.test(l)), "no control section")
	for (const l of lines.filter((x) => x.includes("MARK"))) assert.match(l, /^\* /, "only inside comments")
	assert.equal(spiceComment("a\r\nb\u2028c\u0000d"), "a  b c d")
	assert.throws(() => powerDeck({ revision: 1, versions: {}, values: { rails: [rail({ voltageV: Number.NaN })] } } as unknown as ContractSnapshot, { name: "usb", vinV: 5 }), /finite number/)
})

test("ngspice runs with only its scratch folder, no network and no capabilities", () => {
	const args = ngspiceArgs("/tmp/bringup-spice-x", "1000:1000", "ngspice -b a.cir")
	assert.deepEqual(args.slice(args.indexOf("--network"), args.indexOf("--network") + 2), ["--network", "none"])
	assert.ok(args.includes("--cap-drop") && args[args.indexOf("--cap-drop") + 1] === "ALL")
	assert.ok(args.includes("no-new-privileges"))
	assert.deepEqual(args.filter((a, i) => args[i - 1] === "-v"), ["/tmp/bringup-spice-x:/w"], "one mount: the scratch folder")
})

test("a CSV cell never starts a formula when opened in a spreadsheet", () => {
	assert.equal(csvCell("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")")
	for (const c of ["+1", "-1", "@SUM(A1)", "\t=1", "\r=1"]) assert.equal(csvCell(c)[0], "'", JSON.stringify(c))
	assert.equal(csvCell("10k"), "10k")
	const bom = bomCsv([{ ref: "R1", mpn: "=1+1", footprint: "@x", lcsc: "+C1", value: undefined } as never])
	assert.doesNotMatch(bom.split("\n")[1], /(^|,)"[=+\-@]/)
	const cpl = cplCsv("Ref,Val,Package,PosX,PosY,Rot,Side\n=1+1,x,y,1,2,0,top\nR1,x,y,1,2,0,top\n")
	assert.match(cpl, /^"'=1\+1",/m)
	assert.match(cpl, /^R1,/m)
})

test("the refused-count before a rule change: counts per field, never a value or a path", async () => {
	const { mkdirSync, writeFileSync, symlinkSync } = await import("node:fs")
	const { join } = await import("node:path")
	const { tempDir } = await import("./helpers.ts")
	const { countRefused } = await import("../src/contract/refused-count.ts")
	const root = tempDir()
	mkdirSync(join(root, "acct", "run1", "contracts"), { recursive: true })
	writeFileSync(join(root, "acct", "run1", "contract.json"), JSON.stringify({ revision: 2, values: { parts: [part()], rails: [rail()] } }))
	writeFileSync(join(root, "acct", "run1", "contracts", "rev-1.json"), JSON.stringify({ revision: 1, values: { rails: [rail({ name: "SECRET\nNAME" })] } }))
	writeFileSync(join(root, "acct", "run1", "contracts", "rev-2.json"), "{not json")
	symlinkSync(join(root, "acct", "run1", "contract.json"), join(root, "acct", "contract.json"))
	const r = countRefused(root)
	assert.deepEqual({ files: r.files, unreadable: r.unreadable, refused: r.refused }, { files: 3, unreadable: 1, refused: 1 })
	assert.doesNotMatch(JSON.stringify(r), /SECRET|acct|run1/)
	assert.deepEqual(Object.keys(r.byField), ["rails: rail name must be letters, digits and _ + . - (at most 32), e.g. 3V3 or VBAT"])
})
