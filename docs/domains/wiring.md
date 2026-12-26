# Wiring: cables routed through a part

Use this domain for the electrical cables of a part, above all when a cable has to pass a
moving joint. You name the connectors (ports) and the clips that hold each cable, and give the
cable's diameter and bend radius from its data sheet. `harness` works out the path of each
cable at the current pose and reports its length, its tightest bend, its twist and how
squarely it meets each clip. The domain is plain maths. It builds no geometry, so you call it
in `derive`.

```js
import { harness, serviceLoop, throughBore, wrap } from "partforge/wiring";
```

Import it from `partforge/wiring`, never from `partforge/geometry` or `partforge`. It is
worker-safe, like `partforge/geometry`.

The worked example is **`src/parts/cable-arm.js`**: a robot arm with one cable from the base
to the wrist, past a waist, an elbow and a wrist roll. It is at the end of this guide.

## Why use it

When you route a cable by hand, these are the usual faults:

- the cable is drawn at one pose, and is too short at another;
- it bends tighter than its data sheet allows, at an angle nobody looked at;
- it runs through a wall when the joint moves;
- a connector has no room for its plug.

A harness gives each cable one length for the whole travel of every joint, and the checks
below read it along the motion.

## A cable across a hinge

The upper arm is fixed and lies along -X. The forearm lies along +X and folds toward +Y about
the Z axis. The cable runs 8 mm to the -Y side of both.

```js
const CABLES = { signal: { d: 4, minBend: 12, minBendMoving: 20, maxTwist: 800 } };

const wire = (elbow) => harness({
  cables: CABLES,
  ports: {
    board: { at: [-70, -8, 0], dir: [1, 0, 0], access: 20, accessD: 8 },
    motor: { frame: "fore", at: [70, -8, 0], dir: [-1, 0, 0] },
  },
  clips: {
    a: { at: [-30, -8, 0], dir: [1, 0, 0] },
    b: { frame: "fore", at: [30, -8, 0], dir: [1, 0, 0] },
  },
  runs: {
    bus: {
      cable: "signal",
      path: [
        "board", "a",
        serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: elbow, range: [0, 90], bulge: [0, -1, 0] }),
        "b", "motor",
      ],
    },
  },
}, { fore: { at: [0, 0, 0], rotate: { axis: "z", deg: elbow } } });

wire(0).report().runs.bus.length;              // 143.338
wire(90).report().runs.bus.length;             // 143.338
wire(45).report().runs.bus.segments[1].over;   // { minBend: 21.75, at: 0 }
```

In a part, call it in `derive` and return the result under a key: `derive: (p) => ({ wiring: wire(p.elbow) })`.

- **`cables`**: `{ d, minBend, minBendMoving?, maxTwist? }`. `minBend` is the least bend radius
  at rest and `minBendMoving` the least where the cable flexes (default `minBend`), both in mm
  to the cable's **centreline**. A data sheet that gives the inside of the bend needs `d / 2`
  added. `maxTwist` is in degrees per metre. There are no presets: use your cable's own data
  sheet.
- **`ports`**: `{ frame?, at, dir, access?, accessD? }`. A connector, the first or last point of
  a run. `dir` points out of the connector, along its cable.
- **`clips`**: `{ frame?, at, dir? }`. The points between; see the next section.
- **`runs`**: `{ cable, path }`. `path` lists ports and clips in order, with a crossing between
  two that move against each other. A port may serve more than one run.
- **The second argument** holds the frames that `frame` names: `{ name: { parent?, at, rotate? } }`,
  a posed limb from `partforge/kinematics` (its frames are `"arm.elbow"` and so on), or a list
  of these. For a limb with a `parent`, pass the parent's frames too: `[baseFrames, arm]`.
- The harness is also a point source: a handle takes `on: "wiring", at: "<port or clip>"`.
- A point with no `frame` is in part coordinates. Give every point on one piece the **same**
  `frame`: two frames always need a crossing between them, even when nothing moves.

## Clips: hold the cable, or turn a corner

- **With a `dir`, a clip holds the cable.** Put it on a straight part of the run. `dir` is the
  way the cable goes through, either way round while the clip has another point of its own piece beside
  it in the path. A clip with nothing but crossings (or an end of the path) beside it has no such
  leg to read: point its `dir` the way the cable travels, in the order of the path. If the cable
  meets a `dir` more than 5° off on either side, the `kink` limit fails, so a holding clip at a
  corner always fails.
