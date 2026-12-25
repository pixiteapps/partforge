// @vitest-environment happy-dom
// Pose mode's pointer loop against a fake viewer that keeps the real frame stack: a
// pivot turned -90° about X with the parts group under it, so a part point must go
// through the parts frame to land under the pointer (and a ray back through it).
import { describe, it, expect, afterEach } from "vitest";
import * as THREE from "three";
import { createPoseMode, aimAxes, CUE_HOLD_MS, CUE_FADE_MS, CUE_OPACITY } from "../src/framework/pose/pose-mode.js";
import { createAimGizmo, AIM_RING_PX } from "../src/framework/pose/aim-gizmo.js";
import { GIZMO_PALETTE, ARROW_HALF_LENGTH, ARROW_UNIT_PX } from "../src/framework/gizmo/gizmo-handles.js";
import { worldPerPx } from "../src/framework/measure/dim3-scene.js";
import { limbInfo } from "../src/framework/pose/param-solve.js";
import { aimFromAngles } from "../src/framework/domains/kinematics/goals.js";
import { dragPlaneNormal, reachMissed, REACH_MIN_MM, REACH_MIN_PX } from "../src/framework/pose/pose-geom.js";
import hand from "./fixtures/ik-hand-fixture.js";

const W = 400, H = 400;
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return a.map((v) => v / l); };

function fakeViewer() {
  const scene = new THREE.Scene();
  const pivot = new THREE.Group();
  pivot.rotation.x = -Math.PI / 2;
  scene.add(pivot);
  const partsGroup = new THREE.Group();
  partsGroup.position.set(0, 0, -80); // a per-view recentring
  pivot.add(partsGroup);
  const palm = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  partsGroup.add(palm);
  const camera = new THREE.PerspectiveCamera(45, W / H, 1, 5000);
  camera.position.set(0, 0, 400);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  scene.updateMatrixWorld(true);
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0 });
  Object.defineProperty(canvas, "clientHeight", { value: H });
  Object.defineProperty(canvas, "clientWidth", { value: W });
  document.body.append(canvas);
  const frames = [];
  return {
    camera,
    domElement: canvas,
    _subMeshes: { palm },
    partsGroup,
    projectPoint(world) {
      const v = new THREE.Vector3(...world).project(camera);
      return { x: (v.x * 0.5 + 0.5) * W, y: (0.5 - v.y * 0.5) * H, visible: true };
    },
    onFrame(cb) { frames.push(cb); return () => {}; },
    tick() { for (const f of frames) f(); },
    onThemeChange: () => () => {},
    getTheme: () => "dark",
    requestRender() {},
  };
}

function fakeScene() {
  const calls = { setLimbs: [], setHover: [], setActive: [], setPins: [], setAimGizmo: [], setGuides: [], setCue: [], setCueOpacity: [] };
  return {
    calls,
    setLimbs: (x) => calls.setLimbs.push(x),
    setHover: (limb, dot = null) => calls.setHover.push([limb, dot]),
    cleared: 0,
    setActive: (x) => calls.setActive.push(x),
    setPins: (x) => calls.setPins.push(x),
    setAimGizmo: (x) => calls.setAimGizmo.push(x),
    setGuides: (x) => calls.setGuides.push(x),
    setCue: (x) => calls.setCue.push(x),
    setCueOpacity: (x) => calls.setCueOpacity.push(x),
    setTheme() {}, tick() {}, dispose() {},
    clear() { this.cleared++; },
  };
}

const live = [];
function setup(part = hand, extra = {}) {
  const viewer = fakeViewer();
  const scene = fakeScene();
  const orbit = { enabled: true };
  const params = { ...part.defaults };
  const log = { write: [], commit: [], hold: [], restore: [] };
  let gizmo = null;
  const mode = createPoseMode(viewer, {
    part,
    orbitControls: orbit,
    getParams: () => params,
    write: (v) => { log.write.push({ ...v }); Object.assign(params, v); },
    commit: (keys) => log.commit.push(keys),
    restore: (v) => { log.restore.push(v); Object.assign(params, v); },
    staleSubParts: () => [],
    ghost() {}, unghost() {},
    hold: (on) => log.hold.push(on),
    schedule: (cb) => cb(),
    createScene: () => scene,
    createGizmo: (v) => (gizmo = createAimGizmo(v)),
    ...extra,
  });
  live.push(mode);
  const readouts = [];
  mode.onReadout?.((r) => readouts.push(r));
  const screenOf = (p) => {
    const w = new THREE.Vector3(...p).applyMatrix4(viewer.partsGroup.matrixWorld);
    return viewer.projectPoint(w.toArray());
  };
  const info = (limb) => limbInfo(part, params, part.handles[limb]);
  const tipScreen = (limb) => screenOf(info(limb).points.tip);
  const pointScreen = (limb, at) => screenOf(info(limb).points[at]);
  const fire = (type, x, y, extra = {}) => viewer.domElement.dispatchEvent(new PointerEvent(type, {
    clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: "mouse", bubbles: true, ...extra,
  }));
  return { viewer, scene, orbit, params, log, mode, readouts, fire, tipScreen, pointScreen, screenOf, info, gizmo: () => gizmo };
}

afterEach(() => { for (const m of live.splice(0)) m.detach(); document.body.innerHTML = ""; });

