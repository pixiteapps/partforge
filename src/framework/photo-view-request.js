// The main thread's side of `runtime.photoView`: one `photo-view` worker job per request,
// off the regen loop like captureView's (capture-build.js, whose ids and dispose these
// follow). The answer is the oracle's photoView result, or `{ ok: false, error }`: a request
// always resolves. Pure: no DOM, no worker; `send` is injected.

const CLOSED = { ok: false, error: "the viewer was closed" };

const NO_KERNEL = { ok: false, error: "neither geometry kernel can build this view of the part" };

// How the exact kernel refuses a piece that only the mesh kernel builds (occt-backend.js,
// imports.js). Any other failure there is about the piece itself, and passes on as it is.
const MESH_ONLY = /OCCT cannot build k\.(implicit|subdiv|mesh)|STL\/3MF imports need the Manifold backend/;

/**
 * The answer for a view the mesh kernel passed on (`needs` is how) and the exact kernel refused.
 * Its words are left out when they advise a `meta.backend`: neither one builds this view.
 */
function mixedKernels(needs, refusal) {
  const parts = ["this view mixes pieces that need the exact kernel, such as a STEP import, a shell or a fillet or chamfer the mesh kernel cannot make, with pieces the exact kernel cannot build, such as a k.implicit, k.subdiv or k.mesh body or an STL or 3MF import. A photo view is built by one kernel, so it can draw only a view that does not mix them."];
  // A live build has a STEP import turned into triangles, and then the mesh kernel can use it.
  if (needs === "needs-import-mesh") parts.push("If the STEP import is the only piece that needs the exact kernel, show this view on screen once and ask again: the mesh kernel can use the import after that.");
  if (!refusal.includes("meta.backend")) parts.push(`The exact kernel's words: ${refusal}`);
  return { ok: false, error: parts.join(" ") };
}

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
  const pending = new Map(); // jobId -> { request, backend, needs, resolve }: the worker asked last, and why it was asked if not first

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
      const job = { request: asked, backend: null, needs: null, resolve };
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
      if (job.needs && !answer.ok && MESH_ONLY.test(answer.error)) settle(jobId, mixedKernels(job.needs, answer.error));
      else settle(jobId, answer.ok && liveDiffers() ? { ...answer, liveDiffers: true } : answer);
    } else if (data.type === "needs-occt" || data.type === "needs-import-mesh") {
      // The mesh kernel lacks a STEP import's triangles until a live build has asked for them,
      // which may be never. The exact kernel reads the file itself.
      if (job.backend === "occt") settle(jobId, { ...NO_KERNEL });
      else {
        job.backend = "occt";
        job.needs = data.type;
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
