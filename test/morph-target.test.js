// @vitest-environment happy-dom
// runtime.getMorphTarget(): the live view as the morph player's become() takes it,
// read from the real viewer on a stand-in WebGLRenderer.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Matrix4, Vector3 } from "three";

vi.mock("three", async (importOriginal) => ({
  ...(await importOriginal()),
  WebGLRenderer: class {
    constructor() {
      this.domElement = document.createElement("canvas");
      this.compileAsync = async () => {};
      this.capabilities = { maxTextureSize: 8192, textureTypeReadable: () => true };
    }
    getContext() { return { getContextAttributes: () => ({ stencil: true }) }; }
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    getSize(size) { return size.set(400, 300); }
    setAnimationLoop() {}
    render() {}
    setRenderTarget() {}
    getRenderTarget() { return null; }
    getClearAlpha() { return 1; }
    setClearAlpha() {}
    dispose() {}
  },
}));

const viewers = vi.hoisted(() => []);
vi.mock("../src/framework/viewer.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, createViewer: (...args) => { viewers.push(real.createViewer(...args)); return viewers.at(-1); } };
});

import { cadAppearance } from "../src/framework/materials/resolve.js";
import { mount } from "../src/framework/mount.js";
import { boundsOf, boxSoup, previewGlbFor } from "./helpers/preview-glb.js";

const cube = (k, p) => k.box({ min: [0, 0, 0], max: [p.h, p.h, p.h] });
// `body` is delivered at the origin and stood 10 mm along X by the viewer.
const part = () => ({
  meta: { title: "Morph target", backend: "manifold" },
  defaults: { h: 4 },
  views: { main: { label: "Main" } },
  parts: {
    body: { label: "Body", views: ["main"], display: { color: 0x22aa44 }, build: cube, place: (s) => s.translate([10, 0, 0]) },
    knob: { label: "Knob", views: ["main"], build: cube },
  },
  parameters: [{ id: "size", title: "Size", advanced: [{ key: "h", label: "Height", min: 1, max: 10, step: 1 }] }],
});
const DELIVERY = [
  { ...boxSoup("body", [0, 0, 0], [4, 4, 4]), reads: ["h"], frame: "canonical" },
  { ...boxSoup("knob", [0, 6, 0], [2, 8, 2]), reads: ["h"], frame: "canonical" },
];
const CORNER = [14, 4, 4]; // one of body's, where it stands

