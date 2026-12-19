import { beforeAll, describe, it, expect } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { pathProfile } from "../src/framework/geometry/polygon.js";
import { profileNearestPoint, validateProfile } from "../src/framework/geometry/contour-ops.js";
import { strokeRegions } from "../src/framework/geometry/stroke-outline.js";
import { taperedStrokeRegions } from "../src/framework/geometry/stroke-taper.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

describe("pathProfile.stroke (stops)", () => {
  const line = () => pathProfile([0, 0]).lineTo([10, 0]);
  it("eases from 1 to 3 with mean width 2", () => {
    const sh = k.shape2d(line().stroke([[0, 1], [1, 3]], { cap: "butt" }));
    expect(sh.area()).toBeCloseTo(20, 2);
    const bb = sh.boundingBox();
    expect(bb.max[1]).toBeCloseTo(1.5, 3);
    expect(bb.min[1]).toBeCloseTo(-1.5, 3);
  });
  it("matches the eased width along the edge within 0.001 mm", () => {
    const sh = k.shape2d(line().stroke([[0, 1], [1, 3]], { cap: "butt" }));
    for (const x of [1, 2.5, 5, 7.5, 9]) {
      const u = x / 10, w = 1 + 2 * u * u * (3 - 2 * u);
      const near = profileNearestPoint(sh.toContours(), [x, w / 2]);
      expect(near.distance).toBeLessThan(1e-3);
    }
  });
  it("is constant outside the stops", () => {
    const sh = k.shape2d(line().stroke([[0.5, 1], [1, 3]], { cap: "butt" }));
    expect(profileNearestPoint(sh.toContours(), [2, 0.5]).distance).toBeLessThan(1e-3);
  });
  it("follows a curved path", () => {
    const sh = k.shape2d(pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).stroke([[0, 1], [1, 1]], { cap: "butt" }));
    expect(sh.area()).toBeCloseTo(Math.PI * 5, 2);
  });
  it("refuses bad stops by name", () => {
    expect(() => line().stroke([[0, 1]])).toThrow(/pathProfile: stroke needs at least two width stops/);
    expect(() => line().stroke([[0.5, 1], [0.5, 2]])).toThrow(/pathProfile: stroke stop positions must increase/);
    expect(() => line().stroke([[0, 1], [1.2, 2]])).toThrow(/pathProfile: stroke stop positions must be within 0 to 1/);
    expect(() => line().stroke([[0, 1], [1, 0]])).toThrow(/pathProfile: stroke width must be > 0 and finite/);
  });

  // Beyond the brief's list.
  it("refuses a stop that is not a [t, width] pair", () => {
    expect(() => line().stroke([[0, 1], 2])).toThrow(/pathProfile: stroke stop must be a \[t, width\] pair/);
    expect(() => line().stroke([[0, 1], [1, 2, 3]])).toThrow(/pathProfile: stroke stop must be a \[t, width\] pair/);
    expect(() => line().stroke([[0, 1], [NaN, 2]])).toThrow(/pathProfile: stroke stop positions must be within 0 to 1/);
    expect(() => line().stroke([[0, 1], [1, Infinity]])).toThrow(/pathProfile: stroke width must be > 0 and finite/);
  });
  it("puts each end's cap at that end's own width", () => {
    // Round caps: half discs of radius 0.5 and 1.5 on a 10 mm trapezoid-like body.
    const sh = k.shape2d(line().stroke([[0, 1], [1, 3]]));
    const bb = sh.boundingBox();
    expect(bb.min[0]).toBeCloseTo(-0.5, 3);
    expect(bb.max[0]).toBeCloseTo(11.5, 3);
    expect(sh.area()).toBeCloseTo(20 + (Math.PI * (0.25 + 2.25)) / 2, 2);
    // Square caps add a w/2 x w rectangle at each end: 0.5 + 4.5.
    expect(k.shape2d(line().stroke([[0, 1], [1, 3]], { cap: "square" })).area()).toBeCloseTo(25, 3);
  });
  it("measures the stop positions along the path's length, across segments", () => {
    // An L of two 10 mm legs; t = 0.5 is the corner. Width 1 on the first leg, 1 -> 3
    // eased along the second.
    const st = pathProfile([0, 0]).lineTo([10, 0]).lineTo([10, 10]).stroke([[0, 1], [0.5, 1], [1, 3]], { cap: "butt", join: "sharp" });
    const c = k.shape2d(st).toContours();
    expect(profileNearestPoint(c, [5, -0.5]).distance).toBeLessThan(1e-3);
    expect(profileNearestPoint(c, [5, 0.5]).distance).toBeLessThan(1e-3);
    for (const y of [2, 5, 8]) {
      const u = y / 10, w = 1 + 2 * u * u * (3 - 2 * u);
      expect(profileNearestPoint(c, [10 + w / 2, y]).distance).toBeLessThan(1e-3);
      expect(profileNearestPoint(c, [10 - w / 2, y]).distance).toBeLessThan(1e-3);
    }
  });
  it("tracks the variable offset of a cubic within 0.001 mm", () => {
    const st = pathProfile([0, 0]).cubicTo([10, 0], [3, 6], [7, -6]);
    const sh = k.shape2d(st.stroke([[0, 0.5], [1, 2]], { cap: "butt" }));
    const c = sh.toContours();
    // Sample the true offset q = P + n*w/2 at arc-length fractions.
    const P = (t) => { const u = 1 - t; return [0, 1].map((i) => 3 * u * u * t * [3, 6][i] + 3 * u * t * t * [7, -6][i] + t * t * t * [10, 0][i]); };
    const D = (t) => { const u = 1 - t; return [0, 1].map((i) => 3 * u * u * [3, 6][i] + 6 * u * t * ([7, -6][i] - [3, 6][i]) + 3 * t * t * ([10, 0][i] - [7, -6][i])); };
    const N = 4000, cum = [0];
    for (let i = 1; i <= N; i++) cum.push(cum[i - 1] + Math.hypot(...P(i / N).map((v, j) => v - P((i - 1) / N)[j])));
    const L = cum[N];
    for (let i = 200; i < N; i += 450) {
      const f = cum[i] / L, w = 0.5 + 1.5 * f * f * (3 - 2 * f), p = P(i / N), d = D(i / N), dl = Math.hypot(...d);
      const n = [d[1] / dl, -d[0] / dl];
      for (const sgn of [1, -1]) {
        const q = [p[0] + sgn * n[0] * w / 2, p[1] + sgn * n[1] * w / 2];
        expect(profileNearestPoint(c, q).distance).toBeLessThan(1e-3);
      }
    }
  });
  it("resolves a fold-over (a width past the curve's radius) without throwing", () => {
    const st = pathProfile([0, 0]).arcTo([0.4, 0], [0.2, 0.2]).stroke([[0, 0.5], [1, 2]]);
    expect(st.holes).toEqual([]);
    // Lower bound from two disjoint pieces the stroke must cover: the round end cap, a
    // half disc of radius 1 below y = 0 about [0.4, 0]; and above y = 0, the half disc of
    // radius 0.45 about the arc's centre [0.2, 0], since every normal crosses the centre
    // and reaches at least 0.2 + 0.5/2 beyond it. Not the whole end disc: the cap adds
    // only a half disc, and the narrower stroke behind it does not fill the other half.
    const bound = (Math.PI * 1 ** 2) / 2 + (Math.PI * 0.45 ** 2) / 2;
    expect(k.shape2d(st).area()).toBeGreaterThan(bound * 0.99);
  });
  it("closes on itself into a ring with a hole", () => {
    const st = pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).arcTo([5, 0], [0, -5]).stroke([[0, 1], [1, 2]]);
    expect(st.holes).toHaveLength(1);
  });
  it("strokeRegions dispatches a width list to taperedStrokeRegions", () => {
    const contour = { start: [0, 0], segments: [{ to: [10, 0] }] };
    const opts = { width: [[0, 1], [1, 3]], cap: "butt", join: "round" };
    expect(strokeRegions(contour, opts)).toEqual(taperedStrokeRegions(contour, opts));
    expect(taperedStrokeRegions({ start: [0, 0], segments: [{ to: [0, 0] }] }, opts)).toEqual([]);
  });
  it("extrudes into a solid of the expected volume", () => {
    expect(k.extrude({ profile: line().stroke([[0, 1], [1, 3]], { cap: "butt" }), h: 2 }).volume()).toBeCloseTo(40, 1);
  });
});

