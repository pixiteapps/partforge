// The debris sweep (mesh-debris.js, the Manifold backend's dropDebris).
//
// Feedback #301 (partforge-cloud): a three-colour panel part — one body per filament
// colour, each the model cut by or intersected with a union of colour masks — ran the
// 4 GB WASM heap out ("Aborted()") on a desktop. Three things were wrong at once:
//   - the colour booleans left dozens of zero-volume slivers in every body (the masks
//     reuse the panel outlines but are placed onto the box sides by a different
//     transform order, so the walls are near-coplanar, not coplanar);
//   - label() swept them with decompose() + compose(), and every piece decompose()
//     returns carries the parent's WHOLE run table, so the second pass held N²·R run
//     records (14.9 million on a 157-piece, 1,088-run body: a 2+ GB spike);
//   - that sweep tested signed volume, so it also dropped a sealed internal void (a
//     large NEGATIVE-volume shell) and filled it in.
import { beforeAll, describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { filterDebris } from "../src/framework/geometry/mesh-debris.js";

let k;
beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  k = createManifoldKernel(wasm, { quality: "preview" });
});

// A closed tetrahedron's triangles (outward winding) on vertices a..a+3.
const tet = (a) => [a, a + 2, a + 1, a, a + 1, a + 3, a + 1, a + 2, a + 3, a + 2, a, a + 3];
const reversed = (tris) => tris.flatMap((_, i) => (i % 3 === 0 ? [tris[i], tris[i + 2], tris[i + 1]] : []));
const meshOf = (verts, tris, runs = [[0, tris.length]]) => ({
  numProp: 3,
  vertProperties: Float32Array.from(verts.flat()),
  triVerts: Uint32Array.from(tris),
  mergeFromVert: new Uint32Array(0),
  mergeToVert: new Uint32Array(0),
  runIndex: Uint32Array.from([0, ...runs.map(([, end]) => end)]),
  runOriginalID: Uint32Array.from(runs.map((_, i) => 100 + i)),
  runTransform: new Float32Array(runs.length * 12),
});
const BIG = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
const flatAt = (x) => [[x, 0, 0], [x + 1, 0, 0], [x, 1, 0], [x + 0.3, 0.3, 0]]; // coplanar: zero volume

describe("filterDebris", () => {
  it("returns null for a single component", () => {
    expect(filterDebris(meshOf(BIG, tet(0)), 1e-6)).toBe(null);
  });

  it("drops a zero-volume component, compacts its vertices and recounts the runs", () => {
    // run 0 = the big tet, run 1 = the flat one, run 2 = a second big tet
    const verts = [...BIG, ...flatAt(20), ...BIG.map(([x, y, z]) => [x + 40, y, z])];
    const tris = [...tet(0), ...tet(4), ...tet(8)];
    const out = filterDebris(meshOf(verts, tris, [[0, 12], [12, 24], [24, 36]]), 1e-6);
    expect(out.dropped).toBe(1);
    expect(out.triVerts.length).toBe(24);
    expect(out.vertProperties.length).toBe(8 * 3);
    expect(Math.max(...out.triVerts)).toBe(7);
    expect([...out.runIndex]).toEqual([0, 12, 24]);   // the emptied run is gone
    expect([...out.runOriginalID]).toEqual([100, 102]);
    expect(out.runTransform.length).toBe(2 * 12);
  });

  it("keeps a sealed void: a large NEGATIVE-volume shell is geometry, not debris", () => {
    const inner = [[1, 1, 1], [3, 1, 1], [1, 3, 1], [1, 1, 3]];
    const out = filterDebris(meshOf([...BIG, ...inner], [...tet(0), ...reversed(tet(4))]), 1e-6);
    expect(out).toBe(null);
  });

  it("joins vertices through the merge pairs, so a seam-split component is one component", () => {
    // the flat tet's last vertex is a property-seam copy of the big tet's apex: merged,
    // the two are ONE component whose volume is the big tet's, so nothing is dropped
    const verts = [...BIG, ...flatAt(20)];
    const m = meshOf(verts, [...tet(0), ...tet(4)]);
    m.mergeFromVert = Uint32Array.from([4]);
    m.mergeToVert = Uint32Array.from([0]);
    expect(filterDebris(m, 1e-6)).toBe(null);
  });
});

