import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { validateVectorDocument } from "../src/framework/geometry/vector-format.js";
import { traceImage } from "../src/framework/trace/index.js";
import { normalizeRecipe } from "../src/framework/trace/recipe.js";
import { loadFixture, maskAsPixels, solid } from "./helpers/trace-fixtures.js";

const flat = loadFixture("flat");
const FLAT = [{ name: "red", hex: "#e02020" }, { name: "white", hex: "#ffffff" }, { name: "blue", hex: "#2030d0" }];
const recipeFor = (extra = {}) => normalizeRecipe({
  source: "flat.png", sourceHash: "sha256:x", colors: FLAT, subject: { mask: "flat.mask.png" }, widthMm: 80, ...extra });
const mask = { maskPixels: maskAsPixels(flat.truth) };

const allPoints = (document, names = Object.keys(document.shapes)) => names.flatMap((n) =>
  document.shapes[n].regions.flatMap((r) => [...r.outer.points, ...r.holes.flatMap((h) => h.points)]));

describe("traceImage", () => {
  test("the document validates and has the silhouette and the three shapes in palette order", () => {
    const { document } = traceImage(flat.pixels, recipeFor(), mask);
    expect(() => validateVectorDocument(document, "t")).not.toThrow();
    expect(Object.keys(document.shapes)).toEqual(["silhouette", "red", "white", "blue"]);
    expect(document.units).toBe("mm");
    expect(document.source).toBe("flat.png");
    expect(document.note).toMatch(/trace-edit/);
    expect(document.bbox).toBeUndefined();
    for (const shape of Object.values(document.shapes)) expect(shape.role).toBe("add");
  });

  test("the document is 80 mm for the image's width, centred on the origin, y up", () => {
    const whole = traceImage(flat.pixels, recipeFor({ subject: "all", colors: [...FLAT, { name: "grey", hex: "#808080" }] })).document;
    const xs = allPoints(whole).map((p) => p[0]), ys = allPoints(whole).map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-40, 40]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([-30, 30]);
    // The white square is above nothing in particular; the subject (r 75 px of 320) is 37.5 mm across.
    const part = traceImage(flat.pixels, recipeFor(), mask).document;
    const sx = allPoints(part, ["silhouette"]).map((p) => p[0]);
    expect(Math.max(...sx) - Math.min(...sx)).toBeGreaterThan(36.5);
    expect(Math.max(...sx) - Math.min(...sx)).toBeLessThanOrEqual(37.5);
  });

  test("y is up: a mark in the top of the image has positive y", () => {
    const px = solid(40, 40, [0, 0, 0]);
    for (let y = 2; y < 14; y++) for (let x = 14; x < 26; x++) px.data.set([255, 255, 255], (y * 40 + x) * 4);
    const { document } = traceImage(px, normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 40, minFeatureMm: 4,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }] }));
    for (const p of allPoints(document, ["w"])) expect(p[1]).toBeGreaterThan(0);
  });

  test("the same recipe gives the same JSON twice, and its sha256 is pinned", () => {
    const a = JSON.stringify(traceImage(flat.pixels, recipeFor(), mask).document);
    const b = JSON.stringify(traceImage(flat.pixels, recipeFor(), mask).document);
    expect(a).toBe(b);
    expect(createHash("sha256").update(a).digest("hex")).toBe("47d59aedaaf7a60815f0bb175751127092a2e126a4bd6fdc686dca53fc3dd122");
  });

  test("the result reports the palette, the regions largest first, and the totals", () => {
    const r = traceImage(flat.pixels, recipeFor(), mask);
    expect(r.palette.map((c) => c.name)).toEqual(["red", "white", "blue"]);
    expect(r.palette.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 3);
    expect(r.palette.map((c) => c.regions)).toEqual([1, 1, 1]);
    expect(r.regions.map((g) => g.color)).toEqual(["red", "blue", "white"]);
    expect(r.regions.map((g) => g.id)).toEqual([1, 2, 3]);
    for (let i = 1; i < r.regions.length; i++) expect(r.regions[i].areaMm2).toBeLessThanOrEqual(r.regions[i - 1].areaMm2);
    // The white square: 40 px of 320 at 80 mm is 10 mm, so 100 mm², centred on the image.
    const white = r.regions.find((g) => g.color === "white");
    // (A little under: cleaning rounds its corners to half the smallest feature.)
    expect(white.areaMm2).toBeGreaterThan(98);
    expect(white.areaMm2).toBeLessThanOrEqual(100);
    expect(white.widthMm).toBeGreaterThan(9);
    expect(white.at[0]).toBeCloseTo(0.5, 1);
    expect(white.at[1]).toBeCloseTo(0.5, 1);
    expect(r.totals.outlines).toBe(5);                    // red has a hole (the square), blue has a hole (the disc)
    expect(r.totals.points).toBeGreaterThan(20);
    expect(r.warnings).toEqual([]);
    expect(r.labelMap.width).toBe(320);
  });

  test("no region is narrower than minFeatureMm", () => {
    const blurred = loadFixture("blurred");
    const r = traceImage(blurred.pixels, normalizeRecipe({ source: "b.png", sourceHash: "x", widthMm: 80, minFeatureMm: 1.5,
      colors: [{ name: "orange", hex: "#d9692a" }, { name: "cream", hex: "#f3e2a8" }, { name: "black", hex: "#17120f" }],
      subject: { mask: "m.png" } }), { maskPixels: maskAsPixels(blurred.truth) });
    expect(r.regions.length).toBeGreaterThan(20);
    for (const g of r.regions) expect(g.widthMm).toBeGreaterThanOrEqual(1.5);
  });

  test("a palette colour nothing matches is left out with a warning", () => {
    const r = traceImage(flat.pixels, recipeFor({ colors: [...FLAT, { name: "green", hex: "#00c040" }] }), mask);
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "red", "white", "blue"]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/colour "green" has no regions and was left out; the nearest colour in the subject is #[0-9a-f]{6}/);
    expect(r.palette.find((c) => c.name === "green")).toMatchObject({ share: 0, regions: 0 });
  });

  test("a colour that only narrow parts had is left out, and the warning says why", () => {
    const px = solid(60, 60, [0, 0, 0]);
    for (let y = 0; y < 60; y++) for (let x = 30; x < 60; x++) px.data.set([255, 255, 255], (y * 60 + x) * 4);
    for (let y = 9; y < 12; y++) for (let x = 9; x < 12; x++) px.data.set([255, 0, 0], (y * 60 + x) * 4);   // a 3 px red spot
    const r = traceImage(px, normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 60, minFeatureMm: 5,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }, { name: "r", hex: "#ff0000" }] }));
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "k", "w"]);
    expect(r.warnings.join("\n")).toMatch(/colour "r" .*narrower than --min-feature 5.*left out/);
  });

  test("a colour under 1% of the subject is named in a warning", () => {
    const px = solid(100, 100, [0, 0, 0]);
    for (let y = 40; y < 48; y++) for (let x = 40; x < 48; x++) px.data.set([255, 255, 255], (y * 100 + x) * 4);
    const r = traceImage(px, normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 100, minFeatureMm: 4,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }] }));
    expect(r.warnings.join("\n")).toMatch(/colour "w" is 0\.\d+% of the subject/);
  });

  test("an emptied subject is refused naming --no-refine and mask:", () => {
    const outline = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]];
    expect(() => traceImage(solid(120, 120), recipeFor({ subject: { outline } })))
      .toThrow(/^trace: the subject is empty after refinement; pass --no-refine, a closer --subject outline, or mask:<file>/);
  });

  test("with refine off the outline is the subject", () => {
    const outline = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]];
    const r = traceImage(solid(120, 120, [224, 32, 32]), recipeFor({ subject: { outline, refine: false }, widthMm: 120 }));
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "red"]);
    expect(r.regions[0].areaMm2).toBeCloseTo(3600, -1);
  });

  test("a subject that hugs its outline is named in a warning", () => {
    // A red square on grey; the outline cuts straight through it.
    const px = solid(120, 120, [128, 128, 128]);
    for (let y = 20; y < 100; y++) for (let x = 20; x < 100; x++) px.data.set([224, 32, 32], (y * 120 + x) * 4);
    const outline = [[0.3, 0.05], [0.7, 0.05], [0.7, 0.95], [0.3, 0.95]];
    const r = traceImage(px, recipeFor({ subject: { outline }, widthMm: 120 }));
    expect(r.warnings.join("\n")).toMatch(/the subject lies on the --subject outline along \d+% of its edge; the outline is probably too tight/);
  });

  test("a transparent pixel is never subject, whatever the subject says", () => {
    const { pixels } = loadFixture("cutout");
    const r = traceImage(pixels, recipeFor({ subject: "all" }));
    expect(r.palette.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 3);
    const sx = allPoints(r.document, ["silhouette"]).map((p) => p[0]);
    expect(Math.max(...sx) - Math.min(...sx)).toBeLessThanOrEqual(37.5);
  });

  test("a 6×6 image is refused; a 2000×40 image traces", () => {
    expect(() => traceImage(solid(6, 6), recipeFor({ subject: "all" }))).toThrow(/^trace: the image is 6×6 px; it needs at least 8 px on each side/);
    const banner = solid(2000, 40, [0, 0, 0]);
    for (let y = 0; y < 40; y++) for (let x = 1000; x < 2000; x++) banner.data.set([255, 255, 255], (y * 2000 + x) * 4);
    const r = traceImage(banner, normalizeRecipe({ source: "b.png", sourceHash: "x", widthMm: 200,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }] }));
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "k", "w"]);
    expect(r.preview.width).toBe(1024);
  });

  test("minFeatureMm under one pixel is refused with both numbers and a value that works", () => {
    expect(() => traceImage(flat.pixels, recipeFor({ subject: "all", minFeatureMm: 0.05 })))
      .toThrow("trace: --min-feature 0.05 is under one pixel (0.25 mm) at --width 80; give --min-feature 0.25 or more, or an image with more pixels");
  });

  test("a small image traces with the default options: the smallest feature is one pixel", () => {
    const icon = solid(64, 64, [0, 0, 0]);
    for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) icon.data.set([255, 255, 255], (y * 64 + x) * 4);
    const colors = [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }];
    const r = traceImage(icon, { source: "icon.png", colors });                    // 100 mm wide: 1.5625 mm a pixel
    expect(r.recipe.minFeatureMm).toBe(1.563);
    expect(r.recipe.smoothMm).toBe(0.7815);
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "k", "w"]);
    expect(traceImage(icon, { source: "icon.png", colors, widthMm: 40 }).recipe.minFeatureMm).toBe(0.625);
    // An image with pixels to spare keeps 1% of the width.
    expect(traceImage(flat.pixels, { source: "f.png", colors: FLAT, widthMm: 80 }).recipe.minFeatureMm).toBe(0.8);
  });

  test("over 2,000 outlines the result warns, naming --min-feature", () => {
    const side = 1024, perSide = 33, pitch = side / perSide, r = pitch * 0.32;
    const px = solid(side, side, [0, 0, 0]);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const dx = x + 0.5 - (Math.floor(x / pitch) + 0.5) * pitch, dy = y + 0.5 - (Math.floor(y / pitch) + 0.5) * pitch;
      if (dx * dx + dy * dy < r * r) px.data.set([255, 255, 255], (y * side + x) * 4);
    }
    const r2 = traceImage(px, normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 200, minFeatureMm: 1,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }] }));
    expect(r2.totals.outlines).toBeGreaterThan(2000);
    expect(r2.warnings.join("\n")).toMatch(/^\d+ outlines is a lot.*STEP.*--min-feature/);
    // 579 outlines (the count the first design warned at) builds in 50 ms: no warning.
    expect(traceImage(flat.pixels, recipeFor(), mask).warnings).toEqual([]);
  });

  test("auto:3 returns the chosen colours in result.recipe", () => {
    const r = traceImage(flat.pixels, recipeFor({ colors: { auto: 3 } }), mask);
    expect(r.recipe.colors).toEqual([
      { name: "c1", hex: "#2030d0" }, { name: "c2", hex: "#e02020" }, { name: "c3", hex: "#ffffff" }]);
    expect(Object.keys(r.document.shapes)).toEqual(["silhouette", "c1", "c2", "c3"]);
  });

  test("the preview has the source's size and only palette colours plus white", () => {
    const { preview } = traceImage(flat.pixels, recipeFor(), mask);
    expect([preview.width, preview.height]).toEqual([320, 240]);
    const seen = new Set();
    for (let i = 0; i < preview.data.length; i += 4) {
      seen.add(`${preview.data[i]},${preview.data[i + 1]},${preview.data[i + 2]},${preview.data[i + 3]}`);
    }
    expect([...seen].sort()).toEqual(["224,32,32,255", "255,255,255,255", "32,48,208,255"]);
  });

  test("a mask of another size is refused", () => {
    expect(() => traceImage(flat.pixels, recipeFor(), { maskPixels: solid(100, 100) }))
      .toThrow(/^trace: --subject mask:flat\.mask\.png is 100×100 px but the image is 320×240/);
  });

  test("a mask subject with no mask pixels is refused", () => {
    expect(() => traceImage(flat.pixels, recipeFor())).toThrow(/^trace: --subject mask:flat\.mask\.png was not read/);
  });

  test("a subject with no colour left is refused", () => {
    const px = solid(40, 40, [0, 0, 0]);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) if ((x + y) % 2) px.data.set([255, 255, 255], (y * 40 + x) * 4);
    expect(() => traceImage(px, normalizeRecipe({ source: "a.png", sourceHash: "x", widthMm: 40, minFeatureMm: 6,
      colors: [{ name: "k", hex: "#000000" }, { name: "w", hex: "#ffffff" }] })))
      .toThrow(/^trace: no colour is left: every part of the subject is narrower than --min-feature 6/);
  });

});
