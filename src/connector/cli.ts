// `login` and `logout`, one implementation for both front doors: a clone's `npm run bringup -- login` (src/main.ts)
// and an npm install's `npx bringup-mcp login` (bin/bringup-mcp.js). Public, in the engine: never imports
// src/dashboard or cloud/.
import { STUDIO } from "../brand/names.js"
import { login, logout, openInBrowser, readToken, STUDIO_URL, tokenPath } from "./login.ts"

// argv starts at the subcommand: ["login", "--url", "https://..."] or ["logout"]. Returns the exit code.
export async function connectorCli(argv: string[], say: { out: (m: string) => void; err: (m: string) => void } = { out: (m) => console.log(m), err: (m) => console.error(m) }): Promise<number> {
	// connect: listen for Studio's commands for this machine until Ctrl-C (people without an MCP client open).
	if (argv[0] === "connect") {
		const token = readToken()
		if (!token) {
			say.err(`bringup: not connected to ${STUDIO}: \`bringup login\` first`)
			return 1
		}
		const { runsRoot, startMachineListener } = await import("./machine.ts")
		const { startRunProcess } = await import("../runner/spawn-run.ts")
		const { bringupHome } = await import("../tools/env.ts")
		const live = new Set<{ kill(): void }>()
		const launch = (a: Parameters<typeof startRunProcess>[0]) => {
			const run = startRunProcess(a)
			live.add(run)
			void run.done.then(() => live.delete(run))
			return run
		}
		const l = startMachineListener({ url: token.url, token: token.token, account: token.account, home: bringupHome(), outRoot: runsRoot(), launch, log: say.err })
		if (!l) return 1
		say.out(`bringup: listening for ${STUDIO}'s commands for this machine (${token.account}); runs go to ${runsRoot()}. Ctrl-C stops.`)
		await new Promise<void>((done) => {
			for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => done())
		})
		for (const run of live) run.kill()
		await l.stop()
		return 0
	}
	if (argv[0] === "logout") {
		say.out(logout() ? `bringup: disconnected from ${STUDIO} (removed ${tokenPath()})` : `bringup: this machine wasn't connected to ${STUDIO}`)
		return 0
	}
	const at = argv.indexOf("--url")
	const url = at > 0 ? argv[at + 1] : STUDIO_URL
	if (!url) {
		say.err(`bringup: login needs ${STUDIO}'s address: --url <https://...> or BRINGUP_STUDIO_URL`)
		return 1
	}
	try {
		const { account } = await login(url, (u) => openInBrowser(u), { say: say.out })
		say.out(`bringup: this machine is connected to ${STUDIO}${account ? ` as ${account}` : ""}; runs stream there unless --offline (token in ${tokenPath()})`)
		return 0
	} catch (e) {
		say.err(`bringup: login failed: ${(e as Error).message}`)
		return 1
	}
}
