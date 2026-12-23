// The goo shape helpers in partforge/organic: plain functions that return plain-data
// k.implicit nodes (a strand, a sheet, a drip, the melt/crisp composition), a seeded
// generator, and onSurface, which takes its distance function from the caller.
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import { gooRandom, gooStrand, gooSheet, gooDrip, goo, onSurface, gooSection, gooPuddle, gooWeb, validateImplicit } from "../src/framework/domains/organic/index.js";
import { readFileSync } from "node:fs";
import { implicitDistance } from "../src/framework/geometry/polygon.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { meshShells } from "./helpers/mesh-topology.js";

const valid = (root) => expect(() => validateImplicit({ root })).not.toThrow();

describe("gooRandom", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const five = (seed) => { const r = gooRandom(seed); return [r(), r(), r(), r(), r()]; };
    expect(five(12)).toEqual(five(12));
    expect(five(12)).not.toEqual(five(13));
    for (const v of five(12)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  it("rounds the seed, and treats a seed of 0 as 1", () => {
    const first = (seed) => gooRandom(seed)();
    expect(first(12.4)).toBe(first(12));
    expect(first(0)).toBe(first(1));
  });
});

describe("gooStrand", () => {
  // The catenoid law, as the JSDoc states it: r = waist · cosh((t − t0) / λ), λ set on each
  // side of the neck t0 so that r meets that end's radius.
  const law = (t, t0, ra, rb, w) => {
    const [end, half] = t < t0 ? [ra, t0] : [rb, 1 - t0];
    return end <= w ? w : w * Math.cosh((t - t0) / (half / Math.acosh(end / w)));
  };
  // A straight strand (sag 0) with evenly spaced points, so t is the point's index / steps.
  const straight = (a, b, opts) => gooStrand(a, b, { sag: 0, ...opts });

  it("end radii, waist, and end points", () => {
    const s = gooStrand([0, 0, 100], [10, 0, 0], { ends: [4, 6], waist: 1.5 });
    expect(s.kind).toBe("tube");
    expect(s.points.length).toBe(25);   // 24 steps by default
    expect(s.r.length).toBe(25);
    expect(s.points[0]).toEqual([0, 0, 100]);
    expect(s.points.at(-1)).toEqual([10, 0, 0]);
    expect(s.r[0]).toBe(4);
    expect(s.r.at(-1)).toBe(6);
    expect(Math.min(...s.r)).toBe(1.5);
  });
  it("defaults: ends 8, waist 3", () => {
    const s = gooStrand([0, 0, 100], [0, 0, 0]);
    expect(s.r[0]).toBe(8); expect(s.r.at(-1)).toBe(8);
    expect(Math.min(...s.r)).toBe(3);
  });
  it("follows the catenoid, necked 0.38 of the way from the higher end", () => {
    const s = straight([0, 0, 100], [0, 0, 0], { ends: [8, 6], waist: 3, steps: 50 });
    s.r.forEach((r, i) => expect(r).toBeCloseTo(law(i / 50, 0.38, 8, 6, 3), 2));
    expect(s.r[19]).toBe(3);   // the neck, 0.38 · 50 along
    // Thinnest at the neck and widening toward each end. Next to the neck the rounding to
    // 1e-2 mm can tie two neighbours; further out every step widens: no flat middle.
    for (let i = 1; i <= 19; i++) expect(s.r[i]).toBeLessThanOrEqual(s.r[i - 1]);
    for (let i = 20; i <= 50; i++) expect(s.r[i]).toBeGreaterThanOrEqual(s.r[i - 1]);
    for (let i = 1; i <= 16; i++) expect(s.r[i]).toBeLessThan(s.r[i - 1]);
    for (let i = 23; i <= 50; i++) expect(s.r[i]).toBeGreaterThan(s.r[i - 1]);
  });
  it("starting at the lower end puts the neck 0.62 of the way along; level ends, half way", () => {
    const up = straight([0, 0, 0], [0, 0, 100], { steps: 50 });
    up.r.forEach((r, i) => expect(r).toBeCloseTo(law(i / 50, 0.62, 8, 8, 3), 2));
    expect(up.r[31]).toBe(3);
    const level = straight([0, 0, 10], [100, 0, 10.4], { steps: 50 });   // within 0.5 mm
    level.r.forEach((r, i) => expect(r).toBeCloseTo(law(i / 50, 0.5, 8, 8, 3), 2));
  });
  it("an end no wider than the waist keeps that side at the waist", () => {
    const s = straight([0, 0, 100], [0, 0, 0], { ends: [2, 8], waist: 3, steps: 50 });
    for (let i = 0; i <= 19; i++) expect(s.r[i]).toBe(3);
    expect(s.r.at(-1)).toBe(8);
    const thin = straight([0, 0, 100], [0, 0, 0], { ends: 3, waist: 3 });
    expect(new Set(thin.r)).toEqual(new Set([3]));
  });
  it("scales the ends down on a strand shorter than 70 mm, never under the waist", () => {
    expect(straight([0, 0, 35], [0, 0, 0], { ends: 8, waist: 3 }).r[0]).toBe(4);      // 8 · 35/70
    expect(straight([0, 0, 70], [0, 0, 0], { ends: 8, waist: 3 }).r[0]).toBe(8);
    const short = straight([0, 0, 10], [0, 0, 0], { ends: 8, waist: 3 });
    expect(new Set(short.r)).toEqual(new Set([3]));                                    // 8 · 10/70 < 3
  });
  it("sags below the straight line, by sag · length at the control point", () => {
    const s = gooStrand([0, 0, 10], [20, 0, 10], { sag: 0.1, steps: 2 });
    // The curve's midpoint is halfway between the chord's midpoint and the control point.
    expect(s.points[1]).toEqual([10, 0, 9]);
    expect(s.r[0]).toBe(s.r[2]);   // level ends: the neck is half way
  });
  it("rounds coordinates to 1e-3 mm and radii to 1e-2 mm", () => {
    const s = gooStrand([0.1234567, 0, 0], [3.3333333, 1, 2], { steps: 3, waist: 1.23456 });
    for (const p of s.points) for (const v of p) expect(Math.round(v * 1000) / 1000).toBe(v);
    for (const v of s.r) expect(Math.round(v * 100) / 100).toBe(v);
  });
});

