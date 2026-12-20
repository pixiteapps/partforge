// The damped many-way blend (`damped: true` on union / intersect / subtract): the
// value m − k/4 · sqrt(Σ hᵢ⁴) instead of m − k/4 · Σ hᵢ², so n overlapping children
// move the surface by k/4 · sqrt(n − 1), not k/4 · (n − 1). Two children are the
// plain blend bit for bit; the plain opcodes keep their bytes.
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import { unionN, intersectN, unionD, intersectD } from "../src/framework/geometry/implicit/primitives.js";
import { validateImplicit } from "../src/framework/domains/organic/index.js";
import { implicitDistance } from "../src/framework/geometry/polygon.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { lowerSpec } from "../src/framework/geometry/implicit/ir.js";
import { blockDecision, fullDecision } from "../src/framework/geometry/implicit/interval.js";
import { emitProgram, evalBatch, OP } from "../src/framework/geometry/implicit/program.js";
import { evalReference } from "../src/framework/geometry/implicit/reference.js";
import { DAMPED } from "./fixtures/implicit-damped-trees.js";

/** The opcodes a program runs, in order (walks the same layouts programOps reads). */
function opcodes(prog) {
  const ops = [];
  let pc = 2;
  for (;;) {
    const op = prog[pc];
    ops.push(op);
    switch (op) {
      case OP.END: return ops;
      case OP.XFORM: case OP.XDIR: pc += 15; break;
      case OP.PRIM: case OP.WARP: pc += 5 + prog[pc + 4]; break;
      case OP.UNION: case OP.INTER: case OP.UNION_D: case OP.INTER_D: pc += 4 + prog[pc + 3]; break;
      case OP.NEG: case OP.SANITIZE: case OP.CONST: pc += 3; break;
      default: throw new Error(`test walker: opcode ${op} not expected here`);
    }
  }
}

const spheres = (n, step = 0) => Array.from({ length: n }, (_, i) => ({ kind: "sphere", r: 1, at: [i * step, 0, 0] }));

describe("damped blend: the scalar rule", () => {
  it("unionD equals unionN for two children", () => {
    for (const [a, b, k] of [[0.3, 1.1, 2], [-4, -3.5, 8], [5, 5, 3], [0, 9, 3]])
      expect(unionD(Float64Array.of(a, b), 2, k)).toBe(unionN(Float64Array.of(a, b), 2, k));
  });
  it("intersectD equals intersectN for two children", () => {
    for (const [a, b, k] of [[0.3, 1.1, 2], [-4, -3.5, 8], [5, 5, 3], [0, 9, 3]])
      expect(intersectD(Float64Array.of(a, b), 2, k)).toBe(intersectN(Float64Array.of(a, b), 2, k));
  });
  it("unionD with k = 0 or one child is the minimum", () => {
    expect(unionD(Float64Array.of(2, 1, 3), 3, 0)).toBe(1);
    expect(unionD(Float64Array.of(2), 1, 4)).toBe(2);
  });
  it("n equal children move by k/4 · sqrt(n − 1)", () => {
    const n = 10, k = 8;
    expect(unionD(new Float64Array(n).fill(1), n, k)).toBeCloseTo(1 - (k / 4) * Math.sqrt(n - 1), 12);
  });
  it("intersectD mirrors unionD", () => {
    const v = [0.4, 1.2, 2.0, 0.9];
    expect(intersectD(Float64Array.from(v), 4, 3)).toBe(-unionD(Float64Array.from(v.map((x) => -x)), 4, 3));
  });
  it("a two-child damped union equals the plain one on a sampled grid", () => {
    const kids = [{ kind: "sphere", r: 4 }, { kind: "capsule", a: [2, 0, 0], b: [9, 3, -1], r: 2 }];
    const plain = implicitDistance({ kind: "union", k: 3, children: kids });
    const damped = implicitDistance({ kind: "union", k: 3, damped: true, children: kids });
    for (let x = -8; x <= 12; x += 1.25) for (let y = -6; y <= 6; y += 1.5) for (let z = -6; z <= 6; z += 1.5)
      expect(damped(x, y, z)).toBe(plain(x, y, z));
  });
});

describe("damped blend: the grammar", () => {
  it("`damped` must be a boolean", () => {
    // validateImplicit throws one ImplicitSpecError listing every issue.
    expect(() => validateImplicit({ root: { kind: "union", k: 2, damped: 1, children: [{ kind: "sphere", r: 1 }] } }))
      .toThrow("root.damped: must be true or false");
  });
  it("intersect and subtract take it too", () => {
    for (const kind of ["intersect", "subtract"])
      expect(() => validateImplicit({ root: { kind, k: 2, damped: true, children: spheres(2, 0.5) } })).not.toThrow();
  });
});

