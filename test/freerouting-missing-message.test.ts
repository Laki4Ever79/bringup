// A board that fails to route on a machine whose Freerouting jar is missing says so first (lead-2, 9 Dec 2026: cad lost a
// heavy pass to "4 connection(s) left unconnected", the missing router said nowhere). BRINGUP_FREEROUTING=off, the
// intended no-Freerouting path, keeps the build's own message.
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { FREEROUTING_JAR, FREEROUTING_MISSING, leadWithMissingRouter } from "../src/tools/freerouting.ts"

const UNROUTED = new Error(`tscircuit build failed (exit 1):\nthe board failed to route: 4 connection(s) left unconnected\nFreerouting's layout: ${FREEROUTING_MISSING}`)
const withEnv = (value: string | undefined, f: () => void) => {
	const was = process.env.BRINGUP_FREEROUTING
	if (value === undefined) delete process.env.BRINGUP_FREEROUTING
	else process.env.BRINGUP_FREEROUTING = value
	try { f() } finally { if (was === undefined) delete process.env.BRINGUP_FREEROUTING; else process.env.BRINGUP_FREEROUTING = was }
}

test("the jar missing and the board unrouted: the message leads with the missing router, said once, the build's lines after", () => {
	const bare = mkdtempSync(join(tmpdir(), "bringup-nojar-"))
	withEnv(undefined, () => {
		const e = leadWithMissingRouter(bare, UNROUTED) as Error
		const lines = e.message.split("\n")
		assert.equal(lines[0], FREEROUTING_MISSING)
		assert.match(lines[0], /^this board needed Freerouting .*which isn't on this machine/)
		assert.ok(lines.includes("the board failed to route: 4 connection(s) left unconnected"))
		assert.equal(e.message.split(FREEROUTING_MISSING).length - 1, 1, "said once")
		const other = new Error("waiting on the contract: the parts list has no MCU yet")
		assert.equal(leadWithMissingRouter(bare, other), other, "not a routing failure: untouched")
	})
	withEnv("off", () => assert.equal(leadWithMissingRouter(bare, UNROUTED), UNROUTED, "switched off on purpose: the build's own message"))
	const withJar = mkdtempSync(join(tmpdir(), "bringup-jar-"))
	mkdirSync(join(withJar, "tools"), { recursive: true })
	writeFileSync(join(withJar, FREEROUTING_JAR), "")
	withEnv(undefined, () => assert.equal(leadWithMissingRouter(withJar, UNROUTED), UNROUTED, "the jar is there: unchanged"))
})
