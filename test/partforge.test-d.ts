// Type-level tests for the shipped declarations. Not a vitest suite: `npm run
// typecheck` compiles this file, and every `@ts-expect-error` below must be a
// real error (tsc fails the build if one of them stops erroring), so this
// doubles as a test that the types actually REJECT malformed input.
//
// Everything imports through the package's own subpath specifiers, so this also
// proves the `exports` map's `types` conditions resolve.

import { mount, mountPreview, resolveDefaultView, listViewAnimations, EXPORT_FORMATS, KIT_OPTIONS_ERROR, KIT_DEFAULTS, validateKitOptions } from "partforge";
import type {
  CanonicalCapture,
  PreviewRuntime,
  ExportableSheetInfo,
  ExportFormatInfo,
  ExportNote,
  ExportResult,
  KitOptions,
  AnimationRuntime,
  AnimationSpec,
  AnimationState,
  AnimationStep,
  ControlDef,
  ExpectMap,
  SubPartExpectations,
  GeometryKernel,
  MountOptions,
  ParameterSection,
  PartDefinition,
  PartRuntime,
  Shape2D,
  Solid,
  SubPartDefinition,
  SelectionRuntime,
  ViewStyleId,
} from "partforge";
import { circleProfile, circlePolygon, ringSectorProfile, offsetPolygon, pathProfile, roundedProfile, roundedRectPolygon, scatterPoints, voronoiHoles, circularPattern, fingerBox, sheetHole, sheetPart, worldToSheet } from "partforge/geometry";
import type { ArcContour, Region2D, SheetPose } from "partforge/geometry";
import { resolveDerived } from "partforge/derive";
import { lintPart, RULES } from "partforge/lint";
import { runWorker } from "partforge/worker";
import { encodePreviewGlb, PREVIEW_ENCODER_VERSION } from "partforge/gltf";
import { limb } from "partforge/kinematics";
import { harness, serviceLoop, throughBore, wrap } from "partforge/wiring";
import {
  assemblyOverlaps,
  bootManifoldKernel,
  buildBVH,
  handle,
  buildView,
  matchMasks,
  matchViews,
  MATCH_VIEWS,
  measure,
  minWall,
  rasterizeMeshMask,
  rasterizeRingsMask,
  relevantParamKeys,
  RELEVANT_ALL,
  verify,
} from "partforge/testing";
import type { AlignedPhoto, SavedPhoto } from "partforge/oracle";
import type { SilhouetteMask, SheetFacts, RoutedFacts, VerifyCheck, ProfileSheet } from "partforge/testing";

// A tiny assertion helper: `expectType<T>(value)` fails to compile unless
// `value` is assignable to `T`.
declare function expectType<T>(value: T): void;

// ---------------------------------------------------------------------------
// 1. A real PartDefinition typechecks.
// ---------------------------------------------------------------------------

const spacer = {
  meta: { title: "Spacer", units: "mm", background: 0x15181d },
  parameters: [
    {
      id: "body",
      title: "Body",
      description: "The spacer barrel and its through-bore.",
      presets: { M3: { od: 8, bore: 3.4, h: 10 }, M5: { od: 12, bore: 5.4, h: 16 } },
      advanced: [
        { key: "od", label: "Outer diameter", unit: "mm", min: 4, max: 40, step: 0.5 },
        { key: "bore", label: "Bore", unit: "mm", min: 1, max: 30, step: 0.1, control: "number" },
        { key: "h", label: "Height", unit: "mm", min: 2, max: 60, step: 1 },
        { key: "flange_h", min: 1, max: 5, step: 0.5, hidden: true },
      ],
    },
    {
      id: "flange",
      title: "Flange",
      features: [
        {
          label: "Base flange",
          key: "flange_d",
          on: 16,
          sliders: [{ key: "flange_d", label: "Flange diameter", unit: "mm", min: 8, max: 50, step: 1 }],
        },
      ],
    },
    {
      id: "shape",
      title: "Shape ops",
      toggles: [{ key: "clip", label: "Clip arms to a disc", on: 1 }],
    },
  ],
  defaults: { od: 8, bore: 3.4, h: 10, flange_d: 0, flange_h: 2, clip: 0, note: "" },
  derive: (p) => ({ boreR: (p.bore + 0.2) / 2, cutH: p.h + 4 }),
  parts: {
    spacer: {
      label: "Spacer",
      views: ["spacer"],
      export: { name: "spacer" },
      display: { color: 0x9fb4cc, opacity: 0.6 },
      exportable: true,
      enabled: (p) => p.h > 0,
      build: (k, p, d, onProgress) => {
        onProgress?.("barrel");
        let s: Solid = k.cylinder({ d: p.od, h: p.h });
        if (p.flange_d > 0) s = s.union(k.cylinder({ d: p.flange_d, h: p.flange_h }));
        return s.cut(k.cylinder({ r: d.boreR, h: d.cutH }).at([0, 0, -2]).label("Bore"));
      },
      place: (solid, { purpose }) => (purpose === "export" ? solid.rotateX(90) : solid),
    },
  },
  views: { spacer: { label: "Spacer" } },
  verify: {
    process: "fdm-pla",
    cases: ["defaults", "M3"],
    expect: {
      spacer: { holes: 1, bbox: "<=[60,60,60]", minWall: { expr: ">=1.2", hint: "raise `od`" } },
      _view: { overlaps: 0, contacts: [["spacer", "flange"]], clearance: { "spacer×flange": ">=0.3" } },
    },
  },
} satisfies PartDefinition;

// The grouped `derive` form, and `expect` as a function of the case's params.
const grouped = {
  meta: { title: "Grouped" },
  parameters: [],
  defaults: { dia: 70, drain: 8 },
  derive: {
    core: (p) => ({ r: p.dia / 2 }),
    stand: (p, d) => ({ postH: d.r * 4 }),
  },
  parts: {
    body: { views: ["main"], build: (k, p, d) => k.cylinder({ r: d.r, h: d.postH }) },
  },
  views: { main: { label: "Main" } },
  verify: { expect: (p) => ({ body: { holes: p.drain > 0 ? 1 : 0 } }) },
} satisfies PartDefinition;

