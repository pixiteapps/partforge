// @vitest-environment happy-dom
// Realistic render mode: physical materials, environment lighting, a ground
// that comes to the part, no feature lines — and a clean way back to CAD. The
// environment rig is mocked (no GL, no network); everything else is the real
// viewer on a fake renderer.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as THREE from "three";
import { plyCount } from "../../src/framework/materials/sheet-look.js";

const state = vi.hoisted(() => ({ renderer: null, hdrReadable: true, holdTextures: false, textureLoads: [] }));

const OriginalResizeObserver = globalThis.ResizeObserver;

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal();
  class FakeRenderer {
    constructor() {
      this.domElement = document.createElement("canvas");
      this.localClippingEnabled = false;
      this.frames = 0;
      this.toneMapping = 0;
      this.toneMappingExposure = 1;
      this.autoClear = true;
      this.autoClearColor = true;
      this.compileAsync = vi.fn(async () => {});
      state.renderer = this;
    }
    getContext() { return { getContextAttributes: () => ({ stencil: true }) }; }
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    getSize(target) { return target.set(400, 300); }
    setAnimationLoop(callback) { this.animationLoop = callback; }
    render() { this.frames += 1; }
    clearDepth() {}
    get capabilities() { return { maxTextureSize: 8192, textureTypeReadable: () => state.hdrReadable }; }
    setRenderTarget() {}
    getRenderTarget() { return null; }
    getClearAlpha() { return 1; }
    setClearAlpha() {}
    readRenderTargetPixels() {}
    dispose() {}
  }
  // No network: a load answers on a microtask, or — with `holdTextures` — only
  // when the test calls its `settle` (the way a real image arrives later).
  class FakeTextureLoader {
    load(url, onLoad, _onProgress, onError) {
      const t = new actual.Texture();
      const entry = { url, texture: t, settle: (ok = true) => (ok ? onLoad?.(t) : onError?.(new Error("404"))) };
      state.textureLoads.push(entry);
      if (!state.holdTextures) queueMicrotask(() => entry.settle());
      return t;
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer, TextureLoader: FakeTextureLoader };
});

const rigState = vi.hoisted(() => ({ fail: false, failIds: new Set(), loads: 0, rigs: [], throwOnGround: false, gate: null, groundTexture: null, ownFloor: false, textureBackground: false }));
vi.mock("../../src/framework/materials/environment.js", async () => {
  const THREE = await import("three");
  const { ENVIRONMENTS } = await import("../../src/framework/materials/environments.js");
  return {
    loadEnvironmentRig: async (_r, id, { loadTexture } = {}) => {
      rigState.loads++;
      // The real rig asks for its ground maps and resolves without waiting for them.
      if (rigState.groundTexture) loadTexture(rigState.groundTexture);
      if (rigState.ownFloor) {
        const { texture, roughnessTexture, normalTexture } = ENVIRONMENTS[id].ground;
        for (const file of [texture, roughnessTexture, normalTexture]) if (file) loadTexture(file);
      }
      if (rigState.gate) await rigState.gate;
      if (rigState.fail || rigState.failIds.has(id)) throw new Error("asset 404");
      const rig = {
        id: id ?? "studio", exposure: 1.1, envMap: new THREE.Texture(), background: rigState.textureBackground ? new THREE.Texture() : new THREE.Color(0xffffff),
        backgroundBlurriness: rigState.textureBackground ? 0.5 : 0, backgroundIntensity: 0.8, rotationY: 0.7,
        ground: new THREE.Mesh(), lights: [], shadow: { group: new THREE.Group(), render: vi.fn(), setSize: vi.fn(), dispose: vi.fn() },
        setGround: vi.fn(() => { if (rigState.throwOnGround) throw new Error("ground boom"); }), dispose: vi.fn(),
        updateForCamera: vi.fn(),
      };
      rigState.rigs.push(rig);
      return rig;
    },
  };
});

import { createViewer, halfFloatCaptureSupported } from "../../src/framework/viewer.js";
import { sheetPart } from "../../src/framework/sheet/part.js";

function createContainer() {
  const container = document.createElement("div");
  Object.defineProperties(container, {
    clientWidth: { value: 400 },
    clientHeight: { value: 300 },
  });
  document.body.appendChild(container);
  return container;
}

const part = {
  meta: { title: "t" },
  parts: {
    body: { build: () => null, display: { material: "brass" } },
    ghost: { build: () => null, display: { opacity: 0.3 } },
    printed: { build: () => null, display: { material: "pla-print" } },
    plain: { build: () => null },
  },
};
// A real volume (a unit tetrahedron), so the cutaway has bounds to seed its plane from.
const payload = () => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0]),
  normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, -1, 0, 0, -1, 0, 0, -1, 0]),
  triangles: 2,
  edges: new Float32Array(0),
});
function shown() {
  const v = createViewer(createContainer(), part);
  for (const n of Object.keys(part.parts)) v.setSubGeometry(n, payload());
  v.showAssembly(Object.keys(part.parts), { frame: true });
  return v;
}
const lastRig = () => rigState.rigs.at(-1);

beforeEach(() => {
  state.renderer = null;
  state.hdrReadable = true;
  state.holdTextures = false;
  state.textureLoads = [];
  Object.assign(rigState, { fail: false, failIds: new Set(), loads: 0, rigs: [], throwOnGround: false, gate: null, groundTexture: null, ownFloor: false, textureBackground: false });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
});
afterEach(() => {
  globalThis.ResizeObserver = OriginalResizeObserver;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

test("starts in CAD with lines visible", () => {
  const v = shown();
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subLines("body").visible).toBe(true);
  v.dispose();
});

test("realistic swaps in physical materials, hides lines, never moves the part", async () => {
  const v = shown();
  const before = v.__subMesh("body").getWorldPosition(new THREE.Vector3()).toArray();
  expect(await v.setRenderMode("realistic")).toBe("realistic");
  expect(v.__subMesh("body").material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.__subLines("body").visible).toBe(false);
  expect(v.__subMesh("body").getWorldPosition(new THREE.Vector3()).toArray()).toEqual(before);
  expect(state.renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  expect(state.renderer.toneMappingExposure).toBe(1.1);
  v.dispose();
});

test("realistic lights the scene from the environment only and drops the grid", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(rig.envMap);
  expect(scene.background).toBe(rig.background);
  expect(rig.ground.parent).toBe(scene);
  expect(rig.shadow.group.parent).toBe(scene);
  const lights = scene.children.filter((o) => o.isLight);
  expect(lights.length).toBeGreaterThan(0);
  expect(lights.every((l) => !l.visible)).toBe(true);
  expect(scene.children.find((o) => o.type === "GridHelper").visible).toBe(false);
  v.dispose();
});

test("the ground comes to the part and only opaque parts cast", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  expect(rig.setGround).toHaveBeenCalled();
  const { y } = rig.setGround.mock.calls.at(-1)[0];
  // The part's lowest world point, after the pivot stands it up.
  const box = new THREE.Box3();
  for (const n of Object.keys(part.parts)) box.union(new THREE.Box3().setFromObject(v.__subMesh(n)));
  expect(y).toBeCloseTo(box.min.y);
  const casters = rig.shadow.render.mock.calls.at(-1)[1];
  expect(casters).toContain(v.__subMesh("body"));
  expect(casters).not.toContain(v.__subMesh("ghost"));
  v.dispose();
});

test("back to CAD restores the CAD material, lines, lights, background and tone mapping", async () => {
  const v = shown();
  const cadMat = v.__subMesh("body").material;
  await v.setRenderMode("realistic");
  const rig = lastRig();
  await v.setRenderMode("cad");
  expect(v.__subMesh("body").material).toBe(cadMat);
  expect(v.__subMesh("body").material).toBeInstanceOf(THREE.MeshStandardMaterial);
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.__subLines("body").visible).toBe(true);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  expect(state.renderer.toneMappingExposure).toBe(1);
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(null);
  expect(scene.background.getHex()).toBe(0x15181d);
  expect(rig.ground.parent).toBe(null);
  expect(scene.children.filter((o) => o.isLight).every((l) => l.visible)).toBe(true);
  expect(scene.children.find((o) => o.type === "GridHelper").visible).toBe(true);
  expect(rig.dispose).not.toHaveBeenCalled(); // cached for the way back
  v.dispose();
  await vi.waitFor(() => expect(rig.dispose).toHaveBeenCalled()); // the cache holds promises
});

test("the far plane holds the realistic ground disc", async () => {
  const v = shown();
  state.renderer.animationLoop();
  const farCad = v.camera.far;
  await v.setRenderMode("realistic");
  lastRig().ground.geometry = new THREE.BoxGeometry(4000, 1, 4000);
  state.renderer.animationLoop();
  expect(v.camera.far).toBeGreaterThan(Math.max(farCad, 2000));
  v.dispose();
});

test("a theme change in realistic keeps the environment backdrop and no grid", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  v.setTheme("light");
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.background).toBe(lastRig().background);
  expect(scene.children.find((o) => o.type === "GridHelper").visible).toBe(false);
  expect(v.__subMesh("body").material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  await v.setRenderMode("cad");
  expect(scene.background.getHex()).toBe(0xe9edf2);
  v.dispose();
});

test("a failed asset load stays in CAD and reports it", async () => {
  rigState.fail = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const v = shown();
  const events = [];
  v.onRenderModeChange((e) => events.push(e));
  expect(await v.setRenderMode("realistic")).toBe("cad");
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  expect(events[0]).toEqual({ mode: "cad", busy: true, error: null });
  expect(events.at(-1)).toEqual({ mode: "cad", busy: false, error: expect.stringContaining("couldn't load") });
  expect(console.warn).toHaveBeenCalled();
  // Not memoized: a retry loads again.
  rigState.fail = false;
  expect(await v.setRenderMode("realistic")).toBe("realistic");
  v.dispose();
});

test("a throw while swapping leaves a consistent CAD view", async () => {
  rigState.throwOnGround = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const v = shown();
  const cadMat = v.__subMesh("body").material;
  expect(await v.setRenderMode("realistic")).toBe("cad");
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subMesh("body").material).toBe(cadMat);
  expect(v.__subLines("body").visible).toBe(true);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(null);
  expect(scene.children.filter((o) => o.isLight).every((l) => l.visible)).toBe(true);
  v.dispose();
});

test("switching environment reuses a cached rig on the way back", async () => {
  const v = shown();
  const envs = [];
  v.onEnvironmentChange((id) => envs.push(id));
  await v.setRenderMode("realistic");
  await v.setEnvironment("workshop");
  expect(lastRig().id).toBe("workshop");
  await v.setEnvironment("studio");
  expect(v.getEnvironment()).toBe("studio");
  expect(rigState.loads).toBe(2);
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(rigState.rigs[0].envMap);
  expect(envs).toEqual(["workshop", "studio"]);
  v.dispose();
});

test("a failed environment switch reverts to the environment still shown", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  const studio = lastRig();
  const envs = [];
  const modes = [];
  v.onEnvironmentChange((id) => envs.push(id));
  v.onRenderModeChange((e) => modes.push(e));
  rigState.failIds.add("outdoor");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await v.setEnvironment("outdoor")).toBe("studio");
  expect(v.getEnvironment()).toBe("studio");
  expect(v.getRenderMode()).toBe("realistic");
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(studio.envMap);
  // Told twice: the choice, then the revert — so a picker ends on what is shown.
  expect(envs).toEqual(["outdoor", "studio"]);
  expect(modes.at(-1)).toMatchObject({ mode: "realistic", busy: false, error: "couldn't load that environment" });
  v.dispose();
});

test("in CAD an environment is recorded at once, with nothing loaded", async () => {
  const v = shown();
  const envs = [];
  v.onEnvironmentChange((id) => envs.push(id));
  rigState.failIds.add("workshop"); // would fail — but CAD never loads it
  expect(await v.setEnvironment("workshop")).toBe("workshop");
  expect(v.getEnvironment()).toBe("workshop");
  expect(rigState.loads).toBe(0);
  expect(envs).toEqual(["workshop"]);
  v.dispose();
});

