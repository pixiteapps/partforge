// Self-intersection check for a subdivided cage: finds triangles of the mesh that pass
// through each other and names the cage faces they descend from, so an author can be told
// "face +x:0,0 runs through face -x:0,0" rather than "the mesh is broken".
//
// A bounding-box tree over the triangles (typed arrays, midpoint splits, leaves of
// LEAF_SIZE) finds the pairs whose boxes overlap. Each candidate pair that shares no vertex
// index is tested exactly: two triangles that are not coplanar cross only if an edge of one
// passes through the other, so each of the six edges is tested against the other triangle.
//
// Two walks of the one tree. The first (crosses) takes the tree against itself, each pair of
// boxes once, and answers only whether anything crosses: nearly every mesh is clean, and a
// drag checks one before each pose it draws. Only a mesh that does cross takes the second
// (crossingPairs), triangle by triangle, which sets the ORDER of the pairs: that order is
// what error messages name the faces in, and which pairs survive `limit`, so it must not
// change (test/subdiv-self-intersect.test.js holds it to a frozen copy). Both walks test
// the same candidates with the same arithmetic, so the first misses nothing.
//
// The test is strict, by a tolerance of EPS_REL of the mesh's bounding-box diagonal (about
// 0.1 µm on a 100 mm body): an edge must start and end more than that on either side of the
// other triangle's plane, and pass through the triangle more than that inside its edges.
// Touching at a point or along an edge, coplanar contact, and floating-point grazing are
// not reported; a real pass-through crosses by far more than that.
//
// Strict also means that an edge going exactly through another's edge or corner counts for
// neither triangle there. On a body made of round numbers a whole pass-through can be made of
// such edges, and go unseen. crossingTriangles can look for those too, on a mesh nudged off
// them (`nudged`); selfIntersections, the smooth body's check, does not.

const LEAF_SIZE = 4;
// The working arrays are kept between calls up to this many triangles, so a drag does not
// allocate them every move: 256 bytes a triangle, so at the cap 8 MB, kept for as long as the
// page or worker lives. A larger mesh (an exact build's) gets its own, let go after.
const SCRATCH_TRIANGLES = 32768;
let scratch = null;
export const SELF_INTERSECT_EPS_REL = 1e-6;

/**
 * Pairs of cage faces whose subdivided triangles cross.
 * @param {{ positions: Float64Array, indices: Uint32Array, triFace: Uint32Array }} mesh
 * @param {{ limit?: number, eps?: number }} [options]
 *   `eps` is the tolerance (mm), the mesh's own without it: give the whole mesh's for a part of one
 * @returns {Array<[number, number]>} distinct pairs, `a <= b`, in the order first found, at most `limit`
 */
export function selfIntersections({ positions: P, indices: I, triFace }, { limit = 8, eps: given } = {}) {
  const T = I.length / 3;
  const out = [];
  if (T < 2 || limit <= 0) return out;

  const w = workArrays(T);
  const box = boxTriangles(P, I, w), eps = given ?? box;
  const nodes = buildTree(w, T);
  if (!crosses(P, I, w, T, eps)) return out;
  return crossingPairs(P, I, triFace, w, T, nodes, eps, limit);
}

/**
 * The triangles in crossing pairs that have a marked triangle in them, both of each pair:
 * what a mesh's moved triangles ran into, or each other. By the same test as
 * selfIntersections, at a cost that goes with the marked ones.
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh
 * @param {Uint8Array} marked  one a triangle, not 0 for a marked one
 * @param {{ eps?: number, except?: (a: number, b: number, exact: boolean) => boolean, nudged?: object }} [options]
 *   `eps` is the tolerance (mm), the mesh's own without it; `except` is asked about each pair
 *   that crosses, and one it says yes to is left out. With `nudged`, nudger's answer for this
 *   mesh, pairs that cross at an edge or a corner are found too, and `exact` is false for them
 * @returns {Uint32Array} triangle numbers, ascending
 */