expectType<PartDefinition>(spacer);
expectType<PartDefinition>(grouped);

// A sub-part and a control descriptor are usable standalone.
expectType<SubPartDefinition>(spacer.parts.spacer);
expectType<ControlDef>({ key: "od", min: 0, max: 1, step: 0.1 });
// Both animation forms: one anonymous step (`tracks`), and a step list.
expectType<AnimationSpec>({ duration: 1.2, easing: "ease-in-out", camera: "front", tracks: { h: [[0, 0], [1, 10]] } });
expectType<AnimationSpec>({ label: "Assemble", steps: [{ label: "Lower", duration: 1, camera: "left", tracks: { h: [[0, 40], [1, 0]] } }] });
expectType<ExpectMap>({ _view: { overlaps: 0 }, body: { volume: "0.4..0.6cm3" } });
// A probe gate: a dotted path into a declared probe's value, a number or a boolean.
expectType<ExpectMap>({ _probes: { "armGap.distance": ">=0.3", "armGap.overlap": false } });
expectType<ExpectMap>({ body: { watertight: true }, _probes: { "gap.d": { expr: ">=1", hint: "widen it" } } });
// A gate on a whole probe value, with no dotted key.
expectType<ExpectMap>({ _probes: { plain: "4" } });
expectType<ExpectMap>({ _view: { overlaps: 0 }, _probes: { plain: 4, "armGap.overlap": false }, Body2: { holes: 0 }, $x: { watertight: true } });
// A map built at run time still assigns.
declare const builtExpect: Record<string, SubPartExpectations>;
expectType<ExpectMap>(builtExpect);
// @ts-expect-error - a dotted key is a probe gate; under a sub-part it is no metric
expectType<ExpectMap>({ body: { "foo.bar": ">=1" } });
// @ts-expect-error - `_probes` holds expectations, not sub-part blocks
expectType<ExpectMap>({ _probes: { gap: { holes: 1 } } });
expectType<VerifyCheck["scope"]>("probe");
expectType<ProfileSheet["dropped"]>(["s6", "s7"]);

// ---------------------------------------------------------------------------
// 2. Malformed parts are REJECTED.
// ---------------------------------------------------------------------------

// meta.title is required (lint errors without it, so the type does too).
// @ts-expect-error - meta is missing `title`
const noTitle: PartDefinition = { ...spacer, meta: { units: "mm" } };
void noTitle;

// A `features` entry without `sliders` throws in the control panel.
const noSliders: PartDefinition = {
  ...spacer,
  parameters: [
    // @ts-expect-error - a feature must carry a `sliders` array; a bare on/off control belongs in `toggles`
    { id: "flange", title: "Flange", features: [{ key: "flange_d", label: "Base flange", on: 16 }] },
  ],
};
void noSliders;

// A sub-part must declare `views` and `build`.
const noViews: PartDefinition = {
  ...spacer,
  // @ts-expect-error - sub-part is missing `views`
  parts: { spacer: { build: (k) => k.sphere({ r: 1 }) } },
};
void noViews;

// The views-map form: `true` or a pose per view.
const mapForm: PartDefinition = {
  ...spacer,
  parts: { spacer: { views: { spacer: true, assembly: (s, p) => s.translate([0, 0, 1]) }, build: (k) => k.sphere({ r: 1 }) } },
};
void mapForm;

const badMapEntry: PartDefinition = {
  ...spacer,
  // @ts-expect-error - a views entry is `true` or a pose function, never `false`
  parts: { spacer: { views: { spacer: false }, build: (k) => k.sphere({ r: 1 }) } },
};
void badMapEntry;

const noBuild: PartDefinition = {
  ...spacer,
  // @ts-expect-error - sub-part is missing `build`
  parts: { spacer: { views: ["spacer"] } },
};
void noBuild;

// `build` must return a Solid, not a Shape2D.
const buildReturnsShape: PartDefinition = {
  ...spacer,
  parts: {
    // @ts-expect-error - `build` must return a Solid; a Shape2D needs extruding first
    spacer: { views: ["spacer"], build: (k) => k.shape2d(circleProfile(4)) },
  },
};
void buildReturnsShape;

// An unknown metric name in `verify.expect` never runs (verify throws on it).
const badMetric: PartDefinition = {
  ...spacer,
  // @ts-expect-error - "genus" is not a verify metric (it is spelled `holes`)
  verify: { expect: { spacer: { genus: 1 } } },
};
void badMetric;

// `contacts` is a list of PAIRS, not a flat list of names.
const badContacts: PartDefinition = {
  ...spacer,
  // @ts-expect-error - each `contacts` entry must be an ["a", "b"] pair
  verify: { expect: { _view: { contacts: ["spacer", "flange"] } } },
};
void badContacts;

// An unrecognised control field is ignored by the panel (lint warns).
const badControlField: PartDefinition = {
  ...spacer,
  parameters: [
    // @ts-expect-error - "labl" is not a control field
    { id: "body", title: "Body", advanced: [{ key: "od", labl: "Outer diameter" }] },
  ],
};
void badControlField;

// ---------------------------------------------------------------------------
// 3. mount() — options and the runtime handle.
// ---------------------------------------------------------------------------

declare const createWorker: (name: "manifold" | "occt") => Worker;
declare const el: HTMLElement;

const options: MountOptions = {
  createWorker,
  elements: {
    viewer: el,
    controls: el,
    rail: el,
    shell: el,
    tabs: el,
    status: { status: el, busy: el, phase: el },
    exports: { stl: el, step: el, threeMf: el },
    chrome: { reframe: el, theme: el, cutaway: el, railToggle: el },
  },
  onBuild: (e) => {
    if (e.status === "success") expectType<number | undefined>(e.ms);
    else expectType<string>(e.error);
  },
  onPick: (e) => {
    expectType<string>(e.label);
    expectType<string>(e.selection.subPart);
    expectType<string | undefined>(e.selection.feature?.label);
  },
  onDownload: ({ data, filename, mime }) => void [data, filename, mime],
};

