// A build failure in one line, for the report's "Held by", the reviewer's artifact lines and the progress chips. A
// message whose first line is only a header ("tscircuit build failed (exit 1):") carries its reason on the next line:
// cutting at the first newline left "board build failed: tscircuit build failed (exit 1):" with nothing after the colon
// (cad's no-Freerouting rover mock, 9 Dec 2026). Such a header is joined with the first real line after it (never the
// pointer to the full log).
// Where a message's plain words end and its technical part starts (the page folds it under "details").
export const DETAILS = "Details: "

// The heater stack's nets by what they carry (cnc/printer nets): BED_N/BED_P the heated bed, VHEAT_SW the heater switch,
// VMOT the motor supply, VIN_RAW the power input.
const NET_WORDS = [[/^BED_/, "heated bed"], [/^HOTEND/, "hotend heater"], [/^VHEAT/, "heater switch"], [/^VMOT/, "motor supply"], [/^VIN/, "power input"]]
const andList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`)

// A build failure for the person (lead-2, 10 Dec 2026): what didn't build in plain words, then the agents' line under
// "Details: ". A larger board is named only when the failure itself names one ("next size").
export function plainFailure(message) {
	const line = failureLine(message)
	const m = /^Freerouting's layout of the heater stack \(([^)]*)\) (?:didn't build|could not route at ([\d.]+×[\d.]+) mm)/.exec(line)
	if (!m) return line
	const what = andList([...new Set(m[1].split(/,\s*/).map((n) => NET_WORDS.find(([re]) => re.test(n))?.[1] ?? n))])
	const next = /next size (\d+(?:\.\d+)?×\d+(?:\.\d+)?) mm/.exec(line)
	return `The board's high-current wiring (${what}) couldn't be routed on this board${m[2] ? ` at ${m[2]} mm` : ""}.${next ? ` The router names a larger size that may fit it: ${next[1]} mm.` : ""} ${DETAILS}${line}`
}

export function failureLine(message) {
	const lines = String(message ?? "").split("\n").map((l) => l.trim())
	const head = lines[0] ?? ""
	if (!head.endsWith(":")) return head
	const reason = lines.slice(1).find((l) => l && !/^full log:/i.test(l))
	return reason ? `${head} ${reason}` : head.slice(0, -1)
}
