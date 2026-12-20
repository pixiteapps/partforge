# Goo: stretched-slime shapes on `k.implicit`

Date: 2026-12-19. Status: approved 2026-12-19. Based on a spike on branch
`claude/slime-goo-spike` (`spike/slime-stand/`, untracked, throwaway), measured on the
development desktop at partforge 0.225.0, preview tier, in Node.

## Why

The owner wants the "slime" look seen on MakerWorld (a controller stand held up by
stretched strands of goo, a slime Benchy) to be a parametric part: strands that neck in
the middle, thin membranes with oval holes between them, a puddle with lobes, drips, and
goo that clings to the object it holds.

partforge already has the engine for it. `k.implicit` meshes a tree of distance shapes
and blends. The spike rebuilt the whole stand as one `k.implicit` tree with no engine
change. It also found two things the engine cannot do well, and a lot of layout code
that every goo part would have to repeat.

The first release is a capability with a showcase. Telling the PartForge agent about it
is a later step.

## What the spike showed

The stand (24 strands, 5 membranes, 38 puddle lobes, 31 skin patches and tongues, drips,
2 balls, a carved seat, a flat base) builds as one tree. Engine time, native core on:

| Grid | Time | Triangles |
| --- | --- | --- |
| 3 mm (the automatic preview choice) | 1.3 s | 29k |
| 1.2 mm | 2.9 s | 208k |
| 1 mm | 4.4 s | 304k |
| 0.6 mm (default print grid) | 12 s | 403k |

With the held object as a `solid` leaf (a 30k-triangle mesh) in place of an implicit
subtree, the 1.2 mm build takes 7.9 s and gives the same shape (81.7 against 82.2 cm³).

Three problems:

1. **A wide blend over many children swells without limit.** `unionN`
   (`implicit/primitives.js`) subtracts `k/4 · Σ h²` over every child within `k`, so `n`
   overlapping children move the surface by up to `(n − 1) · k/4`. The guide's "a blend
   moves a surface by at most `k/4`" holds for two children only. `ir.js` pads the
   union's box by `(n − 1) · k/4` to match. On the stand's 65-child melt, `k: 8` gave
   264 cm³ against 60 cm³ at `k: 3`, took four times as long, and at a 1.2 mm grid the
   padded box passed the 2·10¹⁰ cell limit and the build was refused. Goo wants a wide
   blend over many pieces, so today it cannot have one.
2. **There is no thin sheet shape.** A membrane was five half-spaces, a bounding ball
   and an `offset`. It works and it is awkward.
3. **Lint calls goo a mistake.** `implicit-blend-eats-child` fires once per strand.

A throwaway patch tried two rules that swell less. "Nearest other child only",
`m − k/4 · max h²`, built the same tree in one piece at `k: 6` (96 cm³) and `k: 9`
(122 cm³), with faint seam lines across the puddle where the nearest child changes.
"Damped", `m − k/4 · sqrt(Σ h⁴)`, gave 106 and 155 cm³ and a puddle melted into one
pool with almost no seams. Neither was refused for size.

## Goals

1. A union can blend many children widely without swelling in proportion to how many
   there are.
2. A thin rounded sheet is one node.
3. A small set of goo helpers in `partforge/organic` turns anchor points into a goo
   tree: strands, membranes, puddle, drips, clinging skin, and the web that connects
   them.
4. A reference part, `src/parts/slime-stand.js`, built only from those helpers, that
   the owner judges to have the stretched-goo look.
5. The reference part previews in about 4 s or less on the development desktop at a
   1.2 mm grid and lints clean. (The spike's 2.9 s was with a 3 mm summed blend; a
   wider damped blend is not timed yet.)

## Non-goals