const runtime: PartRuntime = mount(spacer, options);

expectType<Promise<void>>(runtime.ready);
expectType<void>(runtime.dispose());
expectType<void>(runtime.setParams({ h: 20, note: "hi" }));
expectType<CanonicalCapture[]>(runtime.captureViews(["iso", "front"]));
expectType<CanonicalCapture[]>(runtime.captureViews());
expectType<CanonicalCapture[]>(runtime.captureViews(["iso"], { cutaway: true }));
expectType<boolean>(runtime.captureViews()[0].cutawayHidesPart);
expectType<string | null>(runtime.captureCurrent({ cutaway: false }));
expectType<string | null>(runtime.captureCurrent({ size: 2048, hideGrid: false, quality: 0.9 }));
expectType<string | null>(runtime.captureCurrent());
expectType<string | null>(runtime.captureCurrent({ renderMode: "cad" }));
expectType<Promise<(SavedPhoto & { liveDiffers?: true }) | { ok: false; error: string }>>(runtime.photoView({ name: "front", maxWidth: 800, maxHeight: 600 }));
expectType<Promise<(AlignedPhoto & { liveDiffers?: true }) | { ok: false; error: string }>>(runtime.photoView({ pairs: [], width: 4000, height: 3000 }));
expectType<void>(runtime.setActive(false));
expectType<() => void>(runtime.onContextLost(() => {}));
// Display units.
expectType<"mm" | "in">(runtime.getUnits());
expectType<void>(runtime.setUnits("in"));
expectType<() => void>(runtime.onUnitsChange((u) => { expectType<"mm" | "in">(u); }));
expectType<"mm" | "in" | undefined>(runtime.getViewerState().units);
// The cached preview (0.147.0).
expectType<boolean>(runtime.previewActive);
// @ts-expect-error - previewActive is read-only
runtime.previewActive = true;
expectType<Promise<Uint8Array>>(runtime.exportPreview());
expectType<Promise<Uint8Array>>(runtime.exportPreview({ view: "main" }));
expectType<PartRuntime>(mount(spacer, { ...options, preview: new Uint8Array(0) }));
const previewRuntime: PreviewRuntime = mountPreview(document.body, { glb: new Uint8Array(0) });
expectType<Promise<void>>(previewRuntime.ready);
expectType<string | null>(previewRuntime.getView());
expectType<void>(previewRuntime.setHostPane("rail"));
expectType<PreviewRuntime>(mountPreview(document.body, { glb: new Uint8Array(0), animate: false }));
expectType<PreviewRuntime>(mountPreview(document.body, {
  glb: new Uint8Array(0), chrome: false, background: "transparent", contactShadow: true,
  zoom: false, pan: false, turntable: 14, fill: 0.8, camera: "default", renderMode: "cad",
}));
// @ts-expect-error - background is "theme" or "transparent"
mountPreview(document.body, { glb: new Uint8Array(0), background: "clear" });
// @ts-expect-error - showcase is not an option; name the options it was made of
mountPreview(document.body, { glb: new Uint8Array(0), showcase: {} });
expectType<Promise<void>>(previewRuntime.drawn);
const previewStatus: "idle" | "intro" | "playing" | "paused" | "done" | undefined = previewRuntime.animation?.state().status;
expectType<number | undefined>(previewRuntime.animation?.state().t);
previewRuntime.animation?.pause();
expectType<void | undefined>(previewRuntime.animation?.replay());
// @ts-expect-error - the animation handle is read-only
previewRuntime.animation = null;
expectType<string | null>(resolveDefaultView(spacer));
expectType<Promise<string>>(previewRuntime.capture());
expectType<Promise<string>>(previewRuntime.capture({ width: 320, height: 240, type: "image/png", quality: 0.9 }));
// @ts-expect-error - capture writes JPEG, PNG or WebP only
previewRuntime.capture({ type: "image/gif" });
const catalog = listViewAnimations(spacer);
expectType<string | null>(catalog.defaultView);
expectType<boolean | undefined>(catalog.views[0]?.animations[0]?.autoplay);
expectType<number>(PREVIEW_ENCODER_VERSION);
expectType<Promise<Uint8Array>>(encodePreviewGlb({ meshes: [{ name: "a", positions: new Float32Array(9) }], part: spacer, view: "main" }));
expectType<Promise<Uint8Array>>(encodePreviewGlb({ meshes: [{ name: "a", positions: new Float32Array(9) }], part: { parts: { a: { display: { color: 0xff0000 } } }, meta: { background: 0xffffff, environment: "studio" } } }));
// @ts-expect-error - meshes are required
encodePreviewGlb({ view: "main" });
// The kit-era row: every row names a part; a sheet part's also carries its stock, typed.
expectType<Array<{ name: string; label: string; sheet?: ExportableSheetInfo }>>(runtime.listExportableParts());
// @ts-expect-error - a sheet's thickness is a number, not a string (fails if `sheet` widens to any)
runtime.listExportableParts()[0]?.sheet?.thickness.toUpperCase();
expectType<Promise<ExportResult>>(runtime.exportParts({ parts: ["spacer"], format: "stl", onProgress: (phase) => void phase }));
// A STEP export's notes: one per sub-part, its kind one of two strings.
expectType<Promise<ExportNote[]>>(runtime.exportParts({ parts: ["spacer"], format: "step" }).then((r) => r.notes));
expectType<"tessellated" | "tolerance">(({} as ExportNote).kind);
expectType<Promise<ExportResult>>(runtime.exportKit({ sections: { "3d": { parts: ["spacer"], options: { format: "step" } } } }));
// The cut & print kit: its format, its options, and the two lists an export UI reads.
expectType<ExportFormatInfo[]>(runtime.listExportFormats());
expectType<ExportableSheetInfo | undefined>(runtime.listExportableParts()[0]?.sheet);
expectType<Promise<ExportResult>>(runtime.exportParts({
  parts: ["spacer"], format: "bundle",
  options: { destination: "service", kerf: 0.15, stock: [{ group: "*", size: [300, 300] }], sets: 2 },
}));
const kitOptions: KitOptions = { printFormat: "3mf", stock: null };
expectType<Required<KitOptions>>(validateKitOptions(kitOptions));
expectType<"cut kit options:">(KIT_OPTIONS_ERROR);
const routerOptions: KitOptions = { destination: "cnc-router", kerf: 0 };
void routerOptions;
// A sheet part declared with process "cnc-router" admits the routed keys.
const routedSheet = sheetPart({ views: ["main"], material: "walnut", thickness: 18, process: "cnc-router",
  profile: (k) => k.shape2d([[0, 0], [10, 0], [10, 10], [0, 10]]),
  pockets: () => [{ region: [[1, 1], [4, 1], [4, 4], [1, 4]], depth: 3 }],
  drills: () => [{ at: [5, 5], d: 3, depth: 18 }],
  extra: () => [] });
