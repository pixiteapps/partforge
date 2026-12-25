# Range Combinations Implementation Plan (finder, worker job, guide)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `measure --ranges` finds slider combinations that fail only together, says which sliders a failing pose needs, and is reachable by a host as a worker job; the guide documents a clamp on a group of controls.

**Architecture:** Everything lives in `src/framework/oracle/ranges.js`, which stays pure (DOM-free, three-free, `node:`-free). `rangePoses` gains a seeded stratum of poses with 2, 3 and 4 controls at an end; `sweepRanges` gains a per-kind tally, a reduction step and a deadline. The CLI and a new lazy `ranges` worker job turn the new stratum on; the exported functions keep today's output by default.

**Tech Stack:** Plain ESM JavaScript, vitest, Node 24 (`source ~/.nvm/nvm.sh && nvm use`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-parameter-combinations-design.md`, sections 1 and 2 of its Design. Read it first. Section 3 (the floor) is a separate plan: `docs/superpowers/plans/2026-12-24-build-floor.md`.

## Global Constraints

- Node 24. Run `nvm use` before any command.
- No new npm dependency.
- `src/framework/oracle/ranges.js` imports only `./build.js` and `../panel/legacy.js`, as today.
- With `ends: 0` and `reduce: 0` (the function defaults), `rangePoses` returns today's poses in today's order with today's values, and the existing `random N` values do not change for any seed.
- Stratum ids, exactly: `"defaults"`, `"one"`, `"two"`, `"three"`, `"four"`, `"all"`, `"random"`.
- Pose order: defaults; one at an end; two, three, four at an end; `all min`, `all max`; random.
- New pose names: `ends <k> #<i>`, `i` from 1 within each k.
- CLI and worker-job defaults: `ends` 12, `reduce` 3. Function defaults: `ends` 0, `reduce` 0.
- A pose is clean when its build neither throws nor warns `subdiv: the body passes through itself` (the existing `THROUGH_RE`). Nothing else is a failure.
- The existing CLI summary line `N of M poses did not build cleanly (view V): X threw, Y passed through themselves` keeps its exact wording.
- No new verify metric, no lint rule, no part field.
- `package.json` version goes to `0.235.0` in the last task. Do not publish or tag.
- Guide prose is plain: short sentences, no narration.

## Review Focus

- **A part with one ranged control, or none.** `--ranges` with the new default must not throw or print empty strata; k larger than the number of usable controls is skipped.
- **A control whose default sits at an end.** That end changes nothing, so an `ends` pose must not pick it; a pose named "three at an end" changes exactly three values.
- **Few controls, many poses asked.** Two controls have four distinct two-at-an-end poses; asking for 12 must return 4, not 12 with repeats, and must terminate.
- **A deadline that passes mid-sweep.** The result is still well formed: `built` is the count built, `stopped` is `"timeout"`, the tally counts only built poses, and no reduction is half reported.
- **A retryable kernel error inside the worker job.** `NEEDS_FULL_CORE` and `NEEDS_MESH_FIELD` thrown by a pose's build must reach `handle`, not be listed as a failed pose.

---

### Task 1: Poses with a few controls at an end

**Files:**
- Modify: `src/framework/oracle/ranges.js`
- Test: `test/oracle-ranges.test.js`

**Interfaces:**
- Produces: `rangePoses(part, { random = 24, seed = 1, ends = 0 } = {})` returning `Array<{ name: string, params: object, stratum: string }>`.

- [ ] **Step 1: Write the failing tests** in `describe("rangePoses")`, using the file's `part` (controls `a` 0..10 default 2, `b` -5..5 default 0) and a four-control part defined in the test (`a`,`b`,`c`,`d`, each 0..10, default 5, and `e` 0..10 default 0):

```js
it("stamps each pose with its stratum", () => {
  const poses = rangePoses(part, { random: 2 });
  expect(poses.map((q) => q.stratum)).toEqual(["defaults", "one", "one", "one", "one", "all", "all", "random", "random"]);
});

it("with ends: 0 gives today's names and values, and ends does not change the random poses", () => {
  const plain = rangePoses(four, { random: 6, seed: 3 });
  const withEnds = rangePoses(four, { random: 6, seed: 3, ends: 5 });
  expect(plain.some((q) => q.name.startsWith("ends"))).toBe(false);
  expect(withEnds.filter((q) => q.stratum === "random")).toEqual(plain.filter((q) => q.stratum === "random"));
});

it("adds seeded poses with two, three and four controls at an end, between the single ends and all min", () => {
  const poses = rangePoses(four, { random: 0, ends: 5, seed: 3 });
  const names = poses.map((q) => q.name);
  expect(names.indexOf("ends 2 #1")).toBe(names.indexOf("e=max") + 1);
  expect(names.indexOf("all min")).toBeGreaterThan(names.indexOf("ends 4 #1"));
  for (const [k, stratum] of [[2, "two"], [3, "three"], [4, "four"]]) {
    const group = poses.filter((q) => q.stratum === stratum);
    expect(group.length).toBeGreaterThan(0);
    expect(group.length).toBeLessThanOrEqual(5);
    for (const q of group) {
      expect(Object.keys(q.params)).toHaveLength(k);           // exactly k values change
      for (const [key, v] of Object.entries(q.params)) expect([0, 10]).toContain(v);
      expect(q.params.e).not.toBe(0);                           // e's default is its min
    }
    expect(new Set(group.map((q) => JSON.stringify(q.params))).size).toBe(group.length); // no repeats
  }
  expect(rangePoses(four, { random: 0, ends: 5, seed: 3 })).toEqual(poses);
  expect(rangePoses(four, { random: 0, ends: 5, seed: 4 })).not.toEqual(poses);
});

it("returns every distinct pose and stops when there are fewer than asked, and skips a k with too few controls", () => {
  const poses = rangePoses(part, { random: 0, ends: 12 });   // a: 2 ends, b: 2 ends
  expect(poses.filter((q) => q.stratum === "two")).toHaveLength(4);
  expect(poses.some((q) => q.stratum === "three" || q.stratum === "four")).toBe(false);
  const one = { parameters: [{ id: "s", controls: [{ key: "a", min: 0, max: 10 }] }], defaults: { a: 2 } };
  expect(rangePoses(one, { ends: 12 }).some((q) => q.name.startsWith("ends"))).toBe(false);
});
```

Update the two existing assertions that compare whole pose objects only where they now fail (the `FIRST` name lists are unchanged).

- [ ] **Step 2: Run** `npx vitest run test/oracle-ranges.test.js`. Expected: the four new tests fail.

- [ ] **Step 3: Implement.** In `rangePoses`, stamp `stratum` on every pose. For the new stratum use a second generator, `mulberry32((seed ^ 0x9e3779b9) >>> 0)`, so the `random` poses keep their values. A control's usable ends are its `min` and `max` less any equal to its default; a control with none is not eligible. For each k of 2, 3, 4 with at least k eligible controls: draw up to `ends` poses, each by picking k distinct eligible controls and one usable end for each; skip a pose whose `params` repeat an earlier one of that k; give up on that k after `ends * 20` draws. Number the kept poses from 1.

- [ ] **Step 4: Run** `npx vitest run test/oracle-ranges.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -am "Add poses with a few controls at an end to rangePoses"`.

### Task 2: Tally by kind, reduction, deadline

**Files:**
- Modify: `src/framework/oracle/ranges.js`
- Test: `test/oracle-ranges.test.js`

**Interfaces:**
- Consumes: Task 1's `rangePoses` and `stratum`.
- Produces: `sweepRanges(kernel, part, view, { random, seed, ends, reduce = 0, deadline = Infinity, now = Date.now, rethrow = () => false } = {})` returning
  `{ view, poses, built, failed: [{ name, params, kind, error, stratum, needs? }], faces, strata: [{ stratum, poses, clean }], stopped? }`.
  - `poses`: the number of poses in the list, as today. `built`: how many were built.
  - `strata`: one entry per stratum that has at least one built pose, in pose order; `poses` counts built poses only.
  - `needs`: present only on a pose that was reduced. An array of the changed keys whose return to the default, alone, makes the pose build cleanly. Empty when none does.
  - `stopped: "timeout"` only when the deadline cut the sweep or the reduction short.
  - `rethrow(error)`: when it returns true for a thrown build error, `sweepRanges` throws that error instead of listing the pose.

- [ ] **Step 1: Write the failing tests** in `describe("sweepRanges")`. Use kernel-free parts as the existing tests do (a build that returns `{ toMesh: … }` or throws):

```js
// Fails only when a, b and c are all above 8. d is along for the ride.
const three = { ...four, parts: { x: { build: (k, p) => {
  if (p.a > 8 && p.b > 8 && p.c > 8) throw new Error("boom");
  return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
}, views: { main: true } } }, views: { main: {} } };

it("tallies built and clean poses by stratum, and stamps each failed pose", () => {
  const r = sweepRanges({}, three, "main", { random: 0, ends: 12, seed: 1 });
  expect(r.built).toBe(r.poses);
  expect(r.strata.map((s) => s.stratum)).toEqual(["defaults", "one", "two", "three", "four", "all"]);
  expect(r.strata.find((s) => s.stratum === "one")).toEqual({ stratum: "one", poses: 10, clean: 10 });
  expect(r.strata.reduce((n, s) => n + s.poses - s.clean, 0)).toBe(r.failed.length);
  for (const f of r.failed) expect(["three", "four", "all"]).toContain(f.stratum);
  expect(r.stopped).toBeUndefined();
});

it("with reduce, names the controls a failing pose needs", () => {
  const r = sweepRanges({}, three, "main", { random: 0, ends: 12, seed: 1, reduce: 3 });
  const reduced = r.failed.filter((f) => f.needs);
  expect(reduced.length).toBeGreaterThan(0);
  expect(reduced.length).toBeLessThanOrEqual(3);
  for (const f of reduced) expect([...f.needs].sort()).toEqual(["a", "b", "c"]);
});

it("reports an empty needs when no single control fixes the pose", () => {
  // Two separate faults: a high, or b high.
  const two = { ...three, parts: { x: { build: (k, p) => { if (p.a > 8 || p.b > 8) throw new Error("boom"); return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) }; }, views: { main: true } } } };
  const r = sweepRanges({}, two, "main", { random: 0, ends: 12, seed: 1, reduce: 50 });
  const both = r.failed.find((f) => f.params.a === 10 && f.params.b === 10 && f.needs);
  expect(both.needs).toEqual([]);
  // a pose with one changed control is never reduced
  expect(r.failed.find((f) => f.stratum === "one").needs).toBeUndefined();
});

it("stops at the deadline with a well-formed result", () => {
  let t = 0;
  const r = sweepRanges({}, three, "main", { random: 24, ends: 12, reduce: 3, deadline: 5, now: () => t++ });
  expect(r.stopped).toBe("timeout");
  expect(r.built).toBeLessThan(r.poses);
  expect(r.strata.reduce((n, s) => n + s.poses, 0)).toBe(r.built);
  for (const f of r.failed) if (f.needs) expect(Array.isArray(f.needs)).toBe(true);
});

it("throws a build error the caller asks back, instead of listing the pose", () => {
  const coded = { ...three, parts: { x: { build: () => { throw Object.assign(new Error("need core"), { code: "NEEDS_FULL_CORE" }); }, views: { main: true } } } };
  expect(() => sweepRanges({}, coded, "main", { rethrow: (e) => e.code === "NEEDS_FULL_CORE" })).toThrow("need core");
  expect(sweepRanges({}, coded, "main", { random: 0 }).failed.length).toBeGreaterThan(0);
});
```

Update the existing whole-object `toEqual` on `r.failed` to include `stratum`.

- [ ] **Step 2: Run** `npx vitest run test/oracle-ranges.test.js`. Expected: the five new tests fail.

- [ ] **Step 3: Implement.** Move the body of the pose loop into a helper `buildPose(kernel, part, view, params, rethrow)` that returns `null` for a clean build or `{ kind, error, faces }`, keeping today's `console.warn` handling and `kernel.cleanup?.()`. In the sweep, read `now()` before each pose and stop when it is at or past `deadline`. After the sweep, reduce: take the failed poses with 2 to 8 changed keys, in order, the first `reduce` of them; for each, build once per changed key with that key removed from `params`; a clean build puts the key in `needs`. Check the deadline before each of these builds; a pose whose reduction did not finish gets no `needs`, and `stopped` is set. The `faces` count is unchanged and counts the sweep's poses only, never reduction builds.

- [ ] **Step 4: Run** `npx vitest run test/oracle-ranges.test.js`. Expected: PASS, including the cage-hand describe.

- [ ] **Step 5: Commit** `git commit -am "Tally ranges by kind, reduce failing poses, honour a deadline"`.

### Task 3: The CLI

**Files:**
- Modify: `bin/cli.js` (`rangesCommand`, `printRanges`, the usage string and flag table near lines 256-373)
- Modify: `test/fixtures/ranges-part.js` (add a third ranged control so a combination can fail)
- Test: `test/cli.test.js`

**Interfaces:**
- Consumes: Task 2's `sweepRanges` options and result.
- Produces: `--ends <n>` (whole number, 0 or more, default 12; refused without `--ranges`, with the existing `--random/--seed require --ranges` message extended to name `--ends`). The CLI always passes `reduce: 3`.

- [ ] **Step 1: Extend the fixture.** Add `{ key: "d", label: "Depth", min: 2, max: 30, step: 0.1 }`, default `5`, and one more failure: `if (p.w > 30 && p.d > 20) throw new Error("too wide and deep")`. Keep every existing behaviour of the fixture.

- [ ] **Step 2: Write the failing tests.** Update the existing pose-count assertions for the extra control (`1 + 2 * 3 + 2 + 4` with `--ends 0`), then add:

```js
test("CLI measure --ranges adds poses with a few controls at an end, a table by kind and what a failing pose needs", () => {
  const r = JSON.parse(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--random", "0", "--json"]));
  expect(r.strata.map((s) => s.stratum)).toEqual(["defaults", "one", "two", "three", "all"]);
  expect(r.failed.some((f) => f.stratum === "two" && f.needs)).toBe(true);
  const human = run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--random", "0"]);
  expect(human).toMatch(/^one at an end {4}\d+ of 6 built cleanly$/m);
  expect(human).toMatch(/^two at an end {4}\d+ of \d+$/m);
  expect(human).toMatch(/^ {11}builds again if .+ goes back to its default$/m);
  expect(human).toMatch(/poses did not build cleanly \(view main\): \d+ threw, \d+ passed through themselves/);
});

test("CLI measure --ranges --ends 0 gives the list without them", () => {
  const r = JSON.parse(run(["measure", "test/fixtures/ranges-part.js", "--ranges", "--ends", "0", "--random", "4", "--json"]));
  expect(r.poses).toBe(1 + 2 * 3 + 2 + 4);
  expect(r.failed.some((f) => f.name.startsWith("ends"))).toBe(false);
  expect(`${runFail(["measure", "test/fixtures/ranges-part.js", "--ends", "3"]).stderr}`).toMatch(/require --ranges/);
});
```

- [ ] **Step 3: Run** `npx vitest run test/cli.test.js -t "ranges"`. Expected: the new tests fail.

- [ ] **Step 4: Implement.** `printRanges` prints, in order: each failed pose's line as today; under a pose with `needs`, one line indented 11 spaces, `builds again if A, B or C goes back to its default` (one key: `builds again if A goes back to its default`) or, for an empty `needs`, `no single control going back to its default fixes it`; then the table; then the existing summary line; then `faces`. Table rows are `label.padEnd(17)` then `<clean> of <poses>`, the first row followed by ` built cleanly`. Labels: `defaults`, `one at an end`, `two at an end`, `three at an end`, `four at an end`, `all at an end`, `random`. When `stopped` is set, a last line: `stopped at the time limit: <built> of <poses> poses built`.

- [ ] **Step 5: Run** `npx vitest run test/cli.test.js`. Expected: PASS.

- [ ] **Step 6: Commit** `git commit -am "Show range combinations in measure --ranges"`.

### Task 4: The `ranges` worker job

**Files:**
- Modify: `src/framework/jobs.js` (a `loadRanges` beside `loadInspect` near line 41; a branch beside `msg.type === "inspect"` near line 738)
- Modify: `types/testing.d.ts:73` (add `"ranges"` to the job type union) and any worker message types that list `report`
- Test: `test/jobs-ranges.test.js` (new), `test/worker-layering.test.js`

**Interfaces:**
- Consumes: Task 2's `sweepRanges`.
- Produces: the message `{ type: "ranges", jobId, view?, random?, seed?, ends?, budgetMs? }` answered by `{ type: "ranges-report", jobId, view, poses, built, failed, faces, strata, stopped? }`. Exported from `jobs.js`: `RANGES_BUDGET_MS = 20000`, `RANGES_BUDGET_MAX_MS = 120000`.

- [ ] **Step 1: Write the failing tests** in `test/jobs-ranges.test.js`. Drive `handle` the way the nearest existing jobs test drives an `inspect` job (find it with `grep -ln 'type: "inspect"' test/`), with the real Manifold kernel and `test/fixtures/ranges-part.js`:

```js
it("answers a ranges job with the sweep's report", async () => {
  const posts = await runJobFor({ type: "ranges", jobId: 7, random: 2 });
  const r = posts.find((m) => m.type === "ranges-report");
  expect(r.jobId).toBe(7);
  expect(r.view).toBe("main");
  expect(r.strata.some((s) => s.stratum === "two")).toBe(true);   // ends on by default
  expect(r.failed.some((f) => f.needs)).toBe(true);               // reduction on by default
  expect(posts.some((m) => m.type === "error")).toBe(false);
});

it("stops inside its budget and says so", async () => {
  const posts = await runJobFor({ type: "ranges", jobId: 8, random: 500, budgetMs: 1 });
  const r = posts.find((m) => m.type === "ranges-report");
  expect(r.stopped).toBe("timeout");
  expect(r.built).toBeLessThan(r.poses);
});

it("posts an error for a view the part does not have", async () => {
  const posts = await runJobFor({ type: "ranges", jobId: 9, view: "nope" });
  expect(posts.find((m) => m.type === "error").message).toMatch(/no view "nope"/);
});
```

Add to `test/worker-layering.test.js`, beside the profile-drawer test: `oracle/ranges.js` is absent from the eager worker walk and present in the full closure.

- [ ] **Step 2: Run** `npx vitest run test/jobs-ranges.test.js test/worker-layering.test.js`. Expected: the new tests fail.

- [ ] **Step 3: Implement.** `const loadRanges = () => import("./oracle/ranges.js");`. The branch reads `view` (default the part's first view; throw `no view "<v>"; the part's views are …` for an unknown one), `random` (default 24), `seed` (1), `ends` (12), and `budgetMs` (default `RANGES_BUDGET_MS`, clamped to 1000..`RANGES_BUDGET_MAX_MS`; a value that is not a finite number takes the default), then calls `sweepRanges` with `reduce: 3`, `deadline: Date.now() + budgetMs` and `rethrow: (e) => retryable.has(e?.code)`, and posts the result. Counts that are not whole numbers of 0 or more take their defaults. Do whatever the `inspect` branch does before its `buildView` call so that declared assets are registered.

- [ ] **Step 4: Run** `npx vitest run test/jobs-ranges.test.js test/worker-layering.test.js test/core-split-jobs.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -am "Add the ranges worker job"`.

### Task 5: Types, guide, version

**Files:**
- Modify: `types/oracle.d.ts:207-236`
- Modify: `docs/AUTHORING-PARTS.md` ("Which poses do not build" near line 4220; "Choosing a control" near line 1806; a new section after it)
- Modify: `docs/domains/organic.md:2189`
- Modify: `package.json` (version `0.235.0`)
- Test: `test/types.test.*` or `npm run typecheck`, and any docs-parity test the full suite runs

- [ ] **Step 1: Types.** `RangePose` gains `stratum`. `RangesResult` gains `built`, `strata`, optional `stopped: "timeout"`, and `stratum` and optional `needs` on each failed pose. `rangePoses` and `sweepRanges` take the options of Tasks 1 and 2. Each new field gets a one-line doc comment.

- [ ] **Step 2: "Which poses do not build".** State the new pose order and `--ends <n>` (default 12, 0 for none), show the table and a `builds again if …` line in the sample output, describe `needs` in the JSON shape, and say that a host reaches the same sweep through the `ranges` worker job. Remove nothing that is still true. Update `docs/domains/organic.md`'s sentence listing what the run builds.

- [ ] **Step 3: The new guide section**, `### A limit on a group of controls`, placed after "Choosing a control". It must say, in this order:
  1. Each slider's range is the span that works alone. Some parts fail only when several sliders sit at their ends together. Do not narrow the ranges for that.
  2. Run `measure --ranges`. If "one at an end" is clean and the failures are in "three at an end" or beyond, limit the group.
  3. In `derive`, measure the group and scale it back, with this code:

```js
derive: (p) => {
  const keys = ["brow", "jaw", "nose", "cheek"];
  const size = Math.hypot(...keys.map((k) => p[k]));      // how far the group is from 0
  const LIMIT = 4;
  const hold = Math.min(1, LIMIT / size || 1);
  return {
    shape: Object.fromEntries(keys.map((k) => [k, p[k] * hold])),   // build reads d.shape
    strength: hold < 1 ? `${Math.round(size / LIMIT * 100)}%, held at 100%` : `${Math.round(size / LIMIT * 100)}%`,
  };
},
```

  4. Show it: `{ type: "readout", label: "Shape strength", derivedKey: "strength" }`. A group that is held back must say so.
  5. Choose `LIMIT` by trying two or three values and running `measure --ranges` again.

  In "Choosing a control", change the sentence that a clamp is "one they never notice" so that it covers one value held under another, and add a pointer to the new section for a group.

- [ ] **Step 4: Bump** `package.json` to `0.235.0`.

- [ ] **Step 5: Run** `npm run typecheck && npm test`. Expected: PASS. If a docs-parity test names the guide's section list, update it.

- [ ] **Step 6: Commit** `git commit -am "Document range combinations and a limit on a group; 0.235.0"`.
