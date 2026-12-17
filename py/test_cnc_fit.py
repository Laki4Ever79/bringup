"""The assembly check (BRI-150, and BRI-170's supported footprint) catches the clashes found by hand in BRI-144 and its own first run: each old shape is
rebuilt here and must trip it; today's parts must pass. Run: .venv/bin/python py/test_cnc_fit.py"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import cnc_printed as c  # noqa: E402
from build123d import Box, Cylinder, Pos, Rot  # noqa: E402

MOTOR = {"frameMm": 42.3, "holeSpacingMm": 31.0, "holeThreadMm": 3.0, "pilotMm": 22.0, "plateMm": 5.0}
DATA = {"motor": MOTOR, "spindle": {"bodyDiaMm": 52.0}}


def old_spindle_clamp(s):
    """Before BRI-144's fix: the back screws' heads had no counterbore, so they stood in the bore."""
    bore = s["bodyDiaMm"] + c.BORE_CLEAR
    outer = bore + 2 * c.CLAMP_WALL
    block = Box(outer, outer + 16, c.CLAMP_H) - Cylinder(bore / 2, c.CLAMP_H * 2)
    for z in (-c.FRAME_HOLE_PITCH / 2 + 2, c.FRAME_HOLE_PITCH / 2 - 2):
        block = block - Pos(0, -(outer / 2 + 8), z) * Rot(90, 0, 0) * Cylinder(c.M5_HOLE / 2, 30)
    return block


def old_endstop_holder():
    """Before BRI-150: the M5 under the upright."""
    return (Box(20.0, 12.0, c.CLAMPED) + Pos(0, 4.5, 6.5) * Box(20.0, 3.0, 10.0)) - Cylinder(c.M5_HOLE / 2, 10.0)


def old_foot():
    """Before BRI-150: a 9 mm counterbore, narrower than a button head."""
    h = 10.0
    return Cylinder(12.0, h) - Cylinder(c.M5_HOLE / 2, 30.0) - Pos(0, 0, -h / 2 + (h - c.CLAMPED) / 2) * Cylinder(9.0 / 2, h - c.CLAMPED)


def old_corner_bracket():
    """BRI-144's first bracket: a gusset in the corner's middle, where the heads go."""
    return c.corner_bracket() + Pos(-20.0 / 2 + 5.0 + 3, 0, 5.0 / 2 + 3) * Rot(90, 0, 0) * Cylinder(3.0, 20.0)


def old_z_top_support():
    """Before BRI-150: the 608's pocket through the whole block, no shoulder."""
    block = Box(30.0, 30.0, 10.0) - Cylinder(c.BEARING_608 / 2, 7.0 * 2) - Cylinder(5.0, 30.0)
    for x in (-11.0, 11.0):
        block = block - Pos(x, 11.0, 0) * Cylinder(c.M5_HOLE / 2, 30.0)
    return block


def deep_foot_mount(extra=10.0):
    """BRI-170: the motor mount with its foot 10 mm deeper (35 mm), past the 2020 rail's back edge into the air."""
    t = MOTOR["plateMm"]
    side = MOTOR["frameMm"] + 2 * c.MARGIN
    back = -20.0 - t / 2  # the foot's back edge today, flush with the rail's
    return c.motor_mount(MOTOR) + Pos(0, back - extra / 2, -side / 2 - t / 2) * Box(side, extra, t)


def issues(name, part, data=DATA):
    return c.fit_issues(name, part, data)[0]


def main():
    failed = []

    def expect(what, got, clash):
        ok = bool(got) == clash
        print(("ok   " if ok else "FAIL ") + what + (f": {'; '.join(got)}" if got else ""))
        if not ok:
            failed.append(what)

    expect("old spindle clamp trips", issues("spindle-clamp", old_spindle_clamp(DATA["spindle"])), True)
    c.ENDSTOP_HOLE_Y, y = 0.0, c.ENDSTOP_HOLE_Y  # its screw where it was
    expect("old endstop holder trips", issues("endstop-holder", old_endstop_holder()), True)
    c.ENDSTOP_HOLE_Y = y
    expect("old foot trips", issues("foot", old_foot()), True)
    expect("old corner bracket trips", issues("corner-bracket", old_corner_bracket()), True)
    expect("old z-top support trips", issues("z-top-support", old_z_top_support()), True)
    expect("a 35 mm foot on a 2020 rail trips (BRI-170)", issues("motor-mount", deep_foot_mount()), True)
    expect("a foot 0.4 mm deeper (print tolerance) still fits", issues("motor-mount", deep_foot_mount(0.4)), False)
    for name, part in [("spindle-clamp", c.spindle_clamp(DATA["spindle"])), ("motor-mount", c.motor_mount(MOTOR)), ("corner-bracket", c.corner_bracket()), ("idler-mount", c.idler_mount()), ("endstop-holder", c.endstop_holder()), ("foot", c.foot()), ("x-carriage", c.x_carriage()), ("z-top-support", c.z_top_support())]:
        expect(f"{name} today fits", issues(name, part), False)
    if failed:
        sys.exit(f"{len(failed)} failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
