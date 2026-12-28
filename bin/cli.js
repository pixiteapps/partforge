#!/usr/bin/env node
// The partforge CLI — also the agent-facing surface (SKILL.md points here). One
// async function per command, dispatched from the table at the bottom; flags are
// parsed strictly per command with util.parseArgs, so a typo'd flag or a missing
// option value fails loudly instead of being silently ignored.
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve, dirname, basename } from "node:path";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { detectBackend } from "../src/framework/backend-select.js";
import { meshNativeRefusal } from "../src/framework/geometry/kernel.js";
import { SHEET_DOC_ID, fmtMm } from "../src/framework/sheet/constants.js";
import { fontsFor } from "../src/framework/fonts.js";
import { imagesFor } from "../src/framework/images.js";
import { isNoImageSource } from "../src/framework/image-source.js";
import { dataFor, setDataSources } from "../src/framework/data.js";
import { viewAnimations, evaluate, cueAt } from "../src/framework/animation.js";
import { renderViews } from "../src/testing/render.js";
import {
  createPickServer, requestPicks, formatPickResult,
  PICK_SERVER_DEFAULT_PORT, PICK_SERVER_DEFAULT_TIMEOUT_MS,
} from "../src/framework/pick-request/server.js";
import { savePickToken, loadPickToken, clearPickToken, pickTokenPath } from "../src/framework/pick-request/token-store.js";
import { matchPattern } from "../src/testing/error-patterns.js";
import { lintPart } from "../src/lint.js";
import { parseSweepBudget } from "./sweep-budget.js";
import { sweepText, lineText, lineSweepText } from "./sweep-text.js";
import { sniffMediaType } from "../src/framework/ingest/sniff.js";
import { ASSET_KINDS, rowFor, convertFor } from "../src/framework/ingest/registry.js";
import { installNodeDom } from "../src/framework/ingest/node-dom.js";
import * as opentypeNamespace from "opentype.js";
import { normalizeOpentype, parseFont } from "../src/framework/geometry/opentype-interop.js";

// The sweeps' budget in `partforge measure` (pure Node, no inspect around it), counted
// from the measure's start. The inspect job's report share is 6 s, which a part with
// many sweeps cannot fit — a hand's open-to-fist path alone is ~17 s and each knuckle
// or curl sweep 0.5–1.4 s — and the CLI is where an agent is told to run them in full.
// A minute fits every shipped part's sweeps with room, and still ends a runaway one.
// PARTFORGE_SWEEP_BUDGET_MS overrides it, in ms or "Infinity" (no deadline): the verify
// golden (test/verify-golden.test.js) runs every sweep to its end, so what it records
// never depends on how fast the machine is.
// Parsed by parseSweepBudget (bin/sweep-budget.js, held by test/cli-sweep-budget.test.js).
const CLI_SWEEP_BUDGET_MS = parseSweepBudget(process.env.PARTFORGE_SWEEP_BUDGET_MS);

const die = (msg) => { console.error(msg); process.exit(1); };

const USAGE = "usage: partforge <lint|measure|render|pick-serve|pick|ingest|trace|trace-edit> …";

// Where a finding's `pattern` points: an ERROR-PATTERNS.md entry — or, for a sheet-part
// finding, the authoring guide's "Sheet parts" section, which rides the same field.
const patternRef = (pattern) => (pattern === SHEET_DOC_ID ? 'AUTHORING-PARTS.md "Sheet parts"' : `ERROR-PATTERNS.md#${pattern}`);

// Crash contract (issue #27): with --json, a thrown error becomes structured
// stdout JSON; either way the message is matched against ERROR-PATTERNS.md and
// the pattern's fix is surfaced. Exit 1 always. NOTE on stdout purity: in --json
// mode every human-readable printer (printLint/printMeasure/printVerify) is
// gated behind `!flags.json`, so crash JSON is the only thing that ever reaches
// stdout — including when verify() throws (an unknown metric in verify.expect,
// or a per-case build crash) after measure's report has already been computed.
// Without --json there is no purity contract: human lines print as each stage
// completes, so a later crash's message lands after them, not instead of them.
function crash(cmd, e, jsonMode) {
  // The mesh backend signals an edge class it can't blend (helical edge, varying
  // dihedral, …) with NEEDS_OCCT. The two WASM kernels must never boot in one
  // process, so the fallback is a re-exec of this exact command with the backend
  // pinned to OCCT via the environment. One retry only — PARTFORGE_BACKEND set
  // means we ARE the retry.
  if (e?.code === "NEEDS_OCCT" && !process.env.PARTFORGE_BACKEND) {
    console.error(`${cmd}: ${e.message} — retrying on the OCCT backend`);
    const r = spawnSync(process.execPath, process.argv.slice(1), {
      stdio: "inherit", env: { ...process.env, PARTFORGE_BACKEND: "occt", PARTFORGE_REROUTE_REASON: e.message },
    });
    process.exit(r.status ?? 1);
  }
  // The retry itself failed on a mesh-native op (k.implicit, k.subdiv), which only
  // Manifold builds: the part needs both backends and the CLI has one per process. Say
  // which op sent it to OCCT, since the backend's own message can only list the possible
  // causes. meshNativeRefusal knows OCCT's refusal by the words it opens with.
  const op = meshNativeRefusal(e?.message);
  const reroute = op && process.env.PARTFORGE_REROUTE_REASON;
  const message = reroute
    ? `${op}: OCCT cannot build k.${op} (it is mesh-native), and the Manifold build stopped at "${reroute}" — `
      + `the CLI builds the whole part on one backend, so a part with k.${op} must keep every fillet and chamfer `
      + "mesh-buildable: use an object selector ({ dir }, { inPlane, at }, { near }) instead of a function, or change "
      + "the radius or edges so the mesh backend can blend them. `meta.backend` cannot fix this."
    : e?.message || String(e);
  const m = matchPattern(message);
  if (jsonMode) {
    console.log(JSON.stringify({ ok: false, error: { message, ...(m && { pattern: m.id, hint: m.fix }) } }, null, 2));
  } else {
    console.error(`${cmd} failed: ${message}`);
    if (m) console.error(`pattern: ERROR-PATTERNS.md#${m.id} — ${m.fix}`);
  }
  process.exit(1);
}

const parse = (args, options, usage) => {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: true });
  } catch (e) {
    return die(`${e.message}\n${usage}`);
  }
};

