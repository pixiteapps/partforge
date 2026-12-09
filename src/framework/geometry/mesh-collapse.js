// Collapse sub-resolution edges out of a closed triangle mesh, keeping it manifold.
//
// Why: a blend's cutter tools meet the wall they are tangent to at points that agree
// only to float noise, so the boolean leaves CLUSTERS of vertices a fraction of a
// micron apart, joined by needle triangles (measured on the roundAll prism fast path:
// three to five vertices within 5e-7 mm where a rim band meets the wall). Manifold
// computes in double, where they are distinct and the mesh is sound. But a mesh is
// read out in float32, and some of those vertices round to the SAME float32: the
// 3MF file then shares an edge three or four ways — a zero-width fin a slicer counts
// as non-manifold. Manifold's simplify() leaves them, because it will not collapse
// an edge between two surfaces (runs) — and every cluster sits on exactly such a seam.
//
// This collapses each edge shorter than `eps` by merging its two vertices, which is
// the edge collapse simplify() would do, run boundaries ignored. Each collapse must
// pass the LINK CONDITION (the two vertices share exactly the two neighbours across
// the edge), which is what keeps the mesh manifold; an edge that fails it, or that is
// not shared by exactly two triangles, is left alone. The two triangles on the edge
// are dropped; every other triangle keeps its run and face, so the result shades and
// draws its lines as before. Positions move by less than `eps`.
//
// Pure: takes and returns plain typed arrays, so it runs on a MeshGL's fields.

// { vertProperties, numProp, triVerts, faceID?, runIndex? } → the same fields after
// the collapse, or null when nothing was collapsed. `runIndex` (in triVerts entries,
// Manifold's spelling) is recounted over the surviving triangles.
export function collapseShortEdges({ vertProperties, numProp, triVerts, faceID, runIndex }, eps) {
  const nV = vertProperties.length / numProp, nT = triVerts.length / 3;
  const tri = Int32Array.from(triVerts);
  const alive = new Uint8Array(nT).fill(1);
  const P = (v, j) => vertProperties[v * numProp + j];
  const dist = (a, b) => Math.hypot(P(a, 0) - P(b, 0), P(a, 1) - P(b, 1), P(a, 2) - P(b, 2));

  // candidate edges, shortest first
  const seen = new Set(), cand = [];
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const u = tri[t * 3 + e], w = tri[t * 3 + ((e + 1) % 3)];
    const a = u < w ? u : w, b = u < w ? w : u;
    const d = dist(a, b);
    if (d >= eps) continue;
    const key = a * nV + b;
    if (seen.has(key)) continue;
    seen.add(key);
    cand.push([d, a, b]);
  }
  if (!cand.length) return null;
  cand.sort((x, y) => x[0] - y[0]);

  const vertTris = Array.from({ length: nV }, () => []);
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) vertTris[tri[t * 3 + e]].push(t);
  const has = (t, v) => tri[t * 3] === v || tri[t * 3 + 1] === v || tri[t * 3 + 2] === v;
  const neighbours = (v) => {
    const s = new Set();
    for (const t of vertTris[v]) if (alive[t]) for (let e = 0; e < 3; e++) if (tri[t * 3 + e] !== v) s.add(tri[t * 3 + e]);
    return s;
  };

  const gone = new Uint8Array(nV);
  let collapsed = 0;
  for (const [, a, b] of cand) {
    if (gone[a] || gone[b]) continue;
    const shared = vertTris[a].filter((t) => alive[t] && has(t, b));
    if (shared.length !== 2) continue;
    const opp = new Set();
    for (const t of shared) for (let e = 0; e < 3; e++) { const v = tri[t * 3 + e]; if (v !== a && v !== b) opp.add(v); }
    if (opp.size !== 2) continue;
    const nb = neighbours(b);
    let ok = true;
    for (const v of neighbours(a)) if (v !== b && nb.has(v) && !opp.has(v)) { ok = false; break; }
    if (!ok) continue;
    // merge b into a: drop the two triangles on the edge, re-point the rest
    for (const t of shared) alive[t] = 0;
    for (const t of vertTris[b]) {
      if (!alive[t]) continue;
      for (let e = 0; e < 3; e++) if (tri[t * 3 + e] === b) tri[t * 3 + e] = a;
      vertTris[a].push(t);
    }
    vertTris[b] = [];
    gone[b] = 1;
    collapsed++;
  }
  if (!collapsed) return null;

  return compact(vertProperties, numProp, tri, alive, faceID, runIndex, collapsed);
}

