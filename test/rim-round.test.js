// The rim band's cross-section, exposed from mesh-fillet.js so the stitched rim
// round (boolean-free fast path) uses exactly the points the sweep does.
import { beforeAll, describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { blendSegs, rimProfile, TOL } from "../src/framework/geometry/mesh-fillet.js";
import { bandStretches, nearestSpineSegment, rimRequest, spineSegmentGrid, stitchRimRound, thinLoop, thinnedLoopsCross } from "../src/framework/geometry/rim-round.js";
import tStem from "./fixtures/rim-round-t-stem.json" with { type: "json" };
import { bootManifoldKernel } from "../src/testing.js";

describe("rimProfile", () => {
  it("fillet matches the sweep's cross-section", () => {
    const r = 0.6;
    const pSegs = blendSegs(116, r, 1.5e-3);
    const p = rimProfile("fillet", r, pSegs);
    expect(p.length).toBe(Math.ceil(pSegs / 4) + 1);
    expect(p[0].inset).toBeCloseTo(0, 12);
    expect(Math.abs(p[0].drop - r)).toBeLessThan(1e-12);
    expect(Math.abs(p.at(-1).inset - r)).toBeLessThan(1e-12);
    expect(Math.abs(p.at(-1).drop)).toBeLessThan(1e-12);
    const th = Math.PI / 2 / (p.length - 1);
    const want = r * Math.sqrt(th / Math.sin(th));
    for (let i = 1; i < p.length - 1; i++)
      expect(Math.abs(Math.hypot(r - p[i].inset, r - p[i].drop) - want)).toBeLessThan(1e-12);
    for (let i = 1; i < p.length; i++) {
      expect(p[i].inset).toBeGreaterThan(p[i - 1].inset);
      expect(p[i].drop).toBeLessThan(p[i - 1].drop);
    }
  });
  it("chamfer is one band", () => {
    expect(rimProfile("chamfer", 2, 99)).toEqual([{ inset: 0, drop: 2 }, { inset: 2, drop: 0 }]);
  });
});

// ---------------------------------------------------------------------------
// stitchRimRound: the rounded rims of a Z-prism built directly as one mesh from a
// stack of per-region insets, stitched band by band under an area proof.

let wasm;
beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
});

const relErr = (a, b) => Math.abs(a - b) / Math.abs(b);
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ngon = (n, R) => Array.from({ length: n }, (_, i) => {
  const t = (2 * Math.PI * i) / n;
  return [R * Math.cos(t), R * Math.sin(t)];
});

// Runs the stitch on a section built from `contours`, then (if it answered) builds
// the Manifold the backend would. Every WASM object the test makes is deleted.
function stitch(contours, opts) {
  const cs = new wasm.CrossSection(contours);
  try {
    const out = stitchRimRound(wasm, cs, opts);
    if (!out) return { out };
    const mesh = new wasm.Mesh({ numProp: 3, vertProperties: Float32Array.from(out.positions), triVerts: out.indices });
    mesh.merge();
    const m = new wasm.Manifold(mesh);
    const plain = wasm.Manifold.extrude(cs, opts.h);
    const res = {
      out,
      status: m.status(),
      volume: m.volume(),
      genus: m.genus(),
      components: m.decompose().map((c) => (c.delete?.(), 1)).length,
      plainGenus: plain.genus(),
    };
    m.delete?.();
    plain.delete?.();
    return res;
  } finally {
    cs.delete?.();
  }
}

const filletOpts = (r, rest) => ({
  z0: 0, top: true, bottom: false,
  profile: rimProfile("fillet", r, blendSegs(116, r)),
  arcSegs: blendSegs(116, r),
  ...rest,
});

