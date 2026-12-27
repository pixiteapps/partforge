// Meshes to a signed distance grid, which the morph animation's later steps
// sample. Runs in a Web Worker: no DOM, no three.js, no Node.
//
// A grid point is addressed i + N*j + N*N*k and sits at -HALF + i*H on each
// axis. Values are negative inside any of the meshes, exact within BAND of a
// surface, approximate beyond, and clamped to ±CLAMP.
//
// The distance is to the nearest face of ANY mesh, faces buried where meshes
// overlap included. So the sign says whether a point is inside, but the size of
// a negative value is not always the depth below the outside. An inside point
// exactly on a face is -0.
import { BALL_COLOR, BAND, CLAMP, H, HALF, N } from "./constants.js";

const SLICE = N * N;
const CELLS = N * N * N;
const ROUNDING = 1e-9; // more than squared distances here are ever rounded by
const UNREACHED = 9; // farther than any distance in the grid
// The vertical lines that decide inside and outside are nudged off the grid, by
// different amounts in x and y, so none of them hits a triangle edge exactly.
const LINE_NUDGE_X = 1.7e-5;
const LINE_NUDGE_Y = 2.9e-5;

const coordinate = (i) => -HALF + i * H;
const COORDINATES = Float64Array.from({ length: N }, (_, i) => coordinate(i));
const gridIndex = (v) => (v + HALF) / H;
const clampUnit = (s) => (s < 0 ? 0 : s > 1 ? 1 : s);

// Centres the meshes on their shared bounding box and scales them so its longest
// half-side is 1: normalized = (p - center) * scale. Inputs are not modified.
export function normalizeMeshes(meshes) {
  const indexed = meshes.map((mesh) => ({
    ...mesh,
    indices: mesh.indices
      ? Uint32Array.from(mesh.indices)
      : Uint32Array.from({ length: mesh.positions.length / 3 }, (_, i) => i),
  }));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { positions, indices } of indexed) {
    for (const vertex of indices) {
      for (let axis = 0; axis < 3; axis++) {
        const v = positions[3 * vertex + axis];
        // Math.min and Math.max carry a NaN through to the size check below.
        min[axis] = Math.min(min[axis], v);
        max[axis] = Math.max(max[axis], v);
      }
    }
  }
  // With no triangles the size is -Infinity, so this also refuses an empty list.
  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(size > 0 && size < Infinity)) throw new Error("morph: empty mesh");

  const center = min.map((low, axis) => (low + max[axis]) / 2);
  const scale = 2 / size;
  return {
    meshes: indexed.map(({ positions, indices, normals, color, metalness, roughness }) => ({
      positions: Float32Array.from(positions, (v, i) => (v - center[i % 3]) * scale),
      indices,
      normals: normals ? Float32Array.from(normals, (v) => (Number.isFinite(v) ? v : 0)) : null,
      color: color ?? BALL_COLOR,
      metalness,
      roughness,
    })),
    center,
    scale,
  };
}

// The signed distance grid of normalized, indexed meshes. `nearest`, when given, is
// filled with the triangle nearest to each point within BAND, counted through all the
// meshes, and -1 elsewhere.
export function signedGrid(meshes, nearest = new Int32Array(CELLS)) {
  nearest.fill(-1);
  let triangle = 0;
  const distance = new Float32Array(CELLS).fill(UNREACHED);
  const inside = new Uint8Array(CELLS);
  // Inside and outside are decided one mesh at a time, so that overlapping
  // meshes add up to their union.
  for (const { positions, indices } of meshes) {
    const columns = new Array(SLICE); // where each vertical grid line crosses this mesh
    for (let t = 0; t < indices.length; t += 3) {
      const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
      measureTriangle(distance, nearest, triangle++, columns, positions, a, b, c);
    }
    markInside(inside, columns);
  }
  sweepOutward(distance);
  for (let o = 0; o < CELLS; o++) {
    const d = Math.min(CLAMP, distance[o]);
    distance[o] = inside[o] ? -d : d;
  }
  return distance;
}

