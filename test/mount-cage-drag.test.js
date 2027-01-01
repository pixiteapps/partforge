// @vitest-environment happy-dom
// Stopping a cage drag at the last valid pose (docs/superpowers/specs/2026-11-22-cage-pose-
// drag-design.md, "Stopping at the last valid pose"), through mount: a handle frame that
// would pass the body through itself holds at the last clear pose, a slider held at such a
// pose builds at the last valid one, and a full build after a drag that warns the body
// passes through itself is not shown and is replaced by one at the last clean build's
// params. The viewer is faked (mount-pose-drag.test.js's fake); the meshes, ties and probe
// are real (handle(..., generate)), and so are the pose session, the regen loop and the
// panel. The last block drives the skin controller (skin-drag.js) directly.
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const fakeViewers = [];
const realTimeout = globalThis.setTimeout;   // the tests run on fake timers
vi.mock("../src/framework/viewer.js", () => ({
  createViewer: vi.fn(() => {
    const built = new Set();
    const payloads = new Map(); // name -> the delivered payload (setSubVertices writes into it)
    let cutawayOn = false;
    // Animation-driver surface: the transport bar subscribes to the frame loop
    // and to orbit starts. tickFrame(dt) is the test's hand on that loop.
    const frameCbs = new Set();
    const orbitCbs = new Set();
    const themeCbs = new Set();
    const projectionCbs = new Set();
    const flashAnchorCbs = new Set();
    let projection = "perspective";
    const v = {
      onFrame: (cb) => { frameCbs.add(cb); return () => frameCbs.delete(cb); },
      onCameraStart: (cb) => { orbitCbs.add(cb); return () => orbitCbs.delete(cb); },
      tweenCameraTo: vi.fn((view, { onComplete } = {}) => onComplete?.()), // settles instantly
      cancelCameraTween: vi.fn(),
      tickFrame: (dt) => { for (const cb of [...frameCbs]) cb(dt); },
      emitCameraStart: () => { for (const cb of [...orbitCbs]) cb(); }, // the user grabbed the camera
      domElement: document.createElement("div"),
      showAssembly: vi.fn(),
      hideAssembly: vi.fn(),
      setSubGeometry: vi.fn((name) => built.add(name)),
      setSubPose: vi.fn(),
      hasSubMesh: (name) => built.has(name),
      // exportPreview's read: one 1mm triangle for every sub-part delivered.
      getSubMeshPayload: vi.fn((name) => (built.has(name) ? {
        name, triangles: 1, indices: null,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      } : null)),
      subTriangles: () => 0,
      frame: vi.fn(),
      setTheme: vi.fn(),
      getCameraState: vi.fn(() => ({ pos: [0, 0, 0], target: [0, 0, 0] })),
      setCameraState: vi.fn(),
      onCameraEnd: vi.fn(),
      // The view cube subscribes to all three and reads the camera's
      // quaternion every frame through its dirty check.
      camera: { quaternion: { x: 0, y: 0, z: 0, w: 1 }, isOrthographicCamera: false, zoom: 1 },
      onThemeChange: (cb) => { themeCbs.add(cb); return () => themeCbs.delete(cb); },
      getTheme: () => "dark",
      getProjection: () => projection,
      setProjection: vi.fn((mode) => {
        projection = mode === "orthographic" ? "orthographic" : "perspective";
        for (const cb of [...projectionCbs]) cb(projection);
        return projection;
      }),
      onProjectionChange: (cb) => { projectionCbs.add(cb); return () => projectionCbs.delete(cb); },
      // Realistic mode's surface (mount wires the toggle, the environment
      // picker and the handle to it); mount-realistic.test.js runs the real one.
      getRenderMode: () => "cad",
      setRenderMode: vi.fn(async () => "cad"),
      onRenderModeChange: () => () => {},
      getEnvironment: () => "studio",
      setEnvironment: vi.fn(async (id) => id),
      setLook: vi.fn(async () => "ok"),
      onEnvironmentChange: () => () => {},
      setPrintFrames: vi.fn(),
      setSheetFrames: vi.fn(),
      setFrameSource: vi.fn(),
      invalidateFrames: vi.fn(),
      orbitBy: vi.fn(),
      _subMeshes: {},
      flashPoint: vi.fn(),
      holdFlashPoint: vi.fn(() => true),
      releaseFlashPoints: vi.fn(),
      getHeldAnchorPoint: vi.fn(() => [1, 2, 3]),
      onFlashAnchorChange: (cb) => { flashAnchorCbs.add(cb); return () => flashAnchorCbs.delete(cb); },
      // The test's hand on the viewer's anchor stream, as tickFrame is on the
      // frame loop — the real one fires from the render loop.
      emitFlashAnchor: (anchor) => { for (const cb of [...flashAnchorCbs]) cb(anchor); },
      cutawaySupported: vi.fn(() => true),
      cutawayEnabled: vi.fn(() => cutawayOn),
      setCutawayEnabled: vi.fn((on) => {
        cutawayOn = on;
        return true;
      }),
      // State carry-over across a remount. `cutawayOn` is shared with
      // cutawayEnabled above, so a restore here really does light the button
      // the way the real viewer would.
      getCutawayState: vi.fn(() => (cutawayOn
        ? { enabled: true, flipped: false, pose: { position: [1, 2, 3], quaternion: [0, 0, 0, 1] } }
        : { enabled: false, flipped: false, pose: null })),
      setCutawayState: vi.fn((state) => {
        if (!state?.enabled) return true;
        cutawayOn = true;
        return true;
      }),
      flipCutaway: vi.fn(),
      resetCutaway: vi.fn(),
      isWorldPointVisible: vi.fn(() => true),
      registerCutawayMaterial: vi.fn(() => vi.fn()),
      // Opacity overrides: an animation's fade writes them, and handing a view
      // back must clear them (see the view-switch test at the end of the file).
      setSubPartOpacity: vi.fn(),
      clearSubPartOpacities: vi.fn(),
      // The pose-drag surface. setSubGeometry keeps the delivered payload and
      // setSubVertices writes INTO its arrays, as the real viewer does (buildGeometry
      // wraps them without copying): a skin that read its base from the payload
      // would drift.
      setSubVertices: vi.fn((name, { positions, normals }) => {
        const p = payloads.get(name);
        if (!p) return false;
        p.positions.set(positions);
        p.normals.set(normals);
        return true;
      }),
      captureCanonicalViews: vi.fn(() => []),
      captureCurrent: vi.fn(() => "data:image/jpeg;base64,"),
      renderViews: vi.fn(async () => []),
      dispose: vi.fn(),
    };
    v.setSubGeometry = vi.fn((name, payload) => { built.add(name); payloads.set(name, payload); });
    fakeViewers.push(v);
    return v;
  }),
}));

vi.mock("../src/framework/selection/index.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    attachHoverLabels: vi.fn(() => ({ detach: vi.fn(), setSuppressed: vi.fn() })),
    attachPickToggle: vi.fn(() => ({ detach: vi.fn() })),
    attachPicker: vi.fn(() => ({ setActive: vi.fn(), detach: vi.fn() })),
  };
});

vi.mock("../src/framework/pick-request/index.js", async () => ({
  ...(await import("../src/framework/pick-request/endpoint.js")),
  createPickRequestClient: vi.fn(() => ({ detach: vi.fn() })),
}));

// Pose mode, stubbed, with the REAL session behind it: the test drives begin / frame / end
// as the pointer would, and the session reaches mount only through the effects mount hands
// createPoseMode (write, hold, commit, collide, ...). The solve is the test's: a frame's
// target x is the swing.
const poseStubs = vi.hoisted(() => []);
vi.mock("../src/framework/pose/pose-mode.js", async () => {
  const { createPoseSession } = await import("../src/framework/pose/pose-session.js");
  return {
    createPoseMode: vi.fn((viewer, opts) => {
      const session = createPoseSession({
        part: opts.part, getParams: opts.getParams, write: opts.write, restore: opts.restore,
        commit: opts.commit, hold: opts.hold, staleSubParts: opts.staleSubParts,
        ghost: opts.ghost, unghost: opts.unghost, collide: opts.collide,
        solve: ({ target }) => ({ values: { swing: target.point[0] }, error: 0 }),
      });
      const stub = {
        opts, session,
        delivered: vi.fn(), externalWrite: vi.fn(), refresh: vi.fn(), detach: vi.fn(),
        setPins: vi.fn(), getPins: () => [], pinCount: () => 0, releasePins: vi.fn(),
        handlePoints: () => [], isEnabled: () => true, setEnabled: vi.fn(), isLive: () => true,
        onModeChange: () => () => {}, setSuppressed: vi.fn(), claimsHover: vi.fn(() => false),
        onHoverChange: () => () => {}, takeClick: vi.fn(() => false), isDragging: vi.fn(() => false),
        viewChanged: vi.fn(),
      };
      poseStubs.push(stub);
      return stub;
    }),
  };
});
vi.mock("../src/framework/pose/pose-controls.js", () => ({
  attachPoseControls: vi.fn(() => ({ detach: () => {} })),
}));