- **Without a `dir`, a clip is a bend point.** Put it at the corner. The cable rounds the corner
  on the inside at `minBend` and does not touch the point. The sharper the turn, the further it
  passes: at `minBend: 5` it misses by 2 mm at 90°, 8 mm at 135° and 52 mm at 170°. A handle on a
  bend point sits at the corner, not on the cable.

To turn a corner between two printed saddles, use three clips: a saddle, a bend point, a saddle.

## Crossing a joint

| The joint | Use | What the cable does |
| --- | --- | --- |
| A hinge: the pieces fold against each other | `serviceLoop` | hangs in a flat loop beside the hinge, and opens and closes |
| A twist, with a hole along its axis | `throughBore` | runs straight along the axis, and twists |
| A turn about a hub, with room round it | `wrap` | lies in a flat spiral round the hub, and winds up and lets out |

A slip ring, or a cable that turns without end, is not modelled.

These rules hold for all three:

- **A crossing sits between two points with a `dir`,** one on each piece. Use clips, not ports: a
  crossing that ends at a connector makes the connector take the flexing (lint `flex-unanchored`).
- **Tie or clamp the cable at the clips on either side.** The length and twist of a crossing are
  worked out as if the cable cannot slide or turn there. An open saddle is not enough.
- **`angle` is the turn of the point after the crossing against the point before it,** in
  degrees, and `range` is the joint's whole travel in the same sense. If you list the path
  from the moving piece to the fixed one, negate both (not for `throughBore`, which reads the same both ways).
- **A wrong sign draws a believable cable.** Gate `lineDrift` over a sweep of each joint. A length
  that changes means a wrong sign, a `center` off the real axis, or another joint between
  the two clips. Nothing catches a wrong sign on a `throughBore`, whose length never changes:
  check that one by eye.
- In a limb's frames, Y runs along the link. A positive bend turns about **-X** and a positive
  twist about **+Y**.

### `serviceLoop({ frame?, center, axis, angle, range, bulge, length? })`

- `center` is a point on the hinge's **real axis**, `axis` its direction, with only that joint
  between the two clips. `range` spans at most 720°.
- `frame` is the frame that `center`, `axis` and `bulge` are in. It must be the `frame` of one of
  the loop's two clips. Leave it out only when one of them has none.
- The loop is flat: both clips are in one plane square to the axis, and so are their `dir`s.
- `bulge` is the side the loop hangs out to. Point it to the outside of the fold. In the example
  the arm folds toward +Y, so `bulge` is -Y.
- Leave `length` out: the helper takes the shortest loop it finds that keeps `minBendMoving` over the
  whole range. When it finds none, you get a long loop whose `bend` limit fails: move or lean the clips.
  Longer is not always gentler.
- A `length` you give is the same at every angle, whatever the sign and `center`, so `lineDrift` cannot
  catch a wrong one. Leave it out while you set the joint up, and give it only when a sweep passes.

**Placing the clips.** Point both `dir`s along the arms, or lean them so that the cable leaves the
first clip heading a little toward `bulge` and arrives at the second coming back from the `bulge`
side. Both vectors point along the cable's travel, so the second leans the other way. With `bulge: [0, -1, 0]`,
a 15° lean is `dir: [0.97, -0.26, 0]` on `a` and `dir: [0.97, 0.26, 0]` on `b`.

The opposite lean makes the loop bend tighter, snap through to another shape part way
(`flip`), or hang on the wrong side, which throws. To bring the cable to a leaning clip, put a bend
point before the first clip, and one after the second. Then try the distance from the hinge. For the
example's cable:

| Clips from the hinge | `range` | Lean | Length found | Tightest bend (limit 20) |
| --- | --- | --- | --- | --- |
| 25 mm | 0 to 90 | none | 157 mm | 12.8, fails |
| 30 mm | 0 to 90 | none | 63 mm | 21.8 |
| 40 mm | 0 to 120 | none | 242 mm | 20.0 |
| 40 mm | 0 to 120 | 15° toward `bulge` | 83 mm | 21.9 |
| 40 mm | 0 to 120 | 15° away | 245 mm | 18.8, fails |

