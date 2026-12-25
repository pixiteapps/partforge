# Lines phase 4: slack cables and `partforge/wiring` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A part can route an electrical cable through moving joints, see it move while posing, and have its tightest bend, twist and clearance checked over the whole motion.

**Architecture:** A new pure solver, `lines/slack.js`, shapes a fixed-length cable between two clamped ends in a plane. A new domain, `domains/wiring/` (`partforge/wiring`), turns a declared harness into line sources (`lineInfo()`), so drawing, sweeps, the cached preview and `lineContacts` work as they do for ropes. Core gains a generic `limits` list on a line's reading and one gate over it, `lineLimits`.

**Tech Stack:** plain ESM JS, vitest.

**Spec:** `docs/superpowers/specs/2026-11-20-lines-rope-and-cable-design.md` — §1 (`slack.js`), §3 and §4 (slack columns), §5 (readout, tint), §6 (the wiring domain), the phase table's row 4. All of phase 4, one PR.

## Global Constraints

- Branch `claude/lines-phase4`, from `main` at 0.236.0. Version to **0.237.0** (`package.json` and `package-lock.json`); re-check `npm view partforge version` before the PR.
- `src/framework/lines/` stays pure and worker-safe: no DOM, three, kernel, BVH or domain import. `slack.js` imports nothing.
- `domains/wiring/` imports `lines/`, `geometry/xform.js`, `geometry/errors.js` and its own files; never another domain. Its lint rules import `lint/finding.js` only.
- Limbs, harnesses and lines are recognised by plain data (`.frames`, `harnessInfo().kind`, `lineInfo().kind`), never `instanceof`.
- Every solve is stateless: the same input gives the same bits, whatever was solved before. A cache is keyed on the full input.
- Taut lines, `capstan()` and `line()` give unchanged results. `test/verify-golden.test.js` passes without re-recording.
- `PREVIEW_ENCODER_VERSION` stays 8.
- Lengths in mm, angles in degrees at every public boundary, twist in degrees per metre.
- No material preset for cables: `d` and `minBend` are the author's own numbers from the cable's data sheet. (Spec decision 2 forbids a preset value without a source.)
- Out of scope: out-of-plane slack, bundles, the cut list (phase 5); a cable touching itself; gravity; a drag stopping at a cable.
- Node 24: `export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH`. Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Decisions taken for this plan (record them in the spec in Task 8)

1. **Newton on the bending energy, not `solve/dls.js`.** The unknowns are 48 segment headings, so the Hessian is tridiagonal and a step costs O(48). Measured on this machine: 0.018 ms a solve, against 26 ms for `solveDLS` on the same problem. At that cost a cable is live while posing and in the preview, so spec §5's "hold the last shape until release" fallback is not built.
2. **The author says which way a loop bulges.** A clamped cable has two stable shapes, and an unseeded solve jumped between them mid-sweep. With `bulge` seeding the solve, clip directions that lean the same way gave no jump at any tested angle, except where the two ends meet.
3. **A real snap-through is reported, not hidden.** Clips that lean against `bulge` make a cable flip at some angle. The helper finds it over the joint's range and reports it as a limit, `flip`.
4. **Automatic length.** The shortest length, from 1.02 times the farthest the two ends get apart, whose tightest bend over the range meets the limit. The tightest radius grew with length in every case measured (2.1 to 10.5 mm from 1.02 to 3 times), so a bisection finds it. Costs 8–16 ms for a few lengths, so it is cached per layout.
5. **Limits are judged at the pose, except `flip`.** `bend`, `twist` and `kink` are what the cable is doing now, so the tint follows a drag and the sweep finds the worst; `line-unswept` warns when no sweep does. `flip` is a property of the whole range. A crossing's `over` gives the worst over its range at any pose.
6. **One gate for each line's own limits.** `lineBend` compares every line in the view against one number, which fails when a rope and two cables share a view. `lineLimits: 0` counts limits exceeded, each judged against its own line's declaration.
7. **`connector-no-access` is a declared volume.** Lint is geometry-free, so it cannot see an obstruction. A port's `access` becomes a straight line source that `lineContacts` checks; lint only warns when a port declares none, or declares one that no `lines` entry reads.
8. **Cables in their own domain** (spec open question 5, as recommended).

## Review Focus

