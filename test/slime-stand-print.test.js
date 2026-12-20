// The slime stand at the print tier (the 0.6 mm grid a 3MF or STL export uses): the slime
// is one watertight piece with a base at z = 0 (within 0.05 mm) at seeds 3, 12, 17, 26, 33
// and 40, and at both ends of the clearance at seed 26. Its own file, so it runs beside
// test/slime-stand.test.js: each build takes several seconds.
//
// Not every seed is clean, and this file does not claim it: the grip's goo meshes with
// the odd zero-volume speck (under 0.25 mm across, under 1e-4 mm³) a millimetre or two off
// the gamepad's underside. Over seeds 1–40 and both ends of every control at seeds 3, 12,
// 26 and 40, two cases carry one: seed 36 (two specks) and seed 40 with ends = 2.
import { beforeAll, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import part, { buildSlime } from "../src/parts/slime-stand.js";

let k;
beforeAll(async () => {
  k = await bootManifoldKernel({ quality: "print" });
});

let round = 0;
// Build at `params`, read the facts, and free the round's solids (a print build is a few
// hundred MB of WebAssembly memory; without the sweep the heap runs out by the fifth).
function facts(params) {
  k.beginSubPart(`slime-${round++}`);
  try {
    const s = buildSlime(k, { ...part.defaults, ...params });
    const parts = s._m.decompose();
    const pieces = parts.length;
    for (const q of parts) q.delete?.();
    const mesh = s.toMesh();
    const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
    return { pieces, watertight: open === 0 && nonManifold === 0, minZ: s.boundingBox().min[2] };
  } finally {
    k.endSubPart();
    k.cleanup?.();
    k.sweepCache(); k.sweepCache(); k.sweepCache();
  }
}

const cases = [
  ...[3, 12, 17, 26, 33, 40].map((seed) => ({ seed })),
  { seed: 26, clearance: 0 }, { seed: 26, clearance: 2 },
];

for (const c of cases) {
  it(`is one watertight piece with a flat base at ${JSON.stringify(c)}`, () => {
    const f = facts(c);
    expect(f.pieces).toBe(1);
    expect(f.watertight).toBe(true);
    expect(Math.abs(f.minZ)).toBeLessThan(0.05);
  }, 60_000);
}
