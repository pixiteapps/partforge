# Parameter combinations that do not work

Status: approved 2026-12-24, with three decisions by Scott recorded below (held commits; the floor ships whole; the sweep reaches the agent). Nothing is built.

## Why

A slider's range is chosen one slider at a time. Each end is a shape the part should
reach. But a part can build at every single end and still fail when several sliders
sit at their ends together. Narrowing every range to make the corners safe throws
away range that works.

The case that raised it is the parametric head (a `k.subdiv` cage, sixteen shape
sliders and a scale slider). Measured on 0.234.1 with a script that held scale at life
size; `--ranges` as it stands cannot reproduce this table:

| Setting | Builds without the body passing through itself |
| --- | --- |
| Any one slider at either end | 32 of 32 |
| Two of the eight named sliders at an end, the rest at 0 | 30 of 30 |
| Three | 29 of 30 |
| Four | 27 of 30 |
| Six | 20 of 30 |
| All sixteen at an end | 3 of 10 |
| Uniform random over the full ranges | 38 of 40 |

The failures are one ear folding against the head, and the lips crossing. The same
shape of problem is ordinary in mechanical parts: a hole count times a hole diameter
that outgrows the plate, a wall and a fillet that only collide at the small end of a
size slider.

Three people meet it. The **author** (a person or the chat agent) does not know which
combinations fail. The **user** drags into a broken shape and gets either an error
line or, worse, a mesh that passes through itself and looks fine until it is sliced.
And a **saved forge** can keep parameter values that do not build.

## What partforge has today

- **A finder.** `partforge measure <part> --ranges` (`oracle/ranges.js`, `sweepRanges`,
  `rangePoses`) builds the defaults, each ranged control at its min and max alone, all
  at min, all at max, and 24 seeded random poses. It lists each pose that throws or
  that warns `subdiv: the body passes through itself`, and counts the cage faces
  named. It has no pose between "one control at an end" and "all of them".
- **A stance on ranges.** The guide says `min`/`max` bound the slider track, not the
  parameter: a typed value past the end still builds. Where one value must stay below
  another, it says to clamp in `build` or `derive`, not to narrow the range. `fillet`
  and `chamfer` clamp a radius that does not fit and say so in the build's warnings.
- **A revert, for one case.** On a part whose `k.subdiv` body can be re-posed in place
  (`cagePosable`, trusted probe), a drag or a slider that reaches a pose the coarse
  check refuses is held, and the values go back to the last pose drawn
  (`revertHeldCagePose`, `revertDragKeys` in `mount.js`). If the exact build after the
  drag still passes through itself, the drag's keys go back to where it began.
  That path holds the drag's commit until the build answers and records where the drag
  began. No other change has either.
- **Everything else gets nothing.** A build that throws leaves the old geometry on
  screen, the values where the user put them, and `failed: <message>` in the status
  line. The commit to the host has already gone out. A build that only warns that the
  body passes through itself is drawn as it is. A sub-part that reads `k.data` is never
  `cagePosable` (its probe is not trusted), so the head gets none of the revert above.

## Goals

- An author can find which combinations fail, and which controls are involved, without
  writing a script.
- A user who reaches a combination that does not build is told so, and is not left
  holding it.
- No narrowing of single-slider ranges is needed to get either.

## Not goals

- Proving a part builds everywhere. This is sampling.
- Catching a shape that builds but looks wrong. Only a build that throws, or a body
  that passes through itself, counts.
- Stopping a slider exactly at the boundary. That needs several builds per move.

## Must not

- Change a value the user set without showing that it changed and why.
- Grow the part vocabulary for something a part can already express.
- Slow an ordinary edit. A part with no failing combination pays nothing.

## Approaches

**A. Declare the limit.** A new part field, a pure function of the parameters that says
whether a combination is allowed and why not. The panel stops a slider at the boundary.

- For: explicit; nothing is clamped quietly; cheap to evaluate, so the slider can stop
  exactly at the boundary.