// The check, spied: a part with no cage base must never reach it.
const spies = vi.hoisted(() => ({}));
vi.mock("../src/framework/skin/cage-deform.js", async (importOriginal) => {
  const real = await importOriginal();
  spies.validity = vi.fn(real.cagePoseValidity);
  return { ...real, cagePoseValidity: spies.validity };
});

import { mount } from "../src/framework/mount.js";
import { bootManifoldKernel, handle } from "../src/testing.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { createSkinDrag } from "../src/framework/skin/skin-drag.js";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import twoCage from "./fixtures/two-cage.js";
import crossedPart from "./fixtures/two-cage-crossed.js";
import { twoCageBytes, twoCageData } from "./fixtures/two-cage-data.js";

// A box with an arm out of +x; `swing` turns the arm's last segment about its hinge. At 60°
// it is clear; at 140° it is back through the arm, and the drag check refuses it; at 120°
// the drag check passes it but the full build warns that it passes through itself.
const armCage = (make, deg, size = 20) => {
  const c = make({ box: { size: [size, 20, 20] } });
  let a = c.extrude("+x:0,0", { by: 8 });
  a = c.extrude(a, { by: 8 });
  const hinge = c.centroid(a);
  a = c.extrude(a, { by: 25 });
  c.rotate(a, { axis: "z", deg, about: hinge });
  return c;
};
const makePart = ({ handles = false } = {}) => ({
  meta: { title: "Swing", backend: "manifold" },
  defaults: { swing: 0, size: 20 },
  ...(handles ? { handles: { arm: { point: () => [0, 0, 0], drag: "point", params: ["swing"] } } } : {}),
  views: { v: { label: "V" } },
  // `size` is an ordinary edit: it changes the cage's points but not by a pose.
  parts: { body: { label: "Body", views: ["v"], build: (k, p) => k.subdiv(armCage(k.cage, p.swing, p.size)) } },
  parameters: [{ id: "pose", title: "Pose", controls: [
    { key: "swing", label: "Swing", min: 0, max: 170, step: 1 },
    { key: "size", label: "Size", min: 16, max: 30, step: 1 },
  ] }],
});
// A box whose top face `swing` pushes down: at 15 the check passes it, at 30 it is inside
// out and has no volume (its build throws).
const pushPart = () => ({
  meta: { title: "Push", backend: "manifold" },
  defaults: { swing: 0 },
  views: { v: { label: "V" } },
  parts: { body: { label: "Body", views: ["v"], build: (k, p) => {
    const c = k.cage({ box: { size: [20, 20, 20] } });
    c.move("+z:0,0", [0, 0, -p.swing]);
    return k.subdiv(c);
  } } },
  parameters: [{ id: "pose", title: "Pose", controls: [{ key: "swing", label: "Swing", min: 0, max: 40, step: 1 }] }],
});
// No cage: a box whose height a slider sets.
const plainPart = () => ({
  meta: { title: "Plain", backend: "manifold" },
  defaults: { swing: 0 },
  handles: { arm: { point: () => [0, 0, 0], drag: "point", params: ["swing"] } },
  views: { v: { label: "V" } },
  parts: { body: { label: "Body", views: ["v"], build: (k, p) => k.box({ min: [0, 0, 0], max: [1, 1, 1 + p.swing] }) } },
  parameters: [{ id: "pose", title: "Pose", controls: [{ key: "swing", label: "Swing", min: 0, max: 170, step: 1 }] }],
});
// The same slider moves the finished box in place().
const placedPart = () => ({ ...plainPart(), parts: { body: { label: "Body", views: ["v"],
  build: (k) => k.box({ min: [0, 0, 0], max: [1, 1, 1] }), place: (s, { p }) => s.translate([p.swing, 0, 0]) } } });

// A box with two strokes; each slider changes one thing about it. `bend` moves the cage's
// points, `depth` a stroke's amount: a drag can follow those. `wide`, `along` (the path) and
// `under` (the points of the `on` cage) change where a stroke lies: a build has to.
const strokedPart = () => ({
  meta: { title: "Stroked", backend: "manifold" },
  defaults: { depth: 0.5, wide: 2, along: 0, under: 0, bend: 0 },
  handles: { fold: { point: () => [0, 0, 0], drag: "point", params: ["depth"] } },
  views: { v: { label: "V" } },
  parts: { body: { label: "Body", views: ["v"], build: (k, p) => {
    const box = (up) => {
      const c = k.cage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } });
      c.move("+z:1,1", [0, 0, up]);
      return c;
    };
    return k.subdiv(box(p.bend), { on: box(p.under), detail: [
      { kind: "fold", path: [[-10 + p.along, 0, 10], [10, 0, 10]], from: "+z", width: p.wide, depth: p.depth },
      { kind: "soft", path: [[-8, -8, 10], [8, -8, 10]], from: "+z", width: 4, height: 0.5 },
    ] });
  } } },
  parameters: [{ id: "s", title: "S", controls: [
    { key: "depth", label: "Depth", min: 0, max: 1, step: 0.1 },
    { key: "wide", label: "Width", min: 1, max: 4, step: 0.5 },
    { key: "along", label: "Along", min: 0, max: 4, step: 1 },
    { key: "under", label: "Under", min: 0, max: 4, step: 1 },
    { key: "bend", label: "Bend", min: 0, max: 4, step: 1 },
  ] }],
});

const STROKE_CHANGES = { stroked: {}, strokeDepth: { depth: 0.9 }, strokeWidth: { wide: 3 }, strokePath: { along: 3 }, strokeOn: { under: 2 }, strokeBend: { bend: 3 } };
let k;
const built = {}; // swing -> the real delivered mesh at that swing (with ties)
const gen = async (part, params) => {
  const post = vi.fn();
  await handle(k, part, { type: "generate", subparts: ["body"], view: "v", params }, post);
  const msgs = post.mock.calls.map(([m]) => m);
  const err = msgs.find((m) => m.type === "error");
  if (err) throw new Error(err.message ?? JSON.stringify(err));
  return msgs.find((m) => m.type === "meshes").meshes[0];
};
beforeAll(async () => {
  k = await bootManifoldKernel({ quality: "preview" });
  for (const swing of [0, 5, 60]) built[swing] = await gen(makePart(), { swing });
  // Bases at size 22 (an ordinary edit): the drag checks a base's mesh against its own cage.
  built.s22 = await gen(makePart(), { swing: 0, size: 22 });
  built.s22swing3 = await gen(makePart(), { swing: 3, size: 22 });
  built.two = await gen(twoCage, { ...twoCage.defaults });
  built.twoTall = await gen(twoCage, { ...twoCage.defaults, tall: 1.3 });
  for (const [key, patch] of [["crossed", {}], ["crossedTall", { tall: 1.2 }], ["mended", { poke: 0 }]]) {
    built[key] = await gen(crossedPart, { ...crossedPart.defaults, ...patch });
  }
  built[140] = await gen(makePart(), { swing: 140 });
  built.data = await gen(twoCageData(), { ...twoCageData().defaults });
  built.dataTall = await gen(twoCageData(), { ...twoCageData().defaults, tall: 1.2 });
  built.plain = await gen(plainPart(), { swing: 0 });
  built.placed = await gen(placedPart(), { swing: 0 });
  built.push = await gen(pushPart(), { swing: 0 });
  for (const [key, patch] of Object.entries(STROKE_CHANGES)) built[key] = await gen(strokedPart(), { ...strokedPart().defaults, ...patch });
}, 120_000);
// A fresh copy of a delivery: the fake viewer writes deformed poses into the payload's arrays.
const delivery = (key) => {
  const m = built[key];
  return { ...m, positions: m.positions.slice(), normals: m.normals.slice() };
};

function makeWorkers() {
  const workers = {};
  const createWorker = (name) => {
    const w = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null };
    workers[name] = w;
    return w;
  };
  return { workers, createWorker };
}

function makeElements() {
  const mk = (tag = "div") => document.createElement(tag);
  const els = {
    viewer: mk(), controls: mk(), rail: mk(),
    status: { status: mk(), busy: mk(), phase: mk() },
    tabs: mk(),
    exports: { stl: mk("button"), step: mk("button"), threeMf: mk("button") },
    chrome: { reframe: mk("button"), theme: mk("button"), cutaway: mk("button"), measure: mk("button"), annotate: mk("button"), railToggle: mk("button") },
  };
  document.body.append(els.viewer, els.controls, els.rail, els.tabs,
    els.status.status, els.status.busy, els.status.phase,
    els.exports.stl, els.exports.step, els.exports.threeMf,
    els.chrome.reframe, els.chrome.theme, els.chrome.cutaway, els.chrome.measure,
    els.chrome.annotate, els.chrome.railToggle);
  return els;
}

const generates = (w) => w.postMessage.mock.calls.filter(([m]) => m?.type === "generate");
const THROUGH = "subdiv: the body passes through itself between +x:0,0>>.s1 and +x:0,0>>>.s1";

