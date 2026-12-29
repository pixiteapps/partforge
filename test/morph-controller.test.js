// The morph player's controller: what is drawn when, how shapes are fetched and
// prepared, and every way it ends. The scene, worker and clock are fakes.
import { beforeAll, expect, describe, test } from "vitest";
import { encodePreviewGlb } from "../src/gltf.js";
import { LIMITS, SECONDS, WORKER_FAILURES } from "../src/framework/morph/constants.js";
import { createController } from "../src/framework/morph/controller.js";
import { prepareShape } from "../src/framework/morph/prepare.js";
import { boxSoup, sliverCylinder } from "./helpers/preview-glb.js";

const FRAME_MS = 1000 / 60;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const TARGET = {
  meshes: [{ positions: new Float32Array(9), normals: null, indices: null, color: 0xff0000 }],
  matrix: IDENTITY, view: IDENTITY, projection: IDENTITY, rect: { left: 0, top: 0, width: 10, height: 10 },
};
const HUGE = { ...TARGET, meshes: [{ ...TARGET.meshes[0], indices: new Uint32Array(3 * (LIMITS.triangles + 1)) }] };

let box; // a preview that decodes
let slivers; // one that does too, but splits into too many triangles
beforeAll(async () => {
  box = await encodePreviewGlb({ meshes: [boxSoup("a")], view: "v", part: { parts: { a: { display: { color: 0x22aa44 } } } } });
  slivers = await encodePreviewGlb({ meshes: [sliverCylinder(2300)], view: "v", part: { parts: {} } });
});

// A GLB from its JSON alone. An accessor with no bufferView reads as zeros.
function glbOf(json) {
  const text = JSON.stringify({ asset: { version: "2.0" }, ...json });
  const body = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, body.length, 0x4e4f534a].forEach((word, i) => view.setUint32(4 * i, word, true));
  bytes.set(body, 20);
  return bytes;
}
const EMPTY = glbOf({ scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "nothing" }] });
const DENSE = glbOf({
  scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  accessors: [
    { componentType: 5126, type: "VEC3", count: 3, min: [0, 0, 0], max: [0, 0, 0] },
    { componentType: 5125, type: "SCALAR", count: 3 * (LIMITS.triangles + 1) },
  ],
});

// What the real worker answers.
function prepared({ id, meshes }) {
  try {
    return { id, shape: prepareShape(meshes) };
  } catch (error) {
    return { id, error: error.message };
  }
}

// Lets promises, and the decoder's own, run. No fake time passes.
const settleTasks = async () => { for (let i = 0; i < 15; i++) await new Promise((done) => setTimeout(done, 0)); };

