"""Freerouting's way in and out of a KiCad board (src/tools/freerouting.ts), run in the kicad/kicad image.

  freeroute.py dsn <board.kicad_pcb> <out.dsn> <track_mm> <clearance_mm> <via_mm> <drill_mm> <edge_mm>
      sets the default net class to the fab's track, clearance and via, rings the board's edge with track/via keep-outs
      <edge_mm> wide (Freerouting honours keep-outs, not KiCad's copper-to-edge rule), and writes Specctra DSN.
  freeroute.py ses <board.kicad_pcb> <in.ses> <out.kicad_pcb> [<widths.json> <clearance_mm> <edge_mm>]
      imports Freerouting's session (its tracks and vias), drops the edge keep-outs again, widens each net in widths.json
      ({net: mm}) where clearance allows (widen), refills the copper pours around the new tracks and vias, and saves the
      routed board.
  freeroute.py widen <board.kicad_pcb> <out.kicad_pcb> <widths.json> <clearance_mm> <edge_mm>
      the widening alone (for a board routed elsewhere and for the test).
  freeroute.py refill <board.kicad_pcb> <out.kicad_pcb>
      refills the copper pours only (the same step, for a board routed elsewhere and for the test).
  freeroute.py bodies <board.kicad_pcb> <out.kicad_pcb> <bodies.json>
      a rule area with no copper under each part's body ({ref: [length_mm, width_mm]}: the catalog's keepout, from its
      datasheet), on every copper layer, its own pads and the strip from each pad to the body's edge left out on the
      pads' layer; the pours' fill cut out of it. It stays on the board: Freerouting routes round it, KiCad's DRC flags
      what lands in it, and every refill keeps out of it.
"""
import json
import math
import os
import sys
import pcbnew

KEEPOUT = "bringup-edge-keepout"
BODY = "bringup-body-keepout"


# Every removal goes through here. pcbnew's Remove() hands the item to Python (thisown becomes True), so the C++ item is
# deleted when its Python proxy is collected, while the board's connectivity may still point at it. The freed memory
# then broke the SWIG types for the rest of the process: every later list, even LoadBoard, came back as a raw
# SwigPyObject, then a segfault (cnc3-real, 2 Dec 2026, the ses step's dedupe: exit 139 and a fallback to 2 layers).
# Disowned, the item lives until the process exits (a few kB in a short-lived script).
def drop(b, item):
    b.Remove(item)
    item.thisown = False


def edge_ring(board, mm):
    box = board.GetBoardEdgesBoundingBox()
    x0, y0, x1, y1 = box.GetLeft(), box.GetTop(), box.GetRight(), box.GetBottom()
    w = pcbnew.FromMM(mm)
    for (ax, ay, bx, by) in ((x0, y0, x1, y0 + w), (x0, y1 - w, x1, y1), (x0, y0, x0 + w, y1), (x1 - w, y0, x1, y1)):
        z = pcbnew.ZONE(board)
        z.SetIsRuleArea(True)
        z.SetDoNotAllowTracks(True)
        z.SetDoNotAllowVias(True)
        z.SetDoNotAllowPads(False)
        z.SetDoNotAllowZoneFills(True) if hasattr(z, "SetDoNotAllowZoneFills") else None
        z.SetZoneName(KEEPOUT)
        ls = pcbnew.LSET()
        ls.AddLayer(pcbnew.F_Cu)
        ls.AddLayer(pcbnew.B_Cu)
        z.SetLayerSet(ls)
        o = z.Outline()
        o.NewOutline()
        for (px, py) in ((ax, ay), (bx, ay), (bx, by), (ax, by)):
            o.Append(px, py)
        board.Add(z)


# Every unplated hole (a Tag-Connect's locating holes, a mounting hole) as a keepout for tracks and vias on every copper
# layer, the fab's hole clearance (HOLE_CLEARANCE_MM) plus half the router's track width around it: it has no copper, so
# Freerouting didn't know to keep off it (real CNC run 3's contract at 4 layers, 29 Nov 2026: a GND track 0.178 mm from
# JD1's locating hole against 0.2). Named KEEPOUT, so ses() removes it with the edge ring.
def hole_keepouts(board, track_mm):
    for fp in board.GetFootprints():
        for p in fp.Pads():
            if p.GetAttribute() != pcbnew.PAD_ATTRIB_NPTH:
                continue
            c = p.GetPosition()
            r = max(p.GetDrillSize().x, p.GetDrillSize().y) // 2 + pcbnew.FromMM(0.2 + 0.05 + track_mm / 2)
            z = pcbnew.ZONE(board)
            z.SetIsRuleArea(True)
            z.SetDoNotAllowTracks(True)
            z.SetDoNotAllowVias(True)
            z.SetDoNotAllowPads(False)
            z.SetZoneName(KEEPOUT)
            z.SetLayerSet(pcbnew.LSET.AllCuMask())
            o = z.Outline()
            o.NewOutline()
            for (dx, dy) in ((-r, -r), (r, -r), (r, r), (-r, r)):
                o.Append(c.x + dx, c.y + dy)
            board.Add(z)


def inner_keepout(board):
    box = board.GetBoardEdgesBoundingBox()
    z = pcbnew.ZONE(board)
    z.SetIsRuleArea(True)
    z.SetDoNotAllowTracks(True)
    z.SetDoNotAllowVias(False)
    z.SetDoNotAllowPads(False)
    z.SetZoneName(KEEPOUT)
    ls = pcbnew.LSET()
    ls.AddLayer(pcbnew.In1_Cu)
    ls.AddLayer(pcbnew.In2_Cu)
    z.SetLayerSet(ls)
    o = z.Outline()
    o.NewOutline()
    for (px, py) in ((box.GetLeft(), box.GetTop()), (box.GetRight(), box.GetTop()), (box.GetRight(), box.GetBottom()), (box.GetLeft(), box.GetBottom())):
        o.Append(px, py)
    board.Add(z)


# "No copper under the sensor other than at the pin pads" (SHT4x datasheet V7.3, Figure 17; the catalog's keepout). The
# body's box (its length along the footprint's x, turned with it) on every copper layer; on the pads' own layer less
# each pad and the strip from the pad out to the body's nearest edge, where its track leaves. Rotations in steps of 90°
# (the placer's); any other angle takes the turned box's bounds.
def rect(x0, y0, x1, y1):
    s = pcbnew.SHAPE_POLY_SET()
    s.NewOutline()
    for (x, y) in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
        s.Append(int(x), int(y))
    return s


