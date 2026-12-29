# Forging Animation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a new forge waits for its first model, a ball of goo grows into random featured forges, then grows into the person's own model.

**Architecture:** partforge gets a self-contained `partforge/morph` entry: a worker measures a mesh into a 64³ distance grid, and a player with its own canvas draws the goo. partforge-cloud's sandbox owns a layer beside `#viewer` that runs the player; the app tells it when to play and feeds it featured previews on request. Three pull requests, in order: cloud timing, partforge, cloud feature.

**Tech Stack:** plain ESM JavaScript, three.js, Web Workers, vitest + happy-dom, Playwright, React (cloud app), Supabase (cloud migration).

**Spec:** `docs/superpowers/specs/2026-12-26-forging-animation-design.md`. Read it with this plan.

## Global Constraints

- partforge needs Node 24 (`.nvmrc`). In a fresh worktree of either repo run `npm ci` first.
- PF = partforge. PC = partforge-cloud. PC work happens in its own worktree cut from `origin/main`; its tests are in `tests/unit/`.
- The feature is called **morph** in code, never goo: `partforge/organic` already owns that word.
- Constants, from the spec: grid 64³ over ±1.15, clamp ±0.4, exact band 0.09; `FAT = 0.05`, `SEAL = 0.15`; ball radius 0.66, wobble 0.06; longest triangle edge 0.14; ball color `0x7fa0bd`; turn 0.25 rad/s.
- Seconds: Rest 0.7, Grow 1.3, Color 0.9, Hold 1.2, Return 2.2; settle 0.4; ending Grow 0.9 and Color 0.7, cross-fade 0.2; plain fade 0.3.
- Limits: preview over 1,000,000 bytes or 200,000 triangles is skipped; ending falls back to a fade over 200,000 triangles or 0.7 s of preparation, or when pieces have waited 3 s; Grow over 12 ms a frame on average means ball only.
- Copy, exact: `Forging…` and `Example: ` followed by the forge's title.
- `morph-spike/` is a reference and is never committed. Port the named functions from it; do not import it.
- Commits only on feature branches. Nothing is pushed, merged or applied to production without Scott's word.

## Review Focus

1. The person's model arrives while an example is still loading or being prepared: the late example must not appear. (Task 5)
2. The tab is hidden or the stage covered when the model arrives: the goo is simply gone on return, never playing over a finished model. (Task 9)
3. Two builds land close together, the second during the ending: the second model shows and no goo is left behind. (Task 9)
4. The phone sheet or window is resized during the ending: the shape stays lined up with the model or cuts to it; it never lands offset. (Task 9)
5. A featured preview is empty or damaged: it is skipped and the ball keeps wobbling. (Task 5)

---

# PR 1 — partforge-cloud: measure the wait today

### Task 1: Record how long a new forge's first model takes to build

**Files:**
- Create: `supabase/migrations/0142_viewer_diagnostics_first_model.sql` (take the next free number if 0142 is used)
- Create: `src/ui/useFirstModelBeacon.js`
- Modify: `src/sandbox/mountManager.js` (`apply`), `src/sandbox/protocol.js` (`sanitizeResult`), `src/server/viewerDiagnostics.js` (the three event sets), `src/ui/EditorScreen.jsx` (the `onApplyResult` subscription), `docs/agents/migrations.md` (its table row and entry), `AGENTS.md` (the applied range)
- Test: `tests/unit/first-model-beacon.test.jsx`, `tests/unit/mountmanager-apply.test.js`, the existing diagnostics and migration tests

**Interfaces:**
- Produces: an ok apply result carries `builtMs` (integer, 0–600000): from the start of `apply()` to the worker's final `meshes`. Absent when `buildTimedOut`. Event type `first_model_built`, `durationMs = builtMs`.
- Produces: `useFirstModelBeacon({ openedEmpty: boolean, report }) → observe(result)`.

