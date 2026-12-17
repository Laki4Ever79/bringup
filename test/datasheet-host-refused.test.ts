// lead-2, 8 Dec 2026: datasheet.lcsc.com answered its robots.txt with a bot-check page. If that holds, the host is
// unreadable; "a run must NEVER fail or stall because this host refuses". Offline, with the refusal mocked:
// - the datasheet store returns an error (no throw), having asked only robots.txt; a copy read before is still used;
// - the learner falls back to the maker's own link, else reports the part unavailable with its reason;
// - citations of that host (the arm's TVS table, catalog sources) are data: choosing parts and pricing read nothing.
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Budget, BudgetedReader } from "../src/learn/budget.ts"
import { createDocStore } from "../src/learn/docs.ts"
import type { Distributor } from "../src/learn/distributors.ts"
import { learnPart, type LearnDeps } from "../src/learn/learner.ts"
import type { Fact, PartNeed } from "../src/learn/types.ts"
import { INPUT_TVS_SERIES, pickInputTvs } from "../src/arm/tvs.ts"
import { loadCatalog } from "../src/tools/parts-search.ts"
import { priceDesign } from "../src/tools/cost.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { fakeReader } from "./fixtures/learn/reader.ts"
import { PACE_MS } from "../src/tools/robots.ts"

const ROOT = resolve(import.meta.dirname, "..")
const HOST = "datasheet.lcsc.com"
const SHEET = `https://${HOST}/lcsc/brg-amp1.pdf`
const PDF = readFileSync(join(ROOT, "examples/learn/brg-amp1.pdf"))
// "Never stalls": no wait as long as one polite pace between two reads of a host (robots.ts), the shortest a stall here
// could be; the work itself takes milliseconds. A named bound, not a guess at the machine's speed (lead-2, 9 Dec 2026).
const QUICK_MS = PACE_MS

// The host as it answered on 8 Dec 2026: an HTML bot-check page for robots.txt (and for anything else).
function refusing() {
	const calls: string[] = []
	const f = (async (input: string | URL | Request) => {
		const url = String(input instanceof Request ? input.url : input)
		calls.push(url)
		if (url.includes(HOST)) return new Response("<html><title>Just a moment…</title>Checking your browser</html>", { status: 200, headers: { "content-type": "text/html" } })
		if (url.endsWith("/brg-amp1.pdf")) return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } })
		return new Response("not found", { status: 404 })
	}) as typeof fetch
	return { f, calls }
}
const tmpRoot = () => {
	const root = mkdtempSync(join(tmpdir(), "ds-refused-"))
	mkdirSync(join(root, "catalog"), { recursive: true })
	cpSync(join(ROOT, "catalog/kinds"), join(root, "catalog/kinds"), { recursive: true })
	return root
}
const timed = async <T>(p: Promise<T>): Promise<T> => {
	const t0 = Date.now()
	const r = await p
	assert.ok(Date.now() - t0 < QUICK_MS, `took ${Date.now() - t0} ms`)
	return r
}

test("the datasheet store: a refusing host gives an error, not a throw or a wait, after robots.txt only", async () => {
	const { f, calls } = refusing()
	const store = createDocStore(tmpRoot(), f, { gentle: true, sleep: async () => {} })
	const d = await timed(store.fetch(SHEET, "datasheet"))
	assert.ok("error" in d, JSON.stringify(d))
	assert.match(d.error, /not fetched/)
	assert.deepEqual(calls, [`https://${HOST}/robots.txt`])
})

test("the datasheet store: a copy read before the host refused is still used, with no request", async () => {
	const root = tmpRoot()
	const allowing = (async (input: string | URL | Request) =>
		String(input).endsWith("/robots.txt") ? new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } }) : new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch
	const first = await createDocStore(root, allowing, { gentle: true, sleep: async () => {} }).fetch(SHEET, "datasheet")
	assert.ok(!("error" in first), JSON.stringify(first))
	const { f, calls } = refusing()
	const again = await timed(createDocStore(root, f, { gentle: true, sleep: async () => {} }).fetch(SHEET, "datasheet"))
	assert.ok(!("error" in again) && again.sha256 === first.sha256)
	assert.deepEqual(calls, [])
})

