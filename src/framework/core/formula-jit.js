// src/framework/core/formula-jit.js
// Compiles a shared formula (program.js's formulaTable: a lowered expr) to its own WebAssembly
// function, two lanes at a time, so the native core calls it instead of interpreting it op by op.
//
// The same bits as the interpreter (native/implicit_eval.cpp's un_fn / bin_fn / ter_fn, and so
// the JS): every op is one IEEE operation per lane in the interpreter's order, with no fusing or
// reassociation. f64x2.min/max are Math.min/max (NaN wins, -0 below +0); sin and cos are
// implicit_math.h's pf_sin / pf_cos spelled in lanes.
//
// Constants come from memory, not the code: a slider edit that changes only a formula's uniforms
// reuses the compiled module. Textures are not compiled (the interpreter runs those formulas).

const I32 = 0x7f, V128 = 0x7b;
// The SIMD opcodes used (after the 0xfd prefix).
const V = { load: 0, store: 11, splat: 20, const: 12, eq: 71, ne: 72, lt: 73, gt: 74, le: 75, ge: 76, and: 78, andnot: 79, or: 80, xor: 81, bitselect: 82,
  floor: 117, load64splat: 10, abs: 236, neg: 237, sqrt: 239, add: 240, sub: 241, mul: 242, div: 243, min: 244, max: 245 };

