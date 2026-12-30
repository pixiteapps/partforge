# The partforge kernel contract

**Contract version: 4** (introduced in partforge 0.63) — mirrored by `CONTRACT_VERSION`
in `src/framework/geometry/kernel.js` and asserted by `test/kernel-contract.test.js`;
see [Versioning](#versioning) for what may change under which version bump.

This document is the portable seam of partforge. A part's `build(k, p, d)` is a pure ESM
function written against the kernel `k` and the `Solid` handles it returns — no framework
imports, no DOM, no backend types. That means **the kernel interface is the interchange
format**: any host that implements this contract can run any partforge part, and an LLM
given this document plus one exemplar part has everything it needs to write correct
geometry. There is deliberately no separate file format or DSL.

The contract has two halves:

- **Machine-checked:** the op lists in `src/framework/geometry/kernel.js`
  (`KERNEL_OPS`, `SOLID_OPS`, `OCCT_ONLY_OPS`, `ROUTED_CAD_OPS`, `*_OPTIONAL_OPS`) and their `@typedef`
  signatures. `test/kernel-contract.test.js` and the OCCT twin in
  `test/occt-backend.test.js` assert each backend exposes exactly these ops, so the list
  cannot silently drift from the implementations. **Those lists are normative.**
- **Prose (this doc):** the semantics an implementer or generator cannot read off a
  signature — coordinate conventions, value semantics, validation rules, error taxonomy,
  what parts may and may not rely on across backends.

Audience: backend/host implementers, and anyone (human or LLM) generating parts outside
this repo. For *authoring guidance* — usage tables, worked snippets, control-panel schema
— read `docs/AUTHORING-PARTS.md`. Where the two overlap (the op tables), this doc
carries the conformance semantics and that one the usage guidance;
`test/kernel-contract.test.js` keeps this doc's op coverage in sync with the code.

## Conformance classes

**Core class.** A conforming core kernel implements every op in `KERNEL_OPS` and
every `Solid` op in `SOLID_OPS`, *except* that the B-rep ops (`fillet`, `chamfer`,
`shell` — the `OCCT_ONLY_OPS` list — and `toSTEP`) may instead throw
`KernelCapabilityError`. Exception to the exception: `fillet(0)` / `chamfer({d: 0})`
(a magnitude that is exactly the number `0`, either calling convention) is the
**identity** on every class — it returns the solid unchanged and must not throw, so a
parametric radius dialed to 0 builds on a core kernel with no guard in the part.
`shell` has no identity form (`t: 0` means zero-thickness walls — degenerate, not
identity) and always throws on core. Kernels built from this repo get the stubs for
free: `addSugar()` generates the Solid-level stubs (including the zero-magnitude
identity) for whichever `OCCT_ONLY_OPS` a backend leaves undefined, and
`finishKernel()` stubs `toSTEP` (a kernel-level op, so it is not in that Solid-op
list).

**The in-repo Manifold backend is the reference core kernel, and since contract v3 it
implements `fillet` and `chamfer` natively** (`mesh-fillet.js` — tangent-tool CSG).
Its coverage and tolerance band are part of the contract:

- **Edge classes:** straight sharp edges with planar flanks; circular-arc sharp
  edges whose flanks are surfaces of revolution about the arc axis (bore rims,
  cylinder rims, the arcs where blends meet a face) — full circles included;
  planar-rim edges (an edge lying in a face plane at a constant wall angle — the
  rims of any extruded outline); and, since 0.138, curved-face edges between two
  curved faces (a boss meeting a tube, a cross hole's rim, the ellipse where a plane
  cuts a cylinder), blended with a per-vertex cross-section. Convex edges subtract a
  cutter; concave edges union a filler. A selection the mesh class cannot blend
  throws `KernelCapabilityError` so the host can reroute that build to a B-rep
  kernel: an edge that flips between convex and concave along its length, a bend
  tighter than the radius, a knife edge (anti-parallel flanks), a curved-face
  selection over the mesh fillet's complexity budget, or a function selector.
  There is no partial blending — one such edge reroutes the whole sub-part.
- **Tolerance band, not identity:** the blend surface is the exact rolling-ball
  (fillet) or setback-chord (chamfer) surface to within tessellation, plus
  micron-scale robustness allowances (tool overshoot past tangency and seam-grazing
  guards, all ≤ ~1e-3 mm). Volumes agree with the B-rep result to ~0.1% on covered
  edge classes. **Corners:** where exactly three selected straight convex chains meet
  at a mutually orthogonal vertex (a box corner), the fillet caps it with the
  rolling-ball sphere octant. A two-chain corner in a common face plane (a rim
  corner) blends by turn direction: SALIENT corners steer the band around a small
  arc (the silhouette rounds by about the blend radius inside the band), and REFLEX
  corners get the rolling-ball pivot — the face's blend boundary rounds into an arc
  of the blend radius about the vertex, exactly what a ball rolling into an inside
  corner leaves. Every other junction of blended chains is a **mitre** (the blend
  surfaces intersect), where the B-rep class builds a kernel-specific vertex blend
  instead — parity at such corners is approximate, like `roundedBox`'s documented
  corner carve-out.
- **New surfaces:** like the B-rep op, a mesh blend produces new surfaces — feature
  labels upstream of the call do not survive through it (attribution uses the
  fallback path), and the result shades with the default SMOOTH policy.

**Mesh-native ops** (since 0.179). `implicit` is required of the core (mesh) class
only; a B-rep class may throw on it, as the in-repo OCCT backend does. It has no
cross-backend parity to state: its contract is that the reference kernel's output is
**bit-identical with the native core on or off** (`test/core-parity.test.js`), and a
host writes it into STEP as a tessellated solid by meshing it on the mesh class (the
in-repo export path does; see `implicit` below). `implicitFrames` meshes nothing and is
required on every class. `subdiv` (0.197) is mesh-native the same way: the core class
builds it and a B-rep class may throw, as OCCT does everywhere except while the in-repo
export path builds a STEP file, when OCCT builds it as exact bicubic B-spline faces (a
sub-part whose exact build fails is written from its mesh as a tessellated solid). Its validity
rules, as built: a body that passes through itself is an error at print quality and a
build warning at preview; a body with no volume throws at both; a body that passes
through itself AND is turned inside out throws the passes-through-itself message at both
qualities (a negative-volume mesh cannot become a solid, and the crossing is the cause).
`mesh` (0.243) is mesh-native too, and a STEP export always writes it as a tessellated solid.
Two triangles lying exactly in one plane and overlapping are not detected. `cage` builds
plain data and is required on every class.

`offset` is required on every class too and is **parity-tolerant** while the
offset does not change topology (a shrink less than half the thinnest wall, a
grow that closes no gap): the mesh class computes it with one Minkowski pass
(roundAll's sphere tessellation rule, sized from `|d|`) and a B-rep class with
one native offset (`BRepOffsetAPI_MakeOffsetShape`, arc join). Past that, the
mesh class changes topology correctly and a B-rep class throws `offset-failed`
— unlike `roundAll`, skipping is NOT a permitted degrade, because the un-offset
solid is a wrong answer rather than a missing feature.

`roundAll` is required on **every** class (it is in `SOLID_OPS`, not
`OCCT_ONLY_OPS`) and is **parity-tolerant with a regime split**: while `r` is
strictly below the solid's smallest feature size (min wall, min hole
diameter / 2), both classes produce the morphological result and volumes agree
within the mesh-tolerance band. That band is stated at the **export (print)
tier**, where the mesh class's tessellation is fine enough to compare against
B-rep arcs (box and L-bracket cases: ≤ 0.05%); the preview tier is coarser by
design and runs ~0.2% below the B-rep volume, which is tessellation, not a
parity failure. At consuming radii, only the core (mesh) class
performs true consumption; a B-rep class MUST either produce a valid solid or
skip the entire op (returning the input unchanged, warning `roundall-skipped`)
— emitting an invalid or semantically wrong solid is non-conforming. Authors
relying on consumption should gate it with a `verify` volume assertion.

**B-rep class.** Core plus native `fillet`/`chamfer`/`shell` and `toSTEP`. The in-repo
OCCT/replicad backend is the reference.

**Optional ops.** `KERNEL_OPTIONAL_OPS` (`beginSubPart`/`endSubPart`/`sweepCache`/`dropCache`/
`setCacheBudget`/`trimCache`/`cacheBytes`/`cacheStats`/`resetCacheStats`/`cleanup`/`takeBuildWarnings`) and `SOLID_OPTIONAL_OPS` (`genus`/`isEmpty`) may
be omitted entirely; callers in the framework guard with `?.`/`typeof`. A host that omits
them loses sub-part caching and mesh-topology gates (`holes`, emptiness), nothing else.
`sweepCache()` is the cache's rebind hygiene hook: called once when a worker is rebound to
a part (never inside a `beginSubPart`/`endSubPart` bracket), it drops cache partitions that
have gone unbuilt for three consecutive rebinds. `dropCache()` drops every partition at
once, under the same never-mid-bracket rule: the worker calls it on each booted kernel
before an export job, because a display build's retained solids and the export's own
build share one WASM heap, and on a very large part the cache alone can leave too little
heap for the export. The next display build after an export is cold.
`beginProvenance(prov)` / `endProvenance()` (Manifold only) bracket a build whose kernel
is wrapped by `provenance.js`'s `provenanceKernel`: while a recorder is active, `toMesh`
adds `originIds` (a `Uint16Array`, one per triangle, 0 = none, else a 1-based index) and
`origins` (the param keys each face run was built from, newest read first; a `k.subdiv`
run answers per cage face instead, matched through `_subdivSource(solid)`, the preview
limit mesh, strokes drawn, with each triangle's cage face). With none
active `toMesh` is unchanged, and `toSTL` never carries them. The records are keyed by
run (original ID and transform), and a cached op returns the solid its first run made, so
every op that mints an original ID must be a cache node too: `box`, `sphere` and
`cylinder` are cached for that reason, cheap as they are. An uncached minting op gets a
fresh ID each build and orphans its records behind the first cached op downstream.
`setCacheBudget(bytes)` bounds the bytes the cache's retained solids may hold (the
Manifold backend estimates each from its triangle and vertex counts); `trimCache()`
then drops whole partitions, least recently built first, until they fit. Neither it nor
`cacheBytes()` counts what else a kernel keeps to build faster, such as where a stroked
`k.subdiv`'s strokes lie (at most four placements in a preview kernel and one in a print
one); `dropCache()` drops that too. A trim frees
solids, so it runs only where no caller holds one — never inside a bracket and never
right after one whose solids are still in use; jobs.js trims after each display
sub-part is meshed and when a job returns. The budget arrives on `generate` messages
as `cacheBudget` (bytes, `null` = unbounded), from mount's `cacheBudgetMB` option.

`beginSubPart`/`endSubPart` brackets MAY nest: only the outermost pair opens and
commits a round, and an inner pair is a balanced no-op. Nesting is real rather than
theoretical — `buildView` opens a round of its own, so any caller that brackets around
a view build contains one. A backend that keeps a single open round (rather than a
stack) must collapse inner pairs this way; committing on the inner `end()` would close
the outer round early and leave the rest of that build uncached.

Sub-part brackets bound cache RETENTION, not reuse: a solid one sub-part builds is reused
by any other that asks for the same content hash, so a sheet of identical cells split
across row sub-parts evaluates each distinct cell once rather than once per row. An adopted
entry is retained by both partitions and disposed only when the last one drops it.

The oracle (`buildView`, `assemblyOverlaps`) brackets under partition names of its
own rather than the display sub-part names, and a host adding another oracle-side build
should do the same. Both reuse the display build's solids through the cross-partition
index, so measuring a view costs almost nothing right after drawing it; keeping them in
separate partitions is what stops a measurement's own geometry — verify walks cases with
params of their own — from displacing the geometry the viewer is showing.

**Transform hoisting.** Booleans commute with rigid transforms, so a conforming backend MAY
lift a transform every operand shares out of the boolean and apply it to the result
instead — which is what lets N identically-built copies share one evaluation. Two
consequences a host must expect. Hoisting evaluates the boolean in a different frame, so
the result is geometrically equivalent but **not** guaranteed mesh-identical: vertex order,
triangulation, and triangle count may differ (measured on the in-repo `scott-label`
lettering: same genus and bounding box, volume agreeing to ~1e-9 relative, ~1% more
triangles). Output stays deterministic for a given build. And an op is eligible only if it
provably commutes with the transform — `fillet`/`chamfer` do NOT, because their edge
selectors can be world-space, so hoisting past one would select different edges and emit
wrong geometry.

