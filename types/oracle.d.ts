// partforge/oracle — types for the oracle's own entry (src/oracle.js).
//
// The declarations themselves live in testing.d.ts, where this surface was first
// published; this file re-exports exactly the names src/oracle.js exports, plus the
// report/mask/gap types a caller needs to annotate results. The semantic mesh
// oracle (`describe`) is its own closed package now — its types ship with it, and
// the direction of this seam is what lets that package consume these helpers.
import type { CameraCue, CanonicalView, Easing, Keyframes, ParamValue, PartDefinition, SubPartDefinition } from "./part.js";
import type { DataArray } from "./kernel.js";
import type { GeometryKernel, Mesh } from "./testing.js";
import type { PhotoCamera } from "./geometry.js";
export { photoRay, type PhotoCamera } from "./geometry.js";
export type { GeometryKernel, Mesh, PartDefinition, ResolvedParams, Solid } from "./testing.js";
export {
  // measurement + verification
  measure, verify, buildView,
  type MeasureReport, type SubPartFacts, type SheetFacts, type AggregateFacts, type BuiltSubPart,
  // profile probes drawn as PNGs
  drawProfileSheets, type ProfileSheet, type ProfileDrawing,
  type VerifyReport, type VerifyCaseResult, type VerifyCheck, type CheckStatus,
  // change tracking
  createChangeTracker,
  type ChangeTracker, type ChangesReport, type SubPartChange, type ChangeRegion, type ChangeOpRef,
  // mesh facts, gaps, BVH, min wall
  meshVolume, bboxSize, bounds, meshArea, assemblyGaps, meshGaps, buildBVH, meshTriangles, minWall, overhang,
  // the native core's switch
  setCoreEnabled, coreStatus, onCoreFallback, CORE_FALLBACK_REASONS, loadFullCore, loadMeshFieldBuilder,
  type CoreStatus, type CoreFallback, type CoreFallbackReason,
  type Gap, type BVH,
  // mesh file parsers (the import pipeline's own readers)
  parseStl, parse3MF,
  // silhouette match scoring
  MATCH_VIEWS, rasterizeMeshMask, rasterizeRingsMask, matchMasks, matchViews,
  type SilhouetteMask, type MatchScores, type MatchDelta,
  // sketch-annotation rays
  annotationRay, rayPlane,
  type AnnotationRay, type RayPlaneHit, type PlaneSpec,
} from "./testing.js";

/** One step of a normalized animation (every optional field filled in). */
export interface NormalizedAnimationStep {
  /** `null` for the single anonymous step of a bare-`tracks` animation. */
  label: string | null;
  duration: number;
  easing: Easing;
  tracks: Record<string, Keyframes>;
  opacity: Record<string, Keyframes>;
  camera: CameraCue | null;
}

/** A camera cue on the normalized timeline: fires at `t`, sweeping for `sweep` seconds. */
export interface NormalizedAnimationCue {
  t: number;
  view: CameraCue;
  /** Seconds; `null` for a lone intro angle. */
  sweep: number | null;
}

/** An animation in the canonical shape every consumer (playback, lint, CLI, preview) works against. */
export interface NormalizedAnimation {
  name: string;
  label: string;
  description: string | null;
  loop: boolean;
  autoplay: boolean;
  steps: NormalizedAnimationStep[];
  /** Each step's start as normalized t. */
  stepStarts: number[];
  /** Seconds. */
  totalDuration: number;
  cues: NormalizedAnimationCue[];
  /** Params any step tracks. */
  trackedKeys: string[];
  /** Sub-parts any step fades. */
  opacityKeys: string[];
}

/** One sampled instant of a baked preview animation. */
export interface PreviewAnimationSample {
  /** Normalized time in [0, 1]. */
  t: number;
  /** Sub-part name → column-major model-frame place matrix (16 numbers). */
  poses: Record<string, number[]>;
  /** Sub-part name → opacity 0–1; `{}` when the animation declares no fades. */
  opacity: Record<string, number>;
}

/** What `samplePreviewAnimation` returns for a bakeable autoplay animation. */
export interface PreviewAnimationInput {
  anim: NormalizedAnimation;
  /** Sorted by `t`; the first has `t === 0`, the last `t === 1`. */
  samples: PreviewAnimationSample[];
  /** Sub-part name → place matrix at the params handed in. */
  base: Record<string, number[]>;
}

/** Sampling grid rate over the animation's real duration, in Hz. */
export const PREVIEW_SAMPLE_HZ: 30;
/** Most samples one preview animation carries; the grid thins, keyframe times never do. */
export const PREVIEW_SAMPLE_CAP: 600;