- Against: it is a new name for the agent to learn, and a part can already express the
  same rule as a clamp in `derive`. It contradicts "the range bounds the track, not the
  parameter": every way a value is written (slider, number box, handle, preset,
  animation, host call, saved value) would have to honour it, and each needs an answer
  for a value that arrives already outside. And the author still has to know the limit
  before writing it, which is the hard part.

**B. Clamp in `derive`, and show it.** No new field. The guide's existing advice,
extended to several controls: scale the group back together when its combined size
passes a limit, and put a readout beside the group that says how much was held back.

- For: no new vocabulary; the part keeps full single-slider range; it is the same
  advice the guide already gives for one value.
- Against: the sliders stop doing exactly what they say once the clamp bites, which is
  why the readout is not optional. The author still has to know the limit.

**C. Go back when the build fails.** No new field and nothing to author. When a change
leads to a build that throws or passes through itself, the values the change touched
go back to what they were, with a line saying why. This is the cage-drag revert,
extended to every part and every way of changing a value.

- For: it protects every part, including ones nobody tuned; the cause is shown, not
  hidden; it covers failures no author predicted.
- Against: the answer comes after a full build, so on a slow part the slider snaps back
  late. It returns to the last values that built, not to the boundary. It cannot see a
  failure the kernel does not report. And it is not a small extension: the cage path
  leans on a held commit and a recorded start that ordinary changes do not have.

**Recommended: a better finder first, B as documented practice, then C. Not A.** A is the only one that adds a name, and it adds it
for something B already does. The finder tells an author where a clamp is worth
writing, and how tight. C gives every part a sane result with nothing authored, but it
is the expensive piece, so it comes last.

This differs from what I first suggested in conversation, which was A. Reading the code
changed it: the finder half already exists, and A cuts against two decisions partforge
has already made.

## Design

Three pieces, in the order they should be built. Each is useful without the next.

### 1. The finder: poses with a few controls at an end

`rangePoses` gains one stratum between "one control at an end" and "all at an end":
for k = 2, 3 and 4, seeded poses with k ranged controls chosen at random, each at its
min or max, the rest at their defaults. The pose names read `ends 3 #7`.

- **Count.** 12 poses per k, set by `--ends <n>`. The CLI and the worker job turn it on
  by default. The exported `rangePoses` and `sweepRanges` default to `ends: 0`, so code
  that calls them gets today's list.
- **Order.** The defaults, one at an end, then two, three and four at an end, then all
  at min and all at max, then the random poses.
- **Its own generator.** The stratum draws from a second seeded generator, so the
  existing `random N` poses do not change.
- **Honest counts.** Duplicate poses are dropped. A k larger than the number of ranged
  controls is skipped. An end equal to the control's default is not chosen, since it
  would change fewer than k controls.
- **Cost on the head.** 17 ranged controls give 61 poses today and 97 with the
  stratum, about 14 s growing to 22 s at 225 ms a build.

A table by kind is printed beside the existing summary line, which stays as it is:

```
one at an end    34 of 34 built cleanly
two at an end    12 of 12
three at an end  11 of 12
four at an end   10 of 12
all at an end     0 of 2
random           23 of 24
```

For a failing pose with two to eight changed controls, the report says which controls
it needs. It rebuilds the pose with one changed control at a time put back to its
default; a control whose return makes the pose build is needed. That is one build per
changed control, and it runs for three such poses only: first the ones with no end that
failed alone, then the rest. The line reads:

```
ends 4 #3  headSize=3 faceWidth=3 ears=3 lips=-3  →  warning: … passes through itself
           builds again if headSize, faceWidth or ears goes back to its default
```

The words claim only what was tested: each named control is necessary. When no single
control's return fixes the pose (two separate faults), the line says so.

`--json` carries the same facts: each failed pose gains `stratum` and, when it was
reduced, `needs: [keys]`. Existing fields keep their meaning.

Docs and types that state the pose list change with it: the guide's "Which poses do
not build", `types/oracle.d.ts`, and the organic guide. Tests pinned on the CLI's pose
count (`test/cli.test.js`) change on purpose.

No new verify metric. `--ranges` stays a report.

