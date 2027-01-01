import { describe, expect, it } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/cage.js";
import { subdivide, subdivPlan, applySubdivPlan } from "../src/framework/geometry/subdiv/surface.js";
import { refinePlan, applyRefined } from "../src/framework/geometry/subdiv/refine.js";
import { meshGrid } from "../src/framework/geometry/subdiv/mesh-grid.js";
import { layPaths, wantEdgeFor, strokeWeights } from "../src/framework/geometry/subdiv/stroke-place.js";
import { cageHand } from "../src/parts/cage-hand.js";
import { at, sub, len, dist, pointsOf, box, read, place } from "./helpers/place-strokes.js";
import { quadSphere } from "./helpers/quad-sphere.js";

const unit = (v) => v.map((x) => x / len(v));
const toSegment = (p, a, b) => {
  const d = sub(b, a), t = Math.min(1, Math.max(0, sub(p, a).reduce((s, x, c) => s + x * d[c], 0) / d.reduce((s, x) => s + x * x, 0)));
  return dist(p, a.map((x, c) => x + t * d[c]));
};
const toLine = (p, line) => Math.min(...line.slice(1).map((b, i) => toSegment(p, line[i], b)));

const ball = quadSphere(6, 20);
// A ring: a tube of radius 4 round a circle of radius 10 in the XY plane.
const ring = (() => {
  const U = 12, V = 6, id = (u, v) => (u % U) * V + (v % V), points = [], faces = [];
  for (let u = 0; u < U; u++) for (let v = 0; v < V; v++) {
    const a = (2 * Math.PI * u) / U, b = (2 * Math.PI * v) / V, r = 10 + 4 * Math.cos(b);
    points.push([r * Math.cos(a), r * Math.sin(a), 4 * Math.sin(b)]);
    faces.push([id(u, v), id(u + 1, v), id(u + 1, v + 1), id(u, v + 1)]);
  }
  return { points, faces };
})();
const hand = cageHand(createCage, null).snapshot();
const lay = (snapshot, detail, level = 3) => layPaths(subdivide(snapshot, level), read(snapshot, detail));

const R = Math.max(...pointsOf(subdivide(ball, 3).positions).map(len));   // the ball's radius, near enough
const across = [[-6, 0, R], [0, 0, R], [6, 0, R]];
const fold = { kind: "fold", path: across, from: "+z", width: 2, depth: 1, fade: 0.4 };

describe("a grid of a mesh's triangles", () => {
  const mesh = subdivide(hand, 2), grid = meshGrid(mesh), { positions: P, indices: I } = mesh;
  const flat = (p, d) => { const k = p[0] * d[0] + p[1] * d[1] + p[2] * d[2]; return p.map((x, c) => x - k * d[c]); };

  it("finds the nearest point, near the mesh and far from it", () => {
    for (const p of [[33, 5, 130], [0, 0, 50], [21, 0, 120], [500, -300, 90], [-41, -6, 100]]) {
      const hit = grid.nearest(...p), found = dist([hit.x, hit.y, hit.z], p);
      let vertex = Infinity;
      for (let v = 0; v < P.length / 3; v++) vertex = Math.min(vertex, dist(at(P, v), p));
      expect(found).toBeLessThanOrEqual(vertex);
      expect(found).toBeGreaterThan(vertex - 2.5);
      // It is on the triangle it names, and no triangle nearby is nearer.
      const [a, b, c] = [0, 1, 2].map((k) => at(P, I[3 * hit.tri + k]));
      const n = grid.normal(hit.tri);
      expect(Math.abs(sub([hit.x, hit.y, hit.z], a).reduce((s, x, k) => s + x * n[k], 0))).toBeLessThan(1e-9);
      expect(dist([hit.x, hit.y, hit.z], a)).toBeLessThanOrEqual(Math.max(dist(a, b), dist(a, c)) + 1e-9);
      expect(dist(Object.values(grid.nearest(...p, 7)).slice(0, 3), [hit.x, hit.y, hit.z])).toBeLessThan(1e-9);
    }
  });

  it("drops a point onto the first surface from any side, or misses", () => {
    for (const d of [[0, 1, 0], [0, -1, 0], [1, 0, 0], unit([1, 2, -0.5]), unit([-0.3, 1, 0.8])]) {
      for (const p of [[0, 0, 60], [33, 400, 120], [-15, -7, 30]]) {
        const hit = grid.drop(p, d);
        // Brute force: the farthest crossing along d.
        let best = -Infinity;
        for (let t = 0; t < I.length; t += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => at(P, I[t + k])), e1 = sub(b, a), e2 = sub(c, a), s = sub(p, a);
          const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
          const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
          const h = cross(d, e2), det = dot(e1, h), q = cross(s, e1), u = dot(s, h) / det, v = dot(d, q) / det;
          if (u >= 0 && v >= 0 && u + v <= 1) best = Math.max(best, dot(e2, q) / det);
        }
        if (best === -Infinity) { expect(hit).toBeNull(); continue; }
        expect(dist([hit.x, hit.y, hit.z], p.map((x, c) => x + best * d[c]))).toBeLessThan(1e-6);
        expect(dist(flat([hit.x, hit.y, hit.z], d), flat(p, d))).toBeLessThan(1e-6);
      }
    }
    expect(grid.drop([500, 0, 0], [0, 1, 0])).toBeNull();
  });

  it("meets a mesh edge that the line runs exactly through", () => {
    const cube = subdivide(box([10, 10, 10], [2, 2, 2]), 2), g = meshGrid(cube);
    for (const x of [0, 1.25, -2.5]) for (const y of [0, 1.25]) expect(g.drop([x, y, 0], [0, 0, 1]).z).toBeGreaterThan(3);
  });
});