/**
 * Decide whether one of the view's animations can be baked into the preview
 * GLB — every tracked param place-only (the build reads none, and place() is a
 * rigid motion at every sample) and the shown sub-parts constant — and if so
 * sample the place matrices along its timeline. `buildReads(name)` returns the
 * param keys that sub-part's build read, or `null` when unknown. `animation`
 * (0.194.0) names the animation: omitted (or `undefined`), the view's autoplay
 * animation; a string, that animation of this view whether or not it autoplays.
 * Returns `null` when there is no such animation or any check fails; never throws.
 */
export function samplePreviewAnimation(
  part: PartDefinition,
  view: string,
  params?: Record<string, ParamValue>,
  options?: { buildReads: (name: string) => ReadonlySet<string> | null; animation?: string },
): PreviewAnimationInput | null;

/** One animation in `listViewAnimations`' catalog. */
export interface ViewAnimationEntry {
  /** The key it is declared under in the view's `animations`. */
  name: string;
  /** Its `label`, else its name. */
  label: string;
  autoplay: boolean;
}

/** One view in `listViewAnimations`' catalog. */
export interface ViewCatalogEntry {
  /** The key it is declared under in `views`. */
  name: string;
  /** Its `label`, else its name. */
  label: string;
  /** In declaration order; `[]` when the view declares none. */
  animations: ViewAnimationEntry[];
}

/** What `listViewAnimations` returns. */
export interface ViewAnimationCatalog {
  /** The view `mount()` opens on (`resolveDefaultView`); `null` for a part with no views. */
  defaultView: string | null;
  /** Every view, in declaration order. */
  views: ViewCatalogEntry[];
}

/**
 * 0.194.0: every view of a part and the animations each declares, in declaration
 * order, plus the default view — the names a host keys a per-(view, animation)
 * preview cache on. Pure: no kernel, no build. A malformed animation is left out,
 * as the viewer leaves it out (lint reports it).
 */
export function listViewAnimations(part: PartDefinition): ViewAnimationCatalog;

/**
 * The params a preview file's meshes sit at: `{ ...part.defaults, ...params }` with
 * the t = 0 values of the animation the file bakes over them. `anim` is that
 * animation (`samplePreviewAnimation(...)?.anim`), or `null` when the file bakes none
 * (the live params alone); omitted, the view's autoplay animation is assumed baked.
 */
export function openingParams(
  part: PartDefinition,
  view: string,
  params?: Record<string, ParamValue>,
  anim?: NormalizedAnimation | null,
): Record<string, ParamValue>;

/** What `dragHandle` plays: one handle, a target, and where the drag starts. */
export interface DragRequest {
  /** The handle id (a key of the part's `handles`). */
  handle: string;
  /** point / goal / angles: where the grab point goes. An axis drag projects it onto its axis line, a plane drag onto its plane. */
  to?: [number, number, number];
  /** rotary: degrees about the handle's axis, right-handed; accumulated, so 720 is two turns. */
  turn?: number;
  /** goal / angles: the joint (or "tip") grabbed. Default: a goal handle's `at`, an angles limb's tip. */
  grab?: string;
  /** Starting param overrides, merged over the part's defaults. */
  params?: Record<string, ParamValue>;
  /** The view the drag happens in (default the part's first); it must show the handle. */
  view?: string;
  /** Frames from start to target, each solved warm from the last (default 12). */
  steps?: number;
}

/** A played drag. Points are part coordinates in mm, rounded to 0.001. */
export interface DragResult {
  handle: string;
  /** The handle's drag kind: "point" | "axis" | "plane" | "rotary" | "goal" | "angles". */
  drag: string;
  /** The point grabbed: a joint name or "tip" on a limb, the handle's `at` (or "point") otherwise. */
  grab: string;
  /** The grab point at the starting params. */
  from: [number, number, number];
  /** Where it was asked to go (axis / plane: projected; rotary: the start point turned by `turn`). */
  target: [number, number, number];
  /** The grab point after the release, at the snapped values. */
  reached: [number, number, number];
  /** reached's distance from target, mm (rotary: the arc miss at the grab radius). */
  missMm: number;
  /** The snapped params whose value changed from the start. Empty: the handle wrote nothing. */
  values: Record<string, ParamValue>;
}

/**
 * Play a handle drag the way Pose mode would, with no pins: derive only, no kernel, no
 * browser. Never throws — a bad request or a failed solve returns `{ handle, error }`.
 */
