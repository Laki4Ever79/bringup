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
# 55 mm tall, flush with the body's front end: what passes the cut check at the spindle's full power (lead-2's item a,
# src/printer/printed-parts.ts); 6 mm walls keep the stocked M5x60 across the ears.
CLAMP_H = 55.0
SLIT = 2.0
# A mill's motor mount: two ribs down the face plate's edges, on the side of the foot and standing on it, so the plate
# takes the screw's thrust in a cut (src/printer/printed-parts.ts' cut check); ribMm in the input, 0 for a printer.
RIB_T = 5.0


def motor_mount(m):
    PLATE_T = m.get("plateMm", 5.0)  # a printer's motor plates are 6 mm (src/printer/printed-parts.ts' stiffness check)
    side = m["frameMm"] + 2 * MARGIN
    face = Box(side, PLATE_T, side)
    face = face - Cylinder((m["pilotMm"] + PILOT_CLEAR) / 2, PLATE_T * 3, rotation=(90, 0, 0))
    h = m["holeSpacingMm"] / 2
    for x in (-h, h):
        for z in (-h, h):
            face = face - Pos(x, 0, z) * Cylinder((m["holeThreadMm"] + SCREW_CLEAR) / 2, PLATE_T * 3, rotation=(90, 0, 0))
    rib = m.get("ribMm", 0.0)
    for sx in ((-1, 1) if rib else ()):
        face = face + Pos(sx * (side / 2 - RIB_T / 2), -(PLATE_T / 2 + rib / 2), 0) * Box(RIB_T, rib, side)
    foot_d = 20.0 + PLATE_T
    foot = Pos(0, -(foot_d - PLATE_T) / 2, -side / 2 - PLATE_T / 2) * Box(side, foot_d, PLATE_T)
    for x in (-FRAME_HOLE_PITCH / 2, FRAME_HOLE_PITCH / 2):
        foot = foot - Pos(x, -(foot_d - PLATE_T) / 2 - PLATE_T / 2, -side / 2 - PLATE_T / 2) * Cylinder(M5_HOLE / 2, PLATE_T * 3)
        if PLATE_T > CLAMPED:  # the head's seat on the foot's top, CLAMPED above its bottom
            foot = foot - Pos(x, -(foot_d - PLATE_T) / 2 - PLATE_T / 2, -side / 2 - PLATE_T + CLAMPED) * spot_face(PLATE_T - CLAMPED)
    return face + foot


def spindle_clamp(s):
    bore = s["bodyDiaMm"] + BORE_CLEAR
    outer = bore + 2 * CLAMP_WALL
    block = Box(outer, outer + 16, CLAMP_H)
    block = block - Pos(0, 0, 0) * Cylinder(bore / 2, CLAMP_H * 2)
    # The two back screws' heads sit in counterbores from the bore side, 6.7 mm of wall under them (an M5x12 at full
    # engagement): standing in the bore, they kept the spindle out (BRI-150).
    back = -(outer / 2 + 8)
    seat = back + 6.7
    for z in (-FRAME_HOLE_PITCH / 2 + 2, FRAME_HOLE_PITCH / 2 - 2):
        block = block - Pos(0, seat / 2, z) * Rot(90, 0, 0) * Cylinder(HEAD_SEAT, abs(seat))
    # The slit toward +y and the clamp ears' two M5 screws across it, a quarter of the height from each end.
    block = block - Pos(0, outer / 2 + 4, 0) * Box(SLIT, outer / 2 + 8, CLAMP_H * 2)
    for z in (-CLAMP_H / 4, CLAMP_H / 4):
        block = block - Pos(0, outer / 2 + 4, z) * Rot(0, 90, 0) * Cylinder(M5_HOLE / 2, outer * 2)
    # Two M5 holes through the back (-y) into the frame's T-nuts.
    for z in (-FRAME_HOLE_PITCH / 2 + 2, FRAME_HOLE_PITCH / 2 - 2):
        block = block - Pos(0, -(outer / 2 + 8), z) * Rot(90, 0, 0) * Cylinder(M5_HOLE / 2, 30)
    return block


