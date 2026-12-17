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
  grab: null,
  space: false,
  undo: [],
  redo: [],
  historyRevision: 0,
  dirty: false,
  layers: { relief: true, ai: true, roads: true, objects: true, walls: true, oob: true, zones: false, grid: false, labels: true },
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
  // the road parts' exact end rows and centrelines (the curves' solver), and the streaming zones - in the
  // background: the map works without them, with the catalog's ends and no zones
  getJSON("/data/road_library.json").then((lib) => { S.lib = new Map(lib.parts.map((q) => [q.bp, q])); S.candCache = null; draw(); })
    .catch(() => toast("No road library: curves are laid of the picked part alone", true));
  getJSON("/data/stream_zones.json").then((z) => { S.zones = z.zones; refreshStats(); renderZone(); draw(); }).catch(() => {});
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
  drawZones(px);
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
  updatePreview();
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
// ------------------------------------------------------------------ new ground: the streaming zone (14.12)
// A sublevel's roads and buildings load only while the car is in a streaming zone that loads the
// sublevel, and the zones are 200-500 m corridors along the game's roads (docs/techniques.md, "Streaming
// zones"): to build past them, the project's zone - the one that loads its sublevel - is drawn bigger
// (RoadTool `zoneshape`), as a city builder buys the next tile. The Area tool (A) drags the outline's
// corners; a drag on an edge's middle adds a corner; a right click on one takes it out. A corner near
// another zone's corner snaps to it, so the new side can run along a neighbour's edge. RoadTool refuses an
// outline that leaves out part of the old one or enters another zone: the editor checks the same on the
// same 10 m grid, and lists the areas whose walls and bounds stand on the new ground.
function projectZone() {
  if (!S.zones || !S.project) return null;
  const sub = "levels/hp2/" + (S.project.area || "").toLowerCase();
  return S.zones.find((z) => z.sublevels.includes(sub)) || null;
}
function zoneOutline() {
  const z = projectZone();
  if (!z) return null;
  const g = S.project.zone;
  return g && g.zone === z.guid && g.outline?.length >= 3 ? g.outline : z.outline;
}
function bbox(P) {
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const [x, z] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return [x0, z0, x1, z1];
}
function polyArea(P) { let a = 0; for (let i = 0, j = P.length - 1; i < P.length; j = i++) a += P[j][0] * P[i][1] - P[i][0] * P[j][1]; return Math.abs(a) / 2; }
function crosses(P) {                                             // do two edges of the outline cross?
  const n = P.length, side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = P[i], b = P[(i + 1) % n], c = P[j], d = P[(j + 1) % n];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  }
  return false;
}
// what RoadTool will say about the outline, and which areas' walls and bounds stand on the new ground
function zoneCheck() {
  const z = projectZone();
  if (!z) return null;
  const P = zoneOutline(), key = JSON.stringify([P, S.project.open.walls, S.project.open.oob]);
  if (S.zoneCheck?.key === key) return S.zoneCheck;
  const old = z.outline, [x0, z0, x1, z1] = bbox(P.concat(old)), nb = bbox(P);
  const hit = (b, x, y) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  const others = S.zones.filter((o) => o !== z).map((o) => ({ id: o.id, P: o.outline, b: bbox(o.outline) }))
    .filter((o) => o.b[0] <= nb[2] && o.b[2] >= nb[0] && o.b[1] <= nb[3] && o.b[3] >= nb[1]);
  const bands = [];
  for (const a of S.data.areas || []) for (const w of a.oobShapes || []) {
    const Q = []; for (let i = 0; i < w.p.length; i += 2) Q.push([w.p[i], w.p[i + 1]]);
    const b = bbox(Q);
    if (b[0] <= nb[2] && b[2] >= nb[0] && b[1] <= nb[3] && b[3] >= nb[1]) bands.push({ area: a.area, P: Q, b });
  }
  let cells = 0, lost = 0, overlap = 0;
  const into = new Set(), bounds = new Set();
  for (let x = x0; x <= x1; x += 10) for (let y = z0; y <= z1; y += 10) {
    const inNew = inPoly(x, y, P), inOld = inPoly(x, y, old);
    if (inNew) cells++;
    if (!inNew && inOld) lost++;
    if (!inNew || inOld) continue;
    for (const o of others) if (hit(o.b, x, y) && inPoly(x, y, o.P)) { overlap++; into.add(o.id); break; }
    for (const w of bands) if (hit(w.b, x, y) && inPoly(x, y, w.P)) bounds.add(w.area);
  }
  // walls: an area's invisible wall with a point on the new ground
  const walls = new Set();
  for (const a of S.data.areas || []) for (const w of a.walls || []) {
    for (let i = 0; i < w.p.length; i += 2) if (inPoly(w.p[i], w.p[i + 1], P) && !inPoly(w.p[i], w.p[i + 1], old)) { walls.add(a.area); break; }
  }
  const open = S.project.open;
  S.zoneCheck = {
    key, zone: z, grown: P !== old, km2: cells / 1e4, oldKm2: polyArea(old) / 1e6, lost, overlap, into: [...into], crossing: crosses(P),
    bounds: [...bounds].filter((a) => !open.oob.includes(a) && (S.areaBy.get(a)?.oobRules || []).length),
    walls: [...walls].filter((a) => !open.walls.includes(a) && ((S.areaBy.get(a)?.wallPhysics || []).length || (S.areaBy.get(a)?.walls || []).length)),
  };
  return S.zoneCheck;
}
function zoneProblem(c) {
  if (!c) return "";
  if (c.crossing) return "its edges cross";
  if (c.lost) return `it leaves out ${c.lost * 100} m² of the game's zone`;
  if (c.overlap) return `it enters zone ${c.into.join(", ")} (${c.overlap * 100} m²)`;
  return "";
}
function drawZones(px) {
  if (!S.zones || !S.project) return;
  const z = projectZone(), show = S.layers.zones, P = zoneOutline();
  if (show) {
    ctx.lineWidth = 1.2 * px; ctx.strokeStyle = "rgba(180,162,242,.55)";
    for (const o of S.zones) if (o !== z) { ctx.beginPath(); o.outline.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke(); }
  }
  if (!z || !(show || S.zoneEdit || S.project.zone)) return;
  const bad = !!zoneProblem(zoneCheck());
  ctx.beginPath(); P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
  ctx.fillStyle = bad ? "rgba(239,127,110,.10)" : "rgba(103,210,226,.07)"; ctx.fill();
  ctx.lineWidth = 2 * px; ctx.strokeStyle = bad ? "#EF7F6E" : "#67D2E2"; ctx.stroke();
  if (P !== z.outline) {                                          // the game's own outline under it
    ctx.beginPath(); z.outline.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    ctx.setLineDash([6 * px, 5 * px]); ctx.lineWidth = 1.2 * px; ctx.strokeStyle = "rgba(155,228,239,.6)"; ctx.stroke(); ctx.setLineDash([]);
  }
  if (!S.zoneEdit) return;
  for (let i = 0; i < P.length; i++) {
    const [x, y] = P[i], [nx, ny] = P[(i + 1) % P.length];
    ctx.fillStyle = "rgba(155,228,239,.8)"; ctx.beginPath(); ctx.arc((x + nx) / 2, (y + ny) / 2, 3.5 * px, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = S.zoneEdit.index === i ? "#fff" : "#67D2E2"; ctx.fillRect(x - 5 * px, y - 5 * px, 10 * px, 10 * px);
    ctx.strokeStyle = "#04121A"; ctx.lineWidth = px; ctx.strokeRect(x - 5 * px, y - 5 * px, 10 * px, 10 * px);
  }
}
function toggleZoneEdit() {
  if (S.zoneEdit) return stopZoneEdit();
  if (!S.project) return;
  if (!projectZone()) { toast(S.zones ? `No streaming zone loads ${S.project.area}` : "The streaming zones are not loaded (data/editor/stream_zones.json)", true); return; }
  S.draw = null; S.placing = null; S.sel.clear();
  S.zoneEdit = { index: -1 };
  renderCatalog(); refreshInspector(); toolButtons(); renderZone(); draw();
}
function stopZoneEdit() { S.zoneEdit = null; toolButtons(); renderZone(); draw(); }
// the outline the project keeps: made from the game's on the first change
function editableOutline() {
  const z = projectZone();
  if (!S.project.zone || S.project.zone.zone !== z.guid) S.project.zone = { zone: z.guid, outline: z.outline.map(([x, y]) => [x, y]) };
  return S.project.zone.outline;
}
function zoneHandle(px, py) {
  const P = zoneOutline(), r = 9;
  for (let i = 0; i < P.length; i++) { const [sx, sy] = toScreen(...P[i]); if (Math.hypot(sx - px, sy - py) < r) return { corner: i }; }
  for (let i = 0; i < P.length; i++) {
    const [ax, ay] = toScreen(...P[i]), [bx, by] = toScreen(...P[(i + 1) % P.length]);
    if (Math.hypot((ax + bx) / 2 - px, (ay + by) / 2 - py) < r) return { edge: i };
  }
  return null;
}
function zoneGrab(px, py) {
  const h = zoneHandle(px, py);
  if (!h) return false;
  pushUndo();
  const P = editableOutline();
  if (h.edge != null) { const [a, b] = [P[h.edge], P[(h.edge + 1) % P.length]]; P.splice(h.edge + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); S.zoneEdit.index = h.edge + 1; }
  else S.zoneEdit.index = h.corner;
  draw();
  return true;
}
function zoneDrag(px, py) {
  const P = S.project.zone?.outline, i = S.zoneEdit?.index;
  if (!P || i == null || i < 0) return;
  let [x, y] = snapXZ(...toWorld(px, py));
  let best = 12;                                                    // onto another zone's corner, or the game's own
  for (const o of S.zones) for (const q of o.outline) {
    const [sx, sy] = toScreen(...q), d = Math.hypot(sx - px, sy - py);
    if (d < best) { best = d; [x, y] = q; }
  }
  P[i] = [r3(x), r3(y)];
  draw();
}
function zoneDrop() { if (S.zoneEdit) S.zoneEdit.index = -1; refreshStats(); renderZone(); draw(); }
function zoneRemove(px, py) {
  const h = zoneHandle(px, py);
  if (!h || h.corner == null) return false;
  if (zoneOutline().length <= 3) { toast("An outline keeps 3 corners at least", true); return true; }
  pushUndo();
  editableOutline().splice(h.corner, 1);
  refreshStats(); renderZone(); draw();
  return true;
}
function zoneHud() { return "area · drag a corner, drag an edge's dot for a new corner, right click takes one out · Esc: done"; }
function openZoneAreas() {
  const c = zoneCheck();
  if (!c || (!c.bounds.length && !c.walls.length)) return;
  pushUndo();
  for (const a of c.walls) if (!S.project.open.walls.includes(a)) S.project.open.walls.push(a);
  for (const a of c.bounds) if (!S.project.open.oob.includes(a)) S.project.open.oob.push(a);
  refreshAll(); renderZone();
  toast(`Opened: ${[...new Set([...c.walls, ...c.bounds])].join(", ")}`);
}
function renderZone() {
  const box = $("zoneStatus");
  if (!box) return;
  const z = projectZone(), c = zoneCheck();
  $("bZoneEdit").textContent = S.zoneEdit ? "Done (Esc)" : "Draw it bigger (A)";
  $("bZoneEdit").disabled = !z;
  $("bZoneReset").disabled = !S.project?.zone;
  if (!z || !c) { box.textContent = S.zones ? `No streaming zone loads ${S.project?.area || "the sublevel"}.` : "Loading the streaming zones…"; $("zoneOpen").hidden = true; return; }
  const problem = zoneProblem(c);
  box.textContent = (c.grown ? `Zone ${z.id}: ${c.km2.toFixed(2)} km², the game's ${c.oldKm2.toFixed(2)} km².` : `Zone ${z.id} loads ${S.project.area}: ${c.oldKm2.toFixed(2)} km², the game's outline.`)
    + (problem ? ` RoadTool will refuse it: ${problem}.` : c.grown ? " RoadTool will take it." : "");
  box.classList.toggle("warn", !!problem);
  const todo = [...new Set([...c.walls, ...c.bounds])];
  $("zoneOpen").hidden = !todo.length;
  $("zoneOpenText").textContent = todo.length ? `On the new ground still: ${c.walls.length ? `walls of ${c.walls.join(", ")}` : ""}${c.walls.length && c.bounds.length ? "; " : ""}${c.bounds.length ? `bounds of ${c.bounds.join(", ")}` : ""}.` : "";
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
// ------------------------------------------------------------------ the road tools (02.12, curves 14.12)
// A city builder's road tools, with the game's rigid road parts. Every click builds the stretch up to it
// at once and the next one starts where the last part ended, on its heading.
// - Road (R): the picked part (Part5 when none is), whole parts laid end to start along a straight line.
// - Curve (C): a click for the bend, one for the end. Going on from a road's end, the bend stays on the
//   road's heading (Alt frees it), so the curve leaves the road without a kink.
// - Freeform (V): every click the end of an arc that goes on from the road's end without a kink.
// Curve and Freeform lay the picked part's whole family - its curves and short straights too - chosen so
// that the chain follows the line (roadsolve.js): every joint exact in plan. The tightest R18 curve is
// R 117 m; a tighter line is followed as closely as the parts go (amber). A part's ends are its end rows
// (data/editor/road_library.json), so roads also join exactly where they meet.
// Right click or Enter: the next click starts a new road; Esc: back to Select.
function lift() { const v = parseFloat($("roadLift").value); return isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.1; }
function roadPiece() {
  const sel = S.placing && S.placing.group === "road" ? S.placing : null;
  return sel || S.byName.get("Levels/HP2/Roads/R18_SL4-Road-0beabc9e-d3a3-4895-a3ed-878acf0a9b1e-Part5");
}
const TOOL_NAMES = { road: "road", curve: "curve", free: "freeform" };
function startDraw(mode) {
  if (!S.project) return;
  if (S.zoneEdit) stopZoneEdit();
  if (S.draw && S.draw.mode !== mode) { S.draw.mode = mode; S.draw.bend = null; S.draw.cache = null; toolButtons(); draw(); return; }
  if (S.draw) { S.draw = null; toolButtons(); draw(); return; }
  S.draw = { start: null, dir: null, bend: null, mode, piece: roadPiece() };
  S.placing = null; S.sel.clear(); renderCatalog(); refreshInspector(); toolButtons(); draw();
}
function toolButtons() {
  $("toolSelect").classList.toggle("on", !S.draw && !S.zoneEdit);
  $("toolRoad").classList.toggle("on", S.draw?.mode === "road");
  $("toolCurve").classList.toggle("on", S.draw?.mode === "curve");
  $("toolFree").classList.toggle("on", S.draw?.mode === "free");
  $("toolZone").classList.toggle("on", !!S.zoneEdit);
}
// a part's two ends in its own frame, the first where the catalog has its start (the way its slope and
// pitch are measured): the library's end rows when known, else the catalog's
function localEnds(it) {
  const p = it && S.lib && S.lib.get(it.name), c = it && it.ends;
  if (p && p.start && p.end) {
    let s = p.start, e = p.end;
    if (c && Math.hypot(s[0] - c[0], s[2] - c[2]) > Math.hypot(e[0] - c[0], e[2] - c[2])) [s, e] = [e, s];
    return { s, e };
  }
  if (c) return { s: [c[0], c[1], c[2]], e: [c[3], c[4], c[5]] };
  const a = ((it && it.axis) || 0) * D2R, L = ((it && it.length) || 100) / 2;
  return { s: [-Math.sin(a) * L, 0, -Math.cos(a) * L], e: [Math.sin(a) * L, 0, Math.cos(a) * L] };
}
function partLength(it) { const { s, e } = localEnds(it); return Math.hypot(e[0] - s[0], e[2] - s[2]) || 100; }
// a point of a part's own frame in the world
function worldOf(o, q) { const b = basis(o), at = [o.x || 0, o.y || 0, o.z || 0]; return [0, 1, 2].map((i) => at[i] + q[0] * b.r[i] + q[1] * b.u[i] + q[2] * b.f[i]); }
// the project's road ends: where a new road can start or join, with the way on from there (a curve's own
// heading at its end, not its chord's)
function roadEnds() {
  const out = [];
  for (const o of S.project.objects) {
    const it = o.layer === "roads" && S.byName.get(o.bp);
    if (!it) continue;
    const p = S.lib && S.lib.get(o.bp);
    if (p && p.frameStart && p.frameEnd) {
      // the end frames in the world: the way on, and the pitch and bank a road going on starts with
      const b = basis(o), axis = (F, j) => [0, 1, 2].map((i) => F[3 * j] * b.r[i] + F[3 * j + 1] * b.u[i] + F[3 * j + 2] * b.f[i]);
      const ws = worldOf(o, p.start), we = worldOf(o, p.end);
      const fe = axis(p.frameEnd, 2), re = axis(p.frameEnd, 0), fs = axis(p.frameStart, 2), rs = axis(p.frameStart, 0);
      out.push({ x: we[0], y: we[1], z: we[2], dir: Math.atan2(fe[0], fe[2]), theta: Math.asin(fe[1]), bank: Math.asin(re[1]) },
        { x: ws[0], y: ws[1], z: ws[2], dir: Math.atan2(fs[0], fs[2]) + Math.PI, theta: -Math.asin(fs[1]), bank: -Math.asin(rs[1]) });
      continue;
    }
    const { s, e } = localEnds(it), ws = worldOf(o, s), we = worldOf(o, e), dir = Math.atan2(we[0] - ws[0], we[2] - ws[2]);
    out.push({ x: we[0], z: we[2], dir }, { x: ws[0], z: ws[2], dir: dir + Math.PI });
  }
  return out;
}
function snapPoint(x, z) {
  let best = null, bd = 16 / S.view.s;
  for (const e of roadEnds()) { const d = Math.hypot(e.x - x, e.z - z); if (d < bd) { bd = d; best = e; } }
  if (best) return { x: best.x, z: best.z, end: best };
  const [sx, sz] = snapXZ(x, z);
  return { x: sx, z: sz };
}
// the cursor's point: Shift turns the new stretch in 15-degree steps from the way the road goes
function aimPoint(wx, wz, shift) {
  const d = S.draw;
  let p = snapPoint(wx, wz);
  const from = d.bend || d.start;
  if (shift && from && !p.end) {
    const ref = d.bend ? Math.atan2(d.bend.x - d.start.x, d.bend.z - d.start.z) : (d.dir != null ? d.dir : 0);
    let ang = Math.atan2(wx - from.x, wz - from.z) - ref;
    ang = Math.round(ang / (15 * D2R)) * 15 * D2R + ref;
    const len = Math.hypot(wx - from.x, wz - from.z);
    p = { x: from.x + Math.sin(ang) * len, z: from.z + Math.cos(ang) * len };
  }
  return p;
}
// the curve's bend: on the road's heading when it goes on from a road (Alt: anywhere)
function bendPoint(p, alt) {
  const d = S.draw;
  if (d.dir == null || alt) return { x: p.x, z: p.z };
  const tx = Math.sin(d.dir), tz = Math.cos(d.dir), t = Math.max(10, (p.x - d.start.x) * tx + (p.z - d.start.z) * tz);
  return { x: d.start.x + tx * t, z: d.start.z + tz * t };
}
// the line the stretch follows, from the start (through the bend) to a point, a point every metre or two
function linePoints(to) {
  const d = S.draw, a = [d.start.x, d.start.z];
  if (d.mode === "curve" && d.bend) return RoadSolve.bezier(a, [d.bend.x, d.bend.z], to, 1);
  if (d.mode === "free" && d.dir != null) return RoadSolve.arc(a, d.dir, to, 1) || [a, to];
  const n = Math.max(1, Math.ceil(Math.hypot(to[0] - a[0], to[1] - a[1])));
  return Array.from({ length: n + 1 }, (_, k) => [a[0] + (to[0] - a[0]) * k / n, a[1] + (to[1] - a[1]) * k / n]);
}
// whole parts along the line: chords of the part's length, each from where the last ended; what is left
// over half a part gets one more, straight on toward the end
function chords(pts, L) {
  const out = [];
  let cur = pts[0], i = 1;
  for (;;) {
    let j = i;
    while (j < pts.length && Math.hypot(pts[j][0] - cur[0], pts[j][1] - cur[1]) < L) j++;
    if (j >= pts.length) break;
    const p = pts[j - 1], q = pts[j], dx = q[0] - p[0], dz = q[1] - p[1], fx = p[0] - cur[0], fz = p[1] - cur[1];
    const A = dx * dx + dz * dz, B = 2 * (fx * dx + fz * dz), C = fx * fx + fz * fz - L * L;
    const t = A > 0 ? Math.min(1, Math.max(0, (-B + Math.sqrt(Math.max(0, B * B - 4 * A * C))) / (2 * A))) : 0;
    const nxt = [p[0] + dx * t, p[1] + dz * t];
    out.push([cur, nxt]); cur = nxt; i = j;
  }
  const end = pts[pts.length - 1], rest = Math.hypot(end[0] - cur[0], end[1] - cur[1]);
  if (rest > L / 2 || !out.length) {
    const n = rest || 1, dx = (end[0] - cur[0]) / n, dz = (end[1] - cur[1]) / n;
    out.push([cur, [cur[0] + dx * L, cur[1] + dz * L]]);
  }
  return out;
}
// a part whose start lands on p0 and whose end points at p1
function pieceOn(it, p0, p1) {
  const { s, e } = localEnds(it);
  const want = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]) / D2R, own = Math.atan2(e[0] - s[0], e[2] - s[2]) / D2R;
  const o = { bp: it.name, x: 0, y: 0, z: 0, yaw: norm(want - own), layer: "roads" };
  const w = worldOf(o, s);
  o.x = r3(p0[0] - w[0]); o.z = r3(p0[1] - w[2]);
  o.y = r3(heightAt(p0[0], p0[1]).y + lift() - s[1]);
  return o;
}
// the Road tool's parts (and the curves' when no chain of the family follows the line): the picked part
// along chords, turned at the joints
function chordPieces(pts) {
  const d = S.draw;
  const ch = chords(pts, partLength(d.piece));
  const out = ch.map(([p0, p1]) => pieceOn(d.piece, p0, p1));
  let prev = d.dir, maxTurn = 0;
  for (const [p0, p1] of ch) {
    const a = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
    if (prev != null) { let t = Math.abs(a - prev) / D2R % 360; if (t > 180) t = 360 - t; maxTurn = Math.max(maxTurn, t); }
    prev = a;
  }
  out.maxTurn = maxTurn; out.meters = ch.length * partLength(d.piece);
  out.endPoint = ch.length ? ch[ch.length - 1][1] : null; out.endDir = prev;
  return out;
}
// the family's parts both ways round, for the solver; parts brought from another sublevel cost a little
function familyCandidates(piece) {
  const fam = S.lib && S.lib.get(piece.name)?.family;
  if (!fam || !window.RoadSolve) return null;
  S.candCache ??= new Map();
  if (!S.candCache.has(fam)) {
    const parts = S.catalog.filter((it) => it.group === "road" && it.kind !== "intersection" && S.lib.get(it.name)?.family === fam && it.status !== "blocked")
      .map((it) => ({ lib: S.lib.get(it.name), penalty: it.status === "ok" ? 0 : 2 }));
    S.candCache.set(fam, RoadSolve.candidates(parts));
  }
  return S.candCache.get(fam);
}
// Curve and Freeform: the chain of the family that follows the line in plan, then laid on the ground in 3D
// (RoadSolve.lay3d: each part's start frame on the last one's end frame, its pitch to the ground) - so they
// are not fitted to the terrain part by part afterwards, which would open the joints
function solvedPieces(pts) {
  const d = S.draw, cands = familyCandidates(d.piece);
  if (!cands || !cands.length) return null;
  const bank = d.start.bank || 0;
  const line = RoadSolve.path(pts), start = { x: d.start.x, z: d.start.z, psi: d.dir, bank: bank / D2R };
  const known = new Set(S.project.objects.map((o) => o.bp));
  let r = RoadSolve.solve(line, cands, start, { known }), loose = false;
  if (!r) { r = RoadSolve.solve(line, cands, start, { known, tol: 90 }); loose = !!r; }
  if (!r) return null;
  const y0 = d.start.y ?? heightAt(d.start.x, d.start.z).y + lift();
  const laid = RoadSolve.lay3d(r.pieces, { x: d.start.x, y: y0, z: d.start.z, psi: d.dir, theta: d.start.theta ?? null, bank },
    (x, z) => heightAt(x, z).y, { lift: lift() });
  const out = laid.parts.map((q) => {
    const o = { bp: q.bp, x: r3(q.T[0]), y: r3(q.T[1]), z: r3(q.T[2]), yaw: 0, layer: "roads", rot: q.R.map((v) => Math.round(v * 1e6) / 1e6) };
    const pose = poseOf(o);
    o.yaw = pose.yaw; o.pitch = r3(pose.pitch); o.roll = r3(pose.roll);
    return o;
  });
  const e = laid.end;
  Object.assign(out, { solved: true, loose: loose || r.maxDev > 8, maxDev: r.maxDev, tightest: r.tightest, maxTurn: 0, meters: r.meters,
    endPoint: [e.x, e.z], endDir: e.psi, end3: { y: e.y, theta: e.theta, bank: e.bank }, cut: laid.cut, fill: laid.fill });
  return out;
}
function segmentPieces(to) {
  const d = S.draw;
  if (!d.start || !d.piece) return [];
  const key = [d.mode, d.start.x, d.start.z, d.start.y, d.dir, d.bend?.x, d.bend?.z, to[0].toFixed(1), to[1].toFixed(1), d.piece.name, S.historyRevision, lift()].join();
  if (d.cache?.key === key) return d.cache.out;
  const pts = linePoints(to);
  const out = (d.mode !== "road" && solvedPieces(pts)) || chordPieces(pts);
  d.cache = { key, out };
  return out;
}
function drawClick(wx, wz, e) {
  const d = S.draw, p = aimPoint(wx, wz, e.shiftKey);
  if (!d.start) {
    d.start = p.end ? { x: p.x, z: p.z, y: p.end.y, theta: p.end.theta, bank: p.end.bank } : { x: p.x, z: p.z };
    d.dir = p.end ? p.end.dir : null; draw(); return;
  }
  if (d.mode === "curve" && !d.bend) { d.bend = bendPoint(p, e.altKey); draw(); return; }
  const pieces = segmentPieces([p.x, p.z]);
  if (!pieces.length) return;
  if (pieces.loose) toast(`Tighter than the game's parts go (R ${Math.round(pieces.tightest)} m here): the road leaves the line by up to ${pieces.maxDev.toFixed(0)} m`, true);
  else if (pieces.maxTurn > 20) toast(`${pieces.maxTurn.toFixed(0)}° at a joint: rigid parts leave a gap there - turn less at a time`, true);
  pushUndo();
  const first = S.project.objects.length;
  for (const o of pieces) S.project.objects.push(o);
  S.sel = new Set(pieces.map((o, k) => first + k));
  refreshAll();
  if ($("autoFit").checked && !pieces.solved) fitObjects(pieces, true);   // a solved chain lies on the ground already
  d.start = { x: pieces.endPoint[0], z: pieces.endPoint[1], ...pieces.end3 }; d.dir = pieces.endDir; d.bend = null;
  if (p.end) { d.start = null; d.dir = null; }                // joined a road: this one ends there
  draw();
}
function stopRoad() { if (S.draw) { S.draw.start = null; S.draw.dir = null; S.draw.bend = null; draw(); } }
function finishDraw() { stopRoad(); }
function dashed(pts, px, color, dash) {
  ctx.beginPath(); ctx.moveTo(...pts[0]); for (const q of pts) ctx.lineTo(...q);
  ctx.setLineDash(dash.map((v) => v * px)); ctx.strokeStyle = color; ctx.lineWidth = 1.5 * px; ctx.stroke(); ctx.setLineDash([]);
}
function drawRoadPreview(px) {
  const d = S.draw;
  if (!d) return;
  d.preview = null;
  if (S.mouse.inside) {
    const p = aimPoint(S.mouse.wx, S.mouse.wz, S.shift);
    if (p.end) { ctx.strokeStyle = "#4CCB8A"; ctx.lineWidth = 2.5 * px; ctx.beginPath(); ctx.arc(p.x, p.z, 8 * px, 0, 2 * Math.PI); ctx.stroke(); }
    if (d.start && !(d.mode === "curve" && !d.bend)) {
      const pieces = segmentPieces([p.x, p.z]);
      d.preview = pieces;
      const color = pieces.loose || pieces.cut >= 2 ? "rgba(232,163,61,.62)" : pieces.maxTurn > 20 ? "rgba(239,127,110,.6)" : "rgba(103,210,226,.55)";
      for (const o of pieces) {
        const m = meshPath(o);
        ctx.fillStyle = color;
        if (m) ctx.fill(m);
      }
      dashed(linePoints([p.x, p.z]), px, "#9BE4EF", [6, 5]);
    } else if (d.start) {
      // the curve's bend to come: on the road's heading when it goes on from one
      const b = bendPoint(p, S.alt);
      if (d.dir != null) dashed([[d.start.x, d.start.z], [d.start.x + Math.sin(d.dir) * 4000, d.start.z + Math.cos(d.dir) * 4000]], px, "rgba(232,163,61,.45)", [2, 6]);
      dashed([[d.start.x, d.start.z], [b.x, b.z]], px, "#E8A33D", [3, 4]);
      ctx.fillStyle = "#E8A33D"; ctx.beginPath(); ctx.arc(b.x, b.z, 3.5 * px, 0, 2 * Math.PI); ctx.fill();
    }
  }
  ctx.fillStyle = "#E6ECF5";
  if (d.start) {
    ctx.beginPath(); ctx.arc(d.start.x, d.start.z, 4 * px, 0, 2 * Math.PI); ctx.fill();
    if (d.dir != null) {                                         // the way the road goes on
      ctx.beginPath(); ctx.moveTo(d.start.x, d.start.z); ctx.lineTo(d.start.x + Math.sin(d.dir) * 18 * px, d.start.z + Math.cos(d.dir) * 18 * px);
      ctx.strokeStyle = "#E6ECF5"; ctx.lineWidth = 2 * px; ctx.stroke();
    }
  }
  if (d.bend) { ctx.fillStyle = "#E8A33D"; ctx.beginPath(); ctx.arc(d.bend.x, d.bend.z, 4 * px, 0, 2 * Math.PI); ctx.fill(); }
  // by the cursor: how many parts, how long, how sharp
  if (d.preview && d.preview.length && S.mouse.inside) {
    const pv = d.preview, n = `${pv.length} part${pv.length === 1 ? "" : "s"}`;
    const t = pv.solved
      ? `${n} · ${Math.round(pv.meters)} m${pv.tightest < 5000 ? ` · R ${Math.round(pv.tightest)} m` : ""}${pv.maxDev >= 3 ? ` · ${pv.maxDev.toFixed(0)} m off the line` : ""}`
        + `${pv.cut >= 2 ? ` · ${pv.cut.toFixed(0)} m into the ground` : ""}${pv.fill >= 4 ? ` · ${pv.fill.toFixed(0)} m over it` : ""}`
      : `${pv.length} × ${Math.round(partLength(d.piece))} m = ${Math.round(pv.meters)} m${pv.maxTurn > 0.5 ? ` · ${pv.maxTurn.toFixed(0)}°` : ""}`;
    ctx.save(); screenTransform();
    ctx.font = "12px 'Share Tech Mono', Consolas, monospace"; ctx.textAlign = "left"; ctx.textBaseline = "bottom";
    const w = ctx.measureText(t).width + 12;
    ctx.fillStyle = "rgba(7,12,26,.85)"; ctx.fillRect(S.mouse.x + 14, S.mouse.y - 30, w, 20);
    ctx.fillStyle = pv.loose || pv.cut >= 2 ? "#E8A33D" : pv.maxTurn > 20 ? "#EF7F6E" : "#E6ECF5"; ctx.fillText(t, S.mouse.x + 20, S.mouse.y - 14);
    ctx.restore();
  }
}
function drawHud() {
  const d = S.draw, name = d.piece ? short(d.piece.id) : "no road part";
  const what = !d.start ? "click where the road starts" : d.mode === "curve" && !d.bend ? (d.dir != null ? "click the bend (Alt: off the heading)" : "click the bend")
    : "click to build up to there";
  const parts = d.mode === "road" ? name : `${name} and its family`;
  return `${TOOL_NAMES[d.mode]} · ${parts} · ${what} · right click: new road · Esc: done`;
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
  $("hudMode").textContent = S.grab?.kind === "key"
    ? `Move ${S.grab.axis?.toUpperCase() || "XZ"} · Enter to place · Esc to cancel`
    : S.draw ? drawHud() : S.zoneEdit ? zoneHud() : S.placing ? `placing: ${short(S.placing.id)} (Q/E turn, Esc stops)` : "";
}

