// `npx -y bringup-mcp connect [--url <studio>]`: the one command that sets up what's missing on this machine, then
// keeps it listening for Studio's commands (as 0.3.0's `connect` did). Three steps, each skipped when already done:
//   1. login: the device-code pairing (the browser approve click stays: it is the security step), unless a token for the
//      same Studio is already here;
//   2. agents: Oposum in the person's MCP clients (Claude Code, Cursor, VS Code, Windsurf, Claude Desktop, Codex CLI,
//      Gemini CLI), only those installed and missing it, asked once;
//   3. board tools: the same install as `setup board` (~1 GB, about half a minute), asked once.
// On a machine where nothing is missing it goes straight to listening, with no prompt and no extra output.
// Flags: --yes (all detected clients, and the tools), --clients=a,b (exactly those), --no-tools, --no-listen (stop
// after setup: scripts and tests). With no terminal and no flag: no agent is changed (what would be added is said, with
// the flag that adds it), no download (its command said); login and listening go ahead.
//
// Everything outside (login, the client CLIs, the tools install, the listener) comes in through ConnectDeps, so tests
// run it with fakes. Public, in the engine: never imports src/dashboard or cloud/.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { STUDIO } from "../brand/names.js"
import { addClient, addCliClient, CLIENT_NAMES, CLIENTS, type Client, detectClients, hasBringup, isCliClient, type Runner } from "../setup/clients.ts"
import type { StudioToken } from "./login.ts"

export interface ConnectDeps {
	say: { out: (m: string) => void; err: (m: string) => void }
	// The default Studio address (STUDIO_URL as `login` has it), used without --url.
	defaultUrl: string | null
	readToken: () => StudioToken | null
	login: (url: string) => Promise<{ account: string; login?: string }>
	// Whether there is a person at a terminal to ask; ask returns the line they typed.
	tty: boolean
	ask: (q: string) => Promise<string>
	env: NodeJS.ProcessEnv
	platform?: NodeJS.Platform
	run: Runner
	// Detection override (tests); by default PATH and config folders (src/setup/clients.ts detectClients).
	detect?: () => Client[]
	boardInstalled: () => boolean
	installBoard: () => Promise<boolean>
	// The listener (today's `listen`): resolves to its exit code when it stops.
	listen: () => Promise<number>
	// Where a "no" is remembered (connect-choices.json in the tools home), so later starts don't ask again; none: nothing
	// is remembered.
	choicesFile?: string
}

// What the person said no to, remembered so `connect` doesn't ask again on every start: the board tools, the agents
// they deselected at the prompt, and agents whose config has comments (the entry to add by hand was printed once).
// Only an explicit answer at a terminal is recorded (and a printed hand-add, which is shown once). --yes clears it all,
// --clients= the agents it names; board tools that got installed (setup board) clear their "no".
export interface ConnectChoices { declinedTools?: boolean; declinedClients?: Client[]; handAdd?: Client[] }
export function readChoices(file?: string): ConnectChoices {
	if (!file) return {}
	try {
		const c = JSON.parse(readFileSync(file, "utf8")) as ConnectChoices
		const ok = (l: unknown) => (Array.isArray(l) ? l.filter((x): x is Client => (CLIENTS as readonly string[]).includes(x)) : [])
		return { declinedTools: c.declinedTools === true, declinedClients: ok(c.declinedClients), handAdd: ok(c.handAdd) }
	} catch {
		return {}
	}
}
function writeChoices(file: string | undefined, c: ConnectChoices): void {
	if (!file) return
	const clean: ConnectChoices = { ...(c.declinedTools ? { declinedTools: true } : {}), ...(c.declinedClients?.length ? { declinedClients: [...new Set(c.declinedClients)] } : {}), ...(c.handAdd?.length ? { handAdd: [...new Set(c.handAdd)] } : {}) }
	try {
		if (!Object.keys(clean).length) {
			if (existsSync(file)) rmSync(file)
			return
		}
		mkdirSync(dirname(file), { recursive: true })
		writeFileSync(file, JSON.stringify(clean, null, 2) + "\n")
	} catch {
		// best effort: a choice not remembered is asked again
	}
}

export const NEXT_STEP = "Open your AI agent and ask it for a design, e.g. “a small rover that avoids walls”. It shows up in Studio as it goes."
export const TOOLS_QUESTION = "Download the board tools now (~1 GB, about half a minute)? [Y/n] "
const BOARD_COMMAND = "npx -y bringup-mcp setup board"

const flag = (argv: string[], name: string): string | undefined => {
	const eq = argv.find((a) => a.startsWith(`${name}=`))
	if (eq) return eq.slice(name.length + 1)
	const at = argv.indexOf(name)
	return at >= 0 && argv[at + 1] && !argv[at + 1].startsWith("--") ? argv[at + 1] : undefined
}
const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "")