# The printer's own parts (src/printer/printed-parts.ts, BRI-144): simple, printable shapes whose load-bearing sections
# are the ones the stiffness check measured (corner 5 mm, idler 6 mm, carriage 6 mm, motor plates 6 mm). ESTIMATED
# clearances as above; a 608 bearing for the Z screw's top (22 mm bore), M3 for the endstop and idler bolts.
BEARING_608 = 22.0 + 0.2
# A 608's outer ring is 22 mm across and 7 mm wide; the housing's shoulder must stay under its Da max of 20 mm and clear
# the inner ring and screw: a 16 mm hole leaves a 2-3 mm ledge for the outer ring only (SKF 608 dimensions; the pocket
# went through the 10 mm block before, so the bearing had nothing to sit on, BRI-150).
BEARING_608_W = 7.0
BEARING_SHOULDER = 16.0
M3_HOLE = 3.0 + SCREW_CLEAR
# Plastic under an M5 head into a 20-series T-nut: 4.7 mm takes an M5x10 at full engagement (5.3 mm into the slot,
# lead-3's rule from Misumi's HFS5 and drop-in nut drawings); a thicker plate gets a spot-face of the head's size there.
CLAMPED = 4.7
HEAD_SEAT = 10.0 / 2  # an M5 cap or button head (8.5 / 9.5 mm across) with clearance


def spot_face(depth):
    """A head-sized flat seat `depth` deep, its floor at the part's local z = 0, opening upward."""
    return Pos(0, 0, depth / 2) * Cylinder(HEAD_SEAT, depth)


def corner_bracket():
    t, leg = 5.0, 20.0
    l = Box(leg, 20.0, t) + Pos(-leg / 2 + t / 2, 0, leg / 2 - t / 2) * Box(t, 20.0, leg)
    # Gussets at the two side edges, clear of the screw heads on the centre line (an M5 cap head is 8.5 mm across and
    # 5 mm tall; a stub in the corner's middle hit it).
    for y in (-9.0, 9.0):
        l = l + Pos(-leg / 2 + t + 3, y, t / 2 + 3) * Rot(90, 0, 0) * Cylinder(3.0, 2.0)
    l = l - Pos(leg / 4, 0, 0) * Cylinder(M5_HOLE / 2, t * 3)
    l = l - Pos(-leg / 2 + t / 2, 0, leg / 4 + t / 2) * Rot(0, 90, 0) * Cylinder(M5_HOLE / 2, t * 3)
    # The heads' seats inside the L, CLAMPED of each leg left under them.
    l = l - Pos(leg / 4, 0, -t / 2 + CLAMPED) * spot_face(t - CLAMPED)
    l = l - Pos(-leg / 2 + CLAMPED, 0, leg / 4 + t / 2) * Rot(0, 90, 0) * spot_face(t - CLAMPED)
    return l


def idler_mount():
    t = 6.0
    plate = Box(40.0, 20.0, t)
    for x in (-FRAME_HOLE_PITCH / 2 - 5, FRAME_HOLE_PITCH / 2 - 5):
        plate = plate - Pos(x, 0, 0) * Cylinder(M5_HOLE / 2, t * 3)
        plate = plate - Pos(x, 0, -t / 2 + CLAMPED) * spot_face(t - CLAMPED)
    plate = plate + Pos(15.0, 0, 9.0) * Box(10.0, 20.0, 12.0)
    # The idler's axle: an M5 bolt through its 5 mm bore (a 20T or 25T GT2 toothed idler, flanges up to 18 mm across,
    # sit beside the cheek: their bottom stays above the extrusion under the plate).
    return plate - Pos(15.0, 0, 11.0) * Rot(90, 0, 0) * Cylinder(M5_HOLE / 2, 40.0)


