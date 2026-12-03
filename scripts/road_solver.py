"""A road from the library along a path (03.12, prototype): which game road parts, in which order, turned and
pitched how, so that a road follows a drawn line and the ground - joined end to end exactly.

    python -I scripts/road_solver.py demo          # the two demos -> mods/_work/roads/demo_*.json, *.png
    python -I scripts/road_solver.py path.json     # {"path": [[x, z], ...], "families": [...], "name": "..."}

How it works. Each library part (data/editor/road_library.json, scripts/road_library.py) has its two end
frames: the end row's centre, and right/up/forward there in the part's own frame. A part can be laid either
way round (reversed: start at its end, right and forward negated - a plain rotation, so a left curve becomes
a right one); never mirrored (a reflection: no placement in the game has one, docs/techniques.md). The chain
is built joint by joint: the next part's start frame is put on the last part's end point with the same
heading (so the joint has no gap and no kink in plan by construction); its pitch there is chosen to follow
the ground (within a few degrees of the last part's end pitch), its bank is its own design bank. A beam
search tries the candidates at every joint and keeps the chains that stay closest to the path, the ground
and the last part's pitch and bank. The result is checked again from the written numbers alone (the object
transforms as the plan will carry them): gap and heading at every joint.

Objects are project-style: {bp, x, y, z, yaw, rot, pitch, roll, layer: "roads"}; rot = right, up, forward
(9 numbers, the columns of the rotation), as editor/project.py writes them into RoadTool's plan (R:).
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIBRARY = os.path.join(ROOT, "data", "editor", "road_library.json")
TERRAIN = os.path.join(ROOT, "data", "game", "terrain_2m.u16")
AIROADS = os.path.join(ROOT, "data", "editor", "ai_roads.json")
WORK = os.path.join(ROOT, "mods", "_work", "roads")

CLEARANCE = 0.10          # m: the centreline over the ground (the game's own roads: 0.06 m, data/editor terrain check)
KINK = 1.0                # deg: the most the pitch may change at a joint (the game's own joints: p90 0.65)
SAMPLES = 12              # centreline points a part is judged by


# --- the ground -------------------------------------------------------------------------------------
class Ground:
    """terrain_2m.u16: 8192 x 8192, row r -> z = -8192 + 2r, column c -> x = -8192 + 2c, value / 32 m."""
    def __init__(self):
        self.h = np.memmap(TERRAIN, dtype="<u2", mode="r", shape=(8192, 8192))

    def __call__(self, x, z):
        x, z = np.asarray(x, float), np.asarray(z, float)
        c = np.clip((x + 8192.0) / 2.0, 0, 8190.999)
        r = np.clip((z + 8192.0) / 2.0, 0, 8190.999)
        c0, r0 = c.astype(int), r.astype(int)
        fc, fr = c - c0, r - r0
        h = self.h
        v = (h[r0, c0] * (1 - fc) * (1 - fr) + h[r0, c0 + 1] * fc * (1 - fr) +
             h[r0 + 1, c0] * (1 - fc) * fr + h[r0 + 1, c0 + 1] * fc * fr)
        return v / 32.0


# --- frames --------------------------------------------------------------------------------------------
def world_frame(psi, theta, phi):
    """Columns right, up, forward for a heading psi (0 north, 90 east), pitch theta (+ up), bank phi (+ right
    edge higher), radians."""
    f = np.array([math.sin(psi) * math.cos(theta), math.sin(theta), math.cos(psi) * math.cos(theta)])
    r0 = np.array([math.cos(psi), 0.0, -math.sin(psi)])
    u0 = np.cross(f, r0)
    r = r0 * math.cos(phi) + u0 * math.sin(phi)
    return np.stack([r, np.cross(f, r), f], 1)


def angles(F):
    """heading, pitch, bank (degrees) of a frame (columns right, up, forward)."""
    r, f = F[:, 0], F[:, 2]
    return (math.degrees(math.atan2(f[0], f[2])), math.degrees(math.asin(np.clip(f[1], -1, 1))),
            math.degrees(math.asin(np.clip(r[1], -1, 1))))


def wrap(a):
    return (a + 180.0) % 360.0 - 180.0


# --- the candidates ------------------------------------------------------------------------------------------
def candidates(families, min_len=20.0):
    """Every part of the families, both ways round: start/end points and frames in its own frame, its
    centreline at SAMPLES points (by horizontal distance), length."""
    with open(LIBRARY, encoding="utf-8") as f:
        parts = json.load(f)["parts"]
    out = []
    for p in parts:
        if p.get("type") != "road" or "start" not in p or p["family"] not in families or p["hlength"] < min_len:
            continue
        if p["kind"] == "curve" and abs(p["turn"]) > 200:             # a loop or a misread: not used
            continue
        C = np.array(p["c"]).reshape(-1, 3)
        h = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(C[:, [0, 2]], axis=0).T))])
        t = np.linspace(0, h[-1], SAMPLES)
        S = np.stack([np.interp(t, h, C[:, k]) for k in range(3)], 1)
        Fs = np.array(p["frameStart"]).reshape(3, 3).T                # columns right, up, forward
        Fe = np.array(p["frameEnd"]).reshape(3, 3).T
        ps, pe = np.array(p["start"]), np.array(p["end"])
        for rev in (False, True):
            if not rev:
                out.append(dict(p=p, rev=False, ps=ps, pe=pe, Fs=Fs, Fe=Fe, S=S))
            else:
                flip = np.diag([-1.0, 1.0, -1.0])                     # right and forward negated, up kept
                out.append(dict(p=p, rev=True, ps=pe, pe=ps, Fs=Fe @ flip, Fe=Fs @ flip, S=S[::-1]))
    for c in out:
        c["bank0"] = math.degrees(math.asin(np.clip(c["Fs"][1, 0], -1, 1)))
        c["L"] = c["p"]["hlength"]
    return out


# --- the path ------------------------------------------------------------------------------------------------
class Path:
    def __init__(self, pts, step=2.0):
        P = np.asarray(pts, float)
        seg = np.hypot(*np.diff(P, axis=0).T)
        s = np.concatenate([[0], np.cumsum(seg)])
        t = np.arange(0, s[-1] + 1e-6, step)
        self.P = np.stack([np.interp(t, s, P[:, 0]), np.interp(t, s, P[:, 1])], 1)
        self.s = t
        d = np.gradient(self.P, axis=0)
        self.T = d / np.maximum(np.hypot(*d.T), 1e-9)[:, None]
        self.length = float(t[-1])
        self.y = None

    def design(self, ground, smooth=120.0):
        """The vertical design line: the ground along the path (plus CLEARANCE), smoothed over `smooth` metres.
        The road follows this line, not the raw ground - a road crosses a gully on a fill and a spur in a cut;
        the report gives both deviations (from the design line, and the cut/fill from the ground)."""
        g = ground(self.P[:, 0], self.P[:, 1]) + CLEARANCE
        n = max(1, int(smooth / 2.0 / 2))
        k = np.ones(2 * n + 1) / (2 * n + 1)
        y = g
        for _ in range(3):                                             # three box passes: nearly a Gaussian
            y = np.convolve(np.pad(y, n, mode="edge"), k, mode="valid")
        self.y = y
        return self

    def height(self, s):
        return np.interp(s, self.s, self.y)

    def nearest(self, x, z, s0, back=30.0, ahead=260.0):
        """Nearest path point of each (x, z), searched only from s0 - back to s0 + ahead along the path: a
        switchback's legs run side by side, and a global nearest point would jump to the next leg."""
        i0, i1 = np.searchsorted(self.s, [s0 - back, s0 + ahead])
        i1 = max(i1, i0 + 2)
        P = self.P[i0:i1]
        d2 = (x[:, None] - P[None, :, 0]) ** 2 + (z[:, None] - P[None, :, 1]) ** 2
        k = i0 + d2.argmin(1)
        dx, dz = x - self.P[k, 0], z - self.P[k, 1]
        along = dx * self.T[k, 0] + dz * self.T[k, 1]
        dev = dx * self.T[k, 1] - dz * self.T[k, 0]                    # + = right of the path
        return k, self.s[k] + along, dev


