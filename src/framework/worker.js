// Worker runtime shared by every part. The host spawns this entry twice, named
// "manifold" (preview + STL) and "occt" (STEP), via the Worker `name` option.
// Each instance lazily imports only its own backend, so OCCT's ~23 MB WASM loads
// only in the worker that needs it, and only on first use.
//
// runWorker() returns a rebind handle — { setPart(newPart) } — so a host that
// swaps parts (an embedder, the cloud runner) can keep this worker and its warm
// kernel instead of tearing it down. The rebind contract (what setPart
// guarantees about epochs, cache sweeps, and the re-posted ready) is normative
// in docs/KERNEL-CONTRACT.md.
import { handle } from "./jobs.js";
// The native core's status (core/core-status.js): a host's worker entry
// subscribes here to count fallbacks. That module carries no WebAssembly, so
// re-exporting it costs a worker nothing at boot.
export { coreStatus, onCoreFallback, CORE_FALLBACK_REASONS } from "./core/core-status.js";
import { lintPart } from "../lint.js";
import { cachedVectorDocs } from "./vectors.js";
import { describeKernelThrow } from "./kernel-error.js";

async function manifoldKernels(fieldCache) {
  const [{ default: Module }, { createManifoldKernel }] = await Promise.all([
    import("manifold-3d"),
    import("./geometry/manifold-backend.js"),
  ]);
  const wasm = await Module();
  wasm.setup();
  return {
    preview: createManifoldKernel(wasm, { quality: "preview", fieldCache }), // fast interactive view
    print: createManifoldKernel(wasm, { quality: "print" }),     // high-res STL export
  };
}

// Jobs that build every selected sub-part again at export quality. Before one runs,
// the worker drops its kernels' display caches (dropCache): the cache's retained
// solids and the export's build share one WASM heap, and on a very large part the
// display build alone held ~1.75 GB — on a phone, enough that exporting three of a
// 105-plate forge's plates ran out of heap (feedback #212). The cost is one cold
// display build after an export; exports are rare and deliberate, a failed one
// costs the user the whole job.
const EXPORT_JOBS = new Set(["export-stl", "export-step", "export-3mf", "export-bundle", "export-kit", "mesh-subparts"]);

async function occtKernel() {
  const [{ default: opencascade }, wasmUrlMod, replicad, { createOcctKernel }] = await Promise.all([
    import("replicad-opencascadejs"),
    import("replicad-opencascadejs/wasm?url"),
    import("replicad"),
    import("./geometry/occt-backend.js"),
  ]);
  const OC = await opencascade({ locateFile: () => wasmUrlMod.default });
  replicad.setOC(OC);
  return createOcctKernel(replicad);
}

