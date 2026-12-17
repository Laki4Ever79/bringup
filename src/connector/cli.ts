// `connect`, `listen`, `login` and `logout`, one implementation for both front doors: a clone's `npm run bringup -- login` (src/main.ts)
// and an npm install's `npx bringup-mcp login` (bin/bringup-mcp.js). Public, in the engine: never imports
// src/dashboard or cloud/.
import { SITE_STUDIO, STUDIO } from "../brand/names.js"
import { login, logout, noBrowser, openInBrowser, readToken, revokeToken, STUDIO_URL, tokenPath } from "./login.ts"
import { hasDisplay, LoopbackTimeout, loopbackLogin } from "./loopback.ts"

// Where a browser can open here, the loopback link (no code to type or leak, loopback.ts); a person in a terminal
// without one types the device code on any device (login.ts). When the approve never comes back to this machine (a
// browser that blocks a public page from reaching it, LOOPBACK_WAIT_MS), the person at this terminal gets the code.
// No browser wanted here (BRINGUP_NO_BROWSER, BROWSER=true; login.ts noBrowser) takes the same path as no display: the code.
export async function linkHere(url: string, say: (m: string) => void, d: { display?: () => boolean; loopback?: typeof loopbackLogin; code?: typeof login } = {}): Promise<{ account: string; login?: string }> {
	if ((d.display ?? (() => hasDisplay() && !noBrowser()))()) {
		try {
			return await (d.loopback ?? loopbackLogin)(url, (u) => openInBrowser(u), { say })
		} catch (e) {
			if (!(e instanceof LoopbackTimeout)) throw e
			say(`bringup: ${e.message}; linking with a code to type instead.`)
		}
	}
	return (d.code ?? login)(url, (u) => openInBrowser(u), { say })
}
import { printableLines } from "./safe-text.ts"

