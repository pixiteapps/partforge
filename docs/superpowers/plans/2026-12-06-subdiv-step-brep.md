# Exact STEP for Subdivision Bodies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A STEP export writes a sub-part that calls `k.subdiv` (and not `k.implicit`) as an exact B-rep solid, with a per-sub-part fallback to today's tessellated solid.

**Architecture:** A kernel-free module turns a cage snapshot into bicubic patches (exact where the cage is regular, fitted and locally refined round star points). For the length of a STEP build, the OCCT kernel's `subdiv` sews those patches into a solid instead of throwing. The Manifold leg still meshes every organic sub-part first, so `buildStepFile` has the fallback mesh in hand and reports what it did as `notes`.

**Tech Stack:** Plain JavaScript (ESM), `replicad` + `replicad-opencascadejs` (installed versions, no custom build), vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md`. Read it first. The spike it cites is `spike/subdiv-brep/spike.mjs` (untracked, throwaway): copy maths from it, do not import it.

## Global Constraints

- Work in the partforge worktree `.claude/worktrees/subdiv-brep`, branch `claude/subdiv-brep`. Do not push.
- Distance tolerance: `SUBDIV_TOLERANCE.print` (0.05 mm). Tangent break across any non-crease patch edge: at most 1°. Volume gate: exact solid within 0.5% of the fallback mesh.
- A STEP file of a part with no `k.subdiv` keeps the same DATA section (`test/step-baseline-occt.test.js` must stay green, untouched).
- STL, 3MF, the preview, the bundle, the CLI and a `meta.backend: "occt"` pin are unchanged: outside a STEP build OCCT's `k.subdiv` still throws `SUBDIV_ON_OCCT`, word for word.
- No new dependency. `Geom_BezierSurface` and `BRep_Builder` are not bound in this OCCT build; use `Geom_BSplineSurface_1` with knots `[0, 1]`, multiplicities `[4, 4]`.
- OCCT and Manifold never boot in one test process. An OCCT test file imports `bootOcctKernel` and nothing that boots Manifold; its name ends `-occt.test.js`.
- Every message this feature writes starts `subdiv: `. The body-through-itself and no-volume refusals keep `meshSubdiv`'s wording (they come from the Manifold leg, which runs first, as today).
- Additive API only. A message field this feature adds is left off when empty, so every other export's message is byte-for-byte what it was.
- Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. A cut that passes through a star point: expect an exact solid or a reported fallback, never a file with a piece missing (Task 5 test).
2. A posed (skinned) cage and a mirror cage: the exact solid must be the posed shape in the export pose, same volume as the mesh (Task 4 and 5 tests).
3. Two exports in a row, STEP then STL, on one OCCT kernel: the STEP switch must be off again, even after a throw (Task 4 test).
4. A part with one subdivision sub-part that falls back and one that does not: only the failed one is tessellated, and bed layout offsets still apply to both (Task 5 test).
5. A cage that misses tolerance at the depth limit: the file is still written, with one `tolerance` note carrying both numbers (Task 3 and 5 tests).

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/framework/geometry/subdiv/patches.js` (new) | Cage snapshot → bicubic Bézier patches, with measured errors. No kernel. |
| `src/framework/geometry/occt-subdiv.js` (new) | Patches → sewn, checked OCCT solid. The only file that names the sewing classes. |
| `src/framework/geometry/occt-backend.js` | `subdiv` builds through `occt-subdiv.js` while the STEP switch is on; two underscore methods. |
| `src/framework/backend-select.js` | `exactExportParts`: the organic sub-parts to try exactly. |
| `src/framework/export-models.js` | `buildStepFile`: try exact, gate, fall back, collect `notes`. |
| `src/framework/export-controller.js`, `jobs.js`, `mount.js`, `export/kit/` | Carry `exact` down and `notes` up. |

---

### Task 1: Two spikes that decide the surface work

Throwaway, in `spike/subdiv-brep/` (untracked). No product code. The output is two decisions written into the spec's "Risks" section.

