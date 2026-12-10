import { describe, expect, test } from "vitest";
import { boxBlur, downscale, labOfHex, labToHex, medianLab, rgbToLab, sharpness } from "../src/framework/trace/lab.js";
import { kmeans, prng } from "../src/framework/trace/kmeans.js";
import { solid } from "./helpers/trace-fixtures.js";

describe("trace colour maths", () => {
  test("labOfHex matches known values", () => {
    expect(labOfHex("#ffffff")[0]).toBeCloseTo(100, 1);
    const [L, a, b] = labOfHex("#ff0000");
    expect([L, a, b].map((v) => Math.round(v))).toEqual([53, 80, 67]);
  });

  test("labToHex is the inverse of labOfHex", () => {
    for (const hex of ["#d9692a", "#f3e2a8", "#17120f", "#000000", "#ffffff"]) {
      expect(labToHex(labOfHex(hex))).toBe(hex);
    }
  });

  test("rgbToLab gives three floats a pixel", () => {
    const img = rgbToLab(solid(4, 3, [255, 0, 0]));
    expect(img.lab).toHaveLength(36);
    expect(Math.round(img.lab[0])).toBe(53);
  });

  test("downscale caps the longer side and keeps the ratio", () => {
    const out = downscale(solid(3000, 1500), 1024);
    expect([out.width, out.height]).toEqual([1024, 512]);
    expect([...out.data.slice(0, 4)]).toEqual([120, 60, 30, 255]);
  });

  test("downscale returns the input object when it already fits", () => {
    const px = solid(1024, 700);
    expect(downscale(px, 1024)).toBe(px);
  });

  test("medianLab removes one stray pixel and keeps an edge where it is", () => {
    const px = solid(8, 8, [0, 0, 0]);
    for (let y = 0; y < 8; y++) for (let x = 4; x < 8; x++) px.data.set([255, 255, 255], (y * 8 + x) * 4);
    px.data.set([255, 255, 255], (3 * 8 + 1) * 4);                // a stray white pixel in the black half
    const out = medianLab(rgbToLab(px));
    expect(out.lab[(3 * 8 + 1) * 3]).toBeCloseTo(0, 3);
    expect(out.lab[(3 * 8 + 3) * 3]).toBeCloseTo(0, 3);
    expect(out.lab[(3 * 8 + 4) * 3]).toBeCloseTo(100, 1);
  });

  test("boxBlur keeps a constant field constant", () => {
    const out = boxBlur(new Float32Array(30).fill(2), 6, 5, 2);
    for (const v of out) expect(v).toBeCloseTo(2, 5);
  });

  test("sharpness is higher on a checker than on a flat field", () => {
    const px = solid(40, 20, [0, 0, 0]);
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) if ((x + y) % 2) px.data.set([255, 255, 255], (y * 40 + x) * 4);
    }
    const s = sharpness(px);
    expect(s[10 * 40 + 8]).toBeGreaterThan(s[10 * 40 + 34] + 1);
  });

  test("prng is a fixed sequence in 0..1", () => {
    const a = prng(5), b = prng(5);
    const xs = [a(), a(), a()];
    expect(xs).toEqual([b(), b(), b()]);
    for (const x of xs) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1); }
  });

  test("kmeans is the same twice and separates two clusters", () => {
    const rand = prng(3);
    const n = 200, pts = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const c = i < 100 ? 0 : 50;
      for (let d = 0; d < 3; d++) pts[i * 3 + d] = c + rand() * 4;
    }
    const one = kmeans(pts, 3, 2, { seed: 1 });
    const two = kmeans(pts, 3, 2, { seed: 1 });
    expect([...one.centers]).toEqual([...two.centers]);
    const first = one.assign[0];
    for (let i = 0; i < n; i++) expect(one.assign[i]).toBe(i < 100 ? first : 1 - first);
  });
});
