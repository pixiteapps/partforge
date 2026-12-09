import { beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import { measure } from "../src/framework/oracle/measure.js";
import part from "../src/parts/filleted-box.js";
import gapPart from "./fixtures/gap-part.js";

let k;
const boxPart = {
  meta: { title: "OcctBox", backend: "occt" }, defaults: {}, views: { v: { label: "V" } },
  parts: { a: { views: ["v"], build: (kk) => kk.box({ min: [0, 0, 0], max: [10, 10, 10] }) } },
};
beforeAll(async () => { k = await bootOcctKernel(); });

test("measure works on an OCCT part: volume present, holes null, watertight read from the exported mesh", () => {
  const r = measure(k, boxPart, "v");
  const s = r.subparts[0];
  expect(s.volume).toBeCloseTo(1000, 0);
  expect(s.bbox[0]).toBeCloseTo(10, 1);
  expect(s.triangleCount).toBeGreaterThan(0);
  // surfaceArea must be a real number from the INDEXED OCCT mesh (a 10mm cube = 600mm²),
  // not NaN — meshArea must honor mesh.indices, not assume a non-indexed soup.
  expect(Number.isFinite(s.surfaceArea)).toBe(true);
  expect(s.surfaceArea).toBeCloseTo(600, 0);
  // OCCT meshes each face on its own; the exact weld closes its seams, as the 3MF
  // writer's does, so the file a slicer reads is judged on this backend too.
  expect(s.watertight).toBe(true);
  expect(s.exportEdges).toEqual({ open: 0, nonManifold: 0, at: null });
  expect(s.holes).toBeNull();
  expect(r.overlaps).toEqual([]);
  expect(r.ok).toBe(true);
});

test("measure on OCCT filleted-box with minWall:true returns plausible minWall ≥ 5mm (not a fabricated sub-mm value)", () => {
  // filleted-box defaults: w:40 d:30 h:16 fillet:3 bore:8 (all material, no thin walls).
  // The OCCT mesh is INDEXED. On current (unfixed) code minWall fabricates a value like
  // ~0.017 by mixing unrelated vertices — a clear correctness failure.
  // After the fix, the real thinnest wall is the bore wall: bore radius=4mm, nearest
  // box edge = min(40/2, 30/2) - 4 = 15-4 = 11mm. Even conservatively, minWall must be ≥ 5.
  const r = measure(k, part, "box", {}, { minWall: true });
  const s = r.subparts[0];
  expect(Number.isFinite(s.minWall)).toBe(true);
  expect(s.minWall).toBeGreaterThanOrEqual(5);
});

test("gaps/nearMisses populate on OCCT (mesh-based, no Solid.intersect)", () => {
  const r = measure(k, gapPart, "v");
  expect(r.overlaps).toEqual([]);                    // intersect unavailable → skipped
  expect(r.nearMisses).toHaveLength(1);
  expect(r.nearMisses[0].distance).toBeCloseTo(0.2, 3);
  expect(r.nearMisses[0].at[0]).toBeCloseTo(10.1, 2);
});

test("OCCT: measure reports bounds and centerOfMass", () => {
  const s = measure(k, boxPart, "v").subparts[0];   // reuse this file's boxPart (a [0,0,0]-based box)
  expect(Array.isArray(s.bounds.min)).toBe(true);
  expect(Array.isArray(s.bounds.max)).toBe(true);
  expect(s.centerOfMass).toHaveLength(3);
  // centroid lies inside the bounds on every axis
  for (let i = 0; i < 3; i++) {
    expect(s.centerOfMass[i]).toBeGreaterThanOrEqual(s.bounds.min[i] - 1e-6);
    expect(s.centerOfMass[i]).toBeLessThanOrEqual(s.bounds.max[i] + 1e-6);
  }
});

test("OCCT: a filleted body welds closed and reads watertight", () => {
  const s = measure(k, part, "box").subparts[0];
  expect(s.exportEdges).toEqual({ open: 0, nonManifold: 0, at: null });
  expect(s.watertight).toBe(true);
});

test("OCCT: two boxes kissing along an edge are not watertight", () => {
  const kiss = {
    meta: { title: "Kiss", backend: "occt" }, defaults: {}, views: { v: { label: "V" } },
    parts: { a: { views: ["v"], build: (kk) => kk.union([
      kk.box({ min: [0, 0, 0], max: [10, 10, 10] }),
      kk.box({ min: [10, 10, 0], max: [20, 20, 10] }),
    ]) } },
  };
  const r = measure(k, kiss, "v");
  expect(r.subparts[0].exportEdges.nonManifold).toBeGreaterThan(0);
  expect(r.subparts[0].watertight).toBe(false);
  expect(r.ok).toBe(false);
});

test("a piece that is never printed is not judged on its exported mesh", () => {
  const ghost = { ...boxPart, parts: { a: { ...boxPart.parts.a, exportable: false } } };
  const s = measure(k, ghost, "v").subparts[0];
  expect(s.exportEdges).toBeNull();
  expect(s.watertight).toBeNull();
});
