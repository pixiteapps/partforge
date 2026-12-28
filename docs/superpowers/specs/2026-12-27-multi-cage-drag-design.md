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
- `.label()` keeps cage space in the probe, as the backend's ties survive it (one body or the
  union, before or after the cut). The label and its name stay in the hashes. (Added after the
  final review.)
- The viewer's probes read the part's `data`. A build that calls `k.data` is refused in a dry
  run without it, so a head whose cages come from a data file never got a base. `mount.js`
  resolves the declared data on the main thread (`probe-data.js`): lazily, when a probe is first
  refused, once per mount, never again after a failure. Deliveries that landed before it are
  re-probed when it arrives, but not during a handle drag. Until it lands, or if it fails, every
  move rebuilds. (Added after the final review.)

### 4. The validity check's cost

`dragValidity` was budgeted at 5 ms a move on the cage hand. On 5,300 faces it costs 56 ms.
First profile `selfIntersections` on a large cage and take any speed-up that leaves its
answers identical. Then, in `skin-drag.js`, a slider drag rations the check. (This paragraph
gives the rule as built.) The ration is decided once per move for the whole drag. A move's
cost is the sum of the checks it ran, over every body it moved. When the smaller of the last
two costs is over `VALIDITY_BUDGET_MS` (8), the drag checks one move in every
`ceil(cost / budget)`, at most `MAX_VALIDITY_SKIP` (8), and draws the moves between
unchecked. Two readings are needed, so one cold or stalled check rations nothing: a steady
20 ms check runs on moves 1, 2, 5, 8. A drag's first move is always checked, and so is every
move while a body is held. The pose is also checked at a release, before a pause build and
before a capture (`checkSettled()`); a refusal there puts the slider back to
`lastValidParams()`. The exact build's full check still has the final word. A handle drag is
never rationed, and a drag whose checks fit the budget is checked every move, as today.

A cage whose base pose already fails the drag check is not checked during drags on that base,
so a person can work their way out of a bad pose and a fault in one cage does not block the
sliders of the others. The base pose is checked once per base, on that cage's first refusal: a
sound body never pays for it. If the exact build after such a drag still reports the crossing,
the drag's keys stay where they are. (Added after the final review.)

### 5. Proof

- A fixture part `test/fixtures/two-cage.js`: two mesh cages (a body and a smaller one
  buried in its side) unioned and cut, moved by one slider each.
- `npm run bench:cage-drag` gains a large case: three cages of 1,944, 1,734 and 1,734
  quads (subdivided cubes, generated in the script), reporting probe, validity and deform
  per move against the 40 ms goal. Its points come from `k.data` and its body is labelled.
- The docs' "A drag that moves the cage's points follows the pointer" (in
  `docs/domains/organic.md`) says that several cages joined together qualify, and what
  does not. `AGENTS.md`'s Pose drag paragraph is brought up to date. Version 0.239.0.

## Measured

All of this is Node 24.19.0 on an Apple M1 Max (macOS 27.0.1), 2026-12-27, not a browser. The
one-minute load average was about 31 and falling: a test run had just ended and a backup was
using one core.

### The bench

`npm run bench:cage-drag`. The case is generated: a 1,944-quad ball and two 1,734-quad ones in
its side, unioned, cut and labelled, their points and faces read from `k.data`, one slider
scaling the ball. It goes through the stock skin controller: the delivery is recorded first, the
part's data is resolved when the first probe is refused, and the moves follow. It stops with an
error if the body no longer follows for its data or its label.

