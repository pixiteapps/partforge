// The cage as bicubic patches (src/framework/geometry/subdiv/patches.js): exact B-spline
// patches away from star points, fitted Loop-Schaefer patches round them, refined only
// there until the patches are within 0.05 mm of the limit surface and 1 degree of tangent
// across every edge that is not a crease. Kernel-free: nothing here boots OCCT or Manifold.
import { expect, test } from "vitest";
import { createCage } from "../src/framework/geometry/subdiv/index.js";
import { subdivide } from "../src/framework/geometry/subdiv/surface.js";
import { subdivPatches, evalPatch, EXACT_TANGENT_DEG, MAX_EXACT_DEPTH, MAX_EXACT_PATCHES } from "../src/framework/geometry/subdiv/patches.js";
import { cage } from "../src/framework/domains/organic/index.js";
import handPart, { cageHand } from "../src/parts/cage-hand.js";
import whale, { whaleCage } from "../src/parts/organic-whale.js";
import { resolveParams } from "../src/framework/part-model.js";

// ---- helpers -------------------------------------------------------------------------------

// Squared distance from p to triangle abc (Ericson's closest-point regions).
function pointTriangle2(p, a, b, c) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const at = (s, t) => [a[0] + ab[0] * s + ac[0] * t, a[1] + ab[1] * s + ac[1] * t, a[2] + ab[2] * s + ac[2] * t];
  const ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
  let q;
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) q = b;
    else if (d6 >= 0 && d5 <= d6) q = c;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = at(d1 / (d1 - d3), 0);
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = at(0, d2 / (d2 - d6));
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      q = [b[0] + (c[0] - b[0]) * w, b[1] + (c[1] - b[1]) * w, b[2] + (c[2] - b[2]) * w];
    } else { const den = 1 / (va + vb + vc); q = at(vb * den, vc * den); }
  }
  const d = sub(p, q);
  return dot(d, d);
}

// Distance from p to a subdivide() mesh, by brute force (the tests ask few points).
function distanceToMesh(p, { positions: P, indices: I }) {
  const v = (i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
  let best = Infinity;
  for (let t = 0; t < I.length; t += 3) best = Math.min(best, pointTriangle2(p, v(I[t]), v(I[t + 1]), v(I[t + 2])));
  return Math.sqrt(best);
}

// The cage hand's snapshot as the spike built it: at rest, or posed to `params`.
const handSnapshot = (params) => {
  if (!params) return cageHand(cage, null).snapshot();
  const { d } = resolveParams(handPart, { ...handPart.defaults, ...params });
  return cageHand(cage, d).snapshot();
};

// A patch edge's four control points: edge 0 is v = 0, 1 is u = 1, 2 is v = 1, 3 is u = 0.
function edgeNet(net, e) {
  const at = (i, j) => [net[3 * (4 * i + j)], net[3 * (4 * i + j) + 1], net[3 * (4 * i + j) + 2]];
  return [0, 1, 2, 3].map((s) => (e === 0 ? at(s, 0) : e === 1 ? at(3, s) : e === 2 ? at(s, 3) : at(0, s)));
}
const bezier = (c, t) => {
  const s = 1 - t, w = [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t];
  return [0, 1, 2].map((k) => w[0] * c[0][k] + w[1] * c[1][k] + w[2] * c[2][k] + w[3] * c[3][k]);
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// Distance from p to the cubic curve c: the nearest of 33 samples, then a golden-section
// search round it.
function distanceToCurve(p, c) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i <= 32; i++) { const d = dist(p, bezier(c, i / 32)); if (d < bd) { bd = d; bi = i; } }
  let lo = Math.max(0, (bi - 1) / 32), hi = Math.min(1, (bi + 1) / 32);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let k = 0; k < 80; k++) {
    const a = hi - g * (hi - lo), b = lo + g * (hi - lo);
    if (dist(p, bezier(c, a)) < dist(p, bezier(c, b))) hi = b; else lo = a;
  }
  return Math.min(bd, dist(p, bezier(c, (lo + hi) / 2)));
}

