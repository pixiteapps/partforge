// @vitest-environment happy-dom
// The workbench (createViewer's `floor: "mat"`): the live look, and that no
// agent-facing capture is drawn in it. The renderer is viewer-capture-view's fake.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  renderer: null,
  drawn: [],
  lastRenderScene: null,
  lastCamera: null,
  disposeCounts: null,
  disposedMaterials: null,
  shadow: null,
  lineDraws: null,
  targets: null,
}));

const OriginalResizeObserver = globalThis.ResizeObserver;

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal();
  class FakeRenderer {
    constructor() {
      this.domElement = document.createElement("canvas");
      this.localClippingEnabled = false;
      this.frames = 0;
      state.renderer = this;
    }
    getContext() { return { getContextAttributes: () => ({ stencil: true }) }; }
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    setAnimationLoop(callback) { this.animationLoop = callback; }
    // Record which scene was handed to render(), and arm dispose counters on the
    // meshes present at draw time — the finally-block disposal fires afterwards.
    render(scene, camera) {
      this.frames += 1;
      // WebGLRenderer calls each object's onBeforeRender just before drawing it;
      // LineSegments2's resets its material's resolution to getViewport()'s (canvas) size.
      // Record what each visible fat line is drawn at.
      state.lineDraws = [];
      scene.traverseVisible((o) => {
        if (!o.isLineSegments2) return;
        o.onBeforeRender(this, scene, camera, o.geometry, o.material);
        state.lineDraws.push({ line: o, resolution: o.material.resolution.toArray() });
      });
      state.lastRenderScene = scene;
      const of = (type) => scene.children.find((o) => o.type === type);
      const meshes = [];
      scene.traverseVisible((o) => { if (o.isMesh && !o.isLineSegments2) meshes.push(o); });
      state.drawn.push({
        bg: scene.background?.getHex?.(), hemisphere: of("HemisphereLight")?.intensity,
        directional: scene.children.filter((o) => o.isDirectionalLight && o.visible).map((o) => o.intensity),
        mat: meshes.some((o) => o.name === "cutting-mat"), shadow: meshes.some((o) => o.material.alphaMap),
        metalness: meshes.find((o) => o.name === "b")?.material.metalness,
      });
      state.lastCamera = camera;
      state.disposeCounts = { geo: 0, edges: 0 };
      state.disposedMaterials = new Set();
      state.shadow = null;
      scene.traverse((o) => {
        // The product shot's contact-shadow plane: the one mesh with an alphaMap.
        if (o.isMesh && o.material?.alphaMap) {
          const sh = state.shadow = { geo: false, mat: false, tex: false };
          o.geometry.addEventListener("dispose", () => { sh.geo = true; });
          o.material.addEventListener("dispose", () => { sh.mat = true; });
          o.material.alphaMap.addEventListener("dispose", () => { sh.tex = true; });
          return;
        }
        if (o.isLineSegments2) return; // edge lines (LineSegments2 extends Mesh) — counted via their surface mesh's userData.edges
        if (!o.isMesh || !o.geometry) return;
        o.geometry.addEventListener("dispose", () => { state.disposeCounts.geo += 1; });
        o.geometry.userData.edges?.addEventListener("dispose", () => { state.disposeCounts.edges += 1; });
        o.material?.addEventListener("dispose", () => { state.disposedMaterials.add(o.material); });
      });
    }
    get capabilities() { return { maxTextureSize: 8192 }; }
    // three's getViewport reports the CANVAS viewport, whatever target is bound.
    getViewport(v) { return v.set(0, 0, 1280, 800); }
    setRenderTarget() {}
    readRenderTargetPixels() {}
    dispose() {}
  }
  // Every offscreen target the viewer allocates, so a test can count how many
  // were created and how many released (RenderTarget.dispose fires "dispose").
  class TrackedRenderTarget extends actual.WebGLRenderTarget {
    constructor(...args) {
      super(...args);
      this.disposed = false;
      this.addEventListener("dispose", () => { this.disposed = true; });
      state.targets?.push(this);
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer, WebGLRenderTarget: TrackedRenderTarget };
});

import { createViewer } from "../../src/framework/viewer.js";
import { BENCH_LOOK, RENDER_STYLES } from "../../src/framework/renderStyles.js";

