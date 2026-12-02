// What Studio may spend on this machine (audit S20): a real-model run Studio starts here, and an Ask answered by this
// machine's model, cost the owner's key or subscription. Studio's own limits live on Studio's server, so whoever holds
// the owner's Studio session (or the server itself) could spend without the owner. These limits live here, in a file
// only this machine writes, and Studio can't change them:
//   realRuns: "ask" (default: a real run from Studio starts only once the person said yes here, `bringup approve <plan>`),
//             "allow" (within the daily cap), "never".
//   realPerDay: real runs from Studio a day (default 3). asksPerDay: Asks a day (default 40).
// No file yet means these defaults (an Ask is answered within 40 a day; a real run waits for a yes). A value that isn't
// a whole number counts as 0 (refuse), never as no limit. A yes lasts YES_TTL_MS and covers one start.
// Public, in the engine: never imports src/dashboard or cloud/.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export type RealRuns = "ask" | "allow" | "never"
export interface SpendSettings { realRuns: RealRuns; realPerDay: number; asksPerDay: number }
export const SPEND_DEFAULTS: SpendSettings = { realRuns: "ask", realPerDay: 3, asksPerDay: 40 }
interface SpendFile extends SpendSettings { approved: { id: string; at: number }[]; used: Record<string, { real: number; asks: number }> }
export const YES_TTL_MS = 60 * 60_000

const day = (now: Date) => now.toISOString().slice(0, 10)

function read(file: string): SpendFile {
	let raw: Partial<SpendFile> = {}
	try { raw = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<SpendFile>) : {} } catch {}
	const realRuns: RealRuns = raw.realRuns === "allow" || raw.realRuns === "never" ? raw.realRuns : "ask"
	// Absent: the default. Present but not a whole number >= 0: 0 (a corrupt limit refuses).
	const n = (v: unknown, d: number) => (v === undefined ? d : typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0)
	// A count that isn't a whole number: as if the day's limit were used up.
	const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : Number.MAX_SAFE_INTEGER)
	const used: SpendFile["used"] = {}
	if (raw.used && typeof raw.used === "object") for (const [d, u] of Object.entries(raw.used as Record<string, { real?: unknown; asks?: unknown } | null>)) used[d] = { real: count(u?.real), asks: count(u?.asks) }
	const approved = Array.isArray(raw.approved) ? (raw.approved as unknown[]).filter((x): x is { id: string; at: number } => Boolean(x) && typeof (x as { id?: unknown }).id === "string" && typeof (x as { at?: unknown }).at === "number").slice(-50) : []
	return { realRuns, realPerDay: n(raw.realPerDay, SPEND_DEFAULTS.realPerDay), asksPerDay: n(raw.asksPerDay, SPEND_DEFAULTS.asksPerDay), approved, used }
}
function write(file: string, s: SpendFile, now: Date): void {
	// Only today's counts are kept.
	const today = day(now)
	const out: SpendFile = { ...s, used: s.used[today] ? { [today]: s.used[today] } : {} }
	mkdirSync(dirname(file), { recursive: true })
	const tmp = `${file}.${process.pid}.tmp`
	writeFileSync(tmp, JSON.stringify(out, null, 1) + "\n", { mode: 0o600 })
	renameSync(tmp, file)
}

export function spendSettings(file: string): SpendSettings {
	const { realRuns, realPerDay, asksPerDay } = read(file)
	return { realRuns, realPerDay, asksPerDay }
}
export function setSpend(file: string, change: Partial<SpendSettings>, now = new Date()): SpendSettings {
	const s = { ...read(file), ...change }
	write(file, s, now)
	return spendSettings(file)
}
// The person's yes on this machine for one plan (`bringup approve <plan id>`).
export function approveHere(file: string, planId: string, now = new Date()): void {
	const s = read(file)
	s.approved = [...s.approved.filter((a) => a.id !== planId), { id: planId, at: now.getTime() }]
	write(file, s, now)
}

// May Studio start this real run here now? Takes one of today's runs when it may (and uses up the plan's yes).
// How the person says yes on this machine: the npm install's command (a clone runs `npm run bringup -- approve <id>`).
export const approveCommand = (planId: string): string => `npx bringup-mcp approve ${planId}`
export function takeRealRun(file: string, planId: string, now = new Date()): { ok: true } | { ok: false; reason: string; needsYes?: true } {
	const s = read(file)
	if (s.realRuns === "never") return { ok: false, reason: "this machine doesn't start real-model runs from Studio (its setting is never: `bringup studio-runs ask` or `allow` changes it)" }
	const yes = s.approved.find((a) => a.id === planId && a.at <= now.getTime() && now.getTime() - a.at <= YES_TTL_MS)
	if (s.realRuns === "ask" && !yes) return { ok: false, needsYes: true, reason: `waiting for your yes on this machine: run \`${approveCommand(planId)}\` there (or approve plan ${planId} in Claude Code), then start again` }
	const today = (s.used[day(now)] ??= { real: 0, asks: 0 })
	if (today.real >= s.realPerDay) return { ok: false, reason: `this machine's limit of ${s.realPerDay} real-model run${s.realPerDay === 1 ? "" : "s"} a day from Studio is reached (\`bringup studio-runs --per-day <n>\` changes it)` }
	today.real++
	s.approved = s.approved.filter((a) => a.id !== planId)
	write(file, s, now)
	return { ok: true }
}
// May Studio start this mock system here now (S37)? It spends nothing, but it builds what Studio sent: each board's link.h
// is generated from the spec and compiled in a mock too. So it waits for the person's yes on this machine, whatever the
// real-run setting, and uses that yes up.
export function takeBuildYes(file: string, planId: string, now = new Date()): { ok: true } | { ok: false; reason: string; needsYes: true } {
	const s = read(file)
	const yes = s.approved.find((a) => a.id === planId && a.at <= now.getTime() && now.getTime() - a.at <= YES_TTL_MS)
	if (!yes) return { ok: false, needsYes: true, reason: `waiting for your yes on this machine: a system from Studio builds firmware from its spec here, so run \`${approveCommand(planId)}\` there (or approve plan ${planId} in Claude Code), then start again` }
	s.approved = s.approved.filter((a) => a.id !== planId)
	write(file, s, now)
	return { ok: true }
}
export function takeAsk(file: string, now = new Date()): { ok: true } | { ok: false; reason: string } {
	const s = read(file)
	const today = (s.used[day(now)] ??= { real: 0, asks: 0 })
	if (today.asks >= s.asksPerDay) return { ok: false, reason: `this machine's limit of ${s.asksPerDay} questions a day from Studio is reached` }
	today.asks++
	write(file, s, now)
	return { ok: true }
}
