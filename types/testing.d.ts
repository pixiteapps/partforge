// partforge/testing — headless helpers for building, measuring and verifying a
// part with no browser.
//
// Most of what this barrel re-exports is NOT test-only: the oracle
// (measure/verify/buildView/gaps/BVH/min-wall) also runs inside the browser
// geometry worker. Only the two kernel booters and the PNG renderer are
// Node-bound.

import type { GeometryKernel, Mesh, Point2, Point3, Region2D, Solid } from "./kernel.js";
import type { DataSource, Derived, FontSource, PartDefinition, ResolvedParams } from "./part.js";
import type { KitOptions } from "./index.js";
import type { FitPhoto, LimbFacts } from "./oracle.js";
import type { LineLimit } from "./mechanisms.js";

export type { Derived, GeometryKernel, Mesh, PartDefinition, ResolvedParams, Solid };
// Declared in oracle.d.ts (its own surface); testing.js re-exports all of oracle.js.
export {
  samplePreviewAnimation, PREVIEW_SAMPLE_HZ, PREVIEW_SAMPLE_CAP, openingParams,
  listViewAnimations, type ViewAnimationCatalog, type ViewCatalogEntry, type ViewAnimationEntry,
  type PreviewAnimationInput, type PreviewAnimationSample, type NormalizedAnimation,
  type NormalizedAnimationStep, type NormalizedAnimationCue,
  dragHandle, type DragRequest, type DragResult,
  rangePoses, sweepRanges, type RangePose, type RangesResult,
  type RangePosesOptions, type SweepRangesOptions,
  fitPhotos, FIT_HUBER, FIT_REST_PULL, FIT_MIN_POINTS, FIT_MAX_PHOTOS, FIT_BUDGET_MS,
  type FitPhoto, type FitPhotosRequest, type FitPhotoResult, type FitResult,
  solveCamera, projectPoint, photoRay, type PhotoCamera, type PhotoPair, type SolveCameraRequest,
  photoView, pointInView, type RenderSpotPair, type AlignPhotoRequest, type SavedPhotoRequest, type AlignedPhoto, type SavedPhoto,
  limbFacts, sectionAt, type LimbFacts, type LimbJointFacts, type SectionFrame,
} from "./oracle.js";

// --- kernels ----------------------------------------------------------------

/**
 * Wrap an already-instantiated Manifold WASM module as a `GeometryKernel`.
 * `wasm` is the value of `await Module()` from `manifold-3d`, after `setup()`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the opaque manifold-3d WASM module
export function createManifoldKernel(wasm: any, opts?: { quality?: "preview" | "print" }): GeometryKernel;

/**
 * Boot the Manifold WASM module in a Node process and return a ready kernel.
 * OCCT must NOT be booted in the same process — keep OCCT tests in their own
 * files (vitest isolates per file).
 */
export function bootManifoldKernel(opts?: {
  quality?: "preview" | "print";
  fonts?: Record<string, FontSource>;
  /** Numeric data files the part's `k.data()` calls read, as `{ name: source }`. */
  data?: Record<string, DataSource>;
  /**
   * Also load the mesh field builder (`loadMeshFieldBuilder`) before it returns. A
   * k.implicit `solid` leaf needs it. Default false.
   */
  meshFields?: boolean;
}): Promise<GeometryKernel>;

/** Boot OCCT/replicad in a Node process and return a ready kernel. */
export function bootOcctKernel(opts?: {
  fonts?: Record<string, FontSource>;
  /** Numeric data files the part's `k.data()` calls read, as `{ name: source }`. */
  data?: Record<string, DataSource>;
}): Promise<GeometryKernel>;

// --- the job loop -----------------------------------------------------------

/**
 * A reference shape for the `inspect` job to score the part's silhouettes against.
 * A `profile` is millimetres and so is compared at absolute scale too; an `image`
 * is a photo mask with no scale, compared on shape alone.
 */
export type MatchTarget =
  | { kind: "profile"; rings: Array<Array<[number, number]>> }
  | { kind: "image"; mask: { data: Uint8Array; width: number; height: number } };

/**
 * A job the worker loop accepts. The `ranges` job ignores `params`: the sweep always starts
 * from the part's defaults, and its fonts, images, vectors and data are the ones the
 * defaults declare (a pose that would declare another asset still builds with those).
 */
export interface WorkerJob {
  /** `export-bundle` builds the cut & print kit (a ZIP) from `parts`, as `exportParts({ format: "bundle" })` does. */
  type: "generate" | "export-stl" | "export-step" | "export-3mf" | "export-bundle" | "inspect" | "ranges" | "fit";
  view?: string;
  params?: ResolvedParams;
  /** `generate`: which sub-parts to build. */
  subparts?: string[];
  /** Export: an explicit sub-part selection, overriding the view's. */
  parts?: string[];
  quality?: "preview" | "print";
  cache?: boolean;
  /** Correlation id echoed on every reply (the export controller mints strings). */
  jobId?: number | string;
  /** Single-file export name base. */
  name?: string;
  /** `export-bundle` only: the kit's download options; absent means every default. */
  options?: KitOptions;
  /**
   * `inspect`: score the part's six canonical silhouettes against these. Absent or
   * empty leaves `match` off the report entirely.
   *
   * A target that cannot be scored — malformed, or with no foreground to score
   * against — is DROPPED rather than reported as a zero, so `report.match` is not
   * index-aligned with this list. Attribute a result by its `kind` and by the
   * relative order of the targets sharing that kind, never by index.
   */
  matchTargets?: MatchTarget[];
  /**
   * `inspect`: opt into change tracking. Opaque — the worker keeps one baseline
   * per key, per worker lifetime, best-effort (a retired worker, a new key, or a
   * new `view` simply has no baseline yet). A new key forgets whatever baseline
   * the previous one held. Only an inspect with no (or empty) `params` is tracked
   * — a parameterized inspect is a different geometry and never becomes, or is
   * diffed against, the baseline. When present, `report.changes`/
   * `report.changesSkipped` are added; absent, the report is unchanged.
   */
  changesKey?: string;
  /**
   * `fit`: the photos to fit the part's `fit` sliders to. Answered with one
   * `{ type: "fit-report", jobId, ...FitResult }`, or `{ type: "fit-report", jobId, error }`
   * when the part declares no usable `fit` or this is no list. `params` gives the parameters
   * the fit does not solve. Nothing is built.
   */
  photos?: FitPhoto[];
  /** `ranges`: how many random poses to build (default 24, at most 1000). */
  random?: number;
  /** `ranges`: the seed of the random and `ends` poses (default 1). */
  seed?: number;
  /** `ranges`: the most poses with two controls at an end, and again with three and with four (default 12, at most 1000). */
  ends?: number;
  /**
   * `ranges`: the sweep's time in ms (default 45000, held to 1000 to 120000). No build starts
   * past it; the `ranges-report` then carries `stopped: "timeout"`. Such a report is not
   * finished: the poses that were not built are unknown, and a failed pose may be
   * without the `needs` it would have had. One slow build can overrun the budget. A job run
   * again after a core load keeps the budget it started with.
   *
   * `fit`: the fit's time in ms, from the start of the job (default 20000, held to 0 to 60000).
   * When it is spent the `fit-report` gives the best values so far, with `stopped: "timeout"`.
   */
  budgetMs?: number;
}

