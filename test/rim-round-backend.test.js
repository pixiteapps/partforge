// The stitched rim round wired into the Manifold backend: a fillet or chamfer that
// rounds exactly a Z-extrusion's top rim, bottom rim or both is built as ONE stitched
// mesh (rim-round.js) instead of the swept tools plus a boolean. Each check compares
// the default kernel `k` with `kSweep`, the same kernel with the fast path off, so
// what is pinned is "same answer as the sweep, cheaper" where it engages and
// "byte-for-byte the sweep" where it declines.
import { beforeAll, describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";
import { auditNormals, filletedBoxTruth } from "./helpers/normal-truth.js";
import { surfaceNormal } from "../src/framework/geometry/blend-surfaces.js";

let wasm, k, kSweep;
beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
  k = createManifoldKernel(wasm, { quality: "preview" });
  kSweep = createManifoldKernel(wasm, { quality: "preview", rimStitch: false });
});

const relErr = (a, b) => Math.abs(a - b) / Math.abs(b);
const tris = (s) => s._m.numTri();
// The kernel says which path built a result (k._rimStitched). Triangle counts cannot:
// on a rectangle the swept result already simplifies to the minimal mesh (a 40×30×16
// box's top-rim fillet is 212 triangles either way, measured). `kSweep` cannot stitch
// (rimStitch: false), so only `k`'s answer is asked.
const ranStitch = (s, w) => {
  expect(k._rimStitched(s)).toBe(true);
  expect(tris(s)).toBeLessThanOrEqual(tris(w));
};
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ngon = (n, R) => Array.from({ length: n }, (_, i) => {
  const t = (2 * Math.PI * i) / n;
  return [R * Math.cos(t), R * Math.sin(t)];
});
const dumbbell = [[0, 0], [10, 0], [10, 4.6], [20, 4.6], [20, 0], [30, 0], [30, 10], [20, 10], [20, 5.4], [10, 5.4], [10, 10], [0, 10]];

// The 30×30×12 box (x, y ∈ [-15, 15], z ∈ [0, 12]) with ONLY its top rim rounded at
// r = 3: the top face, the walls, and two cylinders per corner meeting in a mitre (a
// point in a corner column lies on the band of the side it is deeper past, the
// max-of-half-planes rule of a convex corner). Unit normal, or null off the surface.
function topRimBoxTruth([x, y, z]) {
  const ax = Math.abs(x), ay = Math.abs(y), dx = ax - 12, dy = ay - 12, dz = z - 9, e = 0.01;
  if (Math.abs(z - 12) < e && dx <= 0 && dy <= 0) return [0, 0, 1];
  if (dz <= 0) {
    if (Math.abs(ax - 15) < e && ay < 15) return [Math.sign(x), 0, 0];
    if (Math.abs(ay - 15) < e && ax < 15) return [0, Math.sign(y), 0];
    return null;
  }
  if (dx > 0 && dx >= dy) { const L = Math.hypot(dx, dz); return Math.abs(L - 3) < e ? [Math.sign(x) * dx / L, 0, dz / L] : null; }
  if (dy > 0 && dy >= dx) { const L = Math.hypot(dy, dz); return Math.abs(L - 3) < e ? [0, Math.sign(y) * dy / L, dz / L] : null; }
  return null;
}

