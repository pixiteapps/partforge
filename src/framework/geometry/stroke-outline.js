// Stroke → filled geometry. The half of paperjs-offset that contour-offset.js
// did not port: `offsetStroke`.
//
// Both cases reduce to "offset the path, offset its reverse, let nonzero winding
// assemble the result":
//
//   CLOSED  outer = offset(contour, +w/2), inner = offset(reverse(contour), +w/2).
//           Two rings of opposite handedness -> an annulus. _offsetContour
//           already does closed rings correctly, so this adds no geometry code.
//   OPEN    the same two offsets as open CHAINS, joined end to end by caps into
//           one closed ring.
//
// Pure leaf: DOM-free, node:-free.
import { _offsetContour, _offsetSegment, validateRawOffset } from "./contour-offset.js";
import { resolveOffsetWinding, CHAIN_INCOMPLETE_MESSAGE } from "./contour-winding.js";
import { segTangent } from "./contour-ops.js";
import { closeContourGap, reverseContour } from "./profile.js";
import { resolveCurveFill } from "./curve-fill.js";
import { taperedStrokeRegions } from "./stroke-taper.js";
import { chainParts, capSegments, vertexJoin } from "./stroke-join.js";

// SVG's linejoin vocabulary is contour-offset.js's `corners` vocabulary under
// different names.
const CORNERS = { miter: "sharp", round: "round", bevel: "chamfer" };

// Offset an OPEN chain, joining at interior vertices only. Mirrors
// _offsetContour's join decision (gap side gets a join, overlap side gets a
// bevel the winding rule then cancels) minus the wrap-around and the whole-ring
// collapse predicate, neither of which means anything for a chain.
function offsetOpenChain(contour, delta, corners) {
  const { segs, froms } = chainParts(contour);
  if (segs.length === 0) return null;
  const pieces = segs.map((s, i) => _offsetSegment(froms[i], s, delta));
  const out = [];
  for (let i = 0; i < pieces.length; i++) {
    // A smooth vertex with a gap is not bridged: the next piece starts from aEnd.
    if (i > 0) out.push(...vertexJoin(segs, froms, i, pieces[i - 1].segments.at(-1).to, pieces[i].start, delta, corners, false));
    out.push(...pieces[i].segments);
  }
  return { start: pieces[0].start, segments: out };
}

// The raw outline of an OPEN path stroked at half width `hw`: the two offsets joined end
// to end by caps into one ring — self-intersecting wherever the path crosses itself or
// folds over (a width past a curve's radius). null when the path has no length to offset.
// Shared by outlineStroke (SVG) and strokeRegions, which resolve it differently.
function openStrokeRing(contour, hw, corners, linecap) {
  const fwd = offsetOpenChain(contour, hw, corners);
  const rev = offsetOpenChain(reverseContour(contour), hw, corners);
  if (!fwd || !rev) return null;

  const { segs, froms, end } = chainParts(contour);
  const endTan = segTangent(froms.at(-1), segs.at(-1), false);
  const startTanIn = segTangent(contour.start, segs[0], true);
  const startTanOut = [-startTanIn[0], -startTanIn[1]];

  return {
    start: fwd.start,
    segments: [
      ...fwd.segments,
      ...capSegments(end, endTan, hw, linecap, rev.start),
      ...rev.segments,
      ...capSegments(contour.start, startTanOut, hw, linecap, fwd.start),
    ],
  };
}

export function outlineStroke(contour, closed, style) {
  const hw = style.strokeWidth / 2;
  if (!(hw > 0)) throw new Error("svg: cannot outline a stroke of zero width");
  const corners = CORNERS[style.linejoin] ?? "sharp";

  if (closed) {
    const ring = closeContourGap(contour);
    const a = _offsetContour(ring, hw, corners).contour;
    const b = _offsetContour(closeContourGap(reverseContour(ring)), hw, corners).contour;
    const rings = [a, b].filter(Boolean);
    if (rings.length < 2) throw new Error("svg: stroke outline collapsed — stroke-width is too large for this shape");
    return resolveCurveFill(rings, { fillRule: "nonzero" });
  }

  const ring = openStrokeRing(contour, hw, corners, style.linecap);
  if (!ring) throw new Error("svg: stroke path has no length to outline");
  // A stroke path that crosses itself makes this ring self-intersecting.
  // resolveCurveFill under nonzero is exactly the normalizer for that — the same
  // one the fill path uses, not a second mechanism.
  return resolveCurveFill([ring], { fillRule: "nonzero" });
}

// An open path { start, segments } stroked with { width, cap, join } → its filled area as
// [{ outer, holes }] (pathProfile(...).stroke() picks the region). Always an open path
// with two caps, even when its end meets its start. Does not throw on fold-over (a width
// past a curve's radius) or self-crossing — other engine errors still propagate; a path
// with no length fills nothing ([]). The join vocabulary is already contour-offset.js's
// `corners` ("round" | "sharp" | "chamfer"). A `width` that is a list of [t, w] stops goes
// to stroke-taper.js's taperedStrokeRegions instead.
//
// Resolved curve-natively so arcs stay arcs (true circles on OCCT): a ring that does not
// cross itself IS the answer; one that does goes through the offset engine's winding
// resolver (contour-winding.js, positive winding — the ring runs counter-clockwise, so
// where the path overlaps itself the winding is 2 and stays filled). Only an arrangement
// that resolver cannot close falls back to paper's nonzero fill, which returns cubics.
export function strokeRegions(contour, { width, cap, join }) {
  if (Array.isArray(width)) return taperedStrokeRegions(contour, { width, cap, join });
  const ring = openStrokeRing(contour, width / 2, join, cap);
  if (!ring) return [];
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
