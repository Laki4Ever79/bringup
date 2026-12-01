// The machine's details (home folder, user name, host name) and the run folder's own path, kept out of files that
// leave the machine (src/machine-details.ts; S16). Names are rewritten only in path and log shapes; a bare host name
// only in logs, report.md and trace.jsonl; never a common word.
import { test } from "node:test"
import assert from "node:assert/strict"
import { isLogLike, machineIds, stripMachine, stripMachineText } from "../src/machine-details.ts"

const ids = { runDirs: ["/srv/runs/r1"], homes: ["/home/fakeuser", "C:\\Users\\Fakeuser"], users: ["fakeuser"], hosts: ["fakehost-7410"] }
const log = { log: true }

test("stripMachineText: run paths become run-relative, the home ~, user and host in their path and log shapes", () => {
	const t = [
		"trajectory in /srv/runs/r1/drive/rev-2/trajectory.json",
		"tscircuit: /home/fakeuser/tools/node/tsci",
		"cache: /Users/fakeuser/cache and C:\\Users\\Fakeuser\\AppData",
		'"json": "C:\\\\Users\\\\Fakeuser\\\\x"',
		"All log files can be found below /tmp/.ros/log/2026-11-16-03-52-03-545551-fakehost-7410-58",
		"prompt fakeuser@fakehost-7410:~$ ls",
	].join("\n")
	const out = stripMachineText(t, ids)
	assert.match(out, /trajectory in drive\/rev-2\/trajectory\.json/)
	assert.match(out, /tscircuit: ~\/tools\/node\/tsci/)
	assert.match(out, /\/Users\/user\/cache/)
	assert.match(out, /~\\AppData/)
	assert.match(out, /545551-host-58/)
	assert.match(out, /prompt user@host:~\$/)
	for (const leak of ["fakeuser", "Fakeuser", "fakehost", "/srv/runs/r1", "/home/"]) assert.ok(!out.includes(leak), `${leak} in ${out}`)
})

test("Windows homes in any case and with either separator, and JSON-escaped forward slashes", () => {
	assert.equal(stripMachineText("c:\\users\\fakeuser\\x", ids), "~\\x")
	assert.equal(stripMachineText("C:/Users/Fakeuser/x", ids), "~/x")
	assert.equal(stripMachineText('{"p":"\\/home\\/fakeuser\\/x"}', ids), '{"p":"~\\/x"}')
	assert.equal(stripMachineText('{"p":"\\/srv\\/runs\\/r1\\/board\\/x"}', ids), '{"p":"board\\/x"}')
})

test("a bare host name is rewritten only in logs, report.md and trace.jsonl, never in source or config", () => {
	const box = { ...ids, hosts: ["mybox"] }
	assert.equal(stripMachineText("board = mybox\n", box), "board = mybox\n")
	assert.equal(stripMachineText("built on mybox\n", box, log), "built on host\n")
	for (const p of ["ros/accept/launch-mock.log", "x/build.LOG", "renode.log.1", "old.log.gz", "report.md", "boards/a/report.md", "trace.jsonl"]) assert.ok(isLogLike(p), p)
	for (const p of ["fw/platformio.ini", "fw/src/main.cpp", "Dockerfile", "board/board.kicad_pcb", "x.step", "ros/ws/src/a/config.yaml", "x.py", "ros/ros.json"]) assert.ok(!isLogLike(p), p)
	assert.equal(stripMachine(Buffer.from("board = mybox\n"), box, "fw/platformio.ini").toString(), "board = mybox\n")
	assert.equal(stripMachine(Buffer.from("built on mybox\n"), box, "board/rev-1/build.log").toString(), "built on host\n")
})

// The reviewer's cases: a machine called raspberrypi, dev or ubuntu must not rewrite design files.
test("common words are never machine names: raspberrypi, dev, ubuntu and the rest stay as they are", () => {
	for (const name of ["raspberrypi", "dev", "ubuntu", "pi", "debian", "admin", "test", "build", "src", "opt", "tmp", "node"]) {
		const m = machineIds(undefined, { HOME: `/home/${name}`, USER: name, HOSTNAME: name })
		assert.ok(!m.users.includes(name) && !m.hosts.includes(name), name)
	}
	const named = machineIds(undefined, { HOME: "/home/dev", USER: "dev", HOSTNAME: "raspberrypi" })
	const ini = "[env:pi]\nplatform = raspberrypi\nupload_port = /dev/ttyACM0\n"
	assert.equal(stripMachine(Buffer.from(ini), named, "fw/platformio.ini").toString(), ini)
	assert.equal(stripMachineText("PlatformIO raspberrypi 1.2; /dev/ttyACM0 opened on raspberrypi", named, log), "PlatformIO raspberrypi 1.2; /dev/ttyACM0 opened on raspberrypi")
	const docker = "FROM ubuntu:24.04\n"
	assert.equal(stripMachineText(docker, machineIds(undefined, { HOME: "/home/x1", USER: "ubuntu", HOSTNAME: "ubuntu" }), log), docker)
})

