// Where a stroke's reach meets something awkward: a thin rim, itself, or hundreds of others.
import { describe, expect, it } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { subdivPlan, applySubdivPlan } from "../src/framework/geometry/subdiv/surface.js";
import { refinePlan } from "../src/framework/geometry/subdiv/refine.js";
import { layPaths, wantEdgeFor } from "../src/framework/geometry/subdiv/stroke-place.js";
import { cageHand } from "../src/parts/cage-hand.js";
import { cpuMs } from "./helpers/cpu-pace.js";
import { at, box, dist, place, read } from "./helpers/place-strokes.js";
import { quadSphere } from "./helpers/quad-sphere.js";

const ball = quadSphere(6, 20);
const plate = (thick) => box([40, thick, 40], [[8, 8, 8, 8, 8], 1, 5]);   // its rim is at about z = 19.7

// The steepest weight along any of the mesh's edges, as a multiple of the steepest slope of
// a soft stroke's own profile, 1.54 over half its width.
function steepest({ mesh, of }, width, s = 0) {
  const weights = of(s), { positions: P, indices: I } = mesh, w = (v) => weights.get(v)?.w ?? 0;
  let most = 0;
  for (let i = 0; i < I.length; i++) {
    const a = I[i], b = I[i % 3 === 2 ? i - 2 : i + 1];
    most = Math.max(most, Math.abs(w(a) - w(b)) / dist(at(P, a), at(P, b)));
  }
  return (most * width) / 2 / 1.54;
}

describe("a panel near a thin rim", () => {
  // With a point in the middle of each long side, so that the curve keeps close to it.
  const rect = (top) => [[-8, 0, 6], [0, 0, 6], [8, 0, 6], [8, 0, 12], [8, 0, top], [0, 0, top], [-8, 0, top], [-8, 0, 12]];
  const panel = (top, edge) => ({ kind: "panel", from: "+y", path: rect(top), height: 1, ...(edge ? { edge } : {}) });

  it.each([
    [1, 17.5, 1, undefined], [1, 18.5, 1, undefined], [2, 18, 2, undefined], [2, 18.5, 4, undefined],
    [1, 17.5, undefined, 8000], [1, 18.5, undefined, 8000], [1, 17.5, 3, 8000], [2, 18.5, 1, 3000],
  ])("on a plate %d mm thick fills its own side only: top at %d, edge %s, at most %s triangles", (thick, top, edge, maxTriangles) => {
    const { mesh, of, skipped } = place(plate(thick), [panel(top, edge)], { tier: "preview", maxTriangles }), weights = of(0);
    expect(skipped).toEqual([]);
    let middle = 0;
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const [x, y, z] = at(mesh.positions, v), w = weights.get(v)?.w ?? 0;
      if (y < -0.1 * thick) expect(w, `behind, at ${[x, y, z]}`).toBeLessThan(0.5);
      if (y < -0.1 * thick && z < top - 2) expect(w, `behind, at ${[x, y, z]}`).toBe(0);
      if (y > 0.1 * thick && Math.abs(x) < 4 && z > 10 && z < 13) { middle++; expect(w).toBe(1); }
    }
    expect(middle).toBeGreaterThan(5);
  });

  it("is found on a mesh so coarse that its triangles go round the rim", () => {
    const path = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([a, b]) => [4 + 4.8 * a, 0, 10 + 6.8 * b]);
    for (const thick of [1, 2]) expect(place(box([40, thick, 40], [2, 1, 2]), [{ kind: "panel", from: "+y", path, height: 1, edge: 3 }], { level: 1, tier: "preview" }).skipped).toEqual([]);
  });

  it("may go over the rim itself", () => {
    const path = [[-8, 1, 14], [8, 1, 14], [8, 1, 18], [8, 0, 20], [8, -1, 18], [8, -1, 14], [-8, -1, 14], [-8, -1, 18], [-8, 0, 20], [-8, 1, 18]];
    const { mesh, of, skipped } = place(plate(2), [{ kind: "panel", path, height: 1, edge: 0.5 }]), weights = of(0);
    expect(skipped).toEqual([]);
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const [x, , z] = at(mesh.positions, v), w = weights.get(v)?.w ?? 0;
      if (Math.abs(x) < 7 && z > 15) expect(w).toBe(1);
      if (z < 11) expect(w).toBe(0);
    }
  });
});

