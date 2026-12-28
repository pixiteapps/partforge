// Decides what the morph player draws and when: it runs the frames, fetches and
// prepares shapes one at a time, and sees every ending through. It holds no
// three.js and no DOM; the scene, clock, frame request and motion preference are
// handed in, so tests can run it on fakes.
//
//   scene          { draw(frame), setArea(rect), setShape(shape), setTarget(target), releaseLook(), resize(), dispose() }
//   now()          milliseconds
//   raf(callback)  asks for one frame and returns a function that cancels it
//   reducedMotion  a MediaQueryList, or anything with its matches and change event
//
// A frame is what the timeline's step() returned, plus `time`, the seconds of
// animation so far, and `still`, true under reduced motion.
import { decodePreviewGlb } from "../gltf/decode-preview.js";
import { cadAppearance } from "../materials/resolve.js";
import { LIMITS, SECONDS, WORKER_FAILURES } from "./constants.js";
import { createTimeline, MAX_DT } from "./timeline.js";

export function createController({ createWorker, nextShape, onShape, onFade }, { scene, now, raf, reducedMotion }) {
  let timeline = createTimeline();
  let active = true;
  let disposed = false;
  let settled = false; // the host asked for the ball alone
  let ballOnly = false; // this device is too slow for goo
  let still = reducedMotion.matches;

  let cancelFrame = null;
  let last = null; // when the last frame began; null after a pause
  let time = 0;
  let shown = null; // the shape the scene has
  let saidName = null;
  // What came while inactive, put off until active again: a resize, which clears the
  // canvas, and under reduced motion anything else that needs a draw.
  let resizePending = false;
  let redrawPending = false;
  const growCost = { ms: 0, frames: 0 };

  let loading = false; // from asking for a shape until it is ready or has failed
  let noMore = false; // nextShape() answered null, or the worker keeps failing
  let askAfter = 0;
  let load = 0; // counts up to drop whatever is loading
  let prepared = null; // a shape the timeline has not taken yet
  let waking = null; // resolves when active again; what a load waits for

  let worker = null;
  let job = null; // the one preparation in the worker: { id, resolve, reject }
  let jobs = 0;
  let workerFailures = 0; // since its last answer

  let becoming = null; // become()'s { promise, resolve, calledAt, preparing }
  let finishing = null; // finish()'s { promise, resolve }
  let fading = false;
  let saidFade = false;

  // ---- frames

  const running = () => active && !disposed && (!still || fading);

  function schedule() {
    if (running()) cancelFrame ??= raf(frame);
  }

  function stopFrames() {
    cancelFrame?.();
    cancelFrame = null;
    last = null;
  }

  function frame() {
    cancelFrame = null;
    schedule(); // first, so that a throw below does not end the animation
    const began = now();
    const dt = last === null ? 0 : (began - last) / 1000;
    last = began;
    if (!still) time += Math.min(dt, MAX_DT);
    if (becoming?.preparing && began - becoming.calledAt > LIMITS.prepareMs) fade();
    const state = timeline.step(dt);
    timeGrow(state.phase, show(state));
    if (state.phase === "done") return end(fading ? "faded" : "became");
    if (state.wantsShape && !still) supply();
    say(state.name);
    // Last: a host may throw or dispose in it. The first of a fade's frames is never
    // its last, since a step is shorter than a fade.
    if (state.opacity < 1 && !saidFade && !disposed) {
      saidFade = true;
      onFade?.();
    }
  }

  // Draws a state and returns how long that took, in ms.
  function show(state) {
    if (state.shape !== shown) scene.setShape(shown = state.shape);
    const began = now();
    scene.draw({ ...state, time, still });
    return now() - began;
  }

  // Draws the current moment again.
  const redraw = () => show(timeline.step(0));

  // Shows a change from outside the animation: at once where no frame is coming.
  function changed() {
    if (disposed || running()) return;
    if (active) redraw();
    else redrawPending = still;
  }

  // After a Grow that was too slow, the shape goes on but no other follows it.
  function timeGrow(phase, ms) {
    if (phase === "grow") {
      growCost.ms += ms;
      growCost.frames++;
      return;
    }
    if (phase === "color" && growCost.ms > LIMITS.frameMs * growCost.frames) {
      ballOnly = true;
      timeline.setBallOnly();
      stopLoading();
      dropWorker(); // nothing will need it again
    }
    growCost.ms = growCost.frames = 0;
  }

  function say(name) {
    if (name === saidName) return;
    saidName = name;
    onShape?.(name);
  }

  // ---- shapes

  function supply() {
    if (prepared) {
      timeline.offer(prepared);
      prepared = null;
    } else if (!loading && !noMore && now() >= askAfter) loadShape();
  }

  async function loadShape() {
    const mine = load;
    const dropped = () => disposed || mine !== load;
    // Nothing is decoded or prepared while inactive.
    const goOn = async () => {
      while (!active) await (waking ??= deferred()).promise;
      return !dropped();
    };
    loading = true;
    try {
      const next = await nextShape();
      if (dropped()) return;
      if (next === null) {
        noMore = true;
        return;
      }
      if (!await goOn()) return;
      const meshes = await previewMeshes(next.glb);
      if (!await goOn()) return;
      const shape = await prepare(meshes);
      if (!dropped()) prepared = { ...shape, name: next.name };
    } catch {
      // A shape that fails is skipped.
      if (!dropped()) askAfter = now() + SECONDS.retry * 1000;
    } finally {
      if (!dropped()) loading = false; // else another may be loading by now
    }
  }

  // Whatever is loading is dropped, even a nextShape() that never answers.
  function stopLoading() {
    load++;
    loading = false;
    prepared = null;
    if (job) dropWorker();
  }

  // ---- the worker

  async function prepare(meshes) {
    const mine = job = { id: ++jobs, ...deferred() };
    try {
      worker ??= startWorker();
      // Copied, not transferred: a target's arrays belong to the live viewer.
      worker.postMessage({
        id: mine.id,
        meshes: meshes.map(({ positions, normals, indices, color, metalness, roughness }) => ({ positions, normals, indices, color, metalness, roughness })),
      });
      return await mine.promise;
    } finally {
      if (job === mine) job = null; // else another has begun since this one was stopped
    }
  }

  function startWorker() {
    let started;
    try {
      started = createWorker();
    } catch (error) {
      countFailure();
      throw error;
    }
    started.onmessage = ({ data }) => {
      if (started !== worker) return;
      workerFailures = 0; // it works, even if it could not prepare this one
      if (data.id !== job?.id) return;
      if (data.shape) job.resolve(data.shape);
      else job.reject(new Error(data.error));
    };
    started.onerror = started.onmessageerror = () => {
      if (started !== worker) return;
      countFailure();
      dropWorker();
    };
    return started;
  }

  function countFailure() {
    if (++workerFailures >= WORKER_FAILURES) noMore = true;
  }

  function dropWorker() {
    worker?.terminate();
    worker = null;
    job?.reject(new Error("morph: preparation stopped"));
  }

  // ---- endings

  function fade() {
    if (fading) return;
    fading = true;
    scene.releaseLook();
    if (becoming) becoming.preparing = false;
    stopLoading();
    timeline.finish();
    schedule();
  }

  function end(result) {
    dispose();
    becoming?.resolve(result);
    finishing?.resolve();
  }

  function become(target) {
    if (becoming) return becoming.promise;
    if (disposed) return Promise.resolve("faded");
    // These two lines throw for a malformed target, so they come before anything changes.
    checkView(target);
    const tooMuch = triangles(target.meshes) > LIMITS.triangles;
    becoming = { ...deferred(), calledAt: now(), preparing: false };
    if (fading) return becoming.promise;
    if (still || ballOnly || tooMuch) {
      fade();
      return becoming.promise;
    }
    scene.releaseLook(); // the ending takes the view from here to the live viewer's
    stopLoading();
    timeline.settle();
    becoming.preparing = true;
    prepare(target.meshes).then((shape) => {
      if (disposed || fading) return;
      if (now() - becoming.calledAt > LIMITS.prepareMs) return fade();
      becoming.preparing = false;
      scene.setTarget(target);
      timeline.become(shape);
    }).catch(() => { if (!disposed) fade(); });
    return becoming.promise;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopFrames();
    stopLoading();
    dropWorker();
    reducedMotion.removeEventListener("change", onMotionChange);
    scene.dispose();
  }

  // ---- what the host calls

  function settle() {
    if (disposed || becoming || fading) return;
    settled = true;
    stopLoading();
    timeline.settle();
  }

  function setActive(on) {
    if (disposed || on === active) return;
    active = on;
    if (!on) return stopFrames();
    waking?.resolve();
    waking = null;
    if (resizePending) scene.resize();
    if (resizePending || redrawPending) redraw();
    resizePending = redrawPending = false;
    schedule();
  }

  function onMotionChange() {
    if (disposed || reducedMotion.matches === still) return;
    still = reducedMotion.matches;
    if (!still) return schedule();
    if (becoming) fade();
    if (fading) return;
    stopFrames();
    stopLoading();
    timeline = createTimeline();
    if (ballOnly) timeline.setBallOnly();
    if (settled) timeline.settle();
    if (active) redraw();
    else redrawPending = true;
    say(null);
  }
  reducedMotion.addEventListener("change", onMotionChange);
  schedule();

  return {
    setActive,
    setArea(rect) {
      if (disposed) return;
      scene.setArea(rect);
      changed();
    },
    // Not public: the person moved the view.
    look: changed,
    // Not public: the host's element changed size. Resizing clears the canvas, so
    // it is drawn again at once.
    resize() {
      if (disposed) return;
      if (!active) { resizePending = true; return; }
      scene.resize();
      redraw();
    },
    settle,
    resume() {
      if (disposed || becoming || fading) return;
      settled = false;
      timeline.resume();
    },
    become,
    finish() {
      if (finishing) return finishing.promise;
      if (disposed) return Promise.resolve();
      finishing = deferred();
      fade();
      return finishing.promise;
    },
    dispose() {
      end("faded");
    },
  };
}

