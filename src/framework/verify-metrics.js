// Metric registry: name → how to pull the value out of facts, whether a failure
// is a hard gate or a warning, and the diagnostics attached to a non-pass check:
// `hint` (required — the report contract promises one on every fail/warn),
// `pattern` (optional stable ERROR-PATTERNS.md#<id>), `locate` (optional
// [x,y,z] source), `note` (optional caveat about HOW the value was measured,
// attached whatever the status — a passing-but-sampled reading is exactly the
// case a reader needs told about), `feature` (optional: the labelled feature the
// reading is about, stamped whatever the status), `unavailable` (+ `unavailableHint`:
// a null reading is a finding to warn about, not an inert skip). `manifoldOnly`
// facts are null on OCCT parts.
//
// This lives one level above framework/oracle/ deliberately: the set of legal
// `verify.expect` metrics is part of the PartDefinition CONTRACT, which both the
// verify runner (oracle/verify.js) and the linter (partforge/lint) must agree on.
// Keeping it here lets the linter import the vocabulary without reaching
// measure.js, which pulls in the geometry kernels. Its one import is the process
// registry, whose closure is import-free in turn (the process descriptors,
// sheet/constants.js, lint/finding.js) — so the linter's stays kernel-free.
import { PROCESSES } from "./process/registry.js";
import { DOMAINS } from "./domains/registry.js";
import { sweepContactBlocks } from "./collide/pairs.js";
import { lineErrorWhy, limitNumbers, worseLimit, hasLimit, rangeText } from "./lines/read.js";

// `bounds` is written the way measure() reports it — `bounds: { min: [x,y,z], max:
// [x,y,z] }` — so a reader who copies the shape of a measurement gets a legal
// expectation: `bounds: { min: ">=[0,0,0]", max: "<=[220,220,250]" }`. It is the one
// COMPOUND metric: its value is an object of `sides`, each an ordinary vector
// expectation checked on its own and reported as `bounds.min` / `bounds.max`. Either
// side may be left out; nothing else may sit under it (boundsSpecError).
export const BOUNDS_FORM = 'bounds: { min: ">=[x,y,z]", max: "<=[x,y,z]" }';
const BOUNDS_HINT = `write ${BOUNDS_FORM} — either side may be left out, and * skips an axis`;

function boundsMetric(bounds, minHint, maxHint) {
  return { kind: "gate", hint: BOUNDS_HINT, sides: {
    min: { kind: "gate", form: "vector", extract: (f) => bounds(f)?.min, hint: minHint },
    max: { kind: "gate", form: "vector", extract: (f) => bounds(f)?.max, hint: maxHint },
  } };
}

// The flat spellings `bounds` replaced. Still evaluated, so a part written against
// them keeps verifying, but `legacy` keeps them out of everything that TEACHES the
// vocabulary: lint's list of valid metrics and its did-you-mean (teachableMetrics).
function legacyBounds(bounds, minHint, maxHint) {
  return {
    boundsMin: { kind: "gate", form: "vector", legacy: "bounds", extract: (f) => bounds(f)?.min, hint: minHint },
    boundsMax: { kind: "gate", form: "vector", legacy: "bounds", extract: (f) => bounds(f)?.max, hint: maxHint },
  };
}

// The declared probe a path names, and the keys after it: the longest declared name the
// path equals or starts with (followed by a dot), so a probe whose own name has a dot is
// read by its whole name. A name the part does not declare throws, as an unknown metric does.
// Here, not in oracle/verify.js, because lint resolves the same paths (verify-unknown-metric).
export function resolveProbePath(path, probeNames) {
  const name = probeNames.filter((n) => path === n || path.startsWith(`${n}.`)).sort((a, b) => b.length - a.length)[0];
  if (name === undefined) {
    throw new Error(`_probes: "${path}" is not a declared probe${probeNames.length ? ` (part declares: ${probeNames.join(", ")})` : " (the part declares no probes)"}`);
  }
  return { name, keys: path === name ? [] : path.slice(name.length + 1).split(".") };
}

// The metric names a reader should be shown: every registry key but the legacy ones.
export const teachableMetrics = (registry) => Object.keys(registry).filter((k) => !registry[k].legacy);

// Why a compound metric's value is malformed, or null when it is well formed. verify
// throws with it and lint reports it, so both say the same thing.
export function sidesSpecError(metric, reg, spec) {
  const sides = Object.keys(reg.sides);
  const form = metric === "bounds" ? BOUNDS_FORM : `${metric}: { ${sides.join(", ")} }`;
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    let shown;
    try { shown = JSON.stringify(spec); } catch { shown = String(spec); }
    return `${metric} takes an object { ${sides.join(", ")} }, got ${shown} — write ${form}`;
  }
  const keys = Object.keys(spec);
  const unknown = keys.filter((k) => !sides.includes(k));
  if (unknown.length) {
    return `${metric} accepts only ${sides.map((k) => `"${k}"`).join(" and ")}, got ${unknown.map((k) => `"${k}"`).join(", ")} — write ${form}`;
  }
  if (!keys.length) return `${metric} needs at least one of ${sides.join(" or ")} — write ${form}`;
  return null;
}

