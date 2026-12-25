// Flat procedural patterns: seeded points scattered in an outline, and the rounded cells
// between Voronoi (or honeycomb) ribs, as ordinary profiles. Pure functions of their
// arguments — "random" is a hash of the seed and a lattice cell, never Math.random — so
// they run in derive() and build() alike and give the same pattern on every machine.
//
// A hole is its cell with a fixed distance taken off every side, so the ribs have a set
// width by construction, not by sampling:
//   hole = open_r( cell ⊖ rib/2  ∩  outline ⊖ rim ),   open_r(S) = (S ⊖ r) ⊕ r.
// Eroding by the rounding radius too and growing back by it rounds every convex corner to
// exactly `round` and drops slivers a disc of that radius cannot enter, and what grows back
// never leaves the eroded set, so rib and rim still hold. That covers holes of different
// cells. An outline's hole or notch can pinch ONE cell into two pieces, or wrap it around a
// boss: those are held `rib` apart by choice instead (voronoiHoles, growRing).
import { contourIsCCW, liftProfile } from "./contour-corners.js";
import { offsetRegions } from "./contour-offset.js";
import { latticeHash } from "./implicit/noise.js";
import { reverseContour, tessellateContour } from "./profile.js";
import { pointInRing, ringArea } from "./shape2d-regions.js";

export const MAX_PATTERN_POINTS = 5000;
const OUTLINE_SEGS = 240;      // full-circle facets of a curved outline (0.01 mm at r = 100)
const JOIN_EPS = 1e-4;         // mm — ring vertices closer than this are one
const SMOOTH_COS = Math.cos((10 * Math.PI) / 180);   // a turn under 10° is a facet of a curve, not a corner

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const fail = (fn, msg) => { throw new Error(`${fn}: ${msg}`); };

// The outline as regions with outers counter-clockwise and holes clockwise.
function liftOutline(fn, outline) {
  if (outline && outline._shape2d)
    fail(fn, "outline must be a profile (a point list, a path contour or { outer, holes }), not a Shape2D — pass the profile the shape was made from");
  let regions;
  try { ({ regions } = liftProfile(outline)); }
  catch { fail(fn, "outline must be a point list, a path contour, { outer, holes } or a list of regions"); }
  return regions.map((rg) => ({
    outer: contourIsCCW(rg.outer) ? rg.outer : reverseContour(rg.outer),
    holes: rg.holes.map((h) => (contourIsCCW(h) ? reverseContour(h) : h)),
  }));
}

function cleanRing(ring) {
  const out = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > JOIN_EPS) out.push([p[0], p[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= JOIN_EPS) out.pop();
  return out;
}
const flatten = (regions) => regions.flatMap((rg) => [rg.outer, ...rg.holes])
  .map((c) => cleanRing(tessellateContour(c, OUTLINE_SEGS))).filter((r) => r.length >= 3);

function ringsBounds(rings) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) for (const [x, y] of r) {
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  return b;
}
const inRings = (p, rings) => rings.reduce((n, r) => n + (pointInRing(p, r) ? 1 : 0), 0) % 2 === 1;

// Outline rings with `d` mm taken off; [] when nothing that far inside is left.
function insetRings(regions, d) {
  if (!(d > 0)) return flatten(regions);
  try { return flatten(offsetRegions(regions, -d)); }
  catch (e) { if (/collapses the shape/.test(e.message)) return []; throw e; }
}