void routedSheet;
declare const sheetFacts: SheetFacts;
expectType<RoutedFacts | undefined>(sheetFacts.routed);
expectType<number[] | null>(sheetFacts.at.outside);
expectType<number | undefined>(sheetFacts.routed?.empty);
expectType<ReadonlyArray<ExportFormatInfo>>(EXPORT_FORMATS);
expectType<number>(KIT_DEFAULTS.margin);
expectType<void>(runtime.setHostPane("rail"));
expectType<void>(runtime.setHostPane(null));
// Animation playback: null for a part that declares none, so every call is guarded.
expectType<AnimationRuntime | null>(runtime.animation);
expectType<void | undefined>(runtime.animation?.play("open"));
expectType<AnimationState | undefined>(runtime.animation?.state());
// Realistic and cel render modes, and environments.
expectType<"cad" | "realistic" | "cel">(runtime.renderMode.get());
expectType<Promise<"cad" | "realistic" | "cel">>(runtime.renderMode.set("realistic"));
expectType<Promise<"cad" | "realistic" | "cel">>(runtime.renderMode.set("cel"));
expectType<() => void>(runtime.renderMode.onChange((e) => void [e.mode, e.busy, e.error]));
expectType<Promise<string>>(runtime.environment.set("workshop"));
expectType<Array<{ id: string; label: string }>>(runtime.environment.list());
expectType<boolean>(runtime.declaresMaterials);
expectType<Promise<CanonicalCapture[]>>(runtime.renderViews(["iso"], { renderMode: "realistic" }));
expectType<Promise<CanonicalCapture[]>>(runtime.renderViews(["iso"], { renderMode: "realistic", cutaway: true }));
expectType<"cad" | "realistic" | "cel" | undefined>(runtime.getViewerState().renderMode);
// Each tab's look.
expectType<ViewStyleId>(runtime.viewStyle.get());
expectType<Promise<void>>(runtime.viewStyle.setMain("realistic"));
expectType<Promise<void>>(runtime.viewStyle.setMain(null));
expectType<Promise<void>>(runtime.viewStyle.force("outdoor"));
expectType<Promise<void>>(runtime.viewStyle.force(null));
expectType<() => void>(runtime.viewStyle.onPick((e) => {
  expectType<{ view: string; style: ViewStyleId; main: boolean }>(e);
}));
expectType<Record<string, ViewStyleId | "realistic">>(runtime.getViewerState().viewStyles);
expectType<ViewStyleId | undefined>(({} as MountOptions).forceStyle);
expectType<SelectionRuntime | null>(runtime.selection);
expectType<{ subPart: string | null; point: [number, number, number]; page: "spot" | "appearance" } | undefined>(runtime.getViewerState().selection);

// @ts-expect-error - "photo" is not a render mode
runtime.renderMode.set("photo");

// @ts-expect-error - a forced look names its scene; only setMain takes "realistic"
runtime.viewStyle.force("realistic");

// @ts-expect-error - "sidebar" is not a pane
runtime.setHostPane("sidebar");

// @ts-expect-error - "obj" is not an export format
runtime.exportParts({ parts: ["spacer"], format: "obj" });

// @ts-expect-error - "cnc" is not a kit destination
runtime.exportParts({ parts: ["spacer"], format: "bundle", options: { destination: "cnc" } });

// @ts-expect-error - the handle has no such method
runtime.setCamera({});

// @ts-expect-error - createWorker is required
mount(spacer, {});

// ---------------------------------------------------------------------------
// 4. The kernel.
// ---------------------------------------------------------------------------

declare const k: GeometryKernel;

