// The geometry Web Worker's import closure is a layering boundary, and until now it
// was held only by discipline. Nothing statically reachable from src/framework/worker.js
// may touch the DOM, three.js, or Node — the worker has no `document`, no `window`, and
// no `node:fs`. A contributor who imports tooltip.js into jobs.js for one convenient
// helper passes every other test in this suite and only explodes at worker runtime with
// "document is not defined", inside a WASM-booting worker, with no stack worth reading.
// So walk the graph and assert it.
//
// This is also what keeps the src/framework/oracle/ vs src/testing/ split honest: the
// oracle (measure/verify/build/BVH) runs inside this worker for the `inspect` job, while
// src/testing/ boots kernels from disk and writes PNGs. If someone moves a Node-only
// helper back under the oracle, the `node:` check below names the chain.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { walk, chainTo } from "./helpers/import-graph.js";
import { DOMAINS } from "../src/framework/domains/registry.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const ENTRY = `${ROOT}/src/framework/worker.js`;

// The banned packages, Node builtins and main-thread globals live in helpers/worker-safety.js,
// shared with kinematics-entry.test.js so the two guards cannot drift.
import { BANNED_PACKAGES, NODE_BUILTINS, DOM_GLOBALS, stripComments } from "./helpers/worker-safety.js";

const graph = () => walk(ENTRY, "worker-layering walk");

