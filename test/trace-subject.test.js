import { describe, expect, test } from "vitest";
import { applyAlpha, maskFromOutline, maskFromPixels, refineSubject } from "../src/framework/trace/subject.js";
import { countBits, dilate, erode, fillHoles, largestPiece } from "../src/framework/trace/morph.js";
import { fullMask, iou, loadFixture, maskAsPixels, solid } from "./helpers/trace-fixtures.js";

const bit = (m, x, y) => m.bits[y * m.width + x];

describe("trace morphology", () => {
  const dot = { width: 21, height: 21, bits: new Uint8Array(441) };
  dot.bits[10 * 21 + 10] = 1;

  test("dilate grows one pixel to a disc and erode takes it back to nothing", () => {
    const d = dilate(dot, 3);
    expect(bit(d, 13, 10)).toBe(1);
    expect(bit(d, 14, 10)).toBe(0);
    expect(bit(d, 13, 13)).toBe(0);
    expect(countBits(erode(d, 3))).toBe(1);
  });

  test("largestPiece keeps the bigger of two pieces; fillHoles fills a ring", () => {
    const m = { width: 9, height: 5, bits: new Uint8Array(45) };
    for (const [x, y] of [[0, 0], [4, 1], [5, 1], [6, 1], [4, 2], [6, 2], [4, 3], [5, 3], [6, 3]]) m.bits[y * 9 + x] = 1;
    const big = largestPiece(m);
    expect(countBits(big)).toBe(8);
    expect(bit(big, 0, 0)).toBe(0);
    expect(bit(fillHoles(big), 5, 2)).toBe(1);
  });
});

describe("trace subject mask", () => {
  test("maskFromOutline fills a triangle", () => {
    const m = maskFromOutline(100, 100, [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9]]);
    expect(bit(m, 20, 20)).toBe(1);
    expect(bit(m, 80, 80)).toBe(0);
    expect(countBits(m)).toBeGreaterThan(3000);
    expect(countBits(m)).toBeLessThan(3400);
  });

  test("maskFromOutline clamps points outside 0..1", () => {
    const m = maskFromOutline(50, 50, [[-2, -2], [3, -2], [3, 3], [-2, 3]]);
    expect(countBits(m)).toBe(2500);
  });

  test("maskFromOutline fills a bow-tie even-odd and does not throw", () => {
    const m = maskFromOutline(100, 100, [[0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]]);
    expect(bit(m, 20, 50)).toBe(1);
    expect(bit(m, 80, 50)).toBe(1);
    expect(bit(m, 50, 20)).toBe(0);
  });

  test("maskFromPixels takes pixels lighter than mid-grey", () => {
    const { truth } = loadFixture("flat");
    expect(iou(maskFromPixels(maskAsPixels(truth)), truth)).toBe(1);
  });

  test("applyAlpha clears every pixel under alpha 128", () => {
    const { pixels } = loadFixture("cutout");
    const m = applyAlpha(fullMask(pixels), pixels);
    expect(iou(m, loadFixture("flat").truth)).toBeGreaterThan(0.99);
  });

  const LOOSE = (truth) => dilate(truth, 18);          // a rough outline: 18 px too generous everywhere

  test.each(["flat", "blurred"])("refineSubject recovers %s from a loose limit", (name) => {
    const { pixels, truth } = loadFixture(name);
    const got = iou(refineSubject(pixels, LOOSE(truth)), truth);
    console.log(`refine ${name}: IoU ${got.toFixed(4)} (limit ${iou(LOOSE(truth), truth).toFixed(4)})`);
    expect(got).toBeGreaterThanOrEqual(0.95);
  });

  test("refineSubject on shared does not get worse than the limit", () => {
    const { pixels, truth } = loadFixture("shared");
    const limit = LOOSE(truth);
    const got = iou(refineSubject(pixels, limit), truth);
    console.log(`refine shared: IoU ${got.toFixed(4)} (limit ${iou(limit, truth).toFixed(4)})`);
    expect(got).toBeGreaterThanOrEqual(iou(limit, truth));
  });

  test.each(["flat", "blurred", "shared"])("refineSubject recovers %s from a plain box round it", (name) => {
    const { pixels, truth } = loadFixture(name);
    const { width, height } = truth;
    let x0 = width, x1 = 0, y0 = height, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!truth.bits[y * width + x]) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const pad = 0.12;
    const box = maskFromOutline(width, height, [
      [x0 / width - pad, y0 / height - pad], [x1 / width + pad, y0 / height - pad],
      [x1 / width + pad, y1 / height + pad], [x0 / width - pad, y1 / height + pad]]);
    expect(iou(refineSubject(pixels, box), truth)).toBeGreaterThan(0.95);
  });

  // A drawn scene: discs or a ring on a two-tone ground, soft-edged like a photo.
  const scene = (w, h, inside) => {
    const px = solid(w, h);
    const truth = { width: w, height: h, bits: new Uint8Array(w * h) };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const rgb = inside(x + 0.5, y + 0.5);
      if (rgb) truth.bits[y * w + x] = 1;
      const t = (x + y) / (w + h), wob = 6 * Math.sin(x / 7) * Math.cos(y / 9);
      px.data.set(rgb ?? [120 + 8 * t + wob, 130 - 6 * t + wob, 140 + wob], (y * w + x) * 4);
    }
    return { px, truth };
  };
  const BOX = [[0.04, 0.04], [0.96, 0.04], [0.96, 0.96], [0.04, 0.96]];

  test("refineSubject keeps a second, smaller piece of the subject", () => {
    const disc = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
    const { px, truth } = scene(240, 160, (x, y) => (disc(x, y, 75, 80, 45) ? [210, 60, 40] : disc(x, y, 180, 80, 22) ? [210, 60, 40] : null));
    const got = refineSubject(px, maskFromOutline(240, 160, BOX));
    expect(iou(got, truth)).toBeGreaterThan(0.93);
    expect(bit(got, 180, 80)).toBe(1);
  });

  test("refineSubject keeps a real opening in the subject", () => {
    const { px, truth } = scene(200, 200, (x, y) => {
      const d = Math.sqrt((x - 100) ** 2 + (y - 100) ** 2);
      return d < 70 && d > 35 ? [40, 90, 200] : null;
    });
    const got = refineSubject(px, maskFromOutline(200, 200, BOX));
    expect(bit(got, 100, 100)).toBe(0);
    expect(bit(got, 100, 48)).toBe(1);
    expect(iou(got, truth)).toBeGreaterThan(0.93);
  });

  test("refineSubject never returns a pixel outside the limit", () => {
    const { pixels, truth } = loadFixture("blurred");
    const limit = LOOSE(truth);
    const got = refineSubject(pixels, limit);
    for (let i = 0; i < got.bits.length; i++) if (got.bits[i]) expect(limit.bits[i]).toBe(1);
  });

  test("refineSubject is the same twice", () => {
    const { pixels, truth } = loadFixture("blurred");
    const limit = LOOSE(truth);
    expect(iou(refineSubject(pixels, limit), refineSubject(pixels, limit))).toBe(1);
  });

  test("refineSubject returns the limit when the limit is the whole image", () => {
    const { pixels } = loadFixture("flat");
    expect(countBits(refineSubject(pixels, fullMask(pixels)))).toBe(pixels.width * pixels.height);
  });
});
