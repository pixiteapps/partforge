// Steering for k.loftSmooth: how the surface leaves an end (startTangent/endTangent)
// and the curves it must run along (guides). Pure JS, shared by both backends; the
// densifier (loft-smooth.js) calls it, and an unsteered loft never reaches this file.
const sub = (a, b) => a.map((v, i) => v - b[i]);

/** Validate one end tangent: "wall", or a [dx, dy, dz] direction pointing the way the
 *  loft runs. Returns null | "wall" | unit vector. */
export function resolveEndTangent(name, value, rise) {
  if (value == null) return null;
  if (value === "wall") return "wall";
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
    throw new Error(`loftSmooth: ${name} must be "wall" or a direction [dx, dy, dz]`);
  if (!(value[2] * rise > 0))
    throw new Error(`loftSmooth: ${name} must point from the first section toward the last (its z must be ${rise > 0 ? "positive" : "negative"}); for a surface that spreads flat into a wall use "wall"`);
  const l = Math.hypot(...value);
  return value.map((v) => v / l);
}

// A wall end's in-plane speed, as a multiple of the chord to the next section. 1.5 is
// close to a quarter ellipse, and under the 3 where a cubic starts to overshoot.
const WALL_SPEED = 1.5;

/**
 * Cubic Hermite across the stations. Interior knots use the Catmull-Rom tangent, as the
 * unsteered loft does, except the knot beside a wall end: there the tangent comes from
 * the far side only, so the flare has finished by that section and does not pinch past it.
 * @returns {(j: number, seg: number, t: number) => [x, y, z]}
 */
export function steeredSpans({ rings, zs, knots, start, end }) {
  const n = zs.length;
  const mean = (r) => r.reduce((a, [x, y]) => [a[0] + x / r.length, a[1] + y / r.length], [0, 0]);
  const centres = rings.map(mean);
  const P = (j, i) => [rings[i][j][0], rings[i][j][1], zs[i]];
  const chord = (j, i) => sub(P(j, i + 1), P(j, i)).map((v) => v / (knots[i + 1] - knots[i]));
  // the spine's own chord: carries the section along without changing its shape
  const drift = (i) => [centres[i + 1][0] - centres[i][0], centres[i + 1][1] - centres[i][1], zs[i + 1] - zs[i]]
    .map((v) => v / (knots[i + 1] - knots[i]));
  const wall = (j, i) => { const c = chord(j, i); return [c[0] * WALL_SPEED, c[1] * WALL_SPEED, 0]; };
  const tangentOf = (j, i) => {
    if (i === 0) {
      if (start) return start === "wall" ? wall(j, 0) : start;
      return n === 2 && end === "wall" ? drift(0) : chord(j, 0);
    }
    if (i === n - 1) {
      if (end) return end === "wall" ? wall(j, n - 2) : end;
      return n === 2 && start === "wall" ? drift(0) : chord(j, n - 2);
    }
    const besideStart = i === 1 && start === "wall", besideEnd = i === n - 2 && end === "wall";
    if (besideStart && besideEnd) return drift(0).map((v, a) => (v + drift(1)[a]) / 2);
    if (besideStart) return chord(j, 1);
    if (besideEnd) return chord(j, i - 1);
    const a = chord(j, i - 1), b = chord(j, i);
    const ha = knots[i] - knots[i - 1], hb = knots[i + 1] - knots[i];
    return a.map((v, k) => (v * hb + b[k] * ha) / (ha + hb)); // non-uniform CR tangent
  };
  // A tangent whose z outruns 3x either neighbouring chord makes the height double back.
  const N = rings[0].length;
  const tangents = Array.from({ length: n }, (_, i) => {
    const row = Array.from({ length: N }, (_, j) => tangentOf(j, i));
    const mz = row[0][2]; // shared by every vertex, so output rings stay planar
    let f = 1;
    for (const c of [i > 0 ? drift(i - 1)[2] : null, i < n - 1 ? drift(i)[2] : null])
      if (c !== null && mz * c > 0) f = Math.min(f, (3 * c) / mz);
    return f < 1 ? row.map((m) => m.map((v) => v * f)) : row;
  });
  return (j, seg, t) => {
    const h = knots[seg + 1] - knots[seg], u = (t - knots[seg]) / h, u2 = u * u, u3 = u2 * u;
    const a = P(j, seg), b = P(j, seg + 1), ma = tangents[seg][j], mb = tangents[seg + 1][j];
    return a.map((v, k) => v * (2 * u3 - 3 * u2 + 1) + b[k] * (3 * u2 - 2 * u3)
      + h * (ma[k] * (u3 - 2 * u2 + u) + mb[k] * (u3 - u2)));
  };
}

