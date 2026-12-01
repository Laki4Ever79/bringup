// S16: what the connector sends to Studio carries no machine details and no build environment. Over a copy of a
// recorded robot run (test/recorded.ts; never a user's run), with a fake home, user and host (HOME, USER, HOSTNAME,
// XDG_CONFIG_HOME and BRINGUP_HOME all isolated), a simulated native colcon build that dumped a fake key, and the
// leaks seen in real runs planted where their writers put them.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { createServer, type IncomingMessage } from "node:http"
import { appendFileSync, cpSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { startConnector } from "../src/connector/client.ts"
import type { FileChange } from "../src/connector/protocol.ts"
import { noRecorded, recordedRun } from "./recorded.ts"
import { tempDir, waitFor } from "./helpers.ts"

const TOKEN = "tok-privacy"
const FAKE_KEY = "sk-proj-FAKEfakeFAKEfake0123456789abcdefFAKE"
const FIXTURE = "20261120-235130"
const fixture = recordedRun(FIXTURE, "ros/ws")

const files = new Map<string, Buffer>()
let changes: FileChange[] = []
let fake: { home: string; user: string; host: string; run: string } | null = null
const saved: Record<string, string | undefined> = {}

function studio() {
	const body = (req: IncomingMessage) => new Promise<string>((r) => {
		let s = ""
		req.on("data", (c) => (s += c))
		req.on("end", () => r(s))
	})
	const server = createServer(async (req, res) => {
		if (req.method === "POST" && req.url === "/api/connector/runs/run-p/sync") {
			const got = (JSON.parse(await body(req)) as { changes: FileChange[] }).changes
			for (const c of got) {
				changes.push(c)
				if (c.kind === "delete") files.delete(c.path)
				else if (c.kind === "put") files.set(c.path, Buffer.from(c.data, "base64"))
				else {
					const prev = files.get(c.path) ?? Buffer.alloc(0)
					assert.equal(prev.length, c.offset, `append offset for ${c.path}`)
					files.set(c.path, Buffer.concat([prev, Buffer.from(c.data, "base64")]))
				}
			}
			return res.writeHead(200, { "content-type": "application/json" }).end("{}")
		}
		if (req.method === "GET" && req.url?.startsWith("/api/connector/runs/run-p/commands")) return res.writeHead(200, { "content-type": "application/json" }).end('{"commands":[]}')
		res.writeHead(404).end()
	})
	return {
		start: () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`))),
		close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
	}
}

before(async () => {
	if (!fixture) return
	const root = tempDir()
	const home = join(root, "home", "fakeuser")
	mkdirSync(join(home, ".config"), { recursive: true })
	for (const k of ["HOME", "USER", "LOGNAME", "HOSTNAME", "XDG_CONFIG_HOME", "BRINGUP_HOME"]) saved[k] = process.env[k]
	Object.assign(process.env, { HOME: home, USER: "fakeuser", LOGNAME: "fakeuser", HOSTNAME: "fakehost-7410", XDG_CONFIG_HOME: join(home, ".config"), BRINGUP_HOME: join(home, ".bringup") })
	const run = join(root, "runs", FIXTURE)
	// The run's text and small files (the big binaries carry no paths and only slow the copy).
	cpSync(fixture, run, { recursive: true, filter: (src) => statSync(src).isDirectory() || statSync(src).size < 2_000_000 })
	fake = { home, user: "fakeuser", host: "fakehost-7410", run }
	// A native colcon build: its log records the whole environment, the key with it; build/ and install/ carry it too.
	mkdirSync(join(run, "ros/ws/log/build_2026-11-30_10-00-00/my_robot"), { recursive: true })
	writeFileSync(join(run, "ros/ws/log/build_2026-11-30_10-00-00/events.log"), `[0.0] (-) JobQueued: {'identifier': 'my_robot', 'env': {'FOO_API_KEY': '${FAKE_KEY}', 'HOME': '${home}', 'HOSTNAME': 'fakehost-7410'}}\n`)
	mkdirSync(join(run, "ros/ws/build/my_robot"), { recursive: true })
	writeFileSync(join(run, "ros/ws/build/my_robot/colcon_command_prefix_build.sh.env"), `FOO_API_KEY=${FAKE_KEY}\n`)
	mkdirSync(join(run, "ros/ws/install/my_robot"), { recursive: true })
	writeFileSync(join(run, "ros/ws/install/my_robot/env.dsv"), `FOO_API_KEY=${FAKE_KEY}\n`)
	mkdirSync(join(run, "firmware/build"), { recursive: true })
	writeFileSync(join(run, "firmware/build/env.txt"), `FOO_API_KEY=${FAKE_KEY}\n`)
	// The leaks real runs had, written where their writers put them.
	appendFileSync(join(run, "report.md"), `\n## Mechanics\n- trajectory in ${run}/drive/rev-1/trajectory.json\n## Environment\n\`\`\`\ntscircuit: ${home}/Documents/bringup/tools/node/tsci\n\`\`\`\n`)
	mkdirSync(join(run, "fab"), { recursive: true })
	writeFileSync(join(run, "fab/README.txt"), `KiCad project: ${run}/board/rev-1/board/kicad/board.kicad_pcb\n`)
	mkdirSync(join(run, "cncsim/rev-1"), { recursive: true })
	writeFileSync(join(run, "cncsim/rev-1/cnc.repl"), `adc1: Python.PythonPeripheral @ sysbus 0x40012000\n    filename: "/home/fakeuser/old-checkout/cncsim/adc.py"\n`)
	writeFileSync(join(run, "cncsim/rev-1/renode.log"), `[INFO] Loaded monitor commands from: ${home}/bringup/tools/renode/scripts/monitor.py\n[INFO] Including script(s): ${run}/cncsim/rev-1/scenario.resc\n`)
	mkdirSync(join(run, "ros/accept"), { recursive: true })
	appendFileSync(join(run, "ros/accept/launch-mock.log"), `[INFO] [launch]: All log files can be found below /tmp/.ros/log/2026-11-16-03-52-03-545551-fakehost-7410-58\n`)
	writeFileSync(join(run, "trace.jsonl"), `{"type":"run.started","message":"spend ledger ${home}/.bringup/spend.jsonl"}\n`)

	const s = studio()
	const url = await s.start()
	const c = startConnector(run, "run-p", { url, token: TOKEN, intervalMs: 50 })
	await waitFor(() => files.has("trace.jsonl"))
	// A trace line appended later still goes up as an append, stripped too.
	appendFileSync(join(run, "trace.jsonl"), `{"type":"artifact.failed","message":"full log: ${run}/board/rev-2/build.log on fakehost-7410"}\n`)
	await waitFor(() => files.get("trace.jsonl")!.includes("full log"))
	await c.stop()
	await s.close()
})

after(() => {
	for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v))
})

