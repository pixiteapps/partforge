// A k.subdiv cage as an exact OCCT solid, for STEP export
// (docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md). subdivPatches gives the
// limit surface as bicubic Bézier nets; each becomes one face on a degree-3 B-spline
// surface (this OCCT build binds no Geom_BezierSurface: a Bézier is the B-spline with
// knots [0, 1] at multiplicity 4), and the faces are sewn into one shell and made a solid.
// This is the only file that names OCCT's sewing classes.
//
// Neighbouring patches share their edge exactly (the same cubic), including where a large
// exact patch borders two small fitted ones, so sewing at 1e-5 closes the shell with no
// T-junction remedy (the Task 1 spike).
//
// Lifetimes: every OCCT object made here is deleted before return or throw, through the
// same register-then-free-in-finally pattern as replicad's localGC (this module is handed
// `oc`, not replicad). A Geom surface is owned by its Handle once wrapped (as replicad
// does it), so the Handle is what is freed, never the raw surface. The returned solid is
// the caller's to delete.

import { subdivPatches, EXACT_TANGENT_DEG } from "./subdiv/patches.js";
import { SUBDIV_TOLERANCE } from "./subdiv/surface.js";

// Sewing tolerance (mm): the spike's, with neighbouring edges exact to about 1e-12.
const SEW_TOLERANCE = 1e-5;
// The face maker's tolerance on its own surface.
const FACE_TOLERANCE = 1e-7;

const sig2 = (x) => Number(x.toPrecision(2));

// The remedy for a surface that missed: from why refinement stopped and which limit it
// missed (subdivPatches' `stopped` and `missed`). Refinement cut short by the memory cap
// or the patch cap wants fewer faces; a miss at the deepest depth wants more, except a
// tangent miss on a creased cage, which is a crease through an irregular point (the
// fitted masks there are the smooth ones).
const MORE_FACES = "split the cage into more faces (more segs, or more steps on an extrude)";
const MOVE_CREASE = "move the crease off points where three, or five or more, faces meet";
const FEWER_FACES = "use fewer, larger cage faces";
function remedyFor({ stopped, missed, creases }) {
  if (stopped === "size" || stopped === "patches") return FEWER_FACES;
  const remedies = new Set();
  if (missed.distance) remedies.add(MORE_FACES);
  if (missed.tangent) remedies.add(creases ? MOVE_CREASE : MORE_FACES);
  return [...remedies].join("; ") || MORE_FACES;
}

/**
 * A cage snapshot as a closed, valid OCCT solid of bicubic faces.
 * `options` is passed straight to subdivPatches ({ tolerance, tangentDeg, maxDepth }).
 * @returns {{ shape: TopoDS_Solid, warning: string | null }}
 * Throws Error("subdiv: exact STEP ...") when it cannot.
 */
export function subdivSolid(oc, snapshot, options = {}) {
  const out = subdivPatches(snapshot, options);
  const temps = [];
  const r = (v) => { temps.push(v); return v; };
  let solid = null;
  try {
    const knots = r(new oc.TColStd_Array1OfReal_2(1, 2));
    knots.SetValue(1, 0); knots.SetValue(2, 1);
    const mults = r(new oc.TColStd_Array1OfInteger_2(1, 2));
    mults.SetValue(1, 4); mults.SetValue(2, 4);
    const sew = r(new oc.BRepBuilderAPI_Sewing(SEW_TOLERANCE, true, true, true, false));
    for (const { net } of out.patches) {
      // Freed per patch, so a large cage holds no more than one patch's temporaries.
      const local = [];
      const l = (v) => { local.push(v); return v; };
      try {
        const poles = l(new oc.TColgp_Array2OfPnt_2(1, 4, 1, 4));
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
          const k = 3 * (4 * i + j);
          poles.SetValue(i + 1, j + 1, l(new oc.gp_Pnt_3(net[k], net[k + 1], net[k + 2])));
        }
        const surface = new oc.Geom_BSplineSurface_1(poles, knots, knots, mults, mults, 3, 3, false, false);
        const handle = l(new oc.Handle_Geom_Surface_2(surface));
        const maker = l(new oc.BRepBuilderAPI_MakeFace_8(handle, FACE_TOLERANCE));
        sew.Add(l(maker.Face()));
      } finally {
        for (const v of local.reverse()) v.delete();
      }
    }
    sew.Perform(r(new oc.Message_ProgressRange_1()));
    const sewn = r(sew.SewedShape());
    const free = sew.NbFreeEdges();
    if (free > 0) throw new Error(`subdiv: exact STEP could not sew the surface (${free} open edges)`);
    if (sewn.IsNull() || sewn.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SHELL) {
      throw new Error("subdiv: exact STEP built a surface that is not a valid solid");
    }
    const shell = r(oc.TopoDS.Shell_1(sewn));
    solid = r(new oc.BRepBuilderAPI_MakeSolid_3(shell)).Solid();
    if (volumeOf(oc, solid) < 0) {
      const inward = solid;
      solid = null;
      const reversed = r(inward.Reversed());
      inward.delete();
      solid = oc.TopoDS.Solid_1(reversed);
    }
    if (solidProblem(oc, solid) !== null) throw new Error("subdiv: exact STEP built a surface that is not a valid solid");
    const warning = out.met ? null
      : `subdiv: the exact surface is within ${sig2(out.distance)} mm and ${sig2(out.tangentDeg)}° of smooth, not the ${options.tolerance ?? SUBDIV_TOLERANCE.print} mm and ${options.tangentDeg ?? EXACT_TANGENT_DEG}° a STEP file asks for — ${remedyFor(out)}`;
    const shape = solid;
    solid = null;
    return { shape, warning };
  } finally {
    if (solid) solid.delete();
    for (const v of temps.reverse()) v.delete();
  }
}

/**
 * null for a closed valid solid, else a short reason ("not a valid solid", "not closed").
 * Closed is decided on the solid's shells: BRep_Tool.IsClosed on a shell is a topological
 * pass that every edge is shared by two of its faces (on the solid itself it only reads a
 * flag MakeSolid never sets, so each shell is asked instead). It is asked before
 * BRepCheck_Analyzer, which also fails an open shell but cannot say why.
 */
export function solidProblem(oc, shape) {
  if (!shape || shape.IsNull() || shape.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SOLID) return "not a valid solid";
  const shells = new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {
    let n = 0;
    for (; shells.More(); shells.Next()) {
      n++;
      const shell = shells.Current();
      const closed = oc.BRep_Tool.IsClosed_1(shell);
      shell.delete();
      if (!closed) return "not closed";
    }
    if (n === 0) return "not closed";
  } finally { shells.delete(); }
  const analyzer = new oc.BRepCheck_Analyzer(shape, true, false);
  try { return analyzer.IsValid_2() ? null : "not a valid solid"; } finally { analyzer.delete(); }
}

function volumeOf(oc, shape) {
  const props = new oc.GProp_GProps_1();
  try { oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false); return props.Mass(); } finally { props.delete(); }
}
