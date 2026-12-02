// TurboMapEditor: a top view of Redview County to place buildings and road pieces, open areas, and
// build the .fbmod. World axes: x east, z north (the map's up), y height. Yaw in degrees, clockwise
// seen from above (0 = forward to +z, 90 = to +x) - RoadTool's: right (cos, 0, -sin), forward (sin, 0, cos).
"use strict";

const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180;

const S = {
  projectId: null,
  project: null,
  catalog: [],
  byName: new Map(),
  data: {},              // ai, roads, objects, areas
  paths: {},             // Path2D in world units
  view: { cx: -3700, cz: 2900, s: 1 },
  sel: new Set(),
  placing: null,         // a catalog item to put down
  ghostYaw: 0,
  mouse: { x: 0, y: 0, wx: 0, wz: 0, inside: false },
  drag: null,            // {kind: "pan"|"move"|"box", ...}
  space: false,
  undo: [],
  redo: [],
  dirty: false,
  layers: { relief: true, ai: true, roads: true, objects: true, walls: true, oob: true, grid: false, labels: true },
  tool: { ok: false },
  group: "building",
};

// ------------------------------------------------------------------ math
function basis(o) {
  if (o.rot) return { r: o.rot.slice(0, 3), u: o.rot.slice(3, 6), f: o.rot.slice(6, 9) };
  const a = (o.yaw || 0) * D2R, c = Math.cos(a), s = Math.sin(a);
  return { r: [c, 0, -s], u: [0, 1, 0], f: [s, 0, c] };
}
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function rodrigues(v, k, th) {
  const c = Math.cos(th), s = Math.sin(th), kv = cross(k, v), kd = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
}
function axisOf(o) { const it = S.byName.get(o.bp); return it && it.axis != null ? it.axis : 0; }
// a tilted object (a ramp): yaw, then pitched along its long axis (the planner's way: Rodrigues about
// the horizontal axis across it), so its far end rises by pitch degrees
// then rolled about that axis by roll degrees: its +side edge (right of the axis) rises (terrain fit, 02.12)
function setPose(o, yaw, pitch, roll) {
  o.yaw = norm(yaw);
  pitch = pitch || 0; roll = roll || 0;
  if (!pitch && !roll) { delete o.rot; delete o.pitch; delete o.roll; return; }
  o.pitch = r3(pitch); o.roll = r3(roll);
  o.rot = tilted(o.yaw, axisOf(o), pitch, roll);
}
function tilted(yaw, axis, pitch, roll) {
  const a = yaw * D2R, c = Math.cos(a), s = Math.sin(a);
  let B = [[c, 0, -s], [0, 1, 0], [s, 0, c]];
  const h = (yaw + axis) * D2R, dw = [Math.sin(h), 0, Math.cos(h)];
  let k = cross(dw, [0, 1, 0]); const n = Math.hypot(...k); k = k.map((v) => v / n);
  B = B.map((v) => rodrigues(v, k, pitch * D2R));
  const v = rodrigues(dw, k, pitch * D2R);                     // the long axis, pitched
  B = B.map((w) => rodrigues(w, v, roll * D2R));
  return [...B[0], ...B[1], ...B[2]];
}
function poseOf(o) {
  if (!o.rot) return { yaw: o.yaw || 0, pitch: 0, roll: 0 };
  const b = basis(o), h = axisOf(o) * D2R;
  const v = [0, 1, 2].map((i) => Math.sin(h) * b.r[i] + Math.cos(h) * b.f[i]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, v[1]))) / D2R;
  const yaw = norm(Math.atan2(v[0], v[2]) / D2R - axisOf(o));
  const u0 = tilted(yaw, axisOf(o), pitch, 0).slice(3, 6);
  const roll = Math.atan2(dot(cross(u0, b.u), v), dot(u0, b.u)) / D2R;
  return { yaw, pitch: Math.abs(pitch) < 1e-4 ? 0 : pitch, roll: Math.abs(roll) < 1e-4 ? 0 : roll };
}
function norm(a) { a = ((a + 180) % 360 + 360) % 360 - 180; return Math.round(a * 1000) / 1000; }
function outlineLocal(o) {
  const it = S.byName.get(o.bp);
  if (it && it.poly) { const p = it.poly, out = []; for (let i = 0; i < p.length; i += 2) out.push([p[i], p[i + 1]]); return out; }
  const b = it ? it.box : [-5, 0, -5, 5, 5, 5];
  return [[b[0], b[2]], [b[3], b[2]], [b[3], b[5]], [b[0], b[5]]];
}
function footprint(o) {
  const b = basis(o);
  return outlineLocal(o).map(([lx, lz]) => [o.x + lx * b.r[0] + lz * b.f[0], o.z + lx * b.r[2] + lz * b.f[2]]);
}
// a road part's own triangles, placed: what the game draws (a curve, a junction), not its box
function meshPath(o) {
  const t = S.roadShapes && S.roadShapes.get(o.bp);
  if (!t) return null;
  const b = basis(o), path = new Path2D();
  for (let i = 0; i < t.length; i += 6) {
    for (let k = 0; k < 3; k++) {
      const lx = t[i + 2 * k], lz = t[i + 2 * k + 1], x = o.x + lx * b.r[0] + lz * b.f[0], z = o.z + lx * b.r[2] + lz * b.f[2];
      if (k) path.lineTo(x, z); else path.moveTo(x, z);
    }
    path.closePath();
  }
  return path;
}
// the catalog's picture of a road part, north up
function thumb(cv, it) {
  const t = S.roadShapes.get(it.name), c = cv.getContext("2d");
  if (!t) return;
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < t.length; i += 2) { x0 = Math.min(x0, t[i]); x1 = Math.max(x1, t[i]); z0 = Math.min(z0, t[i + 1]); z1 = Math.max(z1, t[i + 1]); }
  const sc = 60 / Math.max(x1 - x0, z1 - z0), ox = 36 - ((x0 + x1) / 2) * sc, oz = 36 + ((z0 + z1) / 2) * sc;
  c.fillStyle = it.kind === "intersection" ? "#E8A33D" : it.kind === "curve" ? "#67D2E2" : "#8CA9E6";
  c.beginPath();
  for (let i = 0; i < t.length; i += 6) {
    c.moveTo(ox + t[i] * sc, oz - t[i + 1] * sc); c.lineTo(ox + t[i + 2] * sc, oz - t[i + 3] * sc); c.lineTo(ox + t[i + 4] * sc, oz - t[i + 5] * sc); c.closePath();
  }
  c.fill();
}
function inPoly(x, z, P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, zi] = P[i], [xj, zj] = P[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function center(P) { let x = 0, z = 0; for (const p of P) { x += p[0]; z += p[1]; } return [x / P.length, z / P.length]; }

// ------------------------------------------------------------------ view
const canvas = $("map"), ctx = canvas.getContext("2d");
let W = 0, H = 0, DPR = 1;
function resize() {
  const r = canvas.getBoundingClientRect();
  DPR = window.devicePixelRatio || 1; W = r.width; H = r.height;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  draw();
}
function toWorld(px, py) { const v = S.view; return [(px - W / 2) / v.s + v.cx, -(py - H / 2) / v.s + v.cz]; }
function toScreen(x, z) { const v = S.view; return [(x - v.cx) * v.s + W / 2, -(z - v.cz) * v.s + H / 2]; }
function worldTransform() { const v = S.view; ctx.setTransform(DPR * v.s, 0, 0, -DPR * v.s, DPR * (W / 2 - v.cx * v.s), DPR * (H / 2 + v.cz * v.s)); }
function screenTransform() { ctx.setTransform(DPR, 0, 0, DPR, 0, 0); }
let pending = false;
function draw() { if (!pending) { pending = true; requestAnimationFrame(render); } }

// ------------------------------------------------------------------ map data
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
async function loadData() {
  const [catalog, ai, roads, objects, areas, parts] = await Promise.all(
    ["catalog", "ai_roads", "r18_roads", "r18_objects", "areas", "road_parts"].map((n) => getJSON(`/data/${n}.json`)));
  S.roadShapes = new Map(Object.entries(parts));   // a road part's triangles in its own frame (x, z)
  S.catalog = catalog; S.byName = new Map(catalog.map((i) => [i.name, i]));
  S.data = { ai, roads, objects, areas };
  S.areaBy = new Map(areas.map((a) => [a.area, a]));
  const aiOn = new Path2D(), aiOff = new Path2D();
  for (const l of ai) {
    const p = l.p, path = l.off ? aiOff : aiOn;
    path.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1]);
  }
  const rp = new Path2D(), t = roads.xz;
  for (let i = 0; i < t.length; i += 6) { rp.moveTo(t[i], t[i + 1]); rp.lineTo(t[i + 2], t[i + 3]); rp.lineTo(t[i + 4], t[i + 5]); rp.closePath(); }
  const op = new Path2D();
  for (const o of objects) {
    if (o.sx < 0.5 && o.sz < 0.5) continue;
    if (o.sx > 80 || o.sz > 80) continue;          // ground lots, effect volumes: they would hide the map
    const a = o.yaw * D2R, c = Math.cos(a), s = Math.sin(a), hx = o.sx / 2, hz = o.sz / 2;
    const pts = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([lx, lz]) => [o.x + lx * c + lz * s, o.z - lx * s + lz * c]);
    op.moveTo(...pts[0]); for (let i = 1; i < 4; i++) op.lineTo(...pts[i]); op.closePath();
  }
  S.paths = { aiOn, aiOff, roads: rp, objects: op };
  // where the heights come from: road triangles' middles, then the placed objects
  const n = t.length / 6, hx = new Float32Array(n), hz = new Float32Array(n);
  for (let i = 0; i < n; i++) { hx[i] = (t[6 * i] + t[6 * i + 2] + t[6 * i + 4]) / 3; hz[i] = (t[6 * i + 1] + t[6 * i + 3] + t[6 * i + 5]) / 3; }
  S.heights = { hx, hz, hy: roads.y };
  // the terrain (scripts/terrain.py): the relief under the map, the 8 m grid for quick heights - in the
  // background, so the project opens at once (8 MB)
  const img = new Image();
  img.onload = () => { S.relief = img; draw(); };
  img.src = "/api/relief";
  fetch("/api/terrain8").then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => { if (b) S.t8 = new Uint16Array(b); }).catch(() => {});
  for (const a of areas) {
    const wp = new Path2D(), ob = new Path2D();
    for (const w of a.walls) { const p = w.p; wp.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) wp.lineTo(p[i], p[i + 1]); }
    for (const w of a.oobShapes) { const p = w.p; ob.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) ob.lineTo(p[i], p[i + 1]); ob.closePath(); }
    a._walls = wp; a._oob = ob;
  }
}
// the terrain's height from the 8 m grid (bilinear); null outside it
function terrainAt(x, z) {
  const g = S.t8; if (!g) return null;
  const fx = (x + 8192) / 8, fz = (z + 8192) / 8, c = Math.floor(fx), r = Math.floor(fz);
  if (c < 0 || r < 0 || c >= 2047 || r >= 2047) return null;
  const i = r * 2048 + c, a = g[i], b = g[i + 1], d = g[i + 2048], e = g[i + 2049];
  if (!a || !b || !d || !e) return null;
  const tx = fx - c, tz = fz - r;
  return ((a * (1 - tx) + b * tx) * (1 - tz) + (d * (1 - tx) + e * tx) * tz) / 32;
}
function heightAt(x, z) {
  const t = terrainAt(x, z);
  if (t !== null) return { y: t, from: "terrain" };
  const h = S.heights;
  let best = 1e18, y = null;
  if (h) for (let i = 0; i < h.hx.length; i++) {
    const d = (h.hx[i] - x) ** 2 + (h.hz[i] - z) ** 2;
    if (d < best) { best = d; y = h.hy[i]; }
  }
  if (y !== null && best < 80 * 80) return { y, from: "road" };
  let bo = 1e18, oy = null;
  for (const o of S.data.objects || []) { const d = (o.x - x) ** 2 + (o.z - z) ** 2; if (d < bo) { bo = d; oy = o.y; } }
  if (oy !== null && bo < 150 * 150) return { y: oy, from: "object" };
  return { y: S.project ? S.project.ground || 0 : 0, from: "project" };
}