// argv starts at the subcommand: ["login", "--url", "https://..."] or ["logout"]. Returns the exit code.
// confirm: asks the person a yes/no question on this terminal (tests answer it); none, or no terminal: only --yes says yes.
// ask/tty: `connect`'s questions (tests answer them); by default this terminal's.
interface Say { out: (m: string) => void; err: (m: string) => void; confirm?: (q: string) => Promise<boolean>; ask?: (q: string) => Promise<string>; tty?: boolean }
export async function connectorCli(argv: string[], raw: Say = { out: (m) => console.log(m), err: (m) => console.error(m), confirm: terminalConfirm }): Promise<number> {
	// Everything these commands print can carry Studio's text (the account, its errors, a plan made from its command, the
	// listener's log): printable characters only, line breaks kept (audit S36a).
	const say: Say = { ...raw, out: (m) => raw.out(printableLines(m)), err: (m) => raw.err(printableLines(m)) }
	// listen: take Studio's commands for this machine until Ctrl-C, no setup (people without an MCP client open).
	if (argv[0] === "listen") return listenHere(say)
	// connect: set up whatever is missing (login, the agents, the board tools; src/connector/connect.ts), then listen
	// as `listen` does. On a machine that is already set up it is 0.3.0's `connect`: straight to listening.
	if (argv[0] === "connect") {
		const { connectCommand } = await import("./connect.ts")
		const { realRunner } = await import("../setup/clients.ts")
		const { installDomain, installedDomains } = await import("../setup/domains.ts")
		const { bringupHome } = await import("../tools/env.ts")
		const { join } = await import("node:path")
		const ask = say.ask ?? terminalAsk
		return connectCommand(argv.slice(1), {
			say,
			defaultUrl: STUDIO_URL,
			readToken: () => readToken(),
			login: (url) => linkHere(url, say.out),
			tty: say.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY),
			ask,
			env: process.env,
			run: realRunner(process.env),
			boardInstalled: () => installedDomains().includes("board"),
			installBoard: async () => {
				const t = Date.now()
				const r = await installDomain("board")
				say.out(`board: ${r.note}${r.installed ? ` (${Math.round((Date.now() - t) / 1000)} s)` : ""}`)
				return true
			},
			listen: () => listenHere(say),
			choicesFile: join(bringupHome(), "connect-choices.json"),
		})
	}
	// What Studio may spend on this machine (spend.ts): `approve <plan id>` says yes to one real run Studio wants to
	// start here; `studio-runs [ask|allow|never] [--per-day <n>] [--asks-per-day <n>]` shows or sets the setting.
	if (argv[0] === "approve" || argv[0] === "studio-runs") {
		const { bringupHome } = await import("../tools/env.ts")
		const { approveHere, setSpend, spendSettings } = await import("./spend.ts")
		const { join } = await import("node:path")
		const file = join(bringupHome(), "studio-spend.json")
		if (argv[0] === "approve") {
			// The plan from this machine's own store (Studio only names it): its subject and cost, then the person's y/N.
			const id = argv[1] ?? ""
			const { planMode, planText, readRunPlan } = await import("../system/plan-gate.ts")
			const plan = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? readRunPlan(id) : null
			if (!plan) {
				say.err(`bringup: no plan ${id || "(none given)"} on this machine: approve the id ${STUDIO} shows beside its Start button`)
				return 1
			}
			say.out(planText(plan))
			const { plainLine } = await import("../system/plan-gate.ts")
			// The question names the plan's mode: a free draft's yes is never asked as a real run's, or the reverse (RR-M1).
			const free = planMode(plan) === "mock"
			const question = free ? `Start this free draft (scripted agents, no AI cost)? [y/N] ` : `Start "${plainLine(plan.title, 120)}"${plan.change ? " with the change above" : ""} from ${STUDIO} with a real model? [y/N] `
			const yes = argv.includes("--yes") || (say.confirm ? await say.confirm(question) : false)
			if (!yes) {
				say.err(`bringup: not approved (no terminal to ask on? add --yes after reading the plan above)`)
				return 1
			}
			approveHere(file, id)
			say.out(free ? `bringup: yes to free draft ${id} on this machine for the next hour: press Start again in ${STUDIO} (one start, no AI cost)` : `bringup: yes to plan ${id} on this machine for the next hour: press Start again in ${STUDIO} (one start; real-model runs cost your model provider)`)
			return 0
		}
		const mode = argv[1]
		const num = (flag: string) => { const i = argv.indexOf(flag); const n = i > 0 ? Number(argv[i + 1]) : NaN; return Number.isInteger(n) && n >= 0 ? n : undefined }
		if (mode !== undefined && !mode.startsWith("--") && !["ask", "allow", "never"].includes(mode)) {
			say.err("bringup: studio-runs takes ask, allow or never")
			return 1
		}
		const change: Partial<import("./spend.ts").SpendSettings> = { ...(mode === "ask" || mode === "allow" || mode === "never" ? { realRuns: mode } : {}), ...(num("--per-day") !== undefined ? { realPerDay: num("--per-day") } : {}), ...(num("--asks-per-day") !== undefined ? { asksPerDay: num("--asks-per-day") } : {}) }
		const s = Object.keys(change).length ? setSpend(file, change) : spendSettings(file)
		say.out(`bringup: real-model runs started from ${STUDIO}: ${s.realRuns === "ask" ? "only after your yes here (bringup approve <plan>)" : s.realRuns === "allow" ? "allowed" : "never"}, at most ${s.realPerDay} a day; questions (Ask) at most ${s.asksPerDay} a day, answered by this machine's model (${file}; without the file these are the defaults)`)
		return 0
	}
	// logout: Studio cancels this machine's token first, then the copy here is deleted, whether or not Studio answered.
	if (argv[0] === "logout") {
		const token = readToken()
		const cancelled = token ? await revokeToken(token) : false
		if (!logout()) {
			say.out(`bringup: this machine wasn't connected to ${STUDIO}`)
			return 0
		}
		say.out(cancelled ? `bringup: disconnected from ${STUDIO}: it no longer accepts this machine's token (removed ${tokenPath()})` : `bringup: removed ${tokenPath()}, but ${STUDIO} couldn't be reached to cancel the token: remove this machine on your ${STUDIO} account page to cancel it there`)
		return 0
	}
	const at = argv.indexOf("--url")
	const url = at > 0 ? argv[at + 1] : STUDIO_URL
	if (!url) {
		say.err(`bringup: login needs ${STUDIO}'s address: --url <https://...> or BRINGUP_STUDIO_URL`)
		return 1
	}
	try {
		const { account, login } = await linkHere(url, say.out)
		const { noticeIfLinkChanged } = await import("./link-notice.ts")
		const { bringupHome } = await import("../tools/env.ts")
		noticeIfLinkChanged(bringupHome(), { url: url.replace(/\/+$/, ""), account })
		say.out(`bringup: this machine is connected to ${STUDIO}${login || account ? ` as ${login || account}` : ""}; runs stream there unless --offline (token in ${tokenPath()})`)
		return 0
	} catch (e) {
		say.err(`bringup: login failed: ${(e as Error).message}`)
		return 1
	}
}