// Every judged corner against topRimBoxTruth (auditNormals' rules): the count, the
// worst and mean error (degrees), and how many are past 0.1°.
function cornerAudit(mesh) {
  const P = mesh.positions, N = mesh.normals, errs = [];
  for (let t = 0; t < mesh.triangles; t++) {
    const o = t * 9;
    const g = [0, 1, 2].map((j) => (P[o + j] + P[o + 3 + j] + P[o + 6 + j]) / 3);
    const u = [0, 1, 2].map((j) => P[o + 3 + j] - P[o + j]), v = [0, 1, 2].map((j) => P[o + 6 + j] - P[o + j]);
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], cr = Math.hypot(...f);
    const tg = topRimBoxTruth(g);
    if (!tg || !(cr > 0) || (f[0] * tg[0] + f[1] * tg[1] + f[2] * tg[2]) / cr < Math.cos((20 * Math.PI) / 180)) continue;
    for (let c = 0; c < 3; c++) {
      const i = o + c * 3, tn = topRimBoxTruth([P[i], P[i + 1], P[i + 2]].map((q, j) => q + 1e-2 * (g[j] - q)));
      if (tn) errs.push((Math.acos(Math.min(1, N[i] * tn[0] + N[i + 1] * tn[1] + N[i + 2] * tn[2])) * 180) / Math.PI);
    }
  }
  return {
    n: errs.length, worst: Math.max(...errs), over: errs.filter((e) => e > 0.1).length,
    mean: errs.reduce((a, b) => a + b, 0) / errs.length,
  };
}

// Lines strictly inside the band (test/mesh-fillet-corners.test.js): a clean band
// draws none away from its boundary rings.
function bandLines(solid, zTop, r) {
  const { edges } = solid.toMesh();
  const zLo = zTop - r + 0.05 * r, zHi = zTop - 0.05 * r;
  let n = 0;
  for (let i = 0; i + 5 < edges.length; i += 6) {
    const inBand = (z) => z > zLo && z < zHi;
    if (inBand(edges[i + 2]) && inBand(edges[i + 5])) n++;
  }
  return { away: n };
}