// ------------------------------------------------------------------ drawing
function render() {
  pending = false;
  screenTransform();
  ctx.fillStyle = "#0B1428"; ctx.fillRect(0, 0, W, H);
  const v = S.view, px = 1 / v.s;
  worldTransform();
  if (S.layers.relief && S.relief) {                // 2048 px at 8 m, north up: image (u, v) = world (-8192 + 8u, 8192 - 8v)
    ctx.save(); ctx.translate(-8192, 8192); ctx.scale(8, -8); ctx.imageSmoothingEnabled = v.s < 1;
    ctx.drawImage(S.relief, 0, 0); ctx.restore();
  }
  if (S.layers.grid) drawGrid(px);
  if (S.layers.ai && S.paths.aiOn) {
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(51,68,110,.75)"; ctx.lineWidth = Math.max(12, 2.2 * px); ctx.stroke(S.paths.aiOn);
    ctx.strokeStyle = "rgba(140,169,230,.55)"; ctx.lineWidth = Math.max(1.2 * px, 7); ctx.stroke(S.paths.aiOn);
    ctx.setLineDash([6 * px, 6 * px]); ctx.strokeStyle = "rgba(131,145,173,.35)"; ctx.lineWidth = 1.2 * px; ctx.stroke(S.paths.aiOff); ctx.setLineDash([]);
  }
  if (S.layers.roads && S.paths.roads && v.s > 0.08) { ctx.fillStyle = "#2A3A5E"; ctx.fill(S.paths.roads); }
  if (S.layers.objects && S.paths.objects && v.s > 0.12) {
    ctx.fillStyle = "rgba(90,106,146,.28)"; ctx.fill(S.paths.objects);
    ctx.strokeStyle = "rgba(131,145,173,.55)"; ctx.lineWidth = px; ctx.stroke(S.paths.objects);
  }
  drawAreas(px);
  drawProject(px);
  drawGhost(px);
  drawRoadPreview(px);
  screenTransform();
  if (S.drag && S.drag.kind === "box") {
    const d = S.drag; ctx.strokeStyle = "#9BE4EF"; ctx.setLineDash([4, 3]); ctx.lineWidth = 1;
    ctx.strokeRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0); ctx.setLineDash([]);
    ctx.fillStyle = "rgba(103,210,226,.08)"; ctx.fillRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
  }
  if (S.layers.labels) drawLabels();
  drawScale();
  hud();
}
function drawGrid(px) {
  const v = S.view, [x0, z1] = toWorld(0, 0), [x1, z0] = toWorld(W, H);
  const steps = [10, 50, 100, 500, 1000, 5000];
  const step = steps.find((s) => s * v.s > 60) || 5000;
  ctx.lineWidth = px; ctx.strokeStyle = "rgba(103,210,226,.06)";
  ctx.beginPath();
  for (let x = Math.floor(x0 / step) * step; x < x1; x += step) { ctx.moveTo(x, z0); ctx.lineTo(x, z1); }
  for (let z = Math.floor(z0 / step) * step; z < z1; z += step) { ctx.moveTo(x0, z); ctx.lineTo(x1, z); }
  ctx.stroke();
}
function drawAreas(px) {
  if (!S.data.areas || !S.project) return;
  const op = S.project.open || {}, walls = new Set(op.walls || []), oob = new Set(op.oob || []);
  for (const a of S.data.areas) {
    if (S.layers.oob && a.oobShapes.length) {
      ctx.lineWidth = 2 * px; ctx.setLineDash([10 * px, 6 * px]);
      ctx.strokeStyle = oob.has(a.area) ? "rgba(76,203,138,.85)" : "rgba(232,163,61,.8)";
      ctx.stroke(a._oob); ctx.setLineDash([]);
    }
    if (S.layers.walls && a.walls.length) {
      ctx.lineWidth = Math.max(2.5 * px, 0.8);
      ctx.strokeStyle = walls.has(a.area) ? "rgba(76,203,138,.9)" : "rgba(239,127,110,.95)";
      ctx.stroke(a._walls);
    }
  }
  if (S.hoverArea && S.hoverArea.box) {
    const b = S.hoverArea.box; ctx.strokeStyle = "rgba(103,210,226,.9)"; ctx.lineWidth = 2 * px;
    ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
  }
}
const COLORS = { building: ["#67D2E2", "#9BE4EF"], road: ["#3B5585", "#8CA9E6"], tree: ["#4CCB8A", "#8BE3B4"], prop: ["#E8A33D", "#F2C47A"] };
function colorOf(o) {
  const it = S.byName.get(o.bp);
  if (!it) return ["#5A6A92", "#A6B3CB"];
  if (it.status === "blocked") return ["#EF7F6E", "#F6ABA0"];
  if (it.status === "farview") return ["#B4A2F2", "#D3C8F8"];
  return COLORS[it.group] || COLORS.prop;
}
function drawProject(px) {
  if (!S.project) return;
  const objs = S.project.objects;
  // roads first, then the rest
  const order = objs.map((o, i) => i).sort((a, b) => (objs[a].layer === "roads" ? 0 : 1) - (objs[b].layer === "roads" ? 0 : 1));
  for (const i of order) {
    const o = objs[i], P = footprint(o), [fill, line] = colorOf(o), sel = S.sel.has(i);
    const mesh = meshPath(o);
    if (mesh) { ctx.globalAlpha = 0.9; ctx.fillStyle = fill; ctx.fill(mesh); ctx.globalAlpha = 1; }
    ctx.beginPath(); ctx.moveTo(...P[0]); for (let k = 1; k < P.length; k++) ctx.lineTo(...P[k]); ctx.closePath();
    if (!mesh) { ctx.globalAlpha = 0.72; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.lineWidth = (sel ? 2.5 : 1) * px; ctx.strokeStyle = sel ? "#ffffff" : mesh ? "rgba(140,169,230,.35)" : line; ctx.stroke();
    if (S.view.s > 0.6) {               // the front: a short tick from the middle along forward
      const b = basis(o), [cx, cz] = center(P), len = Math.min(6, 30 * px * 2);
      ctx.beginPath(); ctx.moveTo(cx, cz); ctx.lineTo(cx + b.f[0] * len, cz + b.f[2] * len);
      ctx.lineWidth = 1.5 * px; ctx.strokeStyle = sel ? "#fff" : "rgba(4,18,26,.6)"; ctx.stroke();
    }
  }
}
// ------------------------------------------------------------------ the road tool (02.12)
// Click points; the editor lays the chosen road part along the line, end to end, each fitted to the
// terrain. C draws curves: a click for the bend, a click for the end. The parts are rigid: a curve is
// made of straight parts turned a little at each joint, overlapping there (every second one 1 cm
// higher, so the overlap does not flicker).
function lift() { const v = parseFloat($("roadLift").value); return isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.1; }
function roadPiece() {
  const sel = S.placing && S.placing.group === "road" ? S.placing : null;
  return sel || S.byName.get("Levels/HP2/Roads/R18_SL4-Road-0beabc9e-d3a3-4895-a3ed-878acf0a9b1e-Part5");
}
function startDraw(curve) {
  if (!S.project) return;
  if (S.draw && S.draw.curve !== curve) { S.draw.curve = curve; S.draw.pendingCtrl = null; toolButtons(); draw(); return; }
  if (S.draw) { S.draw = null; toolButtons(); draw(); return; }
  S.draw = { nodes: [], ctrl: [], curve, pendingCtrl: null, piece: roadPiece() };
  S.placing = null; S.sel.clear(); renderCatalog(); refreshInspector(); toolButtons(); draw();
}
function toolButtons() {
  $("toolSelect").classList.toggle("on", !S.draw);
  $("toolRoad").classList.toggle("on", !!S.draw && !S.draw.curve);
  $("toolCurve").classList.toggle("on", !!S.draw && S.draw.curve);
}
// the free ends of the project's road parts: to start from or join to
function roadEnds() {
  const out = [];
  for (const o of S.project.objects) {
    if (o.layer !== "roads") continue;
    const it = S.byName.get(o.bp) || {}, L = (it.length || 100) / 2, a = ((o.yaw || 0) + (it.axis || 0)) * D2R;
    const [cx, cz] = center(footprint({ bp: o.bp, x: o.x, z: o.z, yaw: o.yaw || 0 }));
    out.push({ x: cx + Math.sin(a) * L, z: cz + Math.cos(a) * L, dir: a }, { x: cx - Math.sin(a) * L, z: cz - Math.cos(a) * L, dir: a + Math.PI });
  }
  return out;
}
function snapPoint(x, z) {
  let best = null, bd = 14 / Math.max(S.view.s, 0.2) + 6;
  for (const e of roadEnds()) { const d = Math.hypot(e.x - x, e.z - z); if (d < bd) { bd = d; best = e; } }
  if (best) return { x: best.x, z: best.z, end: best };
  const [sx, sz] = snapXZ(x, z);
  return { x: sx, z: sz };
}
// the cursor's point for the next node: with Shift the new segment turns in steps of 15 degrees
function nextPoint(wx, wz, shift) {
  const d = S.draw, n = d.nodes.length;
  let p = snapPoint(wx, wz);
  if (shift && n >= 1 && !p.end) {
    const a = d.nodes[n - 1], prev = n >= 2 ? Math.atan2(a.x - d.nodes[n - 2].x, a.z - d.nodes[n - 2].z) : 0;
    let ang = Math.atan2(wx - a.x, wz - a.z) - prev;
    ang = Math.round(ang / (15 * D2R)) * 15 * D2R + prev;
    const len = Math.hypot(wx - a.x, wz - a.z);
    p = { x: a.x + Math.sin(ang) * len, z: a.z + Math.cos(ang) * len };
  }
  return p;
}
function drawClick(wx, wz, e) {
  const d = S.draw, p = nextPoint(wx, wz, e.shiftKey);
  if (d.curve && d.nodes.length && !d.pendingCtrl) { d.pendingCtrl = { x: p.x, z: p.z }; draw(); return; }
  const last = d.nodes[d.nodes.length - 1];
  if (last && Math.hypot(last.x - p.x, last.z - p.z) < 1) { finishDraw(); return; }   // the same point again: done
  if (d.nodes.length) d.ctrl.push(d.pendingCtrl);
  d.nodes.push(p); d.pendingCtrl = null;
  if (p.end && d.nodes.length > 1) { finishDraw(); return; }                         // joined an existing road
  draw();
}
// the path as points every metre: straight lines, or quadratic curves through the bend points
function pathPoints(nodes, ctrl) {
  const pts = [];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i], b = nodes[i + 1], c = ctrl[i];
    const len = c ? Math.hypot(c.x - a.x, c.z - a.z) + Math.hypot(b.x - c.x, b.z - c.z) : Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len));
    for (let k = i ? 1 : 0; k <= n; k++) {
      const t = k / n;
      pts.push(c ? [(1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, (1 - t) ** 2 * a.z + 2 * (1 - t) * t * c.z + t * t * b.z]
                 : [a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t]);
    }
  }
  return pts;
}
// the parts along the path: n = ceil(length / part) of them, each on the chord of its share of the path
function layPieces(pts, it) {
  if (pts.length < 2 || !it) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1], L = it.length || 100;
  if (total < 1) return [];
  const n = Math.max(1, Math.ceil(total / L - 0.02)), share = total / n;
  const at = (s) => { let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; const t = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; };
  const out = [];
  let prevDir = null, maxTurn = 0;
  // the first part starts at the first point and the last ends at the last; the overlap goes to the joints
  const centreAt = (k) => (n === 1 ? total / 2 : L / 2 + (k * (total - L)) / (n - 1));
  for (let k = 0; k < n; k++) {
    const c = centreAt(k), p0 = at(Math.max(0, c - L / 2)), p1 = at(Math.min(total, c + L / 2));
    const mid = at(Math.min(total, Math.max(0, c)));
    const dir = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
    if (prevDir !== null) { let t = Math.abs(dir - prevDir) / D2R; if (t > 180) t = 360 - t; maxTurn = Math.max(maxTurn, t); }
    prevDir = dir;
    const yaw = norm(dir / D2R - (it.axis || 0));
    const o = { bp: it.name, x: 0, z: 0, y: 0, yaw, layer: "roads", _stagger: (k % 2) * 0.01 };
    const [lx, lz] = center(outlineLocal(o)), b = basis(o);
    o.x = r3(mid[0] - (lx * b.r[0] + lz * b.f[0])); o.z = r3(mid[1] - (lx * b.r[2] + lz * b.f[2]));
    const h = heightAt(mid[0], mid[1]);
    o.y = r3(h.y + lift() - (it.midY || 0) + o._stagger);
    out.push(o);
  }
  out.maxTurn = maxTurn; out.total = total; out.share = share;
  return out;
}
function currentPath(withCursor) {
  const d = S.draw, nodes = d.nodes.slice(), ctrl = d.ctrl.slice();
  if (withCursor && nodes.length && S.mouse.inside) {
    const p = nextPoint(S.mouse.wx, S.mouse.wz, S.shift);
    if (d.curve && !d.pendingCtrl) { nodes.push(p); ctrl.push(null); }
    else { nodes.push(p); ctrl.push(d.pendingCtrl); }
  }
  return { nodes, ctrl };
}
function drawRoadPreview(px) {
  if (!S.draw) return;
  const { nodes, ctrl } = currentPath(true), pts = pathPoints(nodes, ctrl), pieces = layPieces(pts, S.draw.piece);
  const bad = pieces.maxTurn > 20;
  for (const o of pieces) {
    const m = meshPath(o);
    ctx.fillStyle = bad ? "rgba(239,127,110,.55)" : "rgba(103,210,226,.5)";
    if (m) ctx.fill(m); else { const P = footprint(o); ctx.beginPath(); ctx.moveTo(...P[0]); P.slice(1).forEach((q) => ctx.lineTo(...q)); ctx.closePath(); ctx.fill(); }
  }
  if (pts.length > 1) {
    ctx.beginPath(); ctx.moveTo(...pts[0]); for (const q of pts) ctx.lineTo(...q);
    ctx.setLineDash([6 * px, 5 * px]); ctx.strokeStyle = "#9BE4EF"; ctx.lineWidth = 1.5 * px; ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.fillStyle = "#E6ECF5";
  for (const n of S.draw.nodes) { ctx.beginPath(); ctx.arc(n.x, n.z, 4 * px, 0, 2 * Math.PI); ctx.fill(); }
  if (S.draw.pendingCtrl) { ctx.fillStyle = "#E8A33D"; ctx.beginPath(); ctx.arc(S.draw.pendingCtrl.x, S.draw.pendingCtrl.z, 4 * px, 0, 2 * Math.PI); ctx.fill(); }
  if (S.mouse.inside) {
    const p = snapPoint(S.mouse.wx, S.mouse.wz);
    if (p.end) { ctx.strokeStyle = "#4CCB8A"; ctx.lineWidth = 2.5 * px; ctx.beginPath(); ctx.arc(p.x, p.z, 7 * px, 0, 2 * Math.PI); ctx.stroke(); }
  }
  S.draw.preview = pieces;
}
function drawHud() {
  const d = S.draw, pc = d.preview || [], name = d.piece ? short(d.piece.id) : "no road part";
  const what = d.curve ? (d.nodes.length && !d.pendingCtrl ? "click the bend" : "click the end") : "click the next point";
  const stat = pc.length ? ` · ${Math.round(pc.total)} m, ${pc.length} parts${pc.maxTurn > 0.5 ? `, ${pc.maxTurn.toFixed(0)}° a joint` : ""}${pc.maxTurn > 20 ? " - too sharp" : ""}` : "";
  return `${d.curve ? "curve" : "road"} (${name}): ${d.nodes.length ? what : "click the start"}${stat} · Enter ends, Esc cancels`;
}
function finishDraw() {
  const d = S.draw; if (!d) return;
  const pieces = layPieces(pathPoints(d.nodes, d.ctrl), d.piece);
  S.draw = null; toolButtons();
  if (!pieces.length) { draw(); return; }
  if (pieces.maxTurn > 20) toast(`Joints of ${pieces.maxTurn.toFixed(0)}°: rigid parts leave gaps there - draw a wider curve`, true);
  pushUndo();
  const start = S.project.objects.length;
  for (const o of pieces) S.project.objects.push(o);
  S.sel = new Set(pieces.map((o, k) => start + k));
  refreshAll();
  if ($("autoFit").checked) fitObjects(pieces, true).then(() => { for (const o of pieces) delete o._stagger; });
  else for (const o of pieces) delete o._stagger;
}
function drawGhost(px) {
  if (!S.placing || !S.mouse.inside) return;
  const [x, z] = snapXZ(S.mouse.wx, S.mouse.wz);
  const g = { bp: S.placing.name, x, z, yaw: S.ghostYaw };
  const P = footprint(g), mesh = meshPath(g);
  if (mesh) { ctx.fillStyle = "rgba(103,210,226,.45)"; ctx.fill(mesh); }
  ctx.beginPath(); ctx.moveTo(...P[0]); for (let k = 1; k < P.length; k++) ctx.lineTo(...P[k]); ctx.closePath();
  if (!mesh) { ctx.fillStyle = "rgba(103,210,226,.3)"; ctx.fill(); }
  ctx.setLineDash([5 * px, 4 * px]); ctx.strokeStyle = "#9BE4EF"; ctx.lineWidth = 1.5 * px; ctx.stroke(); ctx.setLineDash([]);
}
function drawLabels() {
  if (!S.project || S.view.s < 1.1) return;
  ctx.font = "11px Segoe UI, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  S.project.objects.forEach((o, i) => {
    if (o.layer === "roads") return;
    const it = S.byName.get(o.bp);
    if (it && it.group !== "building") return;
    if (it && Math.min(it.box[3] - it.box[0], it.box[5] - it.box[2]) * S.view.s < 34 && !S.sel.has(i)) return;
    const [cx, cz] = center(footprint(o)), [sx, sy] = toScreen(cx, cz);
    if (sx < -50 || sy < -20 || sx > W + 50 || sy > H + 20) return;
    const name = short(it ? it.id : o.bp.split("/").pop());
    ctx.fillStyle = S.sel.has(i) ? "#fff" : "#04121A"; ctx.fillText(name, sx, sy);
  });
}
function short(n) {
  return n.replace(/^(BLDN|BLDG|Bldg|MISC|TREE|VCL|BRDG)_/i, "").replace(/^R?\d\d[a-z]?_/i, "")
    .replace(/^(DH|LT|GD|WO|RR|LS|JA|ER\d\d|P\d\d)_/i, "").replace(/_(\d\d)$/, " $1").replace(/_/g, " ").slice(0, 28);
}
function drawScale() {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000], m = steps.find((s) => s * S.view.s > 80) || 5000;
  const len = m * S.view.s, x = W - len - 16, y = H - 18;
  ctx.strokeStyle = "#A6B3CB"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + len, y); ctx.lineTo(x + len, y - 5); ctx.stroke();
  ctx.fillStyle = "#A6B3CB"; ctx.font = "12px 'Share Tech Mono', Consolas, monospace"; ctx.textAlign = "center"; ctx.fillText(m >= 1000 ? `${m / 1000} km` : `${m} m`, x + len / 2, y - 9);
}
function hud() {
  $("hudPos").textContent = `x ${S.mouse.wx.toFixed(1)}  z ${S.mouse.wz.toFixed(1)}`;
  $("hudZoom").textContent = `${S.view.s >= 1 ? S.view.s.toFixed(1) : S.view.s.toFixed(2)} px/m`;
  $("hudMode").textContent = S.draw ? drawHud() : S.placing ? `placing: ${short(S.placing.id)} (Q/E turn, Esc stops)` : "";
}

