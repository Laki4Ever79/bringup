export const AGENT_COLORS: Record<string, string>
export function scrubberModel(events: any[]): { dots: any[]; boards: number[] }
export function boardFor(model: { boards: number[] }, revision: number): number | null
export function contractDiff(field: string, before: any, after: any): string[]
export function changedRefs(before: any, after: any): string[]
export function prCards(events: any[], snapshots: Map<number, any>): any[]
export function checkPills(events: any[]): any[]
export function parseBattery(reportText: string): { days: number; targetDays: number | null } | null
export function benchState(events: any[]): { source: "real" | "fake" | "replay"; meter: boolean; ports: any; flash: any; verdict: any; measured: any; instruction: { revision: number | null; action: string; text: string } | null; blink: { revision: number; source: string; blinkMs: number | null; tiltBlinkMs: number | null; expected: { blinkMs: number; tiltBlinkMs: number; tiltDeg: number }; pass: boolean; detail: string } | null } | null
export function flashSteps(flash: any): { key: string; label: string; state: "done" | "active" | "failed" | "todo" }[]
export function attitude(ax: number, ay: number, az: number): { pitch: number; roll: number }
export function lowPass(prev: { pitch: number; roll: number }, next: { pitch: number; roll: number }, k: number): { pitch: number; roll: number }
export class TelemetryBuffer {
	constructor(windowMs?: number)
	windowMs: number
	current: { at: number; mA: number }[]
	tilt: { at: number; tilt: number }[]
	led: { at: number; led: number; shake?: number }[]
	lastImu: { ax: number; ay: number; az: number; at: number } | null
	imu: boolean | null
	shake: boolean | null
	add(samples: any[]): void
}
export function safeUrl(url: unknown): string | null
export function sourcingRows(item: any): {
	sources: { supplier: string; url: string | null; stock: string; price: string; note: string | null }[]
	alternatives: { mpn: string; lcsc: string | null; stock: string; price: string; changes: string[] }[]
	suggestion: { elsewhere: string[]; alternative: string | null; request: string | null } | null
}
export function readinessLine(readiness: any, ref: string): { status: string; warn: boolean } | null
export function statusLedRef(contract: any): string | null
export function ledMirror(input: { contract: any; bench: any; led: { at: number; led: number; shake?: number }[] }): { ref: string; on: boolean; color: "red" | "green"; label: string } | null
export function relativeGravity(g0: number[], g: number[]): number[]
export function toggleOpen(open: string | null, clicked: string | null): string | null
export function readinessShort(readiness: { supplier: string; total: number; counts: { listed: number }; lines?: { ref: string; status: string }[] } | null): string
export function runPhase(s: { settled: { settled: boolean } | null; stay: boolean; alive: boolean; benchLive: boolean; stopped: boolean }): { bar: "live" | "bench" | "waiting" | "stopped" | "settled"; pill: string; open: boolean }
export function composerPrompt(bar: string, settled: { settled: boolean } | null, opts?: { scripted?: boolean }): string
export function foldHeader(kind: "parts" | "revisions" | "register", data?: { count?: number; totalUsd?: number | null; added?: number; changed?: number }): string
export interface FoldStorage { getItem(k: string): string | null; setItem(k: string, v: string): void }
export function foldOpen(storage: FoldStorage | null | undefined, kind: string): boolean
export function setFold(storage: FoldStorage | null | undefined, kind: string, open: boolean): void
export interface DriftRow { id: string; name: string; path: string; at: string; items: string[]; kind: string; message: string; status: string; revert: { enabled: boolean; reason: string }; adopt: { enabled: boolean; reason: string }; requestId: string | null }
export function driftView(drift: { live?: boolean; entries?: any[] } | null): { open: number; rows: DriftRow[]; live: boolean }
export function rippleMarks(before: any, after: any): { added: string[]; changed: string[] }
export function scriptedBriefs(briefs: { name: string; text: string }[]): { name: string; label: string; text: string }[]
export function batteryLabel(o: { days: number; targetDays?: number | null; measured?: boolean; source?: string; short?: boolean }): string
export interface FilesEdit { id: string; name: string; path: string; at: string; items: string[]; says: string; action: "adopt" | "revert" | null; open: boolean; folded: boolean; requestId: string | null }
export interface FilesHistory { id: string; revision: number; at: string; subject: string; source: string; sourceLabel: string; requestId: string | null }
export function filesView(files: any): { show: boolean; chip: string; folder: string | null; git: boolean; dirty: boolean; edits: FilesEdit[]; history: FilesHistory[]; open: number }
