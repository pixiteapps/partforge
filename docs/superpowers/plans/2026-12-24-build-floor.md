# Build Floor Implementation Plan (a change that does not build goes back)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a change a user made leads to a build that throws from the part's own code, or to a body that passes through itself, the changed values go back to the last values that built; the host's commit waits for the build and carries the values that stood.

**Architecture:** The worker stamps each `error` with where it came from. A new pure module, `src/framework/build-floor.js`, decides whether an error was caused by the values, which keys may be restored and what the status line says. `mount.js` tracks one verdict per build cycle and a `lastClean` snapshot, routes every user commit through one held-commit path (the cage drag's `pendingCommit`, generalised), and restores on a failed verdict.

**Tech Stack:** Plain ESM JavaScript, vitest with the fake-worker mount harness, Node 24 (`source ~/.nvm/nvm.sh && nvm use`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-parameter-combinations-design.md`, Design section 3. Read it first; where this plan and the spec differ, the spec wins.

**Order:** after `docs/superpowers/plans/2026-12-24-range-combinations.md` has merged (it takes version 0.235.0).

## Global Constraints

- Node 24. Run `nvm use` before any command.
- `src/framework/build-floor.js` imports nothing from the DOM, three.js or `node:`. It may import `./panel/legacy.js` and the panel's tree helpers mount already uses to list controls (`controlNodes`, `buildTree`, `desugar`, as at `mount.js:1314`).
- The through-itself prefix is spelled once: `THROUGH_ITSELF = "subdiv: the body passes through itself"` moves from `mount.js:2584` to `build-floor.js` and is imported back.
- Nothing is held and nothing is restored before the first clean cycle (`lastClean === null`).
- A held commit is never lost: it is sent with the user's values on a host write (`runtime.setParams`), when playback starts, on a view switch, and on dispose.
- Never restore values the host set, playback set, or a new part source set.
- Never restore when any key that differs from `lastClean` belongs to a text, file (image, vector, font, file drop) or custom control.
- An `error` with no `job` stamp, or with a `job` other than `"generate"`, is never caused by the values.
- A sub-part that builds empty is not a failure.
- The cage drag's own behaviour during a drag (coarse check, snap-back in a pause) does not change.
- `onParamsCommit` keeps its payload shape `{ changed, params }`.
- Status line wording, exactly:
  - one key, through itself: `<Label> went back to <value>: at <tried> the body passes through itself`
  - one key, thrown: `<Label> went back to <value>: at <tried> the build failed (<first line of the error>)`
  - several keys: `<Label>, <Label> and <Label> went back: <reason>`, with `and <n> more` after the third label when there are more than three; `<reason>` is `the body passes through itself` or `the build failed (<first line>)`.
  - `<Label>` is the control's `label`, else its key. Numbers print as the panel prints them.
- `package.json` version goes to `0.236.0` in the last task. Do not publish or tag.

## Review Focus

- **Two edits before either builds, and the pair fails.** Both go back to `lastClean`; exactly one commit goes out, listing both keys, with the restored values.
- **The rebuild at `lastClean` fails too** (an asset went away, or a cache was lost). No second restore, no loop: `lastClean` is cleared and the error shows as today.
- **A part on two backends, one job failing.** The other backend's meshes for the failed values may already be drawn; after the restore every sub-part on screen is at `lastClean`.
- **A drag in progress when its pause build fails.** Nothing moves under the pointer; the restore happens at release.
- **Dispose, or a host write, with a commit held.** The commit is sent exactly once, with the user's values, and no later verdict sends another.

---

### Task 1: A stale build error starts the next build

**Files:**
- Modify: `src/framework/mount.js` (the `error` case, lines 2402-2456; the primed `needs-import-mesh` branch near 2378; the tessellation-failure branch near 2412)
- Test: `test/framework/mount.test.js`

- [ ] **Step 1: Write the failing test**, with the harness of `test/mount-cage-drag.test.js` (`makeWorkers`, fake timers, a plain `k.box` part with sliders `a` and `b`):

```js
test("an error for values that are no longer current starts the build for the current ones", () => {
  const t = setup();
  t.say({ type: "meshes", meshes: [mesh("body")], ms: 5 });
  t.edit(0, 5); vi.advanceTimersByTime(200);          // change A, dispatched
  t.edit(1, 7); vi.advanceTimersByTime(200);          // change B while A builds; its kick is absorbed
  expect(t.sent()).toHaveLength(2);
  t.say({ type: "error", message: "boom at A" });
  expect(t.sent()).toHaveLength(3);                    // B is built
  expect(t.sent()[2].params).toMatchObject({ a: 5, b: 7 });
});

test("an error for the current values does not send them again", () => {
  const t = setup();
  t.say({ type: "meshes", meshes: [mesh("body")], ms: 5 });
  t.edit(0, 5); vi.advanceTimersByTime(200);
  t.say({ type: "error", message: "boom" });
  vi.advanceTimersByTime(60_000);
  expect(t.sent()).toHaveLength(2);
});
```

- [ ] **Step 2: Run** `npx vitest run test/framework/mount.test.js -t "no longer current"`. Expected: FAIL, `expected … to have a length of 3 but got 2`.

- [ ] **Step 3: Fix.** In the non-transient `error` branch, use the `fresh` value `loop.buildDone()` already returns: when it is false, call `loop.kick()` after the status is written. Do the same in the primed `needs-import-mesh` branch and the tessellation-failure branch, each with its own test of the same shape.

- [ ] **Step 4: Run** `npx vitest run test/framework test/mount-cage-drag.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -am "Build the current values after a stale build error"`.

### Task 2: The worker says where an error came from

**Files:**
- Modify: `src/framework/jobs.js` (`runJob`, the try at 276-862 and its catch at 851-862; line 252), `src/framework/worker.js:181`
- Modify: the lazy asset throw sites: `src/framework/geometry/manifold-backend.js:1440,1818,1819`, `src/framework/geometry/occt-backend.js:953`, `src/framework/geometry/kernel-front.js:293,323`, `src/framework/geometry/data-store.js:25`, `src/framework/geometry/imports.js:80-91`
- Test: `test/jobs-error-stamp.test.js` (new)

**Interfaces:**
- Produces: every `error` post gains `job: msg.type`. For `job === "generate"` it also carries `phase`: `"derive"` (params resolution, lines 286-346), `"assets"` (declarations and resolution, 351-517), `"build"` (a sub-part's build or placement), `"mesh"` (its `toMesh`); `part` (the sub-part name) with the last two; `asset: true` when the thrown error has `assetError === true`; `memory: true` when the kernel reported out of memory. A boot failure from `worker.js` carries `job` when known and `phase: "boot"`.
- Produces: the asset throw sites listed set `assetError = true` on the error they throw. Messages and existing codes do not change.

- [ ] **Step 1: Write the failing tests**, driving `handle` with a real Manifold kernel as the nearest existing jobs test does:

```js
it("stamps a sub-part's build error with the job, phase and part", …)   // { job: "generate", phase: "build", part: "body" }, no asset/memory
it("stamps a derive error", …)                                           // phase "derive", no part
it("stamps a missing declared asset in the assets phase", …)            // phase "assets"
it("marks an asset error thrown lazily from inside build", …)           // phase "build", asset: true  (k.data("nope") and k.import of an unknown name)
it("stamps an export job's error with its own job", …)                  // job "export-stl", no phase
it("keeps message and jobId as they are", …)
```

- [ ] **Step 2: Run** `npx vitest run test/jobs-error-stamp.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement.** Keep one job-level record, `let at = { phase: null, part: null }`, set as `runJob` moves through its stages and inside the sub-part loop (582-627: `displayWithReads` is `"build"`, each `toMesh` is `"mesh"`), and read in the catch. Out of memory: reuse whatever `describeKernelThrow` already concludes; if it only has message text, add one exported predicate beside it and use that. Do not change which errors are retryable or rerouted.

- [ ] **Step 4: Run** `npx vitest run test/jobs-error-stamp.test.js test/worker-layering.test.js test/core-split-jobs.test.js test/data-kernel.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -am "Stamp worker errors with job, phase and sub-part"`.

### Task 3: The pure decisions

**Files:**
- Create: `src/framework/build-floor.js`
- Test: `test/build-floor.test.js`

**Interfaces:**
- Produces:
  - `THROUGH_ITSELF: string`
  - `warnsThroughItself(warnings): boolean` (the body of mount's `passesThroughItself`)
  - `errorFromValues(data): boolean` — true only for `job === "generate"`, `phase` in `derive | build | mesh`, not `asset`, not `memory`.
  - `restorableKeys(part): Set<string>` — keys of slider, number, select, radio and checkbox controls (a control with no `type` and a numeric range is a slider), plus every key a `part.handles` entry writes (`params`, `seed`, `joints` values, as Pose mode reads them).
  - `planRestore(params, lastClean, restorable): null | { values: object }` — `values` holds each key whose value differs (`Object.is`) from `lastClean`; `null` when `lastClean` is null, when nothing differs, or when any differing key is not restorable.
  - `restoreLine({ part, values, tried, reason }): string` — `reason` is `{ kind: "through" }` or `{ kind: "error", message }`; wording from Global Constraints.

- [ ] **Step 1: Write the failing tests**: one `it` per function covering each clause above, including `errorFromValues({ type: "error", message: "x" }) === false` (no stamp), a text-control key blocking `planRestore`, and the three line shapes with exact strings (`"Width went back to 40: at 52 the build failed (fillet radius too large)"`, `"Head size went back to 1.2: at 3 the body passes through itself"`, `"A, B and C and 2 more went back: the body passes through itself"`).

- [ ] **Step 2: Run** `npx vitest run test/build-floor.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement** the six exports.

- [ ] **Step 4: Run** it again. Expected: PASS. Then `npx vitest run test/worker-layering.test.js`.

- [ ] **Step 5: Commit** `git commit -am "Add build-floor: which errors come from the values, what may go back"`.

### Task 4: One verdict per cycle, and held commits

**Files:**
- Modify: `src/framework/mount.js` — `send` (1641-1676), the `meshes` case (2215-2341), `needs-occt` (2352), the `error` case, `commitParams`/`firePendingCommit` (2607-2624), `writeChipValues` (2684-2694), the selection popover's commit (1323-1329), `setParams` (2629-2638), the view switch (≈848), panel teardown (2500), `applyParamChange` (2531)
- Test: `test/framework/mount-floor.test.js` (new); deliberate changes in `test/mount-cage-drag.test.js`, `test/framework/mount.test.js`, `test/framework/mount-pose-drag.test.js`

**Interfaces:**
- Consumes: Task 2's stamps, Task 3's `warnsThroughItself` and `errorFromValues`.
- Produces, inside mount: `cycle = { version, expected, answered, failed: null | { kind, message, part } , other: boolean }` set in `send`; `verdictFor(version): "clean" | "values" | "other" | null`; `lastClean: object | null`; the readout chip and the popover commit through `commitParams`.

This task changes when commits are sent and nothing else. On a failed verdict the held commit goes out with the user's values, as today; Task 5 adds the restore.

- [ ] **Step 1: Write the failing tests** in `mount-floor.test.js` (a `k.box` part, sliders `a` and `b`, a text control `note`; helpers copied from `mount-cage-drag.test.js`; `order` logs `commit <a>` and `generate <a>`):

```js
test("before the first clean build a commit goes out at once", …)            // no ready posted: commit on `change`
test("after a clean build, a commit waits for its build and goes out once when it lands", …)
   // order: ["generate 5", "commit 5"]; payload { changed: ["a"], params: { a: 5, b: 1, … } }
test("two commits made before the build lands go out as one, with both keys", …)
test("a change that needs no build commits at once", …)                      // a pose-only part / fast path
test("a commit made after its build already landed goes out at once", …)     // slider paused 200 ms, build landed, then released
test("a build that fails for another reason sends the held commit with the user's values", …)  // unstamped error
test("a host write sends the held commit first, once, with the user's values", …)             // runtime.setParams
test("dispose, and a view switch, send the held commit once", …)
test("a reroute is not an answer", …)                                         // needs-occt, then meshes: one commit, after meshes
test("a part on two backends is clean only when both replies are", …)
test("the readout chip and the selection popover hold their commit too", …)
```

Then change the five pinned tests named in the spec ("Tests that change on purpose") to the new order, and only those assertions. Keep `mount.test.js:2400` passing unchanged.

- [ ] **Step 2: Run** `npx vitest run test/framework/mount-floor.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `send` starts a cycle for `loop.version()` with `expected` = the number of jobs posted. Each `meshes` or `error` reply for it counts as answered; `needs-occt` and `needs-import-mesh` do not (the cycle that follows replaces it). A reply is fresh as the handlers already compute it.
  - When a fresh cycle has all its answers: clean sets `lastClean = { ...params }`.
  - `commitParams` holds when `lastClean` is not null, teardown has not begun, and the current values have no verdict yet (something is missing, or their cycle is still open). A commit that arrives while one is held merges its keys. The cage drag's condition folds into this one.
  - The held commit is sent when its verdict arrives (this task: always with the live params), and at once on the four events in Global Constraints. `applyParamChange` no longer fires it on a user's own next edit; it still fires it when the change is not the user's.
  - `settleIfIdle()` runs after each new path that can leave the loop idle.

- [ ] **Step 4: Run** `npx vitest run test/framework test/mount-cage-drag.test.js test/mount-lines.test.js`. Expected: PASS.

- [ ] **Step 5: Run** `node scripts/check-pose.mjs` (needs Playwright's Chromium). Expected: PASS; if it counts a commit before the build, update its wait, not its count.

- [ ] **Step 6: Commit** `git commit -am "Hold every user commit until its build answers"`.

### Task 5: The restore

**Files:**
- Modify: `src/framework/mount.js` — the verdict handling of Task 4, the `meshes` case before `applyFreshMeshes` (2255), `refreshView`'s status clearing (1984-1987), `writeHeldValues` (≈2560), `revertDragKeys`
- Modify: `types/index.d.ts:186` (`BuildEvent`)
- Test: `test/framework/mount-floor.test.js`

**Interfaces:**
- Consumes: Task 3's `planRestore`, `restorableKeys`, `restoreLine`; Task 4's verdict and held commit.
- Produces: `BuildEvent` gains `{ status: "restored"; keys: string[]; reason: string }`.

- [ ] **Step 1: Write the failing tests** (same file and part; `say` posts worker messages):

```js
test("a slider released into a body that passes through itself goes back", …)
   // meshes with warnings [{ part: "body", message: THROUGH_ITSELF + ": x folds through itself" }]
   // → slider shows the old value; the warned meshes were not drawn (viewer.setSubGeometry not called for them);
   //   one generate at the old values; exactly one commit, { changed: ["a"], params: old };
   //   status text === "A went back to 2: at 9 the body passes through itself"; onBuild got { status: "restored", keys: ["a"], … }
test("a slider released into a build that throws goes back", …)
   // error { job: "generate", phase: "build", part: "body", message: "fillet radius too large\n…" }
   // status === "A went back to 2: at 9 the build failed (fillet radius too large)"
test("the line is still shown after the rebuild lands, and goes at the next change", …)
test("two edits before either builds both go back, in one commit", …)
test("nothing moves during a drag; the restore happens at release", …)          // input events, pause build fails, then change
test("a stale failing reply restores nothing", …)
test("a host write, a playback frame and a new source restore nothing", …)
test("a text control's change restores nothing, and blocks a restore of the others", …)
test("an asset failure, an export's error, an out-of-memory and an unstamped error restore nothing", …)
test("a failing rebuild at the restored values does not restore again", …)       // lastClean cleared; error shown as today; no third generate
test("on two backends, one failing: every sub-part ends at the restored values", …)
test("a handle release into a failing build goes back", …)
test("an empty sub-part is not a failure", …)
```

- [ ] **Step 2: Run** `npx vitest run test/framework/mount-floor.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - A fresh `meshes` reply that warns through itself is not drawn when a restore will follow (the seam the cage refusal uses at 2243).
  - On a `"values"` verdict with a commit held or pending for those values: wait until no pointer is down on a control or handle (the panel and pose session already know), then `planRestore`. With a plan: write its values through `writeHeldValues` (the panel shows them, the rebuild follows by the normal path), keep the line from `restoreLine`, call `onBuild` with `restored`, and send the held commit with the restored params. With no plan: send the held commit with the user's values and show the error as today.
  - A restore marks its own rebuild, so a failure of that cycle clears `lastClean` and restores nothing.
  - The kept line is written again wherever `refreshView` or `progress` would clear or replace the status, until the next user change or host write clears it.
  - The cage path's `revertDragKeys` keeps its own decision (the drag's start values) and sends its commit through the same held commit.

- [ ] **Step 4: Run** `npx vitest run test/framework test/mount-cage-drag.test.js && node scripts/check-pose.mjs`. Expected: PASS.

- [ ] **Step 5: Check it in a browser.** `npm run dev`, open `/cage-hand.html` and `/filleted-box.html`. On each, drag a slider to a value that fails (the hand: a finger curl with the thumb opposed; the box: a fillet past half the width). Expected: the value returns, the line shows, and the model on screen is the earlier one. Note what you saw in the task report.

- [ ] **Step 6: Commit** `git commit -am "Send a change that does not build back to the last values that built"`.

### Task 6: Docs, types, version

**Files:**
- Modify: `docs/AUTHORING-PARTS.md` (the note near 1251-1253 that a value the build cannot take "fails in the status line"; "Which poses do not build", the sentence that a pose is a fault when the user can reach it)
- Modify: `docs/domains/organic.md:2180-2185`
- Modify: `README.md` or the host section that documents `onParamsCommit` and `onBuild` (find with `grep -rn "onParamsCommit" docs README.md types`)
- Modify: `AGENTS.md` (one sentence in the `src/framework/` list naming `build-floor.js` and the held commit), `docs/ERROR-PATTERNS.md` (a pattern: "a slider snaps back with `went back to`")
- Modify: `package.json` (version `0.236.0`)

- [ ] **Step 1: Write.** For part authors: a value that does not build goes back to the last one that did, with the line; which controls are covered; that an empty sub-part does not count. For hosts: `onParamsCommit` now arrives after the build's verdict, once per verdict, possibly covering several edits; `onBuild`'s `restored` event; a host that saves or records undo on commit needs no change.

- [ ] **Step 2: Run** `npm run typecheck && npm test`. Expected: PASS.

- [ ] **Step 3: Commit** `git commit -am "Document the build floor; 0.236.0"`.
