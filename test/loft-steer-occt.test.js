// Steered loftSmooth on the exact backend (OCCT only; never boot Manifold here).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";
import { bootOcctKernel } from "../src/testing.js";
import { STEERED } from "./fixtures/steered-lofts.js";

let k;
beforeAll(async () => { k = await bootOcctKernel(); }, 120_000);

test.each(Object.entries(STEERED))("%s matches the mesh backend, is a valid solid and stays fast", (_, { opts, volume }) => {
  const t0 = Date.now();
  const s = k.loftSmooth(opts);
  expect(Math.abs(s.volume() / volume - 1)).toBeLessThan(0.005);
  expect(k._solidProblem(s)).toBe(null);
  expect(Date.now() - t0).toBeLessThan(3000); // ThruSections took 3 to 17 s on some of these
});

test("a wall start unions onto a plate and exports to STEP", async () => {
  const s = k.loftSmooth(STEERED.wall.opts);
  const plate = k.box({ min: [-30, -30, -5], max: [30, 30, 0] });
  const want = plate.volume() + s.volume();
  const body = plate.union(s);
  expect(Math.abs(body.volume() / want - 1)).toBeLessThan(0.001);
  expect(k._solidProblem(body)).toBe(null);
  expect((await k.toSTEP([{ name: "arm", solid: body }])).byteLength).toBeGreaterThan(10000);
}, 30_000);

test("an out-of-range stations is refused here too, though the exact surface does not use it", () => {
  expect(() => k.loftSmooth({ ...STEERED.wall.opts, stations: 1 })).toThrow("loftSmooth: stations must be 2");
});

// Collection can only be forced with --expose-gc, so the lofts run in a child process.
test("cap faces are freed once: garbage collection reports no double delete", () => {
  const script = fileURLToPath(new URL("./helpers/loft-steer-gc.mjs", import.meta.url));
  const run = spawnSync(process.execPath, ["--expose-gc", script], { encoding: "utf8", timeout: 60_000 });
  expect(run.stderr).not.toContain("already deleted");
  expect(run.stdout).toContain("collected");
  expect(run.status).toBe(0);
}, 60_000);

test("a closed steered loft gets the steering refusal", () => {
  expect(() => k.loftSmooth({ ...STEERED.wall.opts, closed: true })).toThrow("loftSmooth: ");
});
