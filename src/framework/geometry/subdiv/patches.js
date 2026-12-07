// The subdivision surface as bicubic Bézier patches, for writing a k.subdiv body to STEP
// as exact faces (docs/superpowers/specs/2026-12-06-subdiv-step-brep-design.md, "The
// surface"). Plain JavaScript, no kernel: a later step turns each net into a face.
//
// A Catmull-Clark surface is a uniform bicubic B-spline wherever a face's four corners
// each have four faces, so such a face's patch is exact. A run of creases along a row of
// such points is the edge of a B-spline too (a reflected "ghost" row), so a face beside
// it is also exact. Every other face touches an irregular point: a star point (valence
// other than 4), the end or turn of a crease, or a point on three or more creases. Such a
// face is replaced by its four Catmull-Clark children, down to a depth, and the faces
// still touching the point there get a fitted patch (Loop-Schaefer masks, the edge points
// at a smooth star point moved into its true tangent plane). Only the faces round
// irregular points are refined, so a large exact patch may border two small ones; they
// share the edge exactly (the same B-spline), so nothing is split to match (the Task 1
// spike sewed such T-junctions to a closed solid with no remedy).
//
// Every irregular point is a cage point (subdivision adds only valence-4 points, and a
// crease's halves stay sharp), so a fitted patch always touches a cage point and borders
// only patches of its own depth.

import { fromSnapshot, step, subdivide, SUBDIV_TOLERANCE, SUBDIV_MAX_TRIANGLES } from "./surface.js";

// The tangent break allowed across a patch edge that is not a crease: about what a CAD
// tool treats as tangent (Rhino's default). Confirmed in the spec (2026-12-06).
export const EXACT_TANGENT_DEG = 1;
// The deepest refinement round an irregular point. The cage hand at rest needs 4 for 1
// degree (0.83 degrees, 2,149 patches); posed to a fist it needs 5 (0.73 degrees).
export const MAX_EXACT_DEPTH = 5;
// The most patches a depth may produce: a bound on the faces written, so on the sewing
// time and the STEP file's size, not on memory (deepestLevel below bounds that). Each
// step adds three patches per fitted one (the cage hand: 2,149 at depth 4, 2,653 at depth
// 5; OCCT sewed about 0.33 ms a patch in the spike).
export const MAX_EXACT_PATCHES = 20_000;

// The mesh distances are measured against: subdivide's finest level. Its own chord error
// (about 0.02 mm on the cage hand) is the floor of the measured distance.
const REFERENCE_LEVEL = 5;
// The most quads a uniform level may hold, half the print triangle limit (750,000): the
// bound on memory. The search builds every uniform level down to its depth and the
// reference level besides, each F x 4^L quads for F cage faces; uncapped, a 1,944-face
// cage peaked at 827 MB at depth 5, capped at 270 MB. Cages up to 732 faces keep level 5.
const MAX_LEVEL_QUADS = SUBDIV_MAX_TRIANGLES.print / 2;
// The deepest level (0 .. REFERENCE_LEVEL) whose F x 4^L quads stay within MAX_LEVEL_QUADS.
function deepestLevel(F) {
  let L = 0;
  while (L < REFERENCE_LEVEL && F * 4 ** (L + 1) <= MAX_LEVEL_QUADS) L++;
  return L;
}
// Samples per fitted patch for the distance (a 5 x 5 grid), and per level-`depth` edge
// for the tangent break.
const DISTANCE_GRID = 5;
const EDGE_SAMPLES = 5;

const fail = (msg) => { throw new Error(`subdiv: ${msg}`); };

// ---- a level's topology ------------------------------------------------------------------
// A half-edge is a face corner q = 4f + k: it runs from corner k of face f to corner k + 1.
// surface.js's meshes give faceVerts, faceEdges, edgeVerts, edgeFaces and (with creases)
// sharp; annotate adds each point's valence, sharp-edge count and one half-edge leaving it.

function annotate(m) {
  const { V, F, E, faceVerts, edgeVerts, sharp } = m;
  m.valence = new Uint32Array(V);
  m.sharpCount = new Uint8Array(V);
  for (let e = 0; e < E; e++) {
    const a = edgeVerts[2 * e], b = edgeVerts[2 * e + 1];
    m.valence[a]++; m.valence[b]++;
    if (sharp?.[e]) { m.sharpCount[a]++; m.sharpCount[b]++; }
  }
  m.leaving = new Int32Array(V).fill(-1);
  for (let q = 4 * F - 1; q >= 0; q--) m.leaving[faceVerts[q]] = q;
  m.limitCache = new Map();
  m.normalCache = new Map();
  return m;
}

