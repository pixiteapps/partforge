// @vitest-environment happy-dom
// Realistic mode through mount(): the runtime handle's renderMode/environment/
// declaresMaterials/renderViews, viewer-state carry-over, the stored
// preference, the viewbar controls, and the print frames the layer-line
// pattern reads. Unlike the rest of the mount suite this runs the REAL viewer
// (on a fake WebGLRenderer, as viewer-realistic.test.js does) so the handle is
// exercised against the actual render-mode machinery; the environment rig is
// mocked (no GL, no network). The harness otherwise follows
// mount-capture-view.test.js.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ renderer: null }));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal();
  class FakeRenderer {
    constructor() {
      this.domElement = document.createElement("canvas");
      this.localClippingEnabled = false;
      this.toneMapping = 0;
      this.toneMappingExposure = 1;
      this.shadowMap = { enabled: false, type: 0 };
      this.compileAsync = vi.fn(async () => {});
      state.renderer = this;
    }
    getContext() { return { getContextAttributes: () => ({ stencil: true }) }; }
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    getSize(target) { return target.set(400, 300); }
    getDrawingBufferSize(target) { return target.set(400, 300); }
    getClearColor(target) { return target; }
    setClearColor() {}
    clear() {}
    setAnimationLoop(callback) { this.animationLoop = callback; }
    render() {}
    get capabilities() { return { maxTextureSize: 8192, textureTypeReadable: () => true }; }
    setRenderTarget() {}
    getRenderTarget() { return null; }
    getClearAlpha() { return 1; }
    setClearAlpha() {}
    readRenderTargetPixels() {}
    dispose() {}
  }
  // No network: a texture "loads" on a microtask (the oak maps a burning sheet asks for).
  class FakeTextureLoader {
    load(_url, onLoad) { const t = new actual.Texture(); queueMicrotask(() => onLoad?.(t)); return t; }
  }
  return { ...actual, WebGLRenderer: FakeRenderer, TextureLoader: FakeTextureLoader };
});

const rigState = vi.hoisted(() => ({ loads: [], rigs: [], fail: false, gate: null }));
vi.mock("../../src/framework/materials/environment.js", async () => {
  const THREE = await import("three");
  return {
    loadEnvironmentRig: async (_r, id) => {
      rigState.loads.push(id);
      if (rigState.gate) await rigState.gate;
      if (rigState.fail === true || rigState.fail === id) throw new Error("asset 404");
      const rig = {
        id, exposure: 1, envMap: new THREE.Texture(), background: new THREE.Color(0xffffff), backgroundBlurriness: 0,
        ground: new THREE.Mesh(), shadow: { group: new THREE.Group(), render: vi.fn(), setSize: vi.fn(), dispose: vi.fn() },
        setGround: vi.fn(), dispose: vi.fn(),
      };
      rigState.rigs.push(rig);
      return rig;
    },
  };
});

vi.mock("../../src/framework/selection/index.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    attachHoverLabels: vi.fn(() => ({ detach: vi.fn(), setSuppressed: vi.fn() })),
    attachPickToggle: vi.fn(() => ({ detach: vi.fn() })),
    attachPicker: vi.fn(() => ({ setActive: vi.fn(), detach: vi.fn() })),
  };
});

vi.mock("../../src/framework/pick-request/index.js", async () => ({
  ...(await import("../../src/framework/pick-request/endpoint.js")),
  createPickRequestClient: vi.fn(() => ({ detach: vi.fn() })),
}));

// The real viewer, captured so a test can read the live material's uniforms.
const viewers = vi.hoisted(() => []);
vi.mock("../../src/framework/viewer.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, createViewer: (...args) => { const v = real.createViewer(...args); viewers.push(v); return v; } };
});

// Counts the (probe-running) print-frame computations mount asks for.
const printFrameCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/framework/materials/print-frame.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, printFrameMatrix: (...args) => { printFrameCalls.count++; return real.printFrameMatrix(...args); } };
});

// Counts the sheet frames mount asks for (materials/sheet-look.js).
const sheetFrameCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/framework/materials/sheet-look.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, sheetFrameFor: (...args) => { sheetFrameCalls.count++; return real.sheetFrameFor(...args); } };
});

import { mount } from "../../src/framework/mount.js";
import handFixture from "../fixtures/ik-hand-fixture.js";
import { sheetPart } from "../../src/framework/sheet/part.js";
import { poseSteps } from "../../src/framework/sheet/pose.js";
import { composePose, invertRigid } from "../../src/framework/geometry/pose.js";

const OriginalResizeObserver = globalThis.ResizeObserver;

const makePart = (display, { views = { main: { label: "Main" } }, meta } = {}) => ({
  meta: { title: "Realistic Fixture", backend: "manifold", ...meta },
  defaults: { h: 4 },
  views,
  parts: {
    body: {
      label: "Body", views: Object.keys(views),
      ...(display ? { display } : {}),
      build: (k, p) => k.box({ min: [0, 0, 0], max: [p.h, p.h, p.h] }),
    },
  },
  parameters: [{ id: "size", title: "Size", advanced: [{ key: "h", label: "Height", min: 1, max: 10, step: 1 }] }],
});

// A real volume, so the viewer has bounds to frame and a ground to place.
const payload = (name) => ({
  name,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0]),
  normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, -1, 0, 0, -1, 0, 0, -1, 0]),
  triangles: 2,
  edges: new Float32Array(0),
});

function makeElements() {
  const mk = (tag = "div") => document.createElement(tag);
  const els = {
    viewer: mk(), controls: mk(), rail: mk(),
    status: { status: mk(), busy: mk(), phase: mk() },
    tabs: mk(),
    exports: { stl: mk("button"), step: mk("button"), threeMf: mk("button") },
    chrome: {
      reframe: mk("button"), theme: mk("button"), cutaway: mk("button"), railToggle: mk("button"),
    },
  };
  Object.defineProperties(els.viewer, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  document.body.append(els.viewer, els.controls, els.rail, els.tabs);
  return els;
}

function mountFixture(display, { viewerState, views, meta, forceStyle } = {}) {
  const workers = {};
  const createWorker = (name) => {
    const w = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null };
    workers[name] = w;
    return w;
  };
  const els = makeElements();
  const runtime = mount(makePart(display, { views, meta }), { createWorker, elements: els, viewerState, forceStyle });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  return { runtime, els };
}