async function loadPart(partPath, usage) {
  if (!partPath) die(usage);
  const mod = await import(pathToFileURL(resolve(process.cwd(), partPath)))
    .catch((e) => { throw new Error(`cannot load part "${partPath}": ${e.message}`); });
  const part = mod.default;
  if (!part?.parts || !part?.views) throw new Error(`"${partPath}" has no default-exported PartDefinition`);
  return part;
}

// The source rules (group 9) read the part's TEXT, which `loadPart` never sees —
// it imports the module, and evaluation is exactly what erases the defects those
// rules exist for (`13 / 3` is just a number by then). The entry module's own file
// is all we hand over: following relative imports is a deliberate non-goal, and a
// missing/unreadable file simply leaves `sources` off, which turns the group into
// a no-op rather than failing the command.
const readSources = (partPath) => {
  try {
    const path = basename(partPath);
    return { files: { [path]: readFileSync(resolve(process.cwd(), partPath), "utf8") }, entrypoint: path };
  } catch {
    return undefined;
  }
};

// vectors.js, testing/occt.js and testing/manifold.js are imported DYNAMICALLY
// here rather than statically at the top of this file — not for laziness'
// sake, but because all three transitively reach paper-core.js (vectors.js ->
// geometry/vector-format.js -> geometry/contour-ops.js -> geometry/paper-bridge.js
// -> "paper/dist/paper-core.js"; testing/occt.js and testing/manifold.js the
// same, via their *-backend.js's own contour-ops.js use). paper-core does a
// canvas + 2D context probe at MODULE LOAD time (svg-ingest.js's header) and
// caches what it finds about its environment for the lifetime of the process —
// load it before `ingest`'s installNodeDom() has set up a DOM and every later
// SVG conversion fails deep inside paper's importSVG with an opaque "Cannot
// read properties of undefined (reading 'body')", even after the DOM exists.
// A static import here runs before `commands[cmd](args)` is ever called, no
// matter which verb was requested, so it would poison `ingest` even though
// `ingest` itself never touches these three. Deferring the import to the
// commands that actually need them keeps every other verb's behavior
// unchanged and keeps paper-core.js's first load in `ingest`'s hands.
//
// oracle/measure.js and oracle/verify.js join that list for the same reason,
// since measure.js now statically imports oracle/shape-probe.js, which reaches
// geometry/contour-ops.js -> geometry/paper-bridge.js -> paper-core just like
// vectors.js does (verify.js reaches the same path through its own static
// import of measure.js). A top-level `import { measure } ...`/`import { verify }
// ...` here would load paper-core before `ingest`'s installNodeDom() runs on
// every invocation, not only `measure`'s — deferring both to the one verb that
// calls them keeps `ingest` first in line for paper-core's environment probe.
const importVectors = () => import("../src/framework/vectors.js");
const importOracle = () => Promise.all([
  import("../src/framework/oracle/measure.js"),
  import("../src/framework/oracle/verify.js"),
]);

// Pass the part's declared fonts through, mirroring the worker path (jobs.js) —
// otherwise a part using a named font builds in the browser but dies headlessly
// with `text2d: unknown font …`. A function-form `fonts` is resolved against
// the CLI's base params; see "CLI limitation" in the design doc — a verify case
// or animation frame that CHANGES the font param still builds with the
// base-params face, because the kernel is booted once.
//
// Same story for `images` — the third asset sibling (fonts.js / imports.js /
// images.js), resolved with `imagesFor` exactly like `fonts` is with `fontsFor`,
// since a part's `images` is commonly function-form (that's what lets a
// `type: "image"` control drive the source). An unset control (isNoImageSource)
// is dropped rather than handed to ensureImages, mirroring jobs.js's own filter —
// `k.heightfield` throws unknown-image for a name never registered; a part
// that wants to build with no image branches around the call itself. `data` drops its
// unset sources the same way.
const bootKernel = async (part, params = {}) => {
  const p = { ...(part.defaults ?? {}), ...params };
  const imagesDecl = part.images ? (imagesFor(part, p) ?? {}) : undefined;
  const images = imagesDecl &&
    Object.fromEntries(Object.entries(imagesDecl).filter(([, src]) => !isNoImageSource(src)));
  const { vectorsFor } = await importVectors();
  const opts = { fonts: fontsFor(part, p), imports: part.imports, images, data: setDataSources(dataFor(part)), vectors: vectorsFor(part, p) };
  const backend = process.env.PARTFORGE_BACKEND || detectBackend(part); // env: crash()'s NEEDS_OCCT retry
  // A k.implicit `solid` leaf (and k.implicitFrames on either backend) needs the mesh
  // field builder, which loads on demand. Every command that builds boots here.
  const { loadMeshFieldBuilder } = await import("../src/framework/geometry/implicit/mesh-field-loader.js");
  await loadMeshFieldBuilder();
  if (backend === "occt") {
    const { bootOcctKernel } = await import("../src/testing/occt.js");
    return bootOcctKernel(opts);
  }
  const { bootManifoldKernel } = await import("../src/testing/manifold.js");
  return bootManifoldKernel(opts);
};

// `measure --drag`: oracle/drag.js's dragHandle, printed. Exit 1 only on its `error`.
async function dragCommand(part, view, flags, usage) {
  const request = { handle: flags.drag, view };
  if (flags.to !== undefined) {
    const to = flags.to.split(",").map((s) => Number(s.trim()));
    if (to.length !== 3 || !to.every(Number.isFinite)) die(`--to takes x,y,z in mm\n${usage}`);
    request.to = to;
  }
  if (flags.turn !== undefined) {
    const turn = Number(flags.turn);
    if (flags.turn.trim() === "" || !Number.isFinite(turn)) die(`--turn takes degrees\n${usage}`);
    request.turn = turn;
  }
  if (flags.grab !== undefined) request.grab = flags.grab;
  let params = {};
  if (flags.params !== undefined) {
    try { params = JSON.parse(flags.params); } catch { die(`--params takes a JSON object of param overrides\n${usage}`); }
    if (params === null || typeof params !== "object" || Array.isArray(params)) die(`--params takes a JSON object of param overrides\n${usage}`);
    request.params = params;
  }
  const { dragHandle } = await import("../src/framework/oracle/drag.js");
  const result = dragHandle(part, request);
  if (result.error) result.error = cliDragError(result.error);
  if (flags.out) {
    mkdirSync(dirname(resolve(flags.out)), { recursive: true });
    writeFileSync(flags.out, JSON.stringify(result, null, 2));
  }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else printDrag(result, { ...(part.defaults ?? {}), ...params });
  if (flags.out && !flags.json) console.log(`\nwrote ${flags.out}`);
  process.exit(result.error ? 1 : 0);
}

