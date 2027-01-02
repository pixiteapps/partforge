import "./app.css"; // shared chrome styles — every part-app gets them via mount
import { triggerDownload, downloadParts } from "./download.js";
import { createViewer } from "./viewer.js";
import { attachViewerControls } from "./viewer-controls.js";
import { attachCutawayControls } from "./cutaway-controls.js";
import { attachRail } from "./rail.js";
import { declaredSourceLookup } from "./panel/declared-source.js";
import { attachMobileTabs } from "./mobile-tabs.js";
import { createTooltipPresenter, attachButtonTooltips } from "./tooltip.js";
import { loadCamera, loadRenderMode, loadEnvironment, saveRenderMode, saveEnvironment } from "./view-state.js";
import { isFaceAlignedState } from "./projection.js";
import { isCameraCue } from "./view-angles.js";
import { attachViewStyleControls } from "./view-style-controls.js";
import { createViewLooks } from "./view-looks.js";
import { attachSelectionPopover } from "./selection-popover.js";
import { ENVIRONMENTS } from "./materials/environments.js";
import { declaresMaterials, resolveEnvironmentId, resolveMaterial } from "./materials/resolve.js";
import { printFrameMatrix } from "./materials/print-frame.js";
import { realisticDisplay, sheetFrameFor, wantsSheetFrame } from "./materials/sheet-look.js";
import { pruneOverrides } from "./materials/overrides.js";
import { withNamedDisplay } from "./materials/named-display.js";
import { subPartRows } from "./sub-part-list.js";
import { buildControls } from "./controls.js";
import { recordedRelevantKeys, subPartParamKeys, RELEVANT_ALL } from "./param-deps.js";
import { resolveSpotKeys, faceKeysOf } from "./selection/spot-keys.js";
import { buildTree, controlNodes } from "./panel/model.js";
import { desugar } from "./panel/legacy.js";
import { createMeshCache } from "./mesh-cache.js";
import { createGeometryService } from "./geometry-service.js";
import { viewSubParts, resolveParams } from "./part-model.js";
import { resolveDerived } from "./derive.js";
import { withDeriveMemo } from "./derive-memo.js";
import { normalizeLines } from "./lines/read.js";
import { drawnLines, lineMeshes } from "./lines/meshes.js";
import { createLineScene } from "./line-scene.js";
import { lineReadings, lineDriftBound } from "./lines/meshes.js";
import { createBackendPolicy, organicExportParts, exactExportParts } from "./backend-select.js";
import { createDebugOverlay } from "./debug-overlay.js";
import { createRegenLoop } from "./regen-loop.js";
import { createPoseFastPath } from "./pose-fast-path.js";
import { createSkinDrag, SKIN_PAUSE_MS } from "./skin/skin-drag.js";
import { FINER_ONLY, PASSES_THROUGH } from "./geometry/subdiv/smooth.js";
import { createProbeData } from "./probe-data.js";
import { createStatusUi } from "./status-ui.js";
import { createViewTabs } from "./view-tabs.js";
import { attachPickToggle, attachHoverLabels, attachPicker, formatSelection } from "./selection/index.js";
import { createPickRequestClient, resolvePickServerUrl, PICK_SERVER_DEFAULT_URL } from "./pick-request/index.js";
import { exportableRows, exportFormatList } from "./export-rows.js";
import { describeKitRows } from "./export/kit/describe.js";
import { createExportController } from "./export-controller.js";
import { createCaptureBuild } from "./capture-build.js";
import { createPhotoViewRequest, paramsDiffer } from "./photo-view-request.js";
import { attachAnimationControls } from "./animation-controls.js";
import { resolveDefaultView } from "./default-view.js";
import { createMeasureMode } from "./measure/measure-mode.js";
import { createUnitsState, isUnitId, loadUnits, saveUnits } from "./units.js";
import { attachMeasureControls } from "./measure/measure-controls.js";
import { createAnnotateMode } from "./annotate/annotate-mode.js";
import { attachAnnotateControls } from "./annotate/annotate-controls.js";
import { attachSketchToolbar } from "./annotate/sketch-toolbar.js";
import { createPoseMode } from "./pose/pose-mode.js";
import { attachPoseControls } from "./pose/pose-controls.js";
import { attachReadoutChip } from "./pose/readout-chip.js";
import { attachDragReadout } from "./pose/drag-readout.js";
import { createPoseCollide } from "./pose/pose-collide.js";
import { createFeatureHighlight } from "./selection/feature-highlight.js";
import { parsePinId } from "./pose/pose-session.js";
import { NOOP_POSE } from "./pose/noop-pose.js";
import { handleParamKeys } from "./pose/handle-source.js";
import { handlesShownInView, viewSourceReads } from "./pose/handle-views.js";
import { attachViewcubeControls } from "./viewcube/viewcube-controls.js";
import { createPreviewGate } from "./preview-gate.js";
import { samplePreviewAnimation } from "./preview-animation.js";
import { openingParams } from "./preview-pose.js";
import { observeViewbarClear } from "./viewbar-clear.js";

// The mount handle, factored out so its shape is unit-testable without booting
// the full mount() pipeline (WASM + workers + DOM).
// The default no-op tooltip binding, so a host can hold on to whatever
// attachTooltips returned without caring whether this mount resolved one.
const NOOP_TOOLTIP_BINDING = { sync: () => {}, hide: () => {}, detach: () => {} };
// Same no-op-default stance as attachTooltips/setHostPane below, for a
// makeHandle caller (or a direct test) that doesn't wire measure mode.
const NOOP_MEASURE = { isEnabled: () => false, setEnabled: () => {}, clearPins: () => {}, pinCount: () => 0 };
// Without onPick nothing picks, so the host's switch reads off and moves nothing.
const NOOP_PICKING = { isEnabled: () => false, setEnabled: () => {} };
// Same stance as NOOP_MEASURE: the handle's annotate surface exists whether or
// not this mount wired the mode (it wires only when the host passes
// onAnnotationSend — without a sink, Send would have nowhere to go).
const NOOP_ANNOTATE = {
  isEnabled: () => false, setEnabled: () => {}, undo: () => {}, clear: () => {},
  strokeCount: () => 0, send: () => false,
  onInkChange: () => () => {}, onModeChange: () => () => {},
};
// Same stance again for Pose mode: a part with no `handles` has no mode to drive
// (NOOP_POSE, pose/noop-pose.js).
// A shape drag (spec 2026-11-02 §4) rebuilds live while it holds only on a part whose
// last real build took under this many milliseconds; a slower one waits for release.
export const LIVE_REBUILD_MS = 120;
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
// The STEP-on-Manifold import crossover's broken-state message (a second
// needs-import-mesh after the mesh is already primed — see the "needs-import-mesh"
// case below). One shared string so the status line, onBuild, and the ready
// rejection can never drift apart.
const IMPORT_MESH_BROKEN_MESSAGE = "STEP import tessellation failed to satisfy the import — see console";
// The crossover's OTHER failure mode: the tessellate-imports request itself
// throws (malformed STEP, etc.) rather than delivering a mesh to prime. Distinct
// from IMPORT_MESH_BROKEN_MESSAGE above (that one names a digest mismatch AFTER
// a successful tessellation) — this one names the tessellation failure and
// carries the worker's own error text. See the correlated "error" case below.
const importTessellateFailedMessage = (workerMessage) => `STEP import tessellation failed — ${workerMessage}`;

export function makeHandle({ ready, dispose, viewer, setParams, whenSettled, listExportableParts, listExportFormats, exportParts, describeKit, exportKit, warmExportKernel, setHostPane, setRailLayout, animation, getView, setView, captureView, photoView, attachTooltips, measure, picking, annotate, pose, poseState, projection, pickMarker, getPanelState, getPanelErrors, controlsFor, renderMode, environment, viewStyle, viewStyles, declaresMaterials, renderViews, isPreviewActive, exportPreview, getMorphTarget, pendingCutaway, listSubParts, openAppearance, setDisplaySaveState, selection, selectionState, beforeCapture, units }) {
  // Run before every capture of the live scene: mount puts a pose drag's deformed
  // meshes back to their exact bases (skin/skin-drag.js), so no capture reads them.
  // beforeCapture may return a release function: the hold it took lasts until the
  // capture is done (an async renderViews awaits assets, and a slider input meanwhile
  // must not deform the mesh it is about to draw). Returns a release. It throws only to
  // refuse the capture outright (the view on screen is not exact geometry — a
  // two-stage delivery's provisional stage), and a refusing hook holds nothing.
  const prepare = () => {
    const release = beforeCapture?.();
    return typeof release === "function" ? release : () => {};
  };
  const prepared = (capture) => { const release = prepare(); try { return capture(); } finally { release(); } };
  // `recenter` reads the sub-part geometry only, so with measurements on
  // screen the dimension labels — which sit beside the part, not on it —
  // could land outside the centred window. A dimensioned capture therefore
  // keeps the user's exact framing; a host wanting both re-frames first.
  const framingFor = (opts) => (
    opts?.recenter && (measure ?? NOOP_MEASURE).isEnabled() && (measure ?? NOOP_MEASURE).pinCount() > 0
      ? { ...opts, recenter: false }
      : opts
  );
  return {
    ready, dispose, setParams,
    // Resolves once no build is pending for the live params: true when the view on
    // screen is built at them, false after a build error or dispose. Never rejects.
    whenSettled: whenSettled ?? (() => Promise.resolve(true)),
    // Whether the `preview` GLB handed to mount() is on screen (see mount's
    // preview block). A GETTER, read live: a host that copies the handle object
    // freezes the value it had at that moment.
    get previewActive() { return isPreviewActive?.() ?? false; },
    // The view on screen as a preview GLB (partforge/gltf), poses baked in.
    exportPreview: exportPreview ?? (() => Promise.reject(new Error("exportPreview: this mount cannot encode a preview"))),
    // What partforge/morph's become() grows into, less the `rect` the host adds. Null
    // unless the live view is fully built.
    getMorphTarget: getMorphTarget ?? (() => null),
    // Part-declared animation playback (spec 2026-08-02): animations are
    // VIEW-owned, so this is null only when NO view declares any.
    // { play(name?), pause(), seek(t), stop(), state() } — play(name) resolves
    // within the ACTIVE view's set, and state() reports that view.
    animation: animation ?? null,
    // Active view name (never null once mounted). See onViewChange for the push side.
    getView,
    // Programmatic tab switch; false for a name the part doesn't declare.
    setView,
    // Offscreen render of a named view (default when omitted, or on an unknown name).
    captureView,
    // The part at its defaults from the camera a photo was taken with (partforge/oracle's
    // photoView, in the worker). Always resolves: `{ ok: false, error }` when it cannot.
    photoView,
    // Always CAD, whatever the live render mode: these are the agent's renders.
    // `{ cutaway: true }` keeps the user's cutaway; the default draws the whole part.
    captureViews: (viewNames, opts) => prepared(() => viewer.captureCanonicalViews(viewNames, opts)),
    // captureViews in a chosen appearance: renderMode "cad" (the default) is
    // exactly captureViews() in either live mode; "realistic" borrows the realistic look for the
    // capture (waiting on the environment's assets) without switching the live
    // view. Rejects if realistic's assets fail to load.
    renderViews: async (viewNames, opts) => {
      const release = prepare();
      try {
        return await (renderViews ? renderViews(viewNames, opts) : viewer.captureCanonicalViews(viewNames, opts));
      } finally {
        release();
      }
    },
    // Keeps the user's framing when dimensions are on screen (framingFor).
    // Follows the live render mode unless opts.renderMode pins one ("realistic"
    // only once the environment has loaded — see viewer.captureCurrent).
    captureCurrent: (opts) => prepared(() => viewer.captureCurrent(framingFor(opts))),
    // captureCurrent's capture as a 2-D canvas at an exact `width` × `height`,
    // for a host encoding video frames. The canvas is partforge's: the next call
    // may draw over it, so consume it (new VideoFrame(canvas), drawImage) first.
    // Null when nothing is built or the viewer is gone.
    renderCurrent: (opts) => prepared(() => viewer.renderCurrent?.(framingFor(opts)) ?? null),
    // The stage as the user sees it now, floor included, as a canvas the caller keeps:
    // for a host that remounts to apply an edit and holds the old picture up meanwhile
    // (see `reveal`). Null with no part on the stage, or parked.
    snapshotLive: () => viewer.snapshotLive?.() ?? null,
    // After a frame has drawn to the live canvas, in the same task as the draw
    // (the loop draws on demand, so an idle tick calls nobody). Returns an
    // unsubscribe. A throwing callback costs that callback, never the loop.
    onRendered: (cb) => viewer.onRendered?.(cb) ?? (() => {}),
    // Everything about the CURRENT VIEW that a host would lose by remounting,
    // as one plain-JSON token: pass it back as mount()'s `viewerState` and the
    // remount comes up where the user left it. An embedder that applies edits
    // by remounting (partforge-cloud applies every one that way) needs this or
    // the camera snaps and the cutaway closes on every turn.
    //
    // Read at teardown time, so it is the LIVE pose — unlike the camera the
    // viewer persists for a page reload, which only records the end of a drag
    // and so misses a view-cube click, Reframe, or an animation cue.
    // The user's current view as an animation camera cue — `{ cue, panned }`,
    // or null with nothing on screen — so a host can turn "the way I'm looking
    // now" into a `camera` value an author (or an agent) writes into a part.
    getCameraCue: () => viewer.getCameraCue?.() ?? null,
    // Jump the camera to a camera cue (a view name or an { azimuth, elevation,
    // distance } orbit, in degrees) with no tween: what a host stepping a
    // turntable calls once per frame. False, with the camera untouched, for an
    // invalid cue or with nothing on screen. Not a user grab, so an animation's
    // remaining camera cues stay armed.
    setCameraCue: (cue) => {
      if (!isCameraCue(cue) || !viewer?.jumpCameraTo) return false;
      const pose = viewer.cuePose?.(cue);
      if (!pose) return false;
      viewer.jumpCameraTo(pose);
      return true;
    },
    // Put the camera back on a saved pose — getViewerState().camera's own
    // `{ pos, target }` — with no tween. False unless both are three finite numbers.
    setCamera: (state) => {
      if (!isVec3(state?.pos) || !isVec3(state?.target) || !viewer?.jumpCameraTo) return false;
      viewer.jumpCameraTo({ position: [...state.pos], target: [...state.target] });
      return true;
    },
    getViewerState: () => ({
      camera: viewer.getCameraState(),
      projection: viewer.getProjection?.() ?? "perspective",
      // A carried cutaway not yet restored (the preview holds it back) is still
      // what the user last had: echo it, or a remount in that window drops it.
      cutaway: pendingCutaway?.() ?? viewer.getCutawayState?.() ?? null,
      // The person's View style picks, by view tab, unconfirmed ones included:
      // what the next mount opens each tab in. Always present, so that mount
      // ignores the two fields below, which only say what is on screen. A look the
      // part, a host call or a forced style gave a tab is never in it.
      viewStyles: viewStyles?.() ?? {},
      // The mode the user is headed for, not only the one on screen: a
      // realistic restore or switch still loading reads "realistic", so a
      // remount mid-load (the cloud remounts on every edit) doesn't drop it.
      // A failed load settles back to "cad".
      renderMode: viewer.isRealisticPending?.() ? "realistic" : viewer.isCelPending?.() ? "cel" : viewer.getRenderMode?.() ?? "cad",
      // Only an environment someone CHOSE: carrying the one merely seeded
      // from meta.environment (or the default) would outrank the part's own
      // meta.environment on the next mount, masking an edit to it.
      ...(viewer.isEnvironmentChosen?.() ? { environment: viewer.getEnvironment() } : {}),
      // Only while something is overridden: an empty map would be noise in a
      // token hosts compare and store.
      ...(() => { const d = viewer.getDisplayOverrides?.(); return d && Object.keys(d).length ? { display: d } : {}; })(),
      // The open selection popover, so a remount reopens it where it was.
      ...(() => { const s = selectionState?.(); return s ? { selection: s } : {}; })(),
      // Pose mode's pins ("<handle>:<at>" ids) — viewer state, never parameters.
      // Only while one is set, like `display`.
      ...(() => { const p = poseState?.(); return p ? { pose: p } : {}; })(),
      // The display unit, only when it is not the default "mm" (a token hosts compare).
      ...(units && units.get() !== "mm" ? { units: units.get() } : {}),
    }),
    // --- display units ---------------------------------------------------------
    // "mm" | "in": how lengths are SHOWN and typed (panel, measure, pose readouts,
    // custom controls). Parts are authored and stored in millimetres; a switch
    // changes no parameter, fires no onParamsCommit and starts no build.
    getUnits: () => units?.get() ?? "mm",
    // Anything but "mm" | "in" is ignored.
    setUnits: (u) => { units?.set(u); },
    // cb(unit) on every change; returns an unsubscribe.
    onUnitsChange: (cb) => (units && typeof cb === "function" ? units.onChange(cb) : () => {}),
    // The selection popover (mount's `selectionPopover` option), or null:
    // { setSlotHeight(px), onSlotChange(cb) → off, onClose(cb) → off, close(), isOpen() }.
    selection: selection ?? null,
    // --- per-sub-part display overrides (spec 2026-10-13 part appearance controls) ---
    // Live, no rebuild: appearance keys (material, colour, finish) merge over
    // the authored `display` for every render; `hidden` and `opacity` are how
    // the user is looking and never reach a material read, an export or a
    // host's save. All of it rides getViewerState().display above.
    setSubPartDisplay: (name, patch) => viewer.setSubPartDisplay?.(name, patch) ?? null,
    getSubPartDisplay: (name) => viewer.getSubPartDisplayState?.(name) ?? null,
    clearSubPartDisplay: (opts) => viewer.clearSubPartDisplay?.(opts),
    onSubPartDisplayChange: (cb) => viewer.onDisplayChange?.(cb) ?? (() => {}),
    // Every sub-part as a row (sub-part-list.js), for a host's own list; the
    // active view unless `view` names another.
    listSubParts: listSubParts ?? (() => []),
    // Open the popover on the appearance card for `name`; false when there is
    // no popover (a host with neither #viewbar nor a view cube stack).
    openAppearance: openAppearance ?? (() => false),
    // "saved" | "screen-only" | "blocked": the card's footer copy. A host that
    // persists overrides into source says "saved"; one that cannot, for this
    // sub-part, says "blocked"; the default is "screen-only".
    setDisplaySaveState: setDisplaySaveState ?? (() => {}),
    // Every custom control's transient state (selection, a scroll position),
    // keyed by param, as plain JSON — the panel's twin of getViewerState. Hand
    // it back as mount()'s `panelState` and a remount comes up with the same
    // tile selected. {} when the mount resolved no panel.
    getPanelState: getPanelState ?? (() => ({})),
    controlsFor: controlsFor ?? (() => []),
    // What custom controls reported failing this mount ({key, label, phase,
    // message}), for a host to relay to whoever authored the part.
    getPanelErrors: getPanelErrors ?? (() => []),
    // Park/unpark the viewer: stops the render loop and frees the drawing
    // buffer and the cached capture target. For an embedder that hides the
    // canvas without unmounting it — `visibility: hidden`, an off-screen tab —
    // where nothing collapses the container and the loop would otherwise run
    // forever. See the setActive comment in viewer.js for what it costs.
    setActive: (active) => viewer.setActive(active),
    // Subscribe to WebGL context loss (returns an unsubscribe), so a host can
    // say "the 3D view ran out of memory" instead of showing a dead canvas.
    onContextLost: (listener) => viewer.onContextLost(listener),
    listExportableParts,
    // What exportParts can write, as { id, label, ext, mime, needsSheet } — the cut &
    // print kit ("bundle") needs a sheet part checked. A makeHandle caller that wires
    // no export (a test) lists none.
    listExportFormats: listExportFormats ?? (() => []),
    // exportParts({ parts, format, onProgress }) → resolves { notes } once the file is
    // handed to onDownload: a STEP file's per-sub-part notes (a subdivision body written
    // as a mesh, or exact but missing the STEP tolerance), [] for every other export.
    exportParts,
    // The download kit: describeKit() → { sets, sections } at the live params (no
    // geometry), and exportKit({ sections, sets, onProgress }) → resolves { notes } once
    // the kit's entries are handed to onKit (or saved, with no onKit); notes as exportParts'.
    describeKit,
    exportKit,
    // Pay the exact kernel's cold boot ahead of an export. STEP is pinned to
    // OCCT, whose ~23 MB WASM loads on its first job, so a Manifold-previewed
    // part's STEP export otherwise pays that boot inside the export itself.
    // Call this when an export becomes likely (a download dialog opening) to
    // move the wait off the moment the user asked for a file. Best-effort:
    // resolves true/false, never rejects, and is a cheap no-op once warm.
    warmExportKernel: warmExportKernel ?? (() => Promise.resolve(false)),
    // Narrow-layout pane selection, for a host that draws its own tab bar
    // (partforge-cloud does, at the window level). Defaulted to a no-op so the
    // handle's shape never depends on whether this mount resolved a rail.
    setHostPane: setHostPane ?? (() => {}),
    // Where the rail SITS, for a host that draws its own chrome around the
    // frame: {mode:"dock", inset, railHeight} renders it into the host's bottom
    // sheet, {mode:"overlay"} floats it as a right-edge drawer over the stage,
    // and null hands the layout back to partforge. Same no-op default as
    // setHostPane above, and the same lease semantics.
    setRailLayout: setRailLayout ?? (() => {}),
    // Join host-owned chrome buttons to this mount's shared hover tooltip, so
    // a host's own viewbar/rail-foot buttons match the built-in ones. Entries
    // are [{ element, getLabel? }] (label falls back to the button's
    // title/aria-label); returns { sync, hide, detach }. Same no-op default
    // stance as setHostPane above.
    attachTooltips: attachTooltips ?? (() => NOOP_TOOLTIP_BINDING),
    // Measurement-mode API (spec Goal 3): { isEnabled, setEnabled, clearPins,
    // pinCount } — an embedder drives the mode without the built-in ruler
    // button. pinCount() is 0, 1 (a reading or a start point) or 2 (a
    // distance); clearPins() is the Clear button. Dimensions render in the scene, so a dimensioned capture is just
    // captureCurrent() taken while the mode is on.
    measure: measure ?? NOOP_MEASURE,
    // Click-to-select switch: { isEnabled, setEnabled }, same shape as measure.
    // Off, a click only orbits (no onPick, no popover, no background close) and the
    // hover label drops its "Click to edit" hint; an open popover stays until the
    // host closes it.
    // Not viewer state: a remount comes up on.
    picking: picking ?? NOOP_PICKING,
    // Annotation-mode API (spec 2026-08-18): { isEnabled, setEnabled, clear,
    // strokeCount, send, onModeChange } — an embedder drives the mode without
    // the built-in pencil button. send() delivers to onAnnotationSend and
    // returns false when there is no ink or the capture failed.
    annotate: annotate ?? NOOP_ANNOTATE,
    // Pose-mode API (spec 2026-10-30 §4): { isEnabled, setEnabled, pinCount,
    // releasePins, handlePoints } — a no-op stand-in for a part with no handles.
    pose: pose ?? NOOP_POSE,
    // Projection is a viewer-wide display mode, not a part property — same
    // shape as `measure` and `annotate` so a host reads one convention.
    projection: projection ?? {
      get: () => "perspective",
      set: () => {},
      onChange: () => () => {},
    },
    // The pick marker as a thing with a lifetime, for a host that hangs its own
    // UI off it: hold() keeps the newest marker on screen (earlier held ones
    // stay held), release() clears them all, and onAnchorChange reports where
    // the newest one is on the canvas as the camera moves. Same shape
    // convention as `measure`, `annotate` and `projection`.
    pickMarker: pickMarker ?? {
      hold: () => false,
      release: () => {},
      onAnchorChange: () => () => {},
    },
    // Realistic render mode, a viewer-wide display mode like `projection` and
    // in the same shape. set() resolves to the mode actually in effect — "cad"
    // if the realistic assets failed to load; onChange receives the viewer's
    // {mode, busy, error} event (busy while assets load).
    renderMode: renderMode ?? { get: () => "cad", set: async () => "cad", onChange: () => () => {} },
    // The realistic environment. set() resolves to the id in effect (a failed
    // switch while realistic reverts to the one still shown, and onChange hears
    // both); list() is every environment as {id, label}, for a host picker.
    environment: environment ?? { get: () => "studio", set: async (id) => id, onChange: () => () => {}, list: () => [] },
    // The current tab's look, and a person's picks in the View style popover (see
    // mount's docs): { get, setMain, force, onPick }.
    viewStyle: viewStyle ?? { get: () => "cad", setMain: async () => {}, force: async () => {}, onPick: () => () => {} },
    // True when any sub-part names a display.material — a host can offer
    // realistic rendering only where it shows something a CAD view does not.
    declaresMaterials: declaresMaterials ?? false,
  };
}