def x_carriage():
    t = 6.0
    plate = Box(60.0, 40.0, t)
    plate = plate - Cylinder(8.5, t * 3)  # the hotend's heatsink (E3D-style groove mount, 16 mm)
    for x in (-24.0, 24.0):
        plate = plate - Pos(x, 15.0, 0) * Box(2.0, 8.0, t * 3)  # belt clamp slots
        plate = plate - Pos(x, -12.0, 0) * Cylinder(M3_HOLE / 2, t * 3)  # the rail block's screws
    return plate


def extruder_body(m):
    side = m["frameMm"]
    body = Box(side, 24.0, side)
    body = body - Cylinder((m["pilotMm"] + PILOT_CLEAR) / 2, 60.0, rotation=(90, 0, 0))
    h = m["holeSpacingMm"] / 2
    for x in (-h, h):
        for z in (-h, h):
            body = body - Pos(x, 0, z) * Cylinder((m["holeThreadMm"] + SCREW_CLEAR) / 2, 60.0, rotation=(90, 0, 0))
    return body - Pos(6.0, 0, 0) * Cylinder(1.0, side * 2)  # the filament's 2 mm path past the drive gear


def z_top_support():
    block = Box(30.0, 30.0, 10.0)
    # The pocket from the top, 7 mm deep, and the shoulder's hole below it for the lead screw.
    block = block - Pos(0, 0, 5.0 - BEARING_608_W / 2) * Cylinder(BEARING_608 / 2, BEARING_608_W) - Cylinder(BEARING_SHOULDER / 2, 30.0)
    for x in (-11.0, 11.0):
        block = block - Pos(x, 11.0, 0) * Cylinder(M5_HOLE / 2, 30.0)
    return block


ENDSTOP_HOLE_Y = -2.5  # the M5's head (9.5 mm across) stays 0.75 mm off the upright at y = 3 (BRI-150)


def endstop_holder():
    return (Pos(0, -1.0, 0) * Box(20.0, 14.0, CLAMPED) + Pos(0, 4.5, 6.5) * Box(20.0, 3.0, 10.0)) - Pos(0, ENDSTOP_HOLE_Y, 0) * Cylinder(M5_HOLE / 2, 10.0) - Pos(-4.75, 4.5, 8.0) * Rot(90, 0, 0) * Cylinder(1.1, 10.0) - Pos(4.75, 4.5, 8.0) * Rot(90, 0, 0) * Cylinder(1.1, 10.0)


def foot():
    # An M5 screw up into a T-nut in the bottom rail; its head sunk in a counterbore so the foot stands on plastic
    # (a cap head: 8.5 mm across, 5 mm tall).
    h = 10.0
    return Cylinder(12.0, h) - Cylinder(M5_HOLE / 2, 30.0) - Pos(0, 0, -h / 2 + (h - CLAMPED) / 2) * Cylinder(HEAD_SEAT, h - CLAMPED)


def cable_clip():
    return (Box(14.0, 8.0, 2.0) + Pos(0, 0, 3.0) * Box(6.0, 8.0, 4.0)) - Pos(0, 0, 3.5) * Rot(90, 0, 0) * Cylinder(2.5, 20.0)


# The assembly check (BRI-150): each printed part with the bought things that go in, on and round it, where the build
# puts them, in the part's own frame. The heads are an envelope of the M5 heads we stock (a button head 9.5 mm across, a
# cap head 5 mm tall). Every thing must stay out of the part, and the bought bodies out of each other: a head standing in
# the spindle's bore, a gusset where a head goes (both found by hand in BRI-144) are what this catches.
HEAD_R, HEAD_H = 9.5 / 2, 5.0
M3_HEAD_R, M3_HEAD_H = 5.5 / 2, 3.0
EXTRUSION = 20.0
OVERLAP_MM3 = 0.5  # below this, two faces touching


def along_z(r, z0, z1):
    return Pos(0, 0, (z0 + z1) / 2) * Cylinder(r, abs(z1 - z0))


def along_y(r, y0, y1):
    return Pos(0, (y0 + y1) / 2, 0) * Rot(90, 0, 0) * Cylinder(r, abs(y1 - y0))


