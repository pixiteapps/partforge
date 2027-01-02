// partforge — the app entry (DOM).
//
// This entry pulls in the three.js viewer and the control panel, so it must NOT
// be imported from a part's build functions; those run in a Web Worker and take
// their geometry helpers from "partforge/geometry".

import type { BackendName } from "./kernel.js";
import type { MorphTarget } from "./morph.js";
import type { AlignedPhoto, AlignPhotoRequest, SavedPhoto, SavedPhotoRequest } from "./oracle.js";
import type { CameraCue, CameraOrbit, CanonicalView, ParamValue, PartDefinition, ViewStyleId } from "./part.js";

export * from "./kernel.js";
export * from "./part.js";

/** Which pane a narrow layout shows. `null` hands selection back to partforge. */
export type HostPane = "stage" | "rail" | null;

/**
 * Where a HOST wants the controls rail: docked into a bottom sheet the host
 * draws over the frame (`inset` = the sheet's full height, so the stage clears
 * it; `railHeight` = the bottom slice of that region the rail renders into,
 * under the host's own chrome strip), or floated as a right-edge drawer over a
 * full-width stage. `null` hands the layout back to partforge.
 */
export type HostRailLayout =
  | { mode: "dock"; inset: number; railHeight?: number }
  | { mode: "overlay" }
  | null;

/** An export file format. STEP is routed to OCCT automatically; `"bundle"` is the cut & print kit (a ZIP). */
export type ExportFormat = "stl" | "step" | "3mf" | "bundle";

/** One entry of `runtime.listExportFormats()` / `EXPORT_FORMATS`. `needsSheet` marks a format that needs a sheet part checked. */
export interface ExportFormatInfo {
  id: ExportFormat;
  label: string;
  ext: string;
  mime: string;
  needsSheet: boolean;
}

/** A sheet part's stock, as `listExportableParts()` reports it. `group` is the kit's stock-group key, e.g. `"birch plywood|3.00"`. */
export interface ExportableSheetInfo {
  process: string;
  material: string;
  thickness: number;
  group: string;
}

/**
 * The cut & print kit's download options — `exportParts({ format: "bundle", options })`.
 * Every key is optional; `validateKitOptions` fills the defaults and throws an error
 * starting `"cut kit options:"` for anything it cannot honour.
 */
export interface KitOptions {
  /** `"own-laser"` (default): SVG, laid out on sheets. `"service"`: DXF, one cut-only file per piece. `"cnc-router"`: DXF, one layered file per routed piece; kerf must be 0. */
  destination?: "own-laser" | "service" | "cnc-router";
  /** Derived from `destination`; when given it must match. */
  cutFormat?: "svg" | "dxf";
  /** mm, 0–0.5: the cut lines move out by half of it. Default 0 (nominal geometry). */
  kerf?: number;
  colors?: "lightburn";
  /** Sheet size in mm per stock group; `"*"` is an explicit default. `null` (default) is 300 × 300 mm for every group. */
  stock?: Array<{ group: string; size: [number, number] }> | null;
  /** mm, 0–50. Default 5. */
  margin?: number;
  /** mm, 1–50. Default 3. */
  spacing?: number;
  printFormat?: "stl" | "3mf";
  /** Whole number, 1–20. Default 1. */
  sets?: number;
  /** Which way a two-sided board is turned over between sides — the axis far-side layers are mirrored about. Default `"left-right"`. */
  flip?: "left-right" | "end-over-end";
  /** Two-sided pieces: one layered file per piece (`"one-file"`, default), or a near file plus a `-far` file (`"two-files"`). */
  twoSided?: "one-file" | "two-files";
}

/** The kit's sections: `3d` (model files), `laser` and `cnc-router` (cut drawings). */
export type KitSectionId = "3d" | "laser" | "cnc-router";

/** One option of a kit section, as `describeKit()` reports it: its allowed `values` or numeric `range` (mm), and its default. `stock` has neither. */
export interface KitOptionSpec {
  values?: string[];
  range?: [number, number];
  default: unknown;
}

/** One part row of a kit section. `sheet` is omitted when the part's stock cannot be evaluated at the live params. */
export interface KitPartRow {
  name: string;
  label: string;
  /** Whether the section offers this part ticked. In `3d`, sheet parts are `false`. */
  default: boolean;
  sheet?: ExportableSheetInfo;
}

/** One section of `describeKit()`. A cut section's `options.stock.groups` lists its stock groups. */
export interface KitSectionInfo {
  id: KitSectionId;
  label: string;
  parts: KitPartRow[];
  options: Record<string, KitOptionSpec> & { stock?: KitOptionSpec & { groups?: Array<{ group: string; label: string }> } };
}

/** What `runtime.describeKit()` returns: the kit's sections at the live params, and the `sets` range. */
export interface KitDescription {
  sets: { range: [number, number]; default: number };
  sections: KitSectionInfo[];
}

/**
 * One note a STEP file's writer reports about one sub-part. `"tessellated"`: a
 * subdivision (`k.subdiv`) sub-part could not be written as an exact solid, so it was
 * written as its mesh. `"tolerance"`: it was written exactly, but its surface misses
 * the STEP tolerance (more than 0.05 mm from the true surface, or more than 1° of
 * tangent break across a patch edge that is not a crease). `message` names the
 * sub-part and gives the numbers and the remedy; show it as is.
 */
export interface ExportNote {
  part: string;
  kind: "tessellated" | "tolerance";
  message: string;
}

/** What `exportParts()` and `exportKit()` resolve: the writer's notes, `[]` when it has none. */
export interface ExportResult {
  notes: ExportNote[];
}

/** What `exportKit()` is asked for: per section the parts and options, and how many sets. A section left out is not built. */
export interface KitRequest {
  sections: Partial<Record<KitSectionId, { parts: string[]; options?: Record<string, unknown> }>>;
  /** Whole number, 1–20: how many of each cut piece. Default 1. */
  sets?: number;
  quality?: "preview" | "print";
  onProgress?: (phase: string) => void;
}

/** What each kit entry holds. */
export type KitEntryKind = "model-stl" | "model-3mf" | "model-step" | "drawing-svg" | "drawing-dxf" | "text" | "table";

/** One file of a kit. `path` is `print/…`, `laser/…`, `cnc/…`, `README.txt` or `parts.csv`. */
export interface KitEntry {
  path: string;
  kind: KitEntryKind;
  data: Uint8Array;
}

/** What `mount({ onKit })` receives: the kit's files, and the forge's file-name base (the zip is `<name>-kit.zip`). */
export interface KitPayload {
  entries: KitEntry[];
  name: string;
}

/**
 * A semantic click result: which sub-part was hit, where (in the sub-part's own
 * local frame, quantized to 0.01 mm), the snapped surface normal, and only the
 * params that sub-part actually reads.
 */
export interface Selection {
  subPart: string;
  point: [number, number, number];
  normal: [number, number, number];
  params: Record<string, ParamValue>;
  /** Present when the hit surface carries a `Solid.label()` name. */
  feature?: { label: string };
  /**
   * Present when the click landed on a cutaway's cut face. The point is inside
   * the material rather than on a surface the part was built with, and the
   * normal faces the half the section removed.
   */
  onCutPlane?: true;
}

export interface PickEvent {
  selection: Selection;
  /** The feature label, the sub-part's label, or the sub-part name. */
  label: string;
  /** The selection formatted for an LLM prompt. */
  prompt: string;
  /** The selection formatted as a compact token. */
  token: string;
  /** Where the pick's marker sits on the canvas, in CSS px from its top-left. */
  anchor: { x: number; y: number };
}

/** Fired once per completed build. NOT fired for a pose-only edit. */
export type BuildEvent =
  | { status: "success"; ms?: number }
  | { status: "error"; error: string };

/** The bytes of a finished export, when the host supplies its own download sink. */
export interface DownloadPayload {
  data: ArrayBuffer | Uint8Array;
  filename: string;
  mime: string;
}

/**
 * Element references. Every entry falls back to the legacy global-ID lookup
 * (`#app`, `#controls`, `#panel`, `#part`, `#download*`, `#status`/`#busy`/
 * `#phase`, `#reframe`/`#theme`/`#cutaway`/`#rail-toggle`), resolved
 * exactly once at mount.
 */
