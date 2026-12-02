// The product's names: the one place to change them. Oposum, the paid page Oposum Studio, at oposum.dev and
// studio.oposum.dev (the user, 30 Nov 2026; the product was Bringup until then). Every user-visible mention on the design
// page, in Studio (cloud/: landing, plans, account, welcome, paywalls, the page titles) and in the connector's messages
// comes from PRODUCT and STUDIO, either directly or through brandText, which the hub and Studio apply to the pages and
// page modules they serve. What can't follow from here (the CLI's name, the npm package, the MCP server and tool names,
// environment variables) is listed in docs/rename.md. Plain ES module: the engine, Studio and the page (served at
// /brand/names.js) all import it. The internal design tool keeps its own name, "Bringup Studio" (bringup-studio MCP).
//
// BRINGUP_PRODUCT_NAME / BRINGUP_STUDIO_NAME preview another name without changing anything (the hub and Studio read
// them at start); unset, the names below.
const env = globalThis.process?.env ?? {}
export const DEFAULT_PRODUCT = "Oposum"
// The product's old name: text written with it (saved reports, generated files, words not yet swept) reads in the new.
export const OLD_PRODUCT = "Bringup"
export const PRODUCT = env.BRINGUP_PRODUCT_NAME || DEFAULT_PRODUCT
export const STUDIO = env.BRINGUP_STUDIO_NAME || `${PRODUCT} Studio`
// Where they live: the open engine's site and the hosted Studio (oposumstudio.com only redirects to SITE_STUDIO).
export const SITE = "https://oposum.dev"
export const SITE_STUDIO = "https://studio.oposum.dev"
// The folder a team keeps its part library in, inside its git repo.
export const LIBRARY_DIR = "oposum-library"

// Text in the configured names: the product's words, old or new ("Bringup", "Bringup Studio", "Oposum's"…), become
// PRODUCT and STUDIO. Only the capitalised words: lowercase identifiers (bringup-mcp, `npm run bringup`, BRINGUP_*,
// bringup.* keys, URLs) are names, never swapped as text. A word right after "was called " or "formerly " is the old
// name on purpose ("Oposum was called Bringup until…") and stays.
export function brandText(text, names = { product: PRODUCT, studio: STUDIO }) {
	let s = String(text)
	for (const old of [OLD_PRODUCT, DEFAULT_PRODUCT]) {
		if (old === names.product && `${old} Studio` === names.studio) continue
		const keep = "(?<!\\bwas called |\\bformerly )"
		s = s.replace(new RegExp(`${keep}\\b${old} Studio\\b`, "g"), names.studio).replace(new RegExp(`${keep}\\b${old}\\b(?! Studio)`, "g"), names.product)
	}
	return s
}