// Switch tabs, and pick a style, as a person does.
const showTab = (els, name) => els.tabs.querySelector(`button[data-part="${name}"]`).click();
const tileOf = (els, id) => els.viewer.querySelector(`.pf-view-style-tile[data-style="${id}"]`);
function pickTile(els, id) {
  const button = els.viewer.querySelector("#view-style");
  if (button.getAttribute("aria-expanded") !== "true") button.click();
  tileOf(els, id).click();
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rigState.loads = [];
  rigState.rigs = [];
  rigState.fail = false;
  rigState.gate = null;
  viewers.length = 0;
  printFrameCalls.count = 0;
  sheetFrameCalls.count = 0;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
});
afterEach(() => {
  globalThis.ResizeObserver = OriginalResizeObserver;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

test("the runtime exposes renderMode/environment and carries them in viewer state", async () => {
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  expect(runtime.declaresMaterials).toBe(true);
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.environment.list().map((e) => e.id)).toEqual(["studio", "workshop", "print-bed", "outdoor"]);
  expect(runtime.environment.list()[2]).toEqual({ id: "print-bed", label: "Print bed" });
  expect(await runtime.renderMode.set("realistic")).toBe("realistic");
  expect(runtime.getViewerState()).toMatchObject({ renderMode: "realistic" });
  expect(runtime.getViewerState()).not.toHaveProperty("environment"); // the default, never chosen
  await runtime.environment.set("studio");
  expect(runtime.getViewerState()).toMatchObject({ renderMode: "realistic", environment: "studio" });
  runtime.dispose();
});

test("renderMode.onChange and environment.onChange relay the viewer's events", async () => {
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  const modes = [];
  const envs = [];
  const offMode = runtime.renderMode.onChange((e) => modes.push(e));
  runtime.environment.onChange((id) => envs.push(id));
  await runtime.renderMode.set("realistic");
  expect(modes).toEqual([
    { mode: "cad", busy: true, error: null },
    { mode: "realistic", busy: false, error: null },
  ]);
  expect(await runtime.environment.set("outdoor")).toBe("outdoor");
  expect(runtime.environment.get()).toBe("outdoor");
  expect(envs).toEqual(["outdoor"]);
  expect(modes.at(-1)).toEqual({ mode: "realistic", busy: false, error: null }); // the rig swap reports too
  const heard = modes.length;
  offMode();
  await runtime.renderMode.set("cad");
  expect(runtime.renderMode.get()).toBe("cad");
  expect(modes).toHaveLength(heard);
  runtime.dispose();
});

test("viewerState.renderMode restores on mount", async () => {
  const { runtime } = mountFixture({ material: "brass" }, { viewerState: { renderMode: "realistic", environment: "workshop" } });
  await runtime.ready;
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
  expect(runtime.environment.get()).toBe("workshop");
  expect(rigState.loads).toEqual(["workshop"]); // the carried env, never the default first
  runtime.dispose();
});

test("the stored preference applies when no viewer state is carried", async () => {
  localStorage.setItem("partforge:renderMode", "realistic");
  localStorage.setItem("partforge:environment", "print-bed");
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
  expect(runtime.environment.get()).toBe("print-bed");
  runtime.dispose();
});

test("carried viewer state outranks the stored preference", async () => {
  localStorage.setItem("partforge:renderMode", "realistic");
  const { runtime } = mountFixture({ material: "brass" }, { viewerState: { renderMode: "cad" } });
  await runtime.ready;
  await Promise.resolve();
  expect(runtime.renderMode.get()).toBe("cad");
  expect(rigState.loads).toEqual([]);
  runtime.dispose();
});

test("the part's meta.environment is the default environment", async () => {
  const workers = {};
  const part = { ...makePart({ material: "brass" }), meta: { title: "Env Fixture", backend: "manifold", environment: "outdoor" } };
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  expect(runtime.environment.get()).toBe("outdoor");
  runtime.dispose();
});

test("a part without materials reports declaresMaterials false", async () => {
  const { runtime } = mountFixture(undefined);
  expect(runtime.declaresMaterials).toBe(false);
  runtime.dispose();
});

test("renderViews renders through the viewer in the requested mode", async () => {
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  const shots = await runtime.renderViews(["front"], { renderMode: "realistic" });
  expect(shots.map((s) => s.view)).toEqual(["front"]);
  expect(shots[0].dataUrl).toMatch(/^data:image\//);
  expect(runtime.renderMode.get()).toBe("cad"); // a capture borrows, never switches
  runtime.dispose();
});

test("the view style popover's tiles drive the viewer and persist what took effect", async () => {
  const { runtime, els } = mountFixture({ material: "brass" });
  await runtime.ready;
  const button = els.viewer.querySelector(".pf-viewcube-stack #view-style");
  const tile = (id) => els.viewer.querySelector(`.pf-view-style-tile[data-style="${id}"]`);
  expect(tile("cad").getAttribute("aria-pressed")).toBe("true");
  button.click();
  expect(button.getAttribute("aria-expanded")).toBe("true");
  tile("workshop").click();
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
  expect(runtime.environment.get()).toBe("workshop");
  await vi.waitFor(() => expect(localStorage.getItem("partforge:environment")).toBe("workshop"));
  await vi.waitFor(() => expect(localStorage.getItem("partforge:renderMode")).toBe("realistic"));
  expect(tile("workshop").getAttribute("aria-pressed")).toBe("true");
  tile("cad").click();
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("cad"));
  await vi.waitFor(() => expect(localStorage.getItem("partforge:renderMode")).toBe("cad"));
  runtime.dispose();
});

test("a layer-line material gets its print frame from the delivered pose", async () => {
  const workers = {};
  const part = makePart({ material: "pla-print" });
  // Displayed stood up a quarter turn about X, printed as built: display →
  // export is the inverse quarter turn, so the frame cannot be the identity.
  part.parts.body.place = (s, { purpose }) => (purpose === "export" ? s : s.rotate(90, [0, 0, 0], [1, 0, 0]));
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  await runtime.ready;
  expect(printFrameCalls.count).toBe(0); // lazy: nothing probes while the view is CAD
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(1); // computed on the way in
  const m = viewers[0].__subMesh("body").material.userData.patternUniforms.pfPrintFrame.value.elements;
  // A display-frame point 1mm up (+Z) is, in the export frame, 1mm along +Y.
  const q = [m[8], m[9], m[10]].map((v) => Math.round(v * 1e9) / 1e9 + 0);
  expect(q).toEqual([0, 1, 0]);
  runtime.dispose();
});

test("a canonical delivery's print frame is the export pose, still computed lazily", async () => {
  const workers = {};
  const part = makePart({ material: "pla-print" });
  // Exported lying a quarter turn about X; displayed the same way (the place applies to
  // both purposes). A canonical mesh's frame is the export pose itself, not E·D⁻¹ (identity).
  part.parts.body.place = (s) => s.rotate(90, [0, 0, 0], [1, 0, 0]);
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [{ ...payload("body"), frame: "canonical" }], ms: 1 } });
  await runtime.ready;
  expect(printFrameCalls.count).toBe(0);
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(1);
  const m = viewers[0].__subMesh("body").material.userData.patternUniforms.pfPrintFrame.value.elements;
  const q = [m[8], m[9], m[10]].map((v) => Math.round(v * 1e9) / 1e9 + 0);
  expect(q).toEqual([0, -1, 0]); // +Z rotated 90 about X
  runtime.dispose();
});

// A placed sub-part with NO material: realistic shows it as PLA, so it has
// layer lines — stood up a quarter turn for display, printed as built.
const placedPlain = () => {
  const part = makePart(undefined);
  part.parts.body.place = (s, { purpose }) => (purpose === "export" ? s : s.rotate(90, [0, 0, 0], [1, 0, 0]));
  return part;
};
const frameZ = (v) => {
  const m = v.__subMesh("body").material.userData.patternUniforms.pfPrintFrame.value.elements;
  return [m[8], m[9], m[10]].map((x) => Math.round(x * 1e9) / 1e9 + 0);
};