test("an environment counts as chosen only once setEnvironment names one", async () => {
  const v = shown();
  expect(v.isEnvironmentChosen()).toBe(false); // seeded from meta / the default
  await v.setEnvironment("studio"); // naming the one already shown still chooses it
  expect(v.isEnvironmentChosen()).toBe(true);
  v.dispose();
});

test("isRealisticPending covers a realistic request until it settles", async () => {
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  const v = shown();
  expect(v.isRealisticPending()).toBe(false);
  const done = v.setRenderMode("realistic");
  expect(v.isRealisticPending()).toBe(true);
  open();
  await done;
  expect(v.isRealisticPending()).toBe(false);
  rigState.gate = new Promise((r) => { open = r; });
  const again = v.setEnvironment("workshop");
  expect(v.isRealisticPending()).toBe(true);
  await v.setRenderMode("cad"); // superseded: nothing pending any more
  expect(v.isRealisticPending()).toBe(false);
  open();
  await again;
  v.dispose();
});

test("an unknown environment id falls back to the default", async () => {
  const v = shown();
  expect(await v.setEnvironment("moon")).toBe("studio");
  v.dispose();
});

test("an environment chosen while realistic is loading is the one that lands", async () => {
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  const v = shown();
  const a = v.setRenderMode("realistic");
  const b = v.setEnvironment("outdoor");
  open();
  await Promise.all([a, b]);
  expect(v.getRenderMode()).toBe("realistic");
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.environment).toBe(rigState.rigs.find((r) => r.id === "outdoor").envMap);
  v.dispose();
});

test("the cutaway keeps working across a mode switch", async () => {
  const v = shown();
  expect(v.setCutawayEnabled(true)).toBe(true);
  await v.setRenderMode("realistic");
  expect(v.__subMesh("body").material.clippingPlanes?.length).toBeGreaterThan(0);
  expect(v.__subMesh("body").material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  await v.setRenderMode("cad");
  expect(v.__subMesh("body").material.clippingPlanes?.length).toBeGreaterThan(0);
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  v.dispose();
});

test("a patterned material keeps its shader hooks through the cutaway and fade clones", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  const base = v.__subMesh("printed").material;
  expect(base.userData.patternUniforms).toBeTruthy();
  v.setCutawayEnabled(true);
  const clipped = v.__subMesh("printed").material;
  expect(clipped).not.toBe(base);
  expect(clipped.onBeforeCompile).toBe(base.onBeforeCompile);
  expect(clipped.customProgramCacheKey()).toBe(base.customProgramCacheKey());
  v.setSubPartOpacity("printed", 0.5);
  const faded = v.__subMesh("printed").material;
  expect(faded.onBeforeCompile).toBe(base.onBeforeCompile);
  expect(faded.userData.patternUniforms).toBe(base.userData.patternUniforms);
  v.dispose();
});

test("a fade survives a mode switch on the new material", async () => {
  const v = shown();
  v.setSubPartOpacity("body", 0.5);
  await v.setRenderMode("realistic");
  const m = v.__subMesh("body").material;
  expect(m).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(m.opacity).toBeCloseTo(0.5);
  expect(v.__subLines("body").visible).toBe(false);
  await v.setRenderMode("cad");
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.__subMesh("body").material.opacity).toBeCloseTo(0.5);
  expect(v.__subLines("body").visible).toBe(true);
  v.dispose();
});

test("a later call supersedes an in-flight one", async () => {
  const v = shown();
  const a = v.setRenderMode("realistic");
  const b = v.setRenderMode("cad");
  await Promise.all([a, b]);
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  v.dispose();
});

test("shaders compile under the realistic tone mapping without leaking it into CAD", async () => {
  const v = shown();
  let during;
  state.renderer.compileAsync.mockImplementation(async () => { during = state.renderer.toneMapping; });
  let open;
  const gate = new Promise((r) => { open = r; });
  state.renderer.compileAsync.mockImplementationOnce((scene) => {
    during = state.renderer.toneMapping;
    expect(scene.environment).toBe(lastRig().envMap);
    return gate;
  });
  const p = v.setRenderMode("realistic");
  await vi.waitFor(() => expect(state.renderer.compileAsync).toHaveBeenCalled());
  expect(during).toBe(THREE.NeutralToneMapping);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping); // CAD still on screen while compiling
  open();
  await p;
  expect(state.renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  v.dispose();
});

// The floor a placement asked for, minus the shadow plane's own size: a held
// floor's shadow may grow to cover a reaching pose while the floor stays put.
const floorOf = ({ shadowRadius, ...floor }) => floor;

test("a held ground keeps its place and size through rebuilds, and only ever lowers", async () => {
  // Feedback #138: an animation track that rebuilds geometry re-shows the
  // assembly each delivery, and the floor used to chase every frame's bounds.
  const shifted = (dx, dz) => {
    const p = payload();
    for (let i = 0; i < p.positions.length; i += 3) { p.positions[i] += dx; p.positions[i + 2] += dz; }
    return p;
  };
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const placed = floorOf(rig.setGround.mock.calls.at(-1)[0]);

  v.holdGround(true);
  v.setSubGeometry("body", shifted(40, 0)); // bounds grow and their centre moves
  v.showAssembly(Object.keys(part.parts));
  expect(floorOf(rig.setGround.mock.calls.at(-1)[0])).toEqual(placed);

  v.setSubGeometry("body", shifted(40, -3)); // something now reaches below the floor
  v.showAssembly(Object.keys(part.parts));
  const lowered = floorOf(rig.setGround.mock.calls.at(-1)[0]);
  expect(lowered).toEqual({ ...placed, y: expect.any(Number) });
  expect(lowered.y).toBeLessThan(placed.y);

  v.setSubGeometry("body", shifted(40, 0)); // back up: the floor does not follow it up
  v.showAssembly(Object.keys(part.parts));
  expect(floorOf(rig.setGround.mock.calls.at(-1)[0])).toEqual(lowered);

  v.holdGround(false); // released: the ground comes to the part again
  v.showAssembly(Object.keys(part.parts));
  const free = floorOf(rig.setGround.mock.calls.at(-1)[0]);
  expect(free.centerX).not.toBeCloseTo(placed.centerX);
  expect(free.y).toBeCloseTo(placed.y);
  v.dispose();
});

test("ground holds are per reason: the animation releasing its hold never frees a pose hold", async () => {
  const shifted = (dx) => {
    const p = payload();
    for (let i = 0; i < p.positions.length; i += 3) p.positions[i] += dx;
    return p;
  };
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const placed = floorOf(rig.setGround.mock.calls.at(-1)[0]);

  v.holdGround(true, "pose");
  v.holdGround(true); // the animation driver's (default) reason
  v.holdGround(false); // playback stops: mount's pose hold still stands
  v.setSubGeometry("body", shifted(40));
  v.showAssembly(Object.keys(part.parts));
  expect(floorOf(rig.setGround.mock.calls.at(-1)[0])).toEqual(placed);

  v.holdGround(false, "pose");
  v.showAssembly(Object.keys(part.parts));
  expect(floorOf(rig.setGround.mock.calls.at(-1)[0]).centerX).toBeGreaterThan(placed.centerX + 10);
  v.dispose();
});

test("an unheld placement in CAD forgets the last ground, so a later hold cannot bring back a stale floor", async () => {
  const shifted = (dx) => {
    const p = payload();
    for (let i = 0; i < p.positions.length; i += 3) p.positions[i] += dx;
    return p;
  };
  const v = shown();
  await v.setRenderMode("realistic");
  const placed = lastRig().setGround.mock.calls.at(-1)[0];
  await v.setRenderMode("cad");
  v.setSubGeometry("body", shifted(40)); // a real edit lands in CAD, unheld
  v.showAssembly(Object.keys(part.parts));
  v.holdGround(true, "pose"); // then a pose edit holds the ground
  await v.setRenderMode("realistic");
  const back = lastRig().setGround.mock.calls.at(-1)[0];
  expect(back.centerX).toBeGreaterThan(placed.centerX + 10); // placed at the new geometry
  v.holdGround(false, "pose");
  v.dispose();
});

test("a held floor's shadow plane grows to cover a reaching pose; the floor itself stays", async () => {
  const shifted = (dx) => {
    const p = payload();
    for (let i = 0; i < p.positions.length; i += 3) p.positions[i] += dx;
    return p;
  };
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const placed = rig.setGround.mock.calls.at(-1)[0];
  expect(placed.shadowRadius).toBeUndefined();
  v.holdGround(true, "pose");
  v.setSubGeometry("body", shifted(200)); // reaches far past the base's plane
  v.showAssembly(Object.keys(part.parts));
  const held = rig.setGround.mock.calls.at(-1)[0];
  expect(floorOf(held)).toEqual(placed);
  // half the plane (1.5 × shadowRadius) covers the reach from the floor's centre
  expect(held.shadowRadius * 1.5).toBeGreaterThan(200);
  v.setSubGeometry("body", payload()); // back home: grow-only for the hold
  v.showAssembly(Object.keys(part.parts));
  expect(rig.setGround.mock.calls.at(-1)[0].shadowRadius).toBe(held.shadowRadius);
  v.holdGround(false, "pose");
  v.showAssembly(Object.keys(part.parts));
  expect(rig.setGround.mock.calls.at(-1)[0].shadowRadius).toBeUndefined(); // re-derived from the base
  v.dispose();
});

test("while an animation moves a part the shadow re-renders low-res, then once full on settle", async () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const v = shown();
  await v.setRenderMode("realistic");
  const render = lastRig().shadow.render;
  render.mockClear();
  v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, 1).toArray());
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(1);
  expect(render.mock.calls[0][2]).toEqual({ lowRes: true, clippingPlanes: null });
  now += 50; // inside the 100 ms throttle
  v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, 2).toArray());
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(1);
  now += 60;
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(2);
  now += 250; // settled
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(3);
  expect(render.mock.calls[2][2]).toEqual({ clippingPlanes: null });
  now += 500;
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(3); // nothing moved: no more renders
  v.dispose();
});

test("print frames reach the patterned material's uniform", async () => {
  const v = shown();
  await v.setRenderMode("realistic");
  const frame = new THREE.Matrix4().makeTranslation(1, 2, 3).toArray();
  v.setPrintFrames({ printed: frame });
  expect(v.__subMesh("printed").material.userData.patternUniforms.pfPrintFrame.value.toArray()).toEqual(frame);
  v.dispose();
});

// A sub-part with no material is a PLA print in realistic mode, so it draws
// layer lines and takes its print frame like an explicit pla-print does — and
// goes back to the unchanged blue-grey CAD material.
test("a sub-part with no material draws layer lines in realistic and its print frame reaches it", async () => {
  const v = shown();
  const cad = v.__subMesh("plain").material;
  expect(cad.color.getHex()).toBe(0x9fb4cc);
  expect(cad.metalness).toBe(0.25);
  await v.setRenderMode("realistic");
  const m = v.__subMesh("plain").material;
  expect(m).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(m.color.getHex()).toBe(0x9fb4cc);
  expect(m.customProgramCacheKey()).toContain("layer-lines");
  const frame = new THREE.Matrix4().makeTranslation(4, 5, 6).toArray();
  v.setPrintFrames({ plain: frame });
  expect(v.__subMesh("plain").material.userData.patternUniforms.pfPrintFrame.value.toArray()).toEqual(frame);
  await v.setRenderMode("cad");
  expect(v.__subMesh("plain").material).toBe(cad);
  v.dispose();
});

test("whenRealisticReady resolves once the environment is loaded", async () => {
  const v = shown();
  await v.whenRealisticReady();
  expect(rigState.loads).toBe(1);
  await v.setRenderMode("realistic");
  expect(rigState.loads).toBe(1); // the same cached rig
  v.dispose();
});