function createCleanupStack() {
  const cleanups = [];
  let disposed = false;
  return {
    defer(cleanup) {
      cleanups.push(cleanup);
    },
    // True from the moment dispose() starts, so a cleanup that runs late (LIFO) can
    // tell its effects would land in state already torn down.
    isDisposed: () => disposed,
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors = [];
      while (cleanups.length) {
        try { cleanups.pop()(); } catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, "partforge mount cleanup failed");
      }
    },
  };
}

// Mount a full parametric-part app from a PartDefinition. mount is WIRING: the
// pieces it composes each live (and are tested) in their own module — the viewer,
// the schema-driven control panel, the regenerate state machine (regen-loop.js),
// the view tabs (view-tabs.js), the status chrome (status-ui.js), the per-sub-part
// mesh-validity cache, and the geometry workers. The app supplies `createWorker(name)`
// so Vite can bundle the worker (see geometry-service.js).
//
// Embedding contract (0.217.0: when the opening view has an autoplay animation, mount
// writes its first frame's params before the first build, so the build lands in the
// pose playback starts from (and a cached preview is drawn in); Reset, Stop and a view
// switch give the saved values back; 0.167.0: `progressiveBuild: true` shows a many-sub-part view
// filling in as its sub-parts finish — the worker then also posts `meshes-partial`
// batches, and the final `meshes` carries only what no batch did, so a host reading
// worker replies itself must add them up; 0.166.0: `cacheBudgetMB` bounds the worker's solid cache —
// pass a small one on phones; 0.158.0: a preview GLB may carry its view's autoplay
// animation — mount({ preview }) draws its opening pose and does not play it,
// mountPreview plays it unless `animate: false`, and exportPreview bakes it only
// when every track is place-only; 0.147.0: a cached `preview` GLB is drawn before
// the kernel boots and swapped in place by the first build; 0.141.0: a place()-able sub-part
// is delivered in its canonical frame and posed by the viewer; pose-only edits
// never rebuild):
//   const runtime = mount(part, { createWorker, elements, onBuild, onPick, onDownload, onViewChange });
//   await runtime.ready;   // first successful build of the default view
//   runtime.setParams({ openAngle: 45 }); // programmatic edit; pose-only changes apply instantly
//   runtime.getView();     // active view name (string), never null once mounted
//   runtime.setView("lid");       // switch tab programmatically; returns false (and leaves the
//                                 // active tab untouched) for a name the part doesn't declare
//   await runtime.captureView();  // JPEG data URL of the DEFAULT view rendered offscreen (pass
//                                 // a name for a specific view, falling back to the default for
//                                 // an unknown one), never disturbing the active tab or the live
//                                 // scene; null on failure (never throws)
//   await runtime.photoView(request);     // partforge/oracle's photoView, run in the worker: the
//                                 // part at its DEFAULT params from a photo's camera, solved from
//                                 // pairs or saved in the part's `photos` → its result, plus
//                                 // liveDiffers: true on a picture the live params differ from;
//                                 // { ok: false, error } on failure (never rejects)
//   runtime.captureCurrent({ size: 2048 });  // one offscreen render of the user's current
//                                         // framing (live camera pose + viewport aspect) at the
//                                         // given long-edge resolution → JPEG data URL, or null
//                                         // when disposed / nothing built yet
//   runtime.renderCurrent({ width: 1280, height: 720 });  // the same capture as a 2-D canvas
//                                         // at that exact size (a video frame), or null; the
//                                         // canvas is reused by the next call — consume it first
//   runtime.onRendered(() => {});         // after each frame drawn to the live canvas; → unsubscribe
//   runtime.listExportableParts();        // [{ name, label, sheet? }] — every exportable sub-part,
//                                         // independent of the active view (for an embedder-drawn export UI);
//                                         // a sheet part's row adds sheet: { process, material, thickness, group }
//   runtime.listExportFormats();          // [{ id, label, ext, mime, needsSheet }] — what exportParts writes;
//                                         // format "bundle" (the cut & print kit) also takes `options`
//   await runtime.exportParts({ parts: ["base"], format: "stl", onProgress });
//                                         // headless export of a chosen subset; resolves { notes } when the file
//                                         // is written (handed to your onDownload sink, or downloaded directly
//                                         // if you don't supply one), rejects on failure. notes: [{ part, kind:
//                                         // "tessellated" | "tolerance", message }], [] unless a STEP file has some
//   runtime.describeKit();                // { sets, sections: [{ id, label, parts, options }] } — the
//                                         // download kit's sections at the live params (no geometry)
//   await runtime.exportKit({ sections: { "3d": { parts: ["base"], options: { format: "stl" } } }, sets: 1 });
//                                         // the kit's entries go to your onKit({ entries, name }) sink;
//                                         // with none, the bare model or a <name>-kit.zip is downloaded;
//                                         // resolves { notes }, as exportParts
//   runtime.setHostPane("rail");  // narrow layout only: show just the controls
//                                 // rail ('stage' | 'rail'), suppressing the
//                                 // built-in tab bar. null hands selection back.
//   runtime.setRailLayout({mode:"dock", inset, railHeight} | {mode:"overlay"} | null)
//                                 // where the rail sits when the HOST draws chrome
//                                 // over the frame: into its bottom sheet, or as a
//                                 // right-edge drawer over the stage. null restores
//                                 // partforge's own layout.
//   runtime.attachTooltips([{ element: myButton }]);  // host chrome buttons join the
//                                 // mount's shared hover tooltip (the viewbar one).
//                                 // Label = the button's title (or aria-label), or a
//                                 // per-entry getLabel(); the title attribute is
//                                 // absorbed while attached so it can't double up as a
//                                 // native tooltip, and restored on detach. Returns
//                                 // { sync, hide, detach } — call sync() after you
//                                 // toggle a button's disabled state. Detached
//                                 // automatically on dispose().
//   runtime.pickMarker.hold();    // keep the marker from the last pick on screen
//                                 // (earlier held markers stay held), and start
//                                 // reporting where it is. False when there is
//                                 // nothing to hold — a marker's flash has a
//                                 // lifetime, so hold promptly after a pick.
//   runtime.pickMarker.onAnchorChange((a) => …);  // {x, y, visible} in CSS px from the
//                                 // canvas's top-left, as the camera moves; null when
//                                 // nothing is held. Returns an unsubscribe.
//   runtime.pickMarker.release(); // clear every held marker
//   runtime.setActive(false);     // park the viewer: stop the render loop and release
//                                 // both large GPU allocations (the drawing buffer and
//                                 // the cached capture target). For a host that hides the
//                                 // canvas WITHOUT unmounting it (`visibility: hidden`, an
//                                 // inactive tab) — nothing else can detect that, and the
//                                 // loop would otherwise render a hidden pane forever.
//                                 // Captures still work while parked (they re-allocate).
//                                 // setActive(true) restores it. Safe after dispose().
//   runtime.animation?.play("open");  // part-declared animation playback: animations are
//                                 // VIEW-owned, so this is null only when NO view
//                                 // declares any, else
//                                 // { play(name?), pause(), seek(t), stop(), state() }.
//                                 // play(name) resolves within the ACTIVE view's set —
//                                 // an unknown name (including one declared by a
//                                 // different view) warns and does nothing; state()
//                                 // reports the view it applies to. Switching views
//                                 // restores the outgoing animation's params, then
//                                 // presents the incoming view's own set (empty in a
//                                 // view that declares none). Any user/host param edit
//                                 // pauses playback. A view's `autoplay: true` animation
//                                 // self-starts when that view is first shown and on
//                                 // each switch to it, until the user touches the
//                                 // transport — no runtime call needed for that part.
//   const off = runtime.onContextLost(() => …);  // WebGL context loss, i.e. the GPU or the
//                                 // OS gave up — surface it rather than showing a dead
//                                 // canvas. Returns an unsubscribe.
//   runtime.annotate: { isEnabled, setEnabled, undo, clear, strokeCount, send, onInkChange,
//                       onModeChange } — drive annotation mode without the built-in button;
//                                 // no-op when onAnnotationSend was not supplied. Both
//                                 // subscribes return an unsubscribe; onInkChange fires on
//                                 // every stroke/undo/clear, which is what a host driving its
//                                 // own Send button gates that button on (strokeCount() > 0).
//   runtime.pose: { isEnabled, setEnabled, isLive, pinCount, releasePins, handlePoints }
//                                 // Posing (a part with `handles`): always on in the normal
//                                 // click mode — hover near a limb, drag a handle, and its
//                                 // parameters follow. Stands down while measure, sketch or
//                                 // cutaway is on; setEnabled(false) switches it off.
//                                 // A no-op stand-in for a part with none.
//   runtime.projection: { get, set, onChange }
//                                         // "perspective" | "orthographic". AUTOMATIC in the UI
//                                         // (Fusion 360's "Perspective with Ortho Faces"): a view
//                                         // cube FACE click settles into orthographic, an edge or
//                                         // corner click is perspective, and rotating off the face
//                                         // returns to perspective (pan and zoom keep it). There
//                                         // is no user control for it. set("orthographic") still
//                                         // works for a host, and is left the same way — by the
//                                         // first rotation. Not persisted across reloads; carried
//                                         // in viewerState only with a face-view camera. Drives
//                                         // the LIVE view and captureCurrent only —
//                                         // captureCanonicalViews, renderMeshPayloads and the CLI
//                                         // stay perspective.
//   runtime.viewStyle: { get, setMain, force, onPick }
//                                         // each view tab has its own look (view-looks.js).
//                                         // get() → the look the current tab resolves to, as a
//                                         // View style id. setMain(id | "realistic" | null) sets
//                                         // or clears the MAIN tab's pick; force(id | null) puts
//                                         // one look over every tab and refuses popover picks
//                                         // while it holds; neither fires onPick. onPick(cb) hears
//                                         // {view, style, main} for a popover pick that succeeded,
//                                         // and for nothing else; returns an unsubscribe
//   runtime.renderMode: { get, set, onChange }
//                                         // "cad" | "realistic" | "cel", on the current tab and for
//                                         // this mount only: never a pick. "realistic" keeps the
//                                         // scene of a tab already realistic, else uses
//                                         // meta.environment. set() resolves to the mode in
//                                         // effect ("cad" if the realistic assets failed);
//                                         // onChange gets {mode, busy, error}. Same shape as
//                                         // projection. Drives the live view; captureCurrent
//                                         // follows it unless given { renderMode }. captureViews
//                                         // is always CAD — the live mode never changes what
//                                         // the agent sees. Feature lines follow it directly:
//                                         // CAD always draws them, realistic never does.
//   runtime.environment: { get, set, onChange, list }
//                                         // the current tab's realistic environment, for this
//                                         // mount only ("studio" | "workshop" |
//                                         // "print-bed" | "outdoor"); list() → [{id, label}].
//                                         // A failed switch while realistic reverts, and onChange
//                                         // hears the revert.
//   runtime.declaresMaterials             // true when any sub-part names a display.material
//   await runtime.renderViews(["front"], { renderMode: "realistic" });
//                                         // captureViews in a chosen appearance, without
//                                         // switching the live view; "cad" is exactly captureViews(),
//                                         // CAD in either live mode
//   runtime.getUnits();    // "mm" | "in" — the display unit (lengths SHOWN and typed in the
//                          // panel, measure, pose readouts and custom controls; params
//                          // stay millimetres). A carried viewerState decides it (its
//                          // units, else "mm"); only with no viewerState does the
//                          // stored preference apply, else "mm"
//   runtime.setUnits("in"); // switch it (anything but "mm" | "in" is ignored): no parameter
//                          // changes, no onParamsCommit, no build; the choice is stored
//   const off = runtime.onUnitsChange((u) => …);  // every change, whoever made it (the
//                          // panel's mm/in switch, the measure tag, setUnits); returns an
//                          // unsubscribe
//   runtime.dispose();     // full teardown
//   runtime.previewActive  // true while the `preview` GLB is on screen (decoded, not yet
//                          // replaced by a whole live build): picking, hover labels,
//                          // measure, sketch and cutaway wait; orbit, the view cube,
//                          // the view style and the rail work
//   await runtime.exportPreview();  // the view on screen as a preview GLB (Uint8Array,
//                          // partforge/gltf), fast-path poses baked in, plus the
//                          // view's autoplay animation when every track is
//                          // place-only. Rejects while
//                          // previewActive, before the view is fully built (a pending
//                          // rebuild counts), for a view other than the one on screen,
//                          // and after dispose
//   runtime.getMorphTarget();  // the visible sub-parts, posed and in their CAD look, and the
//                          // camera as they are now: partforge/morph's MorphTarget
//                          // without its `rect`. Null while previewActive, before the
//                          // view is fully built and after dispose. Changes nothing
// onBuild fires per completed build, so it does NOT fire for a pose-only edit —
// those are repaired in the viewer and produce no build at all.
// onViewChange fires once synchronously during mount with the initial resolved
// view (before ready), then again on every subsequent view change (user click
// or a programmatic setView) — always the new view name.
// onParamsCommit({ changed, params })   // the user FINISHED editing a panel control (slider
//                                         // released, box committed, checkbox ticked, preset
//                                         // applied), or released a Pose-mode drag that changed
//                                         // something (one call per drag, so one undo step):
//                                         // `changed` lists the keys written, `params`
//                                         // is a snapshot copy. Never fired by setParams or
//                                         // animation playback — hosts call setParams from their
//                                         // own undo/reset, and firing here would loop.
// onAnnotationSend(payload)              // receive user annotations (freehand ink over the frozen
//                                         // view). Supplying this reveals the #annotate viewbar
//                                         // button; omitting it hides the button entirely.
//                                         // payload.images carries two data URLs (the ink drawing
//                                         // and the rendered model), each bounded to a 2048px long
//                                         // edge — a stage bigger than that exports scaled down
//                                         // rather than at its own hi-DPI size. Still hundreds of
//                                         // KB of base64 apiece, so a host should not assume this
//                                         // payload is small, only that it is bounded.
// viewerState: ViewerState               // a previous mount's runtime.getViewerState(), handed back to
//                                         // resume the camera, projection, cutaway, each tab's
//                                         // picked look (`viewStyles`; a state without it has its
//                                         // renderMode and environment read as the main tab's pick),
//                                         // per-style feature-line preferences and
//                                         // per-sub-part display overrides (`display`, pruned for
//                                         // this part), display unit (`units`: "mm" | "in",
//                                         // present only when not "mm"; any other value is
//                                         // ignored and reads "mm") where that mount
//                                         // left them. For a host that applies edits by REMOUNTING: the
//                                         // part changed, the user's view of it should not. Omit on a
//                                         // first mount — the viewer then restores its own persisted
//                                         // camera as before. Restore is best-effort per field: a pose
//                                         // this part cannot support is dropped, never fatal.
// forceStyle: ViewStyleId                // open with one look over every tab, as
//                                         // runtime.viewStyle.force does. Never carried in
//                                         // viewerState: pass it again on a remount.
// preview: Uint8Array | ArrayBuffer      // a GLB from encodePreviewGlb / exportPreview, drawn before
//                                         // the worker is ready and replaced sub-part by sub-part by
//                                         // the first live build, camera kept. Only a file for the view
//                                         // on screen is drawn, and only its sub-parts of that view; a
//                                         // file for another view, or one that will not decode, is
//                                         // logged once and ignored. A file that carries the view's
//                                         // baked autoplay animation (encoder version 4) is drawn
//                                         // in its opening pose and never played here (playing it is
//                                         // mountPreview's); the first live build replaces it.
// reveal: boolean | (() => boolean)      // whether the part and its mat ease in when they first
//                                         // appear (default true; CAD only, never under reduced
//                                         // motion). A function is asked as they appear. False for a
//                                         // host that covers the stage and uncovers it itself.
// panelState: PanelState                 // a previous mount's runtime.getPanelState(): the transient
//                                         // state of the part's custom controls (a selected tile), keyed
//                                         // by param. Same remount story as viewerState; omit on a first
//                                         // mount. Never persisted by partforge.
// files: { [path]: string }              // the part's own source tree as text, for custom controls'
//                                         // host.file(path) — an SVG or a vector document that lives
//                                         // beside the code. Omit and host.file answers null.
// annotateSend: "viewbar" | "host"       // who owns the Send affordance. "viewbar" (default) puts
//                                         // Send in the sketch toolbar alongside the other tools.
//                                         // "host" drops it: the host draws its own send control —
//                                         // e.g. a composer that pairs the sketch with a typed
//                                         // message — and calls runtime.annotate.send() itself.
//                                         // Ignored without onAnnotationSend (there is no toolbar
//                                         // to place it in).
// selectionPopover: { slot: boolean }    // opt in to the selection popover: a pick
//                                         // (onPick required) opens a popover at the
//                                         // spot — the sub-part's swatch/label/material
//                                         // (opens its appearance card), an eye, ✕ —
//                                         // and, with slot: true, an empty slot the
//                                         // host floats its own UI over (see
//                                         // runtime.selection). Absent or not an
//                                         // object: no popover, exactly as before.
// onAssetUpload(blob, { kind, filename }) // the drop widget's (widgets/file-drop.js) upload hook:
//                                         // async, resolves to a source string (an https: URL or a
//                                         // host token) that gets written into the param. `blob` is
//                                         // the CONVERTED artifact — a PNG, a partforge-vector JSON
//                                         // blob, or the original file for a font — never the user's
//                                         // raw drop. Omit it and the converted bytes land straight
//                                         // in the param instead (what the partforge-cloud sandbox
//                                         // needs, since it cannot fetch URLs — a correct destination,
//                                         // not a degraded one). A rejection is reported through the
//                                         // control's own onError; the widget keeps the converted blob
//                                         // so a retry costs a network call, not a reconvert.
// (view style — no element)              // the view style button (#view-style, an eye) is
//                                         // GENERATED into the stage's #viewbar, before #theme
//                                         // behind a divider (the bar's appearance group); a
//                                         // stage with no #viewbar gets it over the view cube's
//                                         // bottom-right corner instead. Its popover holds the
//                                         // style (CAD or a realistic environment, as live
//                                         // thumbnails). Hosts need no markup
//                                         // for it — the old elements.chrome.realistic /
//                                         // .environment (#realistic, #environment) are gone. A
//                                         // host can still drive runtime.renderMode /
//                                         // .environment itself. The preferences persist like the
//                                         // theme (and carry in viewerState, which outranks what
//                                         // is stored). There is no projection control: see
//                                         // runtime.projection.
// Every `elements` entry defaults to the legacy global-ID lookup (below), resolved
// exactly once here — submodules take element refs and never query the document.
// `container`/`controls` remain as deprecated aliases for elements.viewer/.controls.
export function mount(part, { createWorker, elements = {}, onBuild, onPick, pickHint = "Click to edit", onDownload, onKit, onViewChange, onParamsCommit, onAnnotationSend,
                              fontCatalog,
                              imageCatalog,
                              onAssetUpload,
                              viewerState, forceStyle, preview,
                              files, panelState,
                              annotateSend = "viewbar",
                              selectionPopover,
                              cacheBudgetMB,
                              progressiveBuild = false,
                              reveal = true,
                              container: legacyContainer, controls: legacyControls } = {}) {
  // The top-level `display` map, merged into each named sub-part's own block
  // once, here: everything below reads `part.parts[name].display` as before.
  part = withNamedDisplay(part);
  // --- element resolution (the only getElementById calls in the framework, save the ?pickserver client's optional #viewbar lookup) ----
  const byId = (id) => document.getElementById(id);
  const els = {
    viewer: elements.viewer ?? legacyContainer ?? byId("app"),
    controls: elements.controls ?? legacyControls ?? byId("controls"),
    rail: elements.rail ?? byId("panel"),
    // No id fallback: attachRail defaults shell to rail.parentElement, which is
    // right for the standard markup (rail is a direct child of .pf-shell). A
    // host that wraps its rail in an extra element (e.g. a React layout div)
    // must pass this explicitly, or the seam ends up positioned against the
    // wrong ancestor. Left undefined (not null) when unsupplied so rail.js's
    // own default still applies.
    shell: elements.shell,
    status: {
      status: elements.status?.status ?? byId("status"),
      busy: elements.status?.busy ?? byId("busy"),
      phase: elements.status?.phase ?? byId("phase"),
    },
    tabs: elements.tabs ?? byId("part"),
    exports: {
      stl: elements.exports?.stl ?? byId("download"),
      step: elements.exports?.step ?? byId("download-step"),
      threeMf: elements.exports?.threeMf ?? byId("download-3mf"),
    },
    chrome: {
      reframe: elements.chrome?.reframe ?? byId("reframe"),
      theme: elements.chrome?.theme ?? byId("theme"),
      cutaway: elements.chrome?.cutaway ?? byId("cutaway"),
      measure: elements.chrome?.measure ?? byId("measure"),
      annotate: elements.chrome?.annotate ?? byId("annotate"),
      pose: elements.chrome?.pose ?? byId("pose"),
      railToggle: elements.chrome?.railToggle ?? byId("rail-toggle"),
    },
  };

  const cleanup = createCleanupStack();
  try {
    const viewer = createViewer(els.viewer, part, { floor: "mat", reveal });
    cleanup.defer(() => viewer.dispose());
    const tooltip = createTooltipPresenter({ id: null });
    cleanup.defer(() => tooltip.dispose());
    // cutawayChrome + measureMode/measureChrome are attached further down (just
    // after `params` exists — measure's getContext needs both `view()` and
    // `params`, and cutaway needs measureMode for its escapeGuard). Nothing
    // between here and there depends on cutawayChrome except the view-tabs
    // onChange closure below, which only runs on a later user/programmatic tab
    // change, never during this synchronous setup.
    // Resizable/collapsible controls rail. No-ops when the host lays out the
    // framework itself (no #panel / no elements.rail).
    const railChrome = attachRail({ rail: els.rail, toggle: els.chrome.railToggle, shell: els.shell, tooltip });
    cleanup.defer(() => railChrome.detach());
    // Narrow-layout pane tabs. Below RAIL_NARROW_BREAKPOINT the rail cannot sit
    // beside the viewer, so exactly one pane shows and this bar picks it. Same
    // resolution and same no-op-when-absent contract as the rail above — the
    // shell default mirrors attachRail's (rail.parentElement).
    const paneTabs = attachMobileTabs({
      shell: els.shell ?? els.rail?.parentElement,
      stage: els.viewer,
      rail: els.rail,
      // The rail toggle floats INSIDE the stage, so the overlay duck has to know
      // it by identity or the drawer's own close button would duck it shut and
      // rail.js would reopen it on the same tap.
      toggle: els.chrome.railToggle,
      // rail.js reads the layout lazily in its handlers, but its toggle
      // visibility (and, in overlay mode, its open/closed reporting) is written
      // in apply() — tell it to re-look when the host changes the layout, or the
      // duck closes the drawer. railChrome is created just above, so the closure
      // is safe.
      onRailLayout: () => railChrome.layoutChanged?.(),
    });
    cleanup.defer(() => paneTabs.detach());
    // Always-on hover inspection (no-op on touch-only devices). With onPick the
    // host acts on a click, so the tooltip nudges toward it with `pickHint`
    // (a host passes its own wording, or null for none). The hint is read per show,
    // so the host's picking switch (runtime.picking) withholds just that line while
    // a click does nothing: the label, and hoveredSubPart for pose showOn, carry on.
    let pickingOn = true;
    const hover = attachHoverLabels(viewer, { part, tooltip, hint: onPick ? () => (pickingOn ? pickHint : null) : null });
    cleanup.defer(() => hover.detach());
    const ui = createStatusUi({ ...els.status, exports: [els.exports.stl, els.exports.step, els.exports.threeMf] });
    cleanup.defer(() => ui.setStatus(""));
    cleanup.defer(() => ui.hideBusy());

    // A cached preview (the `preview` option) is drawn before the kernel boots and
    // held to the camera only — no feature ids, no live solids behind it — until
    // the first whole live build replaces it. The gate is the flag, plus the
    // chrome it disables meanwhile; picking and hover consult it per event. See
    // the preview block just above `return makeHandle`.
    const previewGate = createPreviewGate({
      buttons: [els.chrome.cutaway, els.chrome.measure, els.chrome.annotate],
    });

    // ?backend=occt|manifold forces the backend; otherwise it's re-detected per
    // regen with the live params (so a fillet dialed to 0 reverts to Manifold),
    // with a params-keyed latch for runtime needs-occt reroutes — see
    // createBackendPolicy for why the latch must not outlive a param change.
    let forcedBackend = new URLSearchParams(location.search).get("backend");
    if (forcedBackend !== "occt" && forcedBackend !== "manifold") forcedBackend = null;
    const backendPolicy = createBackendPolicy(part, { forced: forcedBackend });
    const backendFor = () => backendPolicy.backendFor(params);
    // STEP-on-Manifold import crossover (spec 2026-08-16): null → "requested" →
    // "primed", tracking the one tessellate-imports round trip this mount instance
    // ever needs (a worker-lifetime prime, per Task 8). One mount() call handles
    // exactly one part for its whole lifetime — there is no rebind point to reset
    // this at — so declaring it here beside backendPolicy is its only reset.
    let importMeshState = null;
    // jobId of the outstanding tessellate-imports request (mount-generated —
    // jobs.js's tessellate-imports branch echoes it back on both its
    // "import-meshes" reply and, via the shared catch, on a thrown "error").
    // Lets the "error" case below tell a correlated tessellation failure apart
    // from an unrelated build error sharing the same message type, so it can
    // reset the latch instead of stranding it at "requested" forever.
    // String-namespaced ("tess-N"), mirroring capture-build.js's "cap-" ids —
    // this request shares the OCCT worker's message space with
    // export-controller's "export-"/"warm-" jobIds, and exportCtl.handleMessage
    // (called before mount's own switch, below) claims every id in its own
    // namespace before checking type. An id inside that namespace would let the
    // export controller wrongly claim this reply — rejecting an unrelated
    // export with the tessellation failure text, or dropping the reply, AND
    // leaving importMeshState stranded at "requested" (mount's own switch,
    // which would have reset it, never runs). The "tess-" prefix makes that
    // collision impossible.
    let importTessellateJobId = null;
    let importTessellateJobSeq = 0;

    // ?debug shows the cache debug overlay; ?debug&nocache starts with caching off.
    const qs = new URLSearchParams(location.search);
    const debug = qs.has("debug");
    let cachingOn = !(debug && qs.has("nocache"));
    // The host's bound on the worker's solid cache, sent with every generate (null =
    // unbounded). A phone host passes a small one: the cache of a very large view is
    // most of its heap (feedback #212). Anything but a positive finite number is ignored.
    const cacheBudgetBytes = Number.isFinite(cacheBudgetMB) && cacheBudgetMB > 0 ? Math.round(cacheBudgetMB * 2 ** 20) : null;
    let lastGen = { skipped: 0, rebuilt: 0, posed: 0 }; // Layer-0/1 counts for the most recent generate
    // Sub-parts the pose fast path has repaired since the last build was dispatched.
    // A SET of names, not a running total: a slider drag re-repairs the same
    // sub-part on every input event, and "247 posed" for a one-sub-part app would
    // be nonsense. A build dispatched in the SAME dirty cycle takes the count into
    // its report — a mixed edit re-poses one sub-part and rebuilds another, and the
    // overlay should say so. Anything that kicks a build for an unrelated reason
    // (view switch / forceRegen) clears it first, so it can't be miscredited.
    const pendingPosed = new Set();
    const dbg = debug
      ? createDebugOverlay({ initialCachingOn: cachingOn, onToggle: (on) => { cachingOn = on; forceRegen(); } })
      : null;
    if (dbg) cleanup.defer(() => dbg.detach());

    // View tabs (generated from part.views) + live params. A tab switch shows the
    // cached assembly instantly if it's current, else auto-builds what's missing.
    // The popover's Parts section (attachViewStyleControls' `parts` seam) follows
    // the active view; declared here because tabsCtl's onChange reads it.
    const viewChangeListeners = new Set();
    const tabsCtl = createViewTabs(els.tabs, part, {
      onChange: (name) => {
        // FIRST: the outgoing animation restores its param snapshot, so the
        // incoming view composes its assembly from un-animated params. Anything
        // that reads params (refreshView / updateRelevance / the loop kick) must
        // run after it. autoplayKick stays LAST — it starts the new view's own.
        // A drag in progress is cancelled before anything else: its values were
        // solved against the outgoing view's limbs (a no-op with no drag).
        poseMode?.externalWrite();
        animCtl?.viewChanged();
        // A pose drag does not survive a tab switch: the outgoing view's deformed
        // meshes go back to their exact bases (the cache may show them again later).
        skin.restoreAll(); skin.endDrag(); cageDrag = null;
        releaseGround(); // a new view places its floor afresh
        pendingPosed.clear(); cutawayChrome.reset();
        // place() may read `view`: re-pose the incoming view's canonical meshes
        // (and clear the posed ones' matrices) before anything else reads them —
        // refreshView included, since it frames the camera to the posed bounds.
        fastPath.apply(viewSubParts(part, view(), params));
        refreshView();
        showTabLook();
        updateRelevance(); loop.kick(); animCtl?.autoplayKick();
        // The outgoing layout's hover, focus, cursor and claim go, and the incoming view's
        // handles are read (syncPoseVisible above re-read only if the shown SET changed).
        // The readout chip goes too: its handle may not be in this view.
        poseMode?.viewChanged();
        poseCollide?.refresh();
        poseChipHide?.();
        for (const cb of [...viewChangeListeners]) { try { cb(name); } catch { /* listener's problem */ } }
        onViewChange?.(name);
      },
    });
    cleanup.defer(() => tabsCtl.detach());
    const view = () => tabsCtl.current();
    // Which look each tab has (view-looks.js decides; the viewer only shows it).
    const looks = createViewLooks(part, {
      viewerState,
      stored: { mode: loadRenderMode(), environment: loadEnvironment() },
      force: forceStyle,
    });
    const applyLook = (onFail) => viewer.setLook(looks.lookOf(view()), { onFail });
    let viewStyle = null; // the View style popover, attached further down
    // Show the current tab's look; a scene that cannot load leaves CAD. An unconfirmed
    // pick on the open tab is already loading, and IS its look: asking again would
    // overtake the pick itself.
    async function syncLook() {
      if (looks.unconfirmedPick(view()) !== null) return;
      viewStyle?.clearBusy();
      await applyLook("cad");
    }
    // The tab bar was clicked. Reopening a tab whose pick never landed resumes that pick
    // as a click would; a click on the open tab only tries a failed scene again.
    let openTab = looks.tabOf(view());
    function showTabLook() {
      const tab = looks.tabOf(view());
      const unfinished = tab !== openTab ? looks.unconfirmedPick(tab) : null;
      openTab = tab;
      if (unfinished !== null) viewStyle.choose(unfinished);
      else syncLook();
    }
    // After a pick or a host switch failed and was taken back. "keep" kept what was
    // lit, which is another tab's look if the switch overtook this tab's own. In CAD and
    // cel only the scene's id is left to put back, silently, so the error stands.
    async function restoreLook() {
      const look = looks.lookOf(view());
      if (viewer.getRenderMode() !== look.mode) await syncLook();
      else if (look.mode !== "realistic") viewer.recordEnvironment(look);
      else if (viewer.getEnvironment() !== look.environment) await syncLook();
    }
    // runtime.renderMode.set and runtime.environment.set: the current tab, this mount.
    async function setHostLook(values) {
      const undo = looks.setHost(view(), values);
      viewStyle?.clearBusy();
      if (await applyLook("keep") !== "failed") return;
      undo();
      await restoreLook();
    }
    // A tile clicked in the View style popover, or such a click resumed: the one thing
    // that is a person's pick, and only once its look is on screen. Overtaken, it stays
    // unconfirmed on its tab, or whatever overtook it has dropped it.
    const pickListeners = new Set();
    async function pickStyle(id) {
      const tab = looks.tabOf(view());
      if (!looks.beginPick(tab, id)) return;
      const outcome = await applyLook("keep");
      if (cleanup.isDisposed()) return;
      if (outcome === "failed") {
        looks.cancelPick(tab);
        await restoreLook();
      }
      if (outcome !== "ok" || !looks.commitPick(tab)) return;
      const main = tab === looks.mainView;
      if (main) {
        const scene = id !== "cad" && id !== "cel";
        if (scene) saveEnvironment(id);
        saveRenderMode(scene ? "realistic" : id);
      }
      for (const cb of [...pickListeners]) {
        if (cleanup.isDisposed()) return;
        try { cb({ view: tab, style: id, main }); } catch (e) { console.warn("partforge: view-style pick listener failed", e); }
      }
    }
    // Tell the embedder the starting tab exactly once, synchronously, so a host
    // (partforge-cloud) never has to poll getView() to learn where we opened.
    onViewChange?.(tabsCtl.current());
    const params = { ...part.defaults };

    // The display unit (mm | in): ONE state for this mount, read by the panel's
    // numeric boxes and mm/in switch, measure mode's unit tag, pose mode's readout,
    // the handle chip and custom controls. Display only — params stay millimetres,
    // so a switch changes no parameter and starts no build. Precedence: a carried
    // viewerState decides alone: its units when "mm" | "in", else "mm" (getViewerState
    // leaves "mm" out, so a missing key IS "mm"; reading storage there would let another
    // tab's switch flip this viewer on its next remount). Only with no viewerState at
    // all does the stored preference apply, else "mm". Saved only on a real change (below).
    const units = createUnitsState(viewerState && typeof viewerState === "object"
      ? (isUnitId(viewerState.units) ? viewerState.units : "mm")
      : loadUnits() ?? "mm");

    // Measurement mode: in-scene dims, the two-click snapping model, and
    // reading->controls reveal (a first-click reading flashes every control
    // holding its value). The panel is built later in this function, so
    // revealParams is a late-bound thunk. getReads reads the mesh cache
    // (created further below) lazily. `stage` hosts the snap label: the
    // viewer itself has no stage element to offer.
    let panelRef = null;
    const measureMode = createMeasureMode(viewer, {
      part,
      getContext: () => ({ view: view(), params }),
      revealParams: (keys, focusKey) => panelRef?.revealParams(keys, focusKey),
      getReads: (name) => displayReadsOf(name),
      stage: els.viewer,
      units,
    });
    cleanup.defer(() => measureMode.detach());
    // Annotation mode (spec 2026-08-18): freehand ink over the frozen view,
    // delivered to the host via onAnnotationSend. Wired only when the host
    // passes the sink; the chrome hides the button otherwise (mode = null).
    let annotateMode = null;
    if (onAnnotationSend) {
      annotateMode = createAnnotateMode(viewer, {
        stage: els.viewer,
        getContext: () => ({ view: view(), params }),
        onSend: onAnnotationSend,
      });
      cleanup.defer(() => annotateMode.detach());
      // Annotate and measure both claim canvas pointer input — mutually
      // exclusive, whichever turns on turns the other off.
      cleanup.defer(annotateMode.onModeChange(() => {
        if (annotateMode.isEnabled()) measureMode.setEnabled(false);
      }));
      cleanup.defer(measureMode.onModeChange(() => {
        if (measureMode.isEnabled()) annotateMode.setEnabled(false);
      }));
    }
    // Posing (spec 2026-10-30 inverse kinematics §4): drag a part's declared
    // `handles` on screen and the parameters follow. Created only for a part that
    // declares some, and ALWAYS ON in the normal click mode — no toggle: it stands down
    // while measure, sketch, cutaway or a cached preview is on (syncPoseSuppression
    // below) and a host may switch it off (runtime.pose.setEnabled). Hovering near a
    // limb shows its handles; a press on one drags it; every other press orbits and
    // picks exactly as without posing. Everything the mode does to the app goes through the effects
    // below — the session (pose/pose-session.js) decides, mount only applies:
    //   write    — one drag frame's values, through the animation path's per-frame
    //              write (applyAnimationValues, minus its playback stamp: a pose
    //              write is the user's own edit, and a stale delivery must be
    //              discarded, never shown as best-effort playback);
    //   hold     — no build is DISPATCHED while a drag holds (poseHold gates the
    //              regen loop's missing set); a release kicks exactly one. The
    //              exception is a cheap part (liveRebuild, decided once at hold(true)
    //              from lastBuildMs < LIVE_REBUILD_MS): its stale sub-parts keep
    //              building through the drag, one cycle at a time, always at the
    //              latest params. Those builds are TRANSIENT (cycleTransient): they
    //              draw (a live drag never ghosts, see `ghost` below), and nothing else sees them — no onBuild, no
    //              status, busy or debug line, no export/preview/ready/floor change.
    //              What they drew is `owed` a real build, which the release sends
    //              (from the worker's cache) so the host still sees exactly one;
    //   ghost    — a sub-part the drag made stale (its build reads a pose param, so
    //              no matrix can move it) fades to GHOST_OPACITY and stays put, unless
    //              the drag rebuilds live (then it stays opaque until its new mesh, until
    //              one of its builds runs past LIVE_REBUILD_MS); the
    //              delivery that replaces it lifts the ghost in the same tick it
    //              calls setSubGeometry (applyFreshMeshes), so mesh and opacity land
    //              in one frame and nothing flashes;
    //   commit   — onParamsCommit once per drag that changed something (the session
    //              commits nothing for a drag that ends where it began).
    // poseHold is read by the loop's missingParts wrapper and send (createRegenLoop
    // below) and ONLY there: exportPreview, ready and the busy line keep the real
    // missing set (owed sub-parts included).
    const GHOST_OPACITY = 0.35;
    // The animation-channel opacity each ghost replaced, restored when it lifts: the
    // ghost shares that channel, and writing 1 back would erase a track's fade.
    const ghostReplaced = new Map();
    let poseHold = false;
    let liveRebuild = false; // this drag rebuilds as it goes (set at hold(true), kept to release)
    let liveSlow = false; // a live drag whose builds stopped being cheap: its stale sub-parts ghost after all
    const fadeToGhost = (names) => {
      for (const n of names) {
        if (!ghostReplaced.has(n)) ghostReplaced.set(n, viewer.getSubPartOpacity?.(n) ?? 1);
        viewer.setSubPartOpacity(n, GHOST_OPACITY);
      }
    };
    let holdStart = null; // the params at hold(true): a drag that ends there owes nothing
    let lastBuildMs = null; // data.ms of the last successful generate that built anything
    let cycleTransient = false; // the in-flight dispatch cycle is a mid-drag build (one cycle at a time)
    // The refused full build (skin-drag.js's header). A cage drag is recorded when it first
    // deforms (`cageDrag`: the live params just before that deform, never the base's
    // dispatch record, and whether the build it began from
    // already passed through itself), and stays recorded until an exact build at the live
    // params is shown, a revert, a build error, or a change that is not a drag; reading the
    // skin's deformed set at send time would lose it when a live drag's transient build
    // rebases the cage. The build sent while one is recorded carries `cageCycle` (its start
    // is a handle drag's hold start when there is one). When that build's reply warns that the body passes through itself it is not
    // shown: the keys the drag changed go back to their start values, and one build runs
    // there if their mesh is no longer on screen (revertDragKeys). A drag that began from a pose already
    // bad (its build warned, or the drag check fails at its base pose) is not reverted:
    // the drag did not cause it. The revert's own dispatch is never a cage-drag cycle (it
    // sends at revertVersion, the version the revert wrote), so one release reverts at most
    // once. The drag's commit waits for that answer (pendingCommit, commitParams), so the
    // host sees one commit, with the values shown.
    let cageDrag = null;
    let cageCycle = null;
    let revertVersion = -1;
    let handleDragStart = null; // a released handle drag's start values, for its release build
    let pendingCommit = null;   // { changed, params }: a cage drag's commit, waiting for its build
    let reverting = false;      // mount itself is writing params back: no pending commit fires
    const throughWarned = new Set(); // sub-parts whose last applied delivery passes through itself
    // Sub-parts a progressive batch (meshes-partial) delivered this cycle: a batch carries no
    // warnings, so their verdict waits for the job's final reply (noteThroughWarnings).
    const awaitingWarnings = new Set();
    const owed = new Set(); // sub-parts a transient build made current: the host has not seen them built
    let poseVisible = null; // handle ids shown in this view (null: all), set by updateRelevance
    let poseVisibleKey = null; // poseVisible joined, to tell a real change (syncPoseVisible)
    let poseChipHide = null; // the readout chip's hide, once it exists (a view switch calls it)
    // Per view: the derived keys its shown sub-parts read (pose/handle-views.js), probed once
    // per view and set of shown sub-parts — never per drag frame.
    const poseSourceReads = new Map();
    let poseMode = null;
    // Collisions while posing (pose/pose-collide.js): idle-time indexes and each drag's
    // guard, for a part whose `collisions` block leaves Pose mode on. Created with the
    // fast path below; the session reaches it through these late-bound effects.
    let poseCollide = null;
    let lastDragEnd = null; // the last onDragEnd payload (a test hook)
    const handleIds = part.handles && typeof part.handles === "object" && !Array.isArray(part.handles)
      ? Object.keys(part.handles) : [];
    if (handleIds.length) {
      // Pose mode is detached late in a teardown (cleanups run LIFO, after the panel
      // and loop), and detaching mid-drag cancels the drag. Once disposal has begun
      // every effect is a no-op, so that cancel writes nothing into torn-down state.
      const live = (fn) => (...args) => (cleanup.isDisposed() ? undefined : fn(...args));
      poseMode = createPoseMode(viewer, {
        part,
        orbitControls: viewer.orbitControls,
        getUnits: units.get,
        getParams: () => params,
        write: live((values) => writePoseValues(values)),
        restore: live((snapshot) => writePoseValues(snapshot)),
        commit: live((changed) => commitParams(changed)),
        // A skinned sub-part already shows the drag's pose: it is no ghost.
        staleSubParts: () => viewSubParts(part, view(), params).filter((n) => !isCurrent(n) && !skin.isDeformed(n)),
        ghost: live((names) => {
          // A live drag (liveRebuild) replaces each stale mesh within a frame or two, so
          // fading it only makes the part flicker between ghost and solid: it stays
          // opaque and simply trails the handle by one build. The session still tracks
          // it as ghosted; unghost finds nothing to restore. Once a build of this drag
          // runs past LIVE_REBUILD_MS (liveSlow) the mesh trails by far more, so it fades.
          if (liveRebuild && !liveSlow) return;
          fadeToGhost(names);
        }),
        unghost: live((names) => {
          for (const n of names) {
            const was = ghostReplaced.get(n) ?? 1;
            ghostReplaced.delete(n);
            // An animation track that wrote the channel while ghosted owns it now.
            const now = viewer.getSubPartOpacity?.(n);
            if (now === undefined || now === GHOST_OPACITY) viewer.setSubPartOpacity(n, was);
          }
        }),
        // A cage body's drag must not pass through itself: the skin wraps the collision
        // guard with its validity check (skin-drag.js's validityGuard), so a frame whose
        // pose fails holds at the last clear values, the way a collision stops it, and
        // the release's snap and commit follow. No cage base in view: the collision
        // guard alone, as before.
        collide: (args) => skin.validityGuard(poseCollide?.guardFor(args) ?? null),
        onBlocked: live((pair) => poseCollide?.tint(pair)),
        // The declared lines' lengths in the drag readout (lineReadout, below); a part
        // with no lines passes none, so its drags derive nothing more.
        extraReadout: normalizeLines(part).length ? (p, pressParams) => lineReadout(pressParams) : undefined,
        hold: live((on) => {
          poseHold = !!on;
          // A drag is the user's own edit: it pauses playback the way a slider does,
          // before the first frame writes anything.
          if (poseHold) {
            // Decided once, so the look does not change mid-drag (a slow build
            // during this drag is read by the next one).
            liveRebuild = lastBuildMs != null && lastBuildMs < LIVE_REBUILD_MS;
            liveSlow = false;
            holdStart = { ...params };
            handleDragStart = null;
            animCtl?.notifyUserEdit();
            return;
          }
          liveRebuild = false;
          liveSlow = false;
          endLineDrag(); // a cancelled drag fires no onDragEnd: its drift tints go here too
          // Back where it began (a cancel's restore, a drag returned to its start):
          // what the transient builds drew is what the host last saw built.
          if (owed.size && holdStart && Object.keys({ ...params, ...holdStart }).every((k) => Object.is(params[k], holdStart[k]))) owed.clear();
          handleDragStart = holdStart; // where this drag began, for its release build's cycle
          holdStart = null;
          // Release (or revert): mark the params dirty and dispatch now — the one
          // build the drag owes. The debounce timer onParamChange arms finds the
          // cycle in flight and is absorbed. A skinned mesh stays on screen until
          // that build replaces it, as a slider release leaves it (an ordinary
          // change would put the exact base, the pose before the drag, back first).
          const skinned = skin.anyDeformed();
          // A cage drag a transient build rebased is still a drag: its record must reach the
          // release build (see cageDrag), which the ordinary change would clear.
          onParamChange({ interactive: skinned || cageDrag !== null });
          if (skinned) skin.endDrag();
          loop.kick();
          takeProbeData();
        }),
        visibleHandles: () => poseVisible ?? handleIds,
        // a handle's `showOn`: the sub-part the hover tooltip's pick found under the mouse
        hoveredSubPart: () => hover.hoveredSubPart?.() ?? null,
        // the resting cue waits out the opening view's autoplay (animCtl is assigned
        // below; the cue first asks once a build is on screen)
        cueBlocked: () => !!animCtl?.openingAutoplay(),
        // ...and never shows over any playing animation
        animating: () => { const st = animCtl?.runtime.state().status; return st === "playing" || st === "intro"; },
      });
      cleanup.defer(() => poseMode.detach());
      // Pins are viewer state, carried across a remount (getViewerState().pose).
      // Only ids naming a handle this part still declares come back.
      const carriedPins = viewerState?.pose?.pins;
      if (Array.isArray(carriedPins)) {
        poseMode.setPins(carriedPins.filter((id) => {
          const pin = typeof id === "string" ? parsePinId(id) : null;
          return pin != null && Object.hasOwn(part.handles, pin.handleId);
        }));
      }
      // Measure, sketch and cutaway claim canvas pointer input, and a cached preview
      // has no live limbs: while any is on, posing hides and stands down; when the last
      // goes off it comes back. Pulled from the modes' own state, so nothing is turned
      // off on posing's account.
      const syncPoseSuppression = live(() => poseMode.setSuppressed(
        previewGate.isActive() || measureMode.isEnabled() || (annotateMode?.isEnabled() ?? false) || !!viewer.cutawayEnabled?.()));
      syncPoseSuppression();
      cleanup.defer(measureMode.onModeChange(syncPoseSuppression));
      if (annotateMode) cleanup.defer(annotateMode.onModeChange(syncPoseSuppression));
      cleanup.defer(viewer.onCutawayChange?.(syncPoseSuppression) ?? (() => {}));
      cleanup.defer(previewGate.onChange(syncPoseSuppression));
    }
    // Release pins sits in the viewbar while pins exist and posing is live.
    const poseChrome = poseMode
      ? attachPoseControls(viewer, poseMode, { viewbar: els.viewer.querySelector("#viewbar") }, { tooltip })
      : null;
    // A generic handle's drag values, live, in the viewbar's readout slot (measure's spot).
    const poseReadout = poseMode ? attachDragReadout(poseMode, { viewbar: els.viewer.querySelector("#viewbar") }) : null;
    if (poseReadout) cleanup.defer(() => poseReadout.detach());
    // There is no Pose toggle any more: a host page that still carries a #pose button
    // (written for the toggle) gets it hidden; dispose hands it back as it was.
    if (els.chrome.pose) {
      const wasHidden = els.chrome.pose.hidden;
      els.chrome.pose.hidden = true;
      cleanup.defer(() => { els.chrome.pose.hidden = wasHidden; });
    }
    if (poseChrome) cleanup.defer(() => poseChrome.detach());
    const annotateChrome = attachAnnotateControls(viewer, annotateMode, {
      annotate: els.chrome.annotate,
    }, { tooltip, escapeScope: els.viewer });
    cleanup.defer(() => annotateChrome.detach());
    // Sketch owns the top of the stage: the toolbar replaces the viewbar while
    // the mode is on (spec 2026-08-27). Restore honors whatever hidden state
    // the host had set before entering. Attached only when annotateMode
    // exists — a mode-less mount (no onAnnotationSend) has nothing for the
    // toolbar to drive.
    if (annotateMode) {
      const sketchToolbar = attachSketchToolbar(annotateMode, {
        stage: els.viewer, tooltip, send: annotateSend,
      });
      cleanup.defer(() => sketchToolbar.detach());
      // Chrome the sketch toolbar stands in for while the mode is on. #viewbar
      // because the toolbar carries its own tools; the view tabs because the
      // toolbar floats in THEIR slot — both are the stage's top centre — and the
      // two are not the same width, so a part with several views left its tabs
      // peeking out either side (78px each side for a five-view part on a
      // 1400px stage). The toolbar paints over them at z 20, so this was only
      // ever about what shows.
      //
      // Each element remembers whatever hidden state the host had set and gets
      // it back on exit, rather than being forced visible: a host with its own
      // reason to hide either one must see that reason survive a round-trip.
      //
      // `hidden` is set for the semantics AND `display` inline for the effect.
      // The property alone is not enough: app.css gives both the viewbar and the
      // tab pill an author-origin `display`, which beats the UA's [hidden] rule
      // — #viewbar[hidden] already carries an explicit rule for exactly that.
      // A rule cannot fix the tabs the same way, because a host that restyles
      // the pill under its own id (partforge-cloud's `#viewer #part`) outranks
      // anything this framework could ship, so the hide rides on the element
      // itself for the same reason view-tabs.js's nowrap does.
      const sketchHides = [els.viewer.querySelector("#viewbar"), els.tabs]
        .filter(Boolean)
        .map((el) => ({ el, wasHidden: false, wasDisplay: "" }));
      cleanup.defer(annotateMode.onModeChange(() => {
        // setEnabled early-returns when the mode is unchanged, so this only ever
        // runs on a real transition and the saved state cannot be overwritten
        // with the state we just imposed.
        const on = annotateMode.isEnabled();
        for (const entry of sketchHides) {
          if (on) {
            entry.wasHidden = entry.el.hidden;
            entry.wasDisplay = entry.el.style.display;
            entry.el.hidden = true;
            entry.el.style.display = "none";
          } else {
            entry.el.hidden = entry.wasHidden;
            entry.el.style.display = entry.wasDisplay;
          }
        }
      }));
    }
    // Orientation cube (and the view style button). Generated chrome — no host markup
    // declares it, so an embedder gets it for free. The projection is restored
    // BEFORE any framing happens so a remount into ortho frames once instead of
    // framing in perspective and then visibly re-framing.
    //
    // The projection is AUTOMATIC (viewer.js's tweenCameraTo): orthographic
    // only on a face view, so it is not a preference and is not persisted —
    // a page reload opens in perspective. What IS restored is a carried
    // viewerState, because a host that remounts per edit (partforge-cloud)
    // would otherwise drop the user out of the face view they were in. Only
    // when the carried camera is itself a face view, though: an orthographic
    // state carried with a free-orbit camera (an older host's token, from
    // when projection was a manual toggle) comes back perspective. The camera
    // itself lands later (showView); setCameraState re-arms the ortho view on
    // it, so the first rotation still returns to perspective.
    viewer.setProjection(
      viewerState?.projection === "orthographic" && isFaceAlignedState(viewerState.camera)
        ? "orthographic"
        : "perspective",
    );
    // Carried display overrides, pruned for THIS part (materials/overrides.js):
    // a renamed sub-part's entry goes, and an appearance key that now equals the
    // authored value goes — which is how an owner's saved change self-cleans
    // after the remount that applied it. Restored before the first showView so
    // the first frame already draws the override, hidden pieces included.
    for (const [name, override] of Object.entries(pruneOverrides(viewerState?.display, part))) {
      viewer.setSubPartDisplay(name, override);
    }
    // Chrome drawn straight on the backdrop (the rail toggle) needs a surface of its
    // own over a scene's photo: app.css keys that on this attribute.
    const markScene = () => els.viewer.toggleAttribute("data-pf-scene", viewer.getRenderMode() === "realistic");
    const offScene = viewer.onRenderModeChange(markScene);
    cleanup.defer(() => { offScene(); els.viewer.removeAttribute("data-pf-scene"); });
    // The opening tab's look, requested HERE rather than on the first accepted
    // build: every mount has a fresh renderer, so the environment loads again, and
    // starting now runs that alongside the build instead of showing CAD until the
    // build lands and only then waiting on the assets (a CAD flash on every edit
    // for a host that remounts per edit). Nothing needs a part yet — unbuilt
    // sub-parts compile when first shown, and showAssembly brings the ground to the
    // part when it arrives. While it loads the viewer reports it pending, which is
    // what getViewerState carries; a later look supersedes it, and a failed load
    // settles to CAD. Cel has no assets to load, only its programs to compile, and
    // comes back the same way.
    syncLook();
    const viewcube = attachViewcubeControls(viewer, { stage: els.viewer });
    cleanup.defer(() => viewcube.detach());
    // The view style button + popover (the style grid). With a #viewbar
    // (looked up the same way sketchHides does) it joins the bottom toolbar's
    // appearance group, before #theme behind a divider, and its popover
    // closes when the bar hides (Sketch). Without one it falls back to the
    // cube's bottom-right corner, in the stack, hiding with the cube. It is
    // a #viewbar child, so --pf-viewbar-clear below measures it for free (the
    // bar grows wider, not taller).
    // The Parts seam (view-style-controls.js), shared with the selection
    // popover below; an older popover ignores it.
    const partsSeam = {
      list: () => subPartRows(part, { view: view(), params, overrides: viewer.getDisplayOverrides?.() ?? {} }),
      setDisplay: (name, patch) => viewer.setSubPartDisplay(name, patch),
      clear: (opts) => viewer.clearSubPartDisplay(opts),
      onChange: (cb) => viewer.onDisplayChange?.(cb) ?? (() => {}),
      onViewChange: (cb) => { viewChangeListeners.add(cb); return () => viewChangeListeners.delete(cb); },
      getState: (name) => viewer.getSubPartDisplayState(name),
    };
    viewStyle = attachViewStyleControls(viewer, {
      stage: els.viewer,
      toolbar: els.viewer.querySelector("#viewbar"),
      anchor: viewcube.element,
      parts: partsSeam,
      pick: pickStyle,
      loading: () => (viewer.isRealisticPending?.() || viewer.isCelPending?.() ? looks.lookOf(view()).style : null),
    }, { tooltip });
    cleanup.defer(() => viewStyle.detach());
    // The selection popover (spec 2026-10-14): opened by the picker below,
    // following the held pick marker. Only with onPick, and only for a host
    // that passed the option as an object.
    const selectionOpt = onPick && selectionPopover && typeof selectionPopover === "object"
      ? { slot: selectionPopover.slot === true, controls: selectionPopover.controls !== false } : null;
    let selPopover = null;
    let spotPanel = null; // the popover's controls region while one is built (spec 2026-11-06 §4)
    const spotPieceKeys = new Map(); // sub-part -> the keys its last live delivery was built from
    const revealListeners = new Set(); // handle.selection.onReveal: "More in the panel" under a host pane lease
    cleanup.defer(() => revealListeners.clear());
    let pendingSelection = null; // a carried selection waiting for its marker's first anchor
    // The marker's anchor is in canvas px; the popover lives in the stage.
    const toStage = (a) => {
      if (!a) return null;
      const s = els.viewer.getBoundingClientRect();
      const c = viewer.domElement.getBoundingClientRect();
      return { x: a.x + c.left - s.left, y: a.y + c.top - s.top, visible: a.visible !== false };
    };
    // Pose mode's readout chip (pose/readout-chip.js): after a generic handle's drag, the
    // values by the handle, editable for exact numbers (written as a slider writes them,
    // one commit), or the pin hint when a pin held the drag.
    const poseChip = poseMode
      ? attachReadoutChip(viewer, poseMode, { stage: els.viewer }, { part, getParams: () => params, apply: (values) => writeChipValues(values), toStage, getUnits: units.get })
      : null;
    if (poseChip) {
      poseChipHide = () => poseChip.hide();
      cleanup.defer(() => poseChip.detach());
    }
    // A unit change: remember it, redraw a live drag readout in the new unit, and
    // hide the values chip (its numbers were typed in the old one).
    viewer.setFloorUnits?.(units.get());
    cleanup.defer(units.onChange((u) => {
      saveUnits(u);
      viewer.setFloorUnits?.(u);
      poseMode?.refreshReadout?.();
      poseChipHide?.();
    }));
    if (selectionOpt) {
      // The clicked spot's controls: up to SPOT_CAP of the keys its face (else its piece)
      // was built from, as bare rail rows (a key a handle drags is offered here too).
      // The rail is made visible first where partforge can (the narrow layout's
      // pane, a collapsed rail, an overlay drawer); a host that owns the pane or
      // docks the rail is told instead, since only it can show the rows.
      const revealInRail = (keys) => {
        const paneShown = paneTabs.showPane("rail");
        const railShown = railChrome.reveal();
        panelRef?.revealParams(keys, keys[0]);
        if (!paneShown || !railShown) for (const cb of [...revealListeners]) cb({ keys });
      };
      let schemaKeys = null; // the schema's control keys in panel order (the schema never changes)
      const spotControls = {
        build(container, { subPart, hit }) {
          let derived = {};
          try { derived = resolveDerived(part, params); } catch { /* derived stays {} */ }
          const faceKeys = faceKeysOf(viewer.getSubOrigins?.(subPart) ?? null, hit);
          schemaKeys ??= controlNodes(buildTree(desugar(part.parameters))).map((n) => n.key);
          // The piece's keys are a set (sorted); the fallback takes them in the panel's order.
          const pieceSet = new Set(spotPieceKeys.get(subPart) ?? subPartParamKeys(part, view(), params, displayReadsOf, subPart));
          const pieceKeys = [...schemaKeys.filter((k) => pieceSet.has(k)), ...[...pieceSet].filter((k) => !schemaKeys.includes(k))];
          // The rail's relevance pass has run for these params (and on every delivery).
          const relevant = lastRelevant ?? recordedRelevantKeys(part, view(), params, displayReadsOf);
          const drawable = new Set(schemaKeys.filter((k) => relevant === RELEVANT_ALL || relevant.has(k)));
          const { keys, more } = resolveSpotKeys({ faceKeys, pieceKeys, drawable });
          if (!keys.length) return null;
          const sub = buildControls(container, part.parameters, params, () => {
            animCtl?.notifyUserEdit();
            panelRef?.syncValues(keys);
            onParamChange();
          }, onParamsCommit
            ? (changed) => onParamsCommit({ changed, params: { ...params } })
            : undefined,
          { fontCatalog, imageCatalog, onAssetUpload,
            declaredSource: declaredSourceLookup(part, params),
            files, panelState: null, bare: true, only: new Set(keys), units });
          sub.refresh({ relevant, derived });
          spotPanel = sub;
          if (more) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "pf-selection-more";
            btn.textContent = "More in the panel";
            btn.addEventListener("click", () => revealInRail(keys));
            container.append(btn);
          }
          return { dispose() { if (spotPanel === sub) spotPanel = null; sub.dispose(); } };
        },
      };
      selPopover = attachSelectionPopover({
        stage: els.viewer, canvas: viewer.domElement, slot: selectionOpt.slot, parts: partsSeam,
        renderThumb: viewer.renderMaterialThumbnail ? (id, display) => viewer.renderMaterialThumbnail(display, { size: 96 }) : null,
        getSaveState: () => viewStyle.getSaveState?.() ?? "screen-only",
        // Every close lets the marker go. Its null anchor arrives with the
        // popover already closed, so the listener below ignores it.
        onClosed: () => viewer.releaseFlashPoints?.(),
        // Converted at every placement, not once per anchor: the canvas can
        // move within the stage (a dock inset) with no new anchor arriving.
        toStage,
        controls: selectionOpt.controls ? spotControls : null,
      });
      cleanup.defer(() => selPopover.detach());
      cleanup.defer(viewer.onFlashAnchorChange?.((a) => {
        if (pendingSelection && a) {
          const carried = pendingSelection;
          pendingSelection = null;
          // Straight onto the carried page: one slot report, not open-then-collapsed.
          // A refusal lets go of the marker restoreCarriedSelection lit and held.
          if (!selPopover.open({ subPart: carried.subPart, anchor: a, page: carried.page })) viewer.releaseFlashPoints?.();
          return;
        }
        if (!selPopover.isOpen()) return;
        if (!a) { selPopover.close("gone"); return; }
        selPopover.setAnchor(a);
      }) ?? (() => {}));
      const closeGone = () => selPopover.close("gone");
      viewChangeListeners.add(closeGone);
      cleanup.defer(() => viewChangeListeners.delete(closeGone));
      // A mode that claims the canvas closes it (measureMode and annotateMode
      // are both created above).
      cleanup.defer(measureMode.onModeChange(() => { if (measureMode.isEnabled()) selPopover.close("gone"); }));
      if (annotateMode) cleanup.defer(annotateMode.onModeChange(() => { if (annotateMode.isEnabled()) selPopover.close("gone"); }));
      // A pose drag moves the part out from under the popover's marker.
      if (poseMode) cleanup.defer(poseMode.onHoverChange(() => { if (poseMode.isDragging() && !cleanup.isDisposed()) selPopover.close("gone"); }));
    }
    // setHidden takes one boolean, and there are two independent reasons to hide
    // the cube: Sketch mode (below) and a crowded transport bar (wired into the
    // animation controls further down). Applied straight, whichever fires last
    // would win — leaving Sketch would reveal a cube that crowding still wants
    // gone. Track a flag per reason and OR them through one place, the
    // syncHoverSuppression precedent below.
    let cubeHiddenForSketch = false;
    let cubeHiddenForCrowding = false;
    const syncViewcubeHidden = () =>
      viewcube.setHidden(cubeHiddenForSketch || cubeHiddenForCrowding);
    // Sketch freezes the view on purpose: ink is stored in screen space and is
    // meaningful only against the pose it was drawn over. A live camera control
    // on top of that — orbit OR a projection swap — invalidates the drawing.
    if (annotateMode) {
      cleanup.defer(annotateMode.onModeChange(() => {
        cubeHiddenForSketch = annotateMode.isEnabled();
        syncViewcubeHidden();
      }));
    }
    // Publish the viewbar's vertical claim so chrome.css can stack the cube on
    // top of it without hardcoding a height that cutaway/measure/annotate
    // action rows can change. A hidden bar (ours or a host stylesheet's)
    // claims 0 — stage-clear.js has the why; the observer fires on the hide
    // itself, since the bar's box goes to zero.
    cleanup.defer(observeViewbarClear(els.viewer, els.viewer.querySelector("#viewbar")));
    // escapeScope: cutaway's Flip/Reset buttons are canvas SIBLINGS inside
    // #viewbar, not descendants of the canvas — attaching Escape to
    // viewer.domElement alone would leave a guarded Escape from those buttons
    // dead. els.viewer (the stage) is a shared ancestor of both, so Escape
    // bubbles up from either.
    const measureChrome = attachMeasureControls(viewer, measureMode, {
      measure: els.chrome.measure,
    }, { tooltip, escapeScope: els.viewer });
    cleanup.defer(() => measureChrome.detach());
    const cutawayChrome = attachCutawayControls(viewer, {
      cutaway: els.chrome.cutaway,
    }, { tooltip, escapeGuard: () => measureMode.isEnabled() || (annotateMode?.isEnabled() ?? false) });
    cleanup.defer(() => cutawayChrome.detach());
    // Suppress the always-on hover tooltip while measure or annotate is active, or
    // while a pose dot is hovered or pressed — measure's highlight + dims take the
    // pointer; annotate's overlay canvas takes it entirely; a pose handle does while
    // the pointer is on it (between handles, the tooltip names the feature as ever).
    const syncHoverSuppression = () =>
      hover.setSuppressed(previewGate.isActive() || measureMode.isEnabled() || (annotateMode?.isEnabled() ?? false) || (poseMode?.claimsHover() ?? false));
    cleanup.defer(measureMode.onModeChange(syncHoverSuppression));
    if (annotateMode) cleanup.defer(annotateMode.onModeChange(syncHoverSuppression));
    if (poseMode) cleanup.defer(poseMode.onHoverChange(syncHoverSuppression));
    cleanup.defer(previewGate.onChange(syncHoverSuppression));
    // Deferred AFTER the cutaway/measure/annotate chrome attached, so at dispose
    // (LIFO) the gate hands the buttons back before those controls restore the
    // host's own attributes.
    cleanup.defer(() => previewGate.end());

    // Current selection context for the pickers: the active view + live params +
    // derived values. Shared by every pick mode below.
    const getContext = () => {
      let derived = {};
      // A throwing derive must not crash the pick flow — proceed without derived context.
      try { derived = resolveDerived(part, { ...part.defaults, ...params }); } catch { /* derived stays {} */ }
      return { view: view(), params, derived, readsOf: (name) => displayReadsOf(name) };
    };

    // Click-to-select. Precedence (one click listener is ever live): the programmatic
    // onPick option, else the ?pick clipboard toggle, else the ?pickserver client.
    let picker = null;      // { setActive, detach } — armed permanently for onPick
    let pickToggle = null;  // { detach }
    let pickClient = null;  // { detach }
    if (onPick) {
      picker = attachPicker(viewer, {
        part, getContext,
        // Measure mode claims canvas clicks for pinning dimensions, so while it
        // is on a click must not ALSO select-and-flash (hosts turn picks into
        // chat chips — one click was doing both). Same idea as the hover
        // suppression above, but pull-based: checked per click, nothing to
        // resync on mode changes. The ?pick/?pickserver harnesses below are
        // deliberately not guarded — one is armed by an explicit dev toggle,
        // the other per agent request.
        // A press that grabbed a pose handle claims its click (a pin toggle or the end
        // of a drag), so it never also picks: takeClick() answers once, and comes
        // first so the claim is spent on this click even when another guard is up.
        // The host's picking switch is OR'd in after it, and holds onMiss off too,
        // so a background click leaves an open popover alone.
        suppressed: () => (poseMode?.takeClick() ?? false) || !pickingOn || previewGate.isActive() || measureMode.isEnabled() || (annotateMode?.isEnabled() ?? false),
        // A click on the background, past the part, puts the selection away.
        onMiss: () => { if (selPopover?.isOpen()) selPopover.close("clear"); },
        onPick: (selection, anchor, hit) => {
          onPick({
            selection,
            label: selection.feature?.label ?? part.parts[selection.subPart]?.label ?? selection.subPart,
            prompt: formatSelection(selection, { style: "prompt" }),
            token: formatSelection(selection, { style: "token" }),
            // Where the marker is on the canvas, in CSS px from its top-left, so
            // a host can put its own UI beside the dot on the first frame rather
            // than a round trip later.
            anchor,
          });
          // After the host has its chip: open at the spot, and keep the marker.
          if (selPopover && selPopover.open({ subPart: selection.subPart ?? null, anchor, hit })) {
            viewer.holdFlashPoint?.();
          } else if (selPopover?.isOpen()) {
            // A pick it cannot show (slot-less, no listed sub-part) moves on from
            // the open one rather than leaving it, and its held dot, behind.
            selPopover.close("dismiss");
          }
        },
      });
      cleanup.defer(() => picker.detach());
      picker.setActive(true);
    } else if (qs.has("pick")) {
      pickToggle = attachPickToggle(viewer, { part, getContext });
      cleanup.defer(() => pickToggle.detach());
    } else if (qs.has("pickserver")) {
      // Agent-driven mode: arm the picker only when the local pick-server asks for a
      // click. `?pickserver&picktoken=<token>` or `?pickserver=http://host:port&picktoken=…`.
      // The URL is attacker-suppliable (anyone can hand the user a link), so a
      // non-loopback target is refused rather than honoured — otherwise every click,
      // with its live parameter values, would stream to a remote host.
      const serverUrl = resolvePickServerUrl(qs.get("pickserver"), {
        onReject: (raw) => console.warn(
          `partforge: ignoring non-loopback ?pickserver=${raw} — using ${PICK_SERVER_DEFAULT_URL}`,
        ),
      });
      const token = qs.get("picktoken") || "";
      pickClient = createPickRequestClient({ serverUrl, token, viewer, part, getContext });
      cleanup.defer(() => pickClient.detach());
    }

    // Declared lines (a rope, a cable) drawn as tubes beside the sub-parts, re-meshed on the
    // main thread from derive alone: a line never rebuilds a sub-part. Only a part with a
    // `lines` block gets the scene; any other pays nothing. `lineView` is the view the scene
    // last drew in, so showView updates it on a view switch (and the first show) only — a
    // param change updates it once, at the end of applyParamChange, from that change's own
    // memoized derive.
    const lineScene = normalizeLines(part).length ? createLineScene(viewer, part) : null;
    let lineView = null;
    // A cached preview's own tubes (decodePreviewGlb's `lines`), drawn in place of a solve
    // while the preview is on screen: its sub-parts sit at the FILE's params, which need not
    // be the live ones. Dropped when the live build lands or a param changes.
    let previewLines = null;
    if (lineScene) {
      cleanup.defer(() => lineScene.dispose());
      cleanup.defer(previewGate.onChange((active) => {
        if (active || !previewLines) return;
        previewLines = null;
        if (lineView === view()) updateLines();
      }));
    }
    function updateLines() {
      if (!lineScene) return;
      if (previewLines && previewGate.isActive()) { lineScene.draw(previewLines); return; }
      let d = {};
      try { d = resolveDerived(part, params); } catch { /* each line reads as unreadable */ }
      lineScene.update(view(), d);
    }
    // While a handle drags: each line's length and its drift since the press, in the drag
    // readout, and a line whose drift passes the part's lineDrift bound tinted. The first
    // call of a drag (a new pressParams) reads the lines at the press, one derive; every
    // later frame reads the scene's own readings, which the frame's write just updated.
    // Nothing while the view's lines are not shown.
    let linePress = null; // { pressParams, readings, bound } for the drag under way
    function lineReadout(pressParams) {
      if (!lineScene || lineView !== view()) return [];
      if (linePress?.pressParams !== pressParams) {
        let d = {};
        try { d = resolveDerived(part, pressParams); } catch { /* each line reads as unreadable */ }
        linePress = { pressParams, readings: lineReadings(part, view(), d), bound: lineDriftBound(part, view()) };
      }
      lineScene.dragLimits(linePress.readings, linePress.bound);
      return lineScene.readout(linePress.readings);
    }
    // The drag is over (released or cancelled): every drift tint goes.
    function endLineDrag() {
      if (!linePress) return;
      linePress = null;
      lineScene?.dragLimits(new Map(), null);
    }

    let framedView = null; // the view the camera was last framed to (null until first show)
    let cameraRestored = false; // saved camera applied once, on the first frame after load
    let partialView = null;        // the view whose first build is shown in batches (showPartial)
    let partialCameraKept = false; // that build must not reframe on completion
    // Sub-parts whose mesh on screen is a two-stage delivery's PROVISIONAL stage (the
    // pieces of a union of implicit bodies, concatenated — case "meshes-provisional").
    // Never current, never cached; no capture runs while one of the view's is shown.
    // Maps each such sub-part to the exact mesh it replaced on screen ({ payload, frame,
    // delivered } — lastExact's record), or null when there was none (a first build).
    // If the union never lands — the job errors, or its final is discarded as stale —
    // revertProvisional puts that exact mesh back. With nothing to put back the sub-part
    // stays flagged (captures keep refusing) and missing until a later build lands:
    // clearing the flag would let the overlapping shells be read as exact.
    const provisional = new Map();
    // name -> the payload of the last exact mesh setSubGeometry drew for it.
    const lastExact = new Map();
    let staleView = null;          // a view framed on stale meshes (a switch to a view that must rebuild)
    let staleCameraKept = false;   // the user moved the camera since: its rebuild must not reframe
    let cutawayRestored = false; // a carried cutaway, applied once — after any preview, never on one
    let selectionRestored = false; // a carried selection, tried once, after the camera
    function restoreCarriedSelection() {
      selectionRestored = true;
      const c = viewerState?.selection;
      if (!selPopover || !c || !Array.isArray(c.point) || c.point.length !== 3 || !c.point.every(Number.isFinite)) return;
      const subPart = typeof c.subPart === "string" ? c.subPart : null;
      if (subPart !== null && !partsSeam.list().some((r) => r.name === subPart && r.inView)) return;
      pendingSelection = { subPart, page: c.page === "appearance" ? "appearance" : "spot" };
      viewer.flashPoint(c.point);
      // hold() publishes the marker's anchor synchronously; the listener opens us.
      if (!viewer.holdFlashPoint?.()) pendingSelection = null;
    }

    // Per-sub-part cache-validity tracker (Layer 1): view/version/caching change over
    // time, so they're passed as getters; params is a stable in-place-mutated object.
    const cache = createMeshCache(viewer, {
      params,
      getView: view,
      getParamsVersion: () => loop.version(),
      isCaching: () => cachingOn,
    });
    const isCurrent = cache.isCurrent;
    // Recorded reads for DISPLAY consumers (panel dimming, pickers, measure,
    // controlsFor). A mesh the cache stamped every-param (its reply carried no
    // reads) answers every param key, so the ladder never falls back to the
    // probe for it; only a sub-part with no stamp at all gets the prediction.
    // (cache.readsOf itself keeps null for both — the pose fast path needs that.)
    const displayReadsOf = (name) => cache.readsOf(name) ?? (cache.hasStamp(name) ? new Set(Object.keys(params)) : null);
    // A sub-part a transient (mid-drag) build made current still awaits the real build
    // the host sees: it counts as missing, and as unsettled to export and the floor.
    const isSettled = (n) => isCurrent(n) && !owed.has(n);
    const missingParts = () => viewSubParts(part, view(), params).filter((n) => !isSettled(n));
    // What the loop is told is missing (the pose hold's answer), without the cage revert
    // its kick runs first: whenSettled reads it too, and must change nothing.
    const loopMissingParts = () => (!poseHold ? missingParts()
      : liveRebuild ? viewSubParts(part, view(), params).filter((n) => !isCurrent(n)) : []);

    // The regenerate state machine (ready gating / debounce / stale-redo) lives in
    // regen-loop.js; this send callback is the one place a build job is dispatched.
    // Routing is per SUB-part: the missing set splits by backend and each group goes
    // to its own worker in parallel, so a mixed part previews its plain sub-parts at
    // Manifold speed while only the OCCT-routed ones wait. The return value is
    // the job count — the loop holds the cycle open until every group has replied.
    // Each dispatched sub-part remembers the { view, params } its job was sent with
    // (`dispatched`): the frames the realistic look reads must describe the geometry
    // that job builds, and a delivery shown during playback was built at params the
    // live ones have already left (see recordFrames). One cycle is in flight at a time,
    // so a sub-part's entry is its in-flight job's until the cycle's last reply.
    const dispatched = new Map(); // sub-part -> { view, params } its latest job was sent with
    let updateRelevance = () => {}; // assigned once the panel exists; message handlers call it
    let lastRelevant = null; // what updateRelevance last computed (every param, view and delivery change)
    const loop = createRegenLoop({
      // A pose drag holds every dispatch until release (see the pose mode block),
      // unless it rebuilds live: then only the sub-parts it made stale, never `owed`
      // ones (a transient build already drew them at these params).
      // Asked once per kick, just before a dispatch: a slider drag holding a cage pose the
      // drag check refused puts its params back to the last valid pose first, so the pause
      // build never goes out at a pose the body cannot take (revertHeldCagePose).
      missingParts: () => {
        if (!poseHold) revertHeldCagePose();
        return loopMissingParts();
      },
      onKick: () => settleIfIdle(),
      send: (missing) => {
        // Flagged at dispatch, read by this cycle's replies: the loop sends the next
        // cycle only after this one's last reply, so the flag travels with its jobs.
        cycleTransient = poseHold;
        cageCycle = null;
        // A batch left unanswered by an outdated cycle has no verdict: read as clean.
        for (const n of awaitingWarnings) throughWarned.delete(n);
        awaitingWarnings.clear();
        if (!cycleTransient) {
          if (cageDrag && revertVersion !== loop.version()) cageCycle = { ...cageDrag, start: handleDragStart ?? cageDrag.start };
          handleDragStart = null;
        }
        const at = { view: view(), params: { ...params } };
        for (const n of missing) dispatched.set(n, at);
        if (!cycleTransient) {
          const needed = viewSubParts(part, view(), params);
          // for the overlay; this build reports the poses repaired in its own cycle.
          lastGen = { skipped: needed.length - missing.length, rebuilt: missing.length, posed: pendingPosed.size };
          pendingPosed.clear(); // consumed — never counted against a second build
          ui.showBusy("generating");
        }
        const backends = backendPolicy.backendsFor(params);
        let jobs = 0;
        for (const backend of ["manifold", "occt"]) {
          const subparts = missing.filter((n) => (backends[n] ?? "manifold") === backend);
          if (subparts.length === 0) continue;
          // A two-stage delivery's provisional stage would be dropped during a pose drag
          // (case "meshes-provisional") and is pointless under playback: ask for none. A
          // release's build counts too: the deformed mesh is already on screen, and the
          // stage would only delay the exact one.
          const noStage = skin.isDragging() || skin.anyDeformed() || lastAnimApplyVersion === loop.version();
          service.send({ type: "generate", subparts, view: view(), params, cache: cachingOn, cacheBudget: cacheBudgetBytes, ...(progressiveBuild ? { progressive: true } : {}), ...(noStage ? { provisional: false } : {}) }, backend);
          jobs++;
        }
        return jobs;
      },
    });
    cleanup.defer(() => loop.dispose());

    // runtime.whenSettled(): resolves at the first moment the loop is idle (no reply owed,
    // no kick armed) — true when nothing the loop would build is missing for the view on
    // screen at the live params, false when it went idle with something missing (a build
    // error) or the mount was disposed. settleIfIdle runs after every kick (the loop's
    // onKick, a debounce's included) and after every worker message has been handled
    // (so a stale reply's re-kick has already gone out). Two waits are not idle although
    // the loop is: before the first build has an outcome (the kernel has not announced
    // itself, so the loop has sent nothing), and while a STEP import's tessellation is
    // outstanding (its import-meshes kicks the retry).
    const settleWaiters = [];
    function settleIfIdle() {
      if (!settleWaiters.length || !loop.isIdle() || importMeshState === "requested") return;
      const missing = loopMissingParts();
      if (missing.length && !readySettled) return;
      // A provisional stage still on screen is not exact geometry, whatever the loop says.
      const exact = missing.length === 0 && !viewSubParts(part, view(), params).some((n) => provisional.has(n));
      for (const resolve of settleWaiters.splice(0)) resolve(exact);
    }
    function whenSettled() {
      if (cleanup.isDisposed()) return Promise.resolve(false);
      return new Promise((resolve) => { settleWaiters.push(resolve); settleIfIdle(); });
    }
    cleanup.defer(() => { for (const resolve of settleWaiters.splice(0)) resolve(false); });

    // The fast path's and the skin's build probes: they share the live one, and read the part's
    // `data` once it has been resolved here (probe-data.js). Taken up between handle drags, never during one: a
    // handle's guard is chosen when it is pressed, so a base made mid-drag would have none.
    const probeData = createProbeData(part, { params, getParamsVersion: () => loop.version(), onReady: () => takeProbeData() });
    cleanup.defer(() => probeData.dispose());
    function takeProbeData() {
      if (poseHold || !probeData.take()) return;
      fastPath.dataArrived();
      skin.dataArrived();
    }

    // Pose fast path (Layer 0): a param edit that only re-poses a sub-part is
    // repaired synchronously in the viewer — no debounce, no worker job.
    const fastPath = createPoseFastPath(part, viewer, cache, {
      params, getView: view, getParamsVersion: () => loop.version(), probe: probeData.probe,
    });
    if (poseMode) {
      const pc = createPoseCollide({
        part, viewer, fastPath, getView: view, getParams: () => params,
        isLive: () => !!poseMode.isLive?.(), frameOf: (n) => cache.frameOf(n), createHighlight: createFeatureHighlight,
      });
      if (pc.enabled) {
        poseCollide = pc;
        cleanup.defer(() => pc.dispose());
        cleanup.defer(poseMode.onModeChange?.(() => { if (poseMode.isLive?.()) pc.refresh(); }) ?? (() => {}));
      }
      cleanup.defer(poseMode.onDragEnd?.((e) => { lastDragEnd = e; endLineDrag(); }) ?? (() => {}));
    }

    // Pose drag (skin/skin-drag.js): a slider input that moves only the k.implicit
    // frames deforms the last exact mesh in place (no job); the exact build goes out on
    // release or after SKIN_PAUSE_MS without input. Every setSubGeometry below either
    // records the delivery as a skin base or forgets the old one.
    const skin = createSkinDrag(part, viewer, {
      params, getView: view, getParamsVersion: () => loop.version(), probe: probeData.probe,
    });
    let lastSkinInputAt = 0; // Date.now() of the last slider input that skinned
    // The params as the last change left them: where a cage drag that begins with the next
    // interactive change began (skin.deform's `before`).
    let paramsBefore = { ...params };

    // ?debug: how the in-view meshes were delivered, e.g. "3 canonical / 1 posed".
    const frameSummary = () => {
      const n = { canonical: 0, posed: 0 };
      for (const name of viewSubParts(part, view(), params)) {
        const f = cache.frameOf(name);
        if (f in n) n[f]++;
      }
      return `${n.canonical} canonical / ${n.posed} posed`;
    };

    // paramsVersion of the most recent animation-frame apply. It is what lets
    // the meshes handler tell "stale because playback moved on" (show it — that
    // IS best-effort playback) from "stale because the user edited" (discard).
    let lastAnimApplyVersion = -1;

    // First-build readiness: resolves on the first accepted meshes result, rejects on
    // a first-build error. Guarded against unhandled rejection when never awaited.
    let readySettled = false;
    // First-show autoplay latch: separate from `readySettled`, which the error
    // branch also settles — a part whose first build fails but whose retry
    // succeeds still deserves its autoplay.
    let autoplayKicked = false;
    let resolveReady, rejectReady;
    const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
    ready.catch(() => {});
    cleanup.defer(() => {
      if (readySettled) return;
      readySettled = true;
      rejectReady(new Error("disposed before first build"));
    });

    // Reflect the active view. If every needed part is current, show it and enable
    // export. If stale (a regenerate is in flight), keep the old mesh visible so the
    // view doesn't flicker. If nothing's built yet, show nothing.
    // Show the assembly, framing the camera only the first time we show a given view
    // (initial load / tab switch) — never on a regenerate, so zoom/orbit are kept.
    // A carried cutaway goes back on once, and never onto a cached preview: the
    // section needs live solids to cut. `cam` is the pose to place again after
    // it (an ortho face view's size is matched at the surface the cut decides).
    function restoreCarriedCutaway(cam) {
      cutawayRestored = true;
      if (viewerState?.cutaway?.enabled && viewer.setCutawayState?.(viewerState.cutaway)) {
        cutawayChrome.sync(); // the button was not what turned it on
        if (cam) viewer.setCameraState(cam);
      }
    }

    // The realistic floor belongs to the part's base, not its pose. Every param
    // change holds it where it is (the viewer's "pose" ground hold: a placement
    // keeps its centre and size and may only lower it, never lift it into the
    // part); only a REAL change lets it come to the part again, once the
    // geometry that change asked for has landed (showView, below). A change is
    // pose-only when every key it moved is one a pose handle writes (a drag's
    // release may still rebuild the sub-parts whose build reads those — they
    // ghost and land under the held floor), or when the playing animation wrote
    // it (its frames, while the driver holds the floor). Anything else is real —
    // a place-only slider too (an explode or lift moves the part's base, and a
    // lifted part must not float over a floor left behind). Until a real change's
    // geometry lands, the stale meshes on screen keep the floor where it was;
    // when it lands while another hold stands (the animation driver's), the
    // change stays pending and the first showView after that hold drops re-fits.
    // A view switch, and a view not yet wholly on screen, place the floor afresh.
    // Entering realistic and switching environment honour the hold: lastGround
    // is the base's floor (an unheld CAD placement forgets it), so the floor
    // lands where it was rather than under the pose of the moment.
    const poseParamKeys = new Set(handleIds.flatMap((id) => handleParamKeys(part.handles[id])));
    let groundParams = { ...params }; // the params the last change was measured from
    let groundRealPending = false; // a real change whose geometry has not landed yet
    function noteGroundChange({ animated = false } = {}) {
      const changed = Object.keys({ ...groundParams, ...params }).filter((k) => !Object.is(groundParams[k], params[k]));
      groundParams = { ...params };
      if (!changed.length) return;
      // Part of the view has no mesh yet (a first build): no floor to hold, and
      // each batch that lands places it, as it always has.
      const needed = viewSubParts(part, view(), params);
      if (!needed.every((n) => viewer.hasSubMesh(n))) { releaseGround(); return; }
      const poseOnly = animated || changed.every((k) => poseParamKeys.has(k));
      if (!poseOnly) groundRealPending = true;
      viewer.holdGround?.(true, "pose");
    }
    function releaseGround() {
      groundRealPending = false;
      viewer.holdGround?.(false, "pose");
    }

    function showView(needed) {
      let frame = view() !== framedView;
      const wasRestored = cameraRestored;
      const current = needed.every(isCurrent);
      // A view switch framed the outgoing geometry because the incoming view had to
      // rebuild: frame again once it is current, unless the user has taken the camera.
      if (!frame && staleView === view() && current) frame = !staleCameraKept;
      // The geometry a real change asked for has all landed: the floor comes to it —
      // unless another hold (the animation driver's) still stands, in which case the
      // change stays pending until a showView finds the floor free.
      if (groundRealPending && needed.every(isSettled)) {
        const stillHeld = viewer.holdGround?.(false, "pose") ?? false;
        if (!stillHeld) groundRealPending = false;
      }
      // A first build shown in batches (showPartial) completes: frame the whole view now,
      // unless the user moved the camera meanwhile or a restored camera stands.
      if (partialView === view()) {
        partialView = null;
        // Its floor was placed under the first batch; an animation that already holds
        // it must not keep that one under the whole view.
        viewer.forgetGround?.();
        if (frame && partialCameraKept) { frame = false; framedView = view(); cameraRestored = true; }
      }
      // The first show and every view switch draw the view's lines (a param change draws
      // them itself) BEFORE the assembly is shown, so its framing, floor and contact shadow
      // see this view's lines, not none or the last view's. A view with no sub-part draws
      // them too: it may declare a line, and the last view's rope must not stay.
      if (lineScene && lineView !== view()) {
        lineView = view();
        updateLines();
      }
      viewer.showAssembly(needed, { frame });
      if (frame) {
        framedView = view();
        // Not on the first show: a restored camera wins over any refit.
        staleView = wasRestored && !current ? view() : null;
        staleCameraKept = false;
        if (!cameraRestored) {
          // A carried camera beats the persisted one: it is this session's live
          // answer, where the stored one is the last page-reload's — and it is
          // also the accurate one, since the persisted pose is only written at
          // the end of an orbit drag. An orthographic restore above was made
          // only for a face-view camera, and this is the call that re-arms it.
          const cam = viewerState?.camera ?? loadCamera();
          if (cam) viewer.setCameraState(cam);
          cameraRestored = true;
          // The cutaway goes back on AFTER the camera and only here, on the
          // first accepted build: enabling it needs the sub-parts registered
          // and real bounds to size the plane against, neither of which exists
          // until showAssembly above has run. (Its initial pose also reads the
          // camera direction, so a restore before the camera would seed the
          // fallback pose from the wrong view.) A cached preview defers it to
          // the live build below.
          if (!previewGate.isActive()) restoreCarriedCutaway(cam);
        }
      }
      if (cameraRestored && !cutawayRestored && !previewGate.isActive()) {
        // The preview held the cut back and the live build is in. Re-place the
        // camera the user is looking at NOW — they may have orbited the preview
        // — not the carried one.
        restoreCarriedCutaway(viewer.getCameraState());
      }
      if (cameraRestored && !selectionRestored && !previewGate.isActive()) restoreCarriedSelection();
    }

    // Frames the realistic look reads, for the geometry just delivered:
    //  - print frames for the layer-line pattern: the display → export map, so layers run
    //    the way the part is printed rather than the way it is displayed. Only sub-parts
    //    whose material draws layer lines have one — which includes every sub-part naming
    //    no material, since realistic mode shows those as PLA (resolve.js) — except a laser
    //    sheet part, which it shows as its stock (sheet-look.js realisticDisplay). One
    //    without a place() is identity at once; one with it costs two geometry-free probe
    //    builds.
    //  - sheet frames for the burn pass (materials/sheet-look.js): a laser sheet in a wood,
    //    mapped back into its canonical frame — from data, no probe.
    // Each describes the delivered mesh (which a later pose-only repair only moves).
    // Which sub-parts need frames is read off the EFFECTIVE display at the time
    // the frames are computed, not fixed at mount: a live material change (the
    // Parts section) can turn a plain piece into a layer-lined print, and it
    // must get its print frame without a rebuild. So every delivery's
    // dispatch record is kept (one small object per sub-part), and computeFrames
    // decides per name.
    const effectiveSubPart = (n) => ({ ...part.parts[n], display: viewer.effectiveDisplayOf?.(n) ?? part.parts[n].display });
    const isLayerLined = (n) => {
      try { return resolveMaterial(realisticDisplay(effectiveSubPart(n))).params.pattern === "layer-lines"; } catch { return false; }
    };
    // A burning laser sheet, or a canonical sheet part (laser or routed) in plywood.
    const isBurning = (n) => wantsSheetFrame(effectiveSubPart(n));
    // LAZY: a delivery only records the view and params its job was DISPATCHED with
    // (`dispatched`, set where the loop sends) — not the live ones, which a delivery shown
    // during playback was never built at; the viewer pulls the frames (computeFrames)
    // when it is about to draw the realistic look — live, loading, or borrowed by a
    // capture — so a CAD-only session computes nothing (viewer.js setFrameSource). The
    // snapshot keeps a late computation describing the mesh actually delivered.
    const printFrames = {};
    const sheetFrames = {};
    const deliveredAt = new Map(); // sub-part -> { at: { view, params }, frame } of its delivered mesh (kept, not consumed)
    const undrawnFrames = new Set(); // sub-part names whose frames are stale
    // The (print, burn) pair each name's frames were last computed for. A display
    // change re-stales a name only when its pair flips — hide, show, opacity and a
    // swap between two layer-lined (or two burning) materials leave the frames
    // valid, so a see-through drag in realistic mode never re-probes a placed piece.
    const frameNeeds = new Map();
    const needsKey = (n) => `${isLayerLined(n) ? 1 : 0}${isBurning(n) ? 1 : 0}`;
    // `meshes` are the reply's deliveries: each one's `frame` ("canonical" | "posed"; an older
    // worker sends none, so posed) rides beside the view/params so the frames describe it.
    function recordFrames(meshes) {
      for (const m of meshes) {
        deliveredAt.set(m.name, { at: dispatched.get(m.name) ?? null, frame: m.frame ?? "posed" }); // at null: built at params nobody recorded
        undrawnFrames.add(m.name);
      }
      viewer.invalidateFrames?.();
    }
    function computeFrames() {
      const resolvedFor = new Map(); // one resolveParams per delivery, not per sub-part
      for (const n of undrawnFrames) {
        const rec = deliveredAt.get(n);
        if (!rec) continue;
        const { at, frame } = rec;
        const needPrint = isLayerLined(n), needBurn = isBurning(n);
        frameNeeds.set(n, `${needPrint ? 1 : 0}${needBurn ? 1 : 0}`);
        if (!needPrint && !needBurn) { delete sheetFrames[n]; continue; }
        if (at && !resolvedFor.has(at)) {
          try { resolvedFor.set(at, resolveParams(part, at.params)); } catch { resolvedFor.set(at, null); } // diagnosed by the build
        }
        const resolved = at ? resolvedFor.get(at) : null;
        // No params to frame this mesh by: a burning sheet draws plain wood rather than
        // keep a frame that describes other geometry — a sub-millimetre lag along its
        // normal is enough to char a whole face. A print frame keeps its last value (the
        // worst it can do is run layer lines the wrong way).
        if (!resolved) { delete sheetFrames[n]; continue; }
        // For a views-map sub-part the export pose is the build itself (plus a sheet pose), so a canonical
        // delivery's print frame is identity — no special case, the probe reads the compiled placement.
        if (needPrint) printFrames[n] = printFrameMatrix(part.parts[n], { view: at.view, ...resolved, frame });
        if (needBurn) {
          const f = sheetFrameFor(part.parts[n], { ...resolved, frame });
          if (f) sheetFrames[n] = f; else delete sheetFrames[n];
        }
      }
      undrawnFrames.clear();
      return { print: { ...printFrames }, sheet: { ...sheetFrames } };
    }
    // A display change re-stales a delivered sub-part's frames when it changes
    // WHICH frames that piece needs (frameNeeds above); a `null` event (a clear)
    // re-checks every delivered name. computeFrames stays lazy (viewer.js
    // syncFrames), so a CAD-only session still computes nothing.
    cleanup.defer(viewer.onDisplayChange?.((evt) => {
      let stale = false;
      for (const n of evt?.name ? [evt.name] : deliveredAt.keys()) {
        if (!deliveredAt.has(n) || undrawnFrames.has(n)) continue; // nothing drawn yet, or already stale
        if (frameNeeds.get(n) === needsKey(n)) continue;
        undrawnFrames.add(n);
        stale = true;
      }
      if (stale) viewer.invalidateFrames?.();
    }) ?? (() => {}));
    viewer.setFrameSource?.(computeFrames);

    // Sub-parts whose latest fresh delivery had zero triangles (see the `meshes` case).
    const emptySubParts = new Set();
    // Any live delivery has landed. A preview decoded after this is dropped unseen.
    let liveDelivered = false;

    function refreshView() {
      const needed = viewSubParts(part, view(), params);
      if (needed.every(isSettled)) {
        showView(needed);
        ui.setExportEnabled(true);
        // The line used to read "N triangles" here; that debug readout now goes
        // to the console (see the `meshes` case). Clearing keeps a stale
        // "phase…" from outliving the build it described.
        ui.setStatus("");
      } else if (needed.every((n) => viewer.hasSubMesh(n))) {
        showView(needed); // stale but present — keep it visible during regenerate
        ui.setExportEnabled(false);
      } else if (previewGate.isActive()) {
        // A cached preview that covers only part of the view: show what it has.
        showView(needed.filter((n) => viewer.hasSubMesh(n)));
        ui.setExportEnabled(false);
      } else {
        viewer.hideAssembly({ keepFloor: framedView === view() || partialView === view() });
        // The lines go with the sub-parts (a view switch waiting for its builds must not
        // show the last view's rope); the next showView draws the view's lines again.
        if (lineScene) { lineScene.hide(); lineView = null; }
        ui.setExportEnabled(false);
      }
    }

    // Apply a delivery built at the LIVE params — a final `meshes` whose build is still
    // fresh, or a progressive batch (meshes-partial) of a build that still is.
    // Whether each sub-part's applied delivery passes through itself (a cage drag that
    // begins from it is not reverted for that: see cageDrag), from a final `meshes` reply's
    // warnings. A job's warnings cover every sub-part it built, its batches included; the
    // last reply of the cycle settles any batch no reply has named.
    function noteThroughWarnings(data) {
      const warned = (n) => passesThroughItself({ warnings: data.warnings?.filter((w) => w?.part === n) });
      for (const m of data.meshes) {
        awaitingWarnings.delete(m.name);
        if (warned(m.name)) throughWarned.add(m.name); else throughWarned.delete(m.name);
      }
      for (const n of [...awaitingWarnings]) if (warned(n)) { throughWarned.add(n); awaitingWarnings.delete(n); }
      if (loop.pendingJobs() === 0) {
        for (const n of awaitingWarnings) throughWarned.delete(n);
        awaitingWarnings.clear();
      }
    }

    function applyFreshMeshes(meshes) {
      liveDelivered = true; // only a delivery that is applied beats a preview still decoding
      for (const m of meshes) {
        viewer.setSubGeometry(m.name, m); // disposes any previous mesh for this name
        provisional.delete(m.name);
        lastExact.set(m.name, m);
        // A mid-drag build leaves the host its real build owed; a real one pays it.
        if (cycleTransient) owed.add(m.name); else owed.delete(m.name);
        // The view its job was SENT for, and the frame the worker delivered
        // in: "canonical" (place() not applied — mount poses it below) or
        // "posed". An older worker sends no frame; its meshes are posed.
        cache.record(m.name, m.reads, dispatched.get(m.name)?.view ?? view(), m.frame ?? "posed");
        if (Array.isArray(m.pieceKeys)) spotPieceKeys.set(m.name, m.pieceKeys); else spotPieceKeys.delete(m.name);
        // A sub-part that built into NOTHING. Manifold booleans return an
        // empty solid rather than throwing (a bore wider than its body),
        // and typed values may sit outside the authored range, so a
        // "successful" build can deliver zero triangles — recorded here,
        // reported below once the view is whole. Undefined counts (a
        // host's synthetic reply) are not empty.
        if (m.triangles === 0) emptySubParts.add(m.name); else emptySubParts.delete(m.name);
        // Stamp the fast path's pose baseline. Only here, inside the
        // non-stale branch: the stamp must describe the geometry actually
        // delivered, which buildDone() true guarantees is at the live params.
        fastPath.recordDelivered(m.name);
        // The skin base: an exact canonical delivery with bindings (else forgotten).
        skin.recordDelivered(m.name, m, dispatched.get(m.name));
        // A pose drag's ghost lifts HERE, in the same tick as the new mesh (so the
        // fresh geometry and the restored opacity reach the screen in one frame), and
        // after the stamps above, so isCurrent already reads this name as current.
        poseMode?.delivered(m.name);
      }
      // setSubGeometry reset every delivered mesh's matrix, so each one gets
      // its display pose now, after its geometry landed: a canonical mesh
      // place() at the live params, a posed one a cleared matrix. `fresh`:
      // an untrusted live place() here clears the pose but keeps the stamp
      // (host and worker probes agree by construction at these params;
      // forgetting on a disagreement would rebuild at the same params forever).
      fastPath.apply(meshes.map((m) => m.name), undefined, { fresh: true });
      recordFrames(meshes);
      poseCollide?.delivered(meshes.map((m) => m.name));
      // The view is exact at the live params: the drag, if any, is over.
      if (missingParts().length === 0) skin.endDrag();
    }

    // A provisional stage whose union never landed (its job errored, or its final was
    // discarded as stale): the exact mesh it replaced goes back on screen, posed at the
    // live params from its own frame, with its material frames' record. It stays missing
    // (its cache stamp was forgotten), as a stale mesh after a failed build always was,
    // so captures work and the next change rebuilds it. With no exact mesh to put back (a
    // first build) the stage stays flagged and on screen: see `provisional` above.
    function revertProvisional(names = [...provisional.keys()]) {
      const frames = {};
      for (const name of names) {
        const kept = provisional.get(name);
        if (!kept) continue; // not provisional, or nothing exact to put back
        provisional.delete(name);
        viewer.setSubGeometry(name, kept.payload);
        if (kept.delivered) { deliveredAt.set(name, kept.delivered); undrawnFrames.add(name); }
        frames[name] = kept.frame;
      }
      const reverted = Object.keys(frames);
      if (!reverted.length) return;
      viewer.invalidateFrames?.();
      fastPath.apply(reverted, frames);
      refreshView();
      poseCollide?.delivered(reverted);
    }

    // Show a delivery built at params the live ones have left (playback's best effort, a
    // shape drag's outdated frame) and record nothing about the LIVE params: cache and
    // fast-path stamps must describe geometry built at the live params, and this was not
    // (spec §2). Stamps go first, so a pose ghost lifts only if its sub-part is current
    // without them — mid-drag it is not, and the ghost stays over the off-params mesh.
    // Material frames are recorded against the params the job was dispatched with (what
    // it was built at): a stale frame would lay a sheet's burn over moved geometry.
    function showBestEffort(meshes) {
      for (const m of meshes) {
        viewer.setSubGeometry(m.name, m);
        provisional.delete(m.name);
        lastExact.set(m.name, m);
        fastPath.forget(m.name);
        skin.forget(m.name); // built at params the live ones have left: never a skin base
        cache.forget(m.name);
        spotPieceKeys.delete(m.name);
        // A pose ghost on this sub-part has just been replaced by a new mesh; left at
        // GHOST_OPACITY it would stay faded through playback.
        poseMode?.delivered(m.name);
      }
      // With the stamps gone the frame comes from the reply: a canonical mesh is posed
      // by place() at the LIVE params (a rigid place() needs no geometry at those
      // params), or cleared when the probe is untrusted.
      fastPath.apply(meshes.map((m) => m.name),
        Object.fromEntries(meshes.map((m) => [m.name, m.frame ?? "posed"])));
      recordFrames(meshes);
      poseCollide?.delivered(meshes.map((m) => m.name));
    }

    // Progressive delivery (feedback #212). A view with many sub-parts posts what it has
    // built in batches while the job runs, and the view fills in as they land. Framing is
    // the one hazard: showView frames once per view, and framing to the first batch
    // would leave a park's camera zoomed in on five plates. So a first build with nothing
    // on screen frames to the first batch, and showView frames the whole view when the
    // build completes — unless the user has moved the camera since, or a carried or
    // persisted camera was restored, which win as they always have.
    cleanup.defer(viewer.onCameraStart(() => {
      if (partialView === view()) partialCameraKept = true;
      if (staleView === view()) staleCameraKept = true;
    }));
    function showPartial() {
      const needed = viewSubParts(part, view(), params);
      // Everything already on screen (an edit), or a cached preview filling the
      // gaps: the ordinary path shows it.
      if (previewGate.isActive() || needed.every((n) => viewer.hasSubMesh(n))) return refreshView();
      const present = needed.filter((n) => viewer.hasSubMesh(n));
      let frame = false;
      if (view() !== framedView && partialView !== view()) {
        partialView = view();
        partialCameraKept = false;
        const cam = !cameraRestored ? viewerState?.camera ?? loadCamera() : null;
        if (cam) { viewer.setCameraState(cam); cameraRestored = true; partialCameraKept = true; }
        else frame = true;
      }
      viewer.showAssembly(present, { frame });
    }

    ui.showBusy("booting kernel"); // visible from first paint until the kernel is ready

    // Bundle filename for a multi-part export (single parts download under their own name).
    const zipName = `${part.meta?.title ?? "parts"}.zip`.toLowerCase().replace(/\s+/g, "-");

    // --- shared message handler ------------------------------------------------
    function onWorkerMessage({ data }) {
      // Headless exportParts() correlation: consume its own replies first.
      if (exportCtl.handleMessage(data, onDownload, onKit)) return;
      // captureView's off-loop build channel: consume its replies before the
      // live `meshes` case — capture-meshes must never touch live cache/display.
      // Like exportCtl, it also claims a disposed mount's late capture reply on
      // a worker the host kept, so a stale "error" never reads as a failed build.
      if (captureBuild.handleMessage(data)) return;
      if (photoViews.handleMessage(data)) return; // photoView's channel, for the same reasons
      switch (data.type) {
        case "ready":
          loop.ready(); // auto-build the default view (keeps the busy spinner up)
          break;
        case "progress":
          if (cycleTransient && poseHold) break; // a mid-drag build shows no status (spec §4)
          ui.showBusy(data.phase);
          ui.setStatus(`${data.phase}…`);
          break;
        case "meshes-partial":
          // A batch of a progressive build: shown only while that build is still
          // current. It settles nothing — the job's final `meshes` does.
          if (!loop.isFresh()) break;
          applyFreshMeshes(data.meshes);
          for (const m of data.meshes) awaitingWarnings.add(m.name);
          showPartial();
          updateRelevance();
          break;
        case "meshes-provisional": {
          // Two-stage delivery (spec 2026-10-31-implicit-pose-drag §5): the pieces of a
          // union of implicit bodies, concatenated with no boolean, ahead of the union
          // itself. Shown for the build that is still current, but never AS current:
          // no cache stamp (the sub-part stays missing, so the loop waits on the union,
          // exportPreview refuses and captures throw), never a skin base, and not under
          // the cutaway, whose section cap would be cut from overlapping shells. Dropped
          // during a pose drag, whose deformed mesh is already at the live pose (and a
          // generate dispatched during a drag or playback asks for no stage at all).
          // Known gap: the cutaway is checked only on arrival, so a cutaway turned on —
          // or a pick or measurement made — in the ~250 ms before the union lands sees
          // the overlapping shells.
          if (!loop.isFresh() || viewer.cutawayEnabled?.() || skin.isDragging()) break;
          const names = data.meshes.map((m) => m.name);
          for (const m of data.meshes) {
            // What goes back if the union never lands: the exact mesh on screen now —
            // written back to its exact base first if a drag left it deformed. A second
            // stage keeps the first one's record.
            if (!provisional.has(m.name)) {
              if (skin.isDeformed(m.name)) skin.restore(m.name);
              const payload = lastExact.get(m.name);
              provisional.set(m.name, payload && viewer.hasSubMesh(m.name)
                ? { payload, frame: payload.frame ?? "posed", delivered: deliveredAt.get(m.name) }
                : null);
            }
            viewer.setSubGeometry(m.name, m);
            fastPath.forget(m.name);
            skin.forget(m.name); // the skin's base no longer matches the geometry on screen
            cache.forget(m.name);
          }
          fastPath.apply(names, Object.fromEntries(data.meshes.map((m) => [m.name, m.frame ?? "posed"])));
          recordFrames(data.meshes);
          showPartial();
          break;
        }
        case "meshes": {
          const fresh = loop.buildDone();
          // A build that built something times the part for the next drag's live-rebuild
          // call; one answered wholly from the worker's cache (no misses) built nothing.
          if (fresh && Number.isFinite(data.ms) && data.cache?.misses !== 0) lastBuildMs = data.ms;
          // A live drag whose build was not cheap after all: what is stale now, and from
          // here to release, fades like a held drag's (the next delivery lifts it).
          if (poseHold && liveRebuild && !liveSlow && lastBuildMs >= LIVE_REBUILD_MS) {
            liveSlow = true;
            fadeToGhost(viewSubParts(part, view(), params).filter((n) => !isCurrent(n) && !skin.isDeformed(n)));
          }
          if (fresh && cycleTransient) {
            // A mid-drag build at the live params: drawn, its ghost lifted (applyFreshMeshes
            // calls the session's delivered), and nothing else — no busy/status/debug line,
            // no onBuild, no preview hand-over, ready or floor. refreshView keeps export
            // off: the sub-parts it drew are owed.
            applyFreshMeshes(data.meshes);
            noteThroughWarnings(data);
            refreshView();
            updateRelevance();
          } else if (!fresh && cycleTransient && poseHold) {
            // Outdated by a later frame of the same drag: shown anyway, best effort (a
            // continuous drag would otherwise draw nothing until it paused), and recorded
            // as nothing, exactly as the playback branch below. Its sub-parts stay stale,
            // so their ghosts stay and the loop's kick builds the latest params next.
            for (const m of data.meshes) owed.delete(m.name); // stale now: missing in its own right
            showBestEffort(data.meshes);
            refreshView();
          } else if (fresh && cageCycle && passesThroughItself(data) && revertDragKeys(cageCycle)) {
            // A build after a cage drag that the full check refused: not shown (the drag's
            // pose stays on screen), and revertDragKeys has sent the drag's keys back (and
            // sent the drag's held commit). A build they need goes out now, not after the
            // drag pause.
            cageCycle = null;
            cageDrag = null;
            revertProvisional(data.meshes.map((m) => m.name).filter((n) => provisional.has(n)));
            refreshView();
            loop.kick();
            break;
          } else if (fresh) { // stale results (params changed mid-build) are discarded
            applyFreshMeshes(data.meshes);
            noteThroughWarnings(data);
            // The exact build at the live params is shown: a cage drag's record ends, and its
            // held commit goes out with the values shown.
            if (missingParts().length === 0) {
              cageDrag = null;
              firePendingCommit();
            }
            // The whole view is live: every sub-part the preview drew has just been
            // replaced in place, so the tools it held back come back. Before
            // refreshView, so showView restores a carried cutaway on this build.
            if (previewGate.isActive() && missingParts().length === 0) previewGate.end();
            // A split dispatch answers in two meshes replies; the busy spinner
            // stays up until the view has everything (the other worker's job may
            // still be running — often OCCT, the slow one).
            if (missingParts().length === 0) ui.hideBusy();
            refreshView();
            updateRelevance(); // dimming follows each delivery's recorded reads
            // After refreshView, like the error case: its all-current branch
            // clears the status line, and this message has to outlive that.
            if (missingParts().length === 0) {
              const empty = viewSubParts(part, view(), params).filter((n) => emptySubParts.has(n));
              if (empty.length) ui.setStatus(`empty: ${empty.join(", ")} produced no geometry at these values`, true);
            }
            if (data.ms && missingParts().length === 0) {
              const tris = viewSubParts(part, view(), params).reduce((s, n) => s + viewer.subTriangles(n), 0);
              console.debug(`partforge: built ${tris.toLocaleString()} triangles in ${(data.ms / 1000).toFixed(1)} s`);
            }
            dbg?.update({ ms: data.ms, hits: data.cache?.hits ?? 0, misses: data.cache?.misses ?? 0, skipped: lastGen.skipped, rebuilt: lastGen.rebuilt, posed: lastGen.posed, frame: frameSummary() });
            onBuild?.({ status: "success", ms: data.ms });
            // ready/autoplay wait for the WHOLE view: a split dispatch delivers in
            // two replies, and a host acting on `ready` (screenshotting, measuring)
            // must never see half an assembly.
            if (missingParts().length === 0) {
              if (!readySettled) { readySettled = true; resolveReady(); }
              // First-show autoplay: latched separately from `ready`, which the
              // error branch also settles — a part whose first build fails but
              // whose retry succeeds still deserves its autoplay.
              if (!autoplayKicked) { autoplayKicked = true; animCtl?.autoplayKick(); }
            }
          } else if (lastAnimApplyVersion === loop.version()) {
            // Stale ONLY because animation frames kept bumping the version:
            // show the delivered meshes anyway — that IS best-effort playback —
            // but record nothing about the LIVE params (showBestEffort). The
            // fast-path stamp is dropped too, so a later pose-only repair can never
            // re-pose this newer geometry off an older delivery's stamp.
            // A user edit mid-play pauses playback and bumps the version WITHOUT
            // touching lastAnimApplyVersion, so a genuinely user-stale result
            // fails this test and is discarded exactly as before.
            showBestEffort(data.meshes);
            ui.hideBusy();
            refreshView();
          } else if (skin.isDragging()) {
            // Stale because a pose drag moved on. A delivery that is still EXACT for the
            // params it was dispatched with, carries bindings and differs from the live
            // pose by frames alone becomes that sub-part's new skin base, deformed at once
            // to the live pose — otherwise a long drag would skin one stale base and its
            // contact errors would last until release (spec §4). It records nothing about
            // the live params (cache and fast-path stamps forgotten, as above), so the
            // exact build still follows. Every other stale mesh is discarded as before.
            const rebased = data.meshes.filter((m) => m.bindings && m.frame === "canonical"
              && skin.canRebase(m.name, dispatched.get(m.name)));
            if (rebased.length) {
              for (const m of rebased) {
                viewer.setSubGeometry(m.name, m);
                provisional.delete(m.name);
                lastExact.set(m.name, m);
                fastPath.forget(m.name);
                cache.forget(m.name);
                skin.recordDelivered(m.name, m, dispatched.get(m.name));
              }
              fastPath.apply(rebased.map((m) => m.name), Object.fromEntries(rebased.map((m) => [m.name, m.frame])));
              recordFrames(rebased);
              refreshView();
              skin.deform();
            }
          }
          // A final discarded as stale whose provisional stage is on screen: that stage's
          // union will never land, so the exact mesh it replaced goes back.
          revertProvisional(data.meshes.map((m) => m.name).filter((n) => provisional.has(n)));
          // stale → rebuild (after the pause while a drag goes on); fresh → the view may
          // still need parts (tab switched mid-build)
          // The pause counts from the last skinned input, not from this reply.
          if (skin.isDragging()) loop.delayKick(Math.max(0, SKIN_PAUSE_MS - (Date.now() - lastSkinInputAt)));
          else loop.kick();
          break;
        }
        case "download-parts":
          ui.hideBusy();
          downloadParts(data, zipName, onDownload);
          ui.setStatus(`${data.parts.length} part(s) downloaded`);
          break;
        case "download":
          ui.hideBusy();
          triggerDownload(data.data, data.filename, data.mime, onDownload);
          ui.setStatus(`${data.filename} downloaded`);
          break;
        case "needs-occt":
          // Probe missed for the current params — rebuild the failed job's
          // sub-parts on OCCT (an export reply has no subparts and latches the
          // whole part). The latch is per params snapshot, so changing params
          // re-consults the probe and sub-parts drop back to Manifold when the
          // unsupported edge class or other runtime-only requirement goes away.
          backendPolicy.noteNeedsOcct(params, data.subparts);
          loop.buildDone();
          loop.kick();
          break;
        case "needs-import-mesh": {
          // STEP import on the Manifold worker: an unprimed import threw
          // NEEDS_IMPORT_MESH (Task 8). Settle this build the same way
          // needs-occt does — buildDone() only, no kick() here: the retry can't
          // succeed until priming completes, and kicking now would just repeat
          // the same failure before the mesh exists. The "import-meshes" case
          // below is what kicks, once the prime has actually landed.
          const importFresh = loop.buildDone();
          if (importMeshState === "primed") {
            // Tessellation already delivered a mesh but Manifold still can't
            // satisfy the import — the digest didn't match. A genuinely broken
            // state, not a retry loop: surface it like any other build error
            // rather than re-requesting tessellation forever. A mid-drag build's
            // failure stays quiet: the release build hits it again and reports.
            refreshView();
            if (cycleTransient) { if (!importFresh || !poseHold) loop.kick(); break; }
            ui.hideBusy();
            ui.setStatus(`failed: ${IMPORT_MESH_BROKEN_MESSAGE}`, true);
            onBuild?.({ status: "error", error: IMPORT_MESH_BROKEN_MESSAGE });
            if (!readySettled) { readySettled = true; rejectReady(new Error(IMPORT_MESH_BROKEN_MESSAGE)); }
          } else if (importMeshState !== "requested") {
            importMeshState = "requested";
            importTessellateJobId = `tess-${++importTessellateJobSeq}`;
            service.send({ type: "tessellate-imports", jobId: importTessellateJobId }, "occt");
          }
          break;
        }
        case "import-meshes":
          // The OCCT worker answered tessellate-imports: prime the Manifold
          // worker's import cache (worker-lifetime, per Task 8) with transferable
          // mesh buffers, then kick the loop — the needs-import-mesh case above
          // already settled the failed build (buildDone), so this kick is the
          // other half of the same buildDone()/kick() pairing needs-occt does in
          // one step, split across the two crossover replies here.
          importMeshState = "primed";
          importTessellateJobId = null; // the request this jobId correlated is answered — nothing to match against it anymore
          service.send({ type: "prime-imports", meshes: data.meshes }, "manifold",
            Object.values(data.meshes).flatMap((m) => [m.positions.buffer, m.indices.buffer]));
          loop.kick();
          break;
        case "error": {
          // A correlated tessellate-imports failure (malformed STEP, etc.) must
          // not fall through the generic handling below: that request was
          // dispatched directly via service.send (see needs-import-mesh above),
          // never through loop.send, so loop.buildDone() has no matching pending
          // count to release for it — calling it here would mis-credit an
          // unrelated in-flight generate job. Reset the latch instead of leaving
          // it stuck at "requested" forever (which would silently swallow every
          // later needs-import-mesh via the `!== "requested"` guard above) — the
          // next kick (param/view change) retries tessellation fresh.
          if (data.jobId != null && data.jobId === importTessellateJobId) {
            importMeshState = null;
            importTessellateJobId = null;
            ui.hideBusy();
            refreshView();
            const tessellateMessage = importTessellateFailedMessage(data.message);
            ui.setStatus(`failed: ${tessellateMessage}`, true);
            onBuild?.({ status: "error", error: tessellateMessage });
            if (!readySettled) { readySettled = true; rejectReady(new Error(tessellateMessage)); }
            break;
          }
          const fresh = loop.buildDone();
          // A mid-drag build's failure is not the host's: the release build reports.
          // Outdated (a later frame) or released, it kicks: the release's own kicks were
          // absorbed while it was in flight. A fresh one mid-drag does not, or it would
          // re-send the same failing params.
          if (cycleTransient) {
            refreshView();
            if (!fresh || !poseHold) loop.kick();
            break;
          }
          ui.hideBusy();
          // A failed build leaves the last exact meshes on screen, as it always has: a
          // provisional stage its union never replaced gives way to the mesh it covered.
          // An error does not name its job, so every stage still showing goes back; with a
          // split dispatch that can include one whose union the other worker is still
          // building, which then replaces the reverted mesh when it lands.
          revertProvisional();
          // Likewise a deformed mesh whose exact build failed: the last exact mesh goes back.
          if (skin.anyDeformed()) skin.restoreAll();
          // A cage drag's held commit is the user's edit, built or not.
          firePendingCommit(pendingCommit?.params);
          cageDrag = null;
          skin.endDrag();
          // The change this build was for will never land: a held floor would wait
          // for it through every later edit, so it is placed afresh instead.
          if (groundRealPending) releaseGround();
          // refreshView FIRST: its all-current branch clears the status line,
          // so writing the failure after it keeps the message on screen.
          refreshView();
          ui.setStatus(`failed: ${data.message}`, true);
          onBuild?.({ status: "error", error: data.message });
          if (!readySettled) { readySettled = true; rejectReady(new Error(data.message)); }
          break;
        }
      }
      // Every branch has done its own handling, re-kick included.
      settleIfIdle();
    }

    const service = createGeometryService({ createWorker, onMessage: onWorkerMessage });
    cleanup.defer(() => service.terminate());

    const captureBuild = createCaptureBuild({ send: (msg, backend) => service.send(msg, backend) });
    cleanup.defer(() => captureBuild.dispose());

    // Routed at the defaults, which a photo view is drawn at, not at the live params.
    const photoViews = createPhotoViewRequest({
      send: (msg, backend) => service.send(msg, backend),
      backendFor: () => backendPolicy.backendFor({ ...part.defaults }),
      liveDiffers: () => paramsDiffer(part.defaults, params),
    });
    cleanup.defer(() => photoViews.dispose());

    const exportCtl = createExportController({
      send: (msg, backend) => service.send(msg, backend),
      currentView: () => view(),
      title: () => part.meta?.title ?? "parts",
      defaultBackend: () => backendFor(),
      currentParams: () => params,
      organicFor: ({ view: v, params: q, parts }) => organicExportParts(part, { view: v, params: q, parts }),
      exactFor: ({ view: v, params: q, parts }) => exactExportParts(part, { view: v, params: q, parts }),
    });
    cleanup.defer(() => exportCtl.dispose("viewer disposed"));

    let animCtl = null; // assigned below; panel edits must pause active playback
    const panel = buildControls(els.controls, part.parameters, params, () => {
      animCtl?.notifyUserEdit();
      spotPanel?.syncValues();
      onParamChange({ interactive: true });
    }, (changed) => {
      // A release at a cage pose the drag check refused goes back to the last valid one
      // first, so the commit and the build below both carry valid values.
      revertHeldCagePose();
      // A release ends a pose drag: the exact build goes out now, not after the pause.
      if (skin.isDragging()) { skin.endDrag(); loop.flush(); }
      commitParams(changed);
    },
      // What the part is actually using for each asset key, so a control opens
      // showing the bundled default instead of an empty tile. Rebuilt per panel
      // build, because the declaration is a function of the current params.
      { fontCatalog, imageCatalog, onAssetUpload,
        declaredSource: declaredSourceLookup(part, params),
        files, panelState, units, unitsSwitch: true });
    // A cage drag's commit held for a build that will not answer goes out here, in the
    // panel's own teardown, where a font picker's dispose sends its commit too.
    cleanup.defer(() => { firePendingCommit(pendingCommit?.params); panel.dispose(); });
    panelRef = panel;
    updateRelevance = () => {
      // A throwing derive() must not break every slider drag — mount's pick
      // flow already guards its own resolveDerived call the same way
      // (mount.js ~:250). Readouts simply stay em-dashed.
      let derived = {};
      try { derived = resolveDerived(part, params); } catch { /* diagnosed by lint/build */ }
      const relevant = recordedRelevantKeys(part, view(), params, displayReadsOf);
      lastRelevant = relevant;
      panel.refresh({ relevant, derived });
      spotPanel?.refresh({ relevant, derived });
      if (poseMode) syncPoseVisible(relevant);
    };
    updateRelevance(); // initial view

    // The ONLY caller of fastPath.repair(). It must never move into the regen /
    // forceRegen path: forceRegen() forgets cache stamps WITHOUT bumping the params
    // version, so a repair there would re-stamp everything current off the memoized
    // probe and the forced rebuild would silently no-op.
    // `interactive`: a panel edit (onDirty), the only source a pose drag deforms for; any
    // other change (setParams, playback) puts deformed meshes back to their exact bases
    // and takes the ordinary rebuild (spec §4).
    function onParamChange({ debounce = true, animated = false, interactive = false } = {}) {
      // The pose repair and the relevance pass below each derive the same params:
      // memoized, one derive serves all three (derive-memo.js).
      withDeriveMemo(() => applyParamChange(debounce, animated, interactive));
    }
    function applyParamChange(debounce, animated, interactive) {
      // A cage drag's commit still waiting for its build: another edit supersedes that build,
      // so the commit goes out now, with the values it was made with.
      if (pendingCommit && !reverting) firePendingCommit(pendingCommit.params);
      loop.markDirty({ debounce }); // bump the version first: refreshView below must see the parts as stale
      // Pose-only edits: re-posed + re-stamped current, no job. Skipped entirely
      // when caching is off — ?debug&nocache is there to measure true uncached
      // rebuilds, which the fast path would otherwise hide.
      const posed = cachingOn ? fastPath.repair() : [];
      if (posed.length) {
        for (const name of posed) pendingPosed.add(name);
        dbg?.update({ posed: pendingPosed.size }); // partial: merges over the last build's numbers
      }
      noteGroundChange({ animated });
      refreshView();    // keep showing the now-stale mesh (no flicker); disable export
      updateRelevance();
      if (interactive) {
        const skinned = skin.deform({ before: paramsBefore });
        if (skinned.length) { lastSkinInputAt = Date.now(); loop.delayKick(SKIN_PAUSE_MS); }
        // The first deform of a cage drag records where it began (see cageDrag).
        if (!cageDrag && skin.cageDragActive()) {
          const warned = skin.cageDragNames().some((n) => throughWarned.has(n)), crossed = skin.cageDragCrossed();
          cageDrag = { start: skin.cageDragStart(), startedBad: () => warned || crossed() };
        }
      } else {
        if (skin.anyDeformed()) skin.restoreAll();
        skin.endDrag();
        cageDrag = null;
      }
      paramsBefore = { ...params };
      // The lines follow the pose from this change's derive (memoized: updateRelevance
      // above derived the same params). Only while the view's lines are shown: hidden, or
      // not shown yet, the next showView draws them.
      if (lineView === view()) { previewLines = null; updateLines(); }
    }

    // Write `values` into the params as a panel edit does (no commit), the panel showing them.
    function writeHeldValues(values) {
      const keys = Object.keys(values).filter((k) => !Object.is(params[k], values[k]));
      if (!keys.length) return keys;
      for (const k of keys) params[k] = values[k];
      panel.syncValues(keys);
      spotPanel?.syncValues(keys);
      reverting = true;
      try { onParamChange({ debounce: false, interactive: true }); } finally { reverting = false; }
      return keys;
    }

    // A slider drag the skin holds at a refused cage pose (skin-drag.js): the params go back
    // to the last pose it drew and the panel shows them. No-op otherwise, and for every part
    // with no cage base. A pose the drag drew unchecked is checked here first, so neither a
    // release nor a pause build settles on one.
    function revertHeldCagePose() {
      skin.checkSettled();
      if (!skin.holdsInvalid()) return;
      const valid = skin.lastValidParams();
      if (valid) writeHeldValues(valid);
    }

    // A crossing only a stroked body's finer mesh shows does not count: strokes send no drag back.
    const passesThroughItself = (data) => Array.isArray(data.warnings) && data.warnings.some((w) => {
      const message = String(w?.message ?? w);
      return message.startsWith(PASSES_THROUGH) && !message.endsWith(FINER_ONLY);
    });

    // The full build after a cage drag refused the pose: the keys the drag changed go back to
    // their values where it began, and the drag's held commit goes out with them. False,
    // changing nothing, when the drag began from a pose that already passed through itself (its
    // build warned, or the drag check fails there), or changed nothing.
    function revertDragKeys({ start, startedBad }) {
      if (startedBad()) return false;
      const keys = writeHeldValues(Object.fromEntries(Object.keys(start).filter((k) => !Object.is(params[k], start[k])).map((k) => [k, start[k]])));
      if (!keys.length) return false;
      revertVersion = loop.version();
      // The drag's held commit goes out with what is shown. With none held, the drag is still
      // going on (a pause build): its release commits, so nothing is sent now.
      if (pendingCommit) {
        const changed = [...new Set([...pendingCommit.changed, ...keys])];
        pendingCommit = null;
        onParamsCommit?.({ changed, params: { ...params } });
      }
      return true;
    }

    // Every panel or Pose-mode commit. A cage drag whose exact build is still to come holds
    // its commit for that build's answer (see cageCycle); every other commit, and every
    // commit of a part with no cage base, goes out at once, as before.
    function commitParams(changed) {
      if (pendingCommit) firePendingCommit(pendingCommit.params);
      // Never held during teardown: nothing would answer it (a font picker's dispose commits).
      if (cageDrag && missingParts().length > 0 && !cleanup.isDisposed()) {
        pendingCommit = { changed: [...changed], params: { ...params } };
        return;
      }
      onParamsCommit?.({ changed, params: { ...params } });
    }
    function firePendingCommit(at = params) {
      const p = pendingCommit;
      if (!p) return;
      pendingCommit = null;
      onParamsCommit?.({ changed: p.changed, params: { ...at } });
    }

    // Programmatic param entry point — the animation-system hook. Same change
    // path as a slider edit: pose-only changes repair synchronously (no worker
    // job, no debounce); geometry changes fall through to the regen loop.
    function setParams(partial) {
      // A host's write mid-drag (its undo, a remote edit) reverts the drag first, so
      // the values it sets are not overwritten by the next drag frame. No-op otherwise.
      poseMode?.externalWrite();
      animCtl?.notifyUserEdit();
      Object.assign(params, partial);
      panel.syncValues(Object.keys(partial));
      spotPanel?.syncValues(Object.keys(partial));
      onParamChange();
    }

    // Animation-frame param entry point: same change path as setParams, minus
    // the regen debounce. The explicit kick after repair is what makes playback
    // best-effort — a pose-only frame finds nothing missing (repair re-stamped
    // it) and sends no job; a geometry frame dispatches immediately when the
    // worker is idle and is otherwise absorbed until buildDone re-kicks.
    function applyAnimationValues(values) {
      Object.assign(params, values);
      panel.syncValues(Object.keys(values));
      spotPanel?.syncValues(Object.keys(values));
      // A playing frame is pose-only for the floor; the driver's Reset restore
      // (written after it drops its hold) is classified like any edit.
      onParamChange({ debounce: false, animated: viewer.isGroundHeld?.("animation") ?? false });
      lastAnimApplyVersion = loop.version(); // this version came from playback, not a user edit
      loop.kick();
    }

    // The animation driver's one-time prime (animCtl.primeOpening): the opening
    // autoplay's first frame, written before the first build. A plain param change,
    // NOT a playback frame: no lastAnimApplyVersion stamp, so the first build keeps
    // its two-stage delivery and its meshes are recorded as built at the live params
    // (which they are); no explicit kick, as the kernel's `ready` sends that build.
    function primeAnimationValues(values) {
      Object.assign(params, values);
      panel.syncValues(Object.keys(values));
      spotPanel?.syncValues(Object.keys(values));
      onParamChange({ debounce: false });
    }

    // Pose mode's per-frame write: applyAnimationValues without the playback stamp.
    // A drag is a user edit, so a delivery its frames outdate is discarded like any
    // stale build (never shown as best-effort playback), and the kick finds nothing
    // to send while the drag holds — rigid sub-parts still move by matrix (the
    // fast path's repair in onParamChange), a k.implicit body whose frames alone
    // changed is skinned like a slider drag's, and the rest stay ghosted.
    function writePoseValues(values) {
      Object.assign(params, values);
      panel.syncValues(Object.keys(values));
      spotPanel?.syncValues(Object.keys(values));
      onParamChange({ debounce: false, interactive: true });
      loop.kick();
    }

    // The readout chip's write: what a slider's input and change do (pause playback, write,
    // re-pose or rebuild, relevance), for every value the chip changed, then one commit.
    function writeChipValues(values) {
      const changed = Object.keys(values).filter((k) => !Object.is(params[k], values[k]));
      if (!changed.length) return;
      poseMode?.externalWrite(); // no drag holds while the chip is edited; a no-op then
      animCtl?.notifyUserEdit();
      for (const k of changed) params[k] = values[k];
      panel.syncValues(changed);
      spotPanel?.syncValues(changed);
      onParamChange();
      onParamsCommit?.({ changed, params: { ...params } });
    }

    // Which handles Pose mode shows in this view (pose/handle-views.js, the rule the oracle's
    // report and lint share): a handle's declared `views`, else those with a parameter
    // something on screen reads — the same relevance the panel dims by — whose source (the
    // limb or derived value its point sits on) this view draws, when any view draws it. A
    // handle whose limb this view never draws (a print layout) stays hidden, even when the
    // layout reads a derived value that makes every pose parameter "relevant". The mode
    // re-reads only when the set changes, so a drag frame (which runs updateRelevance
    // through onParamChange) costs nothing beyond the relevance it already had.
    function syncPoseVisible(relevant) {
      // Keyed by view + its shown sub-parts, NOT params: what a view draws rarely depends on them.
      const sourceReads = (v) => {
        const key = `${v}\u0000${viewSubParts(part, v, params).join("\u0000")}`;
        if (!poseSourceReads.has(key)) poseSourceReads.set(key, viewSourceReads(part, v, params));
        return poseSourceReads.get(key);
      };
      let ids = handleIds;
      try { ids = handlesShownInView(part, view(), params, { relevant, sourceReads }); } catch { /* all show */ }
      const key = ids.join("\u0000");
      if (key === poseVisibleKey) return;
      poseVisibleKey = key;
      poseVisible = ids;
      poseMode.refresh();
    }

    // Animation transport + driver (null when NO view declares animations).
    // Animations are view-owned: `getView` is how the driver knows which view's
    // set is live, both at attach and after every `viewChanged()`.
    animCtl = attachAnimationControls(viewer, part, {
      container: els.viewer,
      applyValues: applyAnimationValues,
      primeValues: primeAnimationValues,
      getParamValues: (keys) => Object.fromEntries(keys.map((k) => [k, params[k]])),
      getView: view,
      // On a narrow stage the transport bar has to cap its own width to stay
      // clear of the bottom-right cluster, and under that cap its controls fall
      // below the 44px tap target. The cube gives way instead — it is the
      // reclaimable half of that cluster. Nothing here keys on the viewport
      // width: a part with no animations, or one whose bar fits, keeps its cube
      // at every size. syncViewcubeHidden and the viewcube itself are both
      // declared above this point, so this can never fire into a hole.
      onCrowded: (crowded) => {
        cubeHiddenForCrowding = crowded;
        syncViewcubeHidden();
      },
    });
    if (animCtl) cleanup.defer(() => animCtl.detach());
    // The opening autoplay's first frame, written before the kernel's `ready` sends
    // the first build (the worker answers asynchronously, so nothing has been sent
    // yet): the first build lands in the pose playback starts from and a cached
    // preview is drawn in, so no piece jumps as it replaces its preview mesh, and
    // none jumps again when autoplay starts. See primeOpening.
    animCtl?.primeOpening();
    // Sketch mode takes the transport bar's slot: the host floats its own
    // composer there (partforge-cloud's sketch composer), and ink is stored in
    // screen space against the pose it was drawn over — a playing animation
    // under it is meaningless. STOP first, then hide: hiding first leaves a
    // frame where an animation still drives the model beneath a bar that is
    // already gone. Playback does not resume on the way out; "stop" is the
    // contract, and notifyUserEdit is the same pause a user's own control edit
    // performs.
    if (annotateMode && animCtl) {
      cleanup.defer(annotateMode.onModeChange(() => {
        const on = annotateMode.isEnabled();
        if (on) animCtl.notifyUserEdit();
        animCtl.setHidden(on);
      }));
    }

    // Re-run the active view under the current caching setting, so toggling the
    // ?debug switch updates the readout for the same design without a param change.
    function forceRegen() {
      pendingPosed.clear(); // this rebuild is not the pose edit's — don't credit it
      for (const n of viewSubParts(part, view(), params)) { cache.forget(n); spotPieceKeys.delete(n); }
      refreshView();
      loop.kick();
    }

    const onStlClick = () => {
      ui.showBusy("exporting STL");
      service.send({ type: "export-stl", view: view(), params, quality: "print" }, backendFor());
    };
    if (els.exports.stl) {
      els.exports.stl.addEventListener("click", onStlClick);
      cleanup.defer(() => els.exports.stl.removeEventListener("click", onStlClick));
    }

    // Through the export controller, which runs a part with organic sub-parts in two legs
    // (mesh them on Manifold, then write on OCCT) and a plain one as the single OCCT job.
    const onStepClick = () => {
      ui.showBusy("exporting STEP");
      exportCtl.exportParts({
        format: "step",
        onProgress: (phase) => { ui.showBusy(phase); ui.setStatus(`${phase}…`); },
      }).then(() => {
        ui.hideBusy();
        ui.setStatus("STEP downloaded");
      }, (e) => {
        ui.hideBusy();
        ui.setStatus(`failed: ${e?.message ?? e}`, true);
      });
    };
    if (els.exports.step) {
      els.exports.step.addEventListener("click", onStepClick);
      cleanup.defer(() => els.exports.step.removeEventListener("click", onStepClick));
    }

    const on3mfClick = () => {
      ui.showBusy("exporting 3MF");
      service.send({ type: "export-3mf", view: view(), params, quality: "print" }, backendFor());
    };
    if (els.exports.threeMf) {
      els.exports.threeMf.addEventListener("click", on3mfClick);
      cleanup.defer(() => els.exports.threeMf.removeEventListener("click", on3mfClick));
    }

    // Optional host-page viewer chrome (reframe / theme) + camera persistence.
    const chrome = attachViewerControls(viewer, els.chrome, { tooltip });
    cleanup.defer(() => chrome.detach());

    // Full teardown of everything this mount created. Idempotent. A disposed runtime
    // can never surface a late build result (workers are terminated, the loop is
    // terminal), which is what makes cross-mount swap races safe for embedders.
    function dispose() {
      cleanup.dispose();
    }

    // Off-loop offscreen thumbnail: builds `viewName` (or the part's resolved
    // default when omitted/unknown) via captureBuild's correlated channel, then
    // renders it in a throwaway scene via viewer.renderMeshPayloads. Never
    // touches the active tab, getView(), or the live scene — best-effort: any
    // failure, including a resolved-null from a worker build failure (4A
    // settles rather than throwing), returns null. `opts` is spread last, so
    // renderMeshPayloads' own options (including `background` and
    // `style`: "thumbnail" by default, "cad" for the agent look) pass straight
    // through from the caller.
    // The view's readable lines at `at` as display-mesh payloads, with no feature
    // edges (an empty array, never undefined, which would derive them by angle).
    function linePayloads(target, at) {
      let d;
      try { d = resolveParams(part, at).d; } catch { return []; }
      return lineMeshes(part, target, d)
        .filter((l) => l.mesh && l.mesh.positions.length > 0)
        .map((l) => ({ name: l.name, line: l.line, ...l.mesh, triangles: l.mesh.indices.length / 3, edges: new Float32Array(0), display: l.display }));
    }
    const captureView = async (viewName, opts = {}) => {
      try {
        const target = (viewName && part.views?.[viewName]) ? viewName : resolveDefaultView(part);
        // The live params are written in place and the build is awaited: the lines are
        // solved at this copy, the params the pieces were built at.
        const at = { ...params };
        const subparts = viewSubParts(part, target, at);
        if (!subparts.length) return null;
        const meshes = await captureBuild.request({ subparts, view: target, params: at, backend: backendFor() });
        if (!meshes || !meshes.length) return null; // 4A resolves null on a worker build failure
        // The view's declared lines ride along as display meshes with their own
        // `display` (as `partforge render` draws them); a part with no lines derives
        // nothing extra, and a line that cannot be read is left out.
        const payloads = normalizeLines(part).length ? [...meshes, ...linePayloads(target, at)] : meshes;
        return viewer.renderMeshPayloads(payloads, { size: 640, quality: 0.8, angle: "iso", ...opts });
      } catch {
        return null; // best-effort: a failed thumbnail never breaks the caller
      }
    };

    // Host chrome buttons joining the mount's shared tooltip (the one the
    // viewbar and cutaway buttons already use). Bindings are detached by
    // dispose() via the cleanup stack; a host detaching earlier is fine —
    // attachButtonTooltips.detach is idempotent.
    const attachHostTooltips = (entries) => {
      const binding = attachButtonTooltips(tooltip, entries);
      cleanup.defer(() => binding.detach());
      return binding;
    };

    // Set by the first cleanup to run at dispose (LIFO): late async work checks it.
    let disposed = false;
    cleanup.defer(() => { disposed = true; });

    // The cached preview: a GLB from partforge/gltf, decoded off the worker path
    // and drawn through setSubGeometry like any delivery — so the first live
    // `meshes` reply replaces it in place, sub-part by sub-part, and showView
    // keeps the camera (the view was already framed). Only a file for the view on
    // screen is drawn, and only its sub-parts of that view; anything else — or a
    // file that will not decode — is logged once and ignored.
    if (preview != null) {
      // Loaded on demand: the GLTFLoader and meshopt decoder behind it stay out
      // of every bundle that never passes a preview.
      import("./gltf/decode-preview.js").then(({ decodePreviewGlb }) => (
        disposed ? null : decodePreviewGlb(preview)
      )).then((decoded) => {
        if (decoded == null) return;
        const { view: previewView, meshes, lines: fileLines = [] } = decoded;
        if (disposed || liveDelivered) return; // live geometry always wins
        const current = view();
        if (previewView != null && previewView !== current) {
          console.warn(`partforge: preview ignored — it shows view "${previewView}", the viewer opened on "${current}"`);
          return;
        }
        const needed = viewSubParts(part, current, params);
        const shown = meshes.filter((m) => needed.includes(m.name));
        if (shown.length === 0) {
          console.warn("partforge: preview ignored — none of its meshes is a sub-part of the view on screen");
          return;
        }
        measureMode.setEnabled(false);
        annotateMode?.setEnabled(false);
        // Posing has no toggle to turn back on: the preview gate suppresses it
        // (syncPoseSuppression) and lets it go when the live build lands.
        previewGate.start();
        // The file's tubes for the lines this view draws (never a `hidden` one), shown with its meshes.
        if (lineScene) {
          const declared = new Set(drawnLines(part, current).map((l) => l.name));
          previewLines = fileLines.filter((l) => declared.has(l.line));
          if (!previewLines.length) previewLines = null;
          lineView = null; // the showView below draws them
        }
        for (const m of shown) { viewer.setSubGeometry(m.name, m); skin.forget(m.name); provisional.delete(m.name); lastExact.set(m.name, m); }
        refreshView();
      }).catch((error) => {
        if (!disposed) console.warn(`partforge: preview ignored — ${error?.message ?? error}`);
      });
    }

    // The sub-parts of the view on screen, or null unless every one is built at the
    // live params.
    function builtSubParts() {
      const needed = viewSubParts(part, view(), params);
      return needed.length > 0 && missingParts().length === 0 ? needed : null;
    }

    // runtime.getMorphTarget: what the morph player grows into (viewer.js).
    const getMorphTarget = () => (disposed || previewGate.isActive() || !builtSubParts() ? null : viewer.getMorphTarget());

    // runtime.exportPreview: the view on screen as a preview GLB — every sub-part's
    // drawn mesh with its fast-path pose baked in, the posed meshes a headless
    // buildView returns. Only the view on screen (no other view's meshes are held),
    // only when it is fully built at the live params (missingParts covers both a
    // first build and an edit still rebuilding), never a cached preview. The
    // view's autoplay animation rides along as channels when every track is
    // place-only (samplePreviewAnimation decides; otherwise the file is still).
    // The file also carries the params its meshes sit at: the live ones, with the
    // BAKED animation's t = 0 values over them (openingParams) — a baked
    // animation's tracked meshes decode at its first frame; a still file, the live ones.
    // A cage body's ties ride along (encoder version 7) when the mesh on screen is its
    // last exact canonical delivery, not deformed by a drag, with one tie per vertex;
    // with them goes the fast-path pose that maps their frame onto the positions. The file
    // stores one cage's ties only: those of several cages (no top-level key) stay behind.
    // The encoder loads on first use: a host that never exports never pays for it.
    function withTies(payload) {
      const exact = lastExact.get(payload.name);
      const ties = exact?.ties;
      if (ties?.key == null || exact.frame !== "canonical" || provisional.has(payload.name) || skin.isDeformed(payload.name)
        || ties.tri?.length * 3 !== payload.positions.length) return payload;
      return { ...payload, ties: { key: ties.key, level: ties.level, tri: ties.tri, w: ties.w, pose: payload.pose ?? null } };
    }
    async function exportPreview({ view: wanted } = {}) {
      if (disposed) throw new Error("exportPreview: this mount is disposed");
      if (previewGate.isActive()) throw new Error("exportPreview: a cached preview is showing — wait for the first build");
      const current = view();
      if (wanted != null && wanted !== current) {
        throw new Error(`exportPreview: "${wanted}" is not the view on screen ("${current}")`);
      }
      const needed = builtSubParts();
      if (!needed) throw new Error("exportPreview: the view on screen is not fully built");
      const meshes = needed.map((name) => viewer.getSubMeshPayload(name)).filter(Boolean).map(withTies);
      // The view's autoplay animation, sampled at the params the meshes above were
      // built at. Build reads come from the cache's stamps; null (no stamp, or an
      // every-param stamp) is unknown, so the animation is left out.
      const animation = samplePreviewAnimation(part, current, params, {
        buildReads: (name) => (cache.hasStamp(name) ? cache.readsOf(name) : null),
      });
      const opening = openingParams(part, current, params, animation?.anim ?? null);
      // The view's lines ride along at the file's params (encoder version 8), re-solved
      // there rather than read off the live scene: a baked animation opens at its t = 0.
      const lines = normalizeLines(part).length ? linePayloads(current, opening) : [];
      const { encodePreviewGlb } = await import("./gltf/encode-preview.js");
      return encodePreviewGlb({ meshes: [...meshes, ...lines], part, view: current, params: opening, ...(animation ? { animation } : {}) });
    }

    return makeHandle({
      ready, dispose, viewer, setParams, whenSettled, units,
      // No capture reads a pose drag's deformed mesh: the hold keeps a slider input
      // during an async capture from deforming it again. Nor a two-stage delivery's
      // provisional stage, which has no exact base to put back: the capture throws
      // instead — checked BEFORE the hold is taken, so a throw never leaks one.
      beforeCapture: () => {
        const inView = viewSubParts(part, view(), params);
        if (inView.some((n) => provisional.has(n))) throw new Error("captureViews: the view on screen is not fully built");
        // The restore below forgets that a drag drew its pose unchecked: check it first.
        skin.checkSettled();
        const release = skin.hold();
        skin.restoreAll();
        return release;
      },
      isPreviewActive: () => previewGate.isActive(),
      pendingCutaway: () => (!cutawayRestored ? viewerState?.cutaway ?? null : null),
      exportPreview,
      getMorphTarget,
      attachTooltips: attachHostTooltips,
      setHostPane: paneTabs.setHostPane,
      setRailLayout: paneTabs.setRailLayout,
      getView: view,                         // () => tabsCtl.current()
      // `opts` may be null from a host (a destructuring default covers only undefined).
      listSubParts: (opts) => subPartRows(part, { view: opts?.view ?? view(), params, overrides: viewer.getDisplayOverrides?.() ?? {} }),
      openAppearance: (name) => viewStyle.openCard?.(name) ?? false,
      setDisplaySaveState: (state) => { viewStyle.setSaveState?.(state); selPopover?.refreshSaveState(); },
      selection: selPopover ? {
        setSlotHeight: (px) => selPopover.setSlotHeight(px),
        onSlotChange: (cb) => selPopover.onSlotChange(cb),
        onClose: (cb) => selPopover.onClose(cb),
        close: () => selPopover.close(),
        isOpen: () => selPopover.isOpen(),
        onReveal: (cb) => { revealListeners.add(cb); return () => revealListeners.delete(cb); },
      } : null,
      selectionState: () => {
        const st = selPopover?.getState();
        const point = st ? viewer.getHeldAnchorPoint?.() : null;
        return st && point ? { subPart: st.subPart, point, page: st.page } : null;
      },
      setView: (name) => tabsCtl.select(name),
      captureView,
      photoView: photoViews.request,
      getPanelState: () => panelRef?.getState() ?? {},
      getPanelErrors: () => panelRef?.errors() ?? [],
      // The param keys relevant to a pick — today the clicked sub-part's recorded
      // reads (spec §5). The one place a host asks "which controls shape this?".
      controlsFor: (selection) => subPartParamKeys(part, view(), params, displayReadsOf, selection?.subPart),
      // A sheet part's row carries its stock, evaluated here on the main thread at the
      // live params the way enabled() is, and omitted when it cannot be (export-rows.js).
      listExportableParts: () => exportableRows(part, params),
      listExportFormats: exportFormatList,
      exportParts: (opts) => exportCtl.exportParts(opts),
      describeKit: () => describeKitRows(part, params),
      exportKit: (opts) => exportCtl.exportKit(opts),
      warmExportKernel: () => exportCtl.warmKernel(),
      animation: animCtl?.runtime ?? null,
      picking: onPick ? {
        isEnabled: () => pickingOn,
        setEnabled: (on) => { pickingOn = !!on; },
      } : null,
      measure: {
        isEnabled: measureMode.isEnabled,
        // Held off while a cached preview shows (no feature ids to dimension).
        setEnabled: (on) => { if (on && previewGate.isActive()) return; measureMode.setEnabled(on); },
        clearPins: measureMode.clearPins,
        pinCount: measureMode.pinCount,
      },
      // Pose mode (spec 2026-10-30 §4): null-free like measure — a part with no
      // handles gets the no-op stand-in. handlePoints() is where each shown
      // handle's grab points sit on the canvas (CSS px from its top-left), for a
      // host's own coach marks and for scripts/check-pose.mjs.
      pose: poseMode ? {
        // The host's switch, on by default. Posing is LIVE only while it is on and no
        // measure, sketch, cutaway or cached preview holds it off (isLive).
        isEnabled: poseMode.isEnabled,
        setEnabled: poseMode.setEnabled,
        isLive: poseMode.isLive,
        pinCount: poseMode.pinCount,
        releasePins: poseMode.releasePins,
        handlePoints: poseMode.handlePoints,
        // Test hook only (scripts/check-pose.mjs): the aim gizmo on screen, or null —
        // its centre and a grabbable point on each ring, CSS px on the canvas.
        __aimGizmo: () => poseMode.aimGizmoPoints(),
        // Test hooks only (scripts/check-pose.mjs): the joint gizmo on screen, or null, and
        // every joint with rings (where to hover to show them), CSS px on the canvas.
        __jointGizmo: () => poseMode.jointGizmoPoints(),
        __jointRings: () => poseMode.jointRingPoints(),
        // Test hook only (scripts/check-pose.mjs): every pin badge drawn — the pinned point
        // (part coordinates) and where it sits on the canvas.
        __pinPoints: () => poseMode.pinPoints(),
        // Test hook only (scripts/check-pose.mjs): a pose drag is past its threshold.
        __isDragging: () => poseMode.isDragging(),
        // Test hook only (scripts/check-pose.mjs): what the readout chip shows, or null.
        __chip: () => poseChip?.state() ?? null,
        // Test hook only (scripts/check-pose.mjs): what the live drag readout shows, or null.
        __dragReadout: () => poseReadout?.text() ?? null,
        // Test hook only (scripts/check-pose.mjs): what the pose overlay draws now and whether
        // it claims the hover (a grab cursor, the model's tooltip held off).
        __drawn: () => ({ objects: poseMode.drawnObjects(), claims: poseMode.claimsHover() }),
        // Test hook only (scripts/check-pose.mjs): what one sub-part's mesh shows
        // right now — its material's opacity and its geometry's identity — so the
        // check can see ghost and delivery land in the same frame.
        __subPart: (name) => {
          const m = viewer.__subMesh?.(name);
          return m ? { opacity: m.material?.opacity ?? 1, geometry: m.geometry?.uuid ?? null } : null;
        },
        // Test hook only (scripts/check-pose.mjs): the realistic floor as placed, or null.
        __ground: () => viewer.__ground?.() ?? null,
        // Test hooks only (scripts/check-pose.mjs): the collision index (indexed sub-parts,
        // queue size, the pair tinted) or null without collisions; the last onDragEnd payload.
        __collide: () => poseCollide?.state() ?? null,
        __lastDragEnd: () => (lastDragEnd ? { ...lastDragEnd } : null),
      } : null,
      poseState: () => (poseMode && poseMode.pinCount() > 0 ? { pins: poseMode.getPins() } : null),
      annotate: annotateMode ? {
        isEnabled: annotateMode.isEnabled,
        setEnabled: (on) => { if (on && previewGate.isActive()) return; annotateMode.setEnabled(on); },
        undo: annotateMode.undo,
        clear: annotateMode.clear,
        strokeCount: annotateMode.strokeCount,
        send: annotateMode.send,
        onInkChange: annotateMode.onInkChange,
        onModeChange: annotateMode.onModeChange,
      } : null,
      projection: {
        get: () => viewer.getProjection(),
        set: (mode) => viewer.setProjection(mode),
        onChange: (cb) => viewer.onProjectionChange(cb),
      },
      pickMarker: {
        hold: () => viewer.holdFlashPoint(),
        release: () => viewer.releaseFlashPoints(),
        onAnchorChange: (cb) => viewer.onFlashAnchorChange(cb),
      },
      renderMode: {
        get: () => viewer.getRenderMode(),
        set: async (mode) => { await setHostLook({ mode }); return viewer.getRenderMode(); },
        onChange: (cb) => viewer.onRenderModeChange(cb),
      },
      environment: {
        get: () => viewer.getEnvironment(),
        set: async (id) => { await setHostLook({ environment: resolveEnvironmentId(id).id }); return viewer.getEnvironment(); },
        onChange: (cb) => viewer.onEnvironmentChange(cb),
        list: () => Object.values(ENVIRONMENTS).map(({ id, label }) => ({ id, label })),
      },
      viewStyle: {
        get: () => looks.lookOf(view()).style,
        setMain: (id) => { looks.setMainPick(id); return syncLook(); },
        force: (id) => { looks.setForce(id); return syncLook(); },
        onPick: (cb) => { pickListeners.add(cb); return () => { pickListeners.delete(cb); }; },
      },
      viewStyles: looks.picks,
      declaresMaterials: declaresMaterials(part),
      // The agent's realistic captures: one scene, whichever tab the person has open.
      renderViews: (viewNames, opts) => viewer.renderViews(viewNames, { ...opts, environment: looks.captureEnvironment() }),
    });
  } catch (error) {
    try {
      cleanup.dispose();
    } catch (cleanupError) {
      const cleanupErrors = cleanupError instanceof AggregateError
        ? cleanupError.errors
        : [cleanupError];
      throw new AggregateError(
        [error, ...cleanupErrors],
        "partforge mount construction and cleanup failed",
      );
    }
    throw error;
  }
}