// The flexing-member readings (oracle/flex-root.js, `verify.flex`): what each failure
// means and what fixes it.
export const FLEX_ROOT_HINT = "a part that flexes (a snap arm, buckle prong, clip or cantilever tab) meets the rest of the part through too small a root fillet, or none — bending concentrates the stress at that corner and the member snaps off at its root. Round the root to at least the process's share of the member's thickness (half, on every built-in profile): `s.fillet({ r, edges: { near: [x, y, z] } })` on the joined solid, or a filleted corner drawn into a 2-D profile, split so the member is its own labelled solid (one extrude carries one label, and a member labelled with its body has no root to read), and keep that fillet clear of whatever the member slides into. A grip rib or barb on the member is part of it: list its label with the member's, `flex: [[\"Arm\", \"Arm rib\"]]`";
export const FLEX_STRAIN_HINT = "at its declared deflection this member's root strain (1.5 × thickness × deflection / length², a straight cantilever) is over what the material takes for a one-time snap — it yields or cracks at the root. Lengthen the member, thin it, or reduce its travel (a shallower undercut, a lead-in that spreads the snap over more of the stroke); a member tapered to half its thickness at the tip bends ~60% further at the same root strain. If the mesh misreads its bending thickness, declare it: `flex: [{ feature, deflection, thickness }]`";
export const FLEX_TILT_HINT = "this member runs up off the bed from its root in the print pose, so its layers stack across its root — and a layer bond is a fraction of the in-plane strength, so it snaps along a layer line. Lay the member flat: pose the piece in `place(..., { purpose: \"export\" })` so the arm lies along the bed (its root corner then sits in one layer), or split the part so the arm prints flat; a standing arm the user keeps is a cost (`accept: [\"standing\"]`) — use PETG or anneal, and round the root generously";
// The flexing member a sub-part's row answers for: the one whose root is worst (least
// radius over what it needs — `required`, stamped by verify from the profile's share of
// its thickness), among those that meet the rest of the sub-part and have a corner to
// read; null when none does. Exported for verify, whose expr must name that member's need.
export const worstFlexRoot = (s) => (s.flexRoots ?? []).filter((r) => r.attached && r.rootRadius != null)
  .reduce((w, r) => (w == null || (r.required ?? 1) > 0 && r.rootRadius / (r.required ?? 1) < w.rootRadius / (w.required ?? 1) ? r : w), null);
const worstFlexStrain = (s) => (s.flexRoots ?? []).filter((r) => r.strain != null)
  .reduce((w, r) => (w == null || r.strain > w.strain ? r : w), null);
const worstFlexTilt = (s) => (s.flexRoots ?? []).filter((r) => r.attached && r.tilt != null)
  .reduce((w, r) => (w == null || r.tilt > w.tilt ? r : w), null);
const mm = (v) => Math.round(v * 100) / 100;
const memberLine = (r) => {
  if (!r.attached) return "never meets the rest of this sub-part";
  if (r.rootRadius === 0) return `sharp root (${Math.round(r.maxTurn)}°, ${r.sharpLength.toFixed(1)} mm of corner)`;
  if (r.rootRadius == null) return "no inside corner at its root";
  const need = r.required != null ? `, needs ≥ ${mm(r.required)} (${mm(r.thicknessUsed ?? r.thickness)} mm thick)` : "";
  return `root radius ${mm(r.rootRadius)} mm${need}`;
};

// Every registered domain's oracle.metrics joined to the core and sheet vocabulary.
// A name already present is a LOAD error naming both sides — a silent overwrite would
// change what an authored expectation measures, and nothing downstream would notice.
function mergeMetrics(out, metrics, owner) {
  for (const [name, metric] of Object.entries(metrics)) {
    if (Object.hasOwn(out, name)) {
      throw new Error(`verify-metrics: ${owner} metric "${name}" collides with an existing sub-part metric of that name`);
    }
    out[name] = metric;
  }
  return out;
}
function withDomainMetrics(base) {
  const out = { ...base };
  // Sheet parts (sheetPart(), partforge/geometry): each process's own checks. verify
  // volunteers them on every sheet sub-part; an author may declare them like any other.
  // The processes may come from a domain, so they go through the same guard.
  for (const proc of PROCESSES) mergeMetrics(out, proc.metrics, `process "${proc.id}"`);
  for (const d of DOMAINS) mergeMetrics(out, d.oracle.metrics, `domain "${d.id}"`);
  return out;
}

