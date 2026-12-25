// k.data on the OCCT backend. The full behaviour is covered by data-kernel.test.js: both
// backends read through the same store (geometry/data-store.js).
import { beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import part from "./fixtures/data-cage-part.js";

let k;
beforeAll(async () => { k = await bootOcctKernel({ data: part.data }); });

test("bootOcctKernel({ data }) registers a file: URL", () => {
  expect(k.data("cage").points.data[0]).toBe(-10);
});

test("reads registered arrays", () => {
  k._registerData({
    name: "face",
    digest: "f1",
    arrays: { points: { data: Float32Array.of(1, 2, 3, 4, 5, 6), shape: [2, 3], dtype: "F32" } },
  });
  expect(k._dataDigest("face")).toBe("f1");
  expect(k.data("face").points).toEqual({
    data: Float32Array.of(1, 2, 3, 4, 5, 6), shape: [2, 3], dtype: "F32",
  });
});

test("an unknown name throws", () => {
  expect(() => k.data("nope")).toThrow(
    new Error('data: unknown data "nope" — declare it in the part\'s `data` field'),
  );
});

test("_pruneData drops names not kept", () => {
  k._pruneData(new Set());
  expect(k._dataDigest("face")).toBeUndefined();
  expect(() => k.data("face")).toThrow(/unknown data "face"/);
});
