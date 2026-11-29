# Brief: desktop 3D printer

## What we want
A small FDM 3D printer for a desk: it prints PLA and PETG from G-code, homes itself on its limit switches, levels its
first layer from a probe, and is built from parts a hobbyist can buy or print. It plugs into the mains through one power
brick and takes its prints over USB-C.

## Must have
- **A build volume of about 180 × 180 × 180 mm** (X × Y × Z), on a frame that fits a desk, about **400 × 400 × 450 mm**.
- **Cartesian, with the bed moving in Y** (a "bed-slinger"): X on the gantry, Z on a lead screw. NEMA 17 motors, quiet
  drivers whose current is set in software, **0.05 mm repeatability** on every axis, travel moves of at least
  **150 mm/s**.
- **One hotend** with a 0.4 mm nozzle, heating to **260 °C**, and a **direct-drive extruder** on its own stepper.
- **A heated bed** on 24 V, reaching **90 °C**, with its thermistor.
- **Thermal-runaway protection on the hotend and the bed**: the firmware cuts a heater whose temperature stops following
  its power, and no build may turn it off.
- **Fans**: one cooling the hotend's heatsink whenever the hotend is hot, one cooling the printed part (speed set by the
  firmware).
- **Homes on limit switches** on X and Y, and on the probe in Z.
- **One 24 V mains brick**, sized with headroom for the bed, the hotend, every motor and the fans at once. **Nothing on
  the board runs on mains.**
- **Runs standard G-code on Marlin** on an **STM32F411**, configured from the board's pin map, and **one USB-C cable**
  to program it and send prints.

## Nice to have
- A filament runout sensor.
- A 3D-printed electronics box with a fan over the drivers.