test("CAD builds of a placed no-material part never probe for print frames", async () => {
  const workers = {};
  const runtime = mount(placedPlain(), {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  for (let i = 0; i < 3; i++) workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  await runtime.ready;
  expect(printFrameCalls.count).toBe(0);
  expect(runtime.renderMode.get()).toBe("cad");
  runtime.dispose();
});

test("entering realistic computes a no-material part's print frame from the export pose", async () => {
  const runtime = mountPart(placedPlain());
  await runtime.ready;
  expect(printFrameCalls.count).toBe(0);
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(1);
  expect(frameZ(viewers[0])).toEqual([0, 1, 0]);
  runtime.dispose();
});

test("a delivery while realistic recomputes the frame at once; back in CAD it does not", async () => {
  const workers = {};
  const runtime = mount(placedPlain(), {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  const before = printFrameCalls.count;
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  expect(printFrameCalls.count).toBe(before + 1);
  await runtime.renderMode.set("cad");
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  expect(printFrameCalls.count).toBe(before + 1);
  runtime.dispose();
});

test("a realistic renderViews from CAD computes the frames it draws with", async () => {
  const runtime = mountPart(placedPlain());
  await runtime.ready;
  const shots = await runtime.renderViews(["front"], { renderMode: "realistic" });
  expect(shots).toHaveLength(1);
  expect(runtime.renderMode.get()).toBe("cad");
  expect(printFrameCalls.count).toBe(1);
  // The material the capture drew with is cached; switching now reuses its frame.
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(1);
  expect(frameZ(viewers[0])).toEqual([0, 1, 0]);
  runtime.dispose();
});

test("a realistic style thumbnail from CAD computes the frames it draws with", async () => {
  const runtime = mountPart(placedPlain());
  await runtime.ready;
  await viewers[0].renderStyleThumbnail("studio");
  expect(runtime.renderMode.get()).toBe("cad");
  expect(printFrameCalls.count).toBe(1);
  runtime.dispose();
});

// --- display overrides: frames follow the EFFECTIVE display (spec 2026-10-13) --------
// A placed metal sub-part: no print frame at delivery. A live switch to a layer-line
// material must get one without a rebuild — but only when realistic is drawing, and
// only when the change flips which frames the piece needs.
function mountPlacedBrass() {
  const workers = {};
  const part = makePart({ material: "brass" });
  part.parts.body.place = (s, { purpose }) => (purpose === "export" ? s : s.rotate(90, [0, 0, 0], [1, 0, 0]));
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  return { runtime, workers };
}

test("a live switch to a layer-line material computes the print frame with no rebuild; viewing changes compute nothing", async () => {
  const { runtime, workers } = mountPlacedBrass();
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(0); // brass draws no layer lines
  const posts = workers.manifold.postMessage.mock.calls.length;
  runtime.setSubPartDisplay("body", { material: "pla-print" });
  expect(printFrameCalls.count).toBe(1);
  expect(workers.manifold.postMessage.mock.calls.length).toBe(posts); // no build
  const m = viewers[0].__subMesh("body").material.userData.patternUniforms.pfPrintFrame.value.elements;
  expect([m[8], m[9], m[10]].map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([0, 1, 0]); // the export pose
  // How the user is looking never changes which frames the piece needs.
  runtime.setSubPartDisplay("body", { opacity: 0.5 });
  runtime.setSubPartDisplay("body", { opacity: 0.3 });
  runtime.setSubPartDisplay("body", { hidden: true });
  runtime.setSubPartDisplay("body", { hidden: false });
  // Nor does a swap between two layer-line materials.
  runtime.setSubPartDisplay("body", { material: "petg-print" });
  expect(printFrameCalls.count).toBe(1);
  runtime.dispose();
});

test("in CAD a live switch to a layer-line material computes nothing", async () => {
  const { runtime } = mountPlacedBrass();
  await runtime.ready;
  runtime.setSubPartDisplay("body", { material: "pla-print" });
  expect(printFrameCalls.count).toBe(0);
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(1); // computed on the way in, for the effective display
  runtime.dispose();
});

test("a carried viewerState.display is pruned for this part and applied before the first frame", async () => {
  const { runtime } = mountFixture({ material: "brass" }, {
    viewerState: { display: { ghost: { material: "oak" }, body: { material: "brass", color: 0xff0000, hidden: true } } },
  });
  await runtime.ready;
  // The unknown name is gone; the appearance key equal to the authored value is gone.
  expect(runtime.getViewerState().display).toEqual({ body: { color: 0xff0000, hidden: true } });
  expect(runtime.getSubPartDisplay("body")).toMatchObject({ hidden: true, override: { color: 0xff0000, hidden: true } });
  expect(runtime.getSubPartDisplay("ghost")).toBeNull();
  runtime.dispose();
});

test("an empty or same-value display write rebuilds nothing and publishes nothing", async () => {
  const { runtime, workers } = mountPlacedBrass();
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  runtime.setSubPartDisplay("body", { material: "pla-print" });
  const frames = printFrameCalls.count;
  const posts = workers.manifold.postMessage.mock.calls.length;
  const mat = viewers[0].__subMesh("body").material;
  const heard = vi.fn();
  runtime.onSubPartDisplayChange(heard);
  expect(runtime.setSubPartDisplay("body", {})).toEqual({ material: "pla-print" });
  expect(runtime.setSubPartDisplay("body", { bogus: 1, hidden: "false" })).toEqual({ material: "pla-print" });
  expect(heard).not.toHaveBeenCalled(); // nothing survived sanitizing: no event
  runtime.setSubPartDisplay("body", { material: "pla-print" }); // the value already drawn
  expect(viewers[0].__subMesh("body").material).toBe(mat); // not rematerialized
  expect(printFrameCalls.count).toBe(frames);
  expect(workers.manifold.postMessage.mock.calls.length).toBe(posts);
  runtime.dispose();
});

test("built-in property names are not sub-parts: hops answer null and a carried token naming them is pruned", async () => {
  const { runtime } = mountFixture({ material: "brass" }, {
    viewerState: { display: { toString: { color: 5 }, constructor: { hidden: true }, body: { hidden: true } } },
  });
  await runtime.ready;
  expect(runtime.getViewerState().display).toEqual({ body: { hidden: true } });
  expect(runtime.setSubPartDisplay("toString", { color: 5 })).toBeNull();
  expect(runtime.setSubPartDisplay("constructor", { hidden: true })).toBeNull();
  expect(runtime.getSubPartDisplay("hasOwnProperty")).toBeNull();
  expect(() => runtime.clearSubPartDisplay({ appearance: true, name: "toString" })).not.toThrow();
  expect(Object.hasOwn(Object, "material")).toBe(false); // nothing written onto the global
  runtime.dispose();
});

test("listSubParts accepts null options and falls back to the active view", async () => {
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  expect(runtime.listSubParts(null).map((r) => r.name)).toEqual(runtime.listSubParts().map((r) => r.name));
  runtime.dispose();
});

test("a part with no layer-line material never probes for print frames", async () => {
  const { runtime } = mountFixture({ material: "brass" });
  await runtime.ready;
  expect(printFrameCalls.count).toBe(0);
  runtime.dispose();
});

// partforge-cloud remounts on EVERY edit, handing getViewerState() back, so
// what that state carries decides what survives an edit.
function mountPart(part, { viewerState, build = true } = {}) {
  const workers = {};
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
    viewerState,
  });
  if (build) {
    workers.manifold.onmessage({ data: { type: "ready" } });
    workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  }
  return runtime;
}
const withMetaEnv = (environment) => {
  const part = makePart({ material: "brass" });
  part.meta = { ...part.meta, environment };
  return part;
};

test("an environment nobody chose is not carried, so a later meta.environment applies", async () => {
  const first = mountPart(makePart({ material: "brass" }));
  await first.ready;
  const carried = first.getViewerState();
  first.dispose();
  expect(carried.environment).toBeUndefined();
  const second = mountPart(withMetaEnv("outdoor"), { viewerState: carried });
  expect(second.environment.get()).toBe("outdoor");
  second.dispose();
});

test("a chosen environment carried without viewStyles outranks meta.environment", async () => {
  const first = mountPart(makePart({ material: "brass" }));
  await first.ready;
  await first.environment.set("workshop");
  const carried = first.getViewerState();
  first.dispose();
  expect(carried.environment).toBe("workshop");
  // A host's scene is for its own mount: `viewStyles` is there and names no pick.
  const second = mountPart(withMetaEnv("outdoor"), { viewerState: carried });
  expect(second.environment.get()).toBe("outdoor");
  second.dispose();
  // A state from an older partforge has no `viewStyles`: its scene still counts…
  const { viewStyles: _, ...older } = carried;
  const third = mountPart(withMetaEnv("outdoor"), { viewerState: older });
  expect(third.environment.get()).toBe("workshop");
  // …and stays chosen.
  expect(third.getViewerState().environment).toBe("workshop");
  third.dispose();
});

test("a carried realistic mode survives a remount before the first build", () => {
  const runtime = mountPart(makePart({ material: "brass" }), { viewerState: { renderMode: "realistic" }, build: false });
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.getViewerState().renderMode).toBe("realistic");
  runtime.dispose();
});

test("a realistic switch still loading is reported as realistic", async () => {
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  const runtime = mountPart(makePart({ material: "brass" }), { viewerState: { renderMode: "realistic" } });
  await runtime.ready;
  await vi.waitFor(() => expect(rigState.loads).toHaveLength(1));
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.getViewerState().renderMode).toBe("realistic");
  open();
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
  runtime.dispose();
});

test("a restore whose assets fail settles to CAD in viewer state", async () => {
  rigState.fail = true;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const runtime = mountPart(makePart({ material: "brass" }), { viewerState: { renderMode: "realistic" } });
  await runtime.ready;
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("partforge: the realistic view failed to load", expect.any(Error)));
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.getViewerState().renderMode).toBe("cad");
  runtime.dispose();
});

test("an explicit CAD before the first build cancels the carried realistic", async () => {
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  const runtime = mountPart(makePart({ material: "brass" }), { viewerState: { renderMode: "realistic" }, build: false });
  await runtime.renderMode.set("cad");
  expect(runtime.getViewerState().renderMode).toBe("cad");
  open(); // the restore's load lands after the explicit CAD: it must not win
  await vi.waitFor(() => expect(rigState.loads).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.getViewerState().renderMode).toBe("cad");
  runtime.dispose();
});

// Every remount has a fresh renderer, so a carried realistic view has to load
// its environment again: starting that at mount (not at the first build) runs
// it alongside the build, instead of showing CAD until the build and then
// waiting on the assets.
test("a carried realistic mode starts loading its environment before the first build", () => {
  const runtime = mountPart(makePart({ material: "brass" }), { viewerState: { renderMode: "realistic", environment: "workshop" }, build: false });
  expect(rigState.loads).toEqual(["workshop"]);
  expect(runtime.getViewerState().renderMode).toBe("realistic");
  runtime.dispose();
});

test("a stored realistic preference starts loading before the first build too", () => {
  localStorage.setItem("partforge:renderMode", "realistic");
  const runtime = mountPart(makePart({ material: "brass" }), { build: false });
  expect(rigState.loads).toEqual(["studio"]);
  runtime.dispose();
});

test("a realistic view that lands before the first build still grounds the part once it arrives", async () => {
  const workers = {};
  const runtime = mount(makePart({ material: "brass" }), {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
    viewerState: { renderMode: "realistic" },
  });
  await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
  await runtime.ready;
  const rig = rigState.rigs[0];
  expect(rig.setGround).toHaveBeenCalled(); // the ground came to the part when it arrived
  expect(rig.setGround.mock.calls.at(-1)[0].radius).toBeGreaterThan(0);
  expect(runtime.renderMode.get()).toBe("realistic");
  runtime.dispose();
});

// partforge-cloud's sandbox frame has an opaque origin, where merely touching
// localStorage throws. A carried realistic view still has to mount, restore
// and report — including before the first build, which is when a host that
// remounts per edit may ask for the state again.
test("with storage that throws on every access, a carried realistic view mounts, restores and reports", async () => {
  const STORES = ["localStorage", "sessionStorage"];
  const ownerOf = (key) => (Object.hasOwn(window, key) ? window : Object.getPrototypeOf(window));
  const saved = STORES.map((key) => [key, ownerOf(key), Object.getOwnPropertyDescriptor(ownerOf(key), key)]);
  const denied = () => { throw new DOMException("denied", "SecurityError"); };
  for (const key of STORES) Object.defineProperty(window, key, { configurable: true, get: denied });
  try {
    expect(() => localStorage).toThrow("denied"); // the bare globals the modules read
    expect(() => sessionStorage).toThrow("denied");
    const workers = {};
    const runtime = mount(makePart({ material: "brass" }), {
      createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
      elements: makeElements(),
      viewerState: { renderMode: "realistic", environment: "workshop" },
    });
    // Before the first build.
    expect(runtime.getViewerState()).toMatchObject({ renderMode: "realistic", environment: "workshop" });
    workers.manifold.onmessage({ data: { type: "ready" } });
    workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("body")], ms: 1 } });
    await runtime.ready;
    await vi.waitFor(() => expect(runtime.renderMode.get()).toBe("realistic"));
    expect(runtime.environment.get()).toBe("workshop");
    expect(rigState.loads).toEqual(["workshop"]);
    expect(runtime.getViewerState()).toMatchObject({ renderMode: "realistic", environment: "workshop" });
    // Choosing again (which tries to persist) must not throw either.
    await expect(runtime.environment.set("outdoor")).resolves.toBe("outdoor");
    await expect(runtime.renderMode.set("cad")).resolves.toBe("cad");
    runtime.dispose();
  } finally {
    for (const [key, owner, descriptor] of saved) {
      delete window[key];
      if (descriptor && !Object.getOwnPropertyDescriptor(owner, key)) Object.defineProperty(owner, key, descriptor);
    }
  }
});

test("a carried viewerState.featureLines (from an older mount) is simply ignored — no runtime.featureLines, no switch", async () => {
  const { runtime } = mountFixture({ material: "brass" }, {
    viewerState: { featureLines: { cad: false, studio: true } },
  });
  await runtime.ready;
  expect(runtime.featureLines).toBeUndefined();
  expect(runtime.getViewerState()).not.toHaveProperty("featureLines");
  runtime.dispose();
});