expectType<Solid>(k.cylinder({ r: 4, h: 10 }));
expectType<Solid>(k.cylinder({ d1: 8, d2: 4, h: 10, center: true }));
expectType<Solid>(k.box({ size: [10, 20, 30] }));
expectType<Solid>(k.box({ min: [0, 0, 0], max: [1, 1, 1] }));
expectType<Solid>(k.sphere({ d: 8 }));
expectType<Solid>(k.sphere(4));
expectType<Solid>(k.roundedBox({ size: [60, 40, 22], round: { side: 4, top: 2, bottom: 0 } }));
expectType<Solid>(k.roundedCylinder({ r: 10, h: 30, round: 2 }));
expectType<Solid>(k.torus({ rMajor: 20, rMinor: 4 }));
expectType<Solid>(k.boredCylinder({ od: 8, h: 10, bore: 3.4 }));
expectType<Solid>(k.prism({ points: roundedRectPolygon(40, 30, 4), h: 10, twist: 15, scaleTop: 0.9 }));
expectType<Solid>(k.extrude({ profile: { outer: roundedRectPolygon(40, 30, 4), holes: [circleProfile(6)] }, h: 10 }));
expectType<Solid>(k.extrude({ profile: roundedProfile(roundedRectPolygon(40, 30, 0), 3), h: 5, bevel: { top: 0.6 } }));
expectType<Solid>(k.loft({ rings: [{ sides: 6, radius: 30, z: 0 }, { sides: 6, radius: 22, z: 120, rotate: 90 }] }));
expectType<Solid>(k.loft({ rings: [{ sides: 64, radius: 30, z: 0 }, { sides: 64, radius: 22, z: 120 }], shading: "smooth" }));
expectType<Solid>(k.loft({ rings: [{ sides: 64, radius: 30, z: 0 }, { sides: 64, radius: 22, z: 120 }], shading: "faceted" }));
// @ts-expect-error - shading only accepts "smooth" | "faceted"
k.loft({ rings: [{ sides: 6, radius: 30, z: 0 }, { sides: 6, radius: 22, z: 120 }], shading: "flat" });
expectType<Solid>(k.sweep({ profile: circleProfile(3), path: [[0, 0, 0], [0, 0, 20], [15, 0, 20]], cornerRadius: 5 }));
expectType<Solid>(k.revolve({ profile: [[0, 0], [10, 0], [10, 20]], degrees: 180 }));
expectType<Solid>(k.helixSweptTube({ pathR: 20, profileR: 2, pitch: 6, turns: 4, z0: 0, lefthand: false }));
expectType<Solid>(k.screwSweep({ profile: [[4, 0], [5, 0.5], [4, 1]], pitch: 2, turns: 3 }));
expectType<Solid>(k.union([k.sphere({ r: 1 }), k.sphere({ r: 2 })]));
expectType<Promise<ArrayBuffer>>(k.toSTEP([{ name: "body", solid: k.sphere({ r: 1 }) }]));

// k.subdiv's surface strokes: each kind takes its own fields.
const strokedCage = k.cage({ box: { size: [20, 20, 20] } });
expectType<Solid>(k.subdiv(strokedCage));
expectType<Solid>(k.subdiv(strokedCage, {
  on: strokedCage,
  detail: [
    { kind: "fold", path: [[0, 0, 0], [5, 0, 0]], from: "-y", width: 2, depth: 1, rim: 0.2 },
    { kind: "soft", path: [[0, 0, 0], [5, 0, 0]], width: 6, height: -2, fade: 0.1, wobble: 1, name: "hollow" },
    { kind: "panel", path: [[0, 0, 0], [5, 0, 0], [5, 5, 0]], from: [0, 0, 1], height: 0.4, edge: 0.5 },
  ],
}));
// @ts-expect-error - a panel has no ends to fade
k.subdiv(strokedCage, { detail: [{ kind: "panel", path: [[0, 0, 0], [5, 0, 0], [5, 5, 0]], height: 1, fade: 0.2 }] });
// @ts-expect-error - a fold needs its depth
k.subdiv(strokedCage, { detail: [{ kind: "fold", path: [[0, 0, 0], [5, 0, 0]], width: 2 }] });

// Shape2D composition, including the sugar the kernel.js JSDoc omits.
const plate: Shape2D = k
  .shape2d(roundedRectPolygon(40, 24, 4))
  .union(circleProfile(8))
  .cutAll([circleProfile(2)])
  .offset(0.2, { corners: "sharp" });
expectType<number>(plate.area());
expectType<Shape2D[]>(plate.regions());
expectType<Solid>(plate.extrude({ h: 3 }));
expectType<Solid>(plate.revolve({ degrees: 270 }));
expectType<Shape2D>(k.text2d("v2.0", { size: 8, align: "center", valign: "middle" }));
expectType<Shape2D>(k.hull([circleProfile(4), circleProfile(4, [20, 0])]));
expectType<Shape2D>(k.hullChain([circleProfile(3), circleProfile(3, [15, 0])]));

// Solid transforms and the OCCT-only ops.
const body = k.box({ size: [40, 30, 16] });
expectType<Solid>(body.along("+Y").at([1, 2, 3]).rotateAbout({ axis: "Z", deg: 30, through: [5, 0, 0] }));
expectType<Solid>(body.mirror("XZ").scale(2, [0, 0, 0]).clone());
expectType<Solid>(body.fillet(3));
expectType<Solid>(body.fillet({ r: 3, edges: { dir: "Z" } }));
expectType<Solid>(body.chamfer({ d: 1, edges: { inPlane: "XY", at: 0 } }));
expectType<Solid>(body.shell({ t: 2, open: { near: [0, 0, 16] } }));
expectType<number>(body.volume());
expectType<number[]>(body.boundingBox().center);
// genus/isEmpty are Manifold-only, so they are optional on the interface.
expectType<number | undefined>(body.genus?.());
expectType<boolean | undefined>(body.isEmpty?.());

// @ts-expect-error - `h` is required on a cylinder
k.cylinder({ r: 4 });

// @ts-expect-error - "diameter" is not a cylinder option
k.cylinder({ diameter: 8, h: 10 });

// @ts-expect-error - `along` takes a signed axis direction
body.along("Z");

// @ts-expect-error - `mirror` takes a plane, not an axis
body.mirror("X");

// @ts-expect-error - `shell` always needs an `open` selector
body.shell({ t: 2 });

// ---------------------------------------------------------------------------
// 5. partforge/geometry.
// ---------------------------------------------------------------------------

