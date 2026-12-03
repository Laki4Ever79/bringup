// No contract or spec value becomes code in generated firmware (S37, S38): a small fixed sample of injection markers (a
// new line with a directive, a statement after a ;, quotes, comment terminators, control characters, text where a number
// belongs) put into names, ids, peers, connectors and numbers, then every generated file read back. Each marker must be
// refused (the generator throws) or sit inside a string or a comment of that file's language: never a line of its own,
// never code. The generators are called on copies of the fixtures, without the entry checks, so this holds on its own.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { prepareFirmware } from "../src/tools/firmware.ts"
import { dsdlFiles, linkHeader } from "../src/codegen/firmware.ts"
import { boardLinks } from "../src/system/derive.ts"
import { canSignals } from "../src/contract/links.ts"
import { testkitHeader } from "../src/contract/testkit.ts"
import type { BoardLink, ContractSnapshot } from "../src/contract/types.ts"
import type { SystemSpec } from "../src/system/spec.ts"
import { tempDir } from "./helpers.ts"
import { shapeError } from "../src/contract/contract.ts"
import { PIN_NAME } from "../src/contract/names.ts"
import { transformSync } from "esbuild"
import { circuitFromContract, emitCircuit, jsxAttr, JSX_PLAIN, placeCircuit, type CircuitPlacement } from "../src/codegen/circuit.ts"
import { chassisSpec } from "../src/tools/chassis.ts"
import { ROVER_BOARD } from "../src/inference/scripts.ts"
import { writeRosPackage } from "../src/ros/package.ts"
import { nav2Params, navigationLaunch } from "../src/ros/nav2.ts"
import { chassisSpecError } from "../src/ros/cli.ts"

const ROOT = join(import.meta.dirname, "..")

// The markers: inert text; every one carries "IJ" so it can be found again.
const TEXT_MARKERS = [
	'IJa\n#include "IJINC"\nIJLINE = 1\n', // a new line, a directive, a statement
	"IJa;IJCALL();int IJb", // a statement on the same line
	'IJa"); IJCALL(); ("', // a C string closed early
	'IJa"""\nIJCALL()\n"""', // a Python docstring closed early
	"IJa */ IJCALL(); /* \\", // a block comment closed, and a line continued
	"IJa\rIJCALL()\u2028IJLINE\u0085", // control characters that end a line somewhere
	"IJa\n- IJYAML: 1\n# IJ", // a YAML item
	"IJa ??/\nIJCALL();", // a trigraph backslash that would join the next line
	"IJa %s%n%x IJ", // printf conversions in a format string
	'IJa" IJX={IJCALL()} z="', // a JSX attribute ended by its quote, then an expression attribute
]
// Names an object lookup would find on Object.prototype (S37 review M2): plain names, written as names.
const PROTO_NAMES = ["constructor", "toString", "__proto__", "hasOwnProperty"]
const NUMBER_MARKERS = ['1\n#include "IJINC"\nIJLINE', "1;IJCALL()", "0x1F IJ"]

