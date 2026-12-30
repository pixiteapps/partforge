// updateBounds must give three's own box and sphere, bit for bit.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { updateBounds } from "../../src/framework/geometry-bounds.js";

const geometry = (values) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(values), 3));
  return g;
};
const three = (values) => {
  const g = geometry(values);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
};
const numbers = (g) => [...g.boundingBox.min, ...g.boundingBox.max, ...g.boundingSphere.center, g.boundingSphere.radius];

// A skewed cloud, off the origin, from a fixed sequence.
const cloud = (count, size) => {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: 3 * count }, (_, i) => (i % 3 + 1) * size * (next() - 0.3) + 11.7);
};

let error;
beforeEach(() => { error = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("updateBounds", () => {
  it.each([
    ["one vertex", [3, -4, 5]],
    ["a small cloud", cloud(50, 1)],
    ["a large cloud", cloud(20000, 80)],
    ["signed zeros", [0, -0, 0, -0, 0, 0, -0, -0, -0]],
    ["no vertices", []],
    ["a NaN", [0, 0, 0, NaN, 2, 3, 4, 5, 6]],
    ["infinities", [0, 0, 0, Infinity, 2, 3, 4, -Infinity, 6]],
    ["one infinity", [0, 0, 0, 1, 2, 3, 4, Infinity, 6]],
  ])("equals three's for %s", (_, values) => {
    const want = three(values), said = error.mock.calls.length;
    const g = geometry(values);
    updateBounds(g);
    expect(numbers(g)).toEqual(numbers(want));
    expect(error.mock.calls.length).toBe(2 * said); // three's complaint, where it has one
  });

  it("rewrites the box and sphere a geometry already has", () => {
    const g = three(cloud(50, 1)), { boundingBox, boundingSphere } = g;
    const values = cloud(50, 9);
    g.attributes.position.array.set(values);
    updateBounds(g);
    expect(g.boundingBox).toBe(boundingBox);
    expect(g.boundingSphere).toBe(boundingSphere);
    expect(numbers(g)).toEqual(numbers(three(values)));
  });
});
