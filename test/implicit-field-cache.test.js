import { beforeAll, expect, it, vi } from "vitest";
import { NativeSession } from "../src/framework/core/implicit-core.js";
import { planLeaves, evaluateLeaves } from "../src/framework/geometry/implicit/sparse.js";
import { fullCore, loadFullCore } from "../src/framework/core/core.js";
import { compileImplicit, meshImplicit } from "../src/framework/geometry/implicit/index.js";
import { createSampleCache } from "../src/framework/geometry/implicit/sample-cache.js";
import { createFieldCache, fieldBudget } from "../src/framework/geometry/implicit/field-cache.js";

beforeAll(async () => { await loadFullCore(); });

function build(cache, radius, edge = 1) {
  const field = (x, r) => ({
    kind: "expr", sdf: "return length(p - vec3(x0, 0.0, 0.0)) - radius;",
    uniforms: { x0: x, radius: r }, lipschitz: 1, box: [[-11,-8,-8], [11,8,8]],
  });
  const compiled = compileImplicit({ root: { kind: "union", k: 2,
    children: [field(-3, 5), field(3, radius), { kind: "sphere", r: 3, at: [0, 4, 1] }] } });
  return meshImplicit(compiled, edge, { tier: "preview", cache });
}

it("reuses sibling fields and invalidates changed formulas and grids", () => {
  const cache = createSampleCache({ fieldCache: true });
  const check = (radius, edge) => {
    cache.resetStats();
    const actual = build(cache, radius, edge);
    const expected = build(createSampleCache(), radius, edge);
    for (const key of ["positions", "normals", "indices"]) expect(actual[key]).toEqual(expected[key]);
    return cache.fields.stats().evaluated;
  };
  const initial = check(5, 1);
  expect(initial).toBeGreaterThan(0);
  const edited = check(4.8, 1);
  expect(edited).toBeGreaterThan(0);
  const cold = createSampleCache({ fieldCache: true });
  build(cold, 4.8, 1);
  expect(edited).toBeLessThan(cold.fields.stats().evaluated);
  expect(cache.fields.stats().reused).toBeGreaterThan(0);
  expect(check(4.8, 1)).toBe(0);
  expect(check(4.8, 0.8)).toBeGreaterThan(0);
  cache.clear();
  expect(check(5, 1)).toBe(initial);
});

it("falls back to whole leaves without allocating a private instance", () => {
  const cache = createSampleCache();
  cache.fields = createFieldCache({ maxBytes: 100 });
  expect(build(cache, 5).positions).toEqual(build(createSampleCache(), 5).positions);
  expect(cache.fields.stats()).toMatchObject({ evaluated: 0, wasmMiB: 0 });
});

it.each([true, false])("native field sampling preserves all sample bytes including zero nudges (SIMD %s)", simd => {
  const previous = globalThis.PARTFORGE_CORE_SIMD;
  const cache = createSampleCache({ fieldCache: true });
  globalThis.PARTFORGE_CORE_SIMD = simd;
  try {
    const compiled = compileImplicit({ root: {
      kind: "expr", sdf: "return length(p) - 5.0;", lipschitz: 1, box: [[-9,-9,-9], [9,9,9]],
    } });
    const plan = planLeaves(compiled, 1, { anchor: true, fields: true });
    const ref = evaluateLeaves(plan);
    cache.fields.prepare(plan);
    const session = new NativeSession(fullCore(cache.fields));
    try {
      plan.programs.forEach(p => session.addProgram(p));
      const actual = session.sample(plan, { cache });
      expect(cache.fields.stats().evaluated).toBeGreaterThan(0);
      expect(actual.clipped).toBe(ref.clipped);
      expect(actual.vals.some(v => v.some(x => Math.abs(x) < 1e-5))).toBe(true);
      for (const [i, v] of actual.vals.entries()) {
        expect(Buffer.compare(Buffer.from(v.buffer, v.byteOffset, v.byteLength), Buffer.from(ref.leaves[i].vals.buffer,
          ref.leaves[i].vals.byteOffset, v.byteLength))).toBe(0);
      }
    } finally { session.destroy(); }
  } finally {
    cache.clear();
    if (previous === undefined) delete globalThis.PARTFORGE_CORE_SIMD;
    else globalThis.PARTFORGE_CORE_SIMD = previous;
  }
});

it("selects a conservative mobile grid budget even without deviceMemory", () => {
  const mib = 2 ** 20;
  expect(fieldBudget({})).toBe(128 * mib);
  expect(fieldBudget({ deviceMemory: 2 })).toBe(0);
  expect(fieldBudget({ deviceMemory: 4 })).toBe(64 * mib);
  expect(fieldBudget({ userAgent: "Mozilla/5.0 (iPad)" })).toBe(32 * mib);
  expect(fieldBudget({ platform: "MacIntel", maxTouchPoints: 5 })).toBe(32 * mib);
  expect(fieldBudget({ userAgentData: { mobile: true }, deviceMemory: 8 })).toBe(64 * mib);
  expect(fieldBudget({ userAgent: "Android", deviceMemory: 2 })).toBe(0);
});

it("drops the private instance immediately on oversize and can start again", () => {
  const cache = createSampleCache();
  cache.fields = createFieldCache({ maxBytes: 4 * 2 ** 20 });
  build(cache, 5, 1);
  expect(cache.fields.stats().wasmMiB).toBeGreaterThan(0);
  cache.fields.resetStats();
  const large = build(cache, 5, 0.25);
  expect(cache.fields.stats()).toMatchObject({ evaluated: 0, wasmMiB: 0, MiB: 0 });
  expect(large.positions).toEqual(build(createSampleCache(), 5, 0.25).positions);
  build(cache, 4.8, 1);
  expect(cache.fields.stats().evaluated).toBeGreaterThan(0);
  cache.clear();
});

it("refreshes expiry on a whole-leaf hit and drops only field grids when idle", () => {
  vi.useFakeTimers();
  const cache = createSampleCache({ fieldCache: true });
  try {
    build(cache, 5);
    vi.advanceTimersByTime(25_000);
    build(cache, 5);
    vi.advanceTimersByTime(29_999);
    expect(cache.fields.stats().wasmMiB).toBeGreaterThan(0);
    vi.advanceTimersByTime(1);
    expect(cache.fields.stats().wasmMiB).toBe(0);
    expect(cache.size).toBeGreaterThan(0);
    const result = build(cache, 4.9);
    expect(result.positions).toEqual(build(createSampleCache(), 4.9).positions);
    expect(cache.fields.stats().wasmMiB).toBeGreaterThan(0);
    cache.clear();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("consults the host before allocating grids and releases them on rejection", () => {
  const select = vi.fn(() => false);
  const cache = createSampleCache({ fieldCache: select });
  build(cache, 5);
  expect(select).toHaveBeenCalledWith({ fieldCount: 2, maxOps: expect.any(Number) });
  expect(select.mock.calls[0][0].maxOps).toBeGreaterThan(0);
  expect(cache.fields.stats().wasmMiB).toBe(0);
  select.mockReturnValue(true);
  build(cache, 4.8);
  expect(cache.fields.stats().wasmMiB).toBeGreaterThan(0);
  select.mockReturnValue(false);
  build(cache, 4.6);
  expect(cache.fields.stats().wasmMiB).toBe(0);
});
