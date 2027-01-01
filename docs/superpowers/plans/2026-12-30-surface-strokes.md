# Surface Strokes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `k.subdiv(cage, { detail, on })` draws folds, soft shapes and panels on a subdivision body, and the strokes follow poses and sliders at drag speed.

**Architecture:** A refined plan extends today's `subdivPlan` with local Catmull-Clark levels near the strokes, so every vertex stays linear in the cage points. Strokes are placed once on the `on` cage as per-vertex weights; one pure function turns points + weights + depths into the stroked mesh, and both the worker's build and the viewer's drag call it. The worker sends the refined topology, weights and easing with the ties.

**Tech Stack:** Plain ESM, vitest, Manifold (WASM). Node 24 (`source ~/.nvm/nvm.sh && nvm use 24`). No new dependency, no native code.

**Spec:** `docs/superpowers/specs/2026-12-30-surface-strokes-design.md`. Read it first. "The hand's strokes" below are a full set of about 220 strokes and nails on a life-size hand; in the finished branch they are `skin-hand.js`'s, through `test/helpers/skin-hand-strokes.js`.

## Global Constraints

- A call with no `detail`, `detail: []` or `{}` is today's `k.subdiv(cage)`: same cache key, mesh bytes, ties, STEP and drag.
- Kinds and fields, exactly: `fold { path, width, depth, rim = 0.35 }`, `soft { path, width, height }`, `panel { path, height, edge = 0.35 }`; shared `from`, `fade = 0.4` (0 to 0.5, not on panels), `wobble = 0` (0 to 1, not on panels), `name`. At most 500 strokes.
- Malformed input throws, naming the stroke. A stroke that cannot be placed is skipped with a build warning. Strokes never make a sound body fail.
- Edge length near strokes: narrowest width / 4 at print, / 3 at preview. A panel counts as `2 × edge` wide, along its outline only. Triangle limits stay 200,000 and 1,500,000.
- Every refined vertex is on the limit surface and is a fixed weighted sum of the cage points. Do not use `subdiv/patches.js` for this.
- Easing: halve around crossings, at most 8 passes, then remove there; one warning.
- Targets on the stroked hand: +25 ms JS per drag move (a gate, Task 2); +350 ms preview build with strokes placed, +800 ms first placement, +5 s print (goals).
- Deterministic: no `Math.random`, no clock, `hypot3` from `geometry/js-math.js` instead of `Math.hypot`.
- New files under `src/framework/geometry/subdiv/` are pure: no kernel, no DOM, worker-safe. `test/worker-layering.test.js`, `test/core-parity.test.js` and `test/verify-golden.test.js` stay green, unedited.
- `cage-hand.js` and its guide section do not change.
- Timing tests use `cpuMs` from `test/helpers/cpu-pace.js`. On a failure, grep `docs/ERROR-PATTERNS.md` first.
- Commit after each task, ending `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. **Do not push** before the final review.

## Review Focus

- A path that jumps across a gap (index finger to middle finger): skipped with a warning, never a groove through the air or onto both. Test in Task 4.
- `on` listing the same faces in another order than the built cage (an extrude can renumber side faces with a pose): strokes land in the same place. Test in Task 5.
- A slider that makes one path miss at some values: the body builds with the other strokes, the warning names the skipped one. Test in Task 5.
- A stroke far thinner than the limits allow (`width: 0.01`): bounded triangles and time, plus the print warning. Test in Task 1.
- A drag that changes only a depth, moving no cage point: follows the pointer. Test in Task 7.

---

## Files

| File | Holds |
| --- | --- |
| `subdiv/refine.js` | Local levels, crack-free triangulation, positions from cage points |
| `subdiv/stroke-move.js` | Weights + depths → moved mesh. The one deform, for worker and viewer |
| `subdiv/stroke-read.js` | Validation and the lowered form of `{ detail, on }` |
| `subdiv/stroke-place.js` | Paths onto the surface; weights per stroke |
| `subdiv/stroke-ease.js` | Crossing check on moved triangles, easing |
| `subdiv/stroked.js` | Puts the above together: `meshStroked` |

(all under `src/framework/geometry/`)

### Task 1: A mesh refined near given places

**Files:**
- Create: `src/framework/geometry/subdiv/refine.js`, `test/subdiv-refine.test.js`
- Modify: `src/framework/geometry/subdiv/surface.js` (export what refine needs; no behaviour change)

**Interfaces:**
- Consumes: `subdivPlan(snapshot, level)`, `applySubdivPlanAt`.
- Produces:
  - `refinePlan(plan, points, wantEdge, { maxTriangles }) → Refined`. `wantEdge(x, y, z)` is the edge length wanted at a point (`Infinity` for none). `Refined = { level, locals, vertexCount, indices: Uint32Array, triFace: Uint32Array, triRegion?, regions?, creasePairs?, scale }`; `scale` is 1, or the factor the edges had to grow by to fit `maxTriangles`.
  - `applyRefined(plan, refined, points) → Float64Array` positions, `3 × vertexCount`.
  - `locals` is plain typed arrays only, so it can be posted from a worker.

Method: start at the plan's level. A quad whose longest limit edge exceeds the smallest `wantEdge` at its corners and centre splits. Neighbours differ by at most one level. For each further level, step only the split quads plus the halo of neighbours the Catmull-Clark and limit masks need, crease rules included. A coarse quad beside split ones is triangulated through its neighbours' edge points, so no vertex lies inside another triangle's edge. Stop at level 8 in total. To fit `maxTriangles`, grow every wanted edge by 1.25 and start again.

- [ ] **Step 1:** Failing tests, on `quadSphere(6)`, a creased box cage and `cage-hand`:
  - `wantEdge = () => Infinity`: positions, indices and `triFace` are bit-identical to `applySubdivPlan`;
  - a small ball of `wantEdge` 0.3: every edge inside it is ≤ 0.3 mm; every mesh edge has exactly two triangles, opposed; volume is positive;
  - each refined vertex equals the same vertex of a uniform subdivision at its level, within 1e-9 mm (compare up to level 5);
  - linear: `applyRefined(2·A − B) = 2·applyRefined(A) − applyRefined(B)` within 1e-9, for two poses of the hand;
  - a wanted edge of 0.0025 (a 0.01 mm stroke) on the hand with `maxTriangles: 200_000`: at most 200,000 triangles, `scale > 1`, under 2 s of `cpuMs`;
  - a creased cage keeps `triRegion` and `creasePairs`, and no crease edge moves.
- [ ] **Step 2:** Run `npx vitest run test/subdiv-refine.test.js`. Expect FAIL (no module).
- [ ] **Step 3:** Implement. Run it with `test/subdiv-plan.test.js` and `test/subdiv-surface.test.js`: PASS.
- [ ] **Step 4:** Commit.

### Task 2: The move, and the drag gate

**Files:**
- Create: `src/framework/geometry/subdiv/stroke-move.js`, `test/subdiv-stroke-move.test.js`, `scripts/bench-stroke-drag.mjs`
- Modify: `package.json` (`bench:stroke-drag`)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `Weights = { count, start: Uint32Array(count + 1), kind: Uint8Array, vertex: Uint32Array, w: Float32Array, rim: Float32Array }`. Stroke `s` owns entries `start[s] … start[s+1]`. `w` is 0 to 1; `rim` is the raised share beside a fold, 0 for other kinds. `kind`: 0 soft, 1 fold, 2 panel.
  - `moveStrokes(positions, indices, weights, amounts, ease, scratch?) → { positions, normals }`. `amounts[s]` is the signed height or the depth; `ease` is a `Float32Array` per vertex or null.
  - `vertexNormals(P, I, out)`, moved here from `skin/cage-deform.js`, which imports it.

Arithmetic, per vertex, with `n₀` the smooth surface's normal and `n₁` the normal after the first move:
`p₁ = p + ease · Σ soft(amount · w) · n₀`. Then `cut = max fold(amount · w)`, `lift = max fold(amount · rim)`, `m = max panel(w)`, and
`p₂ = p₁ + ease · ((1 − m)(lift − cut) + m · panelHeight) · n₁`, `panelHeight` being that of the panel with the largest `w`.

- [ ] **Step 1:** Failing tests on a small flat grid: one soft, one fold with rim, two crossing folds (the deeper wins, not the sum), a fold through a panel (the panel's height inside), `ease = 0` leaves a vertex still, all amounts 0 returns the input positions exactly.
- [ ] **Step 2:** Implement; run; PASS. Run `test/cage-deform.test.js` for the moved function: PASS, unedited.
- [ ] **Step 3:** Write the bench: `cage-hand` at preview, refined around the hand's strokes and nails, with weights from plain nearest-segment distance (exact shapes do not matter here). Report the median `cpuMs` of 20 curl moves for `applyRefined`, `moveStrokes` and placing the delivered vertices, against today's smooth-only deform.
- [ ] **Step 4: GATE.** Run `npm run bench:stroke-drag`. The extra per move must be ≤ 25 ms. If it is over after one round of profiling, stop, commit, and report the numbers. Do not start Task 3.
- [ ] **Step 5:** Commit, with the measured numbers in the message.

### Task 3: Reading `{ detail, on }`

**Files:**
- Create: `src/framework/geometry/subdiv/stroke-read.js`, `test/subdiv-stroke-read.test.js`
- Modify: `types/kernel.d.ts` (`subdiv(cage, options?: SubdivOptions)`, `SurfaceStroke` as a union of the three kinds)

**Interfaces:**
- Produces:
  - `readStrokes(options, snapshot) → null | Lowered`; null for `undefined`, `{}` or an empty `detail`.
  - `Lowered = { on: snapshot | null, strokes: [{ kind, name, path, from: unit vector | null, width, amount, rim, edge, fade, wobble }] }`, defaults filled in. `name` falls back to `detail[i]`.
  - `strokeShapeKey(lowered) → string`: everything but the `amount`s, with `on`'s points included. `strokeAmounts(lowered) → Float64Array`.

- [ ] **Step 1:** Failing tests. Each of these throws `subdiv: detail[2] …` (or the stroke's `name`): an unknown kind; an unknown key (naming it and the allowed keys); a missing or non-finite number; `width`, `edge` ≤ 0; `depth` < 0 ("use a soft stroke or a negative height"); a `path` of one point, or two for a panel; repeated path points; `rim`, `fade`, `wobble` out of range; `fade` or `wobble` on a panel; a zero `from`. Also: 501 strokes, an unknown option key, `on` that is not a cage, `on` with other faces ("the cage in `on` must have the same faces as the cage being built"), `on` with no `detail`.
- [ ] **Step 2:** Tests that pass: `depth: 0`, negative `height`, `from` as `"+y"` and as a vector; `strokeShapeKey` is equal when only amounts differ, and differs for a path, width, `from`, `rim`, count or `on` point.
- [ ] **Step 3:** Implement; compare `on` with `sameTopology`. Run: PASS. Commit.

### Task 4: Placing strokes

**Files:**
- Create: `src/framework/geometry/subdiv/stroke-place.js`, `test/subdiv-stroke-place.test.js`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces:
  - `layPaths(mesh, strokes) → { lines: (Float64Array | null)[], skipped: [{ name, reason }] }`, each line being points about `width / 8` apart on the surface (at most 0.5 mm apart).
  - `wantEdgeFor(lines, strokes, tier) → wantEdge` for `refinePlan`.
  - `strokeWeights(mesh, lines, strokes) → Weights`.

Profiles, with `x` the distance from the line over half the tapered width, and `a` the taper (smoothstep over `fade` of the length at each end):
- soft: `a · (1 − x²)²` for `x < 1`;
- fold, cut: `a · c(x)`, where `c(0) = 1`, `c(0.5) ≈ 0.2`, `c(1) = 0`, with a softly rounded bottom; rim: `a · rim · r(x)`, a smooth bump from 0.35 to 1 peaking near 0.65. The rim is inside `width`: `width` is the full visible width. Tapered width is `width · (0.5 + 0.5a)`;
- panel: smoothstep of the signed distance to the loop over `edge`, centred on the loop. The loop's inside is the side with less surface area.

Reach is found by walking mesh edges out from the line, so nothing across a gap is touched. Distances are to line segments, not to sample points. `wobble` scales three smooth noises seeded by a hash of the path: up to 30% of depth, 20% of width, and 0.35 × width sideways.

- [ ] **Step 1:** Failing tests on a sphere and on `cage-hand`:
  - a fold of width 2: weight 1 on the line, 0 beyond 1 mm, both ends taper to 0; `fade: 0` keeps the full weight at the ends;
  - `from: "+y"` takes the first surface met from that side, whatever the points' `y`; without `from`, the nearest point;
  - a fold along the index finger's side facing the middle finger: no vertex of the middle finger has weight;
  - a path from the index finger to the middle finger (`from: "+y"`): skipped, reason "its path crosses a gap in the surface";
  - a point that misses with `from`: skipped, reason "point 3 misses the body";
  - a panel on the sphere: weight 1 at its centre, 0.5 on the loop, 0 past `edge / 2`; the same for the reversed loop; no ripple along the loop (spread of weight at a fixed distance under 0.05);
  - two runs are bit-identical; `wobble: 1` differs from `wobble: 0` and repeats exactly; two different paths wobble differently.
- [ ] **Step 2:** Implement; run; PASS. Commit.

### Task 5: Easing, and the whole mesh

**Files:**
- Create: `src/framework/geometry/subdiv/stroke-ease.js`, `src/framework/geometry/subdiv/stroked.js`, `test/subdiv-stroke-ease.test.js`, `test/subdiv-stroked.test.js`
- Modify: `src/framework/geometry/subdiv/self-intersect.js` (a query for crossings involving marked triangles; today's `selfIntersections` output and order unchanged), `subdiv/index.js` (re-export)

**Interfaces:**
- Produces:
  - `crossingTriangles(mesh, marked: Uint8Array) → Uint32Array` in `self-intersect.js`.
  - `easeStrokes(move, mesh, weights) → { ease: Float32Array | null, passes, removed: boolean, strokes: number[] }`; `move(ease)` returns the moved mesh.
  - `meshStroked(snapshot, tier, lowered, { memo, maxTriangles }) →` what `meshSubdiv` returns, plus `stroked: { refined, weights, ease }`. `memo` is a `Map` the caller owns; it keeps the last 4 placements (plan, refinement, weights) by `strokeShapeKey` + tier + level.

- [ ] **Step 1:** Failing tests:
  - easing: two deep folds 1 mm apart on a tight bend cross; after easing nothing crosses, the warning is `subdiv: strokes eased where the surface would pass through itself: detail[0], detail[1]`, and vertices more than 4 rings from the crossing are not eased;
  - a case built so 8 passes cannot clear it: the strokes are gone there, the body builds, `removed` is true;
  - `crossingTriangles` agrees with `selfIntersections` on the curled hand;
  - a smooth body that already crosses itself gives today's message at preview and today's error at print, whatever its strokes;
  - `on` with its faces listed in another order gives the same mesh as `on` in the built order;
  - a stroke that misses: the others are drawn; warning `subdiv: stroke "x" was left out: point 0 misses the body`;
  - `on` and built cage at different levels: the finer level is used; diagonals are `on`'s;
  - print over budget warns `subdiv: the strokes are drawn with edges 1.6 times longer than they need, to stay within 1500000 triangles — use fewer or wider strokes`; preview does not warn;
  - every output is closed, with positive volume;
  - a second call with only `amount`s changed reuses the memo (`refined` is the same object).
- [ ] **Step 2:** Implement. After a pass, re-check only the triangles near what was eased; one full marked check at the end. Run: PASS.
- [ ] **Step 3:** Add the stroked hand's build rows to the bench: first placement, placed, print. Tune towards 800 ms, 350 ms and 5 s. Missing one is reported, not a stop.
- [ ] **Step 4:** Commit.

### Task 6: `k.subdiv(cage, options)` in the kernel

**Files:**
- Modify: `src/framework/geometry/manifold-backend.js` (`subdiv`, `skinTies`), `src/framework/geometry/occt-backend.js` (`subdiv`), `docs/KERNEL-CONTRACT.md`
- Test: `test/subdiv-strokes-kernel.test.js`, `test/step-subdiv-strokes-occt.test.js`

**Interfaces:**
- Consumes: `readStrokes`, `meshStroked`.
- Produces:
  - Cache key `h("subdiv-stroked", snapshot, tier, lowered)`. The plain key is untouched.
  - `strokedKey(topologyKey, lowered)` in `stroke-read.js`, for ties and the probe: topology plus `strokeShapeKey`.
  - Ties of any body holding a stroked cage use the several-cages shape, even for one cage: `{ cages: [{ key: strokedKey, level, stroked: { refined, weights, ease } }], cage, tri, w }`. The preview file, `preview-cage.js` and `previewTieKeys` ignore ties with no top-level `key`, which is the behaviour the spec asks for. Do not edit them.

- [ ] **Step 1:** Failing kernel tests: no options, `{}` and `detail: []` hit the same cache entry and give the same bytes and ties as today; a stroked body is watertight, unions, cuts, labels and exports STL and 3MF; strokes' warnings appear again on a cache hit; `_subdivSource` gives the refined triangles with their cage faces, so a click answers with the cage face; stroked ties place every vertex within `TIE_TOLERANCE`; two stroked cages and a plain one unioned are tied; `exportPreview`'s file for a stroked body holds the stroked shape and no ties.
- [ ] **Step 2:** Failing STEP test: a part whose only cage body has shallow strokes exports as a mesh, with the note `… was written as a mesh: k.subdiv with detail has no exact surface`; the same part without `detail` exports exactly, with the DATA section it has today.
- [ ] **Step 3:** Implement. OCCT throws that reason before building when `readStrokes` is not null. Run both files with `test/subdiv-kernel.test.js`, `test/subdiv-ties.test.js`, `test/subdiv-ties-multi.test.js`, `test/step-subdiv-occt.test.js` and `test/gltf-encode-ties.test.js`: PASS, old files unedited.
- [ ] **Step 4:** Commit.

### Task 7: Dragging a stroked body

**Files:**
- Modify: `src/framework/pose-probe-core.js` (`subdiv` in the session), `src/framework/skin/cage-deform.js`, `src/framework/jobs.js` (the transfer list, line 241)
- Test: `test/cage-deform-strokes.test.js`, `test/pose-probe-cage-strokes.test.js`, additions to `test/mount-cage-drag.test.js`

**Interfaces:**
- Consumes: the ties shape of Task 6; `applyRefined`, `moveStrokes`, `strokedKey`, `strokeAmounts`.
- Produces: a probe entry's `cages[i]` gains `strokes: Lowered` for a stroked cage. `baseHash` covers everything; `shapeHash` uses `strokedKey`, so it leaves out cage points and amounts.

- [ ] **Step 1:** Failing probe tests: moving cage points or changing a depth keeps `shapeHash` and changes `baseHash`; changing a path, width, `from`, stroke count or `on`'s points changes `shapeHash`; malformed `detail` gives `trusted: false, threw: true`; an unstroked entry is exactly today's.
- [ ] **Step 2:** Failing deform tests, on the hand with its strokes:
  - at the base pose the deform equals the delivery within `TIE_TOLERANCE`, and its normals within 0.1°;
  - at a 40° index curl it equals an exact build of that pose given the base's `ease`, within `TIE_TOLERANCE`;
  - changing only a depth moves only that stroke's vertices;
  - a mixed body (one stroked cage, one plain) moves both;
  - a live entry whose stroke shape differs is refused, writing nothing;
  - the validity verdict of a pose is the same with and without strokes.
- [ ] **Step 3:** Failing mount test: a slider that only changes a depth draws on the fast path, then one exact build lands and one commit is reported.
- [ ] **Step 4:** Implement. A base with `stroked` ties uses the sent refinement, weights and ease, and never places strokes on the main thread. Its plan's levels come from `on`'s snapshot when given, because the diagonals do. The refinement, weights and ease are also held by the kernel's cache, so `jobs.js` sends COPIES: transferring the originals would empty the cache. Test it: deliver the same body twice, and the second delivery's ties equal the first's.
- [ ] **Step 5:** Run the new files with `test/cage-deform*.test.js`, `test/cage-drag-validity.test.js`, `test/preview-cage.test.js`: PASS. Run `npm run bench:stroke-drag` through the real controller: the extra per move is still ≤ 25 ms, or stop as in Task 2.
- [ ] **Step 6:** Commit.

### Task 8: Lint, errors and the guide

**Files:**
- Modify: `src/framework/domains/organic/lint.js`, `docs/domains/organic.md`, `docs/ERROR-PATTERNS.md`
- Modify: `src/framework/geometry/subdiv/cage.js`, `types/kernel.d.ts` (`cage.skinned`)
- Test: `test/organic-lint.test.js`, `test/organic-docs.test.js`

- [ ] **Step 1:** Failing lint tests: malformed `detail` is an error from the geometry-free build; warning `subdiv-strokes-need-on` when a cage was changed by `skin`, has `detail` and no `on` ("the strokes are placed on the posed cage, so they slide over the skin as it moves; pass the unposed cage as `on`"); no warning with `on`, or without `skin`. A cage says whether it was skinned through a new read-only `cage.skinned`.
- [ ] **Step 2:** Implement; PASS.
- [ ] **Step 3:** Guide section "Drawing on the surface", after "The surface: `k.subdiv`": the three kinds as a table, `from`, `on`, depths that follow a slider, what a drag follows and what rebuilds, easing and skipped strokes, STEP as a mesh, no handles on a cached preview, a nail from one panel and one soft stroke. Advice on natural folds: soft shapes first, uneven spacing, broken lines, `wobble`. Give no minimum print size until Task 11's coupon is printed; then add the result.
- [ ] **Step 4:** Update the section's "Anything else rebuilds" list, and add one entry to `ERROR-PATTERNS.md` for each new message. Run `npm run docs:domains` and `npx vitest run test/organic-docs.test.js test/domain-index.test.js`: PASS.
- [ ] **Step 5:** Commit.

### Task 9: `skin-hand.js`

**Files:**
- Create: `src/parts/skin-hand.js`, `skin-hand.html`, `src/app-skin-hand.js`, `src/skin-hand-worker.js`, `test/skin-hand.test.js`
- Modify: `src/framework/domains/organic/manifest.js` (`referenceParts`), `AGENTS.md`, `scripts/check-pose.mjs`, `package.json` (version)

- [ ] **Step 1:** Failing tests: builds at preview and print, watertight, with no warning at rest; every digit's handle takes the fast drag; every stroke is placed (no "left out" warning) at each slider's ends; `partforge measure` passes.
- [ ] **Step 2:** Write the part: its own cage, `cage-hand.js`'s shape made fuller by ordinary cage moves; strokes drawn from the anatomy by a few functions, with rounded, readable numbers; nails as one panel and one soft stroke each; `on` is the unposed cage. One slider, "Skin depth", 0 to 1.5, scales every depth and height.
- [ ] **Step 3:** While drawing, improve on the looks the spec lists: folds alike from finger to finger, and dark dips below the fingers.
- [ ] **Step 4:** Run the tests, `npm run check` on the new page and `node scripts/check-pose.mjs`: PASS. Set the version to the next free minor on npm (`npm view partforge version`). Commit.

### Task 10: Prove it

**Files:** none in the repo but fixes.

- [ ] **Step 1:** Run in parallel: `npm test`, `npm run typecheck`, `npm run lint`, `npm run lint:dead`, `npm run bench:stroke-drag`. All pass; report the bench rows beside the spec's targets.
- [ ] **Step 2:** Render `skin-hand` at print quality, straight and curled, and judge it by eye.
- [ ] **Step 3:** Open `skin-hand`'s 3MF in a slicer: no repair warning.
- [ ] **Step 4: GATE.** Show the renders and the numbers before merging.

### Task 11: The test print

**Files:**
- Create: `scripts/fold-coupon-part.js`, `scripts/make-fold-coupon.mjs`
- Test: `test/fold-coupon.test.js`

**Interfaces:** Stands alone. Nothing later waits for it.

- [ ] **Step 1:** Failing test: the part builds one watertight solid no larger than 120 × 60 × 60 mm with a flat base, and `foldTable()` returns the groove list below, one entry per groove with `{ face, direction, width, depth }`.
- [ ] **Step 2:** Build a block with a top face, a 45° face and an upright face. On each face: 20 grooves running up the face, every pair of width 0.6 / 0.8 / 1.2 / 2.0 and depth 0.2 / 0.3 / 0.4 / 0.6 / 0.8; and 5 running level, width 1.2, one of each depth. V section, at least 2 mm of flat between grooves. Emboss the depth beside each row in digits at least 4 mm tall.
- [ ] **Step 3:** The script writes `fold-coupon.stl` to the folder given as its argument. Run the test: PASS.
- [ ] **Step 4:** Commit. Print the STL, and note which grooves are clearly visible on each face and direction.

## After this plan

Bump partforge in partforge-cloud and regenerate its prompt, once the version is on npm. Then, each on its own: drag handles on cached previews of stroked bodies, and mecha panels.