/**
 * Run one worker job against `kernel`/`part`, posting replies through `post`.
 * The same loop the geometry Web Worker runs, exposed so a test can exercise an
 * export end to end without a Worker.
 */
export function handle(
  kernel: GeometryKernel,
  part: PartDefinition,
  msg: WorkerJob,
  post: (message: Record<string, unknown>, transfer?: Transferable[]) => void,
  opts?: { isStale?: () => boolean },
): Promise<void>;

// --- the part model ---------------------------------------------------------

/** The sub-parts a view shows, in definition order. */
export function viewSubParts(part: PartDefinition, view: string, params: ResolvedParams): string[];

/** Resolve a part's `derive` into the `d` object builds receive. */
export function resolveDerived(part: Pick<PartDefinition, "derive">, p: ResolvedParams): Derived;

/** Returned instead of a key set when the relevance analysis could not run. */
export const RELEVANT_ALL: unique symbol;

/**
 * Which raw parameters affect the parts on screen in `view` — a `Set` of param
 * keys, or `RELEVANT_ALL` when the build could not be analyzed.
 */
export function relevantParamKeys(
  part: PartDefinition,
  view: string,
  params: ResolvedParams,
): Set<string> | typeof RELEVANT_ALL;

// --- assembly checks --------------------------------------------------------

/** One interpenetrating pair. `location` is the intersection bbox centre. */
export interface Overlap {
  a: string;
  b: string;
  /** Intersection volume in mm³. */
  volume: number;
  location: Point3 | null;
}

/** One measured pair distance. `distance` 0 = touching or interpenetrating. */
export interface Gap {
  a: string;
  b: string;
  distance: number;
  /** The midpoint between the pair's closest surface points. */
  at: Point3 | null;
}

/**
 * Build every sub-part of a view in its assembly pose and return the pairs whose
 * solid-intersection volume exceeds `tolerance` mm³. Manifold-only (needs
 * `Solid.intersect`).
 */
export function assemblyOverlaps(
  kernel: GeometryKernel,
  part: PartDefinition,
  view: string,
  params?: ResolvedParams,
  opts?: { tolerance?: number },
): Overlap[];

/**
 * The complement of `assemblyOverlaps`: sub-part pairs that ALMOST touch
 * (0 < distance < `threshold` mm) in the display pose. Pure mesh math, so it
 * runs on both backends.
 */
export function assemblyGaps(
  kernel: GeometryKernel,
  part: PartDefinition,
  view: string,
  params?: ResolvedParams,
  opts?: { threshold?: number },
): Gap[];

/** One sub-part built in its display pose, as `buildView` returns it. */
export interface BuiltSubPart {
  name: string;
  /** LIVE — valid only until `kernel.cleanup()`. */
  solid: Solid;
  /** JS-owned arrays; survives `cleanup()`. */
  mesh: Mesh;
}

/**
 * Minimum surface-to-surface distance for every pair of pre-built posed meshes.
 * Pairs involving an empty mesh are skipped. `bvhCache` is a caller-owned `Map`
 * so each mesh is indexed once across passes.
 */
export function meshGaps(built: BuiltSubPart[], opts?: { bvhCache?: Map<Mesh, BVH> }): Gap[];

/**
 * Build every sub-part of a view in its display pose. Keeps solids LIVE (does
 * NOT call `kernel.cleanup()`) so callers can read exact solid facts first.
 *
 * `readsBySubPart`, when given, is filled with each sub-part's name → the params
 * its `build()` read (expanded through derived values). `place()` reads are
 * excluded, so a pose-only param never reads as a rebuild.
 */
export function buildView(
  kernel: GeometryKernel,
  part: PartDefinition,
  view: string,
  params?: ResolvedParams,
  opts?: { readsBySubPart?: Map<string, string[]> },
): BuiltSubPart[];

// --- mesh math --------------------------------------------------------------

/** Signed-tetrahedron volume of a triangle mesh. Omit `indices` for a flat soup. */
export function meshVolume(positions: ArrayLike<number>, indices?: ArrayLike<number>): number;

/** `[dx, dy, dz]` extent of a flat position array. */
export function bboxSize(positions: ArrayLike<number>): [number, number, number];

/** World-frame axis-aligned bounds of a flat position array. */
export function bounds(positions: ArrayLike<number>): { min: [number, number, number]; max: [number, number, number] };

/** Total surface area of an indexed (or soup, when `indices` is omitted) triangle mesh, mm². */
export function meshArea(positions: ArrayLike<number>, indices?: ArrayLike<number>): number;

/** Triangles as `[v0, v1, v2]` coordinate triples, from an indexed mesh or a soup. */
export function meshTriangles(mesh: Mesh): [number, number, number][][];

/** Parse a binary or ASCII STL into a welded, indexed mesh. */
export function parseStl(bytes: Uint8Array | ArrayBuffer): { positions: Float32Array; indices: Uint32Array };

/** Parse a 3MF archive's first mesh object into a welded, indexed mesh. */
export function parse3MF(bytes: Uint8Array | ArrayBuffer): { positions: Float32Array; indices: Uint32Array };

// --- the BVH ----------------------------------------------------------------

/** A triangle BVH over one mesh — nearest ray hit, nearest point, exact mesh distance. */
export interface BVH {
  /** Nearest hit along `dir` from `origin`, or `null`. `t` is the distance, `tri` the mesh triangle id. */
  raycast(
    origin: Point3,
    dir: Point3,
    opts?: { tMin?: number; tMax?: number; skipTri?: number },
  ): { t: number; tri: number } | null;
  /** Nearest surface point to `p`. */
  closestPoint(p: Point3): { point: number[] | null; dist: number; tri: number };
  /** Exact minimum surface-to-surface distance to another BVH. */
  distanceTo(other: BVH): {
    distance: number;
    at: number[] | null;
    pointA: number[] | null;
    pointB: number[] | null;
  };
  /**
   * `distanceTo` with each mesh placed by a column-major rigid mat4 into a shared frame
   * (neither index is rebuilt); `at`/`pointA`/`pointB` are in that frame.
   */
  distanceToPosed(
    other: BVH,
    mSelf: ArrayLike<number>,
    mOther: ArrayLike<number>,
    /**
     * A cutoff (mm, default Infinity): a pair farther apart than it reads `distance:
     * Infinity` with null points; a pair within it gets exactly the uncut answer.
     */
    maxDistance?: number,
  ): { distance: number; at: number[] | null; pointA: number[] | null; pointB: number[] | null };
  /**
   * Whether the two meshes, placed as `distanceToPosed`'s are, come within `eps` (mm):
   * exactly `distanceToPosed(other, mSelf, mOther, eps).distance <= eps`, without the
   * minimum. `out`, when given, gets `bound`: 0 when the answer is true; otherwise a lower
   * bound on the distance (Infinity when either mesh is empty).
   */
  withinDistancePosed(
    other: BVH,
    mSelf: ArrayLike<number>,
    mOther: ArrayLike<number>,
    eps: number,
    out?: { bound?: number } | null,
  ): boolean;
  /** Whether this mesh's first vertex, placed by `mSelf`, lies inside `other` placed by `mOther`. */
  insideOf(other: BVH, mSelf: ArrayLike<number>, mOther: ArrayLike<number>): boolean;
  triangleCount: number;
  /** Flat, 9 coords per triangle, in mesh order. READ-ONLY — writing invalidates the tree. */
  vertices: Float32Array | Float64Array;
  /** The root AABB, `[minx, miny, minz, maxx, maxy, maxz]` (a copy). */
  rootBounds: number[];
  /** Diagnostic self-report of the four typed arrays' byte lengths. */
  bytesAllocated: number;
}

