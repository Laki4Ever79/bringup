// A minimal WebSocket client for tests: the handshake's status (and body when refused), the server's text messages as
// they arrive, and masked text frames to send. Enough for the simulation's JSON lines.
import { randomBytes } from "node:crypto"
import { request as httpRequest } from "node:http"
import { EventEmitter } from "node:events"
import { PassThrough, type Duplex } from "node:stream"

export interface WsClient { status: number; body: string; socket: Duplex | null; messages: any[]; send(v: unknown): void; next(pred: (m: any) => boolean, ms?: number): Promise<any>; closed(): Promise<void> }

export function wsOpen(url: string, path: string, headers: Record<string, string> = {}): Promise<WsClient> {
	return new Promise((resolve, reject) => {
		const u = new URL(url)
		const r = httpRequest({ host: u.hostname, port: u.port, path, headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64"), ...headers } })
		const base = { messages: [] as any[], send() {}, next: () => Promise.reject(new Error("not open")), closed: () => Promise.resolve() }
		r.on("response", (res) => { let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => resolve({ ...base, status: res.statusCode ?? 0, body, socket: null })) })
		r.on("upgrade", (res, socket, head) => {
			const messages: any[] = []
			const waiters: (() => void)[] = []
			let buf = head
			const parse = () => {
				for (;;) {
					if (buf.length < 2) return
					let n = buf[1] & 0x7f, off = 2
					if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); off = 4 } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); off = 10 }
					if (buf.length < off + n) return
					const op = buf[0] & 0x0f, payload = buf.subarray(off, off + n)
					buf = buf.subarray(off + n)
					if (op === 1) { try { messages.push(JSON.parse(payload.toString("utf8"))) } catch {} for (const w of waiters.splice(0)) w() }
				}
			}
			parse()
			socket.on("data", (c: Buffer) => { buf = Buffer.concat([buf, c]); parse() })
			socket.on("error", () => {})
			const send = (v: unknown) => {
				const body = Buffer.from(JSON.stringify(v))
				const mask = randomBytes(4)
				const head = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : Buffer.concat([Buffer.from([0x81, 0x80 | 126]), Buffer.from([body.length >> 8, body.length & 255])])
				const masked = Buffer.from(body.map((b, i) => b ^ mask[i % 4]))
				socket.write(Buffer.concat([head, mask, masked]))
			}
			const next = (pred: (m: any) => boolean, ms = 3000) => new Promise<any>((ok, fail) => {
				const t = setTimeout(() => fail(new Error(`no such message in ${ms} ms: ${JSON.stringify(messages.slice(-5))}`)), ms)
				const check = () => { const m = messages.find(pred); if (m) { clearTimeout(t); ok(m) } else waiters.push(check) }
				check()
			})
			const closed = () => new Promise<void>((ok) => { if (socket.destroyed) return ok(); socket.once("close", () => ok()) })
			resolve({ status: res.statusCode ?? 101, body: "", socket, messages, send, next, closed })
		})
		r.on("error", reject)
		r.end()
	})
}

// A stand-in for a simulation process (live.py): records what it is told, ends on "stop".
export function fakeChild(): any {
	const c: any = new EventEmitter()
	c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough()
	c.exitCode = null; c.signalCode = null; c.got = [] as string[]
	const end = () => { if (c.exitCode === null) { c.exitCode = 0; c.emit("close", 0) } }
	c.kill = () => (end(), true)
	c.stdin.on("data", (d: Buffer) => { c.got.push(String(d)); if (String(d).includes('"stop"')) setImmediate(end) })
	return c
}
