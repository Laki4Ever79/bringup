# Changelog

## 0.4.3 (7 Dec 2026)

### Release notes: what changes for you
- **Link Studio from Claude Code without a browser.** Ask your agent to link this machine to Oposum Studio on a machine
  with no browser (a remote shell), and Claude Code 2.1.337 or newer shows you a one-time code in its own prompt. You
  type it on Studio's /pair page, signed in. The agent is only told "waiting"; this tool never puts the code in the AI
  model's context (checked in Claude Code, interactive and `-p`). Declining or closing the prompt cancels the code on
  Studio at once. Other AI apps aren't checked yet, so they keep the old answer: run `npx -y bringup-mcp connect` in
  your own terminal. `BRINGUP_PROMPT_CODE=0` turns the prompt off; `=1` turns it on for an unchecked app, at your own
  risk, with a warning in its MCP log.
- **Login says who you're linked as.** `login`, `connect` and the agent's link now name your account (your GitHub
  login), not an internal id, and say how to unlink if it's the wrong one.
- **Clearer `add` for an AI app that isn't installed.** `npx bringup-mcp add codex` (or `gemini`) without that app now
  says it isn't installed and gives the line to run later, instead of "exited 127".
- **The design's cost, whole.** Studio's page and the report give the design's cost as code priced it: the board's parts
  at JLCPCB's assembly prices, JLCPCB's fees (an estimate), and the bought and printed parts, each line with its own
  price or why it's unpriced, never a bare total. A change request shows the cost before and after.
- **No more timeouts on slow tools in your AI app.** A first export in Docker takes minutes, and a robot's overview
  pictures about a minute on a Mac, past the 60 s many apps allow a tool call. Every tool now answers "working" after
  40 s and keeps going; the agent calls it again with the same arguments for the result, without starting it twice.
  An unfinished run's `design_status` also says it stopped with its server and to start it again.
- **Only shops whose terms allow it.** Shops whose terms forbid automated use are no longer read or linked; their parts
  move to shops that allow it, and the total says which lines it leaves out.
- **Live prices from your shop keys.** With a DigiKey or Mouser key saved, opening a part in the local hub shows that shop's live price and stock, named as the shop's and timed; `npx -y bringup-mcp shops price <part>` does the same in the terminal. Lookups are spaced one a second per shop, and at most 200 a day per shop; nothing is kept, put in the design or sent to Studio. Not yet tried in a browser with a real key.
- **Your own shop keys.** `npx -y bringup-mcp shops add digikey` (or `mouser`) saves your own distributor API key the way `ai` saves an AI key: hidden prompt, checked with one lookup, kept in ~/.bringup/.env. Their terms don't allow keeping or sharing what the API answers, so those figures stay on your machine. Learned parts no longer keep DigiKey or Mouser listings for the same reason.
- **Set up now, link later.** `BRINGUP_NO_CONNECT=1` before the one-line installer sets up Node (and your AI) and prints the line to link the machine later, for a headless machine or CI.
- **How to report a security problem.** [SECURITY.md](SECURITY.md) and Studio's /security page: report privately through GitHub, a first answer within 7 days, an assessment within 14, a fix and advisory within 90.
- **One line sets up a new computer.** Studio's welcome page now starts each system's guide with one command:
  `curl -fsSL https://studio.oposum.dev/install.sh | sh` on macOS and Linux, `irm https://studio.oposum.dev/install.ps1 | iex`
  in Windows PowerShell. With no admin password, it installs Node.js 22 in your own folders when the computer has no
  recent one: an exact release, checked against the checksum Studio pins for it. It asks which AI to use (or lets you skip), links the computer to
  Studio, and prints how to undo it all. The step-by-step guide stays, folded below it.
- **`ai` no longer hangs when no key arrives** (no terminal, an empty pipe): it says no key was given and saves nothing.

## 0.4.2 (4 Dec 2026)

### Release notes: what changes for you
- **Link this machine to Oposum Studio from inside your AI agent.** Ask your agent to link it, and the new MCP tool
  `studio_login` opens a browser window on this machine where you approve, signed in as yourself; there is nothing to
  copy, so an MCP you added by hand (`claude mcp add`, `codex mcp add`) can link too. Once linked, Oposum listens for
  Studio while your agent is open, and stops when you log out or the link is revoked. On a remote shell it asks you to
  run `connect` in your own terminal instead.