export interface MountElements {
  /** The viewer canvas host (`#app`). */
  viewer?: HTMLElement | null;
  /** The control panel host (`#controls`). */
  controls?: HTMLElement | null;
  /** The full-height controls rail (`#panel`). */
  rail?: HTMLElement | null;
  /**
   * The positioned `.pf-shell` ancestor. Only needed when the rail is not a
   * direct child of it — the resize seam is positioned against
   * `rail.parentElement` otherwise.
   */
  shell?: HTMLElement | null;
  status?: {
    status?: HTMLElement | null;
    busy?: HTMLElement | null;
    phase?: HTMLElement | null;
  };
  /** The view-tab bar (`#part`); leave the element empty, `mount` fills it. */
  tabs?: HTMLElement | null;
  exports?: {
    stl?: HTMLElement | null;
    step?: HTMLElement | null;
    threeMf?: HTMLElement | null;
  };
  chrome?: {
    reframe?: HTMLElement | null;
    theme?: HTMLElement | null;
    cutaway?: HTMLElement | null;
    measure?: HTMLElement | null;
    annotate?: HTMLElement | null;
    /**
     * @deprecated Posing has no toggle: it is always on in the normal click mode. A
     * `#pose` element passed here (or found by id) is hidden while mounted.
     */
    pose?: HTMLElement | null;
    railToggle?: HTMLElement | null;
  };
}

/** Which control family a dropped file belongs to. */
export type AssetKind = "image" | "vector" | "font";

/** One selectable face in a `FontCatalog` family. */
export interface FontVariant {
  variant: string;
  label: string;
  /** What the picker writes into `params`. */
  url: string;
  bytes?: number;
}

export interface FontFamily {
  id: string;
  family: string;
  category?: string;
  variants: FontVariant[];
  /** A name-only subset used to draw the list row. */
  menuUrl?: string;
}

/** Backs `type: "font"` controls. Supplied by the host; partforge ships none. */
export interface FontCatalog {
  search: (query: string, opts: { limit?: number }) => Promise<FontFamily[]>;
  /** Reverse lookup, so a hashed-filename URL can still be named in the UI. */
  describe?: (source: string) => { family: string; variant: string } | null;
}

export interface ImageAsset {
  id: string;
  label: string;
  /** What the picker writes into `params`. */
  url: string;
  width?: number;
  height?: number;
  thumbUrl?: string;
}

/** Backs `type: "image"` controls. Supplied by the host; partforge ships none. */
export interface ImageCatalog {
  search: (query: string, opts: { limit?: number }) => Promise<ImageAsset[]>;
  describe?: (source: string) => { label: string; width: number; height: number } | null;
}

export interface MountOptions {
  /**
   * Spawns a geometry worker. Called once per backend with `name` as the
   * Worker's `name` option. The `new Worker(new URL(...))` call must stay
   * inline in the app module or Vite will not bundle the worker.
   */
  createWorker: (name: BackendName) => Worker;
  elements?: MountElements;
  onBuild?: (event: BuildEvent) => void;
  /**
   * Programmatic click-to-select. Supplying this arms the picker permanently
   * and takes precedence over the `?pick` and `?pickserver` URL modes.
   */
  onPick?: (event: PickEvent) => void;
  /** Opt in to the selection popover (requires `onPick`): a pick opens a popover at the spot with the sub-part's appearance controls, and with `slot: true` an empty region the host floats its own UI over (`runtime.selection`). */
  selectionPopover?: {
    slot: boolean;
    /** Show up to three sliders for the clicked face's parameters in the popover; `false` turns the controls region off. Default on. */
    controls?: boolean;
  };
  /**
   * Bound, in MB, on the geometry worker's solid cache — the built solids it keeps so
   * an edit rebuilds only what changed. Unbounded by default. Past the bound the least
   * recently built sub-parts' solids are freed and those sub-parts rebuild cold on the
   * next edit. Pass a small bound on phones: a very large view's cache can hold
   * gigabytes, more than a mobile browser tab is allowed.
   */
  cacheBudgetMB?: number;
  /**
   * Show a view filling in as its sub-parts finish, instead of all at once when the
   * last one does — the difference on a forge of dozens of heavy pieces is the whole
   * build time. Off by default. When on, the geometry worker also posts
   * `{ type: "meshes-partial", meshes }` batches during a build and the final
   * `{ type: "meshes" }` carries only the sub-parts no batch did: a host that reads
   * worker replies itself must add the batches up.
   */
  progressiveBuild?: boolean;
  /** Receive exported bytes instead of partforge's own DOM download. */
  onDownload?: (file: DownloadPayload) => void;
  /**
   * Receive the download kit's files instead of partforge saving them. Without it, a kit
   * holding one model file and nothing else but the README and parts list is saved as that
   * bare model file, README and parts list left out (through `onDownload` if given); any
   * other kit, one with a cut drawing or more than one model, is saved as `<name>-kit.zip`. The sink is called synchronously and must not return a promise the
   * export should wait for: a host that needs to do async work takes the entries and
   * returns.
   */
  onKit?: (kit: KitPayload) => void;
  /** The active view (tab) name — emitted once on mount, then on every change. */
  onViewChange?: (view: string) => void;
  /**
   * Receive user annotations (freehand ink over the frozen view). Supplying
   * this reveals the `#annotate` viewbar button; omitting it hides the button
   * entirely.
   */
  onAnnotationSend?: (payload: AnnotationPayload) => void;
  /**
   * Who owns annotation mode's Send affordance. `"viewbar"` (the default) puts
   * Send beside Undo/Clear in the actions row. `"host"` drops it and leaves
   * Undo/Clear: the host draws its own send control — e.g. a composer pairing
   * the sketch with a typed message — and calls `runtime.annotate.send()`.
   */
  annotateSend?: "viewbar" | "host";
  /**
   * A previous mount's `runtime.getViewerState()`, handed back so this mount
   * resumes the camera, projection, cutaway and each tab's picked look
   * (`viewStyles`) where that one left them (the looks outrank what is
   * stored). For a
   * host that applies edits by REMOUNTING: the part changed, the user's view of
   * it should not.
   *
   * Omit on a first mount — the viewer then restores its own persisted camera,
   * in perspective (the projection is automatic, so it is not persisted).
   * Restore is best-effort per field: a pose this part cannot support is
   * dropped, never fatal.
   */
  viewerState?: ViewerState | null;
  /**
   * Open with one look over every tab, as `runtime.viewStyle.force` does. Never
   * carried in `viewerState`: pass it again on a remount.
   */
  forceStyle?: ViewStyleId;
  /**
   * A cached preview GLB (from `partforge/gltf`'s `encodePreviewGlb`, or a previous
   * runtime's `exportPreview()`) drawn before the worker is ready and replaced in
   * place, sub-part by sub-part, by the first live build — the camera is kept.
   * Only a file for the view the viewer opens on is drawn, and only meshes named
   * for that view's sub-parts; a file for another view, or one that will not
   * decode, is logged once and ignored. A file written without a view (no `view`
   * given to `encodePreviewGlb`) is drawn on sub-part name match alone, for any view.
   * Carries no edge lines.
   */
  preview?: Uint8Array | ArrayBuffer | null;
  /**
   * A previous mount's `runtime.getPanelState()`: the transient state of the
   * part's custom controls (a selected tile), keyed by param. Same remount
   * story as `viewerState`; omit on a first mount. Never persisted by partforge.
   */
  panelState?: PanelState | null;
  /**
   * The part's own source tree as text, for custom controls' `host.file(path)`.
   * Omit and `host.file` answers null.
   */
  files?: Record<string, string>;
  /**
   * A provider backing every `type: "font"` control in the part. partforge
   * ships none — without one, a font control renders as a plain URL field.
   */
  fontCatalog?: FontCatalog;
  /**
   * A provider backing every `type: "image"` control in the part. Without one,
   * an image control degrades to a plain URL field.
   */
  imageCatalog?: ImageCatalog;
  /**
   * The upload hook for the drop target shared by the `"image"`, `"vector"`
   * and `"font"` controls. Called with the CONVERTED artifact — a PNG, a
   * partforge-vector document serialized as JSON, or the original file for a
   * font — never the user's raw drop, and must resolve to a non-empty source
   * string (an `https:` URL, or a host-defined `pfc-asset:` token) which is
   * written into the param. Anything else, or a rejection, is reported through
   * the control's own error line and never written. Omit it and the converted
   * artifact lands in the param directly — the path a host that cannot fetch
   * URLs needs, not a degraded fallback.
   */
  onAssetUpload?: (blob: Blob, info: { kind: AssetKind; filename: string }) => Promise<string>;
  /** @deprecated alias for `elements.viewer`. */
  container?: HTMLElement | null;
  /** @deprecated alias for `elements.controls`. */
  controls?: HTMLElement | null;
}

/**
 * 0.221.0: one canonical-angle capture (`captureViews`, `renderViews`). The two
 * cutaway fields say what the user's cutaway did to THIS image, so a host can
 * tell its agent what it is looking at.
 */
