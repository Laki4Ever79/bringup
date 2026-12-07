// Pins the Node release the one-line installers download (BRI-140, lead-6's N2): the newest Node 22 and the SHA-256 of
// each build they fetch, written to cloud/node-pin.json. Run at release time (`npx tsx scripts/pin-node.ts`), commit
// the file, deploy: the installers then check each download against this pinned value, not against a list fetched from
// the same server. One free request to nodejs.org, nothing else.
import { writeFileSync } from "node:fs"

export const PINNED_BUILDS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win-x64", "win-arm64"] as const

export function pinFromShasums(text: string): { version: string; sha256: Record<string, string> } {
	const version = /node-v(22\.\d+\.\d+)-/.exec(text)?.[1]
	if (!version) throw new Error("no Node 22 release in the list")
	const sha256: Record<string, string> = {}
	for (const b of PINNED_BUILDS) {
		const file = `node-v${version}-${b}.${b.startsWith("win-") ? "zip" : "tar.gz"}`
		const line = text.split("\n").find((l) => l.endsWith(`  ${file}`))
		const sum = line?.split("  ")[0]
		if (!sum || !/^[0-9a-f]{64}$/.test(sum)) throw new Error(`no checksum for ${file}`)
		sha256[b] = sum
	}
	return { version, sha256 }
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const r = await fetch("https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt")
	if (!r.ok) throw new Error(`nodejs.org answered ${r.status}`)
	const pin = pinFromShasums(await r.text())
	writeFileSync(new URL("../cloud/node-pin.json", import.meta.url), `${JSON.stringify(pin, null, "\t")}\n`)
	console.log(`pinned Node ${pin.version} (${Object.keys(pin.sha256).length} builds) in cloud/node-pin.json`)
}