**`import`.** `kernel.import(name) → Solid` returns previously-registered imported geometry
(STL/STEP/3MF geometry declared in a part's `imports` field); `_registerImport`/
`_importDigest`/`_acceptsStep`/`_acceptsMesh` are the underscore-prefixed side-channel the
framework uses to feed it — not a part author's calling surface. It is a required op
(`KERNEL_OPS`) on both in-repo backends: the Manifold backend accepts mesh formats
(`_acceptsMesh: true`) and the OCCT backend accepts STEP (`_acceptsStep: true`); a format
neither backend accepts for the routed kernel registers as an `{error}` entry that
`import(name)` throws lazily at call time, not at registration.

`KernelCapabilityError` is a *routing signal*, not a failure: partforge's geometry-free
probe (`probe.js`) runs `build` against a fake kernel, and any use of a
`ROUTED_CAD_OPS` op (`shell`, since v3) **on a Solid handle** routes the build to a
B-rep-class kernel up front (the probe tracks handle kinds, so the same names on a
`Shape2D` — shared pure JS, backend-identical — do not route). `fillet`/`chamfer` are
**not probe-routed anymore**: the core kernel attempts them, and throws
`KernelCapabilityError` only for an edge class it cannot blend — which the in-repo
framework's runtime reroute latch (`backend-select.js`) converts into a per-sub-part
OCCT fallback, and the CLI into a re-exec on the OCCT kernel. Routing granularity is a
host choice: the in-repo framework routes preview builds per sub-part (each sub-part
builds wholly on one kernel) and exports/CLI whole-part; a single-kernel host routes
everything whole-part. A host with only a core kernel must surface the error ("this
part needs a B-rep backend") rather than swallow it.

## Global semantics

These hold for every op on every backend. A part may assume them; an implementation must
provide them.

- **Units are millimetres.** Everywhere, including `volume()` (mm³) and mesh output.
- **Angles are degrees.** Everywhere (`rotate*`, `twist`, `revolve` `degrees`, loft ring
  `rotate`, `arcDeg` helpers).
- **Coordinates are right-handed, Z-up.** Primitives build along **+Z from z = 0**
  (`cylinder`, `prism`, `extrude` extrude upward; `revolve` spins `[[r, z], …]` about the
  Z axis). The idiom is *build canonical at the origin, then orient/place*
  (`.along(dir).at(v)`).
- **2-D contours are `[[x, y], …]` point lists, CCW = material.** Holes in an `extrude`
  profile are additional contours; winding of holes is normalized by the backend. The
  symbolic-arc alternative is an **arc profile** `{ start, segments: [{ to, via? }, …] }`
  (produced by `roundedProfile`), where a segment with `via` is a three-point circular
  arc; B-rep backends must carry these arcs exactly (real CIRCLE edges in STEP), mesh
  backends tessellate them. Cubic Bézier segments (`{to, c1, c2}`, built via `pathProfile().cubicTo(…)`)
  follow the same rule: exact spline B-rep on OCCT (→ STEP), adaptively faceted at
  the mesh `segs` LOD on Manifold. Measure-parity (volume/bbox) holds within
  tolerance as facets converge; this is not a parity waiver.
- **Ops never mutate — but they MAY consume.** Every op returns a new `Solid` and never
  mutates one in place. Whether the *inputs stay valid* is backend-dependent: the mesh
  backend leaves them usable, but the B-rep backend's engine (replicad) deletes the
  operand of a transform or boolean. The portable rule is therefore: **never reuse a
  `Solid` after passing it to a transform or boolean — `.clone()` first if you need it
  again** (failure signature: ERROR-PATTERNS.md `replicad-consumed-operand`). `clone()`
  must return an independent handle on every backend; a backend MAY additionally provide
  full value semantics, but a portable part must not rely on it.
- **Purity and determinism: identical arguments must produce identical geometry.** No
  randomness, clocks, or hidden global state in an implementation. partforge's solid
  cache memoizes by a content hash of `(op, args)`; a nondeterministic op silently
  poisons the cache.
- **Validation** (a conforming implementation enforces all of these; in-repo the kernel
  front checks the `prism`/`extrude`/`revolve` rules, `addSugar` the `scale` rule, and
  the B-rep backend the `shell` rule): `prism`/`extrude` `scaleTop ≥ 0`; `revolve`
  profile radii `≥ 0`; `scale` `factor > 0`; `shell` requires `open` (a fully
  closed hollow is not supported).
- **Error taxonomy:** invalid arguments throw plain `Error` with a message naming the op
  (`"prism: scaleTop must be ≥ 0"`); a whole op a backend class lacks throws
  `KernelCapabilityError` (from `geometry/errors.js`) — the routing signal. A
  backend-divergent *option* (`loft`/`sweep` `closed: true` on a B-rep kernel) throws a
  plain `Error` naming the limitation, not `KernelCapabilityError`: option misuse is not
  reroutable, and a host must fail loudly rather than silently ignore the option. Beyond
  those, nothing else is thrown for well-formed input — a fillet the engine cannot
  compute falls under the repair policy below, not a part-visible error class.

## Calling convention

**Detection rule (normative):** a call is **options form** when the op receives
**exactly one argument and it is a plain object** — not an `Array`, not a `Solid`.
Any other arity or first argument is legacy positional form. "Plain object" means
`Object.getPrototypeOf(x) === Object.prototype || null`, which excludes arrays,
`Solid` handles (backend handles carry methods/prototypes), and typed arrays. This
one rule disambiguates every op with no key-sniffing — the load-bearing case:
`extrude({outer, holes}, h)` is positional (two arguments); `extrude({profile, h})`
is options (one plain object).

Options form is canonical — the form this document, `AUTHORING-PARTS.md`, and every
in-repo part teach and use. Legacy positional forms remain accepted (silently — no
runtime warning) until a future breaking contract version removes them; a conforming
implementation must accept both, and this repo's `finishKernel()`/`addSugar()`
provide the normalization for free. (Contract v2, partforge 0.59, did **not** remove
them — that bump was for `offset` semantics, see [Versioning](#versioning); legacy
positional removal is still pending a version of its own.)

### Kernel factory ops (options-canonical; legacy positional accepted)

| Op | Canonical options form | Legacy positional (pending removal) |
|---|---|---|
| `cylinder` | `{r\|d, h, center?}` straight · `{r1, r2, h, center?}` or `{d1, d2, h, center?}` cone | `(rBottom, rTop, h, {center?})` |
| `sphere` | `{r\|d}` — `sphere(5)` stays valid, undeprecated | `(r)` |
| `box` | `{size:[x,y,z], center?}` (centered X/Y, base z=0; `center:true` also centers Z) · `{min, max}` | `(min, max)` |
| `prism` | `{points, h, twist?, scaleTop?}` | `(points2D, h, {twist?,scaleTop?})` |
| `extrude` | `{profile, h, twist?, scaleTop?, bevel?}` — `profile` = points array, `{outer, holes}`, or arc profile; `bevel` has no positional form | `(profile, h, {twist?,scaleTop?})` |
| `revolve` | `{profile, degrees?}` | `(points2D, {degrees?})` |
| `loft` | `{rings, ruled?, closed?}` | `(rings, {ruled?,closed?})` |
| `sweep` | `{profile, path, closed?, cornerRadius?, ruled?, smooth?}` | `(profile2D, path3D, opts?)` |

`boredCylinder`, `helixSweptTube` and `screwSweep` were always options-only (no
positional legacy form exists); they get the same unknown-key / required-key
validation as the ops above.
`union(solids[])` and `toSTEP(named[])` take a single array — unchanged.

### Solid ops

| Op | Canonical form(s) | Notes |
|---|---|---|
| `fillet` | `fillet(3)` · `fillet({r, edges?})` | options form replaces `fillet(3, selector)` |
| `chamfer` | `chamfer(1)` · `chamfer({d, edges?})` | ditto |
| `shell` | `shell({t, open})` | replaces `(thickness, openFaces)`; `open` was already required |
| everything else | unchanged | `translate/at/along/rotate*/rotateAbout/mirror/scale/cut/cutAll/intersect/union/clone/label` + queries |

### Cylinder key rules

- Straight: exactly one of `r` / `d`. Cone: `r1`+`r2` or `d1`+`d2` (no mixing
  radius and diameter across ends; no mixing straight and cone keys).
- `h` required everywhere.
- Diameter keys are sugar: normalized to radii before the backend sees them.

### `box({size})` placement

`{size:[x,y,z]}` is centered in X and Y with its base at `z = 0` — the same
canonical placement `cylinder` already has (build canonical at the origin, then
orient/place). `{center:true}` additionally centers Z. `{min, max}` remains for
explicit corners and is unaffected.

Scalar shorthands are permanent, not legacy: `sphere(5)`, `fillet(3)`, and
`chamfer(1)` stay valid and undeprecated — they take a single number with no
transposition risk, so there is no options-form pressure to replace them (only
`fillet`/`chamfer`'s two-argument selector call is superseded, by
`fillet({r, edges})` / `chamfer({d, edges})`).

## Kernel ops (make solids)

Signatures are normative in `kernel.js`'s `@typedef GeometryKernel`; this table fixes
the behavior. Signatures are shown in the canonical options form — the legacy
positional equivalents live in the [Calling convention](#calling-convention) table
above. All ops return a `Solid`.

| Op | Contract |
|---|---|
| `cylinder({r\|d, h, center?})` · `cylinder({r1, r2, h, center?})` \| `{d1, d2, h}` | Cylinder along +Z from z = 0 (straight: exactly one of `r`/`d`); the cone form (`r1`/`r2` or `d1`/`d2` ends) gives a frustum. `center: true` centers on z = 0. |
| `boredCylinder({od, h, bore})` | Compound: cylinder of diameter `od` with a through-bore `bore`. Semantically identical to the composition in `kernel-front.js`; a backend may override only for caching, never for different geometry. |
| `sphere({r\|d})` | Sphere centered at the origin; bare `sphere(r)` stays valid. |
| `roundedCylinder({ r\|d, h, center?, round })` | Cylinder with rim round-overs (`round`: number = both rims, or `{ top?, bottom? }`), built as one lathe `revolve` of an arc-exact profile — real torus faces in STEP. Validation: radii ≥ 0, each ≤ r, top + bottom ≤ h. Options-only. |
| `torus({ rMajor, rMinor })` | Torus centered at the origin, tube centerline in the z = 0 plane; requires 0 < rMinor < rMajor. Curve-exact on B-rep backends. Options-only. |
| `roundedBox({ size, center?, round })` | Box with selectively rounded edges; `round`: number = every edge, or `{ side?, top?, bottom? }` (vertical edges / top rim / bottom rim). Corner semantics and the `0 < side < rim` clamp-with-warning rule are normative in the design spec and summarized under [Rounded primitives](#rounded-primitives). Options-only. |
| `box({size, center?})` · `box({min, max})` | Axis-aligned box: `{size:[x,y,z]}` centered in X/Y with base at z = 0 (`center: true` also centers Z), or explicit `[x,y,z]` `{min, max}` corners. |
| `prism({points, h, twist?, scaleTop?})` | Extrude one contour (point list or arc profile; either winding, CCW by convention) from z = 0. `twist` = total degrees over the height; `scaleTop` = uniform top scale (1 straight, 0 → apex). |
| `extrude({profile, h, twist?, scaleTop?, bevel?})` | Same, for a polygon-with-holes region — `profile` is `{outer, holes?}` (bare contour = outer only) — in one op, no per-hole boolean. `profile` may also be a `Shape2D` (see below). `bevel` (number = both rims, `{bottom?, top?}` = per rim) cuts a 45° rim bevel; it desugars at the shared front into extrude + loft + intersect/cut, so it is backend-identical by construction and is **not** a CAD-only op (no OCCT routing). Every profile form works — point array, arc profile, `{outer, holes}` (hole rims flare outward), or `Shape2D` (multi-region bevels each and unions) — but curved profiles are **materialized to point rings** first, so a beveled extrusion is faceted at the sampling LOD even in STEP (arc contours at a fixed pure-JS LOD, backend-identical; a `Shape2D` at its backend's own LOD — `hull`'s parity class). No `twist`/`scaleTop`, and `bottom + top < h` or it throws; a bevel a rim's narrow features cannot take is deterministically reduced with a console warning (`ERROR-PATTERNS.md#extrude-bevel-reduced`). |
| `revolve({profile, degrees?})` | Revolve a lathe profile in `[r, z]` (r ≥ 0) about Z; `degrees` < 360 gives a capped partial revolve. Default 360. `profile` may be a point list, a `Shape2D`, or — lifted to a `Shape2D` by the kernel front before the op runs — a `{start, segments}` path contour or an `{outer, holes}` region. A mesh backend spends its circle count in proportion to the sweep. |
| `loft({rings, ruled?, closed?})` | Stack cross-sections along Z with ruled walls and capped ends (per-ring `z`/`rotate`/`scale`). A ring's `polygon` may be a point list, `sides`+`radius`, a curve contour, or a single-region hole-free `Shape2D` (multi-region / holed shapes throw). Rings with **identical all-line segment structure** (one straight-sided shape reused at different z/scale/rotate) loft **bit-identically** on both backends — parity by construction, unchanged legacy behavior. Rings with **identical curve structure** (containing arcs or Béziers, the same shape at different z/scale/rotate) loft curve-natively on a B-rep kernel — STEP keeps exact arc edges — while a mesh kernel facets the same sections at a fixed LOD (`hull`'s parity class). **Structurally different rings** (a rounded square morphing to a circle, unequal-N point lists) are arc-length-resampled once, in shared pure-JS code, to a common vertex count with a deterministic seam (the outermost +X-ray crossing from each ring's centroid; per-ring `rotate` tunes the phase) and snapped corners — every backend then lofts the **identical** resampled point rings, so the result is parity **by construction** and STEP is faceted at the sampling LOD. Must self-correct a fully inverted result (CW rings / descending z) to an outward solid. |
| `sweep({profile, path, closed?, cornerRadius?, ruled?, smooth?})` | Sweep a fixed CCW profile along a polyline with a rotation-minimizing frame; sharp mitered corners, or `cornerRadius` fillets; capped ends. |
| `helixSweptTube({pathR, profileR, pitch, turns, z0, lefthand})` | Circle of radius `profileR` swept along a helix (e.g. a rope groove). Circular profile on a frenet frame that rolls with the helix — **not for threads**; use `screwSweep`. |
| `screwSweep({profile, pitch, turns, lefthand})` | Screw-motion sweep of an axial lathe profile `[[r, z], …]` (r ≥ 0) — threads. The profile travels to `(r·cosθ, r·sinθ, z + pitch·θ/2π)`; `h = pitch · turns`. Axial extent must not exceed `pitch` or consecutive turns interpenetrate (throws). A profile spanning exactly `pitch` is **periodic**: first and last radius must agree, and it yields a complete threaded body needing no boolean. Compound: the polar-remapped, densified section extruded with `twist = 360 · turns`, exactly as composed in `kernel-front.js`; a backend may override only for caching, never for different geometry. Options-only. Parity: **within tolerance, not by construction** — both backends receive the identical densified polygon, but the mesh backend facets the twist at its own resolution while the B-rep backend builds an exact spline (`hull`'s parity class). |
| `tappedBore({d, pitch, turns, depth?, crest?, lefthand?, rootSink?, overshoot?})` | A tapped (internally threaded) hole as **one cut tool** — the plain bore of diameter `d` fused with its thread. Compound (`kernel-front.js`), so no backend implements it. Exists for robustness, not ergonomics: assembled by hand the bore wall and the thread root land on exactly the same cylinder, and OCCT's boolean cannot resolve that tangential contact along a helix — measured at fifteen minutes without finishing on a 6-turn cap (73–92 s even with OCCT's own `GlueShift`/`GlueFull` mitigation), against ~14 s for this op. Two offsets carry that: `rootSink` (default 0.2) sinks the thread's root INSIDE the bore by extending each flank COLINEARLY — the same swept surface carried further down, so everything at `r ≥ d/2` is identical to the hand-assembled construction and the union with the bore clips the rest (verified on Manifold, which can build the tangent form, to ~1e-5 of tool volume; sinking the root points radially instead would tilt the flanks and fatten the tooth outside the bore by a measured 2%). The extension steals axial root-flat width, so the sink is silently clamped where a full `rootSink` would consume it — the clamped overlap still clears the coincidence band by an order of magnitude. And `overshoot` (default 0.2) overhangs the bore past the thread at both ends, because flush ends are coincident faces one layer down, where the union does not hang but silently returns the bore alone (operands swapped, an empty solid). Both are refused at zero. `depth` defaults to the thread's own length `pitch · turns` and is refused SHORTER than it (the thread would poke out past the bore's far end); `crest` (radial thread height) defaults to `0.15 · pitch`; the tooth is a printable trapezoid, root flat `pitch/4` and crest flat `pitch/8`. This op owns BOTH halves on purpose: `screwSweep` cannot sink its own root, because a thread cut into solid stock with no bore would then cut deeper and change the part. Options-only. Parity: `screwSweep`'s class (within tolerance), which it composes. |
| `loftSmooth({sections, path?, startTangent?, endTangent?, guides?, stations?, samples?, shading?, closed?})` | Spline-interpolated loft of ≥2 sparse control sections — loft-style ring specs `{polygon\|sides+radius\|curve contour\|Shape2D, z, rotate?, scale?, sharp?}`; vertex counts **may differ**. A point section may tag `sharp: [indices]` as true corners (integers in `0…points.length-1`, sorted/deduped silently); a curve/`Shape2D` section takes corners implicitly from its non-smooth joints (single-region, hole-free, `loftSmooth:`-prefixed `k.loft` validation) and rejects an explicit `sharp`. Every section must resolve to the **same corner count `m`** (frozen error otherwise); with `m ≥ 1` corner 0 anchors the seam (replacing vertex 0), with `m = 0` v1's vertex-0 anchor holds verbatim. Compound (`kernel-front.js` + `loft-smooth.js`): each section's outline is a closed centripetal Catmull-Rom split into `m` clamped open arcs at its corners (or one closed periodic CR when `m = 0`); the `samples` budget is apportioned across arcs by mean arc-length fraction (largest-remainder, min 1 span/arc) and each arc resampled by arc length — total ring vertex count is `samples`, identical across sections, exactly v1's invariant now corner-anchored. The cross-station direction is v1 verbatim (shared centroid-spine knots, per-vertex CR, reflection phantoms at the ends, or periodic knots when `closed: true`). What's new is emission: every station — the dense list and the sparse `stations:"controls"` list alike — is fitted back to an **all-cubic Bézier contour**, arc-by-arc, via exact 4-point CR→Bézier inversion, so **both backends receive identical curve rings**. A B-rep kernel lofts the sparse control wires with its native smooth skin (`ruled: false`) — curve-exact around each ring in STEP (the densified-*point*-wire alternative measured 23 s / WASM-abort territory, which curve wires don't hit). A mesh kernel densifies `stations` rings and lofts them through `k.loft`'s curve-mode per-segment sampling, creasing sharp/corner columns via loft's geometric corner policy. `closed: true` (default false; needs ≥3 control sections, frozen error otherwise) makes the cross-station CR periodic (no reflection phantoms, ring 0 not repeated) and is **Manifold-only**, same restriction as `loft` `closed: true`: a B-rep kernel throws `loftSmooth: closed:true loops are only supported on the Manifold backend` in the composition, before building any rings; combining `closed: true` with `stations:"controls"` is rejected as a defensive invariant (reachable only by explicitly passing the internal `stations:"controls"` value; the composition never produces the combination itself). Options-only. Defaults `stations = (n−1)·8+1` open / `n·8` closed (raised to the section count `n` when lower), `samples = max(64, largest section)` (raised to the corner count `m` when lower); clamps 2…1024 / 8…2048 — the defaults cap themselves at the ceilings, only explicit out-of-range values throw. The surface interpolates every control section exactly. Parity: **within tolerance** (`screwSweep`'s class, unchanged from v1 — ~0.4% measured on the propeller reference part, test-gated at 2%). STEP is now curve-exact around each ring (previously faceted at the `samples` LOD); the cross-station skin remains ThruSections' native fit, not the shared CR — exact cross-station B-splines are a v3 candidate. Additive: `sharp`, curve/`Shape2D` sections, and `closed` are new options on top of v1's `{sections, stations?, samples?, shading?}`; `CONTRACT_VERSION` stays 4 — the same non-bump precedent as `import` above, a refinement inside the op's already-stated tolerance class rather than a new one. **Steering** (additive, 0.232.0; `loft-steer.js`): `startTangent`/`endTangent` are `"wall"` (the surface leaves tangent to that section's own plane) or a direction whose z runs first section to last; the stations then come from a cubic Hermite with Catmull-Rom interior tangents, and the knot beside a wall end takes its tangent from the far side only. `guides` are curves `[[x,y,z],…]` that touch every section's outline (within 0.05 mm, or 0.2% of the section if larger); each station takes the smallest affine move that puts it on them, plus a remainder blended around the ring. A guide is a Catmull-Rom over z whose slope at each point is held to 3x the gentler of its two chords and is flat where they disagree in sign (per axis), so it stays between neighbouring points, and a station always stands at every guide point's height (more than 1024 stations' worth throws). Sections stay interpolated exactly and every ring stays planar. Both need z to run one way; neither combines with `closed`, nor `guides` with a tangent. A wall end whose neighbouring section reaches past it warns (it undercuts). A B-rep kernel builds its own bicubic B-spline faces through the shared stations (8 per span, more with guides; `occt-loft.js`, one face per ring segment), so `stations` does not apply there; on the mesh backend a steered loft raises a lower `stations` to 8 per span, and to 3 per stretch between guide points (fewer when that would pass 1024), since fewer would flatten the steering; parity is gated at 0.5%. With no steering option the output is bit-identical to before. **Path** (additive, 0.239.0; `loft-path.js`): `path` is ≥2 points `[x,y,z]` through which a smooth curve runs (one cubic per span; points on a circular arc give that arc while neighbouring spacings stay within about 4:1; a longer run beside a short one is held near its chord; a path ending where it starts throws); sections then take `at` (0…1, share of the path's length, strictly rising, all or none — none spreads them evenly) instead of `z`, and each stands square to the path in a rotation-minimizing frame seeded as `sweep`'s. The loft is computed straightened, z being the distance along the path, and each finished ring stood in its frame, so every ring stays planar and every section is interpolated exactly. Neighbouring rings turn under 5° on the mesh backend, which raises a lower `stations`; a B-rep kernel builds the same bicubic faces as a steered loft, one station per 6° or finer. Rings that would cross (a bend tighter than the section reaches on its inside) throw. Combines with `startTangent`/`endTangent: "wall"` only: a direction, `guides` or `closed` throws. Parity is gated at 0.5%. |
| `heightfield(nameOrGrid, {w, d, base?, maxZ?, pitch?, invert?, range?, origin?})` | A depth map as a relief solid: a sampled grid top at `z = base + maxZ·f(v)`, skirt walls, and a flat base cap at `z = 0`. `nameOrGrid` is a name declared in the part's `images` field, or an inline `{width, height, data}` grid. Sample count per axis is `max(2, ceil(w/pitch))` and `max(2, ceil(d/pitch))`; if their product exceeds a vertex budget, `pitch` is scaled up uniformly to fit and, if still over, the two counts are shrunk in lockstep — with a `takeBuildWarnings` message rather than an error. `range` is a remap with clamped ends (`range[0]`→0, `range[1]`→1); `invert` applies after, as `1−v`. `origin` positions the footprint in XY only — the base always sits at `z = 0`. The image stretches to `w × d`; aspect is not preserved. **Axis convention:** sample row 0 (a source PNG's first scanline, i.e. its visual top in an image viewer) maps to the footprint's **−Y** edge — Y increases with row, the standard texture-coordinate mapping — so a depth map viewed from +Z looks vertically mirrored relative to the same file opened in a viewer; flip the source pixels before declaring the image if that orientation is unwanted (`invert` remaps height values, not position, and does not affect this). Fed by an underscore-prefixed side-channel (`_registerImage`), not part authors — see [Conformance classes](#conformance-classes). Required on both in-repo backends: Manifold imports the triangles directly, OCCT sews them into a faceted B-rep via `importSTL`, so STEP export carries a triangulated surface rather than an analytic one. Parity: **exact** — both backends receive byte-identical triangle data. Additive: `CONTRACT_VERSION` stays 4, the same precedent as `import` and `loftSmooth`. |
| `data(name)` | The numeric arrays of a data file declared in the part's `data` field, as `{ [arrayName]: { data, shape, dtype } }`: `data` a typed array in row-major order, `shape` an array of integers, `dtype` the file's own spelling (`F32`, `F64`, `I8`, `U8`, `I16`, `U16`, `I32`, `U32`). Every call returns fresh copies, so a build that writes into one changes no later read. An undeclared name throws. Plain data, no geometry: it needs no cache key of its own, since the numbers reach the cache as arguments of the ops that use them. Required on both backends, parity exact; the host registers the files before the build through the underscore-prefixed `_registerData` side-channel. |
| `implicit({frames?, root, detail?, resolution?, preview?})` | A signed-distance element tree (primitives, `solid` leaves that hold an existing Solid, n-ary smooth blends, `offset`, warps, repeat, `expr` formulas with image textures) on named frames, meshed watertight at the tier's grid (`preview` for preview, `resolution` for print/export; without `preview`, the finest preview grid from 0.5 to 3 mm whose predicted cost fits a fixed budget — a pure function of the tree). Mesh-native: Manifold builds it; OCCT throws. A STEP export meshes an implicit sub-part on Manifold and writes it as an AP242 tessellated solid beside the B-rep ones (an export-path behaviour, not a kernel op on OCCT). Conformance: mesh-native (see [Conformance classes](#conformance-classes)). Defaults: `resolution` 0.6 mm; size limits (a grid past 2e10 cells, a surface past 24M samples, a texture past 2048 px a side or 16M texels a part) throw `ImplicitSizeError` (code `IMPLICIT_SIZE`); a bad spec throws `ImplicitSpecError` (code `IMPLICIT_SPEC`); a thin feature or a clipped shape builds and reports a build warning (`takeBuildWarnings`). Cached on the spec, every bound image's digest and the tier's grid; the preview tier's key also carries the call's slot, only for a call that binds pose frames (1 to 1023 frames), and a call with no frames keeps the old key (print unchanged). Additive in 0.179, no contract bump; the `solid` and `offset` nodes are additive in 0.205, and the `damped` blend field and the `triangle` node in 0.227 (`damped`'s blend redefined in 0.230). The full grammar is `docs/domains/organic.md`. |
| `implicitFrames(spec)` | Where every named frame and labelled node of a `k.implicit` spec ends up: a frame set with Solid's transform methods (`translate`/`rotate`/`mirror`/`scale` and the shared sugar), whose `report()` gives each frame's origin and unit axes and each label's approximate (containing) box, rounded to 0.001. Meshes nothing; both backends; `measure` writes it out when a probe returns one. |
| `cage({box: {size, center?, segs?}, mirror?})` or `cage({spine: [{at, size}, …], mirror?})` or `cage({mesh: {points, faces, ids?, creases?}})` | A subdivision cage: a coarse, closed quad mesh the build edits in place (`extrude`, `move`, `scale`, `rotate`, `crease` by face id; `rotate` additive in 0.198) and reads back (`centroid`, `normal`, `size`, `faces`, `bounds`, `snapshot`, and `skinned`, whether `skin` has posed it). Plain data, no geometry: pure, not cached, both backends; the probes hand out a real one, so reading it back gives the real numbers. A `box.segs` entry may be a count or a list of widths (mm) that add up to the box's size on that axis. A `spine` start (additive in 0.226) takes two or more stations `{at: [x, y, z], size: [width, height]}` along a path and makes one oval ring a station: eight faces a span (`seg${k}:+w0` … `-h1`) and four an end (`start:0` … `3`, `end:0` … `3`); under a mirror the stations lie on the plane. A `mesh` start (additive in 0.232) takes a finished quad mesh in the shape `snapshot()` returns, copies it, and refuses one that is not a single closed, outward-wound surface with every point used; ids default to `f0`, `f1`, …, and it takes no `mirror`. `extrude`'s `steps` may be a list of per-ring scales (not with `scale`). `move` takes a number to move along the faces' normal. `faces(prefix?, { facing?, near? })` keeps faces within 45° of a direction and orders them nearest a point first. Errors start `cage: `. Additive in 0.197, and these options since, with no contract bump. |
| `subdiv(cage, options?)` | The cage's Catmull-Clark limit surface as one watertight Solid that takes every Solid op. The cage is read at the call (a later edit changes no solid already built). The level is the lowest whose chord error meets the tier's tolerance (`SUBDIV_TOLERANCE`: 0.2 mm preview, 0.05 mm print) within the tier's triangle limit (`SUBDIV_MAX_TRIANGLES`: 200,000 preview, 1,500,000 print); when none does, the body still builds and reports a build warning (`takeBuildWarnings`) whose remedy names the cause (more cage faces when level 5 is not fine enough, fewer when the triangle limit stops it). A body passing through itself throws at print and warns at preview, naming the cage faces (a face crossing itself as `<id> folds through itself`); a body with no volume throws; a body that passes through itself and is also turned inside out throws the passes-through-itself message at both tiers (a negative-volume mesh cannot become a solid, and the crossing is the cause); two triangles lying exactly in one plane and overlapping are not detected. Anything but a cage from `k.cage` throws `subdiv: expected a cage from k.cage(...)`. Mesh-native: Manifold builds it (ORGANIC shading, no pose bindings; a cage with creases builds several original IDs, its parts, so that every crease lies between two of them: the regions closed creases bound, plus each face beside an open run of creases. Their policies are `CREASED_SKIN` with `skin` / `part` / `hard`, so a crease is a hard seam that draws its line and any other seam between two parts is a same-surface edge); OCCT throws, except while a STEP file is built: then it builds the limit surface as bicubic B-spline faces sewn into a solid, within 0.05 mm and 1° of the limit (a build warning when the cage cannot reach that, which a STEP export also resolves as a `tolerance` note), and the rest of the sub-part's build is ordinary OCCT. A sub-part whose exact build fails (it throws, the result is not a valid closed solid, or its volume differs from the Manifold mesh's by more than 0.5% or the mesh's area × 0.05 mm, whichever is more) is written from its Manifold mesh as a tessellated solid, as for `implicit`, and the export resolves a note. Cached on the cage's snapshot and the tier (OCCT's exact solid on the snapshot alone). `options` is `{detail, on}`: `detail` is a list of at most 500 strokes (`fold`, `soft`, `panel`) drawn on the limit surface in a mesh refined near them, and `on` a cage with the same faces and creases, at the shape the strokes were written for (default: the cage being built). No options, `{}` and an empty `detail` are `subdiv(cage)`: the same cache entry and the same bytes. Options that are malformed throw, naming the stroke. Strokes never stop a sound body building: one that misses the body is left out, and one that would make the surface pass through itself is eased, each with a build warning; the tier's triangle limit holds, and a print mesh too coarse for its strokes says so. A stroked body has no exact surface: while a STEP file is built OCCT throws `subdiv: k.subdiv with detail has no exact surface`, so the sub-part is written from its mesh with a `tessellated` note. Cached on the options too. Conformance: mesh-native. Additive in 0.197, no contract bump; `options` in 0.246, likewise. |
| `mesh({points, faces})` | A finished closed surface as a Solid, its points kept as given. `points` is a list of `[x, y, z]` (mm) or one flat `x, y, z, …` array; `faces` a list of three- or four-point faces, counter-clockwise from outside, or one flat array of triangles (a four-point face is cut along its shorter diagonal). Every edge must be shared by exactly two faces that walk it opposite ways; an open edge, a face turned the other way, an edge of three or more faces, a bad index and a non-finite number each throw a `mesh: ` error naming the place. A surface inside out as a whole is turned round. Self-intersection is not checked. Shades smooth with no lines of its own, the same at both tiers; cached on the numbers' bits. Conformance: mesh-native (see [Conformance classes](#conformance-classes)); a STEP export writes it as a tessellated solid. |
| `union(solids[])` | Boolean union of one or more solids. |
| `text2d(string, {size, font?, align?, valign?, lineHeight?, tracking?, kerning?})` | Outline-font text → `Shape2D`. `size` = cap height (mm). `font` = declared name / inline bytes / default. Build-time; curve-exact on OCCT, faceted on Manifold. |
| `vector2d(name, {shape?, width\|height\|fit, align?, valign?})` | A declared vector document → `Shape2D`. `name` = a declared name in the part's `vectors` field (`partforge-vector` JSON — authored by hand or ingested from an `.svg`; never raw `.svg`). With no `shape`, the document's own composition: every `"add"` shape unioned minus every `"subtract"` shape; `shape` selects one named shape's geometry whatever its role. Sizing follows the document's required `units`: `"artwork"` requires exactly one of `width`/`height`/`fit` in millimetres, `"mm"` places as authored (scale 1, no translate) and accepts a size option optionally; more than one is refused. Uniform scale in every case (`fit` = larger extent); `align`/`valign` position it, same as `text2d`, defaulting to centre/middle for `"artwork"` and to no translate for `"mm"`. **The composed call derives ONE transform from every region in the document**, `"add"` and `"subtract"` alike, so a size or align option cannot scale the subtracts relative to the adds; a `shape` call is measured against that shape alone. **Primitive contours (`circle`/`rect`/`polygon`) expand to ordinary path contours at the format boundary, in `vector-format.js`, so this op's kernel-facing contract is unchanged by them** — nothing below the loader learns primitives exist. Conformance: **both backends** (it lowers to `shape2d` + `union`, exactly like `text2d`). Parity: **identical across backends by construction** — the regions are curve-native (arcs/cubics), so there is no sampling step for the two backends to diverge over. |
| `hull(inputs[])` | Convex hull of all inputs (each a `Shape2D`, a curve contour, or an `[[x,y],…]` point list) → a convex `Shape2D`. Backend-agnostic: a pure-JS monotone-chain hull over the inputs' sampled points (curved inputs tessellated at a fixed LOD), lifted via `shape2d` (see the parity note below). Throws on an empty input array or a degenerate (collinear/point-count < 3) hull. |
| `hullChain(inputs[])` | Swept hull over an ordered sequence of ≥2 inputs (same input forms as `hull`): the union of `hull([inᵢ, inᵢ₊₁])` for each consecutive pair — e.g. a tapered link connecting a row of circles. Throws with fewer than 2 inputs. |
| `toSTEP(named[])` | `[{name, solid, color?}]` → `Promise<ArrayBuffer>` of a STEP assembly. B-rep class only. `color` (`0xRRGGBB`, optional) is the body's surface colour, written as that exact sRGB value; a body without one (or with an unusable one) is written in the viewer's no-material blue-grey (`0x9fb4cc`), never a kernel default. The framework passes each sub-part's display colour — the one its 3MF object gets. Every file is AP242, its header's `FILE_SCHEMA` and its body alike — the first export in a process included. Additive: `CONTRACT_VERSION` stays 4, the `import` precedent. |
| `import(name)` | Previously-registered imported geometry (STEP/STL/3MF, declared in the part's `imports` field) as an ordinary `Solid`. Required on both in-repo backends (Manifold accepts mesh formats, OCCT accepts STEP); a format the routed backend can't use throws lazily, at this call, not at registration. Fed by an underscore-prefixed side-channel, not part authors — see [Conformance classes](#conformance-classes). Additive: not in `OCCT_ONLY_OPS`; needed no `CONTRACT_VERSION` bump of its own (v3 came from the mesh fillet/chamfer change, not this op). |

`hull`/`hullChain` parity: point-list and curve-contour inputs hull bit-identically
across backends (pure-JS sampling, no backend materialization involved). A `Shape2D`
input samples via its own backend materialization (`.toRegions()`), so a hull that
includes a `Shape2D` input agrees only within the tessellation tolerance of that
backend's curve faceting — the same class of parity as the 2-D boolean ops above, not
a waiver of `CONTRACT_VERSION` (still 1; this op is additive).

**Backend-divergent options** (a portable part must treat these as declared here):
`loft` `closed: true` (capless loop) and `sweep` `closed: true` are supported **only by
mesh backends** (Manifold); B-rep kernels throw a plain `Error` naming the limitation
(see the error taxonomy). `loft` `ruled: false` (smooth C2 walls) and `sweep`
`smooth: true` (native swept B-rep) are honored only by B-rep kernels; mesh kernels
render the ruled form. `sweep` `closed: true` loops must be planar. Where both backends build the same
shape they do it **by construction, not by tolerance**: sweep elbows loft the identical
station list (`sweep.js`), and structurally-different loft rings loft the identical resampled ring list
(`loft-rings.js`) on both backends. Structurally-identical all-line rings remain bit-identical on both backends
(unchanged legacy behavior). Structurally-identical curve rings are the exception by design: the B-rep kernel keeps the
exact curves (STEP-exact) while a mesh kernel facets them — `hull`'s parity class.

### Rounded primitives

`roundedBox` / `roundedCylinder` / `torus` are options-only compound
primitives. `roundedBox` is an atomic compound node; `roundedCylinder`/`torus`
desugar to a `shape2d` + `revolve` pair (both nodes hash deterministically
from the op's arguments). Normative semantics for `roundedBox`
(design spec 2026-07-30): the cross-section at height z is the rounded
rectangle inset by δ(z) with corner radius max(side − δ(z), 0), where δ
traces a quarter circle of the rim radius in each rim zone and is 0 in the
straight zone. Consequences an implementation must honour:

- **side ≥ max(top, bottom)**: top/bottom corners are exact torus patches
  (sphere octants when equal).
- **side = 0**: each rim round-over runs the full edge length and adjacent
  round-overs meet in their natural intersection curve — NOT a
  kernel-specific vertex blend; the top/bottom face keeps sharp corners.
- **0 < side < max(top, bottom)**: the rim radii CLAMP DOWN to side, with a
  console warning (deduped per distinct message). A clamped call and its
  explicitly-clamped equivalent are the same normalized arguments — one
  cache node. For a rim-only round-over use side: 0 exactly.

Validation (op-named plain Errors, backend-identical): radii ≥ 0 and finite;
box: 2·r ≤ min(w, d) for every group, top + bottom ≤ h (strict < when
side > 0 — the two rim fillets would meet tangentially, which the B-rep
backend cannot build; side: 0 full-height round-overs stay valid); cylinder:
rims ≤ r, top + bottom ≤ h; torus: 0 < rMinor < rMajor. `roundedCylinder`/
`torus` are single lathe revolves of arc-exact profiles — B-rep backends
carry real torus/sphere faces to STEP; mesh backends facet at the segs LOD
(the standard exact-vs-faceted split, not a parity waiver). `roundedBox` is
faceted at the segs LOD on mesh backends and exact B-rep on OCCT; measure
parity holds within facet tolerance — except where a rim fillet hits a
degenerate boundary (e.g. rim = side on a stadium profile) and the B-rep
backend skips it with a warning (`ERROR-PATTERNS.md`,
`roundedbox-fillet-skipped`) rather than export invalid geometry.

## Solid ops (combine / transform / query / output)

Normative signatures: `kernel.js`'s `@typedef Solid`.

| Op | Contract |
|---|---|
| `cut(tool)` / `cutAll(tools[])` / `intersect(other)` / `union(other)` | Boolean subtract (single / batched), intersection, and union. |
| `translate(v)` · `rotate(deg, center, axis)` · `mirror("XY"\|"XZ"\|"YZ")` · `scale(factor, center?)` | Transforms — but only two are **rigid** (pose): `translate`/`rotate` move a solid without altering it (position + orientation, shape and handedness preserved). `mirror` **reflects** — it returns the opposite-handed (chiral) solid, which no rotation can reproduce; `scale` **resizes**. So `mirror`/`scale` change the solid *itself*, not just where it sits — think of them as build operations, and never as the difference between a display pose and an export pose (see AUTHORING-PARTS.md, the `views` map). `translate`/`rotate` are the primitives; the placement sugar below is composed *purely from them* (`solid-sugar.js`), so it is geometry-identical on every backend and a host gets it for free via `addSugar()`. |
| `rotateX(deg)` / `rotateY(deg)` / `rotateZ(deg)` · `rotateAbout({axis, deg, through?})` · `along(dir)` · `at(v)` | The readable placement vocabulary parts actually use. `along` maps the canonical +Z build axis to `"±X"\|"±Y"\|"±Z"`. |
| `clone()` | Independent handle (see value semantics). |
| `label(name, { shading? })` | Name this solid's surface for feature attribution; must survive transforms and booleans; equal names merge into one feature. `shading: "smooth"` also shades the whole solid as one soft skin (see [Shading intent](#shading-intent-tomesh-normals-and-edges)). Affects mesh metadata only, never geometry. |
| `boundingBox()` | `{min, max, center, size}`; `center`/`size` are derived by `addSugar` from the backend's `{min, max}`. |
| `volume()` | Solid volume in mm³. |
| `genus()` / `isEmpty()` | Optional (`SOLID_OPTIONAL_OPS`): mesh-topology queries — through-hole count / no-geometry test. The mesh backend provides them; OCCT has no cheap equivalent. |
| `toMesh({quality?})` | Render mesh: `{positions, normals, indices?, triangles, edges?, featureIds?, features?}`. `indices` optional (a backend may emit soup or indexed); `normals` and `edges` are authoritative shading intent from both backends — see [Shading intent](#shading-intent-tomesh-normals-and-edges) below; `featureIds`/`features` are optional metadata. |
| `toSTL({quality?})` | `Promise<ArrayBuffer>`, binary STL, outward CCW winding. Stored facet normals may be zero — slicers recompute them (the mesh backend happens to write them). |
| `toIndexedMesh({quality?})` | `{positions, indices}` indexed mesh (3MF path); defaults to `"print"` like `toSTL`. Coincident vertices need NOT be welded — the 3MF writer welds, because that format reads topology from the indices rather than re-stitching soup by position the way an STL consumer does. |
| `fillet(r)` · `fillet({r, edges?})` / `chamfer(d)` · `chamfer({d, edges?})` / `shell({t, open})` | `fillet`/`chamfer`: implemented on BOTH in-repo classes since v3 — exactly on B-rep, tolerance-band on the mesh class for straight, circular-arc, planar-rim and curved-face edge chains (see [Conformance classes](#conformance-classes)); an edge class the mesh kernel cannot blend throws `KernelCapabilityError` and reroutes. On the mesh class a fillet or chamfer of exactly a Z-extrusion's top rim, bottom rim or both is built directly as one stitched mesh, with no tools and no boolean: the same geometry within tessellation, lighter and faster. Zero magnitude — `fillet(0)` / `chamfer({d: 0})` — is the identity on every class (returns the solid unchanged, never throws; `shell` excluded, `t: 0` is degenerate). Scalar `fillet(3)`/`chamfer(1)` acts on all edges; the options form adds an `edges` selector. `shell` remains B-rep-only (core throws), hollows inward keeping outer dimensions; `open` (face selector) is required. |
| `roundAll(r)` · `roundAll({r})` | Morphological close-then-open with a ball of radius `r`: rounds EVERY edge (convex and concave) at radius ≈ `r`; faces stay in place (within the class's tolerance band — the B-rep offset chain can drift ~0.1 mm); features smaller than the ball are consumed (walls < 2r melt, holes < 2r seal; on a Z-prism the mesh class seals gaps up to 2.2r, the margin that keeps its rim fillet off a concave arc of radius exactly r). Implemented natively on BOTH classes — never routes, never throws `KernelCapabilityError`. Parity-tolerant only while `r` is below the smallest feature size; at consuming radii the mesh class performs true consumption and a B-rep class MAY skip the whole op unchanged with a `roundall-skipped` warning (skip is the only permitted degrade). `roundAll(0)` is the identity on every class. |
| `offset(d)` · `offset({d})` | 3-D ball offset — the solid counterpart of `Shape2D.offset`: `d > 0` grows the solid by `d` (Minkowski sum with a ball), `d < 0` shrinks it by `\|d\|` (Minkowski difference). Every point of the result's surface is `\|d\|` from the input's, within the class's tolerance band (the mesh class's faceted ball sits up to its sagitta inside the true ball, so diagonal faces land slightly short of `\|d\|`). Corners: a grow rounds convex edges/corners at radius `d` and keeps concave ones sharp; a shrink rounds concave edges at `\|d\|` and keeps convex ones sharp. Implemented natively on BOTH classes — never routes, never throws `KernelCapabilityError`; works on imported meshes on the mesh class. A shrink past the solid's half-thickness yields an empty solid on the mesh class. A B-rep class MUST NOT return the input unchanged on failure (a skin `body.cut(body.offset(-t))` would silently come out empty): it throws an error whose message starts `offset-failed:`. `offset(0)` is the identity on every class. Additive in 0.165 with no contract bump (the `loftSmooth` precedent). |

`quality` (`"preview"` | `"print"`) is **advisory**: it trades tessellation density for
speed and a backend may bake it at kernel creation (Manifold does). A part must never
depend on triangle counts, segment counts, or normals being present. The in-repo
backends both define `print` as a **chord tolerance of 0.01 mm** (OCCT's linear
deflection; Manifold's per-circle segment rule in `geometry/circle-segs.js`, floored at
the preview's 116 segments so print is never coarser than preview and capped at 480), so
a small feature costs the export exactly what its preview cost — the property that makes
"if it previews, it exports" hold. Preview is a flat 116 on Manifold, a visual choice —
except for the DOUBLY-CURVED family, whose triangle count is quadratic in the segment
count: `sphere` (8·(n/4)² triangles), a lathe's profile arcs (`revolve` of a
`Shape2D`, so `torus`, `roundedCylinder` and any hand-drawn rounded profile — every
arc sample becomes a full ring of the sweep) and a `roundedBox`'s corners (sphere
octants). Those are sized by chord tolerance on BOTH tiers (`doubleCurvatureSegs` in
`geometry/circle-segs.js`: 0.02 mm at preview, floored at 24 segments and capped at
the flat 116; 0.01 mm at print, floored at the preview count, capped at 480). At the
flat count a 0.75 mm rivet sphere was 6,728 triangles and an O-ring of that tube
radius 27,376, and a part carrying a few hundred rivets was a 2.7 GB preview build
that phones could not survive; at the floor they are 288 and ~6,000. A tolerance-sized
surface reads slightly smaller than the exact one (about 2π²/(3n²): 0.8% on a 3 mm
tube at 28 segments), which `measure` reports faithfully. A lathe's SWEEP, and
circles in extrusions, cylinders and outlines, keep the flat count, which the mesh
fillet's arc gate and the roundAll fast path are tuned to.

### Shading intent (toMesh normals and edges)

`toMesh` output is the authoritative statement of how a solid SHADES and which
edges are FEATURE edges — consumers (viewer, CLI renderer) must draw what they
are given and must not re-derive either from dihedral angles when the fields
are present:

- `normals` — per-vertex shading normals. Smooth within one surface, hard
  across boolean-cut seams. OCCT ships analytic B-rep normals; Manifold ships
  the policy-aware crease pass (`src/framework/geometry/creased-normals.js`).
  Fillet bands are analytic on both backends: each Manifold fillet tool registers
  its rolling-ball spine (`src/framework/geometry/blend-surfaces.js` — a line,
  circle, point or planar path), and the crease pass shades any smooth group the
  band takes part in with that exact normal, so a band meets the faces it is
  tangent to with matching normals (within 0.1° of the true surface on a
  filleted box — `test/mesh-fillet-normals.test.js`, with its OCCT twin in
  `test/occt-shading.test.js`). The spine follows the band through later
  booleans, poses and `label()`. Planar-path bands (rims of extrusions) shade
  the smooth curve their polyline samples; at a line-to-arc junction in that
  polyline the normal is off by up to half an arc segment, as before.
  A Manifold `implicit` surface shades with its field's normal at every vertex the
  engine made (`src/framework/geometry/field-normals.js`, a pass after the crease
  pass): carried through the run's transform, never at a vertex a later boolean made,
  a sharp edge point, a vertex the crease pass split, or a surface with `detail`, and
  kept within 35° of the crease pass's normal and within 80° (the ORGANIC crease angle)
  of its own triangle. Preview tier only. An op that gives the solid new original IDs
  (`fillet`/`roundAll` on an implicit) drops the field normals: the averaged normals
  shade it. Positions and edges are unchanged.
- `edges` — flat feature-edge segment pairs (6 floats per segment). An EMPTY
  array means "this solid has no feature edges"; it is not "unknown". OCCT
  ships true B-rep edges with tangent edges (fillet blends, seam lines)
  filtered out; Manifold ships policy-gated sharp/seam segments.

`loft` accepts `shading?: "smooth" | "faceted"` to override facet-vs-smooth
inference. Point-list (poly-exact) lofts infer as before: rings with fewer than
32 sides shade as intentional flat facets with no same-surface edge lines, while
rings with 32+ sides (and `ruled: false` lofts) shade smooth. Curve and resample
lofts shade by **tessellation provenance** instead of a single whole-solid
policy: the walls partition into shading sectors split at sharp contour joints
(and at snapped corners in a resample morph), and into band groups split at
silhouette-kink rings (wall direction bending more than the 5° tangent bar —
the same bar at which a B-rep loft's real ring edges draw lines). Sector and
band-group boundaries flat-shade and draw dividing lines regardless of bend
angle; only sectors whose facets come from smoothly tessellated curve spans
shade smooth inside. `shading: "smooth"` forces whole-solid smooth shading;
`shading: "faceted"` forces facets — either hint bypasses sectoring entirely;
any other non-nullish value throws. Thresholds live in
`src/framework/geometry/shading-policy.js`.

Known limitation: the OCCT backend ignores `shading` — a loft forced to OCCT
via `meta.backend` draws its facet corner edges as B-rep feature lines. The
hint is honored on the Manifold path, which is where lofts preview by default.

`label()`ing a solid re-stamps each of its face runs as a new surface 1:1, so
the surface partition survives labeling (a face's identity is what spot controls
and per-face provenance read). Every new surface inherits the shading policy of
the surface it replaces; a face with no registered policy of its own (e.g. a
plain boolean tool) shades SMOOTH, the policy it actually renders with. All the
resulting surfaces carry the one label, so hover/pick still reads a single
feature.

`label(name, { shading: "smooth" })` replaces those policies: every surface of the
solid joins one skin, which shades soft across any bend up to 80°, its own boolean
seams included, and draws no feature lines. A seam against a solid outside the
label keeps the ordinary seam rule. Any other option or value throws. The OCCT
backend validates the option and ignores it.

**Selectors** (`fillet`/`chamfer` `edges` selector, `shell` `open` face selector) are
declarative objects, criteria AND-combined:

```js
{ dir: "X"|"Y"|"Z",           // edges along / faces normal-to this axis — edge
                              //   selectors ALSO accept an [x,y,z] vector; face
                              //   selectors (shell open) accept ONLY the strings
  inPlane: "XY"|"XZ"|"YZ", at: number,   // in the given plane at offset `at`
  near: [x,y,z] }                        // containing this point
```

`undefined` selects all edges/faces. A raw replicad finder function is also accepted
in-repo (AUTHORING-PARTS.md offers it for parts that are content to stay OCCT-bound),
but it is
inherently backend-specific: portable parts **MUST** use the object form, and a host
**MAY** reject function selectors.

**B-rep repair policy** (`occt-repair.js`): a failing fillet or shell is skipped **as a
whole** — attempted once, and on failure the shape reverts to its pre-op state (OCCT
fillet failures are not monotonic in the radius, so per-edge retry would converge on
garbage). A failing chamfer instead binary-searches the largest valid distance. A
conforming B-rep kernel must degrade this way — a fillet request must never brick the
build, and authors should expect all-or-nothing filleting per call, not per edge.

**Mesh degrade policy** (`mesh-fillet.js` + `manifold-backend.js`): an unsupported edge
class or a function selector *reroutes* — it throws `KernelCapabilityError` and the
framework retries the build on the B-rep kernel, which then applies its own repair
policy. Every other fillet/chamfer failure on the mesh class (a geometry-defeated
blend, a selector naming an unknown plane, an empty selection error from the machinery)
now **skips like the B-rep policy**: the op returns its input solid unchanged and
records a feature-skip warning instead of failing the build. One asymmetry is
deliberate: the mesh class does **not** validate radius feasibility (an oversized
radius yields self-intersecting tools and a wrong shape rather than a skipped feature),
so parts should clamp magnitudes against local geometry the way `filleted-box.js`
does — good practice on both classes, mandatory on this one.

**2-D corner-op policy** (`contour-ops.js`, partforge 0.69): `Shape2D.fillet`/`.chamfer`
— and the free `filletProfile`/`chamferProfile` — **CLAMP** a magnitude the geometry
cannot take rather than throwing. Two ceilings apply, and both were already computed
for the error messages this replaces: a per-corner one (closed-form for a line-line
corner, bisected for a curve-adjacent one) and a shared-edge one where two selected
corners claim the same segment, resolved by scaling both until they fit — exactly in
one step on a straight edge, geometrically on a curved one, bounded at 8 passes. Each
clamp is reported through the warnings channel. It still throws where there is no
feasible magnitude at all: a corner the curve solver cannot fit at any radius, a
selector matching no corner, and a shared edge still overlapping after the pass bound.
A conforming implementation must not silently return the requested magnitude.

**Feature-skip warnings channel** (both backends, partforge 0.69): every skipped,
clamped, or rescued feature is recorded on the kernel and drained with
`kernel.takeBuildWarnings()`. The full set: a mesh fillet/chamfer that returned its
input, occt-repair's skip/bisection rescues, a `roundall-skipped`, an `extrude` rim
bevel reduced or left square, a `roundedBox` rim radius clamped to `round.side`, and
a `Shape2D.fillet`/`.chamfer` corner clamped to what its edges can hold. Backend-neutral
helpers reach the recorder through the kernel's internal `_recordWarning`, so there is
one list per build rather than one per subsystem. The worker job layer (`jobs.js`) drains per
sub-part and attaches `warnings: [{part, message}]` to the `meshes` /
`capture-meshes` result when any were recorded, so a host can tell its user (or its
agent) that the part on screen is missing a feature it asked for. A skipped op still
console.warns as before; the channel is additive. Hosts that ignore the field see
exactly the old behavior. The same array also carries *job-level* notices that
belong to no single sub-part — currently a font source refused by its control's
`allow` list — as entries with `part: null`.

**Repeated outline points are skipped** (B-rep backend, partforge 0.200.1): a point
list handed to `prism`, `extrude`, `revolve` or `loft` may list the same point twice
in a row — an outline whose chamfer is 0 writes its corner twice. Manifold ignores the
zero-length edge; OCCT threw `StdFail_NotDone` building it, so the part previewed and
then failed its STEP export (feedback #279). The B-rep backend now drops a point equal
to the one before it, which leaves the same outline. Only exact repeats are dropped; a
near-repeat already built.

**Freeform booleans merge edges only** (B-rep backend, partforge 0.198.1,
`occt-boolean.js`): replicad ends every cut, fuse and intersect with
`SimplifyResult(true, true, 1e-3)`, and the face half of that merge grinds without
end on a result where a swept surface meets a cylinder it crosses. The measured case
is a tapped hole that breaks through a collar's dowel bore: the boolean builds in
2.6 s and is valid, the face merge had not returned after 4.6 minutes, and the WASM
build cannot abort it. So when either operand has a face that is not a plane,
cylinder, cone, sphere or torus, the backend runs the boolean itself and merges
edges only. Operands with analytic faces only still go through replicad, face merge
included. On the cuts measured (blind and through tapped holes, a thread into a
block) the face and edge counts are the same either way.

**Boolean result gate** (both backends, partforge 0.110, `boolean-gate.js`): every
author-facing boolean — `cut`, `cutAll`, `intersect`, `union` in both forms, and the
B-rep backend's internal tool fuse inside `cutAll` — is judged AFTER it runs, by
volume against its operands, and a result that violates the one property no boolean
may violate **throws** (`code: "BOOLEAN_RESULT_INVALID"`, message leading
`boolean result invalid:`): a union smaller than any operand, a cut larger than its
body, an intersection larger than its smallest operand, a negative volume. Each
inequality carries 1% of the operand it is compared AGAINST as slack (floored at
1e-6 mm³) — never of the largest operand, which would switch the cut and intersect
rules off whenever the tool is the big one — so volume-integration noise can never
fire them. Two signatures the inequalities cannot decide are confirmed lazily, on that
signature only: first a free bounding-box enclosure test, then ONE extra intersect. A
union whose volume equals one operand's to float precision is refused when the other
operand has material outside it, judged against that operand's OWN size (the
documented silent failure — a thin thread ridge dropped, the core returned alone);
a cut that came back empty is refused when its tools cannot have covered the body. A
probe that fails is inconclusive, never a refusal, and so is a negative OPERAND (broken
input, not this boolean's doing). On the B-rep class the probe intersect runs through
the coincidence guard like every other boolean — it runs on exactly the pair that just
misbehaved — and a guard refusal counts as "nothing inside", which on the equal-volume
signature is the refusal the gate was about to make anyway rather than an unabortable
grind. A refusal is remembered by cache key, so a live edit does not re-pay the failing
boolean per rebuild. This is deliberately NOT the warnings channel: a skipped fillet is
an honest part minus a feature, whereas a union that lost its core is wrong, and the two
other provably-wrong cases in this contract (an empty `Shape2D` reaching `extrude`, the
coincidence guard) throw for the same reason; a refusal raised by a boolean INSIDE a
degrading feature (the mesh fillet's own cutters and fillers, a B-rep `safeOp`) is
caught by that feature's policy and reported as its skip, message included. Results are
judged once, before they enter the solid cache. A conforming mesh kernel is expected
never to trip it — the rule is stated for both classes so that a mesh-class refusal
reads as the kernel bug it would be; measured, the volume reads cost ~0.4% on a
hundred-cut chain there. Classification: additive, `CONTRACT_VERSION` stays 4. The
Versioning rule below counts "tightened validation that rejects previously valid
input" as breaking; this rejects input the kernel previously ACCEPTED but never built
correctly — every refused result is wrong geometry the author could not have wanted —
so no previously valid part changes, and a part it refuses was already broken on that
backend, with the breakage now named.

## Shape2D (2-D booleans)

`k.shape2d(profile)` (`KERNEL_OPS`) lifts a point list, `{outer,
holes?}` region, region array, or arc/curve contour into a `Shape2D` — a 2-D
sketch value carrying booleans, transforms, corner ops and queries. Idempotent:
`shape2d(x)` returns `x` unchanged if `x` is already a `Shape2D`. `_`-prefixed
keys are internals. Normative signatures: `kernel.js`'s `@typedef Shape2D`; the
full public surface is `SHAPE2D_OPS`. The `kernel-front.js`
`KernelCapabilityError` stub for `shape2d` is a dead / future-backend safety net
only (both current backends define the op), not an OCCT limitation.

**Contour storage.** A `Shape2D` stores a **curve-native contour IR** — a region
list `[{outer, holes[]}]` whose contours are `{start, segments}` with line, arc
(`{to, via}`) and cubic (`{to, c1, c2}`) segments. It is *not* a backend handle:
no `CrossSection` and no replicad `Drawing` exists until the shape is handed to a
kernel op. Curves therefore survive every op, on both backends — a rounded corner
is still a circle after a union, and reaches STEP as a real `CIRCLE` entity.

**One shared implementation.** `geometry/shape2d.js` implements the whole surface
against that IR, and both backends instantiate it. Booleans run through **paper.js**
(pure JS, curve-exact), as do the transforms, corner ops and queries — so
`union`/`cut`/`intersect`/`cutAll`, `translate`/`rotate`/`scale`/`mirror`,
`fillet`/`chamfer`/`simplify`, and `area`/`boundingBox`/`corners`/`contains`/`distanceTo` are
**backend-identical**, not merely parity-tolerant. `area()` and `boundingBox()` are
curve-exact (they integrate the real curves; they do not measure a tessellation).
`offset` runs on this same shared engine (`geometry/contour-offset.js`) — see below —
so it is backend-identical too, like everything else in this list.

**Lazy materialization.** Backend geometry is built only where it is unavoidable.
Three readbacks tessellate to point rings at the backend's own LOD (Manifold 116 per
circle at preview and, at print, the fewest segments holding a 0.01 mm chord sagitta
between 116 and 480 — per arc, by its radius; OCCT 64): `toRegions()`, `simple()` (its unwrapped form), and
`regions()` — scission currently round-trips through `toRegions()`, so each returned
`Shape2D` is a faceted copy, not a curve-native slice of the original. `extrude` and
`revolve` materialize the shape into the backend's own form instead (Manifold: a
`CrossSection`, memoized in the solid cache by content hash + LOD, so extruding the
same shape twice tessellates once; OCCT: a fresh `Drawing` per call, drawn from the
contours — arcs and cubics become true B-rep edges). A `Shape2D` may be passed
directly as the `profile` to `extrude`/`revolve`, holes included. `toContours()` is
the one readback that tessellates nothing.

**Offset runs on the contour IR too.** `Shape2D.offset(delta, { corners })` runs
backend-independently on the contour IR — no backend `CrossSection` or `Drawing` is
ever involved. Lines and arcs offset exactly (arcs stay arcs); cubics are
approximated to ≤ 1e-3 mm deviation. `corners: "round"` inserts exact arc joins
(except where two lines meet at a turn small enough that their miter apex lies within
that same 1e-3 mm of the arc: the apex stands in for it),
`"chamfer"` a true 45°-bisecting bevel chord at every corner angle, `"sharp"` miters
with limit 2 (falling back to the bevel chord past the limit) — where an arc meets the
corner it extends along its own circle, not its end tangent (OCCT's intersection join,
`BRepOffsetAPI_MakeOffset` with `GeomAbs_Intersection`: measured within 2e-3 mm of it on
D shapes, pies, ring sectors, lenses and notches, `test/offset-oracle-occt.test.js`), so a
sharp inset grown back by the same amount returns an arc-and-line corner to the winding
resolver's precision (5e-3 mm), not exactly. The arc is extended up to 90° and the join
takes the meeting point nearest the corner within 2·|delta|; where the extended pieces
never meet there — an inner arc that collapses or curls away, as a 3..5 mm ring sector's
does grown by 2 — the tangent miter applies, then the bevel, and the result matches
neither OCCT join. A line meeting a line or a cubic is mitred along its end tangent, as
before. Self-intersecting raw
results are resolved through the shared planar boolean engine (paper.js), which may
return arcs as cubic approximations — identical to boolean-op output. `segs` is
accepted and ignored (there is no backend LOD to tune). Both backends produce
identical offset geometry by construction, like every other Shape2D op.

A region with holes offsets **material-wise**: the outer boundary moves by `delta`,
each hole by `-delta`, so a positive `delta` always adds material (the outer grows,
holes shrink) and a negative one always removes it (the outer shrinks, holes grow) —
never the reverse for either. This one shared implementation is what guarantees it;
a route that offsets a single fused `outer.cut(hole)` drawing with one call gets it
backwards for the holes (see the migration note below).

| Op | Contract |
|---|---|
| `union(other)` / `cut(other)` / `cutAll(others[])` / `intersect(other)` | 2-D boolean ops; `other` may be a `Shape2D` or a raw profile (lifted via `shape2d` first). Curve-exact and backend-identical (paper.js). |
| `offset(delta, {corners?, segs?})` | Grows (`delta>0`) or insets (`delta<0`) by `delta` mm; `corners` = `round` (default) / `chamfer` / `sharp`. Runs backend-independently on the contour IR — lines/arcs offset exactly, cubics approximate to ≤ 1e-3 mm, and a `round` corner where two lines meet at so small a turn that the miter apex sits within that same 1e-3 mm of the arc takes the apex instead of an arc (an outline rebuilt from points turns a few degrees at every vertex; one point there, not an arc's two or more); `chamfer` is a true 45°-bisecting bevel at every corner angle, `sharp` miters with limit 2 (an arc at the corner extends along its circle — OCCT's intersection join, to the resolver's 5e-3 mm, the tangent miter where the extensions never meet). Backend-identical by construction, like every other Shape2D op. Holes offset material-wise (`-delta` where the outer gets `delta`). `segs` is accepted and ignored. Empty in → empty out (short-circuits before the engine). Throws if the offset collapses the shape. |
| `area()` | Net area (Σ\|outers\| − Σ\|holes\|), mm². Curve-exact. |
| `boundingBox()` | `{min, max}` — axis-aligned 2-D bounds, curve-exact (no `center`/`size`, unlike `Solid.boundingBox`). |
| `toRegions()` | Materialize into `{outer, holes}[]` point-ring region arrays (`assembleRegions`), tessellating curves at the backend's LOD; a boolean result may be several disjoint regions. |
| `toContours()` | The stored contour IR — `{outer, holes}[]` of `{start, segments}` contours, **curve-native and lossless** (no tessellation). Returns a deep copy, safe to mutate. |
| `simple()` | `toRegions()` unwrapped — throws unless the result is exactly one region. |
| `regions()` | Scission: each disjoint region as its own live `Shape2D[]` (each further boolean-able), vs `toRegions()` which returns raw `{outer, holes}` data. Goes through `toRegions()`, so the pieces are tessellated at the backend's LOD — curves do not survive scission. |
| `translate([dx,dy])` / `rotate(deg, center?)` / `scale(f\|[sx,sy], center?)` / `mirror(axis)` | Rigid/similarity transforms on the contours (curve-preserving). `center` defaults to the origin; `axis` is `"x"`, `"y"`, or `{point, dir}`. `scale`'s factor is uniform when a bare number, per-axis when `[sx,sy]`. |
| `fillet(r, {corners?})` / `chamfer(d, {corners?})` | Round (true arcs) or bevel (straight chords) selected corners. `corners` = `"all"` (default) / `"convex"` / `"concave"` / `{indices}` / `{near, count?, within?}`; `r`/`d` may be an array paired positionally with `{indices}`. `{indices}` entries are each corner's `position` in `corners()` and any entry out of range throws (never silently dropped). `{near}` takes the `count` (default 1) nearest corners; without `within` (mm) the nearest is always selected however far away, with it a pick that finds nothing inside the radius throws. Throws when no corner matches. |
| `simplify(tolerance)` | Corner-preserving decimation/refit within `tolerance` mm — dense point rings become fewer segments (and refit arcs/cubics) without moving corners. |
| `corners()` | The corner list — `{index, position, point, interiorAngleDeg, convex, segTypes}[]`. `position` is the entry's place in this list and is what `fillet`/`chamfer`'s `{indices}` selects by; `index` is the joint's vertex number within its own contour (what smooth joints are skipped from), and the two diverge past any smooth joint. |
| `contains([x,y])` | Point-in-shape test (inside an outer, not inside a hole). |
| `distanceTo(other)` | The gap to another shape (`Shape2D` or raw profile): `{distance, a, b, overlap}`, `a` on this shape and `b` on `other`, every number rounded to 4 decimals. Shapes sharing any area report `overlap: true`, `distance: 0` and `a = b`, a point inside both (decided by an `intersect`). Otherwise the shortest distance between the two boundaries on the stored curves — so a shape inside the other's hole reads to the hole's edge: line and arc pairs closed-form, a pair with a cubic subdivided until no piece can beat the result by more than 1e-5 mm. Pure JS on the stored IR, backend-identical. Throws `Shape2D: distanceTo needs two non-empty shapes` if either is empty. |
| `isEmpty()` | `true` when the shape has no regions at all — a `cut`/`intersect` legitimately removed everything. Pure JS on the stored IR, backend-identical. See "Empty shapes" below. |
| `extrude({h, twist?, scaleTop?})` | Sugar for `k.extrude({profile: this, …})` → `Solid`. Throws on an empty shape (see "Empty shapes"). |
| `revolve({degrees?})` | Sugar for `k.revolve({profile: this, …})` → `Solid`. Throws on an empty shape (see "Empty shapes"). |
| `clone()` | Independent copy. Every op returns a NEW `Shape2D`; no operand is ever mutated. |

**Empty shapes.** An empty `Shape2D` is a legal 2-D value, and every 2-D op is total
on it: booleans treat it as the identity/absorbing element, transforms and `offset`
return it unchanged, `area()` is 0, `toRegions()` is `[]` — except `distanceTo`, which
has no gap to report and throws. What it cannot do is become
3-D: `extrude` and `revolve` (either calling form, on both backends) throw
`"<op>: the profile Shape2D is empty — nothing to build (a cut/intersect may have
removed everything; guard with .isEmpty())"`. The check runs in the shared op-spec
layer before any backend materialization, so the two backends agree by construction.
A part whose parameters can drive a feature to nothing guards explicitly:
`if (!pocket.isEmpty()) body = body.cut(pocket.extrude({ h }))`. (Before this was
pinned, Manifold silently built an empty solid where OCCT threw — behavior no part
could rely on portably, so defining it follows the reference backend and is not a
contract break.)

On `offset`: `round`, `sharp`, and `chamfer` all agree across both backends **at every corner angle, convex or reflex** — a 10×10 square offset +1 gives 142.0 on both, a pentagon 298.920 on both, and an equilateral triangle's chamfer agrees to float precision on both, with no acute-corner carve-out. This follows from `offset` being one native implementation rather than a call into either backend's own 2-D engine — there is no Clipper2-vs-OCCT split left to diverge.

The three tessellating readbacks — `toRegions()`, `simple()`, `regions()` — remain LOD-dependent: they hand back point rings sampled at the backend's own segment count, so the two backends' output differs in vertex count and by chord error, converging as LOD rises. Those three ops are the whole LOD-dependent surface; everything else, including `offset`, is backend-identical.

**Known limitations.** The native offset engine has verified defects on specific input
shapes — on inward offsets that sever a shape, and on outward offsets of text — under **all
three corner styles at nearly the same rate**; see [Offset: known
limitations](#offset-known-limitations) below for the parked cases, their measured values,
the committed corpus and script that produce every rate quoted there, and the independent
construction the truths come from.

**Fillet after a boolean reaches STEP as real arcs.** Because booleans preserve curves
and `fillet` inserts true arc segments, `shape2d(a).union(b).fillet(2).extrude({h})`
exports a filleted profile as `CIRCLE` B-rep entities on OCCT — the corner op does not
have to run before the boolean, and no facet fan is baked in along the way. (Manifold
facets at mesh LOD, as always, since its meshes have no curve representation.)

### Offset: known limitations

The native offset engine preserves line, arc, and cubic contour IR through its normal cleanup
path. Tangled raw offsets are split at crossings, classified under the Positive winding rule,
and chained back into regions by `geometry/contour-winding.js`. Positive round dilation also
uses the source hole's inradius to prove when a counter has fully closed, and positive
dilation drops output components that contain no source material. These are source-domain
topology proofs, not output-area heuristics.

The reported text case is covered as correctness in
`test/offset-oracle-manifold.test.js`: the 6-glyph × 7-delta round matrix, including
`"Scott"` at +0.8/+1.5/+2/+3, matches Clipper2 region and hole counts exactly and stays
within the corpus area tolerance. `"Scott"` retains native arcs and cubics at every tested
delta.

**Measured failure surface.** The committed instrument is
`node scripts/offset-rates.mjs`, over 600 deterministic seeded shapes plus six glyph cases,
20 deltas, and three corner styles (36,090 attempts). In partforge 0.68.1 (after the
fold-aware clearance fix in the winding classifier) it reports:

- before the retry ladder: round 0/12,030, chamfer 1/12,030 (0.008%), sharp
  1/12,030 (0.008%);
- after the retry ladder: zero chain-incomplete failures for all three styles;
- two oracle-checked rescues, with median area error 0.0727%, worst 0.073%
  (0.0720 mm²), zero region-count losses, and zero complete arc losses.

The ladder remains a numerical escape hatch: it perturbs delta by 1e-9, coarsens crossing
clustering, then tries polyline outlines. A future case that reaches a coarse clustering or
polyline rung can still lose fine topology or native arcs, so the order remains
fidelity-first and every newly found rescue must be checked against the independent
Minkowski oracle.

The currently parked limitations are narrower:

- **Round erosion with several holes reaching the eroded outer can keep too much material.**
  The characterized 30×20 plate with three rectangular holes at −2 returns about 324.75
  instead of the 258.18 oracle truth under round corners; chamfer and sharp are exact.
- **Fully eroded holes under chamfer can leave a remnant.** The source-inradius gate
  (a hole survives a positive offset only if it holds a disk of radius delta) runs for
  round joins, whose structuring element is that disk, and for sharp ones whose every
  join on the hole takes the miter, which then erodes the hole at least as deeply — the
  miter reaches past the arc at the hole's reflex corners. Without it a sharp dilation
  left the inverted ring as a phantom hole once delta passed twice the hole's half-width.
  A sharp hole with a spike of material under 60° is NOT gated: there the miter would
  pass the limit, the join falls back to the bevel, and the bevel chord adds less than the
  arc, so a real pocket survives that the disk would fill — a 12-ray star hole (rays 5,
  spikes to 1.2) keeps 0.9–1.9 mm² at +1.3…+2, and the Minkowski oracle agrees. Such a
  hole takes the ordinary path, which can still leave a phantom if it fully erodes.
  Chamfer's bevel removes less than the arc at every reflex corner, so the disk rule is
  the wrong criterion there: a 1×1 hole at +2 closes under round and sharp, and the
  chamfer variant remains parked (four fuzz seeds at +2 are pinned exactly).
- **Erosion can emit sub-0.001 mm² rings.** Five exact seeded cases are pinned in
  `test/offset-fuzz.test.js`. They are not automatically deleted: unlike positive
  dilation, erosion has no source-membership invariant that distinguishes a false island
  from a genuine surviving crumb.

The fuzz oracle sweep covers 150 seeded shapes × 7 deltas (five inward; outward, 1 and 2)
× 3 styles and currently reports no region-count, hole-count, or area disagreements outside
those explicit characterizations. Do not widen tolerances or add an area-based sliver
filter when a new case appears; add its deterministic fixture and establish the
source-domain truth first.
## The 2-D helper library

`partforge/geometry` ships pure-JS helpers of several kinds. The **contour builders**
(`piePolygon`, `hexPolygon`, `regularPolygon`, `roundedRectPolygon`, `ellipsePolygon`,
`slotPolygon`, `starPolygon`, `ringSectorPolygon`, `circleProfile`, `cornerArc`,
`filletPolygon`, `roundedProfile`, `ringSectorProfile`, `pieProfile`, `slotProfile`,
`roundedRectProfile`, `circlePolygon`) are pure functions from numbers to plain CCW point
lists or arc profiles — *data already in this contract's input format*, with no kernel
dependency at all. The naming rule: `*Profile` builders return path contours with symbolic
arcs, `*Polygon` builders return point lists. (`circleProfile` returned `circlePolygon`'s 48
points until 0.132.) The **solid patterns** (`linearPattern`, `circularPattern`) take a
`Solid` and call only ops from the tables above (`clone`/`translate`/`rotate`/
`boundingBox`). The **profile transform** (`offsetPolygon`) takes a point list or
`{outer, holes}` region and grows or shrinks it by a delta in mm — printer-clearance
offsetting with round/chamfer/sharp corner styles — validating its input and result and
throwing rather than ever returning degenerate (self-intersecting or collapsed)
geometry. The **flat patterns** (`scatterPoints`, `voronoiHoles`) are pure functions of an
outline, numbers and an integer seed, returning points and closed line-and-arc contours. All are therefore portable by construction: a host implements the kernel and
the helpers come along unmodified. (`test/kernel-contract.test.js` asserts every
`polygon.js` export is named here.)

- `pathProfile` — fluent builder for a curve-native path contour (`lineTo` /
  `arcTo` / `cubicTo` / `smoothTo` / `spiralTo` / `close`); cubic segments become exact
  B-rep on OCCT and facet at mesh LOD on Manifold. `smoothTo` (a centripetal Catmull-Rom
  curve through points) and `spiralTo` (an Archimedean spiral, cubics within 0.001 mm)
  emit only cubic segments. `stroke(width | [[t, width], …], { cap, join })` ends the
  chain like `close()` and returns the filled band along the open path as ONE region
  `{ outer, holes }` in this contract's input format: a constant width keeps lines and
  arcs exact (it runs on the shared offset engine, `contour-offset.js`); a width list's
  edges are cubics within 0.001 mm. Pure JS, so backend-identical. Its errors start
  `pathProfile: stroke`, `pathProfile: smoothTo` and `pathProfile: spiralTo`
  (ERROR-PATTERNS.md `pathprofile-*-refused`).
- **Sheet parts** — `sheetPart` wraps a laser-cut piece into an ordinary sub-part
  (a generated `build` and `place` plus a plain-data `sheet` declaration), and
  `routedPart` is the same wrapper for a CNC-routed piece (process `cnc-router`); the
  joinery helpers `fingers`, `tabs`, `tSlots`, `sheetPanel`, `matchingSlots`,
  `fingerBox`, `printedTab`, `sheetHole` and the `JOINERY_SCREWS` table are pure
  functions returning plain data in this contract's input format; `sheetToWorld` /
  `worldToSheet` convert between a posed sheet's drawing and world coordinates. The
  generated build calls only ops from the tables above (`shape2d`, `extrude`,
  `offset`, `cut`, `cutAll`, `translate`, `rotate`, plus `cylinder` for a routed part's
  drills), so a sheet part is portable by
  construction too. None of these is a kernel op.

- **Rotation converters** — `deg`, `rad`, `euler`, `toEuler` and `applyRotation` convert
  rotations to and from frame-style `{axis, deg}` steps (each step about the current
  axes, as a frame's `rotate`); `applyRotation` calls only the Solid's `rotate`. Plain
  JS, not kernel ops. (The `limb` helper that builds on them is a domain, exported from
  `partforge/kinematics`, not from `partforge/geometry`.)

- **Numeric data** (0.234) — `parseDataFile` takes a numeric data file's bytes and returns
  the arrays `data(name)` hands out, or throws an error with code `BAD_DATA_FILE`. Plain
  JS, no kernel and no contract entry of its own.
- **Photo rays** — `photoRay` — `photoRay(camera, [u, v])` returns `{ origin, dir }`, the ray (mm, `dir`
  of length 1) from a photo's camera `{ from, at, up, fov, aspect }` through a spot given as
  fractions of the photo from its top left. It throws on a camera or a spot that cannot be real.
- **Implicit field** (0.179) — `implicitDistance` —
  `implicitDistance(node, { images })` returns `(x, y, z) => mm`, a `k.implicit` node's field (negative inside) evaluated by
  the engine's own program, in part coordinates; the node names no frames. On the plain
  shapes it equals the kinematics domain's closed forms; for an ellipsoid, a blend or a
  warp it is the engine's bound, not always the true distance. Pure JS (no mesher, no
  native core), not a kernel op — made for `grip.around`. A `solid` leaf also needs the
  mesh field builder: until `loadMeshFieldBuilder()` (from `partforge/oracle`) has
  resolved, the call throws code `NEEDS_MESH_FIELD`.

**Profile validation on the way in** (0.112). `prism`, `extrude`, `revolve`, `sweep`,
`loft` (per ring) and `shape2d` (including boolean operands) run `validateProfile` on a
hand-authored profile — a point list, a `{start, segments}` contour, a `{outer, holes}`
region — and record each `self-intersection` issue on the build's warnings
(`takeBuildWarnings()`), prefixed `<op>: profile` / `loft: ring <i>`, deduplicated per
drain. It never throws and never changes the built geometry; a `Shape2D` is never
re-validated. Three bounds keep it cheap and keep its output readable: a profile over
4000 contour segments (counted as authored, before curve sampling) is skipped; `loft`
applies that ceiling to the **sum** over its rings, not per ring, so a many-ring loft
(everything `loftSmooth` produces) is skipped whole rather than validated ring by ring on
every rebuild; and at most **three** crossings are reported per profile, the third
carrying `(and N more crossings on this profile)`. A contact between two contours of one
region — a hole drawn flush with its outer — is **not** reported: it builds exactly as
drawn, so `validateProfile` tags it `crosses` and the warning skips it. This lives in the
shared front (`profile-warnings.js`), so both backends emit identical text — a host
implementing the kernel gets it by wiring one warner (build it beside the warnings list,
expose `_warnProfile`, pass `warnProfile` to the Shape2D factory, reset it on drain). Not
a contract-version change (additive, the import-op precedent).

### 2-D editing ops

The **2-D editing ops** are the free-function twins of the `Shape2D` transforms,
corner ops and queries documented above — the same `contour-ops.js`/paper.js
machinery, callable directly on a point list, a `{start, segments}` contour, a
`{outer, holes}` region, or a region array, with no `shape2d()` lift required.
Every op returns the same shape of input it was given (a bare point list stays a
point list, upgrading to a contour only if the op introduces curves — e.g. a
non-uniform scale on an arc). The arc-length queries are the one exception:
being single-contour by nature, they throw on a region. The full set: `translateProfile`,
`rotateProfile`, `scaleProfile`, `mirrorProfile`, `filletProfile`, `chamferProfile`,
`profileCorners`, `profileLength`, `profilePointAt`, `profileTangentAt`,
`profileNearestPoint`, `profileBounds`, `profileArea`, `profileContains`,
`simplifyProfile`, `validateProfile`.

| Group | Function | Notes |
|---|---|---|
| Transforms | `translateProfile(input, [dx,dy])` | exact on all segment types |
| | `rotateProfile(input, deg, center?)` | arcs stay arcs |
| | `scaleProfile(input, s \| [sx,sy], center?)` | non-uniform scale converts `{to,via}` arcs to cubics |
| | `mirrorProfile(input, axis)` | `axis: "x" \| "y" \| {point, dir}` |
| Corners | `filletProfile(input, r, opts?)` | `r` may be an array paired with `{indices}` |
| | `chamferProfile(input, dist, opts?)` | symmetric setback, straight connector |
| | `profileCorners(input)` | `[{index, position, point, interiorAngleDeg, convex, segTypes}]`; `{indices}` selects by `position` |
| Queries | `profileLength(contour)` | mm; single contour only |
| | `profilePointAt(contour, {t} \| {length})` | single contour only |
| | `profileTangentAt(contour, {t} \| {length})` | unit vector; single contour only |
| | `profileNearestPoint(input, [x,y])` | `{point, distance, contourIndex, segmentIndex, t}`; accepts regions |
| | `profileBounds(input)` | curve-exact `{min, max}` |
| | `profileArea(input)` | outers − holes, curve-exact |
| | `profileContains(input, [x,y])` | curve-aware containment |
| Cleanup | `simplifyProfile(input, tolerance)` | corner-preserving decimation/refit |
| Validation | `validateProfile(input)` | `{ok, issues}`; never throws |

`filletProfile`/`chamferProfile`'s `opts.corners` selector and `profileCorners`'s
positional order match `Shape2D.fillet`/`Shape2D.chamfer`/`Shape2D.corners`
exactly — `CornerSelector` above applies unchanged. Mirror and negative-scale
inputs re-normalize winding (outer CCW, holes CW) before returning, so no op can
hand the kernel inverted regions.

## Worker rebind

The op tables above are the portable seam for *geometry*; this section is the matching
seam for *worker lifetime*. A host that shows one part after another (an embedder, the
cloud runner) can keep a single worker across the swap and reuse its booted WASM kernel
and warm solid cache instead of paying the boot cost again.

`runWorker(part)` (`src/framework/worker.js`) returns a rebind handle —
`{ setPart(newPart) }` — and that handle is the whole interface. The framework defines
**no rebind *message***: a host that talks to its worker over its own re-init protocol
maps that protocol onto `setPart` itself.

`setPart(newPart)` does four things, synchronously, on the worker's own turn:

- **Swaps the part** for jobs that arrive *after* the call. Jobs already queued keep the
  part that was current when their message arrived — a job always runs against the part
  it was sent for, never against a part that replaced it mid-flight.
- **Bumps the generate epoch**, which is what makes earlier builds stale (below).
- **Sweeps each booted kernel's solid cache** — one `sweepCache()` per booted kernel,
  never inside a `beginSubPart`/`endSubPart` bracket. See the Optional ops paragraph
  under [Conformance classes](#conformance-classes) for what the sweep evicts; a host
  whose kernel omits the op simply keeps every partition.
- **Re-posts `{type:"ready"}`**, so a remounting host gates its first generate on
  readiness exactly as it would on a freshly spawned worker.

**A failed kernel boot is not kept.** A boot whose WASM fails to load (an interrupted
download, a 404, an out-of-memory during instantiation) fails the job that was waiting
on it with an `{type:"error"}` post, and the worker forgets it: the next job that needs
that kernel boots it again, so a transient failure costs one job, not the worker. The
manifold worker posts `{type:"ready"}` once its eager boot settles, whether it worked or
not. Its eager boot belongs to no job, so a host's first generate, whether it arrives
before or after that boot fails, boots again: one failed download at startup costs no
job at all, and the generate reports a failure only if its own boot fails too.

This covers the WASM, not the JavaScript chunks a boot imports first. A failed dynamic
`import()` is remembered by the browser's module map (Chromium fails the next one with
no request at all), so booting again in the same worker fails the same way until the
host replaces the worker: `Failed to fetch dynamically imported module`
([ERROR-PATTERNS.md#kernel-chunk-import-failed](ERROR-PATTERNS.md#kernel-chunk-import-failed)).

**Epoch guard.** Generates supersede each other; exports (`export-stl`/`export-step`/
`export-3mf`/`export-bundle`/`export-kit`), `inspect`, and `lint` are **never** epoch-guarded — cancelling a user's
export because an edit landed would be wrong. A generate that is stale by the time the
job pump reaches it is skipped and never builds at all. A generate already running
re-checks staleness at each sub-part boundary and, if it has been superseded, stops
there and posts `{type:"superseded"}` **instead of** `{type:"meshes"}` — a build that
ended without producing meshes, and not an error. A generate with no boundary left to
stop at — one that goes stale during its *final* sub-part, or a single-sub-part generate
that goes stale once the pump has dequeued it — runs to completion, and the worker then
discards its result the same way, posting `{type:"superseded"}` in place of the meshes it
built. So **a `meshes` post is current as of the moment it is posted**: it is never a
previous part's geometry surfacing after a rebind, and a host may take it as the build
outcome for the part it currently has mounted.

**Progressive generates.** A generate carrying `progressive: true` (mount's
`progressiveBuild` option) also posts `{type:"meshes-partial", meshes}` while it runs:
the sub-parts built so far, batched at most every 300 ms, each posted right after a
sub-part boundary's staleness check. A batch that is stale by the time it is posted is
dropped by the worker, never downgraded to `superseded` — the job's own final post still
settles it. The final `{type:"meshes"}` then carries only the sub-parts no batch did, so
every sub-part arrives exactly once, its buffers transferred with it. A batch settles
nothing: `ready`, `onBuild` and a host's own "build finished" wait for `meshes`. A host
that reads worker replies itself and turns `progressive` on must add the batches up; one
that never sends it sees the protocol exactly as before.

**Host-side rule for `superseded`.** partforge's own `mount()` does not handle a
`superseded` message, and does not need to: in its single-mount flow the regen loop
serializes generates, so no generate is ever in flight when the next one is sent and the
message is unreachable. An **embedding host that rebinds via `setPart` must** do one of
two things:

- detach the old message listener before rebinding — the partforge-cloud pattern. A
  rebound worker's next mount sends its first generate *after* `setPart`, so that
  generate can never be stale, and any `superseded` from the previous mount lands on a
  listener that is already gone; or
- handle `superseded` explicitly as "this build ended without meshes" — clear the busy
  state, keep the current geometry, and wait for the next result. A host that instead
  lets it fall through a `meshes`-only handler leaves a spinner up forever.

**Only `meshes` is epoch-gated**, so the second option is the weaker one. A stale build's
other posts — `progress`, `error`, `needs-occt` — are not gated and still reach a listener
that survived the rebind: a stale `error` would mark a perfectly good new part failed, and
a stale `needs-occt` would stickily flip the host's backend for a part that never asked for
it. Handling `superseded` fixes the stuck spinner but not that crosstalk, which is why
detaching the listener is the recommended pattern. `needs-import-mesh` — posted when a
build throws an error carrying code `NEEDS_IMPORT_MESH` (an unprimed STEP import on the
Manifold backend, thrown from `imports.js`'s registration policy, not `errors.js`'s
`KernelCapabilityError`/`NEEDS_OCCT`) — is the same message shape and the same
non-epoch-gated risk as `needs-occt`; a host handling one should handle both the same way.

**Export replies cross a rebind by design.** Exports run to completion, so a host that
keeps one worker across mounts, and routes that worker's messages to whichever mount is
listening now, hands the next mount every reply to the previous mount's exports.
`mount()` handles this itself. Its export jobIds (`export-<c>-<n>`, and `warm-<c>-<n>`
for `warmExportKernel`) are unique to each mount, not numbered from 1 per mount. So a
previous mount's reply can never settle the new mount's export with the old geometry.
The new mount claims that reply and drops it, rather than letting its own handler read
the reply's `error` as a failed build or its `download` as a viewbar save. The previous
mount already rejected that export when it was disposed.

`captureView` replies cross a rebind the same way, and `mount()` handles them the same
way. Its `capture-generate` jobIds (`cap-<b>-<n>`) are unique to each mount, so a previous
mount's `capture-meshes` can never settle the new mount's capture with the old geometry,
and the new mount claims and drops that reply, including an `error`. The previous mount
already resolved that capture to `null` when it was disposed.

**Cancellation granularity is the sub-part.** The guard is checked only between
sub-parts (one macrotask yield each), so a single long WASM op — a big boolean, an OCCT
fillet — runs to completion no matter how stale it is. That is by design: WASM kernel
calls are not interruptible, and a build that abandons a sub-part mid-bracket would
strand pinned cache entries. Hosts should size responsiveness expectations against the
slowest single sub-part, not the whole build. Cancellation is therefore about *work
avoided*, never about correctness of what is posted: work already under way may finish,
but its output is still gated behind the epoch before it leaves the worker.

## Versioning

The contract version is the number at the top of this document, mirrored by
`CONTRACT_VERSION` in `kernel.js` (the parity test asserts the two match). The op lists
in `kernel.js` define the current surface; only breaking changes bump the version:

- **Additive** (new kernel/Solid op, new optional field on an options object, new
  optional mesh-output field): contract version unchanged, minor npm release. Old parts
  run everywhere; new parts need hosts that implement the new op.
- **Breaking** (changed signature or semantics, removed op, new *required* argument,
  tightened validation that rejects previously valid input): contract version bump,
  **major npm release**, and a migration note added here. Removal without a major bump
  is forbidden.
- The naming vocabulary is frozen deliberately: where a name was arbitrary it matches
  the OpenSCAD/Manifold/CadQuery consensus (`union`, `translate`, `rotate`, `mirror`;
  `cut` per CadQuery/replicad rather than OpenSCAD's `difference`), so LLM priors
  transfer. Renames are breaking changes with no offsetting benefit — don't.

**Changed within v4** (partforge 0.230): `damped: true` is a different blend. It is now
the partition blend: with `k > 0`, a union is the `f` that solves
`Σ max(0, 1 − (vᵢ − f)/c)² = 1` with `c = (2 + √2)/4 · k` (0.854k), and an intersect or
subtract is its mirror. Where the 0.227 rule's gradient jumped at a tie of two children
with a third within `k` (a crease, a normal turn of 28° for three planes), this one is C¹;
its gradient is a convex combination of the active children's, so `|∇f| ≤ maxᵢ |∇vᵢ|`
(≤ 1 where they are 1-Lipschitz); and it gives the same value in any child order. `n` tied children sink
`c · (1 − 1/√n)`: `k/4` at two, as before, 0.361k at three (0.354k before), never more
than `c`. A child `c` or more above the minimum adds exactly 0, so the interval pass prunes
at `c` and the union's box grows by `c · (1 − 1/√n)`. With two children it is no longer the
plain blend: they differ by up to 0.011k. The opcodes and their operands are unchanged;
what `UNION_D` and `INTER_D` compute changes, in JS and in the native core alike. Every
damped spec changes shape (the slime stand's surface moves 0.02 mm on average), and every
spec without `damped` keeps its program bytes, its cache key and its shape. The goo
helpers (`partforge/organic`) now write `damped: true` on every blend they make. A host
that caches meshes by spec and contract version serves pre-0.230 shapes for damped specs
until it rebuilds; key such caches on the partforge version. No
contract bump, though the versioning rules call a changed meaning breaking: the field is
three releases old, no published part uses it, and the goo helpers were its only writer
(the owner's decision, 2026-12-21).

**Additive within v4** (partforge 0.246): `subdiv` takes a second, optional argument,
`{ detail, on }`: folds, soft shapes and panels drawn on the limit surface. No contract bump:
a call without it is unchanged, byte for byte, and `subdiv` is mesh-native, so a B-rep host
stays conforming by throwing on it. A third-party core kernel must draw `detail` or throw on
it; ignoring it would build the smooth body with no message.

**Additive within v4** (partforge 0.243): `mesh` joins `KERNEL_OPS` (a finished closed
surface as a solid). No contract bump, the 0.197 precedent: nothing existing calls it, and it
is mesh-native, so a B-rep host stays conforming by throwing on it.

**Additive within v4** (partforge 0.234): `data` joins `KERNEL_OPS` (a declared numeric
data file, read as typed arrays). No contract bump, the `heightfield` precedent: nothing
existing calls it, and both in-repo backends implement it. A third-party kernel must add
it to stay conforming.

**Additive within v4** (partforge 0.227): the `implicit` grammar grows by one field and
one node kind. `union`, `intersect` and `subtract` take `damped: true` (default `false`):
with `k > 0` the blend is `m − k/4 · sqrt(Σ hᵢ⁴)` in place of `m − k/4 · Σ hᵢ²`, so `n`
overlapping children move the surface by at most `sqrt(n − 1) · k/4`, not
`(n − 1) · k/4`; with two children the two rules agree. A `triangle` node
(`{ kind: "triangle", a, b, c, r }`) is every point within `r` of the triangle `a b c`, its
exact distance less `r`; a zero-area triangle is an `ImplicitSpecError`. The program
format grows by two opcodes (`UNION_D`, 16, and `INTER_D`, 17) and a primitive code (`TRIANGLE`, 9), in JS
and in the native core with the same bytes. A spec with neither keeps its program bytes and
its cache key, so no existing part changes shape. `partforge/organic` gains the goo helpers
(plain data, no kernel op). No contract bump: the 0.205 precedent, new nodes inside a
mesh-native op. (0.230 replaced this `damped` rule with the partition blend; see its entry
above.)

**Additive within v4** (partforge 0.215): a STEP export writes a sub-part that calls
`subdiv` and not `implicit` as an exact B-rep solid. While the in-repo export path builds
a STEP file, OCCT's `subdiv` builds the limit surface as bicubic B-spline faces sewn into
one solid, within 0.05 mm of the true surface and 1° of tangent break across each patch
edge that is not a crease; creased cages are exact, and the cuts, unions and fillets after
it are ordinary OCCT ops. A sub-part whose exact build throws, is not a valid closed solid,
or differs in volume from its Manifold mesh by more than 0.5% or the mesh's area × 0.05 mm
(whichever is more) is written from that mesh as a tessellated solid, as before. An exact
surface that misses 0.05 mm or 1° is still written, with a note; the one known case is a
crease that runs through or ends at a point where five faces meet. A fillet or chamfer
that OCCT skips on an exact body makes that sub-part fall back to its mesh, with a note.
Cages over 732 faces are refined to at most level 4, which bounds the export's memory.
`implicit` bodies stay
tessellated, and outside a STEP file nothing changes. `runtime.exportParts` and
`runtime.exportKit` now resolve `{ notes }` (`[{ part, kind: "tessellated" | "tolerance",
message }]`, `[]` with none) where they resolved nothing, so a typed host that annotated
`Promise<void>` must change the annotation. Also fixed: the STEP writer freed its work
session twice, which made a later export fail now and then with "memory access out of
bounds" after a large one. No contract bump: `subdiv` stays mesh-native, and a B-rep host
still conforms by throwing on it.

**Additive within v4** (partforge 0.207): `implicit` meshes place sharp edges and corners
better and have fewer folded triangles. A corner point now lies where its three faces meet,
and a point beside a curved sharp edge is no longer taken for a corner. Cleanup merges the
mesher's tiny clusters of vertices, so fewer rim triangles fold back on themselves, and a
`k.implicit` result used as a `solid` leaf gives the folded warning less often. The sharpen
stage costs less on large meshes. The meshes of existing implicit parts change again, with
different bytes. There is no option and no switch. No contract bump: the 0.179 precedent, a
change inside a mesh-native op.

**Additive within v4** (partforge 0.206): `implicit` meshes keep the field's sharp edges
and corners. A new mesher stage puts a vertex on each one, on every tree and both tiers, in
JS and in the native core with the same bytes. Before it, every sharp edge was bevelled by
about a third of a grid cell. A box or cylinder in a tree, a `k: 0` union or intersect, a
flat cut and the edges of a `solid` leaf now come out sharp. A flat face is still meshed at
the grid, and a curved face still follows the grid. An edge rounded by less than about a
tenth of a cell is drawn sharp. The meshes of existing implicit parts change: they have
more triangles near edges, usually 5% to 15% and up to about 30% on a small part at a
coarse grid, and different bytes. The stage has no option
and no switch. No contract bump: the 0.179 precedent, a change inside a mesh-native op.

**Additive within v4** (partforge 0.205): two node kinds join the `implicit` grammar.
A `solid` leaf (`{ kind: "solid", solid }`) holds a Solid that a kernel op returned. Its
distance is the exact signed distance to the Solid's mesh, read once at the call. The
whole result is still one mesh at the tier's grid; in 0.205 the Solid's sharp edges
softened to the grid (0.206, above, keeps them). An open or inconsistently wound mesh, an
empty Solid, and a value that is not a Solid are `ImplicitSpecError`s. `offset` (`{ child, d }`) moves the child's surface by `d`
mm; it is exact over a `solid`, a sphere, a capsule or a box, and a bound elsewhere.
`round` (`{ child, r }`) is its older name and still builds. The program format grows by
one opcode (`MESH`, 26). A spec with no `solid` or `offset` node keeps its program bytes
and its cache key, and a `round` spec emits the bytes it did before. No contract bump: the 0.179 precedent, a new node inside a mesh-native op.

**Additive within v4** (partforge 0.197): `subdiv` and `cage` join `KERNEL_OPS`. No
contract bump, the 0.179 precedent below: nothing existing calls them, `subdiv` is
mesh-native (a B-rep host stays conforming by throwing on it), and `cage` is pure data
that `finishKernel()` attaches to a kernel without it.

**Additive within v4** (partforge 0.179): `implicit` and `implicitFrames` join
`KERNEL_OPS`. No contract bump: nothing existing calls them, and `implicit` is
mesh-native (required of the core class only, the `loft` `closed: true` precedent for a
Manifold-only capability), so a B-rep host stays conforming by throwing on it. A
third-party core kernel must add both to stay conforming; `implicitFrames` is pure and
`finishKernel()` attaches it.

**Additive within v4** (partforge 0.165): `Solid.offset` joins `SOLID_OPS` — a 3-D
ball offset (`d > 0` grows, `d < 0` shrinks), on both in-repo classes. No contract
bump, following the `loftSmooth`/`heightfield` precedent for an op both in-repo
backends implement; a third-party core kernel must add it to stay conforming
(Manifold's `minkowskiSum`/`minkowskiDifference` with a sphere is the reference).

**v3 → v4** (partforge 0.63): `Solid.roundAll` is added to `SOLID_OPS` (portable
morphological rounding — rounds every edge with a ball of radius `r`;
parity-tolerant, regime-split semantics, see
[Conformance classes](#conformance-classes)). Additive for parts — nothing
existing calls it — but breaking for backend implementers: a core kernel must
now implement it (no stub, unlike the `OCCT_ONLY_OPS` ops).

**v2 → v3** (partforge 0.62): `Solid.fillet` and `Solid.chamfer` are implemented
natively on the mesh (core reference) kernel for straight and circular-arc edge
chains (coverage has since grown inside v3 with no contract bump: planar-rim edges,
then curved-face edges in 0.138 — see [Conformance classes](#conformance-classes)),
and are **no longer probe-routed to OCCT** — `ROUTED_CAD_OPS` (`shell`) is
the remaining probe-routing set, and unsupported edge classes reroute at runtime via
`KernelCapabilityError`. Semantics change for existing parts: a part using fillet or
chamfer now previews (and STL/3MF-exports) from the mesh kernel's tolerance-band
blend instead of paying for the OCCT worker; STEP export still uses OCCT's exact
blends. Behavioral deltas to re-measure when migrating: vertex junctions between
blended chains are mitred rather than corner-blended, radius feasibility is not
validated on the mesh class (clamp in the part), and a fillet/chamfer that previously
*failed and was skipped* by OCCT's repair policy may now build (mesh) or reroute.

**v1 → v2** (partforge 0.59): `Shape2D.offset` moved off the two per-backend 2-D
engines (Clipper2 via `CrossSection` on Manifold, replicad's `Drawing.offset` on
OCCT) onto the single native contour-offset engine described above. Semantics
changed, not just implementation: `offset` is now backend-identical by construction
at every corner angle (the old acute-corner `chamfer` divergence and the LOD-faceted
Manifold result are both gone), and `segs` is now accepted-but-ignored rather than
tuning Manifold's tessellation. Holes offset material-wise (`-delta` where the outer
gets `delta`) on both backends — the deleted OCCT production route got this backwards
by fusing `outer.cut(hole)` into one `Drawing` and offsetting it with a single call,
so holes grew under a positive `delta` instead of shrinking; no test caught it because
there was no holed-offset test before this contract version. Parts that relied on the
old holed-offset direction (if any existed) need the sign of their workaround removed.

**`sharp` and `chamfer` change shape on acute corners — check these when migrating.** This
is a real geometric change, not a precision polish, and it is the one thing v1 parts should
be re-measured for. Once a convex corner gets tighter than 90° the two old backends did not
agree with each other, and neither agreed with this repo's own `offsetPolygon`; v1's claim
that "`round` and `sharp` are exact across backends at every angle" was simply false.
Measured on an 11-point star (alternating radii 10 and 4) at `delta` +2:

| corners | native (v2) | Clipper2 (v1 Manifold) | OCCT (v1 B-rep) | `offsetPolygon` |
| --- | --- | --- | --- | --- |
| `round` | 295.933 | 295.933 | 295.933 | 295.933 |
| `sharp` | 282.158 | 300.671 | 326.534 | 282.158 |
| `chamfer` | 278.389 | 288.138 | 278.389 | 278.389 |

The spread is **miter-limit policy**, not accuracy: OCCT miters unbounded, so an acute spike
shoots arbitrarily far past the corner; Clipper2 squares the corner off past its own limit
rather than bevelling it. Native applies miter limit 2 and falls back to a plain bevel — the
same rule `offsetPolygon` (`geometry/polygon.js`) has always used, so `offset` and
`offsetPolygon` now agree to the digit where previously *neither* backend matched the pure-JS
helper sitting next to it. `chamfer` additionally lands exactly on OCCT's `bevel` join; only
Clipper2 differed there, because it had no bevel join and approximated one with two chords.

Practical rule: divergence from v1 is confined to `sharp` and `chamfer` on **outward**
offsets of shapes with sub-90° convex corners (star points, V-notches, triangles, spiky text
serifs), and native is always the *smaller*, never the over-solid, result — a clearance
offset that fit in v1 still fits. `round` is unchanged at every angle, inward offsets are
unchanged, and shapes whose corners are all ≥90° (rectangles, hexagons, rounded-rects, slots)
are unchanged. A random-polygon sweep put the >1%-divergent share at 1.6% overall, every one
of them `sharp` or `chamfer` at positive delta.

## Why not an existing CAD language

Considered and rejected as the part format (2026-07; revisit if the landscape shifts):

- **CadQuery** — largest corpus after OpenSCAD, but its workplane-stack + string-selector
  model is B-rep-native and cannot be implemented on the mesh backend; Python besides.
- **KCL (Zoo)** — designed for LLM generation, but young, sketch-plane-shaped, and tied
  to one vendor's engine; adopting it costs the dual-backend seam.
- **replicad** — already the OCCT backend; part of partforge's value is papering over
  its consuming-transform semantics. Matching downward would re-expose them.
- **OpenSCAD** — closest semantic cousin (Manifold is its modern engine) and the largest
  LLM prior; unadoptable as syntax (own language, no fillets/STEP), so we align
  *vocabulary* instead.

The recurring constraint: every op here is implementable on **both** a mesh-CSG kernel
and a B-rep kernel (see `docs/geometry-backend-strategy.md` for why that dual-backend
property is worth protecting — OCCT booleans are ~75–1400× slower). Generation *safety*
comes not from a restricted DSL but from the verify loop (`measure`/`verify` gates:
`bbox`, `volume`, `holes`, `watertight`, overlaps and, under an FDM profile,
`bedContactPct` — plus `minWall` and `overhangArea` *warnings*, which report but never
fail) — a generator gets machine-checkable
pass/fail feedback per part, which a syntax could never provide.

## Conformance checklist for a new backend or host

1. Implement `KERNEL_OPS` + `SOLID_OPS` (stub `OCCT_ONLY_OPS`/`toSTEP` with
   `KernelCapabilityError` if core class); route through `finishKernel()`/`addSugar()`
   if building in-repo to inherit validation, sugar, and stubs.
2. Pass `test/kernel-contract.test.js` (op-list parity) — add an equivalent for an
   out-of-repo host.
3. Honor the global semantics above (units, Z-up, CCW, value semantics, determinism).
4. Run **every part in `src/parts/`** through `npx partforge measure` unmodified — the
   directory, not this prose, is the acceptance suite (today that includes
   `faceted-vase.js`, the `loft` exerciser, and — B-rep class — `filleted-box.js`).
   Caveat: a part with no `verify` block (`filleted-box.js` today) exercises only the
   default measure gates, so B-rep implementers should also render it and export STEP
   rather than trust the exit code alone.