function setup({ part = makePart(), first = delivery(0), firstWarnings, onParamsCommit = vi.fn(), ms = 2000 } = {}) {
  const els = makeElements();
  const { workers, createWorker } = makeWorkers();
  const runtime = mount(part, { createWorker, elements: els, onParamsCommit });
  const v = fakeViewers[0];
  const w = workers.manifold;
  // Slow, as the hand is: a handle drag of a cheap part would rebuild as it goes instead.
  const reply = (meshes, extra = {}) => w.onmessage({ data: { type: "meshes", meshes, ms, ...extra } });
  w.onmessage({ data: { type: "ready" } });
  reply([first], firstWarnings ? { warnings: firstWarnings } : {});
  const slider = () => els.controls.querySelector('input[type="range"]');
  const input = (value) => {
    const s = slider();
    s.value = String(value);
    s.dispatchEvent(new Event("input"));
  };
  const release = () => slider().dispatchEvent(new Event("change"));
  const pose = poseStubs[0];
  return { runtime, v, w, els, reply, input, release, slider, onParamsCommit, pose, params: () => pose?.opts.getParams() };
}

beforeEach(() => {
  poseStubs.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  fakeViewers.length = 0;
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

// The positions of every setSubVertices call since `from`, as plain arrays.
const drawsSince = (v, from) => v.setSubVertices.mock.calls.slice(from).map(([, { positions }, opts]) => ({ p: Array.from(positions), opts }));

const warned = { warnings: [{ part: "body", message: THROUGH }] };
const commits = (fn) => fn.mock.calls.map(([c]) => c);

describe("a handle drag on a cage body", () => {
  test("Review Focus 3: a move into an invalid pose draws nothing new, writes the last valid params, commits none of it; a valid move draws", () => {
    const { v, w, pose, params, reply, onParamsCommit } = setup({ part: makePart({ handles: true }) });
    const s = pose.session;
    expect(s.begin("arm")).toBe(true);
    s.frame([60, 0, 0]);
    expect(params().swing).toBe(60);
    const drawn = v.setSubVertices.mock.calls.length;
    expect(drawn).toBeGreaterThan(0);
    const at60 = drawsSince(v, drawn - 1)[0];
    expect(at60.opts).toEqual({ deformed: true });

    s.frame([140, 0, 0]);   // the arm through itself
    expect(params().swing).toBe(60);
    // Whatever was drawn since is the 60° pose again, never the 140° one.
    for (const d of drawsSince(v, drawn)) expect(d.p).toEqual(at60.p);
    expect(onParamsCommit).not.toHaveBeenCalled();

    s.frame([50, 0, 0]);    // back into valid poses: the body moves again
    expect(params().swing).toBe(50);
    const last = drawsSince(v, 0).at(-1);
    expect(last.opts).toEqual({ deformed: true });
    expect(last.p).not.toEqual(at60.p);

    const n = generates(w).length;
    s.end();
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.swing).toBe(50);
    // The commit waits for the exact build, then carries what is shown.
    expect(onParamsCommit).not.toHaveBeenCalled();
    reply([delivery(5)]);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 50 }) }]);
  });

  test("a drag released while held at the last valid pose commits that pose", () => {
    const { w, pose, reply, onParamsCommit } = setup({ part: makePart({ handles: true }) });
    const s = pose.session;
    s.begin("arm");
    s.frame([60, 0, 0]);
    s.frame([140, 0, 0]);
    s.end();
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
    reply([delivery(60)]);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 60 }) }]);
  });
});

describe("a slider drag on a cage body", () => {
  test("held at an invalid pose the body does not move; the release builds and commits the last valid pose, and the slider shows it", () => {
    const { v, w, input, release, reply, slider, onParamsCommit } = setup();
    input(60);
    const drawn = v.setSubVertices.mock.calls.length;
    expect(drawn).toBe(1);
    input(140);
    expect(v.setSubVertices.mock.calls.length).toBe(drawn); // held: nothing drawn
    const n = generates(w).length;
    release();
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
    expect(slider().value).toBe("60");
    expect(onParamsCommit).not.toHaveBeenCalled();
    reply([delivery(60)]);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 60 }) }]);
    vi.runAllTimers();
    expect(generates(w).length).toBe(n + 1);
  });

  test("the pause build at an invalid pose goes out at the last valid one", () => {
    const { w, input, slider, onParamsCommit } = setup();
    input(60);
    input(140);
    const n = generates(w).length;
    vi.advanceTimersByTime(SKIN_PAUSE);
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
    expect(slider().value).toBe("60");
    expect(onParamsCommit).not.toHaveBeenCalled();
  });

  test("an invalid first move holds the exact base: nothing is built, and the commit goes out at once", () => {
    const { w, input, release, onParamsCommit } = setup();
    const n = generates(w).length;
    input(140);
    release();
    vi.runAllTimers();
    // Back at the delivered pose: nothing is missing, so nothing is built.
    expect(generates(w).length).toBe(n);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) }]);
  });

  test("a clean exact build: exactly one commit, with the released values, when it lands", () => {
    const { w, input, release, reply, onParamsCommit } = setup();
    input(5);
    release();
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    expect(onParamsCommit).not.toHaveBeenCalled();
    reply([delivery(5)]);
    vi.runAllTimers();
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 5 }) }]);
  });

  test("N2: a mount disposed before the exact build lands sends the held commit once, from the panel's teardown", () => {
    const { runtime, w, els, input, release, onParamsCommit } = setup();
    input(5);
    release();
    const seen = [];
    onParamsCommit.mockImplementation((c) => seen.push({
      swing: c.params.swing,
      panelUp: els.controls.querySelectorAll('input[type="range"]').length > 0,
      workerUp: w.terminate.mock.calls.length === 0,
    }));
    runtime.dispose();
    expect(onParamsCommit).toHaveBeenCalledTimes(1);
    expect(commits(onParamsCommit)[0]).toEqual({ changed: ["swing"], params: expect.objectContaining({ swing: 5 }) });
    // Before the panel is torn down and before the loop and workers are.
    expect(seen).toEqual([{ swing: 5, panelUp: true, workerUp: true }]);
  });

  test("another edit before the exact build lands sends the held commit first, with its own values", () => {
    const { runtime, input, release, onParamsCommit } = setup();
    input(5);
    release();
    runtime.setParams({ size: 22 });
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 5, size: 20 }) }]);
  });
});

// The check takes 20 ms of a fake clock, over VALIDITY_BUDGET_MS: a drag's moves 1, 2, 5, 8
// are checked and the moves between are drawn unchecked. The pose a drag settles on is checked anyway.
describe("a slider drag that settles on an unchecked pose", () => {
  function clocked(ms) {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const real = spies.validity.getMockImplementation();
    spies.validity.mockImplementation((...args) => { clock += ms; return real(...args); });
  }
  afterEach(() => { performance.now.mockRestore?.(); spies.validity.mockRestore(); });
  const checks = () => spies.validity.mock.calls.length;

  test("a release on a valid one checks it once, then builds and commits it", () => {
    clocked(20);
    const { v, w, input, release, reply, slider, onParamsCommit } = setup();
    for (const x of [40, 50, 60]) input(x);
    expect(checks()).toBe(2);
    const n = generates(w).length, drawn = v.setSubVertices.mock.calls.length;
    release();
    expect(checks()).toBe(3);
    expect(v.setSubVertices.mock.calls.length).toBe(drawn);
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
    reply([delivery(60)]);
    vi.runAllTimers();
    expect(slider().value).toBe("60");
    expect(checks()).toBe(3);
    expect(generates(w).length).toBe(n + 1);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 60 }) }]);
  });

  // [what, part, base, the checked pose, the unchecked bad one]
  const BAD = [
    ["passes through itself", makePart, 0, 60, 140],
    ["has no volume", pushPart, "push", 15, 30],
  ];
  test.each(BAD)("a release on one that %s goes back to the last checked pose; the bad value is never built or committed", (_what, part, base, good, bad) => {
    clocked(20);
    const { v, w, input, release, slider, onParamsCommit, reply } = setup({ part: part(), first: delivery(base) });
    input(good - 5);
    input(good);
    const at = drawsSince(v, 0).at(-1);
    input(bad);
    expect(drawsSince(v, 0).at(-1).p).not.toEqual(at.p);   // drawn, unchecked
    const n = generates(w).length;
    release();
    expect(slider().value).toBe(String(good));
    expect(drawsSince(v, 0).at(-1)).toEqual(at);
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([good]);
    reply([delivery(base === 0 ? good : base)]);
    vi.runAllTimers();
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([good]);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: good }) }]);
  });

  test.each(BAD)("a pause on one that %s goes back to the last checked pose and builds that", (_what, part, base, good, bad) => {
    clocked(20);
    const { v, w, input, slider, onParamsCommit } = setup({ part: part(), first: delivery(base) });
    input(good - 5);
    input(good);
    const at = drawsSince(v, 0).at(-1);
    input(bad);
    const n = generates(w).length;
    vi.advanceTimersByTime(SKIN_PAUSE);
    expect(slider().value).toBe(String(good));
    expect(drawsSince(v, 0).at(-1)).toEqual(at);
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([good]);
    expect(onParamsCommit).not.toHaveBeenCalled();
  });

  test("a pause on a valid one checks it once and builds it", () => {
    clocked(20);
    const { w, input } = setup();
    for (const x of [40, 50, 60]) input(x);
    const n = generates(w).length;
    vi.advanceTimersByTime(SKIN_PAUSE);
    expect(checks()).toBe(3);
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([60]);
  });

  // A capture puts the exact bases back, so it settles the unchecked pose first.
  test.each(["release", "pause"])("a capture on a refused one, then a %s: the bad value is never built", (how) => {
    clocked(20);
    const { runtime, v, w, input, release, slider } = setup();
    input(50);
    input(60);
    input(140);
    const n = generates(w).length;
    runtime.captureViews();
    expect(v.setSubVertices.mock.calls.at(-1)[2]).toEqual({ deformed: false });   // the exact base
    if (how === "release") release();
    else vi.advanceTimersByTime(SKIN_PAUSE);
    vi.runAllTimers();
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([60]);
    expect(slider().value).toBe("60");
  });

  test("a capture on a valid one: the drag goes on, and the release builds the live value", () => {
    clocked(20);
    const { runtime, w, input, release } = setup();
    for (const x of [40, 50, 60]) input(x);
    const n = generates(w).length;
    runtime.captureViews();
    release();
    vi.runAllTimers();
    expect(generates(w).slice(n).map(([m]) => m.params.swing)).toEqual([60]);
  });

  test("a check inside the budget is not run again at the release or the pause", () => {
    clocked(3);
    const { w, input, release } = setup();
    input(50);
    input(60);
    expect(checks()).toBe(2);
    vi.advanceTimersByTime(SKIN_PAUSE);
    release();
    expect(checks()).toBe(2);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
  });
});

