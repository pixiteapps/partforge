// The rim band's cross-section, exposed from mesh-fillet.js so the stitched rim
// round (boolean-free fast path) uses exactly the points the sweep does.
import { describe, expect, it } from "vitest";
import { blendSegs, rimProfile } from "../src/framework/geometry/mesh-fillet.js";

describe("rimProfile", () => {
  it("fillet matches the sweep's cross-section", () => {
    const r = 0.6;
    const pSegs = blendSegs(116, r, 1.5e-3);
    const p = rimProfile("fillet", r, pSegs);
    expect(p.length).toBe(Math.ceil(pSegs / 4) + 1);
    expect(p[0].inset).toBeCloseTo(0, 12);
    expect(Math.abs(p[0].drop - r)).toBeLessThan(1e-12);
    expect(Math.abs(p.at(-1).inset - r)).toBeLessThan(1e-12);
    expect(Math.abs(p.at(-1).drop)).toBeLessThan(1e-12);
    const th = Math.PI / 2 / (p.length - 1);
    const want = r * Math.sqrt(th / Math.sin(th));
    for (let i = 1; i < p.length - 1; i++)
      expect(Math.abs(Math.hypot(r - p[i].inset, r - p[i].drop) - want)).toBeLessThan(1e-12);
    for (let i = 1; i < p.length; i++) {
      expect(p[i].inset).toBeGreaterThan(p[i - 1].inset);
      expect(p[i].drop).toBeLessThan(p[i - 1].drop);
    }
  });
  it("chamfer is one band", () => {
    expect(rimProfile("chamfer", 2, 99)).toEqual([{ inset: 0, drop: 2 }, { inset: 2, drop: 0 }]);
  });
});
