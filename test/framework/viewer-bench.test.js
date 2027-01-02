// @vitest-environment happy-dom
// The workbench (createViewer's `floor: "mat"`): the live look, and that no
// agent-facing capture is drawn in it. The renderer is viewer-capture-view's fake.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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
  onShadow: null, // called with the meshes of each contact shadow drawn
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

vi.mock("../../src/framework/contact-shadow.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, contactShadowMask: (meshes, ...rest) => { state.onShadow?.(meshes); return real.contactShadowMask(meshes, ...rest); } };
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

// The mat's shadow while a pose drag moves the part's vertices: setSubVertices and
// showAssembly on every move, a frame after each.
describe("the shadow under a part being dragged", () => {
  let shadows;   // each one drawn: when, and the height of the pose it was drawn for
  const CENTRE = 5;   // the first pose, 10 tall, is framed on its middle
  // A viewer whose shadow takes `cost` ms, settled, and a drag's move to a top at `z`.
  const heavy = (cost) => {
    shadows = [];
    state.onShadow = ([{ positions }]) => { shadows.push({ at: now, top: CENTRE + Math.max(positions[1], positions[4], positions[7]) }); now += cost; };
    const v = open();
    frame();
    frame(300);
    shadows.length = 0;
    const move = (z, deformed = true) => { v.setSubVertices("b", payload(0, z), { deformed }); v.showAssembly(["b"]); };
    // Moves for `ms`, one a frame, ending at a top of 20.
    const drag = (ms) => { for (let t = 16; t <= ms; t += 16) { move(10 + 10 * Math.min(1, (t + 16) / ms)); frame(); } };
    return { v, move, drag };
  };
  afterEach(() => { state.onShadow = null; });

  test("one that is dear waits for the pause, and then is drawn for the pose shown", () => {
    const { v, drag } = heavy(90);
    drag(3000);
    expect(shadows).toEqual([]);
    frame(100);
    expect(shadows).toEqual([]);
    frame(110);
    expect(shadows.map((s) => s.top)).toEqual([20]);
    frame(300);
    expect(shadows).toHaveLength(1);
    v.dispose();
  });

  test.each([[2, 60], [40, 480]])("one of %i ms is drawn as the drag goes, no sooner than every %i ms", (cost, every) => {
    const { v, drag } = heavy(cost);
    drag(3000);
    expect(shadows.length).toBeGreaterThan(Math.floor(3000 / (every + 40)) - 1);
    for (let i = 1; i < shadows.length; i++) {
      expect(shadows[i].at - shadows[i - 1].at).toBeGreaterThanOrEqual(every);
      expect(shadows[i].at - shadows[i - 1].at).toBeLessThan(every + cost + 32);
    }
    v.dispose();
  });

  test("a cancelled drag's shadow is that of the mesh put back, though nothing else is redrawn", () => {
    const { v, drag } = heavy(90);
    drag(500);
    v.setSubVertices("b", payload(0, 10), { deformed: false });
    v.requestRender();
    frame();
    frame(210);
    expect(shadows.at(-1).top).toBe(10);
    v.dispose();
  });

  test("a build that lands after the release gets its own", () => {
    const { v, drag } = heavy(90);
    drag(500);
    v.setSubGeometry("b", payload(0, 25));
    v.showAssembly(["b"]);
    frame();
    frame(210);
    expect(shadows.at(-1).top).toBe(25);
    v.dispose();
  });

  test("a capture mid-drag, or of the exact mesh after a pause, has the shadow of what it shows", () => {
    const { v, move, drag } = heavy(90);
    drag(500);
    v.captureCurrent({ size: 64 });
    expect(shadows.at(-1).top).toBe(20);
    move(15);
    frame();
    frame(210);
    v.setSubVertices("b", payload(0, 10), { deformed: false });
    v.captureCurrent({ size: 64 });
    expect(shadows.at(-1).top).toBe(10);
    v.dispose();
  });

  test("a part whose animation rebuilds it keeps its dear shadow moving, on its budget", () => {
    const { v } = heavy(90);
    for (let t = 0; t < 3000; t += 16) { v.setSubGeometry("b", payload(0, 10 + t / 300)); v.showAssembly(["b"]); frame(); }
    expect(shadows.length).toBeGreaterThan(1);
    v.dispose();
  });
});

describe("before there is a part, and as it appears", () => {
  const animate = vi.fn();
  let over;
  beforeEach(() => {
    animate.mockReset().mockImplementation(() => ({ finish: vi.fn(() => over()), finished: new Promise((resolve) => { over = resolve; }) }));
    HTMLCanvasElement.prototype.animate = animate;
  });
  afterEach(() => { delete HTMLCanvasElement.prototype.animate; });
  const bare = (options) => createViewer(createContainer(), { meta: {}, parts: { b: {} } }, { floor: "mat", ...options });
  const fill = (v, options = { frame: true }) => { v.setSubGeometry("b", payload(0, 10)); v.showAssembly(["b"], options); };

  test("the stage has no mat until there is a part on it", () => {
    const v = bare();
    expect(frame()).toMatchObject({ mat: false, shadow: false });
    v.setTheme("light");
    expect(frame().mat).toBe(false);
    v.showAssembly([], { frame: true }); // a view with nothing in it
    expect(frame().mat).toBe(false);
    fill(v);
    expect(frame()).toMatchObject({ mat: true, shadow: true });
    v.dispose();
  });

  test("the grid of a viewer without the mat is always there", () => {
    const v = bare({ floor: "grid" });
    frame();
    expect(state.lastRenderScene.children.find((o) => o.type === "GridHelper").visible).toBe(true);
    fill(v);
    frame();
    expect(animate).not.toHaveBeenCalled();
    v.dispose();
  });

  test("a view not built yet takes the mat and shadow away, and one that is coming back does not", () => {
    const v = bare();
    fill(v);
    frame();
    v.hideAssembly({ keepFloor: true });
    expect(frame().mat).toBe(true);
    v.hideAssembly();
    expect(frame()).toMatchObject({ mat: false, shadow: false });
    v.dispose();
  });

  test("both ease in once, from the first frame that has them", () => {
    const v = bare();
    frame();
    fill(v);
    expect(animate).not.toHaveBeenCalled();
    frame();
    expect(animate).toHaveBeenCalledTimes(1);
    fill(v, {}); // an edit of what is there
    frame();
    expect(animate).toHaveBeenCalledTimes(1);
    v.hideAssembly();
    fill(v);
    frame();
    expect(animate).toHaveBeenCalledTimes(2);
    v.dispose();
  });

  test("the background behind it is the scene's, and is put back", async () => {
    const v = bare();
    const { style } = v.domElement.parentElement;
    v.setTheme("light");
    fill(v);
    frame();
    expect(style.backgroundColor).toBe(`#${BENCH_LOOK.bg.toString(16)}`);
    v.domElement.dispatchEvent(new Event("pointerdown")); // ends it at once
    expect(animate.mock.results[0].value.finish).toHaveBeenCalledTimes(1);
    await Promise.resolve(); await Promise.resolve();
    expect(style.backgroundColor).toBe("");
    v.dispose();
  });

  test("not when the host says no, asked as they appear, nor under reduced motion", () => {
    let allowed = true;
    const v = bare({ reveal: () => allowed });
    fill(v);
    allowed = false;
    frame();
    v.dispose();
    const off = bare({ reveal: false });
    fill(off);
    frame();
    off.dispose();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const still = bare();
    fill(still);
    frame();
    still.dispose();
    vi.unstubAllGlobals();
    expect(animate).not.toHaveBeenCalled();
  });

  test("snapshotLive draws what the user sees and copies it, and has nothing to copy on a bare stage", () => {
    const copies = [];
    HTMLCanvasElement.prototype.getContext = () => ({ drawImage: (from) => copies.push(from) });
    const v = bare();
    expect(v.snapshotLive()).toBeNull();
    fill(v);
    let copy;
    expect(last(() => { copy = v.snapshotLive(); }).mat).toBe(true);
    expect(copy).not.toBe(v.domElement);
    expect(copies).toEqual([v.domElement]);
    v.setActive(false);
    expect(v.snapshotLive()).toBeNull();
    v.setActive(true);
    v.hideAssembly();
    expect(v.snapshotLive()).toBeNull();
    v.dispose();
    expect(v.snapshotLive()).toBeNull();
  });
});