test("a capture while realistic leaves the live CAD key/fill lights off", async () => {
  // happy-dom has no 2D canvas; stub just enough for the capture to complete.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/jpeg;base64,TEST");
  const v = shown();
  await v.setRenderMode("realistic");
  expect(v.captureCanonicalViews(["iso"])).toHaveLength(1);
  const scene = v.__subMesh("body").parent.parent.parent;
  expect(scene.children.filter((o) => o.isLight).every((l) => !l.visible)).toBe(true);
  v.dispose();
});

test("geometry delivered while realistic is compiling still gets UVs for brushed metal", async () => {
  const brushed = { meta: { title: "t" }, parts: { body: { build: () => null, display: { material: "brushed-aluminum" } } } };
  const v = createViewer(createContainer(), brushed);
  v.setSubGeometry("body", payload());
  v.showAssembly(["body"], { frame: true });
  let open;
  state.renderer.compileAsync.mockImplementationOnce(() => new Promise((r) => { open = r; }));
  const p = v.setRenderMode("realistic");
  await vi.waitFor(() => expect(state.renderer.compileAsync).toHaveBeenCalled());
  v.setSubGeometry("body", payload()); // a regen lands mid-load, while the mode is still CAD
  v.showAssembly(["body"]);
  open();
  expect(await p).toBe("realistic");
  expect(v.__subMesh("body").geometry.attributes.uv).toBeDefined();
  v.dispose();
});

// --- realistic captures -------------------------------------------------------
// happy-dom has no 2D canvas; stub just enough for a capture to complete, and
// keep what was written so the encoded pixels can be read back.
function stubCanvas() {
  const written = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(img) { written.push(img.data); },
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/jpeg;base64,TEST");
  return written;
}
// What the scene looked like at each offscreen render: the target it went to
// and the look it was drawn with.
function recordRenders(v) {
  const renders = [];
  let target = null;
  state.renderer.setRenderTarget = (t) => { target = t; };
  state.renderer.render = (scene) => {
    if (!target) return;
    renders.push({
      type: target.texture.type,
      material: v.__subMesh("body").material,
      environment: scene.environment,
      toneMapping: state.renderer.toneMapping,
      lights: scene.children.filter((o) => o.isLight && o.visible).length,
    });
  };
  return renders;
}
const sceneOf = (v) => v.__subMesh("body").parent.parent.parent;

test("renderViews('realistic') from a CAD view captures without changing the live mode", async () => {
  stubCanvas();
  const v = shown();
  const shots = await v.renderViews(["iso"], { renderMode: "realistic" });
  expect(shots).toHaveLength(1);
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subMesh("body").material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.__subLines("body").visible).toBe(true);
  v.dispose();
});

test("renderViews('cad') equals captureCanonicalViews in both live modes", async () => {
  stubCanvas();
  const v = shown();
  for (const live of ["cad", "realistic"]) {
    await v.setRenderMode(live);
    const renders = recordRenders(v);
    const viaRenderViews = await v.renderViews(["iso"], { renderMode: "cad" });
    const viaCapture = v.captureCanonicalViews(["iso"]);
    expect(viaRenderViews.map((s) => s.view)).toEqual(viaCapture.map((s) => s.view));
    expect(renders).toHaveLength(2);
    for (const r of renders) {
      expect(r.type).toBe(THREE.UnsignedByteType);
      expect(r.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
      expect(r.environment).toBe(null);
      expect(r.toneMapping).toBe(THREE.NoToneMapping);
    }
    expect(v.getRenderMode()).toBe(live);
  }
  v.dispose();
});

// The editor's on-screen mode never changes what the agent sees.
test("captureCanonicalViews is always CAD, and a realistic live view is put back exactly", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const physical = v.__subMesh("body").material;
  const groundCalls = rig.setGround.mock.calls.length;
  const events = [];
  v.onRenderModeChange((e) => events.push(e));
  const renders = recordRenders(v);
  expect(v.captureCanonicalViews(["iso", "top"]).map((s) => s.view)).toEqual(["iso", "top"]);
  expect(renders).toHaveLength(2);
  for (const r of renders) {
    expect(r.type).toBe(THREE.UnsignedByteType);
    expect(r.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(r.environment).toBe(null);
    expect(r.toneMapping).toBe(THREE.NoToneMapping);
    expect(r.lights).toBeGreaterThan(0); // the CAD capture key/fill
  }
  const scene = sceneOf(v);
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.__subMesh("body").material).toBe(physical);
  expect(v.__subLines("body").visible).toBe(false);
  expect(scene.environment).toBe(rig.envMap);
  expect(rig.ground.parent).toBe(scene);
  expect(rig.setGround.mock.calls.length).toBe(groundCalls);
  expect(state.renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  expect(events).toEqual([]);
  v.dispose();
});

test("captureCurrent({renderMode: 'cad'}) from a realistic view borrows CAD and puts it back", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const physical = v.__subMesh("body").material;
  const renders = recordRenders(v);
  expect(v.captureCurrent({ size: 64, renderMode: "cad" })).toBe("data:image/jpeg;base64,TEST");
  expect(renders).toHaveLength(1);
  expect(renders[0].type).toBe(THREE.UnsignedByteType);
  expect(renders[0].material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.__subMesh("body").material).toBe(physical);
  v.dispose();
});

test("captureCurrent({renderMode: 'realistic'}) from CAD borrows realistic once the environment has loaded", async () => {
  stubCanvas();
  const v = shown();
  const cadMat = v.__subMesh("body").material;
  await v.whenRealisticReady();
  const renders = recordRenders(v);
  v.captureCurrent({ size: 64, renderMode: "realistic" });
  expect(renders).toHaveLength(1);
  expect(renders[0].type).toBe(THREE.HalfFloatType);
  expect(renders[0].material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subMesh("body").material).toBe(cadMat);
  expect(sceneOf(v).environment).toBe(null);
  v.dispose();
});

test("captureCurrent({renderMode: 'realistic'}) before the environment has loaded falls back to the live look", async () => {
  stubCanvas();
  const v = shown();
  const renders = recordRenders(v);
  v.captureCurrent({ size: 64, renderMode: "realistic" });
  expect(renders).toHaveLength(1);
  expect(renders[0].material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(rigState.loads).toBe(0); // a synchronous capture never starts a load
  v.dispose();
});

test("a borrowed realistic capture renders the realistic look into a half-float target, then restores CAD exactly", async () => {
  stubCanvas();
  const v = shown();
  const cadMat = v.__subMesh("body").material;
  const events = [];
  v.onRenderModeChange((e) => events.push(e));
  const renders = recordRenders(v);
  await v.renderViews(["iso", "top"], { renderMode: "realistic" });
  const rig = lastRig();
  expect(renders).toHaveLength(2);
  for (const r of renders) {
    expect(r.type).toBe(THREE.HalfFloatType);
    expect(r.material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(r.environment).toBe(rig.envMap);
    expect(r.lights).toBe(0); // environment lighting only: no CAD capture key/fill
  }
  expect(rig.shadow.render).toHaveBeenCalled(); // the borrowed look includes its shadow
  // The live view is exactly what it was, and nobody was told otherwise.
  const scene = sceneOf(v);
  expect(v.__subMesh("body").material).toBe(cadMat);
  expect(scene.environment).toBe(null);
  expect(scene.background.getHex()).toBe(0x15181d);
  expect(rig.ground.parent).toBe(null);
  expect(rig.shadow.group.parent).toBe(null);
  expect(scene.children.filter((o) => o.isLight).every((l) => l.visible)).toBe(true);
  expect(scene.children.find((o) => o.type === "GridHelper").visible).toBe(true);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  expect(state.renderer.toneMappingExposure).toBe(1);
  expect(events).toEqual([]);
  v.dispose();
});

test("a realistic capture tone-maps the half-float readback at the rig's exposure", async () => {
  const written = stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const grey = THREE.DataUtils.toHalfFloat(0.18);
  state.renderer.readRenderTargetPixels = (_rt, _x, _y, _w, _h, buf) => {
    expect(buf).toBeInstanceOf(Uint16Array);
    buf.fill(grey);
  };
  v.captureCurrent({ size: 64 });
  // 0.18 × 1.1 exposure = 0.198 → −0.04 toe offset = 0.158 → sRGB 0.434 → 111.
  expect([...written.at(-1).subarray(0, 4)]).toEqual([111, 111, 111, 255]);
  v.dispose();
});

// three calls scene.onBeforeRender(renderer, scene, camera) at the start of
// every WebGLRenderer.render, after matrixWorld is current and before objects
// are projected — the fake renderer here is a plain stub that never makes
// that call itself, so this exercises the hook the viewer installs on `scene`
// directly, the way a real WebGLRenderer would call it: with the camera
// ACTUALLY doing that render. That is what lets a print-bed plate hide itself
// on an offscreen "bottom" capture too, not just the live canvas — captures
// (renderOffscreen) and the contact shadow's own depth pass both render this
// same `scene` object with their own camera.
test("the viewer's scene.onBeforeRender hook asks the live rig to update for the rendering camera, only in realistic mode", async () => {
  stubCanvas();
  const v = shown();
  const scene = sceneOf(v);
  const someCamera = new THREE.PerspectiveCamera();

  // CAD: no rig yet, so the hook is a harmless no-op.
  expect(() => scene.onBeforeRender(state.renderer, scene, someCamera)).not.toThrow();

  await v.setRenderMode("realistic");
  const rig = lastRig();
  scene.onBeforeRender(state.renderer, scene, someCamera);
  expect(rig.updateForCamera).toHaveBeenCalledWith(someCamera);

  // A different camera — an offscreen capture's, say, or the depth pass's own
  // below-facing one — is passed straight through, not some cached "current"
  // camera.
  const belowCamera = new THREE.PerspectiveCamera();
  belowCamera.position.set(0, -50, 0);
  rig.updateForCamera.mockClear();
  scene.onBeforeRender(state.renderer, scene, belowCamera);
  expect(rig.updateForCamera).toHaveBeenCalledWith(belowCamera);
  expect(rig.updateForCamera).not.toHaveBeenCalledWith(someCamera);

  // Back in CAD, the hook stands down again even though the rig object (and
  // its spy) still exist from the earlier realistic session.
  await v.setRenderMode("cad");
  rig.updateForCamera.mockClear();
  scene.onBeforeRender(state.renderer, scene, someCamera);
  expect(rig.updateForCamera).not.toHaveBeenCalled();

  v.dispose();
});

test("CAD captures and checkpoint thumbnails keep the 8-bit path, even while realistic", async () => {
  stubCanvas();
  const v = shown();
  const renders = recordRenders(v);
  v.captureCanonicalViews(["iso"]);
  expect(renders.at(-1).type).toBe(THREE.UnsignedByteType);
  await v.setRenderMode("realistic");
  v.captureCanonicalViews(["iso"]);
  expect(renders.at(-1).type).toBe(THREE.UnsignedByteType);
  v.renderMeshPayloads([{ name: "body", ...payload() }]);
  expect(renders.at(-1).type).toBe(THREE.UnsignedByteType);
  v.dispose();
});

// renderCurrent's reused frame target is the 8-bit one only: an HDR capture
// keeps allocating and releasing its half-float target per call, as captureCurrent does.
test("renderCurrent in realistic mode does not keep the half-float target", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const bound = new Set();
  state.renderer.setRenderTarget = (t) => { if (t && t.width === 64) bound.add(t); };
  const disposed = new Set();
  const dispose = THREE.WebGLRenderTarget.prototype.dispose;
  vi.spyOn(THREE.WebGLRenderTarget.prototype, "dispose").mockImplementation(function () {
    disposed.add(this);
    return dispose.call(this);
  });
  expect(v.renderCurrent({ width: 64, height: 48 })).toBeInstanceOf(HTMLCanvasElement);
  expect(v.renderCurrent({ width: 64, height: 48 })).toBeInstanceOf(HTMLCanvasElement);
  expect(bound.size).toBe(2);
  for (const t of bound) {
    expect(t.texture.type).toBe(THREE.HalfFloatType);
    expect(disposed.has(t)).toBe(true);
  }
  v.dispose();
});

// No live frame runs between a host's seek and its renderCurrent, so a pose the
// contact shadow has not caught up with (it is baked, and low-res while moving)
// gets its full-resolution render inside the capture — once, and it serves the
// live look too, so the next frame does not render it again.
test("renderCurrent after a moved pose renders the shadow at full resolution first", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const render = lastRig().shadow.render;
  render.mockClear();
  v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, 1).toArray());
  let shadowBeforeCapture = null;
  const live = state.renderer.render.bind(state.renderer);
  state.renderer.render = (...args) => { shadowBeforeCapture ??= render.mock.calls.length; return live(...args); };
  expect(v.renderCurrent({ width: 64, height: 48 })).toBeInstanceOf(HTMLCanvasElement);
  expect(render).toHaveBeenCalledTimes(1);
  expect(render.mock.calls[0][2]).toEqual({ clippingPlanes: null }); // full resolution, not lowRes
  expect(shadowBeforeCapture).toBe(1);
  state.renderer.animationLoop();
  expect(render).toHaveBeenCalledTimes(1); // the live look is caught up too
  v.dispose();
});

