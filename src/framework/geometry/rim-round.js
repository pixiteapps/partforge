// Stitched rim round: the rounded (filleted or chamfered) top and/or bottom rim of a
// Z-prism, built directly as ONE mesh with no booleans.
//
// The rolling-ball section of a vertical prism is a material erosion of its
// cross-section: at the profile station (inset, drop) the solid's slice is the
// cross-section offset inward by `inset` (Round joins: holes grow, reflex corners
// round). So a rim is a stack of 2-D insets, one ring per loop per station, and the
// surface between consecutive rings is a band stitched by a greedy zipper.
//
// Nothing here is trusted on faith. Every station must keep each region's topology
// (one region, the same hole count, every loop non-degenerate, holes matched one to
// one), and every stitched band carries a proof: each triangle's XY-projected signed
// area has the band's sign and their sum equals the area between the two rings, so the
// band tiles that annulus exactly once with no fold. Caps are checked the same way.
// Any failure answers null and the caller falls back to the swept mesh fillet.
//
// Work is per region (`cs.decompose()`): erosion never merges regions, so offsetting
// each region alone is exact and keeps every match local.

import { TOL } from "./mesh-fillet.js";

const AREA_EPS = 1e-10; // × D²: the most negative a band/cap triangle may be (float noise)
const SUM_TOL = 1e-7; //   × max(|A(lower)|, D²): band/cap area-sum tolerance