const leb = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; };
const sleb = (n) => { const o = leb(n); if (o[o.length - 1] & 64) { o[o.length - 1] |= 128; o.push(0); } return o; };   // n >= 0, as a signed LEB
const str = (s) => [...leb(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const section = (id, body) => [id, ...leb(body.length), ...body];

// The formula ready to compile: equal ops merged (the same function of the same values is the same
// bits), and split into `fixed` ops, which read only constants and so run once per call, and
// `ops`, which run per lane. `consts` holds each distinct constant once.
const COMMUTES = new Set(["add", "mul"]);   // operand order cannot change these values
function simplify(L) {
  const at = new Map(), seen = new Map(), consts = [], fixed = [], ops = [], isFixed = [], sign = [];
  let n = 0;
  for (const o of L.ops) {
    let a = at.get(o.a), b = at.get(o.b); const c = at.get(o.c);
    if (COMMUTES.has(o.fn) && a > b) [a, b] = [b, a];
    const key = o.op === "const" ? `c${Object.is(o.val, -0) ? "-0" : o.val}` : o.op === "get" ? `g${o.comp}` : `${o.fn},${a},${b},${c}`;
    let d = seen.get(key);
    if (d === undefined) {
      d = n++;
      seen.set(key, d);
      if (o.op === "const") { consts.push(o.val); isFixed.push(true); sign.push(o.val > 0); fixed.push({ fn: "const", dst: d, k: consts.length - 1 }); }
      else {
        const f = o.op !== "get" && [a, b, c].every((r) => r === undefined || isFixed[r]);
        // A blend whose radius is a constant above 0 needs no test for it.
        const q = { fn: o.op === "get" ? "get" : o.fn, dst: d, a, b, c, comp: o.comp, soft: c !== undefined && sign[c] };
        isFixed.push(f); sign.push(false); (f ? fixed : ops).push(q);
      }
    }
    at.set(o.dst, d);
  }
  return { fixed, ops, nregs: n, result: at.get(L.result), consts: Float64Array.from(consts) };
}

/**
 * A formula prepared for compileFormula: `consts` is what its module reads from memory, `shape`
 * everything its code depends on, so two formulas of one shape share a module. Null when it
 * samples a texture, which the interpreter keeps.
 */
export function prepareFormula(L) {
  if (L.ops.some((o) => o.op === "tex")) return null;
  const F = simplify(L);
  const line = (o) => o.fn === "const" ? `c${o.dst}` : `${o.fn}${o.soft ? "+" : ""},${o.dst},${o.a ?? o.comp},${o.b ?? ""},${o.c ?? ""}`;
  F.shape = `${F.fixed.map(line).join(";")}|${F.ops.map(line).join(";")}|${F.result}`;
  return F;
}

// Pairs of lanes worked on side by side. A goo formula is one long chain of blends, each waiting for
// the last, so one pair leaves the processor idle; interleaved pairs fill the gaps.
const UNROLL = 4;

/** The module's bytes: exports `f(px, py, pz, consts, n, out)` over memory `m.m`. */
export function compileFormula(F, U = UNROLL) {
  const code = [];
  const X = 0, Y = 1, Z = 2, C = 3, N = 4, OUT = 5, I = 6, T = 7;   // params, the byte cursor, then v128 scratch T.. and one local per register
  const SCRATCH = 12, shift = F.nregs;
  let u = 0;   // the pair being emitted; a fixed op has one copy, which every pair reads
  const lane = new Uint8Array(F.nregs);
  for (const o of F.ops) lane[o.dst] = 1;
  const R = (r) => T + SCRATCH + r + (lane[r] ? u * shift : 0);
  const v = (op, ...rest) => code.push(0xfd, ...leb(op), ...rest);
  const get = (l) => code.push(0x20, ...leb(l)), set = (l) => code.push(0x21, ...leb(l)), tee = (l) => code.push(0x22, ...leb(l));
  const lit = new DataView(new ArrayBuffer(8));
  const pool = new Map();
  const num = (x) => { const k = Object.is(x, -0) ? "-0" : x; if (!pool.has(k)) pool.set(k, T + SCRATCH + U * shift + pool.size); get(pool.get(k)); };
  const literal = (x) => { lit.setFloat64(0, x, true); const b = []; for (let k = 0; k < 2; k++) for (let i = 0; i < 8; i++) b.push(lit.getUint8(i)); v(V.const, ...b); };
  const bin = (a, b, op) => { get(a); get(b); v(op); };
  const mask = (op) => { v(op); num(1); v(V.and); };   // a comparison as 0 / 1

  // smin2 / smax2 on locals, left on the stack. With M = min(a, b) or max(a, b), h = max(k - |a - b|, 0) / k
  // and t = h * h * k * 0.25: M - t, or -(-M - t) (the twins negate, so a zero keeps its sign); M alone unless k > 0.
  const blend = (a, b, k, max, soft) => {
    get(k); bin(a, b, V.sub); v(V.abs); v(V.sub); num(0); v(V.max); get(k); v(V.div); set(T);
    bin(a, b, max ? V.max : V.min); tee(T + 1); if (max) v(V.neg);
    bin(T, T, V.mul); get(k); v(V.mul); num(0.25); v(V.mul); v(V.sub); if (max) v(V.neg);
    if (!soft) { get(T + 1); get(k); num(0); v(V.gt); v(V.bitselect); }
  };
  const poly = (z, cs) => { num(cs[cs.length - 1]); for (let i = cs.length - 2; i >= 0; i--) { set(T + 9); num(cs[i]); get(z); get(T + 9); v(V.mul); v(V.add); } };
  const S = [-1.66666666666666324348e-01, 8.33333333332248946124e-03, -1.98412698298579493134e-04, 2.75573137070700676789e-06, -2.50507602534068634195e-08, 1.58969099521155010221e-10];
  const K = [4.16666666666666019037e-02, -1.38888888888741095749e-03, 2.48015872894767294178e-05, -2.75573143513906633035e-07, 2.08757232129817482790e-09, -1.13596475577881948265e-11];
  // pf_sin / pf_cos: n = floor(x * 2/pi + 0.5), r = (x - n * PIO2_1) - n * PIO2_1T, then k_sin or k_cos by quadrant.
  const trig = (x, cosine) => {
    const n = T, r = T + 1, z = T + 2, q = T + 3, s = T + 4, c = T + 5;
    get(x); num(6.36619772367581382433e-01); v(V.mul); num(0.5); v(V.add); v(V.floor); set(n);
    get(x); get(n); num(1.57079632673412561417e+00); v(V.mul); v(V.sub); get(n); num(6.07710050650619224932e-11); v(V.mul); v(V.sub); set(r);
    get(n); num(4); get(n); num(0.25); v(V.mul); v(V.floor); v(V.mul); v(V.sub); set(q);
    bin(r, r, V.mul); set(z);
    get(r); bin(z, r, V.mul); poly(z, S); v(V.mul); v(V.add); set(s);
    num(1); num(0.5); get(z); v(V.mul); get(z); get(z); poly(z, K); v(V.mul); v(V.mul); v(V.sub); v(V.sub); set(c);
    // sin: q0 s, q1 c, q2 -s, q3 -c. cos: q0 c, q1 -s, q2 -c, q3 s.
    const pick = cosine ? [c, [s], [c], s] : [s, c, [s], [c]];
    const put = (p) => { if (Array.isArray(p)) { get(p[0]); v(V.neg); } else get(p); };
    put(pick[0]); put(pick[1]); put(pick[2]); put(pick[3]);
    for (const k of [2, 1, 0]) { get(q); num(k); v(V.eq); v(V.bitselect); }
  };

  const emit = (o) => {
    const a = R(o.a ?? 0), b = R(o.b ?? 0), c = R(o.c ?? 0);
    switch (o.fn) {
      case "const": get(C); v(V.load64splat, 3, ...leb(8 * o.k)); break;
      case "get": get([X, Y, Z][o.comp]); get(I); code.push(0x6a); v(V.load, 3, 16 * u); break;
      case "neg": case "abs": case "floor": case "sqrt": get(a); v(V[o.fn]); break;
      case "fract": get(a); get(a); v(V.floor); v(V.sub); break;
      case "sin": trig(a, false); break;
      case "cos": trig(a, true); break;
      case "not": get(a); num(0); mask(V.eq); break;
      case "add": case "sub": case "mul": case "div": case "min": case "max": bin(a, b, V[o.fn]); break;
      case "mod": get(a); get(b); bin(a, b, V.div); v(V.floor); v(V.mul); v(V.sub); break;
      case "step": num(1); bin(b, a, V.lt); v(V.andnot); break;
      case "lt": case "gt": case "le": case "ge": case "eq": case "ne": get(a); get(b); mask(V[o.fn]); break;
      case "and": get(a); num(0); v(V.ne); get(b); num(0); v(V.ne); mask(V.and); break;
      case "or": get(a); num(0); v(V.ne); get(b); num(0); v(V.ne); mask(V.or); break;
      case "clamp": bin(a, b, V.max); get(c); v(V.min); break;
      case "mix": get(a); num(1); get(c); v(V.sub); v(V.mul); bin(b, c, V.mul); v(V.add); break;
      case "smoothstep":
        bin(c, a, V.sub); bin(b, a, V.sub); v(V.div); num(0); v(V.max); num(1); v(V.min); set(T);
        bin(T, T, V.mul); num(3); num(2); get(T); v(V.mul); v(V.sub); v(V.mul); break;
      case "smin": blend(a, b, c, false, o.soft); break;
      case "smax": blend(a, b, c, true, o.soft); break;
      case "select": get(b); get(c); get(a); num(0); v(V.ne); v(V.bitselect); break;
      default: throw new Error(`formula-jit: unknown function ${o.fn}`);
    }
    set(R(o.dst));
  };
  F.fixed.forEach(emit);
  code.push(0x41, 0, 0x21, I, 0x03, 0x40);   // i = 0; loop
  const each = (f) => { for (u = 0; u < U; u++) f(); u = 0; };
  for (const o of F.ops) each(() => emit(o));
  each(() => { get(OUT); get(I); code.push(0x6a); get(R(F.result)); v(V.store, 3, 16 * u); });
  get(I); code.push(0x41, ...sleb(16 * U), 0x6a, 0x22, I); get(N); code.push(0x41, 3, 0x74, 0x49, 0x0d, 0, 0x0b, 0x0b);   // while (i += 16 * U) < n * 8

  const main = code.splice(0);
  for (const [k, l] of pool) { literal(k === "-0" ? -0 : k); set(l); }
  const body = [2, 1, I32, ...leb(SCRATCH + U * shift + pool.size), V128, ...code, ...main];
  return Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 6, I32, I32, I32, I32, I32, I32, 0]),
    ...section(2, [1, ...str("m"), ...str("m"), 2, 0, 1]),
    ...section(3, [1, 0]),
    ...section(7, [1, ...str("f"), 0, 0]),
    ...section(10, [1, ...leb(body.length), ...body])]);
}

