// Scalar building blocks shared by the reference evaluator, the interval pass and
// the bytecode interpreter — one definition, so all three agree to the bit.
// Native-portable arithmetic only (see the plan's Global Constraints).
import { hypot3, pfSin, pfCos, pfAtan2 } from "../js-math.js";

export const PRIM = Object.freeze({ SPHERE: 1, ELLIPSOID: 2, CAPSULE: 3, ROUNDCONE: 4, BOX: 5, CYLINDER: 6, TORUS: 7, HALFSPACE: 8, TRIANGLE: 9 });
export const BIG = 1e6;
// Every primitive here is exactly 1-Lipschitz (the ellipsoid since it became the scaled-sphere
// field); the (code, P) signature is kept so a future primitive can return a parameter-dependent bound.
export function primLipschitz(code, P) { return 1; }

/** Precomputed round-cone constants (Quilez sdRoundCone, exact). */
export function roundConeParams(a, b, r1, r2) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz, rr = r1 - r2, a2 = l2 - rr * rr;
  return Float64Array.of(a[0], a[1], a[2], bax, bay, baz, l2, rr, a2, 1 / l2, r1, r2);
}

const sgn = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

// The triangle's pieces (Quilez udTriangle). Which side of edge e the point p (taken from
// the edge's start) lies on, about the normal n: (e × n) · p, positive toward the inside.
function edgeSide(ex, ey, ez, nx, ny, nz, px, py, pz) {
  const cx = ey * nz - ez * ny, cy = ez * nx - ex * nz, cz = ex * ny - ey * nx;
  return cx * px + cy * py + cz * pz;
}
// The squared distance from p (taken from the edge's start) to the segment along e.
function segmentSq(ex, ey, ez, px, py, pz) {
  let t = (ex * px + ey * py + ez * pz) / (ex * ex + ey * ey + ez * ez);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ex * t - px, qy = ey * t - py, qz = ez * t - pz;
  return qx * qx + qy * qy + qz * qz;
}

export function evalPrim(code, P, x, y, z) {
  switch (code) {
    case 1: return hypot3(x, y, z) - P[0];
    // Scaled-sphere field min(r)·(k0−1): exactly 1-Lipschitz, not a true distance. Quilez's
    // outside branch measured up to 30× (radii 10,1,1) so it was dropped (see primLipschitz).
    case 2: return Math.min(P[0], P[1], P[2]) * (hypot3(x / P[0], y / P[1], z / P[2]) - 1);
    case 3: {
      const px = x - P[0], py = y - P[1], pz = z - P[2];
      const bx = P[3] - P[0], by = P[4] - P[1], bz = P[5] - P[2];
      const bb = bx * bx + by * by + bz * bz;
      let h = bb > 0 ? (px * bx + py * by + pz * bz) / bb : 0;
      h = h < 0 ? 0 : h > 1 ? 1 : h;
      return hypot3(px - bx * h, py - by * h, pz - bz * h) - P[6];
    }
    case 4: {
      const pax = x - P[0], pay = y - P[1], paz = z - P[2];
      const bax = P[3], bay = P[4], baz = P[5], l2 = P[6], rr = P[7], a2 = P[8], il2 = P[9];
      const yv = pax * bax + pay * bay + paz * baz, zv = yv - l2;
      const xx = pax * l2 - bax * yv, xy = pay * l2 - bay * yv, xz = paz * l2 - baz * yv;
      const x2 = xx * xx + xy * xy + xz * xz, y2 = yv * yv * l2, z2 = zv * zv * l2;
      const k = sgn(rr) * rr * rr * x2;
      if (sgn(zv) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - P[11];
      if (sgn(yv) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - P[10];
      return (Math.sqrt(x2 * a2 * il2) + yv * rr) * il2 - P[10];
    }
    case 5: {
      const r = P[3];
      const qx = Math.abs(x) - P[0] + r, qy = Math.abs(y) - P[1] + r, qz = Math.abs(z) - P[2] + r;
      return hypot3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
    }
    case 6: {
      const r = P[2];
      const dx = Math.sqrt(x * x + y * y) - P[1] + r, dz = Math.abs(z) - P[0] + r;
      const mx = Math.max(dx, 0), mz = Math.max(dz, 0);
      return Math.sqrt(mx * mx + mz * mz) + Math.min(Math.max(dx, dz), 0) - r;
    }
    case 7: {
      const q = Math.sqrt(x * x + y * y) - P[0];
      return Math.sqrt(q * q + z * z) - P[1];
    }
    case 8: return P[0] * x + P[1] * y + P[2] * z - P[3];
    case 9: {
      // P = a, b, c, r. The exact unsigned distance to the triangle, less r: the distance to
      // its plane when the point's projection falls inside all three edges, else the
      // nearest of the three edge segments. The grammar refuses a zero-area triangle.
      const bax = P[3] - P[0], bay = P[4] - P[1], baz = P[5] - P[2];
      const cbx = P[6] - P[3], cby = P[7] - P[4], cbz = P[8] - P[5];
      const acx = P[0] - P[6], acy = P[1] - P[7], acz = P[2] - P[8];
      const pax = x - P[0], pay = y - P[1], paz = z - P[2];
      const pbx = x - P[3], pby = y - P[4], pbz = z - P[5];
      const pcx = x - P[6], pcy = y - P[7], pcz = z - P[8];
      const nx = bay * acz - baz * acy, ny = baz * acx - bax * acz, nz = bax * acy - bay * acx;
      if (edgeSide(bax, bay, baz, nx, ny, nz, pax, pay, paz) > 0
        && edgeSide(cbx, cby, cbz, nx, ny, nz, pbx, pby, pbz) > 0
        && edgeSide(acx, acy, acz, nx, ny, nz, pcx, pcy, pcz) > 0) {
        const dn = nx * pax + ny * pay + nz * paz;
        return Math.sqrt((dn * dn) / (nx * nx + ny * ny + nz * nz)) - P[9];
      }
      let m = segmentSq(bax, bay, baz, pax, pay, paz);
      const m2 = segmentSq(cbx, cby, cbz, pbx, pby, pbz);
      if (m2 < m) m = m2;
      const m3 = segmentSq(acx, acy, acz, pcx, pcy, pcz);
      if (m3 < m) m = m3;
      return Math.sqrt(m) - P[9];
    }
    default: throw new Error(`implicit: unknown primitive code ${code}`);
  }
}

// n-ary, order-independent quadratic smooth min (plan decision 1). Two children:
// exactly Quilez's normalized quadratic smin. A child ≥ k above the minimum adds
// exactly 0, which is what makes interval pruning exact.
export function unionN(v, n, k) {
  let m = v[0], am = 0;
  for (let i = 1; i < n; i++) if (v[i] < m) { m = v[i]; am = i; }
  if (!(k > 0)) return m;
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (i === am) continue;
    const g = k - (v[i] - m);
    if (g > 0) { const h = g / k; s += h * h; }
  }
  return m - s * k * 0.25;
}

export function intersectN(v, n, k) {
  let M = v[0], aM = 0;
  for (let i = 1; i < n; i++) if (v[i] > M) { M = v[i]; aM = i; }
  if (!(k > 0)) return M;
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (i === aM) continue;
    const g = k - (M - v[i]);
    if (g > 0) { const h = g / k; s += h * h; }
  }
  return M + s * k * 0.25;
}