def along_x(r, x0, x1):
    return Pos((x0 + x1) / 2, 0, 0) * Rot(0, 90, 0) * Cylinder(r, abs(x1 - x0))


def m5_down(x, y, z_seat):
    """An M5 into a T-nut below: its head standing on the seat at z_seat, its shank down through the part."""
    return [(f"M5 head at x {x:g}", True, Pos(x, y, 0) * along_z(HEAD_R, z_seat, z_seat + HEAD_H)), (f"M5 shank at x {x:g}", False, Pos(x, y, 0) * along_z(2.5, z_seat - 12, z_seat))]


def fits_of(name, data):
    """[(label, pairwise, solid)]: pairwise bodies are also checked against each other."""
    if name in ("motor-mount", "xy-motor-mount", "z-motor-mount"):
        m = data["motor"]
        t = m.get("plateMm", 5.0)
        side = m["frameMm"] + 2 * MARGIN
        hy = -(20.0 + t - t) / 2 - t / 2
        seat = -side / 2 - t + min(CLAMPED, t)
        f = [("the extrusion under the foot", True, Pos(0, hy, -side / 2 - t - EXTRUSION / 2) * Box(200, EXTRUSION, EXTRUSION))]
        for x in (-FRAME_HOLE_PITCH / 2, FRAME_HOLE_PITCH / 2):
            f += m5_down(x, hy, seat)
        # The motor behind the face, away from the foot (over the foot its body meets the foot screws' heads); its
        # shaft and pulley out of the front, its four M3 heads on the front.
        f.append(("the motor's body", True, Pos(0, t / 2 + 20, 0) * Box(m["frameMm"], 40, m["frameMm"])))
        f.append(("the motor's pilot", False, along_y(m["pilotMm"] / 2, t / 2 - 2, t / 2)))
        f.append(("the motor's shaft", False, along_y(2.5, t / 2, -t / 2 - 24)))
        f.append(("the pulley", True, along_y(8.0, -t / 2 - 1, -t / 2 - 17)))
        h = m["holeSpacingMm"] / 2
        for x in (-h, h):
            for z in (-h, h):
                f.append((f"M3 head at {x:g},{z:g}", True, Pos(x, 0, z) * along_y(M3_HEAD_R, -t / 2, -t / 2 - M3_HEAD_H)))
        return f
    if name == "spindle-clamp":
        bore = data["spindle"]["bodyDiaMm"] + BORE_CLEAR
        back = -((bore + 2 * CLAMP_WALL) / 2 + 8)
        f = [("the spindle's body", True, along_z(data["spindle"]["bodyDiaMm"] / 2, -60, 60)), ("the extrusion behind", True, Pos(0, back - EXTRUSION / 2, 0) * Box(EXTRUSION, EXTRUSION, 200))]
        for z in (-FRAME_HOLE_PITCH / 2 + 2, FRAME_HOLE_PITCH / 2 - 2):
            f.append((f"back M5 head at z {z:g}", True, Pos(0, 0, z) * along_y(HEAD_R, back + 6.7, back + 6.7 + HEAD_H)))
            f.append((f"back M5 shank at z {z:g}", False, Pos(0, 0, z) * along_y(2.5, back - 5.3, back + 6.7)))
        return f
    if name == "corner-bracket":
        t, leg = 5.0, 20.0
        return [
            ("the extrusion under the bracket", True, Pos(-leg / 2 + 100, 0, -t / 2 - EXTRUSION / 2) * Box(200, EXTRUSION, EXTRUSION)),
            ("the post beside the bracket", True, Pos(-leg / 2 - EXTRUSION / 2, 0, -t / 2 - EXTRUSION + 100) * Box(EXTRUSION, EXTRUSION, 200)),
            *m5_down(leg / 4, 0, -t / 2 + CLAMPED),
            ("M5 head into the post", True, Pos(0, 0, leg / 4 + t / 2) * along_x(HEAD_R, -leg / 2 + CLAMPED, -leg / 2 + CLAMPED + HEAD_H)),
            ("M5 shank into the post", False, Pos(0, 0, leg / 4 + t / 2) * along_x(2.5, -leg / 2 - 5.3, -leg / 2 + CLAMPED)),
        ]
    if name == "idler-mount":
        t = 6.0
        f = [("the extrusion under the plate", True, Pos(0, 0, -t / 2 - EXTRUSION / 2) * Box(200, EXTRUSION, EXTRUSION))]
        for x in (-FRAME_HOLE_PITCH / 2 - 5, FRAME_HOLE_PITCH / 2 - 5):
            f += m5_down(x, 0, -t / 2 + CLAMPED)
        # The toothed idler (18 mm flanges, 9 mm wide) on the M5x30 axle beside the cheek; the axle's head on the far side.
        f.append(("the idler", True, Pos(15.0, 0, 11.0) * along_y(9.0, 10.5, 19.5)))
        f.append(("the axle", False, Pos(15.0, 0, 11.0) * along_y(2.5, -10, 20)))
        f.append(("the axle's head", True, Pos(15.0, 0, 11.0) * along_y(HEAD_R, -10, -10 - HEAD_H)))
        return f
    if name == "endstop-holder":
        return [("the extrusion under it", True, Pos(0, 0, -CLAMPED / 2 - EXTRUSION / 2) * Box(200, EXTRUSION, EXTRUSION)), *m5_down(0, ENDSTOP_HOLE_Y, CLAMPED / 2),
                ("the switch", True, Pos(0, 6.0 + 3.25, 6.5) * Box(20.0, 6.5, 10.0))]
    if name == "foot":
        # Upside down under the bottom rail: the head in the counterbore, its shank up into the rail's T-nut.
        top = 5.0
        return [("the bottom rail", True, Pos(0, 0, top + EXTRUSION / 2) * Box(200, EXTRUSION, EXTRUSION)),
                ("M5 head", True, along_z(HEAD_R, top - CLAMPED, top - CLAMPED - HEAD_H)), ("M5 shank", False, along_z(2.5, top - CLAMPED, top + 5.3)),
                ("the floor", True, Pos(0, 0, -top - 5) * Box(100, 100, 10))]
    if name == "z-top-support":
        # The 608 down in its pocket on the shoulder, the lead screw (8 mm) through it.
        return [("the 608 bearing", True, along_z(22.0 / 2, 5.0 - BEARING_608_W, 5.0)), ("the lead screw", False, along_z(4.0, -40, 40))]
    if name == "x-carriage":
        f = [("the hotend's heatsink", True, along_z(8.0, -30, 30))]
        for x in (-24.0, 24.0):
            f.append((f"rail block M3 head at x {x:g}", True, Pos(x, -12.0, 0) * along_z(M3_HEAD_R, 3.0, 3.0 + M3_HEAD_H)))
        return f
    return []


