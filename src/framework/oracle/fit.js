// fitPhotos: the slider values, and a camera for each photo, that put a part's named points
// nearest to where they were found on the photos (`part.fit`, read by fit/declaration.js).
//
// The unknowns are one value per `shared` slider, and for each photo one value per
// `perPhoto` slider and a camera: a turn and a move, its focal length held at the photo's
// longer side. A slider unknown is counted from its rest value in units of its range, so a
// slider's units do not matter. What is made small: for every named point, how far it lands
// from the photo's in sigmas, across and down, with Huber's loss on each of the two; plus FIT_REST_PULL times each slider
// unknown squared, which keeps a slider the photos say little about near its rest.
//
// Camera frame: X right, Y down, Z away from the camera, as pixels count from the top left.
// The part's frame is its own; the camera's turn absorbs the difference.
//
// Nothing here builds geometry or changes the part. It never throws: a photo it cannot use
// is listed with `skipped`; a bad declaration, too many photos or a `points` that fails is
// `{ error }`.
// DOM-free, three-free and node:-free like the rest of the oracle.

import { readFit, thrownText } from "../fit/declaration.js";
import { solveLM } from "../solve/lm.js";
import { snapValues } from "../pose/param-solve.js";
import { cross, firstCamera, product, rotation, turnJacobian } from "../solve/camera-pose.js";

/** Past this many sigmas a point's pull stops growing, across and down the photo separately. */
export const FIT_HUBER = 2;
/** The strength of the pull toward each slider's rest value. */
export const FIT_REST_PULL = 100;
/** A photo with fewer usable points than this is skipped. */
export const FIT_MIN_POINTS = 12;
/** A fit given more photos than this is refused: its time and memory grow with the square of their number. */
export const FIT_MAX_PHOTOS = 16;
/** How long a fit may take when no deadline is given, ms. */
export const FIT_BUDGET_MS = 20000;

const SIGMA_FLOOR = 1e-3; // px
const DIFF_STEP = 1e-4; // of a slider's range: big enough for a part that rounds to float32
const CAMERA = 6; // unknowns per camera: a rotation vector, then a move in units of the first depth
const REST_ROW = Math.sqrt(FIT_REST_PULL); // each slider unknown is one more residual, this times it
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const firstLine = (e) => thrownText(e).split("\n")[0].slice(0, 160);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const isTyped = (v) => ArrayBuffer.isView(v) && !(v instanceof DataView);
const isRecord = (v) => v != null && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/**
 * The data `points` reads: one cached copy per name, its records and plain arrays frozen. A
 * typed array cannot be frozen, so a second copy of each is kept, and `untouched()` says
 * whether every one handed out still equals it. A value of any other kind is passed on as it is.
 */
function dataReader(data) {
  const read = new Map();
  const handed = []; // [the array points reads, its untouched copy]
  const copyOf = (v) => {
    if (isTyped(v)) {
      const copy = v.slice();
      handed.push([copy, v.slice()]);
      return copy;
    }
    if (Array.isArray(v)) return Object.freeze(v.map(copyOf));
    // No prototype: names come from a file, and must not collide with one.
    if (isRecord(v)) return Object.freeze(Object.entries(v).reduce((out, [key, w]) => { out[key] = copyOf(w); return out; }, Object.create(null)));
    return v;
  };
  return {
    read: (name) => {
      if (!read.has(name)) {
        if (typeof data !== "function") throw new Error(`no data was given for "${name}"`);
        read.set(name, copyOf(data(name)));
      }
      return read.get(name);
    },
    untouched: () => handed.every(([now, was]) => now.every((v, i) => Object.is(v, was[i]))),
  };
}

const isPoint = (v) => v != null && v.length === 3 && isNum(v[0]) && isNum(v[1]) && isNum(v[2]);

/** The photo's points the fit can use, and its first camera; or `{ skipped }`. */
function readPhoto(photo, rest) {
  const { width, height, points } = photo ?? {};
  if (!isNum(width) || !isNum(height) || !(width > 0) || !(height > 0)) return { skipped: "its width and height must be positive numbers" };
  const names = [], uv = [], sigma = [];
  // The part's names are looked up in the photo's, never the photo's listed: it may hold millions.
  for (const name of Object.keys(rest)) {
    const q = Object.hasOwn(points ?? {}, name) ? points[name] : null;
    if (!isNum(q?.[0]) || !isNum(q[1]) || !isNum(q[2]) || !(q[2] > 0)) continue;
    names.push(name);
    uv.push(q[0], q[1]);
    sigma.push(Math.max(q[2], SIGMA_FLOOR));
  }
  if (names.length < FIT_MIN_POINTS) return { skipped: `it has ${names.length} usable points; a fit needs ${FIT_MIN_POINTS}` };
  const view = { f: Math.max(width, height), cx: width / 2, cy: height / 2 };
  const camera = firstCamera(names.flatMap((name) => [...rest[name]]), uv, sigma, view);
  if (!camera) return { skipped: "its points do not decide a camera: they lie at one place or on one line" };
  return { names, uv, sigma, ...view, ...camera };
}

