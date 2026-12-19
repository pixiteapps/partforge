// The pieces both stroke builders share: stroke-outline.js (a constant width, offset by
// contour-offset.js) and stroke-taper.js (a width that eases between stops). Neither of
// those imports the other; both import this.
//
// Pure leaf: DOM-free, node:-free.
import { _joinSegs, validateRawOffset } from "./contour-offset.js";
import { SMOOTH_JOINT_DEG, segTangent } from "./contour-corners.js";
import { resolveOffsetWinding, CHAIN_INCOMPLETE_MESSAGE } from "./contour-winding.js";
import { closeContourGap } from "./profile.js";
import { resolveCurveFill } from "./curve-fill.js";

export const JOIN_EPS = 1e-6;
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const scl = (v, s) => [v[0] * s, v[1] * s];
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const rightOf = ([x, y]) => [y, -x];        // matches contour-offset.js:31 exactly
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

// The parameters strictly inside a cubic where its derivative vanishes — a cusp, where the
// path stops and turns back (by exactly 180 degrees: on either side the tangent is ±B'').
// B'(t)/3 = A t² + B t + C per coordinate; a root of either coordinate's quadratic is a
// stationary point when the whole derivative is numerically zero there.
const STATIONARY_REL = 1e-9;                   // |B'| below this × the control polygon's length
const STATIONARY_END = 1e-6;                   // a root this close to an end IS that end
function stationaryParams(p0, c1, c2, p1) {
  const d0 = sub(c1, p0), d1 = sub(c2, c1), d2 = sub(p1, c2);
  const scale = Math.hypot(...d0) + Math.hypot(...d1) + Math.hypot(...d2);
  if (!(scale > 0)) return [];
  const A = add(sub(d0, scl(d1, 2)), d2), B = scl(sub(d1, d0), 2);
  const deriv = (t) => add(add(scl(A, t * t), scl(B, t)), d0);
  const roots = [];
  for (const i of [0, 1]) {
    const a = A[i], b = B[i], c = d0[i];
    if (Math.abs(a) > 1e-12 * scale) {
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      roots.push((-b - sq) / (2 * a), (-b + sq) / (2 * a));
    } else if (Math.abs(b) > 1e-12 * scale) roots.push(-c / b);
  }
  const ts = [];
  for (const t of roots.sort((x, y) => x - y)) {
    if (!(t > STATIONARY_END && t < 1 - STATIONARY_END)) continue;
    if (Math.hypot(...deriv(t)) > STATIONARY_REL * scale) continue;
    if (ts.length && t - ts.at(-1) < STATIONARY_END) continue;
    ts.push(t);
  }
  return ts;
}

// A cubic split at its stationary points (de Casteljau).
function splitAtStationary(from, s, ts) {
  const out = [];
  let p0 = from, c1 = s.c1, c2 = s.c2, t0 = 0;
  for (const t of ts) {
    const u = (t - t0) / (1 - t0);             // t in the remaining piece's own parameter
    const lerp = (a, b) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    const p01 = lerp(p0, c1), p12 = lerp(c1, c2), p23 = lerp(c2, s.to);
    const p012 = lerp(p01, p12), p123 = lerp(p12, p23), mid = lerp(p012, p123);
    out.push({ to: mid, c1: p01, c2: p012 });
    p0 = mid; c1 = p123; c2 = p23; t0 = t;
  }
  out.push({ to: s.to, c1, c2 });
  return out;
}

// The path with every cubic split where its derivative vanishes, so a cusp becomes a vertex
// the joins (and their 180-degree reversal handling) see, rather than a turn inside one
// segment that the offset steps straight past. Both stroke builders call this FIRST, before
// they reverse the path, so the two sides meet at one cusp point, bit for bit. A path with
// no such point is returned as it is — the same object — and strokes exactly as before.
export function splitAtCusps(contour) {
  let segments = null, p = contour.start;
  contour.segments.forEach((s, i) => {
    const ts = s.c1 ? stationaryParams(p, s.c1, s.c2, s.to) : [];
    if (ts.length && !segments) segments = contour.segments.slice(0, i);
    if (segments) segments.push(...(ts.length ? splitAtStationary(p, s, ts) : [s]));
    p = s.to;
  });
  return segments ? { start: contour.start, segments } : contour;
}