# What each part's check takes as given about the build: said in its fit entry, and in the build guide.
ASSUMES = {
    "motor-mount": ["the motor's body sits behind the face plate, on the side away from the foot: over the foot it would rest on the foot's M5 heads",
                    "the face plate stands just in front of the rail, the foot under it past the rail's edge by the plate's thickness; the rest of the foot rests on the rail (BRI-170)"],
    "z-top-support": ["the 608 rests on the pocket's shoulder (a 16 mm hole under it)"],
    "spindle-clamp": ["the clamp sits flush with the spindle body's front end (the tool's end): its cut check takes the tool 30 mm beyond it",
                      "the clamp is wider than a 20 mm rail on both sides (the bore needs it): a sideways cut prying it about the rail's edges is NOT CHECKED (BRI-170)"],
}
ASSUMES["xy-motor-mount"] = ASSUMES["z-motor-mount"] = ASSUMES["motor-mount"]


def seated(name, part):
    """A bearing must rest on plastic: moved 0.2 mm down into its seat, it meets the part."""
    if name != "z-top-support":
        return []
    ring = Pos(0, 0, -0.2) * along_z(22.0 / 2, 5.0 - BEARING_608_W, 5.0) - along_z(BEARING_SHOULDER / 2 - 0.5, -10, 10)
    return [] if (part & ring).volume > OVERLAP_MM3 else ["the 608 bearing has no shoulder to rest on"]


