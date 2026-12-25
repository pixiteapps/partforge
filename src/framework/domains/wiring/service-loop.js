// serviceLoop: a cable crossing a hinge in a flat loop beside it. The loop has one length, long
// enough for every angle of the joint, so it is sized over the whole travel and not at the pose
// on screen: the length must not change as the joint turns.
//
// Everything happens in the hinge's plane, in a basis that rides with the `from` clip: x along
// the arm from the hinge to that clip, y = axis × x. The numbers that describe the layout there
// (the LAYOUT below) are the same wherever the assembly stands and whatever the joint's angle,
// so one scan of the travel serves every pose. They are rounded to 1e-9 before the scan uses
// them, and that same rounded set is the cache's key: the scan is then a function of its key
// alone, and a pose gives the same bits whether or not another pose was solved before it.
//
// The cable's shape is solveSlack's, and its length and ends are exact. What can go wrong is
// the FLIP: a loop whose ends lean against the side it hangs on snaps through to another shape
// somewhere along the travel. The solver keeps no memory, so a flip shows as a jump between
// neighbouring angles that does not shrink as the angles close in on each other.
import { xformPoint, xformDir } from "../../geometry/xform.js";
import { solveSlack, slackDistance } from "../../lines/slack.js";
import { vec3, unit, num, travel, show } from "./check.js";

const RAD = Math.PI / 180, TAU = 2 * Math.PI;
const SCAN = 64; // steps over the range, or more to keep each at most
const STEP = 3; // degrees
const LEAST = 1.02; // the shortest loop tried, times the farthest the clips get apart
const MOST = 3; // and the longest
const RUNGS = 16; // the lengths tried between the two, in even ratios
const HALVINGS = 8; // between two rungs, to 0.03%
// The scan reads some angles and the tightest bend can fall between two of them, a little under
// what either reads. An automatic length therefore aims this much over the cable's limit, or
// the loop it picked would fail its own limit at an angle nobody scanned.
const AIM = 1.001;
const JUMP = 0.25; // rad: neighbouring shapes further apart than this may be a flip
const FLIP_HALVINGS = 10;
const SLIP = 2; // degrees: a shape that is gone and back within this is the solver's slip, not a flip (slips seen are 0.1 to 1° wide)
const FLAT_MM = 0.01; // out of the plane by this is rounding
const FLAT_DEG = 1;
const MEET = 1e-6; // mm: clips this close have no line between them (slack.js's own limit)
const TIE = 1e-6; // rad: over the layout's rounding, so an exact tie always falls one way
const REACH_TOL = 1e-9;
const RETRY = 1 + 1e-6;
const CACHE = 64;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const r1 = (v) => Math.round(v * 10) / 10 + 0;
const r3 = (v) => Math.round(v * 1000) / 1000 + 0;
const r9 = (v) => Math.round(v * 1e9) / 1e9 + 0;
const finite = (v) => (Number.isFinite(v) ? v : null);
/** `a` counted on the turn nearest `target`. */
const near = (a, target) => a + TAU * Math.round((target - a) / TAU);
const turned = ([x, y], q) => { const c = Math.cos(q), s = Math.sin(q); return [c * x - s * y, s * x + c * y]; };

export function checkServiceLoop(def, fail) {
  const out = { crossing: "serviceLoop" };
  if (def.frame != null) {
    if (typeof def.frame !== "string") fail("frame", `must be a frame's name, got ${show(def.frame)}`);
    out.frame = def.frame;
  }
  out.center = vec3(fail, "center", def.center);
  for (const key of ["axis", "bulge"]) { unit(fail, key, def[key]); out[key] = vec3(fail, key, def[key]); }
  Object.assign(out, travel(fail, def));
  if (def.length != null) out.length = num(fail, "length", def.length, { positive: true });
  return out;
}

