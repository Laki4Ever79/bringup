// BRI-33: the setup domains this machine's own designs need, read from its runs (lean deps, the user 27 Nov 2026: "only
// what they need. Like if they want to build CNCs, only they pull needed deps"). `setup` offers these, not every domain.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { envPath } from "../env/paths.ts"
import type { Domain } from "./domains.ts"

// Where this machine's runs go, as the MCP server keeps them: a git checkout's out/, an npm install's ~/.bringup/runs;
// BRINGUP_OUT overrides both.
export function runsRoot(): string {
	const root = fileURLToPath(new URL("../..", import.meta.url))
	return envPath("BRINGUP_OUT") ?? (existsSync(join(root, ".git")) ? join(root, "out") : join(homedir(), ".bringup", "runs"))
}

export interface DesignNeeds {
	// How many designs (run folders with a contract) were read.
	designs: number
	// The domains they need, each with the first design that needs it.
	needs: Partial<Record<Domain, string>>
}

// What one design needs, from its contract's fields and what its run has built:
// - board, case and firmware: every design has a board (its pins or outline), printed parts and a chip's firmware;
// - routing (Freerouting and KiCad's fab checks) with the board, as one pair: a first board is routed on the best path
//   too (lead-2, 9 Dec 2026: "always get what a design needs to perform best");
// - sim: a robot (its motion);
// - grblhal, fluidnc or marlin: a CNC or printer on that firmware.
export function needsOf(values: Record<string, unknown>): Domain[] {
	const out: Domain[] = []
	const cnc = values.cnc as { firmware?: unknown } | undefined
	if (values.pins || values.outline || cnc) out.push("board", "routing")
	if (values.outline || values.mechanics || cnc) out.push("case")
	if (values.pins || cnc) out.push("firmware")
	if (values.motion) out.push("sim")
	if (cnc && (cnc.firmware === "grblhal" || cnc.firmware === "fluidnc" || cnc.firmware === "marlin")) out.push(cnc.firmware)
	return out
}

// The newest designs first, at most `limit` of them: a long-used machine's needs are its recent work.
export function designNeeds(dir = runsRoot(), limit = 200): DesignNeeds {
	const needs: DesignNeeds["needs"] = {}
	let names: string[]
	try {
		names = readdirSync(dir)
	} catch {
		return { designs: 0, needs }
	}
	const runs = names
		.map((n) => ({ n, f: join(dir, n, "contract.json") }))
		.flatMap((r) => {
			try {
				return [{ ...r, t: statSync(r.f).mtimeMs }]
			} catch {
				return []
			}
		})
		.sort((a, b) => b.t - a.t)
		.slice(0, limit)
	let designs = 0
	for (const r of runs) {
		let values: Record<string, unknown>
		try {
			values = (JSON.parse(readFileSync(r.f, "utf8")) as { values?: Record<string, unknown> }).values ?? {}
		} catch {
			continue
		}
		designs++
		for (const d of needsOf(values)) needs[d] ??= r.n
	}
	return { designs, needs }
}
