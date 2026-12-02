"""A hang in a full dump of the 32-bit NFS14.exe (Task Manager: a 64-bit dump of a WoW64 process):
each thread's 32-bit stack (TEB32 at TEB64 + 0x2000), the values on it that point into a module
(return addresses, a scan), and the strings it points at - what a stuck thread was working on."""
import mmap
import re
import struct
import sys

path = sys.argv[1]
f = open(path, "rb")
m = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
assert m[:4] == b"MDMP"
nstreams, dir_rva = struct.unpack_from("<II", m, 8)
streams = {}
for i in range(nstreams):
    t, size, rva = struct.unpack_from("<III", m, dir_rva + 12 * i)
    streams[t] = (rva, size)

# Memory64List (9): VA -> file offset
ranges = []
rva, _ = streams[9]
n, base_rva = struct.unpack_from("<QQ", m, rva)
off = base_rva
for i in range(n):
    start, size = struct.unpack_from("<QQ", m, rva + 16 + 16 * i)
    ranges.append((start, size, off))
    off += size
ranges.sort()
starts = [r[0] for r in ranges]
import bisect


def read(va, n):
    i = bisect.bisect_right(starts, va) - 1
    if i < 0:
        return None
    s, size, o = ranges[i]
    if va + n > s + size:
        return None
    return m[o + va - s: o + va - s + n]


def u32(va):
    b = read(va, 4)
    return struct.unpack("<I", b)[0] if b else None


def mdstring(rva):
    ln = struct.unpack_from("<I", m, rva)[0]
    return m[rva + 4: rva + 4 + ln].decode("utf-16le", "replace")


# modules (4)
mods = []
rva, _ = streams[4]
cnt = struct.unpack_from("<I", m, rva)[0]
for i in range(cnt):
    e = rva + 4 + 108 * i
    base, size = struct.unpack_from("<QI", m, e)
    name_rva = struct.unpack_from("<I", m, e + 20)[0]
    mods.append((base, size, mdstring(name_rva).split("\\")[-1]))
mods.sort()


def module_of(v):
    for b, s, n in mods:
        if b <= v < b + s:
            return n, v - b
    return None


game = next((b, s) for b, s, n in mods if n.lower() == "nfs14.exe")
print("NFS14.exe at %#x size %#x; %d modules" % (game[0], game[1], len(mods)))


def string_at(p):
    b = read(p, 96)
    if not b:
        return None
    a = re.match(rb"[\x20-\x7e]{6,}", b)
    if a:
        return a.group(0).decode()
    w = re.match(rb"(?:[\x20-\x7e]\x00){6,}", b)
    if w:
        return w.group(0).decode("utf-16le")
    return None


# threads (3)
rva, _ = streams[3]
cnt = struct.unpack_from("<I", m, rva)[0]
want = sys.argv[2] if len(sys.argv) > 2 else ""
for i in range(cnt):
    e = rva + 4 + 48 * i
    tid, suspend, prio_class, prio, teb = struct.unpack_from("<IIIIQ", m, e)
    teb32 = teb + 0x2000
    stack_base, stack_limit = u32(teb32 + 4), u32(teb32 + 8)
    if not stack_base or not stack_limit or stack_base <= stack_limit:
        continue
    # the scan from the low end that is in the dump (the stack's used part)
    frames, strings = [], []
    lo = stack_limit
    data = None
    while lo < stack_base and data is None:
        data = read(lo, stack_base - lo)
        if data is None:
            lo += 0x1000
    if data is None:
        continue
    for k in range(0, len(data) - 3, 4):
        v = struct.unpack_from("<I", data, k)[0]
        mo = module_of(v)
        if mo and (mo[0].lower() != "nfs14.exe" or 0x1000 <= mo[1] < 0x1100000):
            frames.append("%s+%#x" % mo)
        elif 0x10000 < v < 0x7fff0000:
            s = string_at(v)
            if s and s not in strings:
                strings.append(s)
    tag = " ".join(strings[:40])
    if want and want.lower() not in (tag + " ".join(frames)).lower():
        continue
    print("\n== thread %d (%#x) prio %d, stack %#x..%#x, %d B used" % (tid, tid, prio, lo, stack_base, stack_base - lo))
    seen = []
    for fr in frames:
        if fr not in seen:
            seen.append(fr)
    print("  frames:", ", ".join(seen[:24]))
    for s in strings[:25]:
        print("  str:", s[:120])
