// Installing one domain's tools into the tools home (src/setup/domains.ts), and finding them there (src/tools/env.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DOMAINS, describeDomain, diskBytes, installDomain, installedDomains, packBytes, removePack, setupCli, setupListing } from "../src/setup/domains.ts"
import { bringupHome, toolAt } from "../src/tools/env.ts"
import { missingBuilders } from "../src/tools/stubs.ts"
import { tempDir } from "./helpers.ts"

// No designs on the machine (the listing reads them from the runs folder otherwise: design-needs.ts).
const NONE = { designs: 0, needs: {} }

test("each domain says what it downloads, how big and how long, before anything is installed", () => {
	assert.match(describeDomain("board"), /^board: about 923 MB and 35 s, once, for tscircuit and bun, pinned .*; gives a routed board, its fab files and pictures of it$/)
	assert.match(describeDomain("case"), /^case: about 945 MB .*build123d/)
	assert.match(DOMAINS.case.needs!, /libGL\.so\.1.*apt install libgl1/)
	assert.match(describeDomain("firmware"), /^firmware: about 125 MB .*PlatformIO .* about 1 GB more \(an estimate\)/)
})

test("setup with no domain only lists them; an unknown domain is refused; nothing is installed", async () => {
	const said: string[] = []
	const err = console.error, out = process.env.BRINGUP_OUT
	console.error = (m: string) => said.push(m)
	process.env.BRINGUP_OUT = tempDir()
	try {
		assert.equal(await setupCli([]), 0)
		assert.equal(await setupCli(["cad"]), 2)
	} finally {
		console.error = err
		if (out === undefined) delete process.env.BRINGUP_OUT
		else process.env.BRINGUP_OUT = out
	}
	assert.match(said.join("\n"), /Install:  npx bringup-mcp setup /)
	assert.match(said.join("\n"), /unknown domain: cad/)
})

test("the listing says per domain whether it's installed here, then the command for exactly what's missing", () => {
	const home = tempDir()
	const empty = setupListing(home, NONE)
	assert.match(empty, /^  board +not installed +~923 MB, ~35 s +a routed board/m)
	assert.match(empty, /Install:  npx bringup-mcp setup board routing case firmware /)
	// routing's size depends on the machine's own KiCad 10 (BRI-33).
	assert.match(empty, /^  routing +not installed +~125 MB-2\.7 GB/m)
	assert.match(empty, /"all" installs every domain above/)
	// The board's tools in place: it says installed, and the command names only the others.
	mkdirSync(join(home, "tools", "node", "node_modules", ".bin"), { recursive: true })
	writeFileSync(join(home, "tools", "node", "node_modules", ".bin", process.platform === "win32" ? "tsci.cmd" : "tsci"), "")
	const some = setupListing(home, NONE)
	assert.match(some, /^  board +installed /m)
	assert.match(some, /Install:  npx bringup-mcp setup routing case firmware /)
})

test("board: the pinned lockfile goes into the tools home and npm ci installs it there; a second run is a no-op", async () => {
	const home = tempDir()
	const calls: string[][] = []
	const exec = async (cmd: string, args: string[], opts?: { cwd?: string }) => {
		calls.push([cmd, ...args])
		// npm ci "installs", in the folder it runs in: the .bin/tsci it would put there.
		if (cmd === "npm") {
			const prefix = opts!.cwd!
			mkdirSync(join(prefix, "node_modules", ".bin"), { recursive: true })
			writeFileSync(join(prefix, "node_modules", ".bin", "tsci"), "")
		}
		return 0
	}
	const r = await installDomain("board", { home, exec, log: () => {} })
	assert.equal(r.installed, true)
	assert.deepEqual(calls[0].slice(0, 2), ["npm", "ci"])
	assert.ok(!calls[0].includes("--prefix"), "npm ci runs in the tools folder, not through --prefix")
	assert.ok(existsSync(join(home, "tools", "node", "package-lock.json")), "the tested lockfile, so nothing floats")
	assert.equal(JSON.parse(readFileSync(join(home, "tools", "node", "package-lock.json"), "utf8")).lockfileVersion > 0, true)
	assert.deepEqual(installedDomains(home), ["board"])
	assert.equal((await installDomain("board", { home, exec, log: () => {} })).installed, false)
	assert.equal(calls.length, 1)
})

