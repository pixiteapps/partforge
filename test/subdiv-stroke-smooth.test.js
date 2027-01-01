// A straight fold is the same all the way along, so no triangle of it should lean along its
// line. Where the quads are all cut the same way, across the fold, they do, in saw-teeth.
import { describe, expect, it } from "vitest";
import { subdivPlan } from "../src/framework/geometry/subdiv/surface.js";
import { applyRefined, refinePlan } from "../src/framework/geometry/subdiv/refine.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { meshStroked } from "../src/framework/geometry/subdiv/stroked.js";
import { wantEdgeFor } from "../src/framework/geometry/subdiv/stroke-place.js";
import { turnDiagonals } from "../src/framework/geometry/subdiv/stroke-diagonals.js";
import { at, box, place, sub } from "./helpers/place-strokes.js";

const LENGTH = 9, WIDTHS = Array.from({ length: 16 }, (_, i) => 2 + 0.4 * i);   // quads halve, so every size is met
const cages = { coarse: box([50, 30, 50], [2, 2, 2]), fine: box([50, 30, 50], [7, 3, 7]), stretched: box([50, 30, 50], [7, 3, 2]) };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// How far (degrees) a fold's triangles lean along its line, beyond the smooth body's own: the
// lean that one in twenty is over. `kind` and the rest are the stroke's own.
function lean(cage, tier, degrees, stroke, memo) {
  const a = (degrees * Math.PI) / 180, line = [Math.cos(a), 0, Math.sin(a)], middle = [0.37, 0, 1.3];
  const lowered = readStrokes({ detail: [{ from: "-y", path: [-1, -0.5, 0, 0.5, 1].map((t) => middle.map((x, c) => x + t * LENGTH * line[c])), ...stroke }] }, cage);
  const { positions, indices: I, level, stroked: { refined, weights } } = meshStroked(cage, tier, lowered, { memo });
  const smooth = applyRefined(subdivPlan(cage, level), refined, cage.points), inside = new Uint8Array(refined.vertexCount), leans = [];
  for (const v of weights.vertex) inside[v] = 1;
  const along = (P, t) => { const [p, q, r] = [0, 1, 2].map((c) => at(P, I[t + c])), n = cross(sub(q, p), sub(r, p)); return dot(n, line) / Math.hypot(...n); };
  for (let t = 0; t < I.length; t += 3) {
    const corners = [I[t], I[t + 1], I[t + 2]];
    if (!corners.some((v) => inside[v]) || corners.some((v) => Math.abs(dot(sub(at(smooth, v), middle), line)) > 0.7 * LENGTH)) continue;
    leans.push(Math.abs(Math.asin(along(positions, t) - along(smooth, t))) * (180 / Math.PI));
  }
  expect(leans.length).toBeGreaterThan(60);
  return leans.sort((x, y) => x - y)[Math.floor(0.95 * leans.length)];
}

describe("a fold at any width and slant", () => {
  // Depth over width, and the most it may lean: a gentle fold, and the steepest the guide allows but for one.
  // On faces 3.5 times as long as wide it leans more: neither diagonal runs along a slanted line.
  it.each([
    ["print", "coarse", { 0.1: 7, 0.25: 14 }], ["print", "fine", { 0.1: 7, 0.25: 14 }], ["print", "stretched", { 0.1: 11, 0.25: 23 }],
    ["preview", "coarse", { 0.1: 9, 0.25: 18 }], ["preview", "fine", { 0.1: 9, 0.25: 18 }], ["preview", "stretched", { 0.1: 11, 0.25: 23 }],
  ])("has no saw-teeth at %s on a %s cage", (tier, cage, most) => {
    const over = [];
    for (const width of WIDTHS) for (const degrees of [7, 20, 45, 72]) {
      const memo = new Map();
      for (const ratio of [0.1, 0.25]) {
        const got = lean(cages[cage], tier, degrees, { kind: "fold", width, depth: ratio * width, fade: 0 }, memo);
        if (got > most[ratio]) over.push(`${width.toFixed(1)} mm wide, ${ratio} deep, at ${degrees}°: ${got.toFixed(1)}°`);
      }
      expect(memo.size).toBe(1);   // one placement for both depths
    }
    expect(over).toEqual([]);
  }, 60_000);

  it("nor has a soft stroke", () => {
    for (const degrees of [20, 45, 72]) {
      expect(lean(cages.coarse, "print", degrees, { kind: "soft", width: 6, height: 1.2, fade: 0 })).toBeLessThan(8);
    }
  });
});

