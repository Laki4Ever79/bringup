# stack_copper on a short corridor: J99's two plug pins 6 mm from Q99's drain row on BED_N, an In2 region under both.
import sys, json, pcbnew
sys.path.insert(0, ".")
import freeroute
b = pcbnew.LoadBoard(sys.argv[1])
net = b.FindNet("BED_N")
z = pcbnew.ZONE(b)
z.SetLayer(pcbnew.In2_Cu)
z.SetNet(net)
bb = b.GetBoardEdgesBoundingBox()
o = z.Outline()
o.NewOutline()
for x, y in ((bb.GetLeft(), bb.GetTop()), (bb.GetRight(), bb.GetTop()), (bb.GetRight(), bb.GetBottom()), (bb.GetLeft(), bb.GetBottom())):
    o.Append(int(x), int(y))
b.Add(z)
r = freeroute.stack_copper(b, json.load(open("stack.json")), 0.15, 0.35)
print("RESULT", json.dumps({k: [v[0], v[2]] for k, v in r.items()}))
