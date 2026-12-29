// The errors a worker's job loop (jobs.js) acts on by itself, so code that turns a failed
// build into an answer has to let them through: a code that says what the kernel still lacks
// (load it and run the job again, or run it on the other backend), and a WebAssembly trap,
// which leaves the kernel corrupt. None of them says the part is at fault. A leaf, so the
// oracle can ask without importing the job loop.
import { NEEDS_FULL_CORE } from "./core/core-status.js";
import { NEEDS_MESH_FIELD } from "./geometry/implicit/mesh-field-slot.js";

// The first two are jobs.js's LOADERS; its catch answers the others with a reroute reply.
const CODES = new Set([NEEDS_FULL_CORE, NEEDS_MESH_FIELD, "NEEDS_OCCT", "NEEDS_IMPORT_MESH"]);

export const isJobLoopError = (e) => CODES.has(e?.code) || e instanceof WebAssembly.RuntimeError;
