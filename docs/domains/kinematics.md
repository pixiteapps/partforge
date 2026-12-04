# Kinematics: jointed limbs

Use this domain for any part with links that turn about joints: a robot finger, an arm,
a gripper jaw, a leg. You describe the chain of joints once, pose it with words that
cannot have the wrong sign, and place each solid link with one call. The domain is plain
maths. It builds no geometry, so you can use it in `derive`, in `views` poses and in
probes.

```js
import { limb } from "partforge/kinematics";
```

Import it from `partforge/kinematics`, never from `partforge/geometry` or `partforge`.
It is worker-safe, like `partforge/geometry`.

The worked example is **`src/parts/robot-finger.js`**: three printed links posed by one
limb, with an animation that never rebuilds a link. It is at the end of this guide.

## Why use it

When you chain link rotations by hand, these are the usual faults:

- the sign or order of the rotation steps is wrong, so a joint bends the wrong way;
- a child link turns about its rest pivot, not about the pivot where the parent put it,
  so the links come apart (the error pattern `limb-links-hand-chained` in
  `docs/ERROR-PATTERNS.md`);
- you calculate joint angles by hand for a target, and the fingers miss it.

`limb` removes these faults. Each joint has a range, a closing direction and an
optional coupling. A pose is a few numbers or a goal. The posed limb tells you what
it actually did, which includes clamps and misses.

## The three steps

1. **Structure.** `limb(name, def)` validates the joints once and returns a limb.
2. **Pose.** `limb.pose(opts, frames?)` returns a posed limb. You can call it as many
   times as necessary.
3. **Output.** The posed limb has `place(solid, joint, { from? })`, `world(joint)`,
   `frames`, `values` and `report`, and `flesh()` and `attach()` for a `k.implicit`
   body (see "Organic bodies"). It also carries `bones`, the plain-data joint frames at
   rest and posed that a subdivision cage's `skin` reads.

```js
const index = limb("index", {
  at: [-30, 96, 2],          // the base joint, in part coordinates (mm)
  toward: [0, 1, 0],         // the straight limb points along +Y
  bendToward: [0, 0, -1],    // a positive bend curls toward -Z
  joints: [                  // base first
    { name: "mcp", range: [-10, 90] },
    { name: "pip", range: [0, 110] },
    { name: "dip", range: [0, 80], follow: { joint: "pip", ratio: 0.75 } },
  ],
  lengths: [42, 25, 22],     // each joint to the next joint, then the last joint to the tip
  r: [9.5, 8.5, 7.4, 6.4],   // radius per joint, then the tip (used by grip and cage.skin)
});

index.joints;                 // ["index.mcp", "index.pip", "index.dip"]
index.tip;                    // "index.tip"

const posed = index.pose({ bend: { mcp: 50, pip: 60 } });
posed.values;                 // [50, 60, 45]  (dip follows pip: 0.75 × 60)
posed.report;                 // { bend: [50, 60, 45], clamped: [false, false, false], tip: [-30, 94.508, -62.964] }
posed.world("pip");           // { origin: [-30, 122.997, -30.174], x: [1, 0, 0], y: [0, -0.342, -0.94], z: [0, 0.94, -0.342] }
```

## Declaring a limb

`limb(name, def)`. `name` is a non-empty string. Each frame name starts with it:
`<name>.<joint>`, plus `<name>.tip`. Fields of `def`:

| field | meaning |
| --- | --- |
| `joints` | Required. A non-empty array, base first. An entry is a joint name, or `{ name, type?, axis?, length?, offset?, range?, cone?, follow?, toward?, bendToward? }`. A joint's own `toward` and `bendToward` need `points`. |
| `lengths` | One length per joint, in mm: from that joint to the next joint, and from the last joint to the tip. Alternatively, give each joint its own `length`. If you give both, they must agree. |
| `toward` | The direction the straight limb points. Required unless you use `rotate` or `points`. |
| `bendToward` | The side a positive bend curls toward. Required unless you use `rotate`. |
| `at` | The base joint's position, in the parent frame (or part coordinates). Default `[0, 0, 0]`. |
| `points` | Each joint's position, then the tip's, in place of `at`, `lengths` and joint offsets. See "A limb from joint points". |
| `parent` | The name of a frame the limb hangs from. Omit it for part coordinates. See "Limbs on a parent frame". |
| `r` | Radii, one per joint and then the tip (`joints.length + 1` entries). Only `grip`, `flesh`, `attach` and a subdivision cage's `skin` use them. |
| `mirror` | `"XY"`, `"XZ"` or `"YZ"`: reflects the limb. See "Mirroring". |
| `rotate` | The escape hatch: raw rotate steps for the base frame, in place of `toward`/`bendToward`. |

An unknown field is an error. This prevents a typo from being ignored.

### A limb from joint points

`points` places every joint at once: one `[x, y, z]` per joint, then the tip, in the
parent frame (or part coordinates). Each joint sits on its point at rest. It replaces
`at`, `lengths` and joint `offset`, so give none of them with it. It is the easy way to
fit a limb to a body you already have, such as a cage at rest.

Each joint's frame has its own aim. Its +Y is the first of these that is there:

1. the joint's own `toward`;
2. the limb's `toward`;
3. the direction to the next point;
4. the previous joint's +Y.

It bends toward its own `bendToward`, else the limb's. The limb's `bendToward` is
required. A joint entry may carry `toward` and `bendToward` only in a limb with `points`.

```js
const bentFinger = limb("bent", {
  points: [[0, 0, 0], [0, 40, -2], [0, 64, -6], [0, 84, -12]],
  bendToward: [0, 0, -1],
  joints: ["mcp", "pip", "dip"],
});
bentFinger.pose({}).world("pip").origin;      // [0, 40, -2]
bentFinger.pose({}).world("pip").y;           // [0, 0.986, -0.164]  along its own bone
bentFinger.pose({}).report.tip;               // [0, 84, -12]
bentFinger.pose({ bend: [0, 90, 0] }).report.tip;   // [0, 30, -46]
const levelFinger = limb("level", {
  points: [[0, 0, 0], [0, 40, -2], [0, 64, -6], [0, 84, -6]],
  toward: [0, 1, 0], bendToward: [0, 0, -1],
  joints: ["mcp", "pip", "dip"],
});
levelFinger.pose({}).frames["level.pip"];     // { parent: "level.mcp", at: [0, 40, -2] }
```

With no `toward`, each joint aims down its own bone and bends square to it. Give the
limb a `toward` when the joints are off one line but should all bend square to that
line, as a limb with offsets does: `levelFinger` is that limb, and its last bone runs
along `toward`. Give a joint its own `toward` when its bone has no length (two joints at
one point) or when it should turn about another line, such as a thumb's base turning
about the line up the hand.

