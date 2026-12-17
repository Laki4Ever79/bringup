import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// The name to order a board part by: the design names a part by its family, as its datasheet and the MCU profile do
// ("ESP32-C3-MINI-1"); a shop sells one variant of it ("ESP32-C3-MINI-1-N4", the 4 MB flash one). Order-facing outputs
// (the cost line, JLC's bom.csv, parts.md) show the model the catalog records for it (catalog/parts.json lcscModel);
// the design's MPN stays the part's identity everywhere else (lead-6's G3 audit,
// lead-2 7 Dec 2026: "the family name stays the identity, the orderable name appears on order-facing outputs").

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
// The orderable model a catalog part records for its LCSC number (catalog/parts.json lcscModel; lead-2, 10 Dec 2026: an
// explicit, reviewed fact, not a prefix guess): LCSC number → the family MPN it belongs to and the model to order.
export type Orderables = Record<string, { mpn: string; model: string }>
let recorded: Orderables | null = null
function orderables(): Orderables {
	if (!recorded) {
		try {
			const parts = JSON.parse(readFileSync(join(ROOT, "catalog", "parts.json"), "utf8")) as { mpn?: string; lcsc?: string; lcscModel?: string }[]
			recorded = Object.fromEntries(parts.flatMap((p) => (p.lcsc && p.mpn && p.lcscModel ? [[p.lcsc, { mpn: p.mpn, model: p.lcscModel }]] : [])))
		} catch {
			recorded = {}
		}
	}
	return recorded
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "")

// The name to order a board part by: the catalog's recorded model when the part is that entry (its MPN at its LCSC
// number); else the design's MPN unchanged. The price check compares LCSC's model with this same name
// (board-cost.ts, lcsc-model.ts), so the order outputs and the price can't disagree.
export function orderName(mpn: string, lcsc: string | null | undefined, table: Orderables = orderables()): string {
	const r = lcsc ? table[lcsc] : undefined
	return r && mpn && norm(r.mpn) === norm(mpn) ? r.model : mpn
}