# --- the search -------------------------------------------------------------------------------------------------
def place(c, J, psi, theta, bank):
    """The object transform that puts candidate c's start frame at J with heading psi, pitch theta and bank
    (degrees, as angles() measures it - so the joint has no bank kink either): rotation R (columns = right,
    up, forward of the object) and translation T. The part's own bank changes along it are kept."""
    phi = math.asin(np.clip(math.sin(math.radians(bank)) / math.cos(theta), -1, 1))
    W = world_frame(psi, theta, phi)
    R = W @ c["Fs"].T
    T = J - R @ c["ps"]
    return R, T


def solve(path, cands, ground, beam=24, keep=14, family_change=40.0, part_cost=6.0, kink=KINK, log=print):
    p0 = path.P[0]
    psi0 = math.atan2(path.T[0, 0], path.T[0, 1])
    y0 = float(path.y[0])
    th0 = math.atan2(float(path.height(30.0)) - y0, 30.0)
    start = dict(J=np.array([p0[0], y0, p0[1]]), psi=psi0, theta=th0, bank=0.0, s=0.0, cost=0.0, chain=[], fam=None)
    states, done = [start], []
    thetas = np.radians(np.arange(-kink, kink + 1e-6, 0.25))
    for depth in range(80):
        nxt = []
        for st in states:
            # 1) the plan: every candidate at this joint with the last end's pitch; its deviation from the path
            scored = []
            for i, c in enumerate(cands):
                R, T = place(c, st["J"], st["psi"], st["theta"], st["bank"])
                Wp = (R @ c["S"].T).T + T
                k, s, dev = path.nearest(Wp[:, 0], Wp[:, 2], st["s"])
                if s[-1] < st["s"] + 0.5 * c["L"] or s[-1] > path.length + 80.0:
                    continue
                Fe = R @ c["Fe"]
                he = math.degrees(math.atan2(Fe[0, 2], Fe[2, 2]))
                ht = math.degrees(math.atan2(path.T[k[-1], 0], path.T[k[-1], 1]))
                plan = float(np.mean(dev ** 2)) * c["L"] / 10.0 + 0.02 * wrap(he - ht) ** 2 * c["L"] / 10.0
                if np.abs(dev).max() > 25.0:
                    continue
                scored.append((plan, i))
            scored.sort()
            # 2) the ground: the best few, each at the pitch (within KINK of the last end's) that fits the ground best
            for plan, i in scored[:keep]:
                c = cands[i]
                best = None
                R, T = place(c, st["J"], st["psi"], st["theta"], st["bank"])
                Wp = (R @ c["S"].T).T + T
                yd = path.height(path.nearest(Wp[:, 0], Wp[:, 2], st["s"])[1])   # the design line under it
                for dth in thetas:
                    th = st["theta"] + dth
                    if abs(th) > math.radians(16):
                        continue
                    R, T = place(c, st["J"], st["psi"], th, st["bank"])
                    Wp = (R @ c["S"].T).T + T
                    gc = float(np.mean((Wp[:, 1] - yd) ** 2)) * c["L"] / 10.0
                    if best is None or gc < best[0]:
                        best = (gc, th, R, T, Wp)
                if best is None:                                      # steeper than any road of the game
                    continue
                gc, th, R, T, Wp = best
                Fe = R @ c["Fe"]
                he, pe, be = angles(Fe)
                k, s, dev = path.nearest(Wp[:, 0], Wp[:, 2], st["s"])
                plan = float(np.mean(dev ** 2)) * c["L"] / 10.0
                kink_b = abs(c["bank0"] - st["bank"])                  # the roll added to the part's design bank
                cost = (st["cost"] + plan + 0.3 * gc + 1.0 * kink_b ** 2 + 0.2 * be ** 2 + 4.0 * math.degrees(abs(th - st["theta"])) ** 2 / kink
                        + part_cost + (family_change if st["fam"] and st["fam"] != c["p"]["family"] else 0.0))
                J = R @ c["pe"] + T
                nxt.append(dict(J=J, psi=math.radians(he), theta=math.radians(pe), bank=be, s=float(s[-1]),
                                cost=cost, fam=c["p"]["family"],
                                chain=st["chain"] + [dict(c=c, R=R, T=T, theta=math.degrees(th), plan_dev=dev, Wp=Wp, s=s,
                                                          kink_pitch=math.degrees(th - st["theta"]), kink_bank=kink_b)]))
        if not nxt:
            break
        for n in nxt:
            (done if n["s"] >= path.length - 12.0 else []).append(n)
        live = [n for n in nxt if n["s"] < path.length - 12.0]
        # the beam: cheapest per metre of path covered, one state per place (2 m, 2 deg)
        live.sort(key=lambda n: n["cost"] / max(n["s"], 1.0) + 0.002 * (path.length - n["s"]))
        seen, states = set(), []
        for n in live:
            key = (round(n["J"][0] / 2), round(n["J"][2] / 2), round(math.degrees(n["psi"]) / 2))
            if key in seen:
                continue
            seen.add(key)
            states.append(n)
            if len(states) >= beam:
                break
        log(f"  joint {depth + 1}: {len(nxt)} chains tried, {len(done)} reached the end, best covers {max((n['s'] for n in states), default=path.length):.0f} of {path.length:.0f} m")
        if not states:
            break
        if done and min(d["cost"] for d in done) < min(n["cost"] for n in states):
            break
    if not done:
        raise RuntimeError("no chain reached the path's end")
    return min(done, key=lambda n: n["cost"] + 0.5 * max(0.0, n["s"] - path.length))