// The corner n steps on from q in q's face.
const corner = (q, n) => (q & ~3) | ((q + n) & 3);
const head = (m, q) => m.faceVerts[corner(q, 1)];
// The same edge run the other way, in the other face.
function twin(m, q) {
  const e = m.faceEdges[q];
  for (let s = 0; s < 2; s++) {
    const g = m.edgeFaces[2 * e + s];
    for (let k = 0; k < 4; k++) if (4 * g + k !== q && m.faceEdges[4 * g + k] === e) return 4 * g + k;
  }
  return fail("the cage is not a closed surface");
}
// The next half-edge leaving q's start point: the twin of the one arriving there in q's face.
const turn = (m, q) => twin(m, corner(q, 3));

// The edge from a to b (a's neighbour), or -1.
function edgeBetween(m, a, b) {
  let q = m.leaving[a];
  for (let i = 0; i < m.valence[a]; i++, q = turn(m, q)) if (head(m, q) === b) return m.faceEdges[q];
  return -1;
}

// The ring round v in order: each half-edge leaving it, its far end, the far corner of
// its face (the diagonal) and whether the edge is sharp.
function ringOf(m, v) {
  const out = { ends: [], diagonals: [], sharpEnds: [] };
  let q = m.leaving[v];
  for (let i = 0; i < m.valence[v]; i++, q = turn(m, q)) {
    const w = head(m, q);
    out.ends.push(w);
    out.diagonals.push(m.faceVerts[corner(q, 2)]);
    if (m.sharp?.[m.faceEdges[q]]) out.sharpEnds.push(w);
  }
  return out;
}

// ---- exact patches -----------------------------------------------------------------------

// The 4 x 4 points round face f, g[4 * i + j], i along corner 0 → 1 and j along 0 → 3, the
// face's corners at i, j in 1..2; null when a corner's valence is not 4. Only the corners
// need valence 4: the outer twelve may be star points.
function gridOf(m, f) {
  const fv = m.faceVerts, q = 4 * f;
  for (let k = 0; k < 4; k++) if (m.valence[fv[q + k]] !== 4) return null;
  const at = (r, n) => fv[corner(r, n)];
  // t_k: face f's edge k run the other way; its face's other two corners are the next row out.
  const t0 = twin(m, q), t1 = twin(m, q + 1), t2 = twin(m, q + 2), t3 = twin(m, q + 3);
  const g = new Int32Array(16);
  g[5] = fv[q]; g[9] = fv[q + 1]; g[10] = fv[q + 2]; g[6] = fv[q + 3];
  g[4] = at(t0, 2); g[8] = at(t0, 3);
  g[13] = at(t1, 2); g[14] = at(t1, 3);
  g[11] = at(t2, 2); g[7] = at(t2, 3);
  g[2] = at(t3, 2); g[1] = at(t3, 3);
  // The four outer corners: across the edge from each row-out point back to its corner.
  g[0] = at(twin(m, corner(t3, 3)), 2);
  g[12] = at(twin(m, corner(t0, 3)), 2);
  g[15] = at(twin(m, corner(t1, 3)), 2);
  g[3] = at(twin(m, corner(t2, 3)), 2);
  return g;
}

// Face f as an exact patch: { g, ghost } with ghost bits 1 (row j = 0), 2 (j = 3), 4 (i = 0)
// and 8 (i = 3) for rows reflected across a crease; null when it touches an irregular point.
// With creases, look at the twelve edges at the face's corners: rows j = 1, 2 and columns
// i = 1, 2. A row or column must be all sharp or all smooth (part of one is a crease's end
// or turn), and a sharp row with a sharp column is a crease corner. Sharp edges not at the
// face's corners do not change its surface.
function classify(m, f) {
  const g = gridOf(m, f);
  if (!g) return null;
  if (!m.sharp) return { g, ghost: 0 };
  const sharp = (a, b) => m.sharp[edgeBetween(m, g[a], g[b])] === 1;
  let ghost = 0, rows = 0, cols = 0;
  for (const j of [1, 2]) {
    const n = [0, 1, 2].filter((i) => sharp(4 * i + j, 4 * (i + 1) + j)).length;
    if (n === 3) { ghost |= j === 1 ? 1 : 2; rows++; } else if (n) return null;
  }
  for (const i of [1, 2]) {
    const n = [0, 1, 2].filter((j) => sharp(4 * i + j, 4 * i + j + 1)).length;
    if (n === 3) { ghost |= i === 1 ? 4 : 8; cols++; } else if (n) return null;
  }
  return rows && cols ? null : { g, ghost };
}