export function dragHandle(part: PartDefinition, request: DragRequest): DragResult | { handle: string; error: string };

/** One pose `measure --ranges` builds: its name and the params it changes from the defaults. */
export interface RangePose {
  name: string;
  params: Record<string, ParamValue>;
  /** The kind of pose: the defaults, one to four controls at an end, all at an end, or random. */
  stratum: "defaults" | "one" | "two" | "three" | "four" | "all" | "random";
}

/** What `sweepRanges` found: the poses that did not build cleanly, and the cage faces their messages name. */
export interface RangesResult {
  view: string;
  /** How many poses are in the list. */
  poses: number;
  /** How many of them were built: all of them, unless the deadline came first. */
  built: number;
  /**
   * `kind: "error"`: the build threw, and `error` is its first line. `kind: "warning"`: the
   * build warned that a body passes through itself, and `error` is that warning.
   */
  failed: Array<{
    name: string;
    params: Record<string, ParamValue>;
    kind: "error" | "warning";
    error: string;
    /** The kind of pose that failed. */
    stratum: RangePose["stratum"];
    /**
     * The changed controls that each make the pose build cleanly when that one alone goes back
     * to its default. Empty when none does. Absent on a pose that was not reduced.
     */
    needs?: string[];
  }>;
  /** The faces either kind names, most often first; each counted once per pose. */
  faces: Array<{ id: string; count: number }>;
  /** Poses built, and how many were clean, per kind in pose order. A kind with no built pose is left out. */
  strata: Array<{ stratum: RangePose["stratum"]; poses: number; clean: number }>;
  /** Present only when the deadline cut the sweep or the reduction short. */
  stopped?: "timeout";
}

/** Which poses `rangePoses` lists. */
export interface RangePosesOptions {
  /** How many random poses (default 24). */
  random?: number;
  /** The seed of the random and `ends` poses (default 1). */
  seed?: number;
  /** The most poses with two controls at an end, and again with three and with four (default 0; the CLI passes 12). */
  ends?: number;
}

/** What `sweepRanges` takes besides the pose list's options. */
export interface SweepRangesOptions extends RangePosesOptions {
  /**
   * How many failed poses to reduce to their `needs`, of those that change 2 to 8 controls
   * (default 0; the CLI passes 3). Poses with no end that failed alone go first.
   */
  reduce?: number;
  /** A time on `now`'s clock, in ms. No build starts at or past it (default: no deadline). */
  deadline?: number;
  /** The clock `deadline` is read on, in ms (default `Date.now`). */
  now?: () => number;
  /** Return true for a build error that `sweepRanges` must throw instead of listing the pose (default: never). */
  rethrow?: (error: unknown) => boolean;
}

/**
 * The poses `measure --ranges` builds: the defaults, each ranged control at its min and max,
 * up to `ends` poses each with two, three and four controls at an end, all at min, all at max,
 * then `random` seeded random poses.
 */
export function rangePoses(part: PartDefinition, opts?: RangePosesOptions): RangePose[];

/**
 * Build `view` at every pose of `rangePoses` and list the ones that throw, or that warn that
 * a body passes through itself. Other build warnings are not failures.
 */
export function sweepRanges(kernel: GeometryKernel, part: PartDefinition, view?: string, opts?: SweepRangesOptions): RangesResult;

/** One photo to fit to: its size in pixels, and where the part's named points were found on it. */
export interface FitPhoto {
  id?: string;
  width: number;
  height: number;
  /**
   * `[x, y, sigma]` by point name: pixels from the top left, y down, and how far off the point may
   * be. A name the part does not give, or a value that is not finite, or a sigma of 0 or less, is
   * left out.
   */
  points: Record<string, [number, number, number]>;
}

/** What `fitPhotos` takes. */
export interface FitPhotosRequest {
  /** At most `FIT_MAX_PHOTOS`. None, or left out: the values the fit starts from, clamped and snapped like any result, with `stopped: "no-photos"`. */
  photos?: FitPhoto[] | null;
  /** Values for the parameters the fit does not solve, over the part's defaults. */
  params?: Record<string, ParamValue>;
  /** What `k.data(name)` returns; called once per name. Needed when `fit.points` reads data. */
  data?: (name: string) => Record<string, DataArray>;
  /**
   * A time on `now`'s clock, in ms (default `FIT_BUDGET_MS` from the start). The fit stops at the
   * first check after it, and checks before each call of `fit.points` that the solve makes. One
   * call is never interrupted, and one more at the end checks that `points` wrote nothing.
   */
  deadline?: number | null;
  /** The clock `deadline` is read on, in ms (default `Date.now`). */
  now?: (() => number) | null;
}

