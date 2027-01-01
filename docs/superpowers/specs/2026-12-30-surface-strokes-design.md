# Surface strokes: folds, soft shapes and panels drawn on a subdivision body

Date: 2026-12-30. Status: approved 2026-12-30. Branch:
`claude/surface-strokes-design`, from `main` at 0.244.0 (`28ffa2e0`).

The look was settled on renders of a life-size hand and a face, from a throwaway spike.

## Why

A hand or a face modelled as a `k.subdiv` body should be able to have realistic skin: folds
and wrinkles, printed on an ordinary FDM printer. No pores.

A subdivision cage cannot hold that detail. It is limited to 2,000 faces, a face can need
nearly all of them for its shape alone, and one fold needs several rows of faces.
`k.implicit` has a `detail` list, but a cage body wrapped as an implicit solid leaf took
about 680 ms to build at preview (43 ms alone) and came out kinked.

Mecha models with intricate inlays and panels may come later. That is a separate project.
This one should give it a base to build on, and nothing more.

## Goals

1. An agent can draw folds, soft raised or hollow shapes, and crisp raised or sunken panels
   on a `k.subdiv` body, by path, width and depth in mm.
2. A hand and a face with natural skin can be built with it, by ordinary part code.
3. Strokes stay in place on the skin when a slider or a pose moves the cage, and a part can
   change a stroke's depth with a parameter (a smile deepens the smile lines).
4. Dragging a pose or slider still follows the pointer.
5. Strokes never make a body fail to build that builds without them.
6. The mesh is fine enough where the strokes are, within today's triangle limits.

## Non-goals

- Pores, fine texture, height images on a cage body. (FDM would lose them.)
- Sculpting, or strokes on any body but a `k.subdiv` one.
- Mecha features: undercuts, separate inlay parts, snap-in pieces, panel gaps cut to a clearance.
- Exact B-rep strokes in STEP.
- Dragging a stroked body on a cached preview (see "Cached previews").
- Strokes that change by themselves with a pose. The part's code sets each depth.

## Anti-goals

- A body with no strokes changes in any way. Its mesh, cache key, STEP and drag stay
  byte-identical. One exception, in the picture only: while any deformed body is dragged, with
  strokes or without, the mat shadow waits until it is still if one redraw of it costs over 40 ms.
- Point indices or mesh vertices appear in the author's API.
- A stroke is weakened or dropped with no message.
- The agent has to learn a second word for something it can already say.

## Approaches

A, B and C were compared as renders, and B plus A was picked.

- **A. More cage modelling.** No new feature. Works for large forms (a rounder palm, an oval
  wrist). Too coarse for folds, and there is no room on the face.
- **B. Strokes on the smooth surface (chosen).** Paths are laid on the limit surface, and the
  mesh is moved along its normal by a profile. Fits the look; needs a finer mesh near strokes
  and care with drags.
- **C. A height image.** Good for texture, which the printer would lose. Poor for folds that
  need a place on the anatomy, and an agent cannot easily draw one.

While refining the renders, most of A moved into B: knuckles, tendons, veins, eye bags and
cheeks all worked better as wide soft strokes. A is left with overall proportions, which
`k.cage` already does. **So this project builds B only.**

## What the author writes

`k.subdiv(cage, { detail })`. `detail` is the word `k.implicit` already uses for relief
applied after meshing. (My call.)

```js
const straight = handCage(k.cage);              // the unposed cage: strokes are drawn on this
const c = handCage(k.cage); c.skin(limbs);      // the posed one: this is built
return k.subdiv(c, {
  on: straight,
  detail: [
    { kind: "soft",  path: [[33, 14, 95], [33, 14, 85]], from: "+y", width: 28, height: 3 },
    { kind: "fold",  path: [[-41, 0, 71], [-10, 0, 76], [17, 0, 92]], from: "-y", width: 1.9, depth: 1.1 },
    { kind: "panel", path: nailOutline, from: nailNormal, height: 0.4 },
  ],
});
```

