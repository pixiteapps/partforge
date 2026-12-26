// wrap: a cable crossing a twisting joint as a flat clock-spring, from a clip on the hub to one
// on the housing round it. Turning the joint winds the spiral up or lets it out, so the cable
// bends a little everywhere and does not twist at all.
//
// It is a SHAPE and not a mechanics solve: a family of spirals between the two radii, one
// number `b` choosing among them. Raising b from 0 to 1 moves cable from the hub out to the
// housing, which makes a spiral of the same turns longer; at each angle of the joint, b is the
// one that keeps the cable's length. How far b can go is what a wrap has to give, so a length
// serves the whole travel when it is
//
//   at least   the most turns wound as near the hub as they go (b = 0), and
//   at most    the fewest turns wound as near the housing as they go (b = 1).
//
// The middle of that window is the length. More turns widen it, which is why there is a least
// number of them.
//
// Nor does a spiral know how thick the cable is. Taking up the joint's travel can need its turns
// packed closer than the cable's diameter, round the hub at one end of the range and round the
// housing at the other: `spacing` says how close they come. Turns picked here keep the
// cable off itself where any number of them does; past that it is only reported, and what
// helps is a wider gap between the radii or a thinner cable.
//
// Everything is worked out as if the spiral wound counterclockwise from the inner clip to the
// outer one, and mirrored for one that winds the other way. Both ends of every spiral run along
// the tangent, whatever b is: a clip holds the cable's end along its dir, and that dir cannot
// turn as the joint does. A clip whose dir is not the tangent is reported as a kink.
import { xformPoint, xformDir } from "../../geometry/xform.js";
import { vec3, unit, num, show } from "./check.js";
import { travel, jointFrame, placer, remembered, rangeLimit } from "./joint.js";
import { angleBetween } from "./fixed.js";

const RAD = Math.PI / 180, TAU = 2 * Math.PI;
const OFF = 0.01; // mm: a clip this far off its radius or the plane is rounding
// 10° chords come out 0.13% short of the length they stand for; these, 0.08%.
const STEP = 8 * RAD;
const LEAST_STEPS = 24; // for a spiral of a fraction of a turn, which bends unevenly
const PANELS = 256; // Simpson's rule: within 1e-6 mm from a turn and a half up, 20 to 40 mm
const TRIES = 60;
const ROOT = 1e-13; // of b
const SCAN = 64; // steps over the range
const MOST_TURNS = 100;
const TIE = 1e-6; // of a turn: over the layout's rounding, so an exact tie always falls one way
const REL_TOL = 1e-9;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const r1 = (v) => Math.round(v * 10) / 10 + 0;
const r3 = (v) => Math.round(v * 1000) / 1000 + 0;
const r9 = (v) => Math.round(v * 1e9) / 1e9 + 0;

export function checkWrap(def, fail) {
  const out = { crossing: "wrap", ...jointFrame(fail, def) };
  out.center = vec3(fail, "center", def.center);
  unit(fail, "axis", def.axis);
  out.axis = vec3(fail, "axis", def.axis);
  Object.assign(out, travel(fail, def));
  out.inner = num(fail, "inner", def.inner, { positive: true });
  out.outer = num(fail, "outer", def.outer, { positive: true });
  if (!(out.outer > out.inner)) fail("outer", `must be more than inner (${show(out.inner)}), got ${show(out.outer)}`);
  if (def.turns != null) {
    out.turns = num(fail, "turns", def.turns);
    if (!out.turns || Math.abs(out.turns) > MOST_TURNS) fail("turns", `must be a number of turns up to ${MOST_TURNS}, negative to wind the other way about axis, and not 0, got ${show(def.turns)}`);
  }
  return out;
}

