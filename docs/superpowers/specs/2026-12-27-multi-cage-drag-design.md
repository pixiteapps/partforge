# Fast drags for a body made of several cages

Date: 2026-12-27. Follows `2026-11-22-cage-pose-drag-design.md`, whose version 1 limit this
lifts: "A piece unioned onto the body (eyes, nails) has vertices that cannot be tied, so that
sub-part rebuilds on each move as today. Moving such pieces with the skin under them is a
follow-up, not built here."

## Why

A forge in partforge-cloud builds a human head from three `k.cage({ mesh })` cages read from
a data file (the head, 1,974 quads; the upper and lower teeth, 1,670 each), smooths each with
`k.subdiv`, joins them with `k.union` and cuts the base flat. Each slider adds a stored
offset to the cage points. Every slider move rebuilds the whole body: 1.1 to 2.7 s a move at
preview quality on an Apple M1 Max under load (0.75 s idle).

The cage drag path (`skin/cage-deform.js`, `skin/skin-drag.js`) would move the last exact
mesh from the new cage points with no kernel, but it takes one cage only.

Measured for this design, in Node on the same machine, on that head:

| Work a drag move would do | Time |
| --- | --- |
| The build probe (`probeSubPartPose`, build scope), of it about 100 ms in `createCage`'s mesh checks (`meshState` and its `groups`) | 125 ms |
| The smooth surface of all three cages (`applySubdivPlan`) | 2.7 ms |
| The drag validity check on all three (`dragValidity`, level 1) | 56 ms |

So three things stand between that head and a fast drag: the one-cage rule, the cost of
reading a large mesh cage, and the cost of the validity check on a large cage.

## Goals

- A sub-part whose build is a union of two or more crease-free `k.subdiv(cage)` bodies,
  optionally cut by plain solids, takes the cage drag path, for sliders and Pose-mode
  handles alike.
- On the head above, a later move of a slider drag costs at most 40 ms of main-thread JS
  in Node (probe + validity + deform), measured by the bench.
- `k.cage({ mesh })` on a 2,000-face mesh costs at most 8 ms (it is about 60 to 100 ms now).
  This also shortens every exact build and every probe of such a part.
- A one-cage body behaves and delivers exactly as today, byte for byte.

## Non-goals

- Ties in the cached preview file (GLB) for a multi-cage body. `exportPreview`, the
  decoder, `preview-cage.js` and `measure()`'s `previewTieKeys` keep their one-cage rule: a
  multi-cage body's file carries no ties and is not re-posed by `mountPreview`.
- Plain (non-cage) pieces unioned onto a cage body. Their vertices still cannot be tied.
- Creased cages. Implicit bodies. A cage body that is moved (`translate`, `rotate`) after
  `k.subdiv`.
- Redoing the union or the cut during a drag. The mesh is display only until the exact
  build lands (150 ms pause, or release), as today.
- A check that two cages of one body pass through EACH OTHER. They are meant to (teeth
  buried in flesh). Each cage is checked against itself only.

## Approaches

1. **Several cages on the existing path (chosen).** Each delivered triangle already carries
   the faceID of the limit triangle it came from, and Manifold keeps a run per original, so
   a vertex's cage is known. The ties gain a per-vertex cage index; the viewer keeps one
   plan per cage. A vertex on the curve where two cages meet lies in the plane of its own
   triangle's source, so its tie is exact at rest and drifts only as the two surfaces move
   apart during a drag.
2. **One cage with several shells.** Rejected: `k.cage` requires one piece, and the
   self-intersection check would refuse shells buried in each other.
3. **A sub-part per cage.** Rejected: the forge must export one solid, and the pieces
   overlap.
4. **A worker drag build.** Rejected in the 2026-11-22 design for the same reason as then:
   the Manifold import and booleans alone cost more than the budget.

## Design

### 1. Reading a mesh cage quickly

`meshState` in `geometry/subdiv/cage.js` keeps every check, every message and the order in
which a mesh with several faults reports them. Only the data structures change: integer
keys in typed arrays or `Map<number, …>` in place of string keys, and a union-find with
path compression in place of `groups`' parent chain. `test/subdiv-cage-mesh.test.js` must
pass unchanged.

### 2. Ties for several cages

`toMesh({ ties: true })` (`manifold-backend.js` `skinTies`) today returns null unless every
skin run is the same body. New rule: every skin run must belong to a preview, crease-free
`k.subdiv` body with no transform on it; at most `MAX_TIED_CAGES` (8) such bodies; every
vertex tied; every vertex placed from its tie on its own body's rest limit mesh lands where
it was delivered (`tiesHold`, per body).

- One body: `{ key, level, tri, w }`, unchanged.
- Two or more: `{ cages: [{ key, level }, …], cage: Uint8Array, tri, w }`, with no
  top-level `key` or `level`. `cage[v]` indexes `cages`; `tri[v]` is a limit triangle of
  that cage. `cages` is in the order the bodies first appear in the mesh's runs.

A consumer that reads `ties.key` (the preview encoder, `preview-cage.js`,
`previewTieKeys`) must treat ties with no `key` as no ties. Check each.

### 3. The probe and the viewer

- `pose-probe-core.js`: `cagePosable` allows `cages.length >= 1` (at most `MAX_TIED_CAGES`),
  none creased. `flagsFor` already keeps `_cageSpace` through a union of cage results.
- `cage-deform.js`: `cagePosableEntry` drops the one-cage test. A base holds one
  `{ snapshot, plan, limitNormals }` per cage plus the ties. The probe gives snapshots in
  call order and the ties give cages in run order, and two cages may share a topology key
  (the two tooth rows do), so a base is made by MATCHING: each tie cage takes the first
  unused probe snapshot with its key whose rest surface its vertices land on (`tiesHold`
  on that cage's vertices). No match for any cage means no base, and the exact build
  answers as today.
- `deformCage` and `cagePoseValidity` take the live entry's `cages` (all of them), map
  them through the match, and work cage by cage. Validity is the first cage's refusal, its
  message unchanged.
- `skin-drag.js` and `mount.js` pass the whole `cages` list where they pass `cages[0]`.
- The shape hash rule is unchanged: equal `shapeHash` and the same topology per cage.

### 4. The validity check's cost

`dragValidity` was budgeted at 5 ms a move on the cage hand. On 5,300 faces it costs 56 ms.
First profile `selfIntersections` on a large cage and take any speed-up that leaves its
answers identical. Then, in `skin-drag.js`: when a base's last check took longer than
`VALIDITY_BUDGET_MS` (8), the drag checks one move in every `ceil(last / budget)` and draws
the moves between unchecked. A pause or a release still ends in the exact build, whose
full check decides, and a refused exact build puts the slider back to
`lastValidParams()` as today. A body whose check fits the budget is checked every move, as
today.

### 5. Proof

- A fixture part `test/fixtures/two-cage.js`: two mesh cages (a body and a smaller one
  buried in its side) unioned and cut, moved by one slider each.
- `npm run bench:cage-drag` gains a large case: three cages of 1,944, 1,734 and 1,734
  quads (subdivided cubes, generated in the script), reporting probe, validity and deform
  per move against the 40 ms goal.
- The docs' "A drag that moves the cage's points follows the pointer" (in
  `docs/domains/organic.md`) says that several cages joined together qualify, and what
  does not. `AGENTS.md`'s Pose drag paragraph is brought up to date. Version 0.239.0.

## Left to the builder

Names of helpers, the exact typed-array layout in `meshState`, how the base stores the
per-cage vertex lists, and the profile-led changes in `selfIntersections`.