const AMP: PartNeed = { id: "n1", role: "amplifier", kind: "amplifier", requirements: "I2S class-D, 3 W into 4 ohm" }
const FOOTPRINT: Fact = { field: "footprint", value: "easyeda:C999001", status: "datasheet", critical: true, check: "pad-count" }
const row = (y: number): [number, number, number, number] => [0.4, (y - 12) / 792, 0.4, 20 / 792]
const line = (y: number): [number, number, number, number] => [0.05, (y - 14) / 792, 0.9, 24 / 792]
const SCRIPT = {
	first: {
		1: { supplyRange: { value: [2.5, 5.5], unit: "V", region: row(140) }, supplyMaxV: { value: 6, unit: "V", region: row(160) }, minLoadOhm: { value: 4, unit: "Ω", region: row(180) }, outputPowerW: { value: 3.2, unit: "W", region: row(200) }, interface: { value: "I2S", region: row(240) } },
		2: { pins: { value: "1 SD, 2 GAIN, 3 DIN, 4 BCLK, 5 LRCLK, 6 GND, 7 VDD, 8 OUTP, 9 OUTN, 10 GND", region: line(90) }, outline: { value: [3, 3], unit: "mm", region: line(130) }, height: { value: 0.75, unit: "mm", region: line(130) } },
	},
}
function learner(makerLink: string | null) {
	const root = tmpRoot()
	const { f, calls } = refusing()
	const budget = new Budget(2)
	const dist: Distributor = { name: "lcsc", lookup: async (mpn) => ({ distributor: "lcsc", mpn, sku: "C999001", stock: 500, priceUsd: 0.4, assemblerStocked: true, datasheetUrl: SHEET, package: "QFN-10" }) }
	const deps: LearnDeps = {
		root,
		store: createDocStore(root, f, { gentle: true, sleep: async () => {} }),
		reader: new BudgetedReader(fakeReader(SCRIPT, 0.002).reader, budget),
		budget,
		distributors: [dist],
		webFind: async (mpn) => (makerLink ? { distributor: "manufacturer", mpn, stock: null, priceUsd: null, assemblerStocked: false, datasheetUrl: makerLink } : null),
		footprint: async () => FOOTPRINT,
		propose: async () => ["BRG-AMP1"],
		log: () => {},
	}
	return { deps, calls }
}

test("the learner: the distributor's sheet on the refusing host is skipped; the maker's own link is read instead", async () => {
	const { deps, calls } = learner("https://maker.example/brg-amp1.pdf")
	const r = await timed(learnPart(AMP, deps))
	assert.equal(r.status, "learned", JSON.stringify(r))
	assert.ok(!calls.some((c) => c.includes(HOST) && !c.endsWith("/robots.txt")), calls.join("\n"))
})

test("the learner: with no other link, the part is unavailable with its reason; nothing throws", async () => {
	const { deps } = learner(null)
	const r = await timed(learnPart(AMP, deps))
	assert.equal(r.status, "unavailable")
	if (r.status === "unavailable") assert.match(r.reasons[0].reason, /no datasheet found/)
})

test("citations of the host are data: choosing the arm's TVS, loading the catalog and pricing the rover read nothing", async () => {
	assert.ok(INPUT_TVS_SERIES.some((t) => t.source.url.includes(HOST)), "the TVS table cites the host")
	assert.ok(readFileSync(join(ROOT, "catalog/parts.json"), "utf8").includes(HOST), "the catalog cites the host")
	const real = globalThis.fetch
	const calls: string[] = []
	globalThis.fetch = (async (input: string | URL | Request) => {
		calls.push(String(input))
		throw new Error("offline")
	}) as typeof fetch
	try {
		assert.ok(pickInputTvs(19))
		assert.ok(loadCatalog(ROOT).length > 0)
		const snap: ContractSnapshot = { revision: 1, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) }
		assert.ok(await timed(priceDesign(snap, { live: false })))
	} finally {
		globalThis.fetch = real
	}
	assert.deepEqual(calls, [])
})