/** One photo's part of a fit: its own slider values, or why it took no part. */
export type FitPhotoResult =
  | { id?: string; values: Record<string, number>; pointsUsed: number; rmsPx: number }
  | { id?: string; skipped: string };

/**
 * What `fitPhotos` found. Values are inside each control's range and snapped to its step; the
 * top of the range is given as it is, even when it is off the step.
 */
export interface FitResult {
  /** The `shared` sliders. */
  values: Record<string, number>;
  /** One entry per photo given, in order. */
  photos: FitPhotoResult[];
  /** Root mean square distance over every point used, in pixels, before the values are snapped to their steps; null when no photo was used. */
  rmsPx: number | null;
  iterations: number;
  /**
   * Absent when the fit ran to its end. "timeout" and "iterations": the best values so far.
   * "no-photos": the values the fit starts from, clamped and snapped like any result.
   */
  stopped?: "timeout" | "iterations" | "no-photos";
}

/** Past this many sigmas each of a point's two coordinates, separately, stops pulling harder on the fit. */
export const FIT_HUBER: number;
/** The strength of the pull toward each slider's rest value. */
export const FIT_REST_PULL: number;
/** A photo with fewer usable points than this is skipped. */
export const FIT_MIN_POINTS: number;
/** More photos than this are refused with an `error`. */
export const FIT_MAX_PHOTOS: number;
/** The fit's default budget, in ms. */
export const FIT_BUDGET_MS: number;

/**
 * Solve a part's `fit` sliders, and a camera per photo, from named points found on photos.
 * Builds nothing and changes nothing. Never throws: a photo it cannot use is listed with
 * `skipped`; a bad declaration, more than `FIT_MAX_PHOTOS` photos, or a `fit.points` that fails
 * at any pose or returns no points, or a fit whose numbers are not finite, returns `{ error }`.
 */
export function fitPhotos(part: PartDefinition, request?: FitPhotosRequest | null): FitResult | { error: string };

/** A point on the part (mm) and the spot where the photo shows it, `[u, v]` as fractions 0 to 1 from the top left. */
export interface PhotoPair {
  photo: [number, number];
  point: [number, number, number];
}

/** What `solveCamera` takes. */
export interface SolveCameraRequest {
  /** At least 6, at different points that are not all on one line. */
  pairs: PhotoPair[];
  /** The photo's size, pixels. */
  width: number;
  height: number;
  /** The vertical angle of view, 1 to 150 degrees, when it is known. Left out, it is solved when the pairs decide it, else 28. */
  fov?: number;
}

/**
 * The camera that took a photo, and how far each pair misses with it, in pair order, as a
 * fraction of the photo's longer side. Never throws: a request it cannot answer, and pairs that
 * two different cameras fit about equally, return `{ error }`. A large miss is not an error.
 */
export function solveCamera(request: SolveCameraRequest): { camera: PhotoCamera; misses: number[] } | { error: string };

/** Where a point of the part lands on the camera's photo, `[u, v]`; null at or behind the camera. The camera must be a valid one, such as `solveCamera` returns: it is not checked. */
export function projectPoint(camera: PhotoCamera, point: [number, number, number]): [number, number] | null;

/** A spot on the photo and the same spot on one of the part's canonical renders, both `[u, v]` as fractions from the top left. */
export interface RenderSpotPair {
  photo: [number, number];
  view: CanonicalView;
  /** The spot on that view's square cad render. */
  at: [number, number];
}

/** What `photoView` takes to find a photo's camera. */
export interface AlignPhotoRequest {
  /** 6 to 24. */
  pairs: Array<PhotoPair | RenderSpotPair>;
  /** The view of the part to align (default: the part's default view). A null here, as in any optional field, counts as left out. */
  view?: string | null;
  /** The vertical angle of view, 1 to 150 degrees, when it is known. */
  fov?: number | null;
  /** The photo's size, 1 to 8192 pixels each. */
  width: number;
  height: number;
  /** The longest side of the picture, 1 to 2048 pixels (default 1024). It is never larger than the photo. */
  maxEdge?: number | null;
}

/** What `photoView` takes to draw a photo saved in the part's `photos` block. */
export interface SavedPhotoRequest {
  name: string;
  /** The box the picture has to fit, 1 to 2048 pixels each. */
  maxWidth: number;
  maxHeight: number;
}

