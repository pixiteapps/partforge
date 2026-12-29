// The worker's job protocol. The pure part model it runs over — viewSubParts /
// exportSubParts / resolveParams / buildPosed — lives in part-model.js, a leaf, so
// the oracle and the collision check can share it without importing this async,
// kernel-bound module back.
import { selectExportable } from "./export-select.js";
import { buildStlFiles, buildStepFile, build3mfFile, exportPieceError } from "./export-models.js";
import { fontControlAllows, fontSourceAllowed, isNoFontSource } from "./font-source.js";
import { fontsFor, resolveFonts, forgetFontSource } from "./fonts.js";
import { normalizeOpentype, parseFont } from "./geometry/opentype-interop.js";
import { imageControlAllows, imageSourceAllowed, isNoImageSource } from "./image-source.js";
import { imagesFor, ensureImages } from "./images.js";
import { dataFor, ensureData, releaseData, setDataSources } from "./data.js";
import { describeKernelThrow } from "./kernel-error.js";
import { ensureImports, resolveImports } from "./imports.js";
import { safeName } from "./safe-name.js";
import { vectorControlAllows, vectorSourceAllowed, isNoVectorSource } from "./vector-source.js";
import { vectorsFor, ensureVectors } from "./vectors.js";
import { exportSubParts, resolveParamsAttributed, recordedParams, buildPosed } from "./part-model.js";
import { newReadSink, expandReads, orderedReads } from "./read-recorder.js";
import { nudgeAttribution } from "./derive-nudge.js";
import { createProvenance, provenanceKernel } from "./geometry/provenance.js";
import { controlNodes } from "./panel/model.js";
import { desugar } from "./panel/legacy.js";
import { probeSubPartPose } from "./pose-probe-core.js";
import { concatMeshPayloads } from "./geometry/mesh-concat.js";
import { NEEDS_FULL_CORE, setFullCoreRequired } from "./core/core-status.js";
import { NEEDS_MESH_FIELD } from "./geometry/implicit/mesh-field-slot.js";
import { isJobLoopError } from "./job-errors.js";
import { withNamedDisplay } from "./materials/named-display.js";

export const FONT_SOURCE_CACHE_MAX = 4;

// The oracle loads LAZILY, per job family, never at worker boot. It is the largest
// JS payload in the worker's graph (measure/verify/build and silhouette/match), and
// only the `inspect`, `ranges`, `fit` and `photo-view` jobs run any of it — the generate/export hot path touches none.
// Each family below is a literal dynamic import(), which Vite splits into its own
// chunk under `worker.format: "es"` (this repo's config and partforge-cloud's both),
// so a user who never runs an oracle job never downloads or parses one. The module
// loader caches the namespace after the first await, so repeat jobs pay a
// resolved-promise tick, not a re-fetch.
// test/worker-layering.test.js's eager-closure guard holds this in place.
const loadInspect = () => Promise.all([
  import("./oracle/build.js"),
  import("./oracle/measure.js"),
  import("./oracle/verify.js"),
  import("./oracle/changes.js"),
]);

// The profile drawer loads the same way, on the first inspect that asks for drawings
// (`profileDrawings: true`): an inspect without the option never pays for it.
const loadProfileDraw = () => import("./oracle/profile-draw/index.js");

// The slider-range sweep loads the same way, on the first `ranges` job.
const loadRanges = () => import("./oracle/ranges.js");

/** A `ranges` job's time when the message names none, in ms. */
export const RANGES_BUDGET_MS = 45000;
/** The most time a `ranges` job may ask for, in ms. */
export const RANGES_BUDGET_MAX_MS = 120000;
/** The most a `ranges` job's `random` and `ends` may be: the whole pose list is made before the first build. */
export const RANGES_COUNT_MAX = 1000;
const RANGES_BUDGET_MIN_MS = 1000;
const rangesBudget = (ms) => (Number.isFinite(ms)
  ? Math.min(RANGES_BUDGET_MAX_MS, Math.max(RANGES_BUDGET_MIN_MS, ms))
  : RANGES_BUDGET_MS);

// The photo fit loads the same way, on the first `fit` job. Its default time is the fit's own.
const loadFit = () => import("./oracle/fit.js");

/** The most time a `fit` job may ask for, in ms. */
export const FIT_BUDGET_MAX_MS = 60000;

// The photo view loads the same way, on the first `photo-view` job, and the CPU renderer with it.
const loadPhotoView = () => import("./oracle/photo-view.js");

const countOr = (n, fallback) => (Number.isInteger(n) && n >= 0 ? n : fallback);

// `profileDrawings: true` on an inspect: measure() captured the profile probes as sheets
// (`profileSheets`); draw them and ship the drawings in their place, in the measure block
// beside `profileDrawingsSkipped`. The raw sheets never leave the worker. A drawing failure
// costs only the drawings: the report ships without `profileDrawings`, every sheet's probe
// named in `profileDrawingsSkipped`.
async function attachProfileDrawings(report) {
  const { profileSheets, ...rest } = report.measure;
  if (!profileSheets) return;
  try {
    const { drawProfileSheets } = await loadProfileDraw();
    const profileDrawings = await drawProfileSheets(profileSheets);
    // A sheet the drawer leaves out (bounds it cannot place) is named like any other.
    const drawn = new Set(profileDrawings.map((d) => d.probe));
    const undrawn = profileSheets.map((s) => s.probe).filter((p) => !drawn.has(p));
    report.measure = { ...rest, profileDrawings,
      ...(undrawn.length ? { profileDrawingsSkipped: [...(rest.profileDrawingsSkipped ?? []), ...undrawn] } : {}) };
  } catch {
    report.measure = { ...rest, profileDrawingsSkipped: [...(rest.profileDrawingsSkipped ?? []), ...profileSheets.map((s) => s.probe)] };
  }
}

// The change tracker's baseline lives for the worker's lifetime (a tab, a headless
// pool member) — one per worker, not per job, so an `inspect` can diff against the
// PREVIOUS one under the same `changesKey`. Created lazily on first use so a
// session that never passes `changesKey` never allocates it.
let changeTracker = null;

// The cut & print kit loads the same way, on the first export-bundle job: its writers,
// layout and README (export/*) and the process exporters behind them are dead weight to
// a session that never downloads a kit. test/worker-layering.test.js keeps every one of
// them out of worker boot, and test/kit-layering.test.js keeps the kit off ./oracle/*.
const loadBundle = () => import("./export/bundle.js");
// The kit as entries (export-kit), lazily the same way.
const loadKit = () => import("./export/kit/build.js");

// HOST JOBS — the extension seam. A host registers its own job types with
// `runWorker(part, { jobs: { <type>: handler } })`, threaded here as `opts.jobs`, and
// a message whose type matches no built-in below is handed to that handler with the
// live kernel, the current part, the message and the poster. This is how a host adds
// a capability the open framework does not ship — partforge-cloud's semantic
// mesh-oracle describe job lives entirely in its own closed package and arrives here
// as one of these — without this repo naming it, importing it, or knowing its message
// shapes. Built-ins win a name clash (a host cannot redefine `generate`); a type with
// no handler at all is ignored, as unknown types always were. A handler's throw is
// posted as the ordinary `{type: "error"}` any failed job posts.

