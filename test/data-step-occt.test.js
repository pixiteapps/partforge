// A STEP export of a part whose body is a subdivision cage read from k.data. OCCT cannot
// build k.subdiv, so the export must mesh the body on Manifold first. The real export
// controller and the real split (organicExportParts, exactExportParts) drive the real OCCT
// job here, wired as mount.js wires them. OCCT boots alone in this file, so the Manifold
// worker is a stand-in that answers with a fixed mesh (its half is in
// data-export-select.test.js).
import { beforeAll, describe, expect, it } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { exactExportParts, organicExportParts } from "../src/framework/backend-select.js";
import { createExportController } from "../src/framework/export-controller.js";
import { handle } from "../src/framework/jobs.js";
import { nodeAssetSources } from "../src/testing/assets.js";
import fixture from "./fixtures/data-cage-part.js";

let kernel;
beforeAll(async () => { kernel = await bootOcctKernel(); }, 120000);

const cagePart = { ...fixture, data: nodeAssetSources(fixture.data) };

// A 10 mm tetrahedron at the origin, as Manifold would hand it over.
const tet = () => ({
  positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10),
  indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3),
});

function setup(part) {
  const sent = [];
  const files = [];
  const kits = [];
  const reply = (m) => controller.handleMessage(m, (file) => files.push(file), (kit) => kits.push(kit));
  const controller = createExportController({
    send: (msg, backend) => {
      sent.push({ msg, backend });
      if (backend === "occt") handle(kernel, part, msg, reply);
      else reply({ type: "subpart-meshes", jobId: msg.jobId, meshes: Object.fromEntries(msg.parts.map((name) => [name, tet()])) });
    },
    currentView: () => "v",
    title: () => part.meta.title,
    organicFor: (options) => organicExportParts(part, options),
    exactFor: (options) => exactExportParts(part, options),
  });
  return { controller, sent, files, kits };
}
const textOf = async (data) => new TextDecoder().decode(data instanceof Blob ? await data.arrayBuffer() : data);

describe("STEP export of a data-built subdivision body", () => {
  it("writes the body as a tessellated solid", async () => {
    const { controller, sent, files } = setup(cagePart);
    await expect(controller.exportParts({ format: "step" })).resolves.toEqual({ notes: [] });
    expect(sent.map(({ msg, backend }) => [msg.type, backend])).toEqual([["mesh-subparts", "manifold"], ["export-step", "occt"]]);
    expect(sent[1].msg).not.toHaveProperty("exact");
    const text = await textOf(files[0].data);
    expect(text).toContain("ISO-10303-21");
    expect(text).toContain("TESSELLATED_SOLID");
  }, 60000);

  it("writes it in a kit's STEP 3D section too", async () => {
    const { controller, kits } = setup(cagePart);
    await controller.exportKit({ sections: { "3d": { parts: ["body"], options: { format: "step" } } } });
    const step = kits[0].entries.find((entry) => /^print\/.*\.step$/.test(entry.path));
    expect(step?.kind).toBe("model-step");
    const text = await textOf(step.data);
    expect(text).toContain("ISO-10303-21");
    expect(text).toContain("TESSELLATED_SOLID");
  }, 60000);

  it("keeps a sub-part that reads no data exact beside it", async () => {
    const plate = { views: ["v"], build: (k) => k.box({ size: [10, 10, 2] }) };
    const { controller, sent, files } = setup({ ...cagePart, parts: { ...cagePart.parts, plate } });
    await controller.exportParts({ format: "step" });
    expect(sent[0].msg.parts).toEqual(["body"]);
    const text = await textOf(files[0].data);
    expect(text).toContain("TESSELLATED_SOLID");
    expect(text).toContain("MANIFOLD_SOLID_BREP");
  }, 60000);

  it("writes a part pinned to OCCT as an exact solid, shell and all", async () => {
    const cup = { views: ["v"], build: (k) => k.box({ size: k.data("cage").points.shape.concat(6) }).shell({ t: 0.5, open: { dir: "Z" } }) };
    const { controller, sent, files } = setup({ ...cagePart, meta: { ...cagePart.meta, backend: "occt" }, parts: { body: cup } });
    await controller.exportParts({ format: "step" });
    expect(sent.map(({ msg, backend }) => [msg.type, backend])).toEqual([["export-step", "occt"]]);
    const text = await textOf(files[0].data);
    expect(text).toContain("MANIFOLD_SOLID_BREP");
    expect(text).not.toContain("TESSELLATED_SOLID");
    expect(text.match(/ADVANCED_FACE/g).length).toBeGreaterThan(6); // a plain box has six
  }, 60000);

  it("exports a data part with no organic op", async () => {
    const boxed = { views: ["v"], build: (k) => k.box({ size: k.data("cage").points.shape.concat(2) }) };
    const { controller, files } = setup({ ...cagePart, parts: { body: boxed } });
    await controller.exportParts({ format: "step" });
    expect(await textOf(files[0].data)).toContain("TESSELLATED_SOLID");
  }, 60000);
});
