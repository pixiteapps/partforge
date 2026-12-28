import { describe, it, expect } from "vitest";
import { solveLM } from "../src/framework/solve/lm.js";

const INF = [Infinity, Infinity];
const NEG = [-Infinity, -Infinity];
const T = Array.from({ length: 20 }, (_, i) => i);

/** y = 2t - 3 at t = 0..19, `moved` added to the y at index `at`. */
const line = (at = -1, moved = 0) => {
  const y = T.map((t, i) => 2 * t - 3 + (i === at ? moved : 0));
  return (x) => Float64Array.from(T, (t, i) => y[i] - (x[0] * t + x[1]));
};

const curveT = T.map((t) => t / 5);
const curveY = curveT.map((t) => 1.5 * Math.exp(-0.7 * t));
const curve = (x) => Float64Array.from(curveT, (t, i) => curveY[i] - x[0] * Math.exp(x[1] * t));
const curveJacobian = (x) => {
  const J = new Float64Array(curveT.length * 2);
  curveT.forEach((t, i) => {
    J[2 * i] = -Math.exp(x[1] * t);
    J[2 * i + 1] = -x[0] * t * Math.exp(x[1] * t);
  });
  return J;
};

const near = (x, want, tol) => want.forEach((v, i) => expect(Math.abs(x[i] - v)).toBeLessThan(tol));