// Which of the offered clients the person picked: Enter = all, "n" = none, numbers like 1,3.
export function pickClients(answer: string, offered: Client[]): Client[] | null {
	const a = answer.trim().toLowerCase()
	if (a === "" || a === "y" || a === "yes" || a === "a" || a === "all") return offered
	if (a === "n" || a === "no" || a === "none") return []
	const nums = a.split(/[\s,]+/).filter(Boolean).map(Number)
	if (!nums.length || nums.some((n) => !Number.isInteger(n) || n < 1 || n > offered.length)) return null
	return [...new Set(nums)].map((n) => offered[n - 1])
}

// argv starts after "connect". Returns the exit code.
export const CONNECT_USAGE = `usage: npx -y bringup-mcp connect [--url <studio>] [--yes] [--clients=a,b] [--no-tools] [--no-listen]
  sets up what's missing on this machine, each step skipped when already done, then listens for ${STUDIO} until Ctrl-C:
    1. connects it to ${STUDIO} (approve in the browser)
    2. adds Oposum to your AI agents (${CLIENTS.join(", ")})
    3. offers the board tools (~1 GB, about half a minute; the same as npx -y bringup-mcp setup board)
  --yes         every agent found, and the board tools, without asking
  --clients=a,b exactly these agents
  with no terminal to ask on and neither flag, no agent is changed (it says what --yes would add)
  --no-tools    skip the board tools
  --no-listen   stop after the setup (listen later with npx bringup-mcp listen)`

