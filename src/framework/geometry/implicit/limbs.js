// src/framework/geometry/implicit/limbs.js
// Two lowerings that need no primitive of their own (ir.js calls both):
//  - a SMOOTH tube: the path curved through its points and cut into short capsules, each
//    joined to the run before it by a narrow blend, so the field has no crease on the
//    inside of a bend;
//  - a FLAT capsule: a tapered capsule outline of constant thickness with a fully rounded
//    rim, written as an exact distance in the expr language.
import { smin2 } from "./expr-lower.js";

// A segment is about STEP × the local radius long, and a join's blend width is
// 2·L²/r (L the segment length), so only a segment's nearest neighbours fall inside
// a blend: the blends then lower the field by nearly the same amount all along the tube,
// which `settle` reads and takes off each radius. A tube too long for MAX_SEGMENTS at
// that step gets longer segments, and its blends stop at MAX_BLEND × the radius.
const STEP = 0.5;
const MAX_BLEND = 0.5;
const MAX_SEGMENTS = 96;
const MAX_DENSE = 512;     // spline samples per span, before the walk
const MIN_RADIUS = 0.25;   // a segment keeps at least this share of its stated radius
const SETTLE_PASSES = 24;
const SETTLE_TOLERANCE = 2e-4;   // of the radius

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const catmull = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);

/** The path and radii sampled finely (a quarter of a segment apart): a Catmull-Rom curve through the points. */
function densePath(points, radii) {
  const n = points.length;
  // Past each end, the mirror image of the neighbour: the curve leaves along the end segment.
  const P = (i) => (i < 0 ? points[0].map((v, c) => 2 * v - points[1][c]) : i >= n ? points[n - 1].map((v, c) => 2 * v - points[n - 2][c]) : points[i]);
  const R = (i) => (i < 0 ? 2 * radii[0] - radii[1] : i >= n ? 2 * radii[n - 1] - radii[n - 2] : radii[i]);
  const out = [];
  for (let i = 0; i + 1 < n; i++) {
    const lo = Math.min(radii[i], radii[i + 1]), hi = Math.max(radii[i], radii[i + 1]);
    const dense = Math.max(4, Math.min(MAX_DENSE, Math.ceil(dist(points[i], points[i + 1]) / (STEP * lo / 4))));
    for (let j = 0; j < dense; j++) {
      const t = j / dense;
      out.push({ p: [0, 1, 2].map((c) => catmull(P(i - 1)[c], P(i)[c], P(i + 1)[c], P(i + 2)[c], t)),
        // A radius never leaves the range of its span's two ends, so a taper has no bulge.
        r: Math.min(hi, Math.max(lo, catmull(R(i - 1), R(i), R(i + 1), R(i + 2), t))) });
    }
  }
  out.push({ p: points[n - 1].slice(), r: radii[n - 1] });
  return out;
}

/** Walks the dense path, keeping a sample each time the path has run `step` × its radius. */
function walk(dense, step) {
  const kept = [dense[0]];
  let run = 0;
  for (let i = 1; i < dense.length; i++) {
    run += dist(dense[i].p, dense[i - 1].p);
    if (run >= step * dense[i].r) { kept.push(dense[i]); run = 0; }
  }
  const last = dense[dense.length - 1];
  if (kept[kept.length - 1] !== last) {
    // A short last piece joins the one before it, rather than making a tiny segment.
    if (kept.length > 1 && run < 0.5 * step * last.r) kept[kept.length - 1] = last;
    else kept.push(last);
  }
  return kept;
}

/** The distance to a round cone (a capsule whose ends have radii ra and rb): the engine's own shape for a segment. */
function coneDistance(p, a, b, ra, rb) {
  const ba = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], pa = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const h = Math.hypot(...ba);
  // One end's sphere holds the other: the engine lowers that to the larger sphere.
  if (h <= Math.abs(ra - rb)) return ra >= rb ? Math.hypot(...pa) - ra : dist(p, b) - rb;
  const u = (pa[0] * ba[0] + pa[1] * ba[1] + pa[2] * ba[2]) / h;
  const v = Math.sqrt(Math.max(0, pa[0] * pa[0] + pa[1] * pa[1] + pa[2] * pa[2] - u * u));
  const sin = (ra - rb) / h, cos = Math.sqrt(1 - sin * sin), k = u * cos - v * sin;
  if (k < 0) return Math.hypot(v, u) - ra;
  if (k > cos * h) return Math.hypot(v, u - h) - rb;
  return v * cos + u * sin - ra;
}