/** Index a mesh (Manifold soup or OCCT indexed form) for spatial queries. */
export function buildBVH(mesh: Mesh): BVH;

/**
 * Min wall thickness by inward ray-casting per surface triangle. `null` only for
 * an EMPTY mesh; a mesh whose rays all miss returns `value: null` WITH the
 * sampling accounting, so "we looked and found nothing" stays distinguishable
 * from "nobody looked". A sampled reading is an upper bound on the true minimum.
 */
export function minWall(
  mesh: Mesh,
  opts?: { maxThickness?: number; maxSamples?: number; bvh?: BVH },
): {
  value: number | null;
  location: Point3 | null;
  sampled: boolean;
  /** The sample BUDGET — triangles selected, not rays actually cast. */
  sampledTriangles: number;
  totalTriangles: number;
} | null;

/**
 * Turn partforge's native core (src/framework/core/ — creasedNormals and the
 * oracle's BVH + min-wall compiled to WebAssembly) on or off for this realm. On
 * by default wherever WebAssembly exists. Output is bit-identical either way, so
 * this is a performance and kill switch, never a behaviour choice. A worker is
 * its own realm: set it there (or `globalThis.PARTFORGE_CORE = false`, which is
 * read on every use).
 */
export function setCoreEnabled(on: boolean): void;
/**
 * Load the native core's FULL build — the k.implicit engine, which the core does not
 * carry until asked (it is a separate, larger module). Resolves true once loaded, false
 * if the host could not resolve it; never rejects, and is idempotent. Until it resolves,
 * k.implicit meshes in JS with identical output. The worker runtime loads it at a
 * part's first k.implicit call and runs that job again, and `bootManifoldKernel` always
 * loads it; a host that drives a Manifold kernel itself should call it before an
 * organic build.
 */
export function loadFullCore(): Promise<boolean>;
/**
 * Load the mesh field builder that a k.implicit `solid` leaf needs. It is idempotent.
 * It rejects if the builder cannot load, because a solid leaf has no fallback. The worker
 * runtime loads it at a part's first solid leaf and runs that job again. A host that
 * builds a solid leaf with a kernel it drives itself must await it first (or boot with
 * `bootManifoldKernel({ meshFields: true })`). If it does not, the build throws an error
 * with code "NEEDS_MESH_FIELD".
 */
export function loadMeshFieldBuilder(): Promise<true>;

/** Why the core stopped answering in this realm — a fixed vocabulary, safe to record. */
export type CoreFallbackReason = "no_webassembly" | "boot_failed" | "out_of_memory" | "trap" | "error";
export const CORE_FALLBACK_REASONS: readonly CoreFallbackReason[];
export interface CoreFallback {
  state: "unavailable" | "faulted";
  reason: CoreFallbackReason;
}
export interface CoreStatus {
  /** idle: not needed yet · on · off: switched off · unavailable: could not start · faulted: stopped after a fault */
  state: "idle" | "on" | "off" | "unavailable" | "faulted";
  reason: CoreFallbackReason | null;
  /** Meshes sent to the JS pass because the core declined them (malformed MeshGL) — not a fault. */
  refusedMeshes: number;
}
/** Where this realm's native core stands. Output is identical either way; this is for telemetry. */
export function coreStatus(): CoreStatus;
/**
 * Called once when the core becomes unavailable or faults (immediately if it
 * already has), so a host can count fallbacks. Returns an unsubscribe function.
 */
export function onCoreFallback(listener: (fallback: CoreFallback) => void): () => void;

/**
 * Unsupported downward-facing surface (oracle/overhang.js): the mm² of faces
 * steeper than `maxAngle` from vertical, excluding the footprint on the bed
 * (`bedZ`, else the mesh's lowest Z) and a near-bed band. One pass, no index;
 * `null` only for an empty mesh. Bridges and bore ceilings count.
 */
export function overhang(
  mesh: Mesh,
  opts?: { maxAngle?: number; bedZ?: number; bedEps?: number; bedBand?: number },
): { area: number; worstAngle: number | null; at: Point3 | null } | null;

// --- measure ----------------------------------------------------------------

/**
 * A sheet sub-part's 2-D facts (`sheetPart()`, partforge/geometry) — what its
 * process's checks read. Lengths in mm, areas in mm². `bridge` and `gap` are
 * bisected to 0.05 mm; `…Capped` says nothing narrower than twice the floor was
 * found and the value is that ceiling. `at2d` is in the drawing frame; `at` is
 * the same spot in the assembly at mid-thickness, `null` when the sub-part's
 * pose could not be traced. `evaluated` false: the 2-D time budget ran out, or
 * the profile was too complex to start the checks under it, and `bridge`, `gap`,
 * `marksOutside` and `marksArea` are `null`.
 */
export interface SheetFacts {
  process: string;
  /** `null` only on a sheet naming no registered process whose declaration does not resolve (`evaluated` false). */
  material: string | null;
  /** `null` as for `material`. */
  thickness: number | null;
  /** `"<material, trimmed and lowercased>|<thickness to 0.01 mm>"`, e.g. `"birch plywood|3.00"`; `null` as for `material`. */
  group: string | null;
  /** The cut layer's bounding-box size, nominal (no kerf). */
  flat: [number, number];
  area: number;
  pieces: number;
  customBuild: boolean;
  marksArea: number | null;
  bridge: number | null;
  bridgeCapped: boolean;
  gap: number | null;
  gapCapped: boolean;
  marksOutside: number | null;
  /** Custom builds only: `100·|volume − (area·thickness − 0.2·marksArea)| / (area·thickness − 0.2·marksArea)`. */
  solidMatchPct: number | null;
  /** `outside` is a routed part's (the 2-D spot of the first op found outside the profile); a laser part's facts leave it out. */
  at2d: { bridge: [number, number] | null; gap: [number, number] | null; marks: [number, number] | null; outside?: [number, number] | null };
  /** `outside`: the 3-D place of `at2d.outside` when the part's pose is trusted, else `null`. */
  at: { bridge: number[] | null; gap: number[] | null; marks: number[] | null; outside: [number, number, number] | null };
  /**
   * Why a reading is `null` although `evaluated` is true — the geometry engine refused
   * the profile, or the reading threw — or `null` for each one that was taken.
   */
  readErrors: { bridge: string | null; gap: string | null; marks: string | null; marksArea: string | null };
  evaluated: boolean;
  /** A routed part's (`process: "cnc-router"`) operations table; absent on a laser part. */
  routed?: RoutedFacts;
}

/** A routed part's operations table, as the README's ROUTER OPERATIONS block prints it. Sizes in mm to two decimals. */
export interface RoutedFacts {
  profile: { w: number; h: number };
  /** One row per non-empty pocket. */
  pockets: Array<{ label: string | null; depth: number; w: number; h: number; area: number }>;
  /** One row per tool setting (d, depth, through), labels joined with ", ". */
  drills: Array<{ label: string | null; d: number; depth: number; through: boolean; count: number }>;
  /** One row per extra op with a non-empty footprint; `maxDepth` is how far its solid reaches below the machined face, within the stock. */
  extra: Array<{ label: string; method: string; w: number; h: number; maxDepth: number }>;
  /** How many pockets, drills and extra footprints leave the profile. */
  outside: number;
  /** How many pockets and extra footprints resolved to an empty region. */
  empty: number;
}