function signedArea(loop) {
  let a = 0;
  for (let i = 0, n = loop.length; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function centroid(loop) {
  let x = 0, y = 0;
  for (const p of loop) { x += p[0]; y += p[1]; }
  return [x / loop.length, y / loop.length];
}

const triArea = (V, a, b, c) =>
  ((V[3 * b] - V[3 * a]) * (V[3 * c + 1] - V[3 * a + 1]) -
    (V[3 * c] - V[3 * a]) * (V[3 * b + 1] - V[3 * a + 1])) / 2;

// Drop the vertices of a closed loop that lie within `eps` of the chord between the
// kept vertices around them. A Round-join inset doubles a curved outline's points at
// every concave turn (the join's two ends, a hair apart, nearly in line), and every
// such point is a vertex on each later station, the band and the cap that
// simplify(eps) then spends a collapse on. A vertex is skipped only while EVERY skipped
// vertex since the last kept one stays within eps of the chord from it to the candidate
// and projects inside it, so the thinned loop is within eps of the loop (and the
// finished mesh, simplified again afterwards, within about 2·eps of the true surface).
// A chord skips at most THIN_MAX_SKIP vertices, which bounds the pass at O(n·cap) on a
// long run of in-line points. The loop's first vertex is kept as the anchor: the vertex
// furthest from its neighbours' chord, a real corner that every station has, never a
// mid-edge point (a fixed rule keeps it deterministic). eps ≤ 0: the loop.
//
// Thinning moves each loop on its own, so two loops (or two parts of one) closer than
// eps could cross after it, which no band or cap proof sees; regionLoops checks every
// chord (thinnedLoopsCross) and keeps a station's loops unthinned if any crosses.
const THIN_MAX_SKIP = 64;
export function thinLoop(loop0, eps) {
  const n = loop0.length;
  if (!(eps > 0) || n <= 3) return loop0;
  let s0 = 0, worst = -1;
  for (let i = 0; i < n; i++) {
    const p = loop0[(i + n - 1) % n], v = loop0[i], q = loop0[(i + 1) % n];
    const ex = q[0] - p[0], ey = q[1] - p[1], L = Math.hypot(ex, ey);
    const dev = L > 0 ? Math.abs((v[0] - p[0]) * ey - (v[1] - p[1]) * ex) / L : Math.hypot(v[0] - p[0], v[1] - p[1]);
    if (dev > worst) { worst = dev; s0 = i; }
  }
  const loop = s0 ? [...loop0.slice(s0), ...loop0.slice(0, s0)] : loop0;
  const out = [loop[0]];
  let a = 0; // last kept
  const within = (i, j) => {
    // all of a+1 … j-1 within eps of chord a → j (j may be n, the anchor again)
    if (j - a - 1 > THIN_MAX_SKIP) return false;
    const p = loop[a], q = loop[j % n];
    const ex = q[0] - p[0], ey = q[1] - p[1], L = Math.hypot(ex, ey);
    if (!(L > eps)) return false;
    for (let k = i; k < j; k++) {
      const v = loop[k];
      if (Math.abs((v[0] - p[0]) * ey - (v[1] - p[1]) * ex) / L > eps) return false;
      const u = ((v[0] - p[0]) * ex + (v[1] - p[1]) * ey) / (L * L);
      if (!(u > 0 && u < 1)) return false; // a skipped vertex must project inside
    }
    return true;
  };
  for (let j = 2; j <= n; j++) {
    if (within(a + 1, j)) continue; // loop[j-1] can be skipped so far
    out.push(loop[j - 1]);
    a = j - 1;
  }
  return out.length >= 3 ? out : loop0;
}

// Does any CHORD of the thinned loops (an edge whose ends were not neighbours in the
// original loop) touch or cross an edge it shares no end with? The original loops are
// Clipper output, simple and disjoint, so a crossing in the thinned set must involve a
// chord: checking chords against every edge near them is complete. Touching or
// collinear overlap counts as crossing (conservative: the caller then keeps the
// station unthinned). Uniform grid over all edges, cell = mean edge length.
export function thinnedLoopsCross(origLoops, thinLoops) {
  const ax = [], ay = [], bx = [], by = [], aRef = [], bRef = [], chord = [];
  for (let l = 0; l < thinLoops.length; l++) {
    const T = thinLoops[l], O = origLoops[l];
    if (T === O) {
      for (let i = 0; i < T.length; i++) {
        const p = T[i], q = T[(i + 1) % T.length];
        ax.push(p[0]); ay.push(p[1]); bx.push(q[0]); by.push(q[1]); aRef.push(p); bRef.push(q); chord.push(false);
      }
      continue;
    }
    const at = new Map(O.map((p, i) => [p, i]));
    for (let i = 0; i < T.length; i++) {
      const p = T[i], q = T[(i + 1) % T.length];
      const ip = at.get(p), iq = at.get(q);
      ax.push(p[0]); ay.push(p[1]); bx.push(q[0]); by.push(q[1]); aRef.push(p); bRef.push(q);
      chord.push((ip + 1) % O.length !== iq);
    }
  }
  const m = ax.length;
  if (!chord.some(Boolean)) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, tot = 0;
  for (let e = 0; e < m; e++) {
    minX = Math.min(minX, ax[e], bx[e]); maxX = Math.max(maxX, ax[e], bx[e]);
    minY = Math.min(minY, ay[e], by[e]); maxY = Math.max(maxY, ay[e], by[e]);
    tot += Math.hypot(bx[e] - ax[e], by[e] - ay[e]);
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-12);
  // mean edge length, widened so the grid has at most ~4 cells per edge
  const cell = Math.max(tot / m, span / Math.sqrt(4 * m + 16), 1e-12);
  const pad = 1e-9 * span;
  const W = Math.floor((maxY - minY + 2 * pad) / cell) + 1;
  const ci = (x) => Math.floor((x - minX + pad) / cell), cj = (y) => Math.floor((y - minY + pad) / cell);
  const cells = new Map();
  const boxOf = (e) => [ci(Math.min(ax[e], bx[e]) - pad), ci(Math.max(ax[e], bx[e]) + pad), cj(Math.min(ay[e], by[e]) - pad), cj(Math.max(ay[e], by[e]) + pad)];
  for (let e = 0; e < m; e++) {
    const [i0, i1, j0, j1] = boxOf(e);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const k = i * W + j, list = cells.get(k);
        if (list) list.push(e); else cells.set(k, [e]);
      }
  }
  const orient = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const onSeg = (px, py, qx, qy, rx, ry) =>
    Math.min(px, qx) <= rx && rx <= Math.max(px, qx) && Math.min(py, qy) <= ry && ry <= Math.max(py, qy);
  const hit = (e, f) => {
    const d1 = orient(ax[f], ay[f], bx[f], by[f], ax[e], ay[e]), d2 = orient(ax[f], ay[f], bx[f], by[f], bx[e], by[e]);
    const d3 = orient(ax[e], ay[e], bx[e], by[e], ax[f], ay[f]), d4 = orient(ax[e], ay[e], bx[e], by[e], bx[f], by[f]);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    if (d1 === 0 && onSeg(ax[f], ay[f], bx[f], by[f], ax[e], ay[e])) return true;
    if (d2 === 0 && onSeg(ax[f], ay[f], bx[f], by[f], bx[e], by[e])) return true;
    if (d3 === 0 && onSeg(ax[e], ay[e], bx[e], by[e], ax[f], ay[f])) return true;
    if (d4 === 0 && onSeg(ax[e], ay[e], bx[e], by[e], bx[f], by[f])) return true;
    return false;
  };
  for (let e = 0; e < m; e++) {
    if (!chord[e]) continue;
    const [i0, i1, j0, j1] = boxOf(e), seen = new Set();
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const list = cells.get(i * W + j);
        if (!list) continue;
        for (const f of list) {
          if (f === e || seen.has(f)) continue;
          seen.add(f);
          // edges sharing an end (neighbours along a loop) meet there by design
          if (aRef[f] === aRef[e] || aRef[f] === bRef[e] || bRef[f] === aRef[e] || bRef[f] === bRef[e]) continue;
          if (hit(e, f)) return true;
        }
      }
  }
  return false;
}

