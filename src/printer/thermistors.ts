// A printer thermistor's Marlin sensor type, from the name the contract gives it (cnc.hotend.thermistor, cnc.bed.thermistor).
// lead-6's safety review P3 (4 Dec 2026): the config wrote type 1 (100k EPCOS, beta ~4092) whatever the design named; the
// sample's 100k B3950 is Marlin's type 11, and on type 1 the hotend ran ~10-15 °C hotter than set at 250 °C. A sensor this
// table doesn't know is refused (print-checks.ts), not guessed. Types and their sensors as Marlin 2.1.3's Configuration.h
// lists them (tools/Marlin/Marlin/Configuration.h, "Temperature Sensors"), all for a 4.7 kOhm pull-up, the board's.
export const MARLIN_THERMISTORS: { type: number; test: RegExp; what: string }[] = [
	{ type: 5, test: /104\s*-?\s*GT|104\s*-?\s*NT|semitec/i, what: "100k ATC Semitec 104GT-2 / 104NT-4" },
	{ type: 1, test: /epcos|B57560G104/i, what: "100k EPCOS (B57560G104F)" },
	{ type: 13, test: /(?<![\d.])100\s*k\b.*\b(?:B\s*)?4100\b|hisense/i, what: "100k Hisense, B 4100" },
	{ type: 11, test: /(?<![\d.])100\s*k\b.*\b(?:B\s*)?3950\b|\b(?:B\s*)?3950\b.*(?<![\d.])100\s*k\b/i, what: "100k NTC, B 3950" },
]
export function marlinThermistor(name: string): { type: number; what: string } | null {
	const t = MARLIN_THERMISTORS.find((x) => x.test.test(name))
	return t ? { type: t.type, what: t.what } : null
}
// The heaters' top temperatures the printer accepts (P4): a hotend whose PTFE-free heat break and these thermistors read
// to 300 °C (Marlin's types 5, 11 and 13 tables stop near 300), a bed on 24 V from 40 °C (PLA's 60) to 120 °C (ABS's 110).
export const HOTEND_MAX_C = { min: 150, max: 300 }
export const BED_MAX_C = { min: 40, max: 120 }
