// The pose-drag controller (docs/superpowers/specs/2026-10-31-implicit-pose-drag-design.md §3-4):
// which delivered meshes become a skin base, when a slider change may deform one, and that a
// deformation always starts from the base.
import { beforeAll, describe, expect, test, vi } from "vitest";
import { createSkinDrag, VALIDITY_BUDGET_MS, MAX_VALIDITY_SKIP } from "../src/framework/skin/skin-drag.js";
import { frameMotions, skinVertices } from "../src/framework/skin/deform.js";
import { implicitCallId } from "../src/framework/geometry/implicit/call-id.js";
import { TWO_BONE } from "./fixtures/skin-fixtures.js";
import { probeSubPartPose } from "../src/framework/pose-probe-core.js";
import { probePoses } from "../src/framework/pose-probe.js";
import { bootManifoldKernel } from "../src/testing.js";
import twoCage from "./fixtures/two-cage.js";
import crossedPart from "./fixtures/two-cage-crossed.js";
import { twoCageData } from "./fixtures/two-cage-data.js";
import { resolveData } from "../src/framework/data.js";

const id = implicitCallId(TWO_BONE(0), []);
const frames = [null, `${id}:root`, `${id}:child`];

// Two triangles: corners 0-2 on root, 3-5 on child.
const delivery = (over = {}) => ({
  name: "body",
  frame: "canonical",
  positions: Float32Array.of(0, 1, 0, 1, 2, 0, 0, 3, 1, 0, 25, 0, 1, 26, 0, 0, 27, 1),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 1),
  bindings: {
    frameA: Uint16Array.of(1, 1, 1, 2, 2, 2),
    frameB: Uint16Array.of(0, 0, 0, 1, 1, 1),
    weight: Float32Array.of(1, 1, 1, 0.75, 0.5, 1),
    frames,
  },
  ...over,
});

// The fake probe: { skinnable, implicitSpecs, shapeHash } from the params alone. `r` is a
// non-frame change (a different spec), `box` a non-implicit operand (shapeHash only).
const probeEntry = (p) => {
  const spec = TWO_BONE(p.bend);
  if (p.r != null) spec.root.children[0].r = p.r;
  return { trusted: true, skinnable: !p.noskin, implicitSpecs: [spec], shapeHash: `shape-${p.r ?? 4}-${p.box ?? 1}` };
};

function setup() {
  const params = { bend: 0 };
  let version = 0;
  const viewer = { setSubVertices: vi.fn(() => true), hasSubMesh: () => true };
  const part = { parts: { body: {} }, views: {} };
  const probe = vi.fn((_part, _view, p) => new Map([["body", probeEntry(p)]]));
  const skin = createSkinDrag(part, viewer, {
    params, getView: () => "v", getParamsVersion: () => version, probe,
  });
  const edit = (patch) => { Object.assign(params, patch); version++; };
  return { params, viewer, skin, probe, edit };
}

vi.mock("../src/framework/part-model.js", async (importOriginal) => ({
  ...(await importOriginal()),
  viewSubParts: () => ["body"],
}));

test("a delivery without bindings, or posed, never becomes a base", () => {
  const { skin } = setup();
  skin.recordDelivered("body", delivery({ bindings: undefined }), { view: "v", params: { bend: 0 } });
  expect(skin.hasBase("body")).toBe(false);
  skin.recordDelivered("body", delivery({ frame: "posed" }), { view: "v", params: { bend: 0 } });
  expect(skin.hasBase("body")).toBe(false);
  skin.recordDelivered("body", delivery(), null);
  expect(skin.hasBase("body")).toBe(false);
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0, noskin: true } });
  expect(skin.hasBase("body")).toBe(false);
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  expect(skin.hasBase("body")).toBe(true);
});