describe("createPoseMode", () => {
  it("dragging a fingertip yields orbit, writes per frame, and commits once on release", () => {
    const t = setup();
    t.mode.setEnabled(true);
    expect(t.scene.calls.setLimbs.at(-1).map((i) => i.name).sort()).toEqual(["a", "b"]);
    const s = t.tipScreen("a");
    expect(s.x).toBeGreaterThan(0); expect(s.x).toBeLessThan(W);
    t.fire("pointerdown", s.x + 5, s.y); // inside the generous target, off the dot
    expect(t.orbit.enabled).toBe(false);
    expect(t.log.hold).toEqual([]); // a press is not yet a drag
    for (let i = 1; i <= 6; i++) t.fire("pointermove", s.x + 5, s.y - i * 6);
    expect(t.mode.isDragging()).toBe(true);
    expect(t.log.write.length).toBeGreaterThanOrEqual(5);
    expect(t.log.hold).toEqual([true]);
    t.fire("pointerup", s.x + 5, s.y - 36);
    expect(t.orbit.enabled).toBe(true);
    expect(t.log.hold).toEqual([true, false]);
    expect(t.log.commit).toHaveLength(1);
    for (const k of t.log.commit[0]) expect(hand.handles.a.params).toContain(k);
    expect(t.scene.calls.setActive.at(-1)).toBeNull();
    // the dragged tip moved up the screen, toward the cursor
    expect(t.tipScreen("a").y).toBeLessThan(s.y - 5);
  });

  it("an angles drag reads out its params at the bottom, then how far it misses when out of reach", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 6);
    const r = t.readouts.at(-1);
    expect(r.handleId).toBe("a");
    expect(r.items.map((i) => i.key).slice(0, 3)).toEqual(hand.handles.a.params);
    expect(t.mode.getReadout()).toEqual(r);
    // far past the finger's reach: one "Out of reach" item, last, in mm to one place
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - 18 - i * 80);
    const far = t.readouts.at(-1).items;
    expect(far.map((i) => i.key)).toEqual([...hand.handles.a.params, "reach"]);
    const reach = far.at(-1);
    expect(reach).toMatchObject({ key: "reach", label: "Out of reach", unit: "mm" });
    expect(reach.text).toBe(reach.value.toFixed(1));
    const act = t.scene.calls.setActive.filter(Boolean).at(-1);
    expect(act.residual).toBe(reach.value);
    expect(act.missed).toBe(true); // the scene draws the miss line exactly when the readout says so
    // every frame: "Out of reach" shows exactly when the scene is told to draw the miss
    const actives = t.scene.calls.setActive.filter((a) => a?.target);
    const reads = t.readouts.filter(Boolean);
    expect(actives.length).toBe(reads.length);
    actives.forEach((a, i) => expect(reads[i].items.some((x) => x.key === "reach")).toBe(a.missed === true));
    t.fire("pointerup", s.x, s.y - 338);
    expect(t.readouts.at(-1)).toBeNull();
    expect(t.mode.getReadout()).toBeNull();
  });

  it("Escape mid-drag takes a limb drag's readout away too", () => {
    const t = setup();
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 6);
    expect(t.mode.getReadout()).not.toBeNull();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(t.mode.isDragging()).toBe(false);
    expect(t.mode.getReadout()).toBeNull();
  });

  // Look down finger a from `off` degrees off its base-to-tip line, from the +X side.
  function lookDownFinger(t, off) {
    const info = t.info("a");
    const m = t.viewer.partsGroup.matrixWorld;
    const tipW = new THREE.Vector3(...info.points.tip).applyMatrix4(m);
    const baseW = new THREE.Vector3(...info.points[info.joints[0].name]).applyMatrix4(m);
    const d = tipW.clone().sub(baseW).normalize();
    const side = new THREE.Vector3(1, 0, 0).projectOnPlane(d).normalize();
    const th = (off * Math.PI) / 180;
    const cam = t.viewer.camera;
    cam.position.copy(tipW).addScaledVector(d, 300 * Math.cos(th)).addScaledVector(side, 300 * Math.sin(th));
    cam.up.set(0, 0, -1);
    cam.lookAt(tipW);
    cam.updateMatrixWorld();
    const s0 = t.screenOf(info.points.tip);
    const s1 = t.screenOf(info.points.tip.map((c, i) => c + (info.points.tip[i] - info.points[info.joints[0].name][i]) * 0.1));
    const l = Math.hypot(s1.x - s0.x, s1.y - s0.y);
    return { s0, dir: { x: (s1.x - s0.x) / l, y: (s1.y - s0.y) / l }, along: unit(sub(info.points.tip, info.points[info.joints[0].name])) };
  }
  const dragAlong = (t, s0, dir, px) => {
    t.fire("pointerdown", s0.x, s0.y);
    for (let i = 1; i <= 6; i++) t.fire("pointermove", s0.x + (dir.x * px * i) / 6, s0.y + (dir.y * px * i) / 6);
    const active = t.scene.calls.setActive.filter(Boolean).at(-1);
    t.fire("pointerup", s0.x + dir.x * px, s0.y + dir.y * px);
    return active;
  };

  it("end-on: pulling a tip along the finger's screen line pulls it out along the finger", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const tip = t.info("a").points.tip;
    const { s0, dir, along } = lookDownFinger(t, 30);
    const curl0 = t.params.aCurl;
    const active = dragAlong(t, s0, dir, 30);
    expect(active.grab).toBe("tip");
    const moved = sub(active.target, tip);
    // the target runs out along the finger's own line (the camera-facing plane would take
    // it mostly across the finger: at 30° off, under half of it along)
    expect(dot(moved, along) / len(moved)).toBeGreaterThan(0.99);
    expect(t.params.aCurl).toBeLessThan(curl0);
  });

  it("seen from the side, the drag plane is the camera-facing plane, as before", () => {
    // a straight finger stands along part +Z, square to the view (part +Y)
    const t = setup({ ...hand, defaults: { ...hand.defaults, aCurl: 0 } });
    t.mode.setEnabled(true);
    const tip = t.info("a").points.tip;
    const s0 = t.tipScreen("a");
    const active = dragAlong(t, s0, { x: 0.6, y: -0.8 }, 30);
    expect(active.target[1]).toBeCloseTo(tip[1], 6);
    expect(active.target[2]).toBeGreaterThan(tip[2] + 5);
  });

  it("looking nearly straight down the finger, the drag plane faces the camera", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const tip = t.info("a").points.tip;
    const { s0, dir } = lookDownFinger(t, 10);
    const active = dragAlong(t, s0, dir, 30);
    const fwd = t.viewer.camera.getWorldDirection(new THREE.Vector3())
      .transformDirection(t.viewer.partsGroup.matrixWorld.clone().invert()).toArray();
    expect(dot(sub(active.target, tip), fwd)).toBeCloseTo(0, 6);
  });

  it("the first drag frame does not jump the grabbed point to the cursor", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x + 10, s.y);
    t.fire("pointermove", s.x + 10, s.y - 5); // just past the threshold
    const active = t.scene.calls.setActive.at(-1);
    const after = t.tipScreen("a");
    expect(Math.hypot(after.x - s.x, after.y - s.y)).toBeLessThan(7);
    expect(active.limb).toBe("a");
    expect(active.grab).toBe("tip");
    expect(active.clamped).toHaveLength(3);
  });

  it("a click on a tip pins it; no hold, write or commit", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const s = t.tipScreen("b");
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual(["b:tip"]);
    expect(t.scene.calls.setPins.at(-1)).toEqual([{ limb: "b", at: "tip" }]);
    expect(t.log.hold).toEqual([]);
    expect(t.log.write).toEqual([]);
    expect(t.orbit.enabled).toBe(true);
    t.mode.releasePins();
    expect(t.mode.pinCount()).toBe(0);
  });

  it("a pin on a handle the view hides is kept, but neither badged nor counted", () => {
    let visible = Object.keys(hand.handles);
    const t = setup(hand, { visibleHandles: () => visible });
    t.mode.setEnabled(true);
    let told = 0;
    t.mode.onPinsChange(() => told++);
    const s = t.tipScreen("b");
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.pinCount()).toBe(1);
    expect(told).toBe(1);
    visible = visible.filter((id) => id !== "b");
    t.mode.refresh();
    expect(t.mode.getPins()).toEqual(["b:tip"]);
    expect(t.mode.pinCount()).toBe(0);
    expect(t.scene.calls.setPins.at(-1)).toEqual([]);
    expect(told).toBe(2);
    visible = Object.keys(hand.handles);
    t.mode.refresh();
    expect(t.mode.pinCount()).toBe(1);
    expect(told).toBe(3);
  });

  it("a press off every handle leaves orbit alone", () => {
    const t = setup();
    t.mode.setEnabled(true);
    t.fire("pointerdown", 5, 5);
    expect(t.orbit.enabled).toBe(true);
  });

  it("Escape mid-drag reverts the drag with no commit", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const before = { ...t.params };
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 10);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(t.params).toEqual(before);
    expect(t.log.commit).toHaveLength(0);
    expect(t.log.hold).toEqual([true, false]);
    expect(t.orbit.enabled).toBe(true);
    expect(t.mode.isDragging()).toBe(false);
  });

  for (const [name, end] of [
    ["pointercancel", (t, s) => t.fire("pointercancel", s.x, s.y - 30)],
    ["lostpointercapture", (t, s) => t.fire("lostpointercapture", s.x, s.y - 30)],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
  ]) {
    it(`${name} mid-drag reverts the drag with no commit and gives orbit back`, () => {
      const t = setup();
      t.mode.setEnabled(true);
      const before = { ...t.params };
      const s = t.tipScreen("a");
      t.fire("pointerdown", s.x, s.y);
      for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 10);
      expect(t.mode.isDragging()).toBe(true);
      expect(t.orbit.enabled).toBe(false);
      end(t, s);
      expect(t.params).toEqual(before);
      expect(t.log.commit).toHaveLength(0);
      expect(t.log.hold).toEqual([true, false]);
      expect(t.orbit.enabled).toBe(true);
      expect(t.mode.isDragging()).toBe(false);
      t.fire("pointerup", s.x, s.y - 30); // a late up after the revert commits nothing
      expect(t.log.commit).toHaveLength(0);
    });
  }

  it("externalWrite mid-drag reverts and ends the press", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 10);
    t.mode.externalWrite();
    expect(t.orbit.enabled).toBe(true);
    expect(t.mode.isDragging()).toBe(false);
    t.fire("pointerup", s.x, s.y - 30);
    expect(t.log.commit).toHaveLength(0);
  });

  it("outside param edits re-read the limbs per frame only while something is drawn", () => {
    const clock = { t: 0 };
    const t = setup(hand, { now: () => clock.t, hoverNone: () => false });
    // the resting cue is drawn (it follows the handles) until it has run its course
    t.viewer.tick();
    clock.t = 1e6;
    t.viewer.tick();
    const n = t.scene.calls.setLimbs.length;
    t.viewer.tick();
    expect(t.scene.calls.setLimbs).toHaveLength(n);
    // at rest (nothing hovered, no pins): marked stale, not derived per frame
    t.params.aCurl = 0.6;
    t.viewer.tick();
    expect(t.scene.calls.setLimbs).toHaveLength(n);
    // the next hover reads them fresh
    const s = t.tipScreen("a");
    t.fire("pointermove", s.x, s.y);
    expect(t.scene.calls.setLimbs).toHaveLength(n + 1);
    // while a limb shows, a frame after an edit re-reads at once
    t.params.aCurl = 0.4;
    t.viewer.tick();
    expect(t.scene.calls.setLimbs).toHaveLength(n + 2);
  });
});

