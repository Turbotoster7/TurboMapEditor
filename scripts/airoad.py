"""The game's AI road network (levels/hp2/roadai/rn_hp2pc32 - the 32-bit game; rn_hp2pc64 the 64-bit
one): what traffic and the cops drive on. Read with RoadTool resget. This reads the sections worked
out so far (02.12) and says where the rest begins; see ../notes/ai-road-network.md.

    python -I airoad.py rn_hp2pc32.bin [x z radius]     # summary, and the segments near a point
"""
import struct
import sys

import numpy as np


class Net:
    def __init__(self, path):
        b = self.b = open(path, "rb").read()
        assert b[:12] == b"AiRdVersion:", "not an AI road network"
        self.version = struct.unpack_from("<I", b, 12)[0]
        (self.n_groups, self.n_roads, self.n_nodes, self.n_profiles, self.n_segments) = struct.unpack_from("<HHHHH", b, 16)
        o = 0x20
        # groups: 16 B {ptr, ptr, count, 0} - the pointers are 0 in the file (set at load)
        self.groups = [struct.unpack_from("<4I", b, o + 16 * i)[2] for i in range(self.n_groups)]
        o += 16 * self.n_groups
        # roads: 80 B {char name[64]; u16 flag, first segment, 0, last segment; 8 B 0}
        self.roads = []
        for i in range(self.n_roads):
            name = b[o:o + 64].split(b"\0")[0].decode("latin-1")
            flag, first, _, last = struct.unpack_from("<4H", b, o + 64)
            self.roads.append((name, flag, first, last))
            o += 80
        # nodes: 16 B {ptr, count of segment ends, 0, 0}; the counts add up to 2 x segments
        self.nodes = [struct.unpack_from("<4I", b, o + 16 * i)[1] for i in range(self.n_nodes)]
        o += 16 * self.n_nodes
        # cross-section profiles: 32 B {4 x 0, count, 3 x 0}
        self.profiles = [struct.unpack_from("<8I", b, o + 32 * i)[4] for i in range(self.n_profiles)]
        o += 32 * self.n_profiles
        # segments: 112 B - a cubic Bezier (4 x vec4), its length, 4 floats (mostly 1), u16 flags,
        # u16 lanes?, u16 group, u16 road, u16 node a, u16 node b, u16 profile a, u16 profile b, 3 x ptr
        self.seg_at = o
        self.segs = []
        for i in range(self.n_segments):
            P = np.array(struct.unpack_from("<16f", b, o)).reshape(4, 4)[:, :3]
            length = struct.unpack_from("<f", b, o + 0x40)[0]
            k = struct.unpack_from("<4f", b, o + 0x44)
            flags, lanes, group, road, na, nb, pa, pb = struct.unpack_from("<8H", b, o + 0x54)
            self.segs.append(dict(i=i, P=P, length=length, k=k, flags=flags, lanes=lanes, group=group, road=road,
                                  na=na, nb=nb, pa=pa, pb=pb))
            o += 112
        # profile points: 16 B {lateral offset, height, 0, 0}; more of them than the profiles' counts
        # add up to (25605 against 22193 in the 32-bit file) - not understood yet
        self.points_at = o
        n = 0
        while True:
            zi, wi = struct.unpack_from("<2I", b, o + 8)
            x, y = struct.unpack_from("<2f", b, o)
            if zi or wi or abs(x) > 200 or abs(y) > 50: break
            o += 16; n += 1
        self.n_points = n
        self.rest_at = o          # u16 lists (0,1,2,...: point to point maps?), then 270 KB unknown

    def near(self, x, z, r):
        for s in self.segs:
            P = s["P"]
            if min(np.hypot(P[:, 0] - x, P[:, 2] - z)) < r:
                yield s


if __name__ == "__main__":
    net = Net(sys.argv[1])
    print(f"version {net.version}: {net.n_groups} groups, {net.n_roads} roads, {net.n_nodes} nodes, "
          f"{net.n_profiles} profiles, {net.n_segments} segments")
    print(f"  group members {sum(net.groups)}, node ends {sum(net.nodes)} (2 x segments {2 * net.n_segments}), "
          f"profile counts {sum(net.profiles)}, points {net.n_points}")
    print(f"  segments at {net.seg_at:#x}, points at {net.points_at:#x}, the rest at {net.rest_at:#x} "
          f"({len(net.b) - net.rest_at} B)")
    if len(sys.argv) > 4:
        x, z, r = map(float, sys.argv[2:5])
        for s in net.near(x, z, r):
            P = s["P"]
            print(f"  seg {s['i']:4} road {s['road']:4} '{net.roads[s['road']][0]}' group {s['group']} nodes {s['na']}->{s['nb']} "
                  f"profiles {s['pa']}/{s['pb']} lanes {s['lanes']} flags {s['flags']:#06x} len {s['length']:.1f} "
                  f"({P[0, 0]:.0f} {P[0, 1]:.1f} {P[0, 2]:.0f}) -> ({P[3, 0]:.0f} {P[3, 1]:.1f} {P[3, 2]:.0f})")
