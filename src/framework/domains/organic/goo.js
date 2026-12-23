// Goo helpers: plain functions that return plain-data k.implicit nodes, so a part mixes
// them with hand-written ones. Pure and deterministic (randomness only through
// gooRandom's seed), and light: nothing here imports the implicit engine, which is why
// onSurface takes its distance function from the caller (implicitDistance, in
// partforge/geometry). Emitted coordinates are rounded to 1e-3 mm and radii to 1e-2 mm,
// so a spec built from them hashes the same on every run; onSurface, which returns a
// point and a normal rather than a node, does not round.
//
// Every input number but a seed is held to one range, so no finite input can make an
// infinite or NaN node: a coordinate, or any other signed number, within ±SIZE_MAX; a
// length, radius or other positive size from SIZE_MIN to SIZE_MAX. The ratio of any two
// sizes is then at most 1e12, which every formula here (cosh, acosh, the cubic) keeps
// finite. A part is millimetres across, so neither bound is near a real part.
const SIZE_MAX = 1e6, SIZE_MIN = 1e-6;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
// A coordinate or any signed input number: finite and within ±SIZE_MAX.
const isMm = (v) => isNum(v) && Math.abs(v) <= SIZE_MAX;
// A positive size: SIZE_MIN to SIZE_MAX.
const isSize = (v) => isNum(v) && v >= SIZE_MIN && v <= SIZE_MAX;
const RANGE = "within ±1e6";
const SIZE_RANGE = "from 1e-6 to 1e6";
const fail = (helper, msg) => { throw new Error(`${helper}: ${msg}`); };
const isPoint = (p) => Array.isArray(p) && p.length === 3 && p.every(isMm);
const vec3 = (helper, name, v) => {
  if (!isPoint(v)) fail(helper, `${name} must be three finite numbers, each ${RANGE}`);
  return v;
};
const pos = (helper, name, v) => { if (!isSize(v)) fail(helper, `${name} must be a number > 0 (${SIZE_RANGE})`); return v; };
const nonneg = (helper, name, v) => { if (!isNum(v) || v < 0 || v > SIZE_MAX) fail(helper, `${name} must be a number ≥ 0 (at most 1e6)`); return v; };
// A signed input number that is not a coordinate (sag, turn, twist, offset).
const signed = (helper, name, v) => { if (!isMm(v)) fail(helper, `${name} must be a finite number (${RANGE})`); return v; };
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

// The strand's radius law: a catenoid, the profile of a liquid film stretched between two
// rings. With t the fraction of the tube's length from its first point,
// r(t) = waist · cosh((t − t0) / λ), λ chosen on each side of the neck t0 so that r is
// the end's radius at t = 0 and t = 1. It is thinnest at t0 and widens smoothly to each
// end, with no flat middle. An end no wider than `waist` keeps that side at `waist`.
// The neck sits NECK of the way along from the higher end (goo drains downward), or half
// way when the ends are within LEVEL_MM of the same height. A caller's `neck` replaces
// NECK; on a level strand a passed `neck` is measured from the first point.
const NECK = 0.38, LEVEL_MM = 0.5;
const NECK_MIN = 0.1, NECK_MAX = 0.9;
// `neck` is optional: undefined keeps the default rule; anything else must be in range.
const neckOf = (helper, v) => {
  if (v === undefined) return undefined;
  if (!isNum(v) || v < NECK_MIN || v > NECK_MAX) fail(helper, `neck must be a number from ${NECK_MIN} to ${NECK_MAX}`);
  return v;
};
// A strand shorter than FULL_LENGTH has its end radii scaled by length / FULL_LENGTH (never
// under `waist`), so a short strand does not turn into a cone.
const FULL_LENGTH = 70;

// The radii for a tube through `points` that flares to [ra, rb] at its ends and necks to
// `waist`, by the law above, along the tube's length. `neck` (optional) moves the neck.
function strandRadii(points, [ra, rb], waist, neck) {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + len(sub(points[i], points[i - 1])));
  const L = at.at(-1), scale = Math.min(1, L / FULL_LENGTH);
  const ea = Math.max(waist, ra * scale), eb = Math.max(waist, rb * scale);
  const dz = points[0][2] - points.at(-1)[2];
  const level = Math.abs(dz) <= LEVEL_MM, n = neck ?? NECK;
  const t0 = level ? (neck === undefined ? 0.5 : neck) : dz > 0 ? n : 1 - n;
  return at.map((s) => {
    const t = L > 0 ? s / L : 0;
    const [end, half] = t < t0 ? [ea, t0] : [eb, 1 - t0];
    if (end <= waist) return rad(waist);
    return rad(waist * Math.cosh((t - t0) / (half / Math.acosh(end / waist))));
  });
}

/**
 * A `tube` of `steps + 1` points on a quadratic curve from `a` to `b`, whose control
 * point is the chord's midpoint moved down by `sag · |b − a|`. Its radius flares to
 * `ends` (one number, or `[atA, atB]`) and necks to `waist` as a catenoid, the shape of a
 * liquid film: `r = waist · cosh((t − t0) / λ)` along the tube, λ set on each side so r
 * meets each end's radius. The neck t0 is `neck` (0.1 to 0.9, default 0.38) of the length
 * from the higher end. When the ends are level (within 0.5 mm) the neck is half way, or,
 * if `neck` is passed, `neck` of the length from `a`. On a strand shorter than 70 mm the
 * end radii are scaled by length / 70, never under `waist`; an end no wider than `waist`
 * keeps that side at `waist`.
 */
export function gooStrand(a, b, { ends = 8, waist = 3, sag = 0.08, steps = 24, neck } = {}) {
  const H = "gooStrand";
  vec3(H, "a", a); vec3(H, "b", b);
  const pair = Array.isArray(ends) ? ends : [ends, ends];
  if (pair.length !== 2 || !pair.every(isSize)) fail(H, `ends must be a number > 0 or [atA, atB] (each ${SIZE_RANGE})`);
  pos(H, "waist", waist);
  signed(H, "sag", sag);
  if (!Number.isInteger(steps) || steps < 1 || steps > 64) fail(H, "steps must be a whole number from 1 to 64");
  neckOf(H, neck);
  // Judged on the rounded ends, the ones the tube starts and stops at.
  if (len(sub(pt(b), pt(a))) === 0) fail(H, "a and b are the same point");
  const span = len(sub(b, a));
  const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - sag * span];
  return curveTube(a, b, c, pair, waist, steps, neck);
}

