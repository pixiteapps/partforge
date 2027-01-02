# partforge

This file provides guidance to coding agents when working with code in this
repository.

## What this is

`partforge` is an npm framework that turns a declarative **`PartDefinition`**
(geometry build functions + a parameter schema) into a full parametric-CAD web
app: a three.js viewer, a control panel generated from the schema, geometry Web
Workers, and STL / STEP / 3MF export. The framework knows nothing about any
specific part; a part is plain data + pure functions. It ships as **plain ESM
source** and relies on a consuming app using **Vite** for worker / WASM / CSS
import handling.

This directory is its **own git repo** (`pixiteapps/partforge`), independent of
the surrounding Robot KB wiki. The retired `drum.js` example now lives in the
separate Drum-Machine repo; `src/parts/` now has thirty-seven: `demo.js` (minimal
spacer), `planter.js` (rich - facets/taper/twist/verify block), `filleted-box.js`
(fillet/chamfer dress-ups, mesh-native since contract v3), `bracket.js` (Shape2D union/intersect/cut toolkit),
`gasket.js` (the profile-editing reference part - curve-native `pathProfile`,
`Shape2D` fillet/cut/offset, coincident-edge boss union),
`faceted-vase.js` (k.loft silhouette body), `hull-sweep.js` (k.hull/hullChain),
`nameplate.js` (k.text2d emboss/deboss), `scott-label.js` (a two-layer
engraved nameplate - raised script text over a backing plate, with
font/bold/italic/shear controls and fillet-rounded glyph tops),
`hinged-box.js` (the `animations`
reference part - stepped timeline, camera cues, pose-only tracks - and the moving-fit
reference for checking a swing: a rotary lid handle, `collisions: {}`, both pose params swept
at `clearance: 0` and gated; `test/fixtures/pin-hinge.js` is the guide's real pin hinge), `screw.js`
(the `k.screwSweep` reference part - a periodic ISO thread plus a hex head),
`text-smoke.js` (worker text-render CI fixture), `mixed-smoke.js` (the
split-backend CI fixture — a shelled sub-part beside a plain one, exercising
per-sub-part routing), `import-demo.js` (the `imports`/`k.import`
reference part - STL import as a reference sub-part + deviation gate + import-in-boolean + the `probes`
block, part-declared measurements reported by measure/inspect),
`propeller.js` (the `k.loftSmooth` reference part - spline-interpolated
airfoil blades with a live smooth/raw A/B toggle),
`lofted-bottle.js` (the Shape2D-loft reference part - curve-mode body from a
reused rounded-square ring, resample-mode square-to-circle shoulder), and
`emblem.js` (the `k.vector2d` reference part — ingested vector art embossed on an
authored millimetre plate, exercising both units modes, per-shape add/subtract
roles, and all four contour kinds; the `{ shape }` selector is covered by
test/vector2d.test.js rather than by the part),
`traced-badge.js` (the `partforge trace` reference part - an image traced to three colours, one sub-part per colour over a base cut from the trace's `silhouette` shape; its image, recipe and vector file are in `src/parts/assets/`, and `test/traced-badge.test.js` holds the vector file equal to what the recipe makes; no demo page),
`relief.js` (the `images`/`k.heightfield` reference part - depth map to
relief plate, swappable source), and `laser-box.js` (the sheet-parts reference
part - five `fingerBox` panels and a lid as `sheetPart` sub-parts, two printed
hinges keyed into slots; a test fixture and the guide's worked example, with no
demo page), `robot-finger.js` (the kinematics reference part - three printed
links on pin joints, posed by one `limb` from `partforge/kinematics` in
`derive` and placed with `d.finger.place`, a `curl` animation that never
rebuilds; the worked example of `docs/domains/kinematics.md`, with no demo
page), `robot-arm.js` (the inverse-kinematics reference part - a 6-axis arm and
gripper posed by a tool GOAL: `toolX/Y/Z` + pitch/yaw/roll solved in `derive` by
`limb.pose({ goals })`, warm-started from six seed joint params; a goal-mode `tool`
handle for Pose mode and a `tool` probe reporting reached / missed by how much;
its one motion, `gripper`, swept and gated (the six seed joints are no motion);
`robot-arm.html`, checked by `scripts/check-pose.mjs`), `hand.js` (the angles-mode
IK reference part - a printable articulated hand: a palm limb (wrist pitch/yaw) with four
fingers (spread, mcp, pip, dip following pip) and a thumb (oppose, mcp, ip) parented on
it, posed by per-digit knuckle (mcp alone), curl (pip + dip; the thumb's ip) and
spread/oppose params and six `{ type: "preset" }` shapes, one
lockable angles-mode handle per digit, a knuckle and a curl sweep for the index and thumb (reported, not gated; the other digits sweep the same way from the CLI, so its thirteen unswept joint params withhold the verdict - `verify.ok` is `null` by design); rigid pin-jointed pieces placed by matrix, the
print view a flat kit the pose never reaches; `hand.html`, checked by
`scripts/check-pose.mjs`; the dev-only `pose-smoke.html` page, with `test/fixtures/ik-hand-smoke.js`,
is the fixture that script drags), `organic-hand.js` (the organic reference part - one contact `k.implicit` hand
with crease detail and fine-grid nails unioned on, each digit a `limb` posed in `derive`
with an angles-mode handle (a Pose-mode drag skins the last exact mesh until the rebuild lands), its frames
reported by a `k.implicitFrames` probe; its builders are also the implicit
engine's test fixture, re-exported by `test/fixtures/implicit-trees.js`, so
editing them moves pinned mesh hashes; no demo page), `organic-whale.js` (the
organic domain's `k.subdiv` reference part and the worked example of the cage section
of `docs/domains/organic.md` - one mirrored `k.cage` box-modelled into body, tail stock,
flukes, dorsal and pectoral fins, smoothed by `k.subdiv`, with a flat cut under the belly;
`length` and `tailLift` controls; the guide shows `whaleCage` verbatim and
`test/organic-docs.test.js` holds the two equal; no demo page), `cage-hand.js` (the reference part for Pose mode on a `k.subdiv` body and the worked hand of the cage section of `docs/domains/organic.md`, which shows its code from the kinematics import to the end of `poseDigits` verbatim (`test/organic-docs.test.js` holds the two equal) - the cage is built straight and posed by one `cage.skin` call from a `limb` per digit posed in `derive`: a palm seven columns across (a finger, a strip, a finger, …) whose top three rings are the base knuckles, the fingers' `mcp` joints inside the palm, and the thumb's limb from the wrist with `abduct` and `oppose` joints; one angles-mode handle per digit on `<f>Knuckle`/`<f>Curl` (the thumb's on `thumbCurl`, with `abduct`/`oppose` rings); a pose moves cage points, never faces; neighbouring base knuckles more than about 70° apart fold the strip between them, and an opposed thumb can meet closed fingers; `cage-hand.html`), `skin-hand.js` (the reference part for strokes on a `k.subdiv` body - the cage hand's limbs, controls and handles on a fuller cage, with about 215 folds, soft shapes and nail panels placed from each digit's joints on the straight hand (`on`), the folds inside a joint easing through their depth as it closes; one `skinDepth` slider scales every depth and height, so it drags like a pose; preview stays under 200,000 triangles; `skin-hand.html`, checked by `scripts/check-pose.mjs`), `slime-stand.js` (the goo reference part - a stand-in gamepad held about 80 mm above the desk on forking strands of goo, built from the `partforge/organic` goo helpers (`gooWeb`, `gooSection`, `gooPuddle`, `gooDrip`, `goo`, `onSurface`) as one `k.implicit` tree, its seat and ground cut as mesh booleans after meshing; `slime-stand.html`), `gearbox.js` (the rotary-handle reference part and the
worked example of `docs/domains/mechanisms.md` - three spur gears placed by one
`gearTrain` from `partforge/mechanisms` in `derive`, a rotary handle on every gear and a
crank, all writing one `wrap: true` `driveAngle`, and a `spin` animation that never
rebuilds, swept for contact and gated, its meshing and bearing pairs in `collisions.allow`; `gearbox.html`), `drawer-box.js` (shape and motion handles on one part - a
corner `plane` handle writing width and depth, which rebuilds, and an `axis` handle per
drawer, which only re-places it - each opening a percentage of its `depth - 10` travel, so
no value of it is dead, and each drawer's handle swept and gated; `drawer-box.html`, dev-only and not in `rollupOptions.input`), `capstan-joint.js` (the lines reference part and the
worked example of the capstan section of `docs/domains/mechanisms.md` - a motor drum and an
output pulley placed by one `capstan` in `derive`, the rope declared in `lines`, a
`motorAngle` sweep gated by `lineDrift` and `sweepContacts`, a rotary handle on the drum,
the rope report in a `rope` probe; the dev-only `capstan-joint.html`, not in `rollupOptions.input`), `spiral-flexure.js` (the stroked-profiles
reference part and the worked example of the guide's "A centreline with a width" - a hub
held in a square frame by two interleaved `pathProfile` spirals given their width with
`stroke`, unioned and filleted at the joins; an `armGap` probe (`Shape2D.distanceTo`)
held by a `verify.expect._probes` gate, and an `arms` probe returning the flat shapes for
a profile drawing; no demo page), `voronoi-panel.js` (the flat-patterns reference part and
the worked example of the guide's "Flat patterns: Voronoi and honeycomb" - a screw-down
panel whose web is one `voronoiHoles` call, extruded with no booleans; the dev-only
`voronoi-panel.html`, not in `rollupOptions.input`), `cable-arm.js` (the wiring reference part and the worked example of
`docs/domains/wiring.md` - an arm on one `limb` and one `harness` in `derive`: a single cable round the waist's
hub (`wrap`), past the elbow (`serviceLoop`) and along the wrist roll (`throughBore`), each joint swept and gated by
`lineLimits`, `lineContacts`, `lineDrift` and `sweepContacts`, a pose moving pieces and rebuilding none; the dev-only
`cable-arm.html`, not in `rollupOptions.input`), and `material-swatches.js` (not a reference part: the dev-only
contact sheet of material presets behind `materials.html`), and `offset-demo.js`
(not a reference part either: the dev-only `Solid.offset` skin/cage viewer behind
`offset-demo.html`), `lattice-box.js` (the guide's worked example for the views map - a
lidded box built as it prints, each view entry only moving the pieces), and
`solid-leaf-demo.js` (dev-only: the `k.implicit` `solid` leaf and `offset` node; not a
reference part).

## Node version

**Requires Node 24** - `.nvmrc` pins it and the default shell Node is too old.
Run `nvm use` before `npm install`, tests, or the CLI, or geometry/tests fail
confusingly.

## Commands

```bash
npm run dev        # Vite dev server; open /demo.html, /planter.html, /filleted-box.html
npm run build      # production build (pages in rollupOptions.input - other *.html are dev-only)
npm test           # vitest run (whole suite)
npm run test:watch # vitest in watch mode
npx vitest run test/measure.test.js          # a single test file
npx vitest run -t "assembly has no interpenetrating"   # a single test by name
npm run check      # headless smoke test: boots an app in real Chromium (needs Playwright)
node scripts/check-app.mjs demo.html         # smoke-test a specific app entry
npm run bench:pose                           # posing frame times in real Chromium (robot-arm.html, hand.html, and in dev preview-pose.html and cable-arm.html; --preview for a production build)
npm run check:morph                          # the morph player's cycle and ending in real Chromium (morph.html)
node scripts/time-sheet-inspect.mjs [--browser]    # inspect timing for the sheet-part stress cases (docs/research/sheet-inspect-timing.md)
node scripts/capture-contact-sheet.mjs --out <dir> # realistic captures of materials.html in every environment + the laser-burn diffs
npm run bench:implicit [-- --core on|off|both]     # CPU ms per k.implicit engine stage on the hand and vase fixtures
node scripts/check-step-freecad.mjs                # dev-only: a hybrid STEP (hand + plate) imported by FreeCAD's CLI
```

The CLI (also the agent-facing surface) builds parts in pure Node - no browser:

```bash
npx partforge lint    src/parts/<part>.js          # static checks, no kernel boot; exits non-zero on errors
npx partforge measure src/parts/<part>.js [view]   # bbox/volume/holes/watertight + verify gate; exits non-zero on failure
npx partforge measure src/parts/<part>.js [view] --drag <handle> (--to x,y,z | --turn deg)  # play a handle drag (derive only, no kernel)
npx partforge measure src/parts/<part>.js [view] --ranges [--ends n] [--random n] [--seed n]  # the slider poses that do not build
npx partforge measure src/parts/<part>.js --fit <photos.json>  # the slider values nearest to named points on photos (builds nothing)
npx partforge render  src/parts/<part>.js [view]   # canonical-angle PNGs -> render/
npx partforge pick-serve                           # request-a-pick: agent asks user to click geometry
npx partforge ingest   <file> --out <output-file>  # SVG -> partforge-vector JSON, PNG pass-through, font validation - no browser
npx partforge trace    <image.png> --out <base> --colors name=#rrggbb,…   # an image -> colour regions that tile (a partforge-vector file + recipe + preview)
npx partforge trace-edit <base> <recolor|erase|fill|despeckle|smooth|merge|undo> …   # one change to a trace; rewrites its files
```

CI (`.github/workflows/ci.yml`) runs in parallel jobs: `lint` (lint, dead code,
typecheck), `unit` (`npm test`, which vitest splits over two shards), `smoke` (the
smoke check against the app list in ci.yml, split over two shards — add a new page to
the lighter one) and `pose`. The required `test` check is a final job that passes only
when all of them did. Playwright's Chromium is required for the smoke check only:
`npm i -D playwright && npx playwright install chromium`.

## Releasing

Releasing is automatic — never run `npm publish`, and don't tag by hand. **Bump
`package.json` on the feature branch, as part of the PR.** When that PR merges
to `main`, `.github/workflows/publish.yml` tags the merge commit `v<version>`
and publishes to npm on its own.

Forgetting the bump is the failure mode, and it is quiet: the merge lands, the
version already exists on npm, and the workflow correctly does nothing — the
work simply never ships. The fix is a follow-up PR bumping the version (see
#103 and #108 for the shape); the previous number is already published and
cannot be reused.

The gate is npm itself — "is this version already published?" — not a diff of
`package.json`, so re-runs and merges that don't touch the version are no-ops
rather than errors. Pushing a `v*` tag by hand still works as an escape hatch
for re-running a release, and hits the same guard.

Verify with `npm view partforge version` once the run completes. Downstream
(partforge-cloud) pins `^<version>` and regenerates its prompt corpus against
the installed package, so let the publish finish before bumping the dep there.

## Architecture

- **`src/framework/`** - the reusable engine (part-agnostic): `mount.js` (app
  entry), `controls.js` + `param-deps.js` (relevance-aware control panel; `pose-fast-path.js`
  is the pose ladder: rung 1 poses a canonical `place()`-able delivery by matrix,
  rung 2 keeps the trailing-transform build-delta path, posed deliveries keep the full-scope delta repair),
  `viewer.js` (three.js), `worker.js` / `jobs.js` / `geometry-service.js` (job
  loop across workers; `kernel-error.js` is what a build's error post says when
  OCCT throws an uncaught C++ exception, a `WebAssembly.Exception` with no message
  on OCCT 8, whose type and what() it reads back through the module's
  `getExceptionMessage`), `part-model.js` (the pure part model - `viewSubParts` /
  `resolveParams` / `buildPosed`; a deliberate leaf so the job loop, the
  collision check and the oracle can share it without a cycle), `assembly.js`
  (collision checking), `oracle/` (see below), `geometry/` (the
  kernel), `measure/` (the ruler-button measurement mode: hover shows a snap,
  a first click reads one number off a labeled feature or sets a start point, a
  second click draws the distance — its X/Y/Z parts in the part's frame plus the
  straight-line distance, or the gap alone between two parallel faces — and the
  overall dims step aside while a click measures; on touch a tap previews the snap, a second tap
  commits it, a drag from it adjusts and commits on lift. In-scene 3D dimension
  objects; `feature-dims.js`/`dim3-place.js`/`snaps.js`/`readings.js`/`param-link.js`
  are pure leaves, `dim3-scene.js` and `snap-marker.js` render into the viewer
  scene, `measure-mode.js` orchestrates, `measure-controls.js` is the viewbar
  chrome. Known residuals: a pinch that starts on the shown snap acts as a
  one-finger rotate; the finger covers a snap being dragged; on a part of 100k+
  triangles the BVH is built in idle time after the mode turns on, and a hover
  that arrives while that build runs waits for it, up to about 0.3 s on desktop
  (hover never builds it; building it in a worker is the follow-up), `annotate/` (the
  sketch mode: typed drawing elements - pen/line/rect/ellipse with three ink
  colors, a hand tool for move/resize/rotate, and an interval eraser that
  subtracts parameter spans so shapes stay parametric - sent to the host via
  `onAnnotationSend` as a v3 semantic payload, whose anchors carry parts-frame pick rays (`partforge/oracle`'s `annotationRay`/`rayPlane` reconstruct and intersect them); `elements.js` is the pure
  element model, `ink-canvas.js` the overlay renderer, `annotate-mode.js` the
  orchestrator, `sketch-toolbar.js` the top-centre toolbar that replaces the
  viewbar while the mode is on, `annotate-controls.js` the viewbar pencil
  toggle; sketch mode stops animation playback and hides the transport bar
  (`animation-controls.js`'s `setHidden`), which is what frees the
  bottom-centre slot for a host-drawn composer - playback does not resume on
  exit), `viewcube/` (the orientation
  cube: a ghost cube whose 26 regions - 6 faces, 12 edges, 8 corners - tween
  the camera to canonical angles, with model-frame X/Y/Z arrows drawn in
  front of it - `cube-geom.js` is the pure projection/hit leaf, `cube-canvas.js`
  the 2D renderer, `viewcube-mode.js` the orchestrator, `viewcube-controls.js`
  the stack chrome. The cube's six FACE clicks (and their visually-hidden
  keyboard buttons) pass `autoProjection` to `tweenCameraTo`, which settles
  a face view into orthographic at the end of the tween; an edge, corner or
  iso tween is perspective, and in a face view pan and zoom keep ortho while
  the first rotation (a view-direction change, checked per frame in the
  render loop) swaps back to perspective, size-preserving - Fusion 360's
  "Perspective with Ortho Faces". Both swaps match size at ONE depth, the
  visible surface under the screen centre (`sizeMatchDepth` in viewer.js: a
  ray down the view axis through the target - the first opaque front face
  the cutaway keeps, or the section cap where the ray crosses the plane
  inside solid (found by entry/exit parity, since the cap is no sub-part
  mesh); ghosts (display opacity < 1) are seen through; else the front of
  the visible bounds), never the target's own depth - that was the part's
  centre, and an ortho zoom-in then made the swap back magnify the front
  face (22-53% on the planter). The ray's candidate surfaces are memoized,
  keyed on the target, the direction, the cutaway's plane (null while off)
  and a generation bumped by setSubGeometry / setSubPose / showAssembly /
  hideAssembly: a swap re-derives the direction an ulp off and a ray through
  a triangle edge can flip between hit and miss on it, so the memo is what
  keeps an untouched round trip lossless. A cut changes the matched surface,
  so mount.js places the carried camera AGAIN after restoring the cutaway. There is no projection control and it is
  not persisted; animation cues never pass `autoProjection`. The view style
  button (an eye) that replaced the cube's
  projection toggle now lives in the stage's `#viewbar`, inserted before
  `#theme` behind a `.pf-viewbar-divider` (the bar's appearance group; the
  popover opens above the pill, right edges flush, and closes when the bar
  hides for Sketch); only a stage with no `#viewbar` gets it over the cube's
  bottom-right corner instead (a DOM child of the stack, so it hides with it,
  inside the stack's box so the published size is unchanged). It belongs to
  `view-style-controls.js`: the button and its popover (the style
  thumbnails alone), with `view-style-state.js` as its
  pure half (the style list, thumbnail-cache freshness). Feature lines are
  CAD-only, not a popover control: they draw whenever the style is CAD and
  never in a realistic style. The stack hides for either of two independent reasons, OR-ed in
  mount: Sketch mode, and a crowded animation transport bar - the stack
  publishes its size as `data-pf-w`/`data-pf-h` so
  `animation-controls.js` can judge that crowding against a footprint that does
  not change when the cube goes away), and `app.css` /
  `chrome.css` (the shell/rail layout - `rail.js` binds
  it to the DOM, `rail-state.js` is its pure drag/collapse state machine).
  `camera-tween.js`, `camera-orbit.js`, `projection.js` and `depth-range.js`
  are further pure
  leaves the viewer imports - eased spherical interpolation between camera
  poses (view switches, animation camera cues, viewcube clicks), spherical
  orbit math for external drag sources, the perspective/orthographic
  framing pair plus the face-alignment tests automatic projection runs on,
  and the near/far planes, respectively. The last of those is
  derived per frame from the sphere enclosing what is being drawn (and again
  per offscreen capture, from `sceneBounds`) rather than fixed: a part big
  enough - a ~287mm cube is the first - used to have its back corner cut off
  by a far plane nailed at 1000mm, and zooming out lost the part entirely.
  Both planes are quantized so an orbit does not rewrite the projection matrix
  every frame.
  Below `RAIL_NARROW_BREAKPOINT` (720px) the rail cannot sit beside the viewer:
  the shell shows exactly ONE pane, keyed on `data-pf-pane`, and `mobile-tabs.js`
  draws the bottom tab bar that picks it. A host that wants to draw its own bar
  (partforge-cloud does, at the window level) takes over with
  `runtime.setHostPane('stage' | 'rail')` and releases with `null`. Collapse is
  suspended at that width — `rail.js` ignores a persisted `collapsed` flag there
  rather than clearing it.
  A host can also lease where the rail SITS, with
  `runtime.setRailLayout({mode:'dock', inset, railHeight})` (the rail renders
  into the bottom slice of the host's own sheet) or
  `{mode:'overlay'}` (a right-edge drawer over an unresized stage, opened by the
  rail toggle and ducked by any stage pointerdown); `null` restores partforge's
  layout. `chrome.css` keys both off `data-pf-rail-layout` / `data-pf-rail-open`,
  written by `mobile-tabs.js`. While either lease is held the rail's width is
  zero and resize/collapse are refused — including keyboard seam resize, which
  `rail.js` now also refuses below the breakpoint (previously reachable only
  with custom host CSS, since the seam is `display: none` there).
- **`src/framework/materials/named-display.js`** - the part's top-level `display` map (a look by sub-part name). `withNamedDisplay(part)` merges it into each named sub-part's own block with `effectiveDisplay`, once, at the four entries that take a part (`mount`, `jobs.js` `handle`, `encodePreviewGlb`, `renderViewImages`); everything inside keeps reading `part.parts[name].display`. A new entry that takes a part and reads a look must call it. Lint reads the raw part, so its paths name where a value is written.
- **`src/framework/materials/overrides.js`** (the per-sub-part display override model), **`sub-part-list.js`**, **`parts-list.js`**, **`appearance-card.js`** - the Parts section and appearance card inside the View style popover (spec 2026-10-13); viewing keys never reach exports or agent captures.
  The selection popover (`selection-popover.js`) also has a controls region: up to three sliders for the clicked face's params, resolved by the pure `selection/spot-keys.js` (face keys, else the piece's reads; a key a pose handle drags is offered like any other; capped, "More in the panel" when cut) from per-face provenance the worker records (`geometry/provenance.js` wraps the kernel at each author op boundary, `geometry/run-lineage.js` keys face runs; Manifold only, OCCT falls back to piece reads) and `derive-nudge.js` (nudge-sampled derive attribution, ranking only - never gates a rebuild). `selectionPopover: { controls: false }` opts out; `runtime.selection.onReveal` reports the "More" press when the host holds the pane lease.
- **`src/framework/materials/`** - the material library and realistic-mode
  rendering. `presets.js` (the preset table), `environments.js` (the
  environment records), `resolve.js` (display-block -> library lookup, never
  throws; a sub-part with no usable material - none named, or an unknown one -
  keeps the blue-grey CAD look but resolves to `pla-print` in the part's colour
  (else that blue-grey) for realistic mode, so its layer lines get a print
  frame like any PLA part; a laser sheet part is the exception -
  `sheet-look.js`'s `realisticDisplay` gives it its stock's look (`plywood`,
  or `clear-acrylic` for acrylic-like stock); there is no hidden `"default"`
  preset any more, and
  `declaresMaterials` still counts only a named material), `print-frame.js`
  and `sheet-look.js` (pose math for layer lines, and a laser sheet part's
  canonical frame for its burns - from data, no probe; a canonical delivery's
  print frame is its export pose and its sheet burn frame is identity; frames are LAZY -
  `mount.js` only records each delivery, against the params its generate job
  was DISPATCHED with (a delivery shown during playback was built at params
  the live ones have left), and the viewer pulls both kinds
  through `setFrameSource` when it is about to draw the realistic look, live
  or borrowed by a capture, so CAD builds never compute them), `assets.js`
  (asset filename -> URL) and
  `tonemap-readback.js` (below) import **no three.js at all** - deliberately
  three-free and DOM-free so `lint`, the worker's 3MF writer and the
  docs-parity test can all import them without dragging GL or a browser into
  the worker graph. Everything that actually touches
  **three.js** - `physical.js` (CAD vs. `MeshPhysicalMaterial`), `uv.js`
  (box-projected UVs for anisotropy), `patterns.js` (below), `environment.js`
  (the PMREM rig: lighting, backdrop, ground, contact shadow), `print-bed.js`
  (the print-bed environment's cut-out build plate and its canvas-drawn
  markings), and `contact-shadow.js` - is a separate set of modules the viewer alone
  imports, not the worker. `patterns.js` is the **only** shader-injection
  site (`onBeforeCompile`) for layer lines, wood, carbon weave, SLS grain, plywood's
  plies (any `laminated` preset, stacked by a sheet part's frame or else
  `sheet-look.js`'s `boxPlyFrame`) and the laser burn (compiled only into
  the sub-parts `sheet-look.js`'s `burnsFor` picks) - a future TSL/WebGPU port only has to rewrite this one
  file. `assets.js`
  is the **only** module allowed a literal `new URL("./assets/x",
  import.meta.url)` (the same rule `docs/AUTHORING-PARTS.md` states for
  fonts/imports/vectors, and the fix for the `partforge/geometry`-class bug
  where a computed asset path is invisible to the bundler and 404s in
  production). `tonemap-readback.js` tone-maps realistic captures in plain JS
  (no three import at all) because three applies tone mapping and output
  colour space only on the canvas path (a bound render target gets
  `NoToneMapping` and linear output on r184) - captures render HDR into a
  half-float target and finish there: exposure -> Khronos PBR Neutral -> sRGB.
  Environment assets (`environment.js`'s baked UltraHDR JPEGs, the ground/wood/
  carbon textures under `src/framework/materials/assets/`) are baked once by
  `scripts/bake-environments.mjs`, a one-shot dev tool whose OUTPUTS ARE
  COMMITTED (nothing runs it at build time); its HDR path shells out to
  Google's `ultrahdr_app` CLI (`brew install libultrahdr`), which is a dev-only
  dependency of that script alone, never of the shipped framework or a running
  part. **`materials.html`** (dev-only, not in `vite.config.js`'s
  `rollupOptions.input`) is the contact sheet - one 30mm sample of every
  preset, the layer-line orientation check, and the Laser-cut views (burning
  sheets beside an unburnt twin that differs only by the burn;
  `scripts/capture-contact-sheet.mjs` renders both in every environment and
  diffs them) - to check by eye after any preset or shader change.
- **`src/framework/view-after-edit.js`** (`viewAfterEdit`, 0.250.0) - the tab a remounting
  host opens after an edit: the open one unless the change shows only in other tabs. It signs
  each piece per tab with the pose probe's stub kernel (`createSubPartSigner`), never a real
  build, and answers "stay" wherever it cannot tell: a build steered by a measured size, a
  change to a declared line alone, or past its 250 ms budget.
- **`src/framework/view-looks.js`** (`createViewLooks`) - the ONLY place that decides which
  look a view tab has: the person's pick, the view's `style`, the `print` rule, then CAD on
  the main tab and the main tab's look on any other (the main tab is `resolveMainLookView`:
  the default view, but never `print`, which opens on the bed even when the part opens on it); a host's `setHost` values, then a
  forced look, sit over those. Pure (no DOM, no three: lint imports it). `mount.js` asks it
  and `viewer.setLook(look, { onFail })` shows the answer in one switch, keeping the old
  look on screen until the new one is ready and resolving to `"ok"`, `"failed"` or
  `"superseded"` (the last call wins). `onFail` is `"cad"` for a tab's look (`syncLook`),
  so a tab whose scene will not load (its floor images included, which `setRenderMode`
  and captures forgive) ends in CAD, and `"keep"` for a popover pick
  (`pickStyle`) or a host switch (`setHostLook`), which leaves the scene already lit; then
  `restoreLook` puts the tab's own look back if that scene was another tab's. A pick is
  settled only once its look is on screen. One whose scene is still loading when its tab is
  left stays unconfirmed on that tab (`unconfirmedPick`): `getViewerState().viewStyles`
  carries it, captures ignore it, and reopening the tab resumes it (`showTabLook`). Only
  `runtime.viewStyle.onPick` means a person chose something: mode and environment events
  also fire for tab switches, mounts and host calls, so never infer a pick from them. The
  agent's realistic captures (`renderViews`) use `captureEnvironment()`, the same scene
  whichever tab is open.
- **`src/framework/cel/`** - the cel-shaded render mode (spec
  `docs/superpowers/specs/2026-11-07-cel-shading-design.md`, whose table the
  constants follow): `cel-style.js` (the constants and the tone maths, pure),
  `cel-material.js` (band materials per sub-part), `cel-ink.js` (the ink pass)
  and `cel-ground.js` (the live VSM ground shadow). `cel-style.js` is three-free
  and DOM-free, and `test/cel-layering.test.js` holds that and keeps `cel/` out of
  the worker graph; the other three import three.js and only the viewer loads
  them. The ink pass runs only for the live scene, inside `renderWithBackdrop`,
  so captures get it and throwaway scenes do not. It writes ink and dot MASKS to
  an offscreen target, then a resolve pass smooths the ink mask (FXAA-style, since
  the canvas's MSAA never reaches a fullscreen quad) and composites both. CAD's
  feature lines are anti-aliased separately: `smooth-lines.js` widens each
  LineMaterial quad a pixel and feathers its sides, so those materials always blend. The ground shadow has two VSM
  pitfalls: the plane must sit strictly inside the shadow map's xy bounds, and
  the depth slab must be thin; the light's world elevation is clamped to 40°.
  The map is NOT re-rendered every frame: cel turns three's
  `shadowMap.autoUpdate` off and `prepareCelGround` asks for a render only when
  cel-ground's `shadowChanged` signature moves (casters, their visibility,
  geometry or pose, the light's frame, the map size, the cutaway's plane) and on
  every capture (camera-relative light; the live map re-renders after it). An
  orbit re-renders nothing. Anything new that changes what casts must show up in
  that signature.
  The key light is WORLD-FIXED on the canvas and camera-relative in a capture
  (0.186.1): `CEL.light` is a view-space direction read at the viewer's
  DEFAULT camera pose, `CEL.light.at` = (18, 12, 18) — NOT a pure iso, which
  steepens the world key until no wall of a box is lit
  (`celLightWorld`); every band material and clone lights by ONE shared
  uniform, and `prepareCelGround` aims it per frame — `aimCelLight(cam)` plus
  the ground's `aimWorld` with no render target bound, `restCelLight()` plus
  the camera-relative `aim` with one — so a face keeps its tone through an
  orbit while canonical captures stay lit the same way, as CAD's capture
  lights do. The field follows the theme (`celField(theme)`: pale cyan, or a
  slate in dark, each with its own halftone dot and its own ground-shadow colour
  and opacity, applied through the ground's `setLook`); the ink does not. Cel needs no assets, so `captureCurrent({ renderMode: "cel" })` and
  `renderViews(…, { renderMode: "cel" })` always work; `captureViews` stays CAD.
- **`src/framework/gltf/`** + **`src/framework/mount-preview.js`** - the cached
  preview (0.147.0). `gltf/encode-preview.js` is `partforge/gltf`'s writer: one
  view's POSED meshes as a GLB (one node/mesh per sub-part under a single
  −90°-about-X root: a TRIANGLES primitive plus, since encoder version 2 / 0.154.0,
  a LINES primitive carrying the kernel's feature edges — on the SAME mesh, so
  quantize() gives both one quantization volume and the lines stay on the faces.
  Since version 3 / 0.156.0 the LINES primitive shares the surface's POSITION
  accessor and stores only endpoint indices (each endpoint snapped to the surface
  vertex at its position, bit-exact else within one 14-bit quantization step, or
  appended past the surface's vertices — the decoder stops the payload before
  those; a sub-part whose appended endpoints would leave the surface's bounds or
  trip quantize()'s compaction keeps float line vertices of its own instead). The pipeline is weld → reorder (surfaces only) → map + append →
  quantize → add the line primitives → meshopt "medium" compression: weld,
  reorder and quantize each clone a primitive's accessors, so lines added before
  them would get their own vertex array back. Empty or absent `edges` writes none
  and decodes to an EMPTY array, never undefined, which would make the viewer
  derive lines by angle. Materials from `cadAppearance`, the sub-part's `display`
  block in node extras). Since version 8 a declared line's tube is a `line:<name>` node
  with extras `partforgeLine` (and its own `partforgeDisplay`), decoded into `lines`, never a
  sub-part, and never animated. Since version 7 a k.subdiv body's `ties` ride along: two
  application attributes (`_PARTFORGE_TIE_TRI`, two u16 halves of the limit triangle;
  `_PARTFORGE_TIE_W`, two normalized u16 weights) in the file's own vertex order, mapped
  after weld + reorder and added after quantize like the lines, plus the node extra
  `partforgeTies` `{ key, level, pose }`. The cage's points are not stored: a reader with
  the part runs its cage code at `partforgeParams` and checks the key. A mesh with no
  ties writes version 6's bytes, the version digit apart (`test/fixtures/preview-v6*.glb`,
  `test/gltf-encode-ties.test.js`). Versions 1 and 2 still decode (`test/fixtures/preview-v1.glb`,
  `preview-v2.glb`). It is
  worker-safe — no three.js, no DOM, no Blob (`test/gltf-layering.test.js`) — and
  deterministic; bump `PREVIEW_ENCODER_VERSION` whenever its bytes change, since
  downstream caches key on it. `gltf/decode-preview.js` reads one back with
  three's GLTFLoader + MeshoptDecoder into the viewer's ordinary mesh payloads in
  the Z-up model frame — NOT a scene graph under the pivot, which would rotate
  the part twice — so `mount({ preview })` draws it through `setSubGeometry` and
  the first whole live delivery replaces it in place (`preview-gate.js` holds
  picking/hover/measure/sketch/cutaway off meanwhile, and a carried cutaway waits
  for the live build). GLTFLoader turns a two-primitive mesh into a Group (the
  node's extras and name) of a Mesh and a LineSegments, so the decoder pairs them
  through the node. `runtime.exportPreview()` encodes the view on screen via
  `viewer.getSubMeshPayload` (fast-path poses baked in, edges included — read from
  the geometry's `userData.edgePositions`) and loads the encoder
  lazily, so the app bundle does not carry `@gltf-transform`. `mountPreview` is
  the same viewer with a synthetic part built from the GLB's own node names — no
  worker, no rail. Since encoder version 4 / 0.158.0 the file may carry the view's
  autoplay animation (`samplePreviewAnimation`, sampled as place-only poses) as
  glTF channels plus a `partforgeAnimation` extra: `mountPreview` plays it through
  `preview-player.js` unless `animate: false`, `mount({ preview })` draws its
  opening pose and never plays it, and `exportPreview` bakes it only when every
  track is place-only. A tracked key in a sub-part's build reads is not a refusal
  by itself, since a one-function `derive` over-reports reads: since encoder 5 /
  0.183.0 the build probe decides, and only a build whose geometry changes, or that
  it cannot trust, keeps the file still. Since 0.159.0 a playing preview gets a play/pause/replay
  button in `#viewbar` beside `#view-style` (`preview-play-button.js`, driven by
  the player's `onChange`; none under reduced motion or without a `#viewbar`),
  and `handle.animation` gains `replay()`. Since 0.168.0 `mountPreview` takes
  independent presentation options that map onto `createViewer`'s: `chrome`
  (false: no view cube, viewbar, view style, tooltips, play button or chrome),
  `background: "transparent"` (`transparent`: alpha-0 clear, no CAD background,
  no grid) and `contactShadow` (the thumbnail style's CPU contact-shadow mask as
  a live plane, built ONCE per showAssembly from the pose on screen — a
  preview's rest pose, before its player applies one — and never
  for animation frames — rebuilding it while a preview played stalled the host
  page's main thread) — both CAD mode only, realistic draws its own
  environment and ground — `zoom`/`pan`, `turntable` (deg/s), `fill` (createViewer's `frameFill`:
  frameTo bisects the camera distance along the kept view direction — or sizes
  the ortho frustum — so the posed box's 8 corners, projected, span that
  fraction of the viewport along its limiting axis; with `frameSwept` (a
  configured turntable — since 0.169.0 whether or not reduced motion lets it
  run, so every visitor gets the same framing) it frames the model swept about the vertical — two
  48-gon circles over the box's height, radius the farthest posed VERTEX from
  the axis (box corners sit ~√2 out on a round part and framed a turning gear
  at ~55% width) — so no angle clips. With `frameFill` the framing centre
  (the point recentred onto the pivot, so the turntable's axis) is the posed
  vertices' horizontal centroid with the box's vertical centre — a lopsided
  propeller orbited its box centre otherwise — and the box corners and sweep are
  taken about it; the fit is the projected span, plus a guard that nothing
  leaves the viewport (|NDC| <= 1); a container with no size falls back to the
  fixed r·2.6 + 6 distance. A sphere fit was tried first and left flat parts
  small. Since 0.169.0 that box/centroid fit is the SWEPT framing only: a
  non-swept fill (a still, or an animation, framed on its first pose) fits the
  posed VERTICES and centres their projected outline — `centredFraming` moves
  the target in the screen plane (camera with it, view direction kept) and
  alternates recentring with the distance bisection; orthographic centres
  exactly. Box-centred framing put the bubble lattice box low in its card: seen
  obliquely in perspective, a wide flat box's near-bottom corner projects far
  past the far-top one, so the |NDC| guard bound before the span), `camera:
  "default"` (the carried camera and projection are dropped; render mode and
  environment still carry) and `renderMode` (the OPENING mode only — it wins
  over a carried one at mount, then changes freely). An unknown key or value
  throws. The turntable turns through `viewer.orbitBy` off
  `onFrame` — orbitBy announces a camera grab itself, so the turntable tells its
  own steps from the user's by a flag held across the call, and the first real
  grab stops it; none under reduced motion. Every handle gains `drawn`,
  resolved off the viewer's `onRendered` (after a frame actually draws — the
  loop renders on demand). Since 0.169.0 `autostart: false` sets the motion up
  but holds it — the player's `prime()` draws the t = 0 pose (and holds the
  ground) without advancing, the turntable sits at angle 0 — so `drawn` lands on
  the same first frame a host's still shows; `handle.motion` then drives it:
  `start()` (idempotent), `restart()` (`setCameraState` back to the camera
  captured right after `showAssembly({ frame: true })` — before any carried
  camera — then the player's `restart()`, which resets `createPlayback` and
  re-arms the intro cue, or the turntable re-armed and turning; camera only under
  reduced motion), `state` (`waiting | playing | stopped | finished`) and
  `onChange`. A grab while the turntable waits stops it too (start() is then a
  no-op; restart() re-arms). A waiting animation's play button reads Play and
  starts it. Since 0.170.0 `edgeWidth` (CSS px) and `edgeOpacity` style the
  edge lines, passed straight to `createViewer`, whose one shared
  `lineMaterial` takes them (the per-part fade clones copy them, and a fade's
  line opacity is multiplied by `edgeOpacity`, never replaces it). The
  cutaway outline and measure lines keep their own widths. Since 0.171.0 a
  playing animation's fill framing covers every pose it passes through:
  `animationPoses` (preview-player.js — every keyframe plus each gap's midpoint,
  thinned to 128) goes to `createViewer` as `framePoses`, and `posedVertices`
  adds each sub-part's SUPPORT points (its outermost vertex along 64 fixed
  directions, cached per geometry) in every one of those poses to the exact
  vertices of the pose shown — never every vertex at every pose, which a dense
  model would make too slow. The first pose is then smaller than `fill`, by
  design. A turntable mount ignores it (no animation plays there).
  Since 0.187.0 the file carries `partforgeParams` (encoder 6) and
  `mountPreview({ part })` runs Pose mode on it: `preview-pose.js` (pure; never
  imports `collide/world.js`) is the placer — `place(p, d) · base⁻¹` over the
  file's meshes, the pose ladder's rung 1 with the file as the delivery — and
  `previewHandles` decides which handles are place-only against the file
  (`handlesShownInView` ∩ the baker's identity test over
  `PREVIEW_HANDLE_SAMPLES`; mount-preview steps it one handle per idle slice,
  `previewHandlesStepper`); `measure()` reports it as `previewHandles` only when
  asked (`previewHandles: true`, which the CLI's measure verb passes — the inspect
  path never pays for it). Since 0.202.0 a version 7 file's tied cage body may be
  re-posed too (`preview-cage.js`): the plan is rebuilt from the probe's snapshot at the
  file params (in the cage's frame; `ties.pose` moves each deform into the decoded
  frame), checked once in idle time with `tiesAgree(…, { tolerance, quantized: true })`
  (tolerance from the decoder's `ties.step`), and `previewHandlesStepper`'s `cageKeys`
  accepts a handle whose samples keep that body trusted, cagePosable, of the file's key
  and shapeHash. A pose the deform cannot draw is invalid (no exact build follows), so
  the guard stops the handle; the release leaves the last pose drawn. A part whose
  `collisions` keep pieces solid in Pose mode gets no re-posed cage body
  (`collisionsCoverCages`): the collision index holds the file's meshes. The cage-base
  entry rule here is `oneCagePosableEntry` (skin/cage-deform.js): the editor's
  `cagePosableEntry` held to one cage, since the file stores no ties for a body of
  several. `measure()` learns the keys by meshing each one-cage cagePosable canonical build with `ties: true`
  (`previewTieKeys`), so its answer is for a file this version writes. While a baked animation plays, `getParams()` follows the
  player (the live params under its values); a press pauses it and writes them.
  Since 0.194.0 the file may bake ANY animation of its view, not only the autoplay
  one: `samplePreviewAnimation`'s `animation` option names it (undefined keeps the
  autoplay one; an unknown name is null), and `mountPreview` follows the decoded
  file's animation by NAME among the view's declared animations — it warns and
  stays a still for params only when the view no longer declares that name.
  `listViewAnimations(part)` (`view-catalog.js`, main entry and partforge/oracle) is
  the catalog a host caches per (view, animation) from: every view and its
  animations in declaration order plus `resolveDefaultView`'s answer.
  `handle.capture({ width, height, type, quality })` renders the preview's current
  frame offscreen through `viewer.captureCurrent`, whose `width`/`height` pair
  crops the live framing to cover (`coverRenderFrame`, capture-frame.js — the same
  viewOffset mechanism as the recentred crop) and whose `type` picks the data
  URL's format. `runtime.exportPreview()` still bakes only the autoplay animation.
- **`src/framework/morph/`** (`partforge/morph`, `partforge/morph/worker`; spec
  `docs/superpowers/specs/2026-12-26-forging-animation-design.md`) - the waiting
  animation: a ball of goo that grows into preview GLBs and at the end into the live
  model. It has a canvas and a renderer of its own and never touches the viewer; the one
  thing they share is `runtime.getMorphTarget()`, a read-only snapshot (the visible
  posed meshes, CAD colours and finish, camera matrices) that `become()` takes. Call it `morph` in
  names, never `goo`: `goo` is an organic helper (`partforge/organic`). `controller.js`
  (no three.js, no DOM) decides what is drawn and when, `timeline.js` the phases,
  `scene.js` draws, `camera.js` holds the poses, `look.js` the person's own view (drag, pinch, wheel, until an
  ending begins), and `prepare.js` with `grid.js` and
  `field.js` runs in the worker (no three.js there either). `nets.js` turns a field into
  the goo's triangles on every frame. The sizes, times and limits are in `constants.js`; a
  number that only one step uses is at the top of that step's file. `morph.html` is the
  dev-only demo (its previews are in `test/fixtures/morph/`); `npm run check:morph`
  holds the last goo frame to the viewer's silhouette within 1 px in real Chromium, and
  `node scripts/bench-morph.mjs <glb…>` times it.
- **`src/framework/sheet/`** + **`src/framework/process/`** - sheet parts
  (laser-cut flat stock). `sheet/constants.js` (the vocabulary, importing
  nothing) and `sheet/pose.js` (SheetPose frames: `poseSteps`, `sheetToWorld`,
  `worldToSheet`; imports only `constants.js`) are pure, because lint and the
  oracle read them; `sheet/joinery.js` is the joinery library (`fingers`, `tabs`, `tSlots`,
  `sheetPanel`, `matchingSlots`, `fingerBox`, `printedTab`, `sheetHole`);
  `sheet/resolve.js` resolves a declaration into shapes and builds the preview;
  `sheet/part.js` is `sheetPart()`; `process/registry.js` lists the
  manufacturing processes (laser is #1, `process/laser/descriptor.js`, plain
  data). Printing is registered there too, as its OWN list: `PROCESSES` stays the
  sheet list (exporters, kit destinations, `SHEET_METRICS` and `sheetPart()`'s process
  check all read it), and `PRINT_PROCESSES` holds `process/fdm/descriptor.js` (profiles
  `fdm-pla`, `fdm-petg`) and `process/resin/descriptor.js` (`resin`) — import-free data
  carrying the DFM profiles `oracle/dfm-profiles.js` re-exports as `PROFILES`, the
  `costs` table (cost id → metric: fdm's `supports` → `overhangArea`, `footprint` →
  `footprintPct`; resin none) and `docId: "printed-parts"`. `printProcessFor(spec)`
  resolves a profile id or an inline `{ base }` to its process. Never add `fdm` or
  `resin` to `PROCESSES`: a sheet part would then accept a print process. All public names are re-exported from `partforge/geometry`; none is a
  kernel op. Three rules hold it together. A sheet sub-part is recognized ONLY
  by its plain-data `sp.sheet` (`isSheetPart`) — never `instanceof`, a
  module-scoped `Symbol()` or a `WeakMap`, because partforge-cloud's part worker
  holds two instances of this code. The generated build calls Shape2D/Solid
  METHODS only — no `isEmpty`/`area`/`boundingBox`/`toContours` and no branching
  on geometry — so the pose probe keeps trusting every sheet part (an empty mark
  is dropped by matching the kernel's error text, `EMPTY_MARK_RE`). And
  `resolve.js`/`pose.js`/`constants.js`/the registry stay paper-free, since the
  oracle imports them (`oracle/measure.js`, `oracle/verify.js`). Spec: partforge-cloud
  `docs/superpowers/specs/2026-09-28-sheet-parts-laser-kit-design.md`.

  Routed parts (`routedPart`, process `cnc-router`, 0.150.0): a second process module
  under `src/framework/process/cnc-router/`; its resolver is `sheet/routed-resolve.js`
  (the descriptor may import nothing but constants and finding.js); a Drawing layer may
  carry its own DXF `name`/`color`/`svgColor`, which `dxf.js`/`svg.js` honour and
  `include` lists never select; the kit never splits a routed piece's marks. Tests:
  `test/routed-*.test.js`.
- **`src/parts/`** - one file per part, default-exporting a `PartDefinition`.
- **`src/framework/ingest/`** - the asset-ingest machinery behind both the panel's
  drop targets and the `partforge ingest` CLI verb. `sniff.js` classifies bytes by
  magic number (never a filename or claimed MIME type); `registry.js` is the one
  table answering "what does this file become" (`ASSET_KINDS`, `rowFor`,
  `classify`, `convertFor` - it does NOT route to part fields, that's still the
  declaration-function pattern below); `svg-ingest.js` is the SVG half of
  `k.vector2d` (SVG text in, `partforge-vector` JSON out — the same format
  `k.vector2d` reads and a part author can write by hand, `docs/VECTOR-FORMAT.md`);
  `image-ingest.js` re-encodes any browser-decodable raster to PNG through a
  `<canvas>` (`imageToPng`); `node-dom.js` installs a headless happy-dom (an
  OPTIONAL peer dependency, dynamically imported) so the CLI can run the SVG
  converter without a browser — raster conversion has no such headless path,
  since happy-dom has no canvas backend. All of it is DOM-dependent except
  `sniff.js`/`registry.js` themselves, deliberately outside the worker graph and
  never imported from it (`test/worker-layering.test.js` proves it). Published as
  `partforge/ingest` (`src/ingest.js`: `ingestSvg`, `imageToPng`), never
  re-exported from the main entry or `partforge/geometry`. The panel-facing half —
  `src/framework/panel/widgets/file-drop.js`'s shared drop/paste/picker widget
  behind `type: "image"`/`"vector"`/`"font"`, and the `onAssetUpload` mount
  option — is documented in `docs/AUTHORING-PARTS.md`'s "Getting files into a
  part".
- **`src/framework/trace/`** + **`bin/trace-cli.js`** - the image tracer (spec
  `docs/superpowers/specs/2026-12-09-image-trace-design.md`; guide "Tracing a photo into
  colour regions"). `traceImage(pixels, recipe)` (`index.js`) reduces an image to a few
  chosen colours and returns a `partforge-vector` document with one shape per colour and
  a `silhouette` shape (all of them as one). The steps are one file each: `lab.js`
  (colour space, scaling), `subject.js` (the subject mask; `refineSubject` removes the
  ground a rough outline lets in - a mixture model on colour and sharpness, seeded by
  which kinds of pixel live at the outline's edge), `palette.js`, `label-map.js` (the
  COLOUR MAP: nearest colour a pixel, then `cleanLabels` so nothing is narrower than the
  smallest feature), `edits.js` (edits on the colour map, by place), `outline.js`,
  `recipe.js`, `preview.js`. The promise is that colours TILE: `outline.js` cuts the
  boundaries between pixels into chains at the points where three regions meet,
  simplifies each chain ONCE, and builds every ring (each colour's and the silhouette's)
  from those chains, so two colours hold the same points along their shared edge.
  `test/trace-tiling.test.js` is the contract, on extruded Manifold solids: partforge's
  2-D booleans (paper.js) are not exact on shapes that share whole edges, which is also
  why a part takes its base from `{ shape: "silhouette" }` and never from a union of the
  colours. The recipe (`<base>.trace.json`) is the source of truth; the vector file and
  preview are made from it, and an edit is a recipe entry replayed on every run. The
  whole folder is pure: no DOM, no `node:`, no clock, no `Math.random`, no `Math.hypot`,
  so the same pixels and recipe give the same bytes (`test/trace-entry.test.js`). It is
  published as `partforge/trace` and stays OUT of the worker graph
  (`test/worker-layering.test.js`): a build reads the traced file, it never traces. PNG
  decoding and files are `bin/trace-cli.js`'s (the `trace` and `trace-edit` verbs).
  `scripts/make-trace-fixtures.mjs` draws the test images (outputs committed).
- **Numeric data** (`data: { name: source }`, `k.data(name)`; spec
  `docs/superpowers/specs/2026-12-24-data-assets-design.md`). `src/framework/data.js` is
  the family's resolver on `asset-resolve.js` (`resolveData`, `ensureData`, and
  `setDataSources`, the one filter for unset sources; a function-form `data` is refused).
  `geometry/data-format.js` (`parseDataFile`, on `partforge/geometry`) reads a safetensors
  subset, pure and importing the error type alone, and refuses the rest with code
  `BAD_DATA_FILE`. `geometry/data-store.js` is the store behind the op on both backends:
  every read copies, since the registered arrays are shared with the resolver's cache.
  `jobs.js` prunes the store on every job, for a part with no `data` too. A dry run has
  no files, so `k.data` refuses in BOTH geometry-free kernels, `geometry/probe.js` and
  `pose-probe-core.js`, with code `DATA_IN_DRY_RUN`, and each records the refusal
  (`dataRefused`) before it throws, so a build that swallows it is still untrusted. A new
  dry-run caller must treat a refused build as unknown: rebuild it, and never take its
  reads, ops or throw as the real build's. Recognise the refusal by `dataRefused` or
  `.code`, never `instanceof`. Both kernels accept an optional `data` map, but no caller
  in `src/` or `bin/` passes one, and none may start alone: the realms would disagree
  about which builds are trusted. `backend-select.js` treats a refused sub-part as organic
  and not exact (meshed for STEP), except under `meta.backend: "occt"`. Fixture:
  `test/fixtures/data-cage-part.js`.
- **Stroked profiles and the 2-D gap** (`src/framework/geometry/`). `pathProfile`'s
  `smoothTo`/`spiralTo`/`stroke` live in `polygon.js`; `stroke()` returns ONE finished
  region `{ outer, holes }`, never stroke data. Behind it: `stroke-outline.js` (a
  constant width, offset by `contour-offset.js`), `stroke-taper.js` (a width easing
  between `[t, width]` stops, fitted as cubics within `OFFSET_TOL`) and `stroke-join.js`,
  the caps, corner joins and ring resolver (`resolveStrokeRing`) both share (neither
  imports the other). `contour-distance.js`
  is `Shape2D.distanceTo`'s boundary distance on the stored curves (closed-form for lines
  and arcs, subdivision for cubics), a paper-free leaf; the overlap test before it is an
  ordinary `intersect`. `helper-points.js` is a
  no-import leaf: the `Symbol.for` mark partforge's point helpers (and the profile
  transforms, on a marked input) put on the arrays they return, so lint's
  `sampled-curve-profile` note skips them. The mark is a `Symbol.for` OWN property of
  the array, never a module-scoped `Symbol()`, `WeakSet` or other module state:
  partforge-cloud's worker holds two instances of this code, and a mark made by one must
  read in the other.
- **Flat patterns** (`src/framework/geometry/flat-patterns.js`): `scatterPoints` and
  `voronoiHoles`, pure and exported from `partforge/geometry`. Randomness is
  `latticeHash(cell, seed)`, so a point depends on nothing but its cell and the seed;
  changing that hash or the jitter reshuffles every part already published. A hole is its
  cell eroded by `rib/2 + round`, clipped to the outline inset by `rim + round`, then grown
  back by `round`, so widths hold by construction; only pieces of ONE cell, pinched by a
  notch or a screw hole, need the explicit gap test. `test/flat-patterns.test.js` measures
  the finished curves.
- **`src/framework/oracle/`** - the geometric oracle: `measure.js`, `verify.js`,
  `build.js`, `gaps.js`, `min-wall.js`, `overhang.js`, `bed-contact.js` (bed contact, and
  the posed `base` extent and `lowestAt` that `measure.js` turns into `footprintPct`), `bvh.js`, `mesh.js`, `assert-dsl.js`,
  `dfm-profiles.js`, `cases.js`, `profile-sheets.js` and `profile-draw/` (the profile
  drawings, below). Despite reading like test code this is shared
  runtime: the browser worker runs it for the `inspect` job, and `lint` reads its
  DFM profiles and assertion grammar. It is therefore DOM-free, `three`-free and
  `node:`-free, same as the rest of the worker graph
  (`test/worker-layering.test.js` enforces that). The worker loads it LAZILY, per
  job family (`jobs.js`'s dynamic imports — the generate/export hot path touches
  none of it); the same test's eager-closure guard enforces that too.
  The SEMANTIC MESH ORACLE (imported-mesh -> feature report) is NOT in this repo
  and this repo has no verb, job or import for it: it is a separate closed
  package that peer-depends on this one (it consumes `partforge/oracle`'s mesh
  helpers and parsers) and ships its own CLI. A host that installs it registers
  its worker job through the generic seam `runWorker(part, { jobs })` (jobs.js's
  HOST JOBS comment). Never add anything oracle-shaped here — no package name, no
  message types, no error codes: apps without it must keep building.
- **Profile probes in the oracle.** `verify.expect._probes` gates a declared probe's
  value (`oracle/verify.js`'s `probeChecks`; paths resolve through
  `verify-metrics.js`'s `resolveProbePath`, shared with lint): rows have `scope: "probe"`,
  and verify's per-case re-measures run only the probes a gate reads. With
  `measure(…, { profileSheets: true })`, `oracle/profile-sheets.js` keeps the flat shapes a
  probe returned (a `Shape2D`, or an object holding some) as plain drawing data — two
  sheets, six shapes each, pair measurements on a 1.5 s budget — and
  `oracle/profile-draw/` (`index.js` the layout; `raster.js`, `font.js` and `png.js` a
  small rasterizer, bitmap text and PNG encoder; all DOM-free and paper-free) draws them as PNG data
  URLs: `drawProfileSheets` on `partforge/oracle`, and the `inspect` job's
  `profileDrawings: true`, which loads it lazily and never ships the raw sheets — it
  returns `report.measure.profileDrawings: [{ probe, image }]` beside
  `profileDrawingsSkipped` (the probes past the two-sheet cap, all-empty, unreadable, or
  with bounds that are not finite). The drawer's grid and loops are bounded by the image,
  never by the coordinates.
  A sheet names the shapes it left out (empty, or past the sixth) in `dropped` and the
  pairs the budget or the per-pair work cap (`MAX_SHEET_PAIR_WORK`, 4 million segment pairs)
  left unmeasured in `unmeasured`; the drawing captions both. This host
  wiring is deliberately NOT in docs/AUTHORING-PARTS.md, which is agent-facing: the guide
  says only what a part author sees. A view
  with neither a profile probe nor a `_probes` gate reports byte-identically
  (`test/verify-golden.test.js`).
- **Sheet parts in the oracle.** `measure()` stamps every sub-part row with
  `sheet` — the process's 2-D facts for a `sheetPart()` sub-part (recognised by the
  plain-data `sp.sheet` alone, `isSheetPart`, on both sides), else `null` — and, in a
  view holding a sheet part whose profile has a bed, each printed row with `printBbox`
  (its export-pose size; `printBboxError` when that pose throws). `verify()` changes
  ONLY for such a view: the profile's bed fits each printed sub-part in its print pose
  instead of the assembled view, min wall and overhang skip sheets (declared on one,
  they skip — declared, never evaluated), and the
  process's checks (`sheetBridge`, `sheetGap`, `sheetMarks`, `sheetPieces`,
  `sheetSolidMatch`) are *volunteered* — warnings that never count toward
  `declared`/`evaluated`, so they never set `verify.ok`. The 2-D checks share
  `SHEET_CHECK_BUDGET_MS` per `measure()` call, charged for 2-D work alone; the laser
  descriptor runs each width search on the profile with its circular cubics read as arcs
  (`recoverArcs`, handed over by `resolveSheet`) and every cubic the search could carry
  into the offset engine's slow band as lines, less the holes that cannot take part in
  it; reads a web or slot narrower than its boolean's 0.01 mm margin off the boundary
  itself; and prices every step (a test, the boolean it runs unless it handed back the
  searched shape's own rings, that boundary pass) before it starts, starting none that
  will not fit — so a profile too complex to read is not started. The prices are fitted
  on a desktop: over the calibration corpus read under the budget every step costs about
  its price (0.95–1.04 across runs) and the largest runs 0.9 s (a search's setup is priced for the probes
  its facing-line count makes, superlinear on dense short lines — per line alone it ran
  6.6× on a dense grille); the meter learns a slower device's pace from the steps it has
  run — so the checks end inside their budget plus at most one step's overrun, and a
  device slower than the pace learned so far overruns that step by its own slowness. With
  NO deadline (the bench's 2-D column) every test starts, however long: a line-heavy test
  runs up to 1.8× its price there, and a reading can take tens of seconds. `recoverArcs`
  runs before the first priced step and is unpriced: cheap on real outlines (4,000 cubics
  in 10–35 ms — growth is closer to n^1.6 than linear on a smooth traced blob), still
  superlinear on some rings of thousands of cubics built to
  keep its search long (up to 0.8 s at 4,000). A sheet the budget stops is one
  `sheetChecks` warning; a DECLARED check the engine could not read is unevaluated too.
  Most tests run the budget on a stopped clock (`measure(…, { now: () => 0 })`); the
  timing pins run it on main-thread CPU time and hold each step to 3× its price and to
  ABSOLUTE CPU caps (1–1.5 s a step, 2 s a reading) — never to a pace taken from the
  steps they judge, which let a lone overrun set its own allowance. Those caps are the
  calibration desktop's: `test/helpers/cpu-pace.js`'s `cpuMs` is CPU time divided by a
  PACE measured once per file on a fixed plate of lines and arcs (1 there, clamped at 6,
  forced by `PF_CPU_PACE`), and the meter runs on that clock too, so a slower CI runner
  reads what the desktop reads. A view with no sheet
  part verifies byte-identically — `test/verify-golden.test.js` pins it; re-record only
  for a deliberate verdict change (`PARTFORGE_RECORD_VERIFY_GOLDEN=1 npx vitest run
  test/verify-golden.test.js`). Timings: `docs/research/sheet-inspect-timing.md`.
- **Printed parts in the oracle.** A print check is in one of three tiers, set by its
  registry entry's `kind` in `verify-metrics.js`, never by the oracle's confidence: a
  GATE (`kind: "gate"` — bed fit, `bedContactPct`) fails `ok`; a COST (`kind: "cost"`
  plus a `costId` — `overhangArea` → `supports`, `footprintPct` → `footprint`) gets
  status `"cost"`, lands in `verify().costs` (never `warnings`), counts toward
  `declared`/`evaluated` and never moves `ok`; an advisory (`kind: "warn"` — `minWall`,
  `wall`) is a warning as before. The process arms its checks by itself
  (`dfm-profiles.js`): `overhangAngleFor` reads the profile's `overhang` alone,
  `bedContactFor` the profile's `bedContact` (or `orientation: "print"` with NO profile),
  `footprintFor` the profile's `footprint`; an authored expectation of the metric arms
  each under any profile. `orientation: "print"` arms neither cost. `verify.accept`
  (cost ids, validated by lint's `verify-unknown-accept` against the process's `costs`)
  stamps `accepted: true` on each matching cost and changes nothing else — the reading
  stays in `costs`; `{ base, overhang: null }` is the off switch. `PRINT_ONLY` keeps every
  print metric off sheet parts. A FLEXING MEMBER (`verify.flex`, read by
  `oracle/flex-root.js` on the triangles carrying its feature label) adds three: `flexRoot`
  (a gate armed by `verify.flex` alone — its root fillet radius, read by a ray lifted a
  little off the member's face into the air, against the profile's `rootFillet` share of
  its thickness), `flexStrain` (an advisory from a declared `deflection` — 1.5·t·y/L², a
  straight cantilever, against the profile's `strain`) and `flexTilt` (the `standing`
  cost, armed by an FDM profile's `flexTilt` alone — the way the member runs from its root, never its width, off the bed
  in the print pose). measure() reads geometry only (`flexRoots` per printed sub-part,
  stamped `measuredFlex` by label group, in the memo key); verify stamps each member's
  `required`, `deflection` and `strain` before `check()`, and the registry's worst-member
  pickers read those stamps. A change to a tier or to what arms a check moves
  verdicts, so re-record `test/verify-golden.test.js` in the same commit
  (`PARTFORGE_RECORD_VERIFY_GOLDEN=1`) and read the diff. Docs: `docs/AUTHORING-PARTS.md`
  "Printed parts", the twin of "Sheet parts" and "Routed parts".
- **Change tracking in the oracle** (`src/framework/oracle/changes.js`,
  `createChangeTracker`). An `inspect` job that passes a non-empty `changesKey`
  gets back `report.changes` (and/or `report.changesSkipped`) describing what
  moved since the previous inspect under that same key; an inspect with no key —
  or with non-default `params`, a different geometry that must never become or be
  diffed against the baseline — gets exactly the old report, nothing added. The
  tracker lives for the worker's lifetime (one baseline per key, not per job), so
  it is **per worker and best-effort**: a new tab, a retired worker, a fresh key,
  or a `view` switch simply has no baseline yet (`changes` is absent, not an
  error). `changes` is either `{ unchanged: true, subparts: [], unchangedSubparts
  }` or `{ subparts: [...], unchangedSubparts }`, where each entry is
  `{ name, verdict }` — `new` / `deleted` / `moved` (+ `moved: [dx,dy,dz]`, the bounding-box centre's
  offset, and `rotated: true` when the placement's orientation changed too — a
  rotation about the centre reads as `moved` ≈ 0 without it) /
  `added` / `removed` / `reshaped` (+ `volumeDeltaMm3`, and for the latter three,
  `addedMm3`/`removedMm3` plus up to 3 largest `regions` from a mesh boolean
  diff) — each optionally carrying `changedOps`, the named root operations behind
  a changed hash when the op graph covers it. `changesSkipped` names why some
  sub-parts stopped short of a full region diff (`"timeout"`, a mesh-diff
  `reason` like `"too-large"`/`"not-watertight"`) — the verdicts already computed
  still ship. The diffs share a deadline counted from the inspect's START
  (`REPORT_SHARE_MS`, 6 s of partforge-cloud's 8 s whole-report timeout), and a
  sub-part over half of `maxTriangles` is never re-meshed for a diff — it gets the
  volume-delta `reshaped` verdict plus `changesSkipped: "too-large"`. **What's memoized, and what never is**: a sub-part whose final hash
  did not change reuses its previous `measure()` facts and pairwise gap distances
  (via `measure`'s `memo` option, fed `changeTracker.memo`) instead of
  recomputing them — every *changed* sub-part, and anything outside `measure`
  (verify, match scoring), is computed fresh every time. The hash covers only the
  display geometry, so the memo key in `measure.js` must name every OTHER input a
  sub-part's facts read (min-wall budget and band, overhang angle, `exportable`,
  the display→print matrix the overhang reading poses the mesh by); a fact that
  reads anything else — a sheet view, a `reference` sub-part — is never memoized.
  `test/measure-memo.test.js` holds reuse equal to recompute across each input.
- **Slider ranges in the oracle** (`src/framework/oracle/ranges.js`, `rangePoses` and
  `sweepRanges`; the CLI's `measure --ranges`). Builds one view at a list of poses and lists
  each that throws or warns that a body passes through itself. The order: the defaults; each
  ranged control at its min and max; up to `ends` poses each with two, three and four controls
  at an end; all min, all max; then `random` poses. The `ends` poses have a generator of their
  own, so asking for them never changes the random ones. Each pose has a `stratum`, and
  `strata` counts built and clean poses per stratum. `reduce` builds a few failed poses that
  change 2 to 8 controls again, one control at a time back at its default, for `needs`; poses
  with no end that failed alone go first.
  A `deadline` stops between two builds and sets `stopped: "timeout"`; `built` is then less
  than `poses` when it cut the sweep, not the reduction. The function defaults are `ends: 0`
  and `reduce: 0`; the CLI and the job use 12 and 3. The CLI sets no deadline.
  A host reaches it through the `ranges` worker job:
  `{ type: "ranges", jobId, view?, random?, seed?, ends?, budgetMs? }` is answered with
  `{ type: "ranges-report", jobId, view, poses, built, failed, faces, strata, stopped? }`. It
  is not part of `inspect`, because it takes far longer than a report may. `jobs.js` loads it
  lazily. The budget is `RANGES_BUDGET_MS` (45 s), held to 1 to 120 s, and `random` and `ends`
  are capped at `RANGES_COUNT_MAX` (1000), since the whole list is made before the first
  build. A report with `stopped: "timeout"` is not finished: the poses that were not built are
  unknown, and a failed pose may be without the `needs` it would have had. The budget runs
  from the job's start: a rerun after a core load does not get a new one. The job resolves its
  assets (fonts, images, vectors, data) from the part's DEFAULTS, never from `msg.params`, and
  a `derive` that throws at the defaults is a failed pose, not the job's error; a pose whose
  params would declare another asset still builds with the defaults' assets. **Reroute codes and traps leave the
  sweep** (`rethrow`): a pose that needs the other kernel or an unprimed import is answered
  with `needs-occt` / `needs-import-mesh`, as an `inspect` job is; a missing core or mesh
  field is loaded and the job runs again (the same code a second time is the job's `error`); a WebAssembly trap is answered with `error`, since
  the kernel is corrupt and every later pose would fail falsely. The job never lists any of
  these as a failed pose. The CLI also stops at a trap (`measure failed: …`, non-zero exit),
  but it lists a pose that needs the other kernel or an unprimed import. The job is not in
  docs/AUTHORING-PARTS.md, which says only what a part author sees. Tests:
  `test/oracle-ranges.test.js`, `test/jobs-ranges.test.js`.
- **The photo fit** (`part.fit`; the CLI's `measure --fit`): the slider values, and a camera
  for each photo, that put a part's named points nearest to where they are on photos. Four
  modules. `src/framework/solve/lm.js` (`solveLM`) is a bounded, robust least-squares solver
  for many residuals and few unknowns, the opposite shape to `solve/dls.js`; pure, it imports
  nothing. `src/framework/fit/declaration.js` (`readFit`) is the ONE reader of the `fit`
  block, shared by lint's `fit-bad-declaration` and the fit, so both refuse the same block in
  the same words; it imports the panel's schema walk alone and must stay a leaf, since lint is
  in the worker's eager closure. `src/framework/solve/camera-pose.js` holds a photo's camera
  as numbers: `firstCamera` (the closed-form first guess), the projection and its derivatives
  (the fit's problem is built from them, so reordering their arithmetic moves its answers) and
  `cameraProblem` (the camera alone, for `solveLM`, at any focal length `f`); it imports only `solve/eigen3.js`, which `oracle/flex-root.js` shares.
  `src/framework/oracle/fit.js` (`fitPhotos`, on
  `partforge/oracle`) builds nothing, changes nothing and never throws: it answers
  `{ error }`, or lists a photo with `skipped`. All four are DOM-free, three-free and
  `node:`-free. A host reaches it through the `fit` worker job:
  `{ type: "fit", jobId, photos, params?, budgetMs? }` is answered with
  `{ type: "fit-report", jobId, values, photos, rmsPx, iterations, stopped? }` or
  `{ type: "fit-report", jobId, error }`, also for a message with no `photos` list. `jobs.js`
  loads it lazily, so neither it nor the solver is in worker boot
  (`test/worker-layering.test.js`). `fitPhotos` refuses more than
  `FIT_MAX_PHOTOS` (16) photos with `{ error }` and obeys a `deadline` with no cap; the JOB
  holds the budget to 0 to `FIT_BUDGET_MAX_MS` (60 s, default `FIT_BUDGET_MS`, 20 s) from the
  job's start, file loading included. `points` reads files through `kernel.data`, which the
  job's prologue has filled. The code knows no subject: which points, and who finds them on a
  photo, belong to the part and the host. Tests: `test/solve-lm.test.js`,
  `test/fit-golden.test.js`, `test/fit-declaration.test.js`, `test/oracle-fit.test.js`, `test/lint-fit.test.js`,
  `test/jobs-fit.test.js`, `test/fit-cli.test.js`, `test/fit-docs.test.js`.
- **A photo's camera** (`part.photos`; `runtime.photoView`): the part drawn from where a photo
  was taken, for a host to lay over the photo, which partforge never sees.
  `geometry/photo-camera.js` is the camera as plain numbers (`validCamera`, `projectPoint`,
  `photoRay`), import-free; `photos.js` is the ONE reader of the `photos` block, shared by lint's
  `photo-bad-declaration` and the renderer. `oracle/solve-camera.js` (`solveCamera`) finds the
  camera from pairs of spots and refuses rather than guess between two that fit;
  `oracle/photo-view.js` (`photoView`) builds the view at the part's DEFAULTS, solves or reads the
  camera, and draws with the CPU renderer. It throws only what the job loop acts on
  (`job-errors.js`). The `photo-view` worker job is that function, loaded lazily;
  `photo-view-request.js` is the main thread's side, off the regen loop, on ids
  `photo-<b>-<n>`. Tests: `test/photo-*.test.js`, `test/solve-camera.test.js`,
  `test/lint-photos.test.js`, `test/jobs-photo-view.test.js`.
- **`src/framework/export/`** - the cut & print kit's writers, process-agnostic.
  `formats.js` is IMPORT-FREE: `EXPORT_FORMATS`, the kit's option contract
  (`validateKitOptions`, `resolveStock`, `KIT_DEFAULTS`, `KIT_LIMITS`) and
  `KIT_OPTIONS_ERROR`, the `cut kit options:` prefix partforge-cloud routes to
  "Back to options" — every error an export option causes must start with it.
  `drawing.js` holds the Drawing IR's services: `refitRing` (`recoverArcs`, then a
  conservative line-run refit — ≥ 8 vertices on one circle, every step turning ≤ 15°
  — so a `circlePolygon` and chorded corners cut as arcs while hexagons and stars stay
  polygons) and `applyKerf` (`+kerf/2` on the cut layer only, refusing by name any
  kerf that closes a slot, joins pieces or loses an arc). `svg.js` (mm-sized, y
  flipped in the coordinates, every path fully styled) and `dxf.js` (R12: bulged
  POLYLINEs, CIRCLE for an all-arc ring, cubics flattened to 0.01 mm) are paper-free
  leaves, and `layout.js` packs one stock group onto sheets (deterministic shelves
  over each piece's all-layer box). A process's exporter is
  `process/<id>/export.js`, reached ONLY through `process/exporters.js`'s dynamic
  import: the drawing stage reaches paper, so lint, the oracle and
  `partforge/geometry` must never load it, and the whole stage must stay
  worker-safe (`test/kit-export-guards.test.js`, which also pins the exporter ids
  to `process/registry.js`'s).
- **`src/framework/export/kit/`** - the cut & print kit, built section by section.
  `build.js`'s `buildKit(ctx, request)` checks every requested section's options
  (`options.js`: `validateSectionOptions`, `validateSets`, `sectionOptionSchema`,
  `cutSectionIds()` — the process exporters that have a folder in `SECTION_FOLDERS`)
  and parts before anything builds, then builds each section and appends `readme.js`'s
  README.txt (one cutting block per cut section) and parts.csv, and asserts every entry
  against `entries.js`'s `KIT_KINDS`. A cut section (`cut-section.js`: `laser` under
  `laser/`, `cnc-router` under `cnc/`) draws only parts of its own process, merges
  identical pieces into `-xN` files and lays each stock group out (`layout.js`); the 3D
  section (`model-section.js`) writes `print/<name>.stl` per part, or one
  `print/<forge>.3mf|step`, through `src/framework/export-models.js` — the same functions
  jobs.js's export-stl/step/3mf jobs call, so a kit's model is the plain download's bytes.
  A host reads the kit through the mount handle: `runtime.describeKit()`
  (`kit/describe.js`, main thread, no geometry: each section's parts and options as
  plain data, a part placed by its DECLARED sheet process so one whose stock cannot
  be evaluated is still listed in its cut section) and `runtime.exportKit({ sections,
  sets, onProgress })`, one `export-kit` job (never epoch-guarded). The job's `kit`
  reply goes through `download.js`'s `deliverKit` to the host's `onKit({ entries,
  name })` sink, or with no sink a kit holding one model file and nothing else but the
  README and parts list is saved as that bare model file (README and parts list left out)
  and any other kit zipped as
  `<name>-kit.zip` (models stored, the rest deflated); a delivery that throws rejects the export's Promise. A kit
  with a STEP 3D section runs on OCCT as ONE job. Entries are `{ path, kind, data }`:
  `print/` for 3D files, `laser/` and `cnc/` (each with `sheets/` and `parts/`) for
  cut drawings, `README.txt` and `parts.csv` at the root.
  `export/bundle.js`'s `buildBundle` (`exportParts({ format: "bundle", options })`) is a
  wrapper for one release: it maps the old options onto a section request and zips the
  entries. `jobs.js` reaches the kit through two literal dynamic imports, `loadKit`
  (`export/kit/build.js`, the `export-kit` job) and `loadBundle` (`export/bundle.js`,
  the old `export-bundle` job): `test/worker-layering.test.js` keeps every `export/`
  module and process exporter out of worker boot. On the main thread, `mount.js`
  statically imports `export/kit/describe.js` (with `formats.js`, `readme.js` and
  `kit/options.js` behind it), `download.js` imports `export/kit/entries.js`,
  `export-rows.js` imports `formats.js`, and `src/index.js` re-exports from
  `formats.js`, `kit/entries.js` and `kit/options.js`; none of them builds a kit, and
  `process/exporters.js`'s per-process exporters stay dynamic imports. The kit never loads `./oracle/*`
  (`test/kit-layering.test.js` walks it and runs a real kit with every oracle module
  mocked to throw) — which is why `resolveProfile`, read by the 3MF/STEP bed layout,
  lives in `process/registry.js` — so the README's check lines are worded by
  `checkMessage`, a restatement of `assert-dsl.js` that a test holds equal to it.
- **`src/framework/domains/`** - domain modules (spec
  `docs/superpowers/specs/2026-10-29-domain-modules-design.md`). A **domain** is a
  depth past the core - sheet parts, kinematics, organic parts - as one folder
  `domains/<id>/` with a `manifest.js` (plain data plus functions: id, title, a
  one-line `when` written as a request class, `subpath`, `guide`, `referenceParts`,
  `kernelOps`, `lintRules`, `oracle: { facts, metrics, checks }`, `processes`,
  `workerSafe`) and an `index.js` published as `partforge/<id>`, with
  `types/<id>.d.ts` and `docs/domains/<id>.md`. `registry.js` is the ONE table core
  reads (`DOMAINS`, `validateDomains`, `domainOfOp`): kernel-front attaches domain
  ops before the compound defaults, lint appends domain rules after the core rules,
  `measure()` stamps each domain's facts on every row under its id (and never
  memoizes such a row), `verify-metrics.js` spreads domain metrics (a name collision
  is a LOAD error), the process registry derives domain processes by each
  descriptor's `kind: "sheet" | "print"`, and the authoring guide's `## Domains`
  index is generated from it (`npm run docs:domains`, output committed,
  `test/domain-index.test.js` holds it). Five rules, held by
  `test/domain-layering.test.js`: core never imports a domain folder (only the
  registry does); every folder is registered under its own name; every registered
  domain ships guide, types, subpath and reference parts; a domain entry's closure is
  worker-safe; a domain never imports another domain. A manifest's `lintRules` may
  import `lint/finding.js` and nothing else from lint - `verify-metrics.js` reads the
  registry at module top level, so a rule reaching `rules-verify.js` would hit the
  registry before it exists. `DOMAINS` lists four domains. Kinematics
  (`domains/kinematics/`, `partforge/kinematics`) and mechanisms
  (`domains/mechanisms/`, `partforge/mechanisms`: gear trains, belts, racks and
  crank-sliders as derive-time point sources that also place sub-parts; `capstan`, a rope
  drive, also returns its rope's path as `lineInfo()` and a `report()`) tag no kernel
  op. Wiring (`domains/wiring/`, `partforge/wiring`, 0.248.0) tags none either: `harness()` routes
  electrical cables from port to port in `derive` and is a line source (`lineInfo()`), a point source
  (`handleInfo()`) and a `report()`. `harness.js` checks the declaration and walks each run,
  `fixed.js` is the stretch on one piece (straight legs, an arc a corner), `crossing.js` the one
  table of crossing kinds (`service-loop.js`, `through-bore.js`, `hub-wrap.js`, each a `check` and a `solve`;
  a crossing in a path is plain data) and `joint.js` what they share: the joint's travel, its frame, and
  the cache that holds the automatic lengths and the worst over the range, keyed by the layout and
  never by the angle, so a pose costs one solve. The first derive of a layout searches (tens of ms, up to
  about 0.3 s at ±360°). It imports `lines/`, `geometry/xform.js` and `geometry/errors.js` only. Its two lint
  rules (`lint.js`) find harnesses in `derive`'s output by `harnessInfo()`'s plain data.
  Organic (`domains/organic/`, `partforge/organic`) is registered IN PLACE: it tags
  `implicit`, `implicitFrames`, `subdiv` and `cage`, but the engines stay in
  `geometry/implicit/` and `geometry/subdiv/`, since both backends (and, for implicit,
  the native core) call them and core may not import a domain folder;
  its attaches are only the fallbacks for a kernel without the ops, and its entry
  reaches the grammar's leaf modules alone (no mesher, no native core —
  `test/organic-domain.test.js`). None of the four declares facts, so the registry's other seams are exercised by the test-only
  fixture at `test/fixtures/domain-fixture/`, which seam tests reach by
  `vi.mock`-ing `registry.js` - never by a test-only parameter on a public API.
  `partforge/lint` exports the registry as names only (`DOMAINS`) and
  `domainsOf(sources)`, which tells a host which domain guides to load for an
  existing part from its source alone (a static import of the subpath or a call of a
  tagged op; prose, string literals and dynamic `import()` never count). Sheet, print,
  text, vector, image and import are NOT domains yet; they migrate one design at a
  time.
- **`src/framework/lines/`** - the lines core (spec
  `docs/superpowers/specs/2026-11-20-lines-rope-and-cable-design.md`): flexible lines
  routed over elements, shared by domains because a domain may not import another.
  `taut.js` (`solveTaut`: a rope pulled tight over anchors and drums, open or `closed`,
  closed form for parallel axes and, since 0.225.0, `solveSkew` for any other; lengths, wraps, fleet angles and the sampled centreline)
  and `materials.js` (rope presets, every value sourced in a comment; explicit numbers
  win and an unknown material throws). Pure and worker-safe: it imports `geometry/errors.js`
  and nothing else, never a domain (`test/lines-taut.test.js`). Its callers are
  `domains/mechanisms/capstan.js` (parallel axes only) and `line.js` (`line()`, published as
  `partforge/lines` from `src/lines.js`: a core entry, not a domain; it imports only `taut.js`,
  `materials.js` and `geometry/errors.js`). A line is recognised by plain data,
  `lineInfo().kind === "partforge.lines"`. Phase 2 reads it: `read.js` (`normalizeLines`,
  `linesInView`, `readLine`; pure, imports only the error type) reads a part's top-level
  `lines` block (`{ <name>: { on, line?, views? } }`, `on` a derive key), and
  `oracle/lines.js` reads each declared line derive-only - at the pose for `measure().lines`
  (the CLI's `lines:` line, `bin/sweep-text.js`'s `lineText`), and at `LINE_SWEEP_SAMPLES` (33)
  values along each sweep, each interior extreme refined, for the row's `lines` (`lengthMin`/
  `lengthMinAt`, `lengthMax`/`lengthMaxAt`, `drift`, `bendMin`; `linesSampled: true`). The
  readings ignore the sweep deadline. Two core `VIEW_METRICS` gate them: `lineDrift` (the
  largest drift; withheld when a line cannot be read along a sweep, and on a quick lap) and
  `lineBend` (the smallest bend ratio; withheld when any line cannot be read). Lint:
  `line-bad-source` (an error) and `line-unswept` (a warning only - an unswept line never
  withholds `verify.ok`), in `lint/rules-lines.js`. Phase 3a (0.225.0) draws a readable line as a tube:
  `tube.js` (`tubeMesh`, `LINE_COLOR`, `LINE_TUBE_SIDES` 12) and `meshes.js` (`lineMeshes`,
  `lineReadings`, `lineDriftBound`; it imports the import-free `oracle/assert-dsl.js` for the
  `lineDrift` bound) are pure and three-free. A line's `display: { color }` is a 0xRRGGBB
  integer, like a sub-part's (lint `line-bad-source`). The live scene is `src/framework/line-scene.js`
  (main thread, three.js, so NOT under `lines/`; `LINE_LIMIT_COLOR`): mount re-meshes every line
  on each param change (slider, pose drag, animation) from the derive it already resolves, hides
  them while a view waits for its builds, shows them in captures and clips them with the cutaway.
  A view with no sub-part still draws its lines. While `mount({ preview })`'s file is on screen
  mount draws the file's own tubes (its meshes sit at the file's params), and solves again when
  the live build lands or a param changes.
  The material is the CAD one in CAD and realistic modes; in cel it is a cel band material on the ink layer. `src/testing/render.js` draws them in
  `partforge render` (they count toward framing and the contact shadow). A pose drag adds
  one readout item per line (length and drift since the press); a line is tinted when its bend
  ratio is under its minimum, or during a drag when its drift passes the view's `lineDrift`
  bound; the tints clear when the drag ends or the hold is released. Phase 3b (0.225.0) puts
  the tube in the cached preview: `exportPreview` writes each line at the file's params as a
  `line:<name>` node (encoder version 8, extras `partforgeLine`), the decoder returns it in
  `lines`, never as a sub-part, and `mountPreview` draws the file's still tube without the part
  and, with it, re-solves every line from derive at its params on each write and each frame of
  the baked animation (the player's `onApply`), with the drag readout and tints. Phase 3c (0.225.0): drums on any axes.
  `solveSkew` (in `taut.js`; the parallel closed form is untouched, bit for bit) solves each
  drum-to-drum span on its own by scanning the angle it leaves the first drum and bisecting
  sign changes (plus dips and nearly-reachable windows), keeps the combination of a pair's
  groove-tangent spans whose WHOLE line is shortest, and is stateless; a `lead` is swept for
  a loop at most `TAUT_MAX_ITER` times. That choice jumps where spans are born or a wrap
  passes a whole turn (the header comment lists the limits), and a `w` is along each drum's own
  axis. `tube.js` spreads a closed loop's holonomy over its rings, so the seam has no twist
  (`seamTwist`). A `lines` entry also takes `clearance` and `allow` (`normalizeLines`);
  `oracle/line-contacts.js` reads the tube against the view's pieces (every in-view sub-part
  with a mesh, `reference` and `exportable: false` included, less `allow`) through
  `collide/world.js`, at the pose (`measure().lines[i].clearance`, `contact`) and at the 33
  sweep samples (`minClearance`, `contacts`, `clearanceSamples`; `runSweeps` runs these
  clearance walks after every row's length readings, on their own `LINE_CLEARANCE_BUDGET_MS`
  with the length budget's end, so they never starve a length reading, and frees the pieces
  kept for them in its `finally`); it is imported only from
  `oracle/measure.js` and `oracle/sweep.js`, never from lint or the worker's eager closure.
  The core `lineContacts` gate counts the (line, piece) pairs in contact (`lineContacts: 0`,
  a bare value: the assertion DSL has no `"==0"`); a `clearanceError` withholds it unless a
  contact is already known. A line with no centreline to draw a tube around is a `clearanceError`
  too, and a sweep that is `skipped: "unreadable"` stamps each line of its row with an error
  (`SWEEP_UNREADABLE`), so the three line gates are withheld. The pose reading is skipped on the quick lap (`gaps: false`: the
  line keeps no `clearance` and no `clearanceError`, and the gate is withheld) and otherwise
  runs on its own `LINE_CLEARANCE_BUDGET_MS` on measure's clock, each piece indexed once per
  call (JS BVHs) and freed on every path; a spent budget is `clearanceError: "timeout"`. The
  budget is checked between samples and between pieces, so one heavy sample can overrun it,
  and a `lineContacts` verdict near the budget can differ with machine load (withheld, never
  wrongly passed). Lint `line-unchecked-contacts` warns when the part declares `verify.sweeps`,
  a line shares a view with a piece it does not `allow`, and no `verify.expect._view.lineContacts`
  (function-form `expect` resolved) gates it. The contact tube is the
  12-flat tube at `contactRadius(d)`, its flats on the rope's surface, so a gap reads at most
  3.5% of the rope's radius too small and never too large. Known limits: the pose reading keeps the nearest
  piece only, a tube wholly inside a piece reads a positive gap, nothing is read between
  samples, a drag does not stop at a line and the viewer draws no contact tint. Still to
  come: phase 5 (out-of-plane slack, bundles, the cut list in the kit). Phase 4 (0.248.0) is `slack.js`
  and the wiring domain. `solveSlack` finds the least-energy shape of a fixed length between two
  clamped ends in a plane (`SLACK_SEGMENTS` 48; Newton on a tridiagonal system, accepted only on
  the right inertia, a second lopsided seed for the bow that stops being a minimum); `slackDistance`
  is the distance between two solutions' headings, which is how a snap-through is told from motion.
  It is stateless and has no "hold the last shape": a pose it cannot settle throws. A slack line
  carries its own `limits` (`{ what, value, limit, unit, ok }`, `what` one of bend, twist, kink, flip and
  `range`: a pose past a crossing's `range`, where nothing was sized or looked for), which `read.js` validates, the sweep
  keeps the worst of, and the core gate `lineLimits` counts by (line, what); a rope's `minBendRatio`
  counts there too, and the gate is withheld when no line in the view has a limit (`hasLimit`). Lint `line-unchecked-limits` asks for that gate and the
  wiring domain's `cable-unread` for the `lines` entry. A malformed limit makes the line unreadable, never silently unlimited.
  `lines.<name>.hidden` keeps a line out of the scene, the preview and the readout, never out of the oracle.
- **`src/framework/solve/`** + **`src/framework/pose/`** - inverse kinematics
  outside the domain (spec `docs/superpowers/specs/2026-10-30-inverse-kinematics-design.md`).
  `solve/dls.js` is the pure damped-least-squares core, shared by the kinematics
  goals solver (`domains/kinematics/goals.js`) and Pose mode (`pose/param-solve.js`).
  `pose/` is Pose mode: drag handles declared in `part.handles` and the parameters
  follow. `param-solve.js` (handle -> param values, reading a limb's plain-data
  `ikInfo()` only - never `instanceof`, the cloud's worker holds two copies) and
  `pose-session.js` (the drag state machine and pins, effects injected) are pure;
  `pose-geom.js` is its pure geometry leaf, `pose-scene.js` the three.js overlay,
  `pose-mode.js` the orchestrator, `pose-collide.js` mount's collision half (idle-time
  indexes over the viewer's delivery-frame meshes, each drag's guard placed by the pose
  ladder's `matricesAt`, the blocked pair's tint; the world module loads lazily, and
  `collide/guard.js`'s settle stops a piece at contact and slides it, `COLLIDE_SLIDE`),
  `pose-controls.js` the viewbar's Release pins
  action, `aim-gizmo.js` the ball-and-rings widget on a goal handle with `aim` and the
  joint rings (`createJointGizmo`: one ring per rotation of a hovered joint whose
  parameter a goal handle's `seed` or an angles handle's `joints` names — a ring drag is
  forward kinematics, `session.jointFrame`; in goal mode param-solve's `jointRingValues`
  also moves the goal onto the turned pose, through the limb's `ikForward` and
  `solve/aim.js`'s `anglesFromAim`, so the next solve keeps it). One gizmo shows at a
  time (pose-mode's `focus`). That widget is built on **`src/framework/gizmo/`**, the cutaway control's handle code
  shared: `gizmo-handles.js` (palette, materials, normal/hovered geometry pairs, the
  hover rule), `gizmo-pick.js` (proxy-vs-centre picking) and `gizmo-rotate.js` (the
  ring drag: plane route, edge-on screen fallback). Change a shared look there and both
  widgets move. Posing has NO toggle: it is live in the normal click mode whenever measure,
  sketch, cutaway and a cached preview are all off (mount's `setSuppressed`); a press on
  a handle claims its click (`takeClick`, the picker's guard) and a hovered dot hides the
  hover tooltip (`claimsHover`). **Generic handles** (spec
  `docs/superpowers/specs/2026-11-02-generic-handles-design.md`): a `part.handles` entry
  is `on` (+ `at`) a point source in `derive` (anything with plain-data `handleInfo()`:
  a posed limb, a mechanisms helper) or a `point(p, d)` function, with `drag` one of
  point / axis / plane / rotary (or goal / angles on a limb) and the `params` it writes.
  `pose/handle-source.js` is the pure source layer (`handleKind`, `locateHandle`,
  `handleAxis` - an axis or rotary drag with no own direction takes the source's
  `axes[<prefix of at>]` - and `handleRecord`, the pseudo-limb Pose mode draws),
  `pose/drag-kinds.js` the pure geometric solvers per kind, `pose/handle-guides.js` the
  guides (square, ring, travel path) drawn while the dot is hovered or dragged. An `axis`
  handle has no dot and no guide: pose-scene draws it as a two-sided arrow along its axis
  (`gizmo/gizmo-handles.js`'s `arrowGeometryPairs`/`arrowMeshes`, the cutaway's arrow with a
  head at each end, `ARROW_UNIT_PX` per unit), and pose-mode picks it through its hit proxy
  (`arrowHitGeometry` via `gizmo-pick.js`), so a press anywhere on it starts the drag.
  A handle shows near its point or over its `showOn` sub-part (near a limb's bones for
  goal / angles), all hidden at rest. Handles are VIEW-SPECIFIC (`pose/handle-views.js`,
  `handlesShownInView`, the one rule mount's `syncPoseVisible`, `oracle/handles.js` and
  lint's `handle-crowded` share): a handle's declared `views` (lint `handle-unknown-view`),
  else relevance AND a drawn source - some in-view sub-part's build or placement reads
  the `d` key its point sits on (a geometry-free probe, cached per view in mount), skipped
  when no view reads it. Relevance alone showed a hand's handles in its print kit at the
  assembly pose: a one-function derive attributes any derived read to every input. A view
  switch calls pose-mode's `viewChanged()` (drops hover, focus, cursor and claim) and hides
  the readout chip. Mount applies the session's effects: it holds
  regen jobs during a drag - except for a cheap part (last build under `LIVE_REBUILD_MS`,
  120 ms), whose stale sub-parts keep rebuilding live as TRANSIENT cycles
  (`cycleTransient`: drawn and un-ghosted, no `onBuild`/status/busy/export change, even
  `progress` is ignored); what they drew goes in the `owed` set, and `isSettled` (current
  and not owed) - not `isCurrent` - gates export, the floor and `refreshView`, so the
  release sends exactly one real build. `oracle/handles.js` (`handlesReport`) lists the
  handles Pose mode would show for `measure().handles` / `report.measure.handles`, which
  the CLI prints; it never fails on a bad handle. Mount also ghosts the
  sub-parts that must rebuild at 0.35 opacity (not on a live-rebuild drag, which keeps them
  solid unless one of its builds runs past `LIVE_REBUILD_MS`), lifts each ghost in the delivery that
  shows its new mesh (playback-stale deliveries included), commits once on release
  (`onParamsCommit`), cancels the drag on a host write or a view switch, and makes
  every effect a no-op once dispose starts (pose mode detaches late, LIFO). Once per mount, the
  first live frame with the part on screen starts the RESTING CUE (pose-mode's `tickCue`: every
  shown handle's dot - an axis handle's arrow - dimmed, `CUE_OPACITY` for `CUE_HOLD_MS`, faded over `CUE_FADE_MS`, drawn by
  pose-scene's `setCue` in its capture-hidden group; on `(hover: none)` it stays until the first
  drag). A released drag fires `onDragEnd` (`pose-session`'s `end()` reports `changed`, `moved`,
  `held` - a pin held it only when the last target, re-solved with no holds, would have
  moved a value). While any handle drags - a generic one, or a limb's dot, joint ring or aim
  ring - pose-mode's `onReadout` feeds `drag-readout.js`,
  which shows its values in the viewbar's readout slot (`viewbar-clear.js`'s
  `createViewbarReadout`, the `.pf-viewbar-readout` pill measure's X/Y/Z parts also use — the
  view cube clears it through `--pf-viewbar-clear`, and on a narrow stage the transport bar
  sits at that clearance + 8px). A limb drag reads its handle's `readout`, else its params (a
  goal's position then aim; handle-guides' `readoutKeys`), a ring only its own parameter, and
  an out-of-reach drag adds "Out of reach" in mm last; the scene draws no text (the miss is
  only the hollow target and dashed line). Both show exactly when pose-geom's `reachMissed`
  says so — a miss past 0.5 mm and 4 px on screen — so a drag lagging the pointer shows neither. On release
  `readout-chip.js` (DOM, attached by mount like `pose-controls.js`) shows a generic
  handle's readout by it for `CHIP_MS` — click to type, written through mount's
  `writeChipValues` (the slider path, one commit; `handle-guides`'s `chipValues` snaps, clamps
  and keeps a wrapped param's turn) — or `PIN_HINT` for `HINT_MS` when a pin held the drag.
  Lint requires `drag` on every handle (`handle-bad-drag`; the runtime still defaults it to
  "point"), `handle-inert` samples each listed param at 0/25/50/75/100% of its range, and
  `handle-crowded` warns past 5 non-`showOn` handles in a view (a `group` counting once).
  `handle-source-unread` warns when a handle with no `views` shows in two or more views and
  no view reads its source: the view rule's source test has stood aside, usually over an
  alias (`on: "indexLimb"`, placements reading `d.poses.index`; feedback #227 in cloud).
  A handle `group` (`pose/handle-groups.js`, pure) shows one member at a time: of the
  members that would show under the pointer, only the one nearest it — by the nearest dot
  or arrow it offers (a limb's knuckles count, not just its tip), else its bones — shows
  and can be pressed (pose-mode's `groupSkip`); the resting cue marks each group's
  first-declared shown handle; lint `handle-bad-group`; `measure().handles` carries `group`.
  An angles drag is bounded by each joint its `joints` map drives (param-solve's
  `jointBounds`: `range / scale`, a ball's cone) as well as by the slider, so it stops at
  the joint's limit instead of sticking past it; a slider parked past its joint keeps its
  value until the solve moves it, and a ball's bend and spread are written scaled onto the
  cone as the limb poses them (joint limits are cached per handle object, assuming a limb's
  ranges do not depend on params); lint `handle-joint-range` warns when a
  slider reaches past its joint. A goal handle's non-follower joints that a driven joint above can move
  (`goalGrabJoints`) are grabs too: `solveGoalPinned({ grab })` turns the seed joints so
  that joint follows the pointer and rewrites the goal at the new tool frame.
  `oracle/drag.js`'s `dragHandle` (`partforge/oracle`; `partforge measure --drag`) plays a
  drag in Node through the same `defaultSolve`, derive only, and reports what it writes.
  **`src/framework/derive-memo.js`** (`withDeriveMemo`) memoizes `resolveDerived` by
  params content inside a scope (a pose drag frame, a pose overlay refresh, mount's
  `onParamChange`), so one frame derives each distinct params once. It relies on
  `derive` being pure and on every reader treating `d` as read-only (readers in a scope
  share one `d`); a derive that writes its params or throws is never stored. Internal:
  not part of `partforge/derive`.
- **`src/framework/collide/`** + **`pose/pose-collide.js`** + **`oracle/sweep.js`** -
  collisions (spec `docs/superpowers/specs/2026-11-02-collisions-design.md`; guide
  "Collisions and sweeps"): a part's `collisions: { clearance, allow, pose }` keeps pieces
  solid in Pose mode, and `verify.sweeps` steps declared motions (a param, a handle's
  params one at a time, a preset/waypoint path, an animation) for contact, reported as
  `measure().sweeps` (the CLI's `sweeps:` line, `CLI_SWEEP_BUDGET_MS` 60 s, overridable by
  `PARTFORGE_SWEEP_BUDGET_MS`, which the verify golden sets to Infinity) and gated by the
  `sweepContacts` view metric. The LEAVES are BVH-free, so lint and the worker's eager
  closure may load them: `pairs.js` (`pairKey`, `CONTACT_EPS`; `oracle/gaps.js` re-exports
  both), `declaration.js` (`normalizeCollisions`), `motion.js` (rigid-matrix helpers),
  `place.js` (a sub-part's `place()` as a matrix, `poseMatrices`) and `sweep-targets.js`
  (what a sweep moves or rebuilds; lint's `rules-collisions.js` and the engine read sweeps
  through it alone), and `motion-coverage.js` (`motion-unswept` and verify's `sweepCoverage`:
  the place-only params that move one exportable piece against another in any view and that
  no declared sweep moves there - only slider/number controls and params a non-goal handle
  writes are candidates, never a goal handle's target or seed or a discrete control; an
  untrusted build is judged by its reads through `untrusted-reads.js`, which the engine's
  `scanMotion` shares; geometry-free, memoized per part+params, a 1000 ms budget,
  `motionBudgetMs`). The BVH side: `world.js` (each sub-part indexed ONCE in its own mesh
  frame, moved by matrix per query; a `null` mat excludes a piece), `guard.js` (the drag
  guard: `settle`, sub-stepped to `SETTLE_STEP_MM` of travel, at most `MAX_SUBSTEPS`, bisecting
  back to contact), `exemptions.js` (the pairs a drag may leave touching: one inside clearance
  at its start, with `snapshot`/`restore` for a walk that gets discarded) and `part-guard.js` (a guard over a part's own params). `pose-collide.js`
  is mount's half: idle-time indexing over the viewer's meshes, a guard per drag, the
  contact tint. `oracle/sweep.js` is the engine: rigid motion by matrix with conservative
  advancement between samples (a screw-motion assumption), a rebuild path on
  `SWEEP_REBUILD_STEPS` (24) steps, `SWEEP_MAX_STEPS` (2000) marking a row `capped`; its time
  comes out of the inspect's `REPORT_SHARE_MS`, after change tracking has finished with it
  (measure's `beforeSweeps` hook). A sweep's `clearance` of 0 (may touch) or below (may press
  in that deep; the allowance is that depth plus `TOUCH_TOL_MM`) runs at `TOUCH_TOL_MM` (0.02, `collide/depth.js`) and reads penetration depth
  along each contact every `DEPTH_STEP_MM` (0.2) of travel, splitting it into blocking and
  `allowed: true` stretches; a contact whose depth the deadline cut is `depthUnread` and
  withholds `sweepContacts` unless another blocks; rows cap at `SWEEP_MAX_CONTACTS` (32).
  `collisions.clearance` still refuses a negative. Verify runs each declared sweep entry in every
  view where it moves something - the verified view, then the others in `part.views` order,
  one shared deadline - skipping a view that poses its moving pieces exactly as one already
  swept (`relativePlacements`); other views' rows carry `view` (the inspect job appends them
  to `measure.sweeps`). Invariants: `place.js` and `sweep-targets.js`
  never reach the BVH (`test/worker-layering.test.js`);
  `settle` is the hard guarantee - whatever the solve returns, a frame never moves a
  blocked pair from clear to inside, and a pair inside at drag start can move out, never
  in; output never depends on the native core (the world builds JS BVHs through the public
  `buildBVH`). Pose mode ships stop-and-slide: `settle` stops at contact, then
  (`COLLIDE_SLIDE`) reads the contacts once and projects the rest of the step off them, onto
  gap >= `SLIDE_SKIN_MM` (0.05) in step-relative units, gradients by finite differences on
  placements alone, and walks it (`SLIDE_ROUNDS` 2; `SLIDE_BISECTIONS` 6 on a sliding
  settle, since a gap check is most of a blocked frame). The settle returns each contact's
  world normal, facing the side that moved more; pose-session keeps them and slides a limb
  drag's target along them before the next solve (`tangentTarget`), dropping a normal once the
  pointer pulls away from it - so the solve aims along the surface, not into it. A pinned drag slides too, but settle's
  `pinDrift` option (pose-session hands it one while pins are set) undoes a slide that moves a
  pinned point past `PIN_SLIDE_MM` (0.5) and re-walks the frame stop-dead, still reporting the
  normals, since the projection does not hold pins. Settle is transactional: an undone slide's
  exemption changes are rolled back first, so the re-walk sees the ones the frame began with. There are no contact rows inside the solver: they were built, gated off by the
  bench, and deleted once a comparison through the session showed settle's slide matching or
  beating them (`docs/research/collisions-structure-review.md`). A drag held at contact reads "Stopped at <piece>" in the live readout (never "Out
  of reach") and on the release chip. A sweep exempts no pair, so a POSITIVE `clearance` must
  sit below every start gap it moves (a pin's) - lint, geometry-free, cannot check it; at
  `clearance: 0` a seated or pinned pair reads as an allowed touch, never a start contact.
- **`src/framework/core/`** + **`native/`** - the native core: C++ ports of the
  hottest per-vertex JS (`creasedNormals` with the fillet-surface evaluators,
  the oracle's BVH + min-wall, and the implicit engine's sample/mesh/cleanup/sharpen/detail
  path), compiled to WebAssembly as TWO builds (generated by
  `scripts/build-core-wasm.mjs`, committed). The BASE build, `core-wasm.js`, holds
  creased normals and the BVH only (scalar); every worker imports it statically, so
  every part's first load downloads it — keep it small (`test/core-wasm.test.js`
  caps it; a native pass only some parts need goes in the full build). The FULL
  build, `core-full-wasm.js`, holds everything, built twice — scalar and
  `-msimd128` (per-lane exact ops only; no `-ffast-math`, no relaxed SIMD),
  `core.js` booting the SIMD one when a v128 probe validates — and `core.js`
  imports it only on demand (`loadFullCore`). One instance lives at a time:
  `core()` boots the full build once its bytes are here and replaces an idle base
  instance with it; the implicit engine takes only a full instance (`fullCore()`),
  and until one exists its JS answers with the same bytes and asks for the load.
  The worker's job loop does better: `jobs.js`'s `handle` runs each job with the full
  build REQUIRED (`core-status.js` `setFullCoreRequired`), so the first `k.implicit`
  call throws `NEEDS_FULL_CORE`, and `handle` loads the build and runs the job again
  (once; a failed load leaves the JS engine). A part with no `k.implicit` never
  downloads it, and nothing probes a build to find out. A new job family that builds
  must let that error reach `handle` (catching it per sub-part would report it as a
  build failure). `bootManifoldKernel` always loads it, and the tests run with it
  loaded (`test/setup/full-core.js`; `test/core-split.test.js` and
  `test/core-split-jobs.test.js` cover the base-only realm). A `k.implicit` `solid`
  leaf needs the mesh field builder (`implicit/mesh-field-build.js`, which imports the
  oracle's BVH). It loads on demand the same way: the first solid leaf throws
  `NEEDS_MESH_FIELD`, and `handle` loads it (`mesh-field-loader.js`) and runs the job
  again. It has no JS fallback, so a host that builds a solid leaf with a kernel of its
  own must await `loadMeshFieldBuilder()` (partforge/oracle, partforge/testing) first,
  or boot with `bootManifoldKernel({ meshFields: true })`. `bootManifoldKernel` does not
  load it by default, and the tests that build solid leaves pass `meshFields: true`.
  `ir.js` and everything else in the worker's eager closure or the kit's closure import
  only `mesh-field-slot.js`, never the loader. Either build is
  instantiated synchronously on first use. `creased-normals.js` dispatches to it
  (well-formed MeshGL only), `implicit/index.js`'s `meshImplicit` runs everything
  after `planLeaves` on one native session (`core/implicit-core.js`'s
  `meshImplicitCore`; a refusal or fault falls back to the JS engine, and
  `test/implicit-speed.test.js` gates its speed on `cpuMs`; a contact node - only ever
  the top of the spec (nested, it is a compile error) - takes the OWNER path: `ip_mesh_owners` →
  `ip_cleanup` → `ip_crease` → `ip_sharpen` → `ip_untangle` → `ip_detail`, each vertex carrying its
  owner piece, `ownerHeld`, `pinned` and `crease` through every stage, so exact gaps and
  crisp creases are cut natively; `native/README.md` "The owner path"), and `cachedBVH` hands out core-backed indexes ONLY
  on paths partforge owns — no Map (meshGaps frees them) or a `coreBVHCache()`
  Map (measure's, freed by measure) — since they live in WebAssembly memory and
  must be freed with `disposeBVHs`; the public `buildBVH` and a caller's own
  `bvhCache` stay JS. A fault inside the module poisons that instance and the
  JS pass answers instead, never a crash; an instance whose memory grew past
  64 MB (`RECYCLE_BYTES`) is recycled once idle, since WebAssembly memory never
  shrinks — that caps what the core holds between builds (Manifold's own
  module, in the same worker, keeps its high-water mark regardless).
  **Output is bit-identical with the core on or off** —
  `test/core-parity.test.js` is the contract and must never be loosened — so
  editing a ported JS pass means editing its C++ in the same PR and rebuilding
  (`test/core-wasm.test.js` fails on stale WebAssembly). The ported passes call
  `hypot3` (`geometry/js-math.js`), never `Math.hypot`, which JavaScriptCore and
  V8 compute differently. `native/README.md` has the floating-point rules.
  `setCoreEnabled(false)` (partforge/oracle, partforge/testing) or
  `globalThis.PARTFORGE_CORE = false` (read on every use) turns it off per realm.
  `test/core-guards.test.js` pins the failure handling. The C++ may hold data
  differently from the JS (flat maps, leaf-ordered BVH, bucketed edge pairing —
  `native/README.md` "Data structures"), never ORDER it differently — which is
  why the BVH build (a binned surface-area heuristic) has no sort in it — and
  `test/core-structures.test.js` holds each structure to the JS, the BVH tree
  itself through `bvh_fingerprint`, on the cases the reference parts never
  reach. Changing the BVH build means changing bvh.js and bvh.cpp together. Measure a
  native change with `npm run bench:core` (`BENCH_BASELINE` for an A/B). Falling back is silent
  to the user but not to the host: `coreStatus()` and `onCoreFallback(listener)`
  (partforge/oracle, and partforge/worker for a host's worker entry — from
  `core/core-status.js`, which carries no WebAssembly) report it once per realm with a fixed reason
  (`CORE_FALLBACK_REASONS`) — never an error message — for host telemetry.
- **Pose drag** (spec `docs/superpowers/specs/2026-10-31-implicit-pose-drag-design.md`).
  `src/framework/skin/` is MAIN-THREAD only: `deform.js` (`frameMotions`, `skinVertices`
  - linear blend of the last exact mesh from a preview `k.implicit`'s per-corner
  bindings), `frames-only.js` (`framesOnlyChange`) and `skin-drag.js` (the drag state,
  the 150 ms pause, `hold()` for captures). `canSkin` needs a trusted probe, skinnable
  on both sides, an equal `shapeHash` (the build hash without implicit frames, assets
  included) and a frames-only change; anything else rebuilds. The call id counts every
  `solid` leaf as the same `"solid"`, so a change of only a leaf's solid passes
  `framesOnlyChange`; the probe's `shapeHash` is what refuses it. Bindings are made by
  `geometry/implicit/bindings.js` per call slot and ride Manifold vertex properties
  (`mesh-bindings.js`); the preview cache key carries the slot only for calls that bind.
  The preview sample cache (`geometry/implicit/sample-cache.js`, native `ip_sample_cached`)
  is preview-only and anchors the grid, so cold == warm bit for bit. The `generate` job
  also posts `meshes-provisional` (the pieces of a union of `k.implicit` bodies, ahead of
  the real union) through the off-contract `kernel._setProvisionalUnions` /
  `_takeProvisionalPieces`; mount never caches it and drops the stage during a drag or
  playback (`provisional: false`). While deformed, edge lines are hidden. `npm run
  bench:pose-drag` times it.
  A body of one to `MAX_TIED_CAGES` (8) `k.subdiv(cage)` results is the second kind of base
  (specs `docs/superpowers/specs/2026-11-22-cage-pose-drag-design.md` and
  `2026-12-27-multi-cage-drag-design.md`): `skin/cage-deform.js`
  re-poses the last exact mesh from the moved cage points through its `ties`
  (`geometry/subdiv/ties.js`, delivered by the canonical preview `generate` job only
  when every vertex is tied, so a plain piece unioned onto the body has none). One cage's
  ties are `{ key, level, tri, w }`; several cages' are `{ cages: [{ key, level }], cage, tri,
  w }`, `cage` a per-vertex index, in Manifold's run order, not the probe's: `makeCageBase`
  matches them by topology key, and by where the vertices lie when two share a key (a match
  it cannot decide makes no base; a cage with no vertices goes last). The probe entry
  must be trusted and `cagePosable` (no creases, the subdiv results themselves or their
  union/cut with plain solids, unposed) with an equal `shapeHash` (the build less the
  cages' points) and the same topology per cage; anything else rebuilds. Before a pose is
  drawn `cagePoseValidity` (the coarse through-itself check, each cage against itself only)
  runs on it. A handle drag checks every move. A slider drag rations the checks, once per move
  for the whole drag: when the smaller of the last two checked moves' costs (summed over the
  bodies moved) is over `VALIDITY_BUDGET_MS` (8), one move in every ceil(cost / budget), at most
  `MAX_VALIDITY_SKIP` (8), is checked. A drag's first move, and every move while a body is held,
  is checked, and `checkSettled()` checks the pose at a release, before a pause build and before
  a capture. A cage whose BASE pose already fails that check is not checked on that base
  (`cagePoseValidity`'s `excuseRest`; asked once per base, on the first refusal). A cage with
  surface strokes (spec `docs/superpowers/specs/2026-12-30-surface-strokes-design.md`) always
  sends the several-cages shape, its entry carrying `stroked: { refined, weights, ease }`: the
  deform redraws the strokes from those and never places or refines one. The probe reads
  `k.subdiv`'s options as the kernel does (`readStrokes`): every stroke is in `baseHash`, and
  `shapeHash` leaves out their amounts, so a depth drags while a width, a path or `on`
  rebuilds. Strokes never stop a drag: the check reads the smooth surface, and a crossing only
  the finer mesh shows ends its warning in `FINER_ONLY`, which sends no value back. A probe
  entry whose strokes `readStrokes` refused carries `strokesRefused`: the exact build takes it
  and shows the error. The kernel
  keeps those arrays, so `jobs.js` copies them and never transfers them. The CAD floor's
  shadow waits for a pause while one costs over 40 ms. `npm run bench:stroke-drag` times it
  (the gate: strokes add at most 25 ms a move). `.label()`
  keeps cage space in the probe, since the backend's ties survive it. A build that reads
  `k.data` is probed with the part's data, which mount resolves on the main thread
  (`probe-data.js`): lazily, on the first probe refused it, once per mount and never again
  after a failure, through the page's own `fetch` (a host whose worker alone answers an
  asset scheme must answer it on the page too); deliveries recorded before it lands are
  re-probed then (`dataArrived()` on the fast path and the skin), but not during a handle
  drag. The fast path and the skin share one live build probe per change (`createProbeData`'s
  memo). Until then, or without it, every move of such a body rebuilds. A refused pose
  is held, a handle stops there (`validityGuard`), a slider's value goes back to
  `lastValidParams()`, and if the exact build after the drag still reports the body
  passing through itself the drag's keys go back to where it began, unless it was already bad
  there (`cageDragCrossed`, or that build's own warning). The drag's commit
  is held until that build answers. `npm run bench:cage-drag` times it in Node; in
  Chromium (Metal) on the cage hand a later move costs about 24 ms of JS, and the first
  move, which builds the drag state, about 95 ms.
- **`src/testing/`** - the genuinely Node-only harness, and only that:
  `manifold.js` / `occt.js` (boot a WASM kernel from disk), `render.js` (write
  PNGs), `error-patterns.js` (read `docs/ERROR-PATTERNS.md`). Never import these
  from `src/framework/`.
- **`src/oracle.js`** - the published `partforge/oracle` entry point: the open
  oracle surface (`measure`, `verify`, `buildView`, gaps/BVH/min-wall, silhouette
  match scoring, plus the mesh helpers and file parsers the closed oracle package
  consumes) with a browser-safe import closure (`test/oracle-entry.test.js`
  enforces it, and pins the closed package's peer contract). The seam to import
  the oracle through without dragging in the Node-only harness.
- **`src/testing.js`** - the published `partforge/testing` entry point. A barrel
  over the Node harness plus a re-export of all of `partforge/oracle`
  (`createManifoldKernel`, `measure`, `verify`, `assemblyOverlaps`,
  `bootOcctKernel`, `renderViews`, ...); downstream sees one surface and not the
  split.
- **The workbench floor** (`src/framework/cutting-mat.js`, `createViewer(…, { floor: "mat" })`,
  0.245.0): what `mount()` draws in CAD mode in place of the grid. `mountPreview` and a bare
  `createViewer` keep the grid. A ruled mat in set sizes (`matSpec`, pure; every 50 mm to 300 mm, then every 100; a ladder in inches,
  following the mm/in switch through `viewer.setFloorUnits`), a contact shadow that follows the
  part, and in the LIGHT theme `renderStyles.js`'s `BENCH_LOOK` (backdrop, light intensities, the
  finish of sub-parts that name no material, tagged `userData.pfDraft`). `BENCH_LOOK` is apart from
  the `cad` style on purpose: `withCaptureLook` puts the shared style back for every agent-facing
  capture (the canonical views, `captureCurrent` with `renderMode: "cad"` or `includeHidden`) and
  for `renderMeshPayloads`, so those images do not move when the bench is retuned. A capture of the
  user's own view keeps the bench's light and shadow, without the mat. The mat hides what is under
  it, so `followBench` lowers and widens it in the same frame the part reaches past it; it rises
  only after `BENCH_SETTLE_MS` still, and shrinks only on a reframe. The shadow's CPU mask runs on a
  budget (`BENCH_SHADOW_BUDGET`). `getMorphTarget` carries the bench's `lights` so the goo lands in
  the same light. A host's cover over the viewer must use the bench's backdrop colour.
- **Capture styles** (`src/framework/renderStyles.js`): the two offscreen looks as
  data — `cad` (agent renders; in the browser its background/edge colour still
  follow the live theme) and `thumbnail` (the product shot: light background,
  softer lights, lighter edges, contact shadow, fixed iso, captured at 4:3 —
  `camera.aspect`, the cloud's card shape; `size` is the width and cad stays square). Both styles frame by
  FIT (`fitPoseToPoints`): the canonical direction, at the distance that brings
  the geometry's projected extent — its vertices, not its bounding box — to the
  style's `fill` (cad 0.9, thumbnail 0.88), centred on it; the old canonical cad
  distance (which cropped medium parts at iso) no longer applies, and the live
  camera (`frameTo`, view cube, reframe) is unchanged. Every offscreen render
  (`renderOffscreen`) sizes fat-line (`LineSegments2`) resolution to the capture
  target for that render, since three's per-draw hook resets it to the canvas.
  The viewer (`viewer-lighting.js`, `renderMeshPayloads`, the live-scene
  `captureViews`) and the CPU renderer
  (`src/framework/softrender/`, behind `partforge/testing`'s `renderViewImages`
  and `renderViews`) both read them, and framing (`style-camera.js`) and the
  shadow mask (`contact-shadow.js`) are shared functions, so the two renderers
  cannot drift. Change a look in `renderStyles.js` only, then run
  `npm run check:softrender` (needs Chromium; it also compares the live-scene
  `captureViews` against the CPU cad render) and read the diffs.
  `renderStyles.js`, `style-camera.js`, `contact-shadow.js` and `softrender/`
  must not import three — they run in the cloud's Vercel Sandbox under plain Node.
  The CPU renderer keeps opacity as pre-blend-toward-background and draws no
  cutaways; both are out of scope by decision, not oversight.
  `npm run bench:softrender` times it: a 1024² cad render of a ~200k-triangle
  part costs ~420ms locally at 2× supersampling (~255ms at 1×).
- **`bin/cli.js`** - the `partforge` CLI dispatch.

**`docs/AUTHORING-PARTS.md` is the authoritative guide** - read it before
writing or editing a part. It has the full `PartDefinition` contract, the
kernel/`Solid` API tables, the parameter-schema format, app wiring, the `verify`
block, and gotchas. Do not duplicate that here; go read it. Its normative twin
for the kernel itself is **`docs/KERNEL-CONTRACT.md`** (conformance classes,
cross-backend semantics, versioning) - read that one before changing
kernel/backend behavior; `test/kernel-contract.test.js` holds its version header
and op coverage to the code.

### Two geometry backends, auto-selected

A part's `build(k, p, d)` is written against a **backend-agnostic kernel** (`k`)
and runs on either backend unchanged:

- **Manifold** (mesh CSG, WASM) - fast preview + STL + 3MF. Default for most
  parts. Implements `fillet`/`chamfer` natively since contract v3
  (`mesh-fillet.js` — straight and circular-arc edge chains, tolerance-band
  parity with OCCT).
- **OCCT / replicad** (OpenCASCADE WASM) - exact B-rep for STEP export, native
  `shell`, and the fallback for edge classes the mesh fillet can't blend. STEP
  is written by `geometry/occt-step.js`, NOT replicad's `exportSTEP`: replicad
  paints a colourless body red and double-gamma-corrects the colours it is
  given (sRGB hex into a linear constructor, then OCCT's writer converts to
  sRGB again, so `#3366cc` came out `#7caae7`). The copy is replicad's writer
  (taken from 0.23.1, ported to 1.2.1's OCCT 8 bindings) with only the colour
  construction changed; re-check it on a replicad bump. `test/step-colours-occt.test.js` reads each body's colour back out of
  the STEP text.

Before building, the framework runs a **geometry-free probe** of `build` to
detect probe-routed CAD ops (`ROUTED_CAD_OPS` = `shell` **on a Solid** —
`Shape2D`'s fillet/chamfer are shared pure JS and don't count). `fillet`/
`chamfer` no longer probe-route: the mesh backend attempts them and throws
`KernelCapabilityError` (code `NEEDS_OCCT`) only for unsupported edge classes,
which the runtime reroute latch turns into a per-sub-part OCCT fallback (the CLI
re-execs itself once with the backend pinned). Preview routing is
**per sub-part** — a mixed part's regen fans out to both workers in parallel;
exports and the CLI route whole-part (the max over sub-parts, one worker/kernel
per job). The probe re-runs with live params each regen, so routing follows the
parameters in both directions. Override with `meta.backend: "occt" |
"manifold"`. The two WASM kernels run in **separate Web Workers** (`name` =
`"manifold"` / `"occt"`). See `docs/geometry-backend-strategy.md` for the why
(OCCT booleans are about 75-1400x slower).
The same proxy is lint's geometry-free build (`runValidatingProbe`): every query
(`boundingBox`, `area`, `volume`, `contains`, `corners`, `toRegions`, …) returns a
placeholder, so a build that throws AFTER reading one is a `build-throws` NOTE,
not an error (0.156.0) — the probe records the queries read per call, never
across sub-parts. A throw with no query read stays an error, and `probe-throws`
(declared probes) stays an error regardless.

### Non-obvious invariants

**On any build, test, `measure`, or `verify` failure, grep
`docs/ERROR-PATTERNS.md` for the symptom first** - it maps literal error text /
misbehavior -> cause -> fix, one `##` per pattern. Its preamble is the canonical
statement of this rule.

- **`build` must be a pure function of `(k, p, d)`** - no `Math.random`, clock,
  or module-level mutable state. The preview kernel memoizes geometry by content
  hash; an impure build silently returns stale geometry.
- **Part modules are DOM-free and side-effect-free** - they load in both the main
  thread (schema -> controls) and the worker (build -> kernel).
- **Import geometry helpers from `partforge/geometry`, never `partforge`.** The
  main entry pulls in the DOM viewer/controls; importing it inside a worker build
  throws `document is not defined`.
- **replicad (OCCT) transforms consume their operand** -
  `translate`/`rotate`/`cut`/etc. delete the input and return a new solid. Never
  reuse a solid after transforming it; use `.clone()`.
- **manifold-3d is 4.x, and `manifold-backend.js` keeps four of 3.5's behaviours by
  hand.** Break one and labels, shading or fillets fail far from the edit:
  a primitive gets an id only through `fresh()` (4 leaves it at originalID 0);
  every boolean goes through `level()`, which raises its operands to the coarsest
  precision among them (4 uses the finest, and the mesh fillet's tools leave
  handles at it); a bad size throws in 4, so `fresh()` returns an error-state
  stand-in that `judged` names at the first boolean and `readable()` reads as
  empty; a partial revolve asks for its count through `wasm.forDivisions`. A mesh
  import (`mesh-build.js`) must carry a run id of its own, and `mesh.merge()`
  returns the welded copy. `test/mesh-roundtrip-volume.test.js` holds the reason
  for the upgrade: 3.5 lost volume rebuilding a valid mesh.
- **OCCT and Manifold must not boot in the same process.** Keep OCCT-booting
  tests in their own files (vitest isolates per file); boot OCCT via
  `bootOcctKernel()`.
- **Units are millimetres** throughout. **Display placement must not depend on
  the active view** (display meshes cache across views); only
  `place(..., {purpose:"export"})` may.
- **The viewer draws on demand.** Its loop ticks every frame (controls, tweens,
  `onFrame` listeners) but only renders when asked: calls through the viewer's
  API ask automatically (`withRenderRequests` in `viewer.js`; pure reads —
  `get*`/`is*`/`has*`/`on*` — don't), as do camera moves, stage input and the
  viewer's own async landings. Code that edits the scene graph IN PLACE rather
  than through an API call (`measure/dim3-scene.js`, `selection/feature-highlight.js`,
  the cutaway's idle fade, the animation driver) must call
  `viewer.requestRender()`, or the change shows up only on the next orbit.
- **Capture-frame runtime (0.204.0)**: `runtime.renderCurrent` renders through
  `renderOffscreen` into a REUSED frame set (`frameSetFor` in `viewer.js`: one
  target, readback buffer, canvas and ImageData for the last size asked, released
  with `_rt` and by an idle timer `FRAME_SET_IDLE_MS` = 5 s after the last
  `renderCurrent`, re-armed by each call and cleared on park and dispose), so its
  canvas is overwritten by the next call. The live-framing capture path
  (`captureLiveFraming`, shared with `captureCurrent`) runs `catchUpForCapture`
  first: `cutaway.updateForCamera()` when the cutaway is on, and in the live
  realistic look a full-resolution shadow render when `shadowMovedAt` says the
  poses moved since the last one — because a host seeks and captures with no live
  frame between. Measure dimensions are NOT caught up (they rebuild only in
  measure-mode's `onFrame`); the README tells the host to wait one `onRendered`. `onRendered`
  listeners run right after the live draw, the one moment the live canvas reads
  back. `setCameraCue`/`setCamera` and `seek(t, { camera: true })` move the camera
  through `viewer.cuePose` + `viewer.jumpCameraTo` (no tween, not a user grab);
  the seek's pose comes from `cameraPoseAt` in `animation.js`, with EVERY cue's
  pose read once at the first camera seek and kept beside `renderStart`
  (`renderPoses` in `animation-controls.js`, both cleared by `resetRenderStart`):
  re-reading `cuePose` per seek re-frames on the moving part, so a held cue
  creeps and a rebuilding track reads the previous frame's geometry.
  `cameraPoseAt` composes the same `tweenPoseAt` the live cue tween uses (`camera-tween.js` re-exports it).
  `tweenPoseAt` lives in `animation.js` because that file's import closure must
  stay three-free (lint reads it), so the Spherical arithmetic is written out by
  hand there. `whenSettled` (mount.js) resolves its waiters in `settleIfIdle`,
  which reads the regen loop's `isIdle()`; the loop's `onKick` and the end of
  every worker-message handler call it. **`settleIfIdle()` must run after every
  site that can leave the loop idle**, or a waiter hangs until dispose. The
  host's picking switch is the `pickingOn` flag in mount.js, read per click by
  the picker's `suppressed` gate and by the hover label's hint.
- **Captures and the cutaway (0.221.0)**: the canonical captures (`captureViews`,
  `renderViews`: the agent's renders) draw the WHOLE part unless called with
  `{ cutaway: true }`; `captureCurrent`/`renderCurrent` (the user's view) keep the
  cutaway unless called with `{ cutaway: false }`. A whole-part pass runs inside
  `withCutaway` (viewer.js), which borrows `cutaway.lift()`: the renderer's local
  clipping goes off (three then ignores every material's `clippingPlanes`, so no
  material is reassigned), the caps, stencil passes and outlines hide, and
  `getPlane()` answers null so the contact shadow and cel's ink and ground shadow
  draw whole too; all of it is put back in a `finally`, and no change listener
  fires. A pass that draws the LIVE realistic scene re-renders the baked contact
  shadow whole, then clipped again. Anything new that clips by the cutaway must
  read `cutaway.getPlane()` (or a registered material), or a lifted capture will
  still be cut. Each canonical entry reports `cutaway` and `cutawayHidesPart`.
  `cutaway.setState` slides a restored plane that would hide the whole of the
  new bounds to their centre (the pose is world-space and each mount centres the
  part's box on the origin, so an edit that shrinks the part moved the plane off it).
- `type: "custom"` controls (`panel/widgets/custom.js`, `panel/scoped-params.js`,
  `panel/json-value.js`) run PART-AUTHORED functions in the panel's realm. The value
  contract is `isJsonValue`, shared with hosts through `partforge/panel-values`; a
  widget throw becomes an error card + `runtime.getPanelErrors()`, never a panel
  crash; `runtime.getPanelState()` / `mount({panelState})` is the panel twin of
  `viewerState`. Spec: `docs/superpowers/specs/2026-09-14-custom-panel-controls-design.md`.

### Wiring a part into an app

Three small glue files per part (copy from the demo), because the worker
statically imports its part and cannot be injected at runtime: `<part>.html`
(structural markup, no CSS), `src/app-<part>.js` (`mount(part, {createWorker})`),
`src/<part>-worker.js` (`runWorker(part)`). The
`new Worker(new URL(...))` call **must stay inline** in the app file or Vite will
not bundle the worker.
