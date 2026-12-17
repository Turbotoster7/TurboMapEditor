// The game's own road parts along a drawn line, in plan (14.12): which parts, which way round and where,
// joined end to end exactly - the editor's curves. A port of scripts/road_solver.py's beam search without
// the ground: the editor fits each part to the terrain afterwards, as it does every road part.
//
// A candidate is a part of data/editor/road_library.json laid either way round (reversed: its end row first,
// a plain turn of 180 degrees, never a mirror). Its start is put on the last part's end with the same
// heading, so a joint has no gap and no kink in plan by construction; the search keeps the chains that stay
// closest to the line. Headings as the editor's yaw: radians, clockwise from north (+z), 90 = east (+x).
"use strict";
(function (root) {
  const D = Math.PI / 180;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const headingOf = (frame) => Math.atan2(frame[6], frame[8]);       // frame: right, up, forward

  // points every `step` m along a polyline of [x, z]
  function resample(pts, step) {
    const out = [pts[0]];
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i], len = Math.hypot(bx - ax, bz - az);
      let t = step - carry;
      while (t <= len) { out.push([ax + (bx - ax) * t / len, az + (bz - az) * t / len]); t += step; }
      carry = len - (t - step);
    }
    const last = pts[pts.length - 1], prev = out[out.length - 1];
    if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 1e-6) out.push(last);
    return out;
  }

  // every usable part, both ways round. parts: [{lib, penalty}] - lib a road_library.json part
  function candidates(parts) {
    const out = [];
    for (const { lib: p, penalty = 0 } of parts) {
      if (!p || p.type !== "road" || !p.start || !p.c || !(p.hlength >= 20) || Math.abs(p.turn || 0) > 200) continue;
      const line = [];
      for (let i = 0; i < p.c.length; i += 3) line.push([p.c[i], p.c[i + 2]]);
      const S = resample(line, Math.max(4, p.hlength / 11));
      const C3 = [];                                                  // the centreline in 3D, ~11 points
      for (let i = 0, k = Math.max(1, Math.round(p.c.length / 3 / 11)); i < p.c.length; i += 3 * k) C3.push([p.c[i], p.c[i + 1], p.c[i + 2]]);
      C3.push(p.end.slice());
      const ps = [p.start[0], p.start[2]], pe = [p.end[0], p.end[2]];
      const hs = headingOf(p.frameStart), he = headingOf(p.frameEnd);
      const bankS = Math.asin(p.frameStart[1]) / D, bankE = Math.asin(p.frameEnd[1]) / D;   // right.y: + = right edge higher
      const flip = (F) => [-F[0], -F[1], -F[2], F[3], F[4], F[5], -F[6], -F[7], -F[8]];     // turned 180: right and forward negated
      const one = { bp: p.bp, L: p.hlength, penalty, tight: p.radius && Math.abs(p.turn) > 8 ? p.radius : Infinity, db: bankE - bankS };
      out.push({ ...one, rev: false, ps, pe, y0: p.start[1], hs, he, S, turn: (p.turn || 0) * D,
        ps3: p.start, pe3: p.end, Fs: p.frameStart, Fe: p.frameEnd, C3, bank0: bankS });
      out.push({ ...one, rev: true, ps: pe, pe: ps, y0: p.end[1], hs: he + Math.PI, he: hs + Math.PI, S: S.slice().reverse(), turn: -(p.turn || 0) * D,
        ps3: p.end, pe3: p.start, Fs: flip(p.frameEnd), Fe: flip(p.frameStart), C3: C3.slice().reverse(), bank0: -bankE });
    }
    return out;
  }

  // the line to follow: points every 2 m, their distance along it and their heading
  function path(pts, step = 2) {
    const P = resample(pts, step), n = P.length;
    const x = new Float64Array(n), z = new Float64Array(n), s = new Float64Array(n), h = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = P[i][0]; z[i] = P[i][1];
      if (i) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      h[i] = Math.atan2(x[b] - x[a], z[b] - z[a]);
    }
    return { x, z, s, h, n, length: s[n - 1] };
  }
  function indexAt(p, s) {
    let lo = 0, hi = p.n - 1;
    if (s <= 0) return 0;
    if (s >= p.length) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.s[m] <= s) lo = m; else hi = m; }
    return lo;
  }
  // the nearest line point to (px, pz) between distances s0 and s1: how far along, how far right of it
  function nearest(p, px, pz, s0, s1) {
    const i0 = indexAt(p, s0), i1 = Math.max(i0 + 1, indexAt(p, s1) + 1);
    let best = Infinity, k = i0;
    for (let i = i0; i <= i1 && i < p.n; i++) {
      const d = (p.x[i] - px) ** 2 + (p.z[i] - pz) ** 2;
      if (d < best) { best = d; k = i; }
    }
    const tx = Math.sin(p.h[k]), tz = Math.cos(p.h[k]), dx = px - p.x[k], dz = pz - p.z[k];
    return { s: p.s[k] + dx * tx + dz * tz, dev: dx * tz - dz * tx };
  }

  // candidate c with its start on (x, z) heading psi: the part's yaw and translation, in plan
  function place(c, x, z, psi) {
    const yaw = psi - c.hs, co = Math.cos(yaw), si = Math.sin(yaw);
    const rot = (q) => [q[0] * co + q[1] * si, -q[0] * si + q[1] * co];
    const r = rot(c.ps);
    return { yaw, tx: x - r[0], tz: z - r[1], co, si };
  }
  function toWorld(pl, q) { return [pl.tx + q[0] * pl.co + q[1] * pl.si, pl.tz - q[0] * pl.si + q[1] * pl.co]; }

  // The chain along line p from start {x, z, psi} (psi null: the line's own heading). Returns null when no
  // chain reaches the end; else {pieces: [{c, yaw, tx, tz, x, z}], end: {x, z, psi}, maxDev, meters, tightest}.
  function solve(p, cands, start, opt = {}) {
    if (!p || p.length < 10 || !cands.length) return null;
    const beam = opt.beam || 14, keep = opt.keep || 8, pre = opt.pre || 26, tol = opt.tol || 25;
    const partCost = opt.partCost ?? 6, endWeight = opt.endWeight ?? 0.06, known = opt.known;
    const minL = Math.min(...cands.map((c) => c.L));
    let states = [{ x: start.x, z: start.z, psi: start.psi ?? p.h[0], bank: start.bank || 0, s: 0, cost: 0, n: 0, maxDev: 0, prev: null, piece: null }];
    const done = [];
    for (let depth = 0; depth < 120 && states.length; depth++) {
      const next = [];
      for (const st of states) {
        // quickly: where each candidate's end lands against the line one part on
        const quick = [];
        for (const c of cands) {
          const pl = place(c, st.x, st.z, st.psi), [ex, ez] = toWorld(pl, c.pe);
          const i = indexAt(p, st.s + c.L);
          const over = Math.max(0, st.s + c.L - p.length);
          const err = Math.hypot(ex - p.x[i], ez - p.z[i]) - over + 25 * Math.abs(wrap(c.he + pl.yaw - p.h[i]));
          quick.push([err, c, pl]);
        }
        quick.sort((a, b) => a[0] - b[0]);
        const scored = [];
        for (const [, c, pl] of quick.slice(0, pre)) {
          let sum = 0, worst = 0, sEnd = st.s;
          for (let k = 0; k < c.S.length; k++) {
            const [wx, wz] = toWorld(pl, c.S[k]);
            const nr = nearest(p, wx, wz, st.s - 12, st.s + c.L + 40);
            sum += nr.dev * nr.dev; worst = Math.max(worst, Math.abs(nr.dev));
            if (k === c.S.length - 1) sEnd = nr.s;
          }
          // the bank goes on from the last part's (no step across a joint): the part's own change is added
          const bank = st.bank + c.db;
          if (worst > tol || sEnd < st.s + 0.4 * c.L || sEnd > p.length + 0.7 * c.L || Math.abs(bank) > 6) continue;
          const [ex, ez] = toWorld(pl, c.pe), psi = c.he + pl.yaw;
          const herr = wrap(psi - p.h[indexAt(p, sEnd)]) / D;
          const cost = st.cost + (sum / c.S.length) * c.L / 10 + 0.02 * herr * herr * c.L / 10 + partCost + c.penalty
            + (known && !known.has(c.bp) ? 1 : 0)                    // a kind the project does not have yet
            + 0.2 * bank * bank + 0.1 * (c.bank0 - st.bank) ** 2;      // little bank, each part near its own
          scored.push({ x: ex, z: ez, psi: wrap(psi), bank, s: sEnd, cost, n: st.n + 1, maxDev: Math.max(st.maxDev, worst), prev: st,
            piece: { c, yaw: pl.yaw, tx: pl.tx, tz: pl.tz, x: st.x, z: st.z } });
        }
        scored.sort((a, b) => a.cost - b.cost);
        next.push(...scored.slice(0, keep));
      }
      const live = [];
      for (const n of next) (n.s >= p.length - Math.min(15, minL / 3) ? done : live).push(n);
      live.sort((a, b) => a.cost / Math.max(a.s, 1) + 0.002 * (p.length - a.s) - b.cost / Math.max(b.s, 1) - 0.002 * (p.length - b.s));
      const seen = new Set();
      states = [];
      for (const n of live) {
        const key = `${Math.round(n.x / 2)},${Math.round(n.z / 2)},${Math.round(n.psi / D / 2)}`;
        if (seen.has(key)) continue;
        seen.add(key); states.push(n);
        if (states.length >= beam) break;
      }
      const score = (n) => n.cost + endWeight * (n.s - p.length) ** 2;
      if (done.length && states.length && Math.min(...done.map(score)) < Math.min(...states.map((n) => n.cost))) break;
    }
    if (!done.length) return null;
    let best = done[0];
    for (const n of done) if (n.cost + endWeight * (n.s - p.length) ** 2 < best.cost + endWeight * (best.s - p.length) ** 2) best = n;
    const pieces = [];
    for (let n = best; n.piece; n = n.prev) pieces.unshift(n.piece);
    return { pieces, end: { x: best.x, z: best.z, psi: best.psi }, maxDev: best.maxDev,
      meters: pieces.reduce((m, q) => m + q.c.L, 0), tightest: Math.min(...pieces.map((q) => q.c.tight)) };
  }

  // ---- 3D: the chain on the ground. Each part's start frame is put on the last one's end frame - the same
  // point, heading and bank, so a joint has no gap, no kink in plan and no step across - and only its pitch
  // is chosen: within `kink` degrees of the last end's, the one that lands its end on the ground (+ lift),
  // smoothed over ~60 m, and keeps its centreline near the ground - under it costs four times as much as
  // over it: a road in the ground is hidden, one over it only stands on a low bank. Returns how far under
  // (cut) and over (fill) the ground the centreline goes. Frames are 9 numbers, the columns right, up,
  // forward (the project's rot).
  const col = (F, j) => [F[3 * j], F[3 * j + 1], F[3 * j + 2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function frame(psi, theta, phi) {                                   // heading, pitch (+ up), bank as rolled
    const f = [Math.sin(psi) * Math.cos(theta), Math.sin(theta), Math.cos(psi) * Math.cos(theta)];
    const r0 = [Math.cos(psi), 0, -Math.sin(psi)], u0 = cross(f, r0);
    const r = [0, 1, 2].map((i) => r0[i] * Math.cos(phi) + u0[i] * Math.sin(phi));
    return [...r, ...cross(f, r), ...f];
  }
  const apply = (M, v) => [0, 1, 2].map((i) => M[i] * v[0] + M[3 + i] * v[1] + M[6 + i] * v[2]);
  // R = W Fs^T: the rotation that turns the part's own start frame into W
  function rotation(W, Fs) {
    const out = [];
    for (let j = 0; j < 3; j++) {                                     // R's column j = W (row j of Fs^T... = Fs's j-th components)
      const v = [Fs[j], Fs[3 + j], Fs[6 + j]];
      out.push(...apply(W, v));
    }
    return out;
  }
  function anglesOf(F) {                                              // heading, pitch, bank (radians) of a frame
    return { psi: Math.atan2(F[6], F[8]), theta: Math.asin(Math.max(-1, Math.min(1, F[7]))), bank: Math.asin(Math.max(-1, Math.min(1, F[1]))) };
  }
  function lay3d(pieces, start, ground, opt = {}) {
    const kink = (opt.kink ?? 2) * D, lift = opt.lift ?? 0.1, out = [];
    const ring = [[0, 0], [30, 0], [-30, 0], [0, 30], [0, -30], [21, 21], [21, -21], [-21, 21], [-21, -21]];
    const smooth = (x, z) => {
      let sum = 0, n = 0;
      for (const [dx, dz] of ring) { const g = ground(x + dx, z + dz); if (g != null) { sum += g; n++; } }
      return n ? sum / n : null;
    };
    let J = [start.x, start.y, start.z], psi = start.psi, theta = start.theta, bank = start.bank || 0, cut = 0, fill = 0;
    for (const q of pieces) {
      const c = q.c;
      if (psi == null) psi = c.hs + q.yaw;
      const lo = theta == null ? -16 * D : Math.max(-16 * D, theta - kink), hi = theta == null ? 16 * D : Math.min(16 * D, theta + kink);
      let best = null;
      for (let th = lo; th <= hi + 1e-9; th += 0.125 * D) {
        const phi = Math.asin(Math.max(-1, Math.min(1, Math.sin(bank) / Math.cos(th))));
        const R = rotation(frame(psi, th, phi), c.Fs), o = apply(R, c.ps3), T = [J[0] - o[0], J[1] - o[1], J[2] - o[2]];
        let err = 0;
        for (const p of c.C3) {
          const w = apply(R, p), g = ground(T[0] + w[0], T[2] + w[2]);
          if (g == null) continue;
          const dy = T[1] + w[1] - g - lift;
          err += (dy < 0 ? 4 : 1) * dy * dy / c.C3.length;
        }
        const e = apply(R, c.pe3), g = smooth(T[0] + e[0], T[2] + e[2]);
        if (g != null) err += 3 * (T[1] + e[1] - g - lift) ** 2;
        if (!best || err < best.err) best = { err, R, T };
      }
      const e = apply(best.R, c.pe3), a = anglesOf((() => { const Fe = []; for (let j = 0; j < 3; j++) Fe.push(...apply(best.R, col(c.Fe, j))); return Fe; })());
      out.push({ bp: c.bp, R: best.R, T: best.T });
      for (const p of c.C3) {
        const w = apply(best.R, p), g = ground(best.T[0] + w[0], best.T[2] + w[2]);
        if (g != null) { const dy = best.T[1] + w[1] - g - lift; cut = Math.max(cut, -dy); fill = Math.max(fill, dy); }
      }
      J = [best.T[0] + e[0], best.T[1] + e[1], best.T[2] + e[2]];
      psi = a.psi; theta = a.theta; bank = a.bank;
    }
    return { parts: out, end: { x: J[0], y: J[1], z: J[2], psi, theta, bank }, cut, fill };
  }

  // the lines the tools draw. A quadratic curve through a bend point, and the arc that leaves a point on a
  // heading and runs through another (the freeform tool's: it goes on from the road's end without a kink)
  function bezier(a, c, b, step = 2) {
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]) + Math.hypot(b[0] - c[0], b[1] - c[1]);
    const n = Math.max(2, Math.ceil(len / step)), out = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
    return out;
  }
  function arc(a, psi, b, step = 2) {
    const dx = b[0] - a[0], dz = b[1] - a[1], chord = Math.hypot(dx, dz);
    const phi = wrap(Math.atan2(dx, dz) - psi);                       // + = the target is to the right
    if (Math.abs(phi) < 0.2 * D || chord < 1) return [a, b];
    if (Math.abs(phi) > 179 * D) return null;
    const R = chord / (2 * Math.sin(Math.abs(phi))), turn = 2 * phi, side = Math.sign(phi);
    const cx = a[0] + side * R * Math.cos(psi), cz = a[1] - side * R * Math.sin(psi);   // the centre, on the right for +
    const n = Math.max(2, Math.ceil(R * Math.abs(turn) / step)), out = [];
    for (let k = 0; k <= n; k++) {
      const h = psi + turn * k / n;                                   // the heading there
      out.push([cx - side * R * Math.cos(h), cz + side * R * Math.sin(h)]);
    }
    return out;
  }

  const api = { candidates, path, solve, place, toWorld, bezier, arc, resample, wrap, lay3d, frame, rotation, apply, anglesOf };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RoadSolve = api;
})(typeof self !== "undefined" ? self : this);
