import { STUDIO } from "./brand/names.js"
import { evidenceDir, LEVELS, moduleStatus } from "./modules/library.ts"
import { cliPaidGate } from "./system/plan-gate.ts"
import { createInterface } from "node:readline/promises"
import "./env/load-env.ts"
import { loadSpec, missingPaths, specErrors } from "./system/spec.ts"
import { discoverLibrary } from "./parts-library/library.ts"
import { runSystem } from "./system/run.ts"
import { addedForYou } from "./contract/added.ts"
import { checkedSnapshot } from "./contract/checked.ts"
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { missingBuilders } from "./tools/stubs.ts"
import { studioConnector } from "./connector/client.ts"
import { readToken } from "./connector/login.ts"
import { connectorCli } from "./connector/cli.ts"
import { fileURLToPath } from "node:url"
import { missingTools, simulationLine } from "./report.ts"
import { ledgerPath, spendCap, spentUsd } from "./inference/spend.ts"
import { simulateFirmware } from "./tools/wokwi.ts"
import { ROOT, runDesign } from "./run.ts"
import { driftStatusLines, readDrift } from "./runner/drift.ts"
import { linkedStatusLines, linkRun } from "./runner/linked.ts"
import { continueSeed } from "./runner/continue.ts"
import { recordRunPlan } from "./runner/plan-actual.ts"
import type { ContractSnapshot } from "./contract/types.ts"
import { describeEnv, detectEnvironment, type Env } from "./tools/env.ts"
import { prepareToolchain } from "./tools/toolchain.ts"
import { openBench } from "./bench/open.ts"
import { verifyConverted, type ConvertedModel } from "./contract/verify-model.ts"
import { buildCollectFirmware, buildFirmware, checkModelOnDevice, type DeviceModelCheck } from "./tools/firmware.ts"
import { startBridge, type BenchSource } from "./tools/bench-bridge.ts"
import { takeNoCloudFlag } from "./runner/cloud.ts"
import { mcuProfileOf } from "./mcu/profile.ts"
import { envFor, type FirmwarePurpose } from "./mcu/firmware.ts"

// The PlatformIO env a run's revision built under for this purpose: its contract's chip (envFor), esp32c3 without one.
function revisionEnv(runDir: string, revDir: string, purpose: FirmwarePurpose = "app"): string {
	const path = join(runDir, "contracts", `${revDir}.json`)
	const c = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null
	return envFor(mcuProfileOf(c?.values?.parts), purpose)
}

const isDirectory = (p: string) => {
	try {
		return statSync(p).isDirectory()
	} catch {
		return false
	}
}

const USAGE = "usage: npm run bringup -- status <runDir> | continue <runDir> [--rev N] [--mock] | bench-log <runDir> <serial log> | bench-stream <runDir> <device> | package <contract.json> <outDir> | link <runDir> <dir> | simulate <runDir> | verify-model <modelDir> <contract.json> [--firmware <dir> [--device]] | collect-firmware <runDir> | <brief.md> [--mock] [--no-hardware] [--no-scorecard] [--stub-missing] [--docker-toolchain] [--no-review] [--engineer-approval] [--review-rounds N] [--max-revisions N] [--max-cost <usd>] [--out <dir>] [--bench [real|fake|replay]] [--bench-replay <bench.jsonl>] [--bench-no-meter] [--bench-no-imu] [--change <request>]... [--change-delay <s>] [--stay] [--link <dir>] [--library <dir>] [--no-cloud] [--offline] | connect [--url <studio>] | listen | login [--url <studio>] | logout"

const BENCH_SOURCES = ["real", "fake", "replay"] as const

export interface CliArgs {
	briefPath: string
	mock: boolean
	noHardware: boolean
	noScorecard?: boolean
	// --stub-missing: build what this machine's tools allow, stub the rest (run.ts stubMissing).
	stubMissing?: boolean
	review: boolean
	engineerApproval: boolean
	outDir?: string
	// --library <dir>: a team part library folder (oposum-library/), instead of finding one (parts-library/library.ts).
	library?: string
	reviewRounds?: number
	// The revision budget before a run gives up (agents/consistency.ts MAX_REVISIONS by default).
	maxRevisions?: number
	// --max-cost <usd>: stop the run as "needs you" before a model call would pass this spend (inference/run-cap.ts).
	maxCostUsd?: number
	// --bench: bring-up on the desk after settling, until Ctrl-C. real falls back to a replay, then the fake bench.
	bench?: BenchSource
	benchReplay?: string
	// The fake bench without a meter: a tier-1 (pocket) bench, for trying the dashboard without hardware.
	benchNoMeter?: boolean
	// The fake bench without an MPU-6050; with benchNoMeter, a bare ESP32-S3.
	benchNoImu?: boolean
	// --change, repeatable: engineer change requests sent one at a time, each after the design has settled.
	changes?: string[]
	// Seconds to wait after each settle before the next --change goes out, so the settled design can be seen first.
	changeDelayMs?: number
	// After settling (and after the --change requests), keep taking change requests until Ctrl-C or SIGTERM.
	stay?: boolean
	// --link <dir>: commit each settled revision into this git working copy and sync its edits (runner/linked.ts).
	link?: string
}

