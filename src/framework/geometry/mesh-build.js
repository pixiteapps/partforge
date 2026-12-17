// Shared triangle-mesh assembly for ring-based Manifold primitives. Both helix-tube
// (a circular profile swept up a helix) and loft (stacked polygon cross-sections)
// build the same way: N-vertex rings stacked in order, stitched with side quads and
// closed with fan caps, then imported via new Manifold(mesh). The winding convention is
// CCW = outward (getting it wrong makes the import throw or come out inverted), so
// these helpers own the winding once for every ring-mesh primitive.

// Stitch side walls between consecutive rings. `V` already holds ringCount rings of
// ringSegs vertices each, ring i occupying indices [i*ringSegs, (i+1)*ringSegs). When
// `closed` also stitches the last ring back to the first (a tube/loop with no caps).
// Winding assumes each ring is CCW viewed from +Z and rings are ordered along +Z.
export function sideQuads(Tr, ringCount, ringSegs, closed = false) {
  const last = closed ? ringCount : ringCount - 1;
  for (let i = 0; i < last; i++) {
    const i0 = i * ringSegs, i1 = ((i + 1) % ringCount) * ringSegs;
    for (let j = 0; j < ringSegs; j++) {
      const a = i0 + j, b = i0 + (j + 1) % ringSegs;
      const cc = i1 + j, dd = i1 + (j + 1) % ringSegs;
      Tr.push(a, dd, cc, a, b, dd);
    }
  }
}

// Add a triangle fan closing one ring around a center point (pushed as a new vertex).
// `flip` reverses the winding: use flip=true for a bottom cap (faces −Z) and flip=false
// for a top cap (faces +Z), so both caps point outward. The center should lie inside the
// ring's polygon (its centroid), so the fan is valid for convex / star-convex rings.
export function fanCap(V, Tr, ringStart, ringSegs, center, flip) {
  const c = V.length / 3;
  V.push(center[0], center[1], center[2]);
  for (let j = 0; j < ringSegs; j++) {
    const a = ringStart + j, b = ringStart + (j + 1) % ringSegs;
    if (flip) Tr.push(c, b, a); else Tr.push(c, a, b);
  }
}

// Reverse the winding of every triangle in `Tr` in place (swap the 2nd and 3rd index of
// each tri). Flips which way all faces point, i.e. turns an inward-facing (negative-volume)
// mesh into an outward-facing one. Used to make loft winding/z-order agnostic.
export function reverseWinding(Tr) {
  for (let t = 0; t < Tr.length; t += 3) { const tmp = Tr[t + 1]; Tr[t + 1] = Tr[t + 2]; Tr[t + 2] = tmp; }
}

// A solid from a stack of equal-size 3-D rings (mesh-fillet's general-chain tools:
// one cross-section per edge vertex, each in its own plane). Consecutive rings are
// stitched by sideQuads; `closed` stitches the last ring back to the first (a loop,
// no caps), otherwise each end ring is capped by a fan from ITS vertex 0 — valid for
// rings star-shaped about vertex 0, which every fillet/chamfer section is (vertex 0
// is the section's corner). Ring orientation is arbitrary: the winding is normalized
// by the mesh's signed volume, because the import throws or comes out inverted
// when it is wrong (see this file's header).
export function ringStackManifold(wasm, rings, { closed = false } = {}) {
  const n = rings[0]?.length ?? 0;
  if (n < 3 || !rings.every((r) => r.length === n)) throw new Error("ringStack: rings must have equal size (≥ 3 points)");
  const V = [], Tr = [];
  for (const ring of rings) for (const p of ring) V.push(p[0], p[1], p[2]);
  sideQuads(Tr, rings.length, n, closed);
  if (!closed) {
    const last = (rings.length - 1) * n;
    for (let j = 1; j + 1 < n; j++) {
      Tr.push(0, j + 1, j);                  // first cap (flip, as fanCap's bottom)
      Tr.push(last, last + j, last + j + 1); // last cap
    }
  }
  let vol6 = 0;
  for (let t = 0; t < Tr.length; t += 3) {
    const a = Tr[t] * 3, b = Tr[t + 1] * 3, c = Tr[t + 2] * 3;
    vol6 += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1])
      - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c])
      + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
  }
  if (vol6 < 0) reverseWinding(Tr);
  return manifoldFromMesh(wasm, V, Tr);
}

