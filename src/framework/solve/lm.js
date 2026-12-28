// Levenberg-Marquardt: bounded, robust least squares for fits with many more residuals
// than unknowns. dls.js beside it solves the opposite shape (few residuals, posed every
// frame). Pure: the clock is only read against `deadline`, and can be injected.
//
// Three things a caller must know:
// - Convergence is judged on the whole cost: a step counts as small when it takes less than
//   1e-8 of it. Residuals that are a tiny share of the cost can still be moving then.
// - A NaN in the Jacobian makes every step unsolvable, so the start (or the last good x)
//   comes back as "converged", with a finite cost. Check the derivatives, not `stopped`.
// - One call of a callback is never interrupted. The start's residuals are always asked for,
//   even with the deadline past; after that the clock is read before every call. A callback
//   that is itself slow can read a clock of its own and return null to give up.

const DAMPING_START = 1e-3;
const DAMPING_MIN = 1e-10;
const DAMPING_MAX = 1e12; // past this no step helps: x is as good as it gets
const SMALL_STEPS = 3; // this many steps in a row that barely help is convergence

/** Half the sum of squares, with Huber's loss on each of the first `robust` residuals by itself. */
function costOf(r, robust, huber) {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = Math.abs(r[i]);
    s += i < robust && a > huber ? 2 * huber * a - huber * huber : a * a;
  }
  return s / 2;
}

/**
 * The Jacobian by one-sided differences, m x n row-major. The step goes backwards when a
 * forward one would leave the bounds, so `residuals` is never asked about a point outside
 * them; an unknown with no room either way (lo = hi) keeps a zero column. Null when `late()`
 * says so before a call, or when `residuals` gives up.
 */
function differences(residuals, x, r, lo, hi, h, late) {
  const m = r.length;
  const n = x.length;
  const J = new Float64Array(m * n);
  const xp = Float64Array.from(x);
  for (let j = 0; j < n; j++) {
    if (x[j] + h <= hi[j]) xp[j] = x[j] + h;
    else if (x[j] - h >= lo[j]) xp[j] = x[j] - h;
    else xp[j] = hi[j] - x[j] >= x[j] - lo[j] ? hi[j] : lo[j];
    const d = xp[j] - x[j]; // the step as rounded, not h
    if (d !== 0) {
      const rp = late() ? null : residuals(xp);
      if (!rp) return null;
      for (let i = 0; i < m; i++) J[i * n + j] = (rp[i] - r[i]) / d;
    }
    xp[j] = x[j];
  }
  return J;
}

/** The gradient J^T W r and the normal matrix J^T W J (upper triangle only). */
function normalEquations(J, r, n, robust, huber) {
  const g = new Float64Array(n);
  const N = new Float64Array(n * n);
  for (let i = 0; i < r.length; i++) {
    const a = Math.abs(r[i]);
    const w = i < robust && a > huber ? huber / a : 1;
    const row = i * n;
    for (let j = 0; j < n; j++) {
      const v = w * J[row + j];
      if (v === 0) continue; // most of a row is zero when each photo has its own unknowns
      g[j] += v * r[i];
      for (let k = j; k < n; k++) N[j * n + k] += v * J[row + k];
    }
  }
  return { g, N };
}

/**
 * Solve (N + damping * diag(size)) y = -g over the unknowns listed in `free`, by Cholesky.
 * Returns the full-length step, zero for the unknowns left out, or null when the matrix is
 * not positive definite.
 */
function dampedStep(N, g, size, damping, free, n) {
  const f = free.length;
  const L = new Float64Array(f * f);
  const y = new Float64Array(f);
  for (let a = 0; a < f; a++) {
    for (let b = 0; b <= a; b++) {
      let s = N[free[b] * n + free[a]];
      if (a === b) s += damping * size[free[a]];
      for (let k = 0; k < b; k++) s -= L[a * f + k] * L[b * f + k];
      if (a !== b) L[a * f + b] = s / L[b * f + b];
      else if (s > 0) L[a * f + a] = Math.sqrt(s);
      else return null; // NaN lands here too
    }
    let s = -g[free[a]];
    for (let k = 0; k < a; k++) s -= L[a * f + k] * y[k];
    y[a] = s / L[a * f + a];
  }
  const step = new Float64Array(n);
  for (let a = f - 1; a >= 0; a--) {
    let s = y[a];
    for (let k = a + 1; k < f; k++) s -= L[k * f + a] * step[free[k]];
    step[free[a]] = s / L[a * f + a];
  }
  return step;
}