- **`connect` and `login` link through the browser on this machine** when one can open, with no code to type. Without
  a browser, the code to type elsewhere stays.
- **Every sign-in says first that designs on Free are public,** and your desktop (not your agent) tells you whenever
  this machine gets linked to an account, or to a different one.
- **When your paid Studio plan ends, nothing is made public behind your back.** New designs from this machine are kept
  private until you say OK once on your Studio account page; after that, new designs start public, as on Free. The
  designs you have that are private stay private, and stay fully yours: you can still open, change, download and delete
  them, or make one public yourself. Only their share links pause until you renew. The first sync after your plan or
  pass ends, this machine tells you so and points you to the account page. It says so once per change, and again only
  if you pay and it ends again.
- **Set up your AI key in one command:** `npx -y bringup-mcp ai <choice>` asks for the key without showing it,
  checks it with a free request to the provider, and saves it to `~/.bringup/.env` (readable by you only). It will not
  take a key typed on the command line. Studio then shows whether a linked machine has its AI set up.
- **No browser approval within 10 minutes?** That is as long as Studio keeps the request, so a first GitHub sign-in
  fits. After that the page says the link has expired and to run the command again, and `connect` and `login` in a
  terminal fall back to the code to type elsewhere. `studio_login` in your agent never shows a code: it asks you to run `connect` instead.
- **Your design's Studio link:** `design_status` and `run_summary` give a `studio` field: the design's address on
  Studio when this machine is linked and the design streamed there; otherwise how to link.

### Designs and runs
- **See the solution before you pay for it.** The plan a real-model run starts from (`plan_design`, the CLI's plan,
  Studio's plan) now carries a free draft: the closest reference design's parts, the smallest board those parts could
  take, and a robot's figures. Each is labelled a draft estimate: the run's agents decide, so parts can change and the
  board can grow. Plain code, no model call. `plan_design` adds a `draft` field; its input is unchanged.
- **3D printers get Marlin firmware built for their board.** A printer design now builds Marlin from its contract:
  the pin map and configuration edits for its board, built in a copy of the Marlin source (`npx -y bringup-mcp setup marlin`
  installs it), with Marlin's GPL notice beside the firmware. See docs/printer.md.
- Finding the smallest board a design's parts fit lays the board out far fewer times, so large boards (a printer's,
  a CNC's) are checked much faster.
- A board that grows after its layout is placed again inside the case's outline, so it no longer runs into the case
  or the frame.
- The DC barrel jack (DC-091) and the 2×3 Mini-Fit header have their pads where their drawings put them; before,
  every pin sat at the part's centre.
- A robot arm's servo supply module (D36V50F5) sits off the board: two screw terminals and an enable header take its
  place.
- Capacitors that belong next to a chip's pin are moved next to it first, before the rest of the layout changes.
- On 4-layer boards, ground is fanned out to its plane before the autorouter runs, so dense boards route more often.
- A connector placed on no valid board edge gets a plain error naming it.
- Part bodies (length, width, height) come from each part's own datasheet drawing.
- The product's name in the MCP's setup messages, the report and the npm description is Oposum.

### Security
- Part numbers, values, footprints, LCSC numbers, rail and net names and connector kinds must each be one printable
  line: a design can't slip a line break or control character into the files made from them. The SPICE deck writes
  text only as comments and numbers only when finite, ngspice runs in a scratch folder with no network, and a CSV
  cell never starts a formula. Part numbers may be up to 160 characters, and an adopted KiCad project's
  library-qualified footprints (`Lib:Name`) are accepted.
- The secret scan reads more kinds of git data (unreferenced objects and bundles) instead of passing over them, and
  charges that work to the scan's budget first.
- **Keys in a project `.env` now go in `~/.bringup/.env` or the environment.** Oposum no longer reads keys or settings
  from a `.env` in the folder you run it from; this closes a working-folder settings issue present in 0.4.1.

## 0.4.1 (2 Dec 2026)

### Release notes: what changes for you
- **`connect` without a terminal no longer adds Oposum to your AI agents.** A script or CI job that ran `connect` and
  relied on it now needs `--yes` (every agent found) or `--clients=<list>` (the ones named).
- **Agent config backups are now `<file>.bringup-<date>.bak`,** written once: the first original is kept, never
  overwritten by a later run. Configs are changed in place, atomically.
- **A spend cap for a run:** `--max-cost <usd>` on the CLI, `maxCostUsd` on the MCP's `start_design` and
  `continue_design`. Before a model call that would pass it, the run stops as "needs you" and says so. Without it
  nothing changes.

### Designs and runs
- A run that keeps going round without clearing any of its open problems stops and asks you, instead of spending on
  iterations that change nothing.
- A part's reason says what the part does in plain words and no longer quotes your brief; reasons read back over the MCP
  are shown without brief quotes too.
- A 3D printer's own checks: thermal runaway, the hotend fan, heater switches and the bed plug.
- More footprints drawn from their makers' own land patterns.

### Security
- Pairing with Studio: answers from Studio are bounded, and Studio's text is printed and saved as printable text only.
- The connector and the agent-config writer are hardened: links and refused replaces leave a config file alone.
- Studio's GitHub webhook acts on a removal only after GitHub confirms it.
- Generated code: names and values from a system spec or a contract read from disk are checked where they enter (the
  spec check, the board's link check, and a full shape check, reference designators and signal names included, for
  every contract read from a file). The firmware headers, link code, DSDL files, grblHAL settings, FluidNC config, the
  Python reader, the compliance list, the board's circuit file and the ROS package write them only as checked names,
  checked numbers or escaped text. `bringup ros` checks the run's contract and chassis spec first, and the assembly
  pictures read only files inside their own folder.
- A system started from Studio, free draft or real, needs your yes on the machine, and a yes is for one mode: a yes
  given for a free draft never starts a real-model run, and a real run's yes is never spent on a free draft.
- The secret scan keeps a bounded budget per synced file and per account, at every archive depth.

## 0.4.0 (2 Dec 2026)

**One command to connect, and any AI agent.** `npx -y bringup-mcp connect` sets up what's missing (the login to Oposum
Studio, Oposum in your AI agents, the board tools) and then listens for Studio; `listen` is listen-only. It works with
Claude Code, Codex, Gemini and the config-file agents (Cursor, VS Code, Windsurf, Claude Desktop), and a no is
remembered.

