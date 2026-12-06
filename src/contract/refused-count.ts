// How many stored contracts the current field rules (shapeError) would refuse, read-only, before a rule change ships
// (lead-2, 3 Dec 2026, for S41's name rules). Walks a folder for contract.json and contracts/rev-N.json and prints only
// counts per field: never a value, a path or an id (the folder may be Studio's data, other people's designs).
//   node --import tsx src/contract/refused-count.ts <folder>          (a checkout)
//   node .build-x/src/contract/refused-count.js <folder>              (a precompiled build: npm run build:cloud -- .build-x)
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { shapeError } from "./contract.ts"
import type { FieldName } from "./types.ts"

export interface RefusedCount {
	files: number
	unreadable: number
	refused: number
	byField: Record<string, number>
}

const CONTRACT_FILE = /^(contract|rev-\d+)\.json$/

export function countRefused(root: string, max = 2_000_000): RefusedCount {
	const out: RefusedCount = { files: 0, unreadable: 0, refused: 0, byField: {} }
	const walk = (dir: string, depth: number) => {
		if (depth > 12 || out.files >= max) return
		let names: string[]
		try {
			names = readdirSync(dir)
		} catch {
			return
		}
		for (const n of names) {
			const p = join(dir, n)
			let st
			try {
				st = lstatSync(p)
			} catch {
				continue
			}
			// Links aren't followed: only what is stored here is counted.
			if (st.isSymbolicLink()) continue
			if (st.isDirectory()) walk(p, depth + 1)
			else if (st.isFile() && CONTRACT_FILE.test(n) && st.size < 16 * 1024 * 1024) {
				out.files++
				let values: Record<string, unknown> | null = null
				try {
					const j = JSON.parse(readFileSync(p, "utf8")) as { values?: unknown }
					values = j && typeof j === "object" ? ((j.values && typeof j.values === "object" ? j.values : j) as Record<string, unknown>) : null
				} catch {}
				if (!values) {
					out.unreadable++
					continue
				}
				let refused = false
				for (const [field, value] of Object.entries(values)) {
					let why: string | null = null
					try {
						why = shapeError(field as FieldName, value)
					} catch {
						why = "threw"
					}
					if (why) {
						refused = true
						// The rule's own words up to the first ":" (no value follows it there).
						const rule = `${field}: ${why.split(":")[0].slice(0, 80)}`
						out.byField[rule] = (out.byField[rule] ?? 0) + 1
					}
				}
				if (refused) out.refused++
			}
		}
	}
	walk(root, 0)
	return out
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const root = process.argv[2]
	if (!root) {
		console.error("usage: refused-count <folder>")
		process.exit(2)
	}
	console.log(JSON.stringify(countRefused(root), null, 1))
}
