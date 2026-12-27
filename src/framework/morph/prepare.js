// Prepares a forge for the goo to grow into: its distance fields, and its real
// mesh with a second set of positions that lie on the goo, where the mesh takes
// over. Runs in a Web Worker: no DOM, no Node.
import { BufferAttribute, BufferGeometry } from "three";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { FAT, H, HALF, MAX_EDGE, N } from "./constants.js";
import { blurGrid, MIDDLE_LIMIT, sampleGrid, sealGrid } from "./field.js";
import { normalizeMeshes, signedGrid } from "./grid.js";
import { sumOverCells } from "./nets.js";

// Each pass halves one edge of a triangle. Stopping before every edge is short
// enough leaves edges split on one side only, which open as cracks when puffed.
// The largest triangles that fit the normalized frame need 11 passes. A mesh stops
// as soon as nothing is left to split.
const SPLIT_PASSES = 12;
const WELD = 8000; // vertices are one point when they agree to 1/WELD
const WELD_SPAN = 2 * WELD + 3; // weld steps across the normalized frame, and to spare
// Face normals that add up to less than this around a point cancel out.
const CANCELLED = 1e-3;
const STEEP = 0.3; // a gradient that clearly points outwards; a true distance has 1
const SMOOTH = 0.7; // cosine of the most a normal leans from its triangle's; past that it is no use
const SHOWS = 0.005; // a triangle this far out of the goo shows through it
const PUFF_STEPS = 5;
const PUFF_STEP = 0.02; // the farthest a vertex moves in one of those steps

// meshes: [{ positions, indices?, normals?, color? }] in any frame. A point p of
// theirs is (p - center) * scale in the shape's.
export function prepareShape(meshes) {
  const { meshes: normalized, center, scale } = normalizeMeshes(meshes);
  const nearest = new Int32Array(N * N * N);
  const grid = signedGrid(normalized, nearest);
  const bend = smoothing(normalized, nearest);
  const sealed = sealGrid(grid);
  const split = normalized.map(splitLargeTriangles);
  const goo = puff(split.map((mesh) => mesh.positions), grid, bend);
  const prepared = split.map((mesh, m) => {
    const { color, metalness, roughness } = normalized[m];
    return { ...mesh, ...goo[m], color, metalness, roughness };
  });
  return { meshes: prepared, grid, sealed, blurred: blurGrid(sealed), bend: bend.map(sumOverCells), middle: areaCentre(prepared), center, scale };
}

// The mesh un-indexed, with triangles small enough to bend onto the goo.
function splitLargeTriangles({ positions, normals, indices }) {
  const indexed = new BufferGeometry();
  indexed.setAttribute("position", new BufferAttribute(positions, 3));
  if (normals) indexed.setAttribute("normal", new BufferAttribute(normals, 3));
  indexed.setIndex(new BufferAttribute(indices, 1));
  const soup = indexed.toNonIndexed();
  if (!normals) soup.computeVertexNormals(); // un-indexed, so these are the faces' own
  const { position, normal } = new TessellateModifier(MAX_EDGE, SPLIT_PASSES).modify(soup).attributes;
  return { positions: position.array, normals: normal.array };
}