describe("stitchRimRound", () => {
  it("box top rim r3", () => {
    const r = 3;
    const res = stitch([rect(0, 0, 40, 30)], {
      ...filletOpts(r, { h: 16 }),
      profile: rimProfile("fillet", r, blendSegs(116, r, 1.5e-3)),
    });
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.genus).toBe(0);
    expect(relErr(res.volume, 18939.956)).toBeLessThan(2e-3);
    expect(res.out.bandLoops.length).toBe(1);
    for (const p of res.out.bandLoops[0].spine) expect(p[2]).toBe(13);
    expect(res.out.triRun.length).toBe(res.out.indices.length / 3);
  });

  it("holed plate", () => {
    const res = stitch([rect(0, 0, 30, 30), rect(10, 10, 20, 20).reverse()], filletOpts(1, { h: 5 }));
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.genus).toBe(1);
    expect(res.out.bandLoops.length).toBe(2);
    expect(relErr(res.volume, 800 * 5 - (1 - Math.PI / 4) * 1 * 160)).toBeLessThan(2e-3);
  });

  it("both rims", () => {
    const res = stitch([ngon(64, 10)], filletOpts(1, { h: 6, top: true, bottom: true }));
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.genus).toBe(0);
    expect(res.out.bandLoops.length).toBe(2);
    const runs = new Set(res.out.triRun);
    for (const k of [0, 1, 2]) expect(runs.has(k)).toBe(true);
    const perim = 64 * 2 * 10 * Math.sin(Math.PI / 64);
    const area = 0.5 * 64 * 100 * Math.sin((2 * Math.PI) / 64);
    expect(relErr(res.volume, area * 6 - 2 * (1 - Math.PI / 4) * 1 * perim)).toBeLessThan(2e-3);
  });

  it("frame with island", () => {
    const res = stitch(
      [rect(0, 0, 40, 40), rect(5, 5, 35, 35).reverse(), rect(15, 15, 25, 25)],
      filletOpts(0.5, { h: 4 }),
    );
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.components).toBe(2);
    expect(res.genus).toBe(res.plainGenus);
    // outer 160 + hole 120 + island 40 of rounded rim; area 1600 - 900 + 100
    expect(relErr(res.volume, 800 * 4 - (1 - Math.PI / 4) * 0.25 * 320)).toBeLessThan(2e-3);
  });

  it("plate with two separated holes", () => {
    const res = stitch(
      [rect(0, 0, 40, 30), rect(8, 12, 14, 18).reverse(), rect(26, 12, 32, 18).reverse()],
      filletOpts(0.5, { h: 4 }),
    );
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.out.bandLoops.length).toBe(3);
    expect(res.genus).toBe(2);
  });

  it("chamfer box, both rims, is exact", () => {
    // per rim: a d×d/2 triangle swept along the perimeter, minus the four mitred
    // corners' double count (d³/3 each)
    const d = 3;
    const res = stitch([rect(0, 0, 40, 30)], { z0: 0, h: 16, top: true, bottom: true, profile: rimProfile("chamfer", d, 0), arcSegs: blendSegs(116, d) });
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(relErr(res.volume, 19200 - 2 * ((d * d) / 2 * 140 - (4 * d ** 3) / 3))).toBeLessThan(1e-6);
    expect(res.out.bandLoops.length).toBe(2);
  });

  it("dumbbell neck splits → null", () => {
    const dumbbell = [[0, 0], [10, 0], [10, 4.6], [20, 4.6], [20, 0], [30, 0], [30, 10], [20, 10], [20, 5.4], [10, 5.4], [10, 10], [0, 10]];
    const res = stitch([dumbbell], filletOpts(0.6, { h: 4 }));
    expect(res.out).toBeNull();
  });

  it("no CrossSection leaks", () => {
    // wasm.CrossSection is a JS facade; instances carry the embind class's prototype
    const probe = new wasm.CrossSection([rect(0, 0, 1, 1)]);
    const P = Object.getPrototypeOf(probe);
    probe.delete();
    const own = ["offset", "decompose", "delete"].filter((k) => Object.hasOwn(P, k));
    const orig = { offset: P.offset, decompose: P.decompose, delete: P.delete };
    const created = new Set(), deleted = new Set();
    P.offset = function (...a) { const c = orig.offset.apply(this, a); created.add(c); return c; };
    P.decompose = function (...a) { const cs = orig.decompose.apply(this, a); for (const c of cs) created.add(c); return cs; };
    P.delete = function (...a) { deleted.add(this); return orig.delete.apply(this, a); };
    let box, dumb;
    const inputs = [];
    try {
      const run = (contours, opts) => {
        const cs = new wasm.CrossSection(contours);
        inputs.push(cs);
        const out = stitchRimRound(wasm, cs, opts);
        expect(deleted.has(cs)).toBe(false); // the caller's section is not consumed
        return out;
      };
      box = run([rect(0, 0, 40, 30)], filletOpts(3, { h: 16 }));
      dumb = run([[[0, 0], [10, 0], [10, 4.6], [20, 4.6], [20, 0], [30, 0], [30, 10], [20, 10], [20, 5.4], [10, 5.4], [10, 10], [0, 10]]], filletOpts(0.6, { h: 4 }));
    } finally {
      for (const k of ["offset", "decompose", "delete"]) {
        if (own.includes(k)) P[k] = orig[k];
        else delete P[k];
      }
      for (const cs of inputs) cs.delete();
    }
    expect(box).not.toBeNull();
    expect(dumb).toBeNull();
    expect(created.size).toBeGreaterThan(2);
    for (const c of created) expect(deleted.has(c)).toBe(true);
  });
});

