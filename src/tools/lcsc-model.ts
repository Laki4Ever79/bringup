// Is LCSC's listing the part we mean? (lead-2, 10 Dec 2026: C5249699 was on record as the 0997020.WXN fuse, and its
// LCSC page names model 3568, the fuse's holder: priced by its number alone, the line would have bought another part.)
// The model or MPN on LCSC's page must match ours: the same name (letters and digits, either one a prefix of the other:
// "SS56" and LCSC's "SS56(SMB)", "ESP32-C3-MINI-1" and "ESP32-C3-MINI-1-N4"), or, for a passive named by its value
// ("4.7uF", "47k", "0.15"), the maker's value code in the model ("CL10A475…" 4.7 µF, "0402WGF4702…" 47 kΩ,
// "1206W4F150L…" 0.150 Ω, "EEEFK1V101P" 100 µF, "MDA7030-150M" 15 µH).

const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "")

// A passive's value as our files write it: a number, an SI prefix, an optional unit (F, H, Ω, R, ohm). Returns the value in
// its base unit and the unit, or null for anything else (an MPN).
const PREFIX: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, μ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, "": 1 }
export function passiveValue(ours: string): { value: number; unit: "F" | "H" | "Ω" } | null {
	const m = /^\s*(\d+(?:\.\d+)?)\s*([pnuµμmkKM]?)\s*(F|H|Ω|R|ohms?)?\s*$/.exec(ours)
	if (!m) return null
	const unit = m[3] === "F" ? "F" : m[3] === "H" ? "H" : "Ω"
	// A bare "m" is milli for ohms only; "M" mega. A capacitor or inductor is always written with its unit here.
	return { value: Number(m[1]) * PREFIX[m[2]], unit }
}

// Significant digits and a power of ten: 4.7e-6 F in pF (4 700 000) → ("47", 5) with two digits, ("470", 4) with three.
function sig(v: number, digits: number): { mant: string; exp: number } | null {
	if (!(v > 0)) return null
	const e = Math.floor(Math.log10(v)) - (digits - 1)
	const mant = Math.round(v / 10 ** e)
	if (mant >= 10 ** digits) return { mant: String(mant / 10), exp: e + 1 }
	return { mant: String(mant), exp: e }
}

// The value codes makers print in a model: EIA's two digits and a multiplier (in pF for capacitors, µH for inductors, Ω for
// resistors, and µF for electrolytics: Panasonic's "101" is 100 µF), three digits and a multiplier for 1 % resistors, a
// letter multiplier below one (UNI-ROYAL: J ×0.1, K ×0.01, L ×0.001), and R as the decimal point ("R010", "0R15", "4R7").
export function valueCodes(v: number, unit: "F" | "H" | "Ω"): string[] {
	const bases = unit === "F" ? [v * 1e12, v * 1e6] : unit === "H" ? [v * 1e6] : [v]
	const out = new Set<string>()
	for (const b of bases) {
		for (const digits of [2, 3]) {
			const s = sig(b, digits)
			if (!s) continue
			if (s.exp >= 0 && s.exp <= 9) out.add(`${s.mant}${s.exp}`)
			else if (s.exp < 0 && s.exp >= -3) out.add(`${s.mant}${"JKL"[-s.exp - 1]}`)
		}
	}
	if (unit === "Ω" && v < 10) {
		const [i, f = ""] = String(Number(v.toPrecision(3))).split(".")
		out.add(`${i === "0" ? "" : i}R${f}`)
		out.add(`${i}R${f}`)
		out.add(`R${f.padEnd(3, "0")}`)
	}
	return [...out].filter((c) => c.length >= 3)
}

// The suffixes a name may carry for its package or packaging, not its variant: anything in parentheses ("SS56(SMB)",
// "B2B-XH-A(LF)(SN)"), or a reel or tape code.
const PACKAGING = /^(?:\([^()]*\))+$|^[-/ ]?(?:TR|T&R|T|R7|R13|REEL|CT)$/i
function packagingOnly(short: string, long: string): boolean {
	const s = short.trim().toUpperCase()
	const l = long.trim().toUpperCase()
	return s.length >= 3 && l.length > s.length && l.startsWith(s) && PACKAGING.test(l.slice(s.length).trim())
}

// Whether LCSC's model names our part. No model on the listing: nothing to compare, so it passes (the dated listing
// recorded the model from 4 Dec on; older entries may lack it).
export function modelMatches(ours: string, model: string | undefined | null): boolean {
	if (!model) return true
	const a = alnum(ours)
	const b = alnum(model)
	if (a.length >= 3 && a === b) return true
	// One name longer than the other by a package or packaging suffix only (lead-2, 10 Dec 2026): never a variant.
	// "ESP32-C3-MINI-1-N4" is not "-N4X" (NRND against recommended, BRI-178), "-N4" not "-H4", "AHT20" not "AHT20-F".
	if (packagingOnly(ours, model) || packagingOnly(model, ours)) return true
	// A maker's name before the model ("Keystone 3568"): one word of ours is LCSC's model, exactly.
	if (b.length >= 3 && ours.split(/\s+/).slice(1).some((w) => alnum(w) === b)) return true
	const p = passiveValue(ours)
	if (p) return valueCodes(p.value, p.unit).some((c) => b.includes(c))
	return false
}

// The reason a held line gives.
export const modelMismatchWhy = (lcsc: string, model: string, ours: string) => `LCSC's page for ${lcsc} names model ${model}, not ${ours}: held until the part and its LCSC number agree`