export const SUBPART_METRICS = withDomainMetrics({
  holes: { kind: "gate", manifoldOnly: true, extract: (s) => s.holes,
    hint: "genus is wrong — an unintended tunnel exists or an intended bore is blocked; make cut tools pierce fully (overcut past the faces)" },
  // Judged on the exported mesh (oracle/export-edges.js), not the solid alone: an edge
  // the file shares three or more ways is what a slicer reports as "non-manifold
  // edges", even when the solid itself is valid.
  watertight: { kind: "gate", manifoldOnly: true, extract: (s) => s.watertight,
    hint: "the exported mesh is not a clean closed surface — slicers will report non-manifold or open edges at the reported location. Usual causes: two pieces that touch along only an edge or a point (overlap them by 0.1 mm or more, or move them apart), faces left exactly flush by a union or cut (overlap or overcut by 0.1 mm or more), or a cut that exactly grazes a surface",
    pattern: "boolean-not-watertight",
    locate: (s) => s.exportEdges?.at ?? null,
    note: (s) => {
      const e = s.exportEdges;
      if (!e || (e.open === 0 && e.nonManifold === 0)) return null;
      const parts = [];
      if (e.nonManifold) parts.push(`${e.nonManifold} non-manifold edge${e.nonManifold === 1 ? "" : "s"}`);
      if (e.open) parts.push(`${e.open} open edge${e.open === 1 ? "" : "s"}`);
      return `the exported mesh has ${parts.join(" and ")} — what a slicer counts on import`;
    } },
  volume: { kind: "gate", extract: (s) => s.volume,
    hint: "solid volume is out of range — a feature is missing, doubled, or a governing parameter is mis-scaled" },
  surfaceArea: { kind: "gate", extract: (s) => s.surfaceArea,
    hint: "surface area is out of range — detail features (facets, ribs, textures) are missing or doubled" },
  triangleCount: { kind: "gate", extract: (s) => s.triangleCount,
    hint: "triangle count is out of range — tessellation quality or feature count changed unexpectedly" },
  bbox: { kind: "gate", form: "vector", extract: (s) => s.bbox,
    hint: "bounding box is out of range — check the governing dimensions and the part's orientation" },
  centerOfMass: { kind: "gate", form: "vector", extract: (s) => s.centerOfMass,
    hint: "center of mass is outside the expected region — mass is distributed differently than intended; check feature placement or a mis-scaled sub-part" },
  bounds: boundsMetric((s) => s.bounds,
    "the low corner is out of range — the part is positioned or oriented differently than expected",
    "the high corner is out of range — the part is positioned or oriented differently than expected"),
  ...legacyBounds((s) => s.bounds,
    "the low corner is out of range — the part is positioned or oriented differently than expected",
    "the high corner is out of range — the part is positioned or oriented differently than expected"),
  minWall: { kind: "warn", extract: (s) => s.minWall,
    hint: "thinnest wall is at the reported location — increase the governing wall/thickness parameter or reduce the intersecting feature's depth",
    pattern: "minwall-sliver-triangles",
    locate: (s) => s.minWallAt,
    // Two sampled outcomes, and the second is the one that most needs saying: a
    // sampled run that found NO wall reports minWall null, which without this note
    // is indistinguishable from a part nobody measured. `sampled` counts triangles
    // the walk selected, not rays cast — degenerate triangles are skipped.
    note: (s) => {
      if (!s.minWallSampled || !s.minWallSamples) return null;
      const { sampled, total } = s.minWallSamples;
      return s.minWall == null
        ? `no reading from the ${sampled} of ${total} triangles sampled — not a clean bill of health; a thin spot may exist between samples`
        : `sampled ${sampled} of ${total} triangles — an upper bound; a thinner spot may exist between samples`;
    } },
  // Unsupported downward-facing area (oracle/overhang.js), in mm². Measured for a
  // part whose print process carries an `overhang` angle (the process alone arms it)
  // or that asserts it; elsewhere `extract` returns null and check() skips it.
  // A cost, never a gate or a warning: needing supports is a design choice with a
  // price (a bridge reads as a ceiling and cannot be told apart), so it is listed
  // under `costs` and the user may accept it (`verify.accept: ["supports"]`).
  overhangArea: { kind: "cost", costId: "supports", extract: (s) => s.overhangArea,
    hint: "unsupported downward-facing surface at the reported location — reorient the part so the face is vertical or on the bed, chamfer it to the process's overhang angle, split it into a bridged or supported feature; when the user chooses supports instead, record it with verify.accept: [\"supports\"]",
    locate: (s) => s.overhangAt,
    note: (s) => (s.overhangAngle != null ? `steepest unsupported face ${s.overhangAngle.toFixed(1)}° from vertical` : null) },
  // How much of a printed piece's near-bed flat underside rests on the bed
  // (oracle/bed-contact.js), in percent. Measured for a part whose FDM profile carries
  // `bedContact` (or, with no profile, `orientation: "print"`; or this expectation itself);
  // elsewhere `extract` returns null and check() skips it. A GATE, unlike overhangArea:
  // a flat bottom hovering above a lower knuckle or emboss is a failed print in any
  // orientation, and a flat face cannot be mistaken for anything else.
  bedContactPct: { kind: "gate", extract: (s) => s.bedContactPct,
    hint: "this piece's flat underside sits just above the bed, because something lower (a knuckle, a pin, a boss, or lettering on the bottom) touches first — exporters and slicers rest the piece on that lowest point, so the flat face prints in mid-air. Trim the piece flat at the bed plane (cut everything below z = 0 in its print pose), or raise or shorten the lower feature so the flat face is the lowest; a recess meant to clear the bed can declare a lower bedContactPct",
    pattern: "piece-hovers-above-bed",
    locate: (s) => s.bedHoverAt,
    note: (s) => (s.bedHoverGap != null
      ? `${s.bedHoverArea.toFixed(1)} mm² of flat underside sits ${s.bedHoverGap.toFixed(2)} mm above the bed; ${s.bedContactArea.toFixed(1)} mm² touches it`
      : null) },
  // The footprint (measure.js, from bed contact's pass): the flat contact area over the
  // piece's silhouette on the bed, in percent. Measured where bed contact is, plus where the
  // profile carries `footprint` or the author declares it. A COST, like overhangArea: a
  // piece on a point or a line prints with a brim or a raft, which the user may choose
  // (`accept: ["footprint"]`); bedContactPct passes such a piece, since nothing hovers.
  footprintPct: { kind: "cost", costId: "footprint", extract: (s) => s.footprintPct,
    hint: "the share of this piece's silhouette on the bed (its outline in the print pose) that actually touches it is small — it stands on a point, a line or a curve, which reads near zero, so the first layer has almost nothing to hold on to and the piece can tip or pull loose. Lay it on its flat face, add a flat foot or pad at its lowest point, or print it with a brim (accept: [\"footprint\"] records that choice)",
    pattern: "piece-stands-on-nothing",
    locate: (s) => s.footprintAt },
  // A declared flexing member's root (oracle/flex-root.js, `verify.flex`): its fillet
  // radius in mm, 0 where it is sharp. One row per sub-part, like every print metric:
  // `actual` is the WORST member's reading (least radius over what it needs), `feature`
  // names it, and `note` lists every member the sub-part carries. Measured on a sub-part
  // carrying a declared label; elsewhere `extract` is null — "no root to read" rather than
  // an inert skip, since an authored expectation with nothing declared, or on a member
  // that never meets the body, is a mistake to point at. A GATE under any process or
  // none: the root is the same in any orientation and the stress concentration is the
  // same in any material.
  flexRoot: { kind: "gate", extract: (s) => { const w = worstFlexRoot(s); return w ? mm(w.rootRadius) : null; },
    hint: FLEX_ROOT_HINT,
    pattern: "flex-root-sharp",
    locate: (s) => worstFlexRoot(s)?.at ?? null,
    feature: (s) => worstFlexRoot(s)?.feature ?? null,
    unavailable: "no root to read",
    unavailableHint: "flexRoot reads the root of a member named in `verify.flex` — declare the flexing member there by its feature label, and label it (`.label(\"Arm\")`) apart from the body it grows from, so this sub-part carries a member that meets the rest of the part",
    note: (s) => {
      const rows = s.flexRoots ?? [];
      return rows.length ? rows.map((r) => `"${r.feature}": ${memberLine(r)}`).join("; ") : null;
    } },
  // A declared flexing member's root strain at its declared deflection, in percent
  // (verify stamps `strain` from the member's measured length and thickness — 1.5·t·y/L²,
  // a straight cantilever). The worst member per sub-part. An ADVISORY: the formula is a
  // first approximation (a taper, a curve or a hook changes it), read against the
  // process's `strain`.
  flexStrain: { kind: "warn", extract: (s) => { const w = worstFlexStrain(s); return w ? Math.round(w.strain * 100) / 100 : null; },
    hint: FLEX_STRAIN_HINT,
    pattern: "flex-strain-over",
    feature: (s) => worstFlexStrain(s)?.feature ?? null,
    note: (s) => {
      const rows = (s.flexRoots ?? []).filter((r) => r.strain != null);
      return rows.length ? rows.map((r) => `"${r.feature}": ${(Math.round(r.strain * 100) / 100).toFixed(2)}% at ${r.deflection} mm (${mm(r.length)} mm long, ${mm(r.thicknessUsed ?? r.thickness)} mm thick)`).join("; ") : null;
    } },
  // How far the way a declared flexing member runs from its root (never its width —
  // flex-root.js) rises off the bed in the print pose, in degrees (0 lying flat, 90
  // standing) — the worst member per sub-part. A COST
  // (`standing`), armed by an FDM profile's `flexTilt`: an arm the user prints standing is
  // a choice with a price, not a defect, and resin (isotropic) never asks.
  flexTilt: { kind: "cost", costId: "standing", extract: (s) => { const w = worstFlexTilt(s); return w ? Math.round(w.tilt * 10) / 10 : null; },
    hint: FLEX_TILT_HINT,
    pattern: "flex-member-standing",
    feature: (s) => worstFlexTilt(s)?.feature ?? null,
    note: (s) => {
      const rows = (s.flexRoots ?? []).filter((r) => r.attached && r.tilt != null);
      return rows.length ? rows.map((r) => `"${r.feature}": ${Math.round(r.tilt)}° off the bed`).join("; ") : null;
    } },
  // `s.deviation` (measure.js) exists only for a sub-part declaring `reference:
  // "<import name>"`; on every other sub-part `extract` returns null, which
  // `check()` already reports as status "skip" rather than a fail — the
  // no-reference path needs nothing here.
  // The declared wall band's worst member (min-wall.js `band`): the member thickness
  // farthest from the range the part declared, located. Range form only — `form` is
  // read by the linter's verify-bad-expr rule only. A warning like minWall,
  // because it is a sampled ray reading: a sample can miss the widest spot, never
  // invent one. `unavailable` is the skip message when no ray fell in the window.
  wall: { kind: "warn", form: "range", extract: (s) => s.wall?.value ?? null,
    hint: "wall thickness drifts from the declared band at the reported location — a fillet radius, an offset or a boolean tool there is not tracking the wall",
    locate: (s) => s.wall?.location ?? null,
    unavailable: "no wall in band",
    note: (s) => {
      if (!s.wall) return null;
      const sampled = s.minWallSampled && s.minWallSamples ? ` (sampled ${s.minWallSamples.sampled} of ${s.minWallSamples.total} triangles)` : "";
      return `${s.wall.members} rays read as this wall${sampled}`;
    } },
  refXorVolume: { kind: "gate", extract: (s) => s.deviation?.xorVolume ?? null,
    hint: "the rebuild's symmetric difference vs its reference import is too large — compare the ghost overlay, then adjust the governing dimensions toward the measured reference" },
  refVolumeDeltaPct: { kind: "gate", extract: (s) => s.deviation?.volumeDeltaPct ?? null,
    hint: "rebuild volume differs from the reference import by more than the allowed percentage — a feature is missing, doubled, or mis-scaled vs the reference" },
  refBboxDelta: { kind: "gate", form: "vector", extract: (s) => s.deviation?.bboxDelta ?? null,
    hint: "the rebuild's bounding-box corners drift from the reference import — check overall dimensions and that the rebuild is aligned to the reference's coordinates" },
});
// A sweep row that found a contact: a finished one that is not clear, or one the deadline
// stopped after it found one that counts (an allowed touch or rub never does, nor, on a
// sweep that may touch, a contact whose depth it never read).
const firstBlocking = (s) => s.contacts?.find((c) => sweepContactBlocks(s, c)) ?? null;
const sweepHit = (s) => s.clear === false || (s.skipped === "timeout" && !!firstBlocking(s));
// A row that answered: it ran (a no-motion animation has nothing to run, so it answers
// clear), or it stopped with a contact in hand.
const sweepRan = (s) => !s.skipped || s.skipped === "no-motion" || sweepHit(s);
// A contact on a sweep that may touch whose depth the clock stopped before it was read end
// to end: neither clear nor a collision, so it withholds the gate for the whole view —
// unless some row has a contact that counts, which fails it whatever else is unread.
const depthUnread = (r) => !!r.sweeps?.some((s) => s.contacts?.some((c) => c.depthUnread));
const DEPTH_UNREAD_HINT = "these pieces stay in contact along the motion and the time budget ran out before their depth could be read. Give the moving pair a running gap (for example 0.2 mm between knuckle faces, a bore larger than its pin) so the sweep can prove it clear, or run npx partforge measure for the long budget.";
const SWEEP_WITHHELD_HINT = "no declared sweep ran to its end, so this gate has no verdict and verify.ok is withheld — see the `sweeps` warning for which sweeps stopped and why; run them alone with `npx partforge measure <part>` (a longer budget) or fix the unreadable ones `npx partforge lint` names";
function sweepContacts(r) {
  if (!r.sweeps) return null;
  // a known contact wins over an unread depth: the gate fails on what is known
  const hits = r.sweeps.filter(sweepHit).length;
  if (hits) return hits;
  if (depthUnread(r)) return null;
  if (r.sweeps.length && !r.sweeps.some(sweepRan)) return null;
  return 0;
}

