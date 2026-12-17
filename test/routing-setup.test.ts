// BRI-33 step 1: `setup routing` puts Freerouting's jar and a portable Java into the tools home, and uses this machine's
// KiCad only when it is KiCad 10 through and through (kicad-cli and pcbnew), else Docker's image. Offline: fake kicad-cli
// and python3 shims, a local server for the downloads, the tools home and HOME/XDG in temp folders. No real download.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { detectNativeKicad } from "../src/tools/kicad-native.ts"
import { run } from "../src/tools/exec.ts"
import { installDomain, installedDomains, jreTarget, type RoutingPins } from "../src/setup/domains.ts"
import { FREEROUTING_JAR, jreJava } from "../src/tools/freerouting.ts"
import { tempDir } from "./helpers.ts"

const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, BRINGUP_HOME: process.env.BRINGUP_HOME }
before(() => {
	const h = tempDir()
	Object.assign(process.env, { HOME: h, XDG_CONFIG_HOME: join(h, ".config"), XDG_CACHE_HOME: join(h, ".cache"), BRINGUP_HOME: join(h, ".bringup") })
})
after(() => {
	for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
})

// A folder of shims standing in for a KiCad install: kicad-cli prints `cli`, python3 prints `pcbnew` for the import.
function shims(o: { cli?: string; pcbnew?: string }): string {
	const d = tempDir()
	const sh = (name: string, body: string) => { writeFileSync(join(d, name), `#!/bin/sh\n${body}\n`); chmodSync(join(d, name), 0o755) }
	if (o.cli) sh("kicad-cli", `echo "${o.cli}"`)
	if (o.pcbnew) sh("python3", `echo "${o.pcbnew}"`)
	return d
}
const onPath = (dir: string) => (cmd: string, args: string[]) => run(cmd, args, { timeoutMs: 10_000, env: { PATH: dir } })

test("KiCad on this machine counts only as KiCad 10 with its own pcbnew; anything else says why", async () => {
	const k10 = await detectNativeKicad({ exec: onPath(shims({ cli: "10.0.7", pcbnew: "10.0.7" })), platform: "linux", env: {} })
	assert.deepEqual(k10, { ok: true, cli: "kicad-cli", python: "python3", version: "10.0.7" })
	const k9 = await detectNativeKicad({ exec: onPath(shims({ cli: "9.0.4", pcbnew: "9.0.4" })), platform: "linux", env: {} })
	assert.equal(k9.ok, false)
	assert.match(!k9.ok ? k9.why : "", /your KiCad 9 \(9\.0\.4\) is too old/)
	const none = await detectNativeKicad({ exec: onPath(shims({})), platform: "linux", env: {} })
	assert.deepEqual(none, { ok: false, why: "no KiCad on this machine" })
	const mixed = await detectNativeKicad({ exec: onPath(shims({ cli: "10.0.7", pcbnew: "9.0.4" })), platform: "linux", env: {} })
	assert.match(!mixed.ok ? mixed.why : "", /kicad-cli is 10\.0\.7, but the pcbnew .* is 9\.0\.4/)
	const noPy = await detectNativeKicad({ exec: onPath(shims({ cli: "10.0.7" })), platform: "linux", env: {} })
	assert.match(!noPy.ok ? noPy.why : "", /no Python that imports pcbnew/)
})