// The uniform B-spline to Bézier basis change, one axis: b = M Q M^T.
const M = [[1, 4, 1, 0], [0, 4, 2, 0], [0, 2, 4, 0], [0, 1, 4, 1]].map((r) => r.map((x) => x / 6));

function exactPatch(m, { g, ghost }) {
  const Q = new Float64Array(48);
  for (let k = 0; k < 16; k++) for (let c = 0; c < 3; c++) Q[3 * k + c] = m.pos[3 * g[k] + c];
  // A crease row is the B-spline's end: reflect the row inside it through it (2 p - q).
  const reflect = (to, at, from) => { for (let c = 0; c < 3; c++) Q[3 * to + c] = 2 * Q[3 * at + c] - Q[3 * from + c]; };
  for (let s = 0; s < 4; s++) {
    if (ghost & 1) reflect(4 * s, 4 * s + 1, 4 * s + 2);
    if (ghost & 2) reflect(4 * s + 3, 4 * s + 2, 4 * s + 1);
    if (ghost & 4) reflect(s, 4 + s, 8 + s);
    if (ghost & 8) reflect(12 + s, 8 + s, 4 + s);
  }
  const net = new Float64Array(48);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let a = 0; a < 4; a++) {
    if (!M[i][a]) continue;
    for (let b = 0; b < 4; b++) {
      const w = M[i][a] * M[j][b];
      if (!w) continue;
      for (let c = 0; c < 3; c++) net[3 * (4 * i + j) + c] += w * Q[3 * (4 * a + b) + c];
    }
  }
  return net;
}

// ---- fitted patches (Loop-Schaefer) ------------------------------------------------------

const point = (m, v) => [m.pos[3 * v], m.pos[3 * v + 1], m.pos[3 * v + 2]];
const addTo = (acc, m, v, w) => { acc[0] += m.pos[3 * v] * w; acc[1] += m.pos[3 * v + 1] * w; acc[2] += m.pos[3 * v + 2] * w; };

// v's limit point: surface.js's limit rule (on 3+ creases it stays put, on 2 it follows
// the crease curve, else the smooth mask).
function limitAt(m, v) {
  let L = m.limitCache.get(v);
  if (L) return L;
  const { ends, diagonals, sharpEnds } = ringOf(m, v);
  if (sharpEnds.length >= 3) L = point(m, v);
  else if (sharpEnds.length === 2) {
    L = [0, 0, 0];
    addTo(L, m, v, 4 / 6); addTo(L, m, sharpEnds[0], 1 / 6); addTo(L, m, sharpEnds[1], 1 / 6);
  } else {
    const n = ends.length, s = 1 / (n * (n + 5));
    L = [0, 0, 0];
    addTo(L, m, v, n * n * s);
    for (const e of ends) addTo(L, m, e, 4 * s);
    for (const d of diagonals) addTo(L, m, d, s);
  }
  m.limitCache.set(v, L);
  return L;
}

// The limit normal at a smooth star point (the Catmull-Clark tangent masks), else null:
// only there are edge points moved into the tangent plane. Its sign does not matter.
function starNormal(m, v) {
  if (m.normalCache.has(v)) return m.normalCache.get(v);
  let N = null;
  const n = m.valence[v];
  if (n !== 4 && m.sharpCount[v] === 0) {
    const { ends, diagonals } = ringOf(m, v);
    const A = 1 + Math.cos(2 * Math.PI / n) + Math.cos(Math.PI / n) * Math.sqrt(2 * (9 + Math.cos(2 * Math.PI / n)));
    const t1 = [0, 0, 0], t2 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const a = 2 * Math.PI * i / n, b = 2 * Math.PI * (i + 1) / n;
      addTo(t1, m, ends[i], A * Math.cos(a)); addTo(t1, m, diagonals[i], Math.cos(a) + Math.cos(b));
      addTo(t2, m, ends[i], A * Math.sin(a)); addTo(t2, m, diagonals[i], Math.sin(a) + Math.sin(b));
    }
    const c = cross(t1, t2), l = Math.hypot(c[0], c[1], c[2]);
    if (l > 0) N = [c[0] / l, c[1] / l, c[2] / l];
  }
  m.normalCache.set(v, N);
  return N;
}