describe("always-on posing: hover, pick arbitration, suppression, touch", () => {
  const far = { x: 3, y: 3 };

  it("is live from creation: nothing hovered, every limb read", () => {
    const t = setup();
    expect(t.mode.isEnabled()).toBe(true);
    expect(t.mode.isLive()).toBe(true);
    expect(t.scene.calls.setLimbs.at(-1).map((i) => i.name).sort()).toEqual(["a", "b"]);
    expect(t.scene.calls.setHover).toEqual([]); // at rest nothing shows
  });

  it("near a limb's bones shows that limb's dots, and leaving hides them", () => {
    const t = setup();
    // halfway along finger a's first bone, 20 px off it on the side away from finger b
    const j0 = t.pointScreen("a", "mcp"), j1 = t.pointScreen("a", "pip");
    const away = Math.sign(j0.x - t.pointScreen("b", "mcp").x);
    const mid = { x: (j0.x + j1.x) / 2 + 20 * away, y: (j0.y + j1.y) / 2 };
    t.fire("pointermove", mid.x, mid.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["a", null]);
    expect(t.mode.claimsHover()).toBe(false); // near a limb, not on a dot: the model's tooltip stays
    expect(t.viewer.domElement.style.cursor).toBe("");
    t.fire("pointermove", far.x, far.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    t.fire("pointermove", mid.x, mid.y);
    t.fire("pointerleave", mid.x, mid.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
  });

  it("a hovered dot is highlighted, takes a grab cursor and claims the hover", () => {
    const t = setup();
    let changes = 0;
    t.mode.onHoverChange(() => changes++);
    const pip = t.pointScreen("a", "pip");
    t.fire("pointermove", pip.x + 3, pip.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["a", "pip"]);
    expect(t.mode.claimsHover()).toBe(true);
    expect(changes).toBe(1);
    expect(t.viewer.domElement.style.cursor).toBe("grab");
    t.fire("pointermove", far.x, far.y);
    expect(t.mode.claimsHover()).toBe(false);
    expect(changes).toBe(2);
    expect(t.viewer.domElement.style.cursor).toBe("");
  });

  it("a view switch leaves no hover, claim, cursor or grab behind", () => {
    let visible = Object.keys(hand.handles);
    const t = setup(hand, { visibleHandles: () => visible });
    let changes = 0;
    t.mode.onHoverChange(() => changes++);
    const s = t.tipScreen("a");
    t.fire("pointermove", s.x, s.y);
    expect(t.mode.claimsHover()).toBe(true);
    expect(t.viewer.domElement.style.cursor).toBe("grab");
    // the new view draws none of these limbs (a print layout): nothing survives the switch
    visible = [];
    t.mode.viewChanged();
    expect(t.mode.claimsHover()).toBe(false);
    expect(changes).toBe(2);
    expect(t.viewer.domElement.style.cursor).toBe("");
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    expect(t.scene.calls.setLimbs.at(-1)).toEqual([]);
    expect(t.scene.calls.setCue.at(-1)?.points ?? []).toEqual([]);
    expect(t.mode.handlePoints()).toEqual([]);
    // a press where the dot was is not a grab: orbit keeps it, and the click is not claimed
    t.fire("pointerdown", s.x, s.y);
    expect(t.orbit.enabled).toBe(true);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.takeClick()).toBe(false);
    expect(t.log.write).toEqual([]);
  });

  it("a view switch that keeps the handles still drops the hover the old layout had", () => {
    const t = setup();
    const s = t.tipScreen("a");
    t.fire("pointermove", s.x, s.y);
    expect(t.mode.claimsHover()).toBe(true);
    t.mode.viewChanged();
    expect(t.mode.claimsHover()).toBe(false);
    expect(t.viewer.domElement.style.cursor).toBe("");
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    // the handles are still there to hover again
    t.fire("pointermove", s.x, s.y);
    expect(t.mode.claimsHover()).toBe(true);
  });

  it("a re-read that hides the hovered handle drops its hover and claim", () => {
    let visible = Object.keys(hand.handles);
    const t = setup(hand, { visibleHandles: () => visible });
    const s = t.tipScreen("a");
    t.fire("pointermove", s.x, s.y);
    expect(t.mode.claimsHover()).toBe(true);
    visible = ["b"];
    t.mode.refresh();
    expect(t.mode.claimsHover()).toBe(false);
    expect(t.viewer.domElement.style.cursor).toBe("");
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
  });

  it("a click on a tip dot pins it and claims the click; a press elsewhere claims nothing", () => {
    const t = setup();
    const s = t.tipScreen("b");
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual(["b:tip"]);
    expect(t.mode.takeClick()).toBe(true); // the picker's guard: no pick for this click
    expect(t.mode.takeClick()).toBe(false); // spent
    t.fire("pointerdown", far.x, far.y);
    t.fire("pointerup", far.x, far.y);
    expect(t.orbit.enabled).toBe(true);
    expect(t.mode.takeClick()).toBe(false); // a plain click on the model still picks
  });

  it("a drag claims its click, so release never picks", () => {
    const t = setup();
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - i * 8);
    t.fire("pointerup", s.x, s.y - 32);
    expect(t.log.commit).toHaveLength(1);
    expect(t.mode.takeClick()).toBe(true);
    // a stale claim never outlives the next press
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    t.fire("pointerdown", far.x, far.y);
    expect(t.mode.takeClick()).toBe(false);
  });

  it("suppressed (measure, sketch or cutaway on): hidden, presses fall through; back on when lifted", () => {
    const t = setup();
    let modeChanges = 0;
    t.mode.onModeChange(() => modeChanges++);
    const s = t.tipScreen("a");
    t.fire("pointermove", s.x, s.y);
    t.mode.setSuppressed(true);
    expect(t.mode.isLive()).toBe(false);
    expect(t.mode.isEnabled()).toBe(true);
    expect(t.scene.cleared).toBe(1);
    expect(t.mode.claimsHover()).toBe(false);
    expect(t.mode.handlePoints()).toEqual([]);
    expect(modeChanges).toBe(1);
    t.fire("pointerdown", s.x, s.y);
    expect(t.orbit.enabled).toBe(true); // orbit keeps the press
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual([]);
    expect(t.mode.takeClick()).toBe(false);
    t.mode.setSuppressed(false);
    expect(t.mode.isLive()).toBe(true);
    expect(t.mode.handlePoints().length).toBe(2);
    // the host switch is independent: off stays off when suppression lifts
    t.mode.setEnabled(false);
    t.mode.setSuppressed(true);
    t.mode.setSuppressed(false);
    expect(t.mode.isLive()).toBe(false);
  });

  it("a touch press near any limb's dot drags it with no hover first; a touch far away does nothing", () => {
    const t = setup();
    const touch = { pointerType: "touch" };
    t.fire("pointerdown", far.x, far.y, touch);
    expect(t.orbit.enabled).toBe(true);
    expect(t.mode.takeClick()).toBe(false);
    const s = t.tipScreen("b");
    t.fire("pointerdown", s.x + 20, s.y, touch); // inside the 24 px touch reach, outside the mouse's 14
    expect(t.orbit.enabled).toBe(false);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x + 20, s.y - i * 8, touch);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", s.x + 20, s.y - 32, touch);
    expect(t.log.commit).toHaveLength(1);
    expect(t.orbit.enabled).toBe(true);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]); // the finger lifted: hidden again
  });

  it("a mouse press must be on a dot: 20 px off a tip is not a grab", () => {
    const t = setup();
    const s = t.tipScreen("b");
    t.fire("pointerdown", s.x + 20, s.y);
    expect(t.orbit.enabled).toBe(true);
  });
});

