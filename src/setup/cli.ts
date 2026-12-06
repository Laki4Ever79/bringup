// npm run setup [-- --robotics] [-- --qemu] [-- --wokwi] [-- --renode] [-- --vendors]   install the toolchain (idempotent; --robotics: QEMU and MuJoCo)
// npm run doctor                           show what this machine has
import "../env/load-env.ts"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { detectEnvironment } from "../tools/env.ts"
import { run } from "../tools/exec.ts"
import { doctorReport, vendorStatus } from "./doctor.ts"
import { presentOn, runSetup, type Probe } from "./setup.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))
const [command, ...flags] = process.argv.slice(2)

if (command === "doctor") {
	console.log(doctorReport(await detectEnvironment(root), process.env, vendorStatus(root)))
} else if (command === "setup") {
	const check: Probe["check"] = async (cmd, args) => {
		const r = await run(cmd, args, { cwd: root, timeoutMs: 30_000 })
		return { code: r.code, out: r.stdout + r.stderr }
	}
	const probe: Probe = {
		nodeVersion: process.versions.node,
		check,
		present: presentOn(root, check),
		install: (cmd, args) =>
			new Promise((done) => {
				const child = spawn(cmd, args, { cwd: root, stdio: "inherit" })
				child.on("error", () => done(-1))
				child.on("exit", (code) => done(code ?? -1))
			}),
		log: (line) => console.log(line),
		platform: `${process.platform}-${process.arch}`,
		exists: async (p) => existsSync(join(root, p)),
		sha256: async (p) => (existsSync(join(root, p)) ? createHash("sha256").update(await readFile(join(root, p))).digest("hex") : null),
		download: async (url, to) => {
			const res = await fetch(url).catch(() => null)
			if (!res?.ok) return false
			await mkdir(dirname(join(root, to)), { recursive: true })
			await writeFile(join(root, to), Buffer.from(await res.arrayBuffer()))
			return true
		},
		place: async (from, to) => {
			await rename(join(root, from), join(root, to))
			await chmod(join(root, to), 0o755)
		},
		remove: (p) => rm(join(root, p), { force: true }),
	}
	const summary = await runSetup(probe, { qemu: flags.includes("--qemu"), wokwi: flags.includes("--wokwi"), renode: flags.includes("--renode"), vendors: flags.includes("--vendors"), robotics: flags.includes("--robotics") })
	console.log(`\nsetup summary:\n${summary.lines.map((l) => `  ${l}`).join("\n")}`)
	if (summary.ok) console.log("\nnext: npm run doctor, then npm run bringup -- briefs/beacon.md --mock")
	process.exit(summary.ok ? 0 : 1)
} else {
	console.error("usage: tsx src/setup/cli.ts setup [--robotics] [--qemu] [--wokwi] [--renode] [--vendors] | doctor")
	process.exit(2)
}
