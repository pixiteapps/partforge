// A STEP export of a k.subdiv body with strokes on it: no exact surface exists, so it is
// written as its mesh and the export says so. OCCT boots alone in this file, so the meshes the
// Manifold worker would send are made with no kernel: the body is one bare k.subdiv.
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { handle } from "../src/framework/jobs.js";
import { createCage, meshStroked, meshSubdiv } from "../src/framework/geometry/subdiv/index.js";
import { readStrokes } from "../src/framework/geometry/subdiv/stroke-read.js";
import { readStep, refsOf } from "./helpers/step-reader.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120_000);

const box = () => createCage({ box: { size: [20, 20, 20] } });
// Shallow: the smooth surface is well within the volume check of the stroked mesh.
const detail = [{ kind: "fold", path: [[-3, 0, 10], [3, 0, 10]], from: "+z", width: 1.5, depth: 0.2 }];
const partWith = (...options) => ({
  meta: { title: "Skin" }, defaults: {}, views: { all: { label: "All" } },
  parts: { skin: { label: "Skin", views: ["all"], build: (kk) => kk.subdiv(kk.cage({ box: { size: [20, 20, 20] } }), ...options) } },
});
const meshOf = (options) => {
  const snapshot = box().snapshot(), lowered = readStrokes(options, snapshot);
  const { positions, indices } = lowered ? meshStroked(snapshot, "print", lowered) : meshSubdiv(snapshot, "print");
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
};
async function exportStep(...options) {
  const posts = [];
  await handle(k, partWith(...options), { type: "export-step", params: {}, jobId: 1, view: "all", meshes: { skin: meshOf(options[0]) }, exact: ["skin"] }, (m) => posts.push(m));
  const file = posts.find((m) => m.type === "download");
  expect(file, JSON.stringify(posts.find((m) => m.type === "error"))).toBeTruthy();
  const text = new TextDecoder().decode(file.data);
  return { notes: file.notes, data: text.slice(text.indexOf("DATA;")) };
}

describe("a STEP export of a stroked body", () => {
  it("is written as a mesh, with a note", async () => {
    const { notes, data } = await exportStep({ detail });
    expect(notes).toEqual([{ part: "skin", kind: "tessellated", message: "Skin was written as a mesh: k.subdiv with detail has no exact surface" }]);
    expect(data).toContain("TESSELLATED_SOLID");
    expect(data).not.toContain("B_SPLINE_SURFACE_WITH_KNOTS");
  }, 60_000);

  it("keeps only the smooth part exact, beside a union and a label that hold strokes", async () => {
    const cage = (kk) => kk.cage({ box: { size: [20, 20, 20] } });
    const part = { ...partWith(), parts: {
      // The smooth body fills the fold: the mesh is the smooth one's, so no volume check would tell.
      both: { label: "Both", views: ["all"], build: (kk) => kk.union([kk.subdiv(cage(kk)), kk.subdiv(cage(kk), { detail })]) },
      named: { label: "Named", views: ["all"], build: (kk) => kk.subdiv(cage(kk), { detail }).label("skin") },
      smooth: { label: "Smooth", views: ["all"], build: (kk) => kk.subdiv(cage(kk)) },
    } };
    const posts = [];
    await handle(k, part, { type: "export-step", params: {}, jobId: 1, view: "all", meshes: { both: meshOf(), named: meshOf({ detail }), smooth: meshOf() }, exact: ["both", "named", "smooth"] }, (m) => posts.push(m));
    const file = posts.find((m) => m.type === "download");
    expect(file, JSON.stringify(posts.find((m) => m.type === "error"))).toBeTruthy();
    const why = "was written as a mesh: k.subdiv with detail has no exact surface";
    expect(file.notes).toEqual([
      { part: "both", kind: "tessellated", message: `Both ${why}` },
      { part: "named", kind: "tessellated", message: `Named ${why}` },
    ]);
    const es = readStep(new TextDecoder().decode(file.data)), first = (id) => refsOf(es.get(id).body)[0];
    const types = Object.fromEntries([...es.values()].filter((e) => e.type === "SHAPE_DEFINITION_REPRESENTATION").map((e) => {
      const [shape, representation] = refsOf(e.body), product = first(first(first(shape)));
      return [es.get(product).body.match(/^PRODUCT\('([^']*)'/)[1], es.get(representation).type];
    }));
    expect(types).toEqual({ both: "TESSELLATED_SHAPE_REPRESENTATION", named: "TESSELLATED_SHAPE_REPRESENTATION", smooth: "ADVANCED_BREP_SHAPE_REPRESENTATION" });
  }, 60_000);

  // The DATA section's hash was recorded before k.subdiv took a second argument.
  it.each([[], [{}], [{ detail: [] }], [{ detail: [], on: box() }]])("stays exact, byte for byte, with no strokes (%j)", async (...options) => {
    const { notes, data } = await exportStep(...options);
    expect(notes).toBeUndefined();
    expect(createHash("sha256").update(data).digest("hex")).toBe("0f81c4d088c74b24bd014183bb3f90b3d62fb00b06ec4db0f2b1e571fc682947");
  }, 60_000);
});

it("k.subdiv is refused outside a STEP file as before, strokes or none", () => {
  const message = (...options) => { try { k.subdiv(k.cage({ box: { size: [20, 20, 20] } }), ...options); } catch (err) { return err.message; } return null; };
  expect(message()).toMatch(/^subdiv: /);
  expect(message({ detail })).toBe(message());
});