describe("a slider drag on a body made of two cages", () => {
  test("every move draws and posts no build; the release posts one, and its answer commits", () => {
    const { v, w, input, release, reply, onParamsCommit } = setup({ part: twoCage, first: delivery("two") });
    const n = generates(w).length, drawn = v.setSubVertices.mock.calls.length;
    const moves = [1.05, 1.1, 1.15, 1.2, 1.25, 1.3];
    for (const tall of moves) input(tall);
    expect(generates(w).length).toBe(n);
    const draws = drawsSince(v, drawn);
    expect(draws).toHaveLength(moves.length);
    expect(draws.every((d) => d.opts.deformed)).toBe(true);
    release();
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params).toMatchObject({ tall: 1.3, out: 0 });
    reply([delivery("twoTall")]);
    vi.runAllTimers();
    expect(generates(w).length).toBe(n + 1);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["tall"], params: expect.objectContaining({ tall: 1.3 }) }]);
  });

  test("a change of one cage's faces mid-drag puts the exact mesh back and posts a build", () => {
    const { v, w, els, input } = setup({ part: twoCage, first: delivery("two") });
    input(1.2);
    const n = generates(w).length, drawn = v.setSubVertices.mock.calls.length;
    const box = els.controls.querySelector('input[type="checkbox"]');
    box.checked = true;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.tall).toBe(1.2);
    expect(generates(w).at(-1)[0].params.extra).toBeTruthy();
    // Nothing deformed was drawn for the new faces.
    expect(drawsSince(v, drawn).some((d) => d.opts.deformed)).toBe(false);
  });
});

describe("a slider on a body with surface strokes", () => {
  const open = (options) => setup({ part: strokedPart(), first: delivery("stroked"), ...options });
  const sliders = (els) => Object.fromEntries(strokedPart().parameters[0].controls.map(({ key }, i) => [key, els.controls.querySelectorAll('input[type="range"]')[i]]));
  const drag = (slider, values) => {
    for (const value of values) { slider.value = String(value); slider.dispatchEvent(new Event("input")); }
  };
  // The farthest any vertex of one mesh lies from the nearest of the other (a build lists its
  // triangles in its own order), told up to 0.2 mm.
  const farFrom = (P, Q) => {
    const cells = new Map(), at = (i, j, l) => `${i},${j},${l}`, cell = (A, v) => [0, 1, 2].map((c) => Math.floor(A[v + c] / 0.2));
    for (let v = 0; v < Q.length; v += 3) { const key = at(...cell(Q, v)); if (!cells.has(key)) cells.set(key, []); cells.get(key).push(v); }
    let far = 0;
    for (let v = 0; v < P.length; v += 3) {
      const [i, j, l] = cell(P, v);
      let near = 0.2;
      for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) for (const u of cells.get(at(i + a, j + b, l + c)) ?? [])
        near = Math.min(near, Math.hypot(P[v] - Q[u], P[v + 1] - Q[u + 1], P[v + 2] - Q[u + 2]));
      far = Math.max(far, near);
    }
    return far;
  };
  const deformedSince = (v, from) => drawsSince(v, from).filter((d) => d.opts.deformed);
  // One build answers the release, and one commit goes out: nothing more however long it waits.
  const settles = ({ w, reply, onParamsCommit }, n, key, value, answer) => {
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(w).slice(n).map(([m]) => m.params[key])).toEqual([value]);
    reply([delivery(answer)]);
    vi.runAllTimers();
    expect(generates(w).length).toBe(n + 1);
    expect(commits(onParamsCommit)).toEqual([{ changed: [key], params: expect.objectContaining({ [key]: value }) }]);
  };

  test.each([
    ["a stroke's depth", "depth", [0.6, 0.7, 0.8, 0.9], "strokeDepth"],
    ["the cage's points", "bend", [1, 2, 3], "strokeBend"],
  ])("%s follows the slider with no build; the release sends one, and its answer is what was drawn", (_n, key, values, answer) => {
    const m = open(), slider = sliders(m.els)[key], n = generates(m.w).length;
    drag(slider, values);
    vi.advanceTimersByTime(DEBOUNCE / 2);
    expect(generates(m.w).length).toBe(n);
    const draws = deformedSince(m.v, 0);
    expect(draws).toHaveLength(values.length);
    expect(farFrom(draws.at(-1).p, built[answer].positions)).toBeLessThan(2e-3);
    expect(farFrom(draws.at(-1).p, built.stroked.positions)).toBeGreaterThan(0.1);
    slider.dispatchEvent(new Event("change"));
    settles(m, n, key, values.at(-1), answer);
  });

  test.each([
    ["a stroke's width", "wide", 3, "strokeWidth"],
    ["a stroke's path", "along", 3, "strokePath"],
    ["the cage in `on`", "under", 2, "strokeOn"],
  ])("%s is never drawn on the old mesh, nor taken for the same build: it is built", (_n, key, value, answer) => {
    const m = open(), slider = sliders(m.els)[key], n = generates(m.w).length;
    drag(slider, [value]);
    slider.dispatchEvent(new Event("change"));
    expect(deformedSince(m.v, 0)).toEqual([]);
    settles(m, n, key, value, answer);
    expect(m.v.setSubGeometry.mock.calls.at(-1)[1].positions).toEqual(built[answer].positions);
  });

  test("a width changed mid-drag puts the exact mesh back and builds", () => {
    const m = open(), s = sliders(m.els), n = generates(m.w).length;
    drag(s.depth, [0.8]);
    drag(s.wide, [3]);
    expect(drawsSince(m.v, 0).at(-1)).toEqual({ p: Array.from(built.stroked.positions), opts: { deformed: false } });
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(m.w).slice(n).map(([g]) => [g.params.depth, g.params.wide])).toEqual([[0.8, 3]]);
  });

  test("a handle that writes a depth draws every frame and builds once", () => {
    const m = open(), { hold, write, commit } = m.pose.opts, n = generates(m.w).length;
    hold(true);
    for (const depth of [0.6, 0.7, 0.9]) write({ depth });
    expect(generates(m.w).length).toBe(n);
    expect(deformedSince(m.v, 0)).toHaveLength(3);
    commit(["depth"]);
    hold(false);
    settles(m, n, "depth", 0.9, "strokeDepth");
  });

  test("a build that finds a crossing only its finer mesh shows is kept: strokes send no value back", () => {
    const m = open(), slider = sliders(m.els).depth, n = generates(m.w).length;
    drag(slider, [0.9]);
    slider.dispatchEvent(new Event("change"));
    vi.advanceTimersByTime(DEBOUNCE);
    m.reply([delivery("strokeDepth")], { warnings: [{ part: "body", message: `${THROUGH}; seen only in the finer mesh its strokes need` }] });
    vi.runAllTimers();
    expect(generates(m.w).length).toBe(n + 1);
    expect(commits(m.onParamsCommit)).toEqual([{ changed: ["depth"], params: expect.objectContaining({ depth: 0.9 }) }]);
  });
});