// One region's loops: { outer (CCW), holes (CW) }, closing duplicate dropped, thinned
// within `thin` (thinLoop) unless a thinned chord would cross another edge, or null if the section is not exactly one outer loop with
// non-degenerate loops.
function regionLoops(cs, lenTol, areaEps, thin = 0) {
  const outers = [], holes = [], loops = [];
  for (const poly of cs.toPolygons()) {
    let loop = poly.map((p) => [p[0], p[1]]);
    if (loop.length > 1) {
      const a = loop[0], b = loop[loop.length - 1];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= lenTol) loop = loop.slice(0, -1);
    }
    loops.push(loop);
  }
  let use = loops;
  if (thin > 0) {
    const thinned = loops.map((l) => thinLoop(l, thin));
    if (!thinnedLoopsCross(loops, thinned)) use = thinned;
  }
  for (const loop of use) {
    if (loop.length < 3) return null;
    const A = signedArea(loop);
    if (!(Math.abs(A) > areaEps)) return null;
    (A > 0 ? outers : holes).push(loop);
  }
  if (outers.length !== 1) return null;
  return { outer: outers[0], holes };
}

// Match this station's holes to the previous station's by nearest centroid; the
// choice must be a bijection. Returns the holes in the previous station's order.
function matchHoles(prev, cand) {
  const cc = cand.map(centroid);
  const used = new Set(), out = [];
  for (const h of prev) {
    const c = centroid(h);
    let best = -1, bd = Infinity;
    cc.forEach((q, i) => {
      const d = Math.hypot(q[0] - c[0], q[1] - c[1]);
      if (d < bd) { bd = d; best = i; }
    });
    if (best < 0 || used.has(best)) return null;
    used.add(best);
    out.push(cand[best]);
  }
  return out;
}

/**
 * Stitch a Z-prism's rounded rims.
 * @param wasm manifold-3d module
 * @param cs CrossSection of the prism (not consumed, not deleted)
 * @param opts { z0, h, top, bottom, profile, arcSegs } — profile is rimProfile(...)
 *   output (wall tangent → face tangent), shared by both rims; arcSegs is the inset
 *   offsets' circularSegments.
 * @returns null on any doubt, else { positions: Float64Array, indices: Uint32Array,
 *   triRun: Uint32Array (0 = wall/caps, k ≥ 1 = band loop k-1),
 *   bandLoops: [{ spine }] (the loop's full-inset ring at ball-centre height) }.
 *   Builds no Manifold.
 */