// The worst distance from a point at 1/4, 1/2 or 3/4 along any patch edge to the nearest
// edge curve of another patch. Zero (to rounding) when neighbouring patches share their
// edges exactly, a large patch beside two small ones included: its 1/2 point is the small
// ones' shared corner, its 1/4 and 3/4 points their midpoints.
function worstEdgeGap(patches) {
  const edges = [];
  patches.forEach((p, pi) => { for (let e = 0; e < 4; e++) edges.push({ pi, c: edgeNet(p.net, e) }); });
  const lo = [Infinity, Infinity, Infinity];
  let size = 0;
  for (const { c } of edges) { size += dist(c[0], c[3]); for (const q of c) for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k], q[k]); }
  const cell = size / edges.length;
  const key = (x, y, z) => `${x},${y},${z}`;
  const cellOf = (q) => q.map((x, k) => Math.floor((x - lo[k]) / cell));
  const grid = new Map();
  edges.forEach((edge, ei) => {
    // A Bézier curve lies inside its control points' box: a point outside it is skipped.
    const a = edge.lo = [0, 1, 2].map((k) => Math.min(...edge.c.map((q) => q[k])) - 1e-6);
    const b = edge.hi = [0, 1, 2].map((k) => Math.max(...edge.c.map((q) => q[k])) + 1e-6);
    const ca = cellOf(a), cb = cellOf(b);
    for (let x = ca[0]; x <= cb[0]; x++) for (let y = ca[1]; y <= cb[1]; y++) for (let z = ca[2]; z <= cb[2]; z++) {
      const k = key(x, y, z);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(ei);
    }
  });
  let worst = 0;
  for (const { pi, c } of edges) {
    for (const t of [0.25, 0.5, 0.75]) {
      const x = bezier(c, t);
      let best = Infinity;
      for (const ei of grid.get(key(...cellOf(x))) ?? []) {
        const o = edges[ei];
        if (o.pi === pi || [0, 1, 2].some((k) => x[k] < o.lo[k] || x[k] > o.hi[k])) continue;
        best = Math.min(best, distanceToCurve(x, o.c));
      }
      worst = Math.max(worst, best);
    }
  }
  return worst;
}

// Points of a snapshot by position, and creases laid between them, for cages the cage
// builder cannot crease directly.
const pointAt = (snap, q) => {
  const i = snap.points.findIndex((p) => dist(p, q) < 1e-6);
  if (i < 0) throw new Error(`no cage point at ${q}`);
  return i;
};
const withCreases = (snap, runs) => ({ ...snap, creases: runs.map(([a, b]) => [pointAt(snap, a), pointAt(snap, b)]) });

// A 3 x 3 x 3 box cage: the centre face of each side has four regular corners, so it is an
// exact patch at depth 0.
const segBox = () => createCage({ box: { size: [30, 30, 30], segs: [3, 3, 3] } }).snapshot();
const box20 = (segs = [3, 3, 3]) => createCage({ box: { size: [20, 20, 20], segs } });

let handCache;
const handResult = () => (handCache ??= subdivPatches(handSnapshot()));

// ---- the surface ---------------------------------------------------------------------------

test("a patch with no star point lies on the limit surface", () => {
  const snap = segBox();
  const { patches } = subdivPatches(snap, { maxDepth: 2 });
  const exact = patches.filter((p) => !p.fitted);
  expect(exact.length).toBeGreaterThan(0);
  const limit = subdivide(snap, 5);
  for (const p of exact.slice(0, 20)) {
    for (const [u, v] of [[0, 0], [0.5, 0.5], [1, 0.25]]) {
      expect(distanceToMesh(evalPatch(p.net, u, v).point, limit)).toBeLessThan(0.02); // level-5 facet error
    }
  }
});