describe("the aim gizmo on a goal handle", () => {
  // Finger a's tip as a goal handle aimed by pitch/yaw/roll from a +X rest toward.
  const aimed = (pitch, aim = ["gPitch", "gYaw", "gRoll"]) => ({
    ...hand,
    defaults: { ...hand.defaults, gx: 0, gy: 0, gz: 0, gPitch: pitch, gYaw: 0, gRoll: 0 },
    handles: { a: { on: "a", at: "tip", drag: "goal", toward: [1, 0, 0],
      params: { position: ["gx", "gy", "gz"], aim } } },
  });
  const close = (a, b) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
  const hoverTip = (t) => { const s = t.tipScreen("a"); t.fire("pointermove", s.x, s.y); return s; };
  // A point on a ring's circle (part coordinates), `deg` round from its reference.
  function ringPoint(t, axis, deg) {
    const at = t.info("a").points.tip;
    const world = new THREE.Vector3(...at).applyMatrix4(t.viewer.partsGroup.matrixWorld);
    const r = AIM_RING_PX * worldPerPx(t.viewer.camera.position.distanceTo(world), 45, H);
    const a = new THREE.Vector3(...axis).normalize();
    const u = new THREE.Vector3(1, 0, 0).projectOnPlane(a);
    if (u.lengthSq() < 1e-6) u.set(0, 0, 1).projectOnPlane(a);
    u.normalize();
    const v = a.clone().cross(u);
    const th = (deg * Math.PI) / 180;
    const p = new THREE.Vector3(...at).addScaledVector(u, r * Math.cos(th)).addScaledVector(v, r * Math.sin(th));
    return t.screenOf(p.toArray());
  }

  for (const pitch of [-90, 90, -89]) {
    it(`turns about the parameters' axes at pitch ${pitch}, not the posed bone's`, () => {
      const t = setup(aimed(pitch));
      hoverTip(t);
      const g = t.gizmo().state;
      expect(g.visible).toBe(true);
      expect(g.axes).toHaveLength(3);
      close(g.axes[0], [0, -1, 0]);
      close(g.axes[1], [0, 0, 1]);
      close(g.at, t.info("a").points.tip);
    });
  }

  it("shows no gizmo for a goal handle without a toward", () => {
    const part = aimed(0);
    delete part.handles.a.toward;
    const t = setup(part);
    hoverTip(t);
    expect(t.gizmo().state.visible).toBe(false);
    expect(t.scene.calls.setAimGizmo.filter(Boolean)).toEqual([]);
  });

  it("shows on hover of its limb (the ball replaces the tip dot) and goes when the mouse leaves", () => {
    const t = setup(aimed(0));
    expect(t.gizmo().state.visible).toBe(false);
    hoverTip(t);
    expect(t.gizmo().state.visible).toBe(true);
    expect(t.scene.calls.setAimGizmo.at(-1)).toEqual({ limb: "a", at: "tip" });
    t.fire("pointermove", 3, 3);
    expect(t.gizmo().state.visible).toBe(false);
    expect(t.scene.calls.setAimGizmo.at(-1)).toBeNull();
  });

  it("each part has the shared hover state: lifted colour, thick geometry, a grab cursor", () => {
    const t = setup(aimed(-60));
    hoverTip(t);
    const pts = t.mode.aimGizmoPoints();
    expect(Object.keys(pts.rings)).toEqual(["pitch", "yaw", "roll"]);
    const P = GIZMO_PALETTE.dark;
    const base = { ball: P.fill, pitch: P.red, yaw: P.blue, roll: P.green };
    for (const [part, at] of [["ball", pts.center], ...Object.entries(pts.rings)]) {
      t.fire("pointermove", at.x, at.y);
      const g = t.gizmo().state;
      expect(g.hovered).toBe(part);
      expect(t.mode.aimGizmoPoints().hovered).toBe(part);
      expect(t.viewer.domElement.style.cursor).toBe("grab");
      expect(t.mode.claimsHover()).toBe(true);
      for (const [name, p] of Object.entries(g.parts)) {
        const on = name === part;
        expect(p.thick).toBe(on);
        expect(p.material.opacity).toBe(1);
        if (on) expect(p.material.color.getHex()).not.toBe(base[name]);
        else expect(p.material.color.getHex()).toBe(base[name]);
      }
    }
    // between the ball and the rings, clear of the edge-on yaw and roll rings' bands
    // (horizontal, and 30 degrees up from it): still shown, nothing hovered, no grab
    const c = pts.center;
    t.fire("pointermove", c.x, c.y - 22);
    expect(t.gizmo().state.visible).toBe(true);
    expect(t.gizmo().state.hovered).toBeNull();
    expect(t.viewer.domElement.style.cursor).toBe("");
  });

  it("has no roll ring with two aim parameters", () => {
    const t = setup(aimed(0, ["gPitch", "gYaw"]));
    hoverTip(t);
    const g = t.gizmo().state;
    expect(g.axes).toHaveLength(2);
    expect(g.parts.roll.shown).toBe(false);
    expect(g.parts.pitch.shown).toBe(true);
    expect(Object.keys(t.mode.aimGizmoPoints().rings)).toEqual(["pitch", "yaw"]);
  });

  for (const pitch of [-60, -90]) {
    it(`dragging the pitch ring at pitch ${pitch} writes gPitch with the turn's sign, one commit`, () => {
      const t = setup(aimed(pitch));
      hoverTip(t);
      const axis = t.gizmo().state.axes[0];
      // 120 degrees round: clear of where the edge-on yaw and roll rings cross it
      const p0 = ringPoint(t, axis, 120);
      t.fire("pointermove", p0.x, p0.y);
      expect(t.gizmo().state.hovered).toBe("pitch");
      t.fire("pointerdown", p0.x, p0.y);
      expect(t.orbit.enabled).toBe(false);
      for (let d = 5; d <= 20; d += 5) {
        const p = ringPoint(t, axis, 120 + d);
        t.fire("pointermove", p.x, p.y);
        expect(t.gizmo().state.hovered).toBe("pitch"); // steady while dragging
      }
      expect(t.viewer.domElement.style.cursor).toBe("grabbing");
      const p1 = ringPoint(t, axis, 140);
      t.fire("pointerup", p1.x, p1.y);
      expect(t.params.gPitch).toBeCloseTo(pitch + 20, 1);
      expect(t.params.gYaw).toBe(0);
      expect(t.log.commit).toEqual([["gPitch"]]);
      expect(t.orbit.enabled).toBe(true);
      // and back the other way: a negative turn lowers it
      hoverTip(t);
      const axis2 = t.gizmo().state.axes[0];
      const q0 = ringPoint(t, axis2, 120);
      t.fire("pointermove", q0.x, q0.y);
      t.fire("pointerdown", q0.x, q0.y);
      for (let d = 5; d <= 10; d += 5) { const q = ringPoint(t, axis2, 120 - d); t.fire("pointermove", q.x, q.y); }
      t.fire("pointerup", q0.x, q0.y);
      expect(t.params.gPitch).toBeCloseTo(pitch + 10, 1);
    });
  }

  it("an edge-on ring turns by pointer travel across it (the shared screen fallback)", () => {
    const t = setup(aimed(-60));
    hoverTip(t);
    // the yaw axis is part +Z, straight up the screen: edge-on
    const p0 = t.mode.aimGizmoPoints().rings.yaw;
    t.fire("pointermove", p0.x, p0.y);
    expect(t.gizmo().state.hovered).toBe("yaw");
    t.fire("pointerdown", p0.x, p0.y);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", p0.x + i * 10, p0.y);
    // an aim ring reads out that one aim parameter
    expect(t.readouts.at(-1).items.map((i) => i.key)).toEqual(["gYaw"]);
    t.fire("pointerup", p0.x + 40, p0.y);
    expect(t.readouts.at(-1)).toBeNull();
    expect(t.params.gYaw).toBeCloseTo(30, 6); // 0.75 degrees per px
    expect(t.log.commit).toEqual([["gYaw"]]);
  });

  it("dragging the centre ball moves the tool point in its drag plane: up the screen is up", () => {
    const t = setup(aimed(-60));
    const s = hoverTip(t);
    const tip = t.info("a").points.tip;
    expect(t.gizmo().state.hovered).toBe("ball");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 5; i++) t.fire("pointermove", s.x, s.y - i * 6);
    expect(t.gizmo().state.hovered).toBe("ball");
    expect(t.gizmo().state.visible).toBe(true);
    // the goal's position, then its aim, in the bottom readout (plus a miss, if any)
    expect(t.readouts.at(-1).items.map((i) => i.key).filter((k) => k !== "reach"))
      .toEqual(["gx", "gy", "gz", "gPitch", "gYaw", "gRoll"]);
    t.fire("pointerup", s.x, s.y - 30);
    // up the screen is part +Z (the pivot stands Z up). The plane holds the finger's line,
    // base joint to tip, which leans toward the camera (-Y), so the point rises along it
    const info = t.info("a");
    const n = dragPlaneNormal([0, 1, 0], sub(tip, info.points[info.joints[0].name]));
    const g = [t.params.gx, t.params.gy, t.params.gz];
    expect(dot(n, sub(g, tip))).toBeCloseTo(0, 6);
    expect(t.params.gz).toBeGreaterThan(tip[2] + 5);
    expect(t.params.gy).toBeLessThan(tip[1]);
    expect(t.params.gPitch).toBe(-60);
    expect(t.log.commit).toHaveLength(1);
    expect(t.log.commit[0].sort()).toEqual(["gx", "gy", "gz"]);
  });

  it("a mouse click on the ball still pins the goal point", () => {
    const t = setup(aimed(0));
    const s = hoverTip(t);
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual(["a:tip"]);
    expect(t.log.write).toEqual([]);
  });

  it("touch: a tap on the goal point shows the gizmo, so a finger can drag a ring; a tap elsewhere hides it", () => {
    const t = setup(aimed(-60));
    const touch = { pointerType: "touch" };
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x + 15, s.y, touch); // inside a finger's reach
    t.fire("pointerup", s.x + 15, s.y, touch);
    expect(t.gizmo().state.visible).toBe(true);
    expect(t.mode.getPins()).toEqual([]); // the first tap only shows it
    expect(t.log.write).toEqual([]);
    expect(t.mode.takeClick()).toBe(true);
    // a finger on the pitch ring drags it
    const axis = t.gizmo().state.axes[0];
    const p0 = ringPoint(t, axis, 120);
    t.fire("pointerdown", p0.x, p0.y, touch);
    expect(t.gizmo().state.hovered).toBe("pitch");
    for (let d = 5; d <= 20; d += 5) { const p = ringPoint(t, axis, 120 + d); t.fire("pointermove", p.x, p.y, touch); }
    t.fire("pointerup", p0.x, p0.y, touch);
    expect(t.params.gPitch).toBeCloseTo(-40, 1);
    expect(t.log.commit).toEqual([["gPitch"]]);
    expect(t.gizmo().state.visible).toBe(true); // still up after the drag
    expect(t.gizmo().state.hovered).toBeNull(); // touch has no hover
    // a tap on the ball while it is up pins, as a mouse click does
    const c = t.tipScreen("a");
    t.fire("pointerdown", c.x, c.y, touch);
    t.fire("pointerup", c.x, c.y, touch);
    expect(t.mode.getPins()).toEqual(["a:tip"]);
    expect(t.gizmo().state.visible).toBe(true);
    // a tap anywhere else puts it away, and that press is left to orbit
    t.fire("pointerdown", 3, 3, touch);
    expect(t.orbit.enabled).toBe(true);
    t.fire("pointerup", 3, 3, touch);
    expect(t.gizmo().state.visible).toBe(false);
  });

  it("is hidden from captures, follows the theme and goes with detach", () => {
    const t = setup(aimed(0));
    hoverTip(t);
    const g = t.gizmo();
    expect(g.group.parent).toBe(t.viewer.partsGroup);
    g.setTheme("light");
    expect(g.state.parts.pitch.material.color.getHex()).toBe(GIZMO_PALETTE.light.red);
    t.mode.setSuppressed(true);
    expect(g.state.visible).toBe(false);
    t.mode.setSuppressed(false);
    t.mode.detach();
    expect(g.group.parent).toBeNull();
  });
});