// --- laser burns: mount computes the sheet frame lazily, from data --------------
// A laser sheet in oak, posed face -Y, beside a non-sheet oak block. Realistic mode chars
// the sheet in its canonical frame, which mount computes lazily from the delivered pose and
// thickness — from data, no probe.
const SHEET_POSE = { face: "-Y", up: "+Z", at: [0, 0, 0] };
const sheetFixture = () => ({
  meta: { title: "Sheet Fixture", backend: "manifold" },
  defaults: { t: 3 },
  views: { main: { label: "Main" } },
  parts: {
    panel: sheetPart({ label: "Panel", views: ["main"], display: { material: "oak" }, material: "birch plywood",
      thickness: (p) => p.t, profile: (k) => k.shape2d([[0, 0], [30, 0], [30, 30], [0, 30]]), pose: SHEET_POSE }),
    block: { label: "Block", views: ["main"], display: { material: "oak" }, build: (k) => k.box({ size: [10, 10, 3] }) },
  },
  parameters: [{ id: "stock", title: "Stock", advanced: [{ key: "t", label: "Thickness", min: 1, max: 10, step: 0.5 }] }],
});
function mountSheets() {
  const workers = {};
  const runtime = mount(sheetFixture(), {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("panel"), payload("block")], ms: 1 } });
  return { runtime, workers };
}
const round9 = (a) => a.map((v) => Math.round(v * 1e9) / 1e9 + 0);

test("a laser sheet in a wood gets its canonical frame lazily, from the delivered pose", async () => {
  const { runtime } = mountSheets();
  await runtime.ready;
  expect(sheetFrameCalls.count).toBe(0);                      // CAD: nothing computed
  await runtime.renderMode.set("realistic");
  expect(sheetFrameCalls.count).toBe(1);                      // the panel; the block is no sheet
  const u = viewers[0].__subMesh("panel").material.userData.patternUniforms;
  expect(u.pfSheetT.value).toBe(3);
  expect(round9(u.pfSheetFrame.value.toArray())).toEqual(round9(invertRigid(composePose(poseSteps(SHEET_POSE, 3)))));
  expect(viewers[0].__subMesh("block").material.customProgramCacheKey()).not.toContain("pf-burn");
  runtime.dispose();
});

test("a delivery while realistic recomputes the sheet frame; CAD deliveries do not", async () => {
  const { runtime, workers } = mountSheets();
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  const before = sheetFrameCalls.count;
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("panel")], ms: 1 } });
  expect(sheetFrameCalls.count).toBe(before + 1);
  await runtime.renderMode.set("cad");
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("panel")], ms: 1 } });
  expect(sheetFrameCalls.count).toBe(before + 1);
  runtime.dispose();
});

test("a live switch off a wood drops the burn; back to a wood recomputes the sheet frame, no rebuild", async () => {
  const { runtime, workers } = mountSheets();
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  expect(sheetFrameCalls.count).toBe(1);
  const posts = workers.manifold.postMessage.mock.calls.length;
  runtime.setSubPartDisplay("panel", { material: "brass" });
  expect(sheetFrameCalls.count).toBe(1);
  expect(viewers[0].__subMesh("panel").material.customProgramCacheKey()).not.toContain("pf-burn");
  runtime.setSubPartDisplay("panel", { material: "walnut" });
  expect(sheetFrameCalls.count).toBe(2);
  const u = viewers[0].__subMesh("panel").material.userData.patternUniforms;
  expect(u.pfSheetT.value).toBe(3);
  runtime.setSubPartDisplay("panel", { opacity: 0.5 }); // viewing only: nothing recomputed
  expect(sheetFrameCalls.count).toBe(2);
  expect(workers.manifold.postMessage.mock.calls.length).toBe(posts);
  runtime.dispose();
});

test("a laser sheet with no material gets a sheet frame, not a print frame", async () => {
  const part = sheetFixture();
  part.parts.panel = sheetPart({ label: "Panel", views: ["main"], material: "birch plywood",
    thickness: (p) => p.t, profile: (k) => k.shape2d([[0, 0], [30, 0], [30, 30], [0, 30]]), pose: SHEET_POSE });
  const workers = {};
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("panel"), payload("block")], ms: 1 } });
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  expect(printFrameCalls.count).toBe(0);                      // no layer lines: it is no longer PLA
  expect(sheetFrameCalls.count).toBe(1);
  expect(viewers[0].__subMesh("panel").material.userData.patternUniforms.pfPlyCount.value).toBe(3);
  runtime.dispose();
});

// The stock's look is realistic-only, like the PLA default: it never makes a part declare a
// material. Hosts resolve an "auto" view style against this flag, so a forge made only of
// sheets that name no material must still read false — while it draws as plywood.
test("sheets that name no material draw as their stock but never make the part declare a material", async () => {
  const part = sheetFixture();
  part.parts = { panel: sheetPart({ label: "Panel", views: ["main"], material: "birch plywood",
    thickness: (p) => p.t, profile: (k) => k.shape2d([[0, 0], [30, 0], [30, 30], [0, 30]]), pose: SHEET_POSE }) };
  const workers = {};
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("panel")], ms: 1 } });
  await runtime.ready;
  expect(runtime.declaresMaterials).toBe(false);
  await runtime.renderMode.set("realistic");
  const u = viewers[0].__subMesh("panel").material.userData.patternUniforms;
  expect(u.pfPlyCount.value).toBe(3);                         // drawn as plywood, burning
  expect(u.pfSheetT.value).toBe(3);
  runtime.dispose();
});

// --- a delivery's frame describes the params it was BUILT at, not the live ones -------
// A lid whose outline reads H and whose pose puts its laser face at z = H: a view
// animation that moves H rebuilds it every frame, and during playback nearly every
// delivery is stale (playback moved on). Its sheet frame has to be the one for the
// params that job was dispatched with — a frame for any other H lands the laser face at
// the wrong canonical depth, and a face 0.1 mm low classifies as an engrave floor and
// draws scorched all over.
const liftPose = (H) => ({ face: "+Z", up: "+Y", at: [0, 0, H] });
const liftFixture = ({ derive } = {}) => ({
  meta: { title: "Lift Fixture", backend: "manifold" },
  defaults: { t: 3, H: 80 },
  ...(derive ? { derive } : {}),
  views: { main: { label: "Main", animations: { sink: { label: "Sink", duration: 2, easing: "linear", tracks: { H: [[0, 80], [1, 40]] } } } } },
  parts: {
    lid: sheetPart({ label: "Lid", views: ["main"], display: { material: "oak" }, material: "birch plywood",
      thickness: (p) => p.t, profile: (k, p) => k.shape2d([[0, 0], [p.H, 0], [p.H, 30], [0, 30]]), pose: (p) => liftPose(p.H) }),
  },
  parameters: [{ id: "stock", title: "Stock", advanced: [
    { key: "t", label: "Thickness", min: 1, max: 10, step: 0.5 }, { key: "H", label: "Height", min: 10, max: 200, step: 1 }] }],
});
async function mountLift(opts) {
  const workers = {};
  // A real postMessage clones; the params mount sends are its live, in-place-mutated object.
  const sent = [];
  const postMessage = (m) => { if (m?.type === "generate") sent.push({ ...m, params: { ...m.params } }); };
  const runtime = mount(liftFixture(opts), {
    createWorker: (name) => (workers[name] = { postMessage, terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("lid")], ms: 1 } });
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  const uniforms = viewers[0].__subMesh("lid").material.userData.patternUniforms;
  const generates = () => sent;
  const deliver = () => workers.manifold.onmessage({ data: { type: "meshes", meshes: [payload("lid")], ms: 5 } });
  return { runtime, uniforms, generates, deliver };
}
const liftFrame = (H) => round9(invertRigid(composePose(poseSteps(liftPose(H), 3))));

test("a delivery shown during playback is framed at the params its job was dispatched with", async () => {
  const { runtime, uniforms, generates, deliver } = await mountLift();
  expect(round9(uniforms.pfSheetFrame.value.toArray())).toEqual(liftFrame(80));
  const before = generates().length;
  let t = 1000;
  const tick = (n) => { for (let i = 0; i < n; i++) { state.renderer.animationLoop(t); t += 100; } };
  runtime.animation.play();
  tick(4);
  const first = generates()[before];
  expect(first).toBeDefined();
  deliver(); // stale: playback moved H on while it built
  expect(uniforms.pfSheetT.value).toBe(3);
  expect(round9(uniforms.pfSheetFrame.value.toArray())).toEqual(liftFrame(first.params.H));
  tick(4);
  const second = generates().at(-1);
  expect(second).not.toBe(first);
  expect(second.params.H).not.toBe(first.params.H);
  deliver(); // stale again, built at the second job's H
  expect(uniforms.pfSheetT.value).toBe(3);
  expect(round9(uniforms.pfSheetFrame.value.toArray())).toEqual(liftFrame(second.params.H));
  runtime.dispose();
});

test("a delivery whose params the main thread cannot resolve draws plain wood, never the previous frame", async () => {
  // derive refuses H below 60 on the main thread; the (fake) worker delivered anyway.
  const derive = (p) => { if (p.H < 60) throw new Error("too short"); return {}; };
  const { runtime, uniforms, generates, deliver } = await mountLift({ derive });
  expect(uniforms.pfSheetT.value).toBe(3);
  const before = generates().length;
  runtime.setParams({ H: 40 });
  await vi.waitFor(() => expect(generates().length).toBe(before + 1));
  expect(generates().at(-1).params.H).toBe(40);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  deliver();
  expect(uniforms.pfSheetT.value).toBe(0);
  runtime.dispose();
});

