// The one spelling of how an exported mesh is welded and written, shared by the 3MF
// writer (threemf.js) and the oracle's export-edge check (oracle/export-edges.js),
// so the check judges exactly the topology the file carries.
//
// Weld vertices at the SAME position into one id and drop triangles left with a
// repeated corner. 3MF reads topology from indices (STL is vertex soup that a
// slicer re-stitches by position), so two triangles meeting along an edge must
// cite the same two vertex ids or each counts that edge as its own boundary. The
// OCCT backend triangulates every B-rep face on its own and hands back one copy of
// each seam vertex per adjacent face; those copies are bit-identical, so an exact
// weld closes the mesh.
//
// The weld is EXACT on purpose. It once rounded to 0.1 µm first, and that broke
// sound Manifold output: Manifold computes in double, so a boolean can leave two
// faces a few hundred nanometres apart, and rounding collapsed that sliver and left
// the faces around it sharing an edge three or four ways — a non-manifold file from
// a manifold solid (feedback #296). Exact matching keeps the kernel's own topology.
// What it still merges is two pieces that touch at exactly the same coordinates
// (an edge kiss), which the slicer sees too and the oracle reports.
//
// The written numbers are each coordinate's shortest decimal that reads back to the
// same float32 (`exportCoord`), so two vertices the weld keeps apart never print as
// one point. Most CAD coordinates still print short ("12.5"); only off-grid values
// need the full nine digits.
//
// It runs on every measure (the oracle's check), so it works in a typed-array hash
// table rather than string keys: about 0.15 µs a vertex instead of 4 µs, which is
// the difference between unnoticed and seconds on a million-triangle mesh.

// Bits of a coordinate for hashing; -0 is folded into 0 by the caller.
const bitsF = new Float64Array(1);
const bitsU = new Uint32Array(bitsF.buffer);
const hashOf = (v) => {
  bitsF[0] = v;
  return Math.imul(bitsU[0], 0x9e3779b1) ^ Math.imul(bitsU[1], 0x85ebca6b);
};

export function weldForExport(positions, indices) {
  const nIn = positions.length / 3;
  let cap = 16;
  while (cap < nIn * 2) cap *= 2;
  const mask = cap - 1;
  const slot = new Int32Array(cap).fill(-1); // hash slot → canonical vertex id
  const q = new Float64Array(nIn * 3); // canonical id → x,y,z
  let distinct = 0;
  const canon = new Uint32Array(nIn);
  for (let i = 0, v = 0; i < positions.length; i += 3, v++) {
    // Keyed on the float32 that is written (`exportCoord`), so two ids never print
    // as one point; `+ 0` folds -0 into 0, so the zeros weld and never print "-0".
    const x = Math.fround(positions[i]) + 0, y = Math.fround(positions[i + 1]) + 0, z = Math.fround(positions[i + 2]) + 0;
    let h = (hashOf(x) ^ Math.imul(hashOf(y), 31) ^ Math.imul(hashOf(z), 961)) & mask;
    let id;
    for (;;) {
      id = slot[h];
      if (id === -1) {
        id = distinct++;
        slot[h] = id;
        q[id * 3] = x; q[id * 3 + 1] = y; q[id * 3 + 2] = z;
        break;
      }
      if (q[id * 3] === x && q[id * 3 + 1] === y && q[id * 3 + 2] === z) break;
      h = (h + 1) & mask;
    }
    canon[v] = id;
  }
  // Emit vertices in order of first use by a surviving triangle, so a vertex left
  // behind by a dropped degenerate never ships as an unreferenced <vertex>.
  const emitted = new Int32Array(distinct).fill(-1); // canonical id → written vertex index
  const verts = new Float64Array(distinct * 3), tris = new Uint32Array(indices.length);
  let nv = 0, nt = 0;
  const emit = (id) => {
    let at = emitted[id];
    if (at === -1) {
      at = nv++;
      emitted[id] = at;
      for (let j = 0; j < 3; j++) verts[at * 3 + j] = q[id * 3 + j];
    }
    return at;
  };
  for (let k = 0; k < indices.length; k += 3) {
    const a = canon[indices[k]], b = canon[indices[k + 1]], c = canon[indices[k + 2]];
    if (a === b || b === c || a === c) continue; // a repeated corner — carries no surface
    tris[nt++] = emit(a); tris[nt++] = emit(b); tris[nt++] = emit(c);
  }
  return { verts: verts.subarray(0, nv * 3), tris: tris.subarray(0, nt) };
}

// A coordinate as written: the shortest decimal that reads back to the same float32
// (export meshes are float32). Tries the 0.1 µm grid first, which covers almost every
// CAD coordinate, then adds significant digits; nine always round-trip a float32.
export function exportCoord(v) {
  const f = Math.fround(v);
  const grid = Math.round(f * 1e4) / 1e4;
  if (Math.fround(grid) === f) return String(grid + 0);
  for (let p = 6; p < 9; p++) {
    const n = Number(f.toPrecision(p));
    if (Math.fround(n) === f) return String(n);
  }
  return String(Number(f.toPrecision(9)));
}
