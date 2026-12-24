# Data assets: numeric data a build reads

Date: 2026-12-24. Status: approved by Scott on 2026-12-24.

## Intent

A part can declare meshes (`imports`), depth maps (`images`), typefaces (`fonts`)
and artwork (`vectors`). It cannot declare plain arrays of numbers. The first part
that needs them is a parametric human head: a 1,910-point subdivision cage plus
170 per-point offset fields, about 2 MB as 16-bit numbers. That is too large for
part source in partforge-cloud (256 KB a file, 2 MB a tree) and far too large for
an agent to copy as text.

This adds a fifth asset family, `data`: named files of numeric arrays that a
build reads as typed arrays. It is generic. Nothing in it knows about faces,
cages or offsets.

## Goals

- A part declares `data: { name: source }` and its build reads `k.data(name)`.
- One file holds several named arrays, each with a shape and a number type.
- The file format is an existing, documented one that Python and JS both write
  and read with little code.
- It works the same on both backends, in the browser worker, the CLI and
  `partforge/testing`.
- A host (partforge-cloud) can store the file as an asset and name it with a
  token, exactly as it does for an STL or a font.

## Non-goals

- Data in geometry-free dry runs (the probe). Decided with Scott on 2026-12-24:
  data is real only in the real build now; dry runs are a later change. See
  "Dry runs".
- A panel control or drop target for data. A data file is fixed per part.
- Data in `derive`, `place`, `handles` or `verify`: none of them is handed a kernel.
  A declared `probes` function is handed the real kernel, so `k.data` works there
  as it does in `build`.
- Compression, or any number type beyond the eight listed below.
- A converter in `partforge ingest`. Authors write the file with their own tools.
- The partforge-cloud side (asset kind, migration, copying assets when an agent
  borrows code). That is a second design, written after this ships.

## Anti-goals

- A build that behaves differently depending on whether a dry run could read
  the data.
- A build that can corrupt later builds by writing into an array it was handed.
- Any path by which a data source turns into code that runs.

## Approaches considered

**A. Data real only in the real build (chosen).** `k.data` returns the arrays on
a real kernel. In a dry run it refuses, and every caller of a dry run already
treats a refused build as "cannot predict, rebuild in full". Small. A part that
reads data loses everything that depends on a trusted dry run. The full list is
under "Dry runs".

**B. Data in dry runs too.** Keeps those fast paths. Dry runs happen on the main
thread as well as in workers, so the bytes must be resolved there too, and in
partforge-cloud the sandbox page (which today feeds bytes only to workers) needs
a second delivery path. About twice the work, most of it in the cloud.

**C. Put the data in part source as a module.** No new surface, but it does not
fit the cloud's source limits and cannot be copied by an agent. Rejected.

Scott chose A now, B later. A part written for A needs no change when B lands.

## The author's view

```js
import { defineOrganic } from "partforge/organic"; // unchanged; shown for context

export default {
  data: { face: new URL("./assets/face.safetensors", import.meta.url) },
  parts: {
    head: {
      build(k, p) {
        const { points, faces, identity } = k.data("face");
        // points.data is a Float32Array, points.shape is [1910, 3]
        ...
        return k.subdiv(k.cage({ mesh: { points: pts, faces: quads } }));
      },
    },
  },
};
```

- `data` is a plain `{ name: source }` map. A source is bytes, a URL string, a
  `URL`, or a thunk returning one: the grammar `asset-resolve.js` already owns.
  There is no function-of-params form, because no control drives a data source.
- `k.data(name)` returns an object keyed by array name. Each entry is
  `{ data, shape, dtype }`: `data` a typed array in row-major order, `shape` an
  array of integers, `dtype` the format's own spelling (`"F32"`, `"I16"`, …).
- Each call returns fresh copies of the arrays, so a build that writes into one
  cannot affect a later build or another sub-part. (My call: a 2 MB copy costs
  well under a millisecond against a 180 ms build.)
- An unknown name throws: `data: unknown data "x" — declare it in the part's
  \`data\` field`, the wording `heightfield` uses for images.

