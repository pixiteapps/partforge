// Field normals for k.implicit surfaces: a pass run AFTER creased-normals.js, on its output.
// The implicit engine's cleanup records the field's unit gradient at every vertex it projects
// onto the surface (implicit/cleanup.js); the backend keeps those per original ID beside the
// solid (`fieldNormalRecord`), and this pass shades every triangle corner of such a run with
// the field's normal at that vertex instead of the facet average — the average inherits every
// marching-tetrahedra sliver's tilt and shades tight blends as a ladder of ripples.
//
// A corner takes the field normal only when all of these hold; otherwise it keeps exactly the
// normal creased-normals gave it:
//   - its triangle is in a run whose original ID has a record (an implicit surface: a cut face,
//     a non-organic surface and anything else keep their normals);
//   - its vertex, taken back into the original's frame through the run's transform, lands
//     within float32 rounding of one of the original mesh's vertices (a vertex a later boolean
//     made — a cut seam — lands on no original vertex, and a vertex an operation moved does
//     not either);
//   - that vertex's normal is trusted: the engine recorded a field normal there (not zero, not a
//     crease or sharp edge point, whose normal is a bisector or one side's: fieldNormalRecord);
//   - creased-normals gave every corner of that vertex in recorded runs the SAME normal, i.e.
//     the vertex is not on a hard crease the crease pass split (hard creases stay hard);
//   - the field normal is within FIELD_NORMAL_GUARD of the corner's averaged normal, and within
//     ORGANIC's crease angle of the corner's own triangle (the guards, below).
// The field normal is carried into the run's frame by the inverse transpose of its linear part
// (a translate leaves it, a rotate turns it, a non-uniform scale tilts it as the surface tilts,
// a mirror keeps it pointing out of the material), and flipped on a backside run (the inside of
// a subtracted implicit). Positions, triangles and edges are never touched, so nothing but the
// shading of implicit surfaces changes. Pure: plain arrays in, the normals array edited in place.
import { ORGANIC, cosDeg } from "./shading-policy.js";

// The guards. A field normal further than FIELD_NORMAL_GUARD from the corner's averaged normal
// is not used: on the slime stand at its 1.2 mm preview grid the two agree within 17° at 99.9% of
// corners (mean 1.2°, the largest 39°) — the slivers' tilt the field normal is there to remove —
// while a field normal past it is the stencil straddling something the mesh draws differently: a
// sharp edge the sharpen stage did not mark (13 corners at 35–45° on a sphere cut flat), the tip
// of a feature under two cells. And never one more than FACET_GUARD from the corner's own
// triangle: the averaged normal never is (it is a mean of facets within ORGANIC's 80° of that
// one), and a normal facing away from its triangle shades it black.
export const FIELD_NORMAL_GUARD = 35; // deg
const GUARD_COS = cosDeg(FIELD_NORMAL_GUARD);
const FACET_COS = cosDeg(ORGANIC.creaseAngle);
// The lookup's tolerance: float32 rounding of the delivered position, of the run's (float32)
// transform and of the recorded position, relative to the coordinates' size.
const REL_TOL = 1e-6;
const CELL = 1e-2;          // mm: the lookup grid's cell, far above any tolerance it serves
const MAX_TOL = CELL / 4;   // a run whose tolerance would pass this (coordinates past ~2.5 m) is left alone

const hash = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;

/**
 * The record a k.implicit solid keeps per original ID: its welded mesh's positions (as Manifold
 * received them, float32), each vertex's unit field normal (float32; zero where untrusted), and
 * the lookup grid over those positions. `untrusted` (optional) marks vertices whose recorded
 * normal is not the field's own. `bytes` is what the record holds, for the solid cache's budget.
 *
 * The grid is typed arrays, built here once: a bucket per hashed CELL (a power-of-two table of
 * at least one bucket per vertex) and the vertex indices counting-sorted by bucket — about 8–12
 * bytes a vertex, where a Map of per-cell JS arrays held over 140. A hash collision only puts
 * another cell's vertices in the bucket: the lookup re-checks the distance.
 */
