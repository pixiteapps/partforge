// test/helpers/mesh-topology.js
// Closed-manifold checks for indexed triangle meshes.
import { weldForExport } from "../../src/framework/geometry/export-weld.js";
export function edgeCheck(indices) {
  const half = new Map();
  for (let t = 0; t < indices.length; t += 3) for (let c = 0; c < 3; c++) {
    const a = indices[t + c], b = indices[t + ((c + 1) % 3)];
    const key = `${a},${b}`;
    half.set(key, (half.get(key) ?? 0) + 1);
  }
  let boundary = 0, nonManifold = 0, misoriented = 0;
  for (const [key, count] of half) {
    const [a, b] = key.split(",");
    const back = half.get(`${b},${a}`) ?? 0;
    if (count > 1) misoriented++;
    if (back === 0) boundary++;
    else if (back > 1) nonManifold++;
  }
  return { boundary, nonManifold, misoriented };
}

export function eulerChar(positions, indices) {
  const used = new Set(indices), edges = new Set();
  for (let t = 0; t < indices.length; t += 3) for (let c = 0; c < 3; c++) {
    const a = indices[t + c], b = indices[t + ((c + 1) % 3)];
    edges.add(a < b ? `${a},${b}` : `${b},${a}`);
  }
  return used.size - edges.size + indices.length / 3;
}

export function volume(positions, indices) {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
    v += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
      - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
      + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  return v / 6;
}

/** Number of connected shells: triangles joined through shared vertex indices. */
export function componentCount(indices) {
  const parent = new Map();
  const find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  for (const v of indices) if (!parent.has(v)) parent.set(v, v);
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(indices[t]);
    for (let c = 1; c < 3; c++) { const b = find(indices[t + c]); if (b !== a) parent.set(b, a); }
  }
  let roots = 0;
  for (const [v, p] of parent) if (v === p) roots++;
  return roots;
}

// The closed shells of a mesh as an export sees it: the positions welded exactly as the
// 3MF writer welds them (weldForExport), then split into connected sets of triangles.
// Each shell's signed volume: positive for a piece, negative for a void inside one.
// `indices` may be omitted for a triangle soup, as Solid#toMesh() returns.
export function meshShells(positions, indices) {
  const { verts, tris } = weldForExport(positions, indices ?? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i));
  const parent = Int32Array.from({ length: verts.length / 3 }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < tris.length; t += 3) {
    const a = find(tris[t]);
    parent[find(tris[t + 1])] = a;
    parent[find(tris[t + 2])] = a;
  }
  const shells = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    const root = find(tris[t]);
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]].map((v) => 3 * v);
    const v = verts[a] * (verts[b + 1] * verts[c + 2] - verts[b + 2] * verts[c + 1])
      - verts[a + 1] * (verts[b] * verts[c + 2] - verts[b + 2] * verts[c])
      + verts[a + 2] * (verts[b] * verts[c + 1] - verts[b + 1] * verts[c]);
    shells.set(root, (shells.get(root) ?? 0) + v / 6);
  }
  return [...shells.values()].map((volume) => ({ volume }));
}
