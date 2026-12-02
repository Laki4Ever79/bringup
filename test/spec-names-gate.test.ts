// Names and values that reach generated firmware are checked where they enter (S37, S38): a system spec's names and
// types in specErrors, a board contract's links in linksShapeError, a contract read from disk in checkedSnapshot, and a
// system started from Studio only with the person's yes on the machine, mock or real.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { specErrors, type SystemSpec } from "../src/system/spec.ts"
import { linksShapeError } from "../src/contract/links.ts"
import { boardLinks } from "../src/system/derive.ts"
import { checkedSnapshot, snapshotError } from "../src/contract/checked.ts"
import { continueSeed } from "../src/runner/continue.ts"
import { fromWire, handleCommand, type MachineReply } from "../src/connector/machine.ts"
import { approveHere, setSpend } from "../src/connector/spend.ts"
import type { RunProcessArgs } from "../src/runner/spawn-run.ts"
import { tempDir } from "./helpers.ts"

process.env.BRINGUP_RUN_PLANS = tempDir()

const UART = JSON.parse(readFileSync("briefs/systems/logger-beacon-uart.json", "utf8")) as SystemSpec
const CAN = JSON.parse(readFileSync("briefs/systems/can-three.json", "utf8")) as SystemSpec
const spec = (change: (s: any) => void, from: SystemSpec = UART): SystemSpec => {
	const s = structuredClone(from)
	change(s)
	return s
}

// A small fixed sample of what a name must never carry into C: a new line with a directive, a statement, a quote, a
// comment end, a control character.
const BAD_NAMES = ['a\n#include "x"', "a;f();int b", 'a"); f(); ("', "a*/b", "a\u0007b", "1a", "", "a".repeat(33)]