export interface CanonicalCapture {
  view: string;
  dataUrl: string;
  /** The user's cutaway is drawn in this image: the capture asked for it (`cutaway: true`) and one is on. */
  cutaway: boolean;
  /**
   * The kept cutaway leaves none of the part: every vertex is on the side it
   * cuts away, so the image shows no part. Only ever true with `cutaway`.
   */
  cutawayHidesPart: boolean;
}

/** 0.221.0: what a canonical capture does with the user's cutaway. */
export interface CanonicalCaptureOptions {
  /**
   * `false` (the default) draws the whole part, with no clipping and no section
   * caps, whatever cutaway the user has on. `true` keeps the user's cutaway as
   * the live view shows it. Either way the live view is untouched. Whether a
   * cutaway is on at all is `getViewerState().cutaway?.enabled`.
   */
  cutaway?: boolean;
}

/** A cut plane, as `ViewerState` carries it across a remount. */
export interface CutawayState {
  /** Whether the cutaway was on. `false` means there is nothing to restore. */
  enabled: boolean;
  /** Which half the plane keeps. */
  flipped: boolean;
  /**
   * The plane's world pose: `position` as `[x, y, z]`, `quaternion` as
   * `[x, y, z, w]`. `null` while disabled. The plane's on-screen SIZE is
   * deliberately absent — it follows the part's bounds, and the part is what
   * changed, so a restore re-derives it from the geometry it lands on. Since
   * 0.221.0 a restore whose plane would cut away the whole of the new part
   * slides it along its normal to the part's centre (direction and flip kept).
   */
  pose: { position: [number, number, number]; quaternion: [number, number, number, number] } | null;
}

/**
 * Everything about the current view that a remount would otherwise lose. Plain
 * JSON: it outlives the mount that produced it, so nothing in it points into a
 * disposed scene, and a host may store or post it rather than only handing it
 * straight back. Read it with `runtime.getViewerState()`; hand it back as
 * `MountOptions.viewerState`.
 */
export interface ViewerState {
  /** The open tab. The next mount opens on it, or on its own first tab when the part has none by that name. Absent for a part with no views. */
  view?: string;
  /** The open selection popover, reopened by the next mount if the sub-part is still in the view. */
  selection?: { subPart: string | null; point: [number, number, number]; page: "spot" | "appearance" };
  /** Pose mode's pins, as `"<handle>:<at>"` ids; present only while one is set. */
  pose?: { pins: string[] };
  /** The live camera pose, or `null` when the viewer could not report one. */
  camera: { pos: [number, number, number]; target: [number, number, number] } | null;
  /**
   * The live projection. It is AUTOMATIC — orthographic only on a view cube
   * face view (Fusion 360's "Perspective with Ortho Faces"), left by the first
   * rotation — so `"orthographic"` is restored only when `camera` is itself a
   * face view (looking straight down a world axis); carried with any other
   * camera, or none, the remount comes back in perspective.
   */
  projection: "perspective" | "orthographic";
  cutaway: CutawayState | null;
  /**
   * The looks the person picked in the View style popover, by view key, one whose look
   * has not loaded yet included. `"realistic"` is a realistic look with no scene named. Holds picks only: never a
   * look that came from the part, a host call or a forced style. On the way in, a state WITH it
   * decides every tab's look and its `renderMode` and `environment` are ignored; a state without
   * it (an older partforge, or a host's own remembered style) has those two read as a pick on the
   * main tab. Picks for views the part no longer has are dropped. Absent from a preview's state.
   */
  viewStyles?: Record<string, ViewStyleId | "realistic">;
  /** What is on screen; ignored on the way in when `viewStyles` is present. Always reported by `getViewerState()` — the mode being headed for, so a realistic switch still loading reads `"realistic"` and a cel switch still compiling reads `"cel"` (a failed one settles to the mode it left). Optional on the way back in (a state saved by an older partforge has none). */
  renderMode?: RenderMode;
  /** The current tab's realistic environment id; ignored on the way in when `viewStyles` is present. Present only when something NAMED it (a pick, the tab's look, `environment.set`) — a merely seeded default is left out so the part's own `meta.environment` still applies on remount. An unknown id falls back to `"studio"`. */
  environment?: string;
  /** The display unit, present only when it is not `"mm"`. On the way back in, a viewer state decides the unit alone: a missing or invalid value reads `"mm"` and the stored preference is not consulted (it applies only when mount is given no `viewerState`). */
  units?: "mm" | "in";
}

/** The viewer's appearance: the drafting view, physical materials under an environment, or the cel-shaded look. */
export type RenderMode = "cad" | "realistic" | "cel";

/** What `renderMode.onChange` listeners receive. `busy` while realistic's assets load or cel's shaders compile; `error` when they failed. */
export interface RenderModeEvent {
  mode: RenderMode;
  busy: boolean;
  error: string | null;
}

/** Custom controls' transient state, keyed by the param each control owns. Plain JSON. */
export type PanelState = Record<string, Record<string, unknown>>;

export interface PanelError {
  /** The param the failing control owns. */
  key: string;
  label: string;
  phase: "create" | "update" | "event" | "dispose" | "state";
  message: string;
}

/** What a `type: "custom"` control's `widget(host)` receives. */
export interface CustomControlHost {
  /** The slot to draw into, inside the rail. */
  el: HTMLElement;
  doc: Document;
  /** The param this control owns. */
  key: string;
  /** A structured clone of the current value of `key` (default: the owned key). */
  get(key?: string): unknown;
  /**
   * Replace a value. Refused (throws TypeError) for a key the control does not
   * own or a value outside the contract (owned key: a JSON value; `keys`: a
   * scalar). Stores a clone, schedules a rebuild, and commits unless
   * `commit: false` — then call `commit()` when the gesture ends.
   */
  set(value: unknown, opts?: { key?: string; commit?: boolean }): void;
  commit(keys?: string[]): void;
  /** The latest `derive()` output. */
  derived: Record<string, unknown>;
  /** Transient JSON state that survives a remount; never a param. */
  state: Record<string, unknown>;
  setState(patch: Record<string, unknown>): void;
  /** Mount built-in controls bound at `path` inside the owned value. Returns a disposer. */
  controls(container: HTMLElement, controls: import("./part.js").PanelEntry[], opts?: { path?: string }): () => void;
  /** Element builder; SVG tags get the SVG namespace, `on*` attrs become listeners. */
  h(tag: string, attrs?: Record<string, unknown>, ...children: unknown[]): Element;
  /** Parse an SVG string to its root element, or null. */
  svg(text: string): SVGSVGElement | null;
  /** Render a partforge-vector document to an inline `<svg>`, or null. */
  svgFromVector(doc: unknown): SVGSVGElement | null;
  /** Text of one of the part's own files, by path or `pfc-tree://` token, or null. */
  file(pathOrToken: string): string | null;
  readonly disabled: boolean;
  /** The display unit lengths are shown in (`"mm"` without a units state). Params stay millimetres. */
  readonly units: "mm" | "in";
  /** Hear a display unit switch. Returns an unsubscribe; released when the control is disposed. */
  onUnitsChange(cb: (units: "mm" | "in") => void): () => void;
}

export interface CustomControlInstance {
  update?(ctx: { reason: "sync" | "derived" | "restore"; disabled: boolean }): void;
  dispose?(): void;
}

export interface ExportPartsOptions {
  /** Sub-part names, as `listExportableParts()` reports them. */
  parts: string[];
  format: ExportFormat;
  /** Mesh quality for STL/3MF (and a kit's printed parts). Defaults to `"print"`. */
  quality?: "preview" | "print";
  onProgress?: (phase: string) => void;
  /** The cut & print kit's download options (`format: "bundle"`; the other formats ignore them). */
  options?: KitOptions;
}

export interface CaptureCurrentOptions {
  /** Long-edge resolution in px, clamped into `[256, maxTextureSize]`. */
  size?: number;
  /** Keep the floor grid so the capture matches the on-screen look. */
  hideGrid?: boolean;
  /** JPEG quality, 0..1. */
  quality?: number;
  /**
   * Centre the visible geometry: render the largest centred sub-window of the
   * current framing that still holds every visible vertex (equal margins, full
   * `size` resolution). When the geometry runs past a frame edge — the user
   * zoomed in on purpose — or while a measurement is on screen, the framing is
   * kept as-is.
   * Default false.
   */
  recenter?: boolean;
  /**
   * The look to capture in. Omitted: whatever the live view shows. `"cad"`
   * always renders CAD. `"realistic"` from a CAD view renders realistic only
   * once the current environment's assets have loaded (this call is
   * synchronous and cannot wait); before that it falls back to the live look —
   * `renderViews` is the async path that guarantees realistic.
   */
  renderMode?: RenderMode;
  /**
   * 0.221.0: `false` draws the whole part where the user has a cutaway on.
   * Default true: the capture is the user's view, so it keeps their cutaway
   * (and is empty where their plane hides the whole part).
   */
  cutaway?: boolean;
}