// A `tube` on the quadratic curve a → b with control point c, its radii by strandRadii.
function curveTube(a, b, c, ends, waist, steps, neck) {
  const points = curvePoints(a, b, c, steps);
  return { kind: "tube", points, r: strandRadii(points, ends, waist, neck) };
}

// `steps + 1` points on the quadratic curve a → b with control point c.
function curvePoints(a, b, c, steps) {
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    points.push(pt([0, 1, 2].map((d) => u * u * a[d] + 2 * t * u * c[d] + t * t * b[d])));
  }
  return points;
}

/**
 * A `triangle` sheet `a b c` of half thickness `r`. With `0 < hole ≤ 1`, an oval hole
 * through it: a damped `subtract` (`k: 1.5`) of a capsule on the incentre, in the plane, along
 * incentre → `c`, of radius `hole · 0.55 · inradius` and half-length 0.7 of that radius.
 * It reaches at most 0.935 · hole · inradius from the incentre, which is one inradius
 * from every edge, so the hole never breaks an edge, for any triangle. A hole whose radius,
 * rounded to 0.01 mm as emitted, is no wider than the rounded `r` is refused.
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
  // Judged on the radii as emitted (rounded to 0.01 mm), so the cutter is always wider.
  if (rad(hr) <= rad(r)) fail(H, "the hole is smaller than the sheet is thick");
  // The incentre: the corners weighted by the lengths of the sides opposite them.
  const g = [0, 1, 2].map((d) => (la * a[d] + lb * b[d] + lc * c[d]) / (la + lb + lc));
  const toC = sub(c, g), dist = len(toC), half = 0.7 * hr;
  const dir = toC.map((v) => v / dist);
  return {
    kind: "subtract", k: 1.5, damped: true,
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
 * The foot stops at z = the larger of `bulb` and `tip` as emitted (rounded to 0.01 mm), so
 * neither the bulb nor the taper goes below z = 0.
 */
export function gooDrip(at, { length = 20, r = 3.4, tip = 1.5, bulb = 3 } = {}) {
  const H = "gooDrip";
  vec3(H, "at", at);
  pos(H, "length", length); pos(H, "r", r); pos(H, "tip", tip); pos(H, "bulb", bulb);
  // The floor is the larger EMITTED radius (rounded to 0.01 mm), so the bulb, as emitted,
  // never reaches below z = 0.
  const top = at[2] + 2, floor = Math.max(rad(bulb), rad(tip));
  if (top <= floor) fail(H, "no room to hang below at");
  const foot = pt([at[0], at[1], Math.max(top - length, floor)]);
  return [
    { kind: "capsule", a: pt([at[0], at[1], top]), b: foot, r: [rad(r), rad(tip)] },
    { kind: "sphere", r: rad(bulb), at: [...foot] },
  ];
}

/**
 * The composition: the `melt` nodes in one damped union of width `k`, and the `crisp`
 * nodes (sheets, balls) joined to it in a second damped union of the narrow width `fillet`.
 * With no `crisp`, the damped union alone. Every blend the goo helpers write is damped
 * (the partition blend, smooth where three pieces meet; docs/domains/organic.md).
 */