/**
 * Fit the part's `fit` sliders to named points on photos.
 *
 * `rmsPx` is the root mean square distance, in pixels, between the part's points and the
 * photo's, over the points used, at the solution before its values are snapped to the
 * sliders' steps. `stopped` is absent when the fit ran to its end; "timeout" and
 * "iterations" give the best so far, "no-photos" the values the fit starts from. Those are
 * kept in range and snapped like any other result, so one that is off its slider's step moves.
 *
 * @param part a PartDefinition with `fit`
 * @param {{ photos: Array<{ id?: string, width: number, height: number, points: Record<string, [number, number, number]> }>,
 *   params?: object, data?: (name: string) => object, deadline?: number, now?: () => number }} req
 *   At most FIT_MAX_PHOTOS photos. `points` are `[x, y, sigma]` in pixels from the top left.
 *   `params` are values for the keys the fit does not solve, over the part's defaults.
 *   `data(name)` gives what `k.data(name)` does.
 *   `deadline` is a time on `now`'s clock (default FIT_BUDGET_MS from now). The clock is read
 *   before each call of `fit.points` the solve makes, and the fit stops at the first reading
 *   past the deadline. One call is never interrupted. Outside the solve `points` is called
 *   twice at the start and, if the solve called it, once at the end, whatever the clock says.
 *   A field that is missing or null is its default; no `photos` is an empty list.
 * @returns `{ values, photos, rmsPx, iterations, stopped? }` or `{ error }`
 */
export function fitPhotos(part, req) {
  try {
    const { params, data } = req ?? {};
    const photos = req?.photos ?? [];
    const now = req?.now ?? Date.now;
    const deadline = req?.deadline ?? now() + FIT_BUDGET_MS;
    const read = readFit(part);
    if (!read.ok) return { error: read.problems.join("; ") };
    if (!Array.isArray(photos)) return { error: "photos must be a list" };
    if (photos.length > FIT_MAX_PHOTOS) return { error: `${photos.length} photos were given; a fit takes at most ${FIT_MAX_PHOTOS}` };
    return solve(part, read, photos, { params, data: dataReader(data), deadline, now });
  } catch (e) {
    return { error: firstLine(e) };
  }
}

