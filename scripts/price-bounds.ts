// Rewrites catalog/price-bounds.json from catalog/mechanics.json's listed prices (src/tools/price-bounds.ts). Run after
// any change to a listed price, pack size or per-length rule: test/price-bounds.test.ts fails until it is.
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { BOUNDS_FILE, computeBounds } from "../src/tools/price-bounds.ts"

const root = resolve(import.meta.dirname, "..")
const b = computeBounds(readFileSync(join(root, "catalog/mechanics.json"), "utf8"))
writeFileSync(join(root, BOUNDS_FILE), JSON.stringify(b, null, "\t") + "\n")
console.log(`${BOUNDS_FILE}: ${Object.keys(b.items).length} items from catalog ${b.catalogSha}`)
for (const [item, x] of Object.entries(b.items)) console.log(`  ${item}: $${x.min}–$${x.max} a ${x.per} (${x.from} listing${x.from > 1 ? "s" : ""})`)
