// Damped many-way blends (`damped: true`, the UNION_D / INTER_D opcodes, the partition
// blend): a union of 2 mirrored about x = 0 (the two children tie exactly on that plane), a
// union of 3 (two identical, so the minimum ties everywhere, and a third mirrored about
// x = 0), a union of 5, a union of 12 overlapping leaves (two of them identical), an
// intersect of 4 and a subtract of 5 (INTER_D over the negated cutters). Enough children
// overlap that the solve runs past its first prefix. Everything sits inside x −12..12,
// y −6..5, z −3..4, the native interpreter test's lattice.
const ring = Array.from({ length: 10 }, (_, i) => {
  const a = (i / 10) * 2 * Math.PI;
  return { kind: "sphere", r: 1.5 + 0.2 * i, at: [7 * Math.cos(a), 3.5 * Math.sin(a), 0.3 * i - 1.2] };
});

export const DAMPED = {
  union2: { root: { kind: "union", k: 4, damped: true, children: [
    { kind: "sphere", r: 3, at: [-2, 0, 0] },
    { kind: "sphere", r: 3, at: [2, 0, 0] },
  ] } },
  union3: { root: { kind: "union", k: 5, damped: true, children: [
    { kind: "sphere", r: 3, at: [2.5, 0, 0] },
    { kind: "sphere", r: 3, at: [-2.5, 0, 0] },
    { kind: "sphere", r: 3, at: [2.5, 0, 0] },
  ] } },
  union5: { root: { kind: "union", k: 3, damped: true, children: [
    { kind: "sphere", r: 3 },
    { kind: "sphere", r: 2.5, at: [2.5, 1, 0] },
    { kind: "sphere", r: 2, at: [-1, 2.5, 1] },
    { kind: "capsule", a: [-5, -1, 0], b: [5, -1, 0], r: 1.5 },
    { kind: "sphere", r: 2.2, at: [0.5, -0.5, 2] },
  ] } },
  union12: { root: { kind: "union", k: 4, damped: true, children: [
    ...ring,
    { kind: "capsule", a: [-6, 0, 0], b: [6, 0, 0], r: 1.2 },
    { kind: "capsule", a: [-6, 0, 0], b: [6, 0, 0], r: 1.2 },
  ] } },
  intersect4: { root: { kind: "intersect", k: 2.5, damped: true, children: [
    { kind: "sphere", r: 6 },
    { kind: "sphere", r: 6, at: [3, 0, 0] },
    { kind: "box", size: [16, 8, 6] },
    { kind: "sphere", r: 5.5, at: [1, 1, 0.5] },
  ] } },
  subtract5: { root: { kind: "subtract", k: 1.5, damped: true, children: [
    { kind: "box", size: [20, 9, 6] },
    { kind: "sphere", r: 2.5, at: [-6, 0, 2] },
    { kind: "sphere", r: 2.5, at: [-4, 1, 2] },
    { kind: "capsule", a: [-8, -2, 0], b: [8, 2, 0], r: 1 },
    { kind: "sphere", r: 3, at: [5, 0, -2] },
  ] } },
};