export function solveServiceLoop(def, { from, to, cable, resolve, pieceOf, fail }) {
  const M = resolve(def.frame ?? null);
  const place = (f, v) => { if (!M) return v; const o = [0, 0, 0]; f(o, M, v[0], v[1], v[2]); return o; };
  const center = place(xformPoint, def.center);
  const rides = pieceOf(def.frame ?? null);
  if (rides == null) {
    fail("frame", `the hinge (center, axis, bulge) must be on one of the two pieces it joins, and ${def.frame == null ? "the part itself" : `frame ${show(def.frame)}`} is neither ${show(from.name)}'s nor ${show(to.name)}'s — give serviceLoop a frame, the one either clip rides on`);
  }
  const axis = place(xformDir, unit(fail, "axis", def.axis));
  const bulge = place(xformDir, unit(fail, "bulge", def.bulge));

  const offPlane = Math.abs(dot(axis, sub(to.at, from.at)));
  if (offPlane > FLAT_MM) fail("", `the two clips are ${r3(offPlane)} mm apart along the hinge axis — a service loop is flat; move one of them`);
  for (const p of [from, to]) {
    const off = Math.asin(Math.min(1, Math.abs(dot(axis, p.dir)))) / RAD;
    if (off > FLAT_DEG) fail("", `the dir of ${show(p.name)} is ${r1(off)}° out of the hinge's plane — a service loop is flat; turn it square to the axis`);
  }

  // The plane's basis. A `from` clip on the axis itself has no arm; its dir rides with it as well.
  const flat = (v) => { const a = dot(axis, v); return [v[0] - a * axis[0], v[1] - a * axis[1], v[2] - a * axis[2]]; };
  let arm = flat(sub(from.at, center)), rf = Math.hypot(...arm);
  if (rf < MEET) { arm = flat(from.dir); rf = 0; }
  const X = unit(fail, "center", arm), Y = cross(axis, X);
  const inPlane = (v) => [dot(X, v), dot(Y, v)];
  const heading = (v) => { const [x, y] = inPlane(v), l = Math.hypot(x, y); return [x / l, y / l]; };

  // The layout at joint angle 0: `to` turned back by the angle it stands at now.
  const [lo, hi] = def.range, now = def.angle * RAD;
  const leave = heading(from.dir), arrive = heading(to.dir), toArm = inPlane(sub(to.at, center));
  const to0 = turned(toArm, -now), arrive0 = turned(arrive, -now);
  // `bulge` is judged at the middle of the travel. Given on the `to` piece it turns with the
  // joint, so there it is where that piece will have carried it.
  const mid = ((lo + hi) / 2) * RAD;
  const lean = rides === 1 ? turned(inPlane(bulge), mid - now) : inPlane(bulge);
  const at = turned(to0, mid), chord = [at[0] - rf, at[1]];
  const across = Math.hypot(...chord), square = (lean[1] * chord[0] - lean[0] * chord[1]) / across; // bulge · (axis × chord)
  // clips that meet there have no line to be on a side of, and the scan says so
  if (across > MEET && Math.abs(square) < TIE) fail("bulge", `must point to one side of the line from ${show(from.name)} to ${show(to.name)}, across the hinge axis`);

  const scan = scanned([rf, ...leave, ...to0, ...arrive0, lo, hi, square < 0 ? -1 : 1, cable.minBendMoving, def.length ?? 0].map(r9));
  const pair = `${show(from.name)} to ${show(to.name)}`;
  const tooShort = (length, q, d) =>
    fail("", `a ${r3(length)} mm loop does not reach from ${pair} at ${r1(q)}° (it needs at least ${Math.floor(d * 10 + 1) / 10} mm)`);
  if (scan.meet != null) fail("", `the clips ${show(from.name)} and ${show(to.name)} meet at ${r1(scan.meet)}° — a loop needs room between its ends; move one of them`);
  if (scan.short) tooShort(def.length, scan.short.q, scan.short.chord);
  if (scan.away) fail("bulge", `${show(from.name)} and ${show(to.name)} lean the loop to the side away from bulge at every angle of its range — lean their dirs toward bulge, or point bulge the other way`);
  if (!scan.over) fail("", `the loop from ${pair} could not be calculated at any angle of its range; check its numbers`);

  // This pose, from where the clips really are and not from the rounded layout.
  const { side } = scan, length = def.length ?? scan.length;
  const end = inPlane(sub(to.at, from.at)), reach = Math.hypot(...end);
  const r = solve({
    end, length, side,
    theta0: near(Math.atan2(leave[1], leave[0]), scan.theta0),
    theta1: near(Math.atan2(arrive[1], arrive[0]), scan.theta1 + now),
  });
  if (r.reason === "short") tooShort(length, def.angle, reach);
  if (r.reason === "coincident") fail("", `the clips ${show(from.name)} and ${show(to.name)} meet at ${r1(def.angle)}° — a loop needs room between its ends; move one of them`);
  if (!r.ok) fail("", `the loop from ${pair} could not be calculated at ${r1(def.angle)}°; change its length or move a clip a little`);

  const points = r.points.map(([x, y]) => from.at.map((c, i) => c + x * X[i] + y * Y[i]));
  points[0] = from.at.slice();
  points[points.length - 1] = to.at.slice();
  const minBend = finite(r.minRadius);
  return {
    points, length, minBend, minBendAt: minBend == null ? null : r.minAt, twist: null,
    // How far the cable's direction jumps, against none at all: "flip 96°, limit 0°".
    limits: [{ what: "flip", value: scan.flip ? r1(scan.flip.jump / RAD) : 0, limit: 0, unit: "°", ok: !scan.flip }],
    report: {
      kind: "serviceLoop", length: r3(length), auto: def.length == null, spare: r3(length - reach),
      minBend: minBend == null ? null : r3(minBend),
      over: { minBend: finite(r3(scan.over.minBend)), at: r3(scan.over.at) },
      flipAt: scan.flip ? r3(scan.flip.at) : null,
      inside: def.angle >= lo && def.angle <= hi,
    },
  };
}

