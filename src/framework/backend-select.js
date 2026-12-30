// Chooses which geometry backend (manifold vs occt) a part should build against.
// This is framework-level policy, not geometry-kernel plumbing: it knows the full
// PartDefinition shape (meta.backend, defaults, parts[name].build), unlike
// everything in geometry/, which is part-agnostic.
import { createProbeKernel } from "./geometry/probe.js";
import { isZeroMagnitudeCadOp } from "./geometry/op-options.js";
import { MESH_NATIVE_OPS, meshNativeOpsText } from "./geometry/kernel.js";
import { byteAwareReplacer } from "./geometry/solid-hash.js";
import { resolveDerived } from "./derive.js";
import { exportablePartNames } from "./export-select.js";
import { exportSubParts } from "./part-model.js";

/**
 * Per-sub-part routing: probe each sub-part's build independently and map it to
 * its own backend, so a mixed part previews its plain sub-parts on fast Manifold
 * while only the CAD-op ones pay for OCCT. Sub-parts build independently by
 * construction (buildPosed builds one at a time), which is what makes splitting
 * them across the two workers sound. `data` (the Map resolveData returns) is what a build's
 * k.data reads; without it such a build stops there and routes by the ops it reached.
 */
export function detectBackends(part, params = {}, { data } = {}) {
  const forced = part.meta?.backend;
  const p = { ...part.defaults, ...params };
  let d = {};
  // A throwing derive must not escape here — this runs on the main thread mid
  // regen (after the busy spinner goes up). Probe with an empty `d`; the worker
  // build hits the same throw and posts a proper error for the UI.
  try { d = resolveDerived(part, p); } catch { /* fall through with d = {} */ }
  const backends = {};
  for (const name of Object.keys(part.parts)) {
    if (forced) { backends[name] = forced; continue; }
    const { kernel, cadCalls } = createProbeKernel({ data });
    try { part.parts[name].build(kernel, p, d); } catch { /* probe miss → capability backstop covers it */ }
    // cadCalls currently holds only Solid.shell calls. Solid fillet/chamfer start
    // on Manifold and use the runtime capability backstop below only when the mesh
    // backend cannot blend the selected edge class; Shape2D variants are shared JS.
    backends[name] = cadCalls.some(({ op, args }) => !isZeroMagnitudeCadOp(op, args))
      ? "occt"
      : "manifold";
  }
  return backends;
}

// How to hollow each mesh-native op's body without `shell`: an implicit spec has an onion
// node; a cage has none, so a subdivision body's hollow is an ordinary boolean. One entry
// per op, checked at load, so a combination never reads "undefined".
const HOLLOW_ADVICE = {
  implicit: "for a hollow organic body use an onion node inside the k.implicit spec",
  subdiv: "for a hollow subdivision body cut the hollow with an ordinary boolean (subtract a smaller body)",
  mesh: "for a hollow k.mesh body cut the hollow with an ordinary boolean (subtract a smaller body)",
};
for (const op of MESH_NATIVE_OPS) {
  if (!HOLLOW_ADVICE[op]) throw new Error(`backend-select: no hollow advice for mesh-native op "${op}"`);
}
const hollowAdvice = (ops) => (ops.length === 1
  ? `${HOLLOW_ADVICE[ops[0]]} instead of shell`
  : `instead of shell, ${ops.map((op) => HOLLOW_ADVICE[op]).join(", and ")}`);

// Probe each sub-part the export writes (`parts`, else the view's — as jobs.js selects
// them) and return the organic ones, each with the mesh-native ops it calls. A sub-part
// that also calls `shell` cannot build on either backend, so it throws, naming it and the
// ops it calls. The one probe behind organicExportParts and exactExportParts.
//
// A build the probe refused data (k.data, DATA_IN_DRY_RUN) is organic too, as
// { name, ops: [], dataRefused: true }: the probe cannot tell whether it goes on to a
// mesh-native op, which OCCT could not build. That holds when the build swallows the refusal,
// since the ops seen then are its no-data branch's; for the same reason no op it did reach is
// reported, and the shell refusal does not apply. (One that really needs OCCT, for a shell or
// a fillet or chamfer the mesh backend cannot blend, fails on Manifold: "needs OCCT backend".)
// A part pinned to OCCT is the exception: its author says OCCT can build it, and the export's
// real kernel has the data, so its refused builds are left to OCCT like any ordinary one.
function probeOrganicParts(part, { view, params = {}, parts, data } = {}) {
  const p = { ...part.defaults, ...params };
  let d = {};
  try { d = resolveDerived(part, p); } catch { /* the export's own build reports a throwing derive */ }
  const names = parts
    ? exportablePartNames(part, p).filter((name) => parts.includes(name))
    : exportSubParts(part, view, p);
  const organic = [];
  for (const name of names) {
    const { kernel, used, cadCalls, dataRefused } = createProbeKernel({ data });
    try { part.parts[name].build(kernel, p, d); } catch { /* a probe miss: the OCCT build names it */ }
    if (dataRefused()) {
      if (part.meta?.backend !== "occt") organic.push({ name, ops: [], dataRefused: true });
      continue;
    }
    const ops = [...MESH_NATIVE_OPS].filter((op) => used.has(op));
    if (ops.length === 0) continue;
    if (cadCalls.some(({ op, args }) => !isZeroMagnitudeCadOp(op, args))) {
      throw new Error(`sub-part "${name}" calls ${meshNativeOpsText(ops, "shell")}, which no backend can build together — ${hollowAdvice(ops)}`);
    }
    organic.push({ name, ops });
  }
  return organic;
}