test("renderCurrent with nothing moved, and captureCurrent in CAD, render no shadow", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const render = lastRig().shadow.render;
  render.mockClear();
  v.renderCurrent({ width: 64, height: 48 });
  v.captureCurrent({ size: 64 });
  expect(render).not.toHaveBeenCalled();
  await v.setRenderMode("cad");
  render.mockClear();
  v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, 1).toArray());
  v.captureCurrent({ size: 64 });
  v.renderCurrent({ width: 64, height: 48 });
  expect(render).not.toHaveBeenCalled();
  v.dispose();
});

// Parked in the live realistic look, a pinned `renderMode: "realistic"` takes
// the same live path as an omitted one (captureIn is only for a borrowed look),
// so the catch-up must force the shadow there too — once per stale pose.
test("a parked realistic viewer forces the stale shadow once, renderMode pinned or omitted", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  v.setActive(false);
  const render = lastRig().shadow.render;
  for (const [i, opts] of [{ renderMode: "realistic" }, {}].entries()) {
    render.mockClear();
    v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, i + 1).toArray());
    expect(v.renderCurrent({ width: 64, height: 48, ...opts })).toBeInstanceOf(HTMLCanvasElement);
    expect(render, JSON.stringify(opts)).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][2]).toEqual({ clippingPlanes: null });
  }
  v.dispose();
});

test("captureCurrent shares the shadow catch-up after a moved pose", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const render = lastRig().shadow.render;
  render.mockClear();
  v.setSubPose("body", new THREE.Matrix4().makeTranslation(0, 0, 1).toArray());
  v.captureCurrent({ size: 64 });
  expect(render).toHaveBeenCalledTimes(1);
  expect(render.mock.calls[0][2]).toEqual({ clippingPlanes: null });
  v.dispose();
});

test("captureCurrent in realistic mode captures the realistic look", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const renders = recordRenders(v);
  expect(v.captureCurrent({ size: 512 })).toBe("data:image/jpeg;base64,TEST");
  expect(renders).toHaveLength(1);
  expect(renders[0].type).toBe(THREE.HalfFloatType);
  expect(renders[0].material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  v.dispose();
});

test("renderViews('cad') from a realistic view borrows CAD and puts the realistic view back where it was", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  const physical = v.__subMesh("body").material;
  const groundCalls = rig.setGround.mock.calls.length;
  const events = [];
  v.onRenderModeChange((e) => events.push(e));
  const renders = recordRenders(v);
  const shots = await v.renderViews(["iso"], { renderMode: "cad" });
  expect(shots.map((s) => s.view)).toEqual(["iso"]);
  expect(renders[0].type).toBe(THREE.UnsignedByteType);
  expect(renders[0].material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(renders[0].environment).toBe(null);
  expect(renders[0].toneMapping).toBe(THREE.NoToneMapping);
  const scene = sceneOf(v);
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.__subMesh("body").material).toBe(physical);
  expect(v.__subLines("body").visible).toBe(false);
  expect(scene.environment).toBe(rig.envMap);
  expect(scene.background).toBe(rig.background);
  expect(rig.ground.parent).toBe(scene);
  expect(rig.shadow.group.parent).toBe(scene);
  expect(rig.setGround.mock.calls.length).toBe(groundCalls); // the floor did not move for a capture
  expect(scene.children.filter((o) => o.isLight).every((l) => !l.visible)).toBe(true);
  expect(scene.children.find((o) => o.type === "GridHelper").visible).toBe(false);
  expect(state.renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  expect(state.renderer.toneMappingExposure).toBe(1.1);
  expect(events).toEqual([]);
  v.dispose();
});

test("a borrowed capture that throws still leaves the live view as it was", async () => {
  stubCanvas();
  const v = shown();
  const cadMat = v.__subMesh("body").material;
  state.renderer.render = () => { throw new Error("gl lost"); };
  await expect(v.renderViews(["iso"], { renderMode: "realistic" })).rejects.toThrow("gl lost");
  expect(v.getRenderMode()).toBe("cad");
  expect(v.__subMesh("body").material).toBe(cadMat);
  expect(sceneOf(v).environment).toBe(null);
  expect(lastRig().ground.parent).toBe(null);
  expect(state.renderer.toneMapping).toBe(THREE.NoToneMapping);
  v.dispose();
});

test("a borrowed CAD capture that throws still puts the realistic view back", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const rig = lastRig();
  state.renderer.render = () => { throw new Error("gl lost"); };
  await expect(v.renderViews(["iso"], { renderMode: "cad" })).rejects.toThrow("gl lost");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.__subMesh("body").material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(rig.ground.parent).toBe(sceneOf(v));
  expect(state.renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  v.dispose();
});

test("a parked viewer still captures realistic views, shadow included", async () => {
  stubCanvas();
  const v = shown();
  v.setActive(false);
  const shots = await v.renderViews(["iso"], { renderMode: "realistic" });
  expect(shots).toHaveLength(1);
  expect(lastRig().shadow.render).toHaveBeenCalled();
  v.dispose();
});

test("a realistic capture compiles the render-target program variant first", async () => {
  stubCanvas();
  const v = shown();
  const bound = [];
  let target = null;
  state.renderer.setRenderTarget = (t) => { target = t; };
  state.renderer.compileAsync.mockImplementation(async () => { bound.push(target); });
  await v.renderViews(["iso"], { renderMode: "realistic" });
  expect(bound.some((t) => t?.isWebGLRenderTarget)).toBe(true);
  expect(target).toBe(null);
  v.dispose();
});

test("HDR capture readback needs a readable half-float type AND a half-float read type", () => {
  expect(halfFloatCaptureSupported({ readable: false })).toBe(false);
  expect(halfFloatCaptureSupported({ readable: true })).toBe(true); // no GL context to ask
  expect(halfFloatCaptureSupported({ readable: true, readType: 0x140b, halfFloat: 0x140b })).toBe(true);
  expect(halfFloatCaptureSupported({ readable: true, readType: 0x1406, halfFloat: 0x140b })).toBe(false); // FLOAT only
  expect(halfFloatCaptureSupported({ readable: true, readType: -1, halfFloat: 0x140b })).toBe(false); // failed probe
});

test("without HDR readback a realistic capture tone-maps the 8-bit target instead of coming back black", async () => {
  const written = stubCanvas();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  state.hdrReadable = false;
  const v = shown();
  await v.setRenderMode("realistic");
  const renders = recordRenders(v);
  const reads = [];
  state.renderer.readRenderTargetPixels = (_rt, _x, _y, _w, _h, buf) => { reads.push(buf); buf.fill(46); };
  v.captureCurrent({ size: 64 });
  v.captureCurrent({ size: 64 });
  expect(renders[0].type).toBe(THREE.UnsignedByteType);
  expect(renders[0].material).toBeInstanceOf(THREE.MeshPhysicalMaterial); // still the realistic look
  expect(reads[0]).toBeInstanceOf(Uint8Array);
  // 46/255 = 0.1804 × 1.1 = 0.198 → the same 111 the half-float path gives, opaque.
  expect([...written.at(-1).subarray(0, 4)]).toEqual([111, 111, 111, 255]);
  expect(warn.mock.calls.filter(([m]) => /HDR/.test(m))).toHaveLength(1); // decided once per viewer
  v.dispose();
});

function fakeGl(readType) {
  return {
    HALF_FLOAT: 0x140b, FLOAT: 0x1406, RGBA: 0x1908, FRAMEBUFFER: 0x8d40, FRAMEBUFFER_COMPLETE: 0x8cd5,
    IMPLEMENTATION_COLOR_READ_FORMAT: 0x8b9b, IMPLEMENTATION_COLOR_READ_TYPE: 0x8b9a,
    getContextAttributes: () => ({ stencil: true }),
    checkFramebufferStatus: () => 0x8cd5,
    getParameter(p) { return p === 0x8b9b ? 0x1908 : p === 0x8b9a ? readType : 0; },
  };
}

test("a GL context that reads half-float back as HALF_FLOAT takes the HDR path", async () => {
  stubCanvas();
  const v = shown();
  state.renderer.getContext = () => fakeGl(0x140b);
  await v.setRenderMode("realistic");
  const renders = recordRenders(v);
  v.captureCurrent({ size: 64 });
  expect(renders.at(-1).type).toBe(THREE.HalfFloatType);
  v.dispose();
});

test("a GL context that only reads half-float back as FLOAT falls back to 8-bit", async () => {
  stubCanvas();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const v = shown();
  state.renderer.getContext = () => fakeGl(0x1406);
  await v.setRenderMode("realistic");
  const renders = recordRenders(v);
  v.captureCurrent({ size: 64 });
  expect(renders.at(-1).type).toBe(THREE.UnsignedByteType);
  v.dispose();
});

// A capture renders into a 4× MSAA, stencilled half-float target. A GPU that
// can read half-float back but can't RENDER that multisampled target would
// pass a plain 1×1 probe and then produce black captures, so the probe checks
// the target captures really use.
test("the HDR probe checks the multisampled, stencilled half-float target captures render into", async () => {
  stubCanvas();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const v = shown();
  const gl = fakeGl(0x140b);
  let bound = null;
  const probed = [];
  gl.checkFramebufferStatus = () => {
    probed.push({ samples: bound?.samples, stencil: bound?.stencilBuffer, type: bound?.texture.type });
    return bound?.samples > 0 ? 0x8cdd /* FRAMEBUFFER_UNSUPPORTED */ : 0x8cd5;
  };
  state.renderer.getContext = () => gl;
  await v.setRenderMode("realistic");
  const renders = recordRenders(v);
  const setTarget = state.renderer.setRenderTarget;
  state.renderer.setRenderTarget = (t) => { bound = t; setTarget(t); };
  v.captureCurrent({ size: 64 });
  expect(probed).toContainEqual({ samples: 4, stencil: true, type: THREE.HalfFloatType });
  expect(renders.at(-1).type).toBe(THREE.UnsignedByteType); // unsupported → the 8-bit path, not a black capture
  v.dispose();
});

test("feature lines are CAD-only: on in CAD, off in every realistic style, including after an environment switch", async () => {
  const v = shown();
  expect(v.__subLines("body").visible).toBe(true); // CAD
  await v.setRenderMode("realistic");
  expect(v.__subLines("body").visible).toBe(false);
  await v.setEnvironment("workshop");
  expect(v.__subLines("body").visible).toBe(false); // still off after switching environments
  await v.setEnvironment("studio");
  expect(v.__subLines("body").visible).toBe(false);
  await v.setRenderMode("cad");
  expect(v.__subLines("body").visible).toBe(true); // back on in CAD
  v.dispose();
});

test("agent renders: canonical CAD always with lines, realistic renderViews always without", async () => {
  stubCanvas();
  const v = shown();
  const seen = [];
  state.renderer.render = () => { seen.push(v.__subLines("body").visible); };
  state.renderer.setRenderTarget = () => {};
  v.captureCanonicalViews(["iso"]);
  expect(seen.at(-1)).toBe(true);
  await v.renderViews(["iso"], { renderMode: "realistic" });
  expect(seen.at(-1)).toBe(false);
  expect(v.__subLines("body").visible).toBe(true); // live CAD restored, lines back on
  v.dispose();
});