export function parseArgs(argv: string[]): CliArgs | { error: string } {
	const outIndex = argv.indexOf("--out")
	const outDir = outIndex >= 0 ? argv[outIndex + 1] : undefined
	if (outIndex >= 0 && (!outDir || outDir.startsWith("--"))) return { error: "--out needs a directory" }
	const roundsIndex = argv.indexOf("--review-rounds")
	const reviewRounds = roundsIndex >= 0 ? Number(argv[roundsIndex + 1]) : undefined
	if (roundsIndex >= 0 && !(Number.isInteger(reviewRounds) && reviewRounds! >= 1)) return { error: "--review-rounds needs a whole number of at least 1" }
	const benchIndex = argv.indexOf("--bench")
	const benchSource = benchIndex >= 0 && (BENCH_SOURCES as readonly string[]).includes(argv[benchIndex + 1]) ? (argv[benchIndex + 1] as BenchSource) : undefined
	const replayIndex = argv.indexOf("--bench-replay")
	const benchReplay = replayIndex >= 0 ? argv[replayIndex + 1] : undefined
	if (replayIndex >= 0 && (!benchReplay || benchReplay.startsWith("--"))) return { error: "--bench-replay needs a recorded bench.jsonl" }
	const linkIndex = argv.indexOf("--link")
	const link = linkIndex >= 0 ? argv[linkIndex + 1] : undefined
	if (linkIndex >= 0 && (!link || link.startsWith("--"))) return { error: "--link needs a folder" }
	const libIndex = argv.indexOf("--library")
	const library = libIndex >= 0 ? argv[libIndex + 1] : undefined
	if (libIndex >= 0 && (!library || library.startsWith("--") || !isDirectory(library))) return { error: "--library needs a folder" }
	const changeIndexes = argv.flatMap((a, i) => (a === "--change" ? [i] : []))
	const changes = changeIndexes.map((i) => argv[i + 1]?.trim() ?? "")
	if (changes.some((c) => !c || c.startsWith("--"))) return { error: "--change needs the request text" }
	const delayIndex = argv.indexOf("--change-delay")
	const delayS = delayIndex >= 0 ? Number(argv[delayIndex + 1]) : undefined
	if (delayIndex >= 0 && !(Number.isFinite(delayS) && delayS! >= 0)) return { error: "--change-delay needs a number of seconds" }
	const capIndex = argv.indexOf("--max-revisions")
	const maxRevisions = capIndex >= 0 ? Number(argv[capIndex + 1]) : undefined
	if (capIndex >= 0 && !(Number.isInteger(maxRevisions) && maxRevisions! >= 1)) return { error: "--max-revisions needs a whole number of at least 1" }
	const costIndex = argv.indexOf("--max-cost")
	const maxCostUsd = costIndex >= 0 ? Number(argv[costIndex + 1]) : undefined
	if (costIndex >= 0 && !(argv[costIndex + 1] && Number.isFinite(maxCostUsd) && maxCostUsd! > 0)) return { error: "--max-cost needs an amount in US dollars, more than 0" }
	const valueAt = new Set([outIndex, linkIndex, libIndex, roundsIndex, replayIndex, delayIndex, capIndex, costIndex, ...changeIndexes, ...(benchSource ? [benchIndex] : [])].filter((i) => i >= 0).map((i) => i + 1))
	const briefPath = argv.find((a, i) => !a.startsWith("--") && !valueAt.has(i))
	if (!briefPath) return { error: "no brief given" }
	if (!existsSync(briefPath)) return { error: `brief not found: ${briefPath}` }
	return { briefPath, mock: argv.includes("--mock"), noHardware: argv.includes("--no-hardware"), ...(argv.includes("--no-scorecard") ? { noScorecard: true } : {}), ...(argv.includes("--stub-missing") ? { stubMissing: true } : {}), review: !argv.includes("--no-review"), engineerApproval: argv.includes("--engineer-approval"), ...(outDir ? { outDir } : {}), ...(reviewRounds ? { reviewRounds } : {}), ...(maxRevisions ? { maxRevisions } : {}), ...(maxCostUsd !== undefined ? { maxCostUsd } : {}), ...(benchIndex >= 0 || benchReplay ? { bench: benchSource ?? (benchReplay ? "replay" : "real") } : {}), ...(benchReplay ? { benchReplay } : {}), ...(argv.includes("--bench-no-meter") ? { benchNoMeter: true } : {}), ...(argv.includes("--bench-no-imu") ? { benchNoImu: true } : {}), ...(changes.length > 0 ? { changes } : {}), ...(delayS !== undefined ? { changeDelayMs: delayS * 1000 } : {}), ...(argv.includes("--stay") ? { stay: true } : {}), ...(link ? { link } : {}), ...(library ? { library: resolve(library) } : {}) }
}

