import { BUILDS } from "../contract/builds.js"
import { openViolations } from "../contract/violations.js"
import { problemWords } from "./problems.js"
// Lane state for the dashboard: one row per participant, updated from trace events.
// Plain ES module whose one dependency is the builders' table (../contract/builds.js): the page imports it from
// /lanes.js and the tests import it in Node.

export const LANES = [
	{ key: "architect", label: "Architect" },
	{ key: "parts", label: "Part selector" },
	{ key: "ml", label: "ML engineer" },
	{ key: "test", label: "Test engineer" },
	{ key: "enclosure", label: "Case designer" },
	{ key: "mechanics", label: "Mechanics engineer" },
	{ key: "connectivity", label: "Connectivity" },
	{ key: "firmware", label: "Firmware reviewer" },
	{ key: "reviewer", label: "Brief reviewer" },
	{ key: "build:board", label: "Board" },
	{ key: "build:enclosure", label: "Enclosure" },
	{ key: "build:chassis", label: "Chassis" },
	{ key: "build:firmware", label: "Firmware build" },
	{ key: "build:drive", label: "Simulated drive" },
	{ key: "build:arm", label: "Printed arm" },
	{ key: "build:armsim", label: "Simulated pick-and-place" },
	{ key: "build:cncsim", label: "Simulated machine" },
	{ key: "build:machinefw", label: "Machine firmware" },
	{ key: "build:testkit", label: "Test kit" },
	{ key: "grounding", label: "Grounding check" },
	{ key: "consistency", label: "Consistency" },
]

const HISTORY = 40
// The agents' lanes (the rest are builds and checks): the roles that write contract fields (contract.changed's `by`).
const AGENT_LANES = new Set(["architect", "parts", "ml", "test", "enclosure", "mechanics", "connectivity", "firmware", "reviewer"])

// A robot's tiles (docs/mechanics.md), shown once the design has a mechanics field; the case's tiles, hidden while the
// design has no case of ours (the enclosure build said "not needed").
const ROBOT_LANES = new Set(["mechanics", "build:chassis", "build:drive"])
// A robot arm's tiles: its mechanics engineer (who owns the arm field) and its printed parts.
const ARM_LANES = new Set(["build:arm", "build:armsim"])
// A CNC's simulated machine (grblHAL in Renode), once the design has a cnc field.
const CNC_LANES = new Set(["build:cncsim", "build:machinefw"])
const isCnc = (events) => events.some((e) => e.type === "contract.changed" && e.payload?.field === "cnc")
const isArm = (events) => events.some((e) => e.type === "contract.changed" && e.payload?.field === "arm")
const CASE_LANES = new Set(["enclosure", "build:enclosure"])
const isRobot = (events) => events.some((e) => e.type === "contract.changed" && e.payload?.field === "mechanics")
// The newest enclosure build said "not needed" (a bare board, or the engineer's own housing).
const caseSkipped = (events) => Boolean(events.findLast((e) => e.type === "artifact.ready" && e.payload?.kind === "enclosure")?.payload?.skipped)
const armBuilt = (events) => events.some((e) => e.type === "artifact.ready" && e.payload?.kind === "arm" && !e.payload.skipped)
const chassisBuilt = (events) => events.some((e) => e.type === "artifact.ready" && e.payload?.kind === "chassis" && !e.payload.skipped)

// The lane keys this design has a tile for, from the trace so far.
export function shownLanes(events) {
	const robot = isRobot(events), arm = isArm(events), cnc = isCnc(events), noCase = caseSkipped(events)
	return LANES.map((l) => l.key).filter((k) => (CNC_LANES.has(k) ? cnc : ARM_LANES.has(k) ? arm : k === "mechanics" ? robot || arm || cnc : ROBOT_LANES.has(k) ? robot : CASE_LANES.has(k) ? !((robot || arm) && noCase) : true))
}