describe("pathProfile.stroke (stops) of a path that retraces itself", () => {
  const retrace = () => pathProfile([0, 0]).lineTo([10, 0]).lineTo([5, 0]);
  it("covers the same band as the constant-width stroke when the stops are equal", () => {
    const region = retrace().stroke([[0, 1], [1, 1]]);
    expect(validateProfile(region).ok).toBe(true);
    const sh = k.shape2d(region);
    expect(Math.abs(sh.area() - k.shape2d(retrace().stroke(1)).area())).toBeLessThan(1e-3);
    expect(sh.boundingBox().max[0]).toBeGreaterThanOrEqual(10);
  });
  it("a tapered butt retrace is one valid region no larger than its bounds", () => {
    const region = retrace().stroke([[0, 1], [1, 1.2]], { cap: "butt" });
    expect(validateProfile(region).ok).toBe(true);
    const sh = k.shape2d(region);
    const bb = sh.boundingBox();
    expect(bb.min[0]).toBeCloseTo(0, 6);
    expect(bb.max[0]).toBeGreaterThanOrEqual(10);
    expect(sh.area()).toBeLessThanOrEqual((bb.max[0] - bb.min[0]) * (bb.max[1] - bb.min[1]));
    expect(sh.area()).toBeGreaterThan(10);
  });
  it("a tight tapered hairpin leaves no sliver hole", () => {
    const region = pathProfile([0, 0]).lineTo([10, 0]).arcTo([10, 0.4], { r: 0.2 }).lineTo([0, 0.4]).stroke([[0, 1], [1, 1.2]]);
    expect(region.holes).toEqual([]);
  });
});

