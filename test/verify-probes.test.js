// verify.expect._probes: a gate on a probe's value (a probe name, then dotted keys into it).
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { verify } from "../src/framework/oracle/verify.js";
import { measure } from "../src/framework/oracle/measure.js";
import { handle } from "../src/framework/jobs.js";
import { lintPart } from "../src/lint.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

const sq = (k, x, w) => k.shape2d([[x, 0], [x + w, 0], [x + w, 1], [x, 1]]);
const part = (gap, expectProbes, extra = {}) => ({
  meta: { title: "t", units: "mm" }, parameters: [], defaults: {},
  parts: { a: { label: "A", views: { v: true }, build: (k) => k.box({ size: [1, 1, 1] }) } },
  views: { v: { label: "V" } },
  probes: {
    armGap: (k) => sq(k, 0, 1).distanceTo(sq(k, 1 + gap, 1)),
    boom: () => { throw new Error("x"); },
    plain: () => 4,
  },
  verify: { expect: { _probes: expectProbes } },
  ...extra,
});
// The brief wrote the equality gates as "==4"; the assertion DSL spells equality as a bare
// value ("4") and has no "==" form, so they are written that way here.
const probeRow = (r, metric) => r.cases[0].checks.find((c) => c.scope === "probe" && c.metric === metric);