test("a native colcon build with a fake key in its environment: nothing synced contains the key", { skip: fixture ? false : noRecorded(FIXTURE) }, () => {
	assert.ok(files.size > 50, `the run's files went up (${files.size})`)
	for (const [p, b] of files) assert.ok(!b.includes(FAKE_KEY), `${p} carries the fake key`)
	for (const p of files.keys()) assert.ok(!/(^|\/)(build|install)\/|(^|\/)ros\/ws\/log\//.test(p), `${p} was synced`)
})

test("no synced file holds the home folder, the user name, the host name or the run's own path", { skip: fixture ? false : noRecorded(FIXTURE) }, () => {
	const f = fake!
	for (const [p, b] of files) for (const leak of [f.home, f.run, f.user, f.host]) assert.ok(!b.includes(leak), `${p} carries ${leak}`)
	const report = files.get("report.md")!.toString()
	assert.match(report, /trajectory in drive\/rev-1\/trajectory\.json/)
	assert.match(report, /tscircuit: ~\/Documents\/bringup/)
	assert.match(files.get("fab/README.txt")!.toString(), /KiCad project: board\/rev-1\//)
	assert.match(files.get("ros/accept/launch-mock.log")!.toString(), /545551-host-58/)
	assert.match(files.get("cncsim/rev-1/cnc.repl")!.toString(), /\/home\/user\/old-checkout\/cncsim/)
	const trace = files.get("trace.jsonl")!.toString()
	assert.match(trace, /full log: board\/rev-2\/build\.log on host/)
	assert.ok(changes.some((c) => c.path === "trace.jsonl" && c.kind === "append"), "the trace's new line went up as an append")
})
