import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";

// Two bodies an author stacked face to face can miss each other by one rounding
// error: `H - c` and `c + (H - 2 * c)` are different doubles (10.3 and
// 10.299999999999999 for H = 12, c = 1.7). The union then keeps both faces, a
// crack no wider than that error, and the exported file — float32 — carries the
// two faces at one position: every edge of their shared rim is used four ways,
// and a slicer reports the file as non-manifold. A union whose result reads that
// way is run again on the file's own float32 grid, where the two faces are one.

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const edges = (s) => { const m = s.toIndexedMesh(); return exportEdgeFacts(m.positions, m.indices); };
const clean = { open: 0, nonManifold: 0, at: null };
const R = 19.065, H = 12, c = 1.7;

test("the two ways to write the seam height really are different numbers", () => {
  expect(H - c).not.toBe(c + (H - 2 * c));
  expect(Math.abs(H - c - (c + (H - 2 * c)))).toBeLessThan(1e-14);
});

test("a chamfered knob stacked from three cylinders exports with clean edges", () => {
  const knob = k.union([
    k.cylinder({ r1: R - c, r2: R, h: c }),
    k.cylinder({ r: R, h: H - 2 * c }).at([0, 0, c]),
    k.cylinder({ r1: R, r2: R - c, h: c }).at([0, 0, H - c]),
  ]);
  expect(edges(knob)).toEqual(clean);
  expect(knob.volume()).toBeCloseTo(k.cylinder({ r: R, h: H - 2 * c }).volume() + 2 * k.cylinder({ r1: R - c, r2: R, h: c }).volume(), 2);
  // The same knob bored, with a D-flat put back: the eval reference that first showed this.
  const bored = knob.cut(k.cylinder({ r: 4.75, h: 11.64 }).at([0, 0, H - 10.64]));
  const flat = k.union([bored, k.box({ min: [-5.5, 3.83, H - 10.64], max: [5.5, 5.5, H] })]);
  expect(edges(flat)).toEqual(clean);
});

test("the gap closes along any axis, and through the two-solid union as well", () => {
  for (const axis of [0, 1, 2]) {
    const at = (v) => [0, 1, 2].map((i) => (i === axis ? v : 0));
    const size = (v) => [0, 1, 2].map((i) => (i === axis ? v : 10));
    const lower = k.box({ min: at(c), max: [0, 1, 2].map((i) => (i === axis ? c + (H - 2 * c) : 10)) });
    const upper = k.box({ min: at(H - c), max: size(H) });
    expect(edges(k.union([lower, upper]))).toEqual(clean);
    expect(edges(lower.union(upper))).toEqual(clean);
    expect(edges(upper.union(lower))).toEqual(clean);
  }
});

test("a stack of several bodies closes every seam, whatever order they are listed in", () => {
  const z = [0, 0.1, 0.1 + 0.2, 0.1 + 0.2 + 0.3, 0.1 + 0.2 + 0.3 + 0.7];
  const starts = [0, 0.1, 0.3, 0.6]; // written out, so 0.3 and 0.6 miss the running sums above
  expect(z[2]).not.toBe(starts[2]);
  const slabs = starts.map((s, i) => k.cylinder({ r: 5, h: z[i + 1] - z[i] }).at([0, 0, s]));
  expect(edges(k.union(slabs))).toEqual(clean);
  expect(edges(k.union([...slabs].reverse()))).toEqual(clean);
});

test("a corner fill whose outline went through the cross-section's rounding fuses with the walls", () => {
  // The eval lid: a triangular prism set into the corner of a pocket at off-grid
  // coordinates. Its legs lie on the two walls, but not bit for bit.
  const ix = 174.34 / 2 - 2.63, iy = 107 / 2 - 2.63, floor = 2.63, top = 17.98;
  const tray = k.box({ min: [-ix - 3, -iy - 3, 0], max: [ix + 3, iy + 3, top] })
    .cut(k.box({ min: [-ix, -iy, floor], max: [ix, iy, top + 1] }));
  const fill = k.prism({ points: [[ix, iy], [ix - 10, iy], [ix, iy - 10]], h: top });
  expect(edges(k.union([tray, fill]))).toEqual(clean);
  expect(edges(tray.union(fill))).toEqual(clean);
});

test("two pieces that only touch along an edge keep their own result", () => {
  // An edge kiss is real geometry, not a crack: the second pass cannot improve it,
  // so the first union is the one returned and the check still reports it.
  const a = k.box({ min: [0, 0, 0], max: [10, 10, 10] });
  const b = k.box({ min: [10, 10, 0], max: [20, 20, 10] });
  const both = k.union([a, b]);
  expect(edges(both).nonManifold).toBe(1);
  expect(both.volume()).toBeCloseTo(2000, 9);
});

test("a real gap is left alone", () => {
  const lower = k.box({ min: [0, 0, 0], max: [10, 10, 5] });
  const upper = k.box({ min: [0, 0, 5.001], max: [10, 10, 8] });
  const both = k.union([lower, upper]);
  expect(both.volume()).toBeCloseTo(lower.volume() + upper.volume(), 9);
  const { min, max } = both.boundingBox();
  expect([min[2], max[2]]).toEqual([0, 8]);
  const m = both.toIndexedMesh();
  expect(m.indices.length / 3).toBe(24); // two whole boxes, twelve triangles each
});

test("bodies that are a rounding error apart but not over one another are not moved", () => {
  const a = k.box({ min: [0, 0, 0], max: [10, 10, c + (H - 2 * c)] });
  const b = k.box({ min: [50, 50, H - c], max: [60, 60, H] });
  const both = k.union([a, b]);
  expect(both.boundingBox().max[2]).toBe(H);
  expect(both.boundingBox().min[2]).toBe(0);
  expect(both.volume()).toBeCloseTo(a.volume() + b.volume(), 9);
});

test("far from the origin, a slot narrower than a float32 step is not closed as a seam", () => {
  // At x = 1,000,000 a float32 step is 0.0625 mm. Rebuilding on that grid would fuse the
  // seam and also erase the 0.01 mm slot, so the first union is the one kept.
  const X = 1e6;
  const slotted = k.box({ min: [X, 0, 0], max: [X + 10, 10, c + (H - 2 * c)] })
    .cut(k.box({ min: [X + 5, -1, 2], max: [X + 5.01, 11, 8] }));
  const upper = k.box({ min: [X, 0, H - c], max: [X + 10, 10, H] });
  const both = k.union([slotted, upper]);
  expect(both.volume()).toBeCloseTo(slotted.volume() + upper.volume(), 6);
  expect(both.volume()).toBeLessThan(10 * 10 * H - 0.5); // the slot (0.6 mm³) is still there
});
