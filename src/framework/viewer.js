import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { guardStaleTouches } from "./stale-touch-guard.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { smoothLineMaterial } from "./smooth-lines.js";
import { UltraHDRLoader } from "three/addons/loaders/UltraHDRLoader.js";
import { buildCadMaterial, buildPhysicalMaterial, ghostOffset } from "./materials/physical.js";
import { grainAxisFor, setGrainAxis } from "./materials/patterns.js";
import { ensureBoxUVs } from "./materials/uv.js";
import { loadEnvironmentRig } from "./materials/environment.js";
import { assetUrl } from "./materials/assets.js";
import { cadAppearance, resolveEnvironmentId } from "./materials/resolve.js";
import { ENVIRONMENTS } from "./materials/environments.js";
import { boxPlyFrame, burnsFor, realisticDisplay } from "./materials/sheet-look.js";
import { effectiveDisplay, mergeOverride, sanitizeDisplayPatch, subPartVisibility, APPEARANCE_OVERRIDE_KEYS, VIEWING_KEYS } from "./materials/overrides.js";
import { neutralToneMapToSrgb8 } from "./materials/tonemap-readback.js";
import { createMaterialThumbCache, thumbDisplay } from "./materials/thumb-cache.js";
import { createCutaway } from "./cutaway.js";
import { CUTAWAY_OVERLAY_RENDER_ORDER } from "./cutaway-render.js";
import { flashWorldRadius, projectToScreen, anchorMoved } from "./pick-flash.js";
import { createCameraTween } from "./camera-tween.js";
import { orbitPose } from "./camera-orbit.js";
import { orthoFrustum, perspectiveDistance, isFaceAligned, FACE_ALIGN_COS } from "./projection.js";
import { depthRangeFor } from "./depth-range.js";
import { updateBounds } from "./geometry-bounds.js";
import { addViewerLights, captureLightPoses, createCaptureLights, createHemisphereLight } from "./viewer-lighting.js";
import { makeCaptureCamera, recenteredView, captureDepthRange, coverRenderFrame } from "./capture-frame.js";
import { CANONICAL_VIEWS, cameraPoseForView, cameraCueForPose } from "./view-angles.js";

import { srgbEncodeInPlace, RENDER_STYLES, getRenderStyle, CAD_LIGHT_THEME, CAD_DARK_THEME, BENCH_LOOK } from "./renderStyles.js";
import { createCuttingMat, paintUnderPart } from "./cutting-mat.js";
import { stylePose, modelToWorld } from "./style-camera.js";
import { contactShadowMask, LIVE_SHADOW_PACE } from "./contact-shadow.js";
import { CEL, celGroundLightWorld, celField } from "./cel/cel-style.js";
import { buildCelMaterial, aimCelLight, restCelLight } from "./cel/cel-material.js";
import { createCelInk, CEL_LAYER } from "./cel/cel-ink.js";
import { createCelGround } from "./cel/cel-ground.js";
import { buildContactShadowPlane } from "./contact-shadow-plane.js";
export { srgbEncodeInPlace }; // was exported from here; keep the name importable

// Readback (a realistic capture's target) → linear floats: half-float bits,
// or linear bytes from the 8-bit fallback target.
function readbackToLinear(buf) {
  const out = new Float32Array(buf.length);
  if (buf instanceof Uint16Array) for (let i = 0; i < buf.length; i++) out[i] = THREE.DataUtils.fromHalfFloat(buf[i]);
  else for (let i = 0; i < buf.length; i++) out[i] = buf[i] / 255;
  return out;
}

// Can a realistic capture render HDR into a half-float target and read it
// back? Both halves fail SILENTLY otherwise: three's readRenderTargetPixels
// logs and returns when the type is not readable, and gl.readPixels with
// RGBA/HALF_FLOAT raises an unseen INVALID_OPERATION unless that is the
// implementation's read type — either way the buffer stays zero and the
// capture is a valid, all-black JPEG. `readable` is three's
// capabilities.textureTypeReadable(HalfFloatType) (needs a colour-buffer
// float extension, which is also what makes the target renderable);
// `readType` is the implementation read type for a bound, complete
// half-float framebuffer, or null when no GL context was there to ask (a
// failed probe passes something that is not `halfFloat`).
export function halfFloatCaptureSupported({ readable, readType = null, halfFloat = null }) {
  if (readable !== true) return false;
  return readType === null || readType === halfFloat;
}

// Render a set of canonical views without disturbing the live camera/canvas.
// `renderer.renderOffscreen(pose)` does the GL work (temp camera → offscreen
// target → readback → JPEG data URL); injected so this is unit-testable without
// a GL context. The grid is hidden for the whole synchronous pass and restored.
// `poseFor(view)`, when given, places each view's camera in place of
// cameraPoseForView(view, bounds) — the viewer passes the cad style's fit.
export function captureViewsFromScene(viewNames, { renderer, liveCamera, grid, bounds, sceneBounds, hidden = [], reveal = [], poseFor }) {
  const views = (viewNames?.length ? viewNames : ["iso", "front", "top"])
    .filter((v) => CANONICAL_VIEWS.includes(v))
    .slice(0, CANONICAL_VIEWS.length);
  const before = liveCamera.position.clone();
  const gridWasVisible = grid?.visible;
  if (grid) grid.visible = false;
  const hiddenWas = hidden.map((o) => o.visible);
  for (const o of hidden) o.visible = false;
  // `reveal`: [{ show, restore }] — sub-parts the user hid or faded, shown as
  // if untouched for THIS pass only (agent renders must never miss a piece).
  for (const r of reveal) r.show();
  try {
    return views.map((view) => {
      const pose = poseFor ? poseFor(view) : cameraPoseForView(view, bounds);
      // `bounds` frames (half the max extent, by cameraPoseForView's contract)
      // when there is no `poseFor`; `sceneBounds` is the sphere the depth planes
      // must hold. The grid is hidden for this whole pass, so the part alone is
      // in the second one.
      return { view, dataUrl: renderer.renderOffscreen(pose, { sceneBounds }) };
    });
  } finally {
    for (const r of reveal) r.restore();
    if (grid) grid.visible = gridWasVisible;
    hidden.forEach((o, i) => { o.visible = hiddenWas[i]; });
    liveCamera.position.copy(before); // belt-and-suspenders: never leak camera state
  }
}

// The off-loop thumbnail capture (renderMeshPayloads, behind the handle's
// captureView) renders a THROWAWAY scene, so it gets no background from the
// live scene's theme. Its background is the product-shot style's light
// background (renderStyles.js): fixed, and never following the viewer theme,
// because a thumbnail is baked at capture time and displayed later under host
// chrome this renderer cannot know. Retune it in renderStyles.js, on real
// captures against the CPU renderer's parity check, not by eye on the hex.
export const THUMBNAIL_BG = RENDER_STYLES.thumbnail.background;

// Resolve renderMeshPayloads' `background` option to what Scene.background
// wants. Exported for its own sake: renderMeshPayloads needs a GL context and
// so is untestable directly, and this is the whole of the decision. `null` is
// a real escape hatch — the pre-existing no-background behaviour, clearing to
// the renderer's clear colour — so it is passed through rather than treated as
// "unset"; only `undefined` (an absent option) takes the default.
export function thumbnailBackground(background = THUMBNAIL_BG) {
  return background === null ? null : new THREE.Color(background);
}

// Render the LIVE camera's current framing offscreen, once, at a caller-chosen
// resolution — the showcase capture behind the runtime handle's captureCurrent.
// Same injected-renderer split as captureViewsFromScene so it runs without a GL
// context: pose comes from the live camera (never a canonical pose), the output
// long edge is `size` clamped into [256, maxTextureSize], and the short edge
// follows the live camera's aspect so the capture matches what the user framed.
//
// `recenter: true` (opt-in; the default keeps the exact viewport framing) renders
// the largest centred sub-window that still holds every visible vertex — a
// showcase image with the part in the middle and equal margins — and leaves the
// framing alone when the geometry runs off the frame, since a user who zoomed
// past the part's edge framed that crop on purpose. The extent is projected
// through the same camera the render uses (capture-frame.js), so it is exact;
// `meshes` are the visible sub-part meshes it reads.
//
// `width` and `height` together (0.194.0, mountPreview's capture) fix the output
// size instead: the live framing cropped to cover it (coverRenderFrame), `size`
// and `recenter` ignored, scaled down as a pair if either edge passes the texture
// cap. `type` is the data URL's MIME type (default JPEG; `quality` applies to
// the lossy ones). `output: "canvas"` (renderCurrent) asks the renderer for the
// 2-D canvas instead of a data URL; omitted, the renderer is not told at all.
export function captureCurrentFromScene(
  { size = 2048, hideGrid = true, quality = 0.9, recenter = false, width: outWidth, height: outHeight, type = "image/jpeg", output } = {},
  { renderer, liveCamera, target, grid, maxTextureSize, projection = "perspective", orthoHalfH, meshes, sceneBounds },
) {
  const MIN_SIZE = 256;
  // WebGL2 guarantees MAX_TEXTURE_SIZE >= 2048; only trust a larger reported cap.
  const long = Math.min(Math.max(Math.round(size) || MIN_SIZE, MIN_SIZE), maxTextureSize ?? 2048);
  // An OrthographicCamera has no `aspect` — its aspect lives in the frustum. Read
  // it there, or the capture comes back SQUARE from a wide viewport the moment the
  // view goes ortho: silent, and only wrong in the saved image.
  const aspect = liveCamera.aspect
    || (liveCamera.isOrthographicCamera
      ? (liveCamera.right - liveCamera.left) / (liveCamera.top - liveCamera.bottom)
      : 0)
    || 1;
  const width = aspect >= 1 ? long : Math.max(1, Math.round(long * aspect));
  const height = aspect >= 1 ? Math.max(1, Math.round(long / aspect)) : long;
  const pose = { position: liveCamera.position.toArray(), up: liveCamera.up.toArray(), target };
  // fov is meaningless under an ortho camera; orthoHalfH replaces it. The
  // CANONICAL capture path deliberately never passes either — agent-facing
  // renders stay perspective regardless of what the user is looking at.
  const fov = liveCamera.fov ?? 45;
  // Null means "keep the viewport framing": part cropped by the viewport,
  // already centred, or nothing to measure.
  const fixed = outWidth !== undefined && outHeight !== undefined;
  const frame = fixed
    ? coverRenderFrame({ aspect, ...fitTextureCap(outWidth, outHeight, maxTextureSize ?? 2048) })
    : (recenter && recenteredView(pose, { aspect, fov, projection, orthoHalfH, meshes, long, sceneBounds }))
      || { width, height };
  const before = liveCamera.position.clone();
  const gridWasVisible = grid?.visible;
  if (grid && hideGrid) grid.visible = false;
  try {
    return renderer.renderOffscreen(pose, {
      ...frame, fov, quality, type, projection, orthoHalfH, sceneBounds, ...(output !== undefined && { output }),
    });
  } finally {
    if (grid && hideGrid) grid.visible = gridWasVisible;
    liveCamera.position.copy(before); // belt-and-suspenders: never leak camera state
  }
}