describe("damped blend: the compiled program", () => {
  const prog = (root) => { const c = lowerSpec({ root }, { images: new Map() }); return emitProgram(c, fullDecision(c)); };
  it("a plain union's program bytes do not change, and a damped one's differ", () => {
    const plain = prog({ kind: "union", k: 2, children: spheres(3, 0.5) });
    const off = prog({ kind: "union", k: 2, damped: false, children: spheres(3, 0.5) });
    const damped = prog({ kind: "union", k: 2, damped: true, children: spheres(3, 0.5) });
    expect(Array.from(off)).toEqual(Array.from(plain));
    expect(opcodes(plain)).toContain(OP.UNION);
    expect(opcodes(plain)).not.toContain(OP.UNION_D);
    expect(opcodes(damped)).toContain(OP.UNION_D);
    expect(opcodes(damped)).not.toContain(OP.UNION);
    expect(Array.from(damped)).not.toEqual(Array.from(plain));
  });
  it("intersect and subtract emit INTER_D when damped", () => {
    for (const kind of ["intersect", "subtract"]) {
      const ops = opcodes(prog({ kind, k: 2, damped: true, children: spheres(3, 0.5) }));
      expect(ops).toContain(OP.INTER_D);
      expect(ops).not.toContain(OP.INTER);
    }
  });
  it("a damped node with k = 0 emits the plain opcode", () => {
    expect(opcodes(prog({ kind: "union", damped: true, children: spheres(3, 0.5) }))).toContain(OP.UNION);
  });
  it("the new opcodes are 16 and 17", () => {
    expect([OP.UNION_D, OP.INTER_D]).toEqual([16, 17]);
  });
});

describe("damped blend: the program against the reference evaluator", () => {
  // More than two children, so a swapped UNION_D / INTER_D dispatch in runProgram (or one
  // running the plain blend) differs from the reference; subtract is INTER_D over negated
  // cutters. The full program on random points, and pruned programs inside their balls
  // (where a pruned program is exact), as test/implicit-program.test.js holds every tree.
  let seed = 23;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (const [name, op] of [["union5", OP.UNION_D], ["intersect4", OP.INTER_D], ["subtract5", OP.INTER_D]]) {
    it(`${name}: evalBatch matches evalReference`, () => {
      const c = lowerSpec(DAMPED[name], { images: new Map() });
      const full = emitProgram(c, fullDecision(c));
      expect(opcodes(full)).toContain(op);
      const N = 1000, X = new Float64Array(N), Y = new Float64Array(N), Z = new Float64Array(N), out = new Float64Array(N);
      for (let i = 0; i < N; i++) { X[i] = rnd() * 10; Y[i] = rnd() * 6; Z[i] = rnd() * 4; }
      evalBatch(full, c.textures, X, Y, Z, out);
      for (let i = 0; i < N; i++) expect(out[i]).toBe(evalReference(c, X[i], Y[i], Z[i]));
      // Not vacuous: the points reach inside and outside.
      expect(out.some((v) => v < 0) && out.some((v) => v > 0)).toBe(true);
      for (let b = 0; b < 30; b++) {
        const cx = rnd() * 6, cy = rnd() * 4, cz = rnd() * 3, r = 1 + Math.abs(rnd()) * 2;
        const prog = emitProgram(c, blockDecision(c, cx, cy, cz, r).dec);
        const M = 64;
        for (let i = 0; i < M; i++) {
          const dx = rnd(), dy = rnd(), dz = rnd(), l = Math.hypot(dx, dy, dz) || 1, t = (Math.abs(rnd()) * r) / l;
          X[i] = cx + dx * t; Y[i] = cy + dy * t; Z[i] = cz + dz * t;
        }
        evalBatch(prog, c.textures, X.subarray(0, M), Y.subarray(0, M), Z.subarray(0, M), out);
        for (let i = 0; i < M; i++) expect(out[i]).toBe(evalReference(c, X[i], Y[i], Z[i]));
      }
    });
  }
});

describe("damped blend: bounds", () => {
  it("interval pass: a damped node's lo is lowered by sqrt(kept − 1) · k/4", () => {
    const c = lowerSpec({ root: { kind: "union", k: 4, damped: true, children: spheres(5) } }, { images: new Map() });
    const r = 0.5, { lo, dec } = blockDecision(c, 0, 0, 0, r);
    expect(dec.kids.every((d) => d !== null)).toBe(true);
    // Every child is the unit sphere at the origin: its lo over the ball is −1 − r.
    expect(lo).toBe(-1 - r - 2);
  });
  it("interval pass: a plain node's lo is still lowered by (kept − 1) · k/4", () => {
    const c = lowerSpec({ root: { kind: "union", k: 4, children: spheres(5) } }, { images: new Map() });
    expect(blockDecision(c, 0, 0, 0, 0.5).lo).toBe(-1 - 0.5 - 4);
  });
  it("box pad: a damped union pads by sqrt(n − 1) · k/4 / G0", () => {
    const c = lowerSpec({ root: { kind: "union", k: 4, damped: true, children: spheres(5) } }, { images: new Map() });
    expect(c.bounds.max[0]).toBe(1 + 2);
    expect(lowerSpec({ root: { kind: "union", k: 4, children: spheres(5) } }, { images: new Map() }).bounds.max[0]).toBe(1 + 4);
  });
});

describe("damped blend: meshing", () => {
  let k;
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    k = createManifoldKernel(wasm, { quality: "preview" });
  });
  it("a damped union of 40 overlapping spheres stays inside its box and far below the summed one", () => {
    const children = Array.from({ length: 40 }, (_, i) => ({ kind: "sphere", r: 5, at: [i * 0.5, 0, 0] }));
    const spec = (damped) => ({ preview: 1, root: { kind: "union", k: 8, damped, children } });
    const vol = (damped) => k.implicit(spec(damped)).volume();
    expect(vol(true)).toBeLessThan(vol(false) * 0.5);
    // The mesh lies inside the lowered box, so a box pad that is too tight would fail here.
    const { bounds } = lowerSpec(spec(true), { images: new Map() });
    const box = k.implicit(spec(true)).boundingBox();
    for (let d = 0; d < 3; d++) {
      expect(box.min[d]).toBeGreaterThanOrEqual(bounds.min[d]);
      expect(box.max[d]).toBeLessThanOrEqual(bounds.max[d]);
    }
  });
});