- [ ] **Step 1: Write the failing tests**
  - mountManager: an apply whose worker posts `meshes` returns `Number.isInteger(result.builtMs) === true`; one that hits the 45 s cap has `"builtMs" in result === false`.
  - `sanitizeResult({ id: 1, ok: true, builtMs: 1234 }).builtMs === 1234`; `-1`, `"5"` and `600001` are dropped.
  - Beacon: with `openedEmpty: true`, two ok results with `builtMs` report once, as `{ eventType: "first_model_built", errorCategory: null, candidateTreeHash, attempt: 1, durationMs: builtMs, pageVisibility }`; with `openedEmpty: false`, a failed result, or no `builtMs`, nothing is reported.
  - Server: `first_model_built` is accepted with no tree hash and refused with an error category.
- [ ] **Step 2: Run them and see them fail**: `npx vitest run tests/unit/first-model-beacon.test.jsx tests/unit/mountmanager-apply.test.js`
- [ ] **Step 3: Implement.** Copy the hidden-tab handling from `useFirstGeometryBeacon.js`. `openedEmpty` is `!tree || isLegacyStarter(tree)` for the tree the screen opened with. The migration is 0097 with `'first_model_built'` added to its list; it applies **before** deploy.
- [ ] **Step 4: Run** `npm test && npm run lint`. Expected: all pass.
- [ ] **Step 5: Commit**: `git commit -m "Record how long a new forge's first model takes to build"`
- [ ] **Step 6: Stop for Scott.** Opening the pull request and applying the migration to production are his to approve. The feature (PR 3) ships no sooner than a week after this is live.

---

# PR 2 — partforge: `partforge/morph`

New files, all under `src/framework/morph/`:

| File | Job |
|---|---|
| `constants.js` | Every number in Global Constraints. Imports nothing |
| `grid.js` | Meshes to a signed distance grid |
| `field.js` | Sealing, blurring, sampling, the growing and shrinking fields |
| `nets.js` | A field to a triangle mesh |
| `prepare.js` | One forge to everything the player draws |
| `worker.js` | Runs `prepare` off the page |
| `timeline.js` | What is showing at each moment. No drawing, no clock of its own |
| `scene.js` | three.js drawing. The only file that touches WebGL |
| `controller.js` | Joins the timeline, the worker, the shapes and the scene |

`src/morph.js` is the entry and exports `mountMorph` only.

### Task 2: Measure a mesh into a distance grid

**Files:**
- Create: `src/framework/morph/constants.js`, `src/framework/morph/grid.js`
- Test: `test/morph-grid.test.js`

**Interfaces:**
- Produces: `N = 64`, `HALF = 1.15`, `H = 2.3 / 63`, `CLAMP = 0.4`, `BAND = 0.09`, and the other constants by the names in Global Constraints (`FAT`, `SEAL`, `BALL_R`, `WOBBLE`, `MAX_EDGE`, `BALL_COLOR`, `TURN`, `SECONDS = { rest, grow, color, hold, ret, settle, endGrow, endColor, crossFade, fade }`, `LIMITS = { bytes, triangles, prepareMs, frameMs }`).
- Produces: `normalizeMeshes(meshes) → { meshes: [{ positions: Float32Array, indices: Uint32Array, normals: Float32Array|null, color: number }], center: [x,y,z], scale: number }`, where normalized = (p − center) · scale and the longest half-side is 1. Missing indices are filled in. Throws `Error("morph: empty mesh")` when there are no triangles or the size is zero or not finite.
- Produces: `signedGrid(meshes) → Float32Array(N³)`, negative inside, index `i + N*j + N*N*k`.

- [ ] **Step 1: Write the failing tests**, building boxes with `boxSoup` from `test/helpers/preview-glb.js`. `at(G, x, y, z)` reads the nearest grid point and compares to the exact box distance at that point.
  - Solid box ±1: every point within `BAND` of the surface is within `1e-4` of the exact distance; the corner point of the grid is `CLAMP`; the centre is `-CLAMP`.
  - Two overlapping boxes: a point inside both is negative.
  - Hollow box (outer ±1, inner ±0.6 with its triangles reversed): the centre is positive, the wall's middle is negative.
  - A box from `z = 0.05` to `z = 0.06`: no point farther than `BAND` from it is negative (nothing leaks along a column).
  - Two runs give identical bytes.
  - `normalizeMeshes([])` and a mesh holding `NaN` throw `/morph: empty mesh/`.