export function solveWrap(def, { from, to, cable, resolve, fail }) {
  const { inner, outer, angle } = def;
  const place = placer(resolve(def.frame ?? null));
  const center = place(xformPoint, def.center);
  const axis = place(xformDir, unit(fail, "axis", def.axis));

  // Each clip from the centre: `r` its radius, `x` the way to it in the plane.
  const [a, z] = [from, to].map((p) => {
    const v = p.at.map((c, i) => c - center[i]), up = dot(axis, v);
    if (Math.abs(up) > OFF) fail("", `${show(p.name)} is ${r3(Math.abs(up))} mm out of the hub's plane (through center, square to axis) — a wrap is flat; move the clip or center`);
    const flat = v.map((c, i) => c - up * axis[i]), r = Math.hypot(...flat);
    return { p, r, x: flat.map((c) => c / r) };
  });
  // Which end is the hub's is read off the clip that is nearest a radius, by which one that is:
  // a tolerance could not tell radii 0.01 mm apart.
  const off = (c, radius) => Math.abs(c.r - radius), isAt = (c, radius) => off(c, radius) <= OFF;
  const [offA, offZ] = [a, z].map((c) => Math.min(off(c, inner), off(c, outer)));
  const hubFirst = offA <= offZ ? off(a, inner) < off(a, outer) : off(z, inner) >= off(z, outer);
  const [hub, box] = hubFirst ? [a, z] : [z, a];
  if (!isAt(hub, inner) || !isAt(box, outer)) {
    const [bad, other, key] = isAt(hub, inner) ? [box, hub, "outer"] : [hub, box, "inner"];
    const [is, otherKey] = [`${show(bad.p.name)} is ${r3(bad.r)} mm from the axis`, key === "inner" ? "outer" : "inner"];
    if (!isAt(other, def[otherKey])) fail("", `${show(a.p.name)} is ${r3(a.r)} mm from the axis — it must be at inner (${r3(inner)} mm) or outer (${r3(outer)} mm)`);
    fail("", `${is} — it must be at ${key} (${r3(def[key])} mm), ${show(other.p.name)} being at ${otherKey}`);
  }

  // How far round the outer clip stands from the inner one, in turns and the way the spiral
  // winds, taken back to joint angle 0. The joint turns `to`; when that is the hub's clip,
  // turning it on brings the two closer.
  const way = def.turns < 0 ? -1 : 1;
  const perDeg = (way * (hubFirst ? 1 : -1)) / 360;
  const Y = cross(axis, hub.x);
  const apart = (way * Math.atan2(dot(Y, box.x), dot(hub.x, box.x))) / TAU - perDeg * angle;
  const [lo, hi] = def.range, over = lo === -hi ? `±${r1(hi)}°` : `${r1(lo)}° to ${r1(hi)}°`;
  const fit = fitted([inner, outer, apart - Math.floor(apart), perDeg < 0 ? -1 : 1, lo, hi, Math.abs(def.turns ?? 0), cable.d].map(r9));
  if (fit.length == null) {
    const { least } = fit, between = `between radius ${r3(inner)} and ${r3(outer)}`;
    if (least == null) fail("", `no wrap of up to ${MOST_TURNS} turns ${between} can take up ${over} — make the gap wider or the range smaller`);
    fail("", `${r3(def.turns)} turn${Math.abs(def.turns) === 1 ? "" : "s"} ${between} cannot take up ${over} — use at least ${least}${way < 0 ? `, wound the same way (-${least})` : ""}`);
  }

  const { length } = fit, turns = fit.turns + perDeg * angle, within = rangeLimit(def);
  const s = spiral(inner, outer, turns, length);
  if (!s) fail("", `the ${r3(length)} mm wrap from ${show(from.name)} to ${show(to.name)} cannot take up ${r1(angle)}° — it is as long as its range (${over}) needs`);

  const lift = ([x, y]) => hub.x.map((c, i) => x * c + way * y * Y[i]);
  const points = s.points.map((q) => lift(q).map((c, i) => center[i] + c));
  points[0] = hub.p.at.slice();
  points[points.length - 1] = box.p.at.slice();
  if (!hubFirst) points.reverse();

  // The clip the spiral's end follows worst, by its true tangent and not the first chord.
  let kink = null;
  for (const [c, tangent] of [[hub, s.leave], [box, s.arrive]]) {
    const t = lift(tangent), l = Math.hypot(...t) * (hubFirst ? 1 : -1);
    const off = r3(angleBetween(t.map((v) => v / l), c.p.dir) / RAD);
    if (off > 0 && (!kink || off > kink.angle)) kink = { at: c.p.name, angle: off };
  }

  return {
    points, length, minBend: s.minBend, minBendAt: hubFirst ? s.at : length - s.at, twist: null, kink, limits: [within],
    report: {
      kind: "wrap", length: r3(length), turns: r3(way * turns), auto: def.turns == null,
      minBend: r3(s.minBend), spacing: s.spacing && r3(s.spacing), over: { minBend: r3(fit.minBend), spacing: fit.spacing && r3(fit.spacing) },
      inside: within.ok,
    },
  };
}