- The last bone must lie along the last joint's aim, since the tip has no offset.
- The base joint needs a `toward` (its own or the limb's) when its bone has no length.
  A later joint with no length takes the previous joint's aim.
- `mirror` reflects the points and every `toward` and `bendToward`.
- `reach` needs a limb from points whose joints all have one aim, as a limb with a
  `toward` does. Pose any other with `goals`. `goals`, `grip`, `place`, `flesh` and
  handles work on any limb.

## Joints

- **`axis`**: the joint's hinge axis in its own frame. `"bend"` is the default (local
  X, the limb's bend axis). `"spread"` is local Z, `"twist"` is local Y, or you can
  give a non-zero `[x, y, z]` vector. A vector axis turns by the right-hand rule.
- **`range`**: `[min, max]` in degrees, with `min ≤ max`. The default is `[-10, 100]`.
  A value outside the range is clamped to it, and `report.clamped` shows the clamp.
- **`length`**: the segment from this joint to the next one, in mm, `≥ 0`. A length of
  0 puts two joints at one point.
- **`follow: { joint, ratio = 1, offset = 0 }`**: makes this joint a follower (a
  tendon coupling, URDF's mimic). Its value is `ratio × leader + offset`, where the
  leader's value has already been clamped. The follower then clamps to its own range.
  `joint` may name any other hinge of the same limb, earlier or later. A follower may
  follow another follower. It then takes that follower's final value, and applies its
  own ratio, offset and range to it. Every chain of followers must start at a driven
  joint. A loop, where `a` follows `b` and `b` follows `a`, is an error. A follower takes
  no pose value of its own, and a `bend` array skips it. On the joints `cup, mcp, pip`
  with `cup` following `mcp`, `bend: [50, 10]` sets `mcp` to 50 and `pip` to 10.
- **`offset: [x, y, z]`**: moves this joint off the straight line, in mm. The joint
  sits at the end of the previous segment (`[0, length, 0]` in the previous joint's
  frame) plus `offset`, in that same frame, so the offset turns with the previous
  joint. The base joint takes no offset: place it with the limb's `at`. See "Joints
  off the line".
- **`type`**: `"hinge"` (the default) or `"ball"`. See "Ball joints".
- The joint name `"tip"` is reserved for the end frame.

**A two-axis base** (a robot knuckle that swings sideways and also bends) is two joints
at one point. Make the first joint a zero-length `"spread"` joint:

```js
const arm = limb("arm", {
  toward: [0, 0, 1],
  bendToward: [1, 0, 0],
  joints: [
    { name: "yaw", axis: "spread", length: 0, range: [-45, 45] },
    { name: "shoulder", range: [-90, 90] },
    { name: "elbow", range: [0, 150] },
  ],
  lengths: [0, 80, 60],
});
arm.pose({ bend: { yaw: 30, shoulder: 20, elbow: 40 } }).report.tip;   // [79.323, 52.588, 91.085]
arm.pose({ curl: 0.5, bend: { yaw: 30 } }).report.bend;                // [30, 45, 75]
```

### Joints off the line: `offset`

Use `offset` when the hinges of one limb are not on one straight line. A printed
finger is the usual case: each pin sits at the height of its own link's radius, so each
hinge is a little lower than the one before it. Give each joint after the base the step
from where the previous segment ends:

```js
const knuckle = limb("knuckle", {
  at: [0, 0, 4.6], toward: [0, 1, 0], bendToward: [0, 0, -1],
  joints: ["mcp", { name: "pip", offset: [0, 0, -0.5] }, { name: "dip", offset: [0, 0, -0.5] }],
  lengths: [40, 25, 20],
});
knuckle.pose({}).frames["knuckle.pip"];          // { parent: "knuckle.mcp", at: [0, 40, -0.5] }
knuckle.pose({}).report.tip;                      // [0, 85, 3.6]
knuckle.pose({ bend: [90, 0, 0] }).world("pip").origin;   // [0, -0.5, -35.4]  the step turned with mcp
```

`reach` and `grip` solve through offsets. `reach` still needs its aiming joint at the
base, so the joints up to and including it take no offset.

A limb whose joints all have a place to be is easier to give as `points` ("A limb from
joint points"): each joint's position, with no step to work out.

### Ball joints

`type: "ball"` makes a joint that turns about any axis through its centre: a ball in a
socket. It has no `axis` and no `range`. It takes **`cone`**, the largest swing from
rest in degrees (`0 < cone ≤ 180`, default 180). It cannot follow a joint, and no joint
can follow it.

Pose a ball joint with an object in `bend`: `{ bend?, spread?, twist? }`, in degrees,
with absent keys 0. The segment swings ONCE, by `√(bend² + spread²)` degrees: `bend`
alone swings it as a hinge bend does (toward `bendToward`), and `spread` alone as a
`"spread"` joint does. Then `twist` rolls it about its own swung length. Thus the
order of the words cannot change the pose, and the swing is what the cone limits. A
swing past the cone scales `bend` and `spread` down together, and `report.clamped` is
true for the joint.

```js
const thumb = limb("thumb", {
  toward: [0, 1, 0], bendToward: [0, 0, -1],
  joints: [{ name: "ball", type: "ball", cone: 45 }, { name: "ip", range: [0, 90] }],
  lengths: [30, 20],
});
thumb.pose({ bend: { ball: { bend: 30 } } }).report.tip;     // [0, 43.301, -25]
thumb.pose({ bend: { ball: { spread: 30 } } }).report.tip;   // [-25, 43.301, 0]
thumb.pose({ bend: { ball: { bend: 40, spread: 30 } } }).report;
// { bend: [{ bend: 36, spread: 27, twist: 0 }, 0], clamped: [true, false], tip: [-21.213, 35.355, -28.284] }
thumb.pose({ curl: 1 }).report.bend;                          // [{ bend: 0, spread: 0, twist: 0 }, 90]
```

**A ball posed by rotate steps.** When you already have the orientation as a sequence
of turns (Euler angles, or rotations you chained by hand), give it as
`{ rotate: [{ axis, deg }, …] }` in place of `bend`/`spread`/`twist`. The steps are in
the joint's frame (+Y along the segment, −Z toward `bendToward`), each about the
CURRENT axes, the same form as a frame's `rotate`, so `euler(…)` from
`partforge/geometry` gives a valid list. The limb turns them into the one swing and
twist that end in the same orientation, and applies the cone to that swing, as for any
other ball value. The report shows the swing and twist:

```js
thumb.pose({ bend: { ball: { rotate: [{ axis: "x", deg: -30 }, { axis: "z", deg: 20 }, { axis: "y", deg: 15 }] } } }).report;
// { bend: [{ bend: 28.726, spread: 20.911, twist: 20.41 }, 0], clamped: [false, false], tip: [-17.101, 40.69, -23.492] }
```

Thus four zero-length hinges chained to make a ball (swing, yaw, roll, twist) become
one ball joint driven by the same angles. A swing of exactly 180° has no shortest turn,
and is read as a bend.

`curl` leaves a ball at rest unless you name it in an object `bend`. In an array
`bend`, a ball's entry is its object. `reach` and `grip` hold a ball at the value you
give and solve the hinges. The cone is round: for a limit on one side only, use hinge
joints.

## Words for orientation

- **`toward`**: a direction vector. The straight limb points along it.
- **`bendToward`**: a direction vector for the side a positive bend curls toward, like
  an IK pole vector. Only its component at right angles to `toward` is used. It must
  not be parallel to `toward`.
- **Frame convention.** Each segment lies along its joint frame's local **+Y**.
  Local **Z** is the component of **−bendToward** at right angles to `toward`, made
  unit length. Local **X** = Y × Z. A bend of θ is a rotation of −θ about local X.
  Thus a solid link is built with its joint at the origin, along +Y, with its bending
  side toward −Z.

The pose words:

| word | meaning and sign |
| --- | --- |
| `bend` | Degrees per driven joint (followers are skipped). Use an array in joint order, or an object keyed by joint name, such as `{ pip: 60 }`. A ball joint's value is an object (see "Ball joints"). A joint that the object leaves out stays at 0. A positive value bends toward `bendToward` and a negative value bends away (hyperextension), whichever way the limb points. For a joint whose `axis` is not `"bend"`, the value turns about that joint's axis. |
| `curl` | From 0 to 1. Each driven `"bend"`-axis joint moves from its straightest in-range value (the value nearest 0) toward its closing end (`range[1]`, or `range[0]` if the whole range is negative) by `curl`. For a range that contains 0, this is `curl × range[1]`. Followers follow. Joints on other axes stay at 0 unless you name them in an object `bend`. That is the only way to use `curl` and `bend` together. |
| `spread` | Swings the whole limb sideways at its base, in degrees. It is a rotation about the base frame's local Z, positive by the right-hand rule. |
| `twist` | Rolls the whole limb about its own length (local Y), in degrees, positive by the right-hand rule. |

A sign check, for a limb that points up and bends toward +X:

```js
const stalk = limb("s", { toward: [0, 0, 1], bendToward: [1, 0, 0], joints: ["a"], lengths: [10] });
stalk.pose({ bend: [30] }).report.tip;    // [5, 0, 8.66]       toward +X
stalk.pose({ bend: [-10] }).report.tip;   // [-1.736, 0, 9.848]  away from +X
stalk.pose({ spread: 30 }).report.tip;    // [0, 5, 8.66]       local Z is -X, so +spread swings toward +Y
```

**`rotate`** is an escape hatch for porting existing frame data: rotate steps for the
base frame, given as `{ axis, deg }` or an array of them, in the frame-step form. It
replaces `toward`/`bendToward`. With it, a pose cannot use `spread` or `twist`, and the
limb cannot be mirrored. Use `toward`/`bendToward` in new work.

## Posing by goal: `reach` and `grip`

Both goals solve joint values and then pose the limb exactly as `bend` does. Use one or
the other: a pose cannot have both.

### `reach: [x, y, z]`

`reach` puts the tip on a point in part coordinates.

- The first driven bend joint (the pitch) and the pose `spread` aim the limb at the
  point. The solved spread REPLACES any `spread` you gave the pose. If a driven
  `"spread"` joint comes before the pitch, that joint aims the limb instead, and the
  pose `spread` is kept as given. A limb declared with `rotate` cannot spread, so it
  cannot aim sideways: a target off its bend plane reports `out-of-range`.
- The other driven bend joints bend together until the distance from the pitch joint
  to the tip is correct. Each goes the same fraction of the way from its straightest
  in-range value to its closing end. The pitch-to-tip distance need not shrink steadily
  as the joints bend: a long chain can curl past its nearest point and open out again.
  So the solver first samples the distance at 48 even steps of that fraction. Then it
  uses a fixed 60-step bisection in the first step, from straight toward curled, whose
  ends bracket the target's distance. Couplings always hold.
- Joints on other axes keep the values you give in `bend`.
- Rules: the limb needs a driven bend joint, every segment before the pitch joint must
  have length 0, and no joint may follow the pitch joint or the aiming spread joint,
  directly or through another follower.
  The `robot-finger` limb (mcp, pip, dip following pip) meets all three rules.
- A limb from `points` must also have one aim for every joint: give the limb a `toward`,
  and give no joint its own `toward` or `bendToward` that turns it from the joint before.
  Its joints may sit off that line, as offsets do. Pose any other with
  `goals: [{ at: "tip", position }]`.

`report.reach` is `{ target, residual, status }`. `residual` is the distance from the
tip to the target, in mm. `status` is one of:

| status | meaning |
| --- | --- |
| `reached` | The tip is within 0.01 mm of the target. |
| `too-far` | The target is beyond the straight limb. The limb is straight and aimed at the target. |
| `too-close` | The target is nearer to the pitch joint than any of the 48 sampled bends puts the tip, or it is at the pitch joint. The limb takes the sampled bend that comes nearest and aims at the target. |
| `out-of-range` | The aim needs a joint outside its range (that joint is clamped: see `report.clamped`), or the tip is otherwise more than 0.01 mm off the target. |

`too-far` and `too-close` take priority over `out-of-range`. Every status other than
`reached` gives the nearest pose the limb can make, and the residual says by how much
it missed. Always read the status. A miss is never silent, but it is also never an
error.

```js
index.pose({ reach: [-30, 137, -64] }).report.reach;    // { target: [-30, 137, -64], residual: 0, status: "reached" }
index.pose({ reach: [-30, 300, 2] }).report.reach;      // { target: [-30, 300, 2], residual: 115, status: "too-far" }
index.pose({ reach: [-30, 160, -20] }).report;
// { bend: [-10, 56.287, 42.216], clamped: [true, false, false], tip: [-30, 155.213, -30.77],
//   reach: { target: [-30, 160, -20], residual: 11.786, status: "out-of-range" } }   (mcp stops at -10)
```

### `grip: { around, clearance = 0, r? }`

`grip` closes the limb on a shape until the limb touches it.

- **`around`** is the shape in part coordinates. It can be a plain shape node or a
  distance function.
  - **A shape node** is plain data, `{ kind, …fields }`: `sphere { r }`,
    `ellipsoid { r: [rx, ry, rz] }` (a scaled field, not an exact distance, so a
    `clearance` against an ellipsoid is approximate), `capsule { a?, b, r }` (`a` defaults to the origin;
    `r` is one radius or a taper `[r0, r1]`), `box { size, round? }`,
    `cylinder { r, h, round?, axis? }` (centred on `at`, along `axis`, default `"z"`),
    `torus { R, r, axis? }`, `tube { points, r }`, `halfspace { normal, offset? }`, and
    `union { children }` of these with no `k` (or `k: 0`). Each node can also have `at`
    (a translation) and `label`. The shapes are already in part coordinates, so a
    `frame` field is an error.
  - **A distance function** is `(x, y, z) => mm`: the signed distance to the surface,
    negative inside. It must be pure and return a finite number at every point. Use one
    for any shape beyond that list (a blended union, a warp, your own formula).
    `implicitDistance(node)` from `partforge/geometry` makes one from any `k.implicit`
    node (see "Organic bodies").
- **`r`** is the limb's radius per joint and then the tip. The default is the limb's
  own `r`. Without either, `grip` throws.
- **`clearance`** is the gap to leave between the limb and the surface, in mm. A
  negative value presses into the surface by that amount.
- **Contact.** The test samples each segment's axis. A point is in contact when the
  shape's distance there, minus the segment's radius (interpolated linearly from joint
  to joint), minus `clearance`, is ≤ 0.
- **Closing.** Grip starts from the pose's own `bend`/`curl` values, clamped into range.
  Then each driven bend joint closes in turn, **base joint first**, toward its closing
  end. Its followers move with it, and a follower that comes before it in the limb
  moves its own segment too. A joint stops at the first contact on any segment it
  moves (a scan, then a 40-step bisection, so it stops on the clear side). A joint that reaches its closing
  end with no contact stays there, with `touched: false`. Joints on other axes are not
  moved, and keep their `bend` values.
- **Scan steps.** Each joint's scan has from 48 to 1024 even steps. The count is set so
  that, from one step to the next, no point of the limb beyond the joint moves more than
  the smallest radius beyond the joint plus `clearance`, and never less than 0.25 mm. An
  earlier follower of the closing joint moves too, but the count reads only the points
  beyond the joint, so a point past that follower can move further in one step. A
  shape thinner than about the limb's radius can be stepped over only when a joint hits
  the 1024-step cap (a long limb, a wide range, or a thin limb).
- **Stop.** The closing stops early when the first contact that a joint finds is on
  the tip segment, or when a joint is already in contact at its start value. Closing more would only push past that
  contact. The joints after the stop are skipped: they keep their start values.

`report.grip` is `{ touching, gap, joints }`:

- `gap` is the minimum, over the whole final pose, of distance − radius − clearance, in
  mm. It is 0 at contact, positive when the limb is clear of the shape, and negative
  when the limb is in the shape.
- `touching` is true when `gap` is 0 or less (to within 1e-6 mm).
- `joints` has one entry `{ joint, bend, touched, skipped }` for each driven bend
  joint, in order.
  - `skipped` is true for a joint that the stop skipped. Grip did not close it, because
    the contact of an earlier joint already holds the limb. Its `bend` is still its
    start value, and its `touched` is always false.
  - For a joint that closed (`skipped: false`), `touched` is read from the final pose,
    because a later joint can swing an earlier contact away. The joint is `touched` if
    it made contact while it closed, and the segments it moves are still in contact.
    Those are the segments from that joint to the tip, and from an earlier follower of
    it when it has one.

```js
const rod = { kind: "cylinder", r: 8, h: 40, axis: "x", at: [-30, 130, -22] };
index.pose({ grip: { around: rod, clearance: 0.5 } }).report;
// { bend: [10.984, 30.317, 22.738], clamped: [false, false, false], tip: [-30, 165.643, -42.283],
//   grip: { touching: true, gap: 0, joints: [{ joint: "mcp", bend: 10.984, touched: true, skipped: false },
//                                            { joint: "pip", bend: 30.317, touched: true, skipped: false }] } }

// The same rod as a distance function gives the same pose:
const rodDistance = (x, y, z) => Math.sqrt((y - 130) ** 2 + (z + 22) ** 2) - 8;
index.pose({ grip: { around: rodDistance, clearance: 0.5 } }).report.grip.joints[1].bend;   // 30.317

// A rod out of reach: every joint closes fully and nothing touches.
index.pose({ grip: { around: { ...rod, at: [-30, 130, -200] } } }).report.grip;
// { touching: false, gap: 147.073, joints: [{ joint: "mcp", bend: 90, touched: false, skipped: false },
//                                          { joint: "pip", bend: 110, touched: false, skipped: false }] }
```

A `grip` in `derive` runs once each time a param changes, in a few milliseconds. A
`reach` takes less than a millisecond.

## Limbs on a parent frame

Give `parent: "<frame>"` when the limb hangs from another frame, for example a palm.
`at`, `toward` and `bendToward` are then in that frame. Pass the frames declared so far
as `pose`'s second argument: `{ name: { parent?, at, rotate? } }`. A solid part with no
other frames can pass plain ones, such as `{ palm: { at: [0, 0, 10] } }`. A limb on
another limb uses that limb's `posed.frames`.

Without the frames, a parented limb can still be posed with `bend`, `curl`, `spread` and
`twist`. But `report.tip` is then absent, and `reach`, `grip`, `place` and `world` throw
an error that tells you to pass the frames:

```js
const finger = limb("index", {
  parent: "palm", at: [-30, 96, 2], toward: [0, 1, 0], bendToward: [0, 0, -1],
  joints: ["mcp", "pip"], lengths: [42, 25],
});
finger.pose({ curl: 0.5 }).report;                                    // { bend: [50, 50], clamped: [false, false] }  (no tip)
finger.pose({ curl: 0.5 }, { palm: { at: [0, 0, 10] } }).report.tip;  // [-30, 118.656, -44.794]
```

**A posed limb can stand in for its frames.** Pass the parent's posed limb itself, not
its `frames`: it brings every frame of its chain, its own parent's included. Pass an
array to combine fixed frames and posed limbs (later entries win). A limb on a
fingertip on a finger on a palm:

```js
const palmFrames = { palm: { at: [0, 0, 10] } };
const pointer = limb("pointer", { parent: "palm", at: [-30, 96, 2], toward: [0, 1, 0], bendToward: [0, 0, -1], joints: ["mcp", "pip"], lengths: [42, 25] });
const nail = limb("nail", { parent: "pointer.tip", at: [0, 0, -2], toward: [0, 1, 0], bendToward: [0, 0, -1], joints: ["tilt"], lengths: [6] });
const pointerPosed = pointer.pose({ curl: 0.5 }, palmFrames);
nail.pose({ bend: [20] }, pointerPosed).report.tip;                         // [-30, 113.686, -49.643]
nail.pose({ bend: [20] }, { ...palmFrames, ...pointerPosed.frames }).report.tip;   // [-30, 113.686, -49.643]
```

Passing the posed limb also lets `place(…, { from: "rest" })` see the whole chain at
rest. Merged `frames` objects are fixed frames, so they have no rest pose of their own.

`posed.frames` is one plain frame per joint (`index.mcp`, …) plus `index.tip`. Each
frame is `{ parent?, at, rotate? }`. The base frame has a `parent` only when the limb
has one. These are the same frames that `place` and `world` use, and they go straight
into a `k.implicit` spec (see "Organic bodies").

### Turning a whole posed body

To turn or swing a whole posed body (a hand that swivels, an arm on a turntable), make
the turn a joint of the ROOT limb, not a transform in a view's placement. Handles read
the posed limbs from `derive`; a turn added only in the placement turns the meshes and
leaves every dot where it was (lint: `handle-view-motion`).

Put a zero-length joint first, at the turn's centre, and give the next joint an `offset`
to where the body used to start. Every limb on `"<root>.tip"` then carries the turn:

```js
derive: (p) => {
  const palm = limb("palm", {
    at: [0, 0, 0], toward: [0, 1, 0], bendToward: [0, 0, -1],
    joints: [
      { name: "swivel", axis: [0, 0, 1], length: 0, range: [-90, 90] },  // the whole-body turn
      { name: "stand", axis: [0, 1, 0], offset: PIVOT, range: [-180, 180] },
    ],
    lengths: [0, 0],
  }).pose({ bend: { swivel: p.swivel, stand: p.stand } });
  // INDEX is a limb declared with parent: "palm.tip"
  return { palm, index: INDEX.pose({ curl: p.indexCurl }, palm) };
},
```

The placements stay `d.index.place(s, "mcp", { from: "rest" })`: no extra `rotate` or
`rotateAbout` on top.

## Mirroring

`mirror: "YZ"` (or `"XZ"`, `"XY"`) reflects the limb's inputs (`at`, `toward` and
`bendToward`) across that plane of the parent frame. The frames are built right-handed
from the reflected inputs. Thus every frame is still a rigid transform, and `place`
never mirrors a solid. `spread` and `twist` are flipped internally, so the same pose
numbers pose both sides symmetrically. A left arm is the right arm's definition plus
`mirror: "YZ"`:

```js
const right = { at: [30, 0, 0], toward: [1, 0, 0], bendToward: [0, 0, -1], joints: ["shoulder", "elbow"], lengths: [100, 80] };
limb("armR", right).pose({ bend: [20, 40], spread: 10 }).report.tip;                     // [161.934, 23.264, -103.484]
limb("armL", { ...right, mirror: "YZ" }).pose({ bend: [20, 40], spread: 10 }).report.tip; // [-161.934, 23.264, -103.484]
```

**Targets are never reflected.** A `reach` point or a `grip` shape is a position in
part coordinates. For a mirrored target, pass the mirrored point or shape yourself.
`mirror` needs `toward`/`bendToward`, and cannot be used with `rotate`. If a link is not
symmetric, build the left-hand version mirrored in `build`. The limb only places the
links.

## Solid parts: placing links

`posed.place(solid, joint, { from })` moves a link into its posed place in part
coordinates, through every joint above it. First decide where you build the link,
because `from` must say so:

| You build the link… | Pass | `place` moves it by |
| --- | --- | --- |
| **where it prints**: in part coordinates, with the whole limb at rest. This is how a print-in-place part is built. | `{ from: "rest" }` | that joint's motion from rest to the pose |
| at its joint: **its own joint at the origin, running along +Y, with its bending side toward −Z** | nothing (`from: "joint"` is the default) | that joint's whole frame |

**Built where it prints: `from: "rest"`.** Rest is every joint at 0, even when a range
excludes 0. (A subdivision cage's `skin` reads rest differently: as `pose({})` gives it,
each joint at the value in its range nearest 0.) Do not move such a link into its joint frame by hand: the links then need
no second statement of where each joint is. The limb's `at`, `toward`, lengths and
offsets must describe the joints where the links print. For a limb on a parent limb,
pass the parent's posed limb to `pose` (not its `frames`), so that rest is the whole
chain at rest. A parent given as plain frames is the same at rest as posed.

```js
derive: (p) => ({
  finger: limb("finger", {
    at: [x, y, r1], toward: heading, bendToward: [0, 0, -1],    // the base pin, where it prints
    joints: ["mcp", { name: "pip", offset: [0, 0, r2 - r1] }, { name: "dip", offset: [0, 0, r3 - r2] }],
    lengths: [l1, l2, l3],
  }).pose({ curl: p.curl }),
}),
parts: {
  middle: {
    build: (k, p, d) => middleLink(k, d),                        // built in part coordinates, where it prints
    views: { print: true, assembly: (s, p, d) => d.finger.place(s, "pip", { from: "rest" }) },
  },
},
```

**Built at its joint.** The worked example, `robot-finger.js`, builds its links this
way and lays them out for printing in its own `print` view.

- `joint` is a joint name (`"pip"`), a frame name (`"finger.pip"`) or `"tip"`. The
  default is the base joint.
- `place` makes at most one `rotate(deg, [0, 0, 0], axis)` call (none when the frame
  is not turned) and then one `translate` call. These are calls that a `views` pose may make, so the probe can read
  the pose. `place` also works on any object with those two methods.
- **Check the joints without renders.** `world(joint)` gives that frame in part
  coordinates as `{ origin, x, y, z }` (the unit axes), with values rounded to 0.001.
  A probe can return `posed.joints.map((j) => posed.world(j))` (the joint frames, from
  the base) to show that every hinge is where the links' pins are, and that each `x`
  axis (the bend axis) points the way you expect. A wrong sign then shows as a number,
  not as a link that looks slightly off in a render. Use `world` also to anchor other
  features to a joint.

**The fast-path rule.** Pose the limb in `derive`, and read the limb's pose params
(`curl`, `bend` values, a grip toggle) ONLY in `derive` and in `views` poses. Never read
them in `build`. The links then do not change shape when the pose changes. An animation
that drives one param (`p.curl` from 0 to 1) then moves every link at frame rate and
rebuilds nothing. Lint's `animation-track-rebuilds` note stays silent. Params that
change the structure (link lengths) can be read anywhere, because a change to them
rebuilds the links anyway.

```js
derive: (p) => ({
  finger: limb("finger", { /* … */ lengths: [p.proximal, p.middle, p.distal] }).pose({ curl: p.curl }),
}),
parts: {
  middle: {
    build: (k, p) => link(k, p.middle, true),                 // at the origin, along +Y; never reads curl
    views: { assembly: (s, p, d) => d.finger.place(s, "pip") },
  },
},
```

## Organic bodies

For a body built with `k.implicit` (a hand, a paw, a creature's leg), the limb writes the
spec's frames, flesh and joins for you. It still builds no geometry: `frames`, `flesh()`
and `attach()` are plain data that you put in the spec, and `k.implicit` validates and
meshes it. See `docs/domains/organic.md` for the `k.implicit` grammar.

- **`posed.frames`** are in `k.implicit`'s own frame shape. Put them in the spec's
  `frames` with the parent frame they hang from: `{ ...handFrames, ...posed.frames }`.
  A node with `frame: "index.pip"` then sits in that joint's frame (its joint at the
  origin, along +Y). `k.implicitFrames(spec).report()` reports each of these frames with
  the same numbers that `posed.world(joint)` gives.
- **`posed.flesh({ r?, blend?, label? })`** is a `union` with `k: blend` of one tapered
  capsule per segment. Each capsule is in its joint's frame, runs from the joint to the
  next joint (or the tip), tapers from that joint's radius to the next one, and is
  labelled with the joint's frame name. A zero-length segment gets no capsule. `r`
  defaults to the limb's own `r`, and `label` to the limb's name. Without an `r`, or on a
  limb whose segments all have zero length, it throws. `blend` is the union's blend
  width in mm; when you leave it out the union is sharp (a hard union, and no `k` key is
  written). Each radius must be a number > 0, `blend` a number ≥ 0, and `label` a
  non-empty string; anything else throws with the limb's name.
- **`posed.attach(label, { k, radius?, band?, r?, a? })`** is a contact `attach` entry
  that joins the flesh (labelled `a`, default the limb's name) to the piece labelled
  `label`, near the base joint. `k` is required: the blend width in mm where the limb
  joins `label`, a finite number that is 0 or more. `radius` defaults to a third of the
  first segment that is not zero-length. `band` defaults to 3 mm × `r[0]` / 9.5, from `r` or the limb's own
  `r`. Without either `band` or an `r`, or on a limb whose segments all have zero length,
  it throws. `radius` and `band` (given or defaulted) must be numbers > 0, and `label` and
  `a` must be non-empty strings that differ, since an entry cannot join a piece to itself.

```js
const handFrames = { palm: { at: [0, 0, 0] } };
const onPalm = limb("index", {
  parent: "palm", at: [-30, 96, 2], toward: [0, 1, 0], bendToward: [0, 0, -1],
  joints: ["mcp", "pip", "dip"], lengths: [42, 25, 22], r: [9.5, 8.5, 7.4, 6.4],
});
const curled = onPalm.pose({ curl: 0.4 }, handFrames);
curled.flesh({ blend: 3 });
// { kind: "union", k: 3, label: "index", children: [
//   { kind: "capsule", frame: "index.mcp", b: [0, 42, 0], r: [9.5, 8.5], label: "index.mcp" },
//   { kind: "capsule", frame: "index.pip", b: [0, 25, 0], r: [8.5, 7.4], label: "index.pip" },
//   { kind: "capsule", frame: "index.dip", b: [0, 22, 0], r: [7.4, 6.4], label: "index.dip" } ] }
curled.attach("palm", { k: 8 });   // { a: "index", b: "palm", near: "index.mcp", radius: 14, band: 3, k: 8 }

// In build, with the posed limb from derive: a palm and a finger, joined by a contact.
const hand = k.implicit({
  frames: { ...handFrames, ...curled.frames },
  root: {
    kind: "contact", gap: 0, attach: [curled.attach("palm", { k: 8 })],
    children: [
      { kind: "box", frame: "palm", size: [80, 100, 26], round: 8, label: "palm" },
      curled.flesh({ blend: 3 }),
    ],
  },
});
```

Pose the limb in `derive`, as for solid links. But a `k.implicit` body is one solid, not
a set of placed links, so a pose change rebuilds it: there is no fast path for its pose.
A slider drag or a handle drag in Pose mode bends the last exact mesh until the rebuild
lands (`docs/domains/organic.md`, "Dragging a pose"). Handles work as on solid links: the
organic reference hand, `src/parts/organic-hand.js`, poses each digit with a limb whose
`rotate` holds the finger's spread, and gives each digit an angles-mode handle on its
knuckle, curl and spread.

**A subdivision cage.** A `k.subdiv` body has no frames, but a limb can still pose it:
build the cage straight, in the limb's rest pose, and call `cage.skin(posed)` (or a list
of posed limbs) last in the cage code. Each point of the cage follows the limbs near it.
The limb needs `r`, which decides which points follow it. Give each limb one angles-mode
handle, and make its tip the centre of the cage's last cap, so the handle sits on the
cage's tip. The rules are in `docs/domains/organic.md`, "Posing a cage with limbs:
`skin`" and "Drag handles on a cage", and the reference part is `src/parts/cage-hand.js`. A handle drag follows the
pointer: the viewer re-poses the cage body from the moved cage with no build, stops at the
last pose in which the body does not pass through itself, and builds exactly after a
pause or on release.

**Gripping an organic shape.** `grip.around` takes the plain shapes listed under "grip".
For any other `k.implicit` node (a blended union, a warp, a `round`), pass
`implicitDistance(node)` from `partforge/geometry`. It is the implicit engine's own
distance function for that node, in part coordinates, so the node must not name a
`frame`:

```js
import { implicitDistance } from "partforge/geometry";

const handle = { kind: "union", k: 4, children: [rod, { kind: "sphere", r: 12, at: [-30, 130, -22] }] };
index.pose({ grip: { around: implicitDistance(handle) } }).report.grip;
// { touching: true, gap: 0, joints: [{ joint: "mcp", bend: 5.506, touched: true, skipped: false },
//                                    { joint: "pip", bend: 35.421, touched: true, skipped: false }] }
```

## Posing by goals: `goals` and `pins`

`reach` and `grip` fit a finger. For an arm, a leg or a hand with a held tool, use
`goals`. A goal says where a point on the limb must be, and optionally which way it
must point. The solver finds the joint values. It uses damped least squares on all the
free joints at once, so it can move a whole chain, not only the pitch joint.

`goals`, `reach` and `grip` are mutually exclusive: a pose takes only one of them.
`bend`, `curl`, `spread` and `twist` still give the joint values the solver starts from.

```js
index.pose({ goals: [{ at: "tip", position: [-30, 137, -64] }] }).report.goals;
// [{ at: "tip", residual: 0, status: "reached" }]
```

A goal is `{ at, position?, aim?, up?, weight? }`:

| field | meaning |
| --- | --- |
| `at` | A joint name, the name of its frame, or `"tip"`. |
| `position` | `[x, y, z]` in part coordinates, in mm. |
| `aim` | A direction. The frame's +Y axis (the way the link points) must turn toward it. |
| `up` | A second direction that fixes the roll about `aim`. With an `aim`, it is made square to `aim`, and it must not be parallel to it. It is matched to the frame's +Z side, the back of the bend (opposite the side a positive bend closes toward). |
| `weight` | How much the goal counts against other goals. The default is 1. |

- A goal needs at least one of `position`, `aim` and `up`.
- A goal at a joint moves only the joints above that joint.
- The solve starts from the joint values you give with `bend` or `curl`, so the same
  parameters always give the same pose. It never starts from the last result.
- Every joint stays inside its range. A ball joint stays inside its cone.
- `couple`ings hold. A follower moves with its leader.
- `goals: []` is legal and poses like `bend` does.
- A limb with a `parent` needs the parent frames, as `reach` does.

### Pins

`pins` is a list of joint names. A pinned joint keeps the value the pose gives it
(from `bend`) and the solver does not move it. Use it to hold the shoulder while the
rest of the arm reaches. A pin on a follower does nothing. A pinned leader holds its
followers.

```js
index.pose({ goals: [{ at: "tip", position: [-30, 137, -64] }], pins: ["mcp"], bend: { mcp: 20 } }).report.bend;
// [20, 50.034, 37.526]
```

`pins` needs `goals`. In the example the pinned mcp stays at 20, and the other joints
do what they can.

### The status of each goal

`report.goals` has one entry per goal: `{ at, residual, aimResidual?, status }`.
`residual` is the position miss in mm. `aimResidual` is the larger of the aim miss and
the up miss, in degrees. It is there only when the goal has an `aim` or an `up`. An
aim-only goal has `residual: 0`. Numbers are rounded to 0.001.

| status | meaning |
| --- | --- |
| `reached` | The position is within 0.01 mm, and the aim and the up are within 0.1 degrees. |
| `too-far` | The position is farther from the first moving joint than the segments can reach. The limb stretches toward it. |
| `conflict` | There are two or more goals, and this goal would be met better if it were the only one. |
| `out-of-range` | None of the above. A joint limit or a cone stops the goal, or the aim cannot be met. |

The order of the tests is `reached`, `too-far`, `conflict`, `out-of-range`.

- **`too-far` is judged on the straight-line sum of the segment lengths.** It ignores
  joint limits. A limb whose limit stops it short of full stretch (the arm's elbow stops
  10 degrees short of straight) cannot reach the last few mm below that sum. A target in
  that band reads `out-of-range`, not `too-far`.

- **`conflict` is judged for each goal.** The solver solves the goal alone, from the
  same start. If that gives a smaller error than the combined solve, by more than
  0.01, this goal reads `conflict`. Two goals 400 mm apart on a 230 mm arm both read
  `conflict`. One goal can read `conflict` while the other reads `reached`.
- **A miss is never an error.** The limb takes the nearest pose it can reach, and the
  residual says by how much it missed. Always read the status.
- **`report.clamped` means something different under goals.** `reach` clamps a joint to
  its range and says so. The goal solver keeps every joint inside its range by itself.
  So a solved joint that rests on its limit reads `false`. `clamped` is `true` only for
  a value the solver was not free to choose: a pinned value outside its range, a
  follower pushed past its own range, or a ball joint whose swing is past its cone.
  To see that a goal was limited by a joint, read `status`, not `clamped`.
- **Re-targeting from read-back values.** `world()` and `tip` are rounded to 0.001. If
  you feed a rounded pose back in as `position` and `aim` and `up` together, the goal
  can read `out-of-range`. The aim error is weighted 100 times, against a position
  tolerance of only 0.01 mm, so the rounding in the aim is enough to miss. Give `position`
  only, or `aim` only, when you set a new goal from values you read back.

## `aimFromAngles`

A goal with an `aim` needs a direction vector. People think in pitch and yaw.
`aimFromAngles` converts them, and a part and the viewer's rotate rings use the same
function, so they always agree.

```js
import { aimFromAngles } from "partforge/kinematics";
```

`aimFromAngles({ toward, pitch = 0, yaw = 0, roll })` returns `{ aim }`, or `{ aim, up }`
when you give `roll`.

- **Zero is `toward`.** With `pitch` 0, `yaw` 0 and no roll, `aim` is `toward`.
- **Yaw first, then pitch.** Yaw turns the aim about part +Z. Pitch then lifts it toward
  the up side. A positive pitch raises the aim. Angles are in degrees.
- **`roll` turns `up` about `aim`.** The `up` before the roll is part +Z, made square to
  `aim`. When `toward` is vertical, it is +Y.
- A vertical `toward` makes yaw and roll the same turn at zero pitch. Use a horizontal
  `toward`, as the arm does.

```js
aimFromAngles({ toward: [0, 1, 0] }).aim;                              // [0, 1, 0]
aimFromAngles({ toward: [0, 1, 0], yaw: 90 }).aim.map(Math.round);     // [-1, 0, 0]
aimFromAngles({ toward: [0, 1, 0], pitch: 90, roll: 0 }).up.map(Math.round);   // [0, -1, 0]
```

Spread the result into a goal: `{ at: "tip", position, ...aimFromAngles({ … }) }`.

**Roll 0 is the natural roll.** A goal's `up` is matched to the frame's +Z side, the
back of the bend. That is the `up` that `aimFromAngles` gives at roll 0, so
`src/parts/robot-arm.js` passes `roll: p.toolRoll` unchanged, and a `toolRoll` of 0 is
the natural gripper roll with the wrist near 0.

## Handles and Pose mode

Handles are a general part feature: the declaration (`on` / `point`, `params`, `drag`),
the four geometric drags, `wrap: true`, motion and shape, when a handle shows, pins, lint
and the `inspect` entry are in `docs/AUTHORING-PARTS.md`, "Handles". Read that first.
This section covers what is particular to a posed limb: the `"goal"` and `"angles"`
drags, their aim gizmos and joint rings, and how pins act on a limb.

Give each finger, leg or chain ONE `"angles"` handle (or one `"goal"` handle for an
arm's tool point), not a `rotary` handle per joint. With it every joint and the tip are
draggable, the solve moves the chain's joints together, joint rings show limit arcs, and
one readout at the bottom of the stage shows the values the drag moves. Per-joint `rotary` / `axis` handles on a limb are for a lone
hinge with no chain to solve (lint: `handle-limb-per-joint`). See `src/parts/hand.js`
and `src/parts/robot-arm.js`.

Handles let a person pose the part with the mouse. A handle on a limb is a draggable
point on a posed limb. A part declares them in a top-level `handles` object, in the
same form as every other handle: `on` names the limb, and `drag` says how it moves
(`"goal"` or `"angles"`). Lint checks every name (`handle-unknown-source`,
`handle-unknown-param`, `handle-param-count`, `handle-aim-toward`,
`handle-unknown-joint`, `handle-bad-drag`, `handle-unknown-view`).

```js
handles: {
  tool:  { on: "arm", at: "tip", drag: "goal",
           params: { position: ["toolX", "toolY", "toolZ"], aim: ["toolPitch", "toolYaw", "toolRoll"] },
           toward: [1, 0, 0],
           seed: ["base", "shoulder", "elbow", "wristPitch", "wristYaw", "wristRoll"] },
  index: { on: "index", drag: "angles", params: ["indexKnuckle", "indexCurl", "indexSpread", "wristPitch"],
           lock: "indexLock",
           joints: { spread: "indexSpread", mcp: "indexKnuckle", "palm.wristPitch": "wristPitch" } },
},
```

`on` is a key of the object `derive` returns, and for `"goal"` and `"angles"` its value
is a posed limb. A limb handle always sets `drag`: lint refuses one without it
(`handle-bad-drag`) rather than guess. Every parameter a handle names must be a numeric
key of `defaults` (a `lock`'s default may also be a boolean).

A limb handle shows only in the views that draw its limb: a view whose sub-parts read
`d.<on>` (most often `d.finger.place(s, joint)`). A print kit that lays the pieces flat
by fixed offsets does not, so the handle stays out of it. To say it outright, give the
handle `views: ["assembly"]` (keys of `views`; lint: `handle-unknown-view`). The authoring
guide's "When a handle shows" has the whole rule.

The key must be the one the placements read. If `on: "indexLimb"` names a limb the
placements read as `d.poses.index`, no view reads `indexLimb`, so this test cannot tell the
views apart: the handle also shows in unposed views, floating at the posed position (lint:
`handle-source-unread`). Keep one name for each limb, or declare `views`.

A posed limb is also a point source: its `handleInfo()` gives its joints and `tip` as
points, each hinge's axis, and the bone chain. So the geometric drags of any handle
(`"point"`, `"axis"`, `"plane"`, `"rotary"`) work on a limb point too, for example
`{ on: "arm", at: "tip", drag: "axis", direction: [0, 0, 1], params: ["lift"] }`. They
write `params` through `derive` like on any source, with no goal or angles behaviour.

To turn one joint with a rotary handle, put the handle at `"<joint>.child"`. That point is
the next joint's origin, or the tip for the last joint, so it sits on the bone the joint
turns. The `"pip"` prefix of `at` picks `axes.pip`, so the handle turns about that joint:
`{ on: "index", at: "pip.child", drag: "rotary", params: ["indexCurl"] }`. At `"pip"`
itself the dot is on its own axis and does not move when the joint turns, and lint warns
(`handle-inert`).

### `drag: "goal"`

Dragging the handle writes the goal parameters: `position` (three parameters) and,
if declared, `aim` (two parameters for pitch and yaw, three for pitch, yaw and roll, all
in degrees, in the `aimFromAngles` convention).
The part solves in `derive` with `goals`. The goal holds when other parameters change,
for example when the upper arm gets longer.

- **`seed`** lists the joint-angle parameters that `derive` passes to `pose({ bend })`.
  During a drag, the viewer writes the goal, reads the solved joint values, and writes
  them into the seed parameters on the same frame. So `derive` stays a pure function of
  the parameters, and each frame starts where the last frame ended. This is what stops
  the arm from flipping between two solutions. An agent sets only the goal parameters.
  The solve then starts from the saved seed, which gives the same pose every time.
  Keep the seed parameters in a collapsed section. They are saved with the goal.
- Only the `at` point can be grabbed. With `aim`, the handle gets an aim gizmo: a centre
  ball on the `at` point and one rotate ring for each aim parameter (pitch red, yaw
  blue, roll green; a roll ring only when `aim` lists three). It is the cutaway
  control's widget, so it acts the same way. See "Pose mode".
- **`toward`** is required with `aim`: the direction zero pitch and yaw point, the same
  `toward` the part passes `aimFromAngles` (share one constant, as the arm does). The
  rings turn about axes built from it and the aim parameters' values, never from the
  posed limb, so they stay right at pitch ±90 and on a goal at a joint.
- At pitch ±90 the yaw and roll rings turn about the same axis. That is gimbal lock, and
  it is in the angles themselves, not the viewer.
- **Joint rings.** Each joint `seed` names gets a rotate ring (see "Joint rings" under
  "Pose mode"). Turning it turns that joint alone, and the viewer then writes the goal
  where the turned pose puts the `at` point: its position, and with `aim` its pitch, yaw
  and roll, read back through the `aimFromAngles` convention from the handle's `toward`.
  The seed already holds the turned angles, so the next solve starts at its answer and
  the limb stays put. Where the angles are not unique, the viewer picks the pitch inside
  the pitch parameter's range nearest its current value, and with the aim straight up or
  down it keeps the current yaw and puts the rest of the turn in the roll.
- **Pins on a goal drag.** With a pin on the goal's own limb (click the elbow, say), a
  drag of the `at` point no longer writes the goal straight through, because `derive`'s
  goal solve would pull the limb to it and ignore the pin. The viewer solves the seed
  joints itself instead (forward kinematics), so the `at` point goes as near the cursor
  as it can while each pinned point holds still. It then writes the seed and the goal as a
  joint ring does: the goal where the solved pose puts the `at` point, aim included. The
  next solve starts at its answer and lands on the same pose. With pins, the aim follows
  the pose, since a pinned arm has too few joints left to hold both the point and the aim.
  An aim ring drag with a pin holds the pins too: it pulls the aim toward the ring's angle
  while the `at` point keeps where the drag began, and a pin can stop the aim short. A
  goal the schema would clip stops the pose short, as a joint ring does. A pin on another
  limb is not held by a goal drag. Without a pin on its limb, a goal drag works as before.

### `drag: "angles"`

Dragging solves for the listed parameters directly and writes them. The parameters can
be anything the pose reads: a joint angle, a `curl`, a `spread`, a parent limb's wrist
angle. Use it for fingers and legs. Every joint of the limb, and its tip, can be
grabbed, and the grabbed point follows the cursor. A joint below the grabbed point moves
however the listed parameters move it: a `curl` curls the whole finger.

A drag can only move the grabbed point where some value of the listed parameters puts
it. One `curl` that bends every joint of a finger gives its tip a single arc to move
along, so a pull off that arc stops at the nearest point of it, still bent. Give the
base joint its own parameter (the hand's `<f>Knuckle`, beside a `<f>Curl` for the outer
joints) and a tip pulled straight out straightens the finger.

- **`lock`** names a parameter. While it is true, the handle's parameters are frozen in a
  drag of any handle. This includes a parameter that two handles share, such as the
  wrist: a locked finger holds the wrist still.
- Presets still write a locked value. Set presets in the panel. A lock only stops a drag.
- **`joints`** gives joints a rotate ring (see "Joint rings" under "Pose mode"). Each key
  is a joint of the handle's limb (`"spread"`) or `"<limb>.<joint>"` for a joint of
  another posed limb, such as a parent palm (`"palm.wristPitch"`; `<limb>` is a key of
  `derive`'s result). Each value names the parameter that drives that joint directly, in
  degrees:
  - a parameter name, when the joint's value is the parameter;
  - `{ param, scale }`, when the joint turns `scale` × the parameter (the hand's ring and
    pinky spreads are `scale: -1`);
  - `{ bend?, spread?, twist? }` for a ball joint, one parameter for each ring.

  Leave out a joint whose parameter drives more than one joint, such as a `curl`: a ring
  would turn the whole finger. Lint checks every key (`handle-unknown-joint`) and every
  parameter (`handle-unknown-param`). A parameter that a locked handle drives (one it
  lists in `params` or `joints`) gets no ring.

### Pose mode

Posing has no button. In a part that declares `handles`, posing is always on in the
normal click mode. It stops while measure, sketch or cutaway is on, and it starts again
when they are all off.

- **At rest, no handles show.** Only the pin badges show, one at each pinned point.
- **Hover near a limb to show its handles.** When the pointer is 32 CSS px or less from a
  limb's bones on screen, that limb's skeleton, joint dots and tip dot appear. If two
  limbs are near, the nearest one shows. Move away and they go.
- **Hover a dot** to highlight it. The cursor changes to a grab hand, and the model's
  hover label does not show.
- **Drag a dot, a joint or an aim ring** to pose the limb. Orbit gives way to the grab.
  A dragged point (a dot, a joint, the aim ball) moves on a plane fixed when the drag
  starts. The plane holds the line from the limb's base joint to the point and faces you
  as squarely as it can. So moving the pointer along the limb's line on screen pulls the
  point along the limb, out or in, even when you look nearly down the limb. When the limb
  points within about 18° of your line of sight, the plane faces you instead.
  A point that can only move in one plane drags on that plane instead: every joint the
  drag moves above it is a hinge, all of them turn about one axis, and nothing above the
  limb moves that axis (a finger's knuckles). The pointer's hit on that plane is a point
  the limb can reach, so the point follows the pointer. When you see that plane within
  about 12° of edge-on, the drag uses the limb-line plane above.
- **The aim gizmo.** A goal handle with `aim` shows a ball and rotate rings at its `at`
  point instead of a dot. They show when you hover the point, and they stay while the
  pointer is inside the rings and while you drag any part of them. Hover a part to highlight it: it gets lighter and thicker,
  and the cursor changes to a grab hand. Drag the ball to move the point, as you drag a
  dot. Drag a ring to turn the aim parameter of that ring. Seen edge-on, a ring turns
  as you move the pointer across it. The ball's target is 28 CSS px wide and a ring's
  band is 24 CSS px wide. Where the ball and a ring overlap, the ball wins.
- **Every other press is the usual press.** On empty space or on the model away from the
  handles, a drag orbits and a click picks (the chat box opens as before).
- **Click any dot (no drag)** to pin that point: a tip, a joint, a goal handle's `at`
  point (the aim gizmo's ball), a goal limb's middle joint or a ring-only joint. Click it again to unpin it. This
  click does not pick. A drag does not pick when you release it.
  - A pinned point holds its position in space through every inverse-kinematics drag:
    a drag of another point of the same limb, or of another limb's handle (angles mode
    holds pins on any limb; a goal drag holds pins on its own limb, see "Pins on a goal
    drag" under `drag: "goal"`). Dragging a pinned dot moves it, and it holds its new
    place in the next drag.
  - A pin holds a point's POSITION, not a joint's angle. A pivot turns about its own
    point, so pinning it (the hand's wrist, say) does not stop it turning. To hold a
    joint's angle, turn on the digit's lock, or set the angle with the joint's ring
    alone.
  - **Joint rings ignore pins.** A ring turns its one joint and nothing else, so a pinned
    point past that joint moves with it.
  - A pin badge (a pink dot and a head on a short stem) sits at each pinned point at all
    times while posing is on, at rest too, and follows the point as the pose changes.
    While its limb shows, the pinned dot itself is pink and larger. The badge's head sits
    inside the dot's 28 px target, so a click on the badge unpins it. Captures never show
    the badges.
  - A pin is view state, not a parameter. Its id is `"<handle>:<at>"` (`at` a joint name
    or `tip`; a joint of a limb only a `joints` entry shows is `"<limb>.<joint>"`), and
    pins are carried in `getViewerState().pose.pins`. A "Release pins" button shows in the
    viewbar while a pin is set and posing is on.
- **Joint rings.** A joint with a parameter to turn (a goal handle's `seed`, an angles
  handle's `joints`) shows a rotate ring about its axis while you hover its dot: a hinge
  shows one ring. The ring colour follows the axis: bend red, spread blue, twist green.
  Joints at one point share one gizmo. Each ring holds one joint: a joint at that point
  whose axis kind matches a joint already in the gizmo gets no ring. Drag a ring to turn
  that one joint (forward kinematics): it writes that joint's parameter, clamped to the
  joint's range.
  A **compound joint** — a ball joint, or hinges at one point with three or more turns
  between them (the robot arm's wrist pitch, yaw and roll; a thumb ball built from
  zero-length hinges) — shows three rings at right angles to each other on the joint's own
  posed frame (ikInfo's `frames` of its last joint: bend about x, spread about z, twist
  about y, the bone). The rings turn with the joint. Drag one to turn the joint's frame
  about that ring's axis: all of the joint's parameters are solved together, inside their
  joint ranges and schema ranges, so one ring usually writes several of them. Where the
  ranges stop the turn, the joint stops there and shows the warning colour. The limit arc shows during the drag, and a joint at its stop shows the warning
  colour. Drag the dot itself for the inverse-kinematics drag, as before. A goal handle's
  joint that a seeded joint above it moves (the robot arm's elbow and wrist) is a grab
  too: drag it and the seeded joints carry THAT joint toward the pointer, the joints
  below it keep their angles and the tool rides along; the drag writes every seed
  parameter and the goal at the new tool frame, as a joint ring does, and holds pins on
  the limb. A goal handle's other joints (the first driven joint, or one on a twist axis
  above it, like the arm's shoulder over its base), and a limb that only a `joints`
  entry names, have ring-only dots: hover one to show its ring; a drag from it orbits
  and a click on it pins it (the cursor is a pointer, not a grab). A touch on one puts its rings up and its tap picks nothing. A
  ring drag does not hold pins. A goal handle's joint stops where its
  goal would leave a goal parameter's range (the tool below its lowest Z, say), with the
  warning colour, rather than letting the solve spread the turn over the other joints.
  Inside a shown gizmo, a press within 14 px of another dot, with no ring under it, still
  grabs that dot.
- **One gizmo at a time.** The aim gizmo shows once you hover its goal point; a joint's
  rings show once you hover its dot. A gizmo stays while the pointer is inside its rings.
  There, another joint's dot takes over only when the pointer is on its core (8 CSS px),
  so moving from a joint out to its ring never flashes the gizmo away. Where a dot and the
  shown ring are both under the pointer, the nearer one wins.
- **Touch has no hover.** A touch press 24 px or less from a dot of any limb drags that
  dot. A touch press anywhere else orbits or picks. A touch on a joint with rings leaves
  its rings up until a touch lands somewhere else, as with the aim gizmo.
- **Touch and pins.** A tap on a dot with no rings or gizmo (an angles limb's tip) pins it
  at once. On a dot with rings or a gizmo, the first tap only puts them up; a tap on the
  dot while they are up toggles its pin. With a mouse or a finger, on the dot's 8 px core
  the dot wins over a ring seen edge-on through it.
- **Touch and the aim gizmo.** A tap on a goal point with `aim` shows its aim gizmo and
  does not pin it. The gizmo stays until a touch lands somewhere else, so you can then
  drag a ring with your finger. A drag from the point also leaves it shown. While the
  gizmo shows, a tap on its ball pins the point, as a mouse click does.
- **Rigid parts move live.** A sub-part that the pose only places by matrix moves on every
  frame.
- **A part that must rebuild** fades to a ghost (0.35 opacity) and stays still. A
  skeleton (bones and joints) follows the drag. A slow part builds nothing during the
  drag; a cheap one (its last build under 120 ms) rebuilds as the drag goes, and each new
  mesh lifts its ghost (see "Motion and shape" under "Handles" in
  `docs/AUTHORING-PARTS.md`). One build runs on release, and the new mesh and the full
  opacity appear in the same frame.
- **One drag is one `onParamsCommit`.** It lists every parameter that changed. A drag that
  changed nothing commits nothing.
- **Release snaps to the schema step.** Every parameter the drag wrote rounds to its
  control's `step`. Give the parameters a limb handle writes a fine step (the reference parts
  use 0.1° and 0.1 mm, and 0.001 for a 0..1 curl), or the release moves the limb visibly:
  at 1° a wrist step moved the hand's fingertips up to 0.85 mm.
- **Escape or a cancel** restores the values from before the drag. A `setParams` from
  the host in the middle of a drag cancels the drag.
- **The values show at the bottom.** While a limb drag moves, the viewbar's readout pill
  (the one a generic handle's drag and measure's X/Y/Z use) shows the values it writes,
  each named by its control's `label` and `unit`: the handle's `readout` params if it sets
  them, else its `params` (a `"goal"` handle's `position`, then its `aim`). A joint ring
  shows only its own parameter, an aim ring only that aim angle. The readout goes on
  release; a limb drag leaves no chip. Pose mode draws no text in the scene.
- **Out of reach.** The chain stops at the nearest pose it can make. A dashed line runs
  from the grabbed point to the cursor's point, ending in a hollow target, and the readout
  adds a last value, "Out of reach", the miss in mm. The chain does not jump to another
  solution to catch up.
- **Straight limbs can jump.** A limb whose elbow can go fully straight has no bend to
  push on there. When the goal comes back into reach, the solver may jump to the bent
  pose in one step. `src/parts/robot-arm.js` stops its elbow 10 degrees short of
  straight (`range: [10, 150]`). Do the same for a goal-mode arm.

Pose mode is a pointer tool. The panel sliders drive the same parameters, so keyboard
users lose nothing.

`runtime.pose` is the host's view of the mode. `setEnabled(false)` turns posing off and
`setEnabled(true)` turns it on again (it is on by default). `isEnabled()` reads that
setting; on a part with no `handles` it is always false, since there is nothing to
switch. `isLive()` is true when handles can be used now: posing is enabled and measure,
sketch, cutaway and a cached preview are all off. `pinCount()` counts the pins badged in
this view (a pin on a handle the view hides is kept, but not counted), and
`releasePins()` clears every pin. `handlePoints()` gives each handle's grab point on the canvas, in CSS
px, also when the handle does not show. It is empty while posing is not live.

## Posing a part as an agent

Do not change `build` or `derive` to pose a part. Set parameters, and read the probe:

- for an arm, the goal parameters (`toolX`, `toolY`, `toolZ`, `toolPitch`, `toolYaw`,
  `toolRoll`);
- for a hand, the knuckle, `curl` and `spread` per digit (the thumb's oppose, knuckle and
  curl), or a preset.

Then measure the part at that pose and read the probe. Where the measure report comes
from depends on your setup, but the probe is the same everywhere:

- **A host with a check loop** (one that reports measure output after each edit) carries
  the probe in that report under `probes`, keyed by its name. It is measured at the
  parameters the host builds with, which are often the part's `defaults`.
- **The CLI:** `partforge measure` has no `--params` flag, so it reads `defaults` too. To
  check a pose without changing the part, write a small module that changes the defaults:

  ```text
  // far-tool.js
  import arm from "./src/parts/robot-arm.js";
  export default { ...arm, defaults: { ...arm.defaults, toolX: 380 } };
  ```

  `npx partforge measure far-tool.js` then prints the probe line of the part.

The robot-arm's `tool` probe returns the goal's report. At `toolX: 380`, out of reach,
it reads:

```text
tool  {"at":"tip","residual":39.916,"aimResidual":6.141,"status":"out-of-range"}
```

At the default goal the same line reads `{"at":"tip","residual":0,"aimResidual":0,"status":"reached"}`.
Read `status` first. If it is not `reached`, `residual` (mm) and `aimResidual` (degrees)
say how far the arm is from the goal. Then change the parameters and measure again. Leave
the seed parameters alone: the solve starts from them, and they are not an input.
One exception: if the probe reads `out-of-range` for a target on the far side of the arm,
also set the `base` seed to the target's heading, `atan2(y, x)` in degrees. The solve
starts from the saved seed, and from the near side it can stop short of a far target.

## The report

`posed.report` is plain JSON, so a probe can return it unchanged:

- `bend`: the final value of every joint (followers included), in degrees, rounded to
  0.001. A ball joint's value is `{ bend, spread, twist }`. `posed.values` holds the
  same values without the rounding.
- `clamped`: one boolean per joint. It is true when the value requested for that joint
  (directly, through `follow`, or by a solver) was outside its range and was clamped,
  or, for a ball joint, when its swing was past the cone.
- `tip`: the tip in part coordinates. It is absent for a parented limb posed without
  frames.
- `reach` / `grip` / `goals`: these are present only when the pose asked for them (see
  above). Under `goals`, `clamped` has a narrower meaning: see "The status of each goal".

Numbers are rounded to 0.001.

`partforge measure` and `measure()` also report `limbs` for every posed limb that
`derive` returns. Read it to check each bone's length against the real thing, and the
body's width and depth at each joint. The fields are in `docs/AUTHORING-PARTS.md`, beside
the rest of the measure report.

## Edge cases

- **A joint whose range excludes 0 is clamped even when you do not set it.** A joint
  that the pose leaves out starts at 0. If its range does not include 0, for example
  `[10, 40]`, it is clamped to the nearest end, and `report.clamped` is true for it.
  `limb(…, { joints: [{ name: "a", range: [10, 40] }], … }).pose({})` reports
  `bend: [10], clamped: [true]`. Give the joint a value in its range if the clamp is not
  what you want.
- **A joint whose range ends at 0 (`hi = 0`) has nothing to close toward.** Its closing
  end is `range[1]` = 0, which is also its straightest value. Thus `curl` and `grip`
  never move it, and `reach` moves it only when it is the aiming (pitch) joint. To make a joint that closes toward the
  other side, flip `bendToward` and give the joint a positive range. For example, use
  `bendToward: [0, 0, 1]` with `range: [0, 60]`, not `bendToward: [0, 0, -1]` with
  `range: [-60, 0]`. An all-negative range, such as `[-60, -5]`, closes toward
  `range[0]`.
- **A joint that grip skipped reports `skipped: true` and `touched: false`.** Its
  `bend` is its start value, because an earlier joint's contact already holds the limb.
  To find the contact, read `touching` and the closed joints (`skipped: false`). A
  closed joint with `touched: true` at its start value means that the limb was already
  on the shape at the start pose.
- **A requested `bend` outside a joint's range stays `clamped` under grip.** Grip
  starts from that value clamped into range, so `report.clamped` is true for that
  joint whether or not grip then moves it.
- **Grip closes base-first.** The base joint closes until the limb touches the shape,
  and then the next joint closes, and so on. A shape near the base can thus stop the
  base joint early, with the outer joints doing the rest of the wrap. A shape near the
  tip lets the base joint close far, and the closing can stop before the outer joints
  move. If you want a different start, give `bend` or `curl` with the `grip`, because
  grip starts closing from those values.

## Errors

`limb()` and `pose()` throw a `SpecError` (`name: "SpecError"`, `code: "SPEC"`). The
message names the limb, the field and the fix, as `limb "<name>".<field>: <problem>`:

```text
limb "index": use bend or curl, not both
limb "index": use reach or grip, not both
limb "index".bend.dip: dip follows pip and takes no value
limb "x".bendToward: must not be parallel to toward
limb "x".lengths: expected 2 entries, got 1
limb "index": reach needs the frames declared so far — pass them as pose(…, frames)
limb "index": place: unknown joint "pipp"
limb "index".grip.around: node kind "twist" needs the implicit engine — pass a distance function (x, y, z) => mm instead; implicitDistance(node) from partforge/geometry makes one
limb "index".grip.around: distance function returned a non-finite value at [-30, 96, 2]
limb "x".joints[0].offset: the base joint has no previous joint — place it with the limb's at
limb "thumb".bend.ball: a ball joint takes { bend?, spread?, twist? } or { rotate }
limb "thumb".bend.ball.bend: use rotate or bend/spread/twist, not both
limb "thumb".joints[0].range: a ball joint takes cone (its largest swing, in degrees), not range
limb "index": place: from must be "joint" or "rest"
limb "a".points: replaces at, lengths and joint offsets — remove at
limb "a".points: expected 3 entries (one per joint, then the tip), got 2
limb "a".joints[1].offset: points already place this joint — remove offset
limb "a".joints[0].toward: this joint's bone has no length, so it needs a toward (its own, or the limb's)
limb "a".points: the last bone must lie along its joint's aim, and it is 26.6° off — move the tip onto that line, or give the last joint its own toward along the bone
limb "a".joints[0].toward: a joint's own toward needs the limb's points
limb "a".joints[1].bendToward: must not be parallel to this joint's aim
limb "a": reach needs a straight limb (every joint with one aim) — pose this one with goals: [{ at: "tip", position: [x, y, z] }]
limb "f".joints[0].follow.joint: a follows b, which follows a — one of them must be driven
```

Other errors: `attach` without a `k`, `flesh` or `attach` on a limb with no segment
longer than zero, `lengths`, `r` or a `bend` array of the wrong length, a `range` that is not
`[min, max]` with `min ≤ max`, a zero-length `toward` or `bendToward`, a duplicate joint
name, a `follow` that names an unknown joint or the joint itself, an `axis` that is not `"bend"`,
`"spread"`, `"twist"` or a non-zero vector, an unknown `parent` when frames are passed,
a `cone` on a hinge, a `follow` on or of a ball joint, an unknown key in a ball value,
`pose` frames that are not an object, a posed limb or an array of them, and an unknown
field anywhere. `curl` must be from 0 to 1. A distance function that
throws is reported as a `SpecError` on `grip.around`, with the original error as its
`cause`.

`limb()` usually runs in `derive`, so lint reports a throw there as `derive-throws`, with
the message above.

## What lint and verify check

The domain adds no lint rules and no verify metrics. A part's `handles` are checked by
the core `handle-*` lint rules (see "Handles and Pose mode"). Use the ordinary ones:

- lint's view-pose rules and the `animation-track-rebuilds` note confirm that each
  `place` pose is rigid and that a pose param does not rebuild a link;
- `verify.expect._view.overlaps: 0` confirms that the links do not interpenetrate in
  the assembly view, and a `clearance` pair states the running gap at a joint that you
  intend. Without the pair, the gap is a near-miss warning.
- To check other poses, run verify with other params. The `robot-finger` test verifies
  at `curl` 0 and 0.9.
- To check a whole motion, declare a sweep (`verify.sweeps`): a joint param end to end, a
  handle, a path between presets, or an animation. See "Collisions and sweeps" in
  [`docs/AUTHORING-PARTS.md`](../AUTHORING-PARTS.md#collisions-and-sweeps).

### Hinge limits: a range, or collision

A hinge's limit is your choice. Either write its `range` as before, or leave the range wide
and let the pieces stop it: with a `collisions` block, a Pose mode drag stops a link at the
piece it meets (it never passes through), and a sweep reports where that happens.

- **A range** is a hard limit everywhere: sliders, presets, derive and Pose mode all clamp
  to it. Write one when the joint's travel is a design fact (a hinge stop, a servo's arc).
- **Collision** stops only Pose mode drags. A slider can still push a finger into the palm,
  and only a sweep or the `overlaps` gate says so.
- **Read the limit off a sweep.** Sweep the joint's param
  (`verify.sweeps: { indexKnuckle: { param: "indexKnuckle" } }`) and run
  `npx partforge measure`. A param sweep's row carries `freeRange`, the contact-free span
  around the param's current value. Write that span as the joint's `range` (less a margin
  for print tolerance), and the limit comes from the geometry instead of a guess.

`src/parts/hand.js` declares a knuckle and a curl sweep for the index and thumb (the
other digits sweep the same way from the CLI, so the declared ones fit the inspect's report
share), REPORTED, not gated (no `sweepContacts` in its `expect`): its joints could leave their ranges wide and use
collision as their limit, and a sweep that meets would then be expected. Every joint param the
hand does not sweep is an unswept motion (`motion-unswept`, `sweepCoverage`), so the hand
reaches no verdict: `verify.ok` is `null`, by design, until those digits are swept too. Pin joints stay
blocked pairs: their ~0.4 mm running gap is above the default clearance (0.001 mm), so they
read clear. A sweep's own positive `clearance` must stay below that gap, or every pin reads
as a contact at the start of the sweep; `clearance: 0` (may touch, never press in) never
does, which is why `robot-finger.js` sweeps its `curl` at 0.

## Worked example: `src/parts/robot-finger.js`

A printed robot finger: three links on pin joints. Each link has a narrow tongue
around its own pin, and a fork whose two cheeks hold the next link's tongue. Read the
whole file. These are the parts that apply to this domain:

```js
import { limb } from "partforge/kinematics";

const RANGE = { mcp: [0, 90], pip: [0, 90], dip: [0, 80] };

derive: (p) => ({
  finger: limb("finger", {
    at: [0, 0, R],                                  // the base pin, one link-radius up
    toward: [0, 0, 1],                              // the straight finger stands up
    bendToward: [0, -1, 0],                         // and curls toward -Y
    joints: [
      { name: "mcp", range: RANGE.mcp },
      { name: "pip", range: RANGE.pip },
      { name: "dip", range: RANGE.dip, follow: { joint: "pip", ratio: 0.75 } },
    ],
    lengths: [p.proximal, p.middle, p.distal],
  }).pose({ curl: p.curl }),
}),
parts: {
  proximal: {
    build: (k, p) => link(k, p.proximal, true),
    views: { assembly: (s, p, d) => d.finger.place(s, "mcp"), print: print(0) },
  },
  // middle → place(s, "pip"), distal → place(s, "dip")
},
views: {
  assembly: {
    label: "Assembly",
    animations: {
      close: { label: "Close", duration: 1.5, tracks: { curl: [[0, 0], [1, 1]] } },
    },
  },
  print: { label: "Print" },
},
verify: {
  process: "fdm-pla",
  expect: { _view: { overlaps: 0, clearance: { "proximal×middle": ">=0.3", "middle×distal": ">=0.3" } } },
  sweeps: { curl: { param: "curl", clearance: 0 } },
},
```

The points to copy:

- **One sub-part per link**, built in its link frame. `print` lays the links flat and
  spaced. `assembly` places each one at its own joint. The proximal link goes at `mcp`,
  the middle at `pip` and the distal at `dip`. A link sits at the joint at its own
  proximal end.
- **`curl` is read only in `derive`**, and `d.finger` is read only in `views`. The
  `close` animation is thus pose-only. `test/robot-finger.test.js` holds this: every
  link's pose probe is trusted, with one `baseHash` across `curl` 0.1 and 0.9.
- **The ranges stop at 90°** because the geometry needs this. Past 90°, a link's square
  end would swing into the fork behind it. Set the ranges from your links' clearances,
  and check them with `verify` at the extreme pose.
- **Check the placement** with `world`. Each link's placed origin is
  `d.finger.world("<joint>").origin`, and the test confirms this for every link.
