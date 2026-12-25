import { describe, it, expect, beforeAll, vi } from "vitest";
import { rangePoses, sweepRanges } from "../src/framework/oracle/ranges.js";
import * as testing from "../src/testing.js";
import { bootManifoldKernel } from "../src/testing.js";
import cageHand from "../src/parts/cage-hand.js";

const part = {
  parameters: [
    { id: "s", title: "S", controls: [
      { key: "a", label: "A", min: 0, max: 10 },
      { key: "b", label: "B", min: -5, max: 5 },
      { key: "c", label: "C", type: "checkbox" },
    ] },
  ],
  defaults: { a: 2, b: 0, c: 0 },
};

// Four controls at default 5, and `e` whose default is its min.
const four = {
  parameters: [{ id: "s", title: "S", controls: ["a", "b", "c", "d", "e"].map((key) => ({ key, label: key, min: 0, max: 10 })) }],
  defaults: { a: 5, b: 5, c: 5, d: 5, e: 0 },
};

const FIRST = ["defaults", "a=min", "a=max", "b=min", "b=max", "all min", "all max"];

describe("rangePoses", () => {
  it("is exported from partforge/testing", () => {
    expect(testing.rangePoses).toBe(rangePoses);
    expect(testing.sweepRanges).toBe(sweepRanges);
  });

  it("lists the defaults, each control's ends, all ends, then the random poses", () => {
    const poses = rangePoses(part);
    expect(poses.map((q) => q.name)).toEqual([...FIRST, ...Array.from({ length: 24 }, (_, i) => `random ${i + 1}`)]);
    expect(poses[0].params).toEqual({});
    expect(poses.find((q) => q.name === "a=max").params).toEqual({ a: 10 });
    expect(poses.find((q) => q.name === "b=max").params).toEqual({ b: 5 });
    expect(poses.find((q) => q.name === "all min").params).toEqual({ a: 0, b: -5 });
    for (const q of poses) {
      expect(q.params).not.toHaveProperty("c");
      if (q.params.a !== undefined) { expect(q.params.a).toBeGreaterThanOrEqual(0); expect(q.params.a).toBeLessThanOrEqual(10); }
      if (q.params.b !== undefined) { expect(q.params.b).toBeGreaterThanOrEqual(-5); expect(q.params.b).toBeLessThanOrEqual(5); }
      // only keys that differ from the defaults
      for (const [k, v] of Object.entries(q.params)) expect(v).not.toBe(part.defaults[k]);
    }
  });

  it("leaves a hidden ranged control at its default", () => {
    const hidden = { ...part, parameters: [{ id: "s", title: "S", controls: [
      { key: "a", label: "A", min: 0, max: 10 },
      { key: "h", label: "H", min: 0, max: 10, hidden: true },
    ] }], defaults: { a: 2, h: 3 } };
    const poses = rangePoses(hidden);
    expect(poses.map((q) => q.name).slice(0, 5)).toEqual(["defaults", "a=min", "a=max", "all min", "all max"]);
    for (const q of poses) expect(q.params).not.toHaveProperty("h");
  });

  it("puts each random value on the control's step", () => {
    const stepped = { ...part, parameters: [{ id: "s", title: "S", controls: [
      { key: "a", label: "A", min: 1, max: 9, step: 0.5 },
      { key: "b", label: "B", min: -5, max: 5, step: 2 },
    ] }], defaults: { a: 3, b: 1 } };
    const random = rangePoses(stepped, { random: 40 }).filter((q) => q.name.startsWith("random"));
    expect(random).toHaveLength(40);
    for (const q of random) {
      const v = { ...stepped.defaults, ...q.params };
      expect(Number.isInteger((v.a - 1) / 0.5), `a ${v.a}`).toBe(true);
      expect(Number.isInteger((v.b + 5) / 2), `b ${v.b}`).toBe(true);
      expect(v.a).toBeGreaterThanOrEqual(1); expect(v.a).toBeLessThanOrEqual(9);
      expect(v.b).toBeGreaterThanOrEqual(-5); expect(v.b).toBeLessThanOrEqual(5);
    }
  });

  it("repeats with one seed and changes with another", () => {
    expect(rangePoses(part, { seed: 7 })).toEqual(rangePoses(part, { seed: 7 }));
    expect(rangePoses(part, { seed: 7 })).not.toEqual(rangePoses(part, { seed: 8 }));
  });

  it("gives the first seven only with random: 0, and the defaults alone with no ranged control", () => {
    expect(rangePoses(part, { random: 0 }).map((q) => q.name)).toEqual(FIRST);
    const none = { parameters: [{ id: "s", controls: [{ key: "c", type: "checkbox" }] }], defaults: { c: 0 } };
    expect(rangePoses(none).map((q) => q.name)).toEqual(["defaults"]);
  });
  it("stamps each pose with its stratum", () => {
    const poses = rangePoses(part, { random: 2 });
    expect(poses.map((q) => q.stratum)).toEqual(["defaults", "one", "one", "one", "one", "all", "all", "random", "random"]);
  });

  it("with ends: 0 gives today's names and values, and ends does not change the random poses", () => {
    const plain = rangePoses(four, { random: 6, seed: 3 });
    const withEnds = rangePoses(four, { random: 6, seed: 3, ends: 5 });
    expect(plain.some((q) => q.name.startsWith("ends"))).toBe(false);
    expect(plain.filter((q) => q.stratum === "random")).toHaveLength(6);
    expect(withEnds.filter((q) => q.stratum === "random")).toEqual(plain.filter((q) => q.stratum === "random"));
  });

  it("adds seeded poses with two, three and four controls at an end, between the single ends and all min", () => {
    const poses = rangePoses(four, { random: 0, ends: 5, seed: 3 });
    const names = poses.map((q) => q.name);
    expect(names.indexOf("ends 2 #1")).toBe(names.indexOf("e=max") + 1);
    expect(names.indexOf("all min")).toBeGreaterThan(names.indexOf("ends 4 #1"));
    for (const [k, stratum] of [[2, "two"], [3, "three"], [4, "four"]]) {
      const group = poses.filter((q) => q.stratum === stratum);
      expect(group.length).toBeGreaterThan(0);
      expect(group.length).toBeLessThanOrEqual(5);
      for (const q of group) {
        expect(Object.keys(q.params)).toHaveLength(k);           // exactly k values change
        for (const [key, v] of Object.entries(q.params)) expect([0, 10]).toContain(v);
        expect(q.params.e).not.toBe(0);                           // e's default is its min
      }
      expect(new Set(group.map((q) => JSON.stringify(q.params))).size).toBe(group.length); // no repeats
    }
    expect(rangePoses(four, { random: 0, ends: 5, seed: 3 })).toEqual(poses);
    expect(rangePoses(four, { random: 0, ends: 5, seed: 4 })).not.toEqual(poses);
  });

  it("returns every distinct pose and stops when there are fewer than asked, and skips a k with too few controls", () => {
    const poses = rangePoses(part, { random: 0, ends: 12 });   // a: 2 ends, b: 2 ends
    expect(poses.filter((q) => q.stratum === "two")).toHaveLength(4);
    expect(poses.some((q) => q.stratum === "three" || q.stratum === "four")).toBe(false);
    const one = { parameters: [{ id: "s", controls: [{ key: "a", min: 0, max: 10 }] }], defaults: { a: 2 } };
    expect(rangePoses(one, { ends: 12 }).some((q) => q.name.startsWith("ends"))).toBe(false);
  });
});