export function goo({ melt, crisp = [], k = 6, fillet = 2 } = {}) {
  const H = "goo";
  if (!Array.isArray(melt) || !melt.every(isNode)) fail(H, "melt must be an array of nodes");
  if (melt.length === 0) fail(H, "melt needs at least one node");
  if (!Array.isArray(crisp) || !crisp.every(isNode)) fail(H, "crisp must be an array of nodes");
  nonneg(H, "k", k); nonneg(H, "fillet", fillet);
  const inner = { kind: "union", k, damped: true, children: [...melt] };
  return crisp.length ? { kind: "union", k: fillet, damped: true, children: [inner, ...crisp] } : inner;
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
  signed(H, "offset", offset);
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

// --- sections: a strand that is not round ---------------------------------------

// The section shapes, as lobes: `u` is a lobe's offset along the section's wide direction,
// `v` across it, both in units of the tube's radius at that point, and `s` the lobe's own
// radius as a fraction of it. `k` is the width of the plain union that joins the lobes, in
// mm for a tube whose smallest radius is 3 mm (see gooSection for how it scales).
const SECTIONS = {
  oval: { k: 2.5, lobes: [[-0.55, 0, 0.78], [0.55, 0, 0.78]] },
  ribbon: { k: 2, lobes: [[-1.05, 0, 0.6], [0, 0, 0.66], [1.05, 0, 0.6]] },
  ridged: { k: 1.2, lobes: [[-0.6, 0.12, 0.8], [0.62, -0.18, 0.58]] },
  lobed: { k: 1.5, lobes: [[-0.75, -0.2, 0.62], [0.1, 0.35, 0.7], [0.85, -0.25, 0.5]] },
};
// The tube radius the table's `k` is written for.
const SECTION_K_RADIUS = 3;
// With `endFlat` below 1, the lobes' offsets ease down to `endFlat` of their full size at
// each end, so a wide section does not stand out as "ears" where a strand ends in a ball.
// The ease is a smoothstep over the first and last END_EASE of the tube's length. 0.5 is
// the value checked by eye on single strands between balls.
const END_EASE = 0.3;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossOf = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
// `across` made perpendicular to the unit tangent `tan`. Where it is (nearly) parallel to
// the tangent, the world axis least aligned with the tangent (x, then y, then z on a tie)
// is used instead, so the result is always a unit vector.
const perpendicular = (across, tan) => {
  const off = sub(across, tan.map((x) => x * dot(across, tan)));
  if (len(off) > 1e-6 * len(across)) return unit(off);
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const axis = axes.reduce((best, a) => (Math.abs(dot(a, tan)) < Math.abs(dot(best, tan)) ? a : best));
  return unit(sub(axis, tan.map((x) => x * dot(axis, tan))));
};

/**
 * A strand that is not round: the `tube` (as gooStrand or gooWeb return it) redrawn as two
 * or three thinner tubes side by side along the same centre line and radius law, in one
 * plain blended union. `shape` picks the section: "oval", "ribbon" (three lobes in a row),
 * "ridged" (two unequal lobes, offset) or "lobed" (three, staggered). `flat` (0 to 1) is
 * how far the section moves from round: each lobe's offset is × `flat`, and its radius
 * factor `s` becomes `1 + (s − 1) · flat`. At `flat` 0 the input tube itself is returned.
 * The wide direction at each point is `across` (default: the chord first → last point
 * crossed with +z, a horizontal line across the strand; [1, 0, 0] if the chord is
 * vertical) made perpendicular to the tangent there, then turned about the tangent by
 * `turn + twist · (t − 0.5)` radians, t the point's index fraction. Where `across` is
 * parallel to the tangent, the world axis least aligned with the tangent stands in for it.
 * Since `across` is projected at each point, the wide direction can swing round where the
 * tube turns to run along `across`: pass an `across` the tube never runs along.
 * `endFlat` (0 to 1, default 1) eases the offsets near the ends: below 1, they are
 * `endFlat` of their size at each end, growing (a smoothstep) to all of it from 30% to 70%
 * of the length, so a wide section does not stick out as "ears" where a strand ends in a
 * ball (0.5 reads well there). At 1 the section keeps its full width to both ends.
 * `minR` (mm, default 0) is the smallest lobe radius: where a lobe at `flat` would be
 * thinner anywhere, `flat` is lowered for this tube until
 * none is, down to 0 (the round tube) when the tube itself is thinner than `minR`. It
 * holds on the emitted radii: one that rounds below `minR` is raised to the next 0.01 mm
 * step at or above it. The lobes join in a damped union, whose blend width is the shape's
 * width for a tube whose smallest radius is 3 mm, × the tube's smallest radius / 3,
 * × `flat`, so it never swallows a lobe. The tube must
 * carry only `kind`, `points`, `r` and optionally `smooth` (carried onto every lobe), in
 * part coordinates: one with `at`, `frame` or `label` is refused, since the lobes could
 * not keep them.
 */
export function gooSection(tube, { shape = "oval", flat = 1, turn = 0, twist = 0, across, minR = 0, endFlat = 1 } = {}) {
  const H = "gooSection";
  if (!isNode(tube) || tube.kind !== "tube") fail(H, "tube must be a tube node");
  // The lobes are new tubes on the same points: a placement or a name on the input would be
  // lost, so a tube carrying anything else (`at`, `frame`, `label`) is refused. `smooth` is
  // carried onto every lobe.
  const extra = Object.keys(tube).find((key) => !["kind", "points", "r", "smooth"].includes(key));
  if (extra !== undefined) fail(H, `tube has \`${extra}\`; gooSection takes a tube in part coordinates with only kind, points, r and smooth (no at, frame or label)`);
  if (tube.smooth !== undefined && typeof tube.smooth !== "boolean") fail(H, "tube.smooth must be true or false");
  const { points } = tube;
  if (!Array.isArray(points) || points.length < 2 || !points.every(isPoint)) {
    fail(H, `tube.points must be at least two [x, y, z] points, each coordinate ${RANGE}`);
  }
  const n = points.length;
  const radii = Array.isArray(tube.r) ? tube.r : [tube.r];
  if (!radii.every(isSize)) fail(H, `tube.r must be a number > 0 or one per point (each ${SIZE_RANGE})`);
  if (Array.isArray(tube.r) && tube.r.length !== n) fail(H, `tube.r needs one radius per point (${n})`);
  const R = Array.isArray(tube.r) ? tube.r : points.map(() => tube.r);
  const S = Object.hasOwn(SECTIONS, shape) ? SECTIONS[shape] : fail(H, `shape must be one of ${Object.keys(SECTIONS).join(", ")}`);
  unitRange(H, "flat", flat);
  signed(H, "turn", turn);
  signed(H, "twist", twist);
  if (across !== undefined) {
    vec3(H, "across", across);
    if (len(across) === 0) fail(H, "across must not be [0, 0, 0]");
  }
  nonneg(H, "minR", minR);
  unitRange(H, "endFlat", endFlat);
  // The thinnest point holds the smallest lobe: lower flat until that lobe is minR.
  const rmin = Math.min(...R), smin = Math.min(...S.lobes.map((l) => l[2]));
  const f = rmin <= minR ? 0 : Math.min(flat, (1 - minR / rmin) / (1 - smin));
  if (f === 0) return tube;
  // A lobe radius is rounded to 0.01 mm like every radius; one that rounds below minR is
  // raised to the next 0.01 mm step at or above it, so minR holds on the emitted radii.
  const floorR = Math.ceil(minR * 100 - 1e-9) / 100;
  const lobeR = (v) => { const r = rad(v); return r < minR ? floorR : r; };
  const chord = sub(points[n - 1], points[0]);
  let ref = across ?? [chord[1], -chord[0], 0];
  if (len(ref) <= 1e-9 * Math.max(1, len(chord))) ref = [1, 0, 0];
  // Length along the tube, for the end ease.
  const at = [0];
  for (let i = 1; i < n; i++) at.push(at[i - 1] + len(sub(points[i], points[i - 1])));
  const L = at[n - 1];
  const lobes = S.lobes.map(() => (tube.smooth === undefined ? { kind: "tube", points: [], r: [] } : { kind: "tube", points: [], r: [], smooth: tube.smooth }));
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), s = L > 0 ? at[i] / L : t;
    // A tangent from the neighbours; a tube that doubles back on itself there falls back
    // to the chord, or +z.
    const tan = unit(sub(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)])) ?? unit(chord) ?? [0, 0, 1];
    const u0 = perpendicular(ref, tan), v0 = crossOf(tan, u0);
    const a = turn + twist * (t - 0.5), c = Math.cos(a), sn = Math.sin(a);
    const u = [0, 1, 2].map((d) => u0[d] * c + v0[d] * sn), v = [0, 1, 2].map((d) => v0[d] * c - u0[d] * sn);
    const ease = endFlat === 1 ? 1 : endFlat + (1 - endFlat) * smooth(Math.min(s, 1 - s) / END_EASE);
    const reach = f * ease * R[i];
    S.lobes.forEach(([lu, lv, ls], j) => {
      lobes[j].points.push(pt([0, 1, 2].map((d) => points[i][d] + (u[d] * lu + v[d] * lv) * reach)));
      lobes[j].r.push(lobeR((1 + (ls - 1) * f) * R[i]));
    });
  }
  const k = Math.round(S.k * f * (rmin / SECTION_K_RADIUS) * 100) / 100;
  return { kind: "union", k, damped: true, children: lobes };
}