test("a CAD thumbnail from a realistic view borrows CAD and puts the view back", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");
  const physical = v.__subMesh("body").material;
  expect(await v.renderStyleThumbnail("cad")).toBe("data:image/jpeg;base64,TEST");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.__subMesh("body").material).toBe(physical);
  v.dispose();
});

test("an environment thumbnail from CAD renders that environment, leaves CAD, and frees a thumbnail-only rig", async () => {
  stubCanvas();
  const v = shown();
  const renders = recordRenders(v);
  expect(await v.renderStyleThumbnail("outdoor")).toBe("data:image/jpeg;base64,TEST");
  const rig = rigState.rigs.find((r) => r.id === "outdoor");
  expect(renders.some((r) => r.environment === rig.envMap)).toBe(true);
  expect(v.getRenderMode()).toBe("cad");
  expect(rig.dispose).toHaveBeenCalled();           // not the live environment
  v.dispose();
});

test("a thumbnail of another environment while realistic restores the live rig and keeps it", async () => {
  stubCanvas();
  const v = shown();
  await v.setRenderMode("realistic");               // studio
  const live = lastRig();
  const scene = sceneOf(v);
  await v.renderStyleThumbnail("workshop");
  expect(scene.environment).toBe(live.envMap);
  expect(live.ground.parent).toBe(scene);
  expect(live.dispose).not.toHaveBeenCalled();
  expect(rigState.rigs.find((r) => r.id === "workshop").ground.parent).toBe(null);
  v.dispose();
});

test("showAssembly announces an assembly change", () => {
  const v = shown();
  let n = 0;
  v.onAssemblyChange(() => { n += 1; });
  v.showAssembly(["body"]);
  expect(n).toBe(1);
  v.dispose();
});

test("concurrent thumbnails of the same environment share one rig and dispose it only once, after both resolve", async () => {
  stubCanvas();
  const v = shown();
  const resolvers = [];
  state.renderer.compileAsync = vi.fn(() => new Promise((resolve) => resolvers.push(resolve)));
  const a = v.renderStyleThumbnail("outdoor");
  const b = v.renderStyleThumbnail("outdoor");
  await Promise.resolve(); await Promise.resolve();
  expect(rigState.rigs.filter((r) => r.id === "outdoor")).toHaveLength(1); // one shared load
  expect(resolvers).toHaveLength(2);                 // both mid-flight on the same rig
  const rig = rigState.rigs.find((r) => r.id === "outdoor");
  resolvers[0]();
  await a;
  expect(rig.dispose).not.toHaveBeenCalled();         // the other call is still using it
  resolvers[1]();
  await b;
  expect(rig.dispose).toHaveBeenCalledTimes(1);
  v.dispose();
});

test("a thumbnail started after an earlier pair fully released gets its own fresh, independently-disposed rig", async () => {
  stubCanvas();
  const v = shown();
  const a = v.renderStyleThumbnail("outdoor");
  const b = v.renderStyleThumbnail("outdoor");
  await Promise.all([a, b]);
  const rig1 = rigState.rigs.find((r) => r.id === "outdoor");
  expect(rig1.dispose).toHaveBeenCalledTimes(1);
  const c = await v.renderStyleThumbnail("outdoor");
  expect(c).toBe("data:image/jpeg;base64,TEST");
  const outdoorRigs = rigState.rigs.filter((r) => r.id === "outdoor");
  expect(outdoorRigs).toHaveLength(2);                // a fresh load, not the already-disposed one
  const rig2 = outdoorRigs[1];
  expect(rig2).not.toBe(rig1);
  expect(rig2.dispose).toHaveBeenCalledTimes(1);       // released on its own
  expect(rig1.dispose).toHaveBeenCalledTimes(1);       // and never touched again
  v.dispose();
});

// --- textures: captures wait for the maps, not just the rig -----------------
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

test("an environment thumbnail waits for the ground's texture before it captures", async () => {
  stubCanvas();
  state.holdTextures = true;
  rigState.groundTexture = "ground-paper.jpg";
  const v = shown();
  const renders = recordRenders(v);
  let done = false;
  const shot = v.renderStyleThumbnail("outdoor").then((r) => { done = true; return r; });
  await flush();
  expect(state.textureLoads.map((l) => l.url)).toEqual([expect.stringContaining("ground-paper")]);
  expect(done).toBe(false);
  expect(renders).toHaveLength(0);                   // nothing drawn with a blank floor
  state.textureLoads[0].settle();
  expect(await shot).toBe("data:image/jpeg;base64,TEST");
  expect(renders.length).toBeGreaterThan(0);
  v.dispose();
});

test("a texture that fails to load still lets the capture run", async () => {
  stubCanvas();
  state.holdTextures = true;
  rigState.groundTexture = "ground-paper.jpg";
  const v = shown();
  const shot = v.renderViews(["iso"], { renderMode: "realistic" });
  await flush();
  state.textureLoads[0].settle(false);
  expect(await shot).toHaveLength(1);
  v.dispose();
});

test("renderViews('realistic') and the live switch wait for textures too", async () => {
  stubCanvas();
  state.holdTextures = true;
  rigState.groundTexture = "ground-paper.jpg";
  const v = shown();
  let viewsDone = false;
  const views = v.renderViews(["iso"], { renderMode: "realistic" }).then(() => { viewsDone = true; });
  let modeDone = false;
  const mode = v.setRenderMode("realistic").then(() => { modeDone = true; });
  await flush();
  expect(viewsDone).toBe(false);
  expect(modeDone).toBe(false);
  expect(v.getRenderMode()).toBe("cad");             // no untextured floor on screen
  for (const l of state.textureLoads) l.settle();
  await Promise.all([views, mode]);
  expect(v.getRenderMode()).toBe("realistic");
  v.dispose();
});

test("in CAD, a thumbnail of the default environment frees its rig too", async () => {
  stubCanvas();
  const v = shown();
  await v.renderStyleThumbnail("studio");            // the part's (default) environment
  const rig = rigState.rigs.find((r) => r.id === "studio");
  expect(rig.dispose).toHaveBeenCalledTimes(1);
  // …and a realistic switch afterwards simply loads it again.
  expect(await v.setRenderMode("realistic")).toBe("realistic");
  expect(rigState.rigs.filter((r) => r.id === "studio")).toHaveLength(2);
  v.dispose();
});

test("a thumbnail of the environment a realistic switch is loading keeps that rig", async () => {
  stubCanvas();
  const v = shown();
  let open;
  rigState.gate = new Promise((r) => { open = r; });
  const thumb = v.renderStyleThumbnail("studio");
  const mode = v.setRenderMode("realistic");         // joins the same in-flight load
  open();
  await Promise.all([thumb, mode]);
  const rig = rigState.rigs.find((r) => r.id === "studio");
  expect(v.getRenderMode()).toBe("realistic");
  expect(rig.dispose).not.toHaveBeenCalled();
  v.dispose();
});

test("a thumbnail whose live-rig restore throws leaves CAD at the CAD pixel ratio", async () => {
  stubCanvas();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const v = shown();
  await v.setRenderMode("realistic");                 // studio
  const ratios = [];
  state.renderer.getPixelRatio = () => 99;           // anything but the CAD ratio
  state.renderer.setPixelRatio = (r) => ratios.push(r);
  const events = [];
  v.onRenderModeChange((e) => events.push(e));
  const live = lastRig();
  // The restore re-enters the live rig; make that throw.
  const scene = sceneOf(v);
  const add = scene.add.bind(scene);
  let calls = 0;
  scene.add = (...objs) => { if (objs.includes(live.ground) && ++calls === 1) throw new Error("restore boom"); return add(...objs); };
  await v.renderStyleThumbnail("workshop");
  expect(v.getRenderMode()).toBe("cad");
  expect(events.at(-1)).toEqual(expect.objectContaining({ error: expect.stringContaining("couldn't load") }));
  expect(ratios).toEqual([1]);                        // applyPixelRatio("cad") ran (devicePixelRatio 1)
  v.dispose();
});

test("in CAD, renderViews('realistic') and a thumbnail of the same environment share the rig; the thumbnail finishing first cannot dispose it", async () => {
  stubCanvas();
  const v = shown();
  const resolvers = [];
  state.renderer.compileAsync = vi.fn(() => new Promise((resolve) => resolvers.push(resolve)));
  const views = v.renderViews(["iso"], { renderMode: "realistic" });
  const thumb = v.renderStyleThumbnail("studio");     // the default environment
  await flush();
  expect(rigState.rigs.filter((r) => r.id === "studio")).toHaveLength(1);
  expect(resolvers).toHaveLength(2);
  const rig = rigState.rigs[0];
  let disposedAtCapture = null;
  state.renderer.render = () => { if (disposedAtCapture === null) disposedAtCapture = rig.dispose.mock.calls.length > 0; };
  resolvers[1]();                                     // the thumbnail finishes first
  await thumb;
  expect(rig.dispose).not.toHaveBeenCalled();         // renderViews still holds it
  disposedAtCapture = null;
  resolvers[0]();
  expect(await views).toHaveLength(1);
  expect(disposedAtCapture).toBe(false);              // captured with a live rig
  expect(v.getRenderMode()).toBe("cad");
  expect(rig.dispose).toHaveBeenCalledTimes(1);       // released once both are done
  v.dispose();
});

// --- the environment backdrop under an orthographic camera -------------------
// three draws a texture background as a unit box through the ACTIVE camera's
// projection, which under ortho is a one-unit speck: an ortho face view in
// realistic mode lost its backdrop to the clear colour. The viewer draws the
// backdrop through a perspective camera looking the same way, then the scene
// through the ortho camera without clearing colour.
function recordPasses() {
  const passes = [];
  let target = null;
  state.renderer.setRenderTarget = (t) => { target = t; };
  state.renderer.render = (scene, camera) => {
    passes.push({
      target, scene, camera,
      background: scene.background, blurriness: scene.backgroundBlurriness, intensity: scene.backgroundIntensity,
      rotationY: scene.backgroundRotation.y, autoClearColor: state.renderer.autoClearColor,
      quaternion: camera.quaternion.clone(), fov: camera.fov, aspect: camera.aspect,
    });
  };
  return passes;
}
function expectBackdropThenScene([backdrop, main], v, cam) {
  const scene = sceneOf(v);
  const texture = lastRig().background;
  expect(backdrop.camera.isPerspectiveCamera).toBe(true);
  expect(backdrop.scene).not.toBe(scene);
  expect(backdrop.background).toBe(texture);
  expect(backdrop.blurriness).toBe(0.5);
  expect(backdrop.intensity).toBe(0.8);
  expect(backdrop.rotationY).toBeCloseTo(0.7);
  expect(backdrop.autoClearColor).toBe(true); // the backdrop pass clears
  expect(backdrop.quaternion.angleTo(cam.quaternion)).toBeCloseTo(0, 6);
  expect(backdrop.fov).toBe(45); // the live perspective camera's
  expect(backdrop.aspect).toBeCloseTo((cam.right - cam.left) / (cam.top - cam.bottom));
  expect(main.scene).toBe(scene);
  expect(main.camera).toBe(cam);
  expect(main.background).toBe(null); // no second (speck) backdrop
  expect(main.autoClearColor).toBe(false); // keeps the backdrop's colour
  expect(main.target).toBe(backdrop.target);
  // Everything put back.
  expect(scene.background).toBe(texture);
  expect(state.renderer.autoClearColor).toBe(true);
}

