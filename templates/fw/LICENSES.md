# Licences of the firmware templates' libraries and frameworks

Bringup's firmware templates are Apache-2.0. A built image also contains the code below, and each build folder gets a
`NOTICE` with the parts it uses (src/tools/fw-licence.ts writes it). PlatformIO fetches every library at build time;
none is vendored here. Read from each package's own licence file or the PlatformIO registry, 1 Dec 2026.

## Libraries (pinned in templates/*/platformio.ini or the generated platformio.ini)

| Library | Licence | Notes |
|---|---|---|
| h2zero/NimBLE-Arduino | Apache-2.0 | Its LICENSE and NOTICE |
| knolleary/PubSubClient | MIT | Its LICENSE.txt |
| nickjgniklu/ESP_TF | MIT (PlatformIO registry) | The edge-AI builds |
| pololu/VL53L0X | MIT, with ST's BSD-3-Clause-style terms for its VL53L0X API code | A binary must reproduce ST's notice: the build's NOTICE quotes it |
| stm32duino/STM32duino Low Power | BSD-3-Clause (STMicroelectronics) | STM32 builds |
| stm32duino/STM32duino RTC | BSD-3-Clause (STMicroelectronics) | STM32 builds |

None of them forbids commercial use.

## Frameworks and firmware

| Part | Licence | What handing out an image requires |
|---|---|---|
| Arduino core for ESP32 (arduino-esp32) | LGPL-2.1-or-later | The notices, and letting the recipient relink: the design's firmware source beside the image does that |
| ESP-IDF (inside the ESP32 core) | Apache-2.0 | The notices |
| Arduino core for STM32 | LGPL-2.1 (cores/arduino), BSD-3-Clause (ST HAL), Apache-2.0 (CMSIS), ST Ultimate Liberty (USB middleware, ST devices only) | The notices (its License.md) |
| FluidNC | GPL-3.0-or-later | The GPL-3.0 text and the complete source: FluidNC at the built commit, our config.yaml and build settings |
| grblHAL (STM32F4xx driver) | GPL-3.0-or-later | The same: grblHAL at its commit plus Bringup's generated files, which carry a header saying so |
| Marlin | GPL-3.0-or-later | The same, once Bringup builds Marlin from the contract (docs/printer.md gap 11) |

A new library in a template belongs in this table and in `LIBRARY_LICENCES` (src/tools/fw-licence.ts) before it
ships; test/fw-licence.test.ts fails on a pinned library missing from either.