// A run started by the hub or the demo (spawn-run.ts) has a stdin pipe from it: when that closes, its parent is
// gone, so a run that stays up ends instead of lingering. null when there is no such pipe (started by hand).
export function parentGone(stdin: NodeJS.ReadableStream, env: Record<string, string | undefined>): Promise<void> | null {
	if (env.BRINGUP_PARENT_PIPE !== "1") return null
	return new Promise((resolve) => {
		stdin.once("end", () => resolve())
		stdin.once("close", () => resolve())
		stdin.resume()
	})
}

// Returns the exit code: 0 settled, 2 unsettled, 1 bad arguments. A missing tool is a warning, not an exit:
// its builder reports artifact.failed and the run ends unsettled with a report naming what to install.
// --docker-toolchain (the MCP passes it on a machine without the local tools): build the toolchain image and pull KiCad's
// before the tools are looked up, so detectEnvironment finds them. First run only; later runs find both images.
async function dockerToolchain(argv: string[]): Promise<void> {
	if (!argv.includes("--docker-toolchain") || argv.includes("--no-hardware")) return
	const p = await prepareToolchain(ROOT, (line) => console.log(`bringup: ${line}`))
	if (!p.ok) console.warn(`bringup: WARNING: the toolchain image isn't ready (${p.error}); the builds that need it will fail`)
	else if (p.built || p.pulledKicad) console.log(`bringup: toolchain ready in ${Math.round(p.ms / 1000)} s (${p.image})`)
}

