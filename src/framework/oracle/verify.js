import { parseAssertion, evaluateAssertion } from "./assert-dsl.js";
import { measure as defaultMeasure } from "./measure.js";
import { runSweeps, normalizeSweeps } from "./sweep.js";
import { LINE_GRACE_MS, LINE_CLEARANCE_BUDGET_MS, lineBudget } from "./lines.js";
import { relativePlacements, samePlacements } from "../collide/sweep-targets.js";
import { REPORT_SHARE_MS } from "./changes.js";
import { pairKey, CONTACT_EPS } from "./gaps.js";
import { sweepContactBlocks } from "../collide/pairs.js";
import { heldCheck } from "./held.js";
import { flexMembers } from "./flex-members.js";
import { resolveProfile, overhangAngleFor, bedContactFor, footprintFor, rootFilletFor, strainFor, flexTiltFor } from "./dfm-profiles.js";
import { expandExpectations, partGatesMinWall } from "./gates.js";
import { relevanceHash } from "../param-deps.js";
import { SUBPART_METRICS, VIEW_METRICS, sidesSpecError, FLEX_ROOT_HINT, worstFlexRoot, resolveProbePath } from "../verify-metrics.js";
import { processById } from "../process/registry.js";
import { SHEET_DOC_ID, SHEET_CHECKS_NOTICE, SHEET_READ_ERROR_HINT } from "../sheet/constants.js";
import { uncoveredMotions, motionHint } from "../collide/motion-coverage.js";
// Re-exported for the callers that read them from here; their one home is sheet/constants.js.
export { SHEET_CHECKS_NOTICE, SHEET_READ_ERROR_HINT } from "../sheet/constants.js";

// Re-exported for backwards compatibility: the registries moved to framework/ so
// the linter can read the metric vocabulary without importing a geometry kernel.
export { SUBPART_METRICS, VIEW_METRICS };

// An expectation is a bare expression (string/number/boolean) or { expr, hint }.
const normalizeExpectation = (spec) =>
  spec !== null && typeof spec === "object" && !Array.isArray(spec) && "expr" in spec
    ? { expr: spec.expr, hint: spec.hint }
    : { expr: spec, hint: undefined };

const PAIR_HINTS = {
  contact: "the pair should touch but doesn't — grow the joining feature or move the mating datum so the faces meet",
  clearance: "the pair's free-fit gap is out of the declared range — adjust the mating dimensions or the declared clearance",
  nearMiss: "sub-parts nearly touch here — if they should meet, declare the pair in verify.expect._view.contacts and close the gap; if a free fit is intended, declare it under clearance",
};

// Pair-wise view checks: `contacts` (must touch), `clearance` (assertion DSL vs
// the measured pair distance), and warnings for undeclared near misses. These are
// per-pair, so they live outside the scalar VIEW_METRICS registry but emit the
// same structured check objects.
function pairGapChecks(facts, { contacts, clearance }, subPartNames) {
  const checks = [];
  const declared = new Set();
  const names = new Set(facts.subparts.map((s) => s.name));
  // The part's full sub-part vocabulary (when the caller knows it): a declared
  // name absent from THIS case's facts but present in the part is an
  // enabled()-gated sub-part that is off for this case → skip, don't throw.
  // A name in neither set is a typo → throw. Without the vocabulary (bare
  // evaluateCase callers) the case's own names are the vocabulary.
  const known = subPartNames ? new Set(subPartNames) : names;
  const requirePair = (a, b, what) => {
    if (a === b) throw new Error(`${what}: a pair must name two different sub-parts, got ["${a}", "${b}"]`);
    let absent = false;
    for (const n of [a, b]) {
      if (names.has(n)) continue;
      if (!known.has(n)) throw new Error(`${what}: unknown sub-part "${n}" (view has: ${[...names].join(", ")})`);
      absent = true;
    }
    return absent; // true = valid pair, but a sub-part is disabled in this case
  };
  const gapFor = (a, b) => facts.gaps?.find((g) => pairKey(g.a, g.b) === pairKey(a, b));
  const disabledSkip = (base) => ({ ...base, actual: null, status: "skip", pass: null, message: "sub-part disabled in this case" });
  // No gap table at all = legacy facts → skip. A table that MERELY LACKS the pair
  // = the sub-part built empty (meshGaps skips empty meshes) → a declared gate
  // must fail loudly, not skip, or verify.ok would vouch for an unverified pair.
  // `measuredGaps === false` says the pass was deliberately skipped (a quick lap);
  // an absent stamp is a legacy result, whose skip stays exactly as untagged as it
  // has always been rather than retroactively withholding verdicts.
  const gapsSkipped = facts.measuredGaps === false;
  const noReading = (base) => (facts.gaps
    ? { ...base, actual: null, status: "fail", pass: false,
        message: "no measured distance for the pair",
        hint: "one sub-part produced no mesh (an empty solid?) — fix the build before trusting this gate" }
    : { ...base, actual: null, status: "skip", pass: null,
        ...(gapsSkipped
          ? { unevaluated: true, message: "not measured (quick check)",
              hint: "re-run this check without `quick` to measure pair distances" }
          : { message: "unavailable" }) });

  if (contacts != null && !Array.isArray(contacts)) {
    throw new Error(`contacts: must be an array of ["a", "b"] pairs, got ${JSON.stringify(contacts)}`);
  }
  for (const pair of contacts ?? []) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error(`contacts: each entry must be an ["a", "b"] pair, got ${JSON.stringify(pair)}`);
    }
    const [a, b] = pair;
    const disabled = requirePair(a, b, "contacts");
    declared.add(pairKey(a, b));
    const base = { scope: "view", subpart: `${a}×${b}`, metric: "contact", kind: "gate", expr: "touching" };
    if (disabled) { checks.push(disabledSkip(base)); continue; }
    const g = gapFor(a, b);
    if (!g) { checks.push(noReading(base)); continue; }
    const overlapping = (facts.overlaps ?? []).some((o) => pairKey(o.a, o.b) === pairKey(a, b));
    if (overlapping || g.distance <= CONTACT_EPS) {
      checks.push({ ...base, actual: g.distance, status: "pass", pass: true, message: overlapping ? "in contact (overlapping)" : "in contact" });
    } else {
      checks.push({ ...base, actual: g.distance, status: "fail", pass: false,
        message: `${g.distance.toFixed(3)}mm apart, expected touching`,
        hint: PAIR_HINTS.contact, pattern: "near-miss-gap", location: g.at });
    }
  }

  for (const [key, spec] of Object.entries(clearance ?? {})) {
    const pair = key.split("×").map((s) => s.trim());
    if (pair.length !== 2 || !pair[0] || !pair[1]) throw new Error(`clearance: pair key must be "a×b", got "${key}"`);
    const [a, b] = pair;
    const disabled = requirePair(a, b, "clearance");
    declared.add(pairKey(a, b));
    const { expr, hint: partHint } = normalizeExpectation(spec);
    const base = { scope: "view", subpart: `${a}×${b}`, metric: "clearance", kind: "gate", expr: String(expr) };
    if (disabled) { checks.push(disabledSkip(base)); continue; }
    const g = gapFor(a, b);
    if (!g) { checks.push(noReading(base)); continue; }
    const { pass, message } = evaluateAssertion(parseAssertion(expr), g.distance);
    const out = { ...base, actual: g.distance, status: pass ? "pass" : "fail", pass, message };
    if (!pass) { out.hint = partHint ?? PAIR_HINTS.clearance; out.pattern = "near-miss-gap"; out.location = g.at; }
    checks.push(out);
  }

  for (const g of facts.nearMisses ?? []) {
    if (declared.has(pairKey(g.a, g.b))) continue;
    checks.push({ scope: "view", subpart: `${g.a}×${g.b}`, metric: "nearMiss", kind: "warn",
      expr: "intent undeclared", actual: g.distance, status: "warn", pass: false,
      message: `${g.distance.toFixed(3)}mm gap`, hint: PAIR_HINTS.nearMiss,
      pattern: "near-miss-gap", location: g.at });
  }
  return checks;
}

