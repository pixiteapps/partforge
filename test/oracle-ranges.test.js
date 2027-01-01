import { describe, it, expect, beforeAll, vi } from "vitest";
import { FINER_ONLY } from "../src/framework/geometry/subdiv/smooth.js";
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

  it("keeps the values a seed gives", () => {
    expect(rangePoses(part, { random: 2, seed: 7 }).slice(-2)).toEqual([
      { name: "random 1", params: { a: 0.117, b: -4.38 }, stratum: "random" },
      { name: "random 2", params: { a: 9.769, b: 1.99 }, stratum: "random" },
    ]);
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
        for (const v of Object.values(q.params)) expect([0, 10]).toContain(v);
        expect(q.params.e).not.toBe(0);                           // e's default is its min
      }
      expect(new Set(group.map((q) => JSON.stringify(q.params))).size).toBe(group.length); // no repeats
    }
    expect(rangePoses(four, { random: 0, ends: 5, seed: 3 })).toEqual(poses);
    expect(rangePoses(four, { random: 0, ends: 5, seed: 4 })).not.toEqual(poses);
  });

  it("returns every distinct pose and stops when there are fewer than asked, and skips a k with too few controls", () => {
    // a: 2 ends, b: 2 ends. Two of the four choices are all min and all max, which are listed once.
    const poses = rangePoses(part, { random: 0, ends: 12 });
    expect(poses.filter((q) => q.stratum === "two")).toHaveLength(2);
    expect(poses.some((q) => q.stratum === "three" || q.stratum === "four")).toBe(false);
    const one = { parameters: [{ id: "s", controls: [{ key: "a", min: 0, max: 10 }] }], defaults: { a: 2 } };
    expect(rangePoses(one, { ends: 12 }).some((q) => q.name.startsWith("ends"))).toBe(false);
  });
});