// ------------------------------------------------------------------ project
function pushUndo() {
  finishGrab(false);
  S.undo.push(snapshot());
  if (S.undo.length > 150) S.undo.shift();
  S.redo = [];
  S.historyRevision++;
  setDirty(true);
}
function restore(snap) {
  const s = JSON.parse(snap);
  S.project.objects = s.objects;
  S.project.open = s.open;
  if (s.zone) S.project.zone = s.zone; else delete S.project.zone;
  S.historyRevision++;
  S.sel.clear();
  refreshAll();
}
function snapshot() { return JSON.stringify({ objects: S.project.objects, open: S.project.open, zone: S.project.zone }); }
function undo() { finishGrab(false); if (!S.undo.length) return; S.redo.push(snapshot()); restore(S.undo.pop()); setDirty(true); }
function redo() { finishGrab(false); if (!S.redo.length) return; S.undo.push(snapshot()); restore(S.redo.pop()); setDirty(true); }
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
  finishGrab(false);
  if (S.dirty && !confirm("Unsaved changes will be lost. Open another project?")) { $("projectSelect").value = S.projectId; return; }
  S.project = await getJSON(`/api/project/${id}`);
  S.project.open = Object.assign({ walls: [], oob: [], streaming: false, drivable: false }, S.project.open || {});
  S.project.objects = S.project.objects || [];
  for (const o of S.project.objects) if (o.rot && (o.pitch == null || o.roll == null)) { const p = poseOf(o); o.yaw = p.yaw; o.pitch = r3(p.pitch); o.roll = r3(p.roll); }
  S.projectId = id; localStorage.setItem("tme.project", id);
  S.draw = null; S.zoneEdit = null; S.zoneCheck = null; toolButtons();
  S.sel.clear(); S.undo = []; S.redo = []; setDirty(false);
  $("projName").value = S.project.name || ""; $("projVersion").value = S.project.version || "0.1";
  $("projDesc").value = S.project.description || ""; $("extraLines").value = (S.project.extra || []).join("\n");
  $("optStreaming").checked = !!S.project.open.streaming; $("optDrivable").checked = !!S.project.open.drivable;
  $("optGround").checked = !!S.project.clearGrass;
  fit(); refreshAll(); renderZone();
}
async function newProject() {
  finishGrab(false);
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
  p.clearGrass = $("optGround").checked;
  const out = JSON.parse(JSON.stringify(p));
  for (const o of out.objects) { if (!o.pitch && !o.roll) { delete o.pitch; delete o.roll; delete o.rot; } }
  return out;
}
async function save(quiet) {
  finishGrab(true);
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
  // Use the road lift from View. Place a building 0.1 m into the ground.
  const y = road ? h.y + lift() - (it.midY || 0) : h.y - 0.1;
  const o = { bp: it.name, x: r3(x), y: r3(y), z: r3(z), yaw: norm(S.ghostYaw), layer: road ? "roads" : "static" };
  S.project.objects.push(o);
  S.sel = new Set([S.project.objects.length - 1]);
  refreshAll();
  if ($("autoFit").checked) fitObjects([o], true);
}
function r3(v) { return Math.round(v * 1000) / 1000; }
function selected() { return [...S.sel].map((i) => S.project.objects[i]); }