- **Team part libraries:** a team's `oposum-library/` folder (or its GitHub repo, through Studio) with preferred and
  banned parts. The catalog takes preferred parts first and drops banned ones; plain checks flag off-library parts.
  Owner, admin and member roles in Studio.
- **Design history:** every settled revision is committed into the run's own local git repository, with its changes
  and checks; `design_history` lists them over the MCP.
- **The secret scan reads archives:** zip and tar members, compressed streams and git packs are scanned file by file,
  and formats it can't read are held, not passed.
- Warnings never hold a design: packaging, reviews and change control count only blocking findings.
- Studio: readers of a shared design get only what an allowlist names (parts, events, files); the plan drawing works on
  a phone.

## 0.3.0 (1 Dec 2026)

**Your machine, connected to Oposum Studio.** `npx bringup-mcp login` pairs this computer with Studio, and runs the MCP
starts stream to it. Studio can plan, start and continue designs on your machine, but nothing that spends runs without
your yes there (`bringup approve <plan>`), within this machine's own daily limits (`bringup studio-runs`).

- What leaves your machine is cleaned first: the home folder, user and host names and the run's own path are stripped
  from text files; build and install trees and logs never sync; firmware passwords and secret files are held.
- A built firmware image carries no path of the machine that built it.
- Studio's copy of a design never supplies the firmware your machine builds.
- `bringup logout` cancels the machine's token in Studio.
- Boards: no copper under a part whose datasheet forbids it, shown as a named zone on the close-up and a warning in
  the report.
- Includes everything listed under 0.2.4, which was not published on its own.

## 0.2.4 (not published on its own; shipped in 0.3.0)

**A new name: Oposum** (was Bringup), coming soon at oposum.dev, with Oposum Studio at studio.oposum.dev. Every page and the docs use it; the npm package, the commands, the MCP
server name and the `BRINGUP_*` settings keep their names for now and will gain compatible new ones in a later release.

**See the design move, and see what a change did.** A robot's simulation, an arm's pick-and-place and a CNC's toolpath
now come back as pictures and a GIF; one call shows the whole design in one image, another the design before and after
a change. Tested on Linux, macOS and Windows: the npm package through a newcomer's path, and the rover's simulated drive
with its pictures and overview from the repository.

### For Claude Code and other MCP clients
- `npx bringup-mcp add <claude-desktop|cursor|vscode|windsurf>` writes the server into that app's config (your other
  servers kept, the old file saved as `.bak`, a file with comments left alone and the snippet printed; on Windows the
  `cmd /c npx` form). Each client's file and entry are in docs/mcp.md.
