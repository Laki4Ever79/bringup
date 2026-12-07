#!/usr/bin/env node
// `npx bringup-mcp`: Oposum's MCP server on stdio (docs/mcp.md). The sources are TypeScript, run through tsx.
// `npx bringup-mcp setup <board|case|firmware|sim|all>`: installs one domain's tools into ~/.bringup (src/setup/domains.ts).
// `npx bringup-mcp connect [--url <studio>]`: sets up what's missing (login, Oposum in your AI agents, the board tools),
// then keeps this machine listening for Studio (src/connector/connect.ts); `listen` only listens. `login` / `logout`:
// the login step alone (src/connector/cli.ts).
// `npx bringup-mcp bench-stream <design folder> <device>` / `bench-log <design folder> <log>`: the real robot's serial
// log, saved in the design and read for what it shows (src/bench/cli.ts).
import { register } from "tsx/esm/api"
import { PRODUCT, STUDIO } from "../src/brand/names.js"

// S51: no tsconfig: tsx would otherwise take the one in the folder we start in (any project the client opened). Nothing
// in ours changes how the sources run.
register({ tsconfig: false })
// Model keys from ~/.bringup/.env (or a git checkout's own), never the working folder's .env (BRI-136, src/env/load-env.ts).
await import("../src/env/load-env.ts")
if (["--help", "-h", "help"].includes(process.argv[2])) {
	// A person typing it, not an MCP client (which starts it with no arguments): without this it started the server and
	// waited silently on stdin.
	console.log(`bringup-mcp: ${PRODUCT} for your AI agent (Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini…), over MCP.

  npx -y bringup-mcp connect --url <studio>   start here: sets up what's missing (connects this machine to ${STUDIO},
                                       adds Oposum to your AI agents, offers the board tools), then keeps this machine
                                       listening for ${STUDIO} until Ctrl-C (--yes, --clients=a,b, --no-tools, --no-listen)
  npx bringup-mcp listen               listen only: take ${STUDIO}'s commands for this machine until Ctrl-C, no setup
  npx bringup-mcp                      the MCP server on stdio (what your AI agent starts)
  npx -y bringup-mcp ai [choice]       choose this machine's AI: claude (Pro/Max), anthropic, openai, gemini,
                                       openrouter or ollama; a key is asked for, checked and kept in ~/.bringup/.env
  npx bringup-mcp add <client>         put Oposum in one agent: claude-code, cursor, vscode, windsurf, claude-desktop,
                                       codex or gemini (--print: show it instead)
  npx bringup-mcp shops <command>      your own DigiKey or Mouser API key: live prices on this machine only
                                       (shops add digikey, shops price NE555P, shops remove mouser)
  npx bringup-mcp setup [domain...]    list the hardware tools, or install board, case, firmware, sim or all
  npx bringup-mcp login --url <studio> connect this machine to ${STUDIO} only; logout disconnects
  npx bringup-mcp bench-log <design> <log>   read a real board's serial log into its design

Docs: https://github.com/Laki4Ever79/bringup/blob/main/docs/mcp.md`)
	process.exit(0)
} else if (process.argv[2] === "ai") {
	// This machine's AI: a Claude login, an API key (hidden prompt, saved in ~/.bringup/.env) or a local model (src/setup/ai.ts).
	const { aiCli } = await import("../src/setup/ai.ts")
	process.exit(await aiCli(process.argv.slice(3)))
} else if (process.argv[2] === "shops") {
	// The user's own distributor API keys (hidden prompt, ~/.bringup/.env; their answers stay on this machine): src/setup/shops.ts.
	const { shopsCli } = await import("../src/setup/shops.ts")
	process.exit(await shopsCli(process.argv.slice(3)))
} else if (process.argv[2] === "add") {
	// Oposum's server in an MCP client: a config file, or the client's own `mcp add` (src/setup/clients.ts).
	const { addCli } = await import("../src/setup/clients.ts")
	process.exit(await addCli(process.argv.slice(3)))
} else if (process.argv[2] === "setup") {
	const { setupCli } = await import("../src/setup/domains.ts")
	process.exit(await setupCli(process.argv.slice(3)))
} else if (["login", "logout", "connect", "listen", "approve", "studio-runs"].includes(process.argv[2])) {
	// Connect this machine to Oposum Studio (docs/studio.md): every run, the MCP's included, then streams there.
	const { connectorCli } = await import("../src/connector/cli.ts")
	process.exit(await connectorCli(process.argv.slice(2)))
} else if (process.argv[2] === "bench-stream" || process.argv[2] === "bench-send" || process.argv[2] === "bench-log") {
	const { benchCli } = await import("../src/bench/cli.ts")
	process.exit(await benchCli(process.argv.slice(2)))
} else await import("../src/mcp/cli.ts")
