# Changelog

## 0.4.4 (13 Dec 2026)

### Release notes: what changes for you
- **Reading LCSC politely, under our own name.** Every live read of LCSC (a part's price and stock, its product page,
  the parts search) now asks the shop's robots.txt first and does what it says. It waits at least 3 seconds between two
  pages of one shop, or longer if the shop asks for that. It also introduces itself as `Oposum-parts-check`, with a
  link to a page saying what it reads and how a shop can opt out. Before, these reads went out under a browser's name
  with no robots check. A page read today is kept on your machine for a day (~/.cache/bringup) rather than read again.
  A shop whose terms forbid automated reads, or whose terms we haven't read yet, is never asked at all.
  - A live price or stock line says when it was read ("in stock at LCSC, read 2026-12-09 15:40 UTC"), not "read
    live", since a kept read can be up to a day old.
  - A part whose LCSC page says "Page Not Found" counts as no longer listed from that read on: its cost line is
    unpriced and it blocks the order. A bot check or a refused read stays "not known", never "not listed".
  - When the newest saved read and the newest live read disagree, the newer one wins, and on the same day "no longer
    listed" wins.
  - A shop that refuses a product page (401, 403, 429 or a bot check) isn't asked again in the same run, and its lines
    say "refused by the shop".
  - datasheet.lcsc.com can't be read automatically (its robots.txt is a web page), so datasheets are no longer fetched
    from it. Datasheet facts read from it earlier say so in their citations.
- **An order checklist before you pay.** The "Ready to order" package's README is now a checklist made from the
  design's own files:
  - what JLCPCB places and what you solder by hand;
  - the board parts to sort out before you pay: out of stock, fewer in stock than the order needs, no longer listed at
    LCSC, or marked NRND/EOL by their maker (with the maker's recommended variants; nothing is swapped for you);
  - a robot's printed parts (the STLs are in the zip);
  - what to buy elsewhere, grouped by shop, with what to ask for at any shop and its delivery note;
  - each part whose orientation matters, with its rotation and the mark to check in JLCPCB's placement preview.
- **A build kit in one zip.** The build guide's flash step has a "Download the build kit" button. The zip holds the
  firmware folder, bringup.md and the printed parts, laid out so the guide's commands run as written, with a README of
  the steps. Someone who isn't the design's owner gets the firmware only when its build files pass a check (only the
  platforms and libraries Oposum itself writes, no scripts); anything left out is listed. Every platform and library
  the firmware uses is now pinned to an exact release.
- **Prices you can check, and plain notices.**
  - Stock is given in words with the date it was read ("fewer than the 10 needed at LCSC, read 8 Dec"), never a bare
    count that goes stale.
  - An unpriced line says why (no shop, a page not read, a refused read, sold by the carton, no price on the page), and
    the total names each unpriced board part. The order checklist gives the same reason, never "no price stated" for a
    shop whose page was never read.
  - A line converted from another currency shows the shop's own sum, the rate and its date. The total says it isn't
    a landed cost (shipping, import VAT and duty are not included), and says so when it mixes prices with and
    without VAT.
  - Once the board is built, the cost matches its fab BOM line for line, and the parts card, the build guide, the order
    checklist and an agent's `read_contract` all give that same total.
  - A bought part the buy list can't name is an unpriced entry, never a line left out without a word. A rover whose
    chassis can't be laid out yet says its fasteners and cables aren't counted and names the part that stops it; each
    screw, nut or cable the catalog doesn't stock is its own entry by size.
  - A second shop for the rover's wheels and its sensor cable when the first is out of stock (Opencircuit); the line
    says the shop's delivery time.
  - No JLCPCB fee in dollars is shown for now: parts.md says "a feeder fee (JLCPCB's quote)".
  - Order files name the exact variant LCSC sells (ESP32-C3-MINI-1-N4, ESP32-S3-MINI-1-N8).
  - One stock reading no longer changes which chip a design gets; stock is a notice on the line.
  - The AHT20 is the orderable humidity sensor (LCSC stopped listing the SHT40 and SHTC3 on 8 Dec). A part LCSC no
    longer lists is never offered, and it blocks the order.
  - Every connector on a power net is checked against the most current that net can carry: over 70 % of its rating is a
    warning, over the rating an error.
  - Links go only to shops whose terms allow them. Parts with no such shop say what to buy and what to check on the
    listing, and EasyEDA's footprint service is no longer used.
- **Boards with the ESP32 modules, ready to make.**
  - The ESP32-C3 and ESP32-S3 modules use Espressif's own land patterns, with every GND pad connected to ground.
  - Two-layer boards have ground poured on both sides.
  - The debug footprint and the bottom test pads stay out of the module antenna's keep-out band.
  - Every board's TC2030 debug footprint puts BOOT on GPIO9.
- **Decoupling capacitors measured on the real copper.** Each capacitor that must sit close to its chip is now
  measured along the routed board's own tracks and vias, not by the router's own bookkeeping, which could charge a
  rail's whole route to one capacitor. That bookkeeping had refused the small rover board (49×29 mm) built without
  Freerouting, at both ends of a capacitor's trace; neither end is held by it now. For now an over-long path is a warning, not a refusal: the build's output reports it, and the order
  checklist gives each supply pin's over-long path a WARNING line ("… mm of copper, over its … mm bound") to shorten
  in KiCad before ordering, by moving the capacitor or rerouting its trace.
- **Small boards build without Freerouting.** Built with tscircuit's own router, the small rover board (49×29 mm) and
  the example rover no longer fail on split ground copper: an ESP32 module's ground pads count as one connection, and
  ground pads are stitched to the ground plane with vias where one fits. A 2-layer board now moves to 4 layers only
  when that leaves fewer faults. A chip's own capacitors are placed beside the pins they serve.
- **A failed build says why.** When a board build fails, the run's report, its progress line and the order checklist
  now give the reason, not just "tscircuit build failed".
- **A power rail needs something feeding it.** A rail with only loads on it (a chip, a sensor, an LED, a resistor) and
  no regulator, battery or connector feeding it is now refused, naming the loads and what would supply it. Before,
  such a rail could pass once two parts happened to share it.
- **Pi 5 carrier.** The carrier's 40-pin header is the rated Samtec ESQ-120-14-G-D (5.7 A per pin): the Pi's 5 A on
  its two 5 V pins is 44 % of the rating, under the 70 % margin. The unrated header it replaces only drew warnings.
- **Printed parts and CNC.** The assembly check asks that a part's bolted face rests on its rail, not past it into the
  air; an overhang by design is allowed and said. A CNC cut's force is cited per material (wood and wood panels from
  Goli et al., 2018) and is never taken over the spindle's power.