test("patch corners of a fitted patch are the limit points of its cage corners", () => {
  const snap = createCage({ box: { size: [20, 20, 20] } }).snapshot();
  const { patches } = subdivPatches(snap, { maxDepth: 0 });
  const limit = subdivide(snap, 1); // cage points keep indices 0..7 and sit at their limit positions
  expect(patches).toHaveLength(6);
  expect(patches.every((p) => p.fitted && p.depth === 0)).toBe(true);
  expect(patches.map((p) => p.face)).toEqual([0, 1, 2, 3, 4, 5]);
  for (const [f, p] of patches.entries()) {
    for (const [k, [u, v]] of [[0, 0], [1, 0], [1, 1], [0, 1]].entries()) {
      const corner = evalPatch(p.net, u, v).point;
      const c = snap.faces[f][k];
      for (let a = 0; a < 3; a++) expect(corner[a]).toBeCloseTo(limit.positions[3 * c + a], 9);
    }
  }
});

test("a net is 48 numbers, and evalPatch gives its corners and a unit normal", () => {
  const { patches } = subdivPatches(segBox(), { maxDepth: 0 });
  for (const { net } of patches) {
    expect(net).toBeInstanceOf(Float64Array);
    expect(net).toHaveLength(48);
    expect(evalPatch(net, 1, 1).point).toEqual([net[45], net[46], net[47]]);
    const { normal } = evalPatch(net, 0.3, 0.6);
    expect(Math.hypot(...normal)).toBeCloseTo(1, 12);
  }
});

test("normals point outward", () => {
  for (const snap of [createCage({ box: { size: [20, 20, 20] } }).snapshot(), segBox()]) {
    const { patches } = subdivPatches(snap);
    for (const p of patches) {
      for (const [u, v] of [[0.5, 0.5], [0, 0], [1, 1]]) {
        const { point, normal } = evalPatch(p.net, u, v);
        expect(point[0] * normal[0] + point[1] * normal[1] + point[2] * normal[2]).toBeGreaterThan(0);
      }
    }
  }
});

test("a box cage meets 0.05 mm and 1 degree", () => {
  const out = subdivPatches(createCage({ box: { size: [20, 20, 20] } }).snapshot());
  expect(out.met).toBe(true);
  expect(out.creases).toBe(false);
  expect(out.distance).toBeLessThanOrEqual(0.05);
  expect(out.tangentDeg).toBeLessThanOrEqual(EXACT_TANGENT_DEG);
  expect(out.depth).toBeGreaterThan(0);
  expect(out.patches.every((p) => p.depth <= out.depth)).toBe(true);
});

test("the depth is the smallest that meets both numbers", () => {
  const snap = createCage({ box: { size: [20, 20, 20] } }).snapshot();
  const out = subdivPatches(snap);
  const shallower = subdivPatches(snap, { maxDepth: out.depth - 1 });
  expect(shallower.met).toBe(false);
  expect(shallower.depth).toBe(out.depth - 1);
});

test("the cage hand meets 0.05 mm and 1 degree, refining only round star points", () => {
  const out = handResult();
  expect(out.met).toBe(true);
  expect(out.distance).toBeLessThanOrEqual(0.05);
  expect(out.tangentDeg).toBeLessThanOrEqual(EXACT_TANGENT_DEG);
  expect(out.depth).toBeLessThanOrEqual(MAX_EXACT_DEPTH);
  expect(out.patches.length).toBeLessThan(6000);   // uniform depth 5 would be 378,880
  // Fitted patches only at the depth used, and each around a star point; exact ones above.
  expect(out.patches.filter((p) => p.fitted).every((p) => p.depth === out.depth)).toBe(true);
  expect(out.patches.some((p) => !p.fitted && p.depth === 0)).toBe(true);
});

test("a depth limit that is too low is reported, not thrown", () => {
  const out = subdivPatches(handSnapshot(), { maxDepth: 0 });
  expect(out.met).toBe(false);
  expect(out.depth).toBe(0);
  expect(out.patches).toHaveLength(370);
  expect(out.tangentDeg).toBeGreaterThan(1);
});

