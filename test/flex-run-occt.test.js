// test/flex-run.test.js's shapes on OCCT's indexed meshes. OCCT must boot alone (never
// with Manifold).
import { beforeAll, expect, it } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { flexRoot } from "../src/framework/oracle/flex-root.js";
import { FLEX_SHAPES } from "./fixtures/flex-shapes.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120000);

it.each(FLEX_SHAPES)("%s (OCCT)", (_name, build, tilt, length) => {
  const r = flexRoot(build(k).toMesh(), ["Arm"]);
  expect(r.attached).toBe(true);
  // OCCT fuses a face flush with the body's into one, under one label: a member missing
  // its underside leans a few degrees (the clip on the lower body, flush at the bed).
  expect(Math.abs(r.tilt - tilt)).toBeLessThan(8);
  expect(Math.abs(r.length - length)).toBeLessThan(0.1);
});

it("known limit: a stub that lost its flush underside leans, well short of standing (OCCT)", () => {
  const r = flexRoot(k.union([
    k.box({ min: [-10, 0, 0], max: [10, 10, 6] }).label("Base"),
    k.box({ min: [-10, -4, 0], max: [10, 1, 2] }).label("Arm"),
  ]).toMesh(), ["Arm"]);
  expect(r.tilt).toBeLessThan(20);
});