// --- layouts: whole goo bodies laid out from a few points -----------------------

// `curl`'s default and range. `curl` is how far, as a fraction of each half's span, a web
// strand's control point sits along the fork direction T from its junction: the most a
// strand bends. Each half's control distance is clamped so that the half's z never leaves
// its band (`bendLimit`): where a fork sits low or a foot is far out, the bend is reduced so
// the strand never dips under the ground or rises over its anchor. 0.6 is the top because it
// is the largest value checked at the print tier on the slime stand, not a safety bound.
const TANGENT = 0.35, CURL_MIN = 0, CURL_MAX = 0.6;
// The largest curl that keeps a quadratic half monotone in z. The half runs from `from` to
// `to` with its control point `curl · span` along ±T from the junction; its z stays between
// its ends' while the control point's z does, which holds while
// curl · |T_z| · span ≤ |from_z − to_z|. T_z = 0 or a zero span moves no z: no clamp.
const bendLimit = (curl, Tz, span, drop) => (Tz === 0 || span === 0 ? curl : Math.min(curl, drop / (Math.abs(Tz) * span)));
// Segments in each half (anchor to junction, junction to foot) of a web's through-tube:
// enough that the catenoid's quick widening near the ends shows no facets.
const WEB_STEPS = 8;
// A strand's end on the ground takes its own `ends` draw times this. The draw is separate
// from the top end's, so a foot can still be narrower than its top.
const GROUND_FLARE = 1.1;
const unit = (v) => { const l = len(v); return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : null; };
const mix = (a, b, t) => [0, 1, 2].map((d) => a[d] + (b[d] - a[d]) * t);
const flatDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pointList = (helper, name, v) => {
  if (!Array.isArray(v) || !v.every(isPoint)) {
    fail(helper, `${name} must be an array of [x, y, z] points, each coordinate ${RANGE}`);
  }
  if (v.length === 0) fail(helper, `${name} needs at least one point`);
  return v;
};
const seedOf = (helper, v) => { if (!isNum(v)) fail(helper, "seed must be a finite number"); return v; };
const unitRange = (helper, name, v) => { if (!isNum(v) || v < 0 || v > 1) fail(helper, `${name} must be a number from 0 to 1`); return v; };
// The point's index in `list` with the smallest `dist`; the lower index wins a tie.
const nearest = (list, dist, skip = -1) => {
  let best = -1, bestD = Infinity;
  list.forEach((q, i) => { if (i === skip) return; const d = dist(q); if (d < bestD) { best = i; bestD = d; } });
  return best;
};

/**
 * A puddle on the ground. Per point, a flat rounded lobe (a `cylinder` of half height
 * `height` with a full `round`, centred on the ground, so a ground cut leaves a pancake
 * `height` tall, footprint radius (11…17) · `spread`), one or two fingers pointing away
 * from the points' centroid, and one runner to the centroid: tapered `capsule`s sunk into
 * the ground, so what shows above them is low and flat. A runner's top is 0.7 of `height`
 * and its radius half its lobe's at the foot and 0.4 of the central lobe's at the centre,
 * so it shows as a neck several cells wide. The central lobe sits on the centroid at a
 * foot lobe's size (14 · `spread`), so the puddle reads as lobes joined by necks, one
 * piece. A point on the centroid gets no runner. Point heights are ignored.
 * A ground cut is required (an intersect with a halfspace at z = 0, or a mesh cut below
 * z = 0): every lobe is centred on z = 0, so half of it is below; the fingers and runners
 * are sunk deeper, their tops at 0.85 (a finger's root), 0.75 (its tip) and 0.7 (a
 * runner) of `height`, so at the default sizes most of each is below z = 0.
 */
export function gooPuddle(points, { spread = 1, height = 3.6, seed = 1 } = {}) {
  const H = "gooPuddle";
  pointList(H, "points", points);
  pos(H, "spread", spread); pos(H, "height", height); seedOf(H, seed);
  const rand = gooRandom(seed), jit = (a) => (rand() - 0.5) * 2 * a;
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  const h = rad(2 * height);
  // A cylinder's round is at most min(r, h/2); floor it to 1e-2 so rounding never breaks that.
  const lobe = (x, y, r) => ({ kind: "cylinder", h, r, round: Math.floor(Math.min(r, h / 2) * 100) / 100, at: pt([x, y, 0]) });
  const lobes = [], fingers = [], runners = [];
  const centre = pt([cx, cy, 0]), cr = rad(14 * spread);
  for (const q of points) {
    const r = rad((11 + rand() * 6) * spread);
    lobes.push(lobe(q[0], q[1], r));
    const count = 1 + (rand() < 0.5 ? 1 : 0);
    for (let f = 0; f < count; f++) {
      const ang = Math.atan2(q[1] - cy, q[0] - cx) + jit(0.7);
      const L = r * (0.55 + rand() * 0.5), w = r * (0.42 + rand() * 0.16);
      const dir = [Math.cos(ang), Math.sin(ang)];
      const r0 = rad(w), r1 = rad(w * 0.6);
      // Each end's axis is sunk so its top is 0.85 (root) or 0.75 (tip) of the lobe's height.
      const at = (d, top, rr) => pt([q[0] + dir[0] * d, q[1] + dir[1] * d, top - rr]);
      fingers.push({ kind: "capsule", a: at(r * 0.4, 0.85 * height, r0), b: at(r * 0.55 + 1.2 * L, 0.75 * height, r1), r: [r0, r1] });
    }
    // The runner: from this lobe's centre to the central one's, its top at 0.7 of height.
    const foot = pt([q[0], q[1], 0]);
    if (foot[0] !== centre[0] || foot[1] !== centre[1]) {
      const ra = rad(0.5 * r), rb = rad(0.4 * cr), top = 0.7 * height;
      runners.push({ kind: "capsule", a: pt([foot[0], foot[1], top - ra]), b: pt([centre[0], centre[1], top - rb]), r: [ra, rb] });
    }
  }
  return [...lobes, ...fingers, ...runners, lobe(centre[0], centre[1], cr)];
}

