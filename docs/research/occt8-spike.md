# Spike: OCCT 7.6 → OCCT 8.0.1 (replicad 1.2.1)

Date: 2026-12-06. Spike branch `claude/occt8-spike-1a4629`, folded into the migration
branch `claude/occt8-port` (the benchmark harness and its results are kept under
`spike/occt8/`; the one-off probes and full test-run dumps were not). Base:
`origin/main` at 07bbadde, partforge 0.213.0, the version published on npm that day.
Machine: Apple M1 Max (8 performance cores), macOS, Node 24.16.0. Everything ran in Node
unless it says otherwise.

**Recommendation: go, with conditions.** OCCT 8 passes the whole test suite after a small,
local port. It is faster or about the same on almost every case we measured. It builds two
cases that 7.6 cannot build. It stops a memory leak that today costs about 100 KB on every
plain boolean. What it costs: the OCCT download is 1.45 MB bigger (brotli, +43%), each OCCT
worker starts with 100 MB of heap instead of 16 MB, cold start is slower, and the browser
floor goes up. Before the real migration ships, do three checks: finish the phone check (an OCCT part and a
STEP export already work on an iPhone), a Firefox/Safari smoke run, and a partforge-cloud bump
in a branch.
The full condition list is at the end.

## Headline numbers

| | OCCT 7.6 (0.23.x) | OCCT 8.0.1 (1.2.1) |
|---|---:|---:|
| Test suite | 10,834 / 10,834 pass | 10,834 / 10,834 pass (after 1 fix) |
| wasm brotli -q 11 | 3.39 MB | 4.85 MB (+43%) |
| Cold start (Node: compile + instantiate + first box) | 0.24 s | 0.40 s |
| STEP export + import round trip (2 bodies) | 8.9 s | 4.7 s |
| `toMesh` at print quality, threaded body (3.0 M triangles) | 66.9 s | 38.0 s |
| Screw reference part (`screw.js`, display build) | 36.1 s | 29.2 s |
| 40 sequential sphere unions | **did not finish in 300 s** | 9.4 s |
| Box − cylinder boolean, heap after 5,000 ops | 16 → 540 MB (~105 KB/op) | 100 → 100 MB (flat) |
| Cylinder − thread boolean, heap growth per op | ~690 KB | ~500 KB (still grows) |

## What was run

- `spike/occt8/bench.mjs` + `case.mjs`: each run of each case is a fresh Node process. This
  gives a clean heap and lets the runner kill a hung case, because a WASM call cannot be
  stopped from inside its thread. 5 runs per case, the table shows the median. The
  pathological cases ran once each, with a 300 s limit. Each build was benchmarked on an
  otherwise idle machine. Raw data: `spike/occt8/results/bench-occt76.json`,
  `bench-occt801.json`; compare them with `node spike/occt8/compare.mjs <a> <b>`.
- The full vitest suite on each build (the per-test JSON reports were not kept; the
  counts are below).
- Probe scripts for single questions. Only `spike/occt8/scripts/leakiso.mjs` (the
  freeform-boolean growth repro) is kept.
- "Heap" means the size of the WebAssembly memory buffer. It grows in chunks and never
  shrinks, so it is the peak, and it is coarse. On OCCT 8 it reads 100 MB until the 100 MB
  initial heap is full.

## Before / after timings (median of 5, Node)

