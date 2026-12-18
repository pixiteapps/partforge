// Variable-width stroke: an open path whose width eases between [t, width] stops.
//
// Each side of the stroke is the curve q(τ) = P(τ) + n(τ)·w(t(τ))/2, where P is the
// path, n its right-hand unit normal, and t the path fraction by arc length. q is a
// smooth function of the segment parameter τ even where the side folds over (a width
// past the curve's radius makes a cusp in the CURVE, not in the function), so it is
// fitted per span by cubic Hermite pieces — end points and end derivatives of q — split
// in half until every piece is within OFFSET_TOL of q at matching parameters (an upper
// bound on the distance to the true side). Spans break at every source segment end and
// at every stop position, where w is only C1. A constant stop list takes this path too:
// the outline is cubics, never exact arcs.
//
// The two sides, the joins at interior corners and the end caps are assembled exactly as
// stroke-outline.js does for a constant width — the right side of the path, the end cap
// at the end's own width, the right side of the reversed path, the start cap — and the
// ring is resolved with resolveCurveFill under the nonzero rule.
//
// Pure leaf: DOM-free, node:-free.
import { _joinSegs } from "./contour-offset.js";
import { SMOOTH_JOINT_DEG, segTangent, cubicAt, cubicDeriv } from "./contour-corners.js";
import { OFFSET_TOL, arcGeometry, closeContourGap, reverseContour } from "./profile.js";
import { resolveCurveFill } from "./curve-fill.js";
import { chainParts, capSegments } from "./stroke-outline.js";

const JOIN_EPS = 1e-6;
const FIT_TOL = OFFSET_TOL / 2;               // headroom: the error is sampled, not bounded
const FIT_SAMPLES = 16;
const MAX_DEPTH = 14;
const MAX_ARC_SPAN = Math.PI / 2;
const DIFF_STEP = 1e-6;                       // in segment-parameter units
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const scl = (v, s) => [v[0] * s, v[1] * s];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rightOf = ([x, y]) => [y, -x];        // matches stroke-outline.js and contour-offset.js

// The width at path fraction t: constant before the first stop and after the last, eased
// by smoothstep between neighbours.
function widthAt(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [tb, wb] = stops[i];
    if (t <= tb) {
      const [ta, wa] = stops[i - 1], u = (t - ta) / (tb - ta);
      return wa + (wb - wa) * u * u * (3 - 2 * u);
    }
  }
  return stops.at(-1)[1];
}

// 8-point Gauss–Legendre on [-1, 1].
const GL_X = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
  0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.1012285362903763, 0.2223810344533745, 0.3137066392755431, 0.3626837833783620,
  0.3626837833783620, 0.3137066392755431, 0.2223810344533745, 0.1012285362903763];
const GL_PANELS = 8;

// One source segment as functions of τ in [0, 1]: point, derivative, arc length from τ = 0
// (`lengthTo`) and the τ at a given arc length (`paramAt`).
function segmentCurve(from, s) {
  if (s.c1) {
    const at = (t) => cubicAt(from, s.c1, s.c2, s.to, t);
    const deriv = (t) => cubicDeriv(from, s.c1, s.c2, s.to, t);
    const speed = (t) => Math.hypot(...deriv(t));
    const lengthTo = (tau) => {
      let sum = 0;
      const h = tau / GL_PANELS;
      for (let p = 0; p < GL_PANELS; p++) {
        const mid = (p + 0.5) * h;
        for (let i = 0; i < 8; i++) sum += GL_W[i] * speed(mid + (GL_X[i] * h) / 2);
      }
      return (sum * h) / 2;
    };
    const length = lengthTo(1);
    const paramAt = (len) => {
      let lo = 0, hi = 1;
      for (let i = 0; i < 60 && hi - lo > 1e-14; i++) {
        const m = (lo + hi) / 2;
        if (lengthTo(m) < len) lo = m; else hi = m;
      }
      return (lo + hi) / 2;
    };
    return { at, deriv, length, lengthTo, paramAt, isArc: false };
  }
  const g = s.via ? arcGeometry(from, s.via, s.to) : null;
  if (g) {
    const { cx, cy, r, a0, dA } = g;
    const at = (t) => (t === 1 ? [s.to[0], s.to[1]] : [cx + r * Math.cos(a0 + t * dA), cy + r * Math.sin(a0 + t * dA)]);
    const deriv = (t) => [-r * dA * Math.sin(a0 + t * dA), r * dA * Math.cos(a0 + t * dA)];
    const length = r * Math.abs(dA);
    return { at, deriv, length, lengthTo: (t) => t * length, paramAt: (len) => len / length, isArc: true, sweep: Math.abs(dA) };
  }
  const d = sub(s.to, from), length = Math.hypot(d[0], d[1]);
  const at = (t) => (t === 1 ? [s.to[0], s.to[1]] : add(from, scl(d, t)));
  return { at, deriv: () => d, length, lengthTo: (t) => t * length, paramAt: (len) => len / length, isArc: false };
}

// Fit the side curve q on [a, b] by cubic Hermite pieces, appending them to `out`.
function fitSide(q, qd, a, b, depth, out) {
  const h = b - a, p0 = q(a), p1 = q(b);
  const c1 = add(p0, scl(qd(a), h / 3)), c2 = sub(p1, scl(qd(b), h / 3));
  let worst = 0;
  for (let i = 1; i < FIT_SAMPLES; i++) {
    const u = i / FIT_SAMPLES;
    worst = Math.max(worst, dist(cubicAt(p0, c1, c2, p1, u), q(a + h * u)));
    if (worst > FIT_TOL) break;
  }
  if (worst > FIT_TOL && depth < MAX_DEPTH) {
    const m = (a + b) / 2;
    fitSide(q, qd, a, m, depth + 1, out);
    fitSide(q, qd, m, b, depth + 1, out);
    return;
  }
  out.push({ to: p1, c1, c2 });
}