// Where each vertex of the real meshes sits on the goo, and the goo's normal there:
// { gooPositions, gooNormals } for each array of `soups`. Vertices at one position
// get one answer, whichever mesh they are in, so no crack opens inside a mesh and
// two meshes that touch do not grow into each other.
function puff(soups, grid, bend) {
  const { pointsOf, places } = weld(soups);
  const outward = pointNormals(soups, pointsOf, places.length);
  const pointGoo = new Float32Array(places.length);
  const pointNormal = new Float32Array(places.length);
  const at = new Float64Array(4); // the grid's value and gradient
  for (let p = 0; p < places.length; p += 3) {
    let length = Math.hypot(outward[p], outward[p + 1], outward[p + 2]);
    if (length < CANCELLED) {
      // Faces back to back, as in a fold of no thickness or a joint between two
      // meshes: what is left of their sum is rounding, and could point into the
      // forge. Ask the grid.
      sampleGrid(grid, places[p], places[p + 1], places[p + 2], at);
      const steepness = Math.hypot(at[1], at[2], at[3]);
      if (steepness > STEEP) {
        for (let axis = 0; axis < 3; axis++) outward[p + axis] = at[axis + 1];
        length = steepness;
      }
    }
    length ||= 1;
    let nx = outward[p] / length, ny = outward[p + 1] / length, nz = outward[p + 2] / length;
    let x = places[p] + nx * FAT, y = places[p + 1] + ny * FAT, z = places[p + 2] + nz * FAT;
    // Step along the gradient onto the surface where the grid is FAT.
    for (let step = 0; step < PUFF_STEPS; step++) {
      sampleGrid(grid, x, y, z, at);
      const off = at[0] - FAT;
      const slope = at[1] ** 2 + at[2] ** 2 + at[3] ** 2;
      // Too deep, so inside another piece; or too flat to say which way is out.
      if (off < -PUFF_STEP || slope < 0.1) break;
      const move = Math.max(-PUFF_STEP, Math.min(PUFF_STEP, off / slope));
      x -= at[1] * move;
      y -= at[2] * move;
      z -= at[3] * move;
    }
    // The normal as the goo's own are made: from the corners of a cell, here one with
    // the point in its middle.
    let gx = 0, gy = 0, gz = 0, bx = 0, by = 0, bz = 0;
    for (let c = 0; c < 8; c++) {
      const sx = c & 1 ? 1 : -1, sy = c & 2 ? 1 : -1, sz = c & 4 ? 1 : -1;
      const cx = x + sx * H / 2, cy = y + sy * H / 2, cz = z + sz * H / 2;
      const value = valueAt(grid, cx, cy, cz, at) / (4 * H);
      gx += sx * value;
      gy += sy * value;
      gz += sz * value;
      bx += valueAt(bend[0], cx, cy, cz, at) / 8;
      by += valueAt(bend[1], cx, cy, cz, at) / 8;
      bz += valueAt(bend[2], cx, cy, cz, at) / 8;
    }
    if (Math.hypot(gx, gy, gz) > STEEP) {
      nx = gx;
      ny = gy;
      nz = gz;
    }
    nx += bx;
    ny += by;
    nz += bz;
    length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    pointGoo[p] = x; pointGoo[p + 1] = y; pointGoo[p + 2] = z;
    pointNormal[p] = nx; pointNormal[p + 1] = ny; pointNormal[p + 2] = nz;
  }
  tuckIn(pointGoo, pointNormal, pointsOf, grid);
  // Gives every vertex its point's three numbers.
  const spread = (values, pointOf) => {
    const out = new Float32Array(3 * pointOf.length);
    for (let i = 0; i < out.length; i++) out[i] = values[pointOf[(i / 3) | 0] + (i % 3)];
    return out;
  };
  return pointsOf.map((pointOf) => ({ gooPositions: spread(pointGoo, pointOf), gooNormals: spread(pointNormal, pointOf) }));
}

// Where the goo turns inwards, as beside a small piece on a large face, a triangle with
// its corners on the goo still bridges the turn and shows through it. Such corners are
// moved in by as much as the triangle's edges and middle stick out.
function tuckIn(pointGoo, pointNormal, pointsOf, grid) {
  const depth = new Float32Array(pointGoo.length / 3);
  const at = new Float64Array(4);
  const weights = [[1 / 2, 1 / 2, 0], [0, 1 / 2, 1 / 2], [1 / 2, 0, 1 / 2], [1 / 3, 1 / 3, 1 / 3]];
  for (const pointOf of pointsOf) for (let t = 0; t < pointOf.length; t += 3) {
    const a = pointOf[t], b = pointOf[t + 1], c = pointOf[t + 2];
    for (const [wa, wb, wc] of weights) {
      const along = (axis) => wa * pointGoo[a + axis] + wb * pointGoo[b + axis] + wc * pointGoo[c + axis];
      sampleGrid(grid, along(0), along(1), along(2), at);
      const out = at[0] - FAT;
      if (out <= SHOWS) continue;
      for (const p of [a, b, c]) depth[p / 3] = Math.max(depth[p / 3], out);
    }
  }
  for (let i = 0; i < pointGoo.length; i++) pointGoo[i] -= pointNormal[i] * depth[(i / 3) | 0];
}