function scatterIn(fn, rings, { spacing, randomness = 0.8, seed = 1 }) {
  if (!isNum(spacing) || spacing <= 0) fail(fn, "spacing must be a number > 0 (mm between points)");
  if (!isNum(randomness) || randomness < 0 || randomness > 1) fail(fn, "randomness must be a number from 0 (honeycomb) to 1");
  if (!Number.isInteger(seed)) fail(fn, "seed must be an integer");
  if (rings.length === 0) return [];
  const [x0, y0, x1, y1] = ringsBounds(rings);
  const dy = spacing * Math.sqrt(3) / 2, reach = (randomness * spacing) / 2;
  const j0 = Math.floor((y0 - reach) / dy), j1 = Math.ceil((y1 + reach) / dy);
  const i0 = Math.floor((x0 - reach) / spacing) - 1, i1 = Math.ceil((x1 + reach) / spacing);
  // Counted over the bounding box, before anything is scattered: a tiny spacing must not hang.
  const count = (j1 - j0 + 1) * (i1 - i0 + 1);
  if (count > 4 * MAX_PATTERN_POINTS) fail(fn, `spacing ${spacing} mm puts about ${count} points on this outline (limit ${MAX_PATTERN_POINTS}) — raise spacing`);
  const out = [];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const a = 2 * Math.PI * latticeHash(i, j, 2 * seed), r = reach * Math.sqrt(latticeHash(i, j, 2 * seed + 1));
    const p = [(i + (j & 1) / 2) * spacing + r * Math.cos(a), j * dy + r * Math.sin(a)];
    if (inRings(p, rings)) out.push(p);
  }
  if (out.length > MAX_PATTERN_POINTS) fail(fn, `spacing ${spacing} mm puts ${out.length} points in this outline (limit ${MAX_PATTERN_POINTS}) — raise spacing`);
  return out;
}

/**
 * Points spread over an outline, about `spacing` mm apart: a triangular lattice through the
 * origin with each point moved up to `randomness · spacing / 2`. A point depends only on its
 * lattice cell and the seed, so a wider outline adds points and moves none.
 */
export function scatterPoints(outline, opts = {}) {
  return scatterIn("scatterPoints", flatten(liftOutline("scatterPoints", outline)), opts ?? {});
}

// The part of `rings` (even-odd area, outers CCW, holes CW) where nx·x + ny·y ≤ c. Rings are
// cut into runs on the kept side; each run's exit joins the next entry along the cut line,
// which is what keeps a concave outline in separate pieces instead of bridging them.
function clipHalfPlane(rings, nx, ny, c) {
  const side = (p) => nx * p[0] + ny * p[1] - c;
  // A vertex exactly on the line has no side. Move the line a nanometre until none is.
  for (let tries = 0; tries < 8 && rings.some((r) => r.some((p) => Math.abs(side(p)) < 1e-10)); tries++) c -= 1e-7 * (tries + 1);
  const kept = [], runs = [], cuts = [];
  for (const ring of rings) {
    const n = ring.length, s = ring.map(side);
    const first = s.findIndex((v, i) => v > 0 && s[(i + 1) % n] <= 0);
    if (first < 0) { if (s[0] <= 0) kept.push(ring); continue; }
    let run = null;
    for (let step = 0; step < n; step++) {
      const i = (first + step) % n, k = (i + 1) % n, a = ring[i], b = ring[k];
      if (s[i] > 0 !== s[k] > 0) {
        const t = s[i] / (s[i] - s[k]);
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const at = -ny * p[0] + nx * p[1];
        if (s[k] <= 0) { run = [p, b]; cuts.push({ at, run: runs.length, exit: false }); runs.push(run); }
        else { run.push(p); cuts.push({ at, run: runs.length - 1, exit: true }); }
      } else if (s[k] <= 0) run.push(b);
    }
  }
  cuts.sort((a, b) => a.at - b.at);
  const next = new Map();
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    const exit = cuts[i].exit ? cuts[i] : cuts[i + 1], entry = cuts[i].exit ? cuts[i + 1] : cuts[i];
    next.set(exit.run, entry.run);
  }
  const used = new Set();
  for (let r = 0; r < runs.length; r++) {
    if (used.has(r)) continue;
    const ring = [];
    for (let q = r; q !== undefined && !used.has(q); q = next.get(q)) { used.add(q); ring.push(...runs[q]); }
    kept.push(ring);
  }
  return kept.map(cleanRing).filter((r) => r.length >= 3);
}