function check(scope, subpart, metric, spec, registry, factsObj, accept = []) {
  const reg = registry[metric];
  if (!reg) throw new Error(`unknown ${scope} metric "${metric}"${subpart ? ` on sub-part "${subpart}"` : ""}`);
  const { expr, hint: partHint } = normalizeExpectation(spec);
  const actual = reg.extract(factsObj);
  const base = { scope, subpart, metric, kind: reg.kind, expr: String(expr),
    ...(reg.kind === "cost" ? { accepted: accept.includes(reg.costId) } : {}) };
  if (actual === null || actual === undefined) {
    if (reg.manifoldOnly) return { ...base, actual, status: "skip", pass: null, message: "n/a (OCCT backend)" };
    if (metric === "minWall") {
      const out = { ...base, actual, status: "warn", pass: null, message: "min wall unavailable",
        hint: partHint ?? "no min-wall reading for this mesh — treat thin features as unverified" };
      // A missing reading still has a HOW: a sampled run whose rays all missed says
      // so here, rather than reading like a mesh min-wall never looked at.
      const note = reg.note?.(factsObj);
      if (note) out.note = note;
      return out;
    }
    // `reg.unavailable` marks a metric whose "no reading" is a real, actionable
    // finding rather than an inert skip — today only `wall`: a declared band with
    // zero members means the wall the part is tracking may have drifted away from
    // the window entirely, which is exactly the case a silent skip would hide (a
    // 2 mm wall collapsed to 0.9 mm under "1.8..2.2" has no members, and `ok` must
    // not stay true for that). Data-driven on the registry entry, not a second
    // `metric === "wall"` literal, so a future metric opts in the same way minWall
    // did before it had its own branch.
    if (reg.unavailable) {
      const out = { ...base, actual, status: "warn", pass: null, message: reg.unavailable,
        hint: partHint ?? reg.unavailableHint ?? "no ray read as this wall — the declared band may not match the geometry (check minWall for the real thickness), or a sampled run missed it" };
      const note = reg.note?.(factsObj);
      if (note) out.note = note;
      return out;
    }
    // `reg.withheld` marks a "no reading" that must withhold ok rather than skip past it
    // (sweepContacts when every declared sweep stopped short): unevaluated, as a quick
    // lap's gates are.
    const withheld = reg.withheld?.(factsObj);
    if (withheld) return { ...base, actual, status: "skip", pass: null, unevaluated: true, message: withheld, hint: partHint ?? (typeof reg.withheldHint === "function" ? reg.withheldHint(factsObj) : reg.withheldHint) };
    return { ...base, actual, status: "skip", pass: null, message: reg.skipMessage ?? "unavailable" };
  }
  const { pass, message } = evaluateAssertion(parseAssertion(expr), actual);
  const status = pass ? "pass" : reg.kind === "warn" ? "warn" : reg.kind === "cost" ? "cost" : "fail";
  const out = { ...base, actual, status, pass, message };
  // The labelled feature a reading is about (flexRoot's worst member), whatever the verdict.
  const feature = reg.feature?.(factsObj);
  if (feature) out.feature = feature;
  // A measurement caveat rides along whatever the verdict — a min-wall reading
  // taken from a sample still passed, but the reader should know it was a sample.
  const note = reg.note?.(factsObj);
  if (note) out.note = note;
  if (!pass) {
    out.hint = partHint ?? reg.hint;
    // `pattern` names an ERROR-PATTERNS.md entry; a sheet metric names the guide
    // section instead (`doc: "sheet-parts"`), which rides the same field.
    const pattern = reg.pattern ?? reg.doc;
    if (pattern) out.pattern = pattern;
    const loc = reg.locate?.(factsObj);
    if (loc) out.location = loc;
  }
  return out;
}

// Every check one declared metric yields: one, or one per side of a compound metric
// (`bounds: { min, max }` → `bounds.min`, `bounds.max`), each judged by `check()` against
// its side's own registry entry. A malformed compound value throws, as a malformed
// expression does.
function checksFor(scope, subpart, metric, spec, registry, factsObj, accept = []) {
  const reg = registry[metric];
  if (!reg?.sides) return [check(scope, subpart, metric, spec, registry, factsObj, accept)];
  const bad = sidesSpecError(metric, reg, spec);
  if (bad) throw new Error(`${scope === "view" ? "_view" : subpart}: ${bad}`);
  return Object.entries(spec).map(([side, sideSpec]) => {
    const name = `${metric}.${side}`;
    return check(scope, subpart, name, sideSpec, { [name]: reg.sides[side] }, factsObj, accept);
  });
}

// ── sheet parts ──────────────────────────────────────────────────────────────
// A view holding a sheet part (sheetPart(), partforge/geometry — measure() stamps
// its row with `sheet`) is judged per part: the process profile's bed fits each
// PRINTED sub-part in its print pose (measure()'s `printBbox`), since laser-cut stock
// never meets a print bed; a sheet part gets only what the part declared for it, plus
// its process's own checks VOLUNTEERED. A volunteered check is a fact the oracle
// offers, exactly like an undeclared near miss: it warns when it fails and never
// counts toward `declared`/`evaluated` (isDeclared, in verify() below), so it can
// never make verify.ok true on its own — without that, a sheet-only part with no
// verify block would jump from "no expectations declared" to a pass.
const PRINT_POSE_NOTE = "measured in the print (export) pose";

// SHEET_CHECKS_NOTICE (sheet/constants.js) stands in for a sheet's budget-gated
// volunteered checks when its 2-D budget ran out (measure()'s `sheet.evaluated` false):
// one warning, never `unevaluated` — a check nobody declared must not withhold a verdict.
// The one exception is motion: a moving piece no declared sweep covers withholds verify.ok
// (sweepCoverage, below; spec 2026-11-12-moving-fits-swept-design.md, decision 2).

// A DECLARED sheet check the budget withheld: `unevaluated`, as a quick lap's is, so it
// withholds verify.ok — and it says how to get a verdict. Either the budget ran out
// before this check, or the profile was priced too complex to start the checks at all
// (process/laser/descriptor.js); the hint covers both, as the notice's does.
const SHEET_BUDGET_HINT = "The 2-D sheet checks did not fit their time budget — it ran out before this check, or the profile was too complex to start them — so this check has no verdict and verify.ok is withheld. What they spend time on is edges, curved ones most: round holes crowded close to each other or to an edge, and corners rounded tighter than about the sheet thickness, cost the most.";

// The print checks: measure() casts no rays and runs no overhang pass on a sheet part.
// Declared on one, each is a skip — declared, never evaluated, so a sheet-only forge
// that declares only these has no verdict rather than a vacuous pass.
const PRINT_ONLY = new Set(["minWall", "wall", "overhangArea", "bedContactPct", "footprintPct", "flexRoot", "flexStrain", "flexTilt"]);
const PRINT_ONLY_HINT = "minWall, wall, overhangArea, bedContactPct, footprintPct, flexRoot, flexStrain and flexTilt are print checks, and a sheet part is cut, not printed: nothing measures them here. For a laser part declare sheetBridge (the narrowest web or finger) or sheetGap (the narrowest hole or slot) instead.";

