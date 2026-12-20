// Goo helpers: plain functions that return plain-data k.implicit nodes, so a part mixes
// them with hand-written ones. Pure and deterministic (randomness only through
// gooRandom's seed), and light: nothing here imports the implicit engine, which is why
// onSurface takes its distance function from the caller (implicitDistance, in
// partforge/geometry). Emitted coordinates are rounded to 1e-3 mm and radii to 1e-2 mm,
// so a spec built from them hashes the same on every run.

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const fail = (helper, msg) => { throw new Error(`${helper}: ${msg}`); };
const vec3 = (helper, name, v) => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isNum)) fail(helper, `${name} must be three finite numbers`);
  return v;
};
const pos = (helper, name, v) => { if (!isNum(v) || v <= 0) fail(helper, `${name} must be a number > 0`); return v; };
const nonneg = (helper, name, v) => { if (!isNum(v) || v < 0) fail(helper, `${name} must be a number ≥ 0`); return v; };
const isNode = (n) => n !== null && typeof n === "object" && !Array.isArray(n);

// `+ 0` turns -0 into 0, so a coordinate that rounds to zero prints and hashes as 0.
const mm = (v) => Math.round(v * 1000) / 1000 + 0;
const rad = (v) => Math.max(0.01, Math.round(v * 100) / 100);
const pt = (p) => [mm(p[0]), mm(p[1]), mm(p[2])];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (v) => Math.hypot(v[0], v[1], v[2]);

/** A seeded generator of numbers in [0, 1): xorshift32 on `Math.round(seed) >>> 0 || 1`. */
export function gooRandom(seed) {
  if (!isNum(seed)) fail("gooRandom", "seed must be a finite number");
  let x = (Math.round(seed) >>> 0) || 1;
  return () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

/**
 * A `tube` of `steps + 1` points on a quadratic curve from `a` to `b`, whose control
 * point is the chord's midpoint moved down by `sag · |b − a|`. Its radius flares to
 * `ends` (one number, or `[atA, atB]`) and necks to `waist`:
 * `waist + (ra − waist)(1 − t)⁴ + (rb − waist) t⁴`.
 */
export function gooStrand(a, b, { ends = 3.8, waist = 1.6, sag = 0.08, steps = 6 } = {}) {
  const H = "gooStrand";
  vec3(H, "a", a); vec3(H, "b", b);
  const pair = Array.isArray(ends) ? ends : [ends, ends];
  if (pair.length !== 2 || !pair.every((r) => isNum(r) && r > 0)) fail(H, "ends must be a number > 0 or [atA, atB]");
  pos(H, "waist", waist);
  if (!isNum(sag)) fail(H, "sag must be a finite number");
  if (!Number.isInteger(steps) || steps < 1 || steps > 64) fail(H, "steps must be a whole number from 1 to 64");
  // Judged on the rounded ends, the ones the tube starts and stops at.
  if (len(sub(pt(b), pt(a))) === 0) fail(H, "a and b are the same point");
  const span = len(sub(b, a));
  const [ra, rb] = pair;
  const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - sag * span];
  const points = [], r = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    points.push(pt([0, 1, 2].map((d) => u * u * a[d] + 2 * t * u * c[d] + t * t * b[d])));
    r.push(rad(waist + (ra - waist) * u ** 4 + (rb - waist) * t ** 4));
  }
  return { kind: "tube", points, r };
}

/**
 * A `triangle` sheet `a b c` of half thickness `r`. With `0 < hole ≤ 1`, an oval hole
 * through it: a `subtract` (`k: 1.5`) of a capsule on the incentre, in the plane, along
 * incentre → `c`, of radius `hole · 0.55 · inradius` and half-length 0.7 of that radius.
 * It reaches at most 0.935 · hole · inradius from the incentre, which is one inradius
 * from every edge, so the hole never breaks an edge, for any triangle.
 */
