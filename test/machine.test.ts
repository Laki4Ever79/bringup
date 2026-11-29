// The machine listener's commands (src/connector/machine.ts; the joint spec 2026-11-28-studio-agentic-editing-design):
// one reply per command, every refusal said, a continue seeded from its parent with parent.json, one run at a time, a real
// run only on this machine's own plan for exactly that change, the lock, and the listener over a fake Studio.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fromWire, handleCommand, releaseListenerLock, startMachineListener, takeListenerLock, type MachineCommand, type MachineReply } from "../src/connector/machine.ts"
import type { RunProcessArgs } from "../src/runner/spawn-run.ts"
import { tempDir } from "./helpers.ts"

process.env.BRINGUP_RUN_PLANS = tempDir()

function outRoot(): string {
	const root = tempDir()
	const run = join(root, "rover-1")
	mkdirSync(join(run, "contracts"), { recursive: true })
	writeFileSync(join(run, "brief.md"), "# Brief: indoor rover\nA small rover.\n")
	writeFileSync(join(run, "contract.json"), JSON.stringify({ revision: 3, versions: {}, values: { outline: { widthMm: 46, heightMm: 30 } } }))
	writeFileSync(join(run, "contracts", "rev-2.json"), JSON.stringify({ revision: 2, versions: {}, values: { outline: { widthMm: 46, heightMm: 30 } } }))
	return root
}

// A launcher that records its args and ends when told.
function fakeLaunch() {
	const calls: RunProcessArgs[] = []
	let finish: (code: number) => void = () => {}
	return { calls, end: (code: number) => finish(code), launch: (a: RunProcessArgs) => (calls.push(a), { done: new Promise<{ code: number }>((ok) => (finish = (code) => ok({ code }))) }) }
}

const ctxOf = (root: string, launch: ReturnType<typeof fakeLaunch>["launch"], replies: MachineReply[], env: Record<string, string | undefined> = {}) => ({ account: "acct-1", outRoot: root, launch, env, reply: (r: MachineReply) => replies.push(r) })
const tick = () => new Promise((r) => setTimeout(r, 10))

test("continue: a new run seeded from the parent's revision, the text its first change, parent.json; ended comes back", async () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	handleCommand({ id: "c1", kind: "continue", account: "acct-1", runId: "rover-1", rev: 2, text: "make it 2 cm narrower" }, ctxOf(root, f.launch, replies))
	assert.equal(replies[0].status, "started")
	const started = replies[0] as Extract<MachineReply, { status: "started" }>
	assert.deepEqual([started.parentRunId, started.parentRevision], ["rover-1", 2])
	const a = f.calls[0]
	assert.equal(a.briefPath, "continue")
	assert.equal(a.mock, true)
	assert.deepEqual(a.extraArgs, ["--from", join(root, "rover-1"), "--rev", "2", "--change", "make it 2 cm narrower"])
	assert.deepEqual(JSON.parse(readFileSync(join(a.outDir, "parent.json"), "utf8")), { runId: "rover-1", revision: 2, request: "make it 2 cm narrower" })
	// Busy until it ends.
	handleCommand({ id: "c2", kind: "new", account: "acct-1", brief: "a BLE temperature logger" }, ctxOf(root, f.launch, replies))
	assert.match((replies[1] as { reason: string }).reason, /^busy: run .+ is still running/)
	f.end(0)
	await tick()
	assert.deepEqual(replies[2], { commandId: "c1", status: "ended", runId: started.runId, settled: true, code: 0 })
	// Free again: a new design from a sentence, its brief written into the new run.
	handleCommand({ id: "c3", kind: "new", account: "acct-1", brief: "a BLE temperature logger" }, ctxOf(root, f.launch, replies))
	assert.equal(replies[3].status, "started")
	assert.equal(readFileSync(f.calls[1].briefPath, "utf8"), "a BLE temperature logger\n")
	f.end(2)
	await tick()
	assert.equal((replies[4] as { settled: boolean }).settled, false)
})