describe("rimRequest", () => {
  const cs = (contours) => new wasm.CrossSection(contours);
  const base = { z0: 0, h: 16, r: 1 };
  const withCs = (contours, fn) => { const c = cs(contours); try { return fn(c); } finally { c.delete?.(); } };

  it("picks the rim", () => {
    withCs([rect(0, 0, 10, 10)], (c) => {
      const o = { ...base, cs: c };
      expect(rimRequest({ inPlane: "XY", at: 16 }, o)).toEqual({ top: true, bottom: false });
      expect(rimRequest({ inPlane: "XY", at: 16 + TOL / 2 }, o)).toEqual({ top: true, bottom: false });
      expect(rimRequest({ inPlane: "XY", at: 0 }, o)).toEqual({ top: false, bottom: true });
      expect(rimRequest({ inPlane: "XY" }, o)).toEqual({ top: false, bottom: true });
      expect(rimRequest({ inPlane: "XY", at: 8 }, o)).toBeNull();
      expect(rimRequest({ inPlane: "XY", at: 16 + 10 * TOL }, o)).toBeNull();
      expect(rimRequest({ inPlane: "XY", at: 5 }, { ...o, z0: 5, h: 3 })).toEqual({ top: false, bottom: true });
    });
  });

  it("rejects other selectors", () => {
    withCs([rect(0, 0, 10, 10)], (c) => {
      const o = { ...base, cs: c };
      expect(rimRequest({ dir: "Z" }, o)).toBeNull();
      expect(rimRequest({ inPlane: "XY", at: 16, near: [0, 0, 16] }, o)).toBeNull();
      expect(rimRequest({ inPlane: "XY", at: 16, dir: "X" }, o)).toBeNull();
      expect(rimRequest({ inPlane: "XZ" }, o)).toBeNull();
      expect(rimRequest(() => true, o)).toBeNull();
    });
  });

  it("selector-free needs a smooth outline", () => {
    withCs([ngon(64, 10)], (c) => expect(rimRequest(null, { ...base, cs: c })).toEqual({ top: true, bottom: true }));
    withCs([ngon(64, 10)], (c) => expect(rimRequest(undefined, { ...base, cs: c })).toEqual({ top: true, bottom: true }));
    withCs([rect(0, 0, 10, 10)], (c) => expect(rimRequest(null, { ...base, cs: c })).toBeNull());
  });

  it("fit rules", () => {
    withCs([rect(0, 0, 10, 10)], (c) => {
      const o = { z0: 0, h: 10, cs: c };
      expect(rimRequest({ inPlane: "XY", at: 10 }, { ...o, r: 10 })).toBeNull();
      expect(rimRequest({ inPlane: "XY", at: 10 }, { ...o, r: 9.9 })).toEqual({ top: true, bottom: false });
    });
    withCs([ngon(64, 10)], (c) => {
      const o = { z0: 0, h: 10, cs: c };
      expect(rimRequest(null, { ...o, r: 0.48 * 10 })).toBeNull();
      expect(rimRequest(null, { ...o, r: 0.45 * 10 })).toEqual({ top: true, bottom: true });
    });
  });
});

