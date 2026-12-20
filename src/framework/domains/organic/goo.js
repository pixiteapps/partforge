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
  const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - sag * span];
  return curveTube(a, b, c, pair, waist, steps);
}

// A `tube` on the quadratic curve a → b with control point c, radius flaring from `waist`
// to [ra, rb] at the ends as `waist + (ra − waist)(1 − t)⁴ + (rb − waist) t⁴`.
function curveTube(a, b, c, [ra, rb], waist, steps) {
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

// --- layouts: whole goo bodies laid out from a few points -----------------------

const TANGENT = 0.35;
const unit = (v) => { const l = len(v); return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : null; };
const cross3 = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const mix = (a, b, t) => [0, 1, 2].map((d) => a[d] + (b[d] - a[d]) * t);
const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pointList = (helper, name, v) => {
  if (!Array.isArray(v) || !v.every((p) => Array.isArray(p) && p.length === 3 && p.every(isNum))) {
    fail(helper, `${name} must be an array of [x, y, z] points`);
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
 * z = 0): half of every lobe, finger and runner is below z = 0.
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

const hasFrame = (node) => {
  if (!isNode(node)) return false;
  if (Object.hasOwn(node, "frame")) return true;
  if (hasFrame(node.child)) return true;
  return Array.isArray(node.children) && node.children.some(hasFrame);
};

/**
 * Goo stuck to `target`: its surface grown by `thickness`, kept only near `points`. The
 * default 10 mm is thicker than a tongue stands, so the patches keep their rounded
 * shapes; a thin grown surface trims them into flat plates.
 * `{ kind: "intersect", k: 2, children: [{ kind: "offset", d: thickness, child: target },
 * { kind: "union", children: patches }] }`. The patches are a `sphere` (r 8–12) at each
 * point and 2–3 `tube` tongues from it, which walk 3 steps along the surface, their axis
 * 0.5 mm outside it (`onSurface`), `creep` mm in all at most, uphill with a seeded
 * sideways drift. A tongue starts at radius 6–9, thins by 0.85 a step and ends in a blunt
 * 3.6–5 mm tip, so about half of it shows, as a low rounded lobe of goo, not a spike. A
 * tongue ends early where a step fails or lands more than 3 mm off the surface; one with
 * fewer than two points is dropped.
 * `distance` is target's distance function (implicitDistance(target), partforge/geometry).
 * `target` must not use a `frame`: the distance function cannot read one. The result
 * shares the caller's `target` object (the `offset` holds it, not a copy): change the
 * target after the call and the skin changes with it.
 */
export function gooSkin(target, distance, points, { thickness = 10, creep = 20, seed = 1 } = {}) {
  const H = "gooSkin";
  if (!isNode(target)) fail(H, "target must be a node");
  if (hasFrame(target)) fail(H, "target must not use a frame");
  if (typeof distance !== "function") fail(H, "distance must be a function");
  pointList(H, "points", points);
  pos(H, "thickness", thickness); pos(H, "creep", creep); seedOf(H, seed);
  const rand = gooRandom(seed), OFF = 0.5;
  const land = (p) => {
    try {
      const o = onSurface(distance, p, OFF);
      return Math.abs(distance(...o.point)) <= 3 ? o : null;
    } catch { return null; }
  };
  const spheres = [], tongues = [];
  for (const p of points) {
    spheres.push({ kind: "sphere", r: rad(8 + rand() * 4), at: pt(p) });
    const count = 2 + (rand() < 0.5 ? 1 : 0);
    const start = land(p);
    for (let f = 0; f < count; f++) {
      // Every draw happens whether or not the tongue survives, so the stream stays fixed.
      const ang = (rand() - 0.5) * 2, L = creep * (0.5 + 0.5 * rand()), r0 = 6 + rand() * 3, tip = 3.6 + rand() * 1.4;
      if (!start) continue;
      const n = start.normal;
      // The tangent nearest +z; on a level spot, the tangent nearest +x instead.
      const up = unit(sub([0, 0, 1], n.map((v) => v * n[2]))) ?? unit(sub([1, 0, 0], n.map((v) => v * n[0])));
      if (!up) continue;
      const side = cross3(n, up);
      let dir = [0, 1, 2].map((d) => up[d] * Math.cos(ang) + side[d] * Math.sin(ang));
      const path = [start.point];
      for (let s = 1; s <= 3; s++) {
        const prev = path.at(-1);
        const o = land([0, 1, 2].map((d) => prev[d] + dir[d] * L / 3));
        if (!o) break;
        const next = unit(sub(o.point, prev));
        if (!next) break;
        path.push(o.point);
        dir = next;
      }
      if (path.length < 2) continue;
      const r = path.map((_, i) => r0 * 0.85 ** i);
      r[r.length - 1] = tip;
      tongues.push({ kind: "tube", points: path.map(pt), r: r.map(rad) });
    }
  }
  return {
    kind: "intersect", k: 2,
    children: [{ kind: "offset", d: thickness, child: target }, { kind: "union", children: [...spheres, ...tongues] }],
  };
}

/**
 * The branching web from `top` anchors down to `bottom` points on the ground. Each top
 * anchor is paired with its nearest other one (pairs kept once, in the order of the
 * first anchor's index), and each pair is kept with probability `density`. A kept pair
 * (a, b) meets at a junction: from the pair's midpoint, 32–62% of the way toward the
 * mean of the pair's two nearest bottom points (by ground distance), at that fraction
 * down from the lower of a and b. a and b each run down through the junction and on to
 * the bottom point on their side (at z = 0, ground end flared 1.5×) as one `tube`; with
 * one bottom point, b's strand stops at the junction. Every curve meets the junction
 * tangent to one direction (the pair's midpoint toward its bottom points), so the two
 * strands touch side by side there and the fork reads as one strand splitting, not as
 * ends knotted together. A strand's radius is 0.8 · `waist` at the junction (two tubes
 * side by side, plus the blend's swelling, make the rest). These strands take no `sag`;
 * the direct strands do. With probability `membranes` a `gooSheet` fills
 * (a, b, junction), and with half that (leg, leg, junction). Each top anchor in no kept
 * pair gets one strand to its nearest bottom point. Every strand starts at its higher end.
 * Returns `{ strands, sheets, junctions }`; `junctions` in pair order.
 */
export function gooWeb(top, bottom, {
  seed = 1, density = 0.75, membranes = 0.8, ends = 3.8, waist = 1.6, sag = 0.08, sheet = 1.2,
} = {}) {
  const H = "gooWeb";
  pointList(H, "top", top); pointList(H, "bottom", bottom);
  seedOf(H, seed); unitRange(H, "density", density); unitRange(H, "membranes", membranes);
  pos(H, "ends", ends); pos(H, "waist", waist); pos(H, "sheet", sheet);
  if (!isNum(sag)) fail(H, "sag must be a finite number");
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
  const strand = (a, b, ra, rb, w) => strands.push(gooStrand(a, b, { ends: [ra, rb], waist: w, sag }));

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
    const f0 = nearest(feet, (q) => flat(q, mid)), f1 = nearest(feet, (q) => flat(q, mid), f0);
    const legs = f1 < 0 ? [feet[f0]] : [feet[f0], feet[f1]];
    const g = mix(legs[0], legs.at(-1), 0.5);
    const t = 0.32 + rand() * 0.3;
    const J = pt([mid[0] + (g[0] - mid[0]) * t, mid[1] + (g[1] - mid[1]) * t, (1 - t) * Math.min(a[2], b[2])]);
    // The strands meet tangent to one direction T (from the pair's midpoint toward its
    // legs), so a fork reads as one strand splitting, not four ends knotted together. Each
    // top anchor runs on through the junction to the leg on its side as one tube, so no
    // rounded end sits in the fork to bead it; with one leg, the other anchor's strand
    // stops at the junction. The junction's radius is 0.8 of `waist`: two tubes pass side
    // by side there, and the blend's own swelling makes up the rest.
    const T = unit(sub(g, mid)) ?? [0, 0, -1];
    const rj = 0.8 * waist;
    const ea = E(), wa = W(), eb = E(), wb = W();
    const legR = legs.map(() => [E() * 1.5, W()]);
    const swap = legs.length === 2
      && len(sub(a, legs[0])) + len(sub(b, legs[1])) > len(sub(a, legs[1])) + len(sub(b, legs[0]));
    const through = (q, ra, w, li) => {
      // The control point lies on T, 0.35 of the span away, so the curve meets T at J.
      const up = curveTube(q, J, J.map((v, d) => v - T[d] * TANGENT * len(sub(J, q))), [ra, rj], w, 6);
      if (li >= legs.length) { strands.push(up); return; }
      const foot = legs[li], [rb, w2] = legR[li];
      const down = curveTube(J, foot, J.map((v, d) => v + T[d] * TANGENT * len(sub(foot, J))), [rj, rb], w2, 6);
      strands.push({ kind: "tube", points: [...up.points, ...down.points.slice(1)], r: [...up.r, ...down.r.slice(1)] });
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
    const foot = feet[nearest(feet, (q) => flat(q, p))];
    strand(p, foot, E(), E() * 1.5, W());
  });
  return { strands, sheets, junctions };
}