describe("a panel crossed by folds much narrower than its edge", () => {
  it("is still whole, though the mesh there is finer than its line's own steps", () => {
    const folds = Array.from({ length: 7 }, (_, i) => ({ kind: "fold", from: "+z", path: [[-9, -4.6 + i * 1.5, 0], [9, -4 + i * 1.5, 0]], width: 0.4, depth: 0.05 }));
    const { mesh, of, weights } = place(ball, [{ kind: "panel", from: "+z", path: [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]], height: 1, edge: 2 }, ...folds], { tier: "preview" });
    expect(weights.skipped).toEqual([]);
    const inside = of(0);
    let wrong = 0;
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const [x, y, z] = at(mesh.positions, v), w = inside.get(v)?.w ?? 0, off = Math.max(Math.abs(x), Math.abs(y));
      if (z > 0 && off < 3 ? w !== 1 : (z < 0 || off > 8) && w !== 0) wrong++;
    }
    expect(wrong).toBe(0);
  });
});

describe("a panel whose outline meets itself", () => {
  const panel = (path) => ({ kind: "panel", from: "+z", path, height: 1 });
  const CROSSES = "its outline crosses itself";

  it.each([
    ["a small figure of eight", [[-6, -4, 0], [6, 4, 0], [6, -4, 0], [-6, 5, 0]]],
    ["a large one", [[-9, -7, 0], [9, 7, 0], [9, -7, 0], [-9, 8, 0]]],
    ["one with a lobe a quarter of the other", [[-6, -6, 0], [4, 3, 0], [4, -3, 0], [-6, 6, 0]]],
  ])("skips %s", (_, path) => {
    const { skipped, weights } = place(ball, [panel(path)]);
    expect(skipped).toEqual([{ name: "detail[0]", reason: CROSSES }]);
    expect(weights.vertex.length).toBe(0);
  });

  it.each([
    ["ends that overlap a little", [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0], [-5, -6, 0], [-4, -5.5, 0]], 5],
    ["a loop at a corner", [[-5, -5, 0], [5.6, -5, 0], [5, -5.6, 0], [5, 5, 0], [-5, 5, 0]], 5],
    ["a path that goes round twice", Array.from({ length: 24 }, (_, i) => [6 * Math.cos((i * Math.PI) / 6 + 0.01 * i), 6 * Math.sin((i * Math.PI) / 6 + 0.01 * i), 0]), 6],
    ["a path that goes round twice on the same points", Array.from({ length: 24 }, (_, i) => [6 * Math.cos((i * Math.PI) / 6), 6 * Math.sin((i * Math.PI) / 6), 0]), 6],
  ])("keeps %s, and fills the middle alone", (_, path, half) => {
    const { mesh, of, skipped } = place(ball, [panel(path)]), weights = of(0);
    expect(skipped).toEqual([]);
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const [x, y, z] = at(mesh.positions, v), w = weights.get(v)?.w ?? 0, r = Math.hypot(x, y);
      if (z > 0 && r < half - 1.5) expect(w).toBe(1);
      if (z < 0 || r > half * Math.SQRT2 + 2) expect(w).toBe(0);
    }
  });
});

describe("a stroke that meets itself", () => {
  const path = [[-0.6, 0, 0], [8, 0, 0], [11, 5, 0], [5, 10, 0], [0, 5, 0], [0, 0, 0], [0, -14, 0]];

  it.each(["fold", "soft"])("a %s keeps its full depth where its own tapered start crosses it", (kind) => {
    const { mesh, of } = place(ball, [{ kind, [kind === "fold" ? "depth" : "height"]: 1, from: "+z", path, width: 3, fade: 0.2 }]), weights = of(0);
    // Along the later leg, x = 0, no vertex has less than that leg alone gives it.
    let looked = 0;
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const [x, y, z] = at(mesh.positions, v), t = Math.abs(x) / 1.5;
      if (z < 0 || t > 0.8 || y < -2 || y > 1) continue;   // higher up, the curve bends into it
      looked++;
      expect(weights.get(v)?.w ?? 0, `at ${[x, y, z]}`).toBeGreaterThan((1 - t * t) ** (kind === "fold" ? 5 : 2) - 0.12);
    }
    expect(looked).toBeGreaterThan(30);
    if (kind === "soft") expect(steepest({ mesh, of }, 3)).toBeLessThan(1.5);
  });

  it("a hairpin and a ring with overlapping ends have no step", () => {
    const ring = Array.from({ length: 14 }, (_, i) => [7 * Math.cos((i * Math.PI) / 6), 7 * Math.sin((i * Math.PI) / 6), 0]);
    for (const path of [[[-8, 0, 0], [8, 0, 0], [8, 3, 0], [0, 3, 0]], ring]) for (const wobble of [0, 1]) {
      const run = place(ball, [{ kind: "soft", from: "+z", path, width: 8, height: 1, fade: 0.2, wobble }]);
      expect(steepest(run, 8), `${path.length} points, wobble ${wobble}`).toBeLessThan(2);
    }
  });
});

