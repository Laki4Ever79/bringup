// The firmware a CNC actually runs, built from the contract (docs/cnc.md gap 11; lead-2, 28 Nov 2026: "firmware
// compiles" must mean the machine's own firmware, not Bringup's Arduino app). grblHAL: its STM32F4xx board build from
// the generated map (grblhal-build.ts, env bringup_cnc). FluidNC: its wifi build for the classic ESP32 in a copy of
// tools/FluidNC, and the LittleFS image holding the board's config.yaml (FluidNC reads it from flash at boot). "not
// run" when the clone or the platform isn't installed: FluidNC's pinned pioarduino platform is +2.86 GB (measured 27
// Nov), pulled only for FluidNC designs (the lean-dependencies rule).
import { pioBuildEnv } from "./pio-env.ts"
import { cloneSource, firmwareNotice } from "./fw-licence.ts"
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import { fluidncConfig } from "../cnc/fluidnc.ts"
import { grblhalMcuProblem } from "../cnc/grblhal.ts"
import { defaultCheckCatalog } from "../mechanics/checks.ts"
import { buildGrblhal, GRBLHAL_PACK, grblhalReady, keepOnly, pioAt } from "./grblhal-build.ts"
import { fluidncPioHome, toolAt } from "./env.ts"
import { run } from "./exec.ts"

export interface MachineFwArtifact {
	revision: number
	dir: string
	firmware: "grblhal" | "fluidnc" | "marlin" | null
	result: "built" | "failed" | "not run"
	reason?: string
	// PlatformIO's RAM and flash use, percent.
	ramPct?: number
	flashPct?: number
	ms?: number
	image?: string // the firmware binary or elf
	fsImage?: string // FluidNC's LittleFS image with config.yaml
}

export const fluidncClone = (root: string) => toolAt(root, "tools/FluidNC") ?? join(root, "tools/FluidNC")
export const FLUIDNC_PACK = "npx bringup-mcp setup fluidnc (FluidNC and its pinned ESP32 platform, about 2.9 GB, measured)"
// FluidNC's platform, pinned in its platformio.ini (pioarduino platform-espressif32 55.03.39).
const FLUIDNC_PLATFORM = "55.03.39"
// FluidNC's PlatformIO home (env.ts fluidncPioHome), in the tools folder its clone is in.
export const fluidncCore = (root: string) => fluidncPioHome(dirname(fluidncClone(root)))
export function fluidncReady(root: string): boolean {
	if (!existsSync(join(fluidncClone(root), "platformio.ini")) || !existsSync(pioAt(root))) return false
	try {
		return String(JSON.parse(readFileSync(join(fluidncCore(root), "platforms/espressif32/platform.json"), "utf8")).version).startsWith(FLUIDNC_PLATFORM)
	} catch {
		return false
	}
}

// "RAM:   [==        ]  20.9% (used ...)" and "Flash: [...]  97.1% (...)" from PlatformIO's size report.
export function pioSizes(out: string): { ramPct?: number; flashPct?: number } {
	const pct = (what: string) => {
		const m = new RegExp(`${what}:\\s*\\[[^\\]]*\\]\\s*([\\d.]+)%`).exec(out)
		return m ? Number(m[1]) : undefined
	}
	return { ramPct: pct("RAM"), flashPct: pct("Flash") }
}