1. The two clip points of a loop meet, or pass each other, at an angle inside the range (equal arms at 90°): a `SpecError` naming the angle, never a NaN or an arbitrary shape. → Task 4.
2. A fixed `length` shorter than the ends' distance at some angle: an error giving that angle and the least length, even when the current pose is fine. → Task 4.
3. The `angle` passed to a helper is not the joint's real angle (wrong sign, or a different param): the cable's length would silently change with the pose. Its `length` in `lineInfo()` is the cut length found at that pose, so `lineDrift` reads the change. → Task 7 pins this with a wrong-sign copy of the part.
4. A clip whose `dir` does not follow the cable's path: the kink is measured and counted as a limit, not smoothed over in the drawing. → Task 3.
5. A cable run that never leaves one piece, and a port used by two runs: both work. → Task 3.

---

### Task 1: The slack solver

**Files:**
- Create: `src/framework/lines/slack.js`
- Test: `test/lines-slack.test.js`

**Interfaces:**
- Produces: `solveSlack({ end: [X, Y], theta0, theta1, length, side, n = SLACK_SEGMENTS }) → { ok, reason, headings, points, minRadius, minAt, energy, iterations }`. The start is the origin; angles are radians, unwrapped (`theta1 - theta0` is the real turning); `side` is `1` (bulges left of the start-to-end chord) or `-1`. `points` is `n + 1` `[x, y]`; `minAt` is arc length to the tightest point; `minRadius` is `Infinity` for a straight cable. `reason` is `null`, `"short"` (length under the chord), `"coincident"` (chord under 1e-6) or `"unstable"`. Never throws.
- Produces: `slackDistance(a, b)`: the largest heading change between two solutions, radians. `SLACK_SEGMENTS = 48`.

- [ ] **Step 1: Write the failing tests**

```js
import { describe, expect, it } from "vitest";
import { solveSlack, slackDistance } from "../src/framework/lines/slack.js";

const RAD = Math.PI / 180;
const arc = (R, a, n) => solveSlack({ end: [R * Math.sin(a), R * (1 - Math.cos(a))], theta0: 0, theta1: a, length: R * a, side: -1, n });
// two arms of a hinge at the origin, clips `off` to one side of them, leaning 0.6 rad toward the bulge
const hinge = (q, { arm = 25, off = 12, lean = 0.6, length = 72, side = 1 } = {}) => {
  const c = Math.cos(q), s = Math.sin(q);
  return solveSlack({ end: [arm * c - off * s + arm, arm * s + off * c - off], theta0: lean, theta1: q - lean, length, side });
};

describe("solveSlack", () => {
  it("a circular arc is exact, to second order in the segment length", () => {
    const e = [24, 48, 96].map((n) => Math.abs(arc(20, 0.8 * Math.PI, n).minRadius - 20));
    expect(e[1]).toBeLessThan(0.02);
    expect(e[0] / e[1]).toBeGreaterThan(3.5);
    expect(e[1] / e[2]).toBeGreaterThan(3.5);
  });
  it("ends exactly at the end point, every segment the same length", () => {
    const r = hinge(0.4);
    expect(r.ok).toBe(true);
    const [x, y] = r.points.at(-1);
    expect(Math.hypot(x - (25 * Math.cos(0.4) - 12 * Math.sin(0.4) + 25), y - (25 * Math.sin(0.4) + 12 * Math.cos(0.4) - 12))).toBeLessThan(1e-6);
    r.points.slice(1).forEach((p, i) => expect(Math.hypot(p[0] - r.points[i][0], p[1] - r.points[i][1])).toBeCloseTo(72 / 48, 9));
  });
  it("the curvature is affine in position, as an elastica's is", () => {
    const { headings: t, points: p } = hinge(0.4);
    const h = 72 / 48;
    // fit k = a + b x + c y on three spread-out joints, then predict the others
    const row = (i) => [1, p[i][0], p[i][1], (t[i] - t[i - 1]) / h];
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const R = [6, 24, 40].map(row), M = R.map((r) => r.slice(0, 3)), D = det(M);
    const k = [0, 1, 2].map((j) => det(M.map((r, i) => r.map((v, c) => (c === j ? R[i][3] : v)))) / D);
    for (let i = 1; i < 48; i++) { const r = row(i); expect(k[0] + k[1] * r[1] + k[2] * r[2]).toBeCloseTo(r[3], 5); }
  });
  it("does not jump along a hinge's travel when the clips lean the way it bulges", () => {
    let prev = null;
    for (let deg = -90; deg <= 90; deg += 0.5) {
      const r = hinge(deg * RAD);
      expect(r.ok, `${deg}`).toBe(true);
      if (prev) expect(slackDistance(prev, r), `${deg}`).toBeLessThan(0.1);
      prev = r;
    }
  });
  it("is stateless", () => {
    const a = hinge(0.7); hinge(-1.2);
    expect(hinge(0.7)).toEqual(a);
  });
  it("mirrors with its side", () => {
    const a = solveSlack({ end: [40, 0], theta0: 0.6, theta1: -0.6, length: 50, side: 1 });
    const b = solveSlack({ end: [40, 0], theta0: -0.6, theta1: 0.6, length: 50, side: -1 });
    a.points.forEach((p, i) => { expect(b.points[i][0]).toBeCloseTo(p[0], 9); expect(b.points[i][1]).toBeCloseTo(-p[1], 9); });
  });
  it("says why it has no shape", () => {
    expect(solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 39, side: 1 })).toMatchObject({ ok: false, reason: "short" });
    expect(solveSlack({ end: [0, 0], theta0: 0, theta1: 3, length: 30, side: 1 })).toMatchObject({ ok: false, reason: "coincident" });
  });
  it("a straight cable is straight", () => {
    const r = solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 40, side: 1 });
    expect(r).toMatchObject({ ok: true, minRadius: Infinity });
  });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/lines-slack.test.js`