/**
 * 0.204.0: `renderCurrent`'s options — `captureCurrent`'s look and framing
 * options, an exact output size, and whether hidden sub-parts are drawn. No
 * `quality`: nothing is encoded.
 */
export interface RenderCurrentOptions {
  /** Long-edge resolution in px when `width`/`height` are not both given, as `captureCurrent`'s `size`. */
  size?: number;
  /** As `captureCurrent`'s `hideGrid`. Default true. */
  hideGrid?: boolean;
  /** As `captureCurrent`'s `recenter`. Default false. */
  recenter?: boolean;
  /** As `captureCurrent`'s `renderMode`. */
  renderMode?: RenderMode;
  /**
   * Output width in px. With `height`, the canvas is exactly `width` × `height`:
   * the live framing is cropped to cover that aspect. A size past the GPU's
   * largest texture is scaled down, keeping the aspect.
   */
  width?: number;
  /** Output height in px; see `width`. */
  height?: number;
  /** Draw sub-parts the user hid or faded in the appearance controls. Default false. */
  includeHidden?: boolean;
  /** As `captureCurrent`'s `cutaway` (0.221.0). Default true. */
  cutaway?: boolean;
}

/** 0.204.0: the host's click-to-select switch (`runtime.picking`). */
export interface PickingRuntime {
  /** True while a click picks. Defaults to true with `onPick`; always false without it (a stand-in). */
  isEnabled(): boolean;
  /**
   * `false` switches picking off: a click neither picks, opens the selection
   * popover, nor (on the background) closes an open one, and the hover label
   * drops its "Click to edit" hint while still naming what is under the
   * pointer. It closes nothing already open. Not carried in
   * `getViewerState()`: a remount comes up on, so re-send it after each one.
   */
  setEnabled(on: boolean): void;
}

export interface CaptureViewOptions {
  /** Render width in px (the long edge). The style's aspect sets the height: `"thumbnail"` is 4:3 (640 → 640×480), `"cad"` is square. Default 640. */
  size?: number;
  /** JPEG quality, 0..1. Default 0.8. */
  quality?: number;
  /** Canonical angle to render from. Default `"iso"`. */
  angle?: CanonicalView | string;
  /** Capture style. `"thumbnail"` (the default) is the light product shot with a contact shadow; `"cad"` is the agent-facing CAD look. */
  style?: "cad" | "thumbnail";
}

/**
 * Measurement mode runtime controls. Hover shows a snap marker only; a first
 * click reads a labeled feature (or sets a start point), and a second click
 * measures the distance from it as one line: the gap between parallel
 * surfaces, the one axis the points differ along, or the straight-line
 * distance (its X/Y/Z parts are listed in the chrome, drawn on hover or kept on
 * click). Later clicks move the far end, a click on a marked point removes it,
 * and a click on the background clears. Dimensioned captures come straight from
 * `captureCurrent()` while the mode is enabled — in-scene dims render into
 * the frame natively (canonical-view captures and thumbnails never include
 * them).
 */
/**
 * Posing's runtime-controls API: drag a part's declared `handles` on screen — a limb's
 * goal and angles handles, and generic handles on any point (`on` a point source or a
 * `point` function, dragged as `"point"`, `"axis"`, `"plane"` or `"rotary"`: a gear, a
 * drawer, a box corner). Posing is always on in the normal click mode: a handle shows
 * while the pointer is over a sub-part its `showOn` names, within 32 CSS px of its point,
 * or (a limb's) near the limb's bones. It stands down while measure, sketch, cutaway or a
 * cached preview is on. One drag is one `onParamsCommit`; a shape drag on a cheap part
 * rebuilds as it goes, but `onBuild` fires once, at release. See docs/AUTHORING-PARTS.md,
 * "Handles".
 */
export interface PoseRuntime {
  /** The host's switch — on by default. Always false for a part with no `handles`, which has no posing to switch. */
  isEnabled(): boolean;
  /** `false` switches posing off (handles hidden, presses orbit and pick as usual). */
  setEnabled(on: boolean): void;
  /** Handles can be hovered and dragged right now: enabled, and no measure, sketch, cutaway or cached preview on. */
  isLive(): boolean;
  /** Pinned points badged in this view (a click on a handle's dot toggles one); a pin on a handle the view hides is kept but not counted. */
  pinCount(): number;
  releasePins(): void;
  /** Each shown handle's grab point on the canvas, CSS px from its top-left (drawn or not); empty while posing is not live. */
  handlePoints(): { handleId: string; at: string; x: number; y: number }[];
}

export interface MeasureRuntime {
  isEnabled(): boolean;
  setEnabled(on: boolean): void;
  /** Removes every measurement on screen (the chrome's Clear button). */
  clearPins(): void;
  /**
   * The number of user measurements on screen: 0, 1 (a first click — a
   * reading, or the start point of a distance) or 2 (a distance). Readings
   * clear when a clicked sub-part's geometry is regenerated or hidden, when the
   * view changes, or when the mode is turned off. A pose-only change (an
   * animation, a place-only param) keeps them and moves them with the part.
   */
  pinCount(): number;
}

/** One freehand stroke: points normalized 0..1 in viewport space; width as a
 *  fraction of the viewport's short edge. */
export interface AnnotationStroke {
  points: [number, number][];
  width: number;
}

/** A raycast sample grounding a stroke in the model. `t` anchors sit at the
 *  stroke's start/mid/end by arc length; `kind: "centroid"` anchors sit at the
 *  enclosed-region centroid of a closed stroke. `hit` is null when the sample
 *  ray missed all geometry — a deliberate signal, not an error. */
export interface AnnotationAnchor {
  stroke: number;
  t?: number;
  kind?: "centroid";
  screen: [number, number];
  hit: { subPart: string; pointLocal: [number, number, number] } | null;
}

/** A camera pose. `world` replays exactly against the annotated build; `parts`
 *  is the same pose in the shared CAD frame (survives per-view recentring when
 *  the model is rebuilt), or null when no meshes were live. */
export interface AnnotationCamera {
  world: { pos: number[]; target: number[]; up: number[]; fov: number };
  parts: { pos: number[]; target: number[]; up: number[]; fov: number } | null;
}

/** What onAnnotationSend receives. The drawing and the 3D render are separate
 *  images over the same framing, so a host can composite them now and
 *  re-render the model from the same camera against later updates. */
export interface AnnotationPayload {
  version: 1;
  strokes: AnnotationStroke[];
  anchors: AnnotationAnchor[];
  /** Two base64 data URLs. On a large hi-DPI stage the drawing PNG alone can
   *  run several MB of base64 — hosts should not assume this payload is small. */
  images: { drawing: string; model: string };
  camera: AnnotationCamera;
  viewport: { width: number; height: number; dpr: number };
  context: { view: string; params: Record<string, unknown> };
}

export interface AnnotateRuntime {
  isEnabled(): boolean;
  setEnabled(on: boolean): void;
  /** Drop the most recent stroke. */
  undo(): void;
  clear(): void;
  strokeCount(): number;
  /**
   * Assemble the payload and hand it to `onAnnotationSend`, then exit the mode
   * and discard the ink. Returns false — delivering nothing and keeping the ink
   * — when the mode is off, the canvas is empty, or the render failed.
   */
  send(): boolean;
  /** Every stroke, undo and clear. Returns an unsubscribe. */
  onInkChange(cb: () => void): () => void;
  onModeChange(cb: () => void): () => void;
}

/**
 * Where the selection popover's host slot is, or why it has none. `rect` is in
 * CSS px from the top-left of the border box of the stage element
 * (`elements.viewer`), not the canvas. On a stage too short for the requested
 * height the slot is given less, and `rect.height` is what it was given.
 */
export type SelectionSlotReport =
  | { state: "open"; rect: { x: number; y: number; width: number; height: number } }
  | { state: "collapsed" }
  | { state: "closed" };

/**
 * The selection popover's host-facing controls (`runtime.selection`). A carried
 * selection (`viewerState.selection`) has reopened, or not, by the time
 * `runtime.ready` resolves — check `isOpen()` after `ready`, not right after
 * `mount()`. (A failed first build tries again on the first successful one.)
 */
