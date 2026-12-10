// Finds the closed femto-components ("debris") in one MeshGL and returns the mesh
// without them, in ONE linear pass over the mesh the caller already read.
//
// Why not Manifold's decompose() + compose(): every piece decompose() returns
// carries its parent's WHOLE run table (runIndex / runOriginalID / runTransform),
// not just its own runs, and compose() concatenates those tables. A body of N
// components and R runs therefore composes into N·R runs, and decomposing that
// again — the sweep's second pass — hands each of its N pieces all N·R: N²·R run
// records. Feedback #301 measured it on a two-colour panel body: 1,088 runs, 157
// components, 117 kept → 127,296 runs after the compose and 14.9 million across
// the second decompose's pieces, a 2+ GB spike for a 68k-triangle solid, and a
// third colour body crossed the 4 GB WASM heap ("Aborted()"). Working on the
// flat arrays costs O(vertices + triangles + runs) whatever N is.
//
// Components are joined through shared vertices AND through the mesh's merge
// pairs (mergeFromVert → mergeToVert: the two copies of a vertex split at a
// property seam), so a component is exactly what Manifold itself would weld into
// one — the same partition decompose() gives. Volume is the signed tetrahedron
// sum over each component's triangles (positions are the first three properties);
// a component is debris when that volume's MAGNITUDE is under minVolume.
//
//   filterDebris(g, minVolume)
//     → null when nothing is dropped (one component, or every one big enough),
//     → { numProp, vertProperties, triVerts, mergeFromVert, mergeToVert, runIndex,
//         runOriginalID, runTransform, runFlags?, faceID?, halfedgeTangent?,
//         tolerance?, dropped } otherwise — the kept triangles in their original
//         order (so runs stay contiguous), unreferenced vertices compacted away,
//         and runs left empty by the drop removed.
export function filterDebris(g, minVolume) {
  const tv = g.triVerts, np = g.numProp, vp = g.vertProperties;
  const nTri = (tv.length / 3) | 0;
  const nVert = (vp.length / np) | 0;
  if (nTri === 0) return null;

  // Union-find over vertices (path halving, union by index: linear in practice).
  const parent = new Int32Array(nVert);
  for (let i = 0; i < nVert; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const join = (a, b) => {
    a = find(a); b = find(b);
    if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; }
  };
  const mf = g.mergeFromVert, mt = g.mergeToVert;
  const nMerge = mf ? Math.min(mf.length, mt?.length ?? 0) : 0;
  for (let i = 0; i < nMerge; i++) join(mf[i], mt[i]);
  for (let t = 0; t < nTri; t++) { const a = tv[t * 3]; join(a, tv[t * 3 + 1]); join(a, tv[t * 3 + 2]); }

  // Each component's signed volume, keyed by its root vertex.
  const vol = new Map();
  for (let t = 0; t < nTri; t++) {
    const a = tv[t * 3] * np, b = tv[t * 3 + 1] * np, c = tv[t * 3 + 2] * np;
    const ax = vp[a], ay = vp[a + 1], az = vp[a + 2];
    const bx = vp[b], by = vp[b + 1], bz = vp[b + 2];
    const cx = vp[c], cy = vp[c + 1], cz = vp[c + 2];
    const v6 = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const r = find(tv[t * 3]);
    vol.set(r, (vol.get(r) ?? 0) + v6);
  }
  if (vol.size <= 1) return null;
  const drop = new Set();
  // |volume|, never volume: a sealed internal void is its own component with a large
  // NEGATIVE volume (its shell faces inward), and it is real geometry. Testing the signed
  // value — as the decompose() sweep did with `volume() >= DEBRIS_VOL` — dropped it and
  // filled the void in on every label() and fillet of a hollow body. Debris is tiny
  // either way (the measured bubbles were ±1e-16 mm³).
  for (const [r, v6] of vol) if (Math.abs(v6 / 6) < minVolume) drop.add(r);
  if (drop.size === 0) return null;

  // Kept triangles, in order; runs re-counted, empty runs removed.
  const ri = g.runIndex, nRun = ri.length - 1;
  const keepTri = new Uint8Array(nTri);
  let nKeep = 0;
  for (let t = 0; t < nTri; t++) if (!drop.has(find(tv[t * 3]))) { keepTri[t] = 1; nKeep++; }

  const vertMap = new Int32Array(nVert).fill(-1);
  let nV = 0;
  const triVerts = new Uint32Array(nKeep * 3);
  const faceID = g.faceID?.length === nTri ? new Uint32Array(nKeep) : null;
  const tan = g.halfedgeTangent?.length === nTri * 12 ? new Float32Array(nKeep * 12) : null;
  const runIndex = [0], runRows = [];
  let k = 0;
  for (let r = 0; r < nRun; r++) {
    const t0 = ri[r] / 3, t1 = ri[r + 1] / 3;
    const before = k;
    for (let t = t0; t < t1; t++) {
      if (!keepTri[t]) continue;
      for (let j = 0; j < 3; j++) {
        const v = tv[t * 3 + j];
        if (vertMap[v] < 0) vertMap[v] = nV++;
        triVerts[k * 3 + j] = vertMap[v];
      }
      if (faceID) faceID[k] = g.faceID[t];
      if (tan) tan.set(g.halfedgeTangent.subarray(t * 12, t * 12 + 12), k * 12);
      k++;
    }
    if (k > before) { runIndex.push(k * 3); runRows.push(r); }
  }

  const vertProperties = new Float32Array(nV * np);
  for (let v = 0; v < nVert; v++) {
    const n = vertMap[v];
    if (n >= 0) vertProperties.set(vp.subarray(v * np, v * np + np), n * np);
  }
  const from = [], to = [];
  for (let i = 0; i < nMerge; i++) {
    const a = vertMap[mf[i]], b = vertMap[mt[i]];
    if (a >= 0 && b >= 0) { from.push(a); to.push(b); }
  }
  const pick = (arr, width, Ctor) => {
    if (!arr || arr.length < nRun * width) return null;
    const out = new Ctor(runRows.length * width);
    runRows.forEach((r, i) => out.set(arr.subarray(r * width, r * width + width), i * width));
    return out;
  };
  const out = {
    numProp: np, vertProperties, triVerts,
    mergeFromVert: Uint32Array.from(from), mergeToVert: Uint32Array.from(to),
    runIndex: Uint32Array.from(runIndex),
    runOriginalID: pick(g.runOriginalID, 1, Uint32Array) ?? new Uint32Array(0),
    runTransform: pick(g.runTransform, 12, Float32Array) ?? new Float32Array(0),
    dropped: drop.size,
  };
  const flags = pick(g.runFlags, 1, Uint8Array);
  if (flags) out.runFlags = flags;
  if (faceID) out.faceID = faceID;
  if (tan) out.halfedgeTangent = tan;
  if (typeof g.tolerance === "number") out.tolerance = g.tolerance;
  return out;
}
