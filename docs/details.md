# Oposum: the details

Everything behind the [README](../README.md): the full story with evidence, the outputs, the proof, the architecture, the
events and checks, how it uses Mozaik, the full install and run reference, the tournament, the MCP server, tests,
prior art and limits.

## What it does

### 1. A brief becomes a whole design

![The run view after the first design: nine agent tiles, the contract fields, the timeline, "First design consistent at rev 7", the routed PCB and the 3D case](img/design.png)
<sub>A short brief became a whole design: consistent at revision 7, 2 min 30 s after the brief (scripted agents, real tools).</sub>


Nine participants, each its own Mozaik loop, work at the same time against **one live design contract**. Out come
parts with LCSC numbers, a routed KiCad board, a printable case and lid, and firmware for the board's actual pin map,
booted in QEMU.

### 2. Change one thing, and only what it affects wakes up

![Mid-change: "add a temperature/humidity sensor" changed requirements, parts and pins; 7 of 9 agents woke; the Consistency tile is red with 8 violations; the timeline lists the mismatches](img/ripple.png)
<sub>Mid-change: three fields changed, 7 of 9 agents working at once, the checks red while the builders catch up.</sub>


Type a change mid-run ("add a temperature/humidity sensor", "make it 40 mm wide", "the sensor is out of stock",
"blink faster when tilted"). It touches one or a few contract fields. Mozaik situations wake only the agents those fields affect; they rework their part at the same
time; plain-code checks compare what was actually built until the design is consistent again. No agent changes a field
it doesn't own: Mozaik interception holds the call until the owner approves.

**Add a sensor** (`docs/runs/add-sensor/`, scripted agents, real tools). A pocket BLE beacon with no sensor
(`briefs/beacon.md`) was designed first. Then "add a temperature/humidity sensor": the parts agent added the SHT40 and
its pull-ups, the architect wired it to GPIO8/GPIO9, the board re-placed and re-routed, the firmware switched on its
driver, and **the case cut a vent in the lid over the sensor**, because a sealed sensor measures the box, not the room.
7 of 9 agents woke; 9 conflicts were caught live (including "case has no vent over the sensor U2"), and the design was
consistent again in 195 s with 0 left. The before and after boards and cases are in the run folder.

![After the change: the banner reads "board, case and firmware agree, in 3 min 15 s, 7 of 9 agents had to act"; the new sensor U2 glows NEW on the PCB; the case has a new vent over it](img/add-sensor.png)
<sub>Consistent again: the new sensor glows NEW on the board, and the case grew a vent over it.</sub>


### 3. Or just edit the file

![The Files panel: the linked folder, your edits (a debug line flagged as not in the design, a KiCad re-save with no design change, a pin edit applied on top of the current design, an adopted pin edit) and the git history](img/edits.png)
<sub>The Files panel: the linked git folder, each edit classified (adopted, rebased, re-saved, not in the design), and one commit per settled revision.</sub>


