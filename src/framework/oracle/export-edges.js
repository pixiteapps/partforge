// The exported file's edge topology. The check lives in geometry/export-edges.js,
// since the mesh fillet reads it at build time and the worker's eager closure may not
// reach the oracle; this module keeps the oracle's import path.
export { exportEdgeFacts } from "../geometry/export-edges.js";