export function crossingTriangles({ positions: P, indices: I }, marked, { eps = meshTolerance(P, I), except = () => false, nudged = null } = {}) {
  const T = I.length / 3, list = [];
  for (let t = 0; t < T; t++) if (marked[t]) list.push(t);
  const M = list.length;
  if (M === 0) return new Uint32Array(0);

  // The marked triangles as a mesh of their own, in a tree: first against themselves.
  const own = new Uint32Array(3 * M), crossing = new Uint8Array(T), w = workArrays(M);
  const cross = nudged ? nudged.cross : (a, b, c, i, j, k) => trianglesCross(P, a, b, c, i, j, k, eps);
  const met = (a, b) => {
    const exact = !nudged || pairCrosses({ positions: P, indices: I }, a, b, eps);
    if ((exact || nudged.near(1, a, b)) && !except(a, b, exact)) crossing[a] = crossing[b] = 1;
  };
  for (let i = 0; i < M; i++) for (let c = 0; c < 3; c++) own[3 * i + c] = I[3 * list[i] + c];
  boxTriangles(P, own, w);
  // Wide enough for two nudged triangles to meet, whichever way they went.
  if (nudged) for (let i = 0; i < 6 * M; i++) w.box[i] += i % 6 < 3 ? -nudged.reach : nudged.reach;
  const nodes = buildTree(w, M);
  crosses(P, own, w, M, eps, (a, b) => met(list[a], list[b]), cross);

  // Then every other triangle against the tree.
  const { bounds, left, start, count, leafBox, leafVerts, perm } = w, box = new Float64Array(6), stack = new Int32Array(nodes);
  for (let t = 0; t < T; t++) {
    if (marked[t]) continue;
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    for (let k = 0; k < 3; k++) {
      const x = P[3 * a + k], y = P[3 * b + k], z = P[3 * c + k];
      box[k] = Math.min(x, y, z); box[k + 3] = Math.max(x, y, z);
    }
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const n = stack[--sp];
      if (!overlaps(bounds, 6 * n, box, 0)) continue;
      if (count[n] === 0) { stack[sp++] = left[n]; stack[sp++] = left[n] + 1; continue; }
      for (let q = start[n], e = q + count[n]; q < e; q++) {
        if (!overlaps(leafBox, 6 * q, box, 0)) continue;
        const i = leafVerts[3 * q], j = leafVerts[3 * q + 1], k = leafVerts[3 * q + 2];
        if (i === a || i === b || i === c || j === a || j === b || j === c || k === a || k === b || k === c) continue;
        if (cross(a, b, c, i, j, k)) met(t, list[perm[q]]);
      }
    }
  }
  return Uint32Array.from(crossing.keys()).filter((t) => crossing[t]);
}

/**
 * The marked triangles with less than `least` (mm) of body under their middle: straight in, that
 * near, is another marked triangle, which shares no vertex with them.
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh
 * @param {Uint8Array} marked  one a triangle, not 0 for a marked one
 * @param {number} least
 * @param {(t: number) => boolean} [asked]  only these are looked at; the others can still be what is near them
 * @returns {Uint32Array} triangle numbers, ascending
 */
export function thinTriangles({ positions: P, indices: I }, marked, least, asked = () => true) {
  const list = [];
  for (let t = 0; t < marked.length; t++) if (marked[t]) list.push(t);
  const M = list.length;
  if (M === 0) return new Uint32Array(0);
  const own = new Uint32Array(3 * M), w = workArrays(M);
  for (let i = 0; i < M; i++) for (let c = 0; c < 3; c++) own[3 * i + c] = I[3 * list[i] + c];
  boxTriangles(P, own, w);
  const nodes = buildTree(w, M), { bounds, left, start, count, perm, box } = w, stack = new Int32Array(nodes), ray = new Float64Array(6);
  return Uint32Array.from(list.filter((number, s) => {
    if (!asked(number)) return false;
    const a = own[3 * s], b = own[3 * s + 1], c = own[3 * s + 2];
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
    const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const nx = uz * vy - uy * vz, ny = ux * vz - uz * vx, nz = uy * vx - ux * vy, l = Math.sqrt(nx * nx + ny * ny + nz * nz);   // inwards
    if (!(l > 0)) return false;
    const x = (P[3 * a] + P[3 * b] + P[3 * c]) / 3, y = (P[3 * a + 1] + P[3 * b + 1] + P[3 * c + 1]) / 3, z = (P[3 * a + 2] + P[3 * b + 2] + P[3 * c + 2]) / 3;
    const dx = (least * nx) / l, dy = (least * ny) / l, dz = (least * nz) / l;
    ray[0] = Math.min(x, x + dx); ray[1] = Math.min(y, y + dy); ray[2] = Math.min(z, z + dz);
    ray[3] = Math.max(x, x + dx); ray[4] = Math.max(y, y + dy); ray[5] = Math.max(z, z + dz);
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const n = stack[--sp];
      if (!overlaps(bounds, 6 * n, ray, 0)) continue;
      if (count[n] === 0) { stack[sp++] = left[n]; stack[sp++] = left[n] + 1; continue; }
      for (let q = start[n], e = q + count[n]; q < e; q++) {
        const t = perm[q];
        if (!overlaps(box, 6 * t, ray, 0)) continue;
        const i = own[3 * t], j = own[3 * t + 1], k = own[3 * t + 2];
        if (i === a || i === b || i === c || j === a || j === b || j === c || k === a || k === b || k === c) continue;
        if (stepMeets(P, x, y, z, dx, dy, dz, i, j, k)) return true;
      }
    }
    return false;
  }));
}