// Ten pentagon tiles raised off a box's -X wall, and their colour masks: the SAME
// outlines, taller, placed onto the wall by a different transform order — the walls
// land a few ulps apart, which is what #301's colour masks did.
function tilesAndMasks() {
  let seed = 11;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tiles = [], masks = [];
  for (let i = 0; i < 10; i++) {
    const cx = (r() - 0.5) * 50, cy = 10 + r() * 50, rad = 3 + r() * 6, a0 = r() * 6;
    const poly = Array.from({ length: 5 }, (_, j) => [cx + rad * Math.cos(a0 + (j * 2 * Math.PI) / 5), cy + rad * Math.sin(a0 + (j * 2 * Math.PI) / 5)]);
    tiles.push(k.prism({ points: poly, h: 1.3 }).at([0, 0, -0.3]).rotateY(-90).at([-50, 0, 0]));
    masks.push(k.prism({ points: poly, h: 4 }).at([0, 0, -1]).rotateY(-90).translate([-50, 0, 0]));
  }
  const model = k.box({ size: [100, 70, 73] }).union(k.union(tiles));
  return { model, masks: k.union(masks) };
}
const slivers = (s) => {
  const parts = s._m.decompose();
  try { return parts.filter((p) => Math.abs(p.volume()) < 1e-6).length; } finally { for (const p of parts) p.delete?.(); }
};
const runCount = (s) => { const g = s._m.getMesh(); try { return g.runOriginalID.length; } finally { g.delete?.(); } };

// Zero-volume components in a mesh the kernel handed out (the viewer's and the
// exporters' path), counted with the sweep's own partition.
const meshSlivers = (s) => {
  const { positions, indices } = s.toIndexedMesh();
  const out = filterDebris({
    numProp: 3, vertProperties: positions, triVerts: indices,
    runIndex: Uint32Array.from([0, indices.length]), runOriginalID: Uint32Array.from([1]), runTransform: new Float32Array(12),
  }, 1e-6);
  return out ? out.dropped : 0;
};

describe("the Manifold backend hands out no debris", () => {
  // On manifold-3d 3.5 this cut left zero-volume shells in the solid itself (booleans
  // never read their mesh, so nothing swept them), and the test pinned that they were
  // there. manifold-3d 4 leaves none on this case, so only the hand-out is held; the
  // sweep itself is exercised on built meshes above.
  it("near-coplanar masks leave no slivers in the mesh the kernel hands out", () => {
    const { model, masks } = tilesAndMasks();
    const cut = model.cut(masks);
    expect(meshSlivers(cut)).toBe(0);
    expect(cut.toMesh().positions.length).toBeGreaterThan(0);
  });

  it("label() sweeps the solid itself", () => {
    const { model, masks } = tilesAndMasks();
    expect(slivers(model.cut(masks).label("colour 1"))).toBe(0);
  });

  it("label() does not grow the run table (the decompose/compose sweep multiplied it)", () => {
    // Several separate islands, like a colour body: decompose() handed each island the
    // whole run table and compose() concatenated them, so the label's result held
    // islands × runs. With the debris swept from the mesh the table only ever shrinks.
    const { model, masks } = tilesAndMasks();
    const islands = Array.from({ length: 6 }, (_, i) => k.box({ size: [4, 4, 4] }).at([200 + i * 10, 0, 0]));
    const body = k.union([model.cut(masks), ...islands]);
    expect(runCount(body.label("colour 1"))).toBeLessThanOrEqual(runCount(body));
  });

  it("label() keeps a sealed internal void", () => {
    const hollow = k.box({ size: [20, 20, 20] }).cut(k.box({ size: [10, 10, 10] }).at([0, 0, 5]));
    expect(hollow.volume()).toBeCloseTo(7000, 3);
    expect(hollow.label("shell").volume()).toBeCloseTo(7000, 3);
  });
});