// A sheet reading the geometry engine could not take (SheetFacts.readErrors): a
// volunteered check warns with the reason; a declared one warns with it too, and is
// `unevaluated`, so it withholds verify.ok exactly as a budget-withheld one does. As a bare
// skip it counted neither way, and one other declared check that passed made verify.ok true
// over a check that was never taken — the rule at the top of this file, a declared gate
// fails loudly and never skips.
// On a valid profile a read error is the checker's own limit, so the hint
// (SHEET_READ_ERROR_HINT, sheet/constants.js — the kit's README repeats it, and it stays
// one text) never blames the contour first.

// One sheet row: the declared expectations, then the process's checks the part did
// not declare, volunteered.
function sheetRowChecks(s, declaredExp) {
  const out = [];
  const proc = processById(s.sheet.process);
  const outOfTime = s.sheet.evaluated === false;
  const budgeted = (metric) => SUBPART_METRICS[metric]?.budgeted === true;
  const unread = (c, metric) => (c.actual == null ? SUBPART_METRICS[metric]?.readError?.(s) ?? null : null);
  const readFailure = (c, why) => ({ ...c, message: `not measured — ${why}`, hint: SHEET_READ_ERROR_HINT, pattern: SHEET_DOC_ID });
  for (const [metric, expr] of Object.entries(declaredExp)) for (const c of checksFor("subpart", s.name, metric, expr, SUBPART_METRICS, s)) {
    if (PRINT_ONLY.has(metric)) {
      out.push({ scope: c.scope, subpart: c.subpart, metric, kind: c.kind, expr: c.expr, actual: null, status: "skip", pass: null,
        message: "not measured on a sheet part", hint: PRINT_ONLY_HINT, pattern: SHEET_DOC_ID });
    } else if (!proc && c.actual == null) {
      // A sheet naming no registered process (lint's sheet-invalid): nothing reads it.
      out.push({ ...c, status: "skip", pass: null, message: `not measured: no "${s.sheet.process}" process`,
        hint: "This sheet part names a process partforge does not know, so no sheet check reads it; lint's sheet-invalid says which. Use sheetPart() with a known process.", pattern: SHEET_DOC_ID });
    } else if (outOfTime && budgeted(metric) && c.actual == null) {
      out.push({ ...c, status: "skip", pass: null, unevaluated: true, message: "not evaluated (2-D check budget)",
        hint: SHEET_BUDGET_HINT, pattern: SHEET_DOC_ID });
    } else {
      const why = unread(c, metric);
      out.push(why ? readFailure({ ...c, status: "warn", pass: null, unevaluated: true }, why) : c);
    }
  }
  let noticed = false;
  for (const [metric, expr] of Object.entries(proc?.checks(s.sheet) ?? {})) {
    if (Object.hasOwn(declaredExp, metric)) continue;
    if (outOfTime && budgeted(metric)) {
      if (!noticed) out.push({ scope: "subpart", subpart: s.name, ...SHEET_CHECKS_NOTICE });
      noticed = true;
      continue;
    }
    const c = check("subpart", s.name, metric, expr, SUBPART_METRICS, s);
    const why = unread(c, metric);
    out.push({ ...(why ? readFailure({ ...c, status: "warn", pass: null }, why) : c), volunteered: true });
  }
  return out;
}

// ── sweeps ───────────────────────────────────────────────────────────────────
// A declared sweep that stopped short is a VOLUNTEERED warning (the sheet checks' rule:
// it never counts toward declared/evaluated, so it never moves ok): the sweepContacts
// gate counts only the rows that ran, and without this a sweep the report deadline
// stopped would vanish from the verdict. One warning per reason, naming every sweep.
const SWEEP_TIMEOUT_HINT = "these sweeps did not fit the report's time budget, so nothing checked their motion for contact; run them on their own — `npx partforge measure <part>` gives sweeps a longer budget, or declare fewer at a time in verify.sweeps (one sweep per run when each is long)";
const SWEEP_UNREADABLE_HINT = "these sweeps could not run (the error follows each name), so nothing checked their motion for contact; `npx partforge lint` names an unknown param, handle, preset or animation — fix the sweep's target or remove it";
// SWEEPS WHERE THE MOTION IS (spec 2026-11-12-moving-fits-swept-design.md, A: "Every view
// is scanned, whatever view is being verified"). The hosting app verifies a part's FIRST
// view, and a hinge often turns only in a later one (`assembly`), so each declared sweep
// ENTRY runs in EVERY view where it moves something: the verified view's rows (`ownRows`,
// from measure) first, then each other view in `part.views` order, under the same
// deadline; those rows carry `view`. Every view, not the first that moves it: two views can
// pose one motion differently (an exploded view lifts the lid clear while `assembly` swings
// it through the base), and motion coverage credits a declared sweep in every view.
// Entries, not declarations: a handle expands to one entry per DOF ("<key>.<param>").
// A view that shows the same sub-parts and poses an entry's moving pieces against every
// other one (the set the engine collides, non-exportable pieces included) exactly
// as a view already swept for that entry (sweep-targets.js relativePlacements, at the
// motion scan's samples) would give the same row, so it is not swept again; an entry that
// rebuilds a sub-part is never matched, and runs in every view that moves it. An entry that
// cannot run (unreadable, no motion) is reported once. Past the deadline an entry still
// costs the geometry-free motion scan in each view that finds it there, and gets a
// `skipped: "timeout"` row carrying that view, which names it in the timed-out warning.
// Never throws: a view or entry that cannot be read adds nothing.
function sweepsElsewhere(kernel, part, view, params, ownRows, deadline) {
  const decl = part.verify?.sweeps;
  if (!decl || typeof decl !== "object" || Array.isArray(decl)) return [];
  const full = { ...part.defaults, ...params };
  const reported = new Set(ownRows.map((r) => r.name));
  const swept = new Map(); // entry name → relativePlacements of each view it was swept in
  const remember = (name, at) => { if (at) swept.set(name, [...(swept.get(name) ?? []), at]); };
  const placementsOf = (v, s) => {
    try { return relativePlacements(part, v, full, s); } catch { return null; }
  };
  const entriesIn = (v) => {
    try { return normalizeSweeps(part, v, params); } catch { return []; }
  };
  for (const s of entriesIn(view)) if (!s.skip && reported.has(s.name)) remember(s.name, placementsOf(view, s));
  const out = [];
  // one line-pass budget for every other view's rows (oracle/lines.js LINE_SWEEP_BUDGET_MS),
  // ending where measure's does, at the deadline plus LINE_GRACE_MS, and one clearance-walk
  // budget (LINE_CLEARANCE_BUDGET_MS) with the same end
  const lines = lineBudget({ now: Date.now, end: deadline + LINE_GRACE_MS });
  const clearance = lineBudget({ now: Date.now, ms: LINE_CLEARANCE_BUDGET_MS, end: deadline + LINE_GRACE_MS });
  for (const other of Object.keys(part.views ?? {})) {
    if (other === view) continue;
    const run = [], at = new Map();
    for (const s of entriesIn(other)) {
      if (s.skip) { if (!reported.has(s.name)) run.push(s); continue; }
      const here = placementsOf(other, s);
      if (here && swept.get(s.name)?.some((seen) => samePlacements(seen, here))) continue;
      at.set(s.name, here);
      run.push(s);
    }
    if (!run.length) continue;
    let rows;
    try {
      rows = runSweeps(kernel, part, other, params, { deadline, now: Date.now, entries: run, lineBudget: lines, clearanceBudget: clearance });
    } catch {
      continue;
    }
    if (rows.length) kernel.cleanup?.();
    for (const r of rows) {
      reported.add(r.name);
      remember(r.name, at.get(r.name));
      out.push({ ...r, view: other });
    }
  }
  return out;
}