- [ ] **Step 2: Run and see them fail**: `npx vitest run test/morph-grid.test.js`
- [ ] **Step 3: Implement.** Port `fastField` from `morph-spike/fast-field.mjs`: exact triangle distance inside the band, winding along each vertical grid line for the sign, one forward and one backward sweep beyond. Keep its small line offsets (1.7e-5, 2.9e-5), which stop a line hitting an edge exactly.
- [ ] **Step 4: Run and see them pass**
- [ ] **Step 5: Commit**: `git commit -m "Measure a mesh into a distance grid for morphing"`

### Task 3: The goo surface, and the forge puffed out to meet it

**Files:**
- Create: `src/framework/morph/field.js`, `src/framework/morph/nets.js`, `src/framework/morph/prepare.js`, `src/framework/morph/worker.js`
- Test: `test/morph-prepare.test.js`

**Interfaces:**
- Consumes: Task 2.
- Produces: `prepareShape(meshes) → { meshes: [{ positions, normals, gooPositions, gooNormals, color }], grid, sealed, blurred, middle: [x,y,z], center, scale }`. Meshes are un-indexed `Float32Array`s in the normalized frame.
- Produces: `growField(shape, k, time, out)` for `k` in 0–1, and `shrinkField(shape, thick, out)` for `thick` 1→0, both writing `out: Float32Array(N³)`.
- Produces: `createNets() → { positions, normals, indices, run(field) → { vertices, indexCount } }`, reusing its buffers.
- Produces: `ballRadius(dx, dy, dz, time) → number`.
- Produces the worker's messages: in `{ id, meshes }`; out `{ id, shape }` with buffers transferred, or `{ id, error: string }`.

- [ ] **Step 1: Write the failing tests** on three shapes: the solid box, the hollow box with a 0.1-wide slit in one wall, and a two-blade propeller (two thin boxes, 0.04 thick, crossing a hub).
  - `growField` at `k = 0` meshes to a ball whose vertices are all within `0.66 ± 0.12` of `middle`.
  - `growField` at `k = 1` equals `grid − FAT` within `1e-3` wherever `|grid − FAT| < 0.1`.
  - Hand-over: every `gooPositions` vertex is within `H / 2` of the `grid = FAT` surface, measured by sampling `grid`.
  - Vertices that share a position share a `gooPositions` value exactly.
  - At `k = 0.6` the slit box has one connected surface and none of its vertices lie inside the hollow.
  - `middle` of a shape with one long blade is on its area centre, not its box centre.
  - No edge in the output is longer than `0.14` for the solid box.
  - The worker module answers a bad mesh with `{ id, error }` and still answers the next one.
- [ ] **Step 2: Run and see them fail**: `npx vitest run test/morph-prepare.test.js`
- [ ] **Step 3: Implement.** Port `polar`, `solid`, `blur`, `sample`, `puff`, `nets` and the grow branch of `pose` from `morph-spike/main.js`, with these changes: compute distance and direction from `middle` inside `growField` (do not store `RAD` and `DIR`); clamp the grid sampler at the edges as the spike does; use three's `TessellateModifier(0.14, 5)` for splitting; name every one-letter variable that lives longer than a line.
- [ ] **Step 4: Run and see them pass**
- [ ] **Step 5: Time it.** Add `scripts/bench-morph.mjs`: for each GLB path given, decode, run `prepareShape` 5 times, print triangles and median ms, then median `growField` + `nets` ms at `k = 0.5`. Run it on the four landing-page previews in PC (`site/src/assets/landing/hero-forges/*.glb`). Write the numbers into the commit message. If any median is over 700 ms on the Mac, stop and tell Scott: the ending would fall back to a fade for ordinary forges.
- [ ] **Step 6: Commit**: `git commit -m "Prepare a forge for the goo, off the main thread"`

### Task 4: The timeline

**Files:**
- Create: `src/framework/morph/timeline.js`
- Test: `test/morph-timeline.test.js`

