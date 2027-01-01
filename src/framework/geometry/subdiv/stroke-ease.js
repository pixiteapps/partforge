// Easing: strokes made weaker where they would make the surface pass through itself
// (docs/superpowers/specs/2026-12-30-surface-strokes-design.md, "Easing"). Where the
// smooth surface under them is sound, weak enough strokes are too. Pure: no kernel, no DOM.
import { hypot3 } from "../js-math.js";
import { crossingTriangles, meshTolerance, nudger, pairCrosses, thinTriangles } from "./self-intersect.js";
import { vertexNormals } from "./stroke-move.js";

const MOST_PASSES = 8;
// Around a crossing the strokes are lowered less and less, out to the full width of the
// widest one there, so that a fold goes down with its rims and not in part of itself. A
// distance and not a count of vertices, so preview and print come out alike. A wide soft
// shape counts as this wide (mm), or easing would go all round a finger.
const WIDEST = 8;
// Where a crossing has only just gone, a flap of skin is left, or two folds almost touch. So
// once nothing crosses, every place that crossed is lowered by this once more.
const LAST = 0.7;
// In a joint that closes, a fold's raised rim or the skin between two folds is pinched to a
// ridge, and lowering it a little leaves it standing. So where strokes were eased, skin with less
// than THIN (mm) of body under it is eased further, unless the smooth body is a sheet there. The
// share a vertex has left is taken to its fourth power, and again, in at most MOST_THIN looks:
// a milder step leaves the same places thin in the end, and takes more looks to get there.
//
// Such a ridge can run on past the skin that was eased. Following it would thin strokes that
// cross nothing, and stopping dead would leave a step. So the share still falls evenly from 1 at
// the edge of the eased skin, by at most STEEPEST in one reach: a thin place this holds up stays.
const THIN = 0.2, MOST_THIN = 8, STEEPEST = 1.98;
// A body thinner than this (mm) is a sheet, and what a stroke leaves of it is no ridge. Strokes that
// no longer come through a body leave at least 1 - LAST of it, so this is just over THIN / (1 - LAST):
// a thicker body keeps THIN by itself, and no sheet loses its strokes where a thinner one keeps them.
const SHEET = 0.7;
// A stroke that loses less than this share of its strength at every vertex is not called eased.
const NOTICED = 0.01;

/**
 * Finds how much of their move the vertices may make for nothing to cross that the strokes
 * moved. Each pass halves the strokes round a crossing; what 8 passes do not clear is put
 * back on the smooth surface. A pair of triangles that crosses in the smooth surface too is
 * the body's own: no stroke is weakened for it. That smooth surface is this mesh's, with its
 * diagonals turned to follow the strokes: turned ones can themselves make two facets cross
 * where the body is all but touching, and such a pair counts as the body's own too.
 * @param {(ease: Float32Array | null) => { positions: Float64Array, normals: Float64Array, indices: Uint32Array }} move
 *   the stroked mesh, given each vertex's share of its move
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh  the smooth mesh it is moved from
 * @param {object} weights  the strokes' weights (stroke-move.js)
 * @param {ArrayLike<number>} widths  each stroke's full width (mm)
 * @returns {{ ease: Float32Array | null, passes: number, removed: boolean, strokes: number[], own: boolean, moved: object }}
 *   `ease` is null when the strokes made nothing cross; `removed` says that strokes are gone somewhere;
 *   `strokes` are the numbers of the weakened ones; `own` says that a pair of the body's own
 *   was met; and `moved` is move(ease)
 */