describe("paths on the surface", () => {
  it("lays points an eighth of the width apart, and never more than 0.5 mm", () => {
    for (const [width, step] of [[2, 0.25], [30, 0.5]]) {
      const [line] = lay(ball, [{ ...fold, width }]).lines, p = pointsOf(line), gaps = p.slice(1).map((b, i) => dist(p[i], b));
      expect(Math.max(...gaps)).toBeLessThanOrEqual(step);
      expect(gaps.reduce((a, b) => a + b) / gaps.length).toBeGreaterThan(step / 2);
    }
  });

  it("runs smoothly through every point of the path", () => {
    const path = [[-6, 0, R], [-1, 3, R], [2, -1, R], [6, 2, R]], [line] = lay(ball, [{ ...fold, path }]).lines, p = pointsOf(line);
    for (const [x, y] of path) expect(Math.min(...p.map((q) => Math.hypot(q[0] - x, q[1] - y)))).toBeLessThan(1e-6);
    const turns = p.slice(2).map((c, i) => { const [u, v] = [unit(sub(p[i + 1], p[i])), unit(sub(c, p[i + 1]))]; return Math.acos(Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2])); });
    expect(Math.max(...turns)).toBeLessThan(0.35);
  });

  it("with `from` takes the first surface met from that side, whatever the coordinate along it", () => {
    const from = (side, y) => lay(ball, [{ ...fold, from: side, path: [[-5, y, 1], [5, -3 * y, 1]] }]).lines[0];
    expect(pointsOf(from("+y", 0)).every((p) => p[1] > 0)).toBe(true);
    expect(pointsOf(from("-y", 0)).every((p) => p[1] < 0)).toBe(true);
    expect(dist(at(from("+y", 0), 9), at(from("+y", 400), 9))).toBeLessThan(1e-9);
  });

  it("without `from` takes the nearest point", () => {
    const [line] = lay(ball, [{ ...fold, from: undefined, path: [[-5, -1.5 * R, 0], [5, -1.5 * R, 0]] }]).lines;
    for (const p of [at(line, 0), at(line, line.length / 3 - 1)]) expect(p[1]).toBeLessThan(-0.8 * R);
    const s = 5 / (1.5 * R);
    expect(at(line, line.length / 3 - 1)[0] / -at(line, line.length / 3 - 1)[1]).toBeCloseTo(s, 1);
  });

  it("skips a stroke with a point that misses, and lays the others", () => {
    const { lines, skipped } = lay(ball, [{ ...fold, path: [...across, [90, 0, 0]], name: "long" }, fold]);
    expect(lines[0]).toBeNull();
    expect(lines[1]).toBeInstanceOf(Float64Array);
    expect(skipped).toEqual([{ name: "long", reason: expect.stringMatching(/^point 3 misses the body by \d+ mm$/) }]);
    expect(Math.abs(parseFloat(skipped[0].reason.split(" by ")[1]) - (90 - R))).toBeLessThan(1);
  });

  it("skips a path that jumps from one finger to the next", () => {
    const CROSSES = "its path crosses a gap in the surface";
    const middle = [9.5, 0, 140], index = [36, 0, 140];
    const { skipped } = lay(hand, [
      { ...fold, from: "+y", path: [index, middle] },
      { ...fold, from: undefined, path: [index, middle] },
      { ...fold, from: "+y", path: [index, [36, 0, 134]] },
    ]);
    expect(skipped).toEqual([{ name: "detail[0]", reason: CROSSES }, { name: "detail[1]", reason: CROSSES }]);
  });

  it("skips a path between two walls closer together than its own steps", () => {
    // A slot 12 mm deep. Near its floor the walls are 0.42 mm apart, and a wide stroke's
    // points may be 0.5.
    const c = createCage({ box: { size: [20.05, 10, 20], segs: [[10, 0.05, 10], 1, 2] } });
    for (const cap of ["+z:0,0", "+z:2,0"]) c.extrude(cap, { by: 12 });
    const grid = meshGrid(subdivide(c.snapshot(), 3)), wall = (x) => { const h = grid.nearest(x, 0, 11); return [h.x, h.y, h.z]; };
    const path = [wall(-0.01), wall(0.01)];
    expect(dist(...path)).toBeGreaterThan(0.3);
    expect(dist(...path)).toBeLessThan(0.5);
    expect(lay(c.snapshot(), [{ kind: "soft", path, width: 60, height: 1 }]).skipped).toEqual([{ name: "detail[0]", reason: "its path crosses a gap in the surface" }]);
  });

  it("carries a path over a sharp edge and through an inner corner", () => {
    const c = createCage({ box: { size: [20, 20, 20], segs: [2, 2, 2] } });
    c.crease(c.faces("+z:"));
    c.extrude(["+z:0,0", "+z:0,1"], { by: 10 });
    const { lines, skipped } = lay(c.snapshot(), [
      { ...fold, from: undefined, path: [[-10, 0, 0], [0, -10, 0]] },
      { ...fold, from: undefined, path: [[0, 2, 17], [6, 2, 10]] },
    ]);
    expect(skipped).toEqual([]);
    for (const line of lines) expect(Math.max(...pointsOf(line).slice(1).map((b, i) => dist(at(line, i), b)))).toBeLessThanOrEqual(0.25);
  });

  it("skips a path that comes to one point, and a panel that holds nothing", () => {
    const { lines, skipped } = lay(ball, [
      { ...fold, path: [[1, 1, 0], [1, 1, 5]] },
      { kind: "panel", from: "+z", path: [[0, 0, 0], [3, 0, 0], [3, 0, 9]], height: 1 },
      { kind: "panel", from: "+z", path: [[0, 0, 0], [3, 0, 0], [6, 0, 0]], height: 1 },
      { ...fold, path: [[-4, 0, 0], [0, 0, 0], [0, 0, 7], [4, 0, 0]] },
    ]);
    expect(skipped.map((s) => s.reason)).toEqual(["its path comes to a single point on the surface", ...Array(2).fill("its path encloses none of the surface")]);
    expect(lines[3].every(Number.isFinite)).toBe(true);
  });

  it("skips a panel round the tube of a ring, which has no inside, and lays one on its side", () => {
    const { skipped, lines } = lay(ring, [
      { kind: "panel", path: [[14, 0, 0], [10, 0, 4], [6, 0, 0], [10, 0, -4]], height: 1 },
      { kind: "panel", from: "+z", path: [[8, -2, 0], [12, -2, 0], [12, 2, 0], [8, 2, 0]], height: 1 },
    ]);
    expect(skipped).toEqual([{ name: "detail[0]", reason: "its path encloses none of the surface" }]);
    expect(lines[1]).not.toBeNull();
  });

  it("lays a panel on a ring whose side runs just past a vertex, clipping triangles between its points", () => {
    const v = [-7.578540882534979, -5.814819631716588];
    const path = [[-1.5, 0.01], [1.5, 0.01], [1.5, 2.5], [-1.5, 2.5]].map(([a, b]) => [v[0] + a * Math.cos(1) - b * Math.sin(1), v[1] + a * Math.sin(1) + b * Math.cos(1), 0]);
    expect(lay(ring, [{ kind: "panel", from: "+z", path, height: 1, edge: 0.6 }], 2).skipped).toEqual([]);
  });
});