// The declared lines' readings along the declared sweeps (oracle/lines.js `sweepLines`, one
// per line per row that read lines), each with the row it came from: the contact rows
// (`r.sweeps`) and the line-only rows of sweeps that move no piece in the view
// (`r.lineSweeps`, which sweepContacts never reads).
const lineRows = (r) => [...(r.sweeps ?? []), ...(r.lineSweeps ?? [])];
const lineReadings = (r) => lineRows(r).flatMap((s) => (s.lines ?? []).map((reading) => ({ reading, row: s })));
// The first line reading that could not be read along its motion, with its row.
const sweepLineUnread = (r) => lineReadings(r).find(({ reading }) => reading.error != null) ?? null;
// The first declared line that could not be read at the measured pose.
const poseLineUnread = (r) => (r.lines ?? []).find((l) => l.error != null) ?? null;
// A line error without readLine's own `line "<name>": ` prefix, which the message names already.
const lineWhy = lineErrorWhy;
// Words an unread line: where it failed and why.
function unreadText(r, { pose = false } = {}) {
  const atPose = pose ? poseLineUnread(r) : null;
  if (atPose) return `line "${atPose.name}" could not be read at the measured pose: ${lineWhy(atPose)}`;
  const hit = sweepLineUnread(r);
  if (!hit) return null;
  const { reading, row } = hit;
  const where = `sweep "${row.name}"${row.view ? ` in view "${row.view}"` : ""}`;
  return `line "${reading.name}" could not be read along ${where}${reading.at != null ? ` (at ${reading.at})` : ""}: ${lineWhy(reading)}`;
}
const LINE_UNREAD_HINT = "a declared line could not be read, so this gate has no verdict and verify.ok is withheld — fix the line's source so it reads at the measured pose and at every value the sweep passes through (see `lines` in npx partforge measure)";
function lineDrift(r) {
  if (!r.lines || !r.sweeps) return null;
  if (!lineRows(r).length) return 0;
  if (sweepLineUnread(r)) return null;
  const drifts = lineReadings(r).map(({ reading }) => reading.drift).filter((v) => typeof v === "number");
  return drifts.length ? Math.max(...drifts) : null;
}
function lineBend(r) {
  // any unread line withholds it, whatever the other lines read: its ratio is unknown
  if (poseLineUnread(r) || sweepLineUnread(r)) return null;
  const ratios = [...lineReadings(r).map(({ reading }) => reading.bendMin), ...(r.lines ?? []).map((l) => l.bendRatio)]
    .filter((v) => typeof v === "number");
  return ratios.length ? Math.min(...ratios) : null;
}