// The Bézier edge point next to v on half-edge q (v → w). Both faces of the edge call this
// with the same q, so they get the same numbers and share the edge exactly.
function edgePoint(m, q) {
  const v = m.faceVerts[q], w = head(m, q);
  if (m.sharp?.[m.faceEdges[q]] && m.sharpCount[v] >= 2) {
    const p = [0, 0, 0];   // the crease curve's own Bézier point
    addTo(p, m, v, 2 / 3); addTo(p, m, w, 1 / 3);
    return p;
  }
  const n = m.valence[v], t = twin(m, q), s = 1 / (2 * n + 10);
  const p = [0, 0, 0];
  addTo(p, m, v, 2 * n * s); addTo(p, m, w, 4 * s);
  addTo(p, m, m.faceVerts[corner(q, 3)], 2 * s); addTo(p, m, m.faceVerts[corner(q, 2)], s);
  addTo(p, m, m.faceVerts[corner(t, 2)], 2 * s); addTo(p, m, m.faceVerts[corner(t, 3)], s);
  // Into the tangent plane at a smooth star point: this halves the tangent break there.
  const N = starNormal(m, v);
  if (!N) return p;
  const L = limitAt(m, v);
  const d = (p[0] - L[0]) * N[0] + (p[1] - L[1]) * N[1] + (p[2] - L[2]) * N[2];
  return [p[0] - d * N[0], p[1] - d * N[1], p[2] - d * N[2]];
}

// The interior point next to corner v, from v, its two face neighbours a, b and the
// opposite corner c.
function interiorPoint(m, v, a, b, c) {
  const n = m.valence[v], s = 1 / (n + 5), p = [0, 0, 0];
  addTo(p, m, v, n * s); addTo(p, m, a, 2 * s); addTo(p, m, b, 2 * s); addTo(p, m, c, s);
  return p;
}

function fittedPatch(m, f) {
  const q = 4 * f, fv = m.faceVerts;
  const [v0, v1, v2, v3] = [fv[q], fv[q + 1], fv[q + 2], fv[q + 3]];
  const net = new Float64Array(48);
  const put = (i, j, p) => net.set(p, 3 * (4 * i + j));
  put(0, 0, limitAt(m, v0)); put(3, 0, limitAt(m, v1)); put(3, 3, limitAt(m, v2)); put(0, 3, limitAt(m, v3));
  put(1, 0, edgePoint(m, q)); put(2, 0, edgePoint(m, twin(m, q)));
  put(3, 1, edgePoint(m, q + 1)); put(3, 2, edgePoint(m, twin(m, q + 1)));
  put(2, 3, edgePoint(m, q + 2)); put(1, 3, edgePoint(m, twin(m, q + 2)));
  put(0, 2, edgePoint(m, q + 3)); put(0, 1, edgePoint(m, twin(m, q + 3)));
  put(1, 1, interiorPoint(m, v0, v1, v3, v2)); put(2, 1, interiorPoint(m, v1, v0, v2, v3));
  put(2, 2, interiorPoint(m, v2, v1, v3, v0)); put(1, 2, interiorPoint(m, v3, v0, v2, v1));
  return net;
}

// ---- evaluation --------------------------------------------------------------------------

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const bern = (t) => { const s = 1 - t; return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t]; };
const dbern = (t) => { const s = 1 - t; return [-3 * s * s, 3 * s * s - 6 * t * s, 6 * t * s - 3 * t * t, 3 * t * t]; };

function combine(net, bu, bv) {
  const o = [0, 0, 0];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const w = bu[i] * bv[j], k = 3 * (4 * i + j);
    o[0] += net[k] * w; o[1] += net[k + 1] * w; o[2] += net[k + 2] * w;
  }
  return o;
}

// du x dv at (u, v), not normalized.
const rawNormal = (net, u, v) => cross(combine(net, dbern(u), bern(v)), combine(net, bern(u), dbern(v)));

