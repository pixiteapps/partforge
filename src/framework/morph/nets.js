// Surface nets: the triangles of a field's zero surface, with one vertex in each
// grid cell the surface passes through. It runs every frame, so it allocates its
// buffers once and nothing afterwards. No DOM, no three.js, no Node.
import { H, HALF, N } from "./constants.js";

const SLICE = N * N;
const CELLS = N * N * N;
const MAX_VERTICES = 90_000;
const MAX_INDICES = MAX_VERTICES * 6;

// Corner c of a cell is at x = c & 1, y = (c >> 1) & 1, z = c >> 2. Each edge
// joins corner EDGE_FROM[e] to corner EDGE_TO[e].
const EDGE_FROM = Uint8Array.of(0, 2, 4, 6, 0, 1, 4, 5, 0, 1, 2, 3);
const EDGE_TO = Uint8Array.of(1, 3, 5, 7, 2, 3, 6, 7, 4, 5, 6, 7);
const CORNER_OFFSET = Uint32Array.from({ length: 8 }, (_, c) => (c & 1) + N * ((c >> 1) & 1) + SLICE * (c >> 2));
const LEFT_CORNERS = 0b01010101; // the four with x = 0

// The bits of the four corners with x = 1, for the cell whose first such corner is `o`.
const rightCorners = (field, o) => (field[o] < 0 ? 2 : 0) | (field[o + N] < 0 ? 8 : 0)
  | (field[o + SLICE] < 0 ? 32 : 0) | (field[o + SLICE + N] < 0 ? 128 : 0);

// Turns a field of what to add to unit normals, in place, into what run() adds to its
// own in each cell. Those are 4 * H long where the field is a distance.
export function sumOverCells(field) {
  for (let k = 0; k < N - 1; k++) for (let j = 0; j < N - 1; j++) {
    const row = N * j + SLICE * k;
    let left = field[row] + field[row + N] + field[row + SLICE] + field[row + SLICE + N];
    for (let o = row; o < row + N - 1; o++) {
      const right = field[o + 1] + field[o + N + 1] + field[o + SLICE + 1] + field[o + SLICE + N + 1];
      field[o] = ((left + right) / 8) * 4 * H;
      left = right;
    }
  }
  return field;
}

// Returns { positions, normals, indices, run }. run(field) fills the three arrays
// with the field's surface, negative side in, and returns how much of them it
// used: { vertices, indexCount }. The next run overwrites them, and that object.
// `bend` is a prepared shape's, and smooths the normals.
export function createNets() {
  const positions = new Float32Array(MAX_VERTICES * 3);
  const normals = new Float32Array(MAX_VERTICES * 3);
  const indices = new Uint32Array(MAX_INDICES);
  const vertexOfCell = new Int32Array(CELLS);
  const corner = new Float64Array(8); // the field at the current cell's corners
  const used = { vertices: 0, indexCount: 0 };

  function placeVertices(field, bend) {
    vertexOfCell.fill(-1);
    let vertices = 0;
    for (let k = 0; k < N - 1; k++) for (let j = 0; j < N - 1; j++) {
      const row = N * j + SLICE * k;
      // One bit for each corner that is inside. Along a row, a cell's left corners
      // are the last cell's right ones, so only four are read for each cell.
      let insideCorners = rightCorners(field, row);
      for (let i = 0; i < N - 1; i++) {
        const cell = row + i;
        insideCorners = (insideCorners >> 1) & LEFT_CORNERS | rightCorners(field, cell + 1);
        if (insideCorners === 0 || insideCorners === 255) continue;
        for (let c = 0; c < 8; c++) corner[c] = field[cell + CORNER_OFFSET[c]];
        // Out of room: the surface is left incomplete, but quads skip the missing
        // vertices, so nothing out of range is drawn.
        if (vertices === MAX_VERTICES) return vertices;

        // The vertex is the average of the points where the surface cuts the cell's edges.
        let x = 0, y = 0, z = 0, cuts = 0;
        for (let e = 0; e < 12; e++) {
          const from = EDGE_FROM[e], to = EDGE_TO[e];
          const start = corner[from], end = corner[to];
          if (start < 0 === end < 0) continue;
          const t = start / (start - end);
          const fromX = from & 1, fromY = (from >> 1) & 1, fromZ = from >> 2;
          x += fromX + t * ((to & 1) - fromX);
          y += fromY + t * (((to >> 1) & 1) - fromY);
          z += fromZ + t * ((to >> 2) - fromZ);
          cuts++;
        }
        const at = 3 * vertices;
        positions[at] = -HALF + (i + x / cuts) * H;
        positions[at + 1] = -HALF + (j + y / cuts) * H;
        positions[at + 2] = -HALF + (k + z / cuts) * H;

        // The normal is the field's gradient across the cell.
        let gx = corner[1] - corner[0] + corner[3] - corner[2] + corner[5] - corner[4] + corner[7] - corner[6];
        let gy = corner[2] - corner[0] + corner[3] - corner[1] + corner[6] - corner[4] + corner[7] - corner[5];
        let gz = corner[4] - corner[0] + corner[5] - corner[1] + corner[6] - corner[2] + corner[7] - corner[3];
        if (bend) {
          gx += bend[0][cell];
          gy += bend[1][cell];
          gz += bend[2][cell];
        }
        const length = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
        normals[at] = gx / length;
        normals[at + 1] = gy / length;
        normals[at + 2] = gz / length;
        vertexOfCell[cell] = vertices++;
      }
    }
    return vertices;
  }

  // Two triangles over the four cells around a grid edge the surface crosses.
  // Returns the new index count.
  function addQuad(count, cellA, cellB, cellC, cellD, startInside) {
    const a = vertexOfCell[cellA], b = vertexOfCell[cellB], c = vertexOfCell[cellC], d = vertexOfCell[cellD];
    if (a < 0 || b < 0 || c < 0 || d < 0 || count + 6 > MAX_INDICES) return count;
    indices[count] = a;
    indices[count + 1] = startInside ? b : c;
    indices[count + 2] = startInside ? c : b;
    indices[count + 3] = a;
    indices[count + 4] = startInside ? c : d;
    indices[count + 5] = startInside ? d : c;
    return count + 6;
  }

  function joinVertices(field) {
    let count = 0;
    for (let k = 1; k < N - 1; k++) for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const o = i + N * j + SLICE * k;
      const inside = field[o] < 0;
      if (inside !== field[o + 1] < 0) count = addQuad(count, o - N - SLICE, o - SLICE, o, o - N, inside);
      if (inside !== field[o + N] < 0) count = addQuad(count, o - 1 - SLICE, o - 1, o, o - SLICE, inside);
      if (inside !== field[o + SLICE] < 0) count = addQuad(count, o - 1 - N, o - N, o, o - 1, inside);
    }
    return count;
  }

  return {
    positions,
    normals,
    indices,
    run(field, bend = null) {
      used.vertices = placeVertices(field, bend);
      used.indexCount = joinVertices(field);
      return used;
    },
  };
}
