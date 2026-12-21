// k.implicit surfaces shade from the field's own normals (field-normals.js): the engine's
// cleanup records the field's unit gradient at every vertex, the backend keeps it per original
// ID, and toMesh shades each corner of such a run with it — carried through the run's
// transform — where the vertex is still one the engine made. Cut faces, seam vertices and
// everything that is not an implicit surface keep creased-normals' normals exactly.
import { describe, expect, test } from "vitest";
import { bootManifoldKernel, buildView } from "../src/testing.js";
import { creasedNormals } from "../src/framework/geometry/creased-normals.js";
import { applyFieldNormals, fieldNormalRecord, FIELD_NORMAL_GUARD } from "../src/framework/geometry/field-normals.js";
import { setCoreEnabled } from "../src/framework/core/core.js";
import { SOLID_CACHE_BYTES } from "../src/framework/geometry/manifold-backend.js";

const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const unit = (v) => { const L = Math.hypot(...v); return v.map((x) => x / L); };
const angle = (a, b) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

// An ellipsoid: convex, and its surface normal at p is (x/a², y/b², z/c²) — a true normal to
// check shading against, anisotropic enough that a wrong rotation or scale shows.
const R = [10, 6, 4];
const ELLIPSOID = { root: { kind: "ellipsoid", r: R }, preview: 0.8 };
const trueNormal = ([x, y, z]) => unit([x / R[0] ** 2, y / R[1] ** 2, z / R[2] ** 2]);

// The normals creased-normals alone gives the solid's mesh: what toMesh gave before this pass.
function averaged(k, solid) {
  const g = solid._m.getMesh();
  try {
    const policies = new Map();
    for (const id of new Set(g.runOriginalID)) { const p = k._shadingPolicy(id); if (p) policies.set(id, p); }
    return creasedNormals(g, { policies });
  } finally {
    g.delete?.();
  }
}

