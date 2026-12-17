import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { orderName } from "./order-name.ts"
import { tmpdir } from "node:os"
import { PRODUCT } from "../brand/names.js"
import { basename, isAbsolute, join, relative, sep } from "node:path"
import { crc32 } from "node:zlib"
import { boardParts, MODULE_FOOTPRINT, solderedAs, USBC_FOOTPRINT, type BoardPart } from "../codegen/circuit.ts"
import type { BoardArtifact } from "../contract/consistency.ts"
import type { ContractSnapshot } from "../contract/types.ts"
import { kicadCli, toolPath, type Env } from "./env.ts"
import { bodyCopperNote } from "./drc.ts"
import { catalogEntry, loadCatalog } from "./parts-search.ts"
import { RESTOCK_WORDS } from "../timeline/cost-words.js"
import { latestLcscRead } from "./lcsc-read.ts"
import { run, tail } from "./exec.ts"
import { selectorWords } from "../timeline/selector-words.js"

// A fab package in JLCPCB's assembly format (PCBWay takes the same files): gerbers + drill, BOM and CPL.
export interface FabPackage {
	dir: string
	gerbersZip: string
	bom: string
	cpl: string
	readme: string
}

// The layers JLCPCB needs for a 2-layer board.
const LAYERS = ["F.Cu", "B.Cu", "F.Mask", "B.Mask", "F.Silkscreen", "B.Silkscreen", "F.Paste", "B.Paste", "Edge.Cuts"]
// A 4-layer board's inner copper too (In1 ground, In2 the power planes; circuit.ts boardLayers).
const layersOf = (pcb: string) => (existsSync(pcb) && /\(\d+ "In1\.Cu"/.test(readFileSync(pcb, "utf8")) ? ["F.Cu", "In1.Cu", "In2.Cu", ...LAYERS.slice(1)] : LAYERS)
const TIMEOUT_MS = 120_000

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`
// A cell a spreadsheet would read as a formula (= + - @, or a leading tab or CR) gets a leading ' so it stays text: a
// public design's bom.csv opened in a spreadsheet runs nothing (lead-6, 3 Dec 2026).
export const csvCell = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s)
const naturalRef = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true })

// JLC BOM: one row per distinct part, its designators comma-joined.
export function bomCsv(parts: BoardPart[]): string {
	const groups = new Map<string, BoardPart[]>()
	for (const p of parts) {
		const key = p.lcsc ?? `mpn:${p.mpn}:${p.footprint}`
		groups.set(key, [...(groups.get(key) ?? []), p])
	}
	const rows = [...groups.values()].map((g) => {
		const first = g[0]
		const refs = g.map((p) => p.ref).sort(naturalRef).join(",")
		return [first.value ?? orderName(first.mpn, first.lcsc), refs, first.footprint, first.lcsc ?? ""].map((c) => quote(csvCell(c))).join(",")
	})
	return ["Comment,Designator,Footprint,LCSC Part #", ...rows.sort((a, b) => naturalRef(a.split(",")[1], b.split(",")[1]))].join("\n") + "\n"
}

function csvRow(line: string): string[] {
	const out: string[] = []
	let field = ""
	let quoted = false
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]
		if (quoted) {
			if (ch === '"' && line[i + 1] === '"') (field += '"'), i++
			else if (ch === '"') quoted = false
			else field += ch
		} else if (ch === '"') quoted = true
		else if (ch === ",") out.push(field), (field = "")
		else field += ch
	}
	out.push(field)
	return out
}

// JLC CPL from `kicad-cli pcb export pos --format csv --units mm` (Ref,Val,Package,PosX,PosY,Rot,Side).
export function cplCsv(posCsv: string): string {
	const [header, ...lines] = posCsv.trim().split("\n")
	const col = Object.fromEntries(csvRow(header).map((h, i) => [h, i]))
	// kicad-cli's position file can list footprints with no reference (mounting holes, fiducials: `,122mm,-88mm,Top,0`);
	// they aren't placed parts, and an empty designator row can make JLC's assembly reject or misplace the file.
	const rows = lines.filter(Boolean).map(csvRow).filter((f) => (f[col.Ref] ?? "").trim() !== "").map((f) => {
		const rot = ((Number(f[col.Rot]) % 360) + 360) % 360
		const side = f[col.Side] === "bottom" ? "Bottom" : "Top"
		const ref = f[col.Ref]
		return `${/^[A-Za-z0-9_]+$/.test(ref) ? ref : quote(csvCell(ref))},${+Number(f[col.PosX]).toFixed(4)}mm,${+Number(f[col.PosY]).toFixed(4)}mm,${side},${+rot.toFixed(2)}`
	})
	return ["Designator,Mid X,Mid Y,Layer,Rotation", ...rows].join("\n") + "\n"
}

// A store-only (uncompressed) zip, so the package needs no zip binary and no dependency. Timestamps are fixed at
// 1980-01-01 so the same files always give the same bytes.
export function zipStore(files: { name: string; data: Buffer }[]): Buffer {
	const locals: Buffer[] = []
	const centrals: Buffer[] = []
	let offset = 0
	for (const f of files) {
		const name = Buffer.from(f.name, "utf8")
		const crc = crc32(f.data)
		const local = Buffer.alloc(30)
		local.writeUInt32LE(0x04034b50, 0)
		local.writeUInt16LE(20, 4) // version needed
		local.writeUInt16LE(0x0800, 6) // UTF-8 names
		local.writeUInt16LE(0, 8) // stored
		local.writeUInt16LE(0, 10) // time
		local.writeUInt16LE(0x21, 12) // date: 1980-01-01
		local.writeUInt32LE(crc, 14)
		local.writeUInt32LE(f.data.length, 18)
		local.writeUInt32LE(f.data.length, 22)
		local.writeUInt16LE(name.length, 26)
		local.writeUInt16LE(0, 28)
		const central = Buffer.alloc(46)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(20, 4) // version made by
		central.writeUInt16LE(20, 6)
		central.writeUInt16LE(0x0800, 8)
		central.writeUInt16LE(0, 10)
		central.writeUInt16LE(0, 12)
		central.writeUInt16LE(0x21, 14)
		central.writeUInt32LE(crc, 16)
		central.writeUInt32LE(f.data.length, 20)
		central.writeUInt32LE(f.data.length, 24)
		central.writeUInt16LE(name.length, 28)
		central.writeUInt32LE(offset, 42)
		locals.push(local, name, f.data)
		centrals.push(central, name)
		offset += local.length + name.length + f.data.length
	}
	const centralDir = Buffer.concat(centrals)
	const end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0)
	end.writeUInt16LE(files.length, 8)
	end.writeUInt16LE(files.length, 10)
	end.writeUInt32LE(centralDir.length, 12)
	end.writeUInt32LE(offset, 16)
	return Buffer.concat([...locals, centralDir, end])
}

// Reads back a zip written by zipStore (stored entries only).
export function zipEntries(zip: Buffer): { name: string; data: Buffer }[] {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
	if (end < 0) throw new Error("not a zip file")
	const count = zip.readUInt16LE(end + 10)
	let p = zip.readUInt32LE(end + 16)
	const out = []
	for (let i = 0; i < count; i++) {
		const size = zip.readUInt32LE(p + 20)
		const nameLen = zip.readUInt16LE(p + 28)
		const extraLen = zip.readUInt16LE(p + 30)
		const commentLen = zip.readUInt16LE(p + 32)
		const local = zip.readUInt32LE(p + 42)
		const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8")
		const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
		out.push({ name, data: zip.subarray(dataStart, dataStart + size) })
		p += 46 + nameLen + extraLen + commentLen
	}
	return out
}

// The README's pointer to the KiCad project: its path inside its board revision's folder, never the absolute path (the
// package is shared and published; an absolute path names the author's home folder, user and machine: S16).
export function kicadProjectLine(board: Pick<BoardArtifact, "dir" | "pcbPath" | "revision">): string {
	const rel = relative(board.dir, board.pcbPath).split(sep).join("/")
	const name = rel.startsWith("..") || isAbsolute(rel) ? basename(board.pcbPath) : rel
	return `KiCad project: ${name} in board revision ${board.revision}'s folder (board/rev-${board.revision})`
}

