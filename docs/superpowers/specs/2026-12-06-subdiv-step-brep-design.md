# Exact STEP for subdivision bodies

Date: 2026-12-06. Approved by Scott the same day. Branch: `claude/subdiv-brep`, from `main` at 0.213.0 (`07bbadde`).
Changes "Routing and tessellated STEP" for `k.subdiv` only
(`2026-10-31-tessellated-step-design.md`). `k.implicit` is not touched.

## Why

A `k.subdiv` body is a smooth surface with a known formula. Today a STEP export writes it
as a tessellated solid: a triangle mesh. A CAD or CAM tool opens that as facets. It cannot
select a face, measure a curve, put a fillet on it or cut smooth toolpaths from it, and the
file is large (about 40 bytes a triangle).

Scott asked for a STEP export to write a subdivision body as real B-rep: smooth spline
faces sewn into a solid, the way Fusion and Rhino convert their own subdivision bodies. He
chose the wider of two scopes (2026-12-06): OCCT learns to build `k.subdiv`, so the cuts,
unions and fillets a sub-part applies after it are exact too. A sub-part that fails this
way falls back to today's tessellated body.

## Goals

1. A STEP export writes a sub-part that calls `k.subdiv` (and not `k.implicit`) as an
   exact B-rep solid: bicubic B-spline faces, sewn, closed, valid.
2. Ops after `k.subdiv` in that sub-part (`cut`, `union`, `intersect`, transforms,
   `fillet`, `chamfer`, `shell`) run in OCCT on that solid, so their faces are exact too.
3. The surface is the subdivision surface, within stated limits (see "The surface").
4. A crease is a real sharp edge between two faces.
5. When the exact build of a sub-part fails, that sub-part is written as a tessellated
   solid, as today, and the export says so. The export does not fail because of it.
6. Name, colour, export pose and product structure are unchanged.

## Non-goals