/**
 * `count` interior parameters of t0…t1, spaced by how much the surface turns (the most
 * turning of `columns`, each a t => [x, y, z] running along the loft) plus a little for length. A wall end turns fastest right at
 * the wall, where evenly spaced stations bend more than the 5° the viewer calls a crease.
 */
export function evenTurns(columns, t0, t1, count, FINE = 512) {
  const turn = new Array(FINE + 1).fill(0); // at each fine point, between its two chords
  for (const at of columns) {
    let prev = at(t0), dir = null;
    for (let f = 1; f <= FINE; f++) {
      const p = at(t0 + ((t1 - t0) * f) / FINE), d = sub(p, prev), l = Math.hypot(...d);
      if (l > 1e-12) {
        const u = d.map((v) => v / l);
        if (dir) turn[f - 1] = Math.max(turn[f - 1], Math.acos(Math.min(1, u[0] * dir[0] + u[1] * dir[1] + u[2] * dir[2])));
        dir = u;
      }
      prev = p;
    }
  }
  const cost = turn.map((v, f) => (f ? (v + turn[f - 1]) / 2 : 0)); // each chord gets half of both ends
  const total = cost.reduce((a, b) => a + b, 0), even = (0.3 * total + 1e-6) / FINE;
  for (let f = 1, sum = 0; f <= FINE; f++) cost[f] = sum += cost[f] + even;
  const out = [];
  for (let m = 1, f = 1; m <= count; m++) {
    const want = (cost[FINE] * m) / (count + 1);
    while (cost[f] < want) f++;
    out.push(t0 + ((t1 - t0) * (f - 1 + (want - cost[f - 1]) / (cost[f] - cost[f - 1]))) / FINE);
  }
  return out;
}

/** Does the wall end spread outward all the way round? False = some of the next
 *  section reaches past the wall section, and there the surface undercuts. */