// The first lines of a failed build that say why (a compiler error, a missing file), for the report and the owner.
// Why a build failed, for the report and the owner: the lines that say so (a compiler or linker error, a missing file, a
// library or package that didn't install, an exception), not PlatformIO's "[FAILED] Took 8.55 seconds" summary, which
// was all a failed FluidNC build said (CNC mocks, 28-29 Nov 2026). The whole output stays in build.log beside it.
export function firstError(out: string, log?: string): string {
	const lines = out.split("\n").map((l) => l.trim()).filter(Boolean)
	const said = lines.filter((l) => !/^=+ \[FAILED\]|^Environment\s+Status|^-+\s+-+|\s(FAILED|SUCCESS)\s+\d\d:\d\d|^=+ \d+ (failed|succeeded)/.test(l))
	const cause = said.filter((l) => /error:|Error[: ]|No such file|not found|cannot|could not|couldn't|Exception|Traceback|failed to|Failed to|UnknownPackageError|LockFile/i.test(l)).slice(0, 4)
	const why = (cause.length ? cause : said.slice(-3)).join("; ").slice(0, 500)
	return log ? `${why} (full output: ${log})` : why
}

// FluidNC's libraries, by the folder each installs into: its platformio.ini's lib_deps for the wifi env (TMCStepper
// from the registry, two from GitHub). Builds that copied the clone without them downloaded all six every time, and
// one download failing (TMCStepper, 28 Nov 2026, beside another PlatformIO build) failed the build in 11 s.
export const FLUIDNC_LIBS = ["TMCStepper", "JsonStreamingParser", "AsyncTCP", "ESPAsyncWebServer", "Unity", "ESP8266 and ESP32 OLED driver for SSD1306 displays"]
export const libdepsComplete = (dir: string) => FLUIDNC_LIBS.every((l) => existsSync(join(dir, l)))
// The clone's copy for a build: everything but an earlier build's output (its installed libraries come along).
export const fluidncCopyFilter = (p: string) => !/[/\\]\.pio[/\\]build$/.test(p)
// A build's complete libraries into the clone, when the clone's are incomplete: written beside and renamed in, so a
// build copying the clone meanwhile never sees half a folder.
export function seedLibdeps(from: string, to: string): boolean {
	if (!libdepsComplete(from) || libdepsComplete(to)) return false
	const tmp = `${to}.seeding-${process.pid}`
	try {
		mkdirSync(dirname(to), { recursive: true })
		cpSync(from, tmp, { recursive: true })
		rmSync(to, { recursive: true, force: true })
		renameSync(tmp, to)
		return true
	} catch {
		rmSync(tmp, { recursive: true, force: true })
		return false
	}
}

export async function buildMachineFirmware(root: string, s: ContractSnapshot, dir: string): Promise<Omit<MachineFwArtifact, "revision" | "dir">> {
	const fw = s.values.cnc?.firmware ?? null
	const t0 = Date.now()
	if (fw === "grblhal") {
		const mcu = grblhalMcuProblem(s.values.parts ?? [])
		if (mcu) return { firmware: fw, result: "not run", reason: mcu }
		if (!grblhalReady(root)) return { firmware: fw, result: "not run", reason: `grblHAL's STM32F4xx clone or PlatformIO isn't installed, so the machine's firmware isn't built: ${GRBLHAL_PACK}` }
		const r = buildGrblhal({ root, dir, s, env: "bringup_cnc" })
		const log = join(dir, "build.log")
		writeFileSync(log, r.out)
		return r.ok ? { firmware: fw, result: "built", ...pioSizes(r.out), ms: Date.now() - t0, image: r.elf } : { firmware: fw, result: "failed", reason: firstError(r.out, log), ms: Date.now() - t0 }
	}
	if (fw === "fluidnc") {
		if (!fluidncReady(root)) return { firmware: fw, result: "not run", reason: `FluidNC or its pinned platform (pioarduino ${FLUIDNC_PLATFORM}) isn't installed, so the machine's firmware isn't built: ${FLUIDNC_PACK}` }
		const cat = defaultCheckCatalog()
		const config = cat ? fluidncConfig(s, cat.mech) : null
		if (!config) return { firmware: fw, result: "failed", reason: "no config.yaml: the machine's pins or numbers are incomplete" }
		const src = join(dir, "fluidnc-src")
		mkdirSync(dir, { recursive: true })
		// The clone with its .git (its version script reads it) and its installed libraries, without an earlier build.
		cpSync(fluidncClone(root), src, { recursive: true, filter: fluidncCopyFilter })
		mkdirSync(join(src, "FluidNC/data"), { recursive: true })
		writeFileSync(join(src, "FluidNC/data/config.yaml"), config)
		// Its build flags run `python git-version.py`: the venv's python first on PATH (there is no bare `python` beside it).
		const pio = pioAt(root)
		const env = { PATH: `${dirname(pio)}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`, PLATFORMIO_CORE_DIR: fluidncCore(root), PLATFORMIO_BUILD_FLAGS: pioBuildEnv(src, "", { ...process.env, PLATFORMIO_CORE_DIR: fluidncCore(root) }).PLATFORMIO_BUILD_FLAGS }
		const bin = join(src, ".pio/build/wifi/firmware.bin")
		let b = await run(pio, ["run", "-e", "wifi"], { cwd: src, timeoutMs: 30 * 60_000, env })
		// A library that failed to download (the registry, GitHub, another PlatformIO beside it) fails the build before
		// it compiles anything: once more, while the libraries are incomplete.
		// Also once more when it failed fast (under 2 min, before compiling much): a FluidNC build failed in 8.5 s on a full
		// set of libraries beside other work (29 Nov 2026) and built alone in the same folder. A real compile error fails
		// the same way twice; the reason says it was retried.
		let retried = false
		if ((b.code !== 0 || !existsSync(bin)) && (!libdepsComplete(join(src, ".pio/libdeps/wifi")) || Date.now() - t0 < 120_000)) {
			retried = true
			b = await run(pio, ["run", "-e", "wifi"], { cwd: src, timeoutMs: 30 * 60_000, env })
		}
		const out = b.stdout + b.stderr
		const log = join(dir, "build.log")
		writeFileSync(log, out)
		const keep: [string, string][] = [["FluidNC/data/config.yaml", "config.yaml"], [".pio/build/wifi/firmware.bin", "firmware.bin"], [".pio/build/wifi/bootloader.bin", "bootloader.bin"], [".pio/build/wifi/partitions.bin", "partitions.bin"], [".pio/build/wifi/littlefs.bin", "littlefs.bin"]]
		if (b.code !== 0 || !existsSync(bin)) {
			const reason = `${retried ? "failed twice: " : ""}${firstError(out, log)}`
			keepOnly(src, dir, keep)
			return { firmware: fw, result: "failed", reason, ms: Date.now() - t0 }
		}
		// The first build's complete libraries go back into the clone: later builds copy them and download nothing.
		seedLibdeps(join(src, ".pio/libdeps/wifi"), join(fluidncClone(root), ".pio/libdeps/wifi"))
		// The app's images are kept before the filesystem build: `-t buildfs` leaves .pio/build/wifi without firmware.bin
		// (pioarduino 55.03.39; the gallery's FluidNC rebuild of 1 Dec 2026 reported "built" with no image).
		for (const [from, to] of keep.filter(([, to]) => to !== "littlefs.bin")) {
			if (!existsSync(join(src, from))) continue
			mkdirSync(dir, { recursive: true })
			cpSync(join(src, from), join(dir, to))
		}
		const fs = await run(pio, ["run", "-e", "wifi", "-t", "buildfs"], { cwd: src, timeoutMs: 10 * 60_000, env })
		const hasFs = fs.code === 0 && existsSync(join(src, ".pio/build/wifi/littlefs.bin"))
		keepOnly(src, dir, keep.filter(([from]) => existsSync(join(src, from))))
		if (!existsSync(join(dir, "firmware.bin"))) return { firmware: fw, result: "failed", reason: "the build left no firmware.bin", ms: Date.now() - t0 }
		// The image is GPL-3.0 as a whole (FluidNC): its NOTICE names FluidNC's source at the commit it was built from, and
		// the ESP32 core's LGPL (lead-6's licence audit, L1).
		writeFileSync(join(dir, "NOTICE"), firmwareNotice("fluidnc", { source: cloneSource(fluidncClone(root)) ?? undefined }))
		return { firmware: fw, result: "built", ...pioSizes(out), ms: Date.now() - t0, image: join(dir, "firmware.bin"), ...(hasFs ? { fsImage: join(dir, "littlefs.bin") } : {}) }
	}
	if (fw === "marlin") return { firmware: fw, result: "not run", reason: "Marlin's build from the contract isn't written yet (docs/printer.md gap 11)" }
	return { firmware: fw, result: "not run", reason: "the machine names no firmware (cnc.firmware)" }
}

export function machineFwLines(a: MachineFwArtifact | undefined): string[] {
	if (!a) return []
	const name = a.firmware === "fluidnc" ? "FluidNC" : a.firmware === "grblhal" ? "grblHAL" : "firmware"
	if (a.result === "not run") return [`- Machine firmware (${name}): not built (${a.reason})`]
	if (a.result === "failed") return [`- Machine firmware (${name}, rev ${a.revision}): does NOT build: ${a.reason}`]
	const size = [a.ramPct !== undefined ? `RAM ${a.ramPct}%` : null, a.flashPct !== undefined ? `flash ${a.flashPct}%` : null].filter(Boolean).join(", ")
	return [`- Machine firmware (${name}, rev ${a.revision}): builds${size ? `, ${size}` : ""}${a.ms !== undefined ? ` in ${Math.round(a.ms / 1000)} s` : ""}${a.fsImage ? "; config.yaml in its LittleFS image" : ""}`]
}