export function easeStrokes(move, mesh, weights, widths) {
  const { positions: smooth, indices } = mesh, eps = meshTolerance(smooth, indices);
  // On a body made of round numbers a stroke can pass exactly through edges and corners, so
  // nudged triangles are looked at too. A pair that crosses only so is the body's own when the
  // smooth surface crosses there in the same way.
  const nudge = nudger(indices, eps);
  let own = false, still = null;
  const bodysOwn = (s, t, exact) => {
    if (pairCrosses(mesh, s, t, eps)) return own = true;
    if (exact) return false;
    still ??= nudge(smooth, vertexNormals(smooth, indices, new Float64Array(smooth.length)));
    return still.near(1, s, t) && still.near(-1, s, t) && (own = true);
  };
  const crossingIn = (moved, marked) => crossingTriangles(moved, marked, { eps, except: bodysOwn, nudged: nudge(moved.positions, moved.normals) });
  // Every pair with a triangle the strokes moved. The others are the smooth surface's own.
  let moved = move(null), crossing = crossingIn(moved, movedTriangles(indices, smooth, moved.positions));
  let ease = null, passes = 0, removals = 0, spread = null;
  const met = new Set();   // every triangle that has crossed
  // The thin places among some marked triangles that can still be lowered to `floor`. Both sides of
  // a ridge are eased skin.
  // `made` holds those already known not to be on a sheet.
  const thinAmong = (marked, floor, made) => {
    const can = (v) => ease[v] > floor[v] + NOTICED, canLower = (t) => can(indices[3 * t]) || can(indices[3 * t + 1]) || can(indices[3 * t + 2]);
    const found = thinTriangles(moved, marked, THIN, canLower), fresh = new Set(found.filter((t) => !made.has(t)));
    const bodys = fresh.size > 0 ? new Set(thinTriangles(mesh, marked, SHEET, (t) => fresh.has(t))) : fresh;
    for (const t of fresh) if (!bodys.has(t)) made.add(t);
    return found.filter((t) => made.has(t));
  };
  let done = crossing.length === 0;
  while (!done) {
    const clear = crossing.length === 0, before = moved.positions;
    for (const t of crossing) met.add(t);
    spread ??= spreader(mesh, reaches(weights, widths, smooth.length / 3));
    ease = ease ? ease.slice() : new Float32Array(smooth.length / 3).fill(1);
    // A removal that leaves a crossing is followed by a wider one, so there is an end: at
    // the latest every stroke is gone.
    if (clear) {
      const core = spread(met, 0), floor = floorOf(core, ease.length), made = new Set();
      lower(ease, core, LAST);
      moved = move(ease);   // LAST alone thickens some thin places enough
      let thin = thinAmong(trianglesOn(mesh, core), floor, made);
      for (let look = 1; thin.length > 0; look++) {
        const away = spread(thin, 0);
        deepen(ease, away, floor);
        spread.even(ease, core);
        moved = move(ease);
        thin = look < MOST_THIN ? thinAmong(trianglesOn(mesh, away), floor, made) : [];   // only what was lowered since
      }
    } else {
      if (passes < MOST_PASSES) { lower(ease, spread(crossing, 0), 0.5); passes++; }
      else lower(ease, spread(crossing, 2 ** removals++ - 1), 0);
      moved = move(ease);
    }
    // Only the triangles this pass moved, and those that crossed before it, are looked at
    // again. No other pair can cross: neither of its triangles has moved since it was last
    // looked at, and it did not cross then, or it is the body's own. So a pass that finds
    // nothing is the end, and a last look at the whole surface would find nothing either. (A
    // nudge does follow the normals of skin beside what moved, but by no more than its few tolerances.)
    const again = movedTriangles(indices, before, moved.positions), offSmooth = movedTriangles(indices, smooth, moved.positions, crossing);
    for (const t of crossing) again[t] |= offSmooth[t];
    crossing = crossingIn(moved, again);
    done = clear && crossing.length === 0;
  }
  return { ease, passes, removed: removals > 0, strokes: ease ? weakened(weights, ease) : [], own, moved };
}

/** The triangles with a corner that is not where it was, as marks; of `only`, when given. */
export function movedTriangles(I, before, after, only = null) {
  const marks = new Uint8Array(I.length / 3), n = only ? only.length : marks.length;
  const same = (v) => before[3 * v] === after[3 * v] && before[3 * v + 1] === after[3 * v + 1] && before[3 * v + 2] === after[3 * v + 2];
  for (let i = 0; i < n; i++) {
    const t = only ? only[i] : i;
    marks[t] = same(I[3 * t]) && same(I[3 * t + 1]) && same(I[3 * t + 2]) ? 0 : 1;
  }
  return marks;
}

// How far (mm) easing goes from a crossing at each vertex: by the widest stroke there.
function reaches({ count, start, vertex }, widths, V) {
  const reach = new Float32Array(V);
  for (let s = 0; s < count; s++) {
    const own = Math.min(widths[s], WIDEST);
    for (let i = start[s]; i < start[s + 1]; i++) if (own > reach[vertex[i]]) reach[vertex[i]] = own;
  }
  return reach;
}

