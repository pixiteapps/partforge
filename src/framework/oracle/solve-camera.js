// solveCamera: the camera that took a photo, from pairs of a point on the part and its spot
// on the photo.
//
// A photo rarely says which lens took it: a long lens far away and a short one close by put
// the same points in nearly the same places. So the solve tries a list of lenses, and unless
// one is clearly better it answers with DEFAULT_FOV.
//
// It may not say which of two mirrored tilts it saw. Points on or near one plane land in
// nearly the same places when it leans toward the camera as when it leans away. Every lens is
// therefore solved from both tilts, and when both still fit there is no answer. The points'
// depth is not asked: with enough of it the wrong tilt fits worse by itself.
//
// It never throws: what it cannot answer is `{ error }`, worded for the agent that marked the
// pairs. A large miss is an answer, not an error: the picture drawn from the camera is what
// shows which pair to move. Badly matched pairs are refused only when two cameras fit them
// about equally badly, so that error says to check the pairs too. DOM-free, three-free and node:-free like the rest of the oracle.

import { isNumbers, projectPoint, validCamera } from "../geometry/photo-camera.js";
import { cameraProblem, firstCamera } from "../solve/camera-pose.js";
import { eigen3 } from "../solve/eigen3.js";
import { solveLM } from "../solve/lm.js";

const MIN_PAIRS = 6;
const FOVS = [12, 18, 24, 28, 35, 45, 60]; // degrees
const DEFAULT_FOV = 28;
const FREE_FOV = [8, 75]; // the range a lens solved with the pose may take
const LENS_MATTERS = 0.0015; // DEFAULT_FOV fits well enough under this rms: keep it
const LENS_GAIN = 0.5; // another lens must bring the rms down to this share of DEFAULT_FOV's
const THIN = 0.02; // spread across a line, over the longest spread, to count as on it
const TWIN_ANGLE = 10; // degrees apart, for two answers to be different cameras
const TWIN_RMS = 1.25; // times the better rms, for the other to fit about as well
const MARKING = 0.002; // careful marks are about this far off, so a smaller rms proves nothing

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const times = (M, v) => M.map((row) => dot(row, v));
const round = (v) => Math.round(v * 1e4) / 1e4 + 0; // + 0: no minus zero
const focal = (fov, height) => height / 2 / Math.tan((fov * Math.PI) / 360); // pixels

/** The largest of `of(item)`. A loop: Math.max(...list) throws on a long list. */
const largest = (list, of) => list.reduce((most, item) => Math.max(most, of(item)), 0);

/** What is wrong with the request, or null. */
function problemWith({ pairs, width, height, fov }) {
  if (!Array.isArray(pairs)) return "pairs must be a list of { photo: [u, v], point: [x, y, z] }";
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return "width and height must be the photo's size in pixels";
  if (fov !== undefined && !(Number.isFinite(fov) && fov >= 1 && fov <= 150)) return "fov must be a vertical angle of view from 1 to 150 degrees; leave it out when the lens is not known";
  for (let i = 0; i < pairs.length; i++) {
    const { photo, point } = pairs[i] ?? {};
    if (!isNumbers(point, 3)) return `pair ${i + 1}: point must be three finite numbers [x, y, z] in millimetres`;
    if (!isNumbers(photo, 2) || photo.some((c) => c < 0 || c > 1)) return `pair ${i + 1}: photo must be two numbers from 0 to 1, fractions of the photo from its top left`;
  }
  const places = new Set(pairs.map(({ point }) => point.map((c) => c + 0).join())).size;
  if (places < MIN_PAIRS) return `the solve needs at least ${MIN_PAIRS} pairs at different points on the model, and got ${places}: add more, spread over the model`;
  return null;
}

/**
 * The points' centre, each point from it (`off`), how far they spread along their three own directions (longest first,
 * as shares of the longest) and `thin`, the direction they spread least in.
 */