// Each point's Voronoi neighbours, as { nx, ny, c } half-planes nx·x + ny·y ≤ c holding the
// cell. Points are bucketed on a grid and searched outward until no farther point can cut.
function voronoiSides(points, bounds) {
  const [x0, y0, x1, y1] = bounds, w = x1 - x0, h = y1 - y0;
  const cell = Math.max(Math.sqrt((w * h) / points.length), Math.max(w, h) / 200, 1e-6);
  const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
  const buckets = Array.from({ length: cols * rows }, () => []);
  const at = (v, lo, n) => Math.min(n - 1, Math.max(0, Math.floor((v - lo) / cell)));
  points.forEach((p, i) => buckets[at(p[1], y0, rows) * cols + at(p[0], x0, cols)].push(i));
  return points.map((p, i) => {
    let poly = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const sides = [], ci = at(p[0], x0, cols), cj = at(p[1], y0, rows);
    const reach = () => Math.max(...poly.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
    for (let ring = 0, far = reach(); ring <= Math.max(cols, rows) && (ring - 1) * cell <= 2 * far; ring++, far = reach()) {
      const near = [];
      for (let j = Math.max(0, cj - ring); j <= Math.min(rows - 1, cj + ring); j++)
        for (let k = Math.max(0, ci - ring); k <= Math.min(cols - 1, ci + ring); k++)
          if (Math.max(Math.abs(j - cj), Math.abs(k - ci)) === ring) near.push(...buckets[j * cols + k]);
      for (const m of near) {
        if (m === i) continue;
        const q = points[m], dx = q[0] - p[0], dy = q[1] - p[1], d = Math.hypot(dx, dy);
        const nx = dx / d, ny = dy / d, c = nx * (p[0] + q[0]) / 2 + ny * (p[1] + q[1]) / 2;
        if (!poly.some((v) => nx * v[0] + ny * v[1] > c)) continue;
        poly = clipHalfPlane([poly], nx, ny, c)[0] ?? poly;
        sides.push({ nx, ny, c });
      }
    }
    return sides;
  });
}

const erode = (sides, rings, d) => {
  let out = rings;
  for (const s of sides) { out = clipHalfPlane(out, s.nx, s.ny, s.c - d); if (out.length === 0) break; }
  return out;
};

const turn = (a, b, c) => {
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
  const l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return { sin: (ux * vy - uy * vx) / l, cos: (ux * vx + uy * vy) / l };
};

const asRegion = (ring) => [{ outer: { start: ring[0], segments: [...ring.slice(1), ring[0]].map((to) => ({ to })) }, holes: [] }];
const isWhole = (regions) => regions.length === 1 && regions[0].holes.length === 0;

function pointToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// The gap between two rings that do not cross.
function ringGap(a, b) {
  let d = Infinity;
  for (const [u, v] of [[a, b], [b, a]]) for (const p of u) for (let i = 0; i < v.length; i++) d = Math.min(d, pointToSegment(p, v[i], v[(i + 1) % v.length]));
  return d;
}

// A ring grown by `r`: a convex one directly (offset lines, an exact arc at each corner, a
// mitre across a curve's facets), a concave one through the offset engine. null when the
// hole would nearly close on itself, leaving solid material inside it held by a neck
// thinner than `rib` (found by growing it half a rib more: the loop then closes).
function growRing(ring, r, rib) {
  const n = ring.length, get = (i) => ring[(i + n) % n];
  const turns = ring.map((p, i) => turn(get(i - 1), p, get(i + 1)));
  const concave = turns.some((t) => t.sin < -1e-9);
  if (concave && !isWhole(offsetRegions(asRegion(ring), r + rib / 2))) return null;
  if (!(r > 0)) return asRegion(ring)[0].outer;
  if (concave) { const grown = offsetRegions(asRegion(ring), r); return isWhole(grown) ? grown[0].outer : null; }
  const normal = (i) => { const a = get(i), b = get(i + 1), l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[1] - a[1]) / l, (a[0] - b[0]) / l]; };
  const pts = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i], m = normal(i - 1), q = normal(i);
    const bx = m[0] + q[0], by = m[1] + q[1], bl = Math.hypot(bx, by);
    if (turns[i].cos > SMOOTH_COS) { const f = 2 * r / (bl * bl); pts.push({ to: [p[0] + bx * f, p[1] + by * f] }); continue; }
    pts.push({ to: [p[0] + m[0] * r, p[1] + m[1] * r] });
    // Bisector of the two normals; a turn of nearly 180° has none, so take the edge direction.
    const via = bl > 1e-6 ? [p[0] + (bx / bl) * r, p[1] + (by / bl) * r] : [p[0] - m[1] * r, p[1] + m[0] * r];
    pts.push({ to: [p[0] + q[0] * r, p[1] + q[1] * r], via });
  }
  // pts[0] is always a line's end: it is the start, and the last line returns to it.
  return { start: pts[0].to, segments: [...pts.slice(1), { to: pts[0].to }], arc: true };
}