export interface SelectionRuntime {
  /**
   * The height (CSS px, integer, 44–2000) the host's slot content needs. A stage
   * too short for it applies less (never below 44); the request is kept, so a
   * roomier stage restores it.
   */
  setSlotHeight(px: number): void;
  /** Where the slot is, relative to the stage element's border box; fires on every change. Never fires for `slot: false`. */
  onSlotChange(cb: (report: SelectionSlotReport) => void): () => void;
  /**
   * Why partforge closed it. A host's own `close()` does not fire this.
   * `"gone"` also fires when anything releases the pick marker
   * (`runtime.pickMarker.release()` included). Any close releases every held
   * marker, including one the host held itself. `"clear"` is a click on the
   * background, past the part: the user is putting the selection away, so drop
   * whatever you held for it. `"dismiss"` (✕, Escape, an outside click) leaves
   * that to you.
   */
  onClose(cb: (event: { reason: "dismiss" | "hide" | "gone" | "clear" }) => void): () => void;
  /**
   * Fires when "More in the panel" is pressed while only the host can show the rail:
   * it holds the pane lease (`runtime.setHostPane`) or docks the rail
   * (`runtime.setRailLayout({ mode: "dock" })`). `keys` are the parameter keys the
   * popover was showing, so the host can show its own panel. A collapsed rail or an
   * overlay drawer partforge opens itself, and this does not fire.
   */
  onReveal(cb: (event: { keys: string[] }) => void): () => void;
  close(): void;
  isOpen(): boolean;
}

/**
 * The yellow marker a pick flashes, as a thing with a lifetime — for a host
 * that hangs its own UI (a chat bubble, a callout) off the dot. A marker fades
 * on its own about a second after the pick, so `hold()` belongs in the `onPick`
 * handler, not behind a later user action.
 */
export interface PickMarkerRuntime {
  /** Keep the newest marker on screen; false when there is none. Earlier held markers stay held. */
  hold(): boolean;
  /** Clear every held marker. */
  release(): void;
  /**
   * Where the newest held marker is, as the camera moves; null when nothing is
   * held. Fires immediately with the current state. Returns an unsubscribe.
   */
  onAnchorChange(cb: (anchor: { x: number; y: number; visible: boolean } | null) => void): () => void;
}

/** Where playback is: idle, swinging the camera to an intro cue, playing, or paused. */
export type AnimationStatus = "idle" | "intro" | "playing" | "paused";

export interface AnimationState {
  /** The active view (tab) name — animations belong to a view. */
  view: string;
  /**
   * The selected animation's key, or `null` while the active view declares no
   * animations. Switching views re-selects that view's first animation.
   */
  animation: string | null;
  status: AnimationStatus;
  /** Position on the timeline, 0..1 over the animation's total duration. */
  t: number;
  /** Which step `t` falls in; 0 for a single-step animation. */
  stepIndex: number;
  /** 0.204.0: the selected animation's total length in seconds; 0 with no selected animation. */
  duration: number;
}

/**
 * Part-declared animation playback — the same engine the viewer's transport bar
 * drives. Playback writes real params, so exporting while paused exports the
 * posed state, and any user or host param edit pauses it. An animation's
 * `opacity` tracks are the exception: display-only, never written to params and
 * never visible to export.
 */
export interface AnimationRuntime {
  /**
   * Play, optionally switching to a named animation first. The name resolves
   * within the ACTIVE view — an animation declared by another view is not
   * playable from here. An unknown name warns and does nothing rather than
   * playing whatever is selected.
   */
  play(name?: string): void;
  pause(): void;
  /**
   * Jump to a position on the timeline, 0..1, and pause there. Without
   * `opts.camera` it never moves the camera. 0.204.0: with `{ camera: true }`
   * the camera jumps (no tween) to where the animation's camera cues put it at
   * `t`, as if it had played from 0 starting at the camera the FIRST such seek
   * found. Every cue's pose is framed then too, on the geometry on screen at
   * that first camera seek, so a held cue does not creep while the part moves.
   * The start and the cue poses are remembered until play, stop, another
   * animation, a view change or a user camera grab, so the same `t` always
   * gives the same pose — and a grab mid-render makes later frames jump, so
   * block orbit input for the length of a render.
   * An animation with no cues leaves the camera alone either way.
   */
  seek(t: number, opts?: { camera?: boolean }): void;
  /** Stop and restore the param values the animation started from. */
  stop(): void;
  state(): AnimationState;
}

