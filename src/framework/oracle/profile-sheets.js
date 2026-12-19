// ── profile sheets ─────────────────────────────────────────────────────────────
// measure(..., { profileSheets: true }) keeps the flat shapes a probe returns as plain
// drawing data, so a caller can draw them (a probe's report value is only a summary).
// A probe's value is a drawing when it is a Shape2D, or a plain object with at least
// one Shape2D among its top-level values (other values are ignored). Each sheet is
//
//   { probe, shapes: [{ key, regions, corners: [x,y][] }],
//     gaps: [{ a, b, distance, pa, pb, overlap }],   // one per pair of shapes
//     overlaps: [{ a, b, regions }],                 // the area a pair shares
//     unmeasured: [{ a, b }],                        // absent when every pair was measured
//     dropped: [key],                                // absent when every shape was drawn
//     bbox: { min: [x,y], max: [x,y] } }
//
// A sheet keeps the first MAX_SHEET_SHAPES NON-EMPTY shapes, in the probe value's own key
// order: an empty shape is dropped before the cap is applied, so it never takes a slot.
// Every shape left out — empty, or past the cap — is named in `dropped`, in key order, so
// a shape is never silently missing from a drawing.
//
// Measuring the pairs (up to 15 distanceTo calls a sheet, plus an intersect for each
// overlapping pair) shares one budget, PROFILE_SHEET_BUDGET_MS, across every sheet of one
// measure() call, charged for the pair measurements alone and read on the call's own clock
// (measure's `now`, as the sheet checks' SHEET_CHECK_BUDGET_MS is). Once it is spent, the
// remaining pairs are not measured: they are listed in `unmeasured`, as is a pair whose
// measurement throws or reads no finite distance, so a pair is never silently missing.
// A pair whose segment counts (every ring's, outer and holes) multiply past
// MAX_SHEET_PAIR_WORK is not measured either, and listed the same way: distanceTo's search
// is bounded in memory but not in time, and one dense pair could spend the whole budget.
//
// `a`/`b` in gaps and overlaps are shape keys; `pa`/`pb` the closest points on them
// (Shape2D.distanceTo's a/b, which profileDistance computes). A lone Shape2D is keyed by
// its probe's name. Plain data only: regions are the shape's own toContours() copy, so
// nothing here holds a kernel object. Everything is read through the shapes' OWN
// methods, never by importing the 2-D geometry modules: those load paper.js, and the
// oracle must import without it (test/oracle-no-paper.test.js, sheet-layering.test.js).
// Loaded only through measure.js, which the worker loads lazily.

export const MAX_PROFILE_SHEETS = 2;
export const MAX_SHEET_SHAPES = 6;
export const PROFILE_SHEET_BUDGET_MS = 1500;
export const MAX_SHEET_PAIR_WORK = 4_000_000;

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// The [key, shape] pairs a probe value would draw, or null when it is no drawing.
// `isShape2D` is measure.js's duck type, passed in so the two never disagree.
function drawableEntries(name, value, isShape2D) {
  if (isShape2D(value)) return [[name, value]];
  if (!isPlainObject(value)) return null;
  const entries = Object.entries(value).filter(([, v]) => isShape2D(v));
  return entries.length ? entries : null;
}

const isEmptyShape = (shape) => (typeof shape.isEmpty === "function" ? shape.isEmpty() : shape.toContours().length === 0);

// The gap between two shapes (rounded by distanceTo) and, when they overlap, the area
// they share. Null when the pair cannot be measured; a throw is the caller's to catch.
function pairFacts(A, B) {
  const r = A.shape.distanceTo(B.shape);
  if (!Number.isFinite(r?.distance)) return null;
  const gap = { a: A.key, b: B.key, distance: r.distance, pa: r.a, pb: r.b, overlap: r.overlap };
  const overlap = r.overlap ? { a: A.key, b: B.key, regions: A.shape.intersect(B.shape).toContours() } : null;
  return { gap, overlap };
}

// One sheet from the drawable entries, or null when every shape is empty. Shapes past
// MAX_SHEET_SHAPES and empty shapes are left out of the sheet and named in `dropped`.
// `budget` is the collector's `{ left, now }`, charged here for each pair measured.
function buildSheet(name, entries, budget) {
  const kept = [], dropped = [];
  for (const [key, shape] of entries) {
    if (kept.length < MAX_SHEET_SHAPES && !isEmptyShape(shape)) kept.push([key, shape]);
    else dropped.push(key);
  }
  if (kept.length === 0) return null;
  const boxes = kept.map(([, shape]) => shape.boundingBox());
  const bbox = {
    min: [Math.min(...boxes.map((b) => b.min[0])), Math.min(...boxes.map((b) => b.min[1]))],
    max: [Math.max(...boxes.map((b) => b.max[0])), Math.max(...boxes.map((b) => b.max[1]))],
  };
  // Bounds that are not finite (or whose spans overflow) cannot be drawn: no sheet, and
  // the collector names the probe as skipped.
  if (![...bbox.min, ...bbox.max, bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1]].every(Number.isFinite)) return null;
  const read = kept.map(([key, shape]) => {
    const regions = shape.toContours();
    const segments = regions.reduce((n, rg) => n + [rg.outer, ...rg.holes].reduce((m, c) => m + c.segments.length, 0), 0);
    return { key, shape, regions, segments };
  });
  const gaps = [], overlaps = [], unmeasured = [];
  for (let i = 0; i < read.length; i++) {
    for (let j = i + 1; j < read.length; j++) {
      let facts = null;
      if (budget.left > 0 && read[i].segments * read[j].segments <= MAX_SHEET_PAIR_WORK) {
        const start = budget.now();
        try { facts = pairFacts(read[i], read[j]); } catch { /* listed as unmeasured below */ }
        budget.left -= budget.now() - start;
      }
      if (!facts) { unmeasured.push({ a: read[i].key, b: read[j].key }); continue; }
      gaps.push(facts.gap);
      if (facts.overlap) overlaps.push(facts.overlap);
    }
  }
  const shapes = read.map(({ key, shape, regions }) => ({
    key, regions, corners: shape.corners().map((c) => [c.point[0], c.point[1]]),
  }));
  return { probe: name, shapes, gaps, overlaps, ...(unmeasured.length ? { unmeasured } : {}),
    ...(dropped.length ? { dropped } : {}), bbox };
}

// Collects sheets in probe order as evaluateProbes hands it each probe's raw value.
// `report()` is null when no probe was a drawing, else both keys: a probe past
// MAX_PROFILE_SHEETS, one whose shapes are all empty, one whose bounds are not finite, or
// one that could not be read is named in `profileDrawingsSkipped`. Never throws. `now` is measure()'s clock (default
// Date.now); the pair budget runs on it.
export function createSheetCollector(isShape2D, { now = Date.now } = {}) {
  const sheets = [], skipped = [];
  const budget = { left: PROFILE_SHEET_BUDGET_MS, now };
  let seen = false;
  return {
    add(name, value) {
      let entries;
      try { entries = drawableEntries(name, value, isShape2D); } catch { return; }
      if (!entries) return;
      seen = true;
      if (sheets.length >= MAX_PROFILE_SHEETS) { skipped.push(name); return; }
      let sheet = null;
      try { sheet = buildSheet(name, entries, budget); } catch { /* left undrawn, and named */ }
      if (sheet) sheets.push(sheet); else skipped.push(name);
    },
    report() {
      return seen ? { profileSheets: sheets, profileDrawingsSkipped: skipped } : null;
    },
  };
}
