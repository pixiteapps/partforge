# Stitched rim rounds: a boolean-free fast path for filleting an extrusion's rim

Date: 2026-12-04. Status: design, awaiting approval. Builds on partforge#388 (0.210.0).

## Why

The most common rounded shape in PartForge forges is an extruded outline with a
rounded top: a name label, raised lettering, a plaque or a backing plate.
Authors (and the cloud agent) write it as

```js
profile.extrude({ h }).fillet({ r, edges: { inPlane: "XY", at: h } })
```

On the Manifold backend that fillet sweeps a cutter along every point of the rim and
subtracts it in one boolean. For text, the rim has thousands of points, and the
boolean is most of the build. Feedback #291's layered label (a 3 mm offset backing
plus raised lettering, both filleted) spends about 5.5 s of a 7.4 s build in two such
fillets, even after #388. The output is heavy too: 337k triangles for the backing,
which then slows the next boolean (the slot cut) and the viewer.

A prototype (`spike/rim-round-zipper/`) builds the same rounded solid directly as
one mesh, with no boolean, from a stack of 2-D insets of the outline:

| Case | Stitched mesh | Mesh fillet (#388) |
|---|---|---|
| Label backing (3 regions) | 0.7 s, 125k tris | ~4 s, 337k tris |
| Label lettering (21 glyphs) | 0.4 s, 91k tris | ~1.7 s, 160k tris |
| 40×30×16 box, r = 3 top rim | 68 tris, −0.04 % vs OCCT volume | 27k-tri budget |

Every region built as a valid closed mesh, volumes agree with the mesh fillet to
0.03 %, and genus matches (the mesh fillet's output additionally carried two
zero-volume debris shells per part in that run).

Success: existing forges that round an extrusion's rim build several times faster,
with lighter meshes, and with nothing changed in part code, prompts or docs for
authors.

## Goals

- `fillet` and `chamfer` on the Manifold backend take the fast path when the solid
  is a Z-extrusion and the request rounds exactly its top rim, its bottom rim, or
  both, and give the same geometry the mesh fillet would, within tolerance.
- The result is indistinguishable downstream: smooth shading, boundary lines in the
  viewer, verify and measure readings (flex root radius and the rest), labels, and
  later booleans behave as they do on the mesh fillet's output.
- Any doubt falls back to the existing mesh fillet, silently.
- The fast path MAY succeed where the swept mesh fillet would have refused (and
  rerouted the sub-part to OCCT): its result is proven valid before use, so a rim
  the sweep could not handle is stitched and the sub-part stays on Manifold. (Scott,
  2026-12-04. The 2026-10 fillet census found no real rim the sweep refused, so this
  should be rare.) It never narrows: anything it declines goes to the mesh fillet
  exactly as today.

## Non-goals

- The OCCT backend and STEP export: OCCT's native fillet is untouched.
- Vertical edges, or rims of anything that is not a straight Z-extrusion (a tilted
  extrusion, a lofted or twisted body, a prism that was already filleted or cut).
- General lofts between unlike rings. The stitch works because neighbouring rings
  are close, nested insets of each other; `k.loft`'s resample mode remains the tool
  for unlike rings.
- `roundAll`'s prism fast path. Its internal `_filletRaw(r)` call bypasses the
  stitch (an explicit opt-out), so `roundAll`'s output is unchanged. It could later use this to round both rims with no
  boolean (rounding salient corners in 2-D, which the stitch tolerates and the
  swept cutter does not), but that changes `roundAll`'s output and is a measured
  follow-up.

## Anti-goals

- Any verify verdict flipping on a reference part because the band is tessellated
  differently. #388 found the oracle's facet-based readers (flexRoot's radius,
  general-chain boundary lines) are sensitive to facet phase. The band's
  cross-section density must match the mesh fillet's (`blendSegs` with the tier's
  `BLEND_SAG_BY_TIER`), and the verify golden must keep every verdict.
- A fast-path result that is wrong rather than slow: a folded band, a lost hole, a
  self-intersecting mesh. Every such case must be caught and fall back.
- A cache entry that pins one WASM object under two keys (the roundAll comment's
  double-dispose hazard).

## Approaches considered

1. **Stitch inset rings into one mesh (chosen).** Each height step is a robust 2-D
   inset of the outline (any point count). Neighbouring rings are joined by a
   greedy shortest-diagonal "zipper". The caps are triangulated, and the whole
   solid is built as one Manifold mesh. No booleans, no point correspondence
   needed. Prototyped; fast and exact to tessellation.
2. **Count-preserving vertex offset + loft envelope + one boolean** (the
   `extrude({ bevel })` recipe with round stations). Rejected: the 2-D offset drops
   points, so rings stop corresponding (19 of 24 regions failed in the
   prototype). Moving each vertex along its bisector instead self-intersects at
   tight concave spots. It also still needs one boolean per region.
3. **Keep the swept-cutter fillet and coarsen it further.** Rejected by #388's
   measurements: anything coarser than 1.5 µm flips oracle readings.

Placement: inside `fillet`/`chamfer` as a transparent fast path (chosen), rather than
a new `extrude` option. The pattern already exists in forges and in the agent's
habits, so a new option would leave all of them slow.

## Decided