// The floor belongs to the part's base, not its pose (pose-mode feedback: the
// floor texture slid around while a robot arm's joint moved). A change to a key a
// pose handle writes keeps the floor's centre and size; anything else — a
// place-only slider too — places it afresh once its geometry is on screen.
async function mountHand() {
  const workers = {};
  const part = {
    ...handFixture,
    defaults: { ...handFixture.defaults, h: 40, lift: 0 },
    parameters: [...handFixture.parameters, { id: "body", title: "Body", controls: [
      { key: "h", label: "Height", min: 10, max: 200, step: 1 },
      { key: "lift", label: "Lift", min: 0, max: 200, step: 1 },
    ] }],
    parts: { palm: {
      label: "Palm",
      build: (k, p) => k.box({ min: [-24, -8, 0], max: [24, 8, p.h] }),
      views: { hand: (s, p) => s.rotate(p.wrist, [0, 0, 0], [1, 0, 0]).translate([p.lift, 0, 0]) },
    } },
  };
  const runtime = mount(part, {
    createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }),
    elements: makeElements(),
  });
  const deliver = (h) => {
    // The palm box at height h, as the worker would deliver it (canonical: place() is the viewer's).
    const p = payload("palm");
    const pos = p.positions;
    for (let i = 0; i < pos.length; i += 3) { pos[i] = pos[i] * 48 - 24; pos[i + 1] = pos[i + 1] * 16 - 8; pos[i + 2] *= h; }
    workers.manifold.onmessage({ data: { type: "meshes", meshes: [{ ...p, reads: ["h"], frame: "canonical" }], ms: 1 } });
  };
  workers.manifold.onmessage({ data: { type: "ready" } });
  deliver(40);
  await runtime.ready;
  await runtime.renderMode.set("realistic");
  const rig = rigState.rigs.at(-1);
  const generates = () => workers.manifold.postMessage.mock.calls.filter(([m]) => m.type === "generate").length;
  const fail = (message) => workers.manifold.onmessage({ data: { type: "error", message } });
  return { runtime, deliver, fail, generates, last: () => rig.setGround.mock.calls.at(-1)[0] };
}

// Held: same centre and size; the height may only have gone down.
const expectHeld = (now, was) => {
  expect({ ...now, y: 0, shadowRadius: 0 }).toEqual({ ...was, y: 0, shadowRadius: 0 }); // the shadow plane may grow
  expect(now.y).toBeLessThanOrEqual(was.y);
};

test("a handle-written edit keeps the realistic floor in place; a real change re-derives it once built", async () => {
  const { runtime, deliver, generates, last } = await mountHand();
  const placed = last();

  // Wrist is a handle key: the palm turns by matrix, the floor stays.
  const jobs0 = generates();
  runtime.setParams({ wrist: 50 });
  expect(generates()).toBe(jobs0);
  expectHeld(last(), placed);
  const turned = last();

  // A real change: the stale mesh on screen keeps the floor until the new one lands…
  runtime.setParams({ h: 120 });
  await vi.waitFor(() => expect(generates()).toBeGreaterThan(jobs0));
  expect(last()).toEqual(turned);
  // …then the floor comes to the new geometry, where the pose has it.
  deliver(120);
  const fresh = last();
  expect(fresh.radius).toBeGreaterThan(placed.radius + 10);

  // Handle-written again: held at the new place.
  runtime.setParams({ wrist: 0 });
  expectHeld(last(), fresh);
  runtime.dispose();
});

test("a place-only slider that no handle writes re-fits the floor at once", async () => {
  const { runtime, generates, last } = await mountHand();
  const placed = last();
  const jobs0 = generates();
  runtime.setParams({ lift: 50 }); // moves the base by matrix: a lifted part must not float
  expect(generates()).toBe(jobs0);
  expect(last().centerX).toBeCloseTo(placed.centerX + 50);
  runtime.dispose();
});

test("a real change that lands while the animation holds the floor re-fits once that hold drops", async () => {
  const { runtime, deliver, generates, last } = await mountHand();
  const placed = last();
  const viewer = viewers.at(-1);
  viewer.holdGround(true, "animation");
  const jobs0 = generates();
  runtime.setParams({ h: 120 });
  await vi.waitFor(() => expect(generates()).toBeGreaterThan(jobs0));
  deliver(120);
  expect(last()).toEqual(placed); // the animation's hold still stands
  viewer.holdGround(false, "animation");
  runtime.setParams({ wrist: 10 }); // a pose-only edit: its showView finds the floor free
  expect(last().radius).toBeGreaterThan(placed.radius + 10);
  runtime.dispose();
});

test("a real change whose build fails lets the floor go rather than holding it for good", async () => {
  const { runtime, fail, generates } = await mountHand();
  const viewer = viewers.at(-1);
  const jobs0 = generates();
  runtime.setParams({ h: 120 });
  await vi.waitFor(() => expect(generates()).toBeGreaterThan(jobs0));
  expect(viewer.isGroundHeld()).toBe(true); // the stale mesh keeps the floor meanwhile
  fail("boom");
  expect(viewer.isGroundHeld()).toBe(false);
  runtime.dispose();
});

// --- a look for every tab (view-looks.js) ---------------------------------------
const TABS = { main: { default: true }, print: {}, showcase: { style: "workshop" } };
const mountTabs = async (options) => {
  const mounted = mountFixture(undefined, { views: TABS, ...options });
  await mounted.runtime.ready;
  const picks = [];
  mounted.runtime.viewStyle.onPick((e) => picks.push(e));
  return { ...mounted, picks };
};
const looksLike = (runtime, mode, environment) => vi.waitFor(() => {
  expect(runtime.renderMode.get()).toBe(mode);
  if (environment) expect(runtime.environment.get()).toBe(environment);
});
const storedStyle = () => [localStorage.getItem("partforge:renderMode"), localStorage.getItem("partforge:environment")];
const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});
function gateLoads() {
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  return () => { rigState.gate = null; open(); };
}