// A reading's limits for the gate: the ones the line declares, and a rope's least bend ratio
// (`minBendRatio`) as a `bend` limit in ratios. A line's own `bend` limit (a cable's, in mm)
// stands in for the ratio, so one bend is never judged twice.
function limitsOf(reading, ratio, at) {
  const own = reading.limits ?? [];
  const min = reading.minBendRatio;
  if (own.some((l) => l.what === "bend") || typeof ratio !== "number" || typeof min !== "number") return own;
  return [...own, { what: "bend", value: ratio, limit: min, unit: "ratio", ok: ratio >= min, at }];
}
// Each (line, what) pair past its limit, at the measured pose or along a sweep, with its worst
// reading: `[{ line, limit }]`, the pose's lines first.
function limitsPast(r) {
  const past = new Map();
  const add = (line, limits) => {
    for (const limit of limits) {
      if (limit.ok) continue;
      const k = `${line}\u0000${limit.what}`;
      if (!past.has(k) || worseLimit(limit, past.get(k).limit)) past.set(k, { line, limit });
    }
  };
  for (const l of r.lines ?? []) add(l.name, limitsOf(l, l.bendRatio));
  for (const { reading } of lineReadings(r)) add(reading.name, limitsOf(reading, reading.bendMin, reading.bendMinAt));
  return [...past.values()];
}
// A limit known to be past wins over an unread line, as a known contact does in lineContacts
// (a reading that stopped partway along a sweep keeps the limits it had read).
function lineLimits(r) {
  if (!r.lines && !lineReadings(r).length) return null;
  const n = limitsPast(r).length;
  if (n) return n;
  if (poseLineUnread(r) || sweepLineUnread(r)) return null;
  return limitDeclared(r) ? 0 : null;
}
// Whether any line has something to be judged on. With none, 0 would say that a rope nobody
// gave a limit, or the clear way in front of a connector, had met its limits.
const limitDeclared = (r) => [...(r.lines ?? []), ...lineReadings(r).map(({ reading }) => reading)].some(hasLimit);
// "bend 9.8 mm, limit 12 mm (at 90)", "kink 20°, limit 5°", "bend ratio 15, limit 18",
// "12.5° outside a joint's range (at 0)".
function limitText({ what, value, limit, unit, at }) {
  const where = at != null ? ` (at ${+at.toFixed(2)})` : "";
  if (what === "range") return rangeText({ value, limit, unit }) + where;
  const ratio = unit === "ratio";
  const [v, max] = limitNumbers({ value, limit, unit: ratio ? "" : unit });
  return `${what}${ratio ? " ratio" : ""} ${v}, limit ${max}${where}`;
}

