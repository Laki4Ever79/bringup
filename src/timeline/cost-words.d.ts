import type { Cost, CostLine } from "../tools/cost.ts"
export function taxBasis(lines: Pick<CostLine, "lineUsd" | "vat">[] | null | undefined): string
export function costText(c: Cost): string
export function pricedFromText(c: Pick<Cost, "pricedFrom"> | null | undefined): string
export function costLineText(l: Pick<CostLine, "item" | "mpn" | "qty" | "lineUsd" | "vat" | "source" | "estimatedRate" | "why" | "supplier" | "status"> & Partial<Pick<CostLine, "shopPrice" | "rate" | "packs" | "vatNote" | "refused" | "bomNote" | "delivery" | "passedOver" | "outlier">>, rates?: { date: string; source: string } | null): string
export const COST_GROUPS: { id: "board" | "fees" | "bought"; name: string }[]
export function passedOverText(l: Partial<Pick<CostLine, "lineUsd" | "vat" | "passedOver">>): string
export function isBoardLine(l: Pick<CostLine, "supplier" | "item">): boolean
export function costGroup(l: Pick<CostLine, "supplier" | "item">): "board" | "fees" | "bought"
export function unpricedName(u: { item: string; mpn?: string; supplier?: string | null; why?: string; gap?: true }): string
export const RESTOCK_WORDS: string
export function restockWords(status: string | null | undefined): string
export function boardLineFor(cost: Pick<Cost, "lines"> | null | undefined, part: { mpn?: string; lcsc?: string | null } | null | undefined): CostLine | null
export function costCell(c: { beforeUsd: number | null; afterUsd: number | null; beforeUnpriced?: string[]; afterUnpriced?: string[] } | undefined): string
export const SUPPORT_UNPRICED: "board support parts"
export const SUPPORT_WHY: { pending: string; unbuilt: string }
export function supportUnpriced(status: "pending" | "unbuilt"): { item: string; mpn: string; why: string }
export function withSupportMarker(c: Pick<Cost, "unpriced" | "support">): Cost["unpriced"]
export function shownCost(contract: { revision?: number; values?: { cost?: Cost } } | null | undefined, guide: { revision: number | null; cost: Cost | null } | null | undefined): Cost | null