// The damped n-ary blend (`damped: true`, 0.230): the partition blend. The union is the f
// that solves Σ max(0, 1 − (vᵢ − f)/c)² = 1, with c = DAMPED_WIDTH · k. Its gradient is
// ∂f/∂vᵢ = wᵢ / Σ wⱼ (wᵢ = max(0, 1 − (vᵢ − f)/c)), a convex combination, so the blend is
// C¹ where children tie (two or three ways — the plain blend's gradient jumps there),
// |∇f| ≤ maxᵢ |∇vᵢ| over the active children (so ≤ 1 where they are 1-Lipschitz; an `expr`
// may declare more), and it never rises above the minimum m. n tied children sink c · (1 − 1/√n):
// k/4 at two (as the plain blend), 0.361k at three, never more than c. A child at least c
// above m adds exactly 0 — the solve never reads it — so the interval pass prunes at c.
// Two children differ from the plain blend by up to 0.011k.
//
// The solve is closed form and order-independent bit for bit: m is Math.min over the
// children (NaN in, NaN out; -0 below +0); the gaps dᵢ = vᵢ − m under c are sorted
// ascending; then, with y = f − m + c, each prefix of p gaps solves Σ (y − dᵢ)² = c² as
// y = (A + sqrt(A² − p(B − c²)))/p (A = Σ dᵢ, B = Σ dᵢ²), and the next gap joins only while
// it is below y. One child within c (or k = 0, or a non-finite m): f = m exactly. The
// native core (native/implicit_eval.cpp, damped_lanes) runs the same operations in order.
//
// DAMPED_WIDTH is (2 + √2)/4, the double nearest it: c · (1 − 1/√2) = k/4, so two tied
// children sink k/4, as the plain blend's do.
export const DAMPED_WIDTH = 0.8535533905932737;

let dampScratch = new Float64Array(64);

/** The partition blend's sink below the extreme `m` (s = 1: union, gaps v − m; s = −1:
 * intersect, gaps m − v), for c = DAMPED_WIDTH · k > 0 and a finite m. The callers apply
 * only a positive sink, so f never passes m (a rounded y can land an ulp above c), and one
 * child within c returns m itself, its sign of zero included. */
