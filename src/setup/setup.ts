// `npm run setup`: the README's Install steps, in order, skipping what is already there. Repo-local only (.venv,
// tools/node, tools/qemu); the exceptions are the ones the README names: PlatformIO's ~/.platformio and Docker's image
// store. Never sudo, never system-wide. Optional parts only behind their flags (--robotics: QEMU and MuJoCo for robots; --qemu, --wokwi, --renode,
// --vendors).
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { WOKWI_CHIPS, WOKWI_CLI } from "../tools/wokwi.ts"

export interface Probe {
	nodeVersion: string
	// A quick command whose exit code answers a question (uv --version, docker info).
	check(cmd: string, args: string[]): Promise<{ code: number; out: string }>
	// Whether a step's result is already on this machine.
	present(step: StepId): Promise<boolean>
	// Runs an install command with its output shown; resolves to the exit code.
	install(cmd: string, args: string[]): Promise<number>
	log(line: string): void
	// For --wokwi (all paths relative to the repo root): "<os>-<arch>", file checks, the download and its placing.
	platform?: string
	exists?(path: string): Promise<boolean>
	sha256?(path: string): Promise<string | null>
	download?(url: string, to: string): Promise<boolean>
	// Moves a verified download into place and makes it executable.
	place?(from: string, to: string): Promise<void>
	remove?(path: string): Promise<void>
}

export type StepId = "python" | "tscircuit" | "kicad" | "freerouting" | "toolchain" | "qemu" | "renode" | "vendors" | "robotics"

interface Step {
	id: StepId
	name: string
	commands: [string, string[]][]
}

// The same commands and pins as the README's Install block.
// libslirp 4.7.0 as Ubuntu 24.04 ships it (security update 1ubuntu3.1): the build the tested QEMU runs with, byte for byte.
const SLIRP_URL = "http://archive.ubuntu.com/ubuntu/pool/main/libs/libslirp/libslirp0_4.7.0-1ubuntu3.1_amd64.deb"
const SLIRP_SHA256 = "4efa2d1c509de4d10fe965e86a3d864bf542996caf476d9111fd882c73857164"
const FREEROUTING_URL = "https://github.com/freerouting/freerouting/releases/download/v2.5.0/freerouting-2.5.0.jar"
const FREEROUTING_SHA256 = "f6f51bb02245e8e717f9359bd260cc9c5c0b1bc0acc8b7cb2cd5b8ffeb5de3c7"

export const INSTALL: Step[] = [
	{
		id: "python",
		name: "python tools (.venv)",
		commands: [
			["uv", ["venv", "--allow-existing", "--python", "3.12", ".venv"]],
			["uv", ["pip", "install", "--python", ".venv/bin/python", "platformio==6.2.0", "build123d==0.13.0"]],
		],
	},
	// From the tested lockfile (src/setup/tools-node): pinning tscircuit alone let its own dependencies float, and a fresh
	// clone got @tscircuit/cli 0.1.2480 for the tested 0.1.2423, whose rover board no longer built (21 Nov 2026).
	{ id: "tscircuit", name: "tscircuit + bun (tools/node)", commands: [["bash", ["-c", "set -e; mkdir -p tools/node && cp src/setup/tools-node/package.json src/setup/tools-node/package-lock.json tools/node/ && npm ci --prefix tools/node"]]] },
	{ id: "kicad", name: "KiCad 10 (Docker image)", commands: [["docker", ["pull", "kicad/kicad:10.0"]]] },
	// The router a board falls back to when tscircuit's can't finish it (tools/freerouting.ts): the release jar, checked
	// by sha256, and the Java 25 it needs, in a container. Never installed before, so on a new machine every board that
	// needed it failed to build (the reference rover on a fresh clone, 21 Nov 2026).
	{
		id: "freerouting",
		name: "Freerouting 2.5.0 (tools/, Java 25 image)",
		commands: [
			["bash", ["-c", `set -e; mkdir -p tools && curl -fL -o tools/freerouting-2.5.0.jar.part ${FREEROUTING_URL} && echo "${FREEROUTING_SHA256}  tools/freerouting-2.5.0.jar.part" | sha256sum -c - && mv tools/freerouting-2.5.0.jar.part tools/freerouting-2.5.0.jar`]],
			["docker", ["pull", "eclipse-temurin:25-jre"]],
		],
	},
	// The C3's and the S3's: a robot that moves up to the ESP32-S3 (contract/mcu-move.ts) builds the rover template's
	// esp32s3 env, and without its Xtensa toolchain installed here the first such run downloaded it mid-run.
	{ id: "toolchain", name: "ESP32-C3 and ESP32-S3 toolchains (PlatformIO)", commands: [[".venv/bin/pio", ["pkg", "install", "-d", "templates/fw", "-e", "esp32c3"]], [".venv/bin/pio", ["pkg", "install", "-d", "templates/fw-rover", "-e", "esp32s3"]]] },
]