function setup({ next = () => ({ name: "Box", glb: box }), answer = true, answerWith = ({ id, meshes }) => ({ id, shape: { meshes } }), createFails = false, reduced = false, drawMs = () => 1, onFade } = {}) {
  let clock = 1000;
  let frame = null;
  let listener = null;
  const motion = {
    matches: reduced,
    addEventListener: (_type, fn) => { listener = fn; },
    removeEventListener: () => { listener = null; },
  };
  const log = { draws: [], shapes: [], targets: [], areas: [], resizes: 0, looksReleased: 0, prepared: 0, sceneDisposed: 0, asked: [], names: [], fades: [], workers: [] };
  const scene = {
    draw(state) { log.draws.push(state); clock += drawMs(state); },
    setArea: (rect) => log.areas.push(rect),
    setShape: (shape) => log.shapes.push(shape),
    setTarget: (target) => log.targets.push(target),
    releaseLook: () => { log.looksReleased++; },
    resize: () => { log.resizes++; },
    dispose: () => { log.sceneDisposed++; },
  };
  const createWorker = () => {
    const worker = {
      posted: [], terminated: false, onmessage: null, onerror: null,
      postMessage(message) { worker.posted.push(message); if (answer) queueMicrotask(() => worker.reply()); },
      reply() { log.prepared++; worker.onmessage?.({ data: answerWith(worker.posted.at(-1)) }); },
      terminate() { worker.terminated = true; },
    };
    if (createFails) throw new Error("no worker");
    log.workers.push(worker);
    return worker;
  };
  const player = createController({
    createWorker,
    nextShape: async () => { log.asked.push(clock); return next(log.asked.length); },
    onShape: (name) => log.names.push(name),
    onFade: () => { log.fades.push(log.draws.at(-1)); onFade?.(); },
  }, {
    scene,
    now: () => clock,
    raf: (callback) => { frame = callback; return () => { if (frame === callback) frame = null; }; },
    reducedMotion: motion,
  });
  // Runs one frame, `ms` after the last one began.
  const tick = (ms = FRAME_MS) => {
    const callback = frame;
    frame = null;
    const began = clock + ms;
    clock = began;
    callback?.();
    clock = Math.max(clock, began);
  };
  const run = (seconds) => { for (let i = 0; i < Math.round((seconds * 1000) / FRAME_MS); i++) tick(); };
  // Runs frames until the last draw satisfies `done`.
  const until = async (done, seconds = 20) => {
    for (let i = 0; i < seconds * 60; i++) {
      tick();
      if (log.draws.length && done(log.draws.at(-1))) return log.draws.at(-1);
      if (i % 20 === 0) await settleTasks();
    }
    throw new Error(`never happened; last ${JSON.stringify(log.draws.at(-1)?.phase)}`);
  };
  return {
    player, log, run, tick, until,
    pending: () => frame !== null,
    wait: (ms) => { clock += ms; },
    setReduced: (on) => { motion.matches = on; listener?.({ matches: on }); },
    listening: () => listener !== null,
  };
}

const inPhase = (phase) => (state) => state.phase === phase;
// Whether a promise has settled, and with what.
function watch(promise) {
  const seen = { settled: false, value: undefined };
  promise.then((value) => { seen.settled = true; seen.value = value; });
  return seen;
}