// Same import for a mesh whose vertices are ALREADY shared by index (welded) —
// skips `merge()`, which re-derives vertex identity from positions and costs
// about a third of the import on a 200k-triangle mesh. Only for meshes a
// partforge mesher produced with index sharing (implicit/mesher.js); an
// arbitrary soup still goes through manifoldFromMesh.
// `originalID` (optional, from Manifold.reserveIDs) stamps the whole mesh as ONE
// run carrying that id, so the import is already an "original" and needs no
// separate asOriginal() pass.
// `triOwner` (optional, one owner per triangle) with `ids` (owner -> reserved original ID)
// instead partitions the mesh into one run per owner present, the triangles stably sorted
// into owner order — a contact's pieces, each its own surface (implicit/index.js).
// `extra` (optional, `{ per, data }`) interleaves `per` more floats per vertex after its xyz
// (`numProp = 3 + per`; `data` holds nVert · per) — vertex properties Manifold carries
// through every boolean, interpolating them at the vertices a cut creates (the pose
// bindings, mesh-bindings.js).
// `faceID` (optional, one per input triangle) becomes MeshGL.faceID: Manifold keeps it on
// every piece of the triangle through every boolean, and keeps the edges between different
// ids (k.subdiv's ties, subdiv/ties.js, give each limit triangle its own index).
export function manifoldFromWeldedMesh(wasm, V, Tr, originalID, triOwner = null, ids = null, extra = null, faceID = null) {
  const opts = { numProp: 3, vertProperties: Float32Array.from(V), triVerts: Uint32Array.from(Tr) };
  if (faceID) {
    if (faceID.length !== Tr.length / 3) throw new Error(`manifoldFromWeldedMesh: faceID has ${faceID.length} entries, want ${Tr.length / 3}`);
    opts.faceID = Uint32Array.from(faceID);
  }
  if (extra && extra.per > 0) {
    const per = extra.per, np = 3 + per, nV = (V.length / 3) | 0, vp = new Float32Array(nV * np), d = extra.data;
    if (d.length !== nV * per) throw new Error(`manifoldFromWeldedMesh: extra.data has ${d.length} floats, want ${nV * per}`);
    for (let v = 0; v < nV; v++) {
      const o = v * np;
      vp[o] = V[v * 3]; vp[o + 1] = V[v * 3 + 1]; vp[o + 2] = V[v * 3 + 2];
      for (let j = 0; j < per; j++) vp[o + 3 + j] = d[v * per + j];
    }
    opts.numProp = np;
    opts.vertProperties = vp;
  }
  if (triOwner) {
    const nTri = Tr.length / 3, order = Uint32Array.from({ length: nTri }, (_, t) => t);
    order.sort((a, b) => triOwner[a] - triOwner[b] || a - b);   // stable: ties keep triangle order
    const sorted = new Uint32Array(Tr.length), runIndex = [0], runIds = [];
    const sortedFace = opts.faceID ? new Uint32Array(nTri) : null;
    order.forEach((t, i) => {
      sorted.set(opts.triVerts.subarray(3 * t, 3 * t + 3), 3 * i);
      if (sortedFace) sortedFace[i] = opts.faceID[t];
      if (i === 0 || triOwner[t] !== triOwner[order[i - 1]]) { if (i) runIndex.push(3 * i); runIds.push(ids[triOwner[t]]); }
    });
    runIndex.push(Tr.length);
    opts.triVerts = sorted;
    if (sortedFace) opts.faceID = sortedFace;
    opts.runIndex = Uint32Array.from(runIndex);
    opts.runOriginalID = Uint32Array.from(runIds);
  } else {
    // No id given: reserve one, since a mesh with no run ids imports as originalID 0, the
    // id every untracked solid shares (manifold-3d 4).
    opts.runIndex = Uint32Array.of(0, Tr.length);
    opts.runOriginalID = Uint32Array.of(originalID !== undefined ? originalID : wasm.Manifold.reserveIDs(1));
  }
  const mesh = new wasm.Mesh(opts);
  const out = new wasm.Manifold(mesh);
  mesh.delete?.();
  return out;
}

// Import a flat vertex array + triangle indices as a watertight Manifold. merge() welds
// coincident vertices so the constructor sees a closed manifold. Both mesh handles are
// freed here; the caller tracks the returned Manifold.
export function manifoldFromMesh(wasm, V, Tr) {
  // One run with an id of its own: a mesh with no run ids imports as originalID 0, the id
  // every untracked solid shares (manifold-3d 4).
  const mesh = new wasm.Mesh({
    numProp: 3, vertProperties: Float32Array.from(V), triVerts: Uint32Array.from(Tr),
    runIndex: Uint32Array.of(0, Tr.length), runOriginalID: Uint32Array.of(wasm.Manifold.reserveIDs(1)),
  });
  const merged = mesh.merge(); // merge() returns a welded copy (manifold-3d 4)
  mesh.delete?.();
  const out = new wasm.Manifold(merged);
  merged.delete?.();
  return out;
}

// Same import, but with the triangles partitioned into runs carrying pre-reserved
// original IDs (Manifold.reserveIDs), so downstream shading (creased-normals) can
// treat each run as its own surface with its own policy — and the partition
// survives every boolean, exactly like mesh-fillet's blend bands. `runIndex` is in
// triVert units (3 × triangle count, MeshGL convention), first entry 0, last Tr.length.
export function manifoldFromMeshRuns(wasm, V, Tr, runIndex, runOriginalID) {
  const mesh = new wasm.Mesh({
    numProp: 3, vertProperties: Float32Array.from(V), triVerts: Uint32Array.from(Tr),
    runIndex: Uint32Array.from(runIndex), runOriginalID: Uint32Array.from(runOriginalID),
  });
  const merged = mesh.merge(); // merge() returns a welded copy (manifold-3d 4)
  mesh.delete?.();
  const out = new wasm.Manifold(merged);
  merged.delete?.();
  return out;
}
