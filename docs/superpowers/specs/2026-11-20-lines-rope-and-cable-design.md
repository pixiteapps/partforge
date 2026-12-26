# Lines: capstan rope and cable routing on one core

Date: 2026-11-20. Status: design; phases 1 and 2 built, decisions 1-4 and 6 made.
Repos: `partforge` (the core, the helpers, the checks), `partforge-cloud` (prompt
corpus regenerated after publish; evals).

## Why

Two things a robot joint needs cannot be said in a part today.

- **A capstan rope.** `beltDrive` (`domains/mechanisms/belt.js`) couples pulleys by
  diameter ratio and nothing else: it has no path, so it cannot say how long the rope
  is, how many turns sit on a drum, whether the drum is wide enough, or whether the
  rope goes slack somewhere in the joint's travel. Those are the questions a capstan
  test joint is built to answer.
- **A cable across a joint.** A cable is neither a sub-part (it is not printed, and it
  changes shape with pose) nor a handle. A part can model one as a `k.sweep` tube that
  reads the joint angle, but then every sweep of that joint is a REBUILD sweep
  (`SWEEP_REBUILD_STEPS`, 24 steps, checked at the steps only) and its animation
  rebuilds every frame. Nothing reports bend radius, twist or slack.

Both are the same object: a flexible line routed through frames that move. They differ
in one thing, whether the line is taut. This spec builds one core and two modes on it.

## Goals

- A part can declare a rope or cable in `derive`, the same way it declares a `limb` or
  a `gearTrain`, and get a plain-data report for it.
- A capstan joint cannot reach `verify.ok: true` with a rope that goes slack or
  over-tight along the joint's swept travel, once the part gates on it.
- Posing a joint moves its lines at frame rate. No sub-part rebuilds because a line
  changed shape.
- A cable's bend radius, twist and clearance are read over the whole joint travel, not
  at one pose.
- The agent has one line of brief vocabulary (`// Lines:`) and one guide per mode.

## Non-goals

- No dynamics: no vibration, slip transients, creep or wear. Everything is
  quasi-static geometry plus closed-form statics (capstan equation, axial stiffness).
- No electrical model: no schematic, pinout, wire list import or voltage drop. A
  cable here is a round body with a diameter and bend limits.
- No harness manufacturing output (formboard, flattened harness). A cut list is in
  scope; drawings are not.
- No automatic routing. The author names the waypoints; the solver shapes the line
  between them.
- Belts keep `beltDrive` for now. The taut solver already closes a loop (`closed:
  true`), so a belt's path, length and wraps are a follow-on: `beltDrive` gains
  `lineInfo()` and a report with the path length against the nearest stock belt (a
  whole number of teeth).
- Elastic lines (a rubber band, a spring return) are a follow-on on the same path:
  an `elastic: { restLength, k }` property, tension at each pose, and the force on
  each element. The drift gate then reads as a stretch range. Not in these phases.

## What exists and what it constrains

Read from the code at 0.197.0.

| Fact | Where | Consequence |
| --- | --- | --- |
| A mechanisms helper is a pure derive-time object with `handleInfo()` (`kind: "partforge.points"`) and `place(name, solid)` | `domains/mechanisms/belt.js`, `frame.js` | `capstan()` follows the same shape and adds `lineInfo()` |
| Point sources are recognised by plain data only, never `instanceof` | `pose/handle-source.js`; AGENTS.md (the cloud worker holds two copies of the code) | Lines are recognised by `lineInfo().kind === "partforge.lines"` |
| A domain never imports another domain | `test/domain-layering.test.js` | The shared core cannot be a domain. It is a core leaf, `src/framework/lines/`, like `solve/` |
| `oracle.facts(sp, ctx)` stamps per SUB-PART rows; `oracle.checks` is refused by `validateDomains` | `domains/registry.js`, `oracle/measure.js` `stampDomainFacts` | A line is not a sub-part row. `measure()` gets a new top-level `lines` key, read by core |
| Domain `oracle.metrics` merge into `SUBPART_METRICS`; view gates live in `VIEW_METRICS` | `verify-metrics.js` | Line gates are core `VIEW_METRICS` entries, beside `sweepContacts` |
| The rigid sweep path builds each sub-part once and moves it by matrix; anything that rebuilds is stepped coarsely | `oracle/sweep.js` | Lines must be evaluated from `derive` alone at each sweep sample, never built by the kernel |
| The collision world indexes meshes and takes a matrix per query | `collide/world.js` (`buildIndex`, `distances`) | A line's tube mesh can be indexed per sample and queried against the pieces |
| `solve/dls.js` is a pure damped-least-squares core shared by IK and Pose mode | `solve/` | The slack solver uses it; no new numeric dependency |
| Probes may return plain JSON into `measure.probes` | `oracle/measure.js` | Phase 1 can ship its report through a probe before any oracle change |