| kind | takes | makes |
| --- | --- | --- |
| `fold` | `path`, `width`, `depth`, optional `rim` (0 to 1, default 0.35) | A V groove with soft edges, the skin beside it pushed up by `rim` × `depth`. |
| `soft` | `path`, `width`, `height` (negative is a hollow) | A smooth rounded ridge or hollow. |
| `panel` | a closed `path`, `height` (negative is sunken), optional `edge` (mm, default 0.35) | The area inside the path moved by `height`, with an edge `edge` mm wide. |

`panel` was added last. Nails need it: the spike's nail code was special-purpose, and a second
spike rebuilt them from one panel and one soft stroke. It is also the one kind the mecha
project will certainly use.

Shared fields:

- **`path`**: two or more `[x, y, z]` points, in mm, in the cage's own coordinates. A smooth
  curve runs through them. A panel's path is three or more points and closes itself.
- **`from`**: an axis name or a vector. Each path point slides along that direction onto the
  first surface met from that side, so the coordinate along it need not be known. Without
  `from`, a point goes to the nearest surface point. Strokes only affect skin that is
  connected to the path across the surface: a stroke on one finger never marks the next one.
- **`fade`**: how much of each end tapers, 0 to 0.5 of the length, default 0.4. Width and
  depth both taper. Not for panels.
- **`wobble`**: 0 to 1, default 0. Irregular width, depth and line, so repeated folds do not
  look stamped. The pattern comes from a hash of the path, so the same input always gives the
  same mesh. With `from` it is the path as seen from there: the coordinate along `from` changes
  nothing. Where wobble would carry a line over a gap wider than its step, the line stays
  where it was drawn. Across a shallow slot the floor joins the two sides, and it may go over.
- **`name`**: optional, used in messages. Without it a message says `detail[12]`.

`width` is the full visible width. `depth` and `height` are positive outward for `height`,
and into the body for `depth`. A depth of 0 is allowed and does nothing, so a slider can fade
a fold out. Unknown keys, missing fields and non-finite numbers are errors that name the
stroke. A path point that misses the body is not: a slider can cause that at some values only.
That stroke is left out and a build warning names it, as is one that
reaches no vertex, or a line shorter than its width whose fade leaves no vertex a quarter of its height,
unless its depth or height is 0. At most 500 strokes a body; a
life-size hand with full skin takes about 220.

**`on`** is a cage with the same faces as the one being built, at the shape the strokes were
drawn for. The strokes are placed on it, then carried to the built cage. Without it they are
placed on the built cage. A cage with other faces is an error. `on` is needed whenever a
parameter moves the cage's points and the paths do not move too. It is explicit because
guessing "the cage before `skin`" would do nothing for a face whose sliders move the
points themselves. Lint warns when a cage was posed with `skin`, has `detail`, and has no `on`.

## How it is built

1. **Place.** Lay each path on the limit surface of the `on` cage.
2. **Refine.** Split the mesh near strokes, once, using the `on` cage. Aim for an edge of a
   quarter of the narrowest stroke width there at print, and a third at preview. Every added
   vertex lies on the limit surface, not on a facet. No cracks or T-junctions.
3. **Weigh.** Store which vertices each stroke reaches and how strongly. This does not depend
   on any depth or height.
4. **Move.** On the built cage's surface: soft strokes first (they add up), then new normals,
   then folds and panels along those. Where folds cross, the deepest wins rather than the sum.
   Inside a panel, the panel wins.
5. **Ease** (below), then hand over one welded mesh as today.

Steps 1 to 3 are cached on the `on` cage and the strokes less their depths. A posed cage or a
new depth reuses them. Every vertex after step 2 is a fixed weighted sum of cage points, so a
new pose is arithmetic only.

Today the subdivision level and each quad's diagonal come from the built cage's own points, so
they can differ from pose to pose. For a stroked body the diagonals come from `on`, and the
level is the finer of the two cages' levels. Under a stroke each quad is cut along the diagonal
that runs more along its line, or a slanted fold's edges would be saw-teeth.