export const wallEndCovers = (wallRing, nextRing) => nextRing.every(([x, y]) => {
  let inside = false;
  for (let i = 0, j = wallRing.length - 1; i < wallRing.length; j = i++) {
    const [ax, ay] = wallRing[i], [bx, by] = wallRing[j];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
});

// How closely a guide must meet each section's outline: 0.05 mm, or 0.2% of the section
// when that is larger, since a big outline's chords stand further off its true curve.
const touchOf = (ring) => {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  return Math.max(0.05, 0.002 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
};
const Z_SLACK = 0.05; // mm a guide may stop short of the end sections

/**
 * Validate guides. `move(ring, z)` puts one station's ring onto them; `curves` are the
 * guides as z => [x, y], and `heights` every z a guide point sits at, where the loft must
 * have a station or it would cut the corner.
 * A guide is [[x, y, z], …] through which a smooth curve (Catmull-Rom over z) is drawn.
 * At a station every guide asks its own point of the ring to move by some amount; the
 * whole ring takes the smallest affine move (shift + stretch) that satisfies them, so
 * straight sides stay straight and circles stretch to ellipses, and whatever an affine
 * move cannot satisfy is blended around the ring between neighbouring guides.
 */
export function resolveGuides(guides, { rings, zs }) {
  if (!Array.isArray(guides) || guides.length === 0)
    throw new Error("loftSmooth: guides must be a non-empty array of curves, each [[x,y,z],…]");
  const up = zs[zs.length - 1] > zs[0] ? 1 : -1;
  for (let i = 1; i < zs.length; i++)
    if (!((zs[i] - zs[i - 1]) * up > 0)) throw new Error("loftSmooth: guides need sections whose z runs one way");
  const curves = guides.map((g, gi) => {
    if (!Array.isArray(g) || g.length < 2 || g.some((p) => !Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)))
      throw new Error(`loftSmooth: guide ${gi} must be at least 2 points [x,y,z]`);
    const pts = up > 0 ? g : g.map(([x, y, z]) => [x, y, -z]);
    for (let i = 1; i < pts.length; i++)
      if (!(pts[i][2] > pts[i - 1][2])) throw new Error(`loftSmooth: guide ${gi} must run the same way as the sections, its z changing at every point (point ${i})`);
    const lo = up * zs[0], hi = up * zs[zs.length - 1];
    if (pts[0][2] > lo + Z_SLACK || pts[pts.length - 1][2] < hi - Z_SLACK)
      throw new Error(`loftSmooth: guide ${gi} must span every section, z ${zs[0]} to ${zs[zs.length - 1]}`);
    return splineOverZ(pts, up);
  });
  // where each guide touches each section: a fraction of the ring's vertex count
  const touch = curves.map((c, gi) => rings.map((ring, i) => {
    const p = c(zs[i]), hit = nearestOnRing(ring, p);
    if (hit.d > touchOf(ring))
      throw new Error(`loftSmooth: guide ${gi} must touch every section, but passes ${hit.d.toFixed(2)} mm from section ${i} (guide at [${p.map((v) => v.toFixed(2))}], nearest outline point [${hit.q.map((v) => v.toFixed(2))}] at z ${zs[i]})`);
    return { at: hit.at, miss: sub(p, hit.q) };
  }));
  const N = rings[0].length;
  for (const row of touch) for (let i = 1; i < row.length; i++) // unwrap across the seam
    row[i].at += N * Math.round((row[i - 1].at - row[i].at) / N);
  const move = (ring, z) => {
    let s = 0;
    while (s < zs.length - 2 && (z - zs[s + 1]) * up > 0) s++;
    const w = Math.min(1, Math.max(0, (z - zs[s]) / (zs[s + 1] - zs[s])));
    const asks = curves.map((c, gi) => {
      const a = touch[gi][s], b = touch[gi][s + 1];
      const at = a.at + (b.at - a.at) * w, from = pointOnRing(ring, at), to = c(z);
      return { at: ((at % N) + N) % N, from,
        move: [0, 1].map((k) => to[k] - from[k] - (a.miss[k] + (b.miss[k] - a.miss[k]) * w)) };
    }).sort((p, q) => p.at - q.at);
    for (let i = 0; i < asks.length; i++) {
      const gap = i ? asks[i].at - asks[i - 1].at : asks[0].at + N - asks[asks.length - 1].at;
      if (asks.length > 1 && gap < 1e-3) throw new Error(`loftSmooth: two guides meet at z ${z.toFixed(2)}; each needs its own place on the outline`);
    }
    return moveRing(ring, asks);
  };
  return { move, curves, heights: guides.flatMap((g) => g.map((p) => p[2])) };
}

// Catmull-Rom of x and y over z (non-uniform knots at the points' own heights). Each
// slope is held to 3x the gentler of its two chords, and is flat where they disagree in
// sign, so the curve never leaves the range of the two points it runs between: a guide
// drawn out to x = 18 gives a part that reaches 18, however its points are spaced.
function splineOverZ(pts, up) {
  const n = pts.length;
  const slope = (i) => sub(pts[i + 1], pts[i]).slice(0, 2).map((v) => v / (pts[i + 1][2] - pts[i][2]));
  const m = pts.map((_, i) => {
    if (i === 0) return slope(0);
    if (i === n - 1) return slope(n - 2);
    const a = slope(i - 1), b = slope(i), ha = pts[i][2] - pts[i - 1][2], hb = pts[i + 1][2] - pts[i][2];
    return a.map((v, k) => {
      const most = v * b[k] > 0 ? 3 * Math.min(Math.abs(v), Math.abs(b[k])) : 0;
      return Math.min(most, Math.max(-most, (v * hb + b[k] * ha) / (ha + hb)));
    });
  });
  if (n > 2) { // ends with zero curvature, the natural spline condition
    m[0] = slope(0).map((v, k) => (3 * v - m[1][k]) / 2);
    m[n - 1] = slope(n - 2).map((v, k) => (3 * v - m[n - 2][k]) / 2);
  }
  return (zWorld) => {
    const z = Math.min(pts[n - 1][2], Math.max(pts[0][2], zWorld * up));
    let i = 0;
    while (i < n - 2 && z > pts[i + 1][2]) i++;
    const h = pts[i + 1][2] - pts[i][2], u = (z - pts[i][2]) / h, u2 = u * u, u3 = u2 * u;
    return [0, 1].map((k) => pts[i][k] * (2 * u3 - 3 * u2 + 1) + pts[i + 1][k] * (3 * u2 - 2 * u3)
      + h * (m[i][k] * (u3 - 2 * u2 + u) + m[i + 1][k] * (u3 - u2)));
  };
}

function nearestOnRing(ring, p) {
  let best = { d: Infinity };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
    const u = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2)) : 0;
    const q = [a[0] + ex * u, a[1] + ey * u], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) best = { d, q, at: i + u };
  }
  return best;
}

