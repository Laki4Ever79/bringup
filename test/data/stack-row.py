# Adds a heater MOSFET's drain row (4 SMD pads, Q99) and a 2-pin plug (J99) on BED_N to a 4-layer board, for the DSN test.
import sys, pcbnew
b = pcbnew.LoadBoard(sys.argv[1])
net = pcbnew.NETINFO_ITEM(b, "BED_N")
b.Add(net)
bb = b.GetBoardEdgesBoundingBox()
cx, cy = bb.GetCenter().x, bb.GetCenter().y
def part(ref, pads, smd):
    fp = pcbnew.FOOTPRINT(b)
    fp.SetReference(ref)
    fp.SetPosition(pcbnew.VECTOR2I(cx, cy))
    for i, (dx, dy) in enumerate(pads):
        p = pcbnew.PAD(fp)
        p.SetNumber(str(i + 5 if smd else i + 1))
        p.SetShape(pcbnew.PAD_SHAPE_RECT)
        p.SetSize(pcbnew.VECTOR2I(pcbnew.FromMM(0.6), pcbnew.FromMM(1.2)))
        if smd:
            p.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
            p.SetLayerSet(p.SMDMask())
        else:
            p.SetAttribute(pcbnew.PAD_ATTRIB_PTH)
            p.SetDrillSize(pcbnew.VECTOR2I(pcbnew.FromMM(0.8), pcbnew.FromMM(0.8)))
            p.SetLayerSet(p.PTHMask())
        p.SetPosition(pcbnew.VECTOR2I(cx + pcbnew.FromMM(dx), cy + pcbnew.FromMM(dy)))
        p.SetNet(net)
        fp.Add(p)
    b.Add(fp)
part("Q99", [(-1.9 + 1.27 * i, 3) for i in range(4)], True)
part("J99", [(-1.25, 9), (1.25, 9)], False)
pcbnew.SaveBoard(sys.argv[2], b)