Folded, the loop cuts across the corner between the two pieces. Keep their ends back from it, or run
the cable beside them: `lineContacts` along the sweep tells you.

A length of more than about twice the gap between the clips is a sign to move or lean them.

**A lid that closes over its base** brings both clips to the same side of the hinge, and the closed
cable turns back on itself. Point `bulge` past the hinge, away from the clips. Keep the clips more
than twice `minBendMoving` apart when it is closed: 40 mm out from a hinge midway between them and 50 mm
apart, the example's cable needs 97 mm to open by 110°, and 194 mm when they are 16 mm apart.

### `throughBore({ angle, range })`

The axis is the line from the first clip to the second, and both `dir`s follow it within 1°. The
twist is the turn divided by the length, so a longer bore is the only cure for too much twist.

```js
const bore = (roll) => harness({
  cables: CABLES,
  clips: {
    fore: { at: [0, 0, 0], dir: [0, 1, 0] },
    flange: { frame: "tool", at: [0, 125, 0], dir: [0, 1, 0] },
  },
  runs: { bus: { cable: "signal", path: ["fore", throughBore({ angle: roll, range: [-90, 90] }), "flange"] } },
}, { tool: { at: [0, 0, 0], rotate: { axis: "y", deg: roll } } });

bore(30).report().runs.bus.segments[0].twist;  // 240
bore(30).report().runs.bus.segments[0].over;   // { twist: 720 }
```

### `wrap({ frame?, center, axis, angle, range, inner, outer, turns? })`

One clip is on the hub, `inner` mm from the axis, and one on the housing, `outer` mm from it, both
in the plane through `center` square to `axis`. Each `dir` runs along the tangent. With the housing
listed first, `angle` is the hub's own turn. With the hub first, negate it and its `range`.

```js
const waist = (angle) => harness({
  cables: CABLES,
  clips: {
    housing: { at: [0, 60, 0], dir: [1, 0, 0] },
    hub: { frame: "table", at: [20, 0, 0], dir: [0, -1, 0] },
  },
  runs: {
    bus: { cable: "signal", path: ["housing", wrap({ center: [0, 0, 0], axis: [0, 0, 1], angle, range: [-90, 90], inner: 20, outer: 60 }), "hub"] },
  },
}, { table: { at: [0, 0, 0], rotate: { axis: "z", deg: angle } } });

waist(0).report().runs.bus.segments[0].turns;  // 1.25
waist(0).report().runs.bus.segments[0].over;   // { minBend: 21.032, spacing: 13.307 }
```

- The spiral winds counterclockwise about `axis` from the hub out. A **negative `turns`** winds it
  clockwise. A `kink` near 180° means that the cable winds against the `dir`s: negate `turns`,
  or bring the cable to both clips from the other way (the `dir`s, and the points beyond them).
- Without `turns`, the helper picks the fewest that can take up the range and keep the cable off
  itself. It does not read the bend. If `bend` fails, ask for more `turns`: with the two clips
  in line, 1 turn above bends to 7.4 mm at one end of the range, and `turns: 2` to 21.5 mm.
- `spacing` is the gap between the centrelines of neighbouring turns, along a radius. Below the
  cable's `d`, the cable lies on itself. It is **reported and is not a limit**, so read
  `over.spacing` yourself. Leave room: the true gap is usually a few percent less, and more round a small `inner`.
- Too little spacing needs a wider gap between `inner` and `outer`. At ±90°, radii 20 to 40 overlap a 4 mm
  cable (at most 3.3 mm, whatever the turns) and 20 to 60 leave 9 to 25 mm, by where the clips sit.
  At ±180°, radii 10 to 20 never leave more than about 0.7 mm.

## Reading the report

`report().runs.<run>` is plain JSON at this pose. Return it from a probe to read it in `measure`.

