// Trees holding the `triangle` node (PRIM.TRIANGLE = 9): one alone in general position, one
// in a damped union with two capsules, one with a capsule subtracted, and one placed through
// a named frame with a rotation and an `at`. Everything sits inside x −12..12, y −6..5,
// z −3..4, the native interpreter test's lattice.
export const TRIANGLE = {
  alone: { root: { kind: "triangle", a: [-8, -4, 0.5], b: [8, -2.5, 1.5], c: [-1, 4, -1], r: 1 } },
  dampedUnion: { root: { kind: "union", k: 2, damped: true, children: [
    { kind: "triangle", a: [-7, -3, 0], b: [7, -3, 0], c: [0, 4, 1], r: 0.8 },
    { kind: "capsule", a: [-9, -4, -1], b: [-2, 3, 2], r: 1.2 },
    { kind: "capsule", a: [2, 3, 2], b: [9, -4, -1], r: 1.2 },
  ] } },
  minusCapsule: { root: { kind: "subtract", k: 1, children: [
    { kind: "triangle", a: [-9, -5, 0], b: [9, -4, 0.5], c: [0, 4.5, -0.5], r: 1.5 },
    { kind: "capsule", a: [-3, -6, 0], b: [3, 6, 0], r: 1.5 },
  ] } },
  // In frame f: corners (0,0,0), (6,0,0), (0,6,0) moved by at [0,0,1], turned 90° about z
  // and moved by [2,−1,0] — so in the world (2,−1,1), (2,5,1), (−4,−1,1).
  framed: { frames: { f: { at: [2, -1, 0], rotate: { axis: "z", deg: 90 } } },
    root: { kind: "triangle", a: [0, 0, 0], b: [6, 0, 0], c: [0, 6, 0], r: 1, frame: "f", at: [0, 0, 1] } },
};
