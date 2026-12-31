// A photo's camera as plain numbers: where a point lands on the photo, and the ray back.
import { expect, test } from "vitest";
import { photoRay, projectPoint, validCamera } from "../src/framework/geometry/photo-camera.js";

const C = { from: [120, -300, 140], at: [0, 0, 60], up: [0, 0, 1], fov: 40, aspect: 0.8 };
const minus = (a, b) => a.map((v, k) => v - b[k]);
const dot = (a, b) => a.reduce((s, v, k) => s + v * b[k], 0);
const angleBetween = (a, b) => {
  const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return Math.atan2(Math.hypot(...cross), dot(a, b));
};

test("the ray through a point's spot goes to the point", () => {
  for (const p of [[0, 0, 0], [40, 20, 110], [-55, 10, 30], [10, -80, 65]]) {
    const { origin, dir } = photoRay(C, projectPoint(C, p));
    expect(origin).toEqual(C.from);
    expect(Math.hypot(...dir)).toBeCloseTo(1, 12);
    expect(angleBetween(dir, minus(p, C.from))).toBeLessThan(1e-6);
  }
});

test("the point looked at lands in the middle", () => {
  expect(projectPoint(C, C.at)).toEqual([expect.closeTo(0.5), expect.closeTo(0.5)]);
});

test("spots count from the top left, and fov is the vertical angle", () => {
  // Looking along +Y with Z up: +X is right, +Z is up. A 90 degree lens sees 10 up at 10 away.
  const camera = { from: [0, -10, 0], at: [0, 0, 0], up: [0, 0, 1], fov: 90, aspect: 2 };
  const close = ([u, v]) => [expect.closeTo(u, 9), expect.closeTo(v, 9)];
  expect(projectPoint(camera, [0, 0, 10])).toEqual(close([0.5, 0]));
  expect(projectPoint(camera, [0, 0, -10])).toEqual(close([0.5, 1]));
  expect(projectPoint(camera, [20, 0, 0])).toEqual(close([1, 0.5]));
  expect(projectPoint(camera, [-20, 0, 0])).toEqual(close([0, 0.5]));
});

test("a point at or behind the camera has no spot", () => {
  expect(projectPoint(C, C.from)).toBeNull();
  expect(projectPoint(C, [240, -600, 220])).toBeNull();
});

test("a good camera has no problem", () => {
  expect(validCamera(C)).toBeNull();
  expect(validCamera({ ...C, up: [0, 0, 1e-9] })).toBeNull(); // its length does not matter
});

test.each([
  ["nothing", undefined, /object/],
  ["a list", [], /object/],
  ["from with two numbers", { ...C, from: [1, 2] }, /from/],
  ["at with a hole", { ...C, at: [0, , 60] }, /at must/], // eslint-disable-line no-sparse-arrays
  ["up that is not finite", { ...C, up: [0, NaN, 1] }, /up/],
  ["from equal to at", { ...C, from: C.at }, /different/],
  ["up of zero", { ...C, up: [0, 0, 0] }, /zero/],
  ["up along the view", { ...C, up: [-120, 300, -80] }, /along/],
  ["fov 0", { ...C, fov: 0 }, /fov/],
  ["fov 180", { ...C, fov: 180 }, /fov/],
  ["aspect left out", { ...C, aspect: undefined }, /aspect/],
])("a camera with %s is named as a problem, and photoRay throws it", (_, camera, message) => {
  expect(validCamera(camera)).toMatch(message);
  expect(() => photoRay(camera, [0.5, 0.5])).toThrow(message);
});

test("photoRay refuses a spot that is not two numbers", () => {
  expect(() => photoRay(C, [0.5])).toThrow(/spot/);
  expect(() => photoRay(C, [0.5, NaN])).toThrow(/spot/);
});

test("a part gets photoRay from partforge/geometry", async () => {
  expect((await import("../src/framework/geometry/polygon.js")).photoRay).toBe(photoRay);
});