// A place on the ball, `deg` degrees from +z toward +x, then turned `turn` degrees about z.
const onBall = (deg, turn = 0) => {
  const [a, b] = [deg, turn].map((d) => (d * Math.PI) / 180);
  return [R * Math.sin(a) * Math.cos(b), R * Math.sin(a) * Math.sin(b), R * Math.cos(a)];
};
const square = (half, z = R) => [[-half, -half, z], [half, -half, z], [half, half, z], [-half, half, z]];
const circle = (r, n = 24) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), 0]);

describe("the edge wanted near the strokes", () => {
  const strokes = read(ball, [fold, { ...fold, kind: "soft", depth: undefined, height: 1, path: [[0, 3, R], [0, 9, R]], width: 6 }, { kind: "panel", from: "-z", path: circle(5), height: 1, edge: 0.5 }]
    .map((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined))));
  const { lines } = layPaths(subdivide(ball, 3), strokes);

  it("is a share of the full width as a quad's side, finer for folds and at print, and grows away from the stroke", () => {
    for (const [tier, foldShare, share] of [["print", 1 / 8, 1 / 4], ["preview", 1 / 5, 1 / 3]]) {
      const want = wantEdgeFor(lines, strokes, tier);
      expect(want(...at(lines[0], 20))).toBeCloseTo(Math.SQRT2 * 2 * foldShare, 9);
      expect(want(...onBall(26, 90))).toBeCloseTo(Math.SQRT2 * 6 * share, 9);
      const rim = at(lines[2], 0), middle = [0, 0, -R];
      expect(want(...rim)).toBeCloseTo(Math.SQRT2 * 1 * share, 9);   // twice the edge, along the outline only
      expect(want(...middle)).toBeGreaterThan(4);
    }
  });

  it("is the smallest any stroke wants, near and far: the index changes nothing", () => {
    const want = wantEdgeFor(lines, strokes, "print"), widths = [2, 6, 1], shares = [1 / 8, 1 / 4, 1 / 4];
    for (let i = 0; i < 400; i++) {
      const p = i % 4 ? onBall((i * 37) % 180, (i * 101) % 360) : [((i * 13) % 200) - 100, ((i * 7) % 90) - 45, ((i * 29) % 160) - 80];
      const plain = Math.min(...lines.map((line, s) => Math.SQRT2 * shares[s] * widths[s] + Math.max(0, toLine(p, pointsOf(line)) - widths[s] / 2)));
      expect(want(...p)).toBeCloseTo(plain, 9);
    }
  });

  it("is Infinity with nothing to draw", () => {
    expect(wantEdgeFor([null], strokes.slice(0, 1), "print")(0, 0, 0)).toBe(Infinity);
    expect(wantEdgeFor([], [], "print")(0, 0, 0)).toBe(Infinity);
  });

  it("misses no quad a narrow stroke crosses, along sides, through middles or slantwise", () => {
    const cube = box([40, 40, 40], [4, 4, 4]), plan = subdivPlan(cube, 1), coarse = applySubdivPlan(plan, cube.points);
    const paths = [[[-9, 2.5, 20], [9, 2.5, 20]], [[-9, 0, 20], [9, 0, 20]], [[-9, 1.2, 20], [9, 1.2, 20]], [[-9, -8, 20], [9, 7, 20]]];
    for (const path of paths) for (const width of [0.4, 1, 3]) {
      const strokes = read(cube, [{ ...fold, path, width }]), { lines } = layPaths(coarse, strokes);
      const refined = refinePlan(plan, cube.points, wantEdgeFor(lines, strokes, "print")), positions = applyRefined(plan, refined, cube.points);
      expect(refined.scale).toBe(1);
      const line = pointsOf(lines[0]).filter((_, i) => i % 5 === 0), grid = meshGrid({ positions, indices: refined.indices });
      for (const p of line) {
        const t = grid.nearest(...p).tri, c = [0, 1, 2].map((k) => at(positions, refined.indices[3 * t + k]));
        expect(Math.max(dist(c[0], c[1]), dist(c[1], c[2]), dist(c[2], c[0]))).toBeLessThan((Math.SQRT2 / 6) * width * 1.1);
      }
    }
  });
});