The method for step 2 is the builder's to choose: for example, subdividing further only near
strokes and using the existing limit masks. `subdiv/patches.js` is not enough by itself. Near
irregular points its patches are close fits, not the exact surface, and they are not a fixed
weighted sum of cage points. Plain JavaScript first; a native port only if the time targets
below are missed.

### Triangle budget

Measured on the spike's strokes, on a life-size hand and a face:

| | whole skin | under narrow strokes | triangles there at 0.3 mm edges | at 0.25 mm |
| --- | --- | --- | --- | --- |
| Hand | 50,500 mm² | 8,200 mm² | 183,000 | 264,000 |
| Face | 49,700 mm² | 2,500 mm² | 55,000 | 80,000 |

Print has room under its 1,500,000 limit. The hand does not fit preview's 200,000 at that
fineness. So when the target passes the limit, the edge length grows evenly until it fits.
At print that is a build warning. At preview it is not: a coarser preview is expected.
The spike's renders used 3 to 3.8 million triangles, so a preview will look softer than them.

### Easing: strokes never break a body

In the spike, the smooth bodies never crossed themselves, but folds made small crossings: on
the curled hand and on the face. Halving the strokes around each crossing, spread smoothly
over the nearby vertices, removed all of them: three passes on the hand (1.4% of vertices
touched), one on the face.

So: if the smooth surface is sound and the stroked one crosses itself, ease and check again, at
most 8 passes. If crossings remain, remove the strokes there completely, which returns that
patch to the sound surface. The build reports one warning naming the eased strokes. If the
smooth surface itself crosses, today's error or warning stands, unchanged.

Easing runs at preview and at print, so both show the same shape. Checking the whole mesh each
pass would be too slow: one check of a 189,000-triangle hand takes about 130 ms, and of a
758,000-triangle one about 550 ms. A new crossing must involve a triangle a stroke moved, so
only those are checked, and later passes look only around what was just eased.

The smooth body's check is strict: an edge that goes exactly through another's edge or corner is
no crossing. On a body made of round numbers, the commonest kind, a stroke can go through the far
side by such edges alone. So easing looks at close triangles a second time with every vertex
nudged by a few tolerances, inwards and then outwards. A pass-through is there both ways; skins
that only touch come apart one way or the other. The smooth body's own check is unchanged, and can
miss a pass-through of that kind.

Lowering a stroke a little can leave thin skin. In a joint that closes, a fold's raised rim or the
skin between two folds is pinched to a standing ridge. So where strokes were eased, skin with less
than 0.2 mm of body under it is eased further, unless the smooth body is itself a sheet there, under
0.7 mm thick. Easing still falls evenly at its edge and reaches no farther, so strokes that cross nothing are left as
they were drawn, thin ridges and all. Where such a ridge runs on out of the eased skin, a small
flap can remain.

## Dragging

A stroked body keeps the cage drag path. The deform runs the same steps on the main thread:
new surface points, then step 4. Vertices are tied to the finished, stroked mesh, so the tie
rules hold as they are. The viewer needs the refinement and weights: the builder chooses
whether the worker sends them or the viewer rebuilds them, within the targets.

- A drag that changes cage points, stroke depths or stroke heights stays on the fast path.
- A drag that changes a path, a width, `from`, `on`'s shape or the number of strokes rebuilds,
  as a face-count change does today.
- The easing factors of the last exact build stay in force during the drag. The next exact
  build works out new ones.
- The validity check during a drag looks at the smooth surface only, as now. Strokes cannot
  stop a handle or send a value back, because strokes never make a build fail.
- `test/cage-deform` rules apply: at the base pose, the deform equals the delivered mesh.

Targets, on the stroked hand (about 220 strokes) in Node on the calibration desktop:

| | target | measured (`npm run bench:stroke-drag`, median of three runs) |
| --- | --- | --- |
| Extra JS per drag move | 25 ms | 22.4 ms |
| Extra preview build, strokes already placed | 350 ms | at rest 137 ms, curled 261 ms, in a fist 373 ms: missed |
| Extra preview build, first placement | 800 ms | at rest 620 ms, curled 714 ms, in a fist 836 ms: missed |
| Extra print build | 5 s | 0.9 to 3.4 s: met in every pose |