/**
 * The branching web from `top` anchors down to `bottom` points on the ground. Each top
 * anchor is paired with its nearest other one (pairs kept once, in the order of the
 * first anchor's index), and each pair is kept with probability `density`. A kept pair
 * (a, b) meets at a junction: from the pair's midpoint, 32–62% of the way toward the
 * mean of the pair's two nearest bottom points (by ground distance), at that fraction
 * down from the lower of a and b. a and b each run down through the junction and on to
 * the bottom point on their side (at z = 0) as one `tube`; with one bottom point, b's
 * strand stops at the junction. Each end radius is its own draw from `ends` (× 0.85–1.25),
 * and a foot's draw is then × 1.1; the top's and the foot's draws are separate, so a foot
 * can be narrower than its top. With `curl` above 0, every curve meets the junction
 * tangent to one direction (the pair's midpoint toward its bottom points), so the two
 * strands touch side by side there and the fork reads as one strand splitting, not as
 * ends knotted together. `curl` (0 to 0.6, default 0.35) is the most the strands bend
 * into that direction: at 0 each strand runs straight from its anchor to the junction and
 * straight on to its foot, so the two meet at an angle in a sharp V; at 0.6 they sweep
 * into the shared direction well above the junction and out of it well below, a long
 * smooth fork. Where a fork sits low or a foot is far out, the bend is reduced so the
 * strand never dips under the ground or rises over its anchor. `neck` (0.1 to 0.9) is
 * passed to every strand and tube, as gooStrand's `neck`. Each through-tube takes
 * gooStrand's taper along its whole length, anchor to foot (`2 × 8` segments), so it
 * neither swells nor pinches at the junction. A strand that stops at the junction ends
 * there, and necks, at the smaller of its own waist draw and the through-tube's radius at
 * the junction, so it makes no bead where it joins. These strands take no `sag`; the
 * direct strands do. With probability `membranes` a `gooSheet` fills (a, b, junction),
 * and with half that (leg, leg, junction). Each top anchor in no kept pair gets one strand
 * to its nearest bottom point. Every strand starts at its higher end.
 * `branches` (a whole number, default 0) is the most branches to make: thin strands that
 * peel off one strand, tangent to it, and merge into a neighbouring strand lower down,
 * tangent to that one: a cubic of 15 points whose control points sit 0.42 of its chord
 * along each strand's direction. It necks half way to `waist` × (0.6 to 0.9) and widens to
 * 0.85 of each strand's radius there. Candidates are tried in an order shuffled by the
 * branch generator; one is kept only if all of these hold, checked in this order:
 *  1. It starts at a point of one strand (A) that is not A's first point nor one of its
 *     last three.
 *  2. The nearest point of the other strand (B) is 9 to 28 mm from the start (the gap).
 *  3. It lands 1.6 × (0.8 to 1.4) × the gap further along B, measured by length from that
 *     nearest point, and never at B's last point; where B ends before 0.7 × that run, there
 *     is no branch.
 *  4. The landing is at least 4 mm lower than the start.
 *  5. It never lands on a point A also passes through (a fork's junction, shared by both
 *     strands).
 *  6. Two strands share at most two branches.
 *  7. Its chord (start to landing) is at most 45 mm.
 *  8. Its drop (start z − landing z) is at least 0.35 × the chord (about 20°).
 *  9. Where A or B has no direction at the branch's end (two equal neighbouring points),
 *     there is no branch.
 *  10. Every segment of its curve falls at least 0.28 × its length (about 16°), so no part
 *      of it is level.
 *  11. Its middle point is at z ≥ 6.
 *  12. Its middle point is at least 16 mm from every branch already kept.
 *  13. Every point of it is at least 5 mm from the centre line of each strand other than A
 *      and B, and outside that strand (farther from its centre line than its radius).
 *  14. With `droop` above 0, after rules 1 to 13 pass: one branch in five (drawn) hangs
 *      straight, and so does a branch whose chord is vertical. Every other branch sags:
 *      each point moves by d · sin²(π t) (t from 0 at its start to 1 at its landing) along
 *      the direction square to the chord in the vertical plane through it, pointing down,
 *      so the sag is a belly hanging below the chord. d = `droop` × chord × a draw from 0.6
 *      to 1. The bump and its slope are zero at both ends, so the branch still leaves and
 *      joins its strands tangent; it may run level or slightly uphill near an end. Rules 1
 *      to 13 judge the path before the sag (rule 12 its unsagged middle); the films follow
 *      the sagged path.
 *  15. No point the sag lowers is below z = 6 (rule 11's floor).
 *  16. No sagged point is within 5 mm of a third strand's centre line or inside it (rule
 *      13, on the sagged points).
 *  17. No point of the belly (the middle 60% of the branch) is closer to A's or B's surface
 *      than the branch's radius there + 1 mm, which would melt the belly back into its host
 *      and hide it. A belly point the unsagged branch already holds that close (its neck,
 *      beside a fat host) is not judged. Such a point may sink deeper into its host's
 *      blend: by up to about 7 mm at `droop` 0.25 and 8.5 mm at 0.5, measured over seeds 1
 *      to 40 of the slime stand.
 *  18. A sag that breaks rule 15, 16 or 17 is halved and tried again, up to 3 times; if it
 *      still breaks one, the branch hangs straight. A sag never removes a branch. With
 *      `droop` 0 nothing is drawn and the output is exactly as without it.
 * The first `branches` candidates that pass are kept, so a crowded or sparse web may get
 * fewer than asked. Each acute crotch gets a `gooSheet` film of half thickness `sheet`
 * (none where its corners are in a line). Branches draw
 * from their own generator (`seed + 11`), so asking for them moves nothing else; the
 * droop draws from another (`seed + 19`, after 8 warm-up draws), so droop moves nothing but
 * the sag itself.
 * Returns `{ strands, sheets, junctions, branches }`; `junctions` in pair order, and
 * `branches` an array of `{ tube, sheets }` (a round `tube` in the same form as the
 * strands, and its 0 to 2 films), one per branch, so a caller can drop a whole branch.
 */
