// voronoiHoles on the exact backend: the web's rounded corners reach STEP as true circles.
// Its own file: OCCT and Manifold must not boot in one process.
import { expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing/occt.js";
import { profileArea, voronoiHoles } from "../src/framework/geometry/polygon.js";

test("a Voronoi web extrudes exactly and exports CIRCLE edges", async () => {
  const k = await bootOcctKernel();
  const outer = [[0, 0], [50, 0], [50, 30], [0, 30]];
  const holes = voronoiHoles(outer, { spacing: 10, rib: 1.5 });
  expect(holes.length).toBeGreaterThan(8);
  const solid = k.extrude({ profile: { outer, holes }, h: 2 });
  const area = 1500 - holes.reduce((s, h) => s + profileArea(h), 0);      // samples the arcs
  expect(solid.volume() / 2 / area).toBeCloseTo(1, 3);
  expect(new TextDecoder().decode(await k.toSTEP([{ name: "web", solid }]))).toMatch(/CIRCLE/);
});