- **CNC machines and printers get their input fuse.** A CNC or printer design was held forever on "the machine's
  input has no fuse", because the catalog had none to add. Now the input gets a Littelfuse 0997020.WXN (20 A, 58 V DC)
  in a Keystone 3568 holder, between the power jack and the motor rail, and the printer's hotend and fans each get
  their own branch fuse. The fuse sits at its plug.
  - A fuse counts only up to the DC voltage its datasheet rates it for. A supply above that asks for a fuse rated
    there.
  - A fuse carries what it feeds: the power jack's header, now ahead of the fuse, is checked against the motor rail's
    current. Before, its net carried no current and its rating went unchecked. With more than one rail off the same
    input, this is a lower bound.
  - The wires a fuse adds (the jack to the input fuse, the branch fuse to the hotend's plug) get a track width for the
    current they carry and are checked for narrow copper; before, they were drawn at the fab's 0.2 mm minimum,
    unchecked. A plug's return carries only its own load's current, never a shared rail's.
  - The board's parts list orders the holder under its own name; the fuse plugs in after assembly and is a line of
    the machine's bought parts. When a part the board solders is listed at 0 in stock at LCSC, as the holder is now,
    the order checklist says NOT IN STOCK: JLCPCB can't place it until it's restocked, so solder it by hand or order
    it into JLCPCB's parts stock.
  - Two checks are warnings until they can be made: the supply copper against the input fuse's opening current, and
    plug-in inrush against each fuse.
  - Still open (BRI-145): the supply copper is sized from the rail's recorded current, not yet from the motors' peak
    or a fault.
- **A bought part with an LCSC number shows its LCSC price.** A bought line whose only shop is LCSC, like the input
  fuse, is priced from LCSC's dated listing (its minimum order and price steps), instead of being left unpriced.
- **A bought part keeps the shop's own price precision.** A piece priced at a fraction of a cent keeps that price, and
  only the line's total is rounded to the cent; before, rounding each piece first could add up to a visibly wrong line
  for a large count. A bought line priced from LCSC orders LCSC's own order count, and is checked against its dated
  listing.
- **A switching regulator's inductor stays near its switch pin.** The board places each step-down regulator's inductor
  beside its switch pin, and keeps a layout only when no inductor ends farther from its switch pin, unless that's the
  price of keeping a decoupling capacitor within reach: capacitors come first. An inductor more than 10 mm from its
  switch pin is named as a warning.
- **A power plane isn't cut in two silently.** On a 4-layer board, each power rail's region of the inner plane is one piece, or the
  rail comes off the plane and the build says so; before, a placement change could leave a rail cut in two.
- **A machine's motor, spindle and coil wires are sized from their real current.** One current model now sizes every
  track, pour and connector check: each load (a motor at stall, a stepper's coils, a heater, the spindle) is summed
  onto its supply and carried back through its switches and fuses. When a stepper coil's or the spindle's track is
  routed narrower than its current needs, the build names it in plain words as a warning. A narrow supply track still
  holds the design.
- **A bigger 2-layer board first, 4 layers only after a 2-layer build falls short.** A board with wide supply tracks
  grows so they fit on 2 layers. Only after a 2-layer build has measurably failed does it move to 4 layers, at the
  smaller size those layers allow.
- **Warnings and holds in plain words.** The warnings a robot or machine design shows now start with what is wrong, why it matters and what to do,
  with the check's own text folded under "details"; numbers you may need (a fuse's current, how long it can pass it)
  stay in the first sentence. Part fields read as words ("thread pitch"), not field names. A design that stopped
  shows why at the top of its page, each hold in plain words, with what the agents were told under "details". The
  printer's parts row and cost card agree on what is soldered and its stock, and a part out of stock says what to do.
- **Bring-up and bench.** bringup.md checks the battery's polarity with a meter before it goes in, names the real pads
  for the boot pin and the battery, and scans a cabled sensor at its own address. The motor bench firmware turns each
  motor forward and then back first, so a swapped motor lead shows on the bench, not on the floor.
- **Studio.** The design page says whether your machine is taking this design's changes right now, or what is waiting
  for it. A linked machine that never connects is removed after 30 days. Signed out, a page that doesn't exist shows a
  "not found" page, not a sign-in page. A first-visit hint no longer covers the box it points at, and a reader's page
  fetches the build guide once. Live simulations on Studio's server run in a sandbox with time and memory
  limits.
- **Free the space a CNC pack takes.** `npx bringup-mcp setup` shows each CNC pack's size on disk, and
  `npx bringup-mcp setup remove <pack>` removes it; FluidNC's alone is 2.9 GB.
- **Routing in its own setup step.** `npx bringup-mcp setup routing` installs Freerouting and a pinned Java runtime
  (about 125 MB), downloaded from their own releases and checked against checksums fixed in the source; a download that
  doesn't match installs nothing. Freerouting's board steps and the fab checks use your own KiCad 10 when kicad-cli and
  its Python both report 10.x; otherwise Docker's kicad/kicad:10.0 image (about 2.6 GB). An older KiCad is named, with
  its version, and not used. `npx bringup-mcp doctor` shows a KiCad row with the reason and a Freerouting row.
  - **A missing router is said first.** When a board needs Freerouting and it isn't set up, the build's error starts
    with that and names `npx bringup-mcp setup routing`, instead of "4 connection(s) left unconnected".
    `BRINGUP_FREEROUTING=off` keeps the build's own message.
- **Setup offers what your designs need.** `npx bringup-mcp setup` reads the designs on your machine and offers only
  the tools they use: the board with its routing for any design with a board, the case and firmware, the simulator for
  a robot, and a CNC or printer pack only for a machine on that firmware. With no designs yet, it offers what a first
  design needs: board, routing, case and firmware. Every other tool is still listed, with when it will be offered;
  `setup all` and installing a tool by name work as before.
- **Nexar (Octopart) as a shop key.** `npx -y bringup-mcp shops add nexar` saves your own Nexar app's Client ID and
  Secret. A part you open in the local hub (or `shops price <part>`) then shows Nexar's lowest one-off US-dollar price
  and stock across authorized sellers, linked to the part on Octopart, as its terms ask. Answers are kept on this
  machine at most 24 hours (~/.bringup/cache, which also spares your monthly quota), never in the design, the catalog
  or Studio. Not yet tried against the live API: that waits for someone with a key to run `shops test nexar` and one
  lookup.
- **"No answer" is no longer "not listed".** When DigiKey, Mouser or Nexar doesn't answer (a spent quota, an outage, a
  refused key), the part's line says so instead of claiming the shop doesn't list it.
