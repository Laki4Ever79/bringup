// A file served from a folder of the repo (docs/, docs/img/, examples/) by its path under that folder, only when it is
// that file itself: a regular file, inside the root, reached through no symbolic link below the root. A committed link
// (docs/x.md → backlog.md) would otherwise serve its target past every check made on the asked-for path (lead-6, 3 Dec
// 2026). The root itself may be reached through a link (a deploy folder): it is resolved first.
import { existsSync, realpathSync, statSync } from "node:fs"
import { dirname, join } from "node:path"

export function realFileUnder(root: string, ...parts: string[]): string | null {
	let realRoot: string
	try {
		realRoot = realpathSync(root)
	} catch {
		return null
	}
	const asked = join(realRoot, ...parts)
	if (asked !== realRoot && !asked.startsWith(realRoot.endsWith("/") ? realRoot : `${realRoot}/`)) return null
	try {
		if (!existsSync(asked) || realpathSync(asked) !== asked || !statSync(asked).isFile()) return null
	} catch {
		return null
	}
	return asked
}

// The repo checkout a server runs from. In the precompiled build (scripts/build-cloud.ts) the server's ../ is
// .build-cloud/, whose top-level entries (docs, examples, README.md, package.json…) are links back into the checkout by
// design: the checkout is where its package.json really is. In a source checkout, the folder itself.
export function checkoutRoot(dir: string): string {
	try {
		return dirname(realpathSync(join(dir, "package.json")))
	} catch {
		try {
			return realpathSync(dir)
		} catch {
			return dir
		}
	}
}