- `get_pictures` returns each simulation's verdict, and with `drive: true` pictures of it moving: a rover on its course
  (from above with its path, frames following it, a GIF), an arm picking and placing cubes (pick, carry, drop, where each
  cube landed, a GIF), a CNC's toolpath (on a millimetre grid with the bed, from the side, a GIF).
- `get_pictures` with `overview: true`: the board, the assembly and the motion side by side in one image, the motion
  labelled with its verdict.
- `get_pictures` with `compare: true`: the design before and after the last change request (or any two revisions), the
  panels that changed framed, and one line of what changed (a rover made 2 cm narrower: "drive pass → pass; drive track:
  110 → 90 mm, chassis plate 2: 96 → 76 mm").
- `run_summary` lists each change request's outcome; one that changed nothing says **not done** and why.

### Tools
- `npx bringup-mcp setup sim`: MuJoCo and Espressif's QEMU for your system, pinned and checksum-checked, so a robot's own
  firmware drives its physics model. On Linux and macOS QEMU needs a few system libraries; `setup sim` names them when they're missing (that message isn't covered by a test yet: CI installs them first).

### Designs and changes
- A change request that can't be met is stated, never silent: the reason the design refused it is in the report and
  the run summary (a rover already at its brief's width, asked for 2 cm wider).
- The simulated CNC now runs a short program after its checks and records the toolpath, its length checked against the
  step pulses counted at the pins.
- Boards: a layout that leaves connections unconnected is never kept (4 layers are tried, else the run says so); without
  Freerouting no time is spent on its layouts, and a board that needed it says so with the fix; a thermal pad joins its
  chip's ground and 4-layer rails ride their own power-plane regions (both without an automated test yet); generated
  footprint outlines no longer cross pads.
- A run waits for a build still running at its time limit instead of cutting it off.

### Fixes
- Windows: the simulated robots boot (Espressif's Windows QEMU raised a stack-guard interrupt with nothing tripped; the
  simulation firmware masks it).
- A streamed run's last changes all reach the hosted page, not only the first 8 MB.

## 0.2.3 (27 Nov 2026)

**Works on Linux, macOS and Windows.** Every release is now installed fresh from its npm package on all three systems
by the [OS smoke test](https://github.com/Laki4Ever79/bringup/actions/workflows/os-smoke.yml), and taken through a
newcomer's whole path over the MCP: install the tools, design a board, read the summary, get the pictures, export the
package.

### For Claude Code and other MCP clients
- The server tells the AI how to use it before the first call: the order of calls, that mock runs are free, that paid
  runs need an approved plan, that installs need your yes.
- `get_pictures`: the board comes back as an image Claude Code shows inline; with the case tools, pictures of the board
  in its case (exploded, top, side) or of a robot's assembly.
- `plan_design` / `approve_plan`: a real-model run starts only from a plan you approved, with its estimated time and
  cost. The CLI asks before a paid run (`--yes` or `--plan <id>` without a terminal).
- `continue_design` (and `bringup continue <run> [--rev N]`): keep changing a finished design, or branch from any
  revision.
- `npx bringup-mcp setup` lists each tool set (installed or not, size, what it gives) and the exact install command;
  `--help` prints the commands instead of waiting silently.

### The package you download
- A board in a case now ships its case and lid (STL and STEP), pictures of the board in it, and assembly steps.
- Only what a person needs (20 files for the logger, was 906): the build folder stays in the run.
- A free mock design packages without forcing, under a plain banner: the review is scripted, check before ordering.

### Designs
- A robot arm: printed links, servos, its power board, a reach sweep; settles with 0 open problems. Pick-and-place
  checked in simulation.
- CNC: emergency stop, limit switches, spindle switch with current sense and a stall stop, grblHAL configuration that
  builds and passes 7 checks in Renode; a FluidNC option on the ESP32-WROOM-32E, now a buildable board chip with its
  USB bridge and auto-reset added by code.
- Radio boards keep a clear band beside the antenna, free of parts and ground copper.
- Boards go to 4 layers when the routing needs it.

### Fixes
- Windows: the MCP server starts; tool installs, builds and pictures work (path, shell and line-ending fixes).
- Classic ESP32 firmware compiles (it no longer uses a USB console the chip lacks).
- Freerouting containers no longer outlive their run.