// Robots only (docs/mechanics.md): MuJoCo for the simulated drive. Its own step behind --robotics (domain isolation,
// 14 Nov 2026), so a PCB-only machine never installs it and a failed install can't cost the case and firmware tools.
export const ROBOTICS: Step = {
	id: "robotics",
	name: "robot simulation (MuJoCo in .venv)",
	commands: [["uv", ["pip", "install", "--python", ".venv/bin/python", "mujoco==3.17.0"]]],
}

// docs/details.md "Firmware emulation": Espressif's prebuilt QEMU into tools/qemu, and libslirp fetched user-level with
// `apt download` (no install, no sudo).
// Both machines from one release: riscv32 for the ESP32-C3, xtensa for the ESP32 and ESP32-S3 (src/tools/qemu.ts); each
// tarball unpacks into tools/qemu (bin/ and share/ side by side).
const QEMU_RELEASE = "https://github.com/espressif/qemu/releases/download/esp-develop-9.2.2-20260417"
const QEMU_URLS = ["riscv32", "xtensa"].map((a) => `${QEMU_RELEASE}/qemu-${a}-softmmu-esp_develop_9.2.2_20260417-x86_64-linux-gnu.tar.xz`)
export const QEMU: Step = {
	id: "qemu",
	name: "QEMU (tools/qemu)",
	commands: [
		...QEMU_URLS.map((url): [string, string[]] => ["bash", ["-c", `set -e; mkdir -p tools && cd tools && curl -fL -o qemu.tar.xz ${url} && tar xf qemu.tar.xz && rm qemu.tar.xz`]]),
		// QEMU's libslirp from a pinned package, checked by sha256: `apt download` needed apt's package lists, which a fresh
		// or minimal machine doesn't have and can't refresh without root (the clean-machine run, 22 Nov 2026: exited 100).
		["bash", ["-c", `set -e; d=$(mktemp -d); curl -fL -o $d/s.deb ${SLIRP_URL}; echo "${SLIRP_SHA256}  $d/s.deb" | sha256sum -c -; (cd $d && dpkg -x s.deb x); mkdir -p tools/qemu/lib; cp -a $d/x/usr/lib/x86_64-linux-gnu/libslirp.so.0* tools/qemu/lib/; rm -rf $d`]],
	],
}

// Renode (docs/mcu.md, Simulation): the portable Linux build into tools/renode; it boots STM32 and nRF52 firmware.
export const RENODE_VERSION = "1.17.0"
const RENODE_URL = `https://github.com/renode/renode/releases/download/v${RENODE_VERSION}/renode-${RENODE_VERSION}.linux-portable.tar.gz`
export const RENODE: Step = {
	id: "renode",
	name: `Renode ${RENODE_VERSION} (tools/renode)`,
	commands: [["bash", ["-c", `set -e; mkdir -p tools/renode && cd tools/renode && curl -fL -o r.tar.gz ${RENODE_URL} && tar xzf r.tar.gz && rm r.tar.gz`]]],
}

