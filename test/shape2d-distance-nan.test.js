import { beforeAll, expect, it, vi } from "vitest";

// profileDistance has no input that reads NaN today (a NaN corner reads 0, a non-finite
// one throws inside the search), so the reading is stubbed: this pins what distanceTo
// does with one, not how one arises.
const reading = { value: null };
vi.mock("../src/framework/geometry/contour-ops.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, profileDistance: (...args) => reading.value ?? real.profileDistance(...args) };
});

const { bootManifoldKernel } = await import("../src/testing.js");
let k;
beforeAll(async () => { k = await bootManifoldKernel(); });
const sq = (x, y, w) => k.shape2d([[x, y], [x + w, y], [x + w, y + w], [x, y + w]]);

it("refuses a NaN distance by name rather than reading it as 0", () => {
  reading.value = { distance: NaN, a: [0, 0], b: [1, 0], overlap: false };
  try {
    expect(() => sq(0, 0, 1).distanceTo(sq(2, 0, 1))).toThrow(/^Shape2D: distanceTo could not measure these shapes$/);
  } finally { reading.value = null; }
});

it("still folds a negative zero into 0", () => {
  reading.value = { distance: -0, a: [-0, -0.00001], b: [0, -0], overlap: false };
  try {
    const r = sq(0, 0, 1).distanceTo(sq(2, 0, 1));
    expect(Object.is(r.distance, 0)).toBe(true);
    expect(r.a.every((v) => Object.is(v, 0)) && r.b.every((v) => Object.is(v, 0))).toBe(true);
  } finally { reading.value = null; }
});