**Interfaces:**
- Produces: `createTimeline() → { step(dt), offer(shape), settle(), resume(), become(shape), finish(), setBallOnly() }`.
- `step(dt) → { phase, shape, grow, color, opacity, wantsShape, name, blend }`. `phase` is one of `rest grow color hold return settle endGrow endColor crossFade fade done`. `grow` and `color` run 0–1 and are linear in time (easing belongs to the scene). `opacity` is the whole layer's. `wantsShape` is true from the start of Hold, and in Rest, until `offer` is called. `name` is the shape's title from Color to the end of Hold, else null; always null for `become`. `blend` runs 0–1 over `endGrow` and is the move to the real camera.

- [ ] **Step 1: Write the failing tests**, stepping at 1/60 s.
  - With a shape offered, phases run `rest grow color hold return rest` with the Global Constraints durations, each ±1 frame.
  - With none offered it stays in `rest`, `wantsShape` true.
  - `settle()` from the middle of every phase reaches `grow === 0 && color === 0` within 0.4 s, moves without jumping (no step changes `grow + color` by more than 0.15), and then stays in `settle` with `wantsShape` false.
  - A shape offered after `settle()` is ignored until `resume()`.
  - `become()` during a settle waits for the ball, then runs 0.9, 0.7 and 0.2 s and ends at `done`; `opacity` stays 1 until `crossFade`.
  - `finish()` from any phase reaches `done` in 0.3 s; `settle`, `resume` and `become` after it do nothing.
  - `setBallOnly()` lets the current shape finish, then stays in `rest` with `wantsShape` false.
  - One `step(5)` never skips past the end of a phase into a wrong state: `dt` is capped at 0.05.
- [ ] **Step 2: Run and see them fail**: `npx vitest run test/morph-timeline.test.js`
- [ ] **Step 3: Implement**, as a pure state machine: no clock, DOM or three.js.
- [ ] **Step 4: Run and see them pass**
- [ ] **Step 5: Commit**: `git commit -m "Add the morph timeline"`

### Task 5: The player

**Files:**
- Create: `src/framework/morph/scene.js`, `src/framework/morph/controller.js`, `src/morph.js`, `types/morph.d.ts`
- Modify: `package.json` (`exports` and `typesVersions` for `./morph` and `./morph/worker`), `test/types-surface.test.js` (add the entries to its list)
- Test: `test/morph-controller.test.js`, `test/morph-layering.test.js`

**Interfaces:**
- Consumes: Tasks 2–4; `decodePreviewGlb` (`src/framework/gltf/decode-preview.js`); `cadAppearance` (`src/framework/materials/resolve.js`).
- Produces, public:

```ts
mountMorph(element: HTMLElement, options: {
  createWorker: () => Worker;                                  // a module importing "partforge/morph/worker"
  nextShape: () => Promise<{ name: string; glb: ArrayBuffer | Uint8Array } | null>;
  onShape?: (name: string | null) => void;
}): {
  setActive(on: boolean): void;
  setArea(rect: { left: number; top: number; width: number; height: number }): void; // CSS px in element
  settle(): void;
  resume(): void;
  become(target: MorphTarget): Promise<"became" | "faded">;
  finish(): Promise<void>;
  dispose(): void;
}
type MorphTarget = {
  meshes: { positions: Float32Array; normals: Float32Array | null; indices: Uint32Array | null; color: number }[];
  matrix: number[];      // model to world, column-major
  view: number[];        // world to camera
  projection: number[];
  rect: { left: number; top: number; width: number; height: number }; // the viewer's canvas, CSS px in element
};
```

- `createController(options, { scene, now, raf, reducedMotion })` is the internal form tests use. `scene` is `{ draw(frame), setArea(rect), setShape(shape), setTarget(target), resize(), dispose() }`.

