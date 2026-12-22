// The damped many-way blend (`damped: true` on union / intersect / subtract): the partition
// blend (0.230). The union is the f solving Σ max(0, 1 − (vᵢ − f)/c)² = 1 with
// c = DAMPED_WIDTH · k = (2 + √2)/4 · k, solved in closed form over the sorted gaps. It is
// C¹ where children tie (the plain blend's gradient jumps there), |∇f| ≤ maxᵢ |∇vᵢ|, the same bits in
// any child order, and a child c or more above the minimum adds exactly 0, so the interval
// pass prunes at c. n tied children sink c · (1 − 1/√n); two sink k/4 as the plain blend's
// do, and two children differ from the plain blend by up to 0.011k. The plain opcodes keep
// their bytes.
import { beforeAll, describe, it, expect } from "vitest";
import Module from "manifold-3d";
import { unionN, intersectN, unionD, intersectD, dampedMaxSink, DAMPED_WIDTH } from "../src/framework/geometry/implicit/primitives.js";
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
  const U = (vals, k) => unionD(Float64Array.from(vals), vals.length, k);
  it("DAMPED_WIDTH is the double nearest (2 + √2)/4, so two tied children sink exactly k/4", () => {
    expect(DAMPED_WIDTH).toBe((2 + Math.SQRT2) / 4);
    for (const k of [1, 3, 6, 8]) expect(U([0, 0], k)).toBe(-k / 4);
    expect(U([2, 2], 6)).toBe(2 - 1.5);
  });
  it("with k = 0, or one child, it is the minimum; one child within c returns it exactly", () => {
    expect(unionD(Float64Array.of(2, 1, 3), 3, 0)).toBe(1);
    expect(unionD(Float64Array.of(2), 1, 4)).toBe(2);
    expect(Object.is(unionD(Float64Array.of(-0), 1, 4), -0)).toBe(true);
    // Every other child at least c above the minimum: the minimum itself.
    const k = 4, c = k * DAMPED_WIDTH;
    expect(U([0.7, 0.7 + c, 9, 0.7 + 2 * c], k)).toBe(0.7);
    expect(intersectD(Float64Array.of(0.7, 0.7 - c, -9), 3, k)).toBe(0.7);
  });
  it("a child at least c above the minimum adds exactly 0; just under c it lowers the value", () => {
    const k = 5, c = k * DAMPED_WIDTH;
    for (const base of [[0, 0.4], [1, 1, 1.3], [-2, -1.5, -1, -0.2]]) {
      const m = Math.min(...base), without = U(base, k);
      for (const extra of [m + c, m + c * (1 + 1e-15), m + c + 1, 1e300, Infinity]) expect(U([...base, extra], k)).toBe(without);
      // One more child at the minimum does lower it.
      expect(U([...base, m], k)).toBeLessThan(without);
    }
    expect(U([0, c * 0.99], k)).toBeLessThan(0);
    expect(U([0, c], k)).toBe(0);
  });
  it("n = 2: within 0.011k of the plain blend, the same at the tie and past the reach", () => {
    for (const k of [2, 6]) {
      let worst = 0;
      for (let i = 0; i <= 4000; i++) {
        const d = (i / 2000) * k;
        worst = Math.max(worst, Math.abs(U([0, d], k) - unionN(Float64Array.of(0, d), 2, k)));
      }
      expect(worst / k).toBeLessThan(0.011);
      expect(worst / k).toBeGreaterThan(0.01);   // it does differ: not the plain blend
    }
    expect(U([0, 7], 6)).toBe(unionN(Float64Array.of(0, 7), 2, 6));
  });
  it("solves its defining equation: matches a bisection over every child, 3 to 12 untied children", () => {
    // An independent solver: Σ max(0, 1 − (vᵢ − f)/c)² − 1 rises with f, is ≥ 0 at f = min v
    // and −1 at f = min v − c, so bisection on [m − c, m] finds the root, reading every child.
    const bisect = (v, c) => {
      const m = Math.min(...v);
      const g = (f) => v.reduce((s, x) => { const h = 1 - (x - f) / c; return h > 0 ? s + h * h : s; }, -1);
      let lo = m - c, hi = m;
      for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (g(mid) > 0) hi = mid; else lo = mid; }
      return (lo + hi) / 2;
    };
    let seed = 11;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    let checked = 0, nearC = 0;
    for (let t = 0; t < 20000; t++) {
      const n = 3 + Math.floor(rnd() * 10), k = 0.25 + rnd() * 10, c = k * DAMPED_WIDTH, m = (rnd() - 0.5) * 50;
      // Gaps spread over [0, 1.2c], some pinned just around c (in and out of reach) and around
      // the other children's root, never two equal: an untied set.
      const v = [m];
      for (let i = 1; i < n; i++) {
        const r = rnd();
        const gap = r < 0.15 ? c * (1 - 1e-9 * rnd()) : r < 0.25 ? c * (1 + 1e-9 * rnd()) : r < 0.35 ? c * (0.95 + 0.05 * rnd()) : 1.2 * c * rnd();
        if (gap > 0.9 * c && gap < 1.1 * c) nearC++;
        v.push(m + gap);
      }
      if (new Set(v).size !== n) continue;
      const f = U(v, k), b = bisect(v, c);
      expect(Math.abs(f - b), JSON.stringify({ v, k })).toBeLessThanOrEqual(1e-12 * (c + Math.abs(m)));
      expect(Math.abs(intersectD(Float64Array.from(v.map((x) => -x)), n, k) + b)).toBeLessThanOrEqual(1e-12 * (c + Math.abs(m)));
      checked++;
    }
    expect(checked).toBeGreaterThan(19000);
    expect(nearC).toBeGreaterThan(10000);
  });
  it("a gap admitted a rounding below the last y leaves the value within a few ulps of c", () => {
    // Each 8.535533905932736 is an ulp or so under c = 8.535533905932738. The last one is
    // admitted (under the previous y) and the new y lands below it. The exact blend is
    // −5.5e-31; the solve gives −3.6e-15, two ulps of c: inside dampedMaxSink's guard,
    // the same in any order, and with no jump where the gap stops being admitted.
    const k = 10, c = k * DAMPED_WIDTH, g = 8.535533905932736, ulp = 2 ** -49, guard = 16 * 2 ** -50 * c;
    const f = U([0, g, g, g], k);
    expect(f).toBeLessThanOrEqual(0);
    expect(f).toBeGreaterThan(-4 * ulp);
    expect(4 * ulp).toBeLessThan(guard);
    for (const v of [[g, 0, g, g], [g, g, 0, g], [g, g, g, 0]]) expect(U(v, k)).toBe(f);
    expect(intersectD(Float64Array.of(0, -g, -g, -g), 4, k)).toBe(-f);
    for (let i = -20; i <= 20; i++) expect(Math.abs(U([0, g, g, c + i * ulp], k) - U([0, g, g], k))).toBeLessThan(guard);
  });
  it("n tied children sink c · (1 − 1/√n), never more than c", () => {
    const k = 8, c = k * DAMPED_WIDTH;
    for (const n of [2, 3, 5, 10, 64]) {
      expect(unionD(new Float64Array(n).fill(1), n, k)).toBeCloseTo(1 - c * (1 - 1 / Math.sqrt(n)), 12);
      expect(unionD(new Float64Array(n).fill(1), n, k)).toBeGreaterThan(1 - c);
    }
    // Three tied children sink 0.361k (the old damped rule: 0.354k; the plain one: 0.5k).
    expect(-U([0, 0, 0], 1)).toBeCloseTo(0.3608, 4);
  });
  it("the same bits in any child order, ties and signed zeros included", () => {
    const sets = [[0.3, 1.1, -0.2, 0.9, 2.5], [1, 1, 1, 1.0000001], [-0, 0, 0.5], [0, -0, 0.5], [3, -1, 2, -1, 0.25, 7, -0.75], [5, 5]];
    const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
    for (const set of sets) for (const k of [0.5, 3, 9]) {
      const u0 = U(set, k), i0 = intersectD(Float64Array.from(set), set.length, k);
      for (const p of perms(set)) {
        expect(Object.is(U(p, k), u0)).toBe(true);
        expect(Object.is(intersectD(Float64Array.from(p), p.length, k), i0)).toBe(true);
      }
    }
  });
  it("intersectD mirrors unionD", () => {
    const v = [0.4, 1.2, 2.0, 0.9];
    expect(intersectD(Float64Array.from(v), 4, 3)).toBe(-unionD(Float64Array.from(v.map((x) => -x)), 4, 3));
  });
  it("never rises above the minimum, and is monotone in every child", () => {
    let seed = 5;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let t = 0; t < 20000; t++) {
      const n = 1 + Math.floor(rnd() * 9), k = 0.5 + rnd() * 8, v = Array.from({ length: n }, () => rnd() * k * 1.5 - k);
      const f = U(v, k);
      expect(f).toBeLessThanOrEqual(Math.min(...v));
      const j = Math.floor(rnd() * n), up = v.slice();
      up[j] += rnd() * k * 0.2;
      expect(U(up, k)).toBeGreaterThanOrEqual(f);
    }
  });
  it("|∇f| ≤ 1 (sampled: up to 9 unit-gradient children within 0.6k)", () => {
    let seed = 7;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const unit = () => { const a = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = Math.hypot(...a); return a.map((x) => x / l); };
    const k = 6, h = 1e-6;
    let worst = 0;
    for (let t = 0; t < 20000; t++) {
      const n = 2 + Math.floor(rnd() * 8), G = [], c = [];
      for (let i = 0; i < n; i++) { G.push(unit()); c.push(rnd() * k * 0.6); }
      const f = (p) => U(G.map((g, i) => g[0] * p[0] + g[1] * p[1] + g[2] * p[2] + c[i]), k);
      const gr = [0, 1, 2].map((a) => { const p = [0, 0, 0], q = [0, 0, 0]; p[a] = h; q[a] = -h; return (f(p) - f(q)) / (2 * h); });
      worst = Math.max(worst, Math.hypot(...gr));
    }
    expect(worst).toBeLessThan(1 + 1e-6);
    expect(worst).toBeGreaterThan(0.99);   // not vacuous
  });
});

