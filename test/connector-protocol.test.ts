// The mirror protocol between a local run and Bringup Studio (src/connector/protocol.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { diffFile, fileState, syncable, WRITEBACK_FILES } from "../src/connector/protocol.ts"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")

test("diffFile: growth with the same prefix is an append of the new bytes", () => {
	const before = Buffer.from('{"type":"run.started"}\n')
	const after = Buffer.concat([before, Buffer.from('{"type":"contract.changed"}\n')])
	const c = diffFile(fileState(before), after, "trace.jsonl")
	assert.equal(c.kind, "append")
	assert.ok(c.kind === "append")
	assert.equal(c.offset, before.length)
	assert.equal(Buffer.from(c.data, "base64").toString(), '{"type":"contract.changed"}\n')
})

test("diffFile: a rewritten file is a put with its hash", () => {
	const before = Buffer.from('{"revision":1}')
	const after = Buffer.from('{"revision":2}')
	const c = diffFile(fileState(before), after, "contract.json")
	assert.ok(c.kind === "put")
	assert.equal(c.sha256, sha(after))
	assert.equal(Buffer.from(c.data, "base64").toString(), '{"revision":2}')
	// A file seen for the first time is a put; one that shrank too.
	assert.equal(diffFile(undefined, after, "contract.json").kind, "put")
	assert.equal(diffFile(fileState(Buffer.from("abcdef")), Buffer.from("abc"), "x.txt").kind, "put")
	// Same prefix length but other bytes: a put, never an append on a stale prefix.
	assert.equal(diffFile(fileState(Buffer.from("aaa")), Buffer.from("bbbccc"), "x.txt").kind, "put")
})

test("syncable: build folders and files over 32 MB are skipped; contract.json and trace.jsonl are kept", () => {
	assert.ok(syncable("contract.json", 4_000))
	assert.ok(syncable("trace.jsonl", 2_000_000))
	assert.ok(syncable("board/rev-3/board.png", 300_000))
	assert.ok(syncable("firmware/rev-2/firmware.bin", 1_000_000))
	for (const p of ["firmware/rev-2/fw/.pio/build/x.o", "node_modules/a/index.js", "package/.work/board/x.json", "fw/.pio/libdeps/a.h", ".studio/applied.json"]) assert.ok(!syncable(p, 10), p)
	assert.ok(!syncable("firmware/rev-2/firmware.elf", 10))
	assert.ok(!syncable("firmware/rev-2/big.bin", 5 * 1024 * 1024))
	assert.ok(!syncable("sim/clip.webm", 33 * 1024 * 1024))
	// Windows-style separators are judged the same.
	assert.ok(!syncable("firmware\\rev-2\\fw\\.pio\\x.o", 10))
})

test("WRITEBACK_FILES names exactly the files the hub appends", () => {
	const constant = (file: string, name: string) => new RegExp(`export const ${name} = "([^"]+)"`).exec(readFileSync(file, "utf8"))![1]
	const appended = [
		constant("src/runner/requests.ts", "REQUESTS_FILE"),
		constant("src/runner/decisions.ts", "DECISIONS_FILE"),
		constant("src/runner/steer.ts", "STEER_COMMANDS_FILE"),
		constant("src/runner/drift.ts", "DRIFT_ACTIONS_FILE"),
		constant("src/system/run.ts", "SYSTEM_REQUESTS"),
		constant("src/bench/bench-commands.ts", "BENCH_COMMANDS_FILE"),
	]
	assert.deepEqual([...WRITEBACK_FILES].sort(), appended.sort())
})