function pickObject(index, extend) {
  if (index < 0) {
    if (!extend) S.sel.clear();
  } else if (extend) {
    if (S.sel.has(index)) S.sel.delete(index);
    else S.sel.add(index);
  } else if (!S.sel.has(index)) {
    S.sel = new Set([index]);
  }
  refreshInspector();
  draw();
}

function beginGrab(kind, lead, from) {
  if (S.grab || !S.sel.size || S.draw || S.placing) return false;
  const objects = selected().map(o => ({ o, x: o.x, y: o.y, z: o.z }));
  const anchor = objects.find(({ o }) => o === S.project.objects[lead]) || objects[0];
  S.grab = { kind, from, objects, anchor, axis: null, delta: [0, 0, 0] };
  draw();
  return true;
}

function moveGrab(dx, dy, dz) {
  if (!S.grab) return;
  const { anchor, objects, axis } = S.grab;
  S.grab.delta = [dx, dy, dz];
  const [sx, sz] = snapXZ(anchor.x + dx, anchor.z + dz);
  const step = parseFloat($("snapStep").value) || 1;
  const shiftX = axis === "y" || axis === "z" || !dx ? 0 : sx - anchor.x;
  const shiftZ = axis === "y" || axis === "x" || !dz ? 0 : sz - anchor.z;
  const shiftY = axis === "y" ? ($("snapGrid").checked && dy ? Math.round(dy / step) * step : dy) : 0;
  for (const { o, x, y, z } of objects) {
    const nx = shiftX ? r3(x + shiftX) : x;
    const ny = shiftY ? r3(y + shiftY) : y;
    const nz = shiftZ ? r3(z + shiftZ) : z;
    if (nx !== o.x || ny !== o.y || nz !== o.z) pendingTerrainFit.delete(o);
    Object.assign(o, { x: nx, y: ny, z: nz });
  }
  refreshInspector();
  draw();
}