// The other vendors' firmware toolchains and chip data (docs/mcu.md): PlatformIO's STM32, RP2040 and nRF52 platforms
// (into ~/.platformio, as the ESP32 one), and ST's open pin data (BSD-3-Clause) the STM32 profiles are generated from.
export const VENDOR_PLATFORMS = ["platformio/ststm32@19.6.0", "platformio/raspberrypi@1.20.0", "platformio/nordicnrf52@11.0.0"]
export const VENDORS: Step = {
	id: "vendors",
	name: "STM32, RP2040 and nRF52 toolchains + ST pin data",
	commands: [
		...VENDOR_PLATFORMS.map((p): [string, string[]] => [".venv/bin/pio", ["pkg", "install", "-g", "-p", p]]),
		["bash", ["-c", "set -e; mkdir -p tools/vendor && cd tools/vendor && [ -d STM32_open_pin_data ] || (git clone --depth 1 --filter=blob:none --sparse https://github.com/STMicroelectronics/STM32_open_pin_data.git && cd STM32_open_pin_data && git sparse-checkout set mcu)"]],
	],
}

export async function checkPrerequisites(probe: Probe, flags: { qemu?: boolean; robotics?: boolean } = {}): Promise<string[]> {
	const problems: string[] = []
	const major = Number(probe.nodeVersion.split(".")[0])
	if (major !== 24) problems.push(`Node 24 is needed (this is Node ${probe.nodeVersion}): install Node 24, then re-run.`)
	if ((await probe.check("uv", ["--version"])).code !== 0) problems.push("uv isn't installed: install it from https://docs.astral.sh/uv/ (user-level), then re-run.")
	const docker = await probe.check("docker", ["info"])
	if (docker.code !== 0) {
		if (/ENOENT|not found/i.test(docker.out)) problems.push("Docker isn't installed: install Docker, then re-run (KiCad and ngspice run in its kicad/kicad:10.0 image).")
		else if (/permission denied/i.test(docker.out)) problems.push("Docker needs sudo here: it must work without sudo (add yourself to the docker group, log in again), then re-run.")
		else problems.push("Docker isn't running: start it, then re-run.")
	}
	// The CAD kernel under build123d (OCP) loads the system's libGL; a desktop Linux has it, a minimal image doesn't (the
	// clean-machine run, node:24-bookworm, 22 Nov 2026: every case and chassis build failed on "libGL.so.1: cannot open
	// shared object file"). It is a system library, so it is named here with its install command, never installed.
	if ((await probe.check("bash", ["-c", "ldconfig -p 2>/dev/null | grep -q 'libGL.so.1 ' || ls /usr/lib/x86_64-linux-gnu/libGL.so.1 /usr/lib64/libGL.so.1 2>/dev/null | grep -q ."])).code !== 0)
		problems.push("libGL isn't installed (the CAD kernel for cases and chassis needs it): install the libgl1 package (Debian/Ubuntu) with your package manager, then re-run.")
	// Espressif's QEMU links SDL2 (its display, unused here, still loaded at start): a desktop has it, a minimal image
	// doesn't, and QEMU then didn't start, so a robot's drive was "not run" (the clean-machine run, 22 Nov 2026). Its own
	// dependencies (X11, Wayland, ALSA, ...) are too many to fetch user-level, so it is named, only when QEMU is wanted.
	if ((flags.qemu || flags.robotics) && (await probe.check("bash", ["-c", "ldconfig -p 2>/dev/null | grep -q 'libSDL2-2.0.so.0 '"])).code !== 0)
		problems.push("SDL2 isn't installed (Espressif's QEMU, for the robots' simulated drive, needs it): install the libsdl2-2.0-0 package (Debian/Ubuntu) with your package manager, then re-run.")
	return problems
}

export interface SetupSummary {
	ok: boolean
	lines: string[]
}