test("the connector never imports the private page or the server", () => {
	for (const f of readdirSync("src/connector")) {
		const src = readFileSync(`src/connector/${f}`, "utf8")
		assert.ok(!/from ["'][^"']*(\/dashboard\/|\/cloud\/|\.\.\/\.\.\/cloud)/.test(src), f)
	}
})

test("a CNC's vendored grblHAL source never syncs", () => {
	assert.ok(!syncable("cncsim/rev-1/grblhal-src/grbl/driver_opts.h", 4_000))
	assert.ok(!syncable("boards/main/cncsim/rev-2/grblhal-src/a.c", 10))
	assert.ok(syncable("cncsim/rev-1/job.json", 10))
})

test("syncable: secret-looking files are never synced, including the firmware template's include/secrets.h", () => {
	for (const p of ["firmware/rev-2/fw/include/secrets.h", "secrets.json", "credentials.yaml", "a/server.pem", "a/b.key", "a/c.ppk", "id_rsa"]) assert.ok(!syncable(p, 10), p)
	assert.ok(syncable("firmware/rev-2/fw/include/config.h", 10))
})

// Item 8, part 3 (audit, twenty-first pass): every default SSH key name, not only id_rsa. store.ts refuses what
// syncable() refuses, and findSecrets holds it by name (test/scrub-passwords.test.ts).
test("syncable: id_ed25519, id_ecdsa and id_dsa keys (any case and suffixed copies) are never synced", () => {
	for (const k of ["id_ed25519", "id_ecdsa", "id_dsa"]) for (const p of [k, `${k}_old`, `${k}.bak`, `home/.ssh/${k}`, k.toUpperCase()]) assert.ok(!syncable(p, 10), p)
	for (const p of ["firmware/rev-2/src/ids.c", "board/id_map.json", "docs/ssh.md"]) assert.ok(syncable(p, 10), p)
})

// Item 11, part 1 (audit, thirty-fourth pass): a .pub file is the public half of a key pair, not a secret.
test("syncable: id_*.pub public keys sync (any case); the private halves still don't", () => {
	for (const k of ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "id_ed25519_sk"]) {
		for (const p of [`${k}.pub`, `home/.ssh/${k}.pub`, `${k}.PUB`, `${k.toUpperCase()}.pub`]) assert.ok(syncable(p, 10), p)
		assert.ok(!syncable(k, 10), k)
		assert.ok(!syncable(`${k}.pub.bak`, 10), `${k}.pub.bak`)
	}
})

// S16: a build's raw trees (colcon's log/ with its environment dump, build/ and install/ at any depth) stay on the
// machine; the server's applyChanges refuses the same paths (cloud/store.ts calls syncable).
test("syncable: colcon's log, build and install trees are never synced", () => {
	for (const p of ["ros/ws/log/x", "ros/ws/log/latest_build/events.log", "build/x", "install/x", "ros/ws/build/pkg/CMakeCache.txt", "ros/ws/install/setup.bash", "boards/main/ros/ws/log/x"]) assert.ok(!syncable(p, 10), p)
	// Only colcon's log tree, not every folder named log; ROS's own package sources still go.
	assert.ok(syncable("ros/ws/src/pkg/package.xml", 10))
	assert.ok(syncable("log/notes.md", 10))
	assert.ok(syncable("ros/accept/acceptance-mock.json", 10))
})

// The run's history (src/runner/history-repo.ts) is a local git repo: it never syncs to Studio, a system's boards' neither.
test("syncable() refuses history/**", () => {
	for (const p of ["history/x", "boards/main/history/x", "history/contract.json", "history/.git/HEAD", "history/.git/objects/ab/cdef", "boards/main/history/board/board.kicad_pcb"]) assert.ok(!syncable(p, 10), p)
	assert.ok(syncable("contract.json", 10))
	// Only the run's and the boards' own history repo: a design's folder or file named history still syncs.
	for (const p of ["firmware/src/history/x", "board/rev-3/history.json", "history.md", "boards/main/firmware/history/x"]) assert.ok(syncable(p, 10), p)
})

test("syncable: build, install and colcon's log in any case", () => {
	for (const p of ["Build/x", "INSTALL/x", "fw/BUILD/a.o", "ros/WS/Log/x"]) assert.ok(!syncable(p, 10), p)
})