describe("loading shapes", () => {
  test("never holds more than two prepared shapes: the one drawn and the next", async () => {
    const t = setup();
    const held = () => {
      const taken = t.log.shapes.filter(Boolean).length;
      return t.log.prepared - taken + (t.log.shapes.at(-1) ? 1 : 0);
    };
    const seen = new Set();
    for (let i = 0; i < 60 * 14; i++) { // two cycles and more
      t.tick();
      if (i % 10 === 0) await settleTasks();
      seen.add(held());
    }
    expect(t.log.prepared).toBeGreaterThan(2);
    expect(Math.max(...seen)).toBe(2);
  });

  test("asks for one at a time, the second at the first Hold", async () => {
    const t = setup();
    t.tick();
    expect(t.log.asked).toHaveLength(1);
    await settleTasks();
    await t.until(inPhase("color"));
    expect(t.log.asked).toHaveLength(1);
    await t.until(inPhase("hold"));
    expect(t.log.asked).toHaveLength(2);
    await settleTasks();
    await t.until(inPhase("rest"));
    await t.until(inPhase("color"));
    expect(t.log.asked).toHaveLength(2);
    expect(t.log.workers).toHaveLength(1);
  });

  test("gives the worker each mesh in its CAD color and finish", async () => {
    const t = setup();
    t.tick();
    await settleTasks();
    const [mesh] = t.log.workers[0].posted[0].meshes;
    expect(mesh.color).toBe(0x22aa44);
    expect(mesh.positions).toBeInstanceOf(Float32Array);
    expect(Object.keys(mesh).sort()).toEqual(["color", "indices", "metalness", "normals", "positions", "roughness"]);
    expect([mesh.metalness, mesh.roughness]).toEqual([expect.any(Number), expect.any(Number)]);
  });

  test("a shape that is late keeps the ball going, then grows", async () => {
    const t = setup({ answer: false });
    t.tick();
    await settleTasks();
    t.run(3);
    expect(t.log.draws.at(-1)).toMatchObject({ phase: "rest", grow: 0 });
    expect(t.log.asked).toHaveLength(1);
    t.log.workers[0].reply();
    await settleTasks();
    await t.until(inPhase("grow"));
    expect(t.log.shapes.at(-1).name).toBe("Box");
  });

  test("onShape hears the name from Color to the end of Hold, then null", async () => {
    const t = setup();
    await t.until(inPhase("grow"));
    expect(t.log.names).toEqual([]);
    await t.until(inPhase("color"));
    expect(t.log.names).toEqual(["Box"]);
    await t.until(inPhase("return"));
    expect(t.log.names).toEqual(["Box", null]);
  });

  test.each([
    ["nextShape rejecting", () => Promise.reject(new Error("offline"))],
    ["bytes that do not decode", () => ({ name: "Bad", glb: new Uint8Array(40) })],
    ["an empty mesh", () => ({ name: "Empty", glb: EMPTY })],
    ["too many bytes", () => ({ name: "Heavy", glb: new Uint8Array(LIMITS.bytes + 1) })],
    ["too many triangles", () => ({ name: "Dense", glb: DENSE })],
  ])("%s: skipped, and the next is asked for 0.7 s later", async (_label, bad) => {
    const t = setup({ next: (count) => (count === 1 ? bad() : { name: "Box", glb: box }) });
    t.tick();
    await settleTasks();
    expect(t.log.workers).toHaveLength(0);
    t.run(0.65);
    expect(t.log.asked).toHaveLength(1);
    t.run(0.15);
    expect(t.log.asked).toHaveLength(2);
    await settleTasks();
    await t.until(inPhase("grow"));
    expect(t.log.shapes.filter(Boolean).map((shape) => shape.name)).toEqual(["Box"]);
  });

  test("the empty and dense previews of these tests do decode", async () => {
    const { decodePreviewGlb } = await import("../src/framework/gltf/decode-preview.js");
    expect((await decodePreviewGlb(EMPTY)).meshes).toEqual([]);
    expect((await decodePreviewGlb(DENSE)).meshes[0].triangles).toBe(LIMITS.triangles + 1);
  });

  test("a preparation the worker reports as failed is skipped; a broken worker is replaced", async () => {
    const t = setup({ answer: false });
    t.tick();
    await settleTasks();
    const [first] = t.log.workers;
    first.onmessage({ data: { id: first.posted[0].id, error: "morph: empty mesh" } });
    await settleTasks();
    t.run(0.8);
    await settleTasks();
    expect(first.posted).toHaveLength(2);
    first.onerror({ message: "gone" });
    await settleTasks();
    expect(first.terminated).toBe(true);
    t.run(0.8);
    await settleTasks();
    expect(t.log.workers).toHaveLength(2);
  });

  test("previews that split into too many triangles are skipped, however many in a row", async () => {
    const t = setup({ answerWith: prepared, next: (count) => (count <= WORKER_FAILURES ? { name: "Slivers", glb: slivers } : { name: "Box", glb: box }) });
    await t.until(inPhase("grow"));
    expect(t.log.asked.length).toBeGreaterThan(WORKER_FAILURES);
    expect(t.log.shapes.filter(Boolean).map((shape) => shape.name)).toEqual(["Box"]);
    expect(t.log.workers).toHaveLength(1); // a refusal is an answer: the worker is not replaced
  });

  test("three worker failures in a row leave the ball alone", async () => {
    const t = setup({ createFails: true });
    for (let i = 0; i < 6; i++) { t.run(1); await settleTasks(); }
    expect(t.log.asked).toHaveLength(3);
    expect(t.log.draws.at(-1).phase).toBe("rest");
  });

  test("an answer between worker failures, even that a mesh is bad, starts the count again", async () => {
    const t = setup({ answer: false });
    const next = async () => { await settleTasks(); t.run(0.8); await settleTasks(); return t.log.workers.at(-1); };
    for (let i = 0; i < 2; i++) (await next()).onerror({ message: "gone" });
    await settleTasks();
    for (let i = 0; i < 4; i++) {
      const worker = await next();
      worker.onmessage({ data: { id: worker.posted.at(-1).id, error: "morph: empty mesh" } });
      await settleTasks();
    }
    for (let i = 0; i < 2; i++) (await next()).onerror({ message: "gone" });
    await settleTasks();
    await next();
    expect(t.log.asked).toHaveLength(9);
    t.log.workers.at(-1).onerror({ message: "gone" });
    await settleTasks();
    t.run(3);
    await settleTasks();
    expect(t.log.asked).toHaveLength(9);
  });

  test("null stops asking", async () => {
    const t = setup({ next: () => null });
    t.tick();
    await settleTasks();
    t.run(5);
    await settleTasks();
    expect(t.log.asked).toHaveLength(1);
    expect(t.log.draws.at(-1).phase).toBe("rest");
  });
});

