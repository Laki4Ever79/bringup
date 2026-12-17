// The machine's details (home folder, user name, host name) and the run folder's own path, kept out of files that
// leave the machine (src/machine-details.ts; S16). Names are rewritten only in path and log shapes; a bare host name
// only in logs, report.md and trace.jsonl; never a common word.
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { isLogLike, machineIds, stripMachine, stripMachineText } from "../src/machine-details.ts"
import { growth, LINEAR } from "./growth.ts"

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

// Item 8, part 5 (audit twenty-fifth pass, "still kept"): in files that are not logs too. Names made at run time.
test("item 8: a host in a \"host\" value, a YAML user line, a doubly encoded home and an upper-cased Windows home are stripped", () => {
	const tag = randomBytes(4).toString("hex")
	const u = `zq${tag}`, h = `zq${tag}-laptop`
	const own = { runDirs: [], homes: [`/home/${u}`], users: [u], hosts: [h] }
	const contract = `{"machine": {"host": "${h}", "hostname": "${h}", 'host': '${h}'}}\n`
	assert.equal(stripMachine(Buffer.from(contract), own, "contract.json").toString(), `{"machine": {"host": "host", "hostname": "host", 'host': 'host'}}\n`)
	const yaml = `hostname: ${h}\nuser: ${u}\n  username: "${u}"  # me\n- user: ${u}\nuser: ${u}x\nuser: other\nnote: user: ${u} is me\n`
	assert.equal(stripMachine(Buffer.from(yaml), own, "ros/ws/src/a/config.yaml").toString(), `hostname: host\nuser: user\n  username: "user"  # me\n- user: user\nuser: ${u}x\nuser: other\nnote: user: ${u} is me\n`)
	assert.equal(stripMachine(Buffer.from(`HOSTNAME=${h}\n`), own, "fw/src/main.cpp").toString(), "HOSTNAME=host\n")
	assert.equal(stripMachineText(`a=%252Fhome%252F${u}%252Fx b=%25252FUsers%25252F${u}%25252Fy`, own), "a=%252Fhome%252Fuser%252Fx b=%25252FUsers%25252Fuser%25252Fy")
	const up = u.toUpperCase(), mixed = u[0].toUpperCase() + u.slice(1)
	const win = `C:\\USERS\\${up}\\Desktop\nc:/users/${mixed}/x\nC:\\\\Users\\\\${up}\\\\y\n`
	assert.equal(stripMachine(Buffer.from(win), own, "fab/README.txt").toString(), "C:\\USERS\\user\\Desktop\nc:/users/user/x\nC:\\\\Users\\\\user\\\\y\n")
	// A host under another key, or a longer value, stays; so does a name inside a word.
	const keep = `{"hosts": "${h}", "host": "${h}x", "board": "${h}"}\nthe ${u}s file\n`
	assert.equal(stripMachine(Buffer.from(keep), own, "contract.json").toString(), keep)
})

test("item 8: harmless text stays: DENY names under the new keys, USER=root, a user LED", () => {
	const named = machineIds(undefined, { HOME: "/home/pi", USER: "pi", HOSTNAME: "raspberrypi" })
	const t = 'user: pi\n{"host": "raspberrypi"}\n%252Fhome%252Fpi%252Fx\nC:\\USERS\\PI\\x\n'
	assert.equal(stripMachine(Buffer.from(t), named, "net.yaml").toString(), t)
	const own = { runDirs: [], homes: ["/home/fakeuser"], users: ["fakeuser"], hosts: ["fakehost-7410"] }
	const parts = 'USER=root\n{"part": "user LED", "host": "localhost"}\nuser: root\n'
	assert.equal(stripMachine(Buffer.from(parts), own, "bom.yaml").toString(), parts)
})

// Item 11, part 4 (audit, thirty-fourth pass): the scrubber's leftovers. Names made at run time.
const item11 = () => {
	const tag = randomBytes(4).toString("hex")
	const u = `zq${tag}`, h = `zq${tag}-box`
	return { u, h, own: { runDirs: [], homes: [`/home/${u}`], users: [u], hosts: [h] } }
}
test("item 11: an unquoted YAML/ini host line and a <key>_host: <host>.local value are stripped in any text file", () => {
	const { h, own } = item11()
	const yaml = `host: ${h}\n  host: "${h}"  # broker\nmqtt_host: ${h}.local\n- broker-host: ${h}.local\nMQTT_HOST: '${h}'\n`
	assert.equal(stripMachine(Buffer.from(yaml), own, "fw/data/config.yaml").toString(), `host: host\n  host: "host"  # broker\nmqtt_host: host\n- broker-host: host\nMQTT_HOST: 'host'\n`)
	assert.equal(stripMachine(Buffer.from(`[mqtt]\r\nhost = ${h}\r\nota_host=${h}.local\r\n`), own, "fw/platformio.ini").toString(), "[mqtt]\r\nhost = host\r\nota_host=host\r\n")
	assert.equal(stripMachine(Buffer.from(`{"mqtt_host": "${h}.local", "host": "${h}"}\n`), own, "contract.json").toString(), `{"mqtt_host": "host", "host": "host"}\n`)
	// Not exactly the name, another key, the name inside prose, or a longer value: left alone.
	const keep = `host: ${h}x\nhost: ${h}.example.org\nhosts: ${h}\nghost: ${h}\nnote: host: ${h} is mine\nmqtt_host: other.local\nhost: localhost\n`
	assert.equal(stripMachine(Buffer.from(keep), own, "fw/data/config.yaml").toString(), keep)
})