def body_shapes(fp, length_mm, width_mm, escape_mm=0.0):
    c = fp.GetPosition()
    deg = fp.GetOrientationDegrees() % 180
    if abs(deg - 90) < 1e-6:
        hx, hy = pcbnew.FromMM(width_mm) / 2, pcbnew.FromMM(length_mm) / 2
    elif deg < 1e-6 or abs(deg - 180) < 1e-6:
        hx, hy = pcbnew.FromMM(length_mm) / 2, pcbnew.FromMM(width_mm) / 2
    else:
        a = math.radians(deg)
        hx = (abs(math.cos(a)) * pcbnew.FromMM(length_mm) + abs(math.sin(a)) * pcbnew.FromMM(width_mm)) / 2
        hy = (abs(math.sin(a)) * pcbnew.FromMM(length_mm) + abs(math.cos(a)) * pcbnew.FromMM(width_mm)) / 2
    x0, y0, x1, y1 = c.x - hx, c.y - hy, c.x + hx, c.y + hy
    full = rect(x0, y0, x1, y1)
    own = pcbnew.SHAPE_POLY_SET(full)
    # Each pad's way out to the body's nearest edge, at least escape_mm across (a track and its clearance on both
    # sides): a strip only as wide as the SHT40's 0.3 mm pads let Freerouting reach none of them (rover, 30 Nov 2026: 9
    # connections unrouted, the build fell back to tscircuit's copper under the body).
    half = int(pcbnew.FromMM(escape_mm) / 2)
    for p in fp.Pads():
        bb = p.GetBoundingBox()
        l, t, r, bt = bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom()
        gaps = {"l": l - x0, "r": x1 - r, "t": t - y0, "b": y1 - bt}
        far = pcbnew.FromMM(1)
        cx, cy = (l + r) // 2, (t + bt) // 2
        # Across a way out to the left or right: the pad's height and the escape; to the top or bottom: its width.
        yt, yb = min(t, cy - half), max(bt, cy + half)
        xl, xr = min(l, cx - half), max(r, cx + half)
        way = {"l": rect(x0 - far, yt, r, yb), "r": rect(l, yt, x1 + far, yb), "t": rect(xl, y0 - far, xr, bt), "b": rect(xl, t, xr, y1 + far)}
        for side in escape_sides(gaps, 2 * half):
            own.BooleanSubtract(way[side])
    return full, own


# The edges a pad escapes to: the nearest, and any other nearer than an escape's width (the SHT40's corner pads cross
# the side edge and sit 0.2 mm from the top or bottom one). The rule's intent (lead-2, 30 Nov 2026): nothing under the
# body but a pad's escape to its nearest edge. src/codegen/circuit.ts bodyEscapeSides is the same rule for tscircuit.
def escape_sides(gaps, escape):
    nearest = min(gaps, key=gaps.get)
    return [k for k in gaps if k == nearest or gaps[k] < escape]


def rule_area(b, poly, layers, name):
    for i in range(poly.OutlineCount()):
        z = pcbnew.ZONE(b)
        z.SetIsRuleArea(True)
        z.SetDoNotAllowTracks(True)
        z.SetDoNotAllowVias(True)
        z.SetDoNotAllowPads(False)
        z.SetDoNotAllowFootprints(False) if hasattr(z, "SetDoNotAllowFootprints") else None
        z.SetDoNotAllowZoneFills(True) if hasattr(z, "SetDoNotAllowZoneFills") else z.SetDoNotAllowCopperPour(True)
        z.SetZoneName(name)
        z.SetLayerSet(layers)
        o = z.Outline()
        o.NewOutline()
        line = poly.Outline(i)
        for k in range(line.PointCount()):
            o.Append(line.CPoint(k).x, line.CPoint(k).y)
        b.Add(z)


# Over a track and its clearance on both sides, so a router isn't on the edge of a pad's way out.
ESCAPE_MARGIN_MM = 0.05


# How wide a pad's way out from under a body must be: the widest of the rules it will be routed by (the track and
# clearance the DSN sets, passed in) and the board's own (its default net class, tscircuit's), each a track with its
# clearance on both sides, plus a margin.
def escape_width(b, track_mm, clearance_mm):
    nc = b.GetDesignSettings().m_NetSettings.GetDefaultNetclass()
    own = pcbnew.ToMM(nc.GetTrackWidth()) + 2 * pcbnew.ToMM(nc.GetClearance())
    return max(track_mm + 2 * clearance_mm, own) + ESCAPE_MARGIN_MM


def bodies(b, sizes, track_mm=0.0, clearance_mm=0.0):
    escape_mm = escape_width(b, track_mm, clearance_mm)
    placed = []
    for fp in b.GetFootprints():
        lw = sizes.get(fp.GetReference())
        if not lw:
            continue
        full, own = body_shapes(fp, lw[0], lw[1], escape_mm)
        pad_layer = pcbnew.B_Cu if fp.IsFlipped() else pcbnew.F_Cu
        # The board's own copper layers: a set with layers the board hasn't is saved as its first one only (In1 on a
        # 2-layer board).
        others = pcbnew.LSET()
        for l in b.GetEnabledLayers().CuStack():
            if l != pad_layer:
                others.AddLayer(l)
        mine = pcbnew.LSET()
        mine.AddLayer(pad_layer)
        rule_area(b, own, mine, BODY)
        rule_area(b, full, others, BODY)
        placed.append(fp.GetReference())
    # The pours' fill as drawn (tscircuit's, before any refill) cut out of the areas, each layer by its own.
    areas = [z for z in b.Zones() if z.GetIsRuleArea() and z.GetZoneName() == BODY]
    for z in [z for z in b.Zones() if not z.GetIsRuleArea()]:
        for l in z.GetLayerSet().Seq():
            fill = pcbnew.SHAPE_POLY_SET(z.GetFilledPolysList(l))
            before = fill.Area()
            for a in areas:
                if a.IsOnLayer(l):
                    fill.BooleanSubtract(a.Outline())
            if fill.Area() != before:
                # A fill is kept fractured (its holes as slits): unfractured, KiCad read the cut GND pour as copper
                # over every track and pad inside it (the rover, 30 Nov 2026: 23 clearance errors).
                fill.Fracture()
                z.SetFilledPolysList(l, fill)
    return placed


# A body's rule area (bodies()) the item lands in, on any of the given layers.
def in_rule_area(b, item, layers):
    for z in b.Zones():
        if not z.GetIsRuleArea() or z.GetZoneName() != BODY:
            continue
        for l in layers:
            if z.IsOnLayer(l) and item.GetEffectiveShape(l).Collide(z.Outline().Outline(0)):
                return True
    return False


