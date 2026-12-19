// The OCCT half of test/path-profile-stroke.test.js — its own file because OCCT and
// Manifold must not boot in the same process.
import { beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import { pathProfile } from "../src/framework/geometry/polygon.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); });

test("a butt stroke of a 10 mm line at width 2 extrudes to 60 mm³ on OCCT", () => {
  const st = () => pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
  expect(k.extrude({ profile: st(), h: 3 }).volume()).toBeCloseTo(60, 6);
  expect(k.prism({ points: st().outer, h: 3 }).volume()).toBeCloseTo(60, 6);
  expect(k.shape2d(st()).extrude({ h: 3 }).volume()).toBeCloseTo(60, 6);
});

test("a stroked arc keeps true circles in STEP", async () => {
  const solid = k.extrude({ profile: pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).stroke(1, { cap: "butt" }), h: 2 });
  expect(solid.volume()).toBeCloseTo(Math.PI * 5 * 1 * 2, 4);
  const step = new TextDecoder().decode(await k.toSTEP([{ name: "s", solid }]));
  expect(step).toMatch(/CIRCLE/);
});

test("prism refuses a stroke's region by name on OCCT too", () => {
  const region = pathProfile([0, 0]).lineTo([10, 0]).stroke(1);
  expect(() => k.prism({ points: region, h: 2 }))
    .toThrow("prism: points is a region { outer, holes } — pass region.outer, or use k.extrude({ profile }) for a region");
});