/** The runtime handle `mount()` returns. See `makeHandle` in src/framework/mount.js. */
export interface PartRuntime {
  /** Resolves on the first successful build of the default view; rejects on a first-build error. */
  ready: Promise<void>;
  /** Full teardown of everything this mount created. Idempotent. */
  dispose(): void;
  /**
   * Programmatic param entry point (the animation hook). Same change path as a
   * slider edit: pose-only changes repair synchronously, geometry changes fall
   * through to the regen loop.
   */
  setParams(partial: Record<string, ParamValue>): void;
  /**
   * Canonical-angle captures (fixed poses, framed to the visible assembly,
   * 1024², grid hidden) — sized for feeding a vision model. Defaults to
   * `["iso", "front", "top"]`; unknown names are dropped. Always the CAD look,
   * whatever the live render mode — `renderViews` asks for realistic. Throws
   * "captureViews: the view on screen is not fully built" while an organic
   * union's provisional first stage (its pieces, not yet joined) is in view;
   * retry once the build lands. During a pose drag it draws the last exact mesh.
   *
   * 0.221.0: the whole part is drawn even when the user has a cutaway on, so
   * these never come back empty because of where the plane sits (before, the
   * cutaway was always kept). `{ cutaway: true }` keeps it; each entry reports
   * what it got (`CanonicalCapture`).
   */
  captureViews(viewNames?: CanonicalView[] | string[], opts?: CanonicalCaptureOptions): CanonicalCapture[];
  /**
   * One offscreen render of the user's CURRENT framing at a chosen resolution —
   * the showcase capture. Returns a `data:image/jpeg;base64,…` string, or `null`
   * when disposed or nothing is built yet. Throws only as `captureViews` does,
   * while a provisional stage is in view. Follows the live render mode unless
   * `opts.renderMode` pins one.
   */
  captureCurrent(opts?: CaptureCurrentOptions): string | null;
  /**
   * 0.204.0: `captureCurrent`'s capture as a 2-D canvas, at an exact
   * `width` × `height` when both are given — a video frame. Returns `null` when
   * disposed or nothing is built yet; throws as `captureCurrent` does while a
   * provisional stage is in view. The canvas is partforge's and is REUSED: one
   * is kept for the size last asked for and the next call at that size draws
   * over it, so consume it (`new VideoFrame(canvas)`, `drawImage`) before
   * calling again. The frame set is released 5 s after the last call (and on
   * park and dispose); the next call then allocates again. Before drawing, the
   * capture catches up the cutaway's section outline and, in realistic, the
   * contact shadow at full resolution (as `captureCurrent` does); measurement
   * dimensions rebuild only in a live frame, so with them on screen wait for one
   * `onRendered` after `whenSettled()` first. Like
   * `captureCurrent`, each call also asks the live view to redraw, so calling it
   * from `onRendered` keeps the live view drawing.
   */
  renderCurrent(opts?: RenderCurrentOptions): HTMLCanvasElement | null;
  /**
   * 0.204.0: call `cb` after each frame has drawn to the live canvas, in the
   * same task as the draw — the only time the live canvas reads back reliably
   * (`drawImage`, `new VideoFrame`); at any other time it may read blank. The
   * loop draws on demand, so an idle viewer calls nobody, and nothing fires
   * while parked (`setActive(false)`). A throwing callback costs only itself.
   * Pose handles are drawn in the live canvas: call `pose.setEnabled(false)` to
   * record without them (picking off does not hide them). Returns an
   * unsubscribe.
   */
  onRendered(cb: () => void): () => void;
  /**
   * 0.204.0: resolves once no build is pending or about to start. `true` when
   * everything in the view on screen is built at the live params; `false` after
   * a build error, while a provisional stage is on screen, or on `dispose()`.
   * Never rejects. Before the first build it waits for it. Reads `true` while a
   * pose drag is holding the build back — do not capture during a drag. It can
   * wait indefinitely in two cases — a worker that dies without replying (until
   * `dispose()`, as `ready` does), and an import whose tessellation fails
   * without reporting back — so race it against a timeout.
   *
   * Geometry only: a tab's look may still be loading. While the last
   * `renderMode.onChange` event had `busy: true`, wait for the next one with
   * `busy: false` before capturing.
   */
  whenSettled(): Promise<boolean>;
  /** The active view (tab) name. Never null once mounted. */
  getView(): string;
  /** Switch the active view; `false` if the part declares no such view. Persists per part for the session. */
  setView(name: string): boolean;
  /**
   * Render a named view OFFSCREEN → a `data:image/jpeg;base64,…` string, or `null` on
   * failure (a build error, a view with no sub-parts, or a disposed runtime). Omit
   * `viewName` — or pass an unknown one — to render the part's DEFAULT view. Never
   * disturbs the active tab, the live camera, or the on-screen scene.
   */
  captureView(viewName?: string, opts?: CaptureViewOptions): Promise<string | null>;
  /**
   * 0.244.0: draw the part from the camera a photo was taken with: `photoView` of
   * `partforge/oracle`, run in the geometry worker. The part is drawn at its `defaults`, and
   * the view on screen, its camera and the parameters stay as they are. `liveDiffers` is
   * there, and `true`, when a parameter had another value than its default as the picture
   * arrived. Never rejects: a failure is `{ ok: false, error }`, and so is a disposed viewer.
   * A worker that dies leaves it waiting until `dispose()`.
   */
  photoView(request: AlignPhotoRequest): Promise<(AlignedPhoto & { liveDiffers?: true }) | { ok: false; error: string }>;
  photoView(request: SavedPhotoRequest): Promise<(SavedPhoto & { liveDiffers?: true }) | { ok: false; error: string }>;
  /**
   * Park/unpark the viewer: stops the render loop and releases the drawing
   * buffer and cached capture target. For a host that hides the canvas without
   * unmounting it. Captures still work while parked. Safe after `dispose()`.
   */
  setActive(active: boolean): void;
  /**
   * Snapshot the camera, projection, cutaway and each tab's picked look so a REMOUNT can resume them —
   * pass the result as the next `mount()`'s `viewerState`. Read at teardown
   * time, so it is the live pose, unlike the camera the viewer persists for a
   * page reload (which only records the end of an orbit drag, and so misses a
   * view-cube click, Reframe, or an animation cue).
   */
  getViewerState(): ViewerState & { viewStyles: Record<string, ViewStyleId | "realistic"> };
  /**
   * The display unit: how lengths are SHOWN and typed in the panel, measure mode,
   * pose readouts and custom controls. Parts are always authored and stored in
   * millimetres. A given `viewerState` decides it (its `units`, else `"mm"`); only with no
   * `viewerState` does the stored preference apply, else `"mm"`.
   */
  getUnits(): "mm" | "in";
  /**
   * Switch the display unit (anything but `"mm"` | `"in"` is ignored). Changes no
   * parameter: no `onParamsCommit`, no build. The choice is stored for the next mount.
   */
  setUnits(units: "mm" | "in"): void;
  /** Every display unit change, whoever made it. Returns an unsubscribe. */
  onUnitsChange(cb: (units: "mm" | "in") => void): () => void;
  /**
   * The user's current view as an animation camera cue, for "keep the view I
   * have now": write `cue` as a `camera` value and playing it lands on this
   * angle and distance. Cues always aim at the part's centre, so a pan cannot
   * be carried — `panned` says how far the user's orbit target sits from that
   * centre, as a fraction of the framing radius (0 when they never panned).
   * Null with nothing on screen. Safe after `dispose()`.
   */
  getCameraCue(): { cue: CameraOrbit; panned: number } | null;
  /**
   * 0.204.0: jump the camera to a camera cue — a view name or a
   * `{ azimuth, elevation, distance? }` orbit in degrees — with no tween; what a
   * host stepping a turntable calls once per frame, starting from
   * `getCameraCue().cue`. A cue aims at the part's centre, so the user's pan is
   * lost on the first frame (put it back with `setCamera(saved)`), and an
   * autoplaying or playing animation keeps moving the part unless paused or
   * stopped first. Leaves orthographic when the
   * cue is not face-aligned; a jump while orthographic resets the ortho zoom to
   * 1. Not a user camera grab, so an animation's remaining cues stay armed.
   * `false`, with the camera untouched, for an invalid cue or with nothing on
   * screen.
   */
  setCameraCue(cue: CameraCue): boolean;
  /**
   * 0.204.0: put the camera on a saved pose — the `{ pos, target }` that
   * `getViewerState().camera` returns — with no tween. `false`, with the camera
   * untouched, unless both are arrays of three finite numbers.
   */
  setCamera(state: { pos: [number, number, number]; target: [number, number, number] }): boolean;
  /**
   * True while the `preview` GLB is on screen: from the moment it decodes until a
   * build delivers the whole view (a build error leaves it on). Picking, hover
   * labels, measure, sketch and cutaway wait meanwhile; orbit, zoom, pan, the view
   * cube, the view style and the rail work. Read it from the runtime each time —
   * a copy of the handle freezes it.
   */
  readonly previewActive: boolean;
  /**
   * The view on screen as a preview GLB (`partforge/gltf`'s format), every
   * sub-part posed exactly as drawn — what a later `mount({ preview })` shows
   * before its kernel boots. Rejects while `previewActive`, before the view is
   * fully built at the current params (a pending rebuild counts), for a `view`
   * other than the one on screen, and after `dispose()`.
   */
  exportPreview(opts?: { view?: string }): Promise<Uint8Array>;
  /**
   * What is on screen, for `partforge/morph`'s `become()`: the visible sub-parts, posed
   * as drawn, and the camera as it is now. Add `rect`, the viewer's canvas in the morph
   * player's element. Null while `previewActive`, before the view is fully built at the
   * current params (a pending rebuild counts) and after `dispose()`. Changes nothing.
   *
   * Each sub-part has the color and finish the CAD view shows, the user's own choices
   * included. Opacity, the realistic and cel looks, a cutaway, edge lines and
   * declared `lines` are not carried.
   */
  getMorphTarget(): Omit<MorphTarget, "rect"> | null;
  /** Every custom control's non-empty transient state, keyed by param. Hand back as `panelState`. */
  getPanelState(): PanelState;
  /** What custom controls reported failing this mount, in order. */
  getPanelErrors(): PanelError[];
  /** The param keys that shape a pick: the clicked sub-part's recorded build reads (else predicted, else all). */
  controlsFor(selection: { subPart: string }): string[];
  /**
   * Subscribe to WebGL context loss — i.e. the GPU or the OS gave up — so a host
   * can say so rather than showing a dead canvas. The listener takes no
   * arguments (the underlying event is consumed and `preventDefault`ed).
   * Returns an unsubscribe.
   */
  onContextLost(listener: () => void): () => void;
  /**
   * Every exportable sub-part — excludes any `exportable: false` part, respects
   * each part's `enabled(params)` — INDEPENDENT of the active view. A sheet
   * part's row adds `sheet`, evaluated at the current params (omitted when that throws).
   */
  listExportableParts(): Array<{ name: string; label: string; sheet?: ExportableSheetInfo }>;
  /** The formats `exportParts` writes in this version — fresh copies of `EXPORT_FORMATS`. */
  listExportFormats(): ExportFormatInfo[];
  /**
   * Headless export of a chosen subset. Resolves `{ notes }` once the file is written
   * (handed to your `onDownload` sink, or downloaded directly); rejects on
   * build/export failure or an empty selection. `notes` is `[]` except for a STEP
   * file with subdivision sub-parts (see `ExportNote`).
   */
  exportParts(opts: ExportPartsOptions): Promise<ExportResult>;
  /**
   * The download kit's sections at the live params — which parts each holds, their
   * defaults and each section's options as plain data. Builds no geometry. A part is
   * listed in a cut section by its declared sheet process, even when its stock cannot
   * be evaluated (its row then has no `sheet`).
   */
  describeKit(): KitDescription;
  /**
   * Build the kit in one worker job and deliver it to your `onKit` sink (or save it).
   * Resolves `{ notes }` once delivered (notes as `exportParts`'; `[]` unless the 3D
   * section is STEP and has some); rejects on a build or delivery failure, or an option
   * the kit cannot honour (message starts `"cut kit options:"`).
   */
  exportKit(request: KitRequest): Promise<ExportResult>;
  /**
   * Pay the exact kernel's cold boot ahead of an export. STEP is pinned to
   * OCCT, whose ~23 MB WASM loads on its first job, so a Manifold-previewed
   * part's STEP export otherwise pays that boot inside the export itself.
   * Call this when an export becomes likely — a download dialog opening — to
   * move the wait off the moment the user asked for a file.
   *
   * Best-effort: resolves `true` once the kernel is up, `false` on any failure
   * or teardown, and never rejects. A no-op once the kernel is warm.
   */
  warmExportKernel(): Promise<boolean>;
  /**
   * Narrow-layout pane selection, for a host that draws its own tab bar.
   * `null` hands selection back to partforge's built-in bar.
   */
  setHostPane(pane: HostPane): void;
  /**
   * Where the rail sits, for a host that draws its own chrome over the frame:
   * docked into the host's bottom sheet (`inset` is the sheet's full height,
   * `railHeight` the part of it the rail may paint into), or floated as a
   * right-edge drawer over an unresized stage. `null` — or any shape partforge
   * cannot read — restores partforge's own layout.
   */
  setRailLayout(layout: HostRailLayout): void;
  /**
   * Part-declared animation playback, or `null` when NO view declares an
   * `animations` block. Non-null while any view does — including while the
   * active view has none, where `state().animation` reads `null`.
   */
  animation: AnimationRuntime | null;
  /** Measurement mode's runtime-controls API — mode on/off and the measurement count; dimensioned captures come from `captureCurrent()` while enabled. Always present (a no-op stand-in outside `makeHandle` tests). */
  measure: MeasureRuntime;
  /** Annotation mode's runtime-controls API — mode on/off, ink state, and send. Always present; a no-op stand-in when `onAnnotationSend` was not supplied. */
  annotate: AnnotateRuntime;
  /** Pose mode's runtime-controls API. Always present; a no-op stand-in for a part with no `handles`. */
  pose: PoseRuntime;
  /** 0.204.0: switch click-to-select off and on. Always present; a stand-in (`isEnabled()` false) without `onPick`. */
  picking: PickingRuntime;
  /** The pick marker's lifetime — hold it on screen and follow it across the canvas. Always present (a no-op stand-in outside `makeHandle` tests). */
  pickMarker: PickMarkerRuntime;
  /** The selection popover, or `null` without the `selectionPopover` option. */
  selection: SelectionRuntime | null;
  /** Each view tab's look, and the person's picks in the View style popover. */
  viewStyle: {
    /** The look the current tab resolves to. */
    get(): ViewStyleId;
    /**
     * Set the main tab's pick, or clear it with `null`, without firing `onPick`. `"realistic"` names
     * no scene: `meta.environment`, else studio. Resolves once the current tab's look has settled, or
     * at once while a pick is still loading on that tab (the pick decides its look).
     */
    setMain(id: ViewStyleId | "realistic" | null): Promise<void>;
    /**
     * Put one look over every tab until `null` lifts it. Never carried in `getViewerState().viewStyles`
     * nor reported as a pick. While it holds, clicking a style in the popover does nothing.
     */
    force(id: ViewStyleId | null): Promise<void>;
    /**
     * Called once for each popover pick, after its look is on screen; one left loading by a tab
     * switch is reported when its tab is reopened and the look lands. Never for a tab switch, a mount,
     * a host call or a look that failed to load. `main` is true on the main tab.
     */
    onPick(cb: (e: { view: string; style: ViewStyleId; main: boolean }) => void): () => void;
  };
  /**
   * Render mode — CAD, realistic or cel (docs "Materials and appearance"), of the current tab and for this
   * mount only. `"realistic"` keeps the scene of a tab that is already realistic, else uses
   * `meta.environment`, else studio. set() resolves to the mode actually
   * in effect: "cad" if realistic's assets failed to load. Cel needs no assets; a cel switch whose shaders fail
   * to compile leaves the previous mode in effect and emits an `error` event.
   */
  renderMode: {
    get(): RenderMode;
    set(mode: RenderMode): Promise<RenderMode>;
    onChange(cb: (e: RenderModeEvent) => void): () => void;
  };
  /** The current tab's realistic environment, for this mount only. set() resolves to the id in effect — a failed switch while realistic reverts, and onChange hears the revert. */
  environment: {
    get(): string;
    set(id: string): Promise<string>;
    onChange(cb: (id: string) => void): () => void;
    list(): Array<{ id: string; label: string }>;
  };
  /** True when any sub-part names a display.material. */
  declaresMaterials: boolean;
  /** Canonical-view renders in a chosen appearance, without switching the live view; "cad" (the default) is exactly captureViews(), CAD in either live mode. Rejects as captureViews throws, while a provisional stage is in view. `cutaway` is `captureViews`' option (0.221.0): the whole part by default, the user's cutaway when `true`. */
  renderViews(viewNames?: CanonicalView[] | string[], opts?: CanonicalCaptureOptions & { renderMode?: RenderMode }): Promise<CanonicalCapture[]>;
}

