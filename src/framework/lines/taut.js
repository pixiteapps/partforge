// The taut solver of the lines core (spec 2026-11-20-lines-rope-and-cable-design.md): a
// rope pulled tight through an ordered list of elements. Free spans are straight tangents;
// on a drum the rope lies on a circle (a helix when the drum has a `lead`).
//
// Closed form, for drums whose axes are all parallel. Everything is worked in the plane
// across that axis (u, v) with the axial coordinate w carried beside it.
//
// Drums on skew axes are solved numerically (`solveSkew`). The rope sits in each drum's
// groove, so a span leaves a drum tangent to the drum's circle seen along THAT drum's axis,
// and may lean out of the drum's plane (its fleet at that end): at a contact point P with
// radial r, the span's other end Q satisfies (Q - P) . r = 0. Each span is solved on its
// own (a drum-to-drum span by scanning and bisecting its one unknown angle); a drum's
// `lead` couples the spans, which are swept until no angle moves more than TAUT_TOL_DEG
// (at most TAUT_MAX_ITER sweeps).
//
// An element is one of
//   { kind: "anchor", at: [x, y, z] }                       a point the rope is fixed at
//   { kind: "drum", name, center, axis, radius, side,       a cylinder it wraps
//     turns?, lead?, w?, fixed?: { wrap } }
// `side` is the way the rope goes round, seen from the tip of the axis, travelling along
// the line: "ccw" or "cw". A drum in the middle of the line is wrapped by what the two
// tangents leave, plus `turns` whole turns. A drum at either END of the line holds the
// rope's termination: `fixed.wrap` is how many degrees of rope lie on it at this pose (a
// drum that turns changes it; the caller works that out, the solver knows no motion).
// `lead` is the helix's axial advance per turn, signed along the axis in the direction of
// travel; `w` the axial position where the rope first meets the drum (a terminated drum:
// where its termination sits), default the drum centre's. On a line whose axes are all
// parallel `w` is measured along the FIRST drum's axis, also for a drum whose own axis is
// given the other way round; on a line with a skew pair, along each drum's OWN axis.
//
// `closed: true` is a loop (a belt): every element is a drum, none holds a termination,
// and the last one's tangent runs back to the first.
//
// The rope's centreline runs at the PITCH radius, radius + d / 2.
//
// Pure: no kernel, no DOM. Angles in degrees, lengths in mm.
import { SpecError } from "../geometry/errors.js";

const RAD = Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(c));
const mod360 = (a) => ((a % 360) + 360) % 360;
/** The most degrees of arc between two sampled points of a wrap. */
export const ARC_STEP_DEG = 10;
const GRAZE_DEG = 1e-9; // a wrap this close to a whole turn is a tangent rope with rounding in it
/** The most sweeps the skew solve makes before it gives up. */
export const TAUT_MAX_ITER = 60;
/** The skew solve has settled when no tangent angle moved more than this in a sweep. */
export const TAUT_TOL_DEG = 1e-10;
const SPAN_SCAN = 720; // exit angles tried round a drum for a skew span, half a degree apart
const ROOT_TOL_DEG = 1e-6; // a bisected skew span closes to within this, or it was a jump

const fail = (field, msg) => { throw new SpecError(`line: ${field ? `${field}: ` : ""}${msg}`, { field }); };

// A right-handed basis { x, y, z } with z the axis. Any x across the axis will do: the
// solver's answers do not depend on which.
function basisFor(z) {
  const seed = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const y0 = cross(z, seed);
  const l = Math.hypot(y0[0], y0[1], y0[2]);
  const y = [y0[0] / l, y0[1] / l, y0[2] / l];
  return { x: cross(y, z), y, z };
}

