// test/implicit-limbs.test.js
// A smooth tube and a flat capsule: both lower to nodes the engine already has
// (implicit/limbs.js), so these tests read the lowered field, not a new primitive.
import { describe, test, expect } from "vitest";
import { lowerSpec } from "../src/framework/geometry/implicit/ir.js";
import { evalReference } from "../src/framework/geometry/implicit/reference.js";
import { validateSpec } from "../src/framework/geometry/implicit/grammar.js";
import { smoothTube } from "../src/framework/geometry/implicit/limbs.js";

const lower = (root) => lowerSpec({ root }, { images: new Map() });
const field = (root) => { const c = lower(root); return (p) => evalReference(c, p[0], p[1], p[2]); };
const issues = (root) => { try { validateSpec({ root }); return []; } catch (e) { return e.issues ?? [e.message]; } };
// Where the field crosses zero along a ray from `from` toward `dir` (bisection).
const hit = (f, from, dir, far = 40) => {
  let lo = 0, hi = far;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (f(from.map((v, c) => v + dir[c] * m)) < 0) lo = m; else hi = m; }
  return (lo + hi) / 2;
};
const grad = (f, p, h = 1e-4) => {
  const g = [0, 1, 2].map((c) => (f(p.map((v, i) => v + (i === c ? h : 0))) - f(p.map((v, i) => v - (i === c ? h : 0)))) / (2 * h));
  const l = Math.hypot(...g); return g.map((v) => v / l);
};
const angle = (a, b) => (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;

describe("smooth tube", () => {
  test("keeps the stated radius along a straight run and at both ends", () => {
    for (const r of [2, 5]) {
      const f = field({ kind: "tube", points: [[0, 0, 0], [30, 0, 0], [60, 0, 0]], r, smooth: true });
      for (let x = 8; x <= 52; x += 1.7) expect(Math.abs(hit(f, [x, 0, 0], [0, 1, 0]) - r), `r ${r} at x ${x}`).toBeLessThan(0.02 * r);
      expect(hit(f, [30, 0, 0], [1, 0, 0], 60)).toBeCloseTo(30 + r, 6);
      expect(hit(f, [30, 0, 0], [-1, 0, 0], 60)).toBeCloseTo(30 + r, 6);
    }
  });

  test("is as wide at its end points as along its length", () => {
    // The end point of a long thin tube: its radius is read square to the path there,
    // not only along the path at the tip.
    for (const [len, tol] of [[10, 0.01], [50, 0.01], [100, 0.05]]) {
      const f = field({ kind: "tube", points: [[0, 0, 0], [len, 0, 0]], r: 1, smooth: true });
      for (const x of [0, len]) expect(Math.abs(hit(f, [x, 0, 0], [0, 1, 0]) - 1), `end ${x} of ${len}`).toBeLessThan(0.002);
      for (let x = 0; x <= len; x += len / 200) expect(Math.abs(hit(f, [x, 0, 0], [0, 0, 1]) - 1), `x ${x} of ${len}`).toBeLessThan(tol);
    }
  });

  test("a path that runs back over itself does not swell", () => {
    for (const passes of [2, 9]) {
      const points = Array.from({ length: passes + 1 }, (_, i) => (i % 2 ? [10, 0, 0] : [0, 0, 0]));
      const f = field({ kind: "tube", points, r: 1, smooth: true });
      for (let x = 1; x <= 9; x += 0.5) expect(Math.abs(hit(f, [x, 0, 0], [0, 1, 0]) - 1), `${passes} passes at x ${x}`).toBeLessThan(0.02);
    }
  });

  test("follows a taper within a few percent", () => {
    const f = field({ kind: "tube", points: [[0, 0, 0], [60, 0, 0]], r: [8, 3], smooth: true });
    for (let x = 6; x <= 54; x += 4) {
      const want = 8 - (5 * x) / 60;
      expect(Math.abs(hit(f, [x, 0, 0], [0, 0, 1]) - want), `at x ${x}`).toBeLessThan(0.03 * want);
    }
  });

  test("has no crease on the inside of a bend, where the plain tube has one", () => {
    // A right-angle elbow. Across its bisector plane on the inner side, the plain tube's
    // field turns 90° however close the two points are; the smooth tube's turns less the
    // closer they are.
    const elbow = (smooth) => field({ kind: "tube", points: [[0, 0, 0], [20, 0, 0], [20, 20, 0]], r: 3, ...(smooth ? { smooth: true } : {}) });
    const across = (f) => {
      const d = Math.SQRT1_2, base = [20 - 6 * d, 6 * d, 0];   // 6 mm from the corner, toward the inside
      const eps = 0.01;
      return angle(grad(f, [base[0] - eps * d, base[1] - eps * d, 0]), grad(f, [base[0] + eps * d, base[1] + eps * d, 0]));
    };
    expect(across(elbow(false))).toBeGreaterThan(60);
    expect(across(elbow(true))).toBeLessThan(3);
  });

  test("passes through its points on a curve, and a two-point tube stays straight", () => {
    const f = field({ kind: "tube", points: [[0, 0, 0], [20, 0, 0], [20, 20, 0]], r: 3, smooth: true });
    for (const p of [[0, 0, 0], [20, 0, 0], [20, 20, 0]]) expect(f(p)).toBeLessThan(-2.5);
    const { segments } = smoothTube([[0, 0, 0], [0, 0, 40]], [4, 4]);
    for (const s of segments) { expect(Math.hypot(s.a[0], s.a[1])).toBeLessThan(1e-12); expect(Math.hypot(s.b[0], s.b[1])).toBeLessThan(1e-12); }
  });

  test("a long thin tube is cut into a bounded number of segments", () => {
    const { segments, ks } = smoothTube([[0, 0, 0], [400, 0, 0]], [1, 1]);
    expect(segments.length).toBeLessThanOrEqual(96);
    expect(Math.max(...ks)).toBeLessThanOrEqual(0.5);
  });

  test("frame, at and label apply once, to the whole tube", () => {
    const c = lowerSpec({ frames: { f: { at: [100, 0, 0] } },
      root: { kind: "union", children: [{ kind: "tube", frame: "f", at: [0, 5, 0], label: "Tail", points: [[0, 0, 0], [0, 0, 20]], r: 2, smooth: true }] } }, { images: new Map() });
    const f = (p) => evalReference(c, p[0], p[1], p[2]);
    expect(hit(f, [100, 5, 10], [1, 0, 0])).toBeCloseTo(2, 1);
    expect(c.ir.nodes.filter((n) => n.label === "Tail")).toHaveLength(1);
  });

  test("smooth must be a boolean; without it the tube lowers as before", () => {
    expect(issues({ kind: "tube", points: [[0, 0, 0], [1, 0, 0]], r: 1, smooth: 2 })).toEqual(["root.smooth: must be true or false"]);
    const pts = [[0, 0, 0], [10, 0, 0], [10, 10, 0]];
    const plain = lower({ kind: "tube", points: pts, r: 1 }), off = lower({ kind: "tube", points: pts, r: 1, smooth: false });
    expect(off.ir.nodes.length).toBe(plain.ir.nodes.length);
  });
});

describe("flat capsule", () => {
  const blade = { kind: "capsule", a: [0, 0, 0], b: [20, 0, 0], r: [6, 3], thickness: 4, across: "y" };

  test("is r wide across, thickness thick, with a round rim", () => {
    const f = field(blade);
    expect(hit(f, [0, 0, 0], [0, 1, 0])).toBeCloseTo(6, 9);      // width at a
    expect(hit(f, [0, 0, 0], [0, -1, 0])).toBeCloseTo(6, 9);
    expect(hit(f, [20, 0, 0], [1, 0, 0])).toBeCloseTo(3, 9);     // the tip's round end
    expect(hit(f, [10, 0, 0], [0, 0, 1])).toBeCloseTo(2, 9);     // half the thickness
    expect(hit(f, [10, 0, 0], [0, 0, -1])).toBeCloseTo(2, 9);
    expect(f([10, 0, 5])).toBeCloseTo(3, 9);                      // an exact distance above the face
    // Past the rim, the distance is to the rim's centre line less the rim radius.
    expect(f([0, 9, 0])).toBeCloseTo(3, 9);
    expect(f([0, 4 + 3, 4])).toBeCloseTo(5 - 2, 9);
  });

  test("grows at most 1 per mm (an exact distance outside)", () => {
    const f = field(blade);
    let s = 7;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 400; i++) {
      const p = [rnd() * 50 - 15, rnd() * 30 - 15, rnd() * 30 - 15], q = p.map((v) => v + (rnd() - 0.5) * 2);
      expect(Math.abs(f(p) - f(q))).toBeLessThanOrEqual(Math.hypot(...p.map((v, c) => v - q[c])) + 1e-9);
    }
  });

  test("is 2 × r wide at each end, unless the larger end's round reaches past the smaller", () => {
    const f = field(blade);
    expect(hit(f, [0, 0, 0], [0, 1, 0])).toBeCloseTo(6, 1);
    expect(hit(f, [20, 0, 0], [0, 1, 0])).toBeCloseTo(3, 1);
    const close = field({ ...blade, b: [3.0001, 0, 0] });
    expect(hit(close, [3.0001, 0, 0], [0, 1, 0])).toBeGreaterThan(5);
  });

  test("across is taken square to the capsule, and a vector works like an axis name", () => {
    const tilted = field({ ...blade, across: [3, 1, 0] }), named = field(blade);
    for (const p of [[4, 5, 1], [18, -2, 3], [-3, 0, 0]]) expect(tilted(p)).toBeCloseTo(named(p), 9);
  });

  test("its box holds it and its thinnest feature is the thickness", () => {
    const c = lower(blade), n = c.ir.nodes[c.ir.root];
    expect(n.box.min).toEqual([-6, -6, -6]);
    expect(n.box.max).toEqual([26, 6, 6]);
    expect(c.thin).toBe(4);
    expect(c.hasExpr).toBe(false);
  });

  test("spec errors name the field", () => {
    expect(issues({ ...blade, across: undefined })).toEqual(["root: a flat capsule needs both `thickness` and `across`"]);
    expect(issues({ ...blade, thickness: undefined })).toEqual(["root: a flat capsule needs both `thickness` and `across`"]);
    expect(issues({ ...blade, thickness: 7 })).toEqual(["root.thickness: must be at most twice the smaller radius (6)"]);
    expect(issues({ ...blade, across: "x" })).toEqual(["root.across: must not point along the capsule (a to b)"]);
    expect(issues({ ...blade, b: [2, 0, 0] })).toEqual(["root: a flat capsule's ends must be farther apart than their radii differ (3), or one end holds the other"]);
    expect(issues(blade)).toEqual([]);
  });
});
