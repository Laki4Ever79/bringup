import { armInputNet, armRails, withArmRails } from "../contract/arm-rails.ts"
import { armInputTvs } from "../arm/tvs.ts"
import { inside, planeRegions, type PlaneRegion, type RailPads } from "./plane-regions.ts"
import { ROUTE } from "../tools/freerouting.ts"
import { chipEntry, chipSupport as catalogChipSupport, type ChipCtx, type ChipJob, type Spec as ChipSpec } from "./chip-support.ts"
import { readFileSync } from "node:fs"
import { num } from "./emit.ts"
import { PART_REF, PIN_NAME } from "../contract/names.ts"
import { SIGNAL_PATTERN } from "../contract/types.ts"
import { canName, canSignals } from "../contract/links.ts"
import { isEncoderPlug, isMotorPlug } from "../mechanics/refs.ts"
import type { Connector, ContractSnapshot, Part } from "../contract/types.ts"
import { chipCrystal, chipPadLabels, chipPinLabels, chipPowerPins, chipSupport, type ChipCrystal } from "../mcu/board.ts"
import { mcuPinName } from "../mcu/pins.ts"
import { loadProfiles, profileForPart, type McuProfile } from "../mcu/profile.ts"
import { brickPick, repoMechCatalog, supplyOf, sustainedA } from "../mechanics/catalog.ts"
import { brickRail, cncMotors, switchedRail, stepperDriverCtx, spindleDriverCtx, heaterDriverCtx, fanSwitchCtx, estopSwitchCtx, heaterSupplySwitchCtx, heaterEnableCtx, heaterInterlockCtx, hasBedFuse, BED_P_NET, fixedCtx, motorSupplyRail, VMOT_SW_NET, hasEstopSwitch, HEATERS, heaterSupplyRail, hasHeaterSupplySwitch, isBrickJack } from "../cnc/board.ts"
import { clearSilk } from "./silk-clear.ts"

interface CatalogEntry {
	ref?: string
	role: string
	mpn: string
	lcsc: string | null
	footprint: string
	pins: string[]
	bootPin?: string
	// The strapping pin that must read high at reset for download boot (the ESP32-C3's GPIO8).
	downloadPin?: string
	// A strapping pin its maker says to pull up although it selects nothing (the ESP32-C3's GPIO2: "recommended to pull this
	// pin up due to glitches"; floating by default), and where that's written.
	strapPullUp?: string
	strapPullUpSource?: string
	// The GPIOs that can wake the chip from deep sleep, and its strapping pins (read at reset).
	wakeGpios?: number[]
	strapGpios?: number[]
	// Its body (L, W, H mm, from its datasheet), and a rule for the board under it: "no copper under body" (the SHT40's).
	body?: [number, number, number]
	keepout?: "no copper under body"
}
// A part with no copper allowed under its body but its own pads (its catalog entry's keepout, from its datasheet): the
// body's length and width, else null. The board build's via fix-ups keep vias out of it (via-edge.ts); Freerouting's
// keepouts and the post-route copper check read the same (lead-2, lead-4, 29 Nov 2026).
export function noCopperUnder(p: Pick<Part, "mpn">): [number, number] | null {
	const c = CATALOG.find((x) => x.mpn === p.mpn)
	return c?.keepout === "no copper under body" && c.body ? [c.body[0], c.body[1]] : null
}

const CATALOG: CatalogEntry[] = JSON.parse(readFileSync(new URL("../../catalog/parts.json", import.meta.url), "utf8"))

const CONNECTOR_FOOTPRINT: Record<Connector["kind"], string> = {
	"usb-c": "usbcmidmount",
	header: "pinrow4",
	button: "ts1086s",
}

// Centre of the footprint, measured in from the board edge. Verified for usbcmidmount on the left edge.
const CONNECTOR_INSET_MM = 6

// Rotation that turns the connector mouth outwards. Only the left edge has been built and checked.
const EDGE_ROTATION: Record<Connector["edge"], number> = { left: -90, right: 90, bottom: 0, top: 180 }

const q = (s: string) => JSON.stringify(s)
// A JSX attribute's value (S37 review I1). JSX string attributes have no escapes (and decode & entities), so a quote in a
// contract value would end the attribute. Only text of a fixed, quote-free character set (letters, digits, space and
// _ . - + / > : , # ( ) %) is written as a quoted attribute, as every catalog and generated name is; anything else is
// written as an expression, {"…"}, where JSON.stringify's escapes are JavaScript's. JSX_PLAIN is an allowlist,
// anchored at both ends, so it holds only when the whole value is made of these characters. The > is there because every
// trace's ends are tscircuit port selectors (".U1 > .GPIO8": every fixture's board); inside a quoted attribute it is
// plain text (only the quote ends one).
export const JSX_PLAIN = /^[A-Za-z0-9 _.+\/>:,#()%-]*$/
export const jsxAttr = (s: string) => {
	const t = String(s)
	return JSX_PLAIN.test(t) ? `"${t}"` : `{${JSON.stringify(t)}}`
}

// A vetted catalog footprint wins over whatever the contract says, so placeholders like "module" still build.
// An MCU with a profile and no catalog entry takes its package's footprint from the profile.
// The makers' own land patterns for tscircuit's generic package strings (C-class footprint check, 1 Dec 2026;
// ops/footprint-audit-2026-12-01/C-CLASS.md): a design recorded with the generic string (a saved contract, a test
// fixture) is drawn with the maker's pads too. Each is tscircuit's own footprint with the maker's numbers:
// - SMA: MDD SS52-SS5200 (Rev 2024A4) suggested pads 1.52 x 1.68 mm, 3.93 mm apart (tscircuit's 2.5 mm pads reached
//   0.45 mm under the body each side);
// - SMB: TWGMC SS52-SS520 and MDD SMBJ (Rev 2025A7) agree: 2.4 x 2.8 mm, 4.6 mm apart (tscircuit's were 0.5 mm narrower);
// - SOD-123: JSCJ BZT52 (Rev 2.1) gives 0.8 x 1.0 mm, 3.24 mm apart (Diodes' DS30086 within 0.09 mm). With it the real
//   CNC board (cnc3-real) once left 8-9 GND pads of the MCU and TMC2209s unjoined on 4 layers, 7-20 mm from any SOD-123:
//   Freerouting's sensitivity, not the land. Fixed on the routing side (2 Dec 2026): every ground pad gets its via to
//   In1 before routing (freeroute.py dsn), and cnc3-real routes 4L at DRC 0/0 with this land;
// - the DRV8833's PowerPAD: TI PWP0016C's exposed metal is 2.46 mm across the rows by 2.31 along (it was turned);
// - the PCA9685's TSSOP-28: NXP SOT361-1's reflow footprint, 1.35 x 0.40 mm pads, centres 5.85 mm apart;
// - ST's LQFP48 and LQFP64: 1.2 x 0.3 mm pads, centres 8.5 / 11.5 mm apart (DS5319 Fig 56, DS10693 Fig 68; KiCad's
//   1.475 mm pads, 0.17 mm further in). An LQFP32 differs per ST datasheet and comes from the part's catalog row.
export const MAKER_LAND: Record<string, string> = {
	sma: "sma_p3.93mm_pl1.52mm_pw1.68mm",
	smb: "smb_p4.6mm_pl2.4mm_pw2.8mm",
	sod123: "sod123_p3.24mm_pl0.8mm_pw1mm",
	"tssop16_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm_thermalpad2.31mmx2.46mm": "tssop16_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm_thermalpad2.46mmx2.31mm",
	"tssop28_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm": "tssop28_w4.5mm_p0.65mm_pl1.35mm_pw0.4mm",
	"lqfp48_w7.05mm_h7.05mm_p0.5mm_pl1.475mm_pw0.3mm": "lqfp48_w7.5mm_h7.5mm_p0.5mm_pl1.2mm_pw0.3mm",
	"lqfp64_w10.05mm_h10.05mm_p0.5mm_pl1.475mm_pw0.3mm": "lqfp64_w10.5mm_h10.5mm_p0.5mm_pl1.2mm_pw0.3mm",
}
export const makerLand = (footprint: string): string => MAKER_LAND[footprint] ?? footprint

export function footprintFor(p: Part): string {
	return makerLand(CATALOG.find((c) => c.mpn === p.mpn)?.footprint ?? (p.role === "mcu" ? chipProfile(p)?.package.footprint : undefined) ?? p.footprint)
}

// The profile of a part that is a bare chip (not a module): its pads are labelled and powered from the profile.
function chipProfile(p: Part | undefined): McuProfile | null {
	if (!p || p.role !== "mcu") return null
	const prof = profileForPart(p)
	return prof?.kind === "chip" && prof.board.supported ? prof : null
}

// A bare chip whose pin parts sit CHIP_GAP_MM off its box: an MCU with a chip profile, or any quad package (the
// TMC2209's QFN28): with the parts' 1.5 mm gap its VCP and 5VOUT capacitors landed 6-8 mm from their pads, past
// tscircuit's 5 mm (CNC mock 8, 26 Nov 2026). And a dual-row IC (soic, tssop): its box is now its real pads + 0.25 mm,
// so with the 1.5 mm gap the DRV8833's VM capacitor sat 5.27 mm from its pad, past 5 (rover 6's fixture, 29 Nov 2026;
// the old box, 7.9 mm across, was smaller than the pads past the toes it stood for).
function bareChip(p: Part): boolean {
	return !!chipProfile(p) || /^(?:qfn|lqfp|tssop|soic)\d/.test(footprintFor(p))
}

function pinLabels(pins: string[]): string {
	return `{{ ${pins.map((name, i) => `pin${i + 1}: ${q(name)}`).join(", ")} }}`
}

// offsetMm runs from the bottom-left corner: along x for top/bottom edges, along y for left/right.
// The board is centred on the origin, as tscircuit places it.
// Footprints that sit differently at an edge: the JST SH link connector's mouth faces its mounting tabs (+y), the
// opposite of the USB-C footprint's, so it turns a half turn more; and its centre is 2.5 mm in, so the mouth meets the
// edge (pads to 2.1 mm from centre, the housing's front a little past them). Seen on the 9 Nov render of the logger
// with a UART link: at the USB-C's 6 mm and rotation, its mouth faced into the board.
// The side-pressed button (TS-1086S) has its key at its -x end: a quarter turn more than the USB-C's -y mouth, and its
// centre 4.45 mm in (the 6.10 mm body's half plus the 1.40 mm key), so the key's tip meets the board edge and its pads
// stay 0.8 mm inside.
const EDGE_FIT: Record<string, { insetMm: number; turnDeg: number }> = { jst4_sh: { insetMm: 2.5, turnDeg: 180 }, jst6_sh: { insetMm: 2.5, turnDeg: 180 }, ts1086s: { insetMm: 4.45, turnDeg: 90 } }
const fitOf = (footprint: string) => EDGE_FIT[footprint] ?? { insetMm: CONNECTOR_INSET_MM, turnDeg: 0 }
// A connector's edge, or a worded error when it has none of the four (a contract that skipped its shape check): the
// value is named without converting it, since an object can make even String() throw.
function edgeOf(c: Connector): Connector["edge"] {
	if (typeof c.edge === "string" && Object.hasOwn(EDGE_ROTATION, c.edge)) return c.edge
	const said = (v: unknown) => (typeof v === "string" ? JSON.stringify(v.slice(0, 16)) : `a ${v === null ? "null" : typeof v}`)
	throw new Error(`connector ${said(c.ref)} is on no board edge (${said(c.edge)}); it must be left, right, top or bottom`)
}
const edgeRotation = (c: Connector, footprint: string) => {
	edgeOf(c)
	const turn = fitOf(footprint).turnDeg
	return turn === 0 ? EDGE_ROTATION[c.edge] : ((EDGE_ROTATION[c.edge] + turn + 540) % 360) - 180
}

function connectorPosition(c: Connector, w: number, h: number, footprint = ""): { x: number; y: number } {
	const inset = fitOf(footprint).insetMm
	switch (edgeOf(c)) {
		case "left":
			return { x: -w / 2 + inset, y: -h / 2 + c.offsetMm }
		case "right":
			return { x: w / 2 - inset, y: -h / 2 + c.offsetMm }
		case "bottom":
			return { x: -w / 2 + c.offsetMm, y: -h / 2 + inset }
		case "top":
			return { x: -w / 2 + c.offsetMm, y: h / 2 - inset }
	}
}

const GROUND_PINS = new Set(["GND", "VSS"])
const SUPPLY_PINS = new Set(["3V3", "VDD", "VCC"])
const SUPPLY_RAIL = "3V3"

// usbcmidmount pads by signal. pin1-pin4 are the shell tabs; pin5-pin16 sit at the same positions as the contact
// pads of KiCad's USB_C_Receptacle_HRO_TYPE-C-31-M-12 footprint, left to right: A1/B12 GND, A4/B9 VBUS, B8, A5 CC1,
// B7 D-, A6 D+, A7 D-, B6 D+, A8, B5 CC2, B4/A9 VBUS, B1/A12 GND. The catalog names these pins; codegen maps them.
const USBC_PADS: Record<"GND" | "VBUS" | "CC1" | "CC2" | "DN" | "DP", string[]> = {
	GND: ["pin5", "pin16"], VBUS: ["pin6", "pin15"], CC1: ["pin8"], CC2: ["pin14"], DN: ["pin9", "pin11"], DP: ["pin10", "pin12"],
}
export const USBC_FOOTPRINT = "usbcmidmount"
// Its two plastic locating holes (NPTH ø0.7 mm), from the built KiCad footprint, in tscircuit's frame (y up) at
// rotation 0. tscircuit's autorouter doesn't see them and dropped VBUS vias beside one (the first wake-word board, 4
// hole_clearance errors), so each can get a routing keepout: ø0.7 hole + 0.2 mm hole clearance + the via's own copper
// (0 errors on that board). 0.8 mm, not 0.9: at 0.9 tscircuit refused J1's own VBUS and GND traces 0.095 mm from it,
// so the keepout layout never built (the 45 mm logger with recovery pads, 8 Nov: 2 hole_clearance errors, 0 at 0.8).
const USBC_LOCATING_HOLES: [number, number][] = [[-2.89, 1.055], [2.89, 1.055]]
const USBC_KEEPOUT_RADIUS_MM = 0.8
function usbKeepouts(x: number, y: number, rotationDeg: number): string[] {
	const t = (rotationDeg * Math.PI) / 180
	return USBC_LOCATING_HOLES.map(([lx, ly]) => {
		const kx = +(x + lx * Math.cos(t) - ly * Math.sin(t)).toFixed(3)
		const ky = +(y + lx * Math.sin(t) + ly * Math.cos(t)).toFixed(3)
		// The connector's own pads sit 0.17 mm from the hole: placements are allowed, traces and vias are not.
		return `<keepout shape="circle" radius={${USBC_KEEPOUT_RADIUS_MM}} pcbX={${kx}} pcbY={${ky}} layers={["top", "bottom"]} allowPlacements />`
	})
}

// XKB TS-1187A-B-A-B (LCSC C318884), a 5.1 x 5.1 mm SMD tact switch pressed from the top, from its maker's drawing
// TS-1187A-X-X-X ("P.C.B LAYOUT TOP VIEW"): four 1.0 x 0.75 mm pads, 7.0 / 5.0 mm across their outer / inner edges and
// 4.5 / 3.0 mm down, so centres x ±3.0, y ±1.875. Its pads A-B (top) and C-D (bottom) are joined inside; the switch
// closes between the two pairs, so pin1 (A) is both top pads and pin2 (B) both bottom ones. tscircuit's "pushbutton",
// drawn before, was a 6 mm through-hole switch: an SMD part on THT holes (the footprint audit, 1 Dec 2026).
const BUTTON_FOOTPRINT = "ts1187a"
const BUTTON_PADS = { A: "pin1", B: "pin2" }
// Yuandi TS-1086S-B3 (LCSC C498300), a right-angle SMD tact switch pressed from the side, from its maker's drawing
// TS-1086S-B ("PCB Layout (Pattern Side)"): four 1.5 x 1.4 mm pads, 7.30 / 4.30 mm across their outer / inner edges and
// 4.80 / 2.00 mm down (centres x ±2.9, y ±1.7), and two Ø0.70 mm holes 3.00 mm apart on the centre line for its pegs.
// Its key (2.30 wide) sticks 1.40 mm out of the body's -x end (the drawing's 7.5 overall = 6.10 body + 1.40), so at an
// edge the footprint turns that end outward. Pins 1 and 2 (the -x pair) are joined, as are 3 and 4: pin1 (A) the two -x
// pads, pin2 (B) the two +x pads.
export const SIDE_BUTTON_FOOTPRINT = "ts1086s"
function ts1086sFootprint(): string {
	const pads = ([[1, -2.9, 1.7], [1, -2.9, -1.7], [2, 2.9, 1.7], [2, 2.9, -1.7]] as const).map(([pin, x, y]) => `<smtpad portHints={["pin${pin}"]} pcbX="${x}mm" pcbY="${y}mm" width="1.5mm" height="1.4mm" shape="rect" />`)
	const holes = [1.5, -1.5].map((y) => `<hole pcbX="0mm" pcbY="${y}mm" diameter="0.7mm" />`)
	const outline = [[-3.05, -2], [3.05, -2], [3.05, 2], [-3.05, 2], [-3.05, -2]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${[...pads, ...holes].join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}
function ts1187aFootprint(): string {
	const pads = ([[1, -3, 1.875], [1, 3, 1.875], [2, -3, -1.875], [2, 3, -1.875]] as const).map(([pin, x, y]) => `<smtpad portHints={["pin${pin}"]} pcbX="${x}mm" pcbY="${y}mm" width="1mm" height="0.75mm" shape="rect" />`)
	const outline = [[-2.55, -2.55], [2.55, -2.55], [2.55, 2.55], [-2.55, 2.55], [-2.55, -2.55]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${pads.join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}

// tscircuit rejects net names that start with a digit, so the 3V3 rail is net V3V3.
export function netName(rail: string): string {
	return /^\d/.test(rail) ? `V${rail}` : rail
}

function freeRef(prefix: string, taken: Set<string>): string {
	let n = 1
	while (taken.has(`${prefix}${n}`)) n++
	return `${prefix}${n}`
}

// Passives every board of this kind needs. Each job takes a contract part with the same LCSC number if there is
// one, else codegen adds the part, so the board is complete either way and the BOM lists what is really on it.
interface SupportSpec {
	kind: "resistor" | "capacitor" | "inductor" | "diode"
	value: string
	lcsc: string
	mpn: string
	footprint: string
}
const SUPPORT = {
	// The AP63205 step-down's parts at 5 V (Diodes AP63200/1/3/5 datasheet, Table 3 and Figure 21): L 4.7 uH (Taiyo
	// Yuden NRS4018T4R7MDGJ: 2.0 A saturation, 70 mOhm, its catalog's land pattern), C1 10 uF in, C2 2 x 22 uF out (25 V
	// X5R 0805, JLCPCB basic parts, rated over a 2S-6S pack's input), C3 100 nF BST to SW.
	buckL: { kind: "inductor", value: "4.7uH", lcsc: "C92961", mpn: "NRS4018T4R7MDGJ", footprint: "nrs4018" },
	buckIn: { kind: "capacitor", value: "10uF", lcsc: "C15850", mpn: "CL21A106KAYNNNE", footprint: "0805" },
	buckOut: { kind: "capacitor", value: "22uF", lcsc: "C45783", mpn: "CL21A226MAQNNNE", footprint: "0805" },
	// The SY8205 servo supply's parts (Silergy AN_SY8205 Rev. 0.4, Applications Information): L 4.7 uH with saturation
	// over 5.9 A (TDK SPM6545VT-4R7M-D: 10.9 A, 22 mOhm), Vout = 0.6 x (1 + 22k/3k) = 5.00 V (JLCPCB basic resistors).
	// TDK SPM6545VT-4R7M-D: 4.7 uH, 10.9 A saturation, 22 mOhm, LCSC C1332501 (2,865 in stock, 26 Nov 2026), over the
	// TPS54560's 8.3 A current limit. Before: SPM7054VT-4R7M-D (C2047699), out of stock in cad's arm package (26 Nov 2026).
	servoL: { kind: "inductor", value: "4.7uH", lcsc: "C1332501", mpn: "SPM6545VT-4R7M-D", footprint: "spm6545" },
	fbTop: { kind: "resistor", value: "22k", lcsc: "C25768", mpn: "0402WGF2202TCE", footprint: "0402" },
	fbBottom: { kind: "resistor", value: "3k", lcsc: "C25895", mpn: "0402WGF3001TCE", footprint: "0402" },
	// The arm's brick input (arm task 6, a 19.5 V laptop brick; up to 24 V): 10 uF rated 50 V; the 25 V CL21A106 sits at its rating there and keeps little of
	// its capacitance under that bias. Samsung CL31A106KBHNNNE (LCSC C13585: 10uF 50V X5R 1206).
	buckIn50: { kind: "capacitor", value: "10uF", lcsc: "C13585", mpn: "CL31A106KBHNNNE", footprint: "1206" },
	// The arm rails' 6.0 V divider top: 0.6 V x (1 + 27k/3k) (UNI-ROYAL 0402WGF2702TCE, LCSC C25771).
	fbTop27k: { kind: "resistor", value: "27k", lcsc: "C25771", mpn: "0402WGF2702TCE", footprint: "0402" },
	// The arm's brick input protection (arm task 6, lead decision 25 Nov 2026; armInrush): a TVS across the input, cathode
	// (pad 1, the band) on the brick's net, and a bulk electrolytic whose ESR damps the cable's ringing on a hot plug.
	// MDD SMBJ20A (LCSC C364296): VRWM 20.0 V, VBR 22.2-24.5 V at 1 mA, VC 32.4 V at IPP 18.6 A, 600 W (MDD SMBJ datasheet).
	tvs: { kind: "diode", value: "SMBJ20A", lcsc: "C364296", mpn: "SMBJ20A", footprint: "smb_p4.6mm_pl2.4mm_pw2.8mm" },
	// Panasonic EEEFK1V101P (LCSC C128462): 100 uF 35 V, case F 8 x 10.2 mm, 0.16 ohm at 100 kHz, 600 mA ripple (FK datasheet).
	bulkElec: { kind: "capacitor", value: "100uF", lcsc: "C128462", mpn: "EEEFK1V101P", footprint: "cap_elec_8x10" },
	led: { kind: "resistor", value: "1k", lcsc: "C11702", mpn: "0402WGF1001TCE", footprint: "0402" },
	cc: { kind: "resistor", value: "5.1k", lcsc: "C25905", mpn: "0402WGF5101TCE", footprint: "0402" },
	prog: { kind: "resistor", value: "4.7k", lcsc: "C25900", mpn: "0402WGF4701TCE", footprint: "0402" },
	pullup: { kind: "resistor", value: "10k", lcsc: "C25744", mpn: "0402WGF1002TCE", footprint: "0402" },
	bypass: { kind: "capacitor", value: "1uF", lcsc: "C52923", mpn: "CL05A105KA5NQNC", footprint: "0402" },
	bulk: { kind: "capacitor", value: "10uF", lcsc: "C19702", mpn: "CL10A106KP8NNNC", footprint: "0603" },
	// The ICS-43434's SD pull-down and VDD decoupling (DS-000069 Table 8).
	pulldown: { kind: "resistor", value: "100k", lcsc: "C25741", mpn: "0402WGF1003TCE", footprint: "0402" },
	// An STM32's BOOT0 held low (boot from flash): 10k to GND, ST AN2586 §2.4 / AN4325 §3.
	bootPulldown: { kind: "resistor", value: "10k", lcsc: "C25744", mpn: "0402WGF1002TCE", footprint: "0402" },
	// USB full-speed device D+ pull-up where the chip has none inside (STM32F103: 1.5k to 3V3, RM0008 §23.4).
	usbPullup: { kind: "resistor", value: "1.5k", lcsc: "C25867", mpn: "0402WGF1501TCE", footprint: "0402" },
	// An ESP32 module's EN RC delay: 10 kΩ to 3V3 and 1 µF to GND (ESP32-C3-MINI-1 datasheet, "Peripheral Schematics":
	// "the recommended setting for the RC delay circuit is usually R = 10 kΩ and C = 1 µF").
	enPullup: { kind: "resistor", value: "10k", lcsc: "C25744", mpn: "0402WGF1002TCE", footprint: "0402" },
	enCap: { kind: "capacitor", value: "1uF", lcsc: "C52923", mpn: "CL05A105KA5NQNC", footprint: "0402" },
	decouple: { kind: "capacitor", value: "100nF", lcsc: "C1525", mpn: "CL05B104KO5NNNC", footprint: "0402" },
	canTerm: { kind: "resistor", value: "120", lcsc: "C25079", mpn: "0402WGF1200TCE", footprint: "0402" },
	// The USB-sense divider's top: 68k over the 100k pull-down puts VBUS 4.75–5.25 V at 2.83–3.13 V on the pin, above
	// the ESP32-C3's 2.475 V high threshold (0.75 × VDD) and under its 3.3 V supply. A JLCPCB Extended part.
	senseTop: { kind: "resistor", value: "68k", lcsc: "C36871", mpn: "0402WGF6802TCE", footprint: "0402" },
	// The DRV8833's internal regulator (VINT, 2.2 µF to GND) and charge pump (VCP, 10 nF to VM): TI DRV8833 §7.3
	// "External components" table.
	vint: { kind: "capacitor", value: "2.2uF", lcsc: "C12530", mpn: "CL05A225MQ5NSNC", footprint: "0402" },
	vcp: { kind: "capacitor", value: "10nF", lcsc: "C15195", mpn: "CL05B103KB5NNNC", footprint: "0402" },
	// An STM32F4's core regulator output with one VCAP pin: 4.7 µF ceramic, ESR < 1 Ω (DS10314 Table 16, DS10693
	// Table 18). A JLCPCB Basic part.
	vcap: { kind: "capacitor", value: "4.7uF", lcsc: "C23733", mpn: "CL05A475MP5NRNC", footprint: "0402" },
} satisfies Record<string, SupportSpec>

// Where each support passive's value comes from, for the part card (engineer, 13 Nov 2026: "explanation for each
// individual component as to why it was used"). The same sources as the comments above, as data.
const SUPPORT_SOURCES: Record<keyof typeof SUPPORT, string> = {
	buckL: "the AP63205 step-down's inductor: 4.7 µH at 5 V out (Diodes AP63200/1/3/5 datasheet, Table 3)",
	buckIn: "the AP63205 step-down's input capacitor: 10 µF (Diodes AP63200/1/3/5 datasheet, Table 3)",
	buckOut: "the AP63205 step-down's output capacitors: 2 x 22 µF (Diodes AP63200/1/3/5 datasheet, Table 3)",
	servoL: "the SY8205 servo supply's inductor: 4.7 µH, saturation over 5.9 A at 5 A out (Silergy AN_SY8205, Output inductor L)",
	fbTop: "the SY8205's feedback divider top: Vout = 0.6 V x (1 + 22k/3k) = 5.00 V (Silergy AN_SY8205)",
	fbBottom: "the SY8205's feedback divider bottom: Vout = 0.6 V x (1 + 22k/3k) = 5.00 V (Silergy AN_SY8205)",
	buckIn50: "a brick input's capacitors: 10 uF rated 50 V (the SY8368A asks at least 10 uF at IN; the AP63205's Table 3 10 uF), twice the input's voltage",
	tvs: "the brick input's TVS: SMBJ20A, stand-off 20 V over a 19.5 V brick, breakdown 22.2-24.5 V, so a hot-plug spike is held under the SY8368A's 28 V (armInrush; MDD SMBJ series datasheet)",
	bulkElec: "the brick input's bulk electrolytic: 100 uF 35 V, its ESR (0.16 ohm) damps the ringing of the cable's inductance with the ceramic input capacitors on a hot plug (Panasonic FK series datasheet)",
	fbTop27k: "the SY8368A's feedback divider top for the arm's 6 V rail: Vout = 0.6 V x (1 + 27k/3k) = 6.00 V (Silergy SY8368A Rev. 0.9C)",
	led: "a current-limiting resistor in series with the LED (any LED driven from a GPIO needs one)",
	cc: "USB Type-C: a sink presents 5.1 kΩ (Rd) on CC1 and CC2, or a C-to-C charger supplies no VBUS",
	prog: "the charger's PROG resistor sets its charge current (TP4054 datasheet, PROG table)",
	pullup: "a 10 kΩ pull-up: I2C is open-drain and needs one per line; a pin held high at reset or a driver's enable uses the same",
	bypass: "input decoupling: the regulator's and charger's datasheets ask for at least 1 µF ceramic at the input (RT9080 DS9080-09)",
	bulk: "output and bulk decoupling, 10 µF (RT9080 DS9080-09: at least 1 µF on VOUT; more for the radio's current peaks)",
	pulldown: "the ICS-43434's SD line pulled down, it tristates between frames (DS-000069 Table 8); also the USB-sense divider's bottom",
	bootPulldown: "an STM32's BOOT0 held low, so it boots from flash (ST AN2586 §2.4, AN4325 §3)",
	usbPullup: "USB full-speed device attach: 1.5 kΩ from D+ to 3V3 where the chip has none inside (STM32F103 RM0008 §23.4)",
	enPullup: "Espressif's reset RC on EN: 10 kΩ to 3V3 (ESP32-C3-MINI-1 datasheet, Peripheral Schematics)",
	enCap: "Espressif's reset RC on EN: 1 µF to GND (ESP32-C3-MINI-1 datasheet, Peripheral Schematics)",
	decouple: "100 nF decoupling right at a part's supply pin (its datasheet's recommended circuit)",
	canTerm: "120 Ω across CANH and CANL at each end of a CAN bus, the cable's characteristic impedance (TI SN65HVD230 datasheet SLOS346O, Figure 37 and §11.2.1)",
	senseTop: "the USB-sense divider's top: 68k over 100k puts VBUS at 2.83–3.13 V on the pin, above the ESP32-C3's high threshold and under its supply",
	vint: "the DRV8833's internal regulator capacitor, 2.2 µF (TI DRV8833 §7.3, external components)",
	vcp: "the DRV8833's charge-pump capacitor, 10 nF to VM (TI DRV8833 §7.3, external components)",
	vcap: "the STM32F4's internal core regulator needs 4.7 µF ceramic (ESR < 1 Ω) on its single VCAP_1 pin (DS10314 Table 16, DS10693 Table 18)",
}
// The source for a support passive's value, or null for one built on the fly (a crystal's load capacitors).
export function supportSource(spec: SupportSpec): string | null {
	const key = (Object.keys(SUPPORT) as (keyof typeof SUPPORT)[]).find((k) => SUPPORT[k] === spec)
	return key ? SUPPORT_SOURCES[key] : null
}

type End = { net: string } | { ref: string; pin: string }

export interface Support {
	ref: string
	job: string // what it is for, e.g. "USB-C CC1 (J1.pin8)"
	spec: SupportSpec
	a: End // joined to the part's first pin
	b: End // joined to its second pin
	near: string // placed next to this part
	added: boolean
	pins: [string, string]
	// The decoupling trace bound its chip's catalog entry gives (chip-support.ts), over capBound's default.
	bound?: number
}

export function usbRef(s: ContractSnapshot): string | undefined {
	const { parts = [], connectors = [] } = s.values
	const footprintOfRef = (ref: string, fallback?: string) => {
		const part = parts.find((p) => p.ref === ref)
		return part ? footprintFor(part) : fallback
	}
	return (
		connectors.find((c) => footprintOfRef(c.ref, CONNECTOR_FOOTPRINT[c.kind]) === USBC_FOOTPRINT)?.ref ??
		parts.find((p) => footprintFor(p) === USBC_FOOTPRINT)?.ref
	)
}

// The MCU's boot strapping pin (catalog bootPin, e.g. the ESP32-C3's GPIO9: held low at reset, it boots the ROM
// downloader), when the firmware deep-sleeps. A deep-sleeping ESP32-C3 has its USB off, so without this pin a board can
// only be reflashed while it happens to be awake, and never once a bad image stops it booting (real run 3, 7 Nov).
export function recoveryBootPin(s: ContractSnapshot): { mcu: Part; pin: string; gpio: number } | null {
	const mcu = (s.values.parts ?? []).find((p) => p.role === "mcu")
	const pin = mcu ? CATALOG.find((c) => c.mpn.toUpperCase() === mcu.mpn.toUpperCase())?.bootPin : undefined
	if (!mcu || !pin || !mcu.pins.includes(pin) || !s.values.requirements?.dutyCycle) return null
	return { mcu, pin, gpio: Number(pin.replace(/\D/g, "")) }
}

// The other pin download boot needs: on the ESP32-C3, GPIO9 low enters the ROM downloader only with GPIO8 high (TRM
// v1.4, Table 7.2-1), and GPIO8 floats at reset with no pull-up on the module (catalog notes). Without one, the recovery
// pads could land the chip in SPI download boot or the invalid combination (found researching GPIO2, 9 Nov; datasheet
// reading, not yet tried on a board). The board generator pulls it up (supportParts), so it may carry a signal that
// leaves it high at reset (a button to GND, a UART line), but not one held low: an LED, a pulled-down line.
export function downloadStrap(s: ContractSnapshot): { mcu: Part; pin: string; gpio: number } | null {
	const boot = recoveryBootPin(s) ?? debugBootPin(s)
	const pin = boot ? CATALOG.find((c) => c.mpn.toUpperCase() === boot.mcu.mpn.toUpperCase())?.downloadPin : undefined
	if (!boot || !pin || !boot.mcu.pins.includes(pin)) return null
	return { mcu: boot.mcu, pin, gpio: Number(pin.replace(/\D/g, "")) }
}

// The boot strapping pin the debug footprint's BOOT pin reaches (TC2030 pin 6, debugPinout), on any board with the
// footprint, deep sleep or not: a board whose USB-Serial-JTAG upload stops answering (a bad image, USB pins taken over)
// is reflashed over UART0 by holding it low at reset (ESP32-C3-MINI-1 datasheet v2.2, Table 4-3: GPIO9 0 with GPIO8 1 is
// Joint Download Boot; Figure 9-1 wires IO9 to a "Boot Option" jumper to GND). Until BRI-173 #9 only a deep-sleeping
// design wired it, so the rover's cable had no way into the bootloader. Null without the footprint, or when the pin
// carries a signal other than an I2C line (sharesBootPin): the cable never shares a line with another job.
export function debugBootPin(s: ContractSnapshot): { mcu: Part; pin: string; gpio: number } | null {
	const mcu = (s.values.parts ?? []).find((p) => p.role === "mcu")
	const pin = mcu ? CATALOG.find((c) => c.mpn.toUpperCase() === mcu.mpn.toUpperCase())?.bootPin : undefined
	if (!mcu || !pin || !mcu.pins.includes(pin) || !debugEnabled(s)) return null
	const gpio = Number(pin.replace(/\D/g, ""))
	if ((s.values.pins ?? []).some((p) => p.gpio === gpio && !sharesBootPin(p.signal))) return null
	return { mcu, pin, gpio }
}

// A signal the boot pin can share with the BOOT pad: an I2C line, which the board generator pulls up, so the pin reads
// high at reset and the chip boots normally; shorting the pads only holds the open-drain bus low meanwhile.
export const sharesBootPin = (signal: string) => /^I2C_(SDA|SCL)$/.test(signal)

// USB wake (engineer, 9 Nov 2026, after real run 4's reviewer held the brief's "USB-C for flashing, no special cable"):
// a deep-sleeping board has its USB off, so a divider from VBUS to a deep-sleep wake pin wakes it when a cable is
// plugged in, and the firmware stays awake while VBUS is there; the cable alone then flashes it. The pin is the first
// free wake GPIO that is not a strapping pin (GPIO2 would read low at reset with USB unplugged). requirements.usbWake
// false turns it off. gpio is null when every wake pin is taken (a violation for the architect).
export const USB_SENSE_NET = "USB_SENSE"
export function usbWake(s: ContractSnapshot): { mcu: Part; gpio: number | null; free: number[] } | null {
	const boot = recoveryBootPin(s)
	if (!boot || s.values.requirements?.usbWake === false || !usbRef(s) || !nativeUsbWired(s)) return null
	const entry = CATALOG.find((c) => c.mpn.toUpperCase() === boot.mcu.mpn.toUpperCase())
	const used = new Set((s.values.pins ?? []).map((p) => p.gpio))
	const free = (entry?.wakeGpios ?? []).filter((g) => !(entry?.strapGpios ?? []).includes(g) && boot.mcu.pins.includes(`GPIO${g}`))
	return { mcu: boot.mcu, gpio: free.find((g) => !used.has(g)) ?? null, free }
}

// The MCU's native USB pins, from its profile (an MCU part without one is the ESP32-C3: GPIO19 D+, GPIO18 D-), when the
// part lists both; null for a chip with no USB device.
export function mcuUsbPins(mcu: Part | undefined): { dp: string; dm: string; dpIndex: number; dmIndex: number; pullupOnDp: boolean } | null {
	if (!mcu) return null
	const prof = profileForPart(mcu)
	const usb = prof ? prof.usb : { dp: "GPIO19", dm: "GPIO18" }
	if (!usb || !mcu.pins.includes(usb.dp) || !mcu.pins.includes(usb.dm)) return null
	const idx = (n: string) => prof?.pins.find((x) => x.name === n)?.index ?? Number(n.replace(/\D/g, ""))
	return { dp: usb.dp, dm: usb.dm, dpIndex: idx(usb.dp), dmIndex: idx(usb.dm), pullupOnDp: prof?.usb?.pullupOnDp ?? false }
}

// The ESP32-C3's native USB reaches the connector: GPIO18/19 on the module and not used for anything else.
// Either the generator wires them, or the contract does, D- on GPIO18 and D+ on GPIO19 to the USB-C connector (real
// system run 2: an architect assigned USB_DN/USB_DP itself, and USB wake was dropped as if the pins were taken).
function nativeUsbWired(s: ContractSnapshot): boolean {
	const native = mcuUsbPins((s.values.parts ?? []).find((p) => p.role === "mcu"))
	if (!native) return false
	const usb = usbRef(s)
	const on = (s.values.pins ?? []).filter((p) => p.gpio === native.dmIndex || p.gpio === native.dpIndex)
	return on.every((p) => p.partRef === usb && ((p.gpio === native.dmIndex && p.partPin === "DN") || (p.gpio === native.dpIndex && p.partPin === "DP")))
}

// The pins the MCU's native USB takes on a board with a USB-C port (D+ and D-): never free for another signal, or the
// generator leaves USB unwired (generatedUsb) and the one cable no longer programs the board. Empty without either.
// The USB-UART path of a chip with no native USB that flashes over UART (its profile's programming.method "uart"): the
// console pins the bridge talks to and the boot strap the auto-reset pair pulls, when the parts list has the bridge.
export function usbBridge(s: ContractSnapshot): { bridge: Part; autoReset: Part | null; tx: string; rx: string; boot: string | null } | null {
	const parts = s.values.parts ?? []
	const mcu = parts.find((p) => p.role === "mcu")
	const prof = mcu ? profileForPart(mcu) : null
	const bridge = parts.find((p) => p.role === "usb-uart")
	if (!mcu || !prof || !bridge || prof.usb || prof.programming?.method !== "uart" || !prof.console) return null
	const autoReset = parts.find((p) => p.role === "auto-reset") ?? null
	const boot = autoReset && prof.boot?.pin && mcu.pins.includes(prof.boot.pin) ? prof.boot.pin : null
	return { bridge, autoReset, tx: prof.console.tx, rx: prof.console.rx, boot }
}
export function nativeUsbIndexes(s: ContractSnapshot): number[] {
	const native = mcuUsbPins((s.values.parts ?? []).find((p) => p.role === "mcu"))
	return native && usbRef(s) ? [native.dpIndex, native.dmIndex] : []
}

// The MCU's native USB as the generator wires it to the USB-C port: D+/D- to the connector, when the contract uses
// neither pin for anything else (generatedNets). null when there is no port, no MCU USB, or the pins are taken.
function generatedUsb(s: ContractSnapshot): (NonNullable<ReturnType<typeof mcuUsbPins>> & { mcu: Part }) | null {
	const mcu = (s.values.parts ?? []).find((p) => p.role === "mcu")
	const native = mcuUsbPins(mcu)
	if (!mcu || !native || !usbRef(s)) return null
	if ((s.values.pins ?? []).some((p) => p.gpio === native.dpIndex || p.gpio === native.dmIndex)) return null
	return { ...native, mcu }
}

// A bare chip's crystal (its profile's clock.crystal, chipCrystal) on the board: Y1 beside the OSC_IN pad, pin 1 to
// OSC_IN, pin 3 to OSC_OUT, pins 2 and 4 to GND, a load capacitor from each crystal pin to GND (supportParts).
export interface BoardCrystal extends ChipCrystal {
	ref: string
	mcuRef: string
}
export function boardCrystal(s: ContractSnapshot): BoardCrystal | null {
	const { parts = [], connectors = [] } = s.values
	const mcu = parts.find((p) => p.role === "mcu")
	const chip = chipProfile(mcu)
	const x = chip ? chipCrystal(chip) : null
	if (!mcu || !x || !mcu.pins.includes(x.inPin) || !mcu.pins.includes(x.outPin)) return null
	return { ...x, ref: freeRef("Y", new Set([...parts.map((p) => p.ref), ...connectors.map((c) => c.ref)])), mcuRef: mcu.ref }
}

// SMD3225-4P crystal land pattern, the maker's own: the TAXM8M4RDBCCT2T data sheet's "Suggested Layout" (YXC/雅晶鑫,
// datasheet.lcsc.com for C400090): 1.4 x 1.2 mm pads, 0.8 mm apart across and 0.5 mm apart up (centres ±1.1, ±0.85),
// the same as KiCad's Crystal_SMD_3225-4Pin_3.2x2.5mm; y up, pin 1 bottom-left, counter-clockwise. Pins 1 and 3
// (diagonal) are the crystal, 2 and 4 its lid, to GND.
export const CRYSTAL_FOOTPRINT = "smd3225_4p"
const CRYSTAL_PADS: Record<string, [number, number]> = { pin1: [-1.1, -0.85], pin2: [1.1, -0.85], pin3: [1.1, 0.85], pin4: [-1.1, 0.85] }
function crystalFootprint(): string {
	const pads = Object.entries(CRYSTAL_PADS).map(([pin, [x, y]]) => `<smtpad portHints={["${pin}"]} pcbX="${x}mm" pcbY="${y}mm" width="1.4mm" height="1.2mm" shape="rect" />`)
	const outline = [[-1.6, -1.25], [1.6, -1.25], [1.6, 1.25], [-1.6, 1.25], [-1.6, -1.25]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${pads.join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}

// JST SH side entry (SM04B / SM06B-SRSS-TB), from JST's SH connector catalogue (via datasheet.lcsc.com for C160404,
// "PC board layout and Assembly layout", Side entry type): signal pads 0.6 x 1.55 mm at 1.0 mm pitch, the two solder
// tabs 1.2 x 1.8 mm, 0.7 mm past the last pad, 5.55 mm from the signal pads' back edge to the tabs' front edge (so
// 3.875 mm centre to centre), the housing 0.2 mm in front of the tabs. tscircuit's jst4_sh/jst6_sh are the top-entry
// (BM) pattern, 2.545 mm centre to centre: an SM header's tabs landed 1.3 mm off its pads (the footprint audit, 1 Dec
// 2026). The tabs and the mouth stay where they were (+y, the mouth at the edge, EDGE_FIT); the signal row is further back.
const JST_SH_TAB_Y = 1.22
function jstShSideFootprint(n: number): string {
	const pads: string[] = []
	for (let i = 0; i < n; i++) pads.push(`<smtpad portHints={["pin${i + 1}"]} pcbX="${+(i - (n - 1) / 2).toFixed(3)}mm" pcbY="${+(JST_SH_TAB_Y - 3.875).toFixed(3)}mm" width="0.6mm" height="1.55mm" shape="rect" />`)
	const tabX = (n - 1) / 2 + 0.7 + 0.6
	for (const [k, x] of [[n + 1, -tabX], [n + 2, tabX]] as const) pads.push(`<smtpad portHints={["pin${k}"]} pcbX="${+x.toFixed(3)}mm" pcbY="${JST_SH_TAB_Y}mm" width="1.2mm" height="1.8mm" shape="rect" />`)
	return clearSilk(`{<footprint>${pads.join("")}</footprint>}`)
}

// The context each chip with a catalog support list works in (chip-support.ts ChipCtx): what feeds it, what it makes.
// Each design kind registers how it hands it (the arm's servo rails below; the CNC's stepper drivers, lead-3).
const chipContexts: ((s: ContractSnapshot, part: Part) => ChipCtx | null)[] = []
export const registerChipContext = (f: (s: ContractSnapshot, part: Part) => ChipCtx | null) => void chipContexts.push(f)
const selfContained = (entry: { support?: { a?: string; b?: string; pins?: Record<string, string>; part: unknown }[]; nets?: unknown }, part: Part): boolean =>
	!entry.nets && (entry.support ?? []).length > 0 && (entry.support ?? []).every((e) => typeof e.part === "string" && !e.pins && [e.a, e.b].every((x) => x === "GND" || (!!x && part.pins.includes(x))))
export function chipInstances(s: ContractSnapshot): { part: Part; ctx: ChipCtx; jobs: ChipJob[]; joins: { net: string; ref: string; pin: string }[] }[] {
	return (s.values.parts ?? []).flatMap((part) => {
		const entry = part.mpn ? chipEntry(part.mpn) : undefined
		if (!entry) return []
		// A part whose support only joins its own pins and ground (the AHT20's 100 nF and 10 uF on VDD) needs no design
		// context; before 8 Dec 2026 such a list was silently skipped when no design kind claimed the part (BRI-173 audit:
		// the rover's AHT20 was built without the capacitors its datasheet asks for).
		const ctx = chipContexts.map((f) => f(s, part)).find((c) => c) ?? (selfContained(entry, part) ? {} : null)
		if (!ctx) return []
		return [{ part, ctx, ...catalogChipSupport({ ref: part.ref, pins: part.pins }, entry, ctx, SUPPORT as unknown as Record<string, ChipSpec>) }]
	})
}
// The power tree's step-down (the logic's 5 V): fed by the pack or the brick (packNet), making BUCK_NET at 5 V.
registerChipContext((s, part) => (part.role === "buck" && powerTree(s)?.buck?.ref === part.ref ? { in: packNet(s), out: BUCK_NET, outV: 5 } : null))
// A CNC's stepper drivers: the motor rail, the address straps and the plug nets per motor (src/cnc/board.ts).
registerChipContext(stepperDriverCtx)
// A CNC's spindle gate driver: VCC on the logic 5 V (the power tree's step-down), OE on GND until the e-stop cuts it.
registerChipContext((s, part) => spindleDriverCtx(s, part, BUCK_NET))
// A printer's heater gate drivers (the same buffer, its gate net per heater), its fan switches and thermistor plugs.
registerChipContext((s, part) => heaterDriverCtx(s, part, BUCK_NET))
registerChipContext(fanSwitchCtx)
registerChipContext(fixedCtx("thermistor"))
// A CNC's emergency-stop switch, its enable gate and its limit switches' plugs (gap 7).
registerChipContext(estopSwitchCtx)
registerChipContext(heaterSupplySwitchCtx)
registerChipContext(heaterEnableCtx)
registerChipContext(heaterInterlockCtx)
registerChipContext(fixedCtx("enable-gate"))
registerChipContext(fixedCtx("limit-switch"))
registerChipContext(fixedCtx("current-sense"))
// The USB-UART bridge (the CH340C) and its auto-reset pair (the UMH3N) for a chip that flashes over UART: their nets are
// fixed in their catalog entries (USB_DP/USB_DN, MCU_RXD/MCU_TXD, USB_DTR/USB_RTS, MCU_EN/MCU_BOOT); usbBridge joins the
// MCU and the USB-C to them.
registerChipContext(fixedCtx("usb-uart"))
registerChipContext(fixedCtx("auto-reset"))
// An arm's servo rail chip: fed by the brick's input, making its rail at the arm's rail voltage.
registerChipContext((s, part) => {
	const rail = (armRails(s) ?? []).find((r) => r.supplyRef === part.ref)
	return rail ? { in: armInputNet, out: rail.net, outV: rail.railV } : null
})

export function supportParts(s: ContractSnapshot): Support[] {
	const { parts = [], connectors = [], pins = [], rails = [] } = s.values
	const supply = rails.some((r) => r.name === SUPPLY_RAIL) ? netName(SUPPLY_RAIL) : null
	const charger = parts.find((p) => p.role === "charger")
	const ldo = parts.find((p) => p.role === "ldo")
	const led = parts.find((p) => p.role === "led" && p.pins.includes("K"))
	const usb = usbRef(s)
	const jobs: Omit<Support, "ref" | "added" | "pins">[] = []
	const GND = { net: "GND" }

	if (led) jobs.push({ job: `LED ${led.ref} cathode (${led.ref}.K)`, spec: SUPPORT.led, a: { ref: led.ref, pin: "K" }, b: GND, near: led.ref })
	// A charge LED lights while the charger's open-drain CHRG pulls low, powered from VBUS, so it shows charging even
	// with the MCU asleep and never drains the cell.
	const chargeLed = parts.find((p) => p.role === "charge-led" && p.pins.includes("K"))
	if (chargeLed && charger?.pins.includes("CHRG"))
		jobs.push({ job: `charge LED ${chargeLed.ref} cathode (${chargeLed.ref}.K) to charger CHRG`, spec: SUPPORT.led, a: { ref: chargeLed.ref, pin: "K" }, b: { ref: charger.ref, pin: "CHRG" }, near: chargeLed.ref })
	// A USB-C sink needs 5.1k pull-downs on CC1 and CC2, or a C-to-C charger supplies no VBUS.
	if (usb) for (const cc of ["CC1", "CC2"] as const) jobs.push({ job: `USB-C ${cc} (${usb}.${USBC_PADS[cc][0]})`, spec: SUPPORT.cc, a: { ref: usb, pin: USBC_PADS[cc][0] }, b: GND, near: usb })
	if (charger?.pins.includes("PROG")) jobs.push({ job: `charger PROG (${charger.ref}.PROG), sets the charge current`, spec: SUPPORT.prog, a: { ref: charger.ref, pin: "PROG" }, b: GND, near: charger.ref })
	// One set of pull-ups per bus: on a bus shared with another board, only the board its link names fits them.
	const pullups = !(s.values.links ?? []).some((l) => l.kind === "i2c" && l.i2c && !l.i2c.pullups)
	if (supply && pullups) for (const p of pins.filter((x, i) => pins.findIndex((y) => y.signal === x.signal) === i)) if (/^I2C_(SDA|SCL)$/.test(p.signal)) jobs.push({ job: `${p.signal} pull-up`, spec: SUPPORT.pullup, a: { net: p.signal }, b: { net: supply }, near: p.partRef })
	// An I2S microphone: its SD line pulled down (it tristates between frames) and VDD decoupled right at the part.
	for (const mic of parts.filter((p) => p.role === "microphone")) {
		const sd = pins.find((p) => p.partRef === mic.ref && p.partPin === "SD")
		if (sd) jobs.push({ job: `${sd.signal} pull-down (${mic.ref}.SD tristates between frames)`, spec: SUPPORT.pulldown, a: { net: sd.signal }, b: GND, near: mic.ref })
		if (supply && mic.pins.includes("VDD")) jobs.push({ job: `decoupling on ${mic.ref}.VDD`, spec: SUPPORT.decouple, a: { net: supply }, b: GND, near: mic.ref })
	}
	// A pull-cord start plug (role start): START pulled up, so it reads high once the cord's loop to GND is pulled out.
	const start = parts.find((p) => p.role === "start")
	const startPin = start ? pins.find((p) => p.partRef === start.ref && p.partPin === "START") : undefined
	if (supply && startPin) jobs.push({ job: `${startPin.signal} pull-up (${start!.ref}: high once the start cord is pulled)`, spec: SUPPORT.pullup, a: { net: startPin.signal }, b: { net: supply }, near: start!.ref })
	for (const driver of motorDrivers(parts)) {
		const vm = motorSupplyNet(parts)
		if (driver.pins.includes("VM")) {
			jobs.push({ job: `${driver.ref}.VM bulk (the motors' supply)`, spec: SUPPORT.bulk, a: { net: vm }, b: GND, near: driver.ref })
			jobs.push({ job: `${driver.ref}.VM decoupling`, spec: SUPPORT.decouple, a: { net: vm }, b: GND, near: driver.ref })
		}
		if (driver.pins.includes("VINT")) jobs.push({ job: `${driver.ref}.VINT (internal regulator) to GND`, spec: SUPPORT.vint, a: { ref: driver.ref, pin: "VINT" }, b: GND, near: driver.ref })
		// VCP to the driver's own VM pin, as TI draws it: to the VM net, tscircuit joined the far end 9.8 mm away, past
		// the 5 mm bound (the rover at 33×42 mm, 14 Nov 2026).
		if (driver.pins.includes("VCP")) jobs.push({ job: `${driver.ref}.VCP (charge pump) to VM`, spec: SUPPORT.vcp, a: { ref: driver.ref, pin: "VCP" }, b: driver.pins.includes("VM") ? { ref: driver.ref, pin: "VM" } : { net: vm }, near: driver.ref })
		if (supply && driver.pins.includes("nSLEEP")) jobs.push({ job: `${driver.ref}.nSLEEP pull-up (the driver awake)`, spec: SUPPORT.pullup, a: { ref: driver.ref, pin: "nSLEEP" }, b: { net: supply }, near: driver.ref })
	}
	// The PCA9685: 100 nF at its VDD. The servo supply's EN: 10 kΩ to GND, so the module's own 100 kΩ pull-up to VIN can't
	// hold it on once the emergency stop opens (EN at about 0.76 V from a full 2S pack, under its 1.2 V threshold).
	const pwmPart = parts.find((p) => p.role === "pwm-driver")
	if (pwmPart && supply) jobs.push({ job: `decoupling on ${pwmPart.ref}.VDD`, spec: SUPPORT.decouple, a: { net: supply }, b: GND, near: pwmPart.ref })
	// The IMU: 100 nF on VDD and on VDDIO (ST DocID030071 Rev 3, Table 2 note 1).
	const imuPart = parts.find((p) => p.role === "imu")
	if (imuPart && supply) for (const pin of ["VDD", "VDDIO"]) if (imuPart.pins.includes(pin)) jobs.push({ job: `decoupling on ${imuPart.ref}.${pin}`, spec: SUPPORT.decouple, a: { ref: imuPart.ref, pin }, b: GND, near: imuPart.ref })
	// An arm (values.arm) has a servo supply per rail (armRails) and no emergency stop: its rails are built below.
	const servoSupply = s.values.arm ? undefined : parts.find((p) => p.role === "servo-supply")
	const brick = machineInput(s)
	if (brick) {
		// The TVS picked for the brick (tvs.ts: the smallest stand-off over its maximum output); SMBJ20A when none covers it,
		// the check (inrush.ts) says so. An arm's and a CNC's brick alike.
		const { jack, net: inNet } = brick
		const t = armInputTvs(s.values.arm ? s.values.arm.input : { volts: brick.volts })
		const tvs: SupportSpec = t ? { kind: "diode", value: t.mpn, lcsc: t.lcsc, mpn: t.mpn, footprint: "smb_p4.6mm_pl2.4mm_pw2.8mm" } : SUPPORT.tvs
		jobs.push({ job: `${inNet} TVS (${jack.ref}: a hot-plugged brick's spike under the rail chips' maximum)`, spec: tvs, a: { net: inNet }, b: GND, near: jack.ref })
		jobs.push({ job: `${inNet} bulk electrolytic (${jack.ref}: damps the cable's ringing)`, spec: SUPPORT.bulkElec, a: { net: inNet }, b: GND, near: jack.ref })
	}
	for (const rail of armRails(s) ?? []) {
		const near = rail.supplyRef
		const railChipPart = parts.find((p) => p.ref === near)
		// A chip whose catalog entry lists its parts brings them itself (chipInstances, below); this is the SY8368A's.
		if (!railChipPart || (railChipPart.mpn && chipEntry(railChipPart.mpn))) continue
		const [sw, fb] = [`${rail.net}_SW`, `${rail.net}_FB`]
		for (const k of [1, 2]) jobs.push({ job: `${near} input capacitor ${k} of 2 (IN, ${armInputNet}, at least 10 uF)`, spec: SUPPORT.buckIn50, a: { net: armInputNet }, b: GND, near })
		jobs.push({ job: `${near} inductor (LX to ${rail.net})`, spec: SUPPORT.servoL, a: { net: sw }, b: { net: rail.net }, near })
		for (let k = 1; k <= 5; k++) jobs.push({ job: `${near} output capacitor ${k} of 5 (${rail.net})`, spec: SUPPORT.buckOut, a: { net: rail.net }, b: GND, near })
		jobs.push({ job: `${near} bootstrap capacitor (BS to LX)`, spec: SUPPORT.decouple, a: { ref: near, pin: "BS" }, b: { net: sw }, near })
		jobs.push({ job: `${near} internal LDO capacitor (VCC)`, spec: SUPPORT.bypass, a: { ref: near, pin: "VCC_INT" }, b: GND, near })
		jobs.push({ job: `${near} feedback divider top (${rail.divider.voutV.toFixed(2)} V)`, spec: rail.divider.r1 === "27k" ? SUPPORT.fbTop27k : SUPPORT.fbTop, a: { net: rail.net }, b: { net: fb }, near })
		jobs.push({ job: `${near} feedback divider bottom`, spec: SUPPORT.fbBottom, a: { net: fb }, b: GND, near })
	}
	// The SY8205 servo supply (a chip: its pins include LX): AN_SY8205's parts beside it.
	if (servoSupply?.pins.includes("LX")) {
		const near = servoSupply.ref
		const vin = parts.some((p) => p.role === "battery") ? "VBAT" : "VBUS"
		for (const k of [1, 2]) jobs.push({ job: `${near} input capacitor ${k} of 2 (PVIN, at least 10 uF)`, spec: SUPPORT.buckIn, a: { net: vin }, b: GND, near })
		jobs.push({ job: `${near} inductor (LX to ${SERVO_5V_NET})`, spec: SUPPORT.servoL, a: { net: SERVO_SW_NET }, b: { net: SERVO_5V_NET }, near })
		// Over 47 uF for the SY8205 (AN_SY8205), 100 uF for the 8 A SY8368A (its characterisation's COUT): 3 or 5 x 22 uF.
		const outs = servoSupply.pins.includes("SS") ? 3 : 5
		for (let k = 1; k <= outs; k++) jobs.push({ job: `${near} output capacitor ${k} of ${outs}`, spec: SUPPORT.buckOut, a: { net: SERVO_5V_NET }, b: GND, near })
		jobs.push({ job: `${near} bootstrap capacitor (BS to LX)`, spec: SUPPORT.decouple, a: { ref: near, pin: "BS" }, b: { net: SERVO_SW_NET }, near })
		jobs.push({ job: `${near} internal LDO capacitor (VCC)`, spec: SUPPORT.bypass, a: { ref: near, pin: "VCC_INT" }, b: GND, near })
		if (servoSupply.pins.includes("SS")) jobs.push({ job: `${near} soft-start capacitor (0.6 ms)`, spec: SUPPORT.vcp, a: { ref: near, pin: "SS" }, b: GND, near })
		jobs.push({ job: `${near} feedback divider top (5.00 V)`, spec: SUPPORT.fbTop, a: { net: SERVO_5V_NET }, b: { net: SERVO_FB_NET }, near })
		jobs.push({ job: `${near} feedback divider bottom`, spec: SUPPORT.fbBottom, a: { net: SERVO_FB_NET }, b: GND, near })
	}
	if (servoSupply?.pins.includes("EN")) jobs.push({ job: `${servoSupply.ref}.EN pull-down (the servos off when the emergency stop opens)`, spec: SUPPORT.pullup, a: { ref: servoSupply.ref, pin: "EN" }, b: GND, near: servoSupply.ref })
	// A CAN transceiver: 100 nF at its VCC, and 120 Ω across the bus at a bus end (links' can.terminate).
	const can = parts.find((p) => p.role === "can-transceiver")
	if (can && supply) jobs.push({ job: `decoupling on ${can.ref}.VCC`, spec: SUPPORT.decouple, a: { net: supply }, b: GND, near: can.ref })
	for (const l of (s.values.links ?? []).filter((x) => x.kind === "can" && x.can?.terminate))
		if (can) jobs.push({ job: `${canName(l)} CAN termination, 120 Ω across CANH and CANL (this board is a bus end)`, spec: SUPPORT.canTerm, a: { net: canSignals(l).h }, b: { net: canSignals(l).l }, near: can.ref })
	if (charger) jobs.push({ job: "decoupling on VBUS (charger input)", spec: SUPPORT.bypass, a: { net: "VBUS" }, b: GND, near: charger.ref })
	const ldoInNet = ldoInputNet(s)
	if (ldo) jobs.push({ job: `decoupling on ${ldoInNet} (LDO input)`, spec: SUPPORT.bypass, a: { net: ldoInNet }, b: GND, near: ldo.ref })
	if (ldo && supply) jobs.push({ job: `decoupling on ${supply} (LDO output)`, spec: SUPPORT.bulk, a: { net: supply }, b: GND, near: ldo.ref })
	// The AP63205 step-down (a chip: its pins include SW): Table 3's parts at 5 V, beside it.
	const buckIc = powerTree(s)?.buck
	// A step-down whose catalog entry lists its parts brings them itself (chipInstances); this is the AP63205's.
	if (buckIc?.pins.includes("SW") && !(buckIc.mpn && chipEntry(buckIc.mpn))) {
		const near = buckIc.ref
		jobs.push({ job: `${buckIc.ref} input capacitor (${packNet(s)})`, spec: machineInput(s) ? SUPPORT.buckIn50 : SUPPORT.buckIn, a: { net: packNet(s) }, b: GND, near })
		jobs.push({ job: `${buckIc.ref} inductor (SW to ${BUCK_NET})`, spec: SUPPORT.buckL, a: { net: BUCK_SW_NET }, b: { net: BUCK_NET }, near })
		for (const k of [1, 2]) jobs.push({ job: `${buckIc.ref} output capacitor ${k} of 2 (${BUCK_NET})`, spec: SUPPORT.buckOut, a: { net: BUCK_NET }, b: GND, near })
		if (buckIc.pins.includes("BST")) jobs.push({ job: `${buckIc.ref} bootstrap capacitor (BST to SW)`, spec: SUPPORT.decouple, a: { ref: buckIc.ref, pin: "BST" }, b: { net: BUCK_SW_NET }, near })
	}
	// The download-boot strap pulled high (downloadStrap), unless the I2C pull-up above already does it; not on a pin that
	// drives an LED (a violation for the architect: the pull-up would light it in deep sleep).
	const strap = downloadStrap(s)
	if (strap && supply) {
		const on = pins.find((p) => p.gpio === strap.gpio)
		const pulled = on && /^I2C_(SDA|SCL)$/.test(on.signal) && pullups
		const led = on && parts.some((p) => p.ref === on.partRef && (p.role === "led" || p.role === "charge-led"))
		if (!pulled && !led) jobs.push({ job: `${strap.mcu.ref}.${strap.pin} pull-up (download boot needs it high at reset)`, spec: SUPPORT.pullup, a: on ? { net: on.signal } : { ref: strap.mcu.ref, pin: strap.pin }, b: { net: supply }, near: strap.mcu.ref })
	}
	const enMcu = parts.find((p) => p.role === "mcu" && p.pins.includes("EN"))
	if (enMcu && supply) {
		jobs.push({ job: `${enMcu.ref}.EN reset RC, 10k to 3V3 (the chip starts once 3V3 is up)`, spec: SUPPORT.enPullup, a: { net: MCU_EN_NET }, b: { net: supply }, near: enMcu.ref })
		jobs.push({ job: `${enMcu.ref}.EN reset RC, 1uF to GND (a debug cable pulls EN low to reset)`, spec: SUPPORT.enCap, a: { net: MCU_EN_NET }, b: GND, near: enMcu.ref })
	}
	// A strap its maker asks to be pulled up (catalog strapPullUp: the ESP32-C3's GPIO2, BRI-173 audit, 8 Dec 2026): on
	// the pin's net if the design uses it, else on the pin; not on a pin that drives an LED, as for the download strap.
	// After the EN RC: jobs take the contract's passives in order, so the design's own 10k stays the EN resistor.
	for (const mcu of parts.filter((p) => p.role === "mcu")) {
		const sp = CATALOG.find((c) => c.mpn.toUpperCase() === mcu.mpn.toUpperCase())?.strapPullUp
		if (!sp || !supply || !mcu.pins.includes(sp)) continue
		const on = pins.find((p) => p.gpio === Number(sp.replace(/\D/g, "")))
		if (on && parts.some((p) => p.ref === on.partRef && (p.role === "led" || p.role === "charge-led"))) continue
		if (on && /^I2C_(SDA|SCL)$/.test(on.signal) && pullups) continue
		jobs.push({ job: `${mcu.ref}.${sp} pull-up (a strapping pin; its maker asks for it pulled up against glitches)`, spec: SUPPORT.pullup, a: on ? { net: on.signal } : { ref: mcu.ref, pin: sp }, b: { net: supply }, near: mcu.ref })
	}
	const wake = usbWake(s)
	if (wake?.gpio != null) {
		jobs.push({ job: `USB-sense divider top, VBUS to ${wake.mcu.ref}.GPIO${wake.gpio} (wakes it when USB is plugged in)`, spec: SUPPORT.senseTop, a: { net: "VBUS" }, b: { net: USB_SENSE_NET }, near: wake.mcu.ref })
		jobs.push({ job: `USB-sense divider bottom (${USB_SENSE_NET} low with USB unplugged)`, spec: SUPPORT.pulldown, a: { net: USB_SENSE_NET }, b: GND, near: wake.mcu.ref })
	}

	// What the chip itself needs (its profile's support list): decoupling per supply pad, the reset pin's capacitor, a
	// boot pin pull-down. Modules bring their own.
	const mcuPart = parts.find((p) => p.role === "mcu")
	const chip = chipProfile(mcuPart)
	if (chip && mcuPart && supply)
		for (const j of chipSupport(chip, mcuPart.ref, supply)) jobs.push({ job: `${mcuPart.ref} ${j.job}`, spec: SUPPORT[j.spec], a: j.a, b: j.b, near: mcuPart.ref })
	// A chip without its own D+ pull-up (the STM32F103) gets 1.5k from D+ to the rail when its USB reaches the port.
	const usbData = generatedUsb(s)
	if (chip && usbData?.pullupOnDp && supply)
		jobs.push({ job: `${usbData.mcu.ref}.${usbData.dp} USB D+ pull-up (full-speed device attach)`, spec: SUPPORT.usbPullup, a: { ref: usbData.mcu.ref, pin: usbData.dp }, b: { net: supply }, near: usbData.mcu.ref })
	// The crystal's load capacitors, one per crystal pin (chipCrystal has the values).
	const xtal = boardCrystal(s)
	if (xtal) {
		const spec: SupportSpec = { kind: "capacitor", value: xtal.loadCap.value, lcsc: xtal.loadCap.lcsc, mpn: xtal.loadCap.mpn, footprint: "0402" }
		for (const [pin, side] of [["pin1", xtal.inPin], ["pin3", xtal.outPin]] as const)
			jobs.push({ job: `${xtal.ref} load capacitor (${xtal.ref}.${pin}, ${side})`, spec, a: { ref: xtal.ref, pin }, b: GND, near: xtal.ref })
	}

	// A capacitor on a part's pin ends its ground side on that part's own GND pin when it has one, as the datasheets draw
	// it (TI DRV8833 §9.2: VINT's 2.2 µF to its GND): to the GND net, tscircuit reached ground wherever it chose, 25 mm
	// away on the 50×29 mm rover (no ground pour), past the 5 mm bound that counts the ground return too (15 Nov 2026).
	// Capacitors only: the USB-C connector's CC resistors end on GND too, and tscircuit's connector has no GND port.
	for (const j of jobs) {
		if (j.spec.kind !== "capacitor" || !("ref" in j.a) || !("net" in j.b) || j.b.net !== "GND") continue
		const owner = parts.find((p) => p.ref === (j.a as { ref: string }).ref)
		if (owner?.pins.includes("GND")) j.b = { ref: owner.ref, pin: "GND" }
	}

	// Chips whose catalog entry lists their support parts (chip-support.ts), in the context the design gives them.
	for (const c of chipInstances(s)) {
		for (const j of c.jobs) {
			if (j.pins) throw new Error(`chip support: ${j.job} is a multi-pin part, which the board generator doesn't place yet`)
			jobs.push({ job: j.job, spec: j.spec as SupportSpec, a: j.a!, b: j.b!, near: j.near, ...(j.bound !== undefined ? { bound: j.bound } : {}) })
		}
	}

	const claimed = new Set<string>()
	const taken = new Set([...parts.map((p) => p.ref), ...connectors.map((c) => c.ref)])
	const tree = powerTree(s)
	const treeRefs = new Set(tree ? [tree.battery.ref, tree.usb.ref, ...(tree.buck ? [tree.buck.ref] : [])] : [])
	return jobs.map((j) => {
		// A passive the contract already lists stands in for the generated one it duplicates: same kind and the same part,
		// by its LCSC number or its maker's part number (an agent's CL05A105KA5NQNC under another LCSC number, or none,
		// was left wired to nothing beside the generator's own: cad's arm run C4, 26 Nov 2026). One with nets of its own,
		// or one a contract pin ends on, is the agents' wiring, not a duplicate, whichever number matches: the CNC's UART TX
		// resistor (1 kΩ, the LED resistor's C11702; its pin2 on @STEPPER_UART, STEPPER_UART_TX on its pin1) stood in for
		// a missing LED resistor and put its pin2 on GND, a short (gap 2 parts probe, 27 Nov 2026).
		// The power tree's diodes are wired by code (powerTree), not by nets: the printer's fan flybacks (the same B5819W)
		// stood in for its VIN_OR diodes and put each fan's drain on VIN_OR (lead-4, printer gap 7, 2 Dec 2026).
		const wired = (p: Part) => Boolean(p.nets && Object.keys(p.nets).length) || (s.values.pins ?? []).some((x) => x.partRef === p.ref) || treeRefs.has(p.ref)
		const own = parts.find((p) => p.role === j.spec.kind && !wired(p) && (p.lcsc === j.spec.lcsc || p.mpn === j.spec.mpn) && !claimed.has(p.ref))
		if (own) {
			claimed.add(own.ref)
			return { ...j, ref: own.ref, added: false, pins: [own.pins[0] ?? "pin1", own.pins[1] ?? "pin2"] }
		}
		const ref = freeRef(j.spec.kind === "resistor" ? "R" : j.spec.kind === "inductor" ? "L" : j.spec.kind === "diode" ? "D" : "C", taken)
		taken.add(ref)
		return { ...j, ref, added: true, pins: ["pin1", "pin2"] }
	})
}

// Every part that ends up on the board, for the BOM: the contract's parts and connectors plus the passives
// codegen adds.
export interface BoardPart {
	ref: string
	mpn: string
	lcsc: string | null
	footprint: string
	value: string | null
	added: boolean
}

// What JLCPCB solders for a part: the part itself, or for a plug-in part its holder (catalog holder: the machines' input
// fuse F2, a Littelfuse 0997020.WXN pressed into the Keystone 3568 JLCPCB solders; the fuse is a bought line of its own,
// cnc/parts-list.ts plugIn). Named after the fuse with the holder's C5249699, the board's BOM ordered a holder under the
// fuse's name and the price read took the holder's page for the fuse (lead-3's LCSC read, 10 Dec 2026).
export function solderedAs(p: { mpn: string; lcsc?: string | null }): { mpn: string; lcsc: string | null } {
	const h = (CATALOG.find((c) => c.mpn === p.mpn) as { holder?: { mpn: string; maker?: string; lcsc?: string } } | undefined)?.holder
	return h?.lcsc ? { mpn: `${h.maker ? `${h.maker} ` : ""}${h.mpn}`, lcsc: h.lcsc } : { mpn: p.mpn, lcsc: p.lcsc ?? null }
}
export function boardParts(s: ContractSnapshot): BoardPart[] {
	const { parts = [], connectors = [] } = s.values
	const own = parts.map((p) => ({ ref: p.ref, ...solderedAs(p), footprint: footprintFor(p), value: null, added: false }))
	const bare = connectors
		.filter((c) => !parts.some((p) => p.ref === c.ref))
		.map((c) => ({ ref: c.ref, mpn: "", lcsc: null, footprint: CONNECTOR_FOOTPRINT[c.kind], value: null, added: false }))
	const added = supportParts(s)
		.filter((x) => x.added)
		.map((x) => ({ ref: x.ref, mpn: x.spec.mpn, lcsc: x.spec.lcsc, footprint: x.spec.footprint, value: x.spec.value, added: true }))
	const xtal = boardCrystal(s)
	const crystal = xtal ? [{ ref: xtal.ref, mpn: xtal.crystal.mpn, lcsc: xtal.crystal.lcsc, footprint: CRYSTAL_FOOTPRINT, value: `${xtal.mhz}MHz`, added: true }] : []
	return [...own, ...bare, ...crystal, ...added]
}

// The pad a part's named pin lands on, by the same rule labelsFor gives tscircuit: pins in order (pin1 = the first) for a
// part with no numbering of its own. Null for a module, a chip with its own numbering, the button, USB-C, or a pin it
// doesn't have: then nobody is told a pad number (bringup.md's battery-polarity step, rover-1 walk, 8 Dec 2026).
export function padNumberOf(p: Part, pin: string): number | null {
	const footprint = p.footprint ?? ""
	if (!p.pins.length || footprint === USBC_FOOTPRINT || MODULES[footprint] || footprint === BUTTON_FOOTPRINT) return null
	const chip = chipProfile(p)
	if (chip && footprint === chip.package.footprint) return null
	const i = p.pins.indexOf(pin)
	return i >= 0 && p.pins.indexOf(pin, i + 1) < 0 ? i + 1 : null
}

// pinLabels for a part: the module's datasheet numbering, the button's two sides, or pins in order. USB-C pins are
// named in the catalog but never labelled: codegen addresses its pads directly (USBC_PADS).
function labelsFor(p: Part, footprint: string): string {
	if (p.pins.length === 0 || footprint === USBC_FOOTPRINT) return ""
	const m = MODULES[footprint]
	if (m) return ` pinLabels=${modulePinLabels(m, p.pins)}${moduleGroundJoin(m, p.pins)}`
	const chip = chipProfile(p)
	if (chip && footprint === chip.package.footprint) return ` pinLabels={${JSON.stringify(chipPinLabels(chip))}}`
	if (footprint === BUTTON_FOOTPRINT && p.pins.includes("A") && p.pins.includes("B")) return ` pinLabels={{ pin1: "A", pin2: "B" }}`
	// A thermal pad the pins don't name gets a label (tscircuit makes ports only for labelled pins), so it can be wired: "thermalpad", the footprinter's port hint on that pad, which is how tscircuit ties a pad to a port.
	return ` pinLabels=${pinLabels(thermalPadPin(footprint, p.pins.length) !== null ? [...p.pins, "thermalpad"] : p.pins)}`
}

// ESP32-C3-MINI-1 (datasheet v2.2: Table 3-1 pin definitions, Figure 11-1 recommended land pattern). Origin at the
// module centre, antenna toward +y. The pads are Espressif's own footprint (github.com/espressif/kicad-libraries,
// footprints/Espressif.pretty/ESP32-C3-MINI-1.kicad_mod, CC-BY-SA 4.0 with KiCad's exception for designs; read 8 Dec
// 2026), its y turned to point up: 0.4 x 0.8 mm pads on a 0.8 mm pitch, the side columns at x ±5.9, the bottom row at
// y -7.6, the top (GND) row at y 2.2, 0.7 mm corner pads at (±5.95, 2.25) and (±5.95, -7.65). Until then the pads sat
// 0.3 mm further out, offsets read off the figure (BRI-173).
export const MODULE_FOOTPRINT = "esp32_c3_mini_1"
const MODULE_BODY = { w: 13.2, h: 16.6 }
const MODULE_PAD_AREA_TOP = 2.9 // the top 5.4 mm is the antenna (Espressif's keep-out starts at y 2.9)
const MODULE_PINS: Record<string, number> = {
	GND: 1, "3V3": 3, GPIO2: 5, GPIO3: 6, EN: 8, GPIO0: 12, GPIO1: 13, GPIO10: 16, GPIO4: 18, GPIO5: 19, GPIO6: 20,
	GPIO7: 21, GPIO8: 22, GPIO9: 23, GPIO18: 26, GPIO19: 27, GPIO20: 30, GPIO21: 31,
}
// Every GND pad of Table 3-1 (1, 2, 11, 14, 36-53; 49 is the thermal pad): joined to the labelled one (pad 1). Only pad
// 1 was on GND until BRI-173: the rest, the thermal pad too, were copper on no net.
const MODULE_GROUND = [1, 2, 11, 14, ...Array.from({ length: 18 }, (_, i) => 36 + i)]

export interface ModulePad { pin: number; x: number; y: number; w: number; h: number; paste?: boolean }
// A thermal pad as one copper square with no paste of its own, and the maker's paste windows on it: an n x n grid of
// squares of side `cell` at `pitch` (each one an overlapping pad of the same pin, so it carries paste through every
// export). Espressif draws the copper split too, with vias in the gaps; one square joins the copper whatever the vias,
// and its datasheet warns that too much paste lifts the module off its other pads (C3-MINI-1 v2.2, chapter 9).
function thermalPad(pin: number, x: number, y: number, n: number, cell: number, pitch: number): ModulePad[] {
	const side = +((n - 1) * pitch + cell).toFixed(3)
	const at = (i: number) => +((i - (n - 1) / 2) * pitch).toFixed(3)
	const windows = Array.from({ length: n * n }, (_, k) => ({ pin, x: +(x + at(k % n)).toFixed(3), y: +(y + at(Math.floor(k / n))).toFixed(3), w: cell, h: cell }))
	return [{ pin, x, y, w: side, h: side, paste: false }, ...windows]
}

function modulePads(): ModulePad[] {
	const pads: ModulePad[] = []
	const r = (v: number) => +v.toFixed(3)
	for (let k = 1; k <= 11; k++) pads.push({ pin: k, x: -5.9, y: r(1.3 - 0.8 * (k - 1)), w: 0.8, h: 0.4 }) // left, top down
	for (let k = 12; k <= 24; k++) pads.push({ pin: k, x: r(-4.8 + 0.8 * (k - 12)), y: -7.6, w: 0.4, h: 0.8 }) // bottom, left to right
	for (let k = 25; k <= 35; k++) pads.push({ pin: k, x: 5.9, y: r(-6.7 + 0.8 * (k - 25)), w: 0.8, h: 0.4 }) // right, bottom up
	for (let k = 36; k <= 48; k++) pads.push({ pin: k, x: r(4.8 - 0.8 * (k - 36)), y: 2.2, w: 0.4, h: 0.8 }) // top GND row, right to left
	pads.push(...thermalPad(49, 0, -2.7, 3, 1.45, 1.975)) // 5.4 mm, nine 1.45 mm squares
	for (const [pin, x, y] of [[50, 5.95, 2.25], [51, 5.95, -7.65], [52, -5.95, -7.65], [53, -5.95, 2.25]]) pads.push({ pin, x, y, w: 0.7, h: 0.7 })
	return pads
}

// ESP32-S3-MINI-1 (datasheet v1.7: Table 3-1 pins, Figure 11-1 recommended land pattern). Origin at the module centre,
// antenna toward +y. Espressif's own footprint (kicad-libraries, ESP32-S3-MINI-1.kicad_mod, read 8 Dec 2026) and the
// figure's 7.7 mm agree: the pad field's centre is 7.7 mm above the body's bottom edge, the antenna keep-out from 7.7 mm
// above it to the top. 15 pads a side at 0.85 mm pitch, the side columns 14 mm apart; left 1-15 top down, bottom 16-30
// left to right, right 31-45 bottom up, top 46-60 right to left; corner pads 62 (top left), 63, 64, 65 (top right); pin
// 61 the 4.5 mm thermal pad of nine 1.2 mm squares. Until BRI-173 the field sat 0.75 mm lower (the figure's 5.05 mm, the
// antenna area's height, was read as the top row's distance from the antenna end).
const S3_BODY = { w: 15.4, h: 20.5 }
const S3_FIELD_Y = +(-S3_BODY.h / 2 + 7.7).toFixed(3) // the pad field's centre
function s3Pads(): ModulePad[] {
	const pads: ModulePad[] = []
	const c = S3_FIELD_Y
	const at = (k: number) => +(0.85 * (k - 7)).toFixed(3) // k = 0..14 along a side
	for (let k = 0; k < 15; k++) pads.push({ pin: 1 + k, x: -7, y: +(c - at(k)).toFixed(3), w: 0.8, h: 0.4 }) // left, top down
	for (let k = 0; k < 15; k++) pads.push({ pin: 16 + k, x: at(k), y: +(c - 7).toFixed(3), w: 0.4, h: 0.8 }) // bottom, left to right
	for (let k = 0; k < 15; k++) pads.push({ pin: 31 + k, x: 7, y: +(c + at(k)).toFixed(3), w: 0.8, h: 0.4 }) // right, bottom up
	for (let k = 0; k < 15; k++) pads.push({ pin: 46 + k, x: -at(k), y: +(c + 7).toFixed(3), w: 0.4, h: 0.8 }) // top, right to left
	pads.push(...thermalPad(61, 0, c, 3, 1.2, 1.65)) // 4.5 mm, nine 1.2 mm squares
	for (const [pin, x, y] of [[62, -7, c + 7], [63, -7, c - 7], [64, 7, c - 7], [65, 7, c + 7]]) pads.push({ pin, x, y: +y.toFixed(3), w: 0.8, h: 0.8 })
	return pads
}

// A radio module whose PCB antenna hangs past the board edge: its body, where its pad area ends toward the antenna, its
// pins by datasheet pad number, and its land pattern.
export interface RadioModule {
	footprint: string
	body: { w: number; h: number }
	padAreaTop: number
	pins: Record<string, number>
	pads: () => ModulePad[]
	// The datasheet's other GND pads, joined to the one the GND label names (tscircuit internallyConnectedPins): none
	// where the profile labels each ground pad itself (the WROOM's GND_2...).
	ground: () => number[]
}
// The S3's GND pads, from its profile (Table 3-1: 1, 2, 42, 43, 46-65, 61 the thermal pad).
const s3Ground = (): number[] => (loadProfiles().find((x) => x.id === "esp32-s3-mini-1")?.power.find((x) => x.name === "GND")?.pads ?? []).map(Number)
// The S3's pins by pad, from its profile (catalog/mcu/esp32-s3-mini-1.json, the datasheet's Table 3-1): each GPIO's pad,
// and one pad each for GND, 3V3 and EN.
const s3Pins = (): Record<string, number> => {
	const prof = loadProfiles().find((x) => x.id === "esp32-s3-mini-1")
	if (!prof) return {}
	return Object.fromEntries([...prof.pins.map((x) => [x.name, +x.pads[0]] as const), ...prof.power.map((x) => [x.name, +x.pads[0]] as const)])
}
// ESP32-WROOM-32E (datasheet v2.1: Table 3 pin definitions, Figure 13 recommended land pattern, Figure 10 dimensions).
// Origin at the module centre, antenna toward +y. 18 × 25.5 mm; 38 pads of 1.5 × 0.9 mm at 1.27 mm, each reaching 0.5 mm
// past the module's edge: left 1-14 top down and right 25-38 bottom up (columns 17.5 mm apart, centre to centre, pad 1
// 7.49 mm below the antenna end), bottom 15-24 left to right (11.43 mm end to end); the antenna area is the top 6.19 mm.
// Pad 39 is the 3.7 mm ground pad (nine squares with vias in the figure, one pad here), its offset read off the mirrored
// bottom view: approximate (see catalog/README.md), like the C3's and S3's.
const WROOM_BODY = { w: 18, h: 25.5 }
const WROOM_PAD1_Y = WROOM_BODY.h / 2 - 7.49
function wroomPads(): { pin: number; x: number; y: number; w: number; h: number }[] {
	const pads = []
	for (let k = 0; k < 14; k++) pads.push({ pin: 1 + k, x: -8.75, y: +(WROOM_PAD1_Y - 1.27 * k).toFixed(3), w: 1.5, h: 0.9 }) // left, top down
	for (let k = 0; k < 10; k++) pads.push({ pin: 15 + k, x: +(-5.715 + 1.27 * k).toFixed(3), y: -12.5, w: 0.9, h: 1.5 }) // bottom, left to right
	for (let k = 0; k < 14; k++) pads.push({ pin: 25 + k, x: 8.75, y: +(WROOM_PAD1_Y - 1.27 * (13 - k)).toFixed(3), w: 1.5, h: 0.9 }) // right, bottom up
	pads.push({ pin: 39, x: 0.56, y: -3.4, w: 3.7, h: 3.7 }) // ground pad
	return pads
}
// The WROOM's pins by pad, from its profile (catalog/mcu/esp32-wroom-32e.json): each GPIO's pad (the flash's GPIO6-11
// have none), 3V3 and EN, and its four ground pads as GND, GND_2, GND_3, GND_4 (the catalog entry grounds the last three).
const wroomPins = (): Record<string, number> => {
	const prof = loadProfiles().find((x) => x.id === "esp32-wroom-32e")
	if (!prof) return {}
	const gnd = prof.power.find((x) => x.name === "GND")?.pads ?? []
	return Object.fromEntries([
		...prof.pins.filter((x) => x.pads.length).map((x) => [x.name, +x.pads[0]] as const),
		...prof.power.filter((x) => x.name === "3V3" || x.name === "EN").map((x) => [x.name, +x.pads[0]] as const),
		...gnd.map((pad, i) => [i ? `GND_${i + 1}` : "GND", +pad] as const),
	])
}
export const MODULES: Record<string, RadioModule> = {
	[MODULE_FOOTPRINT]: { footprint: MODULE_FOOTPRINT, body: MODULE_BODY, padAreaTop: MODULE_PAD_AREA_TOP, pins: MODULE_PINS, pads: modulePads, ground: () => MODULE_GROUND },
	esp32_s3_mini_1: { footprint: "esp32_s3_mini_1", body: S3_BODY, padAreaTop: +(S3_FIELD_Y + 7.7).toFixed(2), get pins() { return s3Pins() }, pads: s3Pads, ground: s3Ground },
	esp32_wroom_32e: { footprint: "esp32_wroom_32e", body: WROOM_BODY, padAreaTop: +(WROOM_BODY.h / 2 - 6.19).toFixed(2), get pins() { return wroomPins() }, pads: wroomPads, ground: () => [] },
}
// The radio module a part is, by its footprint; null for any other part.
export function moduleOf(p: Part | undefined): RadioModule | null {
	return p ? MODULES[footprintFor(p)] ?? null : null
}
// How far the antenna reaches past the pad area.
export const antennaOf = (m: RadioModule) => +(m.body.h / 2 - m.padAreaTop).toFixed(3)

function moduleFootprint(m: RadioModule): string {
	const n = (v: number) => `${+v.toFixed(2)}mm`
	const pads = m.pads().map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${n(p.x)}" pcbY="${n(p.y)}" width="${n(p.w)}" height="${n(p.h)}" shape="rect"${p.paste === false ? " noSolderPaste" : ""} />`)
	// Silkscreen on the board only: the antenna hangs past the edge (placeParts), where the fab would cut it away.
	const [hw, hh] = [m.body.w / 2, m.body.h / 2]
	const top = +(m.padAreaTop + MODULE_EDGE_MM - 0.25).toFixed(2)
	const outline = [[-hw, top], [-hw, -hh], [hw, -hh], [hw, top]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${pads.join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}

// ICS-43434 I2S microphone (TDK DS-000069 Rev 1.2, Figure 13 land pattern, Figure 3 pin configuration, Figure 15
// package). Origin at the package centre, the long side along x. Five 0.522 × 0.600 mm pads in two columns 0.822 mm
// apart, rows at +0.9, 0 and -0.9 mm; the GND ring (ø1.625 mm) is centred 1.252 mm past the second column, 1.040 mm in
// from the package's end. Figure 3 turned 90° clockwise to match Figure 13 (both top views) puts VDD, SD, WS down the
// first column and SCK, LR down the second. The ring is a plated ring around the sound hole: the datasheet asks for a
// hole larger than the 0.375 mm port and at least 0.5 mm; 0.6 mm here. Plating runs to the hole's edge, where the
// datasheet's pattern keeps copper 1.025 mm wide clear (tscircuit has no annular SMT pad); the paste stencil keeps
// solder out of it either way.
export const MIC_FOOTPRINT = "ics43434"
export const MIC_BODY = { w: 3.5, h: 2.65 }
// The sound hole, from the package centre at rotation 0.
export const MIC_PORT = { x: 0.71, y: 0, holeMm: 0.6 }
function micFootprint(): string {
	const n = (v: number) => `${+v.toFixed(3)}mm`
	const c1 = MIC_PORT.x - 1.252 - 0.822
	const c2 = MIC_PORT.x - 1.252
	const pads: [number, number, number][] = [[5, c1, 0.9], [6, c1, 0], [1, c1, -0.9], [4, c2, 0.9], [2, c2, -0.9]]
	const smt = pads.map(([pin, x, y]) => `<smtpad portHints={["pin${pin}"]} pcbX="${n(x)}" pcbY="${n(y)}" width="0.522mm" height="0.6mm" shape="rect" />`).join("")
	const ring = `<platedhole portHints={["pin3"]} pcbX="${n(MIC_PORT.x)}" pcbY="${n(MIC_PORT.y)}" holeDiameter="${n(MIC_PORT.holeMm)}" outerDiameter="1.625mm" shape="circle" />`
	const [hw, hh] = [MIC_BODY.w / 2, MIC_BODY.h / 2]
	const outline = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${smt}${ring}<silkscreenpath route={[${outline}]} /></footprint>}`)
}

// LSM6DS3TR-C IMU (ST DocID030071 Rev 3: Figure 1 pin connections, bottom view; Figure 17 LGA-14 2.5x3x0.86 mm).
// Origin at the package centre, x along its 3.0 mm width, y along its 2.5 mm length, top view (the bottom view
// mirrored in x). Pads 0.25 x 0.475 mm on a 0.5 mm pitch, flush with the body's edges: 1-4 down the left side, 5-7
// left to right along the bottom, 8-11 up the right side, 12-14 right to left along the top. The datasheet gives no land
// pattern, so the lands are IPC-7351 nominal from that package drawing: the terminals 0.05 mm wider and 0.1 mm longer
// outward (0.3 x 0.575 mm; ST's LGA soldering guidance is technical note TN0018). 0.2 mm between lands. Checked against
// the drawing 29 Nov 2026.
// Power inductors drawn from their makers' recommended land patterns: two rectangular pads, centred on the body.
//   nrs4018: Taiyo Yuden NR/NRS4018 (catalog, Recommended Land Patterns: A 1.2, B 2.8, C 3.7 mm): 1.2 x 3.7 mm pads,
//            2.8 mm apart, 4 x 4 mm body.
//   spm7054: TDK SPM7054VT-D (data sheet, Recommended land pattern: 3.3 mm tall, 3.1 mm apart, 8.8 mm overall): 2.85 x
//            3.3 mm pads, 7.5 x 7.0 mm body.
export const INDUCTOR_FOOTPRINTS: Record<string, { padW: number; padH: number; cx: number; body: [number, number] }> = {
	nrs4018: { padW: 1.2, padH: 3.7, cx: 2.0, body: [4, 4] },
	spm7054: { padW: 2.85, padH: 3.3, cx: 2.975, body: [7.5, 7.0] },
	// An 8 x 10.2 mm SMD aluminium electrolytic (Panasonic FK case F, EEE-FK1V101P): Panasonic's "Recommended land Pattern
	// dimensions" (AL_landP_e, standard products, size F: a 3.1, b 4.0, c 2.0): 4.0 x 2.0 mm pads 3.1 mm apart, centres
	// 7.1 mm apart; body 8.3 x 8.3 (the FK data sheet's A, B). Pad 1 is + (the chamfered corners and the + mark on its side).
	cap_elec_8x10: { padW: 4.0, padH: 2.0, cx: 3.55, body: [8.3, 8.3] },
	// A 7.1 x 6.6 mm molded power inductor (KOHER MDA7030, the LMR16010's 15 uH): the MDA series data sheet's Land Pattern
	// (8.0 overall, 3.7 apart, 3.4 tall): 2.15 x 3.4 mm pads, centres 5.85 mm apart.
	mda7030: { padW: 2.15, padH: 3.4, cx: 2.925, body: [7.1, 6.6] },
	// TDK SPM6545VT-D (7.0 x 6.5 mm): TDK's data sheet, Recommended Land Pattern (8.2 overall, 3.6 apart, 3.3 tall): 2.3 x
	// 3.3 mm pads, centres 5.9 mm apart.
	spm6545: { padW: 2.3, padH: 3.3, cx: 2.95, body: [7.0, 6.5] },
}
export const INDUCTOR_FOOTPRINT = "nrs4018"
function inductorFootprint(name: string): string {
	const f = INDUCTOR_FOOTPRINTS[name]
	const pads = [1, 2].map((pin, i) => `<smtpad portHints={["pin${pin}"]} pcbX="${i ? f.cx : -f.cx}mm" pcbY="0mm" width="${f.padW}mm" height="${f.padH}mm" shape="rect" />`).join("")
	const [hw, hh] = [f.body[0] / 2 + 0.2, f.body[1] / 2 + 0.2]
	const outline = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]].map(([x, y]) => `{ x: ${+x.toFixed(2)}, y: ${+y.toFixed(2)} }`).join(", ")
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} /></footprint>}`)
}
// Silergy SO8E (AN_SY8205 Rev. 0.4, SO8E Package outline & PCB layout design, Recommended Pad Layout): 0.60 x 1.55 mm
// pads at 1.27 mm pitch, the rows 5.40 mm apart centre to centre; 1-4 down the left, 5-8 up the right (top view); the
// exposed pad 2.55 x 3.20 mm is pin 9 (the chip's GND), so its label can wire it.
// SY8368AQQC QFN3x3-12: polygon pads from Silergy's recommended layout (catalog/footprints/sy8368a.json, its _about).
export const SY8368_FOOTPRINT = "qfn12_sy8368a"
// A pad's centre (its polygon's box) on the SY8368A's land pattern: without it the servo buck's BS and VCC capacitors had
// no pad to sit beside and went 5-11 mm away, past their 5 mm bound (real run 21, 25 Nov 2026).
let sy8368Pads: { pin: number; points: [number, number][] }[] | undefined
function sy8368PadCentre(pin: number): { x: number; y: number } | null {
	sy8368Pads ??= (JSON.parse(readFileSync(new URL("../../catalog/footprints/sy8368a.json", import.meta.url), "utf8")) as { pads: { pin: number; points: [number, number][] }[] }).pads
	const pts = sy8368Pads.find((p) => p.pin === pin)?.points
	if (!pts) return null
	const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])]
	return { x: +((Math.min(...xs) + Math.max(...xs)) / 2).toFixed(3), y: +((Math.min(...ys) + Math.max(...ys)) / 2).toFixed(3) }
}
function sy8368Footprint(): string {
	const f = JSON.parse(readFileSync(new URL("../../catalog/footprints/sy8368a.json", import.meta.url), "utf8")) as { pads: { pin: number; points: [number, number][] }[] }
	const pads = f.pads.map((p) => `<smtpad portHints={["pin${p.pin}"]} shape="polygon" points={[${p.points.map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")}]} />`).join("")
	const outline = [[-1.6, -1.65], [1.6, -1.65], [1.6, 1.65], [-1.6, 1.65], [-1.6, -1.65]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} /><silkscreenpath route={[{ x: -1.9, y: 1.7 }, { x: -1.9, y: 1.4 }]} /></footprint>}`)
}
// Amass XT60PW-M right-angle PCB plug: Amass's product specification (XT60PW-M30, version 2025V0, PCB LAYOUT): the two
// contacts Ø2.90 (+0.10) mm, 7.20 ±0.05 mm apart, drilled in Ø3.8 mm pads (pin 1 "-", pin 2 "+"); the body's two pegs
// 1.90 x 0.80 (+0.10) mm slots, 13.50 ±0.05 mm apart and 6.00 ±0.05 mm behind the contacts, in 2.5 x 1.4 mm pads. Top view, mm.
export const XT60_FOOTPRINT = "xt60pw_m"
function xt60Footprint(): string {
	const pins = [[1, 3.0, -3.6], [2, 3.0, 3.6]].map(([pin, x, y]) => `<platedhole portHints={["pin${pin}"]} pcbX="${x}mm" pcbY="${y}mm" holeDiameter="2.9mm" outerDiameter="3.8mm" shape="circle" />`)
	const pegs = [[3, -3.0, -6.75], [4, -3.0, 6.75]].map(([pin, x, y]) => `<platedhole portHints={["pin${pin}"]} pcbX="${x}mm" pcbY="${y}mm" holeWidth="1.9mm" holeHeight="0.8mm" outerWidth="2.5mm" outerHeight="1.4mm" shape="pill" />`)
	const outline = [[-4.4, -8.2], [4.4, -8.2], [4.4, 8.2], [-4.4, 8.2], [-4.4, -8.2]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${[...pins, ...pegs].join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}
// The brick input jack (the arm, 25 Nov 2026): XunPu DC-091-A250, rated 24 V 8 A, pads from the maker's PCB welding drawing
// (catalog/footprints/dc091a250.json). Pin 1 the centre pin, 2 the switch, 3-6 the sleeve's four shield legs.
export const DC091_FOOTPRINT = "dc091a250"
// The printer's brick input (30 Nov 2026): a Mini-Fit 2x3 header for Mean Well's C6P plug (catalog/footprints/dll5566-6a.json).
// Its placement box (FOOTPRINT_SIZE) covers the real body, 13.8 x 11 mm sitting 0.5 mm off the pin centre (y -5..6): 14.4 x
// 12.4. tscircuit sees only the six pads here (no courtyard in the JSX), 10.6 x 7.7 mm, inside it.
export const MINIFIT6_FOOTPRINT = "dll5566-6a"
// The servos' Pololu D36V50F5 module, mounted off the board (footprint audit, 1 Dec 2026: the 25.4 mm module on 2x6
// holes had been drawn as a 4-pin header): the board carries two KF301 screw terminals, the module's input and its 5 V
// back, and a 1x2 header for EN (catalog/footprints/d36v50_offboard.json).
export const D36V50_OFFBOARD_FOOTPRINT = "d36v50_offboard"
// The printer's heated-bed plug (2 Dec 2026): its 2x2 sibling (catalog/footprints/dll5566-4a.json), two contacts a side for the
// bed's 6.25 A (9 A each). Placement box as the 2x3's: the body 9.6 x 11 mm 0.5 mm off the pin centre, 10.2 x 12.4.
export const MINIFIT4_FOOTPRINT = "dll5566-4a"
// The machine's input fuse holder (BRI-145, 6 Dec 2026): Keystone 3568 for a MINI blade fuse (catalog/footprints/keystone3568.json),
// pins 1-2 one clip (IN), 3-4 the other (OUT). Placement box: the 16.0 x 6.73 mm body plus 0.3 mm a side, 16.6 x 7.4.
export const FUSEHOLDER_MINI_FOOTPRINT = "keystone3568"
export function dc091Footprint(name: string = DC091_FOOTPRINT): string {
	type Pad = { pin: number; shape: string; x: number; y: number; outer?: number; hole?: number; outerW?: number; outerH?: number; holeW?: number; holeH?: number }
	const f = JSON.parse(readFileSync(new URL(`../../catalog/footprints/${name}.json`, import.meta.url), "utf8")) as { pads: Pad[]; holes: { x: number; y: number; d: number }[]; body: { w: number; h: number } }
	const pads = f.pads.map((p) => p.shape === "circle"
		? `<platedhole portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" holeDiameter="${p.hole}mm" outerDiameter="${p.outer}mm" shape="circle" />`
		: `<platedhole portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" holeWidth="${p.holeW}mm" holeHeight="${p.holeH}mm" outerWidth="${p.outerW}mm" outerHeight="${p.outerH}mm" shape="pill" />`)
	const holes = f.holes.map((h) => `<hole pcbX="${h.x}mm" pcbY="${h.y}mm" diameter="${h.d}mm" />`)
	const [w, h] = [f.body.w / 2, f.body.h / 2]
	const outline = [[-w, -h], [w, -h], [w, h], [-w, h], [-w, -h]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${[...pads, ...holes].join("")}<silkscreenpath route={[${outline}]} /></footprint>}`)
}
export const SO8E_FOOTPRINT = "so8e_silergy"
// TI's HSOP-8 PowerPAD (DDA0008B, TPS54560 SLVSBN0C Land Pattern Example): the same 1.55 x 0.6 mm pads at 1.27 mm pitch,
// rows 5.4 mm apart, with a 2.71 x 3.4 mm thermal pad (its solder mask opening): pin 9.
export const DDA_FOOTPRINT = "so8_powerpad_dda"
const SO8_EP: Record<string, [number, number]> = { [SO8E_FOOTPRINT]: [2.55, 3.2], [DDA_FOOTPRINT]: [2.71, 3.4] }
function so8eFootprint(name = SO8E_FOOTPRINT): string {
	const [epW, epH] = SO8_EP[name]
	const pads: string[] = []
	for (let k = 0; k < 4; k++) pads.push(`<smtpad portHints={["pin${1 + k}"]} pcbX="-2.7mm" pcbY="${+(1.905 - 1.27 * k).toFixed(3)}mm" width="1.55mm" height="0.6mm" shape="rect" />`)
	for (let k = 0; k < 4; k++) pads.push(`<smtpad portHints={["pin${5 + k}"]} pcbX="2.7mm" pcbY="${+(-1.905 + 1.27 * k).toFixed(3)}mm" width="1.55mm" height="0.6mm" shape="rect" />`)
	pads.push(`<smtpad portHints={["pin9"]} pcbX="0mm" pcbY="0mm" width="${epW}mm" height="${epH}mm" shape="rect" />`)
	const outline = [[-2, -2.55], [2, -2.55], [2, 2.55], [-2, 2.55], [-2, -2.55]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	return clearSilk(`{<footprint>${pads.join("")}<silkscreenpath route={[${outline}]} /><silkscreenpath route={[{ x: -3.7, y: 2.4 }, { x: -3.7, y: 2.0 }]} /></footprint>}`)
}
// The footprints the generator draws itself (a module's land pattern, or a part tscircuit's string doesn't draw right):
// the land pattern as JSX, or null for a tscircuit footprint string. test/footprint-clearance.test.ts skips these.
export function ownFootprint(footprint: string): string | null {
	return MODULES[footprint] ? moduleFootprint(MODULES[footprint]) : footprint === MIC_FOOTPRINT ? micFootprint() : footprint === IMU_FOOTPRINT ? imuFootprint() : footprint === SHT4X_FOOTPRINT ? sht4xFootprint() : footprint === SHTC3_FOOTPRINT ? shtc3Footprint() : footprint === AHT20_FOOTPRINT ? aht20Footprint() : footprint === SO8_AOS_FOOTPRINT ? so8AosFootprint() : footprint === SOT23_5_FOOTPRINT ? sot23_5Footprint() : footprint === SO8E_FOOTPRINT || footprint === DDA_FOOTPRINT ? so8eFootprint(footprint) : footprint === XT60_FOOTPRINT ? xt60Footprint() : footprint === SY8368_FOOTPRINT ? sy8368Footprint() : footprint === DC091_FOOTPRINT || footprint === MINIFIT6_FOOTPRINT || footprint === D36V50_OFFBOARD_FOOTPRINT || footprint === MINIFIT4_FOOTPRINT || footprint === FUSEHOLDER_MINI_FOOTPRINT ? dc091Footprint(footprint) : footprint === "jst4_sh" ? jstShSideFootprint(4) : footprint === "jst6_sh" ? jstShSideFootprint(6) : footprint === BUTTON_FOOTPRINT ? ts1187aFootprint() : footprint === SIDE_BUTTON_FOOTPRINT ? ts1086sFootprint() : null
}
export const IMU_FOOTPRINT = "lga14_2.5x3"
export const IMU_BODY = { w: 3.0, h: 2.5 }
export function imuLands(): { pin: number; x: number; y: number; w: number; h: number }[] {
	const side = +(IMU_BODY.w / 2 - 0.475 / 2 + 0.05).toFixed(4) // 1.3125
	const row = +(IMU_BODY.h / 2 - 0.475 / 2 + 0.05).toFixed(4) // 1.0625
	const out = []
	for (let k = 0; k < 4; k++) out.push({ pin: 1 + k, x: -side, y: 0.75 - 0.5 * k, w: 0.575, h: 0.3 })
	for (let k = 0; k < 3; k++) out.push({ pin: 5 + k, x: -0.5 + 0.5 * k, y: -row, w: 0.3, h: 0.575 })
	for (let k = 0; k < 4; k++) out.push({ pin: 8 + k, x: side, y: -0.75 + 0.5 * k, w: 0.575, h: 0.3 })
	for (let k = 0; k < 3; k++) out.push({ pin: 12 + k, x: 0.5 - 0.5 * k, y: row, w: 0.3, h: 0.575 })
	return out
}
// Sensirion SHT4x DFN-4 (1.5 x 1.5 mm): its own recommended land pattern (SHT4x datasheet V7.3, section 5.3, Figure 17
// "Recommended land pattern"; pins from Figure 18): 0.5 x 0.3 mm pads, centres 1.4 mm apart across and 0.8 mm along, pin 1
// top left, then counter-clockwise (1 SDA, 2 SCL, 3 VDD, 4 VSS). No copper under the sensor (Figure 17's note: the die pad
// left bare, it would heat-sink the heater). It was on the footprinter's generic dfn4, pads spanning 5.3 mm (29 Nov 2026).
export const SHT4X_FOOTPRINT = "sht4x_dfn4"
const SHT4X_LANDS = [
	{ pin: 1, x: -0.7, y: 0.4 },
	{ pin: 2, x: -0.7, y: -0.4 },
	{ pin: 3, x: 0.7, y: -0.4 },
	{ pin: 4, x: 0.7, y: 0.4 },
]
// "There shall be no copper under the sensor other than at the pin pads" (Figure 17): the catalog part's keepout
// (noCopperUnder), with its 1.5 mm body. On the board it is a KiCad rule area (py/freeroute.py bodies); in the footprint
// it is tscircuit keepouts of the same shape, so tscircuit's router keeps out of it too and its first route passes
// (lead-2, 30 Nov 2026: every rover build broke the rule and went to Freerouting, 105 → 211 s). A keepout over the whole
// body covered the pads' inner ends, so the router couldn't reach them and routed through it (29 Nov 2026).
// How wide a pad's way out from under a body is: a track and its clearance on both sides by the rules the board is
// routed with, and a margin (the rule area's width, freeroute.py escape_width).
export const BODY_ESCAPE_MARGIN_MM = 0.05
export const bodyEscapeMm = (): number => ROUTE.trackMm + 2 * ROUTE.clearanceMm + BODY_ESCAPE_MARGIN_MM
export const BODY_KEEPOUT_PAD_GAP_MM = 0.02
// The edges a pad escapes to (gaps: from the pad to each edge, negative where it crosses it): the nearest, and any other
// nearer than an escape's width. py/freeroute.py escape_sides is the same rule for KiCad's rule area.
export function bodyEscapeSides<K extends string>(gaps: Record<K, number>, escape: number): K[] {
	const keys = Object.keys(gaps) as K[]
	const nearest = keys.reduce((a, k) => (gaps[k] < gaps[a] ? k : a))
	return keys.filter((k) => k === nearest || gaps[k] < escape)
}
type Rect = { x0: number; y0: number; x1: number; y1: number }
// A body's no-copper area in its footprint's frame (mm, y up) as rectangles: on the pads' side the body less each pad
// and its ways out (escape wide, centred on the pad); on the other side the whole body. The rule's intent (lead-2,
// 30 Nov 2026): nothing under the body but a pad's escape to its nearest edge. A pad has a way out to its nearest edge
// and to any other edge nearer it than an escape's width: the SHT40's corner pads cross the side edge and sit 0.2 mm
// from the top or bottom one, and tscircuit's router leaves a pad either way (the rover's VDD, out through the 0.075 mm
// strip below its pad, failed its first layout). The strip between two pads stays closed: a track along it fails.
// For tscircuit each way is a clearance wider all round (clear): its own check wants a trace that far from a keepout
// ("PCB trace U2.VDD too close to pcb_keepout, gap 0.028 mm", 30 Nov 2026), so a trace it passes lies inside KiCad's way,
// whose rule area (py/freeroute.py, clear 0) stays the strict check.
export function bodyKeepoutRects(lands: { x: number; y: number; w: number; h: number }[], body: [number, number], escape = bodyEscapeMm(), clear = ROUTE.clearanceMm): { top: Rect[]; bottom: Rect[] } {
	const [hx, hy] = [body[0] / 2, body[1] / 2]
	const whole: Rect = { x0: -hx, y0: -hy, x1: hx, y1: hy }
	const ways: Rect[] = lands.flatMap((p) => {
		// The pad grown by a hair: tscircuit counts copper within 0.005 mm of a keepout as over it, so a keepout meeting
		// the pad's edge refused the board (placement error "Copper for component U2 overlaps a PCB keepout", 30 Nov 2026).
		const g = BODY_KEEPOUT_PAD_GAP_MM
		const l = p.x - p.w / 2 - g, r = p.x + p.w / 2 + g, b = p.y - p.h / 2 - g, t = p.y + p.h / 2 + g
		const gaps = { l: l + hx, r: hx - r, b: b + hy, t: hy - t }
		const sides = bodyEscapeSides(gaps, escape)
		const half = escape / 2
		const [y0, y1] = [Math.min(b, p.y - half), Math.max(t, p.y + half)]
		const [x0, x1] = [Math.min(l, p.x - half), Math.max(r, p.x + half)]
		const way = { l: { x0: -hx - 1, y0, x1: r, y1 }, r: { x0: l, y0, x1: hx + 1, y1 }, b: { x0, y0: -hy - 1, x1, y1: t }, t: { x0, y0: b, x1, y1: hy + 1 } }
		return sides.map((k) => ({ x0: way[k].x0 - clear, y0: way[k].y0 - clear, x1: way[k].x1 + clear, y1: way[k].y1 + clear }))
	})
	// The grid of every edge; a cell is kept when it is in the body and in no way out; cells merge along each row.
	const xs = [...new Set([-hx, hx, ...ways.flatMap((w) => [w.x0, w.x1])].filter((x) => x >= -hx && x <= hx))].sort((a, z) => a - z)
	const ys = [...new Set([-hy, hy, ...ways.flatMap((w) => [w.y0, w.y1])].filter((y) => y >= -hy && y <= hy))].sort((a, z) => a - z)
	const top: Rect[] = []
	for (let j = 0; j < ys.length - 1; j++) {
		let run: Rect | null = null
		for (let i = 0; i < xs.length - 1; i++) {
			const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2
			const free = !ways.some((w) => cx > w.x0 && cx < w.x1 && cy > w.y0 && cy < w.y1)
			if (free && run) run.x1 = xs[i + 1]
			else if (free) run = { x0: xs[i], y0: ys[j], x1: xs[i + 1], y1: ys[j + 1] }
			else if (run) { top.push(run); run = null }
		}
		if (run) top.push(run)
	}
	// Slivers no track fits through stay out of it: the router needs no keepout there.
	return { top: top.filter((r) => r.x1 - r.x0 > 1e-6 && r.y1 - r.y0 > 1e-6), bottom: [whole] }
}
function keepoutJsx(r: { top: Rect[]; bottom: Rect[] }): string {
	const one = (q: Rect, layer: string) => `<keepout shape="rect" pcbX="${+((q.x0 + q.x1) / 2).toFixed(4)}mm" pcbY="${+((q.y0 + q.y1) / 2).toFixed(4)}mm" width="${+(q.x1 - q.x0).toFixed(4)}mm" height="${+(q.y1 - q.y0).toFixed(4)}mm" layers={["${layer}"]} />`
	return [...r.top.map((q) => one(q, "top")), ...r.bottom.map((q) => one(q, "bottom"))].join("")
}
function sht4xFootprint(): string {
	const pads = SHT4X_LANDS.map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" width="0.5mm" height="0.3mm" shape="rect" />`).join("")
	// The 1.5 mm body on silkscreen, 0.25 mm outside it, the pin-1 corner marked.
	const h = 0.75 + 0.25
	const outline = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	const dot = `<silkscreenpath route={[{ x: ${-h - 0.3}, y: ${h} }, { x: ${-h - 0.3}, y: ${h - 0.3} }]} />`
	const keep = keepoutJsx(bodyKeepoutRects(SHT4X_LANDS.map((p) => ({ x: p.x, y: p.y, w: 0.5, h: 0.3 })), [1.5, 1.5]))
	return clearSilk(`{<footprint>${pads}${keep}<silkscreenpath route={[${outline}]} />${dot}</footprint>}`)
}

// Sensirion SHTC3 DFN-4 with exposed pad (2 x 2 mm): its own recommended metal land pattern (SHTC3 datasheet version 4,
// Dec 2022, section 9.2, Figure 10): 0.35 x 0.55 mm pads at 1.00 mm pitch, each 0.35 under the body and 0.20 past its
// edge (centres 1.85 mm apart across), and a 1.60 x 0.70 mm centre pad, NSMD. Pins from Table 7 (top view): 1 VDD top
// left, 2 SCL bottom left, 3 SDA bottom right, 4 VSS top right; the centre pad (pin 5 here) is internally on VSS and
// the generator ties it to pin 4. It was on the footprinter's generic dfn4, pads spanning 5.3 mm (29 Nov 2026).
export const SHTC3_FOOTPRINT = "shtc3_dfn4ep"
export const SHTC3_LANDS = [
	{ pin: 1, x: -0.5, y: 0.925, w: 0.35, h: 0.55 },
	{ pin: 2, x: -0.5, y: -0.925, w: 0.35, h: 0.55 },
	{ pin: 3, x: 0.5, y: -0.925, w: 0.35, h: 0.55 },
	{ pin: 4, x: 0.5, y: 0.925, w: 0.35, h: 0.55 },
	{ pin: 5, x: 0, y: 0, w: 1.6, h: 0.7 },
]
function shtc3Footprint(): string {
	const pads = SHTC3_LANDS.map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" width="${p.w}mm" height="${p.h}mm" shape="rect" />`).join("")
	const h = 1 + 0.25
	const outline = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	const dot = `<silkscreenpath route={[{ x: ${-h - 0.3}, y: ${h} }, { x: ${-h - 0.3}, y: ${h - 0.3} }]} />`
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} />${dot}</footprint>}`)
}
// Aosong AHT20 (3.0 x 3.0 x 1.0 mm, six pads, no exposed pad), from its datasheet (Jul 2024): Aosong gives no land
// pattern, so the lands are its package pads (Figure 1, bottom view: 0.55 x 0.4 mm, centres 0.5 mm in from the body's
// side, the two columns 2.0 mm apart, rows at 1.0 mm pitch) kept at their inner edge and run 0.2 mm past the body's side
// for the solder fillet, as the SHTC3's are; 0.45 mm tall for 0.55 mm between rows. Pins from Table 5 (top view): 1 NC top
// left (the pin-1 mark), 2 VDD, 3 SCL down the left; 4 SDA bottom right, 5 GND, 6 NC back up the right. Added 8 Dec 2026,
// when LCSC no longer listed the SHT40 or SHTC3 (BRI-173).
export const AHT20_FOOTPRINT = "aht20_dfn6"
export const AHT20_LANDS = [1, 2, 3, 4, 5, 6].map((pin) => ({ pin, x: pin <= 3 ? -1.2125 : 1.2125, y: pin <= 3 ? 2 - pin : pin - 5, w: 0.975, h: 0.45 }))
function aht20Footprint(): string {
	const pads = AHT20_LANDS.map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" width="${p.w}mm" height="${p.h}mm" shape="rect" />`).join("")
	const h = 1.5 + 0.25
	const outline = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	const dot = `<silkscreenpath route={[{ x: ${-h - 0.3}, y: ${h} }, { x: ${-h - 0.3}, y: ${h - 0.3} }]} />`
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} />${dot}</footprint>}`)
}
// An own footprint's exposed pad the part's pin list doesn't name, and the pin the datasheet ties it to.
export const OWN_EXPOSED_PAD: Record<string, { pad: number; to: string }> = { [SHTC3_FOOTPRINT]: { pad: 5, to: "VSS" } }
// SOIC-8 (JEDEC MS-012, 3.9 mm body): Alpha & Omega's own recommended land pattern (AOS package drawing SO8, PO-00004
// Ver L, "RECOMMENDED LAND PATTERN", for the AO4407A and AO4468): 2.20 x 0.80 mm pads at 1.27 mm pitch, the rows 5.74 mm
// apart centre to centre; pin 1 top left, 1-4 down the left, 5-8 back up the right. The footprinter's soic8 put the rows
// 4.30 mm apart, so the gull-wing toes landed on the pads' outer ends or past them (29 Nov 2026).
export const SO8_AOS_FOOTPRINT = "so8_aos"
export const SO8_AOS_LANDS = [1, 2, 3, 4, 5, 6, 7, 8].map((pin) => ({ pin, x: pin <= 4 ? -2.87 : 2.87, y: +(pin <= 4 ? 1.905 - 1.27 * (pin - 1) : -1.905 + 1.27 * (pin - 5)).toFixed(3) }))
// SOT-23-5 (JEDEC MO-178): TI's DBV0005A example board layout (INA180 SBOS741H p.48; the same in the SN74AHCT1G125's and
// SN74LVC1G32's datasheets): 1.1 x 0.6 mm pads at 0.95 mm pitch, the rows 2.6 mm apart centre to centre; pins 1-3 down
// the left, 4 and 5 back up the right (no pad opposite pin 2). The TP4054's own drawing (its datasheet p.12) is 1.22 x
// 0.62 at 2.62 mm, within 0.12 mm of it; the AP2112K and the RT9080 (TSOT-23-5, no land pattern given) take the same
// one (IPC-7351 nominal for MO-178 is this pattern to 0.1 mm). The footprinter's sot23_5 put the rows 2.27 mm apart.
export const SOT23_5_FOOTPRINT = "sot23_5_dbv"
export const SOT23_5_LANDS = [
	{ pin: 1, x: -1.3, y: 0.95 },
	{ pin: 2, x: -1.3, y: 0 },
	{ pin: 3, x: -1.3, y: -0.95 },
	{ pin: 4, x: 1.3, y: -0.95 },
	{ pin: 5, x: 1.3, y: 0.95 },
]
// A dual-row land pattern of its own: the pads, the body outline on silkscreen and a pin-1 mark, as so8eFootprint draws.
function dualRowOwnFootprint(lands: { pin: number; x: number; y: number }[], padW: number, padH: number, body: [number, number]): string {
	const pads = lands.map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${p.x}mm" pcbY="${p.y}mm" width="${padW}mm" height="${padH}mm" shape="rect" />`).join("")
	const [hw, hh] = [body[0] / 2, body[1] / 2]
	const outline = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	const x1 = Math.min(...lands.map((l) => l.x)) - padW / 2 - 0.3, y1 = Math.max(...lands.map((l) => l.y))
	const dot = `<silkscreenpath route={[{ x: ${+x1.toFixed(3)}, y: ${+(y1 + 0.3).toFixed(3)} }, { x: ${+x1.toFixed(3)}, y: ${+(y1 - 0.1).toFixed(3)} }]} />`
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} />${dot}</footprint>}`)
}
const so8AosFootprint = () => dualRowOwnFootprint(SO8_AOS_LANDS, 2.2, 0.8, [3.9, 4.9])
const sot23_5Footprint = () => dualRowOwnFootprint(SOT23_5_LANDS, 1.1, 0.6, [1.6, 2.9])

function imuFootprint(): string {
	const n = (v: number) => `${+v.toFixed(4)}mm`
	const pads = imuLands().map((p) => `<smtpad portHints={["pin${p.pin}"]} pcbX="${n(p.x)}" pcbY="${n(p.y)}" width="${n(p.w)}" height="${n(p.h)}" shape="rect" />`).join("")
	// The body outline on silkscreen, 0.25 mm outside it, with the pin-1 corner marked.
	const [hw, hh] = [IMU_BODY.w / 2 + 0.25, IMU_BODY.h / 2 + 0.25]
	const outline = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]].map(([x, y]) => `{ x: ${x}, y: ${y} }`).join(", ")
	const dot = `<silkscreenpath route={[{ x: ${-hw - 0.3}, y: ${hh} }, { x: ${-hw - 0.3}, y: ${hh - 0.3} }]} />`
	return clearSilk(`{<footprint>${pads}<silkscreenpath route={[${outline}]} />${dot}</footprint>}`)
}

// The module's other GND pads joined to its GND label's pad: tscircuit gives each one the GND net (checked on a KiCad
// export, 8 Dec 2026: every pad keeps its datasheet number). The copper that joins them on the board is the ground
// pour (supplyPours: both sides of a 2-layer board) or, on 4 layers, each pad's via to In1 (freeroute.py stitch).
function moduleGroundJoin(m: RadioModule, pins: string[]): string {
	const at = m.pins.GND
	const others = m.ground().filter((n) => n !== at)
	if (at === undefined || !pins.includes("GND") || !others.length) return ""
	return ` internallyConnectedPins={${JSON.stringify([[at, ...others].map((n) => `pin${n}`)])}}`
}

function modulePinLabels(m: RadioModule, pins: string[]): string {
	const map = m.pins
	const known = pins.filter((name) => map[name] !== undefined)
	return `{{ ${known.map((name) => `pin${map[name]}: ${q(name)}`).join(", ")} }}`
}

// Deterministic placement. Connectors sit at their contract edge and offset; every other part takes the free
// spot nearest a role-based target, on a 0.5 mm grid, keeping a 1.5 mm gap to everything already placed.
export interface Placed {
	ref: string
	x: number
	y: number
	w: number // reserved size along x and y, after rotation
	h: number
	rotation: number
	// The part's own origin, when it isn't the reserved box's centre: the module, whose antenna hangs off the board.
	ox?: number
	oy?: number
}

const GAP_MM = 1.5
// A bare chip's decoupling, its crystal and the crystal's capacitors may sit this close to the chip's box (its pads plus
// 0.25 mm): with the full gap, the F103's crowded left side (OSC_IN, OSC_OUT, NRST, VDDA on pads 5–9) pushed NRST's and
// VDDA's capacitors past 7 mm of trace (11 Nov 2026).
export const CHIP_GAP_MM = 0.5
const EDGE_MARGIN_MM = 0.5
const GRID_MM = 0.5
// Footprints with plated holes (pads on both faces): nothing goes on the bottom over them.
export const THROUGH_HOLE_FOOTPRINT = /^(pinrow|pinheader|dip|to92|to220|axial|jst\d+_ph|d36v50_offboard)/

// What tscircuit counts as each part's extent at rotation 0: its courtyard where it has one, else its pads, measured
// from circuit.json of tscircuit 0.0.3042 builds (6 Nov 2026). Pad boxes alone left parts reaching past the board edge
// (J2 by 0.3 mm on 25 mm boards: tscircuit then skips autorouting altogether).
// The bed's one-time fuse (catalog 0451010.MRL, Littelfuse NANO2): the maker's recommended land, 2 pads 1.96 x 3.15 mm
// at 4.91 mm, as the footprinter's passive draws it; its box the pads' 6.86 x 3.15 mm with a little room.
export const NANO2_FOOTPRINT = "res_p4.91mm_pw1.96mm_ph3.15mm"
const nano2PadOffset = (pad: number) => (pad === 1 ? { x: -2.455, y: 0 } : pad === 2 ? { x: 2.455, y: 0 } : null)
const FOOTPRINT_SIZE: Record<string, [number, number]> = {
	[NANO2_FOOTPRINT]: [7.4, 3.7],
	// The CNC spindle switch (26 Nov 2026): soic8 from tscircuit's pads (x ±2.15 ± 0.5, the 4.9 mm body) + 0.25 mm a side;
	// sma its courtyard (7 × 3.5); the KF128R terminal 11.16 mm along its pin row (tscircuit's courtyard) by 8 mm, the
	// block's depth an ESTIMATE (its LCSC drawing didn't download).
	soic8: [5.8, 5.4],
	// SOIC-16 (the CH340C USB-UART bridge): soic8's width, eight pins a side at 1.27 mm (9.9 mm body) + 0.25 mm an end.
	soic16: [5.8, 10.4],
	// The CH340C on an IPC-7351 nominal land pattern for JEDEC MS-012 (WCH's datasheet gives none; lead span 5.8-6.2 mm,
	// feet 0.4-1.27 mm): TI's D-package 1.55 x 0.6 mm pads, centres ±2.7 mm. The footprinter's soic16 ended its pads at
	// ±2.65, short of the ±2.9-3.1 mm toes (29 Nov 2026). Pads + 0.25 mm a side across.
	"soic16_w6.95mm_p1.27mm_pl1.55mm_pw0.6mm": [7.5, 10.4],
	"sma_p3.93mm_pl1.52mm_pw1.68mm": [7, 3.5],
	"pinrow2_p5.08mm": [11.16, 8],
	// 2512 (the spindle shunt): tscircuit's courtyard, measured 27 Nov 2026.
	"2512": [7.66, 3.86],
	dfn4: [5.8, 2.8], sot23_5: [3.6, 2.5], sot23: [3.6, 2.5],
	// SOT-23-6 (the AP63205 buck): the SOT-23-5's outline with a sixth lead (JEDEC MO-178); measured on a mock Eurobot's
	// board (20 Nov 2026): pads + 0.25 mm 4.1 × 3.0, as PAD_EXTENT has it.
	sot23_6: [3.6, 2.5], "0402": [1.86, 0.94], "0603": [2.96, 1.46], qfn32: [5.8, 5.8],
	// A 4-pin 2.54 mm header (a bought module on pins): 4 × 2.54 + 1 mm by 3.6 mm, like pinrow2 and pinrow3 (it was
	// 1.5 mm deep, so the placer put the Eurobot base's 5 V module 0.27 mm past the board edge, 17 Nov 2026).
	pinrow4: [11.2, 3.6], ts1187a: [7.2, 5.4], ts1086s: [8.2, 4.4],
	// A 1206 chip part (the arm's 50 V input capacitors): tscircuit's pads span 4.05 x 1.75 mm (measured from circuit.json,
	// 25 Nov 2026), plus 0.25 mm a side.
	"1206": [4.55, 2.25],
	// The electrolytic (cap_elec_8x10): its pads reach past the 8.3 mm base (centres 6.53 mm apart, 4.2 mm long: 10.73 mm)
	// plus 0.25 mm a side; 8.3 mm tall. Before (26 Nov 2026) the base alone (8.8): pad 2 sat on JD1's locating hole.
	cap_elec_8x10: [11.25, 8.8],
	// The MDA7030 inductor: its pads span 7.98 mm (past the 7.1 mm body), plus 0.25 mm a side; the body 6.6 mm tall.
	mda7030: [8.5, 7.1],
	// The SPM6545: pads span 8.2 mm, plus 0.25 mm a side; the 6.5 mm body plus 0.25 mm a side.
	spm6545: [8.7, 7.0],
	// SMB (DO-214AA, the input TVS, the bucks' catch Schottky): tscircuit's courtyard, 7.3 x 4.5 mm (footprinter smb). The
	// pads alone (6.8 x 2.3 mm plus 0.25 mm a side, 7.3 x 2.8) let two diodes sit 1.7 mm apart, courtyards overlapping, and
	// tscircuit refused the arm's board ("Courtyard of D4 overlaps with courtyard of D6", 30 Nov 2026).
	"smb_p4.6mm_pl2.4mm_pw2.8mm": [7.3, 4.5],
	// SOD-123 (a Schottky): pads and body about 4.4 × 1.6 mm (an estimate of the footprinter's sod123).
	"sod123_p3.24mm_pl0.8mm_pw1mm": [4.4, 1.6],
	// TSSOP-28 (the PCA9685): NXP's SOT361-1 reflow soldering footprint (package information, Fig 2: 1.35 x 0.40 mm pads,
	// centres 5.85 mm apart; 1 Dec 2026, it was the IPC-7351 nominal 1.5 x 0.45 at 5.8). Pads + 0.25 mm a side across
	// (7.7), the 9.7 mm body + 0.25 an end along.
	"tssop28_w4.5mm_p0.65mm_pl1.35mm_pw0.4mm": [7.7, 10.2],
	// A 3-pin 2.54 mm header (a servo's plug).
	pinrow3: [8.6, 3.6],
	// SC-70-6 (the LM66100 ideal diode): about 2.8 × 2.6 mm with pads (an estimate of the footprinter's sot363).
	sot363: [2.8, 2.6], [MODULE_FOOTPRINT]: [MODULE_BODY.w, MODULE_BODY.h], esp32_s3_mini_1: [S3_BODY.w, S3_BODY.h], esp32_wroom_32e: [WROOM_BODY.w + 1, WROOM_BODY.h + 0.5], [IMU_FOOTPRINT]: [3.6, 3.1], [SHT4X_FOOTPRINT]: [2.8, 2.2], [SHTC3_FOOTPRINT]: [3.2, 2.9], [AHT20_FOOTPRINT]: [4.4, 3.6], [SO8_AOS_FOOTPRINT]: [8.5, 5.4], [SOT23_5_FOOTPRINT]: [4.2, 3.4], nrs4018: [5.6, 4.4], spm7054: [8.8, 7.6], [SO8E_FOOTPRINT]: [7.2, 5.4], [DDA_FOOTPRINT]: [7.2, 5.4], [SY8368_FOOTPRINT]: [3.9, 3.6], [XT60_FOOTPRINT]: [9.4, 17], [DC091_FOOTPRINT]: [13.6, 10.6], [MINIFIT6_FOOTPRINT]: [14.4, 12.4], [D36V50_OFFBOARD_FOOTPRINT]: [21, 12.1], [MINIFIT4_FOOTPRINT]: [10.2, 12.4], [FUSEHOLDER_MINI_FOOTPRINT]: [16.6, 7.4],
	// The S2B-PH-K housing's courtyard: 6.9 × 5.5 mm, not centred on the part (FOOTPRINT_OFFSET).
	jst2_ph: [6.9, 5.5],
	// JST XH 4-pin vertical (a CNC's stepper plug, B4B-XH-A): tscircuit's own courtyard, 13.4 × 6.75 mm, 0.525 mm behind
	// the pins (circuit.json of footprinter jst4_xh, 26 Nov 2026). Unlisted, it got the 3 mm default and the CNC mock's
	// plugs were placed on top of the drivers and their capacitors (6 of 7 board builds failed).
	jst4_xh: [13.4, 6.75],
	// JST SH 4-pin side entry (SM04B-SRSS-TB, link connector): its own land pattern (jstShSideFootprint), 6.8 mm across
	// the tabs and 5.55 mm from the signal pads' back to the tabs' front, plus the housing's 0.2 mm past the tabs.
	jst4_sh: [7, 5.9],
	// The robot plugs added 16 Nov, their courtyards from circuit.json of a tscircuit 0.0.3042 build of the Eurobot base
	// (the 3 × 3 mm default had the space model compact the board until tscircuit's courtyards overlapped): the encoder
	// gearmotor's JST SH 6-pin (pads 8.8 × 4.2), the e-stop's JST XH 2-pin, the start cord's 2.54 mm header.
	jst6_sh: [9.8, 5.9],
	"pinrow2_p2.5_id1_od1.8": [6, 3.5],
	pinrow2: [6.1, 3.6],
	// The USB-C courtyard, not its pads: 9.84 mm along the edge (the shell's plated tabs) and 10.35 mm into the board,
	// measured at rotation 270 on a left edge and turned back to rotation 0 here.
	usbcmidmount: [9.84, 10.35],
	[MIC_FOOTPRINT]: [MIC_BODY.w, MIC_BODY.h],
	// The crystal's pads (CRYSTAL_PADS): 3.6 × 2.9 mm, no courtyard in the inline footprint.
	smd3225_4p: [3.6, 2.9],
	// The DRV8833's TSSOP-16 on TI's PWP0016C example land pattern (1.5 x 0.45 mm pads, centres ±2.9 mm, 0.65 mm pitch;
	// the 2.31 x 2.46 mm thermal pad its mask opening): pads across x (7.3 + 0.25 a side), 8 rows along y.
	"tssop16_w4.3mm_p0.65mm_pl1.5mm_pw0.45mm_thermalpad2.46mmx2.31mm": [7.8, 5.6],
	// A SOIC-8 CAN transceiver (SN65HVD230, TI's D package): pad centres 2.7 mm either side (TI's land pattern), 1.27 mm
	// pitch; the box takes the pads and the 4.9 mm body.
	"soic8_w6.95mm_p1.27mm_pl1.55mm_pw0.6mm": [7.5, 5.4],
	// A HAT's 2 × 20 female header (ADAFRUIT-2223): 20 columns and 2 rows at 2.54 mm, the housing's 50.8 × 5.08 mm.
	"pinrow40_rows2_female_pinnumbering(columnmajor)": [50.8, 5.08],
	// A 2-pin 5.0 mm screw terminal (KF301-5.0-2P, a 5 A power input): two Ø2.6 mm pads 5 mm apart; the housing is
	// about 10 × 7.5 mm (ESTIMATE from the KF301 family's drawings, not measured on a build).
	"pinrow2_p5_id1.2_od2.6": [10, 7.5],
	// A 2-pin 7.62 mm screw terminal (KF7620-7.62-2P, an enclosed supply's 30 A input): Kefa's drawing KF7620-7.62 rev A,
	// body 15.24 mm along the row, 12.85 mm deep with the pins 5.40 mm from its back. The pin row doesn't say which way the
	// body faces, so the box reaches the deeper side's 7.45 mm both ways (14.9 mm), never short of the body.
	"pinrow2_p7.62_id1.8_od3.2": [15.24, 14.9],
}
const DEFAULT_SIZE: [number, number] = [3, 3]
// Whether the space model knows a footprint's size (its table or a chip profile's package); else it gets DEFAULT_SIZE.
export const knowsFootprintSize = (footprint: string) => makerLand(footprint) in FOOTPRINT_SIZE || packageSize(footprint) !== null

// A dual-row IC's pad centre at rotation 0 (tscircuit's soic/tssop: pin 1 top-left, down the left side, then up the
// right), from the footprint's pin count, w, pitch (p) and pad length (pl). Null for other footprints. Before 29 Nov
// 2026 this was ±w/2, the pads' inner ends on a tssop, 0.725 mm short of the centre tscircuit measures reach from.
// tscircuit's footprinter reads w two ways (measured from its output, 29 Nov 2026): for tssop it is the distance
// between the pads' INNER ends (pad centre w/2 + pl/2), for soic between their OUTER ends (pad centre w/2 - pl/2).
// Their defaults (a bare "tssop16", "soic16"): tssop w 3.0, p 0.5 mm; soic w 5.3, p 1.27 mm. Read as the lead span,
// w put the DRV8833's and PCA9685's pads past their toes, and tssop's pitch put a CH340C's soic16 pins at half their
// spacing here.
const DUAL_ROW_DEFAULTS = { tssop: { w: 3.0, p: 0.5, pl: 1.45, pw: 0.3 }, soic: { w: 5.3, p: 1.27, pl: 1.0, pw: 0.6 } }
export function icPinOffset(footprint: string, pin: number): { x: number; y: number } | null {
	const m = /^(tssop|soic)(\d+)(?:_w([\d.]+)mm)?(?:_p([\d.]+)mm)?/.exec(footprint)
	if (!m || pin < 1) return null
	const d = DUAL_ROW_DEFAULTS[m[1] as "tssop" | "soic"]
	const n = Number(m[2]), w = Number(m[3] ?? d.w), p = Number(m[4] ?? d.p), half = n / 2
	if (pin > n) return null
	const row = pin <= half ? pin - 1 : n - pin
	const c = w / 2 + padGeometry(footprint).out
	return { x: pin <= half ? -c : c, y: ((half - 1) / 2 - row) * p }
}

// A quad package's pad centre at rotation 0 (tscircuit's lqfp/qfn: pin 1 at the top of the left side, counter-clockwise:
// down the left, along the bottom, up the right, back along the top), from the pin count, the pitch and the distance of
// the pad centres from the middle (ringMm: the profile's package.ringMm, measured from footprinter's output).
export function quadPinOffset(footprint: string, pin: number, ringMm: number | undefined): { x: number; y: number } | null {
	const m = /^(?:lqfp|qfn)(\d+)(?:_w[\d.]+mm)?(?:_h[\d.]+mm)?(?:_p([\d.]+)mm)?/.exec(footprint)
	if (!m || pin < 1 || ringMm === undefined) return null
	const n = Number(m[1]), p = Number(m[2] ?? 0.5), side = n / 4
	if (pin > n || !Number.isInteger(side)) return null
	const c = ringMm
	const k = (pin - 1) % side, at = Math.floor((pin - 1) / side), along = (k - (side - 1) / 2) * p
	return [{ x: -c, y: -along }, { x: along, y: -c }, { x: c, y: along }, { x: -along, y: c }][at]
}

// The pad ring of the quad packages that aren't MCUs (no profile to carry ringMm), measured from tscircuit's footprinter
// (0.0.3042's @tscircuit/footprinter, 26 Nov 2026): the TMC2209's QFN28 pads sit 2.425 mm out. Without it the reach
// check skipped every stepper driver capacitor and tscircuit refused U4.VS to C11 at 6.12 mm (CNC mock 8, 26 Nov 2026).
export const QUAD_RING_MM: Record<string, number> = {
	"qfn28_w5.8mm_h5.8mm_p0.5mm_pl0.75mm_pw0.25mm_thermalpad3.7mmx3.7mm": 2.425,
}
export function quadRingMm(footprint: string): number | undefined {
	return loadProfiles().find((x) => x.package.footprint === footprint)?.package.ringMm ?? QUAD_RING_MM[footprint]
}

// A pad's centre from the part's origin at the part's rotation (counter-clockwise, as tscircuit's pcbRotation and
// offsetAt turn), for a dual-row or quad package; null for other footprints.
// A SOT-23-5/6's pad centre at rotation 0, from tscircuit 0.0.3042's own pads (circuit.json of the arm board, 26 Nov
// 2026): pins 1-3 down the left at 0.95 mm pitch, the rest back up the right (sot23_5 has no middle pin on the right).
// Without it the AP63205's BST capacitor had no pad to sit beside: placed last, 14.56 mm away, past its 5 mm bound, and
// unreachableCaps couldn't see it (the arm board, 26 Nov 2026).
const SOT23_PADS: Record<string, { x: number; ys: number[] }> = { sot23_6: { x: 1.3, ys: [0.95, 0, -0.95, -0.95, 0, 0.95] }, sot23_5: { x: 1.137, ys: [0.95, 0, -0.95, -0.95, 0.95] } }
// A single-row header's pad centre (tscircuit's pinrowN[_pP], measured 27 Nov 2026: pads along x at the pitch, centred,
// 2.54 mm by default): a CNC limit plug's filter capacitor on its SIG pin needed it to be checked (gap 7).
export function pinrowPinOffset(footprint: string, pin: number): { x: number; y: number } | null {
	const m = /^pinrow(\d+)(?:_p([\d.]+)(?:mm)?)?(?:_|$)/.exec(footprint)
	if (!m || pin < 1 || pin > Number(m[1])) return null
	const n = Number(m[1]), p = Number(m[2] ?? 2.54)
	return { x: +((pin - 1 - (n - 1) / 2) * p).toFixed(3), y: 0 }
}
export function sotPinOffset(footprint: string, pin: number): { x: number; y: number } | null {
	const f = SOT23_PADS[footprint]
	if (!f || pin < 1 || pin > f.ys.length) return null
	return { x: pin <= 3 ? -f.x : f.x, y: f.ys[pin - 1] }
}
// known: the pads learnt since 26 Nov 2026 count (SOT-23, the generator's own lands): the checks always; placement only
// in the fallback layout (PlacementOptions.pinPads), so a plain layout places as it did before.
// The land patterns the generator draws itself (imuFootprint, so8eFootprint): their pad centres from the same numbers.
// Without them the reach check skipped their capacitors: a rover's IMU (U6, LGA-14) VDD capacitor 5.09 mm out passed the
// check and tscircuit refused the layout (rover mock, 26 Nov 2026).
// The connectors drawn from the makers' drawings (dc091Footprint): each pad where its JSON puts it, as the JSX draws it.
// Unknown, every pin sat at the part's centre for the power layer: the printer's brick header J2 had all six pads on one
// spot (printer mock, 3 Dec 2026), its bed plug J5 its P and N pads on another. The off-board D36V50's terminals and EN header likewise (lead-4, 3 Dec 2026).
const catalogPads = new Map<string, Map<number, { x: number; y: number }>>()
function catalogPadOffset(footprint: string, pin: number): { x: number; y: number } | null {
	if (![DC091_FOOTPRINT, MINIFIT6_FOOTPRINT, D36V50_OFFBOARD_FOOTPRINT, MINIFIT4_FOOTPRINT, FUSEHOLDER_MINI_FOOTPRINT].includes(footprint)) return null
	if (!catalogPads.has(footprint)) {
		const f = JSON.parse(readFileSync(new URL(`../../catalog/footprints/${footprint}.json`, import.meta.url), "utf8")) as { pads: { pin: number; x: number; y: number }[] }
		catalogPads.set(footprint, new Map(f.pads.map((q) => [q.pin, { x: q.x, y: q.y }])))
	}
	return catalogPads.get(footprint)!.get(pin) ?? null
}
function ownPadOffset(footprint: string, pin: number): { x: number; y: number } | null {
	const cat = catalogPadOffset(footprint, pin)
	if (cat) return cat
	if (footprint === IMU_FOOTPRINT) {
		const l = imuLands().find((x) => x.pin === pin)
		return l ? { x: l.x, y: l.y } : null
	}
	if (footprint === SHT4X_FOOTPRINT) {
		const l = SHT4X_LANDS.find((x) => x.pin === pin)
		return l ? { x: l.x, y: l.y } : null
	}
	if (footprint === SHTC3_FOOTPRINT) {
		const l = SHTC3_LANDS.find((x) => x.pin === pin)
		return l ? { x: l.x, y: l.y } : null
	}
	if (footprint === AHT20_FOOTPRINT) {
		const l = AHT20_LANDS.find((x) => x.pin === pin)
		return l ? { x: l.x, y: l.y } : null
	}
	if (footprint === SO8_AOS_FOOTPRINT || footprint === SOT23_5_FOOTPRINT) {
		const l = (footprint === SO8_AOS_FOOTPRINT ? SO8_AOS_LANDS : SOT23_5_LANDS).find((x) => x.pin === pin)
		return l ? { x: l.x, y: l.y } : null
	}
	if ((footprint === SO8E_FOOTPRINT || footprint === DDA_FOOTPRINT) && pin >= 1 && pin <= 9) return pin === 9 ? { x: 0, y: 0 } : pin <= 4 ? { x: -2.7, y: +(1.905 - 1.27 * (pin - 1)).toFixed(3) } : { x: 2.7, y: +(-1.905 + 1.27 * (pin - 5)).toFixed(3) }
	return null
}
// Exported for test/own-footprint-rotation.int.test.ts: it is checked against tscircuit's own placement of the pads.
export function padOffset(footprint: string, pad: number, rotation: number, known = true): { x: number; y: number } | null {
	const at = icPinOffset(footprint, pad) ?? (known ? ownPadOffset(footprint, pad) ?? sotPinOffset(footprint, pad) ?? pinrowPinOffset(footprint, pad) : null) ?? quadPinOffset(footprint, pad, quadRingMm(footprint)) ?? (footprint === SY8368_FOOTPRINT ? sy8368PadCentre(pad) : null) ?? (footprint === NANO2_FOOTPRINT ? nano2PadOffset(pad) : null)
	if (!at) return null
	const t = (rotation * Math.PI) / 180
	return { x: +(at.x * Math.cos(t) - at.y * Math.sin(t)).toFixed(3), y: +(at.x * Math.sin(t) + at.y * Math.cos(t)).toFixed(3) }
}

// Centre of the reserved box relative to the part's origin, at rotation 0.
const FOOTPRINT_OFFSET: Record<string, [number, number]> = { usbcmidmount: [0, -0.855], jst2_ph: [0, -0.55], jst4_xh: [0, -0.525], jst4_sh: [0, -0.6], jst6_sh: [0, -0.6], ts1086s: [-0.4, 0] }

function offsetAt(footprint: string, rotation: number): { dx: number; dy: number } {
	const [ox, oy] = FOOTPRINT_OFFSET[footprint] ?? [0, 0]
	const t = (rotation * Math.PI) / 180
	return { dx: +(ox * Math.cos(t) - oy * Math.sin(t)).toFixed(3), dy: +(ox * Math.sin(t) + oy * Math.cos(t)).toFixed(3) }
}

// Turns the module's antenna away from the USB-C edge.
const MODULE_ROTATION: Record<Connector["edge"], number> = { left: -90, right: 90, bottom: 0, top: 180 }
const OPPOSITE: Record<Connector["edge"], Connector["edge"]> = { left: "right", right: "left", bottom: "top", top: "bottom" }
// The module sits at the edge opposite the USB-C port, its PCB antenna hanging past the board edge. Espressif, ESP32-C3
// Hardware Design Guidelines, "Positioning a Module on a Base Board": "place the module's on-board PCB antenna outside
// the base board", "the feed point of the antenna close to the edge", "the module should not be placed in the center
// of the board", and keep the USB port "as far away from the antenna as possible". The pad area's top row stays
// MODULE_EDGE_MM inside the edge (copper to board edge), so 0.5 mm of the 5.4 mm antenna is over the board.
export const MODULE_EDGE_MM = 0.5
export const ANTENNA_MM = MODULE_BODY.h / 2 - MODULE_PAD_AREA_TOP
// How far the antenna reaches past the board edge, which edge, and where along it (contract frame, its centre), for
// the case and the test fixture, which must leave it room; antennaMm its whole length. null with no radio module.
export function antennaOverhang(s: ContractSnapshot): { edge: Connector["edge"]; alongMm: number; widthMm: number; overhangMm: number; antennaMm: number } | null {
	const { outline, parts = [] } = s.values
	const mcu = parts.find((p) => p.role === "mcu")
	const m = moduleOf(mcu)
	if (!outline || !mcu || !m) return null
	const b = placeParts(s).find((p) => p.ref === mcu.ref)
	if (!b) return null
	const usb = (s.values.connectors ?? []).find((c) => c.kind === "usb-c")
	const edge = OPPOSITE[usb?.edge ?? "left"]
	const along = edge === "left" || edge === "right" ? (b.oy ?? b.y) + outline.heightMm / 2 : (b.ox ?? b.x) + outline.widthMm / 2
	return { edge, alongMm: +along.toFixed(3), widthMm: m.body.w, overhangMm: +(antennaOf(m) - MODULE_EDGE_MM).toFixed(3), antennaMm: antennaOf(m) }
}

// Where the module must go, and what keeps it out: it only ever sits at the edge opposite USB-C (placeModule), so a
// connector there, or a mounting hole at that edge's corners, can leave it no spot whatever the board's size. The build
// said only "no room for U1", and the architect grew the beacon from 50×30 to 64×40 mm when moving SW1 off that edge
// would have done (real system run 4, 9 Nov). null when there's no module or it is placed.
// Whether moving connectors along their own edges frees the module: each one in its way has an offset on its edge
// that clears it. Then module-blocked's "move it to …" is the answer and a bigger board is not; otherwise (a connector
// with no clearing spot on its edge: the rover's link connector JL1 on the module's edge in a system, 15 Nov 2026) a
// bigger board is an answer too.
export function moduleFreedAlongEdges(s: ContractSnapshot): boolean {
	const m = moduleBlocked(s)
	const outline = s.values.outline
	if (!m || !outline || m.blockers.length === 0) return false
	const conns = s.values.connectors ?? []
	return m.blockers.every((ref) => {
		const k = conns.find((x) => x.ref === ref)
		if (!k) return false
		const len = k.edge === "left" || k.edge === "right" ? outline.heightMm : outline.widthMm
		for (let off = k.widthMm / 2 + 1; off <= len - k.widthMm / 2 - 1; off += 0.5)
			if (!moduleBlocked({ ...s, values: { ...s.values, connectors: conns.map((x) => (x.ref === ref ? { ...x, offsetMm: off } : x)) } })) return true
		return false
	})
}

export function moduleBlocked(s: ContractSnapshot): { ref: string; edge: Connector["edge"]; usbRef?: string; needMm: number; depthMm: number; edgeMm: number; blockers: string[] } | null {
	const { outline, parts = [], connectors = [] } = s.values
	const mcu = parts.find((p) => p.role === "mcu")
	const m = moduleOf(mcu)
	if (!outline || !mcu || !m) return null
	// Whether the module got its spot: the module-only check (moduleSpotFree, the placement's own answer for the module,
	// 810/810 sizes in test/module-clear.test.ts) where it decides alone, the whole placement only when the engineer
	// placed parts. A full placement per call made the space model's size search 3.5x slower once the connector fitting
	// asked this for every offset (the rover-with-a-Pi system test timed out, 22 Nov 2026).
	const spot = moduleSpotFree(s)
	if (spot === true || (spot === null && placeParts(s).some((b) => b.ref === mcu.ref))) return null
	const usb = connectors.find((c) => c.kind === "usb-c")
	const edge = OPPOSITE[usb?.edge ?? "left"]
	const [W, H] = [outline.widthMm, outline.heightMm]
	const depthMm = +(m.body.h / 2 + m.padAreaTop + MODULE_EDGE_MM).toFixed(1)
	// Connectors whose box reaches into the strip along that edge the module's on-board part needs, gap included.
	const reach = depthMm + GAP_MM
	const into = (b: Placed) => {
		switch (edge) {
			case "left": return b.x - b.w / 2 < -W / 2 + reach
			case "right": return b.x + b.w / 2 > W / 2 - reach
			case "bottom": return b.y - b.h / 2 < -H / 2 + reach
			case "top": return b.y + b.h / 2 > H / 2 - reach
		}
	}
	const blockers = connectorBoxes(s, W, H).filter(into).map((b) => b.ref)
	return { ref: mcu.ref, edge, usbRef: usb?.ref, needMm: +(m.body.w + 2 * EDGE_MARGIN_MM).toFixed(1), depthMm, edgeMm: edge === "left" || edge === "right" ? H : W, blockers }
}

// Whether the radio module finds its spot, judged without the whole placement: the layout places it right after the
// connectors and the hole keep-outs (layoutUncached placeModule, same grid, frame and gap), so this is its answer when no
// part was placed by the engineer (Part.at, placed before it); null then, and for a board without a module. The
// connector fitting asks it for every offset it tries (contract/connectors.ts clearModule): the full placement there took
// the space model's size search from 1.4 s to 166 s (21 Nov 2026).
export function moduleSpotFree(s: ContractSnapshot, gapMm = GAP_MM): boolean | null {
	const { outline, parts = [], connectors = [] } = s.values
	const mcu = parts.find((p) => p.role === "mcu")
	const m = moduleOf(mcu)
	if (!outline || !mcu || !m || parts.some((p) => p.at && !moduleOf(p))) return null
	const [W, H] = [outline.widthMm, outline.heightMm]
	const placed = connectorBoxes(s, W, H)
	const keepouts = mountingHoles(s).map((h) => ({ x: h.x, y: h.y, w: MOUNTING_HOLE.keepoutMm, h: MOUNTING_HOLE.keepoutMm }))
	const usb = connectors.find((c) => c.kind === "usb-c")
	const edge = usb?.edge ?? "left"
	const [depth, span] = edge === "left" || edge === "right" ? [W, H] : [H, W]
	const frame = (u: number, v: number): { x: number; y: number } => {
		switch (edge) {
			case "left": return { x: -W / 2 + u, y: -H / 2 + v }
			case "right": return { x: W / 2 - u, y: -H / 2 + v }
			case "bottom": return { x: -W / 2 + v, y: -H / 2 + u }
			case "top": return { x: -W / 2 + v, y: H / 2 - u }
		}
	}
	const onBoard = m.body.h / 2 + m.padAreaTop + MODULE_EDGE_MM
	const [w, h] = edge === "left" || edge === "right" ? [onBoard, m.body.w] : [m.body.w, onBoard]
	const half = m.body.w / 2 + EDGE_MARGIN_MM
	for (let k = 0; k <= span / GRID_MM; k++) {
		const v = span / 2 + (k % 2 === 0 ? k / 2 : -(k + 1) / 2) * GRID_MM
		if (v < half || v > span - half) continue
		const box = frame(depth - onBoard / 2, v)
		const b = { x: box.x, y: box.y, w, h }
		if (placed.every((o) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2) >= gapMm) && keepouts.every((o) => !overlaps(b, o))) return true
	}
	return false
}

// A chip package's land pattern from its profile, plus 0.5 mm of courtyard around the pads.
function packageSize(footprint: string): [number, number] | null {
	const e = loadProfiles().find((p) => p.package.footprint === footprint)?.package.extentMm
	return e ? [e.w + 0.5, e.h + 0.5] : quadSize(footprint)
}

// A quad package whose footprint string states its size (qfn28_w5.8mm_h5.8mm_…: w and h toe to toe, as tscircuit draws
// it) plus 0.25 mm a side. Before (26 Nov 2026) an unlisted one got the 3 × 3 mm default: the CNC's four TMC2209s
// (pads 5.6 mm across) were placed on top of their capacitors and each other, and every board build failed on
// overlapping courtyards.
export function quadSize(footprint: string): [number, number] | null {
	const m = /^(?:lqfp|qfn)\d+_w([\d.]+)mm_h([\d.]+)mm/.exec(footprint)
	return m ? [Number(m[1]) + 0.5, Number(m[2]) + 0.5] : null
}

// A dual-row IC's extent at rotation 0 from its own land pattern (icPinOffset's pad rows, padGeometry's pads) plus a
// 0.25 mm courtyard each side (IPC-7351's nominal): the pads across x, the rows along y. The placement table keeps the
// DRV8833's TSSOP-16 at 7.9 mm across (the rover layouts are tuned to it and build clean), but its pads reach 9.3 mm: an
// unplated hole judged by the table box landed in its courtyard, 0.14 mm from pad 9 (the 60×21 rover: 2 DRC errors
// whichever router routed it, 17 Nov 2026). What a hole must clear is this extent.
// Small parts whose placement box is smaller than their pads + 0.25 mm a side, measured from the pads in circuit.json of
// the real runs' boards (17 Nov 2026 audit): the edge is judged by these (copperExtent), the parts' gaps stay on the box.
// The XT60PW-M battery plug: pads + 0.25 mm 9.6 mm across (its box 9.4), measured on a mock Eurobot's board, 20 Nov 2026.
// The SPM7054 inductor (the SY8368A's): pads 8.8 mm overall + 0.25 mm a side = 9.3, its box 8.8 (same audit).
// Over every component of the saved boards, generated support parts too (20 Nov 2026): 0805 capacitors (pads 3.35 mm
// along, the default box 3) and SOT-23 (as SOT-23-5).
const PAD_EXTENT: Record<string, [number, number]> = { "0805": [3.35, 1.9], sot23: [4.1, 3.0], spm7054: [9.3, 7.6], xt60pw_m: [9.6, 17.0], sot23_5: [4.1, 3.0], sot23_6: [4.1, 3.0], sot363: [3.2, 2.6], "sod123_p3.24mm_pl0.8mm_pw1mm": [4.54, 1.5], "0402": [2.1, 1.1] }
// A part's copper and courtyard extent at rotation 0, where it is more than its placement box: a dual-row IC's from its own
// pin geometry, a small part's from the audit table. Null: the box already covers it.
export const copperExtent = (footprint: string): [number, number] | null => dualRowExtent(makerLand(footprint)) ?? PAD_EXTENT[makerLand(footprint)] ?? null

export function dualRowExtent(footprint: string): [number, number] | null {
	const m = /^(tssop|soic)(\d+)(?:_w([\d.]+)mm)?(?:_p([\d.]+)mm)?/.exec(footprint)
	if (!m) return null
	const d = DUAL_ROW_DEFAULTS[m[1] as "tssop" | "soic"]
	const n = Number(m[2]), w = Number(m[3] ?? d.w), p = Number(m[4] ?? d.p)
	const pad = padGeometry(footprint)
	const x = w / 2 + pad.out + pad.l / 2, y = ((n / 2 - 1) / 2) * p + pad.w / 2 // the pads' outer ends, the rows' ends
	return [+(2 * x + 0.5).toFixed(2), +(2 * y + 0.5).toFixed(2)]
}

// A footprint's placement box at rotation 0 (the table, a chip profile's package, or the default), for audits.
export const footprintBox = (footprint: string): [number, number] => FOOTPRINT_SIZE[makerLand(footprint)] ?? packageSize(footprint) ?? DEFAULT_SIZE

function sizeAt(footprint: string, rotation: number): [number, number] {
	const [w, h] = FOOTPRINT_SIZE[makerLand(footprint)] ?? packageSize(footprint) ?? DEFAULT_SIZE
	return Math.abs(rotation) % 180 === 90 ? [h, w] : [w, h]
}

// Distance from the USB-C connector centre to the LDO target; 8 mm routed cleanly at every tested width (45–70 mm).
export const LDO_FROM_USB_MM = 8

export interface PlacementOptions {
	// Parts placed before the rest (after the engineer's and the connectors): the layout's second try for a part the first
	// left without a spot (layoutUncached).
	early?: string[]
	// The gap kept between two parts' boxes, in mm (default GAP_MM, 1.5): the tight-first experiment places at 1.0 mm
	// and keeps the wider gap as the retry (backlog "Tighter part spacing, proven by the router").
	gapMm?: number
	// The module antenna's keep-out depth in mm: no part within it of the antenna's edge, across the module's width plus
	// it either side (Espressif recommends 15 mm). Unset: the deepest of ANTENNA_CLEAR_MM that places everything (layoutBoard);
	// 0: none.
	antennaClearMm?: number
	// Place only, no autorouting: the board goes to Freerouting instead (src/tools/freerouting.ts).
	routingDisabled?: boolean
	// Place the pin parts of a SOT-23 and of the generator's own land patterns (the IMU, SO8E) beside their own pins
	// (sotPinOffset, ownPadOffset), not at the chip. Tried only after the layouts without it (board.ts): on by default it
	// moved a rover's LDO and charger parts 1-2 mm and its tscircuit layouts stopped routing (rover mock 26 Nov 2026:
	// board 43 → 106 s through Freerouting); the arm's AP63205 BST capacitor needs it (14.56 mm from its pin without).
	pinPads?: boolean
	// The same, for these parts only: the reach-triggered second layout (layoutBoard, the user's yes to the capacitor
	// placement fix, 2 Dec 2026).
	pinPadRefs?: string[]
	// A switcher's added inductor on a spot beside its switch pin, reserved when the switcher is placed (BRI-189). Only in
	// layoutBoard's blind owners' layout, judged there: in the far capacitors' pads layout the printer mock 3's L1 beside
	// U8's SW split VMOT_SW on In2, and the judge's fall back to the first layout left ten capacitors far.
	switchInductors?: boolean
	// Every switcher placed where its inductor has a spot round its SW pad (by the real pad), that spot reserved (a pin
	// capacitor may still take it), and the inductor placed after every pin capacitor (BRI-189 B, lead-2, 10 Dec 2026). A
	// candidate in layoutBoard's decision, kept only when it breaks no rule the layout it replaces met: as the plain
	// layout it moved the switchers, and the mill's BOOT-SW capacitor C46 and printer mock 3's C37 went far.
	inductorRoom?: boolean
	// How far a series power switch sits from its feed toward the centre, mm. Unset: on the feed, then SWITCH_STEP_MM
	// when that leaves its output rail in pieces on the power layer (layoutUncached).
	switchStepMm?: number
	// The keep box before a many-load switch's output pads, mm (SWITCH_EXIT_MM when unset; 0: none). layoutUncached tries both.
	switchExitMm?: number
	// Distance from the USB-C connector centre to the LDO target.
	ldoFromUsbMm?: number
	// Routing keepouts at the USB-C locating holes. Off by default: on some layouts J1's own pad traces run too close
	// to them and tscircuit refuses the build (the 45 mm logger), so the board build tries them only after a layout
	// routes with DRC errors.
	usbKeepouts?: boolean
	// false: the board without the debug footprint (its spot stays reserved). The board build's last attempt, when the
	// board doesn't route with it.
	debugPort?: false
	// true: a part's pin capacitors may lie along its pads (alongPads), whichever orientation and order keeps their
	// traces shortest. Off by default: pointing out from the pads is what has routed on every scripted board, and along
	// the pads two capacitors' traces must pass each other's pads (the 43×28 rover: VCP's 7.2 mm against 5, 15 Nov
	// 2026). The board build tries it next when the default layout's trace runs past its bound (the 42×29 rover with U5
	// turned 180°, where pointing out GND's trace ran 14.7 mm).
	capsAlong?: boolean
	// true: the traces of a capacitor wired between two pins of one part are drawn by the generator (capPaths), not left
	// to the router. A retry, not the default: drawn first, they shift every other route, and boards that routed clean
	// lost their debug footprint to traces beside its holes (the 43×28 rover, 47 s → 201 s, 15 Nov 2026).
	drawCaps?: boolean
	// mm of routing room kept free of other parts around a part's pin-capacitor group (an experiment; 0 or absent: none).
	capChannelMm?: number
}

// Board mounting holes for M2 screws: 2.2 mm clearance holes, centred 3 mm in from each corner. Nothing is placed
// within the 5.5 mm keep-out square (an M2 pan head is 3.8 mm). The enclosure puts a standoff under each one.
export const MOUNTING_HOLE = { diameterMm: 2.2, insetMm: 3, keepoutMm: 5.5 }

export interface MountingHole {
	ref: string
	x: number // board-centred, like pcbX/pcbY
	y: number
	diameterMm: number
}

// A connector footprint's length along its edge as tscircuit judges a board, where that is longer than its box
// (FOOTPRINT_SIZE): the larger of its courtyard and its copper (pads and plated holes) plus the 0.2 mm copper-to-edge
// clearance on both ends, measured from tscircuit's circuit.json (16 Nov 2026). The JST SH 4-pin: courtyard 7.8 mm (its
// box is its 6.8 mm pads; real rover run 6's JT1 0.4 mm past the edge). The USB-C: copper 10.65 mm (its pads and shell
// tabs' plated holes) + 0.4 = 11.05 mm, courtyard 10.35, box 9.84 (real run 11: J1 at bottom@30 mm on a 35 mm edge,
// "extends outside board boundaries by 0.18mm", plated holes 0.075 mm from the edge, both board builds failed).
export const COPPER_EDGE_MM = 0.2
export const COURTYARD_ALONG_MM: Record<string, number> = { jst4_sh: 7.8, usbcmidmount: 10.65 + 2 * COPPER_EDGE_MM }
// Each connector's length along its edge as tscircuit judges it: its box's, or its courtyard's where that is longer.
export function connectorAlongMm(s: ContractSnapshot, ref: string, boxAlong: number): number {
	const c = (s.values.connectors ?? []).find((k) => k.ref === ref)
	const part = (s.values.parts ?? []).find((p) => p.ref === ref)
	const footprint = part ? footprintFor(part) : c ? CONNECTOR_FOOTPRINT[c.kind] : undefined
	return Math.max(boxAlong, (footprint && COURTYARD_ALONG_MM[footprint]) || 0)
}

// Each connector's box as tscircuit judges it: along its edge as long as connectorAlongMm (its courtyard, or its copper
// plus the edge clearance), across it as its box. Two connectors on adjacent edges at a corner overlap by these (real run
// 14, Eurobot: "Courtyard of J2 overlaps with courtyard of JT1" four times, "J1 overlaps JT1" once, while their boxes
// cleared each other, 16 Nov 2026).
export function connectorExtents(s: ContractSnapshot, W: number, H: number): Placed[] {
	const connectors = s.values.connectors ?? []
	return connectorBoxes(s, W, H).map((b) => {
		const c = connectors.find((k) => k.ref === b.ref)
		const alongX = c?.edge === "top" || c?.edge === "bottom"
		return alongX ? { ...b, w: connectorAlongMm(s, b.ref, b.w) } : { ...b, h: connectorAlongMm(s, b.ref, b.h) }
	})
}

export function connectorBoxes(s: ContractSnapshot, W: number, H: number): Placed[] {
	const { parts = [], connectors = [] } = s.values
	return connectors.map((c) => {
		const part = parts.find((p) => p.ref === c.ref)
		const footprint = part ? footprintFor(part) : CONNECTOR_FOOTPRINT[c.kind]
		const rotation = edgeRotation(c, footprint)
		const [w, h] = sizeAt(footprint, rotation)
		const { x, y } = connectorPosition(c, W, H, footprint)
		const { dx, dy } = offsetAt(footprint, rotation)
		return { ref: c.ref, x: x + dx, y: y + dy, w, h, rotation }
	})
}

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
	Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2

// The corner holes the board gets: H1 bottom-left, H2 bottom-right, H3 top-left, H4 top-right. A corner whose
// keep-out a connector already covers gets no hole, so the enclosure gets no standoff there either.
export function mountingHoles(s: ContractSnapshot): MountingHole[] {
	const { outline } = s.values
	if (!outline) return []
	const [W, H] = [outline.widthMm, outline.heightMm]
	// A board that must match another's mounting pattern (a HAT on a bought module) drills that pattern, as given.
	// A diameter the pattern doesn't give (null) is the default hole; a zero or negative one is an error, not a hole.
	if (outline.holes?.length)
		return outline.holes.map((h, i) => {
			if (h.dia != null && !(h.dia > 0)) throw new Error(`outline.holes[${i}] at (${h.x}, ${h.y}) mm has diameter ${h.dia} mm: a mounting hole needs a positive diameter (or null for the default Ø${MOUNTING_HOLE.diameterMm} mm)`)
			return { ref: `H${i + 1}`, x: +(h.x - W / 2).toFixed(3), y: +(h.y - H / 2).toFixed(3), diameterMm: h.dia ?? MOUNTING_HOLE.diameterMm }
		})
	const dx = W / 2 - MOUNTING_HOLE.insetMm
	const dy = H / 2 - MOUNTING_HOLE.insetMm
	const corners = [[-dx, -dy], [dx, -dy], [-dx, dy], [dx, dy]]
	const taken = connectorBoxes(s, W, H)
	const k = MOUNTING_HOLE.keepoutMm
	return corners
		.map(([x, y], i) => ({ ref: `H${i + 1}`, x: +x.toFixed(3), y: +y.toFixed(3), diameterMm: MOUNTING_HOLE.diameterMm }))
		.filter((h) => !taken.some((b) => overlaps(b, { x: h.x, y: h.y, w: k, h: k })))
}

// Where the board generator places each part with this role, in the contract frame (origin at the board's
// bottom-left corner). The case and the stub builders read positions from here, so they agree with the board.
// placed: the layout the caller is working on (bottom pads for a given antenna band), else the board's own.
export function placedByRole(s: ContractSnapshot, role: string, placed?: Placed[]): { ref: string; xMm: number; yMm: number; rotation: number }[] {
	const { outline, parts = [] } = s.values
	const refs = new Set(parts.filter((p) => p.role === role).map((p) => p.ref))
	if (!outline || refs.size === 0) return []
	return (placed ?? placeParts(s)).filter((p) => refs.has(p.ref)).map((p) => ({ ref: p.ref, xMm: (p.ox ?? p.x) + outline.widthMm / 2, yMm: (p.oy ?? p.y) + outline.heightMm / 2, rotation: p.rotation }))
}

// Each bottom-port microphone's sound hole, in the contract frame: MIC_PORT turned by the part's rotation.
export function micPorts(s: ContractSnapshot, placed?: Placed[]): { ref: string; xMm: number; yMm: number }[] {
	return placedByRole(s, "microphone", placed).map((p) => {
		const r = (p.rotation * Math.PI) / 180
		const dx = MIC_PORT.x * Math.cos(r) - MIC_PORT.y * Math.sin(r)
		const dy = MIC_PORT.x * Math.sin(r) + MIC_PORT.y * Math.cos(r)
		return { ref: p.ref, xMm: +(p.xMm + dx).toFixed(3), yMm: +(p.yMm + dy).toFixed(3) }
	})
}

export function placeParts(s: ContractSnapshot, opts: PlacementOptions = {}): Placed[] {
	return layoutBoard(s, opts).parts
}

// The parts' placement and, after them, the debug footprint's spot (debugPort): it is reserved like a part, so no top
// part sits over its holes (they go through the board) and the smallest board has room for it. It is not a part and is
// not in parts. On the underside it must also stay clear of the USB-C connector (its routing, TEST_PAD.usbClearMm)
// and, on a board without mounting holes, of the fixture's corner supports.
export type Layout = { parts: Placed[]; debug: Placed | null; blocked: { ref: string; why: string }[]; antennaClearMm?: number; antennaZone?: { x: number; y: number; w: number; h: number; module: { x: number; y: number; w: number; h: number } } | null }

function permutations<T>(xs: T[]): T[][] {
	if (xs.length <= 1) return [xs]
	return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

// The same design is laid out again and again: by every check of each event, every agent turn's facts, the case, the
// pads and each probe of the smallest-board search (about 5 s per logger run, the isolation audit, 14 Nov 2026). The
// layout depends only on the design and the options, so it is kept for the last few, keyed on both. Callers get a
// copy: some adjust what they get back.
const LAYOUT_CACHE_SIZE = 256
const layoutCache = new Map<string, Layout>()
// The module antenna's keep-out by default (lead-2's decision, 22 Nov 2026): best effort from Espressif's 15 mm down to a
// 4 mm floor, the deepest that places everything; the floor itself is a must (a board that can't hold 4 mm doesn't place,
// so the minimum board grows for it). The floor is tried first, so a board that can't hold it fails at one layout.
export const ANTENNA_CLEAR_MM = [15, 12, 10, 8, 6, 4]
function antennaLayout(s: ContractSnapshot, opts: PlacementOptions): Layout {
	const count = boardParts(s).length
	const floorMm = ANTENNA_CLEAR_MM.at(-1)!
	const floor = layoutUncached(s, { ...opts, antennaClearMm: floorMm })
	if (floor.parts.length < count) return floor
	// A board grown so the router has room (outline.sizeReason "routing") keeps the floor: the room is the router's. A
	// deeper band took it back as the board grew (6 mm at 45×29, 12 at 49×29, 15 at 53×29 and 55×29), the IMU's
	// capacitors routed long at every width and the mock rover without Freerouting widened to the end, unsettled at r16
	// (OS smoke run 45952251126, 27 Nov 2026; before the keep-out it settled at 55×29).
	if (s.values.outline?.sizeReason?.kind === "routing") return { ...floor, antennaClearMm: floorMm }
	// A deeper band counts only when it leaves no more pin capacitors out of reach than the floor: on run 21's compact
	// board 12 mm placed every part but pushed U2's VDD capacitor 6.55 mm from its pin (5 mm bound), a layout tscircuit
	// refuses, where the floor kept it beside (27 Nov 2026).
	// Measured the same whichever router follows (routingDisabled skips the check): else a Freerouting build's layout
	// differed from tscircuit's for the same board (the arm fixture's In2 pours 13 against its 9 regions, 27 Nov 2026).
	const far = (z: number) => unreachableCaps(s, { ...opts, routingDisabled: undefined, antennaClearMm: z }).length
	const floorFar = far(floorMm)
	// Nor a series switch's output rail in pieces on the power layer where the floor kept it whole: on the CNC at 81x66 the
	// 8 mm band placed every part only with the e-stop Q2 on the jack, VMOT_SW in 2 pieces of In2, its stepped layout one
	// part short, where the floor's stepped layout placed all and kept VMOT_SW whole (the spindle driver's input pull-down,
	// one more part, 4 Dec 2026).
	const splits = (l: Layout) => !checkingSwitch && switchOutputSplit(s, l)
	const floorSplit = splits(floor)
	// Nor more of the bottom pads and the debug footprint without a spot than the floor: they keep out of the band too
	// (bringupPads, the JD1 search), and a band chosen for the parts alone took their room. The scripted logger with a
	// production test at 40×30: the 15 mm band, a strip across the whole board there, placed every part and left the
	// test pads none, so 40 mm was refused where the 4 mm floor held everything (8 Dec 2026). Espressif's guidelines give
	// no base-board distance (their 15 mm is the housing's clearance, esp-hardware-design-guidelines, PCB layout for
	// modules, read 8 Dec 2026): past the floor the band is best effort, and the board's own pads come first.
	const padsLeft = (z: number) => {
		const b = bottomPads(s, { ...opts, antennaClearMm: z })
		return b.unplaced.length + (b.debugUnplaced ? 1 : 0)
	}
	let floorPads: number | null = null
	for (const z of ANTENNA_CLEAR_MM.slice(0, -1)) {
		const l = layoutUncached(s, { ...opts, antennaClearMm: z })
		if (l.parts.length >= count && far(z) <= floorFar && (floorSplit || !splits(l)) && padsLeft(z) <= (floorPads ??= padsLeft(floorMm))) return { ...l, antennaClearMm: z }
	}
	return { ...floor, antennaClearMm: ANTENNA_CLEAR_MM.at(-1) }
}
const knownPads = (opts: PlacementOptions, ref: string): boolean => !!opts.pinPads || !!opts.pinPadRefs?.includes(ref)
// The parts placed by their pads in the reach-triggered layout: the generator's own land patterns and the SOT-23s that
// aren't regulators (a SOT-23 LDO or charger placed by its pads moved a rover's parts and stopped its routing, 26 Nov).
export function padPlacedRefs(s: ContractSnapshot): string[] {
	return (s.values.parts ?? []).filter((p) => p.role !== "ldo" && p.role !== "charger" && (ownPadOffset(footprintFor(p), 1) ?? sotPinOffset(footprintFor(p), 1))).map((p) => p.ref)
}
// Pin capacitors by their pads (design note 2026-12-01-pin-caps-by-pads, "D+B"; the user: "Yes on the capacitor
// placement fix"): a layout that leaves a pin capacitor past its bound is laid out once more with the own-land-pattern
// parts and the non-regulator SOT-23s placed by their pads, and that layout kept when it places every part and leaves
// fewer far capacitors. A layout with no far capacitor is unchanged. Measured layout-only: the CNC 8 → 16 of 32 layouts
// buildable at 84x68 (the first one now #0), the arm 8 → 16 of 16, repeat49 24 → 48 of 48, no working layout moved.
// Power-plane pieces beyond one per net: a layout that splits a rail on the power layer has more.
function planePieces(s: ContractSnapshot, l: Layout): number {
	const regions = powerPlaneRegions(s, new Map(l.parts.map((b) => [b.ref, b])), l.antennaZone ?? null)
	return regions.length - new Set(regions.map((r) => r.net)).size
}
// The reach check lays the board out through layoutBoard: while deciding, it gets the first layout (decidingReach).
let decidingReach = false
// What each design's layout decision chose: the first layout, the one with parts placed by their pads ("pads"), or the
// first with only its far capacitors moved (a layout).
type Decision = "first" | "pads" | Layout
const decided = new Map<string, Decision>()
// Placement only (space.ts placesAll, while the size search asks whether every part fits): the first layout, without
// the far capacitors' moves, the series switch's step or the power plane's judge. Each of those only picks a layout that
// places at least as many parts, so the answer is the same, at a quarter of the placer runs (the printer: 4 a layout).
let placementOnly = false
const placementCache = new Map<string, Layout>()
export function placingOnly<T>(f: () => T): T {
	const was = placementOnly
	placementOnly = true
	try {
		return f()
	} finally {
		placementOnly = was
	}
}
export function layoutBoard(s: ContractSnapshot, opts: PlacementOptions = {}): Layout {
	return withCurrents(s, () => layoutBoardIn(s, opts))
}
function layoutBoardIn(s: ContractSnapshot, opts: PlacementOptions): Layout {
	if (placementOnly) {
		const key = layoutKey(s, opts)
		let hit = placementCache.get(key)
		if (!hit) {
			hit = opts.antennaClearMm === undefined && moduleOf((s.values.parts ?? []).find((p) => p.role === "mcu")) ? antennaLayout(s, opts) : layoutUncached(s, opts)
			if (placementCache.size >= LAYOUT_CACHE_SIZE) placementCache.delete(placementCache.keys().next().value!)
			placementCache.set(key, hit)
		}
		return structuredClone(hit)
	}
	if (opts.pinPads || opts.pinPadRefs || checkingSwitch || decidingReach) return layoutBoardOnce(s, opts)
	const key = layoutKey(s, opts)
	const of = (d: Decision): Layout => (d === "first" ? layoutBoardOnce(s, opts) : d === "pads" ? layoutBoardOnce(s, { ...opts, pinPadRefs: padPlacedRefs(s) }) : structuredClone(d))
	if (decided.get(key) === undefined) {
		decidingReach = true
		let pick: Decision = "first"
		// The chips the picked layout places by their pads (the far capacitors' owners below); the blind-pad layout keeps them.
		let padOwners: string[] = []
		// What the far capacitors' moves picked, before the blind owners' layout below: the judge falls back to it, not to the
		// first layout, when that layout fails (printer mock 3: its far capacitors' local move had all ten in reach; the blind
		// owners' layout split a plane, and the fallback to the first left the ten far, BRI-189).
		let prior: Decision = "first"
		let beforeRoom: Decision = "first"
		let beforeMove: Decision = "first"
		try {
			const first = layoutBoardOnce(s, opts)
			if (currentScope?.s === s) {
				currentScope.layers = boardLayers(s, first.parts)
				layerDecisions.n++
			}
			const far = reachesOn(s, first.parts).filter(capFar).length
			// Each power rail's narrowest neck on the plane: a candidate below may take none under its rail's need (planeNeed,
			// IPC-2221), nor one already under it narrower. Narrower alone is no fault: on slot 10's printer the layout that
			// brought U8's BOOT-SW capacitor into reach took VMOT_SW's neck from 5 to 4 mm, against 0.35 mm needed.
			const need = planeNeed(s)
			// The fuse stubs a candidate takes off their plugs, against the layout it would replace: "HOTEND_F 9.6 mm over 6.8".
			const offPlug = (base: Layout, alt: Layout) => {
				const was = fuseStubGaps(s, base.parts)
				return [...fuseStubGaps(s, alt.parts)].filter(([n, g]) => g.gap > g.bound && (was.get(n)?.gap ?? Infinity) <= (was.get(n)?.bound ?? 0)).map(([n, g]) => `${n} ${g.gap.toFixed(1)} mm over ${g.bound.toFixed(1)}`).join(", ")
			}
			const neckOk = (nb: Map<string, number>, na: Map<string, number>, n: string, mm: number) => (na.get(n) ?? 0) >= Math.min(mm, need.get(n) ?? 0) - 1e-6
			const necks = (l: Layout) => {
				const m = new Map<string, number>()
				for (const r of powerPlaneRegions(s, new Map(l.parts.map((b) => [b.ref, b])), l.antennaZone ?? null)) m.set(r.net, Math.min(m.get(r.net) ?? Infinity, r.neckMm))
				return m
			}
			if (far) {
				// The local move first: only the far capacitors move, everything else stays where the first layout put it. It is
				// kept even when some capacitor stays far (cnc3-real's C31 wedged between Q2 and J2): the layout with parts
				// placed by their pads moved 38-78 parts on the CNC, arm and printer and stopped cnc3-real's routing (2 Dec).
				// That layout only when the local move places none.
				const local = movedFarCaps(s, first, opts.gapMm)
				if (local) pick = local
				const refs = local ? [] : padPlacedRefs(s)
				if (refs.length) {
					const alt = layoutBoardOnce(s, { ...opts, pinPadRefs: refs })
					if (alt.parts.length >= first.parts.length && reachesOn(s, alt.parts).filter(capFar).length < far) pick = "pads"
				}
				// Capacitors the local move left far (a chip's pin side taken by other parts: cnc3-real's Q2 gate-drain C31 under
				// J2, U10's bootstrap C40 under R16 and C38): their own chips placed by their pads, before the parts that took
				// the room, then the local move. Only those chips: all seven pad-placed parts moved 45 of the CNC's 96 parts, these
				// two 19, and every capacitor reached (3 Dec 2026). A far switching capacitor is an electrical fault (ringing, a
				// regulator that may not start), not a trace length (lead-2, 2 Dec 2026).
				const left = local ? reachesOn(s, local.parts).filter(capFar) : []
				if (left.length) {
					const owners = [...new Set(left.map((c) => /^\.(\S+) >/.exec(c.to)?.[1]).filter((r): r is string => !!r))]
					const alt = layoutBoardOnce(s, { ...opts, pinPadRefs: owners })
					const near = movedFarCaps(s, alt, opts.gapMm) ?? alt
					if (near.parts.length >= first.parts.length && reachesOn(s, near.parts).filter(capFar).length < left.length) {
						pick = near
						padOwners = owners
					}
				}
			}
			// A part on the generator's own land pattern has its pads unknown to the first layout (knownPads), so its own pin
			// capacitors get no spot beside their pins and go beside the part's centre: inside the bound, so nothing above
			// runs. The logger's AHT20 (aht20_dfn6) put its 10 uF 4.27 mm from VDD in a straight line, and tscircuit routed
			// it 5.9-28 mm at every width 45-70 mm (lead-5's board-build.int, 10 Dec 2026). Those owners placed by their pads,
			// kept when their capacitors come nearer and no capacitor goes far; the layer and plane judge below still applies
			// (placed that way for every such owner, the arm's VSERVO3 fell in 2 pieces at 76x55: lead-2, 10 Dec 2026).
			// After the far capacitors' moves above, compared with what they picked.
			prior = pick
			if (pick !== "pads") {
				const blind = blindPadOwners(s)
				if (blind.length) {
					const base = pick === "first" ? first : pick
					// A switcher's inductor to its switch pin counts too (BRI-189): capacitors alone, a layout that brought the
					// printer's L1 beside U8's SW pin was no nearer, and one that moved it 43 mm off no farther.
					const mm = (l: Layout) =>
						reachesOn(s, l.parts).filter((c) => blind.some((ref) => c.to.startsWith(`.${ref} >`))).reduce((t, c) => t + c.straightMm, 0) +
						inductorReaches(s, l.parts).filter((r) => blind.includes(r.chip)).reduce((t, r) => t + r.mm, 0)
					const inductorsFar = (l: Layout) => inductorReaches(s, l.parts).filter(inductorFar).length
					// One candidate, without the switchers' inductors beside their SW pins (cad's): that second try, kept only on the
					// arm mock (L3 9.4 mm where the inductor move gives 9.9, both in reach), cost every layout one more placer run
					// (slot 12b: cnc 1495 -> 2680 s; lead-2, 10 Dec 2026). The inductor-room layout below brings them in.
					for (const switchInductors of [false]) {
						// With the picked layout's own pad-placed chips: without them cnc3-real's Q2 and U10 went back to their boxes and
						// 45 of its 96 parts moved (the layout that stopped its routing; test:light, 10 Dec 2026).
						const placed = layoutBoardOnce(s, { ...opts, pinPadRefs: [...new Set([...padOwners, ...blind])], switchInductors })
						const alt = movedFarCaps(s, placed, opts.gapMm) ?? placed
						// No more parts disturbed than the far capacitors' move disturbed: parts that moved off the first layout, the
						// blind owners, their own pin capacitors and their switch inductors aside, at most the base's count plus
						// BLIND_MOVE_MARGIN. The CNC's blind owners (its drivers U7-U9 too) moved 45 of 96 parts, the layout that stopped
						// its routing (lead-2, 10 Dec).
						const own = new Set([...blind, ...reachesOn(s, first.parts).filter((c) => blind.some((ref) => c.to.startsWith(`.${ref} >`))).map((c) => c.cap), ...inductorReaches(s, first.parts).filter((r) => blind.includes(r.chip)).map((r) => r.inductor)])
						const at = new Map(first.parts.map((p) => [p.ref, p]))
						const moved = (l: Layout) => l.parts.filter((p) => { const f = at.get(p.ref); return !own.has(p.ref) && (!f || f.x !== p.x || f.y !== p.y || f.rotation !== p.rotation) }).length
						const [mBase, mAlt] = [moved(base), moved(alt)]
						// And no inductor farther than it was, by over 0.5 mm: the sum alone took the arm's L4 from 41.0 to 3.9 mm
						// and its L3 from 27.9 to 45.0 (BRI-189, lead-2).
						const was = new Map(inductorReaches(s, base.parts).map((r) => [`${r.inductor}.${r.pin}`, r.mm]))
						const noWorse = inductorReaches(s, alt.parts).every((r) => r.mm <= (was.get(`${r.inductor}.${r.pin}`) ?? Infinity) + 0.5)
						// Nor a placement rule the layout it replaces met: each fuse at its plug (fuseStubGaps). The blind owners'
						// layout took the printer's HOTEND_F stub (F3 to J4) from in bound to 9.56 mm over its 6.79 (lead-2, 10 Dec 2026).
						const stubOk = (l: Layout) => new Set([...fuseStubGaps(s, l.parts)].filter(([, g]) => g.gap <= g.bound).map(([n]) => n))
						const stubsKept = [...stubOk(base)].every((n) => stubOk(alt).has(n))
						const nb = necks(base), na = necks(alt)
						const necksKept = [...nb].every(([n, mm]) => neckOk(nb, na, n, mm))
						const capFarN = (l: Layout) => reachesOn(s, l.parts).filter(capFar).length
						// Each rule the layout breaks, named in its verdict (lead-2: each verdict in blindPadReasons).
						const broken = [
							alt.parts.length < base.parts.length && "a part lost",
							reachesOn(s, alt.parts).filter(capFar).length > reachesOn(s, base.parts).filter(capFar).length && "more capacitors far",
							inductorsFar(alt) > inductorsFar(base) && "more inductors far",
							!noWorse && `an inductor farther (${inductorReaches(s, alt.parts).filter((r) => r.mm > (was.get(`${r.inductor}.${r.pin}`) ?? Infinity) + 0.5).map((r) => `${r.inductor} ${was.get(`${r.inductor}.${r.pin}`)!.toFixed(1)} -> ${r.mm.toFixed(1)} mm`).join(", ")})`,
							!stubsKept && `a fuse off its plug (${offPlug(base, alt)})`,
							!necksKept && `a plane neck under its need (${[...nb].filter(([n, mm]) => !neckOk(nb, na, n, mm)).map(([n, mm]) => `${n} ${mm} -> ${na.get(n) ?? 0} mm, need ${need.get(n) ?? 0}`).join(", ")})`,
							!(mm(alt) < mm(base) - 0.5) && "no nearer",
						].filter((x): x is string => !!x)
						const better = broken.length === 0
						const ok = better && mAlt <= mBase + BLIND_MOVE_MARGIN
						blindPadReasons.set(key, [switchInductors ? undefined : blindPadReasons.get(key), `${blind.join(",")} by their pads${switchInductors ? ", inductors beside SW" : ""}: ${ok ? "kept" : better ? "rejected" : broken.join(", ")}; ${mAlt} other part(s) moved vs ${mBase} by the far-capacitor move (margin ${BLIND_MOVE_MARGIN}); own-cap mm ${mm(alt).toFixed(1)} vs ${mm(base).toFixed(1)}; far capacitors ${capFarN(alt)} vs ${capFarN(base)}`].filter(Boolean).join(" | "))
						if (blindPadReasons.size > LAYOUT_CACHE_SIZE) blindPadReasons.delete(blindPadReasons.keys().next().value!)
						if (ok) {
							pick = alt
							break
						}
					}
				}
			}
			// The inductor-room layout (inductorRoom, BRI-189 B): every switcher where its inductor has a spot beside its SW
			// pad. Kept only when it breaks no rule the pick met: no capacitor from in reach to far, no inductor farther (by
			// over 0.5 mm) and one nearer, each fuse at its plug, no part lost; the layer and plane judge below still applies.
			beforeRoom = pick
			if (inductorReaches(s, first.parts).length || pinEndedSupports(s).some((sp) => sp.added && sp.spec.kind === "inductor")) {
				const base = pick === "first" ? first : pick === "pads" ? layoutBoardOnce(s, { ...opts, pinPadRefs: padPlacedRefs(s) }) : pick
				// Through the far capacitors' own steps, as the first layout went: the local move, then the chips of what it
				// left far placed by their pads (the printer's U8 BOOT-SW capacitor C48 was far after the local move alone).
				// The switchers by their real pads too: by the box alone, the mill's U11 BOOT-SW capacitor C46 had no spot
				// between its pads and went 8.9 mm from BOOT.
				const switchers = [...new Set(pinEndedSupports(s).filter((sp) => sp.added && sp.spec.kind === "inductor" && SWITCHER_ROLES.has((s.values.parts ?? []).find((p) => p.ref === sp.near)?.role ?? "")).map((sp) => sp.near))]
				const ro = { ...opts, inductorRoom: true, pinPadRefs: switchers }
				const placed = layoutBoardOnce(s, ro)
				let alt = movedFarCaps(s, placed, opts.gapMm) ?? placed
				const left = reachesOn(s, alt.parts).filter(capFar)
				if (left.length) {
					const owners = [...new Set(left.map((c) => /^\.(\S+) >/.exec(c.to)?.[1]).filter((r): r is string => !!r))]
					const o2 = layoutBoardOnce(s, { ...ro, pinPadRefs: [...new Set([...switchers, ...owners])] })
					const near = movedFarCaps(s, o2, opts.gapMm) ?? o2
					if (near.parts.length >= alt.parts.length && reachesOn(s, near.parts).filter(capFar).length < left.length) alt = near
				}
				const farOf = (l: Layout) => new Set(reachesOn(s, l.parts).filter(capFar).map((c) => c.label))
				const [farBase, farAlt] = [farOf(base), farOf(alt)]
				const was = new Map(inductorReaches(s, base.parts).map((r) => [`${r.inductor}.${r.pin}`, r.mm]))
				const now = inductorReaches(s, alt.parts)
				const stubOk = (l: Layout) => new Set([...fuseStubGaps(s, l.parts)].filter(([, g]) => g.gap <= g.bound).map(([n]) => n))
				const [stubBase, stubAlt] = [stubOk(base), stubOk(alt)]
				const capsKept = [...farAlt].every((c) => farBase.has(c))
				const noWorse = now.every((r) => r.mm <= (was.get(`${r.inductor}.${r.pin}`) ?? Infinity) + 0.5)
				const nearer = now.some((r) => r.mm < (was.get(`${r.inductor}.${r.pin}`) ?? Infinity) - 0.5)
				const stubsKept = [...stubBase].every((n) => stubAlt.has(n))
				const [neckBase, neckAlt] = [necks(base), necks(alt)]
				const necksKept = [...neckBase].every(([n, mm]) => neckOk(neckBase, neckAlt, n, mm))
				const ok = alt.parts.length >= base.parts.length && capsKept && noWorse && nearer && stubsKept && necksKept
				const say = `inductor room: ${ok ? "kept" : "rejected"}; ${now.map((r) => `${r.inductor} ${(was.get(`${r.inductor}.${r.pin}`) ?? NaN).toFixed(1)} -> ${r.mm.toFixed(1)} mm`).join(", ")}${capsKept ? "" : `; far ${[...farAlt].filter((c) => !farBase.has(c)).join(", ")}`}${stubsKept ? "" : `; a fuse off its plug (${offPlug(base, alt)})`}${necksKept ? "" : `; a plane neck under its need (${[...neckBase].filter(([n, mm]) => !neckOk(neckBase, neckAlt, n, mm)).map(([n, mm]) => `${n} ${mm} -> ${neckAlt.get(n) ?? 0} mm`).join(", ")})`}`
				blindPadReasons.set(key, [blindPadReasons.get(key), say].filter(Boolean).join(" | "))
				if (ok) pick = alt
			}
			// A far switcher inductor moved alone (movedFarInductors), kept on the same terms as the room layout.
			beforeMove = pick
			{
				const base = pick === "first" ? first : pick === "pads" ? layoutBoardOnce(s, { ...opts, pinPadRefs: padPlacedRefs(s) }) : pick
				const alt = inductorReaches(s, base.parts).some(inductorFar) ? movedFarInductors(s, base, opts.gapMm) : null
				if (alt) {
					const [nb, na] = [necks(base), necks(alt)]
					const necksKept = [...nb].every(([n, mm]) => neckOk(nb, na, n, mm))
					const was = new Map(inductorReaches(s, base.parts).map((r) => [`${r.inductor}.${r.pin}`, r.mm]))
					const now = inductorReaches(s, alt.parts)
					const ok = alt.parts.length >= base.parts.length && necksKept && now.every((r) => r.mm <= (was.get(`${r.inductor}.${r.pin}`) ?? Infinity) + 0.5)
					blindPadReasons.set(key, [blindPadReasons.get(key), `inductor move: ${ok ? "kept" : "rejected"}; ${now.filter((r) => (was.get(`${r.inductor}.${r.pin}`) ?? 0) !== r.mm).map((r) => `${r.inductor} ${was.get(`${r.inductor}.${r.pin}`)?.toFixed(1)} -> ${r.mm.toFixed(1)} mm`).join(", ")}${necksKept ? "" : "; a plane neck under its need"}`].filter(Boolean).join(" | "))
					if (ok) pick = alt
				}
			}
		} finally {
			decidingReach = false
		}
		// Not a layout that needs more layers or cuts a power plane in more pieces: on the 78x55 gallery arm the pads layout
		// took the layer estimate from 2 to 4, with VSERVO3 in 5 pieces. The layer count lays the board out again
		// (boardLayers), outside the guard: each layout is judged with itself as the decided one.
		if (pick !== "first") {
			const judge = (d: Decision) => {
				decided.set(key, d)
				return { layers: boardLayers(s).layers, pieces: planePieces(s, of(d)) }
			}
			const a = judge("first")
			const passes = (d: Decision) => {
				const b = judge(d)
				return b.layers <= a.layers && b.pieces <= a.pieces
			}
			if (!passes(pick)) pick = [beforeMove, beforeRoom, prior].find((d) => d !== pick && d !== "first" && passes(d)) ?? "first"
		}
		if (decided.size >= LAYOUT_CACHE_SIZE) decided.delete(decided.keys().next().value!)
		decided.set(key, pick)
	}
	return of(decided.get(key)!)
}
// The one place a part's own pad table reaches the plain layout (lead-2, 10 Dec 2026: cad's pin capacitors and lead-4's
// switcher inductors share it, not each its own patch). The plain layout trusts no package's own pad table (knownPads),
// so besidePin is null for its pins; these owners are laid out again with pinPadRefs in layoutBoard's decision, which
// keeps that layout only when their parts come nearer and nothing else gets worse. Today: own-pattern parts with an added
// pin capacitor; a support kind that needs its owner's pins too joins here (and in the decision's distance).
// Each pin capacitor's own part (cap ref -> owner ref): the placer reserves it beside its pin and lets it sit
// CHIP_GAP_MM from that part (place's hug); from every other part it keeps the parts' gap. Tests judge spacing by this.
export function pinCapOwners(s: ContractSnapshot): Map<string, string> {
	return new Map(pinEndedSupports(s).filter((sp) => sp.spec.kind === "capacitor" && "ref" in sp.a).map((sp) => [sp.ref, (sp.a as { ref: string }).ref]))
}
// The blind-pad layout's verdict per layout key: what it moved against the far-capacitor move, kept or rejected.
export const blindPadReasons = new Map<string, string>()
const BLIND_MOVE_MARGIN = 2
export function blindPadOwners(s: ContractSnapshot): string[] {
	const crystal = boardCrystal(s)?.ref
	const supports = pinEndedSupports(s)
	const refs = new Set(supports.filter((sp) => sp.added && sp.spec.kind === "capacitor" && "ref" in sp.a && sp.near !== crystal).map((sp) => (sp.a as { ref: string }).ref))
	// A switcher whose inductor the generator adds (BRI-189): the inductor goes beside its switch pin only when the pin's pad is known.
	const switchers = new Set((s.values.parts ?? []).filter((p) => SWITCHER_ROLES.has(p.role ?? "")).map((p) => p.ref))
	for (const sp of supports) if (sp.added && sp.spec.kind === "inductor" && sp.near && switchers.has(sp.near)) refs.add(sp.near)
	return [...refs].filter((ref) => {
		const part = (s.values.parts ?? []).find((p) => p.ref === ref)
		return !!part && !!ownPadOffset(footprintFor(part), 1)
	})
}
const layoutKey = (s: ContractSnapshot, opts: PlacementOptions) => JSON.stringify(s.values) + "\u0000" + JSON.stringify(opts) + "\u0000" + measuredLayersKey(s)
function layoutBoardOnce(s: ContractSnapshot, opts: PlacementOptions): Layout {
	// The layout depends on the layer count where a series switch's rail is checked on the power layer (layoutUncached),
	// and a build measured to need 4 layers says so outside the contract (layerShortfalls): the key carries it, or the
	// 4-layer build reused the layout cached on 2 (the printer mock's VMOT_SW island survived its fix that way).
	const key = layoutKey(s, opts)
	const hit = layoutCache.get(key)
	if (hit) {
		layoutCache.delete(key)
		layoutCache.set(key, hit)
		return structuredClone(hit)
	}
	const fresh = opts.antennaClearMm === undefined && moduleOf((s.values.parts ?? []).find((p) => p.role === "mcu")) ? antennaLayout(s, opts) : layoutUncached(s, opts)
	if (layoutCache.size >= LAYOUT_CACHE_SIZE) layoutCache.delete(layoutCache.keys().next().value!)
	layoutCache.set(key, structuredClone(fresh))
	return fresh
}

// A part the layout left without a spot is placed again ahead of the others, once, and that layout kept when it places
// more. The parts go in a fixed order (owners, then their pin parts, then the rest), and a big part last in it found the
// board taken by small ones: the Eurobot 19b's 5 V buck module (U7, 11.2×3.6 mm) at 52×25 once the motor driver U5,
// its capacitors 0.5 mm off its pads (29 Nov 2026), took the left side U7 had held; its minimum board went to 49×32.
// The series power switches (lead-2, 28 Nov 2026): a part with pins on two wide rails, the input (the rail a connector
// brings in, on it alone; else the one with fewer pads) and the output (which goes on to the rest). By pads alone the
// printer's VMOT (12) and VMOT_SW (13) were one pad apart: a jack with one more VIN pin would have flipped it.
// supplies: the rails a supply's plug brings in, before any switch passes one on.
export function seriesSwitches(s: ContractSnapshot): { railsOf: Map<string, Set<string>>; switches: { ref: string; input: string; output: string }[]; supplies: Set<string> } {
	const wide = new Set([...supplyRailWidths(s)].filter(([n, w]) => n !== "GND" && w > DEFAULT_TRACE_MM).map(([n]) => n))
	const ends = generatedNets(s)
	const railsOf = new Map<string, Set<string>>()
	for (const [net, list] of ends) if (wide.has(net)) for (const e of list) { const r = e.split(".")[0]; railsOf.set(r, (railsOf.get(r) ?? new Set()).add(net)) }
	const jacks = [...(s.values.connectors ?? []).map((c) => c.ref), ...(s.values.parts ?? []).filter((q) => q.role === "connector").map((q) => q.ref)]
	// A rail a connector brings in, or one a switch fed that way passes on (the input fuse's VMOT, BRI-145): with the fuse
	// F2 between the brick's VIN_RAW and VMOT, VMOT was brought by nothing, the printer's heater switch Q7 was judged
	// VHEAT_SW to VMOT by pads, and the e-stop Q2 found no feed and sat mid-board, 0 vias at its pads (7 Dec 2026).
	// Only a supply's plug brings a rail in: its other pins ground, or open. A load's plug on a rail, its return on a net of its
	// own (the CNC's spindle terminal J3: POS on VMOT_SW, NEG on SPINDLE_N through the spindle MOSFET), takes the rail out: as
	// a source, behind the input fuse it turned the e-stop Q2 round (VMOT_SW to VMOT), and Q2 was placed by J3, not behind F2,
	// with VMOT in 2 pieces on In2 (BRI-118, CNC mock slot 13, 10 Dec 2026).
	const partOf = new Map((s.values.parts ?? []).map((q) => [q.ref, q]))
	const supplyPlug = (r: string) => {
		const q = partOf.get(r)
		if (!q?.nets) return true
		const rails = railsOf.get(r)!
		return Object.values(q.nets).every((n) => { const net = String(n).replace(/^@/, ""); return rails.has(net) || net === "GND" || net === "" })
	}
	const brought = new Set([...railsOf].filter(([r, n]) => jacks.includes(r) && n.size === 1 && supplyPlug(r)).flatMap(([, n]) => [...n]))
	const supplies = new Set(brought)
	const two = boardParts(s).filter((p) => railsOf.get(p.ref)?.size === 2)
	// The part says its own direction first (lead-2, 10 Dec 2026): a fuse's IN to its OUT; a P-MOSFET (the catalog's vdsV
	// negative) from its source, the supply side, to its drain; an N-MOSFET from its drain to its source. The plugs and pad
	// counts below only for a part that can't say: by them the CNC's e-stop Q2 came out VMOT to VMOT_SW by luck, and turned
	// round once the input fuse took VMOT off the jack (BRI-118).
	const byPart = (p: { ref: string; mpn?: string }): [string, string] | null => {
		const rails = railsOf.get(p.ref)!
		const railOf = (pin: RegExp) => {
			const on = new Set([...rails].filter((n) => (ends.get(n) ?? []).some((e) => e.startsWith(`${p.ref}.`) && pin.test(e.slice(p.ref.length + 1)))))
			return on.size === 1 ? [...on][0] : null
		}
		const vds = (CATALOG.find((e) => e.mpn === p.mpn) as { vdsV?: number } | undefined)?.vdsV
		const pair = (a: string | null, b: string | null): [string, string] | null => (a && b && a !== b ? [a, b] : null)
		return (
			pair(railOf(/^IN(_\d+)?$/), railOf(/^OUT(_\d+)?$/)) ??
			(vds !== undefined && vds < 0 ? pair(railOf(/^S(_\d+)?$/), railOf(/^D(_\d+)?$/)) : null) ??
			(vds !== undefined && vds > 0 ? pair(railOf(/^D(_\d+)?$/), railOf(/^S(_\d+)?$/)) : null)
		)
	}
	const switches: { ref: string; input: string; output: string }[] = []
	for (let pass = 0; pass <= two.length; pass++) {
		const next = two.filter((p) => !switches.some((x) => x.ref === p.ref) && [...railsOf.get(p.ref)!].some((n) => brought.has(n)) && ![...railsOf.get(p.ref)!].every((n) => brought.has(n)))
		if (!next.length) break
		for (const p of next) {
			const [input, output] = byPart(p) ?? [...railsOf.get(p.ref)!].sort((a, b) => Number(brought.has(b)) - Number(brought.has(a)))
			switches.push({ ref: p.ref, input, output })
		}
		for (const x of switches) brought.add(x.output)
	}
	for (const p of two) {
		if (switches.some((x) => x.ref === p.ref)) continue
		const [input, output] = byPart(p) ?? [...railsOf.get(p.ref)!].sort((a, b) => Number(brought.has(b)) - Number(brought.has(a)) || (ends.get(a)?.length ?? 0) - (ends.get(b)?.length ?? 0))
		switches.push({ ref: p.ref, input, output })
	}
	return { railsOf, switches, supplies }
}
// Does a series switch's output rail fall in pieces on the power layer in this layout? The regions need the layer count,
// whose estimate lays the board out again (boardLayers, railCorridors): that layout, inside the check, skips it.
let checkingSwitch = false
function switchOutputSplit(s: ContractSnapshot, l: Layout): boolean {
	const outs = new Set(seriesSwitches(s).switches.map((x) => x.output))
	if (!outs.size) return false
	checkingSwitch = true
	try {
		// The layer count from this layout's own lanes: estimated through placeParts, it laid the whole board out again
		// inside the check (54 % of a CNC layout's time, 3 Dec 2026). On 2 layers there is no plane to fall in pieces.
		const layers = boardLayers(s, l.parts)
		if (layers.layers === 2) return false
		switchLayers = { s, layers }
		const regions = powerPlaneRegions(s, new Map(l.parts.map((b) => [b.ref, b])), l.antennaZone ?? null)
		return [...outs].some((n) => regions.filter((r) => r.net === n).length > 1)
	} finally {
		checkingSwitch = false
		switchLayers = null
	}
}
// The layer count the switch check judged its layout on (boardLayers answers it for that snapshot while the check runs).
let switchLayers: { s: ContractSnapshot; layers: ReturnType<typeof boardLayers> } | null = null

function layoutUncached(s: ContractSnapshot, opts: PlacementOptions): Layout {
	const l = exitJudged(s, opts)
	if (placementOnly || checkingSwitch || opts.switchStepMm !== undefined || opts.early || !switchOutputSplit(s, l)) return l
	// Stepped, with and without the exit keep box (exitJudged): the printer behind its input fuse F2 was whole stepped
	// without the box and split with it, and only the box was tried (BRI-145, 7 Dec 2026).
	const stepped = exitJudged(s, { ...opts, switchStepMm: SWITCH_STEP_MM })
	return stepped.parts.length >= l.parts.length && !switchOutputSplit(s, stepped) ? stepped : l
}
// The exit keep box helps where the heater switch's parts would wall the e-stop's drain in (printer mocks 3 and 4 at
// 100x80: 2 extra pieces of In2 without it, none with it) and hurts where they wouldn't (mock 2's 83x67: none without, 2
// with). Both laid out, judged by the power plane's pieces; ties keep the box. Only on a board with such a feed (else one
// layout, as before).
function exitJudged(s: ContractSnapshot, opts: PlacementOptions): Layout {
	const l = layoutFilled(s, opts)
	if (placementOnly || checkingSwitch || opts.early || opts.switchExitMm !== undefined || !hasExitKeep(s)) return l
	const a = splitPieces(s, l)
	if (!a) return l
	const plain = layoutFilled(s, { ...opts, switchExitMm: 0 })
	return plain.parts.length >= l.parts.length && splitPieces(s, plain) < a ? plain : l
}
// A many-load switch sharing its feed with a few-load one (where the exit keep box is laid).
function hasExitKeep(s: ContractSnapshot): boolean {
	const { railsOf, switches } = seriesSwitches(s)
	const few = (x: { ref: string; output: string }) => { const n = [...railsOf].filter(([r, ns]) => r !== x.ref && ns.has(x.output)).length; return n > 0 && n <= FEW_LOADS }
	return switches.some((x) => !few(x) && switches.some((y) => y.ref !== x.ref && y.input === x.input && few(y)))
}
// Power-plane pieces beyond one per net, judged inside the switch check's guard (its layer count from this layout).
function splitPieces(s: ContractSnapshot, l: Layout): number {
	checkingSwitch = true
	try {
		const layers = boardLayers(s, l.parts)
		if (layers.layers === 2) return 0
		switchLayers = { s, layers }
		return planePieces(s, l)
	} finally {
		checkingSwitch = false
		switchLayers = null
	}
}
function layoutFilled(s: ContractSnapshot, opts: PlacementOptions): Layout {
	const first = layoutOnce(s, opts)
	if (opts.early) return first
	const got = new Set(first.parts.map((p) => p.ref))
	const missing = boardParts(s).filter((p) => !got.has(p.ref)).map((p) => p.ref)
	if (!missing.length) return first
	const again = layoutOnce(s, { ...opts, early: missing })
	return again.parts.length > first.parts.length ? again : first
}
// How many times the placer ran (layoutOnce): test/layout-cost.test.ts holds a layout and the size search to their count.
export const layoutRuns = { n: 0 }
function layoutOnce(s: ContractSnapshot, opts: PlacementOptions): Layout {
	layoutRuns.n++
	const exitKeeps: Placed[] = []
	// The gap between two parts: GAP_MM, or a build's own (PlacementOptions.gapMm: the tight-first experiment).
	const gapMm = opts.gapMm ?? GAP_MM
	const { outline, parts = [], connectors = [] } = s.values
	if (!outline) throw new Error("placeParts: contract has no outline")
	const [W, H] = [outline.widthMm, outline.heightMm]
	const footprintOfRef = (ref: string) => { const p = parts.find((x) => x.ref === ref); return p ? footprintFor(p) : "" }
	const placed: Placed[] = connectorBoxes(s, W, H)
	// Hole keep-outs block placement but are not parts, so they are not returned.
	const keepouts = mountingHoles(s).map((h) => ({ x: h.x, y: h.y, w: MOUNTING_HOLE.keepoutMm, h: MOUNTING_HOLE.keepoutMm }))

	// (u, v) runs inward from the USB-C edge and along it, so role targets don't depend on which edge that is.
	const usb = connectors.find((c) => c.kind === "usb-c")
	const edge = usb?.edge ?? "left"
	const [depth, span] = edge === "left" || edge === "right" ? [W, H] : [H, W]
	const frame = (u: number, v: number): { x: number; y: number } => {
		switch (edge) {
			case "left": return { x: -W / 2 + u, y: -H / 2 + v }
			case "right": return { x: W / 2 - u, y: -H / 2 + v }
			case "bottom": return { x: -W / 2 + v, y: -H / 2 + u }
			case "top": return { x: -W / 2 + v, y: H / 2 - u }
		}
	}

	// hug: a part allowed CHIP_GAP_MM from that part's box instead of the parts' gap (a bare chip's own pin parts, below).
	// The part that blocked the last spot is tried first: the next spot is usually blocked by it too (the same answer as
	// trying them in order; a crowded board's search spent most of its time on the parts that weren't in the way).
	let lastBlock = 0
	const blocks = (b: Placed, o: Placed, hug?: string) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2) < (o.ref === hug ? CHIP_GAP_MM : gapMm)
	// Routing room kept around a part's pin-capacitor group (opts.capChannelMm): the experiment of 16 Nov 2026 after the
	// drawn-trace retry failed on crowded boards (real rover run 9 at 58×22 mm): other parts kept this far off the
	// capacitors' outer sides, so other nets pass around the group instead of through the gaps its traces need.
	const channels: (Placed & { owner: string; caps: Set<string> })[] = []
	// The board edge is judged by a part's copper and courtyard (dualRowExtent), not its placement box: run 20b's PCA9685
	// (TSSOP-28, box 7.9 mm along its pin rows, pads 9.25) had pads 0.125 mm from the edge, and tscircuit refused the board.
	// copperExtent per ref, once: offEdge asks it for every candidate spot (pure in the footprint).
	const extentOf = new Map<string, ReturnType<typeof copperExtent>>()
	const edgeBox = (b: Placed): Placed => {
		let d = extentOf.get(b.ref)
		if (d === undefined && !extentOf.has(b.ref)) extentOf.set(b.ref, (d = copperExtent(footprintOfRef(b.ref))))
		if (!d) return b
		const [dw, dh] = Math.abs(b.rotation) % 180 === 90 ? [d[1], d[0]] : d
		return { ...b, w: Math.max(b.w, dw), h: Math.max(b.h, dh) }
	}
	const offEdge = (b: Placed) => {
		const e = edgeBox(b)
		return Math.abs(e.x) + e.w / 2 > W / 2 - EDGE_MARGIN_MM || Math.abs(e.y) + e.h / 2 > H / 2 - EDGE_MARGIN_MM
	}
	// The placed boxes in a bucket grid (BUCKET_MM cells), so a candidate is judged against the boxes near it, not every
	// one: the same answer (a box sits in every cell its gap-widened bounds touch, so any box that can block a candidate
	// shares a cell with it), ~2/3 of a layout's time before (the 70-part CNC board, 26 Nov 2026). It follows placed by
	// its length: grown, the new boxes are added; cut back (the capacitor-combination trials), it is rebuilt.
	const BUCKET_MM = 4
	const blockReach = Math.max(gapMm, CHIP_GAP_MM)
	const cols = Math.max(1, Math.ceil((W + 2 * BUCKET_MM) / BUCKET_MM)), rows = Math.max(1, Math.ceil((H + 2 * BUCKET_MM) / BUCKET_MM))
	const cellX = (x: number) => Math.min(cols - 1, Math.max(0, Math.floor((x + W / 2 + BUCKET_MM) / BUCKET_MM)))
	const cellY = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor((y + H / 2 + BUCKET_MM) / BUCKET_MM)))
	let buckets: number[][] = []
	let indexed = 0
	const syncIndex = () => {
		if (placed.length < indexed) {
			buckets = []
			indexed = 0
		}
		for (; indexed < placed.length; indexed++) {
			const o = placed[indexed]
			for (let i = cellX(o.x - o.w / 2 - blockReach); i <= cellX(o.x + o.w / 2 + blockReach); i++)
				for (let j = cellY(o.y - o.h / 2 - blockReach); j <= cellY(o.y + o.h / 2 + blockReach); j++) (buckets[i * rows + j] ??= []).push(indexed)
		}
	}
	let stamp = 0
	const seen: number[] = []
	// The module antenna's keep-out (PlacementOptions.antennaClearMm), set once the module is placed: a band along its edge,
	// the module's width plus the clearance either side, the clearance deep. No other part goes in it.
	let antennaZone: { x: number; y: number; w: number; h: number } | null = null
	let antennaOwner = ""
	const fits = (b: Placed, hug?: string) => {
		if (antennaZone && b.ref !== antennaOwner && Math.abs(b.x - antennaZone.x) < (b.w + antennaZone.w) / 2 && Math.abs(b.y - antennaZone.y) < (b.h + antennaZone.h) / 2) return false
		if (offEdge(b)) return false
		syncIndex()
		if (lastBlock < placed.length && blocks(b, placed[lastBlock], hug)) return false
		stamp++
		for (let i = cellX(b.x - b.w / 2); i <= cellX(b.x + b.w / 2); i++)
			for (let j = cellY(b.y - b.h / 2); j <= cellY(b.y + b.h / 2); j++)
				for (const k of buckets[i * rows + j] ?? []) {
					if (seen[k] === stamp) continue
					seen[k] = stamp
					if (blocks(b, placed[k], hug)) {
						lastBlock = k
						return false
					}
				}
		// The routing channel around a part's pin-capacitor group (capChannel): only that part and its capacitors may sit in it.
		if (channels.some((c) => b.ref !== c.owner && !c.caps.has(b.ref) && overlaps(b, c))) return false
		// A pin capacitor's reserved spot (capBoxes) is kept for it until it is placed: parts placed after its owner took
		// them (the CNC board's drivers on the MCU's decoupling spots, the MCU's capacitors on the drivers'), and the
		// capacitors went to the next free spot, 6-8 mm from their pads (CNC mock 8, 26 Nov 2026).
		for (const r of reservedCaps.values()) if (r.ref !== b.ref && r.owner !== b.ref && !(switchLRefs.has(r.ref) && pinCapRefs.has(b.ref)) && blocks(b, r)) return false
		return keepouts.every((o) => !overlaps(b, o))
	}

	// The capacitors wired straight to a part's pins (the DRV8833's VINT and VCP, a bare chip's decoupling), each in the
	// box it takes just past its pad, as far off the part's box as it will be placed (CHIP_GAP_MM for a bare chip's own,
	// the parts' gap otherwise: 0.5 mm from the DRV8833 overlapped its courtyard, 14 Nov 2026): a part goes only where these fit
	// too. On a 33 mm
	// wide rover the driver went hard against the module and VINT's capacitor landed across it, 7.98 mm of trace against
	// tscircuit's 5 mm, and every build failed (14 Nov 2026).
	// A capacitor between pads on two different sides of one part (a quad package's corner: the TMC2209's VCP and VS2).
	// Pads on one side (the DRV8833's VCP and VM) keep the spot beside the first pad, as before.
	const sideOf = (at: { x: number; y: number }) => (Math.abs(at.x) >= Math.abs(at.y) ? `x${Math.sign(at.x)}` : `y${Math.sign(at.y)}`)
	const acrossSides = (sp: Support): boolean => {
		if (!("ref" in sp.a) || !("ref" in sp.b) || sp.a.ref !== sp.b.ref) return false
		const part = parts.find((p) => p.ref === (sp.a as { ref: string }).ref)
		if (!part) return false
		const fp = footprintFor(part)
		const pa = padOffset(fp, part.pins.indexOf(sp.a.pin) + 1, 0, knownPads(opts, part.ref)), pb = padOffset(fp, part.pins.indexOf(sp.b.pin) + 1, 0, knownPads(opts, part.ref))
		return !!pa && !!pb && sideOf(pa) !== sideOf(pb)
	}
	const pinCaps = pinEndedSupports(s).filter((sp) => sp.added && sp.spec.kind === "capacitor" && "ref" in sp.a && sp.near !== boardCrystal(s)?.ref)
	// A switcher's added inductor reserves its spot beside the switch pin too (BRI-189), in the blind owners' layout
	// (switchInductors) and the inductor-room one (inductorRoom), by the pin's real pad: left to the room the rest left,
	// the mill's L1 went 9.7 -> 22.2 mm from SW as fuses were added, the printer's 17-43 mm. It keeps other parts out,
	// never a pin capacitor (a capacitor yields to no inductor: lead-2), and it is no part of the capacitors' channel.
	const switchNets = generatedNets(s)
	const pinned: { sp: Support; end: { ref: string; pin: string } }[] = [
		...pinCaps.map((sp) => ({ sp, end: sp.a as { ref: string; pin: string } })),
		...pinEndedSupports(s).flatMap((sp) => {
			if (!(opts.switchInductors || opts.inductorRoom) || !sp.added || sp.spec.kind !== "inductor" || !SWITCHER_ROLES.has(parts.find((p) => p.ref === sp.near)?.role ?? "") || !("net" in sp.a)) return []
			const pin = (switchNets.get(sp.a.net) ?? []).find((e) => e.startsWith(`${sp.near}.`))?.slice(sp.near.length + 1)
			return pin ? [{ sp, end: { ref: sp.near, pin } }] : []
		}),
	]
	const switchLRefs = new Set(pinned.filter((x) => x.sp.spec.kind === "inductor").map((x) => x.sp.ref))
	// Where a switcher's inductor may go round its SW pad, nearest first: beside the pad (capBoxes' box), slid along that
	// side by half its length either way, then past the pad's end of the part on the other axis, centred on it and slid.
	// The mill's U11 had no room beside SW when it was placed, and its L1 went 18.8 mm off.
	const inductorSpots = (b: Placed, footprint: string, box: Placed): Placed[] => {
		const x = pinned.find((q) => q.sp.ref === box.ref)
		const part = parts.find((p) => p.ref === b.ref)
		const at = x && part ? padOffset(footprint, part.pins.indexOf(x.end.pin) + 1, b.rotation, true) : null
		if (!at) return [box]
		const g = (v: number) => Math.round(v / GRID_MM) * GRID_MM
		const out = (v: number, dir: number) => (dir > 0 ? Math.ceil(v / GRID_MM - 1e-9) : Math.floor(v / GRID_MM + 1e-9)) * GRID_MM
		const [w, h] = [box.w, box.h]
		const sideX = Math.abs(at.x) >= Math.abs(at.y)
		const sx = Math.sign(at.x) || 1, sy = Math.sign(at.y) || 1
		const along = sideX ? [0, -h / 2, h / 2].map((d) => ({ ...box, y: g(box.y + d) })) : [0, -w / 2, w / 2].map((d) => ({ ...box, x: g(box.x + d) }))
		const across = sideX
			? [0, -w / 2, w / 2].map((d) => ({ ...box, x: g(b.x + at.x + d), y: out(b.y + sy * (b.h / 2 + gapMm + h / 2), sy) }))
			: [0, -h / 2, h / 2].map((d) => ({ ...box, y: g(b.y + at.y + d), x: out(b.x + sx * (b.w / 2 + gapMm + w / 2), sx) }))
		return [...along, ...across]
	}
	const pinCapRefs = new Set(pinCaps.map((sp) => sp.ref))
	// A turned part (the board page) turns its pads, and these boxes with them.
	const capBoxes = (b: Placed, footprint: string): Placed[] => {
		if (b.rotation % 90 !== 0) return []
		const part = parts.find((p) => p.ref === b.ref)
		if (!part) return []
		return pinned.flatMap(({ sp, end }) => {
			if (end.ref !== b.ref) return []
			const a = padOffset(footprint, part.pins.indexOf(end.pin) + 1, b.rotation, knownPads(opts, part.ref) || switchLRefs.has(sp.ref))
			if (!a) return []
			// A capacitor across two pins of the same part (the TMC2209's VCP to VS2, CPO to CPI) sits beside the middle of
			// its two pads: beside its first pad alone, VS2's end was 7-8 mm away on a corner (CNC mock 8, 26 Nov 2026).
			const other = acrossSides(sp) ? padOffset(footprint, part.pins.indexOf((sp.b as { pin: string }).pin) + 1, b.rotation, knownPads(opts, part.ref)) : null
			const at = other ? { x: (a.x + other.x) / 2, y: (a.y + other.y) / 2 } : a
			const [cw, ch] = sizeAt(sp.spec.footprint, 0)
			const gap = bareChip(part) ? CHIP_GAP_MM : gapMm
			return [Math.abs(at.x) >= Math.abs(at.y)
				? { ref: sp.ref, x: b.x + Math.sign(at.x) * (b.w / 2 + gap + cw / 2), y: b.y + at.y, w: cw, h: ch, rotation: 0 }
				: { ref: sp.ref, x: b.x + at.x, y: b.y + Math.sign(at.y) * (b.h / 2 + gap + ch / 2), w: cw, h: ch, rotation: 0 }]
		}).reduce<Placed[]>((kept, c) => {
			// Where the capacitor will really go: on the placement grid (out from the part, never closer), and clear of the
			// part's other capacitors by the gap placement keeps. Reserved off the grid, or overlapping a sibling's box, the
			// spot was one placement could never take: on the real rover run 6's 44×29 board VCP's box at x −9.12 had the
			// grid's −9.0 too near the radio module and VINT's box 1.0 mm from it, so C4 went 4 mm from its pin (16 Nov 2026).
			const snap = (v: number, half: number, dir: number) => {
				const k = (v + half) / GRID_MM
				return -half + (dir > 0 ? Math.ceil(k - 1e-9) : dir < 0 ? Math.floor(k + 1e-9) : Math.round(k)) * GRID_MM
			}
			const across = Math.abs(c.x - b.x) > b.w / 2
			let box = across ? { ...c, x: snap(c.x, W / 2, Math.sign(c.x - b.x)), y: snap(c.y, H / 2, 0) } : { ...c, x: snap(c.x, W / 2, 0), y: snap(c.y, H / 2, Math.sign(c.y - b.y)) }
			const clash = (x: Placed) => kept.find((o) => Math.max(Math.abs(x.x - o.x) - (x.w + o.w) / 2, Math.abs(x.y - o.y) - (x.h + o.h) / 2) < gapMm - 1e-9)
			for (let step = 0, o = clash(box); o && step < 8; step++, o = clash(box)) {
				const away = across ? Math.sign(box.y - o.y) || 1 : Math.sign(box.x - o.x) || 1
				box = across ? { ...box, y: box.y + away * GRID_MM } : { ...box, x: box.x + away * GRID_MM }
			}
			return [...kept, box]
		}, [])
	}

	// The boxes a placed part reserved for its pin capacitors (capBoxes), by capacitor: their exact spots, off the grid.
	const reservedCaps = new Map<string, Placed & { owner: string }>()
	// exact: a spot off the grid to take instead of the grid's best when that is clearly farther from want (a pin
	// capacitor's reserved box). The grid alone missed it: on the real rover run 6's 44×29 board U5's VCP box sat at
	// x −9.12, and the grid's −9.0 was 0.03 mm too near the radio module and −9.5 too near U5, so C4 went 4 mm away from
	// its pin and its traces ran 8.2 mm against 5 (16 Nov 2026).
	// The channel box around a part's capacitor boxes, grown by opts.capChannelMm on every side; null without one.
	const channelOf = (ref: string, boxes: Placed[]): (Placed & { owner: string; caps: Set<string> }) | null => {
		const ch = opts.capChannelMm ?? Number(process.env.BRINGUP_CAP_CHANNEL_MM ?? 0) // the env: the experiment's switch
		if (!(ch > 0) || !boxes.length) return null
		const [x0, x1] = [Math.min(...boxes.map((c) => c.x - c.w / 2)) - ch, Math.max(...boxes.map((c) => c.x + c.w / 2)) + ch]
		const [y0, y1] = [Math.min(...boxes.map((c) => c.y - c.h / 2)) - ch, Math.max(...boxes.map((c) => c.y + c.h / 2)) + ch]
		return { ref: `${ref}-channel`, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, rotation: 0, owner: ref, caps: new Set(boxes.map((c) => c.ref)) }
	}
	const place = (ref: string, footprint: string, rotation: number, want: { x: number; y: number }, hug?: string, exact?: Placed & { owner: string }): Placed | undefined => {
		const [w, h] = sizeAt(footprint, rotation)
		// A footprint whose extent isn't centred on its origin (FOOTPRINT_OFFSET): the box is placed, the part sits off it.
		const { dx, dy } = offsetAt(footprint, rotation)
		// The nearest grid spot to want where it fits (ties: the first by x, then y). Searched in rings outward from the spot
		// nearest want, stopping once no ring can hold a nearer one: the full grid, scanned row by row, ran the fit check
		// on nearly every spot of a crowded board (9 million checks for one logger run's revisions, 14 Nov 2026).
		let best: Placed | undefined
		let bestD = Infinity
		let bestIJ = [0, 0]
		const [ni, nj] = [Math.floor(W / GRID_MM + 1e-9), Math.floor(H / GRID_MM + 1e-9)]
		const ci = Math.min(ni, Math.max(0, Math.round((want.x + W / 2) / GRID_MM)))
		const cj = Math.min(nj, Math.max(0, Math.round((want.y + H / 2) / GRID_MM)))
		const off = Math.max(Math.abs(-W / 2 + ci * GRID_MM - want.x), Math.abs(-H / 2 + cj * GRID_MM - want.y))
		const tryAt = (i: number, j: number) => {
			const b = { ref, x: -W / 2 + i * GRID_MM, y: -H / 2 + j * GRID_MM, w, h, rotation }
			const d = Math.hypot(b.x - want.x, b.y - want.y)
			const better = d < bestD - 1e-9 || (d <= bestD + 1e-9 && (i < bestIJ[0] || (i === bestIJ[0] && j < bestIJ[1])))
			if (better && fits(b, hug)) {
				const all = capBoxes(b, footprint)
				const boxes = all.filter((c) => !switchLRefs.has(c.ref))
				// A switcher goes where its inductor has a spot round its SW pad too (BRI-189): placed by its own needs alone,
				// the mill's U11 landed among the MCU and the drivers, and its L1 went 18-22 mm off.
				if (opts.inductorRoom && !all.filter((c) => switchLRefs.has(c.ref)).every((c) => inductorSpots(b, footprint, c).some((x) => fits(x, ref)))) return
				const chan = channelOf(ref, boxes)
				// The channel must be free of the parts already placed (and stay on the board).
				const chanFree = !chan || (placed.every((o) => o.ref === ref || !overlaps(chan, o)) && Math.abs(chan.x) + chan.w / 2 <= W / 2 && Math.abs(chan.y) + chan.h / 2 <= H / 2)
				if (chanFree && boxes.every((c) => fits(c, ref))) [best, bestD, bestIJ] = [b, d, [i, j]]
			}
		}
		const rMax = Math.max(ci, ni - ci, cj, nj - cj)
		for (let r = 0; r <= rMax && r * GRID_MM - off <= bestD + 1e-9; r++) {
			for (let i = ci - r; i <= ci + r; i++) {
				if (i < 0 || i > ni) continue
				if (r === 0) tryAt(i, cj)
				else if (i === ci - r || i === ci + r) for (let j = Math.max(0, cj - r); j <= Math.min(nj, cj + r); j++) tryAt(i, j)
				else {
					if (cj - r >= 0) tryAt(i, cj - r)
					if (cj + r <= nj) tryAt(i, cj + r)
				}
			}
		}
		// Judged as it was reserved: beside its owner part (capBoxes checks it with the owner as hug).
		if (exact && fits(exact, exact.owner) && (!best || Math.hypot(exact.x - want.x, exact.y - want.y) < bestD - GRID_MM * Math.SQRT2)) best = { ref, x: exact.x, y: exact.y, w: exact.w, h: exact.h, rotation }
		if (best && (dx !== 0 || dy !== 0)) best = { ...best, ox: +(best.x - dx).toFixed(3), oy: +(best.y - dy).toFixed(3) }
		if (best) {
			placed.push(best)
			reservedCaps.delete(ref)
			const all = capBoxes(best, footprint)
			const boxes = all.filter((c) => !switchLRefs.has(c.ref))
			for (const c of boxes) reservedCaps.set(c.ref, { ...c, owner: ref })
			for (const c of all) if (switchLRefs.has(c.ref)) {
				const spot = inductorSpots(best, footprint, c).find((x) => fits(x, ref))
				if (spot) reservedCaps.set(c.ref, { ...spot, owner: ref })
			}
			const chan = channelOf(ref, boxes)
			if (chan) channels.push(chan)
		}
		return best
	}

	const connectorRefs = new Set(connectors.map((c) => c.ref))
	const free = parts.filter((p) => !connectorRefs.has(p.ref))
	const byRole = (role: string) => free.find((p) => p.role === role)
	const usbBox = usb ? connectorPosition(usb, W, H) : undefined
	const done = new Set<string>()
	// A part with no spot at its rotation is tried turned (180°, then 90° and 270°) before it is left out: its pin
	// capacitors' reserved spots turn with it. The free-tier rover at 48×29 mm left its IMU (U6, LGA-14) out of every
	// pin-pad layout: its capacitors sit below it, where the battery plug or the board edge was, once the regulator's
	// box grew to TI's land pattern (29 Nov 2026); turned, they go above. Only a layout that left a part out changes:
	// such a layout is never built.
	const put = (p: Part | undefined, want: { x: number; y: number }, rotation = 0, footprint = p ? footprintFor(p) : "") => {
		if (!p || done.has(p.ref)) return undefined
		done.add(p.ref)
		const at = place(p.ref, footprint, rotation, want)
		if (at) return at
		for (const turn of [180, 90, 270]) {
			const b = place(p.ref, footprint, (rotation + turn) % 360, want)
			if (b) return b
		}
		return undefined
	}

	// The module: at the far edge, centred along it, its antenna past the edge (MODULE_ROTATION, antennaOverhang).
	// Only its on-board part reserves room; a module that collides with a connector or a hole keep-out isn't placed.
	// Centred along the edge, or the nearest free spot along it (a connector on that edge, a hole keep-out).
	const placeModule = (p: Part, m: RadioModule): Placed | undefined => {
		done.add(p.ref)
		const rotation = MODULE_ROTATION[edge]
		const onBoard = m.body.h / 2 + m.padAreaTop + MODULE_EDGE_MM
		const [w, h] = edge === "left" || edge === "right" ? [onBoard, m.body.w] : [m.body.w, onBoard]
		const half = m.body.w / 2 + EDGE_MARGIN_MM
		for (let k = 0; k <= span / GRID_MM; k++) {
			const v = span / 2 + (k % 2 === 0 ? k / 2 : -(k + 1) / 2) * GRID_MM
			if (v < half || v > span - half) continue
			const c = frame(depth - m.padAreaTop - MODULE_EDGE_MM, v)
			const box = frame(depth - onBoard / 2, v)
			const b: Placed = { ref: p.ref, x: box.x, y: box.y, w, h, rotation, ox: c.x, oy: c.y }
			const clear = placed.every((o) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2) >= gapMm) && keepouts.every((o) => !overlaps(b, o))
			if (!clear) continue
			placed.push(b)
			return b
		}
		return undefined
	}
	// Parts the engineer placed (Part.at, the board page): exactly there, before anything the layout chooses, so the rest
	// places around them. One that doesn't fit there stays unplaced with the reason (blocked), never moved elsewhere: the
	// engineer chose that spot. The radio module isn't placeable this way (its antenna goes past the far edge).
	const blocked: { ref: string; why: string }[] = []
	for (const p of free) {
		if (!p.at || moduleOf(p)) continue
		done.add(p.ref)
		const rotation = p.at.rotationDeg ?? (p.role === "mcu" && !chipProfile(p) ? MODULE_ROTATION[edge] : 0)
		const [w, h] = sizeAt(footprintFor(p), rotation)
		const { dx, dy } = offsetAt(footprintFor(p), rotation)
		let b: Placed = { ref: p.ref, x: +(p.at.xMm - W / 2).toFixed(3), y: +(p.at.yMm - H / 2).toFixed(3), w, h, rotation }
		if (dx !== 0 || dy !== 0) b = { ...b, ox: +(b.x - dx).toFixed(3), oy: +(b.y - dy).toFixed(3) }
		// Its pin capacitors must fit beside their pads too, as for a part the layout places.
		const caps = capBoxes(b, footprintFor(p))
		const capsBlocked = caps.filter((c) => !fits(c, p.ref))
		if (fits(b) && !capsBlocked.length) {
			placed.push(b)
			continue
		}
		const gap = (o: { x: number; y: number; w: number; h: number }) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2)
		const why = [
			...(offEdge(b) ? [`closer than ${EDGE_MARGIN_MM} mm to the board's edge, or off it`] : []),
			...placed.filter((o) => gap(o) < gapMm).map((o) => `${gap(o) < 0 ? "on top of" : `${Math.max(0, gap(o)).toFixed(1)} mm from`} ${o.ref} (parts keep ${gapMm} mm apart)`),
			...(keepouts.some((o) => overlaps(b, o)) ? ["over a mounting hole's keep-out"] : []),
			...(fits(b) ? capsBlocked.map((c) => `no room for ${c.ref} beside the pin it serves (its trace is held short)`) : []),
		]
		blocked.push({ ref: p.ref, why: why.join("; ") || "no room there" })
	}
	const mcuPart = byRole("mcu")
	// A bare chip stays at rotation 0, so its decoupling lands beside the right pads (besidePin).
	const mcuModule = moduleOf(mcuPart)
	const mcu = mcuPart && mcuModule ? placeModule(mcuPart, mcuModule) : put(mcuPart, { x: 0, y: 0 }, chipProfile(mcuPart) ? 0 : MODULE_ROTATION[edge])
	if (mcu && mcuModule && opts.antennaClearMm) {
		const z = opts.antennaClearMm, far = OPPOSITE[edge]
		antennaOwner = mcu.ref
		antennaZone = far === "top" || far === "bottom"
			? { x: mcu.x, y: far === "top" ? H / 2 - z / 2 : -H / 2 + z / 2, w: mcu.w + 2 * z, h: z }
			: { x: far === "right" ? W / 2 - z / 2 : -W / 2 + z / 2, y: mcu.y, w: z, h: mcu.h + 2 * z }
	}
	const centre = mcu ?? { x: 0, y: 0 }
	// The LDO sits a fixed distance in from the USB-C connector, not halfway to the MCU: on wider boards the
	// halfway point left a gap where tscircuit's router dropped a via onto the VBUS pad (55–60 mm boards).
	const inward = { left: [1, 0], right: [-1, 0], bottom: [0, 1], top: [0, -1] }[edge]
	put(byRole("ldo"), usbBox ? { x: usbBox.x + inward[0] * (opts.ldoFromUsbMm ?? LDO_FROM_USB_MM), y: usbBox.y + inward[1] * (opts.ldoFromUsbMm ?? LDO_FROM_USB_MM) } : frame(10, span / 2))
	// The sensor goes halfway between the USB-C edge (the LDO) and the far edge (the module), against a side edge, so
	// neither heats it much (Sensirion's design guide asks for distance from heat sources, without a figure).
	const mcuV = edge === "left" || edge === "right" ? centre.y + H / 2 : centre.x + W / 2
	put(byRole("sensor"), frame(depth / 2, span - 3))
	// The LED goes beside the USB-C port; the battery connector and its charger go on the port's other side.
	const usbV = usb?.offsetMm ?? span / 2
	const ledSide = usbV + 9 <= span - 3 ? 1 : -1
	put(byRole("led"), frame(2, usbV + ledSide * 9))
	put(byRole("charge-led"), frame(2, usbV + ledSide * 13))
	put(byRole("battery"), frame(4, usbV - ledSide * 10))
	put(byRole("charger"), frame(11, usbV - ledSide * 7))
	put(byRole("button"), frame(depth - 4, mcuV < span / 2 ? 4 : span - 4))
	// The microphone goes halfway along, against the other side edge from the sensor, away from the module's noise.
	put(byRole("microphone"), frame(depth / 2, 4))
	// The motor driver mid-board, between the module and the USB-C side, before its capacitors (they sit beside it).
	// Every motor driver, not only the first: a second DRV8833 (the Eurobot's spare motor, run 21) was left to the last
	// pass, after the capacitors: its VINT and VCP capacitors found no driver to sit beside and went mid-board, the driver
	// then took a spot 13-30 mm away and every build of the run failed on their 5 mm bound (25 Nov 2026).
	for (const d of motorDrivers(free)) put(d, frame(depth / 2, span / 2))
	// Each support passive sits next to the part it serves; one that ends on a pin of a TSSOP/SOIC part sits just past
	// that pin (a 7.9 mm TSSOP's far side is too far: tscircuit caps a decoupling trace at 1 mm).
	const boxOf = (ref: string) => placed.find((b) => b.ref === ref)
	const besidePin = (end: End) => {
		if (!("ref" in end)) return null
		const part = parts.find((p) => p.ref === end.ref)
		const box = boxOf(end.ref)
		const fp = part ? footprintFor(part) : ""
		const pad = part ? part.pins.indexOf(end.pin) + 1 : 0
		const at = part && box && box.rotation % 90 === 0 ? padOffset(fp, pad, box.rotation, knownPads(opts, part.ref)) : null
		if (!at || !box) return null
		// Out past the pad, away from the body: along x for a side pad, along y for a top or bottom one.
		// A quad package's pads end 0.7 mm past their centre; 1.2 mm out leaves the 0402 clear and its trace short. A dual-row
		// package's 1 mm past its pad's outer end (padOffset gives its row line, padGeometry where the pad is): 0.75 mm past
		// its box (pads + 0.25), where the DRV8833's sat when its rover layouts were tuned (4.7 mm out on a 7.9 mm box).
		const g = padGeometry(fp)
		const out = icPinOffset(fp, pad) ? g.l / 2 + 1.0 : 1.2
		return Math.abs(at.x) >= Math.abs(at.y) ? { x: box.x + at.x + Math.sign(at.x) * out, y: box.y + at.y } : { x: box.x + at.x, y: box.y + at.y + Math.sign(at.y) * out }
	}
	// The crystal beside the chip's OSC_IN pad, a little further out than a decoupling capacitor (it is bigger); its load
	// capacitors then sit beside the crystal pin each one serves.
	const xtal = boardCrystal(s)
	if (xtal) {
		const pad = besidePin({ ref: xtal.mcuRef, pin: xtal.inPin })
		const mcuBox = boxOf(xtal.mcuRef)
		const [dx, dy] = pad && mcuBox ? [pad.x - mcuBox.x, pad.y - mcuBox.y] : [0, 0]
		const want = !pad ? centre : Math.abs(dx) >= Math.abs(dy) ? { x: pad.x + Math.sign(dx) * 1.5, y: pad.y } : { x: pad.x, y: pad.y + Math.sign(dy) * 1.5 }
		place(xtal.ref, CRYSTAL_FOOTPRINT, 0, want, xtal.mcuRef)
	}
	const besideCrystal = (end: End) => {
		const box = xtal && "ref" in end && end.ref === xtal.ref ? boxOf(xtal.ref) : undefined
		const off = box && "ref" in end ? CRYSTAL_PADS[end.pin] : undefined
		// Above or below the pin it serves (pin 1 below, pin 3 above at rotation 0), clear of the crystal's own pads.
		return box && off ? { x: box.x + off[0], y: box.y + Math.sign(off[1]) * 3.5 } : null
	}
	// A bare chip's own pin parts (its decoupling, held to 7 mm of trace) and its crystal's load capacitors go first, so
	// the bus pull-ups and the like don't take the spots beside its pads (the STM32F103's VDD3 capacitor pushed past the
	// I2C pull-ups routed 24.5 mm, 11 Nov 2026).
	// Then every other capacitor wired to a pin (the DRV8833's VINT and VCP, held to 5 mm of trace): one that ends on a
	// net aims at its part's centre and, placed first, took the spots beside those pins (the rover at 33×42 mm: VINT's
	// capacitor 7.98 mm from the pad, tscircuit refused every build, 14 Nov 2026).
	const first = (sp: Support) =>
		chipProfile(mcuPart) && "ref" in sp.a && (sp.a.ref === mcuPart?.ref || sp.a.ref === xtal?.ref) ? 0 : sp.spec.kind === "capacitor" && besidePin(sp.a) ? 1 : 2
	// A capacitor on a part's pad faces it the right way round. One between two pads of the same part (the DRV8833's VCP to
	// VM) faces its pins in the pads' order: else its two
	// traces cross and tscircuit routes one the long way round, past its 5 mm bound (U5 turned 90° on the board page:
	// VCP's trace 10 mm, 14 Nov 2026). Turned 180°, its box stays where it is. Pin 1 is the a end (the trace code below).
	const padAt = (end: End): { x: number; y: number } | null => {
		if (!("ref" in end)) return null
		const part = parts.find((p) => p.ref === end.ref)
		const box = boxOf(end.ref)
		const at = part && box && box.rotation % 90 === 0 ? padOffset(footprintFor(part), part.pins.indexOf(end.pin) + 1, box.rotation, knownPads(opts, part.ref)) : null
		return at && box ? { x: (box.ox ?? box.x) + at.x, y: (box.oy ?? box.y) + at.y } : null
	}
	const crosses = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) => {
		const o = (p: typeof a, q: typeof a, r: typeof a) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
		return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0
	}
	// One on a single pad has that end toward it: with the driver turned 180°, VINT's capacitor sat left of it with the
	// VINT end outside, and VINT's trace went round the capacitor's own GND pin (10.2 mm, a real build, 14 Nov 2026).
	// A bounded capacitor whose other end is the GND net (tscircuit bounds that trace to the nearest GND pad): laid out
	// from its pin, pin 2 pointed away from its part, and on a SOT-23-5 (VCC and GND on opposite sides) that end was
	// 5.58 mm from any GND pad (the CNC's spindle buffer C36, 27 Nov 2026). Out of reach, the other quarter turns on the
	// same spot are tried, and the one whose farther end is nearest its pad kept, where its box fits.
	const groundPads = (): { x: number; y: number }[] =>
		(generatedNets(s).get("GND") ?? []).flatMap((e) => {
			const [ref, pin] = e.split(".")
			const at = padAt({ ref, pin })
			return at ? [at] : []
		})
	const TURN_REACH_MM = 2
	const turnToGround = (b: Placed, sp: Support) => {
		const bound = sp.added && sp.spec.kind === "capacitor" ? (sp.bound ?? (chipProfile(parts.find((p) => p.ref === sp.near)) ? 20 : 5)) : null
		const gEnd = "net" in sp.b && sp.b.net === "GND" ? 1 : "net" in sp.a && sp.a.net === "GND" ? -1 : 0
		const pinEnd = gEnd === 1 ? sp.a : sp.b
		const half = CAP_TERMINAL_MM[sp.spec.footprint]
		const pa = padAt(pinEnd)
		// Its own part kept at the chip gap, as where it was placed (place's hug).
		const owner = "ref" in pinEnd ? pinEnd.ref : undefined
		if (bound === null || !gEnd || half === undefined || !pa) return
		const pads = groundPads()
		if (!pads.length) return
		const ends = (rot: number, at: { x: number; y: number } = b) => {
			const r = (rot * Math.PI) / 180
			const t = (k: number) => ({ x: at.x + k * half * Math.cos(r), y: at.y + k * half * Math.sin(r) })
			const [g, p] = [t(gEnd), t(-gEnd)]
			return Math.max(Math.hypot(p.x - pa.x, p.y - pa.y), Math.min(...pads.map((q) => Math.hypot(q.x - g.x, q.y - g.y))))
		}
		if (ends(b.rotation) <= bound + CAP_REACH_MARGIN_MM) return
		const i = placed.indexOf(b)
		if (i < 0) return
		placed.splice(i, 1)
		// The spots on the grid, each turned four ways, within TURN_REACH_MM of where it is and round the middle of its pin's
		// pad and the GND pad nearest that pad: the nearest that brings both ends in reach, else the one whose farther
		// end is nearest. Round where it is alone, the CNC's enable gate's C40 (U9's VCC and GND on opposite corners of its
		// SOT-23-5) had its reserved spot 4.5 mm out on the VCC side, nothing in reach within 2 mm, while the free strip
		// above the chip held both ends (5.80 mm, 29 Nov 2026).
		let best = { x: b.x, y: b.y, rot: b.rotation, d: ends(b.rotation), move: 0 }
		const steps = Math.round(TURN_REACH_MM / GRID_MM)
		const g = pads.reduce((a, q) => (Math.hypot(q.x - pa.x, q.y - pa.y) < Math.hypot(a.x - pa.x, a.y - pa.y) ? q : a))
		const snap = (v: number) => Math.round(v / GRID_MM) * GRID_MM
		const mid = { x: b.x + snap((pa.x + g.x) / 2 - b.x), y: b.y + snap((pa.y + g.y) / 2 - b.y) }
		const seen = new Set<string>()
		// Round the middle, as far as half the bound and the capacitor's half length: a spot farther out has an end out of reach.
		const midSteps = Math.ceil((bound / 2 + half) / GRID_MM)
		for (const [c, n] of [[{ x: b.x, y: b.y }, steps], [mid, midSteps]] as const)
		for (let di = -n; di <= n; di++)
			for (let dj = -n; dj <= n; dj++)
				for (const rot of [0, 90, 180, 270]) {
					const at = { x: c.x + di * GRID_MM, y: c.y + dj * GRID_MM }
					const key = `${at.x.toFixed(3)},${at.y.toFixed(3)},${rot}`
					if (seen.has(key)) continue
					seen.add(key)
					const [w, h] = rot % 180 === b.rotation % 180 ? [b.w, b.h] : [b.h, b.w]
					const here = Math.abs(at.x - b.x) < 1e-9 && Math.abs(at.y - b.y) < 1e-9
					if ((!here || rot !== b.rotation) && !fits({ ...b, ...at, w, h, rotation: rot }, owner)) continue
					const d = ends(rot, at)
					const move = Math.hypot(at.x - b.x, at.y - b.y) / GRID_MM
					const inReach = (x: number) => x <= bound + CAP_REACH_MARGIN_MM
					const better = inReach(d) ? !inReach(best.d) || move < best.move - 1e-9 || (move <= best.move + 1e-9 && d < best.d - 1e-9) : !inReach(best.d) && d < best.d - 1e-9
					if (better) best = { ...at, rot, d, move }
				}
		if (best.rot % 180 !== b.rotation % 180) [b.w, b.h] = [b.h, b.w]
		Object.assign(b, { x: best.x, y: best.y, rotation: best.rot })
		placed.splice(i, 0, b)
	}
	const facesAway = (b: Placed, sp: Support): boolean => {
		const [pa, pb] = [padAt(sp.a), padAt(sp.b)]
		const half = b.w / 4
		const [p1, p2] = [{ x: b.x - half, y: b.y }, { x: b.x + half, y: b.y }]
		if (pa && pb && "ref" in sp.a && "ref" in sp.b && sp.a.ref === sp.b.ref) return crosses(p1, pa, p2, pb)
		// Only one that points away (its far end is the pad's end by about its pin spacing); one lying alongside the pad row
		// is a near tie either way, and turning it only moved the router's trouble (U5 turned 90°, 14 Nov 2026).
		return !!pa && Math.hypot(p2.x - pa.x, p2.y - pa.y) < Math.hypot(p1.x - pa.x, p1.y - pa.y) - half
	}
	// A capacitor between two pads of the same part (the DRV8833's VCP to VM, and VINT to its GND since a pin capacitor's
	// ground goes to its part's own GND pin) lies along the line between them, pin 1 toward the a end, beside both pads.
	// Lying out from the pin row, one end was always the far one, whichever way round: GND's trace ran 14.7 mm against
	// its 5 mm bound on the 42×29 mm rover with U5 turned 180° and no layout built (15 Nov 2026).
	const alongPads = (sp: Support): { rotation: number; want: { x: number; y: number } } | null => {
		if (!("ref" in sp.a) || !("ref" in sp.b) || sp.a.ref !== sp.b.ref) return null
		const [pa, pb] = [padAt(sp.a), padAt(sp.b)]
		const [wa, wb] = [besidePin(sp.a), besidePin(sp.b)]
		if (!pa || !pb || !wa || !wb) return null
		const [dx, dy] = [pb.x - pa.x, pb.y - pa.y]
		// Pin 1 is at -x at rotation 0, at -y at 90, at +x at 180 and at +y at 270 (counter-clockwise).
		const rotation = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 180) : dy >= 0 ? 90 : 270
		return { rotation, want: { x: (wa.x + wb.x) / 2, y: (wa.y + wb.y) / 2 } }
	}
	// How far a placed capacitor's farther end is from the pad it's wired to (0402 pads 0.5 mm either side of its centre;
	// pin 1 at -x before the turn).
	const reach = (b: Placed, sp: Support): number => {
		const r = (b.rotation * Math.PI) / 180
		const end = (k: number) => ({ x: (b.ox ?? b.x) + k * 0.5 * Math.cos(r), y: (b.oy ?? b.y) + k * 0.5 * Math.sin(r) })
		const [pa, pb] = [padAt(sp.a), padAt(sp.b)]
		const d = (e: { x: number; y: number }, p: { x: number; y: number } | null) => (p ? Math.hypot(e.x - p.x, e.y - p.y) : 0)
		// An end with its own capacitor between it and its pad (the other end is nearer that pad) routes round the body:
		// about one capacitor length more (VINT's capacitor pointing out from the 42×29 rover's turned U5: GND's trace
		// 14.7 mm against 5, 15 Nov 2026).
		const via = (e: number, p: { x: number; y: number } | null) => d(end(e), p) + (p && d(end(-e), p) < d(end(e), p) - 0.25 ? 1 : 0)
		return Math.max(via(-1, pa), via(1, pb))
	}
	// Any other part with its own pin parts (wired to its pins) is placed before them, for the same reason: a support
	// placed before its part has no pin to sit beside.
	const owners = new Set(supportParts(s).flatMap((sp) => (sp.added && "ref" in sp.a ? [sp.a.ref] : [])))
	// A series power switch beside the connector that feeds it (lead-2, 28 Nov 2026): a part with pins on two wide rails,
	// the input (the one with fewer pads, which a connector on the board brings in) and the output (which goes on to the
	// rest), goes beside that connector, with the parts on the input rail alone (a buck's VIN). Left at the centre, real
	// CNC run 3's e-stop MOSFET Q2 and buck U10 pulled VMOT from the corner jack J2 across VMOT_SW's drivers: In2 split
	// VMOT into three islands (necks 12, 1 and 6 mm) and VMOT_SW to a 2 mm neck, and two bigger boards didn't help.
	// A series fuse at its entry (lead-2, 10 Dec 2026): its pads on its stub (fuseStubs: VIN_RAW, the brick's jack J2 to the
	// input fuse F2) beside the plug's, turned so the two face; or a plug beside its fuse, whichever is placed second (the
	// fans' JF1, JF2 after their fuse F4). As the jack's switch, F2 went to the nearest free spot by J2's centre unturned:
	// its IN pad 12.6 mm from J2's on both machines (slot 9), a stub carrying the whole machine; F4 sat 60 mm from the fans.
	const stubs = fuseStubs(s)
	const stubEnds = generatedNets(s)
	const stubPads = (q: Part, b: Placed, net: string) => q.pins.flatMap((pin, i) => (stubEnds.get(net)?.includes(`${q.ref}.${pin}`) ? [padOffset(footprintFor(q), i + 1, b.rotation)] : [])).flatMap((o) => (o ? [{ x: (b.ox ?? b.x) + o.x, y: (b.oy ?? b.y) + o.y }] : []))
	const fuseBeside = (q: Part): Placed | undefined => {
		if (done.has(q.ref)) return undefined
		for (const n of stubs) {
			const on = (stubEnds.get(n) ?? []).map((x) => x.split(".")[0])
			if (!on.includes(q.ref)) continue
			for (const pb of placed.filter((b) => b.ref !== q.ref && on.includes(b.ref))) {
				const plug = parts.find((x) => x.ref === pb.ref)
				const at = plug ? stubPads(plug, pb, n) : []
				if (!at.length) continue
				const t = { x: at.reduce((a, o) => a + o.x, 0) / at.length, y: at.reduce((a, o) => a + o.y, 0) / at.length }
				const fp = footprintFor(q)
				// Each turn aimed so the fuse's own stub pads, not its centre, land on the plug's: the nearest free spot to that.
				// Of the turns equally close, the one whose other pads (the fuse's OUT, toward its load) face the layout's centre. Only
				// a tie: 0.5 mm of slack for the OUT's side cost the next fuse its room (the printer's HOTEND_F 7.5 mm over its 6.79,
				// FAN_F 9.91 over 5.5, slot 11); a rail cut by where a fuse faces is planeAllocation's to settle.
				const trials: { rotation: number; gap: number; out: number; want: { x: number; y: number } }[] = []
				for (const rotation of [0, 90, 180, 270]) {
					const own = q.pins.flatMap((pin, i) => (stubEnds.get(n)?.includes(`${q.ref}.${pin}`) ? [padOffset(fp, i + 1, rotation)] : [])).filter((o): o is { x: number; y: number } => !!o)
					const want = own.length ? { x: t.x - own.reduce((a, o) => a + o.x, 0) / own.length, y: t.y - own.reduce((a, o) => a + o.y, 0) / own.length } : t
					const b = place(q.ref, fp, rotation, want)
					if (!b) continue
					const gap = Math.min(...stubPads(q, b, n).flatMap((m) => at.map((a) => Math.hypot(m.x - a.x, m.y - a.y))))
					const others = q.pins.flatMap((pin, i) => (stubEnds.get(n)?.includes(`${q.ref}.${pin}`) ? [] : [padOffset(fp, i + 1, b.rotation)])).flatMap((o) => (o ? [{ x: (b.ox ?? b.x) + o.x, y: (b.oy ?? b.y) + o.y }] : []))
					const out = others.length ? others.reduce((a, o) => a + Math.hypot(o.x - centre.x, o.y - centre.y), 0) / others.length : 0
					placed.splice(placed.indexOf(b), 1)
					trials.push({ rotation, gap, out, want })
				}
				const closest = Math.min(...trials.map((x) => x.gap))
				const pick = trials.filter((x) => x.gap <= closest).sort((a, b) => a.out - b.out)[0]
				const b = pick ? put(q, pick.want, pick.rotation) : undefined
				if (b) return b
			}
		}
		return undefined
	}
	// A switcher's inductor beside its switch pin as soon as the switcher is placed (BRI-189, lead-2, 10 Dec 2026): left to
	// the support pass at the end, the printer's buck U8 (placed early with the jack's parts) found the room round it taken,
	// and its inductor L1 went 43 mm off (slot 10; 17 mm in slot 8). Only the inductor: placing the switcher's capacitors
	// here too held a fixture's layout, split VMOT_SW on In2 and grew the arm's minimum board (slot 11); they keep their
	// reserved spots in the support pass.
	const loopNets = generatedNets(s)
	const besideNet = (ref: string, net: string) => {
		const pin = (loopNets.get(net) ?? []).find((e) => e.startsWith(`${ref}.`))?.slice(ref.length + 1)
		return pin ? besidePin({ ref, pin }) : null
	}
	const loopsDone = new Set<string>()
	const placeInductors = () => {
		if (!opts.switchInductors) return
		for (const sw of parts) {
			if (!SWITCHER_ROLES.has(sw.role ?? "") || loopsDone.has(sw.ref) || !boxOf(sw.ref)) continue
			loopsDone.add(sw.ref)
			for (const sp of pinEndedSupports(s).filter((x) => x.added && x.near === sw.ref && x.spec.kind === "inductor" && !done.has(x.ref))) {
				// Beside the switch pin, on the spot the switcher reserved for it (capBoxes), when the pin's pad is known; else
				// the support pass places it, as before: the plain layout trusts no package's own pad table (knownPads), and the
				// nearest free spot to the switcher's centre split the printer's VMOT_SW on In2 (mock 3).
				const want = ("net" in sp.a ? besideNet(sw.ref, sp.a.net) : null) ?? ("net" in sp.b ? besideNet(sw.ref, sp.b.net) : null)
				if (!want) continue
				done.add(sp.ref)
				place(sp.ref, sp.spec.footprint, 0, want, undefined, reservedCaps.get(sp.ref))
			}
		}
	}
	{
		const { railsOf, switches } = seriesSwitches(s)
		// The board's connectors sit at fixed spots on their edges (connectorPosition), not among the placed parts.
		const feeds = (s.values.connectors ?? []).map((c) => ({ ref: c.ref, ...connectorPosition(c, W, H) }))
		// The loads on each switch's output rail: few (FEW_LOADS) go beside the switch, and such a switch comes after the
		// others on its feed and on the feed's far side from the centre, leaving the way to the centre to the switch whose
		// many loads are there (the printer's e-stop Q2: its drain was an island of VMOT_SW behind the heater switch Q7).
		const loadsOf = (ref: string, output: string) => free.filter((q) => q.ref !== ref && railsOf.get(q.ref)?.has(output))
		// Counted over every part on the rail, placed or not: counted among the unplaced ones, the real CNC's e-stop Q2 (8 loads,
		// most placed before it by role) passed as a few-load switch and its whole board moved (board-pass, 3 Dec 2026).
		const loadCount = (ref: string, output: string) => [...railsOf].filter(([r, n]) => r !== ref && n.has(output)).length
		const few = (x: { ref: string; output: string }) => { const n = loadCount(x.ref, x.output); return n > 0 && n <= FEW_LOADS }
		const feedSwitches: { feed: { x: number; y: number }; x: number; y: number }[] = []
		// Upstream first (the input fuse before the switches it feeds), then as before: many loads, then few.
		const depth = (x: { input: string }, n = 0): number => { const up = switches.find((y) => y.output === x.input); return up && n < switches.length ? depth(up, n + 1) + 1 : 0 }
		const order = [...switches].sort((a, b) => depth(a) - depth(b) || Number(few(a)) - Number(few(b)))
		for (const { ref, input, output } of order) {
			const p = free.find((q) => q.ref === ref)
			if (!p || done.has(p.ref)) continue
			const feeds_ = (r: string) => railsOf.get(r)?.has(input) && !railsOf.get(r)?.has(output)
			let feed: { x: number; y: number } | undefined = feeds.find((c) => feeds_(c.ref))
			// Or a connector among the parts (the mock CNC's barrel jack J2: a part, not an edge connector, so the rule
			// never fired and Q2 sat 40 mm from it; VMOT fell into 4 pieces on In2 in both CNC mocks, 29 Nov 2026). Not
			// placed yet, it goes first, to a corner on the USB edge (a power entry beside the other cable).
			if (!feed) {
				const jack = free.find((q) => q.role === "connector" && feeds_(q.ref))
				// Turned so its pads on the input face the board's centre, where its fuse goes (fuseBeside): at rotation 0 the
				// mock's Mini-Fit J2 had its VIN row on the board's edge, and F2 could only sit beside it, 8.1 mm off.
				if (jack) {
					const spot = frame(0, span)
					const fp = footprintFor(jack)
					const inward = (r: number) => {
						const o = jack.pins.flatMap((pin, i) => (stubEnds.get(input)?.includes(`${jack.ref}.${pin}`) ? [padOffset(fp, i + 1, r)] : [])).filter((x): x is { x: number; y: number } => !!x)
						return o.length ? o.reduce((a, x) => a + Math.hypot(spot.x + x.x - centre.x, spot.y + x.y - centre.y), 0) / o.length : 0
					}
					const turn = stubs.has(input) ? [0, 90, 180, 270].reduce((a, r) => (inward(r) < inward(a) - 1e-6 ? r : a), 0) : 0
					feed = boxOf(jack.ref) ?? put(jack, spot, turn)
				}
			}
			// Or the switch whose output is this one's input, placed before it (the e-stop Q2 behind the input fuse F2).
			if (!feed) {
				const up = switches.find((x) => x.output === input && x.ref !== ref)
				const box = up ? boxOf(up.ref) : undefined
				if (box) feed = box
			}
			if (!feed) continue
			const at = { x: feed.x, y: feed.y }
			// On the feed itself; or, when that left its output rail in pieces on the power layer (layoutUncached), a step
			// toward the board's centre: the printer mock's e-stop Q2 on the jack's spot had the jack's own parts (its TVS
			// D2, its bulk C2) land between it and the drivers, and Q2's drain was a VMOT_SW island inside VMOT at every
			// board size (lead-3, 30 Nov 2026). Not always: the CNC at 81×66 then had its Miller capacitor crowded out.
			const step = opts.switchStepMm ?? 0, dx = centre.x - at.x, dy = centre.y - at.y, dl = Math.hypot(dx, dy) || 1
			const loads = loadsOf(ref, output)
			const fewLoads = few({ ref, output })
			// A few-load switch on the feed's far side from the switch already there (the printer's heater switch Q7 above the
			// brick's J2 when the e-stop Q2 is below it: beside Q2, the heater parts walled Q2's drain off from the drivers);
			// with none there, away from the centre.
			const other = feedSwitches.find((f) => f.feed === feed)
			const ox = other ? at.x - other.x : -dx, oy = other ? at.y - other.y : -dy, ol = Math.hypot(ox, oy) || 1
			const sw = fuseBeside(p) ?? put(p, fewLoads ? { x: at.x + (ox / ol) * SWITCH_STEP_MM, y: at.y + (oy / ol) * SWITCH_STEP_MM } : { x: at.x + (dx / dl) * step, y: at.y + (dy / dl) * step }) ?? at
			feedSwitches.push({ feed, x: sw.x, y: sw.y })
			// Its pin capacitors' room kept clear while its input's parts and its loads are placed, as its exit is below: a box
			// of each capacitor's size just past the switch's side by the capacitor's pins, released with the exit keeps. The
			// printer behind its input fuse F2 (BRI-189, lead-2, 10 Dec 2026): the e-stop Q2 hugged F2 and the parts on VMOT
			// alone (the buck U8, the jack's C2 and D3) filled the end of Q2 by its gate and drain, and its gate-drain C36 went
			// 14.7 mm off; the heater switch Q7's C43 16.3 mm, its loads round it.
			const swAt = placed.find((x) => x.ref === ref)
			if (swAt && swAt.rotation % 90 === 0) {
				for (const sp of pinCaps.filter((c) => (c.a as { ref: string }).ref === ref)) {
					const ends = [sp.a, sp.b].flatMap((e) => ("ref" in e && e.ref === ref ? [padOffset(footprintFor(p), p.pins.indexOf(e.pin) + 1, swAt.rotation)] : [])).filter((o): o is { x: number; y: number } => !!o)
					if (!ends.length) continue
					const ax = ends.reduce((t, o) => t + o.x, 0) / ends.length, ay = ends.reduce((t, o) => t + o.y, 0) / ends.length
					const [cw, chh] = sizeAt(sp.spec.footprint, 0)
					const sideX = Math.abs(ax) / (swAt.w / 2) >= Math.abs(ay) / (swAt.h / 2)
					const [kw, kh] = sideX ? [chh, cw] : [cw, chh]
					const k = sideX
						? { x: swAt.x + Math.sign(ax) * (swAt.w / 2 + gapMm + kw / 2), y: swAt.y + ay }
						: { x: swAt.x + ax, y: swAt.y + Math.sign(ay) * (swAt.h / 2 + gapMm + kh / 2) }
					if (Math.abs(k.x) + kw / 2 > W / 2 || Math.abs(k.y) + kh / 2 > H / 2) continue
					exitKeeps.push({ ref: `~cap:${sp.ref}`, x: k.x, y: k.y, w: kw, h: kh, rotation: 0 })
					placed.push(exitKeeps.at(-1)!)
				}
			}
			// A many-load switch's way out kept clear while the few-load switches and their loads are placed: a keep box in front
			// of its output pads, away from its own centre. Printer mock 3 at 100×80 (4 Dec 2026): the brick's J2 in a corner,
			// the heater switch Q7 with its fuse F1 and plugs J4, J5 landed beside the e-stop Q2's drain, and the buck U8 behind
			// them, so VMOT ran round Q2's drain and VMOT_SW was an island of In2 in every layout.
			// Only where a few-load switch shares its feed (the printer's Q7 on the brick's VMOT): the CNC's e-stop alone keeps its layout.
			if ((opts.switchExitMm ?? SWITCH_EXIT_MM) > 0 && !fewLoads && switches.some((x) => x.ref !== ref && x.input === input && few(x))) {
				const swBox = placed.find((x) => x.ref === ref)
				const ends = generatedNets(s).get(output) ?? []
				const outs = swBox ? p.pins.flatMap((pin, i) => (ends.includes(`${ref}.${pin}`) ? [padOffset(footprintFor(p), i + 1, swBox.rotation)] : [])).filter((o): o is { x: number; y: number } => !!o) : []
				if (swBox && outs.length) {
					const ox = outs.reduce((a, o) => a + o.x, 0) / outs.length, oy = outs.reduce((a, o) => a + o.y, 0) / outs.length, ol = Math.hypot(ox, oy) || 1
					const k = opts.switchExitMm ?? SWITCH_EXIT_MM
					exitKeeps.push({ ref: `~exit:${ref}`, x: (swBox.ox ?? swBox.x) + ox + (ox / ol) * (k / 2), y: (swBox.oy ?? swBox.y) + oy + (oy / ol) * (k / 2), w: k, h: k, rotation: 0 })
					placed.push(exitKeeps.at(-1)!)
				}
			}
			// The parts on the input alone (the jack's TVS and bulk capacitor, a buck's VIN) on the feed. When the input feeds
			// two switches, on the feed's far side from the centre: between the switches and the centre they walled VMOT in (the
			// printer's e-stop Q2 and heater switch Q7 on the brick's VMOT: VMOT in 2 pieces of In2, 3 Dec 2026). With one, at
			// the feed as before: moving them re-placed the whole CNC at 81x66, whose board then had a hole-clearance error.
			const shared = switches.filter((x) => x.input === input).length > 1
			const inputAt = shared ? { x: at.x - (dx / dl) * SWITCH_STEP_MM, y: at.y - (dy / dl) * SWITCH_STEP_MM } : at
			for (const q of free) if (!done.has(q.ref) && railsOf.get(q.ref)?.size === 1 && railsOf.get(q.ref)!.has(input)) put(q, inputAt)
			// An output rail with few loads (the printer's heater supply VHEAT_SW: the hotend's and the bed's plugs) has them
			// beside the switch, and each load's own return rail with them (HOTEND_N, BED_N: its low-side switch). Left to the
			// role order, the plugs and their MOSFETs sat at the far edge by the MCU's gate drivers and VHEAT_SW crossed
			// VMOT_SW's drivers on In2: VHEAT_SW and HOTEND_N each in 2 pieces in the printer mock (3 Dec 2026). A rail with
			// many loads (the e-stop's VMOT_SW: the drivers and fans) is laid out as before.
			if (fewLoads) {
				const returns = new Set(loads.flatMap((q) => [...railsOf.get(q.ref)!].filter((n) => n !== output && n !== input)))
				const netEnds = generatedNets(s)
				const padsOn = (q: Part, b: Placed, net: string) => q.pins.flatMap((pin, i) => (netEnds.get(net)?.includes(`${q.ref}.${pin}`) ? [padOffset(footprintFor(q), i + 1, b.rotation)] : [])).flatMap((o) => (o ? [{ x: (b.ox ?? b.x) + o.x, y: (b.oy ?? b.y) + o.y }] : []))
				const far = (ps: { x: number; y: number }[]) => (ps.length ? ps.reduce((t, o) => t + Math.hypot(o.x - sw.x, o.y - sw.y), 0) / ps.length : 0)
				// The switch's own pads on the output: each load turned so its supply pads face them. A plug with its return pad
				// toward the switch (the hotend's J4) left each pad an island of its rail; below the switch, half a turn didn't
				// help, a quarter did. Each turn is placed on trial (a plug reserves no capacitor spots) and the best kept.
				const swEntry = placed.find((x) => x.ref === ref)
				const outAt = swEntry ? padsOn(p, swEntry, output) : []
				const target = outAt.length ? { x: outAt.reduce((a, o) => a + o.x, 0) / outAt.length, y: outAt.reduce((a, o) => a + o.y, 0) / outAt.length } : sw
				const d = (ps: { x: number; y: number }[]) => (ps.length ? ps.reduce((a, o) => a + Math.hypot(o.x - target.x, o.y - target.y), 0) / ps.length : 0)
				for (const q of loads) {
					if (done.has(q.ref)) continue
					const back = [...(railsOf.get(q.ref) ?? [])].find((n) => returns.has(n))
					const fp = footprintFor(q)
					let pick: { rotation: number; score: number } | null = null
					for (const rotation of back ? [0, 90, 180, 270] : []) {
						const b = place(q.ref, fp, rotation, target)
						if (!b) continue
						const trial = capBoxes(b, fp).length === 0
						const score = d(padsOn(q, b, output)) - d(padsOn(q, b, back!)) / 2 + Math.hypot(b.x - target.x, b.y - target.y) / 4
						placed.splice(placed.indexOf(b), 1)
						if (!trial) { pick = null; break }
						if (!pick || score < pick.score) pick = { rotation, score }
					}
					put(q, target, pick?.rotation ?? 0)
				}
				// A load in series feeds the next one on its far rail (the bed's fuse F1, VHEAT_SW to BED_P, feeds the bed's plug J5 on
				// BED_P and BED_N): that one beside its pads on the rail they share, turned the same way, and its own far rail a
				// return (the bed's MOSFET Q4 then goes beside it). Left to the role order, J5 and Q4 sat at the far edge and BED_P
				// fell into 2 pieces of In2 in printer mock 2 (4 Dec 2026).
				for (const q of [...loads]) {
					const qb = placed.find((x) => x.ref === q.ref)
					if (!qb) continue
					for (const n of [...(railsOf.get(q.ref) ?? [])].filter((r) => r !== output && r !== input)) {
						const at = padsOn(q, qb, n)
						if (!at.length) continue
						const t = { x: at.reduce((a, o) => a + o.x, 0) / at.length, y: at.reduce((a, o) => a + o.y, 0) / at.length }
						const dt = (ps: { x: number; y: number }[]) => (ps.length ? ps.reduce((a, o) => a + Math.hypot(o.x - t.x, o.y - t.y), 0) / ps.length : 0)
						for (const x of free.filter((y) => y.ref !== ref && !loads.includes(y) && !done.has(y.ref) && railsOf.get(y.ref)?.size === 2 && railsOf.get(y.ref)!.has(n))) {
							const far2 = [...railsOf.get(x.ref)!].find((r) => r !== n)!
							const fp = footprintFor(x)
							let pick: { rotation: number; score: number } | null = null
							for (const rotation of [0, 90, 180, 270]) {
								const b = place(x.ref, fp, rotation, t)
								if (!b) continue
								const trial = capBoxes(b, fp).length === 0
								const score = dt(padsOn(x, b, n)) - dt(padsOn(x, b, far2)) / 2 + Math.hypot(b.x - t.x, b.y - t.y) / 4
								placed.splice(placed.indexOf(b), 1)
								if (!trial) { pick = null; break }
								if (!pick || score < pick.score) pick = { rotation, score }
							}
							put(x, t, pick?.rotation ?? 0)
							loads.push(x)
							returns.delete(n)
							returns.add(far2)
						}
					}
				}
				// Each return's switch beside the load whose return it is (the hotend's MOSFET Q3 beside its plug J4).
				for (const q of free.filter((x) => x.ref !== ref && !loads.includes(x) && railsOf.get(x.ref)?.size === 1 && returns.has([...railsOf.get(x.ref)!][0]))) {
					const back = [...railsOf.get(q.ref)!][0]
					const load = placed.find((x) => loads.some((l) => l.ref === x.ref && railsOf.get(l.ref)?.has(back)))
					const lp = load && loads.find((l) => l.ref === load.ref)
					const ends = load && lp ? padsOn(lp, load, back) : []
					// Past the load's return pads, away from its centre: on the plug's return side.
					const c = ends.length ? { x: ends.reduce((a, o) => a + o.x, 0) / ends.length, y: ends.reduce((a, o) => a + o.y, 0) / ends.length } : null
					const [lx, ly] = load ? [load.ox ?? load.x, load.oy ?? load.y] : [sw.x, sw.y]
					const dl2 = c ? Math.hypot(c.x - lx, c.y - ly) || 1 : 1
					if (done.has(q.ref)) continue
					const b = put(q, c ? { x: c.x + ((c.x - lx) / dl2) * 4, y: c.y + ((c.y - ly) / dl2) * 4 } : { x: lx, y: ly })
					// Its pads on the return toward the load's (an SO-8's drains on one side): turned half round when they face away.
					const entry = b && placed.find((x) => x.ref === q.ref)
					if (entry && c && !FOOTPRINT_OFFSET[footprintFor(q)]) {
						const mine = padsOn(q, entry, back)
						const all = q.pins.flatMap((_, i) => { const o = padOffset(footprintFor(q), i + 1, entry.rotation); return o ? [{ x: (entry.ox ?? entry.x) + o.x, y: (entry.oy ?? entry.y) + o.y }] : [] })
						const d = (ps: { x: number; y: number }[]) => (ps.length ? ps.reduce((a, o) => a + Math.hypot(o.x - c.x, o.y - c.y), 0) / ps.length : 0)
						if (mine.length && d(mine) > d(all)) entry.rotation = (entry.rotation + 180) % 360
					}
				}
			}
		}
		// Out of the middle of placed: every later part's index moves, so the fit index is rebuilt (left as it was, a part pushed
		// right after brought the length back and the index kept the old positions: printer mock 4's D8 on Q3, Q4 on JX2).
		if (exitKeeps.length) {
			for (const k of exitKeeps) placed.splice(placed.indexOf(k), 1)
			buckets = []
			indexed = 0
		}
	}
	for (const p of free) if (opts.early?.includes(p.ref)) put(p, centre)
	// An arm's servo rails in strips (gallery arm mock, lead-3, 30 Nov 2026): the brick's jack and the logic buck at the
	// end of the board away from the MCU, a bus with their parts beside them; then a column per servo rail across the
	// rest: its buck at the top edge with its input capacitors toward the bus, its inductor and output capacitors below,
	// its plugs just past them. Placed by role at the centre, the bucks sat mid-board with their outputs interleaved and
	// the plugs in one column in ref order (rails 3, 2, 1, 3, 1, 2): VSERVO1, VSERVO2 and VIN_BRICK each fell into 3 or 4
	// pieces on In2 at any board size, a split no larger board cures.
	const servoStrips = (armRails(s) ?? []).filter((r) => r.supplyRef && free.some((p) => p.ref === r.supplyRef))
	if (servoStrips.length >= 2) {
		const wide = new Set([...supplyRailWidths(s)].filter(([n, w]) => n !== "GND" && w > DEFAULT_TRACE_MM).map(([n]) => n))
		const nets = generatedNets(s)
		const railsOf = (ref: string) => [...wide].filter((n) => (nets.get(n) ?? []).some((e) => e.split(".")[0] === ref))
		const sups = supportParts(s).filter((x) => x.added)
		const onNet = (x: Support, net: string) => "net" in x.a && "net" in x.b && (x.a.net === net || x.b.net === net)
		const mcuRight = !mcu || mcu.x > 0
		const [a, b] = !mcu ? [-W / 2, W / 2] : mcuRight ? [-W / 2, mcu.x - mcu.w / 2 - 1] : [mcu.x + mcu.w / 2 + 1, W / 2]
		const top = -H / 2
		// The bus: the jack and the logic buck (each on the brick's rail alone), their parts on it beside them (the jack's
		// TVS and 11×9 mm bulk capacitor, the buck's input capacitors): left to the support pass, they landed mid-board in
		// VSERVO1's column.
		const bus = free.filter((p) => ["connector", "buck"].includes(p.role ?? "") && railsOf(p.ref).length === 1)
		for (const p of bus) {
			const want = { x: mcuRight ? a : b, y: top }
			const at = put(p, want) ?? want
			for (const sp of sups.filter((x) => x.near === p.ref && onNet(x, railsOf(p.ref)[0]))) if (place(sp.ref, sp.spec.footprint, 0, at)) done.add(sp.ref)
		}
		const busBoxes = placed.filter((o) => bus.some((p) => p.ref === o.ref) || sups.some((x) => x.ref === o.ref))
		// The columns share the width past the bus (the jack is 13.6 mm wide: across the whole span, column 1's buck went
		// into column 2).
		const [c0, c1] = mcuRight ? [Math.max(a, ...busBoxes.map((o) => o.x + o.w / 2)), b] : [a, Math.min(b, ...busBoxes.map((o) => o.x - o.w / 2))]
		servoStrips.forEach((r, i) => {
			const x = c0 + ((i + 0.5) * (c1 - c0)) / servoStrips.length
			put(free.find((p) => p.ref === r.supplyRef), { x, y: top + 8 })
			// Its input capacitors against the edge, where the bus runs: 4 mm above the buck they left VIN_BRICK a 1 mm neck
			// (1.65 mm needed) on boards up to 80×59.
			for (const sp of sups.filter((q) => q.near === r.supplyRef && !onNet(q, r.net) && bus.some((p) => onNet(q, railsOf(p.ref)[0]))))
				if (place(sp.ref, sp.spec.footprint, 0, { x, y: top + 2 })) done.add(sp.ref)
			// Each output part a step further down, two abreast: aimed at one spot beside the buck (the support pass) they
			// spiralled out into the next column (L1 in VSERVO2's).
			// In the column or not at all here: where the column is full, the nearest spot can be anywhere, and the gallery
			// arm's C31 (78×55, columns 11 mm wide beside the MCU) went to the far corner among VIN_BRICK's parts, an
			// island of VSERVO3. Tried further down the column, else left to the support pass beside the buck.
			const half = (c1 - c0) / servoStrips.length / 2
			let row = 0
			for (const [k, sp] of sups.filter((q) => q.near === r.supplyRef && onNet(q, r.net)).entries()) {
				for (; row < 12; row++) {
					const want = { x: x + (k % 2 ? 3 : -3), y: top + 16 + 3.5 * (Math.floor(k / 2) + row) }
					const [n, ch, resv] = [placed.length, channels.length, new Map(reservedCaps)]
					const b = place(sp.ref, sp.spec.footprint, 0, want)
					if (b && Math.abs(b.x - x) <= half) {
						done.add(sp.ref)
						break
					}
					placed.length = n
					channels.length = ch
					reservedCaps.clear()
					for (const [key, v] of resv) reservedCaps.set(key, v)
				}
			}
			// The plugs just past the rail's last part: at the far edge they left a gap the next rail's region crossed
			// (VSERVO3's capacitors reached 14 mm further than VSERVO2's and cut it in two).
			const own = placed.filter((o) => o.ref === r.supplyRef || sups.some((q) => q.ref === o.ref && q.near === r.supplyRef))
			const end = Math.max(top + 8, ...own.map((o) => o.y + o.h / 2))
			r.plugs.forEach((plug, k) => put(free.find((p) => p.ref === plug.ref), { x, y: Math.min(H / 2 - 3, end + 4 + 5 * k) }))
		})
	}
	for (const p of free) if (owners.has(p.ref)) put(p, centre)
	placeInductors()
	const sorted = [...pinEndedSupports(s)].sort((a, b) => first(a) - first(b))
	// A switcher's inductor after every pin capacitor, then beside its SW pad (BRI-189, lead-2, 10 Dec 2026): left to the
	// order of the rest, its spot was whatever room the parts before it left, and each added part moved it (the mill's L1
	// 9.7 mm from SW on cad's layout, 21.2 with the input fuse alone added, 22.2 with the fuse work). After the capacitors
	// so none yields to it: reserved when the switcher was placed, printer mock 3's U9 VCC capacitor C37 went 5.0 mm from
	// ground.
	const isSwitchL = (sp: Support) => !!opts.inductorRoom && sp.added && sp.spec.kind === "inductor" && SWITCHER_ROLES.has(parts.find((p) => p.ref === sp.near)?.role ?? "") && !!INDUCTOR_FOOTPRINTS[sp.spec.footprint]
	const lastPinCap = sorted.reduce((k, sp, i) => (sp.added && sp.spec.kind === "capacitor" && "ref" in sp.a ? i : k), -1)
	const supports = [...sorted.slice(0, lastPinCap + 1).filter((sp) => !isSwitchL(sp)), ...sorted.filter(isSwitchL), ...sorted.slice(lastPinCap + 1).filter((sp) => !isSwitchL(sp))]
	// Beside the switcher's SW pad, by the real pad (the plain layout trusts no own pad table for capacitors, knownPads;
	// the inductor goes beside its pad only when that is within INDUCTOR_REACH_MM, else as before).
	const besideSwitchPad = (sp: Support): boolean => {
		const sw = parts.find((p) => p.ref === sp.near)
		const box = boxOf(sp.near)
		const pin = "net" in sp.a ? (loopNets.get(sp.a.net) ?? []).find((e) => e.startsWith(`${sp.near}.`))?.slice(sp.near.length + 1) : undefined
		if (!sw || !box || !pin || box.rotation % 90 !== 0) return false
		const at = padOffset(footprintFor(sw), sw.pins.indexOf(pin) + 1, box.rotation)
		if (!at) return false
		const [lw] = sizeAt(sp.spec.footprint, 0)
		const side = Math.abs(at.x) >= Math.abs(at.y)
		const want = side ? { x: box.x + Math.sign(at.x) * (box.w / 2 + gapMm + lw / 2), y: box.y + at.y } : { x: box.x + at.x, y: box.y + Math.sign(at.y) * (box.h / 2 + gapMm + lw / 2) }
		const [n, ch, resv] = [placed.length, channels.length, new Map(reservedCaps)]
		// Pad 1 (the SW end) toward the switcher: turned so -x of the inductor faces it.
		const rotation = side ? (at.x > 0 ? 0 : 180) : at.y > 0 ? 90 : 270
		// The spot the switcher reserved, when it still had room for it then (capBoxes); a pin capacitor may have taken part of it.
		const exact = reservedCaps.get(sp.ref)
		const b = exact ? place(sp.ref, sp.spec.footprint, 0, { x: exact.x, y: exact.y }, undefined, exact) : place(sp.ref, sp.spec.footprint, rotation, want)
		const mm = b ? inductorReaches(s, placed).find((r) => r.inductor === sp.ref)?.mm ?? Infinity : Infinity
		if (b && mm <= INDUCTOR_REACH_MM) return true
		placed.length = n
		channels.length = ch
		reservedCaps.clear()
		for (const [key, v] of resv) reservedCaps.set(key, v)
		return false
	}
	for (const sp of supports) {
		const want = besidePin(sp.a) ?? besideCrystal(sp.a) ?? boxOf(sp.near) ?? centre
		if (sp.added) {
			if (done.has(sp.ref)) continue
			if (isSwitchL(sp) && besideSwitchPad(sp)) {
				done.add(sp.ref)
				continue
			}
			// A part's own pin capacitors, together when one of them is between two of its pads (alongPads): each can lie
			// out from its pad or along its pads, and the next one's room depends on where the first went (the 42×29 rover
			// with U5 turned 180°: VINT's capacitor along its pads took the column VCP's needed). Every combination is tried
			// (at most 2^4) and the one whose farthest capacitor end is nearest its pad is kept.
			const owner = "ref" in sp.a ? sp.a.ref : null
			const group = owner && sp.spec.kind === "capacitor" ? supports.filter((o) => o.added && o.spec.kind === "capacitor" && "ref" in o.a && o.a.ref === owner && !done.has(o.ref)) : []
			if (opts.capsAlong && group.length && group.length <= 4 && group.some((o) => alongPads(o))) {
				const mark = placed.length
				const lay = (order: Support[], mask: number): number => {
					placed.length = mark
					let worst = 0
					order.forEach((o, i) => {
						const hug = first(o) === 0 ? mcuPart?.ref : undefined
						const along = mask & (1 << i) ? alongPads(o) : null
						const ow = besidePin(o.a) ?? boxOf(o.near) ?? centre
						const b = along ? place(o.ref, o.spec.footprint, along.rotation, along.want, hug) : place(o.ref, o.spec.footprint, 0, ow, hug)
						if (b && !along && facesAway(b, o)) b.rotation = 180
						worst = Math.max(worst, b ? reach(b, o) : Infinity)
					})
					return worst
				}
				// The order matters too: the first placed takes the spot it wants. Every order for up to three capacitors.
				const orders = group.length <= 3 ? permutations(group) : [group]
				let best = { order: group, mask: 0 }
				let bestWorst = Infinity
				for (const order of orders)
					for (let mask = 0; mask < 1 << order.length; mask++) {
						if (order.some((o, i) => mask & (1 << i) && !alongPads(o))) continue
						const w = lay(order, mask)
						if (w < bestWorst - 1e-9) [best, bestWorst] = [{ order, mask }, w]
					}
				lay(best.order, best.mask)
				for (const o of group) done.add(o.ref)
				continue
			}
			done.add(sp.ref)
			// Across two pins of one part (VCP to VS2): its reserved spot, between the pads, is the target; beside the first
			// pad alone the grid spot there won and the second end was 7 mm off (CNC mock 8, 26 Nov 2026).
			const exact = reservedCaps.get(sp.ref)
			const both = exact && acrossSides(sp)
			const b = place(sp.ref, sp.spec.footprint, 0, both ? { x: exact.x, y: exact.y } : want, first(sp) === 0 ? mcuPart?.ref : undefined, exact)
			if (b && facesAway(b, sp)) b.rotation = 180
			if (b) turnToGround(b, sp)
		} else put(free.find((p) => p.ref === sp.ref), want)
	}
	for (const p of free) fuseBeside(p) ?? put(p, centre)
	let debug: Placed | null = null
	if (debugEnabled(s) && debugPinout(s)) {
		const underside = (ref: string) => connectorRefs.has(ref) || ["mcu", "usb-c", "connector", "button", "battery"].includes(parts.find((p) => p.ref === ref)?.role ?? "")
		const usbBoxes = placed.filter((b) => connectorRefs.has(b.ref) || parts.find((p) => p.ref === b.ref)?.role === "usb-c")
		const supports = mountingHoles(s).length ? [] : [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => ({ x: sx * (W / 2 - 3), y: sy * (H / 2 - 3), w: 5, h: 5 }))
		const gap = (a: { x: number; y: number; w: number; h: number }, o: { x: number; y: number; w: number; h: number }) => Math.max(Math.abs(a.x - o.x) - (a.w + o.w) / 2, Math.abs(a.y - o.y) - (a.h + o.h) / 2)
		// Each part as far as its copper and courtyard reach (a dual-row IC's pads past its placement box): the holes clear that.
		const copperBoxes = placed.map((o) => {
			const d = dualRowExtent(parts.find((p) => p.ref === o.ref)?.footprint ?? "")
			if (!d) return o
			const [dw, dh] = Math.abs(o.rotation) % 180 === 90 ? [d[1], d[0]] : d
			return { ...o, w: Math.max(o.w, dw), h: Math.max(o.h, dh) }
		})
		let bestD = Infinity
		for (const rotation of [0, 90] as const) {
			const [w, h] = rotation === 0 ? [TC2030_ENVELOPE.w, TC2030_ENVELOPE.h] : [TC2030_ENVELOPE.h, TC2030_ENVELOPE.w]
			for (let i = 0; i <= W / GRID_MM; i++)
				for (let j = 0; j <= H / GRID_MM; j++) {
					const b: Placed = { ref: "JD1", x: -W / 2 + i * GRID_MM, y: -H / 2 + j * GRID_MM, w, h, rotation }
					const d = Math.hypot(b.x - centre.x, b.y - centre.y)
					if (d >= bestD - 1e-9) continue
					if (Math.abs(b.x) + w / 2 > W / 2 - EDGE_MARGIN_MM || Math.abs(b.y) + h / 2 > H / 2 - EDGE_MARGIN_MM) continue
					// The pads are on the underside: only a part that reaches it (a connector, the module, a battery, a
					// button) keeps clear of the whole footprint. Every top part keeps clear of the three holes.
					if (placed.some((o) => underside(o.ref) && gap(b, o) < TC2030.clearMm)) continue
					const holes = TC2030.holes.map(([hx, hy]) => ({ ...debugAt(hx, hy, b.x, b.y, rotation), w: TC2030.holeDiameterMm, h: TC2030.holeDiameterMm }))
					if (holes.some((hb) => copperBoxes.some((o) => gap(hb, o) < DEBUG_HOLE_CLEAR_MM) || keepouts.some((o) => overlaps(hb, o)))) continue
					if (keepouts.some((o) => overlaps(b, o)) || usbBoxes.some((o) => gap(b, o) < TEST_PAD.usbClearMm) || supports.some((o) => overlaps(b, o))) continue
					// Clear of the module antenna's keep-out band, as every top part is (fits): copper on the underside detunes
					// the antenna as much, and the ground plane is notched there, so a GND pad in it reaches no plane.
					if (antennaZone && overlaps(b, antennaZone)) continue
					;[debug, bestD] = [b, d]
				}
		}
	}
	return { parts: placed, debug, blocked, antennaZone: antennaZone && mcu ? { ...antennaZone, module: { x: mcu.x, y: mcu.y, w: mcu.w, h: mcu.h } } : null }
}

// Production-test pads (contract field test): one round copper pad per probed net on the bottom layer, where a
// bed-of-nails fixture's pogo pins reach the board lying face up on it. On a 2.54 mm grid, a common pogo pitch, and
// at least 3 mm in from the edge (the fixture's nest holds the board by its edge). None goes under the module (its antenna
// wants no copper), a connector, the microphone's sound hole, or a mounting hole's keep-out.
export const TEST_PAD = { diameterMm: 1.5, pitchMm: 2.54, edgeMm: 3, clearMm: 1, usbClearMm: 3 }

export interface TestPoint {
	ref: string
	net: string
	// Board-centred, like pcbX/pcbY, and in the contract frame (origin at the board's bottom-left corner), top view.
	x: number
	y: number
	xMm: number
	yMm: number
}

export function testPoints(s: ContractSnapshot, opts: PadOpts = {}): { placed: TestPoint[]; unplaced: string[] } {
	if (!s.values.outline || !s.values.test) return { placed: [], unplaced: [] }
	return padsOf(s, "test", opts)
}

// Bring-up pads (engineer, 13 Nov 2026: test points on every design, on by default): bare pads on the underside for
// the first bench session, on ground, the board's rails, a debug UART and each signal of a cable link to another board.
// Only without a production test (which probes every net it lists) and unless requirements.testPads is false. They come
// after every other pad and take only the room left: a pad with no room is dropped, never a reason to grow the board
// (the smallest board is found from the parts' placement alone). A net another bottom pad already carries (the recovery
// pads' GND) gets no second pad. VBUS has none: it is probed at the USB-C connector.
// TODO(learned parts): the nets a learned part adds (an amplifier's input and outputs) join this set once learned parts
// are wired into the board.
const UART_SIGNAL = /(^|_)(UART\d*|DEBUG|DBG|CONSOLE)_?(TX|RX)$|^U\d_(TX|RX)$|^L\d+_(TX|RX)$/i
export function bringupNets(s: ContractSnapshot): string[] {
	const { outline, test, requirements, pins = [], parts = [] } = s.values
	if (!outline || test || requirements?.testPads === false) return []
	const gen = generatedNets(s)
	const has = (net: string) => (gen.get(net)?.length ?? 0) >= 2
	const rails = [netName(SUPPLY_RAIL), ...(s.values.rails ?? []).map((r) => netName(r.name)), ...(parts.some((p) => p.role === "battery") ? ["VBAT"] : [])]
	const signals = pins.map((p) => p.signal)
	const links = linkBusTraces(s).map((t) => t.net)
	const nets = ["GND", ...rails.filter(has), ...signals.filter((n) => UART_SIGNAL.test(n)), ...links]
	return [...new Set(nets)]
}
export function bringupPads(s: ContractSnapshot, opts: PadOpts = {}): { placed: TestPoint[]; unplaced: string[] } {
	return padsOf(s, "bringup", opts)
}

// The layout the pads go round: every placement option the board is built with, else the debug footprint's spot was
// found on another layout (the arm board, 26 Nov 2026: C2 over JD1's holes on a pinPads layout; the CNC, 30 Nov 2026:
// C17 over them on the layout with the LDO 11 mm from USB, the pads placed round the default 8 mm one).
type PadOpts = Omit<PlacementOptions, "routingDisabled" | "drawCaps" | "debugPort">
export const padOptsOf = (o: PlacementOptions): PadOpts => {
	const { routingDisabled: _r, drawCaps: _d, debugPort: _p, ...rest } = o
	return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== false))
}
function padsOf(s: ContractSnapshot, kind: PadKind, opts: PadOpts = {}): { placed: TestPoint[]; unplaced: string[] } {
	if (!s.values.outline) return { placed: [], unplaced: [] }
	const { placed, unplaced } = bottomPads(s, opts)
	return { placed: placed.filter((p) => p.kind === kind).map(({ kind: _k, ...p }) => p), unplaced: unplaced.filter((u) => u.kind === kind).map((u) => u.net) }
}

// The recovery pads (engineer, 8 Nov 2026, over a 7×9 mm button that made the logger's smallest board 27% bigger): BOOT
// on the MCU's boot pin and GND, bare copper on the bottom beside the production test pads. Shorted while the board
// powers up, they start the ROM downloader. BOOT joins the net of the signal that shares the pin (I2C_SCL on the
// logger), else its own net, BOOT.
export const RECOVERY_BOOT_NET = "BOOT"
export function recoveryPads(s: ContractSnapshot, opts: PadOpts = {}): { placed: TestPoint[]; unplaced: string[] } {
	if (!recoveryBootNet(s)) return { placed: [], unplaced: [] }
	return padsOf(s, "recovery", opts)
}

export function recoveryBootNet(s: ContractSnapshot): string | null {
	const boot = recoveryBootPin(s)
	if (!boot) return null
	const on = (s.values.pins ?? []).filter((p) => p.gpio === boot.gpio)
	if (on.some((p) => !sharesBootPin(p.signal))) return null
	return on[0]?.signal ?? RECOVERY_BOOT_NET
}

// Placing the parts is the slow step, and every consistency check and designer turn asks for the pads: the last few
// results are kept, keyed on the whole contract (placement reads most of it).
type PadKind = "test" | "recovery" | "bringup"
type BottomPads = { placed: (TestPoint & { kind: PadKind })[]; unplaced: { net: string; kind: PadKind }[]; debug: DebugPlacement | null; debugUnplaced: boolean }
const bottomPadsCache = new Map<string, BottomPads>()
// capsAlong: the pads around the layout with the pin capacitors along their pads (PlacementOptions.capsAlong), whose
// debug footprint can sit elsewhere; the default layout's otherwise.
function bottomPads(s: ContractSnapshot, opts: PadOpts = {}): BottomPads {
	const o = padOptsOf(opts)
	const key = `${JSON.stringify(Object.entries(o).sort())}${JSON.stringify(s.values)}\u0000${measuredLayersKey(s)}`
	const hit = bottomPadsCache.get(key)
	if (hit) return structuredClone(hit)
	const result = bottomPadsUncached(s, o)
	if (bottomPadsCache.size >= 16) bottomPadsCache.delete(bottomPadsCache.keys().next().value!)
	bottomPadsCache.set(key, result)
	return structuredClone(result)
}

function bottomPadsUncached(s: ContractSnapshot, opts: PadOpts): BottomPads {
	const { outline, test, parts = [], pins = [] } = s.values
	const bootNet = recoveryBootNet(s)
	const bringup = bringupNets(s)
	const pinout = debugEnabled(s) ? debugPinout(s) : null
	if (!outline || (!test && !bootNet && !bringup.length && !pinout)) return { placed: [], unplaced: [], debug: null, debugUnplaced: false }
	const [W, H] = [outline.widthMm, outline.heightMm]
	const layout = layoutBoard(s, opts)
	const boxes = layout.parts
	const byRef = new Map(boxes.map((b) => [b.ref, b]))
	const connectorRefs = new Set((s.values.connectors ?? []).map((c) => c.ref))
	const roleBox = (...roles: string[]) => roles.map((r) => parts.find((p) => p.role === r)).map((p) => p && byRef.get(p.ref)).find(Boolean)
	const blocked: { x: number; y: number; w: number; h: number }[] = [
		// Parts with a body or holes below the board's bottom face, or (the module) an antenna over it: by role, and any
		// through-hole footprint whatever its role (a power terminal has plated holes on both faces).
		...boxes.filter((b) => { const p = parts.find((x) => x.ref === b.ref); return connectorRefs.has(b.ref) || ["mcu", "usb-c", "connector", "button", "battery"].includes(p?.role ?? "") || (p ? THROUGH_HOLE_FOOTPRINT.test(footprintFor(p)) : false) }).map((b) =>
			// The USB-C connector's pads and locating holes leave its routing little room; a pad beside it pushed a via
			// next to a locating hole (45 mm logger: 2 hole-clearance errors, 0 without the pads).
			connectorRefs.has(b.ref) || parts.find((p) => p.ref === b.ref)?.role === "usb-c" ? { ...b, w: b.w + 2 * TEST_PAD.usbClearMm, h: b.h + 2 * TEST_PAD.usbClearMm } : b),
		...mountingHoles(s).map((h) => ({ x: h.x, y: h.y, w: MOUNTING_HOLE.keepoutMm, h: MOUNTING_HOLE.keepoutMm })),
		// On this layout's own microphone, not the board's default layout's (a band being tried, antennaLayout).
		...micPorts(s, boxes).map((m) => ({ x: m.xMm - W / 2, y: m.yMm - H / 2, w: 3, h: 3 })),
		// The module antenna's keep-out band: no copper there on any layer, the underside's pads included (the arm, 8 Dec
		// 2026: the debug footprint sat in the band, outside the ground plane's notch, its GND pad joined to nothing).
		...(layout.antennaZone ? [layout.antennaZone] : []),
		// A part with no copper allowed under its body, on any layer: its body (the 43×28 rover's TP4 sat under the
		// SHT40, 30 Nov 2026, and tscircuit's keepout check refused to route the board).
		...boxes.flatMap((b) => {
			const p = parts.find((x) => x.ref === b.ref)
			const body = p && noCopperUnder(p)
			if (!body) return []
			const [w, h] = b.rotation % 180 === 0 ? body : [body[1], body[0]]
			return [{ x: b.ox ?? b.x, y: b.oy ?? b.y, w, h }]
		}),
		// Without mounting holes the fixture rests the board on corner supports (py/fixture.py: 5 mm, 3 mm in).
		...(mountingHoles(s).length ? [] : [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => ({ x: sx * (W / 2 - 3), y: sy * (H / 2 - 3), w: 5, h: 5 }))),
	]
	// Where each net is wanted: next to the part it serves, so its trace stays short. VBUS at the charger or LDO input,
	// not at the USB-C connector: there its via landed beside the connector's locating hole (45 mm logger, 2 errors).
	const anchor = (net: string): { x: number; y: number } => {
		const pin = pins.find((p) => p.signal === net)
		const box = pin ? byRef.get(pin.partRef) : net === "VBUS" ? roleBox("charger", "ldo") : net === "VBAT" ? roleBox("battery", "charger") : roleBox("ldo", "mcu")
		return box ?? { x: 0, y: 0 }
	}
	const P = TEST_PAD.pitchMm
	const half = TEST_PAD.diameterMm / 2 + TEST_PAD.clearMm
	const cells: { x: number; y: number }[] = []
	for (let i = -Math.floor(W / 2 / P); i <= Math.floor(W / 2 / P); i++)
		for (let j = -Math.floor(H / 2 / P); j <= Math.floor(H / 2 / P); j++) {
			const c = { x: +(i * P).toFixed(3), y: +(j * P).toFixed(3) }
			if (Math.abs(c.x) > W / 2 - TEST_PAD.edgeMm || Math.abs(c.y) > H / 2 - TEST_PAD.edgeMm) continue
			if (blocked.some((b) => Math.abs(c.x - b.x) < b.w / 2 + half && Math.abs(c.y - b.y) < b.h / 2 + half)) continue
			cells.push(c)
		}
	const placed: BottomPads["placed"] = []
	const unplaced: BottomPads["unplaced"] = []
	const used = new Set<number>()
	const mcuBox = roleBox("mcu")
	const wanted = [
		...(test?.points ?? []).map((net, i) => ({ net, ref: `TP${i + 1}`, kind: "test" as const, want: anchor(net) })),
		// BOOT beside the part whose signal shares the pin (its trace stays short), else beside the module; GND next to it.
		...(bootNet ? [bootNet, "GND"].map((net, i) => ({ net, ref: `TPR${i + 1}`, kind: "recovery" as const, want: (i === 0 && bootNet !== RECOVERY_BOOT_NET ? anchor(net) : mcuBox) ?? { x: 0, y: 0 } })) : []),
		// Last: bring-up pads take what room is left, none on a net that already has a pad.
		...bringup.filter((net) => !(bootNet && (net === bootNet || net === "GND"))).map((net, i) => ({ net, ref: `TP${i + 1}`, kind: "bringup" as const, want: anchor(net) })),
	]
	let debug: DebugPlacement | null = null
	const placeOne = ({ net, ref, kind, want: wantedAt }: { net: string; ref: string; kind: PadKind; want: { x: number; y: number } }) => {
		const recovery = kind === "recovery"
		const prior = placed.find((p) => p.kind === "recovery")
		const want = recovery && prior ? prior : wantedAt
		let best = -1
		for (let k = 0; k < cells.length; k++) if (!used.has(k) && (best < 0 || Math.hypot(cells[k].x - want.x, cells[k].y - want.y) < Math.hypot(cells[best].x - want.x, cells[best].y - want.y) - 1e-9)) best = k
		if (best < 0) return void unplaced.push({ net, kind })
		used.add(best)
		const c = cells[best]
		placed.push({ ref, net, kind, x: c.x, y: c.y, xMm: +(c.x + W / 2).toFixed(3), yMm: +(c.y + H / 2).toFixed(3) })
	}
	// The debug footprint first, on the spot placement reserved for it; the pads' cells over it are taken.
	if (pinout && layout.debug) {
		debug = debugFrom(layout.debug, pinout, W, H)
		const e = debugEnvelope(debug.rotation)
		cells.forEach((c, k) => { if (Math.abs(c.x - debug!.x) < e.w / 2 + half && Math.abs(c.y - debug!.y) < e.h / 2 + half) used.add(k) })
	}
	wanted.forEach(placeOne)
	return { placed, unplaced, debug, debugUnplaced: !!pinout && !debug }
}

// The debug footprint (engineer, 13 Nov 2026, "A"): Tag-Connect TC2030-IDC-NL, the no-legs plug-of-nails cable, so any
// stock TC2030 cable, or a pogo head of our own, reaches the chip with nothing fitted. Drawing TC2030-IDC-NL-FP rev A
// (2011), top view: six contact pads ø0.787 mm in two rows at ±0.635 mm, columns 1.27 mm apart, pin 1 beside the single
// alignment hole; three non-plated holes ø0.991 mm at (-2.54, 0) and (+2.54, ±1.016); no solder paste on the pads; no
// tracks or vias between the pads; no other track within 0.020" of a pad (not enforced: tscircuit has no per-pad
// clearance rule); "DNL" in the BOM, so nothing is listed. The coordinates are the drawing's: tscircuit mirrors a
// bottom-side footprint itself (checked on a build, 13 Nov 2026), and this file mirrors them the same way.
export const TC2030 = {
	footprint: "Tag-Connect TC2030-IDC-NL",
	padDiameterMm: 0.787,
	holeDiameterMm: 0.991,
	clearMm: 0.508,
	pads: [[1, -1.27, -0.635], [2, -1.27, 0.635], [3, 0, -0.635], [4, 0, 0.635], [5, 1.27, -0.635], [6, 1.27, 0.635]] as const,
	holes: [[-2.54, 0], [2.54, 1.016], [2.54, -1.016]] as const,
}
// Pads and holes, unrotated: x ±(2.54 + 0.4955), y ±(1.016 + 0.4955).
// A hole's edge from a top part's body (an assumption: clear of its pads and courtyard, as a via would be).
const DEBUG_HOLE_CLEAR_MM = 0.3
const TC2030_ENVELOPE = { w: 2 * (2.54 + 0.991 / 2), h: 2 * (1.016 + 0.991 / 2) }
const debugEnvelope = (rotation: 0 | 90) => {
	const w = TC2030_ENVELOPE.w + 2 * TC2030.clearMm, h = TC2030_ENVELOPE.h + 2 * TC2030.clearMm
	return rotation === 0 ? { w, h } : { w: h, h: w }
}
// The drawing's (x, y) on the underside at (cx, cy), rotated counter-clockwise: mirrored in x first, as tscircuit does.
function debugAt(x: number, y: number, cx: number, cy: number, rotation: 0 | 90): { x: number; y: number } {
	const [mx, my] = [-x, y]
	const [rx, ry] = rotation === 0 ? [mx, my] : [-my, mx]
	return { x: +(cx + rx).toFixed(3), y: +(cy + ry).toFixed(3) }
}

export type DebugEnd = { net: string } | { ref: string; pin: string } | null
export interface DebugPinout {
	standard: "tc2030-swd" | "tc2030-esp-uart"
	pins: { pin: number; name: string; end: DebugEnd }[]
}
export interface DebugPlacement {
	ref: "JD1"
	// Board-centred, and in the contract frame (origin bottom-left), top view.
	x: number
	y: number
	xMm: number
	yMm: number
	rotation: 0 | 90
	pinout: DebugPinout
	pads: { pin: number; name: string; end: DebugEnd; x: number; y: number }[]
	holes: { x: number; y: number }[]
}

function debugEnabled(s: ContractSnapshot): boolean {
	return !!s.values.outline && s.values.requirements?.debugPort !== false
}

// What each of the six pins carries, from the MCU's profile. An STM32 (any SWD chip) gets ARM's standard TC2030 pinout:
// 1 VCC, 2 SWDIO, 3 NRST, 4 SWCLK, 5 GND, 6 SWO (only on a Cortex-M3/M4/M7: a Cortex-M0+ has no SWO). An ESP32 gets the
// UART-download one Espressif's programmers use: 1 3V3, 2 TXD0, 3 EN, 4 RXD0, 5 GND, 6 the boot pin. A pin the contract
// gives to another job is left unconnected (null): the cable never shares a line with something else. None when the
// chip has no profile, the board no 3V3 rail, or neither data line is free.
export function debugPinout(s: ContractSnapshot): DebugPinout | null {
	const { parts = [], pins = [], rails = [] } = s.values
	const mcu = parts.find((p) => p.role === "mcu")
	const prof = mcu ? profileForPart(mcu) : null
	if (!mcu || !prof || !rails.some((r) => r.name === SUPPLY_RAIL)) return null
	const supply = { net: netName(SUPPLY_RAIL) }
	const GND = { net: "GND" }
	const chip = chipProfile(mcu)
	const labels = chip ? new Set(chipPadLabels(chip).values()) : null
	// The pad's name in traces: a chip's label, a module pin the contract lists, else the module's pad number.
	const pad = (name: string): DebugEnd => {
		if (labels) return labels.has(name) ? { ref: mcu.ref, pin: name } : null
		if (mcu.pins.includes(name)) return { ref: mcu.ref, pin: name }
		const n = prof.pins.find((p) => p.name === name)?.pads[0]
		return n ? { ref: mcu.ref, pin: `pin${n}` } : null
	}
	// A design pin: its contract net when the contract uses it for the same job (fits), the bare pad when it is free.
	const designPin = (name: string | undefined, fits: (signal: string) => boolean): DebugEnd => {
		if (!name) return null
		const pin = prof.pins.find((p) => p.name === name)
		const used = pin ? pins.filter((p) => p.gpio === pin.index) : []
		if (used.length) return used.every((u) => fits(u.signal)) ? { net: used[0].signal } : null
		return pad(name)
	}
	const never = () => false
	let out: DebugPinout
	if (prof.programming.method === "swd") {
		const [dio, clk] = prof.programming.pins
		const resetJob = prof.support.find((j) => /NRST|reset/i.test(j.job) && j.a.startsWith("pin:"))
		const resetName = resetJob?.a.slice(4) ?? prof.power.find((x) => x.net === "reset")?.name
		const swo = /Cortex-M(3|4|7)/i.test(prof.core) && prof.pins.some((p) => p.name === "PB3" && p.signals.some((x) => /SWO/.test(x))) ? "PB3" : undefined
		out = { standard: "tc2030-swd", pins: [
			{ pin: 1, name: "VCC", end: supply },
			{ pin: 2, name: "SWDIO", end: designPin(dio, never) },
			{ pin: 3, name: "NRST", end: resetName ? pad(resetName) : null },
			{ pin: 4, name: "SWCLK", end: designPin(clk, never) },
			{ pin: 5, name: "GND", end: GND },
			{ pin: 6, name: "SWO", end: designPin(swo, never) },
		] }
	} else if (prof.console && mcu.pins.includes("EN")) {
		const boot = recoveryBootPin(s) ?? debugBootPin(s)
		const shared = boot ? (s.values.pins ?? []).find((p) => p.gpio === boot.gpio)?.signal : undefined
		const bootNet = recoveryBootNet(s) ?? (boot ? shared ?? RECOVERY_BOOT_NET : null)
		const uart = (dir: "TX" | "RX") => (signal: string) => UART_SIGNAL.test(signal) && signal.toUpperCase().endsWith(dir)
		out = { standard: "tc2030-esp-uart", pins: [
			{ pin: 1, name: "3V3", end: supply },
			{ pin: 2, name: "TXD0", end: designPin(prof.console.tx, uart("TX")) },
			{ pin: 3, name: "EN", end: { net: MCU_EN_NET } },
			{ pin: 4, name: "RXD0", end: designPin(prof.console.rx, uart("RX")) },
			{ pin: 5, name: "GND", end: GND },
			{ pin: 6, name: "BOOT", end: !boot || !bootNet ? null : bootNet === RECOVERY_BOOT_NET ? { ref: boot.mcu.ref, pin: boot.pin } : { net: bootNet } },
		] }
	} else return null
	return out.pins[1].end || out.pins[3].end ? out : null
}

// The footprint on the spot placement reserved for it (layoutBoard), its pads and holes in board coordinates.
function debugFrom(box: Placed, pinout: DebugPinout, W: number, H: number): DebugPlacement {
	const { x, y } = box
	const rotation = box.rotation === 90 ? 90 : 0
	return {
		ref: "JD1", x, y, rotation, xMm: +(x + W / 2).toFixed(3), yMm: +(y + H / 2).toFixed(3), pinout,
		pads: TC2030.pads.map(([pin, px, py]) => ({ pin, name: pinout.pins[pin - 1].name, end: pinout.pins[pin - 1].end, ...debugAt(px, py, x, y, rotation) })),
		holes: TC2030.holes.map(([hx, hy]) => debugAt(hx, hy, x, y, rotation)),
	}
}

// The debug footprint as placed on this board, or why not: off (requirements.debugPort false, no pinout) or no room.
export function debugPort(s: ContractSnapshot, opts: PadOpts = {}): { placed: DebugPlacement | null; unplaced: boolean } {
	if (!debugEnabled(s) || !debugPinout(s)) return { placed: null, unplaced: false }
	const b = bottomPads(s, opts)
	return { placed: b.debug, unplaced: b.debugUnplaced }
}

function at(placement: Map<string, Placed>, ref: string): string {
	const b = placement.get(ref)
	return b ? ` pcbX={${+(b.ox ?? b.x).toFixed(2)}} pcbY={${+(b.oy ?? b.y).toFixed(2)}} pcbRotation={${b.rotation}}` : ""
}

// The power and USB nets the generator wires on top of the contract's own signals: GND, the 3V3 rail, VBUS, VBAT (when
// there is a charger) and USB D±, with the support passives' ends. Ends are "REF.pin". Only nets that reach at least
// two components are kept; a one-component net can't be routed.
// An ESP32 module's EN, between its RC delay (supportParts) and the chip.
export const MCU_EN_NET = "MCU_EN"
const POWER_NETS = ["GND", netName(SUPPLY_RAIL), "VBUS", "VBAT", "USB_DP", "USB_DN", USB_SENSE_NET, MCU_EN_NET, "MOTOR_A1", "MOTOR_A2", "MOTOR_B1", "MOTOR_B2", "MOTOR_C1", "MOTOR_C2", "MOTOR_D1", "MOTOR_D2", "SERVO1", "SERVO2"]

// A rover's motor connectors: two-pin connectors, in ref order (JM1 motor A, JM2 motor B).
// A motor's plug: a 2-pin one (pins 1 and 2), or an encoder gearmotor's 6-pin one (M1, M2 for the motor, VCC, GND and
// ENCA/ENCB for its encoder; catalog SM06B-SRSS-TB).
// The motor drivers in ref order: one on a differential rover, two on a skid-steer one (front, then rear).
export const motorDrivers = (parts: Part[]) => parts.filter((p) => p.role === "motor-driver").sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }))
// The rear driver's inputs (a skid-steer rover): its AIN1/AIN2 on the nets of the front driver's AIN1/AIN2 (the left
// side), its BIN1/BIN2 on those of BIN1/BIN2 (the right): each side's two motors run on the same PWM.
export function skidDriverTraces(s: ContractSnapshot): { net: string; ref: string; pin: string }[] {
	const [front, rear] = motorDrivers(s.values.parts ?? [])
	if (!front || !rear || s.values.mechanics?.drive.kind !== "skid4") return []
	return (s.values.pins ?? []).filter((p) => p.partRef === front.ref && /^[AB]IN[12]$/.test(p.partPin) && rear.pins.includes(p.partPin)).map((p) => ({ net: p.signal, ref: rear.ref, pin: p.partPin }))
}
export const motorConnectors = (parts: Part[]) => parts.filter(isMotorPlug).sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }))

// The router's default track (tscircuit 0.0.3042: 0.15 mm), enough for the rails up to about 0.6 A (IPC-2221 below).
export const DEFAULT_TRACE_MM = 0.15
// IPC-2221's external-layer track width for a current: A = (I / (k·ΔT^0.44))^(1/0.725) mil², k = 0.048, over 1 oz
// copper (1.378 mil thick), for a 10 °C rise (IPC-2221 §6.2 / Fig. 6-4; the common chart's conservative choice). An
// ESTIMATE of the chart, not a thermal simulation; rounded up to 0.05 mm.
export function ipc2221WidthMm(amps: number, riseC = 10): number {
	const areaMil2 = (amps / (0.048 * riseC ** 0.44)) ** (1 / 0.725)
	return Math.round(Math.ceil(((areaMil2 / 1.378) * 0.0254) / 0.05 - 1e-9) * 5) / 100
}
// The widest track that still reaches a pin of a 2.54 mm header without touching its neighbours (pads about Ø1.7 mm,
// 0.2 mm clearance each side: 2.54 - 1.7 - 0.4 ≈ 0.45 mm beside a pad, about 1 mm onto one). Wider than this, a track
// cut across the next pins (a 2.8 mm GND track over a HAT's header pins 27-29, 15 Nov 2026): such a net is a pour.
export const MAX_TRACK_MM = 1
export const POUR = { clearanceMm: 0.3, edgeMm: 0.5 }
// The track width each supply net needs where the default is too thin: a rail by its peak load (loadMa), ground by the
// largest rail's (the return carries it). A board whose rails all fit the default gets none, so its routing is unchanged.
// An emergency stop button's plug (role estop, pins VBAT and VM): its NC contact opens the motors' supply
// (catalog/mechanics.json safety; Eurobot General Rules 1.2 F.4.c). With one, the driver's VM is fed from MOTOR_VM.
export const MOTOR_VM_NET = "MOTOR_VM"
export function estopPlug(parts: Part[]): Part | undefined {
	return parts.find((p) => p.role === "estop" && p.pins.includes("VBAT") && p.pins.includes("VM"))
}
// The net a motor driver's VM sits on: after the emergency stop when there is one, else the cell (or USB's VBUS with no
// cell on the board).
export function motorSupplyNet(parts: Part[]): string {
	if (estopPlug(parts)) return MOTOR_VM_NET
	return parts.some((p) => p.role === "charger" || p.role === "battery") ? "VBAT" : "VBUS"
}
// A robot's motor stall current at its pack's full voltage (catalog/mechanics.json, the mech-current check's model), or
// null without a motor driver and mechanics naming catalog parts.
const MECH = JSON.parse(readFileSync(new URL("../../catalog/mechanics.json", import.meta.url), "utf8")) as { motors: { mpn: string; stallA: number; ratedV: number }[]; batteries: { mpn: string; fullV: number }[] }
const mechByMpn = <T extends { mpn: string }>(list: T[], mpn: string) => list.find((p) => p.mpn === mpn) ?? list.find((p) => p.mpn.split(/\s+/)[0] === mpn.split(/\s+/)[0])
export function motorStallA(s: ContractSnapshot): number | null {
	const m = s.values.mechanics
	if (!m || !(s.values.parts ?? []).some((p) => p.role === "motor-driver")) return null
	const motor = mechByMpn(MECH.motors, m.drive.motor), pack = mechByMpn(MECH.batteries, m.battery.pack)
	return motor && pack ? (motor.stallA * pack.fullV) / motor.ratedV : null
}
// The series links of a current path that a part splits into two nets (BRI-145, lead-6's F5 and lead-2, 9 Dec 2026): both
// nets carry the current that crosses the part. A fuse's IN net carries what its OUT net does (the input fuse F2 between the
// brick's jack, VIN_RAW, and VMOT); a two-terminal load's plug (POS/NEG, P/N: a heater, a fan, the spindle) carries its
// minus net's current on its plus net (the hotend's 1.67 A on HOTEND_N onto HOTEND_F); a switch (BRI-186, lead-2, 10 Dec
// 2026) carries its drain's current on its source (the spindle's Q1: SPINDLE_N onto SPINDLE_SHUNT, its shunt's side), and an
// e-stop or heater supply switch its output rail's on its input (VMOT_SW onto VMOT, VHEAT_SW onto VMOT). Derived from the
// parts' pins, not a list of nets, so the next part that splits a path is covered too. Never through ground.
export interface SeriesLink { to: string; from: string; via: string; how: "fuse" | "load" | "switch" }
export function seriesLinks(s: ContractSnapshot): SeriesLink[] {
	const out: SeriesLink[] = []
	for (const p of s.values.parts ?? []) {
		const net = (re: RegExp) => p.pins.filter((x) => re.test(x)).map((x) => p.nets?.[x]?.replace(/^@/, "")).find(Boolean)
		if (p.role === "input-fuse" || p.role === "branch-fuse" || p.role === "bed-fuse") {
			const into = net(/^IN(_\d+)?$/), from = net(/^OUT(_\d+)?$/)
			if (into && from && into !== from) out.push({ to: into, from, via: p.ref, how: "fuse" })
			continue
		}
		// The series switches whose nets the generator gives (cnc/board.ts): the e-stop's P-FET, VMOT to VMOT_SW, and the
		// heaters' supply switch, VMOT to VHEAT_SW.
		const sw = estopSwitchCtx(s, p) ?? heaterSupplySwitchCtx(s, p)
		if (sw && typeof sw.in === "string" && typeof sw.out === "string") {
			const [into, from] = [sw.in.replace(/^@/, ""), sw.out.replace(/^@/, "")]
			if (into !== from) out.push({ to: into, from, via: p.ref, how: "switch" })
			continue
		}
		// A MOSFET on the contract's own pins: drain to source, whichever side the load is on.
		const d = net(/^D(_\d+)?$/), src = net(/^S(_\d+)?$/)
		if (d && src && d !== src && d !== "GND" && src !== "GND") {
			out.push({ to: src, from: d, via: p.ref, how: "switch" })
			continue
		}
		const names = new Set(p.pins.map((x) => x.replace(/_\d+$/, "")))
		for (const [a, b] of [["POS", "NEG"], ["P", "N"]]) {
			if (names.size !== 2 || !names.has(a) || !names.has(b)) continue
			const pa = net(new RegExp(`^${a}(_\\d+)?$`)), nb = net(new RegExp(`^${b}(_\\d+)?$`))
			// One way, minus to plus (lead-6's F6, 9 Dec 2026): the minus side is the load's own net (its low-side switch's
			// drain), the plus side often a shared supply. A shared supply's figure never goes onto a load's own net (a fuse-less
			// hotend on VHEAT_SW would get all the heaters' 7.92 A, a fan on VMOT_SW the motors').
			if (pa && nb && pa !== nb && pa !== "GND" && nb !== "GND") out.push({ to: pa, from: nb, via: p.ref, how: "load" })
		}
	}
	return out
}

// One current model (BRI-186, lead-2, 10 Dec 2026): every net's current, read by the track widths, the pours, the plane and
// routed track-width checks and the connector check alike. Before there were two: the connector check knew the stepper
// coils and the spindle, the widths didn't, so the CNC's SPINDLE_N (3.13 A) and its coils (1.2 A) were routed at the
// default track; and the spindle's current reached neither VMOT_SW nor the brick's input.
// A seed is a current where it starts: a rail's load, a motor at stall, a stepper's coil, a load's own current (a heater,
// the spindle). kind names what the figure is, so a peak or fault figure can later replace a kind's (BRI-145), not built.
export interface NetCurrent { amps: number; what: string }
// supply: the net a load hangs off by the generator's design (the heaters' heaterSupplyRail, the spindle's switched motor
// rail), reached by its plug's link where the contract wires one; an older contract without the plug still carries it there.
export interface CurrentSeed { nets: string[]; amps: number; what: string; kind: "rail" | "motor-stall" | "coil" | "load"; supply?: string }
const SPINDLE_N_NET = "SPINDLE_N"
export function currentSeeds(s: ContractSnapshot): CurrentSeed[] {
	const out: CurrentSeed[] = []
	const parts = s.values.parts ?? []
	const put = (nets: string[], amps: number, what: string, kind: CurrentSeed["kind"], supply?: string | null) => { if (amps > 0 && nets.length) out.push({ nets, amps, what, kind, ...(supply ? { supply } : {}) }) }
	// A CNC's motor rail behind its e-stop switch: the motors draw it on VMOT_SW, and the switch's link carries it to the rail.
	const motorRail = motorSupplyRail(s)
	const switched = switchedRail(s)
	for (const r of withArmRails(s.values.rails ?? [], s)) {
		const net = netName(r.name)
		put([switched && net === motorRail ? switched : net], r.loadMa / 1000, `the ${r.name} rail's peak load (${r.loadMa} mA, rails[].loadMa)`, "rail")
	}
	// A DC motor at stall on a full cell: both of its outputs carry it.
	const stall = motorStallA(s)
	if (stall !== null) {
		const nets = generatedNets(s)
		for (const side of ["A", "B", "C", "D"]) put([`MOTOR_${side}1`, `MOTOR_${side}2`].filter((n) => nets.has(n)), stall, "one motor at stall on a full cell", "motor-stall")
	}
	// A stepper's coils: each coil's two ends carry the driver's current.
	for (const m of cncMotors(s)) for (const coil of ["A", "B"]) put([`${m.label}_${coil}1`, `${m.label}_${coil}2`], m.currentA, `the ${m.label} stepper's coil current (driver.currentA)`, "coil")
	const cnc = s.values.cnc
	// A printer's heaters on their minus leads (their MOSFETs' drains).
	if (cnc?.process === "print" && "hotend" in cnc && "bed" in cnc) {
		put([HEATERS[0].drain], cnc.hotend.watts / cnc.input.volts, `the hotend's ${cnc.hotend.watts} W at ${cnc.input.volts} V`, "load", heaterSupplyRail(s))
		put([HEATERS[1].drain], cnc.bed.watts / cnc.bed.volts, `the bed's ${cnc.bed.watts} W at ${cnc.bed.volts} V`, "load", heaterSupplyRail(s))
	}
	// A mill's spindle on its plug's minus net (its MOSFET's drain).
	const sp = (cnc as { spindle?: { volts: number; watts: number } } | undefined)?.spindle
	if (sp) {
		const plugs = parts.filter((p) => p.pins.includes("POS") && p.pins.includes("NEG"))
		const neg = (plugs.find((p) => p.nets?.NEG?.replace(/^@/, "") === SPINDLE_N_NET) ?? plugs[0])?.nets?.NEG?.replace(/^@/, "")
		if (neg) put([neg], sp.watts / sp.volts, `the spindle's ${sp.watts} W at ${sp.volts} V`, "load", switched ?? motorRail)
	}
	return out
}
// The seeds carried along the series links (each link's `from` onto its `to`), every seed once on every net it reaches:
// a shared supply carries the sum of what hangs off it (VMOT_SW the motors' load and the spindle's; VIN_RAW everything),
// not the largest (lead-2, 10 Dec 2026). Whatever the parts' order, through any chain of fuses, plugs and switches.
export function flowCurrents(s: ContractSnapshot, seeds: CurrentSeed[], links: SeriesLink[] = seriesLinks(s)): Map<string, NetCurrent> {
	const out = new Map<string, NetCurrent>()
	const next = new Map<string, SeriesLink[]>()
	for (const l of links) next.set(l.from, [...(next.get(l.from) ?? []), l])
	const viaWord = (l: SeriesLink) => (l.how === "fuse" ? "the fuse" : l.how === "switch" ? "the switch" : "the load")
	for (const seed of seeds) {
		const how = new Map<string, string>(seed.nets.map((n) => [n, seed.what]))
		const walk = (queue: string[]) => {
			while (queue.length) {
				const at = queue.shift()!
				for (const l of next.get(at) ?? []) {
					if (how.has(l.to)) continue
					how.set(l.to, `${how.get(at)}, through ${viaWord(l)} ${l.via}`)
					queue.push(l.to)
				}
			}
		}
		walk([...seed.nets])
		if (seed.supply && !how.has(seed.supply)) {
			how.set(seed.supply, `${seed.what}, on its supply ${seed.supply}`)
			walk([seed.supply])
		}
		for (const [net, what] of how) {
			const was = out.get(net)
			out.set(net, was ? { amps: was.amps + seed.amps, what: `${was.what} + ${what}` } : { amps: seed.amps, what })
		}
	}
	return out
}
// Each net's worst-case current, amps: the seeds carried along the links. A robot's motor supply behind its e-stop plug
// carries the cell's whole current, as VBAT does.
// Computed once per top-level placement call (layoutBoard), for the contract that call was given: its checks ask the
// widths for every candidate layout (planeRails, the series switches, the pours), and the arm's placement tests ran past
// their 15 minutes recomputing them (BRI-186's light gate, 10 Dec 2026). Scoped to the call like switchLayers, by the
// snapshot's identity: nothing outlives it, and any other contract (a copy with another outline) is computed afresh.
// It also holds the board's layer count by its wide rails' lanes, decided once from the first layout of the call (lead-2,
// 10 Dec 2026): estimated per candidate, the CNC fixture's lanes sat at the 15 % line and 15 of 19 candidates said 4 layers,
// 4 said 2, and each 4-layer verdict paid the switch's stepped layout (40 placer runs, 8 before).
// How many times a layoutBoard call decided its layer count by the lanes (once per call; layout-cost.test.ts holds it).
export const layerDecisions = { n: 0 }
let currentScope: { s: ContractSnapshot; currents: Map<string, NetCurrent>; supply?: Set<string>; layers?: ReturnType<typeof boardLayers> } | null = null
function withCurrents<T>(s: ContractSnapshot, f: () => T): T {
	if (currentScope) return f()
	currentScope = { s, currents: netCurrentsOf(s) }
	try {
		return f()
	} finally {
		currentScope = null
	}
}
export function netCurrents(s: ContractSnapshot): Map<string, NetCurrent> {
	return new Map(currentScope?.s === s ? currentScope.currents : netCurrentsOf(s))
}
function netCurrentsOf(s: ContractSnapshot): Map<string, NetCurrent> {
	const out = flowCurrents(s, currentSeeds(s))
	const vbat = out.get("VBAT")
	if (estopPlug(s.values.parts ?? []) && vbat && (out.get(MOTOR_VM_NET)?.amps ?? 0) < vbat.amps) out.set(MOTOR_VM_NET, { amps: vbat.amps, what: `${vbat.what}, behind the e-stop` })
	return out
}
// A 3D printer's heater current per net (docs/printer.md gap 10), amps, from the one model: the nets a heater's current
// crosses (its minus lead, its plug's plus side and fuse, their supply, the brick's rail and input), each at its whole
// current (the motors' load too where they share it), and ground at the largest. What rides the heater stack. Empty for
// any other machine.
export function heaterNetAmps(s: ContractSnapshot): Map<string, number> {
	const out = new Map<string, number>()
	const seeds = currentSeeds(s).filter((x) => x.kind === "load" && x.nets.some((n) => HEATERS.some((h) => h.drain === n)))
	if (!seeds.length) return out
	const all = netCurrents(s)
	// Nearest the heaters first (their minus leads, the plugs' plus sides, the supply, the rail, the input): the stack's order.
	const steps = (what: string) => Math.min(...what.split(" + ").map((w) => w.split(/, (?:through|on its supply) /).length))
	for (const [net] of [...flowCurrents(s, seeds)].sort(([, a], [, b]) => steps(a.what) - steps(b.what))) out.set(net, all.get(net)!.amps)
	out.set("GND", Math.max(...[...all.values()].map((x) => x.amps)))
	return out
}
// The copper stack a printer's heater current rides (lead-2, 3 Dec 2026, "the way commercial printer boards do"): on 4
// layers each heater net is a pour on B.Cu under the parts with its own region of In2 directly beneath, the two joined
// by rows of vias, so the current shares across both (MAX_TRACK_MM is a track's limit, not a pour's). Sized at a 20 °C
// rise, the usual design point for power planes (10 °C, the tracks' choice, is very conservative there), over JLC's
// default 4-layer copper: 1 oz outer, 0.5 oz inner. IPC-2221: outer I = 0.048·ΔT^0.44·A^0.725, inner k = 0.024 (A in
// mil², 1 oz = 1.378 mil).
export const HEATER_STACK = { riseC: 20, outerOz: 1, innerOz: 0.5, viaA: 0.9, viaPitchMm: 1.3 }
// The width the pour and the region beneath it need together, rounded up to 0.05 mm: an ESTIMATE of the chart.
export function stackWidthMm(amps: number, st: { riseC: number; outerOz: number; innerOz: number } = HEATER_STACK): number {
	const oz = 1.378
	const k = st.riseC ** 0.44 * (0.048 * (st.outerOz * oz) ** 0.725 + 0.024 * (st.innerOz * oz) ** 0.725)
	const mil = (amps / k) ** (1 / 0.725)
	return Math.round(Math.ceil((mil * 0.0254) / 0.05 - 1e-9) * 5) / 100
}
// The heater nets a 4-layer printer board carries on the stack, with each one's current, width and stitch vias (one
// 0.45/0.25 mm via per HEATER_STACK.viaA of current). Ground is not one: it has In1 and the bottom pour already.
// refs: the parts that carry the net's current, the ones its corridor joins (stackCarriers).
// The stepper motors' peak supply current, A: each driver's supply current is at most its coil's peak, the RMS setting
// times √2 (a chopper driver such as the TMC2209 draws from VM no more than the coil current it regulates; at standstill
// and slow speeds far less), summed over every motor (an axis's motors and the extruder's), capped by the brick's rating.
// The fans are not counted (tens of mA at 24 V). Null for a machine without steppers.
export function motorsPeakA(s: ContractSnapshot): number | null {
	const m = s.values.cnc
	if (!m?.axes?.length) return null
	const coils = m.axes.reduce((a, x) => a + x.driver.currentA * (x.motors ?? 1), 0) + ("extruder" in m && m.extruder ? m.extruder.driver.currentA : 0)
	return Math.min(coils * Math.SQRT2, m.input.amps)
}
// rowVias: a series switch's pad row on its input net carries only its own output's current (printer mock 6, 4 Dec 2026:
// VMOT's 11 vias, the heaters' and the motors' current together, asked of the heater switch Q7's source row, which passes
// the heaters' 7.92 A, 9 vias, and of the e-stop Q2's, which passes the motors'; 6 and 9 fitted, and the build failed).
export function heaterStack(s: ContractSnapshot): { net: string; amps: number; widthMm: number; vias: number; refs: string[]; rowVias: Record<string, number> }[] {
	if (boardLayers(s).layers !== 4) return []
	const heat = heaterNetAmps(s)
	const { switches } = seriesSwitches(s)
	const loadA = (net: string) => heat.get(net) ?? (((s.values.rails ?? []).find((r) => netName(r.name) === net)?.loadMa ?? NaN) / 1000)
	const vias = (a: number) => Math.ceil(a / HEATER_STACK.viaA - 1e-9)
	return [...heat].filter(([n, a]) => n !== "GND" && ipc2221WidthMm(a) > MAX_TRACK_MM).map(([net, amps]) => {
		const refs = stackCarriers(s, net)
		const rowVias: Record<string, number> = {}
		// A switch whose output has no load of its own on record (the e-stop's VMOT_SW: the motors and fans) is sized for the
		// motors' peak (motorsPeakA), not the rail's recorded load (the printer's 1100 mA, an average); else the rest of the
		// net's current once the others' are taken.
		const on = switches.filter((x) => x.input === net && refs.includes(x.ref))
		const known = on.map((x) => loadA(x.output))
		const rest = amps - known.filter(Number.isFinite).reduce((a, x) => a + x, 0)
		const unknown = known.filter((a) => !Number.isFinite(a)).length
		on.forEach((x, i) => {
			const a = Number.isFinite(known[i]) ? known[i] : unknown === 1 ? (motorsPeakA(s) ?? (rest > 0 ? rest : NaN)) : NaN
			if (Number.isFinite(a) && a < amps) rowVias[x.ref] = Math.max(1, vias(a))
		})
		return { net, amps: Math.round(amps * 100) / 100, widthMm: stackWidthMm(amps), vias: vias(amps), refs, rowVias }
	})
}
// The size to try after a heater-stack board didn't route: its connected pins (ground's aside: the plane takes them) per
// cm² brought down to STACK_ROUTED_PINS_PER_CM2, the outline scaled evenly; already there, 10 % more area. Measured
// 4 Dec 2026, 4 layers through Freerouting: the arm (arm-mock-rev14, 2.14 per cm²) routed in about 100 s, the CNC at
// 82x67 (2.82) in about 480 s per run, near the 900 s cap, and the printer at 83x67 (2.97, with the stack's corridors)
// timed out twice. Growing 2 mm per failed size would have taken about 20 min per try for 10 or more tries.
export const STACK_ROUTED_PINS_PER_CM2 = 2.1
// The smallest board a heater stack's 4 layers route in time: its connected pins (ground's aside) at
// STACK_ROUTED_PINS_PER_CM2; 0 without a stack. The space check's floor with the placement's (printer mock 5, 4 Dec 2026:
// the parts placed on 73×77, 2.94 per cm², and compacting took the board there from 100×80).
export function stackRoutedAreaMm2(s: ContractSnapshot): { areaMm2: number; pins: number } {
	if (!heaterStack(s).length) return { areaMm2: 0, pins: 0 }
	let pins = 0
	for (const [net, ends] of generatedNets(s)) if (net !== "GND") pins += ends.length
	return { areaMm2: Math.ceil((pins / STACK_ROUTED_PINS_PER_CM2) * 100), pins }
}
// Below the density, size isn't what holds it: null (printer mock 3, 4 Dec 2026: at 112×84, 1.75 per cm², 15 to 25
// connections stayed unrouted pass after pass, and growing 5 % a time only spent 20 min a build).
export function stackRetrySize(s: ContractSnapshot): { widthMm: number; heightMm: number; why: string } | null {
	const o = s.values.outline!
	let pins = 0
	for (const [net, ends] of generatedNets(s)) if (net !== "GND") pins += ends.length
	const density = (pins / (o.widthMm * o.heightMm)) * 100
	if (density <= STACK_ROUTED_PINS_PER_CM2) return null
	const k = Math.sqrt(density / STACK_ROUTED_PINS_PER_CM2)
	return { widthMm: Math.ceil(o.widthMm * k), heightMm: Math.ceil(o.heightMm * k), why: `${pins} connected pins, ${density.toFixed(2)} per cm², over the ${STACK_ROUTED_PINS_PER_CM2} a 4-layer board routes in time` }
}
// The parts on a heater net that carry its current: the plugs and the jack, the power switches, the heaters' MOSFETs and
// the bed's fuse. The corridor (freeroute.py corridor: a wire keep-out on B.Cu and In2, then the pour) joins only those;
// over every part on the net, the printer's VMOT corridor (2.85 mm) ran from the brick's jack to its bulk capacitors at
// the bottom edge, a test pad and the buck's input across the board, a wall on both layers, and Freerouting timed out at
// 900 s on both builds of printer mock 1 (28-62 unrouted after 6 passes; the same board without the stack routed in
// 5, 4 Dec 2026). The other parts on the net (decoupling, dividers, the buck's input, test pads) route as tracks and
// reach the net on its In2 region. Fewer than two such parts: every part, as before.
const STACK_CARRIER_ROLES = new Set(["connector", "estop-switch", "heater-supply-switch", "heater-hotend", "heater-bed", "bed-power-plug", "hotend-plug", "bed-fuse", "input-fuse", "branch-fuse"])
export function stackCarriers(s: ContractSnapshot, net: string): string[] {
	const refs = [...new Set((generatedNets(s).get(net) ?? []).map((e) => e.split(".")[0]))]
	const roleOf = new Map((s.values.parts ?? []).map((p) => [p.ref, p.role as string]))
	const carriers = refs.filter((r) => STACK_CARRIER_ROLES.has(roleOf.get(r) ?? ""))
	return carriers.length >= 2 ? carriers : refs
}
// The width a rail's region of In2 must keep between its pads: its IPC-2221 track width, or for a heater net on the
// stack the stack's width (its B.Cu pour has the same outline).
export function planeNeed(s: ContractSnapshot): Map<string, number> {
	const out = new Map(supplyWidths(s))
	for (const h of heaterStack(s)) out.set(h.net, h.widthMm)
	return out
}
// A stacked heater net whose region of In2 falls in pieces is still one conductor when its B.Cu corridor (freeroute.py
// corridor: the Manhattan spanning tree over its parts' pads on the net, an L per edge) crosses every piece with room for
// all of the net's vias there (one per HEATER_STACK.viaPitchMm along it): the current then has a real path, B.Cu to
// each piece through vias, not copper that merely touches (lead-2, 3 Dec 2026). The nets so joined.
export function stackBridged(s: ContractSnapshot, regions: PlaneRegion[], placement?: Map<string, Placed>): Set<string> {
	const out = new Set<string>()
	const stack = heaterStack(s)
	if (!stack.length) return out
	if (!placement) placement = new Map(layoutBoard(s).parts.map((b) => [b.ref, b]))
	const parts = s.values.parts ?? []
	const gen = generatedNets(s)
	for (const h of stack) {
		const pieces = regions.filter((r) => r.net === h.net)
		if (pieces.length < 2) continue
		const byRef = new Map<string, { x: number; y: number }[]>()
		for (const e of gen.get(h.net) ?? []) {
			const [ref, pin] = e.split(".")
			if (!h.refs.includes(ref)) continue
			const b = placement.get(ref)
			if (!b) continue
			const part = parts.find((p) => p.ref === ref)
			const at = part && pin && b.rotation % 90 === 0 ? padOffset(footprintFor(part), part.pins.indexOf(pin) + 1, b.rotation) : null
			byRef.set(ref, [...(byRef.get(ref) ?? []), { x: (b.ox ?? b.x) + (at?.x ?? 0), y: (b.oy ?? b.y) + (at?.y ?? 0) }])
		}
		const pts = [...byRef.values()].map((ps) => ({ x: ps.reduce((t, p) => t + p.x, 0) / ps.length, y: ps.reduce((t, p) => t + p.y, 0) / ps.length }))
		const segs: [{ x: number; y: number }, { x: number; y: number }][] = []
		const tree = pts.length ? [0] : []
		while (tree.length < pts.length) {
			let best = [Infinity, -1, -1]
			for (const i of tree) for (let j = 0; j < pts.length; j++) if (!tree.includes(j)) {
				const d = Math.abs(pts[i].x - pts[j].x) + Math.abs(pts[i].y - pts[j].y)
				if (d < best[0]) best = [d, i, j]
			}
			const [, i, j] = best
			tree.push(j)
			const corner = { x: pts[j].x, y: pts[i].y }
			segs.push([pts[i], corner], [corner, pts[j]])
		}
		// The corridor's length over each piece, sampled every 0.1 mm along its centre line.
		const along = pieces.map((r) => {
			let mm = 0
			for (const [a, b] of segs) {
				const len = Math.hypot(b.x - a.x, b.y - a.y)
				for (let k = 0; k < len; k += 0.1) if (inside(r.outline, a.x + ((b.x - a.x) * k) / len, a.y + ((b.y - a.y) * k) / len)) mm += 0.1
			}
			return mm
		})
		if (along.every((mm) => Math.floor(mm / HEATER_STACK.viaPitchMm) + 1 >= h.vias)) out.add(h.net)
	}
	return out
}
// Each net's IPC-2221 width for its current (netCurrents, the one model), where that is over the default track; ground as
// wide as the widest. A width over a track's MAX_TRACK_MM is no clamp: the net is a pour (supplyPours), a wide track that
// sends the board to Freerouting first (wideTracks), or on 4 layers a heater stack, and the routed board's copper is
// judged against it (board.ts narrowNets: track-width-narrow names the net, its need and its copper at width).
export function supplyWidths(s: ContractSnapshot): Map<string, number> {
	const out = new Map<string, number>()
	const width = (a: number) => Math.round(ipc2221WidthMm(a) * 100) / 100
	// The contract's rails first: of two nets as wide, the pour goes to the rail (supplyPours keeps the first of a tie).
	const rails = new Set(withArmRails(s.values.rails ?? [], s).map((r) => netName(r.name)))
	for (const [net, x] of [...netCurrents(s)].sort(([a], [b]) => Number(rails.has(b)) - Number(rails.has(a)))) {
		const w = width(x.amps)
		if (w > DEFAULT_TRACE_MM) out.set(net, w)
	}
	if (out.size) out.set("GND", Math.max(out.get("GND") ?? 0, ...out.values()))
	return out
}
// The supply side (BRI-186): the nets a rail's load, a motor at stall or a heater's current crosses, and ground. A stepper's
// coils and a switched load's own nets (the spindle's SPINDLE_N, and SPINDLE_SHUNT past its switch) get their width as
// tracks only: no pour, no region of the power layer, no series switch of their own (a TMC2209 with pins on four coil nets
// is no switch between rails).
export function supplyNets(s: ContractSnapshot): Set<string> {
	if (currentScope?.s !== s) return supplyNetsOf(s)
	return new Set((currentScope.supply ??= supplyNetsOf(s)))
}
function supplyNetsOf(s: ContractSnapshot): Set<string> {
	const seeds = supplySeeds(s)
	const out = new Set([...flowCurrents(s, seeds).keys(), "GND"])
	if (estopPlug(s.values.parts ?? [])) out.add(MOTOR_VM_NET)
	return out
}
// Each supply net's width for the supply-side current alone: the rails' loads, the motors at stall and the heaters, without
// a switched load's own current (the spindle's) or the coils. What the plane-neck check judged before BRI-186: a neck under
// this holds the design; one between this and the whole current is named as a warning (lead-2, 10 Dec 2026).
const supplySeeds = (s: ContractSnapshot) => currentSeeds(s).filter((x) => x.kind === "rail" || x.kind === "motor-stall" || (x.kind === "load" && x.nets.some((n) => HEATERS.some((h) => h.drain === n))))
export function supplyOnlyWidths(s: ContractSnapshot): Map<string, number> {
	const seeds = supplySeeds(s)
	const out = new Map<string, number>()
	for (const [net, x] of flowCurrents(s, seeds)) {
		const w = Math.round(ipc2221WidthMm(x.amps) * 100) / 100
		if (w > DEFAULT_TRACE_MM) out.set(net, w)
	}
	return out
}
// supplyWidths on the supply side alone.
export function supplyRailWidths(s: ContractSnapshot): Map<string, number> {
	const rails = supplyNets(s)
	return new Map([...supplyWidths(s)].filter(([n]) => rails.has(n)))
}
// A net too wide for a track (MAX_TRACK_MM) becomes a copper pour: the one rail on top, ground on the bottom. A board
// with two such rails can't pour both on two layers: the second keeps its wide track, and the check says so
// (rail-current-copper).
// On a board Freerouting routes (freerouting), ground only: it routes over a plane as one conductor, so a top-layer rail
// pour came back cut into islands by the top tracks, each holding pads it never joined (the arm board, 26 Nov 2026:
// VIN_BRICK in 11 pieces after the refill); it routes each rail as a track at its width instead (routedWidths).
// tscircuit pours after routing, around its tracks, so its boards keep the rail pour (the rpi-5 HAT's 5 V).
export function supplyPours(s: ContractSnapshot, freerouting = false): { net: string; layer: "top" | "bottom" }[] {
	// A Freerouting board always pours ground on the bottom, whatever its width needs (lead-2, 26 Nov 2026: good practice
	// for return paths and EMI; lead-3's CNC mock 9: GND needed 0.35 mm, under MAX_TRACK_MM, got no pour and was routed
	// at 0.2 mm on 162 of 246 mm).
	if (freerouting) return [{ net: "GND", layer: "bottom" }]
	const widths = supplyRailWidths(s)
	const wide = [...widths].filter(([, w]) => w > MAX_TRACK_MM).map(([n]) => n)
	if (!wide.length) return []
	if (freerouting) return [{ net: "GND", layer: "bottom" }]
	const rail = wide.filter((n) => n !== "GND").sort((a, b) => widths.get(b)! - widths.get(a)!)[0]
	return [...(rail ? [{ net: rail, layer: "top" as const }] : []), { net: "GND", layer: "bottom" as const }]
}
// The pours a board is built with: supplyPours, and on a 2-layer board ground on both sides, the top too where no rail
// takes it (BRI-173, the rover's pre-order audit: a 2-layer board built by tscircuit's router had no ground pour at all).
// A radio module's other GND pads and its thermal pad are joined to its GND pad only "internally" (moduleGroundJoin):
// tscircuit routes none of them, so only a top-layer ground pour joins them in copper, on any layer count. The 4-layer
// rover without Freerouting, 8 Dec 2026: 21 of the C3's GND pads unconnected, every layout "21 faults"; In1 is
// reached only through the stitch vias Freerouting's step adds.
// Width sizing (routedWidths) still reads supplyPours: ground keeps its routed width, the pours add copper beside it.
export function boardPours(s: ContractSnapshot, freerouting = false): { net: string; layer: "top" | "bottom" }[] {
	const pours = supplyPours(s, freerouting)
	const two = boardLayers(s).layers === 2
	if (two && !pours.some((p) => p.layer === "bottom")) pours.push({ net: "GND", layer: "bottom" })
	const joined = (s.values.parts ?? []).some((p) => {
		const m = moduleOf(p)
		return !!m && m.pins.GND !== undefined && m.ground().some((n) => n !== m.pins.GND)
	})
	if ((two || joined) && !pours.some((p) => p.layer === "top")) pours.unshift({ net: "GND", layer: "top" })
	return pours
}
// A wide rail's lane: the copper a rail wider than a track reaching a pin (MAX_TRACK_MM) needs between its parts, which
// placement alone doesn't count (the arm board, 26 Nov 2026: at its placement minimum 62×47 the rails reached their
// IPC-2221 width on only 10-21 % of their track). Its length is ESTIMATED as the Manhattan spanning tree over its parts'
// centres (88-116 mm on the arm against 94-155 mm routed), its width the rail's own plus the fab's clearance a side.
export interface RailCorridor {
	net: string
	widthMm: number
	lengthMm: number
	areaMm2: number
}
export function railCorridors(s: ContractSnapshot, placed: { ref: string; x: number; y: number }[] = placeParts(s)): RailCorridor[] {
	const freerouted = wideTracks(s).length > 0
	const wide = [...routedWidths(s, freerouted)].filter(([, w]) => w > MAX_TRACK_MM)
	if (!wide.length) return []
	const at = new Map(placed.map((b) => [b.ref, b]))
	const nets = generatedNets(s)
	return wide.map(([net, widthMm]) => {
		const pts = [...new Set((nets.get(net) ?? []).map((e) => e.split(".")[0]))].flatMap((r) => (at.has(r) ? [at.get(r)!] : []))
		let lengthMm = 0
		const tree = new Set(pts.length ? [0] : [])
		while (tree.size < pts.length) {
			let best = Infinity
			let next = -1
			for (const i of tree) for (let j = 0; j < pts.length; j++) if (!tree.has(j)) {
				const d = Math.abs(pts[i].x - pts[j].x) + Math.abs(pts[i].y - pts[j].y)
				if (d < best) [best, next] = [d, j]
			}
			tree.add(next)
			lengthMm += best
		}
		return { net, widthMm, lengthMm: Math.round(lengthMm), areaMm2: Math.round(lengthMm * (widthMm + 2 * ROUTE.clearanceMm)) }
	})
}

// The copper layers a board needs (lead-2, 26 Nov 2026): 4 when its wide rails' lanes (railCorridors) take more than
// LANES_4L_SHARE of its area, an estimate that was right about the arm; the board build adds 4 after a measured shortfall
// at 2 (track-width-narrow) and records it in outline.layers. On 4 layers the rails ride the power plane (In2).
export const LANES_4L_SHARE = 0.15
// The designs whose 2-layer build left a rail short (board.ts): they build at 4 from then on, as a measured reason.
const layerShortfalls = new Map<string, string>()
const layersKey = (s: ContractSnapshot) => JSON.stringify([(s.values.parts ?? []).map((p) => `${p.ref} ${p.mpn}`), s.values.rails, s.values.arm?.railV])
// What a layout cache keys on besides the contract: whether a build measured this design to need 4 layers.
export const measuredLayersKey = (s: ContractSnapshot): string => (layerShortfalls.has(layersKey(s)) ? "4" : "")
export function recordLayerShortfall(s: ContractSnapshot, detail: string): void {
	layerShortfalls.set(layersKey(s), detail)
}
// A 4-layer try that failed too: the design goes back to 2 layers (its size is then the architect's question).
export function forgetLayerShortfall(s: ContractSnapshot): void {
	layerShortfalls.delete(layersKey(s))
}
// The heater and bed nets that put a printer on 4 layers whatever its lanes (boardLayers): over a track's width, they ride
// the stack on In2. Contract-only, so the size search (space.ts minimumBoard) asks it without laying the board out.
export const stackLayersFor = (s: ContractSnapshot): [string, number][] => [...heaterNetAmps(s)].filter(([n, a]) => n !== "GND" && ipc2221WidthMm(a) > MAX_TRACK_MM)
export function boardLayers(s: ContractSnapshot, placed?: { ref: string; x: number; y: number }[]): { layers: 2 | 4; reason: { by: "estimate" | "measured"; detail: string } | null } {
	if (switchLayers?.s === s) return switchLayers.layers
	const o = s.values.outline
	if (o?.layers === 4) return { layers: 4, reason: o.layersReason ?? null }
	const measured = layerShortfalls.get(layersKey(s))
	if (measured) return { layers: 4, reason: { by: "measured", detail: measured } }
	if (!o) return { layers: 2, reason: null }
	if (currentScope?.s === s && currentScope.layers) return currentScope.layers
	// A printer's heater and bed current rides its stack (heaterStack: a B.Cu pour over its own region of In2), sized for
	// 4 layers; on 2 its rails would be tracks up to 6 mm wide into Mini-Fit and SO-8 pins (lead-2, 3 Dec 2026).
	const heat = stackLayersFor(s)
	if (heat.length) return { layers: 4, reason: { by: "estimate", detail: `the heater/bed stack needs In2: ${heat.map(([n, a]) => `${n} ${Math.round(a * 100) / 100} A`).join(", ")} ride a B.Cu pour over their own region of the power layer` } }
	const c = railCorridors(s, placed)
	const lanes = c.reduce((a, x) => a + x.areaMm2, 0)
	const share = lanes / (o.widthMm * o.heightMm)
	if (share <= LANES_4L_SHARE) return { layers: 2, reason: null }
	return { layers: 4, reason: { by: "estimate", detail: `the wide rails' lanes (${c.map((x) => `${x.net} ${x.widthMm} mm x ${x.lengthMm} mm`).join(", ")}; IPC-2221 widths, lengths estimated) are ${Math.round(share * 100)} % of the ${o.widthMm}x${o.heightMm} mm board, over ${LANES_4L_SHARE * 100} %: they ride a power layer` } }
}

// The wide rails a 4-layer board carries on its power layer (In2): those over a track reaching a pin (MAX_TRACK_MM), each
// a region of In2 around its pads and its support parts (plane-regions.ts).
// The rails a 4-layer board carries on In2: every rail wider than the default track, not only those past MAX_TRACK_MM.
// A rail between the two was routed as a track and widened after, and beside a fine-pitch driver it stayed narrow: the
// CNC's VMOT and VMOT_SW, 0.35 mm needed, at it on 120 of 166 mm and 142 of 239 mm (rev 9 on 4 layers, 27 Nov 2026).
// On its own region the plane carries the current (the plane neck check judges it) and the track only reaches the pin.
// Not a fuse stub a track can carry (fuseStubs): slot 9 (10 Dec 2026) gave the CNC's VIN_RAW, J2 to F2, a region of its own
// that cut VMOT_SW's in two, and the track under it stayed at 0.2 mm. A stub too wide for a track (the printer's VIN_RAW,
// 6.25 mm) keeps its region and its stack: never a thin track for 9 A (lead-6, lead-2).
export const planeRails = (s: ContractSnapshot) => {
	if (boardLayers(s).layers !== 4) return []
	const stubs = fuseStubs(s)
	const rails = supplyNets(s)
	return [...routedWidths(s, true)].filter(([n, w]) => w > DEFAULT_TRACE_MM && n !== "GND" && rails.has(n) && !(stubs.has(n) && w <= MAX_TRACK_MM)).map(([n]) => n)
}
// The switching regulators' roles: their far switching capacitors are held
// (switching-caps.ts).
export const SWITCHER_ROLES = new Set(["buck", "boost", "servo-supply"])
// The roles a fuse stub may join besides its fuse: the plugs and the jack a fuse sits beside.
const STUB_PLUG_ROLES = new Set(["connector", "hotend-plug", "bed-power-plug", "fan"])
const FUSE_ROLES = new Set(["input-fuse", "branch-fuse", "bed-fuse"])
// The nets between a fuse and a plug and nothing else (VIN_RAW: J2 and F2; HOTEND_F: F3 and J4; FAN_F: F4 and the fans'
// plugs): a few mm of copper once the fuse sits at its plug. A stub with no figure stays at the default track, a decision
// (lead-6's N2, 10 Dec 2026): FAN_F, the fans' current is on no record and is tens of mA at 24 V. A TVS or a bulk capacitor
// on the net makes it a rail again, with its region (the safe direction).
export function fuseStubs(s: ContractSnapshot): Set<string> {
	const role = new Map((s.values.parts ?? []).map((p) => [p.ref, p.role ?? ""]))
	const ends = generatedNets(s)
	const out = new Set<string>()
	for (const l of seriesLinks(s)) {
		if (l.how !== "fuse") continue
		for (const n of [l.to, l.from]) {
			const e = ends.get(n)
			if (e?.length && e.every((x) => { const r = role.get(x.split(".")[0]) ?? ""; return FUSE_ROLES.has(r) || STUB_PLUG_ROLES.has(r) })) out.add(n)
		}
	}
	return out
}
// antenna: the module antenna's keep-out band (Layout.antennaZone); its cut (antennaNotch) is left out of every region, as
// of the ground pour on In1. Without a placement given, the board's own layout and band are taken.
// How far a series power switch sits from its feed toward the board's centre when on the feed its output rail fell in
// pieces (layoutUncached).
export const SWITCH_STEP_MM = 8
// The keep box in front of a many-load switch's output pads while the few-load switches' parts are placed, mm.
export const SWITCH_EXIT_MM = 10
// A series switch's output rail with at most this many loads has them placed beside it (layoutOnce).
const FEW_LOADS = 3
// Memoised by the contract, the measured layer count and the placement: one layout's series-switch check and its far
// capacitors' judge asked for the same placement's regions again (6 calls, about 190 ms each, on the printer).
const regionsCache = new Map<string, PlaneRegion[]>()
export function powerPlaneRegions(s: ContractSnapshot, placement?: Map<string, Placed>, antenna?: (Box & { module: Box }) | null): PlaneRegion[] {
	if (!placement) {
		const l = layoutBoard(s)
		placement = new Map(l.parts.map((b) => [b.ref, b]))
		if (antenna === undefined) antenna = l.antennaZone ?? null
	}
	const key = `${JSON.stringify(s.values)}\u0000${measuredLayersKey(s)}\u0000${switchLayers?.s === s ? switchLayers.layers.layers : ""}\u0000${JSON.stringify([...placement.values()].map((b) => [b.ref, b.x, b.y, b.w, b.h, b.rotation, b.ox, b.oy]))}\u0000${JSON.stringify(antenna ?? null)}`
	let hit = regionsCache.get(key)
	if (!hit) {
		hit = powerPlaneRegionsUncached(s, placement, antenna)
		if (regionsCache.size >= 64) regionsCache.delete(regionsCache.keys().next().value!)
		regionsCache.set(key, hit)
	}
	return structuredClone(hit)
}
function powerPlaneRegionsUncached(s: ContractSnapshot, placement?: Map<string, Placed>, antenna?: (Box & { module: Box }) | null): PlaneRegion[] {
	const p = planeInputs(s, placement, antenna)
	return p ? neckWeighted(p, p.rails) : []
}
export interface PlaneInputs {
	widthMm: number
	heightMm: number
	rails: RailPads[]
	need: Map<string, number>
	within: { x: number; y: number }[] | null
}
// Each plane rail's pads on the placement, the board's size, the rails' widths and the antenna's cut.
function planeInputs(s: ContractSnapshot, placement?: Map<string, Placed>, antenna?: (Box & { module: Box }) | null): PlaneInputs | null {
	if (!placement) {
		const l = layoutBoard(s)
		placement = new Map(l.parts.map((b) => [b.ref, b]))
		if (antenna === undefined) antenna = l.antennaZone ?? null
	}
	const o = s.values.outline
	const nets = planeRails(s)
	if (!o || !nets.length) return null
	const parts = s.values.parts ?? []
	const gen = generatedNets(s)
	const centre = (ref: string, pin?: string) => {
		const b = placement.get(ref)
		if (!b) return null
		const part = parts.find((p) => p.ref === ref)
		const at = part && pin && b.rotation % 90 === 0 ? padOffset(footprintFor(part), part.pins.indexOf(pin) + 1, b.rotation) : null
		return { x: (b.ox ?? b.x) + (at?.x ?? 0), y: (b.oy ?? b.y) + (at?.y ?? 0) }
	}
	const sup = supportParts(s)
	const resistors = new Set(sup.filter((x) => x.spec.kind === "resistor").map((x) => x.ref))
	const rails = nets.map((net) => ({
		net,
		points: [
			...(gen.get(net) ?? []).filter((e) => !resistors.has(e.split(".")[0])).map((e) => centre(e.split(".")[0], e.split(".")[1])),
			// A resistor on the rail (a MOSFET gate's pull-up) draws no rail current: no region of its own for it, the router
			// joins it with a thin track (real CNC run 3's R13 cut a one-pad VMOT island out of VMOT_SW's region).
			...sup.filter((x) => x.spec.kind !== "resistor" && (("net" in x.a && x.a.net === net) || ("net" in x.b && x.b.net === net))).map((x) => centre(x.ref)),
		].filter((p): p is { x: number; y: number } => p !== null),
	}))
	return { widthMm: o.widthMm, heightMm: o.heightMm, rails, need: planeNeed(s), within: antenna ? antennaNotch(o.widthMm, o.heightMm, antenna) : null }
}
// Need-weighted (lead-2, 27 Nov 2026): a rail whose region narrows under its IPC-2221 width between its pads takes
// room from its neighbours, its weight raised a step at a time while a neighbour keeps its own; the split with the
// smallest shortfall is kept, and the neck check (consistency) reports what is left. The arm mock's VSERVO1 had 1 mm
// against 1.5 mm.
function neckWeighted(p: PlaneInputs, rails: RailPads[]): PlaneRegion[] {
	const shortfall = (rs: PlaneRegion[]) => rs.filter((r) => Number.isFinite(r.neckMm)).reduce((t, r) => t + Math.max(0, (p.need.get(r.net) ?? 0) - r.neckMm), 0)
	let weighted = rails.map((r) => ({ ...r, weight: r.weight ?? 1 }))
	let best = planeRegions(p.widthMm, p.heightMm, weighted, undefined, undefined, undefined, p.within)
	for (let k = 0; k < 8 && shortfall(best) > 0; k++) {
		const short = new Set(best.filter((r) => Number.isFinite(r.neckMm) && r.neckMm < (p.need.get(r.net) ?? 0)).map((r) => r.net))
		weighted = weighted.map((r) => (short.has(r.net) ? { ...r, weight: r.weight * 1.25 } : r))
		const next = planeRegions(p.widthMm, p.heightMm, weighted, undefined, undefined, undefined, p.within)
		if (shortfall(next) < shortfall(best)) best = next
	}
	return best
}
// The pieces of In2 beyond one per rail: 0 when every rail's region is whole.
export const planeSplitPieces = (rs: PlaneRegion[]) => rs.length - new Set(rs.map((r) => r.net)).size
// The rails a board carries on In2 once no rail's region falls into pieces (lead-2, 10 Dec 2026). Three slots in a row
// each placement change moved which region cut which (slot 8 BED_P, VMOT and VHEAT_SW; slot 9 VMOT_SW; slot 10 the CNC's
// VMOT by VMOT_SW), and nothing made the regions come out whole. Now, after the neck weighting:
// 1. the shape: each rail in pieces takes room from its neighbours a step at a time (its weight raised), the
//    allocation with the fewest pieces kept;
// 2. still in pieces: a rail comes off In2, the one with the least width needed whose removal leaves the fewest pieces
//    (on a tie, a rail that cuts another before the one cut), routed instead on the outer layers at its full width and
//    judged by the track-width check (board.ts narrowNets). Never a heater-stack net: its current rides the stack's
//    B.Cu pour and its own region, and a split there stays the plane check's hold (BRI-118).
// offPlane names each rail taken off and why; the generated board says so (offPlaneMarker) and the report warns.
// Placement's own checks (planePieces, the series-switch check) keep the plain regions: they choose between layouts by
// those pieces.
export interface PlaneAllocation {
	regions: PlaneRegion[]
	offPlane: { net: string; why: string }[]
}
const allocationCache = new Map<string, PlaneAllocation>()
export function planeAllocation(s: ContractSnapshot, placement?: Map<string, Placed>, antenna?: (Box & { module: Box }) | null): PlaneAllocation {
	if (!placement) {
		const l = layoutBoard(s)
		placement = new Map(l.parts.map((b) => [b.ref, b]))
		if (antenna === undefined) antenna = l.antennaZone ?? null
	}
	const key = `${JSON.stringify(s.values)}\u0000${measuredLayersKey(s)}\u0000${JSON.stringify([...placement.values()].map((b) => [b.ref, b.x, b.y, b.w, b.h, b.rotation, b.ox, b.oy]))}\u0000${JSON.stringify(antenna ?? null)}`
	let hit = allocationCache.get(key)
	if (!hit) {
		hit = planeAllocationUncached(s, placement, antenna)
		if (allocationCache.size >= 64) allocationCache.delete(allocationCache.keys().next().value!)
		allocationCache.set(key, hit)
	}
	return structuredClone(hit)
}
function planeAllocationUncached(s: ContractSnapshot, placement: Map<string, Placed>, antenna: (Box & { module: Box }) | null | undefined): PlaneAllocation {
	const p = planeInputs(s, placement, antenna)
	if (!p) return { regions: [], offPlane: [] }
	return allocatePlane(p, new Set(heaterStack(s).map((h) => h.net)), powerPlaneRegions(s, placement, antenna))
}
// The allocation itself, on the rails' pads alone (a pure function: tested on a saved board's pads). stack: the heater
// nets that never come off. first: the plain need-weighted regions, when already known.
export function allocatePlane(p: PlaneInputs, stack: Set<string>, first?: PlaneRegion[]): PlaneAllocation {
	let best = first ?? neckWeighted(p, p.rails)
	if (!planeSplitPieces(best)) return { regions: best, offPlane: [] }
	const splitNets = (rs: PlaneRegion[]) => [...new Set(rs.filter((r, i) => rs.findIndex((x) => x.net === r.net) !== i).map((r) => r.net))]
	const better = (a: PlaneRegion[], b: PlaneRegion[]) => planeSplitPieces(a) < planeSplitPieces(b)
	// 1. The shape.
	let weighted = p.rails.map((r) => ({ ...r, weight: 1 }))
	for (let k = 0; k < 8 && planeSplitPieces(best); k++) {
		const split = new Set(splitNets(best))
		weighted = weighted.map((r) => (split.has(r.net) ? { ...r, weight: r.weight * 1.25 } : r))
		const next = planeRegions(p.widthMm, p.heightMm, weighted, undefined, undefined, undefined, p.within)
		if (better(next, best)) best = next
	}
	// 2. A rail off the plane, while that leaves fewer pieces.
	const offPlane: PlaneAllocation["offPlane"] = []
	let rails = p.rails
	while (planeSplitPieces(best)) {
		const split = splitNets(best)
		const order = rails.filter((r) => !stack.has(r.net)).sort((a, b) => (p.need.get(a.net) ?? 0) - (p.need.get(b.net) ?? 0) || Number(split.includes(a.net)) - Number(split.includes(b.net)) || a.net.localeCompare(b.net))
		let pick: { net: string; regions: PlaneRegion[] } | null = null
		for (const r of order) {
			const regions = neckWeighted(p, rails.filter((x) => x !== r))
			if (!pick || better(regions, pick.regions)) pick = { net: r.net, regions }
			if (!planeSplitPieces(regions)) break
		}
		if (!pick || !better(pick.regions, best)) break
		const w = p.need.get(pick.net)
		offPlane.push({ net: pick.net, why: `with its own region of In2, ${split.join(" and ")} fell into pieces there; it is routed on the outer layers at its full ${w ?? "track"} mm instead` })
		rails = rails.filter((x) => x.net !== pick!.net)
		best = pick.regions
	}
	return { regions: best, offPlane }
}
// The line the generated board carries for each rail taken off In2 (planeAllocation), read back by the board build
// (offPlaneIn) so the routed widths and the track-width check take that rail as a track.
// A JSX comment: the line sits among the board's children.
export const offPlaneMarker = (net: string, why: string) => `{/* In2: ${net} off the power layer: ${why.replace(/\*\//g, "* /")} */}`
export const offPlaneIn = (tsx: string): string[] => [...tsx.matchAll(/\{\/\* In2: (\S+) off the power layer:/g)].map((m) => m[1])
// The track widths each routed net needs: the supply widths, except the nets poured (their tracks stay the default).
// Full width: Freerouting takes it as the net's class and necks the track down only to enter a pin, so MAX_TRACK_MM
// bounds the track where it meets a pin, not the run between (lead-2, 26 Nov 2026: "MAX_TRACK_MM then caps only where a
// track must pass between pins, not on a short rail run from a chip to its own plug group").
export function routedWidths(s: ContractSnapshot, freerouting = false): Map<string, number> {
	const poured = new Set(supplyPours(s, freerouting).map((p) => p.net))
	return new Map([...supplyWidths(s)].filter(([n]) => !poured.has(n)))
}
// The nets wider than a track reaching a pin (MAX_TRACK_MM) that no pour carries: only Freerouting routes them at width
// (tscircuit's router has no neck-down), so a board with one goes to Freerouting first (board.ts).
export const wideTracks = (s: ContractSnapshot) => [...routedWidths(s)].filter(([, w]) => w > MAX_TRACK_MM)
// The track widths codegen asks tscircuit for: routedWidths capped at MAX_TRACK_MM (its router can't neck down at a pin).
export function netTraceWidths(s: ContractSnapshot): Map<string, number> {
	return new Map([...routedWidths(s)].map(([n, w]) => [n, Math.min(w, Math.max(MAX_TRACK_MM, DEFAULT_TRACE_MM))]))
}

// The net feeding the LDO's input: the one its nets name (VIN) when they do, else the charger's output (VBAT) when there
// is one, else USB: a pack charged off the board (often 2S, over a 5.5 V LDO) feeds only the motors unless the contract
// says otherwise. Before, the default was joined on top of the contract's choice: real run 15 put VIN on VBAT, the
// default added VBUS, and USB 5 V met the cell on one pad.
// A robot's power tree when its pack has no charger on the board (the pack charged off it): the cell feeds the LDO
// through a Schottky, OR'd with USB's VBUS through another, so the 3V3 rail runs on battery and on USB and neither
// back-feeds the other. A pack over the LDO's maximum input (a 2S LiPo on a 5.5 V LDO) feeds a 5 V step-down first,
// whose output takes the battery diode. Real run 16 (Eurobot, 16 Nov 2026): the LDO hung on VBUS alone, so on battery
// the 3V3 rail (MCU, encoders, sensor) was dead. Null when it doesn't apply or its diodes aren't in the parts yet
// (supplyWiring's rail-battery-source names them).
export const VIN_OR_NET = "VIN_OR"
export const BUCK_NET = "V5"
// The step-down chip's switch node (SW to its inductor).
export const BUCK_SW_NET = "BUCK_SW"
// The battery path: an ideal diode (role ideal-diode, LM66100: VIN, VOUT, CE on VOUT) on a 1S cell, whose voltage a
// Schottky's drop would take under the LDO's; behind a step-down, a Schottky (5 V has room for it). VBUS: a Schottky.
export function powerTree(s: ContractSnapshot): { battery: Part; usb: Part; buck?: Part } | null {
	const parts = s.values.parts ?? []
	if (!(parts.some((p) => p.role === "battery") || machineInput(s)) || parts.some((p) => p.role === "charger") || !parts.some((p) => p.role === "ldo")) return null
	const diodes = parts.filter((p) => p.role === "diode" && p.pins.includes("A") && p.pins.includes("K")).sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }))
	const ideal = parts.find((p) => p.role === "ideal-diode" && p.pins.includes("VIN") && p.pins.includes("VOUT"))
	const buck = parts.find((p) => p.role === "buck")
	const battery = ideal ?? (diodes.length >= 2 ? diodes[0] : undefined)
	const usb = ideal ? diodes[0] : diodes[1]
	if (!battery || !usb) return null
	return { battery, usb, ...(buck ? { buck } : {}) }
}
// The net the power tree's input sits on: the cell (VBAT), or a machine's brick (machineInput: an arm's armInputNet, a
// CNC's motor rail).
export const packNet = (s: ContractSnapshot) => machineInput(s)?.net ?? "VBAT"
// An arm's DC input jack (the catalog's DC-091-A250: VIN on its centre pin).
export const armJack = (s: ContractSnapshot) => (s.values.arm ? (s.values.parts ?? []).find((p) => p.mpn === "DC-091-A250") : undefined)
// A machine's brick input: its DC jack, the net the jack's VIN is on, and the brick's volts. An arm's is armInputNet at
// arm.input; a CNC's (cncTargets) is the net its jack names (the motor rail, VMOT) at that rail's voltage, so the
// logic's 5 V comes from the brick too: off USB only, the MCU was dead without the cable (CNC gap 6, 26 Nov 2026).
export function machineInput(s: ContractSnapshot): { jack: Part; net: string; volts: number } | null {
	const jack = s.values.arm ? armJack(s) : (s.values.parts ?? []).find(isBrickJack)
	if (!jack) return null
	if (s.values.arm) return { jack, net: armInputNet, volts: s.values.arm.input.volts }
	if (!s.values.cncTargets && !s.values.cnc) return null
	const net = brickRail(s.values.parts ?? [])
	const rail = net ? (s.values.rails ?? []).find((r) => r.name === net || netName(r.name) === net) : undefined
	return net && rail ? { jack, net, volts: rail.voltageV } : null
}
// A battery-path part's input and output pins: an ideal diode's VIN/VOUT, a Schottky's A/K.
const pathPins = (p: Part) => (p.role === "ideal-diode" ? { in: "VIN", out: "VOUT" } : { in: "A", out: "K" })

// A robot's servo outputs (parts with role servo), driven by a PCA9685 (role pwm-driver) on the I2C bus, powered by a
// servo supply (role servo-supply), and a spare motor on a second DRV8833 whose inputs come from the PCA9685 (on a
// differential rover; a skid-steer rover's second driver is its rear pair). Null without a PWM driver.
export const SERVO_5V_NET = "SERVO_5V"
// The SY8205 servo supply's switch node and feedback point.
export const SERVO_SW_NET = "SERVO_SW"
export const SERVO_FB_NET = "SERVO_FB"
export function servoOutputs(parts: Part[]): { pwm: Part; servos: Part[]; supply?: Part; spare?: Part } | null {
	const pwm = parts.find((p) => p.role === "pwm-driver")
	if (!pwm) return null
	const servos = parts.filter((p) => p.role === "servo").sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true })).slice(0, 2)
	const supply = parts.find((p) => p.role === "servo-supply")
	const spare = motorDrivers(parts)[1]
	return { pwm, servos, ...(supply ? { supply } : {}), ...(spare ? { spare } : {}) }
}
// The I2C pins of the bus devices the generator wires itself (the PCA9685, the IMU) on the board's bus: the contract's
// I2C_SDA and I2C_SCL nets, which come from its pins, not from generatedNets.
export const I2C_DEVICE_ROLES = ["pwm-driver", "imu"]
export function i2cDeviceTraces(s: ContractSnapshot): { net: string; ref: string; pin: string }[] {
	const signals = new Set((s.values.pins ?? []).map((p) => p.signal))
	return (s.values.parts ?? [])
		.filter((p) => I2C_DEVICE_ROLES.includes(p.role ?? ""))
		.flatMap((d) => ([["I2C_SDA", "SDA"], ["I2C_SCL", "SCL"]] as const).filter(([net, pin]) => signals.has(net) && d.pins.includes(pin)).map(([net, pin]) => ({ net, ref: d.ref, pin })))
}

export function ldoInputNet(s: ContractSnapshot): string {
	if (powerTree(s)) return VIN_OR_NET
	const parts = s.values.parts ?? []
	const own = parts.find((p) => p.role === "ldo")?.nets?.VIN
	if (own && own !== "GND") return netName(own)
	return parts.some((p) => p.role === "charger") ? "VBAT" : "VBUS"
}

// Memoised by the contract's own text (0.05 ms to write against about 1 ms to derive, and a layout asked for it 165 times
// on the printer, 3 Dec 2026), so a snapshot changed in place is never served stale. Each caller gets its own copy.
const netsCache = new Map<string, Map<string, string[]>>()
// The board's nets: those joining two or more parts (a net on one part is no connection). all: every net, one part's
// too, for a check that must see what sits alone on a rail (BRI-181: the MCU alone on an unfed 3V3).
export function generatedNets(s: ContractSnapshot, o: { all?: boolean } = {}): Map<string, string[]> {
	const key = JSON.stringify(s.values)
	let hit = netsCache.get(key)
	if (!hit) {
		hit = generatedNetsUncached(s)
		if (netsCache.size >= 64) netsCache.delete(netsCache.keys().next().value!)
		netsCache.set(key, hit)
	}
	return new Map([...hit].filter(([, ends]) => o.all || new Set(ends.map((e) => e.split(".")[0])).size >= 2).map(([n, ends]) => [n, [...ends]]))
}
function generatedNetsUncached(s: ContractSnapshot): Map<string, string[]> {
	const { parts = [], rails = [], pins = [] } = s.values
	const supply = netName(SUPPLY_RAIL)
	const nets = new Map<string, string[]>(POWER_NETS.map((n) => [n, []]))
	const hasSupply = rails.some((r) => r.name === SUPPLY_RAIL)
	const ldo = parts.find((p) => p.role === "ldo")
	const charger = parts.find((p) => p.role === "charger")
	const battery = parts.find((p) => p.role === "battery")
	const mcu = parts.find((p) => p.role === "mcu")
	const usb = usbRef(s)
	// A pin on two nets shorts them (real run 15: VIN on VBUS and VBAT, USB 5 V onto the cell): the net-short check
	// (consistency.ts) refuses it. The contract's assignment doesn't silently win: run 12's put the motor driver's VM on
	// VBAT, which would bypass the emergency stop's MOTOR_VM.
	// A pin listed once per net: a part's own nets (Part.nets, the arm's rail chips and jack, 25 Nov 2026) and the wiring
	// below may both name it.
	// A pin the contract puts on a net other than ground: by its part's nets, or as a signal's part pin.
	// A chip's catalog entry wires its pins too (chipInstances' joins: the spindle buffer's VCC on the 5 V): a name rule
	// must not add a second net (CNC gap 7: U8.VCC on V5 and, by its name, on 3V3, shorting the two).
	const chipWired = new Map<string, string>()
	try {
		for (const c of chipInstances(s)) for (const j of c.joins) chipWired.set(`${j.ref}.${j.pin}`, j.net)
	} catch {
		// a contract the chip contexts can't read yet: the name rules alone
	}
	const wiredElsewhere = (p: Part, pin: string, net = "GND") => {
		const own = p.nets?.[pin]
		const chip = chipWired.get(`${p.ref}.${pin}`)
		return (own !== undefined && own !== net) || (chip !== undefined && chip !== net) || pins.some((x) => x.partRef === p.ref && x.partPin === pin)
	}
	const join = (net: string, ref: string, pin: string) => {
		const list = nets.get(net)!
		if (!list.includes(`${ref}.${pin}`)) list.push(`${ref}.${pin}`)
	}

	for (const p of parts) {
		if (footprintFor(p) === USBC_FOOTPRINT || p.role === "button") continue
		for (const pin of p.pins) {
			// A pin named GND (or VSS) is ground unless the contract wires it elsewhere: its part's nets or the pins field
			// naming another net win over the name (lead-2, 26 Nov 2026). The catalog's KF301 terminal (pins VIN, GND) on a
			// spindle's minus lead would otherwise have shorted the spindle past its switch. Only the name rule yields: the
			// generator's deliberate grounds (a PWM driver's OE, an IMU's address strap) still meet net-short.
			if (GROUND_PINS.has(pin) && !wiredElsewhere(p, pin)) join("GND", p.ref, pin)
			// A link connector's VCC carries power only when its link says so (below): two boards' regulators never meet.
			if (hasSupply && p.role !== "ldo" && p.role !== "charger" && p.role !== "connector" && SUPPLY_PINS.has(pin) && !wiredElsewhere(p, pin, supply)) join(supply, p.ref, pin)
		}
	}
	// Pins the contract names a rail for (Part.nets): a numbered header's 5 V and ground pins, a power input's VIN. A rail
	// the contract doesn't have is skipped here and reported by the check (part-net-unknown), never wired to a guess.
	const railNames = new Set(rails.map((r) => r.name))
	for (const p of parts)
		for (const [pin, rail] of Object.entries(p.nets ?? {})) {
			// "@<name>": a net a chip's catalog entry names too (chip-support.ts "@" ends): a CNC's motor plug on its
			// driver's outputs. The check (part-net-unknown) reports one nothing else is on.
			if (rail.startsWith("@") && p.pins.includes(pin)) {
				const net = rail.slice(1)
				if (!nets.has(net)) nets.set(net, [])
				if (!nets.get(net)!.includes(`${p.ref}.${pin}`)) join(net, p.ref, pin)
				continue
			}
			if (!p.pins.includes(pin) || (rail !== "GND" && !railNames.has(rail))) continue
			// The power tree owns the LDO's input (VIN_OR): a contract rail there would short the tree's sources.
			if (p.role === "ldo" && pin === "VIN" && powerTree(s)) continue
			const net = rail === "GND" ? "GND" : netName(rail)
			if (!nets.has(net)) nets.set(net, [])
			if (!nets.get(net)!.includes(`${p.ref}.${pin}`)) join(net, p.ref, pin)
		}
	// A bare chip's supply and ground pads (its profile), joined to the rails by label.
	const chip = chipProfile(mcu)
	if (chip && mcu) {
		const power = chipPowerPins(chip)
		for (const pin of power.ground) if (!GROUND_PINS.has(pin)) join("GND", mcu.ref, pin)
		if (hasSupply) for (const pin of power.supply) if (!GROUND_PINS.has(pin) && !SUPPLY_PINS.has(pin)) join(supply, mcu.ref, pin)
	}
	// The ESP32 module's EN must not float: its own net, pulled up through Espressif's RC delay (supportParts), so the chip
	// starts after its supply is up and a debug cable can pull EN low to reset it.
	if (hasSupply && mcu?.pins.includes("EN")) join(MCU_EN_NET, mcu.ref, "EN")

	// The IMU (role imu, the LSM6DS3TR-C) on the I2C bus in I2C mode, address 0x6A (ST DocID030071 Rev 3, Table 2 and
	// 6.1.1): CS and VDDIO to the supply (CS high selects I2C), SA0 low, the master pins SDx/SCx to GND (Mode 1), its
	// second GND pad to ground; INT1, INT2 and the NC pads stay open (NC soldered, unconnected). SCL/SDA join the bus in
	// circuitFromContract (i2cDeviceTraces).
	for (const imu of parts.filter((p) => p.role === "imu")) {
		for (const pin of ["GND_2", "SA0", "SDX", "SCX"]) if (imu.pins.includes(pin)) join("GND", imu.ref, pin)
		if (hasSupply) for (const pin of ["VDDIO", "CS"]) if (imu.pins.includes(pin)) join(supply, imu.ref, pin)
	}
	// Servos and a spare motor through a PCA9685 on the I2C bus (servoOutputs): channels 0 and 1 to the servo plugs'
	// signal pins, 2 and 3 to the spare driver's AIN1/AIN2 (its channel B off). Address 0x40: A0-A5, OE and EXTCLK low.
	// The servo supply (a 5 V step-down module) takes the cell before the emergency stop, and its EN the motors' supply
	// after it (with 10 kΩ to GND): the stop's NC contact switches the servos off without carrying their current (the
	// OMRON A22E breaks 1.5 A inductive; two servos at stall through it would pass that).
	// An arm (values.arm, arm task 6): one plug per servo on its joint's PCA9685 channel (LED<channel>), its +V on its
	// rail (armRails: VSERVO1.., each an SY8368A at the arm's rail voltage from the brick), and the DC jack's centre
	// pin on armInputNet. No emergency stop: each rail's EN on the input (the SY8368A's EN takes up to 30 V).
	const armRailList = armRails(s)
	const pwmArm = armRailList ? parts.find((p) => p.role === "pwm-driver") : undefined
	if (armRailList) {
		if (!nets.has(armInputNet)) nets.set(armInputNet, [])
		const jack = armJack(s)
		if (jack?.pins.includes("VIN")) join(armInputNet, jack.ref, "VIN")
		for (const pin of ["GND_2", "GND_3", "GND_4"]) if (jack?.pins.includes(pin)) join("GND", jack.ref, pin)
		if (pwmArm) for (const pin of ["A0", "A1", "A2", "A3", "A4", "A5", "OE", "EXTCLK"]) if (pwmArm.pins.includes(pin)) join("GND", pwmArm.ref, pin)
		for (const rail of armRailList) {
			for (const n of [rail.net, `${rail.net}_SW`, `${rail.net}_FB`]) if (!nets.has(n)) nets.set(n, [])
			const chip = parts.find((p) => p.ref === rail.supplyRef)
			// A chip with a catalog support list joins its own pins (chipInstances); this is the SY8368A's wiring.
			if (chip && !(chip.mpn && chipEntry(chip.mpn))) {
				for (const pin of ["IN", "IN_2", "IN_3", "EN"]) if (chip.pins.includes(pin)) join(armInputNet, chip.ref, pin)
				if (chip.pins.includes("LX")) join(`${rail.net}_SW`, chip.ref, "LX")
				if (chip.pins.includes("FB")) join(`${rail.net}_FB`, chip.ref, "FB")
				if (chip.pins.includes("GND_2")) join("GND", chip.ref, "GND_2")
			}
			for (const plug of rail.plugs) {
				const part = parts.find((p) => p.ref === plug.ref)
				if (!part) continue
				const sig = `SERVO_CH${plug.channel}`
				if (!nets.has(sig)) nets.set(sig, [])
				if (pwmArm) join(sig, pwmArm.ref, `LED${plug.channel}`)
				if (part.pins.includes("SIG")) join(sig, part.ref, "SIG")
				if (part.pins.includes("V5")) join(rail.net, part.ref, "V5")
			}
		}
	}
	// The chips with a catalog support list: their own pins on the nets their entry names (chip-support.ts).
	for (const c of chipInstances(s)) for (const j of c.joins) {
		if (!nets.has(j.net)) nets.set(j.net, [])
		join(j.net, j.ref, j.pin)
	}
	const so = armRailList ? null : servoOutputs(parts)
	if (so) {
		for (const n of [SERVO_5V_NET, "SPARE_IN1", "SPARE_IN2", "SERVO_EN", MOTOR_VM_NET, "VBAT", "VBUS"]) if (!nets.has(n)) nets.set(n, [])
		for (const pin of ["A0", "A1", "A2", "A3", "A4", "A5", "OE", "EXTCLK"]) if (so.pwm.pins.includes(pin)) join("GND", so.pwm.ref, pin)
		so.servos.forEach((sv, i) => {
			const net = `SERVO${i + 1}`
			if (!nets.has(net)) nets.set(net, [])
			join(net, so.pwm.ref, `LED${i}`)
			if (sv.pins.includes("SIG")) join(net, sv.ref, "SIG")
			if (sv.pins.includes("V5")) join(SERVO_5V_NET, sv.ref, "V5")
		})
		if (so.supply) {
			if (so.supply.pins.includes("VIN")) join(parts.some((p) => p.role === "battery") ? "VBAT" : "VBUS", so.supply.ref, "VIN")
			// The SY8205 (a chip): both PVIN pins from the cell, LX to its inductor, FB on its divider (supportParts).
			if (so.supply.pins.includes("LX")) {
				for (const n of [SERVO_SW_NET, SERVO_FB_NET]) if (!nets.has(n)) nets.set(n, [])
				for (const pin of ["PVIN", "PVIN_2", "IN", "IN_2", "IN_3"]) if (so.supply.pins.includes(pin)) join(parts.some((p) => p.role === "battery") ? "VBAT" : "VBUS", so.supply.ref, pin)
				join(SERVO_SW_NET, so.supply.ref, "LX")
				if (so.supply.pins.includes("GND_2")) join("GND", so.supply.ref, "GND_2")
				if (so.supply.pins.includes("FB")) join(SERVO_FB_NET, so.supply.ref, "FB")
			}
			if (so.supply.pins.includes("VOUT")) join(SERVO_5V_NET, so.supply.ref, "VOUT")
			// The off-board module's terminals: each one's second pin and the EN header's are ground.
			if (!so.supply.pins.includes("LX")) for (const pin of ["GND_2", "GND_3"]) if (so.supply.pins.includes(pin)) join("GND", so.supply.ref, pin)
			if (so.supply.pins.includes("EN")) join(estopPlug(parts) ? MOTOR_VM_NET : "SERVO_EN", so.supply.ref, "EN")
		}
		if (so.spare) {
			join("SPARE_IN1", so.pwm.ref, "LED2")
			join("SPARE_IN2", so.pwm.ref, "LED3")
			if (so.spare.pins.includes("AIN1")) join("SPARE_IN1", so.spare.ref, "AIN1")
			if (so.spare.pins.includes("AIN2")) join("SPARE_IN2", so.spare.ref, "AIN2")
			for (const pin of ["BIN1", "BIN2"]) if (so.spare.pins.includes(pin)) join("GND", so.spare.ref, pin)
		}
	}
	// The power tree (powerTree): the cell, or its 5 V step-down, and VBUS each through a Schottky into VIN_OR.
	const tree = powerTree(s)
	if (tree) {
		for (const n of [VIN_OR_NET, BUCK_NET, packNet(s), "VBUS"]) if (!nets.has(n)) nets.set(n, [])
		if (tree.buck) {
			if (tree.buck.pins.includes("VIN")) join(packNet(s), tree.buck.ref, "VIN")
			if (tree.buck.pins.includes("VOUT")) join(BUCK_NET, tree.buck.ref, "VOUT")
			// The AP63205: EN to VIN (it starts with the pack), FB senses its fixed 5 V output, SW to the inductor
			// (Diodes AP63200/1/3/5 datasheet, Figure 21; its parts in supportParts).
			if (tree.buck.pins.includes("SW") && !(tree.buck.mpn && chipEntry(tree.buck.mpn))) {
				if (!nets.has(BUCK_SW_NET)) nets.set(BUCK_SW_NET, [])
				join(BUCK_SW_NET, tree.buck.ref, "SW")
				if (tree.buck.pins.includes("EN")) join(packNet(s), tree.buck.ref, "EN")
				if (tree.buck.pins.includes("FB")) join(BUCK_NET, tree.buck.ref, "FB")
			}
		}
		const bp = pathPins(tree.battery)
		join(tree.buck ? BUCK_NET : packNet(s), tree.battery.ref, bp.in)
		join(VIN_OR_NET, tree.battery.ref, bp.out)
		// The ideal diode: CE on VOUT blocks reverse current (TI LM66100 datasheet, Pin Functions); ST unused, to GND.
		if (tree.battery.role === "ideal-diode") {
			if (tree.battery.pins.includes("CE")) join(VIN_OR_NET, tree.battery.ref, "CE")
			if (tree.battery.pins.includes("ST")) join("GND", tree.battery.ref, "ST")
		}
		join("VBUS", tree.usb.ref, "A")
		join(VIN_OR_NET, tree.usb.ref, "K")
	}
	// USB-C VBUS feeds the charger when there is one, else the LDO directly. The charger's BAT output, the battery
	// and the LDO input share VBAT. A pack with no charger (charged by its own) feeds the LDO alone: USB and the cell
	// on one input with no power path would short 5 V onto the cell, so USB then carries data only.
	// The contract may choose the source itself (the LDO's nets.VIN: a 2S pack is over its 5.5 V, so USB feeds it).
	const ldoIn = ldoInputNet(s)
	if (ldo) {
		if (hasSupply && ldo.pins.includes("VOUT")) join(supply, ldo.ref, "VOUT")
		// VIN on the input net: the contract's own nets.VIN wires it in the nets loop above, except under a power tree, which
		// owns the LDO's input and which that loop skips (real run 18: U3's nets said VIN_OR, both skipped it, and U3.VIN
		// was left on no net at the revision cap).
		for (const pin of ["VIN", "EN"]) if (ldo.pins.includes(pin) && !(pin === "VIN" && ldo.nets?.VIN && !powerTree(s))) join(ldoIn, ldo.ref, pin)
	}
	if (charger) {
		const chargeLed = parts.find((p) => p.role === "charge-led" && p.pins.includes("A"))
		if (chargeLed && charger.pins.includes("CHRG")) join("VBUS", chargeLed.ref, "A")
		if (charger.pins.includes("VCC")) join("VBUS", charger.ref, "VCC")
		if (charger.pins.includes("BAT")) join("VBAT", charger.ref, "BAT")
	}
	// The battery joins VBAT with or without a charger on the board: a 2S pack charged off the board still feeds the
	// motor driver (before, a board without a charger left the pack's socket unwired and the driver's VM alone on VBAT).
	if (battery?.pins.includes("VBAT")) join("VBAT", battery.ref, "VBAT")
	if (usb) {
		for (const pad of USBC_PADS.GND) join("GND", usb, pad)
		for (const pad of USBC_PADS.VBUS) join("VBUS", usb, pad)
		// D+/D- to the MCU's native USB (its profile's pins: the ESP32-C3's GPIO19/GPIO18, an STM32F103's PA12/PA11),
		// unless the contract uses those pins for something else. A chip without USB gets power only from the port.
		const native = generatedUsb(s)
		if (mcu && native) {
			for (const pad of USBC_PADS.DP) join("USB_DP", usb, pad)
			for (const pad of USBC_PADS.DN) join("USB_DN", usb, pad)
			join("USB_DP", mcu.ref, native.dp)
			join("USB_DN", mcu.ref, native.dm)
		}
		// A chip that flashes over UART (the ESP32-WROOM-32E): D+/D- to the USB-UART bridge (its catalog nets), the bridge's
		// TXD/RXD to the MCU's console RX/TX, the auto-reset pair to EN (MCU_EN, above) and the boot strap.
		const bridge = mcu && !native ? usbBridge(s) : null
		if (bridge) {
			for (const pad of USBC_PADS.DP) join("USB_DP", usb, pad)
			for (const pad of USBC_PADS.DN) join("USB_DN", usb, pad)
			join("MCU_TXD", mcu!.ref, bridge.tx)
			join("MCU_RXD", mcu!.ref, bridge.rx)
			if (bridge.boot) join("MCU_BOOT", mcu!.ref, bridge.boot)
		}
	}

	const wake = usbWake(s)
	if (wake?.gpio != null) join(USB_SENSE_NET, wake.mcu.ref, `GPIO${wake.gpio}`)
	// The crystal's lid pads.
	const xtal = boardCrystal(s)
	if (xtal) for (const pin of ["pin2", "pin4"]) join("GND", xtal.ref, pin)
	// A link that carries power: this board's 3V3 out to the peer, or in from it (docs/system.md).
	for (const l of s.values.links ?? []) {
		const k = parts.find((p) => p.ref === l.connector && p.role === "connector")
		if (hasSupply && k?.pins.includes("VCC") && l.supply !== "none") join(supply, k.ref, "VCC")
	}

	// A CAN link's transceiver (links.ts CAN_TRANSCEIVER): RS to GND for high-speed mode, CANH and CANL to the link
	// connector's IO1 and IO2 (its VCC and GND join the rails by label, above).
	const can = parts.find((p) => p.role === "can-transceiver")
	if (can) {
		if (can.pins.includes("RS")) join("GND", can.ref, "RS")
		for (const l of (s.values.links ?? []).filter((x) => x.kind === "can")) {
			const k = parts.find((p) => p.ref === l.connector && p.role === "connector")
			for (const [side, io] of [["CANH", "IO1"], ["CANL", "IO2"]] as const) {
				const net = side === "CANH" ? canSignals(l).h : canSignals(l).l
				if (!nets.has(net)) nets.set(net, [])
				// A bus's segments share the transceiver: its pin joins the net once.
				if (can.pins.includes(side) && !nets.get(net)!.includes(`${can.ref}.${side}`)) join(net, can.ref, side)
				if (k?.pins.includes(io)) join(net, k.ref, io)
			}
		}
	}

	// A motor driver (DRV8833, docs/mechanics.md): motor supply VM from the cell, no current sensing (xISEN to GND),
	// each output pair to its motor's connector.
	// A skid-steer rover (mechanics.drive.kind "skid4") has a second driver for the rear motors (motorDrivers): its
	// channel A follows the left side's inputs and B the right's (skidDriverTraces), its outputs to JM3 and JM4.
	const drivers = motorDrivers(parts)
	if (drivers.length) {
		const vm = motorSupplyNet(parts)
		if (!nets.has(vm)) nets.set(vm, [])
		// The emergency stop's NC contact (its connector, role estop) between the cell and the motors' supply.
		const estop = estopPlug(parts)
		if (estop) { join("VBAT", estop.ref, "VBAT"); join(MOTOR_VM_NET, estop.ref, "VM") }
		const plugs = motorConnectors(parts)
		drivers.forEach((driver, i) => {
			if (driver.pins.includes("VM")) join(vm, driver.ref, "VM")
			for (const pin of ["AISEN", "BISEN"]) if (driver.pins.includes(pin)) join("GND", driver.ref, pin)
			const [ma, mb] = plugs.slice(2 * i, 2 * i + 2)
			const names = i === 0 ? ["A", "B"] : ["C", "D"]
			for (const [k, side, net] of [[ma, "A", names[0]], [mb, "B", names[1]]] as const)
				if (k) for (const n of ["1", "2"] as const) if (driver.pins.includes(`${side}OUT${n}`)) { join(`MOTOR_${net}${n}`, driver.ref, `${side}OUT${n}`); join(`MOTOR_${net}${n}`, k.ref, isEncoderPlug(k) ? `M${n}` : n) }
			// An encoder gearmotor's encoder runs from 3V3 (its outputs then swing to 3.3 V, the MCU's level).
			for (const k of [ma, mb]) if (k && isEncoderPlug(k) && hasSupply) join(supply, k.ref, "VCC")
		})
	}
	// A robot's distance-sensor plug (mechanics.sensor.connector) powers the breakout from the 3V3 rail.
	const plug = parts.find((p) => p.ref === s.values.mechanics?.sensor?.connector && p.role === "connector")
	if (hasSupply && plug?.pins.includes("VCC")) join(supply, plug.ref, "VCC")

	// A microphone's LR select tied low puts its data in the I2S frame's left channel (DS-000069 Table 8).
	for (const m of parts.filter((p) => p.role === "microphone" && p.pins.includes("LR")))
		if (!pins.some((p) => p.partRef === m.ref && p.partPin === "LR")) join("GND", m.ref, "LR")

	// A button closes between its two sides: the side a pin assignment uses goes to the GPIO, the other to GND.
	for (const b of parts.filter((p) => p.role === "button" && p.pins.includes("A") && p.pins.includes("B"))) {
		const used = new Set(pins.filter((p) => p.partRef === b.ref).map((p) => p.partPin))
		const free = ["B", "A"].find((t) => !used.has(t))
		if (free) join("GND", b.ref, free)
	}

	for (const sp of supportParts(s)) {
		for (const [end, pin] of [[sp.a, sp.pins[0]], [sp.b, sp.pins[1]]] as const) if (!("ref" in end) && nets.has(end.net)) join(end.net, sp.ref, pin)
	}
	// A supply net code makes joins the contract's rail at its voltage, so the agents' rail and code's supply are one
	// net (codeSupplyRail).
	for (const [net] of CODE_SUPPLY_NETS) {
		const rail = codeSupplyRail(s, net)
		if (!rail || !nets.has(net)) continue
		nets.set(rail, [...new Set([...(nets.get(rail) ?? []), ...nets.get(net)!])])
		nets.delete(net)
	}
	return nets
}

// The supply nets code makes itself, with their volts: the power tree's step-down (the logic's 5 V). The brick's input
// already takes its jack's net (the motor rail), and the LDO the contract's 3V3 rail. Real CNC run 2 (27 Nov 2026):
// the architect's "5V" rail (net V5V) and the buck's V5 never met, so "rail 5V reaches no two pads" took 4 revisions and
// nothing the agents wrote could fix it.
const CODE_SUPPLY_NETS: [string, number][] = [[BUCK_NET, 5]]
// The contract rail's net a code-made supply net joins: the one rail at its voltage, under another name, that nothing
// else feeds. Never a rail another source drives (USB's VBUS at 5 V, the cell, the brick, the OR-ed input, a servo
// rail): that would short two supplies (the Eurobot fixture's VBUS rail at 5 V, test/buck-ic.test.ts, caught it). Not
// when two such rails share the voltage either: which one is the logic's is a guess.
export function codeSupplyRail(s: ContractSnapshot, net: string): string | null {
	const volts = CODE_SUPPLY_NETS.find(([n]) => n === net)?.[1]
	if (volts === undefined) return null
	const sourced = new Set(["VBUS", "VBAT", VIN_OR_NET, SERVO_5V_NET, packNet(s)])
	const at = (s.values.rails ?? []).filter((r) => Math.abs(r.voltageV - volts) < 0.05 && !sourced.has(netName(r.name)) && !/^(VBUS|USB)|SERVO/i.test(r.name))
	return at.length === 1 && netName(at[0].name) !== net ? netName(at[0].name) : null
}

// The connector pins an I2C link puts on the board's bus, unless a contract pin already wires them there.
// Also a robot's distance-sensor plug (mechanics.sensor.connector): its IO1/IO2 join the bus the same way, in the
// STEMMA QT order. A signal has one contract pin; other parts reach its net through these traces.
export function linkBusTraces(s: ContractSnapshot): { ref: string; pin: string; net: string }[] {
	const { parts = [], pins = [] } = s.values
	const plug = s.values.mechanics?.sensor?.connector
	const buses = [...(s.values.links ?? []).filter((l) => l.kind === "i2c").map((l) => l.connector), ...(plug ? [plug] : [])]
	return buses.flatMap((ref) => {
		const k = parts.find((p) => p.ref === ref && p.role === "connector")
		if (!k) return []
		return ([["IO1", "I2C_SDA"], ["IO2", "I2C_SCL"]] as const)
			.filter(([pin, net]) => k.pins.includes(pin) && pins.some((p) => p.signal === net) && !pins.some((p) => p.signal === net && p.partRef === k.ref && p.partPin === pin))
			.map(([pin, net]) => ({ ref: k.ref, pin, net }))
	})
}

// The board ports a contract pin lands on: each pad carrying the signal on the USB-C footprint (which has numbered
// pads only, D- on pin9 and pin11), else the pin's own label. Codegen wires them; the consistency check looks for them.
export function partPads(part: Part | undefined, pin: string): string[] {
	const pads = part && footprintFor(part) === USBC_FOOTPRINT ? USBC_PADS[pin as keyof typeof USBC_PADS] : undefined
	return pads ?? [pin]
}

// What USB-C pad pinN carries, for people reading generated nets ("J1.pin10" is D+).
export function usbPadSignal(pin: string): string | undefined {
	return (Object.entries(USBC_PADS) as [string, string[]][]).find(([, pads]) => pads.includes(pin))?.[0].replace(/^DP$/, "D+").replace(/^DN$/, "D-")
}

// The bound tscircuit holds a pin capacitor's traces to (maxDecouplingTraceLength), null for none: 5 mm for a part's
// own capacitor (the DRV8833's VINT and VCP), 20 mm for a bare chip's decoupling, none for a crystal's load capacitors.
// The support parts as placement and the reach check see them: a bounded capacitor's net end (the LMR16010's bootstrap
// capacitor, BOOT to the switch node U11_SW) taken as its owner chip's pin on that net (U11.SW). tscircuit bounds that
// trace too, to the net's nearest member; with the end left a net the placer put C46 beside BOOT, 8.03 mm from SW at the
// SO-8's other end, the check let it pass, and every layout of lead-3's CNC mock 15 rev 9 was refused before routing
// while the 2- and 4-layer retries burned 25 minutes (27 Nov 2026). The emitted trace stays to the net.
export function pinEndedSupports(s: ContractSnapshot): Support[] {
	const sups = supportParts(s)
	if (!sups.some((sp) => "net" in sp.a !== "net" in sp.b)) return sups
	let nets: Map<string, string[]> | null = null
	return sups.map((sp) => {
		if (sp.spec.kind !== "capacitor" || capBound(s, sp) === null) return sp
		const [ref, net] = "ref" in sp.a && "net" in sp.b ? [sp.a.ref, sp.b.net] : "ref" in sp.b && "net" in sp.a ? [sp.b.ref, sp.a.net] : [null, null]
		if (!ref || !net || POWER_NETS.includes(net)) return sp
		nets ??= generatedNets(s)
		const pin = (nets.get(net) ?? []).find((e) => e.startsWith(`${ref}.`))?.slice(ref.length + 1)
		if (!pin) return sp
		return "net" in sp.b ? { ...sp, b: { ref, pin } } : { ...sp, a: { ref, pin } }
	})
}
function capBound(s: ContractSnapshot, sp: Support): number | null {
	if (sp.added && sp.bound !== undefined) return sp.bound
	if (!sp.added || sp.spec.kind !== "capacitor" || sp.near === boardCrystal(s)?.ref || !("ref" in sp.a || "ref" in sp.b)) return null
	return chipProfile((s.values.parts ?? []).find((p) => p.ref === sp.near)) !== null ? 20 : 5
}

// Half the distance between a chip capacitor's two pad centres (tscircuit's footprints).
// 1206: tscircuit's pad centre, measured 26 Nov 2026 (the TMC2209's VS ceramic; without it the check skipped it).
const CAP_TERMINAL_MM: Record<string, number> = { "0402": 0.5, "0603": 0.75, "0805": 0.95, "1206": 1.46 }

// The pin capacitors a placement leaves farther from their pad than tscircuit's bound (capBound), in tscircuit's own
// words: straight from the part's pad to the capacitor's pin 1, which no route can beat. tscircuit decides this before it
// routes and exits; run 21 built six such layouts and a Freerouting pass for it, 13-19 min a failed build, where this
// takes milliseconds (25 Nov 2026). One bound with tscircuit's: a layout this passes must never be refused for reach
// (lead-2, 26 Nov 2026). The margin is this estimate's measured error, on the strict side: on run 21 it gave 17.61/13.53/
// 30.19/15.48 mm where tscircuit said 17.32/13.20/30.04/15.50 (at most 0.02 mm under). Before it was +0.5, which let a
// rover's 5.09 mm through (its IMU's pads were unknown to the check too; ownPadOffset).
export const CAP_REACH_MARGIN_MM = -0.05
// The pin capacitors with a bound whose owner's pad the check can't find (an unknown land pattern): it skips them, so a
// layout it passes could still be refused for them. Empty on every fixture (test/second-driver-caps.test.ts).
export function capsUnchecked(s: ContractSnapshot): string[] {
	const parts = s.values.parts ?? []
	return supportParts(s).flatMap((sp) => {
		if (capBound(s, sp) === null) return []
		return [sp.a, sp.b].flatMap((end) => {
			if (!("ref" in end)) return []
			const part = parts.find((p) => p.ref === end.ref)
			if (!part) return []
			return padOffset(footprintFor(part), part.pins.indexOf(end.pin) + 1, 0) && CAP_TERMINAL_MM[sp.spec.footprint] !== undefined ? [] : [`${sp.ref} on ${part.ref}.${end.pin} (${footprintFor(part)}, ${sp.spec.footprint})`]
		})
	})
}
// Each bounded capacitor trace on a layout: its two endpoints as tscircuit bounds them (a pin end to the part's pad; a
// GND end to the nearest placed GND pad of any part), with the straight and the Manhattan distance between them.
export interface CapReach {
	cap: string
	capPin: "pin1" | "pin2"
	// The other end: ".U6 > .VDDIO" or "net.GND".
	to: string
	bound: number
	straightMm: number
	manhattanMm: number
	// tscircuit's own words for this trace's ends (its pre-routing message), for the error.
	label: string
	// The other end's pad, in the placement's frame (for moving the capacitor to it).
	at: { x: number; y: number }
}
export function capReaches(s: ContractSnapshot, opts: PlacementOptions = {}): CapReach[] {
	if (opts.routingDisabled) return []
	return reachesOn(s, layoutBoard(s, opts).parts)
}
// The pin capacitors' reaches on a given placement.
// What the reach check reads from the contract alone (the pin-ended capacitors with their bounds, the GND members):
// the same for every placement, so the local move (movedFarCaps) works it out once. Each from scratch was 99% of its
// time: 225 s for one real-CNC layout (profiled 3 Dec 2026).
export interface ReachContext { supports: { sp: Support; bound: number }[]; ground: string[] }
export function reachContext(s: ContractSnapshot): ReachContext {
	return {
		supports: pinEndedSupports(s).flatMap((sp) => {
			const bound = capBound(s, sp)
			return bound === null ? [] : [{ sp, bound }]
		}),
		ground: generatedNets(s).get("GND") ?? [],
	}
}
// Each part-pin-to-capacitor trace tscircuit holds to a bound, as the routed board's pads: { pin: "U6.8", cap: "C8.1" }
// with its label (".U6 > .VDD to .C8 > .pin1") and bound. The copper check (src/tools/copper-path.ts) measures the
// track between them on the routed board, whatever trace tscircuit charged it to (BRI-179).
// ground: the pin is a GND member, which tscircuit bounds to the nearest GND pad and a pour may join instead.
export function boundedCapPads(s: ContractSnapshot): { label: string; pin: string; cap: string; bound: number; ground: boolean }[] {
	const parts = s.values.parts ?? []
	const ctx = reachContext(s)
	return ctx.supports.flatMap(({ sp, bound }) =>
		([[sp.a, sp.pins[0]], [sp.b, sp.pins[1]]] as const).flatMap(([end, capPin]) => {
			if (!("ref" in end)) return []
			const part = parts.find((p) => p.ref === end.ref)
			const i = part ? part.pins.indexOf(end.pin) : -1
			if (i < 0) return []
			return [{ label: `.${end.ref} > .${end.pin} to .${sp.ref} > .${capPin}`, pin: `${end.ref}.${i + 1}`, cap: `${sp.ref}.${capPin.replace(/^pin/, "")}`, bound, ground: ctx.ground.includes(`${end.ref}.${end.pin}`) }]
		}),
	)
}
export function reachesOn(s: ContractSnapshot, placed: Placed[], only?: string, ctx: ReachContext = reachContext(s)): CapReach[] {
	const parts = s.values.parts ?? []
	const out: CapReach[] = []
	// Where each GND member's pad is on this layout: a capacitor's GND end is bounded by tscircuit to the nearest of them,
	// whichever part it is on (the CNC's ".C29 > .pin2 to net.GND", 5.74 mm: every 2-layer layout refused, 21 minutes
	// of tscircuit layouts before the 4-layer retry, 27 Nov 2026).
	let groundPads: { x: number; y: number }[] | null = null
	const ground = () =>
		(groundPads ??= ctx.ground.flatMap((e) => {
			const [ref, pin] = e.split(".")
			const part = parts.find((p) => p.ref === ref)
			const box = placed.find((b) => b.ref === ref)
			const at = part && box && box.rotation % 90 === 0 ? padOffset(footprintFor(part), part.pins.indexOf(pin) + 1, box.rotation) : null
			return at && box ? [{ x: (box.ox ?? box.x) + at.x, y: (box.oy ?? box.y) + at.y }] : []
		}))
	const span = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ straightMm: Math.hypot(a.x - b.x, a.y - b.y), manhattanMm: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) })
	for (const { sp, bound } of ctx.supports) {
		if (only && sp.ref !== only) continue
		const cap = placed.find((b) => b.ref === sp.ref)
		const t = CAP_TERMINAL_MM[sp.spec.footprint]
		if (!cap || t === undefined) continue
		const r = (cap.rotation * Math.PI) / 180
		for (const [end, capPin, sign] of [[sp.a, "pin1", -1], [sp.b, "pin2", 1]] as const) {
			if (!("net" in end) || end.net !== "GND" || !("ref" in (sign < 0 ? sp.b : sp.a))) continue
			const pin = { x: (cap.ox ?? cap.x) + sign * t * Math.cos(r), y: (cap.oy ?? cap.y) + sign * t * Math.sin(r) }
			const pads = ground()
			if (!pads.length) continue
			const near = pads.reduce((a, g) => (Math.hypot(g.x - pin.x, g.y - pin.y) < Math.hypot(a.x - pin.x, a.y - pin.y) ? g : a))
			out.push({ cap: sp.ref, capPin, to: "net.GND", bound, ...span(near, pin), label: `.${sp.ref} > .${capPin} to net.GND`, at: near })
		}
		// Each end on a part's pin, tscircuit bounds both: pin 1 (the a end) and pin 2 (the b end, a chip's own GND):
		// a rover's IMU capacitor passed on pin 1 and tscircuit refused its pin 2 to U6.GND at 5.01 mm (26 Nov 2026).
		for (const [end, capPin, sign] of [[sp.a, "pin1", -1], [sp.b, "pin2", 1]] as const) {
			if (!("ref" in end)) continue
			const part = parts.find((p) => p.ref === end.ref)
			const box = placed.find((b) => b.ref === part?.ref)
			if (!part || !box || box.rotation % 90 !== 0) continue
			const at = padOffset(footprintFor(part), part.pins.indexOf(end.pin) + 1, box.rotation)
			if (!at) continue
			const pin = { x: (cap.ox ?? cap.x) + sign * t * Math.cos(r), y: (cap.oy ?? cap.y) + sign * t * Math.sin(r) }
			const far = { x: (box.ox ?? box.x) + at.x, y: (box.oy ?? box.y) + at.y }
			out.push({ cap: sp.ref, capPin, to: `.${part.ref} > .${end.pin}`, bound, ...span(far, pin), label: `.${part.ref} > .${end.pin} to .${sp.ref} > .${capPin}`, at: far })
		}
	}
	return out
}
// A switching regulator's inductor and its switch pin, pad centre to pad centre on a layout (BRI-189): the switch node is
// the loop that rings and radiates, and nothing measured it (switchingCapsFar covers capacitors only): the printer's
// LMR16010 U8 had its L1 17.0 mm off in slot 8 and 43.1 mm in slot 10, the CNC's U11 18.5 and 20.1, every check clear.
export type InductorReach = { inductor: string; chip: string; pin: string; mm: number }
// Pad to pad (lead-2, 10 Dec 2026): beside its switch pin the CNC's and printer's L1 sit 3.9 mm from it.
export const INDUCTOR_REACH_MM = 10
export const inductorFar = (r: InductorReach) => r.mm > INDUCTOR_REACH_MM
export function inductorReaches(s: ContractSnapshot, placed: Placed[]): InductorReach[] {
	const parts = s.values.parts ?? []
	const nets = generatedNets(s)
	const out: InductorReach[] = []
	for (const sp of pinEndedSupports(s)) {
		const chip = parts.find((p) => p.ref === sp.near)
		const f = INDUCTOR_FOOTPRINTS[sp.spec.footprint]
		if (sp.spec.kind !== "inductor" || !chip || !SWITCHER_ROLES.has(chip.role ?? "") || !f) continue
		const l = placed.find((b) => b.ref === sp.ref), c = placed.find((b) => b.ref === chip.ref)
		if (!l || !c) continue
		for (const [end, sign] of [[sp.a, -1], [sp.b, 1]] as const) {
			const pin = "net" in end ? (nets.get(end.net) ?? []).find((e) => e.startsWith(`${chip.ref}.`))?.slice(chip.ref.length + 1) : undefined
			if (!pin) continue
			const at = c.rotation % 90 === 0 ? padOffset(footprintFor(chip), chip.pins.indexOf(pin) + 1, c.rotation) : null
			const t = (l.rotation * Math.PI) / 180
			const a = { x: (c.ox ?? c.x) + (at?.x ?? 0), y: (c.oy ?? c.y) + (at?.y ?? 0) }
			const b = { x: (l.ox ?? l.x) + sign * f.cx * Math.cos(t), y: (l.oy ?? l.y) + sign * f.cx * Math.sin(t) }
			out.push({ inductor: sp.ref, chip: chip.ref, pin, mm: Math.hypot(a.x - b.x, a.y - b.y) })
		}
	}
	return out
}
// A series fuse at its entry (lead-2, 10 Dec 2026): for each fuse stub (fuseStubs), the shortest pad-to-pad gap on a
// layout between the fuse and a plug on that net, and that pair's bound: the two pads' insets from their boxes plus
// FUSE_PLACE_SLACK_MM for the 0.5 mm grid and pads that don't line up across the seam (set from the scripted layouts:
// every stub 0.04 to 0.25 mm over a 2 mm slack). Slot 9's mocks had F2's IN pad 12.6 mm from J2's on both machines.
// A pad's inset counts only toward a side of its box the other part fits beyond, inside the board: slot 10's printer has
// the hotend's plug J4 0.9 mm from the board's top, its POS pad 3.04 mm from that end and 4.0 from its long sides, and
// the bound by the end (6.79 mm) asked for a fuse spot off the board; F3 beside its long side was 7.05 mm off.
export const FUSE_PLACE_SLACK_MM = 2.5
export function fuseStubGaps(s: ContractSnapshot, placed: Placed[]): Map<string, { gap: number; bound: number }> {
	const ends = generatedNets(s)
	const byRef = new Map((s.values.parts ?? []).map((p) => [p.ref, p]))
	const o = s.values.outline
	const [hw, hh] = [(o?.widthMm ?? Infinity) / 2, (o?.heightMm ?? Infinity) / 2]
	type Pad = { x: number; y: number; sides: { inset: number; room: number }[] }
	const pads = (ref: string, net: string): Pad[] => {
		const b = placed.find((x) => x.ref === ref)
		const p = byRef.get(ref)
		if (!b || !p || b.rotation % 90 !== 0) return []
		const [cx, cy] = [b.ox ?? b.x, b.oy ?? b.y]
		return p.pins.flatMap((pin, i) => (ends.get(net)?.includes(`${ref}.${pin}`) ? [padOffset(footprintFor(p), i + 1, b.rotation)] : [])).flatMap((q) =>
			q
				? [
						{
							x: cx + q.x,
							y: cy + q.y,
							// Each side: the pad's inset toward it, and the room past the box to the board's edge.
							sides: [
								{ inset: b.w / 2 - q.x, room: hw - (b.x + b.w / 2) },
								{ inset: b.w / 2 + q.x, room: b.x - b.w / 2 + hw },
								{ inset: b.h / 2 - q.y, room: hh - (b.y + b.h / 2) },
								{ inset: b.h / 2 + q.y, room: b.y - b.h / 2 + hh },
							],
						},
					]
				: [],
		)
	}
	const size = (ref: string) => {
		const b = placed.find((x) => x.ref === ref)
		return b ? Math.min(b.w, b.h) : 0
	}
	// The pad's inset toward the sides the other part fits past; all sides when it fits past none.
	const inset = (a: Pad, other: string) => {
		const open = a.sides.filter((x) => x.room >= size(other))
		return Math.min(...(open.length ? open : a.sides).map((x) => x.inset))
	}
	const out = new Map<string, { gap: number; bound: number }>()
	for (const n of fuseStubs(s)) {
		const refs = [...new Set((ends.get(n) ?? []).map((e) => e.split(".")[0]))]
		const fuse = refs.find((r) => /fuse/.test(byRef.get(r)?.role ?? ""))
		if (!fuse) continue
		const fp = pads(fuse, n)
		const pairs = refs
			.filter((r) => r !== fuse)
			.flatMap((r) => pads(r, n).map((a) => ({ a, r })))
			.flatMap(({ a, r }) => fp.map((m) => ({ gap: Math.hypot(m.x - a.x, m.y - a.y), bound: inset(a, fuse) + inset(m, r) + FUSE_PLACE_SLACK_MM })))
		if (!pairs.length) continue
		const best = pairs.reduce((a, x) => (x.gap < a.gap ? x : a))
		out.set(n, { gap: Math.round(best.gap * 100) / 100, bound: Math.round(Math.min(...pairs.map((x) => x.bound)) * 100) / 100 })
	}
	return out
}
const capFar = (c: CapReach) => c.straightMm > c.bound + CAP_REACH_MARGIN_MM
// The local fix for a far switcher inductor (BRI-189, lead-2, 10 Dec 2026), movedFarCaps' counterpart: each inductor
// past INDUCTOR_REACH_MM from its switcher's SW pad alone to the nearest free spot (any turn) where it is in reach, every
// other part where it was; kept only when no capacitor goes far and no fuse stub over its bound. The printer's L1 was
// 45.8 mm from U8's SW once its switches' capacitors had their room (the ~cap: keeps). Null when none moved.
export function movedFarInductors(s: ContractSnapshot, l: Layout, gapMm = GAP_MM): Layout | null {
	const { outline } = s.values
	if (!outline) return null
	const [W, H] = [outline.widthMm, outline.heightMm]
	const fixed = [...(l.debug ? [l.debug] : []), ...mountingHoles(s).map((h) => ({ x: h.x, y: h.y, w: MOUNTING_HOLE.keepoutMm, h: MOUNTING_HOLE.keepoutMm }))]
	let parts = structuredClone(l.parts)
	const inside = (b: Placed) => Math.abs(b.x) + b.w / 2 <= W / 2 - CHIP_GAP_MM && Math.abs(b.y) + b.h / 2 <= H / 2 - CHIP_GAP_MM
	const padded = (b: Placed) => ({ ...b, w: b.w + CHIP_GAP_MM, h: b.h + CHIP_GAP_MM })
	const tooClose = (b: Placed, o: Placed) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2) < gapMm
	const farCaps = (ps: Placed[]) => new Set(reachesOn(s, ps).filter(capFar).map((c) => c.label))
	const stubsIn = (ps: Placed[]) => new Set([...fuseStubGaps(s, ps)].filter(([, g]) => g.gap <= g.bound).map(([n]) => n))
	const capsBefore = farCaps(parts)
	const stubsBefore = stubsIn(parts)
	let moved = false
	for (const r of inductorReaches(s, parts).filter(inductorFar)) {
		const i = parts.findIndex((b) => b.ref === r.inductor)
		const chip = parts.find((b) => b.ref === r.chip)
		if (i < 0 || !chip) continue
		const box = parts[i]
		const reach = INDUCTOR_REACH_MM + Math.max(chip.w, chip.h) / 2 + Math.max(box.w, box.h) / 2
		const spots: { x: number; y: number; d: number }[] = []
		for (let dx = -reach; dx <= reach; dx += 0.5) for (let dy = -reach; dy <= reach; dy += 0.5) if (Math.hypot(dx, dy) <= reach) spots.push({ x: Math.round((chip.x + dx) * 2) / 2, y: Math.round((chip.y + dy) * 2) / 2, d: Math.hypot(dx, dy) })
		spots.sort((a, b) => a.d - b.d)
		let best: { parts: Placed[]; mm: number } | null = null
		for (const sp of spots) {
			for (const rotation of [0, 90, 180, 270]) {
				const [w, h] = rotation % 180 === box.rotation % 180 ? [box.w, box.h] : [box.h, box.w]
				const at: Placed = { ref: box.ref, x: sp.x, y: sp.y, w, h, rotation }
				if (!inside(at) || fixed.some((o) => overlaps(padded(at), o)) || parts.some((o, k) => k !== i && tooClose(at, o))) continue
				const trial = parts.map((b, k) => (k === i ? at : b))
				const mm = inductorReaches(s, trial).find((x) => x.inductor === r.inductor && x.pin === r.pin)?.mm ?? Infinity
				if (mm > INDUCTOR_REACH_MM || (best && mm >= best.mm)) continue
				if ([...farCaps(trial)].some((c) => !capsBefore.has(c)) || [...stubsBefore].some((n) => !stubsIn(trial).has(n))) continue
				best = { parts: trial, mm }
			}
			// The nearest ring that holds a spot in reach: its best turn.
			if (best) break
		}
		if (best) {
			parts = best.parts
			moved = true
		}
	}
	return moved ? { ...l, parts } : null
}
// The local fix for far pin capacitors (lead-2, 2 Dec 2026): each far capacitor alone is moved to the free spot nearest
// its pins where every one of its ends is in reach, and every other part stays where it was. Where no spot is free, the
// small passives (two-pad parts) in the way of the nearest spot in reach step aside to their own nearest free spots, if
// that puts no capacitor out of reach; chips and connectors never move. The full layout with parts placed by their pads
// moved 44 of 96 parts on the real CNC (Q1 by 40 mm) to fix 7 capacitor ends, and the board no longer routed.
// Null when no capacitor could be moved.
const SMALL_PASSIVE = /^(C|R|D|L|FB)\d/
export function movedFarCaps(s: ContractSnapshot, l: Layout, gapMm = GAP_MM): Layout | null {
	const { outline } = s.values
	if (!outline) return null
	const [W, H] = [outline.widthMm, outline.heightMm]
	const fixed = [...(l.debug ? [l.debug] : []), ...mountingHoles(s).map((h) => ({ x: h.x, y: h.y, w: MOUNTING_HOLE.keepoutMm, h: MOUNTING_HOLE.keepoutMm }))]
	let parts = structuredClone(l.parts)
	const ctx = reachContext(s)
	const reach1 = (ps: Placed[], only?: string) => reachesOn(s, ps, only, ctx)
	const farOn = (ps: Placed[]) => reach1(ps).filter(capFar)
	let far = farOn(parts).length
	const start = far
	const inside = (b: Placed) => Math.abs(b.x) + b.w / 2 <= W / 2 - CHIP_GAP_MM && Math.abs(b.y) + b.h / 2 <= H / 2 - CHIP_GAP_MM
	const padded = (b: Placed) => ({ ...b, w: b.w + CHIP_GAP_MM, h: b.h + CHIP_GAP_MM })
	// The placer's own gaps (layoutOnce's blocks): the parts' gap to every part, the chip gap only between a bare chip and
	// its own capacitors. At the chip gap everywhere the rover's IMU capacitor C8 went 0.55 mm off U6 and tscircuit routed
	// U6.VDD to it in 9-58 mm against its 5 mm bound: repeat49 and rover-nofr stopped building (2 Dec 2026).
	const mcu = (s.values.parts ?? []).find((p) => p.role === "mcu")
	const mcuCaps = new Set(mcu && chipProfile(mcu) ? pinEndedSupports(s).filter((sp) => "ref" in sp.a && sp.a.ref === mcu.ref).map((sp) => sp.ref) : [])
	const hugOf = (ref: string) => (mcuCaps.has(ref) ? mcu?.ref : undefined)
	const tooClose = (b: Placed, o: Placed, hug?: string) => Math.max(Math.abs(b.x - o.x) - (b.w + o.w) / 2, Math.abs(b.y - o.y) - (b.h + o.h) / 2) < (o.ref === hug ? CHIP_GAP_MM : gapMm)
	const turned = (b: Placed, rotation: number, x: number, y: number): Placed => {
		const [w, h] = rotation % 180 === b.rotation % 180 ? [b.w, b.h] : [b.h, b.w]
		return { ref: b.ref, x, y, w, h, rotation }
	}
	// Spots around (cx, cy) out to r, nearest first, on a 0.25 mm grid.
	const spots = (cx: number, cy: number, r: number) => {
		const out: { x: number; y: number; d: number }[] = []
		for (let dx = -r; dx <= r; dx += 0.25) for (let dy = -r; dy <= r; dy += 0.25) if (Math.hypot(dx, dy) <= r) out.push({ x: Math.round((cx + dx) * 4) / 4, y: Math.round((cy + dy) * 4) / 4, d: Math.hypot(dx, dy) })
		return out.sort((a, b) => a.d - b.d)
	}
	// A placement with one part at b is taken when it fixes this capacitor's ends and leaves fewer far ends overall.
	const accept = (ps: Placed[], cap: string) => !reach1(ps).some((c) => c.cap === cap && capFar(c)) && farOn(ps).length < far
	for (const ref of [...new Set(farOn(parts).map((c) => c.cap))]) {
		const i = parts.findIndex((b) => b.ref === ref)
		if (i < 0) continue
		const ends = reach1(parts).filter((c) => c.cap === ref)
		if (!ends.some(capFar)) continue
		const cx = ends.reduce((a, c) => a + c.at.x, 0) / ends.length, cy = ends.reduce((a, c) => a + c.at.y, 0) / ends.length
		const reach = Math.max(...ends.map((c) => c.bound)) + 1
		const box = parts[i]
		const hug = hugOf(ref)
		const partEnds = ends.filter((c) => c.to !== "net.GND")
		const half = Math.max(box.w, box.h) / 2
		let best: Placed[] | null = null
		// A free spot first; else the nearest spot in reach whose only obstacles are small passives that can step aside.
		// Every check here is placement-only (reachContext, mcuCaps): one that re-derived the contract per spot took 4 hours
		// planning the real CNC's layouts in board-pass (225 s a layout, now 0.15 s; 3 Dec 2026).
		search: for (const stepAside of [false, true])
			for (const p of spots(cx, cy, reach))
				for (const rotation of [0, 90, 180, 270]) {
					const at = turned(box, rotation, p.x, p.y)
					if (!inside(at) || fixed.some((o) => overlaps(padded(at), o))) continue
					const hit = parts.filter((o, k) => k !== i && tooClose(at, o, hug))
					if (hit.length && (!stepAside || hit.length > 2 || hit.some((o) => !SMALL_PASSIVE.test(o.ref) || o.w * o.h > 8))) continue
					// Cheap first: the capacitor's centre within its bound (and its half length) of each part pad it wires to.
					if (partEnds.some((c) => Math.hypot(at.x - c.at.x, at.y - c.at.y) > c.bound + half)) continue
					let trial = parts.map((b, k) => (k === i ? at : b))
					if (reach1(trial, ref).some(capFar)) continue
					// Each obstacle to its nearest free spot within 4 mm that keeps its own ends in reach (only its own reach per spot,
					// the whole board once after): no other capacitor may go out of reach.
					const before = farOn(trial).filter((c) => c.cap !== ref).length
					let ok = true
					for (const o of hit) {
						const j = trial.findIndex((b) => b.ref === o.ref)
						const own = reach1(trial, o.ref)
						const ownFar = own.filter(capFar).length
						const oEnds = own.filter((c) => c.to !== "net.GND")
						const oHalf = Math.max(o.w, o.h) / 2
						let moved = false
						for (const q of spots(o.x, o.y, 4)) {
							const to = { ...o, x: q.x, y: q.y }
							if (!inside(to) || fixed.some((f) => overlaps(padded(to), f)) || trial.some((b, k) => k !== j && tooClose(to, b, hugOf(o.ref)))) continue
							if (!ownFar && oEnds.some((c) => Math.hypot(to.x - c.at.x, to.y - c.at.y) > c.bound + oHalf)) continue
							const next = trial.map((b, k) => (k === j ? to : b))
							if (reach1(next, o.ref).filter(capFar).length > ownFar) continue
							trial = next
							moved = true
							break
						}
						if (!moved) { ok = false; break }
					}
					if (ok && hit.length && farOn(trial).filter((c) => c.cap !== ref).length > before) ok = false
					if (ok && accept(trial, ref)) { best = trial; break search }
				}
		if (best) {
			parts = best
			far = farOn(parts).length
		}
	}
	return far < start ? { ...l, parts } : null
}
export function unreachableCaps(s: ContractSnapshot, opts: PlacementOptions = {}): string[] {
	return capReaches(s, opts)
		.filter((c) => c.straightMm > c.bound + CAP_REACH_MARGIN_MM)
		.map((c) => `the ${c.bound}mm maximum length for ${c.label} cannot be satisfied: its endpoints are ${c.straightMm.toFixed(2)}mm apart`)
}
// tscircuit's trace width and copper clearance, and a little margin: drawn traces keep this far from other copper.
const DRAWN_CLEAR_MM = 0.075 + 0.1 + 0.05

export interface CapPath {
	cap: string
	part: string
	pin: string // the part's pin the trace starts from
	points: { x: number; y: number }[] // board frame (the placement's), pad first, the capacitor's terminal last
	local: { x: number; y: number }[] // the corners between, from the part's origin unturned: tscircuit's pcbPath
	lengthMm: number
	boundMm: number
}

// The traces of a capacitor wired between two pins on one side of one part (the DRV8833's VCP-to-VM, and VINT to its
// GND), drawn by the generator instead of left to the router. Each runs straight out along its own pad's row to the
// terminal's column, then to the terminal, so the far end's trace never crosses the near end's. Left to the router, the
// far end's trace took whatever room was left beside the capacitor: on the 60×21 mm rover, I2C and GND traces had taken
// the gap between C3 and C4, and VM's trace detoured through vias, 8.4-11.6 mm against its 5 mm bound, at every layout
// (15 Nov 2026). Drawn, they measured 2.1-4.3 mm in a real build and the router routed the rest around them.
// A part's capacitors are drawn all or none: none when a trace would run back into the part, past its bound, or within
// DRAWN_CLEAR_MM of other copper (another drawn trace, another pad of the part or of its capacitors).
export function capPaths(s: ContractSnapshot, opts: PlacementOptions = {}): CapPath[] {
	return drawnCapPaths(s, new Map(placeParts(s, opts).map((b) => [b.ref, b])))
}

function drawnCapPaths(s: ContractSnapshot, placement: Map<string, Placed>): CapPath[] {
	const parts = s.values.parts ?? []
	type Pt = { x: number; y: number }
	const origin = (b: Placed): Pt => ({ x: b.ox ?? b.x, y: b.oy ?? b.y })
	const both = supportParts(s).filter((sp) => capBound(s, sp) !== null && "ref" in sp.a && "ref" in sp.b && sp.a.ref === sp.b.ref)
	const out: CapPath[] = []
	for (const owner of new Set(both.map((sp) => (sp.a as { ref: string }).ref))) {
		const part = parts.find((p) => p.ref === owner)
		const box = placement.get(owner)
		if (!part || !box || box.rotation % 90 !== 0) continue
		const fp = footprintFor(part)
		const pad = padGeometry(fp)
		const normalOf = (pin: string): Pt | null => {
			const at = padOffset(fp, part.pins.indexOf(pin) + 1, box.rotation)
			return at ? (Math.abs(at.x) >= Math.abs(at.y) ? { x: Math.sign(at.x), y: 0 } : { x: 0, y: Math.sign(at.y) }) : null
		}
		// padOffset gives a dual-row package's pad centre (the DRV8833's 2.9 mm from the middle).
		const padOf = (pin: string): Pt | null => {
			const at = padOffset(fp, part.pins.indexOf(pin) + 1, box.rotation)
			return at && normalOf(pin) ? { x: origin(box).x + at.x, y: origin(box).y + at.y } : null
		}
		const group = both.filter((sp) => (sp.a as { ref: string }).ref === owner)
		const paths: CapPath[] = []
		// Every pad nearby, with the pin or terminal it belongs to: the part's own and its capacitors'.
		const pads: { key: string; at: Pt; hx: number; hy: number }[] = []
		for (const pin of part.pins) {
			const at = padOf(pin)
			const n = normalOf(pin)
			if (at && n) pads.push({ key: `${owner}.${pin}`, at, hx: n.x ? pad.l / 2 : pad.w / 2, hy: n.x ? pad.w / 2 : pad.l / 2 })
		}
		let ok = true
		for (const sp of group) {
			const cap = placement.get(sp.ref)
			const half = CAP_TERMINAL_MM[sp.spec.footprint]
			if (!cap || half === undefined || cap.rotation % 90 !== 0) { ok = false; break }
			const r = (cap.rotation * Math.PI) / 180
			// Pin 1 at -x at rotation 0, turning counter-clockwise with the part.
			const term = (pin: string): Pt => {
				const k = pin === "pin1" ? -1 : 1
				return { x: +(origin(cap).x + k * half * Math.cos(r)).toFixed(3), y: +(origin(cap).y + k * half * Math.sin(r)).toFixed(3) }
			}
			for (const pin of ["pin1", "pin2"]) pads.push({ key: `${sp.ref}.${pin}`, at: term(pin), hx: 0.3, hy: 0.3 })
			const ends = [[sp.a, sp.pins[0]], [sp.b, sp.pins[1]]] as const
			const n0 = normalOf((sp.a as { pin: string }).pin)
			const n1 = normalOf((sp.b as { pin: string }).pin)
			// One side of the part only: a capacitor across it would need a trace round the part.
			if (!n0 || !n1 || n0.x !== n1.x || n0.y !== n1.y) { ok = false; break }
			for (const [end, capPin] of ends) {
				const pin = (end as { pin: string }).pin
				const p = padOf(pin)!
				const n = normalOf(pin)!
				const t = term(capPin)
				const corner = n.x ? { x: t.x, y: p.y } : { x: p.x, y: t.y }
				// Out from the pad, never back over the part.
				if ((corner.x - p.x) * n.x + (corner.y - p.y) * n.y < 0.3) { ok = false; break }
				const points = Math.hypot(corner.x - t.x, corner.y - t.y) < 0.01 ? [p, t] : [p, corner, t]
				const lengthMm = +points.slice(1).reduce((a, q, i) => a + Math.hypot(q.x - points[i].x, q.y - points[i].y), 0).toFixed(2)
				const boundMm = capBound(s, sp)!
				if (lengthMm > boundMm) { ok = false; break }
				// The corner in the part's own frame (origin, unturned): tscircuit reads pcbPath points that way.
				const c = Math.cos((-box.rotation * Math.PI) / 180)
				const sn = Math.sin((-box.rotation * Math.PI) / 180)
				const local = points.slice(1, -1).map((q) => {
					const [dx, dy] = [q.x - origin(box).x, q.y - origin(box).y]
					return { x: +(dx * c - dy * sn).toFixed(2), y: +(dx * sn + dy * c).toFixed(2) }
				})
				paths.push({ cap: sp.ref, part: owner, pin, points, local, lengthMm, boundMm })
			}
			if (!ok) break
		}
		if (!ok) continue
		// Clear of other copper: each trace from every pad but its own two, and from every other drawn trace.
		const segs = paths.flatMap((q) => q.points.slice(1).map((b, i) => ({ q, a: q.points[i], b })))
		const own = (q: CapPath) => [`${owner}.${q.pin}`, `${q.cap}.${group.find((sp) => sp.ref === q.cap)!.pins[(group.find((sp) => sp.ref === q.cap)!.a as { pin: string }).pin === q.pin ? 0 : 1]}`]
		const clash =
			segs.some((sg) => pads.some((pd) => !own(sg.q).includes(pd.key) && segRectGap(sg.a, sg.b, pd) < DRAWN_CLEAR_MM)) ||
			segs.some((s1, i) => segs.some((s2, j) => j > i && s1.q !== s2.q && s1.q.pin !== s2.q.pin && segGap(s1.a, s1.b, s2.a, s2.b) < 0.15 + DRAWN_CLEAR_MM - 0.075))
		if (!clash) out.push(...paths)
	}
	return out
}

// A package's pad: its length and width, and how far its centre is out from the footprinter's ±w/2 (its defaults:
// TSSOP 1.45 × 0.30 mm, its pads outward of ±w/2; SOIC 1.0 × 0.6 mm, inward of ±w/2, so out is negative).
function padGeometry(footprint: string): { l: number; w: number; out: number } {
	const num = (k: string) => {
		const m = new RegExp(`_${k}([\\d.]+)mm`).exec(footprint)
		return m ? Number(m[1]) : undefined
	}
	const t = DUAL_ROW_DEFAULTS.tssop, o = DUAL_ROW_DEFAULTS.soic
	if (/^tssop/.test(footprint)) return { l: num("pl") ?? t.pl, w: num("pw") ?? t.pw, out: (num("pl") ?? t.pl) / 2 }
	if (/^soic/.test(footprint)) return { l: num("pl") ?? o.pl, w: num("pw") ?? o.pw, out: -(num("pl") ?? o.pl) / 2 }
	return { l: 0.9, w: 0.3, out: 0 }
}

// The gap from a segment to a pad (a rectangle, half sizes hx, hy), sampled every 0.02 mm along the segment.
function segRectGap(a: { x: number; y: number }, b: { x: number; y: number }, r: { at: { x: number; y: number }; hx: number; hy: number }): number {
	const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.02))
	let best = Infinity
	for (let i = 0; i <= n; i++) {
		const x = a.x + ((b.x - a.x) * i) / n
		const y = a.y + ((b.y - a.y) * i) / n
		best = Math.min(best, Math.hypot(Math.max(0, Math.abs(x - r.at.x) - r.hx), Math.max(0, Math.abs(y - r.at.y) - r.hy)))
	}
	return best
}

// The gap between two segments' centre lines.
function segGap(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }): number {
	const toSeg = (p: { x: number; y: number }, u: { x: number; y: number }, v: { x: number; y: number }) => {
		const L = (v.x - u.x) ** 2 + (v.y - u.y) ** 2
		const k = L === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - u.x) * (v.x - u.x) + (p.y - u.y) * (v.y - u.y)) / L))
		return Math.hypot(p.x - (u.x + k * (v.x - u.x)), p.y - (u.y + k * (v.y - u.y)))
	}
	const o = (p: typeof a, q: typeof a, r: typeof a) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
	if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) return 0
	return Math.min(toSeg(a, c, d), toSeg(b, c, d), toSeg(c, a, b), toSeg(d, a, b))
}

// The board outline (W×H, centred) with the antenna's keep-out band cut out beside the module: the band (at one edge,
// the module's width plus the clearance either side) less the module's own column, whose ground pads keep their pour.
// Worked at the top edge and turned for the others; null when the band doesn't reach an edge.
type Box = { x: number; y: number; w: number; h: number }
export function antennaNotch(W: number, H: number, z: Box & { module: Box }): { x: number; y: number }[] | null {
	const e = 1e-6
	const edge = z.y + z.h / 2 >= H / 2 - e ? 0 : z.x + z.w / 2 >= W / 2 - e ? 1 : z.y - z.h / 2 <= -H / 2 + e ? 2 : z.x - z.w / 2 <= -W / 2 + e ? 3 : -1
	if (edge < 0) return null
	// To the top-edge frame and back: a quarter turn clockwise per edge index (right → top, bottom → top, left → top).
	const turn = (p: { x: number; y: number }, k: number) => { let q = p; for (let i = 0; i < ((k % 4) + 4) % 4; i++) q = { x: -q.y, y: q.x }; return q }
	const [w, h] = edge % 2 ? [H, W] : [W, H]
	const box = (b: Box) => { const c = turn(b, edge); const [bw, bh] = edge % 2 ? [b.h, b.w] : [b.w, b.h]; return { x: c.x, y: c.y, w: bw, h: bh } }
	const [zb, mb] = [box(z), box(z.module)]
	const [x0, x1, y0] = [Math.max(-w / 2, zb.x - zb.w / 2), Math.min(w / 2, zb.x + zb.w / 2), zb.y - zb.h / 2]
	const [m0, m1] = [Math.max(x0, mb.x - mb.w / 2), Math.min(x1, mb.x + mb.w / 2)]
	const top = h / 2
	const pts = [[-w / 2, -top], [-w / 2, top], [x0, top], [x0, y0], [m0, y0], [m0, top], [m1, top], [m1, y0], [x1, y0], [x1, top], [w / 2, top], [w / 2, -top]].map(([x, y]) => turn({ x, y }, -edge))
	// A band that reaches a corner, or a module as wide as the band, leaves points in line with their neighbours or
	// spikes back along an edge: a point in line with its neighbours goes, until none is.
	let out = pts.map((p) => ({ x: +p.x.toFixed(3) + 0, y: +p.y.toFixed(3) + 0 }))
	for (let changed = true; changed && out.length > 3; ) {
		changed = false
		for (let i = 0; i < out.length; i++) {
			const [a, b, c] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]]
			if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-9) {
				out.splice(i, 1)
				changed = true
				break
			}
		}
	}
	return out.length >= 4 ? out : null
}
function powerLines(s: ContractSnapshot, placement: Map<string, Placed>, draw = false, unbounded = false, antenna: (Box & { module: Box }) | null = null): { lines: string[]; capTraces: string[] } {
	const drawn = draw ? drawnCapPaths(s, placement) : []
	const lines: string[] = []
	// The traces between a support part and its chip pins, written after every trace to a net (circuitFromContract; BRI-179). tscircuit routes a
	// net as one connection and charges its copper to the first trace, in the order written, that touches an end of it:
	// written first, a capacitor's bounded trace was charged the rail's whole route (the IMU's VDD to C8, 3.4 mm of copper,
	// charged 17.5 mm against its 5 mm, the 49x29 rover, 9 Dec 2026); after the rails it is charged its own copper.
	const capTraces: string[] = []
	// A bounded trace's ground end (the chip's GND pin) goes to the nearest ground pad, which the pour may join instead, and
	// two capacitors at one GND pin were charged each other's route (U6.GND to C8 5.44 mm, 2.68 mm of its own copper): its
	// length is measured on the routed board and reported, not held by tscircuit (lead-2, 8 Dec 2026: GND ends report only).
	// Supply ends too (lead-2, 9 Dec 2026): tscircuit's bound refused every no-Freerouting AHT20 rover (C8/C9's detours) while
	// the copper check only reports them, so each pin end carries the board's diagonal and decoupling-copper-long reports
	// the physical copper as a warning on both paths, until placement and stubs on a retry shorten it (BRI-179). The
	// capacitor keeps its bound (without one tscircuit applies 1 mm), and placement still puts it within reach.
	const diag = s.values.outline ? Math.ceil(Math.hypot(s.values.outline.widthMm, s.values.outline.heightMm)) : null
	const port = (ref: string, pin: string) => `.${ref} > .${pin}`
	for (const sp of supportParts(s)) {
		if (sp.added) {
			const attr = sp.spec.kind === "resistor" ? "resistance" : sp.spec.kind === "inductor" ? "inductance" : "capacitance"
			// A capacitor wired straight to a chip pin (the DRV8833's VINT and VCP): tscircuit would cap the trace at 1 mm,
			// which the placer's 1.5 mm part gap can never meet; 5 mm keeps it at the pin and reaches a ground.
			// A bare MCU's decoupling gets 20 mm: the placer puts each cap beside its own pad (besidePin), but tscircuit's
			// bound also counts the cap's ground return, which on a board without a ground pour routes the long way round
			// (STM32F103: 16.4 mm from the pad-48 cap's GND end, 11 Nov 2026). Without a bound tscircuit applies 1 mm, which
			// no placement meets. The DRV8833's caps keep 5 mm.
			// A crystal's load capacitors are not decoupling: no bound (their crystal pin is no supply pin). capBound.
			// A board placed for Freerouting (routingDisabled): tscircuit still checks the bound and exits 1 on a cap it can't
			// reach (a mock Eurobot, 19 Nov 2026: "5mm maximum length for .U5 > .VINT to .C5 … 56.25mm apart"), so Freerouting
			// was never reached. There the bound is the board's diagonal: the router, not tscircuit, makes the traces.
			const o = s.values.outline
			const bound = unbounded && o ? Math.ceil(Math.hypot(o.widthMm, o.heightMm)) : capBound(s, sp)
			const pinBound = bound !== null ? ` maxDecouplingTraceLength={${bound}}` : ""
			const fpAttr = INDUCTOR_FOOTPRINTS[sp.spec.footprint] ? inductorFootprint(sp.spec.footprint) : jsxAttr(sp.spec.footprint)
			// A diode (the arm input's TVS) has no value attribute; its pads by number: pad 1 the cathode (the band).
			lines.push(sp.spec.kind === "diode" ? `<diode name=${jsxAttr(sp.ref)}${at(placement, sp.ref)} footprint=${fpAttr} />` : `<${sp.spec.kind} name=${jsxAttr(sp.ref)} ${attr}=${jsxAttr(sp.spec.value)}${at(placement, sp.ref)} footprint=${fpAttr}${pinBound} />`)
		}
		for (const [end, pin] of [[sp.a, sp.pins[0]], [sp.b, sp.pins[1]]] as const) {
			const path = "ref" in end ? drawn.find((d) => d.cap === sp.ref && d.part === end.ref && d.pin === end.pin) : undefined
			const pcbPath = path?.local.length ? ` pcbPath={[${path.local.map((c) => `{ x: ${c.x}, y: ${c.y} }`).join(", ")}]}` : ""
			const free = "ref" in end && diag !== null && capBound(s, sp) !== null ? ` maxLength={${diag}}` : ""
			if ("ref" in end) capTraces.push(`<trace name=${jsxAttr(`${end.ref}_${end.pin}_${sp.ref}`)} from=${jsxAttr(port(end.ref, end.pin))} to=${jsxAttr(port(sp.ref, pin))}${pcbPath}${free} />`)
			else if (!POWER_NETS.includes(end.net)) lines.push(`<trace name=${jsxAttr(`${end.net}_${sp.ref}_${pin}`)} from=${jsxAttr(port(sp.ref, pin))} to=${jsxAttr(`net.${end.net}`)} />`)
		}
	}
	const widths = netTraceWidths(s)
	for (const [net, ends] of generatedNets(s)) {
		const w = widths.get(net)
		lines.push(`<net name=${jsxAttr(net)}${w ? ` nominalTraceWidth="${w}mm"` : ""} />`)
		for (const end of ends) {
			const [ref, pin] = end.split(".")
			lines.push(`<trace name=${jsxAttr(`${net}_${ref}_${pin}`)} from=${jsxAttr(port(ref, pin))} to=${jsxAttr(`net.${net}`)} />`)
		}
	}
	// Margins over JLCPCB's 2-layer rules (0.2 mm hole clearance, 0.3 mm copper to edge): tscircuit's defaults left the
	// pours 0.19 mm from the mounting holes and on the edge clearance (the rpi-5 HAT, 15 Nov 2026: 10 KiCad DRC errors).
	// A 4-layer board (space.ts boardLayers): ground on In1, each wide rail on its own region of In2 (planeRegions).
	// The module antenna's keep-out band stays free of copper too (Espressif: no copper under or beside the antenna):
	// the pours take the board outline with the band cut out of its edge, and In2's rail regions leave it out.
	const o = s.values.outline
	const notch = antenna && o ? antennaNotch(o.widthMm, o.heightMm, antenna) : null
	const pourOutline = notch ? ` outline={[${notch.map((p) => `{ x: ${p.x}, y: ${p.y} }`).join(", ")}]}` : ""
	if (boardLayers(s).layers === 4) {
		lines.push(`<copperpour connectsTo="net.GND" layer="inner1"${pourOutline} clearance="${POUR.clearanceMm}mm" padMargin="${POUR.clearanceMm}mm" cutoutMargin="${POUR.clearanceMm}mm" boardEdgeMargin="${POUR.edgeMm}mm" />`)
		const plane = planeAllocation(s, placement, antenna)
		for (const x of plane.offPlane) lines.push(offPlaneMarker(x.net, x.why))
		for (const r of plane.regions) lines.push(`<copperpour connectsTo=${jsxAttr(`net.${r.net}`)} layer="inner2" outline={[${r.outline.map((p) => `{ x: ${p.x}, y: ${p.y} }`).join(", ")}]} clearance="${POUR.clearanceMm}mm" padMargin="${POUR.clearanceMm}mm" cutoutMargin="${POUR.clearanceMm}mm" boardEdgeMargin="${POUR.edgeMm}mm" />`)
	}
	for (const pour of boardPours(s, unbounded)) lines.push(`<copperpour connectsTo=${jsxAttr(`net.${pour.net}`)} layer=${jsxAttr(pour.layer)}${pourOutline} clearance="${POUR.clearanceMm}mm" padMargin="${POUR.clearanceMm}mm" cutoutMargin="${POUR.clearanceMm}mm" boardEdgeMargin="${POUR.edgeMm}mm" />`)
	return { lines, capTraces }
}

// The part's MPN on the board itself (circuit.json manufacturer_part_number), so the consistency check can compare
// what was placed with the contract's parts list.
const mpnOf = (p: Part) => (p.mpn ? ` manufacturerPartNumber=${jsxAttr(p.mpn)}` : "")

// Source of board.circuit.tsx. Every part gets a fixed position from placeParts; tscircuit only routes.
// tscircuit refuses two children of one name ("Multiple immediate children found with name ESTOP_TRIP"): a signal on two
// contract pins (the CNC's STEPPER_UART, one UART to every driver; ESTOP_TRIP) declared its net once per pin, and a
// support passive's net trace was written both by the passive and by the net's own list (VMOT_C44_pin1). One <net> per
// name (the one with a trace width wins), one trace per name and ends; another trace under a taken name gets a suffix
// (lead-3's CNC mock 15 rev 9, 27 Nov 2026).
export function uniqueNames(lines: string[]): string[] {
	// A name as jsxAttr writes it: name="…" for plain text, name={"…"} for anything else (read back through JSON).
	const nameOf = (l: string) => {
		const m = /^<(\w+) name=(?:"([^"]*)"|\{("(?:[^"\\]|\\.)*")\})/.exec(l)
		return m ? ([m[0], m[1], m[2] ?? (JSON.parse(m[3]) as string)] as const) : null
	}
	const nets = new Map<string, number>()
	const traces = new Map<string, string>()
	const out: string[] = []
	for (const l of lines) {
		const m = nameOf(l)
		if (m?.[1] === "net") {
			const at = nets.get(m[2])
			if (at === undefined) nets.set(m[2], out.push(l) - 1)
			else if (!out[at].includes("nominalTraceWidth") && l.includes("nominalTraceWidth")) out[at] = l
			continue
		}
		if (m?.[1] === "trace") {
			const ends = l.slice(m[0].length)
			if (!traces.has(m[2])) { traces.set(m[2], ends); out.push(l); continue }
			if ([...traces].some(([, e]) => e === ends)) continue
			let k = 2
			while (traces.has(`${m[2]}_${k}`)) k++
			traces.set(`${m[2]}_${k}`, ends)
			out.push(`<trace name=${jsxAttr(`${m[2]}_${k}`)}${ends}`)
			continue
		}
		out.push(l)
	}
	return out
}
// The pad number of a footprint's thermal pad when the part's pins don't name it: tscircuit numbers it after the leads
// ("qfn28_..._thermalpad3.7mmx3.7mm": pad 29). Null without a thermal pad, or when a pin names it.
export function thermalPadPin(footprint: string, pinCount: number): number | null {
	if (!/thermalpad/.test(footprint)) return null
	const m = /^(?:qfn|tssop|soic|sop|dfn|htssop|vqfn|wqfn)(\d+)/.exec(footprint)
	const leads = m ? Number(m[1]) : null
	return leads !== null && pinCount === leads ? leads + 1 : null
}
// What the board generator writes from the contract, checked before it writes anything (S37 review I1, S39): every ref
// a reference designator, every signal a signal name, every number it writes a finite number. Strings go out through
// jsxAttr; this refuses what jsxAttr and the number checks were never meant to carry.
function circuitInputs(s: ContractSnapshot): void {
	const { outline, parts = [], pins = [], connectors = [] } = s.values
	if (outline) for (const k of ["widthMm", "heightMm", "thicknessMm"] as const) if (outline[k] !== undefined) num(outline[k], `outline.${k}`)
	for (const p of parts) {
		if (!PART_REF.test(String(p.ref)) || typeof p.ref !== "string") throw new Error(`board not generated: part ref ${JSON.stringify(String(p.ref).slice(0, 40))} is not a reference designator`)
		if (typeof p.mpn !== "string" || (p.footprint !== undefined && typeof p.footprint !== "string")) throw new Error(`board not generated: part ${p.ref}'s mpn and footprint are text`)
		if (!Array.isArray(p.pins) || !p.pins.every((x) => typeof x === "string" && PIN_NAME.test(x))) throw new Error(`board not generated: part ${p.ref}'s pin names aren't pin names (they go inside port selectors)`)
	}
	for (const p of pins) {
		if (typeof p.signal !== "string" || !SIGNAL_PATTERN.test(p.signal)) throw new Error(`board not generated: pin signal ${JSON.stringify(String(p.signal).slice(0, 40))} is not a signal name`)
		if (typeof p.partRef !== "string" || !PART_REF.test(p.partRef)) throw new Error(`board not generated: pin ${p.signal}'s partRef is not a reference designator`)
		if (typeof p.partPin !== "string" || !PIN_NAME.test(p.partPin)) throw new Error(`board not generated: pin ${p.signal}'s partPin ${JSON.stringify(String(p.partPin).slice(0, 40))} is not a pin name (it goes inside a port selector)`)
		if (p.gpio !== undefined && p.gpio !== null) num(p.gpio, `pin ${p.signal}'s gpio`)
	}
	for (const c of connectors) {
		if (typeof c.ref !== "string" || !PART_REF.test(c.ref)) throw new Error(`board not generated: connector ref ${JSON.stringify(String(c.ref).slice(0, 40))} is not a reference designator`)
		for (const k of ["offsetMm", "widthMm", "heightMm"] as const) num(c[k as keyof typeof c], `connector ${c.ref}'s ${k}`)
	}
}

// Everything the board's file places, computed once (placeCircuit) and handed to the pure emit step: the parts, the
// antenna's keep-out zone, the bottom pads (test, recovery, bring-up), and the debug port.
export interface CircuitPlacement {
	parts: Placed[]
	antennaZone: Layout["antennaZone"] | null
	testPoints: TestPoint[]
	recoveryPads: TestPoint[]
	bringupPads: TestPoint[]
	// Whether the board has recovery pads at all (recoveryPads(s) with no options), which adds the boot net.
	recovery: boolean
	debugPort: DebugPlacement | null
}
export function placeCircuit(s: ContractSnapshot, opts: PlacementOptions = {}): CircuitPlacement {
	const layout = layoutBoard(s, opts)
	const padOpts = padOptsOf(opts)
	return {
		parts: placeParts(s, opts),
		antennaZone: layout.antennaZone ?? null,
		testPoints: testPoints(s, padOpts).placed,
		recoveryPads: recoveryPads(s, padOpts).placed,
		bringupPads: bringupPads(s, padOpts).placed,
		recovery: recoveryPads(s).placed.length > 0,
		debugPort: opts.debugPort === false ? null : debugPort(s, padOpts).placed,
	}
}

// board.circuit.tsx from the contract: placed (placeCircuit), then written (emitCircuit).
export function circuitFromContract(s: ContractSnapshot, opts: PlacementOptions = {}): string {
	circuitInputs(s)
	return emitCircuit(s, placeCircuit(s, opts), opts)
}

// The pure emit step (S39): the contract and a placement already computed in, the TSX text out. No I/O beyond the
// catalog read at load, no placement. Its inputs are checked first, every string goes out through jsxAttr and every
// number it takes from the contract through num, so a sweep can place once and call it for every marked contract.
// opts carries only the drawing switches (drawCaps, routingDisabled, usbKeepouts).
export function emitCircuit(s: ContractSnapshot, given: CircuitPlacement, opts: PlacementOptions = {}): string {
	circuitInputs(s)
	const placed = given.parts
	const { outline, parts = [], pins = [], connectors = [] } = s.values
	if (!outline) throw new Error("circuitFromContract: contract has no outline")
	const mcuRef = parts.find((p) => p.role === "mcu")?.ref
	const connectorRefs = new Set(connectors.map((c) => c.ref))
	const lines: string[] = []
	const placement = new Map(placed.map((b) => [b.ref, b]))

	for (const p of parts) {
		if (connectorRefs.has(p.ref)) continue
		const footprint = footprintFor(p)
		if (footprint === USBC_FOOTPRINT) {
			lines.push(`<connector name=${jsxAttr(p.ref)}${mpnOf(p)}${at(placement, p.ref)} footprint=${jsxAttr(footprint)} />`)
			const b = placement.get(p.ref)
			if (b && opts.usbKeepouts) lines.push(...usbKeepouts(b.x, b.y, b.rotation))
			continue
		}
		const fp = ownFootprint(footprint) ?? jsxAttr(footprint)
		// An own footprint has no tscircuit 3D model (tscircuit 0.0.3042: "String cadModel not yet implemented" for the
		// footprinter's name, 29 Nov 2026); the close-up draws its datasheet body.
		lines.push(`<chip name=${jsxAttr(p.ref)}${labelsFor(p, footprint)}${mpnOf(p)}${at(placement, p.ref)} footprint=${fp} />`)
		// A thermal pad the pin list doesn't name (the TMC2209's pin 29, the DRV8833's pin 17: both to GND by their
		// datasheets) was left without a net: on a 4-layer board ground is stitched to In1, so the pad takes GND and a via,
		// and the chip's fine-pitch GND pins join it (the CNC's four TMC2209s, 27 Nov 2026: 26 GND pads unjoined). On 2
		// layers it joins the chip's own GND pin, a short trace under the package, so the router never has to bring ground
		// in from outside it (the rover's DRV8833: pin 17 to pin 13); to the GND net when the chip names no GND pin.
		const ep = thermalPadPin(footprint, p.pins.length)
		const ownGnd = p.pins.find((x) => x === "GND")
		const own = OWN_EXPOSED_PAD[footprint]
		if (own && p.pins.includes(own.to)) lines.push(`<trace name=${jsxAttr(`${p.ref}_EP_${own.to}`)} from=${jsxAttr(`.${p.ref} > .pin${own.pad}`)} to=${jsxAttr(`.${p.ref} > .${own.to}`)} />`)
		if (ep !== null) lines.push(`<trace name=${jsxAttr(`${p.ref}_EP_GND`)} from=${jsxAttr(`.${p.ref} > .pin${ep}`)} to=${boardLayers(s).layers === 4 || !ownGnd ? `"net.GND"` : jsxAttr(`.${p.ref} > .${ownGnd}`)} />`)
	}

	// The chip's crystal: pin 1 to OSC_IN, pin 3 to OSC_OUT, straight traces (short, no net of their own).
	const xtal = boardCrystal(s)
	if (xtal) {
		lines.push(`<chip name=${jsxAttr(xtal.ref)} manufacturerPartNumber=${jsxAttr(xtal.crystal.mpn)}${at(placement, xtal.ref)} footprint=${crystalFootprint()} />`)
		lines.push(`<trace name=${jsxAttr(`${xtal.ref}_osc_in`)} from=${jsxAttr(`.${xtal.ref} > .pin1`)} to=${jsxAttr(`.${xtal.mcuRef} > .${xtal.inPin}`)} />`)
		lines.push(`<trace name=${jsxAttr(`${xtal.ref}_osc_out`)} from=${jsxAttr(`.${xtal.ref} > .pin3`)} to=${jsxAttr(`.${xtal.mcuRef} > .${xtal.outPin}`)} />`)
	}

	for (const c of connectors) {
		const part = parts.find((p) => p.ref === c.ref)
		const footprint = part ? footprintFor(part) : CONNECTOR_FOOTPRINT[c.kind]
		const labels = part ? labelsFor(part, footprint) : ""
		const { x, y } = connectorPosition(c, outline.widthMm, outline.heightMm, footprint)
		// A land pattern the generator draws itself (the DC-091-A250 jack, the XT60, a module) as JSX here too: written as its
		// name, tscircuit's parser refused the board (real CNC run 3, 28 Nov 2026: 'Invalid footprint prop on connector "J2":
		// "dc091a250"', 15 builds, the agents chasing a footprint stand-in five times).
		lines.push(`<connector name=${jsxAttr(c.ref)}${labels}${part ? mpnOf(part) : ""} footprint=${ownFootprint(footprint) ?? jsxAttr(footprint)} pcbX={${x}} pcbY={${y}} pcbRotation={${edgeRotation(c, footprint)}} />`)
		if (footprint === USBC_FOOTPRINT && opts.usbKeepouts) lines.push(...usbKeepouts(x, y, EDGE_ROTATION[c.edge]))
	}

	for (const pin of pins) {
		if (!mcuRef) throw new Error("circuitFromContract: pin assignments need a part with role mcu")
		lines.push(`<net name=${jsxAttr(pin.signal)} />`)
		lines.push(`<trace name=${jsxAttr(`${pin.signal}_mcu`)} from=${jsxAttr(`.${mcuRef} > .${mcuPinName(parts, pin.gpio)}`)} to=${jsxAttr(`net.${pin.signal}`)} />`)
		// The USB-C footprint has numbered pads only: a contract pin on it (J1.DP) goes to each pad carrying that signal.
		const pads = partPads(parts.find((p) => p.ref === pin.partRef), pin.partPin)
		for (const pad of pads)
			lines.push(`<trace name=${jsxAttr(`${pin.signal}_part${pads.length > 1 ? `_${pad}` : ""}`)} from=${jsxAttr(`.${pin.partRef} > .${pad}`)} to=${jsxAttr(`net.${pin.signal}`)} />`)
	}

	// A skid-steer rover's rear driver: each input on the signal net of the front driver's channel for its side.
	for (const t of i2cDeviceTraces(s)) lines.push(`<trace name=${jsxAttr(`${t.net}_${t.ref}_${t.pin}`)} from=${jsxAttr(`.${t.ref} > .${t.pin}`)} to=${jsxAttr(`net.${t.net}`)} />`)
	for (const t of skidDriverTraces(s)) lines.push(`<trace name=${jsxAttr(`${t.net}_${t.ref}_${t.pin}`)} from=${jsxAttr(`.${t.ref} > .${t.pin}`)} to=${jsxAttr(`net.${t.net}`)} />`)
	// An I2C link joins the board's own bus: the connector's IO1 and IO2 to I2C_SDA and I2C_SCL (docs/system.md).
	for (const t of linkBusTraces(s)) lines.push(`<trace name=${jsxAttr(`${t.net}_${t.ref}_${t.pin}`)} from=${jsxAttr(`.${t.ref} > .${t.pin}`)} to=${jsxAttr(`net.${t.net}`)} />`)
	const power = powerLines(s, placement, !!opts.drawCaps, !!opts.routingDisabled, given.antennaZone ?? null)
	lines.push(...power.lines)
	// Test pads join their net by name: a contract signal's net, or a generated power net (one that reaches two parts).
	const nets = new Set([...pins.map((p) => p.signal), ...generatedNets(s).keys()])
	const bootNet = recoveryBootNet(s)
	const boot = recoveryBootPin(s)
	if (bootNet === RECOVERY_BOOT_NET && boot && given.recovery) {
		lines.push(`<net name=${jsxAttr(bootNet)} />`)
		lines.push(`<trace name=${jsxAttr(`${bootNet}_mcu`)} from=${jsxAttr(`.${boot.mcu.ref} > .${boot.pin}`)} to=${jsxAttr(`net.${bootNet}`)} />`)
		nets.add(bootNet)
	}
	for (const tp of [...given.testPoints, ...given.recoveryPads, ...given.bringupPads].map((t) => ({ ...t, net: nets.has(t.net) ? t.net : netName(t.net) })).filter((t) => nets.has(t.net))) {
		lines.push(`<testpoint name=${jsxAttr(tp.ref)} footprintVariant="pad" padShape="circle" padDiameter="${TEST_PAD.diameterMm}mm" layer="bottom" pcbX={${tp.x}} pcbY={${tp.y}} />`)
		lines.push(`<trace name=${jsxAttr(`${tp.net}_${tp.ref}`)} from=${jsxAttr(`.${tp.ref} > .pin1`)} to=${jsxAttr(`net.${tp.net}`)} />`)
	}
	for (const h of mountingHoles(s)) lines.push(`<hole pcbX={${h.x}} pcbY={${h.y}} diameter="${h.diameterMm}mm" />`)
	const dp = given.debugPort
	if (dp) {
		const padTags = TC2030.pads.map(([n, x, y]) => `<smtpad portHints={["pin${n}"]} shape="circle" radius="${TC2030.padDiameterMm / 2}mm" pcbX="${x}mm" pcbY="${y}mm" noSolderPaste />`).join("")
		const holeTags = TC2030.holes.map(([x, y]) => `<hole pcbX="${x}mm" pcbY="${y}mm" diameter="${TC2030.holeDiameterMm}mm" />`).join("")
		lines.push(`<chip name="JD1" layer="bottom" pcbX={${dp.x}} pcbY={${dp.y}} pcbRotation={${dp.rotation}} footprint={<footprint>${padTags}${holeTags}</footprint>} />`)
		// No tracks or vias between the pads (the drawing's keep-out): the inner gap, short of the pads' own copper.
		// 0.1 mm short of the copper: tscircuit rejects a keep-out that touches a pad.
		const [kw, kh] = [2 * 1.27 - TC2030.padDiameterMm - 0.2, 2 * 0.635 - TC2030.padDiameterMm - 0.2]
		lines.push(`<keepout shape="rect" pcbX={${dp.x}} pcbY={${dp.y}} width="${+(dp.rotation === 0 ? kw : kh).toFixed(3)}mm" height="${+(dp.rotation === 0 ? kh : kw).toFixed(3)}mm" layers={["bottom"]} />`)
		for (const p of dp.pads) {
			if (!p.end) continue
			if ("net" in p.end) { if (nets.has(p.end.net)) lines.push(`<trace name=${jsxAttr(`${p.end.net}_JD1_${p.pin}`)} from=${jsxAttr(`.JD1 > .pin${p.pin}`)} to=${jsxAttr(`net.${p.end.net}`)} />`) }
			else lines.push(`<trace name=${jsxAttr(`JD1_${p.pin}_${p.end.ref}`)} from=${jsxAttr(`.JD1 > .pin${p.pin}`)} to=${jsxAttr(`.${p.end.ref} > .${p.end.pin}`)} />`)
		}
	}
	// Last, after the test pads' and the debug footprint's traces to their nets too: a capacitor's bounded traces (powerLines).
	lines.push(...power.capTraces)

	return [
		"export default () => (",
		`  <board${boardLayers(s).layers === 4 ? " layers={4}" : ""} width="${num(outline.widthMm, "outline.widthMm")}mm" height="${num(outline.heightMm, "outline.heightMm")}mm" minViaHoleDiameter="0.25mm" minViaPadDiameter="0.45mm"${opts.routingDisabled ? " routingDisabled" : ""}>`,
		...uniqueNames(lines).map((l) => `    ${l}`),
		"  </board>",
		")",
		"",
	].join("\n")
}
