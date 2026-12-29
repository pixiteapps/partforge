// The worker's `photo-view` job: partforge/oracle's photoView, answered as one
// `photo-view-report` message.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NEEDS_FULL_CORE } from "../src/framework/core/core-status.js";
import { projectPoint } from "../src/framework/geometry/photo-camera.js";
import { KernelCapabilityError } from "../src/framework/geometry/errors.js";
import { handle } from "../src/framework/jobs.js";
import { photoView } from "../src/framework/oracle/photo-view.js";
import { bootManifoldKernel } from "../src/testing.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

const box = (k, [x, y, z], [w, d, h]) => k.box({ min: [x, y, z], max: [x + w, y + d, z + h] });
const camera = { from: [130, -190, 120], at: [20, 15, 12], up: [0, 0, 1], fov: 28, aspect: 1.25 };
const part = {
  meta: { title: "L block" },
  parameters: [],
  defaults: { size: 40 },
  views: { assembly: { label: "Assembly" } },
  parts: { block: { views: ["assembly"], build: (k, p) => box(k, [0, 0, 0], [p.size, 30, 12]).union(box(k, [0, 15, 0], [p.size, 15, 30])) } },
  photos: { front: { ref: "abc123", camera } },
};
const FACING = [[2, 0, 2], [38, 0, 2], [2, 0, 11], [38, 0, 10], [20, 0, 6], [4, 15, 28], [36, 15, 29], [20, 15, 20]];
const align = { width: 1000, height: 800, maxEdge: 160, pairs: FACING.map((point) => ({ photo: projectPoint(camera, point), point })) };
const saved = { name: "front", maxWidth: 160, maxHeight: 160 };

const answersTo = async (msg, p = part) => {
  const posts = [];
  await handle(kernel, p, { type: "photo-view", ...msg }, (m) => posts.push(m));
  return posts.filter((m) => m.type !== "progress");
};
const withBuild = (build) => ({ ...part, parts: { block: { ...part.parts.block, build } } });

describe("photo-view job", () => {
  it.each([["pairs", align], ["a saved photo", saved]])("answers %s as photoView does", async (_, request) => {
    const direct = await photoView(kernel, part, request);
    expect(direct.ok).toBe(true);
    expect(await answersTo({ jobId: "photo-1-1", request })).toEqual([{ type: "photo-view-report", jobId: "photo-1-1", ...direct }]);
  });

  it("draws the part at its defaults, whatever params the message carries", async () => {
    const sizes = new Set();
    const watched = withBuild((k, p) => { sizes.add(p.size); return part.parts.block.build(k, p); });
    const [report] = await answersTo({ request: saved, params: { size: 55 } }, watched);
    expect(report.ok).toBe(true);
    expect([...sizes]).toEqual([40]);
  });

  it.each([
    ["a request photoView refuses", part, { name: "side", maxWidth: 100, maxHeight: 100 }, "not declared"],
    ["no request", part, undefined, "pairs must be a list"],
    ["a build that throws", withBuild(() => { throw new Error("no such edge"); }), saved, "no such edge"],
    ["a derive that throws", { ...part, derive: () => { throw new Error("bad ratio"); } }, saved, "bad ratio"],
  ])("answers %s with an error report, as photoView does", async (_, p, request, text) => {
    const direct = await photoView(kernel, p, request);
    expect(direct).toEqual({ ok: false, error: expect.stringContaining(text) });
    expect(await answersTo({ jobId: 3, request }, p)).toEqual([{ type: "photo-view-report", jobId: 3, ...direct }]);
  });

  it.each([
    ["needs-occt", new KernelCapabilityError("shell")],
    ["needs-import-mesh", Object.assign(new Error("not tessellated"), { code: "NEEDS_IMPORT_MESH" })],
    ["error", new WebAssembly.RuntimeError("unreachable")],
  ])("leaves a build that asks for %s to the job loop", async (type, thrown) => {
    const posts = await answersTo({ jobId: 4, request: saved }, withBuild(() => { throw thrown; }));
    expect(posts).toEqual([expect.objectContaining({ type, jobId: 4 })]);
  });

  it("runs again once the engine a build lacked is loaded, and answers once", async () => {
    const build = vi.fn(part.parts.block.build);
    build.mockImplementationOnce(() => { throw Object.assign(new Error("not loaded"), { code: NEEDS_FULL_CORE }); });
    const posts = await answersTo({ jobId: 5, request: saved }, withBuild(build));
    expect(posts).toEqual([expect.objectContaining({ type: "photo-view-report", jobId: 5, ok: true })]);
    expect(build).toHaveBeenCalledTimes(2);
  });
});