describe("a wide soft stroke beside a thin rim", () => {
  it.each([[8, 16], [16, 16], [24, 18.5], [32, 16], [32, 10]])("%d wide at z = %d, fades with the way on foot, with no step", (width, z) => {
    for (const tier of ["preview", "print"]) for (const level of [3, 5]) {
      const run = place(plate(2), [{ kind: "soft", from: "+y", path: [[-6, 0, z], [6, 0, z]], width, height: 1, fade: 0 }], { tier, level }), { mesh, of } = run;
      expect(steepest(run, width), `${tier}, level ${level}`).toBeLessThan(2.4);
      // The plate's section at x = 0, from the line up over the rounded rim and down the back.
      const section = [];
      for (let v = 0; v < mesh.positions.length / 3; v++) if (Math.abs(mesh.positions[3 * v]) < 1e-6) section.push([v, at(mesh.positions, v)]);
      const up = section.filter(([, p]) => p[1] > 1e-6 && p[2] >= z).sort((a, b) => a[1][2] - b[1][2]), down = section.filter(([, p]) => p[1] < -1e-6).sort((a, b) => b[1][2] - a[1][2]);
      const rim = section.filter(([, p]) => Math.abs(p[1]) <= 1e-6 && p[2] > 0), weights = of(0);
      expect(Math.min(up.length, down.length, rim.length)).toBeGreaterThan(0);
      let foot = up[0][1][2] - z, last = up[0][1];
      for (const [v, p] of [...up, ...rim, ...down]) {
        foot += dist(p, last); last = p;
        // The straight distance counts until the way on foot is 1.6 times as long.
        if (foot > 1.6 * (width / 2)) expect(weights.get(v)?.w ?? 0, `at ${p}`).toBe(0);
      }
    }
  });
});

describe("the mesh hundreds of strokes ask for", () => {
  it("is what the nearest of them asks for, crowded or not", () => {
    const strokes = [], lines = [];
    for (let s = 0; s < 120; s++) {
      const width = 0.5 + (s % 5), o = s < 60 ? 0.05 * s : 3 * (s - 60);   // sixty in a heap, sixty apart
      strokes.push({ kind: ["fold", "soft", "panel"][s % 3], width, edge: width });
      lines.push(Float64Array.from({ length: 60 }, (_, i) => [i / 3, o + Math.sin(i / 9), 5 * Math.cos(i / 20 + s)][i % 3]));
    }
    const want = wantEdgeFor(lines, strokes, "preview"), each = lines.map((line, s) => wantEdgeFor([line], [strokes[s]], "preview"));
    // Eight places close together each time, as a mesh asks.
    for (let i = 0; i < 8000; i++) {
      const k = Math.floor(i / 8), p = [((k * 7.31) % 60) - 20 + (i % 2), ((k * 3.77) % 240) - 30 + (i % 4), ((k * 1.93) % 40) - 20 + (i % 8) / 4];
      expect(want(...p)).toBeCloseTo(Math.min(...each.map((one) => one(...p))), 9);
    }
  });

  const hand = cageHand(createCage, null).snapshot(), plan = subdivPlan(hand, 3), coarse = applySubdivPlan(plan, hand.points);
  const refine = (detail) => {
    const strokes = read(hand, detail), { lines, skipped } = layPaths(coarse, strokes);
    expect(skipped).toEqual([]);
    const start = cpuMs(), refined = refinePlan(plan, hand.points, wantEdgeFor(lines, strokes, "preview"), { maxTriangles: 200_000 });
    expect(refined.indices.length / 3).toBeGreaterThan(40_000);
    return cpuMs() - start;
  };
  const panel = (i) => ({ kind: "panel", from: "+y", path: [[-20, 0, 10 + i * 0.02], [20, 0, 10 + i * 0.02], [20, 0, 75 + i * 0.02], [-20, 0, 75 + i * 0.02]], height: 1 });
  const fold = (i) => ({ kind: "fold", from: "+y", path: [[-20, 0, 20 + i * 0.12], [0, 0, 22 + i * 0.12], [20, 0, 20 + i * 0.12]], width: 0.5, depth: 0.3 });

  it("ask for their mesh in time that does not go with their number", () => {
    const many = (count, stroke) => refine(Array.from({ length: count }, (_, i) => stroke(i)));
    const folds = many(500, fold), panels = many(100, panel), few = many(5, panel);
    expect(few).toBeLessThan(1400);
    expect(panels).toBeLessThan(9000);
    expect(folds).toBeLessThan(3000);
  }, 60_000);
});
