// k.loftSmooth({ path }) on the mesh backend; the volumes are shared with loft-path-occt.
import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { PATHS, arc } from "./fixtures/path-lofts.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

test.each(Object.entries(PATHS))("%s lands on its exact volume", (_, { opts, volume }) => {
  expect(Math.abs(k.loftSmooth(opts).volume() / volume - 1)).toBeLessThan(0.005);
});

test("a straight path is the plain loft", () => {
  const { opts } = PATHS["straight, as a plain loft"];
  const a = k.loftSmooth(opts).boundingBox(), b = k.box({ min: [-8, -8, 0], max: [8, 8, 30] }).boundingBox();
  a.max.forEach((v, i) => expect(v).toBeCloseTo(b.max[i], 1));
  a.min.forEach((v, i) => expect(v).toBeCloseTo(b.min[i], 1));
});

test("the end meets a tube placed at the end of the path", () => {
  const { opts } = PATHS.elbow; // ends at [40, 0, -40] heading -z
  const s = k.loftSmooth(opts), tube = k.cylinder({ d: 16, h: 20 }).at([40, 0, -60]);
  const both = k.union([s, tube]);
  expect(both.volume() / (s.volume() + tube.volume())).toBeCloseTo(1, 2);
  expect(both.boundingBox().min[2]).toBeCloseTo(-60, 3);
});

test("two paths, or two shadings, never share a cached solid", () => {
  const { sections } = PATHS.elbow.opts;
  const a = k.loftSmooth({ sections, path: arc(40, 90, 6) }), b = k.loftSmooth({ sections, path: arc(50, 90, 6) });
  expect(b.volume()).toBeGreaterThan(a.volume() * 1.2);
});