function readElements(d, through, closed) {
  if (!Number.isFinite(d) || !(d > 0)) fail("d", `must be a positive number, got ${JSON.stringify(d)}`);
  if (!Array.isArray(through) || through.length < 2) fail("through", "must list at least two elements");
  let axis = null, skew = false;
  const els = through.map((e, i) => {
    const at = `through[${i}]`;
    if (e?.kind === "anchor") {
      if (closed) fail(`${at}.kind`, "a closed line runs over drums only");
      if (!isVec(e.at)) fail(`${at}.at`, `must be [x, y, z] numbers, got ${JSON.stringify(e.at)}`);
      return { kind: "anchor", name: e.name ?? null, p: e.at, R: 0, s: 1, radius: 0, lead: 0, turns: 0, fixed: null };
    }
    if (e?.kind !== "drum") fail(`${at}.kind`, `must be "anchor" or "drum", got ${JSON.stringify(e?.kind)}`);
    if (!isVec(e.center)) fail(`${at}.center`, `must be [x, y, z] numbers, got ${JSON.stringify(e.center)}`);
    const a = e.axis ?? [0, 0, 1];
    if (!isVec(a)) fail(`${at}.axis`, `must be [x, y, z] numbers, got ${JSON.stringify(a)}`);
    const l = Math.hypot(a[0], a[1], a[2]);
    if (!(l > 1e-12)) fail(`${at}.axis`, "must not be zero length");
    const unit = [a[0] / l, a[1] / l, a[2] / l];
    if (!Number.isFinite(e.radius) || !(e.radius > 0)) fail(`${at}.radius`, `must be a positive number, got ${JSON.stringify(e.radius)}`);
    if (e.side !== "ccw" && e.side !== "cw") fail(`${at}.side`, `must be "ccw" or "cw", got ${JSON.stringify(e.side)}`);
    const s = e.side === "ccw" ? 1 : -1;
    const lead = e.lead ?? 0;
    if (!Number.isFinite(lead)) fail(`${at}.lead`, `must be a number, got ${JSON.stringify(e.lead)}`);
    let flip = false;
    if (!axis) axis = unit;
    else {
      const c = dot(axis, unit);
      if (Math.abs(Math.abs(c) - 1) > 1e-9) skew = true;
      flip = c < 0; // on a parallel line: the same drum, described from its other end
    }
    const ends = !closed && (i === 0 || i === through.length - 1);
    let fixed = null;
    if (ends) {
      if (!Number.isFinite(e.fixed?.wrap)) fail(`${at}.fixed.wrap`, "a drum at the end of a line holds the rope's termination: give the degrees of rope on it");
      fixed = { wrap: e.fixed.wrap };
    } else if (e.fixed != null) fail(`${at}.fixed`, closed ? "a closed line has no termination" : "only a drum at the end of a line holds a termination");
    const turns = e.turns ?? 0;
    if (!Number.isInteger(turns) || turns < 0) fail(`${at}.turns`, `must be a whole number of turns, 0 or more, got ${JSON.stringify(e.turns)}`);
    if (e.w != null && !Number.isFinite(e.w)) fail(`${at}.w`, `must be a number, got ${JSON.stringify(e.w)}`);
    return { kind: "drum", name: e.name ?? null, p: e.center, R: e.radius + d / 2, s, radius: e.radius, lead, turns, fixed, wGiven: e.w ?? null, unit, flip };
  });
  if (skew) {
    // every drum is worked in its own plane, side and lead as given, w along its own axis
    for (const e of els) {
      if (e.kind !== "drum") continue;
      e.basis = basisFor(e.unit);
      e.c = [dot(e.p, e.basis.x), dot(e.p, e.basis.y)];
      e.w = e.wGiven ?? dot(e.p, e.basis.z);
    }
    return { els, basis: null, skew };
  }
  for (const e of els) if (e.flip) { e.s = -e.s; e.lead = -e.lead; }
  const basis = basisFor(axis ?? [0, 0, 1]);
  for (const e of els) {
    e.c = [dot(e.p, basis.x), dot(e.p, basis.y)];
    e.w = e.wGiven ?? dot(e.p, basis.z);
  }
  return { els, basis, skew };
}

// The tangent from element i to element j in the plane: the unit normal q (the travel
// direction turned a quarter turn clockwise), the planar length, and where it leaves and
// lands. A ccw-wrapped circle is touched at centre + R q, a cw one at centre - R q.
function tangent(a, b, at) {
  const D = [b.c[0] - a.c[0], b.c[1] - a.c[1]];
  const dist = Math.hypot(D[0], D[1]);
  const k = a.R * a.s - b.R * b.s;
  if (!(dist > 1e-9) || Math.abs(k) > dist) fail(at, "no tangent between these two elements (they overlap, or sit on one axis)");
  const dh = [D[0] / dist, D[1] / dist], nh = [-dh[1], dh[0]];
  const ca = k / dist, cb = -Math.sqrt(Math.max(0, 1 - ca * ca));
  const q = [ca * dh[0] + cb * nh[0], ca * dh[1] + cb * nh[1]];
  const t = [-q[1], q[0]];
  return { q, planar: D[0] * t[0] + D[1] * t[1] };
}
const radialAngle = (e, q) => Math.atan2(e.s * q[1], e.s * q[0]) / RAD;
const planeToWorld = (basis, u, v, w) => [0, 1, 2].map((j) => u * basis.x[j] + v * basis.y[j] + w * basis.z[j]);
const pairAt = (i, n) => `through[${i}] to through[${(i + 1) % n}]`;