describe("weights of folds and soft strokes", () => {
  it("a fold is 1 on its line, 0.2 half way out, 0 past half its width, with a rim between", () => {
    const { mesh, lines, of } = place(ball, [{ ...fold, width: 4, fade: 0, rim: 0.5 }]);
    const line = pointsOf(lines[0]), weights = of(0);
    let onLine = 0, half = 0, peak = 0;
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const x = toLine(at(mesh.positions, v), line) / 2, { w = 0, rim = 0 } = weights.get(v) ?? {};
      if (x < 0.02) { onLine++; expect(w).toBeGreaterThan(0.97); }
      if (Math.abs(x - 0.5) < 0.01) { half++; expect(w).toBeGreaterThan(0.15); expect(w).toBeLessThan(0.25); }
      if (x > 1.01) expect(w + rim).toBe(0);
      if (x < 0.34) expect(rim).toBe(0);
      if (rim > 0.48) { peak++; expect(Math.abs(x - 0.65)).toBeLessThan(0.12); }
      expect(rim).toBeLessThanOrEqual(0.5);
    }
    expect(Math.min(onLine, half, peak)).toBeGreaterThan(0);
  });

  it("tapers to nothing at both ends, and keeps its full weight there with fade 0", () => {
    const most = (fade, wide) => {
      const { mesh, lines, of } = place(ball, [{ ...fold, fade }]), line = pointsOf(lines[0]);
      return [line[0], line[line.length - 1], line[line.length >> 1]].map((end) => {
        let best = 0;
        for (const [v, { w }] of of(0)) if (dist(at(mesh.positions, v), end) < wide) best = Math.max(best, w);
        return best;
      });
    };
    const [a, b, middle] = most(0.4, 0.4);
    expect(Math.max(a, b)).toBeLessThan(0.05);
    expect(middle).toBeGreaterThan(0.8);
    for (const w of most(0, 0.4)) expect(w).toBeGreaterThan(0.6);
  });

  it("a soft stroke is (1 - x²)² across, with no vertex left out, at any slant and width", () => {
    const slants = [[[-20, 0, 40], [5, 0, 60], [15, 0, 35]], [[-20, 0, 30], [10, 0, 47]], [[-5, 0, 25], [3, 0, 70]], [[-18, 0, 55], [16, 0, 52]]];
    const detail = slants.flatMap((path) => [1.5, 4, 20].map((width) => ({ kind: "soft", path, from: "+y", width, height: 1, fade: 0 })));
    const { mesh, lines, of } = place(hand, detail, { tier: "preview" });
    detail.forEach(({ width }, s) => {
      const line = pointsOf(lines[s]), weights = of(s);
      let worst = 0;
      for (let v = 0; v < mesh.positions.length / 3; v++) {
        const p = at(mesh.positions, v), { w = 0 } = weights.get(v) ?? {};
        const x = p[1] > 0 && p[2] > 5 && p[2] < 90 ? toLine(p, line) / (width / 2) : 1;
        worst = Math.max(worst, Math.abs(w - Math.max(0, 1 - x * x) ** 2));
      }
      expect(worst, `stroke ${s}`).toBeLessThan(0.05);   // the line is moved onto the refined surface first
    });
  }, 30_000);

  it("lie on the refined surface, though the path was laid on coarse facets", () => {
    // 24 faces for a whole ball, split once: the facets are up to 0.5 mm under the surface.
    const { mesh, of } = place(quadSphere(2, 20), [{ ...fold, fade: 0, path: [[-9, 0, 0], [0, 0, 0], [9, 0, 0]] }], { level: 1 });
    // Along the fold's floor, the deepest vertex of each mm.
    const deepest = Array(16).fill(0);
    for (const [v, { w }] of of(0)) { const x = Math.floor(mesh.positions[3 * v]) + 8; if (x >= 0 && x < 16) deepest[x] = Math.max(deepest[x], w); }
    expect(Math.min(...deepest)).toBeGreaterThan(0.85);
  });

  it("a stroke on one finger marks nothing on the next, however wide", () => {
    // Down the index finger's side that faces the middle finger, about 8 mm away.
    const path = [[25.5, 0, 118], [26, 0, 124], [27, 0, 130]], between = 22;
    const { of, mesh: fine, skipped, lines } = place(hand, [
      { kind: "fold", path, width: 3, depth: 1 },
      { kind: "soft", path, width: 24, height: 1, fade: 0 },
    ]);
    expect(skipped).toEqual([]);
    for (const line of lines) expect(Math.min(...pointsOf(line).map((p) => p[0]))).toBeGreaterThan(between);
    expect(of(1).size).toBeGreaterThan(200);
    let near = 0;
    for (let v = 0; v < fine.positions.length / 3; v++) {
      const p = at(fine.positions, v);
      if (p[2] < 112 || p[0] > between) continue;
      if (toLine(p, pointsOf(lines[1])) < 12) near++;
      for (const s of [0, 1]) expect(of(s).has(v), `stroke ${s} at ${p}`).toBe(false);
    }
    expect(near).toBeGreaterThan(20);   // the middle finger is within the wide stroke's reach
  });

  it("marks nothing on the far side of a thin web, behind a stroke near its rim", () => {
    const web = box([40, 1, 40], [[8, 8, 8, 8, 8], 1, 5]);
    const { of, mesh } = place(web, [{ kind: "fold", from: "+y", path: [[-8, 0, 16.5], [8, 0, 16.5]], width: 8, depth: 1, fade: 0 }]);
    const marked = [...of(0).keys()].map((v) => at(mesh.positions, v)), top = Math.max(...marked.map((p) => p[2]));
    expect(top).toBeGreaterThan(18);   // the stroke does reach the rim
    const behind = marked.filter((p) => p[1] < 0 && p[2] < 16.5);
    expect(marked.length - behind.length).toBeGreaterThan(100);
    expect(behind).toEqual([]);
  });
});