test("the spec check takes the bundled systems as they are", () => {
	for (const f of ["can-three", "logger-beacon-i2c", "logger-beacon-uart", "rover-climate", "rover-pi", "stm32-pair-uart"]) {
		const s = JSON.parse(readFileSync(`briefs/systems/${f}.json`, "utf8"))
		assert.deepEqual(specErrors(s).filter((e) => /identifier|board name|an id is|must be|is one of|is \{/.test(e)), [], f)
	}
})

test("the spec check refuses a message or field name that isn't a C identifier", () => {
	for (const bad of BAD_NAMES) {
		assert.ok(specErrors(spec((s) => (s.links[0].messages[0].name = bad))).some((e) => /message name is a C identifier/.test(e)), `message ${JSON.stringify(bad)}`)
		assert.ok(specErrors(spec((s) => (s.links[0].messages[0].fields[0].name = bad))).some((e) => /field name is a C identifier/.test(e)), `field ${JSON.stringify(bad)}`)
		assert.ok(specErrors(spec((s) => (s.links[0].messages[0].name = bad), CAN)).some((e) => /message name is a C identifier/.test(e)), `CAN message ${JSON.stringify(bad)}`)
	}
	// The refusal shows the name quoted, never its raw new line.
	for (const e of specErrors(spec((s) => (s.links[0].messages[0].name = BAD_NAMES[0])))) assert.ok(!e.includes("\n"), e)
})

test("the spec check refuses a board name, link id, peer or bus outside its rule, and a value of the wrong type", () => {
	const refused = (change: (s: any) => void, re: RegExp, from?: SystemSpec) => assert.ok(specErrors(spec(change, from)).some((e) => re.test(e)), re.source)
	refused((s) => { s.boards[1].name = 'beacon\n#include "x"'; s.links[0].b.board = s.boards[1].name }, /a board name is letters/)
	refused((s) => (s.links[0].id = 'L1\n#include "x"'), /an id is upper case/)
	refused((s) => (s.links[0].id = 7), /an id is upper case/)
	refused((s) => (s.links[0].a.board = "x;y"), /each end is \{board/)
	refused((s) => (s.links[0].a.edge = "middle"), /an edge is one of/)
	refused((s) => (s.links[0].baud = "115200\n#define X"), /baud must be a whole number/)
	refused((s) => (s.links[0].cable.lengthMm = "500"), /cable.lengthMm/)
	refused((s) => (s.links[0].messages[0].fields[0].type = "u8;"), /type is one of/)
	refused((s) => (s.links[0].messages[0].from = ["logger"]), /comes from a board's name/)
	refused((s) => (s.links[0].messages[0].fields.push({ ...s.links[0].messages[0].fields[0] })), /defined twice/)
	refused((s) => (s.links[0].can.bus = "B1\n#x"), /can is \{kbps\?, bus\?\}/, CAN)
	refused((s) => (s.links[0].can.kbps = "500"), /can is \{kbps\?, bus\?\}/, CAN)
	refused((s) => (s.links[0].power = { from: 3 }), /power is \{from/)
})

test("the board contract's link check refuses the same names and types, so a bad link is refused before any build", () => {
	const good = boardLinks(UART, "logger")
	assert.equal(linksShapeError(good), null)
	const goodCan = boardLinks(CAN, "hub")
	assert.equal(linksShapeError(goodCan), null)
	const with_ = (change: (l: any) => void, from = good) => {
		const ls = structuredClone(from) as any[]
		change(ls[0])
		return linksShapeError(ls)
	}
	for (const bad of BAD_NAMES) {
		assert.match(with_((l) => (l.messages[0].name = bad)) ?? "", /message name is a C identifier/, JSON.stringify(bad))
		assert.match(with_((l) => (l.messages[0].fields[0].name = bad)) ?? "", /fields are \{name: a C identifier/, JSON.stringify(bad))
		assert.match(with_((l) => (l.id = bad)) ?? "", /a link id is upper case/, JSON.stringify(bad))
		assert.match(with_((l) => (l.connector = bad)) ?? "", /connector is a part's ref/, JSON.stringify(bad))
	}
	assert.match(with_((l) => (l.peer = 'beacon\n#include "x"')) ?? "", /peer is a board's name/)
	assert.match(with_((l) => (l.baud = "115200")) ?? "", /UART link/)
	assert.match(with_((l) => (l.messages[0].hash = "zz\n")) ?? "", /hash is its definition's hex hash/)
	assert.match(with_((l) => (l.messages[0].dir = "both")) ?? "", /dir is "send" or "receive"/)
	assert.match(with_((l) => (l.can.bus = "B1;x"), goodCan) ?? "", /can.bus is named like a C identifier/)
	assert.match(with_((l) => (l.can.node = "1"), goodCan) ?? "", /can.node/)
	assert.ok(!(with_((l) => (l.peer = 'a\nb')) ?? "").includes("\n"), "the refusal never prints the raw name")
})

// A small, complete contract to write to a copied run folder.
const CONTRACT = { revision: 4, versions: { outline: 1, pins: 1 }, values: { outline: { widthMm: 40, heightMm: 30, thicknessMm: 1.6 }, pins: [{ signal: "STATUS_LED", gpio: 8, partRef: "U1", partPin: "IO8" }] } }

test("a contract read from disk goes through the full shape check: every field's type, a whole revision", () => {
	const dir = tempDir()
	const file = join(dir, "contract.json")
	writeFileSync(file, JSON.stringify(CONTRACT))
	assert.equal(checkedSnapshot(file).revision, 4)
	const wrong: [string, (c: any) => void, RegExp][] = [
		["a revision as text", (c) => (c.revision = '4\n#include "x"'), /revision is not a whole number/],
		["a pin's gpio as text", (c) => (c.values.pins[0].gpio = '8\n#include "x"'), /pins must be an array/],
		["a link peer with a new line", (c) => (c.values.links = [{ id: "L1", kind: "uart", peer: 'b\n#include "x"', connector: "J3", supply: "none", baud: 115200, txOn: "IO1" }]), /peer is a board's name/],
		["history days as text", (c) => (c.values.requirements = { summary: "x", peripherals: [], historyDays: "30\n#x" }), /historyDays/],
		["an unknown field", (c) => (c.values.firmware = "x"), /is not a contract field/],
		["no values", (c) => delete c.values, /no values/],
	]
	for (const [what, change, re] of wrong) {
		const c = structuredClone(CONTRACT) as any
		change(c)
		assert.match(snapshotError(c) ?? "", re, what)
		writeFileSync(file, JSON.stringify(c))
		assert.throws(() => checkedSnapshot(file), re, what)
	}
	writeFileSync(file, "{not json")
	assert.throws(() => checkedSnapshot(file), /is not a contract snapshot/)
})

test("continuing a run whose contract has a wrong type is refused, naming what is wrong", () => {
	const dir = tempDir()
	writeFileSync(join(dir, "brief.md"), "# Brief\n")
	const c = structuredClone(CONTRACT) as any
	c.values.pins[0].gpio = "8"
	writeFileSync(join(dir, "contract.json"), JSON.stringify(c))
	const seed = continueSeed(dir) as { error?: string }
	assert.match(seed.error ?? "", /pins must be an array/)
	writeFileSync(join(dir, "contract.json"), JSON.stringify(CONTRACT))
	assert.equal((continueSeed(dir) as { contract: { revision: number } }).contract.revision, 4)
})

// The Studio listener: a system start, mock or real, builds firmware from the spec on this machine, so it needs the yes.
const SPEC = { name: "arm", boards: [{ name: "base", brief: "briefs/base.md" }, { name: "joints", brief: "briefs/joints.md" }], links: [] }
const BRIEFS = { base: "# Brief: base\nA base.\n", joints: "# Brief: joints\nJoints.\n" }
function listener() {
	const calls: RunProcessArgs[] = []
	const replies: MachineReply[] = []
	const spendFile = join(tempDir(), "studio-spend.json")
	setSpend(spendFile, { realRuns: "allow", realPerDay: 100, asksPerDay: 100 })
	let finish: (code: number) => void = () => {}
	const ctx = { account: "acct-1", outRoot: tempDir(), launch: (a: RunProcessArgs) => (calls.push(a), { done: new Promise<{ code: number }>((ok) => (finish = (code) => ok({ code }))) }), env: {}, spendFile, reply: (r: MachineReply) => replies.push(r) }
	return { calls, replies, ctx, end: (code: number) => finish(code), send: (body: Record<string, unknown>) => handleCommand(fromWire({ id: `c${replies.length}`, kind: "system", account: "acct-1", body }), ctx) }
}

test("a mock system from Studio waits for the yes on this machine; a yes is for one system and one start", () => {
	const l = listener()
	l.send({ spec: SPEC, briefs: BRIEFS })
	const first = l.replies.at(-1) as { status: string; reason: string; needsYes?: { planId: string; command: string } }
	assert.equal(first.status, "refused")
	assert.match(first.reason, /waiting for your yes on this machine/)
	assert.match(first.needsYes!.command, new RegExp(`approve ${first.needsYes!.planId}`))
	assert.equal(l.calls.length, 0, "nothing built without the yes")
	// A yes for this plan doesn't start another system.
	approveHere(l.ctx.spendFile, first.needsYes!.planId)
	l.send({ spec: SPEC, briefs: { ...BRIEFS, joints: "# other\n" }, planId: first.needsYes!.planId })
	assert.equal(l.replies.at(-1)!.status, "refused")
	assert.equal(l.calls.length, 0)
	l.send({ spec: SPEC, briefs: BRIEFS, planId: first.needsYes!.planId })
	assert.equal(l.replies.at(-1)!.status, "started", JSON.stringify(l.replies.at(-1)))
	assert.equal(l.calls.length, 1)
	// The start used the yes up: the same plan again would wait for a new one.
	const spend = JSON.parse(readFileSync(l.ctx.spendFile, "utf8")) as { approved: { id: string }[] }
	assert.ok(!spend.approved.some((a) => a.id === first.needsYes!.planId), "the yes is gone")
	l.end(0)
})

test("the listener refuses a system whose names would reach link.h as code, before any plan or file", () => {
	const l = listener()
	const bad = { name: "x", boards: [{ name: "a", brief: "briefs/a.md" }, { name: "b", brief: "briefs/b.md" }], links: [{ id: "L1", kind: "uart", a: { board: "a" }, b: { board: "b" }, cable: { lengthMm: 200 }, messages: [{ name: 'reading {};\n#include "x"\nstruct y', from: "a", fields: [{ name: "t", type: "i16" }] }] }] }
	handleCommand(fromWire({ id: "p", kind: "plan", account: "acct-1", body: { system: bad, briefs: { a: "# a\n", b: "# b\n" } } }), l.ctx)
	const r = l.replies.at(-1) as { status: string; reason: string }
	assert.equal(r.status, "refused")
	assert.match(r.reason, /message name is a C identifier/)
	mkdirSync(l.ctx.outRoot, { recursive: true })
	l.send({ spec: bad, briefs: { a: "# a\n", b: "# b\n" } })
	assert.match((l.replies.at(-1) as { reason: string }).reason, /message name is a C identifier/)
	assert.equal(l.calls.length, 0)
})
