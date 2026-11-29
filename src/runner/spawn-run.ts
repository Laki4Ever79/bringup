import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

export interface RunProcessArgs {
	briefPath: string
	mock: boolean
	outDir: string
	// Flags for src/main.ts after the brief, e.g. --no-hardware, --no-review, --engineer-approval.
	extraArgs?: string[]
	// More environment for the run (the machine listener's BRINGUP_PLAN_APPROVED: a plan it checked and approved).
	env?: Record<string, string>
}

export interface RunExit {
	// 0 settled, 2 unsettled, anything else failed (1 also for a spawn error or a kill)
	code: number
	stderr: string
	stdout: string
}

export interface RunProcess {
	done: Promise<RunExit>
	kill(): void
}

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url))
const TAIL_BYTES = 64 * 1024

// `tsx src/main.ts`, by absolute path so it works whatever the caller's cwd.
export function defaultCommand(): [string, ...string[]] {
	const main = fileURLToPath(new URL("../main.ts", import.meta.url))
	// Node itself with tsx's loader, on every OS: the .bin/tsx shim is a shell script, and tsx.cmd on Windows, which a
	// spawn without the shell can't start (OS smoke run 2, 26 Nov 2026: "spawn …\\node_modules\\.bin\\tsx ENOENT").
	// Resolved, so an npm install that hoists tsx beside the package finds it too.
	return [process.execPath, "--import", import.meta.resolve("tsx"), main]
}

function keepTail(buf: string, chunk: string): string {
	const next = buf + chunk
	return next.length > TAIL_BYTES ? next.slice(-TAIL_BYTES) : next
}

export interface RunProcessOptions {
	command?: [string, ...string[]]
	cwd?: string
	// Live output, chunk by chunk, for callers that relay part of it (the demo's Cloud links).
	onStdout?: (chunk: string) => void
	onStderr?: (chunk: string) => void
}

// One design run in its own process: Bringup allows one Mozaik runtime per process, so concurrent runs
// (MCP start_design, tournament branches) each get a child. Output is captured, never inherited, because
// the parent's stdout may be an MCP stdio stream. `done` never rejects.
export function startRunProcess(args: RunProcessArgs, opts: RunProcessOptions = {}): RunProcess {
	const [bin, ...prefix] = opts.command ?? defaultCommand()
	const argv = [...prefix, args.briefPath, ...(args.mock ? ["--mock"] : []), ...(args.extraArgs ?? []), "--out", args.outDir]
	// stdin is a pipe this process never writes to: when it goes away, however it goes (Ctrl-C, SIGTERM, SIGKILL, a
	// closed terminal), the OS closes the pipe and a run that stays up (--stay, --bench) ends instead of lingering.
	// Its own process group, so kill() reaches the builds it started too (tsci, pio, QEMU): stopping a run used to leave a
	// board build running on its own (9 Nov 2026).
	const child = spawn(bin, argv, { cwd: opts.cwd ?? REPO_ROOT, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(args.env ?? {}), BRINGUP_PARENT_PIPE: "1" }, detached: true })
	child.stdin.on("error", () => {}) // the run may exit first; nothing is ever written anyway
	let stdout = ""
	let stderr = ""
	child.stdout.setEncoding("utf8")
	child.stderr.setEncoding("utf8")
	child.stdout.on("data", (c: string) => {
		stdout = keepTail(stdout, c)
		opts.onStdout?.(c)
	})
	child.stderr.on("data", (c: string) => {
		stderr = keepTail(stderr, c)
		opts.onStderr?.(c)
	})

	const done = new Promise<RunExit>((resolve) => {
		child.once("error", (error) => resolve({ code: 1, stderr: `${stderr}${String(error)}\n`, stdout }))
		child.once("close", (code, signal) => {
			if (signal) resolve({ code: 1, stderr: `${stderr}killed by ${signal}\n`, stdout })
			else resolve({ code: code ?? 1, stderr, stdout })
		})
	})
	return {
		done,
		kill: () => {
			if (child.exitCode !== null || child.signalCode !== null) return
			try {
				process.kill(-child.pid!, "SIGTERM") // the whole group: the run and the tools it started
			} catch {
				child.kill("SIGTERM")
			}
		},
	}
}