export function stitchRimRound(wasm, cs, { z0, h, top, bottom, profile, arcSegs, thin = 0 } = {}) {
  if (!top && !bottom) return null;
  if (!Number.isFinite(z0) || !(h > 0) || !(arcSegs > 0)) return null;
  if (!Array.isArray(profile) || profile.length < 2) return null;
  for (const s of profile) if (!Number.isFinite(s?.inset) || !Number.isFinite(s?.drop)) return null;
  for (let i = 1; i < profile.length; i++)
    if (!(profile[i].inset > profile[i - 1].inset) || !(profile[i].drop < profile[i - 1].drop)) return null;

  const bb = cs.bounds();
  const D = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]);
  if (!(D > 0)) return null;
  const lenTol = 1e-9 * D, areaEps = AREA_EPS * D * D;
  if (Math.abs(profile[0].inset) > lenTol) return null; // station 0 is the section itself

  const n = profile.length;
  const drop0 = profile[0].drop; // = r: the wall tangent sits at the ball centre's height
  // the wall between the rims must keep a real height
  const wallLo = bottom ? z0 + drop0 : z0, wallHi = top ? z0 + h - drop0 : z0 + h;
  if (!(wallHi - wallLo > 1e-9 * Math.max(D, h))) return null;
  if (!(profile[n - 1].drop >= 0) || !(drop0 <= h)) return null;

  const V = [], T = [], R = [];
  const bandLoops = [];
  const ring = (pts, z) => {
    const base = V.length / 3;
    for (const p of pts) V.push(p[0], p[1], z);
    return pts.map((_, i) => base + i);
  };
  const tri = (a, b, c, run) => { T.push(a, b, c); R.push(run); };

  // Greedy shortest-diagonal zipper between ring A (lower station) and ring B (next
  // station), wound for a top band; `flip` winds it for a bottom band. Returns false
  // unless the band's area proof holds.
  const zipper = (A, Ap, B, Bp, flip, run) => {
    const nA = A.length, nB = B.length;
    // The first rung joins A[0] to the nearer end of B's nearest SEGMENT. The nearest
    // B vertex alone can lie across a narrow stem when B has no vertex beside A[0] (a
    // thinned straight side), and a rung across the stem folds the band.
    let j0 = 0, bd = Infinity;
    const [ax, ay] = Ap[0];
    for (let j = 0; j < nB; j++) {
      const p = Bp[j], q = Bp[(j + 1) % nB];
      const ex = q[0] - p[0], ey = q[1] - p[1], L2 = ex * ex + ey * ey;
      const u = L2 > 0 ? Math.max(0, Math.min(1, ((ax - p[0]) * ex + (ay - p[1]) * ey) / L2)) : 0;
      const d = (p[0] + u * ex - ax) ** 2 + (p[1] + u * ey - ay) ** 2;
      if (d < bd) {
        bd = d;
        const dp = (p[0] - ax) ** 2 + (p[1] - ay) ** 2, dq = (q[0] - ax) ** 2 + (q[1] - ay) ** 2;
        j0 = dq < dp ? (j + 1) % nB : j;
      }
    }
    const a = (x) => x % nA, b = (y) => (y + j0) % nB;
    const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    const sign = flip ? -1 : 1;
    let i = 0, j = 0, sum = 0;
    while (i < nA || j < nB) {
      const advA = j >= nB || (i < nA && d2(Ap[a(i + 1)], Bp[b(j)]) <= d2(Ap[a(i)], Bp[b(j + 1)]));
      let t;
      if (advA) { t = [A[a(i)], A[a(i + 1)], B[b(j)]]; i++; }
      else { t = [A[a(i)], B[b(j + 1)], B[b(j)]]; j++; }
      if (flip) t = [t[0], t[2], t[1]];
      const s = sign * triArea(V, t[0], t[1], t[2]);
      if (!(s >= -areaEps)) return false;
      sum += s;
      tri(t[0], t[1], t[2], run);
    }
    const aLo = signedArea(Ap), aUp = signedArea(Bp);
    return Math.abs(sum - Math.abs(aLo - aUp)) <= SUM_TOL * Math.max(Math.abs(aLo), D * D);
  };

  // A cap over `loops` (with matching vertex rings), facing up or down, proven like a
  // band: every triangle non-negative in the cap's orientation, one triangle per
  // Euler count, and the areas summing to the section's.
  const cap = (loops, rings, up) => {
    const flat = rings.flat();
    const tris = wasm.triangulate(loops);
    let nv = 0;
    for (const l of loops) nv += l.length;
    if (tris.length !== nv + 2 * (loops.length - 1) - 2) return false;
    let want = 0;
    for (const l of loops) want += signedArea(l);
    let sum = 0;
    for (const t0 of tris) {
      const t = [flat[t0[0]], flat[t0[1]], flat[t0[2]]];
      if (t.some((v) => v === undefined)) return false;
      const s = triArea(V, t[0], t[1], t[2]);
      if (!(s >= -areaEps)) return false;
      sum += s;
      if (up) tri(t[0], t[1], t[2], 0); else tri(t[0], t[2], t[1], 0);
    }
    return Math.abs(sum - want) <= SUM_TOL * Math.max(Math.abs(want), D * D);
  };

  let regions = null;
  try {
    regions = cs.decompose();
    if (!regions.length) return null;
    for (const region of regions) {
      const st0 = regionLoops(region, lenTol, areaEps, thin);
      if (!st0) return null;
      const stations = [[st0.outer, ...st0.holes]];
      for (let i = 1; i < n; i++) {
        let off = null;
        try {
          off = region.offset(-profile[i].inset, "Round", 2, arcSegs);
          // regionLoops refuses anything but exactly one outer loop, which is the
          // station staying one region (decompose splits by outer loop)
          const s = regionLoops(off, lenTol, areaEps, thin);
          if (!s || s.holes.length !== st0.holes.length) return null;
          const prev = stations[i - 1];
          const holes = matchHoles(prev.slice(1), s.holes);
          if (!holes) return null;
          stations.push([s.outer, ...holes]);
        } finally {
          off?.delete?.();
        }
      }

      // vertex rings: per rim, per station, per loop
      const st0Rings = (z) => stations[0].map((l) => ring(l, z));
      const rimRings = (isTop) =>
        stations.map((loops, i) => {
          const z = isTop ? z0 + h - profile[i].drop : z0 + profile[i].drop;
          return loops.map((l) => ring(l, z));
        });
      const topRings = top ? rimRings(true) : [st0Rings(z0 + h)];
      const botRings = bottom ? rimRings(false) : [st0Rings(z0)];

      // wall: quads between the two rims' station-0 rings
      const lo = botRings[0], hi = topRings[0];
      for (let li = 0; li < lo.length; li++) {
        const L = lo[li], U = hi[li];
        for (let k = 0; k < L.length; k++) {
          const k1 = (k + 1) % L.length;
          tri(L[k], L[k1], U[k], 0);
          tri(L[k1], U[k1], U[k], 0);
        }
      }

      // bands: one run per loop per rounded rim
      for (const [on, rings, isTop] of [[bottom, botRings, false], [top, topRings, true]]) {
        if (!on) continue;
        for (let li = 0; li < stations[0].length; li++) {
          const run = bandLoops.length + 1;
          for (let i = 0; i + 1 < n; i++)
            if (!zipper(rings[i][li], stations[i][li], rings[i + 1][li], stations[i + 1][li], !isTop, run)) return null;
          const zc = isTop ? z0 + h - drop0 : z0 + drop0;
          bandLoops.push({ spine: stations[n - 1][li].map((p) => [p[0], p[1], zc]) });
        }
      }

      // caps: the outermost station of a rounded rim, the section at a square end
      const capLoops = (on) => (on ? stations[n - 1] : stations[0]);
      if (!cap(capLoops(top), topRings[topRings.length - 1], true)) return null;
      if (!cap(capLoops(bottom), botRings[botRings.length - 1], false)) return null;
    }
  } finally {
    if (regions) for (const r of regions) r.delete?.();
  }

  return {
    positions: Float64Array.from(V),
    indices: Uint32Array.from(T),
    triRun: Uint32Array.from(R),
    bandLoops,
  };
}

