// The slack solver of the lines core: the shape a cable of a given length takes between two
// ends that each hold its direction, in a plane. No gravity, no contact: the cable has bending
// stiffness alone, so its shape is the one of least bending energy (an elastica).
//
// The cable is `n` segments of h = length / n, unknowns their headings t[i]. It minimises
//
//   ½ Σ (t[i] − t[i−1])² + (t[0] − theta0)² + (theta1 − t[n−1])²
//
// (the last two are the springs of the half segments at the ends) subject to the segments
// adding up to the end point: Σ h cos t = X and Σ h sin t = Y. So every solution is exactly
// `length` long and ends where it should, and the end HEADINGS are met to within half a
// segment's bend.
//
// Each iteration is one Newton step on that constrained system. Its matrix H (the Hessian of
// the energy plus the constraints') is tridiagonal, so it is factored in O(n) and the two
// constraints are bordered on.
//
// Why the inertia test. A Newton step heads for any stationary point, and there are many: the
// bow to the wrong side, an S, a curl, each a saddle or a maximum rather than the shape a
// cable settles into. H alone need not be positive definite at a true minimum (only along the
// directions the constraints leave free), so asking that would refuse good steps. What holds
// at a minimum, and only there, is the inertia of the whole bordered system:
// neg(H) + pos(J H⁻¹ Jᵀ) = 2, one negative direction per constraint. A step is taken only
// when that holds; until it does, `mu` is added to H's diagonal.
//
// Why a second seed. The bow the seed starts from has the symmetry of the ends: ends that
// mirror each other about the chord give a symmetric seed, and every step keeps it symmetric.
// Past the pose where the bow on the seeded side stops being a minimum (it now loses energy
// by going lopsided), the steps close in on the saddle left there, where the inertia is wrong,
// every shift shortens the step, and only rounding noise could break the symmetry. So a solve
// that fails is run once more from the same bow with a lopsided part added (every heading
// turned a little further to `side`, most in the middle), which leaves the saddle by a fixed
// rule that mirrors with the problem. It is only a second try, so a pose the first seed solves
// is untouched by it.
//
// Why a relaxed last resort. At some poses H itself is nearly singular although the
// constrained minimum is sound: the step is then the small difference of large terms, its
// rounding is about 1e-9 to 1e-7 rad, and it never passes the 1e-10 settling test (the end
// miss jitters with it, so a step passes the constraint test only now and then). So each run
// remembers its last heading set that was on target with an unshifted step under 1e-6 rad, and
// when neither seed settles, that is the answer. It is used only then, so a pose that settles
// strictly keeps its bits. The second seed also gets more steps: leaving a saddle is slow.
//
// What is left is rare (under 1 pose in 15,000 of hinge sweeps) and reports "unstable": it
// means "could not read this pose", not "no shape exists". A cable longer than its chord
// always has a shape.
//
// Why stateless. A solve is seeded from its own input alone (a symmetric bow about the
// chord), never from the last solve, so the same input gives the same bits whatever was
// solved before: a viewer, a rebuild and a check at one pose draw one shape. The price is
// that there can be two shapes of least energy nearby (one each side, or an S) and a solve
// picks by its seed; a caller that moves the ends finds such a jump with `slackDistance`.
//
// Pure: no imports. Angles in radians, lengths in the caller's unit (mm).

/** The segments a cable is cut into, unless the caller asks otherwise. */
export const SLACK_SEGMENTS = 48;
const SLACK_MAX_ITER = 60; // the first seed's steps
const SLACK_KICK_ITER = 100; // the second seed's
const KICK = 0.3; // the second seed's lopsided part at mid-length, radians
const SETTLED_STEP = 1e-10; // a step under this has arrived
const FLOOR_STEP = 1e-6; // or under this, when neither seed gets there
const SHIFT_TRIES = 40; // the most times one step raises `mu` to get the right inertia
const MAX_TURN = 0.5; // no heading turns more than this in a step, radians
const TAUT_REL = 1e-9; // a length this close to the chord, relative to the length, is taut
const TAUT_HEADING = 1e-6; // and its end headings must be this close to along the chord
const COINCIDENT = 1e-6; // a chord shorter than this has no direction
const STRAIGHT_STEP = 1e-9; // a largest heading step under this is no bend at all
const TAU = 2 * Math.PI;

const failed = (reason, iterations = 0) => ({
  ok: false, reason, headings: [], points: [], minRadius: NaN, minAt: NaN, energy: NaN, iterations,
});

