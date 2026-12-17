# Parts catalog

Two kinds of entries: the hand-written ones in `parts.json` (below), and parts Bringup learned by itself from their
datasheets in `learned/` (one JSON file per part: every number with its source page and region, or its formula, or its
stated default). `kinds/` holds one file per part kind: the fields to learn, which are critical, defaults and formulas.
See docs/system.md, "Part learner". A hand entry wins over a learned one with the same MPN.

`parts.json` lists the parts the agents may pick. Each entry is `{ref?, role, mpn, lcsc, footprint, pins[]}`.
`footprint` is a tscircuit footprinter string, and `pins` are the labels given to `pinLabels` in order
(`pins[0]` → `pin1`). Every footprint here was built and autorouted with tscircuit 0.0.3042 on a 50×30 mm board
(30 Oct 2026).

Generic footprints, not the real land pattern:

| Part | Footprint used | Real package |
|---|---|---|
| SHT40 | `sht4x_dfn4` | 1.5×1.5 mm DFN-4, drawn from Sensirion's land pattern (SHT4x datasheet V7.3, Figure 17) |
| SHTC3 | `shtc3_dfn4ep` | 2×2 mm DFN-4, drawn from Sensirion's land pattern (SHTC3 datasheet v4, Figure 10), centre pad tied to VSS |
| TS-1187A-B-A-B | `pushbutton` | 5.1×5.1 mm SMD tactile switch |

