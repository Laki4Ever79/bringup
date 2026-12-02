// Text from Studio (or from a file Studio's answers were saved in) as it may reach this terminal or studio.json: only
// printable characters. A hostile or broken Studio's escape sequences could otherwise set the window title, erase lines
// and print lines that read like bringup's own (audit S36a).
//
// Public, in the engine: never imports src/dashboard or cloud/.

// Not printable: controls (C0, DEL, C1, ESC among them), format characters (the bidirectional overrides, zero-width
// marks), line and paragraph separators, surrogates, private-use and unassigned code points. Letters of every script stay.
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/gu

// One line: every character that isn't printable is dropped (an escape sequence's ESC goes, its plain remainder stays
// as harmless text), then cut to max characters (code points) with "…". null when v isn't a string at all.
export function printable(v: unknown, max: number): string | null {
	if (typeof v !== "string") return null
	const clean = [...v.replace(NOT_PRINTABLE, "")]
	return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1)).join("")}…` : clean.join("")
}

// Several lines (a message bringup prints): every line as printable() leaves it, the line breaks and tabs kept; the
// whole cut to max characters.
export function printableLines(v: unknown, max = 20_000): string {
	const s = typeof v === "string" ? v : String(v ?? "")
	const clean = s.split(/\r?\n/).map((l) => l.split("\t").map((p) => p.replace(NOT_PRINTABLE, "")).join("\t")).join("\n")
	const c = [...clean]
	return c.length > max ? `${c.slice(0, Math.max(0, max - 1)).join("")}…` : clean
}
