import { describe, expect, it } from "vitest";
import { moveStrokes, vertexNormals } from "../src/framework/geometry/subdiv/stroke-move.js";

const SOFT = 0, FOLD = 1, PANEL = 2;
const N = 7;   // points a side
const id = (x, y) => y * N + x;
// A flat grid at `z`, 1 mm apart, facing +z.
const grid = (z = 0) => {
  const positions = new Float64Array(3 * N * N), triangles = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) positions.set([x, y, z], 3 * id(x, y));
  for (let y = 0; y + 1 < N; y++) for (let x = 0; x + 1 < N; x++) {
    triangles.push(id(x, y), id(x + 1, y), id(x + 1, y + 1), id(x, y), id(x + 1, y + 1), id(x, y + 1));
  }
  return { positions, indices: Uint32Array.from(triangles) };
};
// Weights from [kind, [[vertex, w, rim], ...]] a stroke.
const weigh = (...strokes) => {
  const entries = strokes.flatMap(([, list]) => list);
  const start = [0];
  for (const [, list] of strokes) start.push(start.at(-1) + list.length);
  return {
    count: strokes.length,
    start: Uint32Array.from(start),
    kind: Uint8Array.from(strokes, ([kind]) => kind),
    vertex: Uint32Array.from(entries, ([v]) => v),
    w: Float32Array.from(entries, ([, w]) => w),
    rim: Float32Array.from(entries, ([, , rim = 0]) => rim),
  };
};
const move = ({ positions, indices }, weights, amounts, ease = null, scratch) =>
  moveStrokes(positions, indices, weights, amounts, ease, scratch);
const height = ({ positions }, x, y) => positions[3 * id(x, y) + 2];
const at = (a, v) => Array.from(a.slice(3 * v, 3 * v + 3));

