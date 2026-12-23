import { describe, it, expect } from "vitest";
import { pathProfile } from "../src/framework/geometry/polygon.js";

const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];

describe("pathProfile.smoothTo", () => {
  it("emits one cubic per point and passes through each point", () => {
    const c = pathProfile([0, 0]).lineTo([10, 0]).smoothTo([[20, 5], [30, 0]]).lineTo([30, -5]).close();
    expect(c.segments).toHaveLength(4);
    expect(c.segments[1]).toMatchObject({ to: [20, 5] });
    expect(c.segments[1].c1).toBeDefined();
    expect(c.segments[2].to).toEqual([30, 0]);
  });
  it("starts tangent to the segment before it", () => {
    const c = pathProfile([0, 0]).lineTo([10, 0]).smoothTo([[20, 5], [30, 0]]).close();
    expect(c.segments[1].c1[1]).toBeCloseTo(0, 9);
    expect(c.segments[1].c1[0]).toBeGreaterThan(10);
  });
  it("is tangent-continuous at an interior point", () => {
    const c = pathProfile([0, 0]).smoothTo([[10, 4], [20, 0], [30, 6]]).close();
    const into = sub(c.segments[0].to, c.segments[0].c2), out = sub(c.segments[1].c1, c.segments[0].to);
    expect(cross(into, out)).toBeCloseTo(0, 9);
    expect(into[0] * out[0] + into[1] * out[1]).toBeGreaterThan(0);
  });
  it("treats a null opts as empty", () => {
    expect(() => pathProfile([0, 0]).smoothTo([[10, 0]], null)).not.toThrow();
  });
  it("honours startTangent and endTangent", () => {
    const c = pathProfile([0, 0]).smoothTo([[10, 0]], { startTangent: [0, 1], endTangent: [0, -1] }).close();
    expect(c.segments[0].c1[0]).toBeCloseTo(0, 9);
    expect(c.segments[0].c2[0]).toBeCloseTo(10, 9);
    expect(c.segments[0].c1[1]).toBeGreaterThan(0);
    expect(c.segments[0].c2[1]).toBeGreaterThan(0);
  });
  it("refuses a repeated point by name", () => {
    expect(() => pathProfile([0, 0]).smoothTo([[5, 5], [5, 5]])).toThrow(/pathProfile: smoothTo point 1 repeats the point before it/);
    expect(() => pathProfile([0, 0]).smoothTo([[0, 0]])).toThrow(/pathProfile: smoothTo point 0 repeats the point before it/);
    expect(() => pathProfile([0, 0]).smoothTo([])).toThrow(/pathProfile: smoothTo needs at least one point/);
  });
  it("starts tangent to a preceding arc and a preceding cubic", () => {
    // ccw quarter arc (10,0)->(0,10) about the origin ends heading -x
    const a = pathProfile([10, 0]).arcTo([0, 10], [Math.SQRT1_2 * 10, Math.SQRT1_2 * 10]).smoothTo([[-10, 15]]).close();
    expect(a.segments[1].c1[1]).toBeCloseTo(10, 9);
    expect(a.segments[1].c1[0]).toBeLessThan(0);
    const b = pathProfile([0, 0]).cubicTo([10, 0], [3, 5], [7, 5]).smoothTo([[20, 5]]).close();
    expect(cross(sub(b.segments[0].to, b.segments[0].c2), sub(b.segments[1].c1, b.segments[0].to))).toBeCloseTo(0, 9);
  });
});