describe("gooStrand: neck", () => {
  // Arc-length fractions of a tube's points, and where its radius is least (the fractions
  // of every point at the minimum, since radii are rounded to 0.01).
  const fractions = (pts) => {
    const at = [0];
    for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(...pts[i].map((v, d) => v - pts[i - 1][d])));
    return at.map((v) => v / at.at(-1));
  };
  const neckSpan = (s) => {
    const f = fractions(s.points), m = Math.min(...s.r);
    const at = f.filter((_, i) => s.r[i] === m);
    return [Math.min(...at), Math.max(...at)];
  };
  const steps = 64, tol = 1 / steps;
  // Falling: a high, b low. 120 mm long, so the ends are not scaled.
  const hi = [0, 0, 100], lo = [60, 10, 0];

  it("the default is the old output, exactly", () => {
    expect(gooStrand([0, 0, 80], [0, 0, 0], { sag: 0, steps: 10 }).r).toEqual([8, 5.46, 3.95, 3.18, 3, 3.15, 3.52, 4.14, 5.04, 6.3, 8]);
    expect(gooStrand([0, 0, 35], [0, 0, 0], { sag: 0, steps: 4 }).r).toEqual([4, 3.11, 3.04, 3.34, 4]);
    expect(gooStrand([-40, 0, 30], [40, 0, 30], { steps: 4 }).r).toEqual([8, 4.05, 3, 4.05, 8]);
    for (const [a, b] of [[hi, lo], [lo, hi]]) {
      expect(gooStrand(a, b)).toEqual(gooStrand(a, b, { neck: 0.38 }));
    }
  });

  it("puts the thinnest point at neck of the length from the higher end; the ends keep their radii", () => {
    for (const neck of [0.1, 0.5, 0.9]) {
      for (const sag of [0, 0.15]) {
        const s = gooStrand(hi, lo, { neck, steps, sag, ends: [8, 6], waist: 2.5 });
        const [from, to] = neckSpan(s);
        expect(neck, `neck ${neck}, sag ${sag}`).toBeGreaterThanOrEqual(from - tol);
        expect(neck, `neck ${neck}, sag ${sag}`).toBeLessThanOrEqual(to + tol);
        expect(Math.min(...s.r)).toBe(2.5);
        expect([s.r[0], s.r.at(-1)]).toEqual([8, 6]);
        valid(s);
      }
    }
  });

  it("a rising strand measures the neck from b, its higher end", () => {
    const s = gooStrand(lo, hi, { neck: 0.2, steps, sag: 0 });
    const [from, to] = neckSpan(s);
    expect(0.8).toBeGreaterThanOrEqual(from - tol);
    expect(0.8).toBeLessThanOrEqual(to + tol);
  });

  it("a level strand: half way without neck, neck of the length from a with it", () => {
    const a = [-60, 0, 30], b = [60, 0, 30.4];
    const [f0, t0] = neckSpan(gooStrand(a, b, { steps, sag: 0 }));
    expect(0.5).toBeGreaterThanOrEqual(f0 - tol);
    expect(0.5).toBeLessThanOrEqual(t0 + tol);
    const [f1, t1] = neckSpan(gooStrand(a, b, { steps, sag: 0, neck: 0.2 }));
    expect(0.2).toBeGreaterThanOrEqual(f1 - tol);
    expect(0.2).toBeLessThanOrEqual(t1 + tol);
    // Measured from a, not from the (barely) higher b.
    expect(t1).toBeLessThan(0.5);
  });

  it("refuses a neck outside 0.1 to 0.9, or not a number", () => {
    for (const neck of [0.09, 0.95, 0, 1, -0.5, NaN, Infinity, "0.5", null]) {
      expect(() => gooStrand(hi, lo, { neck }), String(neck)).toThrow("gooStrand: neck must be a number from 0.1 to 0.9");
    }
    expect(() => gooStrand(hi, lo, { neck: 0.1 })).not.toThrow();
    expect(() => gooStrand(hi, lo, { neck: 0.9 })).not.toThrow();
  });
});

