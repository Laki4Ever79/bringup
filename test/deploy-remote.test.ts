// cloud/deploy-remote.sh (the droplet's half of cloud/deploy.sh) on a throwaway folder: stand-ins for systemctl,
// journalctl, npm and sqlite3, but the real build (scripts/build-cloud.ts) and the real stale-build guard
// (cloud/build-guard.ts) in a small package whose server answers /healthz with "built" or "source". It checks:
// - a copy with the build starts from it through the deploy's drop-in, after the rename from .new (relative links);
// - a build that fails stops the deploy before the swap;
// - a stale build (exit 2) is put back at once, and the previous copy starts the way it ran;
// - a rollback to a commit without the build removes the drop-in and starts from source (tsx).
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { tempDir } from "./helpers.ts"

const REPO = resolve(import.meta.dirname, "..")
const script = join(REPO, "cloud/deploy-remote.sh")
const DROPIN = "oposum-studio.service.d/zz-deploy-built.conf"

const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)) }) })
const exe = (file: string, body: string) => { writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`); chmodSync(file, 0o755) }

// A package as git archive would ship it: the build script, the guard and what it imports, and a server.
// Its server answers /healthz, /docs (200, or 500 when docs: "broken") and 404 for anything else, like Studio's
// /docs/backlog, which is never served.
function pkg(t: string, name: string, o: { build?: "ok" | "fails" | "stale" | "none"; docs?: "ok" | "broken"; startS?: number } = {}): string {
	const d = join(t, `src-${name}`)
	mkdirSync(join(d, "cloud"), { recursive: true }); mkdirSync(join(d, "src/dashboard"), { recursive: true }); mkdirSync(join(d, "scripts"), { recursive: true })
	cpSync(join(REPO, "scripts/build-cloud.ts"), join(d, "scripts/build-cloud.ts"))
	cpSync(join(REPO, "cloud/build-guard.ts"), join(d, "cloud/build-guard.ts"))
	cpSync(join(REPO, "src/dashboard/version.ts"), join(d, "src/dashboard/version.ts"))
	writeFileSync(join(d, "cloud/cli.ts"), `import "./build-guard.ts"
import { createServer } from "node:http"
const port = Number(process.argv[process.argv.indexOf("--port") + 1])
const server = createServer((q, r) => {
	if (q.url === "/healthz") return r.end("ok ${name} " + (import.meta.url.includes("/.build-cloud/") ? "built" : "source"))
	r.statusCode = q.url === "/docs" ? ${o.docs === "broken" ? 500 : 200} : 404
	r.end()
})
setTimeout(() => server.listen(port, "127.0.0.1"), ${(o.startS ?? 0) * 1000})
`)
	const build = o.build ?? "ok"
	// "stale": the build runs, then a source file is saved after it (what a deploy that skipped the rebuild looks like).
	const scripts = build === "none" ? {} : { "build:cloud": build === "fails" ? "exit 1" : build === "stale" ? "tsx scripts/build-cloud.ts && sleep 1 && touch cloud/cli.ts" : "tsx scripts/build-cloud.ts" }
	writeFileSync(join(d, "package.json"), JSON.stringify({ name: "studio", type: "module", scripts }, null, "\t"))
	const tgz = join(t, `${name}.tgz`)
	execFileSync("tar", ["-czf", tgz, "-C", d, "."])
	return tgz
}

async function droplet() {
	const t = tempDir()
	const port = await freePort()
	const app = join(t, "opt/oposum-studio"), bin = join(t, "bin"), units = join(t, "units"), shim = join(t, "shim")
	// The droplet always has a running copy to move aside: an empty one before the first deploy here.
	for (const d of [bin, units, shim, join(t, "run/lock"), join(t, "data"), app]) mkdirSync(d, { recursive: true })
	const unit = join(units, "oposum-studio.service")
	writeFileSync(unit, `[Service]\nWorkingDirectory=${app}\nExecStart=${process.execPath} --import tsx cloud/cli.ts --data ${join(t, "data")} --port ${port} --public-url http://127.0.0.1:${port}\n`)
	// systemctl: starts the last ExecStart of the unit and its drop-ins (in name order), in WorkingDirectory.
	exe(join(bin, "systemctl"), `S=${shim}; U=${unit}; D=${units}/oposum-studio.service.d
case "$1" in
	show) case "$3" in FragmentPath) echo "$U" ;; ExecMainStatus) cat "$S/status" 2>/dev/null || true ;; esac ;;
	restart)
		[ -f "$S/pid" ] && kill -- -"$(cat "$S/pid")" 2>/dev/null; rm -f "$S/status"; sleep 0.2
		cmd=$(cat "$U" $(ls "$D"/*.conf 2>/dev/null | sort) | grep '^ExecStart=.' | tail -1); cmd=\${cmd#ExecStart=}
		echo "$cmd" > "$S/cmd"
		(cd ${app} && setsid bash -c "$cmd" > "$S/log" 2>&1; echo $? > "$S/status") > /dev/null 2>&1 < /dev/null 9>&- & sleep 0.3
		pgrep -n -f -- "--port ${port}" | xargs -r ps -o pgid= -p | tr -d ' ' > "$S/pid" ;;
	*) ;;
esac`)
	exe(join(bin, "journalctl"), `cat ${shim}/log 2>/dev/null`)
	exe(join(bin, "sqlite3"), "true")
	// npm: ci links this checkout's node_modules (tsx, esbuild); run executes the package's script.
	exe(join(bin, "npm"), `case "$1" in
	ci) ln -s ${join(REPO, "node_modules")} node_modules ;;
	run) s=$(node -e 'console.log(require("./package.json").scripts[process.argv[1]] ?? "")' "\${@: -1}"); PATH=$PWD/node_modules/.bin:$PATH bash -c "$s" ;;
esac`)
	let n = 0
	const deploy = (tgz: string, sha: string) => {
		const drop = join(t, "run", `oposum-studio-deploy.ABCDEF${String(n++).padStart(2, "0")}`)
		mkdirSync(drop); cpSync(tgz, join(drop, "studio.tgz"))
		return spawnSync("bash", [script, sha, drop], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUDIO_DROP_ROOT: join(t, "run"), STUDIO_APP: app, STUDIO_DATA: join(t, "data"), STUDIO_BACKUPS: join(t, "backups"), STUDIO_LOCK: join(t, "run/lock/deploy.lock"), STUDIO_UNIT_DIR: units, STUDIO_PORT: String(port), STUDIO_WAIT_S: "20", STUDIO_POLL_S: "1" } })
	}
	const health = () => { try { return execFileSync("curl", ["-fsS", "--max-time", "2", `http://127.0.0.1:${port}/healthz`], { encoding: "utf8" }) } catch { return "" } }
	const stop = () => { try { process.kill(-Number(readFileSync(join(shim, "pid"), "utf8")), "SIGTERM") } catch {} }
	return { t, app, units, deploy, health, stop }
}

