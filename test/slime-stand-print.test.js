// The slime stand at the print tier (the 0.6 mm grid a 3MF or STL export uses): the slime
// is one watertight piece with a base at z = 0 (within 0.05 mm) at seeds 3, 12, 17, 26, 30,
// 33, 36 and 40, with flat (sectioned) strands and with round ones (flat 0), at both ends of
// the clearance at seed 26, at the thinnest strand ends at seed 40, with no branches at
// seeds 3, 12 and 40, with the most (16) at seeds 3, 12, 26 and 40, at seeds 1 and 23,
// where branches once closed off a bubble, with no droop at seeds 3, 12 and 40, with the
// most (0.5) at seeds 3, 12, 26 and 40, and at the lowest Gooeyness (3) at seeds 3, 12
// and 40 (and at 12 with droop 0.5). Pieces are counted on the mesh as it is read out
// (`toMesh`) and welded as the 3MF writer welds it: a second piece, or a void inside the
// slime, counts.
// Its own file, so it runs beside test/slime-stand.test.js: each build takes several
// seconds.
//
// Why the read-out: the kernel can hold raw debris (an earlier version of this part had
// closed specks of at most about 4e-8 mm³ at a few seeds) that its read-out drops, so a
// count of the kernel's own pieces can differ from what an export holds. When this was
// written, seeds 1–40 at the defaults and both ends of every control at seeds 3, 12, 26
// and 40 were each one shell, with no debris either way.
import { beforeAll, expect, it } from "vitest";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { exportEdgeFacts } from "../src/framework/geometry/export-edges.js";
import { meshShells } from "./helpers/mesh-topology.js";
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
    const mesh = s.toMesh();
    const pieces = meshShells(mesh.positions, mesh.indices).length;
    const { open, nonManifold } = exportEdgeFacts(mesh.positions, mesh.indices);
    return { pieces, watertight: open === 0 && nonManifold === 0, minZ: s.boundingBox().min[2] };
  } finally {
    k.endSubPart();
    k.cleanup?.();
    k.sweepCache(); k.sweepCache(); k.sweepCache();
  }
}

const cases = [
  ...[3, 12, 17, 26, 30, 33, 36, 40].map((seed) => ({ seed })),
  ...[3, 12, 17, 26, 30, 33, 36, 40].map((seed) => ({ seed, flat: 0 })),
  { seed: 26, clearance: 0 }, { seed: 26, clearance: 2 },
  { seed: 40, ends: 4 },
  ...[3, 12, 40].map((seed) => ({ seed, branches: 0 })),
  ...[3, 12, 26, 40].map((seed) => ({ seed, branches: 16 })),
  // Melted into the goo, a branch under the first branch rules closed off a bubble inside it
  // at these seeds (1.6 mm³ at 1 at the print grid); branches now join with the crisp fillet.
  { seed: 1 }, { seed: 23 },
  ...[3, 12, 40].map((seed) => ({ seed, droop: 0 })),
  ...[3, 12, 26, 40].map((seed) => ({ seed, droop: 0.5 })),
  ...[3, 12, 40].map((seed) => ({ seed, gooeyness: 3 })), { seed: 12, gooeyness: 3, droop: 0.5 },
];

for (const c of cases) {
  it(`is one watertight piece with a flat base at ${JSON.stringify(c)}`, () => {
    const f = facts(c);
    expect(f.pieces).toBe(1);
    expect(f.watertight).toBe(true);
    expect(Math.abs(f.minZ)).toBeLessThan(0.05);
  }, 120_000);
}
