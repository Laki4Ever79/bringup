# A desktop 3D printer, one-shot (step 0: what's missing)

The goal (the user, 28 Nov 2026): "add to backlog that I want 3D printer designed as well and we should put it on the
homegpage". The brief is `briefs/printer.md`: a ~180 mm cube bed-slinger, one hotend, a 24 V heated bed, thermal-runaway
protection, Marlin on an STM32F411, one 24 V brick, one USB-C cable. As with the CNC (docs/cnc.md), the finish line is a
one-shot by the real agents; the scripted design is the pipeline's test, and every piece of knowledge it hand-writes is a
gap the agents lack.

## Where it stands (2 Dec 2026)

Built: the contract fields and the router (gaps 1-2: `cnc` with `process: "print"`), the scripted printer for the mock
(gap 3), belts and pulleys (gap 4), the power (a 280 W GST280A24 brick on a Mini-Fit header, a 150 W bed), and the
printer's checks (gap 9, `src/cnc/print-checks.ts`, this change). Open, with owners:

- lead-4: the heater MOSFETs, thermistor inputs, fans, the extruder's wiring and the bed's copper (gaps 5-8 and 10). The
  checks find the heaters' parts by role: `heater-hotend`, `heater-bed` (a logic-level N-MOSFET each) and
  `bed-power-plug` (`PRINTER_ROLES` in src/cnc/print-checks.ts). Until they exist the printer mock shows three
  print-heater violations naming those roles.
- Firmware (gap 11): done (cad, 3 Dec 2026). Marlin 2.1.3 (`npx bringup-mcp setup marlin`, a shallow clone at the
  tag) builds for the F411 as BOARD_BLACKPILL_CUSTOM with a generated pins file, in environment `bringup_printer`
  (blackpill_f411ce; the stepper ISR on TIM9, the temperatures on TIM10, the drivers' serial on TIM11, as the F411 has
  no TIM6/7/14; M500 in the last flash sector). First build, the printer mock's contract with lead-4's heater and fan
  pins: RAM 19.1%, flash 18.4% (96,688 of 524,288 bytes), 34 s with the STM32 platform already installed. Its
  Configuration.h writes THERMAL_PROTECTION_HOTENDS and THERMAL_PROTECTION_BED from `cnc.safety.thermalRunaway`, and
  EXTRUDER_AUTO_FAN_TEMPERATURE from `cnc.safety.hotendFanOnAboveC`. Licence (audit item L1): a Marlin binary we serve needs its source alongside, so the
  gallery pack keeps `firmwareBinaries: false` for the printer.
- cad: the simulation and the frame (gaps 12-13).
- The gallery card and the home page (gap 14), after the simulated print.

## Decisions, with their reasons

- **Bed-slinger (Cartesian, the bed moving in Y), not CoreXY.** Each axis has its own motor, as in the CNC's `cnc` field:
  the axis model, the drivers in axis order, the limit and homing logic, steps per mm and the Renode toolpath (one STEP
  pin per axis) carry over unchanged. CoreXY couples X and Y (A = X + Y, B = X − Y), which needs a new kinematics model,
  its own checks and a toolpath that un-mixes the motors. At 180 mm a bed-slinger is the common, well-proven layout (the
  moving bed's mass limits Y's acceleration: a check, below). CoreXY can follow as a variant once this one settles.
- **Marlin, not Klipper or RepRapFirmware.** Marlin runs on one MCU, which keeps the brief's one board and one USB-C
  cable. It drives TMC2209s over UART, and has thermal-runaway protection built in (THERMAL_PROTECTION_HOTENDS/BED, on
  by default), so the configuration generated from the contract can require it and a check can prove it. Klipper plans
  motion on a Linux host (a Raspberry Pi and Python), with the MCU as a step server: that's a second computer and a host
  config, a different product. RepRapFirmware targets Duet-class MCUs (SAME5x/SAME70, LPC17xx), which Oposum has no
  profile for. Marlin is GPLv3, so it's cloned into the gitignored tools/ only, never vendored, and the clone is asked for
  first. It also reuses the CNC's firmware path: a configuration generated from the pin map (Configuration.h and pins
  like grblHAL's map.h), the machinefw build kind, and a Renode run.
