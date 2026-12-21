// The shortest distance between the boundaries of two region lists, on the stored curves:
// lines, arcs (`{to, via}`) and cubics (`{to, c1, c2}`). contour-ops.js's profileDistance
// decides overlap first (a boolean) and calls boundaryDistance only for shapes that do
// not overlap, where the gap between them IS the gap between their boundaries.
//
// Line and arc pairs are closed-form: the minimum of a distance between two compact
// pieces lies at an end of one of them, at a crossing (distance 0), or at a pair of
// interior points joined square to both — for a line and an arc that is the arc point on
// the circle's radius square to the line, for two arcs the points on the line of centres.
// A pair with a cubic is subdivided: a cubic piece lies within `e` of its chord (e = the
// farther control point's distance from the chord segment — the convex hull property),
// so the chord's closed-form distance less `e` bounds the piece from below, and any pair
// of curve points bounds the answer from above. Pieces are split until no pair can beat
// the best found by more than DIST_TOL.
//
// Pure leaf: DOM-free, node:-free, paper-free.
import { arcGeometry, tessellateContour } from "./profile.js";
import { cubicAt } from "./contour-corners.js";

const DIST_TOL = 1e-5;          // mm: how far below the reported distance the true one may lie
const MAX_SPLIT_DEPTH = 48;     // per cubic: 2^-48 of its parameter range
const TWO_PI = 2 * Math.PI;
const SCANLINE_SEGS = 64;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// ── primitives ──────────────────────────────────────────────────────────────────

const line = (p, q) => ({ kind: "line", p, q });

function primitivesOf(regions) {
  const out = [];
  for (const rg of regions) {
    for (const contour of [rg.outer, ...rg.holes]) {
      let from = contour.start;
      for (const s of contour.segments) {
        if (s.c1) out.push({ kind: "cubic", p0: from, c1: s.c1, c2: s.c2, p1: s.to });
        else if (s.via) {
          const g = arcGeometry(from, s.via, s.to);
          out.push(g ? { kind: "arc", p: from, q: s.to, c: [g.cx, g.cy], r: g.r, a0: g.a0, dA: g.dA } : line(from, s.to));
        } else if (dist(from, s.to) > 0) out.push(line(from, s.to));
        from = s.to;
      }
    }
  }
  return out;
}

// Is the direction at angle `ang` (radians) inside the arc's sweep?
function inSweep(arc, ang) {
  let d = arc.dA >= 0 ? ang - arc.a0 : arc.a0 - ang;
  d %= TWO_PI;
  if (d < 0) d += TWO_PI;
  return d <= Math.abs(arc.dA) + 1e-12 || d >= TWO_PI - 1e-12;
}
const arcPoint = (arc, ang) => [arc.c[0] + arc.r * Math.cos(ang), arc.c[1] + arc.r * Math.sin(ang)];

function primBox(x) {
  const pts = x.kind === "cubic" ? [x.p0, x.c1, x.c2, x.p1] : [x.p, x.q];
  if (x.kind === "arc")
    for (let i = 0; i < 4; i++) { const ang = (i * Math.PI) / 2; if (inSweep(x, ang)) pts.push(arcPoint(x, ang)); }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [px, py] of pts) { x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); }
  return [x0, y0, x1, y1];
}
const boxGap = (A, B) => Math.hypot(Math.max(0, A[0] - B[2], B[0] - A[2]), Math.max(0, A[1] - B[3], B[1] - A[3]));

// ── closed-form distances: each returns { d, a, b } with a on the first piece ───────

function pointLine(p, x) {
  const v = sub(x.q, x.p), L2 = dot(v, v);
  const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, x.p), v) / L2)) : 0;
  const q = lerp(x.p, x.q, t);
  return { d: dist(p, q), a: p, b: q };
}

function pointArc(p, x) {
  const v = sub(p, x.c), L = Math.hypot(v[0], v[1]);
  if (L > 0) {
    const ang = Math.atan2(v[1], v[0]);
    if (inSweep(x, ang)) { const q = arcPoint(x, ang); return { d: Math.abs(L - x.r), a: p, b: q }; }
  }
  const dp = dist(p, x.p), dq = dist(p, x.q);
  return dp <= dq ? { d: dp, a: p, b: x.p } : { d: dq, a: p, b: x.q };
}

