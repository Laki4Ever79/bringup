import type { AgentRole, ContractSnapshot, FieldName } from "./types.ts"

// The brief's must-haves that a part has to carry, read by code: a design that leaves one out is a violation no
// reviewer can pass, whichever model wrote it. The mock logger had no button although the brief's "Must have" asks
// for "One button, reachable through the case" (briefs/logger.md since 9 Nov), and the scripted reviewer passed it
// (gallery logger rebuild, 1 Dec 2026). Only the "## Must have" section counts ("Nice to have" and "Out of scope" don't),
// and only things a part on the board is: a bullet worded otherwise is simply not checked.
export interface MustHave {
	// What the brief asks for, in the words the message uses.
	what: string
	// The bullet it came from (markdown removed).
	line: string
	// A part whose role is one of these meets it.
	roles: RegExp
}

const RULES: { what: string; asks: RegExp; unless?: RegExp; roles: RegExp }[] = [
	// An emergency stop is a button too, but its own part (role estop); "one button" on a CNC is not asked for.
	{ what: "an emergency stop", asks: /\b(emergency[- ]stop|e-?stop)\b/i, roles: /^(estop|e-?stop|emergency)/i },
	{ what: "a button", asks: /\b(one|a|single|two|three|\d+)\s+(push[- ]?)?buttons?\b/i, unless: /\b(emergency|e-?stop)\b/i, roles: /\bbutton\b/i },
	{ what: "a display", asks: /\b(display|screen|oled|lcd|e-?paper|e-?ink)\b/i, roles: /display|oled|lcd|e-?paper|e-?ink/i },
	{ what: "a status LED", asks: /\b(status\s+)?LEDs?\b/, roles: /^(status[- ]?)?led$/i },
	// Not a USB-C hub elsewhere in the robot that this board is cabled to (the Raspberry Pi carrier's brief).
	{ what: "a USB-C port", asks: /\bUSB-?C\b/i, unless: /\bhub\b/i, roles: /usb-?c/i },
	{ what: "a temperature and humidity sensor", asks: /\b(temperature|humidity)\b.*\b(sens\w*|readings?|logs?|records?|measures?)\b|\b(sens\w*|carries|measures?)\b.*\b(temperature|humidity)\b/i, roles: /sensor/i },
]

// The bullets of the brief's "## Must have" section, with markdown emphasis removed.
export function mustHaveLines(brief: string): string[] {
	const out: string[] = []
	let inside = false
	let cur: string | null = null
	for (const raw of brief.split("\n")) {
		if (/^#{1,6}\s/.test(raw)) {
			if (cur) out.push(cur)
			cur = null
			inside = /^#{1,6}\s*must[- ]?haves?\b/i.test(raw)
			continue
		}
		if (!inside) continue
		const bullet = /^\s*[-*]\s+(.*)$/.exec(raw)
		if (bullet) {
			if (cur) out.push(cur)
			cur = bullet[1]
		} else if (cur !== null && raw.trim()) cur += ` ${raw.trim()}`
	}
	if (cur) out.push(cur)
	return out.map((l) => l.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim())
}

export function mustHavesFromBrief(brief: string): MustHave[] {
	const out: MustHave[] = []
	for (const line of mustHaveLines(brief))
		for (const r of RULES) if (r.asks.test(line) && !r.unless?.test(line) && !out.some((m) => m.what === r.what)) out.push({ what: r.what, line, roles: r.roles })
	return out
}

export interface MustHaveViolation {
	kind: "brief-must-have"
	message: string
	fields: FieldName[]
	affects: AgentRole[]
}

// Each must-have with no part meeting it. A design that is a robot's or a machine's main board is checked the same way:
// its brief's must-haves are its own.
export function mustHaveChecks(c: ContractSnapshot, brief: string): MustHaveViolation[] {
	if (!brief.trim()) return []
	const parts = c.values.parts ?? []
	if (!parts.length) return []
	return mustHavesFromBrief(brief)
		.filter((m) => !parts.some((p) => m.roles.test(String(p.role ?? ""))))
		.map((m) => ({
			kind: "brief-must-have" as const,
			message: `the brief's must-have "${m.line.length > 140 ? `${m.line.slice(0, 137)}…` : m.line}" asks for ${m.what}, and no part in the design is one: add it (parts, and its pins or connector), or the design doesn't meet the brief`,
			fields: ["parts", "requirements"] as FieldName[],
			affects: ["architect"] as AgentRole[],
		}))
}
