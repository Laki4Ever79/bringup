# The heater stack on a test board: an In2 region for the net, the DSN step's keep-outs, then the ses step's copper and vias.
import sys, json, pcbnew
sys.path.insert(0, ".")
import freeroute
src, net, out = sys.argv[1], sys.argv[2], sys.argv[3]
b = pcbnew.LoadBoard(src)
box = b.GetBoardEdgesBoundingBox()
z = pcbnew.ZONE(b)
z.SetLayer(pcbnew.In2_Cu)
z.SetNet(b.FindNet(net))
o = z.Outline()
o.NewOutline()
for x, y in ((box.GetLeft(), box.GetTop()), (box.GetRight(), box.GetTop()), (box.GetRight(), box.GetBottom()), (box.GetLeft(), box.GetBottom())):
    o.Append(x, y)
b.Add(z)
stack = json.load(open("stack.json"))
freeroute.stack_keepouts(b, stack, 0.35)
print("keepouts", len([z for z in b.Zones() if z.GetZoneName() == freeroute.STACK_KEEPOUT]))
freeroute.stack_copper(b, stack, 0.15, 0.35)
freeroute.refill(b)
pcbnew.SaveBoard(out, b)
pours = [z for z in b.Zones() if z.GetZoneName() == "bringup-heater-" + net]
print("pours", len(pours), "layers", sorted({b.GetLayerName(z.GetLayer()) for z in pours}), "filled mm2 %.1f" % sum(z.GetFilledArea() / 1e12 for z in pours))
