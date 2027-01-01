// The subdivision cage: a coarse closed quad mesh an author box-models with k.cage(...).
// The pieces stay in their own modules, which their tests import directly; this entry
// re-exports what the kernels and probes use.
export { createCage, isCage, MAX_CAGE_FACES } from "./cage.js";
export { SUBDIV_TOLERANCE, SUBDIV_MAX_TRIANGLES } from "./surface.js";
export { meshSubdiv, dragValidity, DRAG_CHECK_LEVEL } from "./smooth.js";
export { meshStroked } from "./stroked.js";