describe("gooSheet, gooDrip, goo: structure", () => {
  it("gooSheet without a hole is a triangle", () => {
    expect(gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0])).toEqual({ kind: "triangle", a: [0, 0, 0], b: [10, 0, 0], c: [0, 10, 0], r: 1.2 });
  });
  it("gooSheet with a hole subtracts a capsule along incentre → c, in the plane", () => {
    const n = gooSheet([0, 0, 0], [60, 0, 0], [30, 50, 0], { hole: 0.8 });
    expect(n.kind).toBe("subtract");
    expect(n.k).toBe(1.5);
    expect(n.damped).toBe(true);
    expect(n.children[0].kind).toBe("triangle");
    const cap = n.children[1];
    expect(cap.kind).toBe("capsule");
    const side = Math.hypot(30, 50), inr = 2 * 1500 / (60 + 2 * side);
    expect(cap.r).toBeCloseTo(0.8 * 0.55 * inr, 2);
    const half = 0.7 * 0.8 * 0.55 * inr;
    // Isosceles about x = 30: the incentre is on that line, one inradius above ab.
    expect(cap.a).toEqual([30, Math.round((inr - half) * 1000) / 1000, 0]);
    expect(cap.b).toEqual([30, Math.round((inr + half) * 1000) / 1000, 0]);
  });
  it("gooSheet: at hole 1 the capsule stays inside every triangle, a radius clear of each edge", () => {
    const tris = {
      equilateral: [[0, 0, 0], [40, 0, 0], [20, 20 * Math.sqrt(3), 0]],
      right: [[0, 0, 0], [50, 0, 0], [0, 30, 0]],
      longThin: [[0, 0, 0], [200, 0, 0], [100, 12, 0]],
      thinTowardC: [[0, 0, 0], [12, 0, 0], [6, 200, 0]],
      tilted: [[5, -3, 2], [45, 4, 30], [-8, 35, 18]],
    };
    const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const unit = (u) => { const l = Math.hypot(...u); return u.map((x) => x / l); };
    for (const [name, [a, b, c]] of Object.entries(tris)) {
      const cap = gooSheet(a, b, c, { r: 0.5, hole: 1 }).children[1];
      const n = unit(cross(sub(b, a), sub(c, a)));
      for (let i = 0; i <= 10; i++) {
        const p = [0, 1, 2].map((d) => cap.a[d] + (i / 10) * (cap.b[d] - cap.a[d]));
        expect(Math.abs(dot(n, sub(p, a))), `${name}: in the plane`).toBeLessThan(2e-3);
        for (const [u, v, w] of [[a, b, c], [b, c, a], [c, a, b]]) {
          let m = unit(cross(sub(v, u), n));
          if (dot(m, sub(w, u)) < 0) m = m.map((x) => -x);   // inward
          expect(dot(m, sub(p, u)), `${name}: clear of an edge`).toBeGreaterThanOrEqual(cap.r - 2e-3);
        }
      }
    }
  });
  it("gooDrip stays above the ground", () => {
    const [cap, ball] = gooDrip([0, 0, 8], { length: 30 });
    expect(cap.kind).toBe("capsule");
    expect(ball.kind).toBe("sphere");
    expect(cap.a).toEqual([0, 0, 10]);
    expect(cap.r).toEqual([3.4, 1.5]);
    expect(ball.r).toBe(3);
    expect(ball.at).toEqual(cap.b);
    expect(cap.b[2] - 1.5).toBeGreaterThanOrEqual(0);
    expect(ball.at[2] - ball.r).toBeGreaterThanOrEqual(0);
    expect(ball.at[2]).toBe(3);
  });
  it("gooDrip hangs its full length when there is room", () => {
    const [cap, ball] = gooDrip([1, 2, 40]);
    expect(cap.a).toEqual([1, 2, 42]);
    expect(cap.b).toEqual([1, 2, 22]);
    expect(ball.at).toEqual([1, 2, 22]);
  });
  it("goo: melt is damped, crisp is not in the melt, and the crisp union is damped too", () => {
    const m = [{ kind: "sphere", r: 5 }, { kind: "sphere", r: 5, at: [6, 0, 0] }];
    const c = [{ kind: "triangle", a: [0, 0, 0], b: [10, 0, 0], c: [0, 10, 0], r: 1 }];
    const g = goo({ melt: m, crisp: c });
    expect(g).toEqual({ kind: "union", k: 2, damped: true, children: [{ kind: "union", k: 6, damped: true, children: m }, ...c] });
    expect(g.children[0].children).not.toBe(m);   // a copy, so a later push into `m` does not reach the spec
    expect(goo({ melt: m, k: 4 })).toEqual({ kind: "union", k: 4, damped: true, children: m });
    expect(goo({ melt: m, crisp: c, fillet: 0.5 }).k).toBe(0.5);
  });
  it("goo with k 0 is a hard union the grammar accepts, still marked damped", () => {
    const m = [{ kind: "sphere", r: 5 }, { kind: "sphere", r: 5, at: [6, 0, 0] }];
    const g = goo({ melt: m, k: 0 });
    expect(g).toEqual({ kind: "union", k: 0, damped: true, children: m });
    valid(g);
  });
  it("keeps key order stable, so a spec's hash is stable", () => {
    expect(Object.keys(gooStrand([0, 0, 0], [10, 0, 0]))).toEqual(["kind", "points", "r"]);
    expect(Object.keys(gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0]))).toEqual(["kind", "a", "b", "c", "r"]);
    expect(Object.keys(gooSheet([0, 0, 0], [60, 0, 0], [30, 50, 0], { hole: 0.5 }))).toEqual(["kind", "k", "damped", "children"]);
    const [cap, ball] = gooDrip([0, 0, 40]);
    expect(Object.keys(cap)).toEqual(["kind", "a", "b", "r"]);
    expect(Object.keys(ball)).toEqual(["kind", "r", "at"]);
    const g = goo({ melt: [{ kind: "sphere", r: 1 }], crisp: [{ kind: "sphere", r: 1 }] });
    expect(Object.keys(g)).toEqual(["kind", "k", "damped", "children"]);
    expect(Object.keys(g.children[0])).toEqual(["kind", "k", "damped", "children"]);
    expect(JSON.stringify(gooStrand([1, 2, 3], [9, 8, 7]))).toBe(JSON.stringify(gooStrand([1, 2, 3], [9, 8, 7])));
  });
});