export async function main(argv: string[], deps: { detect?: (root: string) => Promise<Env> } = {}): Promise<number> {
	argv = takeNoCloudFlag(argv)
	// --offline: this run doesn't stream to Bringup Studio even when this machine is logged in (src/connector).
	const offline = argv.includes("--offline")
	argv = argv.filter((a) => a !== "--offline")
	// `bringup login [--url <studio>]` / `bringup logout`: pair this machine with a Bringup Studio account (docs/studio.md).
	if (["login", "logout", "connect", "listen", "approve", "studio-runs"].includes(argv[0])) return connectorCli(argv)
	// `bringup status <runDir>`: the run's drifted files, like git status (runner/drift.ts).
	// `bringup bench-log <run> <log.txt>`: a real rover's serial log (saved from USB) read as the simulation's is, with what
	// it shows and the same revision's simulated drive beside it (src/bench/rover-log.ts). Free; no model, no hardware.
	// `bringup bench-stream <run> <device> [--baud N]`: the robot's serial lines, shown as they come and saved in the
	// design (bench/session-*.jsonl, which Studio mirrors); Ctrl-C ends the session and prints what it shows.
	if (argv[0] === "bench-stream" || argv[0] === "bench-send" || argv[0] === "bench-log") return (await import("./bench/cli.ts")).benchCli(argv)
	if (argv[0] === "status") {
		const dir = argv[1]
		if (!dir || !existsSync(dir)) {
			console.error(`bringup: status needs a run folder${dir ? `; ${dir} does not exist` : ""}`)
			return 1
		}
		for (const line of [...linkedStatusLines(dir), ...driftStatusLines(readDrift(dir), dir)]) console.log(line)
		return 0
	}
	// `bringup summary <runDir> [--prev <runDir>] [--json]`: one screen about a run (src/runner/summary.ts), what changed
	// from the run before it of the same brief, and an exit code a script can act on: 0 settled, 2 unsettled, 1 else.
	if (argv[0] === "summary") {
		const dir = argv[1]
		if (!dir || !existsSync(dir)) {
			console.error(`bringup: summary needs a run folder${dir ? `; ${dir} does not exist` : ""}`)
			return 1
		}
		const { runSummary, previousRun, summaryDelta, summaryExitCode } = await import("./runner/summary.ts")
		const name = (d: string) => resolve(d).split("/").pop()!
		const cur = runSummary(resolve(dir), name(dir))
		const prevAt = argv.indexOf("--prev")
		const prevDir = prevAt > 0 ? argv[prevAt + 1] : previousRun(resolve(dir))
		const prev = prevDir && existsSync(prevDir) ? runSummary(resolve(prevDir), name(prevDir)) : null
		const delta = prev ? summaryDelta(prev, cur) : null
		if (argv.includes("--json")) console.log(JSON.stringify({ ...cur, previous: prev?.runId ?? null, delta }, null, 1))
		else {
			console.log(cur.text)
			console.log(prev ? (delta!.length ? `Δ since ${prev.runId}:\n${delta!.map((l) => `  ${l}`).join("\n")}` : `Δ since ${prev.runId}: no change`) : "Δ: first run of this brief")
		}
		return summaryExitCode(cur)
	}
	// `bringup modules`: the robot module library, each module's proof level and its evidence (src/modules/library.ts).
	if (argv[0] === "modules") {
		const root = resolve(import.meta.dirname, "..")
		console.log("| Module | Level | Runs | Forks (by starter) | Passes | Fails | Last | Problems |")
		console.log("|---|---|---|---|---|---|---|---|")
		for (const s of moduleStatus(root)) console.log(`| ${s.module.id} | ${s.level ?? "not cited"} | ${s.runs} | ${Object.entries(s.forks).map(([k, n]) => `${k} ${n}`).join(", ") || "-"} | ${s.passes} | ${s.fails} | ${s.last ?? "-"} | ${s.problems.join("; ")} |`)
		console.log(`\nLevels: ${LEVELS.join(" < ")}. Evidence: ${evidenceDir()}`)
		return 0
	}
	// `bringup simulate <runDir>`: the run's newest firmware in Wokwi, on demand (tools/wokwi.ts); simulation.json.
	if (argv[0] === "simulate") {
		const dir = argv[1]
		if (!dir || !existsSync(join(dir, "firmware"))) {
			console.error("bringup: usage: bringup simulate <runDir> (a run with a built firmware)")
			return 1
		}
		const revs = readdirSync(join(dir, "firmware")).filter((d) => /^rev-\d+$/.test(d) && existsSync(join(dir, "firmware", d, `.pio/build/${revisionEnv(dir, d)}/firmware.bin`))).map((d) => Number(d.slice(4)))
		const revision = revs.length ? Math.max(...revs) : null
		const contract = revision === null ? null : checkedSnapshot(join(dir, "contracts", `rev-${revision}.json`))
		const env = await (deps.detect ?? detectEnvironment)(ROOT)
		const r = revision === null ? { ran: false, reason: "no compiled firmware in this run" } : await simulateFirmware(env, join(dir, "firmware", `rev-${revision}`), contract!)
		writeFileSync(join(dir, "simulation.json"), JSON.stringify({ backend: "wokwi", revision, at: new Date().toISOString(), ...r }, null, 2))
		console.log(simulationLine(dir, env).replace(/^- /, ""))
		if (r.serial) console.log(r.serial)
		return r.ran && !r.passed ? 2 : 0
	}
	// `bringup package <contract.json> <outDir> [--force]`: a build-ready folder from a design contract, rebuilt on today's code
	// (src/package/build.ts): fab files checked complete, parts with today's stock and prices, printed parts, firmware,
	// the assembly order and the bench bring-up. Nothing is ordered.
	if (argv[0] === "package") {
		const [contractPath, out] = [argv[1], argv[2]]
		if (!contractPath || !out || !existsSync(contractPath)) {
			console.error("bringup: usage: bringup package <contract.json> <outDir> [--force]")
			return 1
		}
		// Nothing is packaged from an unfinished run unless the engineer says so (src/package/gate.ts).
		const { packageGate, runDirOf, scriptedReview } = await import("./package/gate.ts")
		// The contract through its own full shape check first (S38): a package builds firmware from it.
		let contract: ContractSnapshot
		try {
			contract = checkedSnapshot(contractPath)
		} catch (e) {
			console.error(`bringup: ${(e as Error).message}`)
			return 1
		}
		const held = packageGate(contractPath, contract)
		if (held.length && !argv.includes("--force")) {
			console.error(`bringup: not packaged: the design isn't finished:\n${held.map((h) => `  - ${h}`).join("\n")}\nFix these and rerun, or pass --force to package it anyway.`)
			return 3
		}
		if (held.length) console.log(`packaging anyway (--force), over:\n${held.map((h) => `  - ${h}`).join("\n")}`)
		const env = await (deps.detect ?? detectEnvironment)(ROOT)
		if (!env.pio || !env.python) {
			console.error("bringup: package needs PlatformIO and the Python tools (.venv; npm run setup)")
			return 1
		}
		const { buildPackage } = await import("./package/build.ts")
		const r = await buildPackage(env, contract, out, { root: ROOT, python: env.python, pio: env.pio, log: (m) => console.log(m), runDir: runDirOf(contractPath), scripted: scriptedReview(contractPath) })
		console.log(`package: ${r.dir}\n  board parts ${r.boardUsd === null ? "?" : `$${r.boardUsd.toFixed(2)}`}, robot parts ${r.robotUsd === null ? "?" : `$${r.robotUsd.toFixed(2)}`}\n  missing: ${r.missing.length}, out of stock: ${r.outOfStock.length}, unpriced: ${r.unpriced.length}, open findings: ${r.findings.length}`)
		return r.missing.length ? 2 : 0
	}
	// `bringup verify-model <modelDir> <contract.json> [--firmware <dir>]`: py/quantize.py's converted model against the
	// design (contract/verify-model.ts); with --firmware, the real model compiled into the firmware, measured by pio.
	if (argv[0] === "verify-model") {
		const [dir, contractPath] = [argv[1], argv[2]]
		if (!dir || !contractPath || !existsSync(join(dir, "model.json")) || !existsSync(contractPath)) {
			console.error("bringup: usage: bringup verify-model <modelDir> <contract.json> [--firmware <dir>] (modelDir from py/quantize.py)")
			return 1
		}
		const facts = JSON.parse(readFileSync(join(dir, "model.json"), "utf8")) as ConvertedModel
		let snapshot: ContractSnapshot
		try {
			snapshot = checkedSnapshot(contractPath)
		} catch (e) {
			console.error(`bringup: ${(e as Error).message}`)
			return 1
		}
		const fwAt = argv.indexOf("--firmware")
		if (fwAt > 0 && !argv[fwAt + 1]) {
			console.error("bringup: --firmware needs a directory to build in")
			return 1
		}
		if (argv.includes("--device") && fwAt < 0) {
			console.error("bringup: --device runs the model in the firmware --firmware builds: give --firmware <dir>")
			return 1
		}
		let device: DeviceModelCheck | undefined
		if (argv.includes("--device")) {
			const env = await (deps.detect ?? detectEnvironment)(ROOT)
			if (!env.pio) {
				console.error("bringup: --device needs PlatformIO (.venv/bin/pio)")
				return 1
			}
			const fwDir = resolve(argv[fwAt + 1])
			await buildFirmware(env.pio, ROOT, fwDir, snapshot, snapshot.revision, { modelData: join(dir, "model_data.cc") })
			device = await checkModelOnDevice(env.pio, ROOT, fwDir)
			console.log(device.ran ? `on the device (QEMU): ${device.log}` : `the model did not run on the device: ${device.log}`)
		}
		const v = verifyConverted(facts, snapshot, device?.ok && device.arenaUsedBytes !== undefined ? { arenaUsedBytes: device.arenaUsedBytes } : undefined)
		for (const x of v.verdicts) console.log(`${x.level === "ok" ? "ok  " : x.level === "warn" ? "warn" : "FAIL"}  ${x.text}`)
		if (v.proposal) console.log(`plan → measured: weightsKb ${snapshot.values.model?.weightsKb} → ${v.proposal.weightsKb}, arenaKb ${snapshot.values.model?.arenaKb} → ${v.proposal.arenaKb}`)
		let firmware: { ok: boolean; ram?: number; flash?: number } | undefined
		if (fwAt > 0 && argv[fwAt + 1]) {
			const env = await (deps.detect ?? detectEnvironment)(ROOT)
			if (!env.pio) {
				console.error("bringup: --firmware needs PlatformIO (.venv/bin/pio)")
				return 1
			}
			// Built with the measured sizes, so the arena it reserves is the one the model needs.
			const measured = v.proposal ? { ...snapshot, values: { ...snapshot.values, model: v.proposal } } : snapshot
			const fw = await buildFirmware(env.pio, ROOT, resolve(argv[fwAt + 1]), measured, snapshot.revision, { modelData: join(dir, "model_data.cc") })
			const used = (what: string) => {
				const m = new RegExp(`${what}:.*used (\\d+) bytes`).exec(fw.log)
				return m ? Number(m[1]) : undefined
			}
			firmware = { ok: fw.ok, ram: used("RAM"), flash: used("Flash") }
			console.log(fw.ok ? `firmware with the real model compiles: RAM ${firmware.ram ?? "unknown"} B, flash ${firmware.flash ?? "unknown"} B (pio)` : `firmware with the real model does NOT compile:\n${fw.log}`)
		}
		writeFileSync(join(dir, "verify.json"), JSON.stringify({ ...v, firmware, device }, null, 2) + "\n")
		return v.fits && (firmware?.ok ?? true) && (device?.ok ?? true) ? 0 : 2
	}
	// `bringup collect-firmware <runDir>`: the data-collection firmware for the run's newest firmware revision
	// (tools/firmware.ts buildCollectFirmware); <runDir>/collect.json records the sensor path it stamps, which
	// py/collect.py --contract checks the board against.
	if (argv[0] === "collect-firmware") {
		const dir = argv[1]
		const fwRoot = dir && join(dir, "firmware")
		const revs = fwRoot && existsSync(fwRoot) ? readdirSync(fwRoot).filter((d) => /^rev-\d+$/.test(d) && existsSync(join(fwRoot, d, "include/model.h"))).map((d) => Number(d.slice(4))) : []
		if (!revs.length) {
			console.error("bringup: usage: bringup collect-firmware <runDir> (a run whose firmware was built, with a model)")
			return 1
		}
		const env = await (deps.detect ?? detectEnvironment)(ROOT)
		if (!env.pio) {
			console.error("bringup: collect-firmware needs PlatformIO (.venv/bin/pio)")
			return 1
		}
		const revision = Math.max(...revs)
		const fwDir = join(fwRoot, `rev-${revision}`)
		const r = await buildCollectFirmware(env.pio, fwDir, revision)
		writeFileSync(join(dir, "collect.json"), JSON.stringify({ revision, pathHash: r.pathHash, ok: r.ok, firmwareDir: fwDir }, null, 2) + "\n")
		if (!r.ok) {
			console.error(`bringup: the data-collection firmware for rev ${revision} does NOT compile:\n${r.log}`)
			return 2
		}
		console.log(`data-collection firmware for rev ${revision}, sensor path ${r.pathHash}: flash it with\n  .venv/bin/pio run -d ${fwDir} -e ${revisionEnv(dir, `rev-${revision}`, "collect")} -t upload\nthen record with\n  .venv/bin/python py/collect.py --port /dev/ttyACM0 --label <word> --out <dataset> --contract ${join(dir, "contract.json")}`)
		return 0
	}
	// `bringup system <system.json>`: a system of boards, each designed by its own run, and the links between them
	// checked across boards (docs/system.md, src/system/run.ts).
	if (argv[0] === "system") {
		const path = argv[1]
		if (!path || !existsSync(path)) {
			console.error("bringup: usage: bringup system <system.json> [--mock] [--no-hardware] [--no-review] [--review-rounds N] [--out <dir>] [--timeout-min <n>] [--stay]")
			return 1
		}
		const libAt = argv.indexOf("--library")
		if (libAt >= 0 && (!argv[libAt + 1] || argv[libAt + 1].startsWith("--") || !isDirectory(argv[libAt + 1]))) {
			console.error("bringup system: --library needs a folder")
			return 1
		}
		const spec = loadSpec(path)
		const errors = [...missingPaths(spec), ...specErrors(spec)]
		// A board from an existing run: its contract through the contract's full shape check before anything reads it (S38).
		for (const b of spec.boards)
			if (b.run && existsSync(join(b.run, "contract.json")))
				try {
					checkedSnapshot(join(b.run, "contract.json"))
				} catch (e) {
					errors.push(`board ${b.name}: ${(e as Error).message}`)
				}
		if (errors.length) {
			console.error(`bringup: ${path}:\n${errors.map((e) => `- ${e}`).join("\n")}`)
			return 1
		}
		const flag = (f: string) => argv.includes(f)
		// A real-model system starts from an approved plan too; its board runs inherit the approval.
		if (!flag("--mock")) {
			const text = JSON.stringify(JSON.parse(readFileSync(path, "utf8")))
			const gate = await cliPaidGate({ system: spec as never, briefs: spec.boards.map((b) => (typeof b.brief === "string" && existsSync(resolve(ROOT, b.brief)) ? readFileSync(resolve(ROOT, b.brief), "utf8") : "")) }, text, { argv, outRoot: join(ROOT, "out"), env: process.env, isTTY: Boolean(process.stdin.isTTY), ask: askLine, log: (s) => console.log(s) })
			if ("refused" in gate) {
				console.error(`bringup system: ${gate.refused}`)
				return 2
			}
			process.env.BRINGUP_PLAN_APPROVED = gate.planId
		}
		const outAt = argv.indexOf("--out")
		const out = resolve(outAt > 0 ? argv[outAt + 1] : join(ROOT, "out", `system-${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}`))
		if (!flag("--mock") && process.env.BRINGUP_PLAN_APPROVED) recordRunPlan(out, process.env.BRINGUP_PLAN_APPROVED)
		console.log(`bringup system: ${spec.name}, ${spec.boards.length} boards, ${spec.links.length} links; output ${out}`)
		await dockerToolchain(argv)
		const env = flag("--no-hardware") ? null : await (deps.detect ?? detectEnvironment)(ROOT)
		const minutes = Number(argv[argv.indexOf("--timeout-min") + 1])
		// Each board's review rounds, as for a single design (real system run 3: boards got 1 fix round, not the 4 asked).
		const rounds = argv.includes("--review-rounds") ? ["--review-rounds", argv[argv.indexOf("--review-rounds") + 1]] : []
		// --stay: the system and its boards stay up after settling, taking system-level requests (system-requests.jsonl).
		const stay = flag("--stay")
			? {
					until: new Promise<void>((resolve) => {
						process.once("SIGINT", () => resolve())
						process.once("SIGTERM", () => resolve())
						void parentGone(process.stdin, process.env)?.then(resolve)
					}),
				}
			: undefined
		if (stay) console.log("bringup system: --stay; after the system settles it keeps taking system-level change requests. Ctrl-C ends it.")
		// Each board runs in its own process (cwd = the repo), so the library found from the spec's folder, the cwd or the
		// system's out folder is handed down with --library; every board then reads the same one.
		const sysLib = discoverLibrary({ flag: libAt >= 0 ? argv[libAt + 1] : undefined, briefDir: dirname(resolve(path)), cwd: process.cwd(), outDir: out })
		const r = await runSystem({ spec, outDir: out, mock: flag("--mock"), ...(stay ? { stay } : {}), ...(argv.includes("--timeout-min") && minutes > 0 ? { timeoutMs: minutes * 60_000 } : {}), boardArgs: [...(sysLib ? ["--library", sysLib.dir] : []), ...(flag("--no-hardware") ? ["--no-hardware"] : []), ...(flag("--no-review") ? ["--no-review"] : []), ...rounds], ...(env ? { linkTest: { root: ROOT, pio: env.pio, qemu: Boolean(env.qemu), renode: Boolean(env.renode) } } : {}) })
		console.log(`\n${r.ok ? "settled" : "UNSETTLED"}: ${r.findings.filter((f) => f.kind !== "link-pending" && f.level !== "warning").length} system finding(s)${r.findings.some((f) => f.level === "warning") ? ` and ${r.findings.filter((f) => f.level === "warning").length} warning(s)` : ""}${r.linkTests.length ? `; link tests: ${r.linkTests.map((t) => `${t.link} ${!t.ran ? "not run" : t.passed ? "pass" : "FAIL"}`).join(", ")}` : ""}\nreport: ${r.reportPath}`)
		return r.ok ? 0 : 2
	}
	// `bringup link <runDir> <dir>`: a git working copy for the run's files (runner/linked.ts).
	if (argv[0] === "link") {
		const [run, to] = [argv[1], argv[2]]
		if (!run || !to || !existsSync(run)) {
			console.error("bringup: usage: bringup link <runDir> <dir>")
			return 1
		}
		console.log(linkRun(resolve(run), resolve(to), readDrift(run).live))
		return 0
	}
	// `bringup continue <run> [--rev N] [run flags]`: a new run that starts from that design's contract (its latest, or
	// revision N, "branch from revision N"), stays up and takes change requests (src/runner/continue.ts).
	let seed: { contract: ContractSnapshot; from: string } | undefined
	if (argv[0] === "continue") {
		// The run folder: `continue <runDir>`, or `--from <runDir>` (how the MCP and the hub launch it).
		const fromAt = argv.indexOf("--from")
		const named = fromAt >= 0 ? argv[fromAt + 1] : argv[1] && !argv[1].startsWith("--") ? argv[1] : undefined
		const from = named ? resolve(named) : ""
		const revAt = argv.indexOf("--rev")
		const rev = revAt >= 0 ? Number(argv[revAt + 1]) : undefined
		const loaded = from ? continueSeed(from, rev) : { error: "name the run folder to continue" }
		if ("error" in loaded) {
			console.error(`bringup continue: ${loaded.error}\nusage: bringup continue <runDir> [--rev N] [--mock] [--out <dir>] [run flags]`)
			return 1
		}
		seed = loaded
		const rest = argv.slice(1).filter((a, i, all) => a !== named && !["--rev", "--from"].includes(a) && !["--rev", "--from"].includes(all[i - 1]))
		// It stays up for change requests, unless they're scripted (--change), which end it once they've settled.
		argv = [join(from, "brief.md"), ...rest, ...(rest.includes("--stay") || rest.includes("--change") ? [] : ["--stay"])]
	}
	const args = parseArgs(argv)
	if ("error" in args) {
		console.error(`bringup: ${args.error}\n${USAGE}`)
		return 1
	}
	const runId = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
	const outDir = args.outDir ?? join(ROOT, "out", runId)
	await dockerToolchain(argv)
	const env = await (deps.detect ?? detectEnvironment)(ROOT)
	// The machine-wide spend cap (inference/spend.ts): a real-model run doesn't start past it, and says where it stands.
	if (!args.mock) {
		const cap = spendCap()
		if (cap !== null) {
			const { usd } = spentUsd()
			if (usd >= cap) {
				console.error(`bringup: spend cap reached: $${usd.toFixed(2)} of $${cap.toFixed(2)} (BRINGUP_SPEND_CAP_USD); not starting a real-model run`)
				return 2
			}
			console.log(`bringup: spend so far $${usd.toFixed(2)} of the $${cap.toFixed(2)} cap (ledger ${ledgerPath()})`)
		}
		// The plan the person approves before paying (src/system/plan-gate.ts; the user, 26 Nov 2026).
		const brief = readFileSync(args.briefPath, "utf8")
		// A system's board run inherits its system's plan: the system keeps that one (its own run-plan.json).
		const inherited = Boolean(process.env.BRINGUP_PLAN_APPROVED)
		const gate = await cliPaidGate({ brief }, brief, { argv, outRoot: join(ROOT, "out"), env: process.env, isTTY: Boolean(process.stdin.isTTY), ask: askLine, log: (s) => console.log(s) })
		if ("refused" in gate) {
			console.error(`bringup: ${gate.refused}`)
			return 2
		}
		process.env.BRINGUP_PLAN_APPROVED = gate.planId
		// The approved plan stays with the run, for estimate vs actual (runner/plan-actual.ts).
		if (!inherited) recordRunPlan(outDir, gate.planId)
	}
	const mode = `${args.mock ? "mock models (no API key)" : "real models"}${args.noHardware ? ", hardware stubbed" : ""}${args.review ? "" : ", no brief review"}`
	console.log(`bringup: ${mode}\n${describeEnv(env)}\noutput: ${outDir}`)
	const missing = missingTools(env)
	if (missing.length > 0 && args.stubMissing) {
		const stubbed = missingBuilders(env)
		console.warn(`bringup: missing ${missing.map((m) => m.tool).join(", ")}: ${stubbed.join(", ")} derived from the contract (stubbed), the rest built.`)
		for (const m of missing) console.warn(`  ${m.tool}: ${m.install}`)
	} else if (missing.length > 0 && !args.noHardware) {
		console.warn(`bringup: WARNING: missing ${missing.map((m) => m.tool).join(", ")}; those builds will fail and the run will end unsettled.`)
		for (const m of missing) console.warn(`  ${m.tool}: ${m.install}`)
		console.warn("  Or rerun with --no-hardware to see the agents coordinate without the hardware tools.")
	}

	// Ctrl-C, or SIGTERM from the dashboard hub stopping the run: ends a run that stays up (--stay, --bench). Only
	// then are the signals caught; otherwise Ctrl-C ends the run as usual.
	const until = new Promise<void>((resolve) => {
		if (!args.stay && !args.bench) return
		process.once("SIGINT", () => resolve())
		process.once("SIGTERM", () => resolve())
		void parentGone(process.stdin, process.env)?.then(resolve)
	})
	if (args.stay) console.log("bringup: --stay; after the design settles the run keeps taking change requests. Ctrl-C ends it.")
	let bench: Parameters<typeof runDesign>[0]["bench"]
	if (args.bench) {
		if (!env.python || !existsSync(join(ROOT, "py/bench.py"))) {
			console.error("bringup: --bench needs .venv/bin/python and py/bench.py (see docs/design/bench.md)")
			return 1
		}
		const python = env.python
		const source = args.bench
		console.log(`bringup: bench ${source}; after the design settles the run stays up for bring-up. Ctrl-C ends it.`)
		bench = {
			until,
			open: () => openBench({ root: ROOT, source, outDir, replay: args.benchReplay, extraArgs: [...(args.benchNoMeter ? ["--no-meter"] : []), ...(args.benchNoImu ? ["--no-imu"] : [])], start: (a) => startBridge(python, a, { cwd: ROOT, onStderr: (t) => process.stderr.write(`[bench.py] ${t}`) }) }),
		}
	}
	// Bringup Studio: the run streams there when this machine is logged in (bringup login) and --offline isn't given. The
	// connector never fails the run: Studio down only delays what it shows.
	const studio = studioConnector(outDir, basename(outDir), { offline, token: readToken(), log: (m) => console.warn(`bringup: ${m}`) })
	if (studio) console.log(`bringup: streaming to ${STUDIO} (${readToken()!.url}); --offline to keep this run local`)
	const result = await runDesign({ brief: readFileSync(args.briefPath, "utf8"), mock: args.mock, outDir, env, noHardware: args.noHardware, ...(args.noScorecard ? { noScorecard: true } : {}), ...(args.stubMissing ? { stubMissing: true } : {}), review: args.review, engineerApproval: args.engineerApproval, maxReviewRounds: args.reviewRounds, ...(args.maxRevisions ? { maxRevisions: args.maxRevisions } : {}), ...(args.maxCostUsd !== undefined ? { maxCostUsd: args.maxCostUsd } : {}), bench, changes: args.changes, changeDelayMs: args.changeDelayMs, ...(args.stay ? { stay: { until } } : {}), ...(args.link ? { link: resolve(args.link) } : {}), ...(args.library ? { library: args.library } : {}), briefDir: dirname(resolve(args.briefPath)), ...(seed ? { seed } : {}) })
	await studio?.stop()
	console.log(`\n${result.settled ? "settled" : "UNSETTLED"} at revision ${result.revision} with ${result.violations.length} violation(s)${result.held?.length ? `, held by ${result.held.length} more (report: "Held by")` : ""}${result.needsYou ? `\nneeds you: ${result.needsYou}` : ""}\nreport: ${result.reportPath}`)
	// What Bringup added without being asked, in one line each; the report's "Added for you" says how each shows and
	// how to turn it off.
	const added = existsSync(join(outDir, "contract.json")) ? addedForYou(checkedSnapshot(join(outDir, "contract.json")), existsSync(join(outDir, "brief.md")) ? readFileSync(join(outDir, "brief.md"), "utf8") : "") : []
	if (added.length) console.log(`added for you (report: "Added for you" says how each shows and how to change it):\n${added.map((a) => `- ${a.what}`).join("\n")}`)
	return result.settled ? 0 : 2
}

// Run only when executed (tsx src/main.ts), not when a test imports main().
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)))

// One question on the terminal (the plan's "Build this?").
async function askLine(q: string): Promise<string> {
	const rl = createInterface({ input: process.stdin, output: process.stdout })
	try {
		return await rl.question(q)
	} finally {
		rl.close()
	}
}