const pointPrim = (p, x) => (x.kind === "arc" ? pointArc(p, x) : pointLine(p, x));
const better = (best, c) => (c.d < best.d ? c : best);
const swap = (r) => ({ d: r.d, a: r.b, b: r.a });

function lineLine(x, y) {
  const r = sub(x.q, x.p), s = sub(y.q, y.p), den = cross(r, s);
  if (den !== 0) {
    const w = sub(y.p, x.p), t = cross(w, s) / den, u = cross(w, r) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) { const pt = lerp(x.p, x.q, t); return { d: 0, a: pt, b: pt }; }
  }
  let best = pointLine(x.p, y);
  best = better(best, pointLine(x.q, y));
  best = better(best, swap(pointLine(y.p, x)));
  return better(best, swap(pointLine(y.q, x)));
}

function lineArc(x, y) {
  let best = pointArc(x.p, y);
  best = better(best, pointArc(x.q, y));
  best = better(best, swap(pointLine(y.p, x)));
  best = better(best, swap(pointLine(y.q, x)));
  const v = sub(x.q, x.p), L2 = dot(v, v);
  if (!(L2 > 0)) return best;
  // The foot of the centre on the line; the arc points square to the line lie on the
  // centre's normal through it, and the line crosses the circle around it.
  const tf = dot(sub(y.c, x.p), v) / L2, foot = lerp(x.p, x.q, tf);
  const n = sub(foot, y.c), h = Math.hypot(n[0], n[1]);
  const nAng = h > 0 ? Math.atan2(n[1], n[0]) : Math.atan2(v[0], -v[1]);
  for (const ang of [nAng, nAng + Math.PI]) {
    if (!inSweep(y, ang)) continue;
    const P = arcPoint(y, ang), t = dot(sub(P, x.p), v) / L2;
    if (t >= 0 && t <= 1) best = better(best, { d: dist(lerp(x.p, x.q, t), P), a: lerp(x.p, x.q, t), b: P });
  }
  if (h <= y.r) {
    const half = Math.sqrt(y.r * y.r - h * h) / Math.sqrt(L2);
    for (const t of [tf - half, tf + half]) {
      if (t < 0 || t > 1) continue;
      const P = lerp(x.p, x.q, t);
      if (inSweep(y, Math.atan2(P[1] - y.c[1], P[0] - y.c[0]))) return { d: 0, a: P, b: P };
    }
  }
  return best;
}

function arcArc(x, y) {
  let best = pointArc(x.p, y);
  best = better(best, pointArc(x.q, y));
  best = better(best, swap(pointArc(y.p, x)));
  best = better(best, swap(pointArc(y.q, x)));
  const w = sub(y.c, x.c), D = Math.hypot(w[0], w[1]);
  if (!(D > 0)) return best;                        // concentric: an end decides it
  const u = Math.atan2(w[1], w[0]);
  for (const ax of [u, u + Math.PI]) {
    if (!inSweep(x, ax)) continue;
    for (const ay of [u, u + Math.PI]) {
      if (!inSweep(y, ay)) continue;
      const P = arcPoint(x, ax), Q = arcPoint(y, ay);
      best = better(best, { d: dist(P, Q), a: P, b: Q });
    }
  }
  if (D <= x.r + y.r && D >= Math.abs(x.r - y.r)) {
    const along = (x.r * x.r - y.r * y.r + D * D) / (2 * D), off = Math.sqrt(Math.max(0, x.r * x.r - along * along));
    const m = [x.c[0] + (w[0] * along) / D, x.c[1] + (w[1] * along) / D];
    for (const sgn of [1, -1]) {
      const P = [m[0] - (sgn * w[1] * off) / D, m[1] + (sgn * w[0] * off) / D];
      if (inSweep(x, Math.atan2(P[1] - x.c[1], P[0] - x.c[0])) && inSweep(y, Math.atan2(P[1] - y.c[1], P[0] - y.c[0])))
        return { d: 0, a: P, b: P };
    }
  }
  return best;
}

function exact(x, y) {
  if (x.kind === "line") return y.kind === "line" ? lineLine(x, y) : lineArc(x, y);
  return y.kind === "line" ? swap(lineArc(y, x)) : arcArc(x, y);
}

