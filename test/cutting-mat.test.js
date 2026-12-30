// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import * as THREE from "three";
import { createCuttingMat, matSpec } from "../src/framework/cutting-mat.js";
import { makeNumeric } from "../src/framework/panel/widgets/numeric.js";

describe("matSpec", () => {
  test("picks the first set size the part covers no more than nine tenths of", () => {
    expect(matSpec(70).size).toBe(100);
    expect(matSpec(90).size).toBe(100);
    expect(matSpec(91).size).toBe(150);
    expect(matSpec(8).size).toBe(10);
    expect(matSpec(2500).size).toBe(3000);
  });
  test("goes up 50 mm at a time to 300 mm, then 100 at a time to a metre", () => {
    const sizes = new Set();
    for (let mm = 45; mm <= 900; mm++) sizes.add(matSpec(mm).size);
    expect([...sizes]).toEqual([50, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 900, 1000]);
  });
  test("rules inches on their own ladder and reports millimetres", () => {
    const s = matSpec(160, "in");
    expect(s).toMatchObject({ units: "in", size: 8, cell: 0.5, major: 2 });
    expect(s.sizeMm).toBeCloseTo(203.2);
  });
  test("every size is ruled in whole cells, with two to seven numbered steps", () => {
    for (const units of ["mm", "in"]) for (let mm = 1; mm < 20000; mm *= 1.07) {
      const { size, cell, major, sizeMm } = matSpec(mm, units);
      expect(sizeMm * 0.9).toBeGreaterThanOrEqual(mm - 1e-9);
      for (const ratio of [size / cell, size / major, major / cell]) expect(Math.abs(ratio - Math.round(ratio))).toBeLessThan(1e-9);
      expect(size / major).toBeGreaterThanOrEqual(2 - 1e-9);
      expect(size / major).toBeLessThanOrEqual(7);
    }
  });
  test("survives an empty or broken footprint", () => {
    for (const bad of [0, -5, NaN, Infinity, undefined]) expect(matSpec(bad).size).toBe(10);
  });
});

test("the mat goes up a size while a part grows, and down only on a fit that may shrink", () => {
  const mat = createCuttingMat({ theme: "light" });
  mat.fit(70);
  expect(mat.fit(170, { shrink: false })).toBe(true);
  expect(mat.spec.size).toBe(200);
  expect(mat.fit(70, { shrink: false })).toBe(false);
  expect(mat.spec.size).toBe(200);
  mat.fit(70);
  expect(mat.spec.size).toBe(100);
  mat.setUnits("in");
  expect(mat.spec).toMatchObject({ units: "in", size: 4 });
  mat.dispose();
});

// The part's surface is pushed back in depth for its edge lines, so a floor drawn
// after it (three's transparent list) and depth-tested shows along its base.
test("the mat paints before the part and is never depth-tested against it", () => {
  const mat = createCuttingMat();
  expect(mat.object.material).toMatchObject({ transparent: false, depthTest: false, depthWrite: false, blending: THREE.CustomBlending });
  expect(mat.object.renderOrder).toBeLessThan(0);
  mat.dispose();
});

test("a slider tells the CSS how full its track is, wherever the value came from", () => {
  const params = { a: 25 };
  const w = makeNumeric({ type: "slider", key: "a", label: "A", min: 0, max: 100, step: 1 }, params, { onChange() {}, onCommit() {} });
  const slider = w.el.querySelector("input[type=range]"), box = w.el.querySelector("input.num");
  const fill = () => slider.style.getPropertyValue("--fill");
  expect(fill()).toBe("25%");
  slider.value = "60"; slider.dispatchEvent(new Event("input"));
  expect(fill()).toBe("60%");
  box.value = "400"; box.dispatchEvent(new Event("input"));
  expect(fill()).toBe("100%");
  params.a = 10; w.sync();
  expect(fill()).toBe("10%");
});