/** Eight unit vectors square to the path at each kept sample. */
function ring(kept) {
  const last = kept.length - 1;
  return kept.map((q, i) => {
    let t = [0, 1, 2].map((c) => kept[Math.min(last, i + 1)].p[c] - kept[Math.max(0, i - 1)].p[c]);
    // The path turns straight back on itself here: either side's direction will do.
    if (!(Math.hypot(...t) > 0)) t = [0, 1, 2].map((c) => kept[Math.min(last, i + 1)].p[c] - q.p[c]);
    const tl = Math.hypot(...t) || 1; t = t.map((v) => v / tl);
    const least = Math.abs(t[0]) <= Math.abs(t[1]) && Math.abs(t[0]) <= Math.abs(t[2]) ? 0 : Math.abs(t[1]) <= Math.abs(t[2]) ? 1 : 2;
    const x = [0, 1, 2].map((c) => (c === least ? 1 : 0));
    let n = [t[1] * x[2] - t[2] * x[1], t[2] * x[0] - t[0] * x[2], t[0] * x[1] - t[1] * x[0]];
    const nl = Math.hypot(...n); n = n.map((v) => v / nl);
    const m = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]];
    return Array.from({ length: 8 }, (_, d) => { const c = Math.cos(d * Math.PI / 4), s = Math.sin(d * Math.PI / 4); return [0, 1, 2].map((e) => c * n[e] + s * m[e]); });
  });
}

/**
 * The radii and end points that make the finished chain as wide as asked. The blends
 * lower the field, so a chain of segments at the stated radii would come out too fat, and
 * fatter still where the path runs over itself. Each pass reads the chain's own field
 * (the same segments and blends the lowered tree has) on the stated surface beside every
 * kept sample, and takes what it finds off that sample's radius. Of the directions around
 * the path it reads the one the blends lower least, so the inside of a bend keeps its fill.
 */
function settle(kept, ks) {
  const last = kept.length - 1, dirs = ring(kept);
  const r = kept.map((q) => q.r), pts = kept.map((q) => q.p.slice());
  // Nothing blends past an end, so each end point moves out by what its radius lost.
  const out = (i, toward) => {
    const d = dist(kept[i].p, kept[toward].p);
    pts[i] = d > 0 ? kept[i].p.map((v, c) => v + ((v - kept[toward].p[c]) / d) * (kept[i].r - r[i])) : kept[i].p.slice();
  };
  // near[i]: the segments that can reach the surface beside sample i. A blend is at most
  // MAX_BLEND × a radius wide, so one whose stated surface is a radius or more away cannot.
  const near = kept.map((q) => {
    const list = [];
    for (let j = 0; j < last; j++) {
      const R = Math.max(kept[j].r, kept[j + 1].r);
      if (coneDistance(q.p, kept[j].p, kept[j + 1].p, R, R) - q.r < Math.max(q.r, R)) list.push(j);
    }
    return list;
  });
  const field = (p, list) => {
    let acc = Infinity;
    for (const j of list) acc = smin2(acc, coneDistance(p, pts[j], pts[j + 1], r[j], r[j + 1]), j === 0 ? 0 : ks[j]);
    return acc;
  };
  for (let pass = 0; pass < SETTLE_PASSES; pass++) {
    let worst = 0;
    const next = kept.map((q, i) => {
      let f = -Infinity;
      for (const d of dirs[i]) f = Math.max(f, field(q.p.map((v, c) => v + d[c] * q.r), near[i]));
      worst = Math.max(worst, Math.abs(f) / q.r);
      return Math.min(q.r, Math.max(q.r * MIN_RADIUS, r[i] + f));
    });
    for (let i = 0; i <= last; i++) r[i] = next[i];
    out(0, 1); out(last, last - 1);
    if (worst < SETTLE_TOLERANCE) break;
  }
  return { r, pts };
}