export interface SubPartFacts {
  name: string;
  /** Size only — `[dx, dy, dz]`. */
  bbox: number[];
  /** Where the geometry sits. */
  bounds: { min: number[]; max: number[] };
  /** Volume-weighted centroid, or `null` for a degenerate/zero-volume sub-part. */
  centerOfMass: number[] | null;
  volume: number;
  surfaceArea: number;
  triangleCount: number;
  /**
   * The solid is non-empty AND its exported mesh (vertices at the same position joined,
   * as the 3MF file joins them) has no open or non-manifold edge — `exportEdges` says
   * which. Both backends. A piece with `exportable: false` is judged on the solid alone:
   * `!isEmpty()` on Manifold, `null` on OCCT.
   */
  watertight: boolean | null;
  /**
   * The exported mesh's edge topology, as a slicer reads it: edges used by one triangle
   * (`open`) or more than two (`nonManifold`), and the midpoint of the first such edge.
   * `null` for a piece with `exportable: false`.
   */
  exportEdges: { open: number; nonManifold: number; at: number[] | null } | null;
  /** Through-hole count (genus). Manifold-only; `null` on OCCT. */
  holes: number | null;
  /** `null` exactly when no reading exists. */
  minWall: number | null;
  minWallAt: number[] | null;
  minWallSampled: boolean;
  minWallSamples: { sampled: number; total: number } | null;
  /**
   * The declared wall band's worst member: the sampled thickness farthest from the
   * range the part's `verify.expect.<name>.wall` declared (or, when every member is
   * inside it, farthest from its midpoint), where it was read, the band, and how many
   * rays fell in the membership window `[0.75 × min, 1.5 × max]`. `null` when the
   * sub-part declares no band or min wall was not measured; `value` null when no ray
   * read as this wall.
   */
  wall: { value: number | null; location: number[] | null; band: { min: number; max: number }; members: number } | null;
  /**
   * Unsupported downward-facing area in mm² (oracle/overhang.js), `null` when the
   * part is not laid out for a bed (`verify.orientation: "print"` under a
   * profile with an `overhang` angle). Bridges and bore ceilings count.
   */
  overhangArea: number | null;
  /** Steepest offending face, degrees from vertical; `null` when none. */
  overhangAngle: number | null;
  /** Centroid of the largest offending face; `null` when none. */
  overhangAt: number[] | null;
  /**
   * Share (0–100) of the near-bed flat underside, in the print pose, that rests on
   * the bed (oracle/bed-contact.js); `null` when the part is not checked for bed
   * contact (no FDM profile) or the sub-part is `exportable: false`.
   */
  bedContactPct: number | null;
  /** Flat underside on the bed, mm²; `null` when not checked. */
  bedContactArea: number | null;
  /** Flat underside hovering within 1 mm above the bed, mm²; `null` when not checked. */
  bedHoverArea: number | null;
  /** How far above the bed the largest hovering face sits, mm; `null` when nothing hovers. */
  bedHoverGap: number | null;
  /** Centroid of the largest hovering face; `null` when nothing hovers. */
  bedHoverAt: number[] | null;
  /**
   * Share (0–100) of the piece's silhouette on the bed (its outline seen from below, in
   * the print pose) that actually touches it — the footprint cost's reading, from the
   * bed-contact pass; `null` when that pass did not run or the silhouette is empty.
   */
  footprintPct: number | null;
  /** The piece's lowest point, in display coordinates; `null` when not checked. */
  footprintAt: number[] | null;
  /**
   * The root of each flexing member (`verify.flex`) this sub-part carries, one entry per
   * declared member group whose label its mesh holds; `null` when none is declared, or on
   * a sheet part. `attached` is false when the member shares no edge with the rest of the
   * mesh (nothing to read); `sharpLength` the mm of sharp inside corner at its root.
   */
  flexRoots: {
    feature: string; labels: string[]; found: boolean; attached: boolean;
    sharpLength: number; maxTurn: number | null; at: number[] | null;
    /** The root's fillet radius in mm: 0 where sharp, `null` where the member meets the body flush everywhere. */
    rootRadius: number | null;
    /** The member's smallest extent (mm), its extent along the way it runs from its root, and that unit direction (never its width). */
    thickness: number; length: number; axis: number[] | null;
    /** Degrees the member's run (`axis`) rises off the bed in the print pose; `null` when that pose could not be read. */
    tilt: number | null;
  }[] | null;
  /**
   * Present only when bed contact had to be read off the piece's export build (its
   * print pose could not be read from place() alone) and that build failed.
   */
  bedContactError?: string;
  /** A sheet sub-part's 2-D facts, or `null` on every other sub-part. */
  sheet: SheetFacts | null;
  /**
   * Present only in a view that holds a sheet part, when a process bed will read it
   * (`measuredPrintBboxes`), on each printed (`exportable !== false`, non-sheet)
   * sub-part: its size in the print (export) pose, which is what verify fits the
   * process profile's bed to there.
   */
  printBbox?: number[];
  /** Instead of `printBbox` when this sub-part's export pose did not build: why. */
  printBboxError?: string;
}

export interface AggregateFacts {
  bbox: number[];
  bounds: { min: number[]; max: number[] };
  centerOfMass: number[] | null;
  volume: number;
  surfaceArea: number;
  triangleCount: number;
}

/** One arc of a probed `Shape2D` ring: centre and radius from the contour IR. */
export interface ProbeArc {
  center: [number, number];
  r: number;
  from: [number, number];
  to: [number, number];
  /** Signed; positive counter-clockwise. */
  sweepDeg: number;
  /** Present when the segment was a cubic and the circle is a fit, not a construction. */
  fit?: "cubic";
}

export interface ProbeRing {
  /** 0-based index into the shape's `regions` — which region this ring belongs to. */
  region: number;
  /** Whether this is the region's outer boundary or one of its holes. */
  ring: "outer" | "hole";
  /** 0-based hole index within its region; present only when `ring === "hole"`. */
  hole?: number;
  /** Total segment count, before any cap. */
  segments: number;
  /** At most 64 across the WHOLE summary (all rings combined), not per ring;
   * `truncated` on the summary says when the list was cut. */
  arcs: ProbeArc[];
  /** Straight segments, count only. */
  lines: number;
  corners: Array<{
    /** Running index across every ring in the summary's own order (region by region,
     * outer then holes) — the positional index `fillet({corners: {indices}})` and
     * `shape.corners()` select on. */
    position: number;
    point: [number, number];
    interiorAngleDeg: number;
    convex: boolean;
  }>;
}

/** What a `Shape2D` returned from a probe becomes in the report. */
export interface ShapeProbeFacts {
  kind: "shape2d";
  empty: boolean;
  area: number;
  bbox: { min: [number, number]; max: [number, number] } | null;
  /** A flat list of every ring across every region — region by region, outer then
   * holes — never nested `{outer, holes}` objects. */
  rings: ProbeRing[];
  /** At most 64 arcs and 64 corners total, across every ring; true when either
   * budget was spent and something was cut. */
  truncated: boolean;
}