def dsn(pcb, out, track, clearance, via, drill, edge):
    b = pcbnew.LoadBoard(pcb)
    four = b.GetCopperLayerCount() >= 4
    # Ground's fan-out is ours, not Freerouting's (lead-2, 2 Dec 2026): on 4 layers every ground pad gets its stub and
    # via to the In1 plane before routing, locked, and saved in the board file, so the session import keeps them.
    # Left to stitch after routing, a pad joined only if Freerouting happened to leave room beside it: cnc3-real with
    # the SOD-123 maker land, 2 Dec 2026, 8 GND pads of the F411 and TMC2209s unjoined, placement unchanged.
    fanned = set()
    if four and "GND" in plane_nets(b):
        fanned = stitch(b, {"GND"}, clearance, edge, lock=True)
        pcbnew.SaveBoard(pcb, b)
        pads = [q for f in b.GetFootprints() for q in f.Pads() if q.GetNetname() == "GND" and not q.HasHole()]
        print("ground fan-out: %d of %d surface pads" % (len(fanned), len(pads)))
    nc = b.GetDesignSettings().m_NetSettings.GetDefaultNetclass()
    nc.SetTrackWidth(pcbnew.FromMM(track))
    nc.SetClearance(pcbnew.FromMM(clearance))
    nc.SetViaDiameter(pcbnew.FromMM(via))
    nc.SetViaDrill(pcbnew.FromMM(drill))
    edge_ring(b, edge)
    hole_keepouts(b, track)
    # Before any zone is removed: after that, GetFootprints() hands back raw SWIG objects (the arm, 27 Nov 2026:
    # "'SwigPyObject' object has no attribute 'Pads'").
    # Ground isn't Freerouting's job on 4 layers: In1 is its plane and stitch joins every ground pad to it by a via.
    # Routed as tracks, ground was the most connections and the densest net: lead-3's 100x80 CNC (mock 13: GND 67
    # unrouted; mock 15 rev 9: "over 50 traces remaining"). In the DSN copy only, its pads are netless obstacles:
    # Freerouting keeps clear of them and routes the other nets; the board file keeps their net. Only ground: taking
    # every plane net off (with an inner keepout) left 24 unrouted on the arm board, 26 Nov 2026.
    # The ground-plane pass (BRINGUP_GND_PLANE=1), run when the first pass, ground routed, left connections unrouted
    # (src/tools/freerouting.ts): ground routed as tracks joins the small pads stitch finds no room beside (the arm: 3).
    # A fanned-out ground pad is joined already: in the DSN copy it is a netless obstacle too, its stub and via stay
    # ground and protected (locked), so Freerouting routes round them and never has to find the pad.
    if four:
        plane = os.environ.get("BRINGUP_GND_PLANE") == "1"
        for fp in b.GetFootprints():
            for pad in fp.Pads():
                if pad.GetNetname() == "GND" and (plane or (FAN_MODE == "netless" and pad.m_Uuid.AsString() in fanned)):
                    pad.SetNetCode(0)
        # The fan-out's copper leaves the DSN copy and a keep-out of its shape and clearance takes its place: handed over
        # as fixed ground wires beside netless pads, Freerouting counted each overlap a violation (cnc3-real, 2 Dec 2026:
        # 170 violations, 1 connection unrouted). The board file keeps the copper, locked, and the session import keeps
        # locked tracks and vias.
        if FAN_MODE == "keepout":
            fan_keepouts(b, clearance)
    # The outer layers' copper pours stay out of the DSN (only this in-memory board loses them; the file keeps them):
    # handed to Freerouting as planes it took every pad on one as joined through it, but the refilled pour came back cut
    # by the tracks on its layer, and the pads on its pieces unjoined (the arm board, 26 Nov 2026: 6 GND items
    # unconnected). Without them it routes every connection as a track; the pour, refilled after, is copper on top.
    for z in [z for z in b.Zones() if not z.GetIsRuleArea() and (z.IsOnLayer(pcbnew.F_Cu) or z.IsOnLayer(pcbnew.B_Cu))]:
        drop(b, z)
    # A 4-layer board's inner layers are planes (ground on In1, the wide rails' regions on In2). Freerouting can't take
    # them: it treats a plane as solid copper, so a via of another net can't cross it (the arm board, 26 Nov 2026: 35
    # connections unrouted; its plane_as_obstacle and conduction_is_obstacle settings changed nothing). So it routes the
    # board as on 2 layers, every net on the outer layers (leaving the plane nets out made it worse: 24 unrouted, fanout
    # failing on 88 pins), and the ses step adds the planes' copper: each plane-net pad joined to its plane by a via
    # beside it (stitch), so the rail's current has the plane as well as its track.
    if four:
        # The inner layers route signals too (more room: lead-3's CNC didn't route on 2); the planes are refilled around
        # what lands there and stitched after (stitch checks every copper layer). A track keepout on them blocked
        # Freerouting's vias as well (the arm, 26 Nov 2026: 45 connections unrouted where 2 layers routed them all).
        for z in [z for z in b.Zones() if not z.GetIsRuleArea()]:
            drop(b, z)
    if four:
        stack_keepouts(b, load_stack(), edge)
    if not pcbnew.ExportSpecctraDSN(b, out):
        sys.exit("DSN export failed")
    # With ground left to its In1 plane, no track may cut that plane in pieces (cnc3-real, 2 Dec 2026: signals on In1
    # split it in two, each piece stitched to its own pads, the two unjoined). Freerouting's own layer rule turns In1 off
    # for tracks and lets every via through it; a track keep-out there blocked the vias too (fb7d6912).
    if four and os.environ.get("BRINGUP_GND_PLANE") == "1":
        with open(out) as f:
            text = f.read()
        # After the layers it names (Freerouting resolves a layer_rule's layer as it reads it), before the boundary.
        rule = "    (autoroute_settings (layer_rule In1.Cu (active off)))\n"
        if "(structure" in text and "autoroute_settings" not in text and "    (boundary" in text:
            i = text.index("    (boundary", text.index("(structure"))
            with open(out, "w") as f:
                f.write(text[:i] + rule + text[i:])


def ses(pcb, ses_path, out, widths_path=None, clearance=0.15, edge=0.35):
    b = pcbnew.LoadBoard(pcb)
    if not pcbnew.ImportSpecctraSES(b, ses_path):
        sys.exit("SES import failed")
    # Saved and read back: with locked copper kept through the import (the ground fan-out), the board's lists came back
    # as raw SWIG objects ("'SwigPyObject' object is not iterable" on Zones(), cnc3-real, 2 Dec 2026); see drop for the
    # removals after it.
    pcbnew.SaveBoard(out, b)
    b = pcbnew.LoadBoard(out)
    dedupe(b)
    for z in [z for z in b.Zones() if z.GetZoneName() == KEEPOUT]:
        drop(b, z)
    if widths_path:
        with open(widths_path) as f:
            widen(b, json.load(f), clearance, edge)
    if b.GetCopperLayerCount() >= 4:
        stitch(b, plane_nets(b), clearance, edge)
        stack = load_stack()
        if stack:
            stack_copper(b, stack, clearance, edge)
    # The pours' fill is what tscircuit drew before any track existed: Freerouting routes over the planes, so without a
    # refill every new track and via of another net sits on the old fill (the arm board, 25 Nov 2026: 499 "zone
    # clearance 0.15 mm, actual 0" and 199 isolated copper).
    refill(b)
    # KiCad's own count of what is still open on the finished board: Freerouting's counts connections the copper added
    # after it (stitches, the heater stack's corridor, In2 region and vias) joins, its keep-outs being walls to it. Printer
    # mock 8 (5 Dec 2026): "2 unrouted", VMOT's three pieces, which the corridor joins; 0 open here.
    b.BuildConnectivity()
    print("unconnected after the copper: %d" % b.GetConnectivity().GetUnconnectedCount(False))
    pcbnew.SaveBoard(out, b)