test("case: uv's pinned download is refused when its checksum doesn't match (nothing installed)", async () => {
	const home = tempDir()
	const exec = async (cmd: string) => (cmd === "uv" ? 127 : 0) // no uv on PATH
	const fetch = (async () => new Response("not uv", { status: 200 })) as unknown as typeof globalThis.fetch
	await assert.rejects(installDomain("case", { home, exec, fetch, log: () => {} }), /checksum is .* not the pinned/)
	assert.ok(!existsSync(join(home, "tools", "uv", "uv")))
})

test("case: installed but the CAD kernel can't load: the note names the missing system library", async () => {
	const home = tempDir()
	let imports = 0
	const exec = async (cmd: string, args: string[]) => {
		if (cmd === "uv" && args[0] === "--version") return 0
		if (args[0] === "-c") return ++imports === 1 ? 1 : 1 // build123d never imports (no libGL)
		if (cmd === "uv" && args[0] === "venv") {
			mkdirSync(join(home, ".venv", "bin"), { recursive: true })
			writeFileSync(join(home, ".venv", "bin", "python"), "")
		}
		return 0
	}
	const r = await installDomain("case", { home, exec, log: () => {} })
	assert.equal(r.installed, true)
	assert.match(r.note, /can't load here: it needs the system's OpenGL library \(libGL\.so\.1\)/)
})

test("a tool is found in the repo first, else in the tools home (BRINGUP_HOME)", () => {
	const repo = tempDir()
	const home = tempDir()
	const before = process.env.BRINGUP_HOME
	process.env.BRINGUP_HOME = home
	try {
		assert.equal(bringupHome(), home)
		assert.equal(toolAt(repo, ".venv/bin/python"), null)
		mkdirSync(join(home, ".venv", "bin"), { recursive: true })
		writeFileSync(join(home, ".venv", "bin", "python"), "")
		assert.equal(toolAt(repo, ".venv/bin/python"), join(home, ".venv/bin/python"))
		mkdirSync(join(repo, ".venv", "bin"), { recursive: true })
		writeFileSync(join(repo, ".venv", "bin", "python"), "")
		assert.equal(toolAt(repo, ".venv/bin/python"), join(repo, ".venv/bin/python"))
	} finally {
		if (before === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = before
	}
})

test("--stub-missing: only the builders whose tools are missing are stubbed", () => {
	assert.deepEqual(missingBuilders({ tsci: "/t", python: null, pio: null }).sort(), ["arm", "armsim", "chassis", "cncsim", "drive", "enclosure", "firmware", "machinefw"])
	assert.deepEqual(missingBuilders({ tsci: null, python: "/p", pio: "/q" }).sort(), ["board", "testkit"])
	assert.deepEqual(missingBuilders({ tsci: "/t", python: "/p", pio: "/q" }), [])
})

test("a CAD kernel that can't load libGL is explained, not shown as a Python ImportError", async () => {
	const { explainToolError } = await import("../src/tools/explain.ts")
	const raw = 'Traceback (most recent call last):\n  File "py/enclosure.py", line 3, in <module>\n    from OCP.OCP import *\nImportError: libGL.so.1: cannot open shared object file: No such file or directory'
	assert.match(explainToolError(raw)!, /lacks the system's OpenGL library \(libGL\.so\.1\)\. On Debian or Ubuntu: sudo apt install libgl1/)
	assert.equal(explainToolError("ValueError: the lid doesn't fit"), null)
})

test("bringup-mcp --help prints the commands and exits, instead of starting the server", async () => {
	const { execFileSync } = await import("node:child_process")
	const out = execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "bringup-mcp.js"), "--help"], { encoding: "utf8", timeout: 60_000, input: "" })
	// connect is the way to start, named first; listen is listen-only; no single agent is required.
	assert.match(out, /^\s+npx -y bringup-mcp connect --url <studio>\s+start here/m)
	assert.ok(out.indexOf("connect --url") < out.indexOf("bringup-mcp listen"))
	assert.match(out, /listen only/)
	assert.match(out, /setup \[domain\.\.\.\]/)
	const help = execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "bringup-mcp.js"), "connect", "--help"], { encoding: "utf8", timeout: 60_000, input: "" })
	assert.match(help, /--no-listen/)
	assert.match(help, /adds Oposum to your AI agents/)
})