# --- output and checks ----------------------------------------------------------------------------------
def objects_of(chain):
    out = []
    for e in chain:
        R, T = e["R"], e["T"]
        h, p, b = angles(R)
        out.append({"bp": e["c"]["p"]["bp"], "x": round(float(T[0]), 3), "y": round(float(T[1]), 3), "z": round(float(T[2]), 3),
                    "yaw": round(h, 3), "pitch": round(p, 3), "roll": round(b, 3), "layer": "roads",
                    "rot": [round(float(v), 6) for v in (*R[:, 0], *R[:, 1], *R[:, 2])]})
    return out


def verify(objs, chain):
    """From the written numbers alone: each object's own end row against the next one's start row."""
    gaps, heads, pitches, banks = [], [], [], []
    ends = []
    for o, e in zip(objs, chain):
        R = np.array(o["rot"]).reshape(3, 3).T
        T = np.array([o["x"], o["y"], o["z"]])
        c = e["c"]
        ends.append((R @ c["ps"] + T, R @ c["Fs"], R @ c["pe"] + T, R @ c["Fe"]))
    for a, b in zip(ends, ends[1:]):
        gaps.append(float(np.linalg.norm(a[2] - b[0])))
        ha, pa, ba = angles(a[3])
        hb, pb, bb = angles(b[1])
        heads.append(abs(wrap(ha - hb)))
        pitches.append(abs(pa - pb))
        banks.append(abs(ba - bb))
    return gaps, heads, pitches, banks