// A drum's wrap and the axial positions where the rope meets and leaves it, once its free
// tangent angles (exit at the line's first element, entry at its last, else both) are set.
function settleDrum(e, first, last) {
  if (e.fixed) {
    e.runOff = e.fixed.wrap < 0;
    e.wrap = Math.max(0, e.fixed.wrap);
    if (first) { e.entry = e.exit - e.s * e.wrap; e.wIn = e.w; e.wOut = e.w + (e.lead * e.wrap) / 360; }
    else { e.exit = e.entry + e.s * e.wrap; e.wOut = e.w; e.wIn = e.w - (e.lead * e.wrap) / 360; }
  } else {
    e.runOff = false;
    // a rope that only grazes the drum leaves where it lands; rounding can put the exit a
    // hair BEFORE the entry, which is no wrap, not a whole turn
    const swept = mod360(e.s * (e.exit - e.entry));
    e.wrap = (swept > 360 - GRAZE_DEG ? 0 : swept) + 360 * e.turns;
    e.wIn = e.w; e.wOut = e.w + (e.lead * e.wrap) / 360;
  }
}

// Samples a settled drum's arc into `points` (through `world(u, v, w)` in its plane) and
// returns its wrap record.
function wrapOf(e, d, world, points) {
  const steps = Math.max(1, Math.ceil(e.wrap / ARC_STEP_DEG));
  for (let j = 0; j <= steps; j++) {
    const f = j / steps, a = (e.entry + e.s * e.wrap * f) * RAD;
    points.push(world(e.c[0] + e.R * Math.cos(a), e.c[1] + e.R * Math.sin(a), e.wIn + (e.wOut - e.wIn) * f));
  }
  const theta = e.wrap * RAD;
  const len = Math.hypot(e.R * theta, (e.lead * e.wrap) / 360);
  return { on: e.name, angle: e.wrap, turns: e.wrap / 360, radius: e.R, bendRatio: (2 * e.radius) / d, length: len,
    entry: e.entry, exit: e.exit, w: [e.wIn, e.wOut], runOff: e.runOff, axis: e.unit };
}

/**
 * Solves a taut line (`closed: true` for a loop). Returns
 *   length   the centreline's length, mm
 *   spans    [{ from, to, length, fleet, fleetFrom, fleetTo }]: each free span; `fleetFrom`
 *            and `fleetTo` are its angle off the plane across each end's drum axis, degrees
 *            (0 at an anchor, and when the two ends sit at one axial position), `fleet` the
 *            larger. On a line whose axes are all parallel the three are equal.
 *   wraps    [{ on, angle, turns, radius, bendRatio, length, entry, exit, w: [in, out], runOff, axis }]
 *            per drum, in line order: degrees of rope on it, the pitch radius, drum diameter
 *            over rope diameter, the tangent angles about the axis, `runOff: true` when a
 *            terminated drum has less than no rope left on it (its wrap is then read as 0),
 *            and the drum's unit axis as given
 *   points   the centreline as [x, y, z] points, arcs sampled every ARC_STEP_DEG
 */
