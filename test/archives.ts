// Zip and tar writers for the secret scan's tests: archives are built at run time, so no archive (and no token in one)
// is checked in. Only what the scan reads is written: a zip's local headers, central directory and end record; a tar's
// ustar headers, pax `path` records and the end blocks.
import { createHash } from "node:crypto"
import { crc32, deflateRawSync, deflateSync } from "node:zlib"

// usize: a declared inflated size other than the real one (in the central directory only). raw: the deflate stream as
// written, in place of deflating `data` (which is still what it declares to inflate to).
export interface ZipEntry { name: string; data: Buffer | string; method?: 0 | 8; flags?: number; usize?: number; raw?: Buffer }

export function zip(entries: ZipEntry[]): Buffer {
	const locals: Buffer[] = [], central: Buffer[] = []
	let at = 0
	for (const e of entries) {
		const data = Buffer.from(e.data), name = Buffer.from(e.name), method = e.method ?? 8
		const body = e.raw ?? (method === 8 ? deflateRawSync(data) : data)
		const lh = Buffer.alloc(30)
		lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags ?? 0x800, 6); lh.writeUInt16LE(method, 8)
		lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26)
		const ch = Buffer.alloc(46)
		ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags ?? 0x800, 8); ch.writeUInt16LE(method, 10)
		ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(e.usize ?? data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(at, 42)
		locals.push(lh, name, body)
		central.push(ch, name)
		at += 30 + name.length + body.length
	}
	const cd = Buffer.concat(central)
	const end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16)
	return Buffer.concat([...locals, cd, end])
}

function tarHeader(name: string, size: number, type: string, o: { link?: string; uname?: string } = {}): Buffer {
	const h = Buffer.alloc(512)
	h.write(name.slice(0, 100), 0, "utf8")
	h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116)
	h.write(size.toString(8).padStart(11, "0") + "\0", 124); h.write("00000000000\0", 136)
	h.write(type, 156); h.write("ustar\0" + "00", 257)
	if (o.link) h.write(o.link.slice(0, 100), 157)
	if (o.uname) { h.write(o.uname.slice(0, 31), 265); h.write(o.uname.slice(0, 31), 297) }
	h.fill(0x20, 148, 156)
	let sum = 0
	for (const c of h) sum += c
	h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148)
	return h
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)])

const paxRecord = (key: string, value: string) => {
	const rec = ` ${key}=${value}\n`
	let len = rec.length + 2
	while (String(len).length + rec.length !== len) len = String(len).length + rec.length
	return `${len}${rec}`
}

/** A tar; a name longer than 100 characters gets a pax header with its `path` (and a cut name in the ustar header).
 * link: a symlink to that target (no data); pax: more pax records before it; uname: its user and group names. */
export function tar(entries: { name: string; data?: Buffer | string; link?: string; pax?: Record<string, string>; uname?: string }[]): Buffer {
	const out: Buffer[] = []
	for (const e of entries) {
		const data = Buffer.from(e.data ?? "")
		const recs = Object.entries(e.pax ?? {}).map(([k, v]) => paxRecord(k, v))
		if (Buffer.byteLength(e.name) > 100) recs.push(paxRecord("path", e.name))
		if (recs.length) {
			const pax = Buffer.from(recs.join(""))
			out.push(tarHeader("PaxHeaders/x", pax.length, "x"), pad(pax))
		}
		out.push(e.link ? tarHeader(e.name, 0, "2", { link: e.link, uname: e.uname }) : tarHeader(e.name, data.length, "0", { uname: e.uname }), pad(data))
	}
	return Buffer.concat([...out, Buffer.alloc(1024)])
}

/** A git object as a loose object stores it: "<type> <size>\0" and the content, zlib-deflated. */
export const looseObject = (type: "blob" | "commit" | "tree" | "tag", data: Buffer | string) => {
	const body = Buffer.from(data)
	return deflateSync(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
}

/** A git object's id: the SHA-1 of "<type> <size>\0" and its content. */
export const gitObjectId = (type: "blob" | "commit" | "tree" | "tag", data: Buffer | string) => {
	const body = Buffer.from(data)
	return createHash("sha1").update(`${type} ${body.length}\0`).update(body).digest("hex")
}

const varint = (n: number) => {
	const out: number[] = []
	do { let c = n & 0x7f; n = Math.floor(n / 128); if (n) c |= 0x80; out.push(c) } while (n)
	return Buffer.from(out)
}
/** A git delta (pack format): the base's size, the result's, then ops: copy [offset, length] of the base, or insert
 * bytes. `resultSize` defaults to what the ops make. */
export function gitDelta(baseSize: number, ops: ({ copy: [number, number] } | { insert: Buffer | string })[], resultSize?: number): Buffer {
	const body: Buffer[] = []
	let made = 0
	for (const op of ops) {
		if ("insert" in op) {
			const b = Buffer.from(op.insert)
			for (let i = 0; i < b.length; i += 127) { const part = b.subarray(i, i + 127); body.push(Buffer.from([part.length]), part) }
			made += b.length
		} else {
			const [off, len] = op.copy
			let c = 0x80
			const args: number[] = []
			for (let i = 0; i < 4; i++) { const v = Math.floor(off / 2 ** (8 * i)) & 0xff; if (v) { c |= 1 << i; args.push(v) } }
			for (let i = 0; i < 3; i++) { const v = Math.floor(len / 2 ** (8 * i)) & 0xff; if (v) { c |= 0x10 << i; args.push(v) } }
			body.push(Buffer.from([c, ...args]))
			made += len
		}
	}
	return Buffer.concat([varint(baseSize), varint(resultSize ?? made), ...body])
}

/** A git pack (version 2): each entry's type and size header, a delta's base (OFS_DELTA: the index of an earlier entry,
 * written as its distance back; REF_DELTA: an object id), its zlib stream, and the SHA-1 trailer. type: 1 commit, 2 tree,
 * 3 blob, 4 tag; a delta's data is the delta (gitDelta). */
export function gitPack(entries: ({ type: 1 | 2 | 3 | 4; data: Buffer | string } | { type: 6; base: number; data: Buffer } | { type: 7; baseId: string; data: Buffer })[]): Buffer {
	const head = Buffer.alloc(12)
	head.write("PACK", 0, "latin1"); head.writeUInt32BE(2, 4); head.writeUInt32BE(entries.length, 8)
	const out: Buffer[] = [head]
	const starts: number[] = []
	let at = 12
	for (const e of entries) {
		starts.push(at)
		const data = Buffer.from(e.data)
		const h: number[] = []
		let size = data.length
		let c = (e.type << 4) | (size & 15)
		size = Math.floor(size / 16)
		while (size) { h.push(c | 0x80); c = size & 0x7f; size = Math.floor(size / 128) }
		h.push(c)
		const parts = [Buffer.from(h)]
		if (e.type === 6) {
			// git's offset encoding: big-endian 7-bit groups, each continued group one less.
			let back = at - starts[e.base]
			const enc = [back & 0x7f]
			while ((back = Math.floor(back / 128))) enc.unshift(0x80 | (--back & 0x7f))
			parts.push(Buffer.from(enc))
		}
		if (e.type === 7) parts.push(Buffer.from(e.baseId, "hex"))
		parts.push(deflateSync(data))
		for (const b of parts) { out.push(b); at += b.length }
	}
	const body = Buffer.concat(out)
	return Buffer.concat([body, createHash("sha1").update(body).digest()])
}
