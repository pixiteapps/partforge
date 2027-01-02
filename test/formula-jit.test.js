// A long formula is held once and called (program.js's CALL), and on the SIMD core the call runs its
// compiled WebAssembly twin (core/formula-jit.js). Neither may change a bit of any answer.
import { describe, test, expect, afterEach } from "vitest";
import { compileFormula, prepareFormula, compiledFormula, compiledProbe } from "../src/framework/core/formula-jit.js";
import { fullCore } from "../src/framework/core/core.js";
import { NativeSession } from "../src/framework/core/implicit-core.js";
import { UN, BIN, TER } from "../src/framework/geometry/implicit/expr-lower.js";
import { emitExprProgram, emitProgram, evalBatch, formulasCalled, callProgram, programOps, OP, MIN_SHARED_OPS } from "../src/framework/geometry/implicit/program.js";
import { compileImplicit, meshImplicit } from "../src/framework/geometry/implicit/index.js";
import { fullDecision } from "../src/framework/geometry/implicit/interval.js";
import { planLeaves, leafKeys } from "../src/framework/geometry/implicit/sparse.js";

afterEach(() => { delete globalThis.PARTFORGE_FORMULA_JIT; });

const SPECIAL = [0, -0, 1, -1, 0.5, -2.5, 1e-310, 1e6, -1e9, 1e17, Infinity, -Infinity, NaN, Math.PI, -Math.PI / 2];
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
// Equal as the field sees them: NaN by any payload, and zeros with their signs.
const same = (a, b) => a.every((v, i) => Object.is(v, b[i]));

// The formula over `pts` through its compiled module, on a memory of the test's own.
function runCompiled(L, [X, Y, Z]) {
  const F = prepareFormula(L), memory = new WebAssembly.Memory({ initial: 4 }), V = new Float64Array(memory.buffer);
  const { f } = new WebAssembly.Instance(new WebAssembly.Module(compileFormula(F)), { m: { m: memory } }).exports;
  V.set(X, 0); V.set(Y, 256); V.set(Z, 512); V.set(F.consts, 1024);
  f(0, 2048, 4096, 8192, X.length, 6144);
  return V.slice(768, 768 + X.length);
}
function runInterpreted(L, [X, Y, Z]) {
  const out = new Float64Array(X.length);
  evalBatch(emitExprProgram(L), [], X, Y, Z, out);
  return out;
}
const points = (n) => [0, 1, 2].map(() => Float64Array.from({ length: n }, () => (rnd() < 0.4 ? SPECIAL[Math.floor(rnd() * SPECIAL.length)] : (rnd() - 0.5) * 50)));
const GETS = [0, 1, 2].map((comp) => ({ op: "get", dst: comp, comp }));

describe("a compiled formula's bits", () => {
  for (const [op, table] of [["un", UN], ["bin", BIN], ["ter", TER]]) for (const fn of Object.keys(table)) {
    test(`${op} ${fn} is the interpreter's, special values included`, () => {
      const L = { ops: [...GETS, { op, fn, dst: 3, a: 0, ...(op !== "un" ? { b: 1 } : {}), ...(op === "ter" ? { c: 2 } : {}) }], nregs: 4, result: 3 };
      for (let k = 0; k < 8; k++) { const P = points(256); expect(same(runInterpreted(L, P), runCompiled(L, P))).toBe(true); }
    });
  }

  test("random formulas: shared ops merged, constant ops hoisted, blends of constant radius", () => {
    const fns = [["un", UN], ["bin", BIN], ["ter", TER]].flatMap(([op, t]) => Object.keys(t).map((fn) => [op, fn]));
    for (let k = 0; k < 60; k++) {
      const ops = [...GETS];
      for (const val of [3, 0.25, 0, -0, -2, 3]) ops.push({ op: "const", dst: ops.length, val });
      const reg = () => Math.floor(rnd() * ops.length);
      for (let i = 0; i < 60; i++) { const [op, fn] = fns[Math.floor(rnd() * fns.length)]; ops.push({ op, fn, dst: ops.length, a: reg(), ...(op !== "un" ? { b: reg() } : {}), ...(op === "ter" ? { c: reg() } : {}) }); }
      const L = { ops, nregs: ops.length, result: ops.length - 1 }, P = points(1 + Math.floor(rnd() * 256));
      expect(same(runInterpreted(L, P), runCompiled(L, P))).toBe(true);
    }
  });

  test("constants are read from memory: a changed uniform keeps the shape, a changed op does not", () => {
    const L = (val, fn) => ({ ops: [...GETS, { op: "const", dst: 3, val }, { op: "bin", fn, dst: 4, a: 0, b: 3 }], nregs: 5, result: 4 });
    expect(prepareFormula(L(2, "add")).shape).toBe(prepareFormula(L(5, "add")).shape);
    expect(prepareFormula(L(2, "add")).shape).not.toBe(prepareFormula(L(2, "mul")).shape);
  });

  test("a formula that samples a texture is left to the interpreter", () => {
    expect(prepareFormula({ ops: [...GETS, { op: "tex", dst: 3, u: 0, v: 1, slot: 0 }], nregs: 4, result: 3 })).toBe(null);
  });
});

const LONG = (w) => `float d = length(p) - r; ${Array.from({ length: 9 }, (_, i) => `d = smin(d, length(p - vec3(${i - 4}.0, sin(${i}.0 + p.z * ${w}), 0.5)) - 1.2, 0.7);`).join(" ")} return d;`;
const spec = (r = 4, w = "0.3") => ({
  root: { kind: "union", k: 1, children: [
    { kind: "expr", sdf: LONG(w), uniforms: { r }, box: [[-8, -8, -8], [8, 8, 8]], lipschitz: 2 },
    { kind: "sphere", r: 2, at: [6, 0, 0] }, { kind: "sphere", r: 1.5, at: [0, 6, 2] },
  ] },
});