// Join vertices at the same float32 position and cancel the zero-volume flaps that
// exposes: two triangles on the same three points with opposite winding (a sheet of
// no thickness, left where two cutter tools pass within a float step of each other).
// Deleting such a pair removes nothing solid. The result is kept only when it is a
// closed, consistently wound, two-triangles-per-edge mesh — what the 3MF file and the
// slicer will read — and null is returned otherwise (or when nothing changed), so a
// mesh this cannot fully clean is left exactly as it was.
export function cancelFlaps({ vertProperties, numProp, triVerts, faceID, runIndex }) {
  if (numProp !== 3) return null;
  const nV = vertProperties.length / 3, nT = triVerts.length / 3;
  const key = (v) => `${vertProperties[v * 3]},${vertProperties[v * 3 + 1]},${vertProperties[v * 3 + 2]}`;
  const canon = new Int32Array(nV), first = new Map();
  let merged = 0;
  for (let v = 0; v < nV; v++) {
    const k = key(v), c = first.get(k);
    if (c === undefined) { first.set(k, v); canon[v] = v; } else { canon[v] = c; merged++; }
  }
  if (!merged) return null;
  const tri = Int32Array.from(triVerts, (v) => canon[v]);
  const alive = new Uint8Array(nT).fill(1);
  let changed = false;
  // index-degenerate triangles carry no surface
  for (let t = 0; t < nT; t++) {
    const a = tri[t * 3], b = tri[t * 3 + 1], c = tri[t * 3 + 2];
    if (a === b || b === c || a === c) { alive[t] = 0; changed = true; }
  }
  // opposite-wound twins: same sorted corners, opposite cyclic order
  const bySet = new Map();
  const sortedKey = (t) => [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]].sort((x, y) => x - y).join(",");
  const sameWinding = (s, t) => {
    for (let r = 0; r < 3; r++)
      if (tri[s * 3] === tri[t * 3 + r] && tri[s * 3 + 1] === tri[t * 3 + ((r + 1) % 3)]) return true;
    return false;
  };
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue;
    const k = sortedKey(t), list = bySet.get(k);
    if (!list) { bySet.set(k, [t]); continue; }
    const twin = list.findIndex((s) => alive[s] && !sameWinding(s, t));
    if (twin >= 0) { alive[list[twin]] = 0; alive[t] = 0; list.splice(twin, 1); changed = true; }
    else list.push(t);
  }
  // validate: every directed edge once, and its reverse once
  const directed = new Set();
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue;
    for (let e = 0; e < 3; e++) {
      const k = tri[t * 3 + e] * nV + tri[t * 3 + ((e + 1) % 3)];
      if (directed.has(k)) return null;
      directed.add(k);
    }
  }
  for (const k of directed) {
    const a = Math.floor(k / nV), b = k % nV;
    if (!directed.has(b * nV + a)) return null;
  }
  return compact(vertProperties, 3, tri, alive, faceID, runIndex, merged + (changed ? 1 : 0));
}

function compact(vertProperties, numProp, tri, alive, faceID, runIndex, collapsed) {
  const nV = vertProperties.length / numProp, nT = tri.length / 3;
  const remap = new Int32Array(nV).fill(-1);
  const props = [], tv = [], fid = [];
  let nv = 0;
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue;
    for (let e = 0; e < 3; e++) {
      const v = tri[t * 3 + e];
      if (remap[v] === -1) {
        remap[v] = nv++;
        for (let j = 0; j < numProp; j++) props.push(vertProperties[v * numProp + j]);
      }
      tv.push(remap[v]);
    }
    if (faceID) fid.push(faceID[t]);
  }
  let runs = null;
  if (runIndex) {
    runs = new Uint32Array(runIndex.length);
    let kept = 0;
    for (let r = 0; r + 1 < runIndex.length; r++) {
      runs[r] = kept * 3;
      for (let t = runIndex[r] / 3; t < runIndex[r + 1] / 3; t++) kept += alive[t];
    }
    runs[runIndex.length - 1] = kept * 3;
  }
  return {
    vertProperties: Float32Array.from(props),
    triVerts: Uint32Array.from(tv),
    faceID: faceID ? Uint32Array.from(fid) : faceID,
    runIndex: runs ?? runIndex,
    collapsed,
  };
}