describe("settle and resume", () => {
  test("settling while a shape is prepared terminates the worker, and that shape never shows", async () => {
    const t = setup({ answer: false });
    t.tick();
    await settleTasks();
    const [worker] = t.log.workers;
    t.player.settle();
    expect(worker.terminated).toBe(true);
    worker.reply();
    await settleTasks();
    t.run(3);
    await settleTasks();
    expect(t.log.shapes.filter(Boolean)).toEqual([]);
    expect(t.log.asked).toHaveLength(1);

    t.player.resume();
    t.run(0.1);
    await settleTasks();
    expect(t.log.asked).toHaveLength(2);
    expect(t.log.workers).toHaveLength(2);
    t.log.workers[1].reply();
    await settleTasks();
    await t.until(inPhase("grow"));
  });

  test("a shape still being fetched when settle came is abandoned, and resume asks again", async () => {
    const late = [];
    const t = setup({ next: (count) => (count < 3 ? new Promise((done) => { late.push(done); }) : { name: "Box", glb: box }) });
    t.tick();
    t.player.settle();
    t.player.resume();
    t.run(0.1);
    expect(t.log.asked).toHaveLength(2);
    late[0]({ name: "Late", glb: box });
    await settleTasks();
    t.run(1);
    expect(t.log.workers).toHaveLength(0);
    expect(t.log.asked).toHaveLength(2); // the second is still on its way
    t.player.settle();
    t.player.resume();
    late[1](null); // too late to mean there are no more
    await settleTasks();
    await t.until(inPhase("grow"));
    expect(t.log.shapes.filter(Boolean).map((shape) => shape.name)).toEqual(["Box"]);
  });

  test("a shape waiting its turn is dropped, and an idle worker is kept", async () => {
    const t = setup();
    await t.until(inPhase("hold"));
    await settleTasks();
    t.player.settle();
    t.run(3);
    await settleTasks();
    expect(t.log.draws.at(-1)).toMatchObject({ phase: "settle", grow: 0, shape: null });
    expect(t.log.asked).toHaveLength(2);
    expect(t.log.workers[0].terminated).toBe(false);
    expect(t.log.names.at(-1)).toBe(null);
  });
});