describe("onSurface", () => {
  it("lands on the level set", () => {
    const distance = implicitDistance({ kind: "sphere", r: 10 });
    const { point, normal } = onSurface(distance, [3, 4, 20], 1.5);
    expect(Math.abs(distance(...point) - 1.5)).toBeLessThan(1e-3);
    const len = Math.hypot(...point);
    const radial = point.map((v) => v / len);
    expect(normal[0] * radial[0] + normal[1] * radial[1] + normal[2] * radial[2]).toBeGreaterThan(0.999);
    expect(Math.hypot(...normal)).toBeCloseTo(1, 9);
  });
  it("defaults the offset to 0, and works from inside", () => {
    const distance = implicitDistance({ kind: "sphere", r: 10 });
    const { point } = onSurface(distance, [1, 2, 3]);
    expect(Math.abs(distance(...point))).toBeLessThan(1e-3);
  });
});

it("every helper output validates", () => {
  valid(gooStrand([0, 0, 50], [10, 0, 0], { ends: [4, 6], waist: 1.5 }));
  valid(gooStrand([0, 0, 0], [10, 0, 0], { ends: 2, steps: 1 }));
  valid(gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0]));
  valid(gooSheet([0, 0, 0], [60, 0, 0], [30, 50, 0], { hole: 0.8 }));
  for (const n of gooDrip([0, 0, 8], { length: 30 })) valid(n);
  const melt = [gooStrand([0, 0, 50], [10, 0, 0]), ...gooDrip([5, 0, 30])];
  valid(goo({ melt }));
  valid(goo({ melt, crisp: [gooSheet([0, 0, 0], [60, 0, 0], [30, 50, 0], { hole: 0.8 })] }));
});

it("bad input throws with the helper's name", () => {
  expect(() => gooStrand([0, 0, 0], [0, 0, 0])).toThrow("gooStrand: a and b are the same point");
  expect(() => gooSheet([0, 0, 0], [1, 0, 0], [2, 0, 0])).toThrow("gooSheet: the three points are in a line");
  expect(() => goo({ melt: [] })).toThrow("goo: melt needs at least one node");

  expect(() => gooRandom(NaN)).toThrow("gooRandom: seed must be a finite number");
  expect(() => gooStrand([0, 0], [1, 0, 0])).toThrow("gooStrand: a must be three finite numbers");
  expect(() => gooStrand([0, 0, 0], [1, Infinity, 0])).toThrow("gooStrand: b must be three finite numbers");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { ends: [1, 2, 3] })).toThrow("gooStrand: ends must be a number > 0 or [atA, atB]");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { ends: -1 })).toThrow("gooStrand: ends must be a number > 0 or [atA, atB]");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { waist: 0 })).toThrow("gooStrand: waist must be a number > 0");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { sag: NaN })).toThrow("gooStrand: sag must be a finite number");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { steps: 0 })).toThrow("gooStrand: steps must be a whole number from 1 to 64");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { steps: 2.5 })).toThrow("gooStrand: steps must be a whole number from 1 to 64");
  expect(() => gooStrand([0, 0, 0], [1, 0, 0], { steps: 65 })).toThrow("gooStrand: steps must be a whole number from 1 to 64");
  expect(gooStrand([0, 0, 0], [1, 0, 0], { steps: 64 }).points.length).toBe(65);

  expect(() => gooSheet([0, 0, 0], [1, 0, 0], [0, 0, 0])).toThrow("gooSheet: the three points are in a line");
  expect(() => gooSheet([0, 0, 0], [1, 0, 0], ["0", 1, 0])).toThrow("gooSheet: c must be three finite numbers");
  expect(() => gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0], { r: 0 })).toThrow("gooSheet: r must be a number > 0");
  expect(() => gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0], { hole: 1.5 })).toThrow("gooSheet: hole must be a number from 0 to 1");
  expect(() => gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0], { hole: 0.1 })).toThrow("gooSheet: the hole is smaller than the sheet is thick");

  expect(() => gooDrip([0, 0, NaN])).toThrow("gooDrip: at must be three finite numbers");
  expect(() => gooDrip([0, 0, 1])).toThrow("gooDrip: no room to hang below at");
  expect(() => gooDrip([0, 0, 10], { length: 0 })).toThrow("gooDrip: length must be a number > 0");
  expect(() => gooDrip([0, 0, 10], { r: -1 })).toThrow("gooDrip: r must be a number > 0");
  expect(() => gooDrip([0, 0, 10], { tip: 0 })).toThrow("gooDrip: tip must be a number > 0");
  expect(() => gooDrip([0, 0, 10], { bulb: Infinity })).toThrow("gooDrip: bulb must be a number > 0");

  expect(() => goo({})).toThrow("goo: melt must be an array of nodes");
  expect(() => goo({ melt: [5] })).toThrow("goo: melt must be an array of nodes");
  expect(() => goo({ melt: [{ kind: "sphere", r: 1 }], crisp: {} })).toThrow("goo: crisp must be an array of nodes");
  expect(() => goo({ melt: [{ kind: "sphere", r: 1 }], k: -1 })).toThrow("goo: k must be a number ≥ 0");
  expect(() => goo({ melt: [{ kind: "sphere", r: 1 }], fillet: NaN })).toThrow("goo: fillet must be a number ≥ 0");
  expect(() => goo()).toThrow("goo: melt must be an array of nodes");

  const d = implicitDistance({ kind: "sphere", r: 10 });
  expect(() => onSurface(null, [0, 0, 20])).toThrow("onSurface: distance must be a function (x, y, z) => mm");
  expect(() => onSurface(d, [0, 20])).toThrow("onSurface: point must be three finite numbers");
  expect(() => onSurface(d, [0, 0, 20], NaN)).toThrow("onSurface: offset must be a finite number");
  expect(() => onSurface(() => 1, [0, 0, 20])).toThrow("onSurface: the distance has no slope at point");
  expect(() => onSurface(() => NaN, [0, 0, 20])).toThrow("onSurface: the distance is not a finite number at point");
});