describe("rangePoses, what counts as a ranged control", () => {
  const withControls = (controls, defaults) => ({ parameters: [{ id: "s", title: "S", controls }], defaults });

  it("sweeps a slider and a number control, never a checkbox or a select with stray bounds", () => {
    const p = withControls([
      { key: "w", label: "W", min: 1, max: 9 },
      { key: "n", label: "N", type: "number", min: 0, max: 4 },
      { key: "flag", label: "Flag", type: "checkbox", min: 0, max: 1 },
      { key: "mode", label: "Mode", type: "select", options: ["a", "b"], min: 0, max: 1 },
    ], { w: 5, n: 2, flag: false, mode: "a" });
    const keys = new Set(rangePoses(p, { ends: 12 }).flatMap((x) => Object.keys(x.params)));
    expect([...keys].sort()).toEqual(["n", "w"]);
  });

  it("gives no combination that repeats all min or all max", () => {
    const three = withControls(["a", "b", "c"].map((key) => ({ key, label: key, min: 0, max: 10 })), { a: 5, b: 5, c: 5 });
    for (const seed of [1, 2, 3, 4, 5]) {
      const ids = rangePoses(three, { ends: 12, random: 0, seed }).map((x) => JSON.stringify(x.params));
      expect(new Set(ids).size).toBe(ids.length);
    }
    // Six of the eight ways to put all three at an end are left.
    expect(rangePoses(three, { ends: 12, random: 0 }).filter((x) => x.stratum === "three")).toHaveLength(6);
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
    expect(r.failed).toEqual(bad.map((q) => ({ name: q.name, params: q.params, kind: "error", error: THROUGH, stratum: q.stratum })));
    expect(r.faces).toEqual([{ id: "k.s1", count: bad.length }, { id: "k.s2", count: bad.length }]);
  });

  it("gives no faces when no error names one", () => {
    const r = sweepRanges({}, { ...stub, parts: { x: { build: () => { throw new Error("boom"); }, views: { main: true } } } }, "main", { random: 0 });
    expect(r.failed.length).toBe(FIRST.length);
    expect(r.failed[0].error).toBe("boom");
    expect(r.failed[0].kind).toBe("error");
    expect(r.faces).toEqual([]);
  });

  it("names the faces alone when only a stroked body's finer mesh shows the crossing", () => {
    const failing = { ...stub, parts: { x: { build: () => { throw new Error(THROUGH + FINER_ONLY); }, views: { main: true } } } };
    expect(sweepRanges({}, failing, "main", { random: 0 }).faces.map((f) => f.id)).toEqual(["k.s1", "k.s2"]);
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
        { name: "a=max", params: { a: 10 }, kind: "error", error: THROUGH, stratum: "one" },
        { name: "b=min", params: { b: -5 }, kind: "warning", error: FOLD, stratum: "one" },
        { name: "all min", params: { a: 0, b: -5 }, kind: "warning", error: FOLD, stratum: "all" },
        { name: "all max", params: { a: 10, b: 5 }, kind: "error", error: THROUGH, stratum: "all" },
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

  // Fails only when a, b and c are all above 8. d is along for the ride.
  const three = { ...four, parts: { x: { build: (k, p) => {
    if (p.a > 8 && p.b > 8 && p.c > 8) throw new Error("boom");
    return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
  }, views: { main: true } } }, views: { main: {} } };

  it("tallies built and clean poses by stratum, and stamps each failed pose", () => {
    const r = sweepRanges({}, three, "main", { random: 0, ends: 12, seed: 1 });
    expect(r.built).toBe(r.poses);
    expect(r.strata.map((s) => s.stratum)).toEqual(["defaults", "one", "two", "three", "four", "all"]);
    expect(r.strata.find((s) => s.stratum === "one")).toEqual({ stratum: "one", poses: 10, clean: 10 });
    expect(r.strata.reduce((n, s) => n + s.poses - s.clean, 0)).toBe(r.failed.length);
    for (const f of r.failed) expect(["three", "four", "all"]).toContain(f.stratum);
    expect(r.stopped).toBeUndefined();
  });

  it("with reduce, names the controls a failing pose needs", () => {
    const r = sweepRanges({}, three, "main", { random: 0, ends: 12, seed: 1, reduce: 3 });
    const reduced = r.failed.filter((f) => f.needs);
    expect(reduced.length).toBeGreaterThan(0);
    expect(reduced.length).toBeLessThanOrEqual(3);
    for (const f of reduced) expect([...f.needs].sort()).toEqual(["a", "b", "c"]);
  });

  it("reduces the poses no single end explains before the ones one does", () => {
    // a at max fails alone. b at max with c at min fails only together.
    const mixed = { ...four, parts: { x: { build: (k, p) => {
      if (p.a > 8 || (p.b > 8 && p.c < 2)) throw new Error("boom");
      return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
    }, views: { main: true } } }, views: { main: {} } };
    const sweep = (reduce) => sweepRanges({}, mixed, "main", { random: 0, ends: 12, seed: 1, reduce }).failed;
    const reducible = sweep(0).filter((f) => Object.keys(f.params).length > 1);
    const pair = reducible.filter((f) => f.params.a !== 10).map((f) => f.name);
    const single = reducible.filter((f) => f.params.a === 10).map((f) => f.name);
    expect(reducible[0].params.a).toBe(10); // the first failed pose is one a=max explains
    expect(pair.length).toBeGreaterThan(0);
    // Raising reduce by one adds the next pose of the order.
    const names = (reduce) => sweep(reduce).filter((f) => f.needs).map((f) => f.name);
    const order = [];
    for (let n = 1; n <= reducible.length; n++) order.push(...names(n).filter((name) => !order.includes(name)));
    expect(order).toEqual([...pair, ...single]);
    expect(sweep(3).some((f) => f.needs && [...f.needs].sort().join() === "b,c")).toBe(true);
  });

  it("reports an empty needs when no single control fixes the pose", () => {
    // Two separate faults: a high, or b high.
    const two = { ...three, parts: { x: { build: (k, p) => { if (p.a > 8 || p.b > 8) throw new Error("boom"); return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) }; }, views: { main: true } } } };
    const r = sweepRanges({}, two, "main", { random: 0, ends: 12, seed: 1, reduce: 50 });
    const both = r.failed.find((f) => f.params.a === 10 && f.params.b === 10 && f.needs);
    expect(both.needs).toEqual([]);
    // a pose with one changed control is never reduced
    expect(r.failed.find((f) => f.stratum === "one").needs).toBeUndefined();
  });

  it("reduces a pose with eight changed controls, never one with nine", () => {
    for (const [count, reduced] of [[8, true], [9, false]]) {
      const keys = Array.from({ length: count }, (_, i) => `k${i}`);
      // Fails only with every control away from its default: the two "all" poses.
      const wide = {
        parameters: [{ id: "s", controls: keys.map((key) => ({ key, min: 0, max: 10 })) }],
        defaults: Object.fromEntries(keys.map((key) => [key, 5])),
        parts: { x: { build: (k, p) => {
          if (keys.every((key) => p[key] !== 5)) throw new Error("boom");
          return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
        }, views: { main: true } } },
        views: { main: {} },
      };
      const r = sweepRanges({}, wide, "main", { random: 0, reduce: 3 });
      expect(r.failed.map((f) => f.name)).toEqual(["all min", "all max"]);
      for (const f of r.failed) expect(f.needs, `${count} keys`).toEqual(reduced ? keys : undefined);
    }
  });

  it("does not print the warnings of a reduction build", () => {
    // Fails with a and b both high. Every other build prints an ordinary warning.
    let printedByBuilds = 0;
    const chatty = { ...three, parts: { x: { build: (k, p) => {
      if (p.a > 8 && p.b > 8) throw new Error("boom");
      printedByBuilds++;
      console.warn("partforge: fillet skipped");
      return { toMesh: () => ({ positions: new Float32Array(0), indices: new Uint32Array(0) }) };
    }, views: { main: true } } } };
    const opts = { random: 0, ends: 12, seed: 1 };
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      sweepRanges({}, chatty, "main", opts);
      const sweepOnly = spy.mock.calls.length;
      expect(sweepOnly).toBe(printedByBuilds);
      spy.mockClear();
      printedByBuilds = 0;
      sweepRanges({}, chatty, "main", { ...opts, reduce: 3 });
      expect(printedByBuilds).toBeGreaterThan(sweepOnly);
      expect(spy.mock.calls.length).toBe(sweepOnly);
    } finally { spy.mockRestore(); }
  });

  it("counts the faces of the sweep's poses only, never of reduction builds", () => {
    const faulty = { ...three, parts: { x: { build: () => { throw new Error(THROUGH); }, views: { main: true } } } };
    const opts = { random: 0, ends: 12, seed: 1 };
    const r = sweepRanges({}, faulty, "main", { ...opts, reduce: 50 });
    expect(r.failed.some((f) => f.needs)).toBe(true);
    expect(r.faces).toEqual(sweepRanges({}, faulty, "main", opts).faces);
    expect(r.built).toBe(r.poses);
  });

  it("stops at the deadline with a well-formed result", () => {
    let t = 0;
    const r = sweepRanges({}, three, "main", { random: 24, ends: 12, reduce: 3, deadline: 5, now: () => t++ });
    expect(r.stopped).toBe("timeout");
    expect(r.built).toBeLessThan(r.poses);
    expect(r.strata.reduce((n, s) => n + s.poses, 0)).toBe(r.built);
  });

  it("gives no needs to a pose whose reduction the deadline cut", () => {
    const opts = { random: 0, ends: 12, seed: 1, reduce: 3 };
    const { poses, failed } = sweepRanges({}, three, "main", opts);
    const first = failed.find((f) => f.needs);
    // Time for the whole sweep and the first pose's reduction, then one build of the second's.
    let t = 0;
    const deadline = poses + Object.keys(first.params).length + 1;
    const r = sweepRanges({}, three, "main", { ...opts, deadline, now: () => t++ });
    expect(r.stopped).toBe("timeout");
    expect(r.built).toBe(r.poses);
    expect(r.failed.filter((f) => f.needs)).toEqual([first]);
  });

  it("throws a build error the caller asks back, instead of listing the pose", () => {
    const coded = { ...three, parts: { x: { build: () => { throw Object.assign(new Error("need core"), { code: "NEEDS_FULL_CORE" }); }, views: { main: true } } } };
    const warn = console.warn;
    let cleaned = 0;
    expect(() => sweepRanges({ cleanup: () => { cleaned++; } }, coded, "main", { rethrow: (e) => e.code === "NEEDS_FULL_CORE" })).toThrow("need core");
    expect(cleaned).toBe(1);
    expect(console.warn).toBe(warn);
    expect(sweepRanges({}, coded, "main", { random: 0 }).failed.length).toBeGreaterThan(0);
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