// ------------------------------------------------------------------ project
function pushUndo() {
  S.undo.push(JSON.stringify({ objects: S.project.objects, open: S.project.open }));
  if (S.undo.length > 150) S.undo.shift();
  S.redo = [];
  setDirty(true);
}
function restore(snap) { const s = JSON.parse(snap); S.project.objects = s.objects; S.project.open = s.open; S.sel.clear(); refreshAll(); }
function undo() { if (!S.undo.length) return; S.redo.push(JSON.stringify({ objects: S.project.objects, open: S.project.open })); restore(S.undo.pop()); setDirty(true); }
function redo() { if (!S.redo.length) return; S.undo.push(JSON.stringify({ objects: S.project.objects, open: S.project.open })); restore(S.redo.pop()); setDirty(true); }
function setDirty(d) { S.dirty = d; $("dirty").hidden = !d; }

async function loadProjects(select) {
  const list = await getJSON("/api/projects");
  const sel = $("projectSelect"); sel.innerHTML = "";
  for (const p of list) { const o = document.createElement("option"); o.value = p.id; o.textContent = `${p.name} (${p.objects})`; sel.appendChild(o); }
  const add = document.createElement("option"); add.value = "__new"; add.textContent = "+ new project…"; sel.appendChild(add);
  const want = select || localStorage.getItem("tme.project") || (list[0] && list[0].id);
  if (want && list.some((p) => p.id === want)) { sel.value = want; await openProject(want); }
  else if (!list.length) await newProject();
}
async function openProject(id) {
  if (S.dirty && !confirm("Unsaved changes will be lost. Open another project?")) { $("projectSelect").value = S.projectId; return; }
  S.project = await getJSON(`/api/project/${id}`);
  S.project.open = Object.assign({ walls: [], oob: [], streaming: false, drivable: false }, S.project.open || {});
  S.project.objects = S.project.objects || [];
  for (const o of S.project.objects) if (o.rot && (o.pitch == null || o.roll == null)) { const p = poseOf(o); o.yaw = p.yaw; o.pitch = r3(p.pitch); o.roll = r3(p.roll); }
  S.projectId = id; localStorage.setItem("tme.project", id);
  S.sel.clear(); S.undo = []; S.redo = []; setDirty(false);
  $("projName").value = S.project.name || ""; $("projVersion").value = S.project.version || "0.1";
  $("projDesc").value = S.project.description || ""; $("extraLines").value = (S.project.extra || []).join("\n");
  $("optStreaming").checked = !!S.project.open.streaming; $("optDrivable").checked = !!S.project.open.drivable;
  fit(); refreshAll();
}
async function newProject() {
  const name = prompt("The new mod's name (e.g. TurboRivals Desert Town):", "TurboRivals New Map");
  if (!name) { $("projectSelect").value = S.projectId || ""; return; }
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "map";
  const p = {
    format: 1, name, version: "0.1", description: `${name}: made with TurboMapEditor.`, area: "r18_sl4",
    layers: { static: "levels/hp2/r18_sl4/layer2_r18_sl4_dz1_static", roads: "levels/hp2/r18_sl4/layer13_r18_sl4_streamedroadmesh" },
    ground: 281.7, open: { walls: [], oob: [], streaming: false, drivable: false }, hide: { meshes: [], collision: [] }, extra: [], objects: [],
  };
  await getJSON(`/api/project/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
  setDirty(false); await loadProjects(id);
}
function collect() {
  const p = S.project;
  p.name = $("projName").value.trim() || p.name; p.version = $("projVersion").value.trim() || p.version;
  p.description = $("projDesc").value; p.extra = $("extraLines").value.split("\n").map((l) => l.trim()).filter(Boolean);
  p.open.streaming = $("optStreaming").checked; p.open.drivable = $("optDrivable").checked;
  const out = JSON.parse(JSON.stringify(p));
  for (const o of out.objects) { if (!o.pitch && !o.roll) { delete o.pitch; delete o.roll; delete o.rot; } }
  return out;
}
async function save(quiet) {
  if (!S.project) return;
  await getJSON(`/api/project/${S.projectId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) });
  setDirty(false); if (!quiet) toast("Saved");
}