// Handle one geometry job, posting results/progress via `post(msg, transfer?)`.
// Backend-agnostic and part-agnostic: every part specific comes through `part`.
//   { type:"generate", subparts, view, params, cacheBudget?, progressive? } → { type:"meshes", meshes, ms }
//       progressive: true also posts { type:"meshes-partial", meshes } batches while it
//       builds; the final `meshes` then carries only the sub-parts no batch did
//   { type:"export-stl", view, params }         → { type:"download-parts", ext, mime, parts }
//   { type:"export-step", view, params }        → { type:"download", data, filename, mime }
//   { type:"export-bundle", view, params, parts, options }
//                                               → { type:"download", data, filename, mime }  (the cut & print kit, a ZIP)
//   { type:"export-kit", view, params, sections, sets, name, quality }
//                                               → { type:"kit", name, entries: [{ path, kind, data }] }  (each data transferred)
//   { type:"ranges", view?, random?, seed?, ends?, budgetMs? }
//                                               → { type:"ranges-report", view, poses, built, failed, faces, strata, stopped? }
//                                                 (the poses that do not build; `partforge measure --ranges`)
//   { type:"fit", photos, params?, budgetMs? }  → { type:"fit-report", values, photos, rmsPx, iterations, stopped? }
//                                                 or { type:"fit-report", error }
//                                                 (the `part.fit` sliders nearest to points on photos; builds nothing)
//   { type:"photo-view", request }              → { type:"photo-view-report", ok, ... }
//                                                 (partforge/oracle's photoView: the part from a photo's camera)
// A generate also accepts `opts.isStale` — a caller-supplied predicate checked at each
// sub-part boundary — and answers { type:"superseded" } instead of `meshes` when it
// stops early (a build that ended without meshes, not an error; see KERNEL-CONTRACT.md).
// Each result branch declares its own transferables (the big binary buffers,
// zero-copy across the worker boundary) right where the buffers are created —
// so a new job type can't silently regress to structured-cloning its payload.
// Progress is posted as { type:"progress", phase }. Export builds thread the
// progress callback into build() so a part's own per-feature progress surfaces;
// preview generates stay quiet (no callback) to avoid flicker during slider drags.
const bufferOf = (data) => (ArrayBuffer.isView(data) ? data.buffer : data);


// One caller-supplied match target as a reference mask, or null when it is not one we
// can score. Every field here is untrusted wire data, so shape is checked rather than
// assumed — a target the caller got wrong is skipped, never thrown, so one bad entry
// cannot cost the others their scores (or the caller their geometry report).
//   {kind: "profile", rings: [[[x,y], ...], ...]}  — millimetres, so it carries scale
//   {kind: "image",   mask: {data, width, height}} — a photo, so it carries none
function referenceMask(target, rasterizeRingsMask) {
  if (target?.kind === "profile") return Array.isArray(target.rings) ? rasterizeRingsMask(target.rings) : null;
  if (target?.kind === "image") {
    const m = target.mask;
    if (!m?.data || !(m.width > 0) || !(m.height > 0)) return null;
    // mmPerPx is deliberately absent: a photograph has no millimetres, which is what
    // keeps the scale-aware comparison off for an image target no matter what is asked.
    return { data: m.data, width: m.width, height: m.height };
  }
  return null;
}

// Score the part's six canonical silhouettes against each match target.
// `built` is the view's already-built sub-parts — the meshes are JS-owned, so this
// reads correctly after the kernel has been cleaned up.
//
// Total by construction: match scoring is an EXTRA on top of the geometric report, so
// any failure here omits `match` and leaves the report itself intact. A caller who
// asked for a score and got none can ask again; a caller who lost their measurement
// because a mask blew up has lost the thing they actually came for.
//
// The six mesh masks are rasterized ONCE and shared across every target — the targets
// are the cheap side of this (a couple of reference masks), the part is not.
async function scoreMatchTargets(built, targets, onProgress) {
  if (!targets?.length) return null;
  try {
    // Loaded here, past the early return: an inspect with no matchTargets — the
    // common case — never pays for the rasterizer.
    const [{ MATCH_VIEWS, rasterizeMeshMask, rasterizeRingsMask }, { matchViews }] = await Promise.all([
      import("./oracle/silhouette.js"),
      import("./oracle/match.js"),
    ]);
    const meshes = built.map((b) => b.mesh);
    const viewMasks = {};
    for (const view of MATCH_VIEWS) viewMasks[view] = rasterizeMeshMask(meshes, view);

    const out = [];
    for (const target of targets) {
      try {
        const reference = referenceMask(target, rasterizeRingsMask);
        if (!reference) continue;
        // scaleAware is the CALLER's promise that both sides are in millimetres, and
        // this is the caller: rings are mm and the mesh masks carry mmPerPx, so a
        // profile target gets the absolute-size score (`iouScale`, contourDist in mm)
        // while an image target gets the pose-normalized one.
        //
        // fillHoles splits the same way, for a reason read off the other side. An image
        // reference is a photograph, and it arrives HOLE-FILLED: its segmenter closes
        // interior openings so a highlight inside the object does not read as
        // background. The mesh silhouette fills nothing, so compared as they come a
        // spoked face scores BELOW a solid disc against its own photo, and the delta
        // paints every window "missing" — pointing whoever reads it at filling in the
        // openings that were the point of the part. So an image target is compared as
        // outer outlines, both sides filled. A profile's rings are authored geometry
        // whose inner rings mean a real hole, so a profile target keeps scoring them.
        const scoreOpts = { scaleAware: target.kind === "profile", fillHoles: target.kind === "image" };
        const { best, views } = matchViews(viewMasks, reference, scoreOpts);
        if (!best) continue; // nothing scoreable — a dropped target, never a zero score
        const { delta, ...scores } = best;
        // The caller's own label for this target, echoed verbatim when it sent one.
        // Opaque here: a downstream that sends several photographs needs to know
        // which score is whose, and order cannot say — an unscoreable target is
        // dropped above and everything after it shifts.
        const id = typeof target.id === "string" ? { id: target.id } : {};
        out.push({ kind: target.kind, ...id, best: scores, views, delta: { view: best.view, ...delta } });
      } catch (err) {
        onProgress(`match target skipped: ${String(err?.message || err)}`);
      }
    }
    return out.length ? out : null;
  } catch (err) {
    onProgress(`match scoring skipped: ${String(err?.message || err)}`);
    return null;
  }
}

// A progressive generate hands over its built sub-parts at most this often (ms).
const PROGRESSIVE_BATCH_MS = 300;
const transferOf = (meshes) => meshes.flatMap((m) =>
  [m.positions.buffer, m.normals?.buffer, m.indices?.buffer, m.edges?.buffer, m.featureIds?.buffer, m.originIds?.buffer,
    m.bindings?.frameA.buffer, m.bindings?.frameB.buffer, m.bindings?.weight.buffer, m.ties?.cage?.buffer, m.ties?.tri.buffer, m.ties?.w.buffer].filter(Boolean));