# The supported footprint (BRI-170): a part bolted to a rail presses its face on the rail's face, and any of that face past
# the rail's edge is in the air. It carries nothing, and the part pivots on the rail's edge however far it reaches (a
# 35 mm foot on a 2020 rail stiffens nothing: src/printer/printed-parts.ts' MOUNT_PIVOT_MM). The bolted face is the rail
# face a screw's shank goes through; past each edge of it, SUPPORT_TOL of print tolerance, or what the part means to hang
# over (OVERHANG_OK, said in its ASSUMES). A part that carries the rail (the foot) rather than hanging off it isn't checked.
SUPPORT_TOL = 0.5
SKIN = 0.2
OVERHANG_OK = {
    # The face plate stands just in front of the rail, so the motor hangs beside it: the foot runs under the plate.
    ("motor-mount", "+Y"): lambda data: data["motor"].get("plateMm", 5.0),
    # The bore needs the width: the clamp is wider than a 20 mm rail on both sides.
    ("spindle-clamp", "-X"): lambda data: ((data["spindle"]["bodyDiaMm"] + BORE_CLEAR + 2 * CLAMP_WALL) - EXTRUSION) / 2,
    ("spindle-clamp", "+X"): lambda data: ((data["spindle"]["bodyDiaMm"] + BORE_CLEAR + 2 * CLAMP_WALL) - EXTRUSION) / 2,
}
OVERHANG_OK[("xy-motor-mount", "+Y")] = OVERHANG_OK[("z-motor-mount", "+Y")] = OVERHANG_OK[("motor-mount", "+Y")]
CARRIES_THE_RAIL = ("foot",)
RAILS = ("the extrusion", "the post", "the bottom rail")


def _lo(bb, i):
    return (bb.min.X, bb.min.Y, bb.min.Z)[i]


def _hi(bb, i):
    return (bb.max.X, bb.max.Y, bb.max.Z)[i]


def overhangs(name, part, data):
    """[(rail label, the face, the edge as "+Y", mm past it)]: the part's bolted faces past their rail's edges."""
    if name in CARRIES_THE_RAIL:
        return []
    fits = fits_of(name, data)
    shanks = [s for label, _, s in fits if "shank" in label]
    out = []
    pb = part.bounding_box()
    for label, _, rail in fits:
        if not label.startswith(RAILS):
            continue
        eb = rail.bounding_box()
        for ai, a in enumerate("XYZ"):
            for side in (-1, 1):
                plane = _hi(eb, ai) if side > 0 else _lo(eb, ai)
                # A SKIN-thick slab just outside this face of the rail, as wide as the part: the part's layer on it.
                size = [pb.size.X + 2, pb.size.Y + 2, pb.size.Z + 2]
                size[ai] = SKIN
                at = [pb.center().X, pb.center().Y, pb.center().Z]
                at[ai] = plane + side * SKIN / 2
                slab = Pos(*at) * Box(*size)
                layer = part & slab
                if layer.volume < 1e-3 or not any((s & slab).volume > 1e-3 for s in shanks):
                    continue
                lb = layer.bounding_box()
                for bi, b in enumerate("XYZ"):
                    if bi == ai:
                        continue
                    for s, v in ((-1, _lo(eb, bi) - _lo(lb, bi)), (1, _hi(lb, bi) - _hi(eb, bi))):
                        if v > 1e-3:
                            out.append((label, f"{'+' if side > 0 else '-'}{a}", f"{'+' if s > 0 else '-'}{b}", v))
    return out


