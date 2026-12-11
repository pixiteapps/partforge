import { describe, expect, test } from "vitest";
import { medianLab, rgbToLab } from "../src/framework/trace/lab.js";
import { NONE, absorb, cleanLabels, labelPixels, majority, regionsOf } from "../src/framework/trace/label-map.js";
import { paletteLab } from "../src/framework/trace/palette.js";
import { loadFixture, mapOf, rowsOf } from "./helpers/trace-fixtures.js";

const PALETTE = paletteLab([
  { name: "orange", hex: "#d9692a" }, { name: "cream", hex: "#f3e2a8" }, { name: "black", hex: "#17120f" }]);

/** A w×h map of `fill`, with `draw(x, y)` giving another label or undefined. */
function field(w, h, fill, draw) {
  const labels = new Uint8Array(w * h).fill(fill);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) labels[y * w + x] = draw(x, y) ?? fill;
  return { width: w, height: h, labels };
}

describe("trace colour map", () => {
  test("labelPixels picks the nearest palette colour and NONE outside the mask", () => {
    const { pixels, truth } = loadFixture("blurred");
    const map = labelPixels(rgbToLab(pixels), truth, PALETTE);
    const at = (x, y) => map.labels[y * 320 + x];
    expect(at(2, 2)).toBe(NONE);
    // Cell (11, 8) of the 14 px checker: (11 + 8) % 3 = 1 → cream. Its centre is (161, 119).
    expect(at(161, 119)).toBe(1);
    expect(at(161 + 14, 119)).toBe(2);
    expect(at(161 - 14, 119)).toBe(0);
  });

  test("regionsOf separates diagonal neighbours", () => {
    expect(regionsOf(mapOf(["0.", ".0"])).regions.filter((r) => r.label === 0)).toHaveLength(2);
    expect(regionsOf(mapOf(["0.", ".0"])).regions.filter((r) => r.label === NONE)).toHaveLength(2);
  });

  test("regionsOf reports area, box and an inside point", () => {
    const { ids, regions } = regionsOf(mapOf([
      "0000",
      "0110",
      "0110",
      "0000"]));
    const one = regions.find((r) => r.label === 1);
    expect(one).toMatchObject({ area: 4, minX: 1, minY: 1, maxX: 2, maxY: 2 });
    expect(ids[one.cy * 4 + one.cx]).toBe(one.id);
    expect(regions.find((r) => r.label === 0).area).toBe(12);
  });

  test("regionsOf reports width 2·r for a disc of radius r, within 1.5 px and 6%", () => {
    // The distance is a 3-4 chamfer (integers, so the same on every machine): up to 6%
    // short along a diagonal. And the disc is centred on a pixel, so an even width reads 1 low.
    for (const r of [4, 7, 10, 25]) {
      const map = field(80, 80, 0, (x, y) => ((x - 39.5) ** 2 + (y - 39.5) ** 2 <= r * r ? 1 : undefined));
      const disc = regionsOf(map).regions.find((g) => g.label === 1);
      expect(disc.widthPx).toBeLessThanOrEqual(2 * r);
      expect(disc.widthPx).toBeGreaterThanOrEqual(2 * r * 0.94 - 1.5);
    }
  });

  test("regionsOf reports the width of a stripe, the image border counted as a boundary", () => {
    const map = field(30, 30, 0, (x) => (x < 5 ? 1 : undefined));
    expect(regionsOf(map).regions.find((g) => g.label === 1).widthPx).toBe(5);
  });

  test("absorb gives a speck to the neighbour with the longer shared boundary", () => {
    const map = mapOf([
      "0001",
      "0201",
      "0001"]);
    const { ids, regions } = regionsOf(map);
    const speck = regions.find((r) => r.label === 2);
    expect(rowsOf(absorb(map, ids, [speck.id]))).toEqual(["0001", "0001", "0001"]);
  });

  test("absorb: a tie goes to the lower label, and NONE is taken only when nothing else touches", () => {
    const tie = mapOf(["121", "000"]);
    const a = regionsOf(tie);
    // The 2 touches label 1 on two sides (two regions of it) and label 0 below: 1 wins on length.
    expect(rowsOf(absorb(tie, a.ids, [a.regions.find((r) => r.label === 2).id]))[0]).toBe("111");
    const even = mapOf(["0.", "21", ".."]);
    const b = regionsOf(even);
    expect(rowsOf(absorb(even, b.ids, [b.regions.find((r) => r.label === 2).id]))[1]).toBe("01");
    const alone = mapOf(["...", ".2.", "..."]);
    const c = regionsOf(alone);
    expect(rowsOf(absorb(alone, c.ids, [c.regions.find((r) => r.label === 2).id]))[1]).toBe("...");
  });

  test("majority removes a lone pixel, never changes NONE and never makes NONE", () => {
    const map = mapOf([
      "0000.",
      "0100.",
      "0000.",
      "0000."]);
    expect(rowsOf(majority(map, 3))).toEqual(["0000.", "0000.", "0000.", "0000."]);
    const edge = mapOf(["0....", "....."]);
    expect(rowsOf(majority(edge, 3))).toEqual(rowsOf(edge));
  });

  test("majority changes nothing outside `within`", () => {
    const map = mapOf(["01000", "00000", "00010", "00000"]);
    const within = { width: 5, height: 4, bits: new Uint8Array(20) };
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) within.bits[y * 5 + x] = 1;
    expect(rowsOf(majority(map, 3, within))).toEqual(["00000", "00000", "00010", "00000"]);
  });

  test("cleanLabels removes a 2 px speck and a 2 px-wide bridge at minFeaturePx 4, and keeps a 6 px square", () => {
    const map = field(40, 24, 0, (x, y) => {
      if (x >= 4 && x < 10 && y >= 4 && y < 10) return 1;            // 6 px square
      if (x >= 24 && x < 30 && y >= 4 && y < 10) return 1;           // another
      if (x >= 10 && x < 24 && y >= 6 && y < 8) return 1;            // a 2 px bridge between them
      if (x >= 20 && x < 22 && y >= 16 && y < 18) return 2;          // a 2 px speck
      return undefined;
    });
    const out = cleanLabels(map, 4);
    const at = (x, y) => out.labels[y * 40 + x];
    expect(at(21, 17)).toBe(0);
    expect(at(16, 6)).toBe(0);
    expect(at(6, 6)).toBe(1);
    expect(at(26, 6)).toBe(1);
    expect(regionsOf(out).regions.filter((r) => r.label === 1)).toHaveLength(2);
  });

  const cleaned = () => {
    const { pixels, truth } = loadFixture("blurred");
    const map = labelPixels(medianLab(rgbToLab(pixels)), truth, PALETTE);
    return { map, out: cleanLabels(map, 6) };
  };

  test("cleanLabels leaves no coloured region with widthPx < minFeaturePx", () => {
    const { out } = cleaned();
    const thin = regionsOf(out).regions.filter((r) => r.label !== NONE && r.widthPx < 6);
    expect(thin).toEqual([]);
  });

  test("cleanLabels never moves the subject's edge", () => {
    const { map, out } = cleaned();
    let moved = 0;
    for (let i = 0; i < map.labels.length; i++) if ((map.labels[i] === NONE) !== (out.labels[i] === NONE)) moved++;
    expect(moved).toBe(0);
  });

  test("cleanLabels gives a part too thin for any colour to NONE", () => {
    const map = field(30, 20, NONE, (x, y) => (y === 10 && x > 3 && x < 26 ? 0 : undefined));   // a 1 px line
    expect(regionsOf(cleanLabels(map, 4)).regions.every((r) => r.label === NONE)).toBe(true);
  });

  test("cleanLabels is unchanged by a second call", () => {
    const { out } = cleaned();
    expect(rowsOf(cleanLabels(out, 6))).toEqual(rowsOf(out));
  });

  test("cleanLabels at minFeaturePx 1 or under changes nothing", () => {
    const map = mapOf(["010", "000"]);
    expect(rowsOf(cleanLabels(map, 1))).toEqual(rowsOf(map));
  });
});
