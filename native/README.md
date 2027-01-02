# The native core

C++ ports of partforge's hottest per-vertex / per-triangle JavaScript,
compiled to one WebAssembly module that every JS host loads
(`src/framework/core/`), and compilable as plain native code for an app that
binds the same C calls into its own JS engine.

| File | Port of |
| --- | --- |
| `creased_normals.{h,cpp}` | `src/framework/geometry/creased-normals.js` — the shading/feature-edge pass every Manifold mesh goes through |
| `blend_surfaces.{h,cpp}` | `src/framework/geometry/blend-surfaces.js` — the analytic fillet normals that pass evaluates (all seven kinds: line, point, circle, path, spine, planes, and an unknown kind's "no normal") |
| `bvh.{h,cpp}` | `src/framework/oracle/bvh.js` + `min-wall.js` — the oracle's triangle BVH (raycast, closestPoint, distanceTo) and the min-wall pass |
| `js_math.h` | `src/framework/geometry/js-math.js` — partforge's own `hypot3` |
| `flat_map.h` | (no JS twin) the open-addressing hash map the ports use in place of `std::unordered_map` |
| `implicit_eval.{h,cpp}` | `src/framework/geometry/implicit/` `program.js` (runProgram/evalBatch), `primitives.js`, `frames.js` (xformPoint/xformDir), `expr-lower.js` (the UN/BIN/TER tables), `textures.js` (sampleTexture), `contact.js` (contactValue/bulgeOffset: the CONTACT and BULGE ops), `mesh-field.js` (meshDistance/regionOf: the MESH op of a `solid` leaf, on `bvh.cpp`'s closestPoint) — the implicit engine's field interpreter, and the session that holds a meshing run |
| `implicit_mesh.{h,cpp}` | `implicit/sparse.js` (evaluateLeaves), `mesher.js` (meshStore), `project.js` (projectVertices), `cleanup.js` (cleanupMesh) — sample, mesh and clean on the session |
| `implicit_detail.cpp` | `implicit/detail.js` (applySurfaceDetail, with the owner path's seamFade) — refine, project and displace for surface detail |
| `implicit_owner.cpp` | `implicit/mesher-owners.js` (meshStoreOwners), `crease.js` (cutCreases, untangle), `result.js` (triangleOwners) — the owner path of a contact root; its cleanup modes (owner guards in collapse, `project_owned`) are in `implicit_mesh.cpp` |
| `implicit_sharpen.cpp` | `implicit/sharpen.js` (sharpenMesh), `sharpen-corners.js` and `sharpen-mesh.js`: the sharpen stage, which puts vertices on the field's sharp edges and corners after cleanup (and the crease cut) and before untangle and detail. `ip_sharpen_constants` and `ip_flip_probe` are test only |
| `implicit_bracket.h` | `implicit/bracket.js` (solveBrackets) — the owner path's safeguarded Illinois edge solve, shared by the mesher and the crease cut |
| `implicit_math.h` | `js-math.js`'s `pfSin`/`pfCos`/`pfAtan2` and `implicit/noise.js` (latticeHash/valueNoise) |
| `implicit_probe.cpp` | (test only) `ip_math_probe`, which `test/implicit-native-math.test.js` calls to compare `implicit_math.h` with its JS, and `ip_bracket_probe`, which `test/implicit-bracket.test.js` calls to compare `solve_brackets` with `solveBrackets` |

## The contract: bit-identical, not close

Each port produces the same bits as its JS. `test/core-parity.test.js` builds
the reference parts (and inline forms reaching every fillet descriptor kind)
with the core off and on and requires byte-identical meshes and deep-equal
`measure()` output. Never loosen it to a tolerance: the core is a speed
switch, and everything downstream — change-tracker hashes, verify verdicts,
eval baselines, thumbnails — relies on it changing nothing else.

What keeping it exact takes, wherever you edit:

- **Arithmetic in double, storage in float32**, exactly where the JS does
  each (a JS `Float32Array` store rounds; JS arithmetic never does).
- **No `Math.hypot`** in a ported pass — engines disagree on it in the last
  bit (JavaScriptCore: libc++'s fused `std::hypot`; V8: Kahan-summed). The JS
  calls `hypot3` from `js-math.js`, the C++ calls `jsmath::hypot3`; both are
  `sqrt(x*x + y*y + z*z)`, rounded per operation.
- **`Math.max`/`Math.min` are `jsmath::jsmax`/`jsmin`**, never `std::fmax`/
  `fmin`: JS propagates NaN (and ranks +0 above -0); `fmax` drops NaN.
- **No libm transcendental**: the creased-normals pass gets its cosines
  computed once in JS and passed in, and the implicit engine's sin/cos/atan2/
  noise are partforge's own (`js-math.js`'s `pfSin` & co., fdlibm kernels
  built from + − × and floor only), ported to `implicit_math.h` — never
  `std::sin`, whose libm differs from every JS engine's.
- **No fused multiply-add**: the build passes `-ffp-contract=off` (clang on
  arm64 fuses `a*b + c` by default and the output drifts; measured, it buys no
  speed here — this code is bound by memory and branches).
- **SIMD only through per-lane exact ops**: the full module (below) is built
  twice from the same sources and flags, scalar and with `-msimd128`, and `core.js`
  boots the SIMD build when the engine validates a tiny v128 probe module
  (else the scalar one; `globalThis.PARTFORGE_CORE_SIMD = false` forces it).
  With `-msimd128` the compiler may vectorize ANY loop in any translation
  unit, so the rule is not "where SIMD is used" but "only ops that are exact
  per lane": `f64x2` add/sub/mul/div/sqrt round each lane exactly as the
  scalar op, and without `-ffast-math` nothing is reassociated. Never
  `-mrelaxed-simd` (its `madd` fuses) or `-ffast-math`. The parity suites
  (`test/core-parity.test.js`, `test/implicit-native-path.test.js`) run both
  builds.
- **The JS's order wherever it picks a winner**: Map insertion order, stable
  sorts (JS `TypedArray#sort` is stable — use `std::stable_sort`), first-wins
  ties, the same traversal stack order.

Changing a ported JS pass means changing its C++ in the same PR — the parity
test fails otherwise, which is the point.

## Data structures: free to differ, as long as no answer does

Only the ORDER of anything that decides a result has to be the JS's. How the
data is held is not, and the ports use that: flat hash maps (`flat_map.h`), a
vertex-major normals walk, edge pairing by sorted per-vertex buckets, a BVH
stored as one node struct per node with its triangles copied into leaf order,
fixed traversal stacks, a build that resets and sweeps only the bins a node
uses and takes each child's box from its parent's partition, and min-wall rays cast in
leaf order with the JS's first-wins tie-break kept explicitly. The top
comment of each `.cpp` says which of these it does and why each gives the
same bits.

Two rules come with that freedom:

- **Choose algorithms both sides can follow exactly.** The BVH build (bvh.js's
  binned surface-area heuristic) has no sort in it on purpose: a comparison
  sort's order under NaN keys is the sort algorithm's own, and no other sort
  reproduces V8's. A stable partition and fixed arithmetic leave nothing to the
  engine, NaN included.
- **Every new structure gets a test that fails when it is broken.**
  `test/core-structures.test.js` builds the meshes the reference parts never
  produce (three- and four-way edges, a large fan, centroid ties at -0/+0, NaN
  and infinite coordinates, piles of coincident triangles, a tree past the
  build's depth limit, a plate where every min-wall ray ties) and compares the
  BVH itself through `bvh_fingerprint`, not only its answers; each case was
  checked by deliberately breaking the structure it covers. The core's WASM
  stack is 64 KB, so recursion keeps per-level state small (the build's bin
  scratch lives on the builder, not the stack).

### The implicit engine: a session, and the orders it keeps

The implicit engine is not one call but a run of stages over shared state, so
its ABI is a **session**: `ip_session_create` returns an id (≥ 1; sessions
are independent and several may be live), `ip_tex_add` / `ip_mesh_field_add` /
`ip_prog_add` copy in the part's textures, mesh fields and programs (their
indices are the add order, which must be the plan's), then `ip_sample` →
`ip_mesh` → `ip_cleanup` → `ip_sharpen` → `ip_detail` each read and write the session's leaf
store and mesh in place, and only the final mesh is copied out (`ip_positions`,
`ip_indices`, `ip_normals`, …).
`ip_session_destroy` frees it. `src/framework/core/implicit-core.js`
(`NativeSession`, `meshImplicitCore`) is the one JS caller: it validates
inputs before any call, treats a refusal (a nonzero code) as "let the JS
answer", and poisons the instance only on a trap or failed allocation.

**Narrowing.** `ipe::eval` does not run a union of many primitives whole at
every point (`narrow`, `eval_cluster` in `implicit_eval.cpp`): it bounds the
primitives over the points' ball with interval.js's rules, drops the operands
that cannot reach the result there, and halves the cluster while that still
helps. The JS has no twin of it, and needs none: a dropped operand would have
added exactly nothing, so every value keeps the JS's bits
(`test/implicit-native-narrow.test.js`). It reads only programs of rigid
frames, primitives and unions; a new op makes a program run whole until
`narrow` has bounds for it.

**The cached sample.** A preview build with a sample cache
(`implicit/sample-cache.js`) samples through `ip_sample_cached`, which is
`ip_sample` (that one is now `ip_sample_cached` with four nulls) plus two
inputs. `base3` is an anchored plan's first world cell: a sample's coordinate is
then `(double)(base3[a] + i0 + i) * edge` — the integer sum first, then one
multiply, as sparse.js writes `(base[a] + i) * edge`. That is NOT the double
`origin[a] + (i0 + i) * edge` gives even though `origin = base · edge`, so the
two formulas must never be mixed. `skip`/`preVals`/`preOwners` (125 per leaf, in
plan order) carry the leaves the JS cache already holds: a skipped leaf's
samples (and owners) are copied into the store as they are — no interpreter, no
outer-layer raise, no zero nudge, and it never sets `clipped`, which is sound
because `leafKeys` keys no leaf touching the grid's outer layer. The interpreter
batches hold unskipped leaves only (the interpreter is lane-local, so which
leaves share a batch decides nothing). `NativeSession.sample` does the cache
lookups before the call and reads the store back once after it to put every
keyed, unskipped leaf, so a warm build on the core is byte for byte a cold
one, and the same bytes as the JS's.

The orders that decide a result, and so must stay the JS's however the data is
held (each `.cpp`'s top comment has the full list):

- **Edge-key creation order in the mesher**: a crossing vertex is numbered when
  its edge is first met — leaves in store order, cells (l, j, i), the Kuhn tets
  in order, a triangle's corners left to right. The weld tables (a per-leaf
  local table, and a `flat_map.h` map for edges on leaf faces) are only found
  and inserted, so they decide nothing; the creation order decides everything.
- **Leaf-group order in projection**: the JS batches vertices by leaf, the core
  by program. That is free only because a vertex's move reads only itself and
  the interpreter is lane-local; anything that lets one vertex's move see
  another's would make the grouping an order that decides.
- **Collapse incidence order**: triangles in order, edges (c, c+1), and b's
  incident triangles walked in the order the JS pushed them (CSR filled in
  triangle, corner order); a collapse's kill/rename follows it, so it decides
  which triangles survive and how they are renumbered. The preview tier's
  decimation passes are the same walk again over each pass's compacted mesh.

**The MESH op** (`[26, dst, p, slot]`, a `solid` leaf) is `meshDistance` per
lane. `ip_mesh_field_add` takes buildMeshField's arrays as data: the vertices (9
doubles per triangle, mesh order) and the pseudonormals (21 doubles per triangle).
The C++ never recomputes the normals. The session builds a BVH over the vertices
with `bvh.cpp` and frees it with the session. A Manifold soup's JS BVH holds float32
vertices and the session's holds doubles. That changes no bit: `bvh.cpp` stores only
vertex coordinates in the vertex type, and does all arithmetic in double. So the
query reports the JS's triangle, point and distance, ties on shared edges and corners
included. A program whose MESH slot the session lacks is refused, as a missing
texture slot is (`ipe::runnable`). The sample cache's leaf keys are made in JS
(`leafKeys`) and carry each mesh's digest, so the native cache path needs nothing more.

**The CALL op** (`[27, dst, p, slot]`) runs a shared formula: an expr of
`MIN_SHARED_OPS` (32) ops or more, held once per tree in `textures.formulas` however
many programs read it (program.js's `formulaTable`; `ip_formula_add` takes it, after the
textures). A goo field splits into thousands of programs that differ only in their
primitives, and each used to carry its own copy of every formula. Its leaf keys carry the
digests of the formulas a program calls, and `programOps` weighs a CALL as its formula's ops,
so the preview grid chosen is the one the inlined ops gave.

On the SIMD build a formula is also **compiled** to a WebAssembly function of its own
(`src/framework/core/formula-jit.js`), put in the module's exported function table and
called in place of the interpreter (`ip_formula_compiled`): about a quarter of the
time per point on a 1,100-op formula. It is the same contract as everything here, held by
`test/formula-jit.test.js`: one exact lane op per interpreter op, in its order. What it may do
is merge equal ops, run constant ops once per call, and work on `UNROLL` pairs of lanes
side by side. Constants are read from memory, so a slider edit reuses the module. A change to
`un_fn` / `bin_fn` / `ter_fn` or `pf_sin` / `pf_cos` is a change there too. A formula that
samples a texture, the scalar build, an engine that refuses the module and
`globalThis.PARTFORGE_FORMULA_JIT = false` all leave it to the interpreter. The planner's
block-centre probes (`expr-probe.js`) call the same modules from JS, on a small memory of their own.

A surface detail `expr` height of that length joins the same table, after the tree's own formulas,
and its detail program is the one CALL. `ip_detail` displaces vertices in blocks of `BATCH`, so an
expr height (long or short) is evaluated for a block of points at a time where detail.js runs them one
by one. Each vertex still sums its entries in order from its own position, so the bits are the same.

The `contact` node's two ops keep `contact.js`'s order per lane (planning stays
in JS; a program carries its clearance `cl` baked in):

- **CONTACT** (`[14, dst, p, cl, nK, nA, kid × nK, (ia, ib, ax, ay, az, r0,
  band, k) × nA, (child, rank) × nK]`): the attachment weights in attachment
  order; then for each slot i in order, c_i = v_i maxed with every other slot
  j's `cut + w·(v_i − cut)` (`cut = (v_i − v_j + cl) · 0.5`; w is the pair's
  FIRST attachment's weight, either order, else the bare cut; a bare cut with
  `v_i + v_j > cl + 1e-9·(|v_i| + |v_j| + cl)` lies below v_i and is skipped,
  on both sides, changing no bit), and value = min over the c_i in slot order;
  then each attachment with `k·w > 0`, in order, `min(value, unionN([c_a, c_b],
  2, k·w))`. Distances are `sqrt(dx·dx + dy·dy + dz·dz)`. The pair → first
  attachment lookup reads only the program, so the core tables it once per op;
  it decides nothing the JS's per-lane search does not. The decoder refuses a
  slot index (ia, ib) that does not name an operand.
  A contact node is always the spec's root (a nested one is a compile error,
  ir.js), so every CONTACT op ends in `child × nK` (each slot's original child
  index, below `MAX_OWNER_K` = 127, which the decoder checks) and `rank × nK`
  (each slot's tie rank). They feed the CAPTURE (`ip_eval_contact`,
  `NativeSession.evalContact` — program.js's `evalBatchContact`/`captureOwner`),
  per lane after its value, from the lane's own c_i and attachment weights:
  cuts and shares (each slot's c_i at its child's column; then each attachment
  with `w > 0` and `k·w > 0`, in order, lowers both of its children's shares to
  `unionN([c_a, c_b], 2, k·w)` when below), the piece (slots in order, each
  slot's least share over the attachments touching it; strictly less wins, a
  tie to a slot whose own c_i is its share, then the lesser rank, then the
  lesser child) and the owner (the first least c_i in slot order, merged to the
  lesser child of any attachment with `w > 0` holding it, until stable).
  `ip_sample` with `ownerK > 0` (an
  owner plan) captures the piece alongside each sample's value, the zero
  nudge's own for a nudged sample, and stores −1 (AIR) where the stored float32
  is ≥ 0 (`ip_leaf_owners`, int8 per sample) — sparse.js's leaf `owner`.
- **BULGE** (`[15, dst, src, p, nR, (cx, cy, cz, A, rho) × nR]`): `src −` the
  regions' `A·(1 − t²)²` (t = distance / rho, 0 for t ≥ 1) summed in order from
  +0.

Likewise detail's midpoints are numbered in creation order (triangles in
order, edges v0v1, v1v2, v2v0); its midpoint map is per-vertex chains, only
found and inserted.

**The owner path** (a contact root; `meshImplicitCore` runs it whenever
`compiled.ownerRoot ≥ 0`): `ip_set_contact` hands in the contact's attachment
table, clearance and gap with `contact.js`'s CREASE_SNAP, CREASE_TOL and
DETAIL_SEAM_FADE (one home for the constants), then `ip_mesh_owners` →
`ip_cleanup` → `ip_crease` → `ip_sharpen` → `ip_untangle` → `ip_detail`, and `ip_tri_owners`.
An owner mesh carries `vertOwner`, `ownerHeld`, `pinned` and (once cut)
`crease` per vertex through every stage (`ip_vert_owner`, …); a plain mesh
clears them, and the existing stages switch to their owner modes on an owner
mesh. Evaluations of mesh or grid points with a leaf's program go through
`eval_points` (bucketed by program, which decides nothing since the
interpreter is lane-local); the exceptions are `project_owned`, which calls
`ipe::eval` / `eval_contact` directly (a vertex's share and cuts, point by
point). The orders that decide a result:

- **The mesher**: owner-owner edge records numbered when first met (leaves,
  cells, Kuhn tets, corner pairs a < b); emission is meshStore's order with
  each refined tet's split edges taken in ascending key order and its
  sub-tets in (s1, s2) order; a crossing toward an air node is numbered when
  its unordered node pair is first met.
- **The crease cut**: the crossing edges in triangle, corner order (first
  seen wins), snaps and then splits in that order.
- **untangle**: JS Sets keep insertion order and here it decides results — a
  ring's centroid is summed in ring order, a fan's order is the order a
  collapse rewrites and relinks its triangles, and the round's `touched` set
  orders the next flipped list (which orders the swaps). So fans are vectors
  with Set semantics (append when absent, erase in place), rings are read off
  them in order, and `touched` is an insertion-ordered list. The edge →
  triangle lists are only counted or read at length two, so only their
  contents must be the JS's.

**The sharpen stage** (`ip_sharpen`, on both paths; `implicit_sharpen.cpp`) keeps its
tables (`sharp`, `sharpPlanes`) in the session. untangle carries them through its
compaction; every other stage that makes or changes the mesh clears them, detail
included, as the JS's detail drops them. `ip_sharp_count` gives the counts the result's
`stats.sharpEdges` and `stats.sharpCorners` report, read after untangle and before
detail; `ip_sharp_marks` hands the per-vertex table itself to the result's `sharp` (a mesh
without detail only: the backend leaves those vertices out of field-normal shading). The orders that decide a result:

- **Candidates** in the order the triangle list first names their edge (the
  adjacency's counting sort, as sharpen-mesh.js builds it); the density rule counts
  per leaf program before any read. Edge keys are `lo * nv + hi` in 64 bits.
- **The commit**: moves, then splits, in candidate order. The changed triangles are an
  insertion-ordered list (the JS iterates `touched.keys()`), each with its candidates and
  how each changed it in touch order; the field-flip memo compares both lists. A Map's
  delete is a −1 sentinel in `flat_map.h`.
- **Corners**: groups in candidate order, each searched against its first member's point;
  the best member has the fewest mesher planes, then the largest clearance, the first on
  a tie. The earlier corner vertex is the first in creation order within the merge radius.
  The second corner pass offers its planes in u's fan order, each edge point once.
- **Step 7** retries the first round's solved candidates in the new mesh's edge order.

A vertex owner that is not a child index below ownerK (the JS would index
its shares past the point's own) makes `ip_mesh_owners` refuse, and the JS
answers.

Measure a change with `npm run bench:core` (`BENCH_BASELINE=<an older
core-wasm.js>` runs both builds side by side, alternating, so machine load
hits both alike — absolute timings on a shared machine are not comparable
run to run). It also checks every result against the JS. The implicit engine
has its own: `npm run bench:implicit -- --core both` (JS and native per
stage, CPU time; a contact root such as the hand runs the owner path, its crease
cut and untangle timed as `seam`), with CI's gates in `test/implicit-speed.test.js`.

## Building

```bash
node scripts/build-core-wasm.mjs          # needs Emscripten's em++ (brew install emscripten)
node scripts/build-core-wasm.mjs --check  # no compiler: are both outputs current?
```

It writes two modules, both committed, each WebAssembly base64-encoded in a plain
ES module with a hash of these sources and the build flags:

- `src/framework/core/core-wasm.js`, the **base** build: `BASE_SOURCES`
  (`blend_surfaces.cpp`, `bvh.cpp`, `creased_normals.cpp`), scalar only, about
  100 KB. Every worker imports it statically, so every part's first load pays for
  it. Keep it small: `test/core-wasm.test.js` caps its size.
- `src/framework/core/core-full-wasm.js`, the **full** build: every `.cpp` here,
  the implicit engine included, scalar and SIMD, about 300 KB each. `core.js`
  imports it on demand (`loadFullCore`), so only a part that calls `k.implicit`
  downloads it, and it then replaces the base build for every pass.

A new `.cpp` joins the full build automatically. Add it to `BASE_SOURCES` only if
every part needs it. The base sources must not depend on the implicit ones, or
the base build stops linking alone. The implicit sources share `flat_map.h` and
`js_math.h` with them, and may call the base C API: `implicit_eval.cpp` calls
`bvh.h` for the MESH op, which the full build links. `test/core-wasm.test.js` recomputes that hash, so a C++ edit
without a rebuild fails CI even though CI has no compiler. A JS module rather
than a `.wasm` file because partforge ships as source into a browser worker,
Node (the CLI, tests, a host's server), and `blob:` hosts — an import works in
all of them with no loader or asset-URL rewriting, and instantiates
synchronously.

### Optional field cache for interactive previews

A host can opt in with `runWorker(part, { fieldCache: true })`. The default
is off. Use it for repeated edits to expensive world-space expressions.
Alternatively pass a synchronous predicate as fieldCache. It receives
`{ fieldCount, maxOps }` for eligible plans, counting distinct expression
objects and the largest compiled expression operation count. This lets a
host change policy across worker rebinds. Budget checks still apply.
The worker keeps the existing whole-leaf cache. On a miss, the private
WASM instance evaluates only new points for each eligible expression
and runs the residual blend with those double values in the original
operation order. See `implicit_fields.cpp` and `field-cache.js`.
Texture-dependent or transformed expressions stay in the residual
program. Boundary leaves, exact float32 zeros, contact owners, JS fallback
and print/export keep their normal paths.

The budget applies to grid payload, separate from the ordinary sample
cache, WASM scratch space and viewer. The worker uses browser hints when
available. At 2 GiB of reported device memory or less it bypasses grids.
Mobile workers allow 32 MiB, or 64 MiB at 8 GiB or above. Other workers
allow 128 MiB, lowered to 64 MiB when reported memory is at most 4 GiB.
A plan that cannot fit drops the old instance before native sampling.
An instance exceeding the grid allowance plus 96 MiB of workspace is
discarded after use. The worker also releases its reference on rebind,
cache clear or 30 seconds of inactivity. Browser timer throttling and
garbage collection can delay physical reclamation.