expectType<number[][]>(circlePolygon(4, [1, 2], 64));
expectType<ArcContour>(circleProfile(4, [1, 2]));
// @ts-expect-error - an exact circle takes no segs; circlePolygon is the faceted one
circleProfile(4, [1, 2], 64);
expectType<ArcContour>(ringSectorProfile(28, 30, 36));
expectType<ArcContour>(roundedProfile([[0, 0], [10, 0], [10, 10]], [2, 0, 2]));
expectType<ArcContour>(pathProfile([0, 0]).lineTo([20, 0]).arcTo([20, 8], [22, 4]).cubicTo([0, 8], [14, 16], [6, 16]).close());
expectType<ArcContour>(pathProfile([0, 0]).smoothTo([[5, 2], [10, 0]], { startTangent: [1, 0], endTangent: [1, -1] }).smoothTo([[12, 3]]).close());
expectType<ArcContour>(pathProfile([5, 0]).spiralTo([0, 0], { sweep: 720, pitch: 2 }).spiralTo([0, 0], { sweep: -90, endRadius: 4 }).close());
// @ts-expect-error - spiralTo needs a sweep
pathProfile([5, 0]).spiralTo([0, 0], { pitch: 2 });
expectType<number[][]>(offsetPolygon(roundedRectPolygon(20, 10, 2), -1, { corners: "sharp" }));
expectType<Region2D>(offsetPolygon({ outer: roundedRectPolygon(20, 10, 2), holes: [circleProfile(2)] }, 0.2));
expectType<[number, number][]>(scatterPoints(circleProfile(20), { spacing: 5, seed: 2 }));
expectType<ArcContour[]>(voronoiHoles(roundedRectPolygon(20, 10, 2), { spacing: 5, rib: 1 }));
expectType<ArcContour[]>(voronoiHoles(circleProfile(20), { points: [[0, 0], [5, 5]], rib: 1, round: 0 }));
// @ts-expect-error - a web needs its rib width
voronoiHoles(circleProfile(20), { spacing: 5 });
expectType<Solid[]>(circularPattern(k.sphere({ r: 1 }), 8, { axis: "Z", angle: 180 }));

// @ts-expect-error - `close()` needs at least one segment, and the builder is not itself a contour
expectType<ArcContour>(pathProfile([0, 0]));

// Sheet parts: plain-data joinery, a posed sub-part, the drawing ↔ world converters.
const box = fingerBox({ width: 160, depth: 110, height: 80, thickness: 3 });
expectType<SheetPose>(box.front.pose);
expectType<number[][]>(box.bottom.outline);
expectType<ArcContour>(sheetHole({ d: 5, at: [10, 10] }));
expectType<[number, number]>(worldToSheet(box.back.pose, [0, 55, 40]));
expectType<SubPartDefinition>(sheetPart({
  views: ["main"], material: "birch plywood", thickness: 3,
  profile: (kk) => kk.shape2d(box.front.outline), pose: box.front.pose,
}));

// @ts-expect-error - kerf is chosen when the kit is downloaded, never in the part
sheetPart({ views: ["main"], material: "ply", thickness: 3, profile: () => [[0, 0], [1, 0], [1, 1]], kerf: 0.1 });

// @ts-expect-error - a pose names axis words, not vectors
expectType<SheetPose>({ face: [0, 0, 1], up: "+Y", at: [0, 0, 0] });

// ---------------------------------------------------------------------------
// 6. partforge/derive, /lint, /worker.
// ---------------------------------------------------------------------------

expectType<Record<string, unknown>>(resolveDerived(spacer, spacer.defaults));

const report = lintPart(spacer, { params: { h: 40 } });
expectType<boolean>(report.ok);
expectType<string>(report.errors[0]!.hint);
expectType<"error" | "warning" | "note">(report.errors[0]!.severity);
expectType<string | undefined>(report.warnings[0]!.pattern);
expectType<string>(report.notes[0]!.message);
expectType<string>(RULES[0]!.id);
// lintPart is deliberately total: it accepts anything and never throws.
expectType<boolean>(lintPart(null).ok);
expectType<boolean>(lintPart(spacer, null).ok);

expectType<void>(runWorker(spacer).setPart(grouped));

// ---------------------------------------------------------------------------
// 7. partforge/testing.
// ---------------------------------------------------------------------------

const kernel = await bootManifoldKernel({ quality: "print" });

// The subdivision cage: extrude returns the cap id (a list for a region), `by` is a
// number or an offset and is required, and scale's `about` may be null.
const cage = kernel.cage({ box: { size: [40, 20, 20], segs: [2, 1, 1] }, mirror: "xz" });
expectType<string>(cage.extrude("+x:0,0", { by: 10, scale: 0.5 }));
expectType<string[]>(cage.extrude(["+z:0,0", "+z:1,0"], { by: [0, 0, 5], steps: 2, id: "top" }));
expectType<number[]>(cage.centroid(`${cage.extrude("-x:0,0", { by: 4 })}~`));
cage.scale("+x:0,0>", 0.5, { about: null });
// @ts-expect-error -- `by` is required
cage.extrude("+y:0,0", {});
// @ts-expect-error -- so are the options
cage.extrude("+y:0,0");
expectType<number[]>(kernel.subdiv(cage).boundingBox().min);
// Uneven box segments, a steps list, move by a number, and faces by direction.
const uneven = kernel.cage({ box: { size: [40, 20, 20], segs: [[10, 20, 10], 1, 2] } });
uneven.extrude("+z:1,0", { by: 6, steps: [1.1, [1, 0.9, 1], 0.92], id: "rib" });
uneven.move("+y:0,0", 1.5);
expectType<string[]>(uneven.faces("rib.s", { facing: "+y", near: [0, 10, 20] }));
uneven.faces("", { facing: [0, -1, 0] });
// @ts-expect-error -- facing is a named direction or [x, y, z]
uneven.faces("", { facing: "up" });

const facts = measure(kernel, spacer, "spacer", {}, { minWall: true });
expectType<boolean>(facts.ok);
expectType<boolean>(facts.measuredMinWall);
expectType<number | null>(facts.subparts[0]!.holes);
expectType<number[] | null>(facts.subparts[0]!.centerOfMass);
expectType<number>(facts.aggregate.volume);
expectType<number>(facts.overlaps.length);
expectType<number>(facts.nearMisses[0]!.distance);

