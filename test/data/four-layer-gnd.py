# A 2-layer test board made 4-layer for the ground fan-out (freeroute.py dsn): its tracks and vias removed so every
# ground pad is unjoined, and a GND zone on In1 over the whole board, as the 4-layer build lays it.
import sys, pcbnew
src, out = sys.argv[1], sys.argv[2]
b = pcbnew.LoadBoard(src)
b.SetCopperLayerCount(4)
for t in list(b.GetTracks()):
    b.Remove(t)
    t.thisown = False
box = b.GetBoardEdgesBoundingBox()
z = pcbnew.ZONE(b)
z.SetLayer(pcbnew.In1_Cu)
z.SetNetCode(b.GetNetInfo().GetNetItem("GND").GetNetCode())
o = z.Outline()
o.NewOutline()
for x, y in ((box.GetLeft(), box.GetTop()), (box.GetRight(), box.GetTop()), (box.GetRight(), box.GetBottom()), (box.GetLeft(), box.GetBottom())):
    o.Append(x, y)
b.Add(z)
pcbnew.SaveBoard(out, b)
pads = [q for f in b.GetFootprints() for q in f.Pads() if q.GetNetname() == "GND" and not q.HasHole()]
print("four-layer board, ground surface pads", len(pads))