describe("generic handles", () => {
  // Part points sit about z = 80 so they land mid-canvas (the fake pivot recentres by -80).
  const gen = {
    parameters: [{ id: "g", title: "G", controls: [
      { key: "width", min: 10, max: 400, step: 0.1 },
      { key: "depth", min: 10, max: 200, step: 0.1 },
      { key: "slide", min: 0, max: 100, step: 1 },
      { key: "lidOpen", min: 0, max: 90, step: 1 },
    ] }],
    defaults: { width: 80, depth: 60, slide: 0, lidOpen: 0 },
    derive: () => ({}),
    parts: {},
    handles: {
      corner: { point: (p) => [p.width / 2, p.depth / 2, 80], params: ["width", "depth"], drag: "plane", normal: [0, 0, 1] },
      drawer: { point: (p) => [-60, 0, 80 + p.slide], params: ["slide"], drag: "axis", direction: [0, 0, 1] },
      lid: { point: (p) => [0, 0, 130 + p.lidOpen], params: ["lidOpen"], drag: "axis", direction: [0, 0, 1], showOn: "lid" },
    },
  };
  const at = (t, id) => t.screenOf(gen.handles[id].point({ ...gen.defaults, ...t.params }));
  const kinds = (t) => (t.scene.calls.setGuides.at(-1) ?? []).map((g) => g.kind);

  it("a point handle shows within 32 px of its point and hides at 40 px", () => {
    const t = setup(gen);
    expect(t.scene.calls.setLimbs.at(-1).map((i) => i.name).sort()).toEqual(["handle:corner", "handle:drawer", "handle:lid"]);
    const s = at(t, "corner");
    t.fire("pointermove", s.x + 30, s.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:corner", null]);
    expect(t.mode.claimsHover()).toBe(false);
    t.fire("pointermove", s.x + 40, s.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    t.fire("pointermove", s.x + 3, s.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:corner", "tip"]);
    expect(t.viewer.domElement.style.cursor).toBe("grab");
  });

  it("a showOn handle shows while the pointer is over that sub-part", () => {
    let sub = null;
    const t = setup(gen, { hoveredSubPart: () => sub });
    t.fire("pointermove", 3, 3);
    expect(t.scene.calls.setHover.at(-1) ?? [null, null]).toEqual([null, null]);
    sub = "lid";
    t.fire("pointermove", 4, 3);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:lid", null]);
    sub = null;
    t.fire("pointermove", 3, 3);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    // the hover pick lands a frame after the move: a frame re-reads it
    sub = "lid";
    t.viewer.tick();
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:lid", null]);
  });

  it("dragging an axis handle writes the solved param, one commit; the readout follows, no guides", () => {
    const t = setup(gen);
    const s = at(t, "drawer");
    t.fire("pointermove", s.x, s.y);
    expect(kinds(t)).toEqual([]); // its arrow shows the line: no guide arrow, no path
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 6; i++) t.fire("pointermove", s.x, s.y - i * 6);
    expect(t.mode.isDragging()).toBe(true);
    expect(t.log.write.length).toBeGreaterThanOrEqual(5);
    expect(t.log.write.at(-1).slide).toBeGreaterThan(10);
    const r = t.readouts.at(-1);
    expect(r.handleId).toBe("drawer");
    expect(r.text).toMatch(/^slide \d+$/);
    expect(r.items).toEqual([expect.objectContaining({ key: "slide", value: t.params.slide })]);
    expect(t.mode.getReadout()).toEqual(r);
    expect(t.scene.calls.setActive.at(-1)).toMatchObject({ limb: "handle:drawer", grab: "tip" });
    expect(t.scene.calls.setActive.at(-1).residual).toBeUndefined(); // no miss line on a generic handle
    expect(kinds(t)).toEqual([]);
    t.fire("pointerup", s.x, s.y - 36);
    expect(t.log.commit).toEqual([["slide"]]);
    expect(Number.isInteger(t.params.slide)).toBe(true);
    expect(t.readouts.at(-1)).toBeNull(); // the drag's end takes the readout away
    expect(t.mode.getReadout()).toBeNull();
    expect(at(t, "drawer").y).toBeLessThan(s.y - 20); // the dot followed the pointer up
  });

  // The drawer's arrow runs up the screen (part +Z is world +Y through the fake pivot).
  const arrowOf = (t, id) => t.mode.handlePoints().find((p) => p.handleId === id).arrow;

  it("an axis handle's arrow: handlePoints gives its head tips, ARROW_HALF_LENGTH x ARROW_UNIT_PX each way", () => {
    const t = setup(gen);
    const s = at(t, "drawer");
    const a = arrowOf(t, "drawer");
    expect(Math.hypot(a.to.x - s.x, a.to.y - s.y)).toBeCloseTo(ARROW_HALF_LENGTH * ARROW_UNIT_PX, 0);
    expect(Math.hypot(a.from.x - s.x, a.from.y - s.y)).toBeCloseTo(ARROW_HALF_LENGTH * ARROW_UNIT_PX, 0);
    expect(a.to.y).toBeLessThan(s.y - 30); // +Z: up the screen
    expect(Math.abs(a.to.x - s.x)).toBeLessThan(1e-6);
    expect(arrowOf(t, "corner")).toBeUndefined(); // a plane handle keeps its dot
  });

  it("a press on the arrow's shaft, away from its centre, grabs it: hover, grab cursor, axis drag", () => {
    const t = setup(gen);
    const s = at(t, "drawer");
    const on = { x: s.x, y: s.y - 24 }; // on the shaft, past the centre's 14 px
    t.fire("pointermove", on.x + 30, on.y); // near it: shown, not hovered
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:drawer", null]);
    t.fire("pointermove", on.x + 16, on.y); // off the arrow's side by more than its proxy
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:drawer", null]);
    t.fire("pointermove", on.x + 6, on.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:drawer", "tip"]);
    expect(t.mode.claimsHover()).toBe(true);
    expect(t.viewer.domElement.style.cursor).toBe("grab");
    t.fire("pointerdown", on.x, on.y);
    for (let i = 1; i <= 6; i++) t.fire("pointermove", on.x, on.y - i * 6);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", on.x, on.y - 36);
    expect(t.log.commit).toEqual([["slide"]]);
    // the drag is a delta from the press: the point moved as far as the pointer did
    expect(s.y - at(t, "drawer").y).toBeGreaterThan(30);
    expect(s.y - at(t, "drawer").y).toBeLessThan(42);
  });

  it("a click on the arrow toggles its pin; a touch 20 px off its shaft grabs it", () => {
    const t = setup(gen);
    const s = at(t, "drawer");
    t.fire("pointermove", s.x, s.y + 26);
    t.fire("pointerdown", s.x, s.y + 26);
    t.fire("pointerup", s.x, s.y + 26);
    expect(t.mode.getPins()).toEqual(["drawer:point"]);
    expect(t.scene.calls.setPins.at(-1)).toEqual([{ limb: "handle:drawer", at: "tip" }]);
    t.fire("pointerdown", s.x, s.y + 26);
    t.fire("pointerup", s.x, s.y + 26);
    expect(t.mode.getPins()).toEqual([]);
    t.fire("pointerleave", s.x, s.y);
    const touch = { pointerType: "touch", pointerId: 2 };
    t.fire("pointerdown", s.x + 20, s.y - 24, touch);
    expect(t.orbit.enabled).toBe(false);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x + 20, s.y - 24 - i * 8, touch);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", s.x + 20, s.y - 56, touch);
    expect(t.log.commit).toEqual([["slide"]]);
  });

  it("guides show on hover of the dot and clear on leave", () => {
    const t = setup(gen);
    const s = at(t, "corner");
    t.fire("pointermove", s.x, s.y);
    expect(kinds(t)).toEqual(["plane"]); // two params: no path
    t.fire("pointermove", 3, 3);
    expect(t.scene.calls.setGuides.at(-1)).toEqual([]);
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerleave", s.x, s.y);
    expect(t.scene.calls.setGuides.at(-1)).toEqual([]);
  });

  it("a plane drag's readout reads each param at its step", () => {
    const t = setup(gen);
    const s = at(t, "corner");
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x + i * 5, s.y);
    expect(t.readouts.at(-1).text).toMatch(/^width \d+\.\d · depth \d+\.\d$/);
    t.fire("pointerup", s.x + 20, s.y);
    expect(t.params.width).toBeGreaterThan(80);
  });

  it("a click on a generic dot pins it; the badge sits on its point; handlePoints lists it", () => {
    const t = setup(gen);
    const s = at(t, "corner");
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual(["corner:point"]);
    expect(t.scene.calls.setPins.at(-1)).toEqual([{ limb: "handle:corner", at: "tip" }]);
    expect(t.mode.pinCount()).toBe(1);
    expect(t.log.write).toEqual([]);
    const pts = t.mode.handlePoints();
    expect(pts.map((p) => p.handleId).sort()).toEqual(["corner", "drawer", "lid"]);
    const c = pts.find((p) => p.handleId === "corner");
    expect(c.at).toBe("point");
    expect(c.x).toBeCloseTo(s.x, 6);
  });

  it("handlePoints({ offscreen: true }) also lists a shown handle whose point is off screen, marked so", () => {
    const t = setup(gen);
    const project = t.viewer.projectPoint;
    t.viewer.projectPoint = (w) => ({ ...project(w), visible: false }); // everything behind the camera
    expect(t.mode.handlePoints()).toEqual([]);
    const all = t.mode.handlePoints({ offscreen: true });
    expect(all.map((p) => p.handleId).sort()).toEqual(["corner", "drawer", "lid"]);
    expect(all.every((p) => p.visible === false)).toBe(true);
  });
});

describe("generic handles: rotary and touch", () => {
  // A gear facing the camera: its axis is part +Y (the fake pivot turns part -Y toward the eye).
  const rad = (d) => (d * Math.PI) / 180;
  const gear = {
    parameters: [{ id: "g", title: "G", controls: [{ key: "driveAngle", min: 0, max: 360, step: 1, wrap: true }] }],
    defaults: { driveAngle: 0 },
    derive: (p) => ({
      train: { handleInfo: () => ({
        kind: "partforge.points",
        points: { "g.center": [0, 0, 80], "g.rim": [30 * Math.cos(rad(p.driveAngle)), 0, 80 + 30 * Math.sin(rad(p.driveAngle))] },
        axes: { g: { origin: [0, 0, 80], direction: [0, -1, 0] } },
        lines: [["g.center", "g.rim"]],
      }) },
    }),
    parts: {},
    handles: { drive: { on: "train", at: "g.rim", params: ["driveAngle"], drag: "rotary" } },
  };
  const rim = (t) => t.screenOf([30 * Math.cos(rad(t.params.driveAngle)), 0, 80 + 30 * Math.sin(rad(t.params.driveAngle))]);

  it("a rotary drag turns the wrapped param past a full turn; ring, path and lines show", () => {
    const t = setup(gear);
    const info = t.scene.calls.setLimbs.at(-1).find((i) => i.name === "handle:drive");
    expect(info.lines).toHaveLength(1);
    const c = t.screenOf([0, 0, 80]);
    const s = rim(t);
    const r = Math.hypot(s.x - c.x, s.y - c.y);
    t.fire("pointermove", s.x, s.y);
    expect(t.scene.calls.setGuides.at(-1).map((g) => g.kind)).toEqual(["rotary", "path"]);
    t.fire("pointerdown", s.x, s.y);
    // one and a quarter turns counter-clockwise on screen, in 10 degree steps
    for (let a = 10; a <= 450; a += 10) t.fire("pointermove", c.x + r * Math.cos(rad(a)), c.y - r * Math.sin(rad(a)));
    t.fire("pointerup", c.x, c.y - r);
    expect(t.params.driveAngle).toBeGreaterThan(445);
    expect(t.params.driveAngle).toBeLessThan(455);
    expect(t.log.commit).toEqual([["driveAngle"]]);
    expect(t.mode.getPins()).toEqual([]);
  });

  it("onDragEnd says what a released drag did: changed keys, or held by a pin", () => {
    // a second handle on the same drive, a quarter turn round: pin one and the other is held
    const two = { ...gear, handles: { drive: gear.handles.drive, knob: { point: (p) => [30 * Math.cos(rad(p.driveAngle + 90)), 0, 80 + 30 * Math.sin(rad(p.driveAngle + 90))], params: ["driveAngle"], drag: "rotary", axis: { origin: [0, 0, 80], direction: [0, -1, 0] } } } };
    const t = setup(two);
    const ends = [];
    t.mode.onDragEnd((e) => ends.push(e));
    const c = t.screenOf([0, 0, 80]);
    const turn = (from, by) => {
      const s = from();
      const r = Math.hypot(s.x - c.x, s.y - c.y);
      const a0 = Math.atan2(c.y - s.y, s.x - c.x) * 180 / Math.PI;
      t.fire("pointermove", s.x, s.y);
      t.fire("pointerdown", s.x, s.y);
      for (let a = 10; a <= by; a += 10) t.fire("pointermove", c.x + r * Math.cos(rad(a0 + a)), c.y - r * Math.sin(rad(a0 + a)));
      t.fire("pointerup", c.x + r * Math.cos(rad(a0 + by)), c.y - r * Math.sin(rad(a0 + by)));
    };
    turn(() => rim(t), 40);
    expect(ends).toEqual([{ handleId: "drive", generic: true, changed: ["driveAngle"], pinHeld: false, blocked: null }]);
    const knob = () => t.screenOf([30 * Math.cos(rad(t.params.driveAngle + 90)), 0, 80 + 30 * Math.sin(rad(t.params.driveAngle + 90))]);
    // pin the knob, then turn the drive: nothing moves
    const k = knob();
    t.fire("pointermove", k.x, k.y);
    t.fire("pointerdown", k.x, k.y);
    t.fire("pointerup", k.x, k.y);
    expect(t.mode.getPins()).toEqual(["knob:point"]);
    const before = t.params.driveAngle;
    turn(() => rim(t), 40);
    expect(t.params.driveAngle).toBe(before);
    expect(ends.at(-1)).toEqual({ handleId: "drive", generic: true, changed: [], pinHeld: true, blocked: null });
    // a click is no drag: nothing
    expect(ends).toHaveLength(2);
  });

  it("extraReadout's items follow the handle's own, and it gets the params at the press", () => {
    const item = { key: "line:rope", label: "rope", unit: "mm", value: 1, text: "1.00 (+0.00)" };
    const calls = [];
    const t = setup(gear, { extraReadout: (params, pressParams) => { calls.push([{ ...params }, pressParams]); return [{ ...item }]; } });
    const c = t.screenOf([0, 0, 80]);
    const s = rim(t);
    const r = Math.hypot(s.x - c.x, s.y - c.y);
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerdown", s.x, s.y);
    for (let a = 10; a <= 40; a += 10) t.fire("pointermove", c.x + r * Math.cos(rad(a)), c.y - r * Math.sin(rad(a)));
    const items = t.readouts.filter(Boolean).at(-1).items;
    expect(items.map((i) => i.key)).toEqual(["driveAngle", "line:rope"]);
    expect(items.at(-1)).toEqual(item);
    expect(calls.length).toBeGreaterThan(1);
    // the press's params, the same object every frame of the drag; the live params move
    for (const [, pp] of calls) expect(pp).toBe(calls[0][1]);
    expect(calls[0][1]).toEqual({ ...gear.defaults, driveAngle: 0 });
    expect(calls.at(-1)[0].driveAngle).toBeGreaterThan(20);
    t.fire("pointerup", c.x + r * Math.cos(rad(40)), c.y - r * Math.sin(rad(40)));
  });

  it("a click pins it as \"<handle>:<at>\"; a touch within 24 px drags it with no hover first", () => {
    const t = setup(gear);
    const s = rim(t);
    t.fire("pointermove", s.x, s.y);
    t.fire("pointerdown", s.x, s.y);
    t.fire("pointerup", s.x, s.y);
    expect(t.mode.getPins()).toEqual(["drive:g.rim"]);
    t.mode.releasePins();
    t.fire("pointerleave", s.x, s.y);
    const touch = { pointerType: "touch", pointerId: 2 };
    t.fire("pointerdown", s.x, s.y + 20, touch);
    expect(t.orbit.enabled).toBe(false);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x - i * 4, s.y + 20 - i * 8, touch);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", s.x - 16, s.y - 12, touch);
    expect(t.log.commit).toHaveLength(1);
    expect(t.params.driveAngle).not.toBe(0);
    expect(t.scene.calls.setHover.at(-1)).toEqual([null, null]);
    expect(t.scene.calls.setGuides.at(-1)).toEqual([]);
  });
});