# A rail routed at the fab's default track, widened afterwards the way a person routes power by hand (lead-2, 26 Nov 2026:
# option c): each segment of a wide net takes the widest width up to its need that keeps <clearance> from every other
# net's track, via and pad on its layer and <edge> from the board's edge, in 0.05 mm steps; where nothing wider fits (into
# a fine-pitch pin) it stays as routed. Freerouting's own neck-down didn't reach 0.5 mm-pitch pads: with the rails'
# widths as net classes it left 20 connections of the arm board unrouted. The pours are refilled afterwards (refill).
STEP_MM = 0.05
HOLE_CLEARANCE_MM = 0.2


def widen(b, widths, clearance, edge):
    clr = pcbnew.FromMM(clearance)
    box = b.GetBoardEdgesBoundingBox()
    inner = (box.GetLeft() + pcbnew.FromMM(edge), box.GetTop() + pcbnew.FromMM(edge), box.GetRight() - pcbnew.FromMM(edge), box.GetBottom() - pcbnew.FromMM(edge))
    copper = [t for t in b.GetTracks()] + [p for fp in b.GetFootprints() for p in fp.Pads()]
    # Every drilled hole (an unplated locating hole has no copper on any layer, so the copper check never sees it) keeps
    # the fab's hole clearance (FAB_RULES.minHoleClearanceMm, 0.2 mm): the arm board at 71×54, 26 Nov 2026, had VSERVO1
    # widened to 0.15 mm from JD1's locating holes.
    holes = [p for fp in b.GetFootprints() for p in fp.Pads() if p.HasHole()] + [t for t in b.GetTracks() if t.Type() == pcbnew.PCB_VIA_T]
    hole_clr = pcbnew.FromMM(HOLE_CLEARANCE_MM)
    for net, mm in widths.items():
        segs = [t for t in b.GetTracks() if t.GetNetname() == net and t.Type() == pcbnew.PCB_TRACE_T]
        for t in segs:
            layer = t.GetLayer()
            others = [o for o in copper if o.GetNetname() != net and o.IsOnLayer(layer)]
            have, want = t.GetWidth(), pcbnew.FromMM(mm)
            w = want
            while w > have:
                t.SetWidth(w)
                if fits(t, layer, others, clr, inner) and clear_of_holes(t, layer, net, holes, hole_clr) and not in_rule_area(b, t, [layer]):
                    break
                w -= pcbnew.FromMM(STEP_MM)
            if w <= have:
                t.SetWidth(have)


def fits(t, layer, others, clr, inner):
    bb = t.GetBoundingBox()
    if bb.GetLeft() < inner[0] or bb.GetTop() < inner[1] or bb.GetRight() > inner[2] or bb.GetBottom() > inner[3]:
        return False
    bb.Inflate(clr)
    shape = t.GetEffectiveShape(layer)
    for o in others:
        if o is t or not bb.Intersects(o.GetBoundingBox()):
            continue
        if shape.Collide(o.GetEffectiveShape(layer), clr - 1):
            return False
    return True


def clear_of_holes(t, layer, net, holes, clr):
    bb = t.GetBoundingBox()
    bb.Inflate(clr)
    shape = t.GetEffectiveShape(layer)
    for h in holes:
        if h.GetNetname() == net and h.GetNetname() != "":
            continue
        if not bb.Intersects(h.GetBoundingBox()):
            continue
        if shape.Collide(h.GetEffectiveHoleShape(), clr - 1):
            return False
    return True


# The nets an inner layer's pour carries (a 4-layer board's ground and power planes).
def plane_nets(b):
    inner = (pcbnew.In1_Cu, pcbnew.In2_Cu)
    return {z.GetNetname() for z in b.Zones() if not z.GetIsRuleArea() and z.GetNetname() and any(z.IsOnLayer(l) for l in inner)}


# Each surface pad of a plane's net joined to its plane: a through via beside it (the fab's via, 0.45 / 0.25 mm) and a
# short track from the pad, at the first spot on rings around the pad that keeps the clearance from every other net's
# copper on every layer it touches, the hole clearance from every drilled hole, and the edge. A through-hole pad already
# reaches the planes. A pad with no free spot stays unjoined, and the DRC says so.
STITCH_VIA_MM = (0.45, 0.25)
STITCH_TRACK_MM = 0.3


FANOUT = "bringup-ground-fanout"
FAN_MODE = os.environ.get("BRINGUP_FAN_MODE", "fixed")


def fan_keepouts(b, clearance):
    clr = pcbnew.FromMM(clearance)
    copper = b.GetEnabledLayers().CuStack()
    every = pcbnew.LSET()
    for l in copper:
        every.AddLayer(l)
    items = [x for x in b.GetTracks() if x.IsLocked() and x.GetNetname() == "GND"]
    for x in items:
        if x.Type() == pcbnew.PCB_VIA_T:
            c, h = x.GetPosition(), x.GetWidth(pcbnew.F_Cu) // 2 + clr
            rule_area(b, rect(c.x - h, c.y - h, c.x + h, c.y + h), every, FANOUT)
        else:
            s, e = x.GetStart(), x.GetEnd()
            dx, dy = e.x - s.x, e.y - s.y
            n = math.hypot(dx, dy) or 1.0
            h = x.GetWidth() / 2 + clr
            ux, uy = dx / n * h, dy / n * h
            nx, ny = -uy, ux
            poly = pcbnew.SHAPE_POLY_SET()
            poly.NewOutline()
            for (px, py) in ((s.x - ux + nx, s.y - uy + ny), (e.x + ux + nx, e.y + uy + ny), (e.x + ux - nx, e.y + uy - ny), (s.x - ux - nx, s.y - uy - ny)):
                poly.Append(int(px), int(py))
            layers = pcbnew.LSET()
            layers.AddLayer(x.GetLayer())
            rule_area(b, poly, layers, FANOUT)
    for x in items:
        drop(b, x)


# Copper the session hands back twice (a protected wire kept by the import and written again by Freerouting): one kept.
# Copper the session hands back twice (a protected wire kept by the import and written again by Freerouting): one kept.
def dedupe(b):
    seen = set()
    for x in list(b.GetTracks()):
        if x.Type() == pcbnew.PCB_VIA_T:
            key = ("via", x.GetPosition().x, x.GetPosition().y, x.GetNetname())
        else:
            ends = sorted([(x.GetStart().x, x.GetStart().y), (x.GetEnd().x, x.GetEnd().y)])
            key = ("track", x.GetLayer(), x.GetWidth(), x.GetNetname(), *ends)
        if key in seen:
            drop(b, x)
        else:
            seen.add(key)


# A pad that already has its net's copper on it (a fan-out stub, a via in it) is joined: stitch leaves it.
def has_join(b, pad):
    net = pad.GetNetname()
    for x in b.GetTracks():
        if x.GetNetname() != net:
            continue
        pts = [x.GetPosition()] if x.Type() == pcbnew.PCB_VIA_T else [x.GetStart(), x.GetEnd()]
        if any(pad.HitTest(p) for p in pts):
            return True
    return False