## Design

### 1. The core: `src/framework/lines/`

Pure, DOM-free, three-free, worker-safe. Five small modules.

- `elements.js`: the vocabulary. An element is one of
  - `anchor`: a point fixed in a frame (a termination, a clip, a port),
  - `drum`: a cylinder `{ center, axis, radius }` in a frame, with a wrap side
    (`"cw" | "ccw"`), optional `turns` and helix `lead`,
  - `guide`: a point the line must pass through with free direction (an eyelet, a
    bore), optionally with a `tangent`.
  Every element names the frame it rides on: a sub-part's placement, a limb frame
  (`<limb>.<joint>`), or a mechanism member. Frames arrive as resolved matrices, so
  the core never knows which helper made them.
- `taut.js`: the taut solver. Free spans are straight tangents; wraps are arcs or
  helices on drums. Closed form when consecutive drums are coplanar or have parallel
  axes (the helix takes up the axial offset). A skew pair is solved numerically, span by span
  (phase 3c; "Phase 3c as built" says how, and why not by iterating the angles).
- `slack.js`: the slack solver (phase 4). A fixed-length centerline between two
  anchored tangents, discretised into N segments and relaxed to minimum bending
  energy with `solve/dls.js`. Planar first (a hinge's service loop lies in the
  joint's plane); out-of-plane later.
- `report.js`: turns a solved line into plain JSON (below).
- `tube.js`: a solved centerline as a triangle mesh payload (positions, indices), the
  same shape the viewer and `softrender/` already draw. No kernel involved.

### 2. What a part writes

A line is declared in `derive` and named in a new top-level `lines` block, the twin of
`handles`:

```js
import { capstan } from "partforge/mechanisms";

derive: {
  drive: (p) => capstan({
    rope: { d: 1.2, material: "uhmwpe" },
    input:  { name: "drum",   radius: 6,  center: [0, 0, 0],  axis: [0, 0, 1], turns: 3 },
    output: { name: "pulley", radius: 30, center: [60, 0, 0], axis: [0, 0, 1] },
    drive: { member: "drum", angle: p.motorAngle },
    pretension: 20,          // N
  }),
},
lines: { rope: { on: "drive" } },
```

`capstan()` is a mechanisms helper like `beltDrive`: `angleOf(name)`, `place(name,
solid)`, `handleInfo()`. It adds `lineInfo()` (the solved path as plain data) and
`report` (below). The ratio is `output.radius / input.radius`, plus the rope's own
radius on both (the pitch circle is `radius + d / 2`), which `beltDrive` leaves to
the author.

An antagonistic pair (two ropes, one each way) is two entries in `ropes: [...]`; a
single figure-eight rope is one entry whose path crosses between the drums.

The general form, for routes the helper does not cover, is `line({ mode, rope |
cable, through: [elements] }, frames)` from `partforge/lines`.

### 3. The report

`lineInfo()` carries `kind: "partforge.lines"` and, per line, the centerline as
points plus the element list. `report` is what an agent reads:

| Field | Taut rope | Slack cable |
| --- | --- | --- |
| `length` | path length at this pose, mm | cut length, mm |
| `spans` | each free span's length | each segment, `fixed` or `flex` |
| `wraps` | per drum: `angle`, `turns`, `bendRatio` (drum Ø / rope Ø), `fleet` (deg off perpendicular), `width` needed against the drum's | n/a |
| `holding` | `e^(mu * angle)` per friction wrap, and whether it holds `drive.torque` if declared | n/a |
| `stiffness` | `EA / length` in N/mm, and the joint stiffness it gives at the output radius | n/a |
| `minBend` | n/a | smallest radius, where, against the cable's limit |
| `twist` | n/a | degrees per metre through a `throughBore` |
| `slackMargin` | n/a | free length minus the straight-line distance |

Friction, modulus and bend limits come from the declared `material` or from explicit
numbers; explicit numbers win. The preset table (`lines/materials.js`) carries a
source per value, and an unknown material is an error, not a guess.

### 4. Over a motion: the sweep reading

A single pose says little. The number that decides a capstan is how the path length
changes as the joint turns. Each `verify.sweeps` row gains a `lines` entry per line:

```
{ name: "rope", lengthMin, lengthMax, drift, driftAt,        // taut
  minBend, minBendAt, twistMax, minClearance: { distance, b, at, value } }  // slack
```

The sweep engine already walks a motion sample by sample. At each sample it calls
`derive` (it does today, for placements), so reading `lineInfo()` there costs no
kernel work. Clearance to pieces indexes the line's tube mesh (a few hundred
triangles) and queries it through the collision world. A line has no placement to
bound its motion by, so it is checked at the samples only, as a rebuilt mesh is; the
row says so (`linesSampled: true`).