const valueAt = (field, x, y, z, at) => {
  sampleGrid(field, x, y, z, at);
  return at[0];
};

// A model's curved faces are flat triangles that its normals make look smooth. The goo
// takes its normals from distances, which know nothing of that, so each triangle would
// show on it. This is what to add to them: at each grid point, how the normal of the
// nearest triangle there differs from the triangle's own. [x, y, z], a field for each.
function smoothing(meshes, nearest) {
  const bend = [0, 1, 2].map(() => new Float32Array(N * N * N));
  const starts = []; // each mesh's first triangle, as `nearest` counts them
  let count = 0;
  for (const { indices } of meshes) {
    starts.push(count);
    count += indices.length / 3;
  }
  for (let o = 0; o < nearest.length; o++) {
    if (nearest[o] < 0) continue;
    let m = meshes.length - 1;
    while (starts[m] > nearest[o]) m--;
    const { positions, normals, indices } = meshes[m];
    if (!normals) continue;
    const t = 3 * (nearest[o] - starts[m]);
    const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
    const e0x = positions[b] - positions[a], e0y = positions[b + 1] - positions[a + 1], e0z = positions[b + 2] - positions[a + 2];
    const e1x = positions[c] - positions[a], e1y = positions[c + 1] - positions[a + 1], e1z = positions[c + 2] - positions[a + 2];
    const fx = e0y * e1z - e0z * e1y, fy = e0z * e1x - e0x * e1z, fz = e0x * e1y - e0y * e1x;
    const squared = fx * fx + fy * fy + fz * fz;
    if (!(squared > 0)) continue;
    // Where the point's foot is on the triangle, as weights of b and c.
    const px = -HALF + (o % N) * H - positions[a];
    const py = -HALF + (((o / N) | 0) % N) * H - positions[a + 1];
    const pz = -HALF + ((o / (N * N)) | 0) * H - positions[a + 2];
    let u = Math.max(0, ((py * e1z - pz * e1y) * fx + (pz * e1x - px * e1z) * fy + (px * e1y - py * e1x) * fz) / squared);
    let v = Math.max(0, ((e0y * pz - e0z * py) * fx + (e0z * px - e0x * pz) * fy + (e0x * py - e0y * px) * fz) / squared);
    const over = Math.max(1, u + v);
    u /= over;
    v /= over;
    const mixed = (axis) => normals[a + axis] * (1 - u - v) + normals[b + axis] * u + normals[c + axis] * v;
    const nx = mixed(0), ny = mixed(1), nz = mixed(2);
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz), area = Math.sqrt(squared);
    if (nx * fx + ny * fy + nz * fz < SMOOTH * length * area) continue;
    const qx = nx / length - fx / area, qy = ny / length - fy / area, qz = nz / length - fz / area;
    // Off a triangle's edge the distance leans by itself; only the rest is missing.
    let dx = px - u * e0x - v * e1x, dy = py - u * e0y - v * e1y, dz = pz - u * e0z - v * e1z;
    const away = Math.sqrt(dx * dx + dy * dy + dz * dz) * (dx * fx + dy * fy + dz * fz < 0 ? -1 : 1) || 1;
    dx = dx / away - fx / area; dy = dy / away - fy / area; dz = dz / away - fz / area;
    const most = qx * qx + qy * qy + qz * qz;
    const share = most > 0 ? 1 - Math.min(1, Math.max(0, (dx * qx + dy * qy + dz * qz) / most)) : 0;
    bend[0][o] = qx * share;
    bend[1][o] = qy * share;
    bend[2][o] = qz * share;
  }
  // The corners of the goo's cells are up to one point past BAND, so the values are
  // carried one point on.
  const steps = [1, -1, N, -N, N * N, -N * N];
  for (let o = 0; o < nearest.length; o++) {
    if (nearest[o] >= 0) continue;
    let from = 0;
    for (const step of steps) if (nearest[o + step] >= 0) from++;
    if (from === 0) continue;
    for (const step of steps) {
      if (!(nearest[o + step] >= 0)) continue;
      for (const field of bend) field[o] += field[o + step] / from;
    }
  }
  return bend;
}