function sweepNotices(rows) {
  const out = [];
  const note = (expr, message, hint) => out.push({ scope: "view", subpart: null, metric: "sweeps", kind: "warn", expr,
    actual: null, status: "warn", pass: null, message, hint, volunteered: true });
  // A row stopped after it found a contact names it: that contact is real, and the gate counts it.
  // a row run in another view (sweepsElsewhere) names it: one entry can have a row per view
  const named = (r) => (r.view ? `${r.name} (view ${JSON.stringify(r.view)})` : r.name);
  const timedOut = rows.filter((r) => r.skipped === "timeout").map((r) => {
    const c = r.contacts?.find((x) => sweepContactBlocks(r, x));
    return c ? `${named(r)} (contact found at ${Number.isInteger(c.from) ? c.from : c.from.toFixed(2)}: ${pairKey(c.a, c.b)})` : named(r);
  });
  if (timedOut.length) note("ran", `${timedOut.length} sweep(s) stopped at the time budget: ${timedOut.join(", ")}`, SWEEP_TIMEOUT_HINT);
  const unreadable = rows.filter((r) => r.skipped === "unreadable").map((r) => (r.error ? `${named(r)} (${r.error})` : named(r)));
  if (unreadable.length) note("readable", `${unreadable.length} sweep(s) could not run: ${unreadable.join(", ")}`, SWEEP_UNREADABLE_HINT);
  return out;
}

// A motion no declared sweep covers (collide/motion-coverage.js; spec
// 2026-11-12-moving-fits-swept-design.md, A) is the exception to the volunteered rule: one
// DECLARED, `unevaluated` check per motion param, so it holds verify.ok at null until a
// sweep is declared. Every view is scanned, whatever view is verified, and the hint names
// the view the motion is in. Geometry-free, so a quick lap reports it too. Coverage is the
// DECLARATION (decision 4): a declared sweep that stopped short keeps sweepNotices' warning
// and adds no check here. A part whose motion cannot be probed gets no check, never a throw.
// A scan that ran out of its time budget adds one VOLUNTEERED warning (it never moves ok):
// the motions it found are still withheld, and it says nothing about the ones it did not reach.
const MOTION_SCAN_PARTIAL_HINT = "the scan for moving pieces with no sweep stopped at its time budget, so params it did not reach were not checked — this says nothing about whether they move a piece; declare a sweep in verify.sweeps for every param that poses one piece against another";
// `budgetMs`: verify's `motionBudgetMs` (the CLI hands it its sweep budget, so the verify
// golden, which runs that without a deadline, never depends on the machine); unset, the
// scan's own default.
function sweepCoverage(part, budgetMs) {
  let scan = { motions: [], partial: false };
  try { scan = uncoveredMotions(part, undefined, undefined, budgetMs === undefined ? {} : { budgetMs }); } catch { /* unprobeable: lint reports what it can */ }
  const out = scan.motions.map((entry) => ({ scope: "view", subpart: null, metric: "sweepCoverage", expr: entry.param,
    actual: null, status: "skip", pass: null, unevaluated: true,
    message: `no sweep declared for "${entry.param}"`, hint: motionHint(entry) }));
  if (scan.partial) out.push({ scope: "view", subpart: null, metric: "sweepCoverage", kind: "warn", expr: "finished",
    actual: null, status: "warn", pass: null, message: "the motion check did not finish in its time budget",
    hint: MOTION_SCAN_PARTIAL_HINT, volunteered: true });
  return out;
}