// bandStretches: a band loop's ball-centre ring split at its sharp convex corners, so
// each stretch's spine descriptor gives the cylinder normal right up to the mitre
// crease (one closed spine answers a sphere normal there: the nearest point of a
// sharp ring corner is the corner itself).
describe("bandStretches", () => {
  const z = (pts, zc = 9) => pts.map((p) => [p[0], p[1], zc]);
  it("a smooth ring stays one closed spine", () => {
    const spine = z(ngon(64, 7));
    const { stretches, segStretch } = bandStretches(spine, 1);
    expect(stretches).toEqual([{ pts: spine, closed: true }]);
    expect([...segStretch].every((v) => v === 0)).toBe(true);
  });
  it("a rectangle splits into four extended sides", () => {
    const spine = z(rect(-12, -12, 12, 12));
    const { stretches, segStretch } = bandStretches(spine, 3);
    expect(stretches.length).toBe(4);
    for (const s of stretches) {
      expect(s.closed).toBe(false);
      expect(s.pts.length).toBe(4); // the side, extended past both corners
      for (const p of s.pts) expect(p[2]).toBe(9);
    }
    // segment i (spine[i] → spine[i+1]) belongs to the stretch that starts at corner i
    expect([...segStretch]).toEqual([0, 1, 2, 3]);
    const s0 = stretches[0].pts; // the side (-12,-12) → (12,-12), extended by ≥ r·tan 45° = r
    expect(s0[0][0]).toBeLessThanOrEqual(-15);
    expect(s0[0][1]).toBe(-12);
    expect(s0[3][0]).toBeGreaterThanOrEqual(15);
  });
  it("reflex corners and holes", () => {
    // an L (one reflex corner, which the inset rounds into an arc and never mitres)
    const L = z([[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]);
    expect(bandStretches(L, 1).stretches.length).toBe(5);
    // a hole ring runs CW: its corners turn right, away from the material, so the
    // band rounds them (torus) — no split
    expect(bandStretches(z(rect(0, 0, 4, 4).reverse()), 1).stretches).toEqual([{ pts: z(rect(0, 0, 4, 4).reverse()), closed: true }]);
  });
});

describe("bandStretches on a real inset ring", () => {
  it("near-coincident vertices do not read as corners", () => {
    // a 64-gon with every vertex doubled a hair apart (the inset leaves such pairs)
    const spine = [];
    for (const p of ngon(64, 7)) { spine.push([p[0], p[1], 9]); spine.push([p[0] + 1e-9, p[1] - 1e-9, 9]); }
    expect(bandStretches(spine, 1).stretches).toEqual([{ pts: spine, closed: true }]);
    // and a doubled rectangle corner is still ONE corner, extended along its sides
    const sq = [[-12, -12, 9], [-12 + 1e-9, -12, 9], [12, -12, 9], [12, 12, 9], [-12, 12, 9]];
    const { stretches } = bandStretches(sq, 3);
    expect(stretches.length).toBe(4);
    for (const st of stretches) for (const p of st.pts) expect(Math.max(Math.abs(p[0]), Math.abs(p[1]))).toBeLessThan(15.5);
  });
});

// ---------------------------------------------------------------------------
// The band-triangle → spine segment assignment the backend makes (which stretch, so
// which surface, owns a triangle) goes through spineSegmentGrid; nearestSpineSegment is
// the brute-force reference. The grid must give the reference's segment for every band
// triangle, near-ties in the mitre cones included.
describe("spineSegmentGrid", () => {
  function compare(contours, { r, h, mode = "fillet", thin = 0 }) {
    const cs = new wasm.CrossSection(contours);
    try {
      const out = stitchRimRound(wasm, cs, {
        z0: 0, h, top: true, bottom: false,
        profile: rimProfile(mode, r, blendSegs(116, r, 1.5e-3)), arcSegs: blendSegs(116, r), thin,
      });
      expect(out).toBeTruthy();
      const P = out.positions, I = out.indices, tieTol = 1e-12 * r * r;
      const grids = out.bandLoops.map((l) => spineSegmentGrid(l.spine, r));
      let judged = 0, ties = 0, mismatches = 0;
      for (let t = 0; t < out.triRun.length; t++) {
        const lr = out.triRun[t];
        if (lr === 0) continue;
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        const gx = (P[a] + P[b] + P[c]) / 3, gy = (P[a + 1] + P[b + 1] + P[c + 1]) / 3;
        const ring = out.bandLoops[lr - 1].spine;
        const want = nearestSpineSegment(ring, gx, gy, tieTol);
        // a genuine near-tie (a mitre cone): two segments within tieTol of the nearest
        const D = ring.map((p, i) => {
          const q = ring[(i + 1) % ring.length], ex = q[0] - p[0], ey = q[1] - p[1], L2 = ex * ex + ey * ey;
          if (!(L2 > 0)) return Infinity;
          const u = Math.max(0, Math.min(1, ((gx - p[0]) * ex + (gy - p[1]) * ey) / L2));
          return (p[0] + u * ex - gx) ** 2 + (p[1] + u * ey - gy) ** 2;
        });
        const minD = Math.min(...D);
        if (D.filter((d) => d <= minD + tieTol).length > 1) ties++;
        if (grids[lr - 1].nearest(gx, gy, tieTol) !== want) mismatches++;
        judged++;
      }
      return { judged, ties, mismatches, loops: out.bandLoops.length };
    } finally {
      cs.delete?.();
    }
  }

  it("matches the brute force on the 45°-chamfered rectangle with short legs", () => {
    for (const leg of [1.5, 1.2]) {
      const prof = [[leg, 0], [20 - leg, 0], [20, leg], [20, 10 - leg], [20 - leg, 10], [leg, 10], [0, 10 - leg], [0, leg]];
      const res = compare([prof], { r: 1, h: 5 });
      expect(res.judged, `leg ${leg}`).toBeGreaterThan(100);
      expect(res.mismatches, `leg ${leg}`).toBe(0);
    }
  });

  it("matches the brute force on text", async () => {
    const k = await bootManifoldKernel();
    const contours = [];
    for (const rg of k.text2d("Save the Butterflies!", { size: 25 }).toRegions()) contours.push(rg.outer, ...rg.holes);
    const res = compare(contours, { r: 0.375, h: 3 });
    expect(res.loops).toBeGreaterThan(20);
    expect(res.judged).toBeGreaterThan(10000);
    expect(res.ties).toBeGreaterThan(0); // near-ties (measured 1,007 of 112,767) are exercised
    expect(res.mismatches).toBe(0);
    // and on the thinned rings the backend stitches
    const thin = compare(contours, { r: 0.375, h: 3, thin: 1e-4 });
    expect(thin.judged).toBeGreaterThan(5000);
    expect(thin.ties).toBeGreaterThan(0);
    expect(thin.mismatches).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// thinLoop: the stitch's rings lose the vertices simplify(eps) would collapse anyway.

const distToLoop = (p, loop) => {
  let best = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey;
    const u = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / L2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + u * ex - p[0], a[1] + u * ey - p[1]));
  }
  return best;
};

describe("thinLoop", () => {
  const eps = 1e-4;
  it("drops in-line points and keeps the corners, never anchoring mid-edge", () => {
    // starts mid-edge, with several in-line points per side
    const sq = [[5, 0], [7, 0], [10, 0], [10, 4], [10, 10], [3, 10], [0, 10], [0, 0], [2, 0]];
    const out = thinLoop(sq, eps);
    expect(out.length).toBe(4);
    for (const c of [[10, 0], [10, 10], [0, 10], [0, 0]]) expect(out).toContainEqual(c);
  });
  it("keeps a point off the chord by more than eps, drops one within it", () => {
    const keep = thinLoop([[0, 0], [5, 2 * eps], [10, 0], [10, 10], [0, 10]], eps);
    expect(keep).toContainEqual([5, 2 * eps]);
    const drop = thinLoop([[0, 0], [5, 0.5 * eps], [10, 0], [10, 10], [0, 10]], eps);
    expect(drop).not.toContainEqual([5, 0.5 * eps]);
  });
  it("a chord skips at most 64 vertices (bounded work on a long in-line run)", () => {
    const side = Array.from({ length: 1000 }, (_, i) => [i / 100, 0]);
    const loop = [...side, [10, 0], [10, 10], [0, 10]];
    const out = thinLoop(loop, eps);
    expect(out.length).toBeGreaterThan(1000 / 65);
    expect(out.length).toBeLessThan(1000 / 64 + 6);
    const t0 = performance.now();
    thinLoop(Array.from({ length: 20000 }, (_, i) => [i / 1000, 0]).concat([[20, 5], [0, 5]]), eps);
    expect(performance.now() - t0).toBeLessThan(150); // measured 367 ms uncapped
  });
  it("leaves eps ≤ 0 and triangles alone", () => {
    const sq = [[0, 0], [1, 0], [2, 0], [2, 2], [0, 2]];
    expect(thinLoop(sq, 0)).toBe(sq);
    const t = [[0, 0], [1, 0], [0, 1]];
    expect(thinLoop(t, eps)).toBe(t);
  });
  it("stays within eps of a real inset ring and drops its doubled join points", async () => {
    const k = await bootManifoldKernel();
    const contours = [];
    for (const rg of k.text2d("Butterflies", { size: 25 }).toRegions()) contours.push(rg.outer, ...rg.holes);
    const cs = new wasm.CrossSection(contours);
    const off = cs.offset(-0.2, "Round", 2, blendSegs(116, 0.375));
    try {
      let before = 0, after = 0;
      for (const poly of off.toPolygons()) {
        const loop = poly.map((p) => [p[0], p[1]]);
        const out = thinLoop(loop, eps);
        before += loop.length;
        after += out.length;
        for (const p of loop) expect(distToLoop(p, out)).toBeLessThanOrEqual(eps * (1 + 1e-9));
        for (const p of out) expect(loop).toContainEqual(p); // only original points
      }
      expect(after).toBeLessThan(0.95 * before);
    } finally {
      off.delete?.();
      cs.delete?.();
    }
  });
});

describe("thinnedLoopsCross", () => {
  const eps = 1e-4;
  // the outer's top edge bulges 0.9·eps over a hole whose peak sits 0.5·eps under the
  // bulge: thinning flattens the bulge and the peak would poke through the outer loop
  const outer = [[0, 0], [10, 0], [10, 1], [5, 1 + 0.9 * eps], [0, 1]];
  const hole = [[4, 0.5], [5, 1 + 0.5 * eps], [6, 0.5]].reverse();
  it("catches a thinned chord crossing another loop", () => {
    const thinned = [thinLoop(outer, eps), thinLoop(hole, eps)];
    expect(thinned[0].length).toBe(4); // the bulge was dropped
    expect(thinnedLoopsCross([outer, hole], thinned)).toBe(true);
  });
  it("passes loops that stay apart", () => {
    const far = hole.map(([x, y]) => [x, y - 0.2]);
    expect(thinnedLoopsCross([outer, far], [thinLoop(outer, eps), thinLoop(far, eps)])).toBe(false);
  });
});

describe("stitchRimRound with thinned rings", () => {
  it("the italic t: a mid-edge start beside the stem does not fold the band", () => {
    const res = stitch([tStem.loop], { ...filletOpts(0.375, { h: 3 }), thin: 1e-4 });
    expect(res.out).not.toBeNull();
    expect(res.status).toBe("NoError");
    expect(res.genus).toBe(0);
  });
  it("text: fewer triangles, the same solid", async () => {
    const k = await bootManifoldKernel();
    const contours = [];
    for (const rg of k.text2d("Save the Butterflies!", { size: 25 }).toRegions()) contours.push(rg.outer, ...rg.holes);
    const opts = filletOpts(0.375, { h: 3, profile: rimProfile("fillet", 0.375, blendSegs(116, 0.375, 1.5e-3)) });
    const full = stitch(contours, opts);
    const thin = stitch(contours, { ...opts, thin: 1e-4 });
    expect(full.out).not.toBeNull();
    expect(thin.out).not.toBeNull();
    expect(thin.status).toBe("NoError");
    expect(thin.genus).toBe(full.genus);
    expect(thin.components).toBe(full.components);
    expect(relErr(thin.volume, full.volume)).toBeLessThan(1e-6);
    // measured 0.85× on this upright text; the sheared #291 label's rings double far
    // more join points and thin to 0.50× (test/mesh-fillet-perf.test.js measures that)
    expect(thin.out.triRun.length).toBeLessThan(0.9 * full.out.triRun.length);
  });
});
