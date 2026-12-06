"""A stepper machine's printed parts (src/cnc/parts-list.ts lists the bought ones; the user, 30 Nov 2026: "all the parts
that need printing"). From the input JSON src/tools/cnc-printed.ts writes, every number from catalog/mechanics.json:

- motor-mount: an L bracket for a NEMA 17 on the frame's extrusion: the face plate with the motor's pilot boss hole and
  its four screw holes (the stepper's holeSpacingMm, holeThreadMm, pilotMm), and a foot with two M5 holes 20 mm apart
  for the frame's T-nuts. One per motor.
- spindle-clamp (a mill): a block bored for the spindle's body (bodyDiaMm), slit on one side and closed by one M5
  clamp screw, with two M5 holes into the frame's T-nuts.

Clearances are ESTIMATES for an FDM print: +0.4 mm on a screw hole, +0.5 mm on the pilot, +0.3 mm on the spindle's bore.

usage: cnc_printed.py <input.json> <out dir>
writes <out>/cnc/<part>.step and .stl, and parts.json ([{name, qty, file, sizeMm, print}]), with the print check's
findings (py/printcheck.py)."""

import json
import sys
from pathlib import Path

from build123d import Box, Cylinder, Pos, Rot, export_step, export_stl

sys.path.insert(0, str(Path(__file__).parent))
from printcheck import bed_issue, wall_issues  # noqa: E402

PLATE_T = 5.0  # the motor face plate and the foot, mm
MARGIN = 4.0  # material beyond the motor's frame, mm
SCREW_CLEAR = 0.4
PILOT_CLEAR = 0.5
BORE_CLEAR = 0.3
M5_HOLE = 5.0 + SCREW_CLEAR
FRAME_HOLE_PITCH = 20.0  # two M5 holes along the extrusion's slot, mm
CLAMP_WALL = 6.0
CLAMP_H = 30.0
SLIT = 2.0


def motor_mount(m):
    side = m["frameMm"] + 2 * MARGIN
    face = Box(side, PLATE_T, side)
    face = face - Cylinder((m["pilotMm"] + PILOT_CLEAR) / 2, PLATE_T * 3, rotation=(90, 0, 0))
    h = m["holeSpacingMm"] / 2
    for x in (-h, h):
        for z in (-h, h):
            face = face - Pos(x, 0, z) * Cylinder((m["holeThreadMm"] + SCREW_CLEAR) / 2, PLATE_T * 3, rotation=(90, 0, 0))
    foot_d = 20.0 + PLATE_T
    foot = Pos(0, -(foot_d - PLATE_T) / 2, -side / 2 - PLATE_T / 2) * Box(side, foot_d, PLATE_T)
    for x in (-FRAME_HOLE_PITCH / 2, FRAME_HOLE_PITCH / 2):
        foot = foot - Pos(x, -(foot_d - PLATE_T) / 2 - PLATE_T / 2, -side / 2 - PLATE_T / 2) * Cylinder(M5_HOLE / 2, PLATE_T * 3)
    return face + foot


def spindle_clamp(s):
    bore = s["bodyDiaMm"] + BORE_CLEAR
    outer = bore + 2 * CLAMP_WALL
    block = Box(outer, outer + 16, CLAMP_H)
    block = block - Pos(0, 0, 0) * Cylinder(bore / 2, CLAMP_H * 2)
    # The slit toward +y and the clamp ears' M5 screw across it.
    block = block - Pos(0, outer / 2 + 4, 0) * Box(SLIT, outer / 2 + 8, CLAMP_H * 2)
    block = block - Pos(0, outer / 2 + 4, 0) * Rot(0, 90, 0) * Cylinder(M5_HOLE / 2, outer * 2)
    # Two M5 holes through the back (-y) into the frame's T-nuts.
    for z in (-FRAME_HOLE_PITCH / 2 + 2, FRAME_HOLE_PITCH / 2 - 2):
        block = block - Pos(0, -(outer / 2 + 8), z) * Rot(90, 0, 0) * Cylinder(M5_HOLE / 2, 30)
    return block


def size_of(part):
    bb = part.bounding_box()
    return [round(bb.size.X, 1), round(bb.size.Y, 1), round(bb.size.Z, 1)]


def main():
    data = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2]) / "cnc"
    out.mkdir(parents=True, exist_ok=True)
    built = []
    parts = []
    if data.get("motor"):
        parts.append(("motor-mount", data["motor"]["count"], motor_mount(data["motor"])))
    if data.get("spindle"):
        parts.append(("spindle-clamp", 1, spindle_clamp(data["spindle"])))
    for name, qty, part in parts:
        export_step(part, str(out / f"{name}.step"))
        export_stl(part, str(out / f"{name}.stl"))
        issues = [i for i in [bed_issue(name, part, data.get("bedMm", [256, 256, 256]))] if i] + wall_issues({f"{name} plate": PLATE_T if name == "motor-mount" else CLAMP_WALL})
        built.append({"name": name, "qty": qty, "file": f"{name}.stl", "sizeMm": size_of(part), "print": {"ok": not issues, "issues": issues}})
    (out / "parts.json").write_text(json.dumps(built, indent=1))
    for b in built:
        print(f"{b['name']} x{b['qty']}: {b['sizeMm']} mm{'' if b['print']['ok'] else ' ' + '; '.join(b['print']['issues'])}")


if __name__ == "__main__":
    main()
