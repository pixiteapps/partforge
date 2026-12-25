// Which sub-parts a STEP export meshes when their builds read k.data. The dry run behind that
// split has no data to read, so it cannot see whether such a build goes on to k.subdiv or
// k.implicit: the sub-part is meshed on Manifold, and never tried as an exact solid.
import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { exactExportParts, organicExportParts } from "../src/framework/backend-select.js";
import { resolveData } from "../src/framework/data.js";
import { handle } from "../src/framework/jobs.js";
import { nodeAssetSources } from "../src/testing/assets.js";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import creature from "./fixtures/cage-creature.js";
import fixture from "./fixtures/data-cage-part.js";

const unitBox = (k) => k.box({ size: [1, 1, 1] });
const cageBody = (k) => k.subdiv(k.cage({ box: { size: [10, 10, 10] } }));
const partWith = (build) => ({ defaults: {}, parts: { body: { views: ["v"], build } }, views: { v: { label: "V" } } });
const inView = { view: "v" };

test("a data-built subdivision body is organic and not exact", () => {
  expect(organicExportParts(fixture, inView)).toEqual(["body"]);
  expect(exactExportParts(fixture, inView)).toEqual([]);
});

test("so is a data-built body with no organic op, which the dry run cannot tell apart", () => {
  const boxed = partWith((k) => k.box({ size: [k.data("cage").points.data.length, 1, 1] }));
  expect(organicExportParts(boxed, inView)).toEqual(["body"]);
  expect(exactExportParts(boxed, inView)).toEqual([]);
});

test("a data part pinned to OCCT is neither organic nor exact: OCCT builds it like any other", () => {
  const shelled = partWith((k) => { k.data("cage"); return unitBox(k).shell({ t: 0.1, open: { dir: "Z" } }); });
  const pinned = { ...shelled, meta: { backend: "occt" } };
  expect(organicExportParts(pinned, inView)).toEqual([]);
  expect(exactExportParts(pinned, inView)).toEqual([]);
  expect(organicExportParts(shelled, inView)).toEqual(["body"]);
  expect(organicExportParts({ ...shelled, meta: { backend: "manifold" } }, inView)).toEqual(["body"]);
});

test("a refusal the build swallows counts the same", () => {
  const swallows = partWith((k) => { try { k.data("cage"); } catch { /* builds without it */ } return cageBody(k); });
  expect(organicExportParts(swallows, inView)).toEqual(["body"]);
  expect(exactExportParts(swallows, inView)).toEqual([]);
});

test("a body that reaches k.subdiv before k.data is not exact either", () => {
  const late = partWith((k) => cageBody(k).cut(k.box({ size: k.data("cage").points.shape })));
  expect(organicExportParts(late, inView)).toEqual(["body"]);
  expect(exactExportParts(late, inView)).toEqual([]);
});

test("handed the data, the split is the one the build's own ops give", async () => {
  const data = await resolveData({ cage: readFileSync(fixture.data.cage) });
  expect(exactExportParts(fixture, { ...inView, data })).toEqual(["body"]);
  const boxed = partWith((k) => { k.data("cage"); return unitBox(k); });
  expect(organicExportParts(boxed, { ...inView, data })).toEqual([]);
});

test("a part that reads no data splits as it did", () => {
  expect(organicExportParts(creature, { view: "creature" })).toEqual(["creature"]);
  expect(exactExportParts(creature, { view: "creature" })).toEqual(["creature"]);
  const throwing = partWith(() => { throw new Error("bad maths"); });
  expect(organicExportParts(throwing, inView)).toEqual([]);
});

// The Manifold leg of the export, on the sub-parts the split names.
let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

test("the Manifold worker meshes the sub-part the split names", async () => {
  const posts = [];
  await handle(kernel, { ...fixture, data: nodeAssetSources(fixture.data) },
    { type: "mesh-subparts", jobId: "mesh-1-1", parts: organicExportParts(fixture, inView), view: "v", params: {}, quality: "print" },
    (m) => posts.push(m));
  const reply = posts.find((m) => m.type === "subpart-meshes");
  expect(reply, JSON.stringify(posts)).toBeTruthy();
  expect(reply.meshes.body.indices.length).toBeGreaterThan(0);
});