function pointOnRing(ring, at) {
  const N = ring.length, x = ((at % N) + N) % N, i = Math.floor(x) % N, u = x - Math.floor(x);
  const a = ring[i], b = ring[(i + 1) % N];
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}

function moveRing(ring, asks) {
  if (asks.every(({ move }) => Math.hypot(...move) < 1e-12)) return ring;
  const N = ring.length;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2 || 1, ry = (y1 - y0) / 2 || 1;
  const basis = ([x, y]) => [1, (x - cx) / rx, (y - cy) / ry];
  // smallest affine coefficients C with rows·C ≈ moves: C = Aᵀ(AAᵀ + λI)⁻¹ D
  const A = asks.map((a) => basis(a.from));
  const G = A.map((r, i) => A.map((q, j) => r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + (i === j ? 1e-3 : 0)));
  const Y = solve(G, asks.map((a) => [...a.move]));
  const C = [0, 1, 2].map((c) => [0, 1].map((k) => A.reduce((t, r, i) => t + r[c] * Y[i][k], 0)));
  const affine = (p) => { const b = basis(p); return [0, 1].map((k) => b[0] * C[0][k] + b[1] * C[1][k] + b[2] * C[2][k]); };
  const rest = asks.map((a) => { const m = affine(a.from); return [a.move[0] - m[0], a.move[1] - m[1]]; });
  return ring.map((p, j) => {
    const m = affine(p);
    let i = asks.length - 1;
    while (i >= 0 && asks[i].at > j) i--;
    const a = (i + asks.length) % asks.length, b = (a + 1) % asks.length;
    const span = ((asks[b].at - asks[a].at + N) % N) || N, u = ((j - asks[a].at + N) % N) / span;
    const w = u * u * (3 - 2 * u);
    return [0, 1].map((k) => p[k] + m[k] + rest[a][k] * (1 - w) + rest[b][k] * w);
  });
}

function solve(M, B) { // Gaussian elimination, partial pivoting; M is small and SPD
  const n = M.length, a = M.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = a[r][c] / a[c][c];
      for (let k = c; k < a[r].length; k++) a[r][k] -= f * a[c][k];
    }
  }
  return a.map((r, i) => r.slice(n).map((v) => v / r[i]));
}
