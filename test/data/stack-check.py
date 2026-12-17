# The heater stack on a test board: an In2 region for the net, the DSN step's keep-outs, then the ses step's copper and vias.
import sys, json, pcbnew
sys.path.insert(0, ".")
import freeroute
src, net, out = sys.argv[1], sys.argv[2], sys.argv[3]


def board():
    # The source with an In2 region for the net: loaded afresh for each step, as freeroute.py's dsn and ses steps each
    # load the board file. The dsn step's keep-outs make the drain rows' pads netless in Freerouting's DSN copy only
    # (cdb98834); run on the same board, the ses step's pours found no row on the net ("drain vias none", 8 Dec 2026).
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
    return b


stack = json.load(open("stack.json"))
dsn = board()
freeroute.stack_keepouts(dsn, stack, 0.35)
print("keepouts", len([z for z in dsn.Zones() if z.GetZoneName() == freeroute.STACK_KEEPOUT]))
b = board()
freeroute.stack_copper(b, stack, 0.15, 0.35)
freeroute.refill(b)
pcbnew.SaveBoard(out, b)
pours = [z for z in b.Zones() if z.GetZoneName() == "bringup-heater-" + net]
print("pours", len(pours), "layers", sorted({b.GetLayerName(z.GetLayer()) for z in pours}), "filled mm2 %.1f" % sum(z.GetFilledArea() / 1e12 for z in pours))