New `VIEW_METRICS`, each a gate that reads those rows:

- `lineDrift`: the largest `drift` over the declared sweeps. `"<=0.2 mm"` is the
  capstan gate.
- `lineBend`: the worst bend ratio (taut) or bend radius margin (slack).
- `lineContacts`: lines that came closer than their clearance to a piece.

Like `sweepContacts`, each is withheld (null, not 0) when no declared sweep ran to
its end.

### 5. Drawing a line

A line is not a sub-part: it is not exported, and its shape follows the pose. The
viewer draws each line's `tube.js` mesh as a non-exportable display mesh, and on a
pose frame re-meshes it on the main thread from the new `derive`, the pattern
`skin/` already uses for a deforming mesh. Because the tube is an ordinary mesh
payload:

- captures and `softrender/` draw it with no renderer change, so agent renders show
  the rope,
- the cached preview (`gltf/encode-preview.js`) carries it as a non-exported mesh,
  so the opening frame shows it (see "In the cached preview", below),
- `measure()` leaves it out of `aggregate`, `overlaps` and the kit.

Code that edits the scene in place must call `viewer.requestRender()`, as the
draw-on-demand rule requires.

**While posing.** The drag readout (`pose/drag-readout.js`) shows a line's live
numbers beside the handle's own: a rope's length drift from its rest length, a
cable's current bend radius. A line past a limit (slack or over-tight, a bend under
its radius) is tinted, as a blocked pair is at contact. A drag does not stop at a
line: lines are not in the drag guard (`collide/guard.js`), so a cable can pass
through a piece on screen and the sweep reports it. Stopping a drag at a line is
out of scope here.

**In the cached preview.** `mountPreview({ part })` already resolves the part's
`derive` on the main thread for every posed frame (`preview-pose.js`,
`resolveParams`) and moves the file's meshes by matrix. A line needs nothing more
than that `derive`, so the preview re-solves and re-meshes each line after it
applies the piece matrices, and a posed preview shows its lines move. Two cases
stay still, by design:

- a preview mounted WITHOUT the part has no `derive`: the line is the still tube
  the file carries,
- a baked animation stores per-piece poses, which a line's changing shape does not
  fit. With the part, the player re-solves lines per frame; without it they hold
  the opening pose.

`previewHandles` is unchanged: it asks whether every PIECE a handle moves is
place-only, and a line is not a piece. Adding the tube changes the file's bytes, so
`PREVIEW_ENCODER_VERSION` is bumped. The preview must stay light on a host page:
taut lines are always live there; slack lines are live only if a frame's solve
stays inside a budget measured with `npm run bench:pose`, else they hold the last
solved shape until release.

### 6. Slack mode: the wiring domain

A new domain, `domains/wiring/`, published as `partforge/wiring`, guide
`docs/domains/wiring.md`. It imports `lines/` (core) and no other domain.

- `harness({ cables, ports, clips, runs }, frames)` in `derive`.
- A run is a list of segments. `fixed` (both ends on one piece) is a polyline with
  the cable's static bend radius at each corner. `flex` (the ends on different
  pieces) is solved by `slack.js` per pose.
- Three joint-crossing helpers that produce a `flex` segment with a solved length:
  `throughBore` (along a twist axis; reports twist), `serviceLoop` (a planar loop
  beside a hinge), `wrap` (wound round the hub so the wind takes the rotation).
  Each sizes the free length from the worst pose in the joint's declared range.
- Lint, appended through the manifest's `lintRules`: `flex-unanchored` (a flex end
  with no clip within a few cable diameters), `line-unswept` (a line rides a frame
  that a motion moves and no declared sweep moves it), `connector-no-access`.

### 7. Printable hardware

No framework change, and useful before any of the above: published reference
forges whose `lib/` helpers the agent can copy. Rope side: a grooved capstan drum
with a helical lead, a termination pocket, a pretension screw block. Cable side: a
channel, a clip saddle, a zip-tie slot, a strain-relief clamp, a chamfered
pass-through, connector keep-out volumes.

### 8. What the agent is told

- One brief line per line, under `// Interfaces:`:
  `// Lines: rope: capstan drum→pulley, 5:1, 3 turns → lineDrift <=0.2 over motorAngle`
  `// Lines: bus: flex across elbow, serviceLoop → lineBend, lineContacts over elbow`