| case | OCCT 7.6 | OCCT 8.0.1 | ratio | peak heap MB 7.6 → 8 | result 7.6 | result 8 |
|---|---:|---:|---:|---|---|---|
| cold start | 0.24 s | 0.40 s | 1.63× | 16 → 100 | 1000.000 | 1000.000 |
| plateHoles (100 holes, one `cutAll`) | 2.17 s | 2.04 s | 0.94× | 40 → 100 | 46362.833 | 46362.833 |
| unionChain (40 sequential unions) | timed out (>300 s) | 9.40 s | | — → 100 | | 3399.785 |
| threadClearance (bore + thread, 0.05 clearance) | 5.17 s | 4.70 s | 0.91× | 83 → 144 | 1911.844 | 1911.844 |
| tappedBore (6 turns) | 6.63 s | 4.99 s | 0.75× | 100 → 144 | 2073.184 | 2073.184 |
| coincidentRaw (guard bypassed, edge-merge path, 1 run) | 77.4 s | 64.4 s | 0.83× | 429 → 619 | 2615.356 | 2615.509 |
| coincidentReplicad (guard bypassed, replicad face merge, 1 run) | 65.1 s | 46.1 s | 0.71× | 515 → 619 | 2615.367 | 2616.221 |
| partScrew | 36.1 s | 29.2 s | 0.81× | 207 → 299 | 3551.378 | 3551.378 |
| partPlanter | 0.88 s | 0.57 s | 0.65× | 19 → 100 | 40934.418 | 40934.418 |
| partGasket | 0.09 s | 0.08 s | 0.91× | 16 → 100 | 4069.233 | 4069.233 |
| partFilletedBox | 0.13 s | 0.15 s | 1.16× | 16 → 100 | 18158.795 | 18158.795 |
| fillet, 12 edges | 0.07 s | 0.08 s | 1.02× | 16 → 100 | 7994.893 | 7994.893 |
| chamfer, 12 edges | 0.08 s | 0.08 s | 1.03× | 16 → 100 | 7988.162 | 7988.162 |
| fillet, 48 edges | 0.26 s | 0.22 s | 0.83× | 16 → 100 | 12241.027 | 12241.027 |
| chamfer, 48 edges | 0.29 s | 0.24 s | 0.83× | 23 → 100 | 12231.965 | 12231.965 |
| fillet, 198 edges | 0.36 s | 0.32 s | 0.88× | 16 → 100 | 12606.971 ⚠ | 12606.971 ⚠ |
| chamfer, 198 edges | 0.38 s | 0.32 s | 0.84× | 33 → 100 | 12602.669 ⚠ | 12602.669 ⚠ |
| shellBox | 0.05 s | 0.06 s | 1.24× | 16 → 100 | 7152.000 | 7152.000 |
| shellFilleted | 0.06 s | 0.09 s | 1.45× | 16 → 100 | 22849.604 ✗ skipped | 5928.248 ✓ |
| offsetGrow | 0.06 s | 0.06 s | 1.03× | 16 → 100 | 11187.493 | 11187.493 |
| offsetShrinkSphere | 0.06 s | 0.08 s | 1.30× | 16 → 100 | 9081.297 | 9081.297 |
| offsetFails (known failure) | 0.06 s | 0.05 s | 0.93× | 16 → 100 | throws `offset-failed` | throws `offset-failed` |
| roundAllBox | 0.11 s | 0.11 s | 0.99× | 16 → 100 | 5804.696 | 5804.696 |
| meshThreaded (`toMesh` print, 3.04 M tris) | 72.0 s (mesh 66.9 s) | 41.6 s (mesh 38.0 s) | 0.58× | 515 → 249 | | |
| meshFilleted (`toMesh` print, 12.9 k tris) | 0.76 s (mesh 0.27 s) | 0.39 s (mesh 0.09 s) | 0.52× | 23 → 100 | | |
| stepRoundTrip (export / import) | 8.89 s (0.24 / 0.57 s) | 4.66 s (0.11 / 0.20 s) | 0.52× | 100 → 144 | 12093.732 in = out | 12093.732 in = out |

How to read the table:

- Short cases (under ~0.1 s) are mostly process noise and the cost of the larger module.
  The ratios that matter are on the long cases: meshing about 2× faster, STEP about 2×,
  threaded booleans 10–30% faster, and fillet/chamfer with many edges about 15% faster.
  That fits taucad's claim of 16–31%. The fork's "about 2× everywhere" holds only for
  meshing and STEP.
- **Results are the same.** Every volume agrees to the last printed digit, except the two
  coincident (guard-bypassed) cases, which differ by 0.006% and 0.03%. Mesh triangle and
  edge counts are identical (3,042,250 triangles / 256,848 edge values on the threaded
  body, 12,888 / 1,512 on the filleted one).
- ⚠ **fillet/chamfer on the 198-edge 66-gon gives a body larger than its input**
  (12547 → 12607) on **both** builds. My test body (a prism with 5.45° dihedral vertical
  edges) is a bad case. It is not a version difference, but it is a wrong result that the
  repair path did not catch. It is out of scope here, so I list it as a follow-up.
- **shellFilleted**: 7.6 traps (`shell(1.5) failed (null function or function signature
  mismatch) — feature skipped`) and silently ships the unshelled box. OCCT 8 builds it,
  and the volume is plausible: about 1.5 mm × the ~4,000 mm² open-box surface.
- **unionChain**: 40 sequential unions of small spheres onto a cylinder did not finish
  in 300 s on 7.6. OCCT 8 builds it in 9.4 s.