describe("become", () => {
  test("grows into the target, disposes itself and resolves became", async () => {
    const t = setup({ next: () => null });
    t.run(0.1);
    const done = watch(t.player.become(TARGET));
    expect(t.log.workers[0].posted[0].meshes[0].color).toBe(0xff0000);
    await settleTasks();
    await t.until(inPhase("endGrow"));
    expect(t.log.targets).toEqual([TARGET]);
    await t.until(inPhase("endColor"));
    t.run(1);
    await settleTasks();
    expect(done).toEqual({ settled: true, value: "became" });
    expect(t.log.sceneDisposed).toBe(1);
    expect(t.log.workers[0].terminated).toBe(true);
    expect(t.pending()).toBe(false);
    expect(t.log.names).toEqual([]);
  });

  test("melts what is showing first, and drops the example being prepared", async () => {
    const t = setup();
    await t.until(inPhase("grow"));
    t.player.become(TARGET);
    await settleTasks();
    t.tick();
    expect(t.log.draws.at(-1).phase).toBe("settle");
    await t.until(inPhase("endGrow"));
    expect(t.log.shapes.at(-1).name).toBeUndefined();
  });

  test("while an example is being prepared, that stops at once and the target takes its place", async () => {
    const t = setup({ answer: false });
    t.tick();
    await settleTasks();
    const done = watch(t.player.become(TARGET));
    const [example, mine] = t.log.workers;
    expect(example.terminated).toBe(true);
    expect(mine.posted[0].meshes[0].color).toBe(0xff0000);
    await settleTasks();
    example.reply();
    mine.reply();
    await settleTasks();
    await t.until(inPhase("endColor"));
    expect(t.log.shapes.filter(Boolean)).toHaveLength(1);
    t.run(1);
    await settleTasks();
    expect(done.value).toBe("became");
  });

  test("the example on screen starts melting before the target is ready", async () => {
    const t = setup({ next: () => ({ name: "Box", glb: box }), answer: false });
    t.tick();
    await settleTasks();
    t.log.workers[0].reply();
    await settleTasks();
    await t.until(inPhase("color"));
    t.player.become(TARGET);
    t.tick();
    expect(t.log.draws.at(-1).phase).toBe("settle");
  });

  test.each([
    ["no meshes", { meshes: null }],
    ["no matrix", { matrix: undefined }],
    ["a short view", { view: IDENTITY.slice(1) }],
    ["a projection with a hole in it", { projection: IDENTITY.with(5, NaN) }],
    ["no rect", { rect: undefined }],
    ["a rect without a height", { rect: { left: 0, top: 0, width: 10 } }],
  ])("a target with %s throws, and the player goes on", async (_what, wrong) => {
    const t = setup({ next: () => null });
    t.run(0.1);
    expect(() => t.player.become({ ...TARGET, ...wrong })).toThrow();
    t.run(0.1);
    expect(t.log.workers).toEqual([]);
    expect(t.log.draws.at(-1).phase).toBe("rest");
    const done = watch(t.player.become(TARGET));
    await settleTasks();
    t.run(3);
    await settleTasks();
    expect(done.value).toBe("became");
  });

  const fades = async (t, done) => {
    t.run(SECONDS.fade + 0.1);
    await settleTasks();
    expect(done).toEqual({ settled: true, value: "faded" });
    expect(t.log.sceneDisposed).toBe(1);
    expect(t.log.draws.some((state) => state.phase === "endGrow")).toBe(false);
  };

  test("over 200,000 triangles it fades, and prepares nothing", async () => {
    const t = setup({ next: () => null });
    t.run(0.1);
    const done = watch(t.player.become(HUGE));
    await fades(t, done);
    expect(t.log.workers).toHaveLength(0);
  });

  test("a target that splits into too many triangles fades", async () => {
    const t = setup({ next: () => null, answerWith: prepared });
    t.run(0.1);
    const done = watch(t.player.become({ ...TARGET, meshes: [{ ...sliverCylinder(2300), indices: null, color: 0xff0000 }] }));
    await settleTasks();
    await fades(t, done);
  });

  test("still preparing 700 ms after the call it fades", async () => {
    const t = setup({ next: () => null, answer: false });
    t.run(0.1);
    const done = watch(t.player.become(TARGET));
    t.run(0.65);
    expect(t.log.draws.at(-1).phase).not.toBe("fade");
    t.run(0.1);
    expect(t.log.draws.at(-1).phase).toBe("fade");
    expect(t.log.workers[0].terminated).toBe(true);
    await fades(t, done);
  });

  test("an answer that comes too late, between frames, still fades", async () => {
    const t = setup({ next: () => null, answer: false });
    t.run(0.1);
    const done = watch(t.player.become(TARGET));
    t.wait(LIMITS.prepareMs + 1);
    t.log.workers[0].reply();
    await settleTasks();
    await fades(t, done);
  });

  test("a worker error fades", async () => {
    const t = setup({ next: () => null, answer: false });
    t.run(0.1);
    const done = watch(t.player.become(TARGET));
    t.log.workers[0].onerror({ message: "gone" });
    await settleTasks();
    await fades(t, done);
  });

  test("ball only fades", async () => {
    const t = setup({ drawMs: (state) => (state.phase === "grow" ? 13 : 1) });
    await t.until(inPhase("color"));
    const done = watch(t.player.become(TARGET));
    await fades(t, done);
  });

  test("reduced motion fades", async () => {
    const t = setup({ reduced: true });
    const done = watch(t.player.become(TARGET));
    await fades(t, done);
    expect(t.log.workers).toHaveLength(0);
  });

  test("called again it is the same ending; finish() during it fades instead", async () => {
    const t = setup({ next: () => null });
    t.run(0.1);
    const first = watch(t.player.become(TARGET));
    const second = watch(t.player.become(TARGET));
    await settleTasks();
    await t.until(inPhase("endGrow"));
    const finished = watch(t.player.finish());
    t.run(SECONDS.fade + 0.1);
    await settleTasks();
    expect([first.value, second.value, finished.settled]).toEqual(["faded", "faded", true]);
    expect(t.log.sceneDisposed).toBe(1);
  });
});