// "unstable" means the solver could not read this very pose, about 1 in 50,000: one a
// millionth longer nearly always reads.
function solve(input) {
  const r = solveSlack(input);
  return r.reason === "unstable" ? solveSlack({ ...input, length: input.length * RETRY }) : r;
}

const cache = new Map();

/** The scan of a layout, remembered. `layout` is a list of rounded numbers and all the scan reads. */
function scanned(layout) {
  const key = layout.join(" ");
  let s = cache.get(key);
  if (!s) {
    s = scanRange(layout);
    if (cache.size >= CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, s);
  }
  return s;
}

/**
 * The loop over the joint's whole travel: its length, its tightest bend and where it flips.
 * Angles in degrees except `theta0` and `theta1` (the end headings at joint angle 0, radians,
 * on the turn the loop takes) and `flip.jump`. `away` when it hangs on the side away from
 * `side` at every angle. `{ meet }` or `{ short }` when there is no loop.
 */
function scanRange([rf, lx, ly, tx, ty, ax, ay, lo, hi, side, limit, given]) {
  const endAt = (q) => { const [x, y] = turned([tx, ty], q * RAD); return [x - rf, y]; };

  // Clips the same distance from the hinge pass through each other once a turn, most likely
  // between two scanned angles.
  if (Math.abs(rf - Math.hypot(tx, ty)) < MEET) {
    const q = rf < MEET ? lo : -Math.atan2(ty, tx) / RAD;
    const meet = q + 360 * Math.ceil((lo - q) / 360 - 1e-9);
    if (meet <= hi + 1e-6) return { meet };
  }

  // The end headings: the start within half a turn of the chord, the arrival nearest the
  // start's mirror image about it. That is the plain bow; any other turn would add a curl. A
  // tie goes the way the bow on this side turns.
  const mid = (lo + hi) / 2, c = endAt(mid), psi = Math.atan2(c[1], c[0]);
  const theta0 = near(Math.atan2(ly, lx), psi + side * TIE);
  const theta1 = near(Math.atan2(ay, ax) + mid * RAD, 2 * psi - theta0 - side * TIE) - mid * RAD;
  const shapeAt = (q, length) => solve({ end: endAt(q), theta0, theta1: theta1 + q * RAD, length, side });

  const steps = Math.max(SCAN, Math.ceil((hi - lo) / STEP));
  const angles = Array.from({ length: steps + 1 }, (_, i) => lo + ((hi - lo) * i) / steps);
  const reach = Math.max(...angles.map((q) => Math.hypot(...endAt(q))));
  const read = (length) => {
    const all = angles.map((q) => ({ q, r: shapeAt(q, length) }));
    const { kept, flips } = follow(all.filter((s) => s.r.ok), (q) => ({ q, r: shapeAt(q, length) }));
    // a loop is often at its tightest just before it flips, which following it has read
    const over = [...kept, ...flips.flatMap((f) => f.sides)]
      .reduce((w, { q, r }) => (w && w.minBend <= r.minRadius ? w : { minBend: r.minRadius, at: q }), null);
    return { length, all, kept, flips, over };
  };

  let best;
  if (given) {
    best = read(given);
    const short = best.all.filter((s) => s.r.reason === "short").map(({ q }) => ({ q, chord: Math.hypot(...endAt(q)) }));
    if (short.length) return { short: short.reduce((a, b) => (b.chord > a.chord * (1 + REACH_TOL) ? b : a)) };
  } else {
    // Longer is not always easier on the cable: a loop can meet the limit at one length and be
    // past it again at three times that. So the lengths are tried from the shortest up, and
    // only the gap below the first that does is searched for a shorter one.
    const meets = (s) => !s.over || s.over.minBend >= limit * AIM;
    const rung = (k) => reach * LEAST * (MOST / LEAST) ** (k / (RUNGS - 1));
    let k = 0;
    best = read(rung(0));
    while (!meets(best) && ++k < RUNGS) best = read(rung(k));
    if (k > 0 && k < RUNGS) {
      let under = rung(k - 1);
      for (let i = 0; i < HALVINGS; i++) {
        const s = read((under + best.length) / 2);
        if (meets(s)) best = s; else under = s.length;
      }
    }
  }
  const away = best.kept.length > 0 && best.kept.every(({ r }) => side * bowOf(r.points) < 0);
  return { length: best.length, side, theta0, theta1, over: best.over, away, flip: best.flips.reduce((w, f) => (w && w.jump >= f.jump ? w : f), null) };
}