// ------------------------------------------------------------------ editing
function snapXZ(x, z) {
  if (!$("snapGrid").checked) return [x, z];
  const st = parseFloat($("snapStep").value) || 1;
  return [Math.round(x / st) * st, Math.round(z / st) * st];
}
function rotStep() { return $("snapRot").checked ? parseFloat($("rotStep").value) || 15 : 5; }
function place(x, z) {
  const it = S.placing;
  if (it.status === "blocked") { toast("This building crashes the game (data/blocklist.txt)", true); return; }
  pushUndo();
  [x, z] = snapXZ(x, z);
  const h = heightAt(x, z), road = it.group === "road";
  // a road part's middle 0.3 m over the ground (over the grass and stones); a building 0.1 m into it
  const y = road ? h.y + lift() - (it.midY || 0) : h.y - 0.1;
  const o = { bp: it.name, x: r3(x), y: r3(y), z: r3(z), yaw: norm(S.ghostYaw), layer: road ? "roads" : "static" };
  S.project.objects.push(o);
  S.sel = new Set([S.project.objects.length - 1]);
  refreshAll();
  if ($("autoFit").checked) fitObjects([o], true);
}
function r3(v) { return Math.round(v * 1000) / 1000; }
function selected() { return [...S.sel].map((i) => S.project.objects[i]); }
function rotateSel(delta) {
  if (S.placing) { S.ghostYaw = norm(S.ghostYaw + delta); draw(); return; }
  const objs = selected(); if (!objs.length) return;
  pushUndo();
  let cx = 0, cz = 0; for (const o of objs) { cx += o.x; cz += o.z; } cx /= objs.length; cz /= objs.length;
  const a = delta * D2R, c = Math.cos(a), s = Math.sin(a);
  for (const o of objs) {
    if (objs.length > 1) { const dx = o.x - cx, dz = o.z - cz; o.x = r3(cx + dx * c + dz * s); o.z = r3(cz - dx * s + dz * c); }
    setPose(o, (o.yaw || 0) + delta, o.pitch || 0, o.roll || 0);
  }
  refreshAll();
}
function moveSel(dx, dz) { const objs = selected(); if (!objs.length) return; pushUndo(); for (const o of objs) { o.x = r3(o.x + dx); o.z = r3(o.z + dz); } refreshAll(); }
function deleteSel() {
  if (!S.sel.size) return; pushUndo();
  S.project.objects = S.project.objects.filter((o, i) => !S.sel.has(i)); S.sel.clear(); refreshAll();
}
function duplicateSel() {
  const objs = selected(); if (!objs.length) return; pushUndo();
  const start = S.project.objects.length;
  for (const o of objs) { const c = JSON.parse(JSON.stringify(o)); c.x = r3(c.x + 8); c.z = r3(c.z - 8); S.project.objects.push(c); }
  S.sel = new Set(objs.map((o, k) => start + k)); refreshAll();
}
function groundSel() { const objs = selected(); if (objs.length) { pushUndo(); fitObjects(objs, false); } }
// Fit to terrain (02.12): the 2 m terrain under each object. A road part: its middle 0.3 m over the ground
// (over the grass and stones), pitched to the heights at its ends and rolled to those at its sides, less
// its own slope and bank (a sloped part is not tilted twice). A building: on the lowest ground under it.
async function fitObjects(objs, quiet) {
  const pts = [], jobs = [];
  for (const o of objs) {
    const it = S.byName.get(o.bp) || {}, flat = { bp: o.bp, x: o.x, z: o.z, yaw: o.yaw || 0 }, P = footprint(flat), [cx, cz] = center(P);
    if (o.layer === "roads") {
      const a = ((o.yaw || 0) + (it.axis || 0)) * D2R, d = [Math.sin(a), Math.cos(a)], sd = [Math.cos(a), -Math.sin(a)];
      const L = (it.length || 100) * 0.45, Wd = (it.width || 15) * 0.4;
      jobs.push({ o, it, road: true, at: pts.length, L, Wd, cx, cz });
      pts.push([cx, cz], [cx - d[0] * L, cz - d[1] * L], [cx + d[0] * L, cz + d[1] * L], [cx - sd[0] * Wd, cz - sd[1] * Wd], [cx + sd[0] * Wd, cz + sd[1] * Wd]);
    } else {
      jobs.push({ o, it, road: false, at: pts.length, n: P.length + 1 });
      pts.push([cx, cz], ...P);
    }
  }
  let h;
  try { h = (await getJSON("/api/heights", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pts) })).h; }
  catch (e) { toast("No terrain heights: run scripts\\terrain.py (" + e.message + ")", true); return; }
  let missed = 0;
  for (const j of jobs) {
    const o = j.o, it = j.it;
    if (j.road) {
      const [hc, h1, h2, s1, s2] = h.slice(j.at, j.at + 5);
      if ([hc, h1, h2, s1, s2].some((v) => v == null)) { missed++; continue; }
      const pitch = Math.atan2(h2 - h1, 2 * j.L) / D2R - (it.slope || 0), roll = Math.atan2(s2 - s1, 2 * j.Wd) / D2R - (it.bank || 0);
      setPose(o, o.yaw || 0, Math.abs(pitch) < 0.05 ? 0 : pitch, Math.abs(roll) < 0.05 ? 0 : roll);
      // the part's middle point (its outline's centre, at its mean height) lands 0.3 m over the terrain
      const b = basis(o), [lx, lz] = center(outlineLocal(o)), my = it.midY || 0;
      const off = [0, 1, 2].map((i) => lx * b.r[i] + my * b.u[i] + lz * b.f[i]);
      o.y = r3(hc + lift() - off[1] + (o._stagger || 0));
    } else {
      const v = h.slice(j.at, j.at + j.n).filter((x) => x != null);
      if (!v.length) { missed++; continue; }
      o.y = r3(Math.min(...v) - 0.1);
    }
  }
  refreshAll();
  if (!quiet) toast(missed ? `Fitted to the terrain; ${missed} had no terrain under them` : "Fitted to the terrain");
}
function hit(wx, wz) {
  const objs = S.project.objects;
  const order = objs.map((o, i) => i).sort((a, b) => (objs[b].layer === "roads" ? 0 : 1) - (objs[a].layer === "roads" ? 0 : 1));
  for (const i of order) if (inPoly(wx, wz, footprint(objs[i]))) return i;
  return -1;
}
function fit() {
  const objs = S.project ? S.project.objects : [];
  if (!objs.length) { S.view = { cx: -3700, cz: 2900, s: 0.6 }; draw(); return; }
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const o of objs) for (const [x, z] of footprint(o)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  S.view.cx = (x0 + x1) / 2; S.view.cz = (z0 + z1) / 2;
  S.view.s = Math.min((W || 800) / (x1 - x0 + 80), (H || 600) / (z1 - z0 + 80));
  draw();
}
function focusSel() {
  const objs = selected(); if (!objs.length) return fit();
  let x = 0, z = 0; for (const o of objs) { x += o.x; z += o.z; }
  S.view.cx = x / objs.length; S.view.cz = z / objs.length; S.view.s = Math.max(S.view.s, 2); draw();
}
function zoomAt(px, py, f) {
  const [wx, wz] = toWorld(px, py);
  S.view.s = Math.min(40, Math.max(0.01, S.view.s * f));
  S.view.cx = wx - (px - W / 2) / S.view.s; S.view.cz = wz + (py - H / 2) / S.view.s; draw();
}