describe("moveStrokes", () => {
  it("raises a soft stroke by its height and leaves the rest alone", () => {
    const g = grid();
    const out = move(g, weigh([SOFT, [[id(3, 3), 1], [id(2, 3), 0.5]]]), [2]);
    expect(at(out.positions, id(3, 3))).toEqual([3, 3, 2]);
    expect(at(out.positions, id(2, 3))).toEqual([2, 3, 1]);
    expect(at(out.positions, id(5, 5))).toEqual([5, 5, 0]);
    expect(at(g.positions, id(3, 3))).toEqual([3, 3, 0]);
  });

  it("adds soft strokes up, hollows included", () => {
    const list = [[id(3, 3), 1]];
    expect(height(move(grid(), weigh([SOFT, list], [SOFT, list], [SOFT, list]), [2, 1.5, -1]), 3, 3)).toBe(2.5);
  });

  it("cuts a fold and raises the rim beside it", () => {
    const out = move(grid(), weigh([FOLD, [[id(3, 3), 1, 0], [id(2, 3), 0.25, 0.5], [id(4, 3), 0, 0.25]]]), [0.5]);
    expect(height(out, 3, 3)).toBe(-0.5);
    expect(height(out, 2, 3)).toBe(0.125);
    expect(height(out, 4, 3)).toBe(0.125);
  });

  it("takes the deeper of two crossing folds and the higher rim, never the sum", () => {
    const list = [[id(3, 3), 1, 0], [id(1, 1), 0, 0.5]];
    for (const amounts of [[1, 0.5], [0.5, 1]]) {
      const out = move(grid(), weigh([FOLD, list], [FOLD, list]), amounts);
      expect(height(out, 3, 3)).toBe(-1);
      expect(height(out, 1, 1)).toBe(0.5);
    }
  });

  it("gives the panel's height inside a panel a fold runs through", () => {
    const fold = [[id(2, 3), 1, 0], [id(3, 3), 1, 0], [id(4, 3), 1, 0]];
    const panel = [[id(3, 3), 1], [id(4, 3), 0.25]];
    for (const order of [[0, 1], [1, 0]]) {
      const strokes = [[FOLD, fold], [PANEL, panel]], amounts = [1, 0.5];
      const out = move(grid(), weigh(...order.map((i) => strokes[i])), order.map((i) => amounts[i]));
      expect(height(out, 3, 3)).toBe(0.5);
      expect(height(out, 4, 3)).toBe(0.75 * -1 + 0.25 * 0.5);
      expect(height(out, 2, 3)).toBe(-1);
    }
  });

  it("takes the height of the panel with the largest weight, sunken or raised", () => {
    const out = move(grid(), weigh([PANEL, [[id(3, 3), 0.25]]], [PANEL, [[id(3, 3), 1]]], [PANEL, [[id(3, 3), 0.5]]]), [5, -0.5, 9]);
    expect(height(out, 3, 3)).toBe(-0.5);
  });

  it("gives a vertex two panels hold equally to the one listed first", () => {
    const both = (first, second) => move(grid(), weigh([PANEL, [[id(3, 3), 1]]], [PANEL, [[id(3, 3), 1]]]), [first, second]);
    expect(height(both(2, 5), 3, 3)).toBe(2);
    expect(height(both(5, 2), 3, 3)).toBe(5);
  });

  it("moves folds along the normals the soft strokes leave", () => {
    const g = grid();
    const soft = [SOFT, [[id(3, 3), 1], [id(3, 2), 1], [id(3, 4), 1]]];
    const v = id(2, 3);   // on the ridge's flank
    const ridge = move(g, weigh(soft), [1]);
    const n1 = at(vertexNormals(ridge.positions, g.indices, new Float64Array(g.positions.length)), v);
    expect(Math.abs(n1[0])).toBeGreaterThan(0.1);
    const both = move(g, weigh(soft, [FOLD, [[v, 1, 0]]]), [1, 0.5]);
    const from = at(ridge.positions, v);
    at(both.positions, v).forEach((x, c) => expect(x).toBeCloseTo(from[c] - 0.5 * n1[c], 12));
  });

  it("returns the moved mesh's own unit normals", () => {
    const g = grid();
    const strokes = [[SOFT, [[id(3, 3), 1], [id(3, 2), 0.5]]], [FOLD, [[id(1, 3), 1, 0], [id(2, 3), 0, 0.5]]], [PANEL, [[id(5, 5), 1]]]];
    const cases = [[0, 1, 2], [0], [1], [2], []];
    for (const which of cases) {
      const out = move(g, weigh(...which.map((i) => strokes[i])), which.map(() => 0.8));
      expect(out.normals).toEqual(vertexNormals(out.positions, g.indices, new Float64Array(g.positions.length)));
    }
  });

  it("leaves a vertex eased to 0 still, and halves both moves of one eased to 0.5", () => {
    const g = grid(), v = id(3, 3), u = id(1, 1);
    const weights = weigh([SOFT, [[v, 1], [u, 1]]], [FOLD, [[v, 1, 0], [u, 1, 0]]], [PANEL, [[id(5, 5), 1]]]);
    const ease = new Float32Array(N * N).fill(1);
    ease[v] = 0; ease[id(5, 5)] = 0.5;
    const out = move(g, weights, [1, 0.5, 2], ease);
    expect(at(out.positions, v)).toEqual([3, 3, 0]);
    expect(height(out, 5, 5)).toBe(1);
    expect(height(out, 1, 1)).toBe(0.5);
  });

  it("returns the input positions exactly when every amount is 0", () => {
    const g = grid(0.1);
    g.positions[0] = -0;
    const all = Array.from({ length: N * N }, (_, v) => [v, 0.7, 0.3]);
    const out = move(g, weigh([SOFT, all], [FOLD, all], [PANEL, all]), [0, 0, 0], new Float32Array(N * N).fill(0.3));
    expect(out.positions).toEqual(g.positions);
    expect(out.positions).not.toBe(g.positions);
  });

  it("gives the same bits with a scratch, and a later call leaves an earlier result alone", () => {
    const g = grid(), scratch = {};
    const weights = weigh([SOFT, [[id(3, 3), 1], [id(2, 3), 0.6]]], [FOLD, [[id(2, 3), 1, 0], [id(1, 3), 0, 0.4]]], [PANEL, [[id(4, 4), 0.9]]]);
    const first = move(g, weights, [1, 0.5, 0.3], null, scratch);
    const kept = { positions: first.positions.slice(), normals: first.normals.slice() };
    move(g, weights, [-2, 0.1, 1], null, scratch);
    expect(first).toEqual(kept);
    expect(move(g, weights, [1, 0.5, 0.3], null, scratch)).toEqual(kept);
    const small = { positions: g.positions.slice(0, 12), indices: Uint32Array.of(0, 1, 2, 1, 3, 2) };
    const one = weigh([SOFT, [[1, 1]]]);
    expect(move(small, one, [1], null, scratch)).toEqual(move(small, one, [1]));
  });
});
