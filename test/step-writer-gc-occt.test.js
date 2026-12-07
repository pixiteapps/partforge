// The STEP writer's native objects are freed exactly once (src/framework/geometry/occt-step.js).
// A double free there corrupted OCCT's heap at a moment set by the garbage collector, so a
// later export in the same worker failed with "memory access out of bounds". Garbage
// collection can only be forced with --expose-gc, so the exports run in a child process
// (test/helpers/step-writer-gc.mjs). OCCT only, no Manifold.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("STEP exports with garbage collection forced between them free nothing twice", () => {
  const script = fileURLToPath(new URL("./helpers/step-writer-gc.mjs", import.meta.url));
  const run = spawnSync(process.execPath, ["--expose-gc", script], { encoding: "utf8", timeout: 120000 });
  const line = run.stdout.trim().split("\n").at(-1);
  expect(line, run.stderr).toMatch(/^\{/);
  const { errors, exports } = JSON.parse(line);
  expect(errors).toEqual([]);
  expect(exports).toBe(4);
}, 150000);