/**
 * Minimise 0.5 * sum(rho(r_i)^2) over x in [lo, hi].
 *
 * `residuals(x)` returns a new Float64Array of the same length m every call; the solver
 * keeps the last one, so do not reuse a buffer. `jacobian(x, r)` returns the m*n
 * derivatives, row-major; without it they are differences of step `h` (n more residual
 * calls an iteration). The first `robust` residuals get Huber's loss at `huber`; the rest
 * are plain squares.
 *
 * An unknown at a bound that wants to go past it is held there for the step, so the others
 * solve for the best they can do with it held; the trial point is then clamped. A trial
 * whose cost is worse, or not finite, is retried with more damping.
 *
 * Either callback may return null to abandon its work, for example when it reads a clock
 * between its own steps. The solver then stops as it does at the deadline: "timeout", with
 * the best x so far.
 *
 * One iteration is one finished Jacobian. The deadline is read before each Jacobian, each
 * difference and each trial, and a spent one returns the best x so far. `stopped` is
 * "converged", "iterations" (maxIterations used) or "timeout". A start whose own residuals
 * are not finite, or null, comes back unchanged with a non-finite `cost`: check it.
 */
export function solveLM({ x0, lo, hi, residuals, jacobian, robust = 0, huber = Infinity,
  maxIterations = 100, h = 1e-6, deadline = Infinity, now = Date.now }) {
  const n = x0.length;
  const clamp = (v, j) => Math.min(hi[j], Math.max(lo[j], v));
  let x = Float64Array.from(x0, clamp);
  let r = residuals(x);
  let cost = r ? costOf(r, robust, huber) : NaN;
  let damping = DAMPING_START;
  let small = 0;
  let iterations = 0;
  const done = (stopped) => ({ x, cost, iterations, stopped });
  const late = () => now() >= deadline;
  if (!r) return done("timeout");

  while (iterations < maxIterations) {
    if (late()) return done("timeout");
    const J = jacobian ? jacobian(x, r) : differences(residuals, x, r, lo, hi, h, late);
    if (!J) return done("timeout");
    iterations++;
    const { g, N } = normalEquations(J, r, n, robust, huber);
    // Damping is in proportion to each unknown's own diagonal, so their units do not
    // matter. The floor keeps an unknown nothing depends on from making the matrix singular.
    let largest = 0;
    for (let j = 0; j < n; j++) largest = Math.max(largest, N[j * n + j]);
    const size = Float64Array.from(g, (_, j) => Math.max(N[j * n + j], 1e-9 * largest));
    const free = [];
    for (let j = 0; j < n; j++) {
      if (!((x[j] <= lo[j] && g[j] > 0) || (x[j] >= hi[j] && g[j] < 0))) free.push(j);
    }

    for (;;) {
      if (late()) return done("timeout");
      const step = dampedStep(N, g, size, damping, free, n);
      if (step) {
        const xn = x.map((v, j) => clamp(v + step[j], j));
        const rn = residuals(xn);
        if (!rn) return done("timeout");
        const cn = costOf(rn, robust, huber);
        if (cn <= cost) {
          small = cost - cn <= 1e-8 * cost + 1e-12 ? small + 1 : 0;
          x = xn;
          r = rn;
          cost = cn;
          damping = Math.max(damping / 5, DAMPING_MIN);
          break;
        }
      }
      damping *= 4;
      if (damping > DAMPING_MAX) return done("converged");
    }
    if (small === SMALL_STEPS) return done("converged");
  }
  return done("iterations");
}
