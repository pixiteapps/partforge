// k.loftSmooth({ path }) on the exact backend (OCCT only; never boot Manifold here).
import { beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { PATHS } from "./fixtures/path-lofts.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120_000);

test.each(Object.entries(PATHS))("%s lands on its exact volume and is a valid solid", (_, { opts, volume }) => {
  const s = k.loftSmooth(opts);
  expect(Math.abs(s.volume() / volume - 1)).toBeLessThan(0.005);
  expect(k._solidProblem(s)).toBe(null);
}, 20_000);

test("exports to STEP", async () => {
  const bytes = await k.toSTEP([{ name: "elbow", solid: k.loftSmooth(PATHS.elbow.opts) }]);
  expect(bytes.byteLength).toBeGreaterThan(10000);
}, 30_000);