export interface HandleFacts {
  id: string;
  label: string;
  kind: "point" | "axis" | "plane" | "rotary" | "goal" | "angles";
  /** Part coordinates, rounded to 0.001 mm; null when the point could not be read. */
  point: [number, number, number] | null;
  /** Flat list; a goal handle lists position, then aim. */
  params: string[];
  /** axis: its direction; plane: its normal; rotary: its axis direction. */
  direction?: [number, number, number];
  /** rotary only: a point on the axis. */
  origin?: [number, number, number];
  /** True while the handle's `lock` parameter is true. */
  locked: boolean;
  /** The handle's `group`, present only when it sets one. */
  group?: string;
  /** Short message, present only with `point: null`. */
  error?: string;
}

/**
 * One declared sweep's reading (`verify.sweeps`, src/framework/oracle/sweep.js). A handle
 * sweep gives one row per param, named `<sweep>.<param>`.
 */
export interface SweepRow {
  name: string;
  /**
   * The view this row was swept in, present only on a row verify ran in a view other than
   * the one it verified (`VerifyReport.sweeps`, and an inspect report's `measure.sweeps`).
   */
  view?: string;
  /**
   * No blocked pair came within `clearance` along the motion (at a clearance of 0 or
   * below: no contact pressed in past the allowance); `null` when the sweep was skipped.
   */
  clear: boolean | null;
  /**
   * mm: the sweep's own, else `collisions.clearance`, else 0.001. Positive: pieces must
   * stay this far apart. `0`: they may touch, never press in. Negative: they may press in
   * up to that depth (a detent's rub), read along each contact as `depth`.
   */
  clearance: number;
  steps: number;
  /** Some sub-part's build changes along the motion, so it was rebuilt at fixed steps. */
  rebuilds: boolean;
  /** The tightest blocked-pair distance along the motion and where; `value` is the motion value. */
  minClearance: { distance: number; a: string; b: string; at: [number, number, number] | null; value: number } | null;
  /** Each interval of the motion value where a blocked pair is in contact. */
  contacts: SweepContact[];
  /** A param sweep only: the contact-free interval around the param's current value. */
  freeRange: [number, number] | null;
  /**
   * Wall time in ms of the contact pass alone: the line pass (`lines`) is never counted.
   * Not deterministic: never compare or hash it.
   */
  ms: number;
  /** The step cap forced steps longer than the travel bound. */
  capped?: true;
  /** Why the sweep stopped short (`clear` is then null). */
  skipped?: "timeout" | "unreadable" | "no-motion";
  /** The thrown message, with `skipped: "unreadable"`. */
  error?: string;
  /** How many contacts the row left off past its cap (32), allowed and unread ones first. */
  contactsOmitted?: number;
  /**
   * Each declared line of the view read along the motion (derive only), present only when
   * the view declares a line and the entry ran (a timed-out row included). A row that is
   * `skipped: "unreadable"` carries each line as an error: it was never read along the sweep.
   */
  lines?: SweepLineReading[];
  /** `true` exactly when `lines` is present. */
  linesSampled?: true;
}

/**
 * One declared line along a sweep's motion (src/framework/oracle/lines.js `sweepLines`). The
 * `…At` values are motion values (the param's own value, or t for a path or an animation).
 */
export type SweepLineReading =
  | {
      name: string;
      /** Present only for a slack line (a cable). */
      mode?: "slack";
      /** mm, the shortest and longest the line reads along the motion. */
      lengthMin: number;
      lengthMinAt: number;
      lengthMax: number;
      lengthMaxAt: number;
      /** mm: lengthMax − lengthMin, the line's range over the motion. */
      drift: number;
      /** The smallest bend ratio read, `null` when the line reports none. */
      bendMin: number | null;
      bendMinAt: number | null;
      /** The least bend ratio the line allows, present only when it declares one. */
      minBendRatio?: number;
      /** The least bend radius a cable allows, mm, present only when it was straight at every reading and so has no "bend" in `limits`. */
      minBendLimit?: number;
      /**
       * The worst reading of each limit the line declares, with the motion value it was read
       * at: a failing reading over a passing one, then the one furthest past its limit.
       * Present only when the line declares a limit.
       */
      limits?: Array<LineLimit & { at: number }>;
      /** How many readings it took: 33 even ones (one derive each, shared by every line) plus the extremes' refinement. */
      samples: number;
      /**
       * The line's tube against the view's pieces along the motion (a second pass, on its own
       * budget). The closest it came: `null` when no piece is left to query, absent with
       * `clearanceError`. `value` is the motion value, `at` the nearest point on piece `b`.
       */
      minClearance?: LineClearance & { value: number } | null;
      /** The pieces it came within its `clearance` of, nearest first, at most 8. */
      contacts?: Array<LineClearance & { value: number }>;
      /** `true` when more than 8 pieces were in contact. */
      contactsCapped?: true;
      /** How many motion values the clearance was read at. */
      clearanceSamples?: number;
      /** Why the clearance was not read: the first line of what threw, or `"timeout"`. */
      clearanceError?: string;
    }
  /**
   * The line could not be read along the motion: the thrown message, or `"timeout"` when the
   * line pass's own budget (2000 ms per measure() call) ran out first; `at` is the motion
   * value being read. What was read before it stopped stays: the `limits` it had tallied, and
   * a declared `minBendRatio` with the tightest bend.
   */
  | {
      name: string; error: string; at: number | null;
      limits?: Array<LineLimit & { at: number }>;
      minBendRatio?: number; bendMin?: number; bendMinAt?: number;
      minBendLimit?: number;
    };

/** A line's distance to one piece: mm, the piece's name, and the nearest point on it. */
export interface LineClearance { distance: number; b: string; at: [number, number, number] | null }

/**
 * A declared sweep that moves no piece in the view, read for the view's lines alone
 * (`MeasureReport.lineSweeps`): a line can change through derive alone.
 */
export interface LineSweepRow {
  name: string;
  lines: SweepLineReading[];
  linesSampled: true;
}

export interface SweepContact {
  /** Motion values (the param's own value, or t in [0, 1] for a path or an animation). */
  from: number;
  to: number;
  a: string;
  b: string;
  at: [number, number, number] | null;
  /** The param closing the pair fastest at first contact. */
  driver: string | null;
  /** Advancement could not prove the pair clear over the interval; reported as a contact. */
  unresolved?: true;
  /**
   * mm: how deep the pair presses in over the contact, read as distance to the other
   * piece's surface (a lower bound); `null` when it could not be read. On a positive-
   * clearance sweep it is informational.
   */
  depth?: number | null;
  /**
   * On a sweep whose clearance is 0 or below: `true` when the stretch stays within the
   * allowance (it never counts against the row), `false` when it presses in past it.
   */
  allowed?: boolean;
  /** The time budget ran out before this stretch's depth was read; it withholds `sweepContacts`. */
  depthUnread?: true;
}