/** Mount a full parametric-part app from a `PartDefinition`. */
export function mount(part: PartDefinition, options: MountOptions): PartRuntime;

/** Options for `mountPreview`. Any other key throws a `TypeError`. */
export interface MountPreviewOptions {
  /** A GLB from `partforge/gltf`'s `encodePreviewGlb`, or a runtime's `exportPreview()`. */
  glb: Uint8Array | ArrayBuffer;
  /** Optional viewer buttons, wired as `mount()` wires them; `#viewbar` inside the container is found by id. */
  elements?: { chrome?: { reframe?: HTMLElement | null; theme?: HTMLElement | null } };
  /** A previous runtime's `getViewerState()`; `cutaway` is ignored (a preview has no live solid). */
  viewerState?: ViewerState | null;
  /** Play the file's baked animation once drawn (default true). The editor's own boot preview goes through mount(), not here. */
  animate?: boolean;
  /** `false` (0.168.0+): no view cube, `#viewbar` controls, view style, tooltips, play button or `elements.chrome` wiring. Default true. */
  chrome?: boolean;
  /** `"transparent"` (0.168.0+): alpha-0 clear, no theme background, no grid. CAD and cel modes — realistic mode draws its own environment backdrop. Cel keeps the part, ink and ground shadow but draws no field or halftone. Default `"theme"`. */
  background?: "theme" | "transparent";
  /** `true` (0.168.0+): a soft contact shadow under the part, cast once at showAssembly from the meshes as the file stores them (the rest pose, before a player applies its first pose); a playing animation does not move it. CAD mode only — realistic and cel modes draw their own ground shadow (cel ignores this option). Default false. */
  contactShadow?: boolean;
  /** `false` (0.168.0+): no wheel/pinch zoom (a wheel scrolls the page). Default true. */
  zoom?: boolean;
  /** `false` (0.168.0+): no pan. Default true. */
  pan?: boolean;
  /**
   * Degrees per second (0.168.0+; default 0, off): a file with no playing animation
   * turns about the vertical. Never under reduced motion; the first camera grab
   * (a canvas drag or the view cube) stops it until `motion.restart()`.
   */
  turntable?: number;
  /**
   * `false` (0.169.0+; default true): the motion — a playing animation or the
   * turntable — waits at its first frame (the animation's t = 0 pose, turntable
   * angle 0) until `motion.start()`. `drawn` resolves on a frame showing that pose.
   */
  autostart?: boolean;
  /**
   * 0.170.0+: the CAD feature edge lines' width in CSS pixels, 0 < w <= 8 (default 1).
   * A small preview card reads the default as heavy; 0.5 is one device pixel at 2x.
   */
  edgeWidth?: number;
  /** 0.170.0+: the CAD feature edge lines' opacity, 0 < o <= 1 (default 1). */
  edgeOpacity?: number;
  /**
   * 0 < fill <= 1 (0.168.0+): the opening framing (and the viewer's reframe) puts the
   * camera, along the opening view direction, so the model's bounding box as projected
   * on screen spans this fraction of the viewport along its limiting axis. With a
   * `turntable` (and no baked animation) the model swept a full turn is framed — its
   * farthest vertex from the vertical axis, over the box's height — so the turn never
   * clips and a round part still fills, centred on its horizontal vertex centroid (a
   * lopsided part turns about its hub). Without a turntable (0.169.0+) the posed mesh
   * vertices are fitted and their on-screen outline is centred (the target moves in the
   * screen plane), spanning `fill`; a playing baked animation (0.171.0+) is fitted over
   * every pose it passes through, so a part that swings out of its first pose's outline
   * stays in frame and all its poses together span `fill`. Unset, the
   * fixed framing distance. Since 0.169.0 a turntable mount is framed swept under reduced
   * motion too, so every visitor sees the same framing.
   */
  fill?: number;
  /** `"default"` (0.168.0+): drop the camera and projection of `viewerState` and `setViewerState`, so the mount keeps the file's own framing; their render mode and environment still apply. Default `"carry"`. */
  camera?: "carry" | "default";
  /** The opening render mode (0.168.0+): applied at mount, over any carried render mode; afterwards `setViewerState`, `renderMode.set` and the view style control change it as usual. Unset, the carried state decides. */
  renderMode?: RenderMode;
  /**
   * 0.187.0+: the part the file was written from. Pose mode then runs on the file: every
   * handle the editor would show in this view that moves pieces by placement alone (never
   * one that rebuilds geometry) can be dragged, IK included; drags write the preview's own
   * params (`getParams`) and edit nothing else.
   */
  part?: PartDefinition;
}

