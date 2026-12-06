// The simulation on the viewer's own machine (the public/private spec, "their machine first"): the design's simulation
// inputs, fetched once from Studio into a cache on this machine, so the local hub (src/dashboard/server.ts) runs the
// session here instead of on Studio's server. Only the inputs: each drive revision's chassis spec, recorded drive and
// trajectory, the simulation firmware's source, and the chassis URDF. They come through Studio's reader routes with this
// machine's token (cloud/server.ts, /api/connector/designs/<owner>/...), so Studio's access rule decides what this
// machine may read, exactly as for the page; and the list below decides what it asks for, so even a list that names a
// private file (the brief, the trace, a log) never fetches it.
//
// Public, in the engine: never imports src/dashboard or cloud/ (startLocalSim loads the hub only where it exists).
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import { envPath } from "../env/paths.ts"

// A plain name: an account id or a run id (no "/", no leading dot, so no "." or "..").
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SEG = "[A-Za-z0-9_][A-Za-z0-9._-]{0,127}"
// The simulation's inputs, as paths in a run folder. No segment starts with a dot (no .pio build folder, no "..").
const INPUTS = [
	new RegExp(`^drive/rev-\\d{1,6}/(spec|drive|trajectory)\\.json$`),
	new RegExp(`^drive/rev-\\d{1,6}/fw/(?:${SEG}/){0,8}${SEG}$`),
	new RegExp(`^chassis/rev-\\d{1,6}/ros/(?:${SEG}/){0,8}${SEG}\\.urdf$`),
]
const MAX_FILES = 400
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024

export const isSimInput = (rel: string): boolean => typeof rel === "string" && rel.length <= 512 && !/\.log$/i.test(rel) && INPUTS.some((re) => re.test(rel))
// The firmware's source and anything a build would run (platformio.ini, its scripts): never fetched. Whoever can write
// Studio's copy of a design (any machine token of the account, a script in its page, Studio's server itself) would
// choose what PlatformIO runs here (audit S19). The machine's own designs simulate firmware from its own run folder
// (src/sim/routes.ts); a cached copy never builds (session.ts FIRMWARE_OWNER_ONLY).
export const isFirmwareInput = (rel: string): boolean => /^drive\/rev-\d+\/fw\//.test(rel) || /(^|\/)platformio\.ini$|\.(py|sh|cmd|bat|ps1)$/i.test(rel)

// The inputs in a run folder (src/sim/routes.ts lists them for GET /api/runs/<id>/sim/inputs).
export function simInputsOf(dir: string): string[] {
	const out: string[] = []
	const walk = (rel: string, depth: number) => {
		if (out.length >= MAX_FILES || depth > 12) return
		let names: string[] = []
		try { names = readdirSync(join(dir, rel)) } catch { return }
		for (const n of names.sort()) {
			if (n.startsWith(".")) continue
			const r = rel ? `${rel}/${n}` : n
			let st
			try { st = statSync(join(dir, r)) } catch { continue }
			if (st.isDirectory()) walk(r, depth + 1)
			else if (st.isFile() && isSimInput(r)) out.push(r)
		}
	}
	walk("drive", 1)
	walk("chassis", 1)
	return out
}

export const defaultSimCache = () => join(envPath("BRINGUP_HOME") ?? join(homedir(), ".bringup"), "sim-cache")

// Fetches owner's run runId's simulation inputs from Studio into <cacheRoot>/<owner>/<runId> and returns that folder.
// A file already cached is kept (a revision's files don't change); the list is asked for every time. studio.account: this
// machine's own account (kept for the caller's routing; the firmware's source is never fetched, for any owner).
export async function fetchSimInputs(studio: { url: string; token: string; account?: string }, owner: string, runId: string, cacheRoot: string): Promise<string> {
	if (!NAME.test(owner) || !NAME.test(runId)) throw new Error("an owner and a run are plain names")
	const base = `${studio.url.replace(/\/+$/, "")}/api/connector/designs/${encodeURIComponent(owner)}`
	const get = (path: string) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${studio.token}` }, signal: AbortSignal.timeout(60_000) })
	const listed = await get(`/api/runs/${encodeURIComponent(runId)}/sim/inputs`)
	if (!listed.ok) throw new Error(`Studio answered ${listed.status} for the simulation's inputs`)
	const { files } = (await listed.json()) as { files?: unknown }
	const dir = resolve(cacheRoot, owner, runId)
	mkdirSync(dir, { recursive: true })
	let total = 0
	for (const rel of (Array.isArray(files) ? files : []).filter((f) => isSimInput(f) && !isFirmwareInput(f)).slice(0, MAX_FILES) as string[]) {
		const target = resolve(dir, rel)
		if (!target.startsWith(dir + sep) || existsSync(target)) continue
		const r = await get(`/runs/${encodeURIComponent(runId)}/files/${rel.split("/").map(encodeURIComponent).join("/")}`)
		if (!r.ok) continue
		const body = Buffer.from(await r.arrayBuffer())
		if (body.length > MAX_FILE_BYTES || (total += body.length) > MAX_TOTAL_BYTES) throw new Error("the simulation's inputs are larger than this machine's cache takes")
		mkdirSync(dirname(target), { recursive: true })
		// Whole or not at all: a session started meanwhile never reads half a file.
		const part = `${target}.part-${process.pid}`
		writeFileSync(part, body)
		renameSync(part, target)
	}
	return dir
}

// Removes firmware a cache from before S19 holds (<cacheRoot>/<owner>/<run>/drive/rev-N/fw): Studio's copy of it was
// never this machine's to build. Returns how many folders went.
export function purgeCachedFirmware(cacheRoot: string): number {
	let n = 0
	const dirs = (d: string) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) } catch { return [] } }
	for (const owner of dirs(cacheRoot))
		for (const run of dirs(join(cacheRoot, owner)))
			for (const rev of dirs(join(cacheRoot, owner, run, "drive")).filter((r) => /^rev-\d+$/.test(r))) {
				const fw = join(cacheRoot, owner, run, "drive", rev, "fw")
				if (existsSync(fw)) (rmSync(fw, { recursive: true, force: true }), n++)
			}
	return n
}

// This machine's local hub for Studio's page: the dashboard's hub (src/dashboard/server.ts) with Studio's origin, on a
// free loopback port. Null where the hub isn't installed (the npm package leaves src/dashboard and src/sim out): Studio
// then offers its own server's daily allowance.
export async function startLocalSim(o: { url: string; token: string; account: string; outRoot: string; cacheRoot?: string; log?: (m: string) => void }): Promise<{ port: number; close(): Promise<void> } | null> {
	try { purgeCachedFirmware(o.cacheRoot ?? defaultSimCache()) } catch {}
	try {
		const where = "../dashboard/server.ts"
		const m = (await import(where)) as { serveHub: (x: Record<string, unknown>) => Promise<{ url: string; close(): Promise<void> }> }
		const hub = await m.serveHub({ outRoot: o.outRoot, port: 0, studio: { origin: new URL(o.url).origin, url: o.url, token: o.token, account: o.account, cacheRoot: o.cacheRoot ?? defaultSimCache() } })
		return { port: Number(new URL(hub.url).port), close: () => hub.close() }
	} catch (error) {
		o.log?.(`the simulation runs on Studio's server for now: this install has no local hub (${(error as Error).message.split("\n")[0]})`)
		return null
	}
}