Edit and save a generated file: the firmware's `pins.h`, or the board in KiCad. The save becomes the engineer's change
request and the design follows (`docs/runs/file-sync`: a pin moved in `pins.h` rebuilt the board and firmware in 96 s;
the board's edge dragged 5 mm in KiCad rebuilt the board and case in 21 s). An edit the contract can't hold, such as a
hand-routed track, is listed in the **drift panel**, where you can revert it, instead of being dropped silently; an
edit that maps to a contract field (pins, outline, connectors) can be adopted there as a change request.
`npm run bringup -- status <runDir>` (a run folder, e.g. `out/quick`) lists the same edits like `git status`.

**Link a folder, and it's a git repo** (`docs/runs/linked/`, scripted agents, real tools). `npm run bringup -- link
<runDir> <dir>` (or `--link <dir>` at the start) makes the folder a git repo, and every settled revision is one commit
by "Oposum <bringup@localhost>" whose message is the ripple: the request, the fields, who woke, the time to
consistent, the checks. Edit a file there and each edit is compared against Oposum's last commit and the design now:

| Edit | What happened |
|---|---|
| `pins.h`: I2C_SDA GPIO8 → GPIO4 | **Adopted**: commit "edited pins.h: I2C_SDA GPIO8 → GPIO4", consistent in 125 s |
| An older `pins.h` edited (I2C_SCL GPIO9 → GPIO3) while another change moved the design | **Rebased** onto the newer revision instead of refused, 45 s |
| KiCad re-saved the board: every line re-indented, every uuid re-stamped, same design | **"Re-saved, no design change"**, ignored |

It never overwrites your edits; Revert restores the committed bytes; commits are local only, never pushed. With real
models (`docs/runs/file-sync/real/`), a `pins.h` edit reached the architect as an engineer request and was applied 5 s
after the save, and the final design kept it; that run then churned and ended unsettled.

**…and it runs in a simulator** (`docs/runs/wokwi/`). After "add a temperature/humidity sensor", `npm run bringup --
simulate <runDir>` ran the new firmware in Wokwi, on a circuit generated from the contract: it printed `SENSOR OK 21.50 C
48.0 %RH` and stored the reading. The firmware the agents generated reads the sensor they chose, on the pins they
assigned. (Wokwi has no SHT40, so a small custom chip answers the datasheet's commands with fixed values.)

### 4. All the way to a real board


"Blink faster when tilted" changed the firmware's behaviour field; the firmware rebuilt, the board was flashed in 16 s
and booted, and tilted it blinked at **244 ms measured** against the 250 ms the contract asked for (`--bench real`).
An ESP32-S3 dev board stands in for the design's ESP32-C3.

## What one run hands you

| Output | Ready for | Where |
|---|---|---|
| Printable case and lid (`case.stl`, `lid.stl`, plus STEP), with a print check (minimum wall 1.6 mm, lid clearance, print orientation) and M2 standoffs that line up with the board's holes | Your own 3D printer today, or a print service | `out/<run>/enclosure/rev-N/` |
| Fab package in JLCPCB's assembly format (Gerbers + drill, `bom.csv`, `cpl.csv`, a pre-order checklist), every part an LCSC number, with stock checked live in real-model runs | Ordering the assembled PCB, with the case ordered alongside | `out/<run>/fab/` |
| Firmware, compiled against the board's actual pin map, then **booted in QEMU** (Espressif's ESP32-C3 emulator) at every revision | Flashing the real board | `out/<run>/firmware/rev-N/` |
| **SPICE power simulation** (ngspice): each regulator's output under load at the battery's low end, fed to the reviewer, which cites it (e.g. "3.277 V at 3.5 V battery, −23 mV headroom") | Catching a brown-out before it reaches a prototype | `report.md` |
| Routed KiCad board, DRC against JLCPCB's rules, a 3D render | Review in KiCad | `out/<run>/board/rev-N/` |

Every change re-makes the affected outputs: a narrower board means a new case STL, new Gerbers and new standoffs, and
nothing else.

**Ready to order in one click.** When a run is fully green (settled, consistent, real hardware, DRC clean, brief
review passed), a "Ready to order ↗" button appears on the board. One click downloads one zip with the exact files
JLCPCB asks for (`gerbers.zip`, `bom.csv`, `cpl.csv`, byte-identical to the fab package), plus `case.stl` and `lid.stl`
for JLC3DP and a README with the upload steps and a "before you pay" checklist, and opens JLCPCB's quote page.
Nothing is uploaded and no order is placed: JLCPCB has no public order API. Until the run is green the button stays
hidden, with the reason (`test/order.test.ts`).

![The board panel's toolbar with the "Ready to order" button next to "Fab & print files"](img/order.png)


## The proof: parallel builds, and a simulated baseline

We applied 6 real changes to a settled design (`npm run experiment`, [docs/experiment.md](experiment.md)), with the
agents sharing one live design contract and Mozaik situations waking only the affected ones. Every change ended with 0
violations. **Run in parallel, the changes were consistent again in 31–72 s; with the same builds forced to take turns,
36–94 s.** As a **simulated baseline**, we also replayed each change with only the domain that heard it updating, as if
every other team kept working from its own stale copy, and counted with the same checks what would no longer match:

| Change | Parallel (shared contract) | Builds one at a time | Simulated baseline: mismatches that would ship |
|---|---|---|---|
| Board 10 mm narrower | 53 s · 2 of 7 woke · 0 violations | 76 s | 4: two board holes have no standoff under them, two standoffs have no hole |
| Board 6 mm taller | 31 s · 2 of 7 · 0 | 83 s | 5: the board is 50×30 mm, the contract says 50×36 mm, and 4 hole/standoff misses |
| USB-C to the bottom edge | 52 s · 2 of 7 · 0 | 64 s | 1: the case cutout for J1 is left@15 mm, the connector is bottom@25 mm |
| Sensor I2C to GPIO4/5 | 72 s · 4 of 7 · 0 | 91 s | 2: the board's I2C_SDA and I2C_SCL nets don't reach GPIO4 and GPIO5 |
| Swap the regulator for a low-Iq XC6206 | 31 s · 3 of 7 · 0 | 36 s | 1: the board still places the AP2112K as U3, the contract says XC6206 |
| Add a button | 68 s · 5 of 7 · 0 | 94 s | 3: the BUTTON net doesn't reach GPIO3 or SW1, the board has no SW1, and the case has no hole for it |
| **Total** | **0 violations** | | **16 mismatches (simulated)** |

The baseline is a simulation of teams drifting apart, not a measurement of real teams.

The agents are scripted (the keyless mock models) and the tools are real: tscircuit + KiCad, build123d, PlatformIO.
Each cell is one run on one laptop, with other jobs sharing the CPU, so read the times as tens of seconds. With the
builders made to take turns instead of running in parallel, the same changes took 36–94 s instead of 31–72 s. The
regulator swap was added once a check compared the board's actual parts with the parts list; before that, it would
have scored 0 by not looking.

### With real models

| Run | Change | Touched | Woke (of 9) | Consistent again |
|---|---|---|---|---|
| real-20 | "our temperature/humidity sensor is out of stock; switch to the other one" | parts | parts, board, firmware build, grounding, consistency (5) | 75 s, after `sensor-mismatch` and `part-mismatch` were caught and cleared |
| real-20 | "make the board 40 mm wide" | outline | architect, board, case, consistency (4) | 28 s |
| real-19 | the same sensor swap | parts | 6 | 52 s, after a `sensor-mismatch` was caught and cleared |
| real-15 | "make the board 40 mm wide" | outline | 4 | 49 s |
| add-sensor-real-2 | "add a temperature/humidity sensor" | requirements, parts | 7 | 79 s; the review, judging against the brief as amended by the request, made the agents wire the sensor (I2C on GPIO6/7) |

With real models, an engineer's request now amends the brief: the reviewer stopped calling the sensor out of scope and
made the agents wire it. (In that run the parts agent had already added a sensor before the request, against the
beacon brief; the request made it legitimate. It still ended unsettled on battery life.)

Reports, ripples and full traces: `docs/runs/real-15`, `real-19`, `real-20`, `add-sensor-real-2`. Each ends with 0 violations; those runs did not pass the final review.
**A real-model run has passed the final brief review.** We used the night's real-model runs to find and fix general problems (the designers now see the same computed facts as the reviewer, and the review's computable checks run live during design). After those fixes, run real-pass ([docs/runs/real-pass](runs/real-pass/)) designed the beacon from its brief with real models and real tools, failed review 1, fixed itself and passed review 2 (settled at rev 19, 0 violations, about 8 minutes). Each real run tonight surfaced a concrete blocker, and each fix removed it for every run after it; that is how this run got through. A few known blockers remain (a lower-dropout regulator for the parts catalog, a longer advertising window, clearer battery assumptions), and each one removed should raise the pass rate further.

## How it works

```mermaid
flowchart LR
  E["Engineer<br/>brief · typed change · saved file"] -->|"change.requested"| C
  subgraph RS["Mozaik RuntimeState"]
    C[("Design contract<br/>fields with an owner and a version")]
  end
  A["architect (LLM)"] <--> C
  P["parts (LLM)"] <--> C
  C -->|"contract.changed<br/>situations decide who wakes"| B["board<br/>tscircuit + KiCad"]
  C --> X["case<br/>build123d"]
  C --> F["firmware<br/>PlatformIO + QEMU"]
  B --> K["consistency + grounding<br/>(plain code)"]
  X --> K
  F --> K
  K -->|"violations wake the owners"| A
  K -->|"design.ready"| R["brief reviewer<br/>(LLM, fresh context)"]
  R -->|"findings to the field owners"| A
  A -.->|"a change to a field it does not own"| I{{"interception:<br/>held for the owner"}}
```

There is no orchestrator: no agent calls or awaits another. Agents coordinate only through events and the contract.
The full diagram is in the [plan doc](https://claude.ai/artifact/GpFMaa2NAE81hn9BSHajQj).

**The contract** (`src/contract/contract.ts`). Each field has one owning role (`parts` owns `parts`, `architect` owns
the rest) and a version. A write must name the version it was based on, so when two agents write the same field at
once, exactly one applies and the other gets `stale` and re-reads.

### Every change has a checker other than its author

1. **The field's owner** approves or rejects it, through Mozaik interception (change control). An invalid proposal is
   returned with the reason before the owner is ever asked. **Approvals where you are**: a change held for the
   engineer can be pushed to a phone through [ntfy](https://ntfy.sh), with Approve and Reject buttons that decide it
   like the hosted page's. It's opt-in (off unless `BRINGUP_NTFY_TOPIC` is set), the push carries only the field and a
   one-line reason, and the phone reaches the hub only through a token-guarded decision route; a failed push leaves
   the change held. Built and tested; not yet tried on a real phone. Setup: `docs/design/phone-approvals.md`.
2. **Plain code** checks what was actually built, and grounds every pin in the catalog and KiCad's symbols.
3. **A fresh-context reviewer** judges the design against the brief.
4. **The real board**: an ESP32-S3 on the bench runs the design's firmware and reports back (`--bench real`).

| Check | What it compares | What it catches | How |
|---|---|---|---|
| **Consistency** (`src/contract/consistency.ts`) | The built artifacts against the contract | A board whose nets miss a pin assignment, a case cutout that misses the USB-C port, firmware built for another pin map, an overloaded rail | Plain code, after every build |
| **Grounding** (`src/agents/grounding-check.ts`) | The contract against the parts catalog and KiCad 10's symbol library | Invented pinouts: a pin a part does not have, a GPIO the MCU lacks, a part no source knows | Plain code, after every parts or pins change |
| **Brief reviewer** (`src/agents/reviewer.ts`) | The final design against the brief | A must-have the design does not meet, battery-life arithmetic that does not add up, a part choice that undermines the goal (for example an LDO's quiescent current against a 6-month target) | An LLM in a fresh context. It sees only the brief, the contract and the check results, never the agents' turns. |

The first two keep the design self-consistent and real. Neither asks whether it is the *right* design, so the
reviewer is the final gate. When the design is consistent and quiet, the consistency participant emits
`design.ready` instead of settling. The reviewer answers with `review.completed`. A pass settles. A fail sends each
finding to the owner of the fields it names and re-reviews the changed design. After one fix round (`maxReviewRounds`)
the run settles anyway, with the findings in `report.md`, and it is unsettled only if a blocker remains. `--no-review`
turns the gate off.

**Cross-domain checks** (`src/contract/consistency.ts`): `outline-mismatch`, `net-missing`, `pin-mismatch`,
`part-mismatch` (the board places a different part than the parts list), `sensor-mismatch` (firmware built with the
other sensor's driver), `cutout-missing`, `cutout-misaligned`, `standoff-mismatch` (case standoffs vs board holes),
`rail-overload`, `firmware-build-failed`. Each check reads the artifacts that
were actually built. For example, the firmware's pins are parsed back out of the `pins.h` it compiled.

**Events** (`src/events.ts`):

| Event | Meaning |
|---|---|
| `contract.changed` | A field got a new version: field, version, revision, by whom, the writer's own `reason`, `before`/`after`, and the `cause` that woke it (the brief, an engineer request, a violation, a review finding, a failed build, an approval). The dashboard's "What changed & why" drawer reads this |
| `change.proposed` | A non-owner asked to change a field; its loop is held |
| `change.decided` | The owner approved or rejected it |
| `artifact.ready` / `artifact.failed` | A board, enclosure or firmware build finished for a revision |
| `consistency.checked` | Cross-domain check result, with each violation's `affects` roles |
| `grounding.checked` | Part pins and pin assignments checked against the catalog and KiCad symbols |
| `design.ready` | The design is consistent and quiet; the brief reviewer judges it before it settles |
| `review.completed` | The reviewer's verdict (`pass`/`fail`) with findings, each naming the contract fields it concerns |
| `design.settled` | Every artifact is built against the latest revision with no violations, and the review is done |
| `change.requested` | An engineer's mid-run change request (`req-N`), from the hosted page, the CLI's `--change`, `src/request.ts` or the MCP server. Its ripple ends at the next `design.ready` |
| `firmware.booted` | The newest firmware booted in QEMU and printed its revision |
| `bench.*` | The real board: `flashing`, `flashed`, `telemetry`, `blink` (LED period measured from telemetry), `instruction` ("tilt the board"), `measured`, `verdict` |
| `agent.halted` | An agent loop crashed (Mozaik #114 workaround) |
| `run.ended` | A run kept up with `--stay` or `--bench` was stopped |
| `change.requested` from a file | A saved generated file whose edit maps to the contract becomes a change request with `source: {kind: "file", path, revision, items}` |
| `file.drift` | An edit outside the contract, or a save against an older revision: `path`, `savedRevision`, `designRevision`, `reason`, `items`, `message` |
| `drift.resolved` | A drift entry was adopted (as a change request) or reverted |

## How it uses Mozaik

| Mozaik feature | How Oposum uses it | Where |
|---|---|---|
| `SituationSpecification` + processor | Each participant's situations decide which events wake it, so **the situations are the dependency graph between domains** | `src/change-control.ts` (`when`, `ownerReviewsChanges`) |
| `runLoop` (fire-and-forget) | Every agent turn is its own loop, so agents run concurrently; each turn starts from a fresh context | `src/agents/common.ts` (`startTurn`) |
| `RuntimeState` | `BringupState` holds the contract, artifacts, roles and open approvals: one shared state per run | `src/runtime.ts` |
| `InterceptionHandler` | **Change control**: a `propose_contract_change` call on a field the agent doesn't own is held mid-loop until the owner decides; rejections go back to the model as the tool output | `src/change-control.ts` (`ChangeControl`) |
| `createHuman` | Plain-code participants with no LLM: the change desk routes decisions to held loops, the consistency checker, the grounding critic, the three builders, and the engineer who sends the brief | `src/change-control.ts`, `src/agents/consistency.ts`, `src/agents/critic.ts`, `src/agents/builders.ts`, `src/run.ts` |
| Custom `InferenceRunner` | Per-role models (strong for architect, fast for the rest). `--mock` swaps in a scripted runner, so a full run needs no key | `src/inference/models.ts`, `src/inference/scripted-runner.ts` |

Workarounds for known 4.1 bugs:

- **#115** (`publish` is re-entrant, so participants can see events in different orders): every custom event goes
  through an `Outbox` that delivers one event at a time and writes `trace.jsonl`. See `src/outbox.ts`.
- **#114** (`runLoop` swallows errors, so a crashed agent looks idle): `safeRunLoop` turns failures into
  `agent.halted`. See `src/runtime.ts`.
- **#113** (an interception returning `idle` crashes): `ChangeControl` never returns `idle`.

Long tool runs are coalesced per artifact by `Rebuilder` (`src/tools/rebuilder.ts`). There is one build at a time; if
the inputs change mid-build, exactly one more build runs at the newest revision.

## Install

The Quick look above needs only Node. The full toolchain adds real board, enclosure and firmware builds, and it is
three commands after the clone:

```bash
npm ci              # about 12 s
npm run setup       # installs only what's missing; about 13.5 min the first time (plus about 4 min for the KiCad
                    # image download on a new machine), about 2 s on a re-run
npm run doctor      # about 5 s: what each tool will use, and which optional settings are set (never their values)

npm run bringup -- briefs/beacon.md --mock    # then: scripted models, real tools; settled with 0 violations in 131 s
```

`npm run setup` first checks the prerequisites and says plainly what's missing (Node 24, uv, and a Docker daemon that
works without `sudo`: "Docker isn't running: start it, then re-run"). It installs the same pinned versions as the
manual steps below, all repo-local (`.venv/`, `tools/`), never with `sudo` and never system-wide. For robots,
`npm run setup -- --robotics` adds their simulation in one flag: QEMU for the firmware (the ESP32-C3's and the
ESP32-S3's) and MuJoCo for the body (a PCB-only setup installs neither). Optional: `npm run setup -- --qemu` adds
firmware emulation alone, and `npm run setup -- --wokwi` adds Wokwi simulation (the
pinned CLI, checked by sha256, plus the stand-in sensor chips; linux-x64; about 44 s, plus a ~360 MB toolchain download
into `~/.wokwi` on a new machine), plus `WOKWI_CLI_TOKEN` in `.env`. A fresh machine takes about 20 min end to end (checked on a fresh
clone on 31 Oct; every step exited 0). With the downloads already cached (Docker image, `~/.platformio`, uv, npm), a
fresh clone's `npm ci && npm run setup -- --robotics` took 51 s (21 Nov 2026, no manual step).

| Prerequisite | Tested with | Notes |
|---|---|---|
| Linux x86-64 (macOS should work, but is untested) | Ubuntu, kernel 7.0 | |
| Node 24 + npm | Node 24.0.2, npm 11.3.0 | the only requirement for `--no-hardware` |
| [uv](https://docs.astral.sh/uv/) + Python 3.12 | uv 0.10.2, CPython 3.12.3 | for build123d and PlatformIO |
| Docker, with the daemon running and usable without `sudo` | Docker 29.6.1 | for KiCad and ngspice |
| libGL (`libgl1` on Debian/Ubuntu) | | the CAD kernel for cases and chassis loads it; a desktop has it, a minimal image doesn't |
| SDL2 (`libsdl2-2.0-0` on Debian/Ubuntu), robots only | | Espressif's QEMU loads it at start; asked only with `--robotics` or `--qemu` |
| Disk | about 9.6 GB | `.venv` 0.9 GB, `tools/node` 0.8 GB, KiCad image 2.6 GB, `~/.platformio` about 5.3 GB (1.1 GB of it a download cache you can delete) |
| (no Java needed) | | the Freerouting fallback runs its jar (installed by `npm run setup`, sha256-checked) in the `eclipse-temurin:25-jre` image, 0.34 GB |

**Optional settings** go in `.env` (copy `.env.example`): a model key for real models, `WOKWI_CLI_TOKEN` for Wokwi
simulation, `BRINGUP_NTFY_TOPIC` (unguessable) / `BRINGUP_NTFY_SERVER` for phone approvals.

<details>
<summary>The same install by hand (what <code>npm run setup</code> runs)</summary>

```bash
npm ci
uv venv --python 3.12 .venv && uv pip install platformio==6.2.0 build123d==0.13.0
uv pip install --python .venv/bin/python mujoco==3.17.0   # robots only (npm run setup -- --robotics, with QEMU below): the simulated drive
mkdir -p tools/node && cp src/setup/tools-node/package*.json tools/node/ && npm ci --prefix tools/node
                                                          # tscircuit 0.0.3042 + bun 1.4.4 and every dependency at the tested version (src/setup/tools-node)
docker pull kicad/kicad:10.0                              # kicad-cli 10 and ngspice; 0.8 GB download, a few minutes
curl -fL -o tools/freerouting-2.5.0.jar https://github.com/freerouting/freerouting/releases/download/v2.5.0/freerouting-2.5.0.jar
docker pull eclipse-temurin:25-jre                        # Freerouting, the router a board falls back to, runs in it
.venv/bin/pio pkg install -d templates/fw -e esp32c3      # ESP32-C3 toolchain + libraries into ~/.platformio, about 4 min
.venv/bin/pio pkg install -d templates/fw-rover -e esp32s3  # ESP32-S3 toolchain: a robot that needs more pins moves up to the S3
# robots: Espressif's QEMU (riscv32 and xtensa, esp-develop-9.2.2-20260417) and its libslirp (a pinned Ubuntu package) into tools/qemu, see src/setup/setup.ts
```

Repo-local installs go in `.venv/` and `tools/node/`, both gitignored. The exceptions are PlatformIO's package cache
(`~/.platformio`) and Docker's image store. The last command downloads the toolchain up front, so the first run
doesn't stall on it. Without it, the first firmware build downloads it and takes several minutes; later builds take
about 5 s. The ESP32-S3's toolchain comes with it, since a robot that moves up to the S3 builds for it; the bench build
(`esp32s3_bench`) uses the same one.

</details>

Optional: Espressif QEMU, to boot the built firmware headless. Install steps are below ("Firmware emulation").

Optional: **Wokwi firmware simulation**, to run the firmware with a simulated sensor. Create a free token at
[wokwi.com/dashboard/ci](https://wokwi.com/dashboard/ci), add `WOKWI_CLI_TOKEN=…` to `.env`, and run
`npm run setup -- --wokwi` (or install by hand as described below, "Optional: Wokwi firmware simulation"). The free plan has 50 simulation minutes a month, so
simulation runs on demand, not on every build.

**Environment detection** (`src/tools/env.ts`). At start, Oposum picks a backend for each tool from what the machine
has, with repo-local tools first: `tools/node/.../tsci`, `.venv/bin/python`, `.venv/bin/pio`, and a local `kicad-cli`
or else the `kicad/kicad:10.0` Docker image. A missing tool turns into an `artifact.failed` event with a clear
message, not a crash.

## Run

```bash
# Fastest look, with nothing but `npm ci`: scripted models, hardware stubbed. 10–20 s (5 s on an idle machine).
npm run bringup -- briefs/logger.md --mock --no-hardware

# Skip the brief reviewer gate (the consistency and grounding checks still run)
npm run bringup -- briefs/logger.md --mock --no-review

# Send nothing to Mozaik Cloud, even on a paired machine (works on every command; same as BRINGUP_CLOUD=off)
npm run bringup -- briefs/logger.md --mock --no-cloud

# No API key needed: scripted models, real tools. About 1–3 min once the tools are installed.
npm run bringup -- briefs/logger.md --mock

# Real models: copy .env.example to .env and set one of
#   OPENAI_API_KEY=...
#   ANTHROPIC_API_KEY=... and ANTHROPIC_BASE_URL=...   (the event's Claude credit, build.jigjoy.ai/credits)
npm run bringup -- briefs/logger.md
```

**Change one thing yourself.**

```bash
# Each --change is sent after the design settles, and the run ends once the last one re-settles.
npm run bringup -- briefs/logger.md --mock --change "make the board 40 mm wide"

# Keep the run up after it settles, then send changes to it from another terminal or from an MCP client (docs/mcp.md).
npm run bringup -- briefs/logger.md --mock --stay --out out/quick
npx tsx src/request.ts out/quick "make the board 60 mm wide"
```

Watching a run live in 3D, typing changes into it and following every agent's trace is Oposum's hosted page, the paid
part of Oposum; it is not in this repository (see the README).

Each change gets a row in `ripples.json` and in the report's "Change requests" table: the contract fields it touched,
the agents that reworked something, the ones that only checked it, the ones that stayed idle, and the time until the
design was consistent again. The scripted agents understand "add a temperature/humidity sensor", "N mm wide" and "blink faster (when tilted)". Use
real models for anything else.

**Simulate the firmware with its sensor** (optional; needs `WOKWI_CLI_TOKEN`, see Install). The simulated circuit is
generated from the contract: the ESP32-C3 plus the sensor the agents chose, on the pins they assigned. Without a token
it reports "not run" and nothing fails.

```bash
npm run bringup -- simulate <runDir>
```

**Link a folder** (it becomes a git repo with one commit per settled revision; edit files there):

```bash
npm run bringup -- link <runDir> <dir>
```

**Edit a generated file.** On a run that stays up (`--stay`), save an edited `firmware/rev-N/include/pins.h`
or `board/rev-N/dist/board/kicad/board.kicad_pcb`: a pin, outline or connector change becomes a change request and
ripples like a typed one. Anything else is listed by `bringup status` below, and the hosted page offers Adopt (for
edits that map to a contract field) and Revert.

```bash
# What was edited by hand in a run folder, like git status: open, adopted or reverted, with the diff lines
npm run bringup -- status out/quick
# One screen about a run: the status, open violations and each artifact's own verdict (board DRC, case print check,
# chassis interference, simulated drive, ROS test), then what changed since the last run of the same brief.
# Exit code: 0 settled, 2 unsettled, 1 anything else. --prev <runDir> compares with another run, --json for scripts.
npm run bringup -- summary out/quick
```

`--no-hardware` swaps the three builders for stubs (`src/tools/stubs.ts`). Each stub derives its artifact straight
from the contract: board nets from the pin map, enclosure cutouts from the connectors, firmware pins from the pin
map. The agents, change control, the grounding check and the consistency checks all run as usual, and the report
says the hardware was stubbed. Without `--no-hardware`, a missing tool is a warning: its build fails with
`artifact.failed`, and the run ends unsettled. The report then opens with a "Missing tools" section listing what to
install.

Each run writes everything under `out/<runId>/`. `<runId>` is a UTC timestamp such as `20261031-142530`, or you can
choose the folder with `--out <dir>`. The last line of the run prints the report's path.

| Path | Contents |
|---|---|
| `report.md` | Start here: settled or not, violations, the brief review verdict and findings, changes proposed, held, approved and rejected, tool table |
| `contract.json` | The final design contract |
| `brief.md` | The brief the run started from |
| `board/rev-N/` | One folder per build: `board.circuit.tsx`, KiCad project (`dist/board/kicad/board.kicad_pcb`), `board.step`, `board.png`, `fab/`. The latest render is also at `board/board.png` |
| `fab/` | The latest board's fab package in JLCPCB's assembly format (PCBWay takes it too): `gerbers.zip` (9 layers + Excellon drill), `bom.csv`, `cpl.csv`, and `README.txt` with a checklist of what to verify before ordering. Skipped under `--no-hardware` |
| `enclosure/rev-N/` | `case.step`, `case.stl`, `cutouts.json` |
| `firmware/rev-N/` | PlatformIO project with the generated `include/pins.h` |
| `trace.jsonl` | Every event in delivery order |

Exit codes: 0 when settled with no violations, 2 when unsettled (including when a hardware tool is missing), and 1 on
bad arguments.

**Design tournament.** Run several variants of one brief at the same time, each in its own process, then rank them:

```bash
npm run tournament -- briefs/logger.md --variants briefs/variants-logger.json --mock
```

A variant is a short constraint appended to the brief, for example "Board must be at most 40 mm wide". Results go to
`out/tournament-<ts>/<variant>/`, one full run each, plus `scoreboard.json` and `scoreboard.md`. The ranking puts
settled designs first, then fewest violations, then BOM cost (live JLCPCB prices), then board area. It needs the full
toolchain. With the four example variants and `--mock`, all four settle with 0 violations in about 80 s of wall time
for the four concurrent runs. The 40 mm board ranks first on board area. The BOMs tie, because the scripted models
pick the same parts for every variant.

## Use from your AI agent

Oposum is also an MCP server (stdio), so an AI agent (Claude Code, Cursor, VS Code, Windsurf…) can describe a device, start runs, change one thing and read
the checks. Install it in Claude Code with `claude mcp add --scope user bringup -- npx -y bringup-mcp`, in other agents as [mcp.md](mcp.md#install) shows. The tools, the safe defaults (mock unless
asked; a real-model run needs `realModels: true` and a provider) and every client's setup are in [mcp.md](mcp.md). In
Claude Code, the `bringup` skill (`.claude/skills/bringup/`) tells the agent how to drive it.

## Tests

```bash
npm test             # node:test via tsx; unit and integration tests, without the slow ones
npm run test:slow    # only the slow tests: whole runs, emulators, link tests, width sweeps (minutes each)
npm run test:affected # the tests your change touches, slow ones included
npm run typecheck
```

A test that takes minutes is marked `skip: slow` (from `test/helpers.ts`): `npm test` skips it, `npm run test:slow` and
`npm run test:affected` run it (they set `BRINGUP_SLOW=1`).

Integration tests (`*.int.test.ts`) run the real tools (tscircuit + KiCad, build123d, PlatformIO, ngspice, QEMU)
against a reference ESP32-C3 + SHT40 logger (`test/fixture.ts`). Each one **skips** when its tool is missing, so
`npm test` passes on a bare checkout:

| Checkout | Result | Time |
|---|---|---|
| After `npm ci` only | all pass; the tool-dependent integration tests skip | about 20 s |
| Full toolchain | all pass; only the 3 QEMU tests skip (QEMU is optional) | about 2 min; 3 min 15 s with QEMU |

### Measuring a board change: `npm run board-pass`

Run it for any change that can move a board: placement, footprints, pours and planes, routing, the size and layer
choice. Unit tests say the code does what was meant; this says what it did to real boards. Run it once on the code
before the change and once after, and compare:

```bash
npm run board-pass                                          # before: on the base branch
npm run board-pass -- --before out/board-pass/<before>.json # after: on your branch, the table before → after
npm run board-pass -- --only cnc,arm                        # some cases only
```

It builds these boards, one after another, with the real toolchain:

| Case | What is built |
|---|---|
| `cnc` | the CNC controller at 81×66 mm (`test/fixtures/cnc-81x66.json`), one board build |
| `arm` | the arm controller, 4 layers (`test/fixtures/arm-mock-rev14.json`), one board build |
| `rover` | a whole mock rover run (`briefs/rover.md --mock`), Freerouting on |
| `rover-nofr` | the same without Freerouting (`BRINGUP_FREEROUTING=off`, `BRINGUP_TOOLCHAIN=local`): the free tier's and CI's path, since `bringup setup board` installs no Freerouting |
| `repeat49` | the free-tier rover's 49×29 mm contract (`test/fixtures/rover-nofr-49x29-rev13.json`) built 3 times without Freerouting: `ROUTED 3/3`, `VARIES 2/3` or `FAILED 0/3` |
| `cnc3-real` | real CNC run 3's final contract (`test/fixtures/cnc3-real-rev28.json`), one board build that must route on 4 layers at DRC 0/0 whatever the before says: a power rail split on the In2 plane refused this contract 15 times. It needs Freerouting, so it is not in the CI job |

It takes about 50 minutes on a laptop. Each row of the table reads:

- **verdict**: `ROUTED` (with the router, and `4L` for 4 layers) or `DRC errors` for a board build; `settled rN` for a
  run (the contract revision it settled at: a higher N took more rounds), or why it didn't settle.
- **time**: the seconds spent building boards. For a run, the sum over its board builds, so the agents' own time doesn't
  count.
- **builds (failed)**: how many board builds: the layouts tried for one board, the revisions built in a run. A failed
  build is one that tscircuit or the checks refused.
- **DRC errors/unconnected**: KiCad's DRC on the last board, against JLCPCB's rules. Both must be 0.
- **silk**: the silkscreen warnings (`silk_overlap`, `silk_over_copper`): the fab clips them, but they hide the ones
  that matter.

The DRC warnings by type follow the table, with the before values in brackets. Results are saved as
`out/board-pass/<time>-<commit>.json`, with each run's folder beside it.

Two builds at once slow each other and both times mean nothing, so it refuses to start while another board build runs
on the machine (a tscircuit build or a Freerouting container). `--force` starts it anyway.

In CI (`.github/workflows/board-pass.yml`), `rover-nofr` and `cnc` run nightly on the public repo, and on demand on the
private one, against the last passing run's result. The job fails when a case no longer settles or routes, or has more
DRC errors or unconnected than before; a slower time is a warning in the summary only, since shared runners vary.

### How the board build decides (what the measured passes showed, 27–28 Nov 2026)

- **A layout's faults are its DRC errors plus its unconnected connections** (`faults()` in `src/tools/board.ts`). A
  tscircuit layout with 0 errors and 11 unconnected once counted as clean, which ended the search before Freerouting
  ran. A board that still has connections unconnected is never kept: it goes to 4 layers, and if those leave any it
  fails as a routing failure. The size is recorded, and the architect is asked for room ("N connection(s) stayed
  unconnected, on 2 layers and on 4").
- **Without Freerouting** (no jar, or `BRINGUP_FREEROUTING=off`): a trace past its length bound gets no 4-layer retry
  (`retryOnFour()`). That retry has tscircuit's same bound and the same placement, and it never built: 14 of 14 times over
  six rover runs, 85 s each. No "Freerouting layout" is built either. With Freerouting, both stay: that is how the CNC
  routes. The free-tier rover's board time went from 926 s to 342 s.
- **A size that fails is a routing question, not a geometry one.** At 47 and 49 mm the rover's capacitors sit exactly
  the same (straight 4.20 mm, Manhattan 5.94 mm to U6). 47 mm routed C9 at 14.3 mm, past its 5 mm bound, while 49 mm
  routed it within the bound. Neither a distance check nor a count of nearby pads tells the two apart, so no such check
  skips layouts before routing.
- **tscircuit gives the same answer for the same contract on the same code.** `repeat49` routed 3 of 3, before and after
  a change. The same contract building in one saved run and failing in another came from different code versions, not
  from chance, so a failed size gets no re-roll.
- **The widening says why**: "a decoupling trace exceeded its 5 mm bound (.U6 > .VDDIO to .C9 > .pin1: 10.51 mm)", or
  the unconnected count above, instead of a general "tscircuit left pins without a trace" (`routingFailureReason()` in
  `src/contract/space.ts`).
- **No copper under a body whose datasheet forbids it.** A catalog part with `keepout: "no copper under body"` (the
  SHT40: "There shall be no copper under the sensor other than at the pin pads", SHT4x V7.3, Figure 17) gets a rule
  area under its body, on every copper layer. On the pads' layer, the pads and the strip from each pad out to the
  body's edge stay open (`freeroute.py bodies`). The area is added before routing and stays on the board. Freerouting
  routes around it, the pours are cut out of it, the stitch vias and the widening keep out of it, and KiCad's DRC
  flags any track or via in it (`items_not_allowed`). tscircuit's router ignores keepouts, so a tscircuit layout that
  runs under the body fails and goes to Freerouting. Without Freerouting (the free tier), that copper is counted as a
  warning (`bodyCopper`) instead of failing every layout. The user sees it in the report's board section, the fab
  checklist the build guide shows, and run_summary ("U2 SHT40: copper runs under the sensor, which its datasheet
  forbids; its readings may run warm. Install Docker so Freerouting can keep it clear, or check before ordering"). Before the rule, every rover build ran tracks under the
  SHT40, and the bottom GND pour covered it.

## Prior art and what's new

The pieces are not new on their own. We credit:

- **[Odem](https://www.producthunt.com/posts/1263017)**: "Cursor for hardware", parts to PCB to enclosure to firmware.
- **[MeshCue Forge](https://github.com/meshcue/meshcue-forge)**: one spec as the source of truth, with a cross-domain DRC
  for pin conflicts, power budget and enclosure cutouts.
- **[Copperhead](https://github.com/copperheadhq/copperhead)**: a gated KiCad agent where doc drift fails the build.
- **[DRCY](https://arxiv.org/abs/2603.15672)**: multi-agent datasheet review of schematics.
- **[Engineering Studio AI](https://lablab.ai/ai-hackathons/nativebuilder-build-without-limits/x-dark-x/engineering-studio-ai-multi-agent-design-system)**:
  parallel agents with disagreement reconciliation.
- **[tscircuit](https://tscircuit.com)** (circuits as code, autorouting) and **[KiCad](https://www.kicad.org)** (DRC,
  ERC, exports), which do the real EDA work.

What Oposum adds is **change propagation**: change one thing mid-run and only the affected domains wake, rework in
parallel and converge, with the checks running **live as events** instead of as a final pipeline stage. Contract
fields have **owners and versions**, and cross-owner edits go through **change control built on Mozaik
interception**, the way engineering change orders work. Flux described this as a vision in September 2026 ("moving
a connector 5 mm means the ME changes the enclosure and the EE changes the PCB"); Siemens' Fuse EDA agent orchestrates
chip and PCB tools but not the case or firmware. The A/B experiment above measures what the shared contract buys.

## Limits

- **Review before ordering.** The logger is electrically complete: Li-ion charger and battery connector, USB-C CC
  pull-downs, D± to the ESP32-C3's native USB, I2C pull-ups and bypass caps. Each run exports a fab package. It is
  still not fab-ready without a human pass:
  - the ESP32-C3-MINI-1 land pattern has approximate pad offsets, and only one of its GND pads is wired
  - there is no ground pour
  - the SHT40 and the button use stand-in footprints
  - the TP4054 pin order comes from the pin-compatible LTC4054
  - JST-PH battery polarity varies between packs

  `fab/README.txt` lists every item to check; `catalog/README.md` has the details.
- **Small boards only.** Placement and routing are proven on 45–70 × 30 mm boards with up to about 20 parts.
- **QEMU is optional.** It is not installed by default; without it the report says "not run" and the QEMU tests
  skip. Installed, every run boots its newest firmware to `bringup rev N` (event `firmware.booted`). There is no SHT40
  in emulation, so the firmware then prints `SENSOR FAIL`. With a Wokwi token, `simulate` runs the firmware with a
  stand-in sensor chip that answers with fixed values (not a real sensor), on demand rather than on every build. The
  product firmware deep-sleeps between readings; QEMU doesn't emulate the timer wake, so that part is untested.
- **BLE is verified on a dev board, not on the design.** The product firmware advertises for the wake window the
  battery maths assumes and serves the latest reading and the history over a GATT service (NimBLE 2.5.2). On the
  desk's ESP32-S3, a laptop found it and read the latest reading and the history; no real sensor was fitted, and
  connection hold with a phone is untested.
- **A real-model run has passed the final brief review (real-pass)**, after the night's runs were used to fix general problems. Each fix removed a blocker for every later run; a few known ones remain (regulator dropout, the advertising window, battery assumptions). Earlier real runs (15, 19, 20) took mid-run changes and ended with 0 violations but failed review; their open points were fixed as general causes (shared design facts, live checks). The passing run's two-LED design was a blocker in review 1 and a minor in review 2: reviewer judgment on an ambiguous brief line. Its KiCad DRC shows 2 errors on the USB-C vendor land pattern; battery life is computed from datasheet currents, not measured.
- **File sync reads a few fields back.** A saved `pins.h` (pin numbers) and a saved `board.kicad_pcb` (outline,
  connector positions) map to the contract; other edits are reported as drift and never applied. It doesn't import an
  arbitrary existing KiCad project. The sync runs used scripted agents with the real tools; the one real-model run
  took the edit but ended unsettled.
- **Stock is live, the catalog is small.** The part selector checks live JLCPCB stock and price by LCSC number, but it
  can only choose from the vetted catalog (one MCU family, two temperature/humidity sensors today).

## Why the live demo is stubbed

The public demo ([bringup-demo.onrender.com](https://bringup-demo.onrender.com/)) runs on Render's free plan. It
shows recorded runs that used the real tools, and its own "Try it" runs stub the hardware, because the toolchain
doesn't fit there:

| | What the full toolchain needs | What a free web host has |
|---|---|---|
| Disk | about 9.6 GB: the KiCad image (2.6 GB), the ESP32 toolchain (5.3 GB), the Python and Node tools | a small disk that is wiped on every restart |
| KiCad | runs inside Docker | no Docker inside the service |
| CPU and memory | one design build takes 1–4 minutes of full CPU on a laptop | 0.1 CPU and 512 MB RAM |
| Always on | | it sleeps when idle (the ~30 s first load) |

A paid VM with one Docker image bundling KiCad, Python and PlatformIO could run the real tools online; we kept the
public demo free and read-only instead (no API keys on the server, and no way for visitors to start heavy builds). To
run everything for real, install locally (`npm run setup`) and, for real models, put your own key in `.env`.

## Firmware emulation: Espressif QEMU (`tools/qemu`)

`src/tools/emulator.ts` boots `buildFirmware` output headless on `qemu-system-riscv32 -machine esp32c3`.
Install the prebuilt fork user-level (no sudo) into the main checkout's gitignored `tools/`:

```bash
mkdir -p tools && cd tools
curl -LO https://github.com/espressif/qemu/releases/download/esp-develop-9.2.2-20260417/qemu-riscv32-softmmu-esp_develop_9.2.2_20260417-x86_64-linux-gnu.tar.xz
tar xf qemu-riscv32-softmmu-*.tar.xz   # unpacks to tools/qemu/bin/qemu-system-riscv32
rm qemu-riscv32-softmmu-*.tar.xz
# The binary links libslirp, which Ubuntu doesn't install by default. Fetch it user-level, without sudo:
d=$(mktemp -d) && (cd $d && apt download libslirp0 && dpkg -x libslirp0_*.deb x) \
  && mkdir -p qemu/lib && cp -a $d/x/usr/lib/x86_64-linux-gnu/libslirp.so.0* qemu/lib/ && rm -rf $d
LD_LIBRARY_PATH=$PWD/qemu/lib qemu/bin/qemu-system-riscv32 -machine help | grep esp32c3
```

`bootFirmware` puts `tools/qemu/lib` on `LD_LIBRARY_PATH` itself. Verified on 30 Oct 2026: QEMU 9.2.2
(esp_develop_9.2.2_20260417) boots the fixture firmware to `bringup rev 6`, then `SENSOR FAIL`, then deep-sleeps for `DUTY_PERIOD_S` (QEMU doesn't emulate the timer wake).
It took two fixes:
- `templates/fw/platformio.ini` sets `board_build.flash_mode = dio`. With the board's default QIO, the image asserts in
  `init_flash` ("Failed to set QIE bit"), because QEMU's flash model can't enable QIO.
- QEMU runs with `-nographic`. With `-display none -serial stdio`, UART0 never reaches stdout.

- The flash image is merged with PlatformIO's bundled esptool (`~/.platformio/packages/tool-esptool/esptool merge-bin`,
  padded to 4 MB): bootloader `0x0`, partitions `0x8000`, `boot_app0` `0xe000`, app `0x10000`.
- No SHT40 in emulation, so `SENSOR FAIL` is expected; a boot counts when `bringup rev N` appears on serial.
- Wokwi CLI is the alternative backend (it can simulate the SHT40) but needs `WOKWI_CLI_TOKEN`.
- `test/emulator.int.test.ts` skips while `tools/qemu` is missing.

## Optional: Wokwi firmware simulation (the sensor answers)

QEMU boots the firmware but has no I2C sensor, so every QEMU boot prints `SENSOR FAIL`. Wokwi can run the same
firmware with the design's sensor answering: `npm run bringup -- simulate <runDir>` builds a Wokwi project from the
contract (`src/codegen/wokwi.ts`: the ESP32-C3 and the sensor on the contract's I2C pins), runs one session of at most
30 s, and passes when the firmware prints `SENSOR OK 21.50 C 48.0 %RH` and stores it (`HISTORY slot`). The result goes
to `<runDir>/simulation.json` and the report. Without the pieces below a run skips it and says why; the test suite excludes it for now (`BRINGUP_WOKWI=1 npx tsx --test test/wokwi.int.test.ts` runs it, and then it fails, naming what is missing, rather than skipping) (it reads WOKWI_CLI_TOKEN alone from `.env`, or from the main checkout's `.env` in a git worktree).

1. A token: create one at wokwi.com (CI dashboard) and add `WOKWI_CLI_TOKEN=...` to `.env`. The free plan has 50 minutes
   per 30 days and 5 minutes per session, so Bringup only simulates on demand, never on every build.
2. The CLI, repo-local, pinned and checksum-checked (no `curl | sh`, nothing system-wide):
   ```bash
   mkdir -p tools/wokwi-cli && cd tools/wokwi-cli
   curl -sSL -o wokwi-cli https://github.com/wokwi/wokwi-cli/releases/download/v0.29.1/wokwi-cli-linuxstatic-x64
   echo "3c9d6da007d008a3822ab468318037285440055132c59fd659d7306e40f14258  wokwi-cli" | sha256sum -c - && chmod +x wokwi-cli
   ```
3. The sensor stand-ins: Wokwi has no SHT40 or SHTC3, so `templates/wokwi/chips/*.chip.c` are custom chips that answer
   each sensor's I2C commands with a fixed reading. Compile them to WebAssembly into `tools/wokwi-cli/chips/` with
   the CLI itself (verified here, 31 Oct). On first use it downloads a WASI-SDK into `~/.wokwi` (about 360 MB) and
   `wokwi-api.h` beside the sources (gitignored):
   ```bash
   mkdir -p tools/wokwi-cli/chips
   for c in sht40 shtc3; do tools/wokwi-cli/wokwi-cli chip compile -o tools/wokwi-cli/chips/$c.chip.wasm templates/wokwi/chips/$c.chip.c; done
   ```
   The version, URL, checksum and chip list live in `src/tools/wokwi.ts` (`WOKWI_CLI`, `WOKWI_CHIPS`).