def unsupported(name, part, data):
    """The overhangs past what the part means to hang over: each a sentence."""
    out = []
    for label, face, edge, mm in overhangs(name, part, data):
        ok = OVERHANG_OK.get((name, edge), lambda _: 0.0)(data) + SUPPORT_TOL
        if mm > ok:
            out.append(f"its face on {label} reaches {mm:.1f} mm past the rail's {edge} edge, into the air (at most {ok:.1f}): it carries nothing there, and the part pivots on that edge")
    return out


def fit_issues(name, part, data):
    """What overlaps in the part's assembly: a thing in the part, or two bought bodies in each other (mm³)."""
    fits = fits_of(name, data)
    out = []
    for label, _, solid in fits:
        v = (part & solid).volume
        if v > OVERLAP_MM3:
            out.append(f"{label} runs into the part ({v:.0f} mm³)")
    bodies = [(l, s) for l, pw, s in fits if pw]
    for i, (a, sa) in enumerate(bodies):
        for b, sb in bodies[i + 1:]:
            v = (sa & sb).volume
            if v > OVERLAP_MM3 and not ("extrusion" in a + b and "shank" in a + b):
                out.append(f"{a} runs into {b} ({v:.0f} mm³)")
    return out + seated(name, part) + unsupported(name, part, data), len(fits)


def size_of(part):
    bb = part.bounding_box()
    return [round(bb.size.X, 1), round(bb.size.Y, 1), round(bb.size.Z, 1)]


def main():
    data = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2]) / "cnc"
    out.mkdir(parents=True, exist_ok=True)
    built = []
    parts = []
    if data.get("motor") and not data.get("printer"):
        parts.append(("motor-mount", data["motor"]["count"], motor_mount(data["motor"])))
    if data.get("spindle"):
        parts.append(("spindle-clamp", 1, spindle_clamp(data["spindle"])))
    walls = {"motor-mount": PLATE_T, "spindle-clamp": CLAMP_WALL, "corner-bracket": 5.0, "idler-mount": 6.0, "x-carriage": 6.0, "z-top-support": 10.0, "endstop-holder": CLAMPED, "extruder-body": 6.0, "foot": 6.0, "cable-clip": 2.0}
    makers = {"corner-bracket": corner_bracket, "idler-mount": idler_mount, "x-carriage": x_carriage, "z-top-support": z_top_support, "endstop-holder": endstop_holder, "foot": foot, "cable-clip": cable_clip}
    for p in data.get("printer") or []:
        if p["made"] != "printed":
            continue
        if p["name"] in ("xy-motor-mount", "z-motor-mount"):
            parts.append((p["name"], p["qty"], motor_mount(data["motor"])))
        elif p["name"] == "extruder-body":
            parts.append((p["name"], p["qty"], extruder_body(data["motor"])))
        elif p["name"] in makers:
            parts.append((p["name"], p["qty"], makers[p["name"]]()))
    for name, qty, part in parts:
        export_step(part, str(out / f"{name}.step"))
        export_stl(part, str(out / f"{name}.stl"))
        issues = [i for i in [bed_issue(name, part, data.get("bedMm", [256, 256, 256]))] if i] + wall_issues({f"{name} plate": walls.get(name, PLATE_T)})
        clash, checked = fit_issues(name, part, data)
        built.append({"name": name, "qty": qty, "file": f"{name}.stl", "sizeMm": size_of(part), "volumeMm3": round(part.volume), "areaMm2": round(part.area), "print": {"ok": not issues, "issues": issues}, "fit": {"ok": not clash, "issues": clash, "checked": checked, "assumes": ASSUMES.get(name, [])}})
    (out / "parts.json").write_text(json.dumps(built, indent=1))
    for b in built:
        print(f"{b['name']} x{b['qty']}: {b['sizeMm']} mm{'' if b['print']['ok'] else ' ' + '; '.join(b['print']['issues'])}{'' if b['fit']['ok'] else ' FIT: ' + '; '.join(b['fit']['issues'])}")


if __name__ == "__main__":
    main()