- [ ] **Step 1: Write the failing tests** with a fake scene, worker and clock.
  - Shapes are asked for one at a time; the second `nextShape` call comes at the first Hold; at most two prepared shapes are held.
  - `nextShape` rejecting, returning bytes that do not decode, an empty mesh, over 1,000,000 bytes or over 200,000 triangles: skipped, and the next is asked for no sooner than 0.7 s later. `null` stops asking.
  - A shape whose preparation ends after `settle()` never reaches `scene.setShape`.
  - `settle()` during preparation terminates the worker; the next need creates a new one.
  - `become()` resolves `"became"`; over 200,000 triangles, preparation still running at 700 ms, a worker error, ball-only or reduced motion each resolve `"faded"`.
  - Grow frames averaging 13 ms across one shape set ball only; 11 ms does not.
  - `setActive(false)` cancels the frame request and draws nothing; `true` resumes at the same point in the timeline.
  - Reduced motion: exactly one draw per `setArea` or resize, no `nextShape`, no worker.
  - `dispose()` during a pending `nextShape`, preparation, `become()` or `finish()`: worker terminated, no later draw or `onShape`, and pending promises settle.
  - Layering, with `walk` from `test/helpers/import-graph.js`: the closure of `src/morph.js` holds no `viewer.js`, `mount.js`, kernel or `oracle/` file; the closure of `morph/worker.js` touches no DOM global.
- [ ] **Step 2: Run and see them fail**: `npx vitest run test/morph-controller.test.js test/morph-layering.test.js`
- [ ] **Step 3: Implement `controller.js`.** Time only the scene's `draw` during Grow for the 12 ms rule.
- [ ] **Step 4: Implement `scene.js`.**
  - Transparent canvas, pixel ratio capped at 2, output and lights as the CAD viewer: `RENDER_STYLES.cad.lights` and `cadAppearance`'s roughness and metalness. The ball uses the same.
  - Everything is drawn with the camera at the origin; each object carries a model-to-camera matrix. The idle camera sits in direction (18, 12, 18) with fov 45, at the distance where the ±1 shape's bounding sphere fills 80% of the area's short side. Light directions are turned into camera space.
  - The ending blends from the idle matrices to the target's over `endGrow` with a smoothstep: position linearly, rotation by slerp, scale geometrically, projection element by element, light directions linearly then normalized, and the viewport from the area to `target.rect`. The turn stops at the start of `endGrow` by the same blend.
  - `setArea` glides the viewport over 0.2 s; the first call and calls during reduced motion are immediate.
  - When `grow === 0` draw a wobbling sphere mesh (icosphere, about 2,500 vertices, moved by `ballRadius`) and skip the grid. Otherwise, up to the end of Grow, run `growField` with `k = u²(1.7 − 0.7u)` and the nets.
  - Color: port the spike's shader that mixes `position`→`gooPositions` and `normal`→`gooNormals` by `thick = (1−x)²(1+x)`, and tints by `x²(3−2x)`; the goo is redrawn with `shrinkField` and fades off over the first 45%.
  - Hold draws the mesh alone and runs no field.
- [ ] **Step 5: Run** `npm test && npm run lint && npm run typecheck`. Expected: all pass.
- [ ] **Step 6: Commit**: `git commit -m "Add partforge/morph: a player that grows goo into a model"`

### Task 6: The viewer's snapshot, a demo page and a browser check

**Files:**
- Modify: `src/framework/viewer.js` (beside `getSubMeshPayload`), `src/framework/mount.js` (`makeHandle` and its doc comment), `types/index.d.ts`, `README.md`, `AGENTS.md`, `package.json` (version 0.242.0, or the next free minor), `.github/workflows/ci.yml` (`pose` job)
- Create: `morph.html`, `src/app-morph.js`, `src/morph-demo-worker.js`, `scripts/check-morph.mjs`
- Test: `test/morph-target.test.js`

**Interfaces:**
- Consumes: Task 5's `MorphTarget`.
- Produces: `runtime.getMorphTarget() → Omit<MorphTarget, "rect"> | null`. Visible sub-parts only, posed, colors from `cadAppearance` of the live display. `null` when a cached preview is showing, anything is still unbuilt, or the mount is disposed. The host adds `rect`.

