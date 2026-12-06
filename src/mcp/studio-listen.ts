// The MCP server's listener for Studio's commands for this machine (connector/machine.ts), started and stopped in one
// place: at launch when this machine already holds a link (a browser-approved login by connect, login or studio_login),
// right after studio_login links it, and stopped when the link goes away (the token file removed or replaced, or Studio
// answering 401). One at a time; the machine-wide lock (machine.ts) still keeps a second process from listening too.
import { readToken, tokenPath, type StudioToken } from "../connector/login.ts"
import { startMachineListener, type ListenerOpts } from "../connector/machine.ts"
import { noticeIfLinkChanged } from "../connector/link-notice.ts"

export interface StudioListenDeps {
	home: string
	outRoot: string
	launch: ListenerOpts["launch"]
	log: (m: string) => void
	tokenFile?: string
	// The local simulation for Studio's page (connector/sim-cache.ts startLocalSim); none in tests.
	startSim?: (t: StudioToken) => Promise<{ port: number; close(): Promise<void> } | null>
	listen?: typeof startMachineListener
	// How often the token file is checked for removal or replacement.
	checkMs?: number
	// The desktop notice when the linked account is new or changed (connector/link-notice.ts); tests pass a fake.
	notify?: (text: string) => void
}

export function studioListen(d: StudioListenDeps) {
	let current: { token: StudioToken; stop(): Promise<void> } | null = null
	let timer: ReturnType<typeof setInterval> | null = null
	let busy: Promise<unknown> = Promise.resolve()
	const read = () => readToken(d.tokenFile ?? tokenPath())
	const stopNow = async () => {
		const c = current
		current = null
		if (timer) clearInterval(timer)
		timer = null
		await c?.stop()
	}
	const same = (a: StudioToken, b: StudioToken) => a.url === b.url && a.token === b.token
	const startNow = async (): Promise<boolean> => {
		const token = read()
		// Linked again, to another account or Studio: the old listener goes, the new link's starts.
		if (current && token && same(current.token, token)) return true
		if (current) await stopNow()
		if (!token) return false
		// Said on the desktop, outside the agent, when this link is new here or its account changed (a file swapped by
		// hand included).
		noticeIfLinkChanged(d.home, { url: token.url, account: token.account }, d.notify)
		const sim = d.startSim ? await d.startSim(token) : null
		const l = (d.listen ?? startMachineListener)({ url: token.url, token: token.token, account: token.account, home: d.home, outRoot: d.outRoot, launch: d.launch, log: d.log, simPort: sim?.port, onRevoked: () => void (busy = busy.then(stopNow)) })
		if (!l) {
			await sim?.close()
			return false
		}
		current = { token, stop: async () => (await l.stop(), await sim?.close()) }
		timer = setInterval(() => {
			const now = read()
			if (!current || (now && same(now, current.token))) return
			// Removed: stop. Replaced: stop, then listen with the new link (its desktop notice says so).
			d.log(now ? "this machine's link to Studio changed: listening with the new one" : "this machine's link to Studio was removed: stopped listening")
			busy = busy.then(stopNow).then(() => (now ? startNow() : false))
		}, d.checkMs ?? 2_000)
		timer.unref?.()
		return true
	}
	return {
		start: () => (busy = busy.then(startNow)) as Promise<boolean>,
		stop: () => (busy = busy.then(stopNow)) as Promise<void>,
		listening: () => current !== null,
	}
}
