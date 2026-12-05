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

// One region's loops: { outer (CCW), holes (CW) }, closing duplicate dropped, or null
// if the section is not exactly one outer loop with non-degenerate loops.
function regionLoops(cs, lenTol, areaEps) {
  const outers = [], holes = [];
  for (const poly of cs.toPolygons()) {
    let loop = poly.map((p) => [p[0], p[1]]);
    if (loop.length > 1) {
      const a = loop[0], b = loop[loop.length - 1];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= lenTol) loop = loop.slice(0, -1);
    }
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
export function stitchRimRound(wasm, cs, { z0, h, top, bottom, profile, arcSegs } = {}) {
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
    let j0 = 0, bd = Infinity;
    Bp.forEach((p, j) => {
      const d = Math.hypot(p[0] - Ap[0][0], p[1] - Ap[0][1]);
      if (d < bd) { bd = d; j0 = j; }
    });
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
      const st0 = regionLoops(region, lenTol, areaEps);
      if (!st0) return null;
      const stations = [[st0.outer, ...st0.holes]];
      for (let i = 1; i < n; i++) {
        let off = null, parts = null;
        try {
          off = region.offset(-profile[i].inset, "Round", 2, arcSegs);
          parts = off.decompose();
          if (parts.length !== 1) return null;
          const s = regionLoops(parts[0], lenTol, areaEps);
          if (!s || s.holes.length !== st0.holes.length) return null;
          const prev = stations[i - 1];
          const holes = matchHoles(prev.slice(1), s.holes);
          if (!holes) return null;
          stations.push([s.outer, ...holes]);
        } finally {
          off?.delete?.();
          if (parts) for (const p of parts) p.delete?.();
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
// max(r, mean segment length), each segment listed in every cell its bounding box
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
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, tot = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    tot += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  const cell = Math.max(r, tot / Math.max(n, 1), 1e-9 * Math.hypot(maxX - minX, maxY - minY), 1e-12);
  const pad = 1e-6 * cell;
  const cx = (x) => Math.floor((x - minX) / cell), cy = (y) => Math.floor((y - minY) / cell);
  const lo = [cx(minX - pad), cy(minY - pad)], hi = [cx(maxX + pad), cy(maxY + pad)];
  const W = hi[1] - lo[1] + 1;
  const key = (i, j) => (i - lo[0]) * W + (j - lo[1]);
  const cells = new Map();
  for (let s = 0; s < n; s++) {
    const p = ring[s], q = ring[(s + 1) % n];
    const i0 = cx(Math.min(p[0], q[0]) - pad), i1 = cx(Math.max(p[0], q[0]) + pad);
    const j0 = cy(Math.min(p[1], q[1]) - pad), j1 = cy(Math.max(p[1], q[1]) + pad);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const kk = key(i, j);
        const list = cells.get(kk);
        if (list) list.push(s);
        else cells.set(kk, [s]);
      }
  }
  const stamp = new Int32Array(n).fill(-1);
  const idx = new Int32Array(n), d2 = new Float64Array(n);
  let query = 0;
  return {
    cell,
    nearest(x, y, tieTol) {
      const qx = cx(x), qy = cy(y), tag = query++;
      let count = 0, minD = Infinity;
      const visit = (i, j) => {
        const list = cells.get(key(i, j));
        if (!list) return;
        for (const s of list) {
          if (stamp[s] === tag) continue;
          stamp[s] = tag;
          const D = segD2(ring, s, x, y);
          idx[count] = s;
          d2[count++] = D;
          if (D < minD) minD = D;
        }
      };
      for (let k = 0; ; k++) {
        const ia = Math.max(qx - k, lo[0]), ib = Math.min(qx + k, hi[0]);
        const ja = Math.max(qy - k, lo[1]), jb = Math.min(qy + k, hi[1]);
        if (k === 0) {
          if (ia <= ib && ja <= jb) visit(qx, qy);
        } else {
          // the ring's rows (top and bottom) and its columns between them, clipped
          if (qy - k >= lo[1]) for (let i = ia; i <= ib; i++) visit(i, qy - k);
          if (qy + k <= hi[1]) for (let i = ia; i <= ib; i++) visit(i, qy + k);
          const ja2 = Math.max(qy - k + 1, lo[1]), jb2 = Math.min(qy + k - 1, hi[1]);
          if (qx - k >= lo[0]) for (let j = ja2; j <= jb2; j++) visit(qx - k, j);
          if (qx + k <= hi[0]) for (let j = ja2; j <= jb2; j++) visit(qx + k, j);
        }
        const reach = k * cell;
        if (minD + tieTol < reach * reach) break;
        if (qx - k <= lo[0] && qx + k >= hi[0] && qy - k <= lo[1] && qy + k >= hi[1]) break; // all visited
      }
      return minD === Infinity ? 0 : pickSegment(ring, idx, d2, count, minD, x, y, tieTol);
    },
  };
}