**Where it lives.** A new pure-ish module (say `geometry/rim-round.js`) called from
the Manifold backend's `_filletRaw` and `_chamferRaw`, before `meshFillet`:
`rimRoundFast(...) ?? meshCadOp(... meshFillet ...)`, inside the same `cached` key,
the way `prismRoundAllFast` substitutes for the reference `roundAll`. The public
degrading `fillet`/`chamfer` wrappers are unchanged.

**Recognition.** `prismSection(wasm, m)` (mesh-roundall.js) decides that the solid
is a Z-prism and returns its cross-section, base height `z0` and height `h`.

**Which rims a call asks for.**
- Selector `{ inPlane: "XY", at }` (no `dir`, no `near`, no function): the rim at
  `at ?? 0`, if that is `z0` or `z0 + h` within `TOL`. Otherwise fall back.
- No selector: both rims, but only if the cross-section has no sharp vertical edge
  under the same rule the mesh fillet uses (`sharpDeg`, default 20°, turning
  between consecutive outline segments). Otherwise the mesh fillet would also
  round the vertical edges, and the call falls back.
- Anything else falls back.

**The radius has to fit.** One rim needs `r < h`; two rims need `2r < h` (with a
small margin so the wall keeps a non-degenerate band). Otherwise fall back.

**Stations.** Fillet: the band's cross-section is exactly the mesh fillet's,
from the same generator (`profile2D` in mesh-fillet.js, or a shared helper split out
of it): the same facet count (`blendSegs(segs, r, blendSag)`), with the two end
points on the circle and the interior points pushed out to the area-exact radius
r·√(θ/sin θ). Each cross-section point becomes one station: its horizontal distance
from the wall is the inset, its height below the rim is the station's height. This
keeps the band's volume and facet placement the same as today's fillet, which the
oracle's radius readers depend on. (Builder-check call: matching it rather than
putting rings on the circle.) Chamfer: one band, inset `d` over height `d`.
The inset is a material erosion of the cross-section (Manifold `CrossSection.offset`,
negative delta, Round join, arc density from the same blend rule), so holes grow and
reflex corners round, which is the rolling-ball section of a vertical prism.

**Same shape at every step, or fall back.** Each station's inset must keep the same
regions and the same holes per region as the cross-section. Rings are matched across
stations per region (outer to outer, holes by containment or nearest centroid).

**Stitching and its proof.** Between consecutive rings of one loop, a greedy zipper:
start at the upper ring's vertex nearest the lower ring's first vertex, and advance
whichever side gives the shorter new diagonal. A band is accepted only if every
stitched triangle's projected signed area is positive (in the band's orientation)
and their sum equals the area between the two rings, within tolerance. Positive and
summing to the annulus means the band tiles it exactly once, with no fold. Any
failure falls back.

**Assembly.** Bottom and top caps from `triangulate` of the outermost stations
(the inset ring at a rounded rim, the cross-section at a square one), vertical wall
quads between the rim stations' first rings, bands between stations. Outer rings
CCW, holes CW, outward-facing triangles. One `Mesh`, `merge()`, one `Manifold`,
then the same `simplify(SIMPLIFY_EPS)` and `dropDebris` the mesh fillet's output
gets.

**Identity, shading and lines.**
- Wall and caps keep the input solid's run identity (its original IDs, so labels
  and face policies carry over).
- Each band loop gets a fresh reserved ID, marked BLEND in the backend's policy
  table, registered through `_markBlendSurface` with a `{ kind: "spine", pts, closed:
  true, r }` descriptor whose `pts` are the ball-centre path: the loop's ring at the
  station of full inset r, lifted to the ball-centre height (h − r for a top rim).
  That is exact at sharp outward corners and at rounded inward ones alike, where a
  single `{ kind: "path" }` descriptor would bend normals near every sharp corner by
  up to ~45° (`pathNormal` interpolates vertex bisectors) and could not represent the
  torus of an inward corner. (Builder-check call: the mesh fillet instead splits the
  rim into per-stretch tools with path and circle descriptors; one spine per loop
  gives the same exact normals with one ID.) The result shades with the analytic
  rolling-ball normals and draws band-boundary lines between band and faces.

**Cache.** Same `_filletRaw`/`_chamferRaw` keys as today (the inputs did not change;
a new partforge version may change the cached answer). One WASM object per key.

## Left to the builder

- The module's exact surface and file name, and how `segs`/`blendSag`/`sharpDeg`
  reach it.
- How to carry the input's original IDs onto wall and cap triangles (a multi-run
  `Mesh`, or building the body and band as separate runs), provided labels and face
  policies survive and `auditNormals`/boundary-line tests pass.
- Ring matching details, area-sum tolerance, the fit margin, and whether a station
  with a degenerate sliver ring is dropped or forces a fallback (fallback is always
  safe).
- Test layout. At minimum: box top rim vs OCCT volume (existing 2e-3 bound), a
  holed plate (genus), text backing and lettering (validity, volume vs mesh fillet,
  triangle and time drop), both rims via selector-free, each fallback trigger
  (tilted prism, `near`, `dir`, outline with sharp corners + selector-free, a
  topology change mid-stack, r too large), shading against `filletedBoxTruth`-style
  analytic normals, boundary lines, the flex-root tests, and the verify golden with
  every verdict unchanged.

## Rollout

Release as a minor version after #388. Re-record the verify golden only if numbers
move with verdicts identical. Then bump partforge-cloud's pin (with the prompt
regen the bump always needs), and reply to and close feedback #291.
