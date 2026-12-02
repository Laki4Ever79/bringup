// How a generator writes a contract's value into generated code (S38): one function per kind of value and output
// language, and nothing else. A name is an identifier or the generator throws; a number is a finite number of its type
// or the generator throws; text that belongs in a comment or a string goes through that language's escaper, which drops
// control characters (new lines among them) and escapes the language's quote and comment terminators. The entry checks
// (spec.ts specErrors, links.ts linksShapeError, contract/checked.ts) refuse such values first; these hold even when a
// value got past them, so a missed check can't put a line of its own into firmware.

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
// Text on one line, without control characters.
export const oneLine = (v: unknown): string => String(v).replace(CONTROL, " ")

const shown = (v: unknown) => {
	const t = typeof v === "string" ? v : (() => { try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } })()
	return JSON.stringify(t.slice(0, 40))
}
const refuse = (what: string, v: unknown, rule: string): never => {
	throw new Error(`firmware not generated: ${what} ${shown(v)} is not ${rule}`)
}

// ---- names and numbers, for every language --------------------------------------------------------------------------

// An identifier (C, C++, Python, DSDL, a YAML key): letters, digits and _, not starting with a digit.
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
export function ident(v: unknown, what: string): string {
	return typeof v === "string" && IDENT.test(v) ? v : refuse(what, v, "an identifier (letters, digits and _)")
}
// A finite number (a JS number, never a numeric string).
export function num(v: unknown, what: string): number {
	return typeof v === "number" && Number.isFinite(v) ? v : refuse(what, v, "a number")
}
// A whole number within the range its target holds: by default what fits a C int32_t or uint32_t (any #define), else
// the caller's own range (a GPIO, a baud rate, an I2C address). Anything else throws (S37 review M1).
export const INT_MIN = -2147483648
export const UINT_MAX = 4294967295
export function int(v: unknown, what: string, min = INT_MIN, max = UINT_MAX): number {
	return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : refuse(what, v, `a whole number from ${min} to ${max}`)
}
// Ranges the generators use.
export const GPIO: [number, number] = [-1, 255]
export const I2C_ADDRESS: [number, number] = [0, 0x7f]
export const REVISION: [number, number] = [0, 2147483647]
// A number with this many decimals, as toFixed writes it.
export const fixed = (v: unknown, digits: number, what: string): string => num(v, what).toFixed(digits)
// Hex digits (a definition hash), cut to n of them.
export function hex(v: unknown, n: number, what: string): string {
	return typeof v === "string" && new RegExp(`^[0-9a-fA-F]{${n},}$`).test(v) ? v.slice(0, n) : refuse(what, v, `${n} or more hex digits`)
}
// One of a fixed set of words.
export function oneOf<T extends string>(v: unknown, words: readonly T[], what: string): T {
	return (words as readonly unknown[]).includes(v) ? (v as T) : refuse(what, v, `one of ${words.join(", ")}`)
}

// ---- C and C++ ------------------------------------------------------------------------------------------------------

// Text inside a // or /* */ comment: one line, no comment start or end, no backslash (a backslash before the line's end
// would continue the comment onto the next line) and no trigraph.
export function cComment(v: unknown): string {
	return oneLine(v).replace(/\\/g, "/").replace(/\*\//g, "* /").replace(/\/\*/g, "/ *").replace(/\?\?/g, "? ?")
}
// The inside of a C string literal (no quotes around it): one line, backslash, quote and trigraph escaped.
export function cStringBody(v: unknown): string {
	return oneLine(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\?\?/g, "?\\?")
}
// A C string literal.
export const cString = (v: unknown): string => `"${cStringBody(v)}"`
// The inside of a printf format string: a C string's inside with % doubled, so the text is printed, never read as a
// conversion.
export const cFormat = (v: unknown): string => cStringBody(v).replace(/%/g, "%%")

// ---- Python ---------------------------------------------------------------------------------------------------------

// Text inside a """ docstring: one line, backslash and quote escaped (no """ can close it).
export function pyDoc(v: unknown): string {
	return oneLine(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}
// A Python string literal.
export const pyString = (v: unknown): string => `"${pyDoc(v)}"`

// ---- YAML, INI-style settings, Markdown -----------------------------------------------------------------------------

// A YAML scalar as a double-quoted string (JSON's escapes are YAML's).
export const yamlString = (v: unknown): string => JSON.stringify(oneLine(v))
// Text after a ; or # comment marker in a line-based settings file: one line.
export const lineComment = (v: unknown): string => oneLine(v)
// A Markdown table cell: one line, its | escaped.
export const mdCell = (v: unknown): string => oneLine(v).replace(/\|/g, "\\|")

// A header of #defines only (pins.h, hw_pins.h, behavior.h, connectivity.h): every line a #define of a number or an
// identifier (a trailing // comment allowed), a // comment, #pragma once or blank, or this throws. Whatever a value
// carried, it can't add a line of its own past this.
const DEFINE_VALUE = String.raw`(?:-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)(?:f|u|UL|L)?|[A-Za-z_][A-Za-z0-9_]*)`
const DEFINES_LINE = new RegExp(String.raw`^(?:|#pragma once|#include <stdint\.h>|//[^\r]*|#define [A-Za-z_][A-Za-z0-9_]* ${DEFINE_VALUE}(?: +//[^\r]*)?)$`)
export function definesOnly(text: string, what: string): string {
	const bad = text.split("\n").find((l) => !DEFINES_LINE.test(l) || CONTROL_IN_LINE.test(l))
	if (bad !== undefined) throw new Error(`firmware not generated: ${what} has a line that isn't a #define of a number or a name: ${shown(bad)}`)
	return text
}
const CONTROL_IN_LINE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/
