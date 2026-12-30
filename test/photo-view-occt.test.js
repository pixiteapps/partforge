// The photo view on the occt worker, where a request goes when the mesh kernel lacks a STEP
// import's triangles. Its own file: OCCT and Manifold never boot in one process.
import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { handle } from "../src/framework/jobs.js";
import { createPhotoViewRequest } from "../src/framework/photo-view-request.js";
import { bootOcctKernel } from "../src/testing/occt.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120_000);

const REQUEST = { name: "front", maxWidth: 80, maxHeight: 80 };
const part = (build) => ({
  meta: { title: "Imported" }, parameters: [], defaults: {},
  imports: {
    step: () => new Uint8Array(readFileSync(new URL("./fixtures/box-10mm.step", import.meta.url))),
    stl: () => new TextEncoder().encode("solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s"),
  },
  views: { assembly: { label: "Assembly" } },
  parts: { box: { views: ["assembly"], build } },
  photos: { front: { ref: "x", camera: { from: [40, -60, 40], at: [5, 5, 5], up: [0, 0, 1], fov: 30, aspect: 1 } } },
});

// The manifold worker's answer is given; the occt worker's is a real job.
function ask(p) {
  const channel = createPhotoViewRequest({
    backendFor: () => "manifold",
    liveDiffers: () => false,
    send: (msg, backend) => {
      if (backend === "occt") handle(k, p, msg, channel.handleMessage);
      else queueMicrotask(() => channel.handleMessage({ type: "needs-import-mesh", jobId: msg.jobId }));
    },
  });
  return channel.request(REQUEST);
}

it("draws a STEP import that no live build has tessellated", async () => {
  expect(await ask(part((kernel) => kernel.import("step")))).toMatchObject({ ok: true, image: expect.stringMatching(/^data:image\/png/) });
});

it.each([
  ["k.implicit", (kernel) => kernel.implicit({ root: { kind: "sphere", r: 1 } })],
  ["k.subdiv", (kernel) => kernel.subdiv(kernel.cage({ box: { size: [4, 4, 4] } }))],
  ["k.mesh", (kernel) => kernel.mesh({ points: [[0, 0, 0], [4, 0, 0], [0, 4, 0], [0, 0, 4]], faces: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]] })],
  ["an STL import", (kernel) => kernel.import("stl")],
])("says plainly that the view mixes kernels when it also holds %s", async (_, other) => {
  const { ok, error } = await ask(part((kernel) => { kernel.import("step"); return other(kernel); }));
  expect(ok).toBe(false);
  expect(error).toMatch(/^this view mixes pieces/);
  expect(error).not.toMatch(/meta\.backend/);
});

it("passes on an offset the exact kernel could not make", async () => {
  const { ok, error } = await ask(part((kernel) => kernel.import("step").offset(-6)));
  expect(ok).toBe(false);
  expect(error).toMatch(/offset-failed: offset\(-6\) produced no valid solid/);
});