The build times include easing. They are goals to tune towards; only the drag target can stop
the project. The bench draws the hand's folds deeper and wider than the part does, so that they run
into each other. In a fist both preview goals are missed, by about 5% and 7%. That is accepted:
the time goes into easing thin skin, which left about 98% less of it. Every other pose meets them,
and the shipped hand has nothing to ease.

The first task proves the drag target on a real refined mesh. If it cannot be met, stop and
reconsider: that would change the design.

## Everything else it touches

- **STEP.** A stroked sub-part is written as a tessellated solid, and the export says so. OCCT
  must refuse `detail` explicitly to get there. Today it would ignore the second argument, and
  a smooth body could pass the volume check and be exported with no message.
- **Cached previews.** The file holds the finished stroked mesh, so it looks right. It carries
  no ties, so handles that would re-pose that body stay hidden there, as they do for a body
  made of several cages. *This is a loss for a published posable part that gains strokes*,
  and the natural next step after this project.
- **Creased cages** take strokes. As today, they have no fast drag.
- **Unions, cuts, labels, colours** work on a stroked body as on any other.
- **Cache keys.** `detail` and `on` join the `k.subdiv` key and the probe's hashes. The probe's
  shape hash leaves out depths and heights, as it leaves out cage points.
- **Provenance and selection.** A click still answers with the cage face under it.
- **Lint and errors.** Shape checks of `detail` run without a kernel. New messages go in
  `docs/ERROR-PATTERNS.md`.
- **Contract.** An optional argument, so additive within contract v4. OCCT refuses `k.subdiv`
  outside STEP, as today.

## Printing

A life-size test piece (fingers, a palm patch and a brow, sliced for a 0.4 mm nozzle and 0.16 mm
layers, folds on upright walls) was printed, and every line on it could be seen. The finest folds
were 1.65 mm wide and 0.24 mm deep, as `width` and `depth`. The hardest line to see was the free
edge of a nail, a panel edge 0.15 mm high. The guide gives these sizes as advice. Top faces and
sizes below these are untested. No automatic "too fine to print" check in this project.

## Documentation and proof

- A "Drawing on the surface" section in `docs/domains/organic.md`: the three kinds, `on`, and
  short advice on natural folds (uneven spacing, broken lines, wide soft shapes first).
- One new reference part, `skin-hand.js`: a posable hand with skin drawn from the anatomy. The
  existing `cage-hand.js` stays as it is, because the guide quotes it.
- Tests: strokes off is byte-identical; same input gives the same mesh; closed, crack-free
  meshes; strokes hold their place through a full curl; deform equals the exact build; easing
  clears a built-in crossing and names the stroke; a stroke on one finger leaves its
  neighbour's vertices untouched.
- `skin-hand` is judged by eye on renders, and it slices without repair warnings.
- The tests take their heavy strokes from `skin-hand` too.

## Order of work

1. The test print: a small plate of folds made as an ordinary part. It can run beside
   everything else.
2. Refinement and the drag target. Stop here if the target fails.
3. The three stroke kinds and easing.
4. The drag path.
5. STEP, preview file, lint, guide, `skin-hand.js`. The partforge version bump rides in the PR.
6. partforge-cloud: bump the dependency and regenerate its prompt.

Afterwards, each its own piece of work: handles on cached previews, and mecha.

## Calls made while writing

Approved with the design:

- `panel` as a third kind.
- The word `detail`, and `on` being written by the author instead of guessed.
- Published pages lose the drag on a stroked body until a follow-up.
- A stroke that misses the body is skipped with a warning; one that crosses is eased with a warning.
- STEP gets a mesh, not exact faces, for a stroked body.

## Left to the builder

The refinement method, the exact profile curves (match the spike's renders by eye), the
smoothing of a path on the surface, how skin "connected across the surface" is found, how the
viewer gets its weights, and file layout. Known looks to improve on: folds too alike from
finger to finger, dark dips below the fingers, hard lines at the mouth corners. Those come from
where the spike drew its strokes, not from the method.

The spike's code is not product code and is not to be copied in.
