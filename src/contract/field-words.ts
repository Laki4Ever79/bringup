// A catalog field's name in words, for text a person reads (lead-2, 10 Dec 2026, after the printer walk: "(pitchMm)" ×3
// reached the page). The names the catalog's unverified/unsourced maps and the connector ratings use have their own
// words; any other camelCase name is split into words with its unit suffix in brackets ("stallTorqueKgCm" → "stall
// torque (kg·cm)"), so a field name never reaches a warning as an identifier.
const FIELD_WORDS: Record<string, string> = {
	amps: "current",
	bodyMm: "body size",
	heightMm: "height",
	lengthMm: "length",
	massG: "mass",
	maxV: "maximum voltage",
	minV: "minimum voltage",
	pitchMm: "thread pitch",
	polarity: "polarity",
	pulseUs: "pulse width",
	rangeDeg: "travel range",
	secPer60: "speed (seconds per 60°)",
	spline: "spline",
	stallA: "stall current",
	stallNm: "stall torque",
	threadMm: "thread size",
	watts: "power",
	ratedA: "current rating",
	ratedAPerContact: "current rating per contact",
	pins: "pinout",
	acrossFlatsMm: "width across flats",
}
const UNITS: [RegExp, string][] = [[/Mm$/, "mm"], [/KgCm$/, "kg·cm"], [/Nm$/, "N·m"], [/Deg$/, "°"], [/Us$/, "µs"], [/Ma$/, "mA"], [/V$/, "V"], [/A$/, "A"], [/G$/, "g"]]

export function fieldWords(name: string): string {
	// An own key only: "constructor" or "toString" must never print an inherited function (lead-6's N1).
	if (Object.hasOwn(FIELD_WORDS, name)) return FIELD_WORDS[name]
	if (!/[a-z][A-Z]/.test(name)) return name
	const unit = UNITS.find(([re]) => re.test(name))
	const stem = unit ? name.replace(unit[0], "") : name
	const words = stem.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
	return unit && words ? `${words} (${unit[1]})` : words || name
}