function finishGrab(commit, notifyPreview = true) {
  const grab = S.grab;
  if (!grab) return;
  S.grab = null;
  const after = grab.objects.map(({ o }) => [o.x, o.y, o.z]);
  const changed = grab.objects.some(({ x, y, z }, i) => x !== after[i][0] || y !== after[i][1] || z !== after[i][2]);
  grab.objects.forEach(({ o, x, y, z }) => Object.assign(o, { x, y, z }));
  if (commit && changed) {
    pushUndo();
    grab.objects.forEach(({ o }, i) => { [o.x, o.y, o.z] = after[i]; });
  }
  if (grab.from === "preview" && notifyPreview) previewFrame.contentWindow?.postMessage({ type: "mapsim-stop-grab" }, location.origin);
  refreshInspector();
  draw();
}

function toggleGrabAxis(key) {
  S.grab.axis = S.grab.axis === key ? null : key;
  moveGrab(...S.grab.delta);
}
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
function groundSel() {
  const objects = selected();
  if (objects.length) return fitObjects(objects, false);
}
const pendingTerrainFit = new WeakMap();
// Fit the road's start at the configured lift. Use its ends and sides for pitch
// and roll, with its built-in slope and bank subtracted. Fit buildings to the
// lowest sampled ground under them.
async function fitObjects(objs, quiet) {
  const project = S.project, revision = S.historyRevision, liftAtRequest = lift();
  const request = Symbol();
  const pts = [], jobs = [];
  for (const o of objs) {
    const it = S.byName.get(o.bp) || {}, flat = { bp: o.bp, x: o.x, z: o.z, yaw: o.yaw || 0 }, P = footprint(flat), [cx, cz] = center(P);
    const job = { o, before: JSON.stringify(o), at: pts.length };
    pendingTerrainFit.set(o, request);
    if (o.layer === "roads") {
      // its start stays where it is; its end and its sides tell the pitch and the roll
      const { s, e } = localEnds(it), ws = worldOf(o, s), we = worldOf(o, e);
      const dx = we[0] - ws[0], dz = we[2] - ws[2], hl = Math.hypot(dx, dz) || 1, rt = [dz / hl, -dx / hl];
      const mx = (ws[0] + we[0]) / 2, mz = (ws[2] + we[2]) / 2, Wd = (it.width || 15) * 0.4;
      jobs.push({ ...job, it, road: true, ws, hl, Wd });
      pts.push([ws[0], ws[2]], [we[0], we[2]], [mx - rt[0] * Wd, mz - rt[1] * Wd], [mx + rt[0] * Wd, mz + rt[1] * Wd]);
    } else {
      jobs.push({ ...job, road: false, n: P.length + 1 });
      pts.push([cx, cz], ...P);
    }
  }
  let h;
  try {
    h = (await getJSON("/api/heights", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pts) })).h;
    if (!Array.isArray(h)) throw new Error("The editor returned no terrain samples.");
  }
  catch (e) {
    if (project === S.project && jobs.some(job => pendingTerrainFit.get(job.o) === request)) {
      toast(`Could not fit to terrain. ${e.message}`, true);
    }
    return;
  }
  if (project !== S.project) return;
  const active = jobs.filter(job => pendingTerrainFit.get(job.o) === request);
  if (!active.length) return;
  const current = new Set(project.objects), updates = new Map();
  let missed = 0, changed = 0;
  for (const j of active) {
    const o = j.o, it = j.it;
    if (!current.has(o) || JSON.stringify(o) !== j.before) {
      changed++;
      continue;
    }
    const fitted = { ...o };
    if (j.road) {
      const [h1, h2, sl, sr] = h.slice(j.at, j.at + 4);
      if (![h1, h2, sl, sr].every(Number.isFinite)) { missed++; continue; }
      const pitch = Math.atan2(h2 - h1, j.hl) / D2R - (it.slope || 0), roll = Math.atan2(sr - sl, 2 * j.Wd) / D2R - (it.bank || 0);
      setPose(fitted, o.yaw || 0, Math.abs(pitch) < 0.02 ? 0 : pitch, Math.abs(roll) < 0.02 ? 0 : roll);
      // Keep the start anchored so the next piece can still join at the same point.
      const w = worldOf({ ...fitted, x: 0, y: 0, z: 0 }, localEnds(it).s);
      fitted.x = r3(j.ws[0] - w[0]); fitted.z = r3(j.ws[2] - w[2]); fitted.y = r3(h1 + liftAtRequest - w[1]);
    } else {
      const v = h.slice(j.at, j.at + j.n).filter(Number.isFinite);
      if (!v.length) { missed++; continue; }
      fitted.y = r3(Math.min(...v) - 0.1);
    }
    if (JSON.stringify(fitted) !== j.before) updates.set(o, fitted);
  }
  if (updates.size) {
    // Only an uninterrupted auto-fit belongs to the original placement action.
    if (!quiet || revision !== S.historyRevision || !S.dirty) pushUndo();
    project.objects = project.objects.map(o => updates.get(o) ?? o);
    refreshAll();
  }
  if (quiet) return;
  if (missed || changed) {
    const details = [];
    if (updates.size) details.push(`Fitted ${updates.size} of ${active.length} objects.`);
    if (missed) details.push(`No terrain heights for ${missed}.`);
    if (changed) details.push(`Skipped ${changed} changed placements.`);
    toast(details.join(" "), !updates.size);
  } else {
    toast(updates.size ? "Fitted to the terrain" : "Already fitted to the terrain");
  }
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
canvas.addEventListener("pointerdown", (e) => {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, [wx, wz] = toWorld(x, y);
  if (S.grab) { finishGrab(e.button === 0); return; }
  if (S.draw && e.button === 2) {
    if (S.draw.bend) S.draw.bend = null; else if (S.draw.start) stopRoad(); else { S.draw = null; toolButtons(); }
    draw(); return;
  }
  if (S.zoneEdit && e.button === 2 && zoneRemove(x, y)) return;
  if (e.button === 2 || e.button === 1 || S.space) { S.drag = { kind: "pan", x, y, cx: S.view.cx, cz: S.view.cz }; canvas.setPointerCapture(e.pointerId); canvas.classList.add("pan"); return; }
  if (e.button !== 0 || !S.project) return;
  if (S.draw) { drawClick(wx, wz, e); return; }
  if (S.zoneEdit) { if (zoneGrab(x, y)) { S.drag = { kind: "zone" }; canvas.setPointerCapture(e.pointerId); } return; }
  if (S.placing) { place(wx, wz); return; }
  const i = hit(wx, wz);
  if (i >= 0) {
    pickObject(i, e.shiftKey || e.ctrlKey);
    if (e.shiftKey || e.ctrlKey) return;
    if (beginGrab("drag", i, "map")) S.drag = { kind: "move", wx, wz, moved: false };
  } else {
    if (!e.shiftKey) S.sel.clear();
    S.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
    refreshInspector(); draw();
  }
  if (S.drag) canvas.setPointerCapture(e.pointerId);
});
window.addEventListener("pointermove", (e) => {
  const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  S.mouse.x = x; S.mouse.y = y; [S.mouse.wx, S.mouse.wz] = toWorld(x, y);
  S.mouse.inside = x >= 0 && y >= 0 && x <= W && y <= H;
  const d = S.drag;
  if (d && d.kind === "pan") { S.view.cx = d.cx - (x - d.x) / S.view.s; S.view.cz = d.cz + (y - d.y) / S.view.s; }
  else if (d?.kind === "zone") zoneDrag(x, y);
  else if (d?.kind === "move") {
    const dx = S.mouse.wx - d.wx, dz = S.mouse.wz - d.wz;
    if (!d.moved && Math.hypot(dx, dz) * S.view.s < 3) return;
    d.moved = true;
    moveGrab(dx, 0, dz);
  } else if (S.grab?.kind === "key" && S.grab.from === "map" && S.mouse.inside) {
    const start = S.grab.mouse ??= { ...S.mouse };
    moveGrab(S.mouse.wx - start.wx, (start.y - y) / S.view.s, S.mouse.wz - start.wz);
  } else if (d && d.kind === "box") { d.x1 = x; d.y1 = y; }
  if (S.mouse.inside && !d) {
    const h = heightAt(S.mouse.wx, S.mouse.wz);
    $("hudY").textContent = h.from === "terrain" ? `ground ${h.y.toFixed(1)} m` : `y≈${h.y.toFixed(1)} (${h.from})`;
  }
  draw();
});
canvas.addEventListener("pointerup", () => {
  const d = S.drag; S.drag = null; canvas.classList.remove("pan");
  if (d && d.kind === "box" && S.project) {
    const [ax, az] = toWorld(Math.min(d.x0, d.x1), Math.max(d.y0, d.y1)), [bx, bz] = toWorld(Math.max(d.x0, d.x1), Math.min(d.y0, d.y1));
    if (Math.abs(d.x1 - d.x0) > 3 || Math.abs(d.y1 - d.y0) > 3) {
      S.project.objects.forEach((o, i) => { const [cx, cz] = center(footprint(o)); if (cx >= ax && cx <= bx && cz >= az && cz <= bz) S.sel.add(i); });
    }
    refreshInspector();
  }
  if (d?.kind === "move" && S.grab?.from === "map") finishGrab(true);
  if (d && d.kind === "pan") renderAreas();
  if (d?.kind === "zone") zoneDrop();
  draw();
});
canvas.addEventListener("lostpointercapture", () => {
  if (S.drag?.kind === "zone") zoneDrop();
  S.drag = null;
  canvas.classList.remove("pan");
  if (S.grab?.from === "map" && S.grab.kind === "drag") finishGrab(false);
  draw();
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (S.grab) return;
  if (e.shiftKey) { rotateSel(e.deltaY > 0 ? 1 : -1); return; }
  const r = canvas.getBoundingClientRect();
  zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY > 0 ? 1 / 1.2 : 1.2);
}, { passive: false });
canvas.addEventListener("mouseleave", () => { S.mouse.inside = false; draw(); });