// A fold whose depth the curl sets: at 4 it is below 0, which k.subdiv refuses to build.
describe("a drag that takes a stroke to a value its reader refuses", () => {
  const curledPart = () => ({
    meta: { title: "Curled", backend: "manifold" },
    defaults: { swing: 20 },
    handles: { arm: { point: () => [0, 0, 0], drag: "point", params: ["swing"] } },
    views: { v: { label: "V" } },
    parts: { body: { label: "Body", views: ["v"], build: (k, p) => {
      const box = (up) => {
        const c = k.cage({ box: { size: [40, 30, 20], segs: [3, 2, 2] } });
        c.move("+z:1,1", [0, 0, up]);
        return c;
      };
      return k.subdiv(box(p.swing / 20), { on: box(0), detail: [
        { kind: "fold", path: [[-10, 0, 10], [10, 0, 10]], from: "+z", width: 2, depth: 0.02 * p.swing - 0.1 },
      ] });
    } } },
    parameters: [{ id: "pose", title: "Pose", controls: [{ key: "swing", label: "Curl", min: 0, max: 40, step: 1 }] }],
  });
  let base, back, refusal;
  beforeAll(async () => {
    base = await gen(curledPart(), { swing: 20 });
    back = await gen(curledPart(), { swing: 10 });
    refusal = await gen(curledPart(), { swing: 4 }).then(() => null, (e) => e.message);
  });
  const fresh = (m) => ({ ...m, positions: m.positions.slice(), normals: m.normals.slice() });
  // `asked`: the curl of each build asked for since, as it was then (a job carries the live params).
  const open = () => {
    const m = setup({ part: curledPart(), first: fresh(base) }), asked = [];
    m.w.postMessage.mockImplementation((job) => { if (job.type === "generate") asked.push(job.params.swing); });
    return { ...m, asked };
  };
  // The worker's answer to the last build asked for.
  const answers = ({ w, els }) => {
    expect(refusal).toMatch(/depth must be a number of mm, 0 or more/);
    w.onmessage({ data: { type: "error", message: refusal } });
    expect(els.status.status.textContent).toContain(refusal);
  };

  test("a slider keeps its value, the exact build says why, and a good value draws again", () => {
    const m = open(), { v, asked, input, release, slider, params, onParamsCommit } = m;
    input(10);
    input(6);
    expect(drawsSince(v, 0).at(-1).opts).toEqual({ deformed: true });
    input(4);
    // No build of this value is on screen: the last exact mesh is, not a pose of the drag.
    expect(drawsSince(v, 0).at(-1)).toEqual({ p: Array.from(base.positions), opts: { deformed: false } });
    release();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(params().swing).toBe(4);
    expect(slider().value).toBe("4");
    expect(asked).toEqual([4]);
    answers(m);
    vi.runAllTimers();
    expect(params().swing).toBe(4);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 4 }) }]);

    input(10);
    expect(drawsSince(v, 0).at(-1).opts).toEqual({ deformed: true });
    release();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(asked).toEqual([4, 10]);
    m.reply([fresh(back)]);
    vi.runAllTimers();
    expect(params().swing).toBe(10);
    expect(m.els.status.status.textContent).not.toContain(refusal);
    expect(commits(onParamsCommit).map((c) => c.params.swing)).toEqual([4, 10]);
  });

  test("a handle is not stopped, the exact build says why, and a good value draws again", () => {
    const m = open(), { v, asked, pose, params, onParamsCommit } = m, s = pose.session;
    s.begin("arm");
    s.frame([10, 0, 0]);
    s.frame([4, 0, 0]);
    expect(params().swing).toBe(4);
    s.frame([8, 0, 0]);   // back and forth in one drag
    expect(params().swing).toBe(8);
    expect(drawsSince(v, 0).at(-1).opts).toEqual({ deformed: true });
    s.frame([4, 0, 0]);
    s.end();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(asked).toEqual([4]);
    answers(m);
    vi.runAllTimers();
    expect(params().swing).toBe(4);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 4 }) }]);

    s.begin("arm");
    s.frame([10, 0, 0]);
    expect(params().swing).toBe(10);
    expect(drawsSince(v, 0).at(-1).opts).toEqual({ deformed: true });
    s.end();
    m.reply([fresh(back)]);
    vi.runAllTimers();
    expect(asked).toEqual([4, 10]);
    expect(commits(onParamsCommit).map((c) => c.params.swing)).toEqual([4, 10]);
  });
});

// The cages come from k.data and the body is labelled: the viewer's own probes need the file.
describe("a slider drag on a body whose cages come from a data file", () => {
  // Resolving hashes the bytes off this thread, so real time has to pass.
  const landed = () => new Promise((done) => realTimeout(done, 40));
  // A source the test settles, counting how often it is asked for.
  const held = () => {
    let settle;
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    return { source: vi.fn(() => promise), ...settle };
  };
  const open = (source) => setup({ part: twoCageData(source), first: delivery("data") });

  test("once the data has resolved every move draws and posts no build; the release posts one and commits it", async () => {
    const source = vi.fn(() => twoCageBytes());
    const { v, w, input, release, reply, onParamsCommit } = open(source);
    await landed();
    const n = generates(w).length, drawn = v.setSubVertices.mock.calls.length;
    for (const tall of [1.05, 1.1, 1.15, 1.2]) input(tall);
    expect(generates(w).length).toBe(n);
    const draws = drawsSince(v, drawn);
    expect(draws).toHaveLength(4);
    expect(draws.every((d) => d.opts.deformed)).toBe(true);
    release();
    expect(generates(w).slice(n).map(([m]) => m.params.tall)).toEqual([1.2]);
    reply([delivery("dataTall")]);
    vi.runAllTimers();
    expect(commits(onParamsCommit)).toEqual([{ changed: ["tall"], params: expect.objectContaining({ tall: 1.2 }) }]);
    // The new delivery is a base at once, and nothing is resolved again.
    input(1.25);
    expect(drawsSince(v, 0).at(-1).opts).toEqual({ deformed: true });
    expect(source).toHaveBeenCalledTimes(1);
  });

  test("before it resolves a move rebuilds; the delivery that landed first gets its base when it does", async () => {
    const { source, resolve } = held();
    const { v, w, input, release, reply } = open(source);
    const n = generates(w).length;
    input(1.2);
    release();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(w).slice(n).map(([m]) => m.params.tall)).toEqual([1.2]);
    reply([delivery("dataTall")]);
    expect(v.setSubVertices).not.toHaveBeenCalled();
    resolve(twoCageBytes());
    await landed();
    input(1.25);
    expect(generates(w).length).toBe(n + 1);
    expect(drawsSince(v, 0).map((d) => d.opts)).toEqual([{ deformed: true }]);
    expect(source).toHaveBeenCalledTimes(1);
  });

  test("a file that cannot be read is asked for once, and every move goes on rebuilding", async () => {
    const { source, reject } = held();
    const { v, w, input, reply } = open(source);
    reject(new Error("offline"));
    await landed();
    for (const [i, tall] of [1.2, 1.25, 1.2].entries()) {
      const n = generates(w).length;
      input(tall);
      vi.advanceTimersByTime(DEBOUNCE);
      expect(generates(w).length, `move ${i}`).toBe(n + 1);
      reply([delivery("dataTall")]);
      await landed();
    }
    expect(v.setSubVertices).not.toHaveBeenCalled();
    expect(source).toHaveBeenCalledTimes(1);
  });

  test("a mount disposed while the file is on its way takes nothing from it", async () => {
    const { source, resolve } = held();
    const { runtime, v } = open(source);
    runtime.dispose();
    resolve(twoCageBytes());
    await landed();
    expect(source).toHaveBeenCalledTimes(1);
    expect(v.setSubVertices).not.toHaveBeenCalled();
  });

  test("a file that arrives while a handle is held is taken up when it is let go", async () => {
    const { source, resolve } = held();
    const part = { ...twoCageData(source), handles: { arm: { point: () => [0, 0, 0], drag: "point", params: ["tall"] } } };
    const { v, input, reply, pose } = setup({ part, first: delivery("data") });
    pose.opts.hold(true);
    resolve(twoCageBytes());
    await landed();
    pose.opts.write({ tall: 1.2 });
    expect(v.setSubVertices).not.toHaveBeenCalled();   // this drag has no guard: no base mid-way
    pose.opts.hold(false);
    reply([delivery("dataTall")]);
    input(1.25);
    expect(drawsSince(v, 0).map((d) => d.opts)).toEqual([{ deformed: true }]);
  });

  test("a part that declares data its builds never read resolves nothing", async () => {
    const source = vi.fn(() => twoCageBytes());
    const { input } = setup({ part: { ...makePart(), data: { cages: source } } });
    input(5);
    await landed();
    expect(source).not.toHaveBeenCalled();
  });
});

// The workers are stubs, so every run of a build here is one of the viewer's own dry runs. The
// pose fast path and the skin both ask for the live build after a change: they share one.
describe("dry runs of a build per change", () => {
  const counted = (part) => {
    const { build } = part.parts.body;
    const spy = vi.fn(build);
    return { spy, part: { ...part, parts: { body: { ...part.parts.body, build: spy } } } };
  };
  const runs = (spy, f) => { spy.mockClear(); f(); return spy.mock.calls.length; };

  test("one slider input on a cage body: one, at that input's value", () => {
    const { spy, part } = counted(makePart());
    const { v, input } = setup({ part });
    for (const swing of [3, 5, 4]) {
      expect(runs(spy, () => input(swing))).toBe(1);
      expect(spy.mock.calls[0][1].swing).toBe(swing);
    }
    expect(v.setSubVertices).toHaveBeenCalledTimes(3);
  });

  test("the same on a body that reads data, once the data is here", async () => {
    const { spy, part } = counted(twoCageData());
    const { v, input } = setup({ part, first: delivery("data") });
    await new Promise((done) => realTimeout(done, 40));
    for (const tall of [1.05, 1.1, 1.15]) expect(runs(spy, () => input(tall))).toBe(1);
    expect(v.setSubVertices).toHaveBeenCalledTimes(3);
  });

  test("a slider that only places the body: none, and the body is moved with no build", () => {
    const { spy, part } = counted(placedPart());
    const { v, w, input } = setup({ part, first: delivery("placed") });
    const n = generates(w).length;
    for (const x of [3, 5]) {
      expect(runs(spy, () => input(x))).toBe(0);
      expect(v.setSubPose.mock.calls.at(-1)[1][12]).toBe(x);
    }
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(w).length).toBe(n);
  });
});