| Field | Meaning |
| --- | --- |
| `length` | the length to cut, mm, plus what goes into the connectors |
| `segments` | the run in order: `fixed` stretches and crossings, each with `kind`, `from`, `to`, `length`, `minBend` |
| `segments[i].over` | a crossing's worst over its whole `range`: `minBend` (`at` an angle for a loop), `twist`, `spacing` |
| `segments[i].inside` | `false` when `angle` is outside `range`: the `range` limit fails there |
| `segments[i].spare` | a loop's length less the distance between its clips now |
| `segments[i].flipAt` | the angle where a loop snaps through; `null` when it never does |
| `minBend` | the bend nearest its own limit now, not always the smallest in the run |
| `kink` | the point whose `dir` the cable meets worst, `{ at, angle }` |
| `limits` | `bend`, `kink`, `flip`, `twist`, `range`: `{ what, value, limit, unit, ok }`, each held to the cable's own numbers |

- **`minBend` is often a fixed corner.** A bend point is always rounded at exactly `minBend`, so the run,
  the CLI and the live drag readout can read `bend R12.0 (min 12.0)` at every pose, and pass. They
  show the segment nearest its own limit. For the bend that moves, read the crossings in `segments`.
- `bend`, `kink` and `twist` are judged at this pose. Only a sweep finds the worst. `flip` is judged over the whole `range` at any pose.
- `range` fails, by the degrees outside, at a pose past a crossing's `range`. The loop's length and
  its `flip` are worked out over `range` alone, so make it as wide as the control and the sweep.

## Checking the cable over the motion

Name each run in the part's `lines` block. The cable is then drawn, follows every drag, and is
read along each declared sweep. An entry reads the run of its own name, unless `line` names another.

```js
lines: {
  bus: { on: "wiring", clearance: 0.2, display: { color: 0xff7a1a } },
  boardAccess: { on: "wiring", line: "access:board", hidden: true },
},
probes: { bus: (k, p, d) => d.wiring.report().runs.bus },
verify: {
  sweeps: { elbow: { param: "elbow" } },
  expect: { _view: { lineLimits: 0, lineContacts: 0, lineDrift: "<=0.01", sweepContacts: 0 } },
},
```

- **`lineLimits: 0`**: no cable is past its bend, twist, kink or flip limit, and no joint past a `range`.
  Lint warns `line-unchecked-limits` without this gate, and `cable-unread` for a run that no entry reads.
- **`lineContacts: 0`**: no cable comes within its `clearance` of a piece. Make a saddle's hole wider than
  the cable plus twice the `clearance`, or list the saddle's piece in the line's `allow`, which leaves out the whole piece.
- **`lineDrift: "<=0.01"`**: the length never changes (see the wrong signs above).
- **Sweep every joint** the cable crosses (lint `line-unswept`). Give `views` to a line if another view, such as
  a print layout, moves the pieces apart.

The full reference is `docs/AUTHORING-PARTS.md`, "Lines". A failing gate has its entry in
`docs/ERROR-PATTERNS.md`: `line-limits`, `line-contacts`, `line-drift`.

## Connector access

A plug needs straight room to go on and come off. Give the port `access`, that length in mm
along `dir`, and `accessD`, the plug's diameter (default: the thickest cable on the port;
required when no run uses the port). The harness then has a straight line named `access:<port>`.
Read it with a `hidden` entry, as `boardAccess` does above: `lineContacts: 0` then fails when a
piece stands in the plug's way, and nothing is drawn.

Lint warns `connector-no-access` for a port with no `access`, or whose access line no `lines` entry reads.
Leave the warning for a connector nobody unplugs. One case is not detected: a solid that
**encloses** the whole access length reads as clear. Cut the socket and the plug's way out of the
piece, and look at it in a section view.

## Worked example: `src/parts/cable-arm.js`

One limb (waist, elbow, roll) and one cable. The path, from the board on the base to the wrist:

```js
path: [
  "board", "housing",
  wrap({ center: [0, 0, WRAP_Z], axis: [0, 0, 1], angle: p.waist, range: RANGE.waist, inner: HUB_R, outer: HOUSING_R }),
  "hub", "foot", "lower", "upper",
  serviceLoop({ frame: "arm.waist", center: [0, UPPER, 0], axis: [-1, 0, 0], angle: p.elbow, range: RANGE.elbow, bulge: [0, 0, 1] }),
  "fore",
  throughBore({ angle: p.roll, range: RANGE.roll }),
  "flange", "wrist",
],
```

