import { describe, expect, test } from "vitest";
import { applyEdit, validateEdit } from "../src/framework/trace/edits.js";
import { traceImage } from "../src/framework/trace/index.js";
import { traceOutlines } from "../src/framework/trace/outline.js";
import { normalizeRecipe } from "../src/framework/trace/recipe.js";
import { fullMask, loadFixture, mapOf, maskAsPixels, rowsOf, segmentPairing, shapeArea, solid } from "./helpers/trace-fixtures.js";

const COLORS = [{ name: "a", hex: "#000000" }, { name: "b", hex: "#ffffff" }, { name: "c", hex: "#ff0000" }];
const ctxFor = (map, extra = {}) => ({ colors: COLORS, mmPerPx: 1, alpha: fullMask(map), ...extra });
const apply = (rows, edit, extra) => {
  const map = mapOf(rows);
  const got = applyEdit(map, edit, ctxFor(map, extra));
  return { rows: rowsOf(got.map), changed: got.changed, reason: got.reason };
};
// A place as fractions: the centre of cell (x, y) of a w×h map.
const at = (x, y, w, h) => [(x + 0.5) / w, (y + 0.5) / h];

const TWO = [
  "000111",
  "000111",
  "000111",
  "000111",
];

describe("trace edits", () => {
  test("recolor at a point changes that region only", () => {
    const rows = ["0011", "0011", "1100", "1100"];
    const got = apply(rows, { op: "recolor", at: at(0, 0, 4, 4), to: "c" });
    expect(got.rows).toEqual(["2211", "2211", "1100", "1100"]);
    expect(got.changed).toBe(4);
  });

  test("recolor to the colour a region already has changes nothing and says so", () => {
    const got = apply(TWO, { op: "recolor", at: at(0, 0, 6, 4), to: "a" });
    expect(got.changed).toBe(0);
    expect(got.reason).toMatch(/already "a"/);
  });

  test("recolor within an outline splits a region", () => {
    const got = apply(TWO, { op: "recolor", within: [[0, 0], [1, 0], [1, 0.5], [0, 0.5]], to: "c" });
    expect(got.rows).toEqual(["222222", "222222", "000111", "000111"]);
    expect(got.changed).toBe(12);
  });

  test("recolor within leaves NONE pixels alone", () => {
    const got = apply(["0..1", "0..1"], { op: "recolor", within: [[0, 0], [1, 0], [1, 1], [0, 1]], to: "c" });
    expect(got.rows).toEqual(["2..2", "2..2"]);
  });

  test("erase at a point removes that region; erase within removes pixels", () => {
    expect(apply(TWO, { op: "erase", at: at(5, 0, 6, 4) }).rows).toEqual(["000...", "000...", "000...", "000..."]);
    expect(apply(TWO, { op: "erase", within: [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]] }).rows)
      .toEqual(["...111", "...111", "000111", "000111"]);
  });

  test("erase at a NONE pixel is skipped with 'use fill'", () => {
    const got = apply(["0..1", "0..1"], { op: "erase", at: at(1, 0, 4, 2) });
    expect(got.changed).toBe(0);
    expect(got.reason).toBe("nothing there; use fill");
    expect(apply(["0..1", "0..1"], { op: "recolor", at: at(1, 0, 4, 2), to: "c" }).reason).toBe("nothing there; use fill");
  });

  const HOLE = [
    ".......",
    ".00000.",
    ".0...0.",
    ".0...0.",
    ".00000.",
    ".......",
  ];

  test("fill at a hole fills it; fill at the outside is skipped", () => {
    const got = apply(HOLE, { op: "fill", at: at(3, 2, 7, 6), to: "b" });
    expect(got.rows).toEqual([".......", ".00000.", ".01110.", ".01110.", ".00000.", "......."]);
    expect(got.changed).toBe(6);
    const outside = apply(HOLE, { op: "fill", at: at(0, 0, 7, 6), to: "b" });
    expect(outside.changed).toBe(0);
    expect(outside.reason).toBe("that is the outside, not a hole; use within");
    expect(apply(HOLE, { op: "fill", at: at(1, 1, 7, 6), to: "b" }).reason).toMatch(/already coloured; use recolor/);
  });

  test("fill within adds to the subject and leaves coloured pixels alone", () => {
    const got = apply(HOLE, { op: "fill", within: [[0, 0], [1, 0], [1, 0.5], [0, 0.5]], to: "c" });
    expect(got.rows).toEqual(["2222222", "2000002", "2022202", ".0...0.", ".00000.", "......."]);
  });

  test("fill never sets a transparent pixel", () => {
    const map = mapOf(HOLE);
    const alpha = fullMask(map);
    alpha.bits[2 * 7 + 3] = 0;
    const got = applyEdit(map, { op: "fill", at: at(2, 2, 7, 6), to: "b" }, ctxFor(map, { alpha }));
    expect(rowsOf(got.map)[2]).toBe(".01.10.");
    expect(got.changed).toBe(5);
  });

  // 16×14: a wide ground of colour 0, a 4×4 square of 1, one speck of 1 and one of 2.
  const SPECKS = Array.from({ length: 14 }, (_, y) => Array.from({ length: 16 }, (_, x) => {
    if (y === 1 && x === 1) return "1";
    if (y === 1 && x === 14) return "2";
    return x >= 6 && x < 10 && y >= 8 && y < 12 ? "1" : "0";
  }).join(""));
  const GROUND = "0".repeat(16);

  test("despeckle gives every narrow region to its neighbour", () => {
    const got = apply(SPECKS, { op: "despeckle", belowMm: 2 });
    expect(got.rows[1]).toBe(GROUND);
    expect(got.rows[9]).toBe(SPECKS[9]);
    expect(got.changed).toBe(2);
  });

  test("despeckle with a colour leaves other colours' specks", () => {
    const got = apply(SPECKS, { op: "despeckle", belowMm: 2, color: "b" });
    expect(got.rows[1]).toBe("00000000000000" + "20");
    expect(got.changed).toBe(1);
  });

  test("despeckle measures in millimetres", () => {
    const none = apply(SPECKS, { op: "despeckle", belowMm: 2 }, { mmPerPx: 4 });
    expect(none.changed).toBe(0);
    expect(none.reason).toBe("no region is narrower than 2 mm");
    expect(apply(SPECKS, { op: "despeckle", belowMm: 16 }, { mmPerPx: 4 }).changed).toBe(18);
  });

  test("smooth takes a lone pixel; inside an outline it leaves the rest", () => {
    const all = apply(SPECKS, { op: "smooth", byMm: 3 });
    expect(all.rows[1]).toBe(GROUND);
    const left = apply(SPECKS, { op: "smooth", byMm: 3, within: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] });
    expect(left.rows[1]).toBe("00000000000000" + "20");
  });

  test("merge leaves no pixel of `from`", () => {
    const got = apply(SPECKS, { op: "merge", from: "b", to: "c" });
    expect(got.rows.join("")).not.toMatch(/1/);
    expect(got.changed).toBe(17);
  });

  test("an unknown colour name is refused naming the palette", () => {
    expect(() => validateEdit({ op: "recolor", at: [0.5, 0.5], to: "pink" }, COLORS))
      .toThrow('trace: edit recolor: there is no colour "pink"; the colours are a, b, c');
    expect(() => validateEdit({ op: "merge", from: "a", to: "zz" }, COLORS)).toThrow(/no colour "zz"/);
    expect(() => validateEdit({ op: "despeckle", belowMm: 1, color: "zz" }, COLORS)).toThrow(/no colour "zz"/);
  });

  test.each([
    [{ op: "paint" }, /^trace: edit paint: there is no such edit; the edits are recolor, erase, fill, despeckle, smooth, merge/],
    [{ op: "recolor", to: "a" }, /^trace: edit recolor: needs a place: `at` \(one point\) or `within` \(an outline\)/],
    [{ op: "recolor", at: [0.5, 0.5], within: [[0, 0], [1, 0], [1, 1]], to: "a" }, /^trace: edit recolor: takes `at` or `within`, not both/],
    [{ op: "recolor", at: [0.5], to: "a" }, /^trace: edit recolor: `at` is \[0\.5\]; a place is x,y as fractions/],
    [{ op: "recolor", at: [1.5, 0.5], to: "a" }, /^trace: edit recolor: `at` is \[1\.5,0\.5\], outside the image/],
    [{ op: "recolor", at: [0.5, 0.5] }, /^trace: edit recolor: needs `to`, the colour/],
    [{ op: "erase", within: [[0, 0], [1, 1]] }, /^trace: edit erase: `within` has 2 points; an outline needs at least 3/],
    [{ op: "fill", at: [0.5, 0.5] }, /^trace: edit fill: needs `to`/],
    [{ op: "despeckle" }, /^trace: edit despeckle: needs `belowMm`, a size in millimetres over 0/],
    [{ op: "smooth", byMm: 0 }, /^trace: edit smooth: needs `byMm`, a size in millimetres over 0/],
    [{ op: "merge", from: "a", to: "a" }, /^trace: edit merge: `from` and `to` are both "a"/],
    [{ op: "merge", from: "a" }, /^trace: edit merge: needs `from` and `to`/],
    [{ op: "erase", at: [0.5, 0.5], to: "a" }, /^trace: edit erase: has an unknown key "to"/],
  ])("refuses %j", (edit, re) => {
    expect(() => validateEdit(edit, COLORS)).toThrow(re);
  });

  test("a recipe with a malformed edit is refused by normalizeRecipe, with the edit's number", () => {
    expect(() => normalizeRecipe({ source: "a.png", colors: COLORS, edits: [{ op: "erase", at: [0.5, 0.5] }, { op: "paint" }] }))
      .toThrow(/^trace: edit 2 \(paint\): there is no such edit/);
  });
});