// The answer for a set of headings: the points, the tightest bend and the bending energy.
// The end springs stand for half segments, so their heading step counts double.
function shape(t, theta0, theta1, h, iterations) {
  const n = t.length;
  const points = [[0, 0]];
  let x = 0, y = 0;
  for (let i = 0; i < n; i++) { x += h * Math.cos(t[i]); y += h * Math.sin(t[i]); points.push([x, y]); }
  const a = t[0] - theta0, z = theta1 - t[n - 1];
  let worst = 2 * Math.abs(a), at = 0, sum = a * a + z * z;
  for (let i = 1; i < n; i++) {
    const q = t[i] - t[i - 1];
    sum += q * q / 2;
    if (Math.abs(q) > worst) { worst = Math.abs(q); at = i; }
  }
  if (2 * Math.abs(z) > worst) { worst = 2 * Math.abs(z); at = n; }
  const straight = worst < STRAIGHT_STEP;
  return {
    ok: true, reason: null, headings: Array.from(t), points,
    minRadius: straight ? Infinity : h / worst,
    minAt: straight ? 0 : at * h,
    energy: sum / h, // ½ ∫ curvature² ds
    iterations,
  };
}

/**
 * The shape of a cable `length` long from the origin, leaving at heading `theta0`, to `end`,
 * arriving at heading `theta1`. Headings are unwrapped: `theta1 - theta0` is how far the
 * cable really turns. `side` (1 or -1) seeds the bow left or right of the chord from start
 * to end; it only seeds, so ends that lean against it (or a length or pose where that side has
 * no minimum) can give a shape on the other side. `iterations` counts both seeds. Never
 * throws for numbers it cannot solve: `ok: false` and a `reason`, one of
 * "short" (length under the chord), "coincident" (no chord) or "unstable" (this pose could
 * not be read; a shape may well exist), with empty `headings` and `points` and NaN readings.
 * `minAt` is the arc length to the tightest point; `minRadius` is Infinity when straight.
 */
export function solveSlack({ end: [X, Y], theta0, theta1, length, side, n = SLACK_SEGMENTS }) {
  const chord = Math.hypot(X, Y);
  // An infinite length would otherwise pass for taut below, and a missing side only shows as NaN points.
  if (![chord, theta0, theta1, length, side].every(Number.isFinite)) return failed("unstable");
  if (chord < COINCIDENT) return failed("coincident");
  if (length - chord < -TAUT_REL * length) return failed("short");
  const h = length / n;
  // The chord's direction, on the turn the end headings are on: atan2's own branch would seed
  // the bow a whole turn away from ends given past ±180°.
  // Ends whose mean heading points straight back along the chord can be counted round either
  // way, and rounding noise would pick a mirror-image shape from one pose to the next. The bias
  // counts them toward `side`, the way the seed's start leans; it mirrors with the problem.
  let psi = Math.atan2(Y, X);
  psi += TAU * Math.round(((theta0 + theta1) / 2 - psi) / TAU - side * 1e-9);

  // No slack: the chord itself, if both ends already point along it.
  if (length - chord <= TAUT_REL * length) {
    if (Math.abs(theta0 - psi) > TAUT_HEADING || Math.abs(theta1 - psi) > TAUT_HEADING) return failed("short");
    return shape(new Float64Array(n).fill(psi), psi, psi, h, 0);
  }

  // Seed: the circular bow of this length on this chord. `a` is half the angle it subtends.
  let lo = 0, hi = Math.PI;
  for (let i = 0; i < 50; i++) {
    const a = (lo + hi) / 2;
    if (Math.sin(a) / a * length > chord) lo = a; else hi = a;
  }
  const seed = (kick) => Float64Array.from({ length: n }, (_, i) => {
    const s = (i + 0.5) / n;
    return psi + side * (lo * (1 - 2 * s) + kick * Math.sin(Math.PI * s));
  });
  let iterations = 0, floor = null; // the first run's answer at the rounding floor
  for (const [kick, steps] of [[0, SLACK_MAX_ITER], [KICK, SLACK_KICK_ITER]]) {
    const t = seed(kick);
    const run = descend(t, X, Y, theta0, theta1, length, steps);
    iterations += run.iterations;
    if (run.ok) return shape(t, theta0, theta1, h, iterations);
    floor ??= run.floor;
  }
  return floor ? shape(floor, theta0, theta1, h, iterations) : failed("unstable", iterations);
}