/** The area between a cable and its chord, positive with the cable on the left of the way from start to end. */
const bowOf = (points) => -points.reduce((sum, [x, y], i) => (i ? sum + (points[i - 1][0] * y - x * points[i - 1][1]) / 2 : 0), 0);

const apart = (a, b) => slackDistance(a.r, b.r) > JUMP;

/**
 * Follow the shape along the travel. `list` is the scan's readings `{ q, r }` in order of
 * angle, `read(q)` takes another. Returns every place where the shape changes for good,
 * `flips: [{ at, jump, sides }]` (`jump` the change in heading, radians; `sides` the poses next
 * to it), and `kept`, the readings that count.
 *
 * A flip is two neighbours that stay apart however far the angles close in on each other. But
 * two shapes of least energy can lie close together, and on hinges with unequal arms the solver
 * now and then lands in the other one over a hair of the travel and is back again. That is the
 * solver's slip and not the cable's: its two edges are no flips, and what it read between them
 * does not count.
 */
function follow(list, read) {
  const edges = [];
  for (let i = 1; i < list.length; i++) {
    let a = list[i - 1], b = list[i];
    for (let k = 0; k < FLIP_HALVINGS && apart(a, b); k++) {
      // Poses the solver cannot read gather where a shape is about to give way, so ask beside
      // one; with none to be read the interval stands as it is, its two sides still apart.
      let m = null;
      for (const f of [0.5, 0.45, 0.55, 0.3, 0.7]) if (!m?.r.ok) m = read(a.q + f * (b.q - a.q));
      if (!m.r.ok) break;
      if (slackDistance(a.r, m.r) > slackDistance(m.r, b.r)) b = m; else a = m;
    }
    if (apart(a, b)) edges.push({ at: (a.q + b.q) / 2, jump: slackDistance(a.r, b.r), sides: [a, b] });
  }
  if (!edges.length) return { kept: list, flips: [] };

  // An edge close to an end of the range has its other edge, if it is a slip's, just outside.
  const lo = list[0].q, hi = list[list.length - 1].q;
  const same = (a, b) => a.r.ok && b.r.ok && !apart(a, b);
  const flips = [], slips = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i], next = edges[i + 1];
    if (next && next.at - e.at < SLIP && same(e.sides[0], next.sides[1])) { slips.push([e.at, next.at]); i++; }
    else if (e.at - lo < SLIP && same(read(lo - SLIP), e.sides[1])) slips.push([lo, e.at]);
    else if (hi - e.at < SLIP && same(e.sides[0], read(hi + SLIP))) slips.push([e.at, hi]);
    else flips.push(e);
  }
  return { kept: list.filter(({ q }) => !slips.some(([a, b]) => q >= a && q <= b)), flips };
}