const EOL = /[\n\r\u2028\u2029\u0085]/
// C and C++ (and DSDL with # comments): what is left outside comments and string or character literals.
function codeOfC(t: string, hash = false): string {
	let out = ""
	for (let i = 0; i < t.length; ) {
		if (t.startsWith("//", i) || (hash && t[i] === "#")) {
			while (i < t.length && !EOL.test(t[i])) i++
			continue
		}
		if (t.startsWith("/*", i)) {
			const j = t.indexOf("*/", i + 2)
			i = j < 0 ? t.length : j + 2
			continue
		}
		if (t[i] === '"' || t[i] === "'") {
			const q = t[i++]
			while (i < t.length && t[i] !== q && !EOL.test(t[i])) i += t[i] === "\\" ? 2 : 1
			i++
			continue
		}
		out += t[i++]
	}
	return out
}
// Python: outside comments and strings (triple-quoted first).
function codeOfPython(t: string): string {
	let out = ""
	for (let i = 0; i < t.length; ) {
		if (t[i] === "#") {
			while (i < t.length && !EOL.test(t[i])) i++
			continue
		}
		const triple = t.startsWith('"""', i) ? '"""' : t.startsWith("'''", i) ? "'''" : null
		if (triple) {
			i += 3
			while (i < t.length && !t.startsWith(triple, i)) i += t[i] === "\\" ? 2 : 1
			i += 3
			continue
		}
		if (t[i] === '"' || t[i] === "'") {
			const q = t[i++]
			while (i < t.length && t[i] !== q && !EOL.test(t[i])) i += t[i] === "\\" ? 2 : 1
			i++
			continue
		}
		out += t[i++]
	}
	return out
}
// YAML: outside double-quoted scalars and # comments.
function codeOfYaml(t: string): string {
	return t
		.split(/\n/)
		.map((l) => l.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(^|\s)#.*$/, ""))
		.join("\n")
}
// A ;-commented settings file (grblHAL's settings.txt): outside the comments.
const codeOfSettings = (t: string) => t.split("\n").map((l) => l.replace(/;.*$/, "")).join("\n")

// Where a marker landed as code in this file, or null.
function markerAsCode(file: string, text: string): string | null {
	if (!text.includes("IJ")) return null
	if (/\.json$/.test(file)) {
		try {
			JSON.parse(text)
			return null
		} catch {
			return "not JSON any more"
		}
	}
	const code = /\.(h|hpp|c|cpp|cc|ino)$/.test(file) ? codeOfC(text) : /\.dsdl$/.test(file) ? codeOfC(text, true) : /\.py$/.test(file) ? codeOfPython(text) : /\.ya?ml$/.test(file) ? codeOfYaml(text) : /settings\.txt$/.test(file) ? codeOfSettings(text) : null
	// Prose (README, compliance.md): no line of its own starting with a marker.
	if (code === null) return text.split(EOL).find((l) => /^\s*(#include "IJINC"|IJLINE|IJCALL|- IJYAML)/.test(l)) ?? null
	// A directive line of its own, anywhere in the file (an escaped marker never starts a line).
	const directive = text.split(EOL).find((l) => /^\s*#\s*include\s*"IJINC"/.test(l))
	if (directive !== undefined) return directive
	// A printf format that took the marker's conversions as its own: %s, %n or %x not doubled.
	const fmt = /printf\("([^"\\]|\\.)*IJa (?<!%)%[snx]/.exec(text)
	if (fmt) return fmt[0]
	// Outside strings and comments: a call, a statement line or a YAML item of the marker's. A name the generator reduced
	// to letters, digits and _ (PIN_X_IJA_IJCALL___) is an identifier, not the marker's code.
	const m = /IJCALL\s*\(|(^|[\n\r\u2028\u2029\u0085])\s*(IJLINE|-\s*IJYAML)/.exec(code)
	return m ? code.slice(Math.max(0, m.index - 30), m.index + 40) : null
}

const walk = (d: string, out: string[] = []): string[] => {
	for (const e of readdirSync(d, { withFileTypes: true })) {
		const p = join(d, e.name)
		if (e.isDirectory()) walk(p, out)
		else out.push(p)
	}
	return out
}

// Sets the value at a path (keys and indexes) in a copy.
function withValue<T>(base: T, path: (string | number)[], value: unknown): T {
	const c = structuredClone(base) as Record<string | number, unknown>
	let at = c as Record<string | number, unknown>
	for (const k of path.slice(0, -1)) at = at[k] as Record<string | number, unknown>
	at[path[path.length - 1]] = value
	return c as T
}
const get = (o: unknown, path: (string | number)[]) => path.reduce<unknown>((x, k) => (x as Record<string | number, unknown> | undefined)?.[k], o)

// ---- link.h and the DSDL files, from each bundled link kind ----------------------------------------------------------

const spec = (f: string) => JSON.parse(readFileSync(join(ROOT, "briefs/systems", f), "utf8")) as SystemSpec
// A board's links with every link's pins assigned, so link.h writes its whole code (structs, CBOR, printf, sends).
function linkBoard(links: BoardLink[]): ContractSnapshot {
	const pins = links.flatMap((l) => (l.kind === "uart" ? [`${l.id}_TX`, `${l.id}_RX`] : l.kind === "can" ? [canSignals(l).tx, canSignals(l).rx] : ["I2C_SDA", "I2C_SCL"])).map((signal, i) => ({ signal, gpio: i + 2, partRef: "U1", partPin: `IO${i + 2}` }))
	return { revision: 3, versions: {} as ContractSnapshot["versions"], values: { links, pins, parts: [] } }
}
const LINK_PATHS: { path: (string | number)[]; number?: boolean }[] = [
	{ path: [0, "id"] },
	{ path: [0, "peer"] },
	{ path: [0, "connector"] },
	{ path: [0, "messages", 0, "name"] },
	{ path: [0, "messages", 0, "hash"] },
	{ path: [0, "messages", 0, "fields", 0, "name"] },
	{ path: [0, "messages", 0, "fields", 0, "type"] },
	{ path: [0, "baud"], number: true },
	{ path: [0, "can", "bus"] },
	{ path: [0, "can", "kbps"], number: true },
	{ path: [0, "can", "node"], number: true },
	{ path: [0, "i2c", "khz"], number: true },
	{ path: [0, "i2c", "address"], number: true },
	{ path: [0, "i2c", "peerAddress"], number: true },
]

test("link.h and the DSDL files: no marker in a link's names, ids, peer, connector or numbers becomes code", () => {
	const boards: [string, string][] = [["logger-beacon-uart.json", "logger"], ["logger-beacon-uart.json", "beacon"], ["logger-beacon-i2c.json", "logger"], ["logger-beacon-i2c.json", "beacon"], ["can-three.json", "hub"], ["can-three.json", "sensor-a"]]
	const found: string[] = []
	let generated = 0
	for (const [file, board] of boards) {
		const links = boardLinks(spec(file), board)
		// Every board's own link.h and DSDL, unchanged, are generated: what follows is about the markers alone.
		assert.doesNotThrow(() => linkHeader(linkBoard(links)), `${file} ${board}`)
		for (const { path, number } of LINK_PATHS) {
			if (get(links, path) === undefined) continue
			for (const marker of number ? NUMBER_MARKERS : TEXT_MARKERS) {
				const s = linkBoard(withValue(links, path, number ? marker : `${String(get(links, path))}${marker}`))
				let out: { name: string; text: string }[]
				try {
					out = [{ name: "link.h", text: linkHeader(s) }, ...dsdlFiles(s).map((f) => ({ name: f.path, text: f.text }))]
				} catch {
					continue // refused: nothing written
				}
				generated++
				for (const f of out) {
					const where = markerAsCode(f.name, f.text)
					if (where) found.push(`${file} ${board} ${path.join(".")} ${JSON.stringify(marker)} -> ${f.name}: ${JSON.stringify(where)}`)
				}
			}
		}
	}
	assert.deepEqual(found.slice(0, 10), [], `${found.length} markers became code`)
	assert.ok(generated > 0, "some marked links were generated (text kept in strings and comments)")
})

test("testkit.h: no marker in a pin's signal becomes code", () => {
	const base = JSON.parse(readFileSync(join(ROOT, "test/fixtures/can-logger.json"), "utf8")) as ContractSnapshot
	const found: string[] = []
	for (const marker of TEXT_MARKERS) {
		const s = structuredClone(base)
		s.values.pins = (s.values.pins ?? []).map((p) => ({ ...p, signal: `${p.signal}${marker}` }))
		s.values.parts = (s.values.parts ?? []).map((p) => (p.role === "mcu" ? p : { ...p, role: p.role === "sensor" ? "sensor" : "led" }))
		let text: string
		try {
			text = testkitHeader(s)
		} catch {
			continue
		}
		const where = markerAsCode("testkit.h", text)
		if (where) found.push(`${JSON.stringify(marker)}: ${JSON.stringify(where)}`)
	}
	assert.deepEqual(found, [])
})

// ---- prepareFirmware on copies of recorded contracts: every file it writes -----------------------------------------

const fixture = (f: string) => JSON.parse(readFileSync(join(ROOT, "test/fixtures", f), "utf8")) as ContractSnapshot
// The logger with Wi-Fi reporting, so connectivity.h and the reader's docstring carry the contract's words and numbers.
const logger = (() => {
	const c = fixture("can-logger.json")
	c.values.connectivity = { radio: "wifi", report: ["mqtt"], updates: "none", uploadPeriodS: 3600 } as never
	c.values.requirements = { ...c.values.requirements!, historyDays: 30, dutyCycle: { activeMs: 200, periodS: 300, sleepUa: 10 } }
	return c
})()
// The rover's UART link with a message, so its link.h carries names.
const rover = (() => {
	const c = fixture("rover-climate-main-rev17.json")
	const uart = boardLinks(spec("logger-beacon-uart.json"), "logger")[0]
	c.values.links = c.values.links!.map((l) => ({ ...l, messages: uart.messages }))
	return c
})()
const CASES: { name: string; contract: ContractSnapshot; paths: (string | number)[][]; numbers: (string | number)[][] }[] = [
	{
		name: "logger (pins.h, connectivity.h, link.h, reader, compliance)",
		contract: logger,
		paths: [["values", "pins", 0, "signal"], ["values", "links", 0, "id"], ["values", "links", 0, "peer"], ["values", "links", 0, "connector"], ["values", "links", 0, "messages", 0, "name"], ["values", "links", 0, "messages", 0, "fields", 0, "name"], ["values", "connectivity", "radio"], ["values", "connectivity", "report", 0]],
		numbers: [["revision"], ["values", "pins", 0, "gpio"], ["values", "requirements", "historyDays"], ["values", "requirements", "dutyCycle", "periodS"], ["values", "connectivity", "uploadPeriodS"], ["values", "links", 0, "can", "kbps"]],
	},
	{
		name: "rover (hw_pins.h, link.h)",
		contract: rover,
		paths: [["values", "pins", 0, "signal"], ["values", "links", 0, "id"], ["values", "links", 0, "peer"], ["values", "links", 0, "connector"], ["values", "links", 0, "messages", 0, "name"], ["values", "links", 0, "messages", 0, "fields", 0, "name"]],
		numbers: [["values", "pins", 0, "gpio"], ["values", "links", 0, "baud"]],
	},
	{
		name: "arm (arm.h)",
		contract: fixture("arm-mock-rev14.json"),
		paths: [["values", "arm", "joints", 0, "name"]],
		numbers: [["values", "armTargets", "repeats"], ["values", "arm", "joints", 0, "channel"], ["values", "arm", "railV"], ["values", "pins", 0, "gpio"]],
	},
	{
		name: "CNC on grblHAL (my_machine_map.h, settings.txt)",
		contract: fixture("cnc3-real-rev28.json"),
		paths: [["values", "cnc", "axes", 0, "name"], ["values", "pins", 0, "signal"]],
		numbers: [["values", "cnc", "axes", 0, "travelMm"], ["values", "cnc", "axes", 0, "driver", "microsteps"], ["values", "cncTargets", "rapidMmMin"], ["values", "pins", 0, "gpio"]],
	},
	{
		name: "CNC on FluidNC (config.yaml)",
		contract: fixture("cnc-81x66.json"),
		paths: [["values", "cnc", "axes", 0, "name"], ["values", "pins", 0, "signal"]],
		numbers: [["values", "cnc", "axes", 0, "travelMm"], ["values", "cnc", "axes", 0, "driver", "microsteps"], ["values", "cncTargets", "rapidMmMin"], ["values", "pins", 0, "gpio"]],
	},
]

for (const c of CASES)
	test(`prepareFirmware, ${c.name}: no marker in the contract becomes code in any file it writes`, async () => {
		const box = tempDir()
		let n = 0
		const prepared = async (s: ContractSnapshot): Promise<{ file: string; text: string }[] | null> => {
			const dir = join(box, `fw-${n++}`)
			mkdirSync(dir, { recursive: true })
			try {
				await prepareFirmware(ROOT, dir, s)
			} catch {
				return null
			}
			return walk(dir)
				.filter((f) => statSync(f).size < 4_000_000)
				.map((f) => ({ file: relative(dir, f), text: readFileSync(f, "utf8") }))
		}
		// The fixture itself prepares: a refusal below is the marker's, not the fixture's.
		assert.ok(await prepared(c.contract), "the unmarked fixture prepares")
		const found: string[] = []
		const tries = [...c.paths.flatMap((path) => TEXT_MARKERS.map((m) => ({ path, value: `${String(get(c.contract, path))}${m}` }))), ...c.numbers.flatMap((path) => NUMBER_MARKERS.map((m) => ({ path, value: m })))]
		for (const { path, value } of tries) {
			assert.notEqual(get(c.contract, path), undefined, `${path.join(".")} is in the fixture`)
			const files = await prepared(withValue(c.contract, path, value))
			for (const f of files ?? []) {
				const where = markerAsCode(f.file, f.text)
				if (where) found.push(`${path.join(".")} ${JSON.stringify(value)} -> ${f.file}: ${JSON.stringify(where)}`)
			}
		}
		assert.deepEqual(found.slice(0, 10), [], `${found.length} markers became code`)
	})

// ---- board.circuit.tsx: the board tools run it as TypeScript (S37 review I1, S39) ----------------------------------

// The quote breakout, built here at run time: a quote that would end a JSX string attribute, then an expression
// attribute that calls something, then a quote to reopen a string.
const Q = String.fromCharCode(34)
const BREAKOUT = `${Q} IJX={IJCALL()} z=${Q}`
// The TSX parsed by esbuild (this repo's TypeScript, 7.x, is the native compiler and has no JavaScript parser API), and
// printed back as plain JavaScript: every string esbuild prints is one escaped double-quoted literal, so what is left
// once they are taken out is the program's code. A marker must be there only inside a literal.
function tsxMarkerAsCode(tsx: string): string | null {
	let js: string
	try {
		js = transformSync(tsx, { loader: "tsx", jsx: "transform", jsxFactory: "h", jsxFragment: "F", format: "esm" }).code
	} catch (e) {
		return `doesn't parse: ${(e as Error).message.split("\n")[0]}`
	}
	const code = js.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/`(?:[^`\\]|\\.)*`/g, "``")
	const at = code.search(/IJ/)
	return at < 0 ? null : code.slice(Math.max(0, at - 40), at + 40)
}

test("board.circuit.tsx: a quote breakout in a ref, mpn, signal, partRef, connector ref or a number is refused or stays a string", () => {
	const base = fixture("can-logger.json")
	const pin = base.values.pins![0]
	const con = base.values.connectors![0]
	const part = base.values.parts!.find((p) => p.ref === pin.partRef) ?? base.values.parts![0]
	const iPart = base.values.parts!.indexOf(part)
	const cases: [string, ContractSnapshot][] = [
		["parts[].ref", withValue(withValue(base, ["values", "parts", iPart, "ref"], part.ref + BREAKOUT), ["values", "pins", 0, "partRef"], part.ref + BREAKOUT)],
		["parts[].mpn", withValue(base, ["values", "parts", iPart, "mpn"], part.mpn + BREAKOUT)],
		["pins[].signal", withValue(base, ["values", "pins", 0, "signal"], pin.signal + BREAKOUT)],
		["pins[].partRef", withValue(base, ["values", "pins", 0, "partRef"], pin.partRef + BREAKOUT)],
		["connectors[].ref", withValue(base, ["values", "connectors", 0, "ref"], con.ref + BREAKOUT)],
		["outline.widthMm as text", withValue(base, ["values", "outline", "widthMm"], `40mm${BREAKOUT}`)],
		...TEXT_MARKERS.map((m): [string, ContractSnapshot] => [`parts[].mpn ${JSON.stringify(m)}`, withValue(base, ["values", "parts", iPart, "mpn"], part.mpn + m)]),
	]
	assert.equal(tsxMarkerAsCode(circuitFromContract(base)), null, "the unmarked board parses")
	const found: string[] = []
	let refused = 0
	// The pure emit step (emitCircuit) with the fixture's placement computed once, and with none at all; and the whole
	// generator (circuitFromContract) on each marked contract.
	const placed = placeCircuit(base)
	const none: CircuitPlacement = { parts: [], antennaZone: null, testPoints: [], recoveryPads: [], bringupPads: [], recovery: false, debugPort: null }
	assert.equal(emitCircuit(base, placed), circuitFromContract(base), "emitCircuit with placeCircuit's placement is circuitFromContract")
	assert.equal(tsxMarkerAsCode(emitCircuit(base, none)), null, "the unplaced board parses")
	for (const [what, s] of cases)
		for (const [how, make] of [["placed once", () => emitCircuit(s, placed)], ["unplaced", () => emitCircuit(s, none)], ["whole", () => circuitFromContract(s)]] as const) {
			let tsx: string
			try {
				tsx = make()
			} catch {
				refused++
				continue
			}
			const where = tsxMarkerAsCode(tsx)
			if (where) found.push(`${what} (${how}): ${JSON.stringify(where)}`)
		}
	assert.deepEqual(found, [])
	assert.ok(refused >= 5, "the refs, the signal and the number are refused before anything is written")
})

test("board.circuit.tsx for the logger parses, and each attribute holds the contract's own value", () => {
	const s = fixture("can-logger.json")
	const tsx = circuitFromContract(s)
	assert.equal(tsxMarkerAsCode(tsx), null)
	const js = transformSync(tsx, { loader: "tsx", jsx: "transform", jsxFactory: "h", jsxFragment: "F", format: "esm" }).code
	for (const p of s.values.parts ?? []) assert.ok(js.includes(`name: ${JSON.stringify(p.ref)}`), `part ${p.ref}`)
	for (const p of s.values.pins ?? []) assert.ok(js.includes(`name: ${JSON.stringify(p.signal)}`), `net ${p.signal}`)
	for (const p of (s.values.parts ?? []).filter((x) => x.mpn)) assert.ok(js.includes(`manufacturerPartNumber: ${JSON.stringify(p.mpn)}`), `mpn ${p.mpn}`)
	assert.ok(js.includes(`width: "${s.values.outline!.widthMm}mm"`))
})

// ---- the ROS package (S37 review I2) -------------------------------------------------------------------------------

test("the ROS package: a revision that isn't a whole number, or a chassis spec with a marked word, writes nothing", () => {
	const spec = chassisSpec({ revision: 9, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as ContractSnapshot)!
	assert.equal(chassisSpecError(spec), null)
	const found: string[] = []
	for (const marker of NUMBER_MARKERS) {
		const dir = tempDir()
		try {
			writeRosPackage(dir, spec, { robot: "rover", revision: marker as unknown as number })
		} catch {
			continue
		}
		for (const f of walk(dir)) {
			const where = markerAsCode(f, readFileSync(f, "utf8")) ?? (/\.(xml|launch\.py)$/.test(f) && readFileSync(f, "utf8").includes("IJ") ? "marker in the file" : null)
			if (where) found.push(`${marker} -> ${relative(dir, f)}: ${where}`)
		}
	}
	for (const marker of NUMBER_MARKERS) {
		assert.throws(() => navigationLaunch("rover_bringup", { revision: marker as unknown as number }))
		assert.throws(() => nav2Params(spec, { revision: marker as unknown as number }))
	}
	assert.deepEqual(found, [])
	for (const marker of TEXT_MARKERS) {
		const s = structuredClone(spec)
		if (s.boards[0]) s.boards[0].name = `main${marker}`
		assert.match(chassisSpecError(s) ?? "", /not a plain word/, JSON.stringify(marker))
	}
})

test("link.h: a field named like an Object.prototype member is a plain name", () => {
	const links = boardLinks(spec("logger-beacon-uart.json"), "logger")
	for (const name of PROTO_NAMES) {
		const ls = withValue(links, [0, "messages", 0, "fields", 0, "name"], name)
		const h = linkHeader(linkBoard(ls))
		assert.ok(!/native code|function Object|\[object/.test(h), name)
		assert.match(h, new RegExp(`m\\.${name} = 0; // not a reading field`), name)
	}
})

