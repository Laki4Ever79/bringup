// The names a system spec and a board's links may carry (S37). They reach generated firmware as code (a message is a C
// struct, a field its member and a CBOR key, a link id part of every macro), so each kind of name has one rule here, and
// the spec check (src/system/spec.ts specErrors), the board contract's link check (links.ts linksShapeError) and the
// Studio listener all use it. The generators refuse anything else again on their own (src/codegen/emit.ts).

// A C identifier of at most 32 characters: message and field names, a CAN bus's name.
export const C_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
// A link id: upper-case letters and digits, e.g. L1 (signals and macros are named after it).
export const LINK_ID = /^[A-Z][A-Z0-9]{0,15}$/
// A board's name in a system: letters, digits, - and _ (the Studio listener's rule, now everyone's).
export const BOARD_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
// A part's reference designator on a board, e.g. U1, J3, JESTOP, SW_X: parts[].ref, pins[].partRef, connectors[].ref
// and a link's connector. Taken from what the designs really use (S39): every ref in 1,435 recorded contracts and the
// test fixtures matches it (the longest are 6 characters).
export const PART_REF = /^[A-Z][A-Z0-9_]{0,15}$/
// A part's pin name (pins[].partPin, parts[].pins[]): it is written inside tscircuit's port selectors (.U1 > .GPIO8), so
// it holds no space, > or , that would make a selector of its own (RR-M2). Taken from what the designs use: of 105,400
// pin names in the catalog, 1,435 recorded contracts and the fixtures, the only ones beyond letters, digits, _ + and -
// are the nRF52840's P0.00..P1.15 and a connector's N/C.
export const PIN_NAME = /^[A-Za-z0-9_+.\/-]{1,32}$/
// The short name-like fields generators write into files (S41: a part number or rail name with a line break left a SPICE
// comment and became deck lines). Taken from what the designs use: 1,174 recorded and example contracts and the catalog.
// A rail's name, also a net name on the board and in the SPICE deck: 3V3, VBAT, 5V, VM, 12V_MOTOR.
export const RAIL_NAME = /^[A-Za-z0-9_+.-]{1,32}$/
// A part pin's net (parts[].nets values) and a test point: a rail name, GND, or a named net (@SPINDLE_GATE).
export const NET_NAME = /^@?[A-Za-z0-9_+.-]{1,32}$/
// A footprint name: tssop28_w6.4mm_p0.65mm, pinrow2_p5_id1.3_od2.6 (the catalog's longest is 66), and an adopted KiCad
// project's library-qualified names (Package_SO:SOIC-8_3.9x4.9mm_P1.27mm, a user library's own); "" before one is chosen.
// One printable line with no space, quote, backquote or backslash (generators also escape it: circuit.ts jsxAttr).
export const FOOTPRINT_NAME = /^[^\s"'`\\\u0000-\u001f\u007f-\u009f\u2028\u2029]{0,160}$/u
// An LCSC part number: C2838502 ("" from a real-model run that had none).
export const LCSC_NUMBER = /^[A-Za-z0-9]{0,16}$/
// Free-er text that still lands in generated files (a part number, a part's value): printable, one line, at most 160
// characters. The catalog's part numbers carry spaces, ( ) , - and . (POLOLU-2843 …); an adopted board's part number is
// its KiCad value, or its footprint's library name when it has none.
export const ONE_LINE_TEXT = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]{1,160}$/u
// A connector's kind: usb-c, header, button, and what real-model runs name (battery).
export const CONNECTOR_KIND = /^[a-z0-9][a-z0-9-]{0,31}$/

// A message's definition hash (spec.ts messageHashOf: sha256, hex).
export const MESSAGE_HASH = /^[0-9a-f]{8,64}$/

export const FIELD_TYPES = ["u8", "u16", "i16", "u32", "f32"] as const
export const EDGES = ["left", "right", "top", "bottom"] as const

export const isName = (re: RegExp, v: unknown): v is string => typeof v === "string" && re.test(v)
// A short, printable form of a value for an error message: never the raw text with its new lines and quotes.
export const shown = (v: unknown): string => {
	const t = typeof v === "string" ? v : (() => { try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } })()
	const s = JSON.stringify(t.slice(0, 40))
	return t.length > 40 ? `${s}…` : s
}