// ------------------------------------------------------------------ keys
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if (typing || e.target.getAttribute?.("role") === "separator") return;
  const k = e.key.toLowerCase();
  if (S.grab) {
    if (k === "escape" || k === "enter") finishGrab(k === "enter");
    else if (["x", "y", "z"].includes(k) && !e.ctrlKey && !e.metaKey && !e.repeat) toggleGrabAxis(k);
    e.preventDefault();
    return;
  }
  if (k === "g" && !e.ctrlKey && !e.metaKey && beginGrab("key", null, "map")) {
    if (S.mouse.inside) S.grab.mouse = { ...S.mouse };
    e.preventDefault();
    return;
  }
  if (S.draw) {
    const kk = e.key.toLowerCase();
    if (kk === "escape") { e.preventDefault(); S.draw = null; toolButtons(); draw(); return; }
    if (kk === "enter") { e.preventDefault(); stopRoad(); return; }
    if (kk === "backspace") { e.preventDefault(); if (S.draw.bend) S.draw.bend = null; else stopRoad(); draw(); return; }
  }
  if (S.zoneEdit && k === "escape") { e.preventDefault(); stopZoneEdit(); return; }
  if (e.ctrlKey && k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (e.ctrlKey && (k === "y" || (k === "z" && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (e.ctrlKey && k === "d") { e.preventDefault(); duplicateSel(); }
  else if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSel(); }
  else if (k === "escape") { if (S.draw) { S.draw = null; toolButtons(); draw(); return; } S.placing = null; S.sel.clear(); renderCatalog(); refreshInspector(); draw(); }
  else if (k === "r" && !e.ctrlKey) startDraw("road");
  else if (k === "c" && !e.ctrlKey) startDraw("curve");
  else if (k === "v" && !e.ctrlKey) startDraw("free");
  else if (k === "a" && !e.ctrlKey) toggleZoneEdit();

  else if (k === "q") rotateSel(e.shiftKey ? -1 : -rotStep());
  else if (k === "e") rotateSel(e.shiftKey ? 1 : rotStep());
  else if (k === "f") focusSel();
  else if (k === " ") { S.space = true; e.preventDefault(); }
  else if (k.startsWith("arrow")) {
    e.preventDefault(); const st = e.shiftKey ? 10 : 1;
    moveSel(k === "arrowleft" ? -st : k === "arrowright" ? st : 0, k === "arrowup" ? st : k === "arrowdown" ? -st : 0);
  }
});
window.addEventListener("keyup", (e) => { if (e.key === " ") S.space = false; if (e.key === "Shift") { S.shift = false; draw(); } if (e.key === "Alt") { S.alt = false; draw(); } });
window.addEventListener("keydown", (e) => {
  if (e.key === "Shift") { S.shift = true; draw(); }
  if (e.key === "Alt") { S.alt = true; e.preventDefault(); draw(); }    // the curve's bend off the road's heading (and no menu bar)
});
canvas.addEventListener("dblclick", (e) => { if (S.draw) { e.preventDefault(); finishDraw(); } });
document.addEventListener("pointerdown", event => {
  if (S.grab && event.target !== canvas) finishGrab(false);
});
window.addEventListener("blur", () => {
  S.space = false;
  S.shift = false;
  S.alt = false;
  if (S.grab?.from === "map") finishGrab(false);
});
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
      renderAreas(); refreshStats(); renderZone(); draw();
    };
    row.onmouseenter = () => { S.hoverArea = a; draw(); };
    row.onmouseleave = () => { S.hoverArea = null; draw(); };
    list.appendChild(row);
  }
}
function renderLayerToggles() {
  const names = { relief: "terrain relief", ai: "AI roads (the whole county)", roads: "R18 road meshes", objects: "R18 objects", walls: "invisible walls", oob: "area bounds (out of bounds)", zones: "streaming zones (all)", grid: "grid", labels: "building names" };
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
    ["streaming / surfaces", `${op.streaming ? "OFF (roads may vanish)" : "—"} / ${op.drivable ? "drivable" : "—"}`, op.streaming ? "warn" : ""],
    ["ground under roads", S.project.clearGrass ? "cleared (test)" : "—"],
    ...zoneRows(),
    ["last build", lb ? `v${lb.version}, ${lb.at}` : "—"],
  ];
  $("stats").innerHTML = rows.map(([k, v, c]) => `<span class="k">${k}</span><span class="v ${c || ""}"></span>`).join("");
  [...$("stats").querySelectorAll(".v")].forEach((el, i) => { el.textContent = rows[i][1]; });
}
// the streaming zone, and the objects no zone of the project's sublevel covers: they would not load
function zoneRows() {
  const c = zoneCheck();
  if (!c) return [];
  const P = zoneOutline(), outside = S.project.objects.filter((o) => !inPoly(o.x, o.z, P)).length;
  return [["streaming zone", c.grown ? `${c.zone.id} grown, ${c.km2.toFixed(2)} km²` : `${c.zone.id}, the game's`, zoneProblem(c) ? "warn" : ""],
    ["outside the zone", outside ? `${outside} (they would not load)` : "—", outside ? "warn" : ""]];
}
function refreshAll() { refreshInspector(); refreshStats(); renderAreas(); renderZone(); draw(); }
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
const previewFrame = $("previewFrame");
const previewPane = $("previewPane");
const previewState = $("previewState");
let previewReady = false;
let previewMapOpen = false;
let previewSnapshot = "";
let previewTimer;

