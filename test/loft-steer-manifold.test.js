// Steered loftSmooth on the mesh backend. The volumes are the parity anchors shared with
// test/loft-steer-occt.test.js (one kernel per process, so each file holds the literals).
import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { STEERED } from "./fixtures/steered-lofts.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

test.each(Object.entries(STEERED))("%s is watertight, in band, and unions onto a plate", (_, { opts, volume }) => {
  const s = k.loftSmooth(opts);
  expect(Math.abs(s.volume() / volume - 1)).toBeLessThan(0.005);
  const plate = k.box({ min: [-30, -30, -5], max: [30, 30, 0] });
  expect(plate.union(s).volume()).toBeCloseTo(plate.volume() + s.volume(), 0);
});

test("a low stations count keeps the steering", () => {
  for (const name of ["wall", "guides", "bunched guide points"]) {
    const { opts, volume } = STEERED[name];
    expect(Math.abs(k.loftSmooth({ ...opts, stations: 2 }).volume() / volume - 1), name).toBeLessThan(0.02);
  }
});

test("an unsteered loft is unchanged by the new options being absent", () => {
  const { sections } = STEERED.wall.opts;
  const a = k.loftSmooth({ sections }), b = k.loftSmooth({ sections, startTangent: undefined, guides: undefined });
  expect(b.volume()).toBe(a.volume());
});