function checkPoints(points) {
  if (!Array.isArray(points) || points.some((p) => !Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])))
    fail("voronoiHoles", "points must be a list of [x, y]");
  if (points.length > MAX_PATTERN_POINTS) fail("voronoiHoles", `${points.length} points (limit ${MAX_PATTERN_POINTS})`);
  const seen = new Set();                                     // two seeds in one spot have no line between them
  return points.filter(([x, y]) => { const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`; return !seen.has(key) && !!seen.add(key); });
}

/**
 * The holes of a Voronoi web: one rounded cell per point, `rib` mm of material between
 * neighbours and `rim` mm inside every edge of the outline, its own holes included.
 */
export function voronoiHoles(outline, opts = {}) {
  const fn = "voronoiHoles", o = opts ?? {}, { rib } = o;
  if (!isNum(rib) || rib <= 0) fail(fn, "rib must be a number > 0 (mm of material between holes)");
  const { rim = rib, round = rib / 2, minWidth = 2 * Math.max(rib, round) } = o;
  for (const [name, v] of Object.entries({ rim, round, minWidth })) if (!isNum(v) || v < 0) fail(fn, `${name} must be a number ≥ 0`);
  if (o.points !== undefined && o.spacing !== undefined) fail(fn, "give points or spacing, not both");
  const regions = liftOutline(fn, outline), full = flatten(regions);
  const points = o.points !== undefined ? checkPoints(o.points) : scatterIn(fn, full, o);
  const inner = insetRings(regions, rim + round);
  if (points.length === 0 || inner.length === 0) return [];
  const need = minWidth / 2, tests = need > round ? insetRings(regions, rim + need) : null;
  const b = ringsBounds([...full, points]), pad = Math.max(b[2] - b[0], b[3] - b[1], 1);
  const sides = voronoiSides(points, [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]);
  const holes = [];
  for (const s of sides) {
    const rings = erode(s, inner, rib / 2 + round);
    // A cell that closes around a hole of the outline would cut that hole's rim loose: it
    // stays solid.
    const outers = rings.filter((r) => ringArea(r) > 0), islands = rings.filter((r) => ringArea(r) < 0);
    const wide = tests && erode(s, tests, rib / 2 + need);
    const kept = [];
    for (const ring of outers.sort((p, q) => ringArea(q) - ringArea(p))) {      // the largest piece wins
      if (kept.some((other) => ringGap(ring, other) < rib + 2 * round)) continue;
      if (islands.some((h) => pointInRing(h[0], ring))) continue;
      if (wide && !wide.some((w) => pointInRing(w[0], ring))) continue;
      const hole = growRing(ring, round, rib);
      if (hole) { kept.push(ring); holes.push(hole); }
    }
  }
  return holes;
}
