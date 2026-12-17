// The licence notices a built firmware folder carries (lead-6's licence audit, 1 Dec 2026). Bringup's own code is
// Apache-2.0, but the firmware it builds links other people's code, and whoever hands out the image owes its notices:
// - the Arduino core for ESP32 (arduino-esp32) is LGPL-2.1-or-later (its package.json): a recipient must be able to
//   relink, which the design's firmware source beside the image allows;
// - the Arduino core for STM32 is several licences by folder (its License.md): LGPL-2.1 (cores/arduino), BSD-3-Clause
//   (ST's HAL), Apache-2.0 (CMSIS), ST's Ultimate Liberty licence (the USB middleware, for ST devices only);
// - FluidNC (its LICENSE) and grblHAL (its COPYING) are GPL-3.0-or-later: an image built with either is GPL-3.0 as a
//   whole, and handing it out means giving the GPL text and the complete corresponding source;
// - the template libraries each have their own licence (templates/fw/LICENSES.md); the VL53L0X library's code from
//   ST's API asks that a binary reproduce ST's notice, so it is quoted here whenever a build uses it.
// Marlin (its LICENSE) is GPL-3.0-or-later like grblHAL, built on the Arduino core for STM32 (docs/printer.md gap 11).
import { gitArgs } from "../runner/git.ts"
import { PRODUCT } from "../brand/names.js"
import { execFileSync } from "node:child_process"

export type FirmwareStack = "esp32-arduino" | "stm32-arduino" | "arduino" | "fluidnc" | "grblhal" | "marlin"

export const GPL_TEXT_URL = "https://www.gnu.org/licenses/gpl-3.0.txt"
export const LGPL21_TEXT_URL = "https://www.gnu.org/licenses/old-licenses/lgpl-2.1.txt"

// ST's notice for the VL53L0X API code inside Pololu's library (its LICENSE.txt), reproduced as its terms ask.
export const ST_VL53L0X_NOTICE = `Pololu VL53L0X library: MIT, Copyright (c) 2017-2022 Pololu Corporation. Code in it derived from ST's VL53L0X API
(STSW-IMG005):
Copyright © 2016, STMicroelectronics International N.V. All rights reserved.
Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met: * Redistributions of source code must retain the above copyright notice, this list of
conditions and the following disclaimer. * Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation and/or other materials provided with the
distribution. * Neither the name of STMicroelectronics nor the names of its contributors may be used to endorse or
promote products derived from this software without specific prior written permission.
THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND
NON-INFRINGEMENT OF INTELLECTUAL PROPERTY RIGHTS ARE DISCLAIMED. IN NO EVENT SHALL STMICROELECTRONICS INTERNATIONAL N.V.
BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`

// The licence of each library a firmware template or the generated platformio.ini names (pinned there), by its
// PlatformIO id without the version. The same list as templates/fw/LICENSES.md (test/fw-licence.test.ts keeps them equal).
export const LIBRARY_LICENCES: Record<string, string> = {
	"h2zero/NimBLE-Arduino": "Apache-2.0",
	"knolleary/PubSubClient": "MIT",
	"nickjgniklu/ESP_TF": "MIT (PlatformIO registry)",
	"pololu/VL53L0X": "MIT, with BSD-3-Clause-style terms from ST for its VL53L0X API code (the notice below)",
	"stm32duino/STM32duino Low Power": "BSD-3-Clause (STMicroelectronics)",
	"stm32duino/STM32duino RTC": "BSD-3-Clause (STMicroelectronics)",
}
const libId = (dep: string) => dep.trim().replace(/@[^@/]*$/, "")

// The libraries a platformio.ini's lib_deps name (every env), as owner/name: a bare name ("EEPROM") is the core's own.
export function iniLibraries(ini: string): string[] {
	const out: string[] = []
	let inDeps = false
	for (const raw of ini.split("\n")) {
		const line = raw.replace(/;.*$/, "")
		const start = /^\s*lib_deps\s*=\s*(.*)$/.exec(line)
		if (start) { inDeps = true; if (start[1].trim()) out.push(start[1]); continue }
		if (inDeps && /^\s+\S/.test(line)) { out.push(line); continue }
		inDeps = false
	}
	return [...new Set(out.map(libId).filter((l) => l.includes("/") && !l.includes("${")))]
}
// The stack of a product firmware by its chip's architecture (src/mcu): the board's Arduino core.
export const stackOfArch = (arch: string | undefined): FirmwareStack => (arch === "esp32" ? "esp32-arduino" : arch === "stm32" ? "stm32-arduino" : "arduino")

// The source of a copyleft firmware the image was built from: its repository and the exact commit.
export interface FirmwareSource { url: string; commit: string | null }