def report(name, path, chain, objs, ground):
    gaps, heads, pitches, banks = verify(objs, chain)
    lines = [f"{name}: {len(chain)} parts, {sum(e['c']['L'] for e in chain):.0f} m of road for a {path.length:.0f} m path",
             f"  joints (from the written transforms): gap max {max(gaps, default=0) * 100:.2f} cm, heading max {max(heads, default=0):.3f} deg, "
             f"pitch kink max {max(pitches, default=0):.2f} deg, bank kink max {max(banks, default=0):.2f} deg",
             "  #  part                                                    way  L m   turn  R m    path dev max/rms m  design line dev m  cut/fill (ground dev) min/max m  pitch  kink",
             "     (dev: + = right of the path / above; ground dev < 0: the road is under the ground, a cut)"]
    allg, alld, allv = [], [], []
    for i, e in enumerate(chain):
        p = e["c"]["p"]
        g = e["Wp"][:, 1] - (ground(e["Wp"][:, 0], e["Wp"][:, 2]) + CLEARANCE)
        v = e["Wp"][:, 1] - path.height(e["s"])
        d = e["plan_dev"]
        allg += list(g)
        alld += list(d)
        allv += list(v)
        lines.append(f"  {i + 1:2d} {p['id'][:56]:56s} {'rev' if e['c']['rev'] else 'fwd'} {p['hlength']:5.1f} {-p['turn'] if e['c']['rev'] else p['turn']:6.1f} {str(p['radius']):>6s}"
                     f"   {np.abs(d).max():5.2f} / {np.sqrt(np.mean(d ** 2)):4.2f}         {np.abs(v).max():5.2f}            {g.min():6.2f} / {g.max():5.2f}              {e['theta']:5.2f} {e['kink_pitch']:5.2f}")
    alld, allg, allv = np.array(alld), np.array(allg), np.array(allv)
    lines.append(f"  overall: path deviation max {np.abs(alld).max():.2f} m, rms {np.sqrt(np.mean(alld ** 2)):.2f} m; "
                 f"design line deviation max {np.abs(allv).max():.2f} m; "
                 f"ground deviation {allg.min():.2f}..{allg.max():.2f} m (rms {np.sqrt(np.mean(allg ** 2)):.2f}); "
                 f"families {sorted({e['c']['p']['family'] for e in chain})}")
    return lines, dict(gap_cm=round(max(gaps, default=0) * 100, 3), heading_deg=round(max(heads, default=0), 4),
                       pitch_kink_deg=round(max(pitches, default=0), 3), bank_kink_deg=round(max(banks, default=0), 3),
                       path_dev_max=round(float(np.abs(alld).max()), 2), path_dev_rms=round(float(np.sqrt(np.mean(alld ** 2))), 2),
                       design_dev_max=round(float(np.abs(allv).max()), 2),
                       ground_min=round(float(allg.min()), 2), ground_max=round(float(allg.max()), 2))