- **Docs: your own shop keys.** A new page says what a shop key is, that it stays on your machine, and how to add, check
  and remove one; Studio's "where to buy" points to it.
- **Login without opening a browser.** `BRINGUP_NO_BROWSER=1` (or `BROWSER=true`) stops `login` and `connect` from
  opening a tab: they print a code to type at Studio's pair page, as on a machine without a browser. Your agent's
  `studio_login` then asks you to run `npx -y bringup-mcp connect` in your own terminal. Closing the login prompt while
  it waits for approval saves nothing and cancels the code at Studio.

### Known issues
- The CNC example's report can list decoupling capacitors a little past 5 mm of copper from their pins (for example
  C15/C21 on the stepper drivers); these are warnings to check in KiCad, not holds.

### For contributors
- **Tests never read your cache.** Every test runner (`npm test`, test:affected, test:slow) gives the tests their own
  empty cache folder, so a part read on your machine today never changes a test's answer.
- **test:affected runs the tests that read files by name.** A change to a catalog data file runs every test that
  names it, and a change to the pages runs the HTML escape check.
- **No silent skips in the heavy test slot.** A test skipped because a toolchain is missing (PlatformIO, QEMU, the
  .venv's tools) now fails its file there, and the run names the missing links. Before, a heavy run that had skipped
  every firmware build still looked green.
- **Timing tests hold on a busy machine.** A speed check compares the same code at twice the input (about twice the
  time, never four) or against a baseline measured alongside it, never a fixed number of milliseconds.
- **The tournament score prices a design's own part** even when LCSC no longer lists it.
- **A test gate never runs the whole suite by accident.** `test:affected --run` refuses an empty selection, or one
  with only heavy files without `--heavy`, and exits 2, so a gate chained with `&&` stops there. `npm run test:light`
  runs the affected unit files only; browser files wait for a slot.
- **Browser tests never pass by skipping.** A browser test file that skips because Playwright's Chromium isn't found
  now fails its run, in the slot or out of it, and the runner finds Playwright's browsers in the login user's cache
  even when a test run moves HOME.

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