- **The documented coincident-face hang did not reproduce.** The guard
  (`occt-coincidence.js`) refuses this case today. With the guard bypassed, my
  reconstruction (6-turn M10-style thread, root on the bore) **finished on 7.6** in 77 s
  on the backend's edge-merge path and in 65 s on replicad's own face-merge path. It did
  not take the 15+ minutes documented in ERROR-PATTERNS `boolean-coincident-faces-hang`.
  OCCT 8 is 17–29% faster on it. The documented case was a different part and was
  measured before `occt-boolean.js` existed. So I can only say that OCCT 8 is no worse on
  my reconstruction. I cannot say that it fixes the hang. The guard should stay.
- Raw replicad cut of a cylinder by a thread, with face merge (the path
  `occt-boolean.js` avoids): **7.6 aborts the WASM** (`Aborted()`); OCCT 8 completes.

### Cold start

| step (Node, median of 5) | 7.6 | 8.0.1 |
|---|---:|---:|
| `WebAssembly.compile` alone | 15 ms | 50 ms |
| glue init (compile + instantiate inside the glue) | 135 ms | 213 ms |
| replicad + `createOcctKernel` import | 77 ms | 100 ms |
| first primitive (box volume + mesh) | 14 ms | 17 ms |
| **total** | **242 ms** | **396 ms** |

The browser was **not measured**. There, the download is the larger cost: +1.45 MB brotli,
on top of the slower compile. The OCCT worker loads only when a part routes to it or
exports STEP, so a Manifold-only part pays nothing.

## Size

| replicad_single | raw | gzip -9 | brotli -q 11 | initial / max heap |
|---|---:|---:|---:|---|
| 0.23.0 (OCCT 7.6) wasm | 10.86 MB | 4.54 MB | 3.39 MB | 16 MB / 2 GB |
| 1.2.1 (OCCT 8.0.1) wasm | 22.94 MB | 7.19 MB | 4.85 MB | 100 MB / 4 GB |
| 0.23.0 glue JS | 136 KB | 35 KB | 31 KB | |
| 1.2.1 glue JS | 60 KB | 23 KB | 20 KB | |

The heap limits come from the wasm memory section. In 1.x the memory is defined inside the
module, not imported, so a host **cannot lower the 100 MB initial heap at runtime**. Only
a custom build can. The 4 GB ceiling helps very large parts on desktop. The 100 MB floor
per OCCT worker matters on phones: feedback #212 was a phone running out of heap.

## Memory over many booleans

| loop | 7.6 | 8.0.1 |
|---|---|---|
| raw replicad `box.cut(cyl)`, explicit `delete()`, 5,000 ops | 16 → 540 MB, ~105 KB/op | 100 → 100 MB, flat |
| kernel `box − cylinder`, distinct params, `dropCache` every 50 ops, 500 ops | ~95 KB/op | flat (within the initial 100 MB) |
| kernel `cylinder − thread`, `dropCache` every op | ~690 KB/op (100 ops) | ~530 KB/op (100 → 299 MB over 400 ops) |
| `screwSweep` build only (150 ops) | ~707 KB/op | ~137 KB/op |
| raw replicad `cylinder.cut(thread)`, no partforge code (150 ops) | WASM `Aborted()` | ~497 KB/op |
| 2 M JS-caught OCCT exceptions | n/a (numbers) | 0 growth |

- **The production build leaks today.** On 7.6 a plain boolean leaks about 100 KB, even
  with every handle deleted. A long editing session on an OCCT-routed part grows the
  worker's heap without bound. This is a finding about the current build, and the upgrade
  fixes it.
- **Freeform (thread/sweep) booleans still grow on OCCT 8**, by about 0.5 MB per op. The
  growth is the same through raw replicad as through our kernel, so it is in replicad or
  OCCT, not in partforge. It fits sgenoud/replicad #287 (handles dropped without being
  deleted). It is smaller than on 7.6, but it is not zero. Report it upstream with the
  `spike/occt8/scripts/leakiso.mjs` repro.

## Test results and failure classification

| run | result |
|---|---|
| baseline (7.6, unmodified) | 10,834 pass, 0 fail (9 m 18 s) |
| OCCT 8, first run | 10,825 pass, **9 fail** |
| OCCT 8, after the STL fix | 10,834 pass, 0 fail (11 m 34 s; it ran beside a memory loop, so the time is not comparable) |