test("shared edges of neighbouring patches are the same curve", () => {
  const out = handResult();
  // The hand's result has large exact patches beside small ones (T-junctions).
  expect(new Set(out.patches.map((p) => p.depth)).size).toBeGreaterThan(1);
  expect(worstEdgeGap(out.patches)).toBeLessThan(1e-6);
  const box = subdivPatches(createCage({ box: { size: [20, 20, 20] } }).snapshot()).patches;
  expect(worstEdgeGap(box)).toBeLessThan(1e-6);
  // The check sees a gap: one edge point moved by 1 micron is found.
  const moved = box.map((p, i) => (i === 7 ? { ...p, net: p.net.map((x, k) => (k === 3 * 4 ? x + 1e-3 : x)) } : p));
  expect(worstEdgeGap(moved)).toBeGreaterThan(1e-5);
});

test("a mirror cage and a posed cage give patches for the snapshot as posed", () => {
  // The whale: a mirrored cage, extruded on both halves.
  const ws = whaleCage({ cage }, whale.defaults).snapshot();
  const w = subdivPatches(ws);
  expect(w.met).toBe(true);
  expect(w.patches.length).toBeGreaterThan(0);
  const centres = w.patches.map((p) => evalPatch(p.net, 0.5, 0.5).point);
  expect(centres.some((q) => q[1] > 1)).toBe(true);
  expect(centres.some((q) => q[1] < -1)).toBe(true);
  const wl = subdivide(ws, 5);
  for (const p of w.patches.filter((_, i) => i % 97 === 0)) expect(distanceToMesh(evalPatch(p.net, 0.5, 0.5).point, wl)).toBeLessThan(0.05);

  // The hand posed to a fist: patches follow the posed points, not the rest ones.
  const fist = { ...Object.fromEntries(["index", "middle", "ring", "pinky"].flatMap((f) => [[`${f}Knuckle`, 90], [`${f}Curl`, 100]])) };
  const ps = handSnapshot(fist);
  const rest = handSnapshot();
  expect(ps.faces).toEqual(rest.faces);
  expect(ps.points).not.toEqual(rest.points);
  const posed = subdivPatches(ps);
  expect(posed.met).toBe(true);
  expect(posed.patches.length).toBeGreaterThan(0);
  const pl = subdivide(ps, 5), rl = subdivide(rest, 5);
  const sample = posed.patches.filter((_, i) => i % 211 === 0).map((p) => evalPatch(p.net, 0.5, 0.5).point);
  for (const q of sample) expect(distanceToMesh(q, pl)).toBeLessThan(0.05);
  expect(Math.max(...sample.map((q) => distanceToMesh(q, rl)))).toBeGreaterThan(1);
});

// ---- creases -------------------------------------------------------------------------------

test("a creased box meets tolerance and both sides share the crease curve", () => {
  // A closed loop: every edge round the top side, so the cube's four top corners are
  // valence-3 points on two creases.
  const c = box20();
  c.crease(c.snapshot().ids.filter((id) => id.startsWith("+z:")));
  const snap = c.snapshot();
  const out = subdivPatches(snap);
  expect(out.creases).toBe(true);
  expect(out.met).toBe(true);
  expect(out.distance).toBeLessThanOrEqual(0.05);
  expect(out.tangentDeg).toBeLessThanOrEqual(EXACT_TANGENT_DEG);
  expect(worstEdgeGap(out.patches)).toBeLessThan(1e-6);
  // The crease is sharp: midway along the front edge the top's patches meet the front's
  // at a right angle (far over 1 degree), and the tangent bar does not count it.
  const near = (prefix, keep) => out.patches.filter((p) => snap.ids[p.face].startsWith(prefix))
    .map((p) => evalPatch(p.net, 0.5, 0.5)).filter(({ point }) => Math.abs(point[0]) < 4 && keep(point));
  const edgeTop = near("+z:", (q) => q[1] < -6);
  const edgeSide = near("-y:", (q) => q[2] > 6);
  expect(edgeTop.length).toBeGreaterThan(0);
  expect(edgeSide.length).toBeGreaterThan(0);
  expect(edgeTop.every(({ normal }) => normal[2] > 0.9)).toBe(true);
  expect(edgeSide.every(({ normal }) => normal[1] < -0.9)).toBe(true);
});

