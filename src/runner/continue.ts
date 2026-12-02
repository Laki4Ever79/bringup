// Continuing a design (bringup continue, the MCP's continue_design, the hub's continue route): a new run seeded from an
// ended run's contract, its latest (contract.json) or revision N (contracts/rev-N.json, "branch from revision N"). The
// new run keeps its own folder, with continued-from.json pointing back; the ended run is never written to.
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ContractSnapshot } from "../contract/types.ts"
import { checkedSnapshot } from "../contract/checked.ts"

export function continueSeed(from: string, revision?: number): { contract: ContractSnapshot; from: string } | { error: string } {
	if (!existsSync(join(from, "brief.md"))) return { error: `${from} is not a design's run folder (no brief.md)` }
	if (revision !== undefined && !(Number.isInteger(revision) && revision > 0)) return { error: `--rev takes a revision number, got ${revision}` }
	const file = revision === undefined ? join(from, "contract.json") : join(from, "contracts", `rev-${revision}.json`)
	if (!existsSync(file)) return { error: revision === undefined ? `${from} has no contract.json yet (the run never wrote one)` : `${from} has no revision ${revision} (contracts/rev-${revision}.json)` }
	// Every field through the contract's own shape check (S38): a run folder can come from another machine, and its
	// values become firmware.
	try {
		return { contract: checkedSnapshot(file), from }
	} catch (e) {
		return { error: (e as Error).message }
	}
}
