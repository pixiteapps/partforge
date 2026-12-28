import { buildView } from "./build.js";
import { cachedBVH, coreBVHCache, disposeBVHs } from "./bvh.js";
import { assemblyOverlaps } from "../assembly.js";
import { resolveParams, buildPosed } from "../part-model.js";
import { newReadSink, expandReads } from "../read-recorder.js";
import { probeSubPartPose } from "../pose-probe-core.js";
import { composePose, invertRigid, transformPositions } from "../geometry/pose.js";
import { displayToPrintPose } from "../materials/print-frame.js";
import { isSheetPart, sheetMeta, SHEET_CHECK_BUDGET_MS, MARK_DEPTH } from "../sheet/constants.js";
import { resolveSheet } from "../sheet/resolve.js";
import { processFor } from "../process/registry.js";
import { meshGaps, pairKey, CONTACT_EPS, GAP_THRESHOLD } from "./gaps.js";
import { bounds, meshArea, meshCentroid } from "./mesh.js";
import { exportEdgeFacts } from "./export-edges.js";
import { minWall, DIAGNOSTIC_SAMPLES } from "./min-wall.js";
import { overhang } from "./overhang.js";
import { bedContact } from "./bed-contact.js";
import { flexRoot } from "./flex-root.js";
import { flexMembers } from "./flex-members.js";
import { partBedContact, partFootprint, partGatesMinWall, partHasBed, partOverhangAngle, partWallBands } from "./gates.js";
import { summarizeContours } from "./shape-probe.js";
import { DOMAINS } from "../domains/registry.js";
import { handlesReport } from "./handles.js";
import { LINE_GRACE_MS, LINE_CLEARANCE_BUDGET_MS, lineBudget, measureLines } from "./lines.js";
import { linesInView, readLine } from "../lines/read.js";
import { lineClearance, queriedPieces, inContact } from "./line-contacts.js";
import { buildIndex, disposeIndexes } from "../collide/world.js";
import { previewHandles } from "../preview-pose.js";
import { runSweeps } from "./sweep.js";
import { REPORT_SHARE_MS } from "./changes.js";
import { normalizeCollisions } from "../collide/declaration.js";
import { compareTolerance, COMPARE_MAX_TRIANGLES } from "./compare.js";
import { holdsLimbs, limbFacts } from "./limb-sections.js";
import { createSheetCollector } from "./profile-sheets.js";