describe("verify.expect._probes", () => {
  it("passes when the probe value satisfies the gate", () => {
    const r = verify(kernel, part(0.3, { "armGap.distance": ">=0.3" }));
    expect(r.ok).toBe(true);
    expect(r.cases[0].checks.find((c) => c.scope === "probe")).toMatchObject({ metric: "armGap.distance", pass: true, actual: 0.3 });
  });
  it("fails when it does not", () => {
    expect(verify(kernel, part(0.1, { "armGap.distance": ">=0.3" })).ok).toBe(false);
  });
  it("gates a bare numeric probe", () => {
    expect(verify(kernel, part(0.3, { plain: "4" })).ok).toBe(true);
  });
  it("a probe that threw is unevaluated, never a pass", () => {
    const r = verify(kernel, part(0.3, { boom: ">=1" }));
    expect(r.ok).not.toBe(true);
    expect(r.cases[0].checks.find((c) => c.metric === "boom")).toMatchObject({ unevaluated: true, pass: null });
  });
  it("a path that lands on a list throws by name", () => {
    expect(() => verify(kernel, part(0.3, { "armGap.a": ">=1" })))
      .toThrow('_probes: "armGap.a" reads a list — a gate needs a number or true/false');
  });
  it("gates a boolean probe value with a boolean expectation", () => {
    const r = verify(kernel, part(0.3, { "armGap.overlap": false }));
    expect(r.ok).toBe(true);
    expect(probeRow(r, "armGap.overlap")).toMatchObject({ pass: true, actual: false, status: "pass" });
    expect(r).toMatchObject({ declared: 1, evaluated: 1 });
    const f = verify(kernel, part(0.3, { "armGap.overlap": true }));
    expect(f.ok).toBe(false);
    expect(probeRow(f, "armGap.overlap")).toMatchObject({ pass: false, actual: false, status: "fail" });
  });
  it("a boolean expectation on a number throws by name", () => {
    expect(() => verify(kernel, part(0.3, { "armGap.distance": true })))
      .toThrow('_probes: "armGap.distance" reads a number — write a comparison such as ">=0.3"');
  });
  it("a number-form expectation on a boolean throws by name", () => {
    for (const expr of [">=0.3", "0", 1]) {
      expect(() => verify(kernel, part(0.3, { "armGap.overlap": expr })))
        .toThrow('_probes: "armGap.overlap" reads true or false — write true or false');
    }
  });
  it("a value that is text, an object or a list throws by name", () => {
    const p = part(0.3, { "s": ">=1" });
    p.probes = { s: () => "hi", o: () => ({ x: 1 }), l: () => [1, 2] };
    expect(() => verify(kernel, p)).toThrow('_probes: "s" reads text — a gate needs a number or true/false');
    p.verify.expect._probes = { o: true };
    expect(() => verify(kernel, p)).toThrow('_probes: "o" reads an object — a gate needs a number or true/false');
    p.verify.expect._probes = { l: ">=1" };
    expect(() => verify(kernel, p)).toThrow('_probes: "l" reads a list — a gate needs a number or true/false');
  });
  it("a path past the end of the value is still unevaluated, not thrown", () => {
    expect(probeRow(verify(kernel, part(0.3, { "armGap.nope": false })), "armGap.nope")).toMatchObject({ unevaluated: true, pass: null });
  });
  it("a sub-part may still be named probes", () => {
    const p = part(0.3, undefined, {
      parts: { probes: { label: "P", views: { v: true }, build: (k) => k.box({ size: [1, 1, 1] }) } },
      verify: { expect: { probes: { volume: ">0" } } },
    });
    const r = verify(kernel, p);
    expect(r.ok).toBe(true);
    expect(r.cases[0].checks).toContainEqual(expect.objectContaining({ scope: "subpart", subpart: "probes", metric: "volume", pass: true }));
  });
  it("the function form of expect may return _probes", () => {
    const p = part(0.3, undefined, { verify: { expect: () => ({ _probes: { plain: "4" } }) } });
    expect(verify(kernel, p).ok).toBe(true);
  });

  // Beyond the brief's cases.
  it("a check row names the probe path and nothing else", () => {
    const row = probeRow(verify(kernel, part(0.3, { "armGap.distance": { expr: ">=0.5", hint: "widen the gap" } })), "armGap.distance");
    expect(row).toMatchObject({ scope: "probe", subpart: null, metric: "armGap.distance", kind: "gate", expr: ">=0.5",
      actual: 0.3, status: "fail", pass: false, hint: "widen the gap" });
  });
  it("counts a probe gate as declared and evaluated", () => {
    const r = verify(kernel, part(0.3, { plain: "4", "armGap.distance": ">=0.3" }));
    expect(r).toMatchObject({ declared: 2, evaluated: 2 });
  });
  it("a probe name that the part does not declare throws, as an unknown metric does", () => {
    expect(() => verify(kernel, part(0.3, { nope: ">=1" }))).toThrow(/_probes: "nope" is not a declared probe/);
  });
  it("a vector comparison on a probe gate throws by name", () => {
    for (const expr of ["<=[1,2,3]", ">=[1,*,1]", "[0..1,0..1,0..1]"]) {
      expect(() => verify(kernel, part(0.3, { "armGap.distance": expr })))
        .toThrow('_probes: "armGap.distance" reads one number — a vector comparison does not apply');
    }
  });
  it("a _probes value that is not an object throws by name", () => {
    for (const bad of [">=0.3", ["plain"]]) expect(() => verify(kernel, part(0.3, bad))).toThrow(/_probes: must be an object/);
  });
  it("a path past the probe's value is unevaluated", () => {
    expect(probeRow(verify(kernel, part(0.3, { "plain.x": ">=1" })), "plain.x")).toMatchObject({ unevaluated: true, pass: null });
  });
  it("a probe whose own name has a dot is read by its whole name", () => {
    const p = part(0.3, { "gap.inner.distance": ">=0.3" });
    p.probes = { "gap.inner": p.probes.armGap };
    expect(probeRow(verify(kernel, p), "gap.inner.distance")).toMatchObject({ pass: true, actual: 0.3 });
  });
  it("re-measures run only the probes a gate reads", () => {
    const calls = [];
    const measureFn = (k, pt, view, params, opts) => { calls.push(opts.probes); return measure(k, pt, view, params, opts); };
    verify(kernel, part(0.3, { "armGap.distance": ">=0.3" }), { measureFn });
    expect(calls).toEqual([["armGap"]]);
    calls.length = 0;
    verify(kernel, part(0.3, undefined, { verify: { expect: { a: { volume: ">0" } } } }), { measureFn });
    expect(calls).toEqual([false]);
  });
  it("a seed measured without the probe a gate reads is not reused", () => {
    const p = part(0.3, { plain: "4" });
    const seed = { params: {}, result: measure(kernel, p, "v", {}, { probes: false }) };
    const r = verify(kernel, p, { seed });
    expect(probeRow(r, "plain")).toMatchObject({ pass: true });
    // ... and on a quick lap, which measures nothing, the gate is withheld rather than skipped.
    const q = verify(kernel, p, { seed, quick: true });
    expect(probeRow(q, "plain")).toMatchObject({ unevaluated: true, pass: null });
    expect(q.ok).toBeNull();
  });
});