// The pre-order checklist, read from this board (BRI-173, 8 Dec 2026): it was fixed text, so it told the person ordering
// that EN had no RC delay and the board no test points or mounting holes after the generator had added all three, and
// named a TP4054 pin order as unchecked after it was. Each line now appears only when it holds for this board.
export function preOrderChecklist(board: Pick<BoardArtifact, "nets" | "holes" | "layers" | "drc" | "longCapPaths">, parts: Pick<BoardPart, "ref" | "mpn" | "footprint">[]): string {
	const items: string[] = []
	// A supply pin's decoupling capacitor over its bound in copper (decoupling-copper-long, report-only for now: BRI-179).
	// A GND end only when no piece of ground pour joins its pads (judgeGroundEnds "apart").
	for (const c of (board.longCapPaths ?? []).filter((c) => (!c.ground || c.pour === "apart") && c.mm !== null))
		items.push(
			c.ground
				? `WARNING: ${selectorWords(c.label)}: ${c.mm!.toFixed(2)} mm of track, over its ${c.bound} mm bound, and no ground pour joins the two pads;\n      the capacitor's return runs only through that loop. Shorten it in KiCad (move the capacitor or reroute the trace) before ordering.`
				: `WARNING: ${selectorWords(c.label)}: ${c.mm!.toFixed(2)} mm of copper, over its ${c.bound} mm bound; the capacitor decouples the pin only\n      through that loop. Shorten it in KiCad (move the capacitor or reroute the trace) before ordering.`,
		)
	const has = (f: (p: Pick<BoardPart, "ref" | "mpn" | "footprint">) => boolean) => parts.some(f)
	const members = (ref: string, pin: string) => Object.values(board.nets ?? {}).find((m) => m.includes(`${ref}.${pin}`)) ?? null
	if (board.drc?.bodyCopper) items.push(`${bodyCopperNote(board.drc.bodyCopper)}.`)
	// No module or ground-pour lines since BRI-173: the ESP32 modules' land patterns are Espressif's own footprints, every
	// GND pad and the thermal pad are on GND, and every board pours ground (both sides on 2 layers, In1 on 4: boardPours).
	if (has((p) => p.footprint === USBC_FOOTPRINT)) items.push("USB-C D+/D- pads are mapped by position to KiCad's HRO TYPE-C-31-M-12 footprint. A mirrored footprint would\n      swap D+ and D-. CC1/CC2 5.1k pull-downs and VBUS/GND are fitted.")
	// A 2-pin JST-PH on a battery net: packs disagree on which wire is +.
	const netsOf = (ref: string) => Object.entries(board.nets ?? {}).filter(([, m]) => m.some((x) => x.startsWith(`${ref}.`))).map(([n]) => n)
	if (has((p) => /^jst2_ph/.test(p.footprint) && netsOf(p.ref).some((n) => /BAT/i.test(n))))
		items.push("JST-PH battery polarity: pad 1 is VBAT (+). Battery packs disagree; check the pack with a meter before plugging it in.")
	// EN tied straight to 3V3, or left on its own: a net with the MCU's EN and no resistor and capacitor on it.
	for (const mcu of parts.filter((p) => /^ESP32/i.test(p.mpn))) {
		const en = members(mcu.ref, "EN")
		const rc = en ? en.filter((m) => /^R\d/.test(m)).length > 0 && en.filter((m) => /^C\d/.test(m)).length > 0 : false
		if (!rc) items.push(`${mcu.mpn} EN has no RC delay${en && en.some((m) => /3V3/.test(m)) ? " (tied straight to 3V3)" : ""}; Espressif recommends 10k to 3V3 and 1uF to GND.`)
	}
	// No KiCad here (BRI-33): the fab checks didn't run, and the line says how to get them.
	if (!board.drc) items.push("KiCad's DRC didn't run on this board (the fab checks need KiCad 10: npx bringup-mcp setup routing). Run it with\n      the fab's rules before ordering (JLC's minimum track is 0.127 mm on 2 layers; tscircuit routes 0.15 mm).")
	items.push("CPL rotations are KiCad's. JLC's zero orientation differs per footprint, so check every part in JLC's placement\n      preview and correct rotations there.")
	const missing = [
		...(Object.values(board.nets ?? {}).some((m) => m.some((x) => /^TP\d+\./.test(x))) ? [] : ["no test points"]),
		...(board.holes?.length ? [] : ["no mounting holes"]),
	]
	if (missing.length) items.push(`${missing[0][0].toUpperCase()}${missing.join(", ").slice(1)}.`)
	return items.map((t) => `  [ ] ${t}\n`).join("")
}