export interface MeasureReport {
  /** `part.meta.title`, falling back to the view name. */
  part: string;
  view: string;
  /** Whether this run cast min-wall rays at all. */
  measuredMinWall: boolean;
  /** The overhang angle every sub-part's `overhangArea` was measured against, `null` when the pass did not run. */
  measuredOverhang: number | null;
  /** Whether the bed-contact pass ran (the part is checked for it). */
  measuredBedContact: boolean;
  /** Whether the footprint was read — the same pass, so always `measuredBedContact`. */
  measuredFootprint: boolean;
  /**
   * Present only in a view holding a sheet part: whether the printed sub-parts' print
   * (export) poses were built for `printBbox`.
   */
  measuredPrintBboxes?: boolean;
  subparts: SubPartFacts[];
  /**
   * The kernel's build warnings (a thin implicit feature, a skipped fillet), per sub-part,
   * then `{ part: "limbs" }` entries for posed limbs `limbs` could not report.
   */
  warnings: { part: string; message: string }[];
  aggregate: AggregateFacts;
  overlaps: Overlap[];
  /** Every sub-part pair's minimum surface distance. */
  gaps: Gap[];
  /** The pairs with an unintended-looking gap under the threshold. */
  nearMisses: Gap[];
  /**
   * Declared probes' values, present only when the part declares probes and this
   * run evaluated them. A Solid in a probe's return value becomes a fact object, a
   * Shape2D becomes a `ShapeProbeFacts`, plain JSON passes through, a throw is `{error}`.
   */
  probes?: Record<string, unknown>;
  /**
   * The flat shapes the profile probes returned, as drawing data: present only when the
   * run passed `profileSheets: true` and a probe returned a Shape2D (or a plain object
   * holding some). At most 2 sheets; the probes past them are named in
   * `profileDrawingsSkipped`. The `inspect` job never ships these: it draws them
   * (`profileDrawings`) instead.
   */
  profileSheets?: ProfileSheet[];
  /** Present with `profileSheets` (or `profileDrawings`): drawn probes that were left out. */
  profileDrawingsSkipped?: string[];
  /**
   * The `inspect` job's drawings of `profileSheets`, present only when the job was sent
   * `profileDrawings: true` and a probe returned a shape. Never set by `measure()` itself.
   */
  profileDrawings?: ProfileDrawing[];
  /**
   * Pose-mode handles shown in this view, in declaration order, at the measured params;
   * absent when the part declares none.
   */
  handles?: HandleFacts[];
  /** Declared lines read at the measured pose; present only when the view declares one. */
  lines?: Array<
    | {
        name: string; on: string; mode: string; length: number; bendRatio: number | null; minBendRatio: number | null;
        /** A slack line only: its smallest bend radius (mm, `null` when straight) and the smallest its cable allows. */
        minBend?: number | null;
        minBendLimit?: number | null;
        /** The limits the line declares, present only when there is one. */
        limits?: LineLimit[];
        /**
         * The nearest piece to the line's tube at this pose: `null` when no piece is left to
         * query; absent on the quick lap (`gaps: false`) and with `clearanceError`.
         */
        clearance?: LineClearance | null;
        /** Whether `clearance` is within the line's declared `clearance`; present with a non-null `clearance`. */
        contact?: boolean;
        /** Why the clearance was not read: the first line of what threw, or `"timeout"`. */
        clearanceError?: string;
      }
    | { name: string; on: string; error: string }
  >;
  /**
   * Which of `handles` a kernel-free cached preview of this view would let a visitor
   * drag (`mountPreview({ part })`), and why each other one is hidden. Present only
   * when the run passed `previewHandles: true` and the part declares handles.
   */
  previewHandles?: { shown: string[]; hidden: Record<string, string> };
  /**
   * Declared sweeps for this view, in declaration order: `[]` when none moves anything in
   * it, absent when the part declares none or the run passed `sweeps: false`. Never
   * folded into `ok` (`sweepContacts` gates it).
   */
  sweeps?: SweepRow[];
  /**
   * The declared sweeps that move no piece in this view (so have no `sweeps` row), each read
   * for the view's declared lines; `lineDrift` and `lineBend` read them with the rows. Present
   * only when the view declares a line and such a sweep exists.
   */
  lineSweeps?: LineSweepRow[];
  /**
   * For each posed limb the part's `derive` returns (a limb with a parent is skipped), by
   * name: each joint's posed position, its bone's length, and the body's cross-section size
   * there. Absent when `derive` returns no posed limb.
   */
  limbs?: Record<string, LimbFacts>;
  /** Every sub-part watertight and nothing interpenetrating. Near misses never affect it. */
  ok: boolean;
}

/** Headless geometric report for one view of a part. */
export function measure(
  kernel: GeometryKernel,
  part: PartDefinition,
  view?: string,
  params?: ResolvedParams,
  opts?: {
    minWall?: boolean;
    /**
     * The overhang angle to measure against (degrees from vertical), or `null`
     * for "not checked". Omitted, measure derives it from the part's own
     * `verify` block the way verify does.
     */
    overhang?: number | null;
    /**
     * The bed-contact floor (percent) the run is checked against, or `null` for "not
     * checked". Omitted, measure derives it from the part's own `verify` block.
     */
    bedContact?: number | null;
    gapThreshold?: number;
    /**
     * Milliseconds the 2-D sheet checks may spend across every sheet sub-part in
     * this call (default 1500), charged for 2-D work alone. Past it the remaining
     * readings are withheld — `sheet.evaluated` false — never the report.
     */
    sheetBudgetMs?: number;
    /** The clock that budget runs on, in ms (default `Date.now`) — a test's seam. */
    now?: () => number;
    /**
     * In a view holding a sheet part, build each printed sub-part in its print (export)
     * pose for `printBbox`. Default: when the part's own `verify.process` has a bed —
     * the only check that reads it.
     */
    printBboxes?: boolean;
    /**
     * A build of this view the caller already has, measured instead of building a
     * second time. It is trusted, not checked against `view`/`params` — hand in a
     * build of the same view you are asking about.
     */
    built?: BuiltSubPart[];
    /**
     * A `ChangeTracker`'s `memo` — reuses a previous round's facts (and sub-part
     * pair gap distances) for any sub-part whose final hash did not change,
     * instead of re-deriving them. Opaque; hand in `changeTracker.memo` and
     * nothing else.
     */
    memo?: unknown;
    /** Run the declared sweeps (default true). verify's per-case re-measures pass false. */
    sweeps?: boolean;
    /**
     * When the sweeps must stop, as a reading of `now` (default `Date.now`): a sweep it
     * stops is `skipped: "timeout"`. Default: 6 s (the inspect report's share) from this
     * call's start.
     */
    deadline?: number;
    /**
     * Also report `previewHandles` (default false): it probes every handle's param
     * range geometry-free, which costs a part with many handles a few hundred ms, so
     * only a caller that prints it (the CLI's `measure` verb) asks.
     */
    previewHandles?: boolean;
    /**
     * Also keep the shapes profile probes return as drawing data, `profileSheets`
     * (default false). Measuring their pairs shares a 1500 ms budget per call, on `now`.
     */
    profileSheets?: boolean;
  },
): MeasureReport;

// --- profile sheets and their drawings -----------------------------------------

/** One profile probe's flat shapes as plain drawing data (`measure`'s `profileSheets`). */
export interface ProfileSheet {
  probe: string;
  /** The first six non-empty shapes, keyed by the probe value's keys (a lone shape by the probe's name). */
  shapes: { key: string; regions: Region2D[]; corners: Point2[] }[];
  /** One per measured pair: the distance and the closest points `pa` (on `a`) and `pb` (on `b`). */
  gaps: { a: string; b: string; distance: number; pa: Point2; pb: Point2; overlap: boolean }[];
  /** The area each overlapping pair shares. */
  overlaps: { a: string; b: string; regions: Region2D[] }[];
  /** The pairs the time budget, the work cap (segment counts multiplying past 4,000,000) or a failed measurement left out; absent when there are none. */
  unmeasured?: { a: string; b: string }[];
  /** The keys of the shapes left out of the drawing (empty, or past the sixth), in key order; absent when there are none. */
  dropped?: string[];
  bbox: { min: Point2; max: Point2 };
}