test("deploy-remote: built copies start from their build, a failed build doesn't swap, a stale one is put back, an old one starts from source", { timeout: 180_000 }, async () => {
	const d = await droplet()
	try {
		// The first copy: no build (an older commit), from source.
		const first = d.deploy(pkg(d.t, "a1", { build: "none" }), "aaaaaaaa")
		assert.equal(first.status, 0, first.stderr)
		assert.match(first.stdout, /Deployed aaaaaaaa \(from source\)/)
		assert.equal(d.health(), "ok a1 source")
		assert.equal(existsSync(join(d.units, DROPIN)), false)

		// A copy with the build: built in .new, renamed, started from .build-cloud through the drop-in.
		const second = d.deploy(pkg(d.t, "b2"), "bbbbbbbb")
		assert.equal(second.status, 0, second.stderr)
		assert.match(second.stdout, /Deployed bbbbbbbb \(precompiled\): Studio answers, and \/docs and \/docs\/backlog as they should/)
		assert.equal(d.health(), "ok b2 built")
		assert.match(readFileSync(join(d.units, DROPIN), "utf8"), /^ExecStart=\n.*\.build-cloud\/cloud\/cli\.js --data /m)
		assert.match(readFileSync(join(d.app, "DEPLOYED"), "utf8"), /bbbbbbbb/)

		// A build that fails: nothing swapped, the running copy keeps answering.
		const failed = d.deploy(pkg(d.t, "c3", { build: "fails" }), "cccccccc")
		assert.equal(failed.status, 1)
		assert.match(failed.stderr, /build:cloud failed; not deploying/)
		assert.equal(d.health(), "ok b2 built")
		assert.match(readFileSync(join(d.app, "DEPLOYED"), "utf8"), /bbbbbbbb/)

		// A stale build: the server exits 2, the deploy says so without waiting it out, and b2 runs again, built.
		const stale = d.deploy(pkg(d.t, "d4", { build: "stale" }), "dddddddd")
		assert.equal(stale.status, 1)
		assert.match(stale.stderr, /Deploy of dddddddd failed: Studio refused to start: its build is stale \(exit 2\)\./)
		assert.match(stale.stderr, /Put the previous copy back \(bbbbbbbb, precompiled\)/)
		// Caught at once, not after the whole wait: a deploy that waited it out says "Failed the smoke check for 20 s" (the
		// message, not a clock: the build step's own time varies with the machine's load).
		assert.doesNotMatch(stale.stderr, /Failed the smoke check/, "a stale build is caught at once, not after the whole wait")
		assert.equal(d.health(), "ok b2 built")
		assert.match(readFileSync(join(d.app + ".failed", "DEPLOYED"), "utf8"), /dddddddd/)

		// A copy that answers /healthz but breaks /docs (98f299a0, 3 Dec 2026): the smoke check names the URL, and b2 runs again.
		const broken = d.deploy(pkg(d.t, "e6", { docs: "broken" }), "eeeeeeee")
		assert.equal(broken.status, 1)
		assert.match(broken.stderr, /Deploy of eeeeeeee failed: Failed the smoke check for 20 s: http:\/\/127\.0\.0\.1:\d+\/docs answered 500, not 200\./)
		assert.match(broken.stderr, /Put the previous copy back \(bbbbbbbb, precompiled\)/)
		assert.equal(d.health(), "ok b2 built")
		assert.match(readFileSync(join(d.app + ".failed", "DEPLOYED"), "utf8"), /eeeeeeee/)

		// A copy that starts slowly (the 1-CPU droplet under a deploy's load, ef306d28 on 3 Dec 2026): polled until it
		// answers, not rolled back.
		const slow = d.deploy(pkg(d.t, "f7", { startS: 5 }), "ffffffff")
		assert.equal(slow.status, 0, slow.stderr)
		assert.equal(d.health(), "ok f7 built")

		// A rollback to a commit without the build (--force on the laptop side): the drop-in goes, it starts with tsx.
		const back = d.deploy(pkg(d.t, "a5", { build: "none" }), "aaaaaaab")
		assert.equal(back.status, 0, back.stderr)
		assert.equal(d.health(), "ok a5 source")
		assert.equal(existsSync(join(d.units, DROPIN)), false)
	} finally {
		d.stop()
	}
})

test("deploy.sh sends the droplet the deploying checkout's own deploy-remote.sh", () => {
	const s = readFileSync(join(REPO, "cloud/deploy.sh"), "utf8")
	assert.match(s, /bash -s -- "\$SHORT" "\$DROP" < "\$HERE\/deploy-remote\.sh"/)
	const r = readFileSync(script, "utf8")
	assert.match(r, /npm ci --omit=dev --ignore-scripts/)
})
