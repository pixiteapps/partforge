// The path of k.loftSmooth({ path }): a smooth curve through the author's points, measured
// by distance, with a frame at every distance along it. loft-smooth.js builds the loft as if
// the path were straight, its z the distance along the path, and stands each finished ring
// in frameAt(z). Pure JS, shared by both backends.
import { sweepSeedFrame } from "./sweep.js";

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

const FINE = 48; // table entries per span, before any that a tight bend adds
const FINE_TURN = Math.PI / 90; // a table step turns no more than 2°

/** A section's [x, y] stood in a frame. */
export const lift = ({ o, x, y }, [px, py]) => mix(mix(o, x, px), y, py);

/**
 * @returns {{ length: number, frameAt: (s: number) => { o, x, y, n }, turn: (s0, s1) => number }}
 *   x and y are where a section's own axes point, n the way the path runs; `turn` is how
 *   far the path turns between two distances, in radians.
 */
export function resolvePath(path) {
  if (!Array.isArray(path) || path.length < 2)
    throw new Error("loftSmooth: path must be at least 2 points [x,y,z]");
  const P = path, n = P.length;
  const dir = [], len = [];
  P.forEach((p, i) => {
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite))
      throw new Error(`loftSmooth: path point ${i} must be a finite [x,y,z]`);
    if (!i) return;
    const d = sub(p, P[i - 1]), l = Math.hypot(...d);
    if (l < 1e-6) throw new Error(`loftSmooth: path point ${i} repeats the point before it`);
    dir.push(unit(d));
    len.push(l);
  });
  if (Math.hypot(...sub(P[n - 1], P[0])) < 1e-6)
    throw new Error("loftSmooth: path ends where it starts; a loop is not supported, so build it as two lofts and union them");
  for (let i = 1; i < n - 1; i++)
    if (dot(dir[i - 1], dir[i]) < -0.999) throw new Error(`loftSmooth: path doubles back at point ${i}`);

  // The direction at each point lies between its two chords, nearer the one whose far side
  // turns less: a straight run stays straight into a bend, and points on an arc, evenly
  // spaced or not, get the arc's own tangent. The ends mirror their neighbour, as an arc does.
  const bend = (i) => angle(dir[i - 1], dir[i]) / ((len[i - 1] + len[i]) / 2);
  const T = P.map((_, i) => {
    if (i === 0 || i === n - 1) return null;
    const before = bend(Math.max(1, i - 1)) + 1e-6, after = bend(Math.min(n - 2, i + 1)) + 1e-6;
    return unit(mix(dir[i - 1].map((v) => v * after * len[i]), dir[i], before * len[i - 1]));
  });

  // One cubic per span; a handle this long makes a circular arc of matching end tangents.
  // It never outruns REACH x the span on the point's other side: a long run beside a short
  // step would otherwise swing out as the huge arc through both.
  const REACH = 1.5;
  const arcHandle = (t, i) => len[i] / Math.max(0.5, 1 + dot(t, dir[i])) * (2 / 3);
  const handle = (p, i) => {
    const other = p === i ? len[i - 1] : len[i + 1];
    return Math.min(arcHandle(T[p], i), other ? REACH * other : Infinity);
  };
  // An end mirrors its neighbour as far as the neighbour's handle was free to make the arc.
  const endTangent = (p, i) => {
    const t = T[p], d = dir[i];
    if (!t) return d;
    const free = handle(p, i) / arcHandle(t, i), mirror = mix(t.map((v) => -v), d, 2 * dot(t, d));
    return unit(mix(d, sub(mirror, d), free));
  };
  T[0] = endTangent(1, 0);
  T[n - 1] = endTangent(n - 2, n - 2);
  const spans = dir.map((_, i) => [P[i], mix(P[i], T[i], handle(i, i)),
    mix(P[i + 1], T[i + 1], -handle(i + 1, i)), P[i + 1]]);
  const at = ([a, b, c, d], u) => {
    const v = 1 - u, w = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
    return a.map((_, k) => a[k] * w[0] + b[k] * w[1] + c[k] * w[2] + d[k] * w[3]);
  };
  const tangent = ([a, b, c, d], u) => {
    const v = 1 - u;
    return unit(a.map((_, k) => v * v * (b[k] - a[k]) + 2 * v * u * (c[k] - b[k]) + u * u * (d[k] - c[k])));
  };

  // Carry the frame from one place to the next without rolling (double reflection).
  const carry = (from, o, t) => {
    const v = sub(o, from.o), c = dot(v, v);
    if (c < 1e-18) return from.x;
    const x1 = mix(from.x, v, (-2 / c) * dot(v, from.x)), t1 = mix(from.n, v, (-2 / c) * dot(v, from.n));
    const w = sub(t, t1), cw = dot(w, w);
    const x = cw < 1e-24 ? x1 : mix(x1, w, (-2 / cw) * dot(w, x1));
    return unit(mix(x, t, -dot(x, t))); // rounding never tilts it off the plane
  };
  const stand = (from, o, t) => { const x = carry(from, o, t); return { o, x, y: cross(t, x), n: t }; };

  // k.sweep's starting frame, so one rule says which way up a section lands.
  const table = [{ o: P[0], x: sweepSeedFrame([[0, 0, 0], T[0]]).N, n: T[0], s: 0, turned: 0, i: 0, u: 0 }];
  spans.forEach((span, i) => {
    const step = (u0, u, depth) => {
      const last = table[table.length - 1], o = at(span, u), t = tangent(span, u);
      if (depth < 10 && angle(last.n, t) > FINE_TURN) {
        step(u0, (u0 + u) / 2, depth + 1);
        step((u0 + u) / 2, u, depth + 1);
        return;
      }
      table.push({ ...stand(last, o, t), s: last.s + Math.hypot(...sub(o, last.o)), turned: last.turned + angle(last.n, t), i, u });
    };
    for (let f = 1; f <= FINE; f++) step((f - 1) / FINE, f / FINE, 0);
  });
  const length = table[table.length - 1].s;
  const find = (s) => {
    let lo = 0, hi = table.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (table[mid].s <= s) lo = mid; else hi = mid; }
    return [table[lo], table[hi], Math.max(0, Math.min(1, (s - table[lo].s) / (table[hi].s - table[lo].s)))];
  };
  const turnedAt = (s) => { const [a, b, w] = find(s); return a.turned + (b.turned - a.turned) * w; };
  return {
    length,
    frameAt(s) {
      const [a, b, w] = find(s);
      const u0 = a.i === b.i ? a.u : 0, u = u0 + (b.u - u0) * w;
      return stand(a, at(spans[b.i], u), tangent(spans[b.i], u));
    },
    turn: (s0, s1) => turnedAt(s1) - turnedAt(s0),
  };
}

