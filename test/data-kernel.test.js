// k.data on the Manifold backend: a declared data file's arrays, read inside a build.
// The OCCT twin is data-kernel-occt.test.js (the two kernels never boot in one process).
import { beforeAll, describe, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const oneArray = (...values) => ({
  a: { data: Float32Array.from(values), shape: [values.length], dtype: "F32" },
});

describe("k.data on Manifold", () => {
  test("reads registered arrays", () => {
    k._registerData({
      name: "face",
      digest: "f1",
      arrays: {
        points: { data: Float32Array.of(1, 2, 3, 4, 5, 6), shape: [2, 3], dtype: "F32" },
        faces: { data: Uint16Array.of(0, 1, 2, 3), shape: [1, 4], dtype: "U16" },
      },
    });
    expect(k._dataDigest("face")).toBe("f1");
    const face = k.data("face");
    expect(Object.getPrototypeOf(face)).toBeNull();
    expect(Object.keys(face)).toEqual(["points", "faces"]);
    expect(face.points).toEqual({ data: Float32Array.of(1, 2, 3, 4, 5, 6), shape: [2, 3], dtype: "F32" });
    expect(face.faces).toEqual({ data: Uint16Array.of(0, 1, 2, 3), shape: [1, 4], dtype: "U16" });
  });

  test("an unknown name throws", () => {
    expect(() => k.data("nope")).toThrow(
      new Error('data: unknown data "nope" — declare it in the part\'s `data` field'),
    );
  });

  test("a build cannot poison the next read", () => {
    const arrays = oneArray(1, 2);
    k._registerData({ name: "x", digest: "x1", arrays });
    const first = k.data("x");
    first.a.data[0] = 99;
    first.a.shape[0] = 99;
    first.b = first.a;
    expect({ ...k.data("x") }).toEqual(oneArray(1, 2));
    // The registered arrays are shared with the resolver's cache and other kernels.
    expect(arrays).toEqual(oneArray(1, 2));
  });

  test("_pruneData drops names not kept", () => {
    k._registerData({ name: "prune-a", digest: "pa", arrays: oneArray(1) });
    k._registerData({ name: "prune-b", digest: "pb", arrays: oneArray(2) });
    k._pruneData(new Set(["prune-b"]));
    expect(k._dataDigest("prune-a")).toBeUndefined();
    expect(() => k.data("prune-a")).toThrow(/unknown data "prune-a"/);
    expect(k._dataDigest("prune-b")).toBe("pb");
    expect(k.data("prune-b").a.data[0]).toBe(2);
  });

  test("data feeds the geometry cache by content", () => {
    const build = () => {
      k.resetCacheStats();
      k.beginSubPart("data-cache-probe");
      const size = k.data("x").a.data[0];
      const { max } = k.box({ min: [0, 0, 0], max: [size, size, size] }).boundingBox();
      k.endSubPart();
      return { max, stats: k.cacheStats() };
    };
    k._registerData({ name: "x", digest: "c1", arrays: oneArray(5) });
    build();
    expect(build()).toEqual({ max: [5, 5, 5], stats: { hits: 1, misses: 0 } });

    k._registerData({ name: "x", digest: "c2", arrays: oneArray(8) });
    expect(build()).toEqual({ max: [8, 8, 8], stats: { hits: 0, misses: 1 } });
  });
});
