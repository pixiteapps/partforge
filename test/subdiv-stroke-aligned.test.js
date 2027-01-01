// Strokes that push a body made of round numbers through itself: its edges then meet exactly,
// and a pass-through can lie along edges alone. Judged by winding numbers (mesh-winding.js),
// which share no arithmetic with the test easing uses.
import { describe, expect, it } from "vitest";
import { meshStroked } from "../src/framework/geometry/subdiv/index.js";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { vertexNormals } from "../src/framework/geometry/subdiv/stroke-move.js";
import { crossingTriangles, meshTolerance, nudger } from "../src/framework/geometry/subdiv/self-intersect.js";
import { wrongSided } from "./helpers/mesh-winding.js";
import { box } from "./helpers/place-strokes.js";

const eased = (...names) => `subdiv: strokes eased where the surface would pass through itself: ${names.join(", ")}`;

// A stroked build, after a look at the same mesh with its strokes not drawn.
function build(snapshot, detail, tier) {
  const lowered = readStrokes({ detail }, snapshot), memo = new Map();
  const off = { ...lowered, strokes: lowered.strokes.map((s) => ({ ...s, amount: 0 })) };
  const plain = meshStroked(snapshot, tier, off, { memo });
  return { plain, out: meshStroked(snapshot, tier, lowered, { memo }) };
}

describe("wrongSided", () => {
  it("finds nothing on a sound body, and the skin that is through the other side", () => {
    const { points, faces } = box([40, 40, 2], [4, 4, 1]);
    const lowered = (by) => ({ faces, points: points.map(([x, y, z]) => [x, y, z > 0 && Math.abs(x) < 11 && Math.abs(y) < 11 ? z - by : z]) });
    const mesh = (cage) => subdivide(cage, 3);
    expect(wrongSided(mesh(lowered(0.5)))).toHaveLength(0);
    expect(wrongSided(mesh(lowered(3))).length).toBeGreaterThan(50);
  });
});

describe("a stroke through the far side of a body made of round numbers", () => {
  const slab = box([40, 40, 1], [4, 4, 1]);
  const fold = { kind: "fold", name: "groove", from: "+z", path: [[-8, 0, 0], [8, 0, 0]], width: 8, depth: 1.25 };
  const sunk = { kind: "panel", name: "pocket", from: "+z", path: [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]], height: -1.5, edge: 1 };
  const hollow = { kind: "soft", name: "hollow", from: "+z", path: [[-6, 0, 0], [6, 0, 0]], width: 9, height: -1.6 };
  const under = (stroke, more) => ({ ...stroke, name: "under", from: "-z", ...more });

  const cases = [
    ["a fold", [fold]], ["a deeper fold", [{ ...fold, depth: 2.5 }]], ["a sunk panel", [sunk]], ["a hollow", [hollow]],
    ["two folds from two sides", [{ ...fold, depth: 0.7 }, under(fold, { depth: 0.7 })]],
    ["a panel and a fold from two sides", [{ ...sunk, height: -0.6 }, under(fold, { depth: 0.75 })]],
  ];
  describe.each(["preview", "print"])("at %s", (tier) => {
    it.each(cases)("%s is eased and named", (_name, detail) => {
      const { plain, out } = build(slab, detail, tier);
      expect(wrongSided(plain)).toHaveLength(0);
      expect(wrongSided(out)).toHaveLength(0);
      expect(out.warnings).toEqual([eased(...detail.map((s) => s.name))]);
    });
  });

  it.each([
    ["turned by an eighth", ([x, y, z]) => [(x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2, z], false],
    ["on its side", ([x, y, z]) => [z, x, y], false],
    ["mirrored", ([x, y, z]) => [-x, y, z], true],
  ])("is eased with the body %s", (_name, place, mirrored) => {
    const snapshot = { ...slab, points: slab.points.map(place), faces: mirrored ? slab.faces.map((f) => [...f].reverse()) : slab.faces };
    for (const stroke of [fold, sunk, hollow]) {
      const { out } = build(snapshot, [{ ...stroke, from: place([0, 0, 1]), path: stroke.path.map(place) }], "preview");
      expect(wrongSided(out)).toHaveLength(0);
      expect(out.warnings).toEqual([eased(stroke.name)]);
    }
  });

  it("is not eased where it stops short of the far side, or just comes to it", () => {
    // The slab is flat there, so a panel as deep as it is thick lies on the far side exactly.
    for (const [height, floor] of [[-0.9, -0.4], [-1, -0.5]]) {
      const { out } = build(slab, [{ ...sunk, height }], "print"), P = out.positions;
      expect(P.some((z, i) => i % 3 === 2 && Math.hypot(P[i - 2], P[i - 1]) < 2 && Math.abs(z - floor) < 1e-9)).toBe(true);
      expect(out.warnings).toEqual([]);
      expect(out.stroked.ease).toBeNull();
    }
  });
});