// ------------------------------------------------------------------ mouse
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("mousedown", (e) => {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, [wx, wz] = toWorld(x, y);
  if (e.button === 2 || e.button === 1 || S.space) { S.drag = { kind: "pan", x, y, cx: S.view.cx, cz: S.view.cz }; canvas.classList.add("pan"); return; }
  if (e.button !== 0 || !S.project) return;
  if (S.draw) { drawClick(wx, wz, e); return; }
  if (S.placing) { place(wx, wz); return; }
  const i = hit(wx, wz);
  if (i >= 0) {
    if (e.shiftKey || e.ctrlKey) { S.sel.has(i) ? S.sel.delete(i) : S.sel.add(i); refreshInspector(); draw(); return; }
    if (!S.sel.has(i)) S.sel = new Set([i]);
    S.drag = { kind: "move", wx, wz, start: selected().map((o) => [o.x, o.z]), moved: false, lead: i };
    refreshInspector(); draw();
  } else {
    if (!e.shiftKey) S.sel.clear();
    S.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
    refreshInspector(); draw();
  }
});
window.addEventListener("mousemove", (e) => {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  S.mouse.x = x; S.mouse.y = y; [S.mouse.wx, S.mouse.wz] = toWorld(x, y);
  S.mouse.inside = x >= 0 && y >= 0 && x <= W && y <= H;
  const d = S.drag;
  if (d && d.kind === "pan") { S.view.cx = d.cx - (x - d.x) / S.view.s; S.view.cz = d.cz + (y - d.y) / S.view.s; }
  else if (d && d.kind === "move") {
    let dx = S.mouse.wx - d.wx, dz = S.mouse.wz - d.wz;
    if (!d.moved && Math.hypot(dx, dz) * S.view.s < 3) return;
    if (!d.moved) { pushUndo(); d.moved = true; }
    const objs = selected(), lead = S.project.objects[d.lead], li = objs.indexOf(lead);
    if (li >= 0 && $("snapGrid").checked) { const [sx, sz] = snapXZ(d.start[li][0] + dx, d.start[li][1] + dz); dx = sx - d.start[li][0]; dz = sz - d.start[li][1]; }
    objs.forEach((o, k) => { o.x = r3(d.start[k][0] + dx); o.z = r3(d.start[k][1] + dz); });
    refreshInspector();
  } else if (d && d.kind === "box") { d.x1 = x; d.y1 = y; }
  if (S.mouse.inside && !d) {
    const h = heightAt(S.mouse.wx, S.mouse.wz);
    $("hudY").textContent = h.from === "terrain" ? `ground ${h.y.toFixed(1)} m` : `y≈${h.y.toFixed(1)} (${h.from})`;
  }
  draw();
});
window.addEventListener("mouseup", () => {
  const d = S.drag; S.drag = null; canvas.classList.remove("pan");
  if (d && d.kind === "box" && S.project) {
    const [ax, az] = toWorld(Math.min(d.x0, d.x1), Math.max(d.y0, d.y1)), [bx, bz] = toWorld(Math.max(d.x0, d.x1), Math.min(d.y0, d.y1));
    if (Math.abs(d.x1 - d.x0) > 3 || Math.abs(d.y1 - d.y0) > 3) {
      S.project.objects.forEach((o, i) => { const [cx, cz] = center(footprint(o)); if (cx >= ax && cx <= bx && cz >= az && cz <= bz) S.sel.add(i); });
    }
    refreshInspector();
  }
  if (d && d.kind === "move" && d.moved) refreshStats();
  if (d && d.kind === "pan") renderAreas();
  draw();
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (e.shiftKey) { rotateSel(e.deltaY > 0 ? 1 : -1); return; }
  const r = canvas.getBoundingClientRect();
  zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY > 0 ? 1 / 1.2 : 1.2);
}, { passive: false });
canvas.addEventListener("mouseleave", () => { S.mouse.inside = false; draw(); });