def stitch(b, nets, clearance, edge, lock=False):
    clr = pcbnew.FromMM(clearance)
    hole_clr = pcbnew.FromMM(HOLE_CLEARANCE_MM)
    box = b.GetBoardEdgesBoundingBox()
    e = pcbnew.FromMM(edge)
    inner = (box.GetLeft() + e, box.GetTop() + e, box.GetRight() - e, box.GetBottom() - e)
    copper_layers = list(b.GetEnabledLayers().CuStack())
    inner_layers = (pcbnew.In1_Cu, pcbnew.In2_Cu)
    regions = {}
    for z in b.Zones():
        if not z.GetIsRuleArea() and any(z.IsOnLayer(l) for l in inner_layers):
            regions.setdefault(z.GetNetname(), []).append(z.Outline())
    margin = pcbnew.FromMM(STITCH_VIA_MM[0] / 2 + clearance)

    # A via joins its plane only inside its own net's region of the inner layer, clear of the region's edge (a rail's
    # region of In2 is not the whole layer; the arm, 26 Nov 2026: stitch vias outside it were left dangling).
    def in_region(net, pos):
        for poly in regions.get(net, []):
            if all(poly.Contains(pcbnew.VECTOR2I(pos.x + dx, pos.y + dy)) for dx, dy in ((0, 0), (margin, 0), (-margin, 0), (0, margin), (0, -margin))):
                return True
        return False
    def via_at(pad, pos):
        via = pcbnew.PCB_VIA(b)
        via.SetPosition(pos)
        via.SetWidth(pcbnew.FromMM(STITCH_VIA_MM[0]))
        via.SetDrill(pcbnew.FromMM(STITCH_VIA_MM[1]))
        via.SetNet(pad.GetNet())
        return via

    def free(item, net, layers):
        copper = [x for x in b.GetTracks()] + [q for f in b.GetFootprints() for q in f.Pads()]
        return all(fits(item, l, [o for o in copper if o.GetNetname() != net and o.IsOnLayer(l)], clr, inner) for l in layers)

    def holes_ok(pos, net):
        holes = [q for f in b.GetFootprints() for q in f.Pads() if q.HasHole()] + [x for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T]
        v = via_at_net(net, pos)
        return clear_of_holes(v, pcbnew.F_Cu, net, holes, hole_clr) and all(drill_gap(pos, STITCH_VIA_MM[1], h) >= HOLE_TO_HOLE_MM for h in holes)

    def via_at_net(net, pos):
        v = pcbnew.PCB_VIA(b)
        v.SetPosition(pos)
        v.SetWidth(pcbnew.FromMM(STITCH_VIA_MM[0]))
        v.SetDrill(pcbnew.FromMM(STITCH_VIA_MM[1]))
        v.SetNet(b.FindNet(net))
        return v

    def add(item):
        item.SetLocked(lock)
        b.Add(item)

    joined = set()
    unjoined = []
    for fp in b.GetFootprints():
        for pad in fp.Pads():
            if pad.GetNetname() not in nets or pad.HasHole():
                continue
            if has_join(b, pad):
                joined.add(pad.m_Uuid.AsString())
                continue
            layer = pcbnew.F_Cu if pad.IsOnLayer(pcbnew.F_Cu) else pcbnew.B_Cu
            c = pad.GetPosition()
            net = pad.GetNetname()
            # A pad that holds a via (a QFN's exposed pad, a regulator's tab) takes one at its centre, a thermal via too:
            # beside a fine-pitch package the rings found no room (the CNC's four TMC2209s, 27 Nov 2026: 26 GND pads
            # unjoined once ground left the router).
            if min(pad.GetSize().x, pad.GetSize().y) >= pcbnew.FromMM(STITCH_VIA_MM[0] + 0.1) and in_region(net, c):
                v = via_at(pad, c)
                if free(v, net, [l for l in copper_layers if l != layer]) and holes_ok(c, net) and not in_rule_area(b, v, copper_layers):
                    add(v)
                    joined.add(pad.m_Uuid.AsString())
                    continue
            reach = max(pad.GetSize().x, pad.GetSize().y) / 2
            placed = False
            for extra in (0.55, 0.9, 1.3, 1.8):
                r = reach + pcbnew.FromMM(extra)
                for k in range(16):
                    a = 2 * math.pi * k / 16
                    pos = pcbnew.VECTOR2I(int(c.x + r * math.cos(a)), int(c.y + r * math.sin(a)))
                    if not (inner[0] < pos.x < inner[2] and inner[1] < pos.y < inner[3]):
                        continue
                    via = pcbnew.PCB_VIA(b)
                    via.SetPosition(pos)
                    via.SetWidth(pcbnew.FromMM(STITCH_VIA_MM[0]))
                    via.SetDrill(pcbnew.FromMM(STITCH_VIA_MM[1]))
                    via.SetNet(pad.GetNet())
                    t = pcbnew.PCB_TRACK(b)
                    t.SetStart(c)
                    t.SetEnd(pos)
                    t.SetWidth(pcbnew.FromMM(STITCH_TRACK_MM))
                    t.SetLayer(layer)
                    t.SetNet(pad.GetNet())
                    net = pad.GetNetname()
                    copper = [x for x in b.GetTracks()] + [q for f in b.GetFootprints() for q in f.Pads()]
                    if not in_region(net, pos):
                        continue
                    ok = all(fits(via, l, [o for o in copper if o.GetNetname() != net and o.IsOnLayer(l)], clr, inner) for l in copper_layers)
                    ok = ok and fits(t, layer, [o for o in copper if o.GetNetname() != net and o.IsOnLayer(layer)], clr, inner)
                    holes = [q for f in b.GetFootprints() for q in f.Pads() if q.HasHole()] + [x for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T]
                    ok = ok and clear_of_holes(via, pcbnew.F_Cu, net, holes, hole_clr)
                    # Drill to drill, whatever the net (FAB_RULES.minHoleToHoleMm): a stitch via landed on a GND via
                    # Freerouting had put there (the arm, 26 Nov 2026: 6 hole_to_hole at 0 mm).
                    ok = ok and all(drill_gap(pos, STITCH_VIA_MM[1], h) >= HOLE_TO_HOLE_MM for h in holes)
                    # Not under a body with no copper allowed (bodies(): the SHT40's).
                    ok = ok and not in_rule_area(b, via, copper_layers) and not in_rule_area(b, t, [layer])
                    if ok:
                        add(via)
                        add(t)
                        placed = True
                        break
                if placed:
                    break
            if placed:
                joined.add(pad.m_Uuid.AsString())
            else:
                unjoined.append(pad)
    # A pad with no room for a via (a fine-pitch ground pin) joins the nearest pad of its net on the same part that is
    # joined, by a straight track on its layer where that fits (a TMC2209's GND pin 3 to its exposed pad).
    for pad in unjoined:
        layer = pcbnew.F_Cu if pad.IsOnLayer(pcbnew.F_Cu) else pcbnew.B_Cu
        net = pad.GetNetname()
        # Its own part's joined pads first, then any joined pad or via of its net within JOIN_MM (a capacitor's ground
        # pad beside another part's stitch via: the CNC's C6, 27 Nov 2026).
        here = pad.GetPosition()
        dist = lambda q: (q.GetPosition() - here).EuclideanNorm()
        own = [q for q in pad.GetParentFootprint().Pads() if q.GetNetname() == net and q.m_Uuid.AsString() in joined and q.IsOnLayer(layer)]
        near = [q for f in b.GetFootprints() for q in f.Pads() if q.GetNetname() == net and q.m_Uuid.AsString() in joined and q.IsOnLayer(layer) and q.GetParentFootprint() is not pad.GetParentFootprint()]
        near += [v for v in b.GetTracks() if v.Type() == pcbnew.PCB_VIA_T and v.GetNetname() == net]
        mates = sorted(own, key=dist)[:3] + sorted((q for q in near if dist(q) <= pcbnew.FromMM(JOIN_MM)), key=dist)[:4]
        for q in mates:
            t = pcbnew.PCB_TRACK(b)
            t.SetStart(here)
            t.SetEnd(q.GetPosition())
            t.SetWidth(pcbnew.FromMM(STITCH_TRACK_MM))
            t.SetLayer(layer)
            t.SetNet(pad.GetNet())
            if free(t, net, [layer]) and not in_rule_area(b, t, [layer]):
                add(t)
                joined.add(pad.m_Uuid.AsString())
                break
    return joined