export function gooWeb(top, bottom, {
  seed = 1, density = 0.75, membranes = 0.8, ends = 8, waist = 3, sag = 0.08, sheet = 1.2, neck, curl = TANGENT, branches = 0, droop = 0,
} = {}) {
  const H = "gooWeb";
  pointList(H, "top", top); pointList(H, "bottom", bottom);
  seedOf(H, seed); unitRange(H, "density", density); unitRange(H, "membranes", membranes);
  pos(H, "ends", ends); pos(H, "waist", waist); pos(H, "sheet", sheet);
  signed(H, "sag", sag);
  neckOf(H, neck);
  if (!isNum(curl) || curl < CURL_MIN || curl > CURL_MAX) fail(H, `curl must be a number from ${CURL_MIN} to ${CURL_MAX}`);
  if (!Number.isInteger(branches) || branches < 0) fail(H, "branches must be a whole number ≥ 0");
  if (!isNum(droop) || droop < 0 || droop > BRANCH_DROOP_MAX) fail(H, `droop must be a number from 0 to ${BRANCH_DROOP_MAX}`);
  const tops = top.map(pt);
  if (tops.some((p) => p[2] <= 0)) fail(H, "top points must be above the ground (z > 0)");
  for (let i = 0; i < tops.length; i++) {
    for (let j = i + 1; j < tops.length; j++) if (len(sub(tops[i], tops[j])) === 0) fail(H, "two top points are the same");
  }
  // The ground points, each once: two bottom points over the same spot are one foot.
  const feet = [];
  for (const b of bottom) {
    const f = pt([b[0], b[1], 0]);
    if (!feet.some((g) => g[0] === f[0] && g[1] === f[1])) feet.push(f);
  }
  const rand = gooRandom(seed);
  const E = () => ends * (0.85 + rand() * 0.4), W = () => waist * (0.9 + rand() * 0.5);
  const strands = [], sheets = [], junctions = [], used = new Set();
  const strand = (a, b, ra, rb, w) => strands.push(gooStrand(a, b, { ends: [ra, rb], waist: w, sag, neck }));

  const pairs = [], seen = new Set();
  tops.forEach((p, i) => {
    const j = nearest(tops, (q) => len(sub(q, p)), i);
    if (j < 0) return;
    const key = `${Math.min(i, j)},${Math.max(i, j)}`;
    if (!seen.has(key)) { seen.add(key); pairs.push([i, j]); }
  });
  for (const [i, j] of pairs) {
    if (rand() >= density) continue;
    const a = tops[i], b = tops[j], mid = mix(a, b, 0.5);
    const f0 = nearest(feet, (q) => flatDist(q, mid)), f1 = nearest(feet, (q) => flatDist(q, mid), f0);
    const legs = f1 < 0 ? [feet[f0]] : [feet[f0], feet[f1]];
    const g = mix(legs[0], legs.at(-1), 0.5);
    const t = 0.32 + rand() * 0.3;
    const J = pt([mid[0] + (g[0] - mid[0]) * t, mid[1] + (g[1] - mid[1]) * t, (1 - t) * Math.min(a[2], b[2])]);
    // The strands meet tangent to one direction T (from the pair's midpoint toward its
    // legs), so a fork reads as one strand splitting, not four ends knotted together. Each
    // top anchor runs on through the junction to the leg on its side as one tube, so no
    // rounded end sits in the fork to bead it; with one leg, the other anchor's strand
    // stops at the junction. A through-tube takes one taper along its whole length, anchor
    // to foot, so it neither swells nor pinches at the junction. A strand that stops at the
    // junction ends at no more than the through-tube's radius there (`throughAtJ`, set by
    // the through-tube, which runs first), so it makes no bead where it joins it.
    const T = unit(sub(g, mid)) ?? [0, 0, -1];
    const ea = E(), wa = W(), eb = E(), wb = W();
    const legR = legs.map(() => [E() * GROUND_FLARE, W()]);
    const swap = legs.length === 2
      && len(sub(a, legs[0])) + len(sub(b, legs[1])) > len(sub(a, legs[1])) + len(sub(b, legs[0]));
    let throughAtJ = Infinity;
    const through = (q, ra, w, li) => {
      // The control point lies on T, at most `curl` of the span away (bendLimit), so the
      // curve meets T at J and stays between its anchor's height and the junction's.
      const upSpan = len(sub(J, q)), upCurl = bendLimit(curl, T[2], upSpan, q[2] - J[2]);
      const up = curvePoints(q, J, J.map((v, d) => v - T[d] * upCurl * upSpan), WEB_STEPS);
      if (li >= legs.length) {
        const end = Math.min(w, throughAtJ);
        strands.push({ kind: "tube", points: up, r: strandRadii(up, [ra, end], end, neck) });
        return;
      }
      const foot = legs[li], [rb] = legR[li];
      const downSpan = len(sub(foot, J)), downCurl = bendLimit(curl, T[2], downSpan, J[2] - foot[2]);
      const down = curvePoints(J, foot, J.map((v, d) => v + T[d] * downCurl * downSpan), WEB_STEPS);
      const points = [...up, ...down.slice(1)];
      const r = strandRadii(points, [ra, rb], w, neck);
      throughAtJ = r[WEB_STEPS];
      strands.push({ kind: "tube", points, r });
    };
    through(a, ea, wa, swap ? 1 : 0);
    through(b, eb, wb, swap ? 0 : 1);
    // In rare layouts a, b and the junction are in a line: that membrane has no area, so it is left out.
    if (rand() < membranes) {
      try { sheets.push(gooSheet(a, b, J, { r: sheet })); } catch (e) { if (!/in a line/.test(e?.message)) throw e; }
    }
    if (rand() < membranes / 2 && legs.length === 2) sheets.push(gooSheet(legs[0], legs[1], J, { r: sheet }));
    junctions.push(J);
    used.add(i); used.add(j);
  }
  tops.forEach((p, i) => {
    if (used.has(i)) return;
    const foot = feet[nearest(feet, (q) => flatDist(q, p))];
    strand(p, foot, E(), E() * GROUND_FLARE, W());
  });
  // Branches draw from their own generator, after everything else is laid out, so asking
  // for them moves no strand, sheet or junction.
  const branched = branches === 0 ? [] : webBranches(strands, branches, gooRandom(seed + BRANCH_SEED), waist, sheet, droop, droopRandom(seed));
  return { strands, sheets, junctions, branches: branched };
}