describe("crossingTriangles with nudged triangles", () => {
  // Two boxes in one mesh, each side cut into n x n squares and those in two.
  function boxes(...all) {
    const positions = [], indices = [];
    for (const [low, high] of all) {
      const n = 4, index = new Map();
      const vertex = (p) => { const key = p.join(); if (!index.has(key)) { index.set(key, positions.length / 3); positions.push(...p.map((q, c) => low[c] + (q / n) * (high[c] - low[c]))); } return index.get(key); };
      for (let axis = 0; axis < 3; axis++) for (const end of [0, n]) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const at = (u, v) => { const p = [0, 0, 0]; p[axis] = end; p[(axis + 1) % 3] = u; p[(axis + 2) % 3] = v; return vertex(p); };
        const quad = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        if (end === 0) quad.reverse();
        indices.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
      }
    }
    return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
  }
  const look = (mesh, nudge = true) => {
    const { positions: P, indices: I } = mesh, eps = meshTolerance(P, I), marked = new Uint8Array(I.length / 3).fill(1);
    return crossingTriangles(mesh, marked, { eps, nudged: nudge ? nudger(I, eps)(P, vertexNormals(P, I, new Float64Array(P.length))) : null }).length;
  };
  const one = [[0, 0, 0], [8, 8, 8]];

  it("finds boxes that overlap with every edge on an edge", () => {
    for (const by of [[4, 4, 4], [2, 4, 6], [4, 0, 4], [-4, 2, 4]]) {
      const mesh = boxes(one, [by, by.map((x) => x + 8)]);
      expect(wrongSided(mesh).length).toBeGreaterThan(0);
      expect(look(mesh), `${by}`).toBeGreaterThan(0);
    }
    expect(look(boxes(one, [[4, 4, 4], [12, 12, 12]]), false)).toBe(0);   // what the strict test alone says
  });

  it("finds nothing in boxes that touch at a side, an edge or a corner, or are a hair apart", () => {
    for (const by of [[8, 0, 0], [8, 4, 2], [8, 8, 0], [8, 8, 8], [8, 3, 3.3], [8.00001, 0, 0], [-8, -8, 4]]) expect(look(boxes(one, [by, by.map((x) => x + 8)])), `${by}`).toBe(0);
  });

  it("leaves out a pair `except` says yes to, and says which cross only when nudged", () => {
    const mesh = boxes(one, [[4, 4, 4], [12, 12, 12]]), { positions: P, indices: I } = mesh, eps = meshTolerance(P, I), told = [];
    const nudged = nudger(I, eps)(P, vertexNormals(P, I, new Float64Array(P.length)));
    const except = (a, b, exact) => { told.push(exact); return true; };
    expect(crossingTriangles(mesh, new Uint8Array(I.length / 3).fill(1), { eps, nudged, except })).toHaveLength(0);
    expect(new Set(told)).toEqual(new Set([false]));
  });
});

it("no stroke is left through a slab, for a run of made-up ones", () => {
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647, from = (low, high) => low + random() * (high - low), pick = (list) => list[Math.floor(random() * list.length)];
  const said = { eased: 0, clean: 0 };
  for (let run = 0; run < 90; run++) {
    const round = random() < 0.75, some = (low, high) => (round ? Math.round(2 * from(low, high)) / 2 : from(low, high));
    const size = [some(24, 40), some(24, 40), round ? pick([1, 2, 3]) : from(1, 3)], snapshot = box(size, [pick([2, 4, 6]), pick([2, 4]), 1]);
    const detail = Array.from({ length: pick([1, 1, 2]) }, () => {
      const x = some(4, 8), y = pick([0, 0, some(-3, 3)]), deep = size[2] * from(0.4, 3), side = pick(["+z", "-z"]);
      const path = round ? pick([[[-x, y, 0], [x, y, 0]], [[y, -x, 0], [y, x, 0]], [[-x, -x / 2, 0], [x, x / 2, 0]]]) : [[-x, some(-6, 6), 0], [x, some(-6, 6), 0]];
      return pick([
        { kind: "fold", from: side, path, width: some(2, 9), depth: deep }, { kind: "soft", from: side, path, width: some(2, 9), height: -deep },
        { kind: "panel", from: side, path: [[-x, -4, 0], [x, -4, 0], [x, 4, 0], [-x, 4, 0]], height: -deep, edge: pick([0.35, 1, 2]) },
      ]);
    });
    const { out } = build(snapshot, detail, "preview");
    expect(wrongSided(out), JSON.stringify({ run, size, detail })).toHaveLength(0);
    said[out.warnings.length ? "eased" : "clean"]++;
  }
  expect(Math.min(said.eased, said.clean)).toBeGreaterThan(5);
}, 60_000);
