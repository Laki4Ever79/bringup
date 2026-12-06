# freeroute.py's drop(): every zone removed through it, the proxies collected, and the board's lists still real objects
# (with a bare Remove(), cnc3-real's ses step got raw SwigPyObjects back and then a segfault, 2 Dec 2026).
import sys, gc, pcbnew
sys.path.insert(0, ".")
import freeroute
b = pcbnew.LoadBoard(sys.argv[1])
n = 0
for z in list(b.Zones()):
    freeroute.drop(b, z)
    n += 1
gc.collect()
zones = list(b.Zones())
pads = [q.GetNetname() for f in b.GetFootprints() for q in f.Pads()]
tracks = [t.GetNetname() for t in b.GetTracks()]
pcbnew.SaveBoard(sys.argv[2], b)
again = pcbnew.LoadBoard(sys.argv[2])
print("dropped", n, "zones left", len(zones), "pads", len(pads), "footprints again", len(list(again.GetFootprints())))