/** Sections placed along the path: `at` (0 to 1) becomes the z of the straightened loft. */
export function placeSections(sections, length) {
  if (!Array.isArray(sections)) return sections; // resolveSections words that refusal
  const given = sections.filter((s) => s?.at != null).length;
  let before = -Infinity;
  return sections.map((s, i) => {
    if (!s || typeof s !== "object") return s;
    if (s.z != null)
      throw new Error(`loftSmooth: section ${i} has z, but with a path a section sits at a share of the path's length: give it at, 0 (start) to 1 (end)`);
    if (given && s.at == null) throw new Error("loftSmooth: give every section an at, or none (they then spread evenly along the path)");
    const at = given ? s.at : i / (sections.length - 1);
    if (!(at >= 0 && at <= 1)) throw new Error(`loftSmooth: section ${i} needs an at from 0 (path start) to 1 (path end), not ${at}`);
    if (!(at > before)) throw new Error(`loftSmooth: section ${i} needs an at above section ${i - 1}'s ${before}`);
    before = at;
    return { ...s, z: at * length };
  });
}

/** The furthest a ring's outline reaches along a direction, from an origin: its curves, not
 *  just the points between them. */
function reachAlong(ring, o, n) {
  const f = (p) => dot(sub(lift(ring.frame, p), o), n);
  let a = f(ring.polygon.start), most = a;
  for (const { c1, c2, to } of ring.polygon.segments) {
    const b = f(c1), c = f(c2), d = f(to);
    most = Math.max(most, d);
    if (b > most || c > most) { // a cubic stays inside its control points
      const A = d - 3 * c + 3 * b - a, B = 2 * (c - 2 * b + a), C = b - a; // derivative / 3
      const root = Math.sqrt(Math.max(0, B * B - 4 * A * C));
      for (const u of Math.abs(A) < 1e-12 ? [-C / B] : [(-B + root) / (2 * A), (-B - root) / (2 * A)]) {
        if (!(u > 0 && u < 1)) continue;
        const v = 1 - u;
        most = Math.max(most, v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d);
      }
    }
    a = d;
  }
  return most;
}

/** Refuse a loft whose neighbouring rings cross, which is a bend tighter than the section
 *  reaches on its inside. Each ring must stand wholly in front of the one before it. */
export function refuseFolds(rings, turn) {
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1], b = rings[i];
    if (reachAlong(b, a.frame.o, a.frame.n.map((v) => -v)) < 0 && reachAlong(a, b.frame.o, b.frame.n) < 0) continue;
    const radius = (b.z - a.z) / turn(a.z, b.z);
    const inward = unit(sub(b.frame.n, a.frame.n));
    const reach = Math.max(...[a, b].map((r) => reachAlong(r, r.frame.o, inward)));
    throw new Error(`loftSmooth: the path bends too tightly for the section near [${a.frame.o.map((v) => v.toFixed(1)).join(", ")}]: `
      + `its radius there is ${radius.toFixed(1)} mm and the section reaches ${reach.toFixed(1)} mm toward the inside; widen the bend or shrink the section`);
  }
}
