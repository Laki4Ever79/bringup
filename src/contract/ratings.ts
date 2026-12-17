// The share of a part's continuous rating a load may draw before it is flagged (estimate: a common derating for a part
// that carries current for hours). One value for every check that rates a part (lead-2, 2 Dec 2026): a heater's switch
// and the bed's plug over it are violations (src/cnc/print-checks.ts); a connector over it is a warning, and over its
// plain rating a violation (src/contract/connector-current.ts, whose currents are already the worst case).
export const RATING_MARGIN = 0.7
