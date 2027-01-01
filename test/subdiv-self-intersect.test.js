import { it, expect } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/index.js";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { selfIntersections } from "../src/framework/geometry/subdiv/self-intersect.js";
import { selfIntersections as reference } from "./helpers/self-intersections-reference.js";
import { quadSphere } from "./helpers/quad-sphere.js";

it("finds nothing on a clean body", () => {
  const c = createCage({ box: { size: [40, 20, 20], segs: [2, 1, 1] } });
  c.extrude("+x:0,0", { by: 15, scale: 0.6 });
  expect(selfIntersections(subdivide(c.snapshot(), 3))).toEqual([]);
});
it("finds an extrude pushed back through the body, and names cage faces", () => {
  const c = createCage({ box: { size: [20, 20, 20] } });
  c.extrude("+x:0,0", { by: -40, scale: 0.5 });
  const snap = c.snapshot();
  const hits = selfIntersections(subdivide(snap, 3));
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.length).toBeLessThanOrEqual(8);
  for (const [a, b] of hits) { expect(snap.ids[a]).toBeTypeOf("string"); expect(snap.ids[b]).toBeTypeOf("string"); }
  // Every pair involves the extruded face's cap or sides ("+x:0,0>", "+x:0,0>.s0" …).
  for (const [a, b] of hits) expect([snap.ids[a], snap.ids[b]].some((id) => id.startsWith("+x:0,0>"))).toBe(true);
});
it("returns distinct ordered pairs and honours the limit", () => {
  const c = createCage({ box: { size: [20, 20, 20] } });
  c.extrude("+x:0,0", { by: -40, scale: 0.5 });
  const mesh = subdivide(c.snapshot(), 3);
  const all = selfIntersections(mesh, { limit: 1000 });
  expect(all.length).toBeGreaterThan(1);
  const keys = all.map(([a, b]) => `${a},${b}`);
  expect(new Set(keys).size).toBe(keys.length);
  for (const [a, b] of all) expect(a).toBeLessThanOrEqual(b);
  expect(selfIntersections(mesh, { limit: 1 })).toEqual([all[0]]);
});
it("does not report a mirrored cage's fins against each other or the body", () => {
  const c = createCage({ box: { size: [60, 30, 20], segs: [4, 2, 1] }, mirror: "xz" });
  c.extrude("+y:0,0", { by: 12, scale: 0.7 });
  expect(selfIntersections(subdivide(c.snapshot(), 3))).toEqual([]);
});
it("finds nothing on a clean ~30-face cage at level 5", () => {
  const c = createCage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } });
  const snap = c.snapshot();
  expect(snap.faces.length).toBeGreaterThanOrEqual(28);
  expect(selfIntersections(subdivide(snap, 5))).toEqual([]);
});

// Hand-built triangle pairs: positions, indices and the cage face each triangle comes from.
const pairMesh = (A, B) => ({ positions: Float64Array.from([...A.flat(), ...B.flat()]), indices: Uint32Array.from([0, 1, 2, 3, 4, 5]), triFace: Uint32Array.from([0, 1]) });
const FLAT = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
it("finds two triangles that clearly cross", () => {
  expect(selfIntersections(pairMesh(FLAT, [[2, 2, -5], [3, 2, 5], [2, 3, 5]]))).toEqual([[0, 1]]);
});
it("takes a tolerance (mm) in place of the mesh's own", () => {
  const shallow = pairMesh(FLAT, [[2, 2, -0.001], [3, 2, 5], [2, 3, 5]]);
  expect(selfIntersections(shallow)).toEqual([[0, 1]]);
  expect(selfIntersections(shallow, { eps: 0.0005 })).toEqual([[0, 1]]);
  expect(selfIntersections(shallow, { eps: 0.002 })).toEqual([]);
});
it("finds nothing for two triangles clearly apart", () => {
  expect(selfIntersections(pairMesh(FLAT, [[2, 2, 1], [3, 2, 5], [2, 3, 5]]))).toEqual([]);
});
it("finds nothing for two triangles touching at a vertex", () => {
  expect(selfIntersections(pairMesh(FLAT, [[0, 0, 0], [-3, 2, 5], [-2, -3, 5]]))).toEqual([]);   // corner to corner
  expect(selfIntersections(pairMesh(FLAT, [[2, 2, 0], [3, 2, 5], [2, 3, 5]]))).toEqual([]);      // a corner on the face
});