const size = ({ min, max }) => [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
const unionBounds = (list) => list.reduce(
  (acc, b) => ({ min: acc.min.map((v, i) => Math.min(v, b.min[i])), max: acc.max.map((v, i) => Math.max(v, b.max[i])) }),
  { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
);

// ── probes ──────────────────────────────────────────────────────────────────
// Part-declared measurements: `probes: { name: (k, p, d) => Solid | Shape2D | JSON }`,
// pure functions with build's exact contract but whose result lands in the
// REPORT instead of the scene. The instrument a rebuild-against-reference
// workflow needs — before this, getting a cross-section's numbers out of the
// pipeline meant authoring throwaway `exportable: false` sub-parts and fishing
// their facts out of the sub-part list (the "Probes" feedback report).
// A Solid anywhere in the return value (duck-typed on volume+toMesh, the two
// queries the facts need) is replaced by a fact object; a Shape2D by its arc/corner
// summary (shape-probe.js); a k.implicitFrames frame set by its report();
// scalars/arrays/objects pass through; a throw becomes
// `{ error }` — probes are instrumentation, so they never crash the measurement and
// never gate `ok`.

const isSolid = (v) => v !== null && typeof v === "object"
  && typeof v.volume === "function" && typeof v.toMesh === "function";

// A Shape2D is a plain object carrying a `_shape2d` marker, not a class instance, but
// walking it as generic JSON would still leak its storage fields (`_regions`, `_hash`)
// and turn its methods into `{error}` entries. Duck-typed on the two reads the summary
// needs, so a foreign shape-like value (same two methods, no marker) is still summarised.
const isShape2D = (v) => v !== null && typeof v === "object"
  && typeof v.toContours === "function" && typeof v.area === "function";

// A k.implicitFrames frame set (implicit/frame-report.js) is recognised by its plain-data
// `_frameSet` marker, never by identity: a host may hold two copies of this code. Walked as
// JSON its transform methods would read as errors and its nesting would hit the depth cap.
const isFrameSet = (v) => v !== null && typeof v === "object"
  && v._frameSet === 1 && typeof v.report === "function";

const shapeProbeFacts = (shape) => {
  const empty = typeof shape.isEmpty === "function" ? shape.isEmpty() : false;
  return summarizeContours(shape.toContours(), {
    isEmpty: empty,
    area: empty ? 0 : shape.area(),
    bbox: empty ? null : (typeof shape.boundingBox === "function" ? shape.boundingBox() : null),
  });
};

// The topology key a preview file written now would carry for each sub-part with ties
// (encode-preview.js, version 7): the worker delivers ties (jobs.js's generate) on a
// canonical delivery of a k.subdiv body whose every vertex is tied, so this asks the same
// question the same way — the build in its own frame, meshed at preview quality with
// `ties: true` — for each sub-part whose place() is trusted and whose build probe is
// cagePosable with one cage (cheap filters first). A sub-part with no ties, or with the ties of several
// cages (no top-level key: the file does not store them), is left out; a throw leaves
// that sub-part out. Manifold only: another kernel delivers no ties.
function previewTieKeys(kernel, part, view, params, names) {
  const keys = new Map();
  const { p, d } = resolveParams(part, params);
  for (const name of names) {
    const sp = part.parts[name];
    try {
      const e = probeSubPartPose(sp, { view, purpose: "display", p, d }, { scope: "build" });
      if (!e.trusted || !e.cagePosable || e.cages.length !== 1) continue;
      if (probeSubPartPose(sp, { view, purpose: "display", p, d }, { scope: "place" }).trusted !== true) continue;
      kernel.beginSubPart?.(`oracle:preview-ties:${name}`);
      try {
        const key = sp.build(kernel, p, d).toMesh({ quality: "preview", ties: true })?.ties?.key;
        if (typeof key === "string") keys.set(name, key);
      } finally { kernel.endSubPart?.(); }
    } catch { /* no ties: its handles are judged as for an untied sub-part */ }
  }
  return keys;
}

function solidProbeFacts(solid) {
  const mesh = solid.toMesh();
  // Empty = the probe's boolean found nothing (a slab that misses the part).
  // A first-class answer, not degenerate infinite bounds: "the reference has no
  // material here" is exactly what a localizing probe is asked.
  const empty = typeof solid.isEmpty === "function" ? solid.isEmpty() : mesh.triangles === 0;
  if (empty) {
    return { empty: true, bbox: null, bounds: null, centerOfMass: null,
      volume: 0, surfaceArea: 0, triangleCount: 0, watertight: null, holes: null };
  }
  const b = bounds(mesh.positions);
  return {
    empty: false,
    bbox: size(b),
    bounds: { min: b.min, max: b.max },
    centerOfMass: meshCentroid(mesh.positions, mesh.indices),
    volume: solid.volume(),
    surfaceArea: meshArea(mesh.positions, mesh.indices),
    triangleCount: mesh.triangles,
    // Mirrors the sub-part fact: non-empty (this branch) and its mesh, welded as the
    // 3MF writer welds it, has no open or non-manifold edge.
    watertight: (({ open, nonManifold }) => open === 0 && nonManifold === 0)(exportEdgeFacts(mesh.positions, mesh.indices)),
    holes: typeof solid.genus === "function" ? solid.genus() : null,
  };
}

// Bounded so a self-referential or absurdly deep return value can't hang the
// report; past the cap the value is summarized rather than walked.
const MAX_PROBE_VALUE_DEPTH = 4;
function resolveProbeValue(v, depth = 0) {
  if (isFrameSet(v)) return v.report();
  if (isSolid(v)) return solidProbeFacts(v);
  if (isShape2D(v)) return shapeProbeFacts(v);
  if (v === null || typeof v !== "object") {
    return typeof v === "function" ? { error: "probe returned a function — return a Solid, a Shape2D or plain JSON" } : v;
  }
  if (depth >= MAX_PROBE_VALUE_DEPTH) return { error: `probe value deeper than ${MAX_PROBE_VALUE_DEPTH} levels` };
  if (Array.isArray(v)) return v.map((x) => resolveProbeValue(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, resolveProbeValue(x, depth + 1)]));
}

// Evaluate the declared probes named in `names` with resolved (p, d). Reads all solid
// facts eagerly, so the caller may free the kernel's objects afterwards. Never
// throws: each probe's failure is its own `{ error }` entry. `sheets` (a
// profile-sheets.js collector, only with `opts.profileSheets`) is handed each raw
// value that came back, while its Shape2D values still exist.
function evaluateProbes(kernel, part, names, params, reads, sheets) {
  const { p, d } = resolveParams(part, params, undefined, reads);
  // Oracle-owned cache round, same reasoning as buildView's: probe geometry must
  // not evict what the viewer is showing, and the next round evicts this one.
  kernel.beginSubPart?.("oracle:probes");
  try {
    return Object.fromEntries(names.map((name) => {
      const fn = part.probes[name];
      try {
        if (typeof fn !== "function") throw new Error("probe must be a function (k, p, d)");
        const value = fn(kernel, p, d);
        sheets?.add(name, value);
        return [name, resolveProbeValue(value)];
      } catch (e) {
        return [name, { error: e?.message || String(e) }];
      }
    }));
  } finally { kernel.endSubPart?.(); }
}

// ── sheet parts ──────────────────────────────────────────────────────────────
// A sub-part made with sheetPart() (partforge/geometry) is recognised by its
// plain-data `sheet` declaration alone (isSheetPart) — never by identity: in
// partforge-cloud's part worker the part's partforge/geometry and this oracle are
// separate module instances. Its checks are 2-D: its process's facts() reads the
// resolved profile, score and engrave through Shape2D methods. The 3-D parts are
// here — where a finding sits in the assembly, and a custom build's volume drift.

// A column-major mat4 (geometry/pose.js composePose) applied to one point.
const transformPoint = (m, [x, y, z]) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

// Bed contact read off the piece's real EXPORT build, for a sub-part whose print pose
// the probes could not read (a place() that queries its solid): judging the display
// mesh there would pass a bad print orientation or fail a good one. One extra build,
// in its own cache round like printPoseBboxes, only for such a piece. `at` and
// `lowestAt` are withheld: with the pose unreadable there is no honest way back to
// display coordinates. An export pose that does not build answers `{ error }`, which
// verify reports as unevaluated rather than guessing.
function exportPoseBedContact(kernel, part, name, view, { p, d }) {
  kernel.beginSubPart?.(`oracle:print:${view}`);
  try {
    const out = bedContact(buildPosed(kernel, part, name, { purpose: "export", view, p, d }).toMesh());
    return out ? { ...out, at: null, lowestAt: null } : out;
  } catch (e) {
    return { error: String(e?.message || e).slice(0, 200) };
  } finally { kernel.endSubPart?.(); }
}

// The underside readings of one printed sub-part in its PRINT pose — overhang
// (overhang.js) when `maxAngle` is set, bed contact (bed-contact.js) when `bed` is.
// measure builds the display pose, and a piece shown assembled (a lid closed over its
// box) is not how it prints: judging its underside there flagged the wrong faces and
// missed the real ones. The display mesh is carried into the export pose by a rigid
// matrix — no second build, and one copy shared by both readings — and the bed is that
// pose's own lowest Z; each `at` (and bed contact's `lowestAt`) comes back in display
// coordinates, where every other finding of this view sits. An unreadable or identical
// pose measures as shown.
// `m` is displayToPrintMatrix's answer, resolved by the caller: the measure memo
// keys on it, since the pose comes from place() and is not part of the solid's hash.
function printPoseUnderside(mesh, m, { maxAngle, bed, displayBedZ }) {
  let posed = null;
  if (m) {
    posed = { positions: Float32Array.from(mesh.positions), indices: mesh.indices };
    transformPositions(posed.positions, m);
  }
  const back = (out) => {
    if (!m || !out) return out;
    const inv = invertRigid(m);
    return {
      ...out,
      ...(out.at ? { at: transformPoint(inv, out.at) } : {}),
      ...(out.lowestAt ? { lowestAt: transformPoint(inv, out.lowestAt) } : {}),
    };
  };
  return {
    oh: maxAngle != null ? back(posed ? overhang(posed, { maxAngle }) : overhang(mesh, { maxAngle, bedZ: displayBedZ })) : null,
    bc: bed ? back(posed ? bedContact(posed) : bedContact(mesh, { bedZ: displayBedZ })) : null,
  };
}

// One sheet row's facts, within `budget.left` ms of 2-D work, which it spends (see
// measure()). A 2-D location is lifted through the sub-part's DISPLAY pose, as the geometry-free
// probe records it, at mid-thickness; a pose the probe cannot trust (a place() that
// queries geometry) leaves `at` null and keeps the 2-D reading. Null for a process
// id no descriptor answers to (lint's sheet-invalid reports that) is still a sheet —
// measure and verify ask the same question, isSheetPart — with nothing to check it by:
// unknownProcessFacts.
// ── domain facts ─────────────────────────────────────────────────────────────
// Every registered domain (src/framework/domains/registry.js) with an oracle.facts
// stamps its reading on each row under its id (validateDomains keeps ids off the core
// row keys). A throw becomes { error } for that domain on that row, the shape
// sheetRowFacts uses, and every other row still measures. Any domain with facts
// means the row is never memoized (measure's memo keys on the display geometry and
// the inputs it names; a domain's reading may depend on anything).
const HAS_DOMAIN_FACTS = DOMAINS.some((d) => d.oracle.facts);
function stampDomainFacts(row, sp, ctx) {
  for (const d of DOMAINS) {
    if (!d.oracle.facts) continue;
    // The complete collision guard (validateDomains reserves only the common keys): a
    // domain id naming a row fact — `holes` is a gate — would overwrite it.
    if (Object.hasOwn(row, d.id)) throw new Error(`measure: domain "${d.id}" collides with a sub-part fact of that name`);
    try { row[d.id] = d.oracle.facts(sp, ctx); }
    catch (e) { row[d.id] = { error: String(e?.message || e).slice(0, 200) }; }
  }
  return row;
}

function sheetRowFacts(kernel, part, name, view, { p, d }, budget, volume) {
  const sp = part.parts[name];
  const proc = processFor(sp);
  if (!proc) return unknownProcessFacts(kernel, sp, p, d);
  const resolved = resolveSheet(kernel, sp, p, d);
  const start = budget.now();
  const f = proc.facts(resolved, { deadline: start + budget.left, now: budget.now });
  budget.left -= budget.now() - start;
  const probe = probeSubPartPose(sp, { view, purpose: "display", p, d });
  const m = probe.trusted ? composePose(probe.pose) : null;
  const lift = (uv) => (m && uv ? transformPoint(m, [uv[0], uv[1], f.thickness / 2]) : null);
  const expected = f.area * f.thickness - MARK_DEPTH * (f.marksArea ?? 0);
  return {
    ...f,
    at: { bridge: lift(f.at2d.bridge), gap: lift(f.at2d.gap), marks: lift(f.at2d.marks), outside: lift(f.at2d.outside ?? null) },
    solidMatchPct: f.customBuild && f.marksArea != null && expected > 1e-9
      ? (100 * Math.abs(volume - expected)) / expected
      : null,
  };
}

// A sheet whose process no descriptor answers to: what can be read without one (the
// cut layer's size, area and pieces, when the declaration resolves at all), and no
// reading — `evaluated` false.
function unknownProcessFacts(kernel, sp, p, d) {
  const meta = sheetMeta(sp, p, d);
  let flat = [0, 0], area = 0, pieces = 0;
  try {
    const { profile } = resolveSheet(kernel, sp, p, d);
    pieces = profile.toContours().length;
    if (pieces) {
      const { min, max } = profile.boundingBox();
      flat = [max[0] - min[0], max[1] - min[1]];
      area = profile.area();
    }
  } catch { /* a declaration that does not resolve: sizes stay zero */ }
  return {
    process: sp.sheet.process, material: meta?.material ?? null, thickness: meta?.thickness ?? null, group: meta?.group ?? null,
    flat, area, pieces, customBuild: sp.build !== sp.sheet.generatedBuild,
    marksArea: null, bridge: null, bridgeCapped: false, gap: null, gapCapped: false, marksOutside: null, solidMatchPct: null,
    at2d: { bridge: null, gap: null, marks: null, outside: null }, at: { bridge: null, gap: null, marks: null, outside: null },
    readErrors: { bridge: null, gap: null, marks: null, marksArea: null },
    evaluated: false,
  };
}

// The size of every PRINTED sub-part in its print (export) pose — what verify fits the
// process profile's bed to in a view holding a sheet part: laser-cut stock never meets
// a print bed, and a printed part is routinely displayed in an assembly pose that is
// not how it prints. Its own cache round, like evaluateProbes: export-pose geometry
// must not evict the view's. One part at a time: an export pose that does not build
// costs that part its size ({ error }, which verify reports), never the report.
function printPoseBboxes(kernel, part, view, built, { p, d }) {
  kernel.beginSubPart?.(`oracle:print:${view}`);
  try {
    const out = {};
    for (const { name } of built) {
      const sp = part.parts[name];
      if (sp?.exportable === false || isSheetPart(sp)) continue;
      try {
        const { min, max } = buildPosed(kernel, part, name, { purpose: "export", view, p, d }).boundingBox();
        out[name] = { size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
      } catch (e) {
        out[name] = { error: String(e?.message || e).slice(0, 200) };
      }
    }
    return out;
  } finally { kernel.endSubPart?.(); }
}

// A sub-part's deviation from its reference solid. xorVolume, volumeDeltaPct and
// bboxDelta are exact (no tolerance); missingVolume, excessVolume and regions come
// from the kernel's _compareSolids (compare.js), at the tolerance the two bounds
// give. A kernel without it, or a comparison it refuses, leaves those out and says
// why in `compareSkipped`.
function deviationFacts(kernel, solid, vol, b, ref, refName) {
  const refVol = ref.volume();
  const rb = ref.boundingBox();
  const inter = solid.intersect(ref).volume();
  const deviation = {
    ref: refName,
    xorVolume: vol + refVol - 2 * inter, // symmetric difference, one boolean
    volumeDeltaPct: refVol > 1e-9 ? (100 * Math.abs(vol - refVol)) / refVol : null,
    bboxDelta: [0, 1, 2].map((i) => Math.max(Math.abs(b.min[i] - rb.min[i]), Math.abs(b.max[i] - rb.max[i]))),
  };
  if (typeof kernel._compareSolids !== "function") return { ...deviation, compareSkipped: "unsupported" };
  const tolerance = compareTolerance(b, { min: rb.min, max: rb.max });
  let c;
  try {
    c = kernel._compareSolids(solid, ref, { tolerance, maxTriangles: COMPARE_MAX_TRIANGLES });
  } catch {
    // The exact fields above stand; a failed comparison must not fail the measure.
    return { ...deviation, compareSkipped: "error" };
  }
  if (c.skipped) return { ...deviation, compareSkipped: c.skipped };
  return {
    ...deviation,
    missingVolume: c.missingVolume,
    excessVolume: c.excessVolume,
    regions: c.regions.map((r) => ({ change: r.change, mm3: r.mm3, at: [...r.at], size: [...r.size] })),
    tolerance,
  };
}

// Headless geometric report for one view of a part (Manifold-only). Reads exact
// solid facts (volume/genus/emptiness) and mesh facts (bbox/area/triangles), plus
// the assembly overlap check plus pair gap distances (near misses are reported,
// never folded into `ok`). All solid facts are read BEFORE assemblyOverlaps,
// which frees the shared kernel's objects at its end. A sub-part that declares
// `reference: "<sub-part or import name>"` also gets a `deviation` fact — the posed
// solid's symmetric-difference volume, volume delta %, and bbox-corner drift
// against that reference (for the `ref*` gate metrics, verify-metrics.js), plus
// where they differ (deviationFacts) — and its overlap with a reference SUB-PART
// is exempt from overlaps and gaps; every other sub-part gets `deviation: null`.
//   → { part, view, measuredMinWall, subparts[], aggregate, overlaps[], gaps[],
//       nearMisses[], ok }
// Adds `clearance` (lineClearance's answer, null when no piece is left to query) to each
// readable entry of `lines` (measureLines'), against `built`'s meshes at the identity, or
// `clearanceError` (the first line of what threw, or "timeout"). A piece is indexed (JS BVH,
// buildIndex) only when some line queries it, at most once per call however many lines do,
// and every index is freed before it returns. `budget` (lineBudget) is checked before each
// piece's index build and before each line's query; once it is spent every line not yet read
// gets `clearanceError: "timeout"`.
const CLEARANCE_TIMEOUT = "timeout";
function addLineClearances(part, view, lines, built, d, budget) {
  const decls = new Map(linesInView(part, view).map((l) => [l.name, l]));
  const meshes = new Map(built.filter(({ mesh }) => mesh?.positions?.length).map(({ name, mesh }) => [name, mesh]));
  const names = [...meshes.keys()];
  const pieces = new Map();
  try {
    budget.run((over) => {
      for (const entry of lines) {
        if (entry.error) continue;
        const decl = decls.get(entry.name);
        try {
          const queried = queriedPieces(decl, names);
          for (const n of queried) {
            if (pieces.has(n)) continue;
            if (over()) throw new Error(CLEARANCE_TIMEOUT);
            pieces.set(n, buildIndex(meshes.get(n)));
          }
          // a line that queries nothing reads null at no cost, whatever is left of the budget
          if (queried.length && over()) throw new Error(CLEARANCE_TIMEOUT);
          entry.clearance = lineClearance(readLine(d, decl), decl, pieces, new Map(), names);
          if (entry.clearance) entry.contact = inContact(entry.clearance, decl);
        } catch (e) {
          delete entry.clearance;
          entry.clearanceError = String(e?.message || e).split("\n")[0].slice(0, 200);
        }
      }
    });
  } finally { disposeIndexes(pieces.values()); }
}

export function measure(kernel, part, view = Object.keys(part.views)[0], params = {}, opts = {}) {
  // The sweeps' clock and deadline (below), read at the start: with no deadline of the
  // caller's (an inspect job passes its report's), they get the report share counted
  // from this call's start, as change tracking counts from the inspect's.
  const sweepNow = opts.now ?? Date.now;
  const sweepDeadline = opts.deadline ?? sweepNow() + REPORT_SHARE_MS;
  // `opts.built` is a build of this view the caller already has. The inspect job
  // needs those meshes anyway — it rasterizes them for silhouette match scoring —
  // and a second buildView here would be a whole duplicate build of the part for
  // nothing. Absent, this measures its own build exactly as it always did.
  // Every param this measurement depends on (spec §4): one sink through every
  // place it resolves params. A caller-supplied view (`opts.built`) is only
  // covered when the caller recorded its build into the same sink (opts.reads);
  // otherwise the result claims no reads and verify reuses it only on identical
  // params.
  const reads = opts.reads ?? newReadSink();
  const readsKnown = !opts.built || !!opts.reads;
  const built = opts.built ?? buildView(kernel, part, view, params, { reads });
  // ONE BVH per sub-part mesh for this call, shared by the two passes that need
  // one: min-wall (inward rays per triangle) and meshGaps (pair distances). They
  // used to index the same mesh objects independently, so every sub-part of a
  // multi-part view was built into a BVH twice — at ~77 bytes/triangle that is a
  // whole second index's worth of build time and peak memory for nothing.
  //
  // This Map is the caller-owned cache cachedBVH documents — see there for why it
  // is a Map of ours and not a module-level WeakMap. It dies with the call. Peak
  // memory is unchanged (meshGaps already held every sub-part's index at once);
  // the cache just fills it earlier. min-wall indexes exactly one mesh, so it is
  // handed the resolved BVH rather than the Map.
  const bvhCache = coreBVHCache();
  // Sample budget for the min-wall pass. A part that declares a min-wall gate (a
  // process profile or an `expect` mentioning it) gets the full resolution, because
  // a gate's verdict rides on the reading. Everything else gets the diagnostic
  // budget: min wall is the single most expensive thing the oracle does — one
  // inward ray per sampled triangle plus the BVH those rays need — and on an
  // ungated part it buys a fact nobody checks, at full price, on every agent edit.
  const minWallSamples = partGatesMinWall(part) ? undefined : DIAGNOSTIC_SAMPLES;
  // Declared wall bands, per sub-part, for exactly these params (Task 5). Resolved
  // once per measure; a bad declaration throws here, which is a measure error.
  const wallBands = opts.minWall ? partWallBands(part, params, reads) : {};
  // Overhang is measured for a part whose print process arms it (dfm-profiles.js
  // overhangAngleFor: a profile carrying `overhang`, or the author's own
  // `overhangArea` expectation) — everything else reads null. verify hands the angle
  // it resolved in (a `process` override changes it); `null` there is an explicit
  // "not checked", not a fallback. The angle used is stamped on the result as
  // `measuredOverhang`, and verify refuses a seed whose stamp disagrees with the
  // angle it needs — the min-wall superset rule's counterpart, since a reading
  // taken against the wrong threshold is worse than none.
  const overhangAngle = opts.overhang !== undefined ? opts.overhang : partOverhangAngle(part);
  // Bed contact is measured for a part whose profile (or orientation, or its own
  // expectation) arms it — dfm-profiles.js bedContactFor. Unlike overhang the reading
  // does not depend on the threshold, so the stamp is a boolean: `measuredBedContact`.
  // verify passes its own answer (a `process` override can arm or disarm it). The same
  // pass reads the footprint cost (dfm-profiles.js footprintFor), so a part whose
  // footprint alone is checked arms it too — here and in verify — and one stamp, and
  // one memo-key bit, covers both readings.
  const bedArmed = (opts.bedContact !== undefined ? opts.bedContact : (partBedContact(part) ?? partFootprint(part))) != null;
  const underside = overhangAngle != null || bedArmed;
  // The flexing members the part declares (`verify.flex`, by feature label — flex-root.js):
  // each gets a root reading on every printed sub-part. One pass over the triangles per
  // member, no index, so it runs on every lap. verify passes its own list; alone, measure
  // reads the part's. The list measured is stamped as `measuredFlex`, which verify
  // compares before reusing a seed.
  const members = flexMembers(opts.flex !== undefined ? opts.flex : part.verify?.flex);
  const flex = members.map((m) => m.labels);
  // A flexing member is read in its print pose too (its tilt off the bed), so the pose
  // is resolved whenever one is declared, as it is for the underside readings.
  const posed = underside || members.length > 0;
  const subBounds = [];
  // Sheet parts: a view holding one sizes each printed sub-part in its print pose
  // (verify fits the bed per part there), and every sheet row gets its 2-D facts under
  // ONE budget for the whole call, charged for 2-D work alone: each sheet's facts() is
  // timed and the next is given what is left, so neither a slow build nor a printed
  // row's min-wall rays between two sheets spend it (the verdict used to depend on
  // declaration order). A view without a sheet part measures exactly as it always has.
  const sheetView = built.some(({ name }) => isSheetPart(part.parts[name]));
  const sheetParams = sheetView ? resolveParams(part, params, undefined, reads) : null;
  // The overhang reading poses each piece for print (printPoseOverhang), which reads the
  // resolved params through place() — recorded into the same sink, since the reading
  // depends on them.
  const poseParams = posed ? (sheetParams ?? resolveParams(part, params, undefined, reads)) : null;
  // A domain's facts get the resolved params on EVERY part, not only where a print
  // pose or a sheet view already resolved them.
  const domainParams = HAS_DOMAIN_FACTS ? (poseParams ?? sheetParams ?? resolveParams(part, params, undefined, reads)) : null;
  // The print-pose sizes are read by one check, the process bed (verify passes whether
  // its profile has one; alone, measure asks the part's own profile), and each costs a
  // second build of the part — so they are built only for a bed.
  const measuredPrintBboxes = sheetView && (opts.printBboxes ?? partHasBed(part));
  const printBboxes = measuredPrintBboxes ? printPoseBboxes(kernel, part, view, built, sheetParams) : null;
  // The clock the budget runs on is Date.now, or a test's own (opts.now).
  const sheetBudget = { left: opts.sheetBudgetMs ?? SHEET_CHECK_BUDGET_MS, now: opts.now ?? Date.now };
  // The solid a `reference` names, or null when it cannot be had. A sub-part wins over
  // an import of the same name (lint refuses the ambiguity). A reference sub-part the
  // view shows is the solid already built; one it does not is built posed for this
  // view, once, and a build that throws leaves the sub-part with no deviation.
  const builtByName = new Map(built.map((x) => [x.name, x.solid]));
  const referenceSolid = (refName) => {
    if (part.parts[refName]) {
      if (!builtByName.has(refName)) {
        let solid = null;
        kernel.beginSubPart?.(`oracle:reference:${view}`);
        try {
          const { p, d } = resolveParams(part, params, undefined, reads);
          solid = buildPosed(kernel, part, refName, { purpose: "display", view, p, d });
        } catch { solid = null; } finally { kernel.endSubPart?.(); }
        builtByName.set(refName, solid);
      }
      return builtByName.get(refName);
    }
    return typeof kernel.import === "function" ? kernel.import(refName) : null;
  };
  const subparts = built.map(({ name, solid, mesh }) => {
    const sheet = isSheetPart(part.parts[name]);
    // A sub-part that is never printed (`exportable: false` — a reference ghost, a
    // probe slab, a placeholder) is not judged for overhang, and neither is a sheet
    // part (laser-cut, never printed). For one that is, the display→print matrix
    // (printPoseOverhang) is read off place() with the resolved params — geometry-free,
    // so it is resolved here, ahead of the memo, which must key on it.
    const printed = part.parts[name]?.exportable !== false && !sheet;
    const printPose = posed && printed && poseParams?.p
      ? displayToPrintPose(part.parts[name], { view, p: poseParams.p, d: poseParams.d })
      : null;
    const printMatrix = printPose?.matrix ?? null;
    // A pose the probes could not read is not the identity: bed contact then reads the
    // export build itself (exportPoseBedContact). Overhang keeps its display-pose
    // fallback — a cost, and unchanged here.
    const exportBed = bedArmed && printPose && !printPose.trusted;
    // Memo key = the inputs this sub-part's facts actually depend on, besides its
    // own geometry hash: whether min-wall ran, at what sample budget and against
    // which declared band, the overhang angle, and whether the sub-part is
    // exportable (it gates overhangArea/overhangAngle/overhangAt via `printed`,
    // below — without it, toggling `exportable` on unchanged geometry would
    // return a stale overhang reading, or a non-exportable ghost would share a
    // real sub-part's entry), and the display→print matrix the overhang reading
    // poses the mesh by (it comes from place() and the params, not the geometry, so
    // a param that moves only the print pose leaves the hash unchanged). Withheld for sheet parts, a declared `reference`
    // sub-part (deviation reads another sub-part or import, which this sub-part's hash
    // does not cover — so a reference change is always measured fresh), any sub-part when the view
    // holds a sheet part (the budgeted 2-D pass and print-pose sizes are
    // call-scoped, not per-sub-part cacheable), and a solid with no `_hash`
    // (nothing to key reuse on).
    const memoKey = opts.memo && !sheetView && !sheet && !part.parts[name]?.reference && solid?._hash && !exportBed && !HAS_DOMAIN_FACTS
      ? JSON.stringify({
        mw: !!opts.minWall, s: minWallSamples ?? null, band: wallBands[name] ?? null,
        oh: overhangAngle ?? null, bc: bedArmed, ex: printed, fx: flex,
        pm: printMatrix ? Array.from(printMatrix) : null,
      })
      : null;
    if (memoKey) {
      const hit = opts.memo.get(name, solid._hash, memoKey);
      // Re-store on a hit: the memo rotates prev→next per round (changes.js), so
      // a hit read only from `prev` and never re-written would be reused every
      // OTHER round, not every round an unchanged sub-part is measured.
      if (hit) { subBounds.push(hit.bounds); opts.memo.set(name, solid._hash, memoKey, hit); return hit; }
    }
    const b = bounds(mesh.positions);
    subBounds.push(b);
    // Resolved lazily and only when asked for: without min-wall, a single-sub-part
    // view (no meshGaps) must still build no index at all. A sheet part casts none:
    // min wall is a print rule, and its laser checks read the 2-D profile instead.
    const mw = opts.minWall && !sheet
      ? minWall(mesh, { bvh: cachedBVH(mesh, bvhCache), maxSamples: minWallSamples, band: wallBands[name] ?? null })
      : null;
    // One pass over the triangles each, no index — cheap enough for every lap. The bed
    // is this sub-part's own lowest Z in its PRINT pose (printPoseUnderside); `printed`
    // (above) says whether it is judged at all.
    const { oh, bc: posedBc } = underside && printed
      ? printPoseUnderside(mesh, printMatrix, { maxAngle: overhangAngle, bed: bedArmed && !exportBed, displayBedZ: b.min[2] })
      : { oh: null, bc: null };
    const exportBc = exportBed ? exportPoseBedContact(kernel, part, name, view, poseParams) : null;
    const bc = exportBc?.error ? null : (exportBc ?? posedBc);
    const vol = solid.volume();
    // The exported file's edges (export-edges.js): the solid is manifold by
    // construction, but the mesh a slicer reads welds vertices at the same position,
    // so two pieces touching along an edge (or faces left exactly coincident) come
    // out with edges shared three or four ways. Read from the display mesh already
    // in hand — the weld merges its split-normal vertices back by position — so it
    // costs no kernel work. Both backends: OCCT's per-face seam copies are
    // bit-identical, so they weld exactly as the 3MF writer welds them. A piece that
    // is never printed (`printed` above) writes no file and is not judged.
    const hasEmpty = typeof solid.isEmpty === "function";
    const exportEdges = printed ? exportEdgeFacts(mesh.positions, mesh.indices) : null;
    const nonEmpty = hasEmpty ? !solid.isEmpty() : mesh.triangles > 0;
    // Deviation-from-reference: only for a sub-part that declares `reference`. It
    // names another sub-part (its posed display solid for this view — built here
    // when the view does not show it — so the reference can be posed) or, failing
    // that, an import (Task 12: the raw import, when this kernel can import at all).
    // Read here, alongside every other solid fact, so it is captured before
    // assemblyOverlaps/cleanup below frees the shared kernel's objects.
    const refName = part.parts[name]?.reference;
    const ref = refName ? referenceSolid(refName) : null;
    const deviation = ref ? deviationFacts(kernel, solid, vol, b, ref, refName) : null;
    const facts = {
      name,
      bbox: size(b),
      bounds: { min: b.min, max: b.max },
      centerOfMass: meshCentroid(mesh.positions, mesh.indices),
      volume: vol,
      surfaceArea: meshArea(mesh.positions, mesh.indices),
      triangleCount: mesh.triangles,
      // Watertight means the FILE is: a non-empty solid whose exported mesh has no open
      // edge and no edge shared by more than two triangles. `exportEdges` says which,
      // how many and where, for a failed reading. A piece never printed is judged on
      // the solid alone (Manifold), or not at all (OCCT).
      watertight: exportEdges
        ? nonEmpty && exportEdges.open === 0 && exportEdges.nonManifold === 0
        : hasEmpty ? !solid.isEmpty() : null,
      exportEdges,
      holes: typeof solid.genus === "function" ? solid.genus() : null,
      deviation,
      minWall: mw?.value ?? null,
      minWallAt: mw?.location ?? null,
      // Sampling accounting, so a report can tell a guaranteed minimum from an
      // upper bound: on a dense mesh min-wall casts from a spread subset rather
      // than every triangle (see min-wall.js). Exact readings say so explicitly,
      // and a sampled run that found no wall still fills these in — `minWall`
      // null with samples accounted for is "looked, found nothing"; null with
      // `measuredMinWall` false is "never looked".
      minWallSampled: mw?.sampled ?? false,
      minWallSamples: mw ? { sampled: mw.sampledTriangles, total: mw.totalTriangles } : null,
      // The declared wall band's worst member (min-wall.js): null unless this
      // sub-part declared `wall` and the pass ran.
      wall: mw?.band && wallBands[name]
        ? { value: mw.band.value, location: mw.band.location, band: wallBands[name], members: mw.band.members }
        : null,
      // Unsupported downward-facing area in mm² (overhang.js), null when the part
      // is not laid out for a bed: bridges and bore ceilings count, by design.
      overhangArea: oh ? oh.area : null,
      overhangAngle: oh?.worstAngle ?? null,
      overhangAt: oh?.at ?? null,
      // How much of the near-bed flat underside rests on the bed (bed-contact.js), in
      // percent, null when the part does not check it: a piece whose flat bottom
      // hovers above a lower knuckle, pin or emboss reads near 0. The two areas (mm²),
      // and how far up the largest hovering face sits and where (display coordinates).
      bedContactPct: bc ? bc.pct : null,
      bedContactArea: bc ? bc.contactArea : null,
      bedHoverArea: bc ? bc.hoverArea : null,
      bedHoverGap: bc?.gap ?? null,
      bedHoverAt: bc?.at ?? null,
      // The footprint (same pass): the share of the piece's silhouette on the bed that
      // actually touches it, in percent (clamped at 100: the silhouette is a
      // raster, a cell or so off along its edges) — near 0 for a
      // piece standing on a point, a line or a curl, which bedContactPct passes since
      // nothing flat hovers, and near 100 for anything that stands on its whole
      // underside, however little of its bounding box that fills (a tube on its rim, a
      // frame, a diagonal bar). Null when not measured or the silhouette is empty. Located at
      // the piece's lowest point, in display coordinates.
      footprintPct: bc && bc.downArea > 0 ? Math.min(100, (100 * bc.contactArea) / bc.downArea) : null,
      footprintAt: bc?.lowestAt ?? null,
      ...(exportBc?.error ? { bedContactError: exportBc.error } : {}),
      // Each declared flexing member's root (flex-root.js), one entry per member group
      // whose label this sub-part's mesh carries: the length of sharp inside corner where
      // the member meets the rest of the part, the sharpest turn, and where the longest
      // stretch sits. Null when nothing is declared; a sheet part is not printed, so none.
      flexRoots: members.length && !sheet
        ? members.map((m) => {
          const r = flexRoot(mesh, m.labels, { printMatrix });
          // A pose the probes could not read is not the display pose: no tilt to report.
          return { feature: m.feature, labels: m.labels, ...r, ...(printPose && !printPose.trusted ? { tilt: null } : {}) };
        }).filter((r) => r.found)
        : null,
      // The process's 2-D facts on a sheet part (sheetRowFacts), null on every other.
      sheet: sheet
        ? sheetRowFacts(kernel, part, name, view, sheetParams, sheetBudget, vol)
        : null,
      ...(printBboxes?.[name]?.size ? { printBbox: printBboxes[name].size } : {}),
      ...(printBboxes?.[name]?.error ? { printBboxError: printBboxes[name].error } : {}),
    };
    if (HAS_DOMAIN_FACTS) stampDomainFacts(facts, part.parts[name], { name, view, p: domainParams.p, d: domainParams.d, volume: vol, bbox: size(b) });
    if (memoKey) opts.memo.set(name, solid._hash, memoKey, facts);
    return facts;
  });

  // Declared probes, evaluated regardless of view (they are part-level facts —
  // per-view probes were exactly the annoyance this replaces) and before
  // assemblyOverlaps/cleanup below frees the kernel's objects. `opts.probes` is
  // `true` or absent (all of them), `false` (none), or a list of probe names (those
  // alone): verify's per-case re-measures pass the names its `_probes` gates read,
  // else `false`, so a probe no gate reads never re-runs its booleans per case.
  const probeNames = !part.probes ? [] : opts.probes === false ? []
    : Array.isArray(opts.probes) ? Object.keys(part.probes).filter((n) => opts.probes.includes(n))
    : Object.keys(part.probes);
  // `opts.profileSheets === true` also keeps the flat shapes those probes returned as
  // drawing data (profile-sheets.js); otherwise no sheet work is done at all.
  const sheets = opts.profileSheets === true && probeNames.length ? createSheetCollector(isShape2D, { now: opts.now ?? Date.now }) : null;
  const probes = probeNames.length ? evaluateProbes(kernel, part, probeNames, params, reads, sheets) : undefined;
  const sheetReport = sheets?.report() ?? null;

  // Pose-mode handles (where each sits and which params it drives), for the view and
  // params measured. Absent on a part with none, so those reports are unchanged; it
  // never fails the measurement (a handle that cannot be read is listed with an error).
  const handles = opts.handles !== false ? handlesReport(part, view, params) : undefined;
  // Declared lines (the top-level `lines` block) read at this pose. Present only when the
  // view has one, so every other report is unchanged; nothing it throws reaches the caller.
  let lines, lineD;
  try {
    if (linesInView(part, view).length) {
      lineD = (domainParams ?? poseParams ?? sheetParams ?? resolveParams(part, params)).d;
      lines = measureLines(part, view, lineD);
    }
  } catch (e) {
    lines = linesInView(part, view).map((l) => ({ name: l.name, on: l.on, error: String(e?.message || e).split("\n")[0].slice(0, 200) }));
  }
  // Each readable line's clearance to the built pieces at this pose (line-contacts.js): the
  // meshes are posed already, so every piece sits at the identity. View-level and computed
  // fresh on every call — it reads every other sub-part's geometry and placement, which no
  // one sub-part's memo key covers, so it never rides on a memoized row. Not read on the
  // quick lap (`opts.gaps: false`, measuredGaps below, which skips the pair distances it is
  // the twin of): each
  // readable line is left with no `clearance` and no `clearanceError`, and verify withholds
  // the lineContacts gate for it. Otherwise on its own LINE_CLEARANCE_BUDGET_MS on the
  // sweeps' clock, ending where the line passes end (the sweep deadline plus LINE_GRACE_MS).
  if (opts.gaps !== false && lines?.some((l) => !l.error)) {
    addLineClearances(part, view, lines, built, lineD,
      lineBudget({ now: sweepNow, ms: LINE_CLEARANCE_BUDGET_MS, end: sweepDeadline + LINE_GRACE_MS }));
  }
  // Which of those a kernel-free cached preview of this view would show (and why the
  // rest are hidden), against the sub-parts a GLB of this view would hold: the ones
  // with triangles. The preview is one THIS version writes (encoder version 7): a cage
  // body whose delivery carries ties stores them, so its handles may re-pose it
  // (previewTieKeys). OPT-IN (`opts.previewHandles: true`, the CLI's measure verb): it
  // probes every handle's range, too slow for the worker's inspect path. Like
  // handlesReport it never fails the measurement — a throw leaves it out.
  let previewHandlesReport;
  if (handles && opts.previewHandles === true) {
    try {
      const fileParams = { ...part.defaults, ...params };
      const drawn = subparts.filter((s) => s.triangleCount > 0).map((s) => s.name);
      previewHandlesReport = previewHandles(part, view, fileParams, drawn,
        { cageKeys: previewTieKeys(kernel, part, view, fileParams, drawn) });
    } catch { previewHandlesReport = undefined; }
  }

  // Pair surface distances from the meshes already built — no kernel dependency,
  // so this reads on OCCT too. nearMisses = the issue-#29 signal: pairs that
  // *almost* touch; overlapping pairs are excluded by name (a fully-contained
  // sub-part has surface distance > 0 but is the overlap gate's business).
  // `opts.gaps: false` is the quick lap's second half (see jobs.js): pair distances
  // are the other ray-casting pass, and they and min-wall share the BVH, so skipping
  // only one leaves the index build standing. The result is `undefined`, NEVER `[]`:
  // pairGapChecks reads an empty table as "measured, and this pair has no distance"
  // and fails a declared gate on it, while an absent table reads as no reading.
  const measuredGaps = opts.gaps !== false;
  const referencePairs = new Set(Object.entries(part.parts)
    .filter(([n, sp]) => sp?.reference && sp.reference !== n && part.parts[sp.reference])
    .map(([n, sp]) => pairKey(n, sp.reference)));
  const hashOf = new Map(built.map(({ name, solid }) => [name, solid?._hash ?? null]));
  const gaps = measuredGaps
    ? (built.length > 1
      ? meshGaps(built, {
        bvhCache,
        prior: opts.memo ? (a, b) => (hashOf.get(a) && hashOf.get(b) ? opts.memo.getPair(a, hashOf.get(a), b, hashOf.get(b)) : undefined) : undefined,
        onPair: opts.memo ? (a, b, g) => { if (hashOf.get(a) && hashOf.get(b)) opts.memo.setPair(a, hashOf.get(a), b, hashOf.get(b), g); } : undefined,
      }).filter((g) => !referencePairs.has(pairKey(g.a, g.b)))
      : [])
    : undefined;
  // Both BVH passes (min-wall above, gaps here) are done: free the indexes this
  // call owns. A native-core index lives in WebAssembly memory until freed; a JS
  // one needs nothing. (A throw before this point leaves them to the core's
  // FinalizationRegistry backstop.)
  disposeBVHs(bvhCache.values());

  // Rebuilds with the same kernel and cleans up at its end — every solid fact
  // above is already read, so this is safe.
  const canIntersect = built.length > 0 && typeof built[0].solid.intersect === "function";
  // `collisions.allow` pairs may touch, so the overlaps gate never reports them.
  // A sub-part and the reference sub-part it is compared against overlap on purpose,
  // so that pair is exempt too (and from gaps, above) — that pair and no other.
  const allow = new Set([...(normalizeCollisions(part)?.allow ?? []), ...referencePairs]);
  const overlaps = canIntersect ? assemblyOverlaps(kernel, part, view, params, { reads, allow }) : [];
  kernel.cleanup?.();

  // Declared motions (verify.sweeps, sweep.js), stepped end to end for contact. View-level
  // and never memoized: a row reads every sub-part across the whole motion, which no one
  // sub-part's hash covers. `opts.sweeps: false` skips them — verify's per-case
  // re-measures pass it, as they pass `probes: false`, so presets do not re-run every
  // sweep. Absent when none is declared, so other reports are unchanged; `[]` in a view
  // where no declared sweep moves anything (a print kit).
  // A row's `ms` is wall time: never compare or hash it.
  //
  // `opts.beforeSweeps({ subparts })` runs first, whether or not any sweep is declared:
  // the inspect job finishes its change tracking there, so the diffs take the shared
  // report deadline before the sweeps do, and the sweeps get only what is left of it.
  //
  // In a view with declared lines each row also reads them (sweep.js), on the line pass's
  // own LINE_SWEEP_BUDGET_MS, one budget for this whole call on the sweeps' clock, and never
  // past the sweep deadline plus LINE_GRACE_MS (the same end verify's other views get). The
  // lines' clearance walks run after every row's length readings, on their own
  // LINE_CLEARANCE_BUDGET_MS with the same end, so they never starve a length reading. A sweep
  // that moves no piece here gives no row but is still read for lines (a line changes
  // through derive alone): `lineSweeps`, `{ name, lines, linesSampled }` per such sweep,
  // present only when there is one, so `sweeps` (and the sweepContacts gate on it) is
  // exactly what it is without lines.
  opts.beforeSweeps?.({ subparts });
  const stillRows = [];
  const sweeps = opts.sweeps !== false && part.verify?.sweeps
    ? runSweeps(kernel, part, view, params, {
      deadline: sweepDeadline, now: sweepNow, stillRows,
      lineBudget: lineBudget({ now: sweepNow, end: sweepDeadline + LINE_GRACE_MS }),
      clearanceBudget: lineBudget({ now: sweepNow, ms: LINE_CLEARANCE_BUDGET_MS, end: sweepDeadline + LINE_GRACE_MS }),
    })
    : undefined;
  if (sweeps) kernel.cleanup?.();

  const overlapping = new Set(overlaps.map((o) => pairKey(o.a, o.b)));
  const gapThreshold = opts.gapThreshold ?? GAP_THRESHOLD;
  const nearMisses = (gaps ?? []).filter(
    (g) => g.distance > CONTACT_EPS && g.distance < gapThreshold && !overlapping.has(pairKey(g.a, g.b)),
  );

  // Bone lengths and body sizes (limb-sections.js), for a part whose derive returns posed
  // limbs, read off the meshes already built. Two spaces meet here. A limb's frames are in
  // part coordinates: the space build() returns its result in, whatever rigid moves build()
  // made itself. Each mesh is in display coordinates: build() and then place(). So a frame is
  // carried by place() alone, which is the probe's "place" scope; a "full" probe would add
  // build()'s own moves, which the mesh already carries. A sub-part whose place() pose the
  // probe cannot trust is not read. Absent when derive returns no limb, so every other
  // report is unchanged. What limbFacts cannot read becomes a warning, never a silent drop.
  let limbs;
  const limbWarnings = [];
  const limbParams = typeof part.derive === "function" && built.length
    ? domainParams ?? poseParams ?? sheetParams ?? resolveParams(part, params, undefined, reads)
    : null;
  // A derive that returns no limb costs no probe.
  if (limbParams && holdsLimbs(limbParams.d)) {
    const { p, d } = limbParams;
    const sections = [];
    for (const { name, mesh } of built) {
      const probe = probeSubPartPose(part.parts[name], { view, purpose: "display", p, d }, { scope: "place" });
      if (probe.trusted) sections.push({ name, mesh, matrix: probe.pose.length ? composePose(probe.pose) : null });
    }
    const warn = (message) => limbWarnings.push({ part: "limbs", message });
    try { limbs = limbFacts(d, sections, { warn }); } catch (e) {
      limbs = undefined;
      warn(`limbs could not be read: ${String(e?.message || e).split("\n")[0].slice(0, 200)}`);
    }
  }

  const ub = subparts.length ? unionBounds(subBounds) : { min: [0, 0, 0], max: [0, 0, 0] };
  const weighted = subparts.filter((s) => s.centerOfMass !== null);
  const totalVol = weighted.reduce((a, s) => a + s.volume, 0);
  const aggCom = weighted.length && Math.abs(totalVol) > 1e-9
    ? [0, 1, 2].map((i) => weighted.reduce((a, s) => a + s.volume * s.centerOfMass[i], 0) / totalVol)
    : null;
  const aggregate = {
    bbox: size(ub),
    bounds: { min: ub.min, max: ub.max },
    centerOfMass: aggCom,
    volume: subparts.reduce((a, s) => a + s.volume, 0),
    surfaceArea: subparts.reduce((a, s) => a + s.surfaceArea, 0),
    triangleCount: subparts.reduce((a, s) => a + s.triangleCount, 0),
  };
  return {
    part: part.meta?.title ?? view,
    view,
    // Whether this measurement cast min-wall rays at all — stamped by the pass
    // that did (or didn't) do the work, so a consumer never has to be told. A
    // result with this false carries `minWall: null` on every sub-part because
    // nothing measured it, which reads identically to "no reading available";
    // verify's seeding rule turns on exactly this distinction (see verify.js).
    measuredMinWall: !!opts.minWall,
    // Params this measurement read (undefined = unknown: a caller-built view).
    reads: readsKnown ? expandReads(reads) : undefined,
    // The overhang angle every sub-part's `overhangArea` was measured against,
    // or null when the pass did not run — read by verify's seed gate, never a
    // caller's claim.
    measuredOverhang: overhangAngle ?? null,
    // Whether the bed-contact pass ran — the same kind of stamp, read by the same gate.
    measuredBedContact: bedArmed,
    // The footprint is read by the same pass, so the same stamp.
    measuredFootprint: bedArmed,
    // The flexing-member groups whose roots were read (flex-root.js), as measured —
    // verify reuses a seed only when it read every group this run declares.
    measuredFlex: flex,
    // Companion stamp to measuredMinWall, and read the same way: whether the pass
    // ran, said by the pass itself rather than claimed by whoever holds the result.
    measuredGaps,
    // In a view holding a sheet part: whether the print-pose sizes were built (verify
    // reuses a seed for a bed only when they were). Absent everywhere else.
    ...(sheetView ? { measuredPrintBboxes } : {}),
    subparts,
    // The kernel's build warnings, `{ part, message }` as the app's meshes message has them
    // (a caller-supplied build that carries none counts as none).
    // Then any limb that could not be read, as `{ part: "limbs", message }`.
    warnings: [...built.flatMap(({ name, warnings }) => (warnings ?? []).map((message) => ({ part: name, message }))), ...limbWarnings],
    aggregate,
    overlaps,
    gaps,
    nearMisses,
    // Present only when the part declares probes AND this run evaluated them —
    // a probe error stays inside its own entry and never reaches `ok` below.
    ...(probes ? { probes } : {}),
    // Present only with `profileSheets: true` and a probe that returned a drawing:
    // `profileSheets` and `profileDrawingsSkipped` (profile-sheets.js).
    ...(sheetReport ?? {}),
    ...(handles ? { handles } : {}),
    ...(lines ? { lines } : {}),
    ...(previewHandlesReport ? { previewHandles: previewHandlesReport } : {}),
    ...(sweeps ? { sweeps } : {}),
    ...(stillRows.length ? { lineSweeps: stillRows } : {}),
    ...(limbs ? { limbs } : {}),
    ok: subparts.every((s) => s.watertight !== false) && overlaps.length === 0,
  };
}
