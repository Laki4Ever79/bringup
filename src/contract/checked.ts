// A contract read from disk (S38): a run folder can come from someone else's machine (continue, package, simulate, a
// system's existing board), and the generators write its values into firmware. So every contract read from a file
// goes through the contract's own full shape check (shapeError on every field, which holds pin signals and part refs to
// the patterns a live proposal does) before anything uses it. The rules that need the catalog or the current values
// (catalog membership, one signal per GPIO) are a live proposal's alone.
import { readFileSync } from "node:fs"
import { shapeError } from "./contract.ts"
import { FIELDS, type ContractSnapshot, type FieldName } from "./types.ts"

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

// Why this isn't a contract snapshot, or null when it is: a whole revision number, known fields each of its own shape,
// and whole version numbers.
export function snapshotError(c: unknown): string | null {
	if (!obj(c)) return "not a contract snapshot (an object {revision, values, versions})"
	if (!(Number.isInteger(c.revision) && (c.revision as number) >= 0)) return "its revision is not a whole number"
	if (!obj(c.values)) return "it has no values"
	for (const [field, value] of Object.entries(c.values)) {
		if (!(FIELDS as readonly string[]).includes(field)) return `${JSON.stringify(field.slice(0, 40))} is not a contract field`
		if (value === undefined || value === null) continue
		const why = shapeError(field as FieldName, value)
		if (why) return `${field}: ${why}`
	}
	if (c.versions !== undefined && !(obj(c.versions) && Object.entries(c.versions).every(([k, v]) => (FIELDS as readonly string[]).includes(k) && Number.isInteger(v)))) return "its versions are not whole numbers per field"
	return null
}

// The contract in this file, checked; throws, naming the file and what is wrong, when it isn't one.
export function checkedSnapshot(file: string): ContractSnapshot {
	let parsed: unknown
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"))
	} catch (e) {
		throw new Error(`${file} is not a contract snapshot: ${(e as Error).message}`)
	}
	const why = snapshotError(parsed)
	if (why) throw new Error(`${file} is not a usable contract snapshot: ${why}`)
	return parsed as ContractSnapshot
}