- `derive` poses the limb and calls `harness(routing(p), arm)`. The pieces and the clips read the
  same constants, so each saddle is where its clip is.
- `foot` has no `dir`: the cable rises off the hub's tangent and turns up the arm there. The tangent and that
  corner are the hardest numbers in the part (`RISE`, `HUB`); copy them.
- The hinge is given in `arm.waist`, the frame of the clip `upper`. The elbow folds about -X, and the loop hangs
  behind it, on the outside of the fold.
- Each joint has a sweep, and `expect` holds the four gates shown above. No line has an `allow`, so the cable clears the saddles too.
- The pieces are built once and carried by the limb, so moving a joint rebuilds nothing.

The demo page is `cable-arm.html` (`npm run dev`, then open `/cable-arm.html`).

## Errors

Every helper throws a `SpecError` that starts with its name and the field. A throw in `derive`
fails the build. These are the ones you are likeliest to meet:

```text
harness: cables.signal.minBend: must be a positive number, got undefined
harness: clips.b.frame: unknown frame "fore" (pass the frames, or the posed limb, as harness's second argument)
harness: runs.bus.path[1]: "b" rides on frame "fore" and "a" on the part — put a crossing (serviceLoop, throughBore, wrap) between them
harness: runs.bus.path[2]: no port or clip is named "c"
harness: runs.bus.path[1]: "board" is a port, and a cable can only start or end at one; use a clip to hold it on its way
harness: runs.bus.path[1]: a 12 mm bend does not fit at clip "corner" (it needs 12 mm of straight on each side, and has 10)
harness: runs.bus.path[1]: clip "corner" has no dir, so it is a bend point and does not hold the cable; a crossing must start and end at a clip with a dir
harness: ports.spare.accessD: no run uses this port, so its access needs the plug's diameter here, mm
harness: runs.bus.path[1].frame: the hinge is given in frame "other", but "a" is in part coordinates and "b" in frame "fore" — give center, axis and bulge in one of those two, and name it as serviceLoop's frame
harness: runs.bus.path[1].bulge: "a" and "b" send the loop to the side away from bulge at every angle of its range — point each dir the way the cable travels, heading toward bulge at "a" and coming back from it at "b", or point bulge the other way
harness: runs.bus.path[1]: a 55 mm loop does not reach from "a" to "b" at 29.5° (it needs at least 62.1 mm)
harness: runs.bus.path[1]: the clips "a" and "b" meet at 209.9° — a loop needs room between its ends; move one of them
harness: runs.bus.path[1]: the two clips are 5 mm apart along the hinge axis — a service loop is flat; move one of them
harness: runs.bus.path[1]: the dir of "a" is 7.1° off the line from "a" to "b" — a cable through a bore runs straight along the twist axis; put both clips on it, their dirs along it
harness: runs.bus.path[1]: 1 turn between radius 20 and 40 cannot take up ±90° — use at least 2
harness: runs.bus.path[1]: the 304.149 mm wrap from "housing" to "hub" cannot take up 120° — it is as long as its range (±90°) needs
serviceLoop: range: must be [least, most] of the joint's angle, degrees, least first, got [90,0]
```

- "Could not be calculated" means that the reading failed at that one pose, not that the cable
  is bad. It is rare. Do what the message says.
- `cannot take up`, or `does not reach`, at a pose outside the `range` means that the control goes
  further than the `range` you gave.

## Limits

- **No gravity.** A loop takes the shape of least bending, as a stiff, light cable does. A long,
  soft cable sags.
- **Loops and wraps are flat.** A joint with two axes at one point needs two crossings, with a
  clip on a piece between them.
- **Nothing checks a cable against itself or another cable.** The report's `spacing` is the only sign, and only for a wrap.
- **A cable does not rest on a piece.** It passes through, and `lineContacts` says so. A drag does not stop at a cable.
- **Readings are sampled.** A sweep reads a cable at 33 even places and closes in on the bend nearest its limit. A rounded corner
  is always at its limit and can hide a tighter moment between two samples, by 2.3% at most in our
  tests: leave that much over `minBendMoving`. A contact between two samples can be missed too: leave a
  margin with `clearance`.
- **The harness builds nothing.** Model the saddles, sockets and strain relief yourself. The
  cable is drawn and checked, and is never in an export.