// ------------------------------------------------------------------ keys
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if (typing) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === "z") { e.preventDefault(); undo(); }
  else if (e.ctrlKey && (k === "y" || (k === "z" && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (e.ctrlKey && k === "d") { e.preventDefault(); duplicateSel(); }
  else if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSel(); }
  else if (k === "escape") { if (S.draw) { S.draw = null; toolButtons(); draw(); return; } S.placing = null; S.sel.clear(); renderCatalog(); refreshInspector(); draw(); }
  else if (k === "r" && !e.ctrlKey) startDraw(false);
  else if (k === "c" && !e.ctrlKey) startDraw(true);
  else if (k === "enter" && S.draw) finishDraw();
  else if (k === "backspace" && S.draw) { e.preventDefault(); S.draw.nodes.pop(); S.draw.ctrl.pop(); S.draw.pendingCtrl = null; draw(); }
  else if (k === "q") rotateSel(e.shiftKey ? -1 : -rotStep());
  else if (k === "e") rotateSel(e.shiftKey ? 1 : rotStep());
  else if (k === "f") focusSel();
  else if (k === " ") { S.space = true; e.preventDefault(); }
  else if (k.startsWith("arrow")) {
    e.preventDefault(); const st = e.shiftKey ? 10 : 1;
    moveSel(k === "arrowleft" ? -st : k === "arrowright" ? st : 0, k === "arrowup" ? st : k === "arrowdown" ? -st : 0);
  }
});
window.addEventListener("keyup", (e) => { if (e.key === " ") S.space = false; if (e.key === "Shift") { S.shift = false; draw(); } });
window.addEventListener("keydown", (e) => { if (e.key === "Shift") { S.shift = true; draw(); } });
canvas.addEventListener("dblclick", (e) => { if (S.draw) { e.preventDefault(); finishDraw(); } });
window.addEventListener("beforeunload", (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ""; } });

