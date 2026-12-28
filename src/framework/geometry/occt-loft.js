// A steered k.loftSmooth as an exact OCCT solid. Each column of the loft (one cubic
// segment around the ring, through every station) becomes one bicubic B-spline face whose
// poles are computed here; the faces and two flat caps are sewn into a solid.
//
// ThruSections is not used: it re-approximates the skin, and with the uneven stations a
// wall end needs it returned valid-looking solids several percent off in volume, by an
// amount that changed with the spacing. Here the surface passes through every station by
// construction. Lifetimes follow occt-subdiv.js: everything made is deleted before return.
import { solidProblem } from "./occt-subdiv.js";
import { lift } from "./loft-path.js";

const SEW_TOLERANCE = 1e-5;  // neighbouring columns share their edge's poles exactly
const FACE_TOLERANCE = 1e-7;

// The poles of one curve through `pts` at parameters `ts`, as a C1 cubic B-spline with
// double interior knots: tangents from the parabola through each point and its neighbours,
// held to 3x the gentler chord beside it so uneven stations cannot overshoot.
function columnPoles(pts, ts) {
  const n = pts.length;
  const h = (i) => ts[i + 1] - ts[i];
  const slope = (i) => pts[i].map((v, k) => (pts[i + 1][k] - v) / h(i));
  const mid = (i) => { const a = slope(i - 1), b = slope(i); return a.map((v, k) => {
    const most = 3 * Math.min(Math.abs(v), Math.abs(b[k]));
    return Math.min(most, Math.max(-most, (v * h(i) + b[k] * h(i - 1)) / (h(i - 1) + h(i))));
  }); };
  const m = pts.map((_, i) => {
    if (n === 2) return slope(0);
    if (i === 0) { const s = slope(0), q = mid(1); return s.map((v, k) => 2 * v - q[k]); }
    if (i === n - 1) { const s = slope(n - 2), q = mid(n - 2); return s.map((v, k) => 2 * v - q[k]); }
    return mid(i);
  });
  const off = (i, s) => pts[i].map((v, k) => v + s * m[i][k]);
  const out = [pts[0]];
  for (let i = 0; i < n; i++) {
    if (i > 0) out.push(off(i, -h(i - 1) / 3));
    if (i < n - 1) out.push(off(i, h(i) / 3));
  }
  out.push(pts[n - 1]);
  return out;
}

/**
 * @param oc  the raw OCCT instance
 * @param rings  [{ polygon: all-cubic contour, z, t, frame? }]: same segment count, t rising;
 *   a ring with a frame (loft-path.js) stands in it instead of at its z
 * @param capFace  (contour, z, frame) => a planar replicad Face; its wrapper is deleted here, never
 *   the raw handle, which the wrapper would delete again when it is garbage-collected
 * @returns {TopoDS_Solid} the caller's to delete
 */
export function loftSolid(oc, rings, capFace) {
  const temps = [];
  const r = (v) => { temps.push(v); return v; };
  let solid = null;
  try {
    const n = rings.length, ts = rings.map((q) => q.t);
    const uKnots = r(new oc.NCollection_Array1_double(1, 2)), uMults = r(new oc.NCollection_Array1_int(1, 2));
    for (const i of [1, 2]) { uKnots.SetValue(i, i - 1); uMults.SetValue(i, 4); }
    const vKnots = r(new oc.NCollection_Array1_double(1, n)), vMults = r(new oc.NCollection_Array1_int(1, n));
    ts.forEach((t, i) => { vKnots.SetValue(i + 1, t); vMults.SetValue(i + 1, i === 0 || i === n - 1 ? 4 : 2); });
    const sew = r(new oc.BRepBuilderAPI_Sewing(SEW_TOLERANCE, true, true, true, false));
    // one pole column per ring control point, shared by the two faces that meet there
    const count = rings[0].polygon.segments.length;
    const column = (pick) => columnPoles(rings.map((q) => (q.frame ? lift(q.frame, pick(q.polygon)) : [...pick(q.polygon), q.z])), ts);
    const joints = Array.from({ length: count }, (_, j) => column((c) => (j ? c.segments[j - 1].to : c.start)));
    for (let j = 0; j < count; j++) {
      const net = [joints[j], column((c) => c.segments[j].c1), column((c) => c.segments[j].c2), joints[(j + 1) % count]];
      const local = [];
      const l = (v) => { local.push(v); return v; };
      try {
        const poles = l(new oc.NCollection_Array2_gp_Pnt(1, 4, 1, net[0].length));
        net.forEach((col, u) => col.forEach((p, v) => poles.SetValue(u + 1, v + 1, l(new oc.gp_Pnt(p[0], p[1], p[2])))));
        const surface = l(new oc.Geom_BSplineSurface(poles, uKnots, vKnots, uMults, vMults, 3, 3, false, false));
        sew.Add(l(l(new oc.BRepBuilderAPI_MakeFace(surface, FACE_TOLERANCE)).Face()));
      } finally { for (const v of local.reverse()) v.delete(); }
    }
    for (const q of [rings[0], rings[n - 1]]) sew.Add(r(capFace(q.polygon, q.z, q.frame)).wrapped);
    sew.Perform(r(new oc.Message_ProgressRange()));
    const sewn = r(sew.SewedShape());
    const open = sew.NbFreeEdges();
    if (open > 0 || sewn.IsNull() || sewn.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SHELL)
      throw new Error(`loftSmooth: the exact surface did not close (${open} open edges); check for sections or guides that cross themselves`);
    solid = r(new oc.BRepBuilderAPI_MakeSolid(r(oc.TopoDS.Shell(sewn)))).Solid();
    const props = r(new oc.GProp_GProps());
    oc.BRepGProp.VolumeProperties(solid, props, false, false, false);
    if (props.Mass() < 0) {
      const inward = r(solid);
      solid = null;
      solid = oc.TopoDS.Solid(r(inward.Reversed()));
    }
    if (solidProblem(oc, solid) !== null)
      throw new Error("loftSmooth: the exact surface is not a valid solid; check for sections or guides that cross themselves");
    const out = solid;
    solid = null;
    return out;
  } finally {
    solid?.delete();
    for (const v of temps.reverse()) v.delete();
  }
}
