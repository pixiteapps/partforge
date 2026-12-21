// The slime stand at the print tier (the 0.6 mm grid a 3MF or STL export uses): the slime
// is one watertight piece with a base at z = 0 (within 0.05 mm) at the defaults (seed 12)
// and at seed 1, where branches melted into the goo once closed off a bubble at this grid.
// Pieces are counted on the mesh as it is read out (`toMesh`) and welded as the 3MF writer
// welds it: a second piece, or a void inside the slime, counts.
// Its own file, so it runs beside test/slime-stand.test.js: each build takes about 12 s
// here and twice that on a CI runner.
//
// The full sweep (39 builds, about 7 minutes here) adds seeds 3, 17, 23, 26, 30, 33, 36
// and 40, flat (sectioned) strands and round ones (flat 0) at all eight, both ends of the
// clearance at seed 26, the thinnest strand ends at seed 40, no branches at seeds 3, 12
// and 40, the most (16) at seeds 3, 12, 26 and 40, no droop at seeds 3, 12 and 40, the most
// (0.5) at seeds 3, 12, 26 and 40, and the lowest Gooeyness (3) at seeds 3, 12 and 40 (and
// at 12 with droop 0.5). Run it with
//   PARTFORGE_SLOW_TESTS=1 npx vitest run test/slime-stand-print.test.js
// after a change to the part or to the goo helpers it uses. Every merge builds two: the
// faults that can still be brought back show sooner at the preview grid, and
// test/slime-stand.test.js builds the ends they show at. (Branches melted into the goo
// pass all 39 builds here; Gooeyness 2 fails one, a speck at seed 40. Each fails two of
// test/slime-stand.test.js's preview builds.)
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

const SLOW = process.env.PARTFORGE_SLOW_TESTS === "1";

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
  ...[{ seed: 12 }, { seed: 1 }].map((c) => [c, false]),
  ...[
    ...[3, 17, 26, 30, 33, 36, 40].map((seed) => ({ seed })),
    ...[3, 12, 17, 26, 30, 33, 36, 40].map((seed) => ({ seed, flat: 0 })),
    { seed: 26, clearance: 0 }, { seed: 26, clearance: 2 },
    { seed: 40, ends: 4 },
    ...[3, 12, 40].map((seed) => ({ seed, branches: 0 })),
    ...[3, 12, 26, 40].map((seed) => ({ seed, branches: 16 })),
    // Melted into the goo, a branch under the first branch rules closed off a bubble inside it
    // at seed 1 (1.6 mm³ at the print grid) and 23; branches now join with the crisp fillet.
    { seed: 23 },
    ...[3, 12, 40].map((seed) => ({ seed, droop: 0 })),
    ...[3, 12, 26, 40].map((seed) => ({ seed, droop: 0.5 })),
    ...[3, 12, 40].map((seed) => ({ seed, gooeyness: 3 })), { seed: 12, gooeyness: 3, droop: 0.5 },
  ].map((c) => [c, true]),
];

// A slow case is registered on every run and skipped unless PARTFORGE_SLOW_TESTS=1, so the
// summary counts it as skipped and its name says how to run it.
const slowIt = (slow) => it.skipIf(slow && !SLOW);
const slowName = (name, slow) => (slow ? `${name} (slow: PARTFORGE_SLOW_TESTS=1)` : name);
for (const [c, slow] of cases) {
  slowIt(slow)(slowName(`is one watertight piece with a flat base at ${JSON.stringify(c)}`, slow), () => {
    const f = facts(c);
    expect(f.pieces).toBe(1);
    expect(f.watertight).toBe(true);
    expect(Math.abs(f.minZ)).toBeLessThan(0.05);
  }, 120_000);
}