// Pure policy: profile rules + per-part expect → checks for one case's facts.
// `overhang` is the angle the part's process arms (dfm-profiles.js overhangAngleFor),
// or null/undefined: only then does the profile's overhang rule apply, as a 1 mm²
// cost — a chamfer sitting exactly on the angle sheds slivers.
// `bedContact` is the floor the part is checked against (dfm-profiles.js bedContactFor),
// or null/undefined: only then does every PRINTED sub-part get `bedContactPct >= floor`.
// `footprint` the same for the footprint cost (dfm-profiles.js footprintFor):
// `footprintPct >= floor` on every printed sub-part.
// `accept` the cost ids the user accepted (`verify.accept`), stamped on each cost the
// process volunteered (never on one the author wrote in `expect`).
// `flex` the declared flexing members (flex-root.js flexMembers), `rootFillet` the
// share of a member's thickness its root fillet must reach (null: off), `strain` the
// percent root strain allowed at a member's declared deflection (null: off), `flexTilt`
// the degrees a member's axis may rise off the bed (null: not checked).
// `probeNames` the part's declared probe names, which `_probes` paths resolve against.
export function evaluateCase(facts, { profile, expect, subPartNames, exportableNames, overhang = null, bedContact = null, footprint = null, accept = [], flex = [], rootFillet = null, strain = null, flexTilt = null, probeNames = [] }) {
  const checks = [];
  // contacts/clearance/held are pair-derived, not scalar view metrics — peel
  // them off before the registry loop. held.js explains the exportable bound.
  const { contacts, clearance, held, ...viewScalarExp } = expect?._view ?? {};
  // No sheet part in the view: every line below runs exactly as it did before sheet
  // parts existed (test/verify-golden.test.js). With one, the bed moves from the view
  // to each printed sub-part — see the sheet-parts block above.
  const anySheet = facts.subparts.some((s) => s.sheet);
  const viewExp = {
    ...(profile?.bed && !anySheet ? { bbox: `<=[${profile.bed.join(",")}]` } : {}),
    ...viewScalarExp,
  };
  for (const [metric, expr] of Object.entries(viewExp)) checks.push(...checksFor("view", null, metric, expr, VIEW_METRICS, facts));
  checks.push(...pairGapChecks(facts, { contacts, clearance }, subPartNames));
  const heldResult = heldCheck(facts, held, { subPartNames, exportableNames });
  if (heldResult) checks.push(heldResult);

  // Same rule as gapsSkipped above, one metric over: a min-wall gate with no reading
  // is a warn ("min wall unavailable"), which does not move `ok` — right when the
  // rays were cast and all missed, wrong when they were never cast. The stamp is
  // what tells those apart, and it is measure()'s own, never a caller's claim.
  const minWallSkipped = facts.measuredMinWall === false;
  // Same shape for overhang: the rule is armed but these facts were measured
  // without the pass (a quick lap reusing a seed that had no angle), so the check
  // is withheld rather than read as "unavailable" — which would count as answered.
  const overhangSkipped = overhang != null && (facts.measuredOverhang ?? null) === null;
  const bedContactSkipped = bedContact != null && facts.measuredBedContact !== true;
  const footprintSkipped = footprint != null && facts.measuredFootprint !== true;
  // A piece that is never printed (`exportable: false`) is not judged for bed contact;
  // the floor is applied to the rest. Without the vocabulary, every row is printed.
  const printedNames = exportableNames ? new Set(exportableNames) : null;
  for (const s of facts.subparts) {
    if (s.sheet) { checks.push(...sheetRowChecks(s, expect?.[s.name] ?? {})); continue; }
    if (anySheet && profile?.bed && s.printBbox) {
      checks.push({ ...check("subpart", s.name, "bbox", `<=[${profile.bed.join(",")}]`, SUBPART_METRICS, { ...s, bbox: s.printBbox }),
        note: PRINT_POSE_NOTE });
    } else if (anySheet && profile?.bed && s.printBboxError) {
      checks.push({ scope: "subpart", subpart: s.name, metric: "bbox", kind: "gate", expr: `<=[${profile.bed.join(",")}]`,
        actual: null, status: "skip", pass: null, unevaluated: true, note: PRINT_POSE_NOTE,
        message: `not measured: its print (export) pose did not build — ${s.printBboxError}`,
        hint: "build() should make each piece as it prints — a printed piece shown in an assembly gets its assembled pose from its `views` entry, never from build(). Its export pose failed to build, so its print size — and its STL/3MF export — is unavailable. Fix the pose; the bed check then runs." });
    }
    // The flexing members this sub-part carries, each stamped with what verify asks of
    // it: the root radius it needs (the process's share of its thickness — declared over
    // measured) and, from a declared deflection, its root strain. The registry's worst-
    // member pickers read these stamps, so the row's expr names that member's need.
    const flexEval = (s.flexRoots ?? []).map((r) => {
      const m = flex.find((x) => sameGroup(x.labels, r.labels));
      const t = m?.thickness ?? r.thickness;
      return { ...r, thicknessUsed: t,
        required: rootFillet != null ? rootFillet * t : null,
        deflection: m?.deflection ?? null,
        strain: m?.deflection != null && r.length > 0 ? (100 * 1.5 * t * m.deflection) / (r.length * r.length) : null };
    });
    const sf = flexEval.length ? { ...s, flexRoots: flexEval } : s;
    const worstRoot = rootFillet != null ? worstFlexRoot(sf) : null;
    const merged = {
      ...(profile?.minWall != null ? { minWall: `>=${profile.minWall}` } : {}),
      ...(worstRoot ? { flexRoot: `>=${Math.round(worstRoot.required * 100) / 100}` } : {}),
      ...(strain != null && flexEval.some((r) => r.strain != null) ? { flexStrain: `<=${strain}` } : {}),
      // A member whose print pose could not be read has no tilt: the row then skips
      // "unavailable" rather than vanishing, so the cost is seen to be unread.
      ...(flexTilt != null && flexEval.some((r) => r.attached) ? { flexTilt: `<=${flexTilt}` } : {}),
      ...(overhang != null ? { overhangArea: "<=1" } : {}),
      ...(bedContact != null && (!printedNames || printedNames.has(s.name)) ? { bedContactPct: `>=${bedContact}` } : {}),
      ...(footprint != null && (!printedNames || printedNames.has(s.name)) ? { footprintPct: `>=${footprint}` } : {}),
      ...(expect?.[s.name] ?? {}),
    };
    // `accept` covers only the process's own default check: a cost metric the author
    // wrote in `expect` is the user's own limit and keeps its meaning, never accepted.
    const authored = expect?.[s.name] ?? {};
    const acceptFor = (metric) => (Object.hasOwn(authored, metric) ? [] : accept);
    for (const [metric, expr] of Object.entries(merged)) for (const c of checksFor("subpart", s.name, metric, expr, SUBPART_METRICS, sf, acceptFor(metric))) {
      if (minWallSkipped && (metric === "minWall" || metric === "wall") && c.actual == null) {
        checks.push({ ...c, unevaluated: true, message: "not measured (quick check)",
          hint: `re-run this check without \`quick\` to measure ${metric === "wall" ? "the wall band" : "min wall"}` });
        continue;
      }
      if (overhangSkipped && metric === "overhangArea" && c.actual == null) {
        checks.push({ ...c, unevaluated: true, message: "not measured (quick check)",
          hint: "re-run this check without `quick` to measure overhang" });
        continue;
      }
      // The footprint is read by bed contact's pass, so it is withheld the same ways.
      if ((metric === "bedContactPct" || metric === "footprintPct") && c.actual == null && s.bedContactError) {
        checks.push({ ...c, status: "skip", pass: null, unevaluated: true,
          message: `not measured: its print (export) pose did not build — ${s.bedContactError}`,
          hint: `${metric === "footprintPct" ? "the footprint" : "bed contact"} is read in the print pose, and this piece's could not be posed by its place() alone, so its export build was read instead — and that build failed. Fix the export pose; the check then runs.` });
        continue;
      }
      if (bedContactSkipped && metric === "bedContactPct" && c.actual == null) {
        checks.push({ ...c, unevaluated: true, message: "not measured (quick check)",
          hint: "re-run this check without `quick` to measure bed contact" });
        continue;
      }
      if (footprintSkipped && metric === "footprintPct" && c.actual == null) {
        checks.push({ ...c, unevaluated: true, message: "not measured (quick check)",
          hint: "re-run this check without `quick` to measure the footprint" });
        continue;
      }
      checks.push(c);
    }
  }
  checks.push(...flexChecks(facts, flex));
  if (expect?._probes != null) checks.push(...probeChecks(facts, expect._probes, probeNames));
  return checks;
}

// ── probe gates ──────────────────────────────────────────────────────────────
// `verify.expect._probes: { "<probe>[.key…]": expr }` gates a value a declared probe
// returned (measure()'s `probes`): the path is a probe name, then dotted keys into its
// value, and the value it lands on must be a number (a comparison) or a boolean (true or
// false); any other kind, or an expectation of the other kind, throws by name. One row
// per path, `scope: "probe"`, counted as declared like any authored gate. A probe that
// threw, a path that lands on no value, or a probe this run did not evaluate is
// `unevaluated` and withholds verify.ok — probes are instrumentation, but a gate on one
// is a gate.
const PROBE_GATE_HINT = "the probe's value is outside the declared range — change the geometry it measures, or the expectation if the intent changed";

