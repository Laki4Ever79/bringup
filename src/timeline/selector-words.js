// A tscircuit port selector in words, for text a person reads (lead-5's order walk, 10 Dec 2026: the checklist said
// "WARNING: .U6 > .VDDIO to .C9 > .pin1: …"): ".U6 > .VDDIO" is "U6 pin VDDIO", ".C9 > .pin1" is "C9 pin 1" and
// "net.GND" is "GND". Text only: the selectors the board code matches on are left as they are. Text with no selector,
// or already in words, comes back unchanged.
export function selectorWords(text) {
	return String(text)
		.replace(/(^|[^\w.])\.([A-Za-z_][\w-]*)\s*>\s*\.pin(\d+)\b/g, "$1$2 pin $3")
		.replace(/(^|[^\w.])\.([A-Za-z_][\w-]*)\s*>\s*\.([A-Za-z0-9_+-]+)/g, "$1$2 pin $3")
		.replace(/\bnet\.([A-Za-z0-9_+-]+)/g, "$1")
}

// Whether text still holds a selector (a check for the texts a person reads).
export const hasSelector = (text) => /(^|[^\w.])\.[A-Za-z_][\w-]*\s*>\s*\./.test(String(text))

// The repo's catalog files in words, for text a buyer reads (rover-1 walk, 10 Dec 2026: step 4 said "no shop link in
// catalog/mechanics.json"): a check's or a parts list's reason may name the file it read, which means nothing to someone
// ordering parts. "no shop link in catalog/mechanics.json" is "no shop in the catalog", "in catalog/parts.json" is "in
// the catalog" and any other catalog/….json is "the catalog". Text with no catalog path comes back unchanged.
export function catalogWords(text) {
	return String(text)
		.replace(/no shop link in catalog\/[\w./-]+\.json/g, "no shop in the catalog")
		.replace(/\b(in|from|to) catalog\/[\w./-]+\.json\b/g, "$1 the catalog")
		.replace(/\(catalog\/[\w./-]+\.json\)/g, "(the catalog)")
		.replace(/\bcatalog\/[\w./-]+\.json\b/g, "the catalog")
		// A catalog folder ("catalog/learned/"), and a list the paths became ("the catalog, the catalog or the catalog").
		.replace(/\bcatalog\/[\w.-]+\/(?=[\s,;:.)]|$)/g, "the catalog")
		.replace(/\bthe catalog(?:(?:, | or | and )the catalog)+/g, "the catalog")
}

// Whether text still names a catalog file (a check for the texts a buyer reads).
export const hasCatalogPath = (text) => /\bcatalog\/[\w./-]+\.json\b/.test(String(text))

// Both, for any text a person reads: selectors and catalog paths in words.
export const shownWords = (text) => catalogWords(selectorWords(text))