// Per-corner angle (deg) between `normals` and the true normal at the corner's position, the
// position first taken back to the ellipsoid's frame by `back` and the normal by `turn`.
function errors(mesh, normals = mesh.normals, back = (p) => p, turn = (n) => n) {
  const P = mesh.positions, out = [];
  for (let c = 0; c < P.length / 3; c++) {
    const p = back([P[3 * c], P[3 * c + 1], P[3 * c + 2]]);
    out.push(angle(turn([normals[3 * c], normals[3 * c + 1], normals[3 * c + 2]]), trueNormal(p)));
  }
  return out;
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

describe("field normals reach toMesh", () => {
  test("a plain implicit shades from the field", async () => {
    const k = await bootManifoldKernel();
    const solid = k.implicit(ELLIPSOID);
    const mesh = solid.toMesh(), before = averaged(k, solid);
    expect(bytes(mesh.positions).equals(bytes(before.positions))).toBe(true);
    expect(bytes(mesh.edges).equals(bytes(before.edges))).toBe(true);
    const now = errors(mesh), then = errors(mesh, before.normals);
    // The field normal at each vertex is the surface's (the stencil's error is far under a
    // degree on a body this smooth); the facet average is several times further off.
    expect(Math.max(...now)).toBeLessThan(0.5);
    expect(mean(now)).toBeLessThan(mean(then) / 4);
  });

  const C = [12, -7, 5];
  const rot = (deg, [x, y, z]) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c * x - s * y, s * x + c * y, z]; };
  // Each: the solid, a map from the mesh frame back to the ellipsoid's, and the normal turned
  // the same way (a rotation's inverse; a mirror's own; a uniform scale leaves directions).
  const CASES = {
    translate: { make: (s) => s.translate(C), back: (p) => p.map((x, i) => x - C[i]), turn: (n) => n },
    rotate: { make: (s) => s.rotate(37, [0, 0, 0], [0, 0, 1]).translate(C), back: (p) => rot(-37, p.map((x, i) => x - C[i])), turn: (n) => rot(-37, n) },
    mirror: { make: (s) => s.translate(C).mirror("YZ"), back: ([x, y, z]) => [-x - C[0], y - C[1], z - C[2]], turn: ([x, y, z]) => [-x, y, z] },
    scale: { make: (s) => s.translate(C).scale(1.5, [0, 0, 0]), back: (p) => p.map((x, i) => x / 1.5 - C[i]), turn: (n) => n },
  };
  for (const [name, { make, back, turn }] of Object.entries(CASES)) {
    test(`${name}: the normal is carried with the solid, pointing out`, async () => {
      const k = await bootManifoldKernel();
      const solid = make(k.implicit(ELLIPSOID));
      const mesh = solid.toMesh();
      const err = errors(mesh, mesh.normals, back, turn);
      expect(Math.max(...err)).toBeLessThan(0.5);   // outward too: an inward normal is 180° off
      expect(mean(err)).toBeLessThan(mean(errors(mesh, averaged(k, solid).normals, back, turn)) / 4);
    });
  }

  test("a cut face keeps its flat normals and the seam stays hard", async () => {
    const k = await bootManifoldKernel();
    const solid = k.implicit(ELLIPSOID).cut(k.box({ min: [3, -20, -20], max: [20, 20, 20] }));
    const mesh = solid.toMesh(), before = averaged(k, solid);
    expect(bytes(mesh.positions).equals(bytes(before.positions))).toBe(true);
    expect(bytes(mesh.edges).equals(bytes(before.edges))).toBe(true);
    expect(mesh.edges.length).toBeGreaterThan(0);   // the seam's line
    const P = mesh.positions, N = mesh.normals, B = before.normals;
    let face = 0, seam = 0, skin = 0, changed = 0;
    for (let t = 0; t < P.length / 9; t++) {
      const onPlane = [0, 1, 2].every((q) => Math.abs(P[9 * t + 3 * q] - 3) < 1e-4);
      for (let q = 0; q < 3; q++) {
        const o = 9 * t + 3 * q, same = N[o] === B[o] && N[o + 1] === B[o + 1] && N[o + 2] === B[o + 2];
        if (onPlane) { face++; expect(same).toBe(true); expect(N[o]).toBeGreaterThan(0.9999); continue; }
        if (Math.abs(P[o] - 3) < 1e-4) { seam++; expect(same).toBe(true); continue; }   // a vertex the cut made
        skin++;
        if (!same) changed++;
      }
    }
    expect(face).toBeGreaterThan(0);
    expect(seam).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0.8 * skin);
  });

  test("surface detail keeps the averaged normals", async () => {
    const k = await bootManifoldKernel();
    const solid = k.implicit({ ...ELLIPSOID, detail: [{ kind: "creases", amplitude: 0.3, wavelength: 2, axis: "x" }] });
    expect(bytes(solid.toMesh().normals).equals(bytes(averaged(k, solid).normals))).toBe(true);
  });

  test("a solid-cache hit shades as a miss does", async () => {
    const cold = (await bootManifoldKernel()).implicit(ELLIPSOID).toMesh();
    const k = await bootManifoldKernel();
    // The worker's bracket: only inside one does the solid cache keep (and hit) an entry.
    const round = () => {
      k.beginSubPart("body");
      try { const s = k.implicit(ELLIPSOID).translate([1, 0, 0]); return { ...s.toMesh(), avg: averaged(k, s).normals }; } finally { k.endSubPart(); }
    };
    const miss = round();
    k.resetCacheStats();
    const hit = round();
    expect(k.cacheStats().hits).toBeGreaterThan(0);
    expect(k.cacheStats().misses).toBe(0);
    const coldMoved = (await bootManifoldKernel()).implicit(ELLIPSOID).translate([1, 0, 0]).toMesh();
    for (const m of [miss, hit]) {
      expect(bytes(m.positions).equals(bytes(coldMoved.positions))).toBe(true);
      expect(bytes(m.normals).equals(bytes(coldMoved.normals))).toBe(true);
    }
    expect(bytes(hit.normals).equals(bytes(hit.avg))).toBe(false);   // the pass ran on the hit
    expect(cold.positions.length).toBe(hit.positions.length);
  });

  test("a warm sample cache shades as a cold one does", async () => {
    const cold = (await bootManifoldKernel()).implicit(ELLIPSOID).toMesh();
    const k = await bootManifoldKernel();
    k.implicit({ root: { kind: "ellipsoid", r: [10, 6, 4.5] }, preview: 0.8 }).toMesh();   // warms the sample cache
    const warm = k.implicit(ELLIPSOID).toMesh();
    expect(bytes(warm.positions).equals(bytes(cold.positions))).toBe(true);
    expect(bytes(warm.normals).equals(bytes(cold.normals))).toBe(true);
  });

  // The cache's own estimate for a retained Manifold, read from the backend.
  const manifoldBytes = (m) => m.numTri() * SOLID_CACHE_BYTES.perTri + m.numVert() * SOLID_CACHE_BYTES.perVert;
  const recordsOf = (k, solid) => [...new Set(solid._m.getMesh().runOriginalID)].map((id) => k._fieldNormalRecord(id)).filter(Boolean);

  test("the solid cache's size counts the record", async () => {
    const k = await bootManifoldKernel();
    k.beginSubPart("body");
    const solid = k.implicit(ELLIPSOID);
    solid.toMesh();
    k.endSubPart();
    k.trimCache();
    const [rec, ...more] = recordsOf(k, solid);
    expect(more).toEqual([]);
    // positions and normals (24 bytes a vertex) plus the lookup's typed arrays (~11 more)
    expect(rec.bytes / solid._m.numVert()).toBeGreaterThanOrEqual(24);
    expect(rec.bytes / solid._m.numVert()).toBeLessThan(40);
    expect(k.cacheBytes() - manifoldBytes(solid._m)).toBe(rec.bytes);
  });

  test("the print tier keeps no record", async () => {
    // Exports never read normals, so a print-tier k.implicit makes none: its toMesh shades
    // with the averaged normals, and the cache charges it for the Manifold alone.
    const k = await bootManifoldKernel({ quality: "print" });
    const solid = k.implicit({ ...ELLIPSOID, resolution: 1 });
    expect(bytes(solid.toMesh().normals).equals(bytes(averaged(k, solid).normals))).toBe(true);
    expect(recordsOf(k, solid)).toEqual([]);
    k.beginSubPart("body"); const kept = k.implicit({ ...ELLIPSOID, resolution: 1 }); k.endSubPart(); k.trimCache();
    expect(k.cacheBytes()).toBe(manifoldBytes(kept._m));
  });

  test("core on == core off", async () => {
    // A sharp cut in the field (sharpen marks leave out its edge points) and a smooth body.
    const spec = { root: { kind: "intersect", k: 0, children: [{ kind: "sphere", r: 10 }, { kind: "halfspace", normal: [0.3, 0.5, 0.81], offset: 3 }] }, preview: 0.9 };
    const build = async (on) => {
      setCoreEnabled(on);
      try { return (await bootManifoldKernel()).implicit(spec).translate([1, 2, 3]).toMesh(); } finally { setCoreEnabled(true); }
    };
    const off = await build(false), on = await build(true);
    for (const f of ["positions", "normals", "edges"]) expect(bytes(on[f]).equals(bytes(off[f])), f).toBe(true);
  });
});