def draw(name, path, chain, ground, out_dir):
    """Top-down (shaded ground, the path in red, the parts' paved outline) and the elevation profile."""
    P = np.vstack([path.P] + [e["Wp"][:, [0, 2]] for e in chain])
    lo, hi = P.min(0) - 60, P.max(0) + 60
    scale = 1.0                                                        # px per metre
    size = np.ceil((hi - lo) * scale).astype(int)
    xs = lo[0] + (np.arange(size[0]) + 0.5) / scale
    zs = hi[1] - (np.arange(size[1]) + 0.5) / scale
    H = ground(xs[None, :].repeat(size[1], 0), zs[:, None].repeat(size[0], 1))
    gx, gz = np.gradient(H)
    shade = np.clip(160 + 60 * (gz - gx), 40, 255)
    contour = (np.floor(H / 10.0) != np.floor(np.roll(H, 1, 0) / 10.0)) | (np.floor(H / 10.0) != np.floor(np.roll(H, 1, 1) / 10.0))
    img = np.stack([shade, shade * 0.97, shade * 0.9], 2)
    img[contour] *= 0.75
    im = Image.fromarray(img.astype(np.uint8))
    dr = ImageDraw.Draw(im)
    tp = lambda x, z: ((x - lo[0]) * scale, (hi[1] - z) * scale)
    cols = [(20, 90, 200), (0, 150, 120)]
    for i, e in enumerate(chain):
        p = e["c"]["p"]
        E = np.array(p["edges"]).reshape(-1, 4)
        C = np.array(p["c"]).reshape(-1, 3)
        L3 = np.stack([E[:, 0], C[:, 1], E[:, 1]], 1)
        R3 = np.stack([E[:, 2], C[:, 1], E[:, 3]], 1)
        Lw = (e["R"] @ L3.T).T + e["T"]
        Rw = (e["R"] @ R3.T).T + e["T"]
        poly = [tp(q[0], q[2]) for q in Lw] + [tp(q[0], q[2]) for q in Rw[::-1]]
        dr.polygon(poly, fill=None, outline=cols[i % 2], width=2)
        J = e["R"] @ e["c"]["ps"] + e["T"]
        x, y = tp(J[0], J[2])
        dr.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(250, 200, 0))
    dr.line([tp(*q) for q in path.P], fill=(220, 30, 30), width=1)
    im.save(os.path.join(out_dir, f"demo_{name}_top.png"))
    # the profile: ground and road along the road, by horizontal distance
    pts = np.vstack([e["Wp"] for e in chain])
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(pts[:, [0, 2]], axis=0).T))])
    gnd = ground(pts[:, 0], pts[:, 2])
    W, Hh, m = 1000, 360, 40
    y0, y1 = min(gnd.min(), pts[:, 1].min()) - 2, max(gnd.max(), pts[:, 1].max()) + 2
    fx = lambda v: m + v / max(d[-1], 1) * (W - 2 * m)
    fy = lambda v: Hh - m - (v - y0) / max(y1 - y0, 1e-6) * (Hh - 2 * m)
    pr = Image.new("RGB", (W, Hh), (250, 250, 250))
    pd = ImageDraw.Draw(pr)
    pd.line([(fx(a), fy(b)) for a, b in zip(d, gnd)], fill=(140, 110, 60), width=2)
    sd = np.concatenate([e["s"] for e in chain])
    pd.line([(fx(a), fy(b)) for a, b in zip(d, path.height(sd))], fill=(60, 170, 60), width=1)
    pd.line([(fx(a), fy(b)) for a, b in zip(d, pts[:, 1])], fill=(20, 90, 200), width=2)
    k = 0
    for e in chain:
        k += len(e["Wp"])
        pd.line([(fx(d[k - 1]), m), (fx(d[k - 1]), Hh - m)], fill=(200, 200, 200))
    pd.text((m, 8), f"{name}: road (blue), design line (green) and ground (brown), {y0:.0f}..{y1:.0f} m over {d[-1]:.0f} m; grey: joints", fill=(0, 0, 0))
    pr.save(os.path.join(out_dir, f"demo_{name}_profile.png"))