test("the worker import closure reaches no Node builtin", () => {
  const { bare, importer } = graph();
  for (const spec of bare) {
    const name = spec.replace(/^node:/, "").split("/")[0];
    const isBuiltin = spec.startsWith("node:") || NODE_BUILTINS.includes(name);
    expect(isBuiltin, isBuiltin
      ? `the geometry worker must not import the Node builtin "${spec}":\n  ${chainTo(spec, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("the worker import closure reaches no DOM-bound package", () => {
  const { bare, importer } = graph();
  for (const banned of BANNED_PACKAGES) {
    expect(bare.has(banned), bare.has(banned)
      ? `the geometry worker must not import "${banned}":\n  ${chainTo(banned, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("no module in the worker closure touches a main-thread-only global", () => {
  const { files, importer } = graph();
  for (const file of files) {
    const src = stripComments(readFileSync(file, "utf8"));
    const hit = DOM_GLOBALS.find((g) => new RegExp(`\\b${g}\\b`).test(src));
    expect(hit == null, hit
      ? `the geometry worker has no \`${hit}\` — this module cannot be in its import closure:\n  ${chainTo(file, importer, ROOT)}`
      : "").toBe(true);
  }
});

test("the worker import closure reaches nothing under src/framework/ingest/", () => {
  // The only DOM-dependent module in the vector2d feature (svg-ingest.js's own
  // header comment) — it runs paper.js's importSVG + a DOMParser normalization
  // pass, both of which need a real DOM, in the browser host that runs ingest
  // once per artwork. Nothing under here may reach the worker: today the DOM
  // check above happens to catch it too, but only because the word `document`
  // survives in a few error strings there by accident — this branch already
  // demonstrates that accident is fragile (vector-format.js was renamed
  // "document" → "file" in its own error text so THAT module could safely
  // enter the worker). Assert the actual invariant directly instead of relying
  // on incidental wording.
  const { files, importer } = graph();
  for (const file of files) {
    const inIngest = file.startsWith(`${ROOT}/src/framework/ingest/`);
    expect(inIngest, inIngest
      ? `src/framework/ingest/ is DOM-dependent; the geometry worker must not reach it:\n  ${chainTo(file, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("the worker import closure reaches nothing under src/framework/trace/", () => {
  // The image tracer runs once per image, in the CLI or in a host's own code,
  // and its output is a partforge-vector file. A build reads that file through
  // k.vector2d; it never traces. Keeping the tracer out of the worker keeps
  // every part's first load from paying for it.
  const { files, importer } = graph();
  for (const file of files) {
    const inTrace = file.startsWith(`${ROOT}/src/framework/trace/`);
    expect(inTrace, inTrace
      ? `the image tracer is not part of a build; the geometry worker must not reach it:\n  ${chainTo(file, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("the worker import closure reaches nothing under src/testing/", () => {
  // src/testing/ is the Node-only harness (kernel booters, the PNG renderer, the
  // ERROR-PATTERNS reader). The worker-reachable oracle lives in src/framework/oracle/.
  const { files, importer } = graph();
  for (const file of files) {
    const inTesting = file.startsWith(`${ROOT}/src/testing/`);
    expect(inTesting, inTesting
      ? `src/testing/ is the Node-only harness; the geometry worker must not reach it:\n  ${chainTo(file, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("the worker's EAGER import closure loads no oracle pipeline module", () => {
  // The oracle is worker-reachable but not worker-boot code: measure/verify/build,
  // silhouette/match, and the describe stack together are the largest JS payload in
  // the worker bundle, and only the `inspect` and `describe` jobs run them. jobs.js
  // therefore loads each family with a literal dynamic import() on first use —
  // partforge's own Vite config and partforge-cloud both build workers as ES modules,
  // so those imports split into chunks that a user who never runs an oracle job never
  // downloads or parses. This walk sees only STATIC imports (eager: true), so it
  // fails the moment someone hoists an oracle import back to the top of jobs.js.
  //
  // Three allowed exceptions, all tiny pure leaves the linter shares (rules-verify.js
  // reads the DFM profile table, the assertion grammar and the shape of `verify.flex` —
  // data, not pipeline; the flexing member's READING, flex-root.js, is pipeline).
  const ORACLE_EAGER_OK = new Set(["dfm-profiles.js", "assert-dsl.js", "flex-members.js"]);
  const { files, importer } = walk(ENTRY, "eager worker walk", { eager: true });
  for (const file of files) {
    if (!file.includes("/src/framework/oracle/")) continue;
    const base = file.split("/").pop();
    expect(ORACLE_EAGER_OK.has(base), ORACLE_EAGER_OK.has(base)
      ? ""
      : `oracle modules load lazily (first inspect/describe job), never at worker boot:\n  ${chainTo(file, importer, ROOT)}`).toBe(true);
  }
});

test("the worker's EAGER import closure loads no cut & print kit module", () => {
  // The kit — export/* (formats, writers, layout, README, zip) and the process
  // exporters behind it — loads the way the oracle does: jobs.js's `loadBundle` is a
  // literal dynamic import(), so a session that never downloads a kit never downloads
  // or parses one. export/formats.js is no exception: small, but nothing at worker boot
  // needs it (the main thread imports it for listExportFormats()).
  const { files, importer } = walk(ENTRY, "eager worker walk", { eager: true });
  for (const file of files) {
    const kit = file.includes("/src/framework/export/")
      || /\/src\/framework\/process\/(exporters|[^/]+\/export)\.js$/.test(file);
    expect(kit, kit
      ? `the cut & print kit loads lazily (first export-bundle job), never at worker boot:\n  ${chainTo(file, importer, ROOT)}`
      : "").toBe(false);
  }
});

test("the kit is still in the worker's FULL closure — its lazy import resolves", () => {
  // The guard for the guard above: if loadBundle's specifier stopped being a literal, or
  // the kit moved, the eager test would pass for the wrong reason while the DOM/Node
  // bans above silently stopped covering the kit.
  const { files } = graph();
  expect(files.has(`${ROOT}/src/framework/export/bundle.js`)).toBe(true);
  expect(files.has(`${ROOT}/src/framework/process/laser/export.js`)).toBe(true);
});

test("the profile drawer loads lazily, and its lazy import resolves", () => {
  // jobs.js's loadProfileDraw is a literal dynamic import(), taken only by an inspect sent
  // `profileDrawings: true`. The eager guard above already refuses it at worker boot (it
  // is under oracle/); this holds the other half, that the full closure — and so the
  // DOM/Node bans above — still reach it, which a non-literal specifier would lose.
  const drawer = `${ROOT}/src/framework/oracle/profile-draw/index.js`;
  expect(graph().files.has(drawer)).toBe(true);
  expect(walk(ENTRY, "eager worker walk", { eager: true }).files.has(drawer)).toBe(false);
});

test("the ranges sweep loads lazily, and its lazy import resolves", () => {
  // jobs.js's loadRanges, taken only by a `ranges` job: the same two halves as the drawer.
  const ranges = `${ROOT}/src/framework/oracle/ranges.js`;
  expect(graph().files.has(ranges)).toBe(true);
  expect(walk(ENTRY, "eager worker walk", { eager: true }).files.has(ranges)).toBe(false);
});

test("the photo fit loads lazily, and its lazy import resolves", () => {
  // jobs.js's loadFit, taken only by a `fit` job: the same two halves as the drawer. The
  // solver and camera behind it are not under oracle/, so the eager guard above would not refuse it.
  const eager = walk(ENTRY, "eager worker walk", { eager: true }).files;
  for (const file of [`${ROOT}/src/framework/oracle/fit.js`, `${ROOT}/src/framework/solve/lm.js`, `${ROOT}/src/framework/solve/camera-pose.js`]) {
    expect(graph().files.has(file)).toBe(true);
    expect(eager.has(file)).toBe(false);
  }
});

test("the photo view loads lazily, and its lazy import resolves", () => {
  // jobs.js's loadPhotoView, taken only by a `photo-view` job: the same two halves as the
  // drawer. The CPU renderer behind it is not under oracle/, so it is named here.
  const eager = walk(ENTRY, "eager worker walk", { eager: true }).files;
  for (const file of [`${ROOT}/src/framework/oracle/photo-view.js`, `${ROOT}/src/framework/softrender/index.js`]) {
    expect(graph().files.has(file)).toBe(true);
    expect(eager.has(file)).toBe(false);
  }
});

// A domain's entry (src/framework/domains/<id>/index.js, published as partforge/<id>)
// is worker-safe by contract (the spec's manifest rule, test/domain-layering.test.js
// rule 4): a part imports it, and a part loads in the worker. Vacuous while DOMAINS
// is empty; holds the same three bans as worker.js on every domain that lands.
test("every domain entry's closure obeys the worker's bans", () => {
  for (const d of DOMAINS) {
    const entry = `${ROOT}/src/framework/domains/${d.id}/index.js`;
    const { bare, files, importer } = walk(entry, `${d.id} entry walk`);
    for (const spec of bare) {
      const name = spec.replace(/^node:/, "").split("/")[0];
      expect(spec.startsWith("node:") || NODE_BUILTINS.includes(name),
        `partforge/${d.id} must not import the Node builtin "${spec}":\n  ${chainTo(spec, importer, ROOT)}`).toBe(false);
      expect(BANNED_PACKAGES.includes(spec), `partforge/${d.id} must not import "${spec}"`).toBe(false);
    }
    for (const file of files) {
      const src = stripComments(readFileSync(file, "utf8"));
      const hit = DOM_GLOBALS.find((g) => new RegExp(`\\b${g}\\b`).test(src));
      expect(hit == null, hit ? `partforge/${d.id} reaches \`${hit}\`:\n  ${chainTo(file, importer, ROOT)}` : "").toBe(true);
    }
  }
});

// Lint reads the collisions declaration, so its rules must stay a leaf: a closure that
// reached the BVH or the native core would drag the oracle's heaviest modules into lint.
test("lint does not reach the BVH", () => {
  const { files } = walk(`${ROOT}/src/framework/lint/rules-collisions.js`, "collisions lint walk");
  for (const file of files) {
    expect(/\/oracle\/bvh\.js$|\/core(-full)?-wasm\.js$/.test(file), `rules-collisions.js reaches ${file}`).toBe(false);
  }
  expect(files.has(`${ROOT}/src/framework/lint/finding.js`)).toBe(true);
});

// mount.js (the main-thread bundle) imports preview-animation.js, which shares the place
// rule with the collision world. It must take it from the leaf, not the world.
test("preview-animation does not reach the BVH or the native core", () => {
  const { files, importer } = walk(`${ROOT}/src/framework/preview-animation.js`, "preview-animation walk");
  for (const file of files) {
    expect(/\/oracle\/bvh\.js$|\/core(-full)?-wasm\.js$|\/collide\/world\.js$/.test(file),
      `preview-animation.js reaches ${file}:\n  ${chainTo(file, importer, ROOT)}`).toBe(false);
  }
  expect(files.has(`${ROOT}/src/framework/collide/place.js`)).toBe(true);
});