test("deform skins from the base twice identically and marks the drag", () => {
  const { skin, viewer, edit } = setup();
  const m = delivery();
  skin.recordDelivered("body", m, { view: "v", params: { bend: 0 } });
  m.positions.fill(99); // the viewer writes into the delivered arrays; the base is a copy
  expect(skin.isDragging()).toBe(false);
  edit({ bend: 40 });
  expect(skin.deform()).toEqual(["body"]);
  const first = Float32Array.from(viewer.setSubVertices.mock.calls[0][1].positions);
  expect(skin.deform()).toEqual(["body"]);
  const second = Float32Array.from(viewer.setSubVertices.mock.calls[1][1].positions);
  expect(second).toEqual(first);
  const expected = skinVertices(
    { ...delivery(), bindings: delivery().bindings },
    frameMotions([TWO_BONE(0)], [TWO_BONE(40)], frames),
    { positions: new Float32Array(18), normals: new Float32Array(18) },
  );
  expect(first).toEqual(expected.positions);
  expect(viewer.setSubVertices.mock.calls[0][2]).toEqual({ deformed: true });
  expect(skin.isDragging()).toBe(true);
  expect(skin.isDeformed("body")).toBe(true);
});

test("a change that is not frames-only restores the base", () => {
  const { skin, viewer, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  edit({ bend: 30 });
  skin.deform();
  expect(skin.isDeformed("body")).toBe(true);
  edit({ r: 6 }); // a spec value outside frames
  expect(skin.canSkin("body")).toBe(false);
  expect(skin.deform()).toEqual([]);
  const last = viewer.setSubVertices.mock.calls.at(-1);
  expect(last[1].positions).toEqual(delivery().positions);
  expect(last[2]).toEqual({ deformed: false });
  expect(skin.isDeformed("body")).toBe(false);
});

test("a frames-only spec change whose shapeHash differs is not skinnable (base restored)", () => {
  const { skin, viewer, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  edit({ bend: 30 });
  skin.deform();
  edit({ bend: 35, box: 2 }); // a plain operand changed beside the frame
  expect(skin.canSkin("body")).toBe(false);
  expect(skin.deform()).toEqual([]);
  expect(viewer.setSubVertices.mock.calls.at(-1)[1].positions).toEqual(delivery().positions);
  expect(skin.isDeformed("body")).toBe(false);
});

test("canRebase answers for the params a stale build was dispatched with", () => {
  const { skin, edit } = setup();
  edit({ bend: 50 });
  expect(skin.canRebase("body", { view: "v", params: { bend: 20 } })).toBe(true);
  expect(skin.canRebase("body", { view: "v", params: { bend: 20, r: 5 } })).toBe(false);
  expect(skin.canRebase("body", { view: "v", params: { bend: 20, box: 3 } })).toBe(false);
  expect(skin.canRebase("body", { view: "v", params: { bend: 20, noskin: true } })).toBe(false);
  expect(skin.canRebase("body", null)).toBe(false);
});

test("restoreAll returns the names it restored and endDrag clears the drag", () => {
  const { skin, viewer, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  expect(skin.restoreAll()).toEqual([]);
  edit({ bend: 10 });
  skin.deform();
  expect(skin.anyDeformed()).toBe(true);
  expect(skin.restoreAll()).toEqual(["body"]);
  expect(viewer.setSubVertices.mock.calls.at(-1)[1].positions).toEqual(delivery().positions);
  expect(skin.anyDeformed()).toBe(false);
  expect(skin.isDragging()).toBe(true);
  skin.endDrag();
  expect(skin.isDragging()).toBe(false);
});

test("the live probe runs once per params version", () => {
  const { skin, probe, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  const after = probe.mock.calls.length;
  edit({ bend: 10 });
  skin.deform(); skin.deform(); skin.canSkin("body");
  expect(probe.mock.calls.length).toBe(after + 1);
});

test("forget drops the base without touching the viewer", () => {
  const { skin, viewer, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  edit({ bend: 10 });
  skin.deform();
  const calls = viewer.setSubVertices.mock.calls.length;
  skin.forget("body");
  expect(skin.hasBase("body")).toBe(false);
  expect(skin.anyDeformed()).toBe(false);
  expect(skin.restoreAll()).toEqual([]);
  expect(viewer.setSubVertices.mock.calls.length).toBe(calls);
});

test("while held, deform restores and skins nothing; holds compose and release once", () => {
  const { skin, viewer, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  edit({ bend: 10 });
  skin.deform();
  const a = skin.hold(), b = skin.hold();
  edit({ bend: 20 });
  expect(skin.deform()).toEqual([]);
  expect(skin.isDeformed("body")).toBe(false);
  expect(viewer.setSubVertices.mock.calls.at(-1)[2]).toEqual({ deformed: false });
  expect(skin.isDragging()).toBe(false);
  a(); a(); // idempotent: b still holds
  expect(skin.isHeld()).toBe(true);
  expect(skin.deform()).toEqual([]);
  b();
  expect(skin.deform()).toEqual(["body"]);
});

test("nothing left deformed ends the drag", () => {
  const { skin, edit } = setup();
  skin.recordDelivered("body", delivery(), { view: "v", params: { bend: 0 } });
  edit({ bend: 10 });
  skin.deform();
  expect(skin.isDragging()).toBe(true);
  edit({ r: 6 });
  skin.deform();
  expect(skin.isDragging()).toBe(false);
});

// The call id counts every solid leaf as the same "solid" (call-id.js), so framesOnlyChange
// passes a change that swaps only a solid leaf's solid. The real probe's shapeHash is what
// refuses it (skinnableBetween), and a frames-only change of the same part still skins.
test("a change of only a solid leaf's solid is not skinnable; a frames-only change is", () => {
  const spec = (solid, bend) => ({
    frames: { arm: { at: [0, 0, 0] }, tip: { parent: "arm", at: [0, 0, 20], rotate: [{ axis: [1, 0, 0], deg: bend }] } },
    root: { kind: "union", k: 2, children: [
      { kind: "capsule", a: [0, 0, 0], b: [0, 0, 20], r: 3, frame: "arm" },
      { kind: "sphere", r: 3, frame: "tip" },
      { kind: "solid", solid, at: [0, 0, -4] },
    ] },
  });
  const sub = { build: (k, p) => k.implicit(spec(k.box({ min: [-p.w, -p.w, -5], max: [p.w, p.w, 0] }), p.bend)) };
  const params = { bend: 0, w: 5 };
  let version = 0;
  const viewer = { setSubVertices: vi.fn(() => true), hasSubMesh: () => true };
  const probe = vi.fn((_part, view, p) => new Map([["body", probeSubPartPose(sub, { view, p, d: {} })]]));
  const skin = createSkinDrag({ parts: { body: {} }, views: {} }, viewer, {
    params, getView: () => "v", getParamsVersion: () => version, probe,
  });
  const edit = (patch) => { Object.assign(params, patch); version++; };
  const cid = implicitCallId(spec({}, 0), []);
  skin.recordDelivered("body", delivery({ bindings: { ...delivery().bindings, frames: [null, `${cid}:arm`, `${cid}:tip`] } }),
    { view: "v", params: { bend: 0, w: 5 } });
  expect(skin.hasBase("body")).toBe(true);
  edit({ bend: 30 });
  expect(skin.canSkin("body")).toBe(true);        // frames only
  edit({ bend: 0, w: 6 });
  expect(skin.canSkin("body")).toBe(false);       // only the solid changed
  edit({ bend: 30, w: 6 });
  expect(skin.canSkin("body")).toBe(false);
});

test("a body of two cages: each slider moves it from the base, and other faces send it back to a rebuild", async () => {
  const k = await bootManifoldKernel({ quality: "preview" });
  const params = { ...twoCage.defaults };
  k.beginSubPart("body");
  const m = twoCage.parts.body.build(k, params, {}).toMesh({ quality: "preview", ties: true });
  k.endSubPart();
  const mesh = { name: "body", frame: "canonical", ...m };
  const exact = m.positions.slice();
  let version = 0;
  const drawn = [];
  const viewer = { hasSubMesh: () => true, setSubVertices: vi.fn((_n, { positions }, opts) => { drawn.push({ positions: positions.slice(), opts }); return true; }) };
  const skin = createSkinDrag(twoCage, viewer, { params, getView: () => "v", getParamsVersion: () => version, probe: probePoses });
  const move = (patch) => { Object.assign(params, patch); version++; return skin.deform(); };
  const top = (a, axis) => a.reduce((hi, x, i) => (i % 3 === axis ? Math.max(hi, x) : hi), -Infinity);
  skin.recordDelivered("body", mesh, { view: "v", params: { ...params } });
  expect(skin.hasBase("body")).toBe(true);
  expect(move({ tall: 1.2 })).toEqual(["body"]);
  expect(top(drawn.at(-1).positions, 2) / top(exact, 2)).toBeCloseTo(1.2, 3);
  expect(top(drawn.at(-1).positions, 0)).toBeCloseTo(top(exact, 0), 3);
  expect(move({ out: 5 })).toEqual(["body"]);
  expect(top(drawn.at(-1).positions, 0) - top(exact, 0)).toBeCloseTo(5, 3);
  expect(skin.cageDragActive()).toBe(true);
  // More faces on the small cage: the exact base goes back and the regen loop has the change.
  expect(move({ extra: true })).toEqual([]);
  expect(drawn.at(-1).opts).toEqual({ deformed: false });
  expect(drawn.at(-1).positions).toEqual(exact);
  expect(skin.isDragging() || skin.cageDragActive() || skin.holdsInvalid()).toBe(false);
}, 120_000);

// The validity check's budget: a slider move is checked, or drawn unchecked, by what the
// base's last check cost. A box with an arm; `swing` turns the arm, clear at 60 degrees and
// back through itself at 140 (test/mount-cage-drag.test.js's part).
describe("the validity check's budget", () => {
  const armPart = {
    meta: { title: "Swing", backend: "manifold" },
    defaults: { swing: 0 },
    views: { v: { label: "V" } },
    parameters: [],
    parts: { body: { label: "Body", views: ["v"], build: (k, p) => {
      const c = k.cage({ box: { size: [20, 20, 20] } });
      let a = c.extrude("+x:0,0", { by: 8 });
      a = c.extrude(a, { by: 8 });
      const hinge = c.centroid(a);
      a = c.extrude(a, { by: 25 });
      c.rotate(a, { axis: "z", deg: p.swing, about: hinge });
      return k.subdiv(c);
    } } },
  };
  let mesh;
  beforeAll(async () => {
    const k = await bootManifoldKernel({ quality: "preview" });
    k.beginSubPart("body");
    mesh = { name: "body", frame: "canonical", ...armPart.parts.body.build(k, armPart.defaults, {}).toMesh({ quality: "preview", ties: true }) };
    k.endSubPart();
  }, 120_000);

  // A clock that each check takes `cost.ms` of: the controller reads it before and after.
  function controller(ms) {
    const cost = { ms };
    let t = 0, reads = 0, version = 0;
    const now = () => { if (reads++ % 2) t += cost.ms; return t; };
    const params = { swing: 0 };
    const drawn = [];
    const viewer = { hasSubMesh: () => true, setSubVertices: vi.fn((_n, { positions }, opts) => { drawn.push({ positions: positions.slice(), ...opts }); return true; }) };
    const skin = createSkinDrag(armPart, viewer, { params, getView: () => "v", getParamsVersion: () => version, now });
    skin.recordDelivered("body", { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }, { view: "v", params: { swing: 0 } });
    // Move the slider; true when that move was checked.
    const move = (swing) => { const before = { ...params }, read = reads; params.swing = swing; version++; skin.deform({ before }); return reads > read; };
    return { skin, move, drawn, cost };
  }

  test("a check inside the budget runs on every move", () => {
    const { move, drawn } = controller(3);
    expect([1, 2, 3, 4, 5, 6, 7].map(move)).toEqual(Array(7).fill(true));
    expect(drawn).toHaveLength(7);
    const at = controller(VALIDITY_BUDGET_MS);   // at the budget is inside it
    expect([1, 2, 3].map(at.move)).toEqual([true, true, true]);
  });

  test("a 20 ms check runs on moves 1 and 2, then on one move in three, and every move is drawn", () => {
    const { skin, move, drawn } = controller(20);
    const valid = [];
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((s) => { const checked = move(s); valid.push(skin.lastValidParams().swing); return checked; }))
      .toEqual([true, true, false, false, true, false, false, true]);
    expect(drawn).toHaveLength(8);
    // An unchecked pose is never the last valid one.
    expect(valid).toEqual([1, 2, 2, 2, 5, 5, 5, 8]);
  });

  test("the faster of the last two checks sets the pace: a slow first check, or one stall, rations nothing", () => {
    const cold = controller(10);
    expect(cold.move(1)).toBe(true);
    cold.cost.ms = 3;
    expect([2, 3, 4].map(cold.move)).toEqual([true, true, true]);
    cold.cost.ms = 2000;   // one stall mid-drag
    expect(cold.move(5)).toBe(true);
    cold.cost.ms = 3;
    expect([6, 7, 8].map(cold.move)).toEqual([true, true, true]);
    // One cheap check ends a ration already running.
    const { move, cost } = controller(20);
    expect([1, 2, 3, 4].map(move)).toEqual([true, true, false, false]);
    cost.ms = 3;
    expect([5, 6, 7].map(move)).toEqual([true, true, true]);
  });

  test("however slow the check, one move in MAX_VALIDITY_SKIP is checked", () => {
    expect(MAX_VALIDITY_SKIP).toBe(8);
    const { move } = controller(2000);
    const checked = Array.from({ length: 19 }, (_, i) => (move(i + 1) ? i + 1 : 0)).filter(Boolean);
    expect(checked).toEqual([1, 2, 10, 18]);
  });

  test("a second deform at the same params uses up no move", () => {
    const { skin, move } = controller(20);
    move(1); move(2); move(3);
    skin.deform();
    expect(move(4)).toBe(false);
    expect(move(5)).toBe(true);
  });

  test("a new drag starts with a check, the last one's exact build landed or not", () => {
    const { skin, move } = controller(20);
    expect([1, 2, 3].map(move)).toEqual([true, true, false]);
    skin.checkSettled();
    skin.endDrag();   // released; the deformed mesh stays until the exact build lands
    expect(skin.isDeformed("body")).toBe(true);
    expect([4, 5, 6].map(move)).toEqual([true, true, false]);
    skin.restoreAll(); skin.endDrag();
    expect(move(7)).toBe(true);
  });

  test("a refused pose holds the drag, and every move is checked until one passes", () => {
    const { skin, move, drawn } = controller(20);
    expect(move(140)).toBe(true);
    expect(skin.holdsInvalid()).toBe(true);
    expect(drawn).toHaveLength(0);
    expect(skin.lastValidParams()).toEqual({ swing: 0 });
    expect([141, 142].map(move)).toEqual([true, true]);
    expect(drawn).toHaveLength(0);
    expect(move(60)).toBe(true);
    expect(skin.holdsInvalid()).toBe(false);
    expect(drawn).toHaveLength(1);
    expect(skin.lastValidParams()).toEqual({ swing: 60 });
  });

  test("a pose refused after unchecked moves puts the last checked pose back on screen", () => {
    const { skin, move, drawn } = controller(20);
    move(50); move(60);
    const good = drawn[1].positions;
    expect([140, 141].map(move)).toEqual([false, false]);   // drawn unchecked, past the crossing
    expect(drawn).toHaveLength(4);
    expect(skin.holdsInvalid()).toBe(false);
    expect(move(142)).toBe(true);
    expect(skin.holdsInvalid()).toBe(true);
    expect(drawn).toHaveLength(5);
    expect(drawn[4].positions).toEqual(good);
    expect(drawn[4].deformed).toBe(true);
    expect(skin.lastValidParams()).toEqual({ swing: 60 });
    move(143);
    expect(drawn).toHaveLength(5);
  });

  test("checkSettled checks an unchecked pose once: a valid one becomes the last valid pose, a refused one is held", () => {
    const { skin, move, drawn } = controller(20);
    move(40); move(50); move(60);
    expect(skin.lastValidParams()).toEqual({ swing: 50 });
    skin.checkSettled();
    expect(skin.holdsInvalid()).toBe(false);
    expect(skin.lastValidParams()).toEqual({ swing: 60 });
    expect(drawn).toHaveLength(3);
    const good = drawn[2].positions;
    expect(move(140)).toBe(false);
    skin.checkSettled();
    expect(skin.holdsInvalid()).toBe(true);
    expect(skin.lastValidParams()).toEqual({ swing: 60 });
    expect(drawn.at(-1).positions).toEqual(good);
    expect(drawn).toHaveLength(5);
    skin.checkSettled();   // nothing unchecked is left
    expect(drawn).toHaveLength(5);
  });

  test("a handle drag's guard checks every pose, however long a check takes", () => {
    const { skin, move, drawn } = controller(20);
    move(0.5); move(1);   // the slider's pace is set: the next two slider moves would go unchecked
    const g = skin.validityGuard(null);
    let at = { swing: 1 };
    const frame = (swing) => { at = g.settle(at, { swing }).params; move(at.swing); return at.swing; };
    expect([20, 60, 140, 150, 50, 145].map(frame)).toEqual([20, 60, 60, 60, 50, 50]);
    expect(skin.holdsInvalid()).toBe(false);
    expect(skin.lastValidParams()).toEqual({ swing: 50 });
    expect(drawn.length).toBeGreaterThan(3);
    // A pose the guard was not asked about is checked too while the drag is on.
    expect([51, 52].map(move)).toEqual([true, true]);
    g.release();
    // A slider drag after it starts afresh.
    expect([53, 54, 55, 56, 57].map(move)).toEqual([true, true, false, false, true]);
  });
});

// A probe refused its data has nothing to make a base from. The controller keeps the
// delivery until mount says the data is here (dataArrived), then records it.
describe("a delivery that lands before the part's data", () => {
  const part = twoCageData();
  let mesh, data;
  beforeAll(async () => {
    data = await resolveData(part.data);
    const k = await bootManifoldKernel({ quality: "preview", data: part.data });
    const m = part.parts.body.build(k, part.defaults, {}).toMesh({ quality: "preview", ties: true });
    mesh = { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties };
  }, 120_000);

  function controller() {
    const params = { ...part.defaults };
    let version = 0, given;
    const viewer = { setSubVertices: vi.fn(() => true), hasSubMesh: () => true };
    const probe = (p, view, q, opts) => probePoses(p, view, q, given ? { ...opts, data: given } : opts);
    const skin = createSkinDrag(part, viewer, { params, getView: () => "v", getParamsVersion: () => version, probe });
    const record = (at = params) => skin.recordDelivered("body", { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }, { view: "v", params: { ...at } });
    const move = (tall) => { params.tall = tall; version++; return skin.deform(); };
    return { skin, viewer, record, move, arrive: () => { given = data; skin.dataArrived(); } };
  }

  test("has no base, then one at the params it was built at, though the live ones moved on", () => {
    const { skin, record, move, arrive } = controller();
    record();
    expect(skin.hasBase("body")).toBe(false);
    expect(move(1.1)).toEqual([]);
    arrive();
    expect(skin.hasBase("body")).toBe(true);
    // The same params version: the probe that was refused is not remembered.
    expect(skin.deform()).toEqual(["body"]);
    expect(move(1.2)).toEqual(["body"]);
    expect(skin.holdsInvalid()).toBe(false);
  });

  test("a delivery forgotten or replaced meanwhile is not brought back", () => {
    const a = controller();
    a.record();
    a.skin.forget("body");
    a.arrive();
    expect(a.skin.hasBase("body")).toBe(false);
    const b = controller();
    b.record();
    b.skin.recordDelivered("body", { ...mesh, ties: undefined }, { view: "v", params: { ...part.defaults } });
    b.arrive();
    expect(b.skin.hasBase("body")).toBe(false);
  });

  test("with the data already here a delivery is a base at once", () => {
    const { skin, record, arrive } = controller();
    arrive();
    record();
    expect(skin.hasBase("body")).toBe(true);
  });
});

describe("a drag from a pose that already passes through itself", () => {
  let k;
  beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);
  function controller(start = {}) {
    const params = { ...crossedPart.defaults, ...start };
    let version = 0;
    const viewer = { setSubVertices: vi.fn(() => true), hasSubMesh: () => true };
    const skin = createSkinDrag(crossedPart, viewer, { params, getView: () => "v", getParamsVersion: () => version });
    const m = crossedPart.parts.body.build(k, params).toMesh({ quality: "preview", ties: true });
    skin.recordDelivered("body", { frame: "canonical", positions: m.positions, normals: m.normals, ties: m.ties }, { view: "v", params: { ...params } });
    return { skin, viewer, params, move: (patch) => { const before = { ...params }; Object.assign(params, patch); version++; return skin.deform({ before }); } };
  }

  test("a slider that moves only the other cage is drawn, and its pose is the last valid one", () => {
    const { skin, viewer, move } = controller();
    for (const tall of [1.05, 1.1, 1.15]) {
      expect(move({ tall })).toEqual(["body"]);
      expect(skin.holdsInvalid()).toBe(false);
      skin.checkSettled();
      expect(skin.lastValidParams().tall).toBe(tall);
    }
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(3);
    expect(skin.cageDragCrossed()()).toBe(true);
  });

  test("a slider that mends the crossed cage is drawn, there and part of the way", () => {
    const { skin, viewer, move } = controller();
    move({ poke: 0.5 });
    move({ poke: 0 });
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(2);
    expect(skin.holdsInvalid()).toBe(false);
    expect(skin.cageDragCrossed()()).toBe(true);   // where it began, not where it is
  });

  test("the cage that was sound is still refused, and a handle still stops there", () => {
    const { skin, viewer, params, move } = controller();
    move({ tall: 1.1 });
    move({ fold: 1 });
    expect(viewer.setSubVertices).toHaveBeenCalledTimes(1);
    expect(skin.holdsInvalid()).toBe(true);
    expect(skin.lastValidParams()).toMatchObject({ tall: 1.1, fold: 0 });
    const guard = skin.validityGuard(null);
    expect(guard.isClear({ ...params, fold: 0, tall: 1.2 })).toBe(true);
    expect(guard.isClear({ ...params, fold: 1 })).toBe(false);
  });

  test("from a sound pose the check refuses as before", () => {
    const { skin, move } = controller({ poke: 0 });
    move({ tall: 1.1 });
    expect(skin.cageDragCrossed()()).toBe(false);
    move({ poke: 1 });
    expect(skin.holdsInvalid()).toBe(true);
    expect(skin.lastValidParams()).toMatchObject({ tall: 1.1, poke: 0 });
  });
});
