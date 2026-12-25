import { beforeAll, describe, it, expect } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { pathProfile } from "../src/framework/geometry/polygon.js";
import { filletProfile, profileArea, validateProfile } from "../src/framework/geometry/contour-ops.js";
import { strokeRegions } from "../src/framework/geometry/stroke-outline.js";
import { lintPart } from "../src/lint.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

describe("pathProfile.stroke (constant width)", () => {
  it("returns the finished outline as one region", () => {
    const s = pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
    expect(Object.keys(s).sort()).toEqual(["holes", "outer"]);
    expect(s.holes).toEqual([]);
    expect(s.outer.segments).toHaveLength(4);
  });
  it("a butt stroke of a 10 mm line at width 2 has area 20", () => {
    expect(k.shape2d(pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" })).area()).toBeCloseTo(20, 6);
  });
  // Shape2D.area() measures an arc as paper.js's cubic approximation of it (a unit
  // circle reads 3.14247, not π), so an exact arc outline is checked against the area()
  // of the same circles, not against π itself.
  const circleArea = (r) => k.shape2d(pathProfile([r, 0]).arcTo([-r, 0], [0, r]).arcTo([r, 0], [0, -r]).close()).area();
  it("round caps add one full circle", () => {
    const a = k.shape2d(pathProfile([0, 0]).lineTo([10, 0]).stroke(2)).area();
    expect(a).toBeCloseTo(20 + Math.PI, 2);
    expect(a).toBeCloseTo(20 + circleArea(1), 9);
  });
  it("keeps arcs as arcs", () => {
    const sh = k.shape2d(pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).stroke(1, { cap: "butt" }));
    const outer = sh.toContours()[0].outer;
    expect(outer.segments.filter((s) => s.via)).toHaveLength(2);
    expect(sh.area()).toBeCloseTo(Math.PI * 5 * 1, 2);
    expect(sh.area()).toBeCloseTo((circleArea(5.5) - circleArea(4.5)) / 2, 9);
  });
  it("a path that closes on itself encloses a hole", () => {
    const st = pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).arcTo([5, 0], [0, -5]).stroke(1);
    expect(st.holes).toHaveLength(1);
    expect(k.shape2d(st).toContours()[0].holes).toHaveLength(1);
  });
  it("builds the same solid through extrude and prism as through shape2d", () => {
    const st = () => pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
    const a = k.shape2d(st()).extrude({ h: 3 }).volume();
    expect(k.extrude({ profile: st(), h: 3 }).volume()).toBeCloseTo(a, 6);
    // k.prism takes one contour, not an { outer, holes } region, so it gets the outer
    // ring of a stroke that has no holes.
    expect(st().holes).toEqual([]);
    expect(k.prism({ points: st().outer, h: 3 }).volume()).toBeCloseTo(a, 6);
    expect(a).toBeCloseTo(60, 6);
  });
  it("resolves a fold-over without throwing", () => {
    const st = pathProfile([0, 0]).arcTo([0.4, 0], [0.2, 0.2]).stroke(2);
    expect(st.holes).toEqual([]);
    const sh = k.shape2d(st);
    expect(sh.area()).toBeGreaterThan(0);
    expect(sh.toContours()).toHaveLength(1);
  });
  it("refuses bad input by name", () => {
    const b = () => pathProfile([0, 0]).lineTo([10, 0]);
    expect(() => pathProfile([0, 0]).stroke(2)).toThrow(/pathProfile: need ≥1 segment before stroke\(\)/);
    expect(() => b().stroke(0)).toThrow(/pathProfile: stroke width must be > 0 and finite/);
    expect(() => b().stroke(2, { cap: "flat" })).toThrow(/pathProfile: stroke cap must be "round", "butt" or "square"/);
    expect(() => b().stroke(2, { join: "miter" })).toThrow(/pathProfile: stroke join must be "round", "sharp" or "chamfer"/);
    expect(() => b().stroke(2, { caps: "butt" })).toThrow(/pathProfile: stroke has unknown key "caps"/);
  });

  // Beyond the brief's list.
  it("refuses a non-finite or non-number width", () => {
    const b = () => pathProfile([0, 0]).lineTo([10, 0]);
    expect(() => b().stroke(Infinity)).toThrow(/pathProfile: stroke width must be > 0 and finite/);
    expect(() => b().stroke(NaN)).toThrow(/pathProfile: stroke width must be > 0 and finite/);
    expect(() => b().stroke("2")).toThrow(/pathProfile: stroke width must be > 0 and finite/);
  });
  it("refuses options that are not an object", () => {
    const b = () => pathProfile([0, 0]).lineTo([10, 0]);
    expect(() => b().stroke(2, "butt")).toThrow("pathProfile: stroke options must be an object");
    expect(() => b().stroke(2, 3)).toThrow("pathProfile: stroke options must be an object");
    expect(() => b().stroke(2, ["butt"])).toThrow("pathProfile: stroke options must be an object");
    expect(() => b().stroke(2, null)).not.toThrow();
  });
  it("chaining after stroke() does not change the stroke", () => {
    const b = pathProfile([0, 0]).lineTo([10, 0]);
    const s = b.stroke(2, { cap: "butt" });
    const before = JSON.stringify(s);
    b.lineTo([10, 10]);
    expect(JSON.stringify(s)).toBe(before);
  });
  it("refuses a path with no length", () => {
    expect(() => pathProfile([0, 0]).lineTo([0, 0]).stroke(2)).toThrow(/pathProfile: stroke path has no length to outline/);
  });
  it("goes straight into the existing profile functions", () => {
    const st = pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
    expect(() => filletProfile(st, 0.2)).not.toThrow();
    // Rounding the four 90 degree corners by 0.2 removes 4 * (1 - pi/4) * 0.04 = 0.034.
    const filleted = profileArea(filletProfile(st, 0.2));
    expect(filleted).toBeLessThan(20);
    expect(filleted).toBeGreaterThan(19.5);
    expect(profileArea(st)).toBeCloseTo(20, 6);
    expect(k.shape2d(st).offset(0.1).area()).toBeGreaterThan(k.shape2d(st).area());
  });
  it("square caps extend each end by half the width", () => {
    expect(k.shape2d(pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "square" })).area()).toBeCloseTo(24, 6);
  });
  it("sharp and chamfer joins differ from round at a corner", () => {
    const at = (join) => k.shape2d(pathProfile([0, 0]).lineTo([10, 0]).lineTo([10, 10]).stroke(2, { cap: "butt", join })).area();
    // Two 10x2 legs overlap in a 1x1 square at the inside corner; the outer corner adds
    // a 1x1 square (sharp), a quarter disc (round) or a half square (chamfer).
    expect(at("sharp")).toBeCloseTo(40, 6);
    expect(at("round")).toBeCloseTo(39 + Math.PI / 4, 3);
    expect(at("chamfer")).toBeCloseTo(39.5, 6);
  });
  it("strokeRegions returns the filled area as regions", () => {
    const regions = strokeRegions({ start: [0, 0], segments: [{ to: [10, 0] }] }, { width: 2, cap: "butt", join: "round" });
    expect(regions).toHaveLength(1);
    expect(regions[0].holes).toEqual([]);
    expect(strokeRegions({ start: [0, 0], segments: [{ to: [0, 0] }] }, { width: 2, cap: "round", join: "round" })).toEqual([]);
  });
  it("revolves a stroke like any other region", () => {
    const st = pathProfile([5, 0]).lineTo([5, 10]).stroke(2, { cap: "butt" });
    // An annulus r 4..6, height 10.
    expect(k.revolve({ profile: st }).volume()).toBeCloseTo(Math.PI * (36 - 16) * 10, 0);
  });
  it("works as a boolean operand", () => {
    const plate = k.shape2d([[-5, -5], [15, -5], [15, 5], [-5, 5]]);
    const cut = plate.cut(pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" }));
    expect(cut.area()).toBeCloseTo(200 - 20, 6);
  });
  it("lints clean when a part extrudes a stroke", () => {
    const part = {
      meta: { title: "T" },
      defaults: {},
      parts: { body: { views: ["main"], build: (kk) => {
        const st = pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
        return kk.extrude({ profile: st, h: 3 }).union(kk.prism({ points: st.outer, h: 3 })).union(kk.shape2d(st).extrude({ h: 3 }));
      } } },
      views: { main: { label: "Main" } },
    };
    const r = lintPart(part);
    expect(r.errors).toEqual([]);
  });
});

