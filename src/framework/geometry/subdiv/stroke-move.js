// The strokes' move: a smooth mesh in, the mesh with its folds, soft shapes and panels out
// (docs/superpowers/specs/2026-12-30-surface-strokes-design.md, "How it is built"). The
// worker's build and the viewer's drag both run this one function. Pure: no kernel, no DOM.
//
// Weights: { count, start, kind, vertex, w, rim }, which vertices each stroke reaches and how
// strongly, whatever its depth. Stroke s owns the entries start[s] … start[s + 1]; `kind`
// has one value a stroke. `w` is 0 to 1. `rim` is the share of a fold's depth the skin
// beside it is raised by, 0 for the other kinds.

export const SOFT = 0, FOLD = 1, PANEL = 2;

// Vertex normals of a triangle mesh, into `out`: each triangle adds its unit normal to
// its three corners (a degenerate triangle adds nothing), then each sum is normalised.
export function vertexNormals(P, I, out) {
  out.fill(0);
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(l > 0)) continue;
    nx /= l; ny /= l; nz /= l;
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
  }
  // Normalised before interpolation, so a corner with many triangles around it does not
  // outweigh the vertex's own place on its triangle.
  for (let i = 0; i < out.length; i += 3) {
    const len = Math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i + 2]);
    if (len > 0) { out[i] /= len; out[i + 1] /= len; out[i + 2] /= len; }
  }
  return out;
}

// `positions` moved by `distance` (one a vertex) times `ease` along `normals`, in place. A
// vertex with nowhere to go keeps its exact coordinates.
function moveAlong(positions, normals, distance, ease) {
  for (let v = 0, o = 0; v < distance.length; v++, o += 3) {
    if (distance[v] === 0 || ease?.[v] === 0) continue;   // eased to 0, even an endless distance is none
    const d = ease ? ease[v] * distance[v] : distance[v];
    positions[o] += d * normals[o]; positions[o + 1] += d * normals[o + 1]; positions[o + 2] += d * normals[o + 2];
  }
}

// Each vertex's soft height: the strokes add up.
function softHeights({ count, start, kind, vertex, w }, amounts, out) {
  out.fill(0);
  let any = false;
  for (let s = 0; s < count; s++) {
    if (kind[s] !== SOFT || amounts[s] === 0) continue;
    const amount = amounts[s];
    for (let i = start[s]; i < start[s + 1]; i++) out[vertex[i]] += amount * w[i];
    any = true;
  }
  return any;
}

// Each vertex's height from folds and panels: the deepest cut and the highest rim, and
// within a panel the height of the one that holds the vertex most (of two that hold it
// equally, the first listed).
function crispHeights({ count, start, kind, vertex, w, rim }, amounts, out, { cut, lift, inside, panel }) {
  cut.fill(0); lift.fill(0); inside.fill(0); panel.fill(0);
  let any = false;
  for (let s = 0; s < count; s++) {
    const amount = amounts[s];
    if (kind[s] === FOLD && amount !== 0) {
      for (let i = start[s]; i < start[s + 1]; i++) {
        const v = vertex[i], down = amount * w[i], up = amount * rim[i];
        if (down > cut[v]) cut[v] = down;
        if (up > lift[v]) lift[v] = up;
      }
      any = true;
    } else if (kind[s] === PANEL) {
      for (let i = start[s]; i < start[s + 1]; i++) {
        const v = vertex[i];
        if (w[i] > inside[v]) { inside[v] = w[i]; panel[v] = amount; }
      }
      any ||= amount !== 0;
    }
  }
  if (any) for (let v = 0; v < out.length; v++) out[v] = (1 - inside[v]) * (lift[v] - cut[v]) + inside[v] * panel[v];
  return any;
}

/**
 * The mesh `positions` / `indices` moved by its strokes: soft strokes along the smooth
 * surface's normals, then folds and panels along the normals that leaves.
 * @param {Float64Array} positions  the smooth surface, 3 per vertex; not changed
 * @param {Uint32Array} indices
 * @param {object} weights  see the top of this file
 * @param {ArrayLike<number>} amounts  per stroke: a soft stroke's or panel's signed height,
 *   a fold's depth (mm)
 * @param {Float32Array | null} ease  per vertex, the share of its move it makes; null is all
 * @param {object} [scratch]  kept by the caller between calls, holds the working arrays
 * @returns {{ positions: Float64Array, normals: Float64Array }} both new, the normals those
 *   of the moved mesh
 */
export function moveStrokes(positions, indices, weights, amounts, ease = null, scratch = {}) {
  const count = positions.length / 3;
  if (scratch.height?.length !== count) {
    for (const name of ["height", "cut", "lift", "inside", "panel"]) scratch[name] = new Float64Array(count);
  }
  const moved = positions.slice(), normals = vertexNormals(positions, indices, new Float64Array(positions.length));
  if (softHeights(weights, amounts, scratch.height)) {
    moveAlong(moved, normals, scratch.height, ease);
    vertexNormals(moved, indices, normals);
  }
  if (crispHeights(weights, amounts, scratch.height, scratch)) {
    moveAlong(moved, normals, scratch.height, ease);
    vertexNormals(moved, indices, normals);
  }
  return { positions: moved, normals };
}
