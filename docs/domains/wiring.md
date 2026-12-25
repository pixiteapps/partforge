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
  clips: { c1: { at: [40, 0, 6] }, c2: { at: [40, 50, 6], dir: [0, 1, 0] } },
  runs: { bus: { cable: "bus", path: ["board", "c1", "c2"] } },
}, frames);   // optional: a posed limb, or { name: frame }, that a point's `frame` names
```