- `k.implicit`. It stays tessellated. A sub-part that calls both stays tessellated.
- OCCT building `k.subdiv` anywhere but a STEP file (the STEP export and the download
  kit's STEP section). The preview, STL, 3MF, the bundle, the CLI and a `meta.backend: "occt"` pin behave as today: Manifold builds the body, and
  OCCT throws its refusal. (My call. It keeps one surface for display and print, and
  keeps Pose-mode drag, which needs the Manifold mesh.)
- Curvature-continuous joins at star points (below). Tangent-smooth within a small angle
  is the bar.
- A STEP export from the CLI (there is none).
- Fewer, larger faces by joining patches into multi-span surfaces. Worth doing later; one
  face per patch is correct and is what the spike measured.

## Anti-goals

- No change to a STEP file of a part with no `k.subdiv`: the same DATA section as before.
- No change to what STL, 3MF or the preview produce for any part.
- No custom OCCT build. Everything uses the installed `replicad-opencascadejs`.
- No silent quality loss: a fallback is reported, and a surface that misses its
  tolerance is reported.

## What the spike showed

Throwaway script: `spike/subdiv-brep/spike.mjs` (not committed). It converts a cage to one
bicubic patch per face, builds each as a `Geom_BSplineSurface` face, sews them
(`BRepBuilderAPI_Sewing`), makes a solid, then cuts a slab off, drills a hole and unions a
plate. On the cage hand (`src/parts/cage-hand.js`, 370 faces; 26 points where three faces
meet and 18 where five do):

| | 370 patches | 1,480 patches (one refinement) |
| --- | --- | --- |
| Faces + sew + solid | 0.2 s | 0.6 s |
| Free edges after sewing | 0 | 0 |
| `BRepCheck_Analyzer` | valid | valid |
| Each boolean (slab, hole, plate) | 0.7 s, valid | 2.0 s, valid |
| Volume vs the limit mesh | -0.02% | +0.02% |
| STEP file | 1.6 MB | 6.5 MB |
| Largest distance from the true surface | 0.25 mm | 0.06 mm |
| Largest tangent break across a patch edge | 10.8° | 5.2° |

Two refinements bring the hand to 0.02 mm and 2.6°. A plain box cage reaches 0.002 mm and
1.1° at two.

So OCCT is not the risk. Sewing is watertight, the solids are valid and booleans are quick.
The work is in the surface near star points.

## The surface

A Catmull-Clark surface is, almost everywhere, exactly a uniform bicubic B-spline. The
exceptions are **star points**: cage points where three, or five or more, faces meet
(every corner of a cage box is one). Near a star point the true surface is an endless
series of ever smaller patches, which no finite set of spline patches equals.

- **Regular patch.** A face whose four points each have four faces, with no crease
  touching it. Its patch is exact: the B-spline with the 4 x 4 net of cage points around
  it. Neighbouring regular patches are curvature-continuous.
- **Crease.** A face beside a run of creased edges with regular points is also exact: the
  crease is the edge of a B-spline, as `surface.js`'s crease rules define it. The two
  sides share the crease curve and nothing else, so it is a sharp edge.
- **Star point.** The faces round a star point (and round the end of an open crease, and
  a point where three or more creases meet) get a fitted patch:
  1. Its corners are the true limit points.
  2. Its edge points come from the Loop-Schaefer masks (2008, "Approximating
     Catmull-Clark subdivision surfaces with bicubic patches"), which reduce to the exact
     B-spline at a regular point, so a fitted patch meets a regular one on exactly the
     same curve.
  3. At the star point the edge points are moved into the true tangent plane (the
     Catmull-Clark tangent masks). The spike measured this: it halves the tangent break.
- **Refinement.** The cage is first subdivided, only round star points, until the fitted
  patches are small enough to meet the tolerance below. Each step halves both the
  distance error and the tangent break. Away from star points the cage is not subdivided,
  so the patch count stays near the cage's face count.

**Tolerance** (the bar for "done"):

- Distance from the true surface: at most `SUBDIV_TOLERANCE.print` (0.05 mm), the value
  the print mesh already uses.
- Tangent break across any patch edge that is not a crease: at most 1°. Zero between
  regular patches.
- Refinement stops at a depth limit (builder's choice, 4 or 5 to start). A surface that
  still misses either number at the limit is still written, and the export carries a
  warning with the numbers and the same remedy `k.subdiv` gives today ("split the cage
  into more faces").

Scott confirmed 1° (2026-12-06). It is about what a CAD tool treats as tangent (Rhino's
default; Fusion's is looser, 5°).

**Checks kept.** The body passing through itself, and no volume, are refused exactly as
`meshSubdiv` refuses them at print, with the same messages. The check runs on the limit
mesh, as today, before any OCCT work.

## How a STEP export changes

Today (`export-controller.js`, `backend-select.js` `organicExportParts`, `jobs.js`): the
export names its organic sub-parts, the Manifold worker meshes them (`mesh-subparts`),
then the OCCT worker builds the rest and writes the file with those meshes spliced in as
tessellated solids.

New:

1. **Split the organic sub-parts in two.** *Implicit* ones (any `k.implicit` call) go the
   old way. *Subdivision* ones (`k.subdiv`, no `k.implicit`) are sent to both legs.
2. **The mesh leg still meshes the subdivision ones.** That mesh is the fallback, ready
   before OCCT starts. It costs a `k.subdiv` print build each (the hand: about 0.5 s).
   (My call: the alternative is a third leg that runs only after a failure, which adds a
   round trip and a new failure path for a rare case.)
3. **The OCCT leg builds each subdivision sub-part exactly.** For the length of a STEP
   export job, the OCCT kernel's `subdiv` builds the spline solid instead of throwing.
   Everything after it in the sub-part's build is the ordinary OCCT backend.
4. **Fallback, per sub-part.** If that build throws, or the result is not a valid closed
   solid, the sub-part is written from its mesh as a tessellated solid, and the export's
   result carries a note: the sub-part's name and the reason. Other sub-parts are not
   affected.
5. **A wrong but valid result is also a fallback.** A boolean can return a valid solid
   with a piece missing. The fallback mesh is the same sub-part built on Manifold, so the
   exact solid's volume is compared with the mesh's; more than 0.5% apart is a fallback.
   (My call, and my number.)
6. **A subdivision sub-part that also calls `shell`** is refused before anything builds,
   as today, with today's advice (cut the hollow with an ordinary boolean). It cannot
   preview either, so nothing is lost. (My call.)

**The note is new API.** No export result carries anything today: `exportParts` resolves
with `undefined` and the job posts only the file. `exportParts` will resolve with
`{ notes: [{ part, kind: "tessellated" | "tolerance", message }] }` (empty when there is
nothing to say), which is additive. The kit's STEP section calls the same `buildStepFile`,
so it gets the exact solids too, and its result carries the same `notes`. (My calls: one
STEP writer should not write two different files.)

Outside a STEP export nothing changes: `SUBDIV_ON_OCCT` is still thrown.

## Where the code goes

- `src/framework/geometry/subdiv/patches.js` (new): cage snapshot to patches. Plain
  JavaScript, no kernel, like the rest of `subdiv/`. Returns the control nets, which
  patches are fitted, and the measured distance and tangent errors. Unit-tested without
  OCCT.
- `src/framework/geometry/occt-backend.js`: `subdiv` builds faces from the patches, sews
  and makes the solid when the kernel was made with the STEP switch; otherwise it throws
  as now.
- `backend-select.js`, `export-controller.js`, `jobs.js`: the split, the fallback and the
  note.
- Docs: `docs/domains/organic.md` (the two "No exact STEP" passages),
  `docs/KERNEL-CONTRACT.md` (the `subdiv` row), then the generated guides.

## Risks

- **Edges of different size meeting. Spiked 2026-12-06: sewing closes them; no remedy
  is needed.** `spike/subdiv-brep/tjunction.mjs` refines the cage hand only at faces
  touching a star point (a face with four valence-4 corners is an exact patch at its
  level, otherwise its four children, fitted at depth D), so large exact patches border
  two small ones. Sewn with `BRepBuilderAPI_Sewing(1e-5, true, true, true, false)` as is:

  | Depth | Patches (exact / fitted) | Free edges | Valid | Volume vs limit mesh | Sew | Cut at z = 50 through the palm | Largest distance | Worst tangent break | Seams over 1° |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | 1 | 637 (469 / 168) | 0 | yes | +0.020% | 0.25 s | valid, 1.3 s | 0.059 mm | 5.24° | 164 of 1,836 |
  | 2 | 1,141 (973 / 168) | 0 | yes | +0.017% | 0.37 s | valid, 1.8 s | 0.022 mm | 2.56° | 84 of 4,344 |
  | 3 | 1,645 (1,477 / 168) | 0 | yes | +0.017% | 0.55 s | valid, 2.4 s | 0.027 mm | 1.36° | 31 of 9,360 |
  | 4 | 2,149 (1,981 / 168) | 0 | yes | +0.017% | 0.72 s | valid, 2.9 s | 0.023 mm | 0.86° | 0 of 19,392 |
  | 5 | 2,653 (2,485 / 168) | 0 | yes | +0.017% | 0.89 s | valid, 3.5 s | 0.022 mm | 0.54° | 0 of 39,456 |

  So the pass bar (0 free edges, valid, volume within 0.1%, cut valid) held at every
  depth with the first setting; sewing tolerance 1e-4 and the de Casteljau split were
  not needed and not tried. Later tasks use plain local refinement and sew the
  T-junctions directly. The hand meets both tolerance numbers from depth 4 (0.023 mm,
  0.86°); each depth adds 504 patches. The gap across every patch seam is under
  2e-13 mm. The tangent break is 0.00° across every seam except those between two
  fitted patches (the edges leaving a star point), T-junctions included, and it halves
  with each depth. The distance stops falling near 0.02 mm because that is the level-5
  reference mesh's own chord error.
- **Booleans on real parts.** Three booleans on one hand is thin evidence. The fallback
  is what makes this safe to ship; the tests should include the whale (`src/parts/organic-whale.js`, a mirror cage) and a cut
  that passes through a star point.
- **Creases. Spiked 2026-12-06: they pass, so creases are in Task 2.**
  `spike/subdiv-brep/crease.mjs` treats a crease as a B-spline boundary. A face is
  exact when its four corners have valence 4 and the sharp edges among the 12 edges
  touching its corners form whole straight lines along its own rows or columns; the
  missing row of its 4 x 4 net is `2 * onCrease - inside`. Every other face touching a
  sharp edge (a crease end, a turn, three or more sharp edges at one point, a crease
  point whose valence is not 4) is fitted and refined like a star point. A fitted
  patch's corners use the crease limit (`(4 v + a + b) / 6` on two sharp edges, `v` on
  three or more) and its edge points along a sharp edge are `(2 v + w) / 3`, so both
  sides share the crease curve. Against `subdivide(snapshot, 5)`, with tangent counted
  on non-crease seams only:

  | Cage | Depth | Patches (regular / crease / fitted) | Free edges | Valid | Volume vs limit mesh | Largest distance | Worst tangent break |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | Box 3 x 3 x 3, top ring creased | 2 | 198 (134 / 40 / 24) | 0 | yes | +0.007% | 0.0055 mm | 1.16° |
  | | 3 | 270 (190 / 56 / 24) | 0 | yes | +0.007% | 0.0014 mm | 0.50° |
  | | 4 | 342 (246 / 72 / 24) | 0 | yes | +0.007% | 0.0014 mm | 0.21° |
  | Box 5 x 3 x 3, open run of 3 edges on the top-front edge | 2 | 258 (216 / 10 / 32) | 0 | yes | +0.006% | 0.059 mm | 1.13° |
  | | 3 | 354 (308 / 14 / 32) | 0 | yes | +0.007% | 0.020 mm | 0.49° |
  | | 4 | 450 (400 / 18 / 32) | 0 | yes | +0.007% | 0.0073 mm | 0.21° |

  Both cages sew to a valid solid with 0 free edges at every depth from 1 to 5, and
  both meet 0.05 mm and 1° from depth 3. The gap across crease seams is under 1e-14 mm.
  The same box with no crease gives the same tangent numbers (1.16°, 0.50°, 0.21°), so
  the creases add no tangent break. The open run's ends (points on one sharp edge,
  fitted with no crease rule) converge more slowly in distance: 0.18 mm at depth 1,
  then falling two- to threefold per depth. A run across the flat top was tried first
  and dropped: it changes the limit volume by under 0.01 mm³, so it tests nothing. A
  creased cage does not take the fallback for its creases.
- **The join between a fitted patch and a regular one** could break tangency, so the 1°
  bar is measured on every non-crease edge, not only those at a star point. (Both spikes
  measured 0.00° there: the Loop-Schaefer masks equal the exact B-spline net at regular
  points, to 1e-13 mm on the hand.)
- **Fillets on spline edges** are the op most likely to fail. That is a fallback, not a
  defect.
- **Export time and memory.** The hand adds a few seconds. A part with several large
  cages and many booleans could be slow; the note should not hide a long wait. No limit
  is set here.

## What is left to the builder

- The exact refinement scheme and its depth limit, held to the tolerance.
- How the STEP switch reaches the OCCT kernel.
- The tests: patch maths against `subdivide` at a high level; sewn, valid, right volume;
  creases; mirror cages; a skinned (posed) cage; fallback; the unchanged-file guarantee.

## Approaches considered

1. **Bare skins only.** Export a sub-part that is exactly `k.subdiv(cage)` as B-rep;
   anything with a later op stays tessellated. Small and safe, but most real parts cut or
   join the skin, so most would see no change.
2. **OCCT builds `k.subdiv` for STEP, with fallback.** Chosen by Scott. Later ops are
   exact; the cost is that booleans on spline patches can fail, which the fallback covers.
3. **Write the spline entities into the STEP text by hand** (as the tessellated splice
   does). Not needed: the OCCT build has the surface, sewing and solid classes, and a
   real OCCT solid is what makes approach 2's booleans possible.
4. **OCCT builds `k.subdiv` everywhere.** Rejected for now: it would give display and
   print two different surfaces and lose Pose-mode drag on any part routed to OCCT.

## After this

partforge-cloud: bump the version, and show `notes` in the export dialog (a small change
there, since no export reports anything today).
