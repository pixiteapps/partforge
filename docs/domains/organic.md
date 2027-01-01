# Organic: signed-distance and subdivision bodies

Use this domain for smooth organic bodies: a hand, a paw, a creature, a blobby or
sculpted form. You describe the body as a tree of shapes (spheres, capsules,
ellipsoids, …) on named frames, joined by smooth blends, and `k.implicit` meshes the
tree into one watertight solid. Joints stay smooth because the blend is part of the
shape, not a fillet applied later. A tree can also hold a solid you already built, as a
`solid` leaf. Then a blend, an offset or a texture works on that solid too.

The domain has a second way to build a smooth body: box-model a coarse cage of quads
with `k.cage` and smooth it into a solid with `k.subdiv`. See "A controlled surface:
the subdivision cage" near the end of this guide for that, and for when to use which.

When the build works out every point of the surface itself, `k.mesh` takes the finished
surface. See "A surface you compute: `k.mesh`".

```js
import { validateImplicit, ImplicitSpecError, ImplicitSizeError, IMPLICIT_NODE_KINDS, IMPLICIT_DETAIL_KINDS, cage, gooRandom, gooStrand, gooSheet, gooDrip, goo, onSurface, gooPuddle, gooWeb, gooSection } from "partforge/organic";
```

The ops themselves stay on the kernel: **`k.implicit(spec)`** builds the solid and
**`k.implicitFrames(spec)`** reports where the spec's frames and labelled shapes end up.
You need no import for them. `partforge/organic` holds the checks and the vocabulary:

| export | what it is |
| --- | --- |
| `validateImplicit(spec, { imageNames? })` | Checks a spec without a kernel. Returns nothing when the spec is valid; otherwise throws one `ImplicitSpecError` that lists every issue with its path. Pass `imageNames` (a `Set` of the part's declared image names) to also check the image names that `texture` detail uses. |
| `ImplicitSpecError` | A spec the grammar refused. `code: "IMPLICIT_SPEC"`, `issues: string[]`, and a message that starts `implicit: `. |
| `ImplicitSizeError` | A spec too large to mesh at its grid. `code: "IMPLICIT_SIZE"`, message starts `implicit: `. |
| `IMPLICIT_NODE_KINDS` | Every node `kind` the tree accepts (a frozen array). |
| `IMPLICIT_DETAIL_KINDS` | Every `kind` the `detail` list accepts (a frozen array). |
| `cage(options)` | The cage builder `k.cage` calls: same options, same cage. For code that has no kernel, such as `derive`. See "Drag handles on a cage". |

`partforge/organic` is worker-safe and light: it loads the grammar only, not the mesher.

The domain has reference parts. `src/parts/organic-hand.js` is a posable hand built
with `k.implicit`: five digits on frame chains, a `contact` root, attachments and crease
detail (its builders are also the fixture in `test/fixtures/implicit-trees.js`).
`src/parts/organic-whale.js` is a whale built from one subdivision cage.
`src/parts/skin-hand.js` is a posable hand on a cage, with folds, creases and nails drawn on
its surface. `src/parts/slime-stand.js` is a controller stand made of stretched goo, built with the
goo helpers (see "Goo"). The worked
examples in "Worked example: a two-toe paw" and "Worked example: a wall hook" are
complete and tested, and so is the whale in "Worked example: a whale".

## When to use it, and when not

Use `k.implicit` for forms with no dominant flats and no exact mating dimensions:
bodies, limbs, handles that grow out of a surface, sculpted reliefs.

Do **not** use it for prismatic or mechanical parts. A bracket, a box, a gear or a
threaded boss is better built with the ordinary ops (`k.box`, `k.cylinder`, booleans,
`fillet`). Those are exact, export to STEP, and build faster. A tree of only boxes,
cylinders, half-spaces and `solid` leaves with no blending is ordinary CSG in disguise.

For one continuous skin whose outline you want to control exactly (a whale, a fish, a
hull), a subdivision cage is often the better tool; see "When a cage, and when an
implicit tree".

When an organic body needs a flat, a hole or a mating face, build the body with
`k.implicit` and then apply ordinary booleans to the solid it returns. `k.implicit`
returns an ordinary `Solid`: transforms, booleans, `measure`, `verify`, STL and 3MF
export all work on it.

To round, grow, shrink or texture a solid you already have, put it in a tree as a
`solid` leaf. The solid can be an ordinary solid, a `k.subdiv` body or an import. See
"Solids in a tree".

## Backend: Manifold only

`k.implicit`, `k.subdiv` and `k.mesh` are mesh-native. They build on the Manifold backend only.
For `k.implicit`, the OCCT backend throws:

```text
implicit: OCCT cannot build k.implicit (it is mesh-native) — this part reached OCCT because meta.backend pins it there, because a fillet or chamfer in the part needs OCCT (a function selector, or an edge the mesh backend cannot blend — the CLI, STL and 3MF build the whole part on one backend), or because the geometry-free probe did not see the k.implicit call (one made only after reading a geometry query); set `meta.backend: "manifold"`, give that fillet or chamfer an object selector or a shape the mesh backend can blend, and make the k.implicit call unconditional
```

- Set **`meta.backend: "manifold"`** on a part with implicit bodies. STL, 3MF and the
  CLI build the whole part on one backend, and without the pin a `shell` (an OCCT-only
  op) in any sub-part would send the implicit sub-part to OCCT too.
- **Keep every `fillet` and `chamfer` in the part mesh-buildable**, in the ordinary
  sub-parts too. The preview builds each sub-part on its own backend, but `measure`,
  `verify`, STL and 3MF build the whole part on one, so a fillet that falls back to
  OCCT takes the implicit sub-part with it and the build fails. Use the object selectors
  (`{ dir }`, `{ inPlane, at }`, `{ near }`), never a function selector (lint:
  `implicit-needs-manifold`). A fillet can also fall back at build time, on an edge the
  mesh backend cannot blend (mixed convexity, a bend tighter than the radius); lint
  cannot see that, and `partforge measure` then names the fillet that stopped the
  Manifold build. Change its radius or edges, or `chamfer` instead.
- **STEP export writes a hybrid file.** The ordinary sub-parts are exact B-rep solids,
  as always, and a `k.subdiv` sub-part is exact too (see the last rule below). Each
  sub-part whose build calls `k.implicit` is meshed on Manifold at the print grid
  (`resolution`) in its export pose and written as a tessellated solid (AP242's
  `TESSELLATED_SOLID`), with its name and colour, so the file carries a closed mesh body
  beside the exact ones. A sub-part that calls `k.implicit` anywhere is one mesh body,
  including any ordinary ops in it. The pin does not change this split. Expect about 40
  bytes per triangle: the reference hand (`src/parts/organic-hand.js`, ~590k triangles at
  its print grid) adds about 22 MB. A sub-part that calls both `k.implicit` and `shell`
  cannot export; use an `onion` node for a hollow organic body.
- A kernel with no implicit engine at all (a host's own kernel) throws
  `implicit: this kernel has no implicit engine — build the part on the Manifold backend`.
- `k.implicitFrames` meshes nothing, so it works on both backends.
- **`k.subdiv` follows every rule above.** OCCT throws the same message with `k.subdiv`
  in place of `k.implicit`; it starts
  `subdiv: OCCT cannot build k.subdiv (it is mesh-native)`. Pin the part to Manifold and
  keep its fillets and chamfers mesh-buildable. A kernel with no subdivision engine throws
  `subdiv: this kernel has no subdivision engine — build the part on the Manifold backend`.
  `k.cage` is plain data, so it works on both backends.
- **A STEP export writes a `k.subdiv` body as an exact solid**, unless its build reads
  `k.data`, which makes it a mesh body (the authoring guide, "Numeric data"). A sub-part whose build
  calls `k.subdiv` and not `k.implicit` is built on OCCT while the file is written: the
  limit surface becomes bicubic B-spline faces sewn into one solid, within 0.05 mm of
  the true surface and 1° of tangent break across each patch edge that is not a crease.
  Creased cages are exact: a crease is a sharp edge of the solid. The patches at points
  where three, or five or more, faces meet are fitted: tangent-smooth within 1°, not
  curvature-continuous. The cuts, unions and
  fillets after `k.subdiv` are ordinary OCCT ops on that solid. Outside a STEP file
  nothing changes: the preview, STL and 3MF use the Manifold mesh.
  - **Fallback.** When the exact build throws, the result is not a valid closed solid, or
    its volume differs from the Manifold mesh by more than 0.5% or the mesh's area ×
    0.05 mm (whichever is more), that sub-part is written as its mesh, a tessellated
    solid, as an implicit one is. The export resolves a note
    `{ part, kind: "tessellated", message }`: the sub-part's label, then
    `was written as a mesh:` and the reason. A fillet, chamfer or shell that OCCT skips
    on the exact solid (the reason is its `feature skipped` warning) also makes that
    sub-part fall back, since the exact solid would lack it.
  - **Tolerance note.** When the surface is written exactly but misses 0.05 mm or 1°,
    the file keeps the exact solid and the export resolves a note of kind `"tolerance"`,
    one per distinct message in each sub-part:
    `<label>: the exact surface is within <n> mm and <n>° of smooth, not the 0.05 mm and 1° a STEP file asks for — <remedy>`.
    The remedy follows the cause: `split the cage into more faces (more segs, or more steps on an extrude)`
    when the distance or (on a cage with no creases) the tangent break is missed;
    `move the crease off points where three, or five or more, faces meet` for a tangent
    miss on a creased cage; `use fewer, larger cage faces` when refinement was stopped by
    its memory or patch limit. The one known case is a crease that runs through or ends
    at a point where five faces meet: more cage faces do not remove it there.
  - **Large cages.** A cage of more than 732 faces is refined round its irregular points
    to at most level 4 (level 5 for smaller cages), which bounds the export's memory.
  - A sub-part that calls both `k.subdiv` and `k.implicit` is one mesh body, as above. So is
    one whose `k.subdiv` has strokes, with a `tessellated` note.
  - Export STL or 3MF for printing.

## The spec

`k.implicit({ frames?, root, detail?, resolution?, preview? })`. An unknown key is an
error.

| option | meaning |
| --- | --- |
| `frames` | Named coordinate frames: `{ name: { parent?, at?, rotate? } }`. See "Frames". |
| `root` | Required. The node tree. See "Node reference". |
| `detail` | Surface detail applied after meshing, finer than the grid. See "Surface detail". |
| `resolution` | The print/export grid edge in mm. Default `0.6`. Must be a number `≥ 0.05`. |
| `preview` | The preview grid edge in mm. Must be a number `≥ 0.05`. Omit it and the engine picks one (see "Resolution, preview and cost"). |

Distances are in mm and negative inside a shape.

## Frames

A frame is `{ parent?, at?, rotate? }`:

- `parent` names another frame. The frame then sits in its parent. Without `parent` it
  sits in part coordinates.
- `at` is the frame's origin, `[x, y, z]`, in the parent frame.
- `rotate` is one step `{ axis, deg }` or an array of steps. `axis` is `"x"`, `"y"`,
  `"z"` or a non-zero `[x, y, z]`. Each step turns by the right-hand rule.

A frame's transform is `parent · translate(at) · R1 · R2 · …`. Each rotate step turns
about the frame's **own current axes**, in the order you list them. The order matters:

```js
const turned = (rotate) => k.implicitFrames({ frames: { f: { rotate } }, root: { kind: "sphere", r: 1 } }).report().frames.f.y;
turned([{ axis: "z", deg: 90 }, { axis: "x", deg: 90 }]);   // [0, 0, 1]
turned([{ axis: "x", deg: 90 }, { axis: "z", deg: 90 }]);   // [-1, 0, 0]
```

In the first, the turn about z takes the frame's y to −X, and the turn about the frame's
new x axis (world +Y) then takes it to +Z. Each rotation also turns every frame further
down the chain, so a mistake near the root moves everything after it. Check the result
with `k.implicitFrames` (see "Reporting frames") rather than working it out by hand.

An unknown parent and a cycle (`frame "a" is its own ancestor`) are spec errors.

## Node reference

Every node is a plain object `{ kind, …fields }`. Every node also accepts three common
fields:

- **`frame`**: the name of a frame. The node is placed in that frame, wherever it sits
  in the tree: `frame` does not compose with the parent node's placement.
- **`at`**: an offset `[x, y, z]`, in the node's frame (or in its parent's space when it
  has no `frame`).
- **`label`**: a name. `k.implicitFrames` reports a box for each label, and a `contact`
  node's attachments name its children by label.

An unknown field is an error. "axis" fields take `"x"`, `"y"`, `"z"` or a non-zero
`[x, y, z]`.

| kind | required | optional | meaning |
| --- | --- | --- | --- |
| `sphere` | `r` | | A sphere of radius `r`, centred on the node's origin. |
| `ellipsoid` | `r` | | Radii `[rx, ry, rz]`, each > 0. Its field is a scaled sphere, not an exact distance. |
| `capsule` | `b`, `r` | `a`, `thickness`, `across` | A capsule from `a` (default `[0, 0, 0]`) to `b`. `r` is one radius, or `[r at a, r at b]` for a taper. With `thickness` and `across` it is flat: a fin, a fluke, an ear. See "Smooth tubes and flat capsules". |
| `triangle` | `a`, `b`, `c`, `r` | | Every point within `r` of the triangle `a` `b` `c`. |
| `box` | `size` | `round` | A box of full widths `[x, y, z]`, centred. `round` (≥ 0) rounds its edges; at most half the smallest size. |
| `cylinder` | `h`, `r` | `round`, `axis` | Height `h` (centred) and radius `r`, along `axis` (default `"z"`). `round` is at most `min(r, h/2)`. |
| `torus` | `R`, `r` | `axis` | A ring of radius `R` about `axis` (default `"z"`), tube radius `r`. |
| `tube` | `points`, `r` | `smooth` | Capsules through at least two `[x, y, z]` points. `r` is one radius, or one radius per point. `smooth: true` curves the path through the points. See "Smooth tubes and flat capsules". |
| `halfspace` | `normal` | `offset` | Everything on the far side of the plane `normal · p = offset` from `normal` (default `offset` 0). With `normal: "z", offset: 1`, everything below z = 1. Unbounded: use it only inside an `intersect` or `subtract`. |
| `union` | `children` | `k`, `damped` | All children. `k` is the blend width in mm (default 0, a sharp union). `damped: true` (with `k` > 0) uses the smooth many-way blend: many overlapping children melt without swelling (`n` of them move the surface by at most `c · (1 − 1/√n)`, `c = (2 + √2)/4 · k`: `k/4` for two, never more than `c`) and no crease forms where three meet. |
| `intersect` | `children` | `k`, `damped` | Where all children overlap, blended by `k`. `damped` as on `union`. |
| `subtract` | `children` | `k`, `damped` | The first child minus the rest, blended by `k`. `damped` as on `union`. |
| `contact` | `children` | `gap`, `bulge`, `attach` | Children that press together instead of blending. Must be the root. See "Blends and contact". |
| `mirror` | `child` | `plane` | The child plus its reflection across `plane`: `"yz"` (the default, x → −x), `"xz"` or `"xy"`. |
| `offset` | `child`, `d` | | The child's surface moved by `d` mm: out for `d > 0`, in for `d < 0`. Exact over a `solid`, a sphere, a capsule, a `triangle` or a box; a bound over a blend, an ellipsoid or a warp. |
| `onion` | `child`, `t` | | A shell `2·t` thick, centred on the child's surface. |
| `displace` | `child`, `amount`, `by` | | Moves the surface out by `amount × by`, where `by` is `{ expr, uniforms?, textures? }` (see "Formulas") and its value is clamped to −1…1. `amount` is the most it can move, in mm. |
| `twist` | `child`, `degPerMm` | `axis` | Turns the child about `axis` (default `"z"`) by `degPerMm` degrees per mm along it. |
| `bend` | `child`, `radius` | `axis`, `toward` | Bends the child's length (along `axis`, default `"z"`) into an arc of `radius` that curves toward `toward`. `radius` must exceed the child's extent toward the bend, and the child must not wrap past half a turn. |
| `taper` | `child`, `from`, `to` | `axis` | Scales the child's cross-section along `axis` (default `"z"`): `from: [position, scale]` to `to: [position, scale]`, linear between, held beyond. Scales must be > 0 and the positions must differ. |
| `repeat` | `child` | `linear`, `polar` | Copies of the child. Exactly one of `linear: { step: [x, y, z], count }` (copy i at `i × step`) or `polar: { count, axis? }` (equal turns about `axis`, default `"z"`). `count` is 1 to 256. |
| `expr` | `sdf`, `box` | `uniforms`, `textures`, `lipschitz` | A distance formula. See "Formulas". |
| `solid` | `solid` | | A solid you already built: an ordinary solid, a `k.subdiv` body, an import, or another `k.implicit` result. Its distance is exact. It is read once, at the call. The whole result is one mesh at the grid. The solid's sharp edges and corners are kept. See "Solids in a tree". |

`round` (`{ child, r }`) is an older name for `offset` with `d = r`. It still builds.

A tree is checked as a whole: every issue is listed, with its path, in one error.

### Smooth tubes and flat capsules

A plain `tube` is straight capsules joined end to end. Where it bends, the inside of the
bend has a crease, and a blend with a neighbouring shape carries that crease onto the
surface as a hard line. **`smooth: true`** removes it. The path becomes a curve through
the points (a tail, a neck, a tentacle, a handle), the radius changes evenly from point
to point, and the tube keeps the radii you gave. Use it for any tube with three or more
points that is part of a blended body. Leave it off for a tube that should keep its
corners.

A smooth tube up to 50 times as long as its radius keeps that radius to within 1%, and up
to 100 times to within 5%. A longer one is cut into longer pieces and ripples by up to an
eighth of its radius. Build a very long thin tube as two or three tubes. A path that runs
back over itself keeps the same radius where it overlaps; it does not swell.

A plain `capsule` is round in section. A fin, a fluke, an ear or a petal is flat. Give
the capsule **`thickness`** (mm) and **`across`** (an axis) and it is flat:

- `r` is then the radius of the outline's round end, so the blade is `2 × r` wide at that
  end, measured along `across`. `[r at a, r at b]` tapers the outline, as for a round
  capsule. When the two ends are close together, the larger end's round reaches past the
  smaller end and the blade is wider there than `2 × r`.
- `thickness` is the full thickness, the same from `a` to `b`. The rim is a full round.
  It is at most twice the smaller radius.
- `across` is the direction the width runs in. The part of it along the capsule is
  ignored, so it must not point from `a` to `b`, or within a millionth of that direction. The flat faces look along the third
  direction, square to both.

The ends must be farther apart than their radii differ. The distance is exact, so a flat
capsule blends and offsets like a sphere or a box.

```js
const flipper = k.implicit({ preview: 0.5, root: { kind: "union", k: 3, children: [
  { kind: "tube", points: [[0, 0, 0], [12, 0, 3], [18, 0, 12], [17, 0, 22]], r: [6, 5, 3.5, 2.5], smooth: true },
  { kind: "capsule", a: [17, 0, 22], b: [13, 10, 25], r: [5, 2.5], thickness: 3, across: "x" },
  { kind: "capsule", a: [17, 0, 22], b: [13, -10, 25], r: [5, 2.5], thickness: 3, across: "x" },
] } });
```

### Blends and contact

A **blend** (`k` on `union`, `intersect`, `subtract`) is the quadratic smooth minimum
(maximum for `intersect`). `k` is the width of the blend in mm. Surfaces closer than `k`
reach toward each other and fuse. Between two children a blend moves a surface by at
most `k/4`. Use a blend where one piece grows out of another: a finger out of a palm, a
handle out of a mug. Keep `k` smaller than the pieces it joins, or the joint turns into a
blob.

The `k/4` bound holds for two children only. Where `n` children overlap at one point, a
plain blend can move the surface by `(n − 1) · k/4`: a wide blend over many pieces swells,
and its grid grows with it. A plain blend also leaves a crease where two children tie and a
third is within `k`: the surface is continuous there, but its normal jumps.

Set **`damped: true`** on the node for the smooth many-way blend (the partition blend,
since 0.230). The union is the value `f` that solves `Σ max(0, 1 − (vᵢ − f)/c)² = 1`, with
`c = (2 + √2)/4 · k` (0.854k); an intersect or subtract is its mirror. It has these
properties:

- No crease: its normal turns smoothly where two or three children tie.
- `n` tied children move the surface by `c · (1 − 1/√n)`: `k/4` for two, 0.361k for three,
  0.472k for five, and never more than `c`.
- A child `c` or more beyond the nearest one has no effect, so a damped blend reaches a
  little less far than a plain one (0.854k, not `k`).
- With two children it is close to the plain blend, not the same: the surfaces differ by
  up to 0.011k (0.07 mm at `k` 6).
- Before 0.230, `damped` was a different rule (`m − k/4 · sqrt(Σ hᵢ⁴)`, which moved `n`
  children by `sqrt(n − 1) · k/4` and creased like the plain blend). A damped spec built
  before 0.230 changes shape slightly when rebuilt.

- Use a plain blend for a joint between two pieces, or a few that do not overlap at one
  point.
- Use `damped` where many pieces melt together: strands, drips and lobes in one goo body,
  a cluster of spheres; and wherever three or more pieces meet in one blend and the joint
  must shade smoothly.

```js
validateImplicit({ root: { kind: "union", k: 6, damped: true, children: [{ kind: "sphere", r: 5 }, { kind: "sphere", r: 5, at: [8, 0, 0] }] } });   // undefined
```

A **`contact`** node is for pieces that press together without growing into each other.
It keeps its children apart until they actually overlap, and then shows the overlap as
a flat pad with a crisp crease:

- `gap` (mm, default 0) is the clearance kept between children. `0` fuses touching
  children into one solid at the pad. Above `0` they stay apart, so they print as
  separate pieces.
- `bulge` (mm, default 1) swells the skin around a contact, scaled by how deep the
  children press. `0` turns it off.
- `attach` is a list of `{ a, b, near, radius, k, band? }`: two children (`a` and `b`,
  by `label`) that are joined, not just touching, near the frame `near`. Within `radius`
  of that frame's origin they blend with width `k`, like a `union`. The blend fades out
  over `band` (default `radius / 2`). Beyond that they follow the contact rules.

A contact node must be the **root** of its spec, its children's labels must be unique,
it needs at least 2 children and takes at most 127. To combine a contact group with
other shapes, add them as children, or build them as separate `k.implicit` calls and
join the solids with ordinary booleans.

### Solids in a tree

A `solid` leaf puts a solid you already built into the tree. Use it to blend two
ordinary solids, to join a cage body to other pieces with a smooth blend, to grow or
shrink a solid, or to texture one.

- The leaf's distance is exact. It is the distance to the solid's mesh.
- The leaf reads the solid as it is when you call `k.implicit`. For example, a cage you
  edit after `k.subdiv` does not change a solid already built from it.
- The whole result is one mesh at the grid. The sharp edges and corners of an ordinary
  solid are kept. Its flat faces are remeshed at the grid, and its curved faces follow
  the grid, not the solid's own facets. A round smaller than about a tenth of the grid
  edge is drawn sharp. Use a grid fine enough for the rounds you care about.
- `frame` and `at` place the solid as they place any node.
- A solid whose mesh folds back on itself so badly that its inside cannot be told from
  its outside usually builds, with a warning that names a point on the fold. Examples are
  some damaged STL files and a few rim or taper triangles of a `k.implicit` result. If
  the build fails, it is refused with that point: repair the mesh there in a mesh tool
  first.

A rounded join between two ordinary solids. A sharp `union` of the same two solids has
a square corner where the boss meets the plate. The blend fills that corner:

```js
const plate = k.box({ min: [-15, -10, 0], max: [15, 10, 4] });
const boss = k.cylinder({ r: 4, h: 12 }).at([0, 0, 4]);
const rounded = k.implicit({ preview: 1, root: { kind: "union", k: 4, children: [{ kind: "solid", solid: plate }, { kind: "solid", solid: boss }] } });
rounded.volume() > plate.union(boss).volume();   // true
```

**A boss on a curved wall.** Where a boss meets a tube, the seam is a curve in 3D, not a
straight line or a circle. The blend needs no edge to select. It fills the joint all the
way round and leaves the boss's top where it was:

```js
const pipe = k.cylinder({ r: 12, h: 40, center: true }).rotateY(90);
const stem = k.cylinder({ r: 4, h: 18 });
const sprouted = k.implicit({ preview: 1, root: { kind: "union", k: 3, children: [{ kind: "solid", solid: pipe }, { kind: "solid", solid: stem }] } });
sprouted.volume() > pipe.union(stem).volume();   // true
sprouted.boundingBox().max[2];   // 18
```

A mesh `fillet` can also round this seam, from a point that lies on it
(`edges: { near: [4, 0, 12] }` here). The blend needs no such point. For a complete part, with
holes cut after meshing, see "Worked example: a wall hook".

**Offsets and shells of any solid.** An `offset` over a `solid` leaf moves its surface
by `d`: out for `d > 0`, in for `d < 0`. To make a skin, cut the inward offset from the
solid:

```js
const bracket = k.box({ size: [20, 20, 10] }).union(k.cylinder({ r: 5, h: 10 }).at([0, 0, 5]));
const grown = k.implicit({ preview: 1, root: { kind: "offset", d: 1, child: { kind: "solid", solid: bracket } } });
grown.boundingBox().max.map(Math.round);   // [11, 11, 16]
const skin = bracket.cut(k.implicit({ preview: 1, root: { kind: "offset", d: -2, child: { kind: "solid", solid: bracket } } }));
skin.volume() < bracket.volume();   // true
```

The offset is much faster than `Solid.offset` on a large mesh (see "Resolution, preview
and cost"). An outward offset rounds every convex edge with radius `d`. An inward offset
keeps the solid's convex edges sharp.

**A texture on a plain solid.** A `displace` over a `solid` leaf moves the solid's
surface by a formula. This knurls a cylinder: the first lines make 16 ridges around the
axis, and the turn with `p.z` makes them helical. `max` of two opposite turns crosses
them. The two flat ends get the texture too; cut them flat after meshing if they must be
plain:

```js
const knob = k.cylinder({ r: 6, h: 12 });
const knurled = k.implicit({ preview: 0.5, root: { kind: "displace", amount: 0.4, child: { kind: "solid", solid: knob }, by: { expr: "vec2 z = normalize(p.xy); for (int i = 0; i < 4; i++) { z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y); } float c = cos(p.z * 1.3); float s = sin(p.z * 1.3); return max(z.x * c - z.y * s, z.x * c + z.y * s);" } } });
Math.round(10 * knurled.boundingBox().max[0]) / 10;   // 6.4
```

To join a cage body to other pieces with a blend, see "When a cage, and when an implicit
tree".

### Formulas (`expr`)

An `expr` node gives the distance as a formula in a small GLSL subset. `sdf` is the
source. The point is `p` (a `vec3`, in the node's frame). The formula must end with one
`return` of a float, negative inside.

- Types `float`, `vec2`, `vec3`. Declare with `float a = …;`; assign with `a = …;` or
  `a += …;`. Constructors `float()`, `vec2()`, `vec3()`.
- Arithmetic, comparisons, `&&`, `||`, `!`, the ternary `c ? a : b`, and swizzles of up
  to three components (`p.xy`, `p.zx`, `.rgb`).
- Functions: `abs`, `floor`, `fract`, `sqrt`, `sin`, `cos` (per component), `min`,
  `max`, `mod`, `step`, `clamp`, `mix`, `smoothstep`, `smin(a, b, k)`, `smax(a, b, k)`,
  `length`, `dot`, `normalize`, `cross`, and `texture(name, uv)`.
- `for (int i = A; i < B; i++) { … }` with integer literals, at most 16 iterations.
  No other loops and no recursion.
- `uniforms`: named numbers, `{ name: number }`. Part params go in here.
- `textures`: named images, `{ name: { image: "<image name>" } }`. The image must be
  declared in the part's `images` field. `texture(name, uv)` samples it (bilinear, `uv`
  clamped to 0…1, grey value 0…1).
- `box`: `[[minX, minY, minZ], [maxX, maxY, maxZ]]`, the formula's bounds in its own
  frame. The shape must stay inside it. Where it reaches the box, it is clipped flat and
  the build warns.
- `lipschitz` (default 1): the most the value can change per mm. A true distance is 1.
  Set it higher for a formula that changes faster (a gyroid, a warped field); too low a
  value can open holes in the mesh.

The `by` of a `displace` node is the same formula language without `box` and
`lipschitz`. Formula errors name their line: `root.sdf: line 1: unknown function 'lenght'`.

## Surface detail

`detail` is a list of entries applied after meshing. The mesh is refined where an entry
applies, and each vertex moves along the surface normal by the summed heights (positive
is outward). Use detail for features finer than the grid: creases, pores, a texture.
For features at least as large as the grid, use a `displace` node instead, which is part
of the shape.

Every entry accepts four common fields:

- **`frame`** and **`at`**: the entry's origin and axes, as for nodes.
- **`radius`**: limits the entry to a ball around its origin. It fades out smoothly
  toward the rim. Without `radius`, the entry applies everywhere.
- **`side`**: an axis in the entry's frame. The entry applies only where the surface
  faces that way: none where the normal's dot product with `side` is 0.15 or less, all
  where it is 0.65 or more.

| kind | required | optional | meaning |
| --- | --- | --- | --- |
| `creases` | `amplitude`, `wavelength` | `axis` | Grooves `amplitude` mm deep, one every `wavelength` mm along `axis` (default `"z"`), running across it. |
| `noise` | `amplitude`, `wavelength` | | Smooth random bumps from −`amplitude` to +`amplitude`, about `wavelength` mm across. |
| `texture` | `image`, `amplitude`, `size` | `projection`, `axis` | An image's grey value (0…1) times `amplitude`. `size: [u, v]` is the area the image covers, in mm, centred on the origin. `projection`: `"planar"` (the default, onto the plane across `axis`), `"cylindrical"` (wrapped once around `axis`; `size[1]` runs along it) or `"triplanar"`. `axis` defaults to `"z"`. |
| `expr` | `height` | `uniforms`, `textures`, `wavelength` | A formula (the language above, `p` in the entry's frame) that returns the height in mm. `wavelength` sets how fine the mesh is refined; without it, to half the grid edge. |

On a `contact` root, detail fades to nothing within 1 mm of a crease or gap between
children, so it never closes a gap.

## Resolution, preview and cost

The engine samples the tree on a grid and meshes it. The grid edge is the cost:
halving it roughly quadruples the work, since the work follows the surface area in
cells.

- **Print and export** use `resolution` (default 0.6 mm).
- **Preview** uses `preview`. Without it, the engine picks the finest edge from
  0.5, 0.6, 0.75, 1, 1.25, 1.5, 2, 2.5 and 3 mm whose predicted cost fits a fixed
  budget. The prediction is a pure function of the tree, so every machine picks the
  same grid. A small shape gets a fine grid; the worked example's paw previews at
  0.5 mm, and the hand fixture at 1.5 mm.
- A result is cached on the spec and each image it reads, per tier. Editing
  `resolution` does not rebuild the preview, and the reverse.

Measured on an Apple M1 Max with `node scripts/bench-implicit.mjs --core on` (CPU
time), the hand fixture costs about 0.28 s in the engine at its 1.5 mm preview, about
0.9 s at 0.8 mm and about 2.2 s at 0.5 mm. Manifold's import of the mesh adds to that.

A `solid` leaf costs more than a plain shape. Measured with
`node scripts/bench-implicit.mjs --core on` (CPU time, 0.6 mm grid), the engine takes
about 0.47 s for a plate and boss join at preview and about 0.85 s at print. On a
preview kernel, a 2 mm inward offset of a body of 2,950 triangles takes about 0.46 s
end to end with `k.implicit`. `Solid.offset(-2)` on the same body takes about 9.3 s.

**Shading.** The viewer shades a `k.implicit` surface with the field's own normal at each
vertex, not with an average of the triangles around it. The average follows every thin
triangle of the grid mesh, so a tight blend (a strand meeting a puddle) shaded as a row of
ripples at the preview grid; the field's normal does not. The normal moves with the solid
through `translate`, `rotate`, `mirror` and `scale`, and through booleans. These keep the
averaged normal: a cut face, the vertices a boolean makes along its seam, a sharp edge or
corner of the field, a crease between contact pieces, and a surface with `detail` (the
detail moves each vertex off the field). An operation that gives the solid new surface ids
— `fillet` or `roundAll` on a `k.implicit` result — also falls back to the averaged normals
for the whole surface. Only the shading changes: the mesh, the feature lines, the exports
and `measure` are the same as before.

**Sharp edges and corners.** The mesh keeps the field's sharp edges and corners: a box
or cylinder in a tree, a `union` or `intersect` with `k: 0`, a flat cut, and the edges of
a `solid` leaf. A flat face is still meshed at the grid, and a curved face still follows
the grid. An edge rounded by less than about a tenth of the grid edge is drawn sharp.
Shapes made of smooth blends look almost unchanged, but the stage still costs time
(see below). A `k.implicit` result is shaded with a crease angle of 80°, so an edge
between about 25° and 80° is sharp in the mesh and in the export but can still look
smooth on screen.

- A corner gets a point on it where three faces meet and each pair of them meets at more
  than about 25°. In the cases measured, every such corner got its point: boxes 3 to 12
  grid cells wide at three grid offsets, a thin shell, a bent box and a box with a hole
  cut through it.
- A corner can still stay cut by a small facet. This is most likely where four or more
  faces meet. Of 36 pyramid tips with 4 or 6 faces at a 0.6 mm grid, 2 stayed cut, up to
  about 0.5 mm short of the tip. On a fine texture, such as a knurl, some corners where
  three faces meet stay cut too.
- Where two faces of a corner meet at less than about 25°, it is drawn as an edge, not a
  corner. The mesh still passes very close to it: within 0.02 mm on the hand's palm.
- No corner point is placed beside a curved sharp edge, such as a hole's rim, where only
  two faces meet. A box with a hole through it, a torus cut flat and a textured gyroid
  vase get none.
- Small notches can remain where a sharp edge fades into a blend.
- A smooth `union` of three or more children has real creases where a third child is
  within `k`. Those creases are drawn as straight lines.
- A texture finer than the grid (a `displace` or a knurl) is not sharpened where it is
  active. Neither is a real edge in that same region.
- A texture or formula whose creases the grid does resolve is sharpened, and that can
  more than double the part's build time. On a knurl at a 0.3 mm print grid, keeping the
  edges took 170% of the time of the meshing before it, with the native core.
- A part with a lattice or an `abs` formula whose creases the grid resolves can cost
  nearly as much as the meshing before it. A gyroid vase at a 1.2 mm preview grid took
  75% with the native core.
- Measured with the native core, it adds about 3% to the time of the meshing before it
  on the hand at its 1.5 mm preview, about 7% at 0.8 mm and 5% at 0.5 mm. It adds 11% on
  the plate and boss join at preview, 7% at print, 8% on the blob shrink, and 16% on a
  boss near a plate's edge or in a bracket's inside corner at 0.6 mm.
- Without the native core it adds about 5% on the hand and 13% to 25% on those solids.

**Thin features.** A feature thinner than two grid cells can break up or grow handles.
The build warns (see "Errors and warnings"). Thicken the feature, or build it as its own
`k.implicit` with a finer grid and join it to the body with an ordinary `union`. The hand
fixture's nails are built that way (`nailSpecs`, `resolution: 0.25, preview: 0.35`).

**Limits.** A grid over the shape's bounds with more than 2·10¹⁰ cells, or a surface
that needs more than 24,000,000 samples, throws `ImplicitSizeError`. An image used by a
formula or by detail can be at most 2048 px per side, and 16,777,216 texels in total per
part.

**Posing rebuilds.** Moving a frame changes the shape, so a pose param rebuilds the body.
A whole body moved rigidly by a `views` placement does not.

### Dragging a pose

This section is about `k.implicit` bodies. A `k.subdiv` body's drag is under "The
surface: `k.subdiv`".

While you drag a slider, the app does not rebuild the body on every move. It bends the
last exact mesh instead, at display rate, and rebuilds exactly when you let go or pause.
A handle drag in Pose mode bends it the same way (pose the body's frames with limbs and
declare `handles`, as the reference hand does; see `docs/domains/kinematics.md`, "Organic
bodies"). A handle drag builds nothing until you let go, and the bent mesh is not faded as a
rebuilding part is.

**What bends.** A slider bends the mesh only when it changes nothing but `frames` of a
`k.implicit`, or of a `k.union` of them, and the result is in its canonical place (not
moved, rotated, mirrored or cut after the build). The build must also be one the
framework can trust without running it: the same shapes, fonts, images and vector
sources on both sides, and a plain operand (a `k.box` in the union) unchanged.

**What does not.** A `setParams` call, an animation, a posed or moved result, and any
change to a shape (a radius, a node, the detail, an image) rebuild as before.

**A `solid` leaf during a drag.** A `solid` leaf with its own `frame` moves with that
frame. A `solid` leaf without a `frame` follows the nearest posed piece until the exact
build lands. To keep a static solid in place during a drag, give it its own frame that
the pose does not move. Away from a blend with a posed piece, its vertices then follow
only that frame.

**How.** Each vertex of a preview mesh remembers which frame or frames it follows. A
move blends the frames' rigid motions per vertex, so a finger follows its joints and the
palm stays put. The bent mesh is approximate: the exact build starts after a 150 ms
pause with no move, or at once on release, and replaces it when it lands. While the mesh
is bent its edge lines are hidden. They return with the exact mesh. A render or capture
during a drag draws the last exact mesh, at the pose it was built at, never the bent one;
if that build fails, the last exact mesh comes back.

**Two-stage union.** A union of `k.implicit` bodies (the hand and its nails) posts its
pieces joined together as soon as they are built, then the real union. The first mesh has
overlaps but looks right. It skips the stage during a drag, on its release, or in an animation, and a failed
build puts the previous exact mesh back.

The View style thumbnails, picking and sketch anchors, and the cutaway cap read the bent
mesh during a drag. That is accepted: they are display only.

Measured on an Apple M1 Max, native core on, the hand part at its 1.5 mm preview
(`npm run bench:pose-drag`, CPU time):

| Step | Time |
| --- | --- |
| Bend the mesh (297,192 corners), every finger's curl up 0.01 | 5.2 ms |
| Bind a build's vertices (the body, 38,936 vertices) | 16.2 ms |
| Exact rebuild, one finger (`indexCurl` up 0.02), cold / warm | 768 / 725 ms |
| Exact rebuild, every finger (each curl up 0.02), cold / warm | 808 / 753 ms |
| First mesh (the pieces), cold / warm | 568 / 552 ms |
| Real union mesh, cold / warm | 768 / 728 ms |

The warm rebuild reuses the preview sample cache: 85% of the one-finger leaves hit and
59% of the all-finger leaves. A palm block's program includes the bulge regions of every
finger, so a flex misses the palm's blocks and the saving is small once the nails, the
union and the mesh import are added. Cold and warm meshes are identical.

## Reporting frames: `k.implicitFrames`

`k.implicitFrames(spec)` returns a **frame set**: where the spec's named frames and
labelled nodes are. It validates the spec but meshes nothing. A frame set has the
Solid's transform methods (`translate`, `rotate(deg, center?, axis?)`, `mirror(plane)`,
`scale(factor, center?)`, `rotateX`, `rotateY`, `rotateZ`, `rotateAbout`, `along`,
`at`). Apply the same transforms to it that you apply to the solid, and it moves with
the solid. `report()` gives plain JSON:

- `frames`: each frame's `origin` and unit axes `x`, `y`, `z`, in part coordinates.
- `labels`: each label's box, `{ min, max, center, approximate: true }`. The box always
  contains the labelled piece but can be generous: it grows by a blend's or a contact's
  reach and by the summed `amplitude` of all `detail`, and a label at or under a
  `offset`, `onion`, `displace` or warp reports the outermost such node's box. Copies made by `mirror` and
  `repeat`, and duplicate labels, are in one box.
- `mirrored`: true after an odd number of `mirror` calls.

Every number is rounded to 0.001.

```js
const ball = { frames: { top: { at: [0, 0, 10] } }, root: { kind: "sphere", r: 5, frame: "top", label: "ball" } };
k.implicitFrames(ball).report();
// { frames: { top: { origin: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } },
//   labels: { ball: { min: [-5, -5, 5], max: [5, 5, 15], center: [0, 0, 10], approximate: true } }, mirrored: false }
k.implicitFrames(ball).rotateX(90).translate([0, 0, 2]).report().frames.top.origin;   // [0, -10, 2]
```

**In a probe.** Return a frame set from a `probes` entry, and `partforge measure`
writes its `report()` into the report (anywhere in the returned value). Use the same
placement function the build applies to the solid. This is how you check that a limb
reaches what it should, instead of guessing from the render (the error pattern
`implicit-limbs-miss-target` in `docs/ERROR-PATTERNS.md`). A probe that throws reports
`{ error }`.

Return the frame set itself and let `measure` call `report()`. Do not call `report()`
inside the probe: lint runs probes without geometry, where `k.implicitFrames` returns a
placeholder, so the call is the lint error `unknown-solid-op`. For exact surface numbers, read a slab probe (a solid intersected with a
thin box): label boxes are approximate.

## Checking a spec: `validateImplicit`

`validateImplicit(spec)` runs the structural checks without a kernel: every field, every
frame name, every `kind`, and the rules in the tables above. Use it in a unit test, or
when you build a spec in `derive`. It does **not** check what is found only when the
tree is compiled: formula source, the contact-must-be-root rule, an unbounded root, a
`bend` that is too tight, and (without `imageNames`) image names. `k.implicitFrames`
compiles the tree, so it checks all of those, still without meshing.

```js
const issuesOf = (spec) => { try { validateImplicit(spec); return []; } catch (e) { return e.issues; } };
validateImplicit(ball);   // undefined
issuesOf({ frames: { tip: { parent: "toe" } }, root: { kind: "union", k: -1, children: [{ kind: "sphere", r: 0 }, { kind: "capsule", b: [0, 9, 0], r: 2, frame: "toes" }] }, quality: "high" });
// ['frames.tip.parent: unknown frame "toe"', "root.children[0].r: must be a number > 0",
//  'root.children[1].frame: unknown frame "toes"', "root.k: must be a number ≥ 0", "quality: unknown option"]
```

The thrown error is an `ImplicitSpecError` whose message is `implicit: ` followed by the
same issues joined with `; `. `k.implicit` throws the same error for the same spec.

## Errors and warnings

`k.implicit` and `k.implicitFrames` throw an `ImplicitSpecError` for any spec issue
above. These are the errors found when the tree is compiled or meshed:

```text
implicit: root.children[1]: a contact group must be the top of its k.implicit (it is the root's job to split the surface into pieces) — make it the spec's root and add the other shapes as its children, or build them as separate k.implicit calls and join them with k.union
implicit: root: the shape is unbounded — intersect or subtract a `halfspace` from a bounded shape instead of using it alone
implicit: root.sdf: line 1: unknown function 'lenght'
implicit: root.radius: the child is too long to bend at radius 5 (it would wrap past half a turn)
implicit: detail[0].image: unknown image "skin" — declare it in the part's `images` field
implicit: the shape is empty at a 1 mm grid — nothing is inside it (check subtract order and sizes), or it is thinner than the grid
implicit: a 0.05 mm grid over this shape has 8.0e+12 cells (limit 2e+10) — raise `resolution`/`preview` or split the part
implicit: root.solid: the solid is empty
implicit: root.solid: the solid's mesh is not closed: 3 directed edges are not matched by its reverse (the mesh is open or inconsistently wound)
```

The grid error (`a 0.05 mm grid`) is an `ImplicitSizeError` (`code: "IMPLICIT_SIZE"`).
The empty-shape error is a plain `Error`. The others are `ImplicitSpecError`s. The last
two come from a `solid` leaf: a solid with no volume, and a mesh that is open or wound
inconsistently. A `solid` field that is not a solid is a structural issue, which
`validateImplicit` also finds: `root.solid: must be a solid (the result of a kernel op)`.

A build can also succeed with a warning in its build warnings (which `partforge
measure` and the app show):

```text
implicit: thinnest feature (1.60 mm) is under 2 grid cells at 1 mm — it may break up or grow handles; mesh it as its own k.implicit with a finer grid, or thicken it
```

The other warnings are a shape clipped flat at the edge of its sampling box (enlarge the
`box` of the `expr` it reaches past, or reduce blend widths and displacement), and a
contact search between two children that found too much overlap to resolve (those two
get no bulge).

Relevant entries in `docs/ERROR-PATTERNS.md`: `implicit-limbs-miss-target`, `implicit-thin-feature`, `implicit-blend-eats-child`, `implicit-lipschitz-low`, `implicit-solid-empty`, `implicit-solid-open`, `implicit-solid-not-a-solid`.

## What lint and verify check

The domain adds lint rules and no verify metrics. Lint runs every `k.implicit` and
`k.implicitFrames` spec that the build makes at the lint params, so it judges the
**default pose**. A pose a slider reaches but the defaults do not is not checked. Of
these rules, only `implicit-needs-manifold` applies to `k.mesh`, and it and
`subdiv-strokes-need-on` to `k.subdiv`. Lint does not mesh a cage, so the build finds a cage that
passes through itself (see "Validity") and a stroke that misses the body.

| Rule | Severity | Reports |
|---|---|---|
| `implicit-spec-invalid` | error | The engine's compiler rejects the spec: a bad node or field, a frame cycle, a formula error, a contact below the root, an attach naming a missing label, an undeclared image. The message is the build's own error. Image names are checked only against a static `images` object. |
| `implicit-needs-manifold` | error | `k.implicit`, `k.subdiv` or `k.mesh` (the message names which) in a part that builds on OCCT: `meta.backend: "occt"`, a `shell` that routes the part there, or a `fillet`/`chamfer` with a function selector in any sub-part (whatever the pin). |
| `subdiv-strokes-need-on` | warning | `k.subdiv` draws `detail` on a cage that `skin` posed, with no `on`. See "Drawing on the surface". |
| `implicit-thin-feature` | warning | The thinnest feature is under 2 cells of the preview grid (the spec's `preview`, or the automatic choice) or the print grid. |
| `implicit-blend-eats-child` | warning | A blend's `k`, or a contact `attach` entry's `k`, is wider than a child it joins: the child melts into a blob. Lint has no geometry for a `solid` leaf, so the rule does not check a solid leaf. It still checks the other children of that blend. A `damped` blend with two children warns like a plain one. A `damped` blend with three or more children warns only when a child is thinner than `k / 4`, and only for a child that two other children come within `k` of (by bounding box): a heuristic for many pieces melting together, not a bound (the true bound is `c · (1 − 1/√n)`, `c = 0.854 · k`). A thin child that meets only one other piece is a two-way joint and warns at `k`. |
| `implicit-lipschitz-low` | warning | An `expr` formula, sampled on 512 points of its `box`, changes faster per mm than its `lipschitz`. A spot check, not a proof. Formulas that read a texture are skipped. |
| `implicit-csg-in-disguise` | note | Only boxes, cylinders, halfspaces and `solid` leaves under sharp booleans: plain CAD that the standard ops build exactly. A blend (`k > 0`) or an `offset` clears it. |

- **Measure** shows the build's warnings (a thin feature, a clipped shape) under
  `warnings`, the same text the app shows.
- **Verify** reads the meshed solid like any other: `watertight`, `holes`, `bbox`,
  `volume`, the process's checks, `overlaps`. A rounded body on a flat bed has little
  bed contact and large overhangs; read the costs.

The reference part, `src/parts/organic-hand.js`, lints with no errors or warnings: a contact
hand with crease detail, its nails each their own fine-grid `k.implicit` (the fix
`implicit-thin-feature` suggests), and a probe that reports its frames. Each digit is a
`limb` posed in `derive`, its frames put into the spec, with one angles-mode handle per
digit, so you pose the hand by dragging a fingertip or a knuckle in Pose mode. The
other reference part, `src/parts/organic-whale.js`, also lints clean and passes `verify`.

## Gotchas

- **`frame` is absolute.** A node with `frame` sits in that frame wherever it is in the
  tree. To place a group of shapes together, give the group a frame (or give each child
  the same frame), not an `at` on a parent node that its framed children then ignore.
- **Rotate steps turn about the frame's own axes, in order.** Swap two steps and the
  limb points somewhere else. Report the frames to check.
- **A bent `tube` in a blend shows a line** on the inside of each bend. Give it
  `smooth: true`.
- **A blend wider than the pieces eats them.** Keep `k` below the smallest piece it
  joins. Use `contact` where pieces should press, not fuse.
- **`offset` with a positive `d` grows the shape** by `d`, and `onion` makes a shell `2·t` thick centred on the
  surface. Size the child for that.
- **A `solid` leaf is remeshed at the grid with the rest of the tree.** Its sharp edges
  and corners are kept, but its faces are new triangles at the grid. To keep the solid's
  own faces, build them after meshing with an ordinary boolean.
- **A probe returns the frame set, not its `report()`.** Calling `report()` in a probe
  fails lint.
- **Contact is root-only.** Put the other shapes inside it, or build them separately.
- **No exact STEP for an implicit body.** Pin `meta.backend: "manifold"`. A STEP export
  writes a `k.implicit` sub-part as a tessellated (mesh) solid. A `k.subdiv` sub-part is
  written as exact spline faces, the cuts and unions after it included, and falls back to
  its mesh, with a note, when the exact build fails (see "Backend: Manifold only"). Export
  STL or 3MF for printing.
- **Build flats and holes after meshing**, with ordinary booleans on the returned solid.
  Keep them more than `k` from a blended joint, because the blend fills in around the
  joint. See "Worked example: a wall hook".

## Worked example: a two-toe paw

A pad and two toes. Each toe is a capsule on its own frame, whose +Y runs along the toe.
`spread` fans the toes and `curl` bends them down. One `union` with a blend joins them,
and each toe gets a patch of crease detail on its top. A probe reports where the frames
end up.

```js
import { validateImplicit } from "partforge/organic";

// Pad and two toes; each toe frame's +Y runs along its toe.
const pawSpec = (p) => ({
  frames: {
    pad: { at: [0, 0, 8] },
    left: { parent: "pad", at: [-7, 10, 0], rotate: [{ axis: "z", deg: p.spread }, { axis: "x", deg: -p.curl }] },
    right: { parent: "pad", at: [7, 10, 0], rotate: [{ axis: "z", deg: -p.spread }, { axis: "x", deg: -p.curl }] },
    "left.tip": { parent: "left", at: [0, 18, 0] },
    "right.tip": { parent: "right", at: [0, 18, 0] },
  },
  root: { kind: "union", k: p.blend, children: [
    { kind: "ellipsoid", frame: "pad", r: [16, 14, 8], label: "pad" },
    { kind: "capsule", frame: "left", b: [0, 18, 0], r: [5, 4], label: "left" },
    { kind: "capsule", frame: "right", b: [0, 18, 0], r: [5, 4], label: "right" },
  ] },
  detail: ["left", "right"].map((toe) => ({
    kind: "creases", frame: toe, at: [0, 6, 4.6], radius: 4, amplitude: 0.3, wavelength: 1.2, axis: "y", side: [0, 0, 1],
  })),
  resolution: 0.6,
});

export default {
  meta: { title: "Paw", units: "mm", backend: "manifold" },
  parameters: [{ id: "pose", title: "Pose", advanced: [
    { key: "spread", label: "Spread", unit: "°", min: 0, max: 30, step: 1 },
    { key: "curl", label: "Curl", unit: "°", min: 0, max: 60, step: 1 },
    { key: "blend", label: "Blend", unit: "mm", min: 0, max: 8, step: 0.5 },
  ] }],
  defaults: { spread: 12, curl: 25, blend: 4 },
  parts: {
    paw: { label: "Paw", views: ["paw"], build: (k, p) => k.implicit(pawSpec(p)) },
  },
  views: { paw: { label: "Paw" } },
  probes: { frames: (k, p) => k.implicitFrames(pawSpec(p)) },
  verify: { expect: { paw: { watertight: true, holes: 0 } } },
};
```

The spec is valid, and its frames put the left toe's tip here:

```js
validateImplicit(pawSpec({ spread: 12, curl: 25, blend: 4 }));   // undefined
k.implicitFrames(pawSpec({ spread: 12, curl: 25, blend: 4 })).report().frames["left.tip"];
// { origin: [-10.392, 25.957, 0.393], x: [0.978, 0.208, 0], y: [-0.188, 0.887, -0.423], z: [-0.088, 0.413, 0.906] }
```

`partforge measure` on this part writes the frame set's report under `probes.frames`.
Its tip origins are `[-10.392, 25.957, 0.393]` for `left.tip` and
`[10.392, 25.957, 0.393]` for `right.tip`: the toes are mirror images. With `curl: 25` the toes dip below the pad: the solid's
lowest point is at z ≈ −3.6, under the pad's underside at z = 0. A printed paw needs
supports there, or a flat cut with an ordinary boolean.

The points to copy:

- **One spec function of the params**, used by both `build` and the probe, so the
  report always describes the solid that was built.
- **Frames carry the pose.** The toes are authored once, along +Y of their frames; the
  params only change the frames' rotate steps.
- **`meta.backend: "manifold"`** pins the part to the backend that can build it.

## Worked example: a wall hook

A flat plate with a round arm that curves up and ends in a ball. The plate stands in the
XZ plane with its back on the wall (y = 0). Both pieces are ordinary solids. One `union`
with a blend joins them as `solid` leaves, so the arm grows out of the plate with a
smooth fillet all round. The screw holes are cut after `k.implicit`, with ordinary
booleans, high on the plate and far from the joint.

```js
// The plate and the arm are ordinary solids; the blend joins them.
const hookSpec = (k, p) => {
  const plate = k.box({ min: [-20, 0, 0], max: [20, 5, 70] });
  // A quarter of a torus in the YZ plane: it leaves the plate along +Y and turns up.
  const arc = k.torus({ rMajor: p.reach, rMinor: 5 }).rotateY(90)
    .intersect(k.box({ min: [-10, 0, -p.reach - 10], max: [10, p.reach + 10, 0] }));
  const arm = arc.union(k.sphere(6).at([0, p.reach, 0])).at([0, 5, 15 + p.reach]);
  return {
    root: { kind: "union", k: p.blend, children: [{ kind: "solid", solid: plate }, { kind: "solid", solid: arm }] },
    resolution: 0.5,
    preview: 0.75,
  };
};

// A screw hole along +Y, countersunk into the front face (y = 5).
const countersunk = (k, z) => k.cylinder({ r: 2, h: 7 })
  .union(k.cylinder({ r1: 2, r2: 5.5, h: 3.5 }).at([0, 0, 3]))
  .rotateX(-90).at([0, -1, z]);

export default {
  meta: { title: "Wall hook", units: "mm", backend: "manifold" },
  parameters: [{ id: "shape", title: "Shape", advanced: [
    { key: "reach", label: "Reach", unit: "mm", min: 12, max: 20, step: 1 },
    { key: "blend", label: "Blend", unit: "mm", min: 0, max: 6, step: 0.5 },
  ] }],
  defaults: { reach: 18, blend: 4 },
  parts: {
    hook: {
      label: "Hook",
      views: ["hook"],
      // Holes after meshing, with ordinary booleans, far from the blended joint.
      build: (k, p) => k.implicit(hookSpec(k, p)).cut(countersunk(k, 48)).cut(countersunk(k, 62)),
    },
  },
  views: { hook: { label: "Hook" } },
  verify: { expect: { hook: { watertight: true, holes: 2 } } },
};
```

At the defaults the hook's box is `[-20, 0, 0]` to `[20, 29, 70]` (the ball's front is at
y = 5 + 18 + 6). `verify` passes: the solid is watertight and has the two holes. Above
z = 30 the blended body is still exactly the plate, so the holes cut a plain flat plate.
On an Apple M1 Max the part builds in about 0.5 s at its 0.75 mm preview and about
1.1 s at its 0.5 mm print grid.

The points to copy:

- **Build each piece as an ordinary solid.** The plate is a `k.box`; the arm is a torus
  cut to a quarter, with a sphere on its end. Use the ordinary ops for each piece, not
  implicit primitives.
- **Blend only the joint.** One `union` with `k` over the two `solid` leaves. `k` sets
  the size of the fillet where the arm meets the plate.
- **Holes and flats after meshing, more than `k` from the joint.** The blend fills in
  around the joint, so a hole there would cut into the fillet. Cut them from the solid
  that `k.implicit` returns, with ordinary booleans. Then they are not remeshed at the
  grid.
- **Pick `resolution` and `preview` for the smallest round you care about.** Here that
  is the 4 mm blend: a 0.75 mm preview grid and a 0.5 mm print grid.
- **The plate keeps crisp edges.** The sharp edges and corners of a `solid` leaf are kept,
  so only the joint is rounded.

## Jointed bodies

For a body with jointed limbs, pose the joint chain with `limb` from
`partforge/kinematics` (`docs/domains/kinematics.md`). Its frames have the same
`{ parent, at, rotate }` shape, so a posed limb's `frames` go straight into a spec's
`frames`:

```js
import { limb } from "partforge/kinematics";

const toe = limb("toe", { at: [-7, 10, 8], toward: [0, 1, 0], bendToward: [0, 0, -1], joints: ["base", "mid"], lengths: [10, 8], r: [4.75, 4, 3] });
const posed = toe.pose({ bend: [20, 30] });
k.implicitFrames({ frames: posed.frames, root: { kind: "capsule", frame: "toe.base", b: [0, 10, 0], r: 4 } }).report().frames["toe.tip"].origin;   // [-7, 24.539, -1.549]
posed.world("tip").origin;   // [-7, 24.539, -1.549]
```

The posed limb also writes two pieces of the spec for you, as plain data:

- **`posed.flesh({ r?, blend?, label? })`** is a `union` of one tapered `capsule` per
  segment, each in its joint's frame and labelled with it. `blend` becomes the union's
  `k`; leave it out for a sharp union.
- **`posed.attach(label, { k, radius?, band?, r?, a? })`** is one entry for a `contact`
  node's `attach` list. It joins the flesh (label `a`, default the limb's name) to the
  piece labelled `label`, near the limb's base joint.

```js
posed.flesh({ blend: 1.5 });
// { kind: "union", k: 1.5, label: "toe", children: [
//   { kind: "capsule", frame: "toe.base", b: [0, 10, 0], r: [4.75, 4], label: "toe.base" },
//   { kind: "capsule", frame: "toe.mid", b: [0, 8, 0], r: [4, 3], label: "toe.mid" } ] }
posed.attach("pad", { k: 3, radius: 4 });   // { a: "toe", b: "pad", near: "toe.base", radius: 4, band: 1.5, k: 3 }
```

To pose a limb so that it grips a `k.implicit` shape, give `grip.around` the shape's
distance function: `implicitDistance(node)` from `partforge/geometry`. It is the engine's
own field for that node, in part coordinates, so the node must not name a `frame`. Like
the field, it is negative inside and zero on the surface:

```js
import { implicitDistance } from "partforge/geometry";

const pad = { kind: "union", k: 2, children: [{ kind: "sphere", r: 6 }, { kind: "sphere", r: 6, at: [10, 0, 0] }] };
implicitDistance(pad)(0, 0, 10);   // 4
implicitDistance(pad)(5, 0, 0);    // -1.5
```

A node with a `solid` leaf also needs the mesh field builder. Outside a worker job,
`implicitDistance` throws an error with code `NEEDS_MESH_FIELD` until
`loadMeshFieldBuilder()` has resolved. `partforge/geometry` does not export it; import it
from `partforge/oracle`.

The kinematics guide has the defaults, the errors, and a worked hand.

## Goo

Goo is stretched slime: strands that neck as they fall, thin webs between them, drips,
and a puddle on the ground. `partforge/organic` has helpers that build it. Each one is a
plain function that returns plain `k.implicit` node data, so you can mix its output with
nodes you write by hand. They are pure: the same arguments give the same nodes, and the
only randomness is a `seed`. Every node they return has its points rounded to 0.001 mm
and its radii to 0.01 mm. `onSurface` is the exception: it returns a point and a normal,
not a node, and does not round them.

Every helper refuses an input number outside one range, so no finite input can make an
infinite or NaN node. Every coordinate, and every other signed number (`sag`, `turn`,
`twist`, `offset`), must be within ±1e6. Every length, radius or other positive size
(`ends`, `waist`, `r`, `spread`, and so on) must be from 1e-6 to 1e6 mm. A size that may be
0 (`k`, `fillet`, `minR`) must be at most 1e6. A seed and the fractions from 0 to 1 keep
their own ranges. A part is millimetres across, so neither bound is near a real part. The reference part is `src/parts/slime-stand.js`: a stand-in gamepad held about
80 mm above the desk on goo. To make a slime stand for another object, start from
"Recipe: a slime stand for any object" at the end of this section: a whole part file to
copy and adapt.

| helper | returns |
| --- | --- |
| `gooRandom(seed)` | A seeded generator of numbers in [0, 1) (xorshift32). |
| `gooStrand(a, b, { ends, waist, sag, steps, neck })` | One `tube` from `a` to `b` that is wide at its ends and necks between them. |
| `gooSheet(a, b, c, { r, hole })` | A `triangle` sheet, or a damped `subtract` of a `triangle` and a capsule when `hole` is set. |
| `gooDrip(at, { length, r, tip, bulb })` | Two nodes: a tapered `capsule` that hangs from `at`, and a `sphere` bulb at its foot. |
| `gooPuddle(points, { spread, height, seed })` | An array of nodes: flat lobes on the ground, fingers and runners. |
| `gooWeb(top, bottom, { seed, density, membranes, ends, waist, sag, sheet, neck, curl, branches, droop })` | `{ strands, sheets, junctions, branches }`: strands from the `top` anchors to the ground that fork and join, sheets in some forks, and thin branches, some sagging, between neighbouring strands. |
| `gooSection(tube, { shape, flat, turn, twist, across, minR, endFlat })` | A damped `union` of two or three thinner tubes side by side: the strand redrawn with a section that is not round. |
| `goo({ melt, crisp, k, fillet })` | The composition: `melt` in one `damped` union of width `k` (default 6), `crisp` joined to it in a `damped` union of width `fillet` (default 2). |
| `onSurface(distance, point, offset)` | `{ point, normal }`: `point` moved onto a surface, `offset` mm outside it, and the unit normal there. |

### Strands: `gooStrand`

`gooStrand(a, b)` puts `steps + 1` points (default 24 steps) on a quadratic curve from `a`
to `b`. The curve's control point is the chord's midpoint moved down by `sag · |b − a|`
(default `sag` 0.08). The radius at each point follows a catenoid, the shape of a liquid
film stretched between two rings:

- `r = waist · cosh((t − t0) / λ)`, where `t` is the fraction of the length along the
  curve from `a`. The radius is `waist` at the neck `t0` and grows smoothly to each end.
  `λ` is fitted separately on each side of the neck, so that `r` meets each end's radius.
- The neck sits `neck` of the length from the higher end (goo drains down). `neck` runs
  from 0.1 to 0.9; the default is 0.38. When the two ends are within 0.5 mm of the same
  height, the neck sits half way, or, if you pass `neck`, `neck` of the length from `a`.
- `ends` is one number (default 8) or `[atA, atB]`. An end no wider than `waist` keeps
  that side of the neck at `waist`.
- On a strand shorter than 70 mm, the end radii are scaled by length / 70 (never below
  `waist`), so a short strand does not turn into a cone. This rule applies to every
  strand the helpers make, `gooWeb`'s included.

```js
gooStrand([0, 0, 80], [0, 0, 0], { ends: 8, waist: 3, sag: 0, steps: 10 }).r;   // [8, 5.46, 3.95, 3.18, 3, 3.15, 3.52, 4.14, 5.04, 6.3, 8]
gooStrand([0, 0, 80], [0, 0, 0], { ends: [8, 5], waist: 3, sag: 0, steps: 10 }).r;   // [8, 5.46, 3.95, 3.18, 3, 3.07, 3.23, 3.5, 3.87, 4.37, 5]
gooStrand([0, 0, 35], [0, 0, 0], { ends: 8, waist: 3, sag: 0, steps: 4 }).r;   // [4, 3.11, 3.04, 3.34, 4]
gooStrand([0, 0, 80], [0, 0, 0], { ends: 8, waist: 3, sag: 0, steps: 10, neck: 0.7 }).r;   // [8, 6.47, 5.29, 4.41, 3.77, 3.33, 3.08, 3, 3.46, 4.97, 8]
gooStrand([-40, 0, 30], [40, 0, 30], { ends: 8, waist: 3, steps: 4 });
// { kind: "tube", points: [[-40, 0, 30], [-20, 0, 27.6], [0, 0, 26.8], [20, 0, 27.6], [40, 0, 30]], r: [8, 4.05, 3, 4.05, 8] }
```

You control the end radii (`ends`), the neck radius (`waist`), where the neck sits
(`neck`), the sag (`sag`) and the number of segments (`steps`). The catenoid law and the
short-strand rule are fixed. For a different profile, or a curve other than one quadratic
sag, write a `tube` node yourself with your own points and one radius per point:

```js
const myStrand = { kind: "tube", points: [[0, 0, 60], [0, 0, 45], [0, 0, 20], [0, 0, 0]], r: [7, 3, 2.5, 9] };
validateImplicit({ root: myStrand });   // undefined
```

### Sheets, drips and puddles

**`gooSheet(a, b, c, { r, hole })`** is a `triangle` of half thickness `r` (default 1.2).
With `0 < hole ≤ 1` it cuts an oval hole: a damped `subtract` with `k: 1.5` of a capsule that lies
in the sheet's plane on the incentre, along the line from the incentre toward `c`. The
capsule's radius is `hole · 0.55 · inradius` and its half length is 0.7 of that radius, so
the hole stays inside the sheet for any triangle. A hole whose radius, rounded to 0.01 mm
as it is emitted, is no wider than `r` (rounded the same way) is an error.

```js
gooSheet([0, 0, 0], [30, 0, 0], [0, 0, 30], { r: 1.2, hole: 0.8 });
// { kind: "subtract", k: 1.5, damped: true, children: [{ kind: "triangle", a: [0, 0, 0], b: [30, 0, 0], c: [0, 0, 30], r: 1.2 },
//   { kind: "capsule", a: [9.822, 0, 6.286], b: [7.751, 0, 11.287], r: 3.87 }] }
```

**`gooDrip(at, { length, r, tip, bulb })`** hangs a tapered capsule from 2 mm above `at`
down `length` (default 20), radius `r` (3.4) at the top and `tip` (1.5) at the foot, with
a sphere of radius `bulb` (3) at the foot. The foot stops at z = the larger of `bulb` and
`tip` as they are emitted (rounded to 0.01 mm), so no part of the drip goes below z = 0.

```js
gooDrip([0, 0, 40], { length: 20 });
// [{ kind: "capsule", a: [0, 0, 42], b: [0, 0, 22], r: [3.4, 1.5] }, { kind: "sphere", r: 3, at: [0, 0, 22] }]
```

**`gooPuddle(points, { spread, height, seed })`** lays a flat rounded lobe on the ground
at each point, one or two fingers that point away from the points' centroid, a runner
from each lobe to the centroid, and a central lobe there. Every lobe is centred on z = 0,
so half of it is below the ground. The fingers and runners are sunk deeper: their tops
are 0.85 (a finger's root), 0.75 (its tip) and 0.7 (a runner) of `height` above z = 0.
So a puddle needs a ground cut (see the rules below). Point heights are ignored.

For goo stuck to an object, do what the reference part does in `contactNode`
(`src/parts/slime-stand.js`): grow the object by a thickness (an `offset` node), and
intersect it with a blended union of balls at the anchor points. The goo then follows the
object's surface only near the anchors.

**`onSurface(distance, point, offset)`** moves `point` onto the surface, `offset` mm
outside it (default 0), and gives the unit normal there.

`onSurface` takes the target's distance function from you: `implicitDistance(target)`
from `partforge/geometry` (see "Jointed bodies"). The target must not name a `frame`.

```js
const gooTarget = { kind: "sphere", r: 10 };
onSurface(implicitDistance(gooTarget), [0, 0, 30]);   // { point: [0, 0, 10], normal: [0, 0, 1] }
onSurface(implicitDistance(gooTarget), [0, 0, 30], 2);   // { point: [0, 0, 12], normal: [0, 0, 1] }
```

### The web: `gooWeb`

`gooWeb(top, bottom)` runs strands from each `top` anchor down to the `bottom` points on
the ground (z = 0). It pairs each top anchor with its nearest other one, and keeps each
pair with probability `density` (default 0.75). The two strands of a kept pair meet at a
junction part way down and fork again below it:

- Each strand of the pair runs from its anchor, through the junction, to the bottom point
  on its side, as one `tube`. It takes one catenoid taper along its whole length, anchor
  to foot, so it does not swell or pinch at the junction. With `curl` above 0, both
  strands meet the junction tangent to one direction, so the fork reads as one strand
  splitting.
- With one bottom point, the second strand stops at the junction. It ends there at the
  smaller of its own waist and the through strand's radius at the junction.
- With probability `membranes` (default 0.8) a `gooSheet` of half thickness `sheet`
  (default 1.2) fills the triangle of the two anchors and the junction, and with half that
  probability another fills the two feet and the junction.
- `curl` (0 to 0.6, default 0.35) is the most the two strands bend into the fork. At 0
  each strand runs straight from its anchor to the junction and straight on to its foot,
  and the two meet at an angle, in a sharp V. At 0.6 they sweep into one shared direction
  well above the junction and out of it well below, a long smooth fork. Where a fork sits
  low or a foot is far out, the bend is reduced so the strand never dips under the ground
  or rises over its anchor. Where the bend is reduced a lot, the fork looks more like a V
  than one strand splitting. The range stops at 0.6 because that is the largest value
  checked at the print grid on the slime stand.
- `neck` is passed to every strand and tube, as `gooStrand`'s `neck`.
- A top anchor in no kept pair gets one `gooStrand` to its nearest bottom point. Only
  these direct strands take `sag`. The forked strands ignore it.
- Each end radius is its own random draw from `ends` (× 0.85 to 1.25), and a foot's draw
  is then × 1.1. The top's and the foot's draws are separate, so a foot can be narrower
  than its top. `waist` is drawn the same way (× 0.9 to 1.4).
- `branches` (a whole number, default 0) is the most branches to make. A branch is a thin
  round `tube` that peels off one strand, tangent to it, and merges into a neighbouring
  strand lower down, tangent to that one, with a film in each acute crotch: goo pulled
  between two strands, not a straight cross-tie. See "Branches" below.
- `droop` (0 to 0.5, default 0) lets about four branches in five sag between their
  strands, as a belly below the chord, by up to `droop` × the branch's chord. Rules 14 to
  18 under "Branches" below give the law.

```js
const gooWebOut = gooWeb([[-20, 0, 60], [20, 0, 60]], [[-30, 0, 0], [30, 0, 0]], { seed: 3, density: 1, membranes: 1 });
Object.keys(gooWebOut);   // ["strands", "sheets", "junctions", "branches"]
gooWebOut.junctions;   // [[0, 0, 39.954]]
```

**Branches.** With `branches` above 0, `gooWeb` adds up to that many branches between its strands. They
come back in `branches`, one `{ tube, sheets }` per branch, so you can drop a whole branch
(the reference part drops any that come near the pad). The `tube` is round, in the same
form as `strands`, so `gooSection` takes it. The rules are fixed, not options:

- A branch is a cubic curve of 15 points, tangent to strand A where it leaves and to
  strand B where it lands, its control points 0.42 of the chord along each. Its radius is
  a catenoid that necks half way to `waist` × (0.6 to 0.9) and widens to 0.85 of each
  host strand's radius there, never below the neck.
- Candidates are tried in an order shuffled by the branch generator. One is kept only if
  all of these hold, checked in this order (rules 2 and 7 are the reach limit: no branch
  cuts a long diagonal across the web; rules 8 and 10 keep out rungs, since a branch that
  is level anywhere reads as a straight cross-tie):

1. It starts at a point of one strand (A) that is not A's first point nor one of its last
   three.
2. The nearest point of the other strand (B) is 9 to 28 mm from the start (the gap).
3. It lands 1.6 × (0.8 to 1.4) × the gap further along B, measured by length from that
   nearest point, and never at B's last point; where B ends before 0.7 × that run, there
   is no branch.
4. The landing is at least 4 mm lower than the start.
5. It never lands on a point A also passes through (a fork's junction, shared by both
   strands).
6. Two strands share at most two branches.
7. Its chord (start to landing) is at most 45 mm.
8. Its drop (start z − landing z) is at least 0.35 × the chord (about 20°).
9. Where A or B has no direction at the branch's end (two equal neighbouring points),
   there is no branch.
10. Every segment of its curve falls at least 0.28 × its length (about 16°), so no part of
    it is level.
11. Its middle point is at z ≥ 6.
12. Its middle point is at least 16 mm from every branch already kept.
13. Every point of it is at least 5 mm from the centre line of each strand other than A
    and B, and outside that strand (farther from its centre line than its radius).
14. With `droop` above 0, after rules 1 to 13 pass: one branch in five (drawn) hangs
    straight, and so does a branch whose chord is vertical. Every other branch sags: each
    point moves by d · sin²(π t) (t from 0 at its start to 1 at its landing) along the
    direction square to the chord in the vertical plane through it, pointing down, so the
    sag is a belly hanging below the chord. d = `droop` × chord × a draw from 0.6 to 1. The
    bump and its slope are zero at both ends, so the branch still leaves and joins its
    strands tangent; it may run level or slightly uphill near an end. Rules 1 to 13 judge
    the path before the sag (rule 12 its unsagged middle); the films follow the sagged path.
15. No point the sag lowers is below z = 6 (rule 11's floor).
16. No sagged point is within 5 mm of a third strand's centre line or inside it (rule 13, on
    the sagged points).
17. No point of the belly (the middle 60% of the branch) is closer to A's or B's surface
    than the branch's radius there + 1 mm, which would melt the belly back into its host and
    hide it. A belly point the unsagged branch already holds that close (its neck, beside a
    fat host) is not judged. Such a point may sink deeper into its host's blend: by up to
    about 7 mm at `droop` 0.25 and 8.5 mm at 0.5, measured over seeds 1 to 40 of the slime
    stand.
18. A sag that breaks rule 15, 16 or 17 is halved and tried again, up to 3 times; if it
    still breaks one, the branch hangs straight. A sag never removes a branch. With `droop`
    0 nothing is drawn and the output is exactly as without it.

The first `branches` candidates that pass are kept, so a crowded or sparse web can get
fewer branches than you ask for.

- `sheets` holds a `gooSheet` film (half thickness `sheet`) in each of the two acute
  crotches, from the branch's end along its host and along the branch, 0.3 of the way.
  A film whose corners fall in a line is left out.
- Branches draw from their own generator (`seed + 11`), after the rest of the web is laid
  out. With `branches` 0 every other field is exactly as before, and asking for branches
  moves no strand, sheet or junction. The droop draws from another (`seed + 19`, after 8
  warm-up draws), so droop moves nothing but the sag: every branch's placement, ends, neck
  and radii are the same at every `droop`.

```js
const gooBranched = gooWeb([[-20, 0, 80], [0, 6, 84], [20, 0, 80]], [[-30, 0, 0], [0, 12, 0], [30, 0, 0]], { seed: 3, density: 0, branches: 2 });
gooBranched.branches.length;   // 2
[gooBranched.branches[0].tube.points[0], gooBranched.branches[0].tube.points.at(-1)];   // [[-22.083, 0, 61.206], [0, 10, 25.006]]
gooBranched.branches[0].sheets.length;   // 2
```

### Strands that are not round: `gooSection`

Stretched slime is rarely round across. `gooSection(tube)` takes a `tube` (from
`gooStrand` or `gooWeb`, in part coordinates: one with `at`, `frame` or `label` is
refused, since the lobes could not keep them; a `smooth` flag is carried onto every
lobe) and redraws it as two or three thinner tubes side by side, on the
same centre line and the same radius law, joined in one damped `union`:

- `shape` picks the section: `"oval"` (two lobes, the default), `"ribbon"` (three in a
  row), `"ridged"` (two unequal lobes, offset) or `"lobed"` (three, staggered). Each
  lobe's offset from the centre line and its radius are fractions of the tube's radius at
  each point, so the section necks with the strand.
- `flat` (0 to 1, default 1) is how far the section moves from round. The lobe offsets
  are multiplied by `flat`, and a lobe's radius factor `s` becomes `1 + (s − 1) · flat`.
  At 0 you get the input tube back, the same object.
- The section's wide direction is `across` made perpendicular to the strand at each
  point. The default `across` is horizontal, square to the line from the first point to
  the last (`[1, 0, 0]` for a vertical strand). `turn` turns it about the strand, in
  radians, and `twist` adds `twist · (t − 0.5)` along it, with `t` the point's index
  fraction. Where `across` lies along the strand, the world axis least in line with the
  strand stands in for it. Because `across` is projected at each point, the wide
  direction can swing round where the strand turns to run along it: pass an `across` the
  strand never runs along.
- By default the section keeps its full width to both ends, which suits a strand that
  melts into a sheet or a puddle. For a strand that ends in a ball, pass `endFlat` below
  1 (0.5 reads well): the offsets are then `endFlat` of their size at each end and grow
  to full from 30% to 70% of the length, so the wide section does not stick out as
  "ears" beside the ball.
- The union's blend width is the shape's own width for a tube whose smallest radius is
  3 mm, scaled by the tube's smallest radius / 3 and by `flat`. It stays narrower than every
  lobe, so it never swallows one.
- `minR` (mm, default 0) is the smallest lobe radius you accept. Where a lobe would be
  thinner, `flat` is lowered for that tube until none is, down to the round tube when the
  tube itself is thinner than `minR`. It holds on the emitted radii: a lobe radius that
  rounds below `minR` is raised to the next 0.01 mm at or above it. The slime stand passes the larger of its preview
  cell and an eighth of the gooeyness, so a lobe is never under two preview cells thick
  and the `goo` blend does not swallow it.

```js
const gooRound = gooStrand([0, 0, 80], [0, 0, 0], { sag: 0, steps: 4 });
const gooRibbon = gooSection(gooRound, { shape: "ribbon" });
gooRibbon.children.length;   // 3
gooRibbon.k;   // 2.1
gooRibbon.children[0].r;   // [4.8, 2.09, 1.89, 2.73, 4.8]
gooSection(gooRound, { flat: 0 }) === gooRound;   // true
```

The section is plain data, so `goo` melts it like any strand: put it in `melt` in place
of the round tube.

### Putting it together: `goo` and the rules

`goo({ melt, crisp, k, fillet })` is the composition. The `melt` nodes go in one `damped`
union of width `k`, so strands, drips and lobes melt into one body without swelling. The
`crisp` nodes join that union in a second `damped` union of the narrow width `fillet`.
Every blend the goo helpers write is damped (the sheet's hole and the section's lobes too),
so no crease forms where three pieces meet.

```js
goo({ melt: [{ kind: "sphere", r: 9, at: [0, 0, 46] }] });   // { kind: "union", k: 6, damped: true, children: [{ kind: "sphere", r: 9, at: [0, 0, 46] }] }
```

Follow these rules:

- **Sheets go in `crisp`, never in `melt`.** A wide blend turns a sheet that lies along two
  strands into a slab. Balls that should keep their shape go in `crisp` too.
- **The seat and the base are hard cuts, never blended.** A cut inside a blend gives a
  ragged rim. For a simple body, make them in the tree: a `subtract` (or `intersect`) with
  no `k`, at the root, outside `goo`'s unions. When the goo meets the cut surface at a shallow
  angle, make them as mesh booleans on the solid that `k.implicit` returns: a hard cut in
  the tree leaves flecks smaller than a grid cell there. The slime stand does this.
  `gooPuddle` needs a ground cut either way.
- **A goo part sets its own `preview` and `resolution`.** The slime stand uses 1.2 mm and
  0.6 mm. Keep the thinnest strand and every sheet at least two preview cells thick
  (2.4 mm at 1.2 mm), or lint reports `implicit-thin-feature`.
- **`k` sets the gooeyness.** The slime stand's control runs from 3 to 12; `goo`'s default
  is 6. Below 3 the blend can leave small bubbles of air where many thin pieces meet.

### Worked example: a goo blob

A ball held up by two strands, with a web between them, a drip and a puddle. The ground
cut is in the tree.

```js
// Two strands from the ball to the ground, a web between them, a drip and a puddle.
const gooBall = { kind: "sphere", r: 9, at: [0, 0, 46] };
const gooTops = [[-6, 0, 40], [6, 0, 40]];
const gooFeet = [[-24, 0, 0], [24, 0, 0]];
const gooStrands = gooTops.map((t, i) => gooStrand(t, gooFeet[i], { ends: [5, 7], waist: 2.5 }));
const gooBody = goo({
  melt: [gooBall, ...gooStrands, ...gooPuddle(gooFeet, { spread: 0.5 }), ...gooDrip([0, -6, 40], { length: 15 })],
  crisp: [gooSheet(gooTops[0], gooTops[1], [0, 0, 20], { r: 1.2 })],
  k: 6,
});
// The ground cut: sharp (no k), at the root, outside the blend.
const blobSpec = { root: { kind: "subtract", children: [gooBody, { kind: "halfspace", normal: "z" }] }, preview: 1.2, resolution: 0.6 };
const blob = k.implicit(blobSpec);
Math.round(blob.boundingBox().min[2] * 100) / 100;   // 0
```

The strands are about 44 mm long, so their ends are scaled by about 0.63:

```js
[gooStrands[0].r[0], gooStrands[0].r.at(-1)];   // [3.14, 4.39]
```

The same ground cut as a mesh boolean, after meshing:

```js
const blobByMesh = k.implicit({ ...blobSpec, root: gooBody }).cut(k.box({ min: [-100, -100, -50], max: [100, 100, 0] }));
blobByMesh.boundingBox().min[2];   // 0
```

### The reference part

`src/parts/slime-stand.js` lays its goo out from nine anchors on the gamepad's underside
and grips (each moved onto the pad with `onSurface`) and seven bottom points on a jittered
ellipse, all from `gooRandom(seed)`. Read it beside this section:

- `gooWeb` runs the strands, `gooPuddle` pools them, and `gooDrip`s hang from the contacts,
  away from the strands.
- Where a strand meets the pad, the goo spreads into a thin contact (`contactNode`): the pad
  grown by the contact thickness, intersected (`k: 6`) with a blended union (`k: 12`) of
  balls sunk into the pad at the anchors.
- `crotchWeb` cuts each of `gooWeb`'s sheets down to a web in the fork, near the junction.
- `slimeSpec` puts the strands, the contact, the puddle and the drips in `goo`'s `melt`,
  and the webs and blobs in `crisp`, with `k` from the Gooeyness control (3 to 12,
  default 6). Below 3 the damped blend is too narrow to close every gap where a branch,
  a fork's films and a strand meet, and small bubbles of air were left inside the goo.
- Its Neck position and Curl controls pass `neck` (0.1 to 0.9) and `curl` (0 to 0.6) to
  `gooWeb`, its Branches control (0 to 16, default 10) passes `branches`, and its Droop
  control (0 to 0.5, default 0.25) passes `droop`. It drops any
  branch with a point within 4 mm of the pad, redraws the rest with `gooSection` (an oval,
  turned at random from a generator of its own) with no radius below the part's `minR`
  floor (at the thinnest strands a branch's neck would otherwise be under two preview
  cells across), and puts them and their films in `crisp`. In `melt`, beside their hosts,
  the contact and the webs, branches under earlier, looser rules closed off small bubbles
  of air inside the goo.
- It does not set `smooth` on its tubes. Measured on the stand, smooth strands and
  branches made the preview build about nine times slower (32 s against 3.5 s) with no
  difference visible at 1100 px, and added two thin-feature warnings.
- `buildSlime(k, p)` cuts the seat (the pad grown by the clearance) and everything below
  the desk with mesh booleans, after the goo is meshed. Hard cuts in the tree left flecks
  smaller than a cell at the print grid, where the contact meets the pad at a shallow angle.

### Recipe: a slime stand for any object

A slime stand holds an object above the desk on strands of goo, like the reference part.
This is a complete part file for one. Copy it, and change only the four blocks marked
`ADAPT` for your object. It is shorter than `src/parts/slime-stand.js` (78 lines of
code against 186). Its webs are `gooWeb`'s own films, not cut down to the fork, and its
drips follow one rule. The repository builds it as `test/fixtures/goo-recipe.js`: it
lints clean, and its slime is one watertight piece at the print grid.

```javascript
// A slime stand: an object held above the desk on strands of goo. To make one for another
// object, change the four ADAPT blocks ("Recipe: a slime stand for any object").
import { implicitDistance } from "partforge/geometry";
import { gooRandom, gooWeb, gooPuddle, gooDrip, goo, onSurface, gooSection } from "partforge/organic";

// ADAPT 1. The object: capsules, boxes (`size` and `at`), spheres and triangles in part
// coordinates (mm, z up, desk at z = 0), no frames. The goo grips it; the seat is cut from it.
const OBJECT = { kind: "union", k: 12, children: [
  { kind: "capsule", a: [-34, 0, 96], b: [34, 0, 96], r: 18 },
  { kind: "capsule", a: [-48, 2, 94], b: [-58, -48, 82], r: [18, 14] },
  { kind: "capsule", a: [48, 2, 94], b: [58, -48, 82], r: [18, 14] },
] };
// ADAPT 2. Where the goo grips: 6 to 10 points a few mm below the underside, 15 to 35 mm
// apart. Each is moved onto the surface.
const ANCHORS = [[-58, -42, 64], [58, -42, 64], [-34, -6, 74], [34, -6, 74], [-12, 6, 74],
  [12, 6, 74], [0, -12, 74], [-26, 14, 74], [26, 14, 74]];
// ADAPT 3. Where the feet go: an ellipse on the desk about as wide as the object.
const FEET = { x: 0, y: -10, rx: 62, ry: 42, count: 7 };
// ADAPT 4. The grip: a ball of radius `r` at each anchor, sunk 7 mm into the object and
// dropped `drop` mm; the goo spreads over the object where the balls reach. `lid` cuts
// away the goo up to `lid` mm over the object: 15 if any anchor is under a part thinner
// than 25 mm, else 0.
const GRIP = { r: 18, drop: 8, lid: 0 };

const PREVIEW = 1.2, RESOLUTION = 0.6, SHAPES = ["oval", "ribbon", "ridged", "lobed"];
const DIST = implicitDistance(OBJECT);
const r3 = (v) => v.map((x) => Math.round(x * 1000) / 1000 + 0);

export function slimeSpec(p) {
  const rand = gooRandom(p.seed), jit = (a) => (rand() - 0.5) * 2 * a;
  const top = ANCHORS.map(([x, y, z]) => r3(onSurface(DIST, [x + jit(3), y + jit(3), z], 0).point));
  const bottom = [];
  for (let i = 0; i < FEET.count; i++) {
    const a = (i / FEET.count) * 2 * Math.PI + jit(0.25), s = 0.75 + rand() * 0.35;
    bottom.push(r3([FEET.x + Math.cos(a) * FEET.rx * s, FEET.y + Math.sin(a) * FEET.ry * s, 0]));
  }
  const web = gooWeb(top, bottom, { seed: p.seed, density: p.web, membranes: p.membranes, waist: p.waist,
    ends: p.ends, sheet: 1.6, branches: p.branches, droop: p.droop });
  // The contact: the object grown by `contact`, kept near the anchors, so each strand
  // spreads into a thin sheet stuck to the object.
  const balls = top.map((q) => {
    const n = onSurface(DIST, q, 0).normal;
    return { kind: "sphere", r: GRIP.r, at: r3([q[0] - 7 * n[0], q[1] - 7 * n[1], q[2] - 7 * n[2] - GRIP.drop]) };
  });
  const contact = { kind: "intersect", k: 6, children: [{ kind: "offset", d: p.contact, child: OBJECT },
    { kind: "union", k: 12, children: balls }] };
  // Drips: 15 mm out from an anchor, away from the feet's centre, where the surface faces
  // down and no strand is within 12 mm on the ground plan; at most `drips` of them.
  const pts = web.strands.flatMap((s) => s.points), drips = [];
  for (const q of top) {
    const d = Math.hypot(q[0] - FEET.x, q[1] - FEET.y) || 1;
    const o = onSurface(DIST, [q[0] + (15 * (q[0] - FEET.x)) / d, q[1] + (15 * (q[1] - FEET.y)) / d, q[2] - 3], 1);
    if (drips.length >= 2 * p.drips || o.normal[2] > -0.5) continue;
    if (pts.every((t) => Math.hypot(t[0] - o.point[0], t[1] - o.point[1]) >= 12)) {
      drips.push(...gooDrip(r3(o.point), { length: Math.min(20 + rand() * 30, o.point[2] - 6), r: 4, tip: 2, bulb: 4 }));
    }
  }
  // Strands redrawn with a section that is not round; branches clear of the object, as ovals.
  const minR = Math.max(PREVIEW, p.gooeyness / 8) + 0.01, floorR = Math.ceil(minR * 100) / 100;
  const sr = gooRandom(p.seed + 9), br = gooRandom(p.seed + 13);
  const strands = web.strands.map((s) => gooSection(s, { shape: SHAPES[Math.floor(sr() * 4)], flat: p.flat,
    turn: sr() * Math.PI, twist: (sr() - 0.5) * 2.4, minR }));
  const branches = web.branches.filter((b) => b.tube.points.every((q) => DIST(q[0], q[1], q[2]) >= 4))
    .flatMap((b) => [gooSection({ ...b.tube, r: b.tube.r.map((r) => Math.max(r, floorR)) },
      { shape: "oval", flat: p.flat, turn: br() * Math.PI, minR }), ...b.sheets]);
  const puddle = gooPuddle(bottom, { spread: p.puddle, seed: p.seed + 1 });
  return { root: goo({ melt: [...strands, contact, ...puddle, ...drips], crisp: [...web.sheets, ...branches],
    k: p.gooeyness, fillet: 2 }), preview: PREVIEW, resolution: RESOLUTION };
}

// The seat (the object grown by the clearance) and everything below the desk are cut away
// as mesh booleans, after the goo is meshed. With a lid, the seat is also raised in steps of
// 2 mm or less up to `lid` mm, in one union, so the steps leave no gap.
export function buildSlime(k, p) {
  const at = (d) => ({ kind: "offset", d: p.clearance, child: OBJECT, ...(d ? { at: [0, 0, d] } : {}) });
  const n = Math.ceil(GRIP.lid / 2);
  const root = n ? { kind: "union", children: Array.from({ length: n + 1 }, (_, i) => at((GRIP.lid * i) / n)) } : at(0);
  const seat = k.implicit({ root, preview: PREVIEW, resolution: RESOLUTION });
  return k.implicit(slimeSpec(p)).cut(seat.union(k.box({ min: [-400, -400, -200], max: [400, 400, 0] })));
}

const c = (key, label, min, max, step) => ({ key, label, min, max, step });
export default {
  meta: { title: "Slime stand", units: "mm", backend: "manifold" },
  parameters: [{ id: "slime", title: "Slime", controls: [
    c("seed", "Seed", 1, 999, 1), c("gooeyness", "Gooeyness", 3, 12, 0.5), c("waist", "Strand radius", 1.5, 5, 0.1),
    c("ends", "End radius", 4, 12, 0.1), c("flat", "Flatness", 0, 1, 0.05), c("web", "Webs", 0, 1, 0.05),
    c("membranes", "Membranes", 0, 1, 0.05), c("branches", "Branches", 0, 16, 1), c("droop", "Droop", 0, 0.5, 0.05),
    c("drips", "Drips", 0, 6, 1), c("puddle", "Puddle size", 0.5, 1.6, 0.05),
  ] }, { id: "fit", title: "Fit", controls: [
    c("contact", "Contact thickness", 2, 6, 0.5), c("clearance", "Clearance", 0.2, 2, 0.1),
  ] }],
  defaults: { seed: 1, gooeyness: 6, waist: 3, ends: 8, flat: 1, web: 0.75, membranes: 0.5, branches: 10, droop: 0.25,
    drips: 3, puddle: 1.2, contact: 3, clearance: 0.4 },
  parts: {
    slime: { label: "Slime", display: { color: 0x7ce000 }, build: (k, p) => buildSlime(k, p), views: ["stand", "held"] },
    object: { label: "Object (stand-in)", display: { color: 0x4a4e58 }, exportable: false,
      build: (k) => k.implicit({ root: OBJECT, preview: 2, resolution: 1.5 }), views: ["held"] },
  },
  views: { stand: { label: "Stand" }, held: { label: "With the object" } },
  verify: { expect: { slime: { watertight: true, bounds: { min: "[*,*,-0.05..0.05]" } } } },
};
```

**To adapt it to your object:**

1. **`OBJECT`**: build a stand-in of your object from `capsule`, `box`, `sphere` and
   `triangle` nodes, in part coordinates, in one `union`. A `box` is centred on its `at`
   (`{ kind: "box", size: [w, d, h], round: 4, at: [x, y, z] }`; without `at` it sits at
   the origin, under the desk). Use no frames: `implicitDistance` cannot read them, and
   a `box` cannot turn. To tilt a shape, give the tilted points yourself: a capsule from
   one tilted point to another, or, for a flat slab such as a phone or a book, two
   `triangle`s of half thickness `r` that share a diagonal (the edges come out rounded
   by `r`). To tilt by an angle `a` about the x axis around height `H`, write
   `const tilt = ([x, y, z]) => [x, y * Math.cos(a) - z * Math.sin(a), H + y * Math.sin(a) + z * Math.cos(a)];`
   and pass every point of the object and every anchor through it. The union's `k` must be smaller than
   its thinnest child, or lint reports `implicit-blend-eats-child`; give a union of thin
   pieces no `k`. The underside must be 60 to 110 mm above the desk (z = 0), so that the
   strands are long enough to neck. The goo grips this shape and the seat is cut from
   it, so make it a little larger than the real object, not smaller.
2. **`ANCHORS`**: 6 to 10 points 2 to 10 mm below the underside, 15 to 35 mm apart,
   spread over the whole footprint (put some under each part that hangs out, such as a
   grip or an ear cup). `onSurface` moves each one onto the surface, along the distance
   field's gradient. Put every anchor under a part of the surface that faces down: an anchor under a
   side or a top grows a strand that wraps around the object.
3. **`FEET`**: the centre (`x`, `y`) under the middle of the anchors; `rx` and `ry` about
   0.45 of the object's width and depth; `count` about one less than the number of
   anchors, from 5 to 8. Each foot is pulled in or out by 0.75 to 1.1 at random.
4. **`GRIP`**: keep `r: 18, drop: 8` unless a failure sign below says otherwise. Set
   `lid: 15` if any anchor is under a part of the object thinner than 25 mm (a phone, a
   book, a plate, the middle of a console): the strand ends and the grip balls reach
   through a thin part, and the goo they leave on top is cut loose by the seat. The lid
   cuts away everything up to `lid` mm over the object, with no gap, so 15 covers any
   thickness, and a larger value only costs build time (about 0.1 s at 15, 0.4 s at 60).
   A smaller one can leave goo above it: 5 left a loose piece on a 6 mm slab.
   Keep `lid` at 0 when every anchor is under a part 25 mm thick or more.
5. **Check it at 6 seeds** for the failure signs below, then pick a seed you like for
   `defaults.seed`.

Drips hang only where the underside reaches 15 mm past an anchor, away from the feet's
centre, and faces down. An object with a narrow underside (an ear cup, a post) gets few
or none; that is expected.

**Failure signs and their fixes:**

- **Loose goo on top of a thin object**: the goo reached through it. `measure` and
  `verify` cannot see this: they count no pieces, and a stand in eight pieces still
  shows `watertight ✓` and passes every gate. Look at a render of the `held` view from
  above: loose goo shows as green islands on top of the object, not joined to the
  strands (from under 1 mm³ to a few cm³ each). Set `GRIP.lid` to 15 (step 4).
- **A strand goes through the object**, or a piece is cut off inside the seat: an anchor
  is under a side, not the underside, or a foot is far out past the object's edge. Move
  the anchor 5 mm toward the middle of the underside, or make `rx` and `ry` at most 0.5
  of the width and depth.
- **A tiny loose piece** (under 1 mm³) at the edge of the seat: the grip meets the object
  at a shallow angle there. Raise `GRIP.drop` by 3 (to 11), or lower `GRIP.r` by 2.
- **Lint reports `implicit-thin-feature`**: keep Strand radius (`waist`) at 1.5 or more,
  `sheet` at 1.6, and `PREVIEW` at 1.2. The `minR` floor keeps strands and branches two
  preview cells across; do not remove it.
- **A slow build** (a preview build over 6 s): use fewer anchors (6), set Branches to 10
  or fewer, and keep the object under 250 mm across. Do not set `smooth` on the tubes.

**Controls and their safe ranges.** Expose the ones in the code, with these ranges:
Seed (1 to 999), Gooeyness (3 to 12, default 6; at 2 and 2.5 the blend still leaves
small closed bubbles of air inside some seeds, which a slicer prints as hidden voids), Strand radius (1.5 to 5), End radius (4 to 12), Flatness (0 to 1), Webs and
Membranes (0 to 1), Branches (0 to 16, default 10), Droop (0 to 0.5, default 0.25),
Drips (0 to 6), Puddle size (0.5 to 1.6), Contact thickness (2 to 6) and Clearance (0.2 to
2). Lint warns about a section of more than 12 controls, so the last two are in a section
of their own. Give each control a `description` (its help text) and `unit: "mm"` where it
is a length, as `src/parts/slime-stand.js` does.

## A surface you compute: `k.mesh`

`k.mesh({ points, faces })` makes a solid from a finished closed surface. The points stay
where you put them. Use it for a dense surface the build works out point by point, for
example a head of hair: a smooth base shape with a height carved into it at every point.

- `points` is a list of `[x, y, z]` in mm, or one flat array `x, y, z, x, y, z, …`.
- `faces` is a list of faces, each three or four indices into `points`, counter-clockwise
  seen from outside, or one flat array of triangles `a, b, c, a, b, c, …`. A four-point
  face is cut along its shorter diagonal.
- For more than a few thousand points, use flat typed arrays (`Float64Array`,
  `Uint32Array`). They are faster to fill and to read.

```js
/** A ball of radius r with a ripple of height a, as rings of points from pole to pole. */
function rippled(r, a, rings = 60, around = 120) {
  const points = [], faces = [];
  const at = (i, j) => (i === 0 ? 0 : i === rings ? 1 + (rings - 1) * around : 1 + (i - 1) * around + (j % around));
  for (let i = 0; i <= rings; i++) for (let j = 0; j < (i % rings ? around : 1); j++) {
    const down = (i / rings) * Math.PI, turn = (j / around) * 2 * Math.PI;
    const d = r + a * Math.sin(down) ** 2 * Math.cos(8 * turn);
    points.push([d * Math.sin(down) * Math.cos(turn), d * Math.sin(down) * Math.sin(turn), d * Math.cos(down)]);
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < around; j++) {
    const face = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
    faces.push(face.filter((p, n) => p !== face[(n + 1) % 4]));
  }
  return { points, faces };
}
const ripples = k.mesh(rippled(20, 1));
ripples.genus();   // 0
ripples.cut(k.box({ size: [60, 60, 10], center: [0, 0, -18] })).volume() < ripples.volume();   // true
```

- **The surface must be closed.** Every edge belongs to exactly two faces. A surface that
  is not gets a `mesh: …` error that names the edge and where it is. A surface that is
  inside out as a whole is turned round.
- **It must not pass through itself.** The build does not check this. When you move points
  out from a base shape, keep each move smaller than the curve of the base at that point,
  and average the directions of neighbouring points so that they do not cross in a groove.
- **Spread the points evenly.** Shading follows the triangles, so long thin triangles and
  sudden changes of size show as streaks. Space the points along the surface itself, not
  by angle. A groove needs at least four points across it.
- **It shades smooth and draws no lines**, and takes every ordinary `Solid` op afterwards.
- **Preview and print are the same mesh.** The build picks the number of points. About
  0.5 mm between points is as fine as an ordinary printer can show, and 200,000 triangles
  build in a fraction of a second.
- It is Manifold only, like the rest of this guide. A STEP file holds it as triangles.
- For a shape with few points that the engine should smooth for you, use `k.subdiv`. For a
  height map on a flat plate, use `k.heightfield`.

## A controlled surface: the subdivision cage

A second way to build a smooth body. Start from a box, or from a spine of stations along
the body, and model a coarse closed mesh of quads, the **cage**, by extruding, moving and
scaling its faces. Then
`k.subdiv` smooths the cage into one watertight solid (Catmull-Clark subdivision).
The cage is a builder object you change in place inside `build`:

```js
const bar = k.cage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } });
bar.faces("+z");   // ["+z:0,0", "+z:1,0"]
bar.extrude("+x:0,0", { by: 10, scale: 0.5 });   // "+x:0,0>"
```

You need no import: `k.cage` and `k.subdiv` are kernel ops. `k.subdiv(cage)` returns an
ordinary `Solid`, so booleans, transforms, `measure`, `verify`, STL and 3MF work on
it. It builds on Manifold only (see "Backend: Manifold only").

### When a cage, and when an implicit tree

- **Use a cage for one continuous skin whose outline matters**: a whale, a fish, a
  bottle with a sculpted shoulder, a hull, a paw, a hand. You place the control points,
  so you control the silhouette directly, and the surface has no blend widths to tune.
  Limbs grow out of the body as extrudes, built straight. A `limb` posed in `derive`
  bends them through `cage.skin` (see "Posing a cage with limbs: `skin`"), so a
  Pose-mode handle can drag the limb, as long as the bent parts do not touch each other
  or the body.
- **Use an implicit tree for pieces that press together, blend where they meet, or pose by
  frames**: fingers that close against the palm, toes that fan and merge, a body with noise
  or image texture. The cage has none of these: it has no frames, no `contact` and no
  texture (folds, ridges and nails it has: "Drawing on the surface"), and a cage that passes
  through itself is an error. A pose drag on a cage follows the pointer (see "The surface:
  `k.subdiv`"), but it stops where the body would pass through itself.
- To join a cage body to anything else with a smooth blend, put both in one tree as
  `solid` leaves under a `union` with `k`. The result is one mesh at the grid. Sharp
  edges of an ordinary solid are kept, but a round smaller than about a tenth of the grid
  edge is drawn sharp too. Keep the grid fine where that matters.
  An ordinary boolean (`union`, `cut`) also joins them, with a sharp seam.

A cage body grown smoothly out of a post:

```js
const torsoCage = k.cage({ box: { size: [24, 14, 12], segs: [2, 1, 1] } });
torsoCage.extrude("+x:0,0", { by: 8, scale: 0.55 });
const torso = k.subdiv(torsoCage).at([0, 0, 16]);
const post = k.cylinder({ r: 3, h: 14 }).at([-3, 0, 2]);
const perched = k.implicit({ preview: 1, root: { kind: "union", k: 4, children: [{ kind: "solid", solid: torso }, { kind: "solid", solid: post }] } });
perched.volume() > torso.union(post).volume();   // true
```

### Starting the cage: `k.cage`

`k.cage({ box: { size, center?, segs? }, mirror? })` starts the cage from a box.

- `size` is `[x, y, z]` in mm, all positive. `center` defaults to `[0, 0, 0]` (the box
  is centred on it in all three axes).
- `segs` is how many faces each side is split into along x, y and z, default
  `[1, 1, 1]`. A side across x and y has `segs[0] × segs[1]` faces. The cuts are even.
- An entry of `segs` may instead be a list of widths in mm, which must add up to `size`
  on that axis: `segs: [[15, 3, 18.5, 3, 19, 3, 19.5], 1, 3]` cuts x into seven faces of
  those widths. Ids count the faces as for a number (`+z:4,0`). Under a mirror, the
  widths across the plane must read the same from both ends.
- `mirror` is `"yz"` (reflect X), `"xz"` (reflect Y) or `"xy"` (reflect Z), through
  the box's centre. See "Mirror".

### Starting from a spine

`k.cage({ spine: [{ at, size }, …], mirror? })` starts the cage from stations along a
path. Use it for a body that has a length: a creature's trunk, a fish, a bottle, a limb.
You give each station's position and its width and height, so the outline is stated
directly, and the cross-section is an oval from the start. Give `box` or `spine`, not
both.

```js
const pike = k.cage({ spine: [
  { at: [0, 0, 0], size: [8, 8] },
  { at: [15, 0, 0], size: [24, 20] },
  { at: [40, 0, 0], size: [20, 16] },
  { at: [60, 0, 4], size: [6, 6] },
] });
pike.faces("seg1:");
// ["seg1:+w0", "seg1:+h0", "seg1:+h1", "seg1:-w0", "seg1:-w1", "seg1:-h1", "seg1:-h0", "seg1:+w1"]
pike.faces("end:");   // ["end:0", "end:1", "end:2", "end:3"]
pike.extrude(pike.faces("seg1:+w"), { by: 8, scale: 0.4, id: "fin" });   // ["fin:0", "fin:1"]
pike.extrude(pike.faces("end:"), { by: 6, scale: [1, 0.3, 2], id: "tail" }).length;   // 4
```

- `at` is the station's centre, `[x, y, z]` in mm. `size` is `[width, height]` in mm,
  both positive. A spine has two stations or more, and two neighbours may not share a
  point.
- **A station's size is exact only where its neighbours match it.** For a run of
  stations of one size the smooth surface is exactly the stated width and height (the
  cage ring is drawn a little larger, so `bounds()` is a little larger too). Where the
  size changes, the surface is a blend of the station and its two neighbours: a wide
  station between narrow ones comes out narrower than stated, and a narrow one between
  wide ones comes out wider (a 4 mm station 30 mm from 20 mm ones on both sides is
  about 9 mm). For a size the body must reach, give two stations of that size close
  together.
- **Each station is a ring that faces along the path.** Height is the direction square
  to the path that is nearest +Z. Width is to the left when you look along the path with
  height up: for a path along +X, width is along Y and `+w` is +Y; for a path along -X,
  `+w` is -Y. A path that starts straight up or down has its width along Y. The frame
  follows the path through its bends without twisting, and at a bend the ring sits on
  the mitre, halfway between the two directions.
- **The ends are flat** until you shape them. For a rounded nose or tail tip, end the
  spine with a small station close to the one before it, or `extrude` the end with a
  `scale` below 1.

A spine cage's ids:

| faces | ids |
|---|---|
| the span from station `k` to `k + 1` | `seg${k}:+w0`, `seg${k}:+w1`, `seg${k}:+h0`, `seg${k}:+h1`, `seg${k}:-w0`, `seg${k}:-w1`, `seg${k}:-h0`, `seg${k}:-h1` |
| the first station's end | `start:0` … `start:3` |
| the last station's end | `end:0` … `end:3` |

Each span has eight faces around the body, two on each side. `faces("seg2:+w")` is the
two faces on the `+w` side of the third span, and they are one region, so a limb grows
from them with one `extrude`. `faces("seg2:-h")` is the two underneath. Of a pair, `0` is
the face nearer `+h` (for the `w` sides) or nearer `+w` (for the `h` sides).
`faces("end:")` is the whole end, also one region: `extrude` it to carry the body on.
`faces("seg2:", { facing })` works too, but on a flat or strongly tapered body a side's
faces can lean more than 45° from the axis, and the side names do not depend on that.

With `mirror`, every station must lie on the mirror plane (the plane is where the
stations are, not through a centre). `"yz"` and `"xz"` put the width across the plane,
and `+w` is the positive side whichever way the path runs. `"xy"` puts the height across
it. The far half is named with `~` as usual: under `mirror: "xz"` a span's ids are
`+w0`, `+w1`, `+h0`, `-h0` and their `~` twins. Every method under "Changing the cage"
works on a spine cage as on a box cage.

### A cage from data: `mesh`

`k.cage({ mesh: { points, faces, ids?, creases? } })` starts the cage from a finished
quad mesh. Use it when the build works out the cage's points itself, for example a
fitted shape stored as numbers, or a base shape plus weighted offsets.

- `points` is a list of `[x, y, z]` in mm.
- `faces` is a list of faces, each four indices into `points`, counter-clockwise seen
  from outside.
- `ids` names the faces in order. Without it they are `f0`, `f1`, … A mirrored cage's
  snapshot keeps its `~` ids, and here each is one more face that moves alone.
- `creases` is a list of point pairs, each an edge of a face (see "Creases").

This is the shape `cage.snapshot()` returns, so a snapshot starts the same cage again:

```js
const seed = k.cage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } }).snapshot();
seed.points.length;   // 12
seed.faces.length;   // 10
k.cage({ mesh: seed }).faces("+z");   // ["+z:0,0", "+z:1,0"]
k.cage({ mesh: { points: seed.points, faces: seed.faces } }).faces("f").length;   // 10
```

The mesh must be one closed surface: every point is used, every edge is shared by
exactly two faces, the faces around a point make one ring, and the mesh is one piece.
A mesh that is not gets a `cage: mesh …` error that names the point, edge or face. The
data is copied, the limit is the same (see "The surface: `k.subdiv`"), and every change
in "Changing the cage" works on the result by face id. There is no `mirror` with
`mesh`: give both halves.

**A shape from offsets.** Keep the faces fixed and move the points. Each control is one
offset per point, and a point's place is the base plus each control's offset times its
weight:

```js
const taller = seed.points.map((p) => (p[2] > 0 ? [0, 0, 1] : [0, 0, 0]));   // one offset per point
const wider = seed.points.map((p) => [0, Math.sign(p[1]), 0]);
const shaped = (w) => k.cage({ mesh: { ...seed,
  points: seed.points.map((p, i) => p.map((x, a) => x + w.taller * taller[i][a] + w.wider * wider[i][a])) } });
shaped({ taller: 5, wider: 2 }).bounds().max;   // [20, 12, 15]
k.subdiv(shaped({ taller: 5, wider: 2 })).volume() > k.subdiv(shaped({ taller: 0, wider: 0 })).volume();   // true
```

Because the faces never change, a slider that drives a weight moves the body live, the
same way a pose drag does (see "The surface: `k.subdiv`").

### Face ids

Every face has an id string. Box faces are `${side}:${i},${j}`, where `side` is one of
`+x`, `-x`, `+y`, `-y`, `+z`, `-z`, and the two indices count faces along two axes,
rising with the coordinate:

| side | `i` counts along | `j` counts along |
|---|---|---|
| `+x`, `-x` | Y | Z |
| `+y`, `-y` | X | Z |
| `+z`, `-z` | X | Y |

An extrude replaces the faces it extrudes and names the new ones after them:

- **One face:** the cap is the face's id plus `>` (`+x:0,0>`), or the `id` you give.
  Its four sides are `<cap>.s0` to `<cap>.s3`.
- **A region** (a list of faces): the caps are `<id>:0`, `<id>:1`, … in the order you
  listed the faces, where `<id>` defaults to the first face's id plus `>`. There is one
  side per boundary edge, `<id>.s0`, `<id>.s1`, … A region given as a list returns a
  list, even with one face.
- **`steps: n`:** the extrude is cut into `n` rings. Ring `m` (1 is next to the base)
  names its sides `<id>.<m>.sK`; the last ring drops the `.<m>`. Only the last ring is a
  cap. A `steps` list of `n` scales gives the same ids as `steps: n`.

**Side order.** Side `k` sits on boundary edge `k`. Take the two world axes least
aligned with the face's normal (the region's summed normal), in x, y, z order; call them
the first and second in-plane axes. Edge 0 is the edge whose midpoint is smallest on the
first in-plane axis. The other edges follow counter-clockwise, seen from outside. On a
tilted face two edges can tie on the first axis (within 1e-9 mm): then the smaller
midpoint on the second axis wins, and then the edge met first in the stored walk.

```js
bar.faces("+x:0,0>.s").map((id) => bar.normal(id).map(Math.round));   // [[0, -1, 0], [0, 0, -1], [0, 1, 0], [0, 0, 1]]
bar.extrude(["+z:0,0", "+z:1,0"], { by: 5 });   // ["+z:0,0>:0", "+z:0,0>:1"]
bar.faces("+z:0,0>.").length;   // 6
bar.extrude("-x:0,0", { by: 12, steps: 3, id: "arm" });   // "arm"
bar.faces("arm.1.");   // ["arm.1.s0", "arm.1.s1", "arm.1.s2", "arm.1.s3"]
bar.faces("arm.s");   // ["arm.s0", "arm.s1", "arm.s2", "arm.s3"]
```

Do not guess ids for faces deep in a model. Read them back with `faces(prefix)`. To get
"the side that faces +Y", ask `faces` for it: `facing` keeps the faces that point that
way, and `near` puts the face nearest a point first.

```js
bar.faces("arm.s", { facing: "+y" });   // ["arm.s2"]
bar.faces("+z:0,0>:", { near: [30, 0, 15] });   // ["+z:0,0>:1", "+z:0,0>:0"]
```

### Changing the cage

- **`extrude(face | faces, { by, scale?, steps?, id? })`** pushes the faces out and
  returns the new cap's id (a list of cap ids for a list of faces). `by` is a distance
  along the faces' normal (their summed normal for a region), or an `[x, y, z]` offset.
  `scale` (a number, or `[sx, sy, sz]` along the world axes, default 1) sizes the cap
  about its own centre. `steps` (an integer, default 1) cuts the extrude into rings.
  The rings run evenly from the base to the cap.
  The extruded faces are gone afterwards; their id names the cap and sides' family.
  A region must be edge-connected and have one boundary loop: a region with a hole
  throws. An `id` must be a non-empty string without `~`, and may not be an id in use
  or head a family in use (an id that an existing `<id>:` or `<id>.` id starts with).
- **`steps` as a list** gives each ring its own scale: `steps: [1.1, 1, 0.92]`, each entry
  a number or `[sx, sy, sz]`. Each ring is the one before it, moved one step (`by` over
  the number of entries) and scaled about its own centre. With numbers as entries this is
  the same as three extrudes of a third of `by`, the first scaled 1.1 and the last 0.92.
  A list is never read as a scale, even with three entries. `scale` and a `steps` list
  together are an error.
- **`move(face | faces, [x, y, z] | distance)`** moves the faces' points. A point shared
  with a neighbour moves once, so the neighbours stretch to follow. A number moves the
  points that far along the faces' normal (their summed normal for a region), by the rule
  `extrude` uses for a number `by`. Faces whose normals cancel out, such as two opposite
  sides, need an `[x, y, z]` offset.
- **`scale(face | faces, s, { about? })`** scales the faces' points by `s` (a number or
  `[sx, sy, sz]`) about the point `about`. Omitted (or `null`), it is the points' mean;
  under a mirror, for faces with an edge on the plane, the mean of the faces and their
  reflections, on the plane.
- **`rotate(face | faces, { axis, deg, about? })`** turns the faces' points by `deg`
  degrees about a line. `axis` is `"x"`, `"y"`, `"z"` or an `[x, y, z]` direction, and the
  turn is right-handed (a positive angle about `"x"` turns +Y toward +Z). The line passes
  through `about`, which defaults to the points' mean, so a bare `rotate` tilts a face
  where it stands. A later `extrude` with a distance `by` follows the face's new normal:
  this is how a limb turns a corner or bends with a slider (see "Recipes").
- **`crease(face | faces, other?)`** keeps the border of the face (or of the region the
  faces make) as a hard edge of the smooth surface. With `other` (a face or faces), only
  the edges the two share are creased. Everything else stays smooth. The mark stays on
  those edges: extrude the face afterwards and the crease is at the base of the extrusion.
  Under a mirror, a region with an edge on the plane is creased together with its
  reflection, so no crease is left on the plane.

The read methods change nothing:

- **`centroid(id)`** is the mean of the face's four corners. **`normal(id)`** is its unit
  normal, pointing out.
- **`size(id)`** is `[u, v]`: the face's extent along its first in-plane axis (the mean
  length of edges 1 and 3), then along its second (edges 0 and 2).
- **`faces(prefix?, { facing?, near? })`** lists the ids that start with `prefix` (every
  id when omitted). `facing` is `"+x"`, `"-x"`, `"+y"`, `"-y"`, `"+z"`, `"-z"` or an
  `[x, y, z]` direction. It keeps only the faces whose normal is within 45° of it. `near`
  is a point `[x, y, z]`. It orders the faces by the distance from each face's centroid,
  nearest first. Either may be given alone. `faces` works after `skin` too.
- **`bounds()`** is `{ min, max }` of the cage's points (the surface lies inside it).

```js
bar.size("arm.s0");   // [4, 20]
bar.move("arm", [0, 0, 5]);
bar.centroid("arm");   // [-32, 0, 5]
bar.scale("arm", 0.5);
bar.size("arm");   // [10, 10]
bar.bounds();   // { min: [-32, -10, -10], max: [30, 10, 15] }
bar.rotate("arm", { axis: "y", deg: 90 });
bar.normal("arm").map(Math.round);   // [0, 0, 1]
bar.extrude("+y:0,0", { by: 6, steps: [1.1, 1, 0.92], id: "lug" });   // "lug"
bar.faces("lug.2.");   // ["lug.2.s0", "lug.2.s1", "lug.2.s2", "lug.2.s3"]
bar.move("lug", 2);
bar.centroid("lug");   // [-10, 18, 0]
```

### Posing a cage with limbs: `skin`

`rotate` bends one place in a cage by hand. A finger, a tail or a hand has joints, and a
`limb` from `partforge/kinematics` poses them. For a body like that, build the cage
straight and make one call: `cage.skin(limbs)` moves each point of the cage with the
limbs near it. You name limbs and faces, never points.

- **Use `skin`** when a limb's joints bend the body: several joints along one limb,
  several limbs on one body, or a Pose-mode handle that drags a limb.
- **Use `rotate`** to shape the cage, and for one bend that a slider drives directly
  ("A bend a slider drives", under "Recipes").

The steps:

1. Build the whole cage in the limbs' rest pose, the shape `limb.pose({})` gives. That
   is every joint at 0, except a joint whose range leaves 0 out: it rests at the value
   in its range nearest 0.
2. Give each limb `r`: its radius at each joint, then at its tip. `r` decides which
   points follow the limb.

A limb for a cage is easiest to place from `points` read off the cage at rest: each
joint where it sits in the body, then the tip ("A limb from joint points" in
`docs/domains/kinematics.md`). The worked hand below does that for every digit.
3. Pose the limbs in `derive`, and call `c.skin([...])` last in the cage code. Then
   `k.subdiv(c)`.

```js
// An arm: a box, ten 6 mm rings straight up, and a tapered end.
const stalk = (make) => {
  const c = make({ box: { size: [20, 20, 20] } });
  let cur = "+z:0,0";
  for (let i = 0; i < 10; i++) cur = c.extrude(cur, { by: 6, id: `ring${i}` });
  c.extrude(cur, { by: 5, scale: 0.6, id: "end" });
  return c;
};
const arm = limb("arm", {
  at: [0, 0, 25], toward: [0, 0, 1], bendToward: [0, -1, 0],
  joints: [{ name: "elbow", range: [0, 90] }, { name: "wrist", range: [0, 60] }],
  lengths: [30, 20], r: [15, 15, 15],
});
const armPose = arm.pose({ bend: { elbow: 60, wrist: 40 } });
const bentArm = stalk(cage);
const armReport = bentArm.skin(armPose);
armReport.limbs;   // { arm: { points: 48, full: 40 } }
armPose.report.tip;   // [0, -45.677, 36.527]
bentArm.centroid("end").map((v) => Math.round(v * 1000) / 1000);   // [0, -45.677, 36.527]
bentArm.centroid("-z:0,0");   // [0, 0, -10]
```

The rings are at z = 10, 16, 22 and so on, and the joints at z = 25 and 55, each between
two rings. The limb's tip is the end cap's centre, so the two agree when bent. The box's
base is more than 1.5 radii from the limb's line, so it stays where it was built.

**Which points follow a limb.** At rest a limb is a line: its joints in order, then its
tip. A point follows the limb when both of these are true:

- **It is near.** Within the limb's radius at the nearest spot on the line, it follows
  fully. From 1 to 1.5 radii its pull fades to nothing. Past the tip, the tip's radius
  holds.
- **It can see the limb.** The straight line from the point to that nearest spot crosses
  no face of the cage. This keeps a finger's points from following the finger beside it:
  the two are near, but faces are between them.

A point that two limbs pull lands between the places each would give it, by how hard
each pulls (pulls that add up to more than 1 are scaled down to 1). A point that no limb
pulls fully keeps the rest of its weight on the body, which does not move.

**How a point turns.** Along the limb, a point takes a share of each joint's angle. The
share is 0 before the joint and 1 after it, and rises smoothly across `blend` mm centred
on the joint, measured along the limb. The point then turns about each joint by its
share of that joint's angle, last joint first. A turn keeps a bent joint's thickness,
where mixing the bent and straight positions would pinch it. `blend` defaults to the
limb's radius at the joint. Give one number for every joint, or set joints by name:
`{ blend: { "arm.elbow": 24 } }`. A joint left out takes the default.

**A joint that is never 0 is a fixed tilt.** A joint whose range is one value, such as
`[30, 30]`, always has that bend. The limb rests with it, so build the cage along the
tilted line. It turns no point, and the joints after it bend from the tilted line.

```js
const leaning = limb("leaning", {
  at: [0, 0, 25], toward: [0, 0, 1], bendToward: [0, -1, 0],
  joints: [{ name: "tilt", range: [30, 30] }, { name: "elbow", range: [0, 90] }],
  lengths: [0, 50], r: [12, 12, 10],
});
leaning.pose({}).values;   // [30, 0]
leaning.pose({}).report.tip;   // [0, -25, 68.301]
```

**Two limbs that move apart need a strip of faces between them.** A point near both
limbs follows both, so one limb drags the other with it. With a narrow strip of faces
between them, no point is near both: each edge of the strip goes with its own limb, and
the strip stretches. The `shared` count in the report says how many points two limbs
pull.

```js
// Two prongs on a block. With `strip`, the block is three columns and the middle one is a
// strip; without it, the two prongs share an edge.
const fork = (make, strip) => {
  const c = make({ box: { size: [50, 20, 20], segs: [strip ? 3 : 2, 1, 1] } });
  for (const [name, col] of [["left", 0], ["right", strip ? 2 : 1]]) {
    let cur = `+z:${col},0`;
    for (let i = 0; i < 6; i++) cur = c.extrude(cur, { by: 6, id: `${name}${i}` });
    c.extrude(cur, { by: 4, scale: 0.6, id: `${name}End` });
  }
  return c;
};
const prongs = (x) => ["left", "right"].map((name, i) => limb(name, {
  at: [i ? x : -x, 0, 19], toward: [0, 0, 1], bendToward: [0, -1, 0],
  joints: [{ name: "base", range: [0, 90] }], lengths: [31], r: [14, 12],
}));
const [left, right] = prongs(50 / 3);
const split = fork(cage, true);
split.skin([left.pose({ bend: [70] }), right.pose({})]).shared;   // 0
split.centroid("right1.s1").map((v) => Math.round(v * 1000) / 1000);   // [16.667, -10, 19]
const [joinedLeft, joinedRight] = prongs(12.5);
const joined = fork(cage, false);
joined.skin([joinedLeft.pose({ bend: [70] }), joinedRight.pose({})]).shared;   // 26
joined.centroid("right1.s1").map((v) => Math.round(v * 1000) / 1000);   // [12.5, -9.632, 17.507]
```

With the strip, the right prong's palm side (`right1.s1`) stays where it was built while
the left prong bends 70°. Without it, the right prong's base is dragged 1.5 mm down.

**Setting weights yourself: `set`.** The automatic weights are right for most points.
Where they are not, `set` is a list of `{ faces, follow?, turn? }` entries, applied in
order to the points of the named faces:

- `follow` is which limbs pull those points, and how hard (0 to 1), by limb name. It
  replaces the automatic pulls. What the limbs leave under 1 stays with the body. A sum
  over 1 is an error.
- `turn` is those points' share of a joint's angle, by joint name (`"left.base"`). It
  replaces the automatic share for that joint only.
- A point in two entries takes the later one, key by key.

```js
const held = fork(cage, true);
const heldReport = held.skin([left.pose({ bend: [70] }), right.pose({})], {
  set: [
    { faces: ["+z:1,0"], follow: { left: 0.5, right: 0.5 } },   // the strip shared evenly
    { faces: held.faces("left0."), turn: { "left.base": 0 } },   // the ring below the joint holds still
  ],
});
heldReport.faces["+z:1,0"];   // { follow: { left: 0.5, right: 0.5 } }
held.centroid("left0.s1").map((v) => Math.round(v * 1000) / 1000);   // [-16.667, -10, 13]
```

**The report.** `skin` returns what it decided, as plain data:

- `limbs.<name>`: `{ points, full }`, how many points the limb pulls, and how many it
  pulls fully. Few full points means `r` is too small for the body's thickness.
- `shared`: points pulled by more than one limb. Between two limbs that move apart it
  should be 0 (add a strip of faces).
- `still`: points no limb pulls. These are the body that holds still.
- `faces.<id>.follow`: the mean pull of each limb over the face's points. A face left
  out is wholly still. Read a face here to check that it follows the limb you meant.

```js
armReport.faces["ring0.s0"];   // { follow: { arm: 0.509 } }
armReport.faces["ring5.s0"];   // { follow: { arm: 1 } }
"-z:0,0" in armReport.faces;   // false
```

**Checking the sizes.** `partforge measure` lists every posed limb under `limbs`. Each
joint has its bone's length and the body's width and depth at that joint. Compare the
lengths with the real thing, and check that the body is the size you meant at each joint.
The cut is square to the joint's aim, which is the bone's direction unless a `toward` aims
the joint another way. The width is measured along the joint's bend axis, and the depth across it. A joint
inside a hollow body reads the innermost outline round it, which is the cavity's.

**Errors.** Each names the limb, the joint or the face:

```text
skin: limb "arm" has no r — give the limb its radii
skin: limb "arm" pulls no point of the cage: its rest line is 50.7 mm from the nearest point. Check its at and toward, or its r
skin: set[0].follow names "lefft", which is not one of these limbs: left, right
skin: set[0].follow adds up to 1.3 for face "+z:1,0" — at most 1
skin: set[0].turn names "left.bse", which is not a joint of these limbs: left.base, right.base
skin: set[0].turn names "left.base" for face "-z:0,0", whose points limb "left" does not pull — give the entry a follow, or name a face the limb pulls
skin: unknown option "blends" — skin takes blend and set
cage: extrude after skin — skin is the last change to a cage
skin: a mirrored cage cannot be skinned yet
skin: limb "index" has a parent — skin takes limbs in part coordinates for now
```

- **No `r`**: add `r` to the limb, one radius per joint and one for the tip.
- **Pulls no point**: the limb's rest line is not inside the cage. Check its `at`,
  `toward` and `lengths` against the cage at rest, or make `r` larger.
- **A name that is not a limb or a joint**: use the limb's name, and a joint as
  `"<limb>.<joint>"`.
- **Adds up to more than 1**: lower the pulls in that `follow` entry.
- **A `turn` on a face no limb pulls**: give the entry a `follow` for that limb too, or
  name a face the limb reaches.
- **A change after `skin`**: `skin` is the last change to a cage. Its weights were worked
  out from the cage at rest, so do every `extrude`, `move`, `scale`, `rotate` and
  `crease` first. A second `skin` is also refused: pass every limb in one call. Reading
  the cage after `skin` (`centroid`, `normal`, `size`, `faces`, `bounds`) gives the posed
  values.
- **A mirrored cage, or a limb with a `parent`**: not supported yet. Build the cage
  without `mirror`, and give each limb in part coordinates (no `parent`).

A posed cage that passes through itself is found by `k.subdiv`, as before, and the error
names the faces.

**Modelling rules.** These came from the cage hand:

- **A strip of faces between two limbs that move apart** (above). The hand's palm is
  seven columns across: four fingers and a narrow strip between each pair.
- **A ring of points on each side of the line a joint bends on, never on it.** Put each
  joint between two rings. A ring on the joint's line creases when the joint bends.
- **A sharper bend needs a longer `blend`**, or the inner side of the bend folds. A rule
  of thumb: `blend` at least 1.5 × the distance from the joint to the inner surface × the
  angle in radians. A finger's 90° knuckle 6 mm behind the palm's surface needs about
  14 mm.
- **A limb's first bone can start inside the body**, so the body bends with it: a
  finger's base knuckle inside the palm, a thumb's first bone from the wrist. The points
  near that bone follow it, and the body around them bends too.


### Creases

A cage is smooth everywhere unless you say otherwise. `crease` marks where it is not:

- A creased border is a sharp edge that still curves along its length. Crease one face of
  a box and that face becomes flat with a rounded outline and a hard rim.
- A point where three or more creased edges meet is a sharp corner. Crease two faces that
  share an edge and the ends of that edge are corners; crease every face of a box and the
  result is the box itself.
- Each crease shades hard and draws an edge line, like an edge of a mechanical part. The
  skin between creases shades smooth, as before.

```js
const puck = cage({ box: { size: [30, 30, 10] } });
puck.crease("+z:0,0");
puck.crease("-z:0,0");
puck.snapshot().creases.length;   // 8
```

That is a pebble with a flat, hard-rimmed top and bottom and a smooth wall.

A crease does not have to close a loop. `crease(a, b)` marks only the edges that `a` and
`b` share, and where that run of edges stops, the crease fades into the smooth surface.
`b` may name reflected (`~`) faces, which is how a ridge is laid along the mirror plane:

```js
const trout = cage({ box: { size: [40, 16, 12], segs: [2, 2, 1] }, mirror: "xz" });
trout.crease(["+z:0,1", "+z:1,1"], ["+z:0,1~", "+z:1,1~"]);
trout.snapshot().creases.length;   // 2
```

A crease follows the borders of cage faces, so to crease along a line, give the cage an
edge there first (`segs`, or an `extrude`). A crease along a line where the surface does
not bend (down the middle of a flat face) changes nothing and draws no line. There is no
partly sharp crease: for a tight but rounded edge, add a short `extrude` step beside it.

### Mirror

With `mirror`, the cage stays whole and symmetric through the plane:

- **You change the positive half only.** A changing method (`extrude`, `move`,
  `scale`, `rotate`) takes positive-side ids, and the same change is made to the reflected faces
  at once. Every face on the far side is named after its positive twin plus `~`
  (`+y:0,0>~`). The far box side has no ids of its own: under `mirror: "xz"` there are
  no `-y:` ids (its faces are `+y:0,0~`, `+y:1,0~`, …), and on a side the plane cuts,
  the far half is named the same way (there is no `+x:0,0`; that face is `+x:1,0~`).
  You can read a `~` id, but you cannot change one. So `faces` with `facing` can return
  `~` ids: under `mirror: "yz"`, `facing: "-x"` returns only far-side faces. To change
  one side, leave the `~` ids out first, with `.filter((id) => !id.endsWith("~"))`. The
  mirror follows.
- **`segs` across the plane must be even**, so the plane falls on a row of points.
- **A point on the plane stays on it.** It keeps only the in-plane part of a move,
  scale or rotate. So a face with an edge on the plane does not turn rigidly: its plane
  points stay put and the face stretches.
- **A reflected face turns the opposite way.** `rotate` turns the positive faces as
  asked and sets the far side to their reflection. Its default `about` is the positive
  faces' own mean. Keep a turned face on its own side of the plane: one swung across
  it passes through its reflection.
- **A face or region with an edge on the plane grows across it as one region** with its
  reflection, so no wall is left on the plane: a dorsal fin on the middle of a back is one
  fin, not two. Its caps are the positive caps and their `~` twins. Its sides are
  numbered from the positive edge that leaves the plane, counter-clockwise seen from
  outside; each far side takes its twin's number plus `~`.

```js
const fish = k.cage({ box: { size: [60, 30, 20], segs: [4, 2, 1] }, mirror: "xz" });
fish.faces("+x:");   // ["+x:1,0~", "+x:1,0"]
fish.faces("-y:");   // []
const pec = fish.extrude("+y:0,0", { by: 12, scale: 0.7 });
fish.centroid(`${pec}~`)[1] === -fish.centroid(pec)[1];   // true
fish.move("+z:1,1", [0, 0, 4]);
fish.centroid("+z:1,1~");   // [-7.5, -7.5, 14]
fish.extrude(["+z:2,1", "+z:3,1"], { by: 6 });   // ["+z:2,1>:0", "+z:2,1>:1"]
fish.faces("+z:2,1>.");
// ["+z:2,1>.s0", "+z:2,1>.s1", "+z:2,1>.s2", "+z:2,1>.s3",
//  "+z:2,1>.s3~", "+z:2,1>.s2~", "+z:2,1>.s1~", "+z:2,1>.s0~"]
```

### The surface: `k.subdiv`

`k.subdiv(cage)` reads the cage when it is called. A later change to the cage changes
no solid already built, so you can build, change and build again.

- **The surface lies inside the cage.** It passes near the cage's points but not through
  them, and rounds every corner. A cube with one face per side becomes a ball about 84%
  as wide. More faces near an edge pull the surface toward it: with two faces per side,
  the middle of each side stays flat and keeps the cube's full width.
- **Preview and print lie on the same surface.** They differ only in facet size. The
  build picks the lowest subdivision level whose facets lie within the quality's
  tolerance of the surface: 0.2 mm for preview, 0.05 mm for print. The levels run from
  1 to 5, and no level past 200,000 triangles for preview or 1,500,000 triangles for
  print is chosen. When no level meets the tolerance, the body still builds with the
  finest level allowed and a build warning (below). The warning names the remedy: when
  level 5 is not fine enough (a large body with few faces), split the cage into more
  faces; when the triangle limit stops the level, use fewer, larger faces.
- **A cage has at most 2,000 faces.**
- **It shades smooth** and takes every ordinary `Solid` op afterwards. A flat to print
  on is an ordinary `cut` with a box.
- **A drag that moves the cage's points follows the pointer.** While a slider or a Pose-mode
  handle drag changes only where the cage's points are (a `rotate` angle, an extrude length)
  or a stroke's depth or height, the viewer re-poses the last exact mesh from the moved
  points, with no build. The exact build replaces it after a 150 ms pause or on release, and
  the drag's commit is reported once, after that build. This needs a build that smooths
  cages with no creases and asks no geometry question of a solid (reading the cage is fine),
  and a `place()`, if any, that only moves the body. A `cut` with a plain solid is fine
  while its numbers stay the same during the drag. A cut placed from a cage value that moves
  with the pose changes the build's shape, so every move rebuilds. During the drag a cut
  face is not recut (its rim rides the skin), and shading at a sharply bent joint can differ
  slightly, until the exact build lands. This is not the approximate bend of a `k.implicit`
  drag ("Dragging a pose"): the re-posed skin lies on the smooth surface of the moved cage.
  The cage's points may come from a data file (`k.data`), and `label` on the body or on a
  piece of it changes nothing here.
- **A body made of several cages follows the pointer too.** Smooth each cage, join them
  with `k.union`, then cut the result with plain solids if you need to: a head and its
  two rows of teeth, for example. The rules above hold for every cage, and these too:
  - At most 8 cages in one sub-part.
  - Do not move a body after `k.subdiv` (`translate`, `rotate`). Move the cage's points
    before it.
  - Join only smoothed cages. A plain solid joined on (a box, a sphere) makes every move
    rebuild.
  - Smooth the cages in the same order at every slider value. If a value swaps two cages
    with the same faces, the drag can show them swapped until the exact build lands.

  During the drag each cage moves alone, so the seam where two cages meet can open or
  overlap a little. It is exact again when the drag pauses. A cage that starts wholly
  inside another is not drawn during a drag, even when the drag moves it out through the
  skin; the exact build shows it.
- **The same drag works on a cached preview** (`mountPreview({ glb, part })`, a public forge
  page). A preview file written by partforge 0.202.0 or later stores, for a body of one cage
  that takes this fast path, where each vertex sits on the smooth surface. A Pose-mode
  handle that moves only the cage's points then shows on the preview and re-poses the body
  there, with no kernel and the same limits: it stops at the last pose in which the body
  does not pass through itself. A preview has no exact build, so the last pose drawn stays
  on screen after release. The re-posed body is drawn without its edge lines until it
  returns to the pose the file was built at. The handles stay hidden on a preview file from
  an older version, on a body made of several cages or with strokes, on a body whose build
  reads a data file (`k.data`), and on a part with a `collisions` block that keeps pieces
  solid in Pose mode (the preview checks collisions against the file's mesh only).
  `partforge measure` answers for a file this version writes. So it lists such handles under
  `preview handles:` as shown, unless the part's collisions hide them.
- **Anything else rebuilds the whole body on each move**: a piece unioned onto the body that
  is not a smoothed cage (eyes, nails), a fillet or chamfer on it, a creased cage, a change
  to a cage's faces (an extrude count, `steps`), a change to a stroke other than its depth
  or height ("Drawing on the surface"), `setParams`, an animation and the print tier. The
  rebuild is fast for a small cage: the whale below rebuilds in well under a second at print
  quality. A large cage, such as the hand below, takes longer.

To keep a drag fast:

1. Place a print flat from the cage or from constants, not from the solid's
   `boundingBox()`, and keep its numbers the same at every pose.
2. Bend and reshape with moves of points (`rotate`, `move`, `scale`) that the slider
   drives. A parameter that changes the number of faces (an extrude count, `steps`)
   rebuilds on each move.
3. Union only smoothed cages into the body. Draw nails and folds as strokes ("Drawing on the
   surface"). Make eyes or other added pieces cages too, or give them their own sub-part:
   each sub-part is checked alone, so the body still follows the pointer (the added piece
   rebuilds when the drag changes it). Or accept a rebuild on each move.
4. Give slow work a sub-part of its own: a sculpted surface computed point by point (hair,
   fur, bark). The viewer dry-runs a build to see whether it can follow a drag, and stops
   doing so for a sub-part whose own code takes about a second. That sub-part then rebuilds
   off the page, and the others still follow. Read only the parameters the piece needs, one
   by one: a spread of `p` reads them all, so every slider rebuilds it.

```js
const smoothBox = (segs) => k.subdiv(k.cage({ box: { size: [20, 20, 20], segs } })).boundingBox();
Math.round(10 * (smoothBox([1, 1, 1]).max[0] - smoothBox([1, 1, 1]).min[0])) / 10;   // 16.8
smoothBox([2, 2, 2]).max[0];   // 10
```

### Drawing on the surface

`k.subdiv(cage, { detail })` draws on the smooth skin: wrinkles, creases, tendons, nails,
scales. Do not model these in the cage: the mesh is made finer near each stroke, so the cage
stays coarse. `detail` is a list of at most 500 strokes, of three kinds:

| kind | needs | may take | draws |
| --- | --- | --- | --- |
| `fold` | `path`, `width`, `depth` | `rim`, `from`, `fade`, `wobble`, `name` | A soft-edged V groove with raised lips. |
| `soft` | `path`, `width`, `height` | `from`, `fade`, `wobble`, `name` | A rounded ridge: a tendon, a pad. Negative: a wide hollow. |
| `panel` | `path`, `height` | `edge`, `from`, `name` | The whole area inside the path, raised, or sunk if negative. |

- **`path`** is a list of `[x, y, z]` points (mm) in the cage's own coordinates, with a
  smooth curve through them. Two points make a straight line. A panel takes three or more
  and closes itself: do not repeat the first point. `centroid` gives positions on the cage.
  The smooth body is smaller, most of all near a rounded end, so stay a few mm inside there.
- **`from`** is the side you look from: `"+x"` to `"-z"`, or an `[x, y, z]` direction. Each
  point slides in from that side onto the first skin it meets, so its coordinate along
  `from` is ignored: with `"+y"`, write `[x, 0, z]`. Without `from`, a point goes to the
  nearest place on the skin.
- **Sizes** are in mm. `width` is the full visible width. `depth` is 0 or more. `edge` is how
  wide a panel's border is (default 0.35).
- **Shares.** `fade` is the part of the length that tapers at each end (0 to 0.5, default
  0.4). `rim` is how far a fold's lips rise, as a share of its depth (0 to 1, default 0.35).
  `wobble` makes the width, depth and line uneven (0 to 1, default 0), the same way in every
  build.
- **Where strokes meet,** soft strokes add up first, and folds and panels are drawn on the
  result. Where folds cross, the deepest wins. No fold shows inside a panel.
- **`name`** is what messages call the stroke. A cage's `mirror` does not mirror strokes:
  write both sides.

**Keep strokes wide and shallow.** This decides whether they look like skin or like knife
cuts, and nothing warns you:

- **Fold:** depth about a tenth of the width for skin, a quarter for a sharp crease, never
  over a third. For a deeper fold, make it wider. On a life-size hand or face, folds are 2 to
  8 mm wide, mostly 3 to 5. The narrowest folds set the triangle count.
- **Soft stroke:** height about a twentieth of the width, never over a fifth, and mostly 8
  to 30 mm wide. Make its path longer than its width, or it makes a shelf.
- **Sharp line in soft skin:** lay a narrow fold on a low soft pad.

**Smallest sizes that print.** On a life-size FDM test piece (0.4 mm nozzle, upright walls),
folds of `width` 1.7 and `depth` 0.25 could be seen. Finer ones are untested. A panel edge
0.15 mm high was the hardest line to see: make a nail's step two print layers or more, or lay a fold
round it.

Keep the cage's faces near square under folds.

**On a cage posed with `skin`, pass the unposed cage as `on`.** Write the paths for the
straight body: each stroke then stays on its own patch of skin at every pose. `on` must have
the same faces and creases as the cage you build, so make both with one function. Reshape a
cage before `skin`, not after. Without `on`, the strokes slide over the skin as it moves
(lint: `subdiv-strokes-need-on`).

Here is the arm of the `skin` section as a fingertip. Its back faces +Y:

```js
// `from` is "+y" or "-y", so y is ignored.
const line = (...points) => points.map(([x, z]) => [x, 0, z]);
const fingerDetail = (wrist) => {
  const fold = (name, width, depth, path, from = "+y") =>
    ({ kind: "fold", name, from, path, width, depth, wobble: 0.2 });
  const soft = (name, width, height, path) =>
    ({ kind: "soft", name, from: "+y", path, width, height });
  return [
    // The knuckle: a soft pad, one main crease broken in two, and finer ones beside it.
    soft("knuckle pad", 13, 0.7, line([0, 47], [0, 63])),
    fold("main left", 2.6, 0.36, line([-7, 55.6], [-3, 55], [1.5, 55.1])),
    fold("main right", 2.4, 0.3, line([-1.5, 54.2], [3, 54.3], [7, 55])),
    fold("fine low", 2, 0.26, line([-4.5, 52], [0, 51.5], [5.5, 52.1])),
    fold("fine high", 2, 0.25, line([-6, 58], [-1, 57.5], [4, 57.8])),
    // The inside of the joint: shallower as the joint closes, and gone at full bend.
    fold("inside", 2.6, 0.36 * (1 - wrist / 60),
      line([-6, 55.4], [0, 54.8], [6, 55.2]), "-y"),
    // The nail: one panel, and one soft stroke round its base for the skin beside it.
    soft("nail fold", 3.4, 0.35,
      line([-4.8, 69], [-4.6, 64.5], [0, 62], [4.6, 64.5], [4.8, 69])),
    { kind: "panel", name: "nail", from: "+y", height: 0.35,
      path: line([-3.6, 65], [0, 63.6], [3.6, 65], [3.4, 70], [0, 71.4], [-3.4, 70]) },
  ];
};
const drawnFinger = (k, bend) => {
  const posed = stalk(k.cage);
  posed.skin(arm.pose({ bend }));
  return k.subdiv(posed, { on: stalk(k.cage), detail: fingerDetail(bend.wrist) });
};
drawnFinger(k, { elbow: 60, wrist: 40 });
```

**To make folds look natural:** draw the soft shapes they sit on first. Space the folds
unevenly, and set finer, shallower ones beside a main one. Break a long line into two or three
that overlap a little. Give each a `wobble` of 0.2 to 0.5.

**Strokes do not know about the pose.** Folds on the inside of a bend crowd together as it
closes, and can leave thin, sharp ridges. Make their depth fall to 0 at full bend, as
`inside` does above.

**To turn a fold or a soft stroke off,** set its depth or height to 0 and keep it in the list.
A panel at 0 is flat but still hides the folds inside it: to show them, take it out.

**What a drag follows.** Depths, heights and the cage's points follow the pointer. Any other
change (a path, a width, `from`, `on`, the number of strokes) rebuilds on each move.

**A stroke that cannot be drawn does not stop the build.** It gives a build warning:

```text
subdiv: stroke "nail" was left out: point 0 misses the body by 0.84 mm
subdiv: strokes eased where the surface would pass through itself: groove
```

- **Left out**: a point (they count from 0) lies just off the body as seen from `from`. Move
  it inward by the distance given and a little more.
  `it is too short for its fade to show` asks for `fade: 0`, or a line as long as it is wide;
  a wider one is no help. `it is too small for the mesh to show` asks for a wider and longer
  line, or more cage faces there.
- **Eased**: the strokes named are too deep or high for the room there, so they were made
  shallower. Do that yourself, or move them apart. A drag keeps the easing of the
  last exact build, and it settles on release.

A malformed stroke is an error, and names itself: `subdiv: detail[2] ("nail") …`. Lint
reports it as `build-throws`.

**Exports and previews.** STL and 3MF carry the strokes. A STEP file writes a body with strokes
as a mesh, with a note, not as an exact solid. On a cached preview the strokes show, but a handle
that reshapes a body with strokes stays hidden.

### Validity

- **A body that passes through itself** (an extrude pushed back through the body, two
  limbs crossing) is an error at print quality and a build warning at preview. Both
  name the cage faces that cross, so you can find them. A face whose own surface
  crosses is named once, as `-y:1,0 folds through itself`.
- **A drag does not settle on a pose that passes through itself.** A handle stops at the
  last valid pose. A panel slider's thumb can move past it, but the body holds, and the
  value returns to the last valid one. On a body with many cage faces a slider drag checks
  only some of its moves, so a bad pose can show for a moment. The pose the drag pauses or
  is released on is always checked. A preset or a typed value works the same way: when it
  makes the body pass through itself, the controls go back to the last good value.
- **A body that already passes through itself can still be changed.** When a drag starts
  from such a pose, the cage at fault is not checked, so you can drag or type your way out
  of it, and the build's warning stays until you do. The other cages are still checked.
- **Each cage is checked against itself only.** Two cages of one body may overlap, as teeth
  buried in a jaw do, and no check reports it when a drag pushes one through the other.
- **The build has the final word.** The drag's check is coarser than the build's. If
  the exact build after the drag refuses the pose, the params the drag changed go back to
  where the drag began, unless the body already passed through itself there.
- **A body with no volume throws** at both qualities, and so does one turned inside out.
  When it also passes through itself, the error names the crossing instead.
- **Two faces lying exactly flat on each other are not detected.** Keep separate parts
  of the cage apart.
- **To find the poses that do not build**, run `partforge measure <part> --ranges`. It
  builds the part at its defaults, at each slider's ends, with two, three and four
  sliders at an end at once, with every slider at its min, then at its max, and at random
  poses. It lists each pose that throws, and each pose whose body passes through itself.
  Its last line counts the cage faces those messages name. Start with the face named most
  often. A pose that does not build is not always a fault: a drag stops at the last pose
  that builds. It builds at preview quality. A print-quality export can still fail at a
  pose this run passes, because the preview mesh is coarser. See "Which poses do not
  build" in AUTHORING-PARTS.md.

### Recipes

- **A body with a length** (a trunk, a fish, a bottle, a tail) starts from a `spine`:
  one station where the outline changes, 4 to 8 for a creature's trunk. State the
  outline in the stations, then grow the limbs from the span sides. A branch that leaves
  the trunk at an angle (a neck, a leg) is an `extrude` of a span side or an end, with
  `steps` for its own taper.
- **A round body** from a box starts from few faces. A box side with one face across it rounds
  fully; a side with two or more stays flat in the middle. So give `segs` only the faces
  the limbs need (three toes on one end are `segs: [3, 1, 1]`, four fingers
  `segs: [4, 1, 2]`), and keep one face across the thin directions. Then taper the ends:
  `scale` an end's faces to about 0.6 for a rounded heel or nose.
- **A rounder cross-section** on a side that needs several faces: `scale` the side's
  faces toward its middle row before extruding.
- **A limb** is 2 to 4 chained extrudes from one face, each with its own `by` and
  `scale`. Start with a short neck (`scale` about 0.8) so neighbouring limbs stay
  separate. Keep each `by` leaning along its face's normal: a `by` in the face's own
  plane builds a thin blade.
- **A turn** in a limb: `rotate` the cap, then `extrude` by a distance. The extrude
  follows the turned cap. (To turn a square corner, extrude a side face, `<cap>.s<k>`.)
- **A bend a slider drives** is a few short rings, each swung about the centre of the
  face it grew from:

  ```js
  const ringStep = (c, face, by, deg, axis) => {
    const hinge = c.centroid(face);
    const cap = c.extrude(face, { by });
    c.rotate(cap, { axis, deg, about: hinge });
    return cap;
  };
  ```

  Keep each ring to 30° or less and at least a quarter of the limb's thickness long, or
  the inside of the bend folds through itself (a `subdiv:` error). An 80° knuckle is
  three rings.
- **A knuckle or bulge** is a short extrude with `scale` above 1, followed by one with
  `scale` below 1.
- **A tip** is a last short extrude with `scale` about 0.6.
- **One face of a ring**, such as the back of one finger's column: ask for the ring's
  sides that face that way, nearest the column's cap,
  `c.faces("knuckle.2.s", { facing: "+y", near: c.centroid(cap) })[0]`.
- **A flat for printing** is an ordinary boolean `cut` on the result.

### Drag handles on a cage

A handle's `point` is computed in `derive`, which has no kernel. Import `cage` from
`partforge/organic` there: it is the builder `k.cage` calls, with the same options. Write
the cage once as a function of the builder, call it with `k.cage` in `build` and with
`cage` in `derive`, and read a face centre for the handle:

```js
const eel = (make, p) => {
  const c = make({ box: { size: [40, 20, 20] } });
  c.extrude("+x:0,0", { by: p.tail, scale: 0.5, id: "tail" });
  return c;
};
eel(cage, { tail: 12 }).centroid("tail");   // [32, 0, 0]
```

In the part: `derive: (p) => ({ tail: eel(cage, p).centroid("tail") })`,
`build: (k, p) => k.subdiv(eel(k.cage, p))`, and a handle
`{ point: (p, d) => d.tail, params: ["tail"], drag: "axis", direction: [1, 0, 0] }`.
The smooth surface lies inside the cage, so the handle sits just off the skin. Every
handle on a cage, this one and the limb-driven ones below, follows the pointer as a
slider does (see "The surface: `k.subdiv`"), and stops at the last pose in which the body
does not pass through itself.

**A limb that bends, driven by a `limb`.** For a finger, a leg or a tail that bends at
joints, let a `limb` from `partforge/kinematics` decide the angles. Build the cage
straight, pose the limb in `derive`, and skin the cage to it (see "Posing a cage with
limbs: `skin`"). Give the limb one `angles` handle (one per chain, not a handle per
joint). The handle sits on the limb's tip, so put the tip on the cage: make the limb's
tip the centre of the cage's last cap, and put each joint between two rings.

```js
const fingerCage = (make, posed) => {
  const c = make({ box: { size: [20, 20, 20] } });
  let cur = c.extrude("+z:0,0", { by: 4, scale: 0.85, id: "neck" });
  for (let i = 0; i < 9; i++) cur = c.extrude(cur, { by: 6, id: `ring${i}` });
  c.extrude(cur, { by: 6, scale: 0.6, id: "tip" });
  if (posed) c.skin(posed);
  return c;
};
const finger = limb("finger", {
  at: [0, 0, 23],   // the rings are at z = 20, 26, …: each joint sits between two of them
  toward: [0, 0, 1], bendToward: [0, -1, 0],
  joints: [{ name: "base", range: [-10, 90] }, { name: "middle", range: [0, 90] }],
  lengths: [30, 21], r: [13, 13, 13],
});
fingerCage(cage, null).centroid("tip");   // [0, 0, 74]
const fingerPose = finger.pose({ bend: { base: 20, middle: 40 } });
fingerPose.report.tip;   // [0, -28.447, 61.691]
fingerCage(cage, fingerPose).centroid("tip").map((v) => Math.round(v * 1000) / 1000);   // [0, -28.447, 61.691]
```

Straight, the limb's tip is the tip cap's centre, and bent, the two still agree: the tip
cap is past every joint's `blend`, so it takes each joint's whole turn. In the part, with
`knuckle` and `curl` params:
`derive: (p) => ({ finger: finger.pose({ bend: { base: p.knuckle, middle: p.curl } }) })`,
`build: (k, p, d) => k.subdiv(fingerCage(k.cage, d.finger))`, and a handle
`{ on: "finger", drag: "angles", params: ["knuckle", "curl"] }`. Drag the fingertip and
the drag solves `knuckle` and `curl`. It stops at each joint's `range`. Keep the ranges
inside the poses that build: a cage may not pass through itself, so stop a joint before
the limb reaches the body or another limb. Give the handle `joints` (`{ base: "knuckle",
middle: "curl" }`) and each named joint gets its own rotate ring.

On a mirrored cage, give a side feature a second handle at the reflected point with the
same `params` (for `mirror: "xz"`, `point: (p, d) => [d.fin[0], -d.fin[1], d.fin[2]]`).
Either one can then be grabbed, and both sides follow, because both write the same
parameters.

A click on a cage body opens the controls for that area, not for the whole body. Each
`extrude`, `move`, `scale` and `rotate` records the parameters read since the cage call before it
against the faces it made or reshaped, and a face made by an `extrude` also keeps those of
the face it grew from. So read a feature's parameters in the call that shapes it
(`c.extrude(face, { by: p.finHeight })`) and a click on the fin offers the fin's settings.
A parameter that a handle drags is in that list too.

### Cage errors

Every cage method throws a `cage: ` error that names the problem, and leaves the cage as
it was. These are the common ones:

```text
cage: face "+x:0,0" was extruded; it is now +x:0,0>
cage: no face "+y:9,0"; nearest: +y:1,0, +y:2,0, +y:3,0, +y:1,0~, +y:2,0~, +y:3,0~, +y:0,0>, +y:0,0>.s0
cage: face "+z:1,1~" is a reflected face; change "+z:1,1" and the mirror follows
cage: mirror "xz" needs an even box.segs count across the plane, not 1
cage: region [+y:1,0, +y:3,0] is not edge-connected
cage: region [+z:0,0, +z:1,0, +z:2,0, +z:0,1, +z:2,1, +z:0,2, +z:1,2, +z:2,2] has a hole; extrude it in pieces
cage: id "+y:0,0>" is already in use (by "+y:0,0>")
cage: box.segs make 5400 faces, more than MAX_CAGE_FACES (2000)
cage: rotate axis must be "x", "y", "z" or a non-zero [x, y, z], not "up"
cage: box.segs[0] widths add up to 9, not the box's size 10
cage: mirror "yz" needs box.segs[0] widths that read the same from both ends
cage: extrude takes scale or a steps list, not both
cage: extrude steps[1] 0 makes a ring edge shorter than 0.000001 mm; use a larger scale for that step
cage: move by a number, but the faces' normal sums to zero length; give [x, y, z]
cage: faces facing must be "+x", "-x", "+y", "-y", "+z", "-z" or a non-zero [x, y, z], not "up"
cage: faces has no option "towards"
cage: give box or spine, not both
cage: spine needs at least two stations, each { at: [x, y, z], size: [width, height] }
cage: spine[1].size must be [width, height], two positive finite numbers (mm), not 20
cage: spine[1] is at the same point as spine[0]
cage: mirror "xz" needs every spine station on one plane of constant y; spine[1].at[1] is 4, spine[0].at[1] is 0
cage: mesh is not closed: the edge between points 0 and 1 has one face (f0)
cage: mesh faces wind inward (its volume is negative); list each face's points counter-clockwise seen from outside
```

`k.subdiv` throws or warns with `subdiv: ` messages:

```text
subdiv: the body passes through itself between -x:0,0 and +x:0,0>.s3; -x:0,0 and +x:0,0>.s0; -x:0,0 and +x:0,0>.s2; -x:0,0 and +x:0,0>.s1
subdiv: the body has no volume
subdiv: expected a cage from k.cage(...)
```

and, when the tolerance cannot be met, it warns
`subdiv: the surface is within <n> mm of smooth, not the <tolerance> mm this quality asks for — split the cage into more faces (more segs, or more steps on an extrude)`
when level 5 is not fine enough, or
`subdiv: the surface is within <n> mm of smooth, not the <tolerance> mm this quality asks for — use fewer, larger cage faces`
when the triangle limit stops the level.

### Worked example: a whale

`src/parts/organic-whale.js` builds a whale from one cage, mirrored through Y = 0. The
nose points to -X and the back to +Z. Every cage position is a function of the params:
`length` scales every size, and `tailLift` (in mm, not scaled) raises only the last two
tail rings, so the body ahead of the tail keeps its shape.

```js
const CAGE_LENGTH = 124;

function whaleCage(k, p) {
  const s = p.length / CAGE_LENGTH;
  const v = (x, y, z) => [x * s, y * s, z * s];
  const c = k.cage({ box: { size: v(60, 30, 26), center: [0, 0, 0], segs: [4, 2, 2] }, mirror: "xz" });
  const positive = (prefix) => c.faces(prefix).filter((id) => !id.endsWith("~"));
  // Round the cross-section: pull each side's outer rows in toward its middle row.
  c.scale(positive("+y:"), [1, 1, 0.75]);
  c.scale(positive("+z:"), [1, 0.75, 1]);
  c.scale(positive("-z:"), [1, 0.75, 1]);
  // Head: two short extrudes forward, each narrower.
  const head = c.extrude(["-x:1,0", "-x:1,1"], { by: 8 * s, scale: [1, 0.8, 0.85], id: "head" });
  c.extrude(head, { by: 5 * s, scale: [1, 0.7, 0.7], id: "nose" });
  // Tail stock: three extrudes back, each narrower. tailLift raises only the last two, so
  // the body ahead of the tail keeps its shape.
  const t1 = c.extrude(["+x:1,0", "+x:1,1"], { by: v(18, 0, 1), scale: [1, 0.6, 0.6], id: "tail1" });
  const t2 = c.extrude(t1, { by: [16 * s, 0, p.tailLift / 2], scale: [1, 0.6, 0.6], id: "tail2" });
  c.extrude(t2, { by: [8 * s, 0, p.tailLift / 2], scale: [1, 0.8, 0.8], id: "tail3" });
  // Flukes: the last tail step's two +Y sides, pushed out and back and flattened.
  const fluke = c.extrude(["tail3.s1", "tail3.s2"], { by: v(4, 12, 0), scale: [1.2, 1, 0.3], id: "fluke" });
  c.extrude(fluke, { by: v(8, 12, 0), scale: [0.6, 1, 0.7], id: "flukeTip" });
  // Dorsal fin: the back face over the tail root, which has an edge on the mirror plane,
  // so it grows across it as one fin; swept back and thinned.
  const fin = c.extrude("+z:3,1", { by: v(2, 0, 5), scale: [0.6, 0.7, 1], id: "fin" });
  c.extrude(fin, { by: v(5, 0, 4), scale: [0.5, 0.35, 0.6], id: "finTip" });
  // Pectoral fins: a low side face near the front, swept out, back and a little down.
  const pec = c.extrude("+y:1,0", { by: v(3, 6, -2), scale: [0.7, 1, 0.35], id: "pec" });
  c.extrude(pec, { by: v(8, 12, -2), scale: [0.6, 1, 0.6], id: "pecTip" });
  return c;
}
```

The part builds `k.subdiv(whaleCage(k, p))` and cuts a flat under the belly with an
ordinary boolean (1.5 mm deep at the cage's own length, scaled with `length`).
Its cage has 132 faces. It previews at level 2 (4,224 triangles)
and prints at level 4 (67,584 triangles).

The points to copy:

- **Shape the box before extruding.** The three `scale` calls round the body's
  cross-section; extrudes made afterwards start from the rounded rings.
- **Read ids back.** `positive("+y:")` is `faces` with the `~` ids left out; the flukes
  extrude `tail3.s1` and `tail3.s2`, the two sides of the last tail ring that face +Y.
- **Let the mirror do the other half.** One pectoral fin and one fluke are written; the
  dorsal fin sits on a face that has an edge on the plane, so it grows as one fin.
- **Calibrate the length.** The surface lies inside its cage, so the whale's length is
  measured once (`CAGE_LENGTH`) and the params scale from it.

### Worked example: a hand that follows its limbs

`src/parts/cage-hand.js` builds a posable hand from one cage, no mirror, built straight
and posed by one `skin` call. The palm faces -Y, the fingers point to +Z, and the thumb
leaves the +X side. The palm is a box seven columns across: a column per finger and a
narrow strip between each pair. Its top three rings are the base knuckles, inside the
palm as a hand's are. The fingers grow from the knuckle rows, and the thumb grows from
the top of a pad on the +X side, with a short web ring between the pad and the palm.
Each digit is a `limb` posed in `derive`:

- each finger is a limb of four joints, `mcp`, `close`, `pip`, and `dip`, which follows
  `pip` at 0.75. `mcp` is the base knuckle, inside the palm. Its params are `<f>Knuckle`
  (the `mcp` angle, -10° to 90°) and `<f>Curl` (the `pip` angle, 0° to 100°), for `f` in
  `index`, `middle`, `ring` and `pinky`. `close` is a `"spread"` joint of no length at
  `mcp`'s point, after it, that follows `mcp` (`FINGERS`' `close`: -11° on the index, 0°
  on the middle finger, 8° on the ring finger and 24° on the pinky at a full bend). Once
  the knuckle is bent it turns about the line up the hand, so it swings each first bone
  sideways and the middle knuckles of a fist lie side by side, 20 to 22 mm apart, where
  the open hand's fan out 25 to 32 mm. Before `mcp` it would turn about the palm's normal,
  along which a bent finger points, and barely move them. `skin`'s `set` holds each
  finger's column of the palm out of its `close` turn (`turn: { "<f>.close": 0 }`), which
  would swing the column into the strip beside it. The pinky's column takes 0.15 of its
  turn (`carry`): held still, it left a notch between the pinky and the ring finger in a
  fist, and much more folds the strip when the pinky bends alone.
  The ring and little fingers have one more joint, `cup`, low in the palm. It follows the
  later `mcp` joint at a share of its bend (0.05 on both), so the palm folds on that side
  as the hand closes;
- the thumb is a limb from the wrist end of the pad, with four joints. `abduct`
  (`thumbAbduct`, 0° to 70°) swings the thumb forward out of the palm. `oppose`
  (`thumbOppose`, -22° to 98°) turns it about the line up the hand, round to the palm's
  front and across it. 0 is the thumb at rest, already 22° round toward the front as a
  relaxed hand holds it; -22° lays it flat beside the palm. Both aim up the hand. `mcp`
  (`thumbCurl`, 0° to 60°) curls the thumb, and `ip` follows `mcp` at 0.8. These two
  aim down the thumb's own bones.

```js
import { limb } from "partforge/kinematics";
import { cage } from "partforge/organic";

const RING = 5;                     // a knuckle ring's length (mm); three per knuckle
// The palm's seven columns, by their widths across X: pinky, strip, ring, strip, middle,
// strip, index. The strips are 3 mm, so the hand is about 86 mm across the knuckles and the
// fingers lie close together, as a hand's do. The strip beside the pinky is 5 mm: the palm
// folds there, which stretches it further.
const PALM = { size: [81, 26, 90], center: [0, 0, 57], segs: [[14.25, 5, 18, 3, 18.75, 3, 19], 1, 3] };
// The base knuckles: the top `rows` rings of the palm. Each finger's joint is `rise` mm
// above the lowest of them and `depth` mm behind the palm's front face, where a palm creases.
const KNUCKLE = { rows: 3, rise: 4, depth: 5 };
// Per finger: its palm column, its neck out of the palm (mm; the necks draw the arc of the
// finger webs), its splay about Y (degrees, positive toward the thumb side), its three
// bones' lengths past the neck, and its limb's radii (at each joint, then the tip). The
// lengths follow measured finger bones: knuckle to middle joint about 42, 46, 43 and 34 mm
// (the knuckle is 11 mm inside the palm), then 24, 28, 27 and 19, then 23 to 24 to the tip.
// `arch` moves its knuckle [toward the back of the hand, up] (mm): the knuckles sit on an
// arc, the middle finger's highest and furthest back. `flat` is the finger's depth as a
// share of the palm's, so a finger is a little wider than it is deep. `converge` turns the
// way its two outer joints curl toward the thumb side (degrees): curled fingers point at
// the base of the thumb. `cup` is how far its palm bone folds forward, as a share of its
// knuckle's bend. `close` swings the bent finger sideways at its knuckle, by a share of the
// knuckle's bend (degrees at a full bend, positive toward the thumb side): the first bones of
// an open hand fan out, and in a fist they lie side by side, middle knuckles touching.
// `carry` is the share of that turn its column of the palm takes (none unless given).
const FINGERS = {
  index:  { col: 6, neck: 6, splay: 3,  lengths: [17.5, 24, 25.5], r: [18, 18, 17, 17], arch: [0.5, 0],  flat: 0.86, converge: 0, close: -11 },
  middle: { col: 4, neck: 9, splay: 0,  lengths: [18.5, 28, 26.5], r: [18, 18, 17, 17], arch: [0, 0],    flat: 0.86, converge: 3, close: 0 },
  ring:   { col: 2, neck: 6, splay: -4, lengths: [18.5, 27, 26.5], r: [18, 18, 17, 17], arch: [-0.5, 0], flat: 0.84, converge: 7, close: 8, cup: 0.05 },
  pinky:  { col: 0, neck: 3, splay: -2,  lengths: [12.5, 19, 23.5], r: [16, 16, 15, 15], arch: [-3, -1],  flat: 0.76, converge: 2, close: 24, carry: 0.15, cup: 0.05 },
};
// A cupping palm bone starts `z` mm up the hand; its fold is spread over `blend` mm.
const CUP = { z: 30, blend: 44 };
// Surface relief (mm). `head` raises the knuckle on the back of the hand over each finger,
// and `mound` the pad on the palm under it. `pad` pushes out the palm side of each finger
// bone, so the joints between them show as creases; `nail` moves the tip cap toward the
// back, so the tip is flat on the nail side and full on the pad side.
const SHAPE = { head: 1, mound: 1.5, pad: [0.5, 0.5, 1.2], nail: 1.5 };

// The thumb's side: the two lower rows of the +X side push out `web` mm as a ring of soft
// flesh and then on to `pad` mm as the pad, `thick` times the palm's thickness, which swings
// in `tuck` degrees at the wrist: the ball of the thumb is a wedge that runs from the wrist
// out to the thumb's root in one slope, with no step where it meets the palm. The thumb
// grows from the pad's top: it leans out `lean` degrees and toward the palm side `forward`
// degrees, then a short root (scaled by `neck`) and two segments.
// The thumb's limb starts at the wrist end of the pad, `hinge` mm from the middle of the
// pad's root ([toward the palm's middle, toward the palm side]) and `cmc` mm up the palm,
// where a thumb's first bone pivots. It has two joints there: abduction swings the thumb
// forward out of the palm, and opposition turns it about its own direction, round to the
// palm's front and across it. The cage is built with the thumb already `rest` degrees round
// toward the front, as a relaxed hand holds it, so the skin at its base stretches less at
// the far end of its travel. `drop` brings the pad's top [in, down] (mm), which sets the
// length of the thumb's first bone: about 45 mm from its pivot to its middle joint.
const THUMB = {
  pad: 32, web: 10, thick: 1.05, tuck: 24, lean: 23, root: 5, neck: [1, 0.92, 1], forward: 10,
  lengths: [30, 25], follow: 0.8, hinge: [2, 15], cmc: 22, drop: [7, 13], rest: 22, r: [26, 26, 19, 18, 18], base: 60
};
// How long each kind of joint's bend is spread along its digit (mm). A sharper bend needs
// a longer stretch, or the skin on its inner side folds.
const BLEND = { knuckle: 22, curl: 28, tip: 18 };
const PALMWARD = [0, -1, 0];        // the fingers curl toward the palm side
// The thumb curls toward the palm's middle: this direction, turned with the thumb's rest.
const THUMB_CURL = ((a) => [-0.75 * Math.cos(a) - Math.sin(a), 0.75 * Math.sin(a) - Math.cos(a), 0])((THUMB.rest * Math.PI) / 180);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => v.map((x) => x / Math.hypot(...v));
const along = (p, n, d) => p.map((v, i) => v + d * n[i]);
// The part of `v` square to the unit vector `n`: a limb's bendToward for a digit along n.
const squareTo = (v, n) => unit(v.map((x, i) => x - dot(v, n) * n[i]));

// Opposition is measured from the thumb's rest: negative lays it flat beside the palm.
const RANGE = { knuckle: [-10, 90], curl: [0, 100], thumbCurl: [0, 60], thumbOppose: [-THUMB.rest, 120 - THUMB.rest], thumbAbduct: [0, 70] };
const DIGITS = [...Object.keys(FINGERS), "thumb"];
// The flat under the wrist sits this far above the cage's lowest point (mm).
const FLAT_ABOVE = 2.4;
const LABEL = { index: "Index", middle: "Middle", ring: "Ring", pinky: "Pinky", thumb: "Thumb" };

// The palm before anything grows from it: the box, thinner and a little wider at the
// knuckles, the pinky side lower, with a pad on each side of the heel (the thumb's is the
// bigger one).
const palm = (make) => {
  const c = make({ box: { size: PALM.size, center: PALM.center, segs: PALM.segs } });
  c.scale(c.faces("+z:"), [1.08, 0.82, 1]);
  c.move("-x:0,2", [0, 0, -5]);
  c.move("+x:0,2", [0, 0, -2]);
  c.scale(c.faces("-z:"), [0.88, 1, 1]);
  c.move(["-y:5,0", "-y:6,0"], [0, -7, 0]);
  // The heel of the hand, on the pinky side: forward and a little out.
  c.move(["-y:0,0", "-y:1,0"], [0, -5, 0]);
  c.move("-x:0,0", [-2.5, 0, 0]);
  for (const f of Object.values(FINGERS)) c.move(`+z:${f.col},0`, [0, f.arch[0], f.arch[1]]);
  // The top comes down by the knuckle rings' height: cageHand grows them back as rings.
  c.move(c.faces("+z:"), [0, 0, -KNUCKLE.rows * RING]);
  return c;
};

// Where the thumb pivots, on a palm nothing has grown from yet.
const thumbPivot = (p0) => {
  const a = p0.centroid("+x:0,0"), b = p0.centroid("+x:0,1");
  return [(a[0] + b[0]) / 2 - THUMB.hinge[0], (a[1] + b[1]) / 2 - THUMB.hinge[1], THUMB.cmc];
};

/**
 * The hand's cage. `make` is k.cage (or partforge/organic's cage); `posed` maps each digit
 * to its posed limb, and the cage follows them. Without `posed` it is the cage at rest,
 * which is what the limbs are placed from.
 */
function cageHand(make, posed) {
  const c = palm(make);
  // Where the thumb's limb starts, read before anything grows from the palm.
  const pivot = thumbPivot(c);
  const w = c.extrude(c.faces("-z:"), { by: 12, scale: [0.72, 1.04, 1], id: "wrist" });
  c.extrude(w, { by: 24, scale: 1.06, id: "arm" });
  // A knuckle is one extrude in three short rings, so the surface has points to bend with.
  // Past a digit's middle knuckle the first ring widens and the last narrows, which draws
  // the joint.
  const knuckle = (cur, tag, wide) => c.extrude(cur, { by: 3 * RING, id: tag, steps: [wide ? 1.1 : 1, 1, wide ? 0.92 : 1] });
  // A digit from the cap `cur` on, straight: a knuckle and a segment per length, then a
  // blunt tip. A finger starts at its second knuckle (`from` 1): its first is in the palm.
  const digit = (cur, name, lengths, from = 0) => {
    lengths.forEach((L, i) => {
      if (i >= from) cur = knuckle(cur, `${name}K${i}`, i === 1);
      // From a knuckle's last ring to the next knuckle's first: L less a whole knuckle.
      cur = c.extrude(cur, { by: i >= from ? L - 3 * RING : L, scale: 0.94, id: `${name}P${i}` });
    });
    c.extrude(cur, { by: RING, scale: 0.55, id: `${name}Tip` });
  };
  // The base knuckles: the palm's top grows back as three rings across all seven columns.
  const top = Array.from({ length: PALM.segs[0].length }, (_, col) => `+z:${col},0`);
  const caps = c.extrude(top, { by: KNUCKLE.rows * RING, steps: KNUCKLE.rows, id: "knuckle" });
  // Each finger's head is the back of its column on the middle ring, and its mound the front
  // on the lowest: the ring's face on that side nearest the column's cap. `own` is its
  // column of the knuckle rings, front and back: the faces that follow that finger alone.
  const own = {};
  for (const [name, f] of Object.entries(FINGERS)) {
    const near = c.centroid(caps[f.col]);
    const column = (ring, side) => c.faces(ring, { facing: side, near })[0];
    c.move(column("knuckle.2.s", "+y"), [0, SHAPE.head, 0]);
    c.move(column("knuckle.1.s", "-y"), [0, -SHAPE.mound, 0]);
    own[name] = ["knuckle.1.s", "knuckle.2.s", "knuckle.s"].flatMap((ring) => [column(ring, "+y"), column(ring, "-y")]);
  }
  for (const [name, f] of Object.entries(FINGERS)) {
    const hinge = c.centroid(caps[f.col]);
    const neck = c.extrude(caps[f.col], { by: f.neck, scale: [1, f.flat, 1], id: `${name}Neck` });
    if (f.splay) c.rotate(neck, { axis: "y", deg: f.splay, about: hinge });
    digit(neck, name, f.lengths, 1);
    SHAPE.pad.forEach((d, i) => c.move(c.faces(`${name}P${i}.s`, { facing: "-y" })[0], [0, -d, 0]));
    c.move(`${name}Tip`, [0, SHAPE.nail, 0]);
  }
  // The thumb's side of the palm. The two lower rows of the +X side push out twice: a short
  // ring (the web, the flesh between the palm and the thumb's first bone) and then the pad,
  // which is that bone. Both swing in about their top edges so the pad is narrow at the
  // wrist. The thumb grows from the pad's top (the side that faces the fingers), leaning
  // out about its inner edge.
  const row = PALM.size[2] / PALM.segs[2];
  const boneLength = THUMB.pad - THUMB.web;
  const topOf = (face) => c.centroid(face).map((v, i) => v + (i === 2 ? row / 2 : 0));
  const webCap = c.extrude(["+x:0,0", "+x:0,1"], { by: THUMB.web, id: "thenarWeb" });
  const webTopEdge = topOf(webCap[1]);
  const pad = c.extrude(webCap, { by: boneLength, scale: [1, THUMB.thick, 1], id: "thenar" });
  const sides = c.faces("thenar.s");
  const tuckWeb = (THUMB.tuck * THUMB.web) / THUMB.pad;
  c.rotate([...pad, ...sides], { axis: "y", deg: tuckWeb, about: webTopEdge });
  c.rotate(pad, { axis: "y", deg: THUMB.tuck - tuckWeb, about: topOf(pad[1]) });
  // The pad's top: its one side that faces up the hand.
  const [shelf] = c.faces("thenar.s", { facing: "+z" });
  // The pad's top comes down and in, so the thumb's first bone is its real length. The web
  // then slopes from the palm down to the thumb's root, as the skin there does.
  c.move(shelf, [-THUMB.drop[0], 0, -THUMB.drop[1]]);
  const inner = c.centroid(shelf).map((v, i) => v - (i === 0 ? boneLength / 2 : 0));
  c.rotate(shelf, { axis: "y", deg: THUMB.lean, about: inner });
  const base = c.centroid(shelf);
  const t = c.extrude(shelf, { by: THUMB.root, scale: THUMB.neck, id: "thumbRoot" });
  c.rotate(t, { axis: "x", deg: THUMB.forward, about: base });
  digit(t, "thumb", THUMB.lengths);
  // The thumb's rest: a turn about the line up the hand through the thumb's pivot. The
  // web's outer ring goes half way, and the pad and the thumb the whole way.
  const thumbFaces = c.faces("thumb");
  const turn = (faces) => c.rotate([...pad, ...thumbFaces, ...faces], { axis: "z", deg: -THUMB.rest / 2, about: pivot });
  turn(c.faces("thenar.s"));
  turn([]);
  // The cage follows the limbs. A point follows a limb whose line it is near and can see,
  // so the thumb takes the pad, the web and the front of the palm beside it: the ball of the
  // thumb moves with it. The fingers' lines are closer together than their reach, so at the
  // knuckles two or three would share each point and each would get a part of its own bend.
  // `set` gives each finger's column of the knuckle rings to that finger alone, and the
  // strips between the columns stretch. A column takes none of its finger's sideways
  // `close` turn, which would swing it into the strip beside it: the finger turns above it.
  // The pinky's is the exception (its `carry`). It turns most, and with its column held
  // still the turn left a notch between it and the ring finger in a fist.
  if (posed) c.skin(DIGITS.map((n) => posed[n]), {
    blend: {
      // The thumb's two base joints bend the whole pad, from the wrist up.
      "thumb.abduct": THUMB.base, "thumb.oppose": THUMB.base, "thumb.mcp": BLEND.curl, "thumb.ip": BLEND.tip,
      ...Object.fromEntries(Object.keys(FINGERS).flatMap((f) => [...(FINGERS[f].cup ? [[`${f}.cup`, CUP.blend]] : []), [`${f}.close`, BLEND.knuckle], [`${f}.mcp`, BLEND.knuckle], [`${f}.pip`, BLEND.curl], [`${f}.dip`, BLEND.tip]])),
    },
    set: Object.keys(FINGERS).map((f) => ({ faces: own[f], follow: { [f]: 1 }, turn: { [`${f}.close`]: FINGERS[f].carry ?? 0 } })),
  });
  return c;
}

// Each limb is placed from the cage at rest, by its joints' points. A digit's last cap is its
// tip: its normal is the digit's direction, and its joints are back along that line.
// A joint sits in the middle of its knuckle's middle ring, so a ring of points lies on each
// side of the line it bends on and none lies on it: a ring on the line creases.
const MID = RING / 2;
const REST = cageHand(cage, null);
const restLine = (name, lengths) => {
  const toward = REST.normal(`${name}Tip`), tip = REST.centroid(`${name}Tip`);
  // The limb's tip is the tip cap's middle; the joint before the last two bones is back
  // by their lengths.
  return { toward, tip, joint: along(tip, toward, MID - (lengths[lengths.length - 1] + lengths[lengths.length - 2])) };
};
// A finger's first joint is inside the palm, near its front face, and its middle joint is
// back on the finger's own line. Its first bone runs between the two. A finger whose palm
// bone cups has one more joint before that, low in the palm. It follows the knuckle by a
// share of its bend: the palm folds as the finger closes. The limb's toward is the
// finger's line, so its two outer joints bend square to it, turned by `converge`. The
// joints in the palm aim straight up the hand and bend straight forward (STRAIGHT): a
// knuckle that turned as it bent would carry its column of the palm into the next one.
// `close` comes after the knuckle, at its point: a spread there turns about the line up the
// hand once the knuckle is bent, so it swings the first bone (and the middle knuckle at its
// end) sideways. Before the knuckle it would turn about the palm's normal, along which a
// bent finger points, and move the middle knuckle hardly at all.
const P0 = palm(cage);
const STRAIGHT = { toward: [0, 0, 1], bendToward: PALMWARD };
const FINGER_LIMB = Object.fromEntries(Object.entries(FINGERS).map(([name, f]) => {
  const { toward, joint: pip } = restLine(name, f.lengths);
  const hinge = [P0.centroid(`-y:${f.col},2`)[1] + KNUCKLE.depth, P0.centroid(`+z:${f.col},0`)[2] + KNUCKLE.rise];
  const onLine = along(pip, toward, -(pip[2] - hinge[1]) / toward[2]);
  const mcp = [onLine[0], hinge[0], hinge[1]];
  const dip = along(pip, toward, f.lengths[1]);
  const cup = f.cup ? [along(mcp, toward, -(mcp[2] - CUP.z) / toward[2])] : [];
  const turn = (f.converge * Math.PI) / 180;
  return [name, limb(name, {
    points: [...cup, mcp, mcp, pip, dip, along(dip, toward, f.lengths[2] - MID)],
    toward, bendToward: squareTo([Math.sin(turn), -Math.cos(turn), 0], toward),
    joints: [
      ...(f.cup ? [{ name: "cup", ...STRAIGHT, range: [RANGE.knuckle[0] * f.cup, RANGE.knuckle[1] * f.cup], follow: { joint: "mcp", ratio: f.cup } }] : []),
      { name: "mcp", ...STRAIGHT, range: RANGE.knuckle },
      { name: "close", ...STRAIGHT, axis: "spread", range: [-Math.abs(f.close), Math.abs(f.close)], follow: { joint: "mcp", ratio: f.close / RANGE.knuckle[1] } },
      { name: "pip", range: RANGE.curl },
      { name: "dip", range: [0, RANGE.curl[1] * 0.75], follow: { joint: "pip", ratio: 0.75 } },
    ],
    r: [...(f.cup ? [f.r[0]] : []), f.r[0], ...f.r],
  })];
}));
// The thumb's limb starts at the wrist end of the pad. Its first two joints sit there and
// aim straight up the hand, so opposition (a turn about that line) carries the thumb round
// the palm's edge and abduction (a bend there) swings it forward. The two after them aim
// down the thumb's own bones and curl toward THUMB_CURL.
const THUMB_LIMB = (() => {
  const { toward, joint: mcp } = restLine("thumb", THUMB.lengths);
  const pivot = thumbPivot(P0);
  const ip = along(mcp, toward, THUMB.lengths[0]);
  return limb("thumb", {
    points: [pivot, pivot, mcp, ip, along(ip, toward, THUMB.lengths[1] - MID)],
    bendToward: THUMB_CURL,
    joints: [
      { name: "abduct", toward: [0, 0, 1], bendToward: PALMWARD, range: RANGE.thumbAbduct },
      { name: "oppose", axis: "twist", toward: [0, 0, 1], range: [-RANGE.thumbOppose[1], -RANGE.thumbOppose[0]] },
      { name: "mcp", range: RANGE.thumbCurl },
      { name: "ip", range: [0, RANGE.thumbCurl[1] * THUMB.follow], follow: { joint: "mcp", ratio: THUMB.follow } },
    ],
    r: THUMB.r,
  });
})();

/** Every digit posed: the four fingers from their knuckles in the palm, the thumb from the wrist. */
function poseDigits(p) {
  const out = {};
  for (const name of Object.keys(FINGERS)) {
    out[name] = FINGER_LIMB[name].pose({ bend: { mcp: p[`${name}Knuckle`], pip: p[`${name}Curl`] } });
  }
  out.thumb = THUMB_LIMB.pose({ bend: { abduct: p.thumbAbduct, oppose: -p.thumbOppose, mcp: p.thumbCurl } });
  return out;
}

const handParams = {
  indexKnuckle: 10, indexCurl: 16, middleKnuckle: 14, middleCurl: 20,
  ringKnuckle: 18, ringCurl: 24, pinkyKnuckle: 22, pinkyCurl: 28, thumbCurl: 12,
  thumbOppose: 0, thumbAbduct: 0,
};
const handDigits = poseDigits(handParams);
handDigits.index.values.map((v) => Math.round(v * 1000) / 1000);   // [10, -1.222, 16, 12]
const hand = cageHand(cage, handDigits);
hand.faces().length;   // 370
handDigits.index.report.tip;   // [42.178, -30.002, 171.963]
hand.centroid("indexTip").map(Math.round);   // [42, -30, 172]
```

`handParams` is the part's defaults. In the part:

- `derive: (p) => poseDigits(p)` poses every digit.
- `build: (k, p, d) => k.subdiv(cageHand(k.cage, d))`, then an ordinary `cut` with a box
  under the wrist for a flat to stand on. The box's top is the cage's lowest point
  (`cage.bounds().min[2]`, the arm's end, which no limb pulls) plus 2.4 mm. The smooth
  body lies inside the cage, so that removes a slab about 1.5 mm thick at every pose.
- `handles` has one `angles` handle per digit: `{ on: "index", drag: "angles", params:
  ["indexKnuckle", "indexCurl"], joints: { mcp: "indexKnuckle", pip: "indexCurl" } }` for
  each finger, and `{ on: "thumb", drag: "angles", params: ["thumbCurl"], joints: {
  abduct: "thumbAbduct", oppose: { param: "thumbOppose", scale: -1 }, mcp: "thumbCurl" } }` for the thumb. Drag
  a fingertip and the drag solves that finger's knuckle and curl. The `dip` joint is not
  a param: it follows `pip`, as the thumb's `ip` follows its `mcp`. The ring and little
  fingers' `cup` joint comes before `mcp` and follows it, so the palm folds with the
  knuckle and needs no entry in `joints`. `joints` gives each
  named joint its own rotate ring, so the thumb's opposition and abduction are rings on
  the thumb's handle. Drag a ring to turn that one joint and leave the others where they
  are.

The points to copy:

- **Place a print flat from the cage or from constants, not from the solid's
  `boundingBox()`** (rule 1 of "To keep a drag fast", under "The surface: `k.subdiv`").
  The viewer re-poses the body during a drag only when it can trust the build without
  running it. A build that measures its own solid cannot be trusted that way, so each move
  of a drag would rebuild the whole hand. Reading the cage (`cage.bounds()`) is fine, and
  the hand's flat keeps its numbers at every pose because the arm's end never moves.
- **Build straight, then one `skin` call.** No face is turned by hand to pose the hand.
  The limbs are posed in `derive`, and `cageHand` skins the cage to them as its last
  step. Without limbs it returns the cage at rest.
- **A strip between each pair of fingers.** The palm's seven columns are a finger, a
  strip, a finger, and so on, given as `box.segs` widths. So two fingers never share a
  point, and one can bend alone. The strip stretches between them.
- **Each finger's column of the knuckle rings follows that finger alone.** The fingers'
  lines are closer together than their reach, so without help two or three limbs share
  every point at the knuckles. A shared point takes only a part of each finger's bend, the
  short neck above it takes the rest, and the neck folds. `skin`'s `set` gives each
  column's front and back faces to its own finger (`follow: { [finger]: 1 }`), picked with
  `faces(ring, { facing, near })`.
- **A joint inside the palm bends straight forward.** A finger's `mcp` and `cup` joints
  carry `toward: [0, 0, 1]` and `bendToward: [0, -1, 0]`, so its column of the palm moves
  in its own plane and never slides sideways. With the limb's own `bendToward` there, which
  turns toward the thumb, the ring finger's column moved 4 mm sideways at 90° and went
  through a 3 mm strip. The two outer joints keep the limb's `bendToward`.
- **A strip that is sheared further is wider.** The palm's fold pushes the pinky's column
  forward of the ring finger's, so the strip between them is 5 mm and the others are 3.
- **The base knuckles are inside the palm.** The palm's top grows back as three rings
  across all seven columns, and each finger's `mcp` joint sits in them, 5 mm behind the
  palm's front face where a palm creases. The finger's first bone runs from there to its
  `pip`, which is back on the finger's own line. The limb is given its joints' points,
  so `mcp` sits off that line with no offset to work out. So a knuckle bends the top of
  the palm with it.
- **Each joint is in the middle of a ring.** A knuckle is one extrude with a `steps` list
  of three short rings, and the limb's joint sits in the middle of the middle ring
  (`MID`), so a ring of points lies on each side of the line it bends on. A ring on that
  line creases.
- **`blend` by kind of joint.** A base knuckle bends 90° about 5 mm from the palm's
  surface and takes 22 mm, as does a finger's `close`; a curl, deeper in the finger, takes
  28 mm, which keeps the inside of a 100° curl (a fist's) from folding; the tip joint 18 mm.
  The thumb's two base joints take 60 mm, so the whole pad bends with them, from the
  wrist up.
- **The thumb's limb starts at the wrist.** It runs straight up the hand from the wrist
  end of the pad, where a thumb's first bone pivots, so opposition (a turn about that
  line) carries the thumb round the palm's edge and abduction swings it forward. The
  thumb itself leans away from that line. Its limb is built from points
  ("A limb from joint points" in `docs/domains/kinematics.md`): `abduct` and `oppose`
  carry their own `toward: [0, 0, 1]`, and `mcp` and `ip` aim down the thumb's bones and
  curl toward the limb's `bendToward`. No joint is there only to turn a frame.
- **Build a limb in the middle of its travel.** The thumb's rest is 22° of opposition,
  not flat beside the palm, so the skin at its base stretches less at either end. A
  larger rest turn left a ridge where the pad meets the palm.
- **Take bone lengths from measurements.** Each finger's joints are spaced as measured
  finger bones are: knuckle to middle joint about 42, 46, 43 and 34 mm for the index to
  the little finger, with the knuckle 11 mm inside the palm, then 24, 28, 27 and 19 mm,
  then about 23 mm to the tip. A first segment drawn by eye comes out too long, because
  a third of that bone is hidden in the palm.
- **A hand's shape is in small numbers.** The knuckles sit on an arc (`arch`), a finger
  is a little wider than it is deep (`flat`) and narrows toward its tip, the heel has a
  pad on the little finger's side, and the wrist is narrower than the palm. Curled
  fingers point toward the base of the thumb (`converge` turns each finger's
  `bendToward`, which its two outer joints use). Two neighbours that converge by different amounts meet in a fist, so
  the ring and little fingers turn nearly alike.
- **A limb leaves the body from a pad, not from the body's side.** A thumb extruded
  straight out of a side face points sideways and joins the palm as a stalk. Here the
  two lower rows of the +X side are extruded together as one pad as wide as the thumb,
  and the pad is swung in about its top edge so it is narrow at the wrist. The thumb
  grows from the pad's top: the side face of the extrusion that faces the fingers, found
  by its normal.
- **Measure the bones, and the built body.** A cage's width is not the smooth body's, and
  a limb's length is hard to judge by eye. `partforge measure` lists each posed limb under
  `limbs`: each joint's position, its bone's length, and the built body's width and depth
  at that joint. The thumb's first bone was 64 mm from its pivot to its middle joint until
  it was measured. A hand's is about 46, and the report now gives 46.5. The hand was
  94 mm across the knuckles with fingers 18 mm wide, so the gaps between the fingers were
  too wide, not the fingers too thin. Now the index's base joint reads about 88 mm across.
  `test/cage-hand.test.js` holds these numbers, so an edit that stretches the thumb or
  widens the hand fails it.
- **Relief is a few small moves.** A raised knuckle on the back of the hand over each
  finger, a pad on the palm under it, the palm side of each finger bone pushed out by
  0.5 to 1.2 mm so the joints show as creases, and each tip cap moved toward the back so
  the tip is flat on the nail side. Larger pads fold on the inside of a full curl.
- **Check the proportions against a photograph.** The pad's width, the thumb's lean and
  its length were set by laying the model's outline, seen from the palm side with the
  digits straight, over photographs of an open hand at the same scale. A limb's length
  and where it leaves the body are hard to judge by eye.
- **The limbs are placed from the cage, not by hand.** `REST` is the cage at rest, and
  each limb's `points` are read off it: a digit runs along its tip cap's normal, its tip
  is the tip cap's centre, and its joints are back along that line by the digit's lengths. Reshape
  the palm and the limbs follow. Each limb's tip is within 1 mm of its cage tip at the
  defaults, so the handle sits on the fingertip.
- **A pose moves the cage's points, never its faces.** Every pose has the same 370 faces
  and the same ids.
- **It builds clean across the sliders' ranges**, with one limit. The four fingers build
  at every combination of their knuckles and curls, at print quality too: one finger at
  90° between two bent back 10°, or the index straight and the rest closed. The limit is
  the thumb. In front of the palm (opposed or abducted) it can meet closed fingers: an
  open hand builds at any opposition, abduction and thumb curl, and a fist builds with
  the thumb at the palm's side, but an opposed or curled thumb can press into a fist. A
  drag stops at the last pose that builds. `partforge measure src/parts/cage-hand.js
  --ranges` lists the poses whose preview passes through itself, and every one it finds
  is the thumb in a finger. At 38° of opposition, with the index bent, the
  thumb's tip meets the index finger's (the OK sign), and opposed and abducted nearly all
  the way the hand closes round a bar of 1.5 inch radius, the ring and little fingers
  bent a little less than the other two. With the fingers curled further and the thumb
  less abducted it wraps a bar of half that radius, seated in the palm. For fingers that
  must press into the palm, use an implicit tree.