function probeChecks(facts, gates, probeNames) {
  if (typeof gates !== "object" || Array.isArray(gates)) throw new Error(`_probes: must be an object of "probe.path": expr, got ${JSON.stringify(gates)}`);
  return Object.entries(gates).map(([path, spec]) => {
    const { name, keys } = resolveProbePath(path, probeNames);
    const { expr, hint: partHint } = normalizeExpectation(spec);
    const parsed = parseAssertion(expr);
    if (parsed.op === "vle" || parsed.op === "vge" || parsed.op === "vrange") {
      throw new Error(`_probes: "${path}" reads one number — a vector comparison does not apply`);
    }
    const base = { scope: "probe", subpart: null, metric: path, kind: "gate", expr: String(expr) };
    const withheld = (message, hint) => ({ ...base, actual: null, status: "skip", pass: null, unevaluated: true, message, hint: partHint ?? hint });
    if (!facts.probes || !Object.hasOwn(facts.probes, name)) {
      return withheld(`probe "${name}" was not evaluated in this run`, "re-run this check without `quick` to evaluate the probe");
    }
    let value = facts.probes[name];
    const failed = value !== null && typeof value === "object" && !Array.isArray(value) && typeof value.error === "string" && Object.keys(value).length === 1;
    if (failed) return withheld(`probe "${name}" failed — ${value.error}`, "the probe threw, so its value has no verdict — fix the probe (npx partforge measure prints its error)");
    for (const key of keys) value = value !== null && typeof value === "object" && Object.hasOwn(value, key) ? value[key] : undefined;
    // A gate reads a number or true/false, with an expectation of the same kind (the
    // DSL's bare boolean, as `watertight: true` is written). A value of the wrong kind is
    // the author's slip, refused by name; a missing key stays withheld, as before.
    const wantsBoolean = typeof parsed.value === "boolean";
    const kind = typeof value === "string" ? "text" : Array.isArray(value) ? "a list"
      : value !== null && typeof value === "object" ? "an object" : null;
    if (kind) throw new Error(`_probes: "${path}" reads ${kind} — a gate needs a number or true/false`);
    if (typeof value === "boolean" && !wantsBoolean) throw new Error(`_probes: "${path}" reads true or false — write true or false`);
    if (typeof value === "number" && wantsBoolean) throw new Error(`_probes: "${path}" reads a number — write a comparison such as ">=0.3"`);
    if (typeof value !== "boolean" && (typeof value !== "number" || !Number.isFinite(value))) {
      return withheld(`${path} is not a number (${value === undefined ? "no such key" : JSON.stringify(value)})`,
        "a probe gate reads one number or true/false — name a key of the probe's value (npx partforge measure prints it)");
    }
    const { pass, message } = evaluateAssertion(parsed, value);
    const out = { ...base, actual: value, status: pass ? "pass" : "fail", pass, message };
    if (!pass) out.hint = partHint ?? PROBE_GATE_HINT;
    return out;
  });
}

// The declared probes the `_probes` gates of every case read, in declaration order.
function probesGated(expanded, probeNames) {
  const gated = new Set();
  for (const { expect } of expanded) {
    const gates = expect?._probes;
    if (gates && typeof gates === "object" && !Array.isArray(gates)) for (const path of Object.keys(gates)) gated.add(resolveProbePath(path, probeNames).name);
  }
  return probeNames.filter((n) => gated.has(n));
}

// Flexing members (`verify.flex`, flex-root.js). The reading itself is the registry's
// `flexRoot` gate, one row per sub-part carrying a member that meets the rest of the
// part (evaluateCase's `merged`). What is left here is per DECLARED member, the cases
// where no sub-part row can answer for it: a seed that did not read the member
// (measuredFlex) answers unevaluated on a quick lap; a member no sub-part of this view
// carries is a skip, not a fail — a sub-part an `enabled()` turned off, or one shown
// only in another view — and lint's verify-flex-unknown-label is what catches a label
// no build ever writes; a member carried but attached nowhere (its label covers the
// whole sub-part, or the member never touches the body) withholds the verdict: a clean
// root and no root must never read alike.
export { FLEX_ROOT_HINT };
const sameGroup = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);
function flexChecks(facts, flex) {
  const out = [];
  for (const { feature, labels: g } of flex) {
    const base = { scope: "subpart", metric: "flexRoot", kind: "gate", feature, expr: "rounded root", subpart: null, actual: null, status: "skip", pass: null };
    if (!(facts.measuredFlex ?? []).some((m) => sameGroup(m, g))) {
      out.push({ ...base, unevaluated: true,
        message: "not measured (quick check)", hint: "re-run this check without `quick` to read the flexing member's root" });
      continue;
    }
    const rows = facts.subparts.flatMap((s) => (s.flexRoots ?? []).filter((r) => sameGroup(r.labels, g)));
    if (!rows.length) {
      out.push({ ...base,
        message: `no sub-part in this view carries the label ${g.map((l) => `"${l}"`).join(" or ")}`,
        hint: "verify.flex names flexing members by their feature label — label the member (`.label(\"Arm\")`) apart from the body it grows from, and spell it the same in both places" });
      continue;
    }
    if (!rows.some((r) => r.attached)) {
      out.push({ ...base, unevaluated: true,
        message: `"${feature}" never meets the rest of the part: its label covers every triangle it touches, so there is no root to read`,
        hint: "label the flexing member apart from the body it grows from (`.label(\"Arm\")` on the arm before the union, not on the union), or, if the member really is a separate piece, it has no root and does not belong in verify.flex" });
    }
  }
  return out;
}

