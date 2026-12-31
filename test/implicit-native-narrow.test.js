// test/implicit-native-narrow.test.js — the native evaluator narrows a union of many
// primitives to the ones that matter near each cluster of points (implicit_eval.cpp's
// `narrow`). A dropped primitive must never change a bit: every value is compared with
// program.js's evalBatch, which reads the whole program at every point.
import { describe, test, expect } from "vitest";
import { lowerSpec } from "../src/framework/geometry/implicit/ir.js";
import { fullDecision } from "../src/framework/geometry/implicit/interval.js";
import { emitProgram, evalBatch } from "../src/framework/geometry/implicit/program.js";
import { fullCore } from "../src/framework/core/core.js";
import { NativeSession } from "../src/framework/core/implicit-core.js";

// Deterministic: mulberry32.
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const SPAN = 40;

// Nested unions, sharp, plain and damped, with turned groups, ties (shared points) and
// blends from far below to far above the primitives' size.
function tree(R) {
  const at = () => [0, 0, 0].map(() => (R() - 0.5) * SPAN), pool = Array.from({ length: 12 }, at);
  const point = () => (R() < 0.3 ? pool[Math.floor(R() * 12)] : at());
  const leaf = () => {
    const kind = R(), r = 0.3 + 3 * R();
    if (kind < 0.25) return { kind: "sphere", r, at: point() };
    if (kind < 0.45) return { kind: "ellipsoid", r: [r, 0.3 + 3 * R(), 0.3 + 3 * R()], at: point() };
    if (kind < 0.6) return { kind: "capsule", a: point(), b: at(), r };
    let q = point();
    const points = [q, ...Array.from({ length: 3 + Math.floor(R() * 6) }, () => (q = q.map((v) => v + (R() - 0.5) * 6)))];
    return { kind: "tube", points, r: points.map(() => 0.3 + 2 * R()) };
  };
  const union = (depth) => {
    const node = { kind: "union", children: Array.from({ length: 4 + Math.floor(R() * 5) }, () => (depth && R() < 0.6 ? union(depth - 1) : leaf())) };
    if (R() < 0.85) { node.k = 10 ** (R() * 2 - 1.2); if (R() < 0.6) node.damped = true; }
    if (R() < 0.3) { node.at = at().map((v) => v / 5); node.rotate = [R() * 360, R() * 360, R() * 360]; }
    return node;
  };
  return { root: union(3) };
}

describe("narrowing a union of many primitives", () => {
  test("random nested unions evaluate to the JS's bytes, whatever the clusters", () => {
    let narrowed = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const R = random(seed), c = lowerSpec(tree(R), { images: new Map() });
      const prims = c.ir.nodes.filter((n) => n.kind === "prim").length;
      if (prims >= 24) narrowed++;
      const prog = emitProgram(c, fullDecision(c)), s = new NativeSession(fullCore());
      try {
        const id = s.addProgram(prog);
        // From one point to thousands, packed within a step of the grid or spread over the part.
        for (const [n, size] of [[1, 1], [2, 0.01], [7, 0.2], [125, 3], [300, 12], [1000, 60], [64, 0]]) {
          const mid = [0, 0, 0].map(() => (R() - 0.5) * SPAN);
          const [X, Y, Z] = mid.map((m) => Float64Array.from({ length: n }, () => m + (R() - 0.5) * size));
          const js = new Float64Array(n);
          evalBatch(prog, c.textures, X, Y, Z, js);
          const nat = s.eval(id, X, Y, Z);
          if (Buffer.compare(bytes(nat), bytes(js))) {
            const i = js.findIndex((v, q) => !Object.is(v, nat[q]));
            expect({ seed, n, size, i, value: nat[i] }).toEqual({ seed, n, size, i, value: js[i] });
          }
        }
      } finally { s.destroy(); }
    }
    expect(narrowed).toBeGreaterThan(40);
  }, 120_000);
});