export function fieldNormalRecord(positions, normals, untrusted = null) {
  const n = (positions.length / 3) | 0;
  const P = Float32Array.from(positions), N = new Float32Array(3 * n);
  for (let v = 0; v < n; v++) {
    if (untrusted && untrusted[v]) continue;
    const x = normals[3 * v], y = normals[3 * v + 1], z = normals[3 * v + 2];
    const L = Math.sqrt(x * x + y * y + z * z);
    if (!(L > 0.5) || !Number.isFinite(L)) continue;   // the engine writes unit normals or none
    N[3 * v] = x / L; N[3 * v + 1] = y / L; N[3 * v + 2] = z / L;
  }
  let size = 1;
  while (size < n) size *= 2;
  const mask = size - 1, inv = 1 / CELL, bucket = new Uint32Array(n), start = new Uint32Array(size + 1);
  for (let v = 0; v < n; v++) {
    const b = hash(Math.floor(P[3 * v] * inv), Math.floor(P[3 * v + 1] * inv), Math.floor(P[3 * v + 2] * inv)) & mask;
    bucket[v] = b;
    start[b + 1]++;
  }
  for (let b = 0; b < size; b++) start[b + 1] += start[b];
  const fill = start.slice(0, size), order = new Uint32Array(n);
  for (let v = 0; v < n; v++) order[fill[bucket[v]]++] = v;
  const bytes = P.byteLength + N.byteLength + start.byteLength + order.byteLength;
  return { positions: P, normals: N, mask, start, order, bytes };
}

// The original vertex within `tol` of (x, y, z), the nearest one; -1 when none.
function lookup(rec, x, y, z, tol) {
  const { positions: P, mask, start, order } = rec, inv = 1 / CELL, edge = tol * inv;
  const fx = x * inv, fy = y * inv, fz = z * inv;
  const cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
  const lx = fx - cx < edge ? -1 : 0, hx = fx - cx > 1 - edge ? 1 : 0;
  const ly = fy - cy < edge ? -1 : 0, hy = fy - cy > 1 - edge ? 1 : 0;
  const lz = fz - cz < edge ? -1 : 0, hz = fz - cz > 1 - edge ? 1 : 0;
  let best = -1, best2 = tol * tol;
  for (let dx = lx; dx <= hx; dx++) for (let dy = ly; dy <= hy; dy++) for (let dz = lz; dz <= hz; dz++) {
    const b = hash(cx + dx, cy + dy, cz + dz) & mask;
    for (let k = start[b], e = start[b + 1]; k < e; k++) {
      const v = order[k];
      const d2 = (P[3 * v] - x) ** 2 + (P[3 * v + 1] - y) ** 2 + (P[3 * v + 2] - z) ** 2;
      if (d2 <= best2) { best2 = d2; best = v; }
    }
  }
  return best;
}

// The run's transform (column-major 3x4) inverted; null when singular. An absent or short
// transform is the identity, as creased-normals reads it.
function inverseOf(rt, r) {
  if (!(rt && rt.length >= (r + 1) * 12)) return [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  const o = r * 12;
  const a = rt[o], b = rt[o + 1], c = rt[o + 2], d = rt[o + 3], e = rt[o + 4], f = rt[o + 5], g = rt[o + 6], h = rt[o + 7], i = rt[o + 8];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-12) || !Number.isFinite(det)) return null;
  const s = 1 / det;
  const L = [A * s, (c * h - b * i) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, (c * d - a * f) * s, C * s, (b * g - a * h) * s, (a * e - b * d) * s];
  const tx = rt[o + 9], ty = rt[o + 10], tz = rt[o + 11];
  return [...L, -(L[0] * tx + L[3] * ty + L[6] * tz), -(L[1] * tx + L[4] * ty + L[7] * tz), -(L[2] * tx + L[5] * ty + L[8] * tz)];
}

/**
 * Shade the recorded runs of `g` (a MeshGL) from their field normals: edits `out.normals`
 * (creasedNormals' non-indexed output, one normal per triVerts corner) in place. `records` maps
 * an original ID to its fieldNormalRecord. Returns the number of corners changed.
 */