test("refusals: another account, a path for a run id, a run not here, a missing revision, empty or too long", () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	const say = (c: MachineCommand) => (handleCommand(c, ctxOf(root, f.launch, replies)), (replies.at(-1) as { reason?: string }).reason ?? "")
	assert.match(say({ id: "r1", kind: "new", account: "someone-else", brief: "x" }), /logged in as acct-1/)
	assert.match(say({ id: "r2", kind: "continue", account: "acct-1", runId: "../etc", text: "x" }), /isn't a run id/)
	assert.match(say({ id: "r3", kind: "continue", account: "acct-1", runId: "gone-run", text: "x" }), /isn't on this machine/)
	assert.match(say({ id: "r4", kind: "continue", account: "acct-1", runId: "rover-1", rev: 9, text: "x" }), /has no revision 9/)
	assert.match(say({ id: "r5", kind: "continue", account: "acct-1", runId: "rover-1", text: "  " }), /change request is empty/)
	assert.match(say({ id: "r6", kind: "new", account: "acct-1", brief: "x".repeat(20_001) }), /brief is over 20000 characters/)
	assert.equal(f.calls.length, 0, "nothing started")
	assert.ok(replies.every((r) => r.status === "refused"))
})

test("a real run: planned here, started only on that plan for exactly that change, with a provider", async () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	const env = { OPENAI_API_KEY: "sk-test" }
	handleCommand({ id: "p1", kind: "plan", account: "acct-1", for: "continue", runId: "rover-1", text: "make it 2 cm narrower" }, ctxOf(root, f.launch, replies, env))
	const planned = replies[0] as Extract<MachineReply, { status: "planned" }>
	assert.equal(planned.status, "planned")
	assert.match(planned.plan, /^Plan rp-/)
	// The plan is for that change: another change, or no plan, is refused.
	handleCommand({ id: "s0", kind: "continue", account: "acct-1", runId: "rover-1", text: "make it 3 cm narrower", mock: false, planId: planned.planId }, ctxOf(root, f.launch, replies, env))
	assert.match((replies[1] as { reason: string }).reason, /plan this machine made for exactly this change/)
	handleCommand({ id: "s1", kind: "new", account: "acct-1", brief: "x", mock: false }, ctxOf(root, f.launch, replies, env))
	assert.match((replies[2] as { reason: string }).reason, /plan this machine made/)
	// No provider: refused, whatever the plan.
	handleCommand({ id: "s2", kind: "continue", account: "acct-1", runId: "rover-1", text: "make it 2 cm narrower", mock: false, planId: planned.planId }, ctxOf(root, f.launch, replies, {}))
	assert.match((replies[3] as { reason: string }).reason, /no real-model provider on this machine/)
	assert.equal(f.calls.length, 0)
	// The right plan: started, real, with the approval the run inherits.
	handleCommand({ id: "s3", kind: "continue", account: "acct-1", runId: "rover-1", text: "make it 2 cm narrower", mock: false, planId: planned.planId }, ctxOf(root, f.launch, replies, env))
	assert.equal(replies[4].status, "started")
	assert.equal(f.calls[0].mock, false)
	assert.deepEqual(f.calls[0].env, { BRINGUP_PLAN_APPROVED: planned.planId })
	f.end(0)
	await tick()
})

test("one listener per machine: the lock, taken over when its process is gone", () => {
	const home = tempDir()
	assert.ok(takeListenerLock(home, process.pid))
	assert.equal(takeListenerLock(home, 999_999_1), false, "a second process doesn't listen while the first is alive")
	releaseListenerLock(home, process.pid)
	writeFileSync(join(home, "studio-listener.lock"), "999999999")
	assert.ok(takeListenerLock(home, process.pid), "a stale lock is taken over")
	releaseListenerLock(home, process.pid)
	assert.ok(!existsSync(join(home, "studio-listener.lock")))
})

test("the listener over a fake Studio: polls with its token, runs each command once, posts the replies", async () => {
	const root = outRoot()
	const home = tempDir()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	let polls = 0
	const server = createServer((req, res) => {
		if (req.headers.authorization !== "Bearer tok") return void res.writeHead(401).end()
		if (req.url?.startsWith("/api/connector/machine/commands")) {
			polls++
			// The same command twice (a retry on Studio's side): run once.
			// Studio's wire format: the fields under body.
			const c = { id: "m1", kind: "continue", account: "acct-1", body: { runId: "rover-1", revision: 2, text: "make it 2 cm narrower" } }
			return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ commands: polls <= 2 ? [c] : [] }))
		}
		let body = ""
		req.on("data", (d) => (body += d))
		req.on("end", () => (replies.push(JSON.parse(body)), res.writeHead(200).end("{}")))
	})
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
	const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
	const l = startMachineListener({ url, token: "tok", account: "acct-1", home, outRoot: root, launch: f.launch, intervalMs: 20 })!
	assert.ok(l)
	assert.equal(startMachineListener({ url, token: "tok", account: "acct-1", home, outRoot: root, launch: f.launch }), null, "a second listener doesn't start")
	for (let i = 0; i < 100 && replies.length < 1; i++) await new Promise((r) => setTimeout(r, 20))
	f.end(0)
	for (let i = 0; i < 100 && replies.length < 2; i++) await new Promise((r) => setTimeout(r, 20))
	await l.stop()
	server.closeAllConnections()
	server.close()
	assert.equal(f.calls.length, 1, "the repeated command ran once")
	assert.deepEqual(replies.map((r) => (r as unknown as { state: string }).state), ["started", "ended"])
	assert.equal((replies[0] as unknown as { id: string }).id, "m1")
	assert.deepEqual(f.calls[0].extraArgs?.slice(2, 4), ["--rev", "2"])
	assert.deepEqual(JSON.parse(readFileSync(join(home, "studio-commands.json"), "utf8")).last, "m1")
	assert.ok(!existsSync(join(home, "studio-listener.lock")), "the lock goes with the listener")
})