describe("review fixes", () => {
  it("gooStrand: ends that round to the same point are the same point", () => {
    expect(() => gooStrand([0, 0, 0], [0.0004, 0, 0])).toThrow("gooStrand: a and b are the same point");
    expect(() => gooStrand([1, 2, 3], [1.0001, 2.0002, 2.9998])).toThrow("gooStrand: a and b are the same point");
    expect(gooStrand([0, 0, 0], [0.001, 0, 0]).points.at(-1)).toEqual([0.001, 0, 0]);
  });
  it("gooSheet: judges a line on the corners it emits, as the grammar does", () => {
    expect(() => gooSheet([0, 0, 0], [1, 0, 0], [0.5, 0.0004, 0])).toThrow("gooSheet: the three points are in a line");
    expect(() => gooSheet([0, 0, 0], [100, 0, 0], [50, 0.0004, 0], { hole: 0.5 })).toThrow("gooSheet: the three points are in a line");
    // Any sheet it returns passes the grammar, across near-line triangles of many sizes.
    const rand = gooRandom(7);
    let returned = 0;
    for (let i = 0; i < 2000; i++) {
      const s = 10 ** (rand() * 5 - 2);
      const a = [0, 0, 0], b = [s, 0, 0], c = [s * rand(), s * (rand() - 0.5) * 10 ** (-rand() * 6), s * (rand() - 0.5) * 1e-3];
      let n;
      try { n = gooSheet(a, b, c, { r: 0.01 }); } catch (e) { expect(e.message).toBe("gooSheet: the three points are in a line"); continue; }
      returned++;
      valid(n);
    }
    expect(returned).toBeGreaterThan(100);
  });
  it("gooDrip: the foot stops at max(bulb, tip), so nothing goes below z = 0", () => {
    const [cap, ball] = gooDrip([0, 0, 1], { bulb: 1, tip: 2.5 });
    expect(cap.b[2]).toBe(2.5);
    expect(cap.b[2] - cap.r[1]).toBeGreaterThanOrEqual(0);
    expect(ball.at[2] - ball.r).toBeGreaterThanOrEqual(0);
    expect(() => gooDrip([0, 0, 0.4], { bulb: 1, tip: 2.5 })).toThrow("gooDrip: no room to hang below at");
    expect(() => gooDrip([0, 0, 0.5], { bulb: 1, tip: 2.5 })).toThrow("gooDrip: no room to hang below at");
  });
});

it("the helpers are pure: every call returns new arrays", () => {
  const a = [0, 0, 50], b = [10, 0, 0];
  const s = gooStrand(a, b);
  s.points[0][0] = 99;
  expect(a).toEqual([0, 0, 50]);
  expect(gooStrand(a, b).points[0]).toEqual([0, 0, 50]);
});

