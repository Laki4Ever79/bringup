import { readFileSync } from "node:fs"
import { termsForbid } from "../tools/shop-terms.ts"
// JLCPCB order estimate, kept apart from build.ts so the cost field (src/tools/board-cost.ts) can use it without
// importing the whole package builder (an import cycle through the scripted agents).
// JLCPCB's published price rules (economic PCBA), for a labelled estimate of the order: https://jlcpcb.com/help/article/pcb-assembly-price
// (setup $8.18, stencil $1.53, $0.0016 a solder joint, $3.07 feeder loading per extended part; basic and preferred parts
// load free) and the bare board offer (https://jlcpcb.com/blog/free-assembly-1-6-layer-pcb-discount-8-20-layer-pcba: $2
// for 5 two-layer boards up to 100 x 100 mm). Checked 16 Nov 2026, re-checked 4 Dec 2026 (lead-6's audit); JLC's quote at
// upload is the real number. A through-hole part JLCPCB fits by hand (its page's assemblyMode manualWeld): $0.0164 a manual
// joint ($0.015 above 10,000 joints, $0.012 above 30,000) and one "Hand-soldering Labor" fee of $3.58 per order with hand
// soldering (JLCPCB's price page, read 4 Dec 2026 by lead-6; "per order" is our reading of the page).
// While JLCPCB is held (jlcHeld) these figures are recorded 4 Dec 2026, not re-read, and never shown as money (lead-2, 8 Dec
// 2026, on lead-6's split: "No dollar figure shown anywhere while JLCPCB is held; basic-over-extended stays as a rule; any
// number needed internally is marked 'recorded <date>, not re-read'").
export const JLC = { pcb5Usd: 2, pcbMaxMm: 100, setupUsd: 8.18, stencilUsd: 1.53, jointUsd: 0.0016, thtJointUsd: 0.0164, handLaborUsd: 3.58, extendedUsd: 3.07, assembled: 2, checked: "2026-12-04", recorded: "recorded 4 Dec 2026, not re-read" }
// The manual joint rate for an order's count of hand-soldered joints (JLCPCB's tiers).
export const thtJointRate = (joints: number) => (joints > 30000 ? 0.012 : joints > 10000 ? 0.015 : JLC.thtJointUsd)
// held: why no JLCPCB figure is given (its terms forbid automated use: tools/shop-terms.ts, the user's BRI-147 G3 decision,
// 7 Dec 2026); while held, every JLCPCB dollar figure is null and its quote at upload is the only number.
export interface JlcEstimate { held: string | null; pcbUsd: number | null; setupUsd: number | null; stencilUsd: number | null; joints: number; thtJoints: number; jointsUsd: number | null; handLaborUsd: number | null; extended: string[]; extendedUsd: number | null; partsUsd: number | null; totalUsd: number | null }
export const jlcHeld = (): string | null => termsForbid("https://jlcpcb.com/")
// A 4-layer board (circuit.ts boardLayers): JLCPCB publishes no fixed price for 5 four-layer boards (its ad's "1-4 layer,
// 100 x 100 mm, 5 pcs, from $2" is a headline promotion, not a quote; https://jlcpcb.com/ads/pcb-manufacturer-comparison,
// checked 26 Nov 2026), so the estimate leaves the bare boards to JLC's quote rather than guess a figure.
export function jlcEstimate(board: { widthMm: number; heightMm: number; layers?: 2 | 4 }, joints: number, extended: string[], partsPerBoardUsd: number | null, thtJoints = 0): JlcEstimate {
	const pcbUsd = board.layers !== 4 && board.widthMm <= JLC.pcbMaxMm && board.heightMm <= JLC.pcbMaxMm ? JLC.pcb5Usd : null
	// joints: the SMT joints a board; thtJoints: the through-hole ones JLCPCB solders by hand.
	const jointsUsd = Math.round((joints * JLC.jointUsd + thtJoints * thtJointRate(thtJoints * JLC.assembled)) * JLC.assembled * 100) / 100
	const handLaborUsd = thtJoints > 0 ? JLC.handLaborUsd : 0
	const extendedUsd = Math.round(extended.length * JLC.extendedUsd * 100) / 100
	const partsUsd = partsPerBoardUsd === null ? null : Math.round(partsPerBoardUsd * JLC.assembled * 100) / 100
	const totalUsd = pcbUsd === null || partsUsd === null ? null : Math.round((pcbUsd + JLC.setupUsd + JLC.stencilUsd + jointsUsd + handLaborUsd + extendedUsd + partsUsd) * 100) / 100
	const held = jlcHeld()
	if (held) return { held, pcbUsd: null, setupUsd: null, stencilUsd: null, joints, thtJoints, jointsUsd: null, handLaborUsd: null, extended, extendedUsd: null, partsUsd, totalUsd: null }
	return { held: null, pcbUsd, setupUsd: JLC.setupUsd, stencilUsd: JLC.stencilUsd, joints, thtJoints, jointsUsd, handLaborUsd, extended, extendedUsd, partsUsd, totalUsd }
}

// A CSV file's rows after its header (the fab BOM and CPL: quoted cells, doubled quotes).
export const csvRows = (path: string) => readFileSync(path, "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"')))