/** A profile sheet drawn: `image` is a `data:image/png;base64,` URL. */
export interface ProfileDrawing { probe: string; image: string }

/**
 * Draw profile sheets as square PNGs, `size` pixels a side (default 1024; a drawing whose
 * data URL would pass 200,000 characters is drawn smaller, down to 256). A sheet whose
 * bounds, or their spans, are not finite is left out of the result.
 */
export function drawProfileSheets(sheets: ProfileSheet[], opts?: { size?: number }): Promise<ProfileDrawing[]>;

// --- verify -----------------------------------------------------------------

export type CheckStatus = "pass" | "fail" | "warn" | "cost" | "skip";

export interface VerifyCheck {
  /** `"part"` is the vacuous-verify notice; `"case"` the quick-lap "not measured" marker; `"probe"` a `_probes` gate (`metric` is its path). */
  scope: "view" | "subpart" | "part" | "case" | "probe";
  /** The sub-part name, `"a×b"` for a pair check, or `null` for a scalar view metric. */
  subpart: string | null;
  metric: string;
  /** `gate` failures set a non-zero exit code; `warn` never blocks; `cost` is a design choice with a price. */
  kind: "gate" | "warn" | "cost";
  /** On a `cost` check: whether the user listed its id in `verify.accept`. */
  accepted?: boolean;
  /** The asserted expression, stringified. */
  expr: string;
  actual: unknown;
  status: CheckStatus;
  pass: boolean | null;
  message: string;
  /** One self-contained corrective sentence (part-authored `hint` wins). */
  hint?: string;
  /** A stable ERROR-PATTERNS.md entry id — or `"sheet-parts"`, the authoring guide's "Sheet parts" section, on a sheet check. */
  pattern?: string;
  /** A measurement caveat or companion reading — `minWall` (sampling) and `overhangArea` (the steepest angle) set one. */
  note?: string;
  /** `[x, y, z]` in mm, for the metrics that have one. */
  location?: number[] | null;
  /**
   * A check the part never declared, offered by the oracle — a sheet part's
   * process checks, or the notice standing in for them past the 2-D budget. It
   * warns when it fails and never counts toward `declared`/`evaluated`, so it
   * never decides `ok`.
   */
  volunteered?: boolean;
  /**
   * True when the check could not be evaluated this run (a quick lap, a declared sheet
   * check past the 2-D budget, or a `sweepCoverage` check: a motion with no sweep).
   */
  unevaluated?: boolean;
}

export interface VerifyCaseResult {
  /** `"defaults"` or a preset name. */
  name: string;
  params: ResolvedParams;
  checks: VerifyCheck[];
}

export interface VerifyReport {
  /**
   * Tri-state: `true` when every declared check passed, `false` on any gate
   * failure, `null` when no verdict can be given — a quick lap that could not
   * measure a gate, or a part that declared no expectations at all (`declared`
   * is 0 and `warnings` carries a `no expectations declared` notice). Never read
   * `null` as a pass.
   */
  ok: boolean | null;
  view: string;
  cases: VerifyCaseResult[];
  /** Every failing check, flattened, each tagged with its `case`. */
  failures: Array<VerifyCheck & { case: string }>;
  warnings: Array<VerifyCheck & { case: string }>;
  /** Design choices with a price (supports, footprint); never failures. Accepted ones are flagged. */
  costs: Array<VerifyCheck & { case: string }>;
  /**
   * Checks this run could not evaluate: a quick lap's, a declared sheet check past the
   * 2-D budget, or a `sweepCoverage` check — a param that poses one piece against another
   * with no declared sweep, which holds `ok` at `null` until a sweep is declared.
   */
  unevaluated: Array<VerifyCheck & { case: string }>;
  /**
   * The rows of the declared sweeps run in the other views where they move something,
   * each with its `view`; absent when none ran elsewhere. `sweepContacts` reads them.
   */
  sweeps?: SweepRow[];
  /** Check instances the part or its profile declared, across cases (near-miss notices excluded). */
  declared: number;
  /** Of `declared`, how many were actually answered — a skipped or unevaluated check is not. Zero withholds `ok`. */
  evaluated: number;
}

/**
 * Enforce a part's `verify` block across the default config plus every preset
 * (or its declared `cases`).
 *
 * `seed` lets a caller that has already measured the part hand the result in so
 * verify does not recompute it. It is consulted only when the seed was measured
 * with min wall (or this run needs none) and for the same view.
 */
export function verify(
  kernel: GeometryKernel,
  part: PartDefinition,
  opts?: {
    /** Force or override the DFM profile. */
    process?: string | Record<string, unknown>;
    view?: string;
    measureFn?: typeof measure;
    seed?: { params?: ResolvedParams; result: MeasureReport };
    /** The fast lap: evaluate only what the seed already measured. */
    quick?: boolean;
    /** When the declared sweeps must stop (a `Date.now()` reading), for the one case that runs them. */
    deadline?: number;
    /** ms the scan for motions with no sweep (`sweepCoverage`) may take; default 1000. */
    motionBudgetMs?: number;
  },
): VerifyReport;

// --- change tracking ---------------------------------------------------------

/** One root operation behind a sub-part's changed final hash, named by the op graph. */
export interface ChangeOpRef {
  op: string;
  label?: string;
}

/** One connected region of material a mesh boolean diff found added or removed. */
export interface ChangeRegion {
  change: "added" | "removed";
  mm3: number;
  at: [number, number, number];
  size: [number, number, number];
}

export interface SubPartChange {
  name: string;
  verdict: "new" | "deleted" | "moved" | "added" | "removed" | "reshaped";
  /**
   * `verdict: "moved"` only: the sub-part's new bounding-box centre minus its old
   * one, in mm. A rotation about that centre reads as ≈[0, 0, 0] — see `rotated`.
   */
  moved?: [number, number, number];
  /** `verdict: "moved"` only, present (true) when the placement's orientation changed too. */
  rotated?: boolean;
  /** `verdict: "reshaped" | "added" | "removed"`: new volume minus old, in mm³. */
  volumeDeltaMm3?: number;
  /** `verdict: "added" | "removed" | "reshaped"`, when a mesh boolean diff ran. */
  addedMm3?: number;
  removedMm3?: number;
  /** Up to 3 largest added/removed regions from the mesh boolean diff, largest first. */
  regions?: ChangeRegion[];
  /** The named root operations behind the changed hash, when the op graph covers it. */
  changedOps?: ChangeOpRef[];
}

export interface ChangesReport {
  /** True only when every sub-part's final hash matched the previous build's. */
  unchanged?: true;
  subparts: SubPartChange[];
  unchangedSubparts: number;
}

/**
 * Per-worker, best-effort "what changed since the last inspect of this view"
 * tracker behind `inspect`'s `changesKey`. One tracker holds exactly one
 * baseline at a time (per `begin`'s `key`); a new key or a new `view` simply has
 * no baseline yet, which is reported as `{}` from `finish`, not an error.
 *
 * Call order for one round: `begin` → `buildView` → `endBuild(built)` →
 * (optionally `measure` with `{ memo: tracker.memo }`) → `finish`. A failure
 * before `endBuild`/`finish` calls `abort()` instead, which forgets the round
 * without touching the stored baseline.
 */