- [ ] **Step 1: Write the failing tests**: `null` before the first build and after `dispose()`; after a build, projecting a known corner through `projection · view · matrix` matches the same corner projected by the live camera within `1e-4`, in perspective and in orthographic; a hidden sub-part is left out.
- [ ] **Step 2: Run and see them fail**, then implement and see them pass: `npx vitest run test/morph-target.test.js`
- [ ] **Step 3: Build the demo page.** `morph.html` is dev-only (not in `rollupOptions.input`). It mounts `planter.js` under the layer, cycles previews of partforge's own `gearbox`, `lattice-box`, `propeller` and `planter` (made once with `encodePreviewGlb` into `test/fixtures/morph/`; other people's forges are not copied into this repo), accepts GLB files dropped on it, and has buttons for settle, resume, become, finish and theme. `window.__morph` exposes the player and `sheet(names, steps)`, which draws a contact sheet.
- [ ] **Step 4: Write `scripts/check-morph.mjs`**, following `check-pose.mjs`: in real Chromium, one full cycle with no console errors; then `become()`, and compare the last goo frame with the live viewer's frame (edge lines hidden in both). The two silhouettes' bounding boxes must agree within 1 px on every side. Then `dispose()` leaves one canvas and no worker. Add `"check:morph"` to `package.json` and run it in the `pose` job on port 5193.
- [ ] **Step 5: Run** `npm run check:morph`. Expected: exit 0.
- [ ] **Step 6: Look at it.** Drop the four landing-page previews from PC on the demo page and save contact sheets at grow 0.25, 0.5, 0.75, 1 and color 0.2, 0.5, 1, light and dark. Compare with the spike's sheet for pits, specks, slits and jumps. This is the check that the fast grid looks as good as the approved demo. Send Scott the sheets.
- [ ] **Step 7: Document**: a README section on `partforge/morph` with the worker file it needs, `getMorphTarget` in the runtime reference, and a short `AGENTS.md` paragraph (own canvas, never touches the viewer, `morph` not `goo`).
- [ ] **Step 8: Run** `npm test && npm run lint && npm run typecheck`, then **commit**: `git commit -m "Hand the live model to the morph player; release 0.242.0"`
- [ ] **Step 9: Stop for Scott.** Merging publishes to npm, so the pull request and the merge are his to approve.

---

# PR 3 — partforge-cloud: the waiting screen

### Task 7: Messages between the app and the sandbox

**Files:**
- Modify: `src/sandbox/protocol.js`, `src/viewer/sandboxClient.js`, `src/sandbox/host.js`, `src/sandbox/main.js`, `package.json` (`partforge` to the released version)
- Create: `src/viewer/waitingShapes.js`
- Test: `tests/unit/waiting-protocol.test.js`, `tests/unit/sandbox-client-waiting.test.js`, `tests/unit/waiting-shapes.test.js`

**Interfaces:**
- `pfc-waiting`, app → sandbox, sticky: `{ active: boolean, forge: string }`, `forge` 1–64 characters.
- `pfc-waiting-shape-request`, sandbox → app: `{ rid }`. `pfc-waiting-shape`, app → sandbox: `{ rid, name, glb }` or `{ rid, done: true }`. `name` is cut to 80 characters; `glb` is an `ArrayBuffer` of at most 1,000,000 bytes, transferred.
- `pfc-first-drawn`, sandbox → app: `{ forge }`.
- Client handle: `setWaiting({ active, forge })`, `onFirstDrawn(cb) → unsubscribe`, and a `waitingShapes` option holding the feeder.
- `createWaitingShapes({ cloudApi, random = Math.random }) → { next(): Promise<{ name, glb } | null> }`.

- [ ] **Step 1: Write the failing tests**
  - Protocol: each message accepts its shape and drops a missing or wrong-typed field.
  - Client, on the harness in `tests/unit/helpers/sandboxViewerHarness.js`: posts each change once, re-sends after a reboot, answers a request with the feeder's result, answers `done` with no feeder, and stays silent if the port has closed.
  - Feeder: calls `listParts("featured")` once; returns every usable forge once before any repeats; two different `random`s give different orders; skips a `null` mesh and one over 1,000,000 bytes and moves on; returns `null` when the list fails, is empty, or a full pass finds nothing usable.