test("jsxAttr: only a whole value of the allowlist is a quoted attribute; every other character makes it {\"…\"}, read back exactly", () => {
	const ALLOWED = new Set([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 _.+/>:,#()%-"])
	const chars = [...Array.from({ length: 0x300 }, (_, i) => String.fromCharCode(i)), "\u2028", "\u2029", "\ufeff", "\u202e", "\ud83d\ude00"]
	const read = (attr: string) => {
		const js = transformSync(`export default <a v=${attr} />`, { loader: "tsx", jsx: "transform", jsxFactory: "h", format: "esm" }).code
		// The JavaScript string literal esbuild printed, decoded (its escapes are JavaScript's, a superset of JSON's).
		const lit = /v: (["'`])((?:(?!\1)[^\\]|\\.)*)\1/.exec(js)![2]
		const one: Record<string, string> = { "0": "\0", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" }
		return lit.replace(/\\(x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|[\s\S])/g, (_, e: string) =>
			e[0] === "x" ? String.fromCharCode(parseInt(e.slice(1), 16)) : e[0] === "u" ? String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ""), 16)) : (one[e] ?? (e === "\n" ? "" : e)),
		)
	}
	for (const ch of chars) {
		for (const value of [ch, `U1${ch}`, `${ch}x`, `.U1 > .GPIO8${ch}`]) {
			const a = jsxAttr(value)
			if (ALLOWED.has(ch)) assert.equal(a, `"${value}"`, JSON.stringify(value))
			else assert.equal(a, `{${JSON.stringify(value)}}`, JSON.stringify(value))
			assert.equal(read(a), value, `${JSON.stringify(value)} reads back`)
		}
	}
	// Anchored at both ends: one character outside the list anywhere makes the whole value an expression.
	assert.ok(JSX_PLAIN.test(".U1 > .GPIO8") && !JSX_PLAIN.test('.U1 > .GPIO8"') && !JSX_PLAIN.test('"U1') && !JSX_PLAIN.test("U1\n"))
})

test("board.circuit.tsx: a pin name that would rewire a trace (a space, > or , in a port selector) is refused", () => {
	const base = fixture("can-logger.json")
	const pin = base.values.pins![0]
	const part = base.values.parts!.find((p) => p.ref === pin.partRef)!
	const iPart = base.values.parts!.indexOf(part)
	const other = base.values.parts!.find((p) => p !== part && p.pins.length)!
	// ".U2 > .SDA, .U3 > .GND": the selector would name another part's pin.
	for (const bad of [`${pin.partPin}, .${other.ref} > .${other.pins[0]}`, `${pin.partPin} > .X`, `${pin.partPin} `, `${pin.partPin}"`, ""]) {
		const viaPin = withValue(base, ["values", "pins", 0, "partPin"], bad)
		assert.throws(() => circuitFromContract(viaPin), /isn't a pin name|is not a pin name/, JSON.stringify(bad))
		assert.throws(() => emitCircuit(viaPin, placeCircuit(base)), /pin name/, JSON.stringify(bad))
		assert.match(shapeError("pins", viaPin.values.pins) ?? "", /partPin a pin name/, JSON.stringify(bad))
		const viaPart = withValue(base, ["values", "parts", iPart, "pins", 0], bad)
		assert.throws(() => circuitFromContract(viaPart), /pin names aren't pin names/, JSON.stringify(bad))
		assert.match(shapeError("parts", viaPart.values.parts) ?? "", /part pin names are/, JSON.stringify(bad))
	}
	// The names the designs use pass: an nRF52840's P0.13 and a connector's N/C.
	assert.ok(PIN_NAME.test("P0.13") && PIN_NAME.test("N/C") && PIN_NAME.test("GPIO8") && PIN_NAME.test("VIN+"))
})

test("a connector on no board edge is refused by its shape, and the placer names it instead of a TypeError", () => {
	const c = (edge: unknown) => [{ ref: "J1", kind: "usb-c", edge, offsetMm: 10, widthMm: 9, heightMm: 3.2 }]
	for (const edge of ["left", "right", "top", "bottom"]) assert.equal(shapeError("connectors", c(edge)), null, edge)
	for (const edge of ["middle", "", "LEFT", "left\n", "__proto__"]) assert.match(shapeError("connectors", c(edge)) ?? "", /connector edge must be one of/, JSON.stringify(edge))
	const s = { revision: 9, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as ContractSnapshot
	const first = s.values.connectors![0] as { edge: string }
	first.edge = "middle"
	assert.throws(() => placeCircuit(s), (e: Error) => !(e instanceof TypeError) && /on no board edge/.test(e.message))
	// Past the shape check (a contract that skipped it), an edge that isn't text is still named, not converted.
	for (const odd of [{ toString: "x" }, null, 7, ["top"]]) {
		const t = { revision: 9, versions: {} as never, values: JSON.parse(JSON.stringify(ROVER_BOARD)) } as ContractSnapshot
		Object.assign(t.values.connectors![0], { edge: odd })
		assert.throws(() => placeCircuit(t), (e: Error) => !(e instanceof TypeError) && /on no board edge/.test(e.message), JSON.stringify(odd))
	}
})