describe("reachMissed", () => {
  it("a miss counts past REACH_MIN_MM and REACH_MIN_PX on screen, whichever is larger", () => {
    expect(reachMissed(0.3, 0.01)).toBe(false);            // a lag of a fraction of a mm
    expect(reachMissed(REACH_MIN_MM + 0.1, 0.01)).toBe(true);
    expect(reachMissed(3, 1)).toBe(false);                  // 3 mm is 3 px zoomed out
    expect(reachMissed(REACH_MIN_PX + 1, 1)).toBe(true);
    expect(reachMissed(NaN, 1)).toBe(false);
    expect(reachMissed(undefined, 1)).toBe(false);
  });

  it("a drag lagging the pointer by a little shows no miss, in the readout or the scene", () => {
    const t = setup();
    t.mode.setEnabled(true);
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 6);
    for (const a of t.scene.calls.setActive.filter((x) => x?.target)) {
      if (a.residual <= REACH_MIN_MM) expect(a.missed).toBe(false);
    }
    expect(t.readouts.at(-1).items.some((x) => x.key === "reach")).toBe(t.scene.calls.setActive.at(-1).missed === true);
  });
});

describe("readouts in the display unit", () => {
  const sized = {
    parameters: [{ id: "g", title: "G", controls: [
      { key: "slide", label: "Slide", unit: "mm", min: 0, max: 100, step: 1 },
    ] }],
    defaults: { slide: 0 },
    derive: () => ({}),
    parts: {},
    handles: { drawer: { point: (p) => [-60, 0, 80 + p.slide], params: ["slide"], drag: "axis", direction: [0, 0, 1] } },
  };

  it("a generic drag reads in inches; refreshReadout re-emits it in the unit now", () => {
    let units = "in";
    const t = setup(sized, { getUnits: () => units });
    const s = t.screenOf(sized.handles.drawer.point({ ...sized.defaults, ...t.params }));
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 6; i++) t.fire("pointermove", s.x, s.y - i * 6);
    const item = t.readouts.at(-1).items[0];
    expect(item).toMatchObject({ key: "slide", unit: "in", value: t.params.slide, converts: true });
    expect(item.text).toBe(String(Math.round((t.params.slide / 25.4) * 1000) / 1000));
    const n = t.readouts.length;
    units = "mm";
    t.mode.refreshReadout();
    expect(t.readouts.length).toBe(n + 1);
    expect(t.readouts.at(-1).items[0]).toMatchObject({ unit: "mm", text: t.params.slide.toFixed(0) });
    t.fire("pointerup", s.x, s.y - 36);
    expect(t.readouts.at(-1)).toBeNull();
    t.mode.refreshReadout(); // no drag: nothing re-emitted
    expect(t.readouts.at(-1)).toBeNull();
  });

  it("'Out of reach' reads in inches in inch mode", () => {
    const t = setup(hand, { getUnits: () => "in" });
    t.mode.setEnabled(true);
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 6);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - 18 - i * 80);
    const reach = t.readouts.at(-1).items.at(-1);
    expect(reach).toMatchObject({ key: "reach", label: "Out of reach", unit: "in", converts: true });
    expect(reach.text).toBe(String(Math.round((reach.value / 25.4) * 1000) / 1000));
  });
});

