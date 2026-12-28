// The mesh start's cost on a cage near MAX_CAGE_FACES. The dry run of a build calls the
// real createCage on every move of a cage drag, so reading the mesh has to be cheap.
//
// Timed in CPU milliseconds of the calibration machine (test/helpers/cpu-pace.js).
import { expect, it } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/index.js";
import { quadSphere } from "./helpers/quad-sphere.js";
import { cpuMs } from "./helpers/cpu-pace.js";

const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const mesh = quadSphere(18);

it("reads a 1,944-face mesh back unchanged", () => {
  expect(mesh.faces).toHaveLength(1944);
  expect(mesh.points).toHaveLength(1946);
  const { points, faces } = createCage({ mesh }).snapshot();
  expect(points).toEqual(mesh.points);
  expect(faces).toEqual(mesh.faces);
});

it("reads a 1,944-face mesh in under 8 ms", () => {
  const ms = median(Array.from({ length: 7 }, () => {
    const t = cpuMs();
    createCage({ mesh });
    return cpuMs() - t;
  }));
  if (process.env.PF_PERF_LOG) console.log(`createCage, 1,944 faces: ${ms.toFixed(2)} ms`);
  expect(ms).toBeLessThan(8);
});
