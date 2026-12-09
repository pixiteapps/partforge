# Lines phase 3c: skew axes and line contacts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A taut line can run over drums whose axes are not parallel, a part can route one with a general `line()` helper, and the checker reports and gates a line that comes closer than its clearance to a piece (`lineContacts`).

**Architecture:** `lines/taut.js` keeps its closed form for parallel axes, bit for bit, and gains an iterative path for any other set of axes. A new pure `lines/line.js` wraps the solver as a line source (`lineInfo()`, `report()`), published as `partforge/lines`. A new `oracle/line-contacts.js` indexes each line's tube and asks the collision world for its distance to the view's pieces, at the measured pose and at each sweep sample; the `lineContacts` view gate reads those rows.

**Tech Stack:** plain ESM JS, vitest.

**Spec:** `docs/superpowers/specs/2026-11-20-lines-rope-and-cable-design.md` — §1 (`taut.js`: "A skew pair is solved by iterating the entry and exit angles"), §4 (`minClearance`, `lineContacts`), the phase table's row 3. This plan is 3c, the last part of phase 3.

## Global Constraints

- Branch `claude/lines-phase3c`, stacked on `claude/lines-phase1` (PR #360, which now holds phases 1–3b).
- Every result of `solveTaut` for all-parallel axes is unchanged, bit for bit. `test/lines-taut.test.js`, `test/oracle-lines.test.js` and `test/verify-golden.test.js` pass without re-recording, except for the golden's new `lineContacts`-related keys if a fixture declares lines (read the diff; re-record only with `PARTFORGE_RECORD_VERIFY_GOLDEN=1` and say so in the commit).
- `src/framework/lines/` stays pure and worker-safe: no DOM, no three, no kernel, no BVH, no domain import. `lines/line.js` imports only `taut.js`, `materials.js` and `geometry/errors.js`.
- `oracle/line-contacts.js` reaches the BVH through `collide/world.js`, so it must stay out of the worker's eager closure and out of lint's closure (`test/worker-layering.test.js`): it is imported only from `oracle/sweep.js` and `oracle/measure.js`, which are already lazy.
- A line source is recognised by plain data only (`lineInfo().kind === "partforge.lines"`), never `instanceof`.
- A part with no `lines` block, and a line with no `clearance`/`allow` change, pay nothing new: no tube is meshed for contacts unless the view declares a line.
- A drag does not stop at a line and the viewer adds no contact tint (spec §5). Out of scope.
- `capstan()` still requires parallel axes. Out of scope.
- Version: `package.json` / `package-lock.json` to **0.217.0** (#360 is 0.216.0). `PREVIEW_ENCODER_VERSION` does not change.
- Node 24: `export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH`. Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Decisions taken for this plan (controller's calls; record them in the spec in Task 7)

1. **What "tangent" means on a skew pair.** A rope sits in each drum's groove, so its span leaves a drum tangent to the drum's circle *as seen along that drum's axis*, and may lean out of the drum's plane (the fleet angle). This is the rule the parallel solver already uses. The condition at a drum with contact point `P`, radial unit `r̂` at `P`, and the span's other end `Q` is `(Q − P) · r̂ = 0`. The literal shortest path is not used: with fixed groove planes it has no stationary point when the span has fleet.
2. **Axial position on a skew line.** A drum's `w` is measured along its OWN axis when the line has any non-parallel pair (along the first drum's axis otherwise, as today). `lead` and `turns` work per drum as today.
3. **Fleet on a skew span** is reported per end: `fleet` stays the larger of the two, and `fleetFrom` / `fleetTo` are added to every span (equal on a parallel line).
4. **A public helper.** The skew solve needs a caller, so this phase ships `line()` as `partforge/lines`, the entry the spec's phase 1 note deferred "until a second caller needs it". It is a core entry, not a domain (a domain may not be imported by another, and phase 4's wiring domain needs the same core).
5. **Which pieces a line may touch.** A `lines` entry gains `clearance` (mm, default 0) and `allow` (sub-part names the line runs on: its drums and termination blocks). A line is in contact with a piece when its tube surface is closer than `clearance` to it; at `clearance: 0`, when it is closer than `−TOUCH_TOL_MM` is not readable from a distance query, so 0 means "distance ≤ `CONTACT_EPS`" (`collide/pairs.js`). An allowed piece is never queried. A drum left out of `allow` reads as a contact; the gate's hint says to list it.
6. **Where contacts are read.** At the measured pose (`measure().lines[i].clearance`) and at the 33 even sweep samples (`row.lines[i].minClearance`, `contacts`). No refinement between samples: the row already says `linesSampled: true`. Pieces are placed by the sweep's own matrices at each sample; on a sweep that rebuilds geometry the line is checked against the rebuilt meshes at the rebuild steps only, and the reading says `clearanceSamples`.
7. **Budget.** Contact queries need the BVH, so they are charged to the line pass's budget (`LINE_SWEEP_BUDGET_MS`) like the length readings, after them. A reading the budget stops carries `clearanceError: "timeout"`, which withholds `lineContacts` and nothing else.
8. **Closed loops that are not flat.** `tubeMesh` spreads the parallel-transport holonomy angle evenly over the rings of a closed loop, so the last ring meets the first without a twist.

## Review Focus

1. Two drums on perpendicular axes whose circles cannot be joined by any groove-tangent span (one sits inside the other's shadow): `solveTaut` throws a `SpecError` naming the pair, never returns NaN or loops forever. → Task 1.
2. Axes within 1e-9 of parallel must take the closed-form path; axes 1e-6 off parallel must take the iterative path and agree with the closed form to 1e-6 mm. → Task 1.
3. A line whose wrapped drum is missing from `allow`: one contact per sample, the row's `contacts` capped (not 33 copies in the report), and the gate message names the piece and the hint. → Tasks 4, 5.
4. A view whose line cannot be read (bad source): `lineContacts` is withheld, not 0. → Task 5.
5. A `lines` entry with `allow: ["nope"]` or `clearance: -1`: lint error `line-bad-source`; the oracle ignores an unknown name and treats a bad clearance as 0. → Tasks 3, 6.

---

### Task 1: Skew axes in `solveTaut`

**Files:**
- Modify: `src/framework/lines/taut.js`
- Test: `test/lines-taut.test.js`

**Interfaces:**
- Produces: `solveTaut({ d, through, closed })` accepts drums on any axes. Result shape as today, plus `spans[i].fleetFrom`, `spans[i].fleetTo` (degrees, each end's angle off that end's drum plane; an anchor end reads 0) with `fleet = max(fleetFrom, fleetTo)`; `wraps[i].axis` (the drum's unit axis). Exports `TAUT_MAX_ITER = 60`, `TAUT_TOL_DEG = 1e-10`.

- [ ] **Step 1: Write the failing tests** in `test/lines-taut.test.js`, replacing the "refuses a skew pair" half of the existing test (keep its overlapping-drums half):

```js
describe("skew axes", () => {
  const a = { kind: "anchor", at: [-50, 0, 0] }, b = { kind: "anchor", at: [0, 60, 40] };
  it("one drum between two anchors, axis tilted: both spans are groove-tangent", () => {
    const axis = [0, Math.sin(0.3), Math.cos(0.3)];
    const r = solveTaut({ d: 2, through: [a, { kind: "drum", name: "idler", center: [0, 0, 0], axis, radius: 9, side: "ccw" }, b] });
    // each span is perpendicular to the drum's radial at its contact point
    const pts = r.points, first = pts[1], last = pts[pts.length - 2];
    const radial = (p) => { const w = p[1] * axis[1] + p[2] * axis[2]; return [p[0], p[1] - w * axis[1], p[2] - w * axis[2]]; };
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    expect(Math.abs(dot(radial(first), [first[0] - a.at[0], first[1] - a.at[1], first[2] - a.at[2]]))).toBeLessThan(1e-6);
    expect(Math.abs(dot(radial(last), [b.at[0] - last[0], b.at[1] - last[1], b.at[2] - last[2]]))).toBeLessThan(1e-6);
    expect(r.wraps[0].angle).toBeGreaterThan(0);
    expect(r.length).toBeCloseTo(r.spans[0].length + r.spans[1].length + r.wraps[0].length, 9);
  });
  it("two drums on perpendicular axes: tangent at both ends, fleet reported per end", () => {
    const r = solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-40, -10, 0] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "q", center: [30, 20, 15], axis: [1, 0, 0], radius: 6, side: "cw" },
      { kind: "anchor", at: [30, 60, 40] }] });
    const s = r.spans[1];
    expect(s.fleet).toBe(Math.max(s.fleetFrom, s.fleetTo));
    expect(Number.isFinite(r.length)).toBe(true);
  });
  it("nearly parallel axes agree with the closed form", () => {
    const mk = (tilt) => solveTaut({ d: 1, through: [
      { kind: "anchor", at: [-40, -10, 0] },
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "q", center: [30, 5, 0], axis: [0, Math.sin(tilt), Math.cos(tilt)], radius: 6, side: "cw" },
      { kind: "anchor", at: [70, -10, 0] }] });
    expect(mk(1e-6).length).toBeCloseTo(mk(0).length, 4);
  });
  it("a pair no groove-tangent span joins throws a SpecError naming the pair", () => {
    expect(() => solveTaut({ d: 1, through: [
      { kind: "drum", name: "p", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw", fixed: { wrap: 10 } },
      { kind: "drum", name: "q", center: [0, 0, 3], axis: [1, 0, 0], radius: 6, side: "cw", fixed: { wrap: 10 } }] }))
      .toThrow(/through\[0\] to through\[1\]/);
  });
  it("a closed loop over three drums, one tilted, closes", () => {
    const r = solveTaut({ d: 1, closed: true, through: [
      { kind: "drum", name: "a", center: [0, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "b", center: [50, 0, 0], axis: [0, 0, 1], radius: 8, side: "ccw" },
      { kind: "drum", name: "c", center: [25, 40, 5], axis: [0.2, 0, 0.98], radius: 8, side: "ccw" }] });
    expect(r.points[0]).toEqual(r.points[r.points.length - 1]);
  });
});
```

- [ ] **Step 2: Run** `npx vitest run test/lines-taut.test.js` — the new block fails with "a skew pair is not solved yet".

- [ ] **Step 3: Implement.** In `readElements`, stop throwing on a non-parallel axis: record `skew = true` and give every drum its own `{ x, y, z }` basis (`basisFor(unit)`), its own `s` and `lead` unflipped, and `w` along its own axis (decision 2). When `skew` is false, run today's code path untouched (Global Constraint: bit for bit).

  The skew path, in a new `solveSkew(els, d, closed)`:
  - The unknowns are one entry angle and one exit angle per drum that has a free span on that side. Start each from the closed-form tangent of the drums projected into that drum's own plane.
  - Iterate (Gauss–Seidel, at most `TAUT_MAX_ITER` sweeps): for each span end on a drum, hold the span's other end `Q` fixed (an anchor's point, or the other drum's current contact point at its current axial position) and set this end's angle to the point-to-circle tangent of `Q` projected into this drum's plane, taking the root the drum's `side` and the travel direction pick (the same sign rule as `tangent()` with the other element's radius 0). Recompute `wrap`, then `wIn`/`wOut` from `lead`, after each drum's update. Stop when no angle moved more than `TAUT_TOL_DEG`.
  - `Q` inside this drum's circle in projection, or no convergence, is `fail("through[i] to through[j]", "no tangent between these two elements …")`.
  - Points, lengths, wraps and spans are then built as today, each arc in its own drum's basis; a span's length is the 3D distance between its two contact points; `fleetFrom`/`fleetTo` are `asin(|u · z|)` of the span's unit direction against each end's axis.
  - The parallel path also reports `fleetFrom = fleetTo = fleet` and `wraps[i].axis`.

- [ ] **Step 4: Run** `npx vitest run test/lines-taut.test.js test/oracle-lines.test.js test/mechanisms*.test.js` — all pass.

- [ ] **Step 5: Commit** — `lines: solve taut lines over skew axes`.

---

### Task 2: A closed loop that is not flat has no twist at its seam

**Files:**
- Modify: `src/framework/lines/tube.js`
- Test: `test/lines-tube.test.js`

**Interfaces:**
- Produces: `tubeMesh(points, { closed: true })` on a non-planar loop: ring 0's vertex `j` and the transported ring that would follow the last ring differ by less than 1e-6 mm.

- [ ] **Step 1: Write the failing test**

```js
it("a closed loop that is not flat closes without a twist", () => {
  const n = 48, pts = [];
  for (let i = 0; i <= n; i++) { const a = (2 * Math.PI * i) / n; pts.push([30 * Math.cos(a), 30 * Math.sin(a), 8 * Math.sin(2 * a)]); }
  const m = tubeMesh(pts, { radius: 1, closed: true });
  const sides = 12;
  // every quad of the last band is near-planar and its edges are short: no vertex jumps round the ring
  for (let j = 0; j < sides; j++) {
    const a = 3 * ((n - 1) * sides + j), b = 3 * j;
    const d = Math.hypot(m.positions[a] - m.positions[b], m.positions[a + 1] - m.positions[b + 1], m.positions[a + 2] - m.positions[b + 2]);
    expect(d).toBeLessThan(6); // one segment's length, about 3.9 mm, plus the tube's lean; a twisted seam reads up to 2 mm more per side step
  }
  const twist = seamTwist(pts, { closed: true });
  expect(Math.abs(twist)).toBeLessThan(1e-6);
});
```

`seamTwist(points, { closed })` is a new export of `tube.js`: the angle (radians) between the first ring's frame and the last ring's frame carried once more round to the first point, after the correction. Before the fix it is the loop's holonomy and the test fails.

- [ ] **Step 2: Run** `npx vitest run test/lines-tube.test.js` — fails (`seamTwist` not exported).

- [ ] **Step 3: Implement.** After the parallel-transport pass on a `loop`, transport the last frame over the closing segment to point 0, measure its signed angle to `frames[0]` about `tan[0]`, and rotate frame `i` about `tan[i]` by `−angle · i / n`. An open line and a planar loop (angle under 1e-12) are untouched, so every existing tube is bit-identical.

- [ ] **Step 4: Run** `npx vitest run test/lines-tube.test.js test/render-lines.test.js test/gltf` — pass.

- [ ] **Step 5: Commit** — `lines: no twist at the seam of a closed tube`.

---

### Task 3: `line()` and the `partforge/lines` entry

**Files:**
- Create: `src/framework/lines/line.js`, `src/lines.js`, `types/lines.d.ts`, `test/lines-line.test.js`
- Modify: `package.json` (`exports["./lines"]`, `files` if types are listed), `test/lines-read.test.js` or the layering test that walks `lines/` (add `line.js`), `src/framework/lines/read.js` (`normalizeLines` reads `clearance`, `allow`)

**Interfaces:**
- Consumes: `solveTaut` (Task 1), `resolveRope(fail, rope)` from `lines/materials.js`.
- Produces:
  - `line({ rope, through, closed = false, name = "line" })` → `{ lineInfo(), report(), handleInfo() }`. `rope` as `capstan`'s. `through` as `solveTaut`'s. Throws `SpecError` with the `line:` prefix.
  - `lineInfo()` → `{ kind: "partforge.lines", lines: { [name]: { mode: "taut", d, closed, length, bendRatio, minBendRatio, points } } }`, `bendRatio` the smallest `2 · radius / d` over the drums (null with none), points rounded to 1e-3 as `capstan` does.
  - `report()` → `{ length, spans: [{ from, to, length, fleet, fleetFrom, fleetTo }], wraps: [{ on, angle, turns, bendRatio, runOff }], bend: { min, required?, ok? } }`, numbers rounded to 1e-3.
  - `handleInfo()` → `{ kind: "partforge.points", points: { "<element name>.center" | "<anchor name>": [x, y, z] }, axes: { <drum name>: { origin, direction } }, lines: [] }` for named elements only.
  - `normalizeLines(part)` entries gain `clearance` (a finite number ≥ 0, else 0) and `allow` (an array of strings, else `[]`).
  - `src/lines.js` exports `line` and `LINE_ROPE_MATERIALS` (the preset names from `materials.js`).

- [ ] **Step 1: Write the failing tests** (`test/lines-line.test.js`): `line()` over the Task 1 perpendicular-drum fixture returns a `lineInfo()` whose `readLine` reading (`lines/read.js`) has the solver's length; `report().bend.ok` is false when `rope.minBendRatio` is 20 and a drum's ratio is 12; an unknown `rope.material` throws; `handleInfo().kind === "partforge.points"`; the entry `src/lines.js` imports nothing outside `src/framework/lines/` and `geometry/errors.js` (walk its import closure as `test/organic-domain.test.js` does). In `test/lines-read.test.js`: `normalizeLines` reads `clearance: 0.5, allow: ["drum"]`, and reads `clearance: -1` as 0 and `allow: "drum"` as `[]`.

- [ ] **Step 2: Run** `npx vitest run test/lines-line.test.js test/lines-read.test.js` — fail.

- [ ] **Step 3: Implement** the three files and the `exports` entry (`"./lines": { "types": "./types/lines.d.ts", "default": "./src/lines.js" }`, the shape `./mechanisms` uses). `types/lines.d.ts` declares `line`, its argument and result types, and re-uses `LineInfo` from `types/mechanisms.d.ts` by import.

- [ ] **Step 4: Run** the two test files, `npx vitest run test/package-exports*.test.js test/worker-layering.test.js`, and `npm run typecheck` — pass.

- [ ] **Step 5: Commit** — `lines: line(), published as partforge/lines`.

---

### Task 4: Reading a line's clearance to the pieces

**Files:**
- Create: `src/framework/oracle/line-contacts.js`, `test/oracle-line-contacts.test.js`
- Modify: `src/framework/oracle/lines.js` (no import of the new file; only the row shape's doc comment), `src/framework/oracle/sweep.js`, `src/framework/oracle/measure.js`

**Interfaces:**
- Consumes: `readLine`, `normalizeLines` (`clearance`, `allow`), `tubeMesh`, `createCollisionWorld` / `buildIndex` / `disposeIndexes` (`collide/world.js`), `CONTACT_EPS` (`collide/pairs.js`).
- Produces, in `oracle/line-contacts.js`:
  - `LINE_CONTACTS_MAX = 8`.
  - `lineClearance(reading, decl, world, mats, names)` → `{ distance, b, at: [x, y, z] } | null`: the tube of `reading` (radius `reading.d / 2`, `closed` as read) indexed once, queried against every name in `names` not in `decl.allow` and not excluded by `mats`, the smallest distance with the piece and the point on the piece. `null` when no piece is left to query. Frees its tube index before it returns.
  - `inContact(c, decl)` → `c != null && c.distance <= Math.max(decl.clearance, CONTACT_EPS)`.
- Produces, in reports:
  - `measure().lines[i].clearance`: `lineClearance` at the measured pose, or absent when the line could not be read; `clearanceError` (first line of the message) when the query threw.
  - each sweep row's `lines[i]`: `minClearance: { distance, b, at, value }` (the smallest over the samples, `value` the motion value), `contacts: [{ b, distance, at, value }]` (one per piece, at the sample where that piece was nearest, only pieces `inContact`, at most `LINE_CONTACTS_MAX`, `contactsCapped: true` past it), `clearanceSamples` (how many samples were queried). A reading the budget stopped: `clearanceError: "timeout"`.

- [ ] **Step 1: Write the failing tests** (`test/oracle-line-contacts.test.js`, booting Manifold with `createManifoldKernel` from `partforge/testing`). Fixture part, inline: two cylinders `drum` and `pulley` placed by a `capstan`, a third sub-part `post` (a 4 mm cylinder) placed where the rope's free span passes at `motorAngle` 0 when `p.postIn` is 1 and 20 mm away when 0; `lines: { rope: { on: "drive", allow: ["drum", "pulley"] } }`; `verify.sweeps: [{ param: "motorAngle" }]`.
  - `postIn: 0`: `measure().lines[0].clearance.b === "post"` with `distance` near 20 − the radii; the sweep row's `lines[0].contacts` is `[]`.
  - `postIn: 1`: `clearance.distance <= CONTACT_EPS`; the row's `contacts[0].b === "post"`; `minClearance.b === "post"`.
  - `allow: []`: the row's `contacts` names `drum` and `pulley`, each once.
  - `allow: ["drum", "pulley", "nope"]`: same as the first case (an unknown name is ignored).
  - a stopped clock with `LINE_SWEEP_BUDGET_MS` spent (`lineBudget({ now, ms: 0 })` handed to `runSweeps`): `lines[0].clearanceError === "timeout"` or the reading's own `error === "timeout"`.

- [ ] **Step 2: Run** `npx vitest run test/oracle-line-contacts.test.js` — fail.

- [ ] **Step 3: Implement.**
  - `line-contacts.js` as above. The tube joins the world as a borrowed index under the name `line:<decl.name>`; query with `world.distances(mats, { names: [thatName], pairs })` restricted to the line-versus-piece pairs, or build a second small world of `{ tube } ∪ pieces' borrowed indexes` if `createCollisionWorld` cannot take a late name — pick whichever needs no change to `world.js`'s public shape; pieces' indexes are never rebuilt per sample.
  - `sweep.js`: `withLines` needs the pieces at each sample. Extend `sweepLines`' caller, not `sweepLines`: after the length pass, when the view has a line with pieces to query, walk the same `LINE_SWEEP_SAMPLES` values; at each, `resolveParams` (through `withDeriveMemo` so the length pass's derive is shared where the scope allows), place the pieces with the sweep's own matrix function (`relativeMatsAt` / `matsOf` as `sweepOne` builds them — expose what `sweepOne` already has as a small `piecesAt(v)` closure returned beside its row; for a `still` row the pieces sit at the measured pose), and call `lineClearance`. On a rebuild sweep use the rebuilt world at each rebuild step and count those in `clearanceSamples`. Charge the walk to `lineClock`.
  - `measure.js`: after `measureLines`, when the report has built meshes for the view, add `clearance` per readable line from the meshes and placements `measure()` already holds (the gaps pass's). Free every index it builds.

- [ ] **Step 4: Run** `npx vitest run test/oracle-line-contacts.test.js test/oracle-lines.test.js test/oracle-sweep.test.js test/measure-sweeps.test.js test/measure-memo.test.js test/worker-layering.test.js test/core-guards.test.js` — pass. `npx vitest run test/verify-golden.test.js`: read any diff; re-record only for new keys on fixtures that declare lines.

- [ ] **Step 5: Commit** — `oracle: a line's clearance to the pieces, at the pose and along sweeps`.

---

### Task 5: The `lineContacts` gate and the CLI line

**Files:**
- Modify: `src/framework/verify-metrics.js`, `bin/sweep-text.js`, `bin/cli.js`, `docs/ERROR-PATTERNS.md`
- Test: `test/verify-lines.test.js`, the CLI text test that covers `lineText` (`test/cli-*.test.js`; add to the file that already tests `sweep-text.js`)

**Interfaces:**
- Consumes: Task 4's row fields.
- Produces:
  - `VIEW_METRICS.lineContacts`: `{ kind: "gate", extract, withheld, withheldHint, hint, skipMessage, pattern: "line-contacts", locate }`. `extract(r)`: `null` when `!r.lines` (plain skip); `null` when any declared line could not be read at the pose or along a sweep, or any reading has `clearanceError` (withheld, message from `unreadText` or "a line's clearance could not be read: timeout"); otherwise the number of distinct `(line, piece)` pairs in contact over `r.lines[i].clearance` (through `inContact` with the view's declaration) and every row's `contacts`. Like `lineBend`, it is evaluated from the pose alone on a quick lap. `locate`: the first contact's `at`.
  - Hint: `"a line comes closer than its clearance to a piece — the contact names the line, the piece and where; if the line runs on that piece (a drum, a termination block), list it in the line's allow; otherwise move the piece or reroute the line"`.
  - CLI: `lineText` appends `, clear 3.20mm of post` to a line's pose text when `clearance` is present, and the sweep line appends `, rope touches post at 41.5` for the first contact.
  - `docs/ERROR-PATTERNS.md`: a `## line-contacts` pattern (symptom: the gate's message; cause; fix: `allow`, `clearance`, rerouting).

- [ ] **Step 1: Write the failing tests** in `test/verify-lines.test.js` with the Task 4 fixture and `verify.expect._view.lineContacts: "==0"`: passes at `postIn: 0`; fails at `postIn: 1` with a message naming `rope` and `post`; with `allow: []` fails naming `drum`; with the line's `on` pointing at a non-source the check's status is the withheld one and `verify.ok` is `null`. CLI text: `lineText({ name: "rope", length: 286.51, bendRatio: 10, clearance: { distance: 3.2, b: "post" } })` contains `clear 3.20mm of post`.

- [ ] **Step 2: Run** — fail.

- [ ] **Step 3: Implement** as specified, beside `lineBend` and `lineDrift`.

- [ ] **Step 4: Run** `npx vitest run test/verify-lines.test.js test/verify-golden.test.js test/cli*.test.js test/error-patterns*.test.js` — pass.

- [ ] **Step 5: Commit** — `verify: the lineContacts gate`.

---

### Task 6: Lint, and the reference part

**Files:**
- Modify: `src/framework/lint/rules-lines.js`, `src/parts/capstan-joint.js`, `types/index.d.ts` (the `lines` entry's `clearance`, `allow`)
- Test: `test/lint-lines.test.js`, `test/capstan-joint*.test.js` (the file that already measures the part)

**Interfaces:**
- Produces: `line-bad-source` (error) also fires for `clearance` that is not a finite number ≥ 0, for `allow` that is not an array of strings, and for an `allow` name that is no sub-part of the part. New warning `line-unchecked-contacts`: a `lines` entry whose view has other exportable sub-parts and declares `verify.sweeps`, but no `verify.expect._view.lineContacts`.
- `capstan-joint.js`: `lines.rope` gains `allow: ["drum", "pulley"]` (its real sub-part names; read the file), and `verify.expect._view.lineContacts: "==0"`.

- [ ] **Step 1: Write the failing tests**: each bad shape gives exactly one `line-bad-source`; the warning fires on the Task 4 fixture without the expectation and not with it; `npx partforge measure src/parts/capstan-joint.js` (through the test's `measure` + `verify`) reports `lineContacts` 0 and `verify.ok === true`.
- [ ] **Step 2: Run** — fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run test/lint-lines.test.js test/capstan-joint*.test.js test/lint*.test.js`, `npm run lint`, `npm run typecheck`, `npx partforge lint src/parts/capstan-joint.js`, `npx partforge measure src/parts/capstan-joint.js` — pass; the measure output shows the `clear …` text.
- [ ] **Step 5: Commit** — `lint and capstan-joint: line clearance`.

---

### Task 7: Docs, spec record, version

**Files:**
- Modify: `docs/AUTHORING-PARTS.md` ("Lines": `clearance`, `allow`, `lineContacts`, and a short `line()` example over a tilted idler), `docs/domains/mechanisms.md` (one pointer to `partforge/lines` from the capstan section), `docs/superpowers/specs/2026-11-20-lines-rope-and-cable-design.md` ("Phase 3c as built (0.217.0)" with the eight decisions above as deviations/details; update the "Still to come" sentences), `AGENTS.md` (the `lines/` bullet: `line.js`, the skew path, `oracle/line-contacts.js`, `lineContacts`; drop "Still to come: 3c"), `package.json`, `package-lock.json` (0.217.0)
- Test: whichever docs-parity tests cover the files touched (`test/domain-index.test.js`, `test/kernel-contract.test.js`, `test/error-patterns*.test.js`, the AUTHORING parity test)

- [ ] **Step 1:** Write the docs. The AUTHORING example must be code that runs: add it to the docs-snippet test if "Lines" snippets are already executed there; otherwise add one test in `test/lines-line.test.js` that builds the same `through` list.
- [ ] **Step 2:** Bump the version with a text edit (not `npm version`).
- [ ] **Step 3: Run** `npm test` (whole suite), `npm run typecheck`, `npm run lint`. Expected: all pass.
- [ ] **Step 4: Commit** — `Lines phase 3c: docs, spec record, 0.217.0`.