export async function connectCommand(argv: string[], d: ConnectDeps): Promise<number> {
	if (argv.includes("--help") || argv.includes("-h")) {
		d.say.out(CONNECT_USAGE)
		return 0
	}
	const yes = argv.includes("--yes") || argv.includes("-y")
	const noTools = argv.includes("--no-tools")
	const noListen = argv.includes("--no-listen")
	const listed = flag(argv, "--clients")
	const token = d.readToken()
	// --url without an address (or followed by another flag) is a mistake, never a silent fallback to another Studio.
	if (argv.some((a) => a === "--url" || a.startsWith("--url=")) && !flag(argv, "--url")) {
		d.say.err("bringup: --url needs Studio's address: --url <https://...>")
		return 2
	}
	const url = flag(argv, "--url") ?? d.defaultUrl ?? token?.url ?? null
	if (!url) {
		d.say.err(`bringup: connect needs ${STUDIO}'s address: --url <https://...> or BRINGUP_STUDIO_URL`)
		return 1
	}
	let named: Client[] | null = null
	if (listed !== undefined) {
		// An empty --clients= means no agents (a service that only wants the login and the listener).
		const ids = listed.split(",").map((s) => s.trim()).filter(Boolean)
		const unknown = ids.filter((c) => !(CLIENTS as readonly string[]).includes(c))
		if (unknown.length) {
			d.say.err(`bringup: unknown client ${unknown.join(", ")}: --clients takes ${CLIENTS.join(", ")}`)
			return 2
		}
		named = ids as Client[]
	}

	// What's missing, checked before anything is done (checks only: nothing is written here).
	const loggedIn = Boolean(token && sameUrl(token.url, url))
	const pool = named ?? (d.detect ?? (() => detectClients({ env: d.env, platform: d.platform })))()
	const before = readChoices(d.choicesFile)
	const memo: ConnectChoices = yes ? {} : { declinedTools: before.declinedTools, declinedClients: (before.declinedClients ?? []).filter((c) => !named?.includes(c)), handAdd: (before.handAdd ?? []).filter((c) => !named?.includes(c)) }
	const boardHere = d.boardInstalled()
	if (boardHere) memo.declinedTools = false
	const missing: Client[] = []
	for (const c of pool) {
		if (hasBringup(c, { env: d.env, platform: d.platform })) {
			memo.declinedClients = memo.declinedClients?.filter((x) => x !== c)
			memo.handAdd = memo.handAdd?.filter((x) => x !== c)
		} else missing.push(c)
	}
	// Said no to earlier (or shown the hand-add once): not asked again, unless named or --yes.
	const skipped = missing.filter((c) => memo.declinedClients?.includes(c) || memo.handAdd?.includes(c))
	const offer = missing.filter((c) => !skipped.includes(c))
	const toolsDeclined = !noTools && !boardHere && Boolean(memo.declinedTools)
	const toolsMissing = !noTools && !boardHere && !toolsDeclined
	const quiet = loggedIn && !offer.length && !toolsMissing
	// What was cleared (--yes, named agents, tools or entries now there) is saved even when nothing else runs.
	writeChoices(d.choicesFile, memo)
	const done: string[] = []
	let failed = false
	let loginFailed = false

	if (!quiet) {
		// 1. Login.
		if (loggedIn) d.say.out(`bringup: already connected to ${STUDIO}${token!.account ? ` as ${token!.account}` : ""}`)
		else {
			try {
				const { account, login } = await d.login(url)
				const who = login || account
				d.say.out(`bringup: this machine is connected to ${STUDIO}${who ? ` as ${who}` : ""}`)
				done.push(`connected to ${STUDIO}${who ? ` as ${who}` : ""}`)
			} catch (e) {
				// The agents and the board tools need no Studio: they still run; listening doesn't (no token).
				d.say.err(`bringup: login failed: ${(e as Error).message}`)
				failed = loginFailed = true
			}
		}
		// 2. The agents.
		if (named && !named.length) d.say.out("bringup: no AI agents (--clients= names none): Oposum isn't added to any")
		else if (!pool.length) d.say.out("bringup: no AI agent found on this machine (Claude Code, Cursor, VS Code, Windsurf, Claude Desktop, Codex CLI, Gemini CLI); add Oposum to yours later with npx -y bringup-mcp add <client>")
		else if (!offer.length) d.say.out(skipped.length ? `bringup: agents skipped earlier (${skipped.map((c) => CLIENT_NAMES[c]).join(", ")}); npx -y bringup-mcp connect --clients=${skipped.join(",")} adds them` : `bringup: Oposum is already in ${pool.map((c) => CLIENT_NAMES[c]).join(", ")}`)
		else {
			let chosen: Client[] = offer
			if (!named && !yes) {
				if (d.tty) {
					const q = `Add Oposum to: ${offer.map((c, i) => `${i + 1}) ${CLIENT_NAMES[c]}`).join(" ")}  [Enter = all listed, numbers like 1,3, or n for none] `
					let pick = pickClients(await d.ask(q), offer)
					while (!pick) pick = pickClients(await d.ask(`Numbers from 1 to ${offer.length}, Enter for all, or n: `), offer)
					chosen = pick
					// The ones left out are remembered: not asked again (--clients= or --yes adds them later).
					memo.declinedClients = [...(memo.declinedClients ?? []), ...offer.filter((c) => !chosen.includes(c))]
				} else {
					// No one to ask: nothing is added on their behalf (an AI agent running this for its user is such a caller).
					// Nothing is remembered either: no answer is no "no".
					d.say.out(`bringup: no terminal to ask on, so no AI agent was changed. Oposum would go into: ${offer.map((c) => CLIENT_NAMES[c]).join(", ")}; add them with --yes (every agent found) or --clients=${offer.join(",")}`)
					chosen = []
				}
			}
			for (const c of chosen) {
				try {
					const r = isCliClient(c) ? await addCliClient(c, d.run, d.platform) : addClient(c, { env: d.env, platform: d.platform })
					d.say.out(r.message)
					// Done only when written or already there; a file it couldn't merge (comments) printed the entry to add.
					if (r.written || r.already) done.push(`Oposum in ${CLIENT_NAMES[c]}`)
					else {
						// Shown once: the entry to add by hand is in the message above; not printed again on later starts.
						failed = true
						memo.handAdd = [...(memo.handAdd ?? []), c]
					}
				} catch (e) {
					failed = true
					d.say.err(`bringup: ${CLIENT_NAMES[c]}: ${(e as Error).message}`)
				}
			}
		}
		// 3. The board tools.
		if (noTools) d.say.out(`bringup: board tools skipped (--no-tools); later: ${BOARD_COMMAND}`)
		else if (toolsDeclined) d.say.out(`bringup: board tools skipped earlier; \`${BOARD_COMMAND}\` adds them`)
		else if (!toolsMissing) d.say.out("bringup: the board tools are already installed")
		else {
			const go = yes || (d.tty && /^(y(es)?)?$/i.test((await d.ask(TOOLS_QUESTION)).trim()))
			// A "no" typed at the terminal is remembered; no terminal is no answer.
			if (!go && d.tty) memo.declinedTools = true
			if (!go) d.say.out(`bringup: board tools not downloaded${d.tty ? "" : " (no terminal to ask on)"}; when you want boards built for real: ${BOARD_COMMAND}`)
			else if (await d.installBoard().catch((e: unknown) => (d.say.err(`bringup: board tools: ${(e as Error).message}`), false))) done.push("the board tools installed")
			else {
				failed = true
				d.say.err(`bringup: the board tools didn't install; try again with ${BOARD_COMMAND}`)
			}
		}
		writeChoices(d.choicesFile, memo)
		d.say.out(`\nbringup: ${done.length ? `done: ${done.join("; ")}.` : "nothing new to set up."}${failed ? " Some steps failed (above)." : ""}${loginFailed ? `\nNot listening for ${STUDIO}: the login failed. Run this again to connect.` : `\n${NEXT_STEP}`}`)
	}
	if (loginFailed) return 1
	if (noListen) return failed ? 1 : 0
	return d.listen()
}