describe("measure({ probes })", () => {
  it("runs only the named probes, all when true or absent, none when false", () => {
    const p = part(0.3, {});
    expect(Object.keys(measure(kernel, p, "v", {}, { probes: ["plain"] }).probes)).toEqual(["plain"]);
    expect(Object.keys(measure(kernel, p, "v", {}).probes)).toEqual(["armGap", "boom", "plain"]);
    expect(Object.keys(measure(kernel, p, "v", {}, { probes: true }).probes)).toEqual(["armGap", "boom", "plain"]);
    expect(measure(kernel, p, "v", {}, { probes: false })).not.toHaveProperty("probes");
    expect(measure(kernel, p, "v", {}, { probes: [] })).not.toHaveProperty("probes");
  });
});

describe("the inspect job", () => {
  it("evaluates a _probes gate", async () => {
    const posts = [];
    await handle(kernel, part(0.1, { "armGap.distance": ">=0.3" }), { type: "inspect", view: "v", params: {} }, (m) => posts.push(m));
    const report = posts.find((m) => m.type === "report");
    expect(report.verify.ok).toBe(false);
    expect(probeRow(report.verify, "armGap.distance")).toMatchObject({ pass: false, actual: 0.1 });
  });
});

describe("lint", () => {
  const ids = (findings) => findings.map((f) => f.rule);
  // `boom` throws on purpose above, which lint reports (probe-throws): left out here.
  const lintable = (expectProbes) => { const p = part(0.3, expectProbes); delete p.probes.boom; return p; };
  it("a part declaring expect._probes lints clean", () => {
    expect(ids(lintPart(lintable({ "armGap.distance": ">=0.3", plain: "4" })).errors)).toEqual([]);
  });
  it("a _probes key naming an undeclared probe is an unknown-metric error", () => {
    const r = lintPart(lintable({ "armGapp.distance": ">=0.3" }));
    const f = r.errors.find((e) => e.rule === "verify-unknown-metric");
    expect(f).toBeTruthy();
    expect(f.message).toMatch(/armGapp/);
    expect(f.fix ?? f.hint ?? "").toMatch(/armGap/);
    expect(ids(r.errors)).not.toContain("verify-unknown-subpart");
  });
  it("a boolean _probes expectation lints clean; a literal that is neither a number form nor a boolean does not", () => {
    expect(ids(lintPart(lintable({ "armGap.overlap": false })).errors)).toEqual([]);
    for (const bad of ["false", "yes", { x: 1 }, null]) {
      expect(ids(lintPart(lintable({ "armGap.overlap": bad })).errors), JSON.stringify(bad)).toContain("verify-bad-expr");
    }
  });
  it("a _probes expectation that is not a valid scalar assertion is a bad-expr error", () => {
    expect(ids(lintPart(lintable({ plain: ">=>" })).errors)).toContain("verify-bad-expr");
    expect(ids(lintPart(lintable({ plain: "<=[1,2,3]" })).errors)).toContain("verify-bad-expr");
  });
  it("a _probes value that is not an object is a bad-expr error", () => {
    for (const bad of [">=0.3", ["plain"]]) {
      const f = lintPart(lintable(bad)).errors.find((e) => e.rule === "verify-bad-expr");
      expect(f, JSON.stringify(bad)).toBeTruthy();
      expect(f.path ?? f.where ?? "").toMatch(/verify\.expect\._probes/);
    }
  });
});

describe("a probe named like a metric", () => {
  it("is never read as that metric's gate (min wall, the wall band, overhang)", () => {
    const p = part(0.3, { wall: ">=1", minWall: "<=9", overhangArea: "4" });
    p.probes = { wall: () => 2, minWall: () => 3, overhangArea: () => 4 };
    const calls = [];
    const measureFn = (k, pt, view, params, opts) => { calls.push(opts); return measure(k, pt, view, params, opts); };
    const r = verify(kernel, p, { measureFn });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ minWall: false, overhang: null });
  });
});
