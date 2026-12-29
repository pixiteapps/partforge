// A photo's camera as numbers: the turn and move that put points of a part where they are
// on a photo. The first guess in closed form, and the least-squares problem that improves it
// (for solve/lm.js). The photo fit (oracle/fit.js) uses the same guess and the same six
// unknowns inside its larger problem.
//
// Camera frame: X right, Y down, Z away from the camera, as pixels count from the top left.
// A point X of the part is at R X + t, and lands on pixel (f x / z + cx, f y / z + cy).
//
// Pure, DOM-free, three-free and node:-free.
import { eigen3 } from "./eigen3.js";

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const times = (M, v) => M.map((row) => dot(row, v));
export const product = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));

/** Sum of f(eigenvalue) v v^T over a symmetric 3x3's eigenvectors v. */
function spectral(M, f) {
  const { w, v } = eigen3(M);
  const g = w.map(f);
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => g[0] * v[i][0] * v[j][0] + g[1] * v[i][1] * v[j][1] + g[2] * v[i][2] * v[j][2]));
}

/** I + a [w]x + b [w]x[w]x */
function aboutVector(w, a, b) {
  const s = dot(w, w);
  return [
    [1 + b * (w[0] * w[0] - s), b * w[0] * w[1] - a * w[2], b * w[0] * w[2] + a * w[1]],
    [b * w[1] * w[0] + a * w[2], 1 + b * (w[1] * w[1] - s), b * w[1] * w[2] - a * w[0]],
    [b * w[2] * w[0] - a * w[1], b * w[2] * w[1] + a * w[0], 1 + b * (w[2] * w[2] - s)],
  ];
}

/** The rotation matrix of a rotation vector (radians). */
export function rotation(w) {
  const a = Math.hypot(...w);
  return a < 1e-6 ? aboutVector(w, 1, 0.5) : aboutVector(w, Math.sin(a) / a, (1 - Math.cos(a)) / a ** 2);
}

/** J with d(rotation(w) v) = (J dw) x (rotation(w) v). */
export function turnJacobian(w) {
  const a = Math.hypot(...w);
  return a < 1e-6 ? aboutVector(w, 0.5, 1 / 6) : aboutVector(w, (1 - Math.cos(a)) / a ** 2, (a - Math.sin(a)) / a ** 3);
}

/**
 * A camera in closed form, as if the view had no perspective: the best linear map from the
 * points `X` (flat xyz) to `uv` (flat pixels), then the nearest rotation to it. `null` when
 * the picture does not decide one: every point at one place, or on one line.
 */
export function firstCamera(X, uv, sigma, { f, cx, cy }) {
  const n = sigma.length;
  let total = 0;
  const Xm = [0, 0, 0], um = [0, 0];
  for (let i = 0; i < n; i++) {
    const w = 1 / sigma[i] ** 2;
    total += w;
    for (let k = 0; k < 3; k++) Xm[k] += w * X[3 * i + k];
    for (let k = 0; k < 2; k++) um[k] += w * uv[2 * i + k];
  }
  for (let k = 0; k < 3; k++) Xm[k] /= total;
  for (let k = 0; k < 2; k++) um[k] /= total;
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], B = [[0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const w = 1 / sigma[i] ** 2;
    const d = [0, 1, 2].map((k) => X[3 * i + k] - Xm[k]);
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) S[j][k] += w * d[j] * d[k];
      for (let k = 0; k < 2; k++) B[k][j] += w * d[j] * (uv[2 * i + k] - um[k]);
    }
  }
  const spread = S[0][0] + S[1][1] + S[2][2];
  if (!(spread > 0)) return null;
  // Points on a flat part leave one direction undecided; the pseudo-inverse gives it zero.
  const inverse = spectral(S.map((row) => row.map((v) => v / spread)), (e) => (e > 1e-10 ? 1 / e : 0));
  const [p, q] = B.map((row) => times(inverse, row.map((v) => v / spread)));

  const lp = Math.hypot(...p), lq = Math.hypot(...q), size = (lp + lq) / 2; // px per mm
  if (!(size > 0) || !Number.isFinite(size)) return null;
  const M = [p.map((v) => v / size), q.map((v) => v / size)];
  M.push(cross(M[0], M[1]));
  // M = R (M^T M)^(1/2), and its determinant is positive, so R is a rotation, never a mirror.
  const MtM = [0, 1, 2].map((i) => [0, 1, 2].map((j) => M[0][i] * M[0][j] + M[1][i] * M[1][j] + M[2][i] * M[2][j]));
  let least = Infinity;
  const root = spectral(MtM, (e) => { least = Math.min(least, e); return 1 / Math.sqrt(e); });
  if (!(least > 1e-6)) return null;
  const R = product(M, root);

  let nearest = 0; // how far a point stands in front of the middle of them all
  for (let i = 0; i < n; i++) nearest = Math.min(nearest, dot(R[2], [0, 1, 2].map((k) => X[3 * i + k] - Xm[k])));
  // Every point must start in front of the camera, even in a very close view.
  const depth = Math.max(f / Math.sqrt((lp * lp + lq * lq) / 2), -1.5 * nearest);
  const m = times(R, Xm);
  const t = [((um[0] - cx) * depth) / f - m[0], ((um[1] - cy) * depth) / f - m[1], depth - m[2]];
  return [...R.flat(), ...t, depth].every(Number.isFinite) ? { R, t, depth } : null;
}

