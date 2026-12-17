// The tools a run needs, installed one domain at a time into the tools home (~/.bringup, src/tools/env.ts bringupHome)
// on the person's yes: `npx bringup-mcp setup <domain>`, or start_design's installTools after they agreed. A git
// checkout's `npm run setup` (setup.ts) installs everything beside the repo; this is the npm install's way, and asks
// for nothing it doesn't need (setup streamlining, 26 Nov 2026: a fresh npx user got a stubbed design, no board and no
// pictures, and was told to run "npm run setup in a clone" they didn't have).
//
// Sizes and times were measured on a clean node:24-bookworm container (26 Nov 2026); they are what a person is told
// before saying yes.
import { gitArgs } from "../runner/git.ts"
import { PRODUCT } from "../brand/names.js"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { BIN, VENV, bringupHome, fluidncPioHome } from "../tools/env.ts"
import { QEMU_BINS } from "../tools/qemu.ts"
import { FREEROUTING_JAR, JAVA_DOCKER_MARK, JAVA_IMAGE, JRE_DIR, jreJava } from "../tools/freerouting.ts"
import { KICAD_IMAGE } from "../tools/env.ts"
import { detectNativeKicad, type NativeKicad } from "../tools/kicad-native.ts"
import { designNeeds, type DesignNeeds } from "./design-needs.ts"
import { dockerUsable } from "../tools/toolchain.ts"

export type Domain = "board" | "routing" | "case" | "firmware" | "sim" | "grblhal" | "fluidnc" | "marlin"
// The domains every kind of design can use: what "all" installs. A CNC's packs are pulled only for a CNC of that
// firmware, or by name (the user, 27 Nov 2026: "only what they need. Like if they want to build CNCs, only they pull
// needed deps"; FluidNC's alone is 2.9 GB).
// routing is the board's own second half (BRI-33): Freerouting for boards tscircuit can't finish, and KiCad's fab checks.
export const GENERAL_DOMAINS: Domain[] = ["board", "routing", "case", "firmware", "sim"]
export const CNC_DOMAINS: Domain[] = ["grblhal", "fluidnc", "marlin"]
export interface DomainInfo {
	what: string
	sizeMb: number
	seconds: number
	// What the domain gives a run once installed.
	gives: string
	// A system library or tool the install can't bring itself (no sudo), checked after installing.
	needs?: string
}

export const DOMAINS: Record<Domain, DomainInfo> = {
	board: { what: "tscircuit and bun, pinned (the board's generator, autorouter and pictures)", sizeMb: 923, seconds: 35, gives: "a routed board, its fab files and pictures of it" },
	// Freerouting's jar (64.6 MB) and Adoptium's Temurin 25 JRE (42-62 MB by OS), downloaded from their releases at install
	// time and never bundled (Freerouting is GPLv3), plus KiCad 10 for Freerouting's DSN and SES steps and the fab checks:
	// this machine's own KiCad 10 when kicad-cli and its pcbnew are both 10.x (kicad-native.ts), else Docker's
	// kicad/kicad:10.0 image (2.61 GB, measured 9 Dec 2026). sizeMb is the Docker case; about 125 MB with your own KiCad.
	// The seconds are an ESTIMATE (the image pull dominates), not measured on a clean container.
	routing: { what: "Freerouting 2.5.0 and a Java 25 runtime (Adoptium Temurin), pinned, about 125 MB; plus KiCad 10 for its board steps and the fab checks: your own KiCad 10 if you have it, else Docker's kicad/kicad:10.0 image (2.6 GB)", sizeMb: 2740, seconds: 180, gives: "boards tscircuit's router can't finish routed by Freerouting, and KiCad's fab checks on every board", needs: "your own KiCad 10, or Docker" },
	case: { what: "Python 3.12 and build123d 0.13, pinned (the CAD kernel for cases, chassis and printed parts), through uv", sizeMb: 945, seconds: 75, gives: "the case or chassis as STEP and STL, and the robot's assembly pictures", needs: "the system's OpenGL library (libGL.so.1): on a desktop it's there; on a minimal Linux, `sudo apt install libgl1`" },
	// PlatformIO itself measured 122 MB with its Python, 11 s; the chip's platform and compiler it fetches on the first
	// firmware build are not counted (about 1 GB for the ESP32 family: an ESTIMATE, not measured on the clean container).
	// MuJoCo's wheel and Espressif's QEMU for this OS (the two machines: riscv32 for the ESP32-C3, xtensa for the ESP32 and
	// S3): a robot's firmware runs in QEMU, driving its MuJoCo model over a course (src/tools/drive.ts). Sizes: the
	// release's tarballs (Linux 32 MB, macOS 8 MB, Windows 74 MB) and MuJoCo's wheel; an ESTIMATE, not measured clean.
	sim: { what: "MuJoCo 3.17 and Espressif's QEMU 9.2.2, pinned (a robot's firmware driving its physics model)", sizeMb: 180, seconds: 40, gives: "a robot's drive proven in simulation: its own firmware in QEMU driving the MuJoCo model", needs: "QEMU's system libraries: on Linux `sudo apt install libsdl2-2.0-0 libpixman-1-0 libgcrypt20 libglib2.0-0` (libslirp comes with setup), on macOS `brew install libgcrypt glib pixman sdl2 libslirp`" },
	firmware: { what: "PlatformIO 6.2, pinned (the firmware's build tool; installing it takes seconds). The first firmware build then downloads the chip's platform and compiler, about 1 GB more (an estimate), which made that first build take 2.5-3 min on GitHub's runners", sizeMb: 125, seconds: 15, gives: "firmware built against the board's real pin map" },
	// A CNC on grblHAL (src/tools/grblhal-build.ts, machine-fw.ts, cnc-sim.ts): grblHAL's STM32F4xx driver at a pinned
	// commit with its submodules (43 MB), and Renode 1.17 for the simulated machine (184 MB, Linux only). The first
	// firmware build then fetches the STM32 platform and compiler: about 1 GB (an estimate). Measured on this laptop, 29
	// Nov 2026; not yet on a clean container.
	grblhal: { what: "grblHAL's STM32F4xx driver, pinned, and Renode 1.17 (a CNC's grblHAL firmware and its simulated machine)", sizeMb: 230, seconds: 60 /* measured on a dev laptop */, gives: "a grblHAL CNC's own firmware built from its pin map, and the machine simulated in Renode", needs: "the firmware domain first (npx bringup-mcp setup firmware); Renode's simulation runs on Linux only" },
	// A CNC on FluidNC: FluidNC at a pinned commit (22 MB) and its own pinned ESP32 platform (pioarduino 55.03.39), which
	// `pio pkg install -e wifi` fetches into its own PlatformIO home, tools/pio-fluidnc (env.ts fluidncPioHome): about 2.9
	// GB, about 3 min (measured 27 Nov 2026 in ~/.platformio).
	// A 3D printer on Marlin (src/tools/marlin-build.ts, machine-fw.ts): Marlin 2.1.3, a shallow clone of its tag (113 MB
	// of sources, 42 MB of history; measured 3 Dec 2026). The first build fetches the STM32 platform and compiler Marlin
	// pins (ststm32 17.1.0, GCC 12.3): about 1 GB (an estimate). The clone's seconds are an estimate.
	marlin: { what: "Marlin 2.1.3, pinned (a 3D printer's own firmware)", sizeMb: 155, seconds: 30, gives: "a printer's Marlin built from its pin map and its machine (Configuration.h from the contract)", needs: "the firmware domain first (npx bringup-mcp setup firmware)" },
	fluidnc: { what: "FluidNC, pinned, and its ESP32 platform (pioarduino 55.03.39)", sizeMb: 2900, seconds: 180 /* measured on a dev laptop */, gives: "a FluidNC CNC's own firmware with the board's config.yaml in its flash image", needs: "the firmware domain first (npx bringup-mcp setup firmware)" },
}