const v = verify(kernel, spacer, { process: "resin", view: "spacer", seed: { params: {}, result: facts } });
expectType<boolean | null>(v.ok);   // tri-state: null = no verdict (quick lap, or nothing declared)
expectType<number>(v.declared);
expectType<number | null>(facts.subparts[0]!.overhangArea);
expectType<string>(v.failures[0]!.case);
expectType<"pass" | "fail" | "warn" | "cost" | "skip">(v.cases[0]!.checks[0]!.status);
expectType<"gate" | "warn" | "cost">(v.cases[0]!.checks[0]!.kind);
// Sweeps run in other views come back on verify, each row naming its view; a contact on
// a sweep that may touch carries its depth and whether it stays within the allowance.
const swept = verify(kernel, spacer, { view: "spacer", motionBudgetMs: 500, deadline: Date.now() + 1000 });
const row = swept.sweeps?.[0];
if (row) {
  expectType<string | undefined>(row.view);
  expectType<number | undefined>(row.contactsOmitted);
  expectType<number | null | undefined>(row.contacts[0]!.depth);
  expectType<boolean | undefined>(row.contacts[0]!.allowed);
  expectType<true | undefined>(row.contacts[0]!.depthUnread);
}

expectType<number>(assemblyOverlaps(kernel, spacer, "spacer", {}, { tolerance: 0.5 }).length);

// The job loop runs the cut & print kit headlessly: an export-bundle job with its options.
const post = (m: Record<string, unknown>) => void m;
expectType<Promise<void>>(handle(kernel, spacer, {
  type: "export-bundle", jobId: "export-1", parts: ["spacer"], view: "spacer", params: {}, quality: "print",
  options: { destination: "service", kerf: 0.15, sets: 2 },
}, post));
expectType<Promise<void>>(handle(kernel, spacer, { type: "export-stl", jobId: 7, parts: ["spacer"] }, post));
// @ts-expect-error - "laser" is not a destination
handle(kernel, spacer, { type: "export-bundle", options: { destination: "laser" } }, post);
// @ts-expect-error - "export-dxf" is not a job
handle(kernel, spacer, { type: "export-dxf" }, post);

// A sheet row's facts: a sheet naming no registered process, or one whose declaration
// does not resolve, still gets facts, with its stock unread (null).
const sheet = facts.subparts[0]!.sheet;
if (sheet) {
  expectType<string | null>(sheet.material);
  expectType<number | null>(sheet.thickness);
  expectType<string | null>(sheet.group);
  // @ts-expect-error - the stock may be unread: material is not always a string
  expectType<string>(sheet.material);
}

const built = buildView(kernel, spacer, "spacer");
expectType<string>(built[0]!.name);
const bvh = buildBVH(built[0]!.mesh);
expectType<number>(bvh.triangleCount);
expectType<{ t: number; tri: number } | null>(bvh.raycast([0, 0, 0], [0, 0, 1], { skipTri: 3 }));
expectType<number | null | undefined>(minWall(built[0]!.mesh, { bvh })?.value);

const relevant = relevantParamKeys(spacer, "spacer", spacer.defaults);
if (relevant !== RELEVANT_ALL) expectType<boolean>(relevant.has("od"));

// The single-build pattern the `inspect` job ships: build the view ONCE, measure
// that build, and rasterize the same meshes for match scoring. This shipped
// untypeable — `opts.built` was in the code and not in the declarations — so the
// exact call the job makes is the thing worth compiling here.
expectType<number>(measure(kernel, spacer, "spacer", {}, { minWall: true, built }).subparts.length);

const viewMasks: Record<string, SilhouetteMask | null> = {};
for (const view of MATCH_VIEWS) viewMasks[view] = rasterizeMeshMask(built.map((b) => b.mesh), view);
expectType<number | undefined>(viewMasks.top?.mmPerPx);

const target = rasterizeRingsMask([[[0, 0], [10, 0], [10, 10]]]);
const scored = matchViews(viewMasks, target, { scaleAware: true });
expectType<string | undefined>(scored.best?.view);
expectType<"mm" | "%bbox-diag" | undefined>(scored.best?.contourUnit);
expectType<number | undefined>(scored.best?.iouScale);
expectType<number | undefined>(scored.views.top);
expectType<Uint8Array | undefined>(scored.best?.delta.data);

// A photo mask carries no scale, and matchMasks accepts one that is not there at
// all — plus the unscoreable answer, which is null rather than a zero score.
expectType<number | undefined>(
  matchMasks({ data: new Uint8Array(16), width: 4, height: 4 }, viewMasks.front)?.iou,
);

// @ts-expect-error - measure's `view` is a string, not a number
measure(kernel, spacer, 0);

// @ts-expect-error - `built` is a buildView result, not a bare mesh list
measure(kernel, spacer, "spacer", {}, { built: [built[0]!.mesh] });

// A step may carry only a camera — an establishing shot that holds the pose while
// the view swings round. `partforge lint` allows it and the runtime plays it, so
// the published type has to as well; this is the case that caught them disagreeing.
const cameraOnlyStep: AnimationStep = { label: "Look", camera: "iso", duration: 1 };
const trackedStep: AnimationStep = {
  label: "Move", duration: 1, tracks: { lidAngle: [[0, 0], [1, 110]] },
};
// @ts-expect-error — duration is still required on every step
const noDuration: AnimationStep = { label: "Nope", camera: "iso" };

export { cameraOnlyStep, trackedStep, noDuration };

// `tracks` XOR `steps`, and camera cues limited to the canonical seven — both are
// rules `partforge lint` already enforces, so the declarations enforce them too
// rather than accepting blocks lint would reject.
const singlePhase: AnimationSpec = { duration: 1, tracks: { lidAngle: [[0, 0], [1, 110]] } };
const steppedSpec: AnimationSpec = {
  steps: [{ label: "Open", duration: 1, tracks: { lidAngle: [[0, 0], [1, 110]] } }],
};
const withCue: AnimationSpec = { duration: 1, camera: "iso", tracks: { a: [[0, 0], [1, 1]] } };
const withCueList: AnimationSpec = {
  duration: 1, camera: [[0, "front"], [0.5, "top"]], tracks: { a: [[0, 0], [1, 1]] },
};
// @ts-expect-error — both forms at once
const bothForms: AnimationSpec = { duration: 1, tracks: { a: [[0, 0], [1, 1]] }, steps: [] };
// @ts-expect-error — neither form
const neitherForm: AnimationSpec = { duration: 1 };
// @ts-expect-error — not one of the seven canonical angles
const badCue: AnimationSpec = { duration: 1, camera: "north-east-ish", tracks: { a: [[0, 0], [1, 1]] } };

