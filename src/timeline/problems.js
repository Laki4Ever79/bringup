// A check's kinds in plain words, for every view that names a problem without its message: the ripple's result
// (ripple.js failureText), the consistency lane and the chapters' history (lanes.js), a reader's copy above all.

// The latest check's violations in words: the domains that disagree.
export const PROBLEM = {
	// Warnings a reader sees without their message (cloud/reader.ts strips messages: they can quote the brief).
	"part-unverified": "a part's detail no maker document confirms yet: check it on the part before you build",
	"connector-current": "a connector's current rating isn't confirmed for what it carries",
	"brief-quote": "a part's note copies the brief's words",
	"outline-mismatch": "board and case outlines differ",
	"cutout-misaligned": "the case's cutouts don't line up with the board",
	"cutout-missing": "the case is missing a cutout for a connector",
	"standoff-mismatch": "the case's standoffs don't meet the board's holes",
	"pin-mismatch": "the firmware's pins don't match the board",
	"net-missing": "the board is missing a connection",
	"part-mismatch": "the board's parts don't match the parts list",
	"sensor-mismatch": "the firmware drives a different sensor than the board has",
	"firmware-build-failed": "the firmware doesn't build",
	"history-overflow": "the history doesn't fit in flash",
	"part-unconnected": "a part is connected to nothing",
	"rail-underrated": "a rail is sized below the chip's current",
	"battery-short": "the battery won't last the target",
	"connector-off-edge": "a connector runs past the end of its edge",
	"part-pinned-blocked": "a part placed on the board page doesn't fit there",
	"link-edge": "a cable connector is off the edge the system runs its cable from",
	// The cost's checks (src/tools/cost.ts CostViolationKind): their slugs read as faults to a reader (rover-1 kit walk,
	// 8 Dec 2026: "price unavailable" for a part out of stock).
	"cost-stale": "the cost is from an older parts list and is being priced again",
	"price-math": "the cost's sums are being checked again",
	"price-listing": "a shop's listing doesn't match the part chosen",
	"price-outlier": "a part's price is outside the usual range, so the total leaves it out",
	"price-unavailable": "a part is out of stock at its shop for now: order it when it's back",
	"over-budget": "the design costs more than its budget",
	"part-pick": "a part picked by hand doesn't meet the design",
	"supply-choice": "the power supply's board terminal isn't proven on a built board yet",
	"supply-terminal": "the power supply's wires need a screw terminal on the board",
	"price-recheck": "a part's price is due a fresh look at its shop",
	// Holds a stopped design can show (rover-1's run first, then the machines'), in what they mean for the design.
	"mech-fit": "the robot's drive and chassis aren't designed yet",
	"plug-without-edge": "a cable connector isn't placed on a board edge, where a cable can reach it",
	"rail-missing": "a power supply rail the parts need isn't in the design",
	"space-slack": "the board is much larger than its parts need",
	"space-room": "the board is too small for its parts",
	"board-mount-mismatch": "the chassis's mounting posts don't line up with the board's holes",
	"cnc-supply": "the machine's power input or a fuse doesn't meet the protection rules",
	"cnc-fit": "a machine part doesn't fit the frame or its load",
	"print-heater": "a heater's switch, plug or fuse is missing or too small",
	"print-thermal": "a heater or its temperature reading is outside safe limits",
	"decoupling-copper-long": "a supply capacitor is farther from its pin than it should be",
	"switching-cap-far": "a regulator's capacitor is too far from its chip",
	"switching-inductor-far": "a regulator's coil is far from its chip, which can cause electrical noise",
	"plane-rail-off": "a supply runs as a track instead of on the board's power layer",
	"track-width-narrow": "a track is too narrow for the current it carries",
	"net-short": "two connections on the board touch that shouldn't",
	"rail-overload": "a supply rail can't deliver what its parts draw",
	"supply-underrated": "the power supply is too small for the design",
	"part-interference": "two parts overlap",
	"part-lifecycle": "a part is marked not recommended for new designs by its maker",
	"hardware-misfit": "a screw or fastener doesn't fit its part",
	"mech-torque": "a motor is too weak for its load",
}

// A kind with no plain words yet: its words, never its slug ("part unverified", not "part-unverified").
export const problemWords = (kind) => PROBLEM[kind] ?? String(kind ?? "a problem").replace(/-/g, " ")