const SELECTOR_KEYS = new Set(["inPlane", "at"]);

// Which rims of the prism [z0, z0 + h] over `cs` does a fillet/chamfer call ask for?
// null means "not a plain rim request": the caller uses the swept mesh fillet.
export function rimRequest(selector, { z0, h, cs, r, sharpDeg = 20 }) {
  let top, bottom;
  if (selector == null) {
    const lim = (sharpDeg * Math.PI) / 180;
    for (const poly of cs.toPolygons()) {
      let n = poly.length;
      if (n > 1 && poly[0][0] === poly[n - 1][0] && poly[0][1] === poly[n - 1][1]) n--;
      for (let i = 0; i < n; i++) {
        const a = poly[(i + n - 1) % n], b = poly[i], c = poly[(i + 1) % n];
        const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
        const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
        if (turn > lim) return null;
      }
    }
    top = bottom = true;
  } else {
    if (typeof selector !== "object" || Array.isArray(selector)) return null;
    if (selector.inPlane !== "XY") return null;
    for (const k of Object.keys(selector)) if (!SELECTOR_KEYS.has(k)) return null;
    const c = selector.at ?? 0;
    top = Math.abs(c - (z0 + h)) <= TOL;
    bottom = Math.abs(c - z0) <= TOL;
    if (top === bottom) return null; // neither, or a zero-height prism
  }
  const fits = top && bottom ? 2 * r < 0.95 * h : r < h;
  return fits ? { top, bottom } : null;
}

