import { describe, expect, it } from "vitest";
import { solveSlack, slackDistance } from "../src/framework/lines/slack.js";

const RAD = Math.PI / 180;
const arc = (R, a, n) => solveSlack({ end: [R * Math.sin(a), R * (1 - Math.cos(a))], theta0: 0, theta1: a, length: R * a, side: -1, n });
// two arms of a hinge at the origin, clips `off` to one side of them, leaning 0.6 rad toward the bulge
const hinge = (q, { arm = 25, off = 12, lean = 0.6, length = 72, side = 1 } = {}) => {
  const c = Math.cos(q), s = Math.sin(q);
  return solveSlack({ end: [arm * c - off * s + arm, arm * s + off * c - off], theta0: lean, theta1: q - lean, length, side });
};

describe("solveSlack", () => {
  it("a circular arc is exact, to second order in the segment length", () => {
    const e = [24, 48, 96].map((n) => Math.abs(arc(20, 0.8 * Math.PI, n).minRadius - 20));
    expect(e[1]).toBeLessThan(0.02);
    expect(e[0] / e[1]).toBeGreaterThan(3.5);
    expect(e[1] / e[2]).toBeGreaterThan(3.5);
  });
  it("ends exactly at the end point, every segment the same length", () => {
    const r = hinge(0.4);
    expect(r.ok).toBe(true);
    const [x, y] = r.points.at(-1);
    expect(Math.hypot(x - (25 * Math.cos(0.4) - 12 * Math.sin(0.4) + 25), y - (25 * Math.sin(0.4) + 12 * Math.cos(0.4) - 12))).toBeLessThan(1e-6);
    r.points.slice(1).forEach((p, i) => expect(Math.hypot(p[0] - r.points[i][0], p[1] - r.points[i][1])).toBeCloseTo(72 / 48, 9));
  });
  it("the curvature is affine in position, as an elastica's is", () => {
    const { headings: t, points: p } = hinge(0.4);
    const h = 72 / 48;
    // fit k = a + b x + c y on three spread-out joints, then predict the others
    const row = (i) => [1, p[i][0], p[i][1], (t[i] - t[i - 1]) / h];
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const R = [6, 24, 40].map(row), M = R.map((r) => r.slice(0, 3)), D = det(M);
    const k = [0, 1, 2].map((j) => det(M.map((r, i) => r.map((v, c) => (c === j ? R[i][3] : v)))) / D);
    for (let i = 1; i < 48; i++) { const r = row(i); expect(k[0] + k[1] * r[1] + k[2] * r[2]).toBeCloseTo(r[3], 5); }
  });
  it("does not jump along a hinge's travel when the clips lean the way it bulges", () => {
    let prev = null;
    for (let deg = -90; deg <= 90; deg += 0.5) {
      const r = hinge(deg * RAD);
      expect(r.ok, `${deg}`).toBe(true);
      if (prev) expect(slackDistance(prev, r), `${deg}`).toBeLessThan(0.1);
      prev = r;
    }
  });
  it("is stateless", () => {
    const a = hinge(0.7); hinge(-1.2);
    expect(hinge(0.7)).toEqual(a);
  });
  it("mirrors with its side", () => {
    const a = solveSlack({ end: [40, 0], theta0: 0.6, theta1: -0.6, length: 50, side: 1 });
    const b = solveSlack({ end: [40, 0], theta0: -0.6, theta1: 0.6, length: 50, side: -1 });
    a.points.forEach((p, i) => { expect(b.points[i][0]).toBeCloseTo(p[0], 9); expect(b.points[i][1]).toBeCloseTo(-p[1], 9); });
  });
  it("says why it has no shape", () => {
    expect(solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 39, side: 1 })).toMatchObject({ ok: false, reason: "short" });
    expect(solveSlack({ end: [0, 0], theta0: 0, theta1: 3, length: 30, side: 1 })).toMatchObject({ ok: false, reason: "coincident" });
  });
  it("a straight cable is straight", () => {
    const r = solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 40, side: 1 });
    expect(r).toMatchObject({ ok: true, minRadius: Infinity });
  });
  // The hinge's ends mirror each other about the chord, so the seed is symmetric and stays so.
  // Past the travel where the seeded side's bow stops being a minimum it closes in on the
  // saddle left there, and only the second, lopsided seed gets off it.
  it("finds a shape where the seeded side's bow is no longer a minimum", () => {
    const r = hinge(113.5 * RAD, { lean: 0 });
    expect(r.ok).toBe(true);
    expect(r.iterations).toBeGreaterThan(60); // it did take the restart
    expect(slackDistance(r, hinge(113.5 * RAD, { lean: 0, side: -1 }))).toBeLessThan(1e-6);
    const [X, Y] = r.points.at(-1);
    const m = solveSlack({ end: [X, -Y], theta0: -0, theta1: -113.5 * RAD, length: 72, side: -1 });
    r.points.forEach((p, i) => { expect(m.points[i][0]).toBeCloseTo(p[0], 6); expect(m.points[i][1]).toBeCloseTo(-p[1], 6); });
  });
  it("has a shape for every hinge pose its length reaches", () => {
    const bad = [];
    for (const lean of [0, 0.3, 0.6, 1]) for (const length of [55, 62, 72, 90, 120]) for (const side of [1, -1])
      for (let deg = -120; deg <= 120; deg += 0.5) {
        const r = hinge(deg * RAD, { lean, length, side });
        if (!r.ok && r.reason !== "short") bad.push([lean, length, side, deg]);
      }
    expect(bad).toEqual([]);
  });
  // Equal arms with equal leans, after the clips cross: the ends' mean heading is exactly
  // opposite the chord, so which way round they are counted is a tie at every such pose.
  const crossed = (deg, o) => hinge(deg * RAD, { off: 20, lean: 0.8, ...o });
  it("breaks the ends-backwards tie the same way from one pose to the next", () => {
    const [a, b, c] = [113, 113.5, 114].map((d) => crossed(d));
    expect(slackDistance(a, b)).toBeLessThan(0.05);
    expect(slackDistance(b, c)).toBeLessThan(0.05);
  });
  it("has no one-pose flips over the crossed region", () => {
    const flips = [];
    for (const length of [52.5, 72, 120]) for (const side of [1, -1]) {
      let p = null, pp = null;
      for (let deg = 60; deg <= 150; deg += 0.5) {
        const r = crossed(deg, { length, side });
        if (!r.ok) { p = pp = null; continue; }
        if (pp && slackDistance(p, r) > 0.2 && slackDistance(pp, p) > 0.2 && slackDistance(pp, r) < 0.2) flips.push([length, side, deg - 0.5]);
        pp = p; p = r;
      }
    }
    expect(flips).toEqual([]);
  });
  it("mirrors at a tie pose", () => {
    for (const deg of [113, 113.5, 114]) {
      const r = crossed(deg);
      const [X, Y] = r.points.at(-1);
      const m = solveSlack({ end: [X, -Y], theta0: -0.8, theta1: -(deg * RAD - 0.8), length: 72, side: -1 });
      r.points.forEach((p, i) => { expect(m.points[i][0]).toBeCloseTo(p[0], 6); expect(m.points[i][1]).toBeCloseTo(-p[1], 6); });
    }
  });
  // Two poses the strict test over 60 steps a seed cannot read: rounding holds the steps at
  // about 1e-9 to 1e-7 rad, the Hessian being nearly singular at a sound minimum (the first),
  // or neither seed has got there yet (the second).
  it("reads a sound minimum where the Hessian is nearly singular, and a slow way off a saddle", () => {
    for (const [deg, o] of [[50.5, { off: 5, lean: 0, length: 52.5 }], [-128.5, { off: 0, lean: 0.45, length: 125, side: -1 }]]) {
      const r = hinge(deg * RAD, o);
      expect(r.ok, JSON.stringify([deg, o])).toBe(true);
      const [X, Y] = r.points.at(-1), c = Math.cos(deg * RAD), k = Math.sin(deg * RAD);
      expect(Math.hypot(X - (25 * c - o.off * k + 25), Y - (25 * k + o.off * c - o.off))).toBeLessThan(1e-6);
    }
  });
  it("reads an arc's bending energy as length / 2R²", () => {
    expect(arc(20, 0.8 * Math.PI, 96).energy / (20 * 0.8 * Math.PI / (2 * 20 * 20))).toBeCloseTo(1, 3);
  });
  it("says where the tightest bend is", () => {
    const at = (theta0, theta1) => solveSlack({ end: [40, 0], theta0, theta1, length: 50, side: 1 }).minAt;
    expect(at(0.9, -0.9)).toBeCloseTo(25, 9); // ends turned nearly into the bow: the middle
    expect(at(1.5, -1.3)).toBe(0); // the start turned past the bow: the start
    expect(at(1.3, -1.5)).toBe(50);
  });
  it("never gives a shape for numbers it cannot solve", () => {
    for (const bad of [{ length: Infinity }, { length: NaN }, { theta0: NaN }, { theta1: Infinity }, { end: [NaN, 0] }])
      expect(solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 50, side: 1, ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false, reason: "unstable", points: [] });
    // a taut cable needs no side to have a shape, but a missing one still has no answer
    expect(solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 40 })).toMatchObject({ ok: false, reason: "unstable", points: [] });
  });
});

describe("slackDistance", () => {
  it("is the largest heading change, a whole turn on being the same heading", () => {
    expect(slackDistance({ headings: [0, 0.1, 0.2] }, { headings: [0.05, 0.4, 0.2] })).toBeCloseTo(0.3, 12);
    expect(slackDistance({ headings: [3.1] }, { headings: [3.1 - 2 * Math.PI] })).toBeCloseTo(0, 12);
  });
  it("is Infinity when one has no shape", () => {
    expect(slackDistance(hinge(0), solveSlack({ end: [40, 0], theta0: 0, theta1: 0, length: 39, side: 1 }))).toBe(Infinity);
  });
  it("does not see a jump where atan2's branch changes", () => {
    // ends and headings turned a little either side of the chord pointing along -x
    const at = (psi) => solveSlack({ end: [40 * Math.cos(psi), 40 * Math.sin(psi)], theta0: psi + 0.6, theta1: psi - 0.6, length: 50, side: 1 });
    expect(slackDistance(at(Math.PI - 1e-4), at(-Math.PI + 1e-4))).toBeLessThan(1e-3);
  });
});