The kernel-contract tests (`test/kernel-contract.test.js`, `test/occt-backend.test.js`), the
verify golden, the STEP baseline/schema/colour/hybrid tests and `occt-shading` all pass with
**no snapshot, golden or tolerance change**. I edited no test to make it pass, except:

- `test/kernel-error-occt.test.js`: **expected break, re-pinned by design.** The test says
  it exists to fail when the glue's exception layout changes. The new assertion is that
  the throw is a `WebAssembly.Exception` and that the glue gives its type and message.
- `test/offset-oracle-occt.test.js`, `test/worker-boot-retry-occt.test.js`: the import paths
  only (`src/` → package exports).

The 9 first-run failures were all **real breaks** with one root cause, in
`test/heightfield-occt.test.js` (8) and `test/heightfield-occt-watertight.test.js` (1):
`heightfield: could not sew N triangles … (the sewn shell is not watertight (it has free
edges))`. OCCT 8's `StlAPI_Reader` returns a **compound of unconnected faces** where 7.6
returned one connected shell. The free-edge gate was right to refuse it. The fix sews the
compound first (`BRepBuilderAPI_Sewing` at 1e-6) and takes the one shell out of the result.
An open mesh is still refused, and the watertight test proves this. After the fix, a
24,870-triangle heightfield builds in 4.1 s against 9.0 s on 7.6. **replicad 1.2.1's own
`importSTL` has the same code and is broken the same way upstream.** We do not call it.

I found no output drift: no mesh, normal, edge-order or hash change failed a test, and the
benchmark meshes match exactly. The research warned of these changes. They do not reach our
outputs, because our mesh path already uses analytic normals and filters edges itself.

Also verified:
- `npm run build` succeeds and emits the 22.9 MB wasm asset. There is one new warning per
  page: Vite externalises `node:module`, which the glue imports in its Node branch. It does
  no harm, but it is noise.
- Real Chromium: `scripts/check-app.mjs mixed-smoke.html` passes. Note that this check
  does not wait for the exact kernel: it reports `loading exact kernel…` on 7.6 too. So I
  also loaded the page in the browser pane. The shelled sub-part, which only the OCCT
  worker can build, rendered with no console errors.
- FreeCAD 1.x CLI reads OCCT 8's STEP output: both B-rep bodies are valid and the volumes
  sum to the exported 12,093.73 mm³. It also reads the hybrid file's tessellated body
  (166.667 mm³). The repo's own `scripts/check-step-freecad.mjs` **fails on the
  unmodified baseline too** (`Cannot read properties of undefined (reading 'frames')`, in
  its Manifold meshing step). That failure is unrelated to OCCT, and it is a follow-up.

## Code changes the real migration needs

Everything below is already done on this branch, except where it says otherwise. All of it
is local to the OCCT backend. There is no kernel-contract change and no Manifold change.