describe("a fold on a mesh too coarse for its cut", () => {
  // A flat plate's top: square quads of side SIDE, so a width says how coarse the mesh is.
  const plate = subdivide(box([48, 48, 12], [8, 8, 2]), 3), SIDE = 48 / 8 / 8, grid = meshGrid(plate);
  // The deepest cut across the line, at places along its middle, read off the triangles as
  // they will be drawn.
  function profileAlong(width, slope) {
    const [dx, dy] = unit([1, slope]), path = [-15, 0, 15].map((t) => [t * dx, t * dy + 0.21, 0]);
    const strokes = read({ points: ball.points, faces: ball.faces }, [{ kind: "fold", from: "+z", path, width, fade: 0.2, depth: 1 }]);
    const { lines } = layPaths(plate, strokes), weights = strokeWeights(plate, lines, strokes);
    const depths = new Float64Array(plate.positions.length / 3), cut = [];
    weights.vertex.forEach((v, i) => { depths[v] = weights.w[i]; });
    const shown = (x, y) => {
      const { tri } = grid.drop([x, y, 0], [0, 0, 1]), [a, b, c] = [0, 1, 2].map((k) => plate.indices[3 * tri + k]), P = plate.positions;
      const area = (i, j) => (P[3 * i] - x) * (P[3 * j + 1] - y) - (P[3 * j] - x) * (P[3 * i + 1] - y);
      const [u, v, w] = [area(b, c), area(c, a), area(a, b)];
      return (u * depths[a] + v * depths[b] + w * depths[c]) / (u + v + w);
    };
    for (let t = -8; t <= 8; t += 0.05) {
      let deep = 0;
      for (let o = -width; o <= width; o += width / 40) deep = Math.max(deep, shown(t * dx - o * dy, t * dy + 0.21 + o * dx));
      cut.push(deep);
    }
    return { cut, weights };
  }
  const spread = (values) => (Math.max(...values) - Math.min(...values)) / Math.max(...values);

  it("is continuous at any slant: its depth varies by less than a quarter along the line", () => {
    // Quads of a sixth of the width, the print mesh, up to one and a half times it. The most
    // measured is 0.195, at slope 0.62 on the print mesh too: what sampling a cut 6 quads wide costs.
    for (const share of [1 / 6, 1 / 5, 1 / 3, 1 / 2, 1.5]) for (const slope of [0.04, 0.17, 0.4, 0.62, 1]) {
      const { cut } = profileAlong(SIDE / share, slope);
      expect(spread(cut), `quads of ${share.toFixed(2)} of the width, slope ${slope}`).toBeLessThan(0.25);
      expect(Math.min(...cut)).toBeGreaterThan(0.75 / (6 * share));   // softer, as the mesh is coarser, not gone
    }
  });

  it("is wider and shallower there, and as given on a mesh fine enough", () => {
    const reachOf = ({ weights }) => Math.max(...Array.from(weights.vertex, (v) => Math.abs(plate.positions[3 * v + 1] - 0.21)));
    const reach = (width) => reachOf(profileAlong(width, 0));
    expect(reach(6 * SIDE)).toBeLessThanOrEqual(3 * SIDE);
    expect(reach(2 * SIDE)).toBeGreaterThan(1.3 * SIDE);
    const [fine, coarse] = [6, 2].map((w) => Math.max(...profileAlong(w * SIDE, 0.17).cut));
    expect(fine).toBeGreaterThan(0.97);
    expect(coarse).toBeLessThan(0.8 * fine);
  });

  it("changes smoothly along the line where the mesh's size changes at once", () => {
    // Fine quads to the left of the middle and coarse ones to the right.
    const cage = box([48, 48, 12], [4, 4, 1]), plan = subdivPlan(cage, 4);
    const refined = refinePlan(plan, cage.points, (x) => (x < 0 ? 0.3 : 3)), mesh = { positions: applyRefined(plan, refined, cage.points), indices: refined.indices };
    const strokes = read(cage, [{ ...fold, width: 1.5, fade: 0, path: [[-15, 0, 0], [15, 0, 0]] }]);
    const { lines } = layPaths(applySubdivPlan(plan, cage.points), strokes), weights = strokeWeights(mesh, lines, strokes);
    const deepest = Array(24).fill(0), reach = Array(24).fill(0);   // for each mm from -12
    weights.vertex.forEach((v, i) => {
      const x = Math.floor(mesh.positions[3 * v]) + 12;
      if (x >= 0 && x < 24) { deepest[x] = Math.max(deepest[x], weights.w[i]); reach[x] = Math.max(reach[x], Math.abs(mesh.positions[3 * v + 1])); }
    });
    const steps = deepest.slice(1).map((d, x) => Math.abs(d - deepest[x]));
    expect(deepest[0]).toBeGreaterThan(0.97);
    expect(deepest[23]).toBeLessThan(0.4);
    expect(reach[23]).toBeGreaterThan(2 * reach[0]);
    expect(Math.max(...steps)).toBeLessThan(0.3);
  });

  it("wider, still marks nothing on the next finger or a thin web's far side", () => {
    const path = [[25.5, 0, 118], [26, 0, 124], [27, 0, 130]];
    const finger = place(hand, [{ kind: "fold", path, width: 1, depth: 1 }], { maxTriangles: 6000 });
    const web = place(box([40, 1, 40], [[8, 8, 8, 8, 8], 1, 5]), [{ kind: "fold", from: "+y", path: [[-8, 0, 18], [8, 0, 18]], width: 1, depth: 1, fade: 0 }], { maxTriangles: 1500 });
    const marked = ({ of, mesh }) => [...of(0).keys()].map((v) => at(mesh.positions, v));
    const reach = ({ lines }, points) => Math.max(...points.map((p) => toLine(p, pointsOf(lines[0]))));
    for (const run of [finger, web]) expect(reach(run, marked(run))).toBeGreaterThan(1.5);   // three times its half width
    for (const p of marked(finger)) expect(p[0]).toBeGreaterThan(22);
    for (const p of marked(web)) expect(p[1] > 0 || p[2] > 18).toBe(true);
  });
});