// A domain's install time for people (the MCP notes, connect, the welcome page): rounded, so the copy doesn't drift
// with each measurement (the seconds above stay the measured data).
export const aboutTime = (s: number): string => (s <= 45 ? "about half a minute" : s <= 90 ? "about a minute" : `about ${Math.round(s / 60)} minutes`)
// routing's size depends on the machine: its own KiCad 10, or Docker's image.
export const ROUTING_SIZE = "~125 MB with your own KiCad 10, else ~2.7 GB with Docker's KiCad image"
export const describeDomain = (d: Domain): string => d === "routing" ? `routing: ${ROUTING_SIZE}, ${aboutTime(DOMAINS.routing.seconds)} (an estimate), once, for ${DOMAINS.routing.gives}` : `${d}: about ${DOMAINS[d].sizeMb >= 1000 ? `${(DOMAINS[d].sizeMb / 1000).toFixed(1)} GB` : `${DOMAINS[d].sizeMb} MB`} and ${DOMAINS[d].seconds} s, once, for ${DOMAINS[d].what}; gives ${DOMAINS[d].gives}`

// uv, pinned by release and checksum: it brings its own Python, so the case and firmware domains need nothing from the
// system but the libraries the CAD kernel loads.
const UV_VERSION = "0.13.10"
const UV_SHA256: Record<string, string> = {
	"x86_64-unknown-linux-gnu": "bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c",
	"aarch64-unknown-linux-gnu": "14590f644805a6234ffe071154340669e38137f38e60aa9629690119704107d2",
	"aarch64-apple-darwin": "e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d",
	"x86_64-apple-darwin": "153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4",
	"x86_64-pc-windows-msvc": "297b3881fe1adfb922becc2c1613202abb41dc83ea5ff43d472aa087ca1f8683",
	"aarch64-pc-windows-msvc": "f223bcd3fa010174ffeeb885cc1d5334bb81388640c65baa5b8b42b47017337e",
}
const uvTarget = (): string | null => {
	const arch = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : null
	const os = process.platform === "linux" ? "unknown-linux-gnu" : process.platform === "darwin" ? "apple-darwin" : process.platform === "win32" ? "pc-windows-msvc" : null
	return arch && os ? `${arch}-${os}` : null
}

export interface InstallDeps {
	home?: string
	log?: (m: string) => void
	// Runs a command; resolves its exit code. Tests replace it.
	exec?: (cmd: string, args: string[], opts?: { cwd?: string; env?: Record<string, string> }) => Promise<number>
	fetch?: typeof fetch
	// routing (tests replace these): the pins, this machine's KiCad and whether Docker runs.
	routingPins?: RoutingPins
	kicad?: () => Promise<NativeKicad>
	dockerOk?: () => Promise<boolean>
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url))