```
CPU ms, median of 12, preview tier, Node v24.19.0

cage-hand: level 3, 370 cage faces, 47360 triangles
  cage code           5.9
  levelFor           21.3
  subdivide           1.7
  selfIntersect      41.1
  manifold           33.5
  cut                38.3
  toMesh             18.0
  toMesh+ties        24.3
  whole build       158.4
  ties                6.2   (toMesh+ties − toMesh)
  drag sum           95.7   (cage code + manifold + cut + toMesh)

organic-whale: level 2, 132 cage faces, 4224 triangles
  cage code           1.0
  levelFor            1.7
  subdivide           0.2
  selfIntersect       2.7
  manifold            2.7
  cut                 3.8
  toMesh              1.0
  toMesh+ties         1.3
  whole build        51.0
  ties                0.3   (toMesh+ties − toMesh)
  drag sum            8.5   (cage code + manifold + cut + toMesh)

cage-hand drag, CPU ms, median of 20: 141918 delivered vertices, 47360 limit triangles (level 3)
  deformCage          4.8
  skin deform()      11.6   (live probe + check + deformCage)
  first deform       26.9   (the drag state, then a deform)
    plan             10.5
    check             3.0
    copies            0.2
  bytes held: idle 0 MB (references to the delivery); during a drag 9.9 MB (plan 3.4, copies + scratch 6.5)
  dragValidity L1      2.1   (the drag's level)
  dragValidity L2      8.1
  first curl refused (knuckles 90°, thumb 60°): full check 69°, drag check 69.5°

three-cage drag, main-thread CPU ms, median of 24 moves, every move checked: 1,944 + 1,734 + 1,734 cage faces, 84,282 delivered vertices; points from k.data, body labelled
  probe              15.9
  validity           23.0
  deform              3.0
  total              41.8
  slowest total      42.6
  wall total         41.9
  first move         70.2   (also makes the drag state)
  exact build       143.0   (process CPU ms, median of 6)
  FAIL: a checked move costs 41.8 ms against the 40 ms goal
  budget rule        26.4   (mean per move; checks over 8 ms leave the next moves unchecked: 31 of 94 checked, one in 3.0)
```

### The real head

The forge's own build, unchanged, label included (83,688 triangles, three cages, points from
`k.data`), driven through `createSkinDrag` and `createProbeData` as `mount.js` drives them, with
a stub in place of the viewer. The script is not in the repo. Wall-clock ms, timed inside the
controller through its own `probe` and `now`; the last of three runs, with the range of all three.

| Work | How it was measured | Time | Three runs |
| --- | --- | --- | --- |
| Exact preview build | median of 5 warm builds with ties | 470 ms | 470 to 509 |
| First move of a drag | one move, engine warm; also makes the drag state | 115 ms | 115 to 153 |
| Probe, per move | median of 50 moves | 20.2 ms | 20.0 to 20.5 |
| Validity, per move | same moves, every move checked | 32.8 ms | 31.9 to 32.8 |
| Deform, per move | same moves, the rest of `deform()` | 7.8 ms | 7.4 to 7.8 |
| Total with a check on every move | same moves, the whole `deform()` | 61.1 ms | 59.5 to 61.4 |
| Average under the ration rule | mean of 96 moves in whole cycles, 20 of them checked | 36.6 ms | 35.0 to 44.4 |

- **The head misses the 40 ms goal on a checked move** (about 60 ms). Its average under the
  ration rule is inside the goal in two runs of three; the third held one 244 ms stall in its
  checked drag, and its mean was 44.4 ms (36.7 ms of CPU). An unchecked move costs about 28 ms.
  A handle drag checks every move, so it pays the full cost.
- **The bench's case misses the goal too**, narrowly (41.8 ms). Before its points came from
  `k.data` it measured 38.7 ms, and its probe 12.7 ms: each probe copies the arrays and turns
  them into rows, as the build does. The validity check is over half of each move.
- Under the ration rule, two of the bench's moves in three skip the check, and four of the
  head's in five.
- These are warm moves. The first moves after a page loads cost more, and so does the first
  move of each drag.
- The browser also fetches and parses the data file once more, on the main thread, when the
  part opens. That was not timed.
- No browser was measured.
- `first curl refused` starts from 0° now. It started at 90° and so reported 90° for both
  checks, once the hand's thumb could reach the index finger earlier than that.

One matching rule was built differently from section 3. Cages that share a topology key make
a base only when each one's vertices lie on exactly one unused snapshot; an ambiguous match
makes none.

Known limits: the main thread reads the data through the page's own `fetch`. A host that
answers its own URL scheme only inside the worker must answer it on the page as well, or a body
built from such a file rebuilds on every move. A cached preview (`mountPreview`) has no data, so
it offers no handles on such a body.

## Left to the builder

Names of helpers, the exact typed-array layout in `meshState`, how the base stores the
per-cage vertex lists, and the profile-led changes in `selfIntersections`.