/** Evaluate a net: the point and unit normal at (u, v) in [0, 1]. */
export function evalPatch(net, u, v) {
  if (!(net?.length === 48)) fail("a patch net is 48 numbers");
  let n = rawNormal(net, u, v), l = Math.hypot(n[0], n[1], n[2]);
  // A patch may be degenerate at a corner (a cube corner on a crease loop, where the limit
  // surface itself has two antiparallel edge tangents): take the normal a step inside.
  if (!(l > 1e-12)) { n = rawNormal(net, u + (0.5 - u) * 1e-6, v + (0.5 - v) * 1e-6); l = Math.hypot(n[0], n[1], n[2]); }
  return { point: combine(net, bern(u), bern(v)), normal: l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0] };
}

// ---- layout ------------------------------------------------------------------------------

// Every patch at refinement depth `depth`: each cage face, exact when it can be, else its
// four children, until `depth`, where a face still touching an irregular point is fitted.
// In cage face order, a face's children in child order (child k at the face's corner k).
function layout(levels, depth) {
  const out = [];
  const visit = (L, f) => {
    const m = levels[L], c = classify(m, f);
    if (c) out.push({ L, f, net: exactPatch(m, c), fitted: false });
    else if (L === depth) out.push({ L, f, net: fittedPatch(m, f), fitted: true });
    else for (let k = 0; k < 4; k++) visit(L + 1, 4 * f + k);
  };
  for (let f = 0; f < levels[0].F; f++) visit(0, f);
  return out;
}

// ---- measurement -------------------------------------------------------------------------

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];

// The largest normal angle (degrees) across a patch edge that is not a crease. Walks the
// level-`depth` edges whose two faces lie in different patches (so a large patch beside
// small ones is compared along each small one), EDGE_SAMPLES points each, mapping each
// point up into its patch's own (u, v).
function tangentBreak(levels, depth, patches) {
  const m = levels[depth];
  const owner = new Int32Array(m.F);
  patches.forEach(({ L, f }, i) => {
    const sh = 2 * (depth - L);
    for (let q = f << sh, end = (f + 1) << sh; q < end; q++) owner[q] = i;
  });
  // (s, t) of a level-`depth` face q in its level-L ancestor: child k covers the quarter at
  // the parent's corner k, its own corners 0, 1, 3 at that corner and the two edge midpoints.
  const mapUp = (q, s, t, L) => {
    for (let l = depth; l > L; l--, q >>= 2) {
      const k = q & 3, a = CORNERS[k], b = CORNERS[(k + 1) & 3], c = CORNERS[(k + 3) & 3];
      const s2 = a[0] + s * (b[0] - a[0]) / 2 + t * (c[0] - a[0]) / 2;
      t = a[1] + s * (b[1] - a[1]) / 2 + t * (c[1] - a[1]) / 2;
      s = s2;
    }
    return [s, t];
  };
  // The point at fraction x along edge e, from e's first end, in face q's (s, t).
  const onEdge = (q, e, x) => {
    let k = 0;
    while (m.faceEdges[4 * q + k] !== e) k++;
    if (m.faceVerts[4 * q + k] !== m.edgeVerts[2 * e]) x = 1 - x;
    const a = CORNERS[k], b = CORNERS[(k + 1) & 3];
    return [a[0] + x * (b[0] - a[0]), a[1] + x * (b[1] - a[1])];
  };
  let worst = 0;
  for (let e = 0; e < m.E; e++) {
    if (m.sharp?.[e]) continue;
    const q0 = m.edgeFaces[2 * e], q1 = m.edgeFaces[2 * e + 1];
    const p0 = patches[owner[q0]], p1 = patches[owner[q1]];
    if (p0 === p1) continue;
    for (let s = 0; s < EDGE_SAMPLES; s++) {
      const x = (s + 0.5) / EDGE_SAMPLES;
      const n0 = evalPatch(p0.net, ...mapUp(q0, ...onEdge(q0, e, x), p0.L)).normal;
      const n1 = evalPatch(p1.net, ...mapUp(q1, ...onEdge(q1, e, x), p1.L)).normal;
      const d = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      // A flipped normal counts as the large angle it is; NaN poisons the result (unmet).
      const deg = Math.acos(Math.min(1, Math.max(-1, d))) * 180 / Math.PI;
      if (!(deg <= worst)) worst = deg;
    }
  }
  return worst;
}