**Files:**
- Create (untracked): `spike/subdiv-brep/tjunction.mjs`, `spike/subdiv-brep/crease.mjs`
- Modify: `docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md` (Risks: record both results)

- [ ] **Step 1: T-junction sewing.** In `tjunction.mjs`, build the cage hand's patches with refinement only at faces touching a star point (see Task 2's scheme), depth 1, 3 and 5, so large exact patches border two small ones. Sew with `BRepBuilderAPI_Sewing(1e-5, true, true, true, false)`. Print for each depth: patch count, `NbFreeEdges()`, `BRepCheck_Analyzer` validity, volume against `subdivide(snapshot, 5)`, sew time, and whether one `BRepAlgoAPI_Cut_3` through the palm is valid.

  Pass: 0 free edges, valid, volume within 0.1%, cut valid, at every depth.

- [ ] **Step 2: If Step 1 fails,** try in order and re-measure: (a) sewing tolerance 1e-4; (b) split each large patch that borders smaller ones with de Casteljau so every shared edge has equal patches on both sides (the split is exact, so the surface does not change). Record which one passes. If neither does, Task 2 refines every face uniformly to the depth the tolerance needs, capped at 20,000 patches, and reports a miss beyond that.

- [ ] **Step 3: Creases.** In `crease.mjs`, take `k.cage({ box: { size: [20, 20, 20], segs: [3, 3, 3] } })` with the top ring creased (a closed crease loop of regular points), and a second cage with one open crease run. Build patches where a crease edge is treated as a B-spline boundary: the missing row of the 4 x 4 net is the reflection `2 * onCrease - inside`, and a point on exactly two sharp edges uses `(4 v + a + b) / 6` as its limit (`surface.js` lines 37-41). Faces at a crease end, a corner (three or more sharp edges) or a crease point whose valence is not 4 are fitted and refined like star points. Measure distance and tangent break against `subdivide(snapshot, 5)`, counting only non-crease edges for tangent, and check the two sides of a crease share the crease curve (0 free edges after sewing).

  Pass: 0.05 mm, 1° on non-crease edges, sewn solid valid, on both cages.

- [ ] **Step 4: Record both results in the spec** under "Risks", with the numbers. If creases fail, write that Task 2 leaves creases out and a creased cage takes the fallback (Task 4 Step 3). Commit the spec only.

```bash
git add docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md
git commit -m "Design: record the sewing and crease spike results"
```

---

### Task 2: `patches.js`, the cage as bicubic patches

**Files:**
- Create: `src/framework/geometry/subdiv/patches.js`
- Test: `test/subdiv-patches.test.js`

**Interfaces:**
- Consumes: `subdivide(snapshot, level)`, `SUBDIV_TOLERANCE` from `./surface.js`; the cage snapshot `{ points: [x,y,z][], faces: [a,b,c,d][], creases?: [a,b][], ids? }`.
- Produces:

```js
export const EXACT_TANGENT_DEG = 1;
export const MAX_EXACT_DEPTH = 5;
export const MAX_EXACT_PATCHES = 20_000;
/**
 * @returns {{
 *   patches: { net: Float64Array, fitted: boolean, face: number, depth: number }[],
 *   distance: number,      // mm, largest distance of a fitted patch from the limit surface
 *   tangentDeg: number,    // largest normal angle across a non-crease patch edge
 *   depth: number,         // refinement depth used
 *   met: boolean,          // distance <= tolerance && tangentDeg <= tangentDeg limit
 *   creases: boolean,      // the snapshot has creases
 * }}
 * net: 48 numbers, a 4 x 4 Bézier control net, row i along the face's first edge:
 * net[3 * (4 * i + j) + c]. Outward normal is du x dv. `face` is the cage face index.
 */
export function subdivPatches(snapshot, { tolerance = SUBDIV_TOLERANCE.print, tangentDeg = EXACT_TANGENT_DEG, maxDepth = MAX_EXACT_DEPTH } = {})
/** Evaluate a net: the point and unit normal at (u, v) in [0, 1]. */
export function evalPatch(net, u, v)   // → { point: [x,y,z], normal: [x,y,z] }
```