describe("stitched rim round in the Manifold backend", () => {
  it("box top rim matches OCCT", () => {
    const make = (kk) => kk.box({ min: [0, 0, 0], max: [40, 30, 16] }).fillet(3, { inPlane: "XY", at: 16 });
    const s = make(k), w = make(kSweep);
    expect(relErr(s.volume(), 18939.956)).toBeLessThan(2e-3);
    expect(s.genus()).toBe(0);
    ranStitch(s, w);
  });

  it("shading follows the rolling ball", () => {
    // test/mesh-fillet-normals.test.js's 30×30×12 box (x, y ∈ [-15, 15], z ∈ [0, 12]),
    // rounded at r = 3 on its top rim only.
    const s = k.box({ size: [30, 30, 12] }).fillet(3, { inPlane: "XY", at: 12 });
    const w = kSweep.box({ size: [30, 30, 12] }).fillet(3, { inPlane: "XY", at: 12 });
    ranStitch(s, w);
    // filletedBoxTruth (every edge rounded) holds on the top face, the straight band
    // and the walls above z = 3, but NOT in the four corner columns: there it expects a
    // corner sphere, and a rim-only fillet mitres (two cylinders meeting in a crease,
    // as OCCT builds it). So it judges everything outside the columns...
    const outsideColumns = (x) => (Math.abs(x[0]) > 12 && Math.abs(x[1]) > 12 ? null : filletedBoxTruth(x));
    const a = auditNormals(s.toMesh(), outsideColumns);
    expect(a.judged).toBeGreaterThan(12); // 18 at preview: the box band has corner vertices only
    expect(a.worst, `worst at ${a.at}`).toBeLessThan(0.1);
    // ...and the mitre's own truth judges everything, corners included. Neither path
    // is exact there: where the mitre crease is shallow (near the top face) the
    // crease pass averages the two sides' normals across it, 15.1° worst on the SWEEP
    // too (156 of 630 corners past 0.1°, measured). The stitch must be no worse
    // anywhere. (One closed spine per loop was: it answered a sphere normal in every
    // corner column, 23.1° worst and 600 of 630 past 0.1° — rim-round.js
    // bandStretches.)
    const sm = s.toMesh(), wm = w.toMesh();
    const b = cornerAudit(sm), bw = cornerAudit(wm);
    expect(b.n).toBe(bw.n);
    expect(b.n).toBeGreaterThan(600);
    expect(b.worst).toBeLessThanOrEqual(bw.worst + 1e-6);
    expect(b.over).toBeLessThanOrEqual(bw.over);
    expect(b.mean).toBeLessThanOrEqual(bw.mean + 1e-6);
  });

  it("band boundary lines are drawn", () => {
    const s = k.extrude({ profile: ngon(64, 8), h: 8 }).fillet(1, { inPlane: "XY", at: 8 });
    const w = kSweep.extrude({ profile: ngon(64, 8), h: 8 }).fillet(1, { inPlane: "XY", at: 8 });
    // Never heavier than the sweep (ranStitch). On manifold-3d 3.5 it was lighter, 2284
    // against 2516; on 4 the sweep simplifies down to the stitch's own 2172.
    ranStitch(s, w);
    const { edges } = s.toMesh();
    let seam = 0, cap = 0;
    for (let i = 0; i + 5 < edges.length; i += 6) {
      const a = [edges[i], edges[i + 1], edges[i + 2]], b = [edges[i + 3], edges[i + 4], edges[i + 5]];
      const rho = (p) => Math.hypot(p[0], p[1]);
      if (Math.abs(a[2] - 7) < 1e-3 && Math.abs(b[2] - 7) < 1e-3 && Math.abs(rho(a) - 8) < 0.02 && Math.abs(rho(b) - 8) < 0.02) seam++;
      if (Math.abs(a[2] - 8) < 1e-3 && Math.abs(b[2] - 8) < 1e-3 && Math.abs(rho(a) - 7) < 0.02 && Math.abs(rho(b) - 7) < 0.02) cap++;
    }
    expect(seam).toBeGreaterThanOrEqual(32);
    expect(cap).toBeGreaterThanOrEqual(32);
    expect(bandLines(s, 8, 1).away).toBeLessThan(10);
  });

  it("translated, labelled prism", () => {
    const make = (kk) => kk.extrude({ profile: rect(0, 0, 20, 10), h: 4 }).label("plate")
      .translate([5, -3, 7]).fillet(1, { inPlane: "XY", at: 7 + 4 });
    const s = make(k), w = make(kSweep);
    ranStitch(s, w);
    expect(relErr(s.volume(), w.volume())).toBeLessThan(1e-3);
    const m = s.toMesh();
    expect(m.features).toEqual(["plate"]);
    expect(m.featureIds.some((v) => v === 1)).toBe(true);
    expect(m.featureIds.some((v) => v === 0)).toBe(true); // the band is the fillet's, not the plate's
    // the plate's faces stayed where the translate put them
    let top = 0;
    for (let t = 0; t < m.triangles; t++) {
      if (m.featureIds[t] !== 1) continue;
      for (let c = 0; c < 3; c++) {
        const z = m.positions[t * 9 + c * 3 + 2];
        expect(z).toBeGreaterThan(7 - 1e-4);
        expect(z).toBeLessThan(11 + 1e-4);
        if (Math.abs(z - 11) < 1e-4) top++;
      }
    }
    expect(top).toBeGreaterThan(0);
  });

  it("run identity: wall and caps keep the input's run, each band surface gets a BLEND id", () => {
    // new Manifold(mesh) must keep the runOriginalID / runTransform the stitch sets
    const input = k.extrude({ profile: rect(0, 0, 20, 10), h: 4 }).label("plate").translate([5, -3, 7]);
    const [inRun] = input._runs();
    const s = input.fillet(1, { inPlane: "XY", at: 7 });
    expect(k._rimStitched(s)).toBe(true);
    const runs = s._runs();
    expect(runs.length).toBe(5); // the plate, and the band's four sides (split at the mitres)
    const wall = runs.find((r) => r.id === inRun.id);
    expect(wall).toBeTruthy();
    for (let i = 0; i < 12; i++) expect(wall.mat[i]).toBeCloseTo(inRun.mat[i], 6);
    for (const band of runs.filter((r) => r.id !== inRun.id)) {
      expect(k._shadingPolicy(band.id)?.boundaryLines).toBeTruthy();
      expect(k._blendSurface(band.id)?.kind).toBe("spine");
      // built in the identity frame its descriptor is in
      for (let i = 0; i < 12; i++) expect(band.mat?.[i] ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0][i]).toBe([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0][i]);
    }
  });

  it("dumbbell matches the sweep", () => {
    // the neck splits under the inset: the stitch declines and the sweep runs
    const make = (kk) => kk.extrude({ profile: dumbbell, h: 4 }).fillet(0.6, { inPlane: "XY", at: 4 });
    const s = make(k), w = make(kSweep);
    expect(k._rimStitched(s)).toBe(false);
    expect(relErr(s.volume(), w.volume())).toBeLessThan(1e-9);
    expect(tris(s)).toBe(tris(w));
  });

  it("fallback triggers", () => {
    const box = (kk) => kk.box({ min: [0, 0, 0], max: [40, 30, 16] });
    const sheared = (kk) => kk.loft({ rings: [{ polygon: rect(0, 0, 20, 10), z: 0 }, { polygon: rect(3, 0, 23, 10), z: 6 }] });
    const cases = [
      ["dir Z", (kk) => box(kk).fillet(3, { dir: "Z" })],
      ["near", (kk) => box(kk).fillet(3, { inPlane: "XY", at: 16, near: [20, 0, 16] })],
      ["selector-free box", (kk) => box(kk).fillet(3)],
      ["r >= h", (kk) => kk.box({ min: [0, 0, 0], max: [40, 30, 2] }).fillet(2, { inPlane: "XY", at: 2 })],
      ["sheared", (kk) => sheared(kk).fillet(1, { inPlane: "XY", at: 6 })],
    ];
    for (const [name, make] of cases) {
      const s = make(k), w = make(kSweep);
      expect(k._rimStitched(s), name).toBe(false);
      expect(relErr(s.volume(), w.volume()), name).toBeLessThan(1e-9);
      expect(tris(s), name).toBe(tris(w));
    }
  });

  it("one id in two runs (a prism unioned with a moved copy) is not stitched", () => {
    // the single-run gate counts RUNS: both pieces carry the prism's one originalID, but
    // each its own transform, and the stitch would give the copy the first one's
    const make = (kk) => {
      const p = kk.extrude({ profile: rect(0, 0, 10, 10), h: 4 });
      return p.union(p.translate([20, 0, 0])).fillet(1, { inPlane: "XY", at: 4 });
    };
    const s = make(k), w = make(kSweep);
    expect(new Set(s._runs().map((r) => r.id)).size).toBeGreaterThan(1); // filleted at all
    expect(k._rimStitched(s)).toBe(false);
    expect(relErr(s.volume(), w.volume())).toBeLessThan(1e-9);
    expect(tris(s)).toBe(tris(w));
  });

  it("chamfer top rim", () => {
    const make = (kk) => kk.box({ min: [0, 0, 0], max: [40, 30, 16] }).chamfer(2, { inPlane: "XY", at: 16 });
    const s = make(k), w = make(kSweep);
    ranStitch(s, w);
    expect(relErr(s.volume(), w.volume())).toBeLessThan(1e-6);
    expect(s.genus()).toBe(0);
  });

  it("cache and roundAll bypass", () => {
    k.beginSubPart("rim-round-cache-probe");
    try {
      const a = k.box({ min: [0, 0, 0], max: [40, 30, 16] }).fillet(3, { inPlane: "XY", at: 16 });
      const b = k.box({ min: [0, 0, 0], max: [40, 30, 16] }).fillet(3, { inPlane: "XY", at: 16 });
      expect(a._m).toBe(b._m);
      const w = kSweep.box({ min: [0, 0, 0], max: [40, 30, 16] }).fillet(3, { inPlane: "XY", at: 16 });
      ranStitch(a, w); // the cached object IS the stitched one
    } finally {
      k.endSubPart();
    }
    const s = k.extrude({ profile: ngon(64, 8), h: 8 }).roundAll(1);
    const w = kSweep.extrude({ profile: ngon(64, 8), h: 8 }).roundAll(1);
    expect(relErr(s.volume(), w.volume())).toBeLessThan(1e-9);
    expect(tris(s)).toBe(tris(w));
  });

  it("a NEARLY prismatic import is not rebuilt from its mid slice", () => {
    // An import is one run, so the single-run gate does not stop it; the stitch must
    // demand an exact prism (every vertex on the bottom or top plane), or it erases
    // whatever lies outside prismSection's three interior slices.
    const near = {
      pocket: kSweep.box({ min: [0, 0, 0], max: [40, 30, 16] }).cut(kSweep.box({ min: [10, 10, 15.9], max: [30, 20, 17] })),
      chamfer: kSweep.box({ min: [0, 0, 0], max: [40, 30, 16] }).chamfer(0.5, { inPlane: "XY", at: 0 }),
    };
    for (const [name, solid] of Object.entries(near)) {
      const { positions, indices } = solid.toIndexedMesh();
      const reg = (kk) => kk._registerImport({ name: `near-${name}`, digest: `near-${name}`, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
      reg(k);
      reg(kSweep);
      const s = k.import(`near-${name}`).fillet(1, { inPlane: "XY", at: 16 });
      const w = kSweep.import(`near-${name}`).fillet(1, { inPlane: "XY", at: 16 });
      expect(k._rimStitched(s), name).toBe(false);
      expect(relErr(s.volume(), w.volume()), name).toBeLessThan(1e-9);
    }
    // an exact prism import still stitches
    const { positions, indices } = kSweep.box({ min: [0, 0, 0], max: [40, 30, 16] }).toIndexedMesh();
    k._registerImport({ name: "exact-box", digest: "exact-box", positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
    expect(k._rimStitched(k.import("exact-box").fillet(1, { inPlane: "XY", at: 16 }))).toBe(true);
  });

  it("every band triangle shades from its own side's spine, even on short stretches", () => {
    // 20×10 rectangle with 45° corner chamfers: each chamfer is a short stretch between
    // two sharp corners. A band triangle whose centroid sits in a corner's normal cone
    // is equally near both neighbouring segments (the corner itself); handing it to the
    // wrong one shades it from the wrong spine.
    for (const leg of [3, 1.5, 1.2]) {
      const prof = [[leg, 0], [20 - leg, 0], [20, leg], [20, 10 - leg], [20 - leg, 10], [leg, 10], [0, 10 - leg], [0, leg]];
      const s = k.extrude({ profile: prof, h: 5 }).fillet(1, { inPlane: "XY", at: 5 });
      expect(k._rimStitched(s)).toBe(true);
      const g = s._m.getMesh();
      try {
        const vp = g.vertProperties, np = g.numProp, tv = g.triVerts;
        let judged = 0, wrong = 0;
        for (let r = 0; r < g.runOriginalID.length; r++) {
          const desc = k._blendSurface(g.runOriginalID[r]);
          if (!desc) continue;
          for (let t = g.runIndex[r] / 3; t < g.runIndex[r + 1] / 3; t++) {
            const P = [0, 1, 2].map((c) => [0, 1, 2].map((j) => vp[tv[t * 3 + c] * np + j]));
            const u = [0, 1, 2].map((j) => P[1][j] - P[0][j]), v = [0, 1, 2].map((j) => P[2][j] - P[0][j]);
            const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], L = Math.hypot(...f);
            if (!(L > 1e-9)) continue;
            const c = [0, 1, 2].map((j) => (P[0][j] + P[1][j] + P[2][j]) / 3);
            const n = surfaceNormal(desc, c);
            if (!n) continue;
            judged++;
            if (Math.abs(n[0] * f[0] + n[1] * f[1] + n[2] * f[2]) / L < Math.cos((30 * Math.PI) / 180)) wrong++;
          }
        }
        expect(judged, `leg ${leg}`).toBeGreaterThan(100);
        expect(wrong, `leg ${leg}`).toBe(0);
      } finally {
        g.delete?.();
      }
    }
  });
});
