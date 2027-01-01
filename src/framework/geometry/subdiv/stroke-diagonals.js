// Which way the quads under a stroke are cut in two
// (docs/superpowers/specs/2026-12-30-surface-strokes-design.md, "How it is built"). A stroke
// changes height across its line and not along it. A diagonal that runs more across than the
// other bridges two heights where the stroke has one, and as neighbouring quads are cut alike,
// a line of them is a row of saw-teeth. Pure: no kernel, no DOM.
import { hypot3 } from "../js-math.js";

// A quad is left as it was where a half would have less than this share of it: one nearly
// folded over has only one diagonal inside it.
const LEAST_HALF = 0.15;

/**
 * The mesh's triangles with each quad near a stroke cut along the diagonal that runs more
 * along the stroke's line. The strokes' shapes decide, not their amounts.
 * @param {{ positions: Float64Array, indices: Uint32Array }} mesh  the refined, unmoved mesh
 * @param {Uint8Array} quads  refinePlan's: 1 at the first of the two triangles of a quad
 * @param {{ off: Float32Array, way: Float32Array }} near  strokeWeights'
 * @returns {Uint32Array} new indices: the same triangle numbers for every quad and face
 */
export function turnDiagonals({ positions: P, indices: I }, quads, { off, way }) {
  const out = I.slice();
  // The square of how far apart p and q are across the direction at `way` w.
  function across(p, q, w) {
    const x = P[3 * q] - P[3 * p], y = P[3 * q + 1] - P[3 * p + 1], z = P[3 * q + 2] - P[3 * p + 2];
    const dx = way[w], dy = way[w + 1], dz = way[w + 2], along = (x * dx + y * dy + z * dz) / hypot3(dx, dy, dz);
    return x * x + y * y + z * z - along * along;
  }
  for (let t = 0; t < quads.length; t++) {
    if (!quads[t]) continue;
    const i = 3 * t, ac = I[i + 2] === I[i + 4];   // (a b c)(a c d), or (a b d)(b c d)
    const a = I[i], b = I[i + 1], c = ac ? I[i + 2] : I[i + 4], d = I[i + 5];
    let v = a;
    if (off[b] < off[v]) v = b;
    if (off[c] < off[v]) v = c;
    if (off[d] < off[v]) v = d;
    if (!(off[v] < 1)) continue;
    const toAC = across(a, c, 3 * v), toBD = across(b, d, 3 * v);
    if (ac ? !(toBD < toAC) : !(toAC < toBD)) continue;
    if (!(ac ? fair(area(P, a, b, d), area(P, b, c, d)) : fair(area(P, a, b, c), area(P, a, c, d)))) continue;
    out.set(ac ? [a, b, d, b, c, d] : [a, b, c, a, c, d], i);
  }
  return out;
}

// The vector area of triangle p q r, twice over: along its normal.
function area(P, p, q, r) {
  const ux = P[3 * q] - P[3 * p], uy = P[3 * q + 1] - P[3 * p + 1], uz = P[3 * q + 2] - P[3 * p + 2];
  const vx = P[3 * r] - P[3 * p], vy = P[3 * r + 1] - P[3 * p + 1], vz = P[3 * r + 2] - P[3 * p + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

// Does each of two triangles that make up a quad have a fair share of it, the same way up?
function fair([x, y, z], [u, v, w]) {
  const nx = x + u, ny = y + v, nz = z + w, whole = nx * nx + ny * ny + nz * nz, one = x * nx + y * ny + z * nz;
  return whole > 0 && one > LEAST_HALF * whole && one < (1 - LEAST_HALF) * whole;
}
