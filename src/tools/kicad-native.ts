// A KiCad installed on this machine, used instead of the kicad/kicad:10.0 image only when it is KiCad 10 through and
// through: kicad-cli reports 10.x AND a Python beside it imports pcbnew of the same major. Our scripts (py/freeroute.py,
// the fab checks) are written against KiCad 10's pcbnew, whose API shifts between majors (lead-2, 9 Dec 2026, BRI-33).
// Anything else is said with its reason ("your KiCad 9 is too old for our scripts") and the Docker image is offered.
import { join } from "node:path"
import { run } from "./exec.ts"

export const KICAD_MAJOR = 10

export type NativeKicad =
	| { ok: true; cli: string; python: string; version: string }
	| { ok: false; why: string; version?: string }

type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>
const execDefault: Exec = (cmd, args) => run(cmd, args, { timeoutMs: 20_000 })

// Where KiCad keeps its own programs on each OS (an install that isn't on PATH), after PATH and the overrides.
export function kicadCandidates(platform = process.platform, env: NodeJS.ProcessEnv = process.env): { cli: string[]; python: string[] } {
	const over = (k: string) => (env[k] ? [env[k]!] : [])
	if (platform === "darwin") {
		const app = "/Applications/KiCad/KiCad.app/Contents"
		return { cli: [...over("BRINGUP_KICAD_CLI"), "kicad-cli", `${app}/MacOS/kicad-cli`], python: [...over("BRINGUP_KICAD_PYTHON"), `${app}/Frameworks/Python.framework/Versions/Current/bin/python3`, "python3"] }
	}
	if (platform === "win32") {
		const bin = join(env.ProgramFiles ?? "C:\\Program Files", "KiCad", `${KICAD_MAJOR}.0`, "bin")
		return { cli: [...over("BRINGUP_KICAD_CLI"), "kicad-cli", join(bin, "kicad-cli.exe")], python: [...over("BRINGUP_KICAD_PYTHON"), join(bin, "python.exe")] }
	}
	// Linux: KiCad's packages put pcbnew into the system's python3.
	return { cli: [...over("BRINGUP_KICAD_CLI"), "kicad-cli"], python: [...over("BRINGUP_KICAD_PYTHON"), "python3"] }
}

const major = (text: string): number | null => {
	const m = /(\d+)\.(\d+)(?:\.\d+)?/.exec(text)
	return m ? Number(m[1]) : null
}
const versionOf = (text: string): string | null => /(\d+\.\d+(?:\.\d+)?)/.exec(text)?.[1] ?? null

// Finds this machine's KiCad, if it is one our scripts can use.
export async function detectNativeKicad(o: { exec?: Exec; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): Promise<NativeKicad> {
	const exec = o.exec ?? execDefault
	const c = kicadCandidates(o.platform, o.env)
	let cli: string | null = null, cliVersion: string | null = null
	for (const p of c.cli) {
		const r = await exec(p, ["version"]).catch(() => null)
		if (r?.code === 0 && versionOf(r.stdout)) { cli = p; cliVersion = versionOf(r.stdout); break }
	}
	if (!cli || !cliVersion) return { ok: false, why: "no KiCad on this machine" }
	if (major(cliVersion) !== KICAD_MAJOR) return { ok: false, version: cliVersion, why: `your KiCad ${major(cliVersion)} (${cliVersion}) is ${major(cliVersion)! < KICAD_MAJOR ? "too old for our scripts (written for KiCad 10)" : "newer than the KiCad 10 our scripts are written for"}` }
	for (const p of c.python) {
		const r = await exec(p, ["-c", "import pcbnew; print(pcbnew.Version())"]).catch(() => null)
		const v = r?.code === 0 ? versionOf(r.stdout) : null
		if (v && major(v) === KICAD_MAJOR) return { ok: true, cli, python: p, version: cliVersion }
		if (v) return { ok: false, version: cliVersion, why: `your kicad-cli is ${cliVersion}, but the pcbnew its Python (${p}) imports is ${v}: they must both be KiCad ${KICAD_MAJOR}` }
	}
	return { ok: false, version: cliVersion, why: `your KiCad ${cliVersion} has no Python that imports pcbnew (set BRINGUP_KICAD_PYTHON to KiCad's own python)` }
}

// Once per process: KiCad doesn't change under a running hub.
let cached: Promise<NativeKicad> | null = null
export const nativeKicad = (): Promise<NativeKicad> => (cached ??= detectNativeKicad())
// For tests.
export const resetNativeKicad = (): void => void (cached = null)
