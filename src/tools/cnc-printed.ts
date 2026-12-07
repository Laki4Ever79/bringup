// A stepper machine's printed parts (py/cnc_printed.py): a NEMA 17 mount per motor and, on a mill, the spindle's clamp,
// from the catalog's numbers (the stepper's face, the spindle's body). Run only for a design with a `cnc`; the package
// copies the STL and STEP files into printed/ (src/package/build.ts).
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import type { ContractValues } from "../contract/types.ts"
import type { MechCatalog } from "../mechanics/catalog.ts"
import { isPrint, type CncSpec, type PrintSpec } from "../cnc/types.ts"
import { explainToolError } from "./explain.ts"
import { MILL_RIB_MM } from "../printer/shapes.ts"
import { DEFAULT_REPEAT_MM, machinePrintedParts, printerPrintedParts, toolMmOf, type PrintedPart } from "../printer/printed-parts.ts"

const exec = promisify(execFile)

export interface CncPrintedPart { name: string; qty: number; file: string; sizeMm: number[]; print: { ok: boolean; issues: string[] }; fit?: { ok: boolean; issues: string[]; checked: number; assumes?: string[] } }
export type CncPrintedResult = { ok: true; dir: string; parts: CncPrintedPart[]; files: string[] } | { ok: false; reason: string }

// What py/cnc_printed.py builds, from the contract and the catalog; null when a number it needs isn't in the catalog.
export function cncPrintedInput(values: Pick<ContractValues, "cnc" | "cncTargets">, cat: MechCatalog): { motor: Record<string, number> | null; spindle: { bodyDiaMm: number } | null; printer?: PrintedPart[]; missing: string[] } | null {
	const spec = values.cnc as CncSpec | undefined
	if (!spec) return null
	const missing: string[] = []
	const motors = spec.axes.reduce((n, a) => n + a.motors, 0) + (isPrint(spec) ? 1 : 0)
	const mpn = spec.axes[0]?.motor
	const st = (cat.steppers ?? []).find((s) => s.mpn === mpn) as unknown as Record<string, number> | undefined
	const face = st && ["frameMm", "holeSpacingMm", "holeThreadMm", "pilotMm"].every((k) => typeof st[k] === "number") ? { count: motors, frameMm: st.frameMm, holeSpacingMm: st.holeSpacingMm, holeThreadMm: st.holeThreadMm, pilotMm: st.pilotMm } : null
	if (!face) missing.push(`the motor mount: ${mpn}'s face (hole spacing, thread, pilot) isn't in the catalog`)
	let spindle: { bodyDiaMm: number } | null = null
	if (!isPrint(spec)) {
		const sp = (cat.spindles ?? []).find((s) => s.mpn === (spec as Exclude<CncSpec, PrintSpec>).spindle.part)
		if (sp?.bodyDiaMm) spindle = { bodyDiaMm: sp.bodyDiaMm }
		else missing.push("the spindle clamp: the spindle's body diameter isn't in the catalog")
	}
	// A printer's own parts, RepRap style (BRI-144): printed where the heat and stiffness checks pass, else bought.
	const printer = isPrint(spec) ? printerPrintedParts(spec as PrintSpec, cat, values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM) : undefined
	// A mill's mount and clamp are built only when they pass their checks under the cut (lead-2's item a): a bought part
	// gets no STL to print.
	const bought = (name: string) => !printer && machinePrintedParts(spec, cat, values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(values.cncTargets)).some((p) => p.name === name && p.made === "bought")
	return { motor: face && printer ? { ...face, plateMm: 6 } : face && !bought("motor-mount") ? { ...face, ribMm: MILL_RIB_MM } : null, spindle: spindle && !bought("spindle-clamp") ? spindle : null, ...(printer ? { printer } : {}), missing }
}

export async function buildCncPrinted(python: string, root: string, dir: string, values: Pick<ContractValues, "cnc" | "cncTargets">, cat: MechCatalog): Promise<CncPrintedResult> {
	const input = cncPrintedInput(values, cat)
	if (!input) return { ok: false, reason: "no stepper machine to build" }
	if (!input.motor && !input.spindle) return input.missing.length ? { ok: false, reason: input.missing.join("; ") } : { ok: true, dir: join(dir, "cnc"), parts: [], files: [] }
	mkdirSync(dir, { recursive: true })
	const file = join(dir, "cnc-printed-input.json")
	writeFileSync(file, JSON.stringify(input, null, 1))
	try {
		await exec(python, [join(root, "py", "cnc_printed.py"), file, dir], { timeout: 300_000 })
	} catch (e) {
		const err = String((e as { stderr?: string }).stderr ?? e)
		return { ok: false, reason: explainToolError(err) ?? err.trim().split("\n").filter(Boolean).at(-1) ?? "the printed-parts generator failed" }
	}
	const out = join(dir, "cnc")
	const parts = existsSync(join(out, "parts.json")) ? (JSON.parse(readFileSync(join(out, "parts.json"), "utf8")) as CncPrintedPart[]) : []
	const files = parts.flatMap((p) => [join(out, p.file), join(out, p.file.replace(/\.stl$/, ".step"))]).filter((f) => existsSync(f))
	return { ok: true, dir: out, parts, files }
}