describe("a drag from a pose that already passes through itself", () => {
  // The small cage crosses itself where the drag begins; the first reply says so, or does not
  // (then the drag check alone knows).
  const from = (firstWarnings) => setup({ part: crossedPart, first: delivery("crossed"), firstWarnings });
  const slide = (els, index, value) => {
    const s = els.controls.querySelectorAll('input[type="range"]')[index];
    s.value = String(value);
    s.dispatchEvent(new Event("input"));
    return s;
  };

  test.each([["warned", warned.warnings], ["not warned", undefined]])(
    "a slider that moves the other cage is drawn, built and kept (the first build %s)", (_n, firstWarnings) => {
      const { v, w, els, reply, onParamsCommit } = from(firstWarnings);
      const n = generates(w).length;
      const s = slide(els, 0, 1.2);
      expect(drawsSince(v, 0).map((d) => d.opts)).toEqual([{ deformed: true }]);
      s.dispatchEvent(new Event("change"));
      expect(s.value).toBe("1.2");
      expect(generates(w).slice(n).map(([m]) => m.params.tall)).toEqual([1.2]);
      const geo = v.setSubGeometry.mock.calls.length;
      reply([delivery("crossedTall")], warned);
      vi.runAllTimers();
      expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);
      expect(s.value).toBe("1.2");
      expect(commits(onParamsCommit)).toEqual([{ changed: ["tall"], params: expect.objectContaining({ tall: 1.2, poke: 1 }) }]);
    });

  test("a slider that mends it is drawn and built", () => {
    const { v, w, els, reply, onParamsCommit } = from(warned.warnings);
    const s = slide(els, 1, 0);
    expect(drawsSince(v, 0).map((d) => d.opts)).toEqual([{ deformed: true }]);
    s.dispatchEvent(new Event("change"));
    expect(generates(w).at(-1)[0].params.poke).toBe(0);
    reply([delivery("mended")]);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["poke"], params: expect.objectContaining({ poke: 0 }) }]);
    // Sound now: the same slider is refused on the way back.
    slide(els, 1, 1).dispatchEvent(new Event("change"));
    expect(s.value).toBe("0");
  });

  test("a body of one cage: the same rule", () => {
    const { v, w, els, reply } = setup({ part: { ...makePart(), defaults: { swing: 140, size: 20 } }, first: delivery(140), firstWarnings: warned.warnings });
    const s = slide(els, 0, 130);
    expect(drawsSince(v, 0).map((d) => d.opts)).toEqual([{ deformed: true }]);
    s.dispatchEvent(new Event("change"));
    expect(generates(w).at(-1)[0].params.swing).toBe(130);
    reply([delivery(140)], warned);
    expect(s.value).toBe("130");
  });
});

// A preset or a typed value is one interactive change and its commit, as a slider's release is.
test("a typed value the check refuses goes back to the last good value, and that is what is committed", () => {
  const { w, els, onParamsCommit } = setup();
  const n = generates(w).length;
  const box = els.controls.querySelector('input[type="number"], input.pf-num, .pf-val input');
  expect(box, "the slider's number box").toBeTruthy();
  box.value = "140";
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.dispatchEvent(new Event("change", { bubbles: true }));
  box.dispatchEvent(new Event("blur"));
  vi.runAllTimers();
  expect(els.controls.querySelector('input[type="range"]').value).toBe("0");
  expect(generates(w).slice(n)).toEqual([]);
  expect(commits(onParamsCommit).at(-1)).toEqual({ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) });
});

test("a preset the check refuses does the same", () => {
  const part = makePart();
  part.parameters[0].controls.push({ type: "preset", id: "poses", label: "Poses", presets: { Straight: { swing: 0 }, Through: { swing: 140 } } });
  const { w, els, onParamsCommit } = setup({ part });
  const n = generates(w).length;
  const pick = els.controls.querySelector("select.preset");
  pick.value = "Through";
  pick.dispatchEvent(new Event("change", { bubbles: true }));
  vi.runAllTimers();
  expect(els.controls.querySelector('input[type="range"]').value).toBe("0");
  expect(generates(w).slice(n)).toEqual([]);
  expect(commits(onParamsCommit).at(-1).params.swing).toBe(0);
});