# A 3D printer's heater current on 4 layers (lead-2, 3 Dec 2026, "the way commercial printer boards do"): each heater net
# (stack.json: {net: {"widthMm": w, "vias": n}}, src/codegen/circuit.ts heaterStack) is a B.Cu pour along a corridor
# joining its parts, w wide, over its region of In2, the two joined by a row of vias along the corridor, so the current
# shares across both layers. Where a power MOSFET has three or more pads on the net (an SO-8's drains or sources) a pour
# on F.Cu over them, stretched away from the package, holds an array of n vias down to the stack.
# In the DSN step the corridors and the drain pours are wire keep-outs (tracks only: Freerouting's vias still cross) so no
# other net's track cuts them; the ses step turns them into copper and places the vias.
STACK_KEEPOUT = "bringup-heater-stack"
DRAIN_EXT_MM = 3.0
STACK_VIA_PITCH_MM = 1.3


def load_stack(path="stack.json"):
    if not os.path.exists(path):
        return {}
    with open(path) as f:
        return json.load(f)


def net_groups(b, net):
    # Each footprint's pads on the net: its centre among them, and whether it is a power MOSFET's pad row.
    out = []
    for fp in b.GetFootprints():
        pads = [q for q in fp.Pads() if q.GetNetname() == net]
        if pads:
            x = sum(q.GetPosition().x for q in pads) // len(pads)
            y = sum(q.GetPosition().y for q in pads) // len(pads)
            out.append((fp, pads, pcbnew.VECTOR2I(int(x), int(y))))
    return out


def corridor(b, net, width_mm, edge, refs=None):
    # The Manhattan spanning tree over the net's footprints, each edge an L of two w-wide strips, clipped to the board.
    # refs: only the footprints that carry the net's current (circuit.ts stackCarriers); the rest route as tracks.
    groups = net_groups(b, net)
    if refs:
        groups = [g for g in groups if g[0].GetReference() in refs] or groups
    pts = [g[2] for g in groups]
    h = pcbnew.FromMM(width_mm) // 2
    poly = pcbnew.SHAPE_POLY_SET()
    segs = []
    tree = [0] if pts else []
    while len(tree) < len(pts):
        best = None
        for i in tree:
            for j in range(len(pts)):
                if j in tree:
                    continue
                d = abs(pts[i].x - pts[j].x) + abs(pts[i].y - pts[j].y)
                if best is None or d < best[0]:
                    best = (d, i, j)
        _, i, j = best
        tree.append(j)
        a, c = pts[i], pts[j]
        corner = pcbnew.VECTOR2I(c.x, a.y)
        segs += [(a, corner), (corner, c)]
    for s0, s1 in segs:
        x0, x1 = min(s0.x, s1.x) - h, max(s0.x, s1.x) + h
        y0, y1 = min(s0.y, s1.y) - h, max(s0.y, s1.y) + h
        r = rect(x0, y0, x1, y1)
        poly.BooleanAdd(r)
    box = b.GetBoardEdgesBoundingBox()
    e = pcbnew.FromMM(edge) + h // 4
    poly.BooleanIntersection(rect(box.GetLeft() + e, box.GetTop() + e, box.GetRight() - e, box.GetBottom() - e))
    return poly, segs


def drain_rows(b, net):
    # A MOSFET's pad row on the net (3 or more SMD pads of one footprint) and the pour beyond it: the rows' box stretched
    # DRAIN_EXT_MM away from the package's centre, across the narrow side of the row.
    out = []
    for fp, pads, mid in net_groups(b, net):
        smd = [q for q in pads if not q.HasHole()]
        if len(smd) < 3:
            continue
        bb = smd[0].GetBoundingBox()
        for q in smd[1:]:
            bb.Merge(q.GetBoundingBox())
        c = fp.GetPosition()
        ext = pcbnew.FromMM(DRAIN_EXT_MM)
        x0, y0, x1, y1 = bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom()
        if bb.GetWidth() >= bb.GetHeight():
            beyond = (x0, y1, x1, y1 + ext) if mid.y > c.y else (x0, y0 - ext, x1, y0)
        else:
            beyond = (x1, y0, x1 + ext, y1) if mid.x > c.x else (x0 - ext, y0, x0, y1)
        out.append((fp, rect(min(x0, beyond[0]), min(y0, beyond[1]), max(x1, beyond[2]), max(y1, beyond[3])), rect(*beyond)))
    return out


def stack_keepouts(b, stack, edge):
    for net, spec in stack.items():
        poly, _ = corridor(b, net, spec["widthMm"], edge, spec.get("refs"))
        for layer in (pcbnew.B_Cu, pcbnew.In2_Cu):
            wire_keepout(b, poly, layer)
        for fp, whole, _ in drain_rows(b, net):
            wire_keepout(b, whole, pcbnew.F_Cu)
            # The row's pads sit under that keep-out and the F.Cu pour joins them (stack_copper), so in the DSN copy they
            # are netless, as fanned-out ground pads are: left on the net, Freerouting can never reach them and keeps
            # trying until its time is up. Printer mock 3 (4 Dec 2026): 15 connections open on every pass (Q4's 4
            # drain pads on BED_N, Q7's 4 on VHEAT_SW, the source rows of Q2 and Q7 on VMOT), every build hit 900 s.
            for pad in fp.Pads():
                if pad.GetNetname() == net and not pad.HasHole():
                    pad.SetNetCode(0)