// Does the step (dx, dy, dz) from (x, y, z) go through the triangle ijk, or end or start on it?
function stepMeets(P, x, y, z, dx, dy, dz, i, j, k) {
  const ix = P[3 * i], iy = P[3 * i + 1], iz = P[3 * i + 2];
  const ex = P[3 * j] - ix, ey = P[3 * j + 1] - iy, ez = P[3 * j + 2] - iz, fx = P[3 * k] - ix, fy = P[3 * k + 1] - iy, fz = P[3 * k + 2] - iz;
  const hx = dy * fz - dz * fy, hy = dz * fx - dx * fz, hz = dx * fy - dy * fx, det = ex * hx + ey * hy + ez * hz;
  if (det === 0) return false;
  const sx = x - ix, sy = y - iy, sz = z - iz, u = (sx * hx + sy * hy + sz * hz) / det;
  if (!(u >= 0 && u <= 1)) return false;
  const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex, v = (dx * qx + dy * qy + dz * qz) / det;
  if (!(v >= 0 && u + v <= 1)) return false;
  const far = (fx * qx + fy * qy + fz * qz) / det;
  return far >= 0 && far <= 1;
}

/** Do triangles s and t of a mesh cross, by the same test? They must share no vertex. */
export function pairCrosses({ positions: P, indices: I }, s, t, eps) {
  return trianglesCross(P, I[3 * s], I[3 * s + 1], I[3 * s + 2], I[3 * t], I[3 * t + 1], I[3 * t + 2], eps);
}

// How far each vertex is nudged, in tolerances: in or out along its normal by from NUDGE to
// 1.5 times it, and by up to NUDGE_ASIDE along each axis, the same whichever way. Far less
// aside than along, so that two skins that only touch part when nudged the right way.
const NUDGE = 16, NUDGE_ASIDE = 3;
const NUDGE_MOST = 1.5 * NUDGE + Math.sqrt(3) * NUDGE_ASIDE;
// Nudged edges meet others exactly no more than by chance, so the test on them need only be
// stricter than rounding.
const NUDGED_EPS = 1e-3;

/**
 * A second look at meshes with these indices, for triangles that pass through each other
 * exactly at edges and corners: nudger(...)(positions, normals) is what crossingTriangles
 * takes as `nudged`.
 *
 * Every vertex goes a few tolerances along its normal, all inwards or all outwards, by its
 * own amount, and a little aside. Skins that pass through each other still do both ways. Two
 * that only touch do not: outsides that touch part inwards, and a wall with no thickness gets
 * one outwards. So a crossing is real when it is there both ways, at most a triangle along.
 * One less than about 50 tolerances deep can go unseen here.
 */
