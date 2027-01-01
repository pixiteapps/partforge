// Two questions about a triangle mesh, answered through a uniform grid of its triangles:
// the point of it nearest to a place, and the first point of it met from one side. Used to
// lay surface strokes (stroke-place.js, stroke-weigh.js). Pure: no kernel, no DOM.
import { hypot3 } from "../js-math.js";

const CELLS_PER_TRIANGLE = 2;
const MAX_CELLS = 2_000_000, MAX_ACROSS = 65_535;   // the second is what a Uint16Array holds
const CELL_STEP = 1.1;
// How far outside a triangle (as a share of it) a line still meets it, so that a line down
// a shared edge meets one of the two.
const EDGE_SLACK = 1e-9;

/**
 * @param {{ positions: ArrayLike<number>, indices: ArrayLike<number> }} mesh
 * @returns {{ nearest: Function, drop: Function, normal: Function, size: number }}
 *   A hit is { x, y, z, tri }. `size` is the diagonal of the mesh's box.
 */
export function meshGrid({ positions: P, indices: I }) {
  const triangles = I.length / 3;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    const c = i % 3;
    if (P[i] < lo[c]) lo[c] = P[i];
    if (P[i] > hi[c]) hi[c] = P[i];
  }
  const size = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  for (let c = 0; c < 3; c++) { lo[c] -= 1e-6 * size; hi[c] += 1e-6 * size; }
  const span = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  // The finest cell, in even steps down, that keeps to the number of cells wanted.
  const wantedCells = Math.min(MAX_CELLS, CELLS_PER_TRIANGLE * triangles);
  const dimsAt = (edge) => span.map((s) => Math.max(1, Math.ceil(s / edge)));
  const fits = ([x, y, z]) => x * y * z <= wantedCells && Math.max(x, y, z) <= MAX_ACROSS;
  let cell = size;
  while (fits(dimsAt(cell / CELL_STEP))) cell /= CELL_STEP;
  const dims = dimsAt(cell);
  const cellOf = (v, c) => Math.min(dims[c] - 1, Math.max(0, Math.floor((v - lo[c]) / cell)));

  // The triangles of each cell, as one list: a triangle is in every cell its box meets.
  const boxes = new Uint16Array(6 * triangles), start = new Uint32Array(dims[0] * dims[1] * dims[2] + 1);
  for (let t = 0; t < triangles; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], d = 3 * I[3 * t + 2];
    for (let c = 0; c < 3; c++) {
      boxes[6 * t + c] = cellOf(Math.min(P[a + c], P[b + c], P[d + c]), c);
      boxes[6 * t + 3 + c] = cellOf(Math.max(P[a + c], P[b + c], P[d + c]), c);
    }
  }
  function eachCell(t, visit) {
    const b = 6 * t;
    for (let z = boxes[b + 2]; z <= boxes[b + 5]; z++)
      for (let y = boxes[b + 1]; y <= boxes[b + 4]; y++)
        for (let x = boxes[b]; x <= boxes[b + 3]; x++) visit((z * dims[1] + y) * dims[0] + x, t);
  }
  const count = (k) => { start[k + 1]++; };
  for (let t = 0; t < triangles; t++) eachCell(t, count);
  for (let k = 1; k < start.length; k++) start[k] += start[k - 1];
  const list = new Uint32Array(start[start.length - 1]), end = start.slice();
  const put = (k, t) => { list[end[k]++] = t; };
  for (let t = 0; t < triangles; t++) eachCell(t, put);

  const seen = new Uint32Array(triangles);
  let query = 0;

  // The nearest point so far of one search.
  let best = Infinity, bestTri = -1, bestX = 0, bestY = 0, bestZ = 0;
  // Ericson, Real-Time Collision Detection, 5.1.5. A triangle with no area can give NaN,
  // which is never nearer.
  function tryTriangle(t, x, y, z) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const ux = P[b] - ax, uy = P[b + 1] - ay, uz = P[b + 2] - az;
    const vx = P[c] - ax, vy = P[c + 1] - ay, vz = P[c + 2] - az;
    const px = x - ax, py = y - ay, pz = z - az;
    const d1 = ux * px + uy * py + uz * pz, d2 = vx * px + vy * py + vz * pz;
    let u = 0, v = 0;
    if (d1 > 0 || d2 > 0) {
      const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz;
      const d3 = d1 - uu, d4 = d2 - uv, d5 = d1 - uv, d6 = d2 - vv;
      const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
      if (d3 >= 0 && d4 <= d3) u = 1;
      else if (d6 >= 0 && d5 <= d6) v = 1;
      else if (vc <= 0 && d1 >= 0 && d3 <= 0) u = d1 / (d1 - d3);
      else if (vb <= 0 && d2 >= 0 && d6 <= 0) v = d2 / (d2 - d6);
      else if (va <= 0 && d4 >= d3 && d5 >= d6) { v = (d4 - d3) / (d4 - d3 + d5 - d6); u = 1 - v; }
      else { const sum = va + vb + vc; u = vb / sum; v = vc / sum; }
    }
    const qx = ax + u * ux + v * vx, qy = ay + u * uy + v * vy, qz = az + u * uz + v * vz;
    const d = (x - qx) * (x - qx) + (y - qy) * (y - qy) + (z - qz) * (z - qz);
    if (d < best) { best = d; bestTri = t; bestX = qx; bestY = qy; bestZ = qz; }
  }

  // How far `v` is from cell i of axis c, squared.
  const apart = (v, c, i) => {
    const from = lo[c] + i * cell, off = v < from ? from - v : v > from + cell ? v - from - cell : 0;
    return off * off;
  };

  /**
   * The mesh's nearest point to a place. `near`, a triangle known to be close, makes it
   * quicker and does not change the distance found.
   */
  function nearest(x, y, z, near = -1) {
    // A place absurdly far away would overflow when squared. The box is what matters there.
    const far = 1e6 * size;
    const px = Math.min(hi[0] + far, Math.max(lo[0] - far, x)), py = Math.min(hi[1] + far, Math.max(lo[1] - far, y)), pz = Math.min(hi[2] + far, Math.max(lo[2] - far, z));
    query++;
    best = Infinity; bestTri = -1;
    if (near >= 0) { seen[near] = query; tryTriangle(near, px, py, pz); }
    const cx = cellOf(px, 0), cy = cellOf(py, 1), cz = cellOf(pz, 2);
    const rings = Math.max(...dims);
    for (let r = 0; r < rings; r++) {
      // Everything in ring r and beyond is at least r - 1 cells away.
      if (r > 1 && best <= (r - 1) * (r - 1) * cell * cell) break;
      for (let iz = Math.max(0, cz - r); iz <= Math.min(dims[2] - 1, cz + r); iz++) {
        const dz = apart(pz, 2, iz);
        if (dz >= best) continue;
        for (let iy = Math.max(0, cy - r); iy <= Math.min(dims[1] - 1, cy + r); iy++) {
          const dyz = dz + apart(py, 1, iy);
          if (dyz >= best) continue;
          const shell = iz === cz - r || iz === cz + r || iy === cy - r || iy === cy + r;
          for (let ix = cx - r; ix <= cx + r; ix += shell || r === 0 ? 1 : 2 * r) {
            if (ix < 0 || ix >= dims[0] || dyz + apart(px, 0, ix) >= best) continue;
            const k = (iz * dims[1] + iy) * dims[0] + ix;
            for (let i = start[k]; i < start[k + 1]; i++) {
              const t = list[i];
              if (seen[t] !== query) { seen[t] = query; tryTriangle(t, px, py, pz); }
            }
          }
        }
      }
    }
    return { x: bestX, y: bestY, z: bestZ, tri: bestTri };
  }

  // Where the line through (x, y, z) along (dx, dy, dz) meets triangle t, as a distance
  // along it, or -Infinity.
  function meets(t, x, y, z, dx, dy, dz) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const hx = dy * vz - dz * vy, hy = dz * vx - dx * vz, hz = dx * vy - dy * vx;
    const det = ux * hx + uy * hy + uz * hz;
    if (det === 0) return -Infinity;
    const sx = x - P[a], sy = y - P[a + 1], sz = z - P[a + 2];
    const u = (sx * hx + sy * hy + sz * hz) / det;
    if (!(u >= -EDGE_SLACK && u <= 1 + EDGE_SLACK)) return -Infinity;
    const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
    const v = (dx * qx + dy * qy + dz * qz) / det;
    if (!(v >= -EDGE_SLACK && u + v <= 1 + EDGE_SLACK)) return -Infinity;
    return (vx * qx + vy * qy + vz * qz) / det;
  }

  /** The first point of the mesh met by sliding in from the unit direction `d` onto `p`'s line along it, or null. */
  function drop(p, d) {
    // The stretch of the line inside the box, walked from its +d end.
    const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const back = (mid[0] - p[0]) * d[0] + (mid[1] - p[1]) * d[1] + (mid[2] - p[2]) * d[2];
    const o = [0, 1, 2].map((c) => p[c] + back * d[c]);   // the line's point nearest the box's middle
    let from = Infinity, to = -Infinity;
    for (let c = 0; c < 3; c++) {
      if (d[c] === 0) { if (!(o[c] >= lo[c] && o[c] <= hi[c])) return null; continue; }
      const a = (lo[c] - o[c]) / d[c], b = (hi[c] - o[c]) / d[c];
      from = Math.min(from, Math.max(a, b));
      to = Math.max(to, Math.min(a, b));
    }
    if (!(from >= to)) return null;
    const at = [0, 1, 2].map((c) => cellOf(o[c] + from * d[c], c));
    query++;
    let hit = -Infinity, tri = -1;
    for (;;) {
      // Where the line leaves this cell, going against d.
      let leave = -Infinity, axis = -1;
      for (let c = 0; c < 3; c++) {
        if (d[c] === 0) continue;
        const wall = (lo[c] + (at[c] + (d[c] > 0 ? 0 : 1)) * cell - o[c]) / d[c];
        if (wall > leave) { leave = wall; axis = c; }
      }
      const k = (at[2] * dims[1] + at[1]) * dims[0] + at[0];
      for (let i = start[k]; i < start[k + 1]; i++) {
        const t = list[i];
        if (seen[t] === query) continue;
        seen[t] = query;
        const m = meets(t, o[0], o[1], o[2], d[0], d[1], d[2]);
        if (m > hit) { hit = m; tri = t; }
      }
      if (hit >= leave) break;
      at[axis] += d[axis] > 0 ? -1 : 1;
      if (at[axis] < 0 || at[axis] >= dims[axis]) break;
    }
    return tri < 0 ? null : { x: o[0] + hit * d[0], y: o[1] + hit * d[1], z: o[2] + hit * d[2], tri };
  }

  /** Triangle `t`'s unit normal, or zeros when it has no area. */
  function normal(t) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = hypot3(x, y, z);
    return l > 0 ? [x / l, y / l, z / l] : [0, 0, 0];
  }

  return { nearest, drop, normal, size };
}