test("each tab opens in its look, and none of it is a pick", async () => {
  const { runtime, els, picks } = await mountTabs();
  expect(rigState.loads).toEqual([]); // no preloading
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  expect(runtime.viewStyle.get()).toBe("print-bed");
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  expect(tileOf(els, "workshop").getAttribute("aria-pressed")).toBe("true");
  showTab(els, "main");
  expect(runtime.renderMode.get()).toBe("cad");
  expect(tileOf(els, "cad").getAttribute("aria-pressed")).toBe("true");
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  expect(rigState.loads).toEqual(["print-bed", "workshop"]);
  expect(picks).toEqual([]);
  expect(runtime.getViewerState()).toMatchObject({ viewStyles: {}, renderMode: "realistic", environment: "print-bed" });
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("a part that opens on its print tab opens on the bed, and a pick there is not the main tab's", async () => {
  localStorage.setItem("partforge:renderMode", "cad"); // remembered from another part
  const { runtime, els, picks } = await mountTabs({ views: { main: {}, print: { default: true } } });
  expect(runtime.getView()).toBe("print");
  await looksLike(runtime, "realistic", "print-bed");
  pickTile(els, "cel");
  await vi.waitFor(() => expect(picks).toEqual([{ view: "print", style: "cel", main: false }]));
  expect(storedStyle()).toEqual(["cad", null]);
  showTab(els, "main");
  await looksLike(runtime, "cad");
  runtime.dispose();
});

test("a remount on a tab opens straight in that tab's look", async () => {
  const first = await mountTabs();
  showTab(first.els, "print");
  await looksLike(first.runtime, "realistic", "print-bed");
  const viewerState = first.runtime.getViewerState();
  first.runtime.dispose();
  rigState.loads = [];
  // The edit gave the tab a style: it shows at once, whatever was on screen.
  const second = await mountTabs({ viewerState, views: { ...TABS, print: { style: "outdoor" } } });
  expect(second.runtime.getView()).toBe("print");
  await looksLike(second.runtime, "realistic", "outdoor");
  expect(rigState.loads).toEqual(["outdoor"]);
  second.runtime.dispose();
});

test("a popover pick fires once, after it succeeds", async () => {
  const { runtime, els, picks } = await mountTabs();
  pickTile(els, "cel");
  expect(picks).toEqual([]);
  await vi.waitFor(() => expect(picks).toEqual([{ view: "main", style: "cel", main: true }]));
  expect(runtime.renderMode.get()).toBe("cel");
  expect(runtime.getViewerState().viewStyles).toEqual({ main: "cel" });
  expect(storedStyle()).toEqual(["cel", null]);
  pickTile(els, "outdoor");
  await vi.waitFor(() => expect(picks).toHaveLength(2));
  expect(storedStyle()).toEqual(["realistic", "outdoor"]);
  runtime.dispose();
});

test("a pick on another tab is reported as such and never stored", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  pickTile(els, "outdoor");
  await vi.waitFor(() => expect(picks).toEqual([{ view: "showcase", style: "outdoor", main: false }]));
  expect(runtime.getViewerState().viewStyles).toEqual({ showcase: "outdoor" });
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("a part with no views reports its one look as the main tab", async () => {
  const els = makeElements();
  const part = makePart();
  delete part.views;
  part.parts.body.views = undefined;
  els.tabs.innerHTML = '<button data-part="main" class="on">Main</button>';
  const runtime = mount(part, { createWorker: () => ({ postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }), elements: els });
  const picks = [];
  runtime.viewStyle.onPick((e) => picks.push(e));
  pickTile(els, "cel");
  await vi.waitFor(() => expect(picks).toEqual([{ view: "", style: "cel", main: true }]));
  expect(runtime.getViewerState().viewStyles).toEqual({ "": "cel" });
  runtime.dispose();
});

test("a failed pick changes nothing", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  quiet();
  rigState.fail = "outdoor";
  const errors = [];
  runtime.renderMode.onChange((e) => { if (e.error) errors.push(e); });
  pickTile(els, "outdoor");
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  await settle();
  expect(picks).toEqual([]);
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(runtime.renderMode.get()).toBe("realistic");
  expect(runtime.environment.get()).toBe("workshop");
  expect(tileOf(els, "workshop").getAttribute("aria-pressed")).toBe("true");
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("a failed pick that overtook the tab's own scene gives the tab that scene, not the last tab's", async () => {
  const { runtime, els, picks } = await mountTabs({ views: { ...TABS, main: { default: true, style: "studio" } } });
  await looksLike(runtime, "realistic", "studio");
  quiet();
  const open = gateLoads();
  showTab(els, "print");
  rigState.fail = "outdoor";
  pickTile(els, "outdoor");
  open();
  await looksLike(runtime, "realistic", "print-bed");
  expect(picks).toEqual([]);
  expect(runtime.getViewerState().viewStyles).toEqual({});
  runtime.dispose();
});

test("a scene that fails on a tab switch shows CAD and is tried again", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  quiet();
  rigState.fail = "print-bed";
  showTab(els, "print");
  await looksLike(runtime, "cad");
  expect(picks).toEqual([]);
  expect(runtime.getViewerState().viewStyles).toEqual({});
  rigState.fail = false;
  showTab(els, "main");
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  runtime.dispose();
});

test("while a scene loads, the look already showing stays", async () => {
  const { runtime, els } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  const open = gateLoads();
  const modes = [];
  runtime.renderMode.onChange((e) => modes.push(e.mode));
  showTab(els, "print");
  await settle();
  expect(runtime.renderMode.get()).toBe("realistic");
  open();
  await looksLike(runtime, "realistic", "print-bed");
  await settle();
  expect(new Set(modes)).toEqual(new Set(["realistic"])); // never a flash of CAD
  runtime.dispose();
});

test("fast switching: the last tab wins", async () => {
  const { runtime, els } = await mountTabs();
  const open = gateLoads();
  showTab(els, "print");
  showTab(els, "showcase");
  showTab(els, "main");
  const modes = [];
  runtime.renderMode.onChange((e) => modes.push(e.mode));
  open();
  await settle();
  await settle();
  expect(runtime.renderMode.get()).toBe("cad");
  expect(modes).not.toContain("realistic");
  runtime.dispose();
});

test("a pick still loading is carried", async () => {
  const first = await mountTabs();
  const open = gateLoads();
  pickTile(first.els, "outdoor");
  const viewerState = first.runtime.getViewerState();
  expect(viewerState.viewStyles).toEqual({ main: "outdoor" });
  first.runtime.dispose();
  open();
  await settle();
  expect(first.picks).toEqual([]); // nothing fires after dispose
  expect(storedStyle()).toEqual([null, null]);
  const second = await mountTabs({ viewerState });
  await looksLike(second.runtime, "realistic", "outdoor");
  second.runtime.dispose();
});

test("clicking the open tab leaves a pick loading there alone", async () => {
  const { runtime, els, picks } = await mountTabs();
  const open = gateLoads();
  pickTile(els, "outdoor");
  showTab(els, "main");
  expect(tileOf(els, "outdoor").dataset.busy).toBe("true");
  open();
  await vi.waitFor(() => expect(picks).toEqual([{ view: "main", style: "outdoor", main: true }]));
  expect(runtime.environment.get()).toBe("outdoor");
  expect(storedStyle()).toEqual(["realistic", "outdoor"]);
  runtime.dispose();
});

test("clicking the open tab while a pick there fails still keeps the tab's scene", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  quiet();
  const errors = [];
  runtime.renderMode.onChange((e) => { if (e.error) errors.push(e.error); });
  const open = gateLoads();
  rigState.fail = "outdoor";
  pickTile(els, "outdoor");
  showTab(els, "showcase");
  open();
  await vi.waitFor(() => expect(errors).toEqual(["couldn't load that environment"]));
  await settle();
  expect(runtime.renderMode.get()).toBe("realistic");
  expect(runtime.environment.get()).toBe("workshop");
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(picks).toEqual([]);
  runtime.dispose();
});

test("clicking the open tab tries a scene that failed again", async () => {
  const { runtime, els } = await mountTabs();
  quiet();
  rigState.fail = "print-bed";
  showTab(els, "print");
  await vi.waitFor(() => expect(rigState.loads).toEqual(["print-bed"]));
  await settle();
  expect(runtime.renderMode.get()).toBe("cad");
  rigState.fail = false;
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  runtime.dispose();
});

// Pick `style` on the main tab, then leave for `print` before its scene lands.
async function leavePickLoading(style, failing = false) {
  const mounted = await mountTabs();
  const open = gateLoads();
  pickTile(mounted.els, style);
  showTab(mounted.els, "print");
  expect(tileOf(mounted.els, style).dataset.busy).toBeUndefined();
  if (failing) { quiet(); rigState.fail = style; }
  open();
  await looksLike(mounted.runtime, "realistic", "print-bed");
  await settle();
  expect(mounted.picks).toEqual([]);
  expect(storedStyle()).toEqual([null, null]);
  expect(mounted.runtime.getViewerState().viewStyles).toEqual({ main: style });
  return mounted;
}
const captureScene = async (runtime) => {
  const spy = vi.spyOn(viewers.at(-1), "renderViews").mockResolvedValue([]);
  await runtime.renderViews(["iso"], { renderMode: "realistic" });
  const { environment } = spy.mock.calls[0][1];
  spy.mockRestore();
  return environment;
};

test("a pick left loading by a tab switch is confirmed when its tab is reopened", async () => {
  const { runtime, els, picks } = await leavePickLoading("outdoor");
  expect(await captureScene(runtime)).toBe("studio");
  showTab(els, "main");
  await vi.waitFor(() => expect(picks).toEqual([{ view: "main", style: "outdoor", main: true }]));
  expect(runtime.environment.get()).toBe("outdoor");
  expect(storedStyle()).toEqual(["realistic", "outdoor"]);
  expect(await captureScene(runtime)).toBe("outdoor");
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  showTab(els, "main");
  await looksLike(runtime, "realistic", "outdoor");
  await settle();
  expect(picks).toHaveLength(1); // reported once
  runtime.dispose();
});

test("a pick left loading that fails when its tab is reopened is dropped", async () => {
  const { runtime, els, picks } = await leavePickLoading("outdoor", true);
  showTab(els, "main");
  await looksLike(runtime, "cad");
  await settle();
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(runtime.environment.get()).toBe("studio");
  expect(picks).toEqual([]);
  expect(storedStyle()).toEqual([null, null]);
  expect(await captureScene(runtime)).toBe("studio");
  runtime.dispose();
});

test("a remount carries an unconfirmed pick", async () => {
  const first = await leavePickLoading("outdoor");
  const viewerState = first.runtime.getViewerState();
  first.runtime.dispose();
  const second = await mountTabs({ viewerState });
  showTab(second.els, "main");
  await looksLike(second.runtime, "realistic", "outdoor");
  second.runtime.dispose();
});

test("unconfirmed picks on two tabs are each confirmed on their own", async () => {
  const { runtime, els, picks } = await mountTabs();
  const open = gateLoads();
  pickTile(els, "outdoor");
  showTab(els, "print");
  pickTile(els, "studio");
  showTab(els, "showcase");
  expect(runtime.getViewerState().viewStyles).toEqual({ main: "outdoor", print: "studio" });
  open();
  await looksLike(runtime, "realistic", "workshop");
  await settle();
  expect(picks).toEqual([]);
  showTab(els, "print");
  await vi.waitFor(() => expect(picks).toEqual([{ view: "print", style: "studio", main: false }]));
  expect(storedStyle()).toEqual([null, null]);
  showTab(els, "main");
  await vi.waitFor(() => expect(picks).toHaveLength(2));
  expect(picks[1]).toEqual({ view: "main", style: "outdoor", main: true });
  runtime.dispose();
});

test("a failed pick on a CAD tab puts the environment back, and the error stands", async () => {
  const { runtime, els } = await mountTabs();
  quiet();
  rigState.fail = "outdoor";
  const envs = [], modes = [];
  runtime.environment.onChange((id) => envs.push(id));
  runtime.renderMode.onChange((e) => modes.push(e));
  pickTile(els, "outdoor");
  await vi.waitFor(() => expect(envs).toEqual(["outdoor", "studio"]));
  await settle();
  expect(runtime.environment.get()).toBe("studio");
  expect(runtime.getViewerState()).not.toHaveProperty("environment"); // nobody named studio
  expect(modes.at(-1).error).toBe("couldn't load realistic view");
  runtime.dispose();
});

test("setMain changes the main tab without an event", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  await runtime.viewStyle.setMain("cel");
  expect(runtime.environment.get()).toBe("print-bed");
  expect(runtime.renderMode.get()).toBe("realistic");
  showTab(els, "main");
  await looksLike(runtime, "cel");
  expect(runtime.getViewerState().viewStyles).toEqual({ main: "cel" });
  await runtime.viewStyle.setMain(null);
  expect(runtime.renderMode.get()).toBe("cad");
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(picks).toEqual([]);
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("setMain from another tab leaves a pick loading there alone", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  const open = gateLoads();
  pickTile(els, "outdoor");
  await runtime.viewStyle.setMain("cel");
  open();
  await vi.waitFor(() => expect(picks).toEqual([{ view: "showcase", style: "outdoor", main: false }]));
  expect(runtime.getViewerState().viewStyles).toEqual({ main: "cel", showcase: "outdoor" });
  runtime.dispose();
});

test("force covers every tab and is never carried", async () => {
  const { runtime, els, picks } = await mountTabs({ forceStyle: "cel" });
  await looksLike(runtime, "cel");
  showTab(els, "print");
  await settle();
  expect(runtime.renderMode.get()).toBe("cel");
  expect(rigState.loads).toEqual([]);
  expect(runtime.getViewerState().viewStyles).toEqual({});
  await runtime.viewStyle.force("outdoor");
  expect(runtime.viewStyle.get()).toBe("outdoor");
  expect(runtime.environment.get()).toBe("outdoor");
  await runtime.viewStyle.force(null);
  expect(runtime.environment.get()).toBe("print-bed");
  expect(picks).toEqual([]);
  runtime.dispose();
});

test("under a forced look a popover click changes and reports nothing", async () => {
  const { runtime, els, picks } = await mountTabs({ forceStyle: "cel" });
  await looksLike(runtime, "cel");
  pickTile(els, "cad");
  await settle();
  expect(runtime.renderMode.get()).toBe("cel");
  expect(tileOf(els, "cel").getAttribute("aria-pressed")).toBe("true");
  expect(tileOf(els, "cad").dataset.busy).toBeUndefined();
  expect(picks).toEqual([]);
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("renderMode.set and environment.set act on the current tab, for this mount", async () => {
  const { runtime, els, picks } = await mountTabs();
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  expect(await runtime.environment.set("outdoor")).toBe("outdoor");
  showTab(els, "main");
  expect(runtime.renderMode.get()).toBe("cad");
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "outdoor");
  expect(await runtime.renderMode.set("cel")).toBe("cel");
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  showTab(els, "showcase");
  await looksLike(runtime, "cel");
  expect(runtime.getViewerState().viewStyles).toEqual({});
  expect(picks).toEqual([]);
  expect(storedStyle()).toEqual([null, null]);
  runtime.dispose();
});

test("an unnamed realistic switch ignores the last tab's scene", async () => {
  for (const [meta, scene] of [[undefined, "studio"], [{ environment: "outdoor" }, "outdoor"]]) {
    sessionStorage.clear();
    const { runtime, els } = await mountTabs({ meta });
    showTab(els, "print");
    await looksLike(runtime, "realistic", "print-bed");
    showTab(els, "main");
    expect(await runtime.renderMode.set("realistic")).toBe("realistic");
    expect(runtime.environment.get()).toBe(scene);
    runtime.dispose();
  }
});

test("realistic on a tab that is already realistic keeps its scene", async () => {
  const { runtime, els } = await mountTabs();
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  expect(await runtime.renderMode.set("realistic")).toBe("realistic");
  expect(runtime.environment.get()).toBe("print-bed");
  runtime.dispose();
});

test("an environment id nobody knows still reads as studio", async () => {
  const { runtime, els } = await mountTabs();
  showTab(els, "print");
  await looksLike(runtime, "realistic", "print-bed");
  expect(await runtime.environment.set("nope")).toBe("studio");
  runtime.dispose();
});

test("a host switch that fails puts the tab's host-set look back", async () => {
  const { runtime, els } = await mountTabs();
  quiet();
  rigState.fail = "studio";
  expect(await runtime.renderMode.set("realistic")).toBe("cad");
  expect(runtime.viewStyle.get()).toBe("cad");
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "workshop");
  expect(await runtime.environment.set("outdoor")).toBe("outdoor");
  expect(await runtime.environment.set("studio")).toBe("outdoor");
  showTab(els, "main");
  expect(runtime.renderMode.get()).toBe("cad");
  showTab(els, "showcase");
  await looksLike(runtime, "realistic", "outdoor");
  runtime.dispose();
});

test("an agent capture uses one scene whichever tab is open", async () => {
  const { runtime, els } = await mountTabs();
  const renderViews = vi.spyOn(viewers[0], "renderViews");
  for (const tab of ["main", "print", "showcase"]) {
    showTab(els, tab);
    await runtime.renderViews(["iso"], { renderMode: "realistic" });
  }
  await runtime.viewStyle.setMain("workshop");
  await runtime.renderViews(["iso"], { renderMode: "realistic" });
  expect(renderViews.mock.calls.map(([, opts]) => opts)).toEqual(
    ["studio", "studio", "studio", "workshop"].map((environment) => ({ renderMode: "realistic", environment })),
  );
  runtime.dispose();
});

test("a look change builds nothing", async () => {
  // One piece per tab: a piece shared between tabs is rebuilt on a switch, look or no look.
  const part = makePart(undefined, { views: TABS });
  const { body } = part.parts;
  part.parts = Object.fromEntries(Object.keys(TABS).map((tab) => [tab, { ...body, views: [tab] }]));
  const worker = { terminate: vi.fn(), onmessage: null, postMessage: vi.fn((job) => {
    if (job.type !== "generate") return;
    queueMicrotask(() => worker.onmessage({ data: { type: "meshes", meshes: job.subparts.map(payload), ms: 1 } }));
  }) };
  const els = makeElements();
  const runtime = mount(part, { createWorker: () => worker, elements: els });
  worker.onmessage({ data: { type: "ready" } });
  for (const tab of ["print", "showcase", "main"]) { showTab(els, tab); await runtime.whenSettled(); }
  worker.postMessage.mockClear();
  for (const [tab, mode] of [["print", "realistic"], ["showcase", "realistic"], ["main", "cad"]]) {
    showTab(els, tab);
    await looksLike(runtime, mode);
  }
  const picks = [];
  runtime.viewStyle.onPick((e) => picks.push(e.style));
  for (const id of ["cel", "outdoor", "cad"]) {
    pickTile(els, id);
    await vi.waitFor(() => expect(picks.at(-1)).toBe(id));
  }
  await runtime.viewStyle.setMain("workshop");
  await settle();
  expect(worker.postMessage).not.toHaveBeenCalled();
  runtime.dispose();
});

test("a pick listener that throws costs only itself, and one that disposes ends it", async () => {
  const { runtime, els } = await mountTabs();
  const warn = quiet();
  const heard = [];
  const off = runtime.viewStyle.onPick(() => heard.push("gone"));
  off();
  runtime.viewStyle.onPick(() => { throw new Error("boom"); });
  runtime.viewStyle.onPick(() => { heard.push("second"); runtime.dispose(); });
  runtime.viewStyle.onPick(() => heard.push("after dispose"));
  pickTile(els, "cel");
  await vi.waitFor(() => expect(heard).toEqual(["second"]));
  await settle();
  expect(heard).toEqual(["second"]);
  expect(warn).toHaveBeenCalledWith("partforge: view-style pick listener failed", expect.any(Error));
});

// --- a scene that is slow to arrive ---------------------------------------------
const busyTiles = (els) => [...els.viewer.querySelectorAll(".pf-view-style-tile[data-busy]")].map((t) => t.dataset.style);
const pressedTiles = (els) => [...els.viewer.querySelectorAll('.pf-view-style-tile[aria-pressed="true"]')].map((t) => t.dataset.style);

test("while a tab's scene loads the popover presses that tab's tile, busy", async () => {
  const { runtime, els } = await mountTabs();
  const open = gateLoads();
  showTab(els, "print");
  expect(runtime.renderMode.get()).toBe("cad");
  expect([pressedTiles(els), busyTiles(els)]).toEqual([["print-bed"], ["print-bed"]]);
  els.viewer.querySelector("#view-style").click(); // opening the popover draws the same
  expect([pressedTiles(els), busyTiles(els)]).toEqual([["print-bed"], ["print-bed"]]);
  open();
  await looksLike(runtime, "realistic", "print-bed");
  expect([pressedTiles(els), busyTiles(els)]).toEqual([["print-bed"], []]);
  runtime.dispose();
});

test("a tab's scene that fails leaves CAD pressed and nothing busy", async () => {
  const { runtime, els } = await mountTabs();
  quiet();
  const open = gateLoads();
  rigState.fail = "print-bed";
  showTab(els, "print");
  expect(busyTiles(els)).toEqual(["print-bed"]);
  open();
  await vi.waitFor(() => expect(busyTiles(els)).toEqual([]));
  expect(pressedTiles(els)).toEqual(["cad"]);
  expect(runtime.renderMode.get()).toBe("cad");
  runtime.dispose();
});

test("the opening tab's scene, asked for before the popover exists, is pressed and busy", async () => {
  const open = gateLoads();
  const { runtime, els } = await mountTabs({ views: { main: { style: "outdoor" } } });
  expect([pressedTiles(els), busyTiles(els)]).toEqual([["outdoor"], ["outdoor"]]);
  open();
  await looksLike(runtime, "realistic", "outdoor");
  expect(busyTiles(els)).toEqual([]);
  runtime.dispose();
});

test("a realistic look with no scene named presses the scene it is loading", async () => {
  const open = gateLoads();
  const { runtime, els } = await mountTabs({ meta: { environment: "workshop" }, viewerState: { viewStyles: { main: "realistic" } } });
  expect([pressedTiles(els), busyTiles(els)]).toEqual([["workshop"], ["workshop"]]);
  open();
  await looksLike(runtime, "realistic", "workshop");
  runtime.dispose();
});

test("the stage is marked while a scene is on screen, and only then", async () => {
  const { runtime, els } = await mountTabs({ views: { ...TABS, main: { default: true, style: "studio" } } });
  await looksLike(runtime, "realistic", "studio");
  expect(els.viewer.hasAttribute("data-pf-scene")).toBe(true); // the opening look
  await runtime.renderMode.set("cel");
  expect(els.viewer.hasAttribute("data-pf-scene")).toBe(false);
  const open = gateLoads();
  showTab(els, "print");
  expect(els.viewer.hasAttribute("data-pf-scene")).toBe(false); // still loading
  open();
  await looksLike(runtime, "realistic", "print-bed");
  expect(els.viewer.hasAttribute("data-pf-scene")).toBe(true);
  runtime.dispose();
  expect(els.viewer.hasAttribute("data-pf-scene")).toBe(false);
});

test("empty viewStyles open the part's own looks, whatever this browser stored", async () => {
  localStorage.setItem("partforge:renderMode", "realistic");
  localStorage.setItem("partforge:environment", "outdoor");
  const { runtime } = await mountTabs({ viewerState: { viewStyles: {} } });
  await settle();
  expect(runtime.renderMode.get()).toBe("cad");
  expect(rigState.loads).toEqual([]);
  runtime.dispose();
});

// A showcase tab whose autoplay lifts the part 40 mm. Returns the floor its scene ends with.
async function autoplayFloor(slow) {
  sessionStorage.clear();
  const part = makePart(undefined, { views: {
    main: { default: true },
    showcase: { style: "workshop", animations: { rise: {
      label: "Rise", duration: 1, easing: "linear", autoplay: true,
      tracks: { lift: [[0, 0], [1, 40]] },
    } } },
  } });
  part.defaults.lift = 0;
  part.parts.body.place = (s, { p }) => s.translate([0, 0, p.lift]);
  part.parameters[0].advanced.push({ key: "lift", label: "Lift", min: 0, max: 40, step: 1 });
  const workers = {};
  const els = makeElements();
  const runtime = mount(part, { elements: els, createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }) });
  workers.manifold.onmessage({ data: { type: "ready" } });
  workers.manifold.onmessage({ data: { type: "meshes", meshes: [{ ...payload("body"), reads: ["h"], frame: "canonical" }], ms: 1 } });
  await runtime.ready;
  let now = 1000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const frames = (n) => { for (let i = 0; i < n; i++) { now += 50; state.renderer.animationLoop(now); } };
  const open = gateLoads();
  showTab(els, "showcase");
  if (!slow) { open(); await looksLike(runtime, "realistic", "workshop"); }
  frames(12);
  const lifted = viewers.at(-1).__subMesh("body").matrix.elements[14];
  if (slow) { open(); await looksLike(runtime, "realistic", "workshop"); }
  frames(30);
  const { shadowRadius: _, ...floor } = rigState.rigs.at(-1).setGround.mock.calls.at(-1)[0];
  runtime.dispose();
  clock.mockRestore();
  return { floor, lifted };
}