export function nudger(I, eps) {
  const reach = 2 * NUDGE_MOST * eps, pair = new Float64Array(18);   // two triangles, nudged
  let first = null, of = null;   // each vertex's triangles, made when first asked for
  function around(t, vertices) {
    if (!first) {
      first = new Uint32Array(vertices + 1); of = new Uint32Array(I.length);
      for (const v of I) first[v + 1]++;
      for (let v = 0; v < vertices; v++) first[v + 1] += first[v];
      const fill = first.slice();
      for (let i = 0; i < I.length; i++) of[fill[I[i]]++] = (i / 3) | 0;
    }
    const near = new Set();
    for (let c = 0; c < 3; c++) for (let v = I[3 * t + c], k = first[v]; k < first[v + 1]; k++) near.add(of[k]);
    return [...near];
  }

  return (P, N) => {
    function nudge(at, v, way) {
      const one = scrambled(2 * v + 1), along = way * eps * NUDGE * (1 + 0.5 * (scrambled(2 * v + 2) / 2 ** 32));
      for (let c = 0; c < 3; c++) pair[at + c] = P[3 * v + c] + along * N[3 * v + c] + eps * NUDGE_ASIDE * (((one >>> (10 * c)) & 1023) / 511.5 - 1);
    }
    // Do two triangles that share no corner cross, nudged `way`: 1 out, -1 in?
    function crossNudged(way, a, b, c, i, j, k) {
      nudge(0, a, way); nudge(3, b, way); nudge(6, c, way); nudge(9, i, way); nudge(12, j, way); nudge(15, k, way);
      return trianglesCross(pair, 0, 1, 2, 3, 4, 5, eps * NUDGED_EPS);
    }
    // Are they plainly farther apart than any nudge brings them together?
    const apart = (a, b, c, i, j, k) => clearOf(P, a, b, c, i, j, k, reach) || clearOf(P, i, j, k, a, b, c, reach);
    return {
      reach,
      /** Do two triangles cross, as they are or nudged inwards? The second still needs `near`. */
      cross: (a, b, c, i, j, k) => !apart(a, b, c, i, j, k) && (trianglesCross(P, a, b, c, i, j, k, eps) || crossNudged(-1, a, b, c, i, j, k)),
      /** Nudged `way`, does s cross t, or a triangle that touches s one that touches t? */
      near(way, s, t) {
        const others = around(t, P.length / 3);
        for (const x of around(s, P.length / 3)) {
          const a = I[3 * x], b = I[3 * x + 1], c = I[3 * x + 2];
          for (const y of others) {
            const i = I[3 * y], j = I[3 * y + 1], k = I[3 * y + 2];
            if (i === a || i === b || i === c || j === a || j === b || j === c || k === a || k === b || k === c) continue;
            if (!apart(a, b, c, i, j, k) && crossNudged(way, a, b, c, i, j, k)) return true;
          }
        }
        return false;
      },
    };
  };
}

// Is the triangle pqr farther than `by` from abc, all of it over abc's plane, or under it, or
// past one of abc's edges? Neighbours on a smooth skin are past an edge.
function clearOf(P, p, q, r, a, b, c, by) {
  const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
  const ux = P[3 * b] - ax, uy = P[3 * b + 1] - ay, uz = P[3 * b + 2] - az;
  const vx = P[3 * c] - ax, vy = P[3 * c + 1] - ay, vz = P[3 * c + 2] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const px = P[3 * p] - ax, py = P[3 * p + 1] - ay, pz = P[3 * p + 2] - az;
  const qx = P[3 * q] - ax, qy = P[3 * q + 1] - ay, qz = P[3 * q + 2] - az;
  const rx = P[3 * r] - ax, ry = P[3 * r + 1] - ay, rz = P[3 * r + 2] - az;
  const dp = nx * px + ny * py + nz * pz, dq = nx * qx + ny * qy + nz * qz, dr = nx * rx + ny * ry + nz * rz;
  const least = by * Math.sqrt(nx * nx + ny * ny + nz * nz);
  if ((dp > least && dq > least && dr > least) || (dp < -least && dq < -least && dr < -least)) return true;
  // (x, y, z) points out of abc across an edge that starts at `from` times that way.
  const past = (ex, ey, ez, atEnd) => {
    const x = ey * nz - ez * ny, y = ez * nx - ex * nz, z = ex * ny - ey * nx;
    const over = by * Math.sqrt(x * x + y * y + z * z) + (atEnd ? x * ux + y * uy + z * uz : 0);
    return px * x + py * y + pz * z > over && qx * x + qy * y + qz * z > over && rx * x + ry * y + rz * z > over;
  };
  return past(ux, uy, uz, false) || past(-vx, -vy, -vz, false) || past(vx - ux, vy - uy, vz - uz, true);
}
function scrambled(x) {
  x = Math.imul(x ^ (x >>> 16), 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 13), 0x85ebca6b);
  return (x ^ (x >>> 16)) >>> 0;
}

/** The tolerance (mm) selfIntersections tests a mesh with. */
export function meshTolerance(P, I) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < I.length; i++) for (let k = 0; k < 3; k++) {
    const x = P[3 * I[i] + k];
    if (x < lo[k]) lo[k] = x;
    if (x > hi[k]) hi[k] = x;
  }
  return toleranceOf(lo, hi);
}
const toleranceOf = (lo, hi) => SELF_INTERSECT_EPS_REL * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);