// Listens for Studio's commands for this machine until Ctrl-C (`listen`, and `connect` once set up). When an agent's
// MCP server (or another listener) already holds this machine's listener lock, the machine is already connected through
// it: say so and exit 0, rather than a second listener that would fail.
async function listenHere(say: Say): Promise<number> {
	const token = readToken()
	if (!token) {
		say.err(`bringup: not connected to ${STUDIO}: \`npx -y bringup-mcp login --url <Studio address>\` first`)
		return 1
	}
	const { aiState, listenerHolder, runsRoot, startMachineListener } = await import("./machine.ts")
	// Re-read ~/.bringup/.env on each poll (it only adds what isn't set): a key saved with `ai` while this runs is used.
	const { loadEnv } = await import("../env/load-env.ts")
	const { startRunProcess } = await import("../runner/spawn-run.ts")
	const { bringupHome } = await import("../tools/env.ts")
	const holder = listenerHolder(bringupHome())
	if (holder) {
		say.out(`bringup: this machine is already connected to ${STUDIO} through a running agent's Oposum server (process ${holder}): it takes ${STUDIO}'s commands while that agent is open. Nothing more to do here.`)
		return 0
	}
	const live = new Set<{ kill(): void }>()
	const launch = (a: Parameters<typeof startRunProcess>[0]) => {
		const run = startRunProcess(a)
		live.add(run)
		void run.done.then(() => live.delete(run))
		return run
	}
	// The simulation for Studio's page, on this machine (sim-cache.ts): its port goes to Studio with every poll.
	const { startLocalSim } = await import("./sim-cache.ts")
	const sim = process.env.BRINGUP_STUDIO_SIM === "off" ? null : await startLocalSim({ url: token.url, token: token.token, account: token.account, outRoot: runsRoot(), log: say.err })
	const l = startMachineListener({ url: token.url, token: token.token, account: token.account, home: bringupHome(), outRoot: runsRoot(), launch, log: say.err, simPort: sim?.port, ai: () => (loadEnv(), aiState()) })
	if (!l) {
		await sim?.close()
		return 1
	}
	// On the desktop, outside any agent, when this link is new here or its account changed (link-notice.ts).
	const { noticeIfLinkChanged } = await import("./link-notice.ts")
	noticeIfLinkChanged(bringupHome(), { url: token.url, account: token.account })
	say.out(`bringup: listening for ${STUDIO}'s commands for this machine (${token.account}); runs go to ${runsRoot()}. Ctrl-C stops.`)
	await new Promise<void>((done) => {
		for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => done())
	})
	for (const run of live) run.kill()
	await l.stop()
	await sim?.close()
	return 0
}

// A line typed on this terminal ("" without one).
async function terminalAsk(q: string): Promise<string> {
	if (!process.stdin.isTTY) return ""
	const { createInterface } = await import("node:readline/promises")
	const rl = createInterface({ input: process.stdin, output: process.stdout })
	try {
		return await rl.question(q)
	} finally {
		rl.close()
	}
}

// A y/N on this terminal; false without one (a background listener never blocks on a prompt).
async function terminalConfirm(q: string): Promise<boolean> {
	if (!process.stdin.isTTY) return false
	const { createInterface } = await import("node:readline/promises")
	const rl = createInterface({ input: process.stdin, output: process.stdout })
	try {
		return /^y(es)?$/i.test((await rl.question(q)).trim())
	} finally {
		rl.close()
	}
}