// NOTICE for a built firmware folder: what the image contains, under which licence, and what passing it on requires.
export function firmwareNotice(stack: FirmwareStack, o: { libs?: string[]; source?: FirmwareSource } = {}): string {
	const libs = [...new Set((o.libs ?? []).map(libId))]
	const lines = [
		"NOTICE: the licences of the firmware in this folder",
		"",
		`Built by ${PRODUCT} for this design. ${PRODUCT}'s own files here (the generated sources and settings) are Apache-2.0;`,
		"the image also contains other people's code, under these licences. Whoever passes the image on owes these notices.",
		"",
	]
	if (stack === "fluidnc" || stack === "grblhal" || stack === "marlin") {
		const name = stack === "fluidnc" ? "FluidNC" : stack === "marlin" ? "Marlin" : "grblHAL (STM32F4xx driver)"
		const src = o.source
		lines.push(
			`- ${name}: GPL-3.0-or-later. The image is a work based on it and is GPL-3.0 as a whole. Passing it on means giving`,
			`  the GPL-3.0 text (${GPL_TEXT_URL}) and the complete corresponding source: ${name} at`,
			`  ${src ? `${src.url}${src.commit ? ` commit ${src.commit}` : " (the commit wasn't recorded)"}` : "its upstream repository"}, plus the files Bringup generated (in this folder)`,
			stack === "marlin"
				? "  and the build settings: generated/stm32f4.ini (Marlin's ini/stm32f4.ini with the bringup_printer environment\n  added) and generated/pins.h (Marlin's pins.h with that environment allowed for BLACKPILL_CUSTOM)."
				: "  and the build settings (platformio.ini / platformio.local.ini).",
		)
	}
	if (stack === "esp32-arduino" || stack === "fluidnc")
		lines.push(
			`- The Arduino core for ESP32 (arduino-esp32): LGPL-2.1-or-later (${LGPL21_TEXT_URL}). A recipient may relink the`,
			"  image against a changed core: the design's firmware source and build settings make that possible.",
			"- ESP-IDF (inside the core): Apache-2.0.",
		)
	if (stack === "stm32-arduino" || stack === "grblhal" || stack === "marlin")
		lines.push(
			stack === "grblhal"
				? "- ST's STM32F4 HAL and CMSIS (in grblHAL's driver): BSD-3-Clause and Apache-2.0 (each file's header)."
				: "- The Arduino core for STM32: LGPL-2.1 (cores/arduino), BSD-3-Clause (ST's HAL), Apache-2.0 (CMSIS), and ST's\n  Ultimate Liberty licence (the USB middleware, for use on ST devices); its License.md has the details.",
		)
	if (stack === "arduino") lines.push("- The board's Arduino core: its own licences (LGPL-2.1 for the Arduino API files is usual); see the core's licence file.")
	for (const l of libs) lines.push(`- Library ${l}: ${LIBRARY_LICENCES[l] ?? "its own licence (see its repository); not in Bringup's list yet"}.`)
	if (libs.includes("pololu/VL53L0X")) lines.push("", ST_VL53L0X_NOTICE)
	return lines.join("\n") + "\n"
}

// The header of a file Bringup generates for a GPL-3.0 firmware (grblHAL's board map, its plugin and settings; Marlin's
// configuration once it exists): ours under Apache-2.0, built only inside that firmware, so the result is GPL-3.0.
export function gplGeneratedHeader(firmware: "grblHAL" | "Marlin" | "FluidNC", comment: "//" | ";" | "#"): string {
	return [
		`${comment} Licence: this generated file is Apache-2.0 (Bringup). It builds only inside ${firmware}, which is GPL-3.0-or-later, so`,
		`${comment} firmware built with it is GPL-3.0 as a whole: passing that firmware on means giving the GPL-3.0 text and its complete`,
		`${comment} source (${firmware} at its commit, plus the files Bringup generated). See NOTICE beside the build.`,
	].join("\n")
}

// A generated file with that header after its first line: the first line stays "Generated by Bringup…", which is how
// the Firmware tab marks a generated file.
export function withGplHeader(text: string, firmware: "grblHAL" | "Marlin" | "FluidNC", comment: "//" | ";" | "#"): string {
	const i = text.indexOf("\n")
	return i < 0 ? `${text}\n${gplGeneratedHeader(firmware, comment)}\n` : `${text.slice(0, i + 1)}${gplGeneratedHeader(firmware, comment)}\n${text.slice(i + 1)}`
}

// Where a clone came from and the commit it's at (for a GPL build's NOTICE); null parts when git can't say.
export function cloneSource(dir: string): FirmwareSource | null {
	const git = (...a: string[]) => { try { return execFileSync("git", gitArgs(["-C", dir, ...a]), { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null } catch { return null } }
	const url = git("remote", "get-url", "origin")
	return url ? { url: url.replace(/\.git$/, ""), commit: git("rev-parse", "HEAD") } : null
}
