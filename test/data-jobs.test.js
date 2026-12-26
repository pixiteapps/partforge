// The job loop registers a part's `data` before its synchronous build, and drops what an
// earlier part left on the same kernel. The jobs run on a real Manifold kernel.
import { beforeAll, expect, test } from "vitest";
import { handle } from "../src/framework/jobs.js";
import { nodeAssetSources } from "../src/testing/assets.js";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import fixture from "./fixtures/data-cage-part.js";

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

// A job resolves its sources with fetch, which cannot read a file: URL in Node.
const cagePart = { ...fixture, data: nodeAssetSources(fixture.data) };

const unknownCage = 'data: unknown data "cage" — declare it in the part\'s `data` field';

async function generate(part) {
  const posts = [];
  await handle(kernel, part, { type: "generate", subparts: ["body"], view: "v", params: {} }, (m) => posts.push(m));
  return {
    meshes: posts.find((m) => m.type === "meshes"),
    error: posts.find((m) => m.type === "error"),
    phases: posts.filter((m) => m.type === "progress").map((m) => m.phase),
  };
}

test("a declared data file is registered before the build", async () => {
  const { meshes, error, phases } = await generate(cagePart);
  expect(error).toBeUndefined();
  expect(meshes.meshes.map((m) => m.name)).toEqual(["body"]);
  expect(meshes.meshes[0].positions.length).toBeGreaterThan(0);
  expect(phases).toContain("resolving data");
});

// A host sends jobs beside the live build (a capture, an inspect). Their progress reaches
// the same viewer, so a file this kernel already holds must not be announced again: the
// "forging" overlay it raises would have no build to lower it.
test("data already on the kernel is not announced again", async () => {
  expect((await generate(cagePart)).error).toBeUndefined();
  const again = await generate(cagePart);
  expect(again.error).toBeUndefined();
  expect(again.phases).not.toContain("resolving data");
  for (const msg of [
    { type: "capture-generate", jobId: "cap-1-1", subparts: ["body"], view: "v", params: {} },
    { type: "inspect", view: "v", params: {} },
  ]) {
    const posts = [];
    await handle(kernel, cagePart, msg, (m) => posts.push(m));
    expect(posts.some((m) => m.type === "capture-meshes" || m.type === "report")).toBe(true);
    expect(posts.filter((m) => m.type === "progress")).toEqual([]);
  }
});

test("an unset source is skipped with a note, and reading it is the unknown-name error", async () => {
  const { meshes, error, phases } = await generate({ ...fixture, data: { cage: "" } });
  expect(phases).toContain('no data source declared for "cage" — skipping');
  expect(meshes).toBeUndefined();
  expect(error.message).toContain(unknownCage);
});

test("a part with no `data` cannot read the previous part's file", async () => {
  expect((await generate(cagePart)).error).toBeUndefined();
  const { data: _, ...undeclared } = fixture;
  const { meshes, error } = await generate(undeclared);
  expect(meshes).toBeUndefined();
  expect(error.message).toContain(unknownCage);
});

test("a function-valued `data` is refused by name, not read as an empty map", async () => {
  const { error } = await generate({ ...fixture, data: () => cagePart.data });
  expect(error.message).toContain("`data` must be a plain { name: source } map");
});