// --- branches: thin strands that peel off one web strand and merge into another --
// The constants are the values checked by eye on the slime stand (a spike approved by the
// owner), not options. A branch leaves strand A and lands on strand B further down; the
// refusal rules, in the order the code applies them, are listed (with these numbers) in
// gooWeb's JSDoc, types/organic.d.ts and docs/domains/organic.md, which must stay in step.
// GAP_MAX and CHORD_MAX are the reach limit: without them a branch can cut a long diagonal
// across the web. STEEP and SLOPE keep out rungs: a branch that is level anywhere reads
// as a straight cross-tie, which the owner rejected.
// The branches' generator, and the droop's own (so any droop leaves every branch's
// placement, ends, neck and radii exactly as at droop 0).
const BRANCH_SEED = 11, DROOP_SEED = 19;
// xorshift32 from a small seed starts near 0 (its first draw is under 0.01 at every seed
// from 1 to 200), which would hang every web's first branch straight; the droop's
// generator throws away this many draws first. After 8 the first draw is under 1/5 at 19%
// of seeds 1 to 200.
const DROOP_WARMUP = 8;
const droopRandom = (seed) => {
  const rand = gooRandom(seed + DROOP_SEED);
  for (let n = 0; n < DROOP_WARMUP; n++) rand();
  return rand;
};
const BRANCH_TAIL = 3;
const BRANCH_GAP_MIN = 9, BRANCH_GAP_MAX = 28;
const BRANCH_RUN = 1.6, BRANCH_RUN_LO = 0.8, BRANCH_RUN_SPREAD = 0.6;
// A landing found less than this fraction of the run along B (B ends first) is refused.
const BRANCH_RUN_MIN = 0.7;
const BRANCH_DROP = 4;
const BRANCH_CHORD_MAX = 45;
// The drop (start z − landing z) must be at least this fraction of the chord (about 20°).
const BRANCH_STEEP = 0.35;
// Every segment of the curve must fall at least this fraction of its length (about 16°):
// the cubic leaves and meets its hosts steeply and can be level in the middle even when
// its chord is steep (seed 12's rung on the slime stand fell 0.6 × its chord).
const BRANCH_SLOPE = 0.28;
// The cubic's control points sit this fraction of the chord along each host's tangent.
const BRANCH_CONTROL = 0.42;
const BRANCH_STEPS = 14;
// The neck is `waist` × (0.6 to 0.9); each end is this fraction of its host's radius
// there, never below the neck.
const BRANCH_NECK_LO = 0.6, BRANCH_NECK_SPREAD = 0.3, BRANCH_END = 0.85;
// A branch is refused when its middle point is below BRANCH_MIN_Z, when any of its points
// is within BRANCH_CLEAR of the centre line of a strand other than its two hosts or inside
// that strand (closer to its centre line than its radius: a branch grazing a third strand
// can close off a pocket of air inside the goo), when its middle point is
// within BRANCH_APART of an accepted branch's, and when its two hosts already share
// BRANCH_PER_PAIR branches.
const BRANCH_MIN_Z = 6, BRANCH_CLEAR = 5, BRANCH_APART = 16, BRANCH_PER_PAIR = 2;
// The film in each crotch reaches BRANCH_FILM of the branch's chord along the host and
// of its points along the branch.
const BRANCH_FILM = 0.3;
// `droop`'s top, the share of branches drawn to hang with no sag, the low end of a sag's
// draw (× droop × chord), and how many times a sag that breaks a sag rule is halved.
const BRANCH_DROOP_MAX = 0.5, BRANCH_DROOP_NONE = 1 / 5, BRANCH_DROOP_LO = 0.6, BRANCH_DROOP_TRIES = 3;
// The sag rules judge the belly (the middle BRANCH_BELLY of the branch, by point index)
// against its hosts with this much air beyond the two radii.
const BRANCH_BELLY = 0.6, BRANCH_HOST_AIR = 1;

const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
// The length along `points` at each point.
const arcLengths = (points) => {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + len(sub(points[i], points[i - 1])));
  return at;
};
// The distance from `p` to the segment a–b.
const segmentDistance = (p, a, b) => {
  const ab = sub(b, a), l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
  return len(sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
};
const surfaceDistance = (p, S) => {
  let best = Infinity;
  for (let i = 1; i < S.points.length; i++) best = Math.min(best, segmentDistance(p, S.points[i - 1], S.points[i]) - Math.max(S.r[i - 1], S.r[i]));
  return best;
};
const polylineDistance = (p, points) => {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) best = Math.min(best, segmentDistance(p, points[i - 1], points[i]));
  return best;
};
// Whether a sagged branch keeps the sag rules: no point the sag lowered is under the floor;
// no point within BRANCH_CLEAR of a third strand's centre line or inside it; and the sag
// brings no point of the belly closer to either host than the branch's radius there + the
// host's surface + BRANCH_HOST_AIR (the belly would melt back into its host and not show).
// A belly point the unsagged branch already holds closer than that is in its neck's blend
// with a fat host already, and is not judged.
function sagFits(sagged, points, r, strands, i, j) {
  if (sagged.some((q, n) => q[2] < points[n][2] && q[2] < BRANCH_MIN_Z)) return false;
  if (strands.some((S, s) => s !== i && s !== j && sagged.some((q) => polylineDistance(q, S.points) < BRANCH_CLEAR || surfaceDistance(q, S) < 0))) return false;
  const lo = ((1 - BRANCH_BELLY) / 2) * BRANCH_STEPS, hi = BRANCH_STEPS - lo;
  return !sagged.some((q, n) => n >= lo && n <= hi && [strands[i], strands[j]].some((S) =>
    surfaceDistance(q, S) < r[n] + BRANCH_HOST_AIR && surfaceDistance(points[n], S) >= r[n] + BRANCH_HOST_AIR));
}

// A film, or none where its three corners are in a line (gooSheet's one refusal of
// three finite points; anything else it throws is a bug and is not caught).
const filmOrNone = (a, b, c, r) => {
  try { return [gooSheet(a, b, c, { r })]; } catch (e) { if (/in a line/.test(e?.message)) return []; throw e; }
};

