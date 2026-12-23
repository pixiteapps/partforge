import { describe, it, expect } from "vitest";
import { pathProfile } from "../src/framework/geometry/polygon.js";
import { sampleBezier } from "../src/framework/geometry/profile.js";

const radiusError = (contour, center, r0, pitch, dir) => {
  let worst = 0, from = contour.start, turned = 0, prev = Math.atan2(from[1] - center[1], from[0] - center[0]);
  for (const s of contour.segments) {
    for (const p of sampleBezier(from, s.c1, s.c2, s.to, 16)) {
      const a = Math.atan2(p[1] - center[1], p[0] - center[0]);
      let d = a - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      turned += d; prev = a;
      const want = r0 + pitch * (dir * turned) / (2 * Math.PI);
      worst = Math.max(worst, Math.abs(Math.hypot(p[0] - center[0], p[1] - center[1]) - want));
    }
    from = s.to;
  }
  return worst;
};

describe("pathProfile.spiralTo", () => {
  it("ends one pitch further out after a full turn", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: 360, pitch: 1 }).close();
    const end = c.segments.at(-1).to;
    expect(end[0]).toBeCloseTo(3, 6);
    expect(end[1]).toBeCloseTo(0, 6);
  });
  it("stays within 0.001 mm of the true spiral over 2.5 turns", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: 900, pitch: 1.2 }).close();
    expect(radiusError(c, [0, 0], 2, 1.2, 1)).toBeLessThan(1e-3);
  });
  it("winds clockwise for a negative sweep", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: -90, pitch: 4 }).close();
    const end = c.segments.at(-1).to;
    expect(end[0]).toBeCloseTo(0, 6);
    expect(end[1]).toBeCloseTo(-3, 6);
  });
  it("accepts endRadius in place of pitch", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: 180, endRadius: 5 }).close();
    expect(c.segments.at(-1).to[0]).toBeCloseTo(-5, 6);
  });
  it("refuses bad input by name", () => {
    const b = () => pathProfile([2, 0]);
    expect(() => b().spiralTo([0, 0], { sweep: 90 })).toThrow(/pathProfile: spiralTo needs exactly one of pitch, endRadius/);
    expect(() => b().spiralTo([0, 0], { sweep: 90, pitch: 1, endRadius: 3 })).toThrow(/exactly one of pitch, endRadius/);
    expect(() => b().spiralTo([2, 0], { sweep: 90, pitch: 1 })).toThrow(/pathProfile: spiralTo start radius is 0/);
    expect(() => b().spiralTo([0, 0], { sweep: 0, pitch: 1 })).toThrow(/pathProfile: spiralTo sweep must be a non-zero finite number of degrees/);
    expect(() => b().spiralTo([0, 0], { sweep: 720, pitch: -2 })).toThrow(/pathProfile: spiralTo radius reaches 0/);
  });
  it("treats a null opts as empty and refuses by name", () => {
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], null)).toThrow(/pathProfile: spiralTo/);
  });
  it("continues smoothly into a following smoothTo", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: 90, pitch: 1 }).smoothTo([[-3, 3]]).close();
    const a = c.segments[0], b = c.segments[1];
    const into = [a.to[0] - a.c2[0], a.to[1] - a.c2[1]], out = [b.c1[0] - a.to[0], b.c1[1] - a.to[1]];
    expect(into[0] * out[1] - into[1] * out[0]).toBeCloseTo(0, 9);
    expect(into[0] * out[0] + into[1] * out[1]).toBeGreaterThan(0);
  });
  it("shrinks inward for a negative pitch", () => {
    const c = pathProfile([5, 0]).spiralTo([0, 0], { sweep: 360, pitch: -2 }).close();
    const end = c.segments.at(-1).to;
    expect(end[0]).toBeCloseTo(3, 6);
    expect(end[1]).toBeCloseTo(0, 6);
    expect(radiusError(c, [0, 0], 5, -2, 1)).toBeLessThan(1e-3);
  });
  it("accepts endRadius with a negative sweep", () => {
    const c = pathProfile([2, 0]).spiralTo([0, 0], { sweep: -180, endRadius: 5 }).close();
    const end = c.segments.at(-1).to;
    expect(end[0]).toBeCloseTo(-5, 6);
    expect(end[1]).toBeCloseTo(0, 6);
  });
  it("refuses a non-finite pitch", () => {
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], { sweep: 90, pitch: Infinity })).toThrow(/pathProfile: spiralTo pitch or endRadius must be a finite number/);
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], { sweep: 90, pitch: NaN })).toThrow(/pathProfile: spiralTo/);
  });
  it("refuses a sweep over 36000 degrees", () => {
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], { sweep: 36001, pitch: 1 })).toThrow("pathProfile: spiralTo sweep must be at most 36000 degrees");
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], { sweep: -36001, pitch: 1 })).toThrow("pathProfile: spiralTo sweep must be at most 36000 degrees");
    expect(() => pathProfile([2, 0]).spiralTo([0, 0], { sweep: 36000, pitch: 1 })).not.toThrow();
  });
  it("subdivides a tight, fast-growing spiral and still meets 0.001 mm", () => {
    const c = pathProfile([0.5, 0]).spiralTo([0, 0], { sweep: 360, pitch: 40 }).close();
    expect(c.segments.length).toBeGreaterThan(8);   // 8 quarter-turn-halves without any split
    expect(radiusError(c, [0, 0], 0.5, 40, 1)).toBeLessThan(1e-3);
  });
  // A spiral the subdivision cannot fit within 0.001 mm, or only in too many pieces, is
  // refused by name rather than returned off tolerance or in millions of segments.
  it("refuses a spiral it cannot hold to 0.001 mm", () => {
    expect(() => pathProfile([1, 0]).spiralTo([0, 0], { sweep: 45, pitch: 1e14 }))
      .toThrow("pathProfile: spiralTo cannot hold 0.001 mm on this spiral — reduce pitch or sweep");
  });
  it("refuses a spiral that needs more than 20000 segments, quickly", () => {
    const t0 = performance.now();
    expect(() => pathProfile([1, 0]).spiralTo([0, 0], { sweep: 36000, pitch: 1e4 }))
      .toThrow("pathProfile: spiralTo needs more than 20000 segments — reduce pitch or sweep");
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it("builds a full 100-turn spiral at a modest pitch within the budget, quickly", () => {
    const t0 = performance.now();
    const c = pathProfile([1, 0]).spiralTo([0, 0], { sweep: 36000, pitch: 1 }).close();
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(c.segments.length).toBeLessThanOrEqual(20000);
    expect(radiusError(c, [0, 0], 1, 1, 1)).toBeLessThan(1e-3);
  });
  it("leaves the builder as it was when it refuses", () => {
    const b = pathProfile([1, 0]).lineTo([2, 0]);
    expect(() => b.spiralTo([0, 0], { sweep: 45, pitch: 1e14 })).toThrow(/spiralTo cannot hold/);
    expect(b.close().segments).toEqual([{ to: [2, 0] }]);
  });
});