describe("a drag stopped at contact", () => {
  // A guard that lets every frame through (settle lands on the solve's answer) and reports
  // `blocked` while blocked() says so: what the collision guard hands back at contact.
  const passGuard = (blocked) => () => ({
    settle: (from, to, opts) => ({ params: opts?.blend ? opts.blend(1) : { ...to }, blocked: blocked() }),
    release() {},
  });
  const farDrag = (t) => {
    const s = t.tipScreen("a");
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 3; i++) t.fire("pointermove", s.x, s.y - i * 6);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - 18 - i * 80);
    return s;
  };

  it("reads 'Stopped at <label>' instead of 'Out of reach', with no miss line, while the guard holds it", () => {
    const t = setup(hand, { collide: passGuard(() => ({ a: "a", b: "palm" })) });
    t.mode.setEnabled(true);
    const s = farDrag(t);
    const items = t.readouts.at(-1).items;
    expect(items.map((i) => i.key)).toEqual([...hand.handles.a.params, "blocked"]);
    expect(items.at(-1)).toMatchObject({ key: "blocked", label: "Stopped at", text: "Palm" });
    for (const r of t.readouts.filter(Boolean)) expect(r.items.some((x) => x.key === "reach")).toBe(false);
    for (const a of t.scene.calls.setActive.filter((x) => x?.target)) expect(a.missed).toBe(false);
    t.fire("pointerup", s.x, s.y - 338);
    expect(t.readouts.at(-1)).toBeNull();
  });

  it("extraReadout's items sit after the handle's own and before 'Stopped at'", () => {
    const item = { key: "line:rope", label: "rope", unit: "mm", value: 1, text: "1.00 (+0.00)" };
    const t = setup(hand, { collide: passGuard(() => ({ a: "a", b: "palm" })), extraReadout: () => [{ ...item }] });
    t.mode.setEnabled(true);
    farDrag(t);
    const items = t.readouts.at(-1).items;
    expect(items.map((i) => i.key)).toEqual([...hand.handles.a.params, "line:rope", "blocked"]);
  });

  it("a guarded drag that is out of reach with nothing blocked still reads 'Out of reach'", () => {
    const t = setup(hand, { collide: passGuard(() => null) });
    t.mode.setEnabled(true);
    farDrag(t);
    const items = t.readouts.at(-1).items;
    expect(items.at(-1)).toMatchObject({ key: "reach", label: "Out of reach", unit: "mm" });
    expect(items.some((x) => x.key === "blocked")).toBe(false);
    expect(t.scene.calls.setActive.filter(Boolean).at(-1).missed).toBe(true);
  });
});

