# Error patterns — symptom-indexed lookup

When a build, test, `measure`, or `verify` run fails confusingly: **grep this file
for the symptom first** — the literal error text, or a phrase describing the
misbehavior — before debugging from scratch.

**How to add a pattern** (`##` headings are reserved for pattern entries — the lint
test parses every one; keep prose like this as plain paragraphs):

- One pattern per `## <id>` heading. The heading is a **stable kebab-case ID**:
  permanent once committed — never renamed, never reused. External consumers
  (issue #27 diagnostics, HARDWARE.md, skills) cite `ERROR-PATTERNS.md#<id>`.
- **Namespaces:** core framework patterns are bare slugs. Subsystem patterns take
  a reserved prefix — `hardware-*` is reserved for the parts library (issue #30).
  One `#`-level section per namespace.
- Entry shape — exactly these three list lines, then optional note paragraphs:
  - **Symptom:** the literal string an agent would see, verbatim in backticks,
    when one exists; otherwise the observable misbehavior. This is the grep target.
  - **Cause:** one sentence.
  - **Fix:** the concrete change, linking the governing rule
    ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) section) rather than restating it.
- No tables inside entries.
- Code that throws should throw greppable strings: an error message thrown by
  partforge should appear verbatim, in a backtick literal **at the start** of its
  pattern's Symptom line. Only that leading literal is what the crash matcher
  matches on — backticks used for prose later in the line never participate, so a
  reworded Symptom must lead with the thrown string, not bury it mid-sentence.
- `test/error-patterns.test.js` lints this file's structure.

# Core framework

## worker-imports-main-entry

- **Symptom:** `ReferenceError: document is not defined` thrown from a worker build.
- **Cause:** The part (or a helper it imports) imports `partforge` instead of `partforge/geometry`, and the main entry pulls in the DOM viewer/controls.
- **Fix:** Import geometry helpers only from `partforge/geometry` in anything a worker loads. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API".

## impure-build-stale-preview

- **Symptom:** Preview geometry doesn't change after editing the part's `build` (or changes once, then sticks), with no error anywhere.
- **Cause:** The preview kernel memoizes geometry by content hash, and an impure `build` (`Math.random`, clock, module-level mutable state) silently defeats it.
- **Fix:** Make `build` a pure function of `(k, p, d)`; move randomness/state into `derive` inputs or delete it. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Caching & determinism".

## replicad-consumed-operand

- **Symptom:** On the OCCT backend a solid is unexpectedly empty, or the build crashes, right after the same solid was transformed or used in a boolean — often only in STEP export, with the Manifold preview fine.
- **Cause:** replicad transforms and booleans (`translate`/`rotate`/`mirror`/`cut`/…) consume their operand — the input solid is deleted and a new one returned.
- **Fix:** Never reuse a solid after transforming it; take a `.clone()` first when you need the original again. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (the `s.clone()` row).

The framework itself rebuilds each sub-part fresh per job and applies `place` once, which avoids the problem — follow the same pattern in your own code. (Since the OCCT solid cache landed, the in-repo backend clones internally before every consuming replicad call, so wrapped `Solid`s effectively have value semantics and this crash should no longer reproduce through the kernel API — but the portable rule stands: per KERNEL-CONTRACT.md a backend MAY consume, so a part must still not rely on reuse.)

## probe-routed-to-occt

- **Symptom:** A part builds far slower than expected (preview takes seconds instead of milliseconds), and the worker logs show it running on the `occt` worker.
- **Cause:** The geometry-free probe runs `build` against a recording proxy (dummy query values), and a **Solid** `shell` call it reaches — including a branch the real build would not take, since queries return dummies — routes that sub-part to OCCT. Fillet and chamfer are not probe-routed: they start on Manifold and reroute only if the mesh backend reports an unsupported edge class. Preview routing is per sub-part; exports and the CLI route the whole part to the max over its sub-parts because those jobs run in one worker/kernel.
- **Fix:** Remove or guard the unnecessary `shell` call, or force the backend with `meta.backend: "manifold"` (or `"occt"`). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Fillet, chamfer & shell". Routing re-runs with live params on every regen; a runtime `needs-occt` fallback is latched only for the current parameters, so a stale backend choice never outlives a parameter edit.

## fillet-chamfer-many-edges-slow

- **Symptom:** A part on the OCCT path (unsupported-edge fallback, forced backend, CLI fallback, or STEP export) fillets or chamfers the rim of an extruded profile and takes many seconds — even tens of seconds — per build, with no error anywhere.
- **Cause:** OCCT fillet/chamfer cost scales with the number of selected edges, and an `inPlane` rim selector on a many-point extruded profile selects every polygon edge (hundreds for a gear), so one op call costs seconds — and re-runs on every parameter change while that path is active.
- **Fix:** Use `extrude`'s `bevel` option instead of `chamfer` — same geometry, stays on the fast Manifold backend. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Beveling profile rims: extrude's bevel option".

## boolean-coincident-faces-hang

- **Symptom:** A part previews instantly but a STEP export (or any OCCT-path build) of one sub-part runs for minutes and never finishes, with no error, no warning, and no progress. Cutting each tool on its own is fast; only the combination hangs. Threaded parts are the usual victims.
- **Cause:** Two cut tools in the same `cutAll` (or a tool and the body) share an *exactly* coincident face — most often a bore whose radius equals a thread's root radius, so the bore wall and the thread root lie on the same cylinder. OCCT's boolean has to classify a surface that is simultaneously on both operands, and the intersection search degenerates. Manifold's mesh CSG does not care, which is why the preview is fine and only the exact kernel suffers. Measured on one real part: bore alone 0.4 s, thread alone 5.4 s, both together did not finish in fifteen minutes; moving the bore 0.05 mm brought the pair to 12.6 s. Those timings are OCCT 7.6's. On OCCT 8 the same contact can instead finish with corrupt geometry (a negative-volume fuse), so the guard below stays.
- **Detected:** The exact kernel now refuses the common cylindrical form of this contact up front — several swept faces lying exactly on one cylindrical face fail the boolean immediately with `<op> between exactly-touching surfaces: … (radius <r>)` and the fix menu below, instead of grinding. Scope, honestly: the guard needs the contact to tile the cylinder (a thread does, ~6+ hugging faces per turn; a sub-turn thread can slip under it — that is the old grinding behavior, not a new one), it covers swept-face-on-cylinder contact only (two swept faces mated exactly, or contact with non-cylindrical faces, can still hang), and a hand-sunk thread whose chord-bands happen to hug the wall can be refused even though it would have built — `k.tappedBore` resolves that refusal too, since its internal composition is exempt. The rule below applies everywhere regardless.
- **Fix:** For a tapped hole — far and away the most common cause — use `k.tappedBore({ d, pitch, turns, depth })`, which returns the bore and its thread as one tool and cannot put them on the same face. Otherwise: give the surfaces a deliberate clearance instead of letting them land on the same number. Derive one from the other with an explicit gap — `const boreD = threadRootD - 2 * boreClearance;` with `boreClearance` around 0.05-0.1 mm — rather than reusing the same expression for both. The gap is far below a printable layer, so the fit is unchanged. The same rule covers a cut that ends exactly flush with a face (overshoot it by a few tenths, as the surrounding examples do with `+ 0.4` / `- 0.2`) and two tools that abut exactly end-to-end.

## boolean-dropped-operand