- [ ] **Step 2: Run and see them fail**, implement (the font query is the pattern to follow for request and answer), run and see them pass: `npx vitest run tests/unit/waiting-*.test.js tests/unit/sandbox-client-waiting.test.js`
- [ ] **Step 3: Commit**: `git commit -m "Add the messages behind the waiting animation"`

### Task 8: When the app asks for it

**Files:**
- Create: `src/ui/waitingState.js`
- Modify: `src/ui/ChatPane.jsx` (new `onAwaitingAnswerChange` prop reporting `awaitingAnswer`, cleared on unmount like `onBusyChange`), `src/ui/TabbedPane.jsx` (pass it through), `src/ui/EditorScreen.jsx`
- Test: `tests/unit/waiting-state.test.js`, `tests/unit/editor-screen-waiting.test.jsx`

**Interfaces:**
- Consumes: Task 7's `setWaiting`, `onFirstDrawn`, `createWaitingShapes`.
- Produces: `isWaiting({ openedEmpty, drawn, chatBusy, lock, awaitingAnswer, buildFailure, recoveryOpen }) → boolean`, where `lock` is `paneLock?.state ?? null`.

- [ ] **Step 1: Write the failing tests**
  - `isWaiting` is true for `openedEmpty` with `chatBusy`, with `lock: "server"` and with `lock: "other-tab"`. It is false when any one of `drawn`, `awaitingAnswer`, `buildFailure` or `recoveryOpen` is set, when not `openedEmpty`, when nothing is running, and for the loading and reload-needed locks.
  - Screen: opening an empty forge sends `active: false`; a turn starting sends `true` with the forge's id; a question sends `false` and its answer `true`; an ok result with `buildTimedOut` keeps it `true`; `pfc-first-drawn` sends `false`; a `pfc-first-drawn` naming another forge is ignored; a forge opened with code never sends `true`.
- [ ] **Step 2: Run and see them fail**, implement, run and see them pass. Read the other-tab lock's exact `state` string from `LOCKS` in `EditorScreen.jsx`. An archived chat is not in `paneLock`, so it cannot count.
- [ ] **Step 3: Commit**: `git commit -m "Tell the viewer when a new forge is waiting for its first model"`

### Task 9: The layer in the sandbox

**Files:**
- Create: `src/sandbox/waiting.js`, `src/sandbox/morph-worker.js` (`import "partforge/morph/worker"`)
- Modify: `src/sandbox/mountManager.js`, `src/sandbox/host.js`, `src/sandbox/main.js`, `src/sandbox/sandbox.css`
- Test: `tests/unit/waiting-layer.test.js`, `tests/unit/mountmanager-waiting.test.js`

**Interfaces:**
- Consumes: `mountMorph` and `runtime.getMorphTarget()` from PR 2; Task 7's messages.
- Produces: `createWaiting({ container, visibleArea, requestShape, onFirstDrawn, createWorker, loadMorph }) → { set({ active, forge }), applyStarted(), pieceDrawn(), built(runtime), applyFailed(), setActive(on), layoutChanged(), dispose() }`.
  - `container` is `#viewer`; the layer is its next sibling.
  - `visibleArea()` is the stage element's rect (`#pfc-app` or `.pf-stage`, else `#viewer`), with its bottom raised by the larger of `sticky.stageClear` and a dock layout's `inset` unless `railOnly`.
  - `loadMorph` defaults to `() => import("partforge/morph")`.