export function solveTaut({ d, through, closed = false }) {
  const { els, basis, skew } = readElements(d, through, closed);
  if (skew) return solveSkew(els, d, closed);
  const n = els.length;
  const tans = [];
  const links = closed ? n : n - 1; // tans[i] runs from element i to element (i + 1) % n
  for (let i = 0; i < links; i++) tans.push(tangent(els[i], els[(i + 1) % n], pairAt(i, n)));

  // wraps, then the axial position the rope has where it meets and leaves each element
  for (let i = 0; i < n; i++) {
    const e = els[i];
    if (e.kind !== "drum") { e.wIn = e.wOut = e.w; continue; }
    const first = !closed && i === 0, last = !closed && i === n - 1;
    e.exit = last ? null : radialAngle(e, tans[i].q);
    e.entry = first ? null : radialAngle(e, tans[(i - 1 + n) % n].q);
    settleDrum(e, first, last);
  }

  const world = (u, v, w) => planeToWorld(basis, u, v, w);
  const points = [], spans = [], wraps = [];
  let length = 0;
  for (let i = 0; i < n; i++) {
    const e = els[i];
    if (e.kind === "anchor") points.push(world(e.c[0], e.c[1], e.w));
    else {
      const wrap = wrapOf(e, d, world, points);
      length += wrap.length;
      wraps.push(wrap);
    }
    if (i < links) {
      const next = els[(i + 1) % n];
      const dw = next.wIn - e.wOut;
      const len = Math.hypot(tans[i].planar, dw);
      length += len;
      const fleet = Math.atan2(Math.abs(dw), tans[i].planar) / RAD;
      spans.push({ from: e.name, to: next.name, length: len, fleet, fleetFrom: fleet, fleetTo: fleet });
    }
  }
  if (closed) points.push(points[0].slice());
  return { length, spans, wraps, points };
}