function deferred() {
  const out = {};
  out.promise = new Promise((resolve, reject) => { out.resolve = resolve; out.reject = reject; });
  return out;
}

// A preview file's meshes, in the colors and finish the CAD viewer gives them. Throws for one
// that should be skipped.
async function previewMeshes(glb) {
  if (glb.byteLength > LIMITS.bytes) throw new Error("morph: preview too large");
  const { meshes } = await decodePreviewGlb(glb);
  if (!meshes.length || triangles(meshes) > LIMITS.triangles) throw new Error("morph: nothing to show, or too much");
  return meshes.map((mesh) => ({ ...mesh, ...cadAppearance(mesh.display) }));
}

// A target the scene could not draw from would otherwise throw on every frame of the ending.
function checkView(target) {
  for (const key of ["matrix", "view", "projection"]) {
    const numbers = target[key];
    if (numbers?.length !== 16 || !Array.from(numbers).every(Number.isFinite)) throw new TypeError(`morph: target.${key} must be 16 numbers`);
  }
  const { left, top, width, height } = target.rect ?? {};
  if (![left, top, width, height].every(Number.isFinite)) throw new TypeError("morph: target.rect must be { left, top, width, height }");
}

const triangles = (meshes) => meshes.reduce((sum, { positions, indices }) => sum + (indices ?? positions).length / (indices ? 3 : 9), 0);
