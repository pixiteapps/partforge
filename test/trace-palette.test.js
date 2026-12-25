import { describe, expect, test } from "vitest";
import { labOfHex, rgbToLab } from "../src/framework/trace/lab.js";
import { autoPalette, paletteLab, parseColors } from "../src/framework/trace/palette.js";
import { loadFixture } from "./helpers/trace-fixtures.js";

describe("trace palette", () => {
  test("parses named colours", () => {
    expect(parseColors("orange=#d9692a,cream=#F3E2A8")).toEqual({ colors: [
      { name: "orange", hex: "#d9692a" }, { name: "cream", hex: "#f3e2a8" } ] });
  });

  test("expands #rgb and allows spaces round the commas", () => {
    expect(parseColors("a=#1af , b=#000")).toEqual({ colors: [
      { name: "a", hex: "#11aaff" }, { name: "b", hex: "#000000" } ] });
  });

  test("parses auto:N", () => { expect(parseColors("auto:4")).toEqual({ auto: 4 }); });

  test.each([
    ["orange=#d9692a", /2 to 8 colours/],
    ["a=#111,a=#222", /"a" is given twice/],
    ["a=#111,b=red", /"red".*#rrggbb/],
    ["a=#111,none=#222", /"none" is reserved/],
    ["a=#111,silhouette=#222", /"silhouette" is reserved/],
    ["auto:1", /auto:2 to auto:8/],
    ["auto:9", /auto:2 to auto:8/],
    ["auto:x", /auto:2 to auto:8/],
    ["a b=#111,c=#222", /name "a b"/],
    ["a=#111,b", /"b".*name=#rrggbb/],
    ["", /name=#rrggbb/],
    ["a=#1,b=#2,c=#3,d=#4,e=#5,f=#6,g=#7,h=#8,i=#9".replace(/#(\d)/g, "#$1$1$1"), /2 to 8 colours/],
  ])("refuses %s", (text, re) => {
    expect(() => parseColors(text)).toThrow(re);
    expect(() => parseColors(text)).toThrow(/^trace: --colors /);
  });

  test("paletteLab gives three floats a colour", () => {
    const lab = paletteLab([{ name: "r", hex: "#ff0000" }, { name: "w", hex: "#ffffff" }]);
    expect(lab).toHaveLength(6);
    expect(lab[0]).toBeCloseTo(labOfHex("#ff0000")[0], 4);
    expect(lab[3]).toBeCloseTo(100, 1);
  });

  test("autoPalette names c1..cN darkest first and is the same twice", () => {
    const { pixels, truth } = loadFixture("flat");
    const lab = rgbToLab(pixels);
    const got = autoPalette(lab, truth, 3);
    expect(got).toEqual(autoPalette(lab, truth, 3));
    expect(got.map((c) => c.name)).toEqual(["c1", "c2", "c3"]);
    expect(got.map((c) => c.hex)).toEqual(["#2030d0", "#e02020", "#ffffff"]);   // blue, red, white: darkest first
  });
});