// Squared distance from (px, py, pz) to the triangle at T[o .. o + 8] (Ericson's
// closest-point regions), with no allocation: the hand asks it millions of times.
function pointTriangle2(px, py, pz, T, o) {
  const ax = T[o], ay = T[o + 1], az = T[o + 2];
  const abx = T[o + 3] - ax, aby = T[o + 4] - ay, abz = T[o + 5] - az;
  const acx = T[o + 6] - ax, acy = T[o + 7] - ay, acz = T[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let s, t;
  if (d1 <= 0 && d2 <= 0) { s = 0; t = 0; } else {
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) { s = 1; t = 0; }
    else if (d6 >= 0 && d5 <= d6) { s = 0; t = 1; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) { s = d1 / (d1 - d3); t = 0; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { s = 0; t = d2 / (d2 - d6); }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { t = (d4 - d3) / (d4 - d3 + (d5 - d6)); s = 1 - t; }
    else { const den = 1 / (va + vb + vc); s = vb * den; t = vc * den; }
  }
  const dx = apx - s * abx - t * acx, dy = apy - s * aby - t * acy, dz = apz - s * abz - t * acz;
  return dx * dx + dy * dy + dz * dz;
}

// The reference mesh's triangles in the given cage faces, in a uniform grid of cells about
// two triangles across, and the exact distance from a point to them: search shells of
// cells outward from the point's until the best distance found is within the searched
// cube (anything outside it is at least r cells away).
function referenceSearch(ref, faces) {
  const { positions: P, indices: I, triFace } = ref;
  const tris = [];
  for (let t = 0; t < triFace.length; t++) if (faces.has(triFace[t])) tris.push(t);
  const T = new Float64Array(9 * tris.length);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let edge = 0;
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) {
      const x = P[3 * I[3 * t + k] + c];
      T[9 * i + 3 * k + c] = x;
      lo[c] = Math.min(lo[c], x); hi[c] = Math.max(hi[c], x);
    }
    edge += Math.hypot(T[9 * i + 3] - T[9 * i], T[9 * i + 4] - T[9 * i + 1], T[9 * i + 5] - T[9 * i + 2]);
  });
  const cell = Math.max(2 * edge / tris.length, 1e-9);
  const N = lo.map((l, c) => Math.max(1, Math.ceil((hi[c] - l) / cell) + 1));
  const cellOf = (x, c) => Math.floor((x - lo[c]) / cell);
  const grid = new Map();
  for (let i = 0; i < tris.length; i++) {
    const o = 9 * i, a = [0, 0, 0], b = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      a[c] = cellOf(Math.min(T[o + c], T[o + 3 + c], T[o + 6 + c]), c);
      b[c] = cellOf(Math.max(T[o + c], T[o + 3 + c], T[o + 6 + c]), c);
    }
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) {
      const key = x + N[0] * (y + N[1] * z);
      const list = grid.get(key);
      if (list) list.push(o); else grid.set(key, [o]);
    }
  }
  return (p) => {
    const c = [cellOf(p[0], 0), cellOf(p[1], 1), cellOf(p[2], 2)];
    let best = Infinity;
    for (let r = 0; ; r++) {
      for (let x = c[0] - r; x <= c[0] + r; x++) {
        if (x < 0 || x >= N[0]) continue;
        for (let y = c[1] - r; y <= c[1] + r; y++) {
          if (y < 0 || y >= N[1]) continue;
          for (let z = c[2] - r; z <= c[2] + r; z++) {
            if (z < 0 || z >= N[2]) continue;
            // Only the shell at distance r: the inside was searched already.
            if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue;
            for (const o of grid.get(x + N[0] * (y + N[1] * z)) ?? []) best = Math.min(best, pointTriangle2(p[0], p[1], p[2], T, o));
          }
        }
      }
      const covers = c.every((ci, a) => ci - r <= 0 && ci + r >= N[a] - 1);
      if (Math.sqrt(best) <= r * cell || covers) return Math.sqrt(best);
    }
  };
}