describe("sweepRanges", () => {
  // A kernel-free part: build returns a stand-in solid, and throws the subdiv
  // self-intersection message (in the form subdiv/index.js writes it) past a = 8.
  const THROUGH = "subdiv: the body passes through itself between k.s1 and k.s2";
  const stub = {
    ...part,
    parts: { x: {
      build: (k, p) => {
        if (p.a > 8) throw new Error(THROUGH);
        return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
      },
      views: { main: true },
    } },
    views: { main: {} },
  };

  it("lists exactly the poses that throw, with the error, and counts the faces named", () => {
    let cleaned = 0;
    const kernel = { cleanup: () => { cleaned++; } };
    const r = sweepRanges(kernel, stub, undefined, { random: 24, seed: 3 });
    const poses = rangePoses(stub, { random: 24, seed: 3 });
    const bad = poses.filter((q) => ({ ...stub.defaults, ...q.params }).a > 8);
    expect(bad.length).toBeGreaterThan(0);
    expect(r.view).toBe("main");
    expect(r.poses).toBe(poses.length);
    expect(cleaned).toBe(poses.length);
    expect(r.failed).toEqual(bad.map((q) => ({ name: q.name, params: q.params, kind: "error", error: THROUGH })));
    expect(r.faces).toEqual([{ id: "k.s1", count: bad.length }, { id: "k.s2", count: bad.length }]);
  });

  it("gives no faces when no error names one", () => {
    const r = sweepRanges({}, { ...stub, parts: { x: { build: () => { throw new Error("boom"); }, views: { main: true } } } }, "main", { random: 0 });
    expect(r.failed.length).toBe(FIRST.length);
    expect(r.failed[0].error).toBe("boom");
    expect(r.failed[0].kind).toBe("error");
    expect(r.faces).toEqual([]);
  });

  // A stand-in kernel with the build-warning channel buildView drains
  // (kernel.takeBuildWarnings), whose recorder also prints, as the real backends do.
  const warningKernel = () => {
    let pending = [];
    return {
      record: (msg) => { pending.push(msg); console.warn(`partforge: ${msg}`); },
      takeBuildWarnings: () => { const w = pending; pending = []; return w; },
    };
  };
  const FOLD = "subdiv: the body passes through itself: k.s3 folds through itself";
  const warner = {
    ...part,
    parts: { x: {
      build: (k, p) => {
        if (p.a > 8) throw new Error(THROUGH);
        if (p.b < -4) k.record(FOLD);
        k.record("fillet skipped: radius too large"); // an ordinary warning, never a failure
        return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
      },
      views: { main: true },
    } },
    views: { main: {} },
  };

  it("reports a pose whose build warns that the body passes through itself, apart from one that throws", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = sweepRanges(warningKernel(), warner, "main", { random: 0 });
      // b=min warns only. all min (a 0, b -5) warns too. a=max and all max throw.
      expect(r.failed).toEqual([
        { name: "a=max", params: { a: 10 }, kind: "error", error: THROUGH },
        { name: "b=min", params: { b: -5 }, kind: "warning", error: FOLD },
        { name: "all min", params: { a: 0, b: -5 }, kind: "warning", error: FOLD },
        { name: "all max", params: { a: 10, b: 5 }, kind: "error", error: THROUGH },
      ]);
      expect(r.faces).toEqual([{ id: "k.s1", count: 2 }, { id: "k.s2", count: 2 }, { id: "k.s3", count: 2 }]);
      // The reported warning is in the result, so the sweep does not also print it.
      // An ordinary warning still prints.
      const printed = spy.mock.calls.map((c) => String(c[0]));
      expect(printed.some((m) => m.includes("passes through itself"))).toBe(false);
      expect(printed.some((m) => m.includes("fillet skipped"))).toBe(true);
    } finally { spy.mockRestore(); }
  });

  it("reports nothing for a part that builds cleanly at every pose", () => {
    const clean = { ...warner, parts: { x: { ...warner.parts.x, build: () => ({ toMesh: () => ({ positions: [], indices: [] }) }) } } };
    const r = sweepRanges(warningKernel(), clean, "main", {});
    expect(r.failed).toEqual([]);
    expect(r.faces).toEqual([]);
  });
});

describe("sweepRanges on the cage hand", () => {
  let k;
  beforeAll(async () => { k = await bootManifoldKernel(); }, 120000);

  it("builds every listed pose and the defaults build", () => {
    const spy = vi.spyOn(console, "warn");
    try {
      const r = sweepRanges(k, cageHand, undefined, { random: 6 });
      expect(r.poses).toBe(1 + 2 * 11 + 2 + 6);
      expect(r.failed.map((f) => f.name)).not.toContain("defaults");
      for (const f of r.failed) expect(f.kind).toMatch(/^(error|warning)$/);
      expect(spy.mock.calls.some((c) => String(c[0]).includes("passes through itself"))).toBe(false);
    } finally { spy.mockRestore(); }
  }, 300000);
});