describe("applyFieldNormals on plain arrays", () => {
  // Two triangles over the unit square at z = 0 (facets +z), vertices 0..3, one run.
  const square = (extra = {}) => ({
    numProp: 3, vertProperties: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
    triVerts: Uint32Array.of(0, 1, 2, 0, 2, 3), runIndex: Uint32Array.of(0, 6), runOriginalID: Uint32Array.of(7),
    runTransform: new Float32Array(0), ...extra,
  });
  const tilt = (deg, axis = 0) => { const a = (deg * Math.PI) / 180, n = [0, 0, Math.cos(a)]; n[axis] = Math.sin(a); return n; };
  const corners = (n) => new Float32Array(6 * 3).map((_, i) => n[i % 3]);
  const at = (out, c) => Array.from(out.normals.subarray(3 * c, 3 * c + 3));
  const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

  test("the guard: a field normal within it is used, one past it, or zero, is not", () => {
    const fieldN = [tilt(10), tilt(FIELD_NORMAL_GUARD + 5), [0, 0, 0], tilt(FIELD_NORMAL_GUARD - 5, 1)].flat();
    const rec = fieldNormalRecord(square().vertProperties, fieldN);
    const out = { normals: corners([0, 0, 1]) };
    applyFieldNormals(square(), out, new Map([[7, rec]]));
    expect(near(at(out, 0), tilt(10))).toBe(true);          // vertex 0
    expect(at(out, 1)).toEqual([0, 0, 1]);                  // vertex 1: past the guard
    expect(at(out, 2)).toEqual([0, 0, 1]);                  // vertex 2: no field normal
    expect(near(at(out, 5), tilt(FIELD_NORMAL_GUARD - 5, 1))).toBe(true);   // vertex 3
  });

  test("never more than the crease angle from its own triangle", () => {
    // The averaged normal 60° off the facet (a mean of facets within 80° of it can be); a field
    // normal 30° further is within the guard of it but 90° from the triangle: it would shade black.
    const rec = fieldNormalRecord(square().vertProperties, [...tilt(90), ...tilt(75), ...tilt(75), ...tilt(75)]);
    const out = { normals: corners(tilt(60)) };
    applyFieldNormals(square(), out, new Map([[7, rec]]));
    expect(near(at(out, 0), tilt(60))).toBe(true);
    expect(near(at(out, 1), tilt(75))).toBe(true);
  });

  test("a vertex the crease pass split keeps every corner's own normal", () => {
    const rec = fieldNormalRecord(square().vertProperties, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1].map((x, i) => (i % 3 === 0 ? 0.1 : x)));
    const out = { normals: corners(tilt(5)) };
    out.normals.set(tilt(6), 3 * 3);   // corner 3 is vertex 0 again: its two corners disagree
    applyFieldNormals(square(), out, new Map([[7, rec]]));
    expect(near(at(out, 0), tilt(5))).toBe(true);
    expect(near(at(out, 3), tilt(6))).toBe(true);
    expect(near(at(out, 1), unit([0.1, 0, 1]))).toBe(true);   // vertex 1 agrees: it takes the field's
  });

  test("an untrusted vertex and a vertex the engine did not make keep theirs", () => {
    const n = [0.1, 0, 1, 0.1, 0, 1, 0.1, 0, 1, 0.1, 0, 1];
    const rec = fieldNormalRecord(square().vertProperties, n, Uint8Array.of(0, 1, 0, 0));
    // vertex 2 moved by 1e-3 mm, far above float32 rounding: no original vertex there
    const g = square({ vertProperties: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1.001, 0, 0, 1, 0) });
    const out = { normals: corners([0, 0, 1]) };
    applyFieldNormals(g, out, new Map([[7, rec]]));
    expect(near(at(out, 0), unit([0.1, 0, 1]))).toBe(true);
    expect(at(out, 1)).toEqual([0, 0, 1]);
    expect(at(out, 2)).toEqual([0, 0, 1]);
    expect(applyFieldNormals(g, { normals: corners([0, 0, 1]) }, new Map([[8, rec]]))).toBe(0);   // another id: untouched
  });

  // The run's transform (column-major 3x4): the normal goes through its inverse transpose.
  const transformed = (A, t, flags) => {
    const P = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], vp = new Float32Array(12);
    for (let v = 0; v < 4; v++) for (let i = 0; i < 3; i++) vp[3 * v + i] = A[i] * P[3 * v] + A[3 + i] * P[3 * v + 1] + A[6 + i] * P[3 * v + 2] + t[i];
    // A transform that reverses handedness reverses the winding too, as Manifold's does: the
    // triangles keep facing out of the material.
    const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[3] * (A[1] * A[8] - A[2] * A[7]) + A[6] * (A[1] * A[5] - A[2] * A[4]);
    return square({ vertProperties: vp, runTransform: Float32Array.from([...A, ...t]), ...(flags ? { runFlags: Uint8Array.of(flags) } : {}),
      ...(det < 0 ? { triVerts: Uint32Array.of(0, 2, 1, 0, 3, 2) } : {}) });
  };
  const fieldN = unit([1, 1, 4]);
  const rec = () => fieldNormalRecord(square().vertProperties, [fieldN, fieldN, fieldN, fieldN].flat());
  const shade = (g) => { const out = { normals: corners([0, 0, 1]) }; applyFieldNormals(g, out, new Map([[7, rec()]])); return out; };
  // a diagonal A's inverse transpose is the reciprocal diagonal
  test("non-uniform scale tilts the normal as the surface tilts", () => {
    const out = shade(transformed([2, 0, 0, 0, 1, 0, 0, 0, 0.5], [3, -4, 5]));
    expect(near(at(out, 0), unit([fieldN[0] / 2, fieldN[1], fieldN[2] / 0.5]))).toBe(true);
  });
  test("a mirror turns the normal with the surface, still outward", () => {
    const out = shade(transformed([-1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]));
    expect(near(at(out, 0), [-fieldN[0], fieldN[1], fieldN[2]])).toBe(true);
  });
  test("a backside run (a subtracted implicit) faces the other way", () => {
    // Its facets face the other way too: shade against a -z average and facet.
    const g = transformed([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0], 1);
    g.triVerts = Uint32Array.of(0, 2, 1, 0, 3, 2);
    const out = { normals: corners([0, 0, -1]) };
    applyFieldNormals(g, out, new Map([[7, rec()]]));
    expect(near(at(out, 0), fieldN.map((x) => -x))).toBe(true);
  });
});