- **A 24 V bed, nothing on mains.** A 180 × 180 mm bed at 24 V: 150 W, 6.25 A (the biggest desktop brick sets it; see the Log, 30 Nov).
  That needs a MOSFET, copper and a connector sized for it, but no mains wiring or SSR on a hobbyist's board. A mains bed
  is out of scope, and the check refuses one.
- **A thermal cutoff on the bed (the user's decision, 4 Dec 2026; this page said "no thermal fuse, by choice" before).**
  The firmware's thermal-runaway protection and the MCU's heater enable (PS_ON) can't stop a bed whose MOSFET failed
  short if the firmware itself is gone, so the bed carries a one-shot thermal cutoff (TCO): off the board, bonded to the
  bed's underside, in series with the e-stop button's normally-closed loop (not a bed lead: the loop carries milliamps,
  where an AC-rated TCO breaking the bed's 6 A of DC can arc and stay shut; lead-2, 4 Dec 2026), so an overheated bed
  opens the heaters' and the motors' supply even if the bed's MOSFET failed short. Its trip temperature is picked from the bed's top temperature plus a
  margin (no catalog TCO in range: the printer's check refuses the design), and it is a line in the parts list with that
  wiring note. On the board, a one-time 10 A fuse sits between the heaters' switched supply and the bed's plug (Littelfuse
  0451010.MRL, rated 125 V DC: it breaks a shorted bed's current).
- **Safety review fixes (lead-6, 4 Dec 2026, BRI-118).** The heater and spindle gate drivers' inputs are pulled down (no
  heater on while the MCU is in reset, its bootloader or being flashed); the MCU opens the heaters' supply on kill (an
  AO3400A in the heaters' supply switch's gate loop on HEAT_EN, its source on ground, with a second AO3400A stacked above it
  whose gate comes from the e-stop-switched motor rail, so the e-stop still opens the heaters' supply and no gate sees more
  than its 12 V, P6; Marlin's PSU_CONTROL); each thermistor gets its own
  Marlin type (a 100k B3950 is type 11) and an unknown sensor is refused; the heaters' top temperatures are bounded
  (hotend 150-300 °C, bed 40-120 °C); the hotend's plug is checked against its current rating.
- **What the e-stop path now relies on (lead-6's re-read, 4 Dec 2026).** The button's hardware hold on the heaters goes
  through the motors' switch Q2: with Q2 failed short only the firmware path is left (ESTOP_TRIP to Marlin's kill, Q8
  off). The heaters' switch opens once VMOT_SW has decayed, which with idle drivers and no bleed resistor may take about a
  second (an estimate); the firmware path is immediate. **Build note:** the e-stop loop runs out to the bed's thermal
  cutoff, and a loop wire shorted to the frame bypasses both the cutoff and the button without a sign: route it away from
  the frame and its moving parts, and before the first heat-up test the button and the loop (heaters' supply off when
  pressed).
- **The STM32F411 (catalog/mcu/stm32f411ceu6.json), the CNC's MCU.** A printer needs about 22 GPIOs: 4 × STEP/DIR, the
  drivers' enable and UART, 3 limits/probe, 2 heater PWMs, 2 thermistor ADCs, 2 fans, the LED, and the runout sensor. The
  F411's 48-pin package has enough, and its Renode path (the STM32F412 model) is proven. Fallback: the STM32F446RET6 (64
  pins). Marlin has no F411 board env: Bringup adds its own (`bringup_printer`, above).

## What the CNC kind already gives (reused, not rebuilt)

| Piece | Where |
|---|---|
| Steppers (17HS15-1504S1), TMC2209 drivers over one UART, their wiring and sense resistors | catalog, src/cnc/board.ts, wiring-auto.ts |
| Limit-switch plugs, homing ends, the drivers' enable gate | src/cnc/wiring-auto.ts, signal-ends.ts |
| Lead screw (Z), rails, the brick's power tree (24 V → 5 V → 3.3 V) | catalog/mechanics.json, src/contract/power-auto.ts |
| Fixed wiring and plugs added in code; missing parts named by role | src/cnc/wiring-auto.ts, checks.ts |
| The machine's own firmware as a build kind; firmware signals from the machine's motors | src/tools/machine-fw.ts, src/cnc/signals.ts |
| Renode simulation with a toolpath (grblHAL's MPos) | src/tools/cnc-sim.ts (bringup-cad's toolpath) |
| The design-kind budget (40 revisions), the build grace, per-kind estimates | src/contract/design-kind.ts, src/runner/run-time.ts |
| Setup packs pulled only for that kind of design | src/setup/domains.ts (grblhal, fluidnc) |

## The gaps, in pipeline order

| # | Gap | Where | Kind |
|---|---|---|---|
| 1 | Contract fields: `printTargets` (architect: build volume, nozzle, max hotend and bed temperatures, materials, travel speed, repeatability) and `printer` (mechanics: X/Y/Z axes as the CNC's plus the extruder, the hotend, the bed, the fans, the brick, firmware "marlin"). Decide whether `printer` reuses `cnc`'s axis shape (likely: axes x/y/z with motors, screws or belts, homing) | src/contract/types.ts, a shape module, owners | contract |
| 2 | The architect can't say "printer": the prompt, the brief router (scriptedDesignFor, briefKind "printer", designKind), a printer's requirements peripherals | src/agents/roles.ts, design-kind.ts | agents |
| 3 | No scripted printer design for the mock | src/inference/scripts.ts | pipeline test |
| 4 | Belts and pulleys: GT2 6 mm belt and 20-tooth pulleys for X and Y (steps per mm from the pulley, not a screw), idlers | catalog/mechanics.json | catalog |
| 5 | Heaters: a 24 V 40 W hotend cartridge, a 24 V ~180 × 180 mm bed (watts and resistance sourced), each switched by a logic-level MOSFET sized to its current (the bed's 6.25 A: 150 W at 24 V), with a gate resistor and a pull-down | catalog/parts.json, board generator | catalog, board |
| 6 | Thermistors: 100 kΩ NTC (B 3950) for the hotend and the bed, each on an ADC pin through a 4.7 kΩ pull-up and an RC filter, with its plug | catalog, board generator | catalog, board |
| 7 | Fans: a 24 V hotend fan (on whenever the hotend is above 50 °C, a firmware setting) and a part-cooling fan on PWM, each through a small MOSFET with a flyback diode | catalog, board generator | catalog, board |
| 8 | The extruder: a fourth stepper and driver (E), its steps per mm from the gear ratio, and the direct-drive mount as a printed part | catalog, src/cnc/board.ts (cncMotors gains E) | catalog, board |
| 9 | Checks a printer needs: thermal-runaway enabled in the generated config (refuse a build without it); each heater's MOSFET RDS(on)·I² and the bed's copper and connector against its current; the brick's budget (bed + hotend + motors + fans); heat-up time against the bed's watts (an estimate, labelled); the bed's mass against Y's acceleration and torque; a mains bed refused; thermistor ADC range at 260 °C; the hotend fan tied to the hotend's temperature | src/cnc/checks.ts or src/printer/checks.ts | checks |
| 10 | Wide copper for the bed (6.25 A) and the 24 V input: the CNC's VMOT case, reused | src/codegen/circuit.ts (bringup-board) | board (reuse) |
| 11 | Firmware: Marlin's Configuration.h and pins file generated from the contract (pins, steps per mm, TMC2209 currents and addresses, thermistor type 1, PID defaults, thermal protection on, homing, the probe, bed size), built by the machinefw kind; a `marlin` setup pack (clone pinned by commit, asked first: GPLv3, into tools/) | src/printer/marlin.ts, src/tools/machine-fw.ts, src/setup/domains.ts | firmware |
| 12 | Simulation: Marlin in Renode (the STM32F412 model, as for grblHAL), a short G-code print (a skirt and a square), the thermistor ADC fed a heating curve, and a thermal-runaway test: hold the ADC flat while the heater is on, and Marlin must halt (the CNC's stall-stop test, reused). The path drawn like the CNC's toolpath | src/tools/printer-sim.ts | sim |
| 13 | A frame and bed as printed and bought parts (2020 extrusion, the bed carriage, the X gantry, the extruder mount), and a picture | py/parts, the arm's printed-part path | CAD |
| 14 | A gallery card and a place on the home page next to the rover, the arm and the CNC (the user's ask) | Studio gallery (bringup-lead-5) | example |

## Order

1. Done: the contract fields and the router (gaps 1-2), the scripted design and its first mocks (gap 3), belts (gap 4),
   the brick and the 150 W bed.
2. Done: the checks (gap 9).
3. Now, lead-4: the board's heater switches, thermistors, fans, the extruder's wiring and the bed's copper (gaps 5-8,
   10), until the printer mock clears the role-based checks.
4. Then the firmware (gap 11, after the user's yes to clone Marlin), and cad's simulation and frame (gaps 12-13).
5. The gallery card and the home page (gap 14) after the simulated print.
6. The agents' prompts last, then real runs only with the user's own yes.

## Log

Each failure on the way, with its general fix.

- 29 Nov: step 0. The brief and this list. The mock designs the logger for `briefs/printer.md` (scriptedDesignFor has no
  printer; briefKind says "board").
- 29 Nov: gap 1 (fields), option b (lead-2): one stepper-machine path. The `cnc` field holds a mill or a printer
  (`process: "mill" | "print"`; a missing process is a mill, so old contracts load), the tool a typed union (a spindle
  and an e-stop, or a hotend, a bed, an extruder and fans), firmware `marlin` for a printer; `cncTargets` likewise (a
  cut, or a nozzle, temperatures, materials and print speed). An axis is driven by a lead screw or a belt (pitch × pulley
  teeth gives its travel per turn). Every mill-only check tests `process`: the spindle's chips, volts, watts, catalog
  entry and stall stop, the cutting force, the spindle terminal plug, grblHAL's spindle settings. The brick's budget
  counts the spindle, or the hotend and bed together. The shape refuses a bed above 48 V ("nothing on mains") and a
  printer not on Marlin; designKind and briefKind know "printer". The prompt calls the field a stepper machine. Test:
  a printer gets no spindle findings, a mill none about heaters (test/machine-process.test.ts).
- 29 Nov: gaps 2 and 3. A "3D printer" brief routes to the scripted printer (PRINTER_DESIGN: the CNC's board without its
  spindle chain, the four drivers taking X, Y, Z and the extruder in order; PRINTER_MACHINE as process "print", belts on
  X and Y; PRINT_TARGETS), through the architect's fields, its targets, the parts and the mechanics engineer's machine.
  First `--no-hardware` printer mock (106 s, no agent halted): UNSETTLED r12, 4 violations. Lessons → fixes:
  - "one full step moves the X/Y axis 0.200 mm, coarser than the 0.05 mm repeatability": that rule is a mill's (a
    cutter loads the axis); a printer's axes carry no cutting load and position on microsteps, so a print axis is judged
    by its microstep (gated by process);
  - the Z screw was 200 mm for 180 mm of travel: the scripted design takes the catalog's 300 mm one;
  - the brick: the catalog's only 24 V brick is 160 W; the heaters alone need 220 W (306 W with the motors, logic and
    1.25× headroom). Open: a sourced 24 V brick of at least 12.8 A in catalog/mechanics.json.
  - **30 Nov, fixed:** no desktop brick that big exists: Mean Well's GST line stops at 280 W (GST280A24-C6P, 24 V
    11.67 A, ±3 %, from its spec sheet). Bigger 24 V supplies (RSP-320, HEP-320) are open-frame or chassis units that need
    mains wiring, which a kit shouldn't ask for. So the bed is 150 W instead of 180 W (0.46 W/cm², more than a Prusa
    MK3's ~0.36), and the budget fits: (21 W motors + 190 W heaters + 5 W logic) × 1.25 ≈ 270 W of 280 W (estimate:
    motors at their run current). The brick's C6P plug is a Mini-Fit 2x3 (pins 1-3 +V, 4-6 −V), and a 5.5 mm barrel jack
    can't carry 11.67 A (the CNC's DC-091-A250 is rated 8 A). So the printer's J2 is a DLL-5566-6A Mini-Fit header
    (C22365701, 9 A per contact, JLCPCB's footprint in catalog/footprints/dll5566-6a.json). Bricks now match by
    `mates` as well as by barrel `plugMm`. Check the plug's polarity against pin 1 at bring-up.
- 2 Dec: gap 9, the checks (src/cnc/print-checks.ts, run only for `process: "print"`; the mill's checks and counts are
  unchanged). Thermal runaway required on both heaters and the hotend fan on at 50 °C or lower (51-60 °C a warning), both
  in a new `cnc.safety` field ({thermalRunaway: {hotend, bed}, hotendFanOnAboveC}), which Marlin's configuration will be
  written from. Each heater's switch by role (`heater-hotend`, `heater-bed`): its catalog current (≤ 70 %), its RDS(on)
  specified at the gate drive (the MCU's 3.3 V, or 5 V behind a `heater-gate-driver`), and its junction, 40 °C +
  I²·RDS(on)·1.5·RthJA ≤ 110 °C from the catalog's rthJaCW (estimate; per-package bounds only when the catalog has no
  RthJA); a `heater-gate-driver` counts for a switch only when its output reaches that switch's gate net. The bed's
  plug (`bed-power-plug`) per contact: the catalog's ratedAPerContact times min(its pins on the bed's supply rail, its
  pins on the `heater-bed` MOSFET's drain net), as the bed is low-side switched (one pair assumed when either net can't
  be traced). The brick's budget now counts the extruder's motor and the fans
  (2 W + 3.6 W, estimates): 279 W of 280. The bed's heat-up (lumped, a warning over 10 min: 153 s for the scripted 150 W
  bed); the moving bed against Y's motor through its pulley at 1000 mm/s² by default (`axes[].accelMmS2` sets it; the
  generic axis check no longer adds the mill's 3 kg gantry to a printer's Y); the thermistors' counts per °C (3.12 at
  260 °C for a 100 kΩ B3950 on 4.7 kΩ: a violation under 1, a warning under 3; a PT1000 or thermocouple isn't modelled).
  Warnings wake nobody. The bed's watts agree on 150 W everywhere (the test printer said 180). For lead-4: the AO4468 fails
  as the bed's switch (6.25 A over 5.95 A, and ~141 °C junction), and passes for the hotend only behind a 5 V gate driver.
  Note for gap 10 (lead-4): the bed's copper is the board's own track-width check, sized for 6.25 A, not this change's.