function shapeOf(points) {
  const n = points.length;
  const middle = [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k] / n, 0));
  const off = points.map((p) => p.map((c, k) => c - middle[k]));
  const size = largest(off, (p) => Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))); // eigen3 stops at an absolute size
  const S = [0, 1, 2].map((i) => [0, 1, 2].map((j) => off.reduce((s, p) => s + (p[i] / size) * (p[j] / size), 0)));
  const { w, v } = eigen3(S);
  const order = [0, 1, 2].sort((a, b) => w[b] - w[a]);
  const spread = order.map((k) => Math.sqrt(Math.max(0, w[k]) / w[order[0]]));
  return { middle, off, spread, thin: v.map((row) => row[order[2]]) };
}

/**
 * The same view with every depth about the points' centre reversed: what a flat set of points
 * looks nearly the same from. For points X about the centre it is D R (I - 2 n n^T) X, with D
 * the mirror in depth and n their thin direction: two mirrors, so again a rotation.
 */
function twinOf({ R, t, depth }, { middle, thin }, reach) {
  const turned = R.map((row, i) => {
    const across = 2 * dot(row, thin);
    return row.map((c, k) => (i === 2 ? -1 : 1) * (c - across * thin[k]));
  });
  const c = times(R, middle).map((v, k) => v + t[k]);
  const away = Math.max(1, (1.5 * reach) / c[2]); // what was far is now near: keep it in front
  const m = times(turned, middle);
  return { R: turned, t: c.map((v, k) => v * away - m[k]), depth: depth * away };
}

/** The angle between two rotations, degrees. */
function apart(A, B) {
  const trace = A.reduce((s, row, i) => s + dot(row, B[i]), 0);
  return (Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * 180) / Math.PI;
}

/** The solves for one set of pairs. A solution is `{ R, t, depth, fov, rms }`, rms over the longer side. */
function solver(X, uv, shape, width, height) {
  const n = uv.length / 2;
  const centre = { cx: width / 2, cy: height / 2 };
  const reach = largest(shape.off, (p) => Math.hypot(...p));
  const rmsOf = (cost) => Math.sqrt((2 * cost) / n) / Math.max(width, height);
  const unbounded = (value) => new Float64Array(6).fill(value);

  /** The pose from one start, the lens held. Null when it cannot put every point in front. */
  const poseFrom = (start, fov) => {
    const problem = cameraProblem({ X, uv, ...start, f: focal(fov, height), ...centre });
    const { x, cost } = solveLM({ x0: new Float64Array(6), lo: unbounded(-Infinity), hi: unbounded(Infinity), ...problem });
    // A point behind the camera is a NaN, which the solver never steps onto: only a start can be one.
    return Number.isFinite(cost) ? { ...problem.pose(x), depth: start.depth, fov, rms: rmsOf(cost) } : null;
  };

  /**
   * Both tilts at one lens, the better first; empty when neither works. The second starts from
   * the twin of the first one's answer, not of its start: on a flat face the first camera has
   * lost the tilt, so it is close to its own twin and both would end in the same place.
   */
  const posesAt = (fov) => {
    const start = firstCamera(X, uv, new Float64Array(n).fill(1), { f: focal(fov, height), ...centre });
    if (!start) return [];
    const first = poseFrom(start, fov);
    return [first, poseFrom(twinOf(first ?? start, shape, reach), fov)].filter(Boolean).sort((a, b) => a.rms - b.rms);
  };

  /** The lens solved along with the pose, from a solution. Its unknown is log(f / the solution's f). */
  const freeFrom = (solution) => {
    const f0 = focal(solution.fov, height);
    const at = (x) => cameraProblem({ X, uv, ...solution, f: f0 * Math.exp(x[6]), ...centre });
    const jacobian = (x, r) => {
      const J6 = at(x).jacobian(x);
      const J = new Float64Array(r.length * 7);
      for (let i = 0; i < r.length; i++) {
        J.set(J6.subarray(6 * i, 6 * i + 6), 7 * i);
        J[7 * i + 6] = r[i] + uv[i] - (i % 2 ? centre.cy : centre.cx); // a spot's distance from the middle grows with f
      }
      return J;
    };
    const { x, cost } = solveLM({
      x0: new Float64Array(7),
      lo: [...unbounded(-Infinity), Math.log(focal(FREE_FOV[1], height) / f0)],
      hi: [...unbounded(Infinity), Math.log(focal(FREE_FOV[0], height) / f0)],
      residuals: (v) => at(v).residuals(v), jacobian,
    });
    return { fov: (Math.atan(height / 2 / (f0 * Math.exp(x[6]))) * 360) / Math.PI, rms: rmsOf(cost) };
  };
  return { posesAt, freeFrom };
}