// The spiral's radius goes from 0 to 1 of the way out as `t` goes from 0 to 1, its angle being
// linear in t: this blend, by `b`, of a curve that lingers at the hub and its mirror image.
// `near` is flat at BOTH ends (its slope is 42 t⁵(1 - t)), which keeps the ends tangential; the
// 6th power leaves its mean at 1/4, so the two extremes are far enough apart in length to
// take up a joint's travel in few turns.
const near = (t) => t ** 6 * (7 - 6 * t);
const nearSlope = (t) => 42 * t ** 5 * (1 - t);
const nearCurve = (t) => 42 * t ** 4 * (5 - 6 * t);
const out = (t, b) => (1 - b) * near(t) + b * (1 - near(1 - t));
const outSlope = (t, b) => (1 - b) * nearSlope(t) + b * nearSlope(1 - t);
const outCurve = (t, b) => (1 - b) * nearCurve(t) - b * nearCurve(1 - t);

/** The true length of a spiral of `turns`. */
function lengthOf(inner, outer, turns, b) {
  const gap = outer - inner, sweep = TAU * turns;
  let sum = 0;
  for (let k = 0; k <= PANELS; k++) {
    const t = k / PANELS, w = k === 0 || k === PANELS ? 1 : k % 2 ? 4 : 2;
    sum += w * Math.hypot(gap * outSlope(t, b), sweep * (inner + gap * out(t, b)));
  }
  return sum / (3 * PANELS);
}

/**
 * The least distance between the centrelines of neighbouring turns, along a radius; null under
 * one full turn, which has no neighbour. It is least at an end of the spiral, usually, where
 * the turns lie close round the hub or the housing.
 */
function spacingOf(inner, outer, turns, b) {
  if (turns < 1) return null;
  let least = Infinity;
  for (let k = 0; k <= PANELS; k++) {
    const t = ((1 - 1 / turns) * k) / PANELS;
    least = Math.min(least, out(t + 1 / turns, b) - out(t, b));
  }
  return (outer - inner) * least;
}

/**
 * The spiral of `turns` that is `length` long, or null when none is: `points` in the plane, x
 * toward the inner clip, `leave` and `arrive` the directions at its ends, `minBend` the
 * tightest bend at any of the points and `at` the length along to it, `spacing`
 * as spacingOf gives it.
 */
function spiral(inner, outer, turns, length) {
  if (!(turns > 0) || !(lengthOf(inner, outer, turns, 0) <= length * (1 + REL_TOL)) || !(lengthOf(inner, outer, turns, 1) >= length * (1 - REL_TOL))) return null;
  const b = blend((m) => lengthOf(inner, outer, turns, m) - length);
  const spacing = spacingOf(inner, outer, turns, b);
  const gap = outer - inner, sweep = TAU * turns, n = Math.max(LEAST_STEPS, Math.ceil(sweep / STEP - 1e-9));
  const points = Array.from({ length: n + 1 }, (_, k) => {
    const r = inner + gap * out(k / n, b), q = (sweep * k) / n;
    return [r * Math.cos(q), r * Math.sin(q)];
  });
  // The bend by the curve's own curvature and not by circles through neighbouring points: a
  // spiral wound near the hub is tightest right at its clip, with no neighbour on one side.
  let minBend = Infinity, at = 0, run = 0;
  for (let k = 0; k <= n; k++) {
    const t = k / n, r = inner + gap * out(t, b), d1 = (gap * outSlope(t, b)) / sweep, d2 = (gap * outCurve(t, b)) / sweep ** 2;
    const bend = Math.hypot(r, d1) ** 3 / Math.abs(r * r + 2 * d1 * d1 - r * d2);
    if (k) run += Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
    if (bend < minBend) { minBend = bend; at = run; }
  }
  const tangent = (t) => {
    const dr = gap * outSlope(t, b), rq = sweep * (inner + gap * out(t, b)), c = Math.cos(sweep * t), s = Math.sin(sweep * t);
    return [dr * c - rq * s, dr * s + rq * c];
  };
  return { points, leave: tangent(0), arrive: tangent(1), minBend, at, spacing };
}