// What to check for each part whose orientation matters, in JLC's placement preview (BRI-173, 8 Dec 2026). The CPL's
// rotations are KiCad's (or tscircuit's), and JLC's zero orientation differs per footprint, so a polarised part can be
// placed turned; JLC's own corrections aren't readable by us (its pages are held for automation). Each line names the
// part, the rotation the CPL gives it, and the mark to match in the preview. Two-terminal unpolarised parts (resistors,
// capacitors) are left out: either way round is right.
export function placementChecks(cpl: string, parts: Pick<BoardPart, "ref" | "mpn" | "footprint">[]): string[] {
	const rows = cpl.trim().split("\n").slice(1).map((l) => l.split(",")).filter((f) => f.length >= 5)
	const out: string[] = []
	for (const p of parts) {
		const row = rows.find((f) => f[0] === p.ref)
		if (!row) continue
		const at = `rotation ${row[4]}°, ${row[3].toLowerCase()}`
		const fp = p.footprint
		const cue = fp === MODULE_FOOTPRINT ? "the antenna end lies along the board edge it overhangs, pin 1 at the silkscreen dot"
			: fp === USBC_FOOTPRINT ? "the plug opening faces the board edge"
			: /^jst|^pinrow|^xt|^dc0|^dll|^s\dB|^b\dB/i.test(fp) ? "the housing's opening faces where the cable comes in (outward), pin 1 at the silkscreen mark"
			: /led/i.test(fp) || /^D\d/.test(p.ref) || /LED|SMBJ|B58|SS\d|1N\d/i.test(p.mpn) ? "the cathode (the part's mark) on the silkscreen's cathode side"
			: /^(R|C|L|FB)\d/.test(p.ref) && !/^C\d/.test(p.ref) ? null
			: /^C\d/.test(p.ref) ? (/tant|elec|polar/i.test(`${p.mpn} ${fp}`) ? "the + end on the silkscreen's +" : null)
			: /^TP\d/.test(p.ref) ? null
			: "pin 1 (the dot or bevel on the part) on the silkscreen's pin-1 dot"
		if (cue) out.push(`${p.ref} ${p.mpn || fp} (${at}): ${cue}`)
	}
	return out
}