// A cubic whose derivative vanishes inside it — a stationary point, where the path stops
// and turns back. [0,0] → [0,0] with both handles at [10,0] runs out to x = 7.5 (t = 0.5)
// and back along the same line, so it strokes exactly as the two lines it retraces.
describe("pathProfile.stroke of a cubic with a stationary point", () => {
  const cubic = () => pathProfile([0, 0]).cubicTo([0, 0], [10, 0], [10, 0]);
  const lines = () => pathProfile([0, 0]).lineTo([7.5, 0]).lineTo([0, 0]);
  it("a cubic that turns back on itself strokes as the two lines it retraces", () => {
    const a = k.shape2d(cubic().stroke(1)), b = k.shape2d(lines().stroke(1));
    expect(Math.abs(a.area() - b.area())).toBeLessThan(1e-3);
    const ba = a.boundingBox(), bb = b.boundingBox();
    for (const key of ["min", "max"]) for (const i of [0, 1]) expect(Math.abs(ba[key][i] - bb[key][i])).toBeLessThan(1e-3);
  });
  it("every join style strokes the turn-back as the two lines do", () => {
    for (const join of ["sharp", "chamfer"]) {
      const a = k.shape2d(cubic().stroke(1, { join })), b = k.shape2d(lines().stroke(1, { join }));
      expect(Math.abs(a.area() - b.area())).toBeLessThan(1e-3);
      expect(Math.abs(a.boundingBox().max[0] - b.boundingBox().max[0])).toBeLessThan(1e-3);
    }
  });
  it("a cusp that does not retrace still strokes to one valid region covering its tip", () => {
    // (0,0) → (3,0), handles (3,3) and (0,3): B'(0.5) = 0 at the tip (1.5, 2.25), where the
    // path arrives travelling +y and leaves travelling -y. The round join caps the tip.
    const region = pathProfile([0, 0]).cubicTo([3, 0], [3, 3], [0, 3]).stroke(0.5);
    expect(validateProfile(region).ok).toBe(true);
    expect(k.shape2d(region).boundingBox().max[1]).toBeCloseTo(2.25 + 0.25, 3);
  });
});