// ── cubics: subdivision against chords ────────────────────────────────────────────

function cubicPiece(p0, c1, c2, p1, depth) {
  const chord = line(p0, p1);
  const e = Math.max(pointLine(c1, chord).d, pointLine(c2, chord).d);
  return { kind: "cubic", p0, c1, c2, p1, chord, e, depth };
}
function splitPiece(x) {
  const ab = lerp(x.p0, x.c1, 0.5), bc = lerp(x.c1, x.c2, 0.5), cd = lerp(x.c2, x.p1, 0.5);
  const abc = lerp(ab, bc, 0.5), bcd = lerp(bc, cd, 0.5), m = lerp(abc, bcd, 0.5);
  return [cubicPiece(x.p0, ab, abc, m, x.depth + 1), cubicPiece(m, bcd, cd, x.p1, x.depth + 1)];
}
// The curve point at the chord point `q`'s fraction along the chord: a real point of the
// piece, near q once the piece is flat.
function onCurve(x, q) {
  const v = sub(x.p1, x.p0), L2 = dot(v, v);
  const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(q, x.p0), v) / L2)) : 0.5;
  return cubicAt(x.p0, x.c1, x.c2, x.p1, t);
}

function refine(X, Y, best) {
  const wrap = (x) => (x.kind === "cubic" ? cubicPiece(x.p0, x.c1, x.c2, x.p1, 0) : x);
  const stack = [[wrap(X), wrap(Y)]];
  while (stack.length) {
    const [x, y] = stack.pop();
    const cx = x.kind === "cubic", cy = y.kind === "cubic";
    const lb = exact(cx ? x.chord : x, cy ? y.chord : y);
    if (lb.d - (cx ? x.e : 0) - (cy ? y.e : 0) >= best.d - DIST_TOL) continue;
    // An upper bound from real curve points.
    const A = cx ? onCurve(x, lb.a) : lb.a, B = cy ? onCurve(y, lb.b) : lb.b;
    if (cx && cy) best = better(best, { d: dist(A, B), a: A, b: B });
    else if (cx) best = better(best, pointPrim(A, y));
    else best = better(best, swap(pointPrim(B, x)));
    // Split the coarser cubic piece.
    const splitX = cx && x.depth < MAX_SPLIT_DEPTH && (!cy || x.e >= y.e || y.depth >= MAX_SPLIT_DEPTH);
    const splitY = !splitX && cy && y.depth < MAX_SPLIT_DEPTH;
    if (splitX) for (const h of splitPiece(x)) stack.push([h, y]);
    else if (splitY) for (const h of splitPiece(y)) stack.push([x, h]);
  }
  return best;
}

// ── the pair search ─────────────────────────────────────────────────────────────
//
// The pairs are visited in ascending order of their boxes' gap, ties by (i, j), until the
// next gap cannot beat the best distance found by more than DIST_TOL. Rather than list
// and sort all nA × nB pairs (which took ~100 bytes a pair), each side's primitives go in a
// box tree and a best-first search pops node pairs and primitive pairs from one queue: a
// node pair's key bounds every primitive pair under it from below, so the primitive pairs
// come off the queue in exactly the sorted order, and the search stops at the same pair.
// Memory is the two trees plus the queue.

// A box tree over `boxes` (one per primitive, index = primitive index), split at the
// median of the longer axis down to single primitives. Each node: { box, lo, kids } or
// { box, lo, leaf } where `lo` is the smallest primitive index under it.
function boxTree(boxes) {
  const build = (idx) => {
    if (idx.length === 1) return { box: boxes[idx[0]], lo: idx[0], leaf: idx[0] };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, lo = Infinity;
    for (const i of idx) {
      const b = boxes[i];
      x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
      lo = Math.min(lo, i);
    }
    const ax = x1 - x0 >= y1 - y0 ? 0 : 1;
    const mid = (i) => boxes[i][ax] + boxes[i][ax + 2];
    idx.sort((p, q) => mid(p) - mid(q) || p - q);
    const h = idx.length >> 1;
    return { box: [x0, y0, x1, y1], lo, kids: [build(idx.slice(0, h)), build(idx.slice(h))] };
  };
  return build(boxes.map((_, i) => i));
}