// The design's parts LCSC no longer listed at their newest read (lcsc-read.ts: the catalog's lcscCheck or the dated
// listing, whichever is newer, the same read the cost card names): JLCPCB can't place them, so the order can't go ahead
// as it is (BRI-173: the rover's SHT40, 8 Dec 2026). One checklist line each. A part still listed but at 0 in stock at that read
// keeps its place and says so where the person orders (lead-2, 10 Dec 2026: the input fuse's holder, C5249699, 0 at
// lead-3's read): JLCPCB can't place it until restocked.
export function notOrderableLines(s: ContractSnapshot, root?: string): string[] {
	const r = root ?? join(import.meta.dirname, "../..")
	const cat = loadCatalog(r)
	return (s.values.parts ?? []).flatMap((p) => {
		const c = catalogEntry(cat, p)
		const read = latestLcscRead(p.lcsc ?? c?.lcsc, c?.lcscCheck, r)
		const as = solderedAs(p)
		return read && !read.found ? [`  [ ] BLOCKS THE ORDER: ${p.ref} ${as.mpn} (${as.lcsc ?? "no LCSC number"}) is no longer sold at LCSC (${read.where}, checked ${read.checked}), so JLCPCB can't place it. Swap ${p.ref} for an orderable part of its role before you order.`]  : read?.found && read.stock === 0 ? [`  [ ] NOT IN STOCK: ${p.ref}${as.mpn !== p.mpn ? " holder" : ""} ${as.mpn} (${as.lcsc ?? "no LCSC number"}): 0 in stock at LCSC on ${read.checked}; ${RESTOCK_WORDS}`] : []
	})
}