describe("gooSection", () => {
  // The lobe tables, as the JSDoc and the guide state them: [u, v, s] per lobe, and the
  // union's k for a tube 3 mm thin.
  const TABLE = {
    oval: { k: 2.5, lobes: [[-0.55, 0, 0.78], [0.55, 0, 0.78]] },
    ribbon: { k: 2, lobes: [[-1.05, 0, 0.6], [0, 0, 0.66], [1.05, 0, 0.6]] },
    ridged: { k: 1.2, lobes: [[-0.6, 0.12, 0.8], [0.62, -0.18, 0.58]] },
    lobed: { k: 1.5, lobes: [[-0.75, -0.2, 0.62], [0.1, 0.35, 0.7], [0.85, -0.25, 0.5]] },
  };
  const strand = gooStrand([-30, 5, 70], [25, -10, 0]);
  const vertical = gooStrand([0, 0, 80], [0, 0, 0], { sag: 0 });
  const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const dir = (a, b) => { const l = d3(a, b); return [0, 1, 2].map((i) => (b[i] - a[i]) / l); };
  const angle = (a, b) => Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));

  it("refuses what is not a tube, or a bad option", () => {
    const bad = [
      [{ kind: "sphere", r: 2 }, {}, /tube must be a tube node/],
      [{ ...strand, at: [0, 0, 50] }, {}, /tube has `at`; gooSection takes a tube in part coordinates/],
      [{ ...strand, frame: "pad" }, {}, /tube has `frame`/],
      [{ ...strand, label: "neck" }, {}, /tube has `label`/],
      [null, {}, /tube must be a tube node/],
      [{ kind: "tube", points: [[0, 0, 0]], r: 2 }, {}, /at least two/],
      [{ kind: "tube", points: [[0, 0, 0], [0, 0, 5]], r: [2] }, {}, /one radius per point/],
      [{ kind: "tube", points: [[0, 0, 0], [0, 0, 5]], r: [2, -1] }, {}, /tube.r must be/],
      [{ kind: "tube", points: [[0, 0, 0], [0, 0, 5]], r: 0 }, {}, /tube.r must be/],
      [strand, { shape: "star" }, /shape must be one of oval, ribbon, ridged, lobed/],
      [strand, { flat: 1.5 }, /flat must be a number from 0 to 1/],
      [strand, { flat: -0.1 }, /flat must be a number from 0 to 1/],
      [strand, { turn: NaN }, /turn must be a finite number/],
      [strand, { twist: Infinity }, /twist must be a finite number/],
      [strand, { across: [1, 0] }, /across must be three finite numbers/],
      [strand, { across: [0, 0, 0] }, /across must not be \[0, 0, 0\]/],
      [strand, { minR: -1 }, /minR must be a number ≥ 0/],
      [strand, { endFlat: 1.2 }, /endFlat must be a number from 0 to 1/],
      [strand, { endFlat: -0.5 }, /endFlat must be a number from 0 to 1/],
    ];
    for (const [tube, opts, re] of bad) expect(() => gooSection(tube, opts)).toThrow(re);
    expect(() => gooSection(strand, { shape: "star" })).toThrow(/^gooSection: /);
  });

  it("flat 0 returns the tube itself", () => {
    expect(gooSection(strand, { flat: 0 })).toBe(strand);
    expect(gooSection(strand, { shape: "ribbon", flat: 0, turn: 1, twist: 1 })).toBe(strand);
  });

  it("a damped union of one tube per lobe, on the tube's points, with the scaled radii and k", () => {
    const rmin = Math.min(...strand.r);
    for (const [shape, { k, lobes }] of Object.entries(TABLE)) {
      for (const flat of [1, 0.5]) {
        const out = gooSection(strand, { shape, flat });
        expect(out.kind).toBe("union");
        expect(out.damped).toBe(true);
        expect(out.children.length, shape).toBe(lobes.length);
        expect(out.k).toBe(Math.round(k * flat * (rmin / 3) * 100) / 100);
        out.children.forEach((c, j) => {
          expect(c.kind).toBe("tube");
          expect(c.points.length).toBe(strand.points.length);
          c.r.forEach((r, i) => expect(r).toBe(Math.max(0.01, Math.round((1 + (lobes[j][2] - 1) * flat) * strand.r[i] * 100) / 100)));
        });
        valid(out);
      }
    }
    // The default shape is the oval, at flat 1.
    expect(gooSection(strand)).toEqual(gooSection(strand, { shape: "oval", flat: 1 }));
  });

  it("every point lies its lobe's offset from the centre line", () => {
    for (const [shape, { lobes }] of Object.entries(TABLE)) {
      const out = gooSection(strand, { shape, turn: 0.7, twist: -1 });
      out.children.forEach((c, j) => c.points.forEach((q, i) => {
        const reach = Math.hypot(lobes[j][0], lobes[j][1]) * strand.r[i];
        expect(d3(q, strand.points[i])).toBeLessThanOrEqual(reach + 0.002);
        // No end easing by default and flat 1: each lobe sits its full offset out.
        expect(d3(q, strand.points[i])).toBeGreaterThanOrEqual(reach - 0.002);
      }));
    }
  });

  it("is deterministic, with coordinates rounded to 1e-3 mm and radii to 1e-2 mm", () => {
    const opts = { shape: "lobed", turn: 1.3, twist: 0.9 };
    expect(JSON.stringify(gooSection(strand, opts))).toBe(JSON.stringify(gooSection(strand, opts)));
    for (const c of gooSection(strand, opts).children) {
      for (const q of c.points) for (const v of q) expect(Math.round(v * 1000) / 1000).toBe(v);
      for (const r of c.r) expect(Math.round(r * 100) / 100).toBe(r);
    }
  });

  it("the wide direction starts horizontal, across the chord; turn and twist rotate it about the tangent", () => {
    // A straight tube along y: the default wide direction is chord × z, along ±x.
    const tube = { kind: "tube", points: Array.from({ length: 11 }, (_, i) => [0, i * 8, 20]), r: 3 };
    const wide = (out, i) => dir(out.children[0].points[i], out.children[2].points[i]);
    const plain = gooSection(tube, { shape: "ribbon" });
    expect(angle(wide(plain, 5), [1, 0, 0])).toBeCloseTo(0, 3);
    const turned = gooSection(tube, { shape: "ribbon", turn: Math.PI / 2 });
    expect(angle(wide(turned, 5), [0, 0, 1])).toBeCloseTo(0, 3);
    const twisted = gooSection(tube, { shape: "ribbon", twist: 1 });
    expect(angle(wide(twisted, 0), wide(twisted, 10))).toBeCloseTo(1, 2);
    expect(angle(wide(twisted, 5), [1, 0, 0])).toBeCloseTo(0, 3);   // t = 0.5: no twist there
    // `across` sets the starting direction.
    expect(angle(wide(gooSection(tube, { shape: "ribbon", across: [0, 1, 1] }), 5), [0, 0, 1])).toBeCloseTo(0, 3);
  });

  it("a vertical tube, and an `across` along the tangent, give finite points", () => {
    const finite = (out) => out.children.every((c) => c.points.every((q) => q.every(Number.isFinite)));
    const v = gooSection(vertical, { shape: "ribbon" });
    expect(finite(v)).toBe(true);
    // A vertical chord has no horizontal perpendicular: the wide direction is x.
    expect(angle(dir(v.children[0].points[12], v.children[2].points[12]), [1, 0, 0])).toBeCloseTo(0, 3);
    // across along the tube: the axis least aligned with the tangent (y, before z) stands in.
    const tube = { kind: "tube", points: [[0, 0, 0], [10, 0, 0], [20, 0, 0]], r: 2 };
    const p = gooSection(tube, { shape: "ribbon", across: [1, 0, 0] });
    expect(finite(p)).toBe(true);
    expect(angle(dir(p.children[0].points[1], p.children[2].points[1]), [0, 1, 0])).toBeCloseTo(0, 3);
    valid(p);
  });

  it("by default keeps the full width to both ends", () => {
    const out = gooSection(vertical, { shape: "ribbon" });
    const ratio = (i) => d3(out.children[0].points[i], vertical.points[i]) / (1.05 * vertical.r[i]);
    for (let i = 0; i <= 24; i++) expect(ratio(i)).toBeCloseTo(1, 2);
    expect(gooSection(vertical, { shape: "ribbon", endFlat: 1 })).toEqual(out);
  });

  it("endFlat below 1 eases the offsets to endFlat at each end, full from 30% to 70% of the length", () => {
    const out = gooSection(vertical, { shape: "ribbon", endFlat: 0.5 });
    const ratio = (i) => d3(out.children[0].points[i], vertical.points[i]) / (1.05 * vertical.r[i]);
    expect(ratio(0)).toBeCloseTo(0.5, 2);
    expect(ratio(24)).toBeCloseTo(0.5, 2);
    for (let i = 8; i <= 16; i++) expect(ratio(i)).toBeCloseTo(1, 2);   // t from 1/3 to 2/3
    expect(ratio(3)).toBeGreaterThan(0.5);
    expect(ratio(3)).toBeLessThan(1);
    // At 0 the ends close to the centre line.
    const shut = gooSection(vertical, { shape: "ribbon", endFlat: 0 });
    expect(d3(shut.children[0].points[0], vertical.points[0])).toBeLessThan(0.002);
  });

  it("carries a tube's smooth flag onto every lobe, and refuses one that is not true or false", () => {
    const tube = { kind: "tube", points: [[0, 0, 0], [0, 10, 0], [0, 20, 5]], r: [3, 2, 3] };
    for (const smooth of [true, false]) {
      const out = gooSection({ ...tube, smooth }, { shape: "ribbon" });
      expect(out.children.map((c) => c.smooth)).toEqual([smooth, smooth, smooth]);
      valid(out);
      // Apart from the flag, the same lobes as without it.
      expect(out.children.map(({ smooth: _s, ...rest }) => rest)).toEqual(gooSection(tube, { shape: "ribbon" }).children);
    }
    expect(gooSection(tube, { shape: "ribbon" }).children.every((c) => !("smooth" in c))).toBe(true);
    expect(gooSection({ ...tube, smooth: true }, { flat: 0 })).toEqual({ ...tube, smooth: true });
    expect(() => gooSection({ ...tube, smooth: 1 })).toThrow("gooSection: tube.smooth must be true or false");
  });

  it("minR lowers flat until no lobe is thinner, down to the round tube", () => {
    const tube = { kind: "tube", points: [[0, 0, 0], [0, 10, 0], [0, 20, 0]], r: [4, 2, 4] };
    // Ribbon's smallest lobe is 0.6 of the radius: at r 2, flat 1 gives 1.2.
    const free = gooSection(tube, { shape: "ribbon" });
    expect(Math.min(...free.children.flatMap((c) => c.r))).toBe(1.2);
    const held = gooSection(tube, { shape: "ribbon", minR: 1.5 });
    expect(Math.min(...held.children.flatMap((c) => c.r))).toBeGreaterThanOrEqual(1.5);
    expect(held.k).toBeCloseTo(2 * 0.625 * 2 / 3, 2);   // flat (1 − 1.5/2) / (1 − 0.6) = 0.625
    expect(gooSection(tube, { shape: "ribbon", minR: 1.5, flat: 0.3 })).toEqual(gooSection(tube, { shape: "ribbon", flat: 0.3 }));
    expect(gooSection(tube, { shape: "ribbon", minR: 2 })).toBe(tube);
    expect(gooSection(tube, { shape: "ribbon", minR: 3 })).toBe(tube);
  });
});