// A band loop's descriptor spine(s). The erosion keeps a convex corner of the section
// SHARP, so the band there is a MITRE: the two sides' cylinders meet in a crease, as a
// B-rep rim fillet builds it. One closed spine cannot shade that: the nearest point of
// a sharp ring corner to anything in the corner's column is the corner itself, so the
// spine answers a SPHERE normal there (measured 23° off on a box's band). So the ring is
// split at every sharp convex corner (left turn past `sharpDeg`; rings run with the
// material on their left, outer CCW and holes CW) into open stretches, each extended
// straight past both its corners far enough to cover the mitre zone (r·tan(turn/2)):
// a point on a side's band then finds its centre on that side's own line. Reflex
// corners are never split (the Round-join inset rounds them, and the band there is a
// torus the nearest point already answers), nor are gentle turns (a sampled curve
// shades smooth along one spine).
//
// Returns { stretches: [{ pts, closed }], segStretch } where segStretch[i] is the
// stretch owning ring segment i (spine[i] → spine[i + 1]). No sharp corner: one
// closed stretch, the ring itself.
export function bandStretches(spine, r, sharpDeg = 20) {
  const n = spine.length, lim = (sharpDeg * Math.PI) / 180;
  const segStretch = new Int32Array(n);
  const one = { stretches: [{ pts: spine, closed: true }], segStretch };
  // Turns are read on the ring's DISTINCT vertices: the inset can leave near-coincident
  // vertex pairs (sub-TOL segments) whose float-noise direction would read as a
  // spurious sharp turn. A vertex within TOL of the last kept one is skipped.
  const keep = [];
  for (let i = 0; i < n; i++) {
    const p = spine[i], q = keep.length ? spine[keep[keep.length - 1]] : null;
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > TOL) keep.push(i);
  }
  while (keep.length > 1) {
    const p = spine[keep[keep.length - 1]], q = spine[keep[0]];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > TOL) break;
    keep.pop();
  }
  const m = keep.length;
  if (m < 3) return one;
  const turn = new Map(), corners = [];
  for (let j = 0; j < m; j++) {
    const a = spine[keep[(j + m - 1) % m]], b = spine[keep[j]], c = spine[keep[(j + 1) % m]];
    const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    const t = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if (t > lim) { corners.push(keep[j]); turn.set(keep[j], t); }
  }
  if (!corners.length) return one;
  const ext = (i) => r * Math.tan(Math.min(turn.get(i), (170 * Math.PI) / 180) / 2) * 1.1;
  // the end point moved d further along q → p, q the nearest point at least TOL away
  const away = (pts, end, d) => {
    const step = end ? -1 : 1, i0 = end ? pts.length - 1 : 0, p = pts[i0];
    let q = null;
    for (let i = i0 + step; i >= 0 && i < pts.length; i += step)
      if (Math.hypot(pts[i][0] - p[0], pts[i][1] - p[1]) > TOL) { q = pts[i]; break; }
    if (!q) return null;
    const L = Math.hypot(p[0] - q[0], p[1] - q[1]);
    return [p[0] + ((p[0] - q[0]) / L) * d, p[1] + ((p[1] - q[1]) / L) * d, p[2]];
  };
  const stretches = [];
  for (let k = 0; k < corners.length; k++) {
    const a = corners[k], b = corners[(k + 1) % corners.length];
    const len = ((b - a + n - 1) % n) + 1; // segments a … b−1 (all n when one corner)
    const pts = [];
    for (let j = 0; j <= len; j++) {
      pts.push(spine[(a + j) % n]);
      if (j < len) segStretch[(a + j) % n] = k;
    }
    const head = away(pts, false, ext(a)), tail = away(pts, true, ext(b));
    if (!head || !tail) return one;
    stretches.push({ pts: [head, ...pts, tail], closed: false });
  }
  return { stretches, segStretch };
}