// Each segment's start point, with zero-length lines dropped (no direction, so
// no offset).
export function chainParts(contour) {
  const segs = [], froms = [];
  let p = contour.start;
  for (const s of contour.segments) {
    if (s.c1 || s.via || dist(p, s.to) > 1e-9) { segs.push(s); froms.push(p); }
    p = s.to;
  }
  return { segs, froms, end: p };
}

// Bridge to `to` around the path endpoint `tip`, where `tangent` points OUT of
// the path at that end and `hw` is the half stroke width at that end. The current
// position on entry is tip + hw*rightOf(tangent).
export function capSegments(tip, tangent, hw, linecap, to) {
  if (linecap === "round") return [{ via: add(tip, scl(tangent, hw)), to }];
  if (linecap === "square") {
    const ext = scl(tangent, hw), n = scl(rightOf(tangent), hw);
    return [{ to: add(add(tip, n), ext) }, { to: add(sub(tip, n), ext) }, { to }];
  }
  return [{ to }];                                            // butt
}

// The segments that join the right-hand offset of segment i-1 (ending at `aEnd`) to that
// of segment i (starting at `bStart`) at their shared vertex, for a half width `hw` > 0.
// Mirrors _offsetContour's join decision: at a sharp vertex the gap side gets a join in
// the `corners` style and the overlap side a line the winding rule then cancels. At a
// smooth vertex (a turn under SMOOTH_JOINT_DEG) nothing is joined; `bridgeSmooth` says
// whether a gap there is closed by a line (the tapered builder) or left for the next
// piece's first segment to start from (the constant-width builder, as it always has).
export function vertexJoin(segs, froms, i, aEnd, bStart, hw, corners, bridgeSmooth) {
  if (!(dist(aEnd, bStart) > JOIN_EPS)) return [];
  const inTan = segTangent(froms[i - 1], segs[i - 1], false);
  const outTan = segTangent(froms[i], segs[i], true);
  const turn = cross(inTan, outTan);
  const turnDeg = (Math.atan2(Math.abs(turn), Math.max(-1, Math.min(1, dot(inTan, outTan)))) * 180) / Math.PI;
  const sharp = turnDeg >= SMOOTH_JOINT_DEG;
  // turn === 0 at a sharp vertex is an exact 180 degree reversal — the same ambiguity
  // _offsetContour calls out; it counts as the gap side, so a round join is honoured
  // rather than flat-capped.
  if (sharp && turn >= 0) return _joinSegs(froms[i], aEnd, bStart, inTan, outTan, hw, corners);
  if (sharp || bridgeSmooth) return [{ to: [bStart[0], bStart[1]] }];
  return [];
}

// A stroke's closed outline ring → its filled area as [{ outer, holes }], resolved
// curve-natively so arcs stay arcs (true circles on OCCT): a ring that does not cross
// itself IS the answer; one that does goes through the offset engine's winding resolver
// (contour-winding.js, positive winding — the ring runs counter-clockwise, so where the
// path overlaps or retraces itself the winding is 2 and stays filled). Only an
// arrangement that resolver cannot close falls back to paper's nonzero fill, which
// returns cubics — and which a path retracing itself (coincident edges) defeats, so it
// is the last resort, never the first. Both stroke builders end here.
export function resolveStrokeRing(ring) {
  const raw = [{ outer: closeContourGap(ring), holes: [] }];
  if (validateRawOffset(raw)) return raw;
  try {
    const out = resolveOffsetWinding(raw);
    if (out.length) return out;
  } catch (err) {
    if (err?.message !== CHAIN_INCOMPLETE_MESSAGE) throw err;
  }
  return resolveCurveFill([raw[0].outer], { fillRule: "nonzero" });
}
