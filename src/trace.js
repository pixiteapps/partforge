// The published `partforge/trace` entry: an image to colour regions that tile,
// as a `partforge-vector` document that `k.vector2d` reads.
//
// Pure JS with no DOM and no Node: a host runs it wherever it has the image's
// RGBA pixels (decoding the image, and reading or writing files, is the
// host's). The `partforge trace` and `partforge trace-edit` CLI verbs are this
// with PNG files round it.
//
// Deliberately NOT re-exported from `partforge` (the main entry) or from
// `partforge/geometry`: a build never traces, it reads the traced file.
export { traceImage } from "./framework/trace/index.js";
export { normalizeRecipe, RECIPE_VERSION } from "./framework/trace/recipe.js";
export { parseColors } from "./framework/trace/palette.js";
export { applyEdit, validateEdit } from "./framework/trace/edits.js";
export { NONE } from "./framework/trace/label-map.js";