// Which ring segment owns the point (x, y)? The nearest one (squared distance D to the
// closed segment); among the segments within `tieTol` of the nearest D, the one whose
// LINE the point is furthest beyond along its outward (right-hand) normal; then the
// lowest index. Inside a sharp convex corner's normal cone both neighbouring segments
// are nearest at the corner itself, exactly tied, and the band there is the mitre: the
// side whose half-plane the point is deeper past. The rule is order-free (a min, then a
// max over a set), so any search that visits a superset of the near-tie set answers
// exactly what this does.
function segD2(ring, i, x, y) {
  const n = ring.length, p = ring[i], q = ring[(i + 1) % n];
  const ex = q[0] - p[0], ey = q[1] - p[1], L2 = ex * ex + ey * ey;
  if (!(L2 > 0)) return Infinity;
  const u = Math.max(0, Math.min(1, ((x - p[0]) * ex + (y - p[1]) * ey) / L2));
  return (p[0] + u * ex - x) ** 2 + (p[1] + u * ey - y) ** 2;
}
function segBeyond(ring, i, x, y) {
  const n = ring.length, p = ring[i], q = ring[(i + 1) % n];
  const ex = q[0] - p[0], ey = q[1] - p[1];
  return ((x - p[0]) * ey - (y - p[1]) * ex) / Math.sqrt(ex * ex + ey * ey);
}
// the rule's second half over `count` visited segments idx[k] with distances d2[k]
function pickSegment(ring, idx, d2, count, minD, x, y, tieTol) {
  let best = 0, bestLine = -Infinity;
  for (let k = 0; k < count; k++) {
    if (d2[k] > minD + tieTol) continue;
    const i = idx[k], line = segBeyond(ring, i, x, y);
    if (line > bestLine || (line === bestLine && i < best)) { best = i; bestLine = line; }
  }
  return best;
}

// The reference: every segment (O(n) per point). Tests pin the grid to it.
export function nearestSpineSegment(ring, x, y, tieTol) {
  const n = ring.length, idx = new Int32Array(n), d2 = new Float64Array(n);
  let minD = Infinity;
  for (let i = 0; i < n; i++) {
    idx[i] = i;
    d2[i] = segD2(ring, i, x, y);
    if (d2[i] < minD) minD = d2[i];
  }
  return minD === Infinity ? 0 : pickSegment(ring, idx, d2, n, minD, x, y, tieTol);
}