describe("geometry", () => {
  let k;
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    k = createManifoldKernel(wasm, { quality: "preview" });
  });
  it("gooSheet: a triangle, and a hole that goes through, up to hole 1", () => {
    const tri = [[0, 0, 0], [60, 0, 0], [30, 50, 0]];   // near-equilateral
    const plain = k.implicit({ preview: 0.5, root: gooSheet(...tri) });
    expect(plain.genus()).toBe(0);
    for (const hole of [0.8, 1]) {
      const holed = k.implicit({ preview: 0.5, root: gooSheet(...tri, { hole }) });
      expect(holed.genus()).toBe(1);
      expect(holed.volume()).toBeLessThan(plain.volume());
    }
  });
  it("gooDrip builds above the ground", () => {
    const s = k.implicit({ preview: 0.5, root: { kind: "union", k: 2, children: gooDrip([0, 0, 8], { length: 30 }) } });
    expect(s.boundingBox().min[2]).toBeGreaterThanOrEqual(-0.05);
  });
  it("goo: a strand, a drip and a sheet build as one body", () => {
    const root = goo({
      melt: [gooStrand([0, 0, 40], [30, 0, 0]), ...gooDrip([15, 0, 25])],
      crisp: [gooSheet([0, 0, 40], [30, 0, 0], [30, 0, 40])],
    });
    const s = k.implicit({ preview: 0.5, root });
    expect(s.volume()).toBeGreaterThan(0);
    expect(s.genus()).toBe(0);
  });
  it("gooSection: every shape builds as one body between two balls", () => {
    for (const shape of ["oval", "ribbon", "ridged", "lobed"]) {
      const strandIn = gooSection(gooStrand([0, 0, 60], [0, 0, 10], { sag: 0 }), { shape, twist: 1 });
      const root = goo({ melt: [{ kind: "sphere", r: 10, at: [0, 0, 68] }, { kind: "sphere", r: 10, at: [0, 0, 2] }, strandIn] });
      const s = k.implicit({ preview: 0.5, root });
      expect(s.genus(), shape).toBe(0);
      const mesh = s.toMesh();
      expect(meshShells(mesh.positions, mesh.indices).length, shape).toBe(1);
    }
  });
});