function readme(board: BoardArtifact, s: ContractSnapshot, parts: BoardPart[], cpl = ""): string {
	const placed = placementChecks(cpl, parts)
	const added = parts.filter((p) => p.added).map((p) => p.ref)
	const blocked = notOrderableLines(s)
	return `${PRODUCT} fab package: board revision ${board.revision}, JLCPCB assembly format (PCBWay accepts the same files)

FILES
  gerbers.zip  Gerber X2 for ${layersOf(board.pcbPath).join(", ")}, plus an Excellon drill file (board.drl)
  bom.csv      Comment, Designator, Footprint, LCSC Part # (one row per distinct part)
  cpl.csv      Designator, Mid X, Mid Y, Layer, Rotation (from KiCad's position export, mm)

BOARD
  ${board.widthMm} x ${board.heightMm} mm, ${board.layers ?? 2} layers, ${parts.length} parts${added.length ? ` (added by codegen, not in the contract: ${added.join(", ")})` : ""}
  ${kicadProjectLine(board)}

CHECKLIST: known unverified items. Review the board in KiCad before ordering.
${blocked.map((l) => `${l}\n`).join("")}${preOrderChecklist(board, parts)}${placed.length ? `\nPLACEMENT: in JLC's placement preview, check each part whose orientation matters (its rotation in cpl.csv, then the mark):\n${placed.map((l) => `  [ ] ${l}\n`).join("")}` : ""}
Contract revision ${s.revision}. Generated by ${PRODUCT}.
`
}

// The board's solder paste as KiCad's export has it, on tscircuit's circuit: each SMD pad's opening the full pad
// (tscircuit makes it 70 % of the pad) and none over plated through-hole pads and slots (tscircuit puts paste on them,
// both sides). A board's stencil doesn't change with whichever tool is installed (fab without KiCad, 26 Nov 2026:
// copper, mask, drills and outline already match KiCad's export exactly; scripts/fab_compare.py).
type CircuitEl = Record<string, unknown> & { type: string }
export function fullPadPaste(circuit: CircuitEl[]): CircuitEl[] {
	const pads = new Map(circuit.filter((e) => e.type === "pcb_smtpad").map((e) => [e.pcb_smtpad_id as string, e]))
	return circuit.flatMap((e) => {
		if (e.type !== "pcb_solder_paste") return [e]
		const pad = pads.get(e.pcb_smtpad_id as string)
		if (!pad) return [] // a through-hole pad's or slot's paste
		const { type: _t, pcb_smtpad_id: _i, port_hints: _h, pcb_port_id: _p, is_covered_with_solder_mask: _m, ...shape } = pad
		return [{ ...e, ...shape, type: "pcb_solder_paste", pcb_smtpad_id: pad.pcb_smtpad_id }]
	})
}

// JLC CPL from tscircuit's pick_and_place.csv (Designator, Mid X, Mid Y, Layer, Rotation; mm, top/bottom).
export function cplFromTscircuit(pnp: string): string {
	const [header, ...lines] = pnp.trim().split("\n")
	const col = Object.fromEntries(csvRow(header).map((h, i) => [h.trim(), i]))
	const rows = lines.filter(Boolean).map((line) => {
		const f = csvRow(line)
		const rot = ((Number(f[col.Rotation]) % 360) + 360) % 360
		return `${f[col.Designator]},${+Number(f[col["Mid X"]]).toFixed(4)}mm,${+Number(f[col["Mid Y"]]).toFixed(4)}mm,${/^bottom$/i.test(f[col.Layer]) ? "Bottom" : "Top"},${+rot.toFixed(2)}`
	})
	return ["Designator,Mid X,Mid Y,Layer,Rotation", ...rows].join("\n") + "\n"
}

// Without KiCad: the fab files from tscircuit's own export of the built board (its circuit.json), the paste made
// KiCad's (fullPadPaste). The BOM is ours, from the contract, as with KiCad.
export async function exportFabWithTscircuit(env: Env, board: BoardArtifact, s: ContractSnapshot, outDir: string): Promise<FabPackage> {
	const circuitPath = join(board.dir, "dist", "board", "circuit.json")
	if (!env.tsci || !existsSync(circuitPath)) throw new Error("no KiCad, and no tscircuit export to fall back on (tsci or the board's circuit.json missing)")
	const work = mkdtempSync(join(tmpdir(), "bringup-fab-"))
	try {
		writeFileSync(join(work, "board.circuit.json"), JSON.stringify(fullPadPaste(JSON.parse(readFileSync(circuitPath, "utf8")))))
		const r = await run(env.tsci, ["export", "board.circuit.json", "-f", "gerbers", "-o", "fab.zip"], { cwd: work, timeoutMs: TIMEOUT_MS, env: { PATH: toolPath(env) } })
		if (r.code !== 0 || !existsSync(join(work, "fab.zip"))) throw new Error(`tsci export gerbers failed (exit ${r.code}): ${tail(r.stderr || r.stdout, 10)}`)
		const entries = zipEntries(readFileSync(join(work, "fab.zip")))
		const pnp = entries.find((e) => e.name.endsWith("pick_and_place.csv"))
		const gerberFiles = entries.filter((e) => !e.name.endsWith(".csv")).sort((x, y) => x.name.localeCompare(y.name))
		const dir = join(outDir, "fab")
		rmSync(dir, { recursive: true, force: true })
		mkdirSync(dir, { recursive: true })
		const parts = boardParts(s)
		const pkg: FabPackage = { dir, gerbersZip: join(dir, "gerbers.zip"), bom: join(dir, "bom.csv"), cpl: join(dir, "cpl.csv"), readme: join(dir, "README.txt") }
		writeFileSync(pkg.gerbersZip, zipStore(gerberFiles))
		writeFileSync(pkg.bom, bomCsv(parts))
		const cpl = pnp ? cplFromTscircuit(pnp.data.toString("utf8")) : "Designator,Mid X,Mid Y,Layer,Rotation\n"
		writeFileSync(pkg.cpl, cpl)
		writeFileSync(pkg.readme, readme(board, s, parts, cpl).replace("(from KiCad's position export, mm)", "(from tscircuit's pick-and-place export, mm; KiCad wasn't installed)"))
		return pkg
	} finally {
		rmSync(work, { recursive: true, force: true })
	}
}

// Writes <outDir>/fab/ with gerbers.zip, bom.csv, cpl.csv and README.txt: from KiCad's export, or without KiCad from
// tscircuit's (exportFabWithTscircuit). Throws when neither can export.
export async function exportFab(env: Env, board: BoardArtifact, s: ContractSnapshot, outDir: string): Promise<FabPackage> {
	if (!env.kicad) return exportFabWithTscircuit(env, board, s, outDir)
	const work = mkdtempSync(join(tmpdir(), "bringup-fab-"))
	try {
		copyFileSync(board.pcbPath, join(work, "board.kicad_pcb"))
		mkdirSync(join(work, "gerbers"))
		const steps = [
			["pcb", "export", "gerbers", "-o", "gerbers/", "--layers", layersOf(join(work, "board.kicad_pcb")).join(","), "board.kicad_pcb"],
			["pcb", "export", "drill", "-o", "gerbers/", "--format", "excellon", "board.kicad_pcb"],
			["pcb", "export", "pos", "-o", "pos.csv", "--format", "csv", "--units", "mm", "board.kicad_pcb"],
		]
		for (const args of steps) {
			const r = await kicadCli(env, args, work, TIMEOUT_MS)
			if (r.code !== 0) throw new Error(`kicad-cli ${args.slice(0, 3).join(" ")} failed (exit ${r.code}): ${tail(r.stderr || r.stdout, 10)}`)
		}

		const dir = join(outDir, "fab")
		rmSync(dir, { recursive: true, force: true })
		mkdirSync(dir, { recursive: true })
		const gerberFiles = readdirSync(join(work, "gerbers")).sort().map((name) => ({ name, data: readFileSync(join(work, "gerbers", name)) }))
		const parts = boardParts(s)
		const pkg: FabPackage = { dir, gerbersZip: join(dir, "gerbers.zip"), bom: join(dir, "bom.csv"), cpl: join(dir, "cpl.csv"), readme: join(dir, "README.txt") }
		writeFileSync(pkg.gerbersZip, zipStore(gerberFiles))
		writeFileSync(pkg.bom, bomCsv(parts))
		const cpl = cplCsv(readFileSync(join(work, "pos.csv"), "utf8"))
		writeFileSync(pkg.cpl, cpl)
		writeFileSync(pkg.readme, readme(board, s, parts, cpl))
		return pkg
	} finally {
		rmSync(work, { recursive: true, force: true })
	}
}
