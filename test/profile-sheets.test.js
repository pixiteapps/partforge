// measure(..., { profileSheets: true }): the flat shapes a probe returns, kept as plain
// drawing data (profile-sheets.js) beside the probe's ordinary report value.
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure } from "../src/framework/oracle/measure.js";
import { MAX_PROFILE_SHEETS, MAX_SHEET_SHAPES } from "../src/framework/oracle/profile-sheets.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

const sq = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
const partWith = (probes) => ({
  meta: { title: "t", units: "mm" }, parameters: [], defaults: {},
  parts: { a: { label: "A", views: { v: true }, build: (k) => k.box({ size: [1, 1, 1] }) } },
  views: { v: { label: "V" } },
  probes,
});
const ON = { profileSheets: true };

describe("profile sheets", () => {
  it("exports the caps", () => {
    expect(MAX_PROFILE_SHEETS).toBe(2);
    expect(MAX_SHEET_SHAPES).toBe(6);
  });

  it("captures a single Shape2D probe as a one-shape sheet keyed by the probe name", () => {
    const m = measure(kernel, partWith({ plate: (k) => k.shape2d(sq(0, 0, 10)) }), undefined, {}, ON);
    expect(m.profileSheets).toHaveLength(1);
    expect(m.profileSheets[0]).toMatchObject({ probe: "plate", gaps: [], overlaps: [] });
    expect(m.profileSheets[0].shapes.map((s) => s.key)).toEqual(["plate"]);
    expect(m.profileSheets[0].shapes[0].corners).toHaveLength(4);
    expect(m.profileSheets[0].shapes[0].corners).toContainEqual([10, 10]);
    expect(m.profileSheets[0].shapes[0].regions).toHaveLength(1);
    expect(m.profileSheets[0].shapes[0].regions[0]).toHaveProperty("outer");
    expect(m.profileSheets[0].bbox).toEqual({ min: [0, 0], max: [10, 10] });
    expect(m.profileDrawingsSkipped).toEqual([]);
  });

  it("captures an object of shapes with one gap per pair", () => {
    const m = measure(kernel, partWith({ arms: (k) => ({ a: k.shape2d(sq(0, 0, 10)), b: k.shape2d(sq(10.3, 0, 5)), note: 3 }) }), undefined, {}, ON);
    const s = m.profileSheets[0];
    expect(s.shapes.map((x) => x.key)).toEqual(["a", "b"]);
    expect(s.gaps).toHaveLength(1);
    expect(s.gaps[0]).toMatchObject({ a: "a", b: "b", overlap: false });
    expect(s.gaps[0].distance).toBeCloseTo(0.3, 4);
    expect(s.gaps[0].pa[0]).toBeCloseTo(10, 4);
    expect(s.gaps[0].pb[0]).toBeCloseTo(10.3, 4);
    expect(s.overlaps).toEqual([]);
    expect(s.bbox).toEqual({ min: [0, 0], max: [15.3, 10] });
  });

  it("records shared area as an overlap", () => {
    const m = measure(kernel, partWith({ arms: (k) => ({ a: k.shape2d(sq(0, 0, 10)), b: k.shape2d(sq(9, 0, 10)) }) }), undefined, {}, ON);
    const s = m.profileSheets[0];
    expect(s.gaps[0]).toMatchObject({ a: "a", b: "b", distance: 0, overlap: true });
    expect(s.gaps[0].pa).toEqual(s.gaps[0].pb);
    expect(s.overlaps).toHaveLength(1);
    expect(s.overlaps[0]).toMatchObject({ a: "a", b: "b" });
    expect(s.overlaps[0].regions.length).toBeGreaterThan(0);
    expect(s.overlaps[0].regions[0]).toHaveProperty("outer");
  });

  it("keeps the probe's report value unchanged", () => {
    const p = partWith({ plate: (k) => k.shape2d(sq(0, 0, 10)), arms: (k) => ({ a: k.shape2d(sq(0, 0, 10)), note: 3 }) });
    const on = measure(kernel, p, undefined, {}, ON);
    const off = measure(kernel, p, undefined, {});
    expect(on.probes.plate.kind).toBe("shape2d");
    expect(on.probes).toEqual(off.probes);
  });

  it("caps at two sheets and names the rest", () => {
    const m = measure(kernel, partWith({
      first: (k) => k.shape2d(sq(0, 0, 1)),
      second: (k) => k.shape2d(sq(0, 0, 2)),
      third: (k) => k.shape2d(sq(0, 0, 3)),
    }), undefined, {}, ON);
    expect(m.profileSheets.map((s) => s.probe)).toEqual(["first", "second"]);
    expect(m.profileDrawingsSkipped).toEqual(["third"]);
  });

  it("keeps the first six shapes of an object", () => {
    const m = measure(kernel, partWith({
      many: (k) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [`s${i}`, k.shape2d(sq(i * 2, 0, 1))])),
    }), undefined, {}, ON);
    const s = m.profileSheets[0];
    expect(s.shapes.map((x) => x.key)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
    expect(s.gaps).toHaveLength(15);
    expect(s.bbox).toEqual({ min: [0, 0], max: [11, 1] });
  });

  it("skips an empty shape and names its probe", () => {
    const m = measure(kernel, partWith({ empty: (k) => k.shape2d(sq(0, 0, 5)).cut(k.shape2d(sq(-1, -1, 10))) }), undefined, {}, ON);
    expect(m.profileSheets).toEqual([]);
    expect(m.profileDrawingsSkipped).toEqual(["empty"]);
  });

  it("drops an empty shape from an object that still has a drawable one", () => {
    const m = measure(kernel, partWith({
      arms: (k) => ({ a: k.shape2d(sq(0, 0, 5)), gone: k.shape2d(sq(0, 0, 5)).cut(k.shape2d(sq(-1, -1, 10))) }),
    }), undefined, {}, ON);
    expect(m.profileSheets[0].shapes.map((s) => s.key)).toEqual(["a"]);
    expect(m.profileDrawingsSkipped).toEqual([]);
  });

  it("only draws the probes that ran", () => {
    const p = partWith({ plate: (k) => k.shape2d(sq(0, 0, 10)), other: (k) => k.shape2d(sq(0, 0, 3)) });
    const m = measure(kernel, p, undefined, {}, { profileSheets: true, probes: ["other"] });
    expect(m.profileSheets.map((s) => s.probe)).toEqual(["other"]);
    const none = measure(kernel, p, undefined, {}, { profileSheets: true, probes: false });
    expect(none).not.toHaveProperty("profileSheets");
    expect(none).not.toHaveProperty("profileDrawingsSkipped");
  });

  it("adds neither key with the option off", () => {
    const m = measure(kernel, partWith({ plate: (k) => k.shape2d(sq(0, 0, 10)) }), undefined, {});
    expect(m).not.toHaveProperty("profileSheets");
    expect(m).not.toHaveProperty("profileDrawingsSkipped");
  });

  it("adds neither key when no probe returns a shape", () => {
    const m = measure(kernel, partWith({
      n: () => 4,
      solid: (k) => k.box({ size: [1, 1, 1] }),
      list: (k) => [k.shape2d(sq(0, 0, 1))],
      boom: () => { throw new Error("x"); },
    }), undefined, {}, ON);
    expect(m).not.toHaveProperty("profileSheets");
    expect(m).not.toHaveProperty("profileDrawingsSkipped");
  });
});
