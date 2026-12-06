// A free draft of what a run would make, shown in the plan before anyone pays (docs/backlog.md "Show the solution before
// spending"; the user, 26 Nov 2026: "user should be presented the solution, so we are made sure they are happy with
// it"). Plain code only, no model call, no mock, no board build: the closest scripted reference design for the brief,
// its parts, the smallest board those parts could sit on by the space check's density floor, and a robot's figures
// from the mechanics checks. Every number is a draft estimate: the run's agents decide, parts can change and the board
// can grow.
//
// The draft is for a person to read and nothing else. It is never saved with the plan (plan-gate.ts save drops it,
// readRunPlan ignores one in a file), so nothing a paid run reads can carry it.
import { scriptedDesignFor, motionFromBrief, hatFromBrief, hatDesign, LOGGER_DESIGN, LOGGER_WAKE_DESIGN, BEACON_DESIGN, STM32_LOGGER_DESIGN, CNC_DESIGN, CNC_FLUIDNC_DESIGN, PRINTER_DESIGN, ARM_BOARD, ROVER_BOARD, ROVER4_BOARD, EUROBOT_BOARD } from "../inference/scripts.ts"
import { placeParts } from "../codegen/circuit.ts"
import { COURTYARD_MM, MAX_DENSITY } from "../contract/space.ts"
import { mechanicsFigures } from "../mechanics/checks.ts"
import { briefKind, type DesignKind } from "../contract/design-kind.ts"
import type { ContractSnapshot, ContractValues } from "../contract/types.ts"

export const DRAFT_LABEL = "Draft, before the run"
export const DRAFT_NOTE = "free (plain code, no model); the run's agents decide, so parts can change and the board can grow"
// The most parts listed per board; past it, how many more.
export const DRAFT_PARTS = 12

export interface BoardDraft {
	board: string
	// The scripted reference design the draft starts from (its own summary), or null when none is close to the brief.
	reference: string | null
	parts: { ref: string; role: string; mpn: string }[]
	// The smallest board these parts could take: their courtyards at the routing ceiling (space.ts MAX_DENSITY), at the
	// reference outline's proportions. The space check's floor, not a placement: a lower bound.
	boardMm: { widthMm: number; heightMm: number; areaMm2: number; exact?: true } | null
	figures: { check: string; value: string; limit: string; ok: boolean }[]
}
export interface PlanDraft {
	label: typeof DRAFT_LABEL
	note: typeof DRAFT_NOTE
	boards: BoardDraft[]
	// How long the draft took, for the report and the page (plain code; a board's placement is most of it).
	ms: number
}

const clean = (s: unknown, max = 120) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
// Each kind's scripted references. The scripted pick falls back to the logger for any brief it doesn't know: that is no
// reference, unless the brief asks for a logger or a beacon; a machine's pick must be one of its own kind's.
const REFERENCES: Record<DesignKind, Set<unknown>> = {
	board: new Set([LOGGER_DESIGN, LOGGER_WAKE_DESIGN, STM32_LOGGER_DESIGN, BEACON_DESIGN]),
	cnc: new Set([CNC_DESIGN, CNC_FLUIDNC_DESIGN]),
	printer: new Set([PRINTER_DESIGN]),
	arm: new Set([ARM_BOARD]),
	rover: new Set([ROVER_BOARD, ROVER4_BOARD, EUROBOT_BOARD]),
}
function referenceFor(brief: string): (Partial<ContractValues> & { parts: ContractValues["parts"] }) | null {
	let hat = null
	try {
		hat = hatFromBrief(brief)
	} catch {
		return null
	}
	if (hat) return hatDesign(hat) as unknown as Partial<ContractValues> & { parts: ContractValues["parts"] }
	const pick = scriptedDesignFor(brief) as Partial<ContractValues> & { parts: ContractValues["parts"] }
	const kind = briefKind(brief)
	if (!REFERENCES[kind].has(pick)) return null
	if (kind === "board" && !/\b(logger|beacon)\b|\btemperature\b|\bhumidity\b/i.test(brief)) return null
	return pick.motion ? { ...pick, motion: motionFromBrief(brief) } : pick
}

