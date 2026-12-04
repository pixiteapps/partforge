// The rim band's cross-section, exposed from mesh-fillet.js so the stitched rim
// round (boolean-free fast path) uses exactly the points the sweep does.
import { beforeAll, describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { blendSegs, rimProfile } from "../src/framework/geometry/mesh-fillet.js";
import { stitchRimRound } from "../src/framework/geometry/rim-round.js";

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