describe("damped blend: smooth where children tie", () => {
  // The angle between the field's normals 0.005 mm either side of a tie plane (central
  // differences, e = 1e-5). The plain blend's gradient jumps there whenever a third child is
  // within k; the damped blend's is continuous, so the normal turns by almost nothing.
  const turn = (f, p, axis) => {
    const grad = (q) => [0, 1, 2].map((a) => {
      const e = 1e-5, hi = q.slice(), lo = q.slice();
      hi[a] += e; lo[a] -= e;
      return (f(...hi) - f(...lo)) / (2 * e);
    });
    const a = p.slice(), b = p.slice();
    a[axis] -= 0.005; b[axis] += 0.005;
    const ga = grad(a), gb = grad(b);
    const dot = ga.reduce((s, x, i) => s + x * gb[i], 0) / (Math.hypot(...ga) * Math.hypot(...gb));
    return (Math.acos(Math.min(1, dot)) * 180) / Math.PI;
  };
  it("three planes (x, −x, y + 1, k = 6): under 1°, where the plain blend turns 90°", () => {
    const f = (fn) => (x, y) => fn(Float64Array.of(x, -x, y + 1), 3, 6);
    const at = (fn) => turn((x, y) => f(fn)(x, y), [0, 0, 0], 0);
    expect(at(unionD)).toBeLessThan(1);
    expect(at(unionN)).toBeGreaterThan(80);
  });
  it("three spheres, on the tie plane of two (implicitDistance): under 1°, where the plain blend kinks", () => {
    const kids = [{ kind: "sphere", r: 5, at: [-4, 0, 0] }, { kind: "sphere", r: 5, at: [4, 0, 0] }, { kind: "sphere", r: 5, at: [0, 6, 0] }];
    const damped = implicitDistance({ kind: "union", k: 6, damped: true, children: kids });
    const plain = implicitDistance({ kind: "union", k: 6, children: kids });
    // Points on x = 0 where the two tied spheres are the minimum and the third is within k.
    for (const p of [[0, 1, 3], [0, -1, 4], [0, 0.5, -2]]) {
      expect(turn(damped, p, 0)).toBeLessThan(1);
      expect(turn(plain, p, 0)).toBeGreaterThan(10);
    }
    // And on the tie plane of all three (a corner of the triangle's symmetry): still smooth.
    const tri = [0, 1, 2].map((i) => ({ kind: "sphere", r: 5, at: [6 * Math.cos((2 * Math.PI * i) / 3), 6 * Math.sin((2 * Math.PI * i) / 3), 0] }));
    const d3 = implicitDistance({ kind: "union", k: 6, damped: true, children: tri });
    expect(turn(d3, [0, 0, 2], 1)).toBeLessThan(1);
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
  for (const [name, op] of [["union2", OP.UNION_D], ["union3", OP.UNION_D], ["union5", OP.UNION_D], ["union12", OP.UNION_D], ["intersect4", OP.INTER_D], ["subtract5", OP.INTER_D]]) {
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

describe("damped blend: k = 0", () => {
  // With k = 0 a damped node emits the plain opcode (program.js), and the reference evaluator
  // takes the same route, so the two agree to the sign of zero. At the origin the sphere reads
  // +0 and the subtract −0 (its negated cutter): the plain first-wins minimum keeps whichever
  // comes first, where Math.min would always give −0.
  const A = { kind: "sphere", r: 1, at: [-1, 0, 0] };
  const I = { kind: "subtract", children: [{ kind: "box", size: [10, 10, 10] }, { kind: "sphere", r: 1, at: [1, 0, 0] }] };
  for (const [name, children, want] of [["+0 first", [A, I], 0], ["−0 first", [I, A], -0]]) {
    it(`program and reference agree bit for bit (${name})`, () => {
      const c = lowerSpec({ root: { kind: "union", damped: true, children } }, { images: new Map() });
      const out = new Float64Array(1);
      evalBatch(emitProgram(c, fullDecision(c)), c.textures, Float64Array.of(0), Float64Array.of(0), Float64Array.of(0), out);
      expect(Object.is(out[0], want)).toBe(true);
      expect(Object.is(evalReference(c, 0, 0, 0), want)).toBe(true);
    });
  }
});

describe("damped blend: bounds", () => {
  // The sink the evaluator itself takes with n tied children: what every bound must cover.
  const evaluated = (n, k) => Math.max(-unionD(new Float64Array(n), n, k), intersectD(new Float64Array(n), n, k));
  let seed = 41;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Two bounds that must hold bit for bit yet stay tight: over the evaluated sink, by under 1e-9 k.
  const covers = (bound, sink, k) => { expect(bound).toBeGreaterThanOrEqual(sink); expect(bound - sink).toBeLessThan(1e-9 * k); };

  it("three tied children at k = 1.367: the bound is not below the evaluated sink", () => {
    // c · (1 − 1/√n) alone is 0.4931508694178456 here, two ulps under the evaluated sink, so
    // the interval pass could give lo > 0 (and cull the block) where the field is below 0.
    const k = 1.367, t = 0.49315086941784564;
    expect(k * DAMPED_WIDTH * (1 - 1 / Math.sqrt(3))).toBeLessThan(evaluated(3, k));
    covers(dampedMaxSink(3, k), evaluated(3, k), k);
    expect(unionD(Float64Array.of(t, t, t), 3, k)).toBeLessThan(0);
    expect(t - dampedMaxSink(3, k)).toBeLessThanOrEqual(unionD(Float64Array.of(t, t, t), 3, k));
  });
  it("dampedMaxSink covers every evaluated sink: tied, nearly tied, spread and near-c gaps, 1 to 100 children", () => {
    const bad = [];
    for (let t = 0; t < 40000; t++) {
      const n = t % 40 === 0 ? 100 : 1 + Math.floor(rnd() * 16), k = 10 ** (rnd() * 6 - 3), c = k * DAMPED_WIDTH;
      const tied = 1 + Math.floor(rnd() * n), mode = t % 4;
      const gaps = Float64Array.from({ length: n }, (_, i) => (i < tied ? 0 : mode === 0 ? c * rnd() * 1e-15 : mode === 1 ? c * rnd() * 1.1 : mode === 2 ? c * (1 - 1e-15 * Math.floor(rnd() * 5)) : c * 2));
      const bound = dampedMaxSink(n, k), su = -unionD(gaps, n, k), si = intersectD(gaps.map((g) => -g), n, k);
      if (!(bound >= su && bound >= si)) bad.push({ n, k, tied, mode, bound, su, si });
    }
    expect(bad).toEqual([]);
  });
  it("dampedMaxSink at the ends of k: overflow and underflow of c²", () => {
    for (const k of [1e-300, 1e-170, 1e-162, 1e-150, 1e-141, 1e-139, 1e150, 1e155, 1e300]) for (const n of [1, 2, 3, 9]) expect(dampedMaxSink(n, k)).toBeGreaterThanOrEqual(evaluated(n, k));
    expect(dampedMaxSink(1, 4)).toBe(0);
    expect(dampedMaxSink(5, 0)).toBe(0);
  });
  it("interval pass: lo ≤ the evaluated field ≤ hi, bit for bit, for random n, k and tied values", () => {
    // Tied children on a zero-radius ball: the children's own intervals are their values, so
    // only the blend's bound stands between lo and the field.
    const bad = [];
    for (let t = 0; t < 3000; t++) {
      const n = 2 + Math.floor(rnd() * 9), k = 0.1 + rnd() * 10, kind = ["union", "intersect", "subtract"][t % 3];
      const at = t % 2 ? [0, 0, 0] : [rnd() * 1e-3, 0, 0], r = 0.5 + rnd() * 3;
      const ball = { kind: "sphere", r }, kids = Array.from({ length: n }, (_, i) => (i % 2 ? { ...ball, at } : ball));
      const spec = kind !== "subtract" ? { kind, k, damped: true, children: kids }
        : { kind, k, damped: true, children: [ball, ...kids.slice(1).map((s) => ({ ...s, at: [2 * r, 0, 0] }))] };
      const c = lowerSpec({ root: spec }, { images: new Map() });
      // The point where a tied set sits at its own sink is where a loose lo would cull.
      const x = kind === "subtract" ? r : r + dampedMaxSink(n, k) * (kind === "union" ? 1 : -1);
      const { lo, hi } = blockDecision(c, x, 0, 0, 0), f = evalReference(c, x, 0, 0);
      if (!(lo <= f && f <= hi)) bad.push({ kind, n, k, r, lo, f, hi });
    }
    expect(bad).toEqual([]);
  });
  it("interval pass: a damped node's lo is lowered by the evaluated sink of its kept children, tied", () => {
    const c = lowerSpec({ root: { kind: "union", k: 4, damped: true, children: spheres(5) } }, { images: new Map() });
    const r = 0.5, { lo, dec } = blockDecision(c, 0, 0, 0, r);
    expect(dec.kids.every((d) => d !== null)).toBe(true);
    // Every child is the unit sphere at the origin: its lo over the ball is −1 − r.
    covers(-1 - r - lo, evaluated(5, 4), 4);
  });
  it("interval pass: a plain node's lo is still lowered by (kept − 1) · k/4", () => {
    const c = lowerSpec({ root: { kind: "union", k: 4, children: spheres(5) } }, { images: new Map() });
    expect(blockDecision(c, 0, 0, 0, 0.5).lo).toBe(-1 - 0.5 - 4);
  });
  it("interval pass: a damped node prunes a child c past the others, a plain one only k past", () => {
    // Unit spheres at the origin and at x = 2.9, k = 3 (c = 2.56), over the ball at the origin
    // with r = 0.05: the far child's lo (2.9 − 1 − 0.05 = 1.85) is 2.8 above the near one's hi
    // (−0.95), past c and inside k.
    const kids = [{ kind: "sphere", r: 1 }, { kind: "sphere", r: 1, at: [2.9, 0, 0] }];
    const at = (damped) => blockDecision(lowerSpec({ root: { kind: "union", k: 3, damped, children: kids } }, { images: new Map() }), 0, 0, 0, 0.05).dec.kids;
    expect(at(true)[1]).toBeNull();
    expect(at(false)[1]).not.toBeNull();
  });
  it("box pad: a damped union pads by at least the evaluated sink with n tied", () => {
    for (let t = 0; t < 500; t++) {
      const n = 2 + Math.floor(rnd() * 11), k = 0.1 + rnd() * 10;
      const c = lowerSpec({ root: { kind: "union", k, damped: true, children: spheres(n) } }, { images: new Map() });
      covers(c.bounds.max[0], 1 + evaluated(n, k), k);
    }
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
