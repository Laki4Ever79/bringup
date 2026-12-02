// The mirror protocol between a run on the user's machine and Oposum Studio (docs/superpowers/plans/2026-11-26-
// bringup-studio-hosted.md, Task 1). The connector sends a run folder's changes up as FileChanges and takes Studio's
// commands back down as lines for the files the hub appends. Plain data over HTTPS: no WebSocket, no new dependency.
//
// This file is public, in the engine: it must never import src/dashboard (the private page) or cloud/ (the server).
import { createHash } from "node:crypto"

export type FileState = { size: number; sha256: string }

// A change to one file of the run, path relative to the run folder with "/" separators. "append": the file grew and
// what was there is unchanged, so only the new bytes go up (a trace.jsonl growing by one event). "put": the whole file
// (a new file, a rewritten contract.json, a file that shrank). "delete": it's gone. data is base64.
export type FileChange = { path: string; kind: "append"; offset: number; data: string } | { path: string; kind: "put"; sha256: string; data: string } | { path: string; kind: "delete" }

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex")

export function fileState(content: Buffer): FileState {
	return { size: content.length, sha256: sha256(content) }
}

// What changed between the state last sent and the file's content now. An append only when the file grew and its first
// prev.size bytes hash to what was sent: a file rewritten to something longer is a put, never an append on a stale
// prefix.
export function diffFile(prev: FileState | undefined, next: Buffer, path: string): FileChange {
	if (prev && next.length > prev.size && sha256(next.subarray(0, prev.size)) === prev.sha256) return { path, kind: "append", offset: prev.size, data: next.subarray(prev.size).toString("base64") }
	return { path, kind: "put", sha256: sha256(next), data: next.toString("base64") }
}

// Build products and caches stay on the machine: a firmware build's .pio folder, node_modules, the package's .work,
// linker outputs, the connector's own bookkeeping (.studio/), a firmware image over 4 MB and anything over 32 MB (a
// recorded simulation video). grblhal-src: a CNC's vendored grblHAL source tree (thousands of upstream files, its own
// placeholder passwords), rebuilt on the machine, never part of the design's files.
// build and install (any depth) and colcon's ros/ws/log: a build's raw trees. colcon's log records the build's whole
// environment (a native build's API keys with it), and build trees carry the machine's absolute paths (S16).
const SKIP_DIRS = new Set([".pio", "node_modules", ".work", ".package-work", ".studio", ".git", "grblhal-src"])
// In any case: a Windows or macOS folder named Build is the same folder.
const SKIP_DIRS_ANY_CASE = new Set(["build", "install"])
const SKIP_TREES = [["ros", "ws", "log"]]
const underTree = (parts: string[]) => SKIP_TREES.some((t) => parts.some((_, i) => i + t.length < parts.length && t.every((seg, k) => parts[i + k].toLowerCase() === seg)))
// The run's own local git repo (src/runner/history-repo.ts), the run's and each system board's: history/ at the run root
// and boards/<name>/history/ only, never synced. A design folder that happens to be named history still syncs.
export const underHistoryRepo = (parts: string[]) => (parts.length > 1 && parts[0] === "history") || (parts.length > 3 && parts[0] === "boards" && parts[2] === "history")
export const MAX_FILE_BYTES = 32 * 1024 * 1024
export const MAX_BIN_BYTES = 4 * 1024 * 1024
// Files that hold credentials (the firmware template tells people to put WIFI_PASS in include/secrets.h): never synced,
// and the secret scan (src/security/scrub.ts) holds a design that has one. Keep the two in step through this one function.
// SSH keys by their default names: id_rsa, id_ed25519, id_ecdsa, id_dsa, and anything that starts with one
// (id_ed25519_old, id_rsa.bak). A name ending in .pub is the public half (id_ed25519.pub): not a secret, so it syncs, and
// its contents go through the scan like any other file's.
export function isSecretFileName(name: string): boolean {
	return /^(?:secrets|credentials)(?:\..*)?$/i.test(name) || /\.(?:pem|key|ppk)$/i.test(name) || (/^id_(?:rsa|ed25519|ecdsa|dsa)/i.test(name) && !/\.pub$/i.test(name))
}
export function syncable(path: string, size: number): boolean {
	const parts = path.split(/[\\/]/)
	if (parts.some((p) => SKIP_DIRS.has(p) || SKIP_DIRS_ANY_CASE.has(p.toLowerCase())) || underTree(parts) || underHistoryRepo(parts)) return false
	const name = parts[parts.length - 1]
	if (name.endsWith(".elf") || isSecretFileName(name)) return false
	if (name.endsWith(".bin") && size > MAX_BIN_BYTES) return false
	return size <= MAX_FILE_BYTES
}

// The files the hub appends to a run (src/runner/requests.ts, decisions.ts, steer.ts, drift.ts; src/system/run.ts):
// the only ones Studio's commands may write.
// bench-commands.jsonl: the Real robot tab's test buttons (src/bench/bench-commands.ts), written to the robot by bench-stream.
export const WRITEBACK_FILES = ["requests.jsonl", "decisions.jsonl", "steer.jsonl", "drift-actions.jsonl", "system-requests.jsonl", "bench-commands.jsonl"] as const
export type WritebackFile = (typeof WRITEBACK_FILES)[number]

// One line Studio wants appended to one of those files; id is the server's, unique per run, so a command applied twice
// lands once.
export type Command = { file: WritebackFile; line: string; id: string }