// The (line, piece) pairs a declared line is in contact with: at the measured pose
// (`r.lines[i].contact`, which measure() stamps from the line's own `clearance` limit through
// oracle/line-contacts.js's inContact, so no BVH is imported here) and in every sweep row's
// `contacts`. Distinct pairs, first reading kept: `{ line, piece, at }`.
function lineContactPairs(r) {
  const seen = new Map();
  const add = (line, piece, at) => { const k = `${line}\u0000${piece}`; if (!seen.has(k)) seen.set(k, { line, piece, at: at ?? null }); };
  for (const l of r.lines ?? []) if (l.contact && l.clearance) add(l.name, l.clearance.b, l.clearance.at);
  for (const { reading } of lineReadings(r)) for (const c of reading.contacts ?? []) add(reading.name, c.b, c.at);
  return [...seen.values()];
}
// The first line whose clearance could not be read, at the pose or along a sweep.
const clearanceUnread = (r) => (r.lines ?? []).find((l) => l.clearanceError != null)
  ?? lineReadings(r).map(({ reading }) => reading).find((l) => l.clearanceError != null) ?? null;
// The first readable line whose pose clearance was never read: measure() skips the reading on
// the quick lap (`gaps: false`) and leaves the line with no `clearance` (not even null, which
// says no piece was left to query) and no `clearanceError`.
const clearanceSkipped = (r) => (r.lines ?? [])
  .find((l) => l.error == null && l.clearance === undefined && l.clearanceError == null) ?? null;
