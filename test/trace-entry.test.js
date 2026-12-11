// partforge/trace: the image tracer's published entry. Its whole closure is
// pure JS that a host may run anywhere — main thread, a worker of its own, or
// Node — so nothing in it may reach a DOM, a Node builtin, or a source of
// values that differ from run to run or engine to engine.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { walk, chainTo } from "./helpers/import-graph.js";
import { stripComments } from "./helpers/worker-safety.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const ENTRY = `${ROOT}/src/trace.js`;

test("the entry exports the tracer's surface", async () => {
  const trace = await import("../src/trace.js");
  expect(Object.keys(trace).sort()).toEqual([
    "NONE", "RECIPE_VERSION", "applyEdit", "normalizeRecipe", "parseColors", "traceImage", "validateEdit"]);
});

test("package.json maps ./trace with types", () => {
  const pkg = JSON.parse(readFileSync(`${ROOT}/package.json`, "utf8"));
  expect(pkg.exports["./trace"]).toEqual({ types: "./types/trace.d.ts", default: "./src/trace.js" });
  expect(pkg.typesVersions["*"].trace).toEqual(["./types/trace.d.ts"]);
});

test("the entry's closure is the trace folder, with no bare imports", () => {
  const { files, bare, importer } = walk(ENTRY, "trace entry walk");
  // (The walker reads `from "…"` loosely, so it also returns pieces of strings
  // that hold the word "from"; a real specifier starts with a letter or @.)
  expect([...bare].filter((spec) => /^[@a-z]/i.test(spec))).toEqual([]);
  for (const file of files) {
    const ok = file === ENTRY || file.startsWith(`${ROOT}/src/framework/trace/`) || file === `${ROOT}/src/framework/geometry/js-math.js`;
    expect(ok, ok ? "" : `outside the tracer:\n  ${chainTo(file, importer, ROOT)}`).toBe(true);
  }
  expect(files.size).toBeGreaterThan(8);
});

test("nothing in the closure reads a DOM, a clock, a random number or Math.hypot", () => {
  const { files } = walk(ENTRY, "trace entry walk");
  const BANNED = [/(?<![.\w])document\s*[.[(]/, /(?<![.\w])window\s*[.[(]/, /\bnode:/, /Math\.random/, /Date\.now/, /performance\.now/, /Math\.hypot/];
  for (const file of files) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const re of BANNED) expect(re.test(src), `${file.slice(ROOT.length + 1)} has ${re}`).toBe(false);
  }
});