// ------------------------------------------------------------------ panels
function size(it) { const b = it.box; return `${Math.round(b[3] - b[0])}×${Math.round(b[5] - b[2])} m`; }
function renderCatalog() {
  const q = $("catSearch").value.trim().toLowerCase(), far = $("catFarview").checked;
  const list = $("catList"); list.innerHTML = "";
  const items = S.catalog.filter((it) => it.group === S.group && (far || it.status !== "farview")
    && (!q || it.id.toLowerCase().includes(q) || it.name.toLowerCase().includes(q) || (it.region || "").toLowerCase() === q));
  for (const it of items.slice(0, 400)) {
    const el = document.createElement("div");
    el.className = "item" + (S.placing === it ? " on" : "");
    el.title = it.name;
    const badge = { farview: '<span class="badge farview">far-view</span>', blocked: '<span class="badge blocked">crash</span>',
      untested: '<span class="badge untested">test</span>' }[it.status] || "";
    el.innerHTML = `<canvas class="thumb" width="72" height="72"></canvas><span class="n"></span>${badge || `<span class="s">${size(it)}</span>`}<span class="r"></span>`;
    el.querySelector(".n").textContent = short(it.id);
    const road = it.group === "road";
    el.querySelector(".r").textContent = road
      ? `${it.kind} · ${it.region} · ${it.length} m${it.rise > 0.5 ? ` · rise ${it.rise} m` : ""}`
      : [it.region, it.zone].filter(Boolean).join(" · ") + (badge ? ` · ${size(it)}` : "");
    if (it.status === "untested") el.title += "\nFrom another R18 sublevel: brought into this one. Test it alone in the game first.";
    const th = el.querySelector(".thumb");
    if (road) thumb(th, it); else th.classList.add("none");
    el.onclick = () => { S.placing = S.placing === it ? null : it; S.sel.clear(); renderCatalog(); refreshInspector(); draw(); };
    list.appendChild(el);
  }
  if (!items.length) list.innerHTML = '<div class="muted">Nothing matches.</div>';
}
function renderAreas() {
  const q = $("areaSearch").value.trim().toLowerCase(), list = $("areaList"); list.innerHTML = "";
  const op = S.project ? S.project.open : { walls: [], oob: [] };
  // the areas nearest the view first: by the city they are R18's
  const dist = (a) => a.box ? Math.hypot((a.box[0] + a.box[2]) / 2 - S.view.cx, (a.box[1] + a.box[3]) / 2 - S.view.cz) : 1e9;
  const areas = (S.data.areas || []).filter((a) => (a.walls.length || (a.wallPhysics || []).length || (a.oobRules || []).length) && (!q || a.area.includes(q)))
    .sort((a, b) => dist(a) - dist(b));
  $("areaCount").textContent = `(${areas.length})`;
  for (const a of areas) {
    const row = document.createElement("div");
    const w = op.walls.includes(a.area), o = op.oob.includes(a.area);
    row.className = "arow" + (w || o ? " on" : "");
    row.innerHTML = `<span class="an"></span><input type="checkbox" data-k="walls"><input type="checkbox" data-k="oob">`;
    const name = row.querySelector(".an"); name.textContent = a.area;
    name.title = `walls: ${a.walls.length} outlines, ${(a.wallPhysics || []).length} colliders; out-of-bounds rules: ${(a.oobRules || []).length}`;
    name.onclick = () => { if (a.box) { S.view.cx = (a.box[0] + a.box[2]) / 2; S.view.cz = (a.box[1] + a.box[3]) / 2; S.view.s = Math.min(W / (a.box[2] - a.box[0] + 200), H / (a.box[3] - a.box[1] + 200)); } S.hoverArea = a; draw(); };
    const [cw, co] = row.querySelectorAll("input");
    cw.checked = w; co.checked = o; cw.disabled = !(a.wallPhysics || []).length && !a.walls.length; co.disabled = !(a.oobRules || []).length;
    for (const c of [cw, co]) c.onchange = () => {
      pushUndo(); const k = c.dataset.k, arr = S.project.open[k];
      if (c.checked) { if (!arr.includes(a.area)) arr.push(a.area); } else S.project.open[k] = arr.filter((x) => x !== a.area);
      renderAreas(); refreshStats(); draw();
    };
    row.onmouseenter = () => { S.hoverArea = a; draw(); };
    row.onmouseleave = () => { S.hoverArea = null; draw(); };
    list.appendChild(row);
  }
}
function renderLayerToggles() {
  const names = { relief: "terrain relief", ai: "AI roads (the whole county)", roads: "R18 road meshes", objects: "R18 objects", walls: "invisible walls", oob: "area bounds (out of bounds)", grid: "grid", labels: "building names" };
  const box = $("layerToggles"); box.innerHTML = "<h3>Show on the map</h3>";
  for (const k of Object.keys(names)) {
    const l = document.createElement("label"); l.className = "check";
    l.innerHTML = `<input type="checkbox"><span></span>`; l.querySelector("span").textContent = names[k];
    const c = l.querySelector("input"); c.checked = S.layers[k];
    c.onchange = () => { S.layers[k] = c.checked; localStorage.setItem("tme.layers", JSON.stringify(S.layers)); draw(); };
    box.appendChild(l);
  }
}
function refreshInspector() {
  const objs = selected(), one = objs.length === 1;
  $("inspEmpty").hidden = objs.length > 0; $("inspOne").hidden = !one; $("inspMany").hidden = objs.length < 2; $("inspActions").hidden = !objs.length;
  if (one) {
    const o = objs[0], it = S.byName.get(o.bp);
    $("inspName").textContent = it ? short(it.id) : o.bp.split("/").pop();
    $("inspPath").textContent = o.bp + (it && it.status === "farview" ? " — DZ2/DZ3: vanishes up close, its collision stays" : "")
      + (it && it.status === "untested" ? " — from another sublevel: test it alone" : "");
    for (const [id, v] of [["fX", o.x], ["fY", o.y], ["fZ", o.z], ["fYaw", o.yaw || 0], ["fPitch", o.pitch || 0], ["fRoll", o.roll || 0]])
      if (document.activeElement !== $(id)) $(id).value = (+v).toFixed(/Yaw|Pitch|Roll/.test(id) ? 1 : 2);
    $("fLayer").value = o.layer === "roads" ? "roads" : "static";
  }
  if (objs.length > 1) $("inspCount").textContent = objs.length;
}
function refreshStats() {
  if (!S.project) return;
  const objs = S.project.objects, kinds = new Set(objs.map((o) => o.bp));
  const roads = objs.filter((o) => o.layer === "roads").length;
  const far = objs.filter((o) => (S.byName.get(o.bp) || {}).status === "farview").length;
  const untested = objs.filter((o) => (S.byName.get(o.bp) || {}).status === "untested").length;
  const op = S.project.open, lb = S.project.lastBuild;
  const rows = [
    ["objects", objs.length], ["buildings and props", objs.length - roads], ["road pieces", roads],
    ["distinct kinds", kinds.size, kinds.size > 45 ? "warn" : ""],
    ["far-view (DZ2/DZ3)", far, far ? "warn" : ""],
    ["untested road parts", untested, untested ? "warn" : ""],
    ["sublevel", S.project.area || "—"],
    ["walls removed", (op.walls || []).length ? op.walls.join(", ") : "—"],
    ["OOB removed", (op.oob || []).length ? op.oob.join(", ") : "—"],
    ["streaming / surfaces", `${op.streaming ? "off" : "—"} / ${op.drivable ? "drivable" : "—"}`],
    ["last build", lb ? `v${lb.version}, ${lb.at}` : "—"],
  ];
  $("stats").innerHTML = rows.map(([k, v, c]) => `<span class="k">${k}</span><span class="v ${c || ""}"></span>`).join("");
  [...$("stats").querySelectorAll(".v")].forEach((el, i) => { el.textContent = rows[i][1]; });
}
function refreshAll() { refreshInspector(); refreshStats(); renderAreas(); draw(); }
function toast(msg, err) {
  const t = $("toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), err ? 6000 : 2600);
}

// inspector fields
function onField(id, fn) { $(id).addEventListener("change", () => { const objs = selected(); if (objs.length !== 1) return; pushUndo(); fn(objs[0], parseFloat($(id).value)); refreshAll(); }); }
onField("fX", (o, v) => { if (isFinite(v)) o.x = r3(v); });
onField("fY", (o, v) => { if (isFinite(v)) o.y = r3(v); });
onField("fZ", (o, v) => { if (isFinite(v)) o.z = r3(v); });
onField("fYaw", (o, v) => { if (isFinite(v)) setPose(o, v, o.pitch || 0, o.roll || 0); });
onField("fPitch", (o, v) => { if (isFinite(v)) setPose(o, o.yaw || 0, Math.max(-30, Math.min(30, v)), o.roll || 0); });
onField("fRoll", (o, v) => { if (isFinite(v)) setPose(o, o.yaw || 0, o.pitch || 0, Math.max(-30, Math.min(30, v))); });
$("fLayer").addEventListener("change", () => { const objs = selected(); if (objs.length !== 1) return; pushUndo(); objs[0].layer = $("fLayer").value; refreshAll(); });
$("bRotL").onclick = $("bRotLm").onclick = () => rotateSel(-rotStep());
$("bRotR").onclick = $("bRotRm").onclick = () => rotateSel(rotStep());
$("bGround").onclick = $("bGroundm").onclick = groundSel;
$("bDup").onclick = duplicateSel;
$("bDel").onclick = deleteSel;

// top bar
$("btnSave").onclick = () => save();
$("btnUndo").onclick = undo;
$("btnRedo").onclick = redo;
for (const id of ["projName", "projVersion", "projDesc", "extraLines", "optStreaming", "optDrivable"])
  $(id).addEventListener("input", () => { setDirty(true); refreshStats(); });
$("optStreaming").addEventListener("change", () => { S.project.open.streaming = $("optStreaming").checked; refreshStats(); });
$("optDrivable").addEventListener("change", () => { S.project.open.drivable = $("optDrivable").checked; refreshStats(); });
$("projectSelect").addEventListener("change", (e) => { if (e.target.value === "__new") newProject(); else openProject(e.target.value); });
$("zoomIn").onclick = () => zoomAt(W / 2, H / 2, 1.4);
$("zoomOut").onclick = () => zoomAt(W / 2, H / 2, 1 / 1.4);
$("zoomFit").onclick = fit;
$("toolSelect").onclick = () => { if (S.draw) { S.draw = null; toolButtons(); draw(); } };
$("toolRoad").onclick = () => startDraw(false);
$("toolCurve").onclick = () => startDraw(true);
document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "plan") showPlan();
  if (b.dataset.tab === "areas") renderAreas();
});
document.querySelectorAll("#catChips button").forEach((b) => b.onclick = () => {
  S.group = b.dataset.g; document.querySelectorAll("#catChips button").forEach((x) => x.classList.toggle("on", x === b)); renderCatalog();
});
$("catSearch").addEventListener("input", renderCatalog);
$("catFarview").addEventListener("change", renderCatalog);
$("areaSearch").addEventListener("input", renderAreas);
$("btnPlan").onclick = showPlan;
async function showPlan() {
  if (!S.project) return;
  if (S.dirty) await save(true);
  const p = await getJSON(`/api/plan/${S.projectId}`);
  $("planOut").textContent = p.lines.join("\n");
}