**A worker job, for hosts.** The sweep cannot ride inside `inspect`: an inspect has six
seconds and the head's sweep takes about 22. It is its own job. A host posts
`{ type: "ranges", jobId, view, random, seed, ends, budgetMs }` to a part's worker and
gets `{ type: "ranges-report", jobId, … }` with the sweep's result. The job turns on
the `ends` poses and the reduction as the CLI does. `budgetMs` (default 45 s) is
checked before each build: a sweep that runs out returns what it built, with
`built` (the number of poses built) and `stopped: "timeout"`. At 20 s the default job
timed out on the shipped cage-hand part at 80 of 85 poses and listed no failures. The
module loads lazily, so no other job pays for it. partforge-cloud offers it to its agent
in a change of its own.

### 2. The practice: a clamp on a group, with its readout

A section in the guide, under "Designing the control panel", after the existing advice
on clamping one value. No new API. It says:

- Run `measure --ranges` first. If single ends are clean and only poses with several
  controls at an end fail, a group clamp is the right tool.
- In `derive`, measure the group (for like-scaled sliders, the root of the sum of
  squares), and scale the group's values by `min(1, limit / size)`. The build reads the
  scaled values from `d`. This works in a build that reads `k.data` too.
- Add a readout whose `derivedKey` is a string `derive` writes, for example
  `118%, held at 100%` under the label "Shape strength". A group that is held back
  must say so.
- Choose the limit by trying two or three values and re-running `--ranges`. The report
  does not compute a group's size.

The guide's line that a clamp is "one they never notice" is reworded for this case: a
clamp on one value against another may be silent, a clamp on a group is shown.

The head is the worked example.

### 3. The floor: a change that does not build goes back

This piece changes what a mounted part does. Scott's decisions: the commit to the host
is **held** until the build answers, and the floor ships whole, for a body that passes
through itself **and** for a build that throws.

**The rule.** mount keeps `lastClean`: the parameter values of the last build cycle that
finished clean for the values then current. When a later cycle, for values the user
set, fails because of those values, every key that differs from `lastClean` goes back
to it. The host hears one commit, after the verdict, with the values that stood.

Keeping "the last values that built" replaces any notion of where a gesture began. A
drag with several builds, two quick edits, and a preset all reduce to the same thing.
Its cost: if two edits are made before either builds and the pair fails, both go back,
though the first alone might have built.

**A cycle and its verdict.** A cycle is every job one dispatch sends (one per backend).
Its verdict is known when all have answered, and counts only if the values are still
current.

- *Clean*: every reply was `meshes`, none warning that a body passes through itself.
- *Failed by the values*: a reply warned that a body passes through itself, or a
  `generate` job's error came from the part's own code at these values (below).
- *Failed otherwise*: any other error. Today's behaviour, unchanged.

A reroute (`needs-occt`, `needs-import-mesh`) is not an answer; the cycle that follows
it carries the verdict.

**Which errors come from the values.** The worker stamps every `error` it posts with
`job` (the message type), and for a `generate` job with `phase` (`"derive"`, `"assets"`,
`"build"`, `"mesh"`) and `part` (the sub-part, in the last two). mount treats an error as
caused by the values only when `job` is `"generate"`, `phase` is `"derive"`, `"build"` or
`"mesh"`, and none of these holds: the error is marked as an asset failure (a font,
image, vector, import or data file that is missing or did not load, including one that
throws lazily from inside `build`); the kernel reports out of memory; the kernel failed
to boot. An error with no stamp is never caused by the values. An export's error is
never one, which the `job` stamp makes plain: today an export's error reaches the same
branch as a build's.

**Held commits.** Once `lastClean` exists, a user's commit (panel, preset, handle
release, readout chip, selection popover) is not sent at once.

- If nothing needs building for the current values, and their cycle's verdict is
  already known, it is acted on now. A pose-only change commits at once, as today.
- Otherwise it waits for the verdict. More user commits while waiting join it: one
  commit goes out, listing every key.
- Clean: `lastClean` becomes the current values, and the commit goes out with them.
- Failed by the values: the restore below, then the commit, with the restored values.
- Failed otherwise: the commit goes out with the user's values, as today.
- A held commit is sent at once, with the user's values, when the host writes
  parameters, when playback starts, on a view switch, and on dispose. No edit is lost.