export async function runSetup(probe: Probe, flags: { qemu?: boolean; wokwi?: boolean; renode?: boolean; vendors?: boolean; robotics?: boolean }): Promise<SetupSummary> {
	const problems = await checkPrerequisites(probe, flags)
	if (problems.length > 0) {
		for (const p of problems) probe.log(p)
		return { ok: false, lines: problems }
	}
	const lines: string[] = []
	let ok = true
	const doStep = async (step: Step) => {
		if (await probe.present(step.id)) return lines.push(`${step.name}: already there`)
		probe.log(`setup: ${step.name}`)
		for (const [cmd, args] of step.commands) {
			const code = await probe.install(cmd, args)
			if (code !== 0) {
				ok = false
				return lines.push(`${step.name}: FAILED (${[cmd, ...args].join(" ").slice(0, 120)} exited ${code})`)
			}
		}
		lines.push(`${step.name}: installed`)
	}
	for (const step of INSTALL) await doStep(step)
	// A robot needs both halves of its simulation, the firmware's (QEMU) and the body's (MuJoCo): --robotics installs
	// both, one flag (it took --qemu --robotics before; the user, 17 Nov 2026: "as simple as possible to setup on a new
	// machine"). A PCB-only setup still installs neither MuJoCo nor anything else of the robots' (domain isolation, 14
	// Nov 2026); --qemu alone adds the firmware emulation for boards.
	if (flags.robotics || flags.qemu) await doStep(QEMU)
	else lines.push(`${QEMU.name}: ${(await probe.present("qemu")) ? "already there" : "not installed (robots: npm run setup -- --robotics; boards only: -- --qemu)"}`)
	if (flags.robotics) await doStep(ROBOTICS)
	else lines.push(`${ROBOTICS.name}: ${(await probe.present(ROBOTICS.id)) ? "already there" : "not installed (robots: npm run setup -- --robotics)"}`)
	for (const [step, flag, hint] of [[RENODE, flags.renode, "--renode"], [VENDORS, flags.vendors, "--vendors"]] as const) {
		if (flag) await doStep(step)
		else lines.push(`${step.name}: ${(await probe.present(step.id)) ? "already there" : `not installed (optional: npm run setup -- ${hint})`}`)
	}
	const wokwi = await wokwiStep(probe, Boolean(flags.wokwi))
	ok &&= wokwi.ok
	lines.push(wokwi.line)
	return { ok, lines }
}

// Wokwi's CLI, pinned by src/tools/wokwi.ts (WOKWI_CLI, WOKWI_CHIPS): the one source of truth with the simulator. The
// download is checked against the pinned sha256 before it is put in place; then each sensor chip is compiled once
// (the first compile fetches a WASI SDK into ~/.wokwi, about 360 MB). The token (WOKWI_CLI_TOKEN) is the user's to add.
const chipOut = (c: string) => `tools/wokwi-cli/chips/${c}.chip.wasm`