function solve(part, { shared, perPhoto, bounds, points }, photos, { params, data, deadline, now }) {
  const base = { ...part.defaults, ...params };
  for (const [key, b] of Object.entries(bounds)) base[key] = b.rest;
  const valueOf = (key, u) => {
    const { min, max, rest } = bounds[key];
    return clamp(rest + u * (max - min), min, max);
  };
  /** The one call of `fit.points`: whatever it does wrong, at any pose the fit tries, ends the fit. */
  const pointsAt = (p) => {
    let out;
    try { out = points(p, data.read); } catch (e) { throw new Error(`fit.points threw: ${firstLine(e)}`, { cause: e }); }
    if (out == null || typeof out !== "object") throw new Error("fit.points must return an object of named [x, y, z] points");
    return out;
  };
  const checked = (at, name) => {
    if (!isPoint(at[name])) throw new Error(`fit.points gave no finite [x, y, z] for "${name}"`);
    return at[name];
  };

  const restPoints = () => {
    const at = pointsAt({ ...base });
    if (!Object.keys(at).length) throw new Error("fit.points returned no points"); // lint's words
    // Copies: `points` may hand out views of its data, which a later write would move too.
    return Object.fromEntries(Object.keys(at).map((name) => [name, Array.from(checked(at, name))]));
  };
  const rest = restPoints();
  // Every call shares one copy of the data, so a write in place would add up over the calls
  // into a wrong answer that looks like a fit. The arrays themselves are compared, since a write
  // may touch only what the rest pose does not show: an array scaled by a slider that rests at 0.
  const checkPure = () => {
    const again = restPoints();
    if (!data.untouched()) throw new Error("fit.points wrote into its data: it must not change the arrays data() gives it (copy them first)");
    const names = Object.keys(rest);
    if (names.length === Object.keys(again).length
      && names.every((name) => Object.hasOwn(again, name) && rest[name].every((v, k) => v === again[name][k]))) return;
    throw new Error("fit.points gave different points for the same values: it must depend on nothing but p and data");
  };
  checkPure();
  const read = photos.map((photo) => readPhoto(photo, rest));
  const seen = read.filter((s) => !s.skipped);
  const finish = (x, facts) => {
    const snapped = (keys, from) => {
      const values = snapValues(part, Object.fromEntries(keys.map((key, j) => [key, valueOf(key, x[from + j])])));
      for (const key of keys) values[key] = clamp(values[key], bounds[key].min, bounds[key].max) + 0; // no -0
      return values;
    };
    let i = 0;
    const out = {
      values: snapped(shared, 0),
      photos: read.map((s, at) => {
        const id = photos[at]?.id;
        if (s.skipped) return { id, skipped: s.skipped };
        const own = { id, values: snapped(perPhoto, left(i)), pointsUsed: s.names.length, rmsPx: facts.rms[i] };
        i++;
        return own;
      }),
      rmsPx: facts.rmsPx,
      iterations: facts.iterations,
      ...(facts.stopped === "converged" ? {} : { stopped: facts.stopped }),
    };
    // Finite photos can still overflow, when a miss is squared for one.
    const numbers = [out, ...out.photos.filter((s) => !s.skipped)].flatMap((s) => [s.rmsPx ?? 0, ...Object.values(s.values)]);
    if (!numbers.every(isNum)) throw new Error("the fit did not give finite numbers");
    return out;
  };

  // x: the shared sliders, then for each photo its own sliders and its camera.
  const ns = shared.length, np = perPhoto.length, each = np + CAMERA;
  const left = (i) => ns + i * each;
  const n = left(seen.length);
  if (!seen.length) return finish(new Float64Array(n), { rmsPx: null, iterations: 0, stopped: "no-photos" });

  const lo = new Float64Array(n).fill(-Infinity), hi = new Float64Array(n).fill(Infinity);
  const sliders = []; // the indices in x that are sliders
  const bound = (key, j) => {
    const { min, max, rest: r } = bounds[key];
    lo[j] = (min - r) / (max - min);
    hi[j] = (max - r) / (max - min);
    sliders.push(j);
  };
  shared.forEach(bound);
  seen.forEach((_, i) => perPhoto.forEach((key, j) => bound(key, left(i) + j)));
  const used = seen.reduce((s, q) => s + q.names.length, 0);
  const rows = 2 * used + sliders.length;

  let moved = false; // whether the solve has called `points`
  /**
   * Photo i's points on the part, flat, with the slider unknowns of x. At the start they are
   * the rest points, which are known already. Null, with no call, once the deadline has passed.
   */
  const partPoints = (x, i) => {
    const start = shared.every((_, j) => x[j] === 0) && perPhoto.every((_, j) => x[left(i) + j] === 0);
    if (start) return Float64Array.from(seen[i].names.flatMap((name) => rest[name]));
    if (now() >= deadline) return null;
    moved = true;
    const p = { ...base };
    shared.forEach((key, j) => { p[key] = valueOf(key, x[j]); });
    perPhoto.forEach((key, j) => { p[key] = valueOf(key, x[left(i) + j]); });
    const at = pointsAt(p);
    const out = new Float64Array(3 * seen[i].names.length);
    seen[i].names.forEach((name, k) => out.set(checked(at, name), 3 * k));
    return out;
  };
  /** Photo i under x: its camera, the points in the part's frame `X` and in the camera's `C`. Null when out of time. */
  const place = (x, i) => {
    const s = seen[i], q = left(i) + np;
    const turn = [x[q], x[q + 1], x[q + 2]];
    const R = product(rotation(turn), s.R);
    const t = s.t.map((v, k) => v + s.depth * x[q + 3 + k]);
    const X = partPoints(x, i);
    if (!X) return null;
    const C = new Float64Array(X.length);
    for (let k = 0; k < X.length; k += 3) {
      for (let j = 0; j < 3; j++) C[k + j] = R[j][0] * X[k] + R[j][1] * X[k + 1] + R[j][2] * X[k + 2] + t[j];
    }
    return { turn, R, t, X, C };
  };
  // Kept by the solver's own x: it asks for the Jacobian at an x it has the residuals of, and
  // its answer is one too, so neither calls `points` again for it. Null when out of time.
  const kept = new WeakMap();
  const placeAll = (x) => {
    if (!kept.has(x)) {
      const placed = [];
      for (let i = 0; i < seen.length; i++) {
        const at = place(x, i);
        if (!at) return null;
        placed.push(at);
      }
      kept.set(x, placed);
    }
    return kept.get(x);
  };

  /** How far each point of photo i lands from the photo's, flat pixels. NaN behind the camera. */
  const misses = (s, C) => {
    const out = new Float64Array(s.uv.length);
    for (let k = 0; k < s.names.length; k++) {
      const z = C[3 * k + 2] > 0 ? C[3 * k + 2] : NaN; // the solver backs off from a NaN
      out[2 * k] = (s.f * C[3 * k]) / z + s.cx - s.uv[2 * k];
      out[2 * k + 1] = (s.f * C[3 * k + 1]) / z + s.cy - s.uv[2 * k + 1];
    }
    return out;
  };
  // Two residuals a point, across and down. Huber's loss is on each by itself, on purpose: it
  // is how the settings above were measured. So it depends slightly on the image's axes: a
  // miss along a diagonal is held a little harder than the same miss along an edge.
  const residuals = (x) => {
    const placed = placeAll(x);
    if (!placed) return null;
    const r = new Float64Array(rows); // new every call: the solver keeps the last one
    let row = 0;
    placed.forEach(({ C }, i) => {
      misses(seen[i], C).forEach((v, k) => { r[row++] = v / seen[i].sigma[k >> 1]; });
    });
    for (const j of sliders) r[row++] = REST_ROW * x[j];
    return r;
  };
  const jacobian = (x) => {
    const placed = placeAll(x);
    if (!placed) return null;
    const J = new Float64Array(rows * n);
    let top = 0;
    for (const [i, { turn, R, t, X, C }] of placed.entries()) {
      const s = seen[i], q = left(i) + np;
      // A slider moves the points on the part: by differences, one call of `points` each.
      const moves = [];
      for (const col of [...shared.keys(), ...perPhoto.map((_, j) => left(i) + j)]) {
        const xp = Float64Array.from(x);
        xp[col] += x[col] + DIFF_STEP <= hi[col] ? DIFF_STEP : -DIFF_STEP;
        const d = xp[col] - x[col];
        const Xp = partPoints(xp, i);
        if (!Xp) return null;
        moves.push({ col, dX: Xp.map((v, k) => (v - X[k]) / d) });
      }
      const L = turnJacobian(turn);
      for (let k = 0; k < s.names.length; k++) {
        const c = [C[3 * k], C[3 * k + 1], C[3 * k + 2]];
        const arm = c.map((v, j) => v - t[j]); // the turned point, before the camera's move
        const g = s.f / c[2] / s.sigma[k];
        // d(u) and d(v) over the point in the camera's frame, in sigmas.
        [[g, 0, (-g * c[0]) / c[2]], [0, g, (-g * c[1]) / c[2]]].forEach((D, half) => {
          const row = (top + 2 * k + half) * n;
          const DR = [0, 1, 2].map((j) => D[0] * R[0][j] + D[1] * R[1][j] + D[2] * R[2][j]);
          for (const { col, dX } of moves) J[row + col] = DR[0] * dX[3 * k] + DR[1] * dX[3 * k + 1] + DR[2] * dX[3 * k + 2];
          const spin = cross(arm, D); // D . (w x arm) = w . (arm x D)
          for (let j = 0; j < 3; j++) {
            J[row + q + j] = spin[0] * L[0][j] + spin[1] * L[1][j] + spin[2] * L[2][j];
            J[row + q + 3 + j] = s.depth * D[j];
          }
        });
      }
      top += 2 * s.names.length;
    }
    sliders.forEach((col, k) => { J[(2 * used + k) * n + col] = REST_ROW; });
    return J;
  };

  const out = solveLM({ x0: new Float64Array(n), lo, hi, residuals, jacobian, robust: 2 * used, huber: FIT_HUBER, deadline, now });
  if (!Number.isFinite(out.cost)) throw new Error("the photos' points are too far out to fit");
  if (moved) checkPure(); // again: a write scaled by a slider that rests at 0 does nothing until the slider moves
  const squares = placeAll(out.x).map(({ C }, i) => misses(seen[i], C).reduce((s, v) => s + v * v, 0));
  return finish(out.x, {
    rms: squares.map((s, i) => Math.sqrt(s / seen[i].names.length)),
    rmsPx: Math.sqrt(squares.reduce((s, v) => s + v, 0) / used),
    iterations: out.iterations,
    stopped: out.stopped,
  });
}
