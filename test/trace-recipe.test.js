import { describe, expect, test } from "vitest";
import { RECIPE_VERSION, normalizeRecipe } from "../src/framework/trace/recipe.js";

const base = { source: "a.png", sourceHash: "sha256:00", colors: [{ name: "a", hex: "#111111" }, { name: "b", hex: "#eeeeee" }] };

describe("trace recipe", () => {
  test("fills the defaults", () => {
    const r = normalizeRecipe(base);
    expect(r).toEqual({
      format: "partforge-trace", version: 1, source: "a.png", sourceHash: "sha256:00",
      colors: base.colors, subject: "all", widthMm: 100, minFeatureMm: 1, smoothMm: 0.5, edits: [],
    });
    expect(RECIPE_VERSION).toBe(1);
  });

  test("minFeatureMm defaults to 1% of the width and smoothMm to half of that", () => {
    const r = normalizeRecipe({ ...base, widthMm: 80 });
    expect(r.minFeatureMm).toBe(0.8);
    expect(r.smoothMm).toBe(0.4);
    expect(normalizeRecipe({ ...base, widthMm: 80, minFeatureMm: 2 }).smoothMm).toBe(1);
  });

  test("normalizing twice changes nothing, and the input is not changed", () => {
    const input = { ...base, subject: { outline: [[0, 0], [1, 0], [1, 1]] } };
    const once = normalizeRecipe(input);
    expect(normalizeRecipe(once)).toEqual(once);
    expect(once.subject).toEqual({ outline: [[0, 0], [1, 0], [1, 1]], refine: true });
    expect(input.subject.refine).toBeUndefined();
  });

  test("accepts auto colours and a mask subject", () => {
    const r = normalizeRecipe({ ...base, colors: { auto: 3 }, subject: { mask: "m.png" } });
    expect(r.colors).toEqual({ auto: 3 });
    expect(r.subject).toEqual({ mask: "m.png" });
  });

  test.each([
    [{ widthMm: 0 }, /^trace: --width 0 /],
    [{ widthMm: "80" }, /^trace: --width "80" /],
    [{ minFeatureMm: -1 }, /^trace: --min-feature -1 /],
    [{ smoothMm: -0.1 }, /^trace: --smooth -0.1 /],
    [{ colors: [{ name: "a", hex: "#111111" }] }, /^trace: --colors .*2 to 8 colours/],
    [{ colors: [{ name: "a", hex: "red" }, { name: "b", hex: "#000000" }] }, /^trace: --colors .*"red".*#rrggbb/],
    [{ colors: { auto: 12 } }, /^trace: --colors .*auto:2 to auto:8/],
    [{ subject: "some" }, /^trace: --subject "some".*all.*outline.*mask:/],
    [{ subject: { outline: [[0, 0], [1, 1]] } }, /^trace: --subject .*2 points.*at least 3/],
    [{ subject: { outline: [[0, 0], [1, "x"], [1, 1]] } }, /^trace: --subject .*point 2/],
    [{ subject: { mask: "" } }, /^trace: --subject .*mask:/],
    [{ source: "" }, /^trace: the recipe has no `source`/],
    [{ edits: {} }, /^trace: the recipe's `edits` is not a list/],
    [{ format: "partforge-vector" }, /^trace: .*format "partforge-vector".*"partforge-trace"/],
    [{ version: 2 }, /^trace: .*version 2.*version 1/],
    [{ wdith: 80 }, /^trace: the recipe has an unknown key "wdith"/],
  ])("refuses %j", (extra, re) => {
    expect(() => normalizeRecipe({ ...base, ...extra })).toThrow(re);
  });
});