// Newton steps on the headings `t`, in place, until they settle on a minimum (`ok`) or the
// steps run out: then `floor` is the last heading set that passed the looser test, or null.
function descend(t, X, Y, theta0, theta1, length, steps) {
  const n = t.length, h = length / n;
  const jx = new Float64Array(n), jy = new Float64Array(n); // the two constraint rows
  const d = new Float64Array(n); // H's pivots
  const p = new Float64Array(n), u = new Float64Array(n), w = new Float64Array(n);
  let lx = 0, ly = 0, mu = 0, it = 0; // the multipliers and the diagonal shift
  let floor = null;
  for (; it < steps; it++) {
    let cx = -X, cy = -Y;
    for (let i = 0; i < n; i++) {
      const c = h * Math.cos(t[i]), s = h * Math.sin(t[i]);
      cx += c; cy += s; jx[i] = -s; jy[i] = c;
    }
    const miss = Math.sqrt(cx * cx + cy * cy);

    // H is tridiagonal: off-diagonals -1, diagonal b. p, u, w take H⁻¹ of the −gradient and
    // of the two constraint rows; the negative pivots count neg(H).
    let nx = 0, ny = 0, good = false;
    for (let tries = 0; tries < SHIFT_TRIES && !good; tries++) {
      let neg = 0;
      for (let i = 0; i < n; i++) {
        const l = i ? t[i] - t[i - 1] : 2 * (t[0] - theta0);
        const r = i < n - 1 ? t[i] - t[i + 1] : 2 * (t[n - 1] - theta1);
        let b = (i ? 1 : 2) + (i < n - 1 ? 1 : 2) + mu - lx * jy[i] + ly * jx[i];
        p[i] = -(l + r); u[i] = jx[i]; w[i] = jy[i];
        if (i) { const m = 1 / d[i - 1]; b -= m; p[i] += m * p[i - 1]; u[i] += m * u[i - 1]; w[i] += m * w[i - 1]; }
        if (b < 0) neg++;
        d[i] = b === 0 ? 1e-300 : b;
      }
      for (let i = n - 1; i >= 0; i--) {
        const q = i < n - 1;
        p[i] = (p[i] + (q ? p[i + 1] : 0)) / d[i];
        u[i] = (u[i] + (q ? u[i + 1] : 0)) / d[i];
        w[i] = (w[i] + (q ? w[i + 1] : 0)) / d[i];
      }
      // S = J H⁻¹ Jᵀ, 2×2, and the multipliers that put the linearised end on target.
      let a = 0, b = 0, c = 0, r1 = cx, r2 = cy;
      for (let i = 0; i < n; i++) {
        a += jx[i] * u[i]; b += jx[i] * w[i]; c += jy[i] * w[i];
        r1 += jx[i] * p[i]; r2 += jy[i] * p[i];
      }
      const D = a * c - b * b;
      const pos = D < 0 ? 1 : a + c > 0 ? 2 : 0;
      good = D !== 0 && neg + pos === 2;
      if (good) { nx = (r1 * c - r2 * b) / D; ny = (a * r2 - b * r1) / D; }
      else mu = Math.max(1e-3, 4 * mu);
    }
    if (!good) return { ok: false, floor: null, iterations: it };

    let big = 0;
    for (let i = 0; i < n; i++) { p[i] -= nx * u[i] + ny * w[i]; big = Math.max(big, Math.abs(p[i])); }
    // Settled only on an unshifted step: a shifted one is short whether or not it has arrived.
    const arrived = mu === 0 && miss < 1e-9 * length;
    const settled = arrived && big < SETTLED_STEP;
    if (arrived && !settled && big < FLOOR_STEP) floor = t.slice(); // before the step: the set tested
    const al = Math.min(1, MAX_TURN / big);
    for (let i = 0; i < n; i++) t[i] += al * p[i];
    lx += al * (nx - lx); ly += al * (ny - ly);
    mu = mu < 1e-3 ? 0 : mu / 4;
    if (settled) return { ok: true, floor: null, iterations: it + 1 };
  }
  return { ok: false, floor, iterations: it };
}

/**
 * The largest heading change between two solutions, segment by segment, in radians (0 to π:
 * a heading a whole turn on is the same heading). Infinity when either has no shape, or they
 * are cut into different numbers of segments.
 */
export function slackDistance(a, b) {
  const s = a.headings, t = b.headings;
  if (!s.length || s.length !== t.length) return Infinity;
  let far = 0;
  for (let i = 0; i < s.length; i++) {
    const q = t[i] - s[i];
    far = Math.max(far, Math.abs(q - TAU * Math.round(q / TAU)));
  }
  return far;
}