// The nudged derive attribution for one generate job (ranks piece keys; never
// gates). Run once per job, lazily, and shared by its sub-parts; null when the
// probe throws.
function nudgedFor(part, p) {
  try {
    const steps = new Map();
    for (const n of controlNodes(desugar(part.parameters))) {
      if ((n.type === "slider" || n.type === "number") && Number.isFinite(n.step)) steps.set(n.key, n.step);
    }
    return nudgeAttribution(part, p, { steps });
  } catch { return null; }
}

// A job runs with the native core's full build REQUIRED (core/core-status.js): the
// first k.implicit call in a worker that has only the base build throws
// NEEDS_FULL_CORE, and the job is run again once the build is loaded — so an organic
// part meshes natively from its first preview, and a part with no k.implicit never
// downloads the engine. A k.implicit `solid` leaf is the same with the mesh field
// builder (geometry/implicit/mesh-field-loader.js), which imports the oracle's BVH: its
// first use throws NEEDS_MESH_FIELD, and the job runs again once the builder is loaded.
// The retry starts the job over (sub-parts already built are cache hits; a staged or
// partial delivery is posted again, which a host applies by sub-part name). At most one
// retry per code: after it the full build is loaded, or its load failed and the JS
// engine answers; the builder has no fallback, so a builder that cannot load fails the
// job, and a second NEEDS_MESH_FIELD is reported as the job's error. loadFullCore never
// rejects; a core module that cannot be imported rejects out of handle() to worker.js's
// error boundary, as it did before the builder.
// A code added here goes in job-errors.js too.
const LOADERS = {
  [NEEDS_FULL_CORE]: async () => { await (await import("./core/core.js")).loadFullCore(); },
  [NEEDS_MESH_FIELD]: async () => { await (await import("./geometry/implicit/mesh-field-loader.js")).loadMeshFieldBuilder(); },
};

export async function handle(kernel, part, msg, post, opts = {}) {
  part = withNamedDisplay(part); // export colours and the kit's material column read the merged look
  const was = setFullCoreRequired(true);
  const retryable = new Set(Object.keys(LOADERS));
  const startedAt = Date.now(); // a ranges or fit job's budget runs from here, across its reruns
  try {
    let code = await runJob(kernel, part, msg, post, opts, retryable, startedAt);
    while (code !== undefined) {
      retryable.delete(code);
      if (code === NEEDS_MESH_FIELD) {
        try { await LOADERS[code](); }
        catch (err) {
          post({ type: "error", message: `implicit: the mesh field builder could not be loaded: ${String(err?.message || err)}`, jobId: msg.jobId });
          return;
        }
      } else await LOADERS[code]();
      code = await runJob(kernel, part, msg, post, opts, retryable, startedAt);
    }
  } finally {
    setFullCoreRequired(was);
  }
}

