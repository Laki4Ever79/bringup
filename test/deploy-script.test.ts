// cloud/deploy.sh (BRI-89, D1): the private repo's remote is found by its URL or named, never assumed to be "origin";
// a checkout whose remotes don't include the private repo is refused before anything is fetched or deployed.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { tempDir } from "./helpers.ts"

const script = resolve(import.meta.dirname, "../cloud/deploy.sh")
const repo = (remotes: Record<string, string>) => {
	const d = tempDir()
	const git = (...a: string[]) => spawnSync("git", a, { cwd: d, encoding: "utf8" })
	git("init", "-q")
	for (const [name, url] of Object.entries(remotes)) git("remote", "add", name, url)
	return d
}
const deploy = (cwd: string, args: string[] = [], env: Record<string, string> = {}) => spawnSync("bash", [script, ...args], { cwd, encoding: "utf8", env: { ...process.env, STUDIO_REMOTE: "", STUDIO_HOST: "no-such-host.invalid", ...env } })

test("deploy refuses a checkout whose only remote is the public repo, and a --remote that isn't the private repo", () => {
	const only = deploy(repo({ origin: "git@github.com:Laki4Ever79/bringup.git" }))
	assert.notEqual(only.status, 0)
	assert.match(only.stderr, /no git remote points at the private repo/)
	const named = deploy(repo({ origin: "git@github.com:Laki4Ever79/bringup.git", private: "git@github.com:Laki4Ever79/bringup-dev.git" }), ["--remote", "origin"])
	assert.notEqual(named.status, 0)
	assert.match(named.stderr, /remote origin .* isn't the private repo/)
	const missing = deploy(repo({ origin: "git@github.com:Laki4Ever79/bringup.git" }), [], { STUDIO_REMOTE: "nope" })
	assert.match(missing.stderr, /no git remote named nope/)
})

test("deploy never runs install scripts as root, and uploads into a fresh mktemp folder under /run", () => {
	const s = readFileSync(script, "utf8")
	assert.match(readFileSync(resolve(import.meta.dirname, "../cloud/deploy-remote.sh"), "utf8"), /npm ci --omit=dev --ignore-scripts/)
	assert.doesNotMatch(s, /\/tmp\/oposum-studio-/)
	assert.match(s, /mktemp -d \/run\/oposum-studio-deploy\.XXXXXXXX/)
	assert.ok(!/git fetch -q origin\b/.test(s), "never fetches origin by name")
})