// A fixed capture size held under the GPU's texture cap, aspect kept.
function fitTextureCap(width, height, cap) {
  const k = Math.min(1, cap / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

// Options (all default to today's viewer): `transparent` clears the canvas to
// alpha 0 in CAD mode (no theme background, no grid) so the host page shows
// through — realistic mode keeps its environment backdrop; `contactShadow`
// draws the product shot's soft contact shadow (contact-shadow.js, the mask
// captures use) under the part in CAD mode, on the live scene; `zoom` / `pan`
// false turn those OrbitControls gestures off (a wheel then scrolls the page).
// `frameFill` (0 < f <= 1) changes how frameTo frames: the framed assembly's
// posed bounding box, PROJECTED from the kept view direction, spans that
// fraction of the viewport along its limiting axis, centred on the horizontal
// vertex centroid; `frameSwept` frames the model swept a full turn about the
// vertical instead (a turntable never clips).
// Unset keeps the fixed r·2.6 + 6 distance. mountPreview's presentation
// options are the caller.
// `edgeWidth` (CSS px, default 1) and `edgeOpacity` (0 < o <= 1, default 1)
// style the CAD feature edge lines; a small preview reads them as heavy at the
// default. Fades multiply into the opacity rather than replacing it.
// `framePoses` (with `frameFill`, not `frameSwept`) is a list of
// { sub-part name → pose matrix } maps — the poses an animation passes through
// (preview-player's animationPoses) — and the fill framing then fits the model
// in every one of them as well as as shown, so a part that swings out of its
// first pose's outline stays in frame.
// `floor: "mat"` (mount's) is the workbench: a ruled cutting mat in place of the
// grid (cutting-mat.js) with a contact shadow that follows the part, and, in the
// light theme, BENCH_LOOK's brighter scene. It is a LIVE look: every agent-facing
// capture steps out of it (withCaptureLook). Ignored by a transparent viewer.
// The mat is drawn only while there is something on it. `reveal` (true, false or a
// function asked each time) says whether the scene eases in when it first has.
export function createViewer(container, part, {
  transparent = false, contactShadow = false, zoom = true, pan = true, frameFill = null, frameSwept = false,
  edgeWidth = 1, edgeOpacity = 1, framePoses = null, floor = "grid", reveal = true,
} = {}) {
  const names = Object.keys(part.parts);
  // Membership for host-supplied names. subMesh, cadMats and part.parts are
  // plain objects, so "toString" or "constructor" would read as present on
  // them; every name a host hands the override API is checked here instead.
  const nameSet = new Set(names);
  const has = (name) => nameSet.has(name);

  // --- renderer / scene / camera --------------------------------------------
  const renderer = new THREE.WebGLRenderer(transparent
    ? { antialias: true, stencil: true, alpha: true }
    : { antialias: true, stencil: true });
  if (transparent) renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.appendChild(renderer.domElement);

  // Declared up here, not beside setActive() below, because the initial resize()
  // runs during construction and reads it.
  let active = true;

  const scene = new THREE.Scene();

  // Light/dark scene palettes (the page chrome is themed separately, via CSS on the
  // host page). A part can override the dark background through meta.background.
  const THEME = {
    dark:  { bg: part.meta?.background ?? CAD_DARK_THEME.bg, grid: [0x2c333d, 0x222831], line: CAD_DARK_THEME.line },
    light: { bg: CAD_LIGHT_THEME.bg, grid: [0xc4ccd6, 0xd6dce4], line: CAD_LIGHT_THEME.line },
  };
  // CAD mode's backdrop and grid; a transparent viewer has neither.
  const bench = floor === "mat" && !transparent;
  let captureLook = false; // withCaptureLook: an agent-facing capture is being drawn
  const benchLit = (mode) => bench && mode === "light" && !captureLook;
  const cadBackground = (mode) => (transparent ? null : new THREE.Color(benchLit(mode) ? BENCH_LOOK.bg : THEME[mode].bg));
  const cadGrid = !transparent;
  scene.background = cadBackground("dark");

  let currentTheme = "dark";
  const themeListeners = new Set();
  function onThemeChange(cb) { themeListeners.add(cb); return () => themeListeners.delete(cb); }

  // Two cameras, one active. The perspective camera stays the source of truth
  // for fov and aspect; the ortho camera borrows both through projection.js so
  // a swap never changes the part's size on screen.
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(18, 12, 18);
  const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  orthoCamera.position.copy(camera.position);
  let activeCamera = camera;
  let projectionMode = "perspective";
  const projectionListeners = new Set();
  // The view direction (target -> camera) orthographic was entered on. The
  // projection is AUTOMATIC (Fusion 360's "Perspective with Ortho Faces"): a
  // view cube face click settles into ortho, and the first frame the direction
  // has turned off this axis — a rotation, never a pan or zoom — swaps back to
  // perspective. Non-null exactly while ortho is live. See checkAutoProjection.
  let orthoAxis = null;
  // Bumped by every change to what a ray down the view axis could hit — see
  // sizeMatchDepth. Declared up here because the geometry setters bump it.
  let matchGeneration = 0;

  const controls = new OrbitControls(activeCamera, renderer.domElement);
  controls.enableDamping = true;
  controls.enableZoom = zoom !== false;
  controls.enablePan = pan !== false;
  // A finger a host gesture swallowed would otherwise stay "down" forever in
  // whatever it went down on — the controls (every later drag zooms), the view
  // cube, the cutaway handles, measure mode — so the guard watches the whole
  // container they all live in. See stale-touch-guard.js.
  const disposeTouchGuard = guardStaleTouches(container);

  // --- render on demand -------------------------------------------------------
  // The loop ticks every animation frame (controls, tweens, frame listeners —
  // playback, measure, the view cube all run there), but only DRAWS when
  // something asked for it: a still view costs no GPU work. A frame is asked
  // for by: any call through the returned viewer API (wrapped at the bottom of
  // this function — a regen, a pose, a mode switch, a capture), the controls
  // moving the camera (their damping included), a camera tween, input on the
  // stage, and the internal async landings (a texture, a contact shadow, a
  // resize, a marker timing out). Modules that edit the scene graph directly
  // rather than through the API (measure's dims, the hover highlight, the
  // animation driver) call viewer.requestRender() themselves.
  //
  // `graceMs` keeps drawing for a while after the request: input and API calls
  // have follow-ups that land a frame or two later (hover.js picks in its own
  // requestAnimationFrame; a regen's measure dims rebuild on the next tick).
  const INPUT_GRACE_MS = 400;
  const API_GRACE_MS = 150;
  let renderRequested = true; // the first frame
  let renderUntil = 0;
  function requestRender(graceMs = 0) {
    renderRequested = true;
    if (graceMs > 0) renderUntil = Math.max(renderUntil, performance.now() + graceMs);
  }
  // performance.now() of the last pose change, for the cel ground's map-size
  // schedule (prepareCelGround). Set in every mode: it is only read in cel, and
  // a stale stamp is simply "settled". A camera move does not set it: the live
  // ground light is world-fixed, so an orbit leaves the shadow map as it was.
  let celMovedAt = null;
  controls.addEventListener("change", () => requestRender());

  // --- lights + grid --------------------------------------------------------
  const liveLights = addViewerLights(scene);
  // 1 cm grid (mm units): 300 mm wide, 30 divisions -> 10 mm (1 cm) squares.
  const GRID_SIZE = 300, GRID_DIVS = 30;
  let floorY = 0; // world Y of the grid plane; set to the part's bbox bottom in frameTo
  const mat = bench ? createCuttingMat({
    theme: "dark", anisotropy: renderer.capabilities?.getMaxAnisotropy?.() ?? 1, onRedraw: () => requestRender(),
  }) : null;
  let grid = mat?.object ?? new THREE.GridHelper(GRID_SIZE, GRID_DIVS, THEME.dark.grid[0], THEME.dark.grid[1]);
  // How far back an unfilled framing stands, in part extents: a little more with
  // the mat, so its numbers stay in the picture.
  const FRAME_EXTENTS = mat ? 3 : 2.6;
  const gridHalf = () => mat?.half ?? GRID_SIZE / 2;
  // The mat sits a hair under the floor: coplanar with the part's bottom face it
  // would shimmer through it.
  const placeGrid = () => { grid.position.y = mat ? floorY - 1e-3 * mat.half : floorY; };
  // The mat has no size of its own until a part is on it, and the camera no distance:
  // drawn bare, it filled the screen. The grid has always been there.
  let floorShown = !mat;
  grid.visible = cadGrid && floorShown;
  scene.add(grid);

  // --- material + part groups -----------------------------------------------
  const material = new THREE.MeshStandardMaterial({
    color: RENDER_STYLES.cad.material.color,
    metalness: RENDER_STYLES.cad.material.metalness,
    roughness: RENDER_STYLES.cad.material.roughness,
    flatShading: false,
    polygonOffset: true, // push the surface back so edge lines sit cleanly on top
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  // Sub-parts are meshed independently in a shared frame and cached, so any view
  // is composed from cached pieces. `pivot` stands the part's Z axis up (parts are
  // modelled Z-up; this faces the camera); `partsGroup` is recentred per view so
  // the visible assembly sits at the origin.
  const pivot = new THREE.Group();
  pivot.rotation.x = -Math.PI / 2; // model Z (CAD up) -> vertical
  scene.add(pivot);
  const partsGroup = new THREE.Group();
  pivot.add(partsGroup);

  // --- per-sub-part display overrides (materials/overrides.js) ----------------
  // Appearance keys merge over the authored display for EVERY material read
  // below (effectiveDisplayOf); the viewing keys (hidden, opacity) are read only
  // by applySubOpacity / effectiveVisible. Carried by mount in viewerState.
  const displayOverrides = new Map(); // name -> override (never empty)
  const displayListeners = new Set();
  const effectiveDisplayOf = (name) => (has(name) ? effectiveDisplay(part.parts[name]?.display, displayOverrides.get(name) ?? null) : {});
  const isHidden = (name) => displayOverrides.get(name)?.hidden === true;
  const userOpacityOf = (name) => displayOverrides.get(name)?.opacity; // undefined = none

  // Per-sub-part CAD material: the shared default unless the EFFECTIVE display
  // declares appearance (colour, opacity, or a library material flattened for
  // the CAD view — materials/resolve.js cadAppearance).
  function materialFor(name) {
    return buildCadMaterial(effectiveDisplayOf(name), material);
  }
  // …and the one a sub-part WEARS: with no library material it takes the look's
  // drafting finish (applyDraftLook), so it is tagged.
  function draftMaterialFor(name) {
    const m = materialFor(name);
    if (bench && effectiveDisplayOf(name).material == null) m.userData.pfDraft = true;
    return m;
  }

  const subMesh = Object.fromEntries(
    names.map((n) => [n, new THREE.Mesh(new THREE.BufferGeometry(), draftMaterialFor(n))])
  );
  for (const [n, m] of Object.entries(subMesh)) {
    m.name = n;
    m.visible = false;
    // The cel ink's normal+depth prepass draws this layer alone, so it outlines
    // the sub-parts and nothing else (grid, gizmos, caps, pose handles).
    m.layers.enable(CEL_LAYER);
    partsGroup.add(m);
  }

  // CAD-style feature edge lines (anti-aliased "fat" lines), one per sub-part.
  const EDGE_ANGLE = 35; // deg — last-ditch threshold for payloads with no kernel edge data
  // smoothLineMaterial feathers the sides (and makes it blend); clones keep it.
  const lineMaterial = smoothLineMaterial(new LineMaterial({ // ~10% lighter, 1 px by default
    color: THEME.dark.line, linewidth: edgeWidth, opacity: edgeOpacity,
  }));
  lineMaterial.resolution.set(1, 1); // real size set by resize() below
  const subLines = Object.fromEntries(
    names.map((n) => [n, new LineSegments2(new LineSegmentsGeometry(), lineMaterial)])
  );
  for (const l of Object.values(subLines)) {
    l.visible = false;
    partsGroup.add(l);
  }

  // --- animated per-sub-part opacity (display-only) ---------------------------
  // Overrides from the animation driver (spec 2026-08-10-per-view-animations):
  // absent = normal, 0 = fully hidden (mesh AND lines), 0<v<1 = faded on cloned
  // materials. Never touches geometry, params, or exports — this is the display
  // half of "fade a part in, then animate it into place".
  const animOpacity = new Map();     // name -> value in [0, 1)
  const baseMats = Object.fromEntries(names.map((n) => [n, subMesh[n].material]));
  // baseMats is the CURRENT source material per sub-part, which realistic mode
  // re-points at a physical material; cadMats keeps the CAD ones for the way
  // back, and is what dispose() frees.
  const cadMats = { ...baseMats };
  const fadeMats = new Map();        // name -> lazily cloned MeshStandardMaterial
  const fadeLineMats = new Map();    // name -> lazily cloned LineMaterial
  const fadeUnregisters = new Map(); // fade material -> its cutaway unregister fn
  let lastShown = [];                // names last passed to showAssembly
  // Sub-parts whose vertices a pose-drag skin has moved off the delivered mesh
  // (setSubVertices { deformed: true }): their edge lines, which stay as delivered,
  // would float off the surface, so they are hidden until a restore or a new delivery.
  const deformedSubs = new Set();
  // The render mode's LOOK, read by applySubOpacity (feature lines are drawn
  // only in "cad") and the depth range (the realistic ground disc). Declared
  // here, ahead of everything that reads it; the mode itself lives in the
  // realistic-mode block.
  let renderMode = "cad";
  let realisticRig = null;
  let shadowMovedAt = null;          // performance.now() of a pose change the contact shadow has not caught up with
  // The appearance card's sphere thumbnails (renderMaterialThumbnail). Up here,
  // ahead of every look change that clears it (setTheme, enterRealistic, enterCad).
  const materialThumbs = createMaterialThumbCache();
  let _thumbSphere = null;


  // three calls scene.onBeforeRender(renderer, scene, camera, target) at the
  // very start of WebGLRenderer.render — after scene/camera matrixWorld are
  // current, before objects are projected — so visibility set here applies to
  // THAT render with the camera actually doing it: the live canvas, an
  // offscreen capture (renderOffscreen reuses this same `scene`), and the
  // contact shadow's own depth pass (which renders `scene` from below with
  // its own camera, hiding every non-caster and restoring them in `finally`).
  // That restore is not exact for the print bed: if the bed group was already
  // hidden going in, the hook can set it visible for the shadow camera and
  // leave it that way after the pass. Harmless — the next render's hook
  // recomputes the flag for ITS camera before anything is drawn, and the
  // plate lies outside the shadow camera's frustum, so the depth pass never
  // draws it either way. No-op outside realistic mode or for a rig
  // whose environment has nothing to hide (the ground discs already cull by
  // their material's own side).
  const priorSceneOnBeforeRender = scene.onBeforeRender;
  scene.onBeforeRender = (r, s, camera, target) => {
    priorSceneOnBeforeRender?.(r, s, camera, target);
    if (renderMode === "realistic") realisticRig?.updateForCamera?.(camera);
  };

  // A sub-part the user hid, or faded to nothing (the user floor is above 0, so
  // only the animation can), is out of the visible set: the cutaway, the
  // ground, raycast and visible-bounds framing all follow.
  const effectiveVisible = () => lastShown.filter((n) =>
    !isHidden(n) && (animOpacity.get(n) ?? 1) > 0 && (userOpacityOf(n) ?? 1) > 0);

  // A fade clone is a material the cutaway does not own, so it has to be told
  // about the clipping plane explicitly — otherwise a mid-fade part renders
  // un-sectioned while its stencil caps and cut-face outline keep drawing.
  // registerClippableMaterial syncs immediately, so a clone created while the
  // cutaway is already on picks up the current state.
  //
  // Known cosmetic remainder, accepted: the hatch cap keeps its full-strength
  // opacity while the surface above it fades, because the cap derives its
  // colour/opacity from the base material at refreshSourceMaterial time. A part
  // at opacity 0 drops out of the cutaway's visible set entirely, so the cap
  // only over-reads during the transient middle of a fade; re-deriving cap
  // opacity per frame would cost a material rebuild for a state that lasts
  // under a second.
  function fadeMatFor(name) {
    let m = fadeMats.get(name);
    if (!m) {
      m = baseMats[name].clone();
      m.transparent = true;
      m.depthWrite = false;
      ghostOffset(m);
      fadeUnregisters.set(m, cutaway.registerClippableMaterial(m));
      fadeMats.set(name, m);
    }
    return m;
  }
  function fadeLineMatFor(name) {
    let m = fadeLineMats.get(name);
    if (!m) {
      m = lineMaterial.clone();
      m.transparent = true;
      m.resolution.copy(lineMaterial.resolution);
      fadeUnregisters.set(m, cutaway.registerClippableMaterial(m));
      fadeLineMats.set(name, m);
    }
    return m;
  }

  // Re-derive one sub-part's material + visibility from (shown, animation
  // opacity, the user's hide/see-through) through the one pure decision,
  // materials/overrides.js subPartVisibility.
  //
  // Restore ONLY from our own fade clone. showAssembly runs on every regen
  // (mount.js's refreshView) without disabling the cutaway, and an enabled
  // cutaway has swapped these onto its clipped clones
  // (createSectionRenderSet.setEnabled) — an unconditional write here would
  // silently drop clipping on every sub-part on the next param edit.
  // When we just took the mesh off our clone, an enabled cutaway must get the
  // chance to re-claim it onto its clipped clone — the base material we write
  // carries no plane, and nothing else would put it back until the next
  // cutaway toggle or theme change. Guarded on hadFade so the every-regen
  // showAssembly path stays a no-op for un-faded sub-parts.
  function applySubOpacity(name) {
    if (!has(name)) return;
    const mesh = subMesh[name], lines = subLines[name];
    if (!mesh) return;
    const { meshVisible, linesVisible, fade, inked } = subPartVisibility({
      shown: lastShown.includes(name),
      anim: animOpacity.get(name),
      user: userOpacityOf(name),
      hidden: isHidden(name),
      renderMode,
      staticOpacity: effectiveDisplayOf(name).opacity ?? 1,
    });
    if (fade === null) {
      const hadFade = mesh.material === fadeMats.get(name);
      if (hadFade) mesh.material = baseMats[name];
      if (lines.material === fadeLineMats.get(name)) lines.material = lineMaterial;
      if (hadFade) cutaway.resyncSubpart(name);
    } else {
      const fm = fadeMatFor(name);
      fm.opacity = fade;
      mesh.material = fm;
      const flm = fadeLineMatFor(name);
      const so = effectiveDisplayOf(name).opacity ?? 1;
      flm.opacity = so > 0 ? (fade / so) * lineOpacityForMode() : 0; // lines fade by the multiplier alone
      lines.material = flm;
    }
    // A ghost (an authored display opacity below 1, or a fade) writes no
    // depth, so the ink would outline it as if it were solid and hide what
    // shows through it: only a mesh drawn opaque is in the prepass.
    if (inked) mesh.layers.enable(CEL_LAYER);
    else mesh.layers.disable(CEL_LAYER);
    mesh.visible = meshVisible;
    lines.visible = linesVisible && meshVisible && !deformedSubs.has(name);
  }

  /** The animation-channel opacity setSubPartOpacity last left on `name` (1 when none). */
  function getSubPartOpacity(name) {
    return animOpacity.get(name) ?? 1;
  }

  function setSubPartOpacity(name, value) {
    if (!subMesh[name]) return;
    const wasZero = (animOpacity.get(name) ?? 1) <= 0;
    if (value == null || !(value < 1)) animOpacity.delete(name); // null/undefined/NaN/>=1 clear
    else animOpacity.set(name, Math.max(0, value));
    applySubOpacity(name);
    const isZero = (animOpacity.get(name) ?? 1) <= 0;
    if (wasZero !== isZero) {
      // A part faded to (or back from) nothing is a visibility change like
      // showAssembly's, so the remembered size-match surface asks afresh.
      matchGeneration++;
      cutaway.setVisible(effectiveVisible());
      if (realisticRig) shadowMovedAt = performance.now(); // a caster came or went
    }
  }

  function clearSubPartOpacities() {
    if (!animOpacity.size) return;
    const touched = [...animOpacity.keys()];
    animOpacity.clear();
    for (const n of touched) applySubOpacity(n);
    matchGeneration++; // any part that was faded out is visible again
    cutaway.setVisible(effectiveVisible());
  }

  // --- display overrides: the API (spec A.2) -----------------------------------
  function publishDisplay(evt) {
    for (const cb of [...displayListeners]) {
      try { cb(evt); } catch (e) { console.warn("partforge: display listener failed", e); }
    }
  }
  // Re-point one sub-part at the materials its EFFECTIVE display now means, in
  // whichever mode is live — no geometry work (rebaseSubMaterial's contract).
  // A sub-part with no appearance shares the base `material` (buildCadMaterial
  // returns it), which every other such sub-part is also on: never dispose it.
  function rematerialize(name) {
    if (cadMats[name] !== material) cadMats[name]?.dispose();
    const cad = draftMaterialFor(name);
    cadMats[name] = cad;
    if (bench) applyDraftLook();
    const phys = physicalMats.get(name);
    if (phys) { phys.dispose(); physicalMats.delete(name); }
    const cel = celMats.get(name);
    if (cel) { cel.dispose(); celMats.delete(name); }
    if (renderMode === "realistic") {
      if (subCache[name] && physicalFor(name).userData.pfAnisotropic) ensureBoxUVs(subCache[name]);
      rebaseSubMaterial(name, physicalFor(name));
    } else if (renderMode === "cel") {
      rebaseSubMaterial(name, celFor(name));
    } else {
      rebaseSubMaterial(name, cad);
    }
  }
  function visibilityChanged() {
    matchGeneration++;
    cutaway.setVisible(effectiveVisible());
    if (realisticRig) shadowMovedAt = performance.now();
    benchChanged();
    placeFloor();
  }
  // Shallow, key-by-key: effective displays hold only primitives.
  function sameDisplay(a, b) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
  }
  function setSubPartDisplay(name, patch) {
    if (!has(name) || !subMesh[name]) return null;
    const before = displayOverrides.get(name) ?? null;
    const clean = sanitizeDisplayPatch(patch);
    // Nothing survived sanitizing: not a change, so nothing is rebuilt and no
    // listener hears it (a host saving on onDisplayChange would checkpoint a
    // no-op). The mount-realistic tests pin this through material identity.
    if (!Object.keys(clean).length) return before ? { ...before } : null;
    const effectiveBefore = effectiveDisplayOf(name);
    const next = mergeOverride(before, clean);
    if (next) displayOverrides.set(name, next); else displayOverrides.delete(name);
    // An appearance key that lands on the value already drawn (the same
    // material picked twice) rebuilds nothing.
    const appearanceMoved = APPEARANCE_OVERRIDE_KEYS.some((k) => k in clean) && !sameDisplay(effectiveBefore, effectiveDisplayOf(name));
    const viewingMoved = VIEWING_KEYS.some((k) => k in clean);
    if (appearanceMoved) rematerialize(name); else if (viewingMoved) applySubOpacity(name);
    if (viewingMoved) visibilityChanged();
    requestRender();
    publishDisplay({ name, override: next ? { ...next } : null });
    return next ? { ...next } : null;
  }
  function getSubPartDisplayState(name) {
    if (!has(name) || !subMesh[name]) return null;
    const override = displayOverrides.get(name) ?? null;
    return {
      authored: part.parts[name].display ?? null,
      override: override ? { ...override } : null,
      effective: effectiveDisplayOf(name),
      hidden: isHidden(name),
      opacity: userOpacityOf(name) ?? 1,
    };
  }
  const getDisplayOverrides = () => Object.fromEntries([...displayOverrides].map(([n, o]) => [n, { ...o }]));
  // Clear the viewing keys, the appearance keys, or both — for one sub-part or all.
  function clearSubPartDisplay({ viewing = false, appearance = false, name = null } = {}) {
    const targets = name ? (has(name) && displayOverrides.has(name) ? [name] : []) : [...displayOverrides.keys()];
    if (!targets.length) return;
    for (const n of targets) {
      const o = displayOverrides.get(n);
      const patch = {};
      if (viewing) for (const k of VIEWING_KEYS) if (k in o) patch[k] = null;
      if (appearance) for (const k of APPEARANCE_OVERRIDE_KEYS) if (k in o) patch[k] = null;
      const next = mergeOverride(o, patch);
      if (next) displayOverrides.set(n, next); else displayOverrides.delete(n);
      if (appearance) rematerialize(n); else applySubOpacity(n);
    }
    visibilityChanged();
    requestRender();
    publishDisplay(null);
  }
  function onDisplayChange(cb) { displayListeners.add(cb); return () => displayListeners.delete(cb); }

  // The cutaway plane lives in world space, so its initial/reset bounds must
  // include the pivot rotation and the per-view recentering transform —
  // mesh.matrixWorld carries both. Union each visible mesh's own
  // geometry.boundingBox rather than `Box3.expandByObject`, which recurses into
  // children: the two stencil-pass meshes share `mesh.geometry` so that
  // recursion is harmless for them, but the cut-face outline child carries its
  // own independent geometry that only re-slices while the cutaway is enabled
  // and visible — while hidden it can keep segments from an older, larger part
  // and inflate these bounds. A subpart's initial placeholder BufferGeometry
  // has no boundingBox computed (only buildGeometry computes one), so skip it.
  // --- display objects (addDisplayObject) ------------------------------------
  // Meshes drawn beside the sub-parts that are not sub-parts (a declared line's
  // tube): parented in partsGroup, so the pivot, the per-view recentring and the
  // cutaway apply to them; their visible meshes count in the bounds and the
  // vertex fit below (framing, captures, cutaway, near/far); and `onLook(mode)`
  // runs on every look change (live or a capture's borrow) so the object can
  // swap its own materials. Never pickable: the picker reads sub-part meshes.
  const displayObjects = new Map(); // object -> { onLook }
  function lookDisplayObjects() {
    for (const { onLook } of displayObjects.values()) {
      try { onLook?.(renderMode); } catch (e) { console.warn("partforge: display object look failed", e); }
    }
  }
  function addDisplayObject(object, { onLook } = {}) {
    if (disposed || !object) return () => {};
    partsGroup.add(object);
    displayObjects.set(object, { onLook });
    try { onLook?.(renderMode); } catch (e) { console.warn("partforge: display object look failed", e); }
    requestRender();
    return () => {
      if (!displayObjects.delete(object)) return;
      object.removeFromParent();
      requestRender();
    };
  }
  // The visible meshes getVisibleWorldBounds and visibleWorldPositions read: the
  // sub-parts', then every display object's (a hidden ancestor hides its meshes).
  function visibleDisplayMeshes() {
    const out = [];
    for (const object of displayObjects.keys()) {
      object.traverseVisible((o) => { if (o.isMesh && o.geometry?.attributes?.position) out.push(o); });
    }
    return out;
  }

  const _worldBounds = new THREE.Box3();
  const _meshBounds = new THREE.Box3();
  function getVisibleWorldBounds() {
    _worldBounds.makeEmpty();
    for (const mesh of [...Object.values(subMesh), ...visibleDisplayMeshes()]) {
      if (!mesh.visible || !mesh.geometry?.boundingBox) continue;
      mesh.updateWorldMatrix(true, false);
      _meshBounds.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      _worldBounds.union(_meshBounds);
    }
    return _worldBounds;
  }

  // Every vertex of the visible sub-part meshes in WORLD space, flat xyz — what
  // the canonical captures fit their framing to (getVisibleWorldBounds' meshes).
  const _worldVertex = new THREE.Vector3();
  function visibleWorldPositions() {
    const meshes = [...Object.values(subMesh).filter((m) => m.visible && m.geometry?.attributes?.position), ...visibleDisplayMeshes()];
    const out = new Float32Array(meshes.reduce((n, m) => n + m.geometry.attributes.position.count * 3, 0));
    let o = 0;
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++, o += 3) {
        _worldVertex.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        out[o] = _worldVertex.x; out[o + 1] = _worldVertex.y; out[o + 2] = _worldVertex.z;
      }
    }
    return out;
  }

  // --- depth range ------------------------------------------------------------
  // The sphere the near/far planes are sized against: everything a render will
  // actually draw, as `{ center, radius }`. `withGrid` is a parameter rather
  // than a read of `grid.visible` because the offscreen captures hide the grid
  // for the duration of their render and ask for their bounds either side of
  // that — and the grid is the bigger half of the answer for a small part
  // (300 mm across a 12 mm spacer), so getting it wrong is not a rounding
  // error. Null when there is nothing to draw.
  const _depthBounds = new THREE.Box3();
  const _depthCenter = new THREE.Vector3();
  const _depthSize = new THREE.Vector3();
  const _gridCorner = new THREE.Vector3();
  const _groundBounds = new THREE.Box3();
  function sceneDepthBounds({ withGrid } = {}) {
    // getVisibleWorldBounds returns a SHARED Box3 that the cutaway also reads,
    // so copy before touching it.
    _depthBounds.copy(getVisibleWorldBounds());
    if (withGrid) {
      const half = gridHalf();
      _depthBounds.expandByPoint(_gridCorner.set(-half, floorY, -half));
      _depthBounds.expandByPoint(_gridCorner.set(half, floorY, half));
    }
    // The realistic ground disc is several part radii across, so it is the
    // bigger half of the answer the way the grid is in CAD: without it the far
    // plane cuts the disc's back edge off.
    if (realisticRig) _depthBounds.union(_groundBounds.setFromObject(realisticRig.ground));
    // The CAD contact shadow reaches past the part by its blur margin.
    if (liveShadow) _depthBounds.union(_groundBounds.setFromObject(liveShadow));
    if (_depthBounds.isEmpty()) return null;
    return {
      center: _depthBounds.getCenter(_depthCenter).toArray(),
      radius: _depthBounds.getSize(_depthSize).length() / 2,
    };
  }

  // Re-size the live camera's depth range to the scene, once per frame. Cheap
  // by construction — the bounds are a union of already-computed per-mesh
  // boxes, and depthRangeFor quantizes, so the projection matrix is rebuilt
  // only when the answer actually moves a step. Only the ACTIVE camera is
  // written: the two projections take different near planes (an orthographic
  // one may legitimately be negative, which would be a broken perspective
  // matrix), and setProjection re-runs this on the camera it swaps in.
  function updateDepthRange() {
    const range = liveDepthRange();
    if (!range) return; // nothing shown — leave the planes where they are
    const { near, far } = range;
    if (activeCamera.near === near && activeCamera.far === far) return;
    activeCamera.near = near;
    activeCamera.far = far;
    activeCamera.updateProjectionMatrix();
  }

  // The planes the live camera should have now, or null with nothing shown.
  function liveDepthRange() {
    const bounds = sceneDepthBounds({ withGrid: grid.visible });
    return bounds && depthRangeFor({
      // _depthCenter is the vector sceneDepthBounds just wrote its centre into.
      distance: activeCamera.position.distanceTo(_depthCenter),
      radius: bounds.radius,
      projection: projectionMode,
    });
  }

  const cutaway = createCutaway({
    renderer,
    scene,
    camera: activeCamera, // kept current across a projection swap via cutaway.setCamera
    orbitControls: controls,
    domElement: renderer.domElement,
    getBounds: getVisibleWorldBounds,
    edgeColor: THEME.dark.line,
    requestRender: () => requestRender(),
  });
  for (const name of names) {
    cutaway.setSubpart(name, subMesh[name], subLines[name]);
  }

  // --- realistic mode ---------------------------------------------------------
  // "cad" is the drafting view (flat lights, grid, feature lines); "realistic"
  // swaps every sub-part onto a physical material lit by an environment rig,
  // with a ground and contact shadow brought to the part — which never moves.
  //
  // Materials change through ONE seam, rebaseSubMaterial: baseMats is what the
  // fade clones and the cutaway's clipped clones are derived from, so the swap
  // re-points that and lets both re-derive, rather than writing mesh.material
  // (which the cutaway and the fades own) directly.
  //
  // Everything a load can fail at (the rig, the physical materials, the shader
  // compile) happens BEFORE the live scene is touched, and the swap itself is
  // one synchronous block that rolls back to CAD if it throws — so a failure at
  // any point leaves a whole CAD (or the previous realistic) view, never a
  // half-swapped one. Rigs are cached for the viewer's life and freed only in
  // dispose(): scene.environment/background may still point into one.
  let environmentId = resolveEnvironmentId(part.meta?.environment).id;
  let modeToken = 0;                 // bumped by every request; a stale completion does nothing
  let realisticPending = false;      // a realistic request is in flight (setEnvironment joins it)
  let celPending = false;            // a cel request is compiling its programs (getViewerState reports it as the mode headed for)
  let environmentChosen = false;     // set by setEnvironment and setLook; false while seeded from meta/default
  let litChosen = false;             // environmentChosen as it was when the lit scene landed

  // Feature lines are CAD-only: applySubOpacity reads the render mode
  // directly, so this just re-applies it to every sub-part after a mode
  // change (enterRealistic/enterCad both call it once they've set renderMode).
  function refreshFeatureLines() { for (const n of names) applySubOpacity(n); }

  const physicalMats = new Map();    // name -> MeshPhysicalMaterial (environment-independent, cached)
  const celMats = new Map();         // name -> the cel band ShaderMaterial (cached like physicalMats)
  let celInk = null;                 // the ink pass, built on the first entry into cel
  let celGround = null;              // the VSM ground shadow (light, target, plane), built on the first entry into cel
  let celMapSize = null;             // the ground's current shadow-map size (setMapSize reallocates, so it changes only on a switch)
  let celShadowWas = null;           // renderer.shadowMap's { enabled, type } from before cel turned it on
  // Cel's backdrop and the ink pass's dot on it, for the theme in effect (the
  // field follows the light / dark theme; the ink colour does not).
  const celFieldNow = () => { const f = celField(currentTheme); return { color: new THREE.Color(f.color), dot: new THREE.Color(f.dot) }; };
  const rigCache = new Map();        // environment id -> Promise<Rig>
  const loadedRigs = new Map();      // environment id -> Rig, once its load has landed (synchronous captures)
  const shownRigIds = new Set();     // environment ids that have been the live look: kept until dispose
  const borrowedRigRefs = new Map();  // environment id -> count of in-flight captures (thumbnails, renderViews) borrowing it
  const textureCache = new Map();    // asset file name -> Texture
  const textureLoader = new THREE.TextureLoader();
  let pmrem = null;
  let printFrames = {};              // name -> mat4 array: layer lines' display → export map
  let sheetFrames = {};              // name -> { frame, t, plies }: a burning sheet's canonical frame (sheet-look.js)
  let frameSource = null;            // () => { print, sheet }; mount's lazy provider (setFrameSource)
  let framesStale = false;           // the source has frames the materials have not seen
  const IDENTITY_MAT4 = new THREE.Matrix4().toArray();
  const modeListeners = new Set();
  const envListeners = new Set();
  const SHADOW_LOWRES_MS = 100;      // at most one low-res shadow per this, while a part moves
  const SHADOW_SETTLE_MS = 200;      // …and one full-res render this long after the last move
  let shadowLowResAt = -Infinity;
  const isCoarsePointer = () => {
    try { return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches; } catch { return false; }
  };

  // Anisotropic filtering: the ground disc and the wood grain are seen at grazing
  // angles, where plain trilinear mip selection blurs them into smeared blocks.
  //
  // TextureLoader.load returns at once and fills `image` later, so a rig (or a
  // physical material) is "ready" long before its maps are: a capture taken
  // straight away draws the floor and the wood untextured. Each load therefore
  // records a settle promise (resolved on load AND on error — a missing map is
  // drawn without it), and whenTexturesSettled() waits for them. The one place a
  // missing map is an error is a scene's floor under setLook (missingFloorFiles).
  const pendingTextures = new Set();
  const textureStates = new Map();   // asset file name -> "loading" | "loaded" | "failed"
  function requestTexture(file, onImage) {
    let settle;
    const settled = new Promise((resolve) => { settle = resolve; });
    pendingTextures.add(settled);
    settled.then(() => pendingTextures.delete(settled));
    textureStates.set(file, "loading");
    const done = (state) => { textureStates.set(file, state); settle(); };
    return textureLoader.load(assetUrl(file), (t) => { onImage?.(t); done("loaded"); requestRender(); }, undefined, () => done("failed"));
  }
  const loadTexture = (file) => {
    let t = textureCache.get(file);
    if (!t) {
      t = requestTexture(file);
      t.anisotropy = Math.min(8, renderer.capabilities?.getMaxAnisotropy?.() ?? 1);
      textureCache.set(file, t);
    }
    return t;
  };
  // The floor images of a scene that were asked for and have no picture yet.
  const missingFloorFiles = (id) => {
    const { texture, roughnessTexture, normalTexture } = ENVIRONMENTS[id].ground;
    return [texture, roughnessTexture, normalTexture].filter((file) => textureStates.has(file) && textureStates.get(file) !== "loaded");
  };
  // Ask again for the ones that failed. The picture goes into the Texture already
  // cached, so whatever holds it (a rig a capture is borrowing, a material that
  // shares the file) gets it too.
  function retryFloor(id) {
    for (const file of missingFloorFiles(id)) {
      if (textureStates.get(file) !== "failed") continue;
      const t = textureCache.get(file);
      requestTexture(file, (fresh) => { t.image = fresh.image; t.needsUpdate = true; });
    }
  }
  // Every texture requested so far has loaded or failed. Loops, because waiting
  // can overlap more requests (a material built by a later compile). Bounded:
  // an image request that never answers must not hang a mode switch or a
  // capture forever — past the cap it draws with whatever has arrived.
  const TEXTURE_SETTLE_CAP_MS = 15000;
  async function whenTexturesSettled() {
    const deadline = Date.now() + TEXTURE_SETTLE_CAP_MS;
    while (pendingTextures.size) {
      const left = deadline - Date.now();
      if (left <= 0) return;
      let timer;
      await Promise.race([
        Promise.all([...pendingTextures]),
        new Promise((resolve) => { timer = setTimeout(resolve, left); }),
      ]);
      clearTimeout(timer);
    }
  }
  const loadHdr = (url) => new UltraHDRLoader().setDataType(THREE.HalfFloatType).loadAsync(url);
  function rigFor(id) {
    if (!rigCache.has(id)) {
      pmrem ??= new THREE.PMREMGenerator(renderer);
      const p = loadEnvironmentRig(renderer, id, { loadHdr, loadTexture, pmrem });
      // A failure is retryable, not memoized — but only drop THIS attempt.
      p.then((rig) => { if (rigCache.get(id) === p) loadedRigs.set(id, rig); },
        () => { if (rigCache.get(id) === p) rigCache.delete(id); });
      rigCache.set(id, p);
    }
    return rigCache.get(id);
  }

  // A rig loaded only to draw a capture (a thumbnail, or renderViews from CAD) is freed straight away: each holds
  // its equirect (~16 MB of half-float) and a PMREM, and four of them resident
  // on a phone is not acceptable. One a switch is loading stays, and so does one
  // that has been on screen, so going back to it downloads nothing — and only
  // those: the default environment, never shown, is freed like any other.
  // rig.dispose() also disposes the ground textures loadTexture cached — safe:
  // each environment.js ground.texture/roughnessTexture/normalTexture is a
  // distinct file (environments.js), so no two rigs ever share a Texture
  // object, and Texture.dispose() only frees the GPU handle (via the
  // renderer's 'dispose' listener) — it leaves texture.image and every field
  // three's uploader reads untouched. loadTexture keeps returning that same
  // (still-intact) Texture object out of textureCache, so a later rigFor for
  // this id just re-uploads it on the next render, exactly like a first load.
  //
  // Concurrent captures of the same environment share one in-flight rig
  // promise (rigFor's own cache), and a rig's envMap is a PMREM render-target
  // texture that CANNOT re-upload once disposed — so releasing while a
  // sibling call is still capturing with it would leave that capture's
  // reflections black. EVERY async capture that awaits a rig must therefore
  // borrow it through borrowRig and give it back through releaseRig in a
  // `finally` (renderStyleThumbnail and renderViews both do). `p` is the
  // exact promise borrowRig took from rigFor: `borrowedRigRefs` counts
  // in-flight users of `id` (bumped synchronously in borrowRig, BEFORE any
  // await, so an overlapping borrower is always already counted; decremented
  // here), and this only deletes/
  // disposes once that count reaches 0 AND `rigCache.get(id) === p` — the
  // second check is what stops a call from freeing a *different* rig a later
  // load (or the live environment) has since put in the cache for the same id.
  function borrowRig(id) {
    const p = rigFor(id);
    borrowedRigRefs.set(id, (borrowedRigRefs.get(id) ?? 0) + 1);
    return p;
  }
  function releaseRig(id, p) {
    const refs = (borrowedRigRefs.get(id) ?? 0) - 1;
    if (refs > 0) { borrowedRigRefs.set(id, refs); return; }
    borrowedRigRefs.delete(id);
    // Keep only a rig that has been (or is about to be) on screen. In CAD the
    // current environment's id alone is no reason: a realistic switch loads it
    // when asked.
    if (shownRigIds.has(id) || (realisticPending && id === environmentId)) return;
    if (rigCache.get(id) !== p) return;
    rigCache.delete(id);
    loadedRigs.delete(id);
    p.then((r) => r.dispose(), () => {});
  }

  // three's Material.copy carries neither onBeforeCompile nor
  // customProgramCacheKey, and it JSON-copies userData. For a patterned
  // physical material (patterns.js) that means every clone the cutaway or a
  // fade makes silently drops the pattern — and serializes the pattern texture's
  // image through a canvas to do it. So a patterned material's clone shares the
  // hooks and the uniforms object (one print frame drives them all) instead.
  function cloneKeepsPattern(m) {
    if (!Object.hasOwn(m, "onBeforeCompile")) return m;
    m.clone = function clone() {
      const uniforms = this.userData.patternUniforms;
      delete this.userData.patternUniforms;
      let c;
      try { c = THREE.MeshPhysicalMaterial.prototype.clone.call(this); } finally {
        if (uniforms) this.userData.patternUniforms = uniforms;
      }
      if (uniforms) c.userData.patternUniforms = uniforms;
      c.onBeforeCompile = this.onBeforeCompile;
      c.customProgramCacheKey = this.customProgramCacheKey;
      c.clone = clone;
      return c;
    };
    return m;
  }
  function physicalFor(name) {
    let m = physicalMats.get(name);
    if (!m) {
      const sp = part.parts[name];
      // `burn` is decided per sub-part material (sheet-look.js burnsFor): only a laser sheet in
      // a wood compiles the burn pass, so every other program is exactly what it was.
      // realisticDisplay: a sheet part with no material draws as its stock (sheet-look.js).
      // Both read sp.display, so hand them a sub-part whose display is the EFFECTIVE one
      // (authored + the user's appearance override).
      const eff = { ...sp, display: effectiveDisplayOf(name) };
      m = cloneKeepsPattern(buildPhysicalMaterial(realisticDisplay(eff), { printFrame: printFrames[name], burn: burnsFor(eff), loadTexture }));
      physicalMats.set(name, m);
      syncGrain(name);
    }
    return m;
  }
  // The cel band material, toned from the EFFECTIVE display's colour like the
  // CAD one (celBase), so an appearance override reaches cel too.
  function celFor(name) {
    let m = celMats.get(name);
    if (!m) {
      m = buildCelMaterial(effectiveDisplayOf(name));
      celMats.set(name, m);
    }
    return m;
  }
  // Wood grain runs along the sub-part's longest axis (patterns.js). The
  // uniforms are shared with every clone, so setting them once reaches the
  // cutaway's and the fades' copies too. Called when the material is built and
  // whenever new geometry lands (a regen can change which axis is longest).
  function syncGrain(name) {
    const m = physicalMats.get(name);
    const geo = subCache[name];
    if (m && geo) setGrainAxis(m, grainAxisFor(geo.boundingBox));
    if (m) applySheetFrame(m, sheetFrames[name], name);
  }

  function publishMode(extra = {}) {
    const evt = { mode: renderMode, busy: false, error: null, ...extra };
    for (const cb of [...modeListeners]) {
      try { cb(evt); } catch (e) { console.warn("partforge: render-mode listener failed", e); }
    }
  }

  // Point one sub-part at a new source material. The fade clones were cloned
  // from the old one, so they go (applySubOpacity re-clones on demand); the
  // cutaway re-derives its clipped clone and reassigns mesh.material for its
  // current state; then any live fade is re-asserted on top.
  function rebaseSubMaterial(name, mat) {
    for (const map of [fadeMats, fadeLineMats]) {
      const clone = map.get(name);
      if (!clone) continue;
      fadeUnregisters.get(clone)?.();
      fadeUnregisters.delete(clone);
      clone.dispose();
      map.delete(name);
    }
    baseMats[name] = mat;
    cutaway.refreshSubpartMaterial(name, mat);
    applySubOpacity(name);
  }
  function setSubMaterials(matFor) {
    for (const n of names) {
      const m = matFor(n);
      if (baseMats[n] !== m) rebaseSubMaterial(n, m);
      else applySubOpacity(n); // same material, but the lines follow the mode
    }
  }

  // Ghosts (a static display opacity below 1) cast no shadow — a USER fade
  // (see-through) counts as a ghost too.
  const castersNow = () => names
    .filter((n) => subMesh[n].visible && (effectiveDisplayOf(n).opacity ?? 1) >= 1 && userOpacityOf(n) === undefined)
    .map((n) => subMesh[n]);
  // `force` renders even while parked: a capture is offscreen work a parked
  // viewer still does, and it must not bake a stale (or absent) shadow.
  // The cutaway's plane clips the shadow's casters too, so the half it cut
  // away casts no shadow (cutaway.onChange below re-renders it as it moves).
  const _shadowClipPlane = new THREE.Plane();
  function renderShadow(opts, { force = false } = {}) {
    if (!realisticRig || (!active && !force)) return;
    try {
      growHeldShadow();
      const plane = cutaway.getPlane?.(_shadowClipPlane) ?? null;
      realisticRig.shadow.render(scene, castersNow(), { ...opts, clippingPlanes: plane ? [plane] : null });
      requestRender();
    } catch (e) {
      console.warn("partforge: contact shadow failed", e);
    }
  }
  // The ground comes to the part: it sits at the bottom of what is visible and
  // is sized from it. Only on showAssembly (and on entering the mode) — an
  // animated pose change moves the shadow, never the floor.
  //
  // An animation that REBUILDS geometry re-shows the assembly on every
  // delivery, though, and re-deriving the floor from each frame's bounds slides
  // it under the part as the bounds shift (feedback #138: a lid swinging open
  // dragged the floor back with it). So while the animation driver holds the
  // ground, a placement reuses the last one and may only LOWER it — never slide
  // it sideways or resize it, and never lift it into the part. The hold is
  // viewer-wide rather than per rig, so an environment switch mid-playback
  // lands its floor in the same place.
  //
  // Posing holds it too (mount's "pose" hold): the floor belongs to the part's
  // base, not its pose, so a joint dragged sideways must not slide the floor's
  // texture under the part. Each holder names itself (`reason`), so the
  // animation driver releasing its hold on a user edit never releases mount's,
  // and the ground is held while ANY reason holds it.
  //
  // An unheld placement with no rig (CAD) forgets the last ground: it described
  // geometry that has since changed, and a later hold must not bring it back.
  // What the floor would be now goes in `groundInWaiting` instead, by the same
  // rule: a tab's scene can land while its animation already plays, and must put
  // the floor where it would be had the scene been there all along. Only setLook's
  // landing uses it (switchMode), so a capture borrowing a look never does.
  const groundHolds = new Set();
  let lastGround = null;
  let groundInWaiting = null;
  // The next placement derives the floor afresh, held or not: the records describe
  // something other than the view now wanted.
  function forgetGround() { lastGround = groundInWaiting = null; }
  // Returns whether the ground is still held, by any reason, after the call.
  function holdGround(on, reason = "animation") {
    if (on) groundHolds.add(reason); else groundHolds.delete(reason);
    return groundHolds.size > 0;
  }
  // Whether `reason` holds the ground — or, with no reason, whether anything does.
  const isGroundHeld = (reason) => (reason === undefined ? groundHolds.size > 0 : groundHolds.has(reason));
  // The floor for bounds `b` under the hold rule above: a held floor is the
  // last one, only ever lowered; an unheld one is derived afresh. Realistic and
  // cel both place by it and both store the result in `lastGround`, so a mode
  // switch mid-hold lands its floor where the other mode's was.
  function floorFromBounds(b, last = lastGround) {
    if (groundHolds.size > 0 && last) return { ...last, y: Math.min(last.y, b.min.y) };
    const center = b.getCenter(new THREE.Vector3());
    const size = b.getSize(new THREE.Vector3());
    return { y: b.min.y, centerX: center.x, centerZ: center.z, radius: size.length() / 2, footprintMm: Math.max(size.x, size.z) };
  }
  function placeGround({ force = false } = {}) {
    const groundHeld = groundHolds.size > 0;
    const b = getVisibleWorldBounds(); // shared Box3: read it out before anything else runs
    if (!realisticRig) {
      if (!groundHeld) forgetGround();
      if (!b.isEmpty()) groundInWaiting = floorFromBounds(b, groundInWaiting);
      return;
    }
    if (b.isEmpty()) return;
    lastGround = floorFromBounds(b);
    realisticRig.setGround(lastGround);
    shadowMovedAt = null; // this render is the full-resolution one
    renderShadow(undefined, { force });
  }
  // A held floor stays put, but the pose it holds under can reach past the
  // shadow plane sized from the base (3 × its radius across): an arm stretched
  // out lost its shadow's far end. So while held, the shadow plane — never the
  // floor, its centre or its texture — grows to cover the posed bounds as seen
  // from the floor's centre, with a margin for the blur. Grow-only for the
  // hold; a re-derived placement starts from the base's size again.
  function growHeldShadow() {
    if (!lastGround || groundHolds.size === 0) return;
    const b = getVisibleWorldBounds();
    if (b.isEmpty()) return;
    const { centerX: cx, centerZ: cz } = lastGround;
    const reach = Math.max(Math.abs(b.min.x - cx), Math.abs(b.max.x - cx), Math.abs(b.min.z - cz), Math.abs(b.max.z - cz));
    const need = (reach * 1.1) / 1.5; // half the plane (1.5 × radius) covers the reach, plus 10%
    if (need <= (lastGround.shadowRadius ?? lastGround.radius)) return;
    lastGround = { ...lastGround, shadowRadius: need };
    realisticRig.setGround(lastGround);
  }
  // Called once per rendered frame: low-res while a part is moving, one full
  // render once it has settled, nothing while it is still.
  function updateMovingShadow() {
    if (!realisticRig || shadowMovedAt == null) return;
    const t = performance.now();
    if (t - shadowMovedAt >= SHADOW_SETTLE_MS) {
      shadowMovedAt = null;
      renderShadow();
    } else if (t - shadowLowResAt >= SHADOW_LOWRES_MS) {
      shadowLowResAt = t;
      renderShadow({ lowRes: true });
    }
  }
  // Cel's ground follows the same floor rules. The plane is fitted to the
  // visible bounds with their bottom dropped to the HELD floor, so an animation
  // that lifts the part off its base never lifts the plane into it. The shadow
  // itself is a live shadow map, re-rendered whenever a caster moves, so there is no
  // growHeldShadow twin: whatever the pose reaches, the map sees. Called after
  // placeGround (which, in cel, forgets an unheld record) so the cel floor is
  // the one `lastGround` keeps. A borrowed capture (`live: false`) fits the
  // plane at the held floor but never writes the record: the ground only moves
  // on showAssembly, never because a capture happened, and a pose since then
  // would hand the next hold a floor derived from the capture's bounds.
  const _celFloorBox = new THREE.Box3();
  function placeCelGround({ live = true } = {}) {
    if (renderMode !== "cel" || !celGround) return;
    const b = getVisibleWorldBounds();
    if (b.isEmpty()) return;
    const floor = floorFromBounds(b);
    if (live) lastGround = floor;
    _celFloorBox.copy(b);
    _celFloorBox.min.y = floor.y;
    celGround.fit(_celFloorBox);
  }
  // One floor placer for both grounded modes. Realistic's rig and cel's plane
  // each place by floorFromBounds, and each returns at once in the other mode
  // (placeGround, in cel, also forgets an unheld record, which placeCelGround
  // then re-derives), so every re-place goes through here and neither ground
  // can be left behind by a call site that knew about only one.
  function placeFloor(opts = {}) {
    placeGround(opts);
    placeCelGround(opts);
  }
  // Once per cel frame, before the scene render: casters, the key and ground
  // lights' aim, and the map size. On the CANVAS the key is world-fixed (the
  // band shaders' shared uniform is re-aimed from this frame's camera, and the
  // ground light sits still at the key's world azimuth), so a face keeps its
  // tone through an orbit; a CAPTURE (a target bound) lights camera-relative —
  // the key up-left of the viewer, the ground light following it, its world
  // elevation clamped by aim — so every canonical view is lit the same way, as
  // CAD's capture lights do. Like the realistic contact shadow, the map runs
  // small while a pose moves and full once it has settled (an orbit does not
  // re-render it at all) — a 2048² VSM blur every frame of
  // a drag is what a phone cannot keep up with. A mountPreview viewer (a
  // turntable or an animation, always moving) and a coarse pointer stay small.
  // A small frame asks for the frames that follow it, so the settled full-size
  // frame lands without further input.
  // Decided once: the mount options and the pointer kind do not change in a session.
  const celFullMap = frameSwept || framePoses?.length || isCoarsePointer() ? CEL.ground.mapSizeSmall : CEL.ground.mapSize;
  const celFullMapSize = () => celFullMap;
  const _celGroundLight = celGroundLightWorld();
  const _celClipPlane = new THREE.Plane();
  function prepareCelGround(cam) {
    // Casters are the ink prepass's members: exactly the sub-parts drawn
    // opaque (subPartVisibility's `inked`), so an authored ghost, a user
    // see-through, a pose-drag ghost and an animation fade all cast none.
    celGround.setCasters(names
      .filter((n) => subMesh[n]?.visible && subMesh[n].layers.isEnabled(CEL_LAYER))
      .map((n) => subMesh[n]));
    // renderer.render updates matrixWorld only later in the frame; aim off
    // this frame's camera, not the last one.
    cam.updateMatrixWorld();
    const onCanvas = renderer.getRenderTarget() === null;
    if (onCanvas) {
      aimCelLight(cam);
      celGround.aimWorld(_celGroundLight);
    } else {
      restCelLight();
      celGround.aim(cam, { azimuthDeg: CEL.light.azimuthDeg, elevationDeg: CEL.ground.elevationDeg });
    }
    const full = celFullMapSize();
    // Only the live canvas runs the moving schedule: a capture (a target bound)
    // takes the full map, so its shadow never depends on how recently the user
    // orbited.
    const moving = onCanvas && celMovedAt != null && performance.now() - celMovedAt < SHADOW_SETTLE_MS;
    const want = moving ? CEL.ground.mapSizeSmall : full;
    if (want !== celMapSize) { celGround.setMapSize(want); celMapSize = want; }
    if (want !== full) requestRender(SHADOW_SETTLE_MS);
    // three re-renders the map only when told (autoUpdate is off in cel): on a
    // change to what it is rendered from, and on every capture, whose
    // camera-relative light leaves the live map to be re-rendered after it.
    // The cutaway's plane clips the casters, so it is part of that.
    const clipPlane = cutaway.getPlane?.(_celClipPlane) ?? null;
    if (celGround.shadowChanged({ capture: !onCanvas, clipPlane })) renderer.shadowMap.needsUpdate = true;
  }
  // Out of cel: the ground leaves the scene, the casters stop casting, and the
  // renderer's shadow map goes back to how cel found it.
  function leaveCelGround() {
    if (!celGround) return;
    scene.remove(celGround.light, celGround.light.target, celGround.plane);
    celGround.setCasters([]);
    celGround.invalidate();
    if (celShadowWas) {
      renderer.shadowMap.enabled = celShadowWas.enabled;
      renderer.shadowMap.type = celShadowWas.type;
      renderer.shadowMap.autoUpdate = celShadowWas.autoUpdate;
      celShadowWas = null;
    }
  }
  // A cutaway turned on or off, or its plane moved, changes what casts the
  // contact shadow: low-res while the plane is dragged, full once it settles —
  // the same schedule as a moving sub-part.
  cutaway.onChange?.(() => { if (realisticRig) shadowMovedAt = performance.now(); });

  // --- the CAD contact shadow (the `contactShadow` option) -------------------
  // The product shot's shadow (renderStyles' thumbnail style), on the live
  // scene: the same CPU mask the captures cast, as a black alpha-mapped plane a
  // hair under the part. CAD mode only — realistic brings its own ground and
  // shadow. Computed ONCE per assembly — on showAssembly, from the pose on
  // screen then (a preview's meshes as the file stores them — the rest pose,
  // before its player applies a first pose) — and again on entering CAD. Never
  // for animation frames: the mask is a CPU rasterization plus a new texture,
  // and rebuilding it a few times a second while a preview played stalled the
  // host page's main thread (a landing page's typing slowed ~25×). So a moving
  // sub-part leaves its rest-pose shadow behind — accepted. A turntable needs no
  // rebuild: it moves the camera, never a caster or the ground.
  const LIVE_SHADOW = RENDER_STYLES.thumbnail.shadow;
  const castsLiveShadow = contactShadow || !!mat;
  let liveShadow = null;
  function disposeLiveShadow() {
    if (!liveShadow) return;
    scene.remove(liveShadow);
    liveShadow.geometry.dispose();
    liveShadow.material.alphaMap.dispose();
    liveShadow.material.dispose();
    liveShadow = null;
  }
  const _liveShadowV = new THREE.Vector3();
  const _benchCut = new THREE.Plane();
  // The mesh a cutaway leaves (three clips the plane's negative side), as a
  // triangle soup: the half it hides casts nothing. Triangles are cut at the
  // plane, since one face of a box can span the whole part.
  function clippedTriangles(P, indices, plane) {
    const n = indices ? indices.length : P.length / 3, out = [];
    const { x, y, z } = plane.normal;
    for (let i = 0; i + 2 < n; i += 3) {
      const tri = [0, 1, 2].map((k) => {
        const v = 3 * (indices ? indices[i + k] : i + k);
        return [P[v], P[v + 1], P[v + 2], x * P[v] + y * P[v + 1] + z * P[v + 2] + plane.constant];
      });
      const poly = [];
      tri.forEach((p, k) => {
        const q = tri[(k + 1) % 3];
        if (p[3] >= 0) poly.push(p);
        if ((p[3] >= 0) !== (q[3] >= 0)) {
          const t = p[3] / (p[3] - q[3]);
          poly.push([0, 1, 2].map((c) => p[c] + t * (q[c] - p[c])));
        }
      });
      for (let k = 1; k + 1 < poly.length; k++) for (const p of [poly[0], poly[k], poly[k + 1]]) out.push(p[0], p[1], p[2]);
    }
    return { positions: Float32Array.from(out), indices: null };
  }
  function rebuildLiveShadow() {
    disposeLiveShadow();
    if (!castsLiveShadow || renderMode !== "cad" || captureLook) return;
    try {
      const bounds = getVisibleWorldBounds();
      if (bounds.isEmpty()) return;
      const box = { min: bounds.min.toArray(), max: bounds.max.toArray() };
      if (mat) box.min[1] = Math.min(box.min[1], floorY); // on the mat, also while the part hangs above it
      const cut = mat ? cutaway.getPlane?.(_benchCut) ?? null : null;
      const meshes = castersNow().filter((m) => m.geometry?.attributes?.position).map((mesh) => {
        mesh.updateWorldMatrix(true, false);
        const pos = mesh.geometry.attributes.position;
        const positions = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) _liveShadowV.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).toArray(positions, i * 3);
        const indices = mesh.geometry.index?.array ?? null;
        return cut ? clippedTriangles(positions, indices, cut) : { positions, indices };
      });
      const mask = contactShadowMask(meshes, box, LIVE_SHADOW);
      if (!mask) return;
      liveShadow = buildContactShadowPlane(mask, LIVE_SHADOW);
      if (mat) { // on the mat, under the part, like the mat itself
        paintUnderPart(liveShadow.material);
        liveShadow.renderOrder = mat.object.renderOrder + 1;
      }
      scene.add(liveShadow);
      requestRender();
    } catch (e) {
      console.warn("partforge: contact shadow failed", e);
    }
  }
  cutaway.onChange?.(() => requestRender());

  // --- the workbench: the mat and shadow follow the part ----------------------
  // The mat hides what is under it, so it can never lag above the part: a frame
  // whose geometry reaches lower or wider moves it down, or up a size, before
  // drawing. It rises (and the shadow gets its final render) only once the part
  // has been still for BENCH_SETTLE_MS, so an animation that rebuilds geometry
  // does not slide the floor about. Between, the shadow is refreshed on a budget:
  // no sooner than LIVE_SHADOW_PACE.budget times what the last one cost, which keeps
  // a heavy part's CPU mask under a tenth of the main thread. That is an average: one that
  // cost over its hitchMs would stop a pose drag for frames each time, so while a
  // sub-part is shown deformed it waits until the part is still.
  const BENCH_SETTLE_MS = 200;
  let benchMovedAt = null;   // performance.now() of a change the bench has not settled on
  let benchStale = false;    // …that this frame has not looked at yet
  let benchMayRise = false;  // geometry or visibility changed, not only a pose
  let benchShadowAt = 0, benchShadowCost = 0;
  function benchChanged({ rise = true } = {}) {
    if (!mat) return;
    benchMovedAt = performance.now();
    benchStale = true;
    benchMayRise ||= rise;
  }
  cutaway.onChange?.(() => benchChanged({ rise: false })); // the plane decides what casts
  function benchFootprint(box) {
    return box.isEmpty() ? 0 : 2 * Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z));
  }
  function renderBenchShadow() {
    const t0 = performance.now();
    rebuildLiveShadow();
    benchShadowAt = performance.now();
    benchShadowCost = benchShadowAt - t0;
  }
  function moveBench({ rise }) {
    const box = getVisibleWorldBounds();
    if (box.isEmpty()) return;
    const eps = 1e-6 * (1 + Math.abs(floorY));
    if (box.min.y < floorY - eps || (rise && box.min.y > floorY + eps)) floorY = box.min.y;
    mat.fit(benchFootprint(box), { shrink: false });
    placeGrid();
    requestRender();
  }
  function settleBench() {
    benchMovedAt = null;
    benchStale = benchMayRise = false;
    if (renderMode !== "cad" || captureLook) return;
    moveBench({ rise: true });
    renderBenchShadow();
  }
  function followBench() {
    if (!mat || benchMovedAt == null || renderMode !== "cad") return;
    const now = performance.now();
    if (now - benchMovedAt >= BENCH_SETTLE_MS) {
      if (benchMayRise) { settleBench(); return; }
      benchMovedAt = null;
      renderBenchShadow();
      return;
    }
    if (!benchStale) return;
    benchStale = false;
    moveBench({ rise: false });
    if (deformedSubs.size > 0 && benchShadowCost > LIVE_SHADOW_PACE.hitchMs) return;
    if (now - benchShadowAt >= Math.max(LIVE_SHADOW_PACE.minMs, LIVE_SHADOW_PACE.budget * benchShadowCost)) renderBenchShadow();
  }

  // The lights and the drafting material for the CAD look being drawn: the
  // bench's in the light theme, the shared CAD style's everywhere else. The fade
  // and cutaway clones copy the tag with the material, so the walk finds them.
  function draftMaterials() {
    const out = new Set([material, ...Object.values(cadMats), ...fadeMats.values()]);
    scene.traverse((o) => { if (o.isMesh) for (const m of [o.material].flat()) if (m) out.add(m); });
    return out;
  }
  function applyDraftLook() {
    if (!bench) return;
    const look = benchLit(currentTheme) ? BENCH_LOOK : RENDER_STYLES.cad;
    const { hemisphere, key, fill } = look.lights;
    liveLights.hemisphere.color.set(hemisphere.sky);
    liveLights.hemisphere.groundColor.set(hemisphere.ground);
    liveLights.hemisphere.intensity = hemisphere.intensity;
    for (const rig of [liveLights, _capLights]) {
      if (!rig) continue;
      rig.key.intensity = key.intensity;
      rig.fill.intensity = fill.intensity;
    }
    for (const m of draftMaterials()) {
      if (!m.userData.pfDraft) continue;
      m.metalness = look.material.metalness;
      m.roughness = look.material.roughness;
    }
  }
  // An agent-facing capture (the canonical views, build sight) or a thumbnail
  // render: the shared CAD style, exactly as a viewer without the bench draws it.
  function withCaptureLook(fn) {
    if (!bench || captureLook) return fn();
    const shadow = liveShadow, shadowWas = shadow?.visible;
    const look = (on) => {
      captureLook = on;
      applyDraftLook();
      if (renderMode === "cad") scene.background = cadBackground(currentTheme);
    };
    try {
      look(true);
      if (shadow) shadow.visible = false;
      return fn();
    } finally {
      look(false);
      if (shadow) shadow.visible = shadowWas;
    }
  }

  const livePixelRatio = (mode) =>
    Math.min(devicePixelRatio, mode === "realistic" && isCoarsePointer() ? 1.5 : 2);
  function applyPixelRatio(mode) {
    const want = livePixelRatio(mode);
    if (renderer.getPixelRatio() === want) return;
    renderer.setPixelRatio(want);
    resize();
  }

  // The two synchronous halves of a mode change. `live: false` is for a
  // capture that borrows a look for one synchronous render (it leaves the
  // canvas's pixel ratio alone, and renders the shadow even while parked);
  // nothing here publishes — switchMode does. `reground: false` puts a rig
  // back exactly where it was (after a CAD capture borrowed the scene): the
  // ground only moves on showAssembly, never because a capture happened.
  function enterRealistic(rig, { live = true, reground = true } = {}) {
    try {
      syncFrames(); // before the swap: the first realistic frame has the export-pose layers and the sheets' burns
      renderMode = "realistic";
      leaveCelGround();
      syncLineLook(); // a fade clone made in cel would otherwise keep the ink colour
      // A regen can land between the proxy compile and here, while the mode
      // was still CAD, so setSubGeometry skipped the UVs. Idempotent.
      for (const n of names) if (subCache[n] && physicalFor(n).userData.pfAnisotropic) ensureBoxUVs(subCache[n]);
      setSubMaterials(physicalFor);
      cutaway.setTheme(currentTheme, hatchInkForMode()); // the hatch back in the theme's colour after cel
      if (realisticRig && realisticRig !== rig) scene.remove(realisticRig.ground, realisticRig.shadow.group, ...(realisticRig.lights ?? []));
      realisticRig = rig;
      scene.environment = rig.envMap;
      scene.background = rig.background;
      scene.backgroundBlurriness = rig.backgroundBlurriness;
      scene.backgroundIntensity = rig.backgroundIntensity ?? 1;
      scene.backgroundRotation.set(0, rig.rotationY ?? 0, 0);
      scene.environmentRotation.set(0, rig.rotationY ?? 0, 0);
      scene.add(rig.ground, rig.shadow.group, ...(rig.lights ?? []));
      disposeLiveShadow();
      for (const l of Object.values(liveLights)) l.visible = false;
      grid.visible = false;
      renderer.toneMapping = THREE.NeutralToneMapping;
      renderer.toneMappingExposure = rig.exposure;
      if (reground) placeGround({ force: !live });
      if (live) applyPixelRatio("realistic");
      lookDisplayObjects();
      // Hides the lines on every sub-part now that renderMode reads realistic.
      refreshFeatureLines();
      // A capture's borrowed look (live: false) is put back at once: the
      // thumbnails still describe the live one.
      if (live) {
        shownRigIds.add(rig.id);
        invalidateMaterialThumbnails();
      }
    } catch (e) {
      try { enterCad({ live }); } catch (rollback) { console.warn("partforge: rolling back to CAD failed", rollback); }
      throw e;
    }
  }
  // Every step is attempted even if an earlier one throws (the first error is
  // rethrown at the end): this is the rollback path too, and a half-restored
  // CAD view is exactly what it exists to prevent. Tone mapping goes first.
  function enterCad({ live = true } = {}) {
    let firstError = null;
    const attempt = (fn) => { try { fn(); } catch (e) { firstError ??= e; } };
    attempt(() => {
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.toneMappingExposure = 1;
    });
    renderMode = "cad";
    attempt(leaveCelGround);
    attempt(syncLineLook);
    attempt(() => {
      if (realisticRig) scene.remove(realisticRig.ground, realisticRig.shadow.group, ...(realisticRig.lights ?? []));
    });
    realisticRig = null;
    shadowMovedAt = null;
    attempt(() => {
      scene.environment = null;
      scene.background = cadBackground(currentTheme);
      scene.backgroundBlurriness = 0;
      scene.backgroundIntensity = 1;
      scene.backgroundRotation.set(0, 0, 0);
      scene.environmentRotation.set(0, 0, 0);
    });
    attempt(() => { for (const l of Object.values(liveLights)) l.visible = true; });
    attempt(() => { grid.visible = cadGrid && floorShown; });
    for (const n of names) attempt(() => { if (baseMats[n] !== cadMats[n]) rebaseSubMaterial(n, cadMats[n]); else applySubOpacity(n); });
    attempt(() => cutaway.setTheme(currentTheme, hatchInkForMode())); // the hatch and clipped lines back in the theme's colour
    attempt(lookDisplayObjects);
    if (live) attempt(() => applyPixelRatio("cad"));
    if (mat) attempt(settleBench);
    else if (contactShadow) attempt(rebuildLiveShadow);
    attempt(refreshFeatureLines);
    if (live) invalidateMaterialThumbnails();
    if (firstError) throw firstError;
  }
  // Cel is lit by its own band shader (CEL.light: world-fixed on the canvas,
  // camera-relative in a capture — prepareCelGround), so the scene's lights,
  // environment and tone mapping all stand aside; the backdrop
  // is the flat field the ink pass dots, never the theme's. It keeps CAD's
  // pixel ratio and draws the kernel's feature lines in ink, under the ink
  // pass's own outlines.
  function enterCel({ live = true } = {}) {
    try {
      renderMode = "cel";
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.toneMappingExposure = 1;
      if (realisticRig) scene.remove(realisticRig.ground, realisticRig.shadow.group, ...(realisticRig.lights ?? []));
      realisticRig = null;
      shadowMovedAt = null;
      scene.environment = null;
      scene.background = transparent ? null : celFieldNow().color;
      scene.backgroundBlurriness = 0;
      scene.backgroundIntensity = 1;
      scene.backgroundRotation.set(0, 0, 0);
      scene.environmentRotation.set(0, 0, 0);
      for (const l of Object.values(liveLights)) l.visible = false;
      grid.visible = false;
      syncLineLook();
      setSubMaterials(celFor);
      lookDisplayObjects();
      // The cutaway re-derives its clipped line clones and its hatch ink from
      // the look now in effect, so neither depends on the order above.
      cutaway.setTheme(currentTheme, hatchInkForMode());
      disposeLiveShadow();
      celInk = celInk ?? createCelInk();
      // The ground's light, target and plane stay on layer 0: the ink prepass
      // renders with a CEL_LAYER camera, which leaves the light out, so the
      // shadow map renders once a frame (in the scene pass), not twice.
      if (!celGround) {
        celGround = createCelGround({ mapSize: celFullMapSize() });
        celMapSize = celFullMapSize();
      }
      celShadowWas ??= { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type, autoUpdate: renderer.shadowMap.autoUpdate };
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.VSMShadowMap;
      renderer.shadowMap.autoUpdate = false; // prepareCelGround asks for each re-render
      celGround.invalidate();
      celGround.setLook(celField(currentTheme).shadow); // the theme may have changed while in another mode
      celGround.plane.material.needsUpdate = true;
      scene.add(celGround.light, celGround.light.target, celGround.plane);
      placeCelGround({ live });
      if (live) applyPixelRatio("cad");
      refreshFeatureLines();
      if (live) invalidateMaterialThumbnails();
    } catch (e) {
      try { enterCad({ live }); } catch (rollback) { console.warn("partforge: rolling back to CAD failed", rollback); }
      throw e;
    }
  }

  const isStale = (token) => disposed || token !== modeToken;

  // Compile every built sub-part's physical program against the rig before the
  // look is swapped in, so the swap does not stall on shader compilation.
  // Three keys a program on tone mapping and output colour space, and both
  // differ with a render target bound, so the canvas variant compiles under
  // the realistic tone mapping and a capture's variant with a render
  // target bound — each only for the synchronous compile() inside
  // compileAsync, so the view on screen is untouched while it waits.
  function compileRealistic(rig, { forCapture = false } = {}) {
    syncFrames();
    const proxy = new THREE.Scene();
    proxy.environment = rig.envMap;
    for (const n of names) {
      const m = physicalFor(n);
      const geo = subCache[n];
      if (!geo) continue; // not built yet: it compiles when it is first shown
      if (m.userData.pfAnisotropic) ensureBoxUVs(geo);
      proxy.add(new THREE.Mesh(geo, m));
    }
    const toneMappingBefore = renderer.toneMapping;
    // Any bound target gives the capture's key (NoToneMapping, linear output);
    // an 8-bit one is always renderable.
    const probe = forCapture ? new THREE.WebGLRenderTarget(1, 1) : null;
    if (probe) renderer.setRenderTarget(probe);
    else renderer.toneMapping = THREE.NeutralToneMapping;
    let compiling;
    try { compiling = renderer.compileAsync?.(proxy, activeCamera); } finally {
      renderer.toneMapping = toneMappingBefore;
      if (probe) renderer.setRenderTarget(null);
    }
    return Promise.resolve(compiling).finally(() => probe?.dispose());
  }
  // The cel programs compile before the swap too. Three keys a program on
  // whether shadow maps are on and a casting light is in view, and on the
  // object's receiveShadow, so the proxy that compiles the band materials and
  // the ground plane carries a casting light under VSM maps — the variant the
  // live frame draws — while a lightless twin compiles the ink quad and the
  // prepass override, which render with no light in view (the quad's own
  // scene; the prepass camera's layer excludes the light). No tone mapping and
  // no environment key them, so one pass serves the canvas and a capture.
  function compileCel() {
    celInk = celInk ?? createCelInk();
    if (!celGround) {
      celGround = createCelGround({ mapSize: celFullMapSize() });
      celMapSize = celFullMapSize();
    }
    const lit = new THREE.Scene(), unlit = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 0);
    sun.castShadow = true;
    const floor = new THREE.Mesh(celGround.plane.geometry, celGround.plane.material);
    floor.receiveShadow = true;
    lit.add(sun, sun.target, floor);
    const quad = new THREE.PlaneGeometry(2, 2);
    unlit.add(new THREE.Mesh(quad, celInk.material), new THREE.Mesh(quad, celInk.resolveMaterial));
    for (const n of names) {
      const geo = subCache[n];
      if (!geo) continue; // unbuilt: compiles when first shown
      const caster = new THREE.Mesh(geo, celFor(n));
      caster.castShadow = true;
      lit.add(caster);
      unlit.add(new THREE.Mesh(geo, celInk.prepassMaterial));
    }
    const was = { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type };
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.VSMShadowMap;
    let compiling;
    try {
      compiling = Promise.all([renderer.compileAsync?.(lit, activeCamera), renderer.compileAsync?.(unlit, activeCamera)]);
    } finally {
      renderer.shadowMap.enabled = was.enabled;
      renderer.shadowMap.type = was.type;
    }
    return compiling.then(() => { quad.dispose(); });
  }

  // The one way the live mode changes. Resolves to what became of this request:
  // "ok", "failed", or "superseded" — by any later request (modeToken), or by
  // dispose. A superseded completion changes nothing (its rig and materials are
  // cached, so there is nothing to undo).
  //
  // `onFail` is what a look that cannot load leaves on screen: "keep", the look
  // that was there; "cad", CAD. `wholeLook` is setLook's: a kept scene gets back the
  // environmentChosen it landed with (setLook recorded its own first), a scene whose
  // floor images are missing has failed, and a scene landing during an animation
  // puts its floor where the animation found the part.
  async function switchMode(next, { onFail = "keep", wholeLook = false } = {}) {
    if (disposed) return "superseded";
    const want = next === "realistic" || next === "cel" ? next : "cad";
    const token = ++modeToken;
    const leaveForCad = () => {
      if (renderMode === "cad") return;
      try { enterCad(); } catch (e) { console.warn(`partforge: leaving the ${renderMode} view failed`, e); }
    };
    // Settles a failure before anyone hears of it: into CAD, or back to the scene
    // still lit. The environment the switch asked for never landed, so its id (and
    // anyone showing it) goes back to the one on screen.
    const settleFailure = () => {
      if (onFail === "cad") leaveForCad();
      if (renderMode !== "realistic") return;
      if (wholeLook) environmentChosen = litChosen;
      if (realisticRig && realisticRig.id !== environmentId) announceEnvironment(realisticRig.id);
    };
    const takeWaitingGround = () => { if (wholeLook && groundHolds.size > 0) lastGround ??= groundInWaiting; };
    if (want === "cad") {
      realisticPending = false;
      celPending = false;
      leaveForCad();
      publishMode();
      return "ok";
    }
    if (want === "cel") {
      realisticPending = false;
      if (renderMode === "cel") { celPending = false; publishMode(); return "ok"; }
      celPending = true;
      publishMode({ busy: true });
      try {
        await compileCel();
        if (isStale(token)) return "superseded";
        celPending = false;
        takeWaitingGround();
        enterCel(); // rolls itself back to CAD if it throws
        publishMode();
        return "ok";
      } catch (e) {
        if (isStale(token)) return "superseded";
        celPending = false;
        console.warn("partforge: the cel view failed to load", e);
        settleFailure();
        publishMode({ error: "couldn't switch to cel" });
        return "failed";
      }
    }
    const envId = environmentId;
    celPending = false;
    if (renderMode === "realistic" && realisticRig?.id === envId) {
      realisticPending = false;
      litChosen = environmentChosen;
      publishMode();
      return "ok";
    }
    const wasRealistic = renderMode === "realistic";
    let floorMissing = false;
    realisticPending = true;
    publishMode({ busy: true });
    try {
      const rig = await rigFor(envId);
      if (isStale(token)) return "superseded";
      if (wholeLook) retryFloor(envId);
      await compileRealistic(rig);
      if (isStale(token)) return "superseded";
      // The ground's and materials' maps: without this the floor pops in a
      // frame or two after the switch, untextured first.
      await whenTexturesSettled();
      if (isStale(token)) return "superseded";
      // One still unanswered at the cap counts as missing for this switch; its
      // request stands, and reopening the scene uses the image once it is here.
      const missing = wholeLook ? missingFloorFiles(envId) : [];
      if (missing.length) {
        floorMissing = true;
        throw new Error(`floor images missing: ${missing.join(", ")}`);
      }
      takeWaitingGround();
      enterRealistic(rig);
      realisticPending = false;
      litChosen = environmentChosen;
      publishMode();
      return "ok";
    } catch (e) {
      if (isStale(token)) return "superseded";
      realisticPending = false;
      // Not kept for a scene nobody saw. Released, never disposed here: a capture
      // may be borrowing the rig, and then it frees it.
      if (floorMissing && rigCache.has(envId)) releaseRig(envId, borrowRig(envId));
      console.warn("partforge: the realistic view failed to load", e);
      settleFailure();
      publishMode({ error: wasRealistic && renderMode === "realistic" ? "couldn't load that environment" : "couldn't load realistic view" });
      return "failed";
    }
  }

  // Resolves to the mode actually in effect.
  async function setRenderMode(next) {
    await switchMode(next);
    return renderMode;
  }

  // Apply a whole look (view-looks.js lookOf) in one switch, so nothing loads but
  // the scene it ends in. In CAD and cel the scene is only recorded: the one a later
  // realistic switch uses. Until the look is ready the current one stays on screen.
  // Options and result are switchMode's.
  async function setLook({ mode, environment, named }, { onFail = "keep" } = {}) {
    if (disposed) return "superseded";
    recordEnvironment({ environment, named });
    return switchMode(mode, { onFail, wholeLook: true });
  }

  // The scene a later realistic switch uses, with no switch now and no mode event: how
  // a caller in CAD or cel takes back a scene that failed to load.
  function recordEnvironment({ environment, named }) {
    const id = resolveEnvironmentId(environment).id;
    environmentChosen = named === true;
    if (id !== environmentId) announceEnvironment(id);
  }

  function announceEnvironment(id) {
    environmentId = id;
    for (const cb of [...envListeners]) {
      try { cb(id); } catch (e) { console.warn("partforge: environment listener failed", e); }
    }
  }

  // The id is recorded (and announced) at once; in realistic mode — or on the
  // way into it — the new rig then loads and replaces the current one. If that
  // load fails while realistic, switchMode reverts the id to the rig still
  // shown and announces that too; in CAD nothing loads, so the id just stands.
  async function setEnvironment(id) {
    const next = resolveEnvironmentId(id).id;
    environmentChosen = true;
    if (next !== environmentId) announceEnvironment(next);
    if (renderMode === "realistic" || realisticPending) await setRenderMode("realistic");
    invalidateMaterialThumbnails();
    return environmentId;
  }

  // Per-sub-part print frames (display → export) for the layer-line pattern.
  function setPrintFrames(frames) {
    printFrames = frames ?? {};
    const identity = new THREE.Matrix4().toArray();
    for (const [n, m] of physicalMats) m.userData.patternUniforms?.pfPrintFrame.value.fromArray(printFrames[n] ?? identity);
  }

  // A burning sheet's canonical frame (sheet-look.js sheetFrameFor). No frame — not yet
  // delivered, or not computable at these params — is pfSheetT = 0: plain wood.
  // The same frame stacks a laminated sheet's plies (patterns.js applyPlies); a laminated
  // sub-part with no sheet frame stacks them by its own bounding box (boxPlyFrame).
  function applySheetFrame(m, f, name) {
    const u = m.userData.patternUniforms;
    if (u?.pfSheetFrame) {
      u.pfSheetFrame.value.fromArray(f?.frame ?? IDENTITY_MAT4);
      u.pfSheetT.value = f?.t ?? 0;
    }
    if (u?.pfPlyFrame) applyPlyFrame(u, m, f, name);
  }
  function applyPlyFrame(u, m, f, name) {
    const box = subCache[name]?.boundingBox;
    const axis = m.userData.pfGrainAxis ?? 0;
    let ply = f?.plies > 0 ? { frame: f.frame, t: f.t, plies: f.plies, grain: null } : null;
    if (!ply && box && !box.isEmpty()) ply = boxPlyFrame(box.min.toArray(), box.max.toArray(), axis);
    if (!ply) { u.pfPlyT.value = 0; return; }
    u.pfPlyFrame.value.fromArray(ply.frame);
    u.pfPlyT.value = ply.t;
    u.pfPlyCount.value = ply.plies;
    if (ply.grain) { u.pfPlyGrain.value.fromArray(ply.grain); return; }
    // A sheet frame: the face grain is the wood pass's grain axis carried into it.
    const g = new THREE.Vector3().setComponent(axis, 1).transformDirection(u.pfPlyFrame.value);
    if (Math.hypot(g.x, g.y) < 1e-6) u.pfPlyGrain.value.set(1, 0);
    else u.pfPlyGrain.value.set(g.x, g.y).normalize();
  }
  function setSheetFrames(frames) {
    sheetFrames = frames ?? {};
    for (const [n, m] of physicalMats) applySheetFrame(m, sheetFrames[n], n);
  }

  // The lazy form mount uses. Frames are PULLED only when something is about to draw the
  // realistic look: the live view (or a switch loading), and any capture that borrows it —
  // compileRealistic and enterRealistic are the two doors every such path goes through. A
  // delivery just marks them stale (invalidateFrames); in CAD nothing is computed. One
  // source carries both kinds: `print` (layer lines; a placed sub-part's costs two
  // geometry-free probe builds, and every sub-part with no material draws layer lines) and
  // `sheet` (a burning sheet's canonical frame, from data).
  function setFrameSource(source) {
    frameSource = typeof source === "function" ? source : null;
    invalidateFrames();
  }
  function invalidateFrames() {
    framesStale = true;
    if (renderMode === "realistic" || realisticPending) syncFrames();
  }
  function syncFrames() {
    if (!frameSource || !framesStale) return;
    framesStale = false;
    let frames;
    try { frames = frameSource(); } catch (e) {
      console.warn("partforge: computing material frames failed", e);
      return;
    }
    setPrintFrames(frames?.print);
    setSheetFrames(frames?.sheet);
  }

  // Resolves once the current environment's rig is loaded (captures wait on it).
  const whenRealisticReady = () => rigFor(environmentId).then(() => {});

  function disposeRealistic() {
    modeToken++;
    modeListeners.clear();
    envListeners.clear();
    for (const p of rigCache.values()) p.then((r) => r.dispose(), () => {});
    rigCache.clear();
    loadedRigs.clear();
    borrowedRigRefs.clear();
    for (const m of physicalMats.values()) m.dispose();
    physicalMats.clear();
    for (const t of textureCache.values()) t.dispose();
    textureCache.clear();
    textureStates.clear();
    pendingTextures.clear();
    pmrem?.dispose();
    pmrem = null;
  }

  // --- animation hooks --------------------------------------------------------
  // Frame listeners get dt (seconds, clamped so a background-tab return doesn't
  // fast-forward playback) inside the render loop — so a parked viewer
  // (setActive(false)) automatically halts playback too: no loop, no ticks.
  const frameListeners = new Set();
  function onFrame(cb) { frameListeners.add(cb); return () => frameListeners.delete(cb); }
  // After a frame has actually DRAWN to the canvas (the loop renders on demand,
  // so most frames draw nothing and call nobody). mountPreview's `drawn`.
  const renderedListeners = new Set();
  function onRendered(cb) { renderedListeners.add(cb); return () => renderedListeners.delete(cb); }

  // Fired at the end of every showAssembly, for hosts that need to react to
  // which sub-parts are visible (e.g. re-deriving a view style thumbnail).
  const assemblyListeners = new Set();

  const camTween = createCameraTween();

  // OrbitControls' damping is a rotational RESIDUAL, not a per-frame effect: it
  // keeps applying a decaying fraction of the last drag's accumulated
  // sphericalDelta on every update(), for seconds after the pointer went up.
  // That is invisible DURING a cue tween — the tween writes position after
  // controls.update() every frame, so whatever the residual did that frame is
  // overwritten — but the residual is still unspent when the tween ends, and
  // controls.update() then keeps walking the camera off the exact angle it just
  // landed on. Measured on the demo part: a `top` click straight after a flick
  // settled 3.8° off axis, where the same click from rest settled on it.
  //
  // Suspending damping is what drains it: with the flag off, update() applies
  // the whole remaining sphericalDelta once and then zeroes it (same for
  // panOffset), and that frame's position and target are overwritten by the
  // tween anyway, so the drain never reaches the screen. The previous value is
  // restored when the tween finishes OR is cancelled, so a user grab mid-tween —
  // which cancels through beginCameraGrab — damps exactly as it always did.
  let dampingBeforeTween = null;
  function suspendDamping() {
    if (dampingBeforeTween !== null) return; // already suspended; don't shadow the real value
    dampingBeforeTween = controls.enableDamping;
    controls.enableDamping = false;
  }
  function restoreDamping() {
    if (dampingBeforeTween === null) return;
    controls.enableDamping = dampingBeforeTween;
    dampingBeforeTween = null;
  }

  // Tween the orbit camera to a canonical angle, framed on what's visible now.
  // Presentational only; a caller passing duration 0 gets a jump cut.
  //
  // `refit` opts in to also restoring the FRAMING at the end of the tween, and
  // only matters under orthographic: the pose above already re-derives the
  // framing distance from the visible bounds, which is the whole job in
  // perspective, but under ortho apparent size comes from the frustum and
  // camera.zoom rather than from distance, so a tween alone leaves whatever
  // dolly the user had accumulated in place. Off by default, because "look from
  // this direction" and "refit the part" are different intentions: an animation
  // camera cue means only the former, and refitting mid-animation would resize
  // the part under the user. The view cube's clicks mean both — clicking a face
  // is the reframe button's job now — so they pass it.
  //
  // Applied ONCE, on completion, never per frame: re-deriving the frustum inside
  // the tween would re-zoom on every frame of a 0.6s cue (see setCameraState's
  // comment, which is where that reasoning is written down). Composed with the
  // caller's own onComplete rather than replacing it.
  //
  // `autoProjection` is the view cube's alone (its canvas clicks and its
  // per-face keyboard buttons): a tween that lands on a FACE view — straight
  // down a world axis — settles into orthographic at the end. Deliberately an
  // explicit option rather than inferred from the view name, because an
  // animation camera cue to "front" means "look from the front", not "switch
  // projection"; cues never pass it, so they never ENTER ortho.
  //
  // Leaving ortho is the same for every tween: one whose destination is not a
  // face view (an edge, a corner, iso) swaps back to perspective at the START.
  // At the start because the part is still seen head-on there, where the two
  // projections differ least, and the rotation that follows then reads as the
  // ordinary perspective orbit it is; swapping at the end instead would spin
  // the part flat and then pop the depth in at an oblique angle, where the
  // difference is largest. A tween between two faces while ortho stays ortho
  // the whole way — no projection change at all, rather than two in 0.6s.
  function tweenCameraTo(viewName, { duration = 0.6, onComplete, refit = false, autoProjection = false } = {}) {
    const pose = cuePose(viewName);
    if (!pose) { onComplete?.(); return; }
    const toDir = new THREE.Vector3().fromArray(pose.position).sub(new THREE.Vector3().fromArray(pose.target));
    const toFace = isFaceAligned(toDir.toArray());
    if (!toFace && projectionMode === "orthographic") setProjection("perspective");
    // The projection is read at COMPLETION, not now: a 0.6s tween is long
    // enough for a host to have changed it under it.
    const finish = () => {
      restoreDamping();
      if (autoProjection && toFace && projectionMode !== "orthographic") {
        // Settle into the face view. The tween fires onComplete from inside its
        // own update(), BEFORE the render loop writes the final pose onto the
        // camera, so put it there first — the render loop then writes the same
        // values onto the (now orthographic) camera. setProjection sizes the
        // frustum from the camera's distance, which is the pose's framing
        // distance, so this is also the refit, with zoom 1.
        activeCamera.position.fromArray(pose.position);
        controls.target.fromArray(pose.target);
        setProjection("orthographic");
      } else if (refit && projectionMode === "orthographic") {
        // The tween fires onComplete from inside its own update(), BEFORE the
        // render loop writes the final pose onto the camera — so the camera is
        // still a frame short of where it is going. Frame from the distance
        // this pose asked for rather than from wherever it has got to.
        syncOrthoToPerspectiveFraming({
          distance: new THREE.Vector3().fromArray(pose.position)
            .distanceTo(new THREE.Vector3().fromArray(pose.target)),
          target: new THREE.Vector3().fromArray(pose.target),
          direction: toDir,
        });
      }
      // Still ortho at the end (a face-to-face tween, a cue onto a face, or the
      // switch just above): the face this tween landed on is the axis a
      // rotation now has to leave.
      if (projectionMode === "orthographic") orthoAxis = toDir.clone();
      onComplete?.();
    };
    suspendDamping();
    camTween.start(
      { position: activeCamera.position.toArray(), target: controls.target.toArray() },
      { position: pose.position, target: pose.target },
      { duration, onComplete: finish },
    );
  }
  // The user's current view as an animation camera cue (view-angles.js
  // cameraCueForPose): `{ cue: { azimuth, elevation, distance? }, panned }`,
  // measured against the same bounds and radius tweenCameraTo frames a cue
  // with, so playing the returned cue lands where the user is looking now
  // (bar any pan, which `panned` reports). getCameraState supplies the pose,
  // so an orthographic view reads at its perspective-equivalent distance.
  // Null with nothing on screen.
  function getCameraCue() {
    const framing = cueFraming();
    if (!framing) return null;
    const { pos, target } = getCameraState();
    return cameraCueForPose({ position: pos, target }, framing);
  }
  // What a camera cue is measured against: the visible bounds' centre, and a
  // radius of the FULL max extent (not half), matching frameTo's framing
  // distance so a live camera cue doesn't land twice as close as the reframe
  // button and crop the part. Null with nothing on screen.
  function cueFraming() {
    const box = getVisibleWorldBounds();
    if (!box || box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    return { center: box.getCenter(new THREE.Vector3()).toArray(), radius: (Math.max(size.x, size.y, size.z) || 12) * (FRAME_EXTENTS / 2.6) };
  }
  // The pose tweenCameraTo lands on for a cue (a view name or an orbit), as
  // `{ position, target }`; null with nothing on screen. A pure read.
  function cuePose(view) {
    const framing = cueFraming();
    if (!framing) return null;
    const { position, target } = cameraPoseForView(view, framing);
    return { position, target };
  }
  // Put the camera on a pose at once (runtime.setCameraCue / setCamera, a
  // host stepping a turntable frame by frame). A running tween is cancelled,
  // but this is not a user grab: the camera-start listeners are NOT called, so
  // an animation's remaining cues stay armed. A pose off every face leaves
  // orthographic, the rule tweenCameraTo applies at its start; there is no
  // switch INTO orthographic (that is the view cube's alone).
  function jumpCameraTo({ position, target }) {
    cancelCameraTween();
    // Drain any orbit residual first (as suspendDamping does for a tween):
    // with damping off, update() spends the whole remaining delta once, and
    // setCameraState then overwrites that frame's pose. Left in, the next
    // frames would walk the camera off the pose it was just put on.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    const dir = new THREE.Vector3().fromArray(position).sub(new THREE.Vector3().fromArray(target));
    if (projectionMode === "orthographic" && !isFaceAligned(dir.toArray())) setProjection("perspective");
    setCameraState({ pos: position, target });
    requestRender();
  }
  // Cancelling has to put damping back: the tween's own completion path is the
  // only other place that does, and it never runs for a cancelled tween.
  const cancelCameraTween = () => { camTween.cancel(); restoreDamping(); };

  // User grabbing the orbit cancels any cue tween (the user owns the camera) and
  // tells subscribers (the animation driver disarms remaining cues).
  const cameraStartListeners = new Set();
  // What every real camera grab owes its subscribers: an in-flight cue tween is
  // cancelled, and the animation driver hears about it so remaining cues disarm.
  // OrbitControls' "start" event gives the canvas this for free; an external drag
  // source (the view cube) has to say so explicitly — so both routes call here
  // rather than each keeping its own copy of the contract. A hoisted function
  // declaration, not a `const` arrow: it runs after `cameraStartListeners` and
  // `camTween` above are initialized, but nothing requires it be declared after
  // them textually.
  function beginCameraGrab() {
    cancelCameraTween();
    for (const cb of [...cameraStartListeners]) cb();
  }
  // beginCameraGrab takes no parameters, so the "start" event object
  // OrbitControls passes in is simply ignored — safe to wire up directly.
  const onControlsStart = beginCameraGrab;
  controls.addEventListener("start", onControlsStart);
  function onCameraStart(cb) { cameraStartListeners.add(cb); return () => cameraStartListeners.delete(cb); }

  // Orbit from a pixel delta — the view cube's drag. Routed through the viewer
  // rather than done in the widget so it gets the same beginCameraGrab contract
  // that grabbing the canvas gets for free from OrbitControls' "start" event.
  function orbitBy(dx, dy) {
    beginCameraGrab();
    const next = orbitPose(
      {
        position: activeCamera.position.toArray(),
        target: controls.target.toArray(),
        up: activeCamera.up.toArray(),
      },
      { dx, dy },
      // Match OrbitControls' own feel: a drag spanning the full viewport height
      // is a full turn, so the cube and the canvas rotate at the same rate.
      { radiansPerPx: (2 * Math.PI) / Math.max(1, container.clientHeight || 1) },
    );
    activeCamera.position.fromArray(next.position);
    controls.update();
  }

  // --- projection (perspective <-> orthographic) ------------------------------
  function applyOrthoFrustum({ halfW, halfH }) {
    orthoCamera.left = -halfW;
    orthoCamera.right = halfW;
    orthoCamera.top = halfH;
    orthoCamera.bottom = -halfH;
    orthoCamera.updateProjectionMatrix();
  }

  // Where a projection swap matches size. The two projections agree on the
  // size of things at exactly ONE depth — an orthographic view draws every
  // depth at one scale, a perspective one magnifies whatever is nearer — so the
  // swap has to choose it, and it chooses the surface the user is looking AT:
  // the first visible surface under the screen centre, found by a ray down the
  // view axis through the orbit target. It used to be the target's own depth
  // (the part's CENTRE, for a view cube face), while a face view shows the
  // part's FRONT: the swap back to perspective then magnified the surface on
  // screen by distance / (distance - depth), and since that distance is the
  // ortho zoom recovered as a dolly, zooming in made the jump grow (a planter
  // zoomed 2.27x jumped 22% wider and 53% taller).
  //
  // Returned as the signed distance of that surface from the target, along
  // `towardCamera` (target -> camera). Positive is in front of the target.
  //   - What is visible is what is DRAWN: an opaque sub-part's front face
  //     that survives the cutaway, or — with the cutaway on — the section cap
  //     where the ray crosses the plane inside solid material (the cap is not a
  //     sub-part mesh, so the ray finds it by parity rather than by a hit).
  //     Ghosted sub-parts (a static display opacity below 1) are seen through.
  //   - `maxDepth` is where a PERSPECTIVE camera sits: it cannot see anything
  //     behind itself (an orthographic one can — its near plane may be
  //     negative, see depth-range.js — so the exit swap searches the whole
  //     line). A surface within MATCH_CLEARANCE of the camera is no surface
  //     to match at: the target's depth is kept instead.
  //   - Nothing on the ray (a hole, a gap between bodies, an edge-on sheet)
  //     falls back to the front of the visible bounds: in a face view, the
  //     nearest face of the part.
  //   - Nothing at all shown: 0, the target's depth, as before.
  const _matchRaycaster = new THREE.Raycaster();
  const _matchDir = new THREE.Vector3();
  const _matchOrigin = new THREE.Vector3();
  const _matchCorner = new THREE.Vector3();
  const _matchSphere = new THREE.Sphere();
  const _matchNormal = new THREE.Vector3();
  const _matchNormalMat = new THREE.Matrix3();
  const _matchPlane = new THREE.Plane();
  const _equivDir = new THREE.Vector3();
  // Both sides of every triangle: the parity walk has to see the faces the ray
  // LEAVES a solid through, which a FrontSide material hides from a raycast.
  const _matchProxy = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  _matchProxy.matrixAutoUpdate = false;
  const MATCH_CLEARANCE = 1e-3; // of the visible bounds' diagonal
  // The ray's candidate surfaces are remembered per RAY and SCENE: the target,
  // the direction, the cutaway's plane (null while off — so a toggle, drag,
  // flip or reset asks afresh), and a generation bumped by every geometry,
  // pose or visibility change (setSubGeometry, setSubPose, showAssembly,
  // hideAssembly) — a regenerated pocket or a hidden inner sub-part can move
  // the surface without moving the bounds. Swapping in and back out asks
  // about the same ray, but not bit-for-bit: controls.update() re-derives the
  // camera position from spherical coordinates on every swap, so the
  // direction comes back an ulp off — and a ray through a triangle edge (a
  // target at the centre of a symmetric part is exactly that) can hit on one
  // side of the ulp and miss on the other, which turned an untouched round
  // trip into a 25% reframe. What is remembered is the whole candidate list,
  // not one answer, so a query from a different camera position (`maxDepth`)
  // still gets its own, correct answer from it.
  let matchMemo = null; // { generation, target, dir, plane, candidates, fallback, clearance }
  const RAY_EPS = 1e-9;
  const samePlane = (a, b) => (a === null || b === null ? a === b
    : a.normal.distanceTo(b.normal) <= RAY_EPS && Math.abs(a.constant - b.constant) <= RAY_EPS * (1 + Math.abs(a.constant)));
  function sizeMatchDepth(target, towardCamera, { maxDepth = Infinity } = {}) {
    if (towardCamera.lengthSq() === 0) return 0;
    const box = getVisibleWorldBounds();
    if (box.isEmpty()) return 0;
    _matchDir.copy(towardCamera).normalize();
    const plane = cutaway.getPlane?.(_matchPlane) ?? null;
    const tol = RAY_EPS * (1 + box.max.distanceTo(box.min));
    let m = matchMemo;
    if (!(m && m.generation === matchGeneration && m.target.distanceTo(target) <= tol
      && m.dir.dot(_matchDir) >= 1 - RAY_EPS && samePlane(m.plane, plane))) {
      m = matchMemo = {
        generation: matchGeneration,
        target: target.clone(),
        dir: _matchDir.clone(),
        plane: plane && plane.clone(),
        ...matchCandidates(target, box, plane),
      };
    }
    // Candidates are nearest-the-camera first: the first one in front of the
    // camera, clear of it, is what the camera sees.
    for (const depth of m.candidates) {
      if (depth > maxDepth) continue; // behind a perspective camera
      return maxDepth - depth < m.clearance ? 0 : depth;
    }
    if (maxDepth - m.fallback < m.clearance) return 0;
    return m.fallback;
  }
  function matchCandidates(target, box, plane) {
    // Started outside everything shown rather than at the camera, so the ray
    // does not depend on where a perspective camera happens to be (an ortho
    // camera's position is a direction more than a place).
    box.getBoundingSphere(_matchSphere);
    const outside = target.distanceTo(_matchSphere.center) + _matchSphere.radius + 1;
    _matchOrigin.copy(target).addScaledVector(_matchDir, outside);
    const rayDir = _matchDir.clone().negate(); // camera -> target
    _matchRaycaster.set(_matchOrigin, rayDir);
    _matchRaycaster.far = 2 * outside;
    const hits = [];
    for (const n of names) {
      const mesh = subMesh[n];
      if (!mesh.visible || !mesh.geometry?.boundingBox) continue;
      if ((effectiveDisplayOf(n).opacity ?? 1) < 1 || userOpacityOf(n) !== undefined) continue; // a ghost (authored or user see-through) is seen through
      mesh.updateWorldMatrix(true, false);
      _matchProxy.geometry = mesh.geometry;
      _matchProxy.matrixWorld.copy(mesh.matrixWorld);
      _matchNormalMat.getNormalMatrix(mesh.matrixWorld);
      for (const hit of _matchRaycaster.intersectObject(_matchProxy, false)) {
        _matchNormal.copy(hit.face.normal).applyMatrix3(_matchNormalMat);
        hits.push({ t: hit.distance, point: hit.point, entering: _matchNormal.dot(rayDir) < 0 });
      }
    }
    _matchProxy.geometry = undefined;
    hits.sort((x, y) => x.t - y.t);
    // Where the ray crosses the cut plane, heading INTO the half that is kept:
    // a cap is drawn there if the crossing is inside solid material.
    let capT = null;
    if (plane) {
      const denom = plane.normal.dot(rayDir);
      if (denom > 0) {
        const t = -(plane.normal.dot(_matchOrigin) + plane.constant) / denom;
        if (t > 0) capT = t;
      }
    }
    const candidates = [];
    let inside = 0;
    let capDone = capT === null;
    for (const hit of hits) {
      if (!capDone && hit.t >= capT) {
        capDone = true;
        if (inside > 0) candidates.push(outside - capT);
      }
      if (hit.entering && (cutaway.isPointVisible?.(hit.point) ?? true)) candidates.push(outside - hit.t);
      inside += hit.entering ? 1 : -1;
    }
    let fallback = -Infinity;
    for (let i = 0; i < 8; i++) {
      _matchCorner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      fallback = Math.max(fallback, _matchCorner.sub(target).dot(_matchDir));
    }
    return {
      candidates,
      fallback: Number.isFinite(fallback) ? fallback : 0,
      clearance: MATCH_CLEARANCE * box.max.distanceTo(box.min),
    };
  }

  // The perspective distance (target -> camera) that shows what the ortho
  // camera shows now, at the size-match surface above. OrbitControls zooms an
  // ortho camera through camera.zoom rather than by moving it, which is why
  // this reads the zoom. Falls back to the target's depth if the surface is so
  // far BEHIND the target that the camera would have to sit behind the target
  // to match it (a target panned out in front of everything).
  function orthoEquivalentDistance() {
    const halfH = (orthoCamera.top - orthoCamera.bottom) / 2 || 1;
    // `|| 1` on the zoom for the same reason captureCurrent guards it: a zero
    // would make this non-finite.
    const atSurface = perspectiveDistance({ halfH, zoom: orthoCamera.zoom || 1, fovDeg: camera.fov });
    const depth = sizeMatchDepth(controls.target, _equivDir.copy(orthoCamera.position).sub(controls.target));
    const distance = atSurface + depth;
    return distance > atSurface * 0.05 ? distance : atSurface;
  }

  // Re-derive the ortho frustum from the perspective camera's fov so that it
  // shows what a perspective camera at the CURRENT distance from the orbit
  // target shows at the size-match surface (sizeMatchDepth). Called on every
  // swap into ortho and after any reframe, which is what keeps the two
  // projections showing the same amount of part.
  //
  // `distance` / `target` / `direction` override "current": tweenCameraTo's
  // refit runs from the tween's completion callback, which fires one frame
  // BEFORE the final pose reaches the camera, so it frames from the pose it
  // asked for rather than from where the camera happens to be at that instant.
  const _syncTarget = new THREE.Vector3();
  const _syncDir = new THREE.Vector3();
  function syncOrthoToPerspectiveFraming({ distance: atDistance, target, direction } = {}) {
    _syncTarget.copy(target ?? controls.target);
    if (direction) _syncDir.copy(direction);
    else _syncDir.copy(activeCamera.position).sub(_syncTarget);
    const distance = atDistance || _syncDir.length() || 1;
    const depth = sizeMatchDepth(_syncTarget, _syncDir, { maxDepth: distance });
    applyOrthoFrustum(orthoFrustum({
      fovDeg: camera.fov,
      distance: distance - depth,
      aspect: camera.aspect || 1,
    }));
    // The frustum now expresses the whole framing, so any dolly-by-zoom the user
    // had accumulated is already spent — leaving it would double-count.
    orthoCamera.zoom = 1;
    orthoCamera.updateProjectionMatrix();
  }

  // Swap which camera is live. Everything downstream reads viewer.camera fresh
  // at call time, so the only wiring that has to move is OrbitControls' own
  // object and the cutaway's captured reference.
  function setProjection(mode) {
    const next = mode === "orthographic" ? "orthographic" : "perspective";
    if (next === projectionMode) return projectionMode;
    const from = activeCamera;
    const to = next === "orthographic" ? orthoCamera : camera;
    to.position.copy(from.position);
    to.up.copy(from.up);
    to.quaternion.copy(from.quaternion);
    if (next === "orthographic") {
      syncOrthoToPerspectiveFraming();
    } else {
      // Recover whatever dolly the user did while in ortho: OrbitControls
      // changes camera.zoom there rather than moving the camera, so the zoom
      // has to come back as a distance or the part jumps size — matched at the
      // surface the user is looking at (orthoEquivalentDistance).
      //
      // The bound exists because ortho zoom is UNBOUNDED and zooming a long way
      // out costs nothing there (an ortho projection has no depth falloff) —
      // while the recovered distance goes as 1/zoom, so a zoom near nothing would
      // fling the perspective camera an absurd distance out and leave the part a
      // speck, with no cue as to why. The far plane is the yardstick because it
      // is by definition past everything worth looking at; read off `from`,
      // which is the camera that is still live and therefore the one
      // updateDepthRange has been keeping current. `far * 0.9` alone would be
      // too eager: frameTo frames at 2.6r + 6 MILLIMETRES, so an everyday 300mm
      // part sits at 786mm and a plain swap would silently reframe it closer.
      // Hence the max with the distance the camera is already at, which makes an
      // untouched round trip (zoom === 1, where the entry and this exit match at
      // the same surface and are exact inverses) lossless for a part of ANY
      // size, and still never lets a degenerate zoom move the camera further
      // out than it already was.
      const offset = from.position.clone().sub(controls.target);
      const distance = Math.min(
        orthoEquivalentDistance(),
        Math.max(from.far * 0.9, offset.length()),
      );
      camera.position.copy(controls.target).addScaledVector(offset.normalize(), distance);
    }
    to.updateProjectionMatrix();
    activeCamera = to;
    controls.object = to;
    controls.update();
    // The incoming camera's depth range is whatever it was left with when it
    // was last live, and the two projections do not take the same near plane.
    // Everything below reads a projection matrix, so re-derive it here rather
    // than waiting for the next frame.
    updateDepthRange();
    // The projection matrix is not the world matrix, and `to` has never been
    // rendered — nothing has composed its matrixWorld, which WebGLRenderer would
    // not fix up until the NEXT frame. Two readers get there first: the listener
    // fan-out below is synchronous, and cutaway.updateForCamera runs before
    // render(). Both end up in matrixWorld (raycaster.setFromCamera takes the
    // ray's origin AND direction from it).
    //
    // controls.update() ends in Object3D.lookAt, which does refresh matrixWorld
    // — but it refreshes BEFORE writing the new quaternion, so a rotation
    // applied inside that same update (damping momentum still decaying as the
    // swap lands) leaves the rotation one frame behind. One matrix compose is
    // cheaper than depending on that ordering. Placed after controls.update()
    // for the same reason: it is the last writer of the pose.
    to.updateMatrixWorld();
    cutaway.setCamera(to);
    projectionMode = next;
    // Ortho is armed on the direction it was entered on, whoever entered it (a
    // face click, a host's runtime.projection.set, a restore): the first
    // rotation off it returns to perspective the same way for all of them.
    orthoAxis = next === "orthographic" ? to.position.clone().sub(controls.target) : null;
    for (const cb of [...projectionListeners]) cb(projectionMode);
    return projectionMode;
  }

  function onProjectionChange(cb) {
    projectionListeners.add(cb);
    return () => projectionListeners.delete(cb);
  }

  // Run every frame, after controls.update() and the tween have written the
  // pose: the first frame the view direction has turned off the ortho axis is a
  // ROTATION (a canvas drag, the cube's drag, a user grab that cancelled a tween
  // mid-turn), and it swaps back to perspective, size-preserving, from the
  // pose it has only just left. Direction rather than OrbitControls' "start"
  // event, because "start" also fires for pan and zoom, which keep the face
  // view. Here in the render loop rather than in a controls "change" listener
  // so setProjection's own controls.update() never runs nested inside one.
  // Skipped while a tween is in flight: it owns the camera, and decides the
  // projection itself (tweenCameraTo).
  // Allocation-free (it runs every frame while ortho): one scratch vector and
  // a dot product against the cosine of projection.js's epsilon — the same
  // test as hasLeftAxis, inlined.
  const _autoDir = new THREE.Vector3();
  const _axisUnit = new THREE.Vector3();
  function checkAutoProjection() {
    if (projectionMode !== "orthographic" || !orthoAxis || camTween.isActive()) return;
    _autoDir.copy(activeCamera.position).sub(controls.target);
    const len = _autoDir.length(), axisLen = orthoAxis.length();
    if (len === 0 || axisLen === 0) return;
    _axisUnit.copy(orthoAxis).divideScalar(axisLen);
    if (_autoDir.dot(_axisUnit) / len < FACE_ALIGN_COS) setProjection("perspective");
  }

  // Fallback creasing for payloads with no kernel normals. Both backends now
  // ship authoritative normals (Manifold: policy-aware crease pass; OCCT:
  // analytic B-rep normals), so this path is last-ditch only — it must not be
  // "improved" in lieu of fixing a backend that stopped sending normals.
  const CREASE_ANGLE = Math.PI / 6; // 30°

  // --- geometry builder -----------------------------------------------------
  // BufferGeometry from a worker mesh payload — kept in its shared-frame coords
  // (NOT recentred) so the pieces assemble in the right relative positions.
  function buildGeometry({ positions, normals, indices, triangles, edges, featureIds, features, originIds, origins }) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    if (indices?.length) geo.setIndex(new THREE.BufferAttribute(indices, 1)); // Manifold is non-indexed
    const triCount = triangles ?? (indices ? indices.length : positions.length / 3) / 3;
    let out;
    if (normals?.length) {
      // kernel-computed normals (both backends) — smooth within a surface, hard at cut seams
      geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      geo.computeBoundingBox();
      out = geo;
    } else {
      // fallback (payload with no kernel normals — no current backend does this): crease from the triangle soup
      out = toCreasedNormals(geo, CREASE_ANGLE);
      out.computeBoundingBox();
    }
    out.userData.triangles = triCount;
    if (featureIds) { out.userData.featureIds = featureIds; out.userData.features = features; }
    if (originIds) { out.userData.originIds = originIds; out.userData.origins = origins; }
    // feature edge lines: kernel-supplied segments are authoritative — an EMPTY
    // array means "this solid has no feature edges" (e.g. a lone sphere), so
    // draw none rather than falling back. Only a payload with NO edge data at
    // all (edges === undefined; no current backend does this) derives by angle.
    const lg = new LineSegmentsGeometry();
    // The raw segment pairs drawn, kept for getSubMeshPayload (reading them back
    // out of LineSegmentsGeometry's interleaved instance buffer is awkward).
    const segments = edges ?? new THREE.EdgesGeometry(out, EDGE_ANGLE).getAttribute("position").array;
    lg.setPositions(segments); // a well-formed (possibly zero-length) Float32Array
    out.userData.edges = lg;
    out.userData.edgePositions = segments;
    return out;
  }

  // --- sub-part geometry cache ----------------------------------------------
  const subCache = Object.fromEntries(names.map((n) => [n, null]));

  function setSubGeometry(name, payload) {
    matchGeneration++;
    setSubPose(name, null); // fresh worker mesh is baked at current params — clear any fast-path pose
    const prev = subCache[name];
    const next = buildGeometry(payload);
    // Brushed metal needs UVs for its tangent frame; CAD meshes carry none.
    if (renderMode === "realistic" && physicalMats.get(name)?.userData.pfAnisotropic) ensureBoxUVs(next);
    subCache[name] = next;
    if (deformedSubs.delete(name)) applySubOpacity(name); // a delivery: the edge lines match the surface again
    syncGrain(name);
    // Section helpers must stop referring to the old buffers before those
    // buffers are released.
    cutaway.updateGeometry(name, next);
    if (prev) { prev.userData.edges?.dispose(); prev.dispose(); }
  }

  // Rewrite the drawn vertices of one sub-part in place (the pose-drag skinning,
  // skin/deform.js): same buffers, new positions and normals. false when nothing is
  // drawn under `name`; RangeError on a length mismatch. Edge lines stay as delivered, so
  // `deformed: true` (vertices moved off the delivered mesh) hides them, and a write without
  // it (the exact base put back) shows them again; setSubGeometry clears it too.
  // Everything that read the old positions is invalidated here: the size-match
  // surface memo (generation), the framing support points, the bounds, the cutaway's
  // section helpers, the workbench and — in realistic mode — the contact shadow (on its throttle).
  function setSubVertices(name, { positions, normals }, { deformed = false } = {}) {
    const geo = subCache[name];
    if (!geo) return false;
    const pos = geo.getAttribute("position"), nor = geo.getAttribute("normal");
    if (positions.length !== pos.array.length || (nor && normals.length !== nor.array.length)) {
      throw new RangeError(`setSubVertices("${name}"): length mismatch`);
    }
    matchGeneration++;
    pos.array.set(positions);
    pos.needsUpdate = true;
    if (nor) { nor.array.set(normals); nor.needsUpdate = true; }
    updateBounds(geo);
    supportCache.delete(geo);
    cutaway.updateGeometry(name, geo);
    if (realisticRig) shadowMovedAt = performance.now();
    benchChanged();
    const wasDeformed = deformedSubs.has(name);
    if (deformed) deformedSubs.add(name); else deformedSubs.delete(name);
    if (wasDeformed !== deformed) applySubOpacity(name);
    return true;
  }

  // Presentational rigid pose for one sub-part (the pose fast path): applied to
  // the mesh and its edge lines. `null` clears. Column-major mat16 (pose.js /
  // three.js Matrix4 convention). Never affects exports or geometry — the worker
  // owns real placement; this only re-poses the delivered mesh.
  function setSubPose(name, mat16) {
    matchGeneration++;
    for (const obj of [subMesh[name], subLines[name]]) {
      if (!obj) continue;
      obj.matrixAutoUpdate = false;
      if (mat16) obj.matrix.fromArray(mat16);
      else obj.matrix.identity();
      obj.matrixWorldNeedsUpdate = true;
    }
    // The contact shadow follows on the render loop's throttle (see
    // updateMovingShadow); the ground itself stays put until showAssembly.
    if (realisticRig) shadowMovedAt = performance.now();
    celMovedAt = performance.now(); // cel's ground map drops to its small size while posing
    benchChanged({ rise: false });
  }

  // Cache queries for the app's regenerate loop (so it never reaches into subCache).
  const hasSubMesh = (name) => !!subCache[name];
  const subTriangles = (name) => subCache[name]?.userData.triangles ?? 0;

  // The geometry drawn for one sub-part, as a fresh worker-style payload with its
  // fast-path pose (setSubPose) baked in — the posed mesh a headless buildView
  // would return. Copies: the caller (exportPreview → partforge/gltf) may keep or
  // transfer them. null when nothing has been delivered under that name. Its
  // `edges` are the lines shown on screen: the kernel's segments, or — when the
  // delivery carried no edge data at all — the angle-derived fallback lines. Its
  // `pose` is that fast-path pose (column-major, the identity when none), which
  // exportPreview stores beside a cage body's ties (they live in the unposed frame).
  const _payloadV = new THREE.Vector3();
  const _payloadNormal = new THREE.Matrix3();
  function getSubMeshPayload(name) {
    const geo = subCache[name];
    if (!geo) return null;
    const pose = subMesh[name].matrix; // identity unless the fast path posed it
    _payloadNormal.getNormalMatrix(pose);
    const pos = geo.getAttribute("position");
    const positions = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      _payloadV.fromBufferAttribute(pos, i).applyMatrix4(pose).toArray(positions, i * 3);
    }
    const nor = geo.getAttribute("normal");
    let normals = null;
    if (nor) {
      normals = new Float32Array(nor.count * 3);
      for (let i = 0; i < nor.count; i++) {
        _payloadV.fromBufferAttribute(nor, i).applyMatrix3(_payloadNormal).normalize().toArray(normals, i * 3);
      }
    }
    // Feature edges, posed by the same matrix (an empty array stays empty: "none").
    const rawEdges = geo.userData.edgePositions ?? new Float32Array(0);
    const edges = new Float32Array(rawEdges.length);
    for (let i = 0; i < rawEdges.length; i += 3) {
      _payloadV.fromArray(rawEdges, i).applyMatrix4(pose).toArray(edges, i);
    }
    return {
      name,
      positions,
      normals,
      edges,
      indices: geo.index ? Uint32Array.from(geo.index.array) : null,
      triangles: geo.userData.triangles ?? (geo.index ? geo.index.count : pos.count) / 3,
      pose: pose.toArray(),
    };
  }

  // What is on screen as partforge/morph's become() takes it: the visible sub-parts,
  // posed, in their CAD colours and finish, and the camera. A camera that has moved since the
  // last frame is read as it is now. Changes nothing but matrices the next frame
  // would bring up to date anyway.
  function getMorphTarget() {
    partsGroup.updateWorldMatrix(true, false);
    activeCamera.updateMatrixWorld();
    // The live camera's planes were fitted to the last frame drawn, so a copy gets the
    // ones that fit now.
    const camera = Object.assign(activeCamera.clone(false), liveDepthRange());
    camera.updateProjectionMatrix();
    return {
      meshes: effectiveVisible().filter((name) => subCache[name]).map((name) => {
        const { positions, normals, indices } = getSubMeshPayload(name);
        const { color, metalness, roughness } = cadAppearance(effectiveDisplayOf(name));
        const finish = benchLit(currentTheme) && effectiveDisplayOf(name).material == null ? BENCH_LOOK.material : { metalness, roughness };
        return { positions, normals, indices, color, metalness: finish.metalness, roughness: finish.roughness };
      }),
      // The light it is drawn in, where that is not the shared CAD style's.
      ...(benchLit(currentTheme) ? { lights: {
        intensities: [BENCH_LOOK.lights.hemisphere.intensity, BENCH_LOOK.lights.key.intensity, BENCH_LOOK.lights.fill.intensity],
        ground: BENCH_LOOK.lights.hemisphere.ground,
      } } : {}),
      matrix: partsGroup.matrixWorld.toArray(),
      view: activeCamera.matrixWorldInverse.toArray(),
      projection: camera.projectionMatrix.toArray(),
    };
  }

  // Which params each face was built from, as delivered: `{ originIds, origins }`
  // or null (no geometry, or a delivery that carried none). Deliberately NOT part
  // of getSubMeshPayload, whose consumer (the cached preview) has no use for it.
  function getSubOrigins(name) {
    const ud = subCache[name]?.userData;
    return ud?.originIds ? { originIds: ud.originIds, origins: ud.origins } : null;
  }

  // The sub-part's bounding box in the shared CAD frame — its geometry's box moved
  // by the fast-path pose — as plain arrays, without copying a vertex. null when
  // nothing has been delivered under that name.
  const _boundsBox = new THREE.Box3();
  function getSubBounds(name) {
    const geo = subCache[name];
    if (!geo?.boundingBox || !subMesh[name]) return null;
    _boundsBox.copy(geo.boundingBox).applyMatrix4(subMesh[name].matrix);
    return { min: _boundsBox.min.toArray(), max: _boundsBox.max.toArray() };
  }

  // The geometry drawn for one sub-part in its DELIVERY frame — no fast-path pose
  // (setSubPose) applied — as `{ positions, indices }` (indices null for a triangle
  // soup), or null when nothing has been delivered under that name. The arrays are the
  // drawn geometry's own, not copies: read them, never write them (the collision index
  // copies what it keeps). For Pose mode's collision index, built once per delivery.
  function getSubMeshLocal(name) {
    const geo = subCache[name];
    if (!geo) return null;
    return { positions: geo.getAttribute("position").array, indices: geo.index ? geo.index.array : null };
  }

  // --- show / hide assembly -------------------------------------------------
  const _box = new THREE.Box3();
  const _origin = new THREE.Vector3();
  const _posedBox = new THREE.Box3();
  const _frameDir = new THREE.Vector3();

  // Recentre the assembly on the pivot and frame the camera to the named parts.
  // Cached bounding boxes are in the delivered mesh's own frame, so any fast-path
  // pose has to be applied before the union or framing ignores the re-posing.
  function frameTo(visibleNames) {
    _box.makeEmpty();
    for (const name of visibleNames) {
      if (!subCache[name]) continue;
      _posedBox.copy(subCache[name].boundingBox).applyMatrix4(subMesh[name].matrix);
      _box.union(_posedBox);
    }
    if (_box.isEmpty()) return;
    const center = _box.getCenter(new THREE.Vector3());
    // A fill framing centres on the geometry, not its box: the horizontal
    // vertex centroid (model x/y — the pivot stands model Z up) with the box's
    // vertical centre. A lopsided part (a three-blade propeller) then turns
    // about its hub instead of orbiting the middle of its box.
    if (frameFill) horizontalCentroid(visibleNames, center);
    partsGroup.position.copy(center).multiplyScalar(-1); // centre assembly on the pivot
    const size = _box.getSize(new THREE.Vector3());
    // Drop the grid to the bottom of the bounding box (model Z -> world Y), so it reads
    // as a floor the part sits on rather than a plane through its middle.
    floorY = -size.z / 2;
    placeGrid();
    mat?.fit(benchFootprint(getVisibleWorldBounds()));
    const r = Math.max(size.x, size.y, size.z) || 12;
    const fill = fillFraming(_box, visibleNames, center);
    // Keep the VIEW DIRECTION (target -> camera), not the camera's direction
    // from the origin: after a pan the target is off the origin, and scaling
    // the position about the origin would turn the view — which, in an ortho
    // face view, reads as a rotation and drops to perspective at an off-axis
    // angle on the next frame. Falls back to the old origin-relative direction
    // for a degenerate offset (camera on its target).
    _frameDir.copy(activeCamera.position).sub(controls.target);
    if (_frameDir.lengthSq() === 0) _frameDir.copy(activeCamera.position);
    if (_frameDir.lengthSq() === 0) _frameDir.set(1, 1, 1);
    _frameDir.normalize();
    const filled = fill?.(_frameDir);
    // A silhouette-centred fill framing aims off the pivot: the target moves in
    // the screen plane (and the camera with it, keeping the view direction).
    controls.target.copy(filled?.offset ?? _origin);
    activeCamera.position.copy(_frameDir).multiplyScalar(filled ? filled.distance : r * FRAME_EXTENTS + 6).add(controls.target);
    // Framing under ortho is a frustum, not a distance — without this the
    // reframe button moves the camera and nothing visibly changes. A fill
    // framing sizes the frustum to the projected box directly (the sync
    // matches size at the surface under the screen centre, not the extent).
    if (projectionMode === "orthographic") {
      if (filled) {
        applyOrthoFrustum({ halfH: filled.orthoHalfH, halfW: filled.orthoHalfH * filled.aspect });
        orthoCamera.zoom = 1;
        orthoCamera.updateProjectionMatrix();
      } else {
        syncOrthoToPerspectiveFraming();
      }
    }
  }

  // The `frameFill` framing. `size` is the posed box in the model frame; the
  // assembly is centred on the pivot, so its world corners are the half-extents
  // stood up by the pivot's rotation. With `frameSwept` the points are the
  // model swept about the vertical through the box centre — two circles at the
  // box's top and bottom whose radius is the farthest posed VERTEX from that
  // axis (nudged out so the polygon contains the circle). Not the box's
  // corners: those sit ~√2 farther out than a round part's rim, which framed a
  // turning gear at little more than half the asked-for width. Returns a function of the unit view
  // direction (target → camera) giving `{ distance, orthoHalfH, aspect }`:
  //  - perspective: the distance, along that direction to the origin target,
  //    at which the points' projected extent — the larger of (projected width /
  //    viewport width, projected height / viewport height) — equals frameFill.
  //    The extent only shrinks as the camera backs off, so it is bisected.
  //  - orthographic: the half-height that gives the same extent.
  // Null when unset, or when the container has no size yet (a hidden or
  // unlaid-out stage): frameTo then falls back to the fixed distance, and the
  // next reframe fills.
  //
  // Without `frameSwept` (0.169.0) the points are the posed mesh VERTICES, not
  // the box corners, and the framing is silhouette-centred: the result also
  // carries `offset`, a world-space shift of the target (and the camera with
  // it) in the screen plane that centres the vertices' projected bounding box,
  // and the distance makes that box span frameFill along its limiting axis.
  // Box-centred framing put an obliquely-viewed wide flat part low on screen —
  // its near-bottom corner projects far past the far-top one — and fitted
  // corners that no vertex reaches. The swept framing keeps the target on the
  // pivot, so a turntable still turns about the hub.
  const SWEEP_SEGMENTS = 48;
  const _sweepV = new THREE.Vector3();
  // The farthest horizontal distance of any posed vertex of `names` from the
  // vertical through `center` (model frame), in world units. Reads positions
  // through BufferAttribute accessors, so normalized/quantized data is
  // dequantized.
  function sweepRadius(names, center) {
    let max = 0;
    for (const name of names) {
      const pos = subCache[name]?.getAttribute("position");
      if (!pos) continue;
      const pose = subMesh[name].matrix;
      for (let i = 0; i < pos.count; i++) {
        _sweepV.fromBufferAttribute(pos, i).applyMatrix4(pose).sub(center).applyQuaternion(pivot.quaternion);
        const d = Math.hypot(_sweepV.x, _sweepV.z);
        if (d > max) max = d;
      }
    }
    return max;
  }
  // Overwrite `center`'s model x/y with the mean posed vertex position of
  // `names` (z untouched). A plain vertex mean: preview meshes are close enough
  // to uniformly tessellated for it to land on the hub of a lopsided part.
  function horizontalCentroid(names, center) {
    let sx = 0, sy = 0, n = 0;
    for (const name of names) {
      const pos = subCache[name]?.getAttribute("position");
      if (!pos) continue;
      const pose = subMesh[name].matrix;
      for (let i = 0; i < pos.count; i++) {
        _sweepV.fromBufferAttribute(pos, i).applyMatrix4(pose);
        sx += _sweepV.x; sy += _sweepV.y; n++;
      }
    }
    if (n > 0) center.set(sx / n, sy / n, center.z);
  }
  // A sub-part's outermost vertices along SUPPORT_DIRECTIONS (deduplicated, in
  // its delivered frame): the points that decide its outline from any angle, to
  // within a sliver. Framing the extra `framePoses` reads these, not every
  // vertex, so a long animation of a dense model frames in a few milliseconds.
  const SUPPORT_DIRECTIONS = (() => {
    const out = [], n = 64, golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = golden * i;
      out.push([r * Math.cos(a), y, r * Math.sin(a)]);
    }
    return out;
  })();
  const supportCache = new WeakMap();
  function supportPoints(geometry) {
    let points = supportCache.get(geometry);
    if (points) return points;
    const pos = geometry.getAttribute("position");
    const best = SUPPORT_DIRECTIONS.map(() => -Infinity), at = SUPPORT_DIRECTIONS.map(() => -1);
    for (let i = 0; i < (pos?.count ?? 0); i++) {
      _sweepV.fromBufferAttribute(pos, i);
      for (let k = 0; k < SUPPORT_DIRECTIONS.length; k++) {
        const [dx, dy, dz] = SUPPORT_DIRECTIONS[k];
        const d = _sweepV.x * dx + _sweepV.y * dy + _sweepV.z * dz;
        if (d > best[k]) { best[k] = d; at[k] = i; }
      }
    }
    points = [...new Set(at.filter((i) => i >= 0))].map((i) => new THREE.Vector3().fromBufferAttribute(pos, i));
    supportCache.set(geometry, points);
    return points;
  }
  const _framePose = new THREE.Matrix4();
  // Every posed vertex of `names` about `center`, stood up by the pivot, as
  // flat x/y/z arrays (world units, pivot-relative) — plus, with `framePoses`,
  // each sub-part's support points in every one of those poses.
  function posedVertices(names, center) {
    let n = 0;
    for (const name of names) n += subCache[name]?.getAttribute("position")?.count ?? 0;
    const extra = [];
    for (const poses of framePoses ?? []) {
      for (const name of names) {
        if (!subCache[name]) continue;
        const pose = poses[name] ? _framePose.fromArray(poses[name]) : subMesh[name].matrix;
        for (const p of supportPoints(subCache[name])) {
          extra.push(p.clone().applyMatrix4(pose).sub(center).applyQuaternion(pivot.quaternion));
        }
      }
    }
    n += extra.length;
    const px = new Float64Array(n), py = new Float64Array(n), pz = new Float64Array(n);
    let k = 0;
    for (const name of names) {
      const pos = subCache[name]?.getAttribute("position");
      if (!pos) continue;
      const pose = subMesh[name].matrix;
      for (let i = 0; i < pos.count; i++, k++) {
        _sweepV.fromBufferAttribute(pos, i).applyMatrix4(pose).sub(center).applyQuaternion(pivot.quaternion);
        px[k] = _sweepV.x; py[k] = _sweepV.y; pz[k] = _sweepV.z;
      }
    }
    for (const p of extra) { px[k] = p.x; py[k] = p.y; pz[k] = p.z; k++; }
    return { px, py, pz, n };
  }

  // The silhouette-centred fill framing of posed vertices (see above).
  function centredFraming({ px, py, pz, n }, aspect) {
    if (n === 0) return null;
    let any = false;
    for (let i = 0; i < n && !any; i++) any = px[i] !== 0 || py[i] !== 0 || pz[i] !== 0;
    if (!any) return null;
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const tanH = tanV * aspect;
    const xs = new Float64Array(n), ys = new Float64Array(n), along = new Float64Array(n);
    return (dir) => {
      const forward = dir.clone().negate();
      const right = new THREE.Vector3().crossVectors(forward, activeCamera.up);
      if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
      right.normalize();
      const upAxis = new THREE.Vector3().crossVectors(right, forward);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, nearest = -Infinity;
      for (let i = 0; i < n; i++) {
        xs[i] = px[i] * right.x + py[i] * right.y + pz[i] * right.z;
        ys[i] = px[i] * upAxis.x + py[i] * upAxis.y + pz[i] * upAxis.z;
        along[i] = px[i] * dir.x + py[i] * dir.y + pz[i] * dir.z;
        if (xs[i] < x0) x0 = xs[i]; if (xs[i] > x1) x1 = xs[i];
        if (ys[i] < y0) y0 = ys[i]; if (ys[i] > y1) y1 = ys[i];
        if (along[i] > nearest) nearest = along[i];
      }
      // Orthographic: centre the extent exactly; the half-height that fits it.
      const orthoHalfH = Math.max((x1 - x0) / (2 * frameFill * aspect), (y1 - y0) / (2 * frameFill)) || 1;
      const orthoOffset = right.clone().multiplyScalar((x0 + x1) / 2).addScaledVector(upAxis, (y0 + y1) / 2);
      if (projectionMode === "orthographic") {
        const d = Math.max(nearest, 0) + Math.max(x1 - x0, y1 - y0) * 2 + 6;
        return { distance: d, orthoHalfH, aspect, offset: orthoOffset };
      }
      // Perspective: the projected box, the target shifted (tx, ty) in the
      // screen plane, the camera at distance d along `dir`.
      let tx = (x0 + x1) / 2, ty = (y0 + y1) / 2;
      const ext = (d) => {
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (let i = 0; i < n; i++) {
          const z = d - along[i];
          const nx = (xs[i] - tx) / (z * tanH), ny = (ys[i] - ty) / (z * tanV);
          if (nx < a0) a0 = nx; if (nx > a1) a1 = nx;
          if (ny < b0) b0 = ny; if (ny > b1) b1 = ny;
        }
        return [a0, a1, b0, b1];
      };
      const over = (d) => { const [a0, a1, b0, b1] = ext(d); return Math.max(a1 - a0, b1 - b0) / (2 * frameFill); };
      const fit = () => {
        let lo = nearest + 1e-6 * (1 + Math.abs(nearest)), hi = Math.max(lo * 2, 1);
        while (over(hi) > 1 && hi < 1e9) hi *= 2;
        for (let i = 0; i < 48; i++) {
          const mid = (lo + hi) / 2;
          if (over(mid) > 1) lo = mid; else hi = mid;
        }
        return hi;
      };
      let d = fit();
      // Recentre and refit: the shift moves each vertex's NDC by 1/depth, so a
      // few rounds converge.
      for (let round = 0; round < 8; round++) {
        const [a0, a1, b0, b1] = ext(d);
        const cx = (a0 + a1) / 2, cy = (b0 + b1) / 2;
        if (Math.abs(cx) < 1e-5 && Math.abs(cy) < 1e-5) break;
        tx += cx * d * tanH;
        ty += cy * d * tanV;
        d = fit();
      }
      return { distance: d, orthoHalfH, aspect, offset: right.multiplyScalar(tx).addScaledVector(upAxis, ty) };
    };
  }

  function fillFraming(box, names, center) {
    if (!frameFill) return null;
    const w = container.clientWidth, h = container.clientHeight;
    if (!(w > 0 && h > 0)) return null;
    const aspect = w / h;
    pivot.updateMatrix();
    if (!frameSwept) return centredFraming(posedVertices(names, center), aspect);
    // The box corners about the framing centre (no longer the box's own centre).
    let points = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      points.push(new THREE.Vector3(x, y, z).sub(center).applyQuaternion(pivot.quaternion));
    }
    if (frameSwept) {
      const radius = sweepRadius(names, center) / Math.cos(Math.PI / SWEEP_SEGMENTS);
      const ys = [Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.y))];
      points = [];
      for (let k = 0; k < SWEEP_SEGMENTS; k++) {
        const a = (2 * Math.PI * k) / SWEEP_SEGMENTS;
        for (const y of ys) points.push(new THREE.Vector3(radius * Math.cos(a), y, radius * Math.sin(a)));
      }
    }
    if (points.every((p) => p.lengthSq() === 0)) return null;
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const tanH = tanV * aspect;
    return (dir) => {
      // The camera's basis for this view direction, `up` as the controls keep it.
      const forward = dir.clone().negate();
      const right = new THREE.Vector3().crossVectors(forward, activeCamera.up);
      if (right.lengthSq() < 1e-12) right.set(1, 0, 0); // looking straight along up
      right.normalize();
      const upAxis = new THREE.Vector3().crossVectors(right, forward);
      const xs = points.map((p) => p.dot(right)), ys = points.map((p) => p.dot(upAxis)), along = points.map((p) => p.dot(dir));
      // `fill` is the projected SPAN: the larger of (projected width / viewport
      // width, projected height / viewport height). The framing centre sits at
      // the screen centre, though, and a lopsided part reaches farther one way
      // than the other — so the camera also backs off until nothing leaves the
      // viewport (|NDC| <= 1 on both axes). For a part about as symmetric as
      // its centre, the span decides alone.
      const span = (v) => Math.max(...v) - Math.min(...v);
      const reach = (v) => Math.max(...v.map(Math.abs));
      const orthoHalfH = Math.max(span(xs) / (2 * frameFill * aspect), span(ys) / (2 * frameFill), reach(xs) / aspect, reach(ys));
      // How far over budget the projection is at distance d (<= 1 fits).
      const over = (d) => {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, r = 0;
        for (let i = 0; i < points.length; i++) {
          const z = d - along[i]; // depth in front of the camera
          const nx = xs[i] / (z * tanH), ny = ys[i] / (z * tanV);
          x0 = Math.min(x0, nx); x1 = Math.max(x1, nx); y0 = Math.min(y0, ny); y1 = Math.max(y1, ny);
          r = Math.max(r, Math.abs(nx), Math.abs(ny));
        }
        return Math.max(Math.max(x1 - x0, y1 - y0) / (2 * frameFill), r); // NDC spans 2 per axis
      };
      const nearest = Math.max(...along);
      let lo = nearest + 1e-6 * (1 + Math.abs(nearest)), hi = Math.max(lo * 2, 1);
      while (over(hi) > 1 && hi < 1e9) hi *= 2;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (over(mid) > 1) lo = mid; else hi = mid;
      }
      return { distance: hi, orthoHalfH, aspect };
    };
  }

  // Show exactly the named sub-parts (from the cache). When `frame` is set, also
  // frame the camera to them — done only on the initial show and on view (tab)
  // changes, NOT on regeneration, so a user's zoom/orbit survives editing params.
  function showAssembly(visibleNames, { frame = false } = {}) {
    matchGeneration++;
    lastShown = [...visibleNames];
    for (const name of names) {
      if (visibleNames.includes(name)) {
        subMesh[name].geometry = subCache[name]; // cached geometries reused, not disposed
        subLines[name].geometry = subCache[name].userData.edges;
        applySubOpacity(name); // shown, but an active 0-override keeps it hidden
      } else {
        subMesh[name].visible = false;
        subLines[name].visible = false;
      }
    }
    if (frame) frameTo(visibleNames);
    if (!floorShown && (visibleNames.length > 0 || !getVisibleWorldBounds().isEmpty())) {
      floorShown = true;
      if (renderMode === "cad") grid.visible = cadGrid;
      revealScene();
    }
    cutaway.setVisible(effectiveVisible());
    placeFloor(); // the ground comes to the part (realistic re-renders its shadow; cel refits its plane)
    if (mat) { if (frame) settleBench(); else benchChanged(); }
    else if (contactShadow) rebuildLiveShadow(); // CAD only (a no-op in realistic)
    for (const cb of [...assemblyListeners]) {
      try { cb(); } catch (e) { console.warn("partforge: assembly listener failed", e); }
    }
  }

  // The part and its mat come in together: a short fade and a slight growth of the
  // canvas, over its own background, so neither the camera nor the scene is touched and
  // no capture can see it. CAD only: a realistic scene's backdrop is already up.
  // Started from the first frame that has the part, before that frame is painted.
  const REVEAL_MS = 350;
  let offReveal = null;
  function revealScene() {
    offReveal?.();
    offReveal = onRendered(() => {
      offReveal();
      offReveal = null;
      const el = renderer.domElement;
      if (renderMode !== "cad" || !el.animate || !(typeof reveal === "function" ? reveal() : reveal)) return;
      if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      const before = container.style.backgroundColor;
      if (scene.background) container.style.backgroundColor = `#${scene.background.getHexString()}`;
      const animation = el.animate(
        [{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }],
        { duration: REVEAL_MS, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
      );
      // A press aims at where things will be, so they are there at once.
      const finish = () => animation.finish();
      el.addEventListener("pointerdown", finish, { once: true, capture: true });
      const over = () => {
        el.removeEventListener("pointerdown", finish, { capture: true });
        container.style.backgroundColor = before;
      };
      animation.finished.then(over, over);
    });
  }

  // Re-frame whatever is currently visible (the reframe button).
  function frame() {
    frameTo(names.filter((n) => subMesh[n].visible && subCache[n]));
  }

  // Call after anything that rewrites sub-part materials out from under us.
  // The cutaway assigns mesh.material itself — the clipped clone on enable, the
  // captured original on disable, and a freshly re-cloned pair on every
  // refreshSourceMaterial (which setTheme drives) — so a live fade has to be
  // re-asserted on top or a PAUSED mid-fade part sticks at full opacity. A
  // playing animation would self-heal on its next frame; a paused one has no
  // next frame. Only the calls that reassign materials need this: flip and
  // reset move the plane and nothing else.
  function reassertLiveFades() {
    for (const n of animOpacity.keys()) applySubOpacity(n);
  }

  function setCutawayEnabled(on) {
    const result = cutaway.setEnabled(on);
    reassertLiveFades();
    return result;
  }

  // Restoring a snapshot enables the mode, so it reassigns sub-part materials
  // exactly the way setCutawayEnabled above does — and therefore has to
  // re-assert live fades for the same reason a paused mid-fade part would
  // otherwise stick at full opacity.
  function setCutawayState(state) {
    const result = cutaway.setState(state);
    reassertLiveFades();
    return result;
  }

  // The feature lines' colour and opacity for the look on screen: the theme's
  // line colour, or in cel the ink's, under the ink pass's own outlines and so
  // a step lighter (CEL.ink.kernelLineOpacity). The fade clones get the
  // colour here; their opacity is applySubOpacity's, on the same multiplier.
  const lineOpacityForMode = () => (renderMode === "cel" ? CEL.ink.kernelLineOpacity * edgeOpacity : edgeOpacity);
  // The cutaway's hatch (and its clipped line clones) take the same colour.
  const hatchInkForMode = () => (renderMode === "cel" ? CEL.ink.color : THEME[currentTheme].line);
  function syncLineLook() {
    const color = renderMode === "cel" ? CEL.ink.color : THEME[currentTheme].line;
    const opacity = lineOpacityForMode();
    lineMaterial.color.set(color);
    lineMaterial.opacity = opacity;
    lineMaterial.transparent = true; // always: the feathered edges blend
    for (const m of fadeLineMats.values()) m.color.set(color);
  }

  // Swap the scene background, grid, and edge-line colors for the given theme.
  function setTheme(mode) {
    const t = THEME[mode] ?? THEME.dark;
    // Realistic mode's backdrop belongs to the environment and its grid is off;
    // enterCad puts the theme's background back on the way out.
    // Cel's field and ground shadow have a colour per theme (celField); its ink
    // stays the look's own.
    const theme = THEME[mode] ? mode : "dark";
    if (renderMode === "cad") scene.background = cadBackground(theme);
    else if (renderMode === "cel") {
      const f = celField(theme);
      scene.background = transparent ? null : new THREE.Color(f.color);
      celGround?.setLook(f.shadow);
    }
    if (mat) mat.setTheme(theme);
    else {
      scene.remove(grid);
      grid = new THREE.GridHelper(GRID_SIZE, GRID_DIVS, t.grid[0], t.grid[1]);
      placeGrid(); // keep the floor at the bbox bottom across theme swaps
      grid.visible = renderMode === "cad" && cadGrid;
      scene.add(grid);
    }
    currentTheme = THEME[mode] ? mode : "dark";
    applyDraftLook();
    syncLineLook(); // the clones follow the theme too (cel keeps its ink)
    cutaway.setTheme(mode, hatchInkForMode()); // in cel the hatch is ink, like the feature lines
    reassertLiveFades(); // setTheme re-clones every section's materials and reassigns them
    invalidateMaterialThumbnails();
    for (const cb of [...themeListeners]) cb(currentTheme);
  }

  // `keepFloor`: the same view will be back on the mat it stands on (a slider asked for
  // a piece not built yet). Without it the stage is bare until the next showAssembly.
  function hideAssembly({ keepFloor = false } = {}) {
    matchGeneration++;
    if (mat && !keepFloor) {
      floorShown = false;
      grid.visible = false;
      disposeLiveShadow();
    }
    lastShown = [];
    for (const m of Object.values(subMesh)) m.visible = false;
    for (const l of Object.values(subLines)) l.visible = false;
    cutaway.setVisible([]);
    // A view switch to pieces not built yet comes through here with every hold
    // released, and the new view's autoplay takes one before they arrive: without
    // this they would stand on the last view's floor. Under a hold the wait is the
    // same view's (its animation switched on an unbuilt piece), and its floor stays.
    if (groundHolds.size === 0) forgetGround();
  }

  // --- resize ---------------------------------------------------------------
  // Size from the host container (not the window) so embedders control the pane.
  function resize() {
    // Parked (see setActive): the buffer is deliberately 1x1 and must stay that
    // way. iOS fires resizes constantly as the URL bar collapses, and every one
    // of them would otherwise re-allocate a full MSAA buffer for a hidden pane.
    if (!active) return;
    const w = container.clientWidth || 300, h = container.clientHeight || 150;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // Hold the ortho camera's VERTICAL extent across a resize and let the width
    // follow the aspect — the same thing the perspective camera does, so a
    // window drag never rescales the part under either projection.
    const halfH = (orthoCamera.top - orthoCamera.bottom) / 2 || 1;
    applyOrthoFrustum({ halfH, halfW: halfH * (w / h) });
    lineMaterial.resolution.set(w, h); // fat lines need the viewport size for px width
    for (const m of fadeLineMats.values()) m.resolution.set(w, h); // clones need it too
    cutaway.setViewportSize(w, h, renderer.getPixelRatio());
    requestRender(); // a resize clears the drawing buffer
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  // --- offscreen canonical-view capture -------------------------------------
  // Offscreen render of the shared scene from an arbitrary pose → JPEG data URL.
  // A separate WebGLRenderTarget + temp camera means the visible canvas and the
  // live `camera` are never touched. WebGL pixels are bottom-up, so flip on encode.
  //
  // These captures are read by a model, not shown as a thumbnail (partforge-cloud's
  // render_part_views tool feeds them straight to the agent), so they are sized and lit
  // for reading small features: 1024² is the largest square that fits Anthropic's
  // ~1.15 MP no-downscale budget, 4× MSAA keeps a thin wall from aliasing into noise,
  // and the light rig follows the camera so no view is a flat silhouette.
  const _rtSize = 1024;
  let _rt = null;
  let _capLights = null;
  // Defaults reproduce the canonical-view capture exactly (1024² cached target,
  // fov 45, quality 0.9). A custom size (captureCurrent) gets a fresh render
  // target, disposed after the read — those captures are rare, so per-call
  // allocation beats caching one target per size ever requested.
  //
  // stencilBuffer is NOT optional: cutaway masks its section caps with the
  // stencil buffer, and a WebGLRenderTarget defaults to not having one (the
  // visible canvas does, via the `stencil: true` renderer above). Without it
  // the mask silently no-ops and every cap floods its whole plane with hatch —
  // no error, live view unaffected, wrong only in the capture.
  const RT_OPTIONS = { samples: 4, stencilBuffer: true };
  // renderCurrent's frame set (`output: "canvas"`, 8-bit path): a host pulling
  // video frames asks for the same size every frame, so one target, readback
  // buffer, canvas and ImageData are kept for that width × height and replaced
  // when it changes. Released wherever _rt is (parking, dispose), and
  // FRAME_SET_IDLE_MS after the last renderCurrent (one timer, re-armed by each
  // call), since at 1080² it is about 50 MB a finished render no longer needs.
  // The returned canvas is reused by the next call — the host consumes it
  // before asking again; after an idle release the next call allocates afresh.
  const FRAME_SET_IDLE_MS = 5000;
  let _frameSet = null;
  let frameSetTimer = null;
  function clearFrameSetTimer() {
    if (frameSetTimer != null) clearTimeout(frameSetTimer);
    frameSetTimer = null;
  }
  function releaseFrameSet() {
    clearFrameSetTimer();
    _frameSet?.rt.dispose();
    _frameSet = null;
  }
  function armFrameSetRelease() {
    clearFrameSetTimer();
    if (!_frameSet) return;
    frameSetTimer = setTimeout(() => { frameSetTimer = null; releaseFrameSet(); }, FRAME_SET_IDLE_MS);
    frameSetTimer?.unref?.(); // never keeps a Node process (a test, a CLI) alive
  }
  function frameSetFor(width, height) {
    if (_frameSet && (_frameSet.width !== width || _frameSet.height !== height)) releaseFrameSet();
    if (!_frameSet) {
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d");
      const img = ctx.createImageData(width, height); // before the target: a throw here leaks nothing
      _frameSet = {
        width, height, canvas, ctx, img,
        buf: new Uint8Array(width * height * 4),
        rt: new THREE.WebGLRenderTarget(width, height, RT_OPTIONS),
      };
    }
    return _frameSet;
  }
  // Decided once per viewer, on the first realistic capture (see
  // halfFloatCaptureSupported). Two 1×1 probes, because a capture needs two
  // things of half-float: RENDERING into the exact target a capture uses (4×
  // MSAA with a stencil — a GPU can support single-sampled half-float and
  // still refuse a multisampled one, which would come back as a black capture),
  // and READING BACK, which three does from the resolved single-sampled
  // framebuffer, so the read format is asked of a plain half-float target.
  let _hdrReadback = null;
  function hdrCaptureReadback() {
    if (_hdrReadback !== null) return _hdrReadback;
    const readable = renderer.capabilities?.textureTypeReadable?.(THREE.HalfFloatType) === true;
    let readType = null, halfFloat = null;
    const gl = renderer.getContext?.();
    if (readable && typeof gl?.getParameter === "function") {
      halfFloat = gl.HALF_FLOAT;
      const complete = () => gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      const renderProbe = new THREE.WebGLRenderTarget(1, 1, { ...RT_OPTIONS, type: THREE.HalfFloatType });
      const readProbe = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
      try {
        renderer.setRenderTarget(renderProbe);
        const renderable = complete();
        renderer.setRenderTarget(readProbe);
        readType = renderable && complete() && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RGBA
          ? gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE)
          : -1;
      } catch {
        readType = -1;
      } finally {
        renderer.setRenderTarget(null);
        renderProbe.dispose();
        readProbe.dispose();
      }
    }
    _hdrReadback = halfFloatCaptureSupported({ readable, readType, halfFloat });
    if (!_hdrReadback) {
      console.warn("partforge: this device can't read back HDR renders; realistic captures are tone-mapped from 8-bit (highlights clip)");
    }
    return _hdrReadback;
  }
  //
  // `viewOffset` ({ fullWidth, fullHeight, x, y }) renders the width×height
  // output as that sub-window of a larger virtual frame — the recentred
  // showcase capture (captureCurrentFromScene). The camera's aspect is then the
  // VIRTUAL frame's, so the projection is exactly the un-offset one and the
  // output is a pixel-exact crop of what the user framed.
  //
  // `output: "canvas"` returns the 2-D canvas instead of encoding it (renderCurrent);
  // on the 8-bit path it is the reused frame set's (frameSetFor), on the HDR path a
  // fresh one, its target allocated and disposed per call as for a data URL.
  function renderOffscreen(pose,
                           { width = _rtSize, height = _rtSize, fov = 45, quality = 0.9, type = "image/jpeg",
                             projection = "perspective", orthoHalfH = 1, viewOffset, sceneBounds, output } = {},
                           renderScene = scene) {
    // A realistic LIVE scene renders HDR into a half-float target and is tone
    // mapped here (three tone-maps only the canvas path). It is lit by its
    // environment alone, so the CAD capture lights stay out of it. A throwaway
    // scene (renderMeshPayloads' thumbnails) is CAD whatever the live mode.
    // Without HDR readback it falls back to the 8-bit target and tone-maps the
    // clipped linear bytes: highlights clip, but it is still the realistic look.
    // A throwaway scene that carries an environment (renderMaterialThumbnail's
    // realistic sphere) is realistic too; renderMeshPayloads' never has one.
    const realistic = renderMode === "realistic" && (renderScene === scene || renderScene.environment != null);
    const hdr = realistic && hdrCaptureReadback();
    const frameSet = output === "canvas" && !hdr ? frameSetFor(width, height) : null;
    const cachedSize = !frameSet && !hdr && width === _rtSize && height === _rtSize;
    const rt = frameSet?.rt ?? (cachedSize
      ? (_rt = _rt ?? new THREE.WebGLRenderTarget(_rtSize, _rtSize, RT_OPTIONS))
      : new THREE.WebGLRenderTarget(width, height, hdr ? { ...RT_OPTIONS, type: THREE.HalfFloatType } : RT_OPTIONS));
    _capLights = _capLights ?? createCaptureLights(benchLit(currentTheme) ? BENCH_LOOK.lights : undefined);
    // Canonical captures never pass `projection`, so agent-facing renders and
    // the CLI stay perspective no matter what the user is looking at. Built
    // through the same helper the recentring math projects through, so the two
    // can never disagree about where a vertex lands.
    const aspect = viewOffset ? viewOffset.fullWidth / viewOffset.fullHeight : width / height;
    // `sceneBounds` encloses what this render will draw; without it the camera
    // keeps the fixed historical planes, which is right for a caller with
    // nothing to measure and wrong for a part 300 mm across.
    const cam = makeCaptureCamera(pose, {
      aspect, fov, projection, orthoHalfH, ...captureDepthRange(pose, { sceneBounds, projection }),
    });
    if (viewOffset) cam.setViewOffset(viewOffset.fullWidth, viewOffset.fullHeight, viewOffset.x, viewOffset.y, width, height);
    const { position, up, target } = pose;
    const buf = frameSet?.buf ?? (hdr ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4));
    // Swap the world-fixed key/fill for the camera-relative pair, for this one render
    // only. A DirectionalLight aims at its `target`, whose matrixWorld only updates
    // while it is in the scene graph, so both go in and both come back out.
    const { key: capKey, fill: capFill } = _capLights;
    // Restored to what they WERE, not to true: realistic mode keeps them off.
    const keyWas = liveLights.key.visible, fillWas = liveLights.fill.visible;
    // Cel lights itself (its band shader ignores scene lights), so it takes no
    // capture lights either; its key goes camera-relative for the capture
    // (prepareCelGround does the same for the live scene, and the next canvas
    // frame re-aims it world-fixed).
    const lit = !realistic && renderMode !== "cel";
    if (renderMode === "cel") restCelLight();
    if (lit) {
      const poses = captureLightPoses({ position, up, target });
      capKey.position.set(poses.key[0], poses.key[1], poses.key[2]);
      capFill.position.set(poses.fill[0], poses.fill[1], poses.fill[2]);
      for (const light of [capKey, capFill]) light.target.position.set(target[0], target[1], target[2]);
      liveLights.key.visible = false;
      liveLights.fill.visible = false;
      scene.add(capKey, capKey.target, capFill, capFill.target);
    }
    // A pick marker is transient UI feedback about a click, never part of the
    // part, so it belongs in no capture. It used to be near enough true that a
    // capture would miss one — a dot faded after 1200ms — but a HELD dot lives
    // as long as the host's UI hangs off it, so any capture taken during a pick
    // would now bake the yellow sphere into an agent-facing render or a
    // published thumbnail. Hidden HERE, at the one offscreen chokepoint, rather
    // than via canonicalCaptureHidden: captureCurrent deliberately ignores that
    // set. Only dots that were actually shown are restored, so this cannot
    // resurrect one the live canvas had hidden for its own reasons.
    // The pointer's hover highlight (selection/feature-highlight.js) is the
    // same kind of transient feedback, and it TINTS the surface under it: a
    // capture taken with the pointer resting on a part baked a translucent
    // blue wash over it (an orange PLA sample came out pink).
    const reshowFlashDots = [];
    for (const dot of [...flashDots, ...captureHidden]) if (dot.visible) { dot.visible = false; reshowFlashDots.push(dot); }
    // Fat lines (LineSegments2: part edges, their fade clones, the cutaway
    // outline) take their pixel width from material.resolution, and three's
    // LineSegments2.onBeforeRender resets that to the CANVAS viewport on every
    // draw — so a 1px edge in a 1024² capture came out 1024/canvas px wide, under
    // half a pixel on a high-DPI screen. For this render each visible line's hook
    // is a no-op and each material's resolution is the target's width × height.
    // With a viewOffset that is still width × height, not the full frame: the
    // offset projection maps just the sub-window onto clip space, and the line
    // shader converts its pixel width through clip space, so the pixels it
    // counts are the target's. Put back exactly in the finally below.
    const lineHooks = [];
    const lineRes = new Map();
    renderScene.traverseVisible((obj) => {
      if (!obj.isLineSegments2) return;
      lineHooks.push({ obj, own: Object.hasOwn(obj, "onBeforeRender"), hook: obj.onBeforeRender });
      obj.onBeforeRender = () => {};
      const m = obj.material;
      if (m?.isLineMaterial && !lineRes.has(m)) { lineRes.set(m, m.resolution.clone()); m.resolution.set(width, height); }
    });
    try {
      renderer.setRenderTarget(rt);
      renderWithBackdrop(renderScene, cam);
      // render() resolves the multisample renderbuffer into the target texture, so this
      // reads antialiased pixels.
      renderer.readRenderTargetPixels(rt, 0, 0, width, height, buf);
    } finally {
      // Never leave the user's own view unlit, pointed at the offscreen target,
      // or missing a marker the user is still looking at.
      renderer.setRenderTarget(null);
      if (lit) {
        scene.remove(capKey, capKey.target, capFill, capFill.target);
        liveLights.key.visible = keyWas;
        liveLights.fill.visible = fillWas;
      }
      for (const dot of reshowFlashDots) dot.visible = true;
      for (const { obj, own, hook } of lineHooks) { if (own) obj.onBeforeRender = hook; else delete obj.onBeforeRender; }
      for (const [m, res] of lineRes) m.resolution.copy(res);
      if (!cachedSize && !frameSet) rt.dispose();
    }
    let canvas, ctx, img;
    if (frameSet) ({ canvas, ctx, img } = frameSet);
    else {
      canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      ctx = canvas.getContext("2d");
      img = ctx.createImageData(width, height);
    }
    // Linear pixels → sRGB bytes: tone-mapped for a realistic capture, only
    // transfer-encoded for CAD (which renders LDR with no tone mapping).
    const encoded = realistic ? neutralToneMapToSrgb8(readbackToLinear(buf), renderer.toneMappingExposure) : srgbEncodeInPlace(buf);
    // flip rows (GL origin is bottom-left)
    for (let y = 0; y < height; y++) {
      const src = (height - 1 - y) * width * 4;
      img.data.set(encoded.subarray(src, src + width * 4), y * width * 4);
    }
    ctx.putImageData(img, 0, 0);
    return output === "canvas" ? canvas : canvas.toDataURL(type, quality);
  }

  // Pointer feedback excluded from EVERY offscreen render (renderOffscreen),
  // showcase captures included — unlike canonicalCaptureHidden below.
  const captureHidden = new Set();
  // The cutaway's ghost plane is its gizmo, not its section: the part as the
  // user sees it (clipped, with its hatched caps) goes into a capture, the
  // translucent plane in front of it does not. It sits between the camera and
  // everything the cut keeps, and a capture blends it in linear light, where
  // it lands several times stronger than on the canvas — the view style
  // popover's thumbnails came back with the part washed out behind a blue
  // sheet, a dark part all but gone.
  for (const obj of cutaway.captureExcluded ?? []) captureHidden.add(obj);
  function registerCaptureHidden(obj) {
    captureHidden.add(obj);
    return () => captureHidden.delete(obj);
  }

  // Objects excluded from CANONICAL captures only (agent renders must stay
  // dimension-free); captureCurrent — the user-framed showcase capture —
  // deliberately does NOT consult this set.
  const canonicalCaptureHidden = new Set();
  function registerCanonicalCaptureHidden(obj) {
    canonicalCaptureHidden.add(obj);
    return () => canonicalCaptureHidden.delete(obj);
  }

  // Sub-parts the user hid or faded, as `reveal` entries: shown as if untouched
  // for one capture pass (agent renders must never miss a piece), then put back.
  // Built and shown INSIDE a borrowed look (captureIn), never around one: a look
  // swap re-runs applySubOpacity on every sub-part, which would re-hide them.
  //
  // Accepted limitation: a mesh taken off a USER fade clone for the pass sits on
  // baseMats[n], which carries no cutaway plane, so with the cutaway enabled that
  // one piece renders unclipped in that one capture. A hidden, unfaded mesh keeps
  // whatever material it was on (the cutaway's clipped clone included), the same
  // hadFade rule applySubOpacity follows. The ground and contact shadow are not
  // re-derived for the pass either: they stay as the live view placed them.
  function revealEntries() {
    const out = [];
    for (const n of names) {
      if (!lastShown.includes(n) || !subCache[n]) continue;
      if (!isHidden(n) && userOpacityOf(n) === undefined) continue;
      const mesh = subMesh[n], lines = subLines[n];
      const fm = fadeMats.get(n), flm = fadeLineMats.get(n);
      // The fade clones are shared with the live view, so their opacities are
      // part of what the pass must put back, beside the assignments.
      const was = {
        mat: mesh.material, lmat: lines.material, vis: mesh.visible, lvis: lines.visible,
        fmOpacity: fm?.opacity, flmOpacity: flm?.opacity, layers: mesh.layers.mask,
      };
      out.push({
        object: mesh,
        show: () => {
          const staticOpacity = effectiveDisplayOf(n).opacity ?? 1;
          const { meshVisible, linesVisible, fade, inked } = subPartVisibility({
            shown: true, anim: animOpacity.get(n), user: undefined, hidden: false, renderMode, staticOpacity,
          });
          if (fade === null) {
            if (mesh.material === fadeMats.get(n)) mesh.material = baseMats[n];
            if (lines.material === fadeLineMats.get(n)) lines.material = lineMaterial;
          } else {
            const f = fadeMatFor(n); f.opacity = fade; mesh.material = f;
            const fl = fadeLineMatFor(n); fl.opacity = staticOpacity > 0 ? (fade / staticOpacity) * lineOpacityForMode() : 0; lines.material = fl;
          }
          // In the ink prepass only when drawn opaque (applySubOpacity's rule).
          if (inked) mesh.layers.enable(CEL_LAYER);
          else mesh.layers.disable(CEL_LAYER);
          mesh.visible = meshVisible; lines.visible = linesVisible && meshVisible && !deformedSubs.has(n);
        },
        restore: () => {
          const f = fadeMats.get(n), fl = fadeLineMats.get(n);
          if (f) f.opacity = was.fmOpacity ?? f.opacity;
          if (fl) fl.opacity = was.flmOpacity ?? fl.opacity;
          mesh.material = was.mat; lines.material = was.lmat; mesh.visible = was.vis; lines.visible = was.lvis;
          mesh.layers.mask = was.layers;
        },
      });
    }
    return out;
  }
  // Run `fn` with the user's hidden/faded sub-parts revealed (when `on`), and
  // put them back after — even if `fn` throws.
  function withRevealed(on, fn) {
    const reveal = on ? revealEntries() : [];
    // Only entries whose show() ran (even partly, if it threw) are put back;
    // restore() writes back values recorded before show(), so it is safe either way.
    const shown = [];
    try {
      for (const r of reveal) { shown.push(r); r.show(); }
      return fn();
    } finally { for (const r of shown) r.restore(); }
  }
  const hasVisibleBounds = () => { const b = getVisibleWorldBounds(); return !!b && !b.isEmpty(); };

  // Run one synchronous capture with the user's cutaway kept (`keep`) or lifted:
  // lifted, the whole part is drawn with no clipping, caps or outlines, and the
  // live view gets its cutaway back exactly — even if `fn` throws (cutaway.lift).
  // `look` is the look the capture draws in, and `rig` the scene when that is
  // realistic (the live one unless given). The realistic contact shadow is a
  // baked texture the cut clips, so when the capture draws the LIVE realistic
  // scene it is rendered whole for the pass and clipped again after; a borrowed
  // scene — from another mode, or another scene than the one on screen — renders
  // its own on entry (placeGround), and cel's ground shadow re-renders for every
  // capture anyway (prepareCelGround).
  function withCutaway(keep, look, fn, rig = realisticRig) {
    if (keep || !cutaway.isEnabled || !cutaway.lift) return fn();
    const liveRealistic = look === "realistic" && renderMode === "realistic" && !!realisticRig && rig === realisticRig;
    const movedAt = shadowMovedAt;
    const restore = cutaway.lift();
    try {
      if (liveRealistic) renderShadow(undefined, { force: true });
      return fn();
    } finally {
      restore();
      if (liveRealistic) { renderShadow(undefined, { force: true }); shadowMovedAt = movedAt; }
    }
  }

  // Render the canonical camera angles offscreen, framed to whatever is visible,
  // without disturbing the user's live view. Returns [{ view, dataUrl }].
  //
  // Always the CAD look, whatever the live view shows: these are the agent's
  // renders, and the editor's on-screen mode must never change what the agent
  // sees. A realistic live view lends its scene to CAD for the synchronous
  // capture and gets it back exactly (captureIn). renderViews is the one way
  // to ask for realistic canonical views. Feature lines are CAD-only, so
  // borrowing CAD for this capture draws them for free.
  //
  // `cutaway` picks what the user's cutaway does to these renders: false (the
  // default) draws the whole part, true keeps the section as the live view
  // shows it. Each entry says which it got (`cutaway`), and whether that kept
  // cut left nothing of the part to draw (`cutawayHidesPart`).
  function captureCanonicalViews(viewNames, { cutaway: keep = false } = {}) {
    if (disposed) return [];
    // Asked with the hidden pieces revealed, or a part whose every sub-part the
    // user hid would return [] instead of its render.
    if (!withRevealed(true, hasVisibleBounds)) return []; // nothing to draw: don't swap the look for it
    return withCaptureLook(() =>
      withCutaway(keep === true, "cad", () => captureIn("cad", null, () => canonicalViewsInCurrentLook(viewNames, keep === true))));
  }
  // The canonical views in whatever look the scene has right now — the body
  // both captureCanonicalViews and renderViews wrap in captureIn.
  // The user's hidden and faded sub-parts are revealed for the whole body,
  // framing included: getVisibleWorldBounds reads mesh.visible before
  // captureViewsFromScene runs (whose own `reveal` option stays for a caller
  // that frames itself).
  function canonicalViewsInCurrentLook(viewNames, keepCutaway = false) {
    return withRevealed(true, () => canonicalViewsRevealed(viewNames, keepCutaway));
  }
  function canonicalViewsRevealed(viewNames, keepCutaway) {
    const box = getVisibleWorldBounds();
    if (!box || box.isEmpty()) return [];
    const center = box.getCenter(new THREE.Vector3()).toArray();
    const size = box.getSize(new THREE.Vector3());
    // Framed like the CPU renderer frames the same views: the cad style's fit to
    // the visible geometry's WORLD positions (stylePose), so a part fills the
    // frame by its own silhouette rather than a fixed distance from its box.
    const styleBox = { min: box.min.toArray(), max: box.max.toArray() };
    const points = visibleWorldPositions();
    // What the caller is told about the cut: whether these images have it, and
    // whether it leaves none of the part (the frame is then empty, by the
    // user's cutaway and not by a fault).
    const applied = keepCutaway && !!cutaway.isEnabled;
    const cut = { cutaway: applied, cutawayHidesPart: applied && (cutaway.clipsAll?.(points) ?? false) };
    return captureViewsFromScene(viewNames, {
      poseFor: (view) => stylePose(RENDER_STYLES.cad, view, styleBox, { aspect: 1, points }).pose,
      renderer: { renderOffscreen },
      // The live camera only to save/restore its position around the pass; the
      // renders themselves pass no `projection`, so they stay perspective.
      liveCamera: activeCamera,
      grid,
      hidden: [...canonicalCaptureHidden],
      // The ENCLOSING radius the depth planes must clear (half the diagonal: the
      // box's corners, not just its faces). A realistic capture keeps
      // its ground disc, which is several part radii across, so it counts too.
      sceneBounds: (realisticRig && sceneDepthBounds()) || { center, radius: size.length() / 2 || 10 },
    }).map((shot) => ({ ...shot, ...cut }));
  }

  // One offscreen render of the user's CURRENT framing (live camera pose +
  // orbit target, live aspect) at a caller-chosen resolution — the showcase
  // capture. Returns a JPEG data URL, or null when disposed / nothing visible.
  //
  // `renderMode` picks the look. Omitted, it follows the live view (a gallery
  // "Capture from viewer" captures what the user sees). "cad" borrows CAD for
  // the synchronous capture if the live view is realistic. "realistic" from a
  // CAD view borrows the realistic look only if the current environment's
  // assets have ALREADY loaded — this call is synchronous and cannot wait for
  // them — and otherwise falls back to the live look; renderViews is the async
  // path that guarantees realistic.
  //
  // `includeHidden: true` (build sight) renders the user's hidden and faded
  // sub-parts as if untouched; omitted, the capture is what the user sees.
  //
  // `cutaway: false` draws the whole part where the user has a cutaway on;
  // omitted (or true), the capture keeps the section the user sees.
  function captureCurrent(opts) {
    // `output` is renderCurrent's; captureCurrent always answers a data URL.
    const { output: _output, ...rest } = opts ?? {};
    return captureLiveFraming(rest);
  }
  // renderCurrent: captureCurrent's capture (same look, framing, `width`/`height`
  // and `includeHidden`), answered as a 2-D canvas instead of a data URL — the
  // video-frame path. `type`/`quality` mean nothing without an encode. The canvas
  // is partforge's and the next call may draw over it (see frameSetFor).
  function renderCurrent(opts) {
    const { type: _type, quality: _quality, ...rest } = opts ?? {};
    try {
      return captureLiveFraming({ ...rest, output: "canvas" });
    } finally {
      if (!disposed) armFrameSetRelease();
    }
  }
  function captureLiveFraming(opts) {
    if (disposed) return null;
    const { renderMode: want, includeHidden = false, cutaway: keep = true, ...rest } = opts ?? {};
    if (!withRevealed(includeHidden, hasVisibleBounds)) return null;
    catchUpForCapture(want);
    // Revealed inside the capture, so inside any borrowed look (revealEntries).
    const capture = () => withRevealed(includeHidden, () => currentFramingInCurrentLook(rest));
    // A realistic look that cannot be borrowed falls back to the live one.
    const rig = want === "realistic" && renderMode !== "realistic" ? loadedRigs.get(environmentId) : null;
    const look = want === "cad" || want === "cel" || rig ? want : renderMode;
    // Pinning "cad" or asking for the hidden pieces is a host rendering for its
    // agent, which gets the shared CAD style; anything else is the user's own view.
    const inLook = want === "cad" || includeHidden ? withCaptureLook : (fn) => fn();
    return inLook(() => withCutaway(keep !== false, look, () => {
      if (want === "cad") return captureIn("cad", null, capture);
      if (want === "cel") return captureIn("cel", null, capture);
      if (rig) return captureIn("realistic", rig, capture);
      return capture();
    }));
  }
  // What a live frame refreshes and a capture would otherwise draw stale: a host
  // rendering video seeks and captures with no live frame in between (a pose-only
  // seek's whenSettled resolves in a microtask), so do the per-frame work here.
  // The cutaway's section outline re-slices only for a camera
  // (cutaway.updateForCamera, as renderFrame does), and the realistic contact
  // shadow is a baked texture that renderFrame refreshes low-res while a part
  // moves (updateMovingShadow): a pose it has not caught up with gets its
  // full-resolution render now, which serves the live look as well, so the next
  // frame need not render it again. Nothing runs with the cutaway off and no
  // stale shadow — a CAD capture does exactly what it did. `force` lets it run
  // while parked. It runs before withRevealed, so with `includeHidden: true` the
  // revealed sub-parts are drawn without their section outline or shadow.
  function catchUpForCapture(want) {
    if (cutaway.isEnabled) cutaway.updateForCamera();
    const inLiveLook = want == null || want === renderMode;
    // The workbench's shadow, for a pose no live frame has caught up with.
    if (inLiveLook && benchMovedAt != null && renderMode === "cad") {
      moveBench({ rise: false });
      renderBenchShadow();
    }
    if (inLiveLook && renderMode === "realistic" && realisticRig && shadowMovedAt != null) {
      shadowMovedAt = null;
      renderShadow(undefined, { force: true });
    }
  }
  function currentFramingInCurrentLook(opts) {
    return captureCurrentFromScene(opts, {
      renderer: { renderOffscreen },
      liveCamera: activeCamera,
      target: controls.target.toArray(),
      grid,
      maxTextureSize: renderer.capabilities?.maxTextureSize,
      // For `recenter`: the geometry that is actually in the picture. Sub-part
      // meshes only — dimension labels and section caps are overlays on them.
      meshes: Object.values(subMesh).filter((m) => m.visible),
      // For the depth planes. `hideGrid` is the capture's own default-on option,
      // so ask whether the grid will still be there when the render happens.
      sceneBounds: sceneDepthBounds({ withGrid: grid.visible && opts?.hideGrid === false }),
      projection: projectionMode,
      // Divided by zoom, because OrbitControls dollies an ortho camera with
      // `zoom` and leaves the frustum alone: the raw frustum is the un-dollied
      // framing, so a capture built from it would ignore the user's zoom.
      orthoHalfH: (orthoCamera.top - orthoCamera.bottom) / 2 / (orthoCamera.zoom || 1),
    });
  }

  // Run one synchronous capture in the `want` look, leaving the live view
  // exactly as it was — even if the capture throws. The swap and the restore
  // sit in one synchronous block, so the canvas never paints a borrowed frame,
  // and nothing is published: the live mode never changed. A parked viewer
  // still captures (offscreen work), so its shadow is rendered on demand.
  // Realistic under another scene's `rig` is a borrowed look like any other.
  function captureIn(want, rig, capture) {
    if (want === renderMode && (want !== "realistic" || rig === realisticRig)) {
      if (want === "realistic" && !active) renderShadow(undefined, { force: true });
      return capture();
    }
    const liveMode = renderMode, liveRig = realisticRig, movedAt = shadowMovedAt, ground = lastGround;
    // Each enter rolls itself back to CAD if it throws, so a failed borrow
    // leaves a CAD scene for the restore below to put the live look back on.
    try {
      if (want === "realistic") enterRealistic(rig, { live: false });
      else if (want === "cel") enterCel({ live: false });
      else enterCad({ live: false });
      return capture();
    } finally {
      // The borrowed scene's floor was placed from the bounds of the moment. Before
      // the live look goes back on: cel re-fits its plane to this record.
      lastGround = ground;
      if (liveMode === "cad") {
        enterCad({ live: false });
      } else {
        try {
          if (liveMode === "realistic") {
            enterRealistic(liveRig, { live: false, reground: false });
            shadowMovedAt = movedAt;
          } else {
            enterCel({ live: false });
          }
        } catch (e) {
          // The enter already rolled the scene back to CAD: make it the live mode.
          console.warn(`partforge: restoring the ${liveMode} view after a capture failed`, e);
          try { applyPixelRatio("cad"); } catch { /* the view is CAD either way */ }
          publishMode({ error: liveMode === "cel" ? "couldn't switch to cel" : "couldn't load realistic view" });
        }
      }
    }
  }

  // One small render of the CURRENT framing in any style, for the view style
  // popover. The live view is put back exactly (same contract as captureIn:
  // no publish, nothing persisted), whether it is CAD, or realistic in this
  // or another environment. The borrowed style brings its own feature-lines
  // visibility with it for free, since it's decided by render mode alone.
  async function renderStyleThumbnail(style, { size = 256 } = {}) {
    if (disposed) return null;
    const box = getVisibleWorldBounds();
    if (!box || box.isEmpty()) return null;
    const capture = () => currentFramingInCurrentLook({ size, quality: 0.8 });
    if (style === "cad") return captureIn("cad", null, capture);
    if (style === "cel") return captureIn("cel", null, capture);
    const id = resolveEnvironmentId(style).id;
    // Borrowed BEFORE awaiting (see releaseRig).
    const p = borrowRig(id);
    try {
      const rig = await p;
      if (disposed) return null;
      await compileRealistic(rig, { forCapture: true });
      if (disposed) return null;
      await whenTexturesSettled();
      if (disposed) return null;
      return captureIn("realistic", rig, capture);
    } finally {
      releaseRig(id, p);
    }
  }

  // A sphere in `display`'s material under the current look, for the
  // appearance card's tiles. A THROWAWAY scene (never the live one): in CAD it
  // is the flattened CAD material under the capture lights; in realistic it is
  // the physical material lit by the live rig's envMap with its tone mapping,
  // in front of the rig's own backdrop (which is what a clear material shows
  // through — three's transmission pass draws the background, and with none
  // acrylic reads as black glass). The sphere slightly overfills the frame so
  // the tile's round crop shows sphere only, never the backdrop's corners.
  // Cached per (material, colour, environment, theme, mode); null on failure.
  // The environment in the key is the rig actually LIT: setEnvironment
  // announces the new id before its rig loads, and a sphere drawn in that
  // window under the old rig must not be cached as the new one.
  const thumbKey = (display) => materialThumbs.key(
    display, (renderMode === "realistic" && realisticRig?.id) || environmentId, currentTheme, renderMode);
  async function renderMaterialThumbnail(display, { size = 96 } = {}) {
    if (disposed) return null;
    const key = thumbKey(display);
    const hit = materialThumbs.get(key);
    if (hit !== undefined) return hit;
    // Built from the key's own fields only (the preset, tinted), never the
    // sub-part's finish overrides or opacity — see thumb-cache.js.
    const look = thumbDisplay(display);
    let mat = null;
    try {
      const tmp = new THREE.Scene();
      const rig = renderMode === "realistic" ? realisticRig : null;
      if (rig) {
        mat = buildPhysicalMaterial(look, { loadTexture });
        // A textured preset (oak) would otherwise draw untextured, and be cached so.
        await whenTexturesSettled();
        // The look moved while the maps loaded: this sphere is for a key nobody
        // shows any more (the card re-renders on the change anyway).
        if (disposed || rig !== realisticRig || key !== thumbKey(display)) {
          mat.dispose();
          return null;
        }
        tmp.environment = rig.envMap;
        tmp.environmentRotation.set(0, rig.rotationY ?? 0, 0);
        tmp.background = rig.background ?? null;
        tmp.backgroundBlurriness = rig.backgroundBlurriness ?? 0;
        tmp.backgroundIntensity = rig.backgroundIntensity ?? 1;
        tmp.backgroundRotation.set(0, rig.rotationY ?? 0, 0);
        // A rig's own lights (an enclosure's overhead LED bar) belong to the
        // live scene; a fresh one of the same strength stands in from above.
        for (const l of rig.lights ?? []) {
          const d = new THREE.DirectionalLight(l.color, l.intensity);
          d.position.set(0.5, 4, 1);
          tmp.add(d, d.target);
        }
      } else {
        mat = buildCadMaterial(look, material);
        tmp.background = new THREE.Color(THEME[currentTheme].bg);
        tmp.add(createHemisphereLight());
        const { key: k, fill: f } = createCaptureLights();
        k.position.set(3, 4, 5); f.position.set(-4, 1, 5);
        tmp.add(k, k.target, f, f.target);
      }
      _thumbSphere = _thumbSphere ?? new THREE.SphereGeometry(1, 48, 32);
      tmp.add(new THREE.Mesh(_thumbSphere, mat));
      const url = renderOffscreen(
        { position: [0, 0, 3.2], up: [0, 1, 0], target: [0, 0, 0] },
        { width: size, height: size, fov: 35, quality: 0.85, sceneBounds: { center: [0, 0, 0], radius: 1.2 } },
        tmp,
      );
      materialThumbs.set(key, url);
      return url;
    } catch (e) {
      console.warn("partforge: material thumbnail failed", e);
      return null;
    } finally {
      // Never the shared CAD base (buildCadMaterial returns it for a display
      // with no appearance); the textures are loadTexture's cache, not ours.
      if (mat && mat !== material) mat.dispose();
    }
  }
  function invalidateMaterialThumbnails() { materialThumbs.clear(); }

  // Agent-facing canonical renders in a chosen appearance, whatever the live
  // view shows. CAD is exactly captureCanonicalViews (which is always CAD).
  // Realistic waits for the rig of `environment` (the live one unless given) and
  // the capture's shader programs, then borrows that look for the synchronous
  // capture only if the live view is not already showing it. A rig that fails
  // to load rejects rather than silently returning CAD images. Feature lines
  // are CAD-only, so borrowing the realistic look draws without them for free.
  // `cutaway` is captureCanonicalViews': false (the default) draws the whole
  // part, true keeps the user's section.
  async function renderViews(viewNames, { renderMode: want = "cad", cutaway: keepCutaway = false, environment = environmentId } = {}) {
    if (disposed) return [];
    const keep = keepCutaway === true;
    if (want === "cel") {
      await compileCel();
      if (disposed) return [];
      return withCutaway(keep, "cel", () => captureIn("cel", null, () => canonicalViewsInCurrentLook(viewNames, keep)));
    }
    if (want !== "realistic") return captureCanonicalViews(viewNames, { cutaway: keep });
    // Borrowed like a thumbnail's rig, so a thumbnail of the same environment
    // finishing first cannot dispose it mid-capture (and, in CAD, it is freed
    // once this is done, unless it has been on screen).
    const id = resolveEnvironmentId(environment).id;
    const p = borrowRig(id);
    try {
      const rig = await p;
      if (disposed) return [];
      await compileRealistic(rig, { forCapture: true });
      if (disposed) return [];
      await whenTexturesSettled();
      if (disposed) return [];
      return withCutaway(keep, "realistic", () => captureIn("realistic", rig, () => canonicalViewsInCurrentLook(viewNames, keep)), rig);
    } finally {
      releaseRig(id, p);
    }
  }

  // Offscreen render of an arbitrary mesh set (a non-active view), for thumbnails.
  // Assembles a THROWAWAY scene mirroring the live pivot convention, frames it from a
  // canonical angle (fitted to the payloads' geometry), renders through the parameterized renderOffscreen, and disposes
  // everything. Never touches the live scene, camera, subMesh, or subCache. The scene
  // renders the `thumbnail` style unless `style` says otherwise (the style's
  // background unless `background` says otherwise; `null` = no background, the
  // renderer's clear colour). `payloads` is the worker's [{name, positions, normals,
  // indices, …}] array — placement is already baked into shared-frame coords, so
  // meshes are NOT recentred. A payload may carry its own `display` block, which
  // its material is built from instead of the sub-part named `name`'s.
  function renderMeshPayloads(payloads, opts) {
    return withCaptureLook(() => renderPayloads(payloads, opts)); // the shared material's own values
  }
  function renderPayloads(payloads, { angle = "iso", size = 640, quality = 0.8, background, style = "thumbnail" } = {}) {
    if (disposed) return null; // same guard as captureCurrent/captureCanonicalViews — never touch a torn-down renderer
    const st = getRenderStyle(style);
    const tmpScene = new THREE.Scene();
    // Deliberately the throwaway scene's own background, never the live one's:
    // this must not follow the viewer theme (see THUMBNAIL_BG) and must not
    // reach the live-scene captures, which correctly do follow it.
    tmpScene.background = thumbnailBackground(background === undefined ? st.background : background);
    const tmpPivot = new THREE.Group();
    tmpPivot.rotation.x = -Math.PI / 2; // model Z (CAD up) -> vertical, same as live pivot
    tmpScene.add(tmpPivot);

    const built = [];
    for (const payload of payloads) {
      const geo = buildGeometry(payload); // shared-frame coords, NOT recentred
      // A payload's own `display` (a declared line's tube: a `line:` name is no
      // sub-part's) wins over the sub-part's.
      const mesh = new THREE.Mesh(geo, payload.display ? buildCadMaterial(payload.display, material) : materialFor(payload.name));
      tmpPivot.add(mesh);
      built.push(mesh);
    }

    // Frame in WORLD space, AFTER the pivot rotation. The meshes are built in model
    // coords but rendered rotated by tmpPivot, so a model-space bbox centre would aim
    // the camera at the wrong point — an off-origin part would render off-centre or blank.
    tmpPivot.updateMatrixWorld(true);
    const b3 = new THREE.Box3().setFromObject(tmpPivot);
    const box = b3.isEmpty() ? null : { min: b3.min.toArray(), max: b3.max.toArray() };
    // The same world positions frame the view (fit to the geometry, not its box)
    // and cast the contact shadow below.
    const worldPositions = payloads.map((p) => modelToWorld(p.positions));
    const points = new Float32Array(worldPositions.reduce((n, a) => n + a.length, 0));
    worldPositions.reduce((o, a) => { points.set(a, o); return o + a.length; }, 0);
    // `size` is the long (width) edge; the style's aspect (the thumbnail's 4:3
    // card shape) sets the height, and the fit frames for that same aspect.
    const width = size;
    const height = Math.max(1, Math.round(size / (st.camera.aspect ?? 1)));
    const { pose, fov, sceneBounds } = stylePose(st, angle, box, { aspect: width / height, points });

    // Light the throwaway scene ourselves: renderOffscreen's own key/fill (and the
    // persistent hemisphere) live in the LIVE scene, which is never rendered here — so
    // without our own ambient + camera-relative key/fill it comes back near-black.
    const hemi = createHemisphereLight(st.lights);
    const capLights = createCaptureLights(st.lights);
    const poses = captureLightPoses(pose, st.lights);
    capLights.key.position.set(poses.key[0], poses.key[1], poses.key[2]);
    capLights.fill.position.set(poses.fill[0], poses.fill[1], poses.fill[2]);
    for (const light of [capLights.key, capLights.fill]) {
      light.target.position.set(pose.target[0], pose.target[1], pose.target[2]);
    }
    tmpScene.add(hemi, capLights.key, capLights.key.target, capLights.fill, capLights.fill.target);

    // Feature-edge lines, so the thumbnail carries the same hole/seam/chamfer outlines the
    // live viewer shows. A dedicated LineMaterial in the style's colour and width
    // (renderOffscreen sizes its resolution to the target, as for every capture); added
    // after framing so it can't perturb the bbox.
    const lineMat = smoothLineMaterial(new LineMaterial({ color: st.edges.color, linewidth: st.edges.widthPx, opacity: st.edges.opacity }));
    for (const mesh of built) {
      const edges = mesh.geometry.userData.edges;
      if (!edges) continue;
      tmpPivot.add(new LineSegments2(edges, lineMat));
    }

    // The product shot's contact shadow, the same mask the CPU renderer samples.
    // Only from above: a camera under the floor would see the shadow's underside.
    let shadowPlane = null;
    if (st.shadow && box && pose.position[1] > box.min[1]) {
      const worldMeshes = payloads.map((p, i) => ({ positions: worldPositions[i], indices: p.indices }));
      const mask = contactShadowMask(worldMeshes, box, st.shadow);
      if (mask) { shadowPlane = buildContactShadowPlane(mask, st.shadow); tmpScene.add(shadowPlane); }
    }

    try {
      // fov comes from the PERSPECTIVE camera, deliberately, not from whichever
      // camera is live: thumbnails are canonical captures and stay perspective
      // whichever projection is live. The fit (stylePose) solves its distance
      // for the style's own fov, and the render must use that same fov.
      return renderOffscreen(
        pose,
        // The throwaway scene holds these meshes and nothing else — no grid, no
        // gizmo — so its own bounds are the whole of what the planes must hold.
        { width, height, fov, quality, sceneBounds },
        tmpScene,
      );
    } finally {
      for (const mesh of built) {
        mesh.geometry.userData.edges?.dispose();
        mesh.geometry.dispose();
        if (mesh.material !== material) mesh.material.dispose(); // clone only — never the shared singleton
      }
      lineMat.dispose();
      if (shadowPlane) { shadowPlane.geometry.dispose(); shadowPlane.material.alphaMap.dispose(); shadowPlane.material.dispose(); }
      hemi.dispose?.();
      capLights.key.dispose?.();
      capLights.fill.dispose?.();
    }
  }

  // --- the environment backdrop under an orthographic camera ---------------
  // three draws a texture `scene.background` (the realistic environment photo)
  // as a unit box around the camera, projected through the camera's own
  // projection (WebGLBackground + the backgroundCube shader). Under a
  // PerspectiveCamera that box fills the frame; under an OrthographicCamera it
  // projects to a one-unit square in a frustum tens of millimetres wide or
  // more — a speck behind the part — so an ortho face view (the view cube
  // settles into one) lost its whole backdrop to the clear colour, on the
  // canvas and in every capture of that framing. So under ortho the backdrop is
  // its own pass: three's own background draw (same PMREM, blur, intensity,
  // rotation) through a perspective camera with the ortho camera's orientation
  // and the live perspective camera's fov, then the scene through the ortho
  // camera on top, clearing depth and stencil but not colour. The backdrop is
  // exactly what perspective shows looking the same way. A colour background
  // (CAD) clears the same under either projection and keeps the one pass.
  // Residual: a transmissive material in the scene pass refracts the clear
  // colour rather than the environment (its transmission pass reads
  // scene.background, which is null for that pass) — under ortho only.
  const _backdropCam = new THREE.PerspectiveCamera(45, 1, 0.1, 10);
  const _backdropScene = new THREE.Scene();
  function renderWithBackdrop(renderScene, cam) {
    if (renderMode === "cel" && renderScene === scene && celGround) prepareCelGround(cam);
    const background = renderScene.background;
    if (!cam.isOrthographicCamera || !background?.isTexture) {
      renderer.render(renderScene, cam);
      renderCelInk(renderScene, cam);
      return;
    }
    cam.updateMatrixWorld();
    cam.matrixWorld.decompose(_backdropCam.position, _backdropCam.quaternion, _backdropCam.scale);
    _backdropCam.up.copy(cam.up);
    _backdropCam.fov = camera.fov;
    _backdropCam.aspect = (cam.right - cam.left) / (cam.top - cam.bottom) || 1;
    // A recentred capture renders a sub-window of a larger frame: the backdrop
    // is cropped the same way, so it lines up with the scene pass.
    if (cam.view?.enabled) {
      const { fullWidth, fullHeight, offsetX, offsetY, width, height } = cam.view;
      _backdropCam.setViewOffset(fullWidth, fullHeight, offsetX, offsetY, width, height);
    } else {
      _backdropCam.clearViewOffset();
    }
    _backdropCam.updateProjectionMatrix();
    _backdropCam.updateMatrixWorld(true);
    _backdropScene.background = background;
    _backdropScene.backgroundBlurriness = renderScene.backgroundBlurriness;
    _backdropScene.backgroundIntensity = renderScene.backgroundIntensity;
    _backdropScene.backgroundRotation.copy(renderScene.backgroundRotation);
    const clearColorWas = renderer.autoClearColor;
    try {
      renderer.render(_backdropScene, _backdropCam);
      renderScene.background = null;
      renderer.autoClearColor = false;
      renderer.render(renderScene, cam);
    } finally {
      renderScene.background = background;
      renderer.autoClearColor = clearColorWas;
      _backdropScene.background = null; // hold no reference to a rig's texture
    }
    renderCelInk(renderScene, cam);
  }
  // Cel's outlines and field dots, composited into whatever target is bound
  // (the canvas, or a capture's). The ink is sized in device pixels: the
  // canvas's ratio live, and for a capture its size over an 800 px reference,
  // so a large capture's lines are no thinner, relative to the frame, than
  // the screen's. Only the live scene: a throwaway one is CAD.
  const _inkClipPlane = new THREE.Plane();
  function renderCelInk(renderScene, cam) {
    if (renderMode !== "cel" || renderScene !== scene || !celInk) return;
    const bound = renderer.getRenderTarget();
    const pixelScale = bound === null ? renderer.getPixelRatio() : Math.max(1, Math.max(bound.width, bound.height) / 800);
    const plane = cutaway.getPlane?.(_inkClipPlane) ?? null;
    celInk.render(renderer, scene, cam, {
      pixelScale,
      field: transparent ? null : { ...celFieldNow(), dots: true },
      clippingPlanes: plane ? [plane] : [],
    });
  }

  // --- render loop ----------------------------------------------------------
  // The tween is applied after controls.update() so the cue wins the frame, and
  // the frame listeners run before render so a playback frame draws its own pose.
  let lastFrameTime = null;
  function renderFrame(time) {
    const dt = lastFrameTime == null ? 0 : Math.min(0.1, (time - lastFrameTime) / 1000);
    lastFrameTime = time;
    controls.update(); // fires "change" (→ requestRender) while the camera moves, damping included
    const tw = camTween.update(dt);
    if (tw) {
      activeCamera.position.fromArray(tw.position);
      controls.target.fromArray(tw.target);
      requestRender();
    }
    checkAutoProjection();
    // Per-listener guard, because three re-arms requestAnimationFrame only AFTER
    // this callback returns (WebGLAnimation.onAnimationFrame): a listener that
    // throws would stop the rAF chain outright and freeze the viewer for good, not
    // just skip a frame. Containment belongs here rather than in every subscriber.
    for (const cb of [...frameListeners]) {
      try { cb(dt); } catch (e) { console.warn("partforge: frame listener failed", e); }
    }
    updateMovingShadow(); // after the listeners, so it sees this frame's poses
    followBench();
    // Nothing asked for a frame: the canvas keeps showing the last one.
    if (!renderRequested && performance.now() >= renderUntil) return;
    renderRequested = false;
    drawLive();
    for (const cb of [...renderedListeners]) {
      try { cb(); } catch (e) { console.warn("partforge: rendered listener failed", e); }
    }
  }
  function drawLive() {
    // After the frame listeners, before anything reads the camera to draw with:
    // a playback frame may have moved sub-parts or the camera itself, and both
    // change where the planes belong.
    updateDepthRange();
    if (cutaway.isEnabled) cutaway.updateForCamera();
    // Re-size the pick markers against the pose this frame will actually draw:
    // a dot is only alive for about a second, but orbiting or zooming inside
    // that second must not resize it.
    for (const dot of flashDots) scaleFlashDot(dot);
    // …and re-project the held one, so a host anchored to it follows the
    // camera. Change-gated: a still camera publishes nothing.
    if (anchorDot) {
      const next = projectPoint([anchorDot.position.x, anchorDot.position.y, anchorDot.position.z]);
      if (anchorMoved(lastAnchor, next)) publishAnchor(next);
    }
    renderWithBackdrop(scene, activeCamera);
    cutaway.renderOverlay(renderer, activeCamera);
  }
  renderer.setAnimationLoop(renderFrame);

  // The live canvas as it is now, floor and all, copied to a canvas of the caller's own.
  // Drawn again first: the drawing buffer does not outlive the task that drew it. Null
  // when there is no part on the stage, or the viewer is parked.
  function snapshotLive() {
    if (disposed || !active || lastShown.length === 0) return null;
    drawLive();
    const from = renderer.domElement, copy = document.createElement("canvas");
    copy.width = from.width;
    copy.height = from.height;
    const ctx = copy.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(from, 0, 0);
    return copy;
  }

  // --- active / parked ------------------------------------------------------
  // For a host that HIDES the viewer without unmounting it. partforge's own
  // narrow layout uses `display: none` on the stage, which zeroes clientWidth
  // and lets the ResizeObserver above collapse the buffer for free. An embedder
  // that cannot do that — partforge-cloud's phone tab bar uses
  // `visibility: hidden`, because the canvas has to keep its size for build
  // screenshots — gets no such signal: the full-resolution MSAA drawing buffer
  // stays resident and this loop keeps rendering the scene at 60fps behind an
  // invisible pane. On an iPhone that is tens of megabytes and
  // continuous GPU work nobody can see, so the host has to say so explicitly.
  //
  // Parking stops the loop and releases the drawing buffer. `setSize(1, 1,
  // false)` leaves the canvas element's CSS box alone, so the host's layout
  // does not move and the pane can be revealed again without a reflow.
  function setActive(next) {
    const want = next !== false;
    if (disposed || want === active) return;
    active = want;
    if (!active) {
      renderer.setAnimationLoop(null);
      renderer.setSize(1, 1, false);
      // The cached 1024² 4x-MSAA + stencil capture target is the other large
      // allocation here — on a phone it is comparable to the canvas itself, so
      // parking that kept it would leave half the memory behind. Dropping it
      // costs one re-allocation on the next capture, which a parked viewer
      // barely notices: the cache only ever hits on an exactly-square request,
      // and a phone's capture aspect is not square, so those captures were
      // allocating per call regardless.
      _rt?.dispose();
      _rt = null;
      releaseFrameSet(); // renderCurrent's reused target: the same kind of allocation
      return;
    }
    resize(); // rebuild the buffer at whatever size the container is now
    // A parked viewer renders no contact shadow (placeGround skips it), so a
    // regen while hidden left it stale.
    placeFloor();
    lastFrameTime = null; // parked time is not elapsed time — no dt jump on unpark
    renderer.setAnimationLoop(renderFrame);
  }

  // --- context loss ---------------------------------------------------------
  // Losing the WebGL context is how a memory-starved phone tells you it gave
  // up. With no handler the canvas just freezes, indistinguishable from a hang,
  // and three never re-initialises. preventDefault() is what makes the loss
  // recoverable (three's own listener re-uploads on restore); the subscribers
  // let an embedder surface it instead of showing a dead rectangle.
  const contextLostListeners = new Set();
  // Input on the stage: hover highlights, measure dims, cutaway gizmo hover and
  // drag all react to it, some a frame or two later — draw through the grace.
  const INPUT_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointerleave", "pointercancel", "wheel"];
  const onStageInput = () => requestRender(INPUT_GRACE_MS);
  for (const type of INPUT_EVENTS) container.addEventListener(type, onStageInput, { capture: true, passive: true });
  const onKeyInput = () => requestRender(INPUT_GRACE_MS);
  window.addEventListener("keydown", onKeyInput, { capture: true, passive: true });
  window.addEventListener("keyup", onKeyInput, { capture: true, passive: true });
  // A restored context has re-uploaded everything but drawn nothing, and a
  // returning tab may have had its drawing buffer discarded.
  const onRedrawNeeded = () => requestRender();
  // A restored context also lost the cel ground's shadow map, which cel only
  // re-renders when told to.
  const onContextRestored = () => { celGround?.invalidate(); requestRender(); };
  renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);
  document.addEventListener("visibilitychange", onRedrawNeeded);

  const onContextLostEvent = (event) => {
    event.preventDefault();
    for (const listener of [...contextLostListeners]) listener();
  };
  renderer.domElement.addEventListener("webglcontextlost", onContextLostEvent);
  function onContextLost(listener) {
    contextLostListeners.add(listener);
    return () => contextLostListeners.delete(listener);
  }

  // --- camera state (read/write for persistence; mount.js owns storage) -------
  // Under ortho, `pos` is the PERSPECTIVE-EQUIVALENT position: same view
  // direction, at the distance whose perspective frame shows what the ortho
  // frustum shows now (halfH / zoom — setProjection's own conversion). An
  // ortho zoom never moves the camera, so the raw position would carry none of
  // it, and setCameraState — which re-derives the frustum from the distance at
  // zoom 1 — would bring a remount back at the unzoomed size. Every reader of
  // this state (viewerState's carry-over, the reload-persisted camera) means
  // "what the user was looking at", so they all want the equivalent. The live
  // ortho camera's own position is viewer.camera.position.
  function getCameraState() {
    const t = controls.target;
    if (projectionMode === "orthographic") {
      const offset = activeCamera.position.clone().sub(t);
      if (offset.lengthSq() > 0) {
        const d = orthoEquivalentDistance();
        const p = offset.normalize().multiplyScalar(d).add(t);
        return { pos: [p.x, p.y, p.z], target: [t.x, t.y, t.z] };
      }
    }
    return {
      pos: [activeCamera.position.x, activeCamera.position.y, activeCamera.position.z],
      target: [t.x, t.y, t.z],
    };
  }
  function setCameraState({ pos, target }) {
    activeCamera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
    // A saved pose carries an implied FRAMING, so the ortho frustum has to be
    // re-derived from the restored distance. Without it, a remount in ortho comes
    // back at the wrong zoom: the projection is restored during mount setup,
    // while the camera is restored much later (showView, on the first accepted
    // build), so the frustum would stay sized for wherever the camera happened
    // to start. Done here rather than at the mount's call site so every caller
    // is fixed, including a host that restores a pose itself.
    //
    // Deliberately NOT done DURING a tweenCameraTo: an animation camera cue
    // means "look from this direction", not "reframe". Under ortho the camera's
    // distance has no effect on apparent size anyway, so re-deriving there would
    // silently re-zoom the part — and mid-tween, on every frame of one. A caller
    // that really does mean "refit" opts in with `{ refit: true }`, which runs
    // this same sync exactly once, on the tween's completion; the view cube's
    // clicks are the only callers that do.
    if (projectionMode === "orthographic") {
      // A placed pose is not a rotation, so it re-arms rather than exits — as
      // long as it is still a face view. Orthographic only ever holds on one
      // (the projection is automatic), so a pose off every axis — an old
      // stored state, a host restoring a free-orbit pose — comes back in
      // perspective: from the frustum just synced to this distance, a lossless
      // round trip.
      syncOrthoToPerspectiveFraming();
      const dir = activeCamera.position.clone().sub(controls.target);
      if (isFaceAligned(dir.toArray())) orthoAxis = dir;
      else setProjection("perspective");
    }
  }
  function onCameraEnd(cb) { controls.addEventListener("end", cb); }

  // Transient marker at a world-space point — visual confirmation of a pick.
  //
  // Two things keep it visible where it used to disappear. It is ordered above
  // every band the cutaway raises its surfaces, edges and outlines into (a
  // section view moves them past 1,000,000, so the old fixed 999 was painted
  // over by the very geometry the marker sat on — and `depthTest: false` means
  // no depth is written either, so nothing behind it survives the overdraw).
  // And it is `transparent`, which puts it in the pass three draws LAST: a
  // translucent part puts the cutaway's caps in the transparent list, where an
  // opaque marker is already behind whatever its render order.
  //
  // The sphere is a UNIT sphere scaled per frame (see below) so it reads as a
  // constant handful of CSS pixels instead of a fixed millimetre size.
  const _flashWorld = new THREE.Vector3();
  const FLASH_RENDER_ORDER = CUTAWAY_OVERLAY_RENDER_ORDER + 1;
  const flashTimers = new Set();
  const flashDots = new Set();
  // The subset that will not fade. A HELD marker outlives the pick that made
  // it, because the host has hung something off it — see holdFlashPoint.
  const heldDots = new Set();
  let lastFlashed = null;   // the newest marker, which is what hold() holds
  let anchorDot = null;     // the held marker the anchor stream follows
  let lastAnchor = null;
  const anchorListeners = new Set();
  const flashGeometry = new THREE.SphereGeometry(1, 16, 12);
  const flashViewport = new THREE.Vector2();

  function scaleFlashDot(dot) {
    renderer.getSize(flashViewport); // CSS px, which is what a pixel radius means
    dot.scale.setScalar(flashWorldRadius(activeCamera, dot.position, flashViewport.y));
  }

  function projectPoint(world) {
    renderer.getSize(flashViewport);
    _flashWorld.set(world[0], world[1], world[2]);
    return projectToScreen(activeCamera, _flashWorld, flashViewport.x, flashViewport.y);
  }

  function publishAnchor(anchor) {
    lastAnchor = anchor;
    // A throwing subscriber must not stop the render loop or the other
    // subscribers — same containment the frame listeners get.
    for (const cb of [...anchorListeners]) {
      try { cb(anchor); } catch (e) { console.warn("partforge: anchor listener failed", e); }
    }
  }

  function dropFlashDot(dot) {
    requestRender();
    scene.remove(dot);
    dot.material.dispose(); // the geometry is shared and freed in dispose()
    flashDots.delete(dot);
    heldDots.delete(dot);
    if (lastFlashed === dot) lastFlashed = null;
  }

  function flashPoint(world) {
    const dot = new THREE.Mesh(
      flashGeometry,
      new THREE.MeshBasicMaterial({
        color: 0xffcc33, depthTest: false, depthWrite: false, transparent: true,
      })
    );
    dot.renderOrder = FLASH_RENDER_ORDER;
    dot.position.set(world[0], world[1], world[2]);
    scaleFlashDot(dot); // sized before its first frame, not one frame late
    scene.add(dot);
    flashDots.add(dot);
    lastFlashed = dot;
    const t = setTimeout(() => {
      flashTimers.delete(t);
      dot.userData.fadeTimer = null;
      dropFlashDot(dot);
    }, 1200);
    dot.userData.fadeTimer = t;
    flashTimers.add(t);
  }

  // Keep the newest marker on screen until released. Earlier held markers stay
  // held: picking a second spot should light both, and one release() clears
  // them together. The anchor stream follows the newest, which is the one a
  // host's own UI is anchored to.
  function holdFlashPoint() {
    if (!lastFlashed) return false;
    const dot = lastFlashed;
    if (dot.userData.fadeTimer) {
      clearTimeout(dot.userData.fadeTimer);
      flashTimers.delete(dot.userData.fadeTimer);
      dot.userData.fadeTimer = null;
    }
    heldDots.add(dot);
    anchorDot = dot;
    publishAnchor(projectPoint([dot.position.x, dot.position.y, dot.position.z]));
    return true;
  }

  function releaseFlashPoints() {
    if (heldDots.size === 0 && !anchorDot) return;
    for (const dot of [...heldDots]) dropFlashDot(dot);
    anchorDot = null;
    publishAnchor(null);
  }

  // The world position of the held marker the anchor stream follows, so a host
  // (mount's selection carry) can put the same marker back after a remount.
  function getHeldAnchorPoint() {
    return anchorDot ? [anchorDot.position.x, anchorDot.position.y, anchorDot.position.z] : null;
  }

  function onFlashAnchorChange(cb) {
    // The `disposed` half is the same guard cutaway's onHandleHoverChange takes,
    // and for the same two reasons: a subscribe racing teardown (effect-cleanup
    // ordering, a StrictMode remount) would otherwise be handed an anchor for a
    // dot no longer in the scene, and would re-populate a listener set that
    // dispose() will never clear again — retaining the embedder's closure.
    if (disposed || typeof cb !== "function") return () => {};
    anchorListeners.add(cb);
    cb(lastAnchor); // current state on subscribe, like onCutawayHandleHover
    return () => anchorListeners.delete(cb);
  }

  // Full teardown: render loop, observers, controls, timers, GPU resources, DOM.
  // Idempotent. Cached sub-part geometries and their edge lines are freed; the
  // shared and per-part cloned materials tolerate double-dispose.
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    ro.disconnect();
    renderer.setAnimationLoop(null);
    // Embedder callbacks must not outlive teardown — a disposed viewer has no
    // context left to lose, and a surviving listener would keep the embedder's
    // closure (and whatever it captured) alive.
    renderer.domElement.removeEventListener("webglcontextlost", onContextLostEvent);
    for (const type of INPUT_EVENTS) container.removeEventListener(type, onStageInput, { capture: true });
    window.removeEventListener("keydown", onKeyInput, { capture: true });
    window.removeEventListener("keyup", onKeyInput, { capture: true });
    renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
    document.removeEventListener("visibilitychange", onRedrawNeeded);
    contextLostListeners.clear();
    controls.removeEventListener("start", onControlsStart);
    cameraStartListeners.clear();
    frameListeners.clear();
    renderedListeners.clear();
    assemblyListeners.clear();
    themeListeners.clear();
    projectionListeners.clear();
    displayListeners.clear();
    displayOverrides.clear();
    canonicalCaptureHidden.clear();
    camTween.cancel();
    controls.dispose();
    disposeTouchGuard();
    for (const t of flashTimers) clearTimeout(t);
    flashTimers.clear();
    // A dot whose timer was just cancelled — or one held indefinitely — still
    // holds its own material; the sphere geometry is shared and freed once.
    for (const dot of flashDots) { scene.remove(dot); dot.material.dispose(); }
    flashDots.clear();
    heldDots.clear();
    lastFlashed = null;
    anchorDot = null;
    lastAnchor = null;
    anchorListeners.clear();
    flashGeometry.dispose();
    _thumbSphere?.dispose();
    materialThumbs.clear();
    cutaway.dispose();
    for (const n of names) {
      const g = subCache[n];
      if (g) { g.userData.edges?.dispose(); g.dispose(); subCache[n] = null; }
      // cadMats[n], not subMesh[n].material: an active fade override has swapped
      // the mesh onto a clone, and the base material would otherwise leak. Not
      // baseMats[n] either — in realistic mode that is a physical material,
      // freed with the rest of them in disposeRealistic below.
      cadMats[n]?.dispose();
      subMesh[n].geometry?.dispose(); // the initial empty BufferGeometry, if never replaced
    }
    // Hand the fade clones back before freeing them. cutaway.dispose() above has
    // already restored their original clippingPlanes and emptied its registry,
    // so these unregister closures find no entry and return without touching a
    // disposed cutaway. They still earn their place: they release this map's
    // hold on the registry's unregister closures rather than leaving it to GC.
    for (const off of fadeUnregisters.values()) off();
    fadeUnregisters.clear();
    for (const m of fadeMats.values()) m.dispose();
    for (const m of fadeLineMats.values()) m.dispose();
    fadeMats.clear();
    fadeLineMats.clear();
    disposeRealistic();
    for (const m of celMats.values()) m.dispose();
    celMats.clear();
    celInk?.dispose();
    celInk = null;
    celGround?.dispose();
    celGround = null;
    disposeLiveShadow();
    material.dispose();
    lineMaterial.dispose();
    if (mat) mat.dispose();
    else { grid.geometry.dispose(); grid.material.dispose(); }
    _rt?.dispose();
    releaseFrameSet();
    renderer.dispose();
    renderer.domElement.remove();
  }

  return withRenderRequests({
    requestRender,
    showAssembly,
    hideAssembly,
    forgetGround,
    setSubGeometry,
    setSubVertices,
    setSubPose,
    setSubPartOpacity,
    getSubPartOpacity,
    setSubPartDisplay,
    getSubPartDisplayState,
    getDisplayOverrides,
    clearSubPartDisplay,
    onDisplayChange,
    effectiveDisplayOf,
    clearSubPartOpacities,
    hasSubMesh,
    subTriangles,
    getSubMeshPayload,
    getMorphTarget,
    getSubOrigins,
    getSubBounds,
    getSubMeshLocal,
    frame,
    captureCanonicalViews,
    captureCurrent,
    renderCurrent,
    snapshotLive,
    renderMeshPayloads,
    renderViews,
    renderStyleThumbnail,
    renderMaterialThumbnail,
    invalidateMaterialThumbnails,
    onFrame,
    onRendered,
    onAssemblyChange: (cb) => { assemblyListeners.add(cb); return () => assemblyListeners.delete(cb); },
    tweenCameraTo,
    getCameraCue,
    cuePose,
    jumpCameraTo,
    holdGround,
    isGroundHeld,
    cancelCameraTween,
    orbitBy,
    onCameraStart,
    setActive,
    onContextLost,
    setTheme,
    // The unit the mat is ruled in ("mm" | "in"); nothing to do without one.
    setFloorUnits(u) { mat?.setUnits(u === "in" ? "in" : "mm"); },
    onThemeChange,
    getTheme: () => currentTheme,
    getCameraState,
    setCameraState,
    onCameraEnd,
    // A GETTER, not a value: the active camera changes when the projection is
    // swapped, and every consumer (measure/dim3-scene.js, selection/raycast.js,
    // annotate/annotate-mode.js, measure/measure-mode.js) reads viewer.camera
    // fresh at call time — so this is transparent to all of them.
    get camera() { return activeCamera; },
    setProjection,
    getProjection: () => projectionMode,
    onProjectionChange,
    domElement: renderer.domElement,
    // The OrbitControls themselves, for a mode that must take a press away from
    // orbit (pose mode; cutaway gets them at construction). One instance for the
    // viewer's life: a projection swap re-targets it, never replaces it.
    orbitControls: controls,
    _subMeshes: subMesh,
    addDisplayObject,
    __subMesh: (n) => subMesh[n],   // test hooks (cf. attachAnimationControls' __viewer)
    __subLines: (n) => subLines[n],
    // Test hook (scripts/check-pose.mjs): the realistic floor as placed — the
    // ground object's position and scale and the last placement — or null in CAD.
    __ground: () => (realisticRig ? {
      position: realisticRig.ground.position.toArray(),
      scale: realisticRig.ground.scale.toArray(),
      placed: lastGround ? { ...lastGround } : null,
    } : null),
    flashPoint,
    projectPoint,
    holdFlashPoint,
    releaseFlashPoints,
    getHeldAnchorPoint,
    onFlashAnchorChange,
    cutawaySupported: () => cutaway.isSupported,
    cutawayEnabled: () => cutaway.isEnabled,
    setCutawayEnabled,
    // Carry the slice across a remount — see cutaway.js's getState/setState.
    getCutawayState: cutaway.getState,
    setCutawayState,
    flipCutaway: cutaway.flip,
    resetCutaway: cutaway.reset,
    isWorldPointVisible: cutaway.isPointVisible,
    getCutawayPlane: cutaway.getPlane,
    registerCutawayMaterial: cutaway.registerClippableMaterial,
    registerCanonicalCaptureHidden,
    registerCaptureHidden,
    onCutawayHandleHover: cutaway.onHandleHoverChange,
    // The section changed: on, off, or the plane moved. Listener gets no args.
    onCutawayChange: cutaway.onChange,
    setRenderMode,
    getRenderMode: () => renderMode,
    onRenderModeChange: (cb) => { modeListeners.add(cb); return () => modeListeners.delete(cb); },
    setEnvironment,
    setLook,
    recordEnvironment,
    getEnvironment: () => environmentId,
    // Whether the environment was named through setEnvironment or setLook (by the
    // user, a host or the part's view) rather than seeded from the part's
    // meta.environment / the default — so a carried viewer state only pins an
    // environment someone chose.
    isEnvironmentChosen: () => environmentChosen,
    // A realistic request is loading (getRenderMode still reads the mode on
    // screen until it lands); false once it lands, fails, or is superseded.
    isRealisticPending: () => realisticPending,
    // A cel request is compiling (getRenderMode still reads the mode on screen).
    isCelPending: () => celPending,
    onEnvironmentChange: (cb) => { envListeners.add(cb); return () => envListeners.delete(cb); },
    setPrintFrames,
    setSheetFrames,
    setFrameSource,
    invalidateFrames,
    whenRealisticReady,
    dispose,
  }, () => requestRender(API_GRACE_MS));
}

// Every API method that can change what is drawn asks for a frame when called,
// and again when a returned promise settles (a mode switch lands async). Pure
// reads, subscriptions and hot per-frame queries are left unwrapped — a frame
// listener polling getCutawayPlane() must not keep the loop drawing forever.
// Getters (viewer.camera) and non-functions pass through untouched.
const NO_RENDER_REQUEST = /^(get|is|has|on|__)|^(requestRender|projectPoint|subTriangles|cutawaySupported|cutawayEnabled|cuePose|whenRealisticReady|dispose)$/;
export function withRenderRequests(api, request) {
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(api))) {
    if (typeof desc.value !== "function" || NO_RENDER_REQUEST.test(key)) continue;
    const fn = desc.value;
    api[key] = function (...args) {
      request();
      const out = fn.apply(this, args);
      if (out && typeof out.then === "function") out.then(request, request);
      return out;
    };
  }
  return api;
}