describe("edits through traceImage", () => {
  const flat = loadFixture("flat");
  const FLAT = [{ name: "red", hex: "#e02020" }, { name: "white", hex: "#ffffff" }, { name: "blue", hex: "#2030d0" }];
  const recipeFor = (edits, extra = {}) => normalizeRecipe({
    source: "flat.png", sourceHash: "x", colors: FLAT, subject: { mask: "m.png" }, widthMm: 80, edits, ...extra });
  const mask = { maskPixels: maskAsPixels(flat.truth) };
  const CENTRE = [0.5, 0.5];

  test("traceImage replays edits in order, reports a skipped edit and keeps it in the recipe", () => {
    const edits = [
      { op: "recolor", at: CENTRE, to: "blue" },          // the white square becomes blue
      { op: "erase", at: [0.01, 0.01] },                   // outside the subject: skipped
      { op: "recolor", at: CENTRE, to: "red" },            // now the square is red, one with the red disc
    ];
    const r = traceImage(flat.pixels, recipeFor(edits), mask);
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "red", "blue"]);
    expect(r.palette.find((c) => c.name === "red").regions).toBe(1);
    expect(r.skipped).toEqual([{ index: 1, edit: edits[1], reason: "nothing there; use fill" }]);
    expect(r.recipe.edits).toEqual(edits);
    expect(r.warnings.join("\n")).toMatch(/colour "white" has no regions after the edits and was left out/);
  });

  test("with no edits nothing is skipped", () => {
    const r = traceImage(flat.pixels, recipeFor([]), mask);
    expect(r.skipped).toEqual([]);
    expect(r.lastEdit).toBeNull();
  });

  test("lastEdit reports what the last edit changed, or null when it was skipped", () => {
    const joined = traceImage(flat.pixels, recipeFor([{ op: "recolor", at: CENTRE, to: "red" }]), mask);
    expect(joined.lastEdit).toEqual({ index: 0, changed: 1592, regionsBefore: 3, regionsAfter: 2 });
    const skipped = traceImage(flat.pixels, recipeFor([{ op: "recolor", at: CENTRE, to: "red" }, { op: "erase", at: [0.01, 0.01] }]), mask);
    expect(skipped.lastEdit).toBeNull();
  });

  test("an edit naming a colour the recipe does not have is refused with its number", () => {
    expect(() => traceImage(flat.pixels, recipeFor([{ op: "recolor", at: CENTRE, to: "pink" }]), mask))
      .toThrow('trace: edit 1 (recolor): there is no colour "pink"; the colours are red, white, blue');
  });

  test("an erased region is gone from the silhouette; a filled hole is back", () => {
    const erased = traceImage(flat.pixels, recipeFor([{ op: "erase", at: CENTRE }]), mask);
    expect(erased.document.shapes.silhouette.regions[0].holes).toHaveLength(1);
    const filled = traceImage(flat.pixels, recipeFor([{ op: "erase", at: CENTRE }, { op: "fill", at: CENTRE, to: "blue" }]), mask);
    expect(filled.document.shapes.silhouette.regions[0].holes).toHaveLength(0);
    expect(filled.skipped).toEqual([]);
  });

  test("fill does not colour a transparent pixel of the source", () => {
    const { pixels } = loadFixture("cutout");
    const whole = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const before = traceImage(pixels, recipeFor([], { subject: "all" }));
    const after = traceImage(pixels, recipeFor([{ op: "fill", within: whole, to: "blue" }], { subject: "all" }));
    expect(after.skipped).toHaveLength(1);
    expect(JSON.stringify(after.document)).toBe(JSON.stringify(before.document));
  });

  test("after every edit kind the tiling checks (a) and (b) still hold", () => {
    const blurred = loadFixture("blurred");
    const colors = [{ name: "orange", hex: "#d9692a" }, { name: "cream", hex: "#f3e2a8" }, { name: "black", hex: "#17120f" }];
    const edits = [
      { op: "recolor", within: [[0.3, 0.3], [0.55, 0.3], [0.55, 0.6], [0.3, 0.6]], to: "black" },
      { op: "erase", within: [[0.6, 0.4], [0.7, 0.4], [0.7, 0.6], [0.6, 0.6]] },
      { op: "fill", within: [[0.62, 0.45], [0.66, 0.45], [0.66, 0.5], [0.62, 0.5]], to: "orange" },
      { op: "despeckle", belowMm: 3 },
      { op: "smooth", byMm: 1.5 },
      { op: "merge", from: "cream", to: "orange" },
    ];
    for (let n = 1; n <= edits.length; n++) {
      const r = traceImage(blurred.pixels, normalizeRecipe({ source: "b.png", sourceHash: "x", colors, widthMm: 80,
        subject: { mask: "m.png" }, edits: edits.slice(0, n) }), { maskPixels: maskAsPixels(blurred.truth) });
      expect(r.skipped, `edit ${n}`).toEqual([]);
      const { shapes, silhouette } = traceOutlines(r.labelMap, r.recipe.smoothMm / r.mmPerPx);
      const pairing = segmentPairing(shapes);
      expect(pairing.doubled, `edit ${n}`).toBe(0);
      let sum = 0;
      for (const regions of shapes.values()) sum += shapeArea(regions);
      expect(sum, `edit ${n}`).toBeCloseTo(shapeArea(silhouette), 6);
    }
  });

  test("a recolour survives a re-trace at another minFeatureMm", () => {
    const edits = [{ op: "recolor", at: CENTRE, to: "blue" }];
    for (const minFeatureMm of [0.5, 1, 3]) {
      const r = traceImage(flat.pixels, recipeFor(edits, { minFeatureMm }), mask);
      expect(Object.keys(r.document.shapes), `at ${minFeatureMm}`).toEqual(["silhouette", "red", "blue"]);
      expect(r.skipped).toEqual([]);
    }
  });

  test("an edit is not cleaned away: a spot smaller than minFeatureMm stays", () => {
    const spot = [[0.5, 0.5], [0.506, 0.5], [0.506, 0.508], [0.5, 0.508]];        // about 2 px of 320
    const r = traceImage(flat.pixels, recipeFor([{ op: "recolor", within: spot, to: "blue" }], { minFeatureMm: 2, smoothMm: 0 }), mask);
    expect(r.palette.find((c) => c.name === "blue").regions).toBe(2);
  });

  test("an image of one colour and an edit that removes everything is refused", () => {
    expect(() => traceImage(solid(40, 40, [0, 0, 0]), normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 40, minFeatureMm: 2,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }], edits: [{ op: "erase", at: [0.5, 0.5] }] })))
      .toThrow(/^trace: no colour is left after the edits/);
  });
});