/**
 * The camera alone as a least-squares problem, about the first camera `R`, `t`, `depth` (from
 * `firstCamera`, with the same `f`): `X` is flat xyz on the part, `uv` flat pixels.
 *
 * `x` is six numbers, all zero at the first camera: a rotation vector (radians) applied after
 * R, then a move in units of `depth`. `residuals(x)` is how far each point lands from the
 * photo's, across and down, in pixels; NaN for a point that is not in front of the camera,
 * which makes `solveLM` back off. `jacobian(x)` is its derivative, row after row, for an `x`
 * whose residuals are finite. `pose(x)` is the camera `{ R, t }`.
 */
export function cameraProblem({ X, uv, R: R0, t: t0, depth, f, cx, cy }) {
  const count = uv.length / 2;
  const pose = (x) => ({
    R: product(rotation([x[0], x[1], x[2]]), R0),
    t: t0.map((v, k) => v + depth * x[3 + k]),
  });
  /** Point i turned by R, before the camera's move. */
  const turned = (R, i) => times(R, [X[3 * i], X[3 * i + 1], X[3 * i + 2]]);

  const residuals = (x) => {
    const { R, t } = pose(x);
    const r = new Float64Array(2 * count);
    for (let i = 0; i < count; i++) {
      const c = turned(R, i).map((v, k) => v + t[k]);
      const z = c[2] > 0 ? c[2] : NaN;
      r[2 * i] = (f * c[0]) / z + cx - uv[2 * i];
      r[2 * i + 1] = (f * c[1]) / z + cy - uv[2 * i + 1];
    }
    return r;
  };

  const jacobian = (x) => {
    const { R, t } = pose(x);
    const L = turnJacobian([x[0], x[1], x[2]]);
    const J = new Float64Array(2 * count * 6);
    for (let i = 0; i < count; i++) {
      const arm = turned(R, i);
      const c = arm.map((v, k) => v + t[k]);
      const g = f / c[2];
      // d(u) and d(v) over the point in the camera's frame.
      [[g, 0, (-g * c[0]) / c[2]], [0, g, (-g * c[1]) / c[2]]].forEach((D, half) => {
        const row = (2 * i + half) * 6;
        const spin = cross(arm, D); // D . (w x arm) = w . (arm x D)
        for (let j = 0; j < 3; j++) {
          J[row + j] = spin[0] * L[0][j] + spin[1] * L[1][j] + spin[2] * L[2][j];
          J[row + 3 + j] = depth * D[j];
        }
      });
    }
    return J;
  };

  return { residuals, jacobian, pose };
}