def run(name, pts, families, out_dir=WORK, log=print, **kw):
    os.makedirs(out_dir, exist_ok=True)
    ground = Ground()
    path = Path(pts).design(ground)
    cands = candidates(families)
    log(f"{name}: path {path.length:.0f} m, {len(cands) // 2} parts of {len(families)} famil{'y' if len(families) == 1 else 'ies'} (both ways: {len(cands)})")
    best = solve(path, cands, ground, log=log, **kw)
    chain = best["chain"]
    objs = objects_of(chain)
    lines, check = report(name, path, chain, objs, ground)
    with open(os.path.join(out_dir, f"demo_{name}.json"), "w", encoding="utf-8") as f:
        json.dump({"name": name, "made": "03.12", "path": [[round(float(a), 1), round(float(b), 1)] for a, b in path.P[::5]],
                   "families": families, "check": check, "objects": objs,
                   "parts": [{"id": e["c"]["p"]["id"], "reversed": e["c"]["rev"], "pitch": round(e["theta"], 3)} for e in chain]},
                  f, indent=1)
    with open(os.path.join(out_dir, f"demo_{name}.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    draw(name, path, chain, ground, out_dir)
    for l in lines:
        log(l)
    return check


# --- the demos ---------------------------------------------------------------------------------------------
def spline(ctrl, step=4.0):
    """Catmull-Rom through the control points."""
    C = np.asarray(ctrl, float)
    C = np.vstack([2 * C[0] - C[1], C, 2 * C[-1] - C[-2]])
    out = []
    for i in range(1, len(C) - 2):
        p0, p1, p2, p3 = C[i - 1], C[i], C[i + 1], C[i + 2]
        n = max(2, int(np.hypot(*(p2 - p1)) / step))
        for t in np.linspace(0, 1, n, endpoint=False):
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(C[-2])
    return np.array(out)


def switchbacks(ground, start, heading, grade=0.08, legs=(230, 230, 200), radius=58.0):
    """A climb: legs that rise at `grade` (each 10 m step takes the heading, within 12 deg of the last one,
    whose ground rises nearest the grade), joined by hairpins of `radius` that turn to the uphill side."""
    pts = [np.array(start, float)]
    psi = math.radians(heading)
    for n, leg in enumerate(legs):
        for _ in range(int(leg / 10)):
            p = pts[-1]
            best = None
            for d in np.radians(np.arange(-12, 12.1, 3)):
                q = p + 10 * np.array([math.sin(psi + d), math.cos(psi + d)])
                g = (ground(q[0], q[1]) - ground(p[0], p[1])) / 10
                score = (g - grade) ** 2 + 0.0004 * math.degrees(d) ** 2
                if best is None or score < best[0]:
                    best = (score, psi + d, q)
            psi = best[1]
            pts.append(best[2])
        if n == len(legs) - 1:
            break
        p = pts[-1]
        side = np.array([math.cos(psi), -math.sin(psi)])                  # to the right
        turn = 1.0 if ground(*(p + 40 * side)) > ground(*(p - 40 * side)) else -1.0
        centre = p + turn * radius * side
        a0 = math.atan2(p[0] - centre[0], p[1] - centre[1])
        for a in np.linspace(0, math.pi, 18)[1:]:
            ang = a0 + turn * a
            pts.append(centre + radius * np.array([math.sin(ang), math.cos(ang)]))
        psi += turn * math.pi
    return np.array(pts)


def demo(which=("lake", "climb")):
    ground = Ground()
    results = {}
    # 1) the dry lake west of (-3900, 2600): a gentle 1 km road with two soft bends, R18's own parts (no data
    #    brought: they are in R18's bundles already)
    lake = spline([(-3900, 2600), (-4150, 2560), (-4400, 2600), (-4650, 2560), (-4880, 2590)])
    if "lake" in which:
        results["lake"] = run("lake", lake, ["R18_SunValleyRun_Asphalt_DriveableSurface"])
    # 2) a climb with two hairpins on the mountain slope at (1920, -3480), over 700 m from any road: the site
    #    (of a scan of every slope of 10-25 % east of x = 1500) whose generated 8 % climb stays closest to its
    #    design line; the 15 m mountain families (Grand Peak, Base Point, Troll Pass, Fork Tongue: one width,
    #    so their joins match)
    climb = switchbacks(ground, (1903.0, -3295.0), 209.6)
    if "climb" in which:
        results["climb"] = run("climb", climb, ["R15_GrandPeakDrive_AsphaltDarkWorn_DriveableSurface",
                                             "R14_BasePointDrive_Rural_Major_Tarmac_DriveableSurface",
                                             "R27_TrollPass_Asphalt_DriveableSurface",
                                             "R17_ForkTongueTrail_Asphalt_DrivableSurface"], family_change=25.0,
                                beam=40, keep=20)
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "demo":
        demo(sys.argv[2:] or ("lake", "climb"))
    elif len(sys.argv) > 1:
        with open(sys.argv[1], encoding="utf-8") as f:
            spec = json.load(f)
        run(spec.get("name", "road"), spec["path"], spec["families"])
    else:
        print(__doc__)