Expected: FAIL, cannot resolve `slack.js`.

- [ ] **Step 3: Implement.** This algorithm was prototyped and measured; keep its structure.

The cable is `n` segments of `h = length / n` with headings `t[i]`. Minimise `½ Σ (t[i] − t[i−1])²` plus the two half-segment end springs `(t[0] − theta0)²` and `(theta1 − t[n−1])²`, subject to `Σ h cos t = X` and `Σ h sin t = Y`. Seed with a symmetric bow about the chord: `psi + side · a · (1 − 2(i + ½)/n)`, `a` in (0, π) bisected so that `sin(a)/a · length` is the chord. Then one Newton step on the constrained system, per iteration:

```js
// H is tridiagonal: off-diagonals -1, diagonal b. p, u, w hold H⁻¹ of −gradient and of the two
// constraint rows jx, jy. No positive-definite demand on H: what makes a step head for a MINIMUM
// is the inertia of the whole bordered system, neg(H) + pos(J H⁻¹ Jᵀ) = 2.
for (; it < SLACK_MAX_ITER; it++) {
  let cx = -X, cy = -Y;
  for (let i = 0; i < n; i++) { const c = h * Math.cos(t[i]), s = h * Math.sin(t[i]); cx += c; cy += s; jx[i] = -s; jy[i] = c; }
  const miss = Math.sqrt(cx * cx + cy * cy);
  let nx = 0, ny = 0, good = false;
  for (let tries = 0; tries < 40 && !good; tries++) {
    let neg = 0;
    for (let i = 0; i < n; i++) {
      const l = i ? t[i] - t[i - 1] : 2 * (t[0] - theta0), r = i < n - 1 ? t[i] - t[i + 1] : 2 * (t[n - 1] - theta1);
      let b = (i ? 1 : 2) + (i < n - 1 ? 1 : 2) + mu - lx * jy[i] + ly * jx[i];
      p[i] = -(l + r); u[i] = jx[i]; w[i] = jy[i];
      if (i) { const m = 1 / d[i - 1]; b -= m; p[i] += m * p[i - 1]; u[i] += m * u[i - 1]; w[i] += m * w[i - 1]; }
      if (b < 0) neg++;
      d[i] = b;
    }
    for (let i = n - 1; i >= 0; i--) {
      const q = i < n - 1;
      p[i] = (p[i] + (q ? p[i + 1] : 0)) / d[i]; u[i] = (u[i] + (q ? u[i + 1] : 0)) / d[i]; w[i] = (w[i] + (q ? w[i + 1] : 0)) / d[i];
    }
    let a = 0, b = 0, c = 0, r1 = cx, r2 = cy;
    for (let i = 0; i < n; i++) { a += jx[i] * u[i]; b += jx[i] * w[i]; c += jy[i] * w[i]; r1 += jx[i] * p[i]; r2 += jy[i] * p[i]; }
    const D = a * c - b * b, pos = D < 0 ? 1 : a + c > 0 ? 2 : 0;
    good = neg + pos === 2;
    if (good) { nx = (r1 * c - r2 * b) / D; ny = (a * r2 - b * r1) / D; } else mu = Math.max(1e-3, 4 * mu);
  }
  if (!good) break;                       // reason "unstable"
  let big = 0;
  for (let i = 0; i < n; i++) { p[i] -= nx * u[i] + ny * w[i]; big = Math.max(big, Math.abs(p[i])); }
  const al = Math.min(1, 0.5 / big);      // no heading turns more than half a radian in a step
  for (let i = 0; i < n; i++) t[i] += al * p[i];
  lx += al * (nx - lx); ly += al * (ny - ly);
  const settled = mu === 0 && big < 1e-10 && miss < 1e-9 * length;
  mu = mu < 1e-3 ? 0 : mu / 4;
  if (settled) { ok = true; break; }
}
```

