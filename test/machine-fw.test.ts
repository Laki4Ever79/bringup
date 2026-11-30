// The firmware a CNC runs (src/tools/machine-fw.ts): PlatformIO's sizes read, the report's lines, and "not run" where
// the firmware can't be built here (grblHAL on the ESP32, FluidNC without its platform).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { buildMachineFirmware, fluidncReady, machineFwLines, pioSizes } from "../src/tools/machine-fw.ts"
import { CNC_FLUIDNC_DESIGN, CNC_MACHINE, CNC_TARGETS } from "../src/inference/scripts.ts"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { fixtureContract } from "./fixture.ts"

test("PlatformIO's RAM and flash percent; the report's lines for built, failed and not run", () => {
	const out = "RAM:   [==        ]  20.9% (used 68352 bytes from 327680 bytes)\nFlash: [==========]  97.1% (used 1908920 bytes from 1966080 bytes)\n"
	assert.deepEqual(pioSizes(out), { ramPct: 20.9, flashPct: 97.1 })
	assert.deepEqual(machineFwLines({ revision: 12, dir: "d", firmware: "fluidnc", result: "built", ramPct: 20.9, flashPct: 97.1, ms: 87_000, fsImage: "x" }), ["- Machine firmware (FluidNC, rev 12): builds, RAM 20.9%, flash 97.1% in 87 s; config.yaml in its LittleFS image"])
	assert.deepEqual(machineFwLines({ revision: 3, dir: "d", firmware: "grblhal", result: "failed", reason: "map.h:4: error: x" }), ["- Machine firmware (grblHAL, rev 3): does NOT build: map.h:4: error: x"])
	assert.match(machineFwLines({ revision: 3, dir: "d", firmware: "fluidnc", result: "not run", reason: "no platform" })[0], /not built \(no platform\)/)
})

test("not run: grblHAL on the ESP32 names the fix; FluidNC without its platform says what is missing", async () => {
	const b = fixtureContract()
	const s = (firmware: "grblhal" | "fluidnc") => ({ ...b, values: { ...b.values, ...CNC_FLUIDNC_DESIGN, cncTargets: CNC_TARGETS, cnc: { ...CNC_MACHINE, firmware } } }) as ContractSnapshot
	const empty = mkdtempSync(join(tmpdir(), "bringup-mfw-"))
	const g = await buildMachineFirmware(empty, s("grblhal"), join(empty, "out"))
	assert.equal(g.result, "not run")
	assert.match(g.reason!, /builds grblHAL for the STM32F4.*ESP32-WROOM-32E/)
	assert.equal(fluidncReady(empty), false)
	const f = await buildMachineFirmware(empty, s("fluidnc"), join(empty, "out"))
	assert.equal(f.result, "not run")
	assert.match(f.reason!, /FluidNC or its pinned platform .* isn't installed.*npx bringup-mcp setup fluidnc \(.*about 2\.9 GB/)
})

test("FluidNC's copy keeps the clone's installed libraries and drops only an earlier build; complete libraries seed the clone once", async () => {
	const { fluidncCopyFilter, libdepsComplete, seedLibdeps, FLUIDNC_LIBS } = await import("../src/tools/machine-fw.ts")
	const { mkdirSync } = await import("node:fs")
	assert.equal(fluidncCopyFilter("/x/FluidNC/.pio/build"), false)
	assert.equal(fluidncCopyFilter("/x/FluidNC/.pio/libdeps"), true)
	assert.equal(fluidncCopyFilter("/x/FluidNC/.pio"), true)
	assert.equal(fluidncCopyFilter("/x/FluidNC/.git"), true)
	const t = mkdtempSync(join(tmpdir(), "bringup-libdeps-"))
	const built = join(t, "build", "libdeps"), clone = join(t, "clone", ".pio", "libdeps", "wifi")
	for (const l of FLUIDNC_LIBS) mkdirSync(join(built, l), { recursive: true })
	// The clone's install lacked TMCStepper (the registry download a build then made, and once failed).
	for (const l of FLUIDNC_LIBS.filter((x) => x !== "TMCStepper")) mkdirSync(join(clone, l), { recursive: true })
	assert.equal(libdepsComplete(clone), false)
	assert.equal(seedLibdeps(built, clone), true)
	assert.equal(libdepsComplete(clone), true)
	assert.equal(seedLibdeps(built, clone), false, "once complete, left alone")
})

test("a failed build's reason is its cause, not PlatformIO's summary, and names the full log", async () => {
	const { firstError } = await import("../src/tools/machine-fw.ts")
	const out = [
		"Library Manager: Installing TMCStepper @ >=0.7.0,<1.0.0",
		"UnknownPackageError: Could not find the package with 'TMCStepper @ >=0.7.0,<1.0.0' requirements for your system 'linux_x86_64'",
		"========================== [FAILED] Took 8.55 seconds ==========================",
		"Environment    Status    Duration",
		"-------------  --------  ------------",
		"wifi           FAILED    00:00:08.555",
	].join("\n")
	const why = firstError(out, "/r/build.log")
	assert.match(why, /^UnknownPackageError: Could not find the package with 'TMCStepper/)
	assert.doesNotMatch(why, /Took 8\.55 seconds|wifi\s+FAILED/)
	assert.match(why, /\(full output: \/r\/build\.log\)$/)
})

test("a machine-firmware build keeps its images and generated files, not the source copy it built in", async () => {
	const { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, symlinkSync, rmSync } = await import("node:fs")
	const { tmpdir } = await import("node:os")
	const { join } = await import("node:path")
	const { keepOnly } = await import("../src/tools/grblhal-build.ts")
	const dir = mkdtempSync(join(tmpdir(), "bringup-keep-"))
	const src = join(dir, "fluidnc-src")
	mkdirSync(join(src, ".pio/build/wifi"), { recursive: true })
	mkdirSync(join(src, "FluidNC/data"), { recursive: true })
	writeFileSync(join(src, ".pio/build/wifi/firmware.bin"), "fw")
	writeFileSync(join(src, "FluidNC/data/config.yaml"), "name: x")
	// Upstream's dangling .platformio-home symlink broke the gallery packer (30 Nov 2026).
	symlinkSync(join(dir, "nowhere"), join(src, ".platformio-home"))
	keepOnly(src, dir, [[".pio/build/wifi/firmware.bin", "firmware.bin"], ["FluidNC/data/config.yaml", "config.yaml"], [".pio/build/wifi/littlefs.bin", "littlefs.bin"]])
	assert.equal(readFileSync(join(dir, "firmware.bin"), "utf8"), "fw")
	assert.equal(readFileSync(join(dir, "config.yaml"), "utf8"), "name: x")
	assert.ok(!existsSync(join(dir, "littlefs.bin")), "a file the build didn't make is skipped")
	assert.ok(!existsSync(src), "the source copy is gone")
	rmSync(dir, { recursive: true, force: true })
})
