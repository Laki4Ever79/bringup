// A build-ready package from a design contract: one folder a person can order and assemble from (the user decides any
// order; nothing here orders). It rebuilds every artifact on today's code from the contract alone:
//   fab/       JLCPCB gerbers, BOM and CPL, checked complete against the contract's parts
//   parts.md   the board's LCSC parts with today's stock and unit price, and the bought robot parts with shop links
//   printed/   a plain product's case and lid (STL and STEP); a robot's chassis STLs (and any clamp or mast sections); an arm's printed parts as STL and STEP
//   ros/       an arm's URDF and ros2_control controllers (src/ros/urdf.ts armUrdf), with its printed links' masses
//   firmware/  the built firmware and how to flash it
//   assembly.md, bringup.md (bench bring-up), README.md (totals and what's missing)
import { MAINS_SAFETY } from "../cnc/parts-list.ts"
import { orderName } from "../tools/order-name.ts"
import { PRODUCT } from "../brand/names.js"
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { enclosureMode, type ContractSnapshot } from "../contract/types.ts"
import { blocking, checkConsistency } from "../contract/consistency.ts"
import type { Env } from "../tools/env.ts"
import { buildBoard } from "../tools/board.ts"
import { exportFab } from "../tools/fab.ts"
import { buildChassis } from "../tools/chassis.ts"
import { buildFirmware } from "../tools/firmware.ts"
import { loadCatalog, lookupLcsc } from "../tools/parts-search.ts"
import { jlcSwaps, type JlcClass, type JlcSwap } from "./jlc-swaps.ts"
import { checkRobotParts, money, priceCheckText, robotPartLines, robotPartNotes, USD_PER } from "../tools/robot-parts.ts"
import { disclosureFor, loadAffiliateTags, tagged, type AffiliateTags, mdUrl } from "../tools/affiliate.ts"
import { handParts, handPartsMd, type HandEntry } from "./hand-parts.ts"
import { writeBench } from "../report.ts"
import { armPictures, assemblyPictures, casePictures } from "./assembly-pictures.ts"
import { buildEnclosure, enclosureSpec } from "../tools/enclosure.ts"
import { armBuildChecks, armWithLinks, buildArm, type ArmArtifact } from "../tools/arm.ts"
import { buildCncPrinted } from "../tools/cnc-printed.ts"
import { DEFAULT_REPEAT_MM, machinePrintedParts, toolMmOf } from "../printer/printed-parts.ts"
import { loadMechCatalog } from "../mechanics/catalog.ts"
import { armControllersYaml, armUrdf } from "../ros/urdf.ts"
import { defaultCheckCatalog } from "../mechanics/checks.ts"

export { JLC, jlcEstimate, type JlcEstimate } from "./jlc.ts"
import { csvRows, JLC, jlcEstimate, type JlcEstimate } from "./jlc.ts"
import { lifecycleOf, lifecycleText } from "../contract/part-unverified.ts"

export interface PackageResult {
	dir: string
	// From a free mock run: the README and assembly.md open with SCRIPTED_BANNER.
	scripted?: boolean
	cheaper?: ReturnType<typeof jlcSwaps>
	// The bought lines as the shops list them, for the README's "How to order".
	robotLines?: { item: string; mpn: string; qty: number; packs?: number; supplier: string | null; url: string | null; lineUsd: number | null; status: string }[]
	jlc: JlcEstimate | null
	boardUsd: number | null
	robotUsd: number | null
	missing: string[]
	outOfStock: string[]
	unpriced: string[]
	findings: string[]
	// The assembly pictures (assembly-pictures.ts), or why there are none.
	pictures?: { files: string[]; note: string | null }
}

const usd = (n: number | null) => (n === null ? "?" : `$${n.toFixed(2)}`)