describe("weights of panels", () => {
  const panel = { kind: "panel", from: "+z", path: circle(6), height: 1, edge: 0.6 };

  it("is 1 inside, 0.5 on the loop, 0 past half the edge, either way round", () => {
    const [there, back] = [panel.path, [...panel.path].reverse()].map((path) => place(ball, [{ ...panel, path }]));
    for (const { mesh, lines, of } of [there, back]) {
      const line = pointsOf(lines[0]), weights = of(0), bands = new Map();
      let onLoop = 0;
      for (let v = 0; v < mesh.positions.length / 3; v++) {
        const p = at(mesh.positions, v), w = weights.get(v)?.w ?? 0, away = toLine(p, line);
        const inside = p[2] > 0 && Math.hypot(p[0], p[1]) < 6;
        if (away > 0.301) expect(w).toBe(inside ? 1 : 0);
        if (away < 0.01) { onLoop++; expect(w).toBeCloseTo(0.5, 1); }
        const signed = inside ? away : -away, band = Math.round(signed / 0.05);
        if (Math.abs(signed - band * 0.05) < 0.002 && Math.abs(signed) < 0.3) bands.set(band, [...(bands.get(band) ?? []), w]);
      }
      // No ripple: at one distance from the loop, one weight all the way round.
      expect(bands.size).toBeGreaterThan(5);
      expect(onLoop).toBeGreaterThan(0);
      for (const ws of bands.values()) expect(Math.max(...ws) - Math.min(...ws)).toBeLessThan(0.05);
    }
    expect(there.weights.vertex.length).toBe(back.weights.vertex.length);
  });

  it("fills the side with less skin, whatever the loop is centred on", () => {
    // Round the ball below its middle: the cap under it is the smaller side.
    const path = Array.from({ length: 16 }, (_, i) => onBall(120, (360 * i) / 16));
    const { mesh, of } = place(ball, [{ ...panel, from: undefined, path }].map(({ from: _, ...s }) => s));
    const heights = [...of(0).keys()].map((v) => mesh.positions[3 * v + 2]);
    expect(Math.max(...heights)).toBeLessThan(-0.4 * R);
    expect(Math.min(...heights)).toBeLessThan(-0.95 * R);
  });

  it("does not leak on a mesh far coarser than its edge", () => {
    const { mesh, of, refined } = place(ball, [{ ...panel, path: square(6), edge: 0.05 }], { maxTriangles: 8000 });
    expect(refined.scale).toBeGreaterThan(1);
    const inside = [...of(0).keys()].map((v) => at(mesh.positions, v));
    expect(inside.length).toBeGreaterThan(5);
    for (const p of inside) { expect(p[2]).toBeGreaterThan(0); expect(Math.hypot(p[0], p[1])).toBeLessThan(9); }
  });
});