// A known contact wins over an unread line or clearance: the gate fails on what is known,
// as sweepContacts does with an unread depth.
function lineContacts(r) {
  if (!r.lines) return null;
  const n = lineContactPairs(r).length;
  if (n) return n;
  if (poseLineUnread(r) || sweepLineUnread(r) || clearanceUnread(r) || clearanceSkipped(r)) return null;
  return 0;
}
// Only the quick lap's skip is unread: nothing else is wrong with the lines.
const onlySkipped = (r) => !unreadText(r, { pose: true }) && !clearanceUnread(r) && !!clearanceSkipped(r);

export const VIEW_METRICS = {
  bbox: { kind: "gate", form: "vector", extract: (r) => r.aggregate.bbox,
    hint: "the assembled view exceeds its size limit — shrink the assembly or pick a process with a larger bed" },
  volume: { kind: "gate", extract: (r) => r.aggregate.volume,
    hint: "total assembly volume is out of range — a sub-part is missing, doubled, or mis-scaled" },
  overlaps: { kind: "gate", extract: (r) => r.overlaps.length,
    hint: "sub-parts interpenetrate near the reported location — adjust placement or add clearance in derive()",
    locate: (r) => r.overlaps[0]?.location ?? null },
  // The declared motions (verify.sweeps, oracle/sweep.js) that met another sub-part. A row
  // that ran counts when it found a contact, and so does one the deadline stopped AFTER it
  // found one (that contact is real); a stopped or unreadable row with none is verify's
  // volunteered `sweeps` warning instead. When every row stopped short so none ran, there
  // is no reading and the gate is withheld (`withheld`), never a 0; `[]` (no declared sweep
  // moves anything in this view) reads 0. No `sweeps` key (none declared, or a measurement
  // taken with `sweeps: false`, as verify's other cases are) is a plain skip. A contact
  // whose depth the clock never finished reading (`depthUnread`) withholds it too.
  sweepContacts: { kind: "gate", extract: sweepContacts,
    withheld: (r) => (!r.sweeps?.length || sweepContacts(r) !== null ? null
      : depthUnread(r) ? "not evaluated — a declared sweep stopped before it read how deep a contact presses in"
      : "not evaluated — every declared sweep stopped short (time budget or unreadable), so none was checked"),
    withheldHint: (r) => (depthUnread(r) ? DEPTH_UNREAD_HINT : SWEEP_WITHHELD_HINT),
    hint: "a declared motion comes closer than its clearance to another sub-part (at a clearance of 0 or below: presses in deeper than it allows, by the contact's `depth`) — the first contact, its pair and the param driving it are reported; fix the geometry the contact names (move the axis outside both bodies, cut the swing relief, open the gap); write freeRange (the contact-free span) as the control's range only when that stop is intended; for a deliberate rub (a detent) give that sweep a negative clearance of the rub's depth; use collisions.allow only for contact that is the design at every position (meshing gears, a bearing)",
    skipMessage: "not measured — verify runs the declared sweeps on one case only (the first it measures), and none when verify.sweeps declares none",
    pattern: "sweep-contacts",
    locate: (r) => {
      const row = r.sweeps?.find(sweepHit);
      return row ? firstBlocking(row)?.at ?? row.minClearance?.at ?? null : null;
    } },
  // How much a declared line's length changes along the declared sweeps (mm): the largest
  // `drift` over every row's readings, a sweep that moves no piece in this view included
  // (measure's `lineSweeps`: a line changes through derive alone). No line in the view, or
  // no `sweeps` key (none declared, or a case measured without them), is a plain skip; it
  // reads 0 only when no declared sweep runs in this view at all (`sweeps: []` and no
  // `lineSweeps`: every sweep's `views` leaves the view out, or it drives a goal handle). A
  // line that could not be read along a motion (an error, or "timeout" when the line pass's
  // budget ran out) has no verdict, so the gate is withheld — and so it is when no row read
  // a line at all.
  lineDrift: { kind: "gate", extract: lineDrift,
    withheld: (r) => {
      if (!r.lines || !r.sweeps || !lineRows(r).length || lineDrift(r) !== null) return null;
      const bad = unreadText(r);
      return bad ? `not evaluated — ${bad}` : "not evaluated — no declared sweep read a line";
    },
    withheldHint: (r) => (sweepLineUnread(r) ? LINE_UNREAD_HINT : SWEEP_WITHHELD_HINT),
    hint: "the line's span lengths change along the motion, so a rope tensioned at one pose goes slack (or overloads) at another — move the termination onto the drum axis, keep the pulley concentric with its pivot, or tension the line at the pose where it is shortest (lengthMinAt)",
    skipMessage: "not measured — lineDrift reads the declared lines along the declared sweeps, which verify runs on one case only (the first it measures); it needs a `lines` entry in this view and verify.sweeps",
    pattern: "line-drift",
    locate: () => null },
  // The smallest bend ratio (sheave diameter over line diameter) a declared line meets: at
  // the measured pose (`r.lines`) and along the declared sweeps (each reading's `bendMin`).
  // Read from `r.lines` alone on a case or a quick lap without sweeps. Withheld when any
  // declared line could not be read (at the pose or along a sweep), whatever the others
  // read; a skip when no line wraps anything that has a ratio.
  lineBend: { kind: "gate", extract: lineBend,
    withheld: (r) => { const bad = unreadText(r, { pose: true }); return bad ? `not evaluated — ${bad}` : null; },
    withheldHint: LINE_UNREAD_HINT,
    hint: "the line bends round a drum or pulley too small for its diameter (the ratio is sheave diameter over line diameter) — it wears and loses strength there; enlarge that drum or pulley, or use a thinner, more flexible line",
    skipMessage: "not measured — no declared line in this view wraps a drum or pulley with a bend ratio",
    pattern: "line-bend" },
  // The number of distinct (line, limit) pairs a declared line is past, each judged against
  // what that line itself declares (`limits`, or a rope's `minBendRatio`), so a rope and two
  // cables can share a view, which one `lineBend` number cannot serve. Read at the measured
  // pose and along the declared sweeps; from the pose alone without sweeps, a quick lap
  // included. Withheld when a line could not be read, as lineBend is, unless a limit is
  // already known to be past, which fails it, and when no line in the view has a limit
  // (hasLimit). Beside one that has, a line without counts nothing. The note words the first pair's worst reading.
  lineLimits: { kind: "gate", extract: lineLimits,
    withheld: (r) => {
      if (lineLimits(r) !== null) return null;
      const bad = unreadText(r, { pose: true });
      if (bad) return `not evaluated — ${bad}`;
      return r.lines || lineReadings(r).length ? "not evaluated — no line in this view has a limit to be held to" : null;
    },
    withheldHint: (r) => (unreadText(r, { pose: true }) ? LINE_UNREAD_HINT : "give the line a limit (a rope's `minBendRatio`; a `harness` cable always has its `minBend`), or leave lineLimits out of this part"),
    note: (r) => {
      const p = limitsPast(r)[0];
      return p ? `line "${p.line}": ${limitText(p.limit)}` : null;
    },
    hint: "a line is past a limit it declares — bend: lengthen the loop or move its clips apart; twist: lengthen the run along the axis; kink: turn the clip's dir along the cable; flip: head the cable toward the loop's bulge as it leaves the first clip, and back from the bulge side as it arrives at the second; range: the joint turns further than the crossing's `range`, where nothing was sized or looked for — make `range` the joint's whole travel",
    skipMessage: "not measured — no declared line in this view",
    pattern: "line-limits" },
  // The number of distinct (line, piece) pairs where a declared line comes within its
  // `clearance` of a piece it does not `allow`: at the measured pose and at every sampled
  // value along the declared sweeps (oracle/line-contacts.js). From the pose alone on a case
  // measured without sweeps. The quick lap reads no clearance at all, so there the gate is
  // withheld ("not measured (quick check)"). A line, or a clearance, that could not be read
  // (a "timeout" included) withholds the gate unless a contact is already known, which fails
  // it with the count found. The note names the first contact's line and piece.
  lineContacts: { kind: "gate", extract: lineContacts,
    withheld: (r) => {
      if (!r.lines || lineContacts(r) !== null) return null;
      if (onlySkipped(r)) return "not measured (quick check)";
      const bad = unreadText(r, { pose: true });
      if (bad) return `not evaluated — ${bad}`;
      const c = clearanceUnread(r);
      return `not evaluated — a line's clearance could not be read: ${c?.clearanceError ?? "unknown"}`;
    },
    withheldHint: (r) => (onlySkipped(r) ? "re-run this check without `quick` to read the lines' clearance" : LINE_UNREAD_HINT),
    note: (r) => {
      const c = lineContactPairs(r)[0];
      return c ? `line "${c.line}" touches piece "${c.piece}"` : null;
    },
    hint: "a line comes closer than its clearance to a piece — the contact names the line, the piece and where; if the line runs on that piece (a drum, a termination block), list it in the line's allow; otherwise move the piece or reroute the line",
    skipMessage: "not measured — no declared line in this view",
    pattern: "line-contacts",
    locate: (r) => lineContactPairs(r)[0]?.at ?? null },
  centerOfMass: { kind: "gate", form: "vector", extract: (r) => r.aggregate.centerOfMass,
    hint: "the assembly's center of mass is outside the expected region — a sub-part is mis-placed or mis-scaled" },
  bounds: boundsMetric((r) => r.aggregate.bounds,
    "the assembly's low corner is out of range — check placement or orientation",
    "the assembly's high corner is out of range — check placement or orientation"),
  ...legacyBounds((r) => r.aggregate.bounds,
    "the assembly's low corner is out of range — check placement or orientation",
    "the assembly's high corner is out of range — check placement or orientation"),
};
