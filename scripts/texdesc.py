import struct, sys
src = open(sys.argv[0].replace("texdesc.py", "hang.py")).read().split("# threads (3)")[0]
exec(src)
FORMATS = {71: "BC1_UNORM", 72: "BC1_SRGB", 74: "BC2_UNORM", 77: "BC3_UNORM", 78: "BC3_SRGB", 80: "BC4_UNORM", 83: "BC5_UNORM", 28: "R8G8B8A8_UNORM", 29: "R8G8B8A8_SRGB", 87: "B8G8R8A8_UNORM", 98: "BC7_UNORM", 99: "BC7_SRGB", 61: "R8_UNORM"}
rva, _ = streams[3]
cnt = struct.unpack_from("<I", m, rva)[0]
for i in range(cnt):
    e = rva + 4 + 48 * i
    tid, suspend, prio_class, prio, teb = struct.unpack_from("<IIIIQ", m, e)
    sb, sl = u32(teb + 0x2000 + 4), u32(teb + 0x2000 + 8)
    if not sb or not sl or sb <= sl: continue
    lo = sl; data = None
    while lo < sb and data is None:
        data = read(lo, sb - lo)
        if data is None: lo += 0x1000
    if not data: continue
    for k in range(0, len(data) - 40, 4):
        w, h, mips, arr, fmt, sc, sq, usage, bind, cpu = struct.unpack_from("<10I", data, k)
        if 1 <= w <= 8192 and 1 <= h <= 8192 and 1 <= mips <= 14 and arr in (1, 6) and fmt in FORMATS and sc == 1 and sq == 0 and usage <= 3 and bind in (8, 0x28, 0x88, 0xa8) and cpu <= 0x30000:
            maxmips = max(w, h).bit_length()
            print("thread %d at %#x: %dx%d mips %d (max %d) array %d %s usage %d bind %#x%s" % (tid, lo + k, w, h, mips, maxmips, arr, FORMATS[fmt], usage, bind, "  <== MORE MIPS THAN THE SIZE ALLOWS" if mips > maxmips else ""))
            # the subresource data array often follows: pointer, pitch, slice pitch
            sub = struct.unpack_from("<12I", data, k + 40) if k + 88 <= len(data) else ()
            print("      next words:", " ".join("%x" % x for x in sub))