// `seed` lets a caller that has ALREADY measured this part hand the result in so
// verify does not recompute it — see the seeding block below for the shape and
// the one correctness rule that governs it.
// `quick` is the fast lap (see jobs.js): evaluate everything the seed already
// supports and MEASURE NOTHING. What that leaves unchecked is reported as
// `unevaluated` rather than quietly downgraded, and one unevaluated gate withholds
// `ok` — a fast lap yields facts, never a verdict.
// `deadline` (an absolute Date.now() reading) bounds every sweep this verify runs, here and
// in other views; absent, it is the report share counted from the call.
// The result: { ok, view, sweeps?, cases, failures, warnings, … }. `sweeps` holds the rows
// of the declared sweeps run in the other views where they move something (sweepsElsewhere),
// each row with that `view`; absent when there are none.
export function verify(kernel, part, { process, view, measureFn = defaultMeasure, seed, quick = false, deadline, motionBudgetMs } = {}) {
  view = view ?? Object.keys(part.views)[0];
  // Every sweep of one verify, in this view and in others, shares ONE deadline: the
  // caller's, else the report share counted from here (measure's own default).
  const sweepDeadline = deadline ?? Date.now() + REPORT_SHARE_MS;
  const profileSpec = process ?? part.verify?.process;
  const profile = profileSpec ? resolveProfile(profileSpec) : null;

  // `expect` can be a pure function of the case's resolved params — (p, d) →
  // expect object — so topology that legitimately changes with a preset (an
  // optional drain or bore flipping the genus) can be pinned per case instead
  // of one static number that some presets must violate. The expansion lives in
  // gates.js because measure() needs the same answer (it sizes the min-wall sample
  // budget by it) and must not derive it separately — see there.
  const expanded = expandExpectations(part);
  const needMinWall = partGatesMinWall(part, { process, expanded });
  // Throws on a bad `verify.orientation`, the same loudness as a bad profile name.
  const overhangAngle = overhangAngleFor(part, process, { expanded });
  const bedContactFloor = bedContactFor(part, process, { expanded });
  const footprintFloor = footprintFor(part, process, { expanded });
  const accept = Array.isArray(part?.verify?.accept) ? part.verify.accept : [];
  const flex = flexMembers(part?.verify?.flex);
  const rootFillet = flex.length ? rootFilletFor(part, process) : null;
  const strainLimit = flex.length ? strainFor(part, process) : null;
  const flexTilt = flexTiltFor(part, process, { expanded });
  const probeNames = part?.probes && typeof part.probes === "object" ? Object.keys(part.probes) : [];
  const gatedProbes = probesGated(expanded, probeNames);
  // Reuse rule (spec §4): case B may reuse a measurement taken at params A when
  // B agrees with A on every param that measurement READ (recorded by measure()
  // itself). Sound for the same reason the mesh cache is: a deterministic build
  // whose reads are unchanged replays the same path. A result with no recorded
  // reads (a stub measureFn, or a caller-built view) is reused on identical
  // params only.
  const full = (params) => ({ ...part.defaults, ...(params ?? {}) });
  const entries = []; // { params: full params, result }
  const findEntry = (params) => entries.find((e) => {
    // A key the entry was never measured with can't be judged by its reads.
    if (Object.keys(params).some((k) => !(k in e.params))) return false;
    const keys = e.result?.reads ?? Object.keys({ ...e.params, ...params });
    return relevanceHash(keys, params) === relevanceHash(keys, e.params);
  });

  // SEEDING. expandCases always yields a "defaults" case, and the inspect job
  // (framework/jobs.js) measures those exact params immediately before calling
  // verify — so without this the oracle rebuilds the same geometry, casts the
  // same min-wall rays and re-indexes the same meshes a second time. On a
  // single-case part that is half the job.
  //   seed = { params, result } — the params the result was measured with, and
  //   the measure() output itself. Nothing else: every fact the rule below needs
  //   is read off the artifact, so a caller cannot assert it wrongly.
  //
  // THE MIN-WALL SUPERSET RULE, which is the trap here. measureCase asks for
  // `{ minWall: needMinWall }`, and needMinWall is false whenever no profile and
  // no expectation mentions min wall. A result measured WITH min wall is a strict
  // superset of one measured without: the extra fields are only ever read by the
  // minWall metric, which by definition this run never checks. Reuse in that
  // direction is free. The reverse is NOT safe — a seed taken without min wall
  // carries `minWall: null` on every sub-part, which the registry reports as
  // "min wall unavailable", silently downgrading a real gate to a warning. So the
  // seed is consulted only when `seed.result.measuredMinWall || !needMinWall` —
  // and `measuredMinWall` is stamped by measure() itself, not claimed by whoever
  // holds the result. Otherwise the seed is ignored and the case measured properly.
  //
  // ALIASING. A consulted seed is memoized BY REFERENCE, so the caller's result
  // and every case that hits it are the same object — the inspect job's
  // `report.measure` and `report.verify.cases[0]`'s facts included. Nothing here
  // mutates facts (evaluateCase only reads), and that is what makes the sharing
  // safe; a future check that wants to annotate a fact must copy first.
  //
  // Matched through the SAME reads rule every case uses, never a JSON compare of the
  // raw params — a separate compare would miss cases that agree on everything the
  // measurement read (a preset touching only unread params). The seed's params are layered over
  // part.defaults first because a caller's `{}` and the defaults case's
  // `{...part.defaults}` build identical geometry but hash differently
  // (JSON.stringify({}) is not JSON.stringify(defaults), and relevanceHash reads
  // params[k] straight through). The view is checked too: measure()'s output is
  // per-view, and a seed from another view would be a silent wrong answer.
  //
  // Non-default measure options (a custom `gapThreshold`) are the caller's
  // responsibility: seed only a measurement taken the way verify would take it.
  // Under `quick` the superset rule is not waived so much as satisfied differently:
  // a min-wall-less seed is reused, and the min-wall gate it cannot answer becomes
  // `unevaluated` instead of being re-measured. The rule exists to stop a coarse
  // reading standing in for a gate's verdict, and a withheld verdict does that too.
  // The overhang half of the same rule: a seed is admitted only when it was
  // measured against the angle THIS run needs (both null when neither checks) —
  // `measuredOverhang` is stamped by measure() itself. A `process` override that
  // changes the angle therefore re-measures rather than reusing the inspect
  // job's seed, which was taken against the part's own profile.
  const overhangMatches = (seed?.result?.measuredOverhang ?? null) === (overhangAngle ?? null);
  // Bed contact's half: a seed that skipped the pass cannot answer an armed gate. The
  // reverse (a seed that ran it, for a run that does not need it) is a free superset.
  // The footprint cost rides the same pass, so either floor needs it.
  // measure() reads `bedContact` only as "run the pass", so either floor arms it.
  const armsBedPass = bedContactFloor ?? footprintFloor;
  const bedContactMatches = armsBedPass == null || seed?.result?.measuredBedContact === true;
  // The print-pose half (views holding a sheet part): a seed measured without the print
  // sizes cannot answer a bed, so it is admitted only when this run needs no bed.
  const needPrintBboxes = profile?.bed != null;
  const printBboxesMatch = !needPrintBboxes || seed?.result?.measuredPrintBboxes !== false;
  // The flex half: a seed that read every declared member (a superset is free).
  const flexMatches = flex.every(({ labels }) => (seed?.result?.measuredFlex ?? []).some((m) => sameGroup(m, labels)));
  // The sweeps' half: a seed measured with `sweeps: false` cannot answer a part that
  // declares them (a quick lap never sweeps, and withholds the gate instead).
  const sweepsMatch = quick || !part.verify?.sweeps || Array.isArray(seed?.result?.sweeps);
  // The probes' half: a seed that evaluated every probe a `_probes` gate reads (measure()
  // runs all of them unless told otherwise, so the inspect job's and the CLI's seeds do).
  const probesMatch = gatedProbes.every((n) => Object.hasOwn(seed?.result?.probes ?? {}, n));
  const seedAdmitted = !!(seed?.result && (quick || seed.result.measuredMinWall || !needMinWall) && (quick || overhangMatches) && (quick || bedContactMatches) && (quick || flexMatches) && (quick || probesMatch) && printBboxesMatch
    && sweepsMatch && seed.result.view === view);
  if (seedAdmitted) entries.push({ params: full(seed.params), result: seed.result });

  // SWEEPS (verify.sweeps, sweep.js) run once per verify, on ONE case: an admitted seed
  // already carries them; else the SWEEP CASE is measured first, with sweeps, and every
  // other case passes `sweeps: false`, as it passes `probes: false`. The sweep case is the
  // one at a not-admitted seed's exact params (a seed that skipped a pass this run needs
  // still answers for its sweeps: they read the motion and the part, never min wall or
  // overhang — so the CLI, which seeds verify with a measurement taken without min wall,
  // never sweeps twice, whatever the case order), else "defaults", else the first case.
  // `deadline` (the caller's, e.g. the CLI's longer budget, else verify's own) reaches that
  // one measure, and then the sweeps run in other views (sweepsElsewhere).
  const seedSweeps = !seedAdmitted && seed?.result?.view === view && Array.isArray(seed.result.sweeps)
    ? { params: full(seed.params), rows: seed.result.sweeps, lineSweeps: seed.result.lineSweeps } : null;
  const sameParams = (a, b) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && JSON.stringify(a[k]) === JSON.stringify(b[k]));
  };

  const measureCase = (params, swept = false) => {
    const fp = full(params);
    const hit = findEntry(fp);
    if (hit) return hit.result;
    if (quick) return null;   // a case the seed does not cover — reported, never built
    const graft = swept && seedSweeps && sameParams(fp, seedSweeps.params) ? seedSweeps.rows : null;
    const sweeps = swept && !graft;
    // Only the probes a `_probes` gate reads (else `probes: false`): re-running every
    // probe's booleans for every case buys nothing. (A seed measured WITH all probes is
    // a superset in the same way a min-wall seed is: the extra keys are never read here.)
    const measured = measureFn(kernel, part, view, params,
      { minWall: needMinWall, probes: gatedProbes.length ? gatedProbes : false, overhang: overhangAngle, bedContact: armsBedPass, printBboxes: needPrintBboxes, flex, sweeps,
        ...(sweeps ? { deadline: sweepDeadline } : {}) });
    // a grafted seed's line-only readings (measure's `lineSweeps`) come with its rows
    const result = graft
      ? { ...measured, sweeps: graft, ...(seedSweeps.lineSweeps ? { lineSweeps: seedSweeps.lineSweeps } : {}) }
      : measured;
    entries.push({ params: fp, result });
    return result;
  };

  const subPartNames = Object.keys(part.parts);
  // A reference ghost (`exportable: false`) is never printed, so it neither counts
  // as held nor holds anything — the same exclusion measure applies to overhang.
  const exportableNames = subPartNames.filter((n) => part.parts[n]?.exportable !== false);
  // An unmeasured case gets ONE check standing for the whole case rather than a
  // silent absence: "this preset was not checked" has to be visible in the same
  // list every other verdict lives in, or a reader counting passes sees a shorter
  // list and no reason.
  const notMeasured = (name) => [{
    scope: "case", subpart: null, metric: "measured", kind: "gate", expr: "measured",
    actual: null, status: "skip", pass: null, unevaluated: true,
    message: "not measured (quick check)",
    hint: "re-run this check without `quick` to evaluate this case",
  }];
  if (part.verify?.sweeps && !seedAdmitted && !quick && expanded.length) {
    let i = seedSweeps ? expanded.findIndex((c) => sameParams(full(c.params), seedSweeps.params)) : -1;
    if (i < 0) i = expanded.findIndex((c) => c.name === "defaults");
    measureCase(expanded[Math.max(i, 0)].params, true);
  }
  // The sweeps run in every other view where they move something; their rows join the
  // one entry that carries this view's (a copy: a seed's result is the caller's object).
  const swept = part.verify?.sweeps && !quick ? entries.find((e) => Array.isArray(e.result?.sweeps)) : null;
  const elsewhere = swept ? sweepsElsewhere(kernel, part, view, swept.params, swept.result.sweeps, sweepDeadline) : [];
  if (elsewhere.length) swept.result = { ...swept.result, sweeps: [...swept.result.sweeps, ...elsewhere] };
  // The sweep rows reach one case only (the one that ran them, or the reused seed), so
  // their stopped-short notices are raised once, on the first case whose facts carry them.
  let sweepsNoticed = false;
  const caseResults = expanded.map(({ name, params, expect }) => {
    const facts = measureCase(params);
    if (!facts) return { name, params, checks: notMeasured(name) };
    let checks = evaluateCase(facts, { profile, expect, subPartNames, exportableNames, overhang: overhangAngle, bedContact: bedContactFloor, footprint: footprintFloor, accept, flex, rootFillet, strain: strainLimit, flexTilt, probeNames });
    // A quick lap never sweeps (jobs.js): a declared sweep gate it could not read is
    // withheld, as its min-wall gate is, never a skip that lets ok stand. lineDrift reads
    // the sweep rows too, when the view has a line (with none it skips, as on a full run);
    // lineBend reads the measured pose's lines, so it is still evaluated.
    if (quick && !facts.sweeps && part.verify?.sweeps) {
      checks = checks.map((c) => ((c.metric === "sweepContacts" || (c.metric === "lineDrift" && facts.lines)) && c.status === "skip"
        ? { ...c, unevaluated: true, message: "not measured (quick check)", hint: "sweeps do not run on a quick lap — re-run this check without `quick` to evaluate the declared sweeps" }
        : c));
    }
    if (facts.sweeps && !sweepsNoticed) { sweepsNoticed = true; checks = [...checks, ...sweepNotices(facts.sweeps)]; }
    return { name, params, checks };
  });
  // Appended once per verify, to the first case, as sweepNotices are.
  const coverage = sweepCoverage(part, motionBudgetMs);
  if (coverage.length && caseResults.length) caseResults[0].checks = [...caseResults[0].checks, ...coverage];
  // VACUOUS VERIFY. A part that declares nothing — no profile, an empty or absent
  // `expect` — used to come back `ok: true` with zero checks, and every reader
  // (the CLI's exit code, the cloud agent's "verify passes" stop rule) took that
  // as verified. Nothing was. Two counts, and the difference between them is a
  // second thing this used to hide:
  //   `declared`  — checks the part or its profile asked for, as produced: the
  //                 undeclared near-miss warnings are facts the oracle volunteers
  //                 and the quick-lap "not measured" marker stands for a case,
  //                 so neither counts;
  //   `evaluated` — the declared checks that were actually answered. A check
  //                 that SKIPPED (a `ref*` metric on a sub-part with no
  //                 reference, `holes` on the OCCT backend, a pair on a disabled
  //                 sub-part) was declared, but it verified nothing.
  // Zero evaluated withholds the verdict — the same `null` a quick lap uses for
  // "could not check", because that is what it is. Whether anything was DECLARED
  // is decided from the declaration itself (`profile`, the expanded `expect`
  // maps, an armed overhang angle), never from the produced checks: on a quick
  // lap whose seed matches no case there are no checks at all, and counting
  // those would print "no expectations declared" at a part that declares plenty.
  // The notice rides `warnings`, the channel every host already shows, and is
  // deliberately NOT pushed into any case's check list — it is about the part,
  // not about `defaults`. A quick lap that withheld gates explains itself through
  // `unevaluated` and gets no notice.
  // Volunteered checks (a sheet part's process checks, and the budget notice standing
  // in for them) are facts the oracle offers, like an undeclared near miss.
  const isDeclared = (c) => c.scope !== "case" && c.metric !== "nearMiss" && !c.volunteered;
  const all = caseResults.flatMap((c) => c.checks.map((ch) => ({ case: c.name, ...ch })));
  let declared = 0, evaluated = 0;
  for (const c of all) {
    if (!isDeclared(c)) continue;
    declared++;
    if (c.status !== "skip" && !c.unevaluated) evaluated++;
  }
  const declaresAnything = profile != null || overhangAngle != null || bedContactFloor != null || footprintFloor != null || flex.length > 0
    || expanded.some(({ expect }) => Object.values(expect ?? {}).some((o) => o && typeof o === "object" && Object.keys(o).length > 0));
  const failures = all.filter((c) => c.status === "fail");
  const unevaluated = all.filter((c) => c.unevaluated);
  const warnings = all.filter((c) => c.status === "warn");
  const costs = all.filter((c) => c.status === "cost");
  // An unswept motion (sweepCoverage) is about the part's motion, not its expectations, so
  // it does not stand in for this notice: a part declaring nothing else still hears it.
  if (evaluated === 0 && unevaluated.every((c) => c.metric === "sweepCoverage")) {
    warnings.push({ case: null, scope: "part", subpart: null, metric: "expectations", kind: "warn", expr: "evaluated",
      actual: 0, status: "warn", pass: null,
      message: declaresAnything ? "no expectation could be evaluated" : "no expectations declared",
      hint: declaresAnything
        ? "every declared check skipped — see the skip reasons above (a metric this backend cannot read, a reference the sub-part does not declare, a disabled sub-part) and declare something this run can answer"
        : "nothing was verified — pin the dimensions and features the part is meant to have in verify.expect (and a process profile for bed fit and min wall), so every edit re-checks them" });
  }
  return {
    // Tri-state, and the order matters: a real failure is still a failure even on a
    // lap that skipped other gates, so `false` outranks the withheld `null`; and a
    // part on which nothing was evaluated has no verdict to give.
    ok: failures.length ? false : unevaluated.length || evaluated === 0 ? null : true,
    view,
    // The rows of the sweeps run in another view (sweepsElsewhere), each with its `view`;
    // absent when none ran elsewhere. measure() keeps to its own view, so this is the only
    // place they surface (the inspect job appends them to its report's measure.sweeps).
    ...(elsewhere.length ? { sweeps: elsewhere } : {}),
    cases: caseResults,
    failures,
    warnings,
    costs,
    unevaluated,
    declared,
    evaluated,
  };
}