/** dragHandle's error, its request fields (`to`, `turn`, `grab`, `view`) renamed to the flags that set them. */
function cliDragError(message) {
  return message
    .replace(/\bto: \[x, y, z\]/g, "--to x,y,z")
    .replace(/\bturn: <degrees>/g, "--turn <deg>")
    .replace(/\btakes to, not turn\b/g, "takes --to, not --turn")
    .replace(/\btakes turn, not to\b/g, "takes --turn, not --to")
    .replace(/; grab one of:/g, "; --grab one of:")
    .replace(/^grab is for\b/, "--grab is for")
    .replace(/\bpass one as view\b/g, "pass one after the part module");
}

function printDrag(r, start) {
  if (r.error) { console.log(`drag ${r.handle}: ✗ ${r.error}`); return; }
  const vec = (v) => `[${v.join(", ")}]`;
  console.log(`drag ${r.handle} (${r.drag}, grab ${r.grab})`);
  console.log(`  from    ${vec(r.from)}`);
  console.log(`  target  ${vec(r.target)}`);
  console.log(`  reached ${vec(r.reached)}   miss ${r.missMm} mm`);
  const keys = Object.keys(r.values);
  if (!keys.length) console.log("  values  (none changed: this drag writes nothing)");
  else {
    console.log("  values");
    for (const k of keys) console.log(`    ${k}: ${start[k]} → ${r.values[k]}`);
  }
}

// `measure --ranges`: oracle/ranges.js's sweepRanges, printed. A pose is listed when its
// build throws ("error") or warns that the body passes through itself ("warning"). Exit 0
// whenever the sweep ran: a pose that does not build is a fact about the part, not a
// failure of the command. A WebAssembly trap ends the command with an error: it leaves the
// kernel corrupt, so every later pose would fail falsely.
async function rangesCommand(part, view, flags, usage) {
  const count = (name, fallback) => {
    if (flags[name] === undefined) return fallback;
    const n = Number(flags[name]);
    if (flags[name].trim() === "" || !Number.isInteger(n) || n < 0) die(`--${name} takes a whole number, 0 or more\n${usage}`);
    return n;
  };
  const opts = { random: count("random", 24), seed: count("seed", 1), ends: count("ends", 12), reduce: 3,
    rethrow: (e) => e instanceof WebAssembly.RuntimeError };
  const views = Object.keys(part.views ?? {});
  if (view !== undefined && !views.includes(view)) die(`no view "${view}"; the part's views are ${views.join(", ")}\n${usage}`);
  const kernel = await bootKernel(part);
  const { sweepRanges } = await import("../src/framework/oracle/ranges.js");
  const result = sweepRanges(kernel, part, view, opts);
  if (flags.out) {
    mkdirSync(dirname(resolve(flags.out)), { recursive: true });
    writeFileSync(flags.out, JSON.stringify(result, null, 2));
  }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else printRanges(result);
  if (flags.out && !flags.json) console.log(`\nwrote ${flags.out}`);
  process.exit(0);
}

const RANGES_FACES_SHOWN = 8;
const RANGES_STRATUM_LABELS = {
  defaults: "defaults", one: "one at an end", two: "two at an end", three: "three at an end",
  four: "four at an end", all: "all at an end", random: "random",
};

// The controls a reduced pose needs, as the line under it.
function needsLine(needs) {
  if (!needs.length) return "no single control going back to its default fixes it";
  const names = needs.length === 1 ? needs[0] : `${needs.slice(0, -1).join(", ")} or ${needs.at(-1)}`;
  return `builds again if ${names} goes back to its default`;
}

function printRanges(r) {
  for (const f of r.failed) {
    const values = Object.entries(f.params).map(([k, v]) => `${k}=${v}`).join(" ");
    console.log(`${f.name}  ${values ? `${values}  ` : ""}→  ${f.kind}: ${f.error}`);
    if (f.needs) console.log(`${" ".repeat(11)}${needsLine(f.needs)}`);
  }
  // The defaults get a row only when they fail to build, or are the only poses built.
  const rows = r.strata.filter((s) => s.stratum !== "defaults" || s.clean < s.poses || r.strata.length === 1);
  const width = Math.max(0, ...rows.map((s) => String(s.clean).length));
  rows.forEach((s, i) => {
    console.log(`${RANGES_STRATUM_LABELS[s.stratum].padEnd(17)}${String(s.clean).padStart(width)} of ${s.poses}${i ? "" : " built cleanly"}`);
  });
  const threw = r.failed.filter((f) => f.kind === "error").length;
  console.log(`${r.failed.length} of ${r.poses} poses did not build cleanly (view ${r.view}): ${threw} threw, ${r.failed.length - threw} passed through themselves`);
  if (r.faces.length) {
    const shown = r.faces.slice(0, RANGES_FACES_SHOWN).map((f) => `${f.id} ×${f.count}`).join(", ");
    const more = r.faces.length > RANGES_FACES_SHOWN ? `, and ${r.faces.length - RANGES_FACES_SHOWN} more` : "";
    console.log(`faces  ${shown}${more}`);
  }
}

// The photos a `--fit` file holds: `{ "photos": [...] }`, or the list itself.
function readPhotos(path) {
  let text, parsed;
  try { text = readFileSync(path, "utf8"); } catch (e) { throw new Error(`cannot read "${path}": ${e.message}`, { cause: e }); }
  try { parsed = JSON.parse(text); } catch (e) { throw new Error(`"${path}" is not JSON: ${e.message}`, { cause: e }); }
  const photos = Array.isArray(parsed) ? parsed : parsed?.photos;
  if (!Array.isArray(photos)) throw new Error(`"${path}" holds no photos: it must be { "photos": [...] } or the list itself`);
  return photos;
}