// Each triangle's box and centroid, into the working arrays. Returns the tolerance.
function boxTriangles(P, I, { box, cen }) {
  const T = I.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 3; k++) {
    let low = Infinity, high = -Infinity;
    for (let t = 0; t < T; t++) {
      const x0 = P[3 * I[3 * t] + k], x1 = P[3 * I[3 * t + 1] + k], x2 = P[3 * I[3 * t + 2] + k];
      let mn = Infinity, mx = -Infinity;
      if (x0 < mn) mn = x0;
      if (x0 > mx) mx = x0;
      if (x1 < mn) mn = x1;
      if (x1 > mx) mx = x1;
      if (x2 < mn) mn = x2;
      if (x2 > mx) mx = x2;
      box[6 * t + k] = mn; box[6 * t + 3 + k] = mx;
      cen[3 * t + k] = (mn + mx) / 2;
      if (mn < low) low = mn;
      if (mx > high) high = mx;
    }
    lo[k] = low; hi[k] = high;
  }
  return toleranceOf(lo, hi);
}

function workArrays(T) {
  if (scratch && T <= scratch.size) return scratch;
  const size = T <= SCRATCH_TRIANGLES ? Math.min(SCRATCH_TRIANGLES, Math.ceil(T * 1.25)) : T;
  const nodes = 2 * size;   // a binary tree with at most `size` leaves
  const w = {
    size,
    box: new Float64Array(6 * size), cen: new Float64Array(3 * size), perm: new Uint32Array(size),
    bounds: new Float64Array(6 * nodes), left: new Int32Array(nodes), start: new Int32Array(nodes), count: new Int32Array(nodes),
    leafBox: new Float64Array(6 * size), leafVerts: new Uint32Array(3 * size),
  };
  if (size <= SCRATCH_TRIANGLES) scratch = w;
  return w;
}

// Does any candidate pair cross? With `each`, called with every pair that does, the walk goes
// on to the end and answers false. `cross`, given a pair's corners, is the test in place of
// trianglesCross. The tree against itself: a node paired with itself splits into its two
// children and the pair of them; two nodes whose boxes overlap split the one with more in it,
// down to two leaves.
function crosses(P, I, { box, perm, bounds, left, start, count, leafBox: B, leafVerts: V }, T, eps, each = null, cross = null) {
  // Boxes and corners in leaf order, so a leaf's triangles sit together in memory.
  for (let q = 0; q < T; q++) {
    const t = perm[q], o = 6 * q, b = 6 * t;
    B[o] = box[b]; B[o + 1] = box[b + 1]; B[o + 2] = box[b + 2];
    B[o + 3] = box[b + 3]; B[o + 4] = box[b + 4]; B[o + 5] = box[b + 5];
    V[3 * q] = I[3 * t]; V[3 * q + 1] = I[3 * t + 1]; V[3 * q + 2] = I[3 * t + 2];
  }
  let stack = new Int32Array(1024), sp = 2;   // pairs of nodes; starts at the root with itself
  while (sp > 0) {
    // A step takes one pair off and puts at most three on.
    if (sp + 6 > stack.length) { const grown = new Int32Array(2 * stack.length); grown.set(stack); stack = grown; }
    const m = stack[--sp], n = stack[--sp];
    const cn = count[n], cm = count[m];
    if (n === m) {
      if (cn === 0) {
        const l = left[n], r = l + 1;
        stack[sp++] = l; stack[sp++] = l;
        stack[sp++] = r; stack[sp++] = r;
        if (overlaps(bounds, 6 * l, bounds, 6 * r)) { stack[sp++] = l; stack[sp++] = r; }
        continue;
      }
    } else if (cn === 0 || cm === 0) {
      const splitN = cm > 0 || (cn === 0 && spread(bounds, n) >= spread(bounds, m));
      const l = left[splitN ? n : m], keep = splitN ? m : n;
      if (overlaps(bounds, 6 * l, bounds, 6 * keep)) { stack[sp++] = l; stack[sp++] = keep; }
      if (overlaps(bounds, 6 * l + 6, bounds, 6 * keep)) { stack[sp++] = l + 1; stack[sp++] = keep; }
      continue;
    }
    const sm = start[m], em = sm + cm;
    for (let q = start[n], e = q + cn; q < e; q++) {
      if (n !== m && !overlaps(B, 6 * q, bounds, 6 * m)) continue;
      const q0 = V[3 * q], q1 = V[3 * q + 1], q2 = V[3 * q + 2];
      for (let r = n === m ? q + 1 : sm; r < em; r++) {
        if (!overlaps(B, 6 * q, B, 6 * r)) continue;
        const r0 = V[3 * r], r1 = V[3 * r + 1], r2 = V[3 * r + 2];
        if (r0 === q0 || r0 === q1 || r0 === q2 || r1 === q0 || r1 === q1 || r1 === q2 || r2 === q0 || r2 === q1 || r2 === q2) continue;
        // The same edge tests as crossingPairs makes, whichever triangle comes first.
        if (!(cross ? cross(q0, q1, q2, r0, r1, r2) : trianglesCross(P, q0, q1, q2, r0, r1, r2, eps))) continue;
        if (!each) return true;
        each(perm[q], perm[r]);
      }
    }
  }
  return false;
}