function updatePreview() {
  if (previewPane.hidden || !previewReady) return;
  $("previewFocus").disabled = !previewMapOpen || S.sel.size !== 1;
  const objects = (S.project?.objects || []).map((o) => {
    const { r, u, f } = basis(o);
    return [o.bp, ...r, ...u, ...f, o.x, o.y, o.z];
  });
  const bounds = (S.project?.objects || []).map(o => S.byName.get(o.bp)?.box ?? [-5, 0, -5, 5, 5, 5]);
  const message = { type: "mapsim-project", project: S.projectId, revision: S.historyRevision, objects, bounds, selected: [...S.sel] };
  const snapshot = JSON.stringify(message);
  if (snapshot === previewSnapshot) return;
  previewSnapshot = snapshot;
  previewFrame.contentWindow.postMessage(message, location.origin);
}
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== previewFrame.contentWindow) return;
  if (e.data?.type === "mapsim-ready") {
    clearTimeout(previewTimer);
    previewReady = true;
    previewMapOpen = false;
    previewSnapshot = "";
    previewState.textContent = S.tool.previewMap ? "Loading the local map…" : "Open a .redview map below.";
    updatePreview();
  } else if (e.data?.type === "mapsim-error") {
    clearTimeout(previewTimer);
    previewState.textContent = e.data.graphics ? "This browser needs WebGL 2 for the 3D view."
      : "Could not open the map. Choose a .redview file below.";
  } else if (e.data?.type === "mapsim-count" && Number.isInteger(e.data.matched) && Number.isInteger(e.data.total)) {
    previewMapOpen = true;
    $("previewFocus").disabled = S.sel.size !== 1;
    const label = e.data.matched === e.data.total
      ? `${e.data.matched} project object${e.data.matched === 1 ? "" : "s"} previewed`
      : `${e.data.matched} of ${e.data.total} project objects have meshes in this map`;
    if (previewState.textContent !== label) previewState.textContent = label;
  } else if (!previewPane.hidden && S.project && e.data?.project === S.projectId) {
    const { type, revision, index, extend, kind, delta, key } = e.data;
    if (type === "mapsim-edit-start" && revision === S.historyRevision) {
      if (S.draw || S.placing || S.grab) {
        previewFrame.contentWindow.postMessage({ type: "mapsim-stop-grab" }, location.origin);
        return;
      }
      if (Number.isInteger(index) && index >= -1 && index < S.project.objects.length) pickObject(index, !!extend);
      if ((kind === "key" || (kind === "drag" && index >= 0 && !extend))
          && !beginGrab(kind, index, "preview")) {
        previewFrame.contentWindow.postMessage({ type: "mapsim-stop-grab" }, location.origin);
      }
    } else if (S.grab?.from === "preview") {
      if (type === "mapsim-move" && Array.isArray(delta) && delta.length === 3
          && delta.every(v => Number.isFinite(v) && Math.abs(v) <= 16384)) moveGrab(...delta);
      if (type === "mapsim-grab-axis" && ["x", "y", "z"].includes(key)) toggleGrabAxis(key);
      if (type === "mapsim-edit-end") finishGrab(e.data.commit === true, false);
    } else if (type === "mapsim-history" && revision === S.historyRevision) {
      if (e.data.redo === true) redo();
      else undo();
    } else if (type === "mapsim-edit-start") {
      previewFrame.contentWindow.postMessage({ type: "mapsim-stop-grab" }, location.origin);
    }
  }
});
$("previewFocus").onclick = () => {
  const [object] = selected();
  if (object) previewFrame.contentWindow.postMessage({ type: "mapsim-focus", position: [object.x, object.y, object.z] }, location.origin);
};
function showPreview(open) {
  if (!open && S.grab?.from === "preview") finishGrab(false);
  previewPane.hidden = $("splitPreview").hidden = !open;
  previewPane.parentElement.classList.toggle("preview-open", open);
  $("btnPreview").setAttribute("aria-expanded", String(open));
  if (open && !previewFrame.hasAttribute("src")) {
    previewFrame.src = "/redview/world.html#mapsim=1" + (S.tool.previewMap ? "&local=1" : "");
    previewTimer = setTimeout(() => {
      previewState.textContent = "The 3D view could not start. Reload the editor to try again.";
    }, 5000);
  }
  updatePreview();
}
$("btnPreview").onclick = () => {
  showPreview(previewPane.hidden);
  localStorage.setItem("tme.preview", String(!previewPane.hidden));
};
$("btnSave").onclick = () => save();
$("btnUndo").onclick = undo;
$("btnRedo").onclick = redo;
for (const id of ["projName", "projVersion", "projDesc", "extraLines", "optStreaming", "optDrivable", "optGround"])
  $(id).addEventListener("input", () => { setDirty(true); refreshStats(); });