// An independent all-pairs check (Möller–Trumbore, segment against triangle, no tolerance)
// agrees with the tree on a small mesh that crosses itself.
function bruteForce({ positions: P, indices: I, triFace }) {
  const v = (i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const segHits = (p, q, a, b, c) => {
    const d = sub(q, p), e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-12) return false;
    const s = sub(p, a), u = dot(s, h) / det;
    if (u <= 0 || u >= 1) return false;
    const qv = cross(s, e1), w = dot(d, qv) / det;
    if (w <= 0 || u + w >= 1) return false;
    const t = dot(e2, qv) / det;
    return t > 0 && t < 1;
  };
  const T = I.length / 3, pairs = new Set();
  for (let i = 0; i < T; i++) for (let j = i + 1; j < T; j++) {
    const a = [I[3 * i], I[3 * i + 1], I[3 * i + 2]], b = [I[3 * j], I[3 * j + 1], I[3 * j + 2]];
    if (a.some((x) => b.includes(x))) continue;
    const [A, B] = [a.map(v), b.map(v)];
    const hit = [0, 1, 2].some((k) => segHits(A[k], A[(k + 1) % 3], ...B) || segHits(B[k], B[(k + 1) % 3], ...A));
    if (hit) pairs.add([triFace[i], triFace[j]].sort((x, y) => x - y).join());
  }
  return [...pairs].sort();
}
it("agrees with an all-pairs check on a small mesh", () => {
  const c = createCage({ box: { size: [20, 20, 20] } });
  c.extrude("+x:0,0", { by: -40, scale: 0.5 });
  const mesh = subdivide(c.snapshot(), 2);
  const want = bruteForce(mesh);
  expect(want.length).toBeGreaterThan(0);
  expect(selfIntersections(mesh, { limit: 1000 }).map((p) => p.join()).sort()).toEqual(want);
});

// The pairs, their order and what `limit` keeps are what a print build's error message says,
// so they are held to a frozen copy of the search as it first shipped.
const boxCage = (box, edit) => { const c = createCage({ box, ...(edit?.mirror && { mirror: edit.mirror }) }); edit?.run?.(c); return c.snapshot(); };
const sphere = (n, move) => {
  const { points, faces } = quadSphere(n);
  return createCage({ mesh: { points: move ? points.map(move) : points, faces } }).snapshot();
};
// Deterministic noise: the same jumble on every run.
const noise = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
const jumbled = (n, seed, by) => { const r = noise(seed); return sphere(n, (p) => p.map((x) => x + by * r())); };
const pushedThrough = (() => {
  const { points } = quadSphere(18);
  const top = points.reduce((best, p, i) => (p[2] > points[best][2] ? i : best), 0);
  return sphere(18, (p, i) => (i === top ? [1.3, 0.7, -300] : p));
})();
it.each([
  ["a clean extrude", () => subdivide(boxCage({ size: [40, 20, 20], segs: [2, 1, 1] }, { run: (c) => c.extrude("+x:0,0", { by: 15, scale: 0.6 }) }), 3), false],
  ["an extrude pushed back through, level 3", () => subdivide(boxCage({ size: [20, 20, 20] }, { run: (c) => c.extrude("+x:0,0", { by: -40, scale: 0.5 }) }), 3), true],
  ["an extrude pushed back through, level 2", () => subdivide(boxCage({ size: [20, 20, 20] }, { run: (c) => c.extrude("+x:0,0", { by: -40, scale: 0.5 }) }), 2), true],
  ["mirrored fins", () => subdivide(boxCage({ size: [60, 30, 20], segs: [4, 2, 1] }, { mirror: "xz", run: (c) => c.extrude("+y:0,0", { by: 12, scale: 0.7 }) }), 3), false],
  ["a 32-face box at level 5", () => subdivide(boxCage({ size: [40, 30, 20], segs: [3, 2, 2] }), 5), false],
  ["two triangles that cross", () => pairMesh(FLAT, [[2, 2, -5], [3, 2, 5], [2, 3, 5]]), true],
  ["two triangles apart", () => pairMesh(FLAT, [[2, 2, 1], [3, 2, 5], [2, 3, 5]]), false],
  ["two triangles corner to corner", () => pairMesh(FLAT, [[0, 0, 0], [-3, 2, 5], [-2, -3, 5]]), false],
  ["a corner on a face", () => pairMesh(FLAT, [[2, 2, 0], [3, 2, 5], [2, 3, 5]]), false],
  ["a clean 1,944-face sphere", () => subdivide(sphere(18), 1), false],
  ["a 1,944-face sphere with a point through its far side", () => subdivide(pushedThrough, 1), true],
  ["a sphere jumbled a little", () => subdivide(jumbled(6, 7, 12), 1), null],
  ["a sphere jumbled a lot", () => subdivide(jumbled(6, 11, 60), 2), true],
])("finds the same pairs in the same order as the reference: %s", (_name, make, crosses) => {
  const mesh = make();
  for (const limit of [8, 1, 3, 1000]) expect(selfIntersections(mesh, { limit })).toEqual(reference(mesh, { limit }));
  if (crosses !== null) expect(selfIntersections(mesh).length > 0).toBe(crosses);
});
it("agrees with the reference on many random triangle pairs", () => {
  const r = noise(3), P = () => [10 * r(), 10 * r(), 10 * r()];
  let hits = 0;
  for (let i = 0; i < 2000; i++) {
    const mesh = pairMesh([P(), P(), P()], [P(), P(), P()]);
    const got = selfIntersections(mesh);
    expect(got).toEqual(reference(mesh));
    hits += got.length;
  }
  expect(hits).toBeGreaterThan(50);
});
it("keeps nothing of one mesh in the next: a large one, a small one, the large one again", () => {
  const small = subdivide(sphere(3), 1), large = subdivide(pushedThrough, 1), huge = subdivide(sphere(18), 2);
  for (const mesh of [large, small, huge, large, small]) expect(selfIntersections(mesh)).toEqual(reference(mesh));
});