`SLACK_MAX_ITER = 60`. A taut cable (`length` within 1e-9 relative of the chord) is a special case with no iteration: `ok` only when both headings are along the chord, else `"short"`. `minRadius` is `h` over the largest heading step, an end spring's step being `2 |t[0] − theta0|`; report `Infinity` when that step is under 1e-9. Guard `d[i] === 0` by nudging it to 1e-300.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `Lines: solve a slack cable's shape in a plane`

---

### Task 2: Line limits in the core

**Files:**
- Modify: `src/framework/lines/read.js`, `src/framework/oracle/lines.js`, `src/framework/verify-metrics.js`, `src/framework/line-scene.js`, `src/framework/lines/meshes.js`, `bin/sweep-text.js`
- Modify: `types/part.d.ts`, `types/testing.d.ts`, `types/mechanisms.d.ts`, `docs/ERROR-PATTERNS.md`
- Test: `test/lines-read.test.js`, `test/oracle-lines.test.js`, `test/verify-lines.test.js`, `test/line-scene.test.js`

**Interfaces:**
- A line in `lineInfo().lines` may carry `limits: [{ what, value, limit, unit, ok }]` (plain JSON; `what` one of `"bend"`, `"twist"`, `"kink"`, `"flip"`), and a slack one `minBend` and `minBendLimit` (mm). A slack line's `mode` is `"slack"`, and its `bendRatio` is `2 · minBend / d` so `lineBend` keeps one meaning (bend diameter over line diameter).
- `readLine()` adds `limits` (malformed entries dropped, default `[]`), `minBend`, `minBendLimit`. `measureLines()` adds `limits` only when it is not empty and `minBend`/`minBendLimit` only for a slack line, so a rope's report keys do not change.
- `sweepLines()` rows add, for a line with limits, `limits: [{ what, value, limit, unit, ok, at }]`: the worst reading of each `what` along the motion and the motion value where it happens (first failing reading wins over a passing one, then the one furthest past its limit; `bend` is worst when smallest, the others when largest).
- `VIEW_METRICS.lineLimits`: a gate counting distinct (line, `what`) pairs with `ok: false`, at the pose and along the sweeps. Withheld exactly as `lineBend` is.
- A `lines` entry may say `hidden: true`: read and checked, never drawn (`lineMeshes` leaves it out, `lineReadings` too).

- [ ] **Step 1: Write the failing tests.** Use a fake source `{ lineInfo: () => ({ kind: "partforge.lines", lines: { bus: {...} } }) }` whose numbers come from a param. Assert:
  - `readLine` returns the limits and drops `{ what: "bend" }` with no numbers; a rope's reading has `limits: []`.
  - `measureLines` on `capstan-joint.js` deep-equals its value before this task (paste it from `main`).
  - A sweep whose `minBend` dips under its limit only in the middle reports `{ what: "bend", ok: false }` with `at` at the dip.
  - `lineLimits: 0` fails with a note `line "bus": bend 9.8 mm, limit 12 mm (at 90)`; passes when every limit is ok; is withheld when a line cannot be read; two lines each failing two limits read 4.
  - A `hidden` line is absent from `lineMeshes` and present in `measureLines`.
  - `line-scene`: a reading with a failed limit is tinted; `readout` for a slack line reads `{ label: "bus", unit: "mm", text: "bend R14.2 (min 12.0)" }`, and a rope's readout text is unchanged.

- [ ] **Step 2: Run them.** `npx vitest run test/lines-read.test.js test/oracle-lines.test.js test/verify-lines.test.js test/line-scene.test.js`. Expected: FAIL on the new cases only.

- [ ] **Step 3: Implement.**
  - `line()` and `capstan()` do not emit `limits` (their `minBendRatio` keeps feeding the tint); the gate itself derives a `bend` limit from `bendRatio < minBendRatio` when a reading has no `limits`, so a rope's declared minimum is covered by `lineLimits` with no change to its `lineInfo()`.
  - In `sweepLines`, after the even readings, refine the worst `bend` of a slack line by the existing golden-section search (generalise `refine` to take a value reader). Same budget, same tolerance.
  - The gate's `hint`: `a line is past a limit it declares — bend: lengthen the loop or move its clips apart; twist: lengthen the run along the axis; kink: turn the clip's dir along the cable; flip: lean both clips toward the loop's bulge`. `pattern: "line-limits"`.
  - `lineText` prints `bus 72.10mm, bend R14.2 (min 12.0)` for a slack line, and each sweep line adds `, bus bend R9.8 at 90 (min 12.0)` in place of the drift.
  - `docs/ERROR-PATTERNS.md`: one `## line-limits` entry (symptom, cause, fix).