def wire_keepout(b, poly, layer):
    ls = pcbnew.LSET()
    ls.AddLayer(layer)
    for i in range(poly.OutlineCount()):
        z = pcbnew.ZONE(b)
        z.SetIsRuleArea(True)
        z.SetDoNotAllowTracks(True)
        z.SetDoNotAllowVias(False)
        z.SetDoNotAllowPads(False)
        z.SetDoNotAllowZoneFills(False) if hasattr(z, "SetDoNotAllowZoneFills") else z.SetDoNotAllowCopperPour(False)
        z.SetZoneName(STACK_KEEPOUT)
        z.SetLayerSet(ls)
        o = z.Outline()
        o.NewOutline()
        line = poly.Outline(i)
        for k in range(line.PointCount()):
            o.Append(line.CPoint(k).x, line.CPoint(k).y)
        b.Add(z)


def pour(b, poly, layer, net, priority):
    for i in range(poly.OutlineCount()):
        z = pcbnew.ZONE(b)
        z.SetLayer(layer)
        z.SetNet(b.FindNet(net))
        z.SetAssignedPriority(priority)
        z.SetLocalClearance(pcbnew.FromMM(0.3))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
        z.SetMinThickness(pcbnew.FromMM(0.25))
        z.SetZoneName("bringup-heater-" + net)
        o = z.Outline()
        o.NewOutline()
        line = poly.Outline(i)
        for k in range(line.PointCount()):
            o.Append(line.CPoint(k).x, line.CPoint(k).y)
        b.Add(z)