function createContainer() {
  const container = document.createElement("div");
  Object.defineProperties(container, {
    clientWidth: { value: 400 },
    clientHeight: { value: 300 },
  });
  document.body.appendChild(container);
  return container;
}

let now = 1000;
const OriginalGetContext = HTMLCanvasElement.prototype.getContext;
const OriginalToDataURL = HTMLCanvasElement.prototype.toDataURL;
beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  // Enough of a 2-D context for the readback; the mat's drawing fails on it and
  // falls back to its plain sheet.
  HTMLCanvasElement.prototype.getContext = () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} });
  HTMLCanvasElement.prototype.toDataURL = () => "data:image/jpeg;base64,x";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  globalThis.ResizeObserver = OriginalResizeObserver;
  HTMLCanvasElement.prototype.getContext = OriginalGetContext;
  HTMLCanvasElement.prototype.toDataURL = OriginalToDataURL;
  document.body.replaceChildren();
});

// A triangle from z0 up to z1, `w` across.
const payload = (z0, z1, w = 20) => ({
  name: "b", triangles: 1,
  positions: new Float32Array([-w / 2, 0, z0, w / 2, 0, z0, 0, w / 2, z1]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
});
function open(options = { floor: "mat" }, theme = "light") {
  const v = createViewer(createContainer(), { meta: {}, parts: { b: {} } }, options);
  v.setTheme(theme);
  v.setSubGeometry("b", payload(0, 10));
  v.showAssembly(["b"], { frame: true });
  return v;
}
const last = (fn) => { state.drawn.length = 0; fn(); return state.drawn.at(-1); };
const frame = (ms = 16) => last(() => { now += ms; state.renderer.animationLoop(now); });
const mat = () => state.lastRenderScene.getObjectByName("cutting-mat");

test("the light theme is lit by the bench, over a mat with a shadow", () => {
  const v = open();
  expect(frame()).toMatchObject({ bg: BENCH_LOOK.bg, hemisphere: BENCH_LOOK.lights.hemisphere.intensity, mat: true, shadow: true, metalness: 0 });
  v.setTheme("dark");
  expect(frame()).toMatchObject({ hemisphere: RENDER_STYLES.cad.lights.hemisphere.intensity, mat: true, metalness: RENDER_STYLES.cad.material.metalness });
  v.dispose();
});

test("agent-facing captures are drawn exactly as a viewer without the bench draws them", () => {
  const plain = open({}), bench = open();
  for (const capture of [
    (v) => v.captureCanonicalViews(["iso"]),
    (v) => v.captureCurrent({ size: 64, renderMode: "cad" }),
    (v) => v.captureCurrent({ size: 64, includeHidden: true }),
  ]) expect(last(() => capture(bench))).toEqual(last(() => capture(plain)));
  plain.dispose(); bench.dispose();
});

test("a capture leaves the live look as it was, even when it throws", () => {
  const v = open();
  const live = frame();
  v.captureCanonicalViews(["iso"]);
  v.requestRender();
  expect(frame()).toEqual(live);
  HTMLCanvasElement.prototype.toDataURL = () => { throw new Error("no"); };
  expect(() => v.captureCanonicalViews(["iso"])).toThrow("no");
  v.requestRender();
  expect(frame()).toEqual(live);
  v.dispose();
});

test("the user's own capture keeps the bench's light and shadow, without the mat", () => {
  const v = open();
  expect(last(() => v.captureCurrent({ size: 64 }))).toMatchObject({ bg: BENCH_LOOK.bg, mat: false, shadow: true, metalness: 0 });
  v.dispose();
});

test("the mat drops with the part at once, and rises only once it is still", () => {
  const v = open();
  frame();
  const y0 = mat().position.y;
  v.setSubGeometry("b", payload(-30, 10)); v.showAssembly(["b"]);
  frame();
  expect(mat().position.y).toBeCloseTo(y0 - 30, 1);
  v.setSubGeometry("b", payload(0, 10)); v.showAssembly(["b"]);
  frame();
  expect(mat().position.y).toBeCloseTo(y0 - 30, 1);
  frame(250);
  expect(mat().position.y).toBeCloseTo(y0, 1);
  v.dispose();
});
