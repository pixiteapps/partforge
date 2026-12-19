// measure(..., { profileSheets: true }): the flat shapes a probe returns, kept as plain
// drawing data (profile-sheets.js) beside the probe's ordinary report value.
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { measure } from "../src/framework/oracle/measure.js";
import { MAX_PROFILE_SHEETS, MAX_SHEET_PAIR_WORK, MAX_SHEET_SHAPES, PROFILE_SHEET_BUDGET_MS, createSheetCollector } from "../src/framework/oracle/profile-sheets.js";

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

  it("names the shapes it did not draw, in key order: past the cap, and empty ones", () => {
    const empty = (k) => k.shape2d(sq(0, 0, 5)).cut(k.shape2d(sq(-1, -1, 10)));
    const m = measure(kernel, partWith({
      many: (k) => Object.fromEntries(["s0", "gone", "s1", "s2", "s3", "s4", "s5", "s6", "s7"].map((key, i) =>
        [key, key === "gone" ? empty(k) : k.shape2d(sq(i * 2, 0, 1))])),
    }), undefined, {}, ON);
    const s = m.profileSheets[0];
    expect(s.shapes.map((x) => x.key)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
    expect(s.dropped).toEqual(["gone", "s6", "s7"]);
  });

  it("has no dropped key when every shape is drawn", () => {
    const m = measure(kernel, partWith({ arms: (k) => ({ a: k.shape2d(sq(0, 0, 10)), b: k.shape2d(sq(10.3, 0, 5)) }) }), undefined, {}, ON);
    expect(m.profileSheets[0]).not.toHaveProperty("dropped");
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

// Sheet capture's time budget: PROFILE_SHEET_BUDGET_MS across one measure() call, on the
// call's own clock (`measure(..., { now })`), charged for the pair measurements alone.
describe("profile sheet budget", () => {
  const three = (k) => ({ a: k.shape2d(sq(0, 0, 4)), b: k.shape2d(sq(5, 0, 4)), c: k.shape2d(sq(10, 0, 4)) });
  // A clock that moves `step` ms every time it is read.
  const jumping = (step) => { let t = 0; return () => (t += step); };

  it("is 1500 ms", () => { expect(PROFILE_SHEET_BUDGET_MS).toBe(1500); });

  it("measures every pair on a stopped clock, with no unmeasured key", () => {
    const m = measure(kernel, partWith({ arms: three }), undefined, {}, { ...ON, now: () => 0 });
    expect(m.profileSheets[0].gaps).toHaveLength(3);
    expect(m.profileSheets[0]).not.toHaveProperty("unmeasured");
  });

  it("stops measuring pairs once the clock passes the budget, and lists the rest", () => {
    const m = measure(kernel, partWith({ arms: three }), undefined, {}, { ...ON, now: jumping(2000) });
    const s = m.profileSheets[0];
    expect(s.gaps.map((g) => [g.a, g.b])).toEqual([["a", "b"]]);
    expect(s.unmeasured).toEqual([{ a: "a", b: "c" }, { a: "b", b: "c" }]);
    expect(s.shapes.map((x) => x.key)).toEqual(["a", "b", "c"]);
  });

  it("shares one budget across the sheets of one call", () => {
    const m = measure(kernel, partWith({ first: three, second: three }), undefined, {}, { ...ON, now: jumping(1000) });
    expect(m.profileSheets[0].gaps).toHaveLength(2);
    expect(m.profileSheets[0].unmeasured).toEqual([{ a: "b", b: "c" }]);
    expect(m.profileSheets[1].gaps).toEqual([]);
    expect(m.profileSheets[1].unmeasured).toHaveLength(3);
  });

  // A stand-in Shape2D: enough surface for the collector, with a distanceTo that can fail.
  const fake = (x, { throws = false } = {}) => ({
    toContours: () => [{ outer: { start: [x, 0], segments: [{ to: [x + 1, 0] }, { to: [x + 1, 1] }, { to: [x, 0] }] }, holes: [] }],
    area: () => 0.5, isEmpty: () => false,
    boundingBox: () => ({ min: [x, 0], max: [x + 1, 1] }),
    corners: () => [],
    distanceTo: (o) => {
      if (throws || o.throws) throw new Error("Shape2D: distanceTo boom");
      return { distance: 1, a: [x + 1, 0], b: [x + 2, 0], overlap: false };
    },
    throws,
  });
  const isShape = (v) => typeof v?.toContours === "function";

  it("lists a pair whose distanceTo throws as unmeasured", () => {
    const c = createSheetCollector(isShape, { now: () => 0 });
    c.add("p", { a: fake(0), b: fake(2), bad: fake(4, { throws: true }) });
    const s = c.report().profileSheets[0];
    expect(s.gaps.map((g) => [g.a, g.b])).toEqual([["a", "b"]]);
    expect(s.unmeasured).toEqual([{ a: "a", b: "bad" }, { a: "b", b: "bad" }]);
  });

  // A pair whose segment counts multiply past MAX_SHEET_PAIR_WORK is not measured at all:
  // it is listed as unmeasured, and the drawing captions it.
  const many = (x, n) => {
    const pts = Array.from({ length: n }, (_, i) => [x + Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n)]);
    const calls = [];
    return { ...fake(x), calls,
      toContours: () => [{ outer: { start: pts[0], segments: [...pts.slice(1), pts[0]].map((p) => ({ to: p })) }, holes: [] }],
      distanceTo: (o) => { calls.push(o); return { distance: 1, a: [x, 0], b: [x + 1, 0], overlap: false }; } };
  };
  it("skips a sheet whose bounds are not finite, and names its probe", () => {
    const c = createSheetCollector(isShape, { now: () => 0 });
    c.add("p", { a: { ...fake(0), boundingBox: () => ({ min: [0, 0], max: [Infinity, 1] }) } });
    c.add("q", { a: fake(0) });
    expect(c.report().profileSheets.map((s) => s.probe)).toEqual(["q"]);
    expect(c.report().profileDrawingsSkipped).toEqual(["p"]);
  });
  it("is 4,000,000 segment pairs", () => { expect(MAX_SHEET_PAIR_WORK).toBe(4_000_000); });
  it("lists a pair over the work cap as unmeasured without measuring it", () => {
    const c = createSheetCollector(isShape, { now: () => 0 });
    const big = many(0, 2001), big2 = many(5, 2001), small = many(10, 4);
    c.add("p", { big, big2, small });
    const s = c.report().profileSheets[0];
    expect(s.unmeasured).toEqual([{ a: "big", b: "big2" }]);
    expect(s.gaps.map((g) => [g.a, g.b])).toEqual([["big", "small"], ["big2", "small"]]);
    expect(big.calls.map((o) => o === big2)).toEqual([false]);
  });

  it("runs on Date.now when no clock is given", () => {
    const c = createSheetCollector(isShape);
    c.add("p", { a: fake(0), b: fake(2) });
    expect(c.report().profileSheets[0].gaps).toHaveLength(1);
  });
});