describe("a slow device", () => {
  const growing = async (ms) => {
    const t = setup({ drawMs: (state) => (state.phase === "grow" ? ms : 1) });
    await t.until(inPhase("hold"));
    await t.until(inPhase("rest"));
    t.run(3);
    await settleTasks();
    return t;
  };

  test("Grow frames averaging 13 ms finish the shape and leave only the ball", async () => {
    const t = await growing(13);
    expect(t.log.asked).toHaveLength(1);
    expect(t.log.draws.at(-1)).toMatchObject({ phase: "rest", shape: null });
  });

  test("11 ms does not", async () => {
    const t = await growing(11);
    expect(t.log.asked.length).toBeGreaterThan(1);
    expect(t.log.shapes.filter(Boolean).length).toBeGreaterThan(1);
  });
});

describe("setActive", () => {
  test("false cancels the frame and draws nothing; true goes on from the same point", async () => {
    const t = setup();
    await t.until(inPhase("grow"));
    t.run(0.3);
    const before = t.log.draws.at(-1);
    const count = t.log.draws.length;
    t.player.setActive(false);
    expect(t.pending()).toBe(false);
    t.wait(60_000);
    t.player.setArea({ left: 0, top: 0, width: 5, height: 5 });
    t.player.resize();
    expect(t.log.draws).toHaveLength(count);
    t.player.setActive(true);
    t.tick(0);
    const after = t.log.draws.at(-1);
    expect(t.log.resizes).toBe(1); // put off until then: resizing clears the canvas
    expect(after.phase).toBe("grow");
    expect(after.grow).toBeCloseTo(before.grow, 6);
    expect(after.time).toBeCloseTo(before.time, 6);
  });

  test("a shape that arrives while inactive is prepared only when active again", async () => {
    let deliver;
    const t = setup({ next: () => new Promise((done) => { deliver = done; }) });
    t.tick();
    t.player.setActive(false);
    let decoded = 0;
    deliver({ name: "Box", get glb() { decoded++; return box; } });
    await settleTasks();
    expect(decoded).toBe(0);
    expect(t.log.workers).toHaveLength(0);
    t.player.setActive(true);
    await settleTasks();
    expect(t.log.workers[0].posted).toHaveLength(1);
    await t.until(inPhase("grow"));
  });

  test("a shape being decoded when it goes inactive is not prepared until active again", async () => {
    const t = setup({ next: () => ({ name: "Box", get glb() { t.player.setActive(false); return box; } }) });
    t.tick();
    await settleTasks();
    expect(t.log.workers).toHaveLength(0);
    t.player.setActive(true);
    await settleTasks();
    expect(t.log.workers).toHaveLength(1);
  });

  test("a shape that arrived while inactive is dropped by settle", async () => {
    const t = setup();
    t.tick();
    t.player.setActive(false);
    await settleTasks();
    t.player.settle();
    t.player.setActive(true);
    await settleTasks();
    expect(t.log.workers).toHaveLength(0);
  });
});