function dampedSink(v, n, c, m, s) {
  if (n > dampScratch.length) dampScratch = new Float64Array(Math.max(64, n));
  const d = dampScratch;
  let p = 0;
  for (let i = 0; i < n; i++) {
    const g = s > 0 ? v[i] - m : m - v[i];
    if (!(g < c)) continue;
    let j = p++;
    while (j > 0 && d[j - 1] > g) { d[j] = d[j - 1]; j--; }
    d[j] = g;
  }
  const cc = c * c;
  let A = 0, B = 0, y = c;
  for (let j = 1; j < p; j++) {
    const g = d[j];
    if (!(g < y)) break;
    A += g; B += g * g;
    const q = j + 1;
    let disc = A * A - q * (B - cc);
    if (disc < 0) disc = 0;
    y = (A + Math.sqrt(disc)) / q;
  }
  return c - y;
}

/** An upper bound on every sink unionD / intersectD can return for up to `n` children, in
 * floating point: the interval pass culls on it and the box pad uses it, so it must hold
 * for the evaluated bits, not only in algebra.
 *
 * In exact arithmetic the sink is at most c · (1 − 1/√n), with all n tied: Σ (y − dᵢ)² = c²
 * with every dᵢ ≥ 0 gives y ≥ c/√p ≥ c/√n for p ≤ n active children, whatever the gaps.
 * Rounded (u = 2⁻⁵³), a prefix of q terms has A ≤ (q − 1)c, B ≤ (q − 1)c² and sums of q − 1
 * terms, so `disc` is off by at most about (3q³ + 2q² + 4q) · u · c². It is at least c²
 * (its root is Σ (y − dᵢ) ≥ sqrt(Σ (y − dᵢ)²) = c), so y is off by at most that over 2qc, and
 * by the last operations' 3uc: under (1.5q² + q + 5) · u · c. A gap admitted by a rounded
 * test (it is at or just past the exact y) moves the exact root only by the square of that
 * miss over c. The guard 8n² · u · c (n² · 2⁻⁵⁰ · c) exceeds that for every n ≥ 2 with 15uc to
 * spare (c − y and this function round by 4uc more); it is about 1e-11 c at 100 children. The
 * same bound is the solve's error, so a prefix whose rounded y lands below its last gap is
 * harmless (test/implicit-damped.test.js holds both).
 *
 * The evaluated y is never negative, so c itself always bounds the sink: it caps the guard,
 * and stands alone where c² nears underflow and the relative errors above do not hold. */
export function dampedMaxSink(n, k) {
  if (!(n > 1) || !(k > 0)) return 0;
  const c = k * DAMPED_WIDTH;
  if (!(c * c > 1e-280)) return c;
  return Math.min(c, c * (1 - 1 / Math.sqrt(n)) + c * (n * n * 2 ** -50));
}

export function unionD(v, n, k) {
  let m = v[0];
  for (let i = 1; i < n; i++) m = Math.min(m, v[i]);
  if (!(k > 0) || !(m > -Infinity && m < Infinity)) return m;
  const sk = dampedSink(v, n, k * DAMPED_WIDTH, m, 1);
  return sk > 0 ? m - sk : m;
}

export function intersectD(v, n, k) {
  let M = v[0];
  for (let i = 1; i < n; i++) M = Math.max(M, v[i]);
  if (!(k > 0) || !(M > -Infinity && M < Infinity)) return M;
  const sk = dampedSink(v, n, k * DAMPED_WIDTH, M, -1);
  return sk > 0 ? M + sk : M;
}

export const WARP = Object.freeze({ TWIST: 1, BEND: 2, TAPER: 3 });

/** Maps a point (in the warp's basis: axis = z, toward = x) into the child's space. */
export function warpPoint(out, kind, W, x, y, z) {
  if (kind === 1) {
    const a = -W[0] * z, c = pfCos(a), s = pfSin(a);
    out[0] = c * x - s * y; out[1] = s * x + c * y; out[2] = z;
  } else if (kind === 2) {
    const R = W[0], u = R - x, rho = Math.sqrt(u * u + z * z);
    out[0] = R - rho; out[1] = y; out[2] = R * pfAtan2(z, u);
  } else {
    let t = (z - W[0]) / (W[2] - W[0]);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const s = W[1] + (W[3] - W[1]) * t;
    out[0] = x / s; out[1] = y / s; out[2] = z;
  }
}

export function mirrorPoint(out, axis, x, y, z) {
  out[0] = axis === 0 ? -x : x; out[1] = axis === 1 ? -y : y; out[2] = axis === 2 ? -z : z;
}

export const sanitize = (v) => (!Number.isNaN(v) ? (v > BIG ? BIG : v < -BIG ? -BIG : v) : BIG);
export const clampUnit = (v) => (v > -1 ? (v < 1 ? v : 1) : Number.isNaN(v) ? 0 : -1);