// A node pair's queue key must not exceed any primitive pair's under it. The gap of the
// enclosing boxes is no larger in exact arithmetic; shaving it by a relative 1e-12 (and
// one denormal) keeps that true through Math.hypot's rounding too. Popping a node early
// only expands it early — the primitive pairs still come off in their own order.
const nodeKey = (A, B) => { const g = boxGap(A, B); return g - g * 1e-12 - Number.MIN_VALUE; };

// A binary min-heap of [key, i, j, nodeA, nodeB] ordered by (key, i, j).
const before = (p, q) => p[0] < q[0] || (p[0] === q[0] && (p[1] < q[1] || (p[1] === q[1] && p[2] < q[2])));
function heapPush(h, e) {
  let k = h.length;
  h.push(e);
  while (k > 0) {
    const up = (k - 1) >> 1;
    if (!before(h[k], h[up])) break;
    [h[k], h[up]] = [h[up], h[k]];
    k = up;
  }
}
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    for (let k = 0; ;) {
      const l = 2 * k + 1, r = l + 1;
      let m = k;
      if (l < h.length && before(h[l], h[m])) m = l;
      if (r < h.length && before(h[r], h[m])) m = r;
      if (m === k) break;
      [h[k], h[m]] = [h[m], h[k]];
      k = m;
    }
  }
  return top;
}

// The closest pair of points between the boundaries of two non-empty region lists:
// { distance, a, b }, a on the first. `stats`, when given, is filled with the primitive
// pairs measured (`pairs`) and the queue's largest size (`queuePeak`) — for tests.
export function boundaryDistance(regionsA, regionsB, { stats } = {}) {
  const A = primitivesOf(regionsA), B = primitivesOf(regionsB);
  let best = { d: Infinity, a: null, b: null };
  let pairs = 0, queuePeak = 0;
  if (A.length && B.length) {
    const boxesA = A.map(primBox), boxesB = B.map(primBox);
    const ta = boxTree(boxesA), tb = boxTree(boxesB);
    const push = (na, nb) => {
      if (na.leaf !== undefined && nb.leaf !== undefined) heapPush(queue, [boxGap(boxesA[na.leaf], boxesB[nb.leaf]), na.leaf, nb.leaf, null, null]);
      else heapPush(queue, [nodeKey(na.box, nb.box), na.lo, nb.lo, na, nb]);
    };
    const queue = [];
    push(ta, tb);
    while (queue.length) {
      queuePeak = Math.max(queuePeak, queue.length);
      const [gap, i, j, na, nb] = heapPop(queue);
      if (gap >= best.d - DIST_TOL && best.a) break;
      if (na) {
        // Split the node with the larger box (any node that is not a leaf).
        const area = (n) => (n.box[2] - n.box[0]) * (n.box[3] - n.box[1]);
        const splitA = nb.leaf !== undefined || (na.leaf === undefined && area(na) >= area(nb));
        if (splitA) for (const k of na.kids) push(k, nb);
        else for (const k of nb.kids) push(na, k);
        continue;
      }
      pairs++;
      const x = A[i], y = B[j];
      best = x.kind === "cubic" || y.kind === "cubic" ? refine(x, y, best) : better(best, exact(x, y));
    }
  }
  if (stats) { stats.pairs = pairs; stats.queuePeak = queuePeak; }
  return { distance: best.d, a: best.a, b: best.b };
}

// A point strictly inside a non-empty region list: the middle of the widest run a
// horizontal line through the middle of a region's bounds spends inside it (outer and
// holes under the even-odd rule). Measured on the tessellated rings, so the point sits
// well inside the run, not on its curved ends.
export function interiorPoint(regions) {
  let best = null;
  for (const rg of regions) {
    const rings = [rg.outer, ...rg.holes].map((c) => tessellateContour(c, SCANLINE_SEGS));
    let y0 = Infinity, y1 = -Infinity;
    for (const [, y] of rings[0]) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const y = (y0 + y1) / 2, xs = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        if ((p[1] <= y) !== (q[1] <= y)) xs.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
      }
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2)
      if (!best || xs[i + 1] - xs[i] > best.w) best = { w: xs[i + 1] - xs[i], point: [(xs[i] + xs[i + 1]) / 2, y] };
  }
  return best ? best.point : [regions[0].outer.start[0], regions[0].outer.start[1]];
}