describe("pathProfile.stroke (stops) of a cubic with a stationary point", () => {
  const cubic = () => pathProfile([0, 0]).cubicTo([0, 0], [10, 0], [10, 0]);
  it("equal stops match the constant-width stroke of the cubic that turns back", () => {
    const region = cubic().stroke([[0, 1], [1, 1]]);
    expect(validateProfile(region).ok).toBe(true);
    const a = k.shape2d(region), b = k.shape2d(cubic().stroke(1));
    expect(Math.abs(a.area() - b.area())).toBeLessThan(1e-3);
    const ba = a.boundingBox(), bb = b.boundingBox();
    expect(ba.min[1]).toBeGreaterThanOrEqual(-0.5 - 1e-3);
    for (const key of ["min", "max"]) for (const i of [0, 1]) expect(Math.abs(ba[key][i] - bb[key][i])).toBeLessThan(1e-3);
  });
  it("a cusp that does not retrace: equal stops match the constant width, a taper stays in bounds", () => {
    const cusp = () => pathProfile([0, 0]).cubicTo([3, 0], [3, 3], [0, 3]);
    const region = cusp().stroke([[0, 0.3], [1, 0.3]]);
    expect(validateProfile(region).ok).toBe(true);
    const ba = k.shape2d(region).boundingBox(), bb = k.shape2d(cusp().stroke(0.3)).boundingBox();
    expect(ba.max[1]).toBeCloseTo(2.25 + 0.15, 3);        // the tip is capped
    for (const key of ["min", "max"]) for (const i of [0, 1]) expect(Math.abs(ba[key][i] - bb[key][i])).toBeLessThan(1e-3);
    const tapered = cusp().stroke([[0, 0.3], [1, 0.6]]);
    expect(validateProfile(tapered).ok).toBe(true);
    // The path never goes left of x = 0 and the half width at its start is 0.15.
    expect(k.shape2d(tapered).boundingBox().min[0]).toBeGreaterThanOrEqual(-0.15 - 1e-3);
  });
});

describe("pathProfile.stroke (stops) piece budget", () => {
  it("refuses an outline that would need more than 100000 curve pieces, quickly", () => {
    // 60,000 short lines: two pieces each (one a side) is 120,000.
    let b = pathProfile([0, 0]);
    for (let i = 1; i <= 60000; i++) b = b.lineTo([i * 0.01, i % 2 ? 0.001 : 0]);
    const t0 = performance.now();
    expect(() => b.stroke([[0, 0.1], [1, 0.2]]))
      .toThrow("pathProfile: stroke needs more than 100000 curve pieces for this width — simplify the path or its width stops");
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