// A line with a skew pair of axes, solved span by span. An anchor's span touches its drum
// at the point-to-circle tangent from the anchor, in the drum's own plane. A span between
// two drums has one unknown, x, the angle it leaves drum a at: from P(x) the tangent lands
// on drum b at Q, and the tangent from Q back onto a must leave at x again. That residual
// is scanned once round a (SPAN_SCAN steps), each sign change bisected to TAUT_TOL_DEG, and
// the shortest such span is the taut rope's. A drum's `lead` couples a span to the drum's
// wrap, which the span before it sets; the spans are swept in line order (once on an open
// line; a loop until no angle moves more than TAUT_TOL_DEG). A span that could only run
// straight along a drum's axis (fleet 90 degrees) has left the groove and is no answer.
function solveSkew(els, d, closed) {
  const n = els.length, links = closed ? n : n - 1;
  const onDrum = (e, angle, w) => {
    const a = angle * RAD;
    return planeToWorld(e.basis, e.c[0] + e.R * Math.cos(a), e.c[1] + e.R * Math.sin(a), w);
  };
  const leaves = (e) => (e.kind === "anchor" ? e.p : onDrum(e, e.exit, e.wOut));
  const meets = (e) => (e.kind === "anchor" ? e.p : onDrum(e, e.entry, e.wIn));
  const ends = (i) => [!closed && i === 0, !closed && i === n - 1];
  const settle = (i) => settleDrum(els[i], ...ends(i));
  // the radial angle at which a span leaving drum e toward Q (or arriving from Q) touches
  // it; NaN when Q, seen along e's axis, lies inside the rope's circle on e
  const touch = (e, Q, leaving) => {
    const point = { c: [dot(Q, e.basis.x), dot(Q, e.basis.y)], R: 0, s: 1 };
    if (!(Math.hypot(point.c[0] - e.c[0], point.c[1] - e.c[1]) > e.R)) return NaN;
    return radialAngle(e, (leaving ? tangent(e, point, "") : tangent(point, e, "")).q);
  };
  // span i -> j between drums, leaving i at x: how far the tangent back from where it
  // lands on j moves x (0 for a groove-tangent span); leaves both drums settled at x
  const residual = (i, j, x) => {
    const a = els[i], b = els[j];
    a.exit = x; settle(i);
    b.entry = touch(b, leaves(a), false);
    if (Number.isNaN(b.entry)) return NaN;
    settle(j);
    return mod360(touch(a, meets(b), true) - x + 180) - 180;
  };
  // bisects a sign change of the residual; null when it closes on a jump, not a root (a
  // wrap passing a whole turn moves a leaded drum's rope a lead along it)
  const refine = (i, j, lo, hlo, hi) => {
    while (hi - lo > TAUT_TOL_DEG) {
      const mid = (lo + hi) / 2, h = residual(i, j, mid);
      if (Number.isNaN(h)) return null;
      if ((h < 0) === (hlo < 0)) { lo = mid; hlo = h; } else hi = mid;
    }
    const x = (lo + hi) / 2;
    return Math.abs(residual(i, j, x)) < ROOT_TOL_DEG ? x : null;
  };
  const solveSpan = (i) => {
    const j = (i + 1) % n, a = els[i], b = els[j];
    if (a.kind === "anchor" && b.kind === "anchor") return;
    if (a.kind === "anchor" || b.kind === "anchor") {
      const angle = a.kind === "anchor" ? touch(b, a.p, false) : touch(a, b.p, true);
      if (Number.isNaN(angle)) fail(pairAt(i, n), "no tangent between these two elements (seen along the drum's axis, the anchor lies inside the rope's circle on it)");
      if (a.kind === "anchor") { b.entry = angle; settle(j); } else { a.exit = angle; settle(i); }
      return;
    }
    let best = null;
    const bracket = (x0, h0, x1, h1) => {
      // NaN fails both tests; a jump of half a turn is the residual wrapping, not a root
      if (!(h0 * h1 <= 0 && Math.abs(h1 - h0) < 180)) return;
      const x = h0 === 0 ? x0 : refine(i, j, x0, h0, x1);
      if (x === null) return;
      residual(i, j, x);
      const P = leaves(a), Q = meets(b), len = Math.hypot(Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]);
      if (!best || len < best.len) best = { x, len };
    };
    let x0 = -180, h0 = residual(i, j, x0);
    for (let k = 1; k <= SPAN_SCAN; k++) {
      const x1 = -180 + (360 * k) / SPAN_SCAN, h1 = residual(i, j, x1);
      if (Number.isNaN(h0) !== Number.isNaN(h1)) {
        // the edge of the angles a span can leave from: the residual runs steeply to it, so
        // a root can sit between the edge and the sample; find the edge, test from there
        let lo = x0, hi = x1; // lo stays on h0's side
        while (hi - lo > TAUT_TOL_DEG) {
          const mid = (lo + hi) / 2;
          if (Number.isNaN(residual(i, j, mid)) === Number.isNaN(h0)) lo = mid; else hi = mid;
        }
        if (Number.isNaN(h0)) bracket(hi, residual(i, j, hi), x1, h1);
        else bracket(x0, h0, lo, residual(i, j, lo));
      } else bracket(x0, h0, x1, h1);
      x0 = x1; h0 = h1;
    }
    if (!best) fail(pairAt(i, n), "no tangent between these two elements (no span leaves one drum's groove tangent to the other's)");
    residual(i, j, best.x);
  };

  for (let i = 0; i < n; i++) if (els[i].kind === "drum") { els[i].entry = els[i].exit = 0; settle(i); }
  let settled = false, worst = 0;
  for (let sweep = 0; sweep < TAUT_MAX_ITER && !settled; sweep++) {
    const before = els.map((e) => [e.entry, e.exit]);
    for (let i = 0; i < links; i++) solveSpan(i);
    let moved = 0;
    els.forEach((e, i) => {
      if (e.kind !== "drum") return;
      // a drum's entry is set by the span before it, its exit by its own
      [[e.entry, before[i][0], (i - 1 + n) % n], [e.exit, before[i][1], i]].forEach(([now, was, link]) => {
        const m = Math.abs(mod360(now - was + 180) - 180);
        if (m > moved) { moved = m; worst = link; }
      });
    });
    // an open line's spans each see the drum before them settled already, so one sweep in
    // line order is exact; a loop's first span saw its drum's entry before the last span set it
    settled = closed ? sweep > 0 && moved <= TAUT_TOL_DEG : true;
  }
  if (!settled) fail(pairAt(worst, n), "no tangent between these two elements (the rope does not settle in both grooves)");

  const points = [], spans = [], wraps = [];
  let length = 0;
  const fleetAt = (e, u, len) => (e.kind === "drum" && len > 0 ? Math.asin(Math.min(1, Math.abs(dot(u, e.unit)) / len)) / RAD : 0);
  for (let i = 0; i < n; i++) {
    const e = els[i];
    if (e.kind === "anchor") points.push(e.p.slice());
    else {
      const wrap = wrapOf(e, d, (u, v, w) => planeToWorld(e.basis, u, v, w), points);
      length += wrap.length;
      wraps.push(wrap);
    }
    if (i < links) {
      const next = els[(i + 1) % n];
      const P = leaves(e), Q = meets(next);
      const D = [Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]];
      const len = Math.hypot(D[0], D[1], D[2]);
      length += len;
      const fleetFrom = fleetAt(e, D, len), fleetTo = fleetAt(next, D, len);
      spans.push({ from: e.name, to: next.name, length: len, fleet: Math.max(fleetFrom, fleetTo), fleetFrom, fleetTo });
    }
  }
  if (closed) points.push(points[0].slice());
  return { length, spans, wraps, points };
}