// The downloads: a jar and a JRE archive whose java starts (or not), served from 127.0.0.1.
let server: Server
let base = ""
const hits: string[] = []
const files: Record<string, Buffer> = {}
function jreArchive(javaWorks: boolean): Buffer {
	const d = tempDir()
	mkdirSync(join(d, "jdk-25.0.5.1+2-jre", "bin"), { recursive: true })
	const java = join(d, "jdk-25.0.5.1+2-jre", "bin", "java")
	writeFileSync(java, `#!/bin/sh\nexit ${javaWorks ? 0 : 1}\n`)
	chmodSync(java, 0o755)
	const out = join(d, "jre.tar.gz")
	assert.equal(spawnSync("tar", ["czf", out, "-C", d, "jdk-25.0.5.1+2-jre"]).status, 0)
	return readFileSync(out)
}
before(async () => {
	files["/freerouting.jar"] = Buffer.from("not really a jar, but its sha is pinned")
	files["/jre.tar.gz"] = jreArchive(true)
	files["/jre-broken.tar.gz"] = jreArchive(false)
	server = createServer((req, res) => {
		hits.push(req.url!)
		const f = files[req.url!]
		res.writeHead(f ? 200 : 404).end(f)
	})
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
	const a = server.address()
	base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`
})
after(() => server.close())

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
function pins(jre = "/jre.tar.gz", jarSha?: string): RoutingPins {
	const p = { url: `${base}${jre}`, sha256: sha(files[jre]), bytes: files[jre].length }
	return { jar: { url: `${base}/freerouting.jar`, sha256: jarSha ?? sha(files["/freerouting.jar"]), bytes: 64_599_107 }, jre: { [jreTarget()!]: p } }
}
// Real tar and java; docker is recorded, never run.
function deps(o: { kicad: "10" | "9" | "none"; docker: boolean; jre?: string; jarSha?: string }) {
	const home = tempDir()
	const log: string[] = []
	const docker: string[][] = []
	return {
		home, log, docker,
		d: {
			home,
			log: (m: string) => log.push(m),
			fetch,
			routingPins: pins(o.jre, o.jarSha),
			kicad: async () => (o.kicad === "10" ? { ok: true as const, cli: "kicad-cli", python: "python3", version: "10.0.7" } : o.kicad === "9" ? { ok: false as const, version: "9.0.4", why: "your KiCad 9 (9.0.4) is too old for our scripts (written for KiCad 10)" } : { ok: false as const, why: "no KiCad on this machine" }),
			dockerOk: async () => o.docker,
			exec: async (cmd: string, args: string[]) => {
				if (cmd === "docker") { docker.push(args); return 0 }
				return spawnSync(cmd, args, { stdio: "ignore" }).status ?? -1
			},
		},
	}
}

test("setup routing with KiCad 10 here: the jar and the Java into the tools home, each size said before its download, no Docker", { skip: process.platform === "win32" }, async () => {
	const t = deps({ kicad: "10", docker: false })
	hits.length = 0
	const r = await installDomain("routing", t.d)
	assert.equal(r.installed, true)
	assert.match(r.note, /KiCad 10: yours \(10\.0\.7\)/)
	assert.ok(existsSync(join(t.home, FREEROUTING_JAR)) && existsSync(join(t.home, jreJava())))
	assert.deepEqual(installedDomains(t.home).filter((d) => d === "routing"), ["routing"])
	assert.deepEqual(t.docker, [])
	assert.deepEqual(hits, ["/freerouting.jar", "/jre.tar.gz"])
	assert.match(t.log[0], /Freerouting 2\.5\.0's jar, 65 MB, from 127\.0\.0\.1/)
	assert.match(t.log[1], /a Java 25 runtime \(Adoptium Temurin JRE\), \d+ MB/)
	// Nothing left beside it, and a second run downloads nothing.
	assert.ok(!existsSync(join(t.home, "tools", "jre-25.installing")) && !existsSync(join(t.home, `${FREEROUTING_JAR}.part`)))
	hits.length = 0
	assert.equal((await installDomain("routing", t.d)).installed, false)
	assert.deepEqual(hits, [])
})

test("setup routing with KiCad 9 here: Docker's KiCad 10 image, and why", { skip: process.platform === "win32" }, async () => {
	const t = deps({ kicad: "9", docker: true })
	const r = await installDomain("routing", t.d)
	assert.deepEqual(t.docker, [["pull", "kicad/kicad:10.0"]])
	assert.match(t.log.at(-1)!, /KiCad 10 as Docker's kicad\/kicad:10\.0 image, 2\.6 GB \(your KiCad 9 \(9\.0\.4\) is too old/)
	assert.match(r.note, /Docker's kicad\/kicad:10\.0/)
})

test("setup routing installs nothing: no KiCad and no Docker, or a download that fails its checksum", { skip: process.platform === "win32" }, async () => {
	const none = deps({ kicad: "none", docker: false })
	hits.length = 0
	await assert.rejects(installDomain("routing", none.d), /routing needs KiCad 10 .*no KiCad on this machine, and Docker isn't running .*Nothing was installed/)
	assert.deepEqual(hits, [], "nothing downloaded")
	const bad = deps({ kicad: "10", docker: false, jarSha: "0".repeat(64) })
	await assert.rejects(installDomain("routing", bad.d), /checksum/)
	assert.ok(!existsSync(join(bad.home, FREEROUTING_JAR)) && !existsSync(join(bad.home, `${FREEROUTING_JAR}.part`)) && !existsSync(join(bad.home, jreJava())))
})

test("a Java that doesn't start here: Docker's Java image when Docker runs; else the jar goes again, no half-install", { skip: process.platform === "win32" }, async () => {
	const withDocker = deps({ kicad: "10", docker: true, jre: "/jre-broken.tar.gz" })
	await installDomain("routing", withDocker.d)
	assert.deepEqual(withDocker.docker, [["pull", "eclipse-temurin:25-jre"]])
	assert.ok(!existsSync(join(withDocker.home, jreJava())), "the broken runtime is removed")
	const without = deps({ kicad: "10", docker: false, jre: "/jre-broken.tar.gz" })
	await assert.rejects(installDomain("routing", without.d), /Java runtime doesn't start on this machine/)
	assert.ok(!existsSync(join(without.home, FREEROUTING_JAR)) && !existsSync(join(without.home, "tools", "jre-25")))
})