test("realistic + ortho: the live frame draws the backdrop through a perspective camera, then the scene through the ortho one", async () => {
  rigState.textureBackground = true;
  const v = shown();
  await v.setRenderMode("realistic");
  v.setProjection("orthographic");
  const passes = recordPasses();
  state.renderer.animationLoop(16);
  const main = passes.filter((p) => p.scene === sceneOf(v));
  expect(main).toHaveLength(1);
  const i = passes.indexOf(main[0]);
  expect(main[0].camera.isOrthographicCamera).toBe(true);
  expectBackdropThenScene([passes[i - 1], passes[i]], v, main[0].camera);
  v.dispose();
});

test("realistic + ortho: a capture of the current framing gets the same backdrop pass, into the capture target", async () => {
  stubCanvas();
  rigState.textureBackground = true;
  const v = shown();
  await v.setRenderMode("realistic");
  v.setProjection("orthographic");
  const passes = recordPasses();
  expect(v.captureCurrent({ size: 64 })).toBe("data:image/jpeg;base64,TEST");
  const offscreen = passes.filter((p) => p.target);
  expect(offscreen).toHaveLength(2);
  expect(offscreen[0].target.texture.type).toBe(THREE.HalfFloatType);
  expect(offscreen[1].camera.isOrthographicCamera).toBe(true);
  expectBackdropThenScene(offscreen, v, offscreen[1].camera);
  v.dispose();
});

test("realistic + ortho: the 8-bit capture fallback gets the backdrop pass too", async () => {
  stubCanvas();
  state.hdrReadable = false;
  rigState.textureBackground = true;
  const v = shown();
  await v.setRenderMode("realistic");
  v.setProjection("orthographic");
  const passes = recordPasses();
  v.captureCurrent({ size: 64 });
  const offscreen = passes.filter((p) => p.target);
  expect(offscreen).toHaveLength(2);
  expect(offscreen[0].target.texture.type).toBe(THREE.UnsignedByteType);
  expectBackdropThenScene(offscreen, v, offscreen[1].camera);
  v.dispose();
});

test("perspective realistic, and CAD under ortho, stay one pass", async () => {
  stubCanvas();
  rigState.textureBackground = true;
  const v = shown();
  await v.setRenderMode("realistic");
  let passes = recordPasses();
  state.renderer.animationLoop(16);
  v.captureCurrent({ size: 64 });
  expect(passes.map((p) => p.scene)).toEqual([sceneOf(v), sceneOf(v)]);
  expect(passes.every((p) => p.background === lastRig().background && p.autoClearColor === true)).toBe(true);
  // Canonical renders are perspective whatever the live view shows.
  v.setProjection("orthographic");
  passes = recordPasses();
  await v.renderViews(["front"], { renderMode: "realistic" });
  const offscreen = passes.filter((p) => p.target);
  expect(offscreen).toHaveLength(1);
  expect(offscreen[0].camera.isPerspectiveCamera).toBe(true);
  expect(offscreen[0].background).toBe(lastRig().background);
  await v.setRenderMode("cad");
  passes = recordPasses();
  state.renderer.animationLoop(32);
  v.captureCurrent({ size: 64 });
  expect(passes.map((p) => p.scene)).toEqual([sceneOf(v), sceneOf(v)]);
  expect(passes.every((p) => p.camera.isOrthographicCamera && p.background?.isColor)).toBe(true);
  v.dispose();
});

test("the backdrop pass puts the scene's background back even when a render throws", async () => {
  rigState.textureBackground = true;
  const v = shown();
  await v.setRenderMode("realistic");
  v.setProjection("orthographic");
  let n = 0;
  state.renderer.render = () => { if (++n === 2) throw new Error("gl lost"); };
  stubCanvas();
  expect(() => v.captureCurrent({ size: 64 })).toThrow("gl lost");
  expect(sceneOf(v).background).toBe(lastRig().background);
  expect(state.renderer.autoClearColor).toBe(true);
  v.dispose();
});

// --- the contact shadow under a cutaway ---------------------------------------
test("with the cutaway on, the contact shadow is clipped by its plane and re-renders when the plane changes", async () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const v = shown();
  await v.setRenderMode("realistic");
  const render = lastRig().shadow.render;
  expect(render.mock.calls.at(-1)[2].clippingPlanes).toBe(null);
  render.mockClear();
  v.setCutawayEnabled(true);
  now += 1000;
  state.renderer.animationLoop(); // settled: one full render
  expect(render).toHaveBeenCalled();
  const planes = render.mock.calls.at(-1)[2].clippingPlanes;
  expect(planes).toHaveLength(1);
  const live = v.getCutawayPlane();
  expect(planes[0].normal.toArray()).toEqual(live.normal.toArray());
  expect(planes[0].constant).toBe(live.constant);
  render.mockClear();
  v.setCutawayEnabled(false);
  now += 1000;
  state.renderer.animationLoop();
  expect(render.mock.calls.at(-1)[2].clippingPlanes).toBe(null);
  v.dispose();
});

// --- laser burns: sheet frames ride the one lazy frame channel ---------------
// A laser sheet in oak beside an oak block that is not a sheet part: only the sheet
// compiles the burn pass (sheet-look.js burnsFor), so every other program is untouched.
const square = (k) => k.shape2d([[0, 0], [30, 0], [30, 30], [0, 30]]);
const sheetPartDef = () => ({
  meta: { title: "t" },
  parts: {
    panel: sheetPart({ views: ["main"], display: { material: "oak" }, material: "birch plywood", thickness: 3, profile: square }),
    block: { build: () => null, display: { material: "oak" } },
  },
});
function shownSheets() {
  const v = createViewer(createContainer(), sheetPartDef());
  for (const n of ["panel", "block"]) v.setSubGeometry(n, payload());
  v.showAssembly(["panel", "block"], { frame: true });
  return v;
}

test("only the laser sheet compiles the burn pass; the non-sheet oak keeps the plain wood program", async () => {
  const v = shownSheets();
  await v.setRenderMode("realistic");
  expect(v.__subMesh("panel").material.customProgramCacheKey()).toBe("pf-pattern:wood|pf-burn");
  expect(v.__subMesh("block").material.customProgramCacheKey()).toBe("pf-pattern:wood");
  v.dispose();
});

test("sheet frames reach the burning material and its cutaway clone; a missing frame is plain wood", async () => {
  const v = shownSheets();
  await v.setRenderMode("realistic");
  const base = v.__subMesh("panel").material;
  expect(base.userData.patternUniforms.pfSheetT.value).toBe(0);
  const frame = new THREE.Matrix4().makeTranslation(1, 2, 3).toArray();
  v.setSheetFrames({ panel: { frame, t: 3, plies: 3 } });
  v.setCutawayEnabled(true);
  const clipped = v.__subMesh("panel").material;
  expect(clipped).not.toBe(base);
  const u = clipped.userData.patternUniforms;
  expect(u).toBe(base.userData.patternUniforms);
  expect(u.pfSheetFrame.value.toArray()).toEqual(frame);
  expect(u.pfSheetT.value).toBe(3);
  expect(u.pfPlyT, "oak has no plies").toBeUndefined();
  v.setSheetFrames({});
  expect(u.pfSheetT.value).toBe(0);
  v.dispose();
});

// --- plies: a laminated wood stacks them by its sheet frame, else by its own box ---------
test("a plywood sheet's frame stacks its plies; a plywood solid stacks them along its thinnest axis", async () => {
  const v = createViewer(createContainer(), {
    meta: { title: "t" },
    parts: {
      panel: sheetPart({ views: ["main"], display: { material: "plywood" }, material: "birch plywood", thickness: 6, profile: square }),
      block: { build: () => null, display: { material: "plywood" } },
    },
  });
  // payload(): the shared test mesh — its box decides the block's laminate frame
  for (const n of ["panel", "block"]) v.setSubGeometry(n, payload());
  v.showAssembly(["panel", "block"], { frame: true });
  await v.setRenderMode("realistic");
  const panel = v.__subMesh("panel").material.userData.patternUniforms;
  const block = v.__subMesh("block").material.userData.patternUniforms;
  expect(v.__subMesh("block").material.customProgramCacheKey()).toBe("pf-pattern:wood|pf-ply");
  // Before the sheet frame lands, the panel stacks by its box like the block.
  const box = v.__subMesh("block").geometry.boundingBox;
  const ext = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  expect(block.pfPlyT.value).toBeCloseTo(Math.min(...ext));
  expect(block.pfPlyCount.value).toBe(plyCount(Math.min(...ext)));
  const frame = new THREE.Matrix4().makeTranslation(1, 2, 3).toArray();
  v.setSheetFrames({ panel: { frame, t: 6, plies: 5 } });
  expect(panel.pfPlyFrame.value.toArray()).toEqual(frame);
  expect([panel.pfPlyT.value, panel.pfPlyCount.value]).toEqual([6, 5]);
  expect(panel.pfSheetT.value).toBe(6); // and burns by it
  v.dispose();
});

test("frames are pulled from the source only when the realistic look is drawn", async () => {
  const v = shownSheets();
  const frame = new THREE.Matrix4().makeTranslation(0, 0, -3).toArray();
  const source = vi.fn(() => ({ print: {}, sheet: { panel: { frame, t: 3, plies: 0 } } }));
  v.setFrameSource(source);
  v.invalidateFrames();
  expect(source).not.toHaveBeenCalled();              // CAD: nothing is computed
  await v.setRenderMode("realistic");
  expect(source).toHaveBeenCalledTimes(1);
  expect(v.__subMesh("panel").material.userData.patternUniforms.pfSheetFrame.value.toArray()).toEqual(frame);
  v.invalidateFrames();                               // a delivery while realistic: pulled at once
  expect(source).toHaveBeenCalledTimes(2);
  v.dispose();
});

// A laser sheet naming no material draws as its stock (sheet-look.js realisticDisplay),
// not as a PLA print — realistic-only: the CAD material is exactly as before.
test("a laser sheet with no material draws its stock's look in realistic; CAD is unchanged", async () => {
  const def = { meta: { title: "t" }, parts: {
    ply: sheetPart({ views: ["main"], material: "birch plywood", thickness: 3, profile: square }),
    acrylic: sheetPart({ views: ["main"], material: "3 mm Perspex", thickness: 3, profile: square }),
    stained: sheetPart({ views: ["main"], display: { color: 0x2e8b3d }, material: "birch plywood", thickness: 3, profile: square }),
  } };
  const v = createViewer(createContainer(), def);
  for (const n of Object.keys(def.parts)) v.setSubGeometry(n, payload());
  v.showAssembly(Object.keys(def.parts), { frame: true });
  const cad = v.__subMesh("ply").material;
  expect(cad.color.getHex()).toBe(0x9fb4cc);
  await v.setRenderMode("realistic");
  expect(v.__subMesh("ply").material.customProgramCacheKey()).toBe("pf-pattern:wood|pf-ply|pf-burn");
  expect(v.__subMesh("ply").material.color.getHex()).toBe(0xffffff);       // the map carries plywood's colour
  expect(v.__subMesh("acrylic").material.transmission).toBe(1);
  expect(v.__subMesh("stained").material.color.getHex()).toBe(0x2e8b3d);   // a bare colour tints the plywood
  await v.setRenderMode("cad");
  expect(v.__subMesh("ply").material).toBe(cad);
  v.dispose();
});

// --- the per-capture cutaway choice, on the real cutaway -----------------------
// viewer-cutaway.test.js pins which capture paths lift the section; these pin
// what a lifted pass leaves behind in each look, with the plane sitting where it
// cuts the whole part away (partforge-cloud feedback #308).
const cutawayLook = (v) => ({
  state: JSON.stringify(v.getCutawayState()),
  plane: JSON.stringify(v.getCutawayPlane()),
  clipping: state.renderer.localClippingEnabled,
  mode: v.getRenderMode(),
  // A borrowed look re-derives the clipped clones, so compare what they are, not which.
  materials: Object.keys(part.parts).map((n) => {
    const m = v.__subMesh(n).material;
    return [m.type, m.clippingPlanes?.length ?? 0, m.opacity];
  }),
  visible: Object.keys(part.parts).map((n) => v.__subMesh(n).visible),
});
function hideEverything(v) {
  expect(v.setCutawayEnabled(true)).toBe(true);
  // Move every piece 100 mm to the plane's cut side (a restore refuses a plane
  // that hides the whole part, so the part goes past the plane instead). The
  // pivot stands model Z up: a model (x, y, z) offset is world (x, z, -y).
  const n = v.getCutawayPlane().normal;
  const away = new THREE.Matrix4().makeTranslation(-100 * n.x, 100 * n.z, -100 * n.y).toArray();
  for (const name of Object.keys(part.parts)) v.setSubPose(name, away);
}