- **Symptom:** `dropped an operand` — the full message reads `boolean result invalid: <op> dropped an operand — the result's volume (<v>) equals operand <i>'s exactly, but operand <j> (<vj>) has <x> mm³ of material outside it that the union lost.`, thrown from a `union` (or from `cutAll`, labelled `cutAll (tools)`, whose tools are fused before the cut; or labelled `k.tappedBore's bore ∪ thread union`, in which case the author wrote no union — the framework's own composition failed, report it). Before partforge 0.110 the same construction shipped silently: a STEP export that is a plain cylinder, a preview missing the thread, a `measure` volume equal to the core's alone ([screw-thread-vanishes-on-occt](#screw-thread-vanishes-on-occt)).
- **Cause:** The exact kernel's fuse failed without reporting it and returned one operand instead of the union — a thin or near-self-touching swept operand (a sub-pitch thread ridge riding a core, a thread tool whose root sits on the bore wall) is the case seen on real parts. The gate (`boolean-gate.js`) noticed because the result's volume is one operand's to float precision while the other operand has material outside it, which no union can lose.
- **Fix:** Give the operands genuine overlap rather than a tangent contact (sink one 0.05 mm or more into the other — derive one radius from the other with an explicit offset, never the same expression twice). Build a thread in the **periodic** `screwSweep` form, which needs no union at all, or a tapped hole with `k.tappedBore`, which owns the bore and thread together. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Helical & threaded features". Do not "fix" it by catching the error — the geometry it refused is wrong, and the previous good preview stays on screen while you correct the construction.

## boolean-impossible-result

- **Symptom:** `produced an impossible result` — the full message reads `boolean result invalid: <op> produced an impossible result — …`, thrown from `union`, `cut`, `cutAll` or `intersect`, naming one of: `a negative volume`, `a union smaller than its largest operand`, `a cut larger than its body`, `a cut that emptied its body although the tools cover at most <x> mm³ of its <y> mm³`, `an intersection larger than its smallest operand`.
- **Cause:** The kernel's boolean returned geometry that violates the one property no boolean may (a union contains its inputs, a cut only removes, an intersection lies inside each input, a solid has non-negative volume) without reporting an error. On the exact kernel this follows a tangent or self-touching contact the coincidence guard could not recognise up front ([boolean-coincident-faces-hang](#boolean-coincident-faces-hang) covers the form it does refuse); on the mesh kernel it should never happen and would be a kernel bug worth reporting. The gate carries 1% slack on the largest operand, so volume-integration noise cannot trip it.
- **Fix:** The same menu as the coincidence guard's — genuine overlap or genuine clearance (0.05 mm or more) instead of exact contact, cut tools overcut past the faces they pierce, threads in the periodic `screwSweep` form or via `k.tappedBore`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Gotchas". A refusal is a throw, not a warning, on purpose: the alternative is the silently wrong part these rules exist to stop, and a live preview keeps its last good mesh on screen across a failed rebuild. A result of exactly `0 mm³` on the mesh kernel almost always means an operand was already broken, not the boolean. Since 0.146.3 that case is reported as [boolean-invalid-operand](#boolean-invalid-operand) instead.

## boolean-invalid-operand

- **Symptom:** `<op>: operand <n> is not a valid solid (Manifold status <status>)`, thrown from `union`, `cut`, `cutAll` or `intersect` on the mesh kernel; or `prism: the profile encloses no area` / `extrude: the profile encloses no area`, thrown from the op that built the broken operand.
- **Cause:** An earlier op built nothing: a primitive with a zero dimension (`cylinder({r: 0})`), or a cross-section with no area (points that are collinear, repeated, or cancel each other out). Manifold marks such a solid as an error rather than throwing, and any boolean it reaches then comes back empty. Before 0.146.3 the boolean result gate reported that as [boolean-impossible-result](#boolean-impossible-result), and a `prism` whose single outline was wound clockwise produced it too. A prism now accepts either winding, like `extrude` and the OCCT backend.
- **Fix:** Give the operand real size. Check the op that built it and the parameter values that size it. A dimension driven to zero, or two profile points that coincide, is the usual culprit. If a parameter can legitimately reach zero, skip the feature in `build` when it does. Do not add overlap or clearance: the boolean was never the problem.

## chamfer-rescue-bisection

- **Symptom:** `partforge: chamfer` warning saying the distance `over-ran the geometry — reduced to` a smaller one (or `has no valid distance`), with an attempt count and elapsed seconds, alongside slow builds.
- **Cause:** The requested chamfer distance doesn't fit the geometry (it over-runs an adjacent face or a short edge), so the failure-rescue bisection in `occt-repair.js` re-runs the full chamfer up to 7 more times to find the largest valid distance — multiplying an already-expensive op by ~8× on every build, since the result is only cached per exact input hash.
- **Fix:** Lower the chamfer parameter to at most the printed valid distance (the rescue then never fires), clamp it in `build` from the geometry that limits it, or — for extruded profile rims — switch to `extrude`'s `bevel` option, which finds its own limit in pure JS. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Beveling profile rims: extrude's bevel option".

Variant literals under this entry: `partforge: chamfer <d> over-ran the geometry — reduced to <d'> (largest valid; <n> attempts, <t>s — see ERROR-PATTERNS.md#chamfer-rescue-bisection)`, `partforge: chamfer <d> has no valid distance for this geometry — feature skipped (<n> attempts, <t>s — see ERROR-PATTERNS.md#chamfer-rescue-bisection)`.

## extrude-bevel-invalid

- **Symptom:** `extrude: bevel must fit the height (bottom + top < h)` or `extrude: bevel cannot combine with twist or scaleTop` thrown from a build.
- **Cause:** `extrude`'s `bevel` option desugars into offset-loft envelopes, which need an untwisted straight extrusion and room for both bevels inside the height.
- **Fix:** Clamp the bevel from the height parameter (e.g. `Math.min(c, h / 2 - 0.2)`) and drop `twist`/`scaleTop`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Beveling profile rims: extrude's bevel option".

Variant literals under this entry: `extrude: unknown bevel option`, `extrude: bevel must be a number or { bottom?, top? }`, `extrude: bevel distances must be finite numbers >= 0`.

## extrude-bevel-reduced

- **Symptom:** `partforge: extrude bevel` warning saying the requested distance `exceeds what the profile can take — reduced to` a smaller one (or `has no valid offset for this profile — rim left square`; `hole` in place of `profile` when a hole's flare is the limit).
- **Cause:** Offsetting the rim by the bevel distance would pinch a narrow feature (a tooth land, a thin bar, a thin web beside a hole) shut, so the bevel deterministically backs off to the largest offset the outline can take — the same geometric limit OCCT's chamfer hits, resolved in pure JS instead of kernel re-runs.
- **Fix:** Usually nothing — the reduced bevel is the correct maximum for the geometry. To silence it, clamp the bevel parameter below the printed value or widen the narrow feature. Since partforge 0.69 this warning also rides the build result's `warnings` (see [feature-skipped-warning](#feature-skipped-warning)), so a host or agent is told the rim was left square rather than having to read the console.

A notch in the outline sharper than 60° leaves the rim square at every distance: its offset needs an extra point there, and the bevel joins the two outlines point for point. Widen the notch, or cut it from the bevelled solid instead of from the profile. Before partforge 0.242.2 such a notch could, when the same offset also closed a short edge exactly, pass unnoticed and give a folded rim with no warning.

## roundedbox-rim-clamped

- **Symptom:** `roundedBox: round.top <n> clamped to round.side <m> (side must be 0 or ≥ rim radii; use side: 0 for a rim-only round-over)` in the console — and, since partforge 0.69, on the build result's `warnings` (see [feature-skipped-warning](#feature-skipped-warning)) — with the built rim round-over smaller than the `round.top`/`round.bottom` you passed.
- **Cause:** the middle regime `0 < side < rim` has no closed-form corner shared by both backends, so the rim radii clamp down to `side` (the footprint-defining radius never grows silently).
- **Fix:** either raise `round.side` to ≥ the rim radii (torus/sphere corners), or set `side: 0` exactly for a full-size rim-only round-over on sharp vertical edges.

## roundedbox-strict-h

- **Symptom:** `roundedBox: with round.side > 0, round.top + round.bottom must be < h (the rim fillets would meet tangentially; reduce the rim radii slightly, or use side: 0 for a sharp-sided full-height round-over)` thrown from a build.
- **Cause:** with `round.side > 0`, the top and bottom rim fillets are separate features that need a straight wall band between them; `top + bottom == h` (or greater) leaves no band, so the fillets would meet tangentially — which the B-rep backend cannot build.
- **Fix:** reduce `round.top`/`round.bottom` slightly so their sum is strictly less than `h`, or set `round.side: 0` for a sharp-sided full-height round-over. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § roundedBox row.

## roundedbox-fillet-skipped

- **Symptom:** `partforge: fillet(<r>) produced invalid geometry — feature skipped` (or `… produced an empty solid — feature skipped`) in the console during a `roundedBox` build, and the OCCT-exported rim is sharp where a round-over was requested.
- **Cause:** OCCT's native fillet cannot build the rim round-over at a degenerate boundary (e.g. a rim radius exactly equal to `round.side` on a stadium profile, `2·side == min(w, d)`) and would otherwise return invalid-but-nonempty geometry; the monotonicity/validity gate in `occt-repair.js`'s `safeOp` catches it and skips the feature rather than exporting invalid STEP.
- **Fix:** shrink the affected rim radius slightly below `round.side` (or below the degenerate boundary), or accept the sharp rim at that exact radius.

## roundall-skipped

- **Symptom:** console warning `partforge: roundall-skipped: offset step … produced no valid solid — r=… is likely at/above the smallest feature size; returning the un-rounded solid`, and the OCCT build (STEP export, CLI measure with the OCCT backend) shows sharp edges where `roundAll` was expected.
- **Cause:** the B-rep backend implements `roundAll` as a triple OCCT offset, which cannot change topology: a radius at or above the smallest local feature (thin wall < 2r, hole < 2r) has no valid B-rep offset result, so the op skips whole rather than emit garbage (KERNEL-CONTRACT.md, `roundAll` row). The mesh backend meanwhile performs true consumption — so preview and STEP legitimately differ in this regime.
- **Fix:** reduce `r` below half the smallest wall/hole radius if STEP fidelity matters; or accept the divergence (preview/STL are correct) and gate the part with a `verify` volume assertion so the behavior is intentional.

## offset-failed

- **Symptom:** the build throws `offset-failed: offset(<d>) produced no valid solid on the OCCT backend — …` (STEP export, or a sub-part a `shell` routes to OCCT).
- **Cause:** the B-rep backend implements `Solid.offset` as one OCCT offset, which cannot change topology: a shrink at or past half the thinnest wall (or a grow that would close a gap or hole narrower than `2d`) has no valid B-rep result. Unlike `roundAll`, `offset` never skips — returning the un-offset solid would make `body.cut(body.offset(-t))` empty without any sign of a problem — so it throws.
- **Fix:** keep `|d|` below half the smallest wall/gap; or run the sub-part on Manifold (`meta.backend: "manifold"`, or drop the `shell` that routes it), whose Minkowski offset consumes thin features correctly. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "`offset(d)` — grow or shrink a solid".

## offset-slow

- **Symptom:** a build that calls `Solid.offset` takes many seconds or minutes, most often on an imported STL/3MF.
- **Cause:** the Manifold backend's offset is a Minkowski sum/difference with a ball; on a non-convex solid every input triangle is hulled with the ball, about 3 ms per triangle (8,448 triangles ≈ 23 s; a 100k-triangle scan is minutes).
- **Fix:** decimate the mesh before you import it, offset once and reuse the result, and do not offset inside a loop. Where the solid is an extrusion, offset the 2-D profile (`Shape2D.offset`) and extrude it instead — that is near-instant.

## solid-offset-not-a-function

- **Symptom:** `TypeError: <name>.offset is not a function` on a Solid (an extruded, imported or boolean result).
- **Cause:** partforge before 0.165 had `offset` only on `Shape2D`; `Solid.offset` was added in 0.165.0.
- **Fix:** update partforge to 0.165.0 or later. Do not fall back to unioning axis-shifted copies of the solid — that makes a wall only `t/√3` thick on diagonal surfaces.

## boolean-not-watertight

- **Symptom:** `NOT watertight ✗` from `partforge measure` (non-zero exit), or a failed `watertight` check whose note reads "the exported mesh has N non-manifold edges", after adding a boolean cut or union. A slicer importing the file reports the same edges (Bambu Studio: "N non-manifold edges").
- **Cause:** `watertight` judges the exported mesh, which joins vertices at the same position. A coplanar-face or grazing-cut degeneracy — the tool surface exactly touches the body surface — or two pieces that touch along only an edge or a point, or faces left exactly flush, come out with edges shared three or more ways. The solid itself can be valid; the file is not.
- **Fix:** Overcut: extend the tool past the faces it pierces (e.g. the demo's cut tool is `h + 4` starting at `z = -2`). In unions, overlap the pieces by 0.1 mm or more, or move them apart, rather than leaving faces flush. The check's location is the midpoint of the first bad edge. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Verifying a part headlessly (render + measure)".

## dual-kernel-same-process

- **Symptom:** A test file crashes or hangs (WASM abort) when it boots both geometry kernels.
- **Cause:** OCCT and Manifold WASM must not boot in the same process.
- **Fix:** Keep OCCT-booting tests in their own files (vitest isolates per file) and boot via `bootOcctKernel()` in a `beforeAll`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Testing a part".

## place-not-rigid

- **Symptom:** The exported/printed part is a mirror image of — or a different size than — the same part shown in the assembly/display view. Nothing throws: the preview looks right and only the STL/STEP is wrong, or vice-versa.
- **Cause:** A legacy-form (`views` array + `place()`; the views-map form is checked by [view-pose-not-rigid](#view-pose-not-rigid)) `place` whose `purpose: "display"` and `"export"` branches differ by a non-rigid transform — `mirror` (flips handedness) or a non-identity `scale` (changes size) — so display and export are no longer the same solid, only its reflection/resize.
- **Fix:** Keep the display-vs-export `place` difference a rigid motion (`translate`/`rotate`/`rotateAbout`/`along`/`at`) only. If the part genuinely needs a reflected or resized form, bake that into `build` so both purposes share one canonical solid and pose it rigidly. The rule sees a `place()` behind any `build()`, including one that queries the solid; a `place()` it cannot read stays silent. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "The `PartDefinition` contract".

## view-entry-invalid

- **Symptom:** A sub-part is missing from a view it names, and lint reports the entry.
- **Cause:** A `views` map entry that is not `true` or a pose function — `false`, `null`, a string or an object.
- **Fix:** Use `true` (shown as built) or `(s, p, d) => s.translate(…)`. To leave the piece out of a view, delete the key.

## views-and-place

- **Symptom:** Lint refuses a sub-part that declares a `views` map and `place`.
- **Cause:** Two places a pose can live. With a map, each view's entry is its pose and `build()` is the export.
- **Fix:** Move each view's pose into its entry and delete `place`. If the piece prints in a different orientation from how it is modelled, build it as it prints and move it into place in the `assembly` entry.

## view-pose-not-rigid

- **Symptom:** The piece in one view is a different size or a mirror image of the one exported.
- **Cause:** A view entry that scales, mirrors or adds geometry instead of only moving the piece.
- **Fix:** Entries only `translate`/`rotate`/`rotateAbout`/`at` their argument. Bake a resized or reflected form into `build()`.

## views-invalid

- **Symptom:** A sub-part is missing from every view, or lint refuses a sub-part whose `views` is absent, a string or a number.
- **Cause:** `views` must be a map of view name to `true` or a pose (or, in the legacy form, an array of view names). Anything else shows the piece nowhere.
- **Fix:** Give the sub-part a `views` map — e.g. `views: { assembly: true }` — naming each view it appears in.

## wrong-node-version

- **Symptom:** Confusing failures during `npm install`, tests, or CLI runs — WASM load errors, syntax errors in dependencies, or kernels that never boot — on a machine that built fine before.
- **Cause:** The shell's default Node is older than the required Node 24 (`.nvmrc` pins it).
- **Fix:** Run `nvm use` before `npm install`, tests, or any `npx partforge` command. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Quickstart".

## worker-url-not-inline

- **Symptom:** The app loads but geometry never builds — the worker 404s or is missing from the production bundle (works in `npm run dev`, breaks in `npm run build`).
- **Cause:** The `new Worker(new URL(...))` call was moved out of the app entry file (into a helper or variable), so Vite's static analysis can't see and bundle the worker.
- **Fix:** Keep `new Worker(new URL("./<part>-worker.js", import.meta.url), ...)` inline in `src/app-<part>.js`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Wiring a part into a runnable app".

## minwall-sliver-triangles

- **Symptom:** `⚠` minWall warnings from `verify` on a faceted part whose walls are clearly thicker than the profile minimum.
- **Cause:** The ray-shot wall-thickness measurement can catch sliver triangles at facet seams, reading a near-zero "wall" that isn't a designed wall.
- **Fix:** Check where the reported thin spot is: at a facet seam or chamfer transition it's a sliver artifact (minWall is a warning, never a gate — safe to note and move on); along a real wall, thicken the wall. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## near-miss-gap

- **Symptom:** A `⚠ … nearMiss` warning or `✗ … contact` failure from `verify` reporting sub-parts `N mm apart, expected touching`, or a `near-misses:` line in `measure` output for parts that look joined in the preview.
- **Cause:** Two sub-parts that should meet don't quite — a boss shorter than the gap it must bridge, a mis-placed mating datum in `derive()`, or a union that silently missed. Renders and volume/bbox checks cannot see sub-mm joint gaps; this check exists precisely for them.
- **Fix:** If the pair should touch, grow the joining feature or fix the datum math so the faces meet, then declare the pair in `verify.expect._view.contacts`; if a free fit is intended, declare it under `clearance`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## floating-subpart

- **Symptom:** A `✗ … held` failure from `verify` reporting `<name> not connected to <base>`: a sub-part that looks assembled in the preview touches nothing that reaches the base.
- **Cause:** The piece is placed by eye rather than against a mating datum — a lid a hair above its box, a bracket beside the wall it should bolt to, a pin whose bore it was never moved into — or it is held only by a reference sub-part (`exportable: false`), which is never printed. On OCCT a sub-part fully inside another reads as not touching, since overlap detection is Manifold-only.
- **Fix:** Seat the part on a mating face by deriving its position from the face it sits on in `derive()`, or add the fastener, boss or tab that holds it, then keep `verify.expect._view.held` so the next edit re-checks it. If the piece is meant to run free in a clearance bore (a hinge pin, a print-in-place link), the clearance is correct and `held` is the wrong check for that assembly — remove `held` and declare the pair under `clearance`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## piece-hovers-above-bed

- **Symptom:** A `✗ … bedContactPct` failure from `verify` (e.g. `1.28 not >= 50`) with the note `… mm² of flat underside sits 0.25 mm above the bed`; or, in a slicer, a piece whose flat bottom is not on the bed and whose first layers string or spaghetti.
- **Cause:** Something smaller than the piece's flat underside sits lower than it in the print pose — a horizontal knuckle or pin whose cylinder dips below the plate, a boss, or lettering embossed on the bottom — so exporters and slicers rest the piece on that feature and the flat face prints in mid-air.
- **Fix:** Trim the piece flat at the bed plane (cut everything below z = 0 in its print pose), or raise or shorten the lower feature so the flat face is the lowest; size a print-in-place knuckle so its cylinder is tangent to the bed and give it a support block down to z = 0. A recess meant to clear the bed declares a lower `bedContactPct`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## piece-stands-on-nothing

- **Symptom:** A `footprintPct` cost from `verify` (in `verify.costs`, e.g. `0.42 not >= 10`) on a piece whose print pose rests on a point, a line or a curl — a sphere-tipped rod standing on its end, a cylinder lying on its side — while `bedContactPct` passes.
- **Cause:** The lowest point of the piece is not a flat face, so almost none of its silhouette on the bed actually touches it (a cylinder on its side reads a few percent, under the floor): the first layer has almost nothing to bond to, and the piece tips or pulls loose unless it prints with a brim, a raft, or in a different orientation.
- **Fix:** Lay the piece on its flat face in its print pose, add a flat foot or pad at its lowest point, or print it with a brim. When the user chose the brim, `verify.accept: ["footprint"]` records it and the cost reads accepted. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Printed parts".

## flex-root-sharp

- **Symptom:** A `✗ … flexRoot` failure from `verify` naming the member in `feature`, whose note reads e.g. `"Right prong": sharp root (90°, 12.2 mm of corner)` or `"Right prong": root radius 0.4 mm, needs ≥ 1 (2 mm thick)`; or, in use, a snap arm, buckle prong, clip or cantilever tab that breaks off flush with the body it grows from.
- **Cause:** The member declared in `verify.flex` meets the rest of the part at a sharp inside corner, or through a fillet smaller than the process's `rootFillet` share of its thickness (half, on every built-in profile). Bending puts the highest stress at the root, a sharp corner multiplies it several times over, and in FDM the layer bonds are weakest right there — so the member snaps at its root, often on the first few flexes.
- **Fix:** Round the root with a fillet of at least half the member's thickness: `s.fillet({ r, edges: { near: [x, y, z] } })` on the joined solid, one root edge at a time, or `edges: { inPlane, at }` when every root edge lies on the face the member grows from (fillet before anything else that touches that face joins, so only the roots are selected); or draw the fillet into a 2-D profile, split so the member is its own labelled solid (one extrude carries one label, and a member labelled with its body has no root to read). Keep the fillet clear of whatever the member slides into — chamfer that mouth to seat it. If a grip rib or barb on the member is labelled apart, list it with the member: `flex: [["Arm", "Arm rib"]]`. If the mesh misreads the member's bending thickness (a wide hook reads its width), declare it: `flex: [{ feature: "Arm", thickness: 2 }]`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Printed parts".

## flex-strain-over

- **Symptom:** A `⚠ … flexStrain` warning from `verify`, e.g. `"Arm": 2.67% at 2 mm (15 mm long, 2 mm thick)` against `<=1.5`; or, in use, a snap arm that whitens, takes a set or cracks at its root the first time it is pressed home.
- **Cause:** At the deflection declared for it (`flex: [{ feature, deflection }]`) the member's root strain — 1.5 × thickness × deflection / length² for a straight cantilever — is over what the process's material takes for a one-time snap (`strain`: 1.5% PLA, 3% PETG, 2% resin). A short, thick arm with a deep undercut is the usual shape.
- **Fix:** Lengthen the arm, thin it, or reduce its travel (a shallower undercut; a lead-in chamfer so the snap spreads over more of the stroke). Tapering the arm to half its thickness at the tip lets it bend about 60% further at the same root strain. Switch to PETG where the design is fixed. The formula is a first approximation — a curved or hooked member bends differently — so declare the real bending `thickness` when the mesh misreads it. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Printed parts".

## flex-member-standing

- **Symptom:** A `flexTilt` cost from `verify` under an FDM profile, e.g. `"Arm": 90° off the bed` against `<=45`; or, in use, a snap arm that breaks cleanly along a layer line at its root.
- **Cause:** In the print pose the member runs up off the bed from its root (its width does not count, however tall: a C-shaped clip extruded from a flat profile bends within its layers and reads 0°), so its layers are stacked across its root; a layer bond is a fraction of the in-plane strength, and bending loads exactly that bond.
- **Fix:** Pose the piece in `place(..., { purpose: "export" })` so the arm lies along the bed (its root corner then sits within one layer), or split the part so the arm prints flat and joins afterwards. A standing arm the user keeps is a cost they accept (`accept: ["standing"]`): use PETG or anneal, and round the root generously. Resin is isotropic and never reports this. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Printed parts".

## expect-static-across-presets

- **Symptom:** A `verify` exact gate (`holes`, `volume`, …) fails on SOME presets only — e.g. `✗ planter holes 1  (0 != 1)` on two cases while defaults pass — and the preview looks right for every preset.
- **Cause:** `verify` runs `expect` across defaults + every preset, and a preset legitimately changes the asserted fact (an optional feature like a drain/bore toggles the genus), while the expectation is one static value.
- **Fix:** Declare `expect` as a pure function of the case's resolved params — `expect: (p, d) => ({ body: { holes: p.drain > 0 ? 1 : 0 } })` — or restrict `verify.cases`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## probes-gate-refused

- **Symptom:** `_probes: ` starts the error verify throws: `_probes: "<path>" is not a declared probe (part declares: …)`, `_probes: "<path>" reads one number — a vector comparison does not apply`, `_probes: "<path>" reads a number — write a comparison such as ">=0.3"`, `_probes: "<path>" reads true or false — write true or false`, `_probes: "<path>" reads text — a gate needs a number or true/false` (or `reads an object`, `reads a list`), or `_probes: must be an object of "probe.path": expr, got …`; or a `_probes` row is unevaluated with `probe "<name>" failed — …`, `<path> is not a number (no such key)`, or `probe "<name>" was not evaluated in this run`, and `verify.ok` is `null`.
- **Cause:** `verify.expect._probes` maps `"<probe>.<key>…"` paths to assertions. The first part must be a probe the part declares in `probes`; the dotted keys must lead to one finite number, or to `true`/`false`, in that probe's value, and the expectation must be of the same kind: a comparison for a number, `true` or `false` for a boolean. A probe that threw has no value to read, and a quick check that did not run the probe has none either.
- **Fix:** Name a declared probe, then the key of a number in its value (`npx partforge measure` prints every probe's value); use a scalar assertion — `">=0.3"`, `"0.3..0.8"`, or a bare value for equality, never a vector — for a number, and unquoted `true` or `false` for a boolean (`"armGap.overlap": false`). If the probe threw, fix the probe (its error is printed under `probes:`). `npx partforge lint` reports an undeclared name as `verify-unknown-metric` and a bad assertion as `verify-bad-expr` before any build. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Probes: measuring geometry into the report".

## param-key-missing-from-defaults

- **Symptom:** The affected control's number box renders empty/blank (internally `numStr(undefined)` produces the string `NaN`, which a number input sanitizes to empty), or its range slider sits at a browser-default position and edits don't drive the geometry — no error is thrown — and if the key is `hidden`, no control is rendered for it at all.
- **Cause:** A `key` used in the `parameters` schema (slider, feature, or preset override) doesn't exist in `defaults` — every key must, including `hidden` ones.
- **Fix:** Add the key to `defaults` with a sensible starting value. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Parameters: the control-panel schema".

## features-missing-sliders

- **Symptom:** `Cannot read properties of undefined (reading 'filter')` thrown from the control panel while the app boots, with no geometry ever rendering.
- **Cause:** A `features` entry in the parameter schema has no `sliders` array — `controls.js` reads `feat.sliders.filter(...)` unguarded. A bare on/off control was put in `features` instead of `toggles`.
- **Fix:** Move a bare boolean to the section's `toggles` array (`{ key, label, on }`), or give the `features` entry the `sliders` array it requires. `npx partforge lint <part>` catches this statically as `features-requires-sliders`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Parameters: the control-panel schema".

## dimmed-control-vestigial-param

- **Symptom:** A control renders dimmed (but still editable) and changing it does nothing on screen.
- **Cause:** No sub-part visible in the active view reads that parameter — the relevance-aware panel dims controls with no on-screen effect.
- **Fix:** This is a signal, not a bug: either the parameter is vestigial (delete it), the control is in the wrong section/view scope, or you're in a view that legitimately doesn't use it. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "The relevance-aware panel".

## linked-checkout-wasm-403

- **Symptom:** In a consuming app using an `npm link`ed partforge checkout, the kernel never boots and the dev-server network tab shows `403` on the Manifold/OCCT `.wasm` files.
- **Cause:** The linked checkout lives outside the app's project root, so Vite's dev server refuses to serve its files.
- **Fix:** Allow-list it: `server: { fs: { allow: ["./", "../partforge"] } }` in the app's `vite.config.js`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Developing against a local (linked) partforge".

## ring-sector-full-circle

- **Symptom:** `ringSectorPolygon: arcDeg must be < 360 (use a cut for a full ring)`, or `ringSectorProfile: arcDeg must be between 0 and 360 (exclusive), got 360`
- **Cause:** A full annulus can't be a single simple contour — it's a contour-with-hole.
- **Fix:** Cut an inner cylinder from an outer one (or `k.extrude({ profile: { outer, holes }, h })`); use `ringSectorProfile` only for partial arcs. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Profiles & patterns".

## occt-closed-loop-unsupported

- **Symptom:** `loft: closed:true loops are only supported on the Manifold backend` (or the same message from `sweep:`) — typically during STEP export of a part that previews fine.
- **Cause:** Capless closed loops are a Manifold-only capability; the OCCT backend rejects them, and STEP export always runs on OCCT.
- **Fix:** Keep the part on Manifold (no STEP) or model the loop as a capped solid both backends support. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API".

## smooth-geometry-faceted-preview

- **Symptom:** A `ruled:false` loft or `smooth:true` sweep looks faceted/straight-walled in the viewer even though the options are set.
- **Cause:** Smooth blending is OCCT-native; the Manifold preview always tessellates ruled straight walls — only STEP export carries the smooth surface.
- **Fix:** Nothing is wrong — verify smoothness in the exported STEP, not the preview. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API".

## scale-moved-the-part

- **Symptom:** After `s.scale(f)` a part is resized but also relocated — features drift away from where they were built.
- **Cause:** `scale(factor, center?)` defaults its center to the origin, so scaling an off-origin solid about the origin also translates it.
- **Fix:** Pass the center you mean, e.g. `s.scale(f, s.boundingBox().center)` to resize in place. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API".

## occt-holes-watertight-na

- **Symptom:** `holes n/a` in `partforge measure` output, and `holes` assertions in a `verify` block don't run, on a part with fillets/chamfers. (`watertight` is judged on both backends from the exported mesh; it reads n/a only for an OCCT piece with `exportable: false`.)
- **Cause:** `holes` is a Manifold-only topology fact, and this part auto-routed to OCCT — the assertion skips rather than fails.
- **Fix:** Expected behavior: assert on backend-independent facts (`bbox`, `volume`, `overlaps`) for OCCT parts, or split topology assertions into a Manifold-buildable configuration. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Self-verification (the `verify` block)".

## html-page-missing-in-prod

- **Symptom:** A part's page 404s in the production deploy while working fine under `npm run dev`.
- **Cause:** Only pages listed in `build.rollupOptions.input` are compiled by the production build; other root `*.html` pages are dev-only conveniences Vite serves without building.
- **Fix:** Add the page to `build.rollupOptions.input` in `vite.config.js` if it should ship. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Wiring a part into a runnable app".

## cutaway-capture-hatch-flood

- **Symptom:** With cutaway enabled, a `captureCurrent`/`captureViews` image comes back with section hatch flooding a whole quad and burying the part, while the live viewer looks correct; a consumer may instead report the capture being rejected as too large, because full-frame hatch is worst-case JPEG content.
- **Cause:** Cutaway masks its section caps with the stencil buffer, and a `THREE.WebGLRenderTarget` has none unless it asks for one — so the mask no-ops in offscreen renders even though the visible canvas (created with `stencil: true`) is fine.
- **Fix:** Allocate offscreen render targets with `stencilBuffer: true` (`renderOffscreen` in `src/framework/viewer.js`); `scripts/check-app.mjs` measures hatch coverage in a real-GL capture to keep it that way.

## capture-empty-behind-cutaway

- **Symptom:** A capture of the live scene comes back with the background and no part (an embedding agent reports its renders as blank), turn after turn, while builds succeed.
- **Cause:** The user's cutaway plane sits past the part, so it cuts all of it away, and the capture kept the cutaway. Before 0.221.0 `captureViews`/`renderViews` always kept it, and a cutaway carried across a remount (`viewerState.cutaway`) could land past a part an edit had made smaller.
- **Fix:** From 0.221.0 `captureViews` and `renderViews` draw the whole part unless called with `{ cutaway: true }`, and a kept pass that hides the whole part says so (`cutawayHidesPart` on each entry). `captureCurrent` keeps the user's cutaway by default; pass `{ cutaway: false }` for the whole part. A restored plane that would hide the whole part is slid to its centre (`setState` in `src/framework/cutaway.js`).

## options-unknown-key

- **Symptom:** `unknown option` — e.g. `cylinder: unknown option "radius" — did you mean r?`
- **Cause:** an options-form kernel call passed a key the op does not accept (typo, or long-form vocabulary like `radius`/`height`).
- **Fix:** use the canonical keys from the op table in [AUTHORING-PARTS.md](AUTHORING-PARTS.md); the error's did-you-mean / valid-keys hint names them.

## options-missing-key

- **Symptom:** `is required` — e.g. `cylinder: h is required`, `sweep: path is required`.
- **Cause:** an options-form kernel call omitted a required key.
- **Fix:** supply the key; canonical forms are in the [AUTHORING-PARTS.md](AUTHORING-PARTS.md) op table and KERNEL-CONTRACT.md "Calling convention".

## cylinder-radius-keys

- **Symptom:** `cylinder: pass exactly one of r/d, or r1+r2 / d1+d2`
- **Cause:** mixed or missing radius vocabulary — both `r` and `d`, straight + cone keys together, only one cone end, or `r1`+`d2`.
- **Fix:** straight cylinders take one of `r`|`d` plus `h`; cones take `r1`+`r2` or `d1`+`d2` plus `h`.

The sphere variant is `sphere: pass exactly one of r/d` (same cause and fix).

## box-size-vs-corners

- **Symptom:** `box: pass size or min+max, not both`
- **Cause:** the two `box` forms were mixed in one call.
- **Fix:** either `{size, center?}` (centered in X/Y, base at z=0; `center:true` centers Z too) or `{min, max}` — see [AUTHORING-PARTS.md](AUTHORING-PARTS.md).

## box-center-with-corners

- **Symptom:** `box: center only applies to the size form`
- **Cause:** `center` was passed alongside `min`/`max`, but explicit corners already fix the placement.
- **Fix:** drop `center`, or switch to `{size, center?}` — see [AUTHORING-PARTS.md](AUTHORING-PARTS.md).

## offset-polygon-bad-input

- **Symptom:** `offsetPolygon: need at least 3 points`
- **Cause:** malformed input to `offsetPolygon` — too few points after dedup, or (variant messages) a non-finite `delta`, non-finite coordinates, an unknown `corners` style, or a profile that is neither a point list nor `{outer, holes}`.
- **Fix:** pass a CCW `[[x,y],…]` list (≥ 3 distinct points) or `{outer, holes}`, a finite `delta` in mm, and `corners: "round" | "chamfer" | "sharp"` — see [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Profiles & patterns".

Variant literals under this entry: `offsetPolygon: delta must be a finite number`, `offsetPolygon: coordinates must be finite numbers`, `offsetPolygon: corners must be "round" | "chamfer" | "sharp"`, `offsetPolygon: profile must be a point list, a path contour, or {outer, holes}`.

## offset-polygon-input-self-intersects

- **Symptom:** `offsetPolygon: input polygon self-intersects`
- **Cause:** the input contour crosses itself — the profile is broken before any offsetting happens (checked up front so bad input is not blamed on the offset).
- **Fix:** repair the generating math for the contour; the offset envelope requires simple polygons in and out.

## offset-polygon-collapse

- **Symptom:** `offsetPolygon: offset collapses the polygon`
- **Cause:** the offset consumed the shape — either an inset ate the whole polygon (result area ≤ 0 or fewer than 3 points, `|delta|` past the narrowest half-width; also thrown for a region hole that would vanish), or an offset displaced an edge past its own length so the edge inverts (a large inset, or a large *outset* of a concave profile where `|delta|` exceeds a reflex-adjacent edge — this last case can also depend on `corners`, since `"sharp"` extends edges further than `"round"`/`"chamfer"`).
- **Fix:** reduce `|delta|`, or clamp it from the shape's dimensions before offsetting (see planter.js's wall cap). If a vanishing hole is intended, remove the hole from the region explicitly. Realistic clearances (fractions of a mm) on any profile, and wall insets up to the narrowest feature, never trip this.

## offset-polygon-result-self-intersects

- **Symptom:** `offsetPolygon: offset result self-intersects (reduce |delta| or simplify the profile)`
- **Cause:** the true offset of this shape at this `|delta|` is not a single simple polygon (e.g. insetting a dumbbell past its waist would split it in two) — out of `offsetPolygon`'s envelope.
- **Fix:** reduce `|delta|`, or decompose the profile into separately-offset simple contours.

## cubic-segment-mixes-arc-and-cubic

- **Symptom:** `extrude: <role> segment cannot mix arc (via) and cubic (c1/c2)`
- **Cause:** A path-contour segment carries both `via` (three-point arc) and `c1`/`c2` (cubic Bézier). A segment is exactly one kind.
- **Fix:** Drop `via` for a cubic, or drop `c1`/`c2` for an arc. Use `pathProfile().arcTo(to, via)` or `.cubicTo(to, c1, c2)` to build segments.

## cubic-segment-missing-controls

- **Symptom:** `extrude: <role> cubic segment needs c1 and c2 as finite [x,y]`
- **Cause:** A cubic segment is missing `c1` or `c2`, or a control point is not a finite `[x,y]` (e.g. `NaN`, wrong length).
- **Fix:** Provide both control points as finite `[x,y]`. A cubic Bézier needs two controls between the previous point and `to`.

## arcto-radius-too-short

- **Symptom:** `pathProfile: arcTo r=<r> is shorter than half the chord (<half-chord>) from (<x0>, <y0>) to (<x1>, <y1>) — the smallest arc that can join these points has r=<half-chord> (a semicircle)`
- **Cause:** `pathProfile().arcTo(to, { r, sweep?, large? })`'s `r` is smaller than half the distance between the current point and `to` — no circle of that radius passes through both points.
- **Fix:** Raise `r` to at least half the chord (the message states the exact minimum), or move the endpoint closer. Unlike SVG's arc command, partforge refuses rather than silently scaling `r` up to fit — the model should learn the number it wrote was wrong rather than have it quietly corrected.

## pathprofile-smoothto-refused

- **Symptom:** `pathProfile: smoothTo` starts the error: `pathProfile: smoothTo needs at least one point`, `pathProfile: smoothTo point <i> repeats the point before it`, `pathProfile: smoothTo point <i> must be a finite [x,y]`, or `pathProfile: smoothTo startTangent must not be zero` (also `endTangent`).
- **Cause:** `smoothTo(points, { startTangent?, endTangent? })` draws one cubic from each point to the next, starting at the current point, so it needs at least one point and no point may equal the one before it (point 0 is compared with the current point). A tangent is a direction, so a zero vector has none.
- **Fix:** Drop the point that repeats the one before it (often a list's first point, which is already the current point), pass finite `[x, y]` points, and give a non-zero tangent or leave it out. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`smoothTo`).

## pathprofile-spiralto-refused

- **Symptom:** `pathProfile: spiralTo` starts the error: `pathProfile: spiralTo sweep must be a non-zero finite number of degrees`, `pathProfile: spiralTo sweep must be at most 36000 degrees`, `pathProfile: spiralTo needs exactly one of pitch, endRadius`, `pathProfile: spiralTo pitch or endRadius must be a finite number`, `pathProfile: spiralTo start radius is 0 (the centre is the current point)`, or `pathProfile: spiralTo radius reaches 0 before the sweep ends`.
- **Cause:** `spiralTo(center, { sweep, pitch | endRadius })` starts at the current point, so its start radius is the current point's distance from `center`; `sweep` is degrees (positive counter-clockwise, up to 100 turns); the growth is given once, as `pitch` per turn or as the final `endRadius`. An inward spiral (negative `pitch`, or `endRadius` below the start) that would pass through the centre has no radius left to draw.
- **Fix:** Start the path away from `center` (`pathProfile([r0, 0]).spiralTo([0, 0], …)`), give `sweep` in degrees and exactly one of `pitch`/`endRadius`, and keep an inward spiral's turns × pitch below its start radius. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`spiralTo`).

## pathprofile-spiralto-too-fine

- **Symptom:** `pathProfile: spiralTo cannot hold 0.001 mm on this spiral — reduce pitch or sweep`, or `pathProfile: spiralTo needs more than 20000 segments — reduce pitch or sweep`.
- **Cause:** `spiralTo` draws the spiral as cubics within 0.001 mm of the true curve, halving each 45° span until it fits. A pitch enormous beside the start radius (the radius grows by many times itself in a few degrees) cannot be fitted that closely at all; a long sweep at a large pitch can, but only in more than 20000 cubics, which no later step handles well.
- **Fix:** Reduce `pitch` (or bring `endRadius` closer to the start radius) or reduce `sweep`. A spiral that grows that fast is usually a units slip (a pitch in µm, or a sweep in radians given as degrees); for a long, wide spiral split it into a few `spiralTo` calls only if each one stays within the budget. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`spiralTo`).

## pathprofile-stroke-too-many-pieces

- **Symptom:** `pathProfile: stroke needs more than 100000 curve pieces for this width — simplify the path or its width stops`.
- **Cause:** A stroke with width stops (`stroke([[t, w], …])`) fits each side of the band as cubics, at least one per path segment and per stop inside it, more where the width or the curve changes fast. Past 100000 pieces for the whole outline it is refused rather than built: the result would be too heavy for every later boolean, extrude or export. A constant width has no such limit.
- **Fix:** Draw the path with fewer segments (`smoothTo` or `spiralTo` instead of tens of thousands of `lineTo` points), use fewer width stops, or use a constant width. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`stroke`).

## pathprofile-stroke-refused

- **Symptom:** `pathProfile: stroke` starts the error (or `pathProfile: need ≥1 segment before stroke()`): `pathProfile: stroke width must be > 0 and finite`, `pathProfile: stroke needs at least two width stops`, `pathProfile: stroke stop must be a [t, width] pair`, `pathProfile: stroke stop positions must be within 0 to 1`, `pathProfile: stroke stop positions must increase`, `pathProfile: stroke cap must be "round", "butt" or "square", got …`, `pathProfile: stroke join must be "round", "sharp" or "chamfer", got …`, `pathProfile: stroke has unknown key "<key>" — the keys are cap, join`, `pathProfile: stroke options must be an object`, or `pathProfile: stroke path has no length to outline`.
- **Cause:** `stroke(width, { cap?, join? })` takes a positive width in mm, or a list of at least two `[t, width]` stops with `t` from 0 to 1 by arc length, strictly increasing. Its options are `cap` and `join` only. The path needs at least one segment of non-zero length (a `lineTo` to the start point has none).
- **Fix:** Pass a positive width, or stops like `[[0, 0.5], [0.5, 4], [1, 0.5]]`; spell the cap and join from the lists in the message; draw at least one segment that moves. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`stroke`).

## shape2d-simple-not-single-region

- **Symptom:** `Shape2D.simple: result has N regions, not 1 (use toRegions())`
- **Cause:** `.simple()` was called on a boolean result that is empty or split into multiple disjoint regions (e.g. `intersect` of disjoint shapes, or a `cut` that severs a shape in two).
- **Fix:** Use `.toRegions()` to get the array, or adjust the operands so the result is a single connected region. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "2-D booleans".

## shape2d-distanceto-empty

- **Symptom:** `Shape2D: distanceTo` starts the error: `Shape2D: distanceTo needs two non-empty shapes`, or, rarely, `Shape2D: distanceTo could not measure these shapes`.
- **Cause:** `a.distanceTo(b)` was called with an empty shape on either side — usually a `cut` or `intersect` a parameter drove to nothing. An empty shape has no boundary to measure a gap to. The second message means the measurement produced no finite number (degenerate input).
- **Fix:** Guard with `isEmpty()` before measuring (`if (!b.isEmpty()) gap = a.distanceTo(b)`), or fix the boolean that emptied it. Inside a probe a throw only becomes that probe's `{ error }` entry; a `_probes` gate on it is then unevaluated and withholds `verify.ok`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "2-D booleans".

## shape2d-offset-collapses

- **Symptom:** `Shape2D.offset: offset collapses the shape (reduce |delta|)`
- **Cause:** A negative (inset) `offset` removed more than the shape's half-width,
  leaving no geometry — or the delta is larger than the feature it offsets.
- **Fix:** Reduce `|delta|`, or check the source profile is large enough for the
  inset. Realistic clearances (fractions of a mm) and wall insets up to the
  narrowest feature never trip this.

## shape2d-offset-partial-reflection-residual

- **Symptom:** *(Fixed for positive round offsets in `0.60.0`; the ID remains
  permanent.)* An outward `Shape2D.offset` on a region with a hole could leave a
  residual hole ring after the source counter should have closed.
- **Cause:** A fully eroded source counter could survive the raw offset as a
  locally valid negative loop. Positive-winding cleanup then correctly preserved
  that loop because the defect was introduced before winding classification.
- **Fix:** The round resolver now computes a conservative largest-inscribed-disk
  bound from the source hole and removes a residual counter only when the requested
  dilation has certainly passed its source inradius. Upgrade to
  `partforge >= 0.60.0`. Sharp and chamfer offsets use different structuring
  elements and are not covered by this round-specific gate; continue to verify
  those styles at the production offset and use explicit boolean stages when their
  closing topology is critical.

Searchable phrasings of the same misbehavior: hole doesn't disappear after offset;
pocket not closed by offset; residual hole ring; `.holes.length` still 1 after
growing a shape past the hole's own width.

## shape2d-offset-reflex-cluster-too-much-material

- **Symptom:** *(Fixed in `0.60.0`; the ID remains permanent.)* An inward
  `Shape2D.offset` with clustered reflex corners could retain material outside the
  true eroded shape.
- **Cause:** The old overlap-side trim could extend offset lines to an intersection
  outside the finite extent of one or both segments. The deleted Paper.js
  `resolveSelfRegions` path is not part of the current resolver.
- **Fix:** Overlap-side trimming now requires the intersection to lie within both
  segment extents, and the resulting arrangement is resolved by positive winding.
  Upgrade to `partforge >= 0.60.0`. The regression oracle pins the clustered-reflex
  9-gon chamfer area at approximately `3.553831 mm²`.

## shape2d-offset-waist-not-severed-round-join

- **Symptom:** *(Fixed — kept because IDs are permanent. This pattern no longer
  exists.)* An inward `Shape2D.offset` past the width of a narrow waist used to leave
  the shape connected (or add a spurious blob where the waist was) under
  `corners: "round"` or `"chamfer"`, while `"sharp"` split it correctly. The entry's
  own witness now behaves: a 30×10 dumbbell with a 2-wide waist at `delta` −2 severs
  into **two** regions under all three joins — 72.346873 round, 74.000000 chamfer,
  72.000000 sharp — against the three regions and 97.258 the round join used to give.
- **Cause:** The waist recovery it described (`splitAtDuplicateEdges` in
  `contour-offset.js`) matched a pair of duplicate, exactly-collinear edges, so it only
  ever handled rings made entirely of straight lines; a round or chamfer join left an
  arc or bevel chord at the pinch with no duplicate edge to cut. That function no longer
  exists anywhere in `src/` — the whole boolean/heuristic cleanup path was replaced by
  the winding resolver (`geometry/contour-winding.js`), which computes the
  positive-winding region of the raw outline directly and severs a pinched waist as an
  ordinary consequence of that, with no per-shape recovery and no join casing.
- **Fix:** Nothing to work around; the advice this entry used to give ("use
  `corners: "sharp"` to split") is obsolete and was making callers change corner style
  for no reason. If a region count still looks wrong after an inward offset, see
  [shape2d-offset-winding-chain-incomplete](#shape2d-offset-winding-chain-incomplete)
  and the parked cases in [KERNEL-CONTRACT.md "Offset: known
  limitations"](KERNEL-CONTRACT.md#offset-known-limitations).

## shape2d-offset-kissing-ring-passes-validation

- **Symptom:** *(Fixed in partforge 0.59 — kept because IDs are permanent.)* Two
  rings produced by the same `Shape2D.offset` call — two eroding holes that grew into
  each other, or a hole that eroded out through its own outer — used to come back
  still separate and overlapping, and extruded to *solid* material inside the pocket
  or a tab of material hanging off the outline.
- **Cause:** The offset validator's ring-crossing test only looked for transversal
  crossings, so two rings that interfere along a shared collinear edge (which is what
  a sharp join produces) registered as fine; and its hole-containment test sampled a
  single point of the hole ring, which stays inside even when most of the ring has
  escaped. The cleanup stage then self-united everything under one even-odd compound,
  where a doubly-covered region cancels back to solid instead of merging.
- **Fix:** Upgrade to partforge ≥ 0.59, where `ringsCross` also tests collinear
  overlap, hole containment tests the whole ring, and cleanup unites the outers and
  *subtracts* the united hole rings. Nearby holes now merge into one hole and a
  near-edge hole is clipped by its eroded outer. If a ring count still looks wrong
  after an inward offset, see
  [shape2d-offset-waist-not-severed-round-join](#shape2d-offset-waist-not-severed-round-join).

## shape2d-offset-winding-chain-incomplete

- **Symptom:** `contour-winding: could not chain offset boundary (incomplete intersection
  set)` thrown from `Shape2D.offset` (or `offsetPolygon`) after a raw offset self-overlaps
  at a narrow pinch.
- **Cause:** *(Known corpus fixed in partforge 0.60, fold-apex case in 0.68.1; ID retained
  permanently.)* The resolver
  used to classify every boundary piece from one fixed midpoint probe. At a narrow cell that
  probe could cross a nearby non-incident edge, read the wrong winding on both sides, and
  drop a real continuation. Fully eroded round text counters were a separate upstream cause:
  their raw offset could retain a negative pocket even under a correct Positive fill. A third
  cause survived to 0.68.1: at a hairpin fold the antiparallel return branch is the probe
  anchor's immediate ring neighbour, which the clearance measurement blanket-excluded as
  incident geometry — the probe stepped across the fold and kept an interior piece
  (italic-sheared whole-word text was the reproduction).
- **Fix:** Upgrade to partforge ≥ 0.68.1. The classifier chooses among deterministic
  interior samples by local boundary clearance, caps its probe distance accordingly, and
  counts a fold-back neighbour edge (direction reversed against the anchor's) as an
  obstruction rather than incident geometry.
  Positive round offsets also decide counter collapse from the source hole's inradius before
  generating a raw outline. On the committed 36,090-offset corpus
  (`node scripts/offset-rates.mjs`), chain failures before the retry ladder are
  0 round / 1 chamfer / 1 sharp and **zero remain after it**; the full glyph matrix,
  including `"Scott"` through +3, has no throw or topology divergence.

  The literal error remains intentionally loud if a new pathological arrangement defeats
  every retry rung. If it appears on ≥0.68.1, report the profile, delta, and corner style so it
  can become a deterministic fixture. Reducing `|delta|` or simplifying nearly coincident
  features is a temporary workaround; changing corner style is not a reliable general fix.

## fillet-chamfer-radius-does-not-fit

- **Symptom:** *(partforge ≥ 0.69 — a WARNING, no longer a throw.)* `filletProfile: corner <i> at (<x>, <y>): r=<r> does not fit — clamped to <m>` (or `chamferProfile: … dist=<d> does not fit — clamped to <m>`) from `Shape2D.fillet`/`.chamfer` or the free `filletProfile`/`chamferProfile` functions, and the corner comes back rounded at `<m>` rather than at what was asked for.
- **Cause:** The requested radius/distance exceeds what the corner's adjacent edges (or curved neighbor) can hold before the tangent point runs past the segment's own end.
- **Fix:** Usually nothing — the clamp is the designed degrade, and `<m>` is the largest magnitude that corner can hold. It throws only when a corner admits **no** valid magnitude at all. If the exact radius is functionally required (a bearing seat, a mating fit), the part must give the corner longer edges or select fewer corners; assert it in a `verify` block rather than trusting the request. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Editing profiles".

Variant literal for a curve-adjacent corner: `filletProfile: corner <i> at (<x>, <y>): r=<r> does not fit against the curved segment — clamped to <m>` (`chamferProfile: … dist=<d> …` for chamfer). Its ceiling is bisected rather than closed-form, and the residual throw (`could not fit r=<r> against the curved segment; max ≈ <m>`) survives for a corner where the solver finds no valid radius at all.

## fillet-chamfer-corners-overlap

- **Symptom:** *(partforge ≥ 0.69 — normally a WARNING now.)* `filletProfile: corner <i>: r=<r> overruns the edge it shares with a neighbouring corner — clamped to <m>`. The throw `filletProfile: corners <i> and <j> overlap on segment <k> (reduce r)` survives only as a backstop, when eight successive back-off passes still cannot fit the pair.
- **Cause:** Two adjacent selected corners each claim more of the edge between them than it has — their combined setbacks exceed the segment's length (or curved arc-length span).
- **Fix:** Usually nothing — both corners are scaled down until they fit (exactly, in one step, on a straight shared edge; geometrically on a curved one). Fillet/chamfer only one of the two corners if you would rather keep the other's full radius. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Editing profiles".

## profile-query-needs-single-contour

- **Symptom:** `profilePointAt: pass a single contour (use region.outer / region.holes[i])` (same shape from `profileLength`/`profileTangentAt`, with their own name in place of `profilePointAt`).
- **Cause:** The arc-length queries (`profileLength`, `profilePointAt`, `profileTangentAt`) are single-contour by nature, and a `{outer, holes}` region or region array was passed instead of a specific contour.
- **Fix:** Pass `region.outer` or `region.holes[i]`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Editing profiles" polymorphic input contract.

## validate-profile-regions-overlap-or-nest

- **Symptom:** `regions overlap or nest — merge with union() or make it a hole` in a `validateProfile(...).issues` entry (`type: "nesting"`) — reported, never thrown.
- **Cause:** Two regions in the profile occupy overlapping area without one being declared a hole of the other.
- **Fix:** Union the two regions into one shape, or restructure the overlapping region as a `holes` entry of its container. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Editing profiles" — run `validateProfile` after mutations.

## extrude-empty-shape2d

- **Symptom:** `extrude: the profile Shape2D is empty — nothing to build (a cut/intersect may have removed everything; guard with .isEmpty())` (or the `revolve:` twin), often only at certain parameter values.
- **Cause:** A 2-D boolean chain legitimately produced an empty shape — an `intersect` of disjoint shapes, or a `cut` that removed everything — and the part handed it to `extrude`/`revolve`. Both backends reject this identically; a silently empty solid would just move the mystery downstream (missing geometry, failing `verify` volume gates).
- **Fix:** If the emptiness is a surprise, check the boolean operands' placement (`boundingBox()` on each side). If it's a legitimate vanishing feature (a parameter can drive it to nothing), guard the materialization: `if (!pocket.isEmpty()) body = body.cut(pocket.extrude({ h }))`. See [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md) § "Empty shapes".

## curve-fill-resolved-hole-uncontained

- **Symptom:** `curve-fill: resolved hole has no containing outer`
- **Cause:** paper.js returned an unexpected or numerically degenerate path topology for the supplied font outline; the resolver refuses to attach the hole to an arbitrary outer.
- **Fix:** reduce or normalize degenerate font contours, confirm the correct CFF/TrueType fill rule was selected, and add the glyph as a focused `curve-fill.test.js` regression before changing resolver tolerances.

## animation-plays-choppy

- **Symptom:** An animation stutters or updates a few times a second instead of smoothly; `?debug` shows `rebuilt` counts climbing during playback.
- **Cause:** A track drives a param `build()` reads (that rebuilds at worker cadence — except through a trailing translate/rotate, which the viewer still re-poses by delta), a param a querying `build()` reaches only through `derive`, or a `place()` the probe cannot read (it queries the solid or passes a function), so every frame is a worker rebuild instead of a matrix pose.
- **Fix:** Run `npx partforge lint <part>` — the `animation-track-rebuilds` note names the track and says which case it is. Restructure so the param is read only by `place()` (a rigid translate/rotate of its argument, reading `p`/`d`), give values computed in `derive` from the param their own `derive` group, or accept best-effort playback if geometry morphing is the intent. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Animations".

## phantom-edges-on-curved-surface

- **Symptom:** edge lines or hard-shaded patches appear scattered on a smooth
  curved surface (a sphere, fillet, or blend) in the viewer or in `render` PNGs.
- **Cause:** the mesh reached the viewer without kernel `normals`/`edges`, so a
  consumer fell back to dihedral-angle guessing on coarse preview tessellation.
- **Fix:** the backend's `toMesh` must return analytic normals and filtered
  feature edges ([KERNEL-CONTRACT.md](KERNEL-CONTRACT.md) "Shading intent") —
  fix the backend or payload plumbing; do not tune viewer angle thresholds.

## faceted-loft-previews-smooth

- **Symptom:** an intentionally faceted loft (low-side-count rings) previews
  smooth-shaded, but exports/prints show flat facets.
- **Cause:** the loft's shading policy resolved to smooth — a `shading:
  "smooth"` hint, `ruled: false`, rings with 32+ sides, or (for curve/resample
  rings) the smooth-shaded section came from a smoothly tessellated contour
  span — arcs/Béziers shade smooth per SECTOR, while sharp corners and
  silhouette-kink rings flat-shade with a dividing line.
- **Fix:** pass `shading: "faceted"` to `k.loft` (or drop the smooth-implying
  option) per [AUTHORING-PARTS.md](AUTHORING-PARTS.md) shading-intent note.

## stroke-region-needs-one-ring

- **Symptom:** passing a `pathProfile(…).stroke(…)` result to `k.prism({ points })` throws `prism: points is a region { outer, holes } — pass region.outer, or use k.extrude({ profile }) for a region` (lint reports the same words as `invalid-op-options`); to `k.sweep({ profile })`, `sweep: profile2D must be an array of ≥3 [x,y] points`; to a `k.loft` ring, `loft: ring 0 needs polygon:[[x,y],…] (≥3 points), a curve contour, a Shape2D, or sides+radius shorthand`. Or a stroked loop builds solid, its hole filled in.
- **Cause:** `stroke()` returns a region `{ outer, holes }`, and `prism`, `sweep` and `loft` take one ring, not a region. Passing `region.outer` works, but only an open path's stroke has no holes; a loop's stroke is a ring with a hole, and `region.outer` alone drops it.
- **Fix:** Give `prism`/`sweep`/`loft` `region.outer` when `region.holes` is empty. For a stroke with a hole use `k.extrude({ profile: region, h })` or `k.shape2d(region).extrude({ h })`, which keep the hole. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" ("Where a stroke goes").

## loft-ring-multi-region-shape2d

- **Symptom:** `loft: ring 0 is a Shape2D with 2 regions — a loft ring must be a single closed outline (union the regions into one, or loft each separately)`
- **Cause:** the Shape2D handed to a loft ring holds several disjoint outlines (usually the result of a union that never overlapped).
- **Fix:** loft each region as its own solid and union the lofts, or rebuild the profile so the outlines actually merge into one. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`loft` rings).

## loft-ring-has-holes

- **Symptom:** `loft: ring 0 has holes — loft rings must be hole-free outlines (cut the holes from the lofted solid instead)`
- **Cause:** the ring Shape2D has an inner contour (a `.cut()` inside the outline). Lofting hole tunnels needs its own correspondence and is not supported.
- **Fix:** loft the outer outline, then `.cut()` a second loft (or an extrusion) of the hole profile from the solid. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Geometry: the kernel / `Solid` API" (`loft` rings).

## loftsmooth-corner-count-mismatch

- **Symptom:** `loftSmooth: every section must have the same corner count — section 1 has 0, section 0 has 2`
- **Cause:** one section carries a `sharp` list (or is a curve contour with corner joints) and another doesn't — every control section must resolve to the same corner count `m` (tagged or implicit), so correspondence across sections is unambiguous.
- **Fix:** tag the same corners on every section (or none) — a curve section's corners come from its own line/arc joints, so match that count with `sharp` on the point sections it lofts alongside. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md)'s `k.loftSmooth` row.

## loftsmooth-closed-needs-manifold

- **Symptom:** `loftSmooth: closed:true loops are only supported on the Manifold backend`
- **Cause:** the part routed to OCCT — STEP export, or an explicit `meta.backend: "occt"` — and `closed: true` loft loops aren't supported there, same restriction as `k.loft`'s `closed`.
- **Fix:** drop `closed` for a part (or sub-part) that needs STEP export, or keep it mesh-only (no STEP, no `meta.backend: "occt"`). See the `loftSmooth` row in [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md).

## loftsmooth-looks-faceted

- **Symptom:** a `loftSmooth` solid shows flat facets around the cross-section, in preview or in STEP, even though nothing errored.
- **Cause:** `samples` governs curve-*fit* resolution — how many cubic-Bézier spans the emitted ring is cut into — not a facet count, on **either** backend. A B-rep kernel lofts each span as one exact curve edge, so STEP is curve-exact around every ring regardless of `samples`; too few spans just means the fit follows the control sections less faithfully (a visible corner or fast bend flattens). A mesh kernel doesn't facet one triangle per span either — `k.loft`'s curve mode adaptively subdivides each span by curvature at the shared `LOFT_SEGS = 64` budget (`loft-rings.js`'s `segNaturalCount`/`sampleBezier`), so around-ring facet density comes from that curve LOD, and rises with `samples` only because more spans means more things to subdivide, not proportionally.
- **Fix:** raise `samples` (default `max(64, largest section)`, clamp ≤ 2048). If the banding runs along the spine instead, raise `stations`. See the `loftSmooth` row in [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md).

## loftsmooth-zero-perimeter-arc

- **Symptom:** `loftSmooth: a control section has zero perimeter`
- **Cause:** two sharp-tagged vertices (or two contour corners) in the same section are numerically coincident, so the arc between them has zero length — e.g. tagging *both* ends of a closed NACA trailing edge, whose closure coefficient already brings them to the same point (or the same point after a per-section `rotate`). This also fires for the v1 meaning of the message: a genuinely degenerate section.
- **Fix:** tag only one of the coincident vertices as the corner (see `src/parts/propeller.js`'s `sharpTE` comment for why a second tag there would create exactly this zero-length arc). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md)'s `k.loftSmooth` row.

## loftsmooth-stations-out-of-range

- **Symptom:** `loftSmooth: stations must be 2…1024 (or "controls")` — an explicit `stations` was rejected.
- **Cause:** `stations` is clamped to 2…1024 (a preview/export density guard); a non-integer, non-finite, or out-of-range value throws. The default (8 per span + 1 open, 8 per section closed) caps itself at 1024, so omitting the option never trips this.
- **Fix:** pass an integer in 2…1024, or omit `stations` for the capped default. More rings than 1024 along the spine is a density smell — the surface is already spline-smooth between stations; raise `samples` instead if the banding is around the ring. See the `loftSmooth` row in [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md).

## loftsmooth-samples-out-of-range

- **Symptom:** `loftSmooth: samples must be 8…2048` — an explicit `samples` was rejected.
- **Cause:** `samples` is clamped to 8…2048. The default `max(64, largest section)` caps itself at 2048, so omitting the option never trips this — even when a control section has more than 2048 points.
- **Fix:** pass a `samples` value in 8…2048, or omit it for the capped default — and thin any control section above ~2048 points: `loftSmooth` interpolates a smooth outline through sparse control points, so sections that dense defeat the sparse-sections design (pass the dense rings straight to `k.loft` instead). See the `loftSmooth` row in [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md).

## loftsmooth-guide-misses-section

- **Symptom:** `loftSmooth: guide 0 must touch every section, but passes 3.00 mm from section 0 (guide at [13.00,0.00], nearest outline point [10.00,0.00] at z 0)`
- **Cause:** a guide is a curve the surface runs along, so it has to meet the outline of every control section at that section's `z`. The outline is the one after the section's own `rotate` and `scale`, and an untagged corner of a point section is rounded by the spline.
- **Fix:** move the guide's point at that `z` to the nearest outline point the message names, or add a guide point there if it has none. To change the width between sections, move the guide's other points; to change it at a section, change the section. See "Smooth organic lofts" in [AUTHORING-PARTS.md](AUTHORING-PARTS.md).

## loftsmooth-path-too-tight

- **Symptom:** `loftSmooth: the path bends too tightly for the section near [12.0, 0.0, -3.0]: its radius there is 8.0 mm and the section reaches 12.0 mm toward the inside; widen the bend or shrink the section`
- **Cause:** with a `path`, each section stands square to it. Where the bend's radius is smaller than the section's reach toward the inside of the bend, neighbouring sections cross and the surface folds through itself. Two path points very close together, or one off the line of its neighbours, make such a bend by accident.
- **Fix:** widen the bend, shrink the section there, or draw the outline further to the outside of the bend. If the path should be gentle there, remove or move the stray point the message is nearest to. See "Smooth organic lofts" in [AUTHORING-PARTS.md](AUTHORING-PARTS.md).

## loftsmooth-wall-undercut

- **Symptom:** build warning `loftSmooth: startTangent "wall" spreads outward onto section 0, but section 1 reaches past it, so the surface undercuts there; …` (or the same for `endTangent`), often with a pinched or lipped base in the render.
- **Cause:** a wall end fans out from the neighbouring section to the wall section, so the wall section is the flare's outer edge. Where it is no larger than its neighbour there is nothing to fan out to.
- **Fix:** make the wall section larger than its neighbour on every side (the difference is the flare's reach), or move the neighbour back over it.

## duplicate-preset-name-throws

- **Symptom:** `duplicate preset name across sections:` thrown from verify/measure, naming the repeated preset (e.g. `duplicate preset name across sections: "Compact"`).
- **Cause:** The same preset name is declared twice — once via the legacy `presets` field, once as a `{ type: "preset" }` node, or twice within either.
- **Fix:** Rename one of them; `npx partforge lint` reports it statically as `duplicate-preset-name` before verify ever runs. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Rule catalog".

## when-condition-never-true

- **Symptom:** A control, group, preset, readout, or section with a `when` condition never appears, with no error anywhere.
- **Cause:** The condition references a key `defaults` doesn't declare (reads `undefined`, which every comparison treats as false) or a typo'd operator (`evalWhen` treats an unrecognized operator as false too).
- **Fix:** Run `npx partforge lint` — `when-key-not-in-defaults` or `when-unknown-operator` names the offending key or operator. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Rule catalog".

## readout-shows-em-dash

- **Symptom:** A `{ type: "readout" }` control renders "—" forever, no matter what the other controls are set to.
- **Cause:** The readout's `derivedKey` names a key that no `derive()` group actually produces.
- **Fix:** Name a key a `derive` group returns, or add that key to `derive`; `npx partforge lint` warns via `readout-unknown-derived-key`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Rule catalog".

## select-default-unreachable

- **Symptom:** The panel opens showing a `select`/`radio` value the control can never be set back to by interacting with it.
- **Cause:** `defaults[key]` is not among the control's `options` values — often a value-type mismatch (`12` is not `"12"`).
- **Fix:** Add the default to `options`, or change the default to one of the existing options; `npx partforge lint` errors via `select-default-not-in-options`. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Rule catalog".

## screw-thread-vanishes-on-occt

- **Symptom:** a threaded part previews correctly but its STEP export is a plain
  cylinder, or a valid-looking but implausibly small STEP file (~2 KB, a few
  dozen entities, where a real thread is megabytes) that opens with no solid
  geometry; on the OCCT backend the union of a thread with a core returns
  exactly the core's volume, or `0`, with no error thrown.
- **Cause:** the thread was built as a thin sub-pitch helical sliver and unioned
  onto a core. OCCT's boolean fails on a near-self-touching swept operand and
  silently returns the other operand — or nothing — rather than throwing.
- **Detected:** since partforge 0.110 the boolean result gate refuses both
  outcomes instead of shipping them — `boolean result invalid: union dropped an
  operand` when the core comes back alone
  ([boolean-dropped-operand](#boolean-dropped-operand)), `… produced an
  impossible result` when nothing does
  ([boolean-impossible-result](#boolean-impossible-result)). The fix below is
  unchanged; the symptom is now a build error naming it.
- **Fix:** build the thread in the **periodic** form instead — a profile spanning
  exactly one `pitch` with equal first and last radius encloses the axis, so
  `k.screwSweep` yields the whole threaded body with no boolean at all. See
  [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Helical & threaded features".

The hazard is specific to that sliver-riding-a-core shape, not to unions
involving screw geometry in general: a filled periodic `screwSweep` rod
unioned with an unrelated solid — a bolt head, say — booleans correctly. A
measured rod (585.545) unioned with a head (804.248) returned 1324.732 —
inside the geometrically expected range, not the bare-rod or empty-solid
signature above. It's the thin near-self-touching sliver that OCCT's boolean
mishandles, not screw geometry as such.

## occt-bbox-too-large-on-twist

- **Symptom:** `solid.boundingBox()` inside a `build()` reports a solid far larger
  than it is — on a twisted solid (`extrude`/`prism` with `twist`, or
  `k.screwSweep`) whose true max radius is 5, OCCT reports **7.209** where
  Manifold reports **5.000** — so anything placed off that query lands ~44% too
  far out in the STEP export while the preview looks right. The axial extent is
  exact; it is the twisted directions that inflate.
- **Cause:** OCCT derives the bounding box of a twisted B-spline surface from its
  **control hull**, not from the surface. The control points of a twisted section
  bow outward, so the box is a valid outer bound but a loose one. Volume and the
  meshed surface are exact; only the bbox query is loose.
- **Fix:** don't place geometry off `solid.boundingBox()` on a twisted solid —
  compute the extent from the parameters that built it (they are right there in
  `p`/`d`), or bound the twisted part with an untwisted proxy solid.

**The `measure` / `verify` gate is not affected**: `src/framework/oracle/measure.js`
takes its bbox from `bounds(mesh.positions)` — the meshed surface — never from
`solid.boundingBox()`, so `bbox` assertions read 5.000 on both backends. The
exposure is a `build()` that queries a twisted solid's box itself, which is the
normal idiom for placing something relative to a solid and now silently disagrees
between the Manifold preview and the OCCT STEP export.

## import-mesh-not-solid

- **Symptom:** `import "<name>": mesh is not a solid after repair (<n> open edges) — repair it in a mesh tool or re-export watertight (<reason>)` thrown while registering a part's `imports` on the Manifold backend — the trailing `(<reason>)` always appears (it wraps the underlying Manifold error, e.g. `non-manifold edge` or `empty result`), never omitted.
- **Cause:** Basic repair (vertex merge + winding/orientation fix) couldn't close the mesh into a solid — the source STL/3MF has an open shell, missing faces, or another defect beyond what v1's repair pass attempts. The open-edge count and the wrapped `<reason>` in the message together narrow down the gap.
- **Fix:** Close the mesh in a dedicated mesh-repair tool, or re-export it watertight from the tool that produced it; there is no in-framework hole-filling/remeshing. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Importing geometry (STEP/STL/3MF)".

## import-unrecognized-format

- **Symptom:** `unrecognized import format for "<path>" — use a .step/.stl/.3mf extension or non-empty bytes` (the `for "<path>"` clause is omitted for a bytes/thunk source with no path) thrown while resolving a part's `imports`.
- **Cause:** Format detection couldn't identify the source: no `.step`/`.stp`/`.stl`/`.3mf` extension on a URL/string source, and the bytes are empty or start with neither a STEP header (`ISO-10303-21`) nor a zip signature (3MF) — the ASCII/binary STL fallback needs non-empty bytes too.
- **Fix:** Give the source a recognized extension, or make sure inline/fetched bytes are non-empty and actually STEP/STL/3MF content. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Importing geometry (STEP/STL/3MF)".

## import-unknown-name

- **Symptom:** `import: unknown import "<name>"` — declare it in the part's `imports` field — thrown from a build, identical text on both backends.
- **Cause:** `k.import(name)` was called with a name that isn't a key in the part's `imports` field — a typo, or the declaration was never added. Same failure shape as `text2d`'s unknown-font error.
- **Fix:** Add the name to `imports`, or fix the typo. `npx partforge lint <part>` catches this statically, in microseconds, before any kernel boots (`import-unknown-name`). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Importing geometry (STEP/STL/3MF)" and § "Linting" (Rule catalog → Geometry imports).

## import-mesh-on-occt

- **Symptom:** `import "<name>": STL/3MF imports need the Manifold backend — this build routes to OCCT (shell or meta.backend, or a fillet/chamfer rerouted for an unsupported edge class); use the mesh import from a Manifold-routed build` thrown from a build calling `k.import(name)`.
- **Cause:** STL/3MF imports are mesh geometry; mesh-to-B-rep conversion is never attempted, so a declared mesh import registers as an unusable error entry wherever the routed kernel is OCCT — thrown lazily, at the `k.import()` call inside `build`, not when the import is registered (registration itself never throws — see "Registration is total; errors are lazy" in [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Importing geometry (STEP/STL/3MF)").
- **Fix:** Per-sub-part Manifold/OCCT coexistence is a **browser-preview-only** convenience — `npx partforge lint`/`measure`, and any single-worker export (STL/STEP/3MF), route by `detectBackend`, the **max over every sub-part**, so a mesh import still fails there even while sitting on a nominally Manifold-routed sub-part, as long as some OTHER sub-part in the same part routes to OCCT (a `shell` call or `meta.backend: "occt"` statically; since contract v3 a `fillet`/`chamfer` routes only at runtime, when its edge class falls outside the mesh blend — see mesh-fillet-unsupported-edge, below). Putting the import on a Manifold sub-part only helps the live preview; it does not clear this error. Pick one: split the mesh-importing sub-part out into its **own separate part** (a different `PartDefinition`) that has no OCCT-only ops, replace the source with a STEP file instead (STEP tessellates transparently on Manifold via the crossover — see import-step-tessellation-failed, below), or drop the CAD-only op / `meta.backend` pin so the whole part routes to Manifold. `npx partforge lint <part>` catches an extension-detectable case statically, before any kernel boots (`import-mesh-on-occt`).

## import-step-tessellation-failed

- **Symptom:** `STEP import tessellation failed to satisfy the import — see console` in the browser (a build's status/error), or `step tessellation thread exited <n>` from a failed Node CLI/test run.
- **Cause:** A STEP import used on the Manifold backend needs OCCT-tessellated triangles first (the "crossover" described in [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Importing geometry (STEP/STL/3MF)"). This hop is meant to self-heal — the browser worker requests a `tessellate-imports` job from the OCCT worker, Node hops through a `node:worker_threads` isolate (the two WASM kernels may never share a process) — but it surfaces here when the tessellation either delivered a mesh whose digest didn't match what Manifold now expects (a genuinely broken state, not a retry loop) or the worker/thread exited without completing.
- **Fix:** This should be rare and self-resolving on the next build; if it persists, confirm the STEP file parses under OCCT on its own (e.g. `meta.backend: "occt"` temporarily, or `npx partforge measure` against an OCCT-routed copy of the part) to rule out a malformed STEP file, and check the console/thread output for the underlying tessellation error being wrapped.

## asset-url-no-module-base

- **Symptom:** `Failed to construct 'URL': Invalid URL` (Node: `TypeError: Invalid URL`) as the part module loads — before any build runs — on a part that declares a `vectors`, `fonts`, `imports` or `images` source as `new URL("./…", import.meta.url)`.
- **Cause:** The host loaded the part's source from somewhere with no folder to resolve `./…` against — a `data:` or `blob:` URL, or one bundled module made from a part's file tree — so `import.meta.url` is not a hierarchical base and the `URL` constructor throws.
- **Fix:** Declare the source in a form that needs no base: a vector document as the parsed object itself — `import plate from "./assets/plate.vector.json" with { type: "json" }`, then `vectors: { plate }`, where a bundler inlines that import (an unbundled `data:`/`blob:` module cannot import `./…` either, so write the object in the part) — or, for a file the host stores, the host's own asset token. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Vector geometry" ("A source may also be the parsed file itself").

## kernel-chunk-import-failed

- **Symptom:** `Failed to fetch dynamically imported module:` followed by a kernel chunk's URL (`manifold-3d`, `manifold-backend`, `replicad`, `replicad_single`), on a build or export, and on every later job in that worker.
- **Cause:** The download of a JavaScript chunk the kernel boot imports was cut off. The worker boots again on each job ([KERNEL-CONTRACT.md](KERNEL-CONTRACT.md) § "Worker rebind"), but the browser's module map remembers the failed import, so the retry never reaches the network. A failed `.wasm` download does not do this: it recovers on the next job.
- **Fix:** Replace the worker (a host-level retire, or a page reload). A new worker has its own module map and fetches the chunk again.

## vector-unknown-name

- **Symptom:** `vector2d: unknown vector "` followed by the name and — declare it in the part's `vectors` field — thrown from a build calling `k.vector2d(name)`.
- **Cause:** `k.vector2d(name)` was called with a name that isn't a key in the part's `vectors` field — a typo, or the declaration was never added. Same failure shape as `text2d`'s unknown-font error and `k.import`'s unknown-name error.
- **Fix:** Add the name to `vectors`, or fix the typo. `npx partforge lint <part>` catches this statically, in microseconds, before any kernel boots (`vector-unknown-name`). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Vector geometry" and § "Linting" (Rule catalog → Vector geometry).

## vector-size-required

- **Symptom:** `a size is required for artwork units` — with the declared `vectors` name in front of it (`vector2d: "logo" a size is required …`) — pass one of `{ width }`, `{ height }`, or `{ fit }` in millimetres — thrown from a build calling `k.vector2d`.
- **Cause:** The named document is `units: "artwork"` and the call passed none of `width`, `height`, or `fit`. Artwork coordinates carry no physical meaning (an SVG `viewBox` unit is not a length), so there is no safe default to fall back on — a deliberate asymmetry with `k.text2d`, whose `size` can default because a cap height is a real measurement. A `units: "mm"` document never raises this: its coordinates already are millimetres, so it places at scale 1 with no size option at all.
- **Fix:** Pass exactly one of `width`/`height`/`fit`, in millimetres — or, if the file's coordinates really are millimetres, re-author it with `"units": "mm"` and drop the size option entirely (do not do both: see vector-mm-shapes-misscaled below). `npx partforge lint <part>` catches an options-literal call statically (`vector-size-missing`) before any kernel boots. The in-app lint job catches it too, once the vector file has been fetched — it reads only already-resolved documents, so lint stays instant and offline, and this rule is silent until the first build has loaded the artwork. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Vector geometry" and [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Units".

## vector-size-options-conflict

- **Symptom:** `pass only one of width, height, or fit` — led by the declared `vectors` name (`vector2d: "logo" pass only one of …`) — followed by the ones that were passed — e.g. `— got width, fit` — thrown from a build calling `k.vector2d`.
- **Cause:** Two or more size options in one call. Scaling is always uniform, so a second option would either be ignored or contradict the first; rather than silently preferring one, the op refuses. (Earlier revisions silently preferred `width`, then `height`, then `fit`.)
- **Fix:** Keep the one you meant. `fit` sizes the longer extent of the artwork's tight bounding box, `width`/`height` the named axis; all three scale uniformly, so one is always enough.

## vector-align-invalid

- **Symptom:** `align must be ` followed by the three legal values and the one that was passed — e.g. `vector2d: "logo" align must be "left", "center", or "right" — got "centre"`, or the vertical twin `vector2d: "logo" valign must be "bottom", "middle", or "top" — got "centre"`. Thrown from a build calling `k.vector2d`.
- **Cause:** A typo in `align` or `valign`. The British spelling `"centre"` is far and away the most common; so is reaching for `"middle"` on the horizontal axis or `"center"` on the vertical one, which are each the *other* axis's word. `k.vector2d` refuses rather than falling through to its default, because every value that fails all three comparisons would otherwise silently land the artwork where the caller never asked for it. (The Symptom literal is deliberately `align must be `, without a leading word: `valign must be …` contains it, so one entry routes both messages. Do not "fix" it to `align must be "left"`.)
- **Fix:** Use one of the values the message lists — horizontal is `"left"`/`"center"`/`"right"`, vertical is `"bottom"`/`"middle"`/`"top"`. Omit the option entirely to get the default, which differs by units: an `"artwork"` document re-centres (`center`/`middle`) because its coordinates mean nothing, and an `"mm"` document does not translate at all, because its coordinates already say where the drawing sits. See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Units".

## vector-size-not-positive

- **Symptom:** `must be a positive number of millimetres`, led by the option's own name and the declared `vectors` key — e.g. `vector2d: "logo" width must be a positive number of millimetres`. Thrown from a build calling `k.vector2d`.
- **Cause:** The `width`, `height`, or `fit` option was present but not a finite number greater than zero — `0`, a negative, `NaN`, `Infinity`, or a string. The usual source is arithmetic on a parameter that can reach zero (a slider whose `min` is `0`, or a subtraction that can go negative), not a literal.
- **Fix:** Clamp or floor the expression that produces the size, or give the driving control a `min` above zero. Note that the option is only read when it is non-`null`: to mean "no size", leave it out (or pass `null`/`undefined`) rather than passing `0` — see vector-size-required for what happens then, which depends on the document's `units`.

## vector-artwork-no-extent

- **Symptom:** `to size against`, led by the axis — e.g. `vector2d: "logo" artwork has no width to size against`, or `… has no extent to size against` for a `fit` call. Thrown from a build calling `k.vector2d`.
- **Cause:** The geometry being sized is degenerate on the requested axis: its tight bounding box has (near) zero width, height, or overall extent, so there is nothing for the scale factor to divide by. Usually a document whose contours are collinear or coincident, or a `{ shape }` call naming a shape that is a single flat line. It is not a units problem — an `"mm"` document with a size option hits it just as readily.
- **Fix:** Size against the axis the artwork actually has (`height` instead of `width`, or `fit`, which uses the longer extent), or fix the geometry — a contour that measures zero on an axis is nearly always a drawing mistake rather than an intentional one. `npx partforge measure <part>` prints the bbox, which names the collapsed axis immediately.

## vector-invalid-document

- **Symptom:** `vector2d: "` followed by the declared `vectors` name and a validation complaint — a bad `format` or `version`, a contour with no `kind` or an unknown one, a malformed `"path"` contour or segment (missing `start`, too few segments, an `arc` with no `through`, a `cubic` missing `c1`/`c2`, a non-numeric coordinate), a primitive with a bad `center`/`r`/`width`/`height`, a shape that is neither a region array nor a `{ role, regions }` object, an unknown `role`, a `bbox` that disagrees with the geometry, or (a different message, same `vector2d: "<name>"` lead) `vector2d: "<name>" is not valid JSON — <parse error>` — thrown while resolving a part's `vectors`, before `build` even runs.
- **Cause:** The stored document isn't a well-formed `partforge-vector` file. The single most common case for the "is not valid JSON" variant: `vectors` points at the raw `.svg` file instead of an ingested `.vector.json` — an SVG document is not JSON at all, so it fails to parse before validation ever gets a chance to name a more specific problem.
- **Fix:** If the message says "is not valid JSON," check the source points at the ingested `<name>.vector.json`, not the original `.svg` — re-ingest with `partforge/ingest` (or `npx partforge ingest <file.svg> --out <file.vector.json>`) if you don't have it yet. Otherwise the message names the shape, the 1-indexed region, the role (`outer` / `hole n`), and where applicable the 1-indexed segment, so the fix is a single edit. Several specific cases have their own entries below (vector-units-missing, vector-stale-regions-array, vector-rect-radius-too-large). See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) for the full schema and what each field means.

## vector-units-missing

- **Symptom:** `file has no valid ` followed by `units` and the value found — e.g. `vector2d: "logo" file has no valid \`units\` (undefined) — \`units\` must be "mm" … or "artwork" …` — thrown while resolving a part's `vectors`, before `build` runs.
- **Cause:** The document has no `units` field, or one that is neither `"mm"` nor `"artwork"`. `units` is required and has no default: millimetre coordinates place as authored, artwork coordinates have no physical meaning and need a size at every call site, and guessing between the two would silently produce wrong-scaled geometry. A file hitting this was either hand-authored without the field or written by a converter that predates it.
- **Fix:** Add `"units": "mm"` if the coordinates are millimetres and should place exactly where they are drawn, or `"units": "artwork"` if they came from an SVG (or anything else whose units are not lengths) and should be sized per call site. Ingest always writes `"artwork"`; re-ingesting the source `.svg` fixes a generated file. See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Units".

## vector-stale-regions-array

- **Symptom:** `has a "regions" array, which this build does not read` — followed by `regions now live under a named shape in "shapes"` — thrown while resolving a part's `vectors`.
- **Cause:** The document uses the old flat top-level `regions` array instead of the named-`shapes` envelope. Either a hand-written draft copied from an obsolete example, or a `.vector.json` generated by an older ingest.
- **Fix:** Wrap the regions in a named shape: `{ "shapes": { "artwork": [ …the regions… ] } }`. Nothing else about a region changes — `outer`/`holes` are unchanged — but every contour also needs its `kind` (`"path"` for the explicit `start`/`segments` form). Re-ingesting the source `.svg` produces the current envelope directly. See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Shapes and roles".

## vector-rect-radius-too-large

- **Symptom:** `has "kind": "rect" with radius` followed by the value, the maximum, and `a corner radius cannot be more than half the shorter side` — e.g. `vector2d: "plate" shape "body" region 1 outer has "kind": "rect" with radius 3.5 exceeds the maximum 3`.
- **Cause:** A `"rect"` contour's corner `radius` is greater than `min(width, height) / 2`, where the four corner arcs would overlap. The loader refuses rather than clamping: a format loader has no warning channel, and a radius past half the shorter side is a typo, not a request.
- **Fix:** Reduce `radius` to at most half the shorter side, or enlarge `width`/`height`. Exactly `min(width, height) / 2` is legal and is the fully-rounded case — a square at that radius expands to four arcs and no straight edges (the degenerate zero-length lines are omitted). See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Contour kinds".

## vector-unknown-shape

- **Symptom:** `has no shape ` followed by the requested name and the list the file does declare — e.g. `vector2d: "plate" has no shape "bodyy" — it declares: body, holes, keyway` — thrown from a build calling `k.vector2d(name, { shape })`.
- **Cause:** The `shape` option names a key the document's `shapes` object doesn't have — a typo, or a shape that was renamed in the JSON and not in `build`.
- **Fix:** Use one of the names the error lists, or drop `shape` entirely to get the file's own role-composed result (every `"add"` shape unioned, minus every `"subtract"` shape). `npx partforge lint <part>` catches this statically (`vector-unknown-shape`), and so does the in-app lint job once the file has been fetched — the in-app job reads only already-resolved documents, so the rule is silent until the first build has loaded the artwork. (A caller embedding `lintPart` directly must pass `vectorDocs` itself, or this rule stays silent.) See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Vector geometry".

## vector-mm-shapes-misscaled

- **Symptom:** No thrown error — a `units: "mm"` document's shapes come out wrong *relative to each other*, when they are fetched one at a time with `{ shape }` and composed in `build`. Holes land off-centre or off the part, a subtracted keyway misses the body, features drawn concentric in the JSON are not concentric in the solid. The overall **bounding box is exactly what you asked for and the volume barely moves**, so the giveaway is a hole or feature count rather than a size. Measured on `src/parts/assets/plate.vector.json`: composing its `body`, `holes`, and `keyway` shapes with `{ width: 40 }` on each call yields the same bbox and a volume within 0.1% of correct, but **1 through-hole where the drawing has 3**.
- **Cause:** A size option (`width`/`height`/`fit`) scales the geometry being placed against **that geometry's own** tight bounding box. For a single shape that is right — `{ shape }` is a request for that shape, and nothing else is in the frame. But two `{ shape }` calls on one document get two *different* scale factors whenever the shapes have different extents, which destroys the shared coordinate frame `units: "mm"` exists to provide. Each call is individually well-formed; they are just no longer registered with each other, so nothing throws.
- **Fix:** Don't size a millimetre drawing per shape. In order of preference: let the file compose itself — `k.vector2d(name)` with no `shape` and no size returns every `"add"` shape minus every `"subtract"` one, placed as authored; or, if you need per-shape composition, drop the size options and let the millimetre coordinates place as drawn; or, if the drawing genuinely needs rescaling, compose it first and scale the finished `Shape2D` (or the extruded solid) once, so one transform applies to every shape together. `src/parts/emblem.js`'s `plate` build carries a comment on exactly this. Note that a size on the **composed** call is safe — the whole document is measured and placed as one — and that `units: "artwork"` documents, which have a single shape, are unaffected.

## trace-subject-empty

- **Symptom:** `the subject is empty after refinement` from `partforge trace` (or `traceImage`), with a `--subject` outline.
- **Cause:** The background remover kept nothing inside the outline. The outline does not hold the subject (its points are fractions of the image, `0,0` top left, not pixels), or the subject has the colours and focus of the ground round it.
- **Fix:** Check the outline against the image and give it room round the subject; a plain box is enough. If the subject is still lost, pass `--no-refine` to use the outline as drawn, or `--subject mask:<file.png>` with a mask image.

## trace-source-changed

- **Symptom:** `has changed since this recipe was written` from `partforge trace --recipe` or `partforge trace-edit`.
- **Cause:** The image the recipe names is not the file it was traced from (its `sourceHash` differs), or its mask image is not (its `maskHash` differs). The recipe's edits name places in the old image and may not mean the same regions in the new one.
- **Fix:** Put the old image back, or run `partforge trace --recipe <base>.trace.json --accept-source` to trace the new image or mask with the recipe, then look at the preview: an edit that no longer changes anything is listed as skipped.

## trace-min-feature-under-pixel

- **Symptom:** `is under one pixel` from `partforge trace`, as in `--min-feature 0.05 is under one pixel (0.25 mm) at --width 80`.
- **Cause:** The smallest feature asked for is smaller than one pixel of the image at that width, so the image cannot show it. An image is traced at 1024 px on its long side at most.
- **Fix:** Give the `--min-feature` the message names or a larger one (for a print, two nozzle widths), or an image with more pixels. Left out, `--min-feature` is 1% of the width and never under a pixel, so the plain command works on a small image.

## trace-not-png

- **Symptom:** `images can't be read headlessly` from `partforge trace`, naming a JPEG or WebP file.
- **Cause:** The CLI decodes PNG only. Decoding a JPEG or WebP needs a browser's image decoder.
- **Fix:** Convert the image to PNG (any image tool; or drop it onto an app's Image control, which re-encodes it), then trace the PNG.

## data-unknown-name

- **Symptom:** `data: unknown data "` followed by the name, thrown from a build or a declared probe calling `k.data(name)`, identical text on both backends. In full: ``data: unknown data "<name>" — declare it in the part's `data` field``.
- **Cause:** `k.data` was called with a name that isn't a key in the part's `data` field: a typo, a missing declaration, or a source left empty (an empty source is skipped with the progress note `no data source declared for "<name>" — skipping`).
- **Fix:** Add the name to `data`, or fix the typo. Lint cannot catch this one, because its dry run stops at the first `k.data` call. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Numeric data".

## data-file-refused

- **Symptom:** `data file: ` followed by the reason, an error with code `BAD_DATA_FILE`, thrown while a part's `data` is resolved, before the build.
- **Cause:** The file is not safetensors, or is outside the subset partforge reads; the message names the array where there is one.
- **Fix:** Write the file again as the message says; most often, convert the array to one of the eight number types. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Numeric data".

The causes, by the words after `data file: `:

- `too short to be a safetensors file`, `the header … is not valid JSON`, `is not a JSON object`, `runs past the end of the file`: another kind of file, or a truncated one.
- `the header is <n> bytes, over the limit of 65536`: another kind of file, or too much text in `__metadata__`.
- `it holds <n> arrays, over the limit of 256`: split it into several files, or stack arrays of one shape into one array.
- `array "<name>" has the number type "I64"` (or `"F16"`, `"BOOL"`, …): the types read are `F32`, `F64`, `I8`, `U8`, `I16`, `U16`, `I32`, `U32`. NumPy's default whole number is 64-bit; use `astype`.
- `the array name "<name>" is <n> characters`, `cannot be used as an array name`: a name has 1 to 64 characters and is never `__proto__`, `constructor` or `prototype`.
- `has a bad shape`: more than 4 dimensions, or a size that is not a whole number from 0 to 4,294,967,295.
- `has bad data_offsets`, `past the end of the file's … data bytes`, `holds <n> bytes, but … needs`, `overlaps the array before it`, `gap`: the writer's header does not match its bytes. Use the safetensors library rather than a hand-written writer.

## data-step-faceted

- **Symptom:** The STEP export of a part that reads `k.data` holds a mesh body (`TESSELLATED_SOLID`) where exact surfaces were expected, with no error or note, even for a shape with no organic op.
- **Cause:** The geometry-free dry run has no data files, so the export cannot tell whether a build that reads `k.data` goes on to `k.subdiv`, `k.mesh` or `k.implicit`, which OCCT cannot build as ordinary geometry. It meshes every such sub-part on Manifold.
- **Fix:** If the part calls neither op, set `meta.backend: "occt"`: the export then builds it exactly. Otherwise the mesh is the result; keep the CAD features that must be exact in sub-parts that read no data. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Numeric data".

## data-step-needs-occt

- **Symptom:** `needs OCCT backend` from the STEP export of a part that reads `k.data`, while the preview shows the part correctly.
- **Cause:** Without a pin, the export meshes a sub-part that reads `k.data` on Manifold ([data-step-faceted](#data-step-faceted)), and this one calls an op Manifold cannot do: a `shell`, or a fillet or chamfer on an edge the mesh backend cannot blend. The preview moves such a sub-part to OCCT; the export does not.
- **Fix:** Set `meta.backend: "occt"`; the STEP is then exact. OCCT cannot build `k.subdiv`, `k.mesh` or `k.implicit`, so in a part that calls any of them, replace the `shell` with a boolean and make the fillet or chamfer mesh-buildable instead ([implicit-with-occt-fallback](#implicit-with-occt-fallback)). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Numeric data".

## svg-stroke-collapsed

- **Symptom:** `svg: stroke outline collapsed — stroke-width is too large for this shape` thrown during ingest (`partforge/ingest`'s `ingestSvg`).
- **Cause:** A stroked element's `stroke-width` is large enough, relative to the shape it strokes, that outlining the stroke (offsetting the path by `±w/2` and joining the results — see [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Converting an SVG to this format by hand") produces no valid ring — the offset consumed the entire shape.
- **Fix:** Reduce `stroke-width` on the offending element, or thicken the path it strokes, in the source SVG, then re-ingest. This is a property of the artwork, not something `k.vector2d` or the part can work around at build time — ingest has already discarded the original stroke by the time a build runs.

## svg-no-geometry

- **Symptom:** `svg: no painted geometry — every element is fill="none" with no stroke, hidden, or empty` thrown during ingest.
- **Cause:** Every element in the SVG document either has no `fill` and no (`stroke` + positive `stroke-width`), or the document has no paintable elements at all (e.g. only `<defs>`, only groups with nothing visible, or the whole thing is empty). `partforge/ingest` skips unpainted elements silently — this error fires only when *nothing* in the whole document painted anything.
- **Fix:** Confirm the SVG actually has visible fill/stroke — a common cause is authoring artwork entirely inside `<defs>`/`<symbol>` with no `<use>` anywhere that references it, or a `<use>` whose `href`/`xlink:href` targets an `id` that doesn't exist in the document, or an accidental `fill="none"` with no `stroke` on every element. (Both `href` and the legacy `xlink:href` spelling are resolved — this is not a spelling issue.) Fix the source SVG and re-ingest.

## svg-painting-order

- **Symptom:** No thrown error — a shape that looks like it has a hole in an SVG editor (or in a browser rendering the SVG directly) comes out **solid** through `k.vector2d`.
- **Cause:** The artwork fakes the hole by painting a background-colored shape *on top of* another shape, rather than actually cutting a hole (one path, two subpaths, opposite winding or `fill-rule="evenodd"`). Painting order is not modelled by this format at all — every ingested region adds material unconditionally, and colour is read only as present-or-absent, never compared between elements, so "painted over" and "not there" are indistinguishable once ingest has run. See [docs/VECTOR-FORMAT.md](VECTOR-FORMAT.md) § "Painting order is not modelled".
- **Fix:** Either make it a real hole in the source artwork (one `<path>` element with two subpaths and `fill-rule="evenodd"`, or two subpaths wound oppositely under `nonzero`) and re-ingest; or move the "hole" geometry into its own shape in the JSON with `"role": "subtract"`, so the document composes correctly on its own (an edit that a re-ingest overwrites); or leave the artwork as-is and subtract the "hole" shape in the part with `.cut()` instead of relying on ingest to infer it from paint order.

## svg-overlapping-subpaths

- **Symptom:** No thrown error — an ingested artwork is missing area where shapes overlap, so it comes out slightly too small or a detail is hollow that should be solid. `doc.bbox` is correct; only the filled area is short.
- **Cause:** Ingest calls `resolveCurveFill` (`src/framework/geometry/curve-fill.js`) per-*element*, to resolve one `<path>`'s own subpaths under its fill rule. Two of the three routes through it are exact: even-odd XORs the subpaths, and nonzero over subpaths that all wind the same way takes their union. The third — nonzero over subpaths of *mixed* winding — resolves nesting with paper.js rather than evaluating winding numbers, and diverges in one case: where a subpath wound *against* the others covers area that two or more same-wound subpaths already cover, true nonzero keeps it (winding 2 − 1 = 1) and this drops it. Closing that needs a real planar arrangement, not a fold of pairwise booleans. Pinned by `test/curve-fill.test.js`'s "KNOWN DIVERGENCE" test, and bounded by the same file's glyph-by-glyph check against Manifold's own NonZero fill across the bundled charset.
- **Fix:** Give the subtractive subpath its own `<path>` element (with its own `fill`) in the source SVG and re-ingest — separate elements are combined by `booleanRegions`, a real union, which does not go through this route. Or set `fill-rule="evenodd"` on the element if that expresses the same intent, since even-odd is exact. Note this is *not* the older, much broader defect where any two overlapping same-winding subpaths lost their union outright and even-odd threw "resolved hole has no containing outer"; both of those are fixed.

## mesh-fillet-unsupported-edge

- **Symptom:** `fillet: ` or `chamfer: ` followed by an edge-class reason — e.g. `edge curve is not circular`, `flank angle varies along the arc`, `selector matched no sharp edges`, `~180° knife edge`, `general chain: bend too tight for fillet 2 (local radius 1.48 mm)`, `general chain: too complex for the mesh fillet (work 303831 > budget 195000)`, `general chain: too many sections for the mesh fillet (… stations > …)` — thrown as a `KernelCapabilityError`, or a preview sub-part silently rebuilding on the slow OCCT worker.
- **Cause:** The mesh backend's native fillet/chamfer (`mesh-fillet.js`) covers straight, circular, planar-rim and curved-face sharp-edge chains; the selected edges fall outside that (an edge that flips between convex and concave, a bend tighter than the radius, a knife edge, or nothing sharp matched), so the op signals `NEEDS_OCCT` and the framework reroutes that sub-part (the CLI re-execs once with `PARTFORGE_BACKEND=occt`). The two `general chain: too …` reasons are complexity refusals, not edge classes: a selection containing a curved-face edge whose estimated blend work (every selected edge, weighted by kind, × √triangles) exceeds the budget — thread, knurl and texture geometry with thousands of sharp edges behind a few curved ones — or a single curved-face edge needing more cross-sections than the cap. Both are deterministic counts, never timings; because the work grows with √triangles, a sub-part near the budget can blend at preview and reroute at print (same reroute, OCCT result correct).
- **Fix:** Usually nothing — the reroute is the designed degrade and the OCCT result is correct, just slower. To stay on Manifold, restructure so the blend lands on a supported edge class (design the rounding into the profile, or fillet before the boolean that curves the edge). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Fillet, chamfer & shell".

## mesh-fillet-oversized-radius

- **Symptom:** A Manifold-built fillet/chamfer produces a mangled or over-cut shape (no error), where the same part on OCCT would skip the feature with a `fillet(…) failed` warning.
- **Cause:** The mesh fillet does not validate radius feasibility — a magnitude larger than the local geometry self-intersects its cutter solids and the booleans happily apply them.
- **Fix:** Clamp the magnitude against local dimensions in the part (`Math.min(p.fillet, halfWidth - 0.5, …)` — see `src/parts/filleted-box.js`), which is required practice on the mesh class per [KERNEL-CONTRACT.md](KERNEL-CONTRACT.md) § "Mesh degrade policy".

## feature-skipped-warning

- **Symptom:** The build succeeds but its result carries a warning like `fillet 1.15 failed (<reason>) — feature skipped, edges left sharp` (mesh backend), or `fillet(2) failed (…) — feature skipped` / `chamfer 3 over-ran the geometry — reduced to …` (OCCT repair policy), and the rendered part is missing the blend.
- **Cause:** *(partforge ≥ 0.69.)* A fillet/chamfer the geometry (or its own selector) defeats no longer fails the whole build on either backend: the op returns its input solid unchanged, everything downstream still applies, and the skip is recorded on the build result's `warnings` (`kernel.takeBuildWarnings()` / the `meshes` message's `warnings: [{part, message}]`).
- **Fix:** Read the parenthesized reason. A bad selector (unknown plane, wrong `at` height) is a part bug — fix the selector. A geometry-defeated blend usually wants a smaller magnitude or simpler input (clamp per the entry above), or the feature deliberately left off. Treat the warning as "this feature did not land", never as a cosmetic note — the shape on screen genuinely lacks it.

  The same channel carries every other degrade in a build: an `extrude` rim bevel reduced or skipped (`extrude bevel <b> …`), a `roundedBox` rim radius clamped to `round.side`, and the `Shape2D` corner-op clamps in the two entries above. The same channel also carries [profile-self-intersects](#profile-self-intersects) — a hand-authored outline that crosses itself and built with inverted fill — and [profile-sampled-arc](#profile-sampled-arc), an arc sampled into a point list coarsely enough that a print will show its facets. A build result's `warnings` is the complete list of what the part asked for and did not get — or, for `profile-self-intersects`, asked for and should not have.

## control-default-not-literal

- **Symptom:** A control works live — the slider moves, the geometry updates — but the user's panel edits are gone when the part is reopened. Nothing throws anywhere.
- **Cause:** The control's `defaults` entry is written as something other than a plain literal — an expression (`13 / 3`), an array or object, a template literal, a hex/`1_000` spelling. Hosts persist a panel edit by rewriting that value's span in the source, so a value the rewriter cannot read is skipped and the edit is silently lost. The evaluated-object lint cannot see this (`13 / 3` evaluates to an ordinary number); only the source says.
- **Fix:** Write the computed value as a plain decimal/string/boolean literal, or move the computation into `derive()`. `lintPart(part, { sources })` and the CLI report this as the error `control-default-not-literal` with file and line. Only a **visible** control's default is checked — a statically hidden one (`hidden: true` on the control, group or section) renders no widget, so there is no panel edit to lose, and an expression there is legitimate. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Linting" (Rule catalog → Source rules).

## impure-source-token

- **Symptom:** The preview shows stale geometry after a parameter edit, or a part behaves differently across rebuilds with identical params — often intermittent.
- **Cause:** The source contains `Math.random`, `Date.now`, `performance.now`, or an argless `new Date()`. A build must be a pure function of `(k, p, d)`; the memoizing kernel hashes inputs, so an impure value silently serves stale geometry (see impure-build-stale-preview, above). The behavioral lint probe catches impurity only when it changes the recorded call sequence between two probe runs; a value stable within one pass escapes it, which is why the source scan warns on the token itself.
- **Fix:** Replace the impure value with a parameter or a `derive()` output. `new Date(0)` and other argument-carrying forms are deterministic and not flagged; only `.js`/`.mjs` files are scanned, so the same words in a `README.md` are prose. One finding is emitted per (file, token) pair, carrying the occurrence count and the first occurrence's line. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Caching & determinism".

## mesh-not-closed

- **Symptom:** `mesh: the surface is open: the edge from point … to point … has a face on one side only`, `mesh: the two faces at the edge from point … face opposite ways`, or `mesh: the edge from point … is shared by … faces, not two`, from a build calling `k.mesh`.
- **Cause:** The faces do not make one closed surface. Usual reasons: rings that go round but never join the last point back to the first, a missing cap or base, the same point listed twice under two indices (at a pole or a seam), or one row of faces listed clockwise.
- **Fix:** Look at the place the message gives. Wrap the last point of each ring to the first by index (`j % around`), give a pole one point instead of a ring of equal ones, close the ends, and list every face counter-clockwise seen from outside. See docs/domains/organic.md, "A surface you compute: `k.mesh`".

## heightfield-unknown-image

- **Symptom:** `heightfield: unknown image "<name>"` — declare it in the part's `images` field — thrown from a build calling `k.heightfield(name, opts)`, identical text on both backends.
- **Cause:** `k.heightfield` was called with a string name that isn't a key in the part's `images` field (or `images` is missing entirely) — a typo, or the declaration was never added. Same failure shape as `k.import`'s unknown-name error and `text2d`'s unknown-font error.
- **Fix:** Add the name to `images`, or fix the typo. `npx partforge lint <part>` catches this statically when `images` is a static object (rule `heightfield-unknown-image` — a function-form `images` has no statically-knowable keys, so lint skips it there and this throw remains the runtime authority). See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Linting" (Rule catalog → Image controls).

## images-only-png-supported

- **Symptom:** `images: only PNG is supported — convert with imageToPng() from "partforge/ingest" before storing, or have the host normalize on upload` thrown while resolving a part's `images`.
- **Cause:** The image resolver checks the first four bytes against the PNG magic number before decoding; a JPEG, WEBP, or any other format fails that check immediately; a heightfield source is a depth map and needs a single well-defined decode path, so no other format is attempted.
- **Fix:** Convert the source to PNG before it reaches `images` — call `imageToPng()` (exported from `"partforge/ingest"`, browser-only: it draws through a `<canvas>`) in the host's upload/panel handler, or pre-convert with any image tool. Bytes that are already PNG (the 4-byte signature `89 50 4E 47`) skip this check entirely.

## png-interlaced-unsupported

- **Symptom:** `decodePng: interlaced (Adam7) PNGs are not supported — re-save without interlacing` thrown while resolving a part's `images`.
- **Cause:** The bundled PNG decoder implements only the non-interlaced scanline layout (interlace method 0); an Adam7-interlaced PNG (interlace method 1 — some export tools and "optimized" PNGs default to it) stores pixels in seven interleaved passes the decoder doesn't reassemble.
- **Fix:** Re-save the PNG without interlacing (most editors/optimizers have a plain "none"/"no interlace" option), or run it back through `imageToPng()` — canvas re-encoding never interlaces.

## heightfield-sew-failed

- **Symptom:** `heightfield: could not sew <n> triangles into a B-rep solid (<reason>). Raise \`pitch\` to reduce the triangle count, or build this sub-part on the Manifold backend.` thrown on the OCCT backend.
- **Cause:** OCCT's heightfield path triangulates the depth-map grid the same way Manifold does, then goes mesh → STL → B-rep (`StlAPI_Reader` + `ShapeUpgrade_UnifySameDomain` + `MakeSolid`) so the result can boolean/fillet/export to STEP like any other B-rep shape. That sewing step can fail outright on a large or high-frequency grid — before failure, a triangle count above the plan's measured threshold already emits a slow-sew/large-STEP warning on the same build (see `feature-skipped-warning`'s sibling channel), and this is what happens when the grid is pushed further still.
- **Fix:** Raise `pitch` on the `k.heightfield` call to coarsen the grid (fewer triangles to sew), or keep this sub-part on the Manifold backend (drop the `meta.backend`/CAD-op pin forcing OCCT) — Manifold's heightfield path never sews through OCCT, so it has no equivalent failure mode. STEP export specifically needs OCCT, so a part that must export a relief to STEP has to bring the triangle count under the sewable range rather than avoid OCCT.

## profile-self-intersects

- **Symptom:** The build succeeds and its result carries a warning like `extrude: profile self-intersects near (12.3400, -6.3800) — the outline crosses itself, so the fill inverts there …` (also `prism: profile …`, `revolve: profile …`, `sweep: profile …`, `loft: ring 2 …`, `shape2d: profile …`), and the rendered part has a cavity, a missing lobe, or a sliver where a curved edge should be. Identical text on both backends.
- **Cause:** *(partforge ≥ 0.112.)* A hand-authored 2-D profile (a point list, a `pathProfile` contour, a `{outer, holes}` region — handed to a factory op, to `k.shape2d`, or as a `Shape2D` boolean operand) crosses itself. Manifold fills a point ring even-odd, so the crossing quietly inverts the fill on one side instead of failing. The usual author of the crossing is an arc sampled into points by hand (a `Math.cos` loop) whose sweep sign or endpoint order is wrong, or a mirrored half whose point order was not reversed. The kernel now runs `validateProfile` on the way in and reports each crossing on the build result's `warnings`; a `Shape2D` is not re-validated, `text2d`/`vector2d` lifts are trusted, and a profile over 4000 segments is skipped (for `loft`, the ceiling is the sum over all its rings). At most **three** crossings are reported per profile — the third reads `… (and N more crossings on this profile)` — so one badly-drawn star cannot evict every other warning in the build. A hole whose edge touches or runs along its outer is **not** reported: that builds exactly as drawn, and only a contour crossing itself inverts the fill.
- **Fix:** Rebuild the curved parts of the outline with `pathProfile(start).lineTo(p).arcTo(to, via).close()` — a three-point arc sweeps through `via`, so its direction cannot flip — or with the exact-curve `partforge/geometry` helpers (`roundedProfile`, `ringSectorProfile`, `slotProfile`, `pieProfile`, `roundedRectProfile`); build a symmetric half once and `mirrorProfile` it rather than writing the mirror by hand. Confirm with `validateProfile(profile).ok` before extruding. The reported coordinate is in the profile's own frame (before any `rotate`/`at`).

## profile-sampled-arc

- **Symptom:** The build succeeds and its result carries a warning like `prism: profile traces an arc in straight facets (radius ≈ 30.0 mm, 9.0° per facet, up to 0.09 mm inside the true curve) — a point list is built and exported exactly as written, so a print shows those facets. …` (also `extrude: profile …`, `revolve: profile …`, `shape2d: profile …`). A printed part with that outline shows flat spots, and a fit built on it (a bayonet lug in its track, a pin in a slot) binds or rattles. Identical text on both backends.
- **Cause:** *(partforge ≥ 0.131.)* A point list is built and exported exactly as written: only curves the kernel knows about — primitives, a revolve's sweep, and the arcs of a path contour or `Shape2D` — are faceted per quality tier and refined at export. An arc sampled into a point list keeps the facets it was sampled with, however fine the export. The round `*Polygon` helpers sample at 32 per circle (`ringSectorPolygon`, `slotPolygon`, `piePolygon`, and `roundedRectPolygon`'s corners), `filletPolygon` at 8 segments per corner whatever its angle, `circlePolygon` at 48 (and `circleProfile`, before partforge 0.132), and a hand-written `Math.cos` loop at whatever it was given. The kernel reports the worst run in a profile: three or more facets turning by the same amount, at most 20° each, whose chord sits more than 0.05 mm inside the true arc. The end facets of a run may be shorter (an offset trims them), and coordinates may carry about 0.01 mm of rounding. Hexagons and other deliberate polygons, small holes, and finely sampled loops stay quiet, as does an arc of only two facets, which can't be told from a bend. It checks the outlines the author hands to `prism`, `extrude`, `revolve` and `k.shape2d`, including a bevelled `extrude`'s. It doesn't check what the kernel samples itself (a bevel's rim, a `screwSweep`'s section, a `hull`), or `loft` and `sweep`, which sample curve rings at their own fixed detail. At most three lines are reported per build.
- **Fix:** Rebuild the outline from exact curves: `ringSectorProfile`, `slotProfile`, `pieProfile`, `roundedRectProfile` and `circleProfile` trace the same outlines as their `*Polygon` namesakes, `roundedProfile` rounds any polygon's corners, and `pathProfile(start).arcTo(to, via)` builds anything else — all are path contours the kernel facets per tier and refines at export (and OCCT keeps as true circles in STEP). There is no export-resolution setting to raise instead. For an exact circle use `circleProfile`; for a round solid, `k.cylinder`. Sampling more points by hand only moves the facets, and it keeps them frozen.

## sampled-curve-profile

- **Symptom:** `npx partforge lint` reports the note `sub-part "<name>" passes a hand-sampled curve (<n> points) to k.prism. Draw it with pathProfile: arcTo, smoothTo or spiralTo keep the curve smooth, and stroke(width) gives a centreline a width.` (also `to k.extrude.`, `to k.shape2d.`). It is a note: lint still exits 0, and `measure` and `--strict` do not gate on it.
- **Cause:** The build hands one of those ops a point list of 48 or more points in which at least 80 percent of the turns between consecutive edges are under 15° — a curve sampled into points in the build (a `Math.cos`/`Math.sin` loop, a spiral or spline evaluated by hand). Turns under 0.5° are straight continuations and are left out of the count, so a straight side split into many points is not a curve. Its facets are built and exported exactly as written. Lists returned by partforge's own point helpers (`circlePolygon`, `offsetPolygon`, the other `*Polygon` helpers), and those lists moved by `translateProfile`, `rotateProfile`, `scaleProfile` or `mirrorProfile`, are not reported; a copy of one (`.map(…)`, a spread) is the author's own list and is. Lint reports the first such list per sub-part.
- **Fix:** Draw the curve with `pathProfile(start)`: `arcTo` for circular arcs, `smoothTo(points)` for a smooth curve through the points you were sampling, `spiralTo(center, { sweep, pitch })` for an Archimedean spiral, and `.stroke(width)` on an open path to give a centreline a width (a spring, a groove, a scroll) as one finished region. The kernel facets a contour per quality tier and refines it at export. Nothing needs fixing if the facets are intended.

## export-kernel-out-of-memory

- **Symptom:** `Out of bounds memory access` (Safari) or `memory access out of bounds` (Chrome, Node) from an STL or 3MF export — or from a build — of a part whose preview renders fine; often followed, on every later build in the same session, by `Manifold instance already deleted`, `Out of bounds call_indirect`, `call_indirect to a signature that does not match`, `table index is out of bounds`, or `null function or function signature mismatch`.
- **Cause:** The mesh kernel's WASM heap ran out while building the print-quality mesh, and a WASM trap leaves that kernel instance corrupt — every later call into it fails until the worker is replaced or the page reloaded. Before partforge 0.115 the print tier meshed every circle at a flat 480 segments whatever its radius, so a part with a few hundred small spheres or cylinders (a 0.75 mm rivet was 115,200 triangles — 176 of them are 20 M before a single boolean) exhausted a 4 GB heap on its first export while its whole unioned preview was a few hundred thousand triangles. Since 0.115 print sizes circles by a 0.01 mm chord tolerance, floored at the preview count, so a part that previews normally exports at roughly the preview's cost; a part that still traps is genuinely too heavy for the browser at ANY quality — usually thousands of repeated small features, or a boolean chain whose intermediates dwarf the result.
- **Fix:** Reload the page (or let the host replace the kernel worker) before retrying anything — the trapped instance cannot recover. Then reduce what the export has to hold at once: build repeated detail as one union of instances rather than a chain of per-feature booleans, drop feature counts that exceed what the print can show (a 0.75 mm sphere prints as a dot), or pass `segs` to `revolve` where a coarser sweep is acceptable ([Preview vs print quality](AUTHORING-PARTS.md#conventions--gotchas)). Do NOT strip visible detail from the part to dodge a pre-0.115 trap — update partforge instead; the geometry was never the problem.

## preview-build-too-heavy-for-phones

- **Symptom:** A part that previews on a desktop crashes, reloads, or shows a blank viewer on phones — iOS Safari's "This webpage was reloaded because a problem occurred", a viewer that never finishes its first build, or (in partforge-cloud) a `sandbox_timeout` from a phone user agent — with no error text at all, because the browser killed the page rather than the build throwing.
- **Cause:** Peak WASM memory during the preview build exceeded what the phone allows a page (roughly 1–1.5 GB on iOS; a desktop tolerates several GB). The usual shape is hundreds of repeated small features unioned into one body: before partforge 0.116 every sphere was 6,728 triangles regardless of radius (the flat 116-segment preview count, squared), so a body with ~250 rivet spheres carried 1.7 M triangles of rivets into its booleans — measured 10 s and a 2.7 GB peak on a desktop for a 400k-triangle sub-part, against 4 s and 500 MB with the rivets as 12-triangle boxes. A boolean chain whose intermediates dwarf the result (a full-body skin intersected per groove) is the other shape.
- **Fix:** Update partforge (0.116 sizes spheres by chord tolerance: that body builds in ~550 MB and 120k triangles unchanged; 0.117 extends the rule to lathe profile arcs — `torus`, `roundedCylinder`, revolved rounded profiles — and `roundedBox` corners, the other two shapes that spend the count squared). Then keep the preview build's peak down the same ways the export needs: build repeated detail as one union of instances rather than a chain of per-feature booleans, cut grooves from a thin local skin rather than the whole envelope, and drop feature counts the print cannot show ([Preview vs print quality](AUTHORING-PARTS.md#conventions--gotchas)). `partforge measure` reports triangle counts per sub-part; a single preview sub-part past ~200k triangles, or a whole view past ~400k, is the range where phones start to fail.

## implicit-blend-eats-child

- **Symptom:** A small feature of a `k.implicit` body (a knuckle, a bead, a nail) is gone or has melted into a shapeless lump where it meets its neighbour; lint warns `implicit-blend-eats-child`.
- **Cause:** The blend width `k` of a `union`/`intersect`/`subtract` (or of a contact `attach` entry) is larger than the thickness of a child it joins. A smooth blend reaches about `k` past the seam, so a child thinner than that is absorbed whole. Lint has no geometry for a `solid` leaf, so the rule does not check a solid leaf; it still checks the other children of that blend. A damped blend of `n` children moves a surface by up to `0.854 · k · (1 − 1/√n)` (`k / 4` for two), and with two children it is within 0.011k of the plain blend's surface. So a damped node with two children warns like a plain one, when a child is thinner than `k`. A damped node with three or more children warns only when a child is thinner than `k / 4`, and only for a child that two of the node's other children come within `k` of (by bounding box); its message says "(damped)". A thin child that meets just one other piece — a sheet on the body in `goo`'s crisp union — is a two-way joint and warns at `k`. That relaxed threshold is a deliberate heuristic for many pieces melting together, where a thin strand is meant to merge. It is not a bound.
- **Fix:** Use a `k` smaller than the thinnest child the node joins (for a child melting among three or more pieces of a damped blend, smaller than four times that thickness) — the lint message names the node and the child. If the large parts need a wide blend and the small one a narrow one, nest them: blend the small child onto its neighbour with its own small `k` first, then blend that group into the rest.

## implicit-limbs-miss-target

- **Symptom:** An implicit part's limbs miss what they should touch or grip (a hand's fingers miss the rod they wrap), with no build error and nothing in the `measure` report pointing at it.
- **Cause:** Frame placement worked out by hand through a chain of `{ parent, at, rotate }` frames — each rotation turns everything further down the chain, and the arithmetic is easy to get wrong.
- **Fix:** Let `limb(...)` from `partforge/kinematics` do the placement: `limb(name, def).pose({ grip: { around: rod } })` closes each bend joint on the shape until contact, and `pose({ reach: [x, y, z] })` aims the tip at a point. Put the posed limb's `frames` in the spec and its `flesh()` (and `attach()` for a contact join) in the root ([docs/domains/kinematics.md](domains/kinematics.md), "Organic bodies"); for a shape beyond grip's plain list (a blended union, a warp), pass `implicitDistance(node)` from `partforge/geometry` as `around`. Then read the verdict instead of looking for a gap by eye: `report.grip.touching` and `report.grip.joints[].touched` (a joint that never touched is a miss), `report.reach.status` (`reached`, `too-far`, `too-close` or `out-of-range`) and `report.reach.residual`. If the pose is right but the frames still look wrong, report the frames: return `place(k.implicitFrames(spec))` from a probe, using the same placement function the build applies to the solid, and compare each frame's reported `origin` and axes in `partforge measure` against the target (a rod's axis, a mating feature). Label boxes in the report are approximate — they always contain their piece but can be generous by up to a blend's reach — so read exact numbers off a slab probe instead.

## implicit-lipschitz-low

- **Symptom:** A `k.implicit` body with an `expr` formula meshes with holes, missing patches or floating crumbs, though the formula looks right; lint warns `implicit-lipschitz-low`.
- **Cause:** The mesher skips space using the field's value: it assumes the value changes by at most `lipschitz` (default 1) per mm. A formula that changes faster — a scaled distance, a gyroid, a warped field — lets it step past the surface.
- **Fix:** Set `lipschitz` on the `expr` node to at least the slope lint measured (the hint gives a value), or divide the formula by its scale so it is close to a true distance. Lint samples 512 points, so a clean lint is not a proof: if holes remain, raise `lipschitz` further.

## implicit-solid-empty

- **Symptom:** `.solid: the solid is empty` in an `implicit: ` error that names the leaf's path, for example `implicit: root.children[1].solid: the solid is empty`.
- **Cause:** A `solid` leaf of a `k.implicit` tree holds a solid with no volume, such as a cut that removed everything or an intersection of solids that do not overlap.
- **Fix:** Build the solid alone first and check its `volume()`. Correct the operation that emptied it (the cut order, the sizes, the placement). Then put it in the tree. See [docs/domains/organic.md](domains/organic.md), "Solids in a tree".

## implicit-solid-folded

- **Symptom:** `.solid: the solid's mesh folds back on itself:` in an `implicit: ` error that counts the triangles and names a point, for example `implicit: root.child.solid: the solid's mesh folds back on itself: 22 triangles are folded, the first near (-11.55, -3.27, 40), so its inside cannot be told from its outside there: repair the mesh in a mesh tool and import it again, or, for a solid built in this part, build it at a finer grid`. The error comes only when the build fails. Without the check, the same tree fails with `Not manifold`.
- **Cause:** A `solid` leaf holds a solid whose mesh is closed but folds back on itself (a strip of triangles runs past an edge and lies flat under itself, or a thin triangle faces into the solid). There the leaf reads inside at points out in the air, which a check against ray casts found. The build then sampled one of those points, and the result mesh could not be made a solid. When the build does not sample them, it builds, and the build warns once: `the solid's mesh has <n> folded triangles near (x, y, z). The result built, but check it near there.`
- **Fix:** For an import, repair the mesh before you import it: in a mesh tool, remove the folds and the thin flipped triangles near the point the error names (a "make manifold" or "remove degenerate faces" repair usually does it), or export the file again from its source. A clean file of the same shape builds. For a solid built in the part (a `k.implicit` result used as a leaf), build that inner `k.implicit` at a finer grid, or change the outer grid or the outer operation. `k.import` accepts such a file and reports its volume, so check a messy STL as a `solid` leaf early. See [docs/domains/organic.md](domains/organic.md), "Solids in a tree".

The check looks only at folds where two neighbouring triangles face away from each other (an angle between their normals over 120°); a gentler fold, or a mesh that passes through itself without a folded edge, is not checked and can still end in `Not manifold`. At most 1,024 suspect triangles are tested, so a mesh with more can pass unchecked.

Some `k.implicit` results carry a few folded triangles on rims and tapers, for example a tapered cylinder, a sharp wedge or a twisted box. As a leaf, such a solid usually builds and gives the warning.

## implicit-solid-not-a-solid

- **Symptom:** `.solid: must be a solid (the result of a kernel op)` in an `implicit: ` error that names the leaf's path, for example `implicit: root.solid: must be a solid (the result of a kernel op)`.
- **Cause:** The `solid` field of a `solid` leaf holds a value that no kernel op made: a number, a plain object, a `Shape2D`, a cage, or a mesh written by hand.
- **Fix:** Pass the `Solid` that a kernel op returns (`k.box(...)`, `k.subdiv(cage)`, an import, another `k.implicit`). For a cage, pass `k.subdiv(cage)`, not the cage. For a 2-D shape, extrude it first. See [docs/domains/organic.md](domains/organic.md), "Solids in a tree".

## implicit-solid-open

- **Symptom:** `.solid: the solid's mesh is not closed:` in an `implicit: ` error that counts the edges, for example `implicit: root.solid: the solid's mesh is not closed: 3 directed edges are not matched by its reverse (the mesh is open or inconsistently wound)`.
- **Cause:** A `solid` leaf holds a solid whose mesh is open or wound inconsistently, so the leaf has no inside to measure a signed distance from.
- **Fix:** Repair the solid before you put it in the tree: close its holes and make all its triangles face out. A solid from the Manifold backend's own ops is always closed, so this error usually comes from a solid that a host's own kernel made. See [docs/domains/organic.md](domains/organic.md), "Solids in a tree".

## implicit-step-export

- **Symptom:** A STEP export of a part with a `k.implicit` sub-part fails with `implicit: OCCT cannot build k.implicit (it is mesh-native) — this part reached OCCT because …`, or with `sub-part "<name>" calls k.implicit and shell, which no backend can build together`.
- **Cause:** A STEP export finds the organic sub-parts (those calling `k.implicit`, `k.subdiv` or `k.mesh`, the mesh-native ops) with the geometry-free probe, meshes them on Manifold and writes them as tessellated solids (a sub-part that calls `k.subdiv` and not `k.implicit` is first tried as an exact solid on OCCT, and its mesh is the fallback); every other sub-part is built on OCCT. The first message means a sub-part's `k.implicit` call was not seen — it is made only after reading a geometry query (`boundingBox()`, `contains()`, …), which the probe answers with a placeholder — or `meta.backend: "occt"` pins the part. The second means one sub-part needs both backends. A `k.subdiv` sub-part fails the same two ways, with `subdiv: OCCT cannot build k.subdiv (it is mesh-native)` and `calls k.subdiv and shell`.
- **Fix:** Make the `k.implicit`, `k.subdiv` or `k.mesh` call unconditional (decide from params, not from a measured solid), and pin `meta.backend: "manifold"` rather than `"occt"`. For a hollow organic body, use an `onion` node inside the `k.implicit` spec instead of `shell`; a cage has no `onion`, so hollow a `k.subdiv` body with an ordinary boolean (subtract a smaller body). Keep a `shell`ed CAD body in its own sub-part.

## implicit-thin-feature

- **Symptom:** A thin part of a `k.implicit` body (a plate, a fin, a nail) breaks into pieces, grows holes or handles, or vanishes; the build warns `implicit: thinnest feature (… mm) is under 2 grid cells`, and lint warns `implicit-thin-feature`.
- **Cause:** The body is meshed on a grid (`preview` for the preview, `resolution` for print and export). A feature thinner than two grid cells falls between samples.
- **Fix:** Give the thin feature its own `k.implicit` with a finer `preview` and `resolution`, and union it onto the body — a fine grid over a small feature is cheap, a fine grid over the whole body is not (`src/parts/organic-hand.js` does this for its nails). Or thicken the feature. Lowering `preview`/`resolution` for the whole body also works when the body is small.

## implicit-with-occt-fallback

- **Symptom:** `implicit: OCCT cannot build k.implicit (it is mesh-native), and the Manifold build stopped at` a quoted fillet or chamfer message — from `partforge measure` or `render` after it prints `retrying on the OCCT backend`; an STL or 3MF export of the same part fails on OCCT too. Setting `meta.backend: "manifold"` changes nothing. The preview may show every sub-part.
- **Cause:** A `fillet` or `chamfer` somewhere in the part (often in an ordinary CAD sub-part) needs OCCT: it has a function selector, or it selects an edge the mesh backend cannot blend. The preview builds each sub-part on its own backend, but the CLI, STL and 3MF build the whole part on one, and no single backend builds both that fillet and `k.implicit`. `k.subdiv` is mesh-native too and fails the same way, with `subdiv: OCCT cannot build k.subdiv (it is mesh-native), and the Manifold build stopped at` the fillet's message.
- **Fix:** Make the fillet the quoted message names mesh-buildable: replace a function selector with an object selector (`{ dir }`, `{ inPlane, at }`, `{ near }`); for an edge the mesh backend refuses, reduce the radius, select fewer edges, or use `chamfer`. Lint reports the function-selector case, and an OCCT pin or a `shell` beside the op, as `implicit-needs-manifold`; the rule covers both `k.implicit` and `k.subdiv` and its message names the op the build calls. A `shell` beside `k.implicit` is the same conflict; use an `onion` node for a hollow organic body (for `k.subdiv`, subtract a smaller body).

## kernel-internal-error

- **Symptom:** `the geometry kernel raised an internal error` — from a build or a STEP import, naming the operation when known (`during STEP import of "frame" (17.1 MB)`), the C++ exception type and OCCT's own message (`C++ exception Standard_ConstructionError: gp_Dir() - input vector has zero norm`, `StdFail_NotDone`, `std::bad_alloc`, …) and the heap size. With OCCT 7.6 (partforge before the OCCT 8 move) it read `… internal error it could not describe`, with the type but no message; before partforge 0.163.1 it was a bare number (`{"ok":false,"error":"154591824"}`), different on every attempt.
- **Cause:** An exception nothing inside the OCCT kernel catches (the STEP reader's transfer refusing an entity, a construction with a zero-length direction, an allocation the heap could not grow for) leaves the WASM as a value with no message: a `WebAssembly.Exception` on OCCT 8, the exception's address on 7.6. partforge names the operation and reads the exception's type and message back from the kernel.
- **Fix:** Act on the type. `std::bad_alloc` or `Standard_OutOfMemory` (the message then says "probably too large for the in-browser kernel") is memory: a STEP import needs roughly six times its file size of kernel heap (measured on OCCT-written files: 17 MB → 100 MiB, 42 MB → 248 MiB), so a file that exhausts the 4 GB wasm32 ceiling (2 GB on OCCT 7.6) is hundreds of megabytes, or the browser refused to grow the heap — simplify the imported model or split it. Any other type on an import is the file itself: re-export it from the CAD tool as AP214/AP242 solids (no assembly-only or surface-only exports) and try the smaller file; the same type from a build is that operation refusing its input (a `Standard_ConstructionError` is usually a zero-length direction or a degenerate profile). Retrying the identical build fails the same way — it is not transient.

## limb-links-hand-chained

- **Symptom:** A solid finger (or other jointed chain of separate solids) comes apart when a joint param moves: the links separate at the joints, or a link bends the wrong way, though each link looks right at rest.
- **Cause:** The links are chained with hand-written `rotate` calls about hinge points that do not move with the parent joint, so a bend at the base turns the child links about a pivot left at its rest position.
- **Fix:** Declare the chain once with `limb(...)` from `partforge/kinematics`, pose it in `derive`, and place each link with `d.<limb>.place(solid, joint)`. `place` carries the solid through every parent joint, so the hinges stay joined. Build each link at the origin along +y and let `place` do all the moving — or, for a link built where it prints (the limb at rest), pass `{ from: "rest" }`. Hinges at different heights take a joint `offset`, a ball-and-socket is one `type: "ball"` joint (posed by `{ bend, spread, twist }` or by the same `{ rotate: [...] }` steps you would have chained), and a limb on another limb takes that posed limb as its frames — so one limb per chain, never a chain of one-joint limbs.

## sweep-contacts

- **Symptom:** `_view sweepContacts 0  (1 != 0)` fails in verify, and measure's `sweeps:` line reads `<name> CONTACT at <value> <a>×<b> driven by <param>` (with `(<depth>mm deep)` on a sweep at `clearance` 0 or below, and `, free [lo, hi]` on a param sweep); `report.measure.sweeps[i].clear` is `false`.
- **Cause:** A motion declared in `verify.sweeps` (a param, a handle, a path or an animation, stepped end to end) brings two sub-parts closer than the sweep's clearance somewhere along it, or, at a clearance of 0 or below, presses them in deeper than it allows (the contact's `depth`); the row's first contact names the pair, where it starts (`from`, in the control's units), and the param closing the gap fastest there (`driver`). A row from another view than the verified one carries `view`.
- **Fix:** Read the contact before changing anything ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Collisions and sweeps"). Fix the geometry the contact names: move the axis outside both bodies, cut the swing relief, open the gap (the gearbox lifted its crank arm 0.5 mm off the idler's tooth tips; for a hinge, "A hinge that opens"). Write the row's `freeRange` as the control's range only when that stop is intended; never narrow a range to hide a clash you have not fixed. A deliberate rub (a detent) gets that sweep a negative `clearance` of the rub's depth — see [sweep-contact-detent](#sweep-contact-detent). `collisions.allow` is only for contact that is the design at every position (meshing teeth, a bearing face, a keyed hub). A contact at the sweep's very start between seated or pinned pieces is usually the clearance, not the motion — see [sweep-contact-at-start](#sweep-contact-at-start). A row with `skipped: "timeout"` and no contact found is not a failure: it is the `sweeps` warning, and `npx partforge measure` (a 60 s sweep budget) runs it in full.

## sweep-contact-at-start

- **Symptom:** A sweep reports `CONTACT at 0` (or at the start of its range, `from` equal to the range's low end) between two pieces that rest on each other or share a pin, though the part's static `overlaps` and `clearance` checks pass and the pieces never move closer: a closed lid on its base, a drawer on its runner, a pin in its knuckle.
- **Cause:** The sweep's `clearance` is above the gap the pair starts at: a seated pair starts at 0, a pinned one at its running gap (the hand's pins sit about 0.4 mm apart). A sweep counts a pair inside its clearance as in contact from the start and exempts no pair, unlike a Pose mode drag, which only refuses to push a pair further in. Lint cannot catch it, because it does not build geometry.
- **Fix:** For a pair that starts seated, use `clearance: 0` (may touch, never press in): resting reads as an `allowed` stretch and the row stays clear, while pressing in is still a contact. That is what the `motion-unswept` hint gives. For a pinned pair, `clearance: 0` works too, or a clearance below the start gap of every pair the sweep moves (the hand's `fist` path uses 0.3 under 0.4 mm pins). To hold a joint's running gap, state it statically with `verify.expect._view.clearance: { "a×b": ">=0.3" }` ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Collisions and sweeps").

## sweep-contact-detent

- **Symptom:** A detent, snap or click that rubs on purpose fails `sweepContacts`: the sweep's line reads `CONTACT at <value> <a>×<b> (<depth>mm deep)` over a short stretch of the motion, with a depth about the bump's height.
- **Cause:** The sweep's `clearance` is 0 or above, so any pressing in is a contact; the part declares no allowance for the rub it was designed to have.
- **Fix:** Give the rub its depth as a negative clearance, and, since one allowance covers every pair a sweep moves, check the rest of the travel separately: the whole travel at minus the bump height (`travel: { param: "open", clearance: -0.3 }`), and every stretch of travel off the detent its own sweep at `0` (for one detent near 45°: `before: { param: "open", range: [0, 35], clearance: 0 }` and `after: { param: "open", range: [55, 110], clearance: 0 }`), gated by `sweepContacts: 0`. The rub then reads `rub at <value> <a>×<b> (0.30mm, allowed)` and the row stays clear; a rub deeper than the bump is still a contact ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Detents"). Never put the pair in `collisions.allow`: that exempts it at every depth.

## motion-unswept

- **Symptom:** Lint warns `"open" moves lid against base in view "assembly" and no sweep checks that motion`, naming a param, the pieces it moves, the pieces it moves them against and the view. The part loads and builds as before.
- **Cause:** The param poses one exportable piece against another (a hinge angle, a slide, an explode offset) without rebuilding anything, and no `verify.sweeps` entry moves it in that view, so nothing checks whether the pieces meet along the motion. A static `overlaps` check only sees the pose the part is in. Verify holds its verdict on it: a `sweepCoverage` entry in `verify.unevaluated`, and `verify.ok` is `null`.
- **Fix:** Declare the sweep the hint gives: `verify.sweeps: { open: { param: "open", clearance: 0 } }`, and gate it with `verify.expect._view: { sweepContacts: 0 }` ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Collisions and sweeps"). A handle, path, preset pair or animation sweep that moves the param covers it too. A param whose slider or number control has no finite `min` and `max` needs them first, so the sweep has a range; a discrete control a handle writes (a select) cannot take them, so give the sweep the span the handle moves it over: `{ param: "pose", range: [0, 90], clearance: 0 }`. Lint runs no sweep; it reads only which params move which pieces.

## sweep-bad-clearance

- **Symptom:** Lint warns `verify.sweeps.open.clearance is "0.2", not a number of millimetres, so the sweep runs at the declared default instead` (or `NaN`, `null`, `Infinity`, an object). The part loads and the sweep runs.
- **Cause:** A sweep's `clearance` must be a finite number. Anything else is ignored and the sweep runs at `collisions.clearance` (0.001 mm by default), which is not the gap, the touch or the press-in depth the part declared, so its verdict answers a different question.
- **Fix:** Write a number: `clearance: 0` for pieces that may touch but never press in (a lid resting closed), a positive gap the pieces must keep, or a negative depth they may press in (a detent's rub, `clearance: -0.3`) ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Collisions and sweeps").

## line-drift

- **Symptom:** `_view lineDrift <=0.2` fails in verify (`19.8… not <= 0.2`), and measure's `sweeps:` line ends `rope drift 19.80mm`; `report.measure.sweeps[i].lines[j].drift` is the difference between that row's `lengthMax` and `lengthMin`.
- **Cause:** A declared line (a `lines` entry, read from a source such as a `capstan` in `derive`) changes length along a declared sweep: an anchor or a pulley moves off the axis the drive turns about (an eccentric pulley, a termination clamped off the drum's axis), so the spans grow and shrink with the motion. A rope tensioned at one pose goes slack, or overloads, at another. The row's `lengthMinAt` and `lengthMaxAt` say where along the motion the extremes are.
- **Fix:** Move the termination onto the drum's axis, keep the pulley concentric with the axis it turns about, or, when the drift is the design, tension the line at the pose where it is shortest (`lengthMinAt`) and relax the expectation to the drift you allow. When the gate is withheld instead (`not evaluated — line "rope" could not be read along sweep "drive" (at 51): …`), the line's source throws at the value it names: fix the source so it reads over the whole range of the sweep. When it ends `: timeout`, the line pass's own budget (2000 ms per measure, one `derive` per sample) ran out: make `derive` cheaper, or declare fewer sweeps per run. A sweep that moves no piece in the view is read for its lines too, in `report.measure.lineSweeps` (measure prints `line sweeps:`).

## line-bend

- **Symptom:** `_view lineBend >=12` fails in verify (`10 not >= 12`), and measure's `lines:` line reads `rope 286.51mm, bend 10.0`.
- **Cause:** A declared line wraps a drum or a pulley whose diameter is too small for the line's diameter. The bend ratio is the sheave diameter divided by the line diameter (a 12 mm drum under a 1.2 mm rope is 10). The gate reads the smallest ratio at the measured pose and along every declared sweep. A line bent too tightly wears and loses strength at that drum.
- **Fix:** Make that drum or pulley larger, or use a thinner or more flexible line (a smaller `d`, or a material whose minimum ratio is lower). The line material's `minBendRatio`, when it has one, is the value to gate against. When the gate is withheld instead (`not evaluated — line "rope" could not be read at the measured pose` or `along sweep "<name>"`), a declared line's source throws there, and its ratio is unknown even if other lines read: fix the source so every line reads at the measured pose and over the whole range of each sweep.

## line-limits

- **Symptom:** `_view lineLimits: 0` fails in verify (actual 1) with a note naming the line, the limit and where along the motion it is worst: `line "bus": bend 9.8 mm, limit 12 mm (at 90)`, or `twist 400°/m, limit 360°/m`, `kink 20°, limit 5°`, `62.5° outside a joint's range (at 0)`, or, for a rope, `bend ratio 15, limit 18`. In the viewer the line turns red. Measure's sweeps line reads `bus bend R9.8 at 90 (min 12.0)`.
- **Cause:** A declared line is past a limit of its own, at the measured pose or at some value of a declared sweep. The gate counts each (line, limit) pair once, and the note words the first pair's worst reading (no `(at …)` when that is the measured pose). `bend` is the cable's smallest bend radius under the least its data sheet allows, or a rope's drum diameter over rope diameter under its `minBendRatio`. `twist` is more turn per metre than the cable takes. `kink` is a clip or port whose `dir` stands at an angle to the cable that meets it. `flip` is a loop that snaps from one shape to another as the joint moves. `outside a joint's range` is a pose past the `range` given to a crossing (`serviceLoop`, `throughBore`, `wrap`): the cable was sized, and flips were looked for, over that range alone.
- **Fix:** For `bend`, lengthen the loop or move its clips apart (for a rope, enlarge the drum or pulley, or use a thinner rope). For `twist`, lengthen the run along the axis. For `kink`, turn the clip's `dir` along the cable. For `flip`, point the clips' `dir`s so that the cable leaves the first clip heading a little toward the loop's `bulge` and arrives at the second coming back from the `bulge` side: with `bulge: [0, -1, 0]` and a path along +X, `dir: [0.97, -0.26, 0]` and then `dir: [0.97, 0.26, 0]`. A clip with only a crossing beside it in the path takes its `dir` along the cable's travel, so check that it does not point back. For a joint outside its range, make the crossing's `range` as wide as the control and the sweep, or narrow those to it. Raise a limit only when the cable's data sheet gives the larger number. When the gate is withheld instead (`not evaluated — line "bus" could not be read …`), a line's source throws there and no limit was known to be past: fix the source so every line reads at the measured pose and over the whole range of each sweep. `not evaluated — no line in this view has a limit to be held to` means that the gate has nothing to judge: give the rope its `minBendRatio`, or leave the gate out.

## line-contacts

- **Symptom:** `_view lineContacts: 0` fails in verify (actual 1) with the note `line "rope" touches piece "post"`, and the sweeps line reads `drive clear (...), rope drift 0.03mm, rope touches post at 41.5`. Measure's `lines:` line shows `touches post`.
- **Cause:** A declared line comes closer than its `clearance` (default 0, touching) to a piece it does not `allow`, at the measured pose or at some sampled value of a declared sweep. The line's tube is its diameter `d`, so a rope runs through anything within `d / 2` of its centreline. A drum, a pulley or a termination block the line runs on is such a piece too, unless it is listed. The sweeps line names the nearest piece the line touched, at the motion value where it came nearest.
- **Fix:** If the line runs on that piece, list it: `lines: { rope: { on: "drive", allow: ["drum", "pulley"] } }`. Otherwise move the piece clear of the line, or reroute the line. Set `clearance` on the line when it needs a margin (a guard, a fairlead). When the gate is withheld instead (`not evaluated — a line's clearance could not be read: timeout`), the clearance pass ran out of time or a query threw, and no contact had been found: run `npx partforge measure <part>` for the long budget.
- **Symptom (timeout):** A line in `measure().lines` (or a sweep row's line) carries `clearanceError: "timeout"`; measure's `lines:` line reads `rope 286.51mm, bend 10.0, clearance unread: timeout`, the sweeps line `…, rope clearance unread: timeout`, and `lineContacts` is withheld (`not evaluated — a line's clearance could not be read: timeout`).
- **Cause (timeout):** The clearance reading has its own budget, `LINE_CLEARANCE_BUDGET_MS` (2000 ms per measure, at the pose and along the sweeps, each), checked before each piece is indexed, before each query and between sweep samples. Every piece the line does not `allow` is indexed and queried, so many or heavy (high-triangle) pieces spend it. A verdict near the budget can differ with machine load; it is withheld then, never wrongly passed.
- **Fix (timeout):** Check the line against fewer or lighter pieces: list the ones the rope runs on (drums, pulleys, termination blocks) in its `allow`, which also takes them out of the check, and keep heavy decorative pieces out of the view the line is gated in. On the quick lap (`checks: "quick"`) the clearance is not read at all and the gate reads `not measured (quick check)`: run the full check.

## line-bad-source

- **Symptom:** Lint errors `line "rope": derive().drive has no line "x" (it has: "rope") at the defaults` (or `derive().nope is not a line source (no lineInfo())`, `lines.rope names no source (\`on\`)`, `lines.rope.views names "ghost", which is not a key of \`views\``, `lines.rope.views is empty, so the line is shown in no view`, `lines.rope is drawn as a mesh named "line:rope", the name of a sub-part`, `lines.rope.clearance is -1, not a number of at least 0`, `lines.rope.hidden is "yes", not true or false`, `line "bus": derive().wiring line "bus": limits[0].value is Infinity, not a finite number`, `lines.rope.allow is not an array of sub-part names`, `lines.rope.allow names "ghost", which is not a sub-part of the part`), on the field `lines.rope`.
- **Cause:** A `lines` entry cannot be read. `on` must name a key of `derive`'s output whose value has a plain-data `lineInfo()` returning `{ kind: "partforge.lines", lines: { … } }` (a `capstan` from `partforge/mechanisms`, a `line()` from `partforge/lines`, whose one line is named "line" unless given a `name`, or a `harness()` from `partforge/wiring`, whose lines are named after its runs), and `line` (default: the entry's own name) must be one of those lines (the error lists the ones the source has), with a finite `length`. A `views` list names only keys of `views`, and at least one (leave `views` out to show the line in every view). A line's tube is a mesh named `line:<name>`, so no sub-part may have that name (`exportPreview()` would throw on the duplicate). `clearance` (optional, mm) is a finite number of at least 0, and `allow` (optional) an array of sub-part names, each a key of `parts`. `hidden` (optional) is `true` or `false`. A line's own `limits`, when its source gives any, are `{ what, value, limit, unit, ok }` with finite numbers: one malformed entry makes the whole line unreadable, so no gate passes on it. Measure and every sweep report such a line with an `error` and gate nothing on it.
- **Fix:** Fix the name: `lines: { rope: { on: "drive" } }` for `derive: (p) => ({ drive: capstan({ … }) })`. For `d.rope = line({ … })`, give the `line()` the entry's name (`name: "rope"`) or set the entry's `line: "line"`. When the source holds more than one line (an antagonistic pair), name the one with `line: "<name>"`. When the source itself throws at the defaults, fix it so it reads there.

## line-unswept

- **Symptom:** Lint warns `line "rope" moves with "motorAngle" in view "assembly" and no sweep reads it along that motion`, or `line "bus" is held to a limit that changes with "roll" …`. The part loads, builds and measures as before.
- **Cause:** A declared line's points, or the value of one of its limits (the twist of a cable that lies on its joint's axis), change when a slider or number param moves across its range (sampled at its min, middle and max, the others at their defaults), and no `verify.sweeps` entry moves that param in a view the line shows in. Its length is then read only at the measured pose, so a rope that goes slack or tight along the motion, or a cable that twists too far, is never seen. A warning, never an error: verify does not withhold its verdict for it.
- **Fix:** Declare the sweep and the gate the hint gives: `verify.sweeps: { motorAngle: { param: "motorAngle" } }` and `verify.expect._view: { lineDrift: "<=0.2" }`, with `lineLimits: 0` beside it for a cable (a `harness` run), so its bend and twist are held to their limits along the motion too. For a connector's `access:<port>` line the gate is `lineContacts: 0` alone: it has no limits, only pieces that may move into it. Any sweep that moves the param in that view covers it (a handle, a path, a preset pair or an animation). A failing gate is then [line-drift](#line-drift).

## line-unchecked-contacts

- **Symptom:** Lint warns `line "rope" runs among "post" and no \`lineContacts\` expectation checks that it clears them`, on `verify.expect._view`. The part loads, builds and measures as before.
- **Cause:** A declared line shows in a view that holds a sub-part it is not allowed to touch (any piece not in the line's `allow`, reference and non-exportable pieces included, as the oracle reads them), the part declares `verify.sweeps`, and no `lineContacts` expectation sits under `verify.expect._view`. The rope's clearance to those pieces is then never gated, so a rope that rubs a frame or post along the motion passes verify. A warning, never an error.
- **Fix:** Add `verify.expect._view: { lineContacts: 0 }`, and list the pieces the rope runs on (a drum, a pulley) in the line's `allow` (`lines: { rope: { on: "drive", allow: ["drum", "pulley"] } }`) so they do not count as contacts. A failing gate is then [line-contacts](#line-contacts).

## line-unchecked-limits

- **Symptom:** Lint warns `line "bus" has limits and no \`lineLimits\` expectation holds it to them`, on `verify.expect._view`. The part loads, builds and measures as before.
- **Cause:** A declared line says what it may not pass (a `harness` cable's bend, twist, kink and flip, or a rope's `minBendRatio`), and no `lineLimits` expectation sits under `verify.expect._view`. Its readings are then only reported, so a cable bent past its data sheet passes verify. A warning, never an error. A rope with only a `minBendRatio` is also held by a `lineBend` gate.
- **Fix:** Add `verify.expect._view: { lineLimits: 0 }`, and sweep each joint the line crosses, so that it is held to them along the motion too. A failing gate is then [line-limits](#line-limits).

## flex-unanchored

- **Symptom:** Lint warns `run "bus" goes straight from port "board" into a serviceLoop, so the connector takes the flexing` (or `… straight from a serviceLoop into port "motor" …`). The part loads, builds and measures as before.
- **Cause:** A crossing (`serviceLoop`, `throughBore`, `wrap`) in a `harness` run's path starts or ends at a port. The cable flexes each time the joint moves, and with no clip between the crossing and the connector that motion works on the plug and its wires, which break there first. A warning, never an error: the cable's path is calculated as declared.
- **Fix:** Add a clip with a `dir` on the port's own `frame`, near the port, and put it between the two: `path: ["board", "boardClip", serviceLoop({ … }), "armClip", "motor"]`. The crossing then ends at the clip, and the stretch from the clip to the connector does not move. The clip is where the crossing now starts, so for a `throughBore` it must be on the joint's axis, and for a `wrap` at its `inner` or `outer` radius.

## connector-no-access

- **Symptom:** Lint warns `port "board" has no access, so nothing checks that its plug can be pushed on and pulled off`, or `port "board" has 20 mm of access that no lines entry reads, so nothing checks …`. The part loads, builds and measures as before.
- **Cause:** A `harness` port's `access` is how much straight room its plug needs in front of it, along `dir`. The harness gives that room as a line, `access:<port>`, but a line is checked against the part's pieces only when a `lines` entry reads it (an entry with no `line` reads the line of its own name). Without both, a wall or a post in front of the connector passes verify and the plug cannot be fitted.
- **Fix:** Give the port `access` (mm), read the line and gate it: `lines: { boardAccess: { on: "wiring", line: "access:board", hidden: true } }` with `verify.expect._view: { lineContacts: 0 }`. `hidden` checks the line without drawing it. The line is as thick as the thickest cable on the port; give the port `accessD` (mm) for a plug that is fatter, or when no run uses the port. A piece in the way then fails [line-contacts](#line-contacts). One thing it does not see: a solid that encloses the whole access length (a port buried in a block, with no hole for the plug) reads as clear, since the distance is between surfaces; look at the port in a section view. For a connector nobody unplugs, leave the warning.

## cable-unread

- **Symptom:** Lint warns `run "bus" is read by no lines entry, so its cable is not drawn and nothing checks its bend, its twist or what it touches`. The part loads, builds and measures as before.
- **Cause:** A `harness` in `derive` routes a cable, but a run is drawn, swept and gated only when an entry of the part's `lines` block reads it (an entry with no `line` reads the run of its own name). Without one a cable bent past its limits passes verify. A warning, never an error.
- **Fix:** Add `lines: { bus: { on: "wiring" } }`, where `on` is the key of `derive`'s output that holds the harness, or `{ on: "wiring", line: "bus" }` under another name. Gate it with `verify.expect._view: { lineLimits: 0, lineContacts: 0 }` and sweep each joint it crosses.

## fit-bad-declaration

- **Symptom:** Lint errors `fit.shared[1]: "nope" is not a control of the part`, or the same form on `fit.perPhoto[i]`, `fit.rest.<key>` or `fit.points` (`fit.perPhoto[1]: "a" is already in fit.shared[0]; list each key once`, `fit.points, run at the values the fit starts from, gave no finite [x, y, z] for "tip"`). A fit to photos refuses the same block with an `error`.
- **Cause:** The part's `fit` block cannot be used. Every key in `shared` and `perPhoto` must be a visible slider or number control with a `min` below its `max` and a finite `max - min`, listed once and not named `__proto__`, and it must have a default inside that range or a value in `rest`. `rest` may name only listed keys, with values inside their ranges. `points(p, data)` must return an object of named `[x, y, z]` points, all finite. Lint runs it once at the values the fit starts from (`rest` over the defaults), but only for a part that declares no `data`, because lint has no files; with `data`, or at other slider values, only the fit finds a bad point.
- **Fix:** Correct the key, the control's range, or the `rest` value the error names. For `fit.points`, return three finite numbers for every name; a `NaN` usually comes from a parameter name that is not in `defaults`. If `points` reads a file, declare it in the part's `data` block. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Fitting sliders to points on a photo".

## photo-bad-declaration

- **Symptom:** Lint errors `photos.front.camera cannot be used: the camera's fov must be more than 0 and less than 180 degrees`, or the same form on `photos`, `photos.<name>`, or its `ref`, `view` or `lines.<line>` (`photos.front.view names "nope", which is not a view of the part`, `photos.front.lines.edge must be a list of at least 2 points, each [u, v]`, `photos.front.lines.edge has a point 1 that is outside the photo: give fractions 0 to 1 from its top left, not pixels`, `photos.front.lnes is not a key of a photo, which holds ref, view, camera and lines`). Drawing the part from that photo's camera refuses the entry with the same words.
- **Cause:** An entry of the part's `photos` block cannot be used. Its name must be 1 to 32 of `a-z`, `0-9`, `_` and `-`; `ref` a non-empty string; `view`, when given, a key of `views`; `camera` an object `{ from, at, up, fov, aspect }` of finite numbers, with `from` and `at` apart and `up` not along the line between them; and each line in `lines` at least 2 points of two numbers from 0 to 1. An entry holds no other key, so a misspelled `lines` is refused rather than lost.
- **Fix:** Correct the field the path names. Copy the camera again from the alignment that solved it rather than repair its numbers by hand, and give the photo's own width / height as `aspect`. For a line traced in pixels, divide each `u` by the photo's width and each `v` by its height. See [AUTHORING-PARTS.md](AUTHORING-PARTS.md) § "Photos".

## handle-source-unread

- **Symptom:** In an assembly or print view that draws the part unposed, hovering it shows drag dots and bones floating where the posed view holds them. `handle-source-unread` warns, naming the handles, their sources and the views they show in.
- **Cause:** No view's sub-parts read the derived key the handle sits on, usually because one value has two names: `on: "indexLimb"` over a placement that reads `d.poses.index`. With no view reading the source, the view rule cannot tell which views draw it, so it skips that test ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "When a handle shows"). A one-function `derive` then makes the pose params relevant in every view that reads any derived value.
- **Fix:** Declare `views: ["<posed view>"]` on the handle, or keep one name for the value and read it in the placement under the name `on` uses.

## handle-view-motion

- **Symptom:** In Pose mode the part turns or swings (an animation, a slider), but its drag dots and bones stay where they were, so they float off the mesh. `handle-view-motion` warns, naming the view, the sub-parts, the parameters and the handles.
- **Cause:** The view's placement moves the piece after the posed limb has placed it, by a parameter `derive` does not read: `views: { pose: (s, p, d) => d.finger.place(s, "pip", { from: "rest" }).rotateAbout({ axis: "Z", deg: p.swivel, through: [0, 0, 0] }) }`. A handle's point comes from `derive` (or its `point`), never from a placement ([AUTHORING-PARTS.md](AUTHORING-PARTS.md) "Where it is").
- **Fix:** Move the motion into `derive`. For a whole posed body, make the turn the root limb's first joint, so every limb on it carries the turn ([domains/kinematics.md](domains/kinematics.md) "Turning a whole posed body"), and drop the extra transform from the placements. A parameter read inside the posed frame (`d.arm.place(s.translate([p.gripper, 0, 0]), "wrist")`) does not move the piece away from its dots, and lint does not flag it.

## subdiv-stroke-malformed

- **Symptom:** `subdiv: detail[` starts an error from `k.subdiv(cage, { detail })`, such as `subdiv: detail[2] ("nail") height must be a number of mm (negative goes into the body), not "tall"`. Lint reports it as `build-throws`. After the index and name comes one of: `must be a stroke, { kind, path, … }`; `kind is missing`, `kind must be "fold", "soft" or "panel"`; `has unknown key "x" — a fold takes …`; `depth is missing: a fold needs …`; `width must be a number of mm above 0` (each number states its own range); `name must be a non-empty string`; `path must be a list of [x, y, z] points`, `path needs 2 or more points`, `path[1] must be [x, y, z] in finite numbers`; `path[0] and path[1] are the same point`; `path[3] is the same point as path[0]`; `from must be "+x", … or a non-zero [x, y, z]`.
- **Cause:** One stroke in the list is not usable: a wrong `kind`, a field its kind does not take, a missing or non-finite number, a value out of range, or a path with too few points or the same point twice in a row. A `NaN` usually comes from a parameter name that is not in `defaults`.
- **Fix:** Correct the field the message names. `detail[2]` counts from 0, and the stroke's `name` follows it. A fold's `depth` is 0 or more: for a wide hollow use a `soft` stroke with a negative `height`. A panel closes itself, so leave out a last point equal to the first. See the organic guide, "Drawing on the surface".

## subdiv-options-not-an-object

- **Symptom:** `subdiv: options must be { detail, on }` starts an error from `k.subdiv`, then `, not a list — write { detail: […] }` or `, not "…"`.
- **Cause:** The second argument is the stroke list itself, or some other value.
- **Fix:** Write `k.subdiv(cage, { detail: [ … ] })`, with `on` beside `detail` when the cage was posed by `skin`.

## subdiv-options-unknown-key

- **Symptom:** `subdiv takes detail and on` ends an error such as `subdiv: unknown option "details"`.
- **Cause:** `k.subdiv`'s options hold a key that is not `detail` or `on`: a misspelling, or a stroke's own field (`from`, `width`) written beside the list.
- **Fix:** Correct the key, or move the field into the stroke.

## subdiv-detail-not-a-list

- **Symptom:** `subdiv: detail` starts an error about the whole list: `detail must be a list of strokes, not …`, or `detail has 640 strokes, and a body takes at most 500`.
- **Cause:** `detail` is one stroke, not a list, or it holds more than 500 strokes.
- **Fix:** Put a single stroke in a list. Over 500, draw fewer and longer strokes, or split the body into sub-parts that each have their own.

## subdiv-on-without-detail

- **Symptom:** `is given with no detail` is in an error about `on`, from `k.subdiv(cage, { on })`.
- **Cause:** `on` only says where strokes are placed, and there is no `detail`.
- **Fix:** Add `detail`, or leave `on` out. For a body with no strokes for now, `detail: []` is accepted.

## subdiv-on-not-a-cage

- **Symptom:** `must be a cage from k.cage(...)` is in an error about `on`, from `k.subdiv(cage, { on, detail })`.
- **Cause:** `on` is something else: a solid from `k.subdiv`, a `snapshot()`, a posed limb, or the function that builds the cage.
- **Fix:** Pass the unposed cage itself: `on: body(k.cage)`.

## subdiv-strokes-on-mismatch

- **Symptom:** `as the cage being built` is in an error that the cage in `on` must have `the same faces` (with both counts) or `the same creases`, from `k.subdiv(cage, { on, detail })`.
- **Cause:** `on` is the same cage in its unposed shape, and the strokes are carried from it to the built cage face by face. The two were made with different calls: another `segs`, extrude count or `steps`, or a crease on one only.
- **Fix:** Build both with one function of the builder, and call `skin` on one of them only: `const posed = body(k.cage); posed.skin(d.limb); k.subdiv(posed, { on: body(k.cage), detail })`.

## subdiv-strokes-need-on

- **Symptom:** `the strokes are placed on the posed cage` starts a lint warning. In the viewer, creases and nails slide over the skin, or are left out, as a pose slider moves.
- **Cause:** `k.subdiv` got `detail` for a cage that `skin` had posed, and no `on`. The paths are fixed points in space, so each pose puts them on a different piece of skin.
- **Fix:** Write the paths for the straight body and pass the unposed cage: `k.subdiv(posed, { on: body(k.cage), detail })`, where `body` is the function that builds the cage without `skin`.

## subdiv-stroke-left-out

- **Symptom:** `subdiv: stroke "` starts a build warning that ends `was left out: point 0 misses the body by 0.84 mm`, `its path crosses a gap in the surface`, `its path comes to a single point on the surface`, `its outline crosses itself`, `its path encloses none of the surface`, `it is too short for its fade to show` or `it is too small for the mesh to show`. The body builds without that stroke.
- **Cause:** The stroke has no place on the surface. Most often a path point lies just off the outline of the body as seen from `from`: the smooth surface is smaller than the cage. A line fades towards its ends, so one much shorter than it is wide is strong only at its middle, which can lie between the mesh's vertices: that one is too short for its fade. One too small for the mesh is a hair of a line on a large body with few cage faces: the mesh there is so coarse that nothing of it is left.
- **Fix:** Move the named point (they count from 0) inside the outline, or look from another side with `from`. Too short for its fade: give it `fade: 0`, or make it as long as it is wide. Wider does not help. Too small for the mesh: make it wider and longer, or split the cage into more faces there; `fade: 0` draws it too, but faintly. For a gap, split the stroke in two, one on each side. For a panel, order the points round its border so that no two sides cross.

## subdiv-strokes-eased

- **Symptom:** `subdiv: strokes eased where the surface would pass through itself` is a build warning, followed by the strokes' names. Those strokes are shallower than asked, at least in one place.
- **Cause:** At its full depth or height the stroke would push the surface through itself: a deep narrow fold, folds too close together, or folds on the inside of a bend that closes.
- **Fix:** Make the named strokes shallower or wider, or move them apart. For a warning that comes only at bent poses, make the depth fall with the angle (`depth: 0.4 * (1 - 0.7 * curl / 90)` on a 3 mm wide fold), which a drag still follows.

## subdiv-strokes-coarse

- **Symptom:** `subdiv: the strokes are drawn with edges` is a warning at print quality only, and goes on `3 times longer than they need, …`. Fine strokes look jagged or soft in the STL.
- **Cause:** The mesh near the strokes could not be made as fine as their widths ask for: the body reached the print triangle limit, or one cage face can split only so far. The message says which.
- **Fix:** For the triangle limit, use fewer or wider strokes. For the split limit, split the cage into more faces under the strokes (more `segs`, more `steps`), or use wider strokes.

## subdiv-strokes-finer-crossing

- **Symptom:** `seen only in the finer mesh its strokes need` ends a warning that `the body passes through itself between …`. The same body without `detail` builds with no warning.
- **Cause:** The smooth body itself, not a stroke, crosses itself by a very small amount, usually on the inside of a sharp bend. The mesh of the plain body is too coarse to show it, and the finer mesh under the strokes does.
- **Fix:** Give the bend more room at the cage faces the message names: a smaller angle, longer rings, or a larger `blend` in `skin`. Changing the strokes does not help.

## subdiv-strokes-step-mesh

- **Symptom:** `k.subdiv with detail has no exact surface` is the reason in a STEP export's note that a sub-part `was written as a mesh`.
- **Cause:** An exact STEP surface exists for the smooth body only. Strokes are drawn in the mesh, so the sub-part is written as a tessellated solid. This is a note, not a failure.
- **Fix:** Nothing, if a mesh body is acceptable; print from the STL or 3MF. For an exact solid, export without `detail`, for example with a parameter that turns it off.

# Hardware library

Reserved for `hardware-*` patterns (issue #30). No entries yet.