// Codex review (2026-12-20): each test uses the finding's own input.
describe("codex review fixes", () => {
  const finiteNode = (n) => JSON.stringify(n, (key, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error(`${key} is ${v}`);
    return v;
  });

  it("1: a finite input past the size range is refused, never an infinite node", () => {
    expect(() => gooStrand([0, 0, 100], [0, 0, 0], { ends: 1e308, waist: 1e-308 })).toThrow("gooStrand: ends must be a number > 0");
    expect(() => gooStrand([0, 0, 100], [0, 0, 0], { waist: 1e-308 })).toThrow("gooStrand: waist must be a number > 0 (from 1e-6 to 1e6)");
    expect(() => gooPuddle([[0, 0, 0]], { spread: 1e308 })).toThrow("gooPuddle: spread must be a number > 0 (from 1e-6 to 1e6)");
    expect(() => gooStrand([0, 0, 2e6], [0, 0, 0])).toThrow("gooStrand: a must be three finite numbers, each within ±1e6");
    expect(() => gooStrand([0, 0, 100], [0, 0, 0], { sag: 1e308 })).toThrow("gooStrand: sag must be a finite number (within ±1e6)");
    expect(() => gooWeb([[0, 0, 1e7]], [[0, 0, 0]])).toThrow("gooWeb: top must be an array of [x, y, z] points, each coordinate within ±1e6");
    expect(() => goo({ melt: [{ kind: "sphere", r: 1 }], k: 1e308 })).toThrow("goo: k must be a number ≥ 0 (at most 1e6)");
    expect(() => gooSection({ kind: "tube", points: [[0, 0, 0], [0, 0, 10]], r: 1e308 })).toThrow("gooSection: tube.r must be a number > 0");
    // The range's corners build finite nodes.
    finiteNode(gooStrand([0, 0, 1e6], [0, 0, -1e6], { ends: 1e6, waist: 1e-6, sag: 1e6 }));
    finiteNode(gooStrand([0, 0, 100], [0, 0, 0], { ends: 1e6, waist: 1e-6 }));
    finiteNode(gooPuddle([[1e6, 1e6, 0], [-1e6, -1e6, 0]], { spread: 1e6, height: 1e6 }));
    finiteNode(gooDrip([0, 0, 1e6], { length: 1e6, r: 1e6, tip: 1e-6, bulb: 1e-6 }));
  });

  it("2: a drip's bulb, as emitted, never reaches below z = 0", () => {
    const [stem, bulb] = gooDrip([0, 0, 10], { bulb: 3.0051, tip: 1.5 });
    expect(bulb.at[2] - bulb.r).toBeGreaterThanOrEqual(0);
    expect(stem.b[2] - stem.r[1]).toBeGreaterThanOrEqual(0);
    for (const b of [0.005, 1.004, 1.005, 2.995, 3.0051, 3.0049, 4.12345]) {
      const [s2, b2] = gooDrip([0, 0, 30], { bulb: b, tip: 1.5 });
      expect(b2.at[2] - b2.r).toBeGreaterThanOrEqual(0);
      expect(s2.b[2] - s2.r[1]).toBeGreaterThanOrEqual(0);
    }
  });

  it("3: minR holds on the emitted (rounded) lobe radii", () => {
    const tube = { kind: "tube", points: [[0, 0, 0], [0, 10, 0], [0, 20, 0]], r: [4, 2, 4] };
    const held = gooSection(tube, { shape: "ribbon", minR: 1.5001 });
    expect(Math.min(...held.children.flatMap((c) => c.r))).toBeGreaterThanOrEqual(1.5001);
    for (const minR of [0.333, 1.004, 1.005, 1.2345, 1.5, 1.9949]) {
      const out = gooSection(tube, { shape: "ribbon", minR });
      if (out !== tube) expect(Math.min(...out.children.flatMap((c) => c.r))).toBeGreaterThanOrEqual(minR);
    }
  });

  it("4: a hole that rounds to the sheet's own radius is refused", () => {
    expect(() => gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0], { r: 1.2, hole: 0.74492 })).toThrow("gooSheet: the hole is smaller than the sheet is thick");
    // Whenever a hole is cut, its cutter is wider than the sheet, as emitted.
    for (let hole = 0.7; hole <= 1; hole += 0.00137) {
      let out;
      try { out = gooSheet([0, 0, 0], [10, 0, 0], [0, 10, 0], { r: 1.2, hole }); } catch { continue; }
      expect(out.children[1].r).toBeGreaterThan(out.children[0].r);
    }
  });

  it("5: the puddle's words match its nodes (lobes centred on the ground, fingers and runners sunk to stated tops)", () => {
    const height = 3.6, nodes = gooPuddle([[0, 0, 0]], { seed: 1 });
    const finger = nodes.find((n) => n.kind === "capsule");
    expect(finger.a[2]).toBeCloseTo(0.85 * height - finger.r[0], 3);   // the finding's: axis z −2.54, r 5.6
    expect(finger.a[2]).toBeLessThan(-height / 2);
    for (const n of nodes) {
      if (n.kind === "cylinder") expect(n.at[2]).toBe(0);
      else expect(Math.max(n.a[2] + n.r[0], n.b[2] + n.r[1])).toBeLessThanOrEqual(0.85 * height + 0.001);
    }
    for (const file of ["types/organic.d.ts", "src/framework/domains/organic/goo.js", "docs/domains/organic.md"]) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\s*\n\s*(\*\s*)?/g, " ");
      expect(text).not.toMatch(/half of every (node|lobe, finger and runner) is below z = 0/i);
    }
  });

  it("6: the guide says onSurface does not round (its point is not on the 0.001 mm grid)", () => {
    const { point } = onSurface((x, y, z) => Math.hypot(x, y, z) - 10, [1, 2, 30]);
    expect(point.some((v) => Math.round(v * 1000) / 1000 !== v)).toBe(true);
    const guide = readFileSync(new URL("../docs/domains/organic.md", import.meta.url), "utf8").replace(/\s+/g, " ");
    expect(guide).not.toContain("They round every point to 0.001 mm");
    expect(guide).toContain("`onSurface` is the exception");
  });
});
