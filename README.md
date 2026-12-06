# Oposum

[![OS smoke test](https://github.com/Laki4Ever79/bringup/actions/workflows/os-smoke.yml/badge.svg)](https://github.com/Laki4Ever79/bringup/actions/workflows/os-smoke.yml)

**Describe a circuit board or a whole robot in a few sentences. Oposum designs it: a custom PCB, the printed parts,
the firmware and the parts list. Change “one thing”, and the whole design follows.**

![Oposum Studio after "make it 2 cm narrower": what changes (drive track 110 → 90 mm, plate 96 → 76 mm), what was rebuilt (firmware, chassis, drive) and the robot's figures before and after](docs/img/studio-change.jpg)

<sub>Oposum Studio ([studio.oposum.dev](https://studio.oposum.dev)) on a real design. ▶ [3-minute demo video](https://youtu.be/b0B6R5KyZ64)</sub>

## Quick start

Needs Node 22 or later. One command connects your machine and your AI agent:

```bash
npx -y bringup-mcp connect --url https://studio.oposum.dev
```

It adds Oposum to the AI agents it finds (Claude Code, Cursor, VS Code, Windsurf, Claude Desktop, Codex CLI, Gemini
CLI; in a terminal it asks which; scripts pass `--yes` or `--clients=`) and links the machine to Studio. Then ask your agent, for example: *"design a BLE temperature
logger, USB-C, 50x30 mm"*.

Without Studio, add Oposum to your agent by hand:

```bash
claude mcp add --scope user bringup -- npx -y bringup-mcp            # Claude Code
codex mcp add bringup -- npx -y bringup-mcp                          # Codex CLI
gemini mcp add --scope user bringup npx -- -y bringup-mcp            # Gemini CLI
npx -y bringup-mcp add <claude-desktop|cursor|vscode|windsurf>       # writes that app's config
```

The agents design the whole contract (parts, pins, outline) and run every check with nothing else installed. For real
builds, install the tools you need, once: `npx -y bringup-mcp setup board` (routed boards and JLCPCB fab files),
`setup case` (printed parts), `setup firmware`, `setup sim` (robots in simulation). Sizes, system libraries and Windows
notes: [docs/mcp.md](docs/mcp.md#install).

Oposum was called Bringup until 30 Nov 2026: the npm package and the commands keep that name for now. What changed in
each release: [CHANGELOG.md](https://github.com/Laki4Ever79/bringup/blob/main/CHANGELOG.md).

## What you can build

| | |
|---|---|
| **A custom PCB**: schematic, routed board, Gerbers, BOM and pick-and-place in JLCPCB's format, a case whose cutouts match, firmware compiled against the real pins ([the climate logger](briefs/logger.md)) | **A rover**: board, printed chassis, motors, battery and sensors checked against each other, its own firmware driving it in simulation, a ROS 2 package ([briefs/rover.md](briefs/rover.md)) |
| ![The rover's board, the assembled robot and its simulated drive, labelled pass](docs/img/overview-rover.png) | ![The rover Oposum designed: printed chassis, wheels, board, battery and sensor](docs/img/rover-assembled.png) |
| **A desktop arm**: six servos on its own board, printed links checked for collisions and printability, picking a cube into a cup in simulation ([briefs/arm.md](briefs/arm.md)) | **A CNC machine**: the controller board and its grblHAL or FluidNC settings from the same contract, the toolpath run in simulation ([briefs/cnc.md](briefs/cnc.md)); a desktop 3D printer is next ([briefs/printer.md](briefs/printer.md)) |
| ![The desktop arm: printed base, links and gripper on servos, its board, the cube and the cup](docs/img/arm-still.png) | ![The CNC controller board, and the toolpath grblHAL ran in simulation: pass](docs/img/cnc.png) |

Every design comes with checks across all of it: wiring, power, motor and battery currents, parts that collide, a
competition's rules. Runs on **Linux, macOS and Windows**: each release is installed fresh and tested on all three.

## Free and open, plus Oposum Studio

- **The engine is open source** (Apache-2.0) and runs on your machine. Every file it makes is yours.
- **Oposum Studio is free for public designs**, all of it: the live 3D robot and its simulation, editing on the design,
  every change's ripple, logs and debugging, history and sharing.
- **Paid plans are for privacy and teams**: Private $12/month (private designs), Team $39/month (private designs with
  collaborators and a team part library), or a 30-day pass for $15. Payments open soon.

## From source

```bash
git clone https://github.com/Laki4Ever79/bringup && cd bringup
npm ci
npm run setup -- --robotics                 # the whole toolchain, repo-local; drop --robotics for boards only
npm run bringup -- briefs/rover.md --mock   # a robot from its brief, no API key needed
```

Needs Linux x86-64, Node 24, [uv](https://docs.astral.sh/uv/) and Docker without `sudo`; `npm run setup` checks the rest
and says what's missing. Every design's files land in its run folder. Details:
[docs/details.md](docs/details.md#install).
A run's events go to Mozaik Cloud when this machine has Mozaik credentials. Model keys come from your environment,
`~/.bringup/.env` or this checkout's own `.env`; never from another folder's.

## How it works

Concurrent [Mozaik](https://www.npmjs.com/package/@mozaik-ai/core) agents (electronics, mechanics, firmware, parts) work
on one live design contract. A change to one field wakes only the agents it affects, plain code checks every change
across domains, and the real tools (tscircuit and KiCad, build123d, PlatformIO, QEMU, Renode, MuJoCo) build every
revision.

Status: scripted and real-model runs settle with 0 violations on the real tools; no board or robot has been built yet,
so a prototype order is next.

Oposum does its best on every design and runs every check, and a design's report names any problem it couldn't close;
it doesn't promise a design that works the first time, and the clearer the brief, the closer the first one gets.

## More

- [docs/overview.md](docs/overview.md): robots in detail, every feature, the architecture, the honest status
- [docs/details.md](docs/details.md): every command, the run folder, the tests, the manual install
- [docs/mcp.md](docs/mcp.md): Oposum as an MCP server, its tools and options
- [docs/studio.md](docs/studio.md): Oposum Studio
- [CONTRIBUTING.md](CONTRIBUTING.md)

## License

Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

## Credits

Built on [Mozaik](https://www.npmjs.com/package/@mozaik-ai/core) (`@mozaik-ai/core` 4.1.0, by [JigJoy](https://jigjoy.ai)): every agent is a Mozaik participant, and the live design contract is Mozaik's shared `RuntimeState`.

Prior art we credit: Odem, MeshCue Forge, Copperhead, DRCY, Engineering Studio AI, text-to-cad (exact interference, prompt references, URDF checks: the ideas) and cadsmith (py/parts/: ISO fits and holes, servos, motors, bearings, fasteners and gears with named frames, ported under its MIT License, py/parts/LICENSE); tscircuit and KiCad do the real EDA
work. What Oposum adds is change propagation across board, case, firmware and parts (details and links in
[docs/details.md](docs/details.md#prior-art-and-whats-new)).