function boardFloor(s: ContractSnapshot): BoardDraft["boardMm"] {
	const o = s.values.outline
	if (!o || !s.values.parts?.length) return null
	// A board whose size is fixed (a HAT on its module's outline) is that size, whatever its parts need.
	if (s.values.requirements?.size?.exact) return { widthMm: o.widthMm, heightMm: o.heightMm, areaMm2: Math.round(o.widthMm * o.heightMm), exact: true }
	const placed = placeParts(s)
	const area = placed.reduce((a, p) => a + (p.w + 2 * COURTYARD_MM) * (p.h + 2 * COURTYARD_MM), 0) / MAX_DENSITY
	const k = Math.sqrt(area / (o.widthMm * o.heightMm))
	return { widthMm: Math.ceil(o.widthMm * k), heightMm: Math.ceil(o.heightMm * k), areaMm2: Math.round(area) }
}

export function boardDraft(board: string, brief: string): BoardDraft {
	const none: BoardDraft = { board: clean(board, 40), reference: null, parts: [], boardMm: null, figures: [] }
	let ref = null
	try {
		ref = referenceFor(brief)
	} catch {
		return none
	}
	if (!ref) return none
	const s: ContractSnapshot = { revision: 0, versions: {} as ContractSnapshot["versions"], values: ref }
	let boardMm: BoardDraft["boardMm"] = null
	let figures: BoardDraft["figures"] = []
	try {
		boardMm = boardFloor(s)
	} catch {}
	try {
		figures = mechanicsFigures(s).map((f) => ({ check: clean(f.check, 60), value: clean(f.value, 40), limit: clean(f.limit, 60), ok: Boolean(f.ok) }))
	} catch {}
	return {
		board: none.board,
		reference: clean(ref.requirements?.summary) || null,
		parts: (ref.parts ?? []).map((p) => ({ ref: clean(p.ref, 12), role: clean(p.role, 30), mpn: clean(p.mpn, 60) })),
		boardMm,
		figures,
	}
}

// One draft per board brief, named as the plan names its boards.
export function planDraft(boards: { name: string; brief: string }[], now = () => performance.now()): PlanDraft {
	const t0 = now()
	const drafts = boards.map((b) => boardDraft(b.name, b.brief))
	return { label: DRAFT_LABEL, note: DRAFT_NOTE, boards: drafts, ms: Math.round(now() - t0) }
}

// The draft as plain lines, for the plan's text (the CLI, the MCP answer, Studio).
export function draftLines(d: PlanDraft): string[] {
	const out = [`${DRAFT_LABEL} (${DRAFT_NOTE}):`]
	for (const b of d.boards) {
		const who = d.boards.length > 1 ? `${b.board}: ` : ""
		if (!b.reference) {
			out.push(`  ${who}no reference design is close to this brief; the run chooses the parts and the board size.`)
			continue
		}
		const shown = b.parts.slice(0, DRAFT_PARTS).map((p) => `${p.mpn} (${p.role})`).join(", ")
		const more = b.parts.length > DRAFT_PARTS ? `, and ${b.parts.length - DRAFT_PARTS} more` : ""
		out.push(`  ${who}from the reference design "${b.reference}": ${b.parts.length} parts: ${shown}${more}.`)
		if (b.boardMm?.exact) out.push(`  ${who}board: ${b.boardMm.widthMm} × ${b.boardMm.heightMm} mm, a fixed size (draft estimate).`)
		else if (b.boardMm) out.push(`  ${who}board: at least about ${b.boardMm.widthMm} × ${b.boardMm.heightMm} mm (${(b.boardMm.areaMm2 / 100).toFixed(1)} cm² of parts at the routing ceiling; draft estimate).`)
		if (b.figures.length) out.push(`  ${who}robot figures (draft estimates):`, ...b.figures.map((f) => `    - ${f.check}: ${f.value} (${f.ok ? "within" : "outside"} ${f.limit})`))
	}
	return out
}
