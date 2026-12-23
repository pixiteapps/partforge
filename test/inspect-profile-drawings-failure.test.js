// An inspect sent `profileDrawings: true` whose drawing fails still ships its report: no
// `profileDrawings`, no raw `profileSheets`, and every sheet's probe named in
// `profileDrawingsSkipped`. Its own file, because the drawer is mocked to throw here.
import { expect, it, vi } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { handle } from "../src/framework/jobs.js";

vi.mock("../src/framework/oracle/profile-draw/index.js", () => ({
  drawProfileSheets: async () => { throw new Error("drawProfileSheets: boom"); },
}));

it("ships the report without drawings, naming the probes it could not draw", async () => {
  const kernel = await bootManifoldKernel();
  const part = {
    meta: { title: "t", units: "mm" }, parameters: [], defaults: {},
    parts: { a: { label: "A", views: { v: true }, build: (k) => k.box({ size: [1, 1, 1] }) } },
    views: { v: { label: "V" } },
    probes: {
      plate: (k) => k.shape2d([[0, 0], [10, 0], [10, 10], [0, 10]]),
      arms: (k) => ({ a: k.shape2d([[0, 0], [1, 0], [1, 1]]), b: k.shape2d([[3, 0], [4, 0], [4, 1]]) }),
      third: (k) => k.shape2d([[0, 0], [2, 0], [2, 2]]),
    },
  };
  const posts = [];
  await handle(kernel, part, { type: "inspect", view: "v", params: {}, profileDrawings: true }, (m) => posts.push(m));
  const report = posts.find((m) => m.type === "report");
  expect(report).toBeTruthy();
  expect(report.measure).not.toHaveProperty("profileDrawings");
  expect(report.measure).not.toHaveProperty("profileSheets");
  // "third" was past the two-sheet cap already; the two drawn sheets join it.
  expect(report.measure.profileDrawingsSkipped).toEqual(["third", "plate", "arms"]);
});
