# Oposum Studio

Oposum Studio is the hosted web page for your runs: watch a design build live, open it in 3D, follow the build guide,
and (on a paid plan) edit, simulate and debug it. The engine, the MCP server, the CLI and every file a run writes stay
free and on your machine; Studio only shows what your machine sends it.

## Connect this machine

```bash
npx -y bringup-mcp connect --url https://studio.oposum.dev
```

One command, each step skipped when it is already done: it connects this machine to Studio (the login below), adds
Oposum to your AI agents (Claude Code, Cursor, VS Code, Windsurf, Claude Desktop, Codex CLI, Gemini CLI; it asks
which, or `--clients=cursor,codex`), offers the board tools (about 1 GB, once; `--no-tools` skips them), then keeps
this machine listening for Studio's commands until Ctrl-C (`--no-listen` stops after the setup; `--yes` answers every
question with yes). An AI agent with Oposum open listens too; `npx -y bringup-mcp listen` only listens. A "no" you
type (the board tools, an agent you leave out) is remembered in `~/.bringup/connect-choices.json` and not asked
again; `--yes` or `--clients=` undo it, and installing the board tools clears theirs.

Run by a service, a script or an AI agent (no terminal to ask on), `connect` changes no AI agent's settings: it says
which agents it would add Oposum to and goes on to the login and listening. Pass `--yes` (every agent found) or
`--clients=` with the agents you want to have them added (or use `npx -y bringup-mcp listen`, which sets up nothing). When an AI agent's Oposum server is already listening for this
machine, `connect` and `listen` say so and exit 0 (not a failure; a service that restarts on failure won't restart).

By hand, the same steps: `npx -y bringup-mcp login --url https://studio.oposum.dev`, then Oposum in your agent
([mcp.md](mcp.md#install)) and `npx -y bringup-mcp setup board`.

From 0.4.2, where a browser can open on this machine, the login opens Studio's approval page there: approve it while
signed in, and Studio sends that browser back to this machine to finish; there is no code to type. It names this
machine, where the request came from, and says designs on Free are public. Without a browser (a remote shell), or if
the approval doesn't come back within 10 minutes (a browser that blocks the page from reaching this machine), it prints a
code to type at Studio's pair page instead, as 0.4.1 always does. To keep it from opening a browser, set
`BRINGUP_NO_BROWSER=1` (or `BROWSER=true`): it then prints the code to type, as without a browser. When this machine gets linked, or linked to a
different account, your desktop says so in a notification of its own.

From inside your AI agent (0.4.2): ask it to link this machine to Studio. Its `studio_login` tool opens the same approval
page in a browser on this machine; nothing passes through the agent to copy. Without a browser it asks you to run
`npx -y bringup-mcp connect` in your own terminal.

The token is saved in `~/.bringup/studio.json` (readable only by you, mode 0600) and is never printed. `npx -y bringup-mcp logout`
removes it. Runs started through the MCP server (from Claude Code, Cursor or any other AI agent) stream too. A self-hosted Studio: its own address
after `--url`, or set `BRINGUP_STUDIO_URL`.

<details><summary>From source</summary>

In a clone of the repository, the same login and logout are `npm run bringup -- login --url https://studio.oposum.dev`
and `npm run bringup -- logout`.

</details>

## What streams

While you're logged in, every run streams to Studio as it happens: the trace, the contract on each revision, the
reports, and the built files (board, case, printed parts, pictures). Build caches and large files stay local: a
firmware build's `.pio` folder, `node_modules`, a package's `.work`, linker outputs (`*.elf`), firmware images over 4 MB
and anything over 32 MB. A growing file such as `trace.jsonl` is sent as its new lines only.

What you do in Studio comes back as lines in the run's own files, exactly as the CLI writes them: change requests
(`requests.jsonl`), decisions on held changes (`decisions.jsonl`), pause and resume (`steer.jsonl`), drift actions
(`drift-actions.jsonl`) and a system's requests (`system-requests.jsonl`). Nothing else on your machine is written, and
nothing listens on your machine: the connector only makes outgoing HTTPS requests. (From 0.4.2 the one exception is while
you link it: a listener on 127.0.0.1, this machine only, waits a few minutes for the approval to come back, then closes.)

## Keep a run local

```bash
npm run bringup -- briefs/logger.md --mock --offline
```

`--offline` keeps that run off Studio. Without a token nothing is sent at all.

## When Studio is unreachable

The run goes on. The connector says once that Studio is unreachable, retries with a growing wait (up to 30 s), and when
Studio is back it sends whatever changed meanwhile, from the run folder itself.