test("the sim domain counts as installed with MuJoCo in the venv and QEMU in tools/qemu; Windows' venv layout too", () => {
	const home = tempDir()
	const qemu = join(home, process.platform === "win32" ? "tools/qemu/bin/qemu-system-riscv32.exe" : "tools/qemu/bin/qemu-system-riscv32")
	mkdirSync(join(qemu, ".."), { recursive: true })
	writeFileSync(qemu, "")
	assert.ok(!installedDomains(home).includes("sim"), "QEMU alone isn't the sim domain")
	// Windows keeps a venv's packages in .venv/Lib/site-packages (no python3.x folder).
	mkdirSync(join(home, ".venv", "lib", "site-packages", "mujoco"), { recursive: true })
	mkdirSync(join(home, ".venv", "lib", "site-packages", "build123d"), { recursive: true })
	assert.deepEqual(installedDomains(home), ["case", "sim"])
	assert.match(setupListing(home, NONE), /sim\s+installed/)
	assert.match(DOMAINS.sim.gives, /MuJoCo/)
})

// The CNC packs (src/setup/domains.ts grblhal, fluidnc): listed apart, never in "all", firmware first, pinned by commit.
test("the CNC packs: listed under their own heading with their sizes, and not in \"all\"", async () => {
	const { GENERAL_DOMAINS, CNC_DOMAINS } = await import("../src/setup/domains.ts")
	assert.deepEqual(GENERAL_DOMAINS, ["board", "routing", "case", "firmware", "sim"])
	assert.deepEqual(CNC_DOMAINS, ["grblhal", "fluidnc", "marlin"])
	const listing = setupListing(tempDir(), NONE)
	assert.match(listing, /For CNC machines and 3D printers only \(not in "all"/)
	assert.match(listing, /marlin\s+not installed\s+~155 MB/)
	assert.match(listing, /fluidnc\s+not installed\s+~2\.9 GB/)
	assert.match(DOMAINS.grblhal.needs!, /firmware domain first/)
})

// git's subcommand and its own arguments: the safe -c pairs every call starts with (runner/git.ts gitArgs) dropped.
const own = (args: string[]) => {
	let i = 0
	while (args[i] === "-c") i += 2
	return args.slice(i)
}

test("a CNC pack needs the firmware domain first, and a clone that isn't at the pinned commit installs nothing", async () => {
	const home = tempDir()
	await assert.rejects(installDomain("grblhal", { home, exec: async () => 0, log: () => {} }), /needs the firmware domain first: npx bringup-mcp setup firmware/)
	mkdirSync(join(home, ".venv", "bin"), { recursive: true })
	writeFileSync(join(home, ".venv", "bin", "pio"), "")
	// git clone "works" but HEAD isn't the pinned sha: git's ancestry check fails; no shell is used.
	const calls: string[] = []
	const exec = async (cmd: string, all: string[]) => {
		const args = cmd === "git" ? own(all) : all
		calls.push(cmd)
		if (cmd === "git" && args[0] === "clone") mkdirSync(args[3], { recursive: true })
		return cmd === "git" && args.includes("merge-base") && args[args.length - 1] === "HEAD" ? 1 : 0
	}
	await assert.rejects(installDomain("fluidnc", { home, exec, log: () => {} }), /HEAD isn't the pinned 5b8fbfd/)
	assert.equal(existsSync(join(home, "tools", "FluidNC")), false)
	assert.equal(existsSync(join(home, "tools", "FluidNC.installing")), false)
	assert.ok(calls.every((c) => c === "git"), "git alone, no shell")
	// A clone that fails leaves no temporary folder either.
	await assert.rejects(installDomain("fluidnc", { home, exec: async (cmd: string, all: string[]) => { const args = own(all); if (args[0] === "clone") mkdirSync(args[3], { recursive: true }); return args[0] === "checkout" || args[2] === "checkout" ? 1 : 0 }, log: () => {} }), /has no commit/)
	assert.equal(existsSync(join(home, "tools", "FluidNC.installing")), false)
})

test("fluidnc: the pinned clone and its platform install into FluidNC's own PlatformIO home; installed by the files its builds use", async () => {
	const home = tempDir()
	const core = join(home, "tools", "pio-fluidnc")
	mkdirSync(join(home, ".venv", "bin"), { recursive: true })
	writeFileSync(join(home, ".venv", "bin", "pio"), "")
	const calls: { argv: string[]; core?: string }[] = []
	const exec = async (cmd: string, all: string[], opts: { env?: Record<string, string> } = {}) => {
		const args = cmd === "git" ? own(all) : all
		calls.push({ argv: [cmd, ...args], core: opts.env?.PLATFORMIO_CORE_DIR })
		if (cmd === "git" && args[0] === "clone") {
			mkdirSync(join(args[3], "FluidNC", "src"), { recursive: true })
			writeFileSync(join(args[3], "platformio.ini"), "")
			writeFileSync(join(args[3], "FluidNC", "src", "Main.cpp"), "")
		}
		if (args[0] === "pkg" && opts.env?.PLATFORMIO_CORE_DIR) {
			mkdirSync(join(opts.env.PLATFORMIO_CORE_DIR, "platforms", "espressif32"), { recursive: true })
			writeFileSync(join(opts.env.PLATFORMIO_CORE_DIR, "platforms", "espressif32", "platform.json"), JSON.stringify({ version: "55.03.39" }))
		}
		return 0
	}
	assert.equal(installedDomains(home).includes("fluidnc"), false)
	const r = await installDomain("fluidnc", { home, exec, log: () => {} })
	assert.equal(r.installed, true)
	assert.ok(calls.some((c) => c.argv[0] === "git" && c.argv.includes("checkout") && c.argv.includes("5b8fbfd0780979463f972c4fca39275795be96e5")))
	const pkg = calls.find((c) => c.argv.join(" ").endsWith("pkg install -e wifi"))
	assert.equal(pkg?.core, core, "FluidNC's platform goes into its own PlatformIO home, not the shared ~/.platformio")
	assert.ok(installedDomains(home).includes("fluidnc"))
	assert.equal((await installDomain("fluidnc", { home, exec, log: () => {} })).installed, false)
})

test("marlin: a shallow clone of its 2.1.3 tag, held to the pinned commit; installed by the files its builds use", async () => {
	const home = tempDir()
	mkdirSync(join(home, ".venv", "bin"), { recursive: true })
	writeFileSync(join(home, ".venv", "bin", "pio"), "")
	const calls: string[][] = []
	const exec = async (cmd: string, all: string[]) => {
		const args = cmd === "git" ? own(all) : all
		calls.push([cmd, ...args])
		if (cmd === "git" && args[0] === "clone") {
			const dest = args.at(-1)!
			mkdirSync(join(dest, "Marlin", "src"), { recursive: true })
			writeFileSync(join(dest, "platformio.ini"), "")
			writeFileSync(join(dest, "Marlin", "src", "MarlinCore.cpp"), "")
		}
		return 0
	}
	assert.equal(installedDomains(home).includes("marlin"), false)
	const r = await installDomain("marlin", { home, exec, log: () => {} })
	assert.equal(r.installed, true)
	assert.match(r.note, /GPLv3, local only/)
	const clone = calls.find((c) => c[0] === "git" && c[1] === "clone")!
	assert.deepEqual(clone.slice(1, 7), ["clone", "-q", "--depth", "1", "--branch", "2.1.3"])
	assert.ok(calls.some((c) => c.includes("checkout") && c.includes("1f3bcf236341b088251353026ab3757dd101e4d4")))
	assert.ok(installedDomains(home).includes("marlin"))
	assert.equal((await installDomain("marlin", { home, exec, log: () => {} })).installed, false)
})

// BRI-33: a CNC pack that's here says what it takes on disk, and `setup remove` takes it off as it came: its own
// folders only, never another pack's or the shared tools.
test("a CNC pack's size on disk in the listing; setup remove frees exactly its folders; the general tools aren't removable", async () => {
	const home = tempDir()
	const put = (rel: string, bytes: number) => { mkdirSync(join(home, rel, ".."), { recursive: true }); writeFileSync(join(home, rel), Buffer.alloc(bytes)) }
	put("tools/FluidNC/FluidNC/src/Main.cpp", 2_000_000)
	put("tools/pio-fluidnc/platforms/espressif32/x.a", 3_000_000)
	put("tools/Marlin/Marlin/src/MarlinCore.cpp", 999_990)
	put("tools/Marlin/platformio.ini", 10)
	put("tools/node/node_modules/.bin/tsci", 10)
	put(".venv/bin/pio", 10)
	assert.equal(packBytes("fluidnc", home), 5_000_000)
	assert.equal(packBytes("grblhal", home), 0)
	const listed = setupListing(home, NONE)
	assert.match(listed, /^  fluidnc +partly there +5 MB on disk /m, "a clone without its platform.json isn't installed, but it's on disk")
	assert.match(listed, /^  marlin +installed +1 MB on disk /m)
	assert.match(listed, /^  grblhal +not installed +~230 MB/m)
	assert.match(listed, /Remove: +npx bringup-mcp setup remove fluidnc marlin /)

	// A half-finished install goes too.
	put("tools/FluidNC.installing/partial", 500_000)
	assert.deepEqual(removePack("fluidnc", home), { removed: true, bytes: 5_500_000 })
	for (const gone of ["tools/FluidNC", "tools/pio-fluidnc", "tools/FluidNC.installing"]) assert.equal(existsSync(join(home, gone)), false, gone)
	assert.ok(existsSync(join(home, "tools/Marlin/Marlin/src/MarlinCore.cpp")), "another pack stays")
	assert.ok(existsSync(join(home, "tools/node/node_modules/.bin/tsci")) && existsSync(join(home, ".venv/bin/pio")), "the shared tools stay")
	assert.deepEqual(removePack("fluidnc", home), { removed: false, bytes: 0 })
	assert.equal(diskBytes(join(home, "nothing")), 0)

	// Through the CLI: the tools home is BRINGUP_HOME.
	const said: string[] = []
	const err = console.error, was = process.env.BRINGUP_HOME
	console.error = (m: string) => said.push(m)
	process.env.BRINGUP_HOME = home
	try {
		assert.equal(await setupCli(["remove", "board"]), 2)
		assert.equal(await setupCli(["remove"]), 2)
		assert.equal(await setupCli(["remove", "marlin", "grblhal"]), 0)
	} finally {
		console.error = err
		if (was === undefined) delete process.env.BRINGUP_HOME
		else process.env.BRINGUP_HOME = was
	}
	assert.match(said[0], /can't remove board: setup remove takes the CNC and printer packs \(grblhal, fluidnc, marlin\)/)
	assert.match(said.join("\n"), /marlin: removed, 1 MB freed/)
	assert.match(said.join("\n"), /grblhal: not installed, nothing to remove/)
	assert.equal(existsSync(join(home, "tools/Marlin")), false)
})
