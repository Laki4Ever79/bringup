import { afterEach, test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { BringupState, emit, join as joinRuntime, startRuntime } from "../src/runtime.ts"
import { createBomWriter, type Bom } from "../src/agents/bom.ts"
import { createChangeDesk } from "../src/change-control.ts"
import { makeEvent } from "../src/events.ts"
import { LOGGER_DESIGN } from "../src/inference/scripts.ts"
import { tempDir, waitFor } from "./helpers.ts"
import { DEFAULT_RULES, type Library } from "../src/parts-library/library.ts"
import { fakeLcsc } from "./lcsc-fake.ts"

afterEach(() => new Promise((r) => setTimeout(r, 100)))

const root = resolve(import.meta.dirname, "..")

// Each part's LCSC page (jlcsearch is held, BRI-147 G3); calls gets the LCSC numbers asked.
function fakeFetch(prices: Record<string, { stock: number; price: number }>, calls: string[] = []): typeof fetch {
	const urls: string[] = []
	const f = fakeLcsc(prices, urls)
	return (async (input: string | URL | Request) => {
		const r = await f(input)
		calls.push(/(C\d+)\.html$/.exec(urls.at(-1)!)?.[1] ?? urls.at(-1)!)
		return r
	}) as typeof fetch
}

function setup(f: typeof fetch, live = true, library?: Library) {
	const state = new BringupState(tempDir())
	startRuntime(state, undefined, null)
	const desk = createChangeDesk()
	joinRuntime(desk)
	const writer = createBomWriter({ gentle: false, fetch: f, debounceMs: 20, root, live, ...(library ? { library } : {}) })
	joinRuntime(writer)
	const setParts = () => {
		const r = state.contract.propose({ field: "parts", value: LOGGER_DESIGN.parts, by: "parts", baseVersion: state.contract.version("parts") })
		if (r.status !== "applied") throw new Error(r.status)
		emit(makeEvent("contract.changed", desk.getId(), { field: "parts", version: r.version, revision: r.revision, by: "parts" }), desk.getId())
	}
	const path = join(state.outDir, "bom.json")
	const read = () => JSON.parse(readFileSync(path, "utf8")) as Bom
	return { state, desk, setParts, path, read, writer }
}

test("a parts change writes bom.json with live stock, prices and a total", async () => {
	const calls: string[] = []
	const prices = { C2838502: { stock: 22598, price: 3.05 }, C2909890: { stock: 16939, price: 1.75 }, C2286: { stock: 0, price: 0.01 } }
	const t = setup(fakeFetch(prices, calls))
	t.setParts()
	await waitFor(() => existsSync(t.path))
	const bom = t.read()
	assert.equal(bom.revision, 1)
	assert.deepEqual(bom.items.map((i) => i.ref), LOGGER_DESIGN.parts.map((p) => p.ref))
	const u1 = bom.items.find((i) => i.ref === "U1")!
	assert.deepEqual([u1.mpn, u1.lcsc, u1.role, u1.stock, u1.priceUsd, u1.inStock, u1.grounded], ["ESP32-C3-MINI-1", "C2838502", "mcu", 22598, 3.05, true, true])
	assert.equal(bom.items.find((i) => i.ref === "D1")!.inStock, false)
	assert.equal(bom.items.find((i) => i.ref === "U3")!.priceUsd, null, "not in the fake price table")
	// The total of the parts the fake table prices (the mock's LEDs share C2286), so mock design changes don't break it.
	const priced = LOGGER_DESIGN.parts.map((p) => prices[p.lcsc as keyof typeof prices]?.price ?? 0)
	assert.equal(bom.totalUsd, Math.round(priced.reduce((a, b) => a + b, 0) * 1e4) / 1e4)
})

test("a grounding finding marks its part ungrounded with the finding", async () => {
	const t = setup(fakeFetch({}))
	t.setParts()
	await waitFor(() => existsSync(t.path))
	t.state.groundingFindings = [{ partRef: "U2", kind: "pin-not-on-part", detail: "U2 lists pin SDA2, which catalog SHT40 does not have", source: "catalog" }]
	emit(makeEvent("grounding.checked", t.desk.getId(), { revision: 1, findings: t.state.groundingFindings }), t.desk.getId())
	await waitFor(() => t.read().items.find((i) => i.ref === "U2")!.grounded === false)
	const u2 = t.read().items.find((i) => i.ref === "U2")!
	assert.match(u2.finding!, /SDA2/)
	assert.equal(t.read().items.find((i) => i.ref === "U1")!.grounded, true)
})

test("offline: nulls and a null total, never a throw", async () => {
	const t = setup((async () => { throw new TypeError("fetch failed") }) as typeof fetch)
	t.setParts()
	await waitFor(() => existsSync(t.path))
	const bom = t.read()
	assert.equal(bom.totalUsd, null)
	assert.ok(bom.items.every((i) => i.stock === null && i.priceUsd === null && i.inStock === null))
})

test("a burst of changes is written once, debounced", async () => {
	const t = setup(fakeFetch({}))
	t.setParts()
	emit(makeEvent("grounding.checked", t.desk.getId(), { revision: 1, findings: [] }), t.desk.getId())
	emit(makeEvent("grounding.checked", t.desk.getId(), { revision: 1, findings: [] }), t.desk.getId())
	await waitFor(() => existsSync(t.path))
	await new Promise((r) => setTimeout(r, 100))
	assert.equal(t.writer.writes, 1, "three events, one write")
})

// --mock is the judges' keyless path: it must not wait on jlcsearch (1.5-2.6 s measured on 31 Oct) or need a network.
test("without live lookups the BOM makes no requests and says stock was not looked up", async () => {
	const calls: string[] = []
	const t = setup(fakeFetch({ C2838502: { stock: 5, price: 1 } }, calls), false)
	t.setParts()
	await waitFor(() => existsSync(t.path))
	const bom = t.read()
	assert.deepEqual(calls, [])
	assert.equal(bom.liveStock, false)
	assert.ok(bom.items.every((i) => i.stock === null && i.priceUsd === null))
	// Like the dashboard: how many lines LCSC lists, then that stock wasn't checked. "0/18 listed" read like a failure.
	const n = LOGGER_DESIGN.parts.length
	assert.equal(bom.readiness!.summary, `${n}/${n} at LCSC/JLCPCB · stock not checked (mock run)`)
	assert.equal(bom.readiness!.warn, false)
	// The design's own AHT20 is never its own alternative, and the SHT40 and SHTC3 are never offered: LCSC's pages for
	// them were gone on 8 Dec 2026 (catalog lcscCheck). With no other orderable sensor in the catalog, none is offered.
	const alts = bom.items.find((i) => i.role === "sensor")!.alternatives!.map((a) => a.mpn)
	for (const gone of ["AHT20", "SHTC3-TR-2.5KS", "SHT40-AD1B-R2"]) assert.ok(!alts.includes(gone), `${gone} offered: ${alts.join(", ")}`)
})

// A robot's bought mechanical parts sit in the same parts list (tools/robot-parts.ts), refreshed when the mechanics
// change; a mock run checks no shop.
test("a robot's mechanics put its motors, wheels, caster, battery and sensor in bom.json", async () => {
	const { ROVER_MECHANICS, ROVER_BOARD } = await import("../src/inference/scripts.ts")
	const t = setup(fakeFetch({}), false)
	// The fasteners come from the chassis, which needs the motion targets and the board's outline.
	for (const [field, value] of [["outline", ROVER_BOARD.outline], ["connectors", ROVER_BOARD.connectors], ["motion", ROVER_BOARD.motion], ["mechanics", ROVER_MECHANICS]] as const) {
		const r = t.state.contract.propose({ field, value: value as never, by: field === "mechanics" ? "mechanics" : "architect", baseVersion: t.state.contract.version(field) })
		if (r.status !== "applied") throw new Error(`${field}: ${r.status}`)
		emit(makeEvent("contract.changed", t.desk.getId(), { field, version: r.version, revision: r.revision, by: "architect" }), t.desk.getId())
	}
	await waitFor(() => existsSync(t.path))
	const bom = t.read()
	assert.deepEqual(bom.robot?.lines.map((l) => `${l.qty}× ${l.item}`), ["2× motor", "2× wheel", "1× caster", "1× battery", "1× distance sensor", "6× board screw", "4× sensor screw", "4× sensor nut", "1× sensor cable", "4× clamp screw"])
	assert.match(bom.robot?.summary ?? "", /not checked live \(mock run\)/)
	// The fasteners, counted from the chassis, and what the design doesn't fasten yet.
	assert.ok(bom.robot?.lines.some((l) => l.item === "board screw" && l.qty > 0))
	// The sensor is screwed to its bracket, the motors clamped and the battery strapped (16 Nov 2026).
	assert.ok(!bom.robot?.notes?.some((n) => /sensor bracket|printed cradle|battery/.test(n)), (bom.robot?.notes ?? []).join("\n"))
	// This contract's board has no motor plugs: no leads to list, and the notes say so.
	assert.ok(bom.robot?.notes?.some((n) => /2 of the motors have no 2-pin plug on the board/.test(n)), (bom.robot?.notes ?? []).join("\n"))
})

// A team library (src/parts-library) reaches the parts panel's swap suggestions: a banned part is never suggested, live
// or mock, and a part's own library alternates come first.
const teamLibrary = (preferred: { role: string; mpn: string; alternates?: string[] }[], banned: { mpn?: string; pattern?: string; why: string }[] = []): Library => ({ dir: "/lib", preferred: preferred.map((p) => ({ footprint: "x", pins: [], ...p })), banned, rules: { ...DEFAULT_RULES }, problems: [], commit: null, dirty: false })

for (const live of [false, true])
	test(`${live ? "live" : "mock"}: the BOM never suggests a banned part, and offers the library's alternates first`, async () => {
		const lib = teamLibrary([{ role: "resistor", mpn: "0402WGF1001TCE", alternates: ["0402WGF4701TCE"] }], [{ mpn: "SHTC3-TR-2.5KS", why: "recalled" }])
		const t = setup(fakeFetch({}), live, lib)
		t.setParts()
		await waitFor(() => existsSync(t.path))
		const bom = t.read()
		const all = bom.items.flatMap((i) => i.alternatives ?? []).map((a) => a.mpn)
		assert.ok(!all.includes("SHTC3-TR-2.5KS"), "the banned sensor is never offered")
		assert.equal(bom.items.find((i) => i.ref === "R1")!.alternatives![0].mpn, "0402WGF4701TCE")
		// Every alternative from the library is marked (a reader's copy drops them; Studio's reader filter): R1's team
		// alternate, and the team's preferred resistor offered for the other resistors; the rest aren't.
		assert.equal(bom.libraryMarked, true)
		assert.equal(bom.items.find((i) => i.ref === "R1")!.alternatives![0].fromLibrary, true)
		const others = bom.items.filter((i) => i.role === "resistor" && i.mpn !== "0402WGF1001TCE").flatMap((i) => i.alternatives ?? [])
		assert.ok(others.some((a) => a.mpn === "0402WGF1001TCE" && a.fromLibrary === true), "the team's preferred part is marked")
		assert.ok(bom.items.flatMap((i) => i.alternatives ?? []).filter((a) => a.mpn !== "0402WGF1001TCE" && a.mpn !== "0402WGF4701TCE").every((a) => a.fromLibrary === undefined))
		// What a reader gets from this bom.json is tested privately: test/studio-reader-bom.test.ts.
	})

test("without a library the BOM marks nothing", async () => {
	const t = setup(fakeFetch({}), false)
	t.setParts()
	await waitFor(() => existsSync(t.path))
	const bom = t.read()
	assert.equal(bom.libraryMarked, undefined)
	assert.ok(bom.items.flatMap((i) => i.alternatives ?? []).every((a) => a.fromLibrary === undefined))
})