test("a scene landing during a tab's autoplay puts the floor where a fast one does", async () => {
  const fast = await autoplayFloor(false);
  const slow = await autoplayFloor(true);
  expect(slow.lifted).toBeGreaterThan(5); // the part had left the floor when the scene landed
  expect(slow.floor).toEqual(fast.floor);
});

// --- the floor of a tab whose piece is not built yet ------------------------------
const cube = (name, size) => {
  const p = payload(name);
  return { ...p, positions: p.positions.map((v) => v * size), reads: ["h"], frame: "canonical" };
};
const RISE = { label: "Rise", duration: 1, easing: "linear", autoplay: true, tracks: { lift: [[0, 0], [1, 40]] } };
// A main tab with its own piece, and a workshop tab whose pieces lift 40 mm on opening and
// are not built until `deliver` sends them.
async function mountUnbuiltTab({ mainStyle = "cad", mainSize, pieces = ["own"], rise = RISE, capAt = null }) {
  sessionStorage.clear();
  const part = makePart(undefined, { views: {
    main: { default: true, style: mainStyle },
    showcase: { style: "workshop", animations: { rise } },
  } });
  part.defaults.lift = 0;
  part.parameters[0].advanced.push({ key: "lift", label: "Lift", min: 0, max: 40, step: 1 });
  part.parts.body.views = ["main"];
  const own = (extra) => ({
    label: "Own", views: ["showcase"], place: (s, { p }) => s.translate([0, 0, p.lift]),
    build: (k, p) => k.box({ min: [0, 0, 0], max: [p.h, p.h, p.h] }), ...extra,
  });
  for (const name of pieces) part.parts[name] = own();
  if (capAt != null) part.parts.cap = own({ enabled: (p) => p.lift > capAt });
  const workers = {};
  const els = makeElements();
  const runtime = mount(part, { elements: els, createWorker: (name) => (workers[name] = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null }) });
  const deliver = (sizes, type = "meshes") => workers.manifold.onmessage({ data: { type, meshes: Object.entries(sizes).map(([n, s]) => cube(n, s)), ms: 1 } });
  workers.manifold.onmessage({ data: { type: "ready" } });
  deliver({ body: mainSize });
  await runtime.ready;
  if (mainStyle !== "cad") await looksLike(runtime, mainStyle === "cel" ? "cel" : "realistic", mainStyle === "cel" ? undefined : mainStyle);
  let now = 1000;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const frames = (n, ms = 50) => { for (let i = 0; i < n; i++) { now += ms; state.renderer.animationLoop(now); } };
  const viewer = viewers.at(-1);
  return {
    runtime, els, deliver, frames, viewer,
    // From another scene the mode and environment already read as the new ones.
    landed: async () => {
      await looksLike(runtime, "realistic", "workshop");
      await vi.waitFor(() => expect(viewer.isRealisticPending()).toBe(false));
    },
    floor: () => rigState.rigs.at(-1).setGround.mock.calls.at(-1)?.[0],
    end: () => { runtime.dispose(); clock.mockRestore(); },
  };
}
// Where a cube of this size stands before it lifts (each view is centred on the origin).
function expectFloorOf(floor, size) {
  expect(floor.footprintMm).toBeCloseTo(size);
  expect(floor.radius).toBeCloseTo((size * Math.sqrt(3)) / 2);
  expect(floor.y).toBeCloseTo(-size / 2);
  expect(floor.centerX).toBeCloseTo(0);
  expect(floor.centerZ).toBeCloseTo(0);
}