describe("the turned diagonals", () => {
  const ring = Array.from({ length: 16 }, (_, i) => [6 * Math.cos((i * Math.PI) / 8), 0, 6 * Math.sin((i * Math.PI) / 8)]);
  const detail = [{ kind: "fold", from: "-y", width: 4, depth: 0.6, path: [[-18, 0, -11], [16, 0, -9]] }, { kind: "panel", from: "-y", path: ring, height: 0.5, edge: 1.5 }];
  const sorted = (I, t) => Array.from(I.subarray(3 * t, 3 * t + 3)).sort((a, b) => a - b).join();

  it("turn quads only, keep the faces, and close the surface the same way up", () => {
    const { mesh, refined, lines, strokes, near } = place(cages.coarse, detail), plan = subdivPlan(cages.coarse, 3);
    const { quads, ...before } = refinePlan(plan, cages.coarse.points, wantEdgeFor(lines, strokes, "print"));
    expect(refined.triFace).toEqual(before.triFace);
    const edges = new Map(), P = mesh.positions;
    let turned = 0;
    for (let t = 0; t < quads.length; t++) {
      const now = mesh.indices.subarray(3 * t, 3 * t + 3), n = cross(sub(at(P, now[1]), at(P, now[0])), sub(at(P, now[2]), at(P, now[0])));
      const [p, q, r] = before.indices.subarray(3 * t, 3 * t + 3), was = cross(sub(at(P, q), at(P, p)), sub(at(P, r), at(P, p)));
      expect(dot(n, was)).toBeGreaterThan(0);
      if (sorted(mesh.indices, t) !== sorted(before.indices, t)) {
        turned++;
        expect(quads[t] || quads[t - 1]).toBe(1);
        expect([p, q, r, ...now].some((v) => near.off[v] < 1)).toBe(true);
      }
      for (let c = 0; c < 3; c++) edges.set(`${now[c]},${now[(c + 1) % 3]}`, (edges.get(`${now[c]},${now[(c + 1) % 3]}`) ?? 0) + 1);
    }
    expect(turned).toBeGreaterThan(200);
    for (const [edge, times] of edges) if (times !== 1 || !edges.has(edge.split(",").reverse().join())) throw new Error(`edge ${edge} is not closed`);
  });

  it("follow the fold where a wide soft stroke lies across it, and the wider of two folds", () => {
    const over = [[4, 0.6], [2, 1]].map(([width, depth]) => ({ kind: "fold", from: "-y", width, depth }));
    const across = { kind: "soft", from: "-y", width: 20, height: 1, path: [[0, 0, -14], [0, 0, 14]] };
    const long = { ...over[0], path: [[-14, 0, 0], [14, 0, 0]] }, narrow = { ...over[1], path: [[0, 0, -12], [0, 0, 12]] };
    for (const detail of [[long, across], [across, long], [long, narrow], [narrow, long]]) {
      const { near, mesh, of } = place(cages.coarse, detail), P = mesh.positions, reached = [...of(detail.indexOf(long)).keys()];
      expect(reached.length).toBeGreaterThan(100);
      for (const v of reached) if (Math.abs(P[3 * v]) < 10) expect(Math.abs(near.way[3 * v])).toBeGreaterThan(10 * Math.abs(near.way[3 * v + 2]));
    }
  });

  it("leave a quad alone whose other diagonal is outside it", () => {
    // Corner c is pushed in past the line from b to d, so only a-c lies inside.
    const mesh = { positions: Float64Array.of(0, 0, 0, 4, 0, 0, 1, 1, 0, 0, 4, 0), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
    const near = { off: new Float32Array(4), way: new Float32Array(12).map((_, i) => [1, -1, 0][i % 3]) };
    expect(turnDiagonals(mesh, Uint8Array.of(1, 0), near)).toEqual(mesh.indices);
    mesh.positions.set([4, 4], 6);   // and a square is turned to run along the line
    expect(turnDiagonals(mesh, Uint8Array.of(1, 0), near)).toEqual(Uint32Array.of(0, 1, 3, 1, 2, 3));
  });
});
