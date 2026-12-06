// S42 (lead-6, 3 Dec 2026): a small zstd file of a frame with no declared size plus a frame declaring a large one left
// the total unknown, and the large frame was decoded to its own declared size before any check: a 25 KB file allocated
// 0.9-1.7 GB before it was refused, past Studio's MemoryMax. Every frame's decode is now bounded by what is left first.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { zstdCompressSync } from "node:zlib"
import { tempDir } from "./helpers.ts"

const MB = 1024 * 1024
// A hand-made frame with no declared size ("hello\n" raw), then a real frame declaring 64 MB of zeros.
function mixed(declaredMb: number): Buffer {
	const a = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, (6 << 3) | 1, 0, 0, ...Buffer.from("hello\n")])
	const big = Buffer.alloc(declaredMb * MB)
	return Buffer.concat([a, (zstdCompressSync as unknown as (b: Buffer, o: object) => Buffer)(big, { pledgedSrcSize: big.length })])
}

test("S42: a small zstd mixing an unsized frame with a large declared one is held without allocating past the budget", () => {
	const dir = tempDir()
	const file = join(dir, "mixed.zst")
	writeFileSync(file, mixed(64))
	// Measured in a child, so its peak is this decode's alone.
	const script = `const { inflateZstd, findSecrets } = await import(${JSON.stringify(join(import.meta.dirname, "..", "src", "security", "scrub.ts"))});
const fs = await import("node:fs"); const b = fs.readFileSync(${JSON.stringify(file)});
const before = process.resourceUsage().maxRSS; const r = inflateZstd(b); const hits = findSecrets(${JSON.stringify(dir)}, ["mixed.zst"]);
console.log(JSON.stringify({ held: "held" in r ? r.held : null, hits: hits.map((h) => h.kind), addedMb: (process.resourceUsage().maxRSS - before) / 1024 }))`
	const out = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { encoding: "utf8" }).trim().split("\n").pop()!) as { held: string | null; hits: string[]; addedMb: number }
	assert.ok(out.held === "too-large" || out.held === "unreadable", `held: ${out.held}`)
	assert.ok(out.hits.some((k) => /too-large|unreadable/.test(k)), `the scan holds it: ${out.hits.join(",")}`)
	assert.ok(out.addedMb < 60, `peak grew ${out.addedMb.toFixed(0)} MB while it was decoded and scanned`)
})
