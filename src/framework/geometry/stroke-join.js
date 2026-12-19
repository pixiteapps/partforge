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