// Compiled modules by shape, oldest first: a module outlives the core instance it ran on (core.js
// recycles instances), and keeps the engine's optimized code with it.
const modules = new Map(), MAX_MODULES = 32;
const prepared = new WeakMap();   // lowered expr → prepareFormula's answer
const slots = new WeakMap();      // core instance → shape → function-table index, oldest first
// A core instance's compiled functions. Past this many the oldest's place is reused, which is safe
// because a session compiles at most MAX_COMPILED of its formulas and lives for one synchronous build.
const MAX_SLOTS = 256;
export const MAX_COMPILED = 64;

function moduleFor(F) {
  let m = modules.get(F.shape);
  if (m === undefined) m = new WebAssembly.Module(compileFormula(F));
  else modules.delete(F.shape);
  modules.set(F.shape, m);
  if (modules.size > MAX_MODULES) modules.delete(modules.keys().next().value);
  return m;
}

/**
 * `expr` compiled and placed in core instance `c`'s function table: { index, consts }, or null when
 * the interpreter should run it (no SIMD build, a texture, globalThis.PARTFORGE_FORMULA_JIT === false,
 * or an engine that refused the module). The bits are the same either way.
 */
export function compiledFormula(c, expr) {
  const table = c.x.__indirect_function_table;
  if (!c.simd || !table || !expr || globalThis.PARTFORGE_FORMULA_JIT === false) return null;
  try {
    let F = prepared.get(expr);
    if (F === undefined) prepared.set(expr, F = prepareFormula(expr));
    if (F === null) return null;
    let at = slots.get(c);
    if (!at) slots.set(c, at = new Map());
    let index = at.get(F.shape);
    if (index === undefined) {
      const { f } = new WebAssembly.Instance(moduleFor(F), { m: { m: c.x.memory } }).exports;
      if (at.size < MAX_SLOTS) index = table.grow(1);
      else { const [oldest, freed] = at.entries().next().value; at.delete(oldest); index = freed; }
      table.set(index, f);
    } else at.delete(F.shape);
    at.set(F.shape, index);
    return { index, consts: F.consts };
  } catch {
    return null;
  }
}