// `measure --fit`: oracle/fit.js's fitPhotos, printed. Nothing is built; the kernel is booted
// for the part's data files. Exit 1 only on its `error`: a photo it skipped, or a fit that
// ran out of time, is reported and exits 0.
async function fitCommand(part, flags) {
  const photos = readPhotos(flags.fit);
  const kernel = await bootKernel(part);
  const { fitPhotos } = await import("../src/framework/oracle/fit.js");
  const result = fitPhotos(part, { photos, data: (name) => kernel.data(name) });
  if (flags.out) {
    mkdirSync(dirname(resolve(flags.out)), { recursive: true });
    writeFileSync(flags.out, JSON.stringify(result, null, 2));
  }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else printFit(result);
  if (flags.out && !flags.json) console.log(`\nwrote ${flags.out}`);
  process.exit(result.error ? 1 : 0);
}

function printFit(r) {
  if (r.error) { console.log(`fit: ✗ ${r.error}`); return; }
  const list = (values) => Object.entries(values).map(([k, v]) => `${k}=${v}`).join(" ");
  const px = (v) => `${v.toFixed(2)} px`;
  const rows = r.photos.map((photo, i) => [String(photo.id ?? `photo ${i + 1}`), photo.skipped
    ? `skipped: ${photo.skipped}`
    : [list(photo.values), `${photo.pointsUsed} points, error ${px(photo.rmsPx)}`].filter(Boolean).join("  ")]);
  if (Object.keys(r.values).length) rows.unshift(["shared", list(r.values)]);
  const used = r.photos.filter((photo) => !photo.skipped).length;
  if (used) rows.push(["error", `${px(r.rmsPx)} over ${used} of ${r.photos.length} photos`]);
  const width = Math.max(0, ...rows.map(([name]) => name.length));
  for (const [name, text] of rows) console.log(`${name.padEnd(width)}  ${text}`);
  if (!used) console.log("no photo could be used: these are the values the fit starts from");
  else if (r.stopped) console.log(`stopped before it settled (${r.stopped}): these are the best values so far`);
}