describe("solveLM", () => {
  it("fits a line", () => {
    const out = solveLM({ x0: [0, 0], lo: NEG, hi: INF, residuals: line() });
    near(out.x, [2, -3], 1e-8);
    expect(out.stopped).toBe("converged");
    expect(out.cost).toBeLessThan(1e-12);
  });

  it("fits a curve with a numeric Jacobian", () => {
    const out = solveLM({ x0: [1, 0], lo: NEG, hi: INF, residuals: curve });
    near(out.x, [1.5, -0.7], 1e-5);
  });

  it("gives the same answer with an analytic Jacobian", () => {
    const problem = { x0: [1, 0], lo: NEG, hi: INF, residuals: curve };
    const numeric = solveLM(problem);
    const analytic = solveLM({ ...problem, jacobian: curveJacobian });
    near(analytic.x, numeric.x, 1e-6);
  });

  it("keeps inside the bounds", () => {
    const out = solveLM({ x0: [0, 0], lo: NEG, hi: [1, 10], residuals: line() });
    expect(out.x[0]).toBe(1);
    // With a = 1 the best b is the mean of y - t = mean(t) - 3.
    near([out.x[1]], [6.5], 1e-6);
  });

  it("Huber ignores an outlier", () => {
    // Huber caps the outlier's pull, it does not remove it: 2 sigmas on 20 points still move
    // the intercept by up to 0.4 at an end of the line. At t = 13 that pull barely reaches it.
    const problem = { x0: [0, 0], lo: NEG, hi: INF, residuals: line(13, 1000) };
    near(solveLM({ ...problem, robust: 20, huber: 2 }).x, [2, -3], 0.05);
    const plain = solveLM(problem).x;
    expect(Math.hypot(plain[0] - 2, plain[1] + 3)).toBeGreaterThan(1);
  });

  it("leaves the residuals after the first `robust` as plain squares", () => {
    // One robust residual pulls x to 100 with at most 2; the plain one holds it at 0.
    const out = solveLM({
      x0: [0], lo: [-Infinity], hi: [Infinity], robust: 1, huber: 2,
      residuals: (x) => Float64Array.of(x[0] - 100, x[0]),
    });
    near(out.x, [2], 1e-6);
    // (huber * |r| - huber^2 / 2) + r^2 / 2
    expect(out.cost).toBeCloseTo(2 * 98 - 2 + 2, 6);
  });

  it("a past deadline returns the start", () => {
    const out = solveLM({ x0: [0, 0], lo: NEG, hi: INF, residuals: line(), deadline: 0, now: () => 1 });
    expect(Array.from(out.x)).toEqual([0, 0]);
    expect(out.iterations).toBe(0);
    expect(out.stopped).toBe("timeout");
  });

  it("a deadline that passes part-way returns the best so far", () => {
    let clock = 0;
    const problem = { x0: [1, 0], lo: NEG, hi: INF, residuals: curve };
    const start = solveLM({ ...problem, maxIterations: 0 });
    // One iteration reads it four times: at its start, before each difference, before the trial.
    const out = solveLM({ ...problem, deadline: 5, now: () => clock++ });
    expect(out.stopped).toBe("timeout");
    expect(out.iterations).toBeGreaterThan(0);
    expect(out.cost).toBeLessThan(start.cost);
  });

  it("stops between the calls of a numeric Jacobian once the deadline passes", () => {
    let calls = 0;
    const out = solveLM({
      x0: [1, 2, 3, 4], lo: Array(4).fill(-Infinity), hi: Array(4).fill(Infinity),
      residuals: (x) => { calls++; return Float64Array.from(x); },
      deadline: 3, now: () => calls,
    });
    expect(calls).toBe(3); // the start and two of the four differences
    expect(out).toMatchObject({ stopped: "timeout", iterations: 0 });
    expect(Array.from(out.x)).toEqual([1, 2, 3, 4]);
  });

  it("stops with the best so far when a callback abandons its work by returning null", () => {
    const problem = { x0: [1, 0], lo: NEG, hi: INF, residuals: curve, jacobian: curveJacobian };
    const best = solveLM({ ...problem, maxIterations: 1 });
    let made = 0;
    const noJacobian = solveLM({ ...problem, jacobian: (x) => (made++ ? null : curveJacobian(x)) });
    expect(noJacobian).toEqual({ ...best, stopped: "timeout" });
    const start = solveLM({ ...problem, maxIterations: 0 });
    let asked = 0;
    const noTrial = solveLM({ ...problem, residuals: (x) => (asked++ ? null : curve(x)) });
    expect(noTrial).toEqual({ ...start, iterations: 1, stopped: "timeout" });
    const noStart = solveLM({ ...problem, residuals: () => null });
    expect(noStart).toEqual({ x: Float64Array.of(1, 0), cost: NaN, iterations: 0, stopped: "timeout" });
  });

  it("stops at maxIterations", () => {
    const out = solveLM({ x0: [1, 0], lo: NEG, hi: INF, residuals: curve, maxIterations: 1 });
    expect(out.stopped).toBe("iterations");
    expect(out.iterations).toBe(1);
  });

  it("never asks for the residuals outside the bounds, the numeric Jacobian included", () => {
    const lo = [0, -1, 4];
    const hi = [1, 10, 4];
    const residuals = (x) => {
      x.forEach((v, j) => {
        expect(v).toBeGreaterThanOrEqual(lo[j]);
        expect(v).toBeLessThanOrEqual(hi[j]);
      });
      return line()(x);
    };
    const out = solveLM({ x0: [1, 10, 4], lo, hi, residuals });
    near(out.x, [1, 6.5, 4], 1e-6);
  });

  it("leaves an unknown that nothing depends on where it started", () => {
    const out = solveLM({ x0: [0, 0, 7], lo: [...NEG, 0], hi: [...INF, 10], residuals: line() });
    near(out.x, [2, -3, 7], 1e-8);
    expect(out.stopped).toBe("converged");
  });

  it("backs off from a trial point whose residuals are not finite", () => {
    // log(x) = 0 from x = 5: the first full step lands below zero, where log is NaN.
    const out = solveLM({
      x0: [5], lo: [-100], hi: [100], residuals: (x) => Float64Array.of(Math.log(x[0])),
    });
    near(out.x, [1], 1e-6);
  });

  it("does not change x0", () => {
    const x0 = Float64Array.of(0, 0);
    solveLM({ x0, lo: NEG, hi: INF, residuals: line() });
    expect(Array.from(x0)).toEqual([0, 0]);
  });
});