// The right-hand side of one segment at half width halfAt(t), t the path fraction. `s0`
// is the arc length before the segment, `total` the path's.
function offsetTaperedSegment(from, seg, s0, total, stops, halfAt) {
  const C = segmentCurve(from, seg);
  const tanAt = (tau) => {
    const d = C.deriv(tau), L = Math.hypot(d[0], d[1]);
    if (L > 1e-12) return [d[0] / L, d[1] / L];
    return segTangent(from, seg, tau < 0.5);                   // a cubic's degenerate end
  };
  const q = (tau) => add(C.at(tau), scl(rightOf(tanAt(tau)), halfAt((s0 + C.lengthTo(tau)) / total)));
  const qd = (tau) => {
    const e = DIFF_STEP;
    if (tau - e < 0) return scl(add(add(scl(q(tau), -3), scl(q(tau + e), 4)), scl(q(tau + 2 * e), -1)), 1 / (2 * e));
    if (tau + e > 1) return scl(add(add(scl(q(tau), 3), scl(q(tau - e), -4)), q(tau - 2 * e)), 1 / (2 * e));
    return scl(sub(q(tau + e), q(tau - e)), 1 / (2 * e));
  };
  // Span breaks: the stop positions inside this segment, and quarter-turn arc pieces.
  const breaks = new Set([0, 1]);
  for (const [t] of stops) {
    const len = t * total - s0;
    if (len > 1e-9 && len < C.length - 1e-9) breaks.add(C.paramAt(len));
  }
  if (C.isArc) {
    const n = Math.ceil(C.sweep / MAX_ARC_SPAN - 1e-9);
    for (let i = 1; i < n; i++) breaks.add(i / n);
  }
  const taus = [...breaks].sort((x, y) => x - y);
  const segments = [];
  for (let i = 1; i < taus.length; i++) fitSide(q, qd, taus[i - 1], taus[i], 0, segments);
  return { start: q(0), segments, length: C.length };
}

// The right-hand side of an OPEN chain, joining at interior vertices. Mirrors
// stroke-outline.js's offsetOpenChain (gap side gets a join, overlap side a bevel the
// winding rule then cancels), with the half width read at each vertex's own t. A
// smooth vertex with a gap between the pieces is bridged by a line.
function offsetTaperedChain(contour, stops, corners) {
  const { segs, froms } = chainParts(contour);
  if (segs.length === 0) return null;
  const curves = segs.map((s, i) => segmentCurve(froms[i], s));
  const total = curves.reduce((acc, c) => acc + c.length, 0);
  if (!(total > 0)) return null;
  const halfAt = (t) => widthAt(stops, Math.min(1, Math.max(0, t))) / 2;
  const pieces = [];
  let s0 = 0;
  for (let i = 0; i < segs.length; i++) {
    pieces.push(offsetTaperedSegment(froms[i], segs[i], s0, total, stops, halfAt));
    s0 += curves[i].length;
  }
  const out = [];
  s0 = 0;
  for (let i = 0; i < pieces.length; i++) {
    if (i > 0) {
      s0 += pieces[i - 1].length;
      const aEnd = pieces[i - 1].segments.at(-1).to, bStart = pieces[i].start;
      const inTan = segTangent(froms[i - 1], segs[i - 1], false);
      const outTan = segTangent(froms[i], segs[i], true);
      const turn = cross(inTan, outTan);
      const turnDeg = (Math.atan2(Math.abs(turn), Math.max(-1, Math.min(1, dot(inTan, outTan)))) * 180) / Math.PI;
      if (dist(aEnd, bStart) > JOIN_EPS) {
        if (turnDeg >= SMOOTH_JOINT_DEG && (turn > 0 || turn === 0))
          out.push(..._joinSegs(froms[i], aEnd, bStart, inTan, outTan, halfAt(s0 / total), corners));
        else out.push({ to: [bStart[0], bStart[1]] });
      }
    }
    out.push(...pieces[i].segments);
  }
  return { start: pieces[0].start, segments: out };
}

// An open path { start, segments } stroked with { width: [[t, w], ...], cap, join } → its
// filled area as [{ outer, holes }]; [] for a path with no length. `width` is a validated,
// strictly increasing stop list (pathProfile.stroke checks it). Like strokeRegions it does
// not throw on fold-over or self-crossing.
export function taperedStrokeRegions(contour, { width: stops, cap, join }) {
  const fwd = offsetTaperedChain(contour, stops, join);
  const revStops = stops.map(([t, w]) => [1 - t, w]).reverse();
  const rev = offsetTaperedChain(reverseContour(contour), revStops, join);
  if (!fwd || !rev) return [];

  const { segs, froms, end } = chainParts(contour);
  const endTan = segTangent(froms.at(-1), segs.at(-1), false);
  const startTanIn = segTangent(contour.start, segs[0], true);
  const startTanOut = [-startTanIn[0], -startTanIn[1]];
  const h0 = widthAt(stops, 0) / 2, h1 = widthAt(stops, 1) / 2;

  const ring = {
    start: fwd.start,
    segments: [
      ...fwd.segments,
      ...capSegments(end, endTan, h1, cap, rev.start),
      ...rev.segments,
      ...capSegments(contour.start, startTanOut, h0, cap, fwd.start),
    ],
  };
  return resolveCurveFill([closeContourGap(ring)], { fillRule: "nonzero" });
}