/**
 * The organic sub-parts of an export: those whose build calls a mesh-native op
 * (MESH_NATIVE_OPS: k.implicit, k.subdiv, k.mesh) or reads k.data, which hides from the probe
 * whether it calls one, among the sub-parts the export writes
 * (`parts`, else the view's — as jobs.js selects them). A STEP export meshes these on
 * Manifold and writes them as tessellated solids, since OCCT cannot build them, except
 * the exactExportParts ones, which it tries as exact solids first (the mesh is their
 * fallback). A sub-part that also calls `shell` cannot build on either backend, so it
 * throws, naming it and the ops it calls. `meta.backend` changes the answer only for a
 * build that reads k.data: pinned to "occt", it is left to OCCT. Otherwise a STEP export splits
 * by sub-part whatever the pin says.
 */
export function organicExportParts(part, options = {}) {
  return probeOrganicParts(part, options).map(({ name }) => name);
}

/**
 * The organic export sub-parts whose only mesh-native op is k.subdiv: the ones a
 * STEP export tries to write as exact B-rep solids (an implicit body or a k.mesh one has no exact form),
 * each falling back to its tessellated mesh. A build that reads k.data is never one, since
 * the probe cannot see its k.subdiv. Same arguments and the same shell refusal
 * as organicExportParts; always a subset of it.
 */
export function exactExportParts(part, options = {}) {
  return probeOrganicParts(part, options)
    .filter(({ ops }) => ops.length === 1 && ops[0] === "subdiv")
    .map(({ name }) => name);
}

// Whole-part detection: the max over detectBackends. This is the routing for
// anything that must build every sub-part in ONE worker — exports (a single
// STL/STEP/3MF job) and the single-process CLI, which can't mix kernels at all.
export function detectBackend(part, params = {}) {
  return Object.values(detectBackends(part, params)).includes("occt") ? "occt" : "manifold";
}

// The mount-time backend chooser. detectBackends() re-runs per regen with live
// params, so backend choice already follows the parameters in both directions —
// this wrapper exists for the runtime backstop: when the probe under-detects
// (a CAD-only call it can't reach — e.g. gated on a real geometry query the
// probe answers with dummies) the Manifold build throws NEEDS_OCCT and the
// worker asks for a reroute. That must not pin OCCT for the rest of the session,
// or turning the unsupported feature off never reverts to Manifold. Instead the
// reroute is latched per (sub-part, params snapshot): the exact combination that
// failed skips the doomed Manifold retry, and ANY param change re-consults the
// probe. A part the probe chronically under-detects costs one cheap failed
// Manifold dispatch per param change — the price of automatic reversion.
export function createBackendPolicy(part, { forced = null } = {}) {
  let latchedParams = null;  // JSON snapshot of the params proven at runtime to need OCCT
  let latchedNames = null;   // the sub-parts that proved it (null = all of them)
  // byteAwareReplacer: an image param carried as raw bytes must fingerprint by
  // content here too, or a swapped image either silently reuses a stale OCCT
  // latch (ArrayBuffer → the same "{}" for any image) or the reroute check
  // spends its time re-stringifying megabytes of typed-array bytes every regen.
  const latched = (params, name) =>
    latchedParams !== null && latchedParams === JSON.stringify(params, byteAwareReplacer) &&
    (latchedNames === null || latchedNames.has(name));
  return {
    // name → backend for a preview generate; mount groups sub-parts by this.
    backendsFor(params) {
      const backends = detectBackends(part, params);
      for (const name of Object.keys(backends)) {
        if (forced) backends[name] = forced;
        else if (latched(params, name)) backends[name] = "occt";
      }
      return backends;
    },
    // Whole-part max, for jobs that need one worker (exports).
    backendFor(params) {
      if (forced) return forced;
      return Object.values(this.backendsFor(params)).includes("occt") ? "occt" : "manifold";
    },
    // `subparts` names the failed job's sub-parts; omitted (an export job, which
    // doesn't carry them) it latches the whole part for these params.
    noteNeedsOcct(params, subparts) {
      latchedParams = JSON.stringify(params, byteAwareReplacer);
      latchedNames = subparts ? new Set(subparts) : null;
    },
  };
}