$("optStreaming").addEventListener("change", () => {
  // (03.12: "all the roads vanished") the game's streaming control loads the sublevels; without it they may not load
  if ($("optStreaming").checked && !confirm("Turning map streaming off can stop the map's sublevels loading: roads and buildings vanish (it did in TestVideo 2.7). Only for exploring past the bounds. Turn it off anyway?")) $("optStreaming").checked = false;
  S.project.open.streaming = $("optStreaming").checked; refreshStats();
});
$("optDrivable").addEventListener("change", () => { S.project.open.drivable = $("optDrivable").checked; refreshStats(); });
$("optGround").addEventListener("change", () => { S.project.clearGrass = $("optGround").checked; refreshStats(); });
$("projectSelect").addEventListener("change", (e) => { if (e.target.value === "__new") newProject(); else openProject(e.target.value); });
$("zoomIn").onclick = () => zoomAt(W / 2, H / 2, 1.4);
$("zoomOut").onclick = () => zoomAt(W / 2, H / 2, 1 / 1.4);
$("zoomFit").onclick = fit;
document.addEventListener("click", (e) => { const b = e.target.closest && e.target.closest("button"); if (b) b.blur(); });
$("toolSelect").onclick = () => { if (S.zoneEdit) stopZoneEdit(); if (S.draw) { S.draw = null; toolButtons(); draw(); } };
$("toolRoad").onclick = () => startDraw("road");
$("toolCurve").onclick = () => startDraw("curve");
$("toolFree").onclick = () => startDraw("free");
$("toolZone").onclick = toggleZoneEdit;
$("bZoneEdit").onclick = toggleZoneEdit;
$("bZoneReset").onclick = () => { if (!S.project?.zone) return; pushUndo(); delete S.project.zone; refreshAll(); renderZone(); };
$("bZoneOpen").onclick = openZoneAreas;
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
    $("buildDetails").open = true;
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
    toast(`Built ${b.result.file.split(/[\\/]/).pop()}. See the build log for its location. Next version: v${b.result.next}.`);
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
    await loadProjects(q.get("project") || undefined);     // ?project=<id> opens that one
    const previewPreference = localStorage.getItem("tme.preview");
    if (previewPreference === "true" || (previewPreference !== "false" && S.tool.previewMap)) showPreview(true);
    const b = await getJSON("/api/build");
    if (b.running) {
      $("buildDetails").open = true;
      $("btnBuild").disabled = true;
      pollBuild();
    }
  } catch (e) { toast("Could not load the map data: " + e.message, true); }
})();
