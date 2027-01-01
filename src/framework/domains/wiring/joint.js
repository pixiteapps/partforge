// What the crossings that sit at a joint share: how the joint is given, how what is written in
// its frame gets into the part, and how work over its whole travel is remembered.
import { num, show } from "./check.js";

/** The joint a crossing serves, `{ angle, range }` in degrees: where it stands now, and its whole travel. */
export function travel(fail, { angle, range }) {
  const now = num(fail, "angle", angle) + 0;
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || !(range[0] < range[1])) {
    fail("range", `must be [least, most] of the joint's angle, degrees, least first, got ${show(range)}`);
  }
  return { angle: now, range: [range[0] + 0, range[1] + 0] };
}

const OUTSIDE = 1e-6; // degrees: past an end of the range by this is rounding

/**
 * The limit every crossing adds: how far past its `range` the joint stands, degrees, against
 * none at all. A crossing is sized, and a loop's flip looked for, over the range alone. Past it
 * the cable may be drawn well enough and still do what nobody looked for, so the pose fails.
 */
export function rangeLimit({ angle, range: [lo, hi] }) {
  const past = Math.max(lo - angle, angle - hi), ok = !(past > OUTSIDE);
  return { what: "range", value: ok ? 0 : Math.round(past * 1e6) / 1e6, limit: 0, unit: "°", ok };
}

/** `{ frame }` when the joint is given in a frame of its own, `{}` when in part coordinates. */
export function jointFrame(fail, { frame }) {
  if (frame == null) return {};
  if (typeof frame !== "string") fail("frame", `must be a frame's name, got ${show(frame)}`);
  return { frame };
}

/** `place(f, v)`: a vector in the frame `M`, taken into the part by `f` (xformPoint or xformDir). `M` is null for the part itself. */
export const placer = (M) => (f, v) => { if (!M) return v; const o = [0, 0, 0]; f(o, M, v[0], v[1], v[2]); return o; };

const CACHE = 64;

/**
 * `compute`, remembering its last results. It takes a list of numbers, already rounded, and may
 * read nothing else: the list is the key. So a pose gives the same bits whether or not another
 * was solved before it.
 */
export function remembered(compute) {
  const cache = new Map();
  return (layout) => {
    const key = layout.join(" ");
    let result = cache.get(key);
    if (!result) {
      result = compute(layout);
      if (cache.size >= CACHE) cache.delete(cache.keys().next().value);
      cache.set(key, result);
    }
    return result;
  };
}
