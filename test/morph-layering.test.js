// partforge/morph is a player of its own: it must never pull in the main viewer,
// a kernel or the oracle, and its worker must run without a DOM.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { chainTo, walk } from "./helpers/import-graph.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const FORBIDDEN = [/\/viewer\.js$/, /\/mount\.js$/, /\/oracle(\/|\.js$)/, /\/geometry\//, /\/core\//, /\/testing(\/|\.js$)/, /\/morph-spike\//];
const KERNELS = /^(manifold-3d|replicad)/;
const DOM_GLOBALS = ["document", "window", "localStorage", "sessionStorage", "HTMLElement", "customElements", "matchMedia", "requestAnimationFrame", "ResizeObserver"];
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

test("partforge/morph reaches no viewer, mount, kernel or oracle", () => {
  const { files, bare, importer } = walk(`${ROOT}/src/morph.js`, "morph walk");
  expect([...files].some((file) => file.endsWith("/morph/scene.js"))).toBe(true);
  for (const file of files) {
    expect(FORBIDDEN.some((rule) => rule.test(file)), chainTo(file, importer, ROOT)).toBe(false);
  }
  for (const name of bare) expect(KERNELS.test(name), chainTo(name, importer, ROOT)).toBe(false);
});

test("the morph worker touches no DOM global and loads no package", () => {
  const { files, bare, importer } = walk(`${ROOT}/src/framework/morph/worker.js`, "morph worker walk");
  for (const file of files) {
    const src = stripComments(readFileSync(file, "utf8"));
    const hit = DOM_GLOBALS.find((name) => new RegExp(`\\b${name}\\b`).test(src));
    expect(hit, hit && `${hit} in ${chainTo(file, importer, ROOT)}`).toBeUndefined();
  }
  expect([...bare]).toEqual([]);
});