async function wokwiStep(probe: Probe, wanted: boolean): Promise<{ ok: boolean; line: string }> {
	const name = `Wokwi CLI ${WOKWI_CLI.version} (tools/wokwi-cli)`
	const has = async (p: string) => (await probe.exists?.(p)) ?? false
	const binaryOk = async () => (await has(WOKWI_CLI.dest)) && (await probe.sha256?.(WOKWI_CLI.dest)) === WOKWI_CLI.sha256
	const missingChips = async () => {
		const out: string[] = []
		for (const c of WOKWI_CHIPS) if (!(await has(chipOut(c)))) out.push(c)
		return out
	}
	if (!wanted) {
		const ready = (await binaryOk()) && (await missingChips()).length === 0
		return { ok: true, line: `${name}: ${ready ? "already there" : "not installed (optional: npm run setup -- --wokwi, plus WOKWI_CLI_TOKEN in .env)"}` }
	}
	if (probe.platform !== "linux-x64") return { ok: false, line: `Wokwi CLI: linux x64 only for now (this is ${probe.platform}); no other release asset is pinned` }
	const chips = await missingChips()
	const binary = await binaryOk()
	if (binary && chips.length === 0) return { ok: true, line: `${name}: already there` }
	if (!binary) {
		probe.log(`setup: ${name}`)
		const tmp = `${WOKWI_CLI.dest}.download`
		if (!(await probe.download!(WOKWI_CLI.url, tmp))) return { ok: false, line: `${name}: FAILED (download of ${WOKWI_CLI.url})` }
		const got = await probe.sha256!(tmp)
		if (got !== WOKWI_CLI.sha256) {
			await probe.remove!(tmp)
			return { ok: false, line: `${name}: FAILED (sha256 mismatch: got ${got}, pinned ${WOKWI_CLI.sha256})` }
		}
		await probe.place!(tmp, WOKWI_CLI.dest)
	}
	for (const c of chips) {
		const code = await probe.install(WOKWI_CLI.dest, ["chip", "compile", "-o", chipOut(c), `templates/wokwi/chips/${c}.chip.c`])
		if (code !== 0) return { ok: false, line: `${name}: FAILED (chip compile ${c} exited ${code})` }
	}
	return { ok: true, line: `${name}: installed` }
}

// What "present" means on this machine, step by step.
export function presentOn(root: string, check: Probe["check"]): Probe["present"] {
	const pioHome = process.env.PLATFORMIO_CORE_DIR ?? join(homedir(), ".platformio")
	const version = (path: string) => {
		try {
			return JSON.parse(readFileSync(path, "utf8")).version as string
		} catch {
			return null
		}
	}
	return async (step) => {
		if (step === "python") {
			const r = await check(join(root, ".venv/bin/python"), ["-c", "import importlib.metadata as m; print(m.version('platformio'), m.version('build123d'))"])
			return r.code === 0 && r.out.trim() === "6.2.0 0.13.0"
		}
		if (step === "robotics") return (await check(join(root, ".venv/bin/python"), ["-c", "import importlib.metadata as m; print(m.version('mujoco'))"])).out.trim() === "3.17.0"
		if (step === "tscircuit") {
			// Every package at the lockfile's version (a tools/node installed before the lockfile, with a newer @tscircuit/cli,
			// is reinstalled from it).
			const lock = JSON.parse(readFileSync(join(root, "src/setup/tools-node/package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> }
			return ["tscircuit", "bun", "@tscircuit/cli"].every((n) => version(join(root, "tools/node/node_modules", n, "package.json")) === lock.packages[`node_modules/${n}`]?.version)
		}
		if (step === "kicad") return (await check("docker", ["image", "inspect", "kicad/kicad:10.0"])).code === 0
		if (step === "freerouting") return existsSync(join(root, "tools/freerouting-2.5.0.jar")) && (await check("docker", ["image", "inspect", "eclipse-temurin:25-jre"])).code === 0
		if (step === "toolchain")
			return (
				version(join(pioHome, "platforms/espressif32/platform.json")) === "8.0.0" &&
				existsSync(join(pioHome, "packages/toolchain-riscv32-esp")) &&
				existsSync(join(pioHome, "packages/toolchain-xtensa-esp-elf")) &&
				existsSync(join(pioHome, "packages/framework-arduinoespressif32")) &&
				existsSync(join(root, "templates/fw/.pio/libdeps/esp32c3/NimBLE-Arduino"))
			)
		if (step === "renode") return existsSync(join(root, "tools/renode", `renode_${RENODE_VERSION}-portable`, "renode"))
		if (step === "vendors")
			return ["ststm32", "raspberrypi", "nordicnrf52"].every((p) => existsSync(join(pioHome, "platforms", p))) && existsSync(join(root, "tools/vendor/STM32_open_pin_data/mcu"))
		return ["riscv32", "xtensa"].every((a) => existsSync(join(root, `tools/qemu/bin/qemu-system-${a}`))) && existsSync(join(root, "tools/qemu/lib"))
	}
}
