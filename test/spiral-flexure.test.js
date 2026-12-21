// The stroked-profiles reference part (src/parts/spiral-flexure.js), and the guide's
// worked example in "A centreline with a width": two pathProfile spirals stroked into
// arms, unioned to a hub and a frame, the arm gap held by a `_probes` gate, and the
// flat shapes returned by a probe for a profile drawing.
import { beforeAll, expect, test } from "vitest";
import part, { flexureGeometry } from "../src/parts/spiral-flexure.js";
import { bootManifoldKernel, measure } from "../src/testing.js";
import { verify } from "../src/framework/oracle/verify.js";
import { lintPart } from "../src/lint.js";
import { resolveParams } from "../src/framework/part-model.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

test("lints clean: no errors, no warnings, no sampled-curve note", () => {
  const r = lintPart(part);
  expect(r.errors).toEqual([]);
  expect(r.warnings).toEqual([]);
  expect(r.notes.map((f) => f.rule)).not.toContain("sampled-curve-profile");
});

test("verify passes at defaults, the arm-gap probe gate included", () => {
  const v = verify(k, part);
  expect(v.ok).toBe(true);
  const gate = v.cases[0].checks.find((c) => c.scope === "probe");
  expect(gate).toMatchObject({ metric: "armGap.distance", expr: ">=0.3", status: "pass" });
});

test("the arm-overlap gate is a boolean gate: false passes, true fails", () => {
  const v = verify(k, part);
  expect(v.cases[0].checks.find((c) => c.metric === "armGap.overlap")).toMatchObject({ expr: "false", actual: false, status: "pass" });
  const flipped = { ...part, verify: { ...part.verify, expect: { ...part.verify.expect, _probes: { "armGap.overlap": true } } } };
  const f = verify(k, flipped);
  expect(f.ok).toBe(false);
  expect(f.cases[0].checks.find((c) => c.metric === "armGap.overlap")).toMatchObject({ actual: false, status: "fail", pass: false });
});

test("measure builds one watertight plate with no build warnings, and reports both probes", () => {
  const r = measure(k, part, "flexure");
  expect(r.ok).toBe(true);
  const [flexure] = r.subparts;
  expect(flexure.name).toBe("flexure");
  expect(flexure.watertight).toBe(true);
  expect(r.warnings ?? []).toEqual([]);
  expect(r.probes.armGap.overlap).toBe(false);
  expect(r.probes.arms.a.kind).toBe("shape2d");
});

test("the arms keep the declared gap, measured square to them", () => {
  for (const params of [{}, { gap: 0.4, armW: 1 }, { gap: 1.2, hubR: 4, sweep: 540 }]) {
    const { p, d } = resolveParams(part, params);
    const { distance } = part.probes.armGap(k, p, d);
    expect(distance, JSON.stringify(params)).toBeGreaterThanOrEqual(p.gap - 0.005);
    expect(distance, JSON.stringify(params)).toBeLessThan(p.gap + 0.05);
  }
});

test("a sweep too long for the frame is cut back so the last turn still clears it", () => {
  const g = flexureGeometry({ ...part.defaults, sweep: 1080 });
  expect(g.sweep).toBeLessThan(1080);
  expect(g.rEnd + part.defaults.armW / 2 + part.defaults.gap).toBeCloseTo(g.h, 9);
  expect(flexureGeometry(part.defaults).sweep).toBe(720);
});

test("the arms probe returns the flat shapes, captured as one drawable sheet", () => {
  const r = measure(k, part, "flexure", {}, { profileSheets: true });
  expect(r.profileSheets).toHaveLength(1);
  const [sheet] = r.profileSheets;
  expect(sheet.probe).toBe("arms");
  expect(sheet.shapes.map((s) => s.key)).toEqual(["a", "b", "frame"]);
  const ab = sheet.gaps.find((g) => g.a === "a" && g.b === "b");
  expect(ab.distance).toBe(r.probes.armGap.distance);
  expect(sheet.unmeasured).toBeUndefined();
});
