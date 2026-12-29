// Shading-intent policies — the single home for every edge/shading threshold.
// A policy says how one original surface (a Manifold originalID) wants its
// SAME-surface edges treated by creased-normals.js:
//   creaseAngle       deg — same-surface edges bending more than this shade hard
//   sameSurfaceLines  whether same-surface edges past creaseAngle also draw lines
// Cross-surface (boolean cut seam) behavior is not policy: seams always shade
// hard, and draw a line when bent more than COPLANAR_ANGLE.

export const SMOOTH = Object.freeze({ creaseAngle: 35, sameSurfaceLines: true });
export const FACETED = Object.freeze({ creaseAngle: 10, sameSurfaceLines: false });
// An organic (k.implicit) surface: one continuous skin whose grooves — creases,
// pores, texture relief — are surface detail, not edges. Shade smoothly through
// anything short of a near-fold and draw no same-surface lines. `organic` widens
// that to CROSS-surface seams between two organic surfaces (a fingernail's own
// k.implicit unioned onto the hand): skin meeting skin draws no line either. A
// seam against a non-organic surface (a mechanical base) keeps the ordinary
// seam rule. Seams still shade hard either way.
export const ORGANIC = Object.freeze({ creaseAngle: 80, sameSurfaceLines: false, organic: true });
// A creased subdivision body (cage.crease) is built as several original IDs, its parts,
// so that every crease lies between two of them. Each part's policy is CREASED_SKIN plus
//   skin  the body's id (its first original ID): parts of one skin are one surface …
//   part  this part's number within the body
//   hard  the parts it has a crease against: … except across those seams
// A seam between two parts of one skin with no crease between them is a same-surface
// edge (smooth up to creaseAngle, no line). A crease takes the ordinary seam rule: hard,
// and a line when it bends. That is why the policy is not `organic`.
export const CREASED_SKIN = Object.freeze({ creaseAngle: 80, sameSurfaceLines: false });
// Sibling surfaces: policies carrying the same non-null `group` are pieces of one skin
// (k.implicit gives each contact piece its own original ID, all in one group). A seam
// between two siblings shades smooth when it bends no more than SIBLING_SEAM_ANGLE (the
// smooth attachment-zone webbing between a finger and the palm) and hard above it (the
// crease), and never draws a line (`organic`). Every other cross-surface seam is unchanged.
export const SIBLING_SEAM_ANGLE = 5;  // deg
// A blend surface (fillet/chamfer band). `boundaryLines` widens the CROSS-surface
// rule for it: a seam between a blend and a NON-blend surface draws regardless of
// bend — the band's start/end are tangent (~0°) and would otherwise be invisible,
// leaving the fillet's extent unreadable in the overlay. A seam between TWO blend
// surfaces keeps the ordinary bend rule (exactly-one-side semantics), so the
// handover seams along one band — tool splits, corner arcs continuing a sweep —
// stay invisible while real mitre crossings still draw.
export const BLEND = Object.freeze({ creaseAngle: 35, sameSurfaceLines: true, boundaryLines: true });

// Loft sector policies: identical crease/line behavior to SMOOTH/FACETED, plus the
// `sector` marker that marks a sectored loft's runs. label() re-stamps every run 1:1
// and each new id inherits its old id's policy, so the sector marker rides along
// and every provenance crease and dividing line survives.
export const LOFT_SECTOR_SMOOTH = Object.freeze({ ...SMOOTH, sector: true });
export const LOFT_SECTOR_FACETED = Object.freeze({ ...FACETED, sector: true });

export const COPLANAR_ANGLE = 5;  // deg — cut seams bending less than this are coplanar: no line
export const TANGENT_ANGLE = 5;   // deg — B-rep edges whose faces agree within this are tangent: no line
export const MIN_EDGE = 0.01;     // mm — drop shorter segments (degenerate slivers, pole edges)
// mm — a feature-line's incident FACES must both be at least this wide (min height).
// Wider than MIN_EDGE deliberately: a boolean face-split near a tool crossing (a
// mitre corner, a pivot's angular overshoot) re-triangulates the split band quad
// against seam vertices that sit microns off its plane — long fan slivers 14-34µm
// wide whose normals tilt 40-56°, drawing a full-weight line down an otherwise
// perfect band (total surface relief under 15µm — sub-visible at any scale this
// kernel prints at). Real band facets at the sagitta-bounded density are ≥ ~70µm
// wide; boundary rings bypass the gate entirely.
export const MIN_FACE = 0.04;

// Loft rings with at least this many sides read as an approximation of a smooth
// surface (e.g. a 64-gon "circle"), not as 64 intentional facets.
export const SMOOTH_SIDES_MIN = 32;

export const cosDeg = (deg) => Math.cos((deg * Math.PI) / 180);

// Loft shading inference over RESOLVED rings (resolveLoftRings' result). An explicit
// `shading` hint wins; `ruled:false` must preview smooth (it exports smooth via OCCT);
// any curved ring segment (arc/cubic) is smooth-surface intent; otherwise low
// resolved side counts are intentional facets.
export function loftShadingPolicy(resolvedLoft, { shading, ruled } = {}) {
  if (shading === "smooth") return SMOOTH;
  if (shading === "faceted") return FACETED;
  if (shading != null) throw new Error('loft: shading must be "smooth" | "faceted"');
  if (ruled === false) return SMOOTH;
  if (resolvedLoft?.hasCurve) return SMOOTH;
  let maxSides = 0;
  for (const r of resolvedLoft?.resolved ?? []) if (r.pts2d.length > maxSides) maxSides = r.pts2d.length;
  return maxSides >= SMOOTH_SIDES_MIN ? SMOOTH : FACETED;
}

// label(name, { shading }): true when the labelled solid is to shade as one smooth skin.
// Both backends validate through here; OCCT then ignores the hint, as it does loft's.
export function labelIsSmooth(opts) {
  if (opts === undefined) return false;
  if (opts === null || typeof opts !== "object" || Object.keys(opts).some((key) => key !== "shading")) {
    throw new Error('label: the second argument takes only { shading: "smooth" }');
  }
  if (opts.shading === undefined) return false;
  if (opts.shading !== "smooth") throw new Error('label: shading must be "smooth"');
  return true;
}
