// The crossings of a run: how a cable gets from a clip on one piece to a clip on another that
// moves against it. A crossing in a path is plain data ({ crossing: kind, … }, made by the
// kind's helper), so a harness can be described as JSON; this file is the one place that turns
// a kind's name into its code. A kind has a file of its own, giving
//
//   check(def, fail)  the def with every field checked, plain fresh data
//   solve(def, ctx)   the cable's way across at this pose
import { failer, isObj, show } from "./check.js";
import { checkServiceLoop, solveServiceLoop } from "./service-loop.js";
import { checkThroughBore, solveThroughBore } from "./through-bore.js";
import { checkWrap, solveWrap } from "./hub-wrap.js";

const KINDS = {
  serviceLoop: { check: checkServiceLoop, solve: solveServiceLoop },
  throughBore: { check: checkThroughBore, solve: solveThroughBore },
  wrap: { check: checkWrap, solve: solveWrap },
};

/**
 * A crossing written into a path, checked; plain data. A path may hold one written by hand or
 * read back from JSON, so what the helper checked is checked again. `fail(field, msg)` throws,
 * `field` being relative to the crossing ("" for the crossing itself).
 */
export function checkCrossing(def, fail) {
  if (!Object.hasOwn(KINDS, def.crossing)) fail("", `unknown crossing ${show(def.crossing)}`);
  return KINDS[def.crossing].check(def, fail);
}

/**
 * Solve a checked crossing at this pose. `from` and `to` are `{ name, frame, at, dir }` in part
 * coordinates, `dir` a unit vector along the cable's travel (away from `from`, on past `to`)
 * and `frame` the name of the frame the point rides on. `resolve(frame)` gives a frame's
 * transform into the part (null for the part itself), or throws. `pieceOf(frame)` says which of
 * the two pieces a frame is on, 0 for `from`'s, 1 for `to`'s and null for neither (frame-tree.js).
 *
 * Returns `{ points, length, minBend, minBendAt, twist, kink?, limits, report }`: `points` start and
 * end exactly on the two clips, `minBend` is null when straight and `minBendAt` the arc length
 * to it. `kink` is the clip the cable meets worst, `{ at, angle }`, from a crossing
 * whose ends cannot turn to follow the dirs. `limits` holds every limit but the bend and the kink,
 * which the run judges over all its segments.
 */
export const solveCrossing = (def, ctx) => KINDS[def.crossing].solve(def, ctx);

/** The helper an author calls for a kind: its options checked, under the helper's own name. */
export const crossingHelper = (kind) => (opts) => {
  const fail = failer(kind);
  if (!isObj(opts)) fail("", `takes an object of options, got ${show(opts)}`);
  return KINDS[kind].check({ ...opts, crossing: kind }, fail);
};