// A part with no k.implicit in it: no solid of it carries a field-normal record, and every
// sub-part's toMesh is exactly what creasedNormals gives on the same Manifold with the same
// shading inputs — the field-normal pass changed nothing.
describe("a mesh with no implicit surface is untouched", () => {
  for (const name of ["planter", "filleted-box"]) {
    test(name, async () => {
      const part = (await import(`../src/parts/${name}.js`)).default;
      const k = await bootManifoldKernel();
      const built = buildView(k, part, Object.keys(part.views)[0]);
      expect(built.length).toBeGreaterThan(0);
      for (const { name: sub, solid, mesh } of built) {
        const g = solid._m.getMesh();
        try {
          const ids = [...new Set(g.runOriginalID)];
          expect(ids.filter((id) => k._fieldNormalRecord(id)), `${name}/${sub}: a field-normal record on a solid with no k.implicit`).toEqual([]);
          const direct = creasedNormals(g, k._shadingInputs());
          for (const f of ["positions", "normals", "edges"]) {
            expect(bytes(mesh[f]).equals(bytes(direct[f])), `${name}/${sub}: toMesh ${f} differ from creasedNormals' — the field-normal pass touched a non-implicit mesh`).toBe(true);
          }
        } finally {
          g.delete?.();
        }
      }
    }, 60_000);
  }
});