// Up to `count` branches between the round web strands, each `{ tube, sheets }`.
function webBranches(strands, count, rand, waist, sheet, droop, droopRand) {
  const arcs = strands.map((s) => arcLengths(s.points));
  // Every candidate, in a fixed order (A, then B, then the point on A), each with its run
  // drawn; then a Fisher–Yates shuffle from the same generator, so the order has no ties.
  const cands = [];
  strands.forEach((A, i) => strands.forEach((B, j) => {
    if (i === j) return;
    const nA = A.points.length, nB = B.points.length, sB = arcs[j];
    for (let ia = 1; ia < nA - BRANCH_TAIL; ia++) {
      const pa = A.points[ia];
      const nb = nearest(B.points, (q) => len(sub(q, pa)));
      const gap = len(sub(B.points[nb], pa));
      if (gap < BRANCH_GAP_MIN || gap > BRANCH_GAP_MAX) continue;
      const run = gap * BRANCH_RUN * (BRANCH_RUN_LO + rand() * BRANCH_RUN_SPREAD);
      let ib = nb;
      while (ib < nB - 2 && sB[ib] - sB[nb] < run) ib++;
      if (ib < 1 || sB[ib] - sB[nb] < run * BRANCH_RUN_MIN) continue;
      cands.push({ i, j, ia, ib });
    }
  }));
  for (let n = cands.length - 1; n > 0; n--) {
    const m = Math.floor(rand() * (n + 1));
    [cands[n], cands[m]] = [cands[m], cands[n]];
  }
  const out = [], mids = [], perPair = new Map();
  for (const { i, j, ia, ib } of cands) {
    if (out.length >= count) break;
    const A = strands[i], B = strands[j], pa = A.points[ia], pb = B.points[ib];
    if (pb[2] > pa[2] - BRANCH_DROP) continue;
    // Two strands of a fork share their junction point: a branch landing there would join
    // A to itself.
    if (A.points.some((q) => samePoint(q, pb))) continue;
    const pairKey = `${Math.min(i, j)},${Math.max(i, j)}`;
    if ((perPair.get(pairKey) ?? 0) >= BRANCH_PER_PAIR) continue;
    const chord = len(sub(pb, pa));
    if (chord > BRANCH_CHORD_MAX) continue;
    if (pa[2] - pb[2] < BRANCH_STEEP * chord) continue;
    // Tangent to A where it leaves and to B where it lands: a cubic whose control points
    // run along each host's direction of travel.
    const ta = unit(sub(A.points[ia + 1], A.points[ia - 1])), tb = unit(sub(B.points[ib + 1], B.points[ib - 1]));
    if (!ta || !tb) continue;
    const c1 = pa.map((v, d) => v + ta[d] * chord * BRANCH_CONTROL), c2 = pb.map((v, d) => v - tb[d] * chord * BRANCH_CONTROL);
    const points = [];
    for (let n = 0; n <= BRANCH_STEPS; n++) {
      const t = n / BRANCH_STEPS, u = 1 - t;
      points.push(pt([0, 1, 2].map((d) => u * u * u * pa[d] + 3 * u * u * t * c1[d] + 3 * u * t * t * c2[d] + t * t * t * pb[d])));
    }
    if (points.some((q, n) => n > 0 && points[n - 1][2] - q[2] < BRANCH_SLOPE * len(sub(q, points[n - 1])))) continue;
    const mid = points[BRANCH_STEPS / 2];
    if (mid[2] < BRANCH_MIN_Z) continue;
    if (mids.some((m) => len(sub(m, mid)) < BRANCH_APART)) continue;
    // Clear of every other strand: 5 mm from its centre line, and outside its surface.
    if (strands.some((S, s) => s !== i && s !== j && points.some((q) => polylineDistance(q, S.points) < BRANCH_CLEAR || surfaceDistance(q, S) < 0))) continue;
    // A catenoid necking half way, to `w`, widening to BRANCH_END of each host's radius.
    const w = waist * (BRANCH_NECK_LO + rand() * BRANCH_NECK_SPREAD);
    const ea = Math.max(w, A.r[ia] * BRANCH_END), eb = Math.max(w, B.r[ib] * BRANCH_END);
    const r = points.map((_, n) => {
      const t = n / BRANCH_STEPS, end = t < 0.5 ? ea : eb;
      return end <= w ? rad(w) : rad(w * Math.cosh((t - 0.5) / (0.5 / Math.acosh(end / w))));
    });
    // Droop: drawn from its own generator (droopRand, two draws per kept branch, only when
    // asked for), so a branch's placement, ends and radii are the same at every droop.
    // About one branch in five hangs straight; the rest sag by d = droop × chord × (0.6 to
    // 1), as a bump d · sin²(πt) that is zero, with zero slope, at both ends (the branch
    // still leaves and joins its hosts tangent), along the downward direction square to the
    // chord in the vertical plane through it: a belly hanging below the chord. A vertical
    // chord has no such direction and gets no sag. A sag that breaks a sag rule is halved
    // and tried again, at most BRANCH_DROOP_TRIES times; one that still breaks a rule
    // leaves the branch unsagged. A sag never drops a branch.
    if (droop > 0) {
      const none = droopRand() < BRANCH_DROOP_NONE, u = droopRand();
      const c = unit(sub(pb, pa)), down = c && unit([c[0] * c[2], c[1] * c[2], c[2] * c[2] - 1]);
      if (!none && down) {
        let d = droop * chord * (BRANCH_DROOP_LO + (1 - BRANCH_DROOP_LO) * u);
        for (let attempt = 0; attempt <= BRANCH_DROOP_TRIES; attempt++, d /= 2) {
          const sagged = points.map((q, n) => {
            const sn = Math.sin((Math.PI * n) / BRANCH_STEPS), o = d * sn * sn;
            return pt([q[0] + down[0] * o, q[1] + down[1] * o, q[2] + down[2] * o]);
          });
          if (sagFits(sagged, points, r, strands, i, j)) { points.splice(0, points.length, ...sagged); break; }
        }
      }
    }
    mids.push(mid);
    perPair.set(pairKey, (perPair.get(pairKey) ?? 0) + 1);
    // A film in each acute crotch: from the branch's end, along its host (BRANCH_FILM of
    // the chord, in whole host segments, at least one) and along the branch.
    const k = Math.round(BRANCH_STEPS * BRANCH_FILM);
    const stepOf = (S, s) => arcs[s].at(-1) / (S.points.length - 1);
    const fa = A.points[Math.min(A.points.length - 1, ia + Math.max(1, Math.round((BRANCH_FILM * chord) / stepOf(A, i))))];
    const fb = B.points[Math.max(0, ib - Math.max(1, Math.round((BRANCH_FILM * chord) / stepOf(B, j))))];
    const films = [...filmOrNone(pa, fa, points[k], sheet), ...filmOrNone(pb, fb, points[BRANCH_STEPS - k], sheet)];
    out.push({ tube: { kind: "tube", points, r }, sheets: films });
  }
  return out;
}