let worker, runtime;
const reply = (data) => worker.onmessage({ data });
function start(options) {
  const el = (tag = "div") => document.body.appendChild(document.createElement(tag));
  const viewer = el();
  Object.defineProperties(viewer, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  runtime = mount(part(), {
    createWorker: () => (worker = { postMessage() {}, terminate() {}, onmessage: null }),
    elements: { viewer, controls: el(), rail: el(), tabs: el(), status: { status: el(), busy: el(), phase: el() } },
    ...options,
  });
}
async function build(meshes = DELIVERY) {
  start();
  reply({ type: "ready" });
  reply({ type: "meshes", ms: 1, meshes });
  await runtime.ready;
}

beforeEach(() => {
  viewers.length = 0;
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  runtime.dispose();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("there is no target", () => {
  test("before the first build, while a piece is missing, or after dispose()", async () => {
    start();
    expect(runtime.getMorphTarget()).toBeNull();
    reply({ type: "ready" });
    reply({ type: "meshes", ms: 1, meshes: DELIVERY.slice(0, 1) });
    expect(runtime.getMorphTarget()).toBeNull();
    reply({ type: "meshes", ms: 1, meshes: DELIVERY.slice(1) });
    expect(runtime.getMorphTarget()).not.toBeNull();
    runtime.dispose();
    expect(runtime.getMorphTarget()).toBeNull();
  });

  test("while a rebuild is pending", async () => {
    await build();
    runtime.setParams({ h: 5 });
    expect(runtime.getMorphTarget()).toBeNull();
  });

  test("while a cached preview is showing", async () => {
    start({ preview: await previewGlbFor(DELIVERY, part(), "main") });
    await vi.waitFor(() => expect(runtime.previewActive).toBe(true));
    expect(runtime.getMorphTarget()).toBeNull();
  });
});

test.each(["perspective", "orthographic"])("a corner lands where the %s camera shows it, before the next frame is drawn", async (projection) => {
  await build();
  const [viewer] = viewers;
  viewer.setCameraState({ pos: [40, 2, 3], target: [1, 2, 3] }); // face on, or it leaves orthographic
  runtime.projection.set(projection);
  viewer.setCameraState({ pos: [30, 2, 3], target: [1, 2, 3] });
  expect(runtime.projection.get()).toBe(projection);
  const before = runtime.getViewerState();
  const { matrix, view, projection: lens } = runtime.getMorphTarget();
  expect(runtime.getViewerState()).toEqual(before);

  const through = [matrix, view, lens].reduce((p, m) => p.applyMatrix4(new Matrix4().fromArray(m)), new Vector3(...CORNER));
  const camera = viewer.camera.clone();
  camera.updateMatrixWorld(true);
  const mesh = viewer.__subMesh("body"); // still where it was delivered
  mesh.updateWorldMatrix(true, false);
  const live = new Vector3(...CORNER).sub(new Vector3(10, 0, 0)).applyMatrix4(mesh.matrixWorld).project(camera);
  expect(Math.abs(live.x) + Math.abs(live.y)).toBeGreaterThan(0.01);
  for (const axis of ["x", "y"]) expect(Math.abs(through[axis] - live[axis])).toBeLessThan(1e-4);
});

// Nothing has been drawn at this point, and drawing is what fits the planes to the model.
describe("a large part is not cut off by the depth range", () => {
  const SIZE = 500;
  const large = [
    { ...boxSoup("body", [0, 0, 0], [SIZE, SIZE, SIZE]), reads: ["h"], frame: "canonical" },
    { ...boxSoup("knob", [0, 0, 0], [2, 2, 2]), reads: ["h"], frame: "canonical" },
  ];
  const lensOf = ({ near, far, projectionMatrix }) => ({ near, far, matrix: projectionMatrix.toArray() });
  // The depths of body's corners through a target, each inside -1 to 1 if it is drawn.
  const depths = ({ matrix, view, projection }) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => {
    const corner = new Vector3(10 + (c & 1 ? SIZE : 0), c & 2 ? SIZE : 0, c & 4 ? SIZE : 0);
    return [matrix, view, projection].reduce((p, m) => p.applyMatrix4(new Matrix4().fromArray(m)), corner).z;
  });
  const check = (camera) => {
    const before = lensOf(camera);
    const target = runtime.getMorphTarget();
    for (const depth of depths(target)) expect(Math.abs(depth)).toBeLessThan(1);
    expect(lensOf(camera)).toEqual(before);
    return { before, target };
  };

  test("straight after ready", async () => {
    await build(large);
    const { before } = check(viewers[0].camera);
    expect([before.near, before.far]).toEqual([0.1, 1000]); // still what no frame has touched
  });

  test.each(["perspective", "orthographic"])("after zooming out in %s", async (projection) => {
    await build(large);
    const [viewer] = viewers;
    viewer.setCameraState({ pos: [1500, 0, 0], target: [0, 0, 0] });
    runtime.projection.set(projection);
    viewer.setCameraState({ pos: [9000, 0, 0], target: [0, 0, 0] });
    expect(runtime.projection.get()).toBe(projection);
    check(viewer.camera);
  });
});

test("the meshes are posed, and in the colors on screen", async () => {
  await build();
  let [body, knob] = runtime.getMorphTarget().meshes;
  expect(boundsOf(body.positions)).toEqual({ min: [10, 0, 0], max: [14, 4, 4] });
  expect(Object.keys(body).sort()).toEqual(["color", "indices", "metalness", "normals", "positions", "roughness"]);
  expect([body.color, knob.color]).toEqual([0x22aa44, cadAppearance(null).color]);
  runtime.setSubPartDisplay("knob", { color: 0xcc3311 });
  [body, knob] = runtime.getMorphTarget().meshes;
  expect(knob.color).toBe(0xcc3311);
});

test("each mesh has the finish the CAD view gives it", async () => {
  await build();
  const finishes = () => runtime.getMorphTarget().meshes.map(({ metalness, roughness }) => ({ metalness, roughness }));
  const finishOf = ({ metalness, roughness }) => ({ metalness, roughness });
  const plain = finishOf(cadAppearance(null)), printed = finishOf(cadAppearance({ material: "pla-print" }));
  expect(printed).not.toEqual(plain);
  expect(finishes()).toEqual([plain, plain]);
  runtime.setSubPartDisplay("knob", { material: "pla-print" });
  expect(finishes()).toEqual([plain, printed]);
});

test("a hidden sub-part is left out", async () => {
  await build();
  runtime.setSubPartDisplay("body", { hidden: true });
  const { meshes } = runtime.getMorphTarget();
  expect(meshes).toHaveLength(1);
  expect(boundsOf(meshes[0].positions).min).toEqual([0, 6, 0]);
});