/** The lens to answer with, when none was given; null when no lens gives a camera. */
function chooseFov({ posesAt, freeFrom }) {
  const best = FOVS.map((fov) => posesAt(fov)[0]).filter(Boolean);
  if (best.length === 0) return null;
  const usual = best.find((s) => s.fov === DEFAULT_FOV)?.rms ?? Infinity;
  if (usual <= LENS_MATTERS) return DEFAULT_FOV;
  const free = freeFrom(best.reduce((a, b) => (b.rms < a.rms ? b : a)));
  return free.rms <= LENS_GAIN * usual ? free.fov : DEFAULT_FOV;
}

/**
 * The camera that puts each pair's `point` (on the part, mm) nearest its `photo` spot
 * (fractions from the top left), for a photo `width` x `height` pixels. `fov` holds the lens
 * at a known vertical angle. Answers `{ camera, misses }`, each pair's miss as a fraction of
 * the photo's longer side, or `{ error }`.
 */
export function solveCamera(request) {
  const { pairs, width, height, fov } = request ?? {};
  const problem = problemWith({ pairs, width, height, fov });
  if (problem) return { error: problem };
  const shape = shapeOf(pairs.map((p) => p.point));
  if (shape.spread[1] < THIN) return { error: "the points on the model are all on one line, which leaves the camera free to turn about it: add pairs away from that line" };

  const X = Float64Array.from(pairs.flatMap((p) => p.point));
  const uv = Float64Array.from(pairs.flatMap((p) => [p.photo[0] * width, p.photo[1] * height]));
  const solve = solver(X, uv, shape, width, height);
  const lens = fov ?? chooseFov(solve);
  const [best, other] = lens === null ? [] : solve.posesAt(lens);
  const none = { error: "no camera in front of the model fits these pairs: check that each spot and its point are the same feature, and that the spots are not all on one line" };
  if (!best) return none;
  if (other && apart(best.R, other.R) > TWIN_ANGLE && other.rms <= TWIN_RMS * Math.max(best.rms, MARKING)) {
    return { error: `two cameras, tilted different ways, fit these pairs about equally. Points on or near one plane cause this: add a pair off that plane, well in front of or behind the others. If the model has no such point, ${fov === undefined ? "give fov if the lens is known, or " : ""}use a photo taken from a clearer angle. A spot matched to the wrong point can cause it too, so check the pairs` };
  }

  const { R, t } = best;
  const from = [0, 1, 2].map((k) => -(R[0][k] * t[0] + R[1][k] * t[1] + R[2][k] * t[2]));
  const distance = dot(R[2], shape.middle) + t[2]; // look at the depth of the points' centre
  const camera = {
    from: from.map(round), at: from.map((c, k) => round(c + distance * R[2][k])),
    up: R[1].map((c) => round(-c)), fov: round(lens), aspect: round(width / height),
  };
  // Judged as rounded, since the rounded numbers are what a part keeps.
  if (validCamera(camera)) return none;
  const seen = pairs.map((p) => projectPoint(camera, p.point));
  if (seen.includes(null)) return none;
  const longer = Math.max(width, height);
  const misses = seen.map(([u, v], i) => Math.hypot((u - pairs[i].photo[0]) * width, (v - pairs[i].photo[1]) * height) / longer);
  return { camera, misses };
}