The scheme (the spec's "The surface"; the spike's `accPatches` has the masks):

- Subdivide the cage with ordinary Catmull-Clark steps, keeping each level. A face at level L becomes a patch when none of its corners is *irregular*; otherwise it is replaced by its four children at L + 1, until `depth`, where it becomes a fitted patch. Irregular: valence other than 4, and (if Task 1 passed creases) a crease end, a crease corner, or a crease point of valence other than 4.
- Regular face: the exact patch, the uniform bicubic B-spline of its 4 x 4 net converted to Bézier form.
- Fitted face: Loop-Schaefer corner, edge and interior masks, with the two edge points at the irregular corner projected into the limit tangent plane (the spike's `PLANAR=1` path). No environment variable: the projection is always on.
- `depth` is the smallest depth from 0 to `maxDepth` at which both numbers are met, also stopping when the next depth would exceed `MAX_EXACT_PATCHES`. When none meets them, return the deepest allowed, `met: false`.
- Apply whichever T-junction remedy Task 1 recorded.
- `distance` and `tangentDeg` are measured the spike's way: sample each fitted patch on a 5 x 5 grid against `subdivide(snapshot, 5)` (point-to-triangle distance, searched through a uniform grid of the mesh's triangles so the hand stays under 2 s); compare normals at 5 points along every non-crease shared edge.
- If Task 1 failed creases: a snapshot with creases returns `{ patches: [], creases: true, met: false, distance: NaN, tangentDeg: NaN, depth: 0 }`.

- [ ] **Step 1: Write the failing tests** in `test/subdiv-patches.test.js`:

```js
import { expect, test } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/index.js";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { subdivPatches, evalPatch, EXACT_TANGENT_DEG } from "../src/framework/geometry/subdiv/patches.js";
// handSnapshot(): build the cage hand's snapshot the way spike/subdiv-brep/spike.mjs does (cageHand(cage, null).snapshot())

// A 3 x 3 x 3 box cage: the centre face of each side has four regular corners, so it is an
// exact patch at depth 0.
const segBox = () => createCage({ box: { size: [30, 30, 30], segs: [3, 3, 3] } }).snapshot();

test("a patch with no star point lies on the limit surface", () => {
  const snap = segBox();
  const { patches } = subdivPatches(snap, { maxDepth: 2 });
  const exact = patches.filter((p) => !p.fitted);
  expect(exact.length).toBeGreaterThan(0);
  const limit = subdivide(snap, 5);
  for (const p of exact.slice(0, 20)) {
    for (const [u, v] of [[0, 0], [0.5, 0.5], [1, 0.25]]) {
      expect(distanceToMesh(evalPatch(p.net, u, v).point, limit)).toBeLessThan(0.02); // level-5 facet error
    }
  }
});

test("patch corners of a fitted patch are the limit points of its cage corners", () => {
  const snap = createCage({ box: { size: [20, 20, 20] } }).snapshot();
  const { patches } = subdivPatches(snap, { maxDepth: 0 });
  const limit = subdivide(snap, 1); // cage points keep indices 0..7 and sit at their limit positions
  expect(patches).toHaveLength(6);
  const corner = evalPatch(patches[0].net, 0, 0).point;
  const v = snap.faces[0][0];
  expect(corner[0]).toBeCloseTo(limit.positions[3 * v], 9);
  expect(corner[1]).toBeCloseTo(limit.positions[3 * v + 1], 9);
  expect(corner[2]).toBeCloseTo(limit.positions[3 * v + 2], 9);
});

test("normals point outward", () => {
  const { patches } = subdivPatches(createCage({ box: { size: [20, 20, 20] } }).snapshot());
  for (const p of patches) {
    const { point, normal } = evalPatch(p.net, 0.5, 0.5);
    expect(point[0] * normal[0] + point[1] * normal[1] + point[2] * normal[2]).toBeGreaterThan(0);
  }
});

test("a box cage meets 0.05 mm and 1 degree", () => {
  const out = subdivPatches(createCage({ box: { size: [20, 20, 20] } }).snapshot());
  expect(out.met).toBe(true);
  expect(out.distance).toBeLessThanOrEqual(0.05);
  expect(out.tangentDeg).toBeLessThanOrEqual(EXACT_TANGENT_DEG);
});

test("the cage hand meets 0.05 mm and 1 degree, refining only round star points", () => {
  const snap = handSnapshot();            // as the spike builds it
  const out = subdivPatches(snap);
  expect(out.met).toBe(true);
  expect(out.patches.length).toBeLessThan(6000);   // uniform depth 5 would be 378,880
});

test("a depth limit that is too low is reported, not thrown", () => {
  const out = subdivPatches(handSnapshot(), { maxDepth: 0 });
  expect(out.met).toBe(false);
  expect(out.patches).toHaveLength(370);
  expect(out.tangentDeg).toBeGreaterThan(1);
});

test("shared edges of neighbouring patches are the same curve", () => {
  // every patch edge midpoint must be within 1e-9 of a point on some other patch's edge:
  // sample each patch's 4 edges at u = 0.25, 0.5, 0.75 and look each point up in a hash of all samples
  // (a large patch beside two small ones matches at 0.25 and 0.75 of the small ones' ends: compare by
  // distance to the neighbour's edge polyline sampled at 1/8 steps, tolerance 1e-6 mm).
});

test("a mirror cage and a posed cage give patches for the snapshot as posed", () => {
  // whale: src/parts/organic-whale.js's cage snapshot → met, patches.length > 0
});
```

  Write `distanceToMesh`, `handSnapshot` and the edge-match helper in the test file. Add the crease tests Task 1's result calls for: either "a creased box meets tolerance and both sides share the crease curve", or "a snapshot with creases returns no patches and `creases: true`".