/** `photoView`'s answer to an `AlignPhotoRequest`. Images are PNG data URLs. */
export interface AlignedPhoto {
  ok: true;
  view: string;
  camera: PhotoCamera;
  /** Each pair's miss, in pair order, as a fraction of the photo's longer side. */
  misses: number[];
  /** Each pair's two ends on the photo, in pair order. `model` may lie outside 0 to 1. */
  ends: Array<{ photo: [number, number]; model: [number, number] }>;
  /** The part from the camera, on a clear background. */
  image: string;
  /** Each render the pairs name, 1024 x 1024 on the usual background, and the spots on it. `pair` counts from 1. */
  marked: Array<{ angle: CanonicalView; image: string; marks: Array<{ pair: number; at: [number, number] }> }>;
}

/** `photoView`'s answer to a `SavedPhotoRequest`. */
export interface SavedPhoto {
  ok: true;
  name: string;
  ref: string;
  view: string;
  camera: PhotoCamera;
  lines: Record<string, Array<[number, number]>>;
  /** The part from the camera, on a clear background: a PNG data URL. */
  image: string;
}

/**
 * Draw a part, at its default params, from the camera a photo was taken with. What it cannot
 * do is `{ ok: false, error }`. It throws only what a host has to act on: an error whose `code`
 * is `NEEDS_OCCT`, `NEEDS_IMPORT_MESH`, `NEEDS_FULL_CORE` or `NEEDS_MESH_FIELD`, and a
 * `WebAssembly.RuntimeError`, after which the kernel cannot be used again.
 */
export function photoView(kernel: GeometryKernel, part: PartDefinition, request: AlignPhotoRequest): Promise<AlignedPhoto | { ok: false; error: string }>;
export function photoView(kernel: GeometryKernel, part: PartDefinition, request: SavedPhotoRequest): Promise<SavedPhoto | { ok: false; error: string }>;

/**
 * The point of the part, mm, under the spot `at` (`[u, v]`, fractions from the top left) of its
 * `view` render; null on the background. `aspect` is the render's width / height (default 1).
 * Throws on a view that is not a canonical one.
 *
 * `subparts` must be everything the render drew, or the framing differs and the point is a wrong
 * one. `buildView`'s output alone is not that: it has no `display`, so a sub-part drawn at
 * opacity 0 is still hit, and no tubes for the part's declared `lines`, so on a part with lines
 * the render is framed around more than `subparts` holds.
 */
export function pointInView(request: {
  subparts: Array<{ mesh: Mesh; display?: SubPartDefinition["display"]; opacity?: number }>;
  view: CanonicalView;
  at: [number, number];
  aspect?: number;
}): [number, number, number] | null;

/** One joint of a posed limb in the measure report's `limbs`. */
export interface LimbJointFacts {
  /** The joint's frame name, `<limb>.<joint>`. */
  name: string;
  /** The joint's posed position, in part coordinates. */
  at: [number, number, number];
  /** The distance to the next joint, or to the tip for the last joint. */
  length: number;
  /** The sub-part whose cross-section goes round the joint. Absent when none does. */
  part?: string;
  /** The cross-section's size along the joint's bend axis (frame X). */
  width?: number;
  /** The cross-section's size across the bend axis (frame Z). */
  depth?: number;
}

/** One posed limb in the measure report's `limbs`. Numbers are rounded to 0.1. */
export interface LimbFacts {
  joints: LimbJointFacts[];
  tip: [number, number, number];
}

/** A plain frame: an origin and three unit axes. */
export interface SectionFrame {
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  z: [number, number, number];
}

/**
 * The size of a mesh's cross-section at a frame: the plane through `origin` square to `y`
 * cuts the mesh, and the outline that goes round `origin` is measured along `x` (`width`)
 * and `z` (`depth`). Null when no outline goes round it. Without `indices` the positions are a
 * triangle soup, as a kernel mesh's are.
 */
export function sectionAt(mesh: { positions: ArrayLike<number>; indices?: ArrayLike<number> }, frame: SectionFrame): { width: number; depth: number } | null;

/**
 * The measure report's `limbs`: each posed limb in `d` (a value carrying `bones`, one level
 * deep or in an array there; a limb with a parent is skipped), keyed by its name. Undefined
 * when there is none. `matrix` is the sub-part's column-major place() pose (part to display
 * coordinates), or null. A second limb with a name already reported is named through `warn`.
 */
export function limbFacts(
  d: unknown,
  subparts: Array<{ name: string; mesh: { positions: ArrayLike<number>; indices?: ArrayLike<number> }; matrix: ArrayLike<number> | null }>,
  opts?: { warn?: (message: string) => void },
): Record<string, LimbFacts> | undefined;
