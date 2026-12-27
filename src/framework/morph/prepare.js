// Prepares a forge for the goo to grow into: its distance fields, and its real
// mesh with a second set of positions that lie on the goo, where the mesh takes
// over. Runs in a Web Worker: no DOM, no Node.
import { BufferAttribute, BufferGeometry } from "three";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { FAT, MAX_EDGE } from "./constants.js";
import { blurGrid, MIDDLE_LIMIT, sampleGrid, sealGrid } from "./field.js";
import { normalizeMeshes, signedGrid } from "./grid.js";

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
const PUFF_STEPS = 5;
const PUFF_STEP = 0.02; // the farthest a vertex moves in one of those steps

// meshes: [{ positions, indices?, normals?, color? }] in any frame. A point p of
// theirs is (p - center) * scale in the shape's.
export function prepareShape(meshes) {
  const { meshes: normalized, center, scale } = normalizeMeshes(meshes);
  const grid = signedGrid(normalized);
  const sealed = sealGrid(grid);
  const split = normalized.map(splitLargeTriangles);
  const goo = puff(split.map((mesh) => mesh.positions), grid);
  const prepared = split.map((mesh, m) => ({ ...mesh, ...goo[m], color: normalized[m].color }));
  return { meshes: prepared, grid, sealed, blurred: blurGrid(sealed), middle: areaCentre(prepared), center, scale };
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
function puff(soups, grid) {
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
    sampleGrid(grid, x, y, z, at);
    const steepness = Math.hypot(at[1], at[2], at[3]);
    if (steepness > STEEP) {
      nx = at[1] / steepness;
      ny = at[2] / steepness;
      nz = at[3] / steepness;
    }
    pointGoo[p] = x; pointGoo[p + 1] = y; pointGoo[p + 2] = z;
    pointNormal[p] = nx; pointNormal[p + 1] = ny; pointNormal[p + 2] = nz;
  }
  // Gives every vertex its point's three numbers.
  const spread = (values, pointOf) => {
    const out = new Float32Array(3 * pointOf.length);
    for (let i = 0; i < out.length; i++) out[i] = values[pointOf[(i / 3) | 0] + (i % 3)];
    return out;
  };
  return pointsOf.map((pointOf) => ({ gooPositions: spread(pointGoo, pointOf), gooNormals: spread(pointNormal, pointOf) }));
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