- [ ] **Step 2:** Run `npx vitest run test/subdiv-patches.test.js`. Expected: FAIL, cannot resolve `patches.js`.
- [ ] **Step 3:** Implement `subdivPatches` and `evalPatch` in `patches.js`.
- [ ] **Step 4:** Run the file again. Expected: PASS. Then `npx vitest run test/subdiv-surface.test.js test/subdiv-crease.test.js`: PASS (nothing in `surface.js` should have changed; if you needed a level's topology from it, export it without changing behaviour).
- [ ] **Step 5: Commit** `git commit -m "subdiv: cage snapshot to bicubic patches"`.

---

### Task 3: `occt-subdiv.js`, patches to a sewn solid

**Files:**
- Create: `src/framework/geometry/occt-subdiv.js`
- Test: `test/subdiv-brep-occt.test.js`

**Interfaces:**
- Consumes: `subdivPatches` (Task 2).
- Produces:

```js
/**
 * A cage snapshot as a closed, valid OCCT solid of bicubic faces.
 * @returns {{ shape: TopoDS_Solid, warning: string | null }}
 * Throws Error("subdiv: exact STEP ...") when it cannot: see the messages below.
 */
export function subdivSolid(oc, snapshot)
/** null for a closed valid solid, else a short reason ("not a valid solid", "not closed"). */
export function solidProblem(oc, shape)
```

Messages (exact):
- creases unsupported: `subdiv: exact STEP does not build a creased cage yet` (only if Task 1 failed creases)
- sewing left gaps: `subdiv: exact STEP could not sew the surface (N open edges)`
- invalid result: `subdiv: exact STEP built a surface that is not a valid solid`
- `warning` when `met` is false: `subdiv: the exact surface is within D mm and A° of smooth, not the 0.05 mm and 1° a STEP file asks for — split the cage into more faces (more segs, or more steps on an extrude)` with `D` and `A` as `Number(x.toPrecision(2))`.

Build as the spike does: one `Geom_BSplineSurface_1` face per patch (`BRepBuilderAPI_MakeFace_8(handle, 1e-7)`), `BRepBuilderAPI_Sewing(1e-5, true, true, true, false)` (or the tolerance Task 1 recorded), `BRepBuilderAPI_MakeSolid_3`, reversed if its volume is negative. Delete every temporary OCCT object (`.delete()`), including on a throw.

- [ ] **Step 1: Write the failing tests** in `test/subdiv-brep-occt.test.js` (boot with `bootOcctKernel`, get `oc` from `replicad.getOC()` as `occt-step.js` does):
  - box cage: `solidProblem` is null; volume within 0.1% of the signed volume of `subdivide(snapshot, 5)`; face count equals `subdivPatches(snapshot).patches.length`; `warning` is null.
  - cage hand: same three checks; builds in under 10 s.
  - whale cage (mirror): same checks.
  - `subdivPatches` stubbed through `maxDepth` is not reachable here, so test the warning by building a cage that cannot meet tolerance: `createCage({ box: { size: [400, 400, 400] } })` (one face per side): expect `warning` to match `/^subdiv: the exact surface is within [\d.]+ mm and [\d.]+° of smooth, not the 0\.05 mm and 1°/`. If this cage does meet tolerance, lower the bar instead by adding an `options` third argument passed through to `subdivPatches` and call it with `{ maxDepth: 0 }`.
  - `solidProblem(oc, <a single face>)` returns a string.
- [ ] **Step 2:** Run `npx vitest run test/subdiv-brep-occt.test.js`. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement both functions.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "subdiv: sew patches into an OCCT solid"`.

---

### Task 4: The STEP switch on the OCCT kernel

**Files:**
- Modify: `src/framework/geometry/occt-backend.js` (the `subdiv` closure near line 803; the kernel object near line 859)
- Modify: `test/subdiv-occt.test.js`
- Modify: `docs/KERNEL-CONTRACT.md` (the `subdiv(cage)` row, line 351, and the note at line 89)

**Interfaces:**
- Consumes: `subdivSolid`, `solidProblem` (Task 3).
- Produces, on the OCCT kernel only:

```js
kernel._exactSubdiv(on: boolean): void      // on only inside buildStepFile
kernel._solidProblem(solid): string | null  // solidProblem on the solid's materialized shape
```

`subdiv(cage)` with the switch off throws `SUBDIV_ON_OCCT` as now. With it on: refuse a non-cage with Manifold's message (`subdiv: expected a cage from k.cage(...)`), read `cage.snapshot()`, build with `subdivSolid`, record its `warning` through `recordWarning`, and return `wrap(new replicad.Solid(shape), [], h("subdiv-exact", snapshot))`, cached by that hash the way `sphere` is cached in this file.

- [ ] **Step 1: Add failing tests** to `test/subdiv-occt.test.js`:

```js
test("with the STEP switch on, k.subdiv builds a solid that takes ordinary ops", () => {
  k._exactSubdiv(true);
  try {
    const body = k.subdiv(k.cage({ box: { size: [20, 20, 20] } }));
    expect(k._solidProblem(body)).toBeNull();
    const cut = body.cut(k.box({ size: [40, 40, 10], center: [0, 0, 10] }));
    expect(cut.volume()).toBeLessThan(body.volume());
    expect(k._solidProblem(cut)).toBeNull();
    expect(() => k.subdiv({})).toThrow("subdiv: expected a cage from k.cage(...)");
  } finally { k._exactSubdiv(false); }
});

test("with the switch off again, k.subdiv refuses as before", () => {
  expect(() => k.subdiv(k.cage({ box: { size: [20, 20, 20] } }))).toThrow(/^subdiv: OCCT cannot build k\.subdiv/);
});

test("a posed cage builds the posed shape", () => {
  // build a cage, apply the pose API the cage-hand part uses (src/parts/cage-hand.js),
  // and check the exact solid's bounding box matches cage.bounds() within 1 mm on every axis
});
```

  Check the box op's argument names against `k.box` in this file before using them.
- [ ] **Step 2:** Run `npx vitest run test/subdiv-occt.test.js`. Expected: the three new tests FAIL (`k._exactSubdiv is not a function`), the two old ones PASS.
- [ ] **Step 3:** Implement the switch and the two methods.
- [ ] **Step 4:** Run `npx vitest run test/subdiv-occt.test.js test/cli-occt.test.js test/export-occt.test.js`. Expected: PASS.
- [ ] **Step 5:** Update the `subdiv(cage)` row in `docs/KERNEL-CONTRACT.md`: replace "OCCT throws. A STEP export meshes a `subdiv` sub-part on Manifold and writes it as a tessellated solid, as for `implicit`." with the new behaviour (OCCT throws except while a STEP file is built, when it builds the surface as bicubic B-spline faces within 0.05 mm and 1°; a sub-part whose exact build fails is written tessellated). Fix line 89-91 to match. Additive, no contract bump.
- [ ] **Step 6: Commit** `git commit -m "occt: build k.subdiv exactly while a STEP file is written"`.

---

### Task 5: `buildStepFile` tries exact, gates, falls back, and reports

**Files:**
- Modify: `src/framework/export-models.js` (`buildStepFile`, lines 97-139)
- Modify: `src/framework/jobs.js` (`export-step`, line 626), `src/framework/export/kit/model-section.js`, `src/framework/export/kit/build.js`
- Test: `test/step-subdiv-occt.test.js` (new), `test/step-hybrid-occt.test.js` (unchanged, must pass)

**Interfaces:**
- Consumes: `kernel._exactSubdiv`, `kernel._solidProblem` (Task 4); `ctx.meshes` (name → `{ positions, indices }`, as today); new `ctx.exact` (string[] of sub-part names to try exactly; each also has a mesh).
- Produces:
  - `buildStepFile(ctx, names, opts)` → `{ data, sizes?, notes }`, `notes: { part: string, kind: "tessellated" | "tolerance", message: string }[]`. `part` is the sub-part's name (the key in `part.parts`), not its label.
  - `export-step` posts `notes` on its `download` message only when non-empty. `msg.exact` is forwarded as `ctx.exact`.
  - The kit's `kit` message carries `notes` only when non-empty; `model-section.js` returns them and `build.js` passes them up.

Behaviour, for each name in `ctx.exact` (in `names` order, at the point the piece would be built today):

1. `kernel.takeBuildWarnings?.()` (discard), `kernel._exactSubdiv(true)`, then `posed(name, "export", onProgress)` under progress text `building <label>`; `finally` `kernel._exactSubdiv(false)`.
2. Fallback reasons, each a `tessellated` note and the piece then treated exactly as a mesh piece is today:
   - the build threw: `message` is the error's message with a leading `subdiv: ` removed;
   - `kernel._solidProblem(solid)` is not null: that string;
   - volume gate: `Math.abs(solid.volume() - meshVolume) / meshVolume > 0.005`: `its volume is X% off the mesh's` (one decimal). `meshVolume` is the signed volume of the piece's mesh (a local helper beside `meshBounds`).
   Note text: `<label> was written as a mesh: <reason>`.
3. Otherwise the piece is a solid piece. Drain `kernel.takeBuildWarnings?.()`; each message starting `subdiv: the exact surface` becomes a `tolerance` note with that message minus the `subdiv: ` prefix.
4. If, after this, no piece is a mesh piece, lay out with `layoutExportPieces` as the no-mesh branch does today. If `kernel._exactSubdiv` is absent (not OCCT), every `exact` name is a mesh piece and gets no note.

- [ ] **Step 1: Write the failing tests** in `test/step-subdiv-occt.test.js`, on the pattern of `test/step-hybrid-occt.test.js` (`handle(k, part, { type: "export-step", ... })`, `readStep` from `./helpers/step-reader.js`). The fallback mesh for each test comes from a fixture file written once by a Manifold script, since Manifold cannot boot here: add `test/fixtures/subdiv-step-meshes.json` generated by `scripts/make-subdiv-step-fixtures.mjs` (print-quality `toIndexedMesh` of each test part's sub-parts) and commit both.
  - **exact**: part `{ skin: { build: (kk) => kk.subdiv(kk.cage({ box: { size: [20, 20, 20] } })) } }`, `meshes: { skin }`, `exact: ["skin"]` → the product's representation is `ADVANCED_BREP_SHAPE_REPRESENTATION`, the file has `B_SPLINE_SURFACE_WITH_KNOTS` and no `TESSELLATED_SOLID`, the `download` message has no `notes` key.
  - **ops after**: `kk.subdiv(cage).cut(kk.cylinder(...))` → exact, and the file has a `CYLINDRICAL_SURFACE`.
  - **cut through a star point**: a box cage with a cylinder through one corner → exact, or one `tessellated` note. Assert `notes.length <= 1` and that the product exists either way.
  - **fallback on throw**: `build: (kk) => { kk.subdiv(cage); throw new Error("boom"); }` → `TESSELLATED_SOLID` present, `notes` equals `[{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: boom" }]` (use the label the part gives).
  - **fallback on volume**: pass a mesh fixture scaled by 1.1 → one `tessellated` note matching `/its volume is \d+\.\d% off the mesh's$/`.
  - **mixed**: two subdivision sub-parts, one throws → one `ADVANCED_BREP…` product, one tessellated product, one note; both laid out apart (their bounding boxes in the file do not overlap) when the part lays printed pieces on the bed.
  - **implicit untouched**: a `k.implicit` sub-part with a mesh and not in `exact` is never built (its build throws on OCCT) and is tessellated, with no note.
  - **tolerance**: the Task 3 cage that misses tolerance → exact solid, one `tolerance` note whose message starts `the exact surface is within`.
  - **switch is off afterwards**: after a fallback-on-throw export, `k.subdiv(cage)` throws `/^subdiv: OCCT cannot build/`.
  - **whale**: `src/parts/organic-whale.js` with its fixture meshes and `exact` naming its subdivision sub-parts → the job posts a `download`; each exact name is either a B-rep product or has a note.
- [ ] **Step 2:** Run `npx vitest run test/step-subdiv-occt.test.js`. Expected: FAIL (`notes` undefined, tessellated where exact is expected).
- [ ] **Step 3:** Implement in `buildStepFile`, then forward `msg.exact` and `notes` in `jobs.js` and through the kit (`model-section.js` passes `exact: ctx.msg?.exact` in `mctx` and returns `notes`; `build.js` returns them beside `renamed`; the `export-kit` branch posts them).
- [ ] **Step 4:** Run `npx vitest run test/step-subdiv-occt.test.js test/step-hybrid-occt.test.js test/step-baseline-occt.test.js test/step-colours-occt.test.js test/step-schema-occt.test.js test/export-jobs.test.js test/kit-export-guards.test.js`. Expected: PASS, with no edit to the older files.
- [ ] **Step 5: Commit** `git commit -m "STEP: write subdivision sub-parts as exact solids, with a mesh fallback"`.

---

### Task 6: The controller carries `exact` down and `notes` up

**Files:**
- Modify: `src/framework/backend-select.js`, `src/framework/export-controller.js`, `src/framework/mount.js` (line 2392 and the `exportParts` / `exportKit` handle docs near lines 283-292 and 432-440)
- Modify: `types/index.d.ts` (the `exportParts` and `exportKit` return types), `docs/AUTHORING-PARTS.md` (line 4593)
- Test: `test/organic-subparts.test.js`, `test/export-step-hybrid.test.js`, `test/export-kit-controller.test.js`

**Interfaces:**
- Produces:

```js
// backend-select.js: the organic export sub-parts whose build calls k.subdiv and not k.implicit.
// Same arguments and the same shell refusal as organicExportParts (share one probe helper).
export function exactExportParts(part, { view, params = {}, parts } = {})   // → string[]

// export-controller.js: new option, called only after organicFor returned a non-empty list
createExportController({ ..., exactFor = () => [] })
// exportParts and exportKit resolve { notes }, [] when the reply carried none, for every format.
```

  The `export-step` / `export-kit` message gains `exact: [...]` beside `meshes` only when the list is non-empty.

- [ ] **Step 1: Write the failing tests.**
  - `organic-subparts.test.js`: a part with sub-parts `a` (subdiv), `b` (implicit), `c` (both), `d` (box) → `organicExportParts` is `["a", "b", "c"]`, `exactExportParts` is `["a"]`; a subdiv sub-part that calls `shell` makes both throw the same message as today.
  - `export-step-hybrid.test.js`: with `exactFor: () => ["grip"]` the second message has `exact: ["grip"]`; with the default it has no `exact` key (`expect("exact" in sent[1].msg).toBe(false)`); a `download` reply with `notes: [n]` resolves `{ notes: [n] }`; without, `{ notes: [] }`; an STL export resolves `{ notes: [] }`.
  - `export-kit-controller.test.js`: the same two cases for `exportKit`.
- [ ] **Step 2:** Run those three files. Expected: the new assertions FAIL. Any old assertion that the promise resolves `undefined` is now wrong: change it to `{ notes: [] }`.
- [ ] **Step 3:** Implement. In `mount.js` add `exactFor: ({ view: v, params: q, parts }) => exactExportParts(part, { view: v, params: q, parts })` beside `organicFor`.
- [ ] **Step 4:** Run `npx vitest run test/organic-subparts.test.js test/export-step-hybrid.test.js test/export-kit-controller.test.js test/export-controller.test.js test/export-controller-options.test.js test/export-mount-wiring.test.js test/export-kit-mount-wiring.test.js`. Expected: PASS.
- [ ] **Step 5:** Update `types/index.d.ts` and the `exportParts` line in `docs/AUTHORING-PARTS.md` (`→ Promise<{ notes: ExportNote[] }>`, with one sentence on the two kinds).
- [ ] **Step 6: Commit** `git commit -m "export: name the exact sub-parts and return export notes"`.

---

### Task 7: Docs, version, whole suite, one real file

**Files:**
- Modify: `docs/domains/organic.md` (lines 86, 100, 630-631), then regenerate (`npm run docs:domains`, and any generated guide `test/organic-docs.test.js` checks)
- Modify: `package.json`, `package-lock.json` (0.213.0 → 0.214.0), `docs/KERNEL-CONTRACT.md` ("Additive within v4" list, near line 1088: add a 0.214 line)
- Modify: `src/framework/export-controller.js` and `jobs.js` header comments that still say a `k.subdiv` sub-part is tessellated

- [ ] **Step 1:** Rewrite the three `organic.md` passages: an implicit body is tessellated in STEP; a subdivision body is written as exact spline faces (0.05 mm, 1°), later cuts and unions included, and falls back to a mesh with a note when the exact build fails. Keep "export STL or 3MF for printing".
- [ ] **Step 2:** Bump the version; add the 0.214 additive note.
- [ ] **Step 3:** Run `npm test`. Expected: PASS. A failure is this branch's unless the same test fails on `origin/main` (check before saying so).
- [ ] **Step 4:** Run `npx eslint src test` and `npx knip` if the repo's `lint` script runs them. Expected: clean.
- [ ] **Step 5: A real file.** With `npm run dev`, open `cage-hand.html`, export STEP, and confirm in the browser console that `exportParts` resolved `{ notes: [] }`. Save the file to the session scratchpad and report its size and, from its text, the counts of `B_SPLINE_SURFACE_WITH_KNOTS` and `TESSELLATED_SOLID` (expect many and zero). Do the same for `cage-creature.html` or the whale page, whichever has a cut after `k.subdiv`.
- [ ] **Step 6: Commit** `git commit -m "0.214.0: exact STEP for subdivision bodies"`.

---

## After this plan

- Scott reviews the branch; pushing and the PR are his call.
- partforge-cloud: bump to 0.214.0 and show `notes` in the export dialog (its own change, after the partforge release).