describe("a full build after a cage drag that passes through itself", () => {
  test("is not shown: the drag's keys go back to where it began, with exactly one commit carrying them", () => {
    const { v, w, input, release, reply, slider, onParamsCommit } = setup();
    input(5);
    release();
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const geo = v.setSubGeometry.mock.calls.length;
    const n = generates(w).length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo); // the refused mesh is never drawn
    expect(slider().value).toBe("0");
    // The base is the start pose: the exact mesh goes back, and nothing is missing.
    expect(v.setSubVertices.mock.calls.at(-1)[2]).toEqual({ deformed: false });
    vi.runAllTimers();
    expect(generates(w).length).toBe(n);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) }]);
  });

  test("a pause build refused mid-drag reverts and commits nothing; the release commits once", () => {
    const { input, release, reply, slider, onParamsCommit } = setup();
    input(5);
    vi.advanceTimersByTime(SKIN_PAUSE);
    reply([delivery(5)], warned);
    expect(slider().value).toBe("0");
    expect(onParamsCommit).not.toHaveBeenCalled();
    release();
    vi.runAllTimers();
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) }]);
  });

  test("N1: a warned sub-part delivered in a progressive batch counts as warned: a drag from it is not reverted", () => {
    const { runtime, v, w, input, release, reply, onParamsCommit } = setup();
    runtime.setParams({ size: 22 });
    vi.advanceTimersByTime(200);
    expect(generates(w).at(-1)[0].params.size).toBe(22);
    // The batch carries the mesh, the final reply carries only the job's warnings.
    w.onmessage({ data: { type: "meshes-partial", meshes: [delivery("s22")] } });
    reply([], warned);
    input(5);
    release();
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);   // shown: the drag began there
    expect(commits(onParamsCommit).at(-1)).toEqual({ changed: ["swing"], params: expect.objectContaining({ swing: 5, size: 22 }) });
  });

  test("N1: a clean final reply after a batch leaves the backstop in place", () => {
    const { runtime, v, w, input, release, reply } = setup();
    runtime.setParams({ size: 22 });
    vi.advanceTimersByTime(200);
    w.onmessage({ data: { type: "meshes-partial", meshes: [delivery("s22")] } });
    reply([]);
    input(5);
    release();
    // The drag deformed (a release with no drag would leave its build on the debounce timer).
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo);         // refused
  });

  test("TRACE: a live handle drag whose transient build rebased the cage still gets the backstop, and one commit", () => {
    const { v, w, pose, reply, onParamsCommit } = setup({ part: makePart({ handles: true }), ms: 50 });
    const s = pose.session;
    s.begin("arm");
    s.frame([5, 0, 0]);
    // A cheap part rebuilds as it goes: a transient build at 5 is out, and lands.
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    reply([delivery(5)]);
    const n = generates(w).length;
    s.end();
    expect(generates(w).length).toBe(n + 1);                     // the real build the host is owed
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo);         // refused: not shown
    expect(pose.opts.getParams().swing).toBe(0);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) }]);
  });

  test("Finding 1: a revert that dispatched nothing leaves the next drag's backstop in place", () => {
    const { v, w, input, release, reply } = setup();
    input(5);
    release();
    reply([delivery(5)], warned);   // reverted to 0, nothing built
    vi.runAllTimers();
    input(5);
    release();
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo);
    expect(v.setSubVertices.mock.calls.at(-1)[2]).toEqual({ deformed: false });
  });

  test("a drag whose pause build went stale goes back to its base's pose, with one commit", () => {
    const { v, w, input, release, reply, onParamsCommit } = setup();
    input(5);
    release();
    reply([delivery(5)]);            // clean: the base is now at 5
    vi.runAllTimers();
    input(60);
    vi.advanceTimersByTime(SKIN_PAUSE); // the pause build at 60 goes out...
    input(62);                         // ...and is outdated by a later move
    reply([delivery(60)]);             // stale: discarded; the 62 build goes out after the pause
    vi.advanceTimersByTime(SKIN_PAUSE);
    release();
    expect(generates(w).at(-1)[0].params.swing).toBe(62);
    const geo = v.setSubGeometry.mock.calls.length;
    const n = generates(w).length;
    reply([delivery(60)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo);
    // The drag began at 5 (the cage base): it goes back there. The base mesh is at 5, so
    // nothing needs building.
    expect(generates(w).length).toBe(n);
    expect(commits(onParamsCommit).slice(1)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 5 }) }]);
  });

  test("after a handle drag too: back to the hold's start, one commit", () => {
    const { v, w, pose, reply, onParamsCommit } = setup({ part: makePart({ handles: true }) });
    pose.session.begin("arm");
    pose.session.frame([5, 0, 0]);
    pose.session.end();
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo);
    expect(pose.opts.getParams().swing).toBe(0);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0 }) }]);
  });

  test("Finding 2a: an earlier ordinary edit to another param is not undone by a later drag's revert", () => {
    const { runtime, w, input, release, reply, els, onParamsCommit } = setup();
    runtime.setParams({ size: 22 });
    vi.advanceTimersByTime(200);
    expect(generates(w).at(-1)[0].params.size).toBe(22);
    reply([delivery("s22")], warned);    // an ordinary build that warns is shown
    runtime.setParams({ swing: 3 });
    vi.advanceTimersByTime(200);
    reply([delivery("s22swing3")]);      // clean, at size 22 swing 3: the cage base
    input(5);
    release();
    reply([delivery(5)], warned);
    const last = commits(onParamsCommit).at(-1);
    expect(last).toEqual({ changed: ["swing"], params: expect.objectContaining({ swing: 3, size: 22 }) });
    expect(els.controls.querySelectorAll('input[type="range"]')[1].value).toBe("22");
  });

  test("Finding 2b: a drag that starts from a pose that already passes through itself is not reverted", () => {
    const { v, input, release, reply, slider, onParamsCommit } = setup({ firstWarnings: warned.warnings });
    input(5);
    release();
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);   // shown: the drag did not cause it
    expect(slider().value).toBe("5");
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 5 }) }]);
  });

  test("a pause build whose delivery has no ties: the drag goes on as a rebuild, builds the final values and commits once", () => {
    const { v, w, input, release, reply, onParamsCommit } = setup();
    input(5);
    vi.advanceTimersByTime(SKIN_PAUSE);   // the pause build at 5 goes out
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const { ties: _ties, ...untied } = delivery(5);
    reply([untied]);                      // shown, but no cage base comes with it
    const n = generates(w).length;
    // The drag goes on, an input a frame: the moves are rebuilt as a part with no cage
    // base's are (the debounced build), never frozen.
    for (const value of [10, 20, 30, 40, 60]) { input(value); vi.advanceTimersByTime(16); }
    vi.advanceTimersByTime(DEBOUNCE);
    expect(generates(w).length).toBe(n + 1);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);
    release();
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(60)]);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);   // the final values, shown
    vi.runAllTimers();
    expect(generates(w).length).toBe(n + 1);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 60 }) }]);
  });

  test("a live handle drag whose transient build has no ties goes on rebuilding live, then builds and commits once", () => {
    const { v, w, pose, reply, onParamsCommit } = setup({ part: makePart({ handles: true }), ms: 50 });
    const s = pose.session;
    s.begin("arm");
    s.frame([5, 0, 0]);
    expect(generates(w).at(-1)[0].params.swing).toBe(5);   // a cheap part rebuilds as it goes
    const { ties: _ties, ...untied } = delivery(5);
    reply([untied]);                                       // drawn; the cage base is gone
    s.frame([60, 0, 0]);
    expect(generates(w).at(-1)[0].params.swing).toBe(60);  // the next move is rebuilt live
    reply([delivery(60)]);
    const n = generates(w).length;
    s.end();
    expect(generates(w).length).toBe(n + 1);               // the real build the host is owed
    const geo = v.setSubGeometry.mock.calls.length;
    reply([delivery(60)]);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);
    vi.runAllTimers();
    expect(generates(w).length).toBe(n + 1);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 60 }) }]);
  });

  test("an ordinary setParams build that warns is shown as before", () => {
    const { runtime, v, w, reply } = setup();
    runtime.setParams({ swing: 5 });
    vi.advanceTimersByTime(200);
    expect(generates(w).at(-1)[0].params.swing).toBe(5);
    const geo = v.setSubGeometry.mock.calls.length;
    const n = generates(w).length;
    reply([delivery(5)], warned);
    expect(v.setSubGeometry.mock.calls.length).toBe(geo + 1);
    vi.runAllTimers();
    expect(generates(w).length).toBe(n);
  });
});

// Two sub-parts: the cage body, and a post whose height `w` sets. The body never reads `w`,
// so an edit to it rebuilds the post alone and leaves the body's base where it was built.
const twoPart = () => {
  const base = makePart();
  return {
    ...base,
    defaults: { ...base.defaults, w: 4 },
    parts: { ...base.parts, post: { label: "Post", views: ["v"], build: (kk, p) => kk.box({ min: [-40, 0, 0], max: [-38, 2, p.w] }) } },
    parameters: [...base.parameters, { id: "post", title: "Post", controls: [{ key: "w", label: "W", min: 1, max: 20, step: 1 }] }],
  };
};

describe("I1: a cage drag after an edit to another sub-part's param", () => {
  let posts;
  beforeAll(async () => {
    const at = async (w) => {
      const post = vi.fn();
      await handle(k, twoPart(), { type: "generate", subparts: ["post"], view: "v", params: { ...twoPart().defaults, w } }, post);
      return post.mock.calls.map(([m]) => m).find((m) => m.type === "meshes").meshes[0];
    };
    posts = { 4: await at(4), 9: await at(9) };
  }, 120_000);
  const fresh = (m) => ({ ...m, positions: m.positions.slice(), normals: m.normals.slice() });

  function twoSetup() {
    const t = setup({ part: twoPart(), first: delivery(0) });
    t.reply([fresh(posts[4])]);
    // The post's edit: only the post rebuilds; the body's base stays the one built at w 4.
    t.runtime.setParams({ w: 9 });
    vi.advanceTimersByTime(200);
    expect(generates(t.w).at(-1)[0].subparts).toEqual(["post"]);
    t.reply([fresh(posts[9])]);
    return t;
  }

  test("(a) a release build refused for passing through itself reverts the drag's key alone; the commit keeps the edit", () => {
    const { w, input, release, reply, els, onParamsCommit } = twoSetup();
    input(5);
    release();
    expect(generates(w).at(-1)[0].params).toMatchObject({ swing: 5, w: 9 });
    const n = generates(w).length;
    reply([delivery(5)], warned);
    vi.runAllTimers();
    expect(els.controls.querySelectorAll('input[type="range"]')[2].value).toBe("9");
    // Nothing went back to w 4, so the post needs no build.
    expect(generates(w).length).toBe(n);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0, w: 9 }) }]);
  });

  test("(b) an invalid first move holds at the live params, the edit included", () => {
    const { w, input, release, els, onParamsCommit } = twoSetup();
    const n = generates(w).length;
    input(140);
    release();
    vi.runAllTimers();
    expect(els.controls.querySelectorAll('input[type="range"]')[2].value).toBe("9");
    expect(generates(w).length).toBe(n);
    expect(commits(onParamsCommit)).toEqual([{ changed: ["swing"], params: expect.objectContaining({ swing: 0, w: 9 }) }]);
  });
});

test("a part with no cage base: the check never runs, no guard, and every commit goes out as before", () => {
  const plain = delivery("plain");
  expect(plain.ties).toBeFalsy();
  const { w, input, release, reply, pose, onParamsCommit } = setup({ part: plainPart(), first: plain });
  expect(pose.opts.collide({ handle: plainPart().handles.arm, handleId: "arm", snapshot: { swing: 0 } })).toBeNull();
  // Snapshot against the old order: the release commit goes out right after its dispatch,
  // with no reply needed.
  const order = [];
  w.postMessage.mockImplementation((m) => { if (m?.type === "generate") order.push(`generate ${m.params.swing}`); });
  onParamsCommit.mockImplementation((c) => order.push(`commit ${c.params.swing}`));
  input(140);
  release();
  vi.advanceTimersByTime(200);
  expect(generates(w).at(-1)[0].params.swing).toBe(140);
  reply([{ ...plain }], warned);
  pose.session.begin("arm");
  pose.session.frame([30, 0, 0]);
  pose.session.end();
  expect(order).toEqual(["commit 140", "generate 140", "generate 30", "commit 30"]);
  expect(spies.validity).not.toHaveBeenCalled();
});