// The largest distance (mm) of a fitted patch from the limit surface: a 5 x 5 grid on each
// against the reference mesh. Exact patches lie on the surface and are not sampled.
function fittedDistance(reference, patches) {
  const fitted = patches.filter((p) => p.fitted);
  if (fitted.length === 0) return 0;
  const search = referenceSearch(reference(), new Set(fitted.map((p) => p.face)));
  let worst = 0;
  for (const { net } of fitted) {
    for (let i = 0; i < DISTANCE_GRID; i++) for (let j = 0; j < DISTANCE_GRID; j++) {
      const d = search(combine(net, bern(i / (DISTANCE_GRID - 1)), bern(j / (DISTANCE_GRID - 1))));
      if (!(d <= worst)) worst = d;
    }
  }
  return worst;
}

// ---- the search --------------------------------------------------------------------------

const positive = (x) => typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * The cage snapshot's limit surface as bicubic Bézier patches, refined round irregular
 * points to the smallest depth (0 .. maxDepth) at which the patches are within `tolerance`
 * mm of the limit surface and `tangentDeg` degrees of tangent across every edge that is
 * not a crease. The search also stops at a depth whose next would make more than
 * MAX_EXACT_PATCHES patches, and goes no deeper than the level whose uniform mesh holds
 * at most 750,000 quads (level 4 for cages of 733 to 2,000 faces). When no depth meets
 * both, the deepest allowed is returned with met: false (the caller warns; it is never an
 * error).
 * @returns {{
 *   patches: { net: Float64Array, fitted: boolean, face: number, depth: number }[],
 *   distance: number,      // mm, largest distance of a fitted patch from the limit surface
 *   tangentDeg: number,    // largest normal angle across a non-crease patch edge
 *   depth: number,         // refinement depth used
 *   met: boolean,          // distance <= tolerance && tangentDeg <= tangentDeg limit
 *   creases: boolean,      // the snapshot has creases
 *   stopped: "depth" | "size" | "patches" | null,  // why refinement stopped unmet: maxDepth,
 *                          // the memory cap, or MAX_EXACT_PATCHES; null when met
 *   missed: { distance: boolean, tangent: boolean }, // which limit was not met
 * }}
 * net: 48 numbers, a 4 x 4 Bézier control net, row i along the face's first edge:
 * net[3 * (4 * i + j) + c]. Outward normal is du x dv. `face` is the cage face index;
 * `depth` is the patch's own refinement level (its face is a level-`depth` face of it).
 */
export function subdivPatches(snapshot, { tolerance = SUBDIV_TOLERANCE.print, tangentDeg = EXACT_TANGENT_DEG, maxDepth = MAX_EXACT_DEPTH } = {}) {
  if (!positive(tolerance)) fail(`tolerance must be a positive number of mm, got ${tolerance}`);
  if (!positive(tangentDeg)) fail(`tangentDeg must be a positive number of degrees, got ${tangentDeg}`);
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > MAX_EXACT_DEPTH) {
    fail(`maxDepth must be an integer from 0 to ${MAX_EXACT_DEPTH}, got ${maxDepth}`);
  }
  const levels = [annotate(fromSnapshot(snapshot))];
  const creases = !!levels[0].sharp;
  const deepest = deepestLevel(levels[0].F);
  const depthLimit = Math.min(maxDepth, deepest);
  let ref = null;
  const reference = () => (ref ??= subdivide(snapshot, Math.min(REFERENCE_LEVEL, deepest)));
  for (let depth = 0; ; depth++) {
    while (levels.length <= depth) levels.push(annotate(step(levels[levels.length - 1])));
    const patches = layout(levels, depth);
    for (const p of patches) p.face = p.f >> (2 * p.L);
    const fitted = patches.reduce((n, p) => n + (p.fitted ? 1 : 0), 0);
    // A fitted patch's four children are all patches one depth on.
    const atLimit = depth === depthLimit;
    const last = atLimit || patches.length + 3 * fitted > MAX_EXACT_PATCHES;
    const tangent = tangentBreak(levels, depth, patches);
    // The distance is the costlier number: skip it at a depth the tangent already rules out.
    const distance = tangent <= tangentDeg || last ? fittedDistance(reference, patches) : NaN;
    const met = tangent <= tangentDeg && distance <= tolerance;
    if (met || last) {
      const stopped = met ? null : !atLimit ? "patches" : depth < maxDepth ? "size" : "depth";
      return {
        patches: patches.map(({ net, fitted: f, face, L }) => ({ net, fitted: f, face, depth: L })),
        distance, tangentDeg: tangent, depth, met, creases, stopped,
        missed: { distance: !(distance <= tolerance), tangent: !(tangent <= tangentDeg) },
      };
    }
  }
}
