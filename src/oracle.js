// partforge/oracle — the geometric oracle as its own published entry.
//
// This is the SEAM between the oracle and everything that consumes it. The same
// modules serve three callers: the geometry worker lazy-loads them per job family
// (see jobs.js — an `inspect` pulls measure/verify/build, and the generate/export
// hot path pulls none), the CLI and Node harnesses import them here directly, and
// partforge/testing re-exports this whole surface so an existing downstream import
// keeps working. Everything below is DOM-free, three-free and node:-free —
// test/oracle-entry.test.js walks the closure and holds that, so the entry stays
// importable from a worker, a browser, or Node alike.
//
// The SEMANTIC MESH ORACLE (imported mesh -> feature report) is NOT here, and this
// framework has no verb, job or import for it: it is its own closed package, which
// peer-depends on this one and consumes exactly this entry — the mesh/BVH helpers
// and file parsers below are exported for it. A host that installs it registers its
// job through the generic `runWorker(part, { jobs })` seam (jobs.js).
export { assemblyGaps, meshGaps } from "./framework/oracle/gaps.js";
export { meshVolume, bboxSize, bounds, meshArea } from "./framework/oracle/mesh.js";
export { buildView } from "./framework/oracle/build.js";
// Preview animation — whether a view's autoplay animation is place-only, and its
// sampled place() matrices, for the cached preview GLB (partforge/gltf) to bake.
export { samplePreviewAnimation, PREVIEW_SAMPLE_HZ, PREVIEW_SAMPLE_CAP } from "./framework/preview-animation.js";
// The params a preview file's meshes sit at (the live params under its baked
// animation's t = 0 values), for a host that writes or checks a file's partforgeParams.
export { openingParams } from "./framework/preview-pose.js";
// Every view and its animations, plus the default view (0.194.0): what a host bakes a
// preview per (view, animation) for, with no kernel.
export { listViewAnimations } from "./framework/view-catalog.js";
export { measure } from "./framework/oracle/measure.js";
export { verify } from "./framework/oracle/verify.js";
// A handle drag played headlessly (derive only): which params a handle writes, and whether it reaches.
export { dragHandle } from "./framework/oracle/drag.js";
// Which poses of a part do not build: the poses `measure --ranges` builds, and the sweep.
export { rangePoses, sweepRanges } from "./framework/oracle/ranges.js";
// A part's `fit` sliders solved from named points found on photos: values only, nothing built.
export { fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_MAX_PHOTOS, FIT_BUDGET_MS } from "./framework/oracle/fit.js";
// A photo's camera from pairs of a point on the part and its spot on the photo, and the
// projection both ways.
export { solveCamera } from "./framework/oracle/solve-camera.js";
export { projectPoint, photoRay } from "./framework/geometry/photo-camera.js";
// A part drawn from a photo's camera, solved from pairs or saved in its `photos` block, and
// the point of the part under a spot on one of its renders.
export { photoView, pointInView } from "./framework/oracle/photo-view.js";
// Bone lengths and body sizes at each joint of a posed limb: the `limbs` measure reports.
export { limbFacts, sectionAt } from "./framework/oracle/limb-sections.js";
// Change tracking — the `inspect` job's opt-in "what changed since my last
// inspect of this view" signal, re-exported so a downstream harness can run the
// same tracker outside the job loop (e.g. across a scripted sequence of builds).
export { createChangeTracker } from "./framework/oracle/changes.js";
export { buildBVH, meshTriangles } from "./framework/oracle/bvh.js";
export { minWall } from "./framework/oracle/min-wall.js";
// The native core's switch (framework/core/core.js): bit-identical either way, so
// this is a performance and kill switch, never a behaviour choice.
export { setCoreEnabled, coreStatus, onCoreFallback, CORE_FALLBACK_REASONS, loadFullCore } from "./framework/core/core.js";
// The mesh field builder that a k.implicit `solid` leaf needs, loaded on demand.
export { loadMeshFieldBuilder } from "./framework/geometry/implicit/mesh-field-loader.js";
export { overhang } from "./framework/oracle/overhang.js";
// Mesh file parsers — the import pipeline's own readers, browser-safe pure
// functions; the oracle package's corpus tests read real files through them.
export { parseStl } from "./framework/geometry/stl-parse.js";
export { parse3MF } from "./framework/geometry/threemf-parse.js";
// Silhouette match scoring — the `inspect` job scores `matchTargets` with exactly
// these, re-exported so a downstream harness can reproduce a score outside the job loop.
export { MATCH_VIEWS, rasterizeMeshMask, rasterizeRingsMask } from "./framework/oracle/silhouette.js";
export { matchMasks, matchViews } from "./framework/oracle/match.js";
// Sketch-annotation ray reconstruction — the consumer-side half of the
// annotation payload's camera block: rebuild the pick ray for any screen
// point, intersect it with a plane in parts-frame millimetres.
export { annotationRay, rayPlane } from "./framework/oracle/annotation-ray.js";
// Profile drawings — the sheets measure(..., { profileSheets: true }) captures, drawn as
// PNG data URLs; the `inspect` job's `profileDrawings` option runs exactly this.
export { drawProfileSheets } from "./framework/oracle/profile-draw/index.js";
