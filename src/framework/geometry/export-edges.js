// The exported file's edge topology: is the mesh a slicer reads closed and
// two-faces-per-edge? Pure mesh math, no kernel. It lives under geometry/ because the
// mesh fillet reads it at build time to choose a construction order
// (mesh-fillet.js, apply()); oracle/export-edges.js re-exports it.
//
// A Manifold solid is manifold by construction, but the file is not the solid.
// The 3MF writer welds vertices that sit at the same position
// (geometry/export-weld.js), so two pieces that touch along an edge or at a point
// and stay separate components — or two faces a boolean left exactly coincident —
// become one mesh whose faces share an edge three or four ways. Slicers (Bambu
// Studio says "N non-manifold edges") read exactly that topology, so this check
// welds with the writer's own function and counts edges the way they do: a
// triangle with a repeated corner is dropped, an edge used once is open, an edge
// used more than twice is non-manifold.
//
// The weld is exact, so the result does not depend on where the piece sits on the
// bed or on how finely it is meshed: a mesh that passes here gives a file a slicer
// opens clean. An STL is vertex soup that every slicer re-stitches by position and
// repairs on import, so the same check covers it.
import { weldForExport } from "./export-weld.js";

// { open, nonManifold, at } — `at` the midpoint of the first offending edge in the
// mesh's own coordinates, or null when the mesh is clean. `indices` may be omitted
// for a triangle soup (three vertices per triangle, as the display mesh is): the weld
// re-stitches it by position, exactly as it does the file's.
export function exportEdgeFacts(positions, indices) {
  const tri = indices ?? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  const { verts, tris } = weldForExport(positions, tri);
  // Undirected edge (lo, hi) → triangles using it, in an open-addressed table: this
  // runs on every measure, and a Map of numeric keys costs seconds on a
  // million-triangle mesh.
  const edges = tris.length; // three per triangle, an upper bound on distinct edges
  let cap = 16;
  while (cap < edges * 2) cap *= 2;
  const mask = cap - 1;
  const lo = new Int32Array(cap).fill(-1), hi = new Int32Array(cap), uses = new Uint32Array(cap);
  for (let k = 0; k < tris.length; k += 3) {
    for (let e = 0; e < 3; e++) {
      const u = tris[k + e], w = tris[k + ((e + 1) % 3)];
      const a = u < w ? u : w, b = u < w ? w : u;
      let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & mask;
      while (lo[h] !== -1 && (lo[h] !== a || hi[h] !== b)) h = (h + 1) & mask;
      if (lo[h] === -1) { lo[h] = a; hi[h] = b; }
      uses[h]++;
    }
  }
  // The first offending edge in triangle order, so the location is stable from run
  // to run (the table's own order depends on its size).
  let open = 0, nonManifold = 0;
  for (let h = 0; h < cap; h++) {
    if (lo[h] === -1 || uses[h] === 2) continue;
    if (uses[h] === 1) open++; else nonManifold++;
  }
  let at = null;
  if (open || nonManifold) {
    for (let k = 0; k < tris.length && !at; k += 3) {
      for (let e = 0; e < 3 && !at; e++) {
        const u = tris[k + e], w = tris[k + ((e + 1) % 3)];
        const a = u < w ? u : w, b = u < w ? w : u;
        let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & mask;
        while (lo[h] !== a || hi[h] !== b) h = (h + 1) & mask;
        if (uses[h] !== 2) at = [0, 1, 2].map((i) => (verts[a * 3 + i] + verts[b * 3 + i]) / 2);
      }
    }
  }
  return { open, nonManifold, at };
}