it("a panel with a sharp spike ends at the spike's tip", () => {
  const { mesh, lines, of } = place(ball, [{ kind: "panel", from: "+z", path: [[0, -0.6, 0], [7, 0, 0], [0, 0.6, 0]], height: 1, edge: 4 }]);
  const tip = Math.max(...pointsOf(lines[0]).map((p) => p[0]));
  let past = 0;
  for (const [v, { w }] of of(0)) if (mesh.positions[3 * v] > tip + 0.05) { past++; expect(w).toBeLessThan(0.5); }
  expect(past).toBeGreaterThan(10);
});

describe("wobble", () => {
  const wob = (path, wobble) => place(ball, [{ ...fold, fade: 0, path, wobble }]);
  const same = (a, b) => ["vertex", "w", "rim", "start"].every((k) => a.weights[k].length === b.weights[k].length && a.weights[k].every((x, i) => Object.is(x, b.weights[k][i])))
    && a.lines.every((line, i) => line.every((x, k) => Object.is(x, b.lines[i][k])));

  it("two runs are bit-identical, with it or without", () => {
    for (const wobble of [0, 1]) expect(same(wob(across, wobble), wob(across, wobble))).toBe(true);
  });

  it("changes the line, the width and the depth, within its limits", () => {
    const [plain, wobbled] = [wob(across, 0), wob(across, 1)];
    expect(same(plain, wobbled)).toBe(false);
    const off = pointsOf(wobbled.lines[0]).map((p) => toLine(p, pointsOf(plain.lines[0])));
    expect(Math.max(...off)).toBeGreaterThan(0.1);
    expect(Math.max(...off)).toBeLessThanOrEqual(0.35 * 2 + 1e-6);
    const floor = (run) => {
      const line = pointsOf(run.lines[0]), out = [];
      for (const [v, { w }] of run.of(0)) if (toLine(at(run.mesh.positions, v), line) < 0.03) out.push(w);
      return out;
    };
    expect(Math.min(...floor(plain))).toBeGreaterThan(0.95);
    expect(Math.min(...floor(wobbled))).toBeLessThan(0.93);
    expect(Math.min(...floor(wobbled))).toBeGreaterThan(0.65);
  });

  it("never carries a line over a slot, onto the skin on its far side", () => {
    // Two creased caps, 1 mm apart, and a fold beside the slot that wobbles by more than that.
    const c = createCage({ box: { size: [21, 12, 4], segs: [[10, 1, 10], 3, 1] } });
    for (const i of [0, 2]) c.crease(c.extrude([0, 1, 2].map((j) => `+z:${i},${j}`), { by: 12 }));
    for (const side of [-1, 1]) for (const wobble of [0.3, 1]) {
      const { mesh, lines, of, skipped } = place(c.snapshot(), [{ kind: "fold", from: "+z", path: [[1.2 * side, -2, 0], [1.2 * side, 2, 0]], width: 8, depth: 0.5, wobble }]);
      expect(skipped).toEqual([]);
      const marked = [...of(0).keys()].map((v) => at(mesh.positions, v));
      expect(marked.length).toBeGreaterThan(50);
      for (const p of [...marked, ...pointsOf(lines[0])]) expect(p[0] * side).toBeGreaterThan(0.4);
    }
  });

  it("does not depend on the coordinate along `from`, which says nothing", () => {
    const slanted = unit([0.3, -0.2, 1]), path = [[-6, 1, 0], [1, 2, 0], [6, -1, 0]];
    for (const [from, along] of [["+z", [0, 0, 1]], ["-z", [0, 0, 1]], [[0.3, -0.2, 1], slanted]]) {
      const run = (by) => place(ball, [{ ...fold, from, wobble: 1, path: path.map((p, i) => p.map((x, k) => x + by[i] * along[k])) }]);
      const plain = run([0, 0, 0]);
      for (const by of [[5, 5, 5], [0.1, -7.3, 1 / 3], [1e4, 3, -12.7]]) {
        const other = run(by);
        expect(other.lines[0].length).toBe(plain.lines[0].length);
        expect(Math.max(...other.lines[0].map((x, i) => Math.abs(x - plain.lines[0][i])))).toBeLessThan(1e-6);
        expect(other.weights.vertex).toEqual(plain.weights.vertex);
        expect(Math.max(...other.weights.w.map((x, i) => Math.abs(x - plain.weights.w[i])))).toBeLessThan(1e-4);
      }
    }
  });

  it("differs between two paths", () => {
    const sideways = (y) => pointsOf(wob(across.map(([x, , z]) => [x, y, z]), 1).lines[0]).map((p) => p[1] - y);
    const [a, b] = [sideways(0), sideways(0.5)];
    expect(Math.max(...a.map((v, i) => Math.abs(v - (b[i] ?? 0))))).toBeGreaterThan(0.1);
  });
});