test("a home that is a top-level system folder (/root, /tmp, /) is never rewritten", () => {
	for (const HOME of ["/root", "/tmp", "/", "/home"]) {
		const m = machineIds(undefined, { HOME, USER: "fakeuser", HOSTNAME: "fakehost-7410" })
		assert.ok(!m.homes.includes(HOME), HOME)
	}
})

test("stripMachineText: a user or host name inside a word, or outside a path shape, is left alone", () => {
	const t = "fakeuserish and xfakehost-7410y and the fakeuser field in /var/fakeuser/x"
	assert.equal(stripMachineText(t, ids), t)
})

test("stripMachine: a binary file is left alone, a text file with nothing to strip is the same buffer", () => {
	const bin = Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from("/home/fakeuser/x")])
	assert.equal(stripMachine(bin, ids, "x.bin"), bin)
	const plain = Buffer.from("nothing here\n")
	assert.equal(stripMachine(plain, ids, "x.txt"), plain)
	// Non-UTF-8 bytes around a hit survive byte for byte.
	const odd = Buffer.concat([Buffer.from([0xff, 0xfe, 0x41]), Buffer.from(" /home/fakeuser/x é")])
	assert.deepEqual(stripMachine(odd, ids, "x.txt"), Buffer.concat([Buffer.from([0xff, 0xfe, 0x41]), Buffer.from(" ~/x é")]))
})

test("machineIds: reads HOME, USER and HOSTNAME from the environment, and never a bare / or a generic name", () => {
	const m = machineIds("/srv/runs/r1", { HOME: "/home/fakeuser", USER: "fakeuser", HOSTNAME: "fakehost-7410" })
	assert.ok(m.homes.includes("/home/fakeuser"))
	assert.ok(m.users.includes("fakeuser"))
	assert.ok(m.hosts.includes("fakehost-7410"))
	assert.ok(m.runDirs.includes("/srv/runs/r1"))
	const bare = machineIds(undefined, { HOME: "/", USER: "root", HOSTNAME: "localhost" })
	assert.ok(!bare.homes.includes("/"))
	assert.ok(!bare.users.includes("root"))
	assert.ok(!bare.hosts.includes("localhost"))
})

// Tools that turn a path into a folder name (Claude Code's scratchpad: /tmp/claude-1000/-home-<user>-Documents-…/) carry
// the home folder with "-" for "/": seen in real runs' cnc.repl, scenario.resc, fab/README.txt and trace.jsonl.
test("stripMachineText: the home folder written as a dashed folder name becomes ~ too", () => {
	const t = 'filename: "/tmp/claude-1000/-home-fakeuser-Documents-bringup/abc/scratchpad/run/adc.py"'
	assert.equal(stripMachineText(t, ids), 'filename: "/tmp/claude-1000/~-Documents-bringup/abc/scratchpad/run/adc.py"')
	assert.equal(stripMachineText("-home-fakeuserx-y", ids), "-home-fakeuserx-y")
})

// S16-R1: the bare user and host names outside paths: JSON values, env dumps and yaml lines, URL-encoded home paths.
test("S16-R1: a user name as a JSON value of user/username/owner, an env or yaml line's value, or URL-encoded in a home path", () => {
	const json = '{"user":"fakeuser","username": "fakeuser","owner":"fakeuser","note":"fakeuser","other":"fakeuserx"}'
	assert.equal(stripMachineText(json, ids), '{"user":"user","username": "user","owner":"user","note":"fakeuser","other":"fakeuserx"}')
	const env = "USER=fakeuser\nexport LOGNAME=fakeuser\nUSERNAME=fakeuser\nMYUSER=fakeuser\n{'USER': 'fakeuser', 'HOSTNAME': 'fakehost-7410'}\n"
	assert.equal(stripMachineText(env, ids), "USER=user\nexport LOGNAME=user\nUSERNAME=user\nMYUSER=fakeuser\n{'USER': 'user', 'HOSTNAME': 'host'}\n")
	assert.equal(stripMachineText("url=/x?p=%2Fhome%2Ffakeuser%2Fdoc and %2fUsers%2ffakeuser%2fy", ids), "url=/x?p=%2Fhome%2Fuser%2Fdoc and %2fUsers%2fuser%2fy")
})

test("S16-R1: a host name on a hostname/host_name/HOSTNAME line, in any text file, never a longer name", () => {
	const yaml = "hostname: fakehost-7410\nhost_name: fakehost-7410\nHOSTNAME=fakehost-7410\nhostname: fakehost-74100\nboard: fakehost-7410\n"
	assert.equal(stripMachine(Buffer.from(yaml), ids, "ros/ws/src/a/config.yaml").toString(), "hostname: host\nhost_name: host\nHOSTNAME=host\nhostname: fakehost-74100\nboard: fakehost-7410\n")
})

test("S16-R1: common words stay, whatever key they sit under", () => {
	const named = machineIds(undefined, { HOME: "/home/pi", USER: "pi", HOSTNAME: "raspberrypi" })
	const t = '{"user":"pi","owner":"root"}\nUSER=pi\nHOSTNAME=raspberrypi\nhostname: raspberrypi\n%2Fhome%2Fpi%2Fx\n'
	assert.equal(stripMachineText(t, named, log), t)
	assert.equal(stripMachine(Buffer.from(t), named, "fw/platformio.ini").toString(), t)
})