const commands = {
  async lint(args) {
    const usage = "usage: partforge lint <part-module> [--params <json>] [--json] [--out <file>] [--strict]";
    const { values: flags, positionals: [partPath] } = parse(args, {
      params: { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
      strict: { type: "boolean" },
    }, usage);
    try {
      const part = await loadPart(partPath, usage);
      const params = flags.params ? JSON.parse(flags.params) : undefined;
      const sources = readSources(partPath);
      // Same `p` derivation as bootKernel — needed here only to resolve a
      // function-form `vectors` against params before handing it to lint.
      const p = { ...(part.defaults ?? {}), ...params };
      const { resolveVectorDocs, vectorsFor } = await importVectors();
      const vectorDocs = Object.fromEntries(await resolveVectorDocs(vectorsFor(part, p)));
      const report = lintPart(part, { params, sources, vectorDocs });
      if (!flags.json) printLint(report);
      if (flags.out) {
        mkdirSync(dirname(resolve(flags.out)), { recursive: true });
        writeFileSync(flags.out, JSON.stringify(report, null, 2));
        console.log(`\nwrote ${flags.out}`);
      }
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok && (!flags.strict || report.warnings.length === 0) ? 0 : 1);
    } catch (e) {
      crash("lint", e, !!flags.json);
    }
  },

  async measure(args) {
    const usage = "usage: partforge measure <part-module> [view] [--process <profile>] [--no-verify] [--no-lint] [--json] [--out <file>]\n" +
      "       partforge measure <part-module> [view] --drag <handle> (--to x,y,z | --turn <deg>) [--grab <joint>] [--params <json>] [--json] [--out <file>]\n" +
      "       partforge measure <part-module> [view] --ranges [--ends <n>] [--random <n>] [--seed <n>] [--json] [--out <file>]\n" +
      "       partforge measure <part-module> --fit <photos.json> [--json] [--out <file>]";
    const { values: flags, positionals: [partPath, view] } = parse(args, {
      process: { type: "string" },
      "no-verify": { type: "boolean" },
      "no-lint": { type: "boolean" },
      json: { type: "boolean" },
      out: { type: "string" },
      drag: { type: "string" },
      to: { type: "string" },
      turn: { type: "string" },
      grab: { type: "string" },
      params: { type: "string" },
      ranges: { type: "boolean" },
      random: { type: "string" },
      seed: { type: "string" },
      ends: { type: "string" },
      fit: { type: "string" },
    }, usage);
    if (flags.fit !== undefined) {
      for (const f of ["ranges", "drag", "process", "no-verify", "no-lint"]) {
        if (flags[f] !== undefined) die(`--${f} does not apply with --fit (a fit builds nothing: no lint, measure or verify)\n${usage}`);
      }
      if (view !== undefined) die(`a view ("${view}") does not apply with --fit: a fit reads the part's own points\n${usage}`);
    }
    if (!flags.ranges && ["random", "seed", "ends"].some((f) => flags[f] !== undefined)) {
      die(`--random/--seed/--ends require --ranges\n${usage}`);
    }
    if (flags.ranges) {
      for (const f of ["drag", "process", "no-verify", "no-lint"]) {
        if (flags[f] !== undefined) die(`--${f} does not apply with --ranges (a ranges sweep only builds: no lint, measure or verify)\n${usage}`);
      }
    }
    if (flags.drag === undefined && (flags.to || flags.turn || flags.grab || flags.params)) {
      die(`--to/--turn/--grab/--params require --drag\n${usage}`);
    }
    if (flags.drag !== undefined) {
      for (const f of ["process", "no-verify"]) {
        if (flags[f] !== undefined) die(`--${f} does not apply with --drag (a drag runs no measure or verify)\n${usage}`);
      }
    }
    try {
      const part = await loadPart(partPath, usage);
      // --drag: play one handle drag headlessly (derive only) and report it — no lint,
      // no kernel boot, no verify.
      if (flags.drag !== undefined) return await dragCommand(part, view, flags, usage);
      // --ranges: build the view at a list of poses and report the ones that throw — no
      // lint, no measure, no verify.
      if (flags.ranges) return await rangesCommand(part, view, flags, usage);
      // --fit: the sliders nearest to points on photos — no lint, no build, no verify.
      if (flags.fit !== undefined) return await fitCommand(part, flags);
      // Error-tier lint before the kernel boots: a statically broken part fails in
      // milliseconds with a precise message rather than after a WASM boot and a
      // downstream error that doesn't name the cause. Warnings never gate measure.
      if (!flags["no-lint"]) {
        // Same `p` derivation as bootKernel below — measure has no --params
        // flag, so this is just the part's own defaults.
        const p = { ...(part.defaults ?? {}) };
        const { resolveVectorDocs, vectorsFor } = await importVectors();
        const vectorDocs = Object.fromEntries(await resolveVectorDocs(vectorsFor(part, p)));
        const lint = lintPart(part, { sources: readSources(partPath), vectorDocs });
        if (!lint.ok) {
          if (flags.json) console.log(JSON.stringify({ ok: false, lint }, null, 2));
          else printLint(lint);
          if (flags.out) {
            mkdirSync(dirname(resolve(flags.out)), { recursive: true });
            writeFileSync(flags.out, JSON.stringify({ ok: false, lint }, null, 2));
          }
          process.exit(1);
        }
      }
      const kernel = await bootKernel(part);
      const [{ measure }, { verify }] = await importOracle();
      // The CLI is the place to run sweeps the inspect's report share cannot fit (a
      // hand's full set is ~17 s), so they get a budget of their own here.
      const sweepDeadline = Date.now() + CLI_SWEEP_BUDGET_MS;
      const report = measure(kernel, part, view, {}, { deadline: sweepDeadline, previewHandles: true });
      if (!flags.json) printMeasure(report);
      // Write --out right after measure succeeds, then re-write once verify has
      // attached report.verify. If verify throws (unknown metric, per-case build
      // crash) the file already holds the measure half (no `verify` key) — matching
      // the doc's advice to prefer --out for exactly that non-pure-stdout case.
      const writeOut = () => {
        mkdirSync(dirname(resolve(flags.out)), { recursive: true });
        writeFileSync(flags.out, JSON.stringify(report, null, 2));
      };
      if (flags.out) writeOut();
      let vok = true;
      // Always, not only when the part has a `verify` block: a part with none is
      // the most vacuous case of all, and the "nothing verified" verdict below
      // exists to say so rather than let a clean exit read as verified.
      if (!flags["no-verify"]) {
        // Seeded with the report above, as the inspect job seeds it: verify reuses the
        // measurement where it can and its sweep rows always, so nothing sweeps twice.
        const v = verify(kernel, part, { process: flags.process, view: report.view, seed: { params: {}, result: report }, deadline: sweepDeadline,
          // the unswept-motion scan gets the sweeps' budget too: the CLI is where they run in full
          motionBudgetMs: CLI_SWEEP_BUDGET_MS });
        if (!flags.json) printVerify(v);
        report.verify = v;
        // Tri-state: `null` is a withheld verdict (nothing declared, or a check
        // that could not run), not a failure — the notice prints; the exit code
        // reports only what actually failed.
        vok = v.ok !== false;
        if (flags.out) writeOut();
      }
      if (flags.out) console.log(`\nwrote ${flags.out}`);
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok && vok ? 0 : 1);
    } catch (e) {
      crash("measure", e, !!flags.json);
    }
  },

  async render(args) {
    const usage = "usage: partforge render <part-module> [view] [--views iso,front] [--out <dir>] " +
      "[--params <json>] [--animation <name>] [--at <t[,t…]>] [--step <index|label>]";
    const { values: flags, positionals: [partPath, view] } = parse(args, {
      views: { type: "string" },
      out: { type: "string" },
      params: { type: "string" },
      animation: { type: "string" },
      at: { type: "string" },
      step: { type: "string" },
    }, usage);
    try {
      const part = await loadPart(partPath, usage);
      const baseParams = flags.params ? JSON.parse(flags.params) : {};
      // `--params '[1,2]'` or '42' parses fine and then merges into nothing, so the
      // flag silently does nothing. Only an object can carry param overrides.
      if (baseParams === null || typeof baseParams !== "object" || Array.isArray(baseParams)) {
        die(`--params takes a JSON object of param overrides\n${usage}`);
      }
      const outDir = flags.out || "render";
      const views = flags.views ? flags.views.split(",") : undefined;
      // Usage checks BEFORE the kernel: a flag typo shouldn't pay a WASM boot.
      // Test `=== undefined`, not falsiness: `--animation ""` is a flag the user
      // passed and got wrong (an unset shell variable, typically), not one they
      // omitted, and silently rendering a non-animation still hides the mistake.
      if (flags.animation !== undefined && flags.animation.trim() === "") {
        die(`--animation needs an animation name\n${usage}`);
      }
      if (flags.animation === undefined && (flags.at || flags.step)) {
        die(`--at/--step require --animation\n${usage}`);
      }
      if (flags.at != null && flags.step != null) {
        die(`--at and --step are alternatives — pass one, not both\n${usage}`);
      }
      // Own-key test: `part.views?.["constructor"]` resolves through
      // Object.prototype and would sail past a plain lookup, straight back into
      // the background-only render this guard exists to stop.
      if (view !== undefined && !Object.hasOwn(part.views ?? {}, view)) {
        die(`unknown view "${view}" (have: ${Object.keys(part.views ?? {}).join(", ") || "none"})\n${usage}`);
      }
      // Resolve --animation across views, still BEFORE the kernel boots (the
      // header's rule: a flag typo shouldn't pay a WASM boot, and this depends
      // only on `part`). A unique name implies its owning view, overriding the
      // default-view rule; an ambiguous one needs the positional view argument.
      // NOT a --view flag: --views already means camera angles.
      let anim = null, animView;
      if (flags.animation !== undefined) {
        const byView = viewAnimations(part);
        // Deduped: two views declaring the same name would otherwise report
        // "(declared: shared, shared)".
        const declared = () =>
          [...new Set([...byView.values()].flat().map((x) => x.name))].join(", ") || "none";
        const owners = [...byView.entries()]
          .filter(([, anims]) => anims.some((x) => x.name === flags.animation))
          .map(([v]) => v);
        if (view !== undefined) {
          if (!owners.includes(view)) {
            throw new Error(owners.length
              ? `animation "${flags.animation}" is not in view "${view}" — it lives in view ${owners.map((v) => `"${v}"`).join(", ")}`
              : `unknown animation "${flags.animation}" (declared: ${declared()})`);
          }
          animView = view;
        } else if (owners.length === 1) {
          animView = owners[0];
        } else if (owners.length > 1) {
          die(`--animation "${flags.animation}" is ambiguous (views ${owners.map((v) => `"${v}"`).join(", ")}) — pass the positional view argument\n${usage}`);
        } else {
          throw new Error(`unknown animation "${flags.animation}" (declared: ${declared()})`);
        }
        // Already normalized by viewAnimations — no normalizeAnimation call here.
        anim = byView.get(animView).find((x) => x.name === flags.animation);
      }

      const kernel = await bootKernel(part, baseParams);

      if (anim === null) {
        const files = await renderViews(kernel, part, view, { views, out: outDir, params: baseParams });
        for (const f of files) console.log(`wrote ${f}`);
        process.exit(0);
      }
      // Frames: --step renders one still at the END of that step (its fully
      // applied state); --at takes positions normalized over the animation's
      // TOTAL duration (same t as the viewer scrubber / runtime seek).
      let frames;
      if (flags.step != null) {
        const byLabel = anim.steps.findIndex((s) => s.label === flags.step);
        const idx = byLabel >= 0 ? byLabel : Number(flags.step) - 1;
        if (!(idx >= 0 && idx < anim.steps.length)) {
          throw new Error(`unknown step "${flags.step}" (use 1..${anim.steps.length} or a label: ${anim.steps.map((s) => JSON.stringify(s.label)).join(", ")})`);
        }
        const end = idx + 1 < anim.steps.length ? anim.stepStarts[idx + 1] : 1;
        // Values come from the END of the step (fully applied), but the cue
        // lookup uses the step's own START: cue boundaries belong to the LATER
        // step (see animation.js stepIndexAt/cueAt), and `end` here IS the next
        // step's start, so querying the cue at `end` would resolve to the next
        // step's camera instead of this step's own.
        frames = [{ t: end, cueT: anim.stepStarts[idx], tag: `${flags.animation}-step${idx + 1}` }];
      } else {
        // Split first and reject blanks: Number("") is 0, so "0.2,,0.8" would
        // otherwise slip a silent extra frame at t=0 past the range check.
        const raw = (flags.at ?? "1").split(",");
        const ts = raw.map((s) => (s.trim() === "" ? Number.NaN : Number(s)));
        if (!ts.length || ts.some((t) => !Number.isFinite(t) || t < 0 || t > 1)) {
          die(`--at takes comma-separated positions in 0..1\n${usage}`);
        }
        // The tag is the only thing distinguishing one frame's file from another.
        // Two decimals suits the usual `--at 0,0.5,1`, but a dense request like
        // 0.001,0.004 collides and the later render would silently overwrite the
        // earlier — one file for two frames asked for. Widen the tag just enough
        // for THIS request instead of refusing it: ordinary runs keep their
        // familiar t000/t050/t100 names, dense ones get one file each.
        const tagsAt = (decimals) =>
          ts.map((t) => String(Math.round(t * 10 ** decimals)).padStart(decimals + 1, "0"));
        let decimals = 2;
        while (decimals < 6 && new Set(tagsAt(decimals)).size !== ts.length) decimals++;
        const tags = tagsAt(decimals);
        if (new Set(tags).size !== ts.length) {
          // No precision separates them: the same position was listed twice.
          die(`--at lists the same position more than once\n${usage}`);
        }
        frames = ts.map((t, i) => ({ t, tag: `${flags.animation}-t${tags[i]}` }));
      }
      for (const frame of frames) {
        const { values, opacity } = evaluate(anim, frame.t);
        const cue = cueAt(anim, frame.cueT ?? frame.t);
        const frameViews = views ?? (cue ? [cue.view] : undefined);
        const files = await renderViews(kernel, part, animView, {
          views: frameViews, out: outDir, params: { ...baseParams, ...values }, tag: frame.tag, opacity,
        });
        for (const f of files) console.log(`wrote ${f}`);
      }
      process.exit(0);
    } catch (e) {
      crash("render", e, false);
    }
  },

  async "pick-serve"(args) {
    const usage = "usage: partforge pick-serve [--port N] [--timeout <seconds>]";
    const { values: flags } = parse(args, { port: { type: "string" }, timeout: { type: "string" } }, usage);
    const port = Number(flags.port) || PICK_SERVER_DEFAULT_PORT;
    const timeoutMs = (Number(flags.timeout) || PICK_SERVER_DEFAULT_TIMEOUT_MS / 1000) * 1000;
    const srv = createPickServer({ port, timeoutMs });
    const { port: bound } = await srv.start();
    // The token is what keeps every other page on the machine out of this server.
    // `partforge pick` runs in a different process, so drop it in a 0600 file for
    // that process to find; the browser gets it through the app URL below.
    savePickToken(bound, srv.token);
    const stop = () => { clearPickToken(bound); process.exit(0); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    console.log(`partforge pick-server listening on http://127.0.0.1:${bound}`);
    console.log(`token: ${srv.token}  (also at ${pickTokenPath(bound)})`);
    console.log(`open the app with: ?pickserver=http://127.0.0.1:${bound}&picktoken=${srv.token}`);
    // no exit — the process stays alive serving requests
  },

  async pick(args) {
    const usage = 'usage: partforge pick "<prompt>" ["<prompt>" …] [--port N] [--token T]';
    const { values: flags, positionals: prompts } = parse(args, { port: { type: "string" }, token: { type: "string" } }, usage);
    if (prompts.length === 0) die(usage);
    const port = Number(flags.port) || PICK_SERVER_DEFAULT_PORT;
    const token = flags.token || process.env.PARTFORGE_PICK_TOKEN || loadPickToken(port);
    if (!token) die(`no pick-server token for port ${port} — start one with \`partforge pick-serve\`, or pass --token`);
    const out = await requestPicks({ port, prompts, token }).catch((e) => die(e.message));
    console.log(formatPickResult(out));
    process.exit(out.status === "done" ? 0 : 1);
  },

  // Command-line surface over the same drop-target machinery the control
  // panel uses (registry.js's ASSET_KINDS/rowFor/convertFor) — so an agent
  // handed a raw SVG, font, or PNG can get it into a part's asset tree without
  // a browser. --out is REQUIRED, not defaulted: this command writes a file,
  // and for the pass-through cases (PNG, font) a computed "next to the input"
  // default would land on the exact same path as the input itself — a
  // surprising same-path overwrite is worse than making the destination
  // explicit every time.
  async ingest(args) {
    const usage = "usage: partforge ingest <file> --out <output-file> [--strokes ignore]";
    const { values: flags, positionals: [inPath] } = parse(args, {
      out: { type: "string" },
      strokes: { type: "string" },
    }, usage);
    try {
      if (!inPath) die(usage);
      if (!flags.out) die(`ingest writes a file, so it needs an explicit destination — pass --out\n${usage}`);
      const resolvedIn = resolve(process.cwd(), inPath);
      const bytes = readFileSync(resolvedIn);
      const mediaType = sniffMediaType(bytes);
      // Which slot, if any, this media type belongs to — same lookup registry.js's
      // own kindAccepting() does internally, but that helper isn't exported (the
      // panel never needs it: a drop target already knows its own kind).
      const kind = mediaType ? ASSET_KINDS.find((k) => rowFor(k).accepts.includes(mediaType)) : undefined;
      if (!kind) {
        throw new Error(`ingest: unrecognised file "${inPath}"${mediaType ? ` (looks like ${mediaType}, but no asset slot accepts it)` : ""} — expected a PNG, JPEG, WebP, SVG, TTF, or OTF`);
      }
      const outPath = resolve(process.cwd(), flags.out);
      mkdirSync(dirname(outPath), { recursive: true });

      if (kind === "vector") {
        // Must install the DOM BEFORE the dynamic import below: paper-core
        // (loaded by svg-ingest.js, resolved through convertFor's thunk)
        // builds a canvas and asks for a 2D context at MODULE LOAD time.
        await installNodeDom();
        const ingestSvg = await convertFor(kind, mediaType);
        const doc = ingestSvg(bytes.toString("utf8"), {
          strokes: flags.strokes ?? "outline",
          source: basename(inPath),
        });
        writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`);
      } else if (kind === "font") {
        // Identity + validation, no DOM: fonts have no converter (registry.js's
        // "font" row declares `convert: null`) — used as-is, so the only thing
        // to do here is prove opentype.js can actually read it.
        parseFont(normalizeOpentype(opentypeNamespace), bytes, basename(inPath));
        writeFileSync(outPath, bytes);
      } else if (mediaType === "image/png") {
        // Already the target format: pass through unchanged. "Validation"
        // here is the classification above (sniffMediaType's real signature
        // check, the same gate the drop target uses) — NOT a full structural
        // PNG decode: decodePng (src/framework/geometry/png-decode.js) rejects
        // anything short of a complete IHDR/IDAT/IEND file, which is stricter
        // than what a PNG-slot asset needs to satisfy and would refuse
        // otherwise-fine files a real decoder tolerates (trailing junk after
        // IEND, unusual-but-legal ancillary chunk ordering, ...).
        writeFileSync(outPath, bytes);
      } else {
        // JPEG/WebP/other raster: converting to PNG needs createImageBitmap and
        // a real canvas encoder (image-ingest.js's imageToPng) — happy-dom has
        // no canvas raster backend, so this cannot run headlessly. Do not add
        // an image-processing dependency to work around that; point at the
        // browser path instead.
        throw new Error(`ingest: ${mediaType} images can't be converted headlessly — happy-dom has no canvas raster backend, so imageToPng only runs in a browser. Drop "${inPath}" onto the app's Image control instead, or convert it to PNG yourself first.`);
      }
      console.log(`wrote ${outPath}`);
      process.exit(0);
    } catch (e) {
      crash("ingest", e, false);
    }
  },

  // An image to colour regions that tile, as a partforge-vector document
  // (bin/trace-cli.js; the tracer is src/framework/trace/). Imported on demand:
  // no other verb needs the PNG decoder.
  async trace(args) {
    const { runTrace } = await import("./trace-cli.js");
    await runTrace(args, { parse, crash, die });
  },

  // One change to a trace: recolour or erase a region, fill a hole, drop specks,
  // smooth, merge two colours, or undo the last change.
  async "trace-edit"(args) {
    const { runTraceEdit } = await import("./trace-cli.js");
    await runTraceEdit(args, { parse, crash, die });
  },
};

function printMeasure(r) {
  console.log(`${r.part} / ${r.view}`);
  for (const s of r.subparts) {
    const wt = s.watertight === null ? "watertight n/a" : (s.watertight ? "watertight ✓" : "NOT watertight ✗");
    const holes = s.holes === null ? "holes n/a" : `holes ${s.holes}`;
    console.log(`  ${s.name}  bbox ${s.bbox.map((n) => n.toFixed(1)).join("×")}  ` +
      `vol ${(s.volume / 1000).toFixed(2)}cm³  area ${(s.surfaceArea / 100).toFixed(1)}cm²  ` +
      `tris ${s.triangleCount}  ${wt}  ${holes}`);
    // A sheet part's stock and flat size — what the cut file will be.
    if (s.sheet) {
      console.log(`    sheet  ${s.sheet.material ?? "?"} ${s.sheet.thickness == null ? "?" : fmtMm(s.sheet.thickness)} mm, ` +
        `flat ${s.sheet.flat.map((n) => n.toFixed(1)).join(" × ")} mm, ${s.sheet.pieces} piece${s.sheet.pieces === 1 ? "" : "s"}`);
    }
  }
  // Each posed limb's bones: a joint's bone length, then the body's size there (the
  // sub-part, width along the bend axis × depth across it) when an outline goes round it.
  if (r.limbs) {
    console.log(`  limbs:`);
    for (const [name, l] of Object.entries(r.limbs)) {
      const joints = l.joints.map((j) => {
        const short = j.name.startsWith(`${name}.`) ? j.name.slice(name.length + 1) : j.name;
        const size = j.part ? `  (${j.part}: ${j.width.toFixed(1)} × ${j.depth.toFixed(1)})` : "";
        return `${short} ${j.length.toFixed(1)} mm${size}`;
      });
      console.log(`    ${name}  ${joints.join("   ")}`);
    }
  }
  const a = r.aggregate;
  console.log(`  ── view  bbox ${a.bbox.map((n) => n.toFixed(1)).join("×")}  vol ${(a.volume / 1000).toFixed(2)}cm³  tris ${a.triangleCount}`);
  console.log(`  overlaps: ${r.overlaps.length
    ? r.overlaps.map((o) => `${o.a}×${o.b} (${o.volume.toFixed(1)}mm³ at [${o.location.map((n) => n.toFixed(1)).join(", ")}])`).join(", ")
    : "none"}`);
  console.log(`  near-misses: ${r.nearMisses.length
    ? r.nearMisses.map((g) => `${g.a}×${g.b} (${g.distance.toFixed(2)}mm at [${g.at.map((n) => n.toFixed(1)).join(", ")}])`).join(", ")
    : "none"}`);
  // The kernel's build warnings (a thin implicit feature, a skipped fillet) — the same
  // text the app shows.
  if (r.warnings?.length) {
    console.log(`  warnings:`);
    for (const w of r.warnings) console.log(`    ${w.part}: ${w.message}`);
  }
  if (r.sweeps) console.log(`  sweeps: ${r.sweeps.length ? r.sweeps.map(sweepText).join("; ") : "none move anything in this view"}`);
  if (r.lineSweeps) console.log(`  line sweeps: ${r.lineSweeps.map(lineSweepText).join("; ")}`);
  if (r.lines) console.log(`  lines: ${r.lines.map(lineText).join("; ")}`);
  if (r.handles) {
    console.log(`  handles:`);
    for (const h of r.handles) {
      const at = h.point ? `[${h.point.map((n) => n.toFixed(1)).join(", ")}]` : `unreadable (${h.error})`;
      console.log(`    ${h.label} (${h.kind}${h.group ? `, group ${h.group}` : ""}) at ${at} → ${h.params.join(", ")}`);
    }
    if (r.previewHandles) {
      console.log(`  preview handles: ${r.previewHandles.shown.length ? r.previewHandles.shown.join(", ") : "none"}`);
      for (const [id, why] of Object.entries(r.previewHandles.hidden)) console.log(`    hidden in a preview: ${id} — ${why}`);
    }
  }
  if (r.probes) {
    // Solid-fact probes get the sub-part line treatment (in mm³ — probes are
    // localization instruments, a slab's volume in cm³ rounds to noise), one
    // level deep too so the common paired shape ({ mine, ref }) reads as lines
    // rather than a JSON wall; anything else prints as JSON; a failed probe
    // prints its error where the reader is.
    const isFacts = (v) => v && typeof v === "object" && "empty" in v && "volume" in v;
    const factsLine = (v) => (v.empty
      ? `empty (no material in the probed region)`
      : `bbox ${v.bbox.map((n) => n.toFixed(2)).join("×")}  ` +
        `bounds [${v.bounds.min.map((n) => n.toFixed(2)).join(", ")}]…[${v.bounds.max.map((n) => n.toFixed(2)).join(", ")}]  ` +
        `vol ${v.volume.toFixed(2)}mm³`);
    console.log(`  probes:`);
    for (const [name, v] of Object.entries(r.probes)) {
      if (v && typeof v === "object" && typeof v.error === "string") {
        console.log(`    ${name}  ERROR: ${v.error}`);
      } else if (isFacts(v)) {
        console.log(`    ${name}  ${factsLine(v)}`);
      } else if (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).some(isFacts)) {
        console.log(`    ${name}:`);
        for (const [key, sub] of Object.entries(v)) {
          console.log(`      ${key}  ${isFacts(sub) ? factsLine(sub) : JSON.stringify(sub)}`);
        }
      } else {
        console.log(`    ${name}  ${JSON.stringify(v)}`);
      }
    }
  }
}

function printVerify(v) {
  console.log(`\nverify:`);
  for (const c of v.cases) {
    console.log(`  ${c.name}`);
    for (const ch of c.checks) {
      // A cost has a price (supports, a brim), so it gets `$`, not a warning sign.
      const icon = ch.status === "pass" ? "✓" : ch.status === "fail" ? "✗" : ch.status === "warn" ? "⚠"
        : ch.status === "cost" ? "$" : "·";
      // A row is named by where it was declared: its sub-part, else `_probes` or `_view`.
      console.log(`    ${icon} ${ch.subpart ?? (ch.scope === "probe" ? "_probes" : "_view")} ${ch.metric} ${ch.expr}  (${ch.message})${ch.accepted ? " (accepted)" : ""}`);
      // A measurement caveat prints whatever the verdict — "passed, but sampled"
      // is precisely the line a reader must not miss.
      if (ch.note) console.log(`        note: ${ch.note}`);
      if (ch.status === "fail" || ch.status === "warn" || ch.status === "cost") {
        if (ch.location) console.log(`        at [${ch.location.map((n) => n.toFixed(1)).join(", ")}]`);
        // An accepted cost's remedy is moot: the user already chose to pay it.
        if (ch.hint && !ch.accepted) console.log(`        hint: ${ch.hint}${ch.pattern ? ` (${patternRef(ch.pattern)})` : ""}`);
      }
    }
  }
  // Part-level notices live only in `warnings` (they are about the part, not a
  // case), so they print here, after the cases.
  for (const n of v.warnings.filter((c) => c.scope === "part")) {
    console.log(`  part`);
    console.log(`    ⚠ ${n.metric}  (${n.message})`);
    if (n.hint) console.log(`        hint: ${n.hint}`);
  }
  const f = v.failures.length, w = v.warnings.length;
  // One switch on the tri-state verdict, so the line and `ok` cannot disagree.
  const verdict = v.ok === false ? `${f} gate failure(s)`
    : v.ok === true ? "all gates passed"
    : v.unevaluated?.length ? `verdict withheld (${v.unevaluated.length} check(s) not evaluated)`
    : v.declared ? "nothing verified (every declared check skipped)"
    : "nothing verified (no expectations declared)";
  const c = v.costs?.length ?? 0;
  console.log(`  result: ${verdict}${w ? `, ${w} warning(s)` : ""}${c ? `, ${c} cost(s)` : ""}`);
}

function printLint(r) {
  const all = [...r.errors, ...r.warnings, ...(r.notes ?? [])];
  if (all.length === 0) { console.log("lint: clean"); return; }
  console.log("lint:");
  for (const f of all) {
    const icon = f.severity === "error" ? "✗" : f.severity === "warning" ? "⚠" : "·";
    // A source-rule finding carries file+line — the only location a reader can
    // open. Print it alongside the accessor path (which is `""` for a finding
    // about a token anywhere in the file) rather than instead of it.
    const at = f.file ? `  ${f.file}:${f.line ?? "?"}` : "";
    console.log(`  ${icon} ${f.rule}${f.path ? `  ${f.path}` : ""}${at}`);
    console.log(`      ${f.message}`);
    console.log(`      hint: ${f.hint}${f.pattern ? ` (${patternRef(f.pattern)})` : ""}`);
  }
  const e = r.errors.length, w = r.warnings.length, n = (r.notes ?? []).length;
  console.log(`  result: ${e ? `${e} error(s)` : "no errors"}${w ? `, ${w} warning(s)` : ""}${n ? `, ${n} note(s)` : ""}`);
}

const [, , cmd, ...args] = process.argv;
if (!commands[cmd]) die(USAGE);
await commands[cmd](args);