// One-point runs from JS (the planner's block centres): the same modules on a small memory of their
// own, so no core instance is involved. Lanes 0-7 of x, y, z and the answer, then the constants of
// every formula in use; when those fill the memory it starts over, and each formula re-places its own.
const POINT_PAGES = 16, AT_X = 0, AT_Y = 64, AT_Z = 128, AT_OUT = 192, AT_CONSTS = 256;
let point = null;   // { memory, f64, top, epoch }

/** `expr` as a function (x, y, z) → its value, the interpreter's bits; null when it is not compiled here. */
export function compiledProbe(expr) {
  if (globalThis.PARTFORGE_FORMULA_JIT === false) return null;
  try {
    let F = prepared.get(expr);
    if (F === undefined) prepared.set(expr, F = prepareFormula(expr));
    if (F === null || AT_CONSTS + F.consts.byteLength > POINT_PAGES * 65536) return null;
    if (!point) {
      const memory = new WebAssembly.Memory({ initial: POINT_PAGES, maximum: POINT_PAGES });
      point = { memory, f64: new Float64Array(memory.buffer), top: AT_CONSTS, epoch: 0 };
    }
    const P = point, V = P.f64, { f } = new WebAssembly.Instance(moduleFor(F), { m: { m: P.memory } }).exports;
    let epoch = -1, consts = 0;
    return (x, y, z) => {
      if (epoch !== P.epoch) {
        if (P.top + F.consts.byteLength > V.byteLength) { P.top = AT_CONSTS; P.epoch++; }
        epoch = P.epoch;
        consts = P.top;
        V.set(F.consts, consts / 8);
        P.top += F.consts.byteLength;
      }
      V[AT_X / 8] = x; V[AT_Y / 8] = y; V[AT_Z / 8] = z;
      f(AT_X, AT_Y, AT_Z, consts, 1, AT_OUT);
      return V[AT_OUT / 8];
    };
  } catch {
    return null;   // no WebAssembly SIMD here: the JS probe answers
  }
}