- [ ] **Step 4: Run** the four files plus `npx vitest run test/verify-golden.test.js test/capstan-joint.test.js test/render-lines.test.js` and `npm run typecheck`. Expected: PASS, golden untouched.

- [ ] **Step 5: Commit** `Lines: per-line limits, and the lineLimits gate`

---

### Task 3: `harness()` with fixed runs

**Files:**
- Create: `src/framework/domains/wiring/manifest.js`, `index.js`, `harness.js`, `fixed.js`, `check.js` (input checks: `failer`, `vec3`, `unit`, `num`)
- Create: `types/wiring.d.ts`, `docs/domains/wiring.md` (title, one paragraph and the `harness` signature; Task 8 writes the guide)
- Modify: `src/framework/domains/registry.js`, `package.json` (`exports`, `typesVersions`), `docs/AUTHORING-PARTS.md` (`npm run docs:domains`)
- Test: `test/wiring-harness.test.js`

**Interfaces:**
- Manifest: `id: "wiring"`, `title: "Wiring"`, `when: "electrical cables and wires routed through a part: clips, connectors, service loops across hinges, cables through a rotating joint; bend radius and twist over a motion"`, `referenceParts: []` until Task 7, `workerSafe: true`.
- Produces:

```ts
export function harness(def: {
  cables: Record<string, { d: number; minBend: number; minBendMoving?: number; maxTwist?: number }>;
  ports?: Record<string, { frame?: string; at: Point3; dir: Point3; access?: number }>;
  clips?: Record<string, { frame?: string; at: Point3; dir?: Point3 }>;
  runs: Record<string, { cable: string; path: Array<string | Crossing> }>;
}, frames?: HarnessFrames): Harness;
type HarnessFrames = Record<string, Frame> | { frames: Record<string, Frame> } | Array<HarnessFrames>;
interface Harness {
  lineInfo(): MechanismLines;       // one line per run, keyed by the run's name
  report(): HarnessReport;          // { runs: { <name>: { cable, length, segments, minBend, twist?, limits } } }
  handleInfo(): MechanismPoints;    // a point per port and clip, in part coordinates
  harnessInfo(): { kind: "partforge.harness"; ports: {...}; runs: {...} };  // what lint reads
}
```

- `minBend` is the cable's static limit (mm, centreline radius); `minBendMoving` (default `minBend`) applies to flex segments; `maxTwist` is degrees per metre.
- A port's `dir` always points out of the connector, along its cable, so a run starting there travels along `dir` and one ending there travels against it. A clip's `dir` is the way the run travels through it; the same clip in a run going the other way is read reversed when that is the nearer fit.
- A straight run's `minBend` is `null` in `lineInfo()` and `report()` (never `Infinity`, which JSON drops), and it has no `bend` limit.
- Frames are resolved once with `resolveFrames`; a point with no `frame` is in part coordinates. A posed limb is accepted as itself (its `.frames`), as `limb().pose()`'s parents are.
- `fixed.js` exports `filletPolyline(points, radius) → { points, length, minRadius }`: straight legs with a circular arc of `radius` at each corner, arcs sampled every 10° or finer.

