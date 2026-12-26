// A part's declared lines, read at the measured pose for measure() and along each declared
// sweep's motion for its row. Worker-safe: no DOM, no three, no node, and no kernel (a
// line is read from derive's output alone). measureLines never throws; an unreadable line
// becomes `{ name, on, error }`.
import { linesInView, readLine, worseLimit } from "../lines/read.js";
import { resolveParams } from "../part-model.js";

const errText = (e) => String(e?.message || e).split("\n")[0].slice(0, 200);
const clockNow = () => globalThis.performance?.now?.() ?? Date.now();

/**
 * One entry per declared line in `view`: the reading without its points, or an error. A slack
 * line also gets its bend radius and the least its cable allows (`minBend`, `minBendLimit`),
 * and a line that declares limits gets them; a rope's keys are the same as ever.
 */
export function measureLines(part, view, d) {
  return linesInView(part, view).map((decl) => {
    try {
      const { name, on, mode, length, bendRatio, minBendRatio, minBend, minBendLimit, limits } = readLine(d, decl);
      return {
        name, on, mode, length, bendRatio, minBendRatio,
        ...(mode === "slack" ? { minBend, minBendLimit } : {}),
        ...(limits.length ? { limits } : {}),
      };
    } catch (e) {
      return { name: decl.name, on: decl.on, error: errText(e) };
    }
  });
}

/** Evenly spaced readings of a line along a sweep's motion, both ends included. */
export const LINE_SWEEP_SAMPLES = 33;
/**
 * The line pass's own time budget per measure() call (ms): the time spent reading lines
 * along every sweep, counted apart from the sweeps' contact deadline. A reading it stops
 * is `{ name, error: "timeout", at }`.
 */
export const LINE_SWEEP_BUDGET_MS = 2000;
/**
 * The clearance walks' own time budget per measure() call (ms): the time spent reading each
 * line's clearance to the pieces along every sweep (sweep.js lineClearances). The walks run
 * after every row's length readings, on this budget, never on LINE_SWEEP_BUDGET_MS, so they
 * cannot starve a length reading; a walk it stops is `clearanceError: "timeout"`, which can
 * only withhold lineContacts. Made by lineBudget, with the same hard `end` as the length budget.
 */
export const LINE_CLEARANCE_BUDGET_MS = 2000;
/**
 * How far past the sweeps' deadline a line pass may run (ms). measure() and verify's other
 * views each end their line pass at `deadline + LINE_GRACE_MS`, one instant for both, so
 * an inspect's line readings finish inside REPORT_SHARE_MS plus this (6 + 1 s, under
 * partforge-cloud's 8 s report timeout) however much of LINE_SWEEP_BUDGET_MS is left.
 */
export const LINE_GRACE_MS = 1000;
// An interior extreme (a line's length, a slack line's bend radius) is refined to a bracket
// of this share of the motion's range.
const REFINE_TOL = 1e-4;
const GOLDEN = (Math.sqrt(5) - 1) / 2;
const TIMEOUT = "timeout";

/**
 * A line pass's clock: the time spent inside every sweepLines call handed this budget is
 * charged to it, on `now` (the sweeps' clock), and once `ms` is spent each later read stops.
 * `end` (a reading of `now`, default Infinity) is a hard stop as well: past it every read
 * stops, whatever is left of `ms`.
 */
export function lineBudget({ now = clockNow, ms = LINE_SWEEP_BUDGET_MS, end = Infinity } = {}) {
  let spent = 0;
  return {
    run(fn) {
      const t0 = now();
      try { return fn(() => { const t = now(); return spent + (t - t0) > ms || t > end; }); } finally { spent += now() - t0; }
    },
  };
}

class LineTimeout extends Error {}

/**
 * Each declared line of `decls` (default: the view's) read along `motion` (`motionOf`'s
 * `{ lo, hi, at(v) }`): `{ name, lengthMin, lengthMinAt, lengthMax, lengthMaxAt, drift,
 * bendMin, bendMinAt, samples }`, the `…At` values motion values. LINE_SWEEP_SAMPLES even
 * readings, ONE derive per reading shared by every line; then each line's interior sampled
 * extremes of length, and a slack line's smallest bend radius, refined by golden-section
 * search between its two neighbours to REFINE_TOL · (hi − lo), on that line's own derives;
 * `samples` counts the line's readings. A line that declares limits also gets `limits`
 * (`[{ what, value, limit, unit, ok, at }]`), the worst reading of each `what` over every
 * reading (read.js worseLimit) and the motion value of the first one that bad. A line with a
 * `minBendRatio` gets the one read where its bend is tightest: a row verify ran in another
 * view has no pose reading to take it from. A cable straight at every reading has `minBendLimit`
 * for the same reason: it is held to a limit, though there is no bend to show for it. A slack line's reading has `mode: "slack"`.
 * The first reading that throws ends that line as `{ name, error, at }` (a derive that throws
 * ends every line still reading); it keeps the `limits` tallied before it stopped (and a
 * declared `minBendRatio` with its `bendMin`, `bendMinAt`), so a limit known to be passed
 * still fails lineLimits. `budget` (lineBudget's, default a fresh one) stops a line
 * not yet finished as `{ name, error: "timeout", at }`. Never throws.
 *
 * On a sweep row (sweep.js runSweeps), a reading without an error then gains its clearance
 * to the pieces, read by oracle/line-contacts.js (which this file never imports: it reaches
 * the BVH): `minClearance` (`{ distance, b, at, value }` or null), `contacts` (`[{ b,
 * distance, at, value }]`, one per piece in contact, at most LINE_CONTACTS_MAX, with
 * `contactsCapped: true` past it), `clearanceSamples`, and `clearanceError` when the
 * reading stopped ("timeout" for the clearance walks' own budget, LINE_CLEARANCE_BUDGET_MS:
 * they run after every row's length readings, so they never spend this one).
 */
