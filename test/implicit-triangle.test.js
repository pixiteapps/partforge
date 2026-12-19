// The `triangle` node: every point within r of the triangle a b c — the exact
// unsigned distance to the triangle, less r (PRIM.TRIANGLE = 9).
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import { validateImplicit } from "../src/framework/domains/organic/index.js";
import { implicitDistance } from "../src/framework/geometry/polygon.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { compileImplicit } from "../src/framework/geometry/implicit/compile.js";
import { PRIM } from "../src/framework/geometry/implicit/primitives.js";
import { fullDecision } from "../src/framework/geometry/implicit/interval.js";
import { emitProgram, evalBatch } from "../src/framework/geometry/implicit/program.js";
import { TRIANGLE } from "./fixtures/implicit-triangle-trees.js";

const tri = { kind: "triangle", a: [0, 0, 0], b: [10, 0, 0], c: [0, 10, 0], r: 1 };
// A second triangle in general position (no edge on an axis, an obtuse corner).
const skew = { kind: "triangle", a: [-3, 1, 2], b: [7, -2, 5], c: [1, 6, -3], r: 0.75 };

let seed = 11;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

/** Points of the triangle on a barycentric grid of `steps` divisions per edge. */
function sampleTriangle({ a, b, c }, steps = 200) {
  const pts = [];
  for (let i = 0; i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
    const u = i / steps, v = j / steps;
    pts.push([0, 1, 2].map((d) => a[d] + u * (b[d] - a[d]) + v * (c[d] - a[d])));
  }
  return pts;
}

/** A seeded point in the triangle's box padded by `pad`. */
function pointNear({ a, b, c }, pad) {
  return [0, 1, 2].map((d) => {
    const lo = Math.min(a[d], b[d], c[d]) - pad, hi = Math.max(a[d], b[d], c[d]) + pad;
    return lo + rnd() * (hi - lo);
  });
}

describe("triangle: the distance", () => {
  it("is PRIM.TRIANGLE = 9", () => {
    expect(PRIM.TRIANGLE).toBe(9);
  });
  it("distance: above the face, off an edge, off a corner, inside", () => {
    const d = implicitDistance(tri);
    expect(d(2, 2, 5)).toBeCloseTo(4, 12);      // face
    expect(d(5, -3, 0)).toBeCloseTo(2, 12);     // edge ab
    expect(d(-3, -4, 0)).toBeCloseTo(4, 12);    // corner a
    expect(d(2, 2, 0)).toBeCloseTo(-1, 12);     // on the triangle
    expect(d(6, 6, 0)).toBeCloseTo(Math.SQRT2 - 1, 12);   // edge bc, in the plane
    expect(d(0, 12, -2)).toBeCloseTo(Math.sqrt(8) - 1, 12);  // corner c, off the plane
  });
  it("matches a brute-force nearest point on 2,000 seeded points", () => {
    for (const t of [tri, skew]) {
      const d = implicitDistance(t), samples = sampleTriangle(t);
      let worst = 0;
      for (let n = 0; n < 1000; n++) {
        const [x, y, z] = pointNear(t, 6);
        let best = Infinity;
        for (const s of samples) {
          const dx = x - s[0], dy = y - s[1], dz = z - s[2], q = dx * dx + dy * dy + dz * dz;
          if (q < best) best = q;
        }
        worst = Math.max(worst, Math.abs(d(x, y, z) - (Math.sqrt(best) - t.r)));
      }
      expect(worst).toBeLessThan(0.06);
    }
  });
  it("is 1-Lipschitz on 2,000 seeded point pairs", () => {
    for (const t of [tri, skew]) {
      const d = implicitDistance(t);
      for (let n = 0; n < 1000; n++) {
        const p = pointNear(t, 6);
        // Every other pair is close (a step under 1 mm), the rest anywhere in the box.
        const q = n % 2 ? p.map((v) => v + (rnd() * 2 - 1) * 0.5) : pointNear(t, 6);
        const dist = Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
        expect(Math.abs(d(...p) - d(...q))).toBeLessThanOrEqual(dist + 1e-9);
      }
    }
  });
});

describe("triangle: placed through a frame", () => {
  it("frame and at move the corners: (2,−1,1), (2,5,1), (−4,−1,1) in the world", () => {
    const c = compileImplicit(TRIANGLE.framed);
    const prog = emitProgram(c, fullDecision(c));
    const pts = [
      [[0, 0, 4], 2],                  // above the face (the plane z = 1): 3, less r
      [[0, 0, 1], -1],                 // on the triangle
      [[5, 2, 1], 2],                  // off the edge x = 2, in the plane: 3, less r
      [[-7, -5, 1], 4],                // off the corner (−4, −1): 3-4-5, less r
      [[2, 8, -3], 4],                 // off the corner (2, 5, 1): 0-3-4-5, less r
    ];
    const X = Float64Array.from(pts, (p) => p[0][0]), Y = Float64Array.from(pts, (p) => p[0][1]), Z = Float64Array.from(pts, (p) => p[0][2]);
    const out = new Float64Array(pts.length);
    evalBatch(prog, c.textures, X, Y, Z, out);
    pts.forEach(([, want], i) => expect(out[i]).toBeCloseTo(want, 9));
  });
});

describe("triangle: the grammar", () => {
  it("a zero-area triangle is a spec error naming the node", () => {
    // validateImplicit throws one ImplicitSpecError listing every issue.
    for (const bad of [{ ...tri, b: [0, 0, 0] }, { ...tri, c: [20, 0, 0] }, { ...tri, b: [0, 0, 0], c: [0, 0, 0] }])
      expect(() => validateImplicit({ root: bad })).toThrow("root: a triangle needs three corners that are not in a line");
    expect(() => validateImplicit({ root: { kind: "union", children: [{ kind: "sphere", r: 1 }, { ...tri, c: [5, 0, 0] }] } }))
      .toThrow("root.children[1]: a triangle needs three corners that are not in a line");
  });
  it("a sliver triangle that is not in a line is accepted", () => {
    expect(() => validateImplicit({ root: { ...tri, c: [5, 1e-3, 0] } })).not.toThrow();
  });
  it("needs a, b, c and r > 0", () => {
    expect(() => validateImplicit({ root: { kind: "triangle", a: [0, 0, 0], b: [1, 0, 0], r: 1 } })).toThrow("root.c: required");
    expect(() => validateImplicit({ root: { ...tri, r: 0 } })).toThrow("root.r: must be a number > 0");
    expect(() => validateImplicit({ root: { ...tri, a: [0, 0] } })).toThrow("root.a: must be [x, y, z]");
  });
});

describe("triangle: bounds and thickness", () => {
  it("reports its thickness as 2r", () => {
    expect(compileImplicit({ root: tri }).thin).toBe(2);
    expect(compileImplicit({ root: skew }).thin).toBe(1.5);
  });
  it("bounds the three corners padded by r", () => {
    expect(compileImplicit({ root: tri }).bounds).toEqual({ min: [-1, -1, -1], max: [11, 11, 1] });
  });
});

describe("triangle: meshing", () => {
  let k;
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    k = createManifoldKernel(wasm, { quality: "preview" });
  });
  it("meshes to a slab of the right size", () => {
    const s = k.implicit({ preview: 0.5, root: tri });
    expect(s.boundingBox().min.map((v) => Math.round(v))).toEqual([-1, -1, -1]);
    expect(s.volume()).toBeGreaterThan(50 * 2 * 0.95);   // area 50 × thickness 2, plus the rounded rim
  });
});