async function runJob(kernel, part, msg, post, opts, retryable, startedAt) {
  const isStale = opts.isStale ?? (() => false);
  const onProgress = (phase) => post({ type: "progress", phase, jobId: msg.jobId });
  const label = (name) => part.parts[name].label ?? name;
  const exportName = (name) => part.parts[name].export?.name ?? name;

  // Warnings this job raised before any sub-part was built — a refused font
  // source, today. They ride the result's `warnings` (below) rather than only a
  // progress phase, which the next busy chip overwrites milliseconds later: a
  // tampered share link must leave a notice that is still readable once the
  // build has landed. `part: null` because these belong to the job, not to any
  // one sub-part.
  const jobWarnings = [];
  try {
    // Params first: the fonts declaration may be a function of them, and a
    // throwing derive() should surface before a font download rather than
    // after one. Still inside the try, so that throw posts an error the UI can
    // show instead of killing the worker turn silently (an endless spinner).
    //
    // The font-source check runs as resolveParams' sanitize hook, not after it:
    // rewriting p[key] afterwards would leave derive() — and therefore `d`, and
    // therefore the geometry — holding the refused value while build() saw the
    // default.
    const sanitize = (params) => {
      // A param bound to a `type: "font"` control is user input — on a shared
      // link a STRING value is arbitrary attacker-supplied text that
      // `fonts: (p) => …` would turn into a fetch URL. A BYTE value
      // (ArrayBuffer/typed array) always passes fontSourceAllowed regardless of
      // `allow` — see font-source.js's header: it cannot have arrived via a
      // share link (a URL can't carry megabytes), only from the host's own
      // trusted panel (the drop-target path). Refuse out-of-`allow` values back
      // to the part's own default rather than failing the build: a bad link
      // should show the part, not an error page.
      for (const [key, allow] of fontControlAllows(part)) {
        const v = params[key];
        if (isNoFontSource(v) || fontSourceAllowed(v, allow)) continue;
        const message = `font source for "${key}" is not allowed — using the default`;
        onProgress(message);          // the live chip…
        jobWarnings.push({ part: null, message });   // …and the durable record
        params[key] = part.defaults?.[key];
      }
      // Same shape for `type: "image"` controls — a param bound to one is user
      // input, and on a shared link a STRING value is arbitrary attacker text
      // that `images: (p) => …` would turn into a fetch URL. A BYTE value
      // (ArrayBuffer/typed array) always passes imageSourceAllowed regardless of
      // `allow` — see image-source.js's header: it cannot have arrived via a
      // share link (a URL can't carry megabytes), only from the host's own
      // trusted panel (the partforge-cloud sandbox path). Runs in this same
      // sanitize hook, not after resolveParams returns, for the reason the
      // comment above states: rewriting p[key] afterwards would leave derive()
      // — and therefore `d` and the geometry — holding the refused value while
      // build() saw the default.
      for (const [key, allow] of imageControlAllows(part)) {
        const v = params[key];
        if (isNoImageSource(v) || imageSourceAllowed(v, allow)) continue;
        const message = `image source for "${key}" is not allowed — using the default`;
        onProgress(message);
        jobWarnings.push({ part: null, message });
        params[key] = part.defaults?.[key];
      }
      // Same shape again for `type: "vector"` controls — a param bound to one
      // is user input, and on a shared link a STRING value is arbitrary
      // attacker text that `vectors: (p) => …` would turn into a fetch URL.
      // Unlike the two blocks above, a non-string value here does NOT bypass
      // the check on a "can't survive a link" plausibility argument — see
      // vector-source.js's header: a parsed vector document is plain JSON and
      // survives a link just fine. It's permitted for the narrower, still-
      // sufficient structural reason that vectorSourceAllowed applies:
      // asset-resolve.js only ever calls `fetch` for a string/URL source, so
      // an object (or bytes) can never become the SSRF-style request `allow`
      // exists to gate. Runs in this same sanitize hook, not after
      // resolveParams returns, for the reason both comments above state:
      // rewriting p[key] afterwards would leave derive() — and therefore `d`
      // and the geometry — holding the refused value while build() saw the
      // default.
      for (const [key, allow] of vectorControlAllows(part)) {
        const v = params[key];
        if (isNoVectorSource(v) || vectorSourceAllowed(v, allow)) continue;
        const message = `vector source for "${key}" is not allowed — using the default`;
        onProgress(message);
        jobWarnings.push({ part: null, message });
        params[key] = part.defaults?.[key];
      }
    };
    // A ranges job sweeps from the part's defaults and a photo view is drawn at them, so
    // their assets are the defaults' too, whatever `params` the message carries. A derive
    // that throws at the defaults is the sweep's first finding, or the photo view's answer,
    // not the job's error: the assets are then declared from the defaults alone.
    const resolved = () => {
      if (msg.type !== "ranges" && msg.type !== "photo-view") return resolveParamsAttributed(part, msg.params, sanitize);
      try { return resolveParamsAttributed(part, undefined, sanitize); }
      catch { return { p: { ...part.defaults }, d: {}, attribution: undefined }; }
    };
    const { p, d, attribution } = resolved();
    // Params the ASSET declarations read (fonts/images/vectors may be functions
    // of p). A build names an asset, never the param that chose it, so these are
    // attributed to every sub-part this job builds — coarse, sound (spec §1).
    const assetSink = newReadSink();
    const assetP = recordedParams({ p, d }, assetSink).p;
    // Preload any part-declared fonts into the kernel before building. A lazy
    // dynamic import because this is async context (unlike the synchronous
    // kernel-front), so it doesn't cost sync callers anything. The namespace
    // shape differs between bundler and Node resolution (a bare `.default`
    // here is undefined in every browser bundle) — normalize it.
    const fontsDecl = fontsFor(part, assetP);
    // A nullish/empty source means "no font declared" for that name, not an
    // error — e.g. `fonts: (p) => ({ face: p.face })` when p.face ended up
    // undefined because the refusal above had no default to fall back to, or
    // because the author simply left it unset. text2d falls back to the
    // bundled Roboto for a name with no declared source. Passing it through
    // to resolveFonts would throw ("must be bytes, a URL, or a thunk…"),
    // producing exactly the error-page outcome the refusal above exists to
    // avoid. Drop it here, centrally, rather than teaching resolveFonts about
    // "empty is fine" (it still must error on a *present* source of the wrong
    // shape — that's a real authoring bug). The progress note is what keeps a
    // genuine typo (a name that never resolves) visible instead of silently
    // swallowed.
    const fontsToResolve = fontsDecl && Object.fromEntries(
      Object.entries(fontsDecl).filter(([name, src]) => {
        if (!isNoFontSource(src)) return true;
        onProgress(`no font source declared for "${name}" — skipping`);
        return false;
      }),
    );
    // Gated on the part DECLARING `fonts` at all, not on this job having one to
    // resolve — the prune below has to run on the empty declaration too, and a
    // part with no `fonts` field must not touch the map (a host or test harness
    // may have seeded kernel._fonts directly, e.g. bootManifoldKernel({ fonts })).
    if (part.fonts && kernel._fonts) {
      const declared = fontsToResolve ?? {};
      if (Object.keys(declared).length) {
        // Keyed on the SOURCE, not the name. A name is not a font identity: one
        // worker outlives many parts (worker-rebind) and, once a font can come
        // from a param, many picks — all of which reuse the same declared name.
        // The old `if (!_fonts.has(name))` made the first bytes ever seen under a
        // name permanent for the life of the worker.
        //
        // The parse cache keys on the source and is the ONLY holder of a font:
        // the resolver's memo is transient (forgotten once a font is parsed).
        kernel._fontsBySource ??= new Map();
        // Resolve only what this kernel has not parsed yet: a source already in
        // the parse cache needs no bytes at all, which is what lets the resolver
        // forget a buffer the moment its font is parsed (below).
        const unparsed = Object.fromEntries(
          Object.entries(declared).filter(([, src]) => !kernel._fontsBySource.has(src)),
        );
        let bufs = new Map();
        if (Object.keys(unparsed).length) {
          onProgress("resolving fonts");
          bufs = await resolveFonts(unparsed);
        }
        const opentype = bufs.size ? normalizeOpentype(await import("opentype.js")) : null;
        for (const [name, source] of Object.entries(declared)) {
          let font = kernel._fontsBySource.get(source);
          if (font) {
            kernel._fontsBySource.delete(source);              // re-insert = most recent
          } else {
            font = parseFont(opentype, bufs.get(name), name);
            forgetFontSource(source);                           // the parsed Font is what we keep
          }
          kernel._fontsBySource.set(source, font);
          kernel._fonts.set(name, font);
        }
        // Bounded (spec 2026-10-01 §3): auditioning fonts in the picker
        // otherwise kept every face ever tried, per kernel, for the worker's
        // life. Map order is recency (re-inserted on use above), so eviction
        // takes the oldest. A source THIS build declared is never evicted — a
        // part declaring more than the bound would otherwise evict its own
        // fonts and refetch/reparse them on every build — so the bound is
        // max(FONT_SOURCE_CACHE_MAX, this build's distinct sources).
        const keep = new Set(Object.values(declared));
        const limit = Math.max(FONT_SOURCE_CACHE_MAX, keep.size);
        for (const src of kernel._fontsBySource.keys()) {
          if (kernel._fontsBySource.size <= limit) break;
          if (!keep.has(src)) kernel._fontsBySource.delete(src);
        }
      }
      // Drop every name this build's declaration does not supply. `_fonts` is
      // the kernel's, and the kernel outlives the job: without this, a face the
      // user picked and then CLEARED stays registered under its old name, and an
      // unconditional `k.text2d(s, { font: "face" })` goes on rendering it
      // instead of falling back — the stale-registration bug of spec §5, one
      // step narrower and just as silent.
      for (const name of [...kernel._fonts.keys()]) {
        if (!Object.hasOwn(declared, name)) kernel._fonts.delete(name);
      }
    }
    // Register this part's declared imports on the kernel running this job — the
    // import-asset sibling of the fonts preload above. See ensureImports for the
    // lazy-error policy that keeps a STEP import inert until a build actually
    // calls k.import on it.
    if (part.imports) await ensureImports(kernel, part.imports, opts.importMeshes ?? null);
    // Register this part's declared images on the kernel running this job — the
    // third asset sibling beside fonts and imports. The allow-check already ran
    // as resolveParams' sanitize hook above, so `p` here already reflects any
    // refusal (reset to the part's default) — this step only resolves and
    // uploads the resulting bytes.
    //
    // Gated on the part DECLARING `images` at all, not on this job having a
    // source to resolve — the prune below has to run on the empty declaration
    // too (a cleared pick), and a part with no `images` field must not touch
    // the kernel's image map (a host or test harness may have seeded it
    // directly via _registerImage).
    if (part.images && typeof kernel._registerImage === "function") {
      const imagesDecl = imagesFor(part, assetP) ?? {};
      const declared = Object.fromEntries(
        Object.entries(imagesDecl).filter(([name, src]) => {
          if (!isNoImageSource(src)) return true;
          onProgress(`no image source declared for "${name}" — skipping`);
          return false;
        }),
      );
      if (Object.keys(declared).length) {
        onProgress("resolving images");
        await ensureImages(kernel, declared);
      }
      // Drop every registered name this build's declaration does not supply.
      // `_pruneImages` is the images twin of the `kernel._fonts` prune above:
      // `heightfield(name)` looks a name up by the part's declared key, not by
      // content, so a relief the user picked and then CLEARED would otherwise
      // stay registered under its old name and go on rendering instead of
      // whatever a missing source actually does — the unknown-image throw, or
      // a branch a part's own build() takes around the call — the
      // stale-registration bug of spec §5, one asset over.
      kernel._pruneImages?.(new Set(Object.keys(declared)));
    }
    // Vector art, the third asset family after fonts and imports. Same pre-build
    // timing; ensureVectors owns the prune, so this stays one line. Call it
    // unconditionally, even when this part has no `vectors` at all: ensureVectors
    // treats a nullish declaration as `{}` and its prune loop is what drops
    // names a *previous* part (on a rebound worker) registered — the same
    // stale-registration bug the unconditional fonts prune above exists to
    // prevent. Guarding this on `part.vectors` would skip exactly the case where
    // pruning matters most: a worker rebound from a part WITH artwork to one
    // WITHOUT would leave the old names resolvable forever.
    //
    // Empty sources are filtered out first, exactly as the fonts and images
    // blocks above do with their own isNo*Source helper: an empty default is
    // the natural shape for a drop-target control (`defaults: { art: "" }`,
    // with `vectors: (p) => ({ badge: p.art })`), and passing "" through to
    // ensureVectors reaches `fetch("")` and fails with "Failed to parse URL
    // from" — a first-run error message that names nothing an author can act
    // on. An unset source declares NO artwork for that name; a build that
    // still calls k.vector2d on it gets the ordinary unknown-vector throw, and
    // the progress note keeps a genuine typo visible rather than swallowed.
    const vectorsDecl = vectorsFor(part, assetP) ?? {};
    const declaredVectors = Object.fromEntries(
      Object.entries(vectorsDecl).filter(([name, src]) => {
        if (!isNoVectorSource(src)) return true;
        onProgress(`no vector source declared for "${name}" — skipping`);
        return false;
      }),
    );
    await ensureVectors(kernel, declaredVectors);
    // Numeric data files, the last asset family. Unset sources are dropped with a note, as
    // above. The prune runs for a part with no `data` too, as the vectors one does: a
    // worker rebound from a part that declared a name must not go on serving its arrays.
    const declaredData = setDataSources(dataFor(part), (name) =>
      onProgress(`no data source declared for "${name}" — skipping`));
    if (Object.keys(declaredData).length) {
      // Said only while a name is new to this kernel, as "resolving fonts" is: a job the
      // host sends beside the live build (an inspect) must not raise the busy overlay
      // for data that is already here, since no live build follows to lower it.
      if (Object.keys(declaredData).some((name) => kernel._dataDigest?.(name) == null)) onProgress("resolving data");
      await ensureData(kernel, declaredData);
    }
    kernel._pruneData?.(new Set(Object.keys(declaredData)));
    releaseData(declaredData);
    // Local shorthand over the shared helper: kernel/part/view/p/d are fixed per job.
    const posed = (name, purpose, prog) => buildPosed(kernel, part, name, { purpose, view: msg.view, p, d, onProgress: prog });
    // Canonical delivery (spec 2026-10-03 place-only pose, §2): when place() can be read
    // off a token — rigid, no query, no function — the mesh is built WITHOUT it and
    // stamped with build reads alone; the viewer applies the display pose as a matrix.
    // Otherwise the pose is baked and both halves' reads are recorded, as before.
    // The probe runs on the plain p/d, never the recorders, so place reads cannot
    // land in a canonical stamp.
    let nudged = null, nudgeDone = false; // computed lazily: a job that builds nothing derives nothing extra
    const displayWithReads = (name) => {
      const sp = part.parts[name];
      if (!nudgeDone) { nudgeDone = true; nudged = nudgedFor(part, p); }
      const sink = newReadSink({ log: true });
      sink.attribution = attribution;
      const rec = recordedParams({ p, d }, sink);
      const canonical = probeSubPartPose(sp, { view: msg.view, purpose: "display", p, d }, { scope: "place" }).trusted === true;
      const prov = kernel.beginProvenance
        ? createProvenance({ log: sink.log, expand: (e) => orderedReads(e, { nudged, attribution }) })
        : null;
      // The generate loop's finally ends provenance, so a throwing build still does.
      if (prov) kernel.beginProvenance(prov);
      const bk = prov ? provenanceKernel(kernel, prov) : kernel;
      const solid = canonical
        ? sp.build(bk, rec.p, rec.d)
        : buildPosed(bk, part, name, { purpose: "display", view: msg.view, p: rec.p, d: rec.d });
      for (const key of assetSink.raw) sink.raw.add(key);
      const reads = expandReads(sink);
      const ordered = orderedReads(sink.log, { nudged, attribution });
      const pieceKeys = ordered ? [...new Set(ordered)].sort() : [...reads];
      return { solid, reads, pieceKeys, frame: canonical ? "canonical" : "posed" };
    };
    // Explicit selection (headless exportParts) overrides view-derived selection.
    const selected = () =>
      msg.parts
        ? selectExportable(part, p, msg.parts)
        : exportSubParts(part, msg.view, p);
    const fileBase = safeName(msg.name ?? msg.view); // STEP/3MF single-file name base (part-derived → untrusted)
    // What the model exports (export-models.js) need from this job.
    const modelCtx = () => ({ kernel, part, posed, label, exportName, onProgress, quality: msg.quality ?? "print" });

    if (msg.type === "generate") {
      const t0 = Date.now();
      const useCache = msg.cache !== false; // ?debug toggle can disable caching (cache:false)
      const meshes = [];
      // Feature-skip warnings (a fillet/chamfer the geometry defeated — see the
      // backends' takeBuildWarnings): drained per sub-part below so each message
      // names the sub-part whose build recorded it, and drained-and-discarded here
      // first so a previous job's stragglers (an oracle build, an export) cannot be
      // misattributed to this build's first sub-part.
      kernel.takeBuildWarnings?.();
      const warnings = [...jobWarnings];   // job-level notices ride along with the per-sub-part ones
      kernel.resetCacheStats?.(); // count hits/misses for just this job
      // The host's bound on the solid cache (mount's cacheBudgetMB), in bytes; null
      // means unbounded. Kept by the kernel, so the oracle's builds share it.
      if (Object.hasOwn(msg, "cacheBudget")) kernel.setCacheBudget?.(msg.cacheBudget ?? Infinity);
      let lastBatchAt = t0; // progressive delivery's clock (below)
      // Two-stage delivery (spec 2026-10-31-implicit-pose-drag §5): armed for this job
      // alone — a union of k.implicit bodies is posted first as its pieces concatenated
      // (`meshes-provisional`, never cached or stamped by mount), then as the real union
      // in the ordinary reply. capture-generate, inspect and exports never arm it, and
      // neither does a generate that asks for no stage (`provisional: false` — mount
      // sends it during a pose drag or playback, where the stage would be dropped).
      kernel._setProvisionalUnions?.(msg.provisional !== false);
      try {
        for (const [i, name] of msg.subparts.entries()) {
          if (useCache) kernel.beginSubPart?.(name); // open the per-sub-part cache round
          try {
            const { solid, reads, pieceKeys, frame } = displayWithReads(name);
            const pieces = kernel._takeProvisionalPieces?.(solid);
            if (pieces && !isStale()) {
              const stage = [{ name, ...concatMeshPayloads(pieces.map((pc) => pc.toMesh({ quality: "preview" }))), reads, frame, provisional: true }];
              post({ type: "meshes-provisional", meshes: stage }, transferOf(stage));
            }
            // Ties (a k.subdiv body's vertices on its smooth surface, subdiv/ties.js) only for
            // a canonical delivery: a posed mesh's vertices are not in the cage's frame.
            const m = solid.toMesh({ quality: "preview", ties: frame === "canonical" });
            // `bindings` (a preview k.implicit's pose bindings, mesh-bindings.js) is undefined
            // when the backend gave none; `ties` is absent when it gave none.
            meshes.push({ name, positions: m.positions, normals: m.normals, indices: m.indices, triangles: m.triangles, edges: m.edges, featureIds: m.featureIds, features: m.features,
              ...(m.originIds ? { originIds: m.originIds, origins: m.origins } : {}), reads, pieceKeys, frame, bindings: m.bindings,
              ...(m.ties ? { ties: m.ties } : {}) });
          } finally {
            kernel.endProvenance?.();
            for (const message of kernel.takeBuildWarnings?.() ?? []) warnings.push({ part: name, message });
            if (useCache) kernel.endSubPart?.(); // always close the bracket — a throw mid-build must not strand pinned solids
            kernel.cleanup?.();                  // free this round's transients (cached/pinned solids survive)
            kernel.trimCache?.();                // over the host's budget: drop the least recently built sub-parts' solids
          }
          // Cooperative cancel: yield one macrotask so queued messages (a newer
          // generate, a part rebind) can be seen, then stop at this boundary if
          // this build is stale. The last sub-part skips the yield — nothing
          // follows it. Completed sub-parts have already committed their cache
          // brackets, so an abort here strands nothing.
          if (i < msg.subparts.length - 1) {
            await new Promise((r) => setTimeout(r, 0));
            if (isStale()) return void post({ type: "superseded" });
            // Progressive delivery (msg.progressive): hand over what is built so far,
            // so a host shows a many-sub-part view filling in instead of waiting for
            // the last sub-part (feedback #212: a 105-plate park showed nothing for
            // ~45 s). Batched by time, never per sub-part, so a view of many cheap
            // pieces is not a flood of messages. Posted only after the stale check
            // above, so a batch is current as of the moment it is posted; the final
            // `meshes` carries whatever is left, and the job's warnings and timing.
            if (msg.progressive && meshes.length > 0 && Date.now() - lastBatchAt >= PROGRESSIVE_BATCH_MS) {
              const batch = meshes.splice(0);
              post({ type: "meshes-partial", meshes: batch }, transferOf(batch));
              lastBatchAt = Date.now();
            }
          }
        }
      } finally {
        kernel._setProvisionalUnions?.(false);
      }
      post({ type: "meshes", meshes, ms: Date.now() - t0, cache: kernel.cacheStats?.(),
             ...(warnings.length ? { warnings } : {}) }, transferOf(meshes));
    } else if (msg.type === "capture-generate") {
      // A private, job-correlated one-shot channel for captureView — builds a
      // (possibly non-active) view's meshes off the regen loop, so it can never
      // race or clobber live state. Same per-sub-part build+cache-round as
      // `generate` above (cache:true reuses the worker's geometry memo), but no
      // isStale/superseded polling — there's nothing to supersede a one-shot.
      const useCache = msg.cache !== false;
      const meshes = [];
      kernel.takeBuildWarnings?.(); // discard a previous job's stragglers (same as generate)
      const warnings = [...jobWarnings];
      for (const name of msg.subparts) {
        if (useCache) kernel.beginSubPart?.(name);
        try {
          const m = posed(name, "display").toMesh({ quality: "preview" });
          meshes.push({ name, positions: m.positions, normals: m.normals, indices: m.indices, triangles: m.triangles, edges: m.edges, featureIds: m.featureIds, features: m.features });
        } finally {
          for (const message of kernel.takeBuildWarnings?.() ?? []) warnings.push({ part: name, message });
          if (useCache) kernel.endSubPart?.();
          kernel.cleanup?.();
        }
      }
      const captureTransfer = meshes.flatMap((m) =>
        [m.positions.buffer, m.normals?.buffer, m.indices?.buffer, m.edges?.buffer, m.featureIds?.buffer].filter(Boolean));
      post({ type: "capture-meshes", jobId: msg.jobId, meshes,
             ...(warnings.length ? { warnings } : {}) }, captureTransfer);
    } else if (msg.type === "export-stl") {
      const names = selected();
      if (names.length === 0) throw new Error("no exportable parts selected");
      const files = await buildStlFiles(modelCtx(), names);
      const out = files.map(({ name, data }) => ({ name, data }));
      post({ type: "download-parts", ext: "stl", mime: "model/stl", parts: out, jobId: msg.jobId },
           out.map((pp) => bufferOf(pp.data)));
    } else if (msg.type === "export-step") {
      // `msg.meshes` (name → { positions, indices }) are organic sub-parts the Manifold worker
      // already built and meshed in their export pose (export-controller.js); buildStepFile
      // writes each as a tessellated solid instead of building it here. `msg.exact` names the
      // k.subdiv ones among them to try as exact B-rep solids first; `notes` say which fell
      // back to the mesh, or missed the STEP tolerance, and why (left off when empty).
      const names = selected();
      if (names.length === 0) throw new Error("no exportable parts selected");
      const { data, notes } = await buildStepFile({ ...modelCtx(), meshes: msg.meshes, exact: msg.exact }, names);
      post({ type: "download", data, filename: `${fileBase}.step`, mime: "application/step", jobId: msg.jobId,
             ...(notes.length ? { notes } : {}) }, [bufferOf(data)]);
    } else if (msg.type === "mesh-subparts") {
      // The Manifold half of a STEP export with organic sub-parts (export-controller.js):
      // each named sub-part built in its export pose and meshed at print quality, as
      // JS-owned arrays the OCCT worker writes into the file as tessellated solids (an
      // exact k.subdiv sub-part's mesh is only its fallback and its volume check).
      const meshes = {};
      for (const [i, name] of msg.parts.entries()) {
        onProgress(`meshing ${label(name)}`);
        try {
          const { positions, indices } = posed(name, "export", onProgress).toIndexedMesh({ quality: "print" });
          meshes[name] = { positions, indices };
        } catch (thrown) {
          throw exportPieceError(thrown, { kernel, piece: label(name), index: i, count: msg.parts.length });
        }
        kernel.cleanup?.();
      }
      post({ type: "subpart-meshes", jobId: msg.jobId, meshes },
           Object.values(meshes).flatMap((m) => [m.positions.buffer, m.indices.buffer]));
    } else if (msg.type === "export-3mf") {
      const names = selected();
      if (names.length === 0) throw new Error("no exportable parts selected");
      const { data } = await build3mfFile(modelCtx(), names);
      post({ type: "download", data, filename: `${fileBase}.3mf`, mime: "model/3mf", jobId: msg.jobId }, [bufferOf(data)]);
    } else if (msg.type === "export-bundle") {
      // The cut & print kit: sheet parts drawn flat from their 2-D declaration and laid
      // out on the user's stock, printed parts as STL/3MF, a README — one ZIP. Every
      // download-option problem throws a "cut kit options:" error, posted verbatim by the
      // catch below like any other failed job.
      const { buildBundle } = await loadBundle();
      const { data, filename } = await buildBundle({ kernel, part, msg, p, d, posed, label, exportName, names: selected(), onProgress, fileBase });
      post({ type: "download", data, filename, mime: "application/zip", jobId: msg.jobId }, [bufferOf(data)]);
    } else if (msg.type === "export-kit") {
      // The download kit as a list of entries; the main thread zips it, or hands it to
      // the host (export-controller.js deliverKit). Option problems throw "cut kit
      // options:" errors, posted by the catch below.
      // `notes` collects the STEP model's notes (export-models.js buildStepFile), posted
      // only when there are any.
      const { buildKit } = await loadKit();
      const notes = [];
      const entries = await buildKit({ kernel, part, msg, p, d, posed, label, exportName, onProgress, fileBase, notes,
        selectedFrom: (names) => selectExportable(part, p, names) }, { sections: msg.sections, sets: msg.sets });
      post({ type: "kit", jobId: msg.jobId, name: fileBase, entries, ...(notes.length ? { notes } : {}) },
           [...new Set(entries.map((e) => bufferOf(e.data)))]);
    } else if (msg.type === "warm-kernel") {
      // Deliberately empty. worker.js awaits kernelFor() before calling handle(),
      // so REACHING this branch is the whole result: the backend this job was
      // routed to now has a live kernel. It exists so a host can pay OCCT's cold
      // ~23 MB boot at a moment of its own choosing — when the export dialog
      // opens, say — instead of inside the STEP export the user just asked for.
      post({ type: "kernel-warm", jobId: msg.jobId });
    } else if (msg.type === "tessellate-imports") {
      // OCCT-worker service job for the STEP-on-Manifold crossover: answer with
      // print-quality triangle meshes for every STEP import, transferable.
      const resolved = await resolveImports(part.imports ?? {});
      const meshes = {};
      for (const [name, a] of resolved) {
        if (a.format !== "step") continue;
        const { positions, indices } = kernel.import(name).toIndexedMesh({ quality: "print" });
        meshes[name] = { digest: a.digest, positions, indices };
      }
      post({ type: "import-meshes", jobId: msg.jobId, meshes },
           Object.values(meshes).flatMap((m) => [m.positions.buffer, m.indices.buffer]));
    } else if (msg.type === "inspect") {
      // Full geometric oracle for the current view: solid facts (volume/genus/
      // watertight), mesh facts, overlaps, and gap distances, plus the part's
      // structural + declared verify gates. Runs against the worker's live kernel
      // — the main thread only has mesh arrays, so this can only happen here.
      // measure/verify build their own solids via buildView and are cleaned up by
      // the `finally` below.
      // The two halves overlap: verify always expands a "defaults" case, and for
      // an unparameterized inspect that case IS this measurement. Seeding it in
      // (see verify.js's seeding block for the min-wall superset rule that makes
      // the reuse sound) stops the oracle from rebuilding the same geometry and
      // re-casting the same min-wall rays a second time. On a full lap the seed is
      // usable by any verify run, min-wall gated or not, because the pass ran — and
      // the result says so ITSELF (`measuredMinWall`/`measuredGaps`), never a claim
      // by this caller, so the two cannot drift apart. On a quick lap the passes did
      // not run, the stamps say false, and verify reports what it could not check.
      //
      // The view is built HERE rather than inside measure, and handed down through
      // `opts.built`, because optional match scoring needs the same meshes: one build
      // feeds the measurement and the six silhouette rasterizations both.
      //
      // The default matters and must match measure()'s own: buildView has NO view
      // default — viewSubParts(part, undefined) returns [] without erroring — so an
      // inspect with no `view` (partforge-cloud's requestReport has always sent
      // undefined, meaning "the current view") built an EMPTY view here, and every
      // downstream consumer degraded silently: measure reported zero subparts and a
      // [0,0,0] bbox, match scored nothing, and verify still passed. Pre-0.55,
      // measure built internally and its own signature default hid this. Found by a
      // live browser check, not by tests: this suite passes explicit views, and the
      // cloud's unit tests fake the worker.
      //
      // `checks: "quick"` is the agent's fast lap. Min wall and pair distances are
      // the oracle's two ray-casting passes and, profiled on a 460k-triangle
      // assembly, 79% of its cost — and they SHARE the BVH those rays need, so
      // skipping one leaves the index build standing and saves about half of what
      // skipping both does. Everything else is derived from the build this job
      // already paid for and stays: triangles, bbox, volume, genus, watertight,
      // and the assembly overlap check. verify still runs — the gates that read
      // those facts are free — and reports what it could not evaluate rather than
      // passing it, which is why `quick` can be honoured on a gated part instead
      // of refused. Anything other than the literal "quick" is the full lap: an
      // unrecognized value must never quietly buy less checking than the caller
      // asked for.
      const quick = msg.checks === "quick";
      // Profile drawings are opt-in, and only the literal `true` asks: without it measure()
      // captures no sheets and the report is exactly what it always was.
      const drawProfiles = msg.profileDrawings === true;
      // The report's deadline counts from here (the inspect's start). Change tracking
      // and the sweeps share it, in that order: measure() calls beforeSweeps (below)
      // before it sweeps, the diffs run there, and the sweeps get only what is left —
      // never a budget of their own, and never a deadline past the shared one (spec
      // "Sweeps"). Sweeps first let a sweep-heavy part (the hand) starve the diffs.
      const inspectStart = Date.now();
      const [{ buildView }, { measure }, { verify }, { createChangeTracker, REPORT_SHARE_MS }] = await loadInspect();
      const view = msg.view ?? Object.keys(part.views)[0];
      // Only the defaults-params inspect is tracked: `msg.params` non-empty means a
      // parameterized inspect, which is a different geometry and must never become
      // (or be diffed against) the tracked baseline.
      const tracking = typeof msg.changesKey === "string" && msg.changesKey.length > 0
        && Object.keys(msg.params ?? {}).length === 0;
      const reads = newReadSink();
      // Nothing may sit between begin() and the try below: a throw there would
      // leave the hash recording running with no abort().
      if (tracking) { changeTracker ??= createChangeTracker(); changeTracker.begin(msg.changesKey, view); }
      let built;
      try {
        built = buildView(kernel, part, view, msg.params ?? {}, { reads });
      } catch (e) {
        if (tracking) changeTracker.abort();
        throw e;
      }
      if (tracking) changeTracker.endBuild(built);
      // Past measure()'s own kernel.cleanup() (beforeSweeps runs after it): finish()
      // reads only `_hash` strings, shape hashes, placement matrices, and JS-owned
      // mesh/volume data — measure's per-sub-part volumes — never a live solid.
      let changeFields = null;
      const finishChanges = (m) => { changeFields ??= tracking ? changeTracker.finish(kernel, view, built, m) : {}; };
      const measured = measure(kernel, part, view, msg.params ?? {},
        // A quick lap does not sweep (verify withholds a declared sweep gate there).
        { minWall: !quick, gaps: !quick, sweeps: !quick, deadline: inspectStart + REPORT_SHARE_MS, built, reads,
          beforeSweeps: finishChanges, ...(tracking ? { memo: changeTracker.memo } : {}),
          ...(drawProfiles ? { profileSheets: true } : {}) });
      finishChanges(measured); // a no-op once beforeSweeps has run
      const report = {
        measure: measured,
        verify: verify(kernel, part, {
          // The defaulted view, not msg.view: the seed below was measured on it, and
          // verify's seed reuse is only sound when both name the same view.
          view,
          // This job's own (lazily-imported) measure, not verify's static fallback:
          // the two are different module instances once measure.js loads through a
          // dynamic import, and the seeding test's call-count mock only sees this
          // one. One binding for the whole inspect keeps that countable — and true.
          measureFn: measure,
          quick,
          seed: { params: msg.params ?? {}, result: measured },
          // The report's one deadline: a sweep that moves nothing in this view runs in the
          // view where it does (verify's sweepsElsewhere) on what the sweeps here left.
          deadline: inspectStart + REPORT_SHARE_MS,
        }),
      };
      // The sweeps verify ran in another view (it verifies this one, and they move nothing
      // here) join this view's rows, so a consumer reads every sweep row in one list.
      if (report.verify.sweeps?.length) report.measure = { ...measured, sweeps: [...(measured.sweeps ?? []), ...report.verify.sweeps] };
      // `match` is present only when the caller asked for it AND something scored, so
      // an inspect with no `matchTargets` answers on exactly the shape it always has.
      const match = await scoreMatchTargets(built, msg.matchTargets, onProgress);
      if (match) report.match = match;
      if (drawProfiles) await attachProfileDrawings(report);
      post({ type: "report", ...report, ...changeFields }, match?.map((m) => m.delta.data.buffer) ?? []);
    } else if (msg.type === "ranges") {
      // The sweep `partforge measure --ranges` runs, with the CLI's defaults, on this
      // worker's live kernel. It is not part of `inspect` because it takes far longer than
      // a report may: it has a budget of its own, and answers with what it built by then.
      const views = Object.keys(part.views);
      const view = msg.view ?? views[0];
      if (!views.includes(view)) throw new Error(`no view "${view}"; the part's views are ${views.join(", ")}`);
      const { sweepRanges } = await loadRanges();
      const result = sweepRanges(kernel, part, view, {
        random: Math.min(RANGES_COUNT_MAX, countOr(msg.random, 24)),
        seed: countOr(msg.seed, 1),
        ends: Math.min(RANGES_COUNT_MAX, countOr(msg.ends, 12)),
        reduce: 3,
        deadline: startedAt + rangesBudget(msg.budgetMs),
        // The codes say what the kernel lacks, not that the pose is bad. A WebAssembly trap
        // leaves the kernel corrupt, so every later pose would fail falsely. The catch below
        // answers each as it does for every job: a rerun, a reroute reply or an `error`
        // (a loader's code a second time is the job's error, never a failed pose).
        rethrow: isJobLoopError,
      });
      post({ type: "ranges-report", jobId: msg.jobId, ...result });
    } else if (msg.type === "fit") {
      // `partforge measure --fit`, on the data files the prologue above put on this kernel.
      // Nothing is built, so no reroute or core load can come of it. fitPhotos never throws:
      // a part with no `fit`, or a file `points` reads and the part does not declare, is the
      // report's own `error`.
      const { fitPhotos, FIT_BUDGET_MS } = await loadFit();
      const budget = Number.isFinite(msg.budgetMs) ? Math.min(FIT_BUDGET_MAX_MS, Math.max(0, msg.budgetMs)) : FIT_BUDGET_MS;
      const result = Array.isArray(msg.photos)
        ? fitPhotos(part, { photos: msg.photos, params: p, data: (name) => kernel.data(name), deadline: startedAt + budget })
        : { error: "the message holds no `photos` list" };
      post({ type: "fit-report", jobId: msg.jobId, ...result });
    } else if (msg.type === "photo-view") {
      // photoView answers what it cannot do as `{ ok: false, error }`; the few errors it
      // throws are the ones the catch below reruns, reroutes or reports.
      const { photoView } = await loadPhotoView();
      post({ type: "photo-view-report", jobId: msg.jobId, ...await photoView(kernel, part, msg.request) });
    } else if (opts.jobs && Object.hasOwn(opts.jobs, msg.type)) {
      await opts.jobs[msg.type](kernel, part, msg, post, { isStale: opts.isStale });
    }
  } catch (thrown) {
    // A kernel compiled without exception catching throws a bare NUMBER for an
    // uncaught C++ exception; describeKernelThrow turns that into a readable
    // Error (with the C++ type when the kernel's heap can say) and returns a
    // real Error untouched, `code` included.
    const err = describeKernelThrow(thrown, { evidence: kernel._throwEvidence?.(thrown) });
    // `subparts` (generate jobs only) tells the reroute policy which sub-parts the
    // failed job covered, so only those latch to OCCT — not the whole part.
    if (retryable.has(err?.code)) return err.code; // handle() loads what it needs and runs the job again
    if (err?.code === "NEEDS_IMPORT_MESH") post({ type: "needs-import-mesh", jobId: msg.jobId, subparts: msg.subparts });
    else if (err?.code === "NEEDS_OCCT") post({ type: "needs-occt", jobId: msg.jobId, subparts: msg.subparts });
    else post({ type: "error", message: String(err?.message || err), jobId: msg.jobId });
  } finally {
    kernel.cleanup?.();
    kernel.trimCache?.(); // a job holds no cached solid once it has returned (solid-cache.js MEMORY BUDGET)
  }
}
