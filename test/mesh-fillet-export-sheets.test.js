// Mesh fillet / roundAll on extruded prisms must export a manifold file (cloud #296).
// The corner tools used to overlap their neighbours along surfaces a micron apart —
// a corner arc's revolve against the rim sweep, a reflex pivot's needle at the
// vertex and its tail under the face — and the boolean kept zero-thickness double
// sheets there, which the export weld merges into edges used by four triangles.
// The shapes are seeded star and blob outlines from the fuzz that found them, each
// one that failed before the fix.
import { beforeAll, describe, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { exportEdgeFacts } from "../src/framework/oracle/export-edges.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel({ quality: "print" }); });

function shapes(seed, count) {
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  return Array.from({ length: count }, (_, i) => {
    const n = 7 + Math.floor(rnd() * 11), R = 8 + rnd() * 12, star = i % 2 === 0;
    const p = [], ph = rnd() * 6;
    for (let j = 0; j < n; j++) {
      const th = (2 * Math.PI * j) / n + (rnd() - 0.5) * 0.3;
      const rr = star ? R * (j % 2 ? 0.5 + rnd() * 0.2 : 1) : R * (0.7 + 0.5 * rnd());
      p.push([rr * Math.cos(th + ph), rr * Math.sin(th + ph)]);
    }
    return { p, h: 3 + rnd() * 4 };
  });
}
const SHAPES = shapes(1, 24);

const CASES = [
  // [shape, op, r]
  [2, "fillet", 0.8],    // star: reflex pivots against the rim prisms
  [10, "fillet", 0.3],   // star, small radius
  [14, "fillet", 0.8],
  [15, "fillet", 1.5],   // blob: a rim run of two straight lines beside a planar sweep
  [16, "roundAll", 0.8], // roundAll's fast path: spliced corner arcs and fitted horns
  [20, "roundAll", 1.5],
];

describe("mesh fillet exports clean prisms", () => {
  for (const [i, op, r] of CASES) {
    it(`shape ${i} ${op} r=${r}`, () => {
      const { p, h } = SHAPES[i];
      const s = k.extrude({ profile: p, h });
      const out = op === "fillet" ? s.fillet(r) : s.roundAll({ r });
      const m = out.toIndexedMesh();
      const facts = exportEdgeFacts(m.positions, m.indices);
      expect({ open: facts.open, nonManifold: facts.nonManifold }).toEqual({ open: 0, nonManifold: 0 });
      // and the blend stayed a blend: inside the prism, most of it kept
      const bi = s.boundingBox().size, bo = out.boundingBox().size;
      for (let a = 0; a < 3; a++) expect(bo[a]).toBeLessThanOrEqual(bi[a] + 1e-3);
      const vr = out.volume() / s.volume();
      expect(vr).toBeGreaterThan(0.6);
      expect(vr).toBeLessThan(1);
    });
  }
});

// The fillet's corner splice must not reach chamfers: spliced, this star's chamfered
// corners exported two non-manifold edges that separate arc tools do not.
it("chamfer corners stay on separate arc tools", () => {
  const profile = [[13, 0.2], [5.8, 5.5], [0.95, 13], [-4.3, 4.7], [-13, 1], [-4.7, -4.1], [0.68, -13], [6.4, -6.1]];
  const m = k.extrude({ profile, h: 8.6 }).chamfer(0.78).toIndexedMesh();
  const facts = exportEdgeFacts(m.positions, m.indices);
  expect({ open: facts.open, nonManifold: facts.nonManifold }).toEqual({ open: 0, nonManifold: 0 });
});

// Reflex corners at both quality tiers: concave edges are filled first, then the rim
// is rounded in one sweep through each reflex vertex. Cut first and filled after, this
// outline (Codex's PR #400 review) exported a non-manifold edge at its reflex vertex at
// r = 0.203, and preview left four times the edges print did across the fuzz.
describe("reflex corners export clean at print and preview", () => {
  const profile = [[14.6, -1.1], [7.7, 7.5], [2.4, 14.4], [-5.3, 8.1], [-13.5, 5.6], [-9.9, -4.3], [-6.9, -12.9], [1.1, -7], [10.4, -10.3]];
  for (const quality of ["print", "preview"]) {
    it(`${quality}`, async () => {
      const kq = await bootManifoldKernel({ quality });
      for (const r of [0.203, 0.8, 1.5]) {
        const m = kq.extrude({ profile, h: 6.35 }).fillet(r).toIndexedMesh();
        const facts = exportEdgeFacts(m.positions, m.indices);
        expect({ r, open: facts.open, nonManifold: facts.nonManifold }).toEqual({ r, open: 0, nonManifold: 0 });
      }
    });
  }
});

// Fill-first is not cleaner on every outline: on this one it left 3 non-manifold
// export edges where cutting first left none (Codex's review of PR #400), so a dirty
// fill-first result is checked against the cut-first one and the cleaner kept.
it("a fill-first fillet that exports dirty falls back to cut-first", () => {
  const profile = [[-8.697871819957621, 2.7375204912160904], [-8.697572577631933, -0.0494946890829634], [-10.791424745918565, -5.057359303967388], [-6.323058218602368, -5.755039016428421], [-2.2250220667494167, -9.200498072730493], [0.1643690423470026, -10.085524093193817], [3.874771863291225, -7.012880858830044], [7.899973626496516, -7.267379168139499], [6.638966005094805, -2.8521915253989345], [11.63128986355265, -1.8089099717887118], [7.125832084783387, 2.981525565049864], [6.6227412316597505, 5.265792179770547], [4.404153731908896, 10.379852133550326], [2.3126482166187596, 8.060202440865845], [-2.0150499507585806, 11.678631919470476], [-4.391286976317944, 7.452081929732708], [-5.854604057861795, 4.3180599191647335]];
  const m = k.extrude({ profile, h: 5.463586671277881 }).fillet(1.5).toIndexedMesh();
  const facts = exportEdgeFacts(m.positions, m.indices);
  expect({ open: facts.open, nonManifold: facts.nonManifold }).toEqual({ open: 0, nonManifold: 0 });
});