function spread(A, n) {
  const o = 6 * n;
  return A[o + 3] - A[o] + A[o + 4] - A[o + 1] + A[o + 5] - A[o + 2];
}

// The crossing pairs in their fixed order: triangles in turn, each against the later ones
// its box meets in the tree.
function crossingPairs(P, I, triFace, { box, perm, bounds, left, start, count }, T, nodes, eps, limit) {
  const out = [];
  let nFaces = 0;
  for (let t = 0; t < T; t++) if (triFace[t] + 1 > nFaces) nFaces = triFace[t] + 1;
  const seen = new Set();
  const stack = new Int32Array(nodes);   // never deeper than the node count
  for (let i = 0; i < T; i++) {
    const i0 = I[3 * i], i1 = I[3 * i + 1], i2 = I[3 * i + 2];
    const fi = triFace[i];
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const n = stack[--sp];
      if (!overlaps(bounds, 6 * n, box, 6 * i)) continue;
      const c = count[n];
      if (c === 0) { stack[sp++] = left[n]; stack[sp++] = left[n] + 1; continue; }
      for (let s = start[n], e = s + c; s < e; s++) {
        const j = perm[s];
        if (j <= i || !overlaps(box, 6 * j, box, 6 * i)) continue;
        const j0 = I[3 * j], j1 = I[3 * j + 1], j2 = I[3 * j + 2];
        if (j0 === i0 || j0 === i1 || j0 === i2 || j1 === i0 || j1 === i1 || j1 === i2 || j2 === i0 || j2 === i1 || j2 === i2) continue;
        const fj = triFace[j];
        const a = fi < fj ? fi : fj, b = fi < fj ? fj : fi;
        const key = a * nFaces + b;
        if (seen.has(key) || !trianglesCross(P, i0, i1, i2, j0, j1, j2, eps)) continue;
        seen.add(key);
        out.push([a, b]);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

function overlaps(A, a, B, b) {
  return A[a] <= B[b + 3] && B[b] <= A[a + 3]
    && A[a + 1] <= B[b + 4] && B[b + 1] <= A[a + 4]
    && A[a + 2] <= B[b + 5] && B[b + 2] <= A[a + 5];
}

// A tree in flat arrays: node n's box is bounds[6n..6n+6]; a leaf has count > 0 and holds
// perm[start .. start+count); an inner node has count 0 and children left[n], left[n] + 1.
// Returns the number of nodes.
function buildTree({ box, cen, perm, bounds, left, start, count }, T) {
  for (let t = 0; t < T; t++) perm[t] = t;
  let nodes = 1;
  const work = [0, 0, T];
  while (work.length > 0) {
    const e = work.pop(), s = work.pop(), n = work.pop();
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
    for (let q = s; q < e; q++) {
      const t = perm[q], b = 6 * t, c = 3 * t;
      if (box[b] < x0) x0 = box[b];
      if (box[b + 1] < y0) y0 = box[b + 1];
      if (box[b + 2] < z0) z0 = box[b + 2];
      if (box[b + 3] > x1) x1 = box[b + 3];
      if (box[b + 4] > y1) y1 = box[b + 4];
      if (box[b + 5] > z1) z1 = box[b + 5];
      const cx = cen[c], cy = cen[c + 1], cz = cen[c + 2];
      if (cx < cx0) cx0 = cx;
      if (cx > cx1) cx1 = cx;
      if (cy < cy0) cy0 = cy;
      if (cy > cy1) cy1 = cy;
      if (cz < cz0) cz0 = cz;
      if (cz > cz1) cz1 = cz;
    }
    const o = 6 * n;
    bounds[o] = x0; bounds[o + 1] = y0; bounds[o + 2] = z0;
    bounds[o + 3] = x1; bounds[o + 4] = y1; bounds[o + 5] = z1;
    if (e - s <= LEAF_SIZE) { start[n] = s; count[n] = e - s; continue; }
    // The longest axis of the centroids, the first of equals.
    let ax = 0, a0 = cx0, a1 = cx1;
    if (cy1 - cy0 > a1 - a0) { ax = 1; a0 = cy0; a1 = cy1; }
    if (cz1 - cz0 > a1 - a0) { ax = 2; a0 = cz0; a1 = cz1; }
    const mid = (a0 + a1) / 2;
    let m = s;
    for (let q = s; q < e; q++) {
      const t = perm[q];
      if (cen[3 * t + ax] < mid) { perm[q] = perm[m]; perm[m] = t; m++; }
    }
    if (m === s || m === e) m = (s + e) >> 1;   // every centroid on one side: split by count
    const l = nodes;
    nodes += 2;
    left[n] = l; count[n] = 0;
    work.push(l, s, m, l + 1, m, e);
  }
  return nodes;
}

// Non-coplanar triangles cross only if an edge of one passes through the other.
function trianglesCross(P, a0, a1, a2, b0, b1, b2, eps) {
  return edgeThrough(P, a0, a1, a2, b0, b1, b2, eps) || edgeThrough(P, b0, b1, b2, a0, a1, a2, eps);
}

// Does an edge of triangle pqr pass strictly through triangle abc (by more than eps on every
// side)? Most pairs end at the plane of abc, with p, q and r all on one side.
function edgeThrough(P, p, q, r, a, b, c, eps) {
  const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
  const ux = P[3 * b] - ax, uy = P[3 * b + 1] - ay, uz = P[3 * b + 2] - az;
  const vx = P[3 * c] - ax, vy = P[3 * c + 1] - ay, vz = P[3 * c + 2] - az;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz);
  if (nl === 0) return false;
  nx /= nl; ny /= nl; nz /= nl;
  const dp = nx * (P[3 * p] - ax) + ny * (P[3 * p + 1] - ay) + nz * (P[3 * p + 2] - az);
  const dq = nx * (P[3 * q] - ax) + ny * (P[3 * q + 1] - ay) + nz * (P[3 * q + 2] - az);
  const dr = nx * (P[3 * r] - ax) + ny * (P[3 * r + 1] - ay) + nz * (P[3 * r + 2] - az);
  if (!((dp > eps || dq > eps || dr > eps) && (dp < -eps || dq < -eps || dr < -eps))) return false;
  return through(P, p, dp, q, dq, a, b, c, nx, ny, nz, eps) || through(P, q, dq, r, dr, a, b, c, nx, ny, nz, eps) || through(P, r, dr, p, dp, a, b, c, nx, ny, nz, eps);
}

// The same for the one edge pq, with how far p and q are over the plane of abc.
function through(P, p, dp, q, dq, a, b, c, nx, ny, nz, eps) {
  if (!((dp > eps && dq < -eps) || (dp < -eps && dq > eps))) return false;
  const px = P[3 * p], py = P[3 * p + 1], pz = P[3 * p + 2];
  const s = dp / (dp - dq);
  const x = px + (P[3 * q] - px) * s, y = py + (P[3 * q + 1] - py) * s, z = pz + (P[3 * q + 2] - pz) * s;
  return inside(P, a, b, x, y, z, nx, ny, nz, eps) && inside(P, b, c, x, y, z, nx, ny, nz, eps) && inside(P, c, a, x, y, z, nx, ny, nz, eps);
}

// Is (x, y, z), on the triangle's plane, more than eps inside the edge from e0 to e1?
function inside(P, e0, e1, x, y, z, nx, ny, nz, eps) {
  const ox = P[3 * e0], oy = P[3 * e0 + 1], oz = P[3 * e0 + 2];
  const ex = P[3 * e1] - ox, ey = P[3 * e1 + 1] - oy, ez = P[3 * e1 + 2] - oz;
  const wx = x - ox, wy = y - oy, wz = z - oz;
  const side = nx * (ey * wz - ez * wy) + ny * (ez * wx - ex * wz) + nz * (ex * wy - ey * wx);
  return side > eps * Math.hypot(ex, ey, ez);
}
