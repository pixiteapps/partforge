// The two geometry-free kernels (geometry/probe.js and pose-probe-core.js) have no data files
// to read, so k.data refuses there by a coded error unless the caller hands it the data. What
// partforge trusts follows from that: a refused build is untrusted and rebuilds normally.
import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { detectBackends } from "../src/framework/backend-select.js";
import { untrustedRebuilds } from "../src/framework/collide/untrusted-reads.js";
import { resolveData } from "../src/framework/data.js";
import { createProbeKernel, createValidatingProbe, runValidatingProbe } from "../src/framework/geometry/probe.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import part from "./fixtures/data-cage-part.js";

const REFUSED = expect.objectContaining({ code: "DATA_IN_DRY_RUN", message: "data is read only in a real build" });
const ctx = { view: "v", p: { bulge: 0 }, d: {} };
const unitBox = (k) => k.box({ size: [1, 1, 1] });
const partWith = (build, extra = {}) => ({ defaults: {}, parts: { body: { views: ["v"], build } }, views: { v: { label: "V" } }, ...extra });

let data;
beforeAll(async () => { data = await resolveData({ cage: readFileSync(part.data.cage) }); });

test("createProbeKernel refuses k.data", () => {
  const { kernel } = createProbeKernel();
  expect(() => kernel.data("cage")).toThrow(REFUSED);
});

test("createProbeKernel serves a handed map", () => {
  const { kernel } = createProbeKernel({ data });
  const first = kernel.data("cage");
  expect(first.points.shape).toEqual([8, 3]);
  expect(first.points.data[0]).toBe(-10);
  first.points.data[0] = 99;
  first.points.shape[0] = 0;
  expect(kernel.data("cage").points.data[0]).toBe(-10);
  expect(kernel.data("cage").points.shape).toEqual([8, 3]);
  expect(data.get("cage").arrays.points.data[0]).toBe(-10);
});

test("a name the handed map lacks is refused the same way, in both kernels", () => {
  expect(() => createProbeKernel({ data }).kernel.data("other")).toThrow(REFUSED);
  const sp = { build: (k) => { k.data("other"); return unitBox(k); } };
  expect(probeSubPartPose(sp, ctx, { data })).toMatchObject({ trusted: false, dataRefused: true });
});

test("a refusal counts as a query read, and data handed over does not", () => {
  const refused = createValidatingProbe();
  expect(() => refused.kernel.data("cage")).toThrow(REFUSED);
  expect(refused.queried).toEqual(["k.data()"]);
  const served = createValidatingProbe({ data });
  served.kernel.data("cage");
  expect(served.queried).toEqual([]);
  expect(served.issues).toEqual([]);
});

test("the pose probe refuses k.data", () => {
  for (const scope of ["build", "full"]) {
    expect(probeSubPartPose(part.parts.body, ctx, { scope })).toMatchObject({ trusted: false, threw: true, dataRefused: true });
  }
});

test("a build that swallows the refusal is still untrusted", () => {
  const swallows = { build: (k) => { try { k.data?.("x"); } catch { /* builds without it */ } return unitBox(k); } };
  const probe = probeSubPartPose(swallows, ctx, { scope: "build" });
  expect(probe.trusted).toBe(false);
  expect(probe.dataRefused).toBe(true);
  expect(probe.threw).toBeUndefined();
});

test("a build that rethrows the refusal as its own error is still marked refused", () => {
  const rethrows = { build: (k) => { try { return k.data("x"); } catch { throw new Error("no hand"); } } };
  expect(probeSubPartPose(rethrows, ctx)).toMatchObject({ trusted: false, threw: true, dataRefused: true });
});

test("a build that never reads data carries no refusal", () => {
  expect(probeSubPartPose({ build: unitBox }, ctx)).not.toHaveProperty("dataRefused");
  expect(probeSubPartPose({ build: () => { throw new Error("bad maths"); } }, ctx)).not.toHaveProperty("dataRefused");
});

test("the pose probe trusts a build handed its data", () => {
  const probe = probeSubPartPose(part.parts.body, ctx, { scope: "build", data });
  expect(probe.trusted).toBe(true);
  expect(probe.cages.length).toBe(1);
  expect(probe.cagePosable).toBe(true);
  expect(probe).not.toHaveProperty("dataRefused");
  const moved = probeSubPartPose(part.parts.body, { ...ctx, p: { bulge: 2 } }, { scope: "build", data });
  expect(moved.baseHash).not.toBe(probe.baseHash);
  expect(moved.shapeHash).toBe(probe.shapeHash);
});

test("detectBackends answers manifold", () => {
  expect(detectBackends(part)).toEqual({ body: "manifold" });
});

test("detectBackends sees past k.data when handed the data", () => {
  const shelled = partWith((k) => { k.data("cage"); return unitBox(k).shell({ t: 0.1, open: { dir: "Z" } }); });
  expect(detectBackends(shelled)).toEqual({ body: "manifold" });
  expect(detectBackends(shelled, {}, { data })).toEqual({ body: "occt" });
});

test("runValidatingProbe carries the code", () => {
  const refused = runValidatingProbe(part, { bulge: 0 }, {});
  expect(refused.throws[0].code).toBe("DATA_IN_DRY_RUN");
  expect(refused.probeThrows[0].code).toBe("DATA_IN_DRY_RUN");
  const plain = runValidatingProbe(partWith(() => { throw new Error("bad maths"); }), {}, {});
  expect(plain.throws[0].code).toBeUndefined();
  const served = runValidatingProbe(part, { bulge: 0 }, {}, { data });
  expect(served.throws).toEqual([]);
  expect(served.probeThrows).toEqual([]);
});

// The reads such a build makes on the probe kernel are the ones of its no-data branch, so a
// motion judged by them could be swept rigidly while the real build changes shape.
test("a build that swallows the refusal rebuilds for every motion", () => {
  const swallows = partWith((k, p) => {
    let size = 1;
    try { size = k.data("x").a.data[0] * p.open; } catch { /* builds without it */ }
    return k.box({ size: [size, 1, 1] });
  }, { defaults: { open: 1 } });
  expect(untrustedRebuilds(swallows, "body", { open: 1 }, ["open"])).toBe(true);
});