describe("the skin controller with a cage base", () => {
  const fakeViewer = () => ({ hasSubMesh: () => true, setSubVertices: vi.fn(() => true) });
  function controller({ probe = probePoses } = {}) {
    const part = makePart();
    const params = { ...part.defaults };
    let version = 0;
    const viewer = fakeViewer();
    const skin = createSkinDrag(part, viewer, { params, getView: () => "v", getParamsVersion: () => version, probe });
    skin.recordDelivered("body", delivery(0), { view: "v", params: { ...part.defaults } });
    const edit = (patch) => { Object.assign(params, patch); version++; };
    return { skin, viewer, edit, params };
  }

  test("an invalid pose is held, not drawn; lastValidParams names the last pose drawn", () => {
    const { skin, viewer, edit } = controller();
    expect(skin.hasBase("body")).toBe(true);
    // A base records no pose of its own: the drag's start is the live params where it begins.
    expect(skin.lastValidParams()).toBeNull();
    edit({ swing: 60 });
    expect(skin.deform()).toEqual(["body"]);
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    expect(skin.holdsInvalid()).toBe(false);
    expect(skin.lastValidParams()).toEqual({ swing: 60, size: 20 });
    edit({ swing: 140 });
    expect(skin.deform()).toEqual(["body"]);   // still shown by the skin, at 60°
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    expect(skin.holdsInvalid()).toBe(true);
    expect(skin.isDeformed("body") && skin.isDragging() && skin.cageDragActive()).toBe(true);
    expect(skin.lastValidParams()).toEqual({ swing: 60, size: 20 });
    edit({ swing: 50 });
    skin.deform();
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(2);
    expect(skin.holdsInvalid()).toBe(false);
    expect(skin.lastValidParams()).toEqual({ swing: 50, size: 20 });
  });

  test("two cage sub-parts over the budget are checked on the same moves, a hold in between or not", () => {
    // The first sub-part passes through itself at 140; the second turns a third as far.
    const one = makePart();
    const part = { ...one, parts: {
      first: { label: "First", views: ["v"], build: (k, p) => k.subdiv(armCage(k.cage, p.swing, p.size)) },
      second: { label: "Second", views: ["v"], build: (k, p) => k.subdiv(armCage(k.cage, p.swing / 3, p.size)) },
    } };
    let clock = 0, version = 0;
    const real = spies.validity.getMockImplementation();
    spies.validity.mockImplementation((...args) => { clock += 20; return real(...args); });
    try {
      const params = { ...part.defaults };
      const skin = createSkinDrag(part, fakeViewer(), { params, getView: () => "v", getParamsVersion: () => version, now: () => clock });
      for (const name of ["first", "second"]) skin.recordDelivered(name, { ...delivery(0), name }, { view: "v", params: { ...params } });
      // How many of the two were checked on a move to `swing`.
      const move = (swing) => {
        const before = { ...params }, n = spies.validity.mock.calls.length;
        params.swing = swing; version++;
        skin.deform({ before });
        return spies.validity.mock.calls.length - n;
      };
      const valid = [];
      const go = (swing) => { const n = move(swing); valid.push(skin.lastValidParams().swing); return n; };
      go(10);
      while (!skin.holdsInvalid()) move(140 + version);   // on to the check that refuses the first
      const checked = Array.from({ length: 21 }, (_, i) => go(60 + i));
      expect(new Set(checked)).toEqual(new Set([0, 2]));
      expect(valid.at(-1)).toBeGreaterThanOrEqual(75);
      // A refused settle goes back a few moves, not to the drag's beginning.
      move(150);
      skin.checkSettled();
      expect(skin.holdsInvalid()).toBe(true);
      expect(skin.lastValidParams().swing).toBeGreaterThanOrEqual(75);
    } finally { spies.validity.mockRestore(); }
  });

  test("a live entry the cage code threw on is held as invalid", () => {
    let fail = false;
    const probe = (part, view, p, opts) => {
      const map = probePoses(part, view, p, opts);
      if (fail) for (const name of map.keys()) map.set(name, { trusted: false, threw: true, cages: [], implicitSpecs: [] });
      return map;
    };
    const { skin, viewer, edit } = controller({ probe });
    // Before the drag is live an untrusted entry is an ordinary change: nothing is held.
    fail = true;
    edit({ swing: 19 });
    expect(skin.deform()).toEqual([]);
    expect(skin.holdsInvalid()).toBe(false);
    fail = false;
    edit({ swing: 20 });
    skin.deform();
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    fail = true;
    edit({ swing: 21 });
    skin.deform();
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    expect(skin.holdsInvalid()).toBe(true);
    expect(skin.lastValidParams()).toEqual({ swing: 20, size: 20 });
  });

  test("a build refused its data mid-drag is no invalid pose: the drag falls back to a rebuild", () => {
    let refused = false;
    const probe = (part, view, p, opts) => {
      const map = probePoses(part, view, p, opts);
      // The build reads k.data at these params only: the dry run cannot follow it, the real build can.
      if (refused) for (const name of map.keys()) map.set(name, probeSubPartPose({ build: (k) => k.data("hand") }, { view, p, d: {} }));
      return map;
    };
    const { skin, viewer, edit } = controller({ probe });
    edit({ swing: 20 });
    expect(skin.deform()).toEqual(["body"]);
    refused = true;
    edit({ swing: 21 });
    expect(skin.deform()).toEqual([]);
    expect(skin.holdsInvalid()).toBe(false);
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(2); // the exact base goes back
  });

  test("a live entry untrusted for another reason is no invalid pose: the drag falls back to a rebuild", () => {
    let untrusted = false;
    const probe = (part, view, p, opts) => {
      const map = probePoses(part, view, p, opts);
      // The build queried geometry at these params: untrusted, but nothing threw.
      if (untrusted) for (const [name, e] of map) map.set(name, { ...e, trusted: false });
      return map;
    };
    const { skin, viewer, edit } = controller({ probe });
    edit({ swing: 20 });
    expect(skin.deform()).toEqual(["body"]);
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    untrusted = true;
    edit({ swing: 21 });
    expect(skin.deform()).toEqual([]);
    expect(skin.holdsInvalid()).toBe(false);
    // The exact base goes back, and the change is the regen loop's.
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(2);
    expect(viewer.setSubVertices.mock.calls.at(-1)[2]).toEqual({ deformed: false });
    expect(skin.isDragging() || skin.cageDragActive()).toBe(false);
    // A handle frame there is not refused either.
    const g = skin.validityGuard(null);
    expect(g.isClear({ swing: 22, size: 20 })).toBe(true);
    expect(g.settle({ swing: 21, size: 20 }, { swing: 22, size: 20 }).params).toEqual({ swing: 22, size: 20 });
  });

  test("validityGuard: the inner guard itself with no cage base, else a guard that stops at the last clear pose", () => {
    const { skin } = controller();
    const inner = { settle: vi.fn((from, to) => ({ params: { ...to }, blocked: null })), isClear: vi.fn(() => true), release: vi.fn() };
    const g = skin.validityGuard(inner);
    expect(g).not.toBe(inner);
    expect(g.settle({ swing: 0 }, { swing: 60 }).params).toEqual({ swing: 60 });
    expect(g.settle({ swing: 60 }, { swing: 140 })).toEqual({ params: { swing: 60 }, blocked: null });
    expect(g.isClear({ swing: 60 })).toBe(true);
    expect(g.isClear({ swing: 140 })).toBe(false);
    g.release();
    expect(inner.release).toHaveBeenCalled();
    expect(skin.validityGuard(null)).not.toBeNull();
    skin.forget("body");
    expect(skin.validityGuard(inner)).toBe(inner);
    expect(skin.validityGuard(null)).toBeNull();
  });
});

const SKIN_PAUSE = 150;
const DEBOUNCE = 180;

describe("exportPreview with a cage body (encoder version 7)", () => {
  // The fake viewer's export read, made to return what was delivered, as the real one does
  // (getSubMeshPayload: the drawn geometry, posed, plus that pose).
  const exportsDelivered = (v) => v.getSubMeshPayload.mockImplementation((name) => {
    const p = v.setSubGeometry.mock.calls.filter(([n]) => n === name).at(-1)?.[1];
    return p ? { name, positions: p.positions.slice(), normals: p.normals.slice(), edges: p.edges ?? new Float32Array(0), indices: null, triangles: p.positions.length / 9, pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } : null;
  });

  test("the delivered ties ride in the file, with the cage's key and level", async () => {
    const { runtime, v } = setup();
    exportsDelivered(v);
    vi.useRealTimers();
    const [mesh] = (await decodePreviewGlb(await runtime.exportPreview())).meshes;
    expect(mesh.ties).toBeTruthy();
    expect(mesh.ties.key).toBe(built[0].ties.key);
    expect(mesh.ties.level).toBe(built[0].ties.level);
    expect(mesh.ties.tri.length).toBe(mesh.positions.length / 3);
    runtime.dispose();
  });

  test("ties of several cages (no top-level key) are left out of the file", async () => {
    const { key, level, tri, w } = built[0].ties;
    const several = { cages: [{ key, level }, { key, level }], cage: new Uint8Array(tri.length), tri, w };
    const { runtime, v } = setup({ first: { ...delivery(0), ties: several } });
    exportsDelivered(v);
    vi.useRealTimers();
    const [mesh] = (await decodePreviewGlb(await runtime.exportPreview())).meshes;
    expect(mesh).not.toHaveProperty("ties");
    runtime.dispose();
  });

  test("a part with no cage: no ties in the file", async () => {
    const { runtime, v } = setup({ part: plainPart(), first: delivery("plain") });
    exportsDelivered(v);
    vi.useRealTimers();
    const [mesh] = (await decodePreviewGlb(await runtime.exportPreview())).meshes;
    expect(mesh).not.toHaveProperty("ties");
    runtime.dispose();
  });
});