describe("a shared formula", () => {
  test("is emitted once per tree and called by slot; its weight is its ops'", () => {
    const c = compileImplicit(spec()), prog = emitProgram(c, fullDecision(c)), [f] = c.textures.formulas;
    expect(c.textures.formulas.length).toBe(1);
    expect(f.ops).toBeGreaterThanOrEqual(MIN_SHARED_OPS);
    expect(prog.length).toBeLessThan(f.prog.length);
    expect(formulasCalled(prog)).toEqual([0]);
    const slotOf = c.textures.formulas.slotOf;
    c.textures.formulas.slotOf = new Map();
    const inline = emitProgram(c, fullDecision(c));
    c.textures.formulas.slotOf = slotOf;
    expect(programOps(prog, [], c.textures.formulas)).toBe(programOps(inline));
    const P = points(200), a = new Float64Array(200), b = new Float64Array(200);
    evalBatch(prog, c.textures, ...P, a); evalBatch(inline, c.textures, ...P, b);
    expect(same(a, b)).toBe(true);
  });

  test("a leaf's key follows the formulas its program calls", () => {
    const keys = (s) => { const c = compileImplicit(s), plan = planLeaves(c, 0.5, { anchor: true }); return { plan, keys: leafKeys(plan) }; };
    const one = keys(spec(4)), again = keys(spec(4)), moved = keys(spec(4.001));
    expect(one.keys).toEqual(again.keys);
    const calls = (k) => k.plan.leaves.map((l, i) => (formulasCalled(k.plan.programs[l.progIndex]).length ? k.keys[i] : null)).filter(Boolean);
    expect(calls(one).length).toBeGreaterThan(0);
    const other = new Set(calls(moved));
    expect(calls(one).some((k) => other.has(k))).toBe(false);
  });

  test("the core runs it compiled, and the mesh is the interpreter's and the JS engine's", () => {
    const c = compileImplicit(spec()), core = fullCore();
    if (core.simd) expect(compiledFormula(core, c.textures.formulas[0].expr)).not.toBe(null);
    const fast = meshImplicit(c, 0.5);
    globalThis.PARTFORGE_FORMULA_JIT = false;
    expect(compiledFormula(core, c.textures.formulas[0].expr)).toBe(null);
    const slow = meshImplicit(compileImplicit(spec()), 0.5);
    expect(fast.positions.length).toBeGreaterThan(0);
    expect(fast.positions).toEqual(slow.positions);
    expect(fast.indices).toEqual(slow.indices);
    globalThis.PARTFORGE_CORE = false;
    try { expect(meshImplicit(compileImplicit(spec()), 0.5).positions).toEqual(fast.positions); } finally { delete globalThis.PARTFORGE_CORE; }
  });

  test("a core instance holds one compiled function per shape, however the uniforms change", () => {
    const core = fullCore();
    if (!core.simd) return;
    const at = [4.13, 5.13, 6.13].map((r) => compiledFormula(core, compileImplicit(spec(r)).textures.formulas[0].expr));
    expect(new Set(at.map((a) => a.index)).size).toBe(1);
    expect(at[0].consts).not.toEqual(at[1].consts);
  });

  test("a core instance keeps a bounded number of compiled functions, and a reused place still answers right", () => {
    const core = fullCore();
    if (!core.simd) return;
    const L = (n) => ({ ops: [...GETS, ...Array.from({ length: n }, (_, i) => ({ op: "bin", fn: "add", dst: 3 + i, a: 2 + i, b: i % 2 }))], nregs: 3 + n, result: 2 + n });
    const seen = new Set();
    for (let n = 1; n <= 300; n++) seen.add(compiledFormula(core, L(n)).index);
    expect(seen.size).toBeLessThanOrEqual(256);
    const s = new NativeSession(core), P = points(50), want = runInterpreted(L(1), P);
    try { s.addFormula({ prog: emitExprProgram(L(1)), expr: L(1) }); expect(same(s.eval(s.addProgram(callProgram(0)), ...P), want)).toBe(true); } finally { s.destroy(); }
  });

  test("the core refuses a formula with a CALL of its own, and a program calling a slot it lacks", () => {
    const s = new NativeSession(fullCore());
    try {
      expect(s.addFormula({ prog: callProgram(0) })).toBe(-1);
      const p = s.addProgram(callProgram(0)), X = new Float64Array([1]);
      expect(() => s.eval(p, X, X, X)).toThrow(/refused/);
      s.addFormula(compileImplicit(spec()).textures.formulas[0]);
      expect(s.eval(p, X, X, X).length).toBe(1);
    } finally { s.destroy(); }
    expect(OP.CALL).toBe(27);
  });

  test("the planner's compiled probe gives the interpreter's bits, and survives its constants' memory filling up", () => {
    const P = points(40), probes = [];
    for (let k = 0; k < 60; k++) {
      const ops = [...GETS];
      for (let i = 0; i < 4000; i++) ops.push({ op: "const", dst: ops.length, val: k + i * 0.37 });
      ops.push({ op: "bin", fn: "add", dst: ops.length, a: 0, b: 3 + k });
      const L = { ops, nregs: ops.length, result: ops.length - 1 };
      probes.push([L, compiledProbe(L)]);
    }
    for (let round = 0; round < 2; round++) for (const [L, probe] of probes) {
      const want = runInterpreted(L, P);
      for (let i = 0; i < 40; i++) expect(Object.is(probe(P[0][i], P[1][i], P[2][i]), want[i])).toBe(true);
    }
  });
});