test("a CAD capture of the whole part leaves a hide-everything cutaway exactly as it was", async () => {
  stubCanvas();
  const v = shown();
  hideEverything(v);
  const before = cutawayLook(v);

  const whole = v.captureCanonicalViews(["iso"]);
  expect(whole[0]).toMatchObject({ cutaway: false, cutawayHidesPart: false });
  expect(cutawayLook(v)).toEqual(before);

  const kept = v.captureCanonicalViews(["iso"], { cutaway: true });
  expect(kept[0]).toMatchObject({ cutaway: true, cutawayHidesPart: true });
  expect(cutawayLook(v)).toEqual(before);
  v.dispose();
});

test("a realistic capture of the whole part renders its shadow unclipped, then clipped again for the live view", async () => {
  stubCanvas();
  const v = shown();
  hideEverything(v);
  await v.setRenderMode("realistic");
  const before = cutawayLook(v);
  const render = lastRig().shadow.render;
  render.mockClear();

  const shots = await v.renderViews(["iso"], { renderMode: "realistic" });

  expect(shots[0]).toMatchObject({ cutaway: false });
  const planes = render.mock.calls.map((c) => c[2].clippingPlanes);
  expect(planes[0]).toBe(null); // the pass's shadow: the whole part casts
  expect(planes.at(-1)).toHaveLength(1); // the live view's, cut again
  expect(cutawayLook(v)).toEqual(before);

  // Keeping the cutaway touches neither the shadow nor the section.
  render.mockClear();
  const kept = await v.renderViews(["iso"], { renderMode: "realistic", cutaway: true });
  expect(kept[0]).toMatchObject({ cutaway: true, cutawayHidesPart: true });
  expect(render).not.toHaveBeenCalled();
  expect(cutawayLook(v)).toEqual(before);
  v.dispose();
});

test("a realistic capture borrowed from CAD draws the whole part and puts the CAD cutaway back", async () => {
  stubCanvas();
  const v = shown();
  hideEverything(v);
  const before = cutawayLook(v);

  const shots = await v.renderViews(["iso"], { renderMode: "realistic" });

  expect(shots[0]).toMatchObject({ cutaway: false });
  expect(lastRig().shadow.render.mock.calls.every((c) => c[2].clippingPlanes === null)).toBe(true);
  expect(cutawayLook(v)).toEqual(before);
  v.dispose();
});

test("a whole-part capture that throws still gives the cutaway and the shadow back", async () => {
  stubCanvas();
  const v = shown();
  hideEverything(v);
  await v.setRenderMode("realistic");
  const before = cutawayLook(v);
  const render = lastRig().shadow.render;
  render.mockClear();
  state.renderer.readRenderTargetPixels = () => { throw new Error("readback failed"); };

  await expect(v.renderViews(["iso"], { renderMode: "realistic" })).rejects.toThrow("readback failed");

  expect(cutawayLook(v)).toEqual(before);
  expect(render.mock.calls.at(-1)[2].clippingPlanes).toHaveLength(1);
  v.dispose();
});

// ---- setLook: a tab's whole look (mode plus scene) in one step ----

const sceneLook = (environment, named = true) => ({ mode: "realistic", environment, named });
const cadLook = { mode: "cad", environment: "studio", named: false };
const celLook = { mode: "cel", environment: "studio", named: false };
const modeEvents = (v) => { const events = []; v.onRenderModeChange((e) => events.push(e)); return events; };
const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});
// The fake renderer has no shadow maps, which cel's programs are keyed on.
const allowCel = () => { state.renderer.shadowMap = { enabled: false, type: THREE.PCFShadowMap, autoUpdate: true }; };
function closeGate() {
  let open;
  rigState.gate = new Promise((resolve) => { open = resolve; });
  return () => { rigState.gate = null; open(); };
}

test("setLook applies mode and scene in one load", async () => {
  const v = shown();
  expect(await v.setLook(sceneLook("print-bed"))).toBe("ok");
  expect(rigState.loads).toBe(1);
  expect(await v.setLook(sceneLook("outdoor"))).toBe("ok");
  expect(rigState.loads).toBe(2);
  expect(lastRig().id).toBe("outdoor");
  expect(sceneOf(v).environment).toBe(lastRig().envMap);
  expect(v.isEnvironmentChosen()).toBe(true);
  v.dispose();
});

test("leaving a scene for CAD loads nothing", async () => {
  const v = shown();
  await v.setLook(sceneLook("print-bed"));
  const envs = [];
  v.onEnvironmentChange((id) => envs.push(id));
  expect(await v.setLook(cadLook)).toBe("ok");
  expect(rigState.loads).toBe(1);
  expect(v.getRenderMode()).toBe("cad");
  expect(v.getEnvironment()).toBe("studio");
  expect(envs).toEqual(["studio"]);
  expect(v.isEnvironmentChosen()).toBe(false);
  v.dispose();
});

test("the last look wins", async () => {
  const v = shown();
  const events = modeEvents(v);
  const open = closeGate();
  const first = v.setLook(sceneLook("workshop"), { onFail: "cad" });
  expect(await v.setLook(cadLook)).toBe("ok");
  open();
  expect(await first).toBe("superseded");
  expect(v.getRenderMode()).toBe("cad");
  expect(events.some((e) => e.mode === "realistic")).toBe(false);
  v.dispose();
});

test("going back to the scene still on screen supersedes the one loading", async () => {
  quiet();
  const v = shown();
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  const open = closeGate();
  rigState.failIds.add("workshop"); // a late failure must not reach the screen either
  const late = v.setLook(sceneLook("workshop"), { onFail: "cad" });
  expect(sceneOf(v).environment).toBe(outdoor.envMap); // the old look stays while it loads
  expect(await v.setLook(sceneLook("outdoor"))).toBe("ok");
  const events = modeEvents(v);
  open();
  expect(await late).toBe("superseded");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.getEnvironment()).toBe("outdoor");
  expect(sceneOf(v).environment).toBe(outdoor.envMap);
  expect(events).toEqual([]);
  v.dispose();
});

test("going back to the scene on screen while cel compiles leaves nothing pending", async () => {
  const v = shown();
  allowCel();
  await v.setLook(sceneLook("outdoor"));
  const cel = v.setLook(celLook);
  expect(v.isCelPending()).toBe(true);
  expect(await v.setLook(sceneLook("outdoor"))).toBe("ok");
  expect(v.isCelPending()).toBe(false);
  expect(await cel).toBe("superseded");
  expect(v.getRenderMode()).toBe("realistic");
  v.dispose();
});

test("onFail \"cad\" leaves the scene", async () => {
  quiet();
  const v = shown();
  await v.setLook(sceneLook("outdoor"));
  const events = modeEvents(v);
  rigState.failIds.add("print-bed");
  expect(await v.setLook(sceneLook("print-bed"), { onFail: "cad" })).toBe("failed");
  expect(v.getRenderMode()).toBe("cad");
  expect(v.isRealisticPending()).toBe(false);
  expect(sceneOf(v).environment).toBe(null);
  expect(events).toEqual([
    { mode: "realistic", busy: true, error: null },
    { mode: "cad", busy: false, error: expect.any(String) },
  ]);
  v.dispose();
});

test("onFail \"keep\" keeps the scene", async () => {
  quiet();
  const v = shown();
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  rigState.failIds.add("print-bed");
  expect(await v.setLook(sceneLook("print-bed"))).toBe("failed");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.getEnvironment()).toBe("outdoor");
  expect(sceneOf(v).environment).toBe(outdoor.envMap);
  v.dispose();
});

test("a failed cel compile honours the policy", async () => {
  quiet();
  const v = shown();
  allowCel();
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  const events = modeEvents(v);
  state.renderer.compileAsync.mockRejectedValue(new Error("no program"));

  // Kept: the scene, its id and its having been chosen are all still in effect.
  expect(await v.setLook(celLook)).toBe("failed");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.getEnvironment()).toBe("outdoor");
  expect(v.isEnvironmentChosen()).toBe(true);
  expect(sceneOf(v).environment).toBe(outdoor.envMap);
  expect(console.warn).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ message: "no program" }));
  expect(events.at(-1)).toEqual({ mode: "realistic", busy: false, error: expect.any(String) });

  events.length = 0;
  expect(await v.setLook(celLook, { onFail: "cad" })).toBe("failed");
  expect(v.getRenderMode()).toBe("cad");
  expect(v.isCelPending()).toBe(false);
  expect(events).toEqual([
    { mode: "realistic", busy: true, error: null },
    { mode: "cad", busy: false, error: expect.any(String) },
  ]);
  v.dispose();
});

test("a failed scene is tried again", async () => {
  quiet();
  const v = shown();
  rigState.failIds.add("print-bed");
  expect(await v.setLook(sceneLook("print-bed"), { onFail: "cad" })).toBe("failed");
  rigState.failIds.clear();
  expect(await v.setLook(sceneLook("print-bed"), { onFail: "cad" })).toBe("ok");
  expect(rigState.loads).toBe(2);
  expect(v.getRenderMode()).toBe("realistic");
  v.dispose();
});

test("returning to a shown scene does not load it again", async () => {
  stubCanvas();
  const v = shown();
  await v.setLook(sceneLook("print-bed"));
  await v.setLook(cadLook);
  await v.renderStyleThumbnail("print-bed");
  await v.setLook(sceneLook("print-bed"));
  const beds = rigState.rigs.filter((r) => r.id === "print-bed");
  expect(beds).toHaveLength(1);
  expect(beds[0].dispose).not.toHaveBeenCalled();
  await v.setLook(cadLook);
  v.dispose();
  await vi.waitFor(() => expect(beds[0].dispose).toHaveBeenCalledTimes(1));
});

test("a scene loaded only for a thumbnail is still freed", async () => {
  stubCanvas();
  const v = shown();
  await v.setLook(cadLook);
  await v.renderStyleThumbnail("outdoor");
  await vi.waitFor(() => expect(lastRig().dispose).toHaveBeenCalledTimes(1));
  v.dispose();
});

test("a viewer disposed while a look loads frees the scene and reports it superseded", async () => {
  const v = shown();
  const open = closeGate();
  const loading = v.setLook(sceneLook("workshop"), { onFail: "cad" });
  v.dispose();
  open();
  expect(await loading).toBe("superseded");
  await vi.waitFor(() => expect(lastRig().dispose).toHaveBeenCalledTimes(1));
  expect(await v.setLook(cadLook)).toBe("superseded");
});

test("renderViews uses the scene it is given", async () => {
  stubCanvas();
  const v = shown();
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  const drawnUnder = [];
  const render = state.renderer.render;
  state.renderer.render = function (...args) { drawnUnder.push(sceneOf(v).environment); return render.apply(this, args); };

  // The fake rigs share an exposure and look alike; tell the live one apart.
  outdoor.exposure = state.renderer.toneMappingExposure = 0.6;
  const shots = await v.renderViews(["iso"], { renderMode: "realistic", environment: "studio" });

  expect(shots).toHaveLength(1);
  const studio = lastRig();
  expect(studio.id).toBe("studio");
  expect(drawnUnder.length).toBeGreaterThan(0);
  expect(drawnUnder.every((env) => env === studio.envMap)).toBe(true);
  // The live view is exactly where it was, and the borrowed scene is freed.
  expect(v.getEnvironment()).toBe("outdoor");
  expect(v.getRenderMode()).toBe("realistic");
  expect(sceneOf(v).environment).toBe(outdoor.envMap);
  expect(sceneOf(v).background).toBe(outdoor.background);
  expect(state.renderer.toneMappingExposure).toBe(0.6);
  expect(outdoor.ground.parent).toBe(sceneOf(v));
  expect(outdoor.shadow.group.parent).toBe(sceneOf(v));
  expect(studio.ground.parent).toBe(null);
  expect(studio.shadow.group.parent).toBe(null);
  await vi.waitFor(() => expect(studio.dispose).toHaveBeenCalledTimes(1));
  expect(outdoor.dispose).not.toHaveBeenCalled();
  v.dispose();
});