export function sweepLines(part, view, motion, decls = linesInView(part, view), { budget = lineBudget() } = {}) {
  return budget.run((over) => {
    const { lo, hi } = motion;
    const derive = (v) => {
      if (over()) throw new LineTimeout(TIMEOUT);
      return resolveParams(part, motion.at(v)).d;
    };
    // what was read before the line stopped still stands: a limit already passed is passed
    const fail = (x, e) => {
      x.out = {
        name: x.decl.name, error: e instanceof LineTimeout ? TIMEOUT : errText(e), at: x.at,
        ...(x.minBendRatio != null ? { bendMin: x.bendMin, bendMinAt: x.bendMinAt } : {}), ...limitKeys(x),
      };
    };
    const n = LINE_SWEEP_SAMPLES;
    const vs = Array.from({ length: n }, (_, i) => (i === n - 1 ? hi : lo + ((hi - lo) * i) / (n - 1)));
    const st = decls.map((decl) => ({ decl, out: null, at: null, samples: 0, lens: [], bends: [], bendMin: null, bendMinAt: null, minBendRatio: null, minBendLimit: null, limits: new Map(), slack: false }));
    // keeps the tightest bend and the worst of each limit, over every reading of a line
    const tally = (x, r, v) => {
      if (r.mode === "slack") { x.slack = true; x.minBendLimit ??= r.minBendLimit; }
      if (r.bendRatio != null && (x.bendMin == null || r.bendRatio < x.bendMin)) { x.bendMin = r.bendRatio; x.bendMinAt = v; x.minBendRatio = r.minBendRatio; }
      for (const l of r.limits) if (!x.limits.has(l.what) || worseLimit(l, x.limits.get(l.what))) x.limits.set(l.what, { ...l, at: v });
    };
    for (const v of vs) {
      const live = st.filter((x) => !x.out);
      if (!live.length) break;
      for (const x of live) { x.at = v; x.samples++; }
      let d;
      try { d = derive(v); } catch (e) { for (const x of live) fail(x, e); continue; }
      for (const x of live) {
        try { const r = readLine(d, x.decl); x.lens.push(r.length); x.bends.push(slackBend(r)); tally(x, r, v); } catch (e) { fail(x, e); }
      }
    }
    return st.map((x) => x.out ?? refineLine(x, vs, derive, tally, (hi - lo) * REFINE_TOL, fail));
  });
}

// A slack line's bend radius as a value to minimise: a straight one has none (Infinity), and
// so has a taut line, whose bends are its drums' and are read at the even samples alone.
// It is taken as a share of the least the cable allows there: the reading is the bend nearest
// its own limit, so in mm a corner rounded to a small one would pass for the tightest.
const slackBend = (r) => (r.mode === "slack" && r.minBend != null ? r.minBend / (r.minBendLimit || 1) : Infinity);

// The keys a sweep reading has only for a line with something to judge it against.
const limitKeys = (x) => ({
  ...(x.minBendRatio != null ? { minBendRatio: x.minBendRatio } : {}),
  ...(x.minBendLimit != null && !x.limits.has("bend") ? { minBendLimit: x.minBendLimit } : {}),
  ...(x.limits.size ? { limits: [...x.limits.values()] } : {}),
});

function refineLine(x, vs, derive, tally, tol, fail) {
  const { lens, bends } = x, n = vs.length;
  const read = (v) => { x.at = v; x.samples++; const r = readLine(derive(v), x.decl); tally(x, r, v); return r; };
  try {
    let iMin = 0, iMax = 0, iBend = 0;
    for (let i = 1; i < n; i++) { if (lens[i] < lens[iMin]) iMin = i; if (lens[i] > lens[iMax]) iMax = i; if (bends[i] < bends[iBend]) iBend = i; }
    let lengthMin = lens[iMin], lengthMinAt = vs[iMin], lengthMax = lens[iMax], lengthMaxAt = vs[iMax];
    // golden-section search for the largest `value(reading)` between sample i's neighbours,
    // starting from `at`, its value at sample i
    const refine = (i, at, value) => {
      let a = vs[i - 1], b = vs[i + 1];
      let best = { v: vs[i], f: at };
      const f = (v) => { const y = value(read(v)); if (y > best.f) best = { v, f: y }; return y; };
      let c = b - GOLDEN * (b - a), e = a + GOLDEN * (b - a);
      let fc = f(c), fe = f(e);
      while (b - a > tol) {
        if (fc > fe) { b = e; e = c; fe = fc; c = b - GOLDEN * (b - a); fc = f(c); } else { a = c; c = e; fc = fe; e = a + GOLDEN * (b - a); fe = f(e); }
      }
      return best;
    };
    if (iMax > 0 && iMax < n - 1) { const b = refine(iMax, lens[iMax], (r) => r.length); lengthMax = b.f; lengthMaxAt = b.v; }
    if (iMin > 0 && iMin < n - 1) { const b = refine(iMin, -lens[iMin], (r) => -r.length); lengthMin = -b.f; lengthMinAt = b.v; }
    // the tally keeps what this finds, in `limits` and in `bendMin`
    if (iBend > 0 && iBend < n - 1 && bends[iBend] < Infinity) refine(iBend, -bends[iBend], (r) => -slackBend(r));
    return {
      name: x.decl.name, lengthMin, lengthMinAt, lengthMax, lengthMaxAt, drift: lengthMax - lengthMin, bendMin: x.bendMin, bendMinAt: x.bendMinAt, samples: x.samples,
      ...limitKeys(x), ...(x.slack ? { mode: "slack" } : {}),
    };
  } catch (e) {
    fail(x, e);
    return x.out;
  }
}
