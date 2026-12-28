# Multi-cage Fast Drag Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sub-part built as a union of several crease-free `k.subdiv(cage)` bodies takes the cage drag path, and a large mesh cage is cheap enough to read and check on every move.

**Architecture:** The backend's ties gain a per-vertex cage index; the viewer's cage base holds one subdivision plan per cage, matched to the probe's snapshots. `createCage`'s mesh checks and the drag validity check are made fast enough for 2,000-face cages.

**Tech Stack:** Plain ESM, vitest, Manifold (WASM). Node 24 (`source ~/.nvm/nvm.sh && nvm use 24`).

**Spec:** `docs/superpowers/specs/2026-12-27-multi-cage-drag-design.md`. Read it, and `docs/superpowers/specs/2026-11-22-cage-pose-drag-design.md` for the path being extended.

## Global Constraints

- A one-cage body's ties are `{ key, level, tri, w }`, byte for byte as today. Two or more: `{ cages: [{ key, level }, …], cage: Uint8Array, tri, w }`, no top-level `key`/`level`.
- `MAX_TIED_CAGES = 8`, exported once from `src/framework/geometry/subdiv/ties.js`.
- The preview file (GLB), `preview-cage.js` and `measure()`'s `previewTieKeys` keep the one-cage rule; ties with no `key` are no ties to them.
- No error message, and no order of error messages, of `k.cage({ mesh })` changes. `test/subdiv-cage-mesh.test.js` passes unedited.
- Worker-safe and layering tests stay green: `test/worker-layering.test.js`, `test/core-parity.test.js`, `test/gltf-layering.test.js`. Nothing in `skin/` imports the kernel.
- `build` purity, DOM-free part modules, and every invariant in `AGENTS.md` hold. On a failure, grep `docs/ERROR-PATTERNS.md` first.
- Timing tests use `test/helpers/cpu-pace.js`'s `cpuMs`, never wall time.
- Do not touch `src/framework/oracle/fit.js`, `src/framework/solve/lm.js` or anything named for photo fit: another branch owns them. `package.json`'s version is bumped once, in Task 5.
- Commit after each task; messages are plain sentences ending `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Do not push.

## Review Focus

- Two cages with the SAME topology key in one body (identical tooth rows): the base must match each to its own snapshot, not the first with that key. Test in Task 3.
- A slider that changes one cage's TOPOLOGY while the other only moves: the drag must fall back to the exact build, drawing nothing wrong. Test in Task 3.
- A union where one cage body was moved (`translate`) before the union: no ties, no fast path. Test in Task 2 (backend) and Task 3 (probe).
- A plain solid unioned onto a two-cage body: no ties (untied vertices), as for one cage today. Test in Task 2.
- A mesh cage with several faults at once still reports the same first fault. Covered by the unedited `subdiv-cage-mesh.test.js`; Task 1 adds a 2,000-face timing case.

---

### Task 1: Read a mesh cage quickly

**Files:**
- Modify: `src/framework/geometry/subdiv/cage.js` (`meshState`, about lines 409-520)
- Test: `test/subdiv-cage-mesh-speed.test.js` (new), `test/helpers/quad-sphere.js` (new)

**Interfaces:**
- Produces: `quadSphere(n, radius = 50)` in `test/helpers/quad-sphere.js` → `{ points: number[][], faces: number[][] }`, a cube of `6·n²` outward-wound quads pushed onto a sphere. Tasks 3 and 5 use it (`n = 18` → 1,944 faces; `n = 17` → 1,734).

- [ ] **Step 1:** Write `quadSphere` and a test that `createCage({ mesh: quadSphere(18) })` succeeds and `snapshot()` returns its points and faces unchanged.
- [ ] **Step 2:** Write the failing timing test: median of 7 runs of `createCage({ mesh: quadSphere(18) })` is under 8 ms by `cpuMs`. Run it; expect FAIL (about 60 ms or more).
- [ ] **Step 3:** Rewrite `meshState`'s edge map, per-point ring check and one-piece check with integer keys (`a * V + b` in a `Map<number, …>` or sorted typed arrays) and a union-find with path compression over typed arrays. Keep every `fail(...)` call, its text and the order the checks run in. Profile with `node --cpu-prof` if the target is missed; the rest of `createCage` for a mesh start (lines 279 on) may need the same treatment.
- [ ] **Step 4:** Run `npx vitest run test/subdiv-cage-mesh.test.js test/subdiv-cage-mesh-speed.test.js test/subdiv-cage.test.js test/pose-probe-cage.test.js`. Expected: PASS, the first file unedited.
- [ ] **Step 5:** Commit.

### Task 2: Ties for several cages, in the backend

**Files:**
- Modify: `src/framework/geometry/subdiv/ties.js` (export `MAX_TIED_CAGES`; `tiesHold` gains a way to check a vertex subset, or a new `tiesHoldFor(ties, positions, cages)` — one function, your choice of the two)
- Modify: `src/framework/geometry/manifold-backend.js` (`skinTies`, about lines 624-655)
- Test: `test/subdiv-ties-multi.test.js` (new)

**Interfaces:**
- Consumes: `quadSphere` from Task 1.
- Produces: `toMesh({ quality: "preview", ties: true }).ties` in the two shapes of Global Constraints. `cages[j]` is `{ key, level }` of the j-th body in order of first appearance in `runOriginalID`.

- [ ] **Step 1:** Failing tests, on a real Manifold kernel (`bootManifoldKernel` from `partforge/testing`, as `test/subdiv-ties.test.js` does):
  - one cage: `ties` deep-equals what the current code returns (snapshot the current object's keys: exactly `key, level, tri, w`);
  - two different mesh cages unioned (a `quadSphere(6, 30)` and a `quadSphere(4, 10)` moved +28 in x by moving its POINTS): `ties.cages.length === 2`, `ties.cage.length === positions.length / 3`, every vertex placed from `(cage, tri, w)` on its cage's rest limit mesh is within `TIE_TOLERANCE` of its delivered position;
  - the same union then cut by a `k.box`: still tied, same check;
  - two cages with identical faces (the same `quadSphere(5, 12)` at two places): two entries with equal `key`;
  - one cage body `translate`d before the union: `ties` undefined;
  - a `k.sphere` unioned onto the two-cage body: `ties` undefined;
  - nine cages unioned: `ties` undefined.
- [ ] **Step 2:** Run; expect the multi-cage cases to FAIL (`ties` undefined).
- [ ] **Step 3:** Generalise `skinTies`: collect the distinct skin records over the runs (identity transform required on each), refuse over `MAX_TIED_CAGES`, build `faceTri` and a per-triangle cage index, tie each cage's triangles with `tiesFor` against that cage's limit mesh (the seam rule inside `tiesFor` stays per cage), require `untied === 0` overall and `tiesHold` per cage. Return the one-cage object unchanged when there is one record.
- [ ] **Step 4:** Check the three one-cage consumers refuse key-less ties: `src/framework/gltf/encode-preview.js`, `src/framework/preview-cage.js`, `src/framework/oracle/measure.js` (`previewTieKeys`), and `src/framework/mount.js` near line 2938. Add a test for each that a multi-cage `ties` object writes no tie attributes / makes no base / reports no key. Fix any that would misread it.
- [ ] **Step 5:** Run `npx vitest run test/subdiv-ties.test.js test/subdiv-ties-multi.test.js test/gltf-encode-ties.test.js test/preview-cage.test.js test/cage-hand.test.js`. Expected: PASS.
- [ ] **Step 6:** Commit.

### Task 3: The probe and the viewer take several cages

**Files:**
- Modify: `src/framework/pose-probe-core.js` (`cagePosable`, about line 245)
- Modify: `src/framework/skin/cage-deform.js` (`cagePosableEntry`, `tiesFitCage`, `makeCageBase`, `tiesAgree`, `cagePoseValidity`, `deformCage`)
- Modify: `src/framework/skin/skin-drag.js`, `src/framework/mount.js` (every `cages[0]` and every call of the functions above)
- Leave on the one-cage rule: `src/framework/preview-cage.js`, `src/framework/preview-pose.js` (they must keep asking for exactly one cage — give them their own one-cage test rather than the shared `cagePosableEntry` if that is what it takes)
- Test: `test/cage-deform-multi.test.js` (new), `test/pose-probe-cage.test.js` (add cases), `test/skin-drag.test.js` (add cases), `test/fixtures/two-cage.js` (new)

**Interfaces:**
- Consumes: Task 2's ties; `quadSphere`.
- Produces (signatures after this task):
  - `cagePosableEntry(e)`: trusted, cagePosable, `1 <= e.cages.length <= MAX_TIED_CAGES`, defined `shapeHash`.
  - `tiesFitCages(snapshots, ties) → boolean` (replaces `tiesFitCage`; cheap, keys only: the multiset of tie keys equals a sub-multiset match of the snapshots' topology keys, same count).
  - `makeCageBase(snapshots, ties, positions) → base | null`. `positions` are the delivered positions, needed to match equal-key cages by where their vertices land. `base.cages[j] = { snapshot, plan, limitNormals, source }` where `source` is the index into the probe's `cages` list; `base.ties`; `base.pointCounts`.
  - `tiesAgree(base, positions, opts)`, `cagePoseValidity(base, snapshots)`, `deformCage(base, snapshots, outPositions, outNormals)`: `snapshots` is the live probe entry's whole `cages` list.
  - `test/fixtures/two-cage.js`: a `PartDefinition` with one sub-part `body`: `k.union([k.subdiv(k.cage({ mesh: A })), k.subdiv(k.cage({ mesh: B }))]).cut(k.box({ min: [-200, -200, -200], max: [200, 200, -20] }))`, where A is `quadSphere(6, 30)` with its points scaled in z by slider `tall` (0.8 to 1.4, default 1) and B is `quadSphere(4, 10)` centred at x = 28 + slider `out` (0 to 8, default 0). No translate, no query. A third control, a toggle `extra` (default false), when true gives B `quadSphere(5, 10)` instead (a topology change).

- [ ] **Step 1:** Failing probe tests in `test/pose-probe-cage.test.js`: the fixture's `body` is `trusted`, `cagePosable`, `cages.length === 2`; its `shapeHash` is equal at `tall` 1 and 1.2 and at `out` 0 and 5, and differs with `extra`; a build that translates one subdiv body before the union is not `cagePosable`; nine cages are not.
- [ ] **Step 2:** Failing viewer tests in `test/cage-deform-multi.test.js`, on real deliveries (build the fixture with the Manifold kernel, `toMesh({ quality: "preview", ties: true })`, probe at the same params for snapshots):
  - `makeCageBase` returns a base; `tiesAgree` is true;
  - `deformCage` at the BASE params reproduces the delivered positions within `TIE_TOLERANCE`;
  - `deformCage` at `tall` 1.2 puts every vertex within 0.05 mm of the smooth surface of its own cage at 1.2 (compare with `applySubdivPlan` on the moved snapshot, nearest point on its tied triangle), and A's vertices move while B's do not; at `out` 5 the reverse;
  - with the probe's snapshots given in the opposite order to the ties' cages, the base still matches (use the identical-faces case from Task 2: two `quadSphere(5, 12)` at different places, snapshots swapped);
  - with `extra` true live against an `extra` false base, `deformCage` returns false and writes nothing, and `cagePoseValidity` returns undefined;
  - a one-cage body (`test/fixtures` cage hand or a single `quadSphere`) gives the same deformed positions as before this task (record them from the code before editing).
- [ ] **Step 3:** Run; expect FAIL.
- [ ] **Step 4:** Implement. Matching in `makeCageBase`: for tie cage j, the first unused snapshot with its topology key for which `tiesHold` holds on cage j's vertices against that snapshot's rest plan. Per-cage vertex lists are computed once, at base creation.
- [ ] **Step 5:** `skin-drag.test.js` and `mount-cage-drag.test.js`: add a two-cage drag (fixture, slider `tall` 1 → 1.3 in steps) asserting no `generate` job is posted during the moves, one after release, and that toggling `extra` mid-drag posts a build. Follow the existing one-cage cases in those files for the harness.
- [ ] **Step 6:** Run `npx vitest run test/pose-probe-cage.test.js test/cage-deform.test.js test/cage-deform-multi.test.js test/skin-drag.test.js test/mount-cage-drag.test.js test/preview-cage.test.js test/cage-drag-validity.test.js test/cage-hand.test.js`. Expected: PASS.
- [ ] **Step 7:** Commit.

### Task 4: The validity check on a large cage

**Files:**
- Modify: `src/framework/geometry/subdiv/self-intersect.js`, `src/framework/geometry/subdiv/index.js` (`dragValidity`), `src/framework/skin/skin-drag.js`
- Test: `test/cage-drag-validity.test.js` (add cases), `test/skin-drag.test.js` (add cases)

**Interfaces:**
- Produces: `VALIDITY_BUDGET_MS = 8`, exported from `src/framework/skin/skin-drag.js`. The controller takes an injectable clock (follow how the file injects effects today) so tests can drive it.

- [ ] **Step 1:** Profile `dragValidity` on `subdivPlan(quadSphere(18), 2)` with `node --cpu-prof`. Record the split (surface at level 1, `selfIntersections`, volume) in the commit message.
- [ ] **Step 2:** Failing test: `selfIntersections` returns the identical pair list before and after on every existing case in `test/subdiv-self-intersect.test.js` plus `quadSphere(18)` clean and `quadSphere(18)` with one point pushed through the far side (crossing). Then a timing test: `dragValidity` on the clean `quadSphere(18)` plan, median of 7 by `cpuMs`, under 12 ms. If, after the profile-led changes, 12 ms cannot be met with identical answers, set the cap at what was reached, say so in the test's comment and in the report, and rely on Step 4.
- [ ] **Step 3:** Speed up `selfIntersections` (broad phase first: a uniform grid or sort-and-sweep over triangle boxes in typed arrays; reuse scratch between calls). Answers identical, pair order included.
- [ ] **Step 4:** In `skin-drag.js`: time each base's validity check with the injected clock; when the last one exceeded `VALIDITY_BUDGET_MS`, check one move in every `Math.ceil(last / VALIDITY_BUDGET_MS)` and draw the moves between unchecked; the move a pause or release settles on is unaffected (the exact build decides). Tests with a fake clock: a 3 ms check runs on every move; a 20 ms check runs on moves 1, 4, 7; a refused pose on a checked move still holds the drag as today.
- [ ] **Step 5:** Run `npx vitest run test/subdiv-self-intersect.test.js test/cage-drag-validity.test.js test/skin-drag.test.js test/mount-cage-drag.test.js test/core-parity.test.js test/core-structures.test.js`. Expected: PASS. (`self-intersect.js` is JS-only today; if it has a C++ twin under `native/`, stop and report rather than change one side.)
- [ ] **Step 6:** Commit.

### Task 5: Bench, docs, version

**Files:**
- Modify: `scripts/bench-cage-drag.mjs`, `docs/domains/organic.md` (the "A drag that moves the cage's points follows the pointer" bullet and its neighbours), `AGENTS.md` (the Pose drag paragraph's cage sentences), `docs/KERNEL-CONTRACT.md` only if it states the one-cage ties rule, `package.json` (0.239.0), `docs/superpowers/specs/2026-12-27-multi-cage-drag-design.md` (a "Measured" section)
- Test: whatever doc-parity tests those files have (`npm test` finds them)

- [ ] **Step 1:** Add the large case to the bench: three mesh cages, `quadSphere(18, 60)`, and two `quadSphere(17, 12)` buried in its side, unioned and cut; one slider scaling the first cage's points. Report per move: probe, validity, deform, total; and the exact build's time for comparison. Print PASS/FAIL against 40 ms total.
- [ ] **Step 2:** Run `npm run bench:cage-drag`; paste its output into the spec's new "Measured" section, with the machine and the load average.
- [ ] **Step 3:** Docs: in `docs/domains/organic.md` say, in the guide's own voice, that a body made of several cages joined with `k.union` (and cut by plain solids) follows the pointer too; that each cage must be crease-free and not moved after `k.subdiv`; that a plain solid joined on, or a cut whose box follows a cage value, sends the drag back to a rebuild; and that the seam where two cages meet is exact again when the drag pauses. Update `AGENTS.md`.
- [ ] **Step 4:** Bump `package.json` to 0.239.0 (if `origin/main` has moved past 0.238.0, take the next free number). Run `npm run lint`, `npm run typecheck` and `npm test` (whole suite). Expected: PASS.
- [ ] **Step 5:** Commit.