/**
 * A smooth tube as a chain: `segments[j]` is a capsule `{ a, b, r: [ra, rb] }`, and
 * `ks[j]` (j ≥ 1) the blend width joining it to the run of segments before it.
 */
export function smoothTube(points, radii) {
  const dense = densePath(points, radii);
  let step = STEP, kept = walk(dense, step);
  while (kept.length - 1 > MAX_SEGMENTS) { step *= (kept.length - 1) / MAX_SEGMENTS * 1.05; kept = walk(dense, step); }
  const len = (j) => dist(kept[j].p, kept[j + 1].p);
  // ks[j]: the join at kept[j], between segments j − 1 and j.
  const ks = kept.map((q, j) => (j === 0 || j + 1 >= kept.length ? 0 : Math.min(2 * ((len(j - 1) + len(j)) / 2) ** 2 / q.r, MAX_BLEND * q.r)));
  const { r, pts } = settle(kept, ks);
  const segments = [];
  for (let j = 0; j + 1 < pts.length; j++) segments.push({ a: pts[j], b: pts[j + 1], r: [r[j], r[j + 1]] });
  return { segments, ks: ks.slice(0, segments.length) };
}

const FLAT_SDF = `vec3 pa = p - vec3(pfAx, pfAy, pfAz);
float u = dot(pa, vec3(pfEx, pfEy, pfEz));
float v = abs(dot(pa, vec3(pfWx, pfWy, pfWz)));
float h = abs(dot(pa, vec3(pfNx, pfNy, pfNz)));
float kk = u * pfCos - v * pfSin;
float d2 = v * pfCos + u * pfSin - pfR1;
d2 = kk < 0.0 ? length(vec2(v, u)) - pfR1 : d2;
d2 = kk > pfCos * pfLen ? length(vec2(v, u - pfLen)) - pfR2 : d2;
float e = d2 + pfT;
return min(max(e, h), 0.0) + length(vec2(max(e, 0.0), h)) - pfT;`;

/** The unit vector across a flat capsule: `across` with its part along a→b taken out, or null when they are parallel. */
export function flatAcross(a, b, across) {
  const ba = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...ba);
  if (!(len > 0)) return null;
  const e = ba.map((v) => v / len), d = across[0] * e[0] + across[1] * e[1] + across[2] * e[2];
  const w = across.map((v, i) => v - d * e[i]), wl = Math.hypot(...w);
  return wl > 1e-6 * Math.hypot(...across) ? { e, w: w.map((v) => v / wl), len } : null;
}

/**
 * A flat capsule as an expr: the outline of a capsule from a to b, `r1` and `r2` wide at
 * its ends measured along `across`, `thickness` thick, its rim a full round. The distance
 * is exact outside. `{ sdf, uniforms, min, max }`, the box in the node's own space.
 */
export function flatCapsule(a, b, r1, r2, thickness, across) {
  const { e, w, len } = flatAcross(a, b, across);
  const n = [e[1] * w[2] - e[2] * w[1], e[2] * w[0] - e[0] * w[2], e[0] * w[1] - e[1] * w[0]];
  const sin = (r1 - r2) / len, R = Math.max(r1, r2);
  const uniforms = {
    pfAx: a[0], pfAy: a[1], pfAz: a[2], pfEx: e[0], pfEy: e[1], pfEz: e[2], pfWx: w[0], pfWy: w[1], pfWz: w[2],
    pfNx: n[0], pfNy: n[1], pfNz: n[2], pfSin: sin, pfCos: Math.sqrt(1 - sin * sin), pfLen: len, pfR1: r1, pfR2: r2, pfT: thickness / 2,
  };
  return { sdf: FLAT_SDF, uniforms,
    min: a.map((v, i) => Math.min(v, b[i]) - R), max: a.map((v, i) => Math.max(v, b[i]) + R) };
}