- Exposing goo to the PartForge agent. See "Agent exposure".
- A real controller model, or any imported mesh as the held object. The reference part
  holds a stand-in shape. The spike built the stand on a `solid` leaf once, in Node
  with the mesh field builder loaded by hand; nothing in this release tests that path,
  and `implicitDistance` on a `solid` leaf throws `NEEDS_MESH_FIELD` outside a worker
  job until that builder has loaded (lint's probe and the pose probe run there).
- Proving printability. The part declares sensible minimums; test prints are the
  owner's.
- Changing the automatic preview grid. A goo part sets its own `preview`.
- Porting the spike's sparse sampler. The engine's is as fast.

## Anti-goals

- Any existing part or saved forge changing shape. The pinned mesh hashes in the
  engine's tests must not move.
- A goo-specific engine. Both engine additions must be general.
- Growing the agent-facing vocabulary more than the two additions below.

## Approaches

1. **Helpers and a reference part, no engine change.** Ships soonest. Melts stay at
   about 3 mm wide and membranes stay awkward.
2. **Helpers, a reference part, and two engine additions (chosen).** A damped blend
   and a sheet node. Gooier shapes and simpler trees, at the cost of touching the JS
   engine and its C++ twin, which must stay bit-identical.
3. **A reference part only.** Least work; nothing reusable.

The owner picked 2 on 2026-12-19.

## Design

### 1. Damped blend

`union`, `intersect` and `subtract` take an optional `damped: true`. It needs `k > 0`
to have any effect and defaults to `false`, which is today's behaviour, bit for bit.
The owner picked this rule over a nearest-neighbour rule on 2026-12-19, from renders:
it melts a puddle into one pool with almost no seam lines.

- Value for a union: `m − k/4 · sqrt(Σ hᵢ⁴)`, where `m` is the least child value and
  `hᵢ = (k − (vᵢ − m)) / k` over the other children, clamped at 0. Today's rule is
  `m − k/4 · Σ hᵢ²`. `intersect` and `subtract` mirror it as `intersectN` mirrors
  `unionN`.
- With two children it equals the existing blend: `sqrt(h⁴) = h²`. In floating point
  `sqrt(fl(x·x))` returns `x` exactly unless `x·x` underflows, so the two agree bit
  for bit except for an `h` below about 1e-77. A test holds a two-child damped union
  equal to the plain one on a sampled grid.
- The surface moves by at most `k/4 · sqrt(n − 1)` for `n` children, against
  `k/4 · (n − 1)` today. `ir.js:202` pads the box by `(n − 1) · k/4 / G0`, where `G0`
  is the slowest-growing child's growth bound; a damped union pads by
  `sqrt(n − 1) · k/4 / G0`. (The spike's flat puddle lobes have `G0` of about 0.15 to
  0.2, which is as much to blame for the refused build as the child count. The
  helpers should not hand the melt children that flat; see "Goo helpers".)
- A child `k` or more above the minimum still adds exactly 0, so which children the
  interval pass prunes (`interval.js:88-100`) is unchanged. The interval it returns is
  not: `interval.js:102` lowers `lo` by `(kept − 1) · k/4`, and a damped node lowers
  it by `sqrt(kept − 1) · k/4`. Without that the sparse cull (`sparse.js:71`) keeps
  far more blocks and a wide damped blend is slow.
- It has no crease where neighbours change order, since every term is smooth. It
  keeps the crease the plain blend has where the least child changes.
- It is a new opcode for each of union and intersect (subtract is intersect over
  negated operands, `reference.js:33-34`), not a flag on the existing ones. The
  preview sample cache is keyed on the emitted program bytes (`sample-cache.js`,
  `sparse.js:186-199`), so the bytes must differ, and the existing opcodes' bytes must
  not change or the pinned hashes move. The new opcodes need entries in `program.js`'s
  op-weight walker and `runProgram`, and in the C++ `enum Op`, its decode and validate
  step and `blend_lanes` (`implicit_eval.cpp`).
- `grammar.js` has no boolean field type today; this adds one.
- The C++ twin (`native/implicit_eval.cpp`) gets the same arithmetic: comparisons,
  multiplies and one square root, which IEEE 754 rounds identically everywhere. No
  other library math. `test/core-parity.test.js` must hold, with the new cases in a
  test that asserts the core did not refuse: a missing C++ opcode makes the core
  refuse and the JS pass answer silently.
- The geometry cache hashes every spec key (`manifold-backend.js:1629`), so `damped`
  is in that key with no extra work.

The guide's blend section is corrected: `k/4` is the bound for two children; a plain
union of `n` overlapping children can move by `(n − 1) · k/4`, a damped one by
`sqrt(n − 1) · k/4`.

The spike's patch changed only the value and the box pad, and ran with the
native core off. So the cost of a wide damped blend is not measured yet. The builder
measures it once the interval change is in, before the reference part's defaults are
fixed.

### 2. `triangle` node

`{ kind: "triangle", a, b, c, r }`: every point within `r` of the triangle `a b c`. It
is exact distance to the triangle, less `r`. It continues the series the grammar
already has: a `sphere` is a point with a radius, a `capsule` is a segment with a
radius, a `triangle` is a triangle with a radius. `r` is one number greater than 0.
`frame`, `at` and `label` work as on every node. A degenerate triangle (zero area) is a
spec error that names the node.

A membrane with a hole is a `subtract` of a `capsule` lying in the triangle's plane.

It needs the JS primitive, the C++ twin, the grammar entry, bounds, the thin-feature
figure (`2r`), the lint probe, types, and a row in the guide's node table.

### 3. Lint

`implicit-blend-eats-child` must not fire on the reference part, and must keep firing
on the case it was written for (a plain blend wider than a child it joins). The rule
for a `damped` union is left to the builder under those two constraints. A part must
not need to switch a rule off.

### 4. Goo helpers

Updated 2026-12-19 to match the built helpers and part: the strand radius law, the
`gooSheet` hole and the cut rule below, and the `neck` and `curl` options the owner asked
for.

Exported from `partforge/organic`. Each is a pure function that returns plain node
data (or frames plus nodes), so a part can mix them with hand-written nodes. Points
are `[x, y, z]` in mm. Names and argument shapes below are the proposal; the builder
may adjust shapes, not the count.

| Helper | Returns |
| --- | --- |
| `gooStrand(a, b, { ends, waist, sag, steps, neck })` | A `tube` from `a` to `b` whose radius is a catenoid, `waist · cosh((t − t0) / λ)` over the length, λ fitted on each side of the neck so it meets the end radii. The neck sits 0.38 of the length from the higher end, half way when the ends are level; on a strand shorter than 70 mm the end radii shrink in proportion to its length, never below `waist`. A `neck` option (0.1 to 0.9, default 0.38) moves the neck. |
| `gooSheet(a, b, c, { r, hole })` | A `triangle`, with an oval hole when `hole` is set: a capsule on the incentre of radius `hole · 0.55 · inradius`, which never breaks an edge. |
| `gooPuddle(points, { spread, seed })` | Flat lobes round each ground point, plus fingers. |
| `gooDrip(at, { length, r })` | A hanging taper with a bulb. |
| ~~`gooSkin(target, distance, points, { thickness, creep, seed })`~~ | 2026-12-19: withdrawn before release, because the reference part's contacts (`contactNode`) replaced it. |
| `gooWeb(top, bottom, { seed, density, membranes, neck, curl, branches })` | The branching web: pairs of top anchors meet at a junction part-way down, legs run on to the ground, membranes fill some of the triangles. Built from the helpers above. `neck` goes to every strand; `curl` (0 to 0.6, default 0.35) is the most strands bend into a fork, from a sharp V at 0 to a long smooth fork at 0.6, reduced where a strand would otherwise dip under the ground or rise over its anchor. 2026-12-20: `branches` (a whole number, default 0) added at the owner's request: up to that many thin round strands that peel off one strand, tangent to it, and merge into a neighbour lower down, tangent to that one, with a film in each acute crotch, returned as `branches: [{ tube, sheets }]`. The owner rejected straight cross-ties and a sheet with holes; a reach limit (a gap of at most 28 mm, a chord of at most 45 mm) keeps out the long diagonals the spike showed, and a branch never passes through a third strand (that closed off voids inside the goo at some seeds). Branches draw from their own generator, so at 0 every other field is unchanged. |
| `gooSection(tube, { shape, flat, turn, twist, across, minR, endFlat })` | 2026-12-20: added at the owner's request. A strand redrawn with a section that is not round: two or three thinner tubes side by side (oval, ribbon, ridged, lobed) on the same centre line and radius law, in one plain blended union. `flat` (0 to 1) moves it from round, `turn` and `twist` turn it about the strand, `endFlat` (default 1, off) eases the offsets near the ends for a strand that ends in a ball, and `minR` lowers `flat` on a tube too thin to hold its lobes. |
| `goo({ melt, crisp, k, fillet })` | The composition: `melt` nodes in one `damped` union of width `k`; `crisp` nodes (sheets, balls) joined to it with the narrow width `fillet`. |
| `onSurface(distance, point, offset)` | The point moved onto the surface whose distance function is `distance`, `offset` mm outside it, and the surface normal there. |

Rules:

- Randomness comes only from `seed`, through one seeded generator. No `Math.random`.
- The puddle's lobes are not flat ellipsoids in the melt: a very flat child has a low
  growth bound, which inflates the union's box. The spike's earlier rounded "pancake"
  shape, or a `round`ed flat box, is the starting point.
- A sheet never goes in the melt. The spike showed a wide blend turns a sheet lying
  along two strands into a slab.
- The seat and the flat base are hard cuts, never blended: a sharp cut inside a blend
  gives a ragged rim. For a simple body they go in the tree, `subtract` and `intersect`
  with `k: 0` at the root. Where the goo meets the cut surface at a shallow angle they are
  mesh booleans after meshing, as the reference part makes them: in-tree hard cuts left
  flecks smaller than a cell at the print grid there. `gooPuddle` needs a ground cut
  either way.
- `onSurface` takes a distance function from the caller, who gets it from
  `implicitDistance(target)` (`partforge/geometry`). The helpers cannot call it
  themselves: `test/organic-domain.test.js:67-72` keeps `partforge/organic` light, and
  `implicitDistance` pulls in the evaluator. It also keeps the dependency visible in
  the part's own code. `implicitDistance` refuses a node that names a `frame`, so the
  held object is written in part coordinates.

The spike's layout (`spike/slime-stand/slime-stand.js`) is the starting point for
`gooWeb`, `gooPuddle` and `gooSkin`, not code to keep.

### 5. Reference part

Updated 2026-12-19 to match the built part: the cuts are mesh booleans and the grip is
a contact sheet, not `gooSkin`.

`src/parts/slime-stand.js`, with a demo page and worker like the other reference
parts, in the smoke-check list. Pinned to `meta.backend: "manifold"`.

- Two sub-parts: the slime, and a stand-in gamepad (not exportable) shown in a second
  view.
- Controls, 12 or fewer per section: seed, gooeyness (`k`), strand waist and ends,
  neck position, curl, web density, membranes, puddle spread, drips, balls, contact
  thickness, clearance, membrane thickness.
- The seat (the gamepad grown by the clearance) and everything below the desk are cut
  with mesh booleans after the goo is meshed (`buildSlime`), not as halfspaces in the
  tree.
- Where a strand meets the pad the goo is a thin contact, not `gooSkin`: the pad grown by
  the contact thickness, intersected with a blended union of balls sunk into the pad at
  the anchors (`contactNode`).
- It sets `preview` itself, to 1.2 mm, and its default strand waist and membrane are
  both at least two cells (2.4 mm) thick, so `implicit-thin-feature` stays quiet. The
  spike's 2 mm membranes would need a 1 mm grid, which costs half as much again.
- A `verify` block: the slime watertight, with its base at z = 0. The seat's clearance
  from the gamepad is checked by a test (`test/slime-stand.test.js`), not by `verify`.

Look work the spike left open, to be judged by the owner from renders:

- beads at the junctions, where flared strand ends pile up;
- tongues that read as flat paddles;
- lobes that split the puddle into islands on some seeds.

The builder shows renders of at least three seeds before the work is called done.

### 6. Docs, types, version

- `docs/domains/organic.md`: the node table row, the corrected blend section, the
  `damped` field, and a "Goo" section for the helpers with a worked example.
- `docs/KERNEL-CONTRACT.md`: a versioning note. Both additions are additive.
- `types/kernel.d.ts` and `types/organic.d.ts`.
- `AGENTS.md`: the reference-part list and count.
- The organic manifest's `referenceParts`.
- `package.json` version bump in the same PR.
- The native core rebuilt with `scripts/build-core-wasm.mjs`. The implicit engine is in
  `src/framework/core/core-full-wasm.js`; the script writes that and `core-wasm.js`.

## Agent exposure

The cloud app regenerates its prompt and doc corpus from the installed package's
guides. So the agent first sees `damped`, `triangle` and the Goo section when
partforge-cloud bumps its `partforge` pin, not when this ships. That bump is the
agent-exposure step: it is its own change, with the prompt diff read, and it is where
the helper names get a last look against the owner's rule of not growing the agent's
vocabulary without need. Nothing in this design changes partforge-cloud.

## Calls made in this document

These are the author's, not the owner's. Each is cheap to change before the plan.

- The field name `damped`, and that the default stays the summed blend.
- The sheet node is a general `triangle`, not a goo-specific `membrane`.
- Helpers live in `partforge/organic`, not a new domain.
- Eight helpers: seven after `gooSkin` was withdrawn (2026-12-19), then `gooSection` added
  at the owner's request (2026-12-20), with the web layout in the library, not in the
  part.
- `onSurface` takes a distance function from the caller.
- Default membranes are 2.4 mm thick so a 1.2 mm preview lints clean.
- Imported meshes as the held object are out of this release.
- The reference part gets a demo page.

## Left to the builder

- The lint rule's exact behaviour for a damped union.
- Helper argument shapes and defaults.
- How the reference part's stand-in gamepad is modelled.
- Test layout. At least: parity for both additions with the core on and off, a
  two-child damped union equal to the plain one, a many-child damped union inside
  the `sqrt(n − 1) · k/4` bound, the box pad and the interval, the `triangle` distance against a brute-force check,
  helper determinism for a seed, and the reference part's measure and verify.