## File format

safetensors (https://github.com/huggingface/safetensors): 8 bytes giving the
header length as a little-endian unsigned 64-bit integer, a JSON header mapping
each array name to `{ dtype, shape, data_offsets: [begin, end] }` (offsets
relative to the end of the header), an optional `__metadata__` map of strings,
then the raw little-endian bytes.

partforge reads a subset and refuses the rest by name:

- Number types: `F32`, `F64`, `I8`, `U8`, `I16`, `U16`, `I32`, `U32`. Any other
  (`F16`, `I64`, `U64`, `BOOL`, …) is refused with the array's name and type.
- Header at most 64 KB; at most 256 arrays; array names at most 64 characters
  and not `__proto__`, `constructor` or `prototype`; each shape at most 4
  dimensions of non-negative integers.
- Every array's byte range must lie inside the file, match `product(shape) ×
  bytes per number` exactly, and not overlap another's. The ranges must cover the
  byte buffer with no gap (the format's own rule).
- `__metadata__` is ignored.
- The header is parsed with `JSON.parse` and each field is read by name into a
  new object. Nothing from the header is spread or used as a key without the
  checks above.

Each array is copied out of the file buffer into its own aligned typed array
(byte offsets in the file need not be multiples of the number size).

The parser is one new file, `src/framework/geometry/data-format.js`: pure,
DOM-free, `node:`-free, no imports beyond the error type. It is worker-safe and
is also what a host would call to validate an upload, so it is exported from
`partforge/geometry` as `parseDataFile(bytes)`.

## How it is wired

The new family follows `images` step for step.

- `src/framework/data.js`: `resolveData(decl)` and `ensureData(kernel, decl)` on
  `makeAssetResolver`. `finish` parses the bytes and stamps a SHA-256 digest.
  Its own cache `Map`, like the other families.
- Both backends gain `_registerData({ name, digest, arrays })`, `_dataDigest(name)`
  and `_pruneData(keep)`, the twins of the image ones, and the public op
  `data(name)`. The op is identical on both, so it lives in one shared function
  both backends call.
- `jobs.js` `handle`: resolve and register after images, before the build, and
  prune names this part does not declare (the stale-registration rule the image
  block documents). An empty or missing source is skipped with a progress note,
  as for images.
- `src/testing/manifold.js`, `src/testing/occt.js`, `bin/cli.js`: resolve `data`
  in the Node boot through `nodeAssetSources`, as for images.
- `asset-decls.js`: `dataFor(part)`; `pose-probe.js` folds the declaration into
  its hash beside the other three.
- Geometry caching needs no new key. `k.data` returns plain numbers; they reach
  the cache only as arguments of real ops, which are hashed by content already.
- `KERNEL-CONTRACT.md`: `data(name)` as a required op on both backends, parity
  exact, additive (no `CONTRACT_VERSION` bump: the `heightfield` precedent).
  `test/kernel-contract.test.js` covers it.
- `types/part.d.ts` (`data?: Record<string, DataSource>`), `types/kernel.d.ts`
  (`data(name): Record<string, DataArray>`), `types/geometry.d.ts`
  (`parseDataFile`).
- `docs/AUTHORING-PARTS.md`: a "Numeric data" section beside "Vector geometry",
  and a line in "Getting files into a part" saying data has no drop target.
- `docs/ERROR-PATTERNS.md`: the refusals above, one pattern each where the text
  is something an author will search for.

## Dry runs

There are two geometry-free kernels, and each needs its own refusal:
`createProbeKernel` (`geometry/probe.js`) and the catch-all kernel inside
`pose-probe-core.js`. In both, `k.data` throws a named error (code
`DATA_IN_DRY_RUN`, message "data is read only in a real build"). In the first it
is also recorded as a query read. Without the second, `k.data("face")` would
return a solid token there, and a build tolerant of that could come back trusted.

What a part that reads data loses, all through existing fallbacks:

- **Pose by matrix inside `build`, skinning, cage re-posing.** `probeSubPartPose`
  returns `{ trusted: false, threw: true, dataRefused: true }`, so the sub-part
  rebuilds on every change of a param its build reads. A param read only in a
  `views` pose still re-poses it by matrix: that probe never runs `build`. A live
  cage drag whose dry run is refused falls back to the exact rebuild
  (`skin/skin-drag.js`); it does not hold the pose as invalid, which is what an
  ordinary throw means there.
- **Baked preview animation and preview handles.** `previewHandles` needs a trusted
  build probe for every sub-part in the view, so a view showing a data sub-part
  offers no handles in the cached preview. `samplePreviewAnimation` needs one only
  for a build that reads a tracked param: an animation that drives one keeps the
  preview still, and one that only moves pieces in `views` poses is baked.
- **Fast sweeps.** A build whose reads cannot be obtained counts as rebuilding
  for every motion, so `verify.sweeps` take the rebuild path. A build that
  swallows the refusal counts the same (`collide/untrusted-reads.js`): the reads
  seen are those of its no-data branch. Such a sweep checks contact at its 24 steps
  only. Lint's `sweep-rebuilds` does not fire when a data refusal is the only cause.
  For the same reason lint's `motion-unswept` and `verify`'s `sweepCoverage` check, which share `uncoveredMotions`, find no
  place-only motion in a view showing a data sub-part. Both are silent there, so
  `verify.ok` does not flag the missing sweep; the author must declare it.
- **The handle-source test.** In a view where a sub-part's dry run was refused for
  data, which derived values the view draws is unknown, so the test stands aside
  (`pose/handle-views.js`), and predicted relevance answers "every param"
  (`param-deps.js`). That view may show handles it would otherwise hide. The
  refused view counts as possibly drawing the source, so every other view keeps the
  test even when no view reads the source. A view that draws the source under another
  name (`on: "indexLimb"`, placements reading `d.poses.index`) then hides the handle.
  Lint's `handle-source-unread` gives no verdict in either case. The author's remedy is
  `views` on the handle. Only a data refusal counts this way: a view the probe cannot
  read for another reason counts as not drawing the source, as before.
- **Backend routing.** `detectBackends` catches and answers Manifold. A data part
  that needs OCCT sets `meta.backend`.
- **Exact STEP, unless pinned to OCCT.** `probeOrganicParts` (`backend-select.js`) learns which
  sub-parts call `k.subdiv` or `k.implicit` from a dry run, and a build that
  refuses at `k.data` never reaches them. Left alone, a data-built subdivision
  body would be sent to OCCT as an ordinary sub-part and fail. So: a sub-part
  whose dry run was refused with `DATA_IN_DRY_RUN` is treated as organic and not
  exact. It is meshed on Manifold and written to STEP as a tessellated solid.
  STL and 3MF are unaffected. The cost is that an unpinned data part's STEP is
  faceted even where an exact body would have been possible; that returns with data
  in dry runs. The probe kernel reports the refusal (`dataRefused()`), so one the
  build swallows counts too.

  A part pinned with `meta.backend: "occt"` is the exception: its author says OCCT
  can build it, so its data sub-parts go to OCCT and export exact. The limits:
  - An unpinned data part that needs OCCT for any reason (`shell`, or a fillet or
    chamfer the mesh backend cannot blend) fails STEP with "needs OCCT backend",
    since its meshing step runs on Manifold. The fix is the pin.
  - A data part pinned to OCCT that calls `k.subdiv` or `k.implicit` cannot build
    under that pin, in the preview or in an export.

Lint:

- `build-throws` and `probe-throws` report nothing when the throw is
  `DATA_IN_DRY_RUN`: there is nothing for the author to fix. (`probe-throws` has
  no query downgrade of its own, so it needs the check by code.) Rules that need
  a dry-run build skip that sub-part as they do for any build that throws.
- No new lint rule. A wrong name is reported by the real build, with the name in
  the message. A rule built on the dry run would see only the first `k.data`
  call, since that call throws.

## Phase 2: data in dry runs (not in this release)

Scott expects to want this soon after phase 1 works. Phase 1 builds the opening
for it and leaves it unfed.

In phase 1:

- `createProbeKernel` and the kernel in `pose-probe-core.js` each take an
  optional `data` argument: a `Map` of name to parsed arrays, the shape
  `resolveData` returns. With it, `k.data(name)` returns copies of the real
  arrays, is not recorded as a fabricated query, and poisons no trust. Without
  it, or for a name it lacks, `k.data` refuses with `DATA_IN_DRY_RUN`.
- The callers that reach those kernels (`probeSubPartPose`, `runValidatingProbe`,
  `detectBackends`, `probeOrganicParts`) take the same optional argument and
  pass it through.
- **No caller in the framework passes it.** Not the worker, not the CLI, not
  lint. Every data part therefore behaves the same in every realm, and the main
  thread and the workers cannot disagree about whether a build is trusted.
- Tests cover both branches by calling the kernels and `probeSubPartPose`
  directly with a map.

Left for phase 2:

- Resolving `data` on the main thread in `mount` before the first dry run, and
  a mount option by which a host hands over bytes it already holds (the
  partforge-cloud sandbox page has them, since it feeds the workers).
- Passing the map at every dry-run site, in every realm, in one release.
- With that, the fast paths and exact STEP return on their own; the
  "treated as organic" rule above then applies only when data is missing.
- Folding each data file's digest into the dry-run hashes, so a changed file
  cannot be mistaken for an unchanged build.

## Tests

- `test/data-format.test.js`: a round trip for each number type; every refusal
  above; unaligned offsets; a file written by the Python `safetensors` package,
  committed as a small fixture.
- `test/data-assets.test.js`: declare, build, read on Manifold; unknown name;
  prune on rebind; mutation of a returned array does not reach the next call;
  the same build twice hits the geometry cache.
- An OCCT file of its own (the two kernels must not boot in one process).
- Dry runs: `k.data` refuses in both kernels; `probeSubPartPose` is untrusted even
  for a build that tolerates a missing array; lint is silent for `build` and for
  `probes`; `detectBackends` answers Manifold.
- STEP: the fixture part exports as a tessellated solid, plain and in a kit, and
  a data part with no organic op still exports.
- `test/worker-layering.test.js` and `test/kernel-contract.test.js` extended.
- A reference fixture part under `test/fixtures/` that builds a small cage from
  a data file with one offset slider. No new demo page.

## Release

Version 0.234.0 (0.233.0 was taken by another change on main), bumped in the same PR.

## Left to the builder

- Whether the shared `data(name)` op sits in `kernel-front.js` or a small file
  both backends import.
- The exact wording of each refusal, within the patterns above.
- Whether `parseDataFile` returns views for internal use and copies only in
  `k.data`, or copies once at parse and again per call.

## My calls, for Scott to check

- safetensors as the format, limited to eight number types.
- `k.data(name)` returns `{ arrayName: { data, shape, dtype } }` and copies on
  every call.
- No function-of-params form for `data`, and no panel control.
- Lint is silent, not a note, when a dry run is refused for reading data.
- No new lint rule; a wrong name is reported by the build.
- An unpinned data part's STEP export is a faceted mesh until dry runs can read
  data. One pinned with `meta.backend: "occt"` exports exact surfaces, and a data
  part that needs OCCT must be pinned to export STEP at all. STL and 3MF are the
  same as for any part.
- A view showing a data sub-part offers no handles in its cached preview, and does
  not animate there when the animation drives a param the build reads.
- In the editor, such a view may show handles it would otherwise hide, rather than
  miss one it should show. Another view of the same part can miss one, when the handle's
  source is drawn there under another name; the remedy for both is `views` on the handle.
- `verify.ok` does not flag a missing sweep for a motion in a view showing a data
  sub-part, and neither does lint: the guide tells the author to declare it.
- A drag on a data-built cage body rebuilds it; it does not follow the pointer in
  place.
- The partforge-cloud work gets its own design after this ships.