export function applyFieldNormals(g, out, records) {
  if (!records || records.size === 0) return 0;
  const roid = g.runOriginalID, ri = g.runIndex;
  if (!roid || !ri) return 0;
  let any = false;
  for (let r = 0; r < roid.length && !any; r++) any = records.has(roid[r]);
  if (!any) return 0;
  const np = g.numProp, vp = g.vertProperties, tris = g.triVerts, rt = g.runTransform, rf = g.runFlags;
  const nVert = (vp.length / np) | 0, nC = tris.length, avg = out.normals;
  const remap = new Uint32Array(nVert);
  for (let v = 0; v < nVert; v++) remap[v] = v;
  const mf = g.mergeFromVert, mt = g.mergeToVert;
  if (mf && mt) for (let k = 0; k < mf.length; k++) remap[mf[k]] = mt[k];

  // Pass 1: each recorded corner's field normal in the mesh frame (cand), and whether its
  // vertex's corners all carry one averaged normal (split marks those that do not).
  const cand = new Float32Array(nC * 3), has = new Uint8Array(nC);
  const firstCorner = new Int32Array(nVert).fill(-1), split = new Uint8Array(nVert);
  const memoRun = new Int32Array(nVert).fill(-1), memoOrig = new Int32Array(nVert);
  for (let r = 0; r < roid.length; r++) {
    const rec = records.get(roid[r]);
    if (!rec) continue;
    const M = inverseOf(rt, r);
    if (!M) continue;
    // The normal matrix: the inverse transpose of the run's linear part, i.e. the transpose of
    // the inverse's. Rows of the inverse's linear part → its columns here.
    const rowSum = Math.max(Math.abs(M[0]) + Math.abs(M[3]) + Math.abs(M[6]), Math.abs(M[1]) + Math.abs(M[4]) + Math.abs(M[7]), Math.abs(M[2]) + Math.abs(M[5]) + Math.abs(M[8]));
    const off = rt && rt.length >= (r + 1) * 12 ? Math.max(Math.abs(rt[r * 12 + 9]), Math.abs(rt[r * 12 + 10]), Math.abs(rt[r * 12 + 11])) : 0;
    const flip = rf && rf.length > r && (rf[r] & 1) ? -1 : 1;
    const RN = rec.normals;
    for (let c = ri[r]; c < ri[r + 1]; c++) {
      const v = tris[c], vv = v * np;
      let orig;
      if (memoRun[v] === r) orig = memoOrig[v];
      else {
        const x = vp[vv], y = vp[vv + 1], z = vp[vv + 2];
        const ox = M[0] * x + M[3] * y + M[6] * z + M[9], oy = M[1] * x + M[4] * y + M[7] * z + M[10], oz = M[2] * x + M[5] * y + M[8] * z + M[11];
        const size = rowSum * (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) + off) + Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz));
        const tol = REL_TOL * (1 + size);
        orig = tol <= MAX_TOL ? lookup(rec, ox, oy, oz, tol) : -1;
        memoRun[v] = r; memoOrig[v] = orig;
      }
      // the vertex's averaged-normal agreement, over every corner of a recorded run
      const w = remap[v], f = firstCorner[w];
      if (f < 0) firstCorner[w] = c;
      else if (avg[3 * f] !== avg[3 * c] || avg[3 * f + 1] !== avg[3 * c + 1] || avg[3 * f + 2] !== avg[3 * c + 2]) split[w] = 1;
      if (orig < 0) continue;
      const n0x = RN[3 * orig], n0y = RN[3 * orig + 1], n0z = RN[3 * orig + 2];
      if (n0x === 0 && n0y === 0 && n0z === 0) continue;
      // (M_lin)^T · n0: M stores the inverse's linear part column-major, so row j of its
      // transpose is column j of M.
      let nx = M[0] * n0x + M[1] * n0y + M[2] * n0z, ny = M[3] * n0x + M[4] * n0y + M[5] * n0z, nz = M[6] * n0x + M[7] * n0y + M[8] * n0z;
      const L = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (!(L > 0) || !Number.isFinite(L)) continue;
      const s = flip / L;
      nx *= s; ny *= s; nz *= s;
      cand[3 * c] = nx; cand[3 * c + 1] = ny; cand[3 * c + 2] = nz; has[c] = 1;
    }
  }
  // Pass 2: write the corners that pass the agreement and both guards.
  let changed = 0;
  for (let c = 0; c < nC; c++) {
    if (!has[c] || split[remap[tris[c]]]) continue;
    const o = 3 * c;
    if (!(cand[o] * avg[o] + cand[o + 1] * avg[o + 1] + cand[o + 2] * avg[o + 2] >= GUARD_COS)) continue;
    // The corner's own facet (unnormalized: only the sign of a scaled dot is read below).
    const t = c - (c % 3), a = tris[t] * np, b = tris[t + 1] * np, e = tris[t + 2] * np;
    const ux = vp[b] - vp[a], uy = vp[b + 1] - vp[a + 1], uz = vp[b + 2] - vp[a + 2];
    const wx = vp[e] - vp[a], wy = vp[e + 1] - vp[a + 1], wz = vp[e + 2] - vp[a + 2];
    const fx = uy * wz - uz * wy, fy = uz * wx - ux * wz, fz = ux * wy - uy * wx, fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (!(cand[o] * fx + cand[o + 1] * fy + cand[o + 2] * fz >= FACET_COS * fl) || !(fl > 0)) continue;
    avg[o] = cand[o]; avg[o + 1] = cand[o + 1]; avg[o + 2] = cand[o + 2];
    changed++;
  }
  return changed;
}