it("gives finite numbers for any stroke the reader accepts", () => {
  const odd = [
    { width: 1e-300 }, { width: 5e-324 }, { width: 1e308 }, { width: 0.01, wobble: 1 }, { fade: 1e-300 }, { fade: 0.5, width: 40 },
    { path: [[-3, 0, 1e300], [3, 0, -1e300]] }, { path: [[-1e300, 0, 0], [1e300, 0, 0]] }, { from: [1e-200, 3e-200, 1e-200], path: [[1e300, 0, 0], [0, 1, 0]] },
    { path: [[0, 0, 0], [0, 0, 1], [1e-5, 0, 0], [0, 0, 3]] }, { path: [[0, 0, 0], [2, 0, 0], [0, 0, 0], [2, 0, 0]], wobble: 1 },
  ];
  const detail = odd.flatMap((over) => [{ ...fold, ...over }, (({ from: _, ...s }) => s)({ ...fold, ...over })]);
  detail.push(...[1e-300, 1e308, 50].map((edge) => ({ kind: "panel", from: "+z", path: square(3), height: 1, edge })));
  const { lines, skipped, weights, mesh, refined } = place(ball, detail, { level: 2, maxTriangles: 30_000 });
  expect(refined.indices.length / 3).toBeLessThanOrEqual(30_000);
  expect(lines.filter((l) => l === null)).toHaveLength(skipped.length);
  expect(skipped.length).toBeLessThan(detail.length / 2);
  for (const list of [...lines.filter(Boolean), weights.w, weights.rim, mesh.positions]) expect(list.every(Number.isFinite)).toBe(true);
  expect(weights.w.every((w) => w >= 0 && w <= 1)).toBe(true);
});

describe("a line shorter than a step between its points", () => {
  const plate = box([40, 40, 20], [4, 4, 2]);
  // 2 × `half` long, with its middle at `[x, y]`. There is a mesh vertex at [0, 0].
  const short = (kind, width, half, fade, [x, y] = [0, 0], middle = []) => place(plate, [{ kind, from: "+z", path: [[x - half, y, 0], ...middle, [x + half, y, 0]], width, [kind === "fold" ? "depth" : "height"]: 0.5, fade }]);
  const peak = ({ weights }) => Math.max(0, ...weights.w);
  const shifts = [[0.13, 0.31], [1.7, -0.45], [-2.21, 3.3], [4.4, 1.09], [-0.77, -2.6], [3.05, 0.52], [-4.9, -1.36], [0.6, 4.18]];

  it("is at full strength in its middle", () => {
    for (const kind of ["fold", "soft"]) for (const fade of [0, 0.4, 0.5]) for (const half of [0.01, 0.1, 0.2, 0.3, 0.7, 1.2]) for (const middle of [[], [[-0.9 * half, 0, 0]]]) {
      const { of, mesh, weights } = short(kind, 4, half, fade, [0, 0], middle);
      expect(weights.idle).toEqual([]);
      const reached = [...of(0)].filter(([v]) => len(at(mesh.positions, v).slice(0, 2)) < 0.2).map(([, { w }]) => w);
      expect(Math.max(...reached), `${kind} ${fade} ${half}`).toBeGreaterThan(0.95);
    }
  });

  it("shows wherever it lies when it does not fade, or is a quarter as long as it is wide", () => {
    for (const kind of ["fold", "soft"]) for (const width of [1, 4, 8]) for (const shift of shifts) {
      for (const half of [0.01, 0.1, 0.5]) expect(peak(short(kind, width, half, 0, shift)), `${kind} ${width} ${half} ${shift}`).toBeGreaterThan(0.9);
      for (const fade of [0.4, 0.5]) expect(peak(short(kind, width, width / 8, fade, shift)), `${kind} ${width} ${fade} ${shift}`).toBeGreaterThan(0.3);
    }
  });

  it("is left out whole and told of when it fades and lies between vertices, never drawn faintly", () => {
    let left = 0;
    for (const kind of ["fold", "soft"]) for (const shift of shifts) {
      const { weights } = short(kind, 8, 0.1, 0.5, shift);
      if (weights.idle.length > 0) { left++; expect(weights.vertex).toHaveLength(0); } else expect(peak({ weights })).toBeGreaterThanOrEqual(0.25);
    }
    expect(left).toBeGreaterThan(4);
  });

  it("is drawn on a coarse cage, however much wider and flatter the mesh makes it", () => {
    const coarse = box([200, 200, 60], [2, 2, 1]);
    for (const fade of [0, 0.4]) for (const [x, y] of [[1.3, 1.1], [10, 10], [-31, 17]]) {
      const { weights } = place(coarse, [{ kind: "fold", from: "+z", path: [[x, y, 0], [x + 0.54, y, 0]], width: 0.6, depth: 0.5, fade }], { tier: "preview" });
      expect(weights.idle).toEqual([]);
      expect(peak({ weights })).toBeGreaterThan(0);
    }
  });

  it("is not too small because a panel or a deeper fold covers it", () => {
    const line = { kind: "fold", from: "+z", path: [[-3, 0.3, 0], [3, 0.3, 0]], width: 3, depth: 0.2 };
    const panel = { kind: "panel", from: "+z", path: [[-8, -8, 0], [8, -8, 0], [8, 8, 0], [-8, 8, 0]], height: 1, edge: 1 };
    expect(place(plate, [line, panel, { ...line, depth: 2, width: 6 }]).weights.idle).toEqual([]);
  });
});

it("a stroke that was skipped keeps its place in the weights, empty", () => {
  const { weights } = place(ball, [{ ...fold, path: [[90, 0, 0], [0, 0, 0]] }, fold, { kind: "panel", from: "+z", path: square(3), height: 1 }]);
  expect(weights.count).toBe(3);
  expect([...weights.kind]).toEqual([1, 1, 2]);
  expect(weights.start[1]).toBe(0);
  expect(weights.start[2]).toBeGreaterThan(0);
  expect(weights.start[3]).toBe(weights.vertex.length);
});
