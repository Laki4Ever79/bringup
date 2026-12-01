// The environment every firmware build runs with (audit P6): the compiler maps the builder's home folder to "~" and the
// project folder to ".", so a built image (assert messages, __FILE__, debug info) never carries a path such as
// /home/<name>/… from the machine that built it. PlatformIO's packages live under the home folder (~/.platformio, or a
// tools folder inside a checkout there), so one map covers them too. PLATFORMIO_BUILD_FLAGS applies to every env of
// every project, so no platformio.ini has to remember it. Public, in the engine.
import { homedir } from "node:os"
import { resolve } from "node:path"

// The prefix maps for a project folder. "file" (GCC 8 and later: __FILE__, assert texts and debug info) or "debug"
// (debug info only, for an older GCC such as the 7.2 ARM toolchain grblHAL's STM32 build pins, which refuses
// -ffile-prefix-map). A path with whitespace can't go in a flags variable unquoted, so it's left out.
export type PrefixMap = "file" | "debug"
export function prefixMapFlags(fwDir: string, home = homedir(), kind: PrefixMap = "file"): string {
	const maps: string[] = []
	// The more specific map last: GCC uses the last one that matches.
	for (const [from, to] of [[home, "~"], [resolve(fwDir), "."]] as const) if (from && !/\s/.test(from)) maps.push(`-f${kind}-prefix-map=${from}=${to}`)
	return maps.join(" ")
}
// A build that failed only because its GCC predates -ffile-prefix-map: build again with "debug".
export const olderGcc = (output: string): boolean => /unrecognized command[- ]line option '-ffile-prefix-map/.test(output)

// process.env (or base) with PLATFORMIO_BUILD_FLAGS = the prefix maps, then any flags already set, then `extra`.
export function pioBuildEnv(fwDir: string, extra = "", base: Record<string, string | undefined> = process.env, home = homedir(), kind: PrefixMap = "file"): Record<string, string> {
	const flags = [prefixMapFlags(fwDir, home, kind), base.PLATFORMIO_BUILD_FLAGS, extra].filter((f) => f && f.trim()).join(" ")
	const env: Record<string, string> = {}
	for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v
	return { ...env, PLATFORMIO_BUILD_FLAGS: flags }
}