test("a resize between frames redraws at once, so the canvas is never seen cleared", () => {
  const t = setup({ next: () => null });
  t.run(0.1);
  const count = t.log.draws.length;
  t.player.resize();
  expect(t.log.resizes).toBe(1);
  expect(t.log.draws).toHaveLength(count + 1);
});

describe("reduced motion", () => {
  test("one still draw for each setArea and resize, and nothing is loaded", async () => {
    const t = setup({ reduced: true });
    t.run(1);
    expect(t.log.draws).toHaveLength(0);
    t.player.setArea({ left: 0, top: 0, width: 5, height: 5 });
    t.run(1);
    expect(t.log.draws).toHaveLength(1);
    expect(t.log.draws[0]).toMatchObject({ grow: 0, shape: null, still: true, time: 0 });
    t.player.resize();
    t.run(1);
    await settleTasks();
    expect(t.log.draws).toHaveLength(2);
    expect(t.log.asked).toHaveLength(0);
    expect(t.log.workers).toHaveLength(0);
  });

  test("a gesture is drawn at once, or when active again", () => {
    const t = setup({ reduced: true });
    t.player.look();
    expect(t.log.draws).toHaveLength(1);
    t.player.setActive(false);
    t.player.look();
    expect(t.log.draws).toHaveLength(1);
    t.player.setActive(true);
    expect(t.log.draws).toHaveLength(2);
    t.player.dispose();
    t.player.look();
    expect(t.log.draws).toHaveLength(2);
  });

  test("turned on midway it goes to the still ball; turned off it starts again", async () => {
    const t = setup();
    await t.until(inPhase("color"));
    t.setReduced(true);
    expect(t.log.draws.at(-1)).toMatchObject({ grow: 0, shape: null, still: true });
    expect(t.log.shapes.at(-1)).toBe(null);
    expect(t.log.names.at(-1)).toBe(null);
    const count = t.log.draws.length;
    t.run(1);
    expect(t.log.draws).toHaveLength(count);
    t.setReduced(false);
    await t.until(inPhase("grow"));
  });

  test("turned on during become() it fades", async () => {
    const t = setup({ next: () => null });
    t.run(0.1);
    const done = watch(t.player.become(TARGET));
    await settleTasks();
    await t.until(inPhase("endGrow"));
    t.setReduced(true);
    t.run(SECONDS.fade + 0.1);
    await settleTasks();
    expect(done.value).toBe("faded");
  });
});

describe("the person's view", () => {
  test("a gesture draws nothing extra while frames run", () => {
    const t = setup();
    t.run(0.1);
    const { length } = t.log.draws;
    t.player.look();
    expect(t.log.draws).toHaveLength(length);
  });

  test("it stays theirs through settle, until either ending begins", () => {
    for (const ending of ["become", "finish"]) {
      const t = setup({ next: () => null });
      t.run(0.1);
      t.player.settle();
      expect(t.log.looksReleased).toBe(0);
      t.player[ending](TARGET);
      expect(t.log.looksReleased).toBe(1);
    }
  });
});