/**
 * The b in 0..1 where `spare` (the length too much, rising with b) is 0. Regula falsi: the
 * length is nearly straight in b, so this takes a handful of tries where halving takes 45. An
 * end that stays put twice has its value halved, or the other would creep.
 */
function blend(spare) {
  let a = 0, z = 1, fa = spare(0), fz = spare(1), kept = 0;
  if (fa >= 0) return 0; // the window's own edges, to rounding
  if (fz <= 0) return 1;
  for (let i = 0; i < TRIES && z - a > ROOT; i++) {
    const m = (a * fz - z * fa) / (fz - fa), f = spare(m);
    if (Math.abs(f) < 1e-10) return m;
    if (f < 0) { a = m; fa = f; if (kept === 1) fz /= 2; kept = 1; }
    else { z = m; fz = f; if (kept === -1) fa /= 2; kept = -1; }
  }
  return (a + z) / 2;
}

/** The wrap over the joint's whole travel, remembered. `layout` is a list of rounded numbers and all this reads. */
const fitted = remembered(fitRange);

/**
 * `{ turns, length, minBend, spacing }`: the turns at joint angle 0, the one length for the
 * range, and the tightest bend and closest turns in it; or `{ least }`, the fewest whole turns
 * that would do (null when none would). `apart` is the fraction of a turn between the clips at
 * angle 0, `asked` 0 for automatic, `d` the cable's diameter.
 */
function fitRange([inner, outer, apart, sign, lo, hi, asked, d]) {
  // The spiral has to end on its clips, so its turns are a whole number and `apart`: the
  // nearest such count to the one asked for. Clips opposite each other are a tie, which goes up.
  const nearest = (n) => apart + Math.floor(n - apart + 0.5 + TIE);
  const at = (turns, q) => turns + (sign * q) / 360;
  /** The wrap with `turns` at angle 0, before anything is read over its range; null when it cannot take the range up. */
  const wrapOf = (turns) => {
    const [few, many] = [at(turns, lo), at(turns, hi)].sort((a, b) => a - b);
    // twice as many as may be asked for, so only a range far from angle 0 is refused by it
    if (!(few > 0) || !(many <= 2 * MOST_TURNS)) return null;
    const least = lengthOf(inner, outer, many, 0), most = lengthOf(inner, outer, few, 1);
    return least <= most ? { turns, length: (least + most) / 2, many } : null;
  };
  const read = ({ turns, length }) => {
    let minBend = Infinity, spacing = null;
    for (let i = 0; i <= SCAN; i++) {
      const s = spiral(inner, outer, at(turns, lo + ((hi - lo) * i) / SCAN), length);
      if (!s) continue;
      minBend = Math.min(minBend, s.minBend);
      if (s.spacing != null) spacing = Math.min(spacing ?? Infinity, s.spacing);
    }
    return { turns, length, minBend, spacing };
  };
  const given = asked ? wrapOf(nearest(asked)) : null;
  if (given) return read(given);

  const clear = (spacing) => spacing == null || spacing >= d * (1 - REL_TOL);
  let first = null;
  for (let n = 1; n <= MOST_TURNS; n++) {
    const w = wrapOf(nearest(n));
    if (!w) continue;
    if (asked) return { least: n };
    first ??= w;
    // that many neighbours share the gap, so from here on some two of them are too close
    if (!clear((outer - inner) / Math.max(1, Math.floor(w.many)))) break;
    // the turns come closest at an end of the range as a rule: ask there before reading it all
    if (![lo, hi].every((q) => clear(spiral(inner, outer, at(w.turns, q), w.length)?.spacing))) continue;
    const all = read(w);
    if (clear(all.spacing)) return all;
  }
  return first ? read(first) : { least: null };
}