- `docs/domains/mechanisms.md` gains a `capstan` section; `docs/domains/wiring.md`
  is new; `docs/ERROR-PATTERNS.md` gains one entry per new gate and lint rule.
- `npm run docs:domains` regenerates the index. The cloud's prompt corpus follows
  the published version.

## Phases

Each phase is one PR with its own version bump.

| Phase | Ships | Touches |
| --- | --- | --- |
| 0 | Reference forges for rope and cable hardware | no framework code |
| 1 | `lines/` core (elements, taut closed form, report), `capstan()` in mechanisms, report through a probe, `src/parts/capstan-joint.js`, guide section, types, tests | `lines/`, `domains/mechanisms/`, docs, `types/mechanisms.d.ts` |
| 2 | `lines` block, `measure().lines`, sweep rows' `lines`, `lineDrift` and `lineBend` gates, lint `line-unswept`, CLI line | `oracle/measure.js`, `oracle/sweep.js`, `verify-metrics.js`, `lint/`, `bin/cli.js`; re-record `test/verify-golden.test.js` |
| 3 (split 3a/3b/3c) | Tube mesh, viewer drawing, pose-frame re-mesh, captures; live readout and limit tint; cached-preview support (tube in the GLB, re-solve while posing); skew-axis taut solve; `lineContacts` | `lines/tube.js`, `viewer.js`, `mount.js`, `pose/drag-readout.js`, `gltf/encode-preview.js`, `mount-preview.js`, `preview-pose.js`, `collide/world.js`; 3c: `lines/line.js`, `src/lines.js`, `oracle/line-contacts.js` |
| 4 | `partforge/wiring`: `harness`, fixed segments, planar `slack.js`, the three crossing helpers, its lint rules, `src/parts/cable-arm.js` | `domains/wiring/`, `lines/slack.js`, registry, `package.json` exports |
| 5 | Out-of-plane slack, bundles, cut list in the kit | `lines/slack.js`, `export/kit/` |

Phase 1 as built (0.225.0): `lines/taut.js` (open and closed lines, parallel axes),
`lines/materials.js` (one sourced preset, `uhmwpe`), `capstan()` with `lineInfo()` and
`report()`, the guide section, types and tests. Left for its own PR: the reference
part `src/parts/capstan-joint.js`, and a public `partforge/lines` entry for
`line()` (the solver is internal until a second caller needs it; phase 3c ships it).

Phase 2 as built (0.225.0): the top-level `lines` block (`{ <name>: { on, line?, views? } }`,
read by `lines/read.js`); `measure().lines` at the pose and each sweep row's `lines` with
`linesSampled: true` (`oracle/lines.js`), and the CLI's `lines:` line and `, rope drift …`
on the sweep line; the `lineDrift` and `lineBend` gates in core `VIEW_METRICS`; lint
`line-bad-source` and `line-unswept`; the reference part `src/parts/capstan-joint.js`
(no demo page); ERROR-PATTERNS entries and an AUTHORING-PARTS "Lines" section. Deviations
from section 4:

- A taut reading's `drift` is the range over the motion, `lengthMax − lengthMin`, and the
  row names where each extreme is (`lengthMinAt`, `lengthMaxAt`) instead of one `driftAt`.
  The reading is 33 even samples, each interior extreme refined by golden-section search.
- A line source must give an exact `length` in `lineInfo()`; a line with none is an
  unreadable line, never a length summed from the sampled points.
- `lineBend` is withheld when any declared line cannot be read, at the pose or along a sweep,
  whatever the other lines read; `lineDrift` is withheld when a line cannot be read along a
  sweep, and on a quick lap of a view with lines.
- The reading names its smallest bend ratio `bendMin` / `bendMinAt` (a ratio, read on a taut
  line), not section 4's `minBend` / `minBendAt`, which stays the slack cable's smallest
  radius for phase 3's wiring.