describe("finish and dispose", () => {
  test("finish fades from where it is, once, then disposes", async () => {
    const t = setup();
    await t.until(inPhase("color"));
    const done = watch(t.player.finish());
    t.tick();
    expect(t.log.draws.at(-1).phase).toBe("fade");
    expect(t.log.draws.at(-1).shape).not.toBe(null);
    t.run(SECONDS.fade + 0.1);
    await settleTasks();
    expect(done.settled).toBe(true);
    expect(t.log.sceneDisposed).toBe(1);
    expect(t.listening()).toBe(false);
    await t.player.finish(); // settled already
    expect(await t.player.become(TARGET)).toBe("faded");
  });

  const MOMENTS = {
    "a pending nextShape": async () => {
      let deliver;
      const t = setup({ next: () => new Promise((done) => { deliver = done; }) });
      t.tick();
      return { t, late: () => deliver({ name: "Late", glb: box }) };
    },
    preparation: async () => {
      const t = setup({ answer: false });
      t.tick();
      await settleTasks();
      return { t, late: () => t.log.workers[0].reply() };
    },
    "become()": async () => {
      const t = setup({ next: () => null, answer: false });
      t.run(0.1);
      const promise = watch(t.player.become(TARGET));
      return { t, promise, late: () => t.log.workers[0].reply() };
    },
    "finish()": async () => {
      const t = setup();
      await t.until(inPhase("color"));
      const promise = watch(t.player.finish());
      t.run(0.1);
      return { t, promise, late: () => {} };
    },
  };
  test.each(Object.keys(MOMENTS))("disposed during %s it stops for good", async (moment) => {
    const { t, promise, late } = await MOMENTS[moment]();
    t.player.dispose();
    t.player.dispose();
    const { draws, names } = { draws: t.log.draws.length, names: t.log.names.length };
    late();
    await settleTasks();
    t.player.setActive(true);
    t.player.resume();
    t.player.setArea({ left: 0, top: 0, width: 5, height: 5 });
    t.player.resize();
    t.setReduced(true);
    t.run(3);
    await settleTasks();
    expect(t.log.draws).toHaveLength(draws);
    expect(t.log.names).toHaveLength(names);
    expect(t.log.workers.every((worker) => worker.terminated)).toBe(true);
    expect(t.log.sceneDisposed).toBe(1);
    expect(t.pending()).toBe(false);
    if (promise) expect(promise.settled).toBe(true);
  });

  test("dispose from inside onShape stops there", async () => {
    let player;
    const t = setup();
    player = t.player;
    const push = t.log.names.push;
    t.log.names.push = function (name) { push.call(this, name); player.dispose(); return this.length; };
    for (let i = 0; i < 200 && !t.log.sceneDisposed; i++) { t.tick(); if (i % 20 === 0) await settleTasks(); }
    expect(t.log.sceneDisposed).toBe(1);
    expect(t.pending()).toBe(false);
  });
});

describe("onFade", () => {
  const startsToFade = (t) => {
    expect(t.log.fades).toHaveLength(1);
    const { draws, fades: [first] } = t.log;
    expect(first.opacity).toBeLessThan(1);
    expect(draws[draws.indexOf(first) - 1].opacity).toBe(1);
  };

  test("become() calls it once, on the first frame of the cross-fade", async () => {
    const t = setup({ next: () => null });
    t.run(0.1);
    const done = t.player.become(TARGET);
    await t.until((state) => state.phase === "endColor");
    expect(t.log.fades).toEqual([]);
    await t.until((state) => state.phase === "done");
    expect(await done).toBe("became");
    startsToFade(t);
    expect(t.log.fades[0].phase).toBe("crossFade");
  });

  test.each([["finish()", false], ["become()'s plain fade", false], ["a fade under reduced motion", true]])("%s calls it once", async (how, reduced) => {
    const t = setup({ next: () => null, reduced });
    t.player.setArea(TARGET.rect); // under reduced motion, a draw to compare with
    t.run(0.1);
    if (how === "finish()") t.player.finish();
    else t.player.become(HUGE);
    expect(t.log.fades).toEqual([]);
    t.run(1);
    startsToFade(t);
  });

  test("dispose() does not call it", () => {
    const t = setup();
    t.run(0.1);
    t.player.dispose();
    t.run(0.1);
    expect(t.log.fades).toEqual([]);
  });

  test("one that throws does not stop the fade", async () => {
    const t = setup({ next: () => null, onFade: () => { throw new Error("host"); } });
    t.run(0.1);
    const done = t.player.finish();
    let thrown = 0;
    for (let i = 0; i < 60; i++) try { t.tick(); } catch { thrown++; }
    await done;
    expect(thrown).toBe(1);
    expect(t.log.sceneDisposed).toBe(1);
  });
});
