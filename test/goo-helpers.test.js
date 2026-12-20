// The goo shape helpers in partforge/organic: plain functions that return plain-data
// k.implicit nodes (a strand, a sheet, a drip, the melt/crisp composition), a seeded
// generator, and onSurface, which takes its distance function from the caller.
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import { gooRandom, gooStrand, gooSheet, gooDrip, goo, onSurface, validateImplicit } from "../src/framework/domains/organic/index.js";
import { implicitDistance } from "../src/framework/geometry/polygon.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";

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
  it("goo: melt is damped, crisp is not in the melt", () => {
    const m = [{ kind: "sphere", r: 5 }, { kind: "sphere", r: 5, at: [6, 0, 0] }];
    const c = [{ kind: "triangle", a: [0, 0, 0], b: [10, 0, 0], c: [0, 10, 0], r: 1 }];
    const g = goo({ melt: m, crisp: c });
    expect(g).toEqual({ kind: "union", k: 2, children: [{ kind: "union", k: 6, damped: true, children: m }, ...c] });
    expect(g.damped).toBeUndefined();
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
    expect(Object.keys(gooSheet([0, 0, 0], [60, 0, 0], [30, 50, 0], { hole: 0.5 }))).toEqual(["kind", "k", "children"]);
    const [cap, ball] = gooDrip([0, 0, 40]);
    expect(Object.keys(cap)).toEqual(["kind", "a", "b", "r"]);
    expect(Object.keys(ball)).toEqual(["kind", "r", "at"]);
    const g = goo({ melt: [{ kind: "sphere", r: 1 }], crisp: [{ kind: "sphere", r: 1 }] });
    expect(Object.keys(g)).toEqual(["kind", "k", "children"]);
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
});
