# Data Assets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A part declares `data: { name: source }` files of numeric arrays (safetensors) and its build reads them with `k.data(name)`.

**Architecture:** A fifth asset family beside `images`, built the same way: a pure parser, a resolver on `asset-resolve.js`, registration on both kernels before the build, and a kernel op that hands out copies. The two geometry-free kernels refuse `k.data` with a coded error unless handed a data map; nothing in this release hands them one.

**Tech Stack:** Plain ESM JavaScript, vitest, Node 24 (`source ~/.nvm/nvm.sh && nvm use`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-data-assets-design.md`. Read it first; this plan argues from it.

## Global Constraints

- Node 24. Run `nvm use` before any command.
- No new npm dependency. The parser is hand-written.
- `src/framework/geometry/data-format.js` imports nothing but `./errors.js`. It, `src/framework/data.js` and everything they reach stay DOM-free, `three`-free and `node:`-free (`test/worker-layering.test.js`).
- OCCT and Manifold never boot in one test file. OCCT tests go in a file whose name ends `-occt.test.js`.
- Number types accepted: `F32`, `F64`, `I8`, `U8`, `I16`, `U16`, `I32`, `U32`. Header at most 65,536 bytes. At most 256 arrays. Array names 1 to 64 characters, never `__proto__`, `constructor` or `prototype`. Shapes at most 4 dimensions of non-negative integers.
- The dry-run refusal is an error with `code === "DATA_IN_DRY_RUN"` and message `data is read only in a real build`.
- The unknown-name message is exactly: ``data: unknown data "<name>" — declare it in the part's `data` field``.
- No caller inside `src/` or `bin/` passes a data map to a dry-run kernel in this release.
- `CONTRACT_VERSION` does not change. `package.json` version becomes `0.233.0`.
- Do not use module-scoped `Symbol()`, `WeakMap` or `instanceof` to recognise the error across modules; compare `err.code` (partforge-cloud's worker holds two copies of this code).
- Commit after each task. Do not push and do not open a pull request; Scott asks for those.

## Review Focus

1. **A truncated or lying file.** A header whose `data_offsets` run past the end of the file, or whose byte length disagrees with `shape`, must be refused by name, never read out of bounds or returned short. (Task 1)
2. **A build that writes into an array.** `k.data("x").a.data[0] = 9` in one build must not be visible to the next `k.data("x")` call, in the same build or a later one. (Task 3)
3. **A worker rebound to another part.** After a part with `data: { face }`, a part with no `data` must get the unknown-name error for `k.data("face")`, not the previous part's arrays. (Task 4)
4. **A build that tolerates a missing array in a dry run.** `const f = k.data("x"); const pts = f?.points?.data ?? []` must still come back untrusted from `probeSubPartPose`. (Task 5)
5. **STEP export of a data-built subdivision body.** It must produce a file (tessellated), plain and in a kit, not an OCCT error. (Task 6)

---

### Task 1: The safetensors parser

**Files:**
- Create: `src/framework/geometry/data-format.js`
- Create: `test/data-format.test.js`
- Create: `test/helpers/safetensors.js` (a writer for tests only)
- Create: `test/fixtures/data-python.safetensors` (written once by the Python `safetensors` package; commit the file and, in a comment at the top of the test, the three-line script that made it: arrays `a` F32 `[2,3]` = 0..5, `b` I16 `[4]` = -2,-1,0,1)
- Modify: `src/framework/geometry/errors.js` (add `DataFormatError`, `.code = "BAD_DATA_FILE"`)

**Interfaces:**
- Produces: `parseDataFile(bytes: ArrayBuffer | ArrayBufferView): Record<string, { data: TypedArray, shape: number[], dtype: string }>`; a null-prototype object, arrays in header order, each `data` an aligned copy.
- Produces: `DATA_DTYPES: Record<string, { bytes: number, array: TypedArrayConstructor }>`, the eight types.
- Produces (tests only): `writeSafetensors(arrays: Record<string, { dtype, shape, data }>, { pad = 0, metadata } = {}): ArrayBuffer` in `test/helpers/safetensors.js`. `pad` adds spaces to the header so offsets can be made unaligned.

- [ ] **Step 1: Write the failing tests** in `test/data-format.test.js`:
  - `round-trips each number type`: for each of the eight dtypes, write `[1, 2, 3]` shape `[3]`, parse, expect the right typed-array class, `shape` `[3]`, `dtype` equal, values equal.
  - `keeps row-major order and shape`: F32 shape `[2, 3]` values 0..5 → `Array.from(data)` is `[0,1,2,3,4,5]`.
  - `reads an unaligned array`: `pad: 1` with an F64 array → values correct.
  - `reads a file written by Python`: the fixture → `a` and `b` as described above.
  - `ignores __metadata__`: present in the header, absent from the result.
  - `returns copies`: mutating `result.a.data` does not change a second parse of the same bytes.
  - One refusal test each, asserting `code === "BAD_DATA_FILE"` and that the message names the array where there is one: file shorter than 8 bytes; header length larger than the file; header over 65,536 bytes; header not JSON; header not an object; unsupported dtype `F16` (message contains `F16` and the array name); 5-dimensional shape; negative or fractional dimension; `data_offsets` past the end of the file; byte length not equal to `product(shape) × bytes`; two overlapping ranges; a gap between ranges; 257 arrays; a 65-character name; the names `__proto__`, `constructor`, `prototype`.
- [ ] **Step 2: Run** `npx vitest run test/data-format.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `parseDataFile` and `DATA_DTYPES`. Read the header length with `DataView.getBigUint64(0, true)` and refuse above the cap before converting to a number. Decode with `TextDecoder`. Build the result on `Object.create(null)`, reading `dtype`, `shape`, `data_offsets` by name from each entry. Copy each array with `buffer.slice(begin, end)` then wrap in its constructor.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Parse safetensors data files"`.

### Task 2: Resolving a part's `data` declaration

**Files:**
- Create: `src/framework/data.js`
- Modify: `src/framework/asset-decls.js` (add `dataFor`)
- Modify: `src/framework/pose-probe.js:25` (fold `dataFor(part)` into the declarations array)
- Modify: `src/testing/assets.js` only if `nodeAssetSources` needs no change (it should not; confirm)
- Test: `test/data-resolve.test.js`

**Interfaces:**
- Consumes: `parseDataFile` (Task 1); `makeAssetResolver`, `resolveDecl` (`asset-resolve.js`).
- Produces: `dataFor(part): Record<string, DataSource> | undefined`. No params argument: `data` has no function form. A function-valued `part.data` makes `resolveData` throw ``resolveData: `data` must be a plain { name: source } map``.
- Produces: `resolveData(decl): Promise<Map<string, { digest: string, arrays: Record<string, {data, shape, dtype}> }>>`.
- Produces: `isNoDataSource(src): boolean`, true for `""`, `null`, `undefined`.
- Produces: `ensureData(kernel, decl): Promise<void>`: registers each resolved entry through `kernel._registerData`, skipping one whose `kernel._dataDigest(name)` already equals its digest. A kernel without `_registerData` is left alone.

- [ ] **Step 1: Write the failing tests**: resolves bytes, a typed-array view, a thunk and a `{ default }` module wrapper to the same arrays and digest; the digest is the lowercase hex SHA-256 of the file bytes; a bad file rejects with `BAD_DATA_FILE`; a number as a source rejects with `resolveData: a data source must be bytes, a URL, or a thunk returning one`; a function `decl` rejects with the message above; `ensureData` on a stub kernel registers once, and not again for the same digest; `dataFor({})` is `undefined`.
- [ ] **Step 2: Run** `npx vitest run test/data-resolve.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, mirroring `src/framework/images.js` line for line (own cache `Map`, `sha256Hex` over the file bytes).
- [ ] **Step 4: Run.** Expected: PASS. Also run `npx vitest run test/pose-probe` and `test/mount-no-paper.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Resolve a part's data declaration"`.

### Task 3: `k.data` on both kernels

**Files:**
- Create: `src/framework/geometry/data-store.js`
- Modify: `src/framework/geometry/manifold-backend.js` (beside `images`, ~lines 446 and 1867–1887)
- Modify: `src/framework/geometry/occt-backend.js` (beside `images`, ~lines 243, 882, 969–980)
- Modify: `src/framework/geometry/kernel.js` (`KERNEL_OPS` gains `"data"`; add the JSDoc `@property`)
- Modify: `docs/KERNEL-CONTRACT.md` (a row for `data(name)` after `heightfield`: required on both backends, parity exact, additive, fed by `_registerData`)
- Modify: `test/kernel-contract.test.js` only if a list there needs the new op
- Test: `test/data-kernel.test.js` (Manifold), `test/data-kernel-occt.test.js`

**Interfaces:**
- Produces: `createDataStore(): { register({name, digest, arrays}), digest(name), prune(keep: Set<string>), read(name) }`. `read` returns a new null-prototype object whose entries are `{ data: <copy via .slice()>, shape: [...shape], dtype }`; for an unknown name it throws an `Error` with the exact unknown-name message from Global Constraints.
- Produces on both kernels: `data(name)` (= `store.read`), `_registerData`, `_dataDigest`, `_pruneData`.

- [ ] **Step 1: Write the failing tests** in `test/data-kernel.test.js` (boot with `bootManifoldKernel()`, register with `kernel._registerData` directly):
  - `reads registered arrays`: values, shape and dtype come back.
  - `an unknown name throws`, asserting the exact message.
  - `a build cannot poison the next read`: write into `k.data("x").a.data` and into `.shape`, read again, expect the original.
  - `_pruneData drops names not kept`.
  - `data feeds the geometry cache by content`: build `k.box` sized from `k.data("x").a.data[0]` twice → second is a cache hit (`kernel.cacheStats()`); re-register with a different value and digest → a miss and a different bounding box.
  The OCCT file repeats the first two through `bootOcctKernel()`.
- [ ] **Step 2: Run** `npx vitest run test/data-kernel.test.js test/data-kernel-occt.test.js`. Expected: FAIL, `k.data is not a function`.
- [ ] **Step 3: Implement** `data-store.js`, then one `createDataStore()` per kernel instance wired to the four members. Do not track anything with `T()`: the store is plain data with kernel lifetime, like `images`.
- [ ] **Step 4: Run** the two files plus `npx vitest run test/kernel-contract.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Add k.data to both kernels"`.

### Task 4: Wiring into jobs, the Node boots and the CLI

**Files:**
- Modify: `src/framework/jobs.js` (after the vectors block that follows line ~466)
- Modify: `src/testing/manifold.js`, `src/testing/occt.js` (a `data` boot option, after `images`)
- Modify: `bin/cli.js` (`bootKernel`: pass `data`, empty sources filtered with `isNoDataSource`)
- Modify: `types/testing.d.ts` (the `data` boot option)
- Create: `test/fixtures/data-cage-part.js` and `test/fixtures/data-cage.safetensors`
- Test: `test/data-jobs.test.js`, `test/data-cli.test.js`

**Interfaces:**
- Consumes: `dataFor`, `ensureData`, `isNoDataSource` (Task 2); `_pruneData` (Task 3).
- Produces: `bootManifoldKernel({ data })`, `bootOcctKernel({ data })`.
- Produces the fixture part: `data: { cage: new URL("./data-cage.safetensors", import.meta.url) }`; arrays `points` F32 `[8,3]` (a 20 mm cube's corners), `faces` U16 `[6,4]` (outward-wound quads), `bulge` I16 `[8,3]` (unit offsets along each corner's diagonal); one slider `bulge` 0–5 default 0; one sub-part `body` whose build returns `k.subdiv(k.cage({ mesh: { points, faces } }))` with `points[i] + bulge × offset[i]`. Generate the file with `writeSafetensors` in a one-off script and commit the bytes.

- [ ] **Step 1: Write the failing tests.**
  - `test/data-jobs.test.js`, modelled on `test/images-jobs.test.js`: a `generate` job on the fixture part returns a mesh; a job for a part with `data: { cage: "" }` posts the progress note `no data source declared for "cage" — skipping` and the build fails with the unknown-name message; after a job for the fixture part, a job on the same kernel for a part with no `data` whose build calls `k.data("cage")` fails with the unknown-name message (Review Focus 3).
  - `test/data-cli.test.js`: `node bin/cli.js measure test/fixtures/data-cage-part.js` exits 0 and prints `watertight`; with `--params '{"bulge":3}'` the reported volume is larger. The fixture also declares `probes: { firstX: (k) => k.data("cage").points.data[0] }`; `measure` reports `firstX` as `-10` (a declared probe is handed the real kernel, so `k.data` works there).
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** In `jobs.js`, run the block unconditionally (as the vectors block does) so the prune also runs for a part with no `data`: filter empty sources with the progress note, `await ensureData(kernel, declared)` when any remain, then `kernel._pruneData?.(new Set(Object.keys(declared)))`. In the Node boots, `ensureData(kernel, nodeAssetSources(data))`.
- [ ] **Step 4: Run** both files and `npx vitest run test/worker-layering.test.js test/images-jobs.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Register data before every build"`.

### Task 5: Dry runs refuse `k.data` unless handed a data map

**Files:**
- Modify: `src/framework/geometry/errors.js` (add `DataInDryRunError`, `.code = "DATA_IN_DRY_RUN"`, default message from Global Constraints)
- Modify: `src/framework/geometry/probe.js` (`createProbeKernel`, `createValidatingProbe`, `runValidatingProbe`)
- Modify: `src/framework/pose-probe-core.js` (`makeProbeSession`, `probeSubPartPose`)
- Modify: `src/framework/backend-select.js` (`detectBackends`, `probeOrganicParts` take and pass `data`)
- Modify: `src/framework/lint/rules-build.js` (`build-throws`, `probe-throws`)
- Test: `test/data-dry-run.test.js`, `test/lint-data.test.js`

**Interfaces:**
- Consumes: `createDataStore` (Task 3) to serve a handed map with the same copy semantics.
- Produces: `createProbeKernel({ data } = {})`, `createValidatingProbe({ maxOps, data })`, `runValidatingProbe(part, p, d, { maxOps, data })`, `probeSubPartPose(sp, ctx, { scope, data })`, `detectBackends(part, params, { data } = {})`. `data` is the `Map` `resolveData` returns. With a map that has the name, `k.data(name)` returns copies, is not recorded as a fabricated query, and (in the pose probe) does not set `state.queried`. Without one, or for a missing name, it throws `DataInDryRunError`.
- Produces: `runValidatingProbe(...).throws[i].code` and `.probeThrows[i].code`, the thrown error's `code` or `undefined`.
- Produces: `probeSubPartPose` result gains `dataRefused: true` when the catch saw `DATA_IN_DRY_RUN`.

- [ ] **Step 1: Write the failing tests** in `test/data-dry-run.test.js`:
  - `createProbeKernel refuses k.data`: throws with `code === "DATA_IN_DRY_RUN"`.
  - `createProbeKernel serves a handed map`: returns the arrays; a second read is unaffected by writing into the first.
  - `the pose probe refuses k.data`: the fixture part's `body` → `{ trusted: false, threw: true, dataRefused: true }`.
  - `a build that swallows the refusal is still untrusted` (Review Focus 4): a sub-part whose build is `try { k.data("x") } catch {} return k.box({ w: 1, d: 1, h: 1 })` → `trusted === false` and `dataRefused === true`. The throw does not escape here, so the session must record the refusal in `state` at the moment it throws and the trusted checks must read that flag.
  - `the pose probe trusts a build handed its data`: same fixture with `{ data }` → `trusted: true` and `cages.length === 1`.
  - `detectBackends answers manifold` for the fixture part.
  - `runValidatingProbe carries the code` on `throws[0].code`.
  In `test/lint-data.test.js`: linting the fixture part reports no `build-throws` finding of any severity; a part whose declared `probes.x` reads `k.data` reports no `probe-throws`; a part whose build throws a plain `TypeError` before `k.data` still reports the `build-throws` error.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** In `probe.js` add `data` to `kernelQueries` and to `NOT_FABRICATED`. In `pose-probe-core.js` add `data` to that file's own `kernelQueries`; on refusal set a `state.dataRefused` flag before throwing and make the trusted checks read it. In `rules-build.js` filter out entries whose `code === "DATA_IN_DRY_RUN"` in both rules. Pass `data` through the listed callers; pass it from no call site.
- [ ] **Step 4: Run** both files plus `npx vitest run test/pose-probe test/lint test/backend-select`. Expected: PASS. Then `grep -rn "data:" src/framework/mount.js src/framework/jobs.js bin/cli.js | grep -i probe` must show no dry-run call passing a map.
- [ ] **Step 5: Commit** `git commit -m "Refuse k.data in dry runs unless handed the data"`.

### Task 6: STEP export of a data part

**Files:**
- Modify: `src/framework/backend-select.js` (`probeOrganicParts`)
- Test: `test/data-step-occt.test.js`, `test/data-export-select.test.js`

**Interfaces:**
- Consumes: `DataInDryRunError.code` (Task 5).
- Changes: in `probeOrganicParts`, a sub-part whose dry-run build threw `DATA_IN_DRY_RUN` is pushed as `{ name, ops: [], dataRefused: true }`. `organicExportParts` therefore includes it; `exactExportParts` (which filters on `ops.includes("subdiv")`) does not. The `shell` refusal does not apply to it.

- [ ] **Step 1: Write the failing tests.**
  - `test/data-export-select.test.js`: `organicExportParts(fixture)` is `["body"]`; `exactExportParts(fixture)` is `[]`; for a second fixture defined inline whose build reads data and returns `k.box`, `organicExportParts` also lists it; `organicExportParts` for `test/fixtures/cage-creature.js` is unchanged from before this task (record it first).
  - `test/data-step-occt.test.js`, modelled on `test/step-hybrid-occt.test.js`: a STEP export of the fixture part, given the Manifold mesh for `body`, resolves to text containing `ISO-10303-21` and a tessellated solid; the same through an `export-kit` request with a STEP 3D section yields a `print/*.step` entry (Review Focus 5).
- [ ] **Step 2: Run** both. Expected: FAIL (the first on the lists, the second with an OCCT error from `k.subdiv`).
- [ ] **Step 3: Implement** the change above: catch the error in the existing `try`, test `e?.code`.
- [ ] **Step 4: Run** both plus `npx vitest run test/export-step-hybrid.test.js test/step-subdiv-occt.test.js test/kit-export-guards.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Write a data part's STEP as a tessellated solid"`.

### Task 7: Public surface, docs and release

**Files:**
- Modify: the `partforge/geometry` entry file (find it from `package.json` `exports["./geometry"]`): export `parseDataFile`
- Modify: `types/part.d.ts` (`DataSource`, `data?: Record<string, DataSource>` beside `images`), `types/kernel.d.ts` (`DataArray`, `data(name: string): Record<string, DataArray>`), `types/geometry.d.ts` (`parseDataFile`)
- Modify: `docs/AUTHORING-PARTS.md`: a `## Numeric data` section after "Vector geometry" (the declaration, `k.data`, the eight number types and the limits, copies per call, what a data part gives up: full rebuild on every change, no posed or animated cached preview, faceted STEP, `meta.backend` for OCCT), a line in "Getting files into a part" that data has no drop target, and `k.data` in the kernel API table
- Modify: `docs/ERROR-PATTERNS.md`: one `##` each for the unknown-name message, `BAD_DATA_FILE` (listing the causes), and "STEP of a data part is faceted"
- Modify: `AGENTS.md`: one paragraph in Architecture naming `data.js`, `geometry/data-format.js`, `geometry/data-store.js`, the two dry-run refusals and the rule that no caller passes a map yet
- Modify: `package.json` (version `0.233.0`)
- Test: `test/data-docs.test.js`, `test/oracle-entry.test.js` if it pins exports

- [ ] **Step 1: Write the failing test** `test/data-docs.test.js`: the guide contains `## Numeric data` and each of the eight dtype spellings from `DATA_DTYPES`; `import("partforge/geometry")` (by the path the other entry tests use) exposes `parseDataFile`; `docs/ERROR-PATTERNS.md` contains the exact unknown-name message.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Write** the exports, types and docs.
- [ ] **Step 4: Run** `npx vitest run test/data-docs.test.js`, then `npm run typecheck`, `npm run lint`, `npm run docs:domains` (expect no diff), then `npm test`. Expected: all pass. Record the full-suite counts.
- [ ] **Step 5: Commit** `git commit -m "Document data assets and bump to 0.233.0"`.

---

## After the last task

Report to Scott: the full-suite result, the fixture's `measure` output at `bulge` 0 and 3, and anything a task could not verify. Do not push. The partforge-cloud design (asset kind, migration, copying assets when an agent borrows code) and phase 2 (data in dry runs) are separate pieces of work.
