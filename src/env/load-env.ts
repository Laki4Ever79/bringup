// Model keys from a .env (BRI-136, S50). Never the working folder's: an AI client starts us in whatever project is
// open, and a .env there could relink this machine to another Studio account, move the spending limits, or preload
// code into every run. Read instead, in order, without overriding the real environment:
//   ~/.bringup/.env (the user's own), then the package root's .env only when it is a git checkout (a developer's).
// Even from those, never: the settings that name places or Studio (BRINGUP_* below, which come only from the real
// environment), Node's and the loader's variables, PATH/HOME, the model SDKs' base addresses and Mozaik Cloud's
// endpoint (where keys and runs would be sent).
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "dotenv"
import { PATH_SETTINGS } from "./paths.ts"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const NEVER_NAMES = new Set<string>([...PATH_SETTINGS, "BRINGUP_STUDIO_URL", "BRINGUP_DESKTOP_NOTICE", "BRINGUP_CLOUD_KEY", "MOZAIK_CLOUD_ENDPOINT", "MOZAIK_CREDENTIALS_FILE", "PATH", "HOME", "USERPROFILE", "APPDATA", "TMPDIR", "TEMP", "TMP", "SHELL", "BROWSER", "EDITOR", "VISUAL"])
const NEVER_FORMS = [/^NODE_/, /^npm_/i, /^LD_/, /^DYLD_/, /^XDG_/, /^PYTHON/, /^GIT_/, /_BASE_URL$/, /_API_BASE$/, /_BASE$/, /_ENDPOINT$/, /_HOST$/, /_PROXY$/i]

export const takenFromFile = (name: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !NEVER_NAMES.has(name) && !NEVER_FORMS.some((r) => r.test(name))

// The files read, in order (exported for the test).
export function envFiles(home = homedir(), root = ROOT): string[] {
	return [join(home, ".bringup", ".env"), ...(existsSync(join(root, ".git")) ? [join(root, ".env")] : [])]
}

export function loadEnv(env: NodeJS.ProcessEnv = process.env, files = envFiles()): string[] {
	const set: string[] = []
	for (const f of files) {
		let vars: Record<string, string>
		try { vars = parse(readFileSync(f)) } catch { continue }
		for (const [k, v] of Object.entries(vars)) if (env[k] === undefined && takenFromFile(k)) { env[k] = v; set.push(k) }
	}
	return set
}

loadEnv()