def stack_copper(b, stack, clearance, edge):
    # The keep-outs become copper; the vias go in. Returns {net: (corridor vias, [(ref, drain vias)], need)}.
    for z in [z for z in b.Zones() if z.GetZoneName() == STACK_KEEPOUT]:
        drop(b, z)
    clr = pcbnew.FromMM(clearance)
    hole_clr = pcbnew.FromMM(HOLE_CLEARANCE_MM)
    box = b.GetBoardEdgesBoundingBox()
    e = pcbnew.FromMM(edge)
    inner = (box.GetLeft() + e, box.GetTop() + e, box.GetRight() - e, box.GetBottom() - e)
    layers = list(b.GetEnabledLayers().CuStack())
    top = max([z.GetAssignedPriority() for z in b.Zones() if not z.GetIsRuleArea()] + [0]) + 1
    in2 = {}
    for z in b.Zones():
        if not z.GetIsRuleArea() and z.IsOnLayer(pcbnew.In2_Cu):
            o = z.Outline()
            for i in range(o.OutlineCount()):
                in2.setdefault(z.GetNetname(), []).append((o, i))

    def try_via(net, pos, within):
        if not within.Contains(pos):
            return False
        piece = next((k for k, (o, i) in enumerate(in2.get(net, [])) if o.Contains(pos, i)), None)
        if piece is None:
            return False
        v = pcbnew.PCB_VIA(b)
        v.SetPosition(pos)
        v.SetWidth(pcbnew.FromMM(STITCH_VIA_MM[0]))
        v.SetDrill(pcbnew.FromMM(STITCH_VIA_MM[1]))
        v.SetNet(b.FindNet(net))
        copper = [x for x in b.GetTracks()] + [q for f in b.GetFootprints() for q in f.Pads()]
        if not all(fits(v, l, [o for o in copper if o.GetNetname() != net and o.IsOnLayer(l)], clr, inner) for l in layers):
            return False
        holes = [q for f in b.GetFootprints() for q in f.Pads() if q.HasHole()] + [x for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T]
        if not clear_of_holes(v, pcbnew.F_Cu, net, holes, hole_clr) or any(drill_gap(pos, STITCH_VIA_MM[1], h) < HOLE_TO_HOLE_MM for h in holes):
            return False
        if in_rule_area(b, v, layers):
            return False
        b.Add(v)
        return piece

    report = {}
    for net, spec in stack.items():
        step = pcbnew.FromMM(spec.get("viaPitchMm", STACK_VIA_PITCH_MM))
        poly, segs = corridor(b, net, spec["widthMm"], edge, spec.get("refs"))
        pour(b, poly, pcbnew.B_Cu, net, top)
        # Counted per piece of the net's In2 copper: the current reaches each piece only through its own vias, so the
        # piece with the fewest is what the net has (touching copper is no path; lead-2, 3 Dec 2026).
        per = [0] * len(in2.get(net, []))
        for s0, s1 in segs:
            n = max(1, int(max(abs(s1.x - s0.x), abs(s1.y - s0.y)) // step))
            for k in range(n + 1):
                pos = pcbnew.VECTOR2I(int(s0.x + (s1.x - s0.x) * k / n), int(s0.y + (s1.y - s0.y) * k / n))
                piece = try_via(net, pos, poly)
                if piece is not False:
                    per[piece] += 1
        # A short corridor (its parts side by side: the bed's plug J5 beside its MOSFET Q4 since the series-load placement,
        # printer mock 5, 4 Dec 2026: BED_N 5 and 4 of 7) has no room on its centre line: the rest of its pour on a 1 mm
        # grid, as the drain arrays are filled, each via to the piece of In2 that has the fewest.
        if per and min(per) < spec["vias"]:
            bb = poly.BBox()
            pitch = pcbnew.FromMM(1.0)
            y = bb.GetTop() + pitch // 2
            while y < bb.GetBottom() and min(per) < spec["vias"]:
                x = bb.GetLeft() + pitch // 2
                while x < bb.GetRight() and min(per) < spec["vias"]:
                    pos = pcbnew.VECTOR2I(int(x), int(y))
                    want = per.index(min(per))
                    o_, i_ = in2[net][want]
                    if o_.Contains(pos, i_):
                        piece = try_via(net, pos, poly)
                        if piece is not False:
                            per[piece] += 1
                    x += pitch
                y += pitch
        placed = min(per) if per else 0
        drains = []
        rows = spec.get("rowVias") or {}
        for fp, whole, beyond in drain_rows(b, net):
            pour(b, whole, pcbnew.F_Cu, net, top)
            bb = beyond.BBox()
            got = 0
            # A series switch's row carries its own output's current (rowVias), else the net's.
            need = rows.get(fp.GetReference(), spec["vias"])
            pitch = pcbnew.FromMM(1.0)
            y = bb.GetTop() + pitch // 2
            while y < bb.GetBottom() and got < need:
                x = bb.GetLeft() + pitch // 2
                while x < bb.GetRight() and got < need:
                    if try_via(net, pcbnew.VECTOR2I(int(x), int(y)), beyond) is not False:
                        got += 1
                    x += pitch
                y += pitch
            # Short of its need (a 3-pad source row's area is smaller than a 4-pad drain's: printer mock 7, 5 Dec 2026, the
            # heater switch Q7's VMOT row 6 of 9): the area once more, the same depth further from the package, poured too.
            if got < need:
                wb = whole.BBox()
                ext = pcbnew.FromMM(DRAIN_EXT_MM)
                l, t, r, btm = bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom()
                if btm == wb.GetBottom() and t > wb.GetTop():
                    more = rect(l, btm, r, btm + ext)
                elif t == wb.GetTop() and btm < wb.GetBottom():
                    more = rect(l, t - ext, r, t)
                elif r == wb.GetRight() and l > wb.GetLeft():
                    more = rect(r, t, r + ext, btm)
                else:
                    more = rect(l - ext, t, l, btm)
                # Its own priority: touching the row's pour at the same one is KiCad's zones_intersect (mock 8's board).
                pour(b, more, pcbnew.F_Cu, net, top + 1)
                mb = more.BBox()
                y = mb.GetTop() + pitch // 2
                while y < mb.GetBottom() and got < need:
                    x = mb.GetLeft() + pitch // 2
                    while x < mb.GetRight() and got < need:
                        if try_via(net, pcbnew.VECTOR2I(int(x), int(y)), more) is not False:
                            got += 1
                        x += pitch
                    y += pitch
            drains.append((fp.GetReference(), "%d/%d" % (got, need) if fp.GetReference() in rows else "%d" % got))
        report[net] = (placed, drains, spec["vias"])
        print("heater stack %s: %.2f mm corridor, %d vias along it (the fewest over %d pieces of In2), drain vias %s, need %d each" % (net, spec["widthMm"], placed, len(per), ", ".join("%s %s" % d for d in drains) or "none", spec["vias"]))
    return report


HOLE_TO_HOLE_MM = 0.25
JOIN_MM = 3.0


def drill_gap(pos, drill_mm, h):
    c = h.GetPosition()
    d = h.GetDrillValue() if h.Type() == pcbnew.PCB_VIA_T else max(h.GetDrillSize().x, h.GetDrillSize().y)
    return pcbnew.ToMM(int(math.hypot(c.x - pos.x, c.y - pos.y))) - drill_mm / 2 - pcbnew.ToMM(d) / 2


def refill(b):
    zones = [z for z in b.Zones() if not z.GetIsRuleArea()]
    # A piece of pour that reaches no pad of its net is floating copper (KiCad's isolated_copper): removed.
    for z in zones:
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
    if zones:
        pcbnew.ZONE_FILLER(b).Fill(zones)


# The ground pour's islands after the fill (lead-2, 9 Dec 2026): each piece of a zone's fill, on every copper layer the
# zone covers, with the vias of its net inside it (a through-hole pad of the net counts as one) and the pads it reaches.
# A piece with no via reaches the planes only through its pads: on a module, through the module's own ground
# (src/tools/internal-pads.ts). "joined" is one number shared by every piece of one pour network: pieces joined through
# a via or a through-hole pad that sits in both (a stitch via joins an F.Cu piece to the plane). Tracks and a part's
# internal joins don't join pieces (lead-2, 10 Dec 2026: a GND end's track-only length is excused only by the pour).
def islands(b):
    out = []
    holes = [x for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T] + [q for f in b.GetFootprints() for q in f.Pads() if q.HasHole()]
    pads = [q for f in b.GetFootprints() for q in f.Pads()]
    owner = {}
    for z in b.Zones():
        if z.GetIsRuleArea() or not z.GetNetname():
            continue
        net = z.GetNetname()
        for layer in z.GetLayerSet().CuStack():
            fill = z.GetFilledPolysList(layer)
            for i in range(fill.OutlineCount()):
                inside = [k for k, h in enumerate(holes) if h.GetNetname() == net and h.IsOnLayer(layer) and fill.Contains(h.GetPosition(), i)]
                for k in inside:
                    owner.setdefault(k, []).append(len(out))
                reach = [f"{q.GetParentFootprint().GetReference()}.{q.GetNumber()}" for q in pads if q.GetNetname() == net and q.IsOnLayer(layer) and fill.Contains(q.GetPosition(), i)]
                out.append({"net": net, "layer": b.GetLayerName(layer), "areaMm2": round(fill.Outline(i).Area() / 1e12, 1), "vias": len(inside), "pads": reach})
    root = list(range(len(out)))

    def find(i):
        while root[i] != i:
            root[i] = root[root[i]]
            i = root[i]
        return i
    for ps in owner.values():
        for p in ps[1:]:
            root[find(p)] = find(ps[0])
    for i, o in enumerate(out):
        o["joined"] = find(i)
    return out


if __name__ == "__main__":
    if sys.argv[1] == "dsn":
        dsn(sys.argv[2], sys.argv[3], *map(float, sys.argv[4:9]))
    elif sys.argv[1] == "refill":
        b = pcbnew.LoadBoard(sys.argv[2])
        refill(b)
        pcbnew.SaveBoard(sys.argv[3], b)
    elif sys.argv[1] == "ses":
        ses(sys.argv[2], sys.argv[3], sys.argv[4], *sys.argv[5:6], *map(float, sys.argv[6:8]))
    elif sys.argv[1] == "stitch":
        b = pcbnew.LoadBoard(sys.argv[2])
        nets = plane_nets(b)
        stitch(b, nets, float(sys.argv[4]), float(sys.argv[5]))
        refill(b)
        pcbnew.SaveBoard(sys.argv[3], b)
        pads = [q for f in b.GetFootprints() for q in f.Pads() if q.GetNetname() in nets and not q.HasHole()]
        vias = [x for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T and x.GetNetname() in nets]
        print("plane nets", sorted(nets), "surface pads", len(pads), "stitch vias", len(vias))
    elif sys.argv[1] == "ground":
        # A board tscircuit routed: its ground pads stitched to the planes where a via fits (argv[6] "1", a board with
        # an inner plane), the pours filled, and the islands reported (one JSON line, ISLANDS).
        b = pcbnew.LoadBoard(sys.argv[2])
        nets = plane_nets(b)
        if sys.argv[6] == "1" and nets:
            before = sum(1 for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T)
            stitch(b, nets, float(sys.argv[4]), float(sys.argv[5]))
            print("stitch vias", sum(1 for x in b.GetTracks() if x.Type() == pcbnew.PCB_VIA_T) - before)
        # A board Freerouting routed (argv[6] "0") is only read: its own pass filled it, and its copper stays as it is
        # (lead-2, 10 Dec 2026); the fill here is in memory, for the islands.
        refill(b)
        if sys.argv[6] == "1":
            pcbnew.SaveBoard(sys.argv[3], b)
        print("ISLANDS " + json.dumps(islands(b)))
    elif sys.argv[1] == "bodies":
        b = pcbnew.LoadBoard(sys.argv[2])
        with open(sys.argv[4]) as f:
            track, clearance = (float(sys.argv[5]), float(sys.argv[6])) if len(sys.argv) > 6 else (0.0, 0.0)
            print("body keepouts", bodies(b, json.load(f), track, clearance), "escape %.3f mm" % escape_width(b, track, clearance))
        pcbnew.SaveBoard(sys.argv[3], b)
    elif sys.argv[1] == "widen":
        b = pcbnew.LoadBoard(sys.argv[2])
        with open(sys.argv[4]) as f:
            widen(b, json.load(f), float(sys.argv[5]), float(sys.argv[6]))
        refill(b)
        pcbnew.SaveBoard(sys.argv[3], b)
    else:
        sys.exit(__doc__)
