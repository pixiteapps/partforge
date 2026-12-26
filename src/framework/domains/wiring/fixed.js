// The part of a cable run that stays on one piece: straight legs between its clips, with an
// arc at each corner. Pure maths on points, in whatever coordinates they are given.
import { SpecError } from "../../geometry/errors.js";

const ARC_STEP = Math.PI / 18; // 10°, the coarsest an arc is sampled
const STRAIGHT = 1e-4; // rad: a turn this small is a rounded coordinate, not a corner
const SAME = 1e-9; // mm: two points this close are one

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a, u, s) => [a[0] + s * u[0], a[1] + s * u[1], a[2] + s * u[2]];
const size = (v) => Math.hypot(v[0], v[1], v[2]);

/** The angle between two unit vectors, radians; exact near 0 and π, where acos is not. */
export function angleBetween(u, v) {
  const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return Math.atan2(size(x), dot(u, v));
}

/** The straight legs of a path: `[{ u, length }]`, `u` the unit direction of travel. No two neighbours may coincide. */
export function legsOf(points) {
  return points.slice(1).map((q, i) => {
    const v = sub(q, points[i]), length = size(v);
    return { u: [v[0] / length, v[1] / length, v[2] / length], length };
  });
}

const refuse = (i, needs, has) => { throw new SpecError(`filletPolyline: the bend at point ${i} needs ${needs} mm of straight on each side, and has ${has}`); };

/**
 * A path of straight legs with an arc of `radius` at each corner, sampled every 10° or finer.
 * `length` is the true length (arcs, not chords); `minRadius` is null when no corner bends.
 * The first and last points are kept exactly. A corner without room for its arc calls
 * `tight(index, needs, has)`, which throws: `needs` and `has` are mm of straight on each
 * side (`needs` is Infinity where the path doubles back). Corners that share a leg share its
 * length, so there `has` is what the neighbour's arc leaves.
 */
export function filletPolyline(points, radius, tight = refuse) {
  const legs = legsOf(points);
  const last = points.length - 1;
  // how much of the leg on each side a corner's arc takes, r · tan(turn / 2)
  const turns = points.map((_, i) => (i === 0 || i === last ? 0 : angleBetween(legs[i - 1].u, legs[i].u)));
  const takes = turns.map((t) => (t < STRAIGHT ? 0 : t > Math.PI - STRAIGHT ? Infinity : radius * Math.tan(t / 2)));
  // Every corner against its own whole legs first, and only then against its neighbours: a
  // corner that could never fit takes all of a shared leg, and would have its neighbour blamed.
  for (const shared of [false, true]) {
    for (let i = 1; i < last; i++) {
      if (!takes[i]) continue;
      const has = Math.min(legs[i - 1].length - (shared ? takes[i - 1] : 0), legs[i].length - (shared ? takes[i + 1] : 0));
      if (takes[i] > has + SAME) tight(i, takes[i], Math.max(0, has));
    }
  }

  const out = [points[0].slice()];
  const push = (q) => { if (size(sub(q, out[out.length - 1])) > SAME) out.push(q); };
  let length = legs.reduce((s, l) => s + l.length, 0), bends = false;
  for (let i = 1; i < last; i++) {
    const t = turns[i], take = takes[i];
    if (!take) { push(points[i].slice()); continue; }
    bends = true;
    length += radius * t - 2 * take;
    const { u } = legs[i - 1], v = legs[i].u;
    const start = along(points[i], u, -take);
    const inward = along([0, 0, 0], along(v, u, -Math.cos(t)), 1 / Math.sin(t)); // unit, across the first leg toward the arc's centre
    const n = Math.max(1, Math.ceil(t / ARC_STEP - 1e-9));
    for (let k = 0; k <= n; k++) {
      const a = (t * k) / n;
      push(along(along(start, u, radius * Math.sin(a)), inward, radius * (1 - Math.cos(a))));
    }
  }
  // an arc that uses up the last leg already ends there: put the exact point in its place
  if (out.length > 1 && size(sub(points[last], out[out.length - 1])) <= SAME) out.pop();
  out.push(points[last].slice());
  return { points: out, length, minRadius: bends ? radius : null };
}