| # | change | where | effort |
|---|---|---|---|
| 1 | Pin `replicad` and `replicad-opencascadejs` to exactly 1.2.1. replicad 1.x no longer depends on the OC package. Its nested opentype.js 1.3.4 is replaced by our own 2.0.0, deduped. | package.json | done |
| 2 | Boot through the package exports: `replicad-opencascadejs` and `replicad-opencascadejs/wasm` (`?url` in the worker). The `src/…` deep paths are now blocked by `exports`. | worker.js, testing/occt.js, 2 tests | done |
| 3 | Remove the overload numbers: `TopExp_Explorer_2`, `BRepAdaptor_Surface_2`, `TopoDS.Face_1`/`Shell_1`, `Bnd_Box_1`, `Message_ProgressRange_1`, `BRepAlgoAPI_{Cut,Fuse,Common}_3`, `ShapeUpgrade_UnifySameDomain_2`, `BRep_Tool.IsClosed_1`, `BRepBuilderAPI_MakeSolid_1` | occt-boolean, occt-coincidence, occt-roundall, occt-backend | done |
| 4 | STEP writer: no `Handle_*` wrappers and no `.get()`, because handles are passed and returned as the objects; `SetColor_3`/`Set_1`/`Convert_…_1` lose their numbers; `write.surfacecurve.mode` takes `1`, not `true`; `Transfer(…, null, …)` is impossible because the multi-file argument is now a `std::string`, so the writer uses `Perform(doc, file, progress)`, which is Transfer(AsIs, single file) + Write. One old unfreed `Handle_TDocStd_Document_2` is gone. | occt-step.js | done |
| 5 | Sew the STL face compound before the watertight gate (above). | occt-backend.js `stlBufferToShape` | done |
| 6 | kernel-error: OCCT 8 throws a `WebAssembly.Exception`, and `module.getExceptionMessage(e)` gives `[type, what()]`. The evidence now carries `message`, and the error reads `the geometry kernel raised an internal error (C++ exception Standard_ConstructionError: gp_Dir() - input vector has zero norm, kernel heap 104.9 MB)`. The heap size comes from `wasmMemory`, because `HEAPU8` is no longer exported. The ceiling is 4 GB. The old number-pointer path stays but is now dead. `KernelCapabilityError`, `COINCIDENT_BOOLEAN`, `offset-failed` and the boolean gate are JS errors and are unchanged; their tests pass. | kernel-error.js | done |
| 7 | Docs that describe the old build: AGENTS.md ("exception-less OCCT build … bare number"), kernel-error.js header, `geometry-backend-strategy.md` ("OCCT ~11 MB"), ERROR-PATTERNS entries that quote 7.6 behaviour (the shell trap message, the coincident-face timings). | docs | ½ day, not done |
| 8 | Cross-browser and phone checks: Safari (desktop + iOS) and Firefox, the OCCT worker boot, a STEP export, and the worker heap with the 100 MB floor on an iPhone. | manual / CI | iPhone in part (see "iPhone check"); the rest not done |
| 9 | partforge-cloud: bump in a branch; check its own bundler config (`optimizeDeps.exclude`, wasm `?url`), the Node floor (22+) of every place it runs OCCT, and whether any host code matches the old `could not describe` text. | cloud repo | ½ day, not done |
| 10 | Upstream reports to replicad: `importSTL` is broken on OCCT 8 (compound, not shell); freeform booleans grow ~0.5 MB/op. | GitHub | 1 hour, not done |
| 11 | Version bump and release notes on the feature branch (the publish workflow does the rest). | package.json | not done (the spike rules forbid it) |

Total for the real migration: **about 2–3 days**, most of it items 7–9. The code port took
under a day, and its diff is +82 / −47 lines over 12 files.

## Behaviour differences that reach users

- **Better results:** `shell` on filleted bodies now builds where 7.6 skipped it with a
  trap warning. Long sequential unions now finish. Raw face-merge thread cuts no longer
  abort. Users notice these as features that start to work. A part that relied on the
  skip, and so shipped an unshelled body, would change its STEP output. This is correct,
  but it is a change.
- **Speed:** meshing and STEP are about 2× faster, and threaded booleans 10–30% faster.
  Cold start is about 0.15 s slower in Node and the OCCT download is 1.45 MB bigger.
- **Error text:** an OCCT failure now names its exception type *and* OCCT's message,
  instead of "could not describe". This is better for the cloud agent, but hosts that
  match the old string need a check.
- **Meshes:** no change measured (same counts and volumes; all shading, verify-golden and
  STEP-baseline tests pass).
- **STEP files:** effectively identical. Our 2-body file went from 1,311,637 to 1,311,545
  bytes, and only 4 lines differ: 7.6 wrote float noise such as `9.4E-17`, and 8 writes
  `0.`. The header now says `Open CASCADE 8.0`. The "~20% smaller STEP" claim **does not
  apply** to our files.
- **STEP import:** OCCT 8 **reads tessellated bodies**. A hybrid file that we write (B-rep
  plate + tessellated grip) imports with both bodies on 8 (366.667 mm³). On 7.6 the mesh
  body was silently dropped (200 mm³). A user-imported STEP that contains tessellated
  solids will now include them. That is more correct, but the imported volume and
  bounding box change.
- **Memory:** the per-boolean leak on plain booleans is gone, and freeform booleans leak
  less. But each OCCT worker reserves 100 MB at boot.
- **Browser floor:** the 1.x build needs native wasm exception handling. The research
  stated Chrome 95 / Firefox 100 / Safari 16.4 / Node 22. I verified Node 24 and current
  Chromium only. **The floor numbers are the research's claim, not mine.**

## Native tessellated STEP (`write.step.tessellated`) — time-boxed finding

**It is not a replacement for `step-tessellated.js` with this build. Keep the splice.**

- The parameter exists in OCCT 8, as `write.step.tessellated` (default `OnNoBRep`) and
  `read.step.tessellated` (default `On`). It is defined only after the first STEP writer
  is constructed, like the other statics.
