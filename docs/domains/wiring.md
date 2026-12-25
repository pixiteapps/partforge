# Wiring: cables routed through a part

Use this domain for the electrical cables of a part. You name the connectors (ports) and
the clips that hold each cable, and give each cable's diameter and least bend radius from
its data sheet. `harness` calculates the path of each cable at the current pose, and
reports its length, its smallest bend radius and how squarely it meets each clip. It is
plain maths and builds no geometry, so you call it in `derive`.

```js
import { harness } from "partforge/wiring";

harness({
  cables: { bus: { d: 4, minBend: 12 } },                   // mm
  ports: { board: { at: [0, 0, 6], dir: [1, 0, 0] } },      // dir: out of the connector
  clips: {
    corner: { at: [40, 0, 6] },                              // no dir: a bend point
    c1: { at: [40, 30, 6], dir: [0, 1, 0] },                 // dir: a clip that holds the cable
    c2: { at: [40, 50, 6], dir: [0, 1, 0] },
  },
  runs: { bus: { cable: "bus", path: ["board", "corner", "c1", "c2"] } },
}, frames);   // optional: a posed limb, or { name: frame }, that a point's `frame` names
```

A clip does one of two jobs:

- **With a `dir`, it holds the cable.** Put it on a straight part of the run. `dir` is the
  way the cable goes through it, either way round. If the cable meets it more than 5° off,
  on either side, its `kink` limit fails. A holding clip at a corner fails this way.
- **Without a `dir`, it is a bend point.** Put it at the corner. The cable rounds the
  corner on the inside at `minBend`, so it passes a few millimetres from the point and does
  not touch it. A bend point has no `kink` reading, and its handle is at the corner, not on
  the cable.
