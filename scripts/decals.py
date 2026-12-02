"""hp2_terrain.decals (TerrainDecals res): sections of {u32 count, records, u32 vertex bytes, u32 index bytes, vertices, u32 indices}"""
import sys, struct
from collections import Counter

def parse(b):
    head = struct.unpack_from("<fIIB", b, 0)
    o = 13; sections = []
    while o + 4 <= len(b):
        start = o
        n = struct.unpack_from("<I", b, o)[0]; o += 4
        if n == 0 or n > 100000: break
        recs = []
        for k in range(n):
            e = b.index(b"\0", o); name = b[o:e].decode("latin1"); o = e + 1
            u16, a, c = struct.unpack_from("<HII", b, o); o += 10
            box = struct.unpack_from("<12f", b, o); o += 48
            w, s, t = struct.unpack_from("<fII", b, o); o += 12
            flag = b[o]; o += 1
            recs.append(dict(shader=name, u16=u16, first=a, tris=c, box=box, w=w, voff=s, vsize=t, flag=flag))
        vb, ib = struct.unpack_from("<II", b, o); o += 8
        v0 = o; o += vb; i0 = o; o += ib
        sections.append(dict(start=start, recs=recs, v0=v0, vb=vb, i0=i0, ib=ib, end=o))
    return head, sections, o

if __name__ == "__main__":
    b = open(sys.argv[1], "rb").read()
    head, secs, o = parse(b)
    print("head", head, "parsed to", hex(o), "of", hex(len(b)))
    for k, s in enumerate(secs):
        r = s["recs"]
        vstride = s["vb"] / max(1, sum(x["vsize"] for x in r)) if r else 0
        print(f"section {k} at {s['start']:#x}: {len(r)} decals, vertex bytes {s['vb']}, index bytes {s['ib']}, shaders {Counter(x['shader'] for x in r).most_common(4)}, flags {Counter(x['flag'] for x in r)}")
    if o < len(b): print("rest:", b[o:o+64].hex(" "))