export async function buildPackage(env: Env, s: ContractSnapshot, outDir: string, opts: { root: string; python: string; pio: string; log?: (m: string) => void; runDir?: string; scripted?: boolean }): Promise<PackageResult> {
	const log = opts.log ?? (() => {})
	const rev = s.revision
	mkdirSync(outDir, { recursive: true })
	// The builds' own files (tscircuit's caches, PlatformIO's build folder: about 900 files) beside the package, not in it:
	// the package holds what a person needs.
	const work = join(dirname(resolve(outDir)), ".package-work")
	const missing: string[] = [], outOfStock: string[] = [], unpriced: string[] = []
	const findings = blocking(checkConsistency(s, {})).map((v) => `${v.kind}: ${v.message}`)

	// 1. The board and its JLCPCB files, checked complete: every contract part with an LCSC number in the BOM and placed in the CPL.
	log("board: building")
	let board: Awaited<ReturnType<typeof buildBoard>> | null = null
	try {
		board = await buildBoard(env, join(work, "board"), s, rev)
	} catch (e) {
		missing.push(`the board didn't build: ${(e as Error).message.slice(0, 300)}`)
	}
	let fabOk = false
	let bomRows: string[][] = []
	if (board) {
		log("fab: exporting")
		const fab = await exportFab(env, board, s, outDir) // it writes outDir/fab
		bomRows = csvRows(fab.bom)
		const bomRefs = new Set(bomRows.flatMap((r) => r[1]?.split(/[ ,]+/).filter(Boolean) ?? []))
		const cplRefs = new Set(csvRows(fab.cpl).map((r) => r[0]))
		const lcscParts = (s.values.parts ?? []).filter((p) => p.lcsc)
		for (const p of lcscParts) {
			if (!bomRefs.has(p.ref)) missing.push(`fab BOM lacks ${p.ref} (${p.mpn})`)
			if (!cplRefs.has(p.ref)) missing.push(`fab CPL lacks ${p.ref} (${p.mpn})`)
		}
		if (!existsSync(fab.gerbersZip)) missing.push("fab gerbers zip missing")
		fabOk = existsSync(fab.gerbersZip) && !missing.some((m) => m.startsWith("fab"))
	}

	// 2. Today's stock and unit price for each LCSC line (jlcsearch), and the bought robot parts at their shops.
	log("parts: checking stock")
	// The fab BOM's lines (the generator's support resistors and capacitors included), else the contract's parts.
	const lines = new Map<string, { mpn: string; lcsc: string; refs: string[] }>()
	if (bomRows.length) {
		for (const [comment, refs, , lcsc] of bomRows) if (lcsc) lines.set(lcsc, { mpn: comment, lcsc, refs: refs.split(/[ ,]+/).filter(Boolean) })
	} else for (const p of s.values.parts ?? []) if (p.lcsc) lines.set(p.lcsc, { mpn: p.mpn, lcsc: p.lcsc, refs: [...(lines.get(p.lcsc)?.refs ?? []), p.ref] })
	const priced: { mpn: string; lcsc: string; refs: string[]; stock: number | null; unit: number | null; extended: boolean; cls: string }[] = []
	const classes = new Map<string, JlcClass>()
	for (const l of lines.values()) {
		const live = await lookupLcsc(l.lcsc)
		if (typeof live.basic === "boolean") classes.set(l.lcsc, { basic: live.basic, preferred: live.preferred === true })
		const cls = typeof live.basic !== "boolean" ? "?" : live.basic ? "basic" : live.preferred ? "preferred" : "extended"
		priced.push({ ...l, stock: live.stock, unit: live.priceUsd, extended: live.basic === false && live.preferred !== true, cls })
		if (live.stock !== null && live.stock < l.refs.length) outOfStock.push(`${l.mpn} (${l.lcsc}): ${live.stock} in stock, ${l.refs.length} needed`)
		if (live.priceUsd === null) unpriced.push(`${l.mpn} (${l.lcsc})`)
	}
	const unbought = handParts(s.values.parts ?? [], loadCatalog(opts.root) as unknown as HandEntry[])
	const boardUsd = priced.some((p) => p.unit !== null) ? priced.reduce((t, p) => t + (p.unit ?? 0) * p.refs.length, 0) : null
	// The JLCPCB order: every assembled part's pads are its solder joints (the built board's part pins).
	const assembledRefs = new Set(priced.flatMap((p) => p.refs))
	const joints = board ? Object.entries(board.parts ?? {}).filter(([ref]) => assembledRefs.has(ref)).reduce((t, [, p]) => t + p.pins.length, 0) : 0
	const jlc = board ? jlcEstimate(board, joints, priced.filter((p) => p.extended).map((p) => `${p.mpn} (${p.lcsc})`), boardUsd) : null
	// Cheaper at JLC: the catalog's same-role parts that load free or share a feeder, each tried on the design's checks.
	for (const c of loadCatalog(opts.root)) {
		if (!c.lcsc || classes.has(c.lcsc)) continue
		const live = await lookupLcsc(c.lcsc)
		if (typeof live.basic === "boolean") classes.set(c.lcsc, { basic: live.basic, preferred: live.preferred === true })
	}
	const cheaper = jlcSwaps(s, (lcsc) => classes.get(lcsc) ?? null, { root: opts.root, feeUsd: jlc?.held ? null : JLC.extendedUsd })
	const robot = s.values.mechanics || s.values.arm || s.values.cnc ? await checkRobotParts(robotPartLines(s), { live: true }) : null
	for (const l of robot?.lines ?? []) {
		if (l.status === "out of stock" || l.status === "discontinued" || l.status === "backorder") outOfStock.push(`${l.item} ${l.mpn}: ${l.status}`)
		// A fastener no small-pack shop prices: name the local fallback (any hardware store or an assortment kit has it).
		if (l.lineUsd === null) unpriced.push(`${l.item} ${l.mpn} (${l.status})${/screw|nut|washer|standoff/.test(l.item) ? `: buy ${l.qty} locally (a hardware store, or a metric screw assortment kit)` : ""}`)
	}
	const robotUsd = robot?.knownUsd ?? null

	// 3. The printed parts.
	let stls: string[] = []
	if (s.values.mechanics) {
		log("chassis: building")
		const ch = await buildChassis(opts.python, opts.root, join(work, "chassis"), s, rev)
		if (ch.ok) {
			mkdirSync(join(outDir, "printed"), { recursive: true })
			stls = ch.files.filter((f) => f.endsWith(".stl"))
			for (const f of stls) copyFileSync(f, join(outDir, "printed", basename(f)))
			// The robot's ROS 2 workspace, written beside its chassis (docs/ros.md): free, like every file (the user, 26 Nov
			// 2026: "approved with ROS free"). Before, only the run folder had it, deep in chassis/rev-N/ros.
			copyRosWorkspace(join(work, "chassis"), outDir)
		} else missing.push(`the chassis didn't build: ${(ch as { error?: string }).error ?? "see .package-work/chassis"}`)
	}

	// 3b. An arm (values.arm): its printed parts (py/arm.py through src/tools/arm.ts) as STL and STEP, its sweep's and
	// print check's findings, and its ROS 2 description with the printed links' measured masses.
	let arm: ArmArtifact | null = null
	const armFiles: string[] = []
	if (s.values.arm) {
		log("arm: building")
		const a = await buildArm(opts.python, opts.root, join(work, "arm"), s.values)
		if (a.ok) {
			arm = a
			mkdirSync(join(outDir, "printed"), { recursive: true })
			for (const f of a.files.filter((x) => /\.(stl|step)$/.test(x))) {
				copyFileSync(f, join(outDir, "printed", basename(f)))
				armFiles.push(basename(f))
			}
			for (const v of armBuildChecks(a)) findings.push(`${v.kind}: ${v.message}`)
			const cat = defaultCheckCatalog()
			if (cat) {
				const measured = armWithLinks(s.values.arm, a.links) ?? s.values.arm
				mkdirSync(join(outDir, "ros"), { recursive: true })
				writeFileSync(join(outDir, "ros", "arm.urdf"), armUrdf(measured, cat.mech))
				writeFileSync(join(outDir, "ros", "controllers.yaml"), armControllersYaml(measured, cat.mech))
			} else missing.push("the arm's URDF: catalog/mechanics.json is missing")
		} else missing.push(`the arm's printed parts didn't build: ${a.reason}`)
	}

	// 3b2. A stepper machine (values.cnc): its printed parts (py/cnc_printed.py through src/tools/cnc-printed.ts), a NEMA 17
	// mount per motor and a mill's spindle clamp, as STL and STEP, with their print check's findings. Before, a CNC's or a
	// printer's package had no printed parts at all (30 Nov 2026).
	if (s.values.cnc) {
		log("machine's printed parts: building")
		const c = await buildCncPrinted(opts.python, opts.root, join(work, "cnc"), s.values, loadMechCatalog(opts.root))
		if (c.ok) {
			mkdirSync(join(outDir, "printed"), { recursive: true })
			for (const f of c.files) {
				copyFileSync(f, join(outDir, "printed", basename(f)))
				armFiles.push(basename(f))
			}
			for (const p of c.parts) for (const i of p.print.issues) findings.push(`cnc-dfm: ${p.name}: ${i}`)
			// The assembly check (BRI-150): a head, shaft or bought body that runs into a printed part or into another.
			for (const p of c.parts) for (const i of p.fit?.issues ?? []) findings.push(`cnc-fit: ${p.name}: ${i}`)
			// A check a printed part's job needs that isn't modelled yet: said, never passed silently (a mill's mount and clamp are checked under the cut now, src/printer/printed-parts.ts).
			for (const p of machinePrintedParts(s.values.cnc, loadMechCatalog(opts.root), s.values.cncTargets?.repeatMm ?? DEFAULT_REPEAT_MM, toolMmOf(s.values.cncTargets))) if (p.made === "printed" && p.unchecked) findings.push(`cnc-dfm: ${p.name}: ${p.unchecked} is not checked`)
		} else missing.push(`the machine's printed parts didn't build: ${c.reason}`)
	}

	// 3c. A plain product's case (requirements.enclosure "case", the default; a robot's body is its chassis): case and lid
	// as STL to print and STEP to edit, from py/enclosure.py as the run builds them. Before, the package of the most
	// common design, a board in a case, shipped no case at all (27 Nov 2026).
	const kase = await packageCase(opts.python, opts.root, join(work, "enclosure"), outDir, s, rev, log)
	const caseDir = kase.dir
	stls.push(...kase.stls)
	findings.push(...kase.findings)
	missing.push(...kase.missing)

	// 4. The firmware.
	log("firmware: building")
	const fw = await buildFirmware(opts.pio, opts.root, join(work, "firmware"), s, rev)
	const fwBin = fw.ok ? readdirSync(join(work, "firmware"), { recursive: true }).map(String).find((f) => f.endsWith("firmware.bin") && !f.includes("_sim")) : undefined
	if (fwBin) {
		mkdirSync(join(outDir, "firmware"), { recursive: true })
		copyFileSync(join(work, "firmware", fwBin), join(outDir, "firmware", "firmware.bin"))
	} else missing.push("the firmware didn't build")

	// 5. Bench bring-up, the assembly order, the parts list and the summary.
	writeBench(outDir, s, board)
	// The robot drawn step by step from the chassis built above (assembly-pictures.ts, py/stills.py).
	// The case first: its STLs are in stls too, and a plain product took the chassis branch and got "holds no built
	// chassis" (OS smoke test, newcomer path, 27 Nov 2026).
	const pictures = caseDir
		? await casePictures(opts.python, opts.root, caseDir, outDir, log)
		: stls.length
			? await assemblyPictures(opts.python, opts.root, join(work, "chassis"), outDir, log)
			: arm
				? await armPictures(opts.python, opts.root, join(arm.dir, "posed"), outDir, log)
				: { files: [], note: s.values.mechanics ? "no assembly pictures: the chassis didn't build" : s.values.arm ? "no assembly pictures: the arm's parts didn't build" : null }
	writeFileSync(
		join(outDir, "assembly.md"),
		assemblyOrder(s, [...stls.map((f) => basename(f)), ...armFiles.filter((f) => f.endsWith(".stl"))], opts.scripted) + (pictures.files.length ? `\n## Pictures\n\n${caseDir ? "The case, the board in it and the lid on, exploded, and from the top and the side (the case built here, the board on its standoffs)" : `The robot after each step, exploded, and from the top and the side (${arm ? "the arm's printed parts built here, at rest, with its servos" : "the chassis built here, with the bought parts where they go"})`}:\n\n${pictures.files.map((f) => `![${basename(f, ".png")}](${f})`).join("\n")}\n` : pictures.note ? `\n${pictures.note}\n` : ""),
	)
	const partsMd = [
		`# Parts (prices and stock checked ${new Date().toISOString().slice(0, 10)})`,
		"",
		"## The board's parts (JLCPCB assembles them from the fab files; LCSC unit price at quantity 1)",
		"",
		"| Refs | Part | LCSC | JLC class | JLC fee | In stock | Unit | Line |",
		"|---|---|---|---|---|---|---|---|",
		...priced.map((p) => `| ${p.refs.join(" ")} | ${orderName(p.mpn, p.lcsc)}${lifecycleMark(p)} | ${p.lcsc} | ${p.cls} | ${jlcFeeCell(p.extended, p.cls, !!jlc?.held)} | ${p.stock ?? "?"} | ${usd(p.unit)} | ${usd(p.unit === null ? null : p.unit * p.refs.length)} |`),
		...lifecycleMd(priced),
		"",
		// A total always carries its unpriced count (lead-6's G3 audit: a total moved by $313 in a day with no design change).
		`Parts total: ${usd(boardUsd)} per board (LCSC list prices, an estimate)${priced.some((p) => p.unit === null) ? `, plus ${priced.filter((p) => p.unit === null).length} of ${priced.length} parts unpriced (the README's "Not priced")` : ""}.`,
		...(jlc?.held ? ["", "## JLCPCB order", "", `No estimate: ${jlc.held} (JLCPCB's published prices aren't used while its terms forbid it). Its quote at upload is the price; assumes ${JLC.assembled} assembled boards out of 5 made.`] : []),
		...(jlc && !jlc.held ? ["", "## JLCPCB order (an ESTIMATE from JLC's published rules, checked 16 Nov 2026; its quote at upload is the real number)", "", "| Line | Cost |", "|---|---|",
			`| 5 bare boards (${board!.layers === 4 ? "4" : "2"}-layer, ${board!.widthMm} × ${board!.heightMm} mm) | ${jlc.pcbUsd !== null ? usd(jlc.pcbUsd) : board!.layers === 4 ? `4 layers (${board!.layersReason?.detail ?? "the wide rails on a power layer"}): JLC's quote at upload (no published 4-layer price for 5 boards)` : "over 100 × 100 mm: quote"} |`,
			`| Assembly setup (economic) | ${usd(jlc.setupUsd)} |`, `| Stencil | ${usd(jlc.stencilUsd)} |`,
			`| Solder joints: ${jlc.joints} a board × ${JLC.assembled} boards at $${JLC.jointUsd} | ${usd(jlc.jointsUsd)} |`,
			`| Extended parts' feeder loading: ${jlc.extended.length} × $${JLC.extendedUsd}${jlc.extended.length ? ` (${jlc.extended.join(", ")})` : ""} | ${usd(jlc.extendedUsd)} |`,
			`| Parts for ${JLC.assembled} assembled boards | ${usd(jlc.partsUsd)} |`,
			`| **JLCPCB total, before shipping and tax** | **${usd(jlc.totalUsd)}** |`, "",
			`Assumes JLC's usual minimum of ${JLC.assembled} assembled boards out of 5 made; the robot needs one, the other is a spare.`] : []),
		"",
		"## Cheaper at JLCPCB (each swap tried on the design's checks; nothing changed here)",
		"",
		...(cheaper.swaps.length ? cheaper.swaps.map(swapLine) : ["- No swap passes the design's checks."]),
		...cheaper.stays.map((x) => `- ${x.ref} ${x.mpn} stays extended: ${x.reason}`),
		...(jlc && jlc.totalUsd !== null && cheaper.swaps.length ? ["", `With the swaps: ${jlc.extended.length - cheaper.swaps.length} extended parts, JLCPCB total ${usd(Math.round((jlc.totalUsd - cheaper.swaps.reduce((t, w) => t + (w.savesUsd ?? 0), 0)) * 100) / 100)} (from ${usd(jlc.totalUsd)}).`] : []),
		...handPartsMd(unbought),
		"",
		...boughtPartsMd(robot),
		...(s.values.mechanics ? robotPartNotes(s).map((n) => `- Not covered yet: ${n}`) : []),
		"",
	].join("\n")
	writeFileSync(join(outDir, "parts.md"), partsMd)
	const result: PackageResult = { dir: outDir, ...(opts.scripted ? { scripted: true } : {}), cheaper, robotLines: (robot?.lines ?? []).map((l) => ({ item: l.item, mpn: l.mpn, qty: l.qty, packs: (l as { packs?: number }).packs, supplier: l.supplier, url: l.url, lineUsd: l.lineUsd, status: l.status })), jlc, boardUsd, robotUsd, missing, outOfStock, unpriced, findings, pictures }
	writeFileSync(join(outDir, "README.md"), readme(s, result, fabOk, [...stls.map((f) => basename(f)), ...armFiles], Boolean(fwBin)))
	return result
}

// parts.md: a board part its maker marks NRND or EOL (catalog/parts.json lifecycle), a mark beside the part and one line
// under the table, so the designer sees it, not only the buyer (lead-2, 8 Dec 2026). A notice: never a swap, never a hold.
export const lifecycleMark = (p: { mpn: string; lcsc: string }) => {
	const l = lifecycleOf(p)
	return l ? ` (${l.status}: see below)` : ""
}
export function lifecycleMd(parts: readonly { mpn: string; lcsc: string; refs: string[] }[]): string[] {
	return parts.flatMap((p) => {
		const l = lifecycleOf(p)
		return l ? ["", `${p.refs.join(" ")} ${orderName(p.mpn, p.lcsc)}: ${lifecycleText(l, p.mpn)}. A notice: it is still sold, order it as designed.`] : []
	})
}

// parts.md's bought robot parts: every line robotPartLines lists for the design (a rover's mechanics, an arm's servos
// and brick, or both), its shop and what the shop said.
// The chosen part's shop link carries the user's affiliate tags (tools/affiliate.ts) when their settings name any, with
// the disclosure line; an alternative's link never does (the user: the tag only goes on the chosen link).
// A stepper machine's lines (src/cnc/parts-list.ts) add who chose each part and why, and the best-or-alternative choice
// (the user, 30 Nov 2026): the best pick's line, then each alternative with what it gives up; a best pick that can't be
// had now names the alternative to order now, or to wait, and the order gets both totals.
// parts.md's JLC fee cell and swap line: while JLCPCB is held no dollar figure is shown, only the rule (lead-2, 8 Dec 2026:
// "No dollar figure shown anywhere while JLCPCB is held; basic-over-extended stays as a rule").
export const jlcFeeCell = (extended: boolean, cls: string, held: boolean): string =>
	extended ? (held ? "a feeder fee (JLCPCB's quote)" : `$${JLC.extendedUsd} feeder`) : cls === "?" ? "?" : "none"
export const swapLine = (w: JlcSwap): string =>
	`- **${w.ref}: ${w.from} → ${w.to} (${w.toLcsc})**, saves ${w.savesUsd === null ? "one extended part's feeder fee" : `$${w.savesUsd.toFixed(2)}`}: ${w.why}`
export function boughtPartsMd(robot: Awaited<ReturnType<typeof checkRobotParts>> | null, tags: AffiliateTags = loadAffiliateTags()): string[] {
	const lines = robot?.lines ?? []
	const link = (supplier: string | null, url: string | null, tag = true) => (url ? `[${supplier}](${mdUrl(tag ? tagged(url, tags) : url)})` : (supplier ?? "?"))
	const machine = lines.some((l) => l.why)
	const disclosure = disclosureFor(lines.map((l) => l.url), tags)
	const price = (l: (typeof lines)[number]) => `${usd(l.lineUsd)}${l.shopPrice && l.lineUsd !== null ? ` (${money(l.shopPrice.price * l.packs, l.shopPrice.currency)}, estimated rate)` : ""}`
	const rows = lines.flatMap((l) => {
		const row = machine
			? `| ${l.item} | ${l.mpn} | ${l.qty} | ${link(l.supplier, l.url)} | ${l.status} | ${price(l)} | ${l.why ?? ""} |`
			: `| ${l.item} | ${l.mpn} | ${l.qty} | ${link(l.supplier, l.url)} | ${l.status} | ${price(l)} |`
		const alts = (l.alternatives ?? []).map((a) => {
			const c = l.alternativeChecks?.find((x) => x.mpn === a.mpn)
			const now = l.orderNow?.mpn === a.mpn
			return `| ↳ ${now ? "order now instead" : "alternative"} | ${a.mpn} | ${l.qty} | ${link(c?.supplier ?? a.buy[0]?.supplier ?? null, c?.url ?? a.buy[0]?.url ?? null, false)} | ${c?.status ?? "not checked"} | ${c ? price(c) : "?"} | gives up: ${a.gives}${now ? `; or wait for the ${l.mpn}` : ""} |`
		})
		return [row, ...alts]
	})
	return [
		machine ? "## Bought parts for the machine" : "## Bought parts for the robot",
		"",
		...(machine ? ["Who chose each part: the design (a contract field), the brief (its words), or chosen for you, with the reason. The best pick is listed first; an alternative passes the same checks and says what it gives up.", ""] : []),
		machine ? "| Item | Part | Qty | Shop | Status | Line | Why |" : "| Item | Part | Qty | Shop | Status | Line |",
		machine ? "|---|---|---|---|---|---|---|" : "|---|---|---|---|---|---|",
		...rows,
		"",
		`${machine ? "Machine" : "Robot"} parts total: ${robot?.priceCheck ? priceCheckText(robot.priceCheck) : `${usd(robot?.knownUsd ?? null)} (the lines a shop priced)`}. ${robot?.summary ?? ""}`,
		...deliveryMd(robot),
		...(robot?.orderNowUsd !== undefined ? ["", `Order everything now (the alternatives in stock instead of the best picks that aren't): ${usd(robot.orderNowUsd ?? null)}; or wait for the best picks: ${usd(robot.knownUsd ?? null)}.`] : []),
		...(disclosure ? ["", disclosure] : []),
	]
}

// Delivery to the buyer (tools/buyer.ts; the user, 30 Nov 2026: "Shipping cost should definitely be shown"): one row per
// shop the list orders from, its stated cost to the buyer's zone, where it ships from, and a customs border on the way.
// Without a known country it says how to set one.
export function deliveryMd(robot: Awaited<ReturnType<typeof checkRobotParts>> | null): string[] {
	if (!robot?.lines.length) return []
	const b = robot.buyer
	if (!b?.country) return ["", "Delivery: set your country (BRINGUP_COUNTRY=DE, or ~/.bringup/buyer.json with {\"country\": \"DE\"}) and the list picks shops that ship to you, at the lowest stated delivery cost, and shows it."]
	const rows = (robot.shipping ?? []).map((x) => `| ${x.shop} | ${x.lines} | ${x.from ?? "?"} | ${x.ships === false ? "**doesn't ship here**" : x.cost ? `${x.cost.from ? "from " : ""}${x.cost.amount.toFixed(2)} ${x.cost.currency}${x.freeOver ? `, free over ${x.freeOver.amount.toFixed(2)} ${x.freeOver.currency}` : ""}` : "at checkout"} | ${x.customs ? "yes: import VAT or duty may be due" : x.customs === false ? "no" : "?"} |`)
	const priced = (robot.shipping ?? []).filter((x) => x.cost && USD_PER[x.cost.currency.toUpperCase()])
	const usdTotal = priced.reduce((n, x) => n + x.cost!.amount * USD_PER[x.cost!.currency.toUpperCase()], 0)
	const noShip = (robot.shipping ?? []).filter((x) => x.ships === false)
	return [
		"",
		`### Delivery to ${b.country} (${b.from === "file" ? "from ~/.bringup/buyer.json" : "from BRINGUP_COUNTRY"})`,
		"",
		"Each line's shop is the one that ships to you, without a customs border where one can, at the lowest stated delivery cost; the part is the design's choice either way.",
		"",
		"| Shop | Lines | Ships from | Delivery | Customs |",
		"|---|---|---|---|---|",
		...rows,
		"",
		`Delivery where the shops state it: about ${usd(Math.round(usdTotal * 100) / 100)} for ${priced.length} of ${(robot.shipping ?? []).length} shops (an estimate: the stated rate per order, before any free-delivery threshold; the rest show at checkout).`,
		...(noShip.length ? ["", `**${noShip.map((x) => x.shop).join(", ")} ${noShip.length > 1 ? "don't" : "doesn't"} ship to ${b.country}, and the catalog has no other shop for ${noShip.length > 1 ? "their lines" : "its lines"}: those parts need another shop.**`] : []),
	]
}

// Copies a built chassis's ROS 2 workspace (<chassis>/ros/src: the robot's package and bringup_hardware) into
// <package>/ros/src. True when there was one.
export function copyRosWorkspace(chassisDir: string, outDir: string): boolean {
	const src = join(chassisDir, "ros", "src")
	if (!existsSync(src)) return false
	cpSync(src, join(outDir, "ros", "src"), { recursive: true })
	return true
}

// A plain product's case into <package>/printed (case and lid, STL and STEP), with its print check's findings. Nothing
// for a robot (its chassis is its body), an arm, or a design without a case of ours (requirements.enclosure none/own).
export async function packageCase(python: string, root: string, dir: string, outDir: string, s: ContractSnapshot, rev: number, log: (m: string) => void = () => {}): Promise<{ dir: string | null; stls: string[]; findings: string[]; missing: string[] }> {
	const none = { dir: null, stls: [], findings: [], missing: [] }
	if (s.values.mechanics || s.values.arm || enclosureMode(s.values) !== "case") return none
	log("case: building")
	try {
		await buildEnclosure(python, root, dir, s, rev)
	} catch (e) {
		return { ...none, missing: [`the case didn't build: ${(e as Error).message}`] }
	}
	mkdirSync(join(outDir, "printed"), { recursive: true })
	const stls: string[] = []
	for (const f of ["case.stl", "case.step", "lid.stl", "lid.step"].filter((x) => existsSync(join(dir, x)))) {
		copyFileSync(join(dir, f), join(outDir, "printed", f))
		if (f.endsWith(".stl")) stls.push(join(dir, f))
	}
	const print = existsSync(join(dir, "print.json")) ? (JSON.parse(readFileSync(join(dir, "print.json"), "utf8")) as { ok: boolean; issues: string[] }) : null
	return { dir, stls, findings: print && !print.ok ? print.issues.map((x) => `case print check: ${x}`) : [], missing: [] }
}

// The first thing a mock design's package says (bringup-lead-2's wording, 27 Nov 2026): best effort, said plainly.
export const SCRIPTED_BANNER = `> **Designed by ${PRODUCT}'s scripted agents (a free mock run): the review is scripted, not a model's. Check the board and parts before ordering.**`

export function assemblyOrder(s: ContractSnapshot, stls: string[], scripted = false): string {
	const v = s.values, m = v.mechanics
	const parts = v.parts ?? []
	const plug = (role: string) => parts.filter((p) => p.role === role).map((p) => p.ref).join(", ")
	const steps = [
		"Order the board from JLCPCB with the files in fab/ (gerbers zip, BOM, CPL; assembly on, top side). It arrives with its SMD parts on.",
		...(parts.some((p) => !p.lcsc) ? [`Solder the hand-placed parts (no LCSC number): ${parts.filter((p) => !p.lcsc).map((p) => `${p.ref} ${p.mpn}`).join(", ")}.`] : []),
		"Before anything else is connected: bringup.md's steps on the bare board over USB-C, from the look-over through the console (shorts, USB power, rails, flash).",
	]
	if (m) {
		steps.push(
			`Print the parts in printed/ (${stls.join(", ")}) in ${m.chassis.material}; ${m.chassis.thicknessMm} mm plate.`,
			`Mount the ${m.drive.kind === "skid4" ? "four" : "two"} motors (${m.drive.motor}) on the chassis's cradles or brackets, shafts out; then the wheels (${m.drive.wheel}).`,
			...(m.drive.kind === "skid4" ? [] : [`Bolt the caster (${m.drive.caster}) under the rear (its holes are in the plate).`]),
			`Fit the battery (${m.battery.pack}) between its rails${m.battery.enclosure === "fireproof-bag" ? ", in its fireproof bag" : ""}; leave it unplugged.`,
			`Screw the board onto its standoffs, USB-C toward the edge it faces; plug the motors into ${plug("connector").split(", ").filter((r) => r.startsWith("JM")).join(" and ") || "the motor plugs"} (left first).`,
			`Mount the distance sensor (${m.sensor.module}) on the front bracket and plug it into ${m.sensor.connector}.`,
			...(m.safety?.estop ? [`Fit the emergency stop (${m.safety.estop.part}) in its deck and plug it into ${m.safety.estop.connector}: it breaks the motors' supply.`] : []),
			...(m.safety?.start ? [`Plug the start cord into ${m.safety.start.connector}.`] : []),
			// Only what bringup.md has: its battery steps (polarity first). It holds no motor or encoder test (rover-1 walk, 8 Dec).
			"Plug the battery in last, wheels off the floor: bringup.md's battery steps, the polarity check first. Then let the firmware start and watch both wheels before a first drive on the floor.",
		)
	}
	// A plain product's case (printed/case.stl, lid.stl).
	if (!m && !v.arm && stls.includes("case.stl")) {
		const spec = enclosureSpec(s) as { standoff?: { pilotMm?: number } }
		steps.push(
			`Print ${stls.filter((f) => f === "case.stl" || f === "lid.stl").join(" and ")} from printed/ in PLA: the case open side up, the lid plate down, as exported. The STEP files beside them are the same parts for editing.`,
			`Fasten the board on the case's standoffs, connectors to their cutouts, with self-tapping screws for the ${spec.standoff?.pilotMm ?? 1.6} mm pilot holes (M2 x 5 mm).`,
			"Run bringup.md's checks once more in the case, then press the lid on.",
		)
	}
	const a = v.arm
	if (a) {
		const sv = (n: string) => a.joints.find((j) => j.name === n)?.servo ?? "?"
		const printed = stls.filter((f) => f.endsWith(".stl"))
		steps.push(
			`Print the arm's parts in printed/ (${printed.join(", ")}) in PLA; the STEP files beside them are the same parts for editing.`,
			`Stand the base yaw servo (${sv("base-yaw")}) in the base plate's cradle, shaft up; ${a.base.holdDown === "clamps" ? "clamp the plate to the table" : `add the ${a.base.ballastG} g ballast on the plate`}.`,
			`Fit the turntable on the yaw horn and the shoulder servo (${sv("shoulder")}) in its pedestal.`,
			`Fit the upper arm bracket on the shoulder horn, with the elbow servo (${sv("elbow")}) at its far end; then the forearm bracket with the wrist pitch servo (${sv("wrist-pitch")}).`,
			`Fit the wrist bracket, its roll servo (${sv("wrist-roll")}) along the arm, then the gripper and its servo (${a.gripper.servo}).`,
			`Centre every servo before fitting its horn: the firmware's angle 0 is the arm stretched forward and level.`,
			`Plug the servos into the board's channels (${a.joints.map((j) => `${j.name} ${j.channel}`).join(", ")}, gripper ${a.gripper.channel}) and the ${a.input.volts} V brick last, then run bringup.md.`,
		)
	}
	// A stepper machine's supply (BRI-141 phase 2b): the brick plugs in; an enclosed supply's mains side is wired, earthed
	// and covered first, with the safety note.
	const mc = v.cnc
	// The printed motor mounts (BRI-150's assembly check): which side the motor goes, and why.
	const mounts = stls.filter((f) => /motor-mount\.stl$/.test(f))
	if (mc && mounts.length)
		steps.push(`Fit each stepper to its printed motor mount (${mounts.join(", ")}) with four M3 screws from the front: the motor's body behind the face plate, on the side away from the mount's foot, its shaft and pulley out the front over the foot. Over the foot, the body would rest on the foot's M5 heads.`)
	if (mc?.input.kind === "enclosed-psu")
		steps.push(
			`Mount the ${mc.input.volts} V enclosed supply on the frame (its M4 holes) and the fused, switched IEC C14 inlet in its panel; fit a T4A fuse.`,
			"Unplugged: wire the inlet's L and N through its switch to the supply's L and N, and the inlet's earth with ring lugs to the supply's FG terminal and to the frame.",
			`Wire the supply's +V and -V to the board's screw terminal (+V to VIN), then cover the supply's mains terminals. ${MAINS_SAFETY}.`,
		)
	else if (mc) steps.push(`Plug the ${mc.input.volts} V brick into the board's input last, then run bringup.md.`)
	return ["# Assembly order", "", ...(scripted ? [SCRIPTED_BANNER, ""] : []), ...steps.map((t, i) => `${i + 1}. ${t}`), ""].join("\n")
}

export function readme(s: ContractSnapshot, r: PackageResult, fabOk: boolean, stls: string[], fw: boolean): string {
	// One total: the JLCPCB order (estimate) plus the robot parts a shop priced; without the estimate, the board's parts.
	const boardSide = r.jlc?.totalUsd ?? r.boardUsd
	const total = boardSide !== null || r.robotUsd !== null ? Math.round(((boardSide ?? 0) + (r.robotUsd ?? 0)) * 100) / 100 : null
	return [
		`# Build package: ${s.values.requirements?.summary ?? "design"} (contract revision ${s.revision})`,
		"",
		...(r.scripted ? [SCRIPTED_BANNER, ""] : []),
		"Rebuilt from the design contract on today's code. Nothing here has been ordered: the person building decides that.",
		"",
		"| What | Where | Status |",
		"|---|---|---|",
		`| JLCPCB fab files (gerbers, BOM, CPL) | fab/ | ${fabOk ? "complete: every LCSC part in the BOM and the CPL" : "INCOMPLETE (see below)"} |`,
		`| Parts with stock and prices | parts.md | board parts ${usd(r.boardUsd)}, robot parts ${usd(r.robotUsd)} |`,
		`| Printed parts | printed/ | ${stls.length ? stls.join(", ") : "none"} |`,
		`| Firmware | firmware/firmware.bin | ${fw ? "built" : "NOT built"} |`,
		...(s.values.arm ? [`| ROS 2 description (URDF, controllers) | ros/ | ${existsSync(join(r.dir, "ros", "arm.urdf")) ? "arm.urdf, controllers.yaml" : "NOT written"} |`] : []),
		...(s.values.mechanics ? [`| ROS 2 workspace (URDF, ros2_control, Nav2, launch) | ros/src/ | ${existsSync(join(r.dir, "ros", "src")) ? "colcon build it on Ubuntu 24.04 with ROS 2 Jazzy (docs/ros.md)" : "NOT written"} |`] : []),
		`| Assembly order | assembly.md | ${r.pictures?.files.length ? `with ${r.pictures.files.length} pictures (assembly/)` : r.pictures?.note ?? ""} |`,
		"| Bench bring-up | bringup.md | |",
		"",
		`**Total: ${usd(total)}** = ${r.jlc?.totalUsd !== null && r.jlc ? `the JLCPCB order ${usd(r.jlc.totalUsd)} (an estimate from JLC's published rules: 5 boards, 2 assembled; parts.md has the lines)` : `board parts at LCSC list prices (an estimate) ${usd(r.boardUsd)}${r.jlc?.held ? "" : " (no JLC estimate)"}`} + robot parts ${usd(r.robotUsd)}.${r.jlc?.held ? " JLCPCB's fabrication, assembly and its own part prices are not included: its quote at upload gives them." : ""} Shipping, tax and filament are on top${r.unpriced.length ? `; plus ${r.unpriced.length} unpriced line(s), listed under "Not priced"` : ""}.`,
		"",
		...howToOrder(r),
		...(r.missing.length ? ["## Missing", "", ...r.missing.map((m) => `- ${m}`), ""] : []),
		...(r.outOfStock.length ? ["## Out of stock or short", "", ...r.outOfStock.map((m) => `- ${m}`), ""] : []),
		...(r.unpriced.length ? ["## Not priced (check by hand)", "", ...r.unpriced.map((m) => `- ${m}`), ""] : []),
		...(r.findings.length ? ["## Open design findings on today's checks", "", ...r.findings.map((m) => `- ${m}`), ""] : ["Today's design checks: none open.", ""]),
	].join("\n")
}

// How to order, from what the package found: the JLCPCB upload with the options its estimate assumed, one order per
// shop for the bought lines, and what to buy locally. Nothing is ordered here; the person decides.
function howToOrder(r: PackageResult): string[] {
	const lines = r.robotLines ?? []
	const local = lines.filter((l) => l.lineUsd === null && /screw|nut|washer|standoff/.test(l.item))
	const bought = lines.filter((l) => !local.includes(l))
	const shops = new Map<string, typeof bought>()
	// One order per shop: a link's note in its supplier name ("Adafruit (300 mm, in stock … when the 200 mm was out)")
	// goes on its line, not into a second Adafruit order.
	const shopOf = (l: (typeof bought)[number]) => (l.supplier ?? "?").replace(/\s*\(.*\)$/, "")
	const noteOf = (l: (typeof bought)[number]) => /\((.*)\)$/.exec(l.supplier ?? "")?.[1]
	for (const l of bought) shops.set(shopOf(l), [...(shops.get(shopOf(l)) ?? []), l])
	const usd = (n: number | null) => (n === null ? "price to check" : `$${n.toFixed(2)}`)
	return [
		"## How to order",
		"",
		"### 1. The board at JLCPCB (jlcpcb.com, \"Order now\")",
		"",
		"1. Upload `fab/gerbers.zip`. Keep the detected size and 2 layers; FR-4, 1.6 mm, HASL, green, quantity 5 (the estimate's options).",
		"2. Turn on **PCB Assembly**: Economic, **Top side**, quantity 2 (the estimate assumes 2 assembled; one is a spare).",
		"3. Next, then upload `fab/bom.csv` as the BOM and `fab/cpl.csv` as the CPL (pick-and-place).",
		"4. Check the parts page: every line matched to its LCSC number and in stock (parts.md lists them). Confirm the placement preview: each part on its pads, the USB-C at the board edge.",
		`5. The quote shows the real price; this package estimates ${r.jlc?.totalUsd !== null && r.jlc ? `$${r.jlc.totalUsd.toFixed(2)}` : "no figure"} before shipping and tax.`,
		"",
		"### 2. The bought parts, one order per shop",
		"",
		...[...shops].flatMap(([shop, ls]) => [
			`- **${shop}**: ${ls.map((l) => `${l.packs && l.packs !== l.qty ? `${l.packs} pack${l.packs > 1 ? "s" : ""} for ` : ""}${l.qty} × ${l.item} (${noteOf(l) ? `the alternative: ${noteOf(l)}` : l.mpn})${l.url ? ` [link](${mdUrl(tagged(l.url))})` : ""}, ${usd(l.lineUsd)}${l.status !== "in stock" ? ` (${l.status === "not checked" ? "listed price; the page can't be checked automatically" : l.status})` : ""}`).join("; ")}`,
		]),
		"",
		...(() => {
			const d = disclosureFor([...shops].flatMap(([, ls]) => ls.map((l) => l.url)))
			return d ? [d, ""] : []
		})(),
		...(local.length ? ["### 3. From a local hardware store (or a metric screw assortment kit)", "", ...local.map((l) => `- ${l.qty} × ${l.mpn} (${l.item})`), ""] : []),
		"### Then",
		"",
		"Print the STLs in printed/ in PLA, and follow assembly.md, then bringup.md.",
		"",
	]
}