// Opacity tracks ride alongside `tracks`, and an opacity-only animation is a
// legal single-phase form — a pure fade. The stepped form carries neither at the
// top level; its steps do.
const opacityStep: AnimationStep = { label: "Fade", duration: 1, opacity: { lid: [[0, 1], [1, 0]] } };
const opacityOnly: AnimationSpec = { duration: 1, opacity: { lid: [[0, 1], [1, 0]] } };
const tracksAndOpacity: AnimationSpec = {
  duration: 1, tracks: { lidAngle: [[0, 0], [1, 110]] }, opacity: { lid: [[0, 1], [1, 0]] },
};
const steppedOpacity: AnimationSpec = {
  steps: [{ duration: 1, opacity: { lid: [[0, 1], [1, 0]] } }],
};
const steppedTopLevelOpacity: AnimationSpec = {
  steps: [{ duration: 1, tracks: { a: [[0, 0], [1, 1]] } }],
  // @ts-expect-error — the stepped form has no top-level `opacity`; its steps carry it
  opacity: { lid: [[0, 1], [1, 0]] },
};

export { opacityStep, opacityOnly, tracksAndOpacity, steppedOpacity, steppedTopLevelOpacity };

// Animations are VIEW-owned: they hang off a `ViewDefinition`, and a top-level
// `part.animations` no longer exists — the clean break lint reports as an error.
const animatedPart = {
  meta: { title: "Animated" },
  parameters: [],
  defaults: { lidAngle: 0 },
  parts: { lid: { views: ["main"], build: (k) => k.cylinder({ r: 1, h: 1 }) } },
  views: { main: { label: "Main", animations: { open: tracksAndOpacity } } },
} satisfies PartDefinition;
const topLevelAnimations = {
  meta: { title: "Legacy" },
  parameters: [],
  defaults: { lidAngle: 0 },
  parts: { lid: { views: ["main"], build: (k) => k.cylinder({ r: 1, h: 1 }) } },
  views: { main: { label: "Main" } },
  // @ts-expect-error — animations moved onto the view they belong to
  animations: { open: tracksAndOpacity },
} satisfies PartDefinition;

export { animatedPart, topLevelAnimations };

// The authored controls shape typechecks.
const nodeSection: ParameterSection = {
  id: "body", title: "Body",
  controls: [
    { type: "preset", presets: { A: { od: 5 } } },
    { key: "od", type: "slider", min: 1, max: 10, step: 1, recommended: [2, 8] },
    { type: "group", title: "Wall", collapsed: "auto", controls: [
      { key: "wall", min: 0.8, max: 4, step: 0.1, when: { od: { gt: 2 } } },
    ] },
  ],
};
void nodeSection;

// A limb from joint points, each joint with its own aim; a follower may follow a later joint.
const thumbFromPoints = limb("thumb", {
  points: [[0, 0, 0], [0, 0, 0], [10, 0, 30], [14, 0, 50], [16, 0, 66]],
  bendToward: [0, -1, 0],
  joints: [
    { name: "abduct", toward: [0, 0, 1], bendToward: [0, -1, 0], range: [0, 70] },
    { name: "oppose", axis: "twist", toward: [0, 0, 1], range: [-98, 22] },
    { name: "mcp", range: [0, 50], follow: { joint: "ip", ratio: 1 } },
    { name: "ip", range: [0, 40] },
  ],
  r: [26, 26, 19, 18, 18],
});
void thumbFromPoints;

// A harness takes a posed limb as itself, frames by name, a list of both, or nothing.
const wiringDef = {
  cables: { bus: { d: 4, minBend: 12 } },
  clips: { c1: { frame: "thumb.mcp", at: [0, 0, 5] as [number, number, number] } },
  runs: {},
};
const wrist = { wrist: { at: [0, 0, 1] as [number, number, number] } };
harness(wiringDef, thumbFromPoints.pose({}));
harness(wiringDef, wrist);
harness(wiringDef, [wrist, thumbFromPoints.pose({}, wrist)]);
const wired = harness(wiringDef);
const busBend: number | null = wired.report().runs.bus.minBend;
void busBend;
const hingeLoop = serviceLoop({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-90, 90], bulge: [0, 1, 0] });
harness({ ...wiringDef, runs: { bus: { cable: "bus", path: ["c1", hingeLoop, "c2"] } } });
for (const s of wired.report().runs.bus.segments) if (s.kind === "serviceLoop") { const at: number | null = s.flipAt; void at; }
harness({ ...wiringDef, runs: { bus: { cable: "bus", path: [
  "c1", throughBore({ angle: 0, range: [-90, 90] }), "c2",
  wrap({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-90, 90], inner: 10, outer: 20, turns: -3 }), "c3",
] } } });
for (const s of wired.report().runs.bus.segments) {
  if (s.kind === "throughBore") { const t: number = s.over.twist; void t; }
  if (s.kind === "wrap") { const t: number = s.turns, gap: number | null = s.over.spacing; void t; void gap; }
}
// The limit type is reachable from either entry that hands one out.
const wiredLimit: import("partforge/wiring").LineLimit | undefined = wired.report().runs.bus.limits.find((l) => l.what === "range");
const lineLimit: import("partforge/lines").LineLimit | undefined = wiredLimit;
void lineLimit;
// @ts-expect-error a wrap needs its radii
wrap({ center: [0, 0, 0], axis: [0, 0, 1], angle: 0, range: [-90, 90] });

export { singlePhase, steppedSpec, withCue, withCueList, bothForms, neitherForm, badCue };