export interface ChangeTracker {
  /** Hand to `measure`'s `memo` option to reuse facts for unchanged sub-parts. */
  readonly memo: unknown;
  /** Start a round. `key` identifies the baseline; a different key forgets it. */
  begin(key: string, view: string): void;
  /** Capture the just-built view. Call right after `buildView`, before `kernel.cleanup()`. */
  endBuild(built: BuiltSubPart[]): void;
  /** The round failed before `finish`: discard it without touching the baseline. */
  abort(): void;
  /**
   * Diff this build against the stored baseline and roll it forward as the next
   * baseline. Call after `measure()` — `measure` calls `kernel.cleanup()`
   * internally, which is fine: `finish` reads only hash strings, JS-owned mesh
   * arrays, and `measured.subparts[].volume`, never a live solid.
   */
  finish(
    kernel: GeometryKernel,
    view: string,
    built: BuiltSubPart[],
    measured: MeasureReport,
  ): { changes?: ChangesReport; changesSkipped?: string };
}

export function createChangeTracker(opts?: {
  now?: () => number;
  /** Milliseconds the mesh boolean diff may spend across one `finish()` call (default 2000). */
  budgetMs?: number;
  /** Sub-parts whose combined old+new triangle count exceeds this skip the mesh diff (default 300000). */
  maxTriangles?: number;
}): ChangeTracker;

// --- silhouette match scoring -----------------------------------------------

/**
 * A binary silhouette. `data` is 0 or 255, one byte per pixel, row 0 at the TOP.
 * `minX`/`minY` are the projected-plane coordinates of the image's BOTTOM-LEFT
 * corner. A mask with no `mmPerPx` carries no scale (a photo), which is what makes
 * the scale-aware comparison unavailable for it.
 */
export interface SilhouetteMask {
  data: Uint8Array;
  width: number;
  height: number;
  mmPerPx?: number;
  minX?: number;
  minY?: number;
}

/** The six canonical orthographic views a part is rasterized into for matching. */
export const MATCH_VIEWS: string[];

/**
 * Project posed meshes onto one of `MATCH_VIEWS` and scanline-fill the silhouette.
 * `null` when there is nothing to draw or the projection has zero extent.
 */
export function rasterizeMeshMask(
  meshes: Array<Pick<Mesh, "positions" | "indices">>,
  view: string,
  size?: number,
): SilhouetteMask | null;

/**
 * Fill a set of closed 2-D rings (millimetres) into a mask. All rings share one
 * even-odd group, so a ring inside another is a hole. `null` when nothing fills.
 */
export function rasterizeRingsMask(
  rings: Array<Array<[number, number]>>,
  size?: number,
): SilhouetteMask | null;

/**
 * Per-pixel comparison of the two masks: `0` background, `1` overlap, `2` missing
 * (reference only), `3` excess (candidate only).
 */
export interface MatchDelta {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * How close a candidate silhouette is to a reference one. Shape is compared
 * pose-normalized, so `iou` and `boundaryIoU` ignore position and size. `iouScale`
 * appears only for a scale-aware comparison, which also makes `contourDist` a real
 * millimetre distance instead of a percentage of the reference's bbox diagonal.
 */
export interface MatchScores {
  iou: number;
  boundaryIoU: number;
  contourDist: number;
  contourUnit: "mm" | "%bbox-diag";
  iouScale?: number;
  delta: MatchDelta;
}

/**
 * Score one candidate mask against a reference. `null` when either has no
 * foreground at all — unscoreable is not the same as scoring zero.
 *
 * `scaleAware` is the caller's promise that both masks are in millimetres; it takes
 * effect only when both actually carry a finite `mmPerPx`.
 */
export function matchMasks(
  candidate: SilhouetteMask | null | undefined,
  reference: SilhouetteMask | null | undefined,
  opts?: { scaleAware?: boolean },
): MatchScores | null;

/**
 * Score every view's mask against one reference and name the best. Unscoreable
 * views are left out of `views` entirely; `best` is `null` when none scored.
 */
export function matchViews(
  viewMasks: Record<string, SilhouetteMask | null>,
  reference: SilhouetteMask | null | undefined,
  opts?: { scaleAware?: boolean },
): { best: ({ view: string } & MatchScores) | null; views: Record<string, number> };


// --- rendering --------------------------------------------------------------

/** The canonical angle names `renderViews` accepts. */
export const RENDER_VIEWS: string[];

/**
 * Render canonical-angle PNGs of one view with the styled pure-JS renderer —
 * no native module, no browser. Returns the written file paths.
 */
export function renderViews(
  kernel: GeometryKernel,
  part: PartDefinition,
  view?: string,
  opts?: {
    views?: string[];
    out?: string;
    /** [width, height] px. Default: 800×600, or 640 wide at the style's aspect when it has one (thumbnail → 640×480). */
    size?: [number, number];
    edges?: boolean;
    params?: ResolvedParams;
    /** Frame suffix in the written filename (`<part>-<view>-<angle>-<tag>.png`). */
    tag?: string;
    /**
     * Per-sub-part opacity, keyed by sub-part name (an animation `evaluate()`
     * result). `0` omits the sub-part entirely; `0 < v < 1` fades it toward the
     * background. Absent keys render solid.
     */
    opacity?: Record<string, number>;
    style?: "cad" | "thumbnail";
    /** Samples per pixel per axis (default 2). */
    supersample?: number;
  },
): Promise<string[]>;

/** The built-in capture looks: "cad" (agent renders) and "thumbnail" (product shot). */
export const RENDER_STYLES: Readonly<Record<"cad" | "thumbnail", unknown>>;

/**
 * Render canonical-angle PNGs of one view in memory with the styled pure-JS
 * renderer — the same looks as the viewer's offscreen captures.
 */
export function renderViewImages(
  kernel: GeometryKernel,
  part: PartDefinition,
  view?: string,
  opts?: {
    views?: string[];
    /** [width, height] px. Default: 800×600, or 640 wide at the style's aspect when it has one (thumbnail → 640×480). */
    size?: [number, number];
    edges?: boolean;
    params?: ResolvedParams;
    opacity?: Record<string, number>;
    style?: "cad" | "thumbnail";
    /** Samples per pixel per axis (default 2). */
    supersample?: number;
  },
): Promise<{ angle: string; png: Uint8Array }[]>;

// --- sketch-annotation rays --------------------------------------------------
export interface AnnotationRay { origin: [number, number, number]; dir: [number, number, number] }
export interface RayPlaneHit { point: [number, number, number]; t: number }
export type PlaneSpec =
  | { point: [number, number, number]; normal: [number, number, number] }
  | "xy" | "yz" | "zx";
/** Rebuild the pick ray for a screen point of an ANNOTATION_VERSION 3 payload. */
export function annotationRay(
  payload: { camera: unknown; viewport: { aspect: number } },
  screen: [number, number] | { screen: [number, number] },
  opts?: { frame?: "parts" | "world" },
): AnnotationRay;
/** Intersect a ray with a plane; null on parallel / behind-origin misses. */
export function rayPlane(ray: AnnotationRay, plane: PlaneSpec): RayPlaneHit | null;

/** The view `mount()` opens on (see the main entry's declaration). */
export function resolveDefaultView(part: PartDefinition): string | null;