function execDefault(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<number> {
	return new Promise((done) => {
		// npm is npm.cmd on Windows, which only starts through the shell.
		const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" && cmd === "npm" })
		child.on("error", () => done(-1))
		child.on("exit", (code) => done(code ?? -1))
	})
}

// The tools home's uv: one already on PATH, else the pinned release, downloaded and checked.
async function ensureUv(home: string, d: Required<InstallDeps>): Promise<string> {
	if ((await d.exec("uv", ["--version"])) === 0) return "uv"
	const target = uvTarget()
	if (!target || !UV_SHA256[target]) throw new Error(`no pinned uv for ${process.platform}-${process.arch}: install uv (https://docs.astral.sh/uv/), then run setup again`)
	const dir = join(home, "tools", "uv")
	// Windows: a .zip with uv.exe at its top (Windows 10's own tar.exe unpacks it); elsewhere a .tar.gz with a folder.
	const win = target.endsWith("windows-msvc")
	const bin = join(dir, win ? "uv.exe" : "uv")
	if (existsSync(bin)) return bin
	mkdirSync(dir, { recursive: true })
	d.log(`uv ${UV_VERSION}: downloading`)
	const res = await d.fetch(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target}.${win ? "zip" : "tar.gz"}`)
	if (!res.ok) throw new Error(`uv download failed (HTTP ${res.status})`)
	const tar = Buffer.from(await res.arrayBuffer())
	const sum = createHash("sha256").update(tar).digest("hex")
	if (sum !== UV_SHA256[target]) throw new Error(`uv download's checksum is ${sum}, not the pinned ${UV_SHA256[target]}: not installed`)
	const archive = join(dir, win ? "uv.zip" : "uv.tar.gz")
	writeFileSync(archive, tar)
	if ((await d.exec("tar", win ? ["xf", archive, "-C", dir] : ["xzf", archive, "-C", dir, "--strip-components=1"])) !== 0) throw new Error("couldn't unpack uv")
	rmSync(archive)
	if (!win) chmodSync(bin, 0o755)
	return bin
}

// Espressif's QEMU, one release for every OS, each tarball checked against the release's own checksum file.
const QEMU_TAG = "esp-develop-9.2.2-20260417"
const QEMU_SHA256: Record<string, string> = {
	"riscv32-x86_64-linux-gnu": "547f03e04701a92cbb699f7f7d015adc1f5b5ef93cbb94c0dd9b7107e2d84e77",
	"xtensa-x86_64-linux-gnu": "0eecb2a34a5586c0e59110f77b9343b7b336e82fdb0e1a30e1dc1bab8a547e35",
	"riscv32-aarch64-apple-darwin": "67bff66ff7158f272ce167fc211c0f8f4c1a79b6f6174350678a6d5035644b30",
	"xtensa-aarch64-apple-darwin": "bb8c15810565d3df1665dc34962430885e11bc95575b228fb44698146be1e9d6",
	"riscv32-x86_64-apple-darwin": "a47c38c6e2eb9f5028eda9585dce999ce02b8983a2cdf71c48cfb10a14ae25fe",
	"xtensa-x86_64-apple-darwin": "ae8170fe46bcdfa54a7c0d7afcdb7a066711991be680f72ff7bbc6c4ae3ad88f",
	"riscv32-x86_64-w64-mingw32": "697aa4800a1f52be0b1693b30e22a684f7ea93c46c489e619384cae7b0e9b87b",
	"xtensa-x86_64-w64-mingw32": "3c483d77f5350a568df1faf4d8dbc82c95d6bc2b826d0d4be910485e0a68ca2a",
}
const qemuHost = (): string | null => {
	if (process.platform === "linux" && process.arch === "x64") return "x86_64-linux-gnu"
	if (process.platform === "darwin") return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin"
	if (process.platform === "win32" && process.arch === "x64") return "x86_64-w64-mingw32"
	return null
}
// Linux's QEMU links libslirp, which a desktop rarely has: Ubuntu 24.04's build (the one tested), from its .deb.
const SLIRP_DEB = "http://archive.ubuntu.com/ubuntu/pool/main/libs/libslirp/libslirp0_4.7.0-1ubuntu3.1_amd64.deb"
const SLIRP_DEB_SHA256 = "4efa2d1c509de4d10fe965e86a3d864bf542996caf476d9111fd882c73857164"

async function fetchChecked(url: string, sha: string, d: Required<InstallDeps>): Promise<Buffer> {
	const res = await d.fetch(url)
	if (!res.ok) throw new Error(`download failed (HTTP ${res.status}): ${url}`)
	const b = Buffer.from(await res.arrayBuffer())
	const sum = createHash("sha256").update(b).digest("hex")
	if (sum !== sha) throw new Error(`${url.split("/").pop()}'s checksum is ${sum}, not the pinned ${sha}: not installed`)
	return b
}

async function installQemu(home: string, d: Required<InstallDeps>): Promise<void> {
	const host = qemuHost()
	if (!host) throw new Error(`Espressif has no QEMU build for ${process.platform}-${process.arch}`)
	const tools = join(home, "tools")
	mkdirSync(tools, { recursive: true })
	for (const arch of ["riscv32", "xtensa"]) {
		if (existsSync(join(home, QEMU_BINS[arch as "riscv32" | "xtensa"]))) continue
		const name = `qemu-${arch}-softmmu-esp_develop_9.2.2_20260417-${host}.tar.xz`
		d.log(`sim: QEMU ${arch} (${name})`)
		const archive = join(tools, name)
		writeFileSync(archive, await fetchChecked(`https://github.com/espressif/qemu/releases/download/${QEMU_TAG}/${name}`, QEMU_SHA256[`${arch}-${host}`], d))
		// Each unpacks to qemu/ (bin/, share/); Windows 10's tar.exe reads .tar.xz too.
		const code = await d.exec("tar", ["xf", archive, "-C", tools])
		rmSync(archive)
		if (code !== 0) throw new Error(`couldn't unpack ${name}`)
	}
	if (process.platform === "linux" && !existsSync(join(tools, "qemu", "lib", "libslirp.so.0"))) {
		// The .deb's data, without dpkg or root: ar and tar, as `dpkg -x` does.
		const tmp = join(tools, "slirp-tmp")
		mkdirSync(tmp, { recursive: true })
		writeFileSync(join(tmp, "s.deb"), await fetchChecked(SLIRP_DEB, SLIRP_DEB_SHA256, d))
		const unpacked = (await d.exec("dpkg-deb", ["-x", "s.deb", "."], { cwd: tmp })) === 0 || ((await d.exec("ar", ["x", "s.deb"], { cwd: tmp })) === 0 && (await d.exec("tar", ["xf", "data.tar.zst"], { cwd: tmp })) === 0)
		const lib = join(tmp, "usr", "lib", "x86_64-linux-gnu")
		if (!unpacked || !existsSync(lib)) {
			rmSync(tmp, { recursive: true, force: true })
			throw new Error("couldn't unpack libslirp's .deb: it needs dpkg-deb, or ar and a tar that reads zstd")
		}
		mkdirSync(join(tools, "qemu", "lib"), { recursive: true })
		for (const f of readdirSync(lib).filter((f) => f.startsWith("libslirp.so.0"))) copyFileSync(join(lib, f), join(tools, "qemu", "lib", f))
		rmSync(tmp, { recursive: true, force: true })
	}
}

// The CNC packs' sources, pinned by commit: each clone is checked out at its sha and checked after, as uv and QEMU are by
// their sha256; a mismatch installs nothing.
export const CNC_SOURCES = {
	grblhal: { url: "https://github.com/grblHAL/STM32F4xx.git", sha: "b0cd1bbc471e0223d711570f35e7e718cef1f308", dir: "tools/grblhal-STM32F4xx", uses: "Src/driver.c", submodules: true },
	fluidnc: { url: "https://github.com/bdring/FluidNC.git", sha: "5b8fbfd0780979463f972c4fca39275795be96e5", dir: "tools/FluidNC", uses: "FluidNC/src/Main.cpp", submodules: false },
	// GPLv3: cloned into the tools home only, never into this repo (docs/printer.md). Its tag 2.1.3, shallow: the full
	// history is several hundred MB.
	marlin: { url: "https://github.com/MarlinFirmware/Marlin.git", sha: "1f3bcf236341b088251353026ab3757dd101e4d4", dir: "tools/Marlin", uses: "Marlin/src/MarlinCore.cpp", submodules: false, tag: "2.1.3" },
} as const
// Renode's portable build, the version setup.ts pins (Linux only: there is no portable build for macOS or Windows), by
// its sha256 (downloaded once to read it, 29 Nov 2026: 63 MB).
const RENODE_TGZ = "https://github.com/renode/renode/releases/download/v1.17.0/renode-1.17.0.linux-portable.tar.gz"
const RENODE_SHA256 = "4ba7c68b59e2447f188ef4b4b112fcccd2802582c460beedceb63b84e5605a5f"
export const RENODE_BIN = "tools/renode/renode_1.17.0-portable/renode"

// A pinned clone into the tools home: cloned beside, checked out at the sha, HEAD checked with git alone (no shell: no
// bash on most Windows machines, and a quote in the home path can't break it), then moved in. The temporary folder goes
// on every way out.
async function pinnedClone(home: string, src: { url: string; sha: string; dir: string; submodules: boolean; tag?: string }, d: Required<InstallDeps>): Promise<void> {
	const dest = join(home, src.dir)
	const tmp = `${dest}.installing`
	rmSync(tmp, { recursive: true, force: true })
	mkdirSync(join(home, "tools"), { recursive: true })
	try {
		// A source with a tag is cloned at it alone (--depth 1): the sha check below still holds it to the pinned commit.
		const clone = src.tag ? ["clone", "-q", "--depth", "1", "--branch", src.tag, src.url, tmp] : ["clone", "-q", src.url, tmp]
		if ((await d.exec("git", gitArgs(clone, { fetch: true }))) !== 0) throw new Error(`couldn't clone ${src.url} (git, and the network to GitHub, are needed)`)
		if ((await d.exec("git", gitArgs(["-C", tmp, "checkout", "-q", src.sha]))) !== 0) throw new Error(`${src.url} has no commit ${src.sha}: nothing installed`)
		// HEAD is the sha exactly when each is an ancestor of the other.
		const isPinned = (await d.exec("git", gitArgs(["-C", tmp, "rev-parse", "--verify", "-q", `${src.sha}^{commit}`]))) === 0 && (await d.exec("git", gitArgs(["-C", tmp, "merge-base", "--is-ancestor", "HEAD", src.sha]))) === 0 && (await d.exec("git", gitArgs(["-C", tmp, "merge-base", "--is-ancestor", src.sha, "HEAD"]))) === 0
		if (!isPinned) throw new Error(`${src.url}: HEAD isn't the pinned ${src.sha} after checkout, so nothing was installed`)
		if (src.submodules && (await d.exec("git", gitArgs(["-C", tmp, "submodule", "update", "-q", "--init", "--recursive"], { fetch: true }))) !== 0) throw new Error(`${src.url}'s submodules didn't fetch`)
		rmSync(dest, { recursive: true, force: true })
		renameSync(tmp, dest)
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
}

// Freerouting and its Java, pinned here by URL and sha256: the jar's as setup.ts pins it; the JREs' (Temurin 25.0.5.1+2)
// read once from Adoptium's API on 9 Dec 2026 and cross-checked against each release asset's own .sha256.txt (all five
// matched). Nothing is looked up at install time: a download whose sha256 isn't the one here installs nothing
// (fetchChecked), and moving to another release is a deliberate commit of new pins.
export interface Pinned { url: string; sha256: string; bytes: number }
export interface RoutingPins { jar: Pinned; jre: Record<string, Pinned> }
const TEMURIN = "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2"
export const ROUTING_PINS: RoutingPins = {
	jar: { url: "https://github.com/freerouting/freerouting/releases/download/v2.5.0/freerouting-2.5.0.jar", sha256: "f6f51bb02245e8e717f9359bd260cc9c5c0b1bc0acc8b7cb2cd5b8ffeb5de3c7", bytes: 64_599_107 },
	jre: {
		"x64-linux": { url: `${TEMURIN}/OpenJDK25U-jre_x64_linux_hotspot_25.0.5.1_2.tar.gz`, sha256: "2edef9e4f81ec5ee426d023336d4cfbd7b4644e99884e7a73a6a867b70b17acf", bytes: 61_751_939 },
		"aarch64-linux": { url: `${TEMURIN}/OpenJDK25U-jre_aarch64_linux_hotspot_25.0.5.1_2.tar.gz`, sha256: "c6161dcfb365024fbfbcda265343d562d6f821c78dd8e7aeaeaf294893f6ff8b", bytes: 60_526_698 },
		"x64-mac": { url: `${TEMURIN}/OpenJDK25U-jre_x64_mac_hotspot_25.0.5.1_2.tar.gz`, sha256: "fac7e81bba96b45cfc3381dbc8bbca6ffd129e3e30aed70493245b61dde7d639", bytes: 42_215_950 },
		"aarch64-mac": { url: `${TEMURIN}/OpenJDK25U-jre_aarch64_mac_hotspot_25.0.5.1_2.tar.gz`, sha256: "70adbb3ce5cf924c8b60dd84272fdd5fba6d021014aa0c1f5cf66a198bd270c5", bytes: 56_303_568 },
		"x64-windows": { url: `${TEMURIN}/OpenJDK25U-jre_x64_windows_hotspot_25.0.5.1_2.zip`, sha256: "3260a1b9899f30ac80d737daafc053042c525249f52d066101fbf81d78d73f25", bytes: 58_599_439 },
	},
}
export const jreTarget = (platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null => {
	const a = arch === "x64" ? "x64" : arch === "arm64" ? "aarch64" : null
	const o = platform === "linux" ? "linux" : platform === "darwin" ? "mac" : platform === "win32" ? "windows" : null
	return a && o ? `${a}-${o}` : null
}
const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

// routing: KiCad first (nothing is downloaded when neither this machine's KiCad 10 nor Docker can run its steps), then
// the jar and the JRE, each to a temporary name, checked, then moved in; the image pull last. Anything this call put
// down is removed again when a later step fails: no half-install.
async function installRouting(d: Required<InstallDeps>): Promise<{ installed: boolean; note: string }> {
	const home = d.home
	const pins = d.routingPins
	const jar = join(home, FREEROUTING_JAR)
	const java = join(home, jreJava())
	const kicad = await d.kicad()
	const docker = kicad.ok ? false : await d.dockerOk()
	if (!kicad.ok && !docker) throw new Error(`routing needs KiCad 10 for Freerouting's board steps and the fab checks: ${kicad.why}, and Docker isn't running for its image. Install KiCad 10 (https://www.kicad.org/download/) or Docker, then run setup routing again. Nothing was installed`)
	const target = jreTarget()
	const jre = target ? pins.jre[target] : undefined
	if (!jre) throw new Error(`no pinned Java 25 runtime for ${process.platform}-${process.arch}: nothing was installed`)
	const tools = join(home, "tools")
	mkdirSync(tools, { recursive: true })
	const made: string[] = []
	try {
		if (!existsSync(jar)) {
			d.log(`routing: Freerouting 2.5.0's jar, ${mb(pins.jar.bytes)}, from ${new URL(pins.jar.url).host}`)
			const part = `${jar}.part`
			writeFileSync(part, await fetchChecked(pins.jar.url, pins.jar.sha256, d))
			renameSync(part, jar)
			made.push(jar)
		}
		if (!existsSync(java)) {
			d.log(`routing: a Java 25 runtime (Adoptium Temurin JRE), ${mb(jre.bytes)}, from ${new URL(jre.url).host}`)
			const zip = jre.url.endsWith(".zip")
			const archive = join(tools, `jre-25.download${zip ? ".zip" : ".tar.gz"}`)
			const unpack = join(tools, "jre-25.installing")
			rmSync(unpack, { recursive: true, force: true })
			try {
				writeFileSync(archive, await fetchChecked(jre.url, jre.sha256, d))
				mkdirSync(unpack, { recursive: true })
				if ((await d.exec("tar", zip ? ["xf", archive, "-C", unpack] : ["xzf", archive, "-C", unpack])) !== 0) throw new Error("couldn't unpack the Java runtime")
				// One folder at the archive's top (jdk-25.0.5.1+2-jre): it becomes tools/jre-25.
				const top = readdirSync(unpack)
				if (top.length !== 1) throw new Error("the Java runtime's archive isn't one folder")
				rmSync(join(home, JRE_DIR), { recursive: true, force: true })
				renameSync(join(unpack, top[0]), join(home, JRE_DIR))
				made.push(join(home, JRE_DIR))
			} finally {
				rmSync(archive, { force: true })
				rmSync(unpack, { recursive: true, force: true })
			}
			if (!existsSync(java) || (await d.exec(java, ["-version"])) !== 0) {
				// The portable runtime doesn't start here (an old glibc, a locked-down /tmp): Docker's Java image instead.
				rmSync(join(home, JRE_DIR), { recursive: true, force: true })
				made.pop()
				if (!(await d.dockerOk())) throw new Error("the Java runtime doesn't start on this machine, and Docker isn't running for its image")
				d.log(`routing: the Java runtime doesn't start here, so Docker's ${JAVA_IMAGE} image instead (about 350 MB)`)
				if ((await d.exec("docker", ["pull", JAVA_IMAGE])) !== 0) throw new Error(`docker pull ${JAVA_IMAGE} failed`)
				writeFileSync(join(home, JAVA_DOCKER_MARK), `${JAVA_IMAGE}: the portable Java didn't start here\n`)
				made.push(join(home, JAVA_DOCKER_MARK))
			}
		}
		if (!kicad.ok) {
			d.log(`routing: KiCad 10 as Docker's ${KICAD_IMAGE} image, 2.6 GB (${kicad.why})`)
			if ((await d.exec("docker", ["pull", KICAD_IMAGE])) !== 0) throw new Error(`docker pull ${KICAD_IMAGE} failed`)
		}
	} catch (e) {
		for (const p of made) rmSync(p, { recursive: true, force: true })
		rmSync(`${jar}.part`, { force: true })
		throw e
	}
	return { installed: true, note: `Freerouting and its Java in ${tools}; KiCad 10: ${kicad.ok ? `yours (${kicad.version})` : `Docker's ${KICAD_IMAGE}`}` }
}

// Installs one domain into the tools home. Idempotent: an installed domain is left as it is.
export async function installDomain(domain: Domain, deps: InstallDeps = {}): Promise<{ installed: boolean; note: string }> {
	const d: Required<InstallDeps> = { home: deps.home ?? bringupHome(), log: deps.log ?? ((m) => console.error(m)), exec: deps.exec ?? execDefault, fetch: deps.fetch ?? fetch, routingPins: deps.routingPins ?? ROUTING_PINS, kicad: deps.kicad ?? (() => detectNativeKicad()), dockerOk: deps.dockerOk ?? dockerUsable }
	const home = d.home
	if (domain === "routing") {
		if (installedDomains(home).includes("routing")) return { installed: false, note: "routing tools already installed" }
		return installRouting(d)
	}
	if (domain === "board") {
		const dir = join(home, "tools", "node")
		if (existsSync(join(dir, "node_modules", ".bin", BIN.tsci))) return { installed: false, note: "board tools already installed" }
		mkdirSync(dir, { recursive: true })
		// The tested lockfile (src/setup/tools-node): its dependencies don't float.
		for (const f of ["package.json", "package-lock.json"]) copyFileSync(join(ROOT, "src", "setup", "tools-node", f), join(dir, f))
		d.log(`board: ${DOMAINS.board.what} into ${dir}`)
		// In the tools folder itself, not --prefix: macOS's npm read the folder's package.json and lock out of step through
		// --prefix ("Missing: node@ from lock file", OS smoke run 2), though the same lock installs cleanly here.
		const code = await d.exec("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir })
		if (code !== 0 || !existsSync(join(dir, "node_modules", ".bin", BIN.tsci))) throw new Error(`board tools didn't install (npm ci exited ${code})`)
		return { installed: true, note: `board tools in ${dir}` }
	}
	if (domain === "grblhal" || domain === "fluidnc" || domain === "marlin") {
		const src = CNC_SOURCES[domain]
		const pio = join(home, VENV.pio)
		if (!existsSync(pio)) throw new Error(`${domain} needs the firmware domain first: npx bringup-mcp setup firmware`)
		const have = installedDomains(home).includes(domain)
		if (have) return { installed: false, note: `${domain} already installed` }
		d.log(`${domain}: ${DOMAINS[domain].what} into ${join(home, src.dir)}`)
		if (!existsSync(join(home, src.dir, src.uses))) await pinnedClone(home, src, d)
		if (domain === "marlin") return { installed: true, note: `Marlin 2.1.3 in ${join(home, src.dir)} (GPLv3, local only)` }
		if (domain === "fluidnc") {
			if ((await d.exec(pio, ["pkg", "install", "-e", "wifi"], { cwd: join(home, src.dir), env: { PLATFORMIO_CORE_DIR: fluidncPioHome(existsSync(join(home, "tools")) ? realpathSync(join(home, "tools")) : join(home, "tools")) } })) !== 0) throw new Error("FluidNC's ESP32 platform didn't install (pio pkg install -e wifi)")
			return { installed: true, note: `FluidNC and its platform in ${join(home, src.dir)}` }
		}
		if (process.platform !== "linux") return { installed: true, note: `grblHAL in ${join(home, src.dir)}; the simulated machine needs Linux (Renode's portable build is Linux only), so it isn't installed here` }
		if (!existsSync(join(home, RENODE_BIN))) {
			const dir = join(home, "tools", "renode")
			mkdirSync(dir, { recursive: true })
			const archive = join(dir, "renode-1.17.0.linux-portable.tar.gz")
			writeFileSync(archive, await fetchChecked(RENODE_TGZ, RENODE_SHA256, d))
			const code = await d.exec("tar", ["xzf", archive, "-C", dir])
			rmSync(archive, { force: true })
			if (code !== 0 || !existsSync(join(home, RENODE_BIN))) throw new Error("Renode 1.17 didn't unpack")
		}
		return { installed: true, note: `grblHAL and Renode in ${join(home, "tools")}` }
	}
	const venv = join(home, ".venv")
	const python = join(home, VENV.python)
	const uv = await ensureUv(home, d)
	if (!existsSync(python)) {
		d.log(`python 3.12: creating ${venv}`)
		if ((await d.exec(uv, ["venv", "-q", "--python", "3.12", venv])) !== 0) throw new Error("couldn't create the Python environment")
	}
	if (domain === "sim") {
		const hasMujoco = (await d.exec(python, ["-c", "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('mujoco') else 1)"])) === 0
		const slirp = process.platform !== "linux" || existsSync(join(home, "tools", "qemu", "lib", "libslirp.so.0"))
		if (hasMujoco && slirp && existsSync(join(home, QEMU_BINS.riscv32)) && existsSync(join(home, QEMU_BINS.xtensa))) return { installed: false, note: "sim tools already installed" }
		d.log(`sim: ${DOMAINS.sim.what} into ${home}`)
		if (!hasMujoco && (await d.exec(uv, ["pip", "install", "-q", "--python", python, "mujoco==3.17.0"])) !== 0) throw new Error("MuJoCo didn't install")
		await installQemu(home, d)
		const qemu = join(home, QEMU_BINS.riscv32)
		const runs = (await d.exec(qemu, ["--version"], { env: { LD_LIBRARY_PATH: join(home, "tools", "qemu", "lib") } })) === 0
		return { installed: true, note: runs ? `sim tools in ${home}` : `sim tools installed, but QEMU doesn't start here${process.platform === "win32" ? ` (${qemu} --version failed)` : `: it needs ${DOMAINS.sim.needs}`}` }
	}
	const pkgs = domain === "case" ? ["build123d==0.13.0"] : ["platformio==6.2.0"]
	const marker = domain === "case" ? python : join(home, VENV.pio)
	if (domain === "firmware" && existsSync(marker)) return { installed: false, note: "firmware tools already installed" }
	if (domain === "case" && (await d.exec(python, ["-c", "import build123d"])) === 0) return { installed: false, note: "case tools already installed" }
	d.log(`${domain}: ${DOMAINS[domain].what} into ${venv}`)
	if ((await d.exec(uv, ["pip", "install", "-q", "--python", python, ...pkgs])) !== 0) throw new Error(`${domain} tools didn't install`)
	if (domain === "case" && (await d.exec(python, ["-c", "import build123d"])) !== 0) {
		// Installed, but the CAD kernel can't load: almost always the system's libGL (a minimal Linux has none).
		return { installed: true, note: `case tools installed, but the CAD kernel can't load here: it needs ${DOMAINS.case.needs}` }
	}
	return { installed: true, note: `${domain} tools in ${venv}` }
}

// What `setup` with no domain prints: each domain on one line, whether it's installed here, its size and time, what it
// gives, then the commands (a newcomer's read, 27 Nov 2026: three 250-character lines, no word on what was already
// installed, and "all" never explained).
const SHORT: Record<Domain, string> = {
	board: "a routed board, its fab files and pictures of it",
	routing: "the boards tscircuit can't finish, routed; KiCad's fab checks",
	case: "the case or chassis as STEP and STL, a robot's 3D pictures",
	firmware: "firmware built against the board's real pin map",
	sim: "a robot's firmware in QEMU driving its MuJoCo model",
	grblhal: "a grblHAL CNC's own firmware, and its machine simulated (Linux)",
	fluidnc: "a FluidNC CNC's own firmware with its config in flash",
	marlin: "a 3D printer's own Marlin firmware",
}
// What a first design needs, before this machine has any (BRI-33): the board with its routing (one pair, so a first
// board is routed on the best path), the case and firmware; sim for a robot, a CNC pack for a machine on its firmware.
export const FIRST_DESIGN: Domain[] = ["board", "routing", "case", "firmware"]
const NOT_YET: Partial<Record<Domain, string>> = { routing: "offered with the board, for a design that has one", sim: "offered for a robot" }
// The domains to offer, in listing order: what this machine's designs need (src/setup/design-needs.ts), or a first
// design's when it has none.
export const offered = (mine: DesignNeeds): Domain[] => [...GENERAL_DOMAINS, ...CNC_DOMAINS].filter((d) => (mine.designs ? d in mine.needs : FIRST_DESIGN.includes(d)))

export function setupListing(home = bringupHome(), mine: DesignNeeds = designNeeds()): string {
	const have = new Set(installedDomains(home))
	const all = GENERAL_DOMAINS
	const want = new Set(offered(mine))
	const size = (d: Domain) => d === "routing" ? "~125 MB-2.7 GB" : (DOMAINS[d].sizeMb >= 1000 ? `~${(DOMAINS[d].sizeMb / 1000).toFixed(1)} GB` : `~${DOMAINS[d].sizeMb} MB`)
	// A CNC pack that's here says what it takes on disk, measured (BRI-33): what removing it frees.
	const held = (d: Domain) => (isPack(d) ? packBytes(d, home) : 0)
	// A domain no design here needs says when it will be offered.
	const later = (d: Domain) => (have.has(d) || held(d) || want.has(d) ? "" : `  (${NOT_YET[d] ?? (isPack(d) ? "offered for a machine on it" : "none of your designs needs it yet")})`)
	const row = (d: Domain) => `  ${d.padEnd(9)} ${(have.has(d) ? "installed" : held(d) ? "partly there" : "not installed").padEnd(14)} ${(held(d) ? `${human(held(d))} on disk` : `${size(d)}, ~${DOMAINS[d].seconds} s`).padEnd(16)} ${SHORT[d]}${later(d)}`
	const rows = all.map(row)
	const missing = [...all, ...CNC_DOMAINS].filter((d) => want.has(d) && !have.has(d))
	const names = (ds: Domain[]) => (ds.length > 1 ? `${ds.slice(0, -1).join(", ")} and ${ds.at(-1)}` : ds.join(""))
	return [
		`${PRODUCT}'s tools, each installed once into ${home} (pinned versions, nothing system-wide):`,
		mine.designs
			? `Your ${mine.designs} design${mine.designs > 1 ? "s" : ""} on this machine need ${names(offered(mine))}; setup offers only those.`
			: `No designs on this machine yet: a first design needs ${names(FIRST_DESIGN)}; sim is offered for a robot, a CNC pack for a machine on its firmware.`,
		"",
		...rows,
		"           (firmware's first build then downloads the chip's compiler: ~1 GB more, 2.5-3 min, once)",
		"",
		missing.length
			? `Install:  npx bringup-mcp setup ${missing.join(" ")}${missing.length > 1 ? `      (or one at a time; "all" installs every domain above)` : ""}`
			: mine.designs ? "Everything your designs need is installed." : "Everything a first design needs is installed.",
		"Without a domain's tools, designs still run: those parts are stubbed and the run's summary says which command builds them.",
		"",
		"For CNC machines and 3D printers only (not in \"all\"; each needs firmware first, and is pulled for a machine on that firmware):",
		...CNC_DOMAINS.map(row),
		`           (install one by name: npx bringup-mcp setup grblhal | fluidnc | marlin${process.platform === "linux" ? "" : "; grblHAL's simulated machine needs Linux"})`,
		...(CNC_DOMAINS.some(held) ? [`Remove:   npx bringup-mcp setup remove ${CNC_DOMAINS.filter(held).join(" ")}      (frees that space; install it again by name when a design needs it)`] : []),
	].join("\n")
}

// `npx bringup-mcp setup [board|case|firmware|sim|all|grblhal|fluidnc|marlin]`: what each would download, then the install;
// `setup remove <pack>` removes a CNC or printer pack (BRI-33). With no domain it
// only lists them, so nothing is downloaded by accident.
export async function setupCli(args: string[]): Promise<number> {
	const asked = args.filter((a) => !a.startsWith("-"))
	if (asked[0] === "remove") return removeCli(asked.slice(1))
	const known = [...GENERAL_DOMAINS, ...CNC_DOMAINS]
	const picked = asked.includes("all") ? GENERAL_DOMAINS : (asked.filter((a) => known.includes(a as Domain)) as Domain[])
	const unknown = asked.filter((a) => a !== "all" && !known.includes(a as Domain))
	if (!picked.length || unknown.length) {
		console.error(`${unknown.length ? `unknown domain: ${unknown.join(", ")}\n\n` : ""}${setupListing()}`)
		return unknown.length ? 2 : 0
	}
	let failed = false
	for (const dm of picked) {
		const t = Date.now()
		try {
			const r = await installDomain(dm)
			console.error(`${dm}: ${r.note}${r.installed ? ` (${Math.round((Date.now() - t) / 1000)} s)` : ""}`)
			// The board's second half, offered with its size (BRI-33): without it, a board tscircuit can't finish fails.
			// The board's pair: offered whenever the board is (design-needs.ts).
			if (dm === "board" && !picked.includes("routing") && !installedDomains().includes("routing") && offered(designNeeds()).includes("routing")) console.error(`routing: not installed. Boards tscircuit's router can't finish need it, and the order checklist's fab checks too: ${describeDomain("routing")}. Install: npx bringup-mcp setup routing`)
		} catch (e) {
			failed = true
			console.error(`${dm}: ${(e as Error).message}`)
		}
	}
	return failed ? 1 : 0
}

// BRI-33: a CNC pack takes only its own folders in the tools home, so it can be removed as it came (the user, 27 Nov
// 2026: "we should not clutter user's PC"). grblHAL's Renode goes with it (the pack brought it; a chip simulated in
// Renode installs it again with the pack). Not here: a chip's PlatformIO platform in ~/.platformio, shared by every
// design on that chip (PlatformIO's own `pio pkg uninstall` removes it), and the general domains, which share one
// Python environment.
export const PACK_DIRS: Record<"grblhal" | "fluidnc" | "marlin", string[]> = {
	grblhal: [CNC_SOURCES.grblhal.dir, "tools/renode"],
	fluidnc: [CNC_SOURCES.fluidnc.dir, "tools/pio-fluidnc"],
	marlin: [CNC_SOURCES.marlin.dir],
}
const isPack = (d: string): d is keyof typeof PACK_DIRS => Object.hasOwn(PACK_DIRS, d)

// Bytes a folder takes, links not followed (a link counts as itself); 0 when it isn't there.
export function diskBytes(path: string): number {
	let st
	try { st = lstatSync(path) } catch { return 0 }
	if (!st.isDirectory()) return st.size
	let n = 0
	for (const e of readdirSync(path)) n += diskBytes(join(path, e))
	return n
}
const human = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} kB`)
export const packBytes = (pack: keyof typeof PACK_DIRS, home = bringupHome()): number => PACK_DIRS[pack].reduce((n, d) => n + diskBytes(join(home, d)), 0)

// Removes a CNC pack's folders (and a half-finished install of it). Returns what it freed.
export function removePack(pack: keyof typeof PACK_DIRS, home = bringupHome()): { removed: boolean; bytes: number } {
	const bytes = packBytes(pack, home) + PACK_DIRS[pack].reduce((n, d) => n + diskBytes(join(home, `${d}.installing`)), 0)
	if (!bytes) return { removed: false, bytes: 0 }
	for (const d of PACK_DIRS[pack]) for (const p of [d, `${d}.installing`]) rmSync(join(home, p), { recursive: true, force: true })
	return { removed: true, bytes }
}

// `setup remove <pack>...`: CNC packs only; anything else says why not.
function removeCli(names: string[]): number {
	if (!names.length || names.some((n) => !isPack(n))) {
		const bad = names.filter((n) => !isPack(n))
		console.error(`${bad.length ? `can't remove ${bad.join(", ")}: ` : ""}setup remove takes the CNC and printer packs (${CNC_DOMAINS.join(", ")}). The board, case, firmware and sim tools share one environment in ${bringupHome()}: delete that folder to remove them all.`)
		return 2
	}
	for (const n of names as (keyof typeof PACK_DIRS)[]) {
		const r = removePack(n)
		console.error(r.removed ? `${n}: removed, ${human(r.bytes)} freed` : `${n}: not installed, nothing to remove`)
	}
	return 0
}

// For tests and doctor: the domains installed in a tools home.
// FluidNC's platform, the version its platformio.ini pins, in its own PlatformIO home.
function fluidncPlatformInstalled(home: string): boolean {
	try {
		return String(JSON.parse(readFileSync(join(fluidncPioHome(join(home, "tools")), "platforms/espressif32/platform.json"), "utf8")).version).startsWith("55.03.39")
	} catch {
		return false
	}
}
export function installedDomains(home = bringupHome()): Domain[] {
	const out: Domain[] = []
	if (existsSync(join(home, "tools", "node", "node_modules", ".bin", BIN.tsci))) out.push("board")
	// Its jar and Java in the tools home; KiCad 10 (the machine's or the image) is checked when it installs and at each
	// build (freerouting.ts routingReady).
	if (existsSync(join(home, FREEROUTING_JAR)) && (existsSync(join(home, jreJava())) || existsSync(join(home, JAVA_DOCKER_MARK)))) out.push("routing")
	const lib = join(home, ".venv", "lib")
	// Linux and macOS: .venv/lib/python3.12/site-packages; Windows: .venv/Lib/site-packages.
	const site = existsSync(lib) ? [join(lib, "site-packages"), ...readdirSync(lib).map((v) => join(lib, v, "site-packages"))] : []
	if (site.some((p) => existsSync(join(p, "build123d")))) out.push("case")
	if (existsSync(join(home, VENV.pio))) out.push("firmware")
	if (site.some((p) => existsSync(join(p, "mujoco"))) && existsSync(join(home, QEMU_BINS.riscv32))) out.push("sim")
	// A CNC pack by the files its builds use, so a half-finished clone isn't "installed": grblHAL's driver (and Renode on
	// Linux), FluidNC's sources and its pinned platform.
	const g = CNC_SOURCES.grblhal, f = CNC_SOURCES.fluidnc
	if (existsSync(join(home, g.dir, "platformio.ini")) && existsSync(join(home, g.dir, g.uses)) && (process.platform !== "linux" || existsSync(join(home, RENODE_BIN)))) out.push("grblhal")
	if (existsSync(join(home, f.dir, "platformio.ini")) && existsSync(join(home, f.dir, f.uses)) && fluidncPlatformInstalled(home)) out.push("fluidnc")
	const mr = CNC_SOURCES.marlin
	if (existsSync(join(home, mr.dir, "platformio.ini")) && existsSync(join(home, mr.dir, mr.uses))) out.push("marlin")
	return out
}