- [ ] **Step 1: Write the failing tests.** Assert:
  - An L of legs 30 and 40 with `minBend: 5` has length `70 - 2 * 5 + 5 * Math.PI / 2` to 1e-6, `minBend` 5 and both end points exact.
  - A corner whose legs are too short for the radius throws `harness: runs.bus.path[1]: a 5 mm bend does not fit at clip "c1" (it needs 5 mm of straight on each side, and has 3)`. Two corners sharing a leg share its length.
  - Two consecutive points on different frames throw `harness: runs.bus.path[2]: "c2" rides on frame "arm.elbow" and "c1" on the part — put a crossing (serviceLoop, throughBore, wrap) between them`.
  - A clip whose `dir` is 20° off the leg arriving at it gives a `kink` limit `{ value: 20, limit: 5, unit: "°", ok: false }`; 3° is ok. A port whose `dir` points into its own connector reads 180.
  - A frame moved by a limb's joint moves the run; a run on one piece never changes length.
  - Unknown cable, unknown point, unknown frame, a path of one point, a name containing ".", a port and clip of one name, and a non-positive `d` each throw a `SpecError` naming the field. A port used by two runs is allowed.
  - The result survives `JSON.parse(JSON.stringify(...))` unchanged for all four info calls.

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement,** a crossing in `path` being any object with `crossing: "<kind>"`; until Task 4, throw `unknown crossing`. The kink limit is 5° (`KINK_LIMIT_DEG`).
- [ ] **Step 4: Run** `npx vitest run test/wiring-harness.test.js test/domain-*.test.js test/domains-of.test.js test/oracle-lines.test.js` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Wiring: a new domain, with harness() and fixed cable runs`

---

### Task 4: `serviceLoop`

**Files:**
- Create: `src/framework/domains/wiring/service-loop.js`, `src/framework/domains/wiring/crossing.js`
- Modify: `harness.js`, `index.js`, `types/wiring.d.ts`
- Test: `test/wiring-service-loop.test.js`

**Interfaces:**
- Consumes: `solveSlack`, `slackDistance` (Task 1).
- Produces: `serviceLoop({ center, axis, frame?, angle, range: [lo, hi], bulge, length? })` returns plain data with `crossing: "serviceLoop"`. `center` and `axis` give the hinge in `frame` (default the part); `angle` is the joint's angle now, positive about `axis`; `bulge` is a direction in the same frame, the side the loop hangs out.
- `crossing.js` exports `solveCrossing(def, { from, to, cable, resolve, fail }) → { points, length, minBend, minBendAt, twist, limits, report }`, `from`/`to` being `{ name, at, dir }` in part coordinates.
- Report: `{ kind, length, auto, spare, minBend, over: { minBend, at }, flipAt, inside }`, where `spare` is the length less the ends' distance now, `over` is the tightest bend found over the range, and `inside` is whether `angle` lies in `range`.

- [ ] **Step 1: Write the failing tests** on two arms of 25 mm about Z, clips 12 mm off the arms leaning toward `bulge`, `range: [-90, 90]`, `d: 4`:
  - The loop starts and ends at the two clips, and its first and last headings follow their `dir` to 0.1 rad.
  - `minBend: 5` picks a length whose `over.minBend` is between 5 and 5.1; `length` is the same at every `angle` in the range to 1e-9.
  - An explicit `length` is used as given.
  - The whole arrangement turned by any rigid motion gives the same length and `minBend` to 1e-9.
  - `length: 40`, asked at 90° where the clips are 18.4 mm apart, throws `harness: runs.bus.path[1]: a 40 mm loop does not reach from "c1" to "c2" at -50.6° (it needs at least 55.5 mm)`: the clips are farthest apart near −51°, not at an end of the range. (Compute both figures in the test from the geometry.)
  - Equal arms of 15 with clips 15 off, whose points meet at 90°, throw naming 90°.
  - Clips leaning against `bulge` give a `flip` limit with `ok: false` and the angle in `flipAt`; leaning with it, `flipAt` is `null`.
  - A limit no loop up to 3 times the reach can meet keeps the 3-times loop; its `bend` limit has `ok: false` at the angle `over.at`.
  - Ends out of the hinge's plane by 1 mm throw `the two clips are 1 mm apart along the hinge axis — a service loop is flat; move one of them`; a `dir` out of the plane by more than 1° throws too.
  - `range` with `lo >= hi`, and a zero `axis` or `bulge`, throw.
  - 500 poses of one layout run in under 1 s (`cpuMs` from `test/helpers/cpu-pace.js`).

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Work in the hinge's plane, in a basis fixed to the `from` side: x̂ any fixed unit normal to `axis`, ŷ = axis × x̂. Undo the joint's current turn (`to` turned by `−angle` about the hinge) to get the layout at angle 0, then `end(q)` and `theta1(q) = theta1(0) + q` follow by rotation, unwrapped.
  - `side` is the sign of `bulge · (axis × chord)` at the middle of the range, and stays fixed. `theta0` is taken within π of the chord there; `theta1` is the turn nearest `2ψ − theta0`, the mirror of the start about the chord.
  - Scan 65 even angles of `range`. The least length is `1.02 ×` the farthest chord; bisect between that and `3 ×` it for the shortest loop meeting `minBendMoving`, 12 halvings.
  - A flip: two neighbouring scan angles whose solutions differ by more than 0.25 rad and still do after halving the interval between them 10 times.
  - Cache the scan's result by a string key of every input rounded to 1e-9, in a map of at most 64 entries, oldest dropped. The pose's own solve is never cached.

- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `Wiring: a service loop beside a hinge, sized over its travel`

---

### Task 5: `throughBore` and `wrap`

**Files:**
- Create: `src/framework/domains/wiring/through-bore.js`, `src/framework/domains/wiring/hub-wrap.js`
- Modify: `crossing.js`, `index.js`, `types/wiring.d.ts`
- Test: `test/wiring-twist.test.js`

**Interfaces:**
- `throughBore({ angle, range })`: the cable runs straight along the twist axis from one clip to the next. The axis is the line between them; both `dir`s must follow it. Report adds `twist` (degrees per metre at this angle, signed) and `over.twist` (the largest over the range). Limit `twist` (its size, unsigned) against the cable's `maxTwist`, only when it is declared.
- `wrap({ center, axis, frame?, angle, range, inner, outer, turns? })`: a flat clock-spring between a clip at radius `inner` on the turning hub and one at radius `outer` on the housing, or the other way round. `turns` is the wound turns at angle 0, signed by the winding about `axis`. Report adds `turns` (now) and `over: { minBend }`.

- [ ] **Step 1: Write the failing tests.**
  - A 50 mm bore at 90° reads 1800 °/m; `range: [-180, 180]` reads `over.twist` 3600; with `maxTwist: 2000` the `twist` limit is ok at 90° and fails at 180°. No `maxTwist`, no limit.
  - Clips not in line with each other's `dir` within 1° throw.
  - A wrap from 10 to 20 mm with ±180°: automatic `turns` is 3, and one cable length serves every angle: `length` constant to 1e-6 while the drawn points' own length matches it to 0.1%.
  - `turns: 2` there throws, giving the least number: `2 turns between radius 10 and 20 cannot take up ±180° — use at least 3`.
  - Every point stays between the two radii; the ends are exactly on the clips; `minBend` over the range is reported against `minBendMoving`.
  - A clip not at `inner`/`outer` (within 0.01 mm), or off the hub's plane, throws naming it.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.** The wrap is a shape, not a mechanics solve: angle along the spiral is linear in `t`, and `r(t) = inner + (outer − inner) · ((1 − b) t³ + b (1 − (1 − t)³))`. Raising `b` from 0 to 1 moves cable from the hub to the housing and lengthens it, so `b` is bisected at each pose to hold the fixed length. The length is feasible when `len(b = 0)` at the most turns is at most `len(b = 1)` at the fewest; use the middle of that window, and pick automatic `turns` as the fewest whole turns with one. (±0.5 turn from 10 to 20 mm: 3 turns, window 275.1–275.3 mm.) The turns at a pose are `turns` plus the signed joint angle over 360, plus the fixed fraction between the clips' own directions about the hub. Sample every 10°. Read `minBend` from the sampled curve by three-point circles.

- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `Wiring: cables through a twisting joint and round a hub`

---

### Task 6: Connector access and lint

**Files:**
- Create: `src/framework/domains/wiring/lint.js`
- Modify: `harness.js`, `manifest.js`, `docs/ERROR-PATTERNS.md`
- Test: `test/wiring-lint.test.js`

**Interfaces:**
- A port's `access` (mm) is how far a mating connector needs in a straight line out of the port, along its `dir` (the way a plug is pushed on and pulled off, and the way its cable leaves). `lineInfo().lines["access:<port>"]` is that straight line: `d` the port's `accessD` (default the largest cable on the port), `limits: []`, length `access`. It starts 0.1 mm off the port, so it does not touch the piece the port sits in.
- Rules, both warnings, reading `d[key].harnessInfo()`:
  - `flex-unanchored`: a crossing in a run's path starts or ends at a port, so the connector itself takes the flexing. (A crossing always ends at a named point, so a clip end is anchored by construction.) Hint: add a clip on the port's own frame next to it.
  - `connector-no-access`: a port has no `access`, or has one and no `lines` entry reads `access:<port>`. Hint: `lines: { boardAccess: { on: "wiring", line: "access:board", hidden: true } }` with `lineContacts: 0`.
- Core `line-unswept` already covers a cable that moves with a param no sweep moves; its hint gains `lineLimits: 0` for a slack line.

- [ ] **Step 1: Write the failing tests:** each rule fires on a minimal part and is quiet on its fixed twin; neither fires on a part with no harness, a derive that throws, or a `harnessInfo()` that throws; a post placed 5 mm in front of a port with `access: 20` fails `lineContacts: 0` through `verify()`, and passes at 25 mm.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** the rules and one ERROR-PATTERNS entry each.
- [ ] **Step 4: Run** `npx vitest run test/wiring-lint.test.js test/domain-lint.test.js test/lint-lines.test.js test/domain-layering.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `Wiring: connector access, and two lint rules`