- 4 Dec (BRI-141 phase 2b): the hotend's 40 W came from the design table, not from the brief. `cnc.hotend.watts` is now
  the most the hotend may draw (the brick and the MOSFET are sized for it); the parts list takes the cheapest hotend
  meeting the volts and top temperature, so the E3D V6 (30 W, $69.13 listed) instead of the Revo Six (40 W, $116.92),
  its why saying "slower heat-up than 40 W". A design that states `heatUpS` (seconds to the print temperature) or
  `flowMm3S` gets a floor from `hotendMinWatts` (an estimate: ~12 J/K, ~8 W loss, ~0.4 W per mm³/s), e.g. 215 °C in
  90 s needs ≥ 34 W, so the Revo.
- 4 Dec (BRI-141 phase 2b, the user's "Offer both"): `cnc.input.kind` is `"dc-brick"` (the default, no mains wiring)
  or `"enclosed-psu"`: Mean Well's LRS-350-24 (24 V 14.6 A, ±1.0 %, 215 x 115 x 30 mm, a 115/230 VAC switch; its spec
  of 2025-09-12) on the board's KF301-5.0-2P screw terminal (17 A), with a fused, switched IEC C14 inlet, two T4A fuses
  and two earth ring lugs in the parts list and the guide's mains steps, MAINS_SAFETY on its line. The cost check holds
  it (supply-choice, to the mechanics agent) unless the brief names mains wiring or the cheapest build, or a budget
  needs the saving. Listed 4 Dec: the supply $20.33 at LCSC against the brick's $102.64; the inlet and the M4 earth lug
  have no readable listing yet, so the saving isn't computed (and over-budget can't offer it) until they do. The KF301's
  hole and pad sizes are an estimate (check the drawing before ordering); it routed once on 4 Dec: the CNC fixture with
  J2 a KF301 at 82 x 67 mm, 4 layers, DRC 0 errors 0 unconnected (1721 s). A design whose input isn't the screw terminal
  gets supply-terminal (to the parts agent, which the scripted one answers by swapping J2).
