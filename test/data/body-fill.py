# The pours' fill inside each body keepout (freeroute.py bodies), in mm², per layer: 0 when the cut worked.
import sys, pcbnew
b = pcbnew.LoadBoard(sys.argv[1])
areas = [z for z in b.Zones() if z.GetIsRuleArea() and z.GetZoneName() == "bringup-body-keepout"]
total = 0.0
for z in [z for z in b.Zones() if not z.GetIsRuleArea()]:
    for l in z.GetLayerSet().Seq():
        for a in areas:
            if a.IsOnLayer(l):
                f = pcbnew.SHAPE_POLY_SET(z.GetFilledPolysList(l))
                f.BooleanIntersection(a.Outline())
                total += f.Area() / 1e12
print("areas", len(areas), "layers", sorted({b.GetLayerName(l) for a in areas for l in a.GetLayerSet().Seq()}), "fill", round(total, 4))
