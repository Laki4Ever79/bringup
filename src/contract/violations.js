// Which consistency violations hold a design. A violation blocks unless it is a warning (severity "warn": a team part
// library's off-library part, its supplier rule; contract/library-check.ts), which is reported but never holds the
// design or wakes an agent. Every place that counts or lists "open" violations goes through here: the engine (the
// participant, the report, ripples, the history's trailer, the MCP status) and the page (/contract/violations.js).
// Plain ES module with no dependencies, so the page can import it.

export const isBlocking = (v) => v?.severity !== "warn"
export const openViolations = (vs) => (vs ?? []).filter(isBlocking)
export const blockingCount = (vs) => openViolations(vs).length
export const warningsOf = (vs) => (vs ?? []).filter((v) => !isBlocking(v))
export const warningCount = (vs) => warningsOf(vs).length

// A team part library's findings on the revision an order would come from (contract/library-check.ts, kinds
// "library-*"), read from a run's events: the last consistency check before the last settle (or the last check when
// nothing settled yet), and the run's library.used. blocking: those that hold the order (a ban, a problem in
// banned.jsonl, an off-library part under offLibrary "block"); the rest are warnings. Studio's order gate
// (cloud/order-review.ts) and the design page read it the same way.
export function libraryAtOrder(events) {
	const evs = events ?? []
	const used = evs.find((e) => e?.type === "library.used")?.payload ?? null
	let end = evs.length
	for (let i = evs.length - 1; i >= 0; i--) if (evs[i]?.type === "design.settled") { end = i; break }
	let check = null
	for (let i = end - 1; i >= 0; i--) if (evs[i]?.type === "consistency.checked") { check = evs[i].payload; break }
	const findings = (check?.violations ?? []).filter((v) => typeof v?.kind === "string" && v.kind.startsWith("library-"))
	return { used, revision: check?.revision ?? null, findings, blocking: openViolations(findings) }
}