// The same answer from a uniform grid over the ring's segments: cell size
// max(r, mean segment length, √(area / (4n + 64))), each segment listed in every cell its bounding box
// (padded by a hair for float rounding) touches. A query visits square rings of cells
// k = 0, 1, 2, … around its own cell and stops once minD + tieTol < (k·cell)².
//
// Why that stop is safe: every cell at Chebyshev ring k + 1 or beyond lies MORE than
// k·cell from the query point along x or y (the point sits inside its own cell), so
// any point of a not-yet-visited segment is more than k·cell away (each segment is
// listed in every cell it passes through, so a nearer point of it would have put it
// in a visited cell). Its D therefore exceeds (k·cell)² > minD + tieTol: it is neither
// nearer nor in the near-tie set, and pickSegment over the visited set equals the
// reference. With every cell visited the search stops regardless.
export function spineSegmentGrid(ring, r) {
  const n = ring.length;
  // the ring's segments as flat arrays: start point, edge vector, |edge|², |edge| (the
  // arithmetic below is segD2's and segBeyond's, operation for operation, so the grid
  // answers bit-identically to nearestSpineSegment)
  const px = new Float64Array(n), py = new Float64Array(n), ex = new Float64Array(n), ey = new Float64Array(n);
  const sL2 = new Float64Array(n), sL = new Float64Array(n);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, tot = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    px[i] = p[0]; py[i] = p[1]; ex[i] = q[0] - p[0]; ey[i] = q[1] - p[1];
    const L2 = ex[i] * ex[i] + ey[i] * ey[i];
    sL2[i] = L2; sL[i] = Math.sqrt(L2);
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    tot += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  // The flat cell arrays cost the grid's AREA, so the cell also grows until there are
  // at most ~4 cells per segment (a long thin ring with a small r); the stop rule below
  // holds for any cell size, so this changes the work, never the answer.
  const cell = Math.max(r, tot / Math.max(n, 1), 1e-9 * Math.hypot(maxX - minX, maxY - minY), 1e-12,
    Math.sqrt(((maxX - minX) * (maxY - minY)) / (4 * n + 64)));
  const pad = 1e-6 * cell;
  const cx = (x) => Math.floor((x - minX) / cell), cy = (y) => Math.floor((y - minY) / cell);
  const lo0 = cx(minX - pad), lo1 = cy(minY - pad), hi0 = cx(maxX + pad), hi1 = cy(maxY + pad);
  const W = hi1 - lo1 + 1, nCells = (hi0 - lo0 + 1) * W;
  // CSR cell lists: each segment in every cell its padded bounding box touches
  const cellStart = new Int32Array(nCells + 1);
  const box = new Int32Array(4 * n);
  for (let s = 0; s < n; s++) {
    const x0 = px[s], x1 = px[s] + ex[s], y0 = py[s], y1 = py[s] + ey[s];
    const i0 = cx(Math.min(x0, x1) - pad) - lo0, i1 = cx(Math.max(x0, x1) + pad) - lo0;
    const j0 = cy(Math.min(y0, y1) - pad) - lo1, j1 = cy(Math.max(y0, y1) + pad) - lo1;
    box[4 * s] = i0; box[4 * s + 1] = i1; box[4 * s + 2] = j0; box[4 * s + 3] = j1;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) cellStart[i * W + j + 1]++;
  }
  for (let c = 0; c < nCells; c++) cellStart[c + 1] += cellStart[c];
  const cellItems = new Int32Array(cellStart[nCells]), fill = cellStart.slice(0, nCells);
  for (let s = 0; s < n; s++)
    for (let i = box[4 * s]; i <= box[4 * s + 1]; i++)
      for (let j = box[4 * s + 2]; j <= box[4 * s + 3]; j++) cellItems[fill[i * W + j]++] = s;
  const stamp = new Int32Array(n).fill(-1);
  const idx = new Int32Array(n), d2 = new Float64Array(n);
  let query = 0;
  return {
    cell,
    nearest(x, y, tieTol) {
      // query cell, relative to the grid's origin cell
      const qx = cx(x) - lo0, qy = cy(y) - lo1, I = hi0 - lo0, J = hi1 - lo1, tag = query++;
      let count = 0, minD = Infinity;
      for (let k = 0; ; k++) {
        const ia = Math.max(qx - k, 0), ib = Math.min(qx + k, I);
        const ja = Math.max(qy - k, 0), jb = Math.min(qy + k, J);
        // the ring at Chebyshev distance k, clipped: its two rows, then its two columns
        for (let i = ia; i <= ib; i++) {
          for (let j = ja; j <= jb; j++) {
            if (k > 0 && i !== qx - k && i !== qx + k && j !== qy - k && j !== qy + k) {
              j = qy + k - 1; // jump to the ring's far row
              continue;
            }
            const c = i * W + j;
            for (let t = cellStart[c], te = cellStart[c + 1]; t < te; t++) {
              const s = cellItems[t];
              if (stamp[s] === tag) continue;
              stamp[s] = tag;
              let D;
              if (!(sL2[s] > 0)) D = Infinity;
              else {
                const u = Math.max(0, Math.min(1, ((x - px[s]) * ex[s] + (y - py[s]) * ey[s]) / sL2[s]));
                D = (px[s] + u * ex[s] - x) ** 2 + (py[s] + u * ey[s] - y) ** 2;
              }
              idx[count] = s;
              d2[count++] = D;
              if (D < minD) minD = D;
            }
          }
        }
        const reach = k * cell;
        if (minD + tieTol < reach * reach) break;
        if (qx - k <= 0 && qx + k >= I && qy - k <= 0 && qy + k >= J) break; // all visited
      }
      if (minD === Infinity) return 0;
      // pickSegment's rule on the flat arrays
      let best = 0, bestLine = -Infinity;
      for (let t = 0; t < count; t++) {
        if (d2[t] > minD + tieTol) continue;
        const s = idx[t], line = ((x - px[s]) * ey[s] - (y - py[s]) * ex[s]) / sL[s];
        if (line > bestLine || (line === bestLine && s < best)) { best = s; bestLine = line; }
      }
      return best;
    },
  };
}
