// Placing strokes is the kernel's work: the worker sends a drag what it placed, refined and
// eased. So the app's main entry must not load the modules that do it.
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { walk, chainTo } from "./helpers/import-graph.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const SUBDIV = `${ROOT}/src/framework/geometry/subdiv`;
const PLACING = ["stroked.js", "stroke-place.js", "stroke-weigh.js", "stroke-diagonals.js", "stroke-ease.js", "mesh-grid.js"];

test("the main entry reaches no module that places strokes", () => {
  const { files, importer } = walk(`${ROOT}/src/index.js`, "subdiv main-entry walk");
  expect(files.has(`${SUBDIV}/stroke-move.js`), "the walk reaches the drag").toBe(true);
  for (const name of PLACING) {
    const file = `${SUBDIV}/${name}`, reached = files.has(file);
    expect(reached, reached ? `the main entry must not load ${name}:\n  ${chainTo(file, importer, ROOT)}` : "").toBe(false);
  }
  // They are there to be found: the geometry worker loads them all.
  const worker = walk(`${ROOT}/src/framework/worker.js`, "subdiv worker walk").files;
  expect(PLACING.filter((name) => !worker.has(`${SUBDIV}/${name}`))).toEqual([]);
});