// `opts.jobs` — host-registered job handlers, `{ <type>: (kernel, part, msg, post,
// ctx) => … }` (see jobs.js's HOST JOBS comment). A message type no built-in claims
// goes to the matching handler; apps with nothing to add simply omit it.
export function runWorker(part, opts = {}) {
  const backend = self.name === "occt" ? "occt" : "manifold";
  let manifold = null; // { preview, print }
  let occt = null;
  let booting = null;
  let current = part; // rebindable via the returned handle's setPart()
  let epoch = 0;      // bumped per incoming generate and per setPart
  const queue = [];   // { data, part, epoch } — jobs run against the part current at arrival
  let pumping = false;
  const importMeshes = new Map(); // name → {digest, positions, indices} — primed by the host for STEP-on-manifold

  // One boot at a time, and a FAILED boot is forgotten: the next job boots again.
  // The WASM fetch behind a boot can be cut off mid-download ("WebAssembly
  // compilation aborted: Network error: …"), and a worker that kept the rejected
  // promise failed every later job with that same error, so no retry could ever
  // help (feedback #222).
  function boot(start) {
    const attempt = start().catch((e) => {
      if (booting === attempt) booting = null;
      throw e;
    });
    booting = attempt;
    return attempt;
  }
  const bootManifold = () => manifoldKernels(opts.fieldCache === true).then((m) => { manifold = m; });

  // Manifold is cheap to boot — bring it up eagerly and signal readiness.
  if (backend === "manifold") {
    // Ready is posted whether or not the eager boot worked: a host that gates its
    // first generate on this worker alone would otherwise wait forever on a failed
    // boot. That generate boots again and reports a failure through the pump's
    // error boundary.
    boot(bootManifold).then(
      () => postMessage({ type: "ready" }),
      () => postMessage({ type: "ready" }),
    );
  } else {
    // OCCT boots lazily (its ~23 MB WASM loads on the first job), but the worker can
    // accept jobs as soon as its module graph is up — messages queue in the port.
    // EVERY worker must post ready: mount gates the first generate on it, so if only
    // the manifold worker signalled, boot would silently depend on the manifold
    // worker always being spawned alongside this one.
    postMessage({ type: "ready" });
  }

  async function kernelFor(data) {
    if (backend === "manifold") {
      // A job can arrive while the eager boot is still running, and mount's first
      // generate always does: its gate opens on the first ready from EITHER worker,
      // and the occt worker's comes at once. That boot failing was nobody's attempt
      // on this job's behalf, so wait it out and try once more; only then does the job
      // fail. Nothing else can be in flight here, since the pump runs one job at a time.
      if (!manifold && booting) await booting.catch(() => {});
      if (!manifold) await (booting ?? boot(bootManifold));
      // The sender declares the job's mesh quality; the worker knows nothing about
      // job-type semantics (mount marks STL/3MF exports quality:"print").
      return data.quality === "print" ? manifold.print : manifold.preview;
    }
    if (!occt) {
      // Feedback during cold boot — and CORRELATED, because for a Manifold-previewed
      // part this boot IS the STEP export: backendForFormat pins STEP to OCCT, so the
      // export is the session's first OCCT job and pays the whole ~23 MB WASM load.
      // export-controller claims replies by jobId, so an unstamped message here is
      // dropped and a headless exportParts() caller shows no progress at all for the
      // one phase that can outlast its timeout. Jobs with no jobId (the in-page export
      // buttons) stay unstamped, so their progress still reaches mount's own busy
      // indicator instead of an export controller that has nothing pending.
      postMessage({ type: "progress", phase: "loading exact kernel", ...(data.jobId != null ? { jobId: data.jobId } : {}) });
      await (booting ?? boot(() => occtKernel().then((k) => { occt = k; })));
    }
    return occt;
  }

  // Serial pump: exactly one job at a time. Jobs yield between sub-parts
  // (jobs.js) so newer messages can enqueue — without this queue two handle()
  // calls could interleave on the same kernel.
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        // Error boundary around the whole body. handle() reports build failures itself,
        // but kernelFor can reject — a WASM asset that 404s, an OOM during boot — and an
        // escaping rejection would kill the pump: this job AND everything queued behind
        // it would be dropped with no reply at all, leaving the host waiting on a message
        // that never comes until its own timeout fires.
        let kernel = null;
        try {
          // A generate superseded while it sat in the queue never builds at all.
          if (job.epoch !== null && job.epoch !== epoch) continue;
          kernel = await kernelFor(job.data);
          if (EXPORT_JOBS.has(job.data?.type)) {
            manifold?.preview.dropCache?.();
            manifold?.print.dropCache?.();
            occt?.dropCache?.();
          }
          // handle() declares each message's transferables (the big binary buffers).
          const post = (m, transfer = []) => postMessage(m, transfer);
          if (job.epoch === null) { await handle(kernel, job.part, job.data, post, { importMeshes, jobs: opts.jobs }); continue; }
          const isStale = () => job.epoch !== epoch;
          // Post gate. The boundary check cannot catch a generate that goes stale during
          // its FINAL sub-part — there is no boundary after it — nor a single-sub-part
          // generate that goes stale once dequeued. Both would otherwise post the OLD
          // part's meshes after a rebind. Downgrading them to `superseded` keeps the
          // contract simple: a `meshes` post is current as of the moment it is posted.
          // A progressive batch or a provisional stage (two-stage delivery) that went
          // stale is simply dropped: the job's own final reply (or its superseded)
          // still settles the cycle.
          const gated = (m, transfer = []) => {
            if ((m.type === "meshes-partial" || m.type === "meshes-provisional") && isStale()) return;
            if (m.type === "meshes" && isStale()) return post({ type: "superseded" });
            post(m, transfer);
          };
          await handle(kernel, job.part, job.data, gated, { isStale, importMeshes, jobs: opts.jobs });
        } catch (thrown) {
          // Same shape jobs.js posts for a failed build, so hosts need no new branch.
          // Carry the job's jobId when it has one (capture/export are correlated by it):
          // a boot failure hitting kernelFor here must reach the right controller, or a
          // correlated caller (captureView, exportParts) would hang instead of settling.
          // An uncaught C++ exception out of the kernel (a WebAssembly.Exception with
          // no message) is given words here too, exactly as jobs.js does for a build.
          const err = describeKernelThrow(thrown, { evidence: kernel?._throwEvidence?.(thrown) });
          const jobId = job.data?.jobId;
          postMessage({ type: "error", message: String(err?.message || err), ...(jobId != null ? { jobId } : {}) });
        }
      }
    } finally {
      pumping = false;
    }
  }

  self.onmessage = (e) => {
    // STEP-on-Manifold crossover: the host primes this worker's importMeshes before
    // (or interleaved with) a generate, so a build's k.import(name) that needs
    // pre-tessellated triangles finds them without touching the kernel — no queueing,
    // no epoch bump, answered on the worker's own turn like the lint intercept below.
    if (e.data?.type === "prime-imports") {
      for (const [name, m] of Object.entries(e.data.meshes)) importMeshes.set(name, m);
      return;
    }
    // Lint is geometry-free by construction, so answer it before touching — or
    // booting — a kernel. handle() in jobs.js takes an already-booted kernel, and
    // the pump awaits that boot, so routing lint through the queue would drag in
    // OCCT's ~23 MB WASM to run a check that never calls the kernel at all.
    if (e.data?.type === "lint") {
      // `vectorDocs` is what the two document-dependent vector rules need —
      // vector-size-missing (does this file's `units` require a size?) and
      // vector-unknown-shape (does it declare that shape name?). Without it both
      // stay silent, which is how they are designed to degrade.
      //
      // CACHED ONLY, and deliberately so. This handler must stay synchronous:
      // lint is instant and offline by construction, which is the property that
      // lets a sandbox run it on every keystroke. Awaiting the async resolver
      // here made lint hangable (asset-resolve.js's fetch has no timeout) and
      // made the reply order depend on how fast each part's vectors fetched.
      // cachedVectorDocs reads only bytes that are already resolved and never
      // initiates a fetch, so a hosted sandbox gets both rules as soon as one
      // build has run — the common case — and never waits for them.
      //
      // Guarded even so: lintPart's never-throws contract is worth nothing to a
      // host if the handler around it can throw first and post NOTHING at all —
      // in a real worker that surfaces as `unhandledrejection`, not an `error`
      // event, so a host waiting on a lint-report just waits.
      //
      // Two levels, because they mean different things. The inner one covers a
      // hostile `vectors` (a throwing getter, a Proxy whose ownKeys trap throws):
      // that means "no documents", exactly as if the caller passed none, so the
      // report is the same one lintPart alone would produce. The outer one is the
      // last resort for anything neither of us has thought of.
      let report;
      try {
        let vectorDocs;
        try { vectorDocs = Object.fromEntries(cachedVectorDocs(current?.vectors)); }
        catch { vectorDocs = undefined; }
        report = lintPart(current, { params: e.data.params, vectorDocs });
      } catch (cause) {
        report = {
          ok: false,
          errors: [{
            rule: "lint-context-error",
            severity: "error",
            message: `partforge/lint could not run: ${cause?.message || String(cause)}`,
            hint: "The part or the lint request is too malformed to analyze — make sure `vectors`, `defaults` and `params` are plain, side-effect-free data rather than throwing getters or hostile Proxies.",
            path: "",
          }],
          warnings: [],
          notes: [],
        };
      }
      postMessage({ type: "lint-report", report });
      return;
    }
    // Only generates supersede each other; exports/inspect always run (cancelling
    // a user's export because an edit landed would be wrong).
    const supersedes = e.data?.type === "generate";
    if (supersedes) epoch++;
    queue.push({ data: e.data, part: current, epoch: supersedes ? epoch : null });
    void pump();
  };

  return {
    // Rebind contract (docs/KERNEL-CONTRACT.md): swap the part, cancel stale
    // builds, sweep idle cache partitions, and re-post ready so a remounting
    // host gates its first generate exactly as on a fresh worker.
    //
    // Never runs mid-bracket, so the sweep is always safe: setPart runs
    // synchronously on the worker's own turn, and jobs.js opens and closes each
    // sub-part's beginSubPart/endSubPart bracket inside a single synchronous
    // turn (its only awaits are between sub-parts). The serial pump keeps at
    // most one handle() in flight, so there is no second bracket to land in
    // either. An in-flight generate sees the bumped epoch at its next sub-part
    // boundary and stops there.
    setPart(newPart) {
      current = newPart;
      epoch++;
      manifold?.preview._sampleCache?.fields?.clear();
      manifold?.preview.sweepCache?.();
      manifold?.print.sweepCache?.();
      occt?.sweepCache?.();
      postMessage({ type: "ready" });
    },
  };
}
