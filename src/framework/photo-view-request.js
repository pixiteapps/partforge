// The main thread's side of `runtime.photoView`: one `photo-view` worker job per request,
// off the regen loop like captureView's (capture-build.js, whose ids and dispose these
// follow). The answer is the oracle's photoView result, or `{ ok: false, error }`: a request
// always resolves. Pure: no DOM, no worker; `send` is injected.

const CLOSED = { ok: false, error: "the viewer was closed" };

const NO_KERNEL = { ok: false, error: "neither geometry kernel can build this view of the part" };
const MIXED = { ok: false, error: "this view mixes pieces that need the exact kernel, such as a STEP import or a shell, with pieces the exact kernel cannot build, such as a k.implicit or k.subdiv body or an STL import. A photo view is built by one kernel, so it can draw only a view that does not mix them" };

// Every refusal of the exact kernel to build a mesh-only piece speaks of `meta.backend`
// (occt-backend.js, imports.js). That is no help after a resend: the mesh kernel has already
// said that it cannot build the view.
const refusedByExact = (error) => typeof error === "string" && error.includes("meta.backend");

// `photo-<b>-<n>`: <b> numbers the channels this module has made, so a late reply on a
// worker the host kept across mounts cannot settle the next mount's request.
let channels = 0;
const JOB_ID = /^photo-\d+-\d+$/;

const isBytes = (v) => ArrayBuffer.isView(v) || v instanceof ArrayBuffer;
const bytesOf = (v) => (ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v));

/** Equal by value: a custom control holds a JSON value, and an asset control may hold bytes. */
function same(a, b) {
  if (Object.is(a, b) || a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (isBytes(a) || isBytes(b)) {
    if (!isBytes(a) || !isBytes(b)) return false;
    const [x, y] = [bytesOf(a), bytesOf(b)];
    return x.length === y.length && x.every((byte, i) => byte === y[i]);
  }
  const keys = Object.keys(a);
  return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(b).length
    && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** Whether any parameter the part declares has another value in `params` than in its `defaults`. */
export const paramsDiffer = (defaults, params) =>
  Object.keys(defaults ?? {}).some((key) => !same(defaults[key], params[key]));

/**
 * `send(msg, backend)` posts a job, `backendFor()` names the worker to ask first, and
 * `liveDiffers()` says whether the user's sliders are away from the defaults a photo view is
 * drawn at, read when the answer arrives.
 */
export function createPhotoViewRequest({ send, backendFor, liveDiffers }) {
  const channel = ++channels;
  let nextId = 1;
  let disposed = false;
  const pending = new Map(); // jobId -> { request, backend, resent, resolve }; `backend` is the worker asked last

  function post(jobId, job) {
    try {
      job.backend ??= backendFor();
      send({ type: "photo-view", jobId, request: job.request }, job.backend);
    } catch (e) {
      settle(jobId, { ok: false, error: `the photo view could not be asked for: ${String(e?.message || e)}` });
    }
  }

  function settle(jobId, answer) {
    const { resolve } = pending.get(jobId);
    pending.delete(jobId);
    resolve(answer);
  }

  function request(asked) {
    if (disposed) return Promise.resolve({ ...CLOSED }); // the workers are gone: a send would never be answered
    const jobId = `photo-${channel}-${nextId++}`;
    return new Promise((resolve) => {
      const job = { request: asked, backend: null, resent: false, resolve };
      pending.set(jobId, job);
      post(jobId, job);
    });
  }

  // True for every message about a photo view, a disposed mount's late one included, so none
  // reaches mount's switch, which would read an "error" as a failed build.
  function handleMessage(data) {
    const jobId = data?.jobId;
    const job = pending.get(jobId);
    if (!job) return typeof jobId === "string" && JOB_ID.test(jobId);
    if (data.type === "photo-view-report") {
      const { type: _type, jobId: _jobId, ...answer } = data;
      if (job.resent && !answer.ok && refusedByExact(answer.error)) settle(jobId, { ...MIXED });
      else settle(jobId, answer.ok && liveDiffers() ? { ...answer, liveDiffers: true } : answer);
    } else if (data.type === "needs-occt" || data.type === "needs-import-mesh") {
      // The mesh kernel lacks a STEP import's triangles until a live build has asked for them,
      // which may be never. The exact kernel reads the file itself.
      if (job.backend === "occt") settle(jobId, { ...NO_KERNEL });
      else {
        job.backend = "occt";
        job.resent = true;
        post(jobId, job);
      }
    } else if (data.type === "error") {
      settle(jobId, { ok: false, error: data.message });
    }
    return true; // progress included: this job shows no busy state, so nothing would clear one
  }

  function dispose() {
    disposed = true;
    for (const jobId of [...pending.keys()]) settle(jobId, { ...CLOSED });
  }

  return { request, handleMessage, dispose };
}