// build
$("btnBuild").onclick = async () => {
  if (!S.tool.ok) { toast(`RoadTool is not built yet: run tool\\build.ps1 (it makes ${S.tool.toolPath})`, true); return; }
  try {
    await save(true);
    await getJSON(`/api/build/${S.projectId}`, { method: "POST" });
    $("btnBuild").disabled = true; pollBuild();
  } catch (e) { toast(e.message, true); }
};
async function pollBuild() {
  const b = await getJSON("/api/build");
  const log = $("buildLog"); log.textContent = b.log.join("\n"); log.scrollTop = log.scrollHeight;
  const st = $("buildState");
  if (b.running) { st.textContent = "building…"; st.className = "chip run"; setTimeout(pollBuild, 1000); return; }
  $("btnBuild").disabled = false;
  if (b.error) { st.textContent = "failed"; st.className = "chip err"; toast("The build failed: " + b.error, true); return; }
  if (b.result) {
    st.textContent = `v${b.result.version} ready`; st.className = "chip ok";
    toast(`Done: ${b.result.file.split(/[\\/]/).pop()} is in Downloads. The next build will be v${b.result.next}`);
    const keepSel = new Set(S.sel), view = { ...S.view };
    S.dirty = false; await openProject(S.projectId); S.sel = keepSel; S.view = view; refreshAll();
  }
}

// ------------------------------------------------------------------ start
(async function start() {
  try { Object.assign(S.layers, JSON.parse(localStorage.getItem("tme.layers") || "{}")); } catch (e) { /* defaults */ }
  new ResizeObserver(resize).observe(canvas);
  resize();
  renderLayerToggles();
  const q = new URLSearchParams(location.search), tab = q.get("tab"), grp = q.get("group");
  if (tab) { const b = document.querySelector(`.tabs button[data-tab="${tab}"]`); if (b) b.click(); }
  if (grp) { const b = document.querySelector(`#catChips button[data-g="${grp}"]`); if (b) S.group = grp, document.querySelectorAll("#catChips button").forEach((x) => x.classList.toggle("on", x === b)); }
  try {
    await loadData();
    renderCatalog();
    S.tool = await getJSON("/api/status");
    S.tool.ok = S.tool.tool;
    await loadProjects();
    const b = await getJSON("/api/build");
    if (b.running) { $("btnBuild").disabled = true; pollBuild(); }
  } catch (e) { toast("Could not load the map data: " + e.message, true); }
})();