**ESP32-C3-MINI-1** uses `esp32_c3_mini_1`. This isn't a footprinter string: `src/codegen/circuit.ts` emits an
inline `<footprint>` for it. Since BRI-173 (8 Dec 2026) its pads are Espressif's own footprint
([espressif/kicad-libraries](https://github.com/espressif/kicad-libraries), `ESP32-C3-MINI-1.kicad_mod`, CC-BY-SA 4.0
with KiCad's exception for designs), which agrees with the module datasheet (v2.2, Table 3-1 and Figure 11-1):
- a 13.2 × 16.6 mm body, the top 5.4 mm of which is the antenna area, drawn on silkscreen
- 53 pads, with the datasheet's numbering and sides: 1–11 down the left, 12–24 along the bottom, 25–35 up the right,
  36–48 a GND row under the antenna, 49 the thermal pad, 50–53 the corner pads
- 0.4 × 0.8 mm edge pads on a 0.8 mm pitch (columns at x ±5.9 mm, rows at y −7.6 and 2.2 mm from the body centre),
  0.7 mm corner pads at (±5.95, 2.25) and (±5.95, −7.65)
- the thermal pad: one 5.4 mm copper square with Espressif's nine 1.45 mm paste windows on it (Espressif splits the
  copper too, with vias between; the datasheet warns that too much paste lifts the module off its other pads)

The contract's pin names map to the datasheet's pin numbers: GPIO8 → pin 22, GPIO9 → 23, GPIO10 → 16, 3V3 → 3,
GND → 1, and so on. Every other GND pad of Table 3-1 (2, 11, 14, 36–53, the thermal pad included) is joined to pad 1
(tscircuit `internallyConnectedPins`), and the board's ground pour joins them in copper: both sides of a 2-layer board,
In1 on 4 layers. Until BRI-173 the pad offsets were read off the figure (0.3 mm further out) and only pad 1 was on GND.

**ESP32-S3-MINI-1** uses `esp32_s3_mini_1`, emitted the same way, from Espressif's own footprint
(`ESP32-S3-MINI-1.kicad_mod`) and the module datasheet (v1.7, Figure 3-1 pin layout and Figure 11-1 recommended land
pattern), which agree:
- a 15.4 × 20.5 mm body; the pad field's centre 7.7 mm above the body's bottom edge, the antenna keep-out from 7.7 mm
  above it to the top (until BRI-173 the field sat 0.75 mm lower: the figure's 5.05 mm, the antenna area's height, had
  been read as the top row's distance from the antenna end)
- 65 pads: 1–15 down the left, 16–30 along the bottom, 31–45 up the right, 46–60 right to left along the top, 61 the
  4.5 mm thermal pad (one copper square with the datasheet's nine 1.2 mm paste windows), 62–65 the corner pads
- 0.4 × 0.8 mm edge pads on a 0.85 mm pitch (11.9 mm between the end pads), the side columns 14 mm apart, 0.8 mm corners
- its GND pads (Table 3-1: 1, 2, 42, 43, 46–65) joined to pad 1, as the C3's

Pin names map to pads through the chip's profile (`catalog/mcu/esp32-s3-mini-1.json`): GPIO0 → 4, GPIO19/20 (USB) →
23/24, GPIO43/44 (UART0) → 39/40, 3V3 → 3, EN → 45, GND → 1.

**Placement** (`placeParts` in `src/codegen/circuit.ts`) is deterministic. Connectors go to their contract
edge and offset. The MCU goes near the board centre, its whole body reserved and its antenna turned away from USB-C.
The LDO goes between USB-C and the MCU. The sensor goes to the far edge, in the corner away from the MCU, to keep it
away from heat. The LED and its resistor go by the USB-C edge. Other passives go around the MCU. Each part takes the
free spot nearest its target, on a 0.5 mm grid, with a 1.5 mm gap to every other part and 0.5 mm to the board edge.
Part sizes come from pad bounding boxes measured in tscircuit 0.0.3042. A part with no room left is handed to
tscircuit's packer.

`usbcmidmount` is tscircuit's 16-pin mid-mount USB-C receptacle, used for TYPE-C-31-M-12. Its catalog pins are named
(`VBUS, GND, CC1, CC2, DP, DN`), but codegen never labels its pads. It addresses them directly (`USBC_PADS` in
`src/codegen/circuit.ts`), because the pin order isn't the pad order. `pin1`..`pin4` are the shell tabs. `pin5`..`pin16`
sit at the same x positions as the contact pads of KiCad's `USB_C_Receptacle_HRO_TYPE-C-31-M-12` footprint (KiCad 10
library, both top view), which name them, left to right:

| Pads | KiCad pads | Signal | Wired to |
|---|---|---|---|
| `pin5`, `pin16` | A1/B12, B1/A12 | GND | GND |
| `pin6`, `pin15` | A4/B9, B4/A9 | VBUS | charger VCC, or LDO VIN and EN when there is no charger |
| `pin8`, `pin14` | A5, B5 | CC1, CC2 | each to GND through 5.1 kΩ (C25905), so a C-to-C charger supplies 5 V |
| `pin10`, `pin12` | A6, B6 | D+ | ESP32-C3 GPIO19 (native USB), when the MCU lists GPIO18/19 and the contract doesn't use them |
| `pin9`, `pin11` | B7, A7 | D− | ESP32-C3 GPIO18 |
| `pin7`, `pin13` | B8, A8 | SBU2, SBU1 | not connected (not used by USB 2.0) |
| `pin1`..`pin4` | SH | shell | not connected |

The mapping relies on both footprints being top views with the pad row on the same side. tscircuit's footprint is
symmetric, so if it were mirrored, only D+ and D− would swap. Check D± in KiCad before ordering.

## Support parts

Codegen gives every board the passives it needs to work. Each one takes a contract part with the same LCSC number if
there is one, else codegen adds it to the board. Added parts appear in `bom.csv`, but not in the contract.
`boardParts()` lists both. Assignment order: LED, CC1, CC2, PROG, I2C pull-ups, bypass caps.

| Job | Part | LCSC |
|---|---|---|
| LED series resistor, cathode → GND | 1 kΩ 0402 `0402WGF1001TCE` | C11702 |
| USB-C CC1, CC2 → GND | 5.1 kΩ 0402 `0402WGF5101TCE` | C25905 |
| Charger PROG → GND (sets the charge current, about 1000 V / R ≈ 210 mA) | 4.7 kΩ 0402 `0402WGF4701TCE` | C25900 |
| I2C SDA, SCL pull-ups → 3V3 | 10 kΩ 0402 `0402WGF1002TCE` | C25744 |
| Charger input (VBUS), LDO input (VBAT, or VBUS without a charger) | 1 µF 0402 `CL05A105KA5NQNC` | C52923 |
| LDO output (3V3) | 10 µF 0603 `CL10A106KP8NNNC` | C19702 |

## Regulators and battery life

`src/contract/power.ts` estimates battery life as capacity ÷ (sum of battery-fed rail averages + every LDO's quiescent
current). It reads each LDO's quiescent current from the `iqUa` field of its catalog entry (typical µA). An LDO the
catalog doesn't know is assumed to draw 55 µA, like the AP2112K.

| LDO | LCSC | Package, pins | Iq (`iqUa`) | Dropout (`dropoutMv` at `dropoutAtMa`) | Max out | Notes |
|---|---|---|---|---|---|---|
| AP2112K-3.3TRG1 | C51118 | SOT-23-5: VIN, GND, EN, NC, VOUT | 55 µA | 400 mV at 600 mA (datasheet maximum) | 600 mA | EN tied to VIN |
| XC6206P332MR-G | C5446 (JLC basic, 530,418 in stock) | SOT-23-3 (`sot23`): GND, VOUT, VIN | 1 µA | 250 mV at 100 mA (typical) | 200 mA | 6 V max in |
| RT9080-33GJ5 | C841192 (JLC extended) | TSOT-23-5 (`sot23_5_dbv`, TI's DBV0005A land pattern): VIN, GND, EN, NC, VOUT | 2 µA (4 µA max) | 530 mV at 600 mA (datasheet maximum; 310 mV typical) | 600 mA | EN tied to VIN; the AP2112K's pins |

The power simulation (`src/tools/spice.ts`) models dropout as a resistance, `dropoutMv / dropoutAtMa`. For the XC6206
that's 2.5 Ω, so at a 180 mA peak it drops about 450 mV and has no headroom from a 3.7 V cell. That's a real limit of
this part, which the old AP2112K-only model hid.
- **When it applies:** with exactly one LDO in the design, the simulation uses that LDO's catalog numbers. Otherwise, or
  for an LDO the catalog doesn't know, it assumes the AP2112K-class worst case (400 mV at the rail's rating, 55 µA).
- **Source of the XC6206 figures:** the 250 mV at 100 mA typical figure is Torex's headline, as listed by Farnell/CPC.
  We couldn't fetch Torex's datasheet (HTTP 403) to get the maximum, and clone versions list other figures, e.g.
  240 mV at 50 mA (UMW).

The XC6206 is there for battery targets. A 500 mAh cell lasting 180 days allows about 116 µA in total, and the
AP2112K's 55 µA alone takes half of that (real run 7 failed its brief review on exactly this). The XC6206 pin order is
from KiCad 10's `XC6206PxxxMR` symbol (1 GND, 2 VO, 3 VI). Its 1 µA is the typical figure from the LCSC listing.
200 mA covers the ESP32-C3's BLE peaks, but not Wi-Fi transmit (up to about 350 mA); use the AP2112K if the design needs
Wi-Fi. A real-tool check on 30 Oct 2026: the logger with the XC6206 routes at every width from 45 to 70 mm.

The RT9080-33GJ5 is the battery choice now. The ESP32-C3-MINI-1 needs a supply that can deliver 0.5 A (module
datasheet v2.2, Table 6-2), which rules the XC6206 out, and the AP2112K's 55 µA costs most of a battery target. All
RT9080 figures are from Richtek's datasheet DS9080-09 (Dec 2024): 600 mA for VIN at least 2.3 V, current limit 610 mA
min, quiescent 2 µA typ and 4 µA max, at least 1 µF ceramic on each side (the board puts 10 µF on the output). Its
TSOT-23-5 pins match the AP2112K's, so it drops into the same footprint and nets. The logger on 500 mAh: about 225
days with the AP2112K, about 527 with the RT9080 (`estimatePower`). KiCad 10 has no RT9080 symbol, so its pins are
grounded by this catalog entry. **Check before a production run:** one LCSC page flagged it "not recommended for new
designs"; Richtek's product page gives no status.

We asked for the HT7333-A (SOT-89, about 4 µA, 250 mA), but couldn't confirm an LCSC number for it: the parts searches we
tried in October don't return it. C14289, a number we tried, turned out to be the HT7533-1, a 100 mA part. So the
HT7333-A isn't in the catalog.

## Power path

USB-C VBUS → charger (TP4054, C32574) VCC; charger BAT → VBAT → battery connector (JST S2B-PH-K, C173752) and the
LDO's VIN and EN; LDO VOUT → 3V3. Without a charger, VBUS feeds the LDO directly, as before. The ESP32-C3's EN has
Espressif's RC delay (module datasheet, peripheral schematics): 10 kΩ to 3V3 and 1 µF to GND, on its own net MCU_EN.

- **TP4054-42-SOT25R** (C32574): pins in the order `CHRG, GND, BAT, VCC,
  PROG`, as in KiCad's symbol for the pin-compatible LTC4054ES5-4.2. Not checked against TP4054's own datasheet (the
  LCSC PDF link only returns an HTML page). `CHRG` (open-drain charge status) is left unconnected.
- **S2B-PH-K-S(LF)(SN)** (C173752): through-hole, right angle, footprint `jst2_ph` (2 mm pitch).
  Pins `VBAT` (pad 1) and `GND` (pad 2). **JST-PH battery packs don't agree on polarity. Check the pack's wiring
  against pad 1 = + before plugging in.** Pin names can't contain `+` (tscircuit rejects `BAT+` as a pin label).
- **TS-1187A-B-A-B** (C318884, basic) tactile switch, role `button`, pins `A` and `B`. tscircuit's `pushbutton`
  footprint connects pads 1–2 and 3–4 internally, so `A` is pad 1 and `B` is pad 3, on opposite sides. Sequential
  labels would have put both wires on the same side and shorted the GPIO to GND. A pin assignment wires one side to its
  GPIO, and codegen ties the other side to GND. The `pushbutton` footprint is a 6 × 6 mm THT stand-in for the
  5.1 × 5.1 mm SMD switch.

The LCSC numbers were not re-checked against live stock during the event.

## Live stock and price

`searchParts(role)` in `src/tools/parts-search.ts` returns this catalog's entries for a role, enriched with live
`stock`, `priceUsd` (unit price at the least LCSC sells) and `inStock`, read from the part's own LCSC product page
(`https://www.lcsc.com/product-detail/<lcsc>.html`, one read a part, cached for the run; LCSC's terms say nothing
against it, lead-6's 6 Dec 2026 sweep). jlcsearch and JLCPCB's part pages are held: their terms forbid automated use
(src/tools/shop-terms.ts; the user's BRI-147 G3 decision, 7 Dec 2026), so nothing reads them and no figure in this
catalog comes from them. The agents only look up parts already in this catalog.

Any network error, non-2xx response or 5 s timeout gives `null`s instead of an error, so offline runs still work.
Successful lookups are cached for the process.

Checked on 30 Oct 2026: every part was in stock. `SHT40-AD1B-R2` used to be listed as `C2758054`, a number LCSC
does not have; the catalog uses `C2909890` (DFN-4 1.5×1.5). LCSC no longer lists C2909890 (catalog/lcsc-prices.json
notListed).

## Pin grounding

`groundParts` in `src/contract/grounding.ts` checks every contract part's pins, and every pin assignment, against
ground truth. It looks in this catalog first, then in KiCad 10's official symbol library (`/usr/share/kicad/symbols`
in the `kicad/kicad:10.0` image, read by `src/tools/kicad-symbols.ts` and cached in `out/.cache/kicad-symbols/`).
An MPN matches a KiCad symbol by exact name, by name prefix (`AP2112K-3.3` for `AP2112K-3.3TRG1`), by the `x` wildcard
(`SHT4x`), or by a `ki_keywords` entry (`SHT40`). Symbols that `extends` another symbol take that symbol's pins.

## Second sensor: SHTC3

`SHTC3-TR-2.5KS` (LCSC `C194656`) is the alternative to the SHT40, so a change request like "the SHT40 is out of
stock" has a catalog part to move to. Checked on 31 Oct 2026:
- LCSC C194656: SHTC3-TR-2.5KS, DFN-4-EP (2×2).
- Pins from the SHTC3 datasheet (version 4, December 2022), Table 7: 1 VDD, 2 SCL, 3 SDA, 4 VSS. The centre pad is
  internally connected to VSS. KiCad's `Sensor_Humidity:SHTC3` symbol uses the same four names (plus an NC pin).
- Firmware: `pins.h` defines `SENSOR_SHTC3` or `SENSOR_SHT40` from the contract's sensor part, and
  `templates/fw/src/main.cpp` compiles the matching driver. The SHTC3 driver uses address 0x70 (Table 8), wakeup
  0x3517, measure 0x7866 (T first, normal mode, no clock stretching, up to 12.1 ms), and sleep 0xB098 (0.3 µA typ.).
  A firmware built for the other sensor is a `sensor-mismatch` violation until it is rebuilt.
- Not checked on hardware: we have no SHTC3 on the bench.