test("an open crease run meets tolerance and shares its curve", () => {
  // Three of five segments along the rounded top-front edge: both ends are valence-4
  // points on one sharp edge, where the crease fades out.
  const c = box20([5, 3, 3]);
  c.crease(["+z:1,0", "+z:2,0", "+z:3,0"], ["-y:1,2", "-y:2,2", "-y:3,2"]);
  const out = subdivPatches(c.snapshot());
  expect(out.creases).toBe(true);
  expect(out.met).toBe(true);
  expect(worstEdgeGap(out.patches)).toBeLessThan(1e-6);
  // Against the same cage with no crease: the crease changes the patches.
  const plain = subdivPatches(box20([5, 3, 3]).snapshot());
  expect(plain.creases).toBe(false);
  expect(out.patches.length).not.toBe(plain.patches.length);
});

test("a crease that ends at a star point is reported, never thrown, with no gap", () => {
  // Along the top-front edge from the cube corner (valence 3) two of three segments: one
  // end at the star point, the other at a valence-4 point.
  const snap = withCreases(box20().snapshot(), [[[-10, -10, 10], [-10 / 3, -10, 10]], [[-10 / 3, -10, 10], [10 / 3, -10, 10]]]);
  const out = subdivPatches(snap);
  expect(out.creases).toBe(true);
  expect(out.met).toBe(out.distance <= 0.05 && out.tangentDeg <= EXACT_TANGENT_DEG);
  expect(out.met).toBe(true);
  expect(worstEdgeGap(out.patches)).toBeLessThan(1e-6);
});

test("a crease through a valence-5 point is reported, never thrown, with no gap", () => {
  // Extruding the top's middle face makes its four base corners valence 5; the crease runs
  // straight across the top through two of them, from the front edge to the back.
  const c = box20();
  c.extrude("+z:1,1", { by: 5 });
  const x = -10 / 3, q = 10 / 3;
  const snap = withCreases(c.snapshot(), [[[x, -10, 10], [x, -q, 10]], [[x, -q, 10], [x, q, 10]], [[x, q, 10], [x, 10, 10]]]);
  const out = subdivPatches(snap);
  expect(out.creases).toBe(true);
  expect(out.met).toBe(out.distance <= 0.05 && out.tangentDeg <= EXACT_TANGENT_DEG);
  expect(worstEdgeGap(out.patches)).toBeLessThan(1e-6);
  // Measured: the distance is met (0.008 mm), but the tangent break at the valence-5 crease
  // points falls only about 0.75x per depth (17 degrees at depth 2, 7.1 at depth 5), where
  // a smooth star point's halves. The fitted masks there are the smooth ones, not the true
  // tangent plane of a crease point with three faces on one side. So it is reported unmet
  // at the deepest depth, which the export turns into a warning. A fix flips this to met.
  expect(out.distance).toBeLessThanOrEqual(0.05);
  expect(out.met).toBe(false);
  expect(out.depth).toBe(MAX_EXACT_DEPTH);
  expect(out.tangentDeg).toBeGreaterThan(EXACT_TANGENT_DEG);
});

// ---- limits and refusals -------------------------------------------------------------------

test("the limits are the documented values", () => {
  expect(EXACT_TANGENT_DEG).toBe(1);
  expect(MAX_EXACT_DEPTH).toBe(5);
  expect(MAX_EXACT_PATCHES).toBe(20_000);
});