- Before the first clean build nothing is held, and nothing is restored.

The host's undo entry and autosave therefore wait for the build. That is the accepted
cost.

**The restore.**
- It happens only with no pointer down on a control or handle. A drag is not
  interrupted; its last verdict is acted on at release.
- It covers slider, number, select, radio and checkbox controls, presets of them, and
  the parameters a handle writes. If any key that differs from `lastClean` belongs to a
  text, file or custom control, nothing is restored: the user's typing is not erased,
  and the cause cannot be told apart.
- The failing reply's meshes are not drawn. Values are written back through the panel,
  so it shows them, and the normal rebuild follows. Anything of the failed cycle
  already on screen (a progressive batch, another backend's meshes) is replaced by it.
- If the rebuild at `lastClean` fails too, nothing more is restored: `lastClean` is
  cleared until a cycle is clean again.
- Values the host set (`setParams`, saved values at mount), playback and a new part
  source are never restored. A cycle for them that is clean still sets `lastClean`.

**Telling the user and the host.** The status line reads, for example,
`Head size went back to 1.2: at 3 the body passes through itself`, or for a throw,
`Width went back to 40: at 52 the build failed (fillet radius too large)`. With several
keys it names up to three and counts the rest. mount keeps the line and shows it again
after the rebuild, until the next user change, since the status line is otherwise
cleared when a build lands. `onBuild` gains
`{ status: "restored", keys, reason }`, for a host that hides the status line.

**The cage path.** A re-posable cage body keeps its faster check, including the
snap-back during a pause in a drag. Its held commit becomes this one mechanism.

**A fault fixed first.** Reproduced with a test while this was planned: when a value
changes during a build and that build then errors, the newer values never build until
another change. The error branch ends the cycle without starting the next. This is
fixed before anything acts on build errors, with care not to re-send values that just
failed.

**Tests that change on purpose.** Five tests pin today's "commit, then build" order or
"an ordinary warned build is drawn": `test/mount-cage-drag.test.js` at "a part with no
cage base…" and "another edit before the exact build lands…",
`test/framework/mount.test.js` at the selection popover's commit, and
`test/framework/mount-pose-drag.test.js` at "release dispatches the exact build at
once". `scripts/check-pose.mjs` counts commits on release in Chromium and must be run.
The test that a commit fires with no kernel ready stays as it is, by the rule that
nothing is held before the first clean build.

What this does not do: search for the boundary; act on a sub-part that came out empty.

Two documented passages change with it: the guide's note that a value the build cannot
take "fails in the status line", and the organic guide's account of a body that passes
through itself.

## What is left to the builder

- The number of `--ends` poses and the cap on reductions, once timed on a slow OCCT
  part as well as the head.
- The wording of the status line, within the copy rules: it states what happened.
- How the worker marks an asset failure, so long as mount reads one property.

## Decisions

Made by Scott, 2026-12-24:

1. Commits are held until the build answers, for every part.
2. The floor ships whole, thrown builds included, in one release.
3. The sweep reaches the partforge-cloud agent as an inspection option. partforge
   ships the worker job; the cloud change is planned in that repository.

## Tests

- `rangePoses`: with `ends: 0` the list is today's; the new stratum is seeded and
  repeats; the `random N` poses are unchanged by it; duplicates are dropped.
- Reduction: a fixture that fails only when three named controls are high reports
  those three; a fixture with two separate faults reports that no single control
  fixes it.
- The worker job: a report; a stop at its budget; lazy loading.
- The stale-error fault: a test that fails today.
- The floor, in a mounted part: a slider release into a through-itself build, and into
  a throwing build, restores the values, keeps the clean mesh, shows the line after the
  rebuild, and sends one commit after the verdict; a clean build sends one commit after
  it lands; a drag is not interrupted; a stale reply restores nothing; a host write, a
  playback frame and a text control restore nothing; an asset failure, an export's
  error and an out-of-memory restore nothing; nothing is held before the first clean
  build; a held commit survives dispose, a host write and a view switch; a part on two
  backends with one failing goes back whole.