export function gooSheet(a, b, c, { r = 1.2, hole = 0 } = {}) {
  const H = "gooSheet";
  vec3(H, "a", a); vec3(H, "b", b); vec3(H, "c", c);
  pos(H, "r", r);
  if (!isNum(hole) || hole < 0 || hole > 1) fail(H, "hole must be a number from 0 to 1");
  // Everything below works on the rounded corners, the ones the sheet is emitted with.
  a = pt(a); b = pt(b); c = pt(c);
  const ab = sub(b, a), ac = sub(c, a), bc = sub(c, b);
  const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const la = len(bc), lb = len(ac), lc = len(ab);
  // The grammar's zero-area test, copied: |ab × ac|² ≤ 1e-18 · (longest side)⁴. Scale-free,
  // so a big sheet and a small one judge alike, and the grammar never refuses a sheet.
  const sq = (v) => v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const L2 = Math.max(sq(ab), sq(ac), sq(bc));
  if (sq(cross) <= 1e-18 * L2 * L2) fail(H, "the three points are in a line");
  const sheet = { kind: "triangle", a, b, c, r: rad(r) };
  if (hole === 0) return sheet;
  const inradius = len(cross) / (la + lb + lc);   // area / half perimeter
  const hr = hole * 0.55 * inradius;
  if (hr <= r) fail(H, "the hole is smaller than the sheet is thick");
  // The incentre: the corners weighted by the lengths of the sides opposite them.
  const g = [0, 1, 2].map((d) => (la * a[d] + lb * b[d] + lc * c[d]) / (la + lb + lc));
  const toC = sub(c, g), dist = len(toC), half = 0.7 * hr;
  const dir = toC.map((v) => v / dist);
  return {
    kind: "subtract", k: 1.5,
    children: [sheet, {
      kind: "capsule",
      a: pt(g.map((v, d) => v - dir[d] * half)),
      b: pt(g.map((v, d) => v + dir[d] * half)),
      r: rad(hr),
    }],
  };
}

/**
 * A drip hanging from `at`: a tapered `capsule` from 2 mm above `at` down `length`
 * (radius `r` at the top, `tip` at the foot) and a `sphere` of radius `bulb` at its foot.
 * The foot stops at z = max(`bulb`, `tip`), so neither the bulb nor the taper goes below z = 0.
 */
export function gooDrip(at, { length = 20, r = 3.4, tip = 1.5, bulb = 3 } = {}) {
  const H = "gooDrip";
  vec3(H, "at", at);
  pos(H, "length", length); pos(H, "r", r); pos(H, "tip", tip); pos(H, "bulb", bulb);
  const top = at[2] + 2, floor = Math.max(bulb, tip);
  if (top <= floor) fail(H, "no room to hang below at");
  const foot = pt([at[0], at[1], Math.max(top - length, floor)]);
  return [
    { kind: "capsule", a: pt([at[0], at[1], top]), b: foot, r: [rad(r), rad(tip)] },
    { kind: "sphere", r: rad(bulb), at: [...foot] },
  ];
}

/**
 * The composition: the `melt` nodes in one damped union of width `k`, and the `crisp`
 * nodes (sheets, balls) joined to it with the narrow width `fillet`, not damped. With no
 * `crisp`, the damped union alone.
 */
export function goo({ melt, crisp = [], k = 6, fillet = 2 } = {}) {
  const H = "goo";
  if (!Array.isArray(melt) || !melt.every(isNode)) fail(H, "melt must be an array of nodes");
  if (melt.length === 0) fail(H, "melt needs at least one node");
  if (!Array.isArray(crisp) || !crisp.every(isNode)) fail(H, "crisp must be an array of nodes");
  nonneg(H, "k", k); nonneg(H, "fillet", fillet);
  const inner = { kind: "union", k, damped: true, children: [...melt] };
  return crisp.length ? { kind: "union", k: fillet, children: [inner, ...crisp] } : inner;
}

/**
 * `point` moved onto the surface `offset` mm outside the one `distance` describes
 * (`distance(x, y, z) => mm`, e.g. from implicitDistance), and the unit normal there:
 * five Newton steps along the central-difference gradient (step 0.4 mm).
 */
export function onSurface(distance, point, offset = 0) {
  const H = "onSurface";
  if (typeof distance !== "function") fail(H, "distance must be a function (x, y, z) => mm");
  vec3(H, "point", point);
  if (!isNum(offset)) fail(H, "offset must be a finite number");
  const h = 0.4;
  const at = (p) => {
    const v = distance(p[0], p[1], p[2]);
    if (!isNum(v)) fail(H, "the distance is not a finite number at point");
    return v;
  };
  const grad = (p) => {
    const g = [0, 1, 2].map((d) => {
      const lo = [...p], hi = [...p];
      lo[d] -= h; hi[d] += h;
      return (at(hi) - at(lo)) / (2 * h);
    });
    const n2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
    if (!(n2 > 0)) fail(H, "the distance has no slope at point");
    return { g, n2 };
  };
  let p = [...point];
  for (let i = 0; i < 5; i++) {
    const f = at(p) - offset, { g, n2 } = grad(p);
    p = [0, 1, 2].map((d) => p[d] - (f * g[d]) / n2);
  }
  const { g, n2 } = grad(p), n = Math.sqrt(n2);
  return { point: p, normal: [g[0] / n, g[1] / n, g[2] / n] };
}