test.each(["realistic", "cad", "cel"])("a capture in another scene leaves the ground's record alone (live: %s)", async (mode) => {
  stubCanvas();
  const v = shown();
  allowCel();
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  const placed = floorOf(outdoor.setGround.mock.calls.at(-1)[0]);
  if (mode !== "realistic") await v.setLook(mode === "cad" ? cadLook : celLook);
  expect(v.getRenderMode()).toBe(mode);

  // The part moves with the floor held, then the hold is released.
  v.holdGround(true);
  for (const n of Object.keys(part.parts)) v.setSubPose(n, new THREE.Matrix4().makeTranslation(20, 0, 0).toArray());
  v.holdGround(false);
  await v.renderViews(["iso"], { renderMode: "realistic", environment: "studio" });

  v.holdGround(true);
  await v.setLook(sceneLook("outdoor"));
  v.showAssembly(Object.keys(part.parts));
  expect(floorOf(outdoor.setGround.mock.calls.at(-1)[0])).toEqual(placed);
  v.dispose();
});

test("a kept scene keeps its own chosen flag past a superseded look", async () => {
  quiet();
  const v = shown();
  await v.setLook(sceneLook("outdoor", true));
  const superseded = v.setLook(sceneLook("print-bed", false));
  rigState.failIds.add("workshop");
  expect(await v.setLook(sceneLook("workshop", false))).toBe("failed");
  expect(await superseded).toBe("superseded");
  expect(v.getEnvironment()).toBe("outdoor");
  expect(v.isEnvironmentChosen()).toBe(true);

  // Going back to the scene on screen without naming it counts as landing too.
  await v.setLook(sceneLook("outdoor", false));
  expect(await v.setLook(sceneLook("workshop", true))).toBe("failed");
  expect(v.isEnvironmentChosen()).toBe(false);
  v.dispose();
});

test("a whole-part capture in another scene never re-renders the live scene's shadow", async () => {
  stubCanvas();
  const v = shown();
  hideEverything(v);
  await v.setLook(sceneLook("outdoor"));
  const outdoor = lastRig();
  const before = cutawayLook(v);
  outdoor.shadow.render.mockClear();

  await v.renderViews(["iso"], { renderMode: "realistic", environment: "studio" });

  expect(outdoor.shadow.render).not.toHaveBeenCalled();
  const planes = lastRig().shadow.render.mock.calls.map((c) => c[2].clippingPlanes);
  expect(planes.length).toBeGreaterThan(0);
  expect(planes.every((p) => p === null)).toBe(true); // the borrowed scene's: whole
  expect(cutawayLook(v)).toEqual(before);
  v.dispose();
});

// --- a scene's floor images under setLook ---------------------------------------
// Hold every image, with each scene asking for its real floor files.
function holdFloors() {
  state.holdTextures = true;
  rigState.ownFloor = true;
}
const requestsFor = (file) => state.textureLoads.filter((l) => l.url.includes(file));
// Answer what has been asked for since the last call: `failing` 404s, the rest arrive.
function answer(failing = () => false) {
  for (const l of state.textureLoads) {
    if (l.answered) continue;
    l.answered = true;
    l.settle(!failing(l.url));
  }
}
const isFloor = (url) => url.includes("ground-");

test("a tab whose floor images fail shows CAD, and opening it again asks for them again", async () => {
  quiet();
  holdFloors();
  const v = shown();
  const events = modeEvents(v);
  const first = v.setLook(sceneLook("print-bed"), { onFail: "cad" });
  await flush();
  answer((url) => url.includes("ground-pei-rough"));
  expect(await first).toBe("failed");
  expect(v.getRenderMode()).toBe("cad");
  expect(events.at(-1)).toEqual({ mode: "cad", busy: false, error: "couldn't load realistic view" });
  const [bed] = rigState.rigs;
  await vi.waitFor(() => expect(bed.dispose).toHaveBeenCalledTimes(1)); // nobody saw it: not kept

  const again = v.setLook(sceneLook("print-bed"), { onFail: "cad" });
  await flush();
  expect(requestsFor("ground-pei-rough")).toHaveLength(2);
  expect(requestsFor("ground-pei.")).toHaveLength(1); // that one arrived
  const picture = requestsFor("ground-pei-rough")[1].texture;
  picture.image = { width: 4, height: 4 };
  answer();
  expect(await again).toBe("ok");
  expect(v.getRenderMode()).toBe("realistic");
  // What the scene holds is the first Texture: the picture has to end up in that one.
  const held = requestsFor("ground-pei-rough")[0].texture;
  expect(held.image).toBe(picture.image);
  expect(held.version).toBeGreaterThan(0);

  // It has been on screen now: back and forth asks for nothing.
  const asked = state.textureLoads.length;
  await v.setLook(cadLook);
  expect(await v.setLook(sceneLook("print-bed"), { onFail: "cad" })).toBe("ok");
  expect(state.textureLoads).toHaveLength(asked);
  expect(rigState.loads).toBe(2);
  v.dispose();
});

test("a pick whose floor images fail keeps the scene that was there", async () => {
  quiet();
  holdFloors();
  const v = shown();
  const landed = v.setLook(sceneLook("workshop"));
  await flush();
  answer();
  expect(await landed).toBe("ok");
  const workshop = lastRig();
  const events = modeEvents(v);
  const pick = v.setLook(sceneLook("outdoor"));
  await flush();
  answer(isFloor);
  expect(await pick).toBe("failed");
  expect(v.getRenderMode()).toBe("realistic");
  expect(v.getEnvironment()).toBe("workshop");
  expect(sceneOf(v).environment).toBe(workshop.envMap);
  expect(workshop.dispose).not.toHaveBeenCalled();
  expect(events.at(-1)).toEqual({ mode: "realistic", busy: false, error: "couldn't load that environment" });
  v.dispose();
});

test("a floor image that never answers fails the switch at the cap, and is used once it arrives", async () => {
  quiet();
  holdFloors();
  const v = shown();
  vi.useFakeTimers();
  try {
    const stuck = v.setLook(sceneLook("print-bed"), { onFail: "cad" });
    await vi.advanceTimersByTimeAsync(14000);
    expect(v.isRealisticPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await stuck).toBe("failed");
    expect(v.getRenderMode()).toBe("cad");
  } finally { vi.useRealTimers(); }
  const asked = state.textureLoads.length;
  answer();
  expect(await v.setLook(sceneLook("print-bed"), { onFail: "cad" })).toBe("ok");
  expect(state.textureLoads).toHaveLength(asked);
  v.dispose();
});

const oakPart = { meta: { title: "t" }, parts: { body: { build: () => null, display: { material: "oak" } } } };
function shownOak() {
  const v = createViewer(createContainer(), oakPart);
  v.setSubGeometry("body", payload());
  v.showAssembly(["body"], { frame: true });
  return v;
}

test("a material image that fails still lands the scene", async () => {
  holdFloors();
  const v = shownOak();
  const landing = v.setLook(sceneLook("workshop"), { onFail: "cad" });
  await flush();
  expect(requestsFor("pattern-oak").length).toBeGreaterThan(0);
  answer((url) => url.includes("pattern-"));
  expect(await landing).toBe("ok");
  expect(v.getRenderMode()).toBe("realistic");
  v.dispose();
});

test("a material image that never answers still lands the scene, at the cap", async () => {
  holdFloors();
  const v = shownOak();
  vi.useFakeTimers();
  try {
    const landing = v.setLook(sceneLook("workshop"), { onFail: "cad" });
    await vi.advanceTimersByTimeAsync(10);
    for (const l of state.textureLoads) if (isFloor(l.url)) l.settle();
    await vi.advanceTimersByTimeAsync(15500);
    expect(await landing).toBe("ok");
  } finally { vi.useRealTimers(); }
  v.dispose();
});

test("renderViews with a missing floor still returns its images, and a tab then asks for the floor again", async () => {
  stubCanvas();
  holdFloors();
  const v = shown();
  const shots = v.renderViews(["iso"], { renderMode: "realistic", environment: "print-bed" });
  await flush();
  answer(isFloor);
  expect(await shots).toHaveLength(1);
  expect(requestsFor("ground-pei.")).toHaveLength(1);
  const opened = v.setLook(sceneLook("print-bed"), { onFail: "cad" });
  await flush();
  expect(requestsFor("ground-pei.")).toHaveLength(2);
  answer();
  expect(await opened).toBe("ok");
  v.dispose();
});

test("setRenderMode with a missing floor lands the scene without it, and never asks again", async () => {
  holdFloors();
  const v = shown();
  const landing = v.setRenderMode("realistic");
  await flush();
  answer(isFloor);
  expect(await landing).toBe("realistic");
  await v.setRenderMode("cad");
  expect(await v.setRenderMode("realistic")).toBe("realistic");
  expect(requestsFor("ground-paper.")).toHaveLength(1);
  expect(rigState.loads).toBe(1);
  v.dispose();
});

test("a scene a capture is borrowing outlives its failed floor", async () => {
  quiet();
  stubCanvas();
  holdFloors();
  const v = shown();
  const look = v.setLook(sceneLook("print-bed"), { onFail: "cad" });
  await flush(); // compiled: only the floor is awaited now
  // The capture borrows the same rig, and is still compiling when the switch fails.
  let compiled;
  state.renderer.compileAsync.mockImplementation(() => new Promise((r) => { compiled = r; }));
  const shots = v.renderViews(["iso"], { renderMode: "realistic", environment: "print-bed" });
  await flush();
  answer(isFloor);
  expect(await look).toBe("failed");
  await flush();
  expect(rigState.rigs).toHaveLength(1);
  const [bed] = rigState.rigs;
  expect(bed.dispose).not.toHaveBeenCalled();
  compiled();
  expect(await shots).toHaveLength(1);
  await vi.waitFor(() => expect(bed.dispose).toHaveBeenCalledTimes(1)); // the capture gave it back
  v.dispose();
});

// --- a look landing during an animation ------------------------------------------
const LIFT = new THREE.Matrix4().makeTranslation(0, 0, 40).toArray();
const lift = (v) => { for (const n of Object.keys(part.parts)) v.setSubPose(n, LIFT); };
async function floorWhenLanding(late) {
  const v = shown();
  const open = closeGate();
  const landing = v.setLook(sceneLook("workshop"), { onFail: "cad" });
  if (!late) { open(); await landing; }
  v.holdGround(true);
  lift(v);
  if (late) { open(); await landing; }
  const placed = floorOf(lastRig().setGround.mock.calls.at(-1)[0]);
  v.dispose();
  return placed;
}

test("a scene that lands while the ground is held puts its floor where the hold began", async () => {
  expect(await floorWhenLanding(true)).toEqual(await floorWhenLanding(false));
});

test("a capture during an animation in CAD keeps placing its floor under the pose it draws", async () => {
  stubCanvas();
  const v = shown();
  v.holdGround(true);
  lift(v);
  await v.renderViews(["iso"], { renderMode: "realistic", environment: "studio" });
  expect(lastRig().setGround.mock.calls.at(-1)[0].y).toBeCloseTo(39.5); // the pose drawn, not the rest pose (-0.5)
  v.dispose();
});

test("setRenderMode during an animation still places the floor under the pose of the moment", async () => {
  const v = shown();
  v.holdGround(true);
  lift(v);
  await v.setRenderMode("realistic");
  expect(lastRig().setGround.mock.calls.at(-1)[0].y).toBeCloseTo(39.5); // the pose drawn, not the rest pose (-0.5)
  v.dispose();
});