- `On` writes, for every B-rep face that has a triangulation, a `TESSELLATED_SOLID` of
  `TRIANGULATED_FACE`s *beside* the B-rep. On a meshed sphere-minus-box this made the file
  4.5× bigger (26.7 KB → 119.4 KB). We do not want that for B-rep bodies. The default
  (`OnNoBRep`) writes the same file as `Off`, so our exports are unaffected.
- `OnNoBRep` writes tessellation only for faces that have a triangulation and no surface,
  and that is what a mesh body would need. **The build cannot make such a face from JS:**
  `BRep_Builder` (`MakeFace(face, Poly_Triangulation)`) is not bound, and neither is
  `RWStl`. The other route is to sew the mesh into one planar B-rep face per triangle.
  That is the heightfield path, which costs seconds per 25 k triangles, and it writes the
  B-rep too.
- So native tessellated writing would need a custom opencascade.js build that adds
  `BRep_Builder` (and ideally `RWStl`/`RWMesh`). Nothing in the output suggests that the
  writer's output would differ from what we splice in. I did not do a byte comparison,
  because no native path exists.
- The spike's real tessellation gain is on **read**, as described in the import bullet
  above.

## iPhone check (2026-12-06, manual)

Both builds were made with `vite build --base /` and served on the LAN with `vite preview`
(OCCT 8 on one port, 7.6 on another). Scott opened the same pages on his iPhone in Safari, on
both builds, with `?backend=occt` to force the exact kernel.

| Page | OCCT 7.6 | OCCT 8 |
|---|---|---|
| `filleted-box.html` (an OCCT-routed part) | built | built; STEP export downloaded |
| `planter.html?backend=occt` (shell) | built; felt slower | built |
| `screw.html?backend=occt` (exact helical thread) | did not finish (already failing before the upgrade) | did not finish in about 10 min |

- OCCT 8 boots and builds on the phone. The 100 MB initial heap and the 22.9 MB wasm did not
  stop the worker, on the parts tried.
- The speed result is a subjective impression, not a measurement.
- The screw is the heaviest exact build. In Chromium on the Mac it took about 23 s (OCCT 8)
  against 31 s (7.6) from page load. On the phone, OCCT 8 had not finished after about 10
  minutes with the screen kept awake. Scott saw the same with 7.6, so the upgrade did not
  cause it. Whether the build is only very slow or the worker dies without a message is not
  known. It is a separate issue: forcing the screw onto OCCT is a stress case, and the part
  normally builds on Manifold.
- The "loading exact kernel…" status stays up for the whole first build, not only the kernel
  load, so a slow build looks like a hung boot. That is a separate follow-up, and it is the
  same on both builds.
- Not measured: the worker heap in Web Inspector, the download time, the iPhone model and the
  iOS version.

## Could not run or verify

- Firefox, desktop Safari, and browser timings other than the two Chromium screw loads. iOS
  Safari was checked by hand only (see "iPhone check").
- partforge-cloud. I did not try it.
- The documented >15-minute coincident-face hang. My reconstruction finished on 7.6.
- The `./multi` (pthreads) build. It was out of scope.
- `scripts/check-step-freecad.mjs`. It is broken on the baseline (see above). I used a
  direct FreeCAD import instead.
- The CI smoke matrix beyond `mixed-smoke.html`.
- Heap numbers are buffer sizes and are coarse. A "flat" result on OCCT 8 means "stayed
  inside the 100 MB initial heap over 5,000 ops", not a byte-exact count.

## Conditions for "go"

1. Phone check: done in part. On an iPhone an OCCT-routed part built and its STEP export
   downloaded, on both builds (see "iPhone check"). The forced-OCCT screw does not finish on
   the phone with either build, so it does not block the upgrade; it is tracked separately.
   Optional: the worker heap measured in Web Inspector.
2. A Firefox and Safari smoke run of an OCCT-routed page and a STEP export. Done for
   Chromium 149 and WebKit 26.5 (Playwright, 2026-12-07, on the migration branch): on
   `filleted-box.html?backend=occt` and `planter.html?backend=occt` each booted OCCT 8,
   exported an AP242 STEP with one solid, rebuilt after a slider change (the second STEP
   differs), and logged no errors. Playwright's Firefox would not launch on the test Mac
   (a graphics crash at start-up), so Firefox is still a manual check.
3. A cloud bump in a branch, green.
4. File the two replicad issues (the `importSTL` compound, the freeform-boolean growth).
   Keep `occt-coincidence.js` and `boolean-gate.js` as they are: nothing here makes them
   unnecessary.
5. Update the docs that describe the 7.6 build (item 7).