for (const mainStyle of ["cad", "cel", "print-bed"]) {
  for (const [mainSize, size] of [[100, 1], [1, 100]]) {
    for (const landing of ["before", "after"]) {
      test(`from a ${mainStyle} tab, ${mainSize} mm to ${size} mm: a scene landing ${landing} the new tab's piece takes that piece's floor`, async () => {
        const m = await mountUnbuiltTab({ mainStyle, mainSize });
        const open = gateLoads();
        const land = async () => { open(); await m.landed(); };
        showTab(m.els, "showcase");
        m.frames(1, 0); // the animation takes its hold with nothing on screen yet
        expect(m.viewer.isGroundHeld()).toBe(true);
        if (landing === "before") await land();
        m.deliver({ own: size });
        expect(m.viewer.__subMesh("own").visible).toBe(true);
        if (landing === "after") { m.frames(12); await land(); }
        m.frames(30);
        m.deliver({ own: size }); // playback outdated the first build: this is the one that stays
        expect(m.viewer.__subMesh("own").matrix.elements[14]).toBeCloseTo(40);
        expectFloorOf(m.floor(), size);
        m.end();
      });
    }
  }
}

// Fades, so no param changes and the build stays current: its batches are shown.
const FADE = { label: "Fade", duration: 1, autoplay: true, opacity: { own: [[0, 0.5], [1, 1]] } };
for (const landing of ["before", "after"]) {
  test(`a tab built in batches takes the floor of all of it, with the scene landing ${landing}`, async () => {
    const m = await mountUnbuiltTab({ mainSize: 10, pieces: ["own", "big"], rise: FADE });
    const open = gateLoads();
    const land = async () => { open(); await m.landed(); };
    showTab(m.els, "showcase");
    m.frames(1);
    if (landing === "before") await land();
    m.deliver({ own: 1 }, "meshes-partial");
    expect(m.viewer.__subMesh("own").visible).toBe(true);
    m.frames(2);
    m.deliver({ own: 1, big: 100 });
    if (landing === "after") await land();
    expect(m.viewer.isGroundHeld()).toBe(true);
    expectFloorOf(m.floor(), 100);
    m.end();
  });
}

test("a piece an animation switches on in its own tab does not move the floor", async () => {
  const m = await mountUnbuiltTab({ mainSize: 10, capAt: 20 });
  showTab(m.els, "showcase");
  await looksLike(m.runtime, "realistic", "workshop");
  m.deliver({ own: 10 });
  m.frames(5);
  const { shadowRadius: _a, ...placed } = m.floor();
  expectFloorOf(placed, 10);
  m.frames(12); // past the lift that enables the cap: not built, so the view waits for it
  expect(m.viewer.__subMesh("own").visible).toBe(false);
  m.deliver({ cap: 100 });
  expect(m.viewer.__subMesh("cap").visible).toBe(true);
  const { shadowRadius: _b, ...after } = m.floor();
  expect(after).toEqual(placed);
  m.end();
});
