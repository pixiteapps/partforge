import { beforeAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootManifoldKernel } from "../src/testing.js";
import { pathProfile } from "../src/framework/geometry/polygon.js";
import { isStrokeContour } from "../src/framework/geometry/profile.js";
import { strokeRegions } from "../src/framework/geometry/stroke-outline.js";
import { lintPart } from "../src/lint.js";
import { walk, chainTo } from "./helpers/import-graph.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

describe("pathProfile.stroke (constant width)", () => {
  it("returns plain stroke data", () => {
    const s = pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
    expect(s).toEqual({ start: [0, 0], segments: [{ to: [10, 0] }], stroke: { width: 2, cap: "butt", join: "round" } });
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
    const sh = k.shape2d(pathProfile([5, 0]).arcTo([-5, 0], [0, 5]).arcTo([5, 0], [0, -5]).stroke(1));
    expect(sh.toContours()[0].holes).toHaveLength(1);
  });
  it("builds the same solid through extrude and prism as through shape2d", () => {
    const st = () => pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" });
    const a = k.shape2d(st()).extrude({ h: 3 }).volume();
    expect(k.extrude({ profile: st(), h: 3 }).volume()).toBeCloseTo(a, 6);
    expect(k.prism({ points: st(), h: 3 }).volume()).toBeCloseTo(a, 6);
    expect(a).toBeCloseTo(60, 6);
  });
  it("resolves a fold-over without throwing", () => {
    const sh = k.shape2d(pathProfile([0, 0]).arcTo([0.4, 0], [0.2, 0.2]).stroke(2));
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
  it("refuses a non-finite or array width (variable width is not here yet)", () => {
    const b = () => pathProfile([0, 0]).lineTo([10, 0]);
    expect(() => b().stroke(Infinity)).toThrow(/pathProfile: stroke width must be > 0 and finite/);
    expect(() => b().stroke(NaN)).toThrow(/pathProfile: stroke width must be > 0 and finite/);
    expect(() => b().stroke([[0, 1], [1, 2]])).toThrow(/pathProfile: stroke width must be > 0 and finite/);
  });
  it("snapshots the path: chaining after stroke() does not change the stroke", () => {
    const b = pathProfile([0, 0]).lineTo([10, 0]);
    const s = b.stroke(2);
    b.lineTo([10, 10]);
    expect(s.segments).toHaveLength(1);
  });
  it("isStrokeContour tells a stroke from a plain path", () => {
    expect(isStrokeContour(pathProfile([0, 0]).lineTo([10, 0]).stroke(2))).toBe(true);
    expect(isStrokeContour(pathProfile([0, 0]).lineTo([10, 0]).lineTo([0, 5]).close())).toBe(false);
    expect(isStrokeContour([[0, 0], [1, 0], [0, 1]])).toBe(false);
    expect(isStrokeContour(null)).toBe(false);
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
    const regions = strokeRegions(pathProfile([0, 0]).lineTo([10, 0]).stroke(2, { cap: "butt" }));
    expect(regions).toHaveLength(1);
    expect(regions[0].holes).toEqual([]);
  });
  it("revolves a stroke like any other path contour", () => {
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
        return kk.extrude({ profile: st, h: 3 }).union(kk.prism({ points: st, h: 3 })).union(kk.shape2d(st).extrude({ h: 3 }));
      } } },
      views: { main: { label: "Main" } },
    };
    const r = lintPart(part);
    expect(r.errors).toEqual([]);
  });
  // polygon.js already reaches paper-bridge.js through its `export … from "./contour-ops.js"`
  // re-exports (the 2-D editing surface it forwards for partforge/geometry). What must stay
  // paper-free is the builder's own code: everything polygon.js IMPORTS for itself.
  it("keeps the pathProfile builder's own imports free of paper.js", () => {
    const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
    const file = `${ROOT}/src/framework/geometry/polygon.js`;
    const own = [...readFileSync(file, "utf8").matchAll(/^import\s[\s\S]*?from\s*["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(own.length).toBeGreaterThan(0);
    const chains = [];
    for (const spec of own.filter((x) => x.startsWith("."))) {
      const entry = resolve(dirname(file), spec);
      const { files, importer } = walk(entry, "polygon.js import walk");
      for (const f of files) if (f.endsWith("/paper-bridge.js")) chains.push(chainTo(f, importer, ROOT));
    }
    expect(chains).toEqual([]);
  });
});