// A closed quad cage on which every face touches two irregular points: an icosphere whose
// triangles are each split into three quads (a centre point of valence 3, the sphere's
// points of valence 5 or 6, the edge midpoints of valence 4). Each depth keeps two fitted
// patches per cage face and adds three patches per fitted one, so the patch count climbs
// fast: 960 faces reach the patch cap after depth 3.
function splitIcosphere(splits, r = 20) {
  const t = (1 + Math.sqrt(5)) / 2;
  let pts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let tris = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const onSphere = (p) => { const l = Math.hypot(...p); return p.map((x) => (x * r) / l); };
  pts = pts.map(onSphere);
  const midpointOf = (cache, a, b) => {
    const key = Math.min(a, b) * 1e6 + Math.max(a, b);
    if (!cache.has(key)) { cache.set(key, pts.length); pts.push(onSphere(pts[a].map((x, i) => (x + pts[b][i]) / 2))); }
    return cache.get(key);
  };
  for (let s = 0; s < splits; s++) {
    const cache = new Map();
    tris = tris.flatMap(([a, b, c]) => {
      const ab = midpointOf(cache, a, b), bc = midpointOf(cache, b, c), ca = midpointOf(cache, c, a);
      return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]];
    });
  }
  const cache = new Map(), faces = [];
  for (const [a, b, c] of tris) {
    const ab = midpointOf(cache, a, b), bc = midpointOf(cache, b, c), ca = midpointOf(cache, c, a);
    const centre = pts.length;
    pts.push(onSphere([0, 1, 2].map((i) => (pts[a][i] + pts[b][i] + pts[c][i]) / 3)));
    faces.push([a, ab, centre, ca], [b, bc, centre, ab], [c, ca, centre, bc]);
  }
  return { points: pts, faces };
}

test("a large cage is refined no deeper than its memory allows", () => {
  // 1,944 faces: level 5 would be 2 million quads, past 750,000 (half the print triangle
  // limit), so the reference and the depth stop at level 4. An unmeetable tangent bar
  // makes the search run to the deepest depth allowed.
  const big = subdivPatches(box20([18, 18, 18]).snapshot(), { tangentDeg: 1e-4 });
  expect(big.met).toBe(false);
  expect(big.depth).toBe(4);
  expect(big.stopped).toBe("size");
  expect(big.missed).toEqual({ distance: false, tangent: true });
  // 726 faces: level 5 is 743,424 quads, within the cap, so depth 5 is reached.
  const under = subdivPatches(box20([11, 11, 11]).snapshot(), { tangentDeg: 1e-4 });
  expect(under.depth).toBe(MAX_EXACT_DEPTH);
  expect(under.stopped).toBe("depth");
}, 120000);

test("a depth limit, the patch cap and success each say why refinement stopped", () => {
  const met = subdivPatches(createCage({ box: { size: [20, 20, 20] } }).snapshot());
  expect(met.met).toBe(true);
  expect(met.stopped).toBeNull();
  expect(met.missed).toEqual({ distance: false, tangent: false });
  const shallow = subdivPatches(handSnapshot(), { maxDepth: 0 });
  expect(shallow.stopped).toBe("depth");
  expect(shallow.missed.tangent).toBe(true);
  const ico = splitIcosphere(2);
  expect(ico.faces).toHaveLength(960);
  const capped = subdivPatches(ico, { tangentDeg: 1e-4 });
  expect(capped.met).toBe(false);
  expect(capped.stopped).toBe("patches");
  expect(capped.depth).toBeLessThan(MAX_EXACT_DEPTH - 1);   // 960 faces may go to depth 4
  expect(capped.patches.length).toBeLessThanOrEqual(MAX_EXACT_PATCHES);
}, 120000);

test("bad options and bad snapshots throw subdiv: errors", () => {
  const snap = segBox();
  expect(() => subdivPatches(snap, { maxDepth: 6 })).toThrow(/^subdiv: /);
  expect(() => subdivPatches(snap, { maxDepth: -1 })).toThrow(/^subdiv: /);
  expect(() => subdivPatches(snap, { maxDepth: 1.5 })).toThrow(/^subdiv: /);
  expect(() => subdivPatches(snap, { tolerance: 0 })).toThrow(/^subdiv: /);
  expect(() => subdivPatches(snap, { tangentDeg: "1" })).toThrow(/^subdiv: /);
  expect(() => subdivPatches({ points: [], faces: [] })).toThrow(/^subdiv: /);
  expect(() => evalPatch(new Float64Array(12), 0, 0)).toThrow(/^subdiv: /);
});
