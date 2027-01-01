// What the subdiv stroke tests share: strokes placed on a cage's own shape, as a build does.
import { createCage } from "../../src/framework/geometry/subdiv/cage.js";
import { subdivPlan, applySubdivPlan } from "../../src/framework/geometry/subdiv/surface.js";
import { refinePlan, applyRefined } from "../../src/framework/geometry/subdiv/refine.js";
import { readStrokes } from "../../src/framework/geometry/subdiv/stroke-read.js";
import { layPaths, wantEdgeFor, strokeWeights } from "../../src/framework/geometry/subdiv/stroke-place.js";
import { turnDiagonals } from "../../src/framework/geometry/subdiv/stroke-diagonals.js";

export const at = (p, i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const len = (v) => Math.hypot(...v);
export const dist = (a, b) => len(sub(a, b));
export const pointsOf = (line) => Array.from({ length: line.length / 3 }, (_, i) => at(line, i));
export const box = (size, segs) => createCage({ box: { size, segs } }).snapshot();
export const read = (snapshot, detail) => readStrokes({ detail }, snapshot).strokes;

// Everything the next step does with the pieces. `built` is a pose of the same cage to carry them to.
export function place(snapshot, detail, { level = 3, tier = "print", maxTriangles, built = snapshot } = {}) {
  const strokes = read(snapshot, detail), plan = subdivPlan(snapshot, level);
  const { lines, skipped } = layPaths(applySubdivPlan(plan, snapshot.points), strokes);
  const { quads, ...refined } = refinePlan(plan, snapshot.points, wantEdgeFor(lines, strokes, tier), { maxTriangles });
  const mesh = { positions: applyRefined(plan, refined, snapshot.points), indices: refined.indices, triFace: refined.triFace };
  const { near, ...weights } = strokeWeights(mesh, lines, strokes);
  mesh.indices = refined.indices = turnDiagonals(mesh, quads, near);
  if (built !== snapshot) mesh.positions = applyRefined(plan, refined, built.points);
  const of = (s) => new Map(Array.from(weights.vertex.subarray(weights.start[s], weights.start[s + 1]),
    (v, i) => [v, { w: weights.w[weights.start[s] + i], rim: weights.rim[weights.start[s] + i] }]));
  return { strokes, lines, skipped, mesh, weights, near, of, refined };
}
