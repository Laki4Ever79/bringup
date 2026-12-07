import type { Cost, CostLine } from "../tools/cost.ts"
export function taxBasis(lines: Pick<CostLine, "lineUsd" | "vat">[] | null | undefined): string
export function costText(c: Cost): string
export function costLineText(l: Pick<CostLine, "item" | "mpn" | "qty" | "lineUsd" | "vat" | "source" | "estimatedRate" | "why" | "supplier" | "status">): string
export const COST_GROUPS: { id: "board" | "fees" | "bought"; name: string }[]
export function isBoardLine(l: Pick<CostLine, "supplier" | "item">): boolean
export function costGroup(l: Pick<CostLine, "supplier" | "item">): "board" | "fees" | "bought"
export function boardLineFor(cost: Pick<Cost, "lines"> | null | undefined, part: { mpn?: string; lcsc?: string | null } | null | undefined): CostLine | null
export function costCell(c: { beforeUsd: number | null; afterUsd: number | null; beforeUnpriced?: string[]; afterUnpriced?: string[] } | undefined): string
