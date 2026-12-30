// The errors a worker's job loop (jobs.js) acts on by itself, so code that turns a failed
// build into an answer has to let them through: a code that says what the kernel still lacks
// (load it and run the job again, or run it on the other backend), and a WebAssembly trap,
// which leaves the kernel corrupt. None of them says the part is at fault. Apart from the job
// loop, so the oracle can ask without importing that.
import { NEEDS_FULL_CORE } from "./core/core-status.js";
import { NEEDS_MESH_FIELD } from "./geometry/implicit/mesh-field-slot.js";

/** What the job loop loads for each code before it runs the job again (jobs.js `handle`). */
export const LOADERS = {
  [NEEDS_FULL_CORE]: async () => { await (await import("./core/core.js")).loadFullCore(); },
  [NEEDS_MESH_FIELD]: async () => { await (await import("./geometry/implicit/mesh-field-loader.js")).loadMeshFieldBuilder(); },
};

// The job loop's catch answers the last two with a reroute reply.
const CODES = new Set([...Object.keys(LOADERS), "NEEDS_OCCT", "NEEDS_IMPORT_MESH"]);

export const isJobLoopError = (e) => CODES.has(e?.code) || e instanceof WebAssembly.RuntimeError;