/** The handle `mountPreview()` returns. Every method is safe before `ready` settles. */
export interface PreviewRuntime {
  /** Resolves once the GLB is drawn; rejects when it will not decode or holds no meshes. */
  ready: Promise<void>;
  /**
   * Resolves after the first frame that includes the meshes has rendered (0.168.0+) —
   * for cross-fading from a still image. Rejects with `ready`'s error when the file
   * will not decode, or when the handle is disposed first. Waits while parked.
   */
  drawn: Promise<void>;
  /** Full teardown. Idempotent. */
  dispose(): void;
  /** The view the file was written for (`null` until drawn, or when the file names none). */
  getView(): string | null;
  /**
   * 0.194.0: one frame of the preview as it is on screen now (camera, render mode,
   * the animation's current pose), rendered offscreen at exactly `width` × `height`
   * (integers, 1–8192) and cropped to cover — the live framing scaled to fill it,
   * centred. Resolves a data URL of `type`; `quality` (0–1) applies to JPEG and
   * WebP. Waits for `ready`; rejects once disposed or when the file will not decode,
   * and with a `TypeError` for a bad option. A `background: "transparent"` preview
   * has no backdrop, so its JPEG comes back on black — ask for `"image/png"`.
   */
  capture(options?: { width?: number; height?: number; type?: "image/jpeg" | "image/png" | "image/webp"; quality?: number }): Promise<string>;
  /** 0.187.0+: a copy of the preview's params (seeded from the file's, moved by drags); `null` before `ready`, without `part`, and once disposed. */
  getParams(): Record<string, unknown> | null;
  /**
   * 0.187.0+: Pose mode on the file, as `PartRuntime.pose` (with `part`); without `part`, the
   * no-op stand-in. Every method is safe before `ready` and once disposed.
   */
  pose: PoseRuntime & {
    /** Each released (not cancelled) drag. Returns an unsubscribe. */
    onDragEnd(cb: (e: { handleId: string; changed: string[]; pinHeld: boolean; blocked: { a: string; b: string } | null }) => void): () => void;
  };
  /** Camera, projection, render mode and environment; `cutaway` is always `null`. */
  getViewerState(): ViewerState;
  /** Apply a state (camera, projection, render mode, environment) now, or once drawn. */
  setViewerState(state: ViewerState | null): void;
  /** Park/unpark the viewer, as `PartRuntime.setActive`. */
  setActive(active: boolean): void;
  /** WebGL context loss. Returns an unsubscribe. */
  onContextLost(listener: () => void): () => void;
  /** Accepted and ignored — there is no rail. */
  setHostPane(pane: HostPane): void;
  /** Accepted and ignored — there is no rail. */
  setRailLayout(layout: HostRailLayout): void;
  /** The baked animation's controls: `null` before `ready`, for a still file, or with `animate: false`. */
  readonly animation: {
    state(): { status: "idle" | "intro" | "playing" | "paused" | "done"; t: number };
    pause(): void;
    resume(): void;
    /** Play a finished one-time animation again from the start (its camera cues included); a no-op unless `state().status` is `"done"`. */
    replay(): void;
  } | null;
  /**
   * The motion — baked animation or turntable — (0.169.0+): `null` before `ready` and
   * once disposed; present for every decoded file.
   */
  readonly motion: {
    /** Begin a waiting motion. Idempotent; a no-op once started, under reduced motion, or with nothing to move. */
    start(): void;
    /**
     * Put the model back as it opened and start it: the opening camera framing (the
     * file's default view direction, before any carried camera), the animation from
     * t = 0 or the turntable turning again (re-armed). Under reduced motion it only
     * resets the camera.
     */
    restart(): void;
    /** `"stopped"`: a turntable stopped by a grab, a paused animation, reduced motion, or nothing to move. */
    readonly state: "waiting" | "playing" | "stopped" | "finished";
    /** Each state change. Returns an unsubscribe. */
    onChange(cb: (state: "waiting" | "playing" | "stopped" | "finished") => void): () => void;
  } | null;
  /**
   * The preview's render mode. set() resolves to the mode actually in effect: "cad" if realistic's assets
   * failed to load. Cel needs no assets; a cel switch whose shaders fail to compile leaves the previous mode
   * in effect and emits an `error` event.
   */
  renderMode: {
    get(): RenderMode;
    set(mode: RenderMode): Promise<RenderMode>;
    onChange(cb: (e: RenderModeEvent) => void): () => void;
  };
  environment: {
    get(): string;
    set(id: string): Promise<string>;
    onChange(cb: (id: string) => void): () => void;
    list(): Array<{ id: string; label: string }>;
  };
}

/** A kernel-free viewer for a cached preview GLB: the viewer, view cube, view style and theme — no part, no worker, no rail. */
export function mountPreview(container: HTMLElement, options: MountPreviewOptions): PreviewRuntime;

/** Every format `exportParts` can write in this version (`runtime.listExportFormats()` returns copies). */
export const EXPORT_FORMATS: ReadonlyArray<ExportFormatInfo>;

/** The prefix every cut & print kit options error starts with. */
export const KIT_OPTIONS_ERROR: "cut kit options:";

/** The kit's option defaults; `stock: null` is 300 × 300 mm for every stock group. */
export const KIT_DEFAULTS: Readonly<{
  destination: "own-laser";
  kerf: number;
  colors: "lightburn";
  stock: null;
  margin: number;
  spacing: number;
  printFormat: "stl";
  sets: number;
  flip: "left-right";
  twoSided: "one-file";
}>;

/** Each kit entry kind: its file extension, MIME type and the pattern its `path` must match. */
export const KIT_KINDS: Readonly<Record<KitEntryKind, Readonly<{ ext: string; mime: string; pattern: RegExp }>>>;

/** How each kit section is shown. An options error raised inside a section reads `"cut kit options: <label>: …"`. */
export const SECTION_LABELS: Readonly<Record<KitSectionId, string>>;

/** The kit's cut section ids, in the process registry's order (`["laser", "cnc-router"]` today). */
export function cutSectionIds(): Array<Exclude<KitSectionId, "3d">>;

/** Normalise kit options — defaults filled, `cutFormat` derived — or throw a `"cut kit options: …"` error. */
export function validateKitOptions(options: unknown): Required<KitOptions>;

/**
 * The sub-parts a view shows: declared in the view and `enabled` for these
 * params, in `Object.keys(part.parts)` order. Handy for app-side view logic.
 */
export function viewSubParts(
  part: PartDefinition,
  view: string,
  params: Record<string, ParamValue>,
): string[];

/**
 * The view `mount()` opens on: a view flagged `default: true`, else the one
 * placing the most sub-parts at the part's defaults (ties keep declaration
 * order). `null` for a part with no views. Exported so a host building a part
 * outside the viewer — a cached preview — opens the same view.
 */
export function resolveDefaultView(part: PartDefinition): string | null;

/**
 * The main tab for looks: the one plain tabs follow and `viewStyle.setMain` sets. It is
 * the default view, except that a `print` tab never leads; then the next default among the
 * other tabs does. `""` for a part with no views, `null` when `print` is the only one. A
 * host that fills in `viewStyles` itself keys the remembered style by this.
 */
export function resolveMainLookView(part: PartDefinition): string | null;

/**
 * The tab to open after an edit, for a host that remounts: `view`, the one that was open,
 * unless what the edit changed shows only in other tabs. Then it is the default view if the
 * change shows there, else the first tab where it does. A tab the edit added is never the
 * answer. `view` gone from `after` gives its default view; no views gives `null`.
 * `params` are the settings `before` was showing, so that saving them as defaults counts as
 * no change. Builds nothing, and where it cannot tell it answers `view`. Hand the answer to
 * the next mount as `viewerState.view`.
 */
export function viewAfterEdit(
  before: PartDefinition,
  after: PartDefinition,
  view: string,
  options?: { params?: Record<string, unknown> },
): string | null;

/** One view, and the animations it declares, in `listViewAnimations`' catalog. */
export interface ViewCatalogEntry {
  /** The key it is declared under in `views`. */
  name: string;
  /** Its `label`, else its name. */
  label: string;
  /** In declaration order; `[]` when the view declares none. Each label is its `label`, else its name. */
  animations: Array<{ name: string; label: string; autoplay: boolean }>;
}

/**
 * 0.194.0: every view of a part and the animations each declares, in declaration
 * order, plus `defaultView` (`resolveDefaultView`'s answer, `null` with no views) —
 * the names a host keys a per-(view, animation) preview cache on. Pure: no kernel,
 * no build. Also exported from `partforge/oracle`.
 */
export function listViewAnimations(part: PartDefinition): { defaultView: string | null; views: ViewCatalogEntry[] };
