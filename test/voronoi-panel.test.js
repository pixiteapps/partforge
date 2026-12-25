// The flat-patterns reference part (src/parts/voronoi-panel.js), the guide's worked example
// in "Flat patterns: Voronoi and honeycomb".
import { beforeAll, expect, test } from "vitest";
import part from "../src/parts/voronoi-panel.js";
import { bootManifoldKernel, measure } from "../src/testing.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lintPart } from "../src/lint.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

test("lints clean", () => {
  const r = lintPart(part);
  expect(r.errors).toEqual([]);
  expect(r.warnings).toEqual([]);
});

test("verify passes at defaults", () => {
  expect(verify(k, part).ok).toBe(true);
});

test("the honeycomb, sharp corners and the crowded extremes all build watertight", () => {
  for (const params of [{ randomness: 0 }, { round: 0, randomness: 100 }, { width: 50, height: 40, inset: 15, spacing: 8 }, { spacing: 25, round: 4, rib: 4 }]) {
    const r = measure(k, part, "panel", params);
    expect(r.subparts[0].watertight, JSON.stringify(params)).toBe(true);
    expect(r.warnings ?? [], JSON.stringify(params)).toEqual([]);
  }
});