// A system from Studio's plan page (lead-5, 29 Nov 2026: "this dashboard can't start runs" on a forked arm's Build).
const ARM_SPEC = { name: "arm", boards: [{ name: "base", brief: "briefs/base.md" }, { name: "joints", brief: "briefs/joints.md" }], links: [] }
const ARM_BRIEFS = { base: "# Brief: arm base\nA base board.\n", joints: "# Brief: arm joints\nThe joints.\n" }

test("system: spec.json and its boards' briefs written into a new run, started as the hub starts one; ended comes back", async () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	handleCommand(fromWire({ id: "s1", kind: "system", account: "acct-1", body: { spec: ARM_SPEC, briefs: ARM_BRIEFS } }), ctxOf(root, f.launch, replies))
	assert.equal(replies[0].status, "started", JSON.stringify(replies[0]))
	const runId = (replies[0] as { runId: string }).runId
	assert.match(runId, /^system-/)
	const a = f.calls[0]
	assert.equal(a.briefPath, "system")
	assert.equal(a.outDir, join(root, runId))
	assert.deepEqual(a.extraArgs, [join(a.outDir, "spec.json"), "--stay", "--mock", "--no-hardware", "--no-review"])
	assert.deepEqual(JSON.parse(readFileSync(join(a.outDir, "spec.json"), "utf8")), ARM_SPEC)
	assert.equal(readFileSync(join(a.outDir, "briefs", "base.md"), "utf8"), ARM_BRIEFS.base)
	assert.equal(readFileSync(join(a.outDir, "briefs", "joints.md"), "utf8"), ARM_BRIEFS.joints)
	f.end(0)
	await tick()
	assert.deepEqual(replies[1], { commandId: "s1", status: "ended", runId, settled: true, code: 0 })
})

test("system: every refusal said: no boards, a bad spec, a brief path out of the folder, a missing brief, an unknown run, over the cap", () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	const send = (body: Record<string, unknown>) => handleCommand(fromWire({ id: "x", kind: "system", account: "acct-1", body }), ctxOf(root, f.launch, replies))
	send({ spec: { name: "x", boards: [] } })
	send({ spec: { name: "x", boards: [{ name: "a" }] } })
	send({ spec: { name: "x", boards: [{ name: "a", brief: "../../etc/passwd.md" }] }, briefs: { a: "x" } })
	send({ spec: { name: "x", boards: [{ name: "a", brief: "briefs/a.md" }] } })
	send({ spec: { name: "x", boards: [{ name: "a", run: "nope" }] } })
	send({ spec: { name: "x", boards: [{ name: "a", brief: "briefs/a.md" }], pad: "y".repeat(200_001) }, briefs: { a: "x" } })
	const why = replies.map((r) => (r as { reason: string }).reason)
	assert.equal(f.calls.length, 0, "nothing started")
	assert.match(why[0], /no boards/)
	assert.match(why[1], /can't be used: board a: give a brief/)
	assert.match(why[2], /must be a \.md file in the run's folder/)
	assert.match(why[3], /the brief of board a is empty/)
	assert.match(why[4], /run nope isn't on this machine/)
	assert.match(why[5], /over 200000 characters/)
})

test("system, real: the plan is made here for the spec and its briefs; the start needs that plan, not one for other briefs", () => {
	const root = outRoot()
	const f = fakeLaunch()
	const replies: MachineReply[] = []
	const env = { OPENAI_API_KEY: "sk-test" }
	handleCommand(fromWire({ id: "p1", kind: "plan", account: "acct-1", body: { system: ARM_SPEC, briefs: ARM_BRIEFS } }), ctxOf(root, f.launch, replies, env))
	assert.equal(replies[0].status, "planned", JSON.stringify(replies[0]))
	const planId = (replies[0] as { planId: string }).planId
	// Another brief for the same spec: not this plan's subject.
	handleCommand(fromWire({ id: "s2", kind: "system", account: "acct-1", body: { spec: ARM_SPEC, briefs: { ...ARM_BRIEFS, joints: "# other\n" }, mock: false, planId } }), ctxOf(root, f.launch, replies, env))
	assert.match((replies[1] as { reason: string }).reason, /plan this machine made for exactly this system/)
	handleCommand(fromWire({ id: "s3", kind: "system", account: "acct-1", body: { spec: ARM_SPEC, briefs: ARM_BRIEFS, mock: false, planId } }), ctxOf(root, f.launch, replies, env))
	assert.equal(replies[2].status, "started", JSON.stringify(replies[2]))
	const args = f.calls[0].extraArgs!
	assert.deepEqual(args.slice(-2), ["--plan", planId])
	assert.ok(!args.includes("--mock"))
	f.end(0)
})
