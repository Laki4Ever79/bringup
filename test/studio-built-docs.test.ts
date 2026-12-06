// The precompiled Studio (npm run build:cloud) serves the Docs and the examples' stills from the real checkout. Its
// top-level entries (docs, examples, README.md…) are links into the checkout by design, so a check that refuses links
// below the root must start from the checkout, not from .build-cloud/ (98f299a0 refused every doc there, 3 Dec 2026;
// the source-tree tests passed). A link planted inside docs/ is still refused.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { tempDir } from "./helpers.ts"

const REPO = join(import.meta.dirname, "..")
const OUT = ".build-cloud-test"

test("the built Studio serves /docs, a doc, a guide picture and an example still; a planted docs link is refused", { timeout: 300_000 }, async () => {
	rmSync(join(REPO, OUT), { recursive: true, force: true })
	execFileSync(process.execPath, ["--import", "tsx", join(REPO, "scripts", "build-cloud.ts"), OUT], { cwd: REPO, stdio: "pipe" })
	const link = join(REPO, "docs", "zz-built-link.md")
	try {
		const built = (f: string) => import(pathToFileURL(join(REPO, OUT, f)).href)
		const { Store } = await built("cloud/store.js")
		const { serveStudio } = await built("cloud/server.js")
		const { ROBOTS } = await built("cloud/onboarding.js")
		const github = { authorizeUrl: (s: string) => `https://g.example/?state=${s}`, exchange: async () => ({ id: 7, login: "newbie" }) }
		const s = await serveStudio({ store: new Store(tempDir()), github, sessionSecret: "t", pollMs: 300, watchTickMs: 0 })
		try {
			const get = async (p: string) => (await fetch(`${s.url}${p}`, { redirect: "manual" })).status
			assert.equal(await get("/docs"), 200)
			assert.equal(await get("/docs/ai"), 200)
			assert.equal(await get("/docs/studio-guide"), 200)
			assert.equal(await get("/docs/img/studio-change.jpg"), 200)
			assert.equal(await get("/docs/img/studio-guide/editing.jpg"), 200)
			assert.equal(await get(`/robot-img/${ROBOTS[0].name}.png`), 200)
			assert.equal(await get("/docs/backlog"), 404)
			symlinkSync(join(REPO, "docs", "backlog.md"), link)
			assert.equal(await get("/docs/zz-built-link"), 404)
		} finally {
			await s.close()
		}
	} finally {
		rmSync(link, { force: true })
		rmSync(join(REPO, OUT), { recursive: true, force: true })
	}
})