---

### Task 7: The reference part

**Files:**
- Create: `src/parts/cable-arm.js`, `src/app-cable-arm.js`, `src/cable-arm-worker.js`, `cable-arm.html` (dev-only, copied from `capstan-joint.html`; not in `rollupOptions.input`)
- Modify: `src/framework/domains/wiring/manifest.js` (`referenceParts`)
- Test: `test/cable-arm.test.js`

**Interfaces:** a base, a turntable, an upper arm, a forearm and a rolling wrist, posed by one `limb` from `partforge/kinematics` with joints `waist` (twist, ±90°), `elbow` (bend, 0–110°) and `roll` (twist, ±90°). One harness, one cable (`d: 4`, `minBend: 12`, `minBendMoving: 20`, `maxTwist` declared) from a board connector to a wrist connector: `wrap` at the waist, `serviceLoop` at the elbow, `throughBore` at the roll. Printed clips hold it, modelled as saddles in the pieces they ride on.

- [ ] **Step 1: Write the failing tests:**
  - Lint is clean, no warnings.
  - `measure` and `verify` pass in the assembly view with `expect: { _view: { lineLimits: 0, lineContacts: 0, lineDrift: "<=0.01", sweepContacts: 0 } }` and a sweep per joint; `verify.ok` is `true`.
  - No sub-part rebuilds while a joint moves: every part's build hash is equal at both ends of every joint.
  - Passing the elbow's angle to `serviceLoop` with the wrong sign makes `lineDrift` fail or the line unreadable; `verify.ok` is not `true`.
  - A copy with `minBendMoving: 60` fails `lineLimits` and the note names the cable and `bend`.
  - One `derive` at a new pose, sizing cached, costs under 5 `cpuMs`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Build the part.** Keep each clip a real saddle that the cable's surface clears by its `clearance`, and list only the saddled pieces in `allow` when the cable truly sits in them. Prefer changing the geometry to widening `allow`.