// Lowers `distance` to the exact distance from one triangle at the grid points
// within BAND of it, notes it as the nearest there, and records where the vertical
// grid lines cross it.
// a, b, c are the offsets of its corners in `positions`.
function measureTriangle(distance, nearest, triangle, columns, positions, a, b, c) {
  const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
  const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
  const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
  // Edges a→b and a→c, their dot products, and the face normal.
  const e0x = bx - ax, e0y = by - ay, e0z = bz - az;
  const e1x = cx - ax, e1y = cy - ay, e1z = cz - az;
  const e00 = e0x * e0x + e0y * e0y + e0z * e0z;
  const e01 = e0x * e1x + e0y * e1y + e0z * e1z;
  const e11 = e1x * e1x + e1y * e1y + e1z * e1z;
  const det = e00 * e11 - e01 * e01;
  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const normalLength = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  const bcLength = e00 - 2 * e01 + e11; // squared length of edge b→c

  const first = (p, q, r) => Math.max(0, Math.ceil(gridIndex(Math.min(p, q, r) - BAND)));
  const last = (p, q, r) => Math.min(N - 1, Math.floor(gridIndex(Math.max(p, q, r) + BAND)));
  const i0 = first(ax, bx, cx), i1 = last(ax, bx, cx);
  const j0 = first(ay, by, cy), j1 = last(ay, by, cy);
  const k0 = first(az, bz, cz), k1 = last(az, bz, cz);
  // Most triangles are far smaller than BAND, and most points near one already have a
  // nearer one. The distance to the triangle's box, which is never more than the
  // distance to the triangle, passes over those points cheaply.
  const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
  const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
  const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
    const y = COORDINATES[j], z = COORDINATES[k];
    const py = y - ay, pz = z - az;
    const boxY = y < minY ? minY - y : y > maxY ? y - maxY : 0;
    const boxZ = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
    const boxRow = boxY * boxY + boxZ * boxZ;
    const row = N * j + SLICE * k;
    const planeRow = py * ny + pz * nz;
    for (let i = i0; i <= i1; i++) {
      const o = row + i;
      const x = COORDINATES[i], soFar = distance[o];
      const boxX = x < minX ? minX - x : x > maxX ? x - maxX : 0;
      if (boxX * boxX + boxRow > soFar * soFar + ROUNDING) continue;
      const px = x - ax;
      const planeDistance = Math.abs(px * nx + planeRow) / normalLength;
      if (planeDistance >= BAND || planeDistance >= soFar) continue;
      const p0 = px * e0x + py * e0y + pz * e0z;
      const p1 = px * e1x + py * e1y + pz * e1z;
      // Barycentric coordinates of the point's foot on the plane.
      const u = det > 1e-20 ? (e11 * p0 - e01 * p1) / det : -1;
      const v = det > 1e-20 ? (e00 * p1 - e01 * p0) / det : -1;
      let d = planeDistance;
      if (!(u >= 0 && v >= 0 && u + v <= 1)) {
        // The foot is outside the triangle: the nearest point is on an edge.
        const pp = px * px + py * py + pz * pz;
        const squared = (s, t) => pp - 2 * (s * p0 + t * p1) + s * s * e00 + 2 * s * t * e01 + t * t * e11;
        const alongAB = e00 ? clampUnit(p0 / e00) : 0;
        const alongAC = e11 ? clampUnit(p1 / e11) : 0;
        const alongBC = bcLength ? clampUnit((p1 - p0 + e00 - e01) / bcLength) : 0;
        d = Math.sqrt(Math.max(0, Math.min(squared(alongAB, 0), squared(0, alongAC), squared(1 - alongBC, alongBC))));
      }
      if (d < soFar) {
        distance[o] = d;
        nearest[o] = triangle;
      }
    }
  }

  if (Math.abs(nz) <= 1e-14) return; // seen edge on: no vertical line crosses it
  const lineFirst = (p, q, r) => Math.max(0, Math.ceil(gridIndex(Math.min(p, q, r)) - 1));
  const lineLast = (p, q, r) => Math.min(N - 1, Math.floor(gridIndex(Math.max(p, q, r)) + 1));
  const facing = Math.sign(nz);
  for (let j = lineFirst(ay, by, cy); j <= lineLast(ay, by, cy); j++) {
    for (let i = lineFirst(ax, bx, cx); i <= lineLast(ax, bx, cx); i++) {
      const x = coordinate(i) + LINE_NUDGE_X - ax, y = coordinate(j) + LINE_NUDGE_Y - ay;
      const u = (x * e1y - y * e1x) / nz;
      const v = (y * e0x - x * e0y) / nz;
      if (u < 0 || v < 0 || u + v > 1) continue;
      (columns[i + N * j] ??= []).push({ z: az + u * e0z + v * e1z, facing });
    }
  }
}

// Walks each vertical grid line upwards, counting the winding number. An outward
// surface faces down where the line enters it and up where the line leaves.
function markInside(inside, columns) {
  for (let column = 0; column < SLICE; column++) {
    const crossings = columns[column];
    if (!crossings) continue;
    crossings.sort((first, second) => first.z - second.z);
    let winding = 0, next = 0;
    for (let k = 0; k < N; k++) {
      const z = coordinate(k);
      while (next < crossings.length && crossings[next].z <= z) winding -= crossings[next++].facing;
      if (winding > 0) inside[column + SLICE * k] = 1;
    }
  }
}

// Beyond the band only a rough distance is needed: one sweep forwards and one
// backwards carry it outwards, each point reading the 13 neighbours behind it.
function sweepOutward(distance) {
  const behind = [];
  for (let dk = -1; dk <= 0; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    if (dk * 9 + dj * 3 + di >= 0) continue;
    behind.push({ di, dj, dk, offset: di + N * dj + SLICE * dk, length: H * Math.sqrt(di * di + dj * dj + dk * dk) });
  }
  const onFace = (i) => i === 0 || i === N - 1;
  for (const direction of [1, -1]) {
    for (let step = 0; step < CELLS; step++) {
      const o = direction > 0 ? step : CELLS - 1 - step;
      if (distance[o] < BAND) continue;
      const i = o % N, j = ((o / N) | 0) % N, k = (o / SLICE) | 0;
      const edge = onFace(i) || onFace(j) || onFace(k);
      for (const { di, dj, dk, offset, length } of behind) {
        // A neighbour past a face of the grid would be a point from its far side.
        if (edge) {
          const ni = i + direction * di, nj = j + direction * dj, nk = k + direction * dk;
          if (ni < 0 || ni >= N || nj < 0 || nj >= N || nk < 0 || nk >= N) continue;
        }
        const through = distance[o + direction * offset] + length;
        if (through < distance[o]) distance[o] = through;
      }
    }
  }
}
