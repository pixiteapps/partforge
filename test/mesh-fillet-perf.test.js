// Cost bounds for the mesh fillet — the properties that keep it usable in the browser.
// A blend of radius r needs only enough facets to keep its chord sagitta invisible
// (~2 µm), never the kernel's full per-circle quality: at preview segs (116) a 0.5 mm
// fillet was tessellated to 0.2 µm sagitta, and a text rim's hundred-tool boolean
// carried ~300k tool triangles into the union — 12 s and 4 GB on the profiled Scotty
// lettering. These tests pin the output-size half of that fix (triangle budgets on the
// standard fixtures) plus the kernel plumbing it rides on (a revolve density override
// for free-standing corner arcs). Wall-time itself is not asserted — too flaky — but
// triangle counts are deterministic and the boolean's cost tracks them.
import { describe, it, expect, beforeAll } from "vitest";
import Module from "manifold-3d";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { createManifoldKernel } from "../src/framework/geometry/manifold-backend.js";

let k, kSweep;
beforeAll(async () => {
  k = await bootManifoldKernel();
  const wasm = await Module();
  wasm.setup();
  kSweep = createManifoldKernel(wasm, { quality: "preview", rimStitch: false }); // the swept fillet alone
});

const relErr = (v, expected) => Math.abs(v - expected) / Math.abs(expected);

const wavySquare = (L = 30, amp = 1.5, n = 24) => {
  const side = [];
  for (let i = 0; i < n; i++) side.push([(L * i) / n, amp * Math.sin((Math.PI * i) / n)]);
  const pts = [];
  for (const [c, s, ox, oy] of [[1, 0, 0, 0], [0, 1, L, 0], [-1, 0, L, L], [0, -1, 0, L]]) {
    for (const [x, y] of side) pts.push([ox + c * x - s * y, oy + s * x + c * y]);
  }
  return pts;
};

describe("blend tessellation is sagitta-bounded, not kernel-quality-bounded", () => {
  it("wavy-square rim r=1: result stays within the triangle budget at unchanged volume", () => {
    // pre-fix baseline: 29,076 tris, volume 6257.15 (preview quality, segs 116)
    const out = k.extrude({ profile: wavySquare(), h: 8 }).fillet(1, { inPlane: "XY", at: 8 });
    expect(out._m.numTri()).toBeLessThan(18_000);
    expect(relErr(out.volume(), 6257.15)).toBeLessThan(2e-3);
    expect(out.genus()).toBe(0);
  });

  it("box top rim r=3: result stays within the triangle budget at OCCT-parity volume", () => {
    // pre-fix baseline: 31,578 tris; OCCT native fillet reference volume 18939.956.
    // The budget carries ~2k of run-boundary residue: blend surfaces keep their
    // originalIDs for the boundary-line overlay, and simplify() cannot collapse
    // across the surviving run boundaries.
    const out = k.box({ min: [0, 0, 0], max: [40, 30, 16] }).fillet(3, { inPlane: "XY", at: 16 });
    expect(out._m.numTri()).toBeLessThan(27_000);
    expect(relErr(out.volume(), 18939.956)).toBeLessThan(2e-3);
    expect(out.genus()).toBe(0);
  });
});

describe("k.revolve honors a per-call segment override", () => {
  it("a coarse override produces fewer triangles than kernel quality, same volume class", () => {
    const poly = [[5, 0], [6, 0], [6, 1], [5, 1]];
    const fine = k.revolve(poly, { degrees: 90 });
    const coarse = k.revolve(poly, { degrees: 90, segs: 16 });
    expect(coarse._m.numTri()).toBeLessThan(fine._m.numTri());
    // both inscribe the same ring — coarse only loses chord sagitta, ~0.5% here
    expect(relErr(coarse.volume(), fine.volume())).toBeLessThan(2e-2);
  });
});

describe("the blend cross-section is tiered: 1.5 µm at preview, 1 µm at print", () => {
  it("BLEND_SAG_BY_TIER pins both tiers", async () => {
    const { BLEND_SAG_BY_TIER } = await import("../src/framework/geometry/mesh-fillet.js");
    expect(BLEND_SAG_BY_TIER).toEqual({ preview: 1.5e-3, print: 1e-3 });
  });

  it("a 0.6 mm rim on a many-point outline carries a lighter band at preview, same volume class", async () => {
    // feedback #291's shape class: a thousands-station rim whose band is stations × facets
    const { meshFillet } = await import("../src/framework/geometry/mesh-fillet.js");
    const ring = Array.from({ length: 400 }, (_, i) => {
      const t = (2 * Math.PI * i) / 400, rr = 12 + 1.5 * Math.sin(5 * t);
      return [rr * Math.cos(t), rr * Math.sin(t)];
    });
    const body = k.extrude({ profile: ring, h: 3 });
    const opts = { r: 0.6, edges: { inPlane: "XY", at: 3 }, segs: 116 };
    const fine = meshFillet(k, body, { ...opts, blendSag: 1e-3 });
    const coarse = meshFillet(k, body, { ...opts, blendSag: 1.5e-3 });
    expect(coarse._m.numTri()).toBeLessThan(0.9 * fine._m.numTri());
    expect(relErr(coarse.volume(), fine.volume())).toBeLessThan(1e-4);
    expect(coarse.genus()).toBe(0);
  });
});

describe("the stitched rim round (rim-round.js) replaces the sweep on an extrusion's rim", () => {
  // feedback #291's lettering class: 21 glyph regions (19 glyphs plus the i and ! dots)
  // in one extrusion, top rim rounded. The stitch builds the bands directly with no
  // tools and no boolean. Measured 2026-12-04: 111,292 vs 158,442 triangles (0.70×),
  // volumes 7174.740 vs 7174.736, about 1.9 s vs 3.5 s on the dev machine. The sweep
  // got lighter since (0.218.2: corner arcs ride the rim sweep instead of a revolve
  // each), 105,172 vs 136,730 (0.77×) on 2026-12-08. On manifold-3d 4 both are lighter
  // and the sweep by more, its boolean leaving fewer slivers: 101,638 vs 112,004
  // (0.91×), 0.56 s vs 1.7 s, on 2026-12-13. So the bound is 0.95, not 0.8.
  it("stitched text rim is lighter and faster", () => {
    const build = (kk) => {
      const body = kk.extrude({ profile: kk.text2d("Save the Butterflies!", { size: 25 }), h: 3 });
      const t0 = performance.now();
      const out = body.fillet(0.375, { inPlane: "XY", at: 3 });
      return { out, body, ms: performance.now() - t0 };
    };
    const s = build(k), w = build(kSweep);
    console.info(`stitched text rim: ${s.ms.toFixed(0)} ms, ${s.out._m.numTri()} tris; sweep: ${w.ms.toFixed(0)} ms, ${w.out._m.numTri()} tris`);
    expect(k._rimStitched(s.out)).toBe(true);
    expect(kSweep._rimStitched(w.out)).toBe(false);
    expect(s.out._m.numTri()).toBeLessThan(0.95 * w.out._m.numTri());
    expect(relErr(s.out.volume(), w.out.volume())).toBeLessThan(1e-3);
    // a rim round keeps the extrusion's topology (the sweep's "a" measured genus 4, not 1)
    expect(s.out.genus()).toBe(s.body.genus());
  });
});