test("item 11: an upper-cased /HOME/<USER> and an upper-cased host name are stripped", () => {
	const { u, h, own } = item11()
	const U = u.toUpperCase(), H = h.toUpperCase()
	const t = `cache: /HOME/${U}/x\nHOSTNAME=${H}\nprompt ${U}@${H}:~$\nhost: ${H}\n{"host": "${H}"}\n`
	assert.equal(stripMachine(Buffer.from(t), own, "fab/README.txt").toString(), `cache: ~/x\nHOSTNAME=host\nprompt user@host:~$\nhost: host\n{"host": "host"}\n`)
	assert.equal(stripMachine(Buffer.from(`built on ${H}\n`), own, "board/rev-1/build.log").toString(), "built on host\n")
	// Outside a log, a bare upper-cased host name stays, as a lower-case one does.
	assert.equal(stripMachine(Buffer.from(`board = ${H}\n`), own, "fw/platformio.ini").toString(), `board = ${H}\n`)
})

test("item 11: a UNC path \\\\<host>\\share is stripped, as written and JSON-escaped; DENY hosts stay", () => {
	const { h, own } = item11()
	const t = `copy to \\\\${h}\\share\\fw.bin\n{"p": "\\\\\\\\${h}\\\\share"}\nsmb \\\\${h.toUpperCase()}.local\\x\n`
	assert.equal(stripMachine(Buffer.from(t), own, "docs/flash.md").toString(), `copy to \\\\host\\share\\fw.bin\n{"p": "\\\\\\\\host\\\\share"}\nsmb \\\\host\\x\n`)
	// The name as a share or folder, or inside a longer name, stays.
	const keep = `\\\\server\\${h}\\x\nC:\\a${h}\\x\n\\\\${h}x\\y\n`
	assert.equal(stripMachine(Buffer.from(keep), own, "docs/flash.md").toString(), keep)
	const named = machineIds(undefined, { HOME: "/home/pi", USER: "pi", HOSTNAME: "raspberrypi" })
	const deny = "host: raspberrypi\nmqtt_host: raspberrypi.local\n\\\\raspberrypi\\share\nHOSTNAME=RASPBERRYPI\n"
	assert.equal(stripMachine(Buffer.from(deny), named, "net.yaml").toString(), deny)
})

// Item 11, part 5: every new rule on a crafted 1 MB input stays linear (no overlapping neighbouring quantifiers, scan
// review C1): 1 MB costs about twice 512 KB, on any machine's load (a growth, not a millisecond bound; test/growth.ts).
test("item 11: the new scrubber rules stay linear on crafted 1 MB inputs", () => {
	const { u, h, own } = item11()
	const shapes = (MB: number) => [
		["a.yaml", `host` + " ".repeat(MB) + h],
		["b.yaml", `host:` + " \t".repeat(MB / 2) + h],
		["c.yaml", "a_".repeat(MB / 2) + `host: ${h}`],
		["d.yaml", ("a_b-c_d_host: " + h + " ").repeat(MB / 40)],
		["e.yaml", (`host: ${h}` + " ".repeat(30) + "\n").repeat(MB / 50)],
		["f.yaml", (`"x_host": "` + h).repeat(MB / 30)],
		["g.md", "\\".repeat(MB) + h],
		["h.md", ("\\\\" + h).repeat(MB / 20)],
		["i.md", ("\\\\\\\\" + h + ".local").repeat(MB / 30)],
		["j.md", (`/HOME/${u.toUpperCase()}`).repeat(MB / 20)],
		["k.log", (h.toUpperCase() + " ").repeat(MB / 20)],
	] as const
	for (const [i, [name]] of shapes(1024 * 1024).entries()) {
		const g = growth((n) => { const body = Buffer.from(shapes(n)[i][1]); return () => stripMachine(body, own, name) }, 512 * 1024)
		assert.ok(g.ratio < LINEAR, `${name}: 512 KB ${g.ms.toFixed(0)} ms, 1 MB ${g.ms2.toFixed(0)} ms (${g.ratio.toFixed(1)}x)`)
	}
})

// Item 11 fix round 1 (review M3): the ROS log-folder rule (-<host>-<pid>) matches any case only in logs.
test("item 11: an upper-cased -<host>-<digits> token stays in source and config, and is stripped in a log", () => {
	const { h, own } = item11()
	const H = h.toUpperCase()
	const src = `#define BOARD "XIAO-${H}-32"\nlog dir 2026-11-16-${h}-58\n`
	assert.equal(stripMachine(Buffer.from(src), own, "fw/src/main.cpp").toString(), `#define BOARD "XIAO-${H}-32"\nlog dir 2026-11-16-host-58\n`)
	assert.equal(stripMachine(Buffer.from(`ros log 2026-11-16-${H}-58\n`), own, "ros/launch.log").toString(), "ros log 2026-11-16-host-58\n")
})