- [ ] **Step 1: Write the failing layer tests** with a fake `loadMorph`.
  - `set({ active: true })` adds a layer with class `pfc-waiting-layer`, `aria-hidden="true"`, `pointer-events: none`, the text `Forging…`, and `pfc-waiting` on `document.body`. The text becomes `Example: Heart box` and back through `onShape`; a title with markup shows as plain text.
  - `applyStarted()` calls `settle()`. `applyFailed()` while active calls `resume()`; while inactive it calls `finish()`.
  - `built(runtime)` waits for the runtime's next `onRendered`, calls `become()` with `rect` set to the viewer canvas's rect, empties the caption, and calls `onFirstDrawn(forge)` once. A `null` target calls `finish()` instead.
  - `set({ active: false })` during `become()` changes nothing. With no build running it calls `settle()` and, 0.4 s later, `finish()`. With a build running it waits for `built` or `applyFailed`.
  - Pieces drawn for 3 s with no `built`: `finish()`.
  - A pointerdown, wheel or keydown on the container during the ending removes the layer at once, and the event still reaches the container's own listeners.
  - A new `forge` id disposes at once and starts again only if `active`.
  - `built` while inactive (`setActive(false)`): the layer is removed with no animation, and `onFirstDrawn` still fires.
  - A second `applyStarted()` during `become()` removes the layer at once.
  - `layoutChanged()` or a resize during `become()` removes the layer at once; at other times it calls `setArea`.
  - `loadMorph` rejecting or `mountMorph` throwing removes the layer and the body class, so the old pill returns; `onFirstDrawn` still fires on `built`.
  - With `active` never true, `loadMorph` is never called, and `built` still fires `onFirstDrawn` once for the forge.
- [ ] **Step 2: Run and see them fail**, implement `waiting.js` and the CSS, run and see them pass. The layer's background is the stage's own `--pf-*` background variable, solid until the ending starts, then clear. The caption uses the existing sandbox type and muted text color. `body.pfc-waiting #viewer .pfc-forging { display: none }` hides the pill.
- [ ] **Step 3: Write the failing mount manager tests**: a loaded part calls `applyStarted` before `teardown()`; a `meshes-partial` calls `pieceDrawn`; `onBuild` success calls `built` with that mount's runtime; `onBuild` error or any `ok: false` before a success calls `applyFailed` once; a build that succeeds after the 45 s cap still calls `built`; `showEmpty()` calls nothing on it; a success from a mount that has been replaced is ignored.
- [ ] **Step 4: Implement the calls in `mountManager.js`** (compare `mountGen`), create the worker with `resolveSandboxWorkerFactory()` and `./morph-worker.js?worker&url`, forward `setViewerActive`, `setRailLayout` and `setStageClear`, run and see them pass.
- [ ] **Step 5: Run** `npm test && npm run lint && npm run build`. Expected: all pass, and the sandbox's entry chunk does not contain the morph module.
- [ ] **Step 6: Commit**: `git commit -m "Grow featured forges on the stage while a new forge waits"`

### Task 10: Prove it end to end

**Files:**
- Create: `tests/smoke/waiting.spec.js`
- Modify: `AGENTS.md` (sticky message list, sandbox section)

- [ ] **Step 1: Write the smoke test** with stubbed featured list, preview bytes and agent turn, following `tests/smoke/app.spec.js`. Check, on desktop and a 390×844 phone: the stage is blank before the first message; the layer appears after it; an `Example: ` caption appears; when the first part builds the layer is gone within 2.5 s of the build and the pill is back to normal; the agent's first screenshot equals one taken with the feature off; a click during the ending removes the layer at once; reopening the forge never requests the morph file. With reduced motion the ball is still and no preview is fetched.
- [ ] **Step 2: Run** `npm run smoke -- tests/smoke/waiting.spec.js`. Expected: pass. Then the whole suite: `npm run smoke`.
- [ ] **Step 3: Check the build is not slowed.** On the same machine, build one forge 10 times with the layer and 10 without. Median `builtMs` must be within 5%.
- [ ] **Step 4: Look at every featured forge.** Run the live shelf through PF's `sheet` in light and dark. List any that look wrong and send the sheets to Scott.
- [ ] **Step 5: Update `AGENTS.md`, commit**: `git commit -m "Check the waiting animation end to end"`
- [ ] **Step 6: Stop for Scott.** He approves the pull request, then tries a preview deployment on his iPhone; one mid-range Android phone is checked too. Both must hold a smooth ball and never stall the build. The merge waits for his yes and for a week of Task 1's numbers.
- [ ] **Step 7: After release**, compare `first_model_built` for the week before and after. Delete `morph-spike/` once Scott agrees.