describe("handle groups", () => {
  // A vertical axis arrow (`slider`) and a point handle (`knob`) beside its shaft, about
  // 10 px right of it and 24 px above its centre; `lone` sits far off on its own.
  const groupPart = (group) => ({
    parameters: [{ id: "g", title: "G", controls: [
      { key: "a", min: 0, max: 100, step: 1 }, { key: "b", min: -50, max: 50, step: 1 }, { key: "c", min: 0, max: 100, step: 1 },
    ] }],
    defaults: { a: 0, b: 0, c: 0 },
    derive: () => ({}),
    parts: {},
    handles: {
      slider: { point: (p) => [0, 0, 80 + p.a], params: ["a"], drag: "axis", direction: [0, 0, 1], ...(group ? { group } : {}) },
      knob: { point: (p) => [8 + p.b, 0, 100], params: ["b"], drag: "point", ...(group ? { group } : {}) },
      lone: { point: (p) => [-120, 0, 80 + p.c], params: ["c"], drag: "point" },
    },
  });
  const at = (t, part, id) => t.screenOf(part.handles[id].point(t.params));

  it("ungrouped, the arrow's shaft under the pointer wins over a dot beside it (as before)", () => {
    const part = groupPart(null);
    const t = setup(part);
    const s = at(t, part, "slider"), k = at(t, part, "knob");
    t.fire("pointermove", s.x, k.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:slider", "tip"]);
  });

  it("grouped, only the handle nearest the pointer (its dot, an arrow's line) shows and can be grabbed", () => {
    const part = groupPart("controls");
    const t = setup(part);
    const s = at(t, part, "slider"), k = at(t, part, "knob");
    // on the knob's dot, beside the arrow's shaft: the knob, not the shaft
    t.fire("pointermove", k.x, k.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:knob", "tip"]);
    // on the arrow's shaft at the knob's height: the arrow's line is nearer than the dot
    t.fire("pointermove", s.x, k.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["handle:slider", "tip"]);
    // a press on the knob grabs the knob, and the drag keeps it the whole way, even across
    // the arrow
    t.fire("pointermove", k.x, k.y);
    t.fire("pointerdown", k.x, k.y);
    for (let i = 1; i <= 6; i++) t.fire("pointermove", k.x - i * 6, k.y + i * 6);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", k.x - 36, k.y + 36);
    expect(t.log.commit).toEqual([["b"]]);
    // a touch on the knob grabs the knob too, never the hidden arrow
    // (the knob back where it was, beside the shaft)
    const touch = { pointerType: "touch", pointerId: 2 };
    t.params.b = 0;
    t.viewer.tick();
    t.fire("pointerleave", 0, 0);
    t.fire("pointerdown", k.x, k.y, touch);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", k.x + i * 8, k.y, touch);
    t.fire("pointerup", k.x + 32, k.y, touch);
    expect(t.log.commit).toEqual([["b"], ["b"]]);
  });

  it("grouped limbs: a knuckle dot under the pointer wins, though another limb's tip is nearer than its own", () => {
    // both fingers straight, b spread across toward a: b's tip ends nearer a's knuckle
    // than a's own tip does, and b's bones pass within reach of that knuckle
    const part = {
      ...hand,
      defaults: { ...hand.defaults, aCurl: 0, bCurl: 0, bSpread: -20 },
      handles: { a: { ...hand.handles.a, group: "fingers" }, b: { ...hand.handles.b, group: "fingers" } },
    };
    const t = setup(part);
    t.mode.setEnabled(true);
    const d2 = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    const aTip = t.tipScreen("a"), bTip = t.tipScreen("b");
    // finger a's middle knuckle sits nearer finger b's tip than a's own: the grab-point
    // rule hid finger a there, knuckle dot and all
    const s = t.pointScreen("a", "pip");
    expect(d2(s, bTip)).toBeLessThan(d2(s, aTip));
    t.fire("pointermove", s.x, s.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["a", "pip"]);
    t.fire("pointerdown", s.x, s.y);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x - i * 5, s.y);
    expect(t.mode.isDragging()).toBe(true);
    t.fire("pointerup", s.x - 20, s.y);
    expect(t.log.commit).toHaveLength(1);
    for (const k of t.log.commit[0]) expect(hand.handles.a.params).toContain(k);
    // and on finger b's tip, b shows
    t.fire("pointermove", bTip.x, bTip.y);
    expect(t.scene.calls.setHover.at(-1)).toEqual(["b", "tip"]);
  });

  it("the resting cue shows one mark per group, its first-declared handle", () => {
    const part = groupPart("controls");
    const t = setup(part, { now: () => 1000, hoverNone: () => false });
    t.viewer.tick();
    const c = t.scene.calls.setCue.at(-1);
    expect(c.arrows).toEqual([{ point: [0, 0, 80], direction: [0, 0, 1] }]); // slider, declared first
    expect(c.points).toEqual([[-120, 0, 80]]); // lone; the knob is the group's, not cued
  });
});

describe("aimAxes", () => {
  const close = (a, b) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
  const X = [1, 0, 0];

  it("follows aimFromAngles: pitch about aim x up, yaw about +Z, roll about the aim", () => {
    const [pitch, yaw, roll] = aimAxes(X, [0, 0, 0]);
    close(pitch, [0, -1, 0]);
    close(yaw, [0, 0, 1]);
    close(roll, [1, 0, 0]);
    expect(aimAxes(X, [0, 0])).toHaveLength(2);
  });

  // The robot arm's tool aim: toward +X, pitch -90 points it straight down.
  for (const p of [-90, 90, -89]) {
    it(`keeps the pitch ring about the yawed horizontal at pitch ${p}`, () => {
      const [pitch, yaw, roll] = aimAxes(X, [p, 0, 0]);
      close(pitch, [0, -1, 0]);
      close(yaw, [0, 0, 1]);
      close(roll, aimFromAngles({ toward: X, pitch: p, yaw: 0, roll: 0 }).aim);
      const [pitch30] = aimAxes(X, [p, 30, 0]);
      close(pitch30, [Math.sin(Math.PI / 6), -Math.cos(Math.PI / 6), 0]);
    });
  }

  it("turns each angle about its ring's axis, as aimFromAngles does (including at +-90)", () => {
    const eps = 1e-4;
    for (const toward of [[1, 0, 0], [0.3, -0.5, 0.8], [0, 0, 1]]) {
      for (const [pitch, yaw, roll] of [[0, 0, 0], [-90, 20, 10], [90, -45, 30], [-89, 120, -60], [35, 170, 5]]) {
        const axes = aimAxes(toward, [pitch, yaw, roll]);
        const base = aimFromAngles({ toward, pitch, yaw, roll });
        const bumps = [
          aimFromAngles({ toward, pitch: pitch + eps, yaw, roll }),
          aimFromAngles({ toward, pitch, yaw: yaw + eps, roll }),
          aimFromAngles({ toward, pitch, yaw, roll: roll + eps }),
        ];
        const rad = (eps * Math.PI) / 180;
        bumps.forEach((b, i) => {
          // a small turn about the ring axis k moves v by (k x v) * angle
          const k = axes[i];
          for (const key of ["aim", "up"]) {
            const v = base[key];
            const kv = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
            b[key].forEach((c, j) => expect((c - v[j]) / rad).toBeCloseTo(kv[j], 3));
          }
        });
      }
    }
  });

  it("returns no axes for a bad toward", () => {
    expect(aimAxes(null, [0, 0])).toEqual([]);
    expect(aimAxes([0, 0, 0], [0, 0])).toEqual([]);
  });
});

describe("the resting cue", () => {
  // three handles (one behind a showOn; two axis handles, cued as arrows) and a clock the test moves
  const cuePart = {
    parameters: [{ id: "g", title: "G", controls: [{ key: "a", min: 0, max: 100, step: 1 }, { key: "b", min: 0, max: 100, step: 1 }] }],
    defaults: { a: 0, b: 0 },
    derive: () => ({}),
    parts: {},
    handles: {
      one: { point: (p) => [-40, 0, 80 + p.a], params: ["a"], drag: "axis", direction: [0, 0, 1] },
      two: { point: (p) => [40, 0, 80 + p.b], params: ["b"] },
      three: { point: (p) => [0, 0, 60 + p.b], params: ["b"], drag: "axis", direction: [0, 0, 1], showOn: "lid" },
    },
  };
  const clockSetup = (hoverNone = false, extra = {}) => {
    const clock = { t: 1000 };
    const t = setup(cuePart, { now: () => clock.t, hoverNone: () => hoverNone, ...extra });
    return { ...t, clock };
  };
  const lastCue = (t) => t.scene.calls.setCue.at(-1);

  it("shows every shown handle's dot dimmed when posing goes live, then fades out after 2 s", () => {
    const t = clockSetup();
    t.viewer.tick(); // the first frame live with the part on screen starts it
    const c = lastCue(t);
    expect(c.opacity).toBeCloseTo(CUE_OPACITY, 6);
    expect(t.viewer.domElement.style.cursor).toBe(""); // a cue, not a hover
    // the point handle's dot; the axis handles' arrows, along their axes
    expect(c.points).toEqual([[40, 0, 80]]);
    expect(c.arrows).toHaveLength(2);
    expect(c.arrows).toContainEqual({ point: [-40, 0, 80], direction: [0, 0, 1] });
    // the dots and arrows follow the handles (playback, a slider) while they show
    t.params.a = 10;
    t.viewer.tick();
    expect(lastCue(t).arrows).toContainEqual({ point: [-40, 0, 90], direction: [0, 0, 1] });
    const held = lastCue(t);
    t.clock.t += CUE_HOLD_MS - 10;
    t.viewer.tick();
    expect(lastCue(t)).toBe(held); // held
    t.clock.t += 10 + CUE_FADE_MS / 2;
    t.viewer.tick();
    const mid = t.scene.calls.setCueOpacity.at(-1);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(CUE_OPACITY);
    t.clock.t += CUE_FADE_MS;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
    const n = t.scene.calls.setCue.length;
    // never again in this mount: a param change, a view refresh, a suppress round trip
    t.params.a = 5;
    t.viewer.tick();
    t.mode.refresh();
    t.mode.setSuppressed(true);
    t.mode.setSuppressed(false);
    expect(t.scene.calls.setCue.slice(n).every((x) => x === null)).toBe(true);
  });

  it("waits for posing to go live with the part on screen (a cached preview, a first build)", () => {
    const t = clockSetup();
    t.mode.setSuppressed(true); // mount suppresses at once while a cached preview shows
    t.clock.t += 5000;
    t.viewer.tick();
    expect(t.scene.calls.setCue.filter(Boolean)).toEqual([]);
    const meshes = t.viewer._subMeshes;
    t.viewer._subMeshes = {}; // no build delivered yet
    t.mode.setSuppressed(false);
    t.clock.t += 5000;
    t.viewer.tick();
    expect(t.scene.calls.setCue.filter(Boolean)).toEqual([]);
    t.viewer._subMeshes = meshes;
    t.mode.refresh();
    t.viewer.tick();
    expect(lastCue(t).opacity).toBeCloseTo(CUE_OPACITY, 6);
  });

  it("waits while an opening autoplay plays, then starts its hold and fade when it ends", () => {
    let blocked = true; // mount's cueBlocked: the opening autoplay is pending or playing
    const t = clockSetup(false, { cueBlocked: () => blocked });
    t.viewer.tick();
    t.clock.t += 8000;
    t.viewer.tick();
    expect(t.scene.calls.setCue.filter(Boolean)).toEqual([]);
    blocked = false; // the autoplay finished (or the user paused it)
    t.viewer.tick();
    expect(lastCue(t).opacity).toBeCloseTo(CUE_OPACITY, 6);
    const held = lastCue(t);
    t.clock.t += CUE_HOLD_MS - 10; // the hold counts from the end, not from the first frame
    t.viewer.tick();
    expect(lastCue(t)).toBe(held);
    t.clock.t += 10 + CUE_FADE_MS + 1;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
    // once per mount: a later autoplay (a view switch's) blocking and clearing again shows nothing
    blocked = true;
    t.viewer.tick();
    blocked = false;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
  });

  it("a looping autoplay never ends: no cue", () => {
    const t = clockSetup(false, { cueBlocked: () => true });
    for (let i = 0; i < 10; i++) { t.clock.t += 5000; t.viewer.tick(); }
    expect(t.scene.calls.setCue.filter(Boolean)).toEqual([]);
  });

  it("with no autoplay (cueBlocked false) the cue starts on the first live frame as before", () => {
    const t = clockSetup(false, { cueBlocked: () => false });
    t.viewer.tick();
    expect(lastCue(t).opacity).toBeCloseTo(CUE_OPACITY, 6);
  });

  it("on a touch-only device the cue stays until the first drag, then follows the hover rules", () => {
    const t = clockSetup(true);
    t.viewer.tick();
    t.clock.t += 10000;
    t.viewer.tick();
    expect(lastCue(t).points.length + lastCue(t).arrows.length).toBe(3);
    expect(t.scene.calls.setCueOpacity.filter((o) => o < CUE_OPACITY)).toEqual([]);
    const s = t.screenOf([-40, 0, 80]);
    const touch = { pointerType: "touch", pointerId: 3 };
    t.fire("pointerdown", s.x, s.y, touch);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - i * 8, touch);
    expect(t.mode.isDragging()).toBe(true);
    expect(lastCue(t)).toBeNull();
    t.fire("pointerup", s.x, s.y - 32, touch);
    t.mode.setSuppressed(true);
    t.mode.setSuppressed(false);
    expect(lastCue(t)).toBeNull();
  });
  // OrbitControls' start / change / end, as the real controls dispatch them
  const orbitWithEvents = () => {
    const ls = { start: new Set(), change: new Set(), end: new Set() };
    return {
      enabled: true,
      addEventListener: (k, f) => ls[k].add(f),
      removeEventListener: (k, f) => ls[k].delete(f),
      emit: (k) => { for (const f of ls[k]) f({ type: k }); },
    };
  };
  const rotate = (orbit, moved = true) => { orbit.emit("start"); if (moved) orbit.emit("change"); orbit.emit("end"); };

  it("touch: a rotate hides the cue while it runs and flashes it again on lift", () => {
    const orbit = orbitWithEvents();
    const t = clockSetup(true, { orbitControls: orbit });
    t.viewer.tick();
    expect(lastCue(t)).not.toBeNull(); // the opening touch cue
    orbit.emit("start");
    expect(lastCue(t)).toBeNull(); // hidden while the finger rotates
    orbit.emit("change");
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
    orbit.emit("end");
    const c = lastCue(t);
    expect(c.opacity).toBeCloseTo(CUE_OPACITY, 6);
    expect(c.points.length + c.arrows.length).toBe(3);
    // a flash holds, then fades out like the desktop cue
    t.clock.t += CUE_HOLD_MS + CUE_FADE_MS + 1;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
    // every later rotate flashes again; rotating more hides it at once
    rotate(orbit);
    expect(lastCue(t)).not.toBeNull();
    orbit.emit("start");
    expect(lastCue(t)).toBeNull();
    orbit.emit("change");
    orbit.emit("end");
    expect(lastCue(t)).not.toBeNull();
  });

  it("touch: a tap that never moved the camera does not flash", () => {
    const orbit = orbitWithEvents();
    const t = clockSetup(true, { orbitControls: orbit });
    t.viewer.tick();
    rotate(orbit, false);
    expect(lastCue(t)).toBeNull();
  });

  it("a mouse device flashes after a rotate too, and the flash fades", () => {
    const orbit = orbitWithEvents();
    const t = clockSetup(false, { orbitControls: orbit });
    t.viewer.tick();
    t.clock.t += CUE_HOLD_MS + CUE_FADE_MS + 1;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
    rotate(orbit);
    expect(lastCue(t).opacity).toBeCloseTo(CUE_OPACITY, 6);
    rotate(orbit, false); // a click that never moved the camera hides it and flashes nothing
    expect(lastCue(t)).toBeNull();
    rotate(orbit);
    t.clock.t += CUE_HOLD_MS + CUE_FADE_MS + 1;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull();
  });

  it("touch: no flash while an animation plays, and a playing animation hides a cue", () => {
    const orbit = orbitWithEvents();
    let playing = false;
    const t = clockSetup(true, { orbitControls: orbit, animating: () => playing });
    t.viewer.tick();
    rotate(orbit);
    expect(lastCue(t)).not.toBeNull();
    playing = true;
    t.viewer.tick();
    expect(lastCue(t)).toBeNull(); // hidden the frame playback starts
    rotate(orbit);
    t.viewer.tick();
    expect(lastCue(t)).toBeNull(); // no flash over a playing animation
    playing = false;
    rotate(orbit);
    expect(lastCue(t)).not.toBeNull();
  });

  it("the opening cue waits while an animation plays", () => {
    let playing = true;
    const t = clockSetup(false, { animating: () => playing });
    t.viewer.tick();
    expect(t.scene.calls.setCue.filter(Boolean)).toEqual([]);
    playing = false;
    t.viewer.tick();
    expect(lastCue(t).opacity).toBeCloseTo(CUE_OPACITY, 6);
  });

  it("touch: a handle drag ends a flash", () => {
    const orbit = orbitWithEvents();
    const t = clockSetup(true, { orbitControls: orbit });
    t.viewer.tick();
    rotate(orbit);
    expect(lastCue(t)).not.toBeNull();
    const s = t.screenOf([-40, 0, 80]);
    const touch = { pointerType: "touch", pointerId: 3 };
    t.fire("pointerdown", s.x, s.y, touch);
    for (let i = 1; i <= 4; i++) t.fire("pointermove", s.x, s.y - i * 8, touch);
    expect(t.mode.isDragging()).toBe(true);
    expect(lastCue(t)).toBeNull();
    t.fire("pointerup", s.x, s.y - 32, touch);
  });
});
