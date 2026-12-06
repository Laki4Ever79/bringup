// Settings that name a place on this machine (BRI-136, S50): taken only from the real environment (load-env.ts never
// sets them from a file) and only as absolute paths. A relative one would resolve against whatever folder a client
// started us in, so it is refused (said once on stderr) and the default is used.
import { isAbsolute } from "node:path"

export const PATH_SETTINGS = ["BRINGUP_STUDIO_TOKEN_FILE", "BRINGUP_HOME", "BRINGUP_OUT", "BRINGUP_RUN_PLANS", "BRINGUP_MODULES_DIR", "BRINGUP_SPEND_LEDGER"] as const
export type PathSetting = (typeof PATH_SETTINGS)[number]

const warned = new Set<string>()
// The setting's path when it is set and absolute; otherwise undefined (the caller's default).
export function envPath(name: PathSetting, env: NodeJS.ProcessEnv = process.env): string | undefined {
	const v = env[name]
	if (!v) return undefined
	if (isAbsolute(v)) return v
	if (!warned.has(name)) {
		warned.add(name)
		console.error(`bringup: ${name} is a relative path (${JSON.stringify(v.slice(0, 80))}); ignored, using the default. Give an absolute path.`)
	}
	return undefined
}