// What "consistent" means for this design, in words: the board and firmware always, the case unless it has none,
// a robot's chassis or an arm's printed parts once it has them.
export function agreeLine(events) {
	const parts = ["board", ...(caseSkipped(events) ? [] : ["case"]), ...(chassisBuilt(events) ? ["chassis"] : []), ...(armBuilt(events) ? ["printed arm"] : []), "firmware"]
	return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)} agree`
}

// What each build waits for and wakes on: the builders' own table (src/contract/builds.js), not a copy.
export { BUILDS }

// A waiting build's tile text on one line (20 characters, the tile's width): the fields it waits for as far as they fit,
// then how many more ("needs parts, pins +1"); the history popover lists them all.
export function needsText(missing) {
	const all = `needs ${missing.join(", ")}`
	if (all.length <= 20) return all
	for (let n = missing.length - 1; n >= 1; n--) {
		const t = `needs ${missing.slice(0, n).join(", ")} +${missing.length - n}`
		if (t.length <= 20) return t
	}
	return `needs ${missing.length} fields`
}

// agent.activity phase → lane status
// The statuses an agent's loop lights a lane with (PHASE_STATUS), which a settled design turns off.
const AGENT_LIVE = new Set(["thinking", "tool", "held"])
const PHASE_STATUS = { turn: "thinking", thinking: "thinking", tool: "tool", "tool-result": "thinking", held: "held", released: "tool", answer: "idle" }

export function createLanes() {
	// versions: field → latest version (for builders' required fields); agents: agentId → role (for agent.halted);
	// pending: build kind → newest revision it was asked to build
	const lanes = { versions: {}, agents: {}, pending: {} }
	// boot: the firmware build lane's latest QEMU boot (firmware.booted), else null
	for (const l of LANES) lanes[l.key] = { status: "idle", text: "", lastResult: "", at: null, history: [], boot: null }
	return lanes
}

// Updates that count as an outcome for the card's "last result" line.
const RESULT = new Set(["done", "failed"])

// `detail`: the longer story behind a short tile text (the tile's history popover shows it).
function set(lanes, key, status, text, at, result = RESULT.has(status), detail) {
	const lane = lanes[key]
	if (!lane) return []
	lane.status = status
	lane.text = text
	if (result) lane.lastResult = text
	lane.at = at
	lane.history.push(detail ? { status, text, at, detail } : { status, text, at })
	if (lane.history.length > HISTORY) lane.history.splice(0, lane.history.length - HISTORY)
	return [key]
}

const firstLine = (s) => String(s ?? "").split("\n")[0]
// The first open violation's own message, in full (the tile wraps it), and how many more there are.
// No message (a reader's copy: cloud/reader.ts): the kind in plain words, never its slug.
const violationText = (v) => `${String(v[0].message ?? problemWords(v[0].kind))}${v.length > 1 ? ` (and ${v.length - 1} more)` : ""}`
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

// Applies one trace line to the lanes. Returns the keys of the lanes it changed, so the page redraws only those.
export function applyLaneEvent(lanes, e) {
	const p = e.payload ?? {}
	switch (e.type) {
		case "agent.activity": {
			lanes.agents[p.agentId] = p.role
			const result = p.phase === "tool-result" || p.phase === "answer"
			// A loop still winding down after design.settled (its process is exiting) doesn't make the agent busy again.
			if (lanes.ended) return result ? set(lanes, p.role, "idle", p.text, p.at ?? e.at, true) : []
			return set(lanes, p.role, PHASE_STATUS[p.phase] ?? "idle", p.text, p.at ?? e.at, result)
		}
		case "contract.changed": {
			lanes.versions[p.field] = p.version
			const changed = []
			for (const [kind, b] of Object.entries(BUILDS)) {
				if (!lanes[`build:${kind}`]) continue
				// An optional build (the test kit, a robot's chassis and drive) waits quietly until its field exists, as the builder does.
				if (b.optional && !lanes.versions[b.optional]) continue
				if (!b.inputs.includes(p.field)) {
					// Not its input: a finished build is still the current one (the design moved on without it).
					const lane = lanes[`build:${kind}`]
					if (lane.status === "done" && lane.builtRev !== undefined && p.revision > lane.builtRev && /^rev \d+ built$/.test(lane.text)) { lane.text = `rev ${lane.builtRev} · current`; changed.push(`build:${kind}`) }
					continue
				}
				const missing = b.requires.filter((f) => !lanes.versions[f])
				if (missing.length === 0) {
					lanes.pending[kind] = p.revision
					changed.push(...set(lanes, `build:${kind}`, "building", `building rev ${p.revision}…`, e.at))
				}
				else changed.push(...set(lanes, `build:${kind}`, "idle", needsText(missing), e.at, false, `waiting for ${missing.join(", ")}`))
			}
			if (p.field === "parts" || p.field === "pins") changed.push(...set(lanes, "grounding", "checking", `checking rev ${p.revision}…`, e.at))
			// A stream without the agents' activity (a reader's, the free view's: studio-plan.js PAID_EVENTS) still shows
			// that the field's writer answered, so its chapter isn't left waiting. With the activity, its own lines stand.
			const writer = typeof p.by === "string" ? p.by : ""
			if (AGENT_LANES.has(writer) && !Object.values(lanes.agents).includes(writer)) changed.push(...set(lanes, writer, "idle", `wrote rev ${p.revision}`, e.at, true))
			return changed
		}
		case "artifact.ready": {
			if (!lanes[`build:${p.kind}`]) return []
			// The Rebuilder queues one rebuild for the newest revision; an older build finishing isn't the end.
			const next = lanes.pending[p.kind]
			if (next !== undefined && next > p.revision) return set(lanes, `build:${p.kind}`, "building", `building rev ${next}…`, e.at, false, `rev ${p.revision} built`)
			// The board's DRC rides on its tile (what 04 used to show): clean = no errors; warnings go in the history.
			const drc = p.kind === "board" ? p.drc : null
			lanes[`build:${p.kind}`].builtRev = p.revision
			// A design with no such artifact (no case of ours): nothing was built, and the tile says why.
			if (p.skipped) return set(lanes, `build:${p.kind}`, "done", "not needed", e.at, true, p.skipped)
			// The simulated drive: how it went, not only that it ran.
			if (p.drive) {
				const d = p.drive
				const text = d.result === "pass" ? `rev ${p.revision} · drive passed` : d.result === "fail" ? `rev ${p.revision} · failed${d.failed ? `: ${d.failed}` : ""}` : `rev ${p.revision} · not run`
				return set(lanes, "build:drive", d.result === "fail" ? "failed" : "done", text, e.at, true)
			}
			// The simulated pick-and-place: how many cubes landed, not only that it ran.
			if (p.armsim) return set(lanes, "build:armsim", p.armsim.result === "fail" ? "failed" : "done", armSimText(p.revision, p.armsim), e.at, true, p.armsim.reason)
			const text = !drc ? `rev ${p.revision} built` : drc.errors ? `DRC: ${plural(drc.errors, "error")}` : `rev ${p.revision} · DRC clean`
			const detail = drc ? `rev ${p.revision}: ${plural(drc.errors, "error")}, ${plural(drc.warnings ?? 0, "warning")}, ${drc.unconnected ?? 0} unconnected (${drc.rules ?? "default"} rules)` : undefined
			return set(lanes, `build:${p.kind}`, "done", text, e.at, true, detail)
		}
		case "artifact.failed":
			if (!lanes[`build:${p.kind}`]) return []
			return set(lanes, `build:${p.kind}`, "failed", `rev ${p.revision} failed`, e.at, true, firstLine(p.error))
		case "firmware.booted": {
			// The QEMU boot goes on the build tile's line (what 04 used to show); the build's status stays as it is.
			const lane = lanes["build:firmware"]
			const lines = String(p.serialTail ?? "").split("\n").map((l) => l.trim()).filter(Boolean)
			lane.boot = { ok: p.booted === true, revision: p.revision, bootRevision: p.bootRevision ?? null, lastLine: lines.at(-1) ?? "", tail: p.serialTail ?? "" }
			lane.text = `rev ${p.revision} · QEMU ${lane.boot.ok ? "✓" : "✗"}`
			lane.history.push({ status: lane.status, text: lane.boot.ok ? `boots in QEMU, prints rev ${lane.boot.bootRevision}` : `did not boot (rev ${p.revision}): ${lane.boot.lastLine}`, at: e.at })
			if (lane.history.length > HISTORY) lane.history.splice(0, lane.history.length - HISTORY)
			return ["build:firmware"]
		}
		case "grounding.checked": {
			const n = (p.findings ?? []).length
			return set(lanes, "grounding", n ? "failed" : "done", n ? `rev ${p.revision}: ${n} ungrounded` : `rev ${p.revision}: all grounded`, e.at)
		}
		case "consistency.checked": {
			// Open violations only: a team library's warnings don't fail the lane (contract/violations.js).
			const v = openViolations(p.violations)
			const status = v.length ? "failed" : "done"
			if (lanes.consistency) lanes.consistency.violations = v
			return set(lanes, "consistency", status, v.length ? `rev ${p.revision}: ${violationText(v)}` : `rev ${p.revision}: consistent`, e.at, RESULT.has(status), v.length ? [...new Set(v.map((x) => x.kind))].join(", ") : undefined)
		}
		case "design.ready":
			// The engine's design review (the reviewer checks the design against the brief), not the team's review before
			// ordering (cloud/order-review.ts): named apart so the two can't be read as one.
			return set(lanes, "consistency", "held", "in design review", e.at, false, `rev ${p.revision} ready: waiting for the design review against the brief`)
		case "review.completed":
			return set(lanes, "reviewer", p.verdict === "pass" ? "done" : "failed", `${p.verdict} · ${plural((p.findings ?? []).length, "finding")}`, e.at)
		case "design.settled": {
			// The run is over: nobody is still thinking, whatever their last loop event said.
			lanes.ended = true
			// Every lane still lit by an agent's loop, whatever its name (no hand list: one once left out mechanics), so a
			// lane added later can't be missed. Consistency's "held" is the design review's, and settles just below.
			const ended = LANES.map((l) => l.key).filter((k) => k !== "consistency" && AGENT_LIVE.has(lanes[k].status)).flatMap((k) => set(lanes, k, "idle", "run ended", e.at, false))
			// A build the lanes expected (an input changed) that never came: the engine didn't rebuild it, so its last build
			// stands. The lanes predict rebuilds from today's table (BUILDS); a run recorded under an older one never made
			// them (rover-fresh, 11 Nov: firmware gained mechanics as an input on 27 Nov, and after "make it 2 cm narrower"
			// the Firmware tile said "building rev 12…" for good, though the trace has no firmware work for rev 12).
			const stale = Object.keys(lanes.pending).filter((kind) => lanes[`build:${kind}`]?.status === "building").flatMap((kind) => {
				const want = lanes.pending[kind]
				delete lanes.pending[kind]
				const built = lanes[`build:${kind}`].builtRev
				const why = `no rebuild for rev ${want}: the run ended without one`
				return built === undefined ? set(lanes, `build:${kind}`, "idle", "not built", e.at, false, why) : set(lanes, `build:${kind}`, "done", `rev ${built} · current`, e.at, false, why)
			})
			return [...ended, ...stale, ...set(lanes, "consistency", p.settled ? "done" : "failed", p.settled ? `settled at rev ${p.revision}` : `unsettled at rev ${p.revision}${lanes.consistency?.violations?.length ? `: ${violationText(lanes.consistency.violations)}` : ""}`, e.at)]
		}
		case "change.requested":
			// A change after the design settled starts a new round: the agents' loops are live again (a --change run, or
			// Studio's change composer). Without this their "thinking" after a settle never lit their tiles.
			lanes.ended = false
			return []
		case "agent.halted":
			return lanes.agents[p.agentId] ? set(lanes, lanes.agents[p.agentId], "failed", `halted: ${firstLine(p.error)}`, e.at) : []
		default:
			return []
	}
}

// The pick-and-place tile's line: "rev 14 · 5 of 5 cubes landed" (pass or fail), or "rev 14 · not run".
export function armSimText(revision, a) {
	if (!a || a.result === "not run") return `rev ${revision} · not run`
	const cubes = typeof a.landed === "number" && typeof a.attempts === "number" ? `${a.landed} of ${a.attempts} cubes landed` : a.result === "pass" ? "pick-and-place passed" : "pick-and-place failed"
	return `rev ${revision} · ${cubes}`
}