- [ ] **Step 4: Look at it.** `npx partforge render src/parts/cable-arm.js`, read the PNGs; then open `cable-arm.html` in the browser, drag each joint and check that the cable follows without jumping, that its readout shows the bend radius, and that it tints past the limit. Fix what looks wrong before going on.
- [ ] **Step 5: Run** `npx vitest run test/cable-arm.test.js test/domain-layering.test.js` and `npx partforge measure src/parts/cable-arm.js`. Expected: PASS, exit 0.
- [ ] **Step 6: Commit** `Wiring: the cable-arm reference part`

---

### Task 8: Guide, spec, version

**Files:**
- Modify: `docs/domains/wiring.md`, `docs/AUTHORING-PARTS.md` (the Lines section: `lineLimits`, `hidden`, slack readings), `docs/superpowers/specs/2026-11-20-lines-rope-and-cable-design.md` ("Phase 4 as built", with the decisions above and any deviation), `AGENTS.md` (the lines, domains and parts paragraphs), `README.md` if it lists subpaths, `package.json`, `package-lock.json`
- Test: `test/wiring-docs.test.js`

- [ ] **Step 1: Write the failing test,** on the pattern of `test/kinematics-docs.test.js`: every runnable `js` block in the guide runs, every message in its Errors block is produced verbatim by a real call, and the worked example's lines are in `src/parts/cable-arm.js`.
- [ ] **Step 2: Write the guide:** when to use it; the harness in one example; picking each crossing (a table: hinge, twist along the cable, turn about a hub); which way to lean the clips; reading the report; checking the motion (`lineLimits`, `lineContacts`, sweeps); connector access; errors; limits (flat loops, no gravity, a cable may cross itself, readings are sampled).
- [ ] **Step 3: Run** `npm run docs:domains`, bump to 0.237.0, then in parallel `npm run typecheck`, `npm run build` and `npx vitest run --shard=1/2` and `--shard=2/2`. Expected: all pass, `verify-golden` unchanged.
- [ ] **Step 4: Run** `node scripts/check-app.mjs cable-arm.html` and `npm run bench:pose`. Record the cable-arm frame time in the spec; robot-arm and hand must match `main`.
- [ ] **Step 5: Commit** `Wiring: guide, spec notes, 0.237.0`

After the merge, in partforge-cloud: `partforge/wiring` joins `PARTFORGE_SUBPATHS`, with `src/sandbox/wiring-module.js`, a loader entry and a smoke test. Its `DOMAINS` test fails until that is done, so the gap cannot pass unnoticed.