// The distinct positions of all the soups, in `places`, three numbers each.
// pointsOf[mesh][vertex] is where in `places` that vertex's position starts.
function weld(soups) {
  const seen = new Map();
  const places = [];
  const step = (v) => Math.round(v * WELD) + WELD + 1;
  const pointsOf = soups.map((positions) => {
    const pointOf = new Uint32Array(positions.length / 3);
    for (let vertex = 0; vertex < pointOf.length; vertex++) {
      const x = positions[3 * vertex], y = positions[3 * vertex + 1], z = positions[3 * vertex + 2];
      const key = step(x) + WELD_SPAN * (step(y) + WELD_SPAN * step(z));
      let point = seen.get(key);
      if (point === undefined) {
        point = places.length;
        seen.set(key, point);
        places.push(x, y, z);
      }
      pointOf[vertex] = point;
    }
    return pointOf;
  });
  return { pointsOf, places };
}

// The sum of the face normals around each point, weighted by the faces' angles
// there, so that how a surface is split into triangles does not matter.
// Laid out like weld's `places`.
function pointNormals(soups, pointsOf, size) {
  const sums = new Float64Array(size);
  soups.forEach((positions, mesh) => addFaceNormals(sums, positions, pointsOf[mesh]));
  return sums;
}

function addFaceNormals(sums, positions, pointOf) {
  for (let t = 0; t < pointOf.length; t += 3) {
    const a = 3 * t, b = a + 3, c = a + 6;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    const bcx = positions[c] - positions[b], bcy = positions[c + 1] - positions[b + 1], bcz = positions[c + 2] - positions[b + 2];
    const fx = aby * acz - abz * acy, fy = abz * acx - abx * acz, fz = abx * acy - aby * acx;
    const length = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (!(length > 0)) continue;
    const add = (corner, angle) => {
      const p = pointOf[t + corner];
      sums[p] += (fx / length) * angle;
      sums[p + 1] += (fy / length) * angle;
      sums[p + 2] += (fz / length) * angle;
    };
    add(0, angleBetween(abx, aby, abz, acx, acy, acz));
    add(1, angleBetween(bcx, bcy, bcz, -abx, -aby, -abz));
    add(2, angleBetween(-acx, -acy, -acz, -bcx, -bcy, -bcz));
  }
}

function angleBetween(ux, uy, uz, vx, vy, vz) {
  const lengths = Math.sqrt((ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz));
  return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / lengths)));
}

// The centre of all the triangles' area, where the ball sits. For a very lopsided
// forge it is brought in to where the whole ball fits in the grid.
function areaCentre(meshes) {
  let total = 0;
  const sum = [0, 0, 0];
  for (const { positions } of meshes) {
    for (let t = 0; t < positions.length; t += 9) {
      const ux = positions[t + 3] - positions[t], uy = positions[t + 4] - positions[t + 1], uz = positions[t + 5] - positions[t + 2];
      const vx = positions[t + 6] - positions[t], vy = positions[t + 7] - positions[t + 1], vz = positions[t + 8] - positions[t + 2];
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); // twice it, like every other
      total += area;
      for (let axis = 0; axis < 3; axis++) {
        sum[axis] += (area * (positions[t + axis] + positions[t + 3 + axis] + positions[t + 6 + axis])) / 3;
      }
    }
  }
  if (!(total > 0)) throw new Error("morph: empty mesh");
  return sum.map((v) => Math.max(-MIDDLE_LIMIT, Math.min(MIDDLE_LIMIT, v / total)));
}