// How far each vertex is from the nearest of some triangles, in reaches of the corner it is
// nearest to, less `whole`: a map of the vertices nearer than 1. The way there is found over
// the mesh's edges and measured straight, so that it changes smoothly whatever the triangles are.
function spreader({ positions: P, indices: I }, reach) {
  const V = reach.length, first = new Uint32Array(V + 1), next = new Uint32Array(I.length);
  for (let i = 0; i < I.length; i++) first[I[i] + 1]++;
  for (let v = 0; v < V; v++) first[v + 1] += first[v];
  const fill = first.slice();
  for (let i = 0; i < I.length; i++) next[fill[I[i]]++] = I[i % 3 === 2 ? i - 2 : i + 1];
  const spread = (triangles, whole) => {
    const from = new Map(), away = new Map(), queue = [];
    for (const t of triangles) for (let c = 0; c < 3; c++) {
      const v = I[3 * t + c];
      if (reach[v] > 0 && !away.has(v)) { away.set(v, 0); from.set(v, v); queue.push(v); }
    }
    for (let at = 0; at < queue.length; at++) {
      const v = queue[at], s = from.get(v);
      for (let k = first[v]; k < first[v + 1]; k++) {
        const w = next[k], d = hypot3(P[3 * w] - P[3 * s], P[3 * w + 1] - P[3 * s + 1], P[3 * w + 2] - P[3 * s + 2]) / reach[s];
        if (d >= whole + 1 || d >= (away.get(w) ?? Infinity)) continue;
        away.set(w, d); from.set(w, s); queue.push(w);
      }
    }
    away.forEach((d, v) => away.set(v, Math.max(0, d - whole)));
    return away;
  };
  // Lowers `ease` among `within` until it changes evenly enough along every edge. Where
  // no stroke reaches it does nothing, but is lowered all the same, as by the narrowest.
  const least = reach.reduce((x, r) => (r > 0 && r < x ? r : x), Infinity);
  spread.even = (ease, within) => {
    const queue = [...within.keys()];
    for (let at = 0; at < queue.length; at++) {
      const v = queue[at];
      for (let k = first[v]; k < first[v + 1]; k++) {
        const w = next[k];
        if (ease[w] <= ease[v] || !within.has(w)) continue;
        const d = hypot3(P[3 * w] - P[3 * v], P[3 * w + 1] - P[3 * v + 1], P[3 * w + 2] - P[3 * v + 2]);
        const top = ease[v] + (STEEPEST * d) / (Math.max(reach[v], reach[w]) || least);
        if (ease[w] > top + 1e-6) { ease[w] = top; queue.push(w); }
      }
    }
  };
  return spread;
}

// Multiplies `ease` by `to` where `away` is 0, and by less and less of a change up to 1.
function lower(ease, away, to) {
  away.forEach((u, v) => { ease[v] *= to + (1 - to) * u * u * (3 - 2 * u); });
}

// The least share each vertex is left, from how far it is from what crossed: what the edge of the
// eased skin holds up. Past that edge nothing is lowered.
function floorOf(core, V) {
  const floor = new Float32Array(V).fill(1);
  core.forEach((u, v) => { floor[v] = Math.max(0, 1 - STEEPEST * (1 - u)); });
  return floor;
}

// Takes `ease` to its fourth power where `away` is 0, and less and less of that up to 1, but not to below its floor.
function deepen(ease, away, floor) {
  away.forEach((u, v) => { ease[v] = Math.min(ease[v], Math.max(floor[v], ease[v] * (1 - (1 - ease[v] ** 3) * (1 - u * u * (3 - 2 * u))))); });
}

// The triangles with a corner in `away`, as marks.
function trianglesOn({ positions: P, indices: I }, away) {
  const marks = new Uint8Array(I.length / 3), on = new Uint8Array(P.length / 3);
  for (const v of away.keys()) on[v] = 1;
  for (let i = 0; i < I.length; i += 3) if (on[I[i]] | on[I[i + 1]] | on[I[i + 2]]) marks[i / 3] = 1;
  return marks;
}

function weakened({ count, start, vertex, w, rim }, ease) {
  const strokes = [];
  for (let s = 0; s < count; s++) {
    for (let i = start[s]; i < start[s + 1]; i++) {
      if ((1 - ease[vertex[i]]) * Math.max(w[i], rim[i]) > NOTICED) { strokes.push(s); break; }
    }
  }
  return strokes;
}
