type Graded = { severity?: string; [key: string]: unknown }
export function isBlocking(v: Graded | null | undefined): boolean
export function openViolations<V extends { severity?: string }>(vs: readonly V[] | null | undefined): V[]
export function blockingCount(vs: readonly Graded[] | null | undefined): number
export function warningsOf<V extends { severity?: string }>(vs: readonly V[] | null | undefined): V[]
export function warningCount(vs: readonly Graded[] | null | undefined): number
export interface LibraryUsed { dir: string; commit: string | null; dirty: boolean; preferred: number; banned: number; problems: number; problemList: { file: string; line: number; why: string }[]; found: "flag" | "brief" | "cwd" | "out" }
type LibFinding = { kind: string; message: string; severity?: string; [key: string]: unknown }
export function checkAtSettle(events: readonly { type?: string; payload?: any }[] | null | undefined): { revision?: number; violations?: { kind: string; message: string; severity?: string }[] } | null
export function failedBuilds(events: readonly { type?: string; payload?: any }[] | null | undefined): { kind: string; revision: number; error: unknown }[]
export function libraryAtOrder(events: readonly { type?: string; payload?: any }[] | null | undefined): { used: LibraryUsed | null; revision: number | null; findings: LibFinding[]; blocking: LibFinding[] }