- Line readings call `derive` only, ONE derive per even sample shared by every line in the
  view (each line's refinement then derives on its own), and run on the line pass's own
  budget, `LINE_SWEEP_BUDGET_MS` (2000 ms per measure() call, on the sweeps' clock), apart
  from the sweep's deadline: a row the clock stopped, or whose contact pass threw, still
  carries its `lines` while that budget lasts. The pass never runs past the sweep deadline
  plus `LINE_GRACE_MS` (1000 ms), one end shared by measure() and verify's other views, so
  an inspect report still finishes inside partforge-cloud's 8 s timeout. A reading either
  limit stops is `{ name, error: "timeout", at }`, which withholds both gates. A row's `ms` excludes the line pass.
- A sweep that moves no piece in the view has no sweep row, but is still read for lines
  (a line changes through derive alone): `measure().lineSweeps`, which the line gates read
  with the rows and `sweepContacts` never does. Only the measured view's sweeps get this;
  a line shown only in another view does not reach the gate (left for later).
- On a quick lap (no sweeps), `lineBend` is evaluated from the measured pose alone
  (`measure().lines`), not withheld: Task 4's choice over the plan's Review Focus 5. So a
  quick lap can pass `lineBend` that the full verify, reading the bend along the sweeps too,
  fails when the line bends tighter somewhere else along the motion; the full lap is the
  verdict to trust for a line whose bend changes with the motion.

Phase 3a as built (0.225.0): a readable line is drawn as a tube. `lines/tube.js` (`tubeMesh`,
`LINE_COLOR`, `LINE_TUBE_SIDES` 12) and `lines/meshes.js` (`lineMeshes`, `lineReadings`,
`lineDriftBound`) are pure. The live viewer draws it (`line-scene.js`), mount re-meshes it on
every param change, `partforge render` draws it, and a pose drag shows each line's length and
drift in the readout and tints a line past its limit. Dev page `capstan-joint.html`. Still to
come then: 3b (the cached preview, below) and 3c (skew-axis taut solve, `lineContacts`; see "Phase 3c as built"). Deviations:

- A line's `display: { color }` is a 0xRRGGBB integer, the same as a sub-part's
  `display.color`, not a CSS string. Lint `line-bad-source` requires an integer 0..0xffffff.
- The scene is `src/framework/line-scene.js`, not under `lines/`. `lines/` stays pure and
  three-free, so the three.js code lives beside the viewer's other scenes.
- `lines/meshes.js` imports the import-free `oracle/assert-dsl.js` to read the view's
  `lineDrift` bound. It is the one `lines/` file that reaches into `oracle/`.
- `lineReadings` is new: it gives the length and bend ratio of each readable line from one
  derive, for the readout and the tint.
- The tints clear when a drag ends and also when the hold is released (`hold(false)`).
- The tube uses the CAD material in CAD and realistic modes, and a cel band material (on the
  ink layer) in cel. A realistic look for lines comes later.

Phase 3b as built (0.225.0): the cached preview carries each line. `exportPreview` writes
the view's lines at the file's params (`openingParams`) as `line:<name>` nodes, encoder
version 8. `mountPreview` draws the file's tube without the part and re-solves it with the
part. Deviations and details:

- A line's node has the extra `partforgeLine` in place of `partforgeSubPart`, and the
  decoder returns it in a new `lines` list, never in `meshes`. So the preview's synthetic
  part, the placer, the cages and `previewHandles` never see a line. A reader older than
  0.225.0 sees it as a sub-part named `line:<name>` and draws the still tube.
- The encoder refuses a line with edges or ties, and an animation that names a line.
- The preview re-solves every line at once from the part's own `derive` (the file's tube
  gives way), on each write, and on each frame of the followed animation. It hears the
  frames through a new player hook, `onApply(cb)`. Only taut lines exist so far, so no
  budget applies yet; slack lines (phase 4) bring the `bench:pose` budget.
- A drag in the preview shows the editor's line readout and drift tint.
- Framing: the file's tubes are drawn before `showAssembly`, so the opening framing counts
  them as display objects. Fill framing (`frameFill`) still reads only the sub-parts'
  vertices.
- `captureView`'s line payloads now carry `edges: []`, so thumbnails draw no outline at the
  tube's end caps (the gap 3a parked).

Phase 3c as built (0.225.0): a taut line runs over drums on any axes, a part can route one
with `line()`, and the checker reads and gates a line's clearance to the pieces. The plan's
eight decisions, as built:

1. **Tangent on a skew pair.** A rope sits in each drum's groove, so a span leaves a drum
   tangent to the drum's circle seen along THAT drum's axis and may lean out of the drum's
   plane (the fleet). At a contact point P with radial unit `r` and the span's other end Q,
   `(Q - P) . r = 0`. This is the rule the parallel solver already used. The literal shortest
   path is not used: with fixed groove planes it has no stationary point once a span has
   fleet. The parallel closed form is unchanged bit for bit; the threshold is the same
   (|cos| within 1e-9 of 1, so tilts under about 4.5e-5 rad are solved as parallel).
2. **Axial position.** A drum's `w` is measured along its OWN axis when the line has any
   non-parallel pair, along the first drum's axis otherwise. `lead` and `turns` work per drum.
3. **Fleet** is reported at each end: `fleet` is the larger, and every span (parallel lines
   too, where they are equal) gains `fleetFrom` and `fleetTo`.
4. **`partforge/lines`.** `line({ rope, through, closed?, name? })` returns `{ lineInfo, report,
   handleInfo }` and is published as a core entry, not a domain (a domain may not import
   another, and phase 4's wiring needs the same core). `LINE_ROPE_MATERIALS` lists the rope
   presets. It places and drives nothing.
5. **Which pieces a line may touch.** A `lines` entry gains `clearance` (mm, default 0) and
   `allow` (sub-part names the line runs on). The pieces checked are every sub-part of the
   view with a mesh, `reference` and `exportable: false` ones included, less `allow`. A
   piece is in contact when the tube's surface is within `max(clearance, CONTACT_EPS)`, which
   is 0.001 mm at clearance 0. A drum left out of `allow` reads as a contact.
6. **Where contacts are read.** At the measured pose (`measure().lines[i].clearance` is
   `{ b, distance, at }`, with `contact: boolean` beside it) and at the 33 even sweep samples
   (`minClearance`, `contacts`, `clearanceSamples`, and `contactsCapped` past 8). There is no
   refinement between samples. The pose reading keeps the nearest piece only. A tube
   wholly inside a piece reads a positive gap (the distance is between surfaces). A sweep that
   rebuilds geometry checks the line against the rebuilt meshes at its rebuild steps.
7. **Budget.** The clearance walks run after every sweep row's length readings, in a second
   pass, on their own budget, `LINE_CLEARANCE_BUDGET_MS` (2000 ms), with the same hard end as
   the length budget (`LINE_SWEEP_BUDGET_MS`), so clearance work never times a length reading
   out. A walk the budget stops carries `clearanceError: "timeout"` (what it read stays). `clearanceError` withholds `lineContacts` unless a contact was already found,
   which then fails the gate.
8. **Closed loops that are not flat.** `tubeMesh` spreads the parallel-transport holonomy
   over the rings of a closed loop, so the last ring meets the first without a twist.

Deviations from the plan, and details:

- **The skew solver is not an iteration over the whole line.** The plan's section 1 and the
  first draft iterated entry and exit angles together (Gauss-Seidel). It refused lines that
  have an answer, and it oscillated on others. `solveSkew` instead solves each drum-to-drum
  span on its own: its one unknown is the angle it leaves the first drum, scanned at 0.5
  degree steps, each sign change refined by bisection (a bisection that does not close is a
  jump of a leaded drum's wrap past a whole turn, not a root), with a search of the residual's
  dips and of nearly-reachable windows between samples. An anchor-to-drum span is closed
  form. When a pair has several groove-tangent spans, the solver keeps the combination whose
  WHOLE line (spans plus wraps) is shortest, which a per-span choice cannot see. It is
  stateless. A `lead` couples spans only through the next drum's entry, so an open line is
  exact in one pass and a loop sweeps until no angle moves more than `TAUT_TOL_DEG`;
  `TAUT_MAX_ITER` bounds every closed loop's sweeps; only a lead makes more than two.
- **Known limits (the solver's header comment).** A window of reachable angles narrower than
  a scan step can be missed when the sampled shortfall does not point to it. The shortest
  line is genuinely discontinuous where a pair's spans are born (a fold), where a window
  opens and where a wrap passes a whole turn, which shows as a jump in `lineDrift`. The
  search over combinations grows with the number of multi-root spans. A skew span costs about
  a millisecond a solve, so a sweep pays that 33 times a line. An explicit `w` on a drum whose
  axis is reversed and nearly parallel to the first drum's changes meaning across the parallel
  threshold (along the first drum's axis on the parallel path, along its own on the skew path),
  so the length jumps there: give an explicit `w` only with axes pointing the same way, or keep
  such drums clearly skew.
- **Refusals** are `SpecError`s naming the pair (`through[i] to through[j]: no tangent between
  these two elements (...)`): an anchor inside a drum's circle along its axis, no reachable
  exit angle, or no groove-tangent span.
- **The gate expression is `lineContacts: 0`**, a bare value. The plan's `"==0"` is not a form
  the assertion DSL accepts.
- **`lineContacts` has no message hook**, so the failing gate names the line and the piece in
  its `note` (`line "rope" touches piece "post"`), and the sweeps line says `rope touches
  post at 41.5`. Measure's `lines:` line says `clear 3.20mm of post`.
- **Lint.** `line-bad-source` also checks `clearance` (a number of at least 0), `allow` (an
  array of names) and that each name is a sub-part. `line-unchecked-contacts` (a warning) fires
  for a line that shows in a view holding an exportable sub-part it does not `allow`, when the
  part declares `verify.sweeps` and no `lineContacts` expectation. `capstan-joint.js` now
  allows `drum` and `pulley` and gates `lineContacts: 0`; its golden gains that one check.
- **The contact code stays out of lint's and the worker's eager closure.**
  `oracle/line-contacts.js` reaches the BVH through `collide/world.js` and is imported only
  from `oracle/measure.js` and `oracle/sweep.js`. It builds a small world per query (the tube
  first, the caller's piece indexes borrowed) and frees it.
- **Out of scope, as planned.** `capstan()` still requires parallel axes. A drag does not
  stop at a line and the viewer draws no contact tint (section 5). Phase 4
  (`partforge/wiring`, slack lines) is below; phase 5 is still to come.

Phase 4 as built (0.238.0): `partforge/wiring` routes electrical cables between ports, through
clips and across joints. `lines/slack.js` solves a loop's shape, `domains/wiring/` holds `harness`
and the three crossings, and a cable is an ordinary entry of the part's `lines` block, so the
drawing, the cached preview, the sweeps and `lineContacts` of phases 2 and 3 apply to it. The
guide is `docs/domains/wiring.md`, the reference part `src/parts/cable-arm.js`. The plan
(`docs/superpowers/plans/2026-12-24-lines-phase4-wiring.md`) settled eight points:

1. **Newton on the bending energy, not `solve/dls.js`.** The system is tridiagonal, so a solve
   costs about 0.02 ms against 26 ms, and nothing holds a last shape: an unsettled pose throws.
2. **The author says which way a loop bulges.** Both sides are often stable.
3. **A snap-through is real, so it is reported** as the limit `flip`, not hidden.
4. **A loop's length and a wrap's turns are found when left out**, and cached by layout.
5. **`bend`, `kink` and `twist` are judged at the pose**, so a sweep finds where they fail; `over` gives a
   crossing's worst over its range. `flip` belongs to the range and is judged there. A pose outside a
   crossing's `range` fails a fifth limit, `range`, since no flip was looked for there.
6. **One gate, `lineLimits: 0`**, for every line's own limits, a rope's `minBendRatio` included. It is withheld when no line in the view has one.
7. **Connector access is a declared volume**: a hidden straight line `access:<port>`, read by
   `lineContacts`. `connector-no-access` warns when it is not declared or not read.
8. **Cables are a domain of their own**, over the shared `lines/` core.

What differs from the plan, or was settled while building:

- **Clips.** A clip with a `dir` holds the cable, and its kink is the worse of the angles to the
  legs on either side (limit 5°). One without is a bend point, rounded on the inside. A crossing must start
  and end at a clip with a `dir`. The sign of a `dir` follows the fixed leg beside it.
- **Access runs along the port's `dir`**, where the plan had it opposite, and starts 0.1 mm off the
  port. `flex-unanchored` means a crossing that starts or ends at a port.
- **`angle` is the turn of the point after the crossing against the one before.** The end-turn rule is symmetric,
  so a loop listed from either end is the same loop. In a random sample the symmetric rule
  newly refused 3 loops in 2581, and 6 in 6000 differ slightly between the two listings; accepted.
- **`serviceLoop`'s `frame` must be one of its two clips' frames**, and a loop that hangs away from `bulge`
  at every angle is refused. The range is at most 720°.
- **The loop's length is the shortest found, not proved.** A ladder of 16 geometric steps from 1.02 to 3 times the
  reach, then 8 halvings, skipping lengths that hang on the wrong side. Longer is not always gentler.
- **The slack solver has a second, lopsided seed** for ends that mirror each other, where every step from
  the symmetric bow stays symmetric and closes in on a saddle. Its last resort accepts a looser
  settling. A pose that still fails is retried slightly longer (1e-6, then 1e-4 of the length);
  fewer than 1 in 15,000 stay "could not be calculated". A shape that jumps and returns is not a flip.
- **The wrap's curve is t⁶(7 − 6t)**, tangent at both ends. The plan's t³ failed its own kink limit.
- **`spacing` is reported and is no limit.** The automatic turns are the fewest whose `over.spacing` is at least the cable's
  diameter, else the fewest that take up the range. A wrap has at most 100 turns.
- **`minBendMoving`** holds the crossings, `minBend` the fixed corners.
- **A malformed limit makes the line unreadable** (a `SpecError`), so it withholds the gate rather
  than passing without it.

Cost. A layout's first solve is about 31 ms for a ±90° loop and 277 ms at ±360°; later poses read
the cache. `npm run bench:pose` on an M1 Max, main-thread script ms a frame, median / p95:
cable-arm.html 14.9 / 17.6 dragging the tip (65 fps), 6.1 / 9.1 on the elbow's ring (118 fps) and
0.5 / 1.1 hovering. The arm and the hand match main: robot-arm dragTip 7.4 / 15.1 (main 7.8 / 13), hand
dragTip 11.5 / 16.6 (main 11.1 / 17.1). The cable arm's default verify takes about 5.4 s, of the
7 s an inspect may take.

Known limits: loops and wraps are flat; no gravity; nothing reads a cable against itself or
another; a drag does not stop at a cable; a solid that encloses a connector's whole access length
reads as clear; and no gate catches a wrong sign on a `throughBore`, whose length never changes.

Follow-ups in the API, from writing the cable arm:

- The wrap's winding, with where the housing sits, decides the automatic turns (1.1 or 1.9 there), and nothing
  tells the author which is better.
- A wrong `dir` at a wrap's clip reads only as `kink 180`; it could say that the cable winds against the clip.
- The hub clip's tangent and the point where the cable turns up are worked out by hand (`RISE`, `HUB`). A helper
  would remove the hardest lines of the part.
- `report()`'s `minBend` is the bend nearest its own limit, often a fixed corner. A `minBendMoving`
  reading would save a walk through `segments`, in the drag readout too.
- A sweep closes in on the bend nearest its limit, and a rounded corner, always at its limit, can hide a
  tighter moment of a crossing between two samples (2.3% is the largest miss seen).
- `domains/wiring/check.js` repeats the input checks of `domains/mechanisms/frame.js`, since a domain
  may not import another. Moving them to core changes mechanisms too, so it is a change of its own.

After the merge, in partforge-cloud: `partforge/wiring` joins `PARTFORGE_SUBPATHS`, with
`src/sandbox/wiring-module.js`, a loader entry and a smoke test. Its `DOMAINS` test fails until
that is done, so the gap cannot pass unnoticed.

Phase 5 still holds: out-of-plane slack, bundles, and the cut list in the kit.

Phase 1 is useful by itself: it answers the capstan joint's design questions at one
pose and, through a probe sampled by the part, over a range.

## Tests

- `test/lines-taut.test.js`: closed forms against hand-worked cases (two equal
  pulleys, open and crossed; a 5:1 pair; an offset drum's fleet angle and helix
  length).
- `test/capstan.test.js`: ratio, `angleOf`, `place` identity with `beltDrive` on a
  shared fixture; a concentric drive reads zero drift over a full sweep; an
  eccentric one reads the drift geometry predicts.
- `test/lines-layering.test.js`: `lines/` is DOM-free, three-free and reaches no
  domain; `domains/wiring/` reaches no other domain.
- Phase 2: a fixture whose rope goes slack fails `lineDrift`; the verify golden is
  re-recorded in the same commit and the diff read.
- Phase 3: a preview mounted with the part re-poses its rope to match the live
  mount at the same params; one mounted without it keeps the file's tube; older
  encoder versions still decode.
- Phase 4: `slack.js` against the analytic planar elastica for a symmetric loop;
  cold and warm solves equal bit for bit.

## Decisions Scott made (2026-11-20)

1. **A new top-level `lines` key**, the twin of `handles`. Lines are never
   discovered by scanning `derive`.
2. **Ship a material preset table** (`lines/materials.js`) with sourced values.
   Every preset names its source in a comment; explicit numbers on the rope or
   cable always win over the preset, and an unknown material is an error.
3. **Lines are display meshes**, not a scene overlay, so captures, `softrender/`
   and the cached preview all show them.

## Still open

4. **Where the gates live.** Core `VIEW_METRICS` (recommended, since the sweep
   engine is core and reads the lines) or wiring `oracle.metrics` (which today
   merge into sub-part metrics only, so that route needs a registry change first).
   *Taken as recommended in phase 2 (0.225.0): `lineDrift` and `lineBend` are core
   `VIEW_METRICS`.*
5. **Capstan in mechanisms, cable in a new domain** (recommended), or one
   `partforge/lines` domain holding both.
   *Taken as recommended in phase 4 (0.238.0): `partforge/wiring`.*
6. **Withholding the verdict.** Should a line riding a moving frame with no sweep
   hold `verify.ok` at null, as an unswept motion does, or only warn? Recommended:
   warn in phase 2, revisit after the capstan joint has been through it.
   *Taken as recommended in phase 2 (0.225.0): `line-unswept` is a lint warning and never
   withholds `verify.ok`.*
